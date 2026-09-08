// api/create-payment.js
//
// Vercel serverless function — handles two related PayMongo actions,
// dispatched by req.body.action, same merge pattern as cloudinary.js
// (sign+delete combined into one function). Combined here to stay under
// the Vercel Hobby plan's 12-function cap — adding a standalone
// refund-ticket.js pushed the project to 13 and broke deployment.
//
//   action: "create" (default if omitted, for backward compatibility
//            with existing callers that don't send an action field)
//     -> Creates a PayMongo GCash payment link for a ticket purchase.
//        Called when a signed-in user clicks "Register/Buy Ticket" on
//        event-details.html.
//
//   action: "refund"
//     -> Requests a refund for the caller's own ticket. Called from the
//        "Cancel / Request Refund" button on my-tickets.html.
//
// ---- action: create ----
// Flow:
//   1. Verify the user's Firebase ID token (who is buying)
//   2. Look up the event in Firestore (real price, not trusted from client)
//   3. Check the user doesn't already have a ticket for this event
//   4. Create a PayMongo Payment Intent + GCash payment method
//   5. Return the checkout URL for the browser to redirect to
//
// The actual ticket is NOT created here — it's created by
// paymongo-webhook.js only after PayMongo confirms payment succeeded.
// This prevents a user from getting a free ticket by just calling
// this endpoint without actually paying.
//
// Event field: events/{eventId} has a `name` field (event title) and a
// numeric `price` field, in PHP pesos (e.g. price: 250 means ₱250.00).
//
// NOTE: ticket documents are keyed by a randomly-generated ticketCode
// (not a deterministic {uid}_{eventId} id), because scan-ticket.js looks
// tickets up by ticketCode at the door. That means the "does this user
// already have a ticket for this event" check below has to be a QUERY
// (where uid == uid) instead of a single doc().get() by a predictable id.
//
// ---- action: refund ----
// Does NOT flip the ticket's status to 'void' itself. It only asks
// PayMongo to refund the underlying payment. The ticket only actually
// becomes 'void' once paymongo-webhook.js's handleRefund() receives
// PayMongo's confirmation that the refund succeeded (payment.refunded /
// payment.refund.updated with status: "succeeded"). Same reasoning as
// action:create never issuing a ticket directly — only the webhook does,
// after payment/refund is confirmed. Never trust "I asked for X" as
// proof X actually happened; only the payment gateway's own
// confirmation is trusted to change ticket state.
//
// Flow:
//   1. Verify the caller's Firebase ID token
//   2. Look up events/{eventId}/tickets/{ticketCode}
//   3. Verify the ticket belongs to this caller (ticket.uid === uid)
//   4. Verify it's refundable: status === 'issued' (not yet checked in,
//      not already void) and has a paymentId (i.e. it was actually paid
//      for via PayMongo — tickets from get-ticket.js's free/direct path
//      have no paymentId and can't be refunded)
//   5. Transactionally mark refundRequestedAt so a double-click or retry
//      can't fire two refund requests for the same ticket
//   6. Call PayMongo's Refunds API
//   7. Return success — the actual status flip happens asynchronously via
//      the webhook, so the response tells the client to expect a short
//      delay before the ticket shows as refunded/cancelled.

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
const SITE_URL = process.env.SITE_URL || 'https://ollc-eventpass.vercel.app';

// Same cooldown reasoning as send-otp.js's resend window — long enough
// that a webhook round-trip has time to land, short enough that a
// genuinely stuck request doesn't lock the user out for good.
const REFUND_REQUEST_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutes

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// PayMongo requires Basic Auth using the secret key as the username, no password
function paymongoAuthHeader() {
    const encoded = Buffer.from(`${PAYMONGO_SECRET_KEY}:`).toString('base64');
    return `Basic ${encoded}`;
}

// ---------------------------------------------------------------------
// action: create
// ---------------------------------------------------------------------
async function handleCreate(req, res, uid) {
    const eventId = String(req.body?.eventId || '').trim();

    if (!eventId) {
        res.status(400).json({ status: 'error', message: 'No event specified' });
        return;
    }

    try {
        // ---- Look up the event and its REAL price (never trust client) ----
        const eventSnap = await db.collection('events').doc(eventId).get();

        if (!eventSnap.exists) {
            res.status(404).json({ status: 'error', message: 'Event not found' });
            return;
        }

        const eventData = eventSnap.data();
        const price = Number(eventData.price);

        if (!price || price <= 0) {
            res.status(400).json({ status: 'error', message: 'This event has no valid price set' });
            return;
        }

        // ---- Prevent duplicate purchase (1 ticket per user per event) ----
        // Ticket doc IDs are random ticketCodes, not {uid}_{eventId}, so this
        // has to be a query on the `uid` field rather than a direct doc get.
        const existingTicketQuery = await db
            .collection('events').doc(eventId)
            .collection('tickets')
            .where('uid', '==', uid)
            .limit(1)
            .get();

        if (!existingTicketQuery.empty) {
            res.status(409).json({ status: 'error', message: 'You already have a ticket for this event' });
            return;
        }

        // ---- Get the user's info for the receipt/payment record ----
        const userSnap = await db.collection('users').doc(uid).get();
        const userData = userSnap.exists ? userSnap.data() : {};
        const attendeeName = userData.name || 'OLLC EventPass User';
        const attendeeEmail = userData.email;

        // PayMongo amounts are in centavos (smallest currency unit)
        const amountInCentavos = Math.round(price * 100);

        // ---- Create a PayMongo Payment Intent ----
        const intentRes = await fetch('https://api.paymongo.com/v1/payment_intents', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': paymongoAuthHeader(),
            },
            body: JSON.stringify({
                data: {
                    attributes: {
                        amount: amountInCentavos,
                        payment_method_allowed: ['gcash'],
                        payment_method_options: {
                            gcash: { redirect: {} },
                        },
                        currency: 'PHP',
                        capture_type: 'automatic',
                        // IMPORTANT: PayMongo's payment.paid webhook delivers a
                        // Payment resource, not the Payment Intent, and does not
                        // reliably carry `metadata` over. `description` IS
                        // documented to propagate to the Payment resource, so we
                        // encode our identifiers into it in a fixed, parseable
                        // format and read that back in paymongo-webhook.js
                        // instead of depending on metadata being present there.
                        description: `oe|${uid}|${eventId}`,
                        statement_descriptor: (eventData.name || 'OLLC EventPass').slice(0, 22),
                        metadata: {
                            uid,
                            eventId,
                        },
                    },
                },
            }),
        });

        const intentData = await intentRes.json();

        if (!intentRes.ok) {
            console.error('PayMongo intent error:', intentData);
            res.status(502).json({ status: 'error', message: 'Could not start payment. Please try again.' });
            return;
        }

        const paymentIntentId = intentData.data.id;
        const clientKey = intentData.data.attributes.client_key;

        // ---- Create the GCash Payment Method ----
        const methodRes = await fetch('https://api.paymongo.com/v1/payment_methods', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': paymongoAuthHeader(),
            },
            body: JSON.stringify({
                data: {
                    attributes: {
                        type: 'gcash',
                        billing: {
                            name: attendeeName,
                            email: attendeeEmail,
                        },
                    },
                },
            }),
        });

        const methodData = await methodRes.json();

        if (!methodRes.ok) {
            console.error('PayMongo payment method error:', methodData);
            res.status(502).json({ status: 'error', message: 'Could not start payment. Please try again.' });
            return;
        }

        const paymentMethodId = methodData.data.id;

        // ---- Attach the payment method to the intent, get GCash checkout URL ----
        const attachRes = await fetch(
            `https://api.paymongo.com/v1/payment_intents/${paymentIntentId}/attach`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': paymongoAuthHeader(),
                },
                body: JSON.stringify({
                    data: {
                        attributes: {
                            payment_method: paymentMethodId,
                            client_key: clientKey,
                            return_url: `${SITE_URL}/payment-success.html?eventId=${eventId}`,
                        },
                    },
                }),
            }
        );

        const attachData = await attachRes.json();

        if (!attachRes.ok) {
            console.error('PayMongo attach error:', attachData);
            res.status(502).json({ status: 'error', message: 'Could not start payment. Please try again.' });
            return;
        }

        const checkoutUrl = attachData.data.attributes.next_action?.redirect?.url;

        if (!checkoutUrl) {
            console.error('No checkout URL returned:', attachData);
            res.status(502).json({ status: 'error', message: 'Could not start payment. Please try again.' });
            return;
        }

        res.status(200).json({ status: 'success', checkoutUrl });

    } catch (err) {
        console.error('create-payment (create) failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
}

// ---------------------------------------------------------------------
// action: refund
// ---------------------------------------------------------------------
async function handleRefund(req, res, uid) {
    const eventId = String(req.body?.eventId || '').trim();
    const ticketCode = String(req.body?.ticketCode || '').trim();

    if (!eventId || !ticketCode) {
        res.status(400).json({ status: 'error', message: 'eventId and ticketCode are required' });
        return;
    }

    const ticketRef = db.collection('events').doc(eventId).collection('tickets').doc(ticketCode);

    try {
        // ---- Look up + validate + claim the ticket, all inside one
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

        // ---- Ask PayMongo to refund the payment ----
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

        // ---- Refund request accepted by PayMongo. The ticket doc still
        // shows status: 'issued' right now — it flips to 'void' once
        // paymongo-webhook.js's handleRefund() receives confirmation. ----
        res.status(200).json({
            status: 'success',
            message: 'Refund requested. Your ticket will update automatically once the refund is confirmed.',
            refundId: refundData?.data?.id || null,
        });
    } catch (err) {
        console.error('create-payment (refund) failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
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

    // ---- Authenticate the caller (shared by both actions) ----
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

    // Default to "create" when action is omitted, so existing callers
    // (event-details.js) that don't send an action field keep working
    // unchanged.
    const action = req.body?.action || 'create';

    if (action === 'create') {
        await handleCreate(req, res, uid);
        return;
    }

    if (action === 'refund') {
        await handleRefund(req, res, uid);
        return;
    }

    res.status(400).json({ status: 'error', message: "action must be 'create' or 'refund'" });
};