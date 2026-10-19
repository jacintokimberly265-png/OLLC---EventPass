// api/send-otp.js
//
// Vercel serverless function — generates a 6-digit OTP, stores it in
// Firestore with a 5-minute expiry, and emails it via Nodemailer +
// Gmail SMTP. Replaces the OTP-generation half of verify-otp.php.
//
// Called AFTER Firebase Auth email/password sign-in succeeds on the
// client, as a second-factor step. Expects a valid Firebase ID token
// so it knows which user to send the code to.
//
// Data model:
//   users/{uid}.status               -> 'active' | 'suspended' (etc.)
//   users/{uid}.role                 -> 'attendee' | 'staff' | 'admin'
//   otp_codes/{uid}.otp_hash            -> HMAC-SHA256 of the 6-digit code (never the code itself)
//   otp_codes/{uid}.otp_expires_at      -> Firestore Timestamp
//   otp_codes/{uid}.otp_failed_attempts -> number, resets to 0 on each new code
//   otp_codes/{uid}.otp_total_failures  -> number, wrong guesses across ALL codes (never reset here)
//   otp_codes/{uid}.otp_locked_until    -> Firestore Timestamp, set by verify-otp.js after 5 total failures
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

// Secret used to hash codes before they are stored. Set OTP_HASH_SECRET in the
// Vercel environment variables; verify-otp.js must use the exact same value.
const OTP_HASH_SECRET = process.env.OTP_HASH_SECRET;

// HMAC-SHA256 of "uid|code". A plain hash of a 6-digit code could be reversed in
// seconds. Keying it with a secret that only lives in Vercel means someone who
// can read the otp_codes collection still can't recover the code.
function hashOtp(uid, otp) {
    return crypto.createHmac('sha256', OTP_HASH_SECRET).update(`${uid}|${otp}`).digest('hex');
}

function setCors(res) {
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

    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

    if (!idToken) {
        res.status(401).json({ status: 'error', message: 'Not authorized' });
        return;
    }

    let decodedToken;
    try {
        // second arg = checkRevoked: rejects tokens issued before revokeRefreshTokens()
        // (and tokens of disabled accounts), so suspended users are cut off immediately.
        decodedToken = await auth.verifyIdToken(idToken, true);
    } catch (err) {
        res.status(401).json({ status: 'error', message: 'Not authorized' });
        return;
    }

    const uid = decodedToken.uid;

    if (!OTP_HASH_SECRET) {
        console.error('send-otp: OTP_HASH_SECRET is not set');
        res.status(500).json({ status: 'error', message: 'Could not send code, try again' });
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

        // ---- Suspended accounts never get a code, even with a valid token ----
        if (userData.status === 'suspended') {
            res.status(403).json({ status: 'error', message: 'This account has been suspended.' });
            return;
        }

        // SECURITY: send the code to the email on the verified Firebase login
        // (from the signed ID token), NOT to users/{uid}.email. That field is
        // editable by the user, so someone who only knows a password could
        // change it to their own address and receive the code themselves.
        const email = decodedToken.email || userData.email;

        if (!email) {
            res.status(400).json({ status: 'error', message: 'No email on file' });
            return;
        }

        const otpRef = db.collection('otp_codes').doc(uid);
        const otpSnap = await otpRef.get();
        const otpData = otpSnap.exists ? otpSnap.data() : null;

        // ---- Account lock: no new codes while locked out ----
        // Set by verify-otp.js after 5 total wrong guesses. Checked before the
        // cooldown so a locked account can't get around it by requesting codes.
        if (otpData?.otp_locked_until && otpData.otp_locked_until.toMillis() > Date.now()) {
            const waitMin = Math.ceil((otpData.otp_locked_until.toMillis() - Date.now()) / 60000);
            res.status(429).json({
                status: 'error',
                message: `Too many incorrect attempts. Try again in ${waitMin} minute(s).`,
            });
            return;
        }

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

        // New code = fresh per-code counter. NOTE: otp_total_failures is
        // deliberately NOT reset here, otherwise requesting a new code would
        // wipe the brute-force lock. set(..., { merge: true }) leaves it alone.
        await otpRef.set({
            otp_hash: hashOtp(uid, otp),
            otp_code: FieldValue.delete(), // drop any plain-text code left from before hashing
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
        console.error('send-otp failed:', err);
        res.status(500).json({ status: 'error', message: 'Could not send code, try again' });
    }
};