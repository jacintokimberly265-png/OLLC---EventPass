// api/refund-ticket.js
//
// Vercel serverless function — lets a signed-in attendee request a refund
// for their own ticket. Called from a "Cancel / Request Refund" button on
// my-tickets.html.
//
// IMPORTANT: this endpoint does NOT flip the ticket's status to 'void'
// itself. It only asks PayMongo to refund the underlying payment. The
// ticket only actually becomes 'void' once paymongo-webhook.js's
// handleRefund() receives PayMongo's confirmation that the refund
// succeeded (payment.refunded / payment.refund.updated with
// status: "succeeded"). This mirrors how create-payment.js never issues
// a ticket directly either — only the webhook does, after payment is
// confirmed. Same reasoning here: never trust "I asked for X" as proof
// that X actually happened; only the payment gateway's own confirmation
// is trusted to change ticket state.
//
// Flow:
//   1. Verify the caller's Firebase ID token
//   2. Look up events/{eventId}/tickets/{ticketCode}
//   3. Verify the ticket belongs to this caller (ticket.uid === uid)
//   4. Verify it's refundable: status === 'issued' (not yet checked in,
//      not already void) and has a paymentId (i.e. it was actually paid
//      for via PayMongo — tickets from get-ticket.js's free/direct path
//      have no paymentId and can't be refunded through this endpoint)
//   5. Transactionally mark refundRequestedAt so a double-click or retry
//      can't fire two refund requests for the same ticket
//   6. Call PayMongo's Refunds API
//   7. Return success — the actual status flip happens asynchronously via
//      the webhook, so the response tells the client to expect a short
//      delay before the ticket shows as refunded/cancelled.
//
// Env vars required (all already used elsewhere in this project):
//   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
//   PAYMONGO_SECRET_KEY

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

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
const auth = getAuth();

const PAYMONGO_SECRET_KEY = process.env.PAYMONGO_SECRET_KEY;

// Same cooldown reasoning as send-otp.js's resend window — long enough
// that a webhook round-trip has time to land, short enough that a
// genuinely stuck request doesn't lock the user out for good.
const REFUND_REQUEST_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutes

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function paymongoAuthHeader() {
    const encoded = Buffer.from(`${PAYMONGO_SECRET_KEY}:`).toString('base64');
    return `Basic ${encoded}`;
}

module.exports = async (req, res) => {
    setCors(res);

    if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
    }

    if (req.method !== 'POST') {
        res.status(405).json({ status: 'error', message: 'Method not allowed' });
        return;
    }

    // ---- 1. Authenticate the caller ----
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

    if (!idToken) {
        res.status(401).json({ status: 'error', message: 'Not authorized' });
        return;
    }

    let decodedToken;
    try {
        decodedToken = await auth.verifyIdToken(idToken);
    } catch (err) {
        res.status(401).json({ status: 'error', message: 'Not authorized' });
        return;
    }

    const uid = decodedToken.uid;
    const eventId = String(req.body?.eventId || '').trim();
    const ticketCode = String(req.body?.ticketCode || '').trim();

    if (!eventId || !ticketCode) {
        res.status(400).json({ status: 'error', message: 'eventId and ticketCode are required' });
        return;
    }

    const ticketRef = db.collection('events').doc(eventId).collection('tickets').doc(ticketCode);

    try {
        // ---- 2-5. Look up + validate + claim the ticket, all inside one
        // transaction so a double-click can't slip two refund requests
        // through before the first one sets refundRequestedAt. ----
        const claim = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ticketRef);

            if (!snap.exists) {
                return { ok: false, httpStatus: 404, message: 'Ticket not found' };
            }

            const ticket = snap.data();

            if (ticket.uid !== uid) {
                // Same "don't leak existence" posture as other admin/owner
                // checks in this codebase (e.g. set-user-disabled.js) —
                // a mismatched owner just looks like "not found" here.
                return { ok: false, httpStatus: 404, message: 'Ticket not found' };
            }

            if (ticket.status === 'void') {
                return { ok: false, httpStatus: 409, message: 'This ticket has already been refunded.' };
            }

            if (ticket.status === 'used') {
                return { ok: false, httpStatus: 409, message: "This ticket has already been checked in and can't be refunded." };
            }

            if (ticket.status !== 'issued') {
                return { ok: false, httpStatus: 409, message: 'This ticket is not eligible for a refund.' };
            }

            if (!ticket.paymentId) {
                // No PayMongo payment on record — e.g. a free ticket issued
                // via get-ticket.js's direct path. Nothing to refund.
                return { ok: false, httpStatus: 400, message: 'This ticket has no associated payment to refund.' };
            }

            const lastRequestedMs = ticket.refundRequestedAt?.toMillis ? ticket.refundRequestedAt.toMillis() : 0;
            if (lastRequestedMs && Date.now() - lastRequestedMs < REFUND_REQUEST_COOLDOWN_MS) {
                return {
                    ok: false,
                    httpStatus: 409,
                    message: 'A refund for this ticket is already being processed. Please wait a few minutes.',
                };
            }

            tx.update(ticketRef, { refundRequestedAt: FieldValue.serverTimestamp() });

            return { ok: true, paymentId: ticket.paymentId, amountPesos: Number(ticket.amount || 0) };
        });

        if (!claim.ok) {
            res.status(claim.httpStatus).json({ status: 'error', message: claim.message });
            return;
        }

        // ---- 6. Ask PayMongo to refund the payment ----
        const amountInCentavos = Math.round(claim.amountPesos * 100);

        const refundRes = await fetch('https://api.paymongo.com/v1/refunds', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': paymongoAuthHeader(),
            },
            body: JSON.stringify({
                data: {
                    attributes: {
                        amount: amountInCentavos,
                        payment_id: claim.paymentId,
                        reason: 'requested_by_customer',
                    },
                },
            }),
        });

        const refundData = await refundRes.json();

        if (!refundRes.ok) {
            console.error('PayMongo refund error:', refundData);

            // Roll back the cooldown claim so the user isn't locked out for
            // 2 minutes over a refund that never actually started.
            await ticketRef.update({ refundRequestedAt: FieldValue.delete() });

            const paymongoMessage = refundData?.errors?.[0]?.detail;
            res.status(502).json({
                status: 'error',
                message: paymongoMessage || 'Could not process the refund. Please try again or contact support.',
            });
            return;
        }

        // ---- 7. Refund request accepted by PayMongo. The ticket doc still
        // shows status: 'issued' right now — it flips to 'void' once
        // paymongo-webhook.js's handleRefund() receives confirmation. ----
        res.status(200).json({
            status: 'success',
            message: 'Refund requested. Your ticket will update automatically once the refund is confirmed.',
            refundId: refundData?.data?.id || null,
        });
    } catch (err) {
        console.error('refund-ticket failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
};