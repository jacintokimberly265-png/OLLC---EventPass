const crypto = require('crypto');
const QRCode = require('qrcode');
const cloudinary = require('cloudinary').v2;
const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

if (!getApps().length) {
    initializeApp({
        credential: cert({
            projectId: process.env.FIREBASE_PROJECT_ID,
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
            privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
        }),
    });
}

const db = getFirestore();

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
});

const PAYMONGO_WEBHOOK_SECRET = process.env.PAYMONGO_WEBHOOK_SECRET;
const TICKET_SECRET_KEY = process.env.TICKET_SECRET_KEY;

// Vercel Serverless Functions (Node.js runtime) normally auto-parse JSON
// bodies. We need the RAW body to verify PayMongo's signature, so body
// parsing is disabled below and we read the raw stream ourselves.
module.exports.config = {
    api: {
        bodyParser: false,
    },
};

function getRawBody(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', (chunk) => { data += chunk; });
        req.on('end', () => resolve(data));
        req.on('error', reject);
    });
}

// PayMongo signs webhooks similarly to Stripe: the "Paymongo-Signature"
// header looks like `t=<timestamp>,te=<test_signature>,li=<live_signature>`.
// The signature is an HMAC-SHA256 of `${timestamp}.${rawBody}` using your
// webhook signing secret. We check whichever of te/li is present.
// Reference: PayMongo Dashboard -> Developers -> Webhooks -> your webhook.
// If PayMongo changes this format, update verification here to match.
function verifyPaymongoSignature(rawBody, signatureHeader, secret) {
    if (!signatureHeader || !secret) return false;

    const parts = {};
    signatureHeader.split(',').forEach((kv) => {
        const [key, value] = kv.split('=');
        if (key && value) parts[key.trim()] = value.trim();
    });

    const timestamp = parts.t;
    const candidateSignature = parts.li || parts.te;

    if (!timestamp || !candidateSignature) return false;

    const signedPayload = `${timestamp}.${rawBody}`;
    const expectedSignature = crypto
        .createHmac('sha256', secret)
        .update(signedPayload)
        .digest('hex');

    try {
        return crypto.timingSafeEqual(
            Buffer.from(expectedSignature, 'utf8'),
            Buffer.from(candidateSignature, 'utf8')
        );
    } catch {
        // Different lengths etc. -> not a match
        return false;
    }
}

// Generates a random 16-char uppercase hex ticket code, e.g. "ACAD2B62EA95AD21".
// This becomes both the Firestore doc ID (events/{eventId}/tickets/{ticketCode})
// and the identifier embedded in the QR, exactly matching scan-ticket.js's
// expectations.
function generateTicketCode() {
    return crypto.randomBytes(8).toString('hex').toUpperCase();
}

// Same signing scheme as scan-ticket.js: HMAC-SHA256 of "ticketCode|eventId"
// using TICKET_SECRET_KEY. scan-ticket.js recomputes this on scan and
// rejects anything that doesn't match — so QR codes generated here will
// verify correctly at the door.
function signTicket(ticketCode, eventId) {
    if (!TICKET_SECRET_KEY) {
        throw new Error('TICKET_SECRET_KEY is not set');
    }
    return crypto
        .createHmac('sha256', TICKET_SECRET_KEY)
        .update(`${ticketCode}|${eventId}`)
        .digest('hex');
}

// Renders the QR code (encoding "ticketCode|eventId|signature", scan-ticket.js's
// expected format) as a PNG buffer, uploads it to Cloudinary, and returns the
// public URL.
async function generateAndUploadQr(ticketCode, eventId) {
    const signature = signTicket(ticketCode, eventId);
    const qrPayload = `${ticketCode}|${eventId}|${signature}`;

    // PNG buffer in memory — nothing touches disk.
    const qrBuffer = await QRCode.toBuffer(qrPayload, {
        type: 'png',
        width: 500,
        margin: 2,
    });

    const uploadResult = await new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            {
                folder: 'ollc-eventpass/tickets',
                public_id: ticketCode,
                overwrite: true,
                resource_type: 'image',
                // Pin lossless PNG delivery. Without this, Cloudinary's
                // automatic quality/format optimization (q_auto/f_auto,
                // enabled by default on most accounts) will re-encode this
                // as a heavily-compressed WebP/AVIF. That's fine for photos
                // but destroys a QR code: the dense black/white grid is
                // exactly the kind of high-frequency content lossy codecs
                // wreck first, which is why scanned tickets were coming
                // back as unrecognizable static instead of a real QR.
                format: 'png',
                quality: 100,
                // Belt-and-suspenders: explicitly opt this asset out of any
                // account-level auto-optimization / eager transformations
                // that could otherwise still apply at delivery time.
                transformation: [{ quality: 100, fetch_format: 'png' }],
            },
            (err, result) => {
                if (err) reject(err);
                else resolve(result);
            }
        );
        uploadStream.end(qrBuffer);
    });

    return uploadResult.secure_url;
}

// ---------------------------------------------------------------------------
// Finds the ticket doc created for a given PayMongo payment. Tickets are
// nested under events/{eventId}/tickets, and eventId isn't known up front
// for a refund event, so this uses a collectionGroup query on paymentId —
// same idempotency lookup pattern already used for payment.paid, just
// without being scoped to one event's subcollection first.
// ---------------------------------------------------------------------------
async function findTicketByPaymentId(paymentId) {
    const snap = await db
        .collectionGroup('tickets')
        .where('paymentId', '==', paymentId)
        .limit(1)
        .get();

    return snap.empty ? null : snap.docs[0];
}

// ---------------------------------------------------------------------------
// Handles a confirmed refund: looks up the ticket by paymentId and flips it
// to status: 'void'. Once void, events-analytics.js's isVoided() check
// already excludes it from revenue/avg-price, and scan-ticket.js's door
// scanner should reject a 'void' ticket the same way it rejects any other
// voided ticket — no changes needed on either of those files.
// ---------------------------------------------------------------------------
async function handleRefund(resource) {
    const attrs = resource?.attributes || {};
    const paymentId = attrs.payment_id;
    const refundId = resource?.id;

    if (!paymentId) {
        console.error('paymongo-webhook: refund event missing payment_id', refundId);
        return { status: 'error', message: 'Refund event missing payment_id' };
    }

    const ticketDoc = await findTicketByPaymentId(paymentId);

    if (!ticketDoc) {
        // Nothing to void — either the payment never became a ticket (e.g.
        // it failed before the webhook processed it), or it's a refund for
        // a payment outside this system. Acknowledge either way so
        // PayMongo doesn't keep retrying.
        console.error('paymongo-webhook: no ticket found for refunded payment', paymentId);
        return { status: 'no_matching_ticket' };
    }

    const ticketData = ticketDoc.data();

    // Idempotent: if this ticket was already voided (e.g. a duplicate
    // refund webhook, or an admin manually voided it earlier), don't
    // overwrite refundedAt/refundId on a second delivery.
    if (ticketData.status === 'void') {
        return { status: 'already_voided' };
    }

    await ticketDoc.ref.update({
        status: 'void',
        refundedAt: FieldValue.serverTimestamp(),
        refundId: refundId || null,
    });

    // A voided/refunded ticket no longer holds a seat, so it shouldn't
    // count toward the event's registeredCount (read by admin-dashboard.js
    // and sidebar-season-capacity.js for the season capacity ring and
    // per-event stats). The early "already_voided" return above makes this
    // safe against a retried refund webhook double-decrementing.
    const eventRef = ticketDoc.ref.parent.parent;
    await eventRef.update({ registeredCount: FieldValue.increment(-1) });

    return { status: 'voided', ticketCode: ticketData.ticketCode };
}

module.exports = async (req, res) => {
    if (req.method !== 'POST') {
        res.status(405).json({ status: 'error', message: 'Method not allowed' });
        return;
    }

    const rawBody = await getRawBody(req);
    const signatureHeader = req.headers['paymongo-signature'];

    if (!verifyPaymongoSignature(rawBody, signatureHeader, PAYMONGO_WEBHOOK_SECRET)) {
        console.error('paymongo-webhook: signature verification failed');
        res.status(401).json({ status: 'error', message: 'Invalid signature' });
        return;
    }

    let event;
    try {
        event = JSON.parse(rawBody);
    } catch (err) {
        res.status(400).json({ status: 'error', message: 'Invalid JSON' });
        return;
    }

    const eventType = event?.data?.attributes?.type;
    const resource = event?.data?.attributes?.data; // Payment resource for payment.paid, Refund resource for refund events

    // ---- REFUNDS -----------------------------------------------------------
    // "payment.refunded" only fires once a refund has actually succeeded
    // (per PayMongo's docs), so it's safe to act on directly. We also accept
    // "payment.refund.updated" but only when its status is explicitly
    // "succeeded" — that event also fires for pending/failed refund states,
    // which we don't want to treat as a completed refund.
    if (eventType === 'payment.refunded') {
        try {
            const result = await handleRefund(resource);
            res.status(200).json(result);
        } catch (err) {
            console.error('paymongo-webhook: refund handling failed:', err);
            res.status(500).json({ status: 'error', message: 'Server error' });
        }
        return;
    }

    if (eventType === 'payment.refund.updated') {
        const refundStatus = resource?.attributes?.status;
        if (refundStatus !== 'succeeded') {
            res.status(200).json({ status: 'ignored', reason: `refund status is ${refundStatus || 'unknown'}` });
            return;
        }
        try {
            const result = await handleRefund(resource);
            res.status(200).json(result);
        } catch (err) {
            console.error('paymongo-webhook: refund handling failed:', err);
            res.status(500).json({ status: 'error', message: 'Server error' });
        }
        return;
    }

    // We only care about a payment that actually succeeded. (PayMongo does
    // NOT send "payment_intent.succeeded" — the real events are
    // "payment.paid" and "payment.failed".)
    if (eventType !== 'payment.paid') {
        // Acknowledge everything else so PayMongo doesn't keep retrying it.
        res.status(200).json({ status: 'ignored', eventType: eventType || 'unknown' });
        return;
    }

    try {
        const attrs = resource?.attributes || {};

        // The Payment resource doesn't reliably carry the metadata we set on
        // the Payment Intent, but `description` does propagate. We encoded
        // it in create-payment.js as "oe|<uid>|<eventId>" — parse that back.
        const description = String(attrs.description || '');
        const match = description.match(/^oe\|([^|]+)\|([^|]+)$/);

        if (!match) {
            console.error('paymongo-webhook: could not parse description', resource?.id, description);
            // 200 so PayMongo doesn't retry a payment we can never reconcile.
            res.status(200).json({ status: 'error', message: 'Unrecognized description format' });
            return;
        }

        const [, uid, eventId] = match;
        const paymentId = resource?.id;

        // Single eventRef reused below for the tickets subcollection, the
        // display-field lookup, and the registeredCount increment — keeps
        // all three in sync with exactly one event document.
        const eventRef = db.collection('events').doc(eventId);

        // ---- Idempotency: PayMongo may send the same event more than once.
        // The ticket doc ID is now a random ticketCode (not deterministic
        // from uid+eventId, since scan-ticket.js requires the doc ID to be
        // the ticketCode). So idempotency is checked by paymentId instead
        // of by doc existence.
        const eventsRef = eventRef.collection('tickets');
        const existingForPayment = await eventsRef.where('paymentId', '==', paymentId).limit(1).get();
        if (!existingForPayment.empty) {
            res.status(200).json({ status: 'already_processed' });
            return;
        }

        const amountPesos = (attrs.amount || 0) / 100;

        // Look up event + user for display fields on the receipt.
        const [eventSnap, userSnap] = await Promise.all([
            eventRef.get(),
            db.collection('users').doc(uid).get(),
        ]);

        const eventData = eventSnap.exists ? eventSnap.data() : {};
        const userData = userSnap.exists ? userSnap.data() : {};

        const eventName = eventData.name || 'Event';
        const attendeeName = userData.name || 'OLLC EventPass User';

        // ---- Generate the ticket code + signed QR image before writing ----
        const ticketCode = generateTicketCode();
        let qrImageUrl = '';
        try {
            qrImageUrl = await generateAndUploadQr(ticketCode, eventId);
        } catch (qrErr) {
            // Don't fail the whole ticket write just because the QR upload
            // failed — log it so it can be regenerated/fixed manually, but
            // still issue the ticket since the payment already succeeded.
            console.error('paymongo-webhook: QR generation/upload failed:', qrErr);
        }

        // Doc ID is the ticketCode itself, matching scan-ticket.js's lookup:
        // db.collection('events').doc(eventId).collection('tickets').doc(ticketCode)
        const ticketRef = eventsRef.doc(ticketCode);

        // Batched with the registeredCount bump — same reasoning as
        // get-ticket.js: admin-dashboard.js and sidebar-season-capacity.js
        // read event.registeredCount, so a paid ticket must never be saved
        // without it, or that field stays permanently out of sync with the
        // real ticket count.
        const batch = db.batch();
        batch.set(ticketRef, {
            ticketCode,
            eventId,
            uid,

            // camelCase — read by my-tickets.html / payment-success.html
            eventName,
            attendeeName,
            eventDate: eventData.eventDate || '',
            venue: eventData.venue || '',

            // snake_case — read/written by scan-ticket.js
            event_name: eventName,
            attendee_name: attendeeName,

            attendeeEmail: userData.email || '',
            amount: amountPesos,
            currency: 'PHP',
            paymentId,
            qrImageUrl,
            status: 'issued',
            createdAt: FieldValue.serverTimestamp(),
        });
        batch.update(eventRef, { registeredCount: FieldValue.increment(1) });
        await batch.commit();

        res.status(200).json({ status: 'success' });
    } catch (err) {
        console.error('paymongo-webhook failed:', err);
        // 500 so PayMongo retries — this was a real processing error, not a
        // rejected/irrelevant event.
        res.status(500).json({ status: 'error', message: 'Server error' });
    }
};