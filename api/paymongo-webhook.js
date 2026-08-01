// api/paymongo-webhook.js
//
// Vercel serverless function — receives PayMongo webhook events and, once a
// GCash payment for a ticket has actually succeeded, creates the ticket
// document in Firestore. This is the ONLY place tickets get created, which
// is what stops someone from getting a free ticket just by calling
// create-payment.js without paying.
//
// Configure this endpoint's URL (https://<your-site>/api/paymongo-webhook)
// in the PayMongo Dashboard -> Developers -> Webhooks, subscribed to at
// least the "payment_intent.succeeded" event, and copy the "Signing Secret"
// PayMongo gives you into the PAYMONGO_WEBHOOK_SECRET env var on Vercel.
//
// Ticket doc written to: events/{eventId}/tickets/{uid}_{eventId}
// (same path create-payment.js checks to prevent duplicate purchases)

const crypto = require('crypto');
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

const PAYMONGO_WEBHOOK_SECRET = process.env.PAYMONGO_WEBHOOK_SECRET;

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
    const resource = event?.data?.attributes?.data;

    // We only care about a payment intent that actually succeeded.
    if (eventType !== 'payment_intent.succeeded') {
        // Acknowledge everything else so PayMongo doesn't keep retrying it.
        res.status(200).json({ status: 'ignored', eventType: eventType || 'unknown' });
        return;
    }

    try {
        const attrs = resource?.attributes || {};
        const metadata = attrs.metadata || {};
        const { uid, eventId, ticketId } = metadata;

        if (!uid || !eventId || !ticketId) {
            console.error('paymongo-webhook: missing metadata on payment intent', resource?.id);
            // 200 so PayMongo doesn't retry a payment we can never reconcile;
            // this should never happen since create-payment.js always sets it.
            res.status(200).json({ status: 'error', message: 'Missing metadata' });
            return;
        }

        const ticketRef = db
            .collection('events').doc(eventId)
            .collection('tickets').doc(ticketId);

        // Idempotency: PayMongo may send the same event more than once.
        const existing = await ticketRef.get();
        if (existing.exists) {
            res.status(200).json({ status: 'already_processed' });
            return;
        }

        // Pull the payment id (for the receipt) out of the intent's payments list.
        const paymentId = attrs.payments?.[0]?.data?.id || resource?.id;
        const amountPesos = (attrs.amount || 0) / 100;

        // Look up event + user for display fields on the receipt.
        const [eventSnap, userSnap] = await Promise.all([
            db.collection('events').doc(eventId).get(),
            db.collection('users').doc(uid).get(),
        ]);

        const eventData = eventSnap.exists ? eventSnap.data() : {};
        const userData = userSnap.exists ? userSnap.data() : {};

        await ticketRef.set({
            ticketId,
            uid,
            eventId,
            eventName: eventData.name || 'Event',
            eventDate: eventData.date || '',
            eventVenue: eventData.venue || '',
            attendeeName: userData.name || 'OLLC EventPass User',
            attendeeEmail: userData.email || '',
            amount: amountPesos,
            currency: 'PHP',
            paymentIntentId: resource.id,
            paymentId,
            status: 'paid',
            checkedIn: false,
            createdAt: FieldValue.serverTimestamp(),
        });

        res.status(200).json({ status: 'success' });
    } catch (err) {
        console.error('paymongo-webhook failed:', err);
        // 500 so PayMongo retries — this was a real processing error, not a
        // rejected/irrelevant event.
        res.status(500).json({ status: 'error', message: 'Server error' });
    }
};