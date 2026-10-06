const crypto = require('crypto');
const QRCode = require('qrcode');
const cloudinary = require('cloudinary').v2;
const nodemailer = require('nodemailer');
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

// Same Gmail SMTP setup as send-otp.js — reuses the same env vars
// (GMAIL_USER, GMAIL_APP_PASSWORD) so there's only one email
// configuration for the whole project.
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
    },
});

const PAYMONGO_WEBHOOK_SECRET = process.env.PAYMONGO_WEBHOOK_SECRET;
const TICKET_SECRET_KEY = process.env.TICKET_SECRET_KEY;

// Vercel Serverless Functions (Node.js runtime) normally auto-parse JSON
// bodies. We need the RAW body to verify PayMongo's signature, so body
// parsing is disabled (see the `module.exports.config` at the very bottom
// of this file) and we read the raw stream ourselves.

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
// RECEIPT EMAIL — sent after a payment.paid webhook successfully creates
// the ticket. Kept as its own function, called from its own try/catch at
// the call site, so a Gmail/SMTP hiccup can NEVER fail the ticket-issuing
// transaction that already succeeded — the payment is real and the ticket
// is real either way; losing the receipt email is not worth retrying
// (or worse, failing) the whole webhook over.
function formatReceiptDate(date) {
    return date.toLocaleString('en-PH', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Manila',
    });
}

async function sendReceiptEmail({ toEmail, attendeeName, eventName, eventDate, venue, amountPesos, ticketCode, paymentId, qrImageUrl, isTestMode = false }) {
    if (!toEmail) {
        console.error('paymongo-webhook: no attendee email on file, skipping receipt email for', ticketCode);
        return;
    }

    const paidOnLabel = formatReceiptDate(new Date());
    const eventDateLabel = eventDate?.toDate ? formatReceiptDate(eventDate.toDate()) : (eventDate || 'TBA');
    const amountLabel = `₱${Number(amountPesos).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;

    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; border: 1px solid #e2e2e2; border-radius: 12px; overflow: hidden;">
      <div style="background: linear-gradient(135deg, #02030d 0%, #050b3f 45%, #0c1374 100%); padding: 24px 28px; color: #ffffff;">
        <div style="font-size: 12px; letter-spacing: 1px; text-transform: uppercase; opacity: 0.75;">OLLC EventPass</div>
        <div style="font-size: 20px; font-weight: 700; margin-top: 4px;">Payment Receipt</div>
      </div>
      ${isTestMode ? `
      <div style="background: #fff4d6; color: #8a5a00; padding: 10px 28px; font-size: 12px; font-weight: 700; text-align: center;">
        TEST MODE — sandbox payment. No real money was charged and this is not an official receipt.
      </div>` : ''}
      <div style="padding: 24px 28px;">
        <p style="margin: 0 0 18px; color: #1a1a2e; font-size: 14px;">
          Hi ${escapeHtmlEmail(attendeeName)}, your payment was successful and your ticket has been issued. ${isTestMode ? 'This was a test payment made in sandbox mode.' : 'Keep this email as your official proof of payment.'}
        </p>
        <table style="width: 100%; border-collapse: collapse; font-size: 13.5px;">
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Event</td>
            <td style="padding: 8px 0; text-align: right; font-weight: 600; color: #111827;">${escapeHtmlEmail(eventName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Venue</td>
            <td style="padding: 8px 0; text-align: right; color: #111827;">${escapeHtmlEmail(venue || 'TBA')}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Event Date</td>
            <td style="padding: 8px 0; text-align: right; color: #111827;">${escapeHtmlEmail(eventDateLabel)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280; border-top: 1px dashed #e2e2e2;">Ticket Code</td>
            <td style="padding: 8px 0; text-align: right; font-family: 'Courier New', monospace; border-top: 1px dashed #e2e2e2;">${escapeHtmlEmail(ticketCode)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Payment Reference</td>
            <td style="padding: 8px 0; text-align: right; font-family: 'Courier New', monospace; font-size: 12px;">${escapeHtmlEmail(paymentId)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Paid On</td>
            <td style="padding: 8px 0; text-align: right; color: #111827;">${escapeHtmlEmail(paidOnLabel)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280;">Payment Method</td>
            <td style="padding: 8px 0; text-align: right; color: #111827;">GCash</td>
          </tr>
          <tr>
            <td style="padding: 12px 0 0; color: #0c1374; font-weight: 700; font-size: 15px; border-top: 1px solid #e2e2e2;">Amount Paid</td>
            <td style="padding: 12px 0 0; text-align: right; color: #0c1374; font-weight: 700; font-size: 15px; border-top: 1px solid #e2e2e2;">${amountLabel}</td>
          </tr>
        </table>
        <div style="text-align: center; margin: 8px 0 0; padding: 10px 14px; background: #e6f6ec; color: #1a7f43; border-radius: 8px; font-weight: 600; font-size: 13px;">
          ✓ Payment Successful
        </div>
        ${qrImageUrl ? `
        <div style="text-align: center; margin-top: 22px;">
          <div style="font-size: 12px; color: #6b7280; margin-bottom: 8px;">Your ticket QR code</div>
          <img src="${qrImageUrl}" alt="Ticket QR code" width="160" height="160" style="display: inline-block; border: 1px solid #e2e2e2; border-radius: 8px;">
        </div>` : ''}
        <p style="margin: 22px 0 0; font-size: 12px; color: #9ca3af; line-height: 1.6;">
          This is an automated receipt from OLLC EventPass. You can also view this ticket anytime under "My Tickets" in your account. If you did not make this payment, please contact support immediately.
        </p>
      </div>
    </div>`;

    const text = [
        `OLLC EventPass — Payment Receipt`,
        ``,
        ...(isTestMode ? ['*** TEST MODE — sandbox payment, not an official receipt ***', ''] : []),
        `Hi ${attendeeName}, your payment was successful and your ticket has been issued.`,
        ``,
        `Event: ${eventName}`,
        `Venue: ${venue || 'TBA'}`,
        `Event Date: ${eventDateLabel}`,
        `Ticket Code: ${ticketCode}`,
        `Payment Reference: ${paymentId}`,
        `Paid On: ${paidOnLabel}`,
        `Payment Method: GCash`,
        `Amount Paid: ${amountLabel}`,
        ``,
        `Status: Payment Successful`,
        ``,
        `You can view this ticket anytime under "My Tickets" in your account.`,
    ].join('\n');

    await transporter.sendMail({
        from: `"OLLC EventPass" <${process.env.GMAIL_USER}>`,
        to: toEmail,
        subject: `${isTestMode ? '[TEST] ' : ''}Payment Receipt — ${eventName}`,
        text,
        html,
    });
}

function escapeHtmlEmail(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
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
// PayMongo's refund-related events don't all carry the same kind of
// object: some deliver a Refund (has attributes.payment_id), others deliver
// the Payment itself (id is the payment id, refunds listed in
// attributes.refunds). Accept either so a refund is never dropped just
// because of which shape arrived.
function extractRefundInfo(resource) {
    const attrs = resource?.attributes || {};
    const looksLikePayment = resource?.type === 'payment' || Array.isArray(attrs.refunds);

    let paymentId = attrs.payment_id || null;
    let refundId = null;

    if (looksLikePayment) {
        paymentId = paymentId || resource?.id || null;
        const refunds = Array.isArray(attrs.refunds) ? attrs.refunds : [];
        const latest = refunds[refunds.length - 1];
        refundId = latest?.id || null;
    } else {
        refundId = resource?.id || null;
    }

    return { paymentId, refundId };
}

async function handleRefund(resource) {
    const { paymentId, refundId } = extractRefundInfo(resource);

    if (!paymentId) {
        console.error('paymongo-webhook: refund event has no payment id', JSON.stringify(resource)?.slice(0, 500));
        return { status: 'error', message: 'Refund event missing payment id' };
    }

    const ticketDoc = await findTicketByPaymentId(paymentId);

    if (!ticketDoc) {
        // Nothing to void — either the payment never became a ticket, or it's
        // a refund for a payment outside this system. Acknowledge either way
        // so PayMongo doesn't keep retrying.
        console.error('paymongo-webhook: no ticket found for refunded payment', paymentId);
        return { status: 'no_matching_ticket' };
    }

    // Transactional so a duplicate/retried webhook (or refund-ticket.js voiding
    // the same ticket at the same moment) can never decrement registeredCount
    // twice. Once void, this is a no-op.
    const voided = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ticketDoc.ref);
        if (!snap.exists || snap.data().status === 'void') return false;

        tx.update(ticketDoc.ref, {
            status: 'void',
            refundedAt: FieldValue.serverTimestamp(),
            refundId: refundId || null,
        });
        tx.update(ticketDoc.ref.parent.parent, { registeredCount: FieldValue.increment(-1) });
        return true;
    });

    if (!voided) return { status: 'already_voided' };

    return { status: 'voided', ticketCode: ticketDoc.data().ticketCode };
}

async function requestCapacityRefund(paymentId, amountCentavos, outcomeRef) {
    if (!(Number(amountCentavos) > 0)) {
        throw new Error('Cannot refund capacity-exceeded payment without a valid amount');
    }

    const claim = await db.runTransaction(async (tx) => {
        const snap = await tx.get(outcomeRef);
        if (!snap.exists) throw new Error('Capacity refund record not found');

        const outcome = snap.data();
        if (outcome.status === 'refund_submitted') return 'submitted';

        const startedAt = outcome.refundStartedAt?.toMillis ? outcome.refundStartedAt.toMillis() : 0;
        if (outcome.status === 'refund_processing' && Date.now() - startedAt < 30_000) {
            return 'processing';
        }

        tx.update(outcomeRef, {
            status: 'refund_processing',
            refundStartedAt: FieldValue.serverTimestamp(),
        });
        return 'claimed';
    });

    if (claim !== 'claimed') return claim;

    const authorization = `Basic ${Buffer.from(`${process.env.PAYMONGO_SECRET_KEY}:`).toString('base64')}`;

    try {
        // Check for a refund created by an earlier attempt whose response
        // was lost, so webhook retries do not submit a second refund.
        const paymentResponse = await fetch(
            `https://api.paymongo.com/v1/payments/${encodeURIComponent(paymentId)}`,
            { headers: { Authorization: authorization } }
        );
        if (!paymentResponse.ok) throw new Error(`Could not verify payment before refund (${paymentResponse.status})`);

        const paymentPayload = await paymentResponse.json();
        const refunds = paymentPayload?.data?.attributes?.refunds || [];
        const existingRefund = refunds.find((refund) =>
            ['pending', 'processing', 'succeeded'].includes(refund?.attributes?.status ?? refund?.status)
        );

        let refundId = existingRefund?.id || null;
        if (!existingRefund) {
            const refundResponse = await fetch('https://api.paymongo.com/v1/refunds', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: authorization,
                },
                body: JSON.stringify({
                    data: {
                        attributes: {
                            amount: Number(amountCentavos),
                            payment_id: paymentId,
                            reason: 'requested_by_customer',
                        },
                    },
                }),
            });
            const refundPayload = await refundResponse.json();
            if (!refundResponse.ok) {
                throw new Error(`PayMongo capacity refund failed (${refundResponse.status})`);
            }

            const refund = refundPayload?.data;
            const status = refund?.attributes?.status;
            if (!['pending', 'processing', 'succeeded'].includes(status)) {
                throw new Error(`PayMongo returned unexpected refund status: ${status || 'unknown'}`);
            }
            refundId = refund.id || null;
        }

        await outcomeRef.update({
            status: 'refund_submitted',
            refundId,
            refundStartedAt: FieldValue.delete(),
            refundSubmittedAt: FieldValue.serverTimestamp(),
        });
        return 'submitted';
    } catch (err) {
        try {
            await outcomeRef.update({
                status: 'refund_pending',
                refundStartedAt: FieldValue.delete(),
            });
        } catch (updateErr) {
            console.error('paymongo-webhook: failed to release capacity refund claim:', updateErr);
        }
        throw err;
    }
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
    // Logged so the exact event name and payload shape PayMongo sends are
    // always visible in Vercel logs.
    console.log('paymongo-webhook: received', eventType, 'resource type:', resource?.type);

    const refundStatus = resource?.attributes?.status;
    const isRefundEvent =
        eventType === 'payment.refunded' ||
        eventType === 'refund.succeeded';
    const isRefundUpdate =
        eventType === 'payment.refund.updated' ||
        eventType === 'refund.updated';

    // "payment.refunded" / "refund.succeeded" only fire once a refund has
    // succeeded. The *.updated events also fire for pending/failed states, so
    // those only count when the refund's own status is "succeeded".
    if (isRefundEvent || (isRefundUpdate && refundStatus === 'succeeded')) {
        try {
            const result = await handleRefund(resource);
            res.status(200).json(result);
        } catch (err) {
            console.error('paymongo-webhook: refund handling failed:', err);
            res.status(500).json({ status: 'error', message: 'Server error' });
        }
        return;
    }

    if (isRefundUpdate) {
        res.status(200).json({ status: 'ignored', reason: `refund status is ${refundStatus || 'unknown'}` });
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

        // The ticket doc ID is a random ticketCode, so paymentId queries
        // alone cannot prevent two concurrent payments for the same user.
        const eventsRef = eventRef.collection('tickets');
        const existingForUser = await eventsRef.where('uid', '==', uid).limit(1).get();
        if (!existingForUser.empty) {
            const existingPaymentId = existingForUser.docs[0].data().paymentId;
            res.status(200).json({
                status: existingPaymentId === paymentId ? 'already_processed' : 'already_issued',
            });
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
        const claimRef = eventRef.collection('ticketClaims').doc(uid);
        const paymentOutcomeRef = db.collection('payment_outcomes').doc(paymentId);

        const ticketData = {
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
        };

        // The deterministic user claim prevents duplicate tickets, while
        // the event read makes capacity authoritative at issuance time.
        const issuance = await db.runTransaction(async (tx) => {
            const [paymentOutcomeSnap, claimSnap, currentEventSnap] = await Promise.all([
                tx.get(paymentOutcomeRef),
                tx.get(claimRef),
                tx.get(eventRef),
            ]);

            if (paymentOutcomeSnap.exists) return { status: 'capacity_refund' };
            if (claimSnap.exists) {
                return { status: 'already_issued' };
            }
            if (!currentEventSnap.exists) return { status: 'event_missing' };

            const currentEvent = currentEventSnap.data();
            const capacity = Number(currentEvent.capacity) || 0;
            const registeredCount = Number(currentEvent.registeredCount) || 0;
            if (capacity > 0 && registeredCount >= capacity) {
                tx.create(paymentOutcomeRef, {
                    eventId,
                    paymentId,
                    amountCentavos: Number(attrs.amount) || 0,
                    reason: 'capacity_exceeded',
                    status: 'refund_pending',
                    createdAt: FieldValue.serverTimestamp(),
                });
                return { status: 'capacity_full' };
            }

            tx.create(claimRef, {
                uid,
                paymentId,
                ticketCode,
                createdAt: FieldValue.serverTimestamp(),
            });
            tx.create(ticketRef, ticketData);
            tx.update(eventRef, { registeredCount: FieldValue.increment(1) });
            return { status: 'created' };
        });

        if (issuance.status === 'capacity_full' || issuance.status === 'capacity_refund') {
            const refundStatus = await requestCapacityRefund(
                paymentId,
                attrs.amount,
                paymentOutcomeRef
            );
            if (refundStatus === 'processing') {
                res.status(503).json({
                    status: 'retry',
                    message: 'Capacity refund is still processing. Please retry this webhook.',
                });
                return;
            }
            res.status(200).json({
                status: 'capacity_refund_submitted',
            });
            return;
        }

        if (issuance.status === 'event_missing') {
            throw new Error(`Event ${eventId} no longer exists for paid payment ${paymentId}`);
        }

        if (issuance.status === 'already_issued') {
            res.status(200).json({ status: 'already_issued' });
            return;
        }

        // ---- Receipt email — proof of successful payment ----
        // Isolated on purpose: the payment already succeeded and the ticket
        // already exists at this point, so an email/SMTP failure here must
        // never turn into a 500 (which would make PayMongo retry a webhook
        // that already fully succeeded, and could double-process the
        // ticket logic above). Log and move on.
        try {
            // Test-mode payments get a banner on the receipt. Goes away on its own
            // once live keys are in use (livemode true / sk_live_ key).
            const isTestMode =
                attrs.livemode === false ||
                (process.env.PAYMONGO_SECRET_KEY || '').startsWith('sk_test_');

            await sendReceiptEmail({
                toEmail: userData.email || '',
                attendeeName,
                eventName,
                eventDate: eventData.eventDate,
                venue: eventData.venue || '',
                amountPesos,
                ticketCode,
                paymentId,
                qrImageUrl,
                isTestMode,
            });
        } catch (emailErr) {
            console.error('paymongo-webhook: receipt email failed to send for ticket', ticketCode, emailErr);
        }

        res.status(200).json({ status: 'success' });
    } catch (err) {
        console.error('paymongo-webhook failed:', err);
        // 500 so PayMongo retries — this was a real processing error, not a
        // rejected/irrelevant event.
        res.status(500).json({ status: 'error', message: 'Server error' });
    }
};

// MUST stay AFTER `module.exports = async (req, res) => {...}` above.
// Assigning module.exports replaces the whole export object, so a
// `.config` set before that assignment is silently thrown away — Vercel
// would then auto-parse the body, the raw stream would already be consumed,
// and getRawBody() would hang until the function times out.
module.exports.config = {
    api: {
        bodyParser: false,
    },
};