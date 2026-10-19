// api/verify-otp.js
//
// Vercel serverless function — checks the submitted 6-digit code
// against the one stored in Firestore, and clears it once used.
// Replaces the verification half of verify-otp.php.
//
// Includes brute-force protection: locks the account for 15 minutes after
// 5 failed attempts in total (the count survives new codes, so requesting a
// fresh code does not reset it), and uses a
// timing-safe comparison for the OTP check. Codes are stored only as HMAC
// hashes (keyed with OTP_HASH_SECRET), never in plain text.
//
// OTP fields live in otp_codes/{uid}, separate from users/{uid} — see
// the note in send-otp.js and firestore.rules for why.

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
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

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000; // 15-minute account lock

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// Same secret and formula as send-otp.js — the two files must match exactly.
const OTP_HASH_SECRET = process.env.OTP_HASH_SECRET;

function hashOtp(uid, otp) {
    return crypto.createHmac('sha256', OTP_HASH_SECRET).update(`${uid}|${otp}`).digest('hex');
}

// Timing-safe check of the entered 6-digit code against the stored hash.
function otpMatchesHash(uid, entered, storedHash) {
    if (!/^\d{6}$/.test(String(entered || '')) || typeof storedHash !== 'string') return false;
    const enteredBuf = Buffer.from(hashOtp(uid, entered), 'hex');
    const storedBuf = Buffer.from(storedHash, 'hex');
    return enteredBuf.length === storedBuf.length &&
        crypto.timingSafeEqual(enteredBuf, storedBuf);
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
    const enteredOtp = String(req.body?.otp || '').trim();

    if (!enteredOtp) {
        res.status(400).json({ status: 'error', message: 'No code entered' });
        return;
    }

    try {
        if (!OTP_HASH_SECRET) {
            console.error('verify-otp: OTP_HASH_SECRET is not set');
            res.status(500).json({ status: 'error', message: 'Server error, try again' });
            return;
        }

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
        const attemptResult = await db.runTransaction(async (tx) => {
            const otpSnap = await tx.get(otpRef);
            const otpData = otpSnap.exists ? otpSnap.data() : {};

            // Account-level lock comes first and survives new codes.
            const lockedUntil = otpData.otp_locked_until;
            if (lockedUntil && lockedUntil.toMillis() > Date.now()) return 'locked';

            const expiresAt = otpData.otp_expires_at;
            if (!otpData.otp_hash || !expiresAt || expiresAt.toMillis() <= Date.now()) {
                return 'invalid';
            }

            if (!otpMatchesHash(uid, enteredOtp, otpData.otp_hash)) {
                const total = (Number(otpData.otp_total_failures) || 0) + 1;
                if (total >= MAX_FAILED_ATTEMPTS) {
                    tx.update(otpRef, {
                        otp_total_failures: 0,
                        otp_locked_until: Timestamp.fromMillis(Date.now() + LOCK_MS),
                        otp_hash: FieldValue.delete(), // kill the current code too
                    });
                    return 'locked';
                }
                tx.update(otpRef, { otp_total_failures: total });
                return 'invalid';
            }

            return 'verified';
        });

        if (attemptResult === 'locked') {
            res.status(429).json({
                status: 'error',
                message: 'Too many incorrect attempts. Please try again in 15 minutes.',
            });
            return;
        }

        if (attemptResult === 'invalid') {
            res.status(400).json({ status: 'error', message: 'Invalid or expired code. Please try again.' });
            return;
        }

        // ---- Success: stamp this sign-in session as OTP-verified ----
        // Custom claim otpAuthTime = this sign-in's auth_time. Firestore rules
        // and the other API routes compare it to the token's auth_time, so a
        // password-only sign-in (no code) never matches. Done BEFORE the code
        // is cleared so that, if it fails, the person can simply retry.
        try {
            await auth.setCustomUserClaims(uid, { otpAuthTime: decodedToken.auth_time });
        } catch (claimErr) {
            console.error('Failed to set otpAuthTime claim:', claimErr);
            res.status(500).json({ status: 'error', message: 'Server error, try again' });
            return;
        }

        // ---- Success: clear the code and the attempt counter ----
        await otpRef.update({
            otp_hash: FieldValue.delete(),
            otp_code: FieldValue.delete(), // also clears any legacy plain-text code
            otp_expires_at: FieldValue.delete(),
            otp_failed_attempts: FieldValue.delete(),
            otp_total_failures: FieldValue.delete(),
            otp_locked_until: FieldValue.delete(),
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
        console.error('verify-otp failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
};