// api/get-ticket.js
//
// Vercel serverless function — replaces get-ticket.php.
// Issues a ticket for the logged-in user for a given event, generates a
// signed QR code image, uploads it to Cloudinary, and saves the ticket
// (including the QR image URL) in Firestore.
//
// Firestore layout used:
//   events/{eventId}                        <- event doc (name, eventDate, venue, etc.)
//   events/{eventId}/tickets/{ticketDocId}   <- one doc per issued ticket
//
// Expects a POST request with:
//   Authorization: Bearer <firebase-id-token>
//   body: { eventId: "ml-tournament-2026" }
//
// Requires these npm packages (add to package.json):
//   npm install qrcode cloudinary firebase-admin
//
// Requires these Vercel environment variables:
//   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
//   CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET
//   TICKET_SECRET_KEY  (any long random string — replaces the old PHP constant)

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { v2: cloudinary } = require('cloudinary');

if (!getApps().length) {
    initializeApp({
        credential: cert({
            projectId: process.env.FIREBASE_PROJECT_ID,
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
            privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
        }),
    });
}

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
});

const db = getFirestore();
const auth = getAuth();
const TICKET_SECRET_KEY = process.env.TICKET_SECRET_KEY;

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// Uploads a QR code (as a Data URI) to Cloudinary and returns the hosted URL.
// Using a Data URI upload avoids ever writing the image to local disk,
// which matters on Vercel since serverless functions have no persistent
// filesystem (unlike the old PHP version's `tickets_qr/` folder on a
// normal server).
async function uploadQrToCloudinary(qrContent, ticketCode) {
    const dataUri = await QRCode.toDataURL(qrContent, {
        errorCorrectionLevel: 'L', // matches QR_ECLEVEL_L from the old PHP version
        margin: 2,
        width: 400,
    });

    const uploadResult = await cloudinary.uploader.upload(dataUri, {
        folder: 'tickets_qr',
        public_id: `qr_${ticketCode}`,
        overwrite: false,
    });

    return uploadResult.secure_url;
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

    try {
        // ---- 1. Auth check (replaces $_SESSION['user_id']) ----
        const authHeader = req.headers.authorization || '';
        const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

        if (!idToken) {
            res.status(401).json({ status: 'error', message: 'Not logged in.' });
            return;
        }

        let decodedToken;
        try {
            decodedToken = await auth.verifyIdToken(idToken);
        } catch (err) {
            res.status(401).json({ status: 'error', message: 'Invalid or expired session.' });
            return;
        }

        if (decodedToken.otpAuthTime == null || decodedToken.otpAuthTime !== decodedToken.auth_time) {
            res.status(403).json({ status: 'error', message: 'Please complete the verification code step first.' });
            return;
        }

        const uid = decodedToken.uid;

        // ---- 2. Look up the event ----
        const eventId = (req.body && req.body.eventId) || '';
        if (!eventId) {
            res.status(400).json({ status: 'error', message: 'No event specified.' });
            return;
        }

        const eventRef = db.collection('events').doc(eventId);
        const eventSnap = await eventRef.get();

        if (!eventSnap.exists) {
            res.status(404).json({ status: 'error', message: 'Event not found.' });
            return;
        }

        const event = eventSnap.data();

        // ---- 2b. SECURITY: this route issues tickets WITHOUT payment, so it
        // must never work for paid events. Paid tickets are only created by
        // paymongo-webhook.js after PayMongo confirms the payment. ----
        if (Number(event.price) > 0) {
            res.status(403).json({ status: 'error', message: 'This event requires payment. Please use Buy Ticket.' });
            return;
        }

        // ---- 2c. Event must be open for registration ----
        if (!['upcoming', 'ongoing', 'active'].includes(event.status)) {
            res.status(400).json({ status: 'error', message: 'This event is not open for registration.' });
            return;
        }
        const endTs = event.eventEndDate && event.eventEndDate.toDate ? event.eventEndDate.toDate() : null;
        if (endTs && endTs <= new Date()) {
            res.status(400).json({ status: 'error', message: 'This event has already ended.' });
            return;
        }
        if ((event.capacity || 0) > 0 && (event.registeredCount || 0) >= event.capacity) {
            res.status(409).json({ status: 'error', message: 'This event is sold out.' });
            return;
        }

        // ---- 3. Look up the current user's profile ----
        const userSnap = await db.collection('users').doc(uid).get();
        const currentUser = userSnap.exists ? userSnap.data() : {};

        const attendeeName = currentUser.name || decodedToken.name || 'Attendee';
        const attendeeEmail = currentUser.email || decodedToken.email || '';

        // ---- 4. Prevent duplicate tickets for the same event ----
        const ticketsRef = eventRef.collection('tickets');
        const existing = await ticketsRef
            .where('uid', '==', uid)
            .limit(1)
            .get();

        if (!existing.empty) {
            res.status(200).json({
                status: 'duplicate',
                message: 'You already have a ticket for this event.',
                ticketId: existing.docs[0].id,
            });
            return;
        }

        // ---- 5. Generate a unique ticket code ----
        const ticketCode = crypto.randomBytes(8).toString('hex').toUpperCase();

        // ---- 6. Sign it — this is what makes the QR code unforgeable ----
        const payload = `${ticketCode}|${eventId}`;
        const signature = crypto
            .createHmac('sha256', TICKET_SECRET_KEY)
            .update(payload)
            .digest('hex');
        const qrContent = `${payload}|${signature}`;

        // ---- 7. Generate the QR image and upload it to Cloudinary ----
        const qrImageUrl = await uploadQrToCloudinary(qrContent, ticketCode);

        // ---- 8. Save the ticket in Firestore ----
        const ticketData = {
            ticketCode,
            eventId,
            eventName: event.name || '',
            eventDate: event.eventDate || null,
            venue: event.venue || '',
            uid,
            attendeeName,
            attendeeEmail,
            // scan-ticket.js's transaction success response reads
            // ticket.attendee_name / ticket.event_name (snake_case) —
            // without these mirrors that response field is always
            // undefined. Same dual-field pattern paymongo-webhook.js
            // already uses for cross-consumer compatibility.
            attendee_name: attendeeName,
            event_name: event.name || '',
            status: 'issued',           // 'issued' | 'used'
            signature,
            qrImageUrl,                  // <-- stored QR image, hosted on Cloudinary
            scannedAt: null,
            scannedBy: null,
            createdAt: FieldValue.serverTimestamp(),
        };

        // Doc ID must be the ticketCode itself, NOT an auto-generated ID —
        // scan-ticket.js looks tickets up by
        // db.collection('events').doc(eventId).collection('tickets').doc(ticketCode),
        // so an auto-ID doc here would never be found at the door (404
        // "Ticket not found" on every scan). Same pattern paymongo-webhook.js
        // already uses for paid tickets.
        const newTicketRef = ticketsRef.doc(ticketCode);

        const claimRef = eventRef.collection('ticketClaims').doc(uid);
        const issuance = await db.runTransaction(async (tx) => {
            const [claimSnap, currentEventSnap] = await Promise.all([
                tx.get(claimRef),
                tx.get(eventRef),
            ]);

            if (!currentEventSnap.exists) return { status: 'missing_event' };

            const currentEvent = currentEventSnap.data();
            if (Number(currentEvent.price) > 0) return { status: 'requires_payment' };
            if (!['upcoming', 'ongoing', 'active'].includes(currentEvent.status)) {
                return { status: 'closed' };
            }

            const currentEndTs = currentEvent.eventEndDate?.toDate
                ? currentEvent.eventEndDate.toDate()
                : currentEvent.eventEndDate
                    ? new Date(currentEvent.eventEndDate)
                    : null;
            if (currentEndTs && currentEndTs <= new Date()) return { status: 'ended' };

            const currentCapacity = Number(currentEvent.capacity) || 0;
            const currentCount = Number(currentEvent.registeredCount) || 0;
            if (currentCapacity > 0 && currentCount >= currentCapacity) {
                return { status: 'sold_out' };
            }

            if (claimSnap.exists) {
                return { status: 'duplicate', ticketId: claimSnap.data().ticketCode };
            }

            tx.create(claimRef, {
                uid,
                ticketCode,
                createdAt: FieldValue.serverTimestamp(),
            });
            tx.create(newTicketRef, ticketData);
            tx.update(eventRef, { registeredCount: FieldValue.increment(1) });
            return { status: 'ok' };
        });

        if (issuance.status === 'duplicate') {
            res.status(200).json({
                status: 'duplicate',
                message: 'You already have a ticket for this event.',
                ticketId: issuance.ticketId,
            });
            return;
        }
        if (issuance.status !== 'ok') {
            const responses = {
                missing_event: [404, 'Event not found.'],
                requires_payment: [403, 'This event requires payment. Please use Buy Ticket.'],
                closed: [400, 'This event is not open for registration.'],
                ended: [400, 'This event has already ended.'],
                sold_out: [409, 'This event is sold out.'],
            };
            const [statusCode, message] = responses[issuance.status];
            res.status(statusCode).json({ status: 'error', message });
            return;
        }

        res.status(200).json({
            status: 'ok',
            ticketId: newTicketRef.id,
            ticketCode,
            qrImageUrl,
        });
    } catch (err) {
        console.error('get-ticket failed:', err);
        res.status(500).json({ status: 'error', message: 'Could not issue ticket.' });
    }
};