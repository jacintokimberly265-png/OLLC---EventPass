// api/create-payment.js
//
// Vercel serverless function — creates a PayMongo GCash payment link
// for a specific event ticket purchase. Called when a signed-in user
// clicks "Register/Buy Ticket" on event-details.html.
//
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

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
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

    // ---- 1. Authenticate the user ----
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

    if (decodedToken.otpAuthTime == null || decodedToken.otpAuthTime !== decodedToken.auth_time) {
        res.status(403).json({ status: 'error', message: 'Please complete the verification code step first.' });
        return;
    }

    const uid = decodedToken.uid;
    const eventId = String(req.body?.eventId || '').trim();

    if (!eventId) {
        res.status(400).json({ status: 'error', message: 'No event specified' });
        return;
    }

    try {
        // ---- 2. Look up the event and its REAL price (never trust client) ----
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

        // ---- 2b. Event must be open for sale (draft events are publicly
        // readable, so knowing an eventId must not be enough to buy one) ----
        if (!['upcoming', 'ongoing', 'active'].includes(eventData.status)) {
            res.status(400).json({ status: 'error', message: 'This event is not open for ticket sales' });
            return;
        }
        const endTs = eventData.eventEndDate && eventData.eventEndDate.toDate ? eventData.eventEndDate.toDate() : null;
        if (endTs && endTs <= new Date()) {
            res.status(400).json({ status: 'error', message: 'This event has already ended' });
            return;
        }
        if ((eventData.capacity || 0) > 0 && (eventData.registeredCount || 0) >= eventData.capacity) {
            res.status(409).json({ status: 'error', message: 'This event is sold out' });
            return;
        }

        // ---- 3. Prevent duplicate purchase (1 ticket per user per event) ----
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

        // ---- 4. Get the user's info for the receipt/payment record ----
        const userSnap = await db.collection('users').doc(uid).get();
        const userData = userSnap.exists ? userSnap.data() : {};
        const attendeeName = userData.name || decodedToken.name || 'OLLC EventPass User';
        const attendeeEmail = userData.email || decodedToken.email;

        // PayMongo amounts are in centavos (smallest currency unit)
        const amountInCentavos = Math.round(price * 100);

        // ---- 5. Create a PayMongo Payment Intent ----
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

        // ---- 6. Create the GCash Payment Method ----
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

        // ---- 7. Attach the payment method to the intent, get GCash checkout URL ----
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
        console.error('create-payment failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
};