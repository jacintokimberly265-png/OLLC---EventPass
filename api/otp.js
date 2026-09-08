// api/otp.js
//
// Vercel serverless function — handles both OTP actions, dispatched by
// req.body.action, same merge pattern as cloudinary.js (sign+delete)
// and create-payment.js (create+refund). Combined here to free up a
// function slot under the Vercel Hobby plan's 12-function cap.
//
// Replaces the two standalone files send-otp.js and verify-otp.js —
// delete both of those from api/ after deploying this file, or the
// project will be right back at 12 (now 13, since this file is new).
//
//   action: "send"
//     -> Generates a 6-digit OTP, stores it in Firestore with a 5-minute
//        expiry, and emails it via Nodemailer + Gmail SMTP. Called AFTER
//        Firebase Auth email/password sign-in succeeds on the client, as
//        a second-factor step.
//
//   action: "verify"
//     -> Checks the submitted 6-digit code against the one stored in
//        Firestore, and clears it once used. Includes brute-force
//        protection: locks out after 5 failed attempts per code (reset
//        whenever a new code is sent), and uses a timing-safe comparison.
//
// Data model (shared by both actions):
//   users/{uid}.status               -> 'active' | 'suspended' (etc.)
//   users/{uid}.role                 -> 'attendee' | 'staff' | 'admin'
//   otp_codes/{uid}.otp_code            -> string, 6 digits
//   otp_codes/{uid}.otp_expires_at      -> Firestore Timestamp
//   otp_codes/{uid}.otp_failed_attempts -> number, resets to 0 on each new code
//
// otp_codes is a separate collection (never client-readable per
// firestore.rules) so a signed-in user can't just read their own
// code out of their user doc and skip verification entirely.

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore, Timestamp, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const nodemailer = require('nodemailer');
const crypto = require('crypto');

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

const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
    },
});

const OTP_TTL_MS = 5 * 60 * 1000;       // 5 minutes
const RESEND_COOLDOWN_MS = 60 * 1000;   // 60 seconds between sends
const MAX_FAILED_ATTEMPTS = 5;

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// Timing-safe 6-digit OTP comparison
function otpsMatch(entered, stored) {
    if (!entered || !stored) return false;
    const enteredBuf = Buffer.from(String(entered).padEnd(6, ' '));
    const storedBuf = Buffer.from(String(stored).padEnd(6, ' '));
    return enteredBuf.length === storedBuf.length &&
        crypto.timingSafeEqual(enteredBuf, storedBuf);
}

// ---------------------------------------------------------------------
// action: send
// ---------------------------------------------------------------------
async function handleSend(req, res, uid) {
    try {
        const userRef = db.collection('users').doc(uid);
        const userSnap = await userRef.get();

        if (!userSnap.exists) {
            res.status(404).json({ status: 'error', message: 'User not found' });
            return;
        }

        const userData = userSnap.data();

        // ---- Suspended accounts never get a code, even with a valid token ----
        if (userData.status === 'suspended') {
            res.status(403).json({ status: 'error', message: 'This account has been suspended.' });
            return;
        }

        const email = userData.email || req.decodedToken.email;

        if (!email) {
            res.status(400).json({ status: 'error', message: 'No email on file' });
            return;
        }

        const otpRef = db.collection('otp_codes').doc(uid);
        const otpSnap = await otpRef.get();
        const otpData = otpSnap.exists ? otpSnap.data() : null;

        // ---- Rate limit: block resend within cooldown window ----
        // last-sent time = expiry timestamp minus the TTL we originally set
        if (otpData?.otp_expires_at) {
            const lastSentAt = otpData.otp_expires_at.toMillis() - OTP_TTL_MS;
            const msSinceLastSend = Date.now() - lastSentAt;

            if (msSinceLastSend < RESEND_COOLDOWN_MS) {
                const waitSeconds = Math.ceil((RESEND_COOLDOWN_MS - msSinceLastSend) / 1000);
                res.status(429).json({
                    status: 'error',
                    message: `Please wait ${waitSeconds}s before requesting another code`,
                });
                return;
            }
        }

        // ---- Generate a cryptographically secure 6-digit code ----
        const otp = String(crypto.randomInt(100000, 1000000));
        const expiresAt = Timestamp.fromMillis(Date.now() + OTP_TTL_MS);

        // New code = fresh attempt counter, so a legit resend isn't
        // penalized by earlier wrong guesses on the old code.
        // set(..., { merge: true }) since the doc may not exist yet.
        await otpRef.set({
            otp_code: otp,
            otp_expires_at: expiresAt,
            otp_failed_attempts: 0,
        }, { merge: true });

        await transporter.sendMail({
            from: `"OLLC EventPass" <${process.env.GMAIL_USER}>`,
            to: email,
            subject: 'Your OLLC EventPass verification code',
            text: `Your verification code is ${otp}. It expires in 5 minutes.`,
            html: `<p>Your verification code is <strong>${otp}</strong>.</p><p>It expires in 5 minutes.</p>`,
        });

        res.status(200).json({ status: 'success', message: 'Code sent' });
    } catch (err) {
        console.error('otp (send) failed:', err);
        res.status(500).json({ status: 'error', message: 'Could not send code, try again' });
    }
}

// ---------------------------------------------------------------------
// action: verify
// ---------------------------------------------------------------------
async function handleVerify(req, res, uid) {
    const enteredOtp = String(req.body?.otp || '').trim();

    if (!enteredOtp) {
        res.status(400).json({ status: 'error', message: 'No code entered' });
        return;
    }

    try {
        const userRef = db.collection('users').doc(uid);
        const userSnap = await userRef.get();

        if (!userSnap.exists) {
            res.status(404).json({ status: 'error', message: 'User not found' });
            return;
        }

        const userData = userSnap.data();

        // ---- Suspended accounts can't complete verification either,
        // even if they somehow already had a code sent ----
        if (userData.status === 'suspended') {
            res.status(403).json({ status: 'error', message: 'This account has been suspended.' });
            return;
        }

        const otpRef = db.collection('otp_codes').doc(uid);
        const otpSnap = await otpRef.get();
        const otpData = otpSnap.exists ? otpSnap.data() : {};

        const storedOtp = otpData.otp_code;
        const expiresAt = otpData.otp_expires_at;
        const failedAttempts = otpData.otp_failed_attempts || 0;
        const notExpired = expiresAt && expiresAt.toMillis() > Date.now();

        // ---- No code / expired code (checked before lockout so the
        // message reflects what's actually true) ----
        if (!storedOtp || !notExpired) {
            res.status(400).json({ status: 'error', message: 'Invalid or expired code. Please try again.' });
            return;
        }

        // ---- Lockout check ----
        if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
            res.status(429).json({
                status: 'error',
                message: 'Too many incorrect attempts. Please request a new code.',
            });
            return;
        }

        // ---- Wrong code: increment attempts, then reject ----
        if (!otpsMatch(enteredOtp, storedOtp)) {
            await otpRef.update({
                otp_failed_attempts: FieldValue.increment(1),
            });
            res.status(400).json({ status: 'error', message: 'Invalid or expired code. Please try again.' });
            return;
        }

        // ---- Success: clear the code and the attempt counter ----
        await otpRef.update({
            otp_code: FieldValue.delete(),
            otp_expires_at: FieldValue.delete(),
            otp_failed_attempts: FieldValue.delete(),
        });

        // ---- Record lastLogin here, not in login.js ----
        // This is the actual point sign-in completes (login.js only gets
        // someone through password auth; OTP is required to finish). Written
        // server-side with the Admin SDK, so it can't be spoofed or skipped
        // by a client the way a browser-side write could be. Failure here
        // shouldn't block a successful login, so it's isolated in its own
        // try/catch — losing a "last login" record is not worth failing
        // someone's sign-in over.
        try {
            await userRef.update({ lastLogin: FieldValue.serverTimestamp() });
        } catch (logErr) {
            console.error('Failed to record lastLogin:', logErr);
        }

        res.status(200).json({
            status: 'success',
            message: 'Verified',
            role: userData.role || 'attendee',
        });
    } catch (err) {
        console.error('otp (verify) failed:', err);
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

    // Stashed on req so handleSend can fall back to it for the email
    // address, same as the original send-otp.js did with decodedToken.email.
    req.decodedToken = decodedToken;
    const uid = decodedToken.uid;

    const action = req.body?.action;

    if (action === 'send') {
        await handleSend(req, res, uid);
        return;
    }

    if (action === 'verify') {
        await handleVerify(req, res, uid);
        return;
    }

    res.status(400).json({ status: 'error', message: "action must be 'send' or 'verify'" });
};