// api/upload-image.js
//
// Vercel serverless function — uploads an event banner image to Cloudinary
// and returns the resulting secure URL. Mirrors verify-otp.js's shape:
// Bearer ID token auth via the Admin SDK, then a Firestore role check,
// since Cloudinary's API secret must never reach the browser (same reason
// CLOUDINARY_API_SECRET only exists as a Vercel env var, never a client one).
//
// Requires the `cloudinary` package: npm install cloudinary

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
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

const db = getFirestore();
const auth = getAuth();

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
});

// Keep this generous but bounded — base64 inflates payload size by ~33%,
// and Vercel's default body limit is 4.5MB, so reject early with a clear
// message instead of letting the platform cut the request off.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB, matches the client-side hint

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

    // ---- OTP-SESSION CHECK ----
    // verify-otp.js stamps a custom claim (otpAuthTime) that equals this
    // sign-in's auth_time once the 6-digit code is entered. A password-only
    // sign-in has no matching claim, so it is refused here.
    if (decodedToken.otpAuthTime == null || decodedToken.otpAuthTime !== decodedToken.auth_time) {
        res.status(403).json({ status: 'error', message: 'Please complete the verification code step first.' });
        return;
    }

    try {
        // ---- Admin-only, same rule as Firestore's /events write ----
        const userSnap = await db.collection('users').doc(uid).get();
        if (!userSnap.exists || userSnap.data().role !== 'admin') {
            res.status(403).json({ status: 'error', message: 'Admin access required' });
            return;
        }

        const { image, filename } = req.body || {};

        if (!image || typeof image !== 'string' || !image.startsWith('data:image/')) {
            res.status(400).json({ status: 'error', message: 'No valid image data provided' });
            return;
        }

        // Rough size check on the base64 payload before handing it to Cloudinary
        const base64Length = image.length - image.indexOf(',') - 1;
        const approxBytes = base64Length * 0.75;
        if (approxBytes > MAX_IMAGE_BYTES) {
            res.status(413).json({ status: 'error', message: 'Image is too large (max 5MB)' });
            return;
        }

        const safeName = (filename || 'banner')
            .replace(/\.[^/.]+$/, '')   // strip extension, Cloudinary adds its own
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 80);

        const result = await cloudinary.uploader.upload(image, {
            folder: 'images',
            public_id: `${Date.now()}_${safeName}`,
            resource_type: 'image',
        });

        res.status(200).json({
            status: 'success',
            url: result.secure_url,
            publicId: result.public_id,
        });
    } catch (err) {
        console.error('upload-image failed:', err);
        res.status(500).json({ status: 'error', message: 'Server error, try again' });
    }
};