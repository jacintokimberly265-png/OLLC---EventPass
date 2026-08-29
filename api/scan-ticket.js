// api/scan-ticket.js
//
// Vercel serverless function — replaces scan-ticket.php.
// Runs on Node.js, keeps TICKET_SECRET_KEY and the Firebase service
// account credentials server-side. Deployed for free on Vercel's
// Hobby plan, no credit card required.
//
// Data model (Firestore):
//   users/{uid}                              -> { name, email, role }
//   events/{eventId}/tickets/{ticketCode}     -> { attendee_name, event_name,
//                                                  status: 'issued'|'used'|'void',
//                                                  scanned_at, scanned_by }
//   scan_logs/{autoId}                        -> { ticket_code, event_id,
//                                                  scanned_by, result, created_at }
//
// QR payload format (unchanged from the PHP version):
//   ticketCode|eventId|hmacSignature

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const crypto = require('crypto');

// ---- Firebase Admin init (only once per cold start) ----
// Uses the modern modular Admin SDK API (firebase-admin v12+) instead of
// the legacy admin.apps.length / admin.initializeApp() namespaced style,
// which broke under the installed firebase-admin version.
if (!getApps().length) {
    initializeApp({
        credential: cert({
            projectId: process.env.FIREBASE_PROJECT_ID,
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
            // Vercel env vars store the key with literal "\n" — convert back to real newlines
            privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
        }),
    });
}

const db = getFirestore();
const auth = getAuth();
const TICKET_SECRET_KEY = process.env.TICKET_SECRET_KEY;

async function logScan(ticketCode, eventId, staffId, result) {
    try {
        await db.collection('scan_logs').add({
            ticket_code: ticketCode || null,
            event_id: eventId || null,
            scanned_by: staffId || null,
            result,
            created_at: FieldValue.serverTimestamp(),
        });
    } catch (err) {
        // Logging failures shouldn't block the scan response
        console.error('logScan failed:', err);
    }
}

function setCors(res) {
    // Restrict this to your actual Firebase Hosting domain in production
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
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

    // ---- 1. Authenticate the staff member via Firebase ID token ----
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

    const staffId = decodedToken.uid;

    // ---- 2. Confirm this uid has the 'staff' role in Firestore ----
    const userSnap = await db.collection('users').doc(staffId).get();
    if (!userSnap.exists || userSnap.data().role !== 'staff') {
        res.status(403).json({ status: 'error', message: 'Not authorized' });
        return;
    }

    // ---- 3. Parse & validate the QR payload ----
    const rawPayload = String(req.body?.qr_data || '').trim();
    if (!rawPayload) {
        res.status(400).json({ status: 'error', message: 'No QR data received' });
        return;
    }

    const parts = rawPayload.split('|');
    if (parts.length !== 3) {
        await logScan(null, null, staffId, 'invalid_signature');
        res.status(400).json({ status: 'error', message: 'Malformed QR code' });
        return;
    }

    const [ticketCode, eventId, providedSignature] = parts;
    const expectedSignature = crypto
        .createHmac('sha256', TICKET_SECRET_KEY)
        .update(`${ticketCode}|${eventId}`)
        .digest('hex');

    const providedBuf = Buffer.from(providedSignature, 'utf8');
    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const signatureValid =
        providedBuf.length === expectedBuf.length &&
        crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!signatureValid) {
        await logScan(ticketCode, eventId, staffId, 'invalid_signature');
        res.status(400).json({ status: 'error', message: 'Invalid or tampered QR code' });
        return;
    }

    // ---- 4. Look up & validate the ticket, then admit inside a transaction ----
    const ticketRef = db.collection('events').doc(eventId).collection('tickets').doc(ticketCode);

    try {
        const outcome = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ticketRef);

            if (!snap.exists) {
                return { httpStatus: 404, body: { status: 'error', message: 'Ticket not found' }, logResult: 'not_found' };
            }

            const ticket = snap.data();

            if (ticket.status === 'used') {
                const scannedAt = ticket.scanned_at?.toDate ? ticket.scanned_at.toDate().toISOString() : null;
                return {
                    httpStatus: 409,
                    body: {
                        status: 'error',
                        message: 'Ticket already scanned',
                        scanned_at: scannedAt,
                        // Same receipt fields as a fresh admission, so the
                        // staff UI can render a full receipt here too
                        // instead of just a bare ticket code.
                        attendee_name: ticket.attendee_name,
                        event_name: ticket.event_name,
                        venue: ticket.venue,
                    },
                    logResult: 'already_used',
                };
            }

            if (ticket.status === 'void') {
                return { httpStatus: 410, body: { status: 'error', message: 'Ticket has been voided' }, logResult: 'void' };
            }

            if (ticket.status !== 'issued') {
                return { httpStatus: 409, body: { status: 'error', message: 'Ticket already scanned' }, logResult: 'already_used' };
            }

            tx.update(ticketRef, {
                status: 'used',
                scanned_at: FieldValue.serverTimestamp(),
                scanned_by: staffId,
            });

            return {
                httpStatus: 200,
                body: {
                    status: 'success',
                    message: 'Admission granted',
                    attendee_name: ticket.attendee_name,
                    event_name: ticket.event_name,
                    venue: ticket.venue,
                },
                logResult: 'success',
            };
        });

        await logScan(ticketCode, eventId, staffId, outcome.logResult);
        res.status(outcome.httpStatus).json(outcome.body);
    } catch (err) {
        console.error('Transaction failed:', err);
        await logScan(ticketCode, eventId, staffId, 'error');
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
};