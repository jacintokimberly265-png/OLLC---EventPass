// api/verify-otp.js
//
// Vercel serverless function — checks the submitted 6-digit code
// against the one stored in Firestore, and clears it once used.
// Replaces the verification half of verify-otp.php.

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
        decodedToken = await auth.verifyIdToken(idToken);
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
        const userRef = db.collection('users').doc(uid);
        const userSnap = await userRef.get();

        if (!userSnap.exists) {
            res.status(404).json({ status: 'error', message: 'User not found' });
            return;
        }

        const userData = userSnap.data();
        const storedOtp = userData.otp_code;
        const expiresAt = userData.otp_expires_at;

        const notExpired = expiresAt && expiresAt.toMillis() > Date.now();

        if (!storedOtp || enteredOtp !== storedOtp || !notExpired) {
            res.status(400).json({ status: 'error', message: 'Invalid or expired code. Please try again.' });
            return;
        }

        // Clear the code so it can't be reused, mark verified for this session
        await userRef.update({
            otp_code: FieldValue.delete(),
            otp_expires_at: FieldValue.delete(),
        });

        res.status(200).json({
            status: 'success',
            message: 'Verified',
            role: userData.role || 'user',
        });
    } catch (err) {
        console.error('verify-otp failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
};