// api/_firebase-admin.js
// Shared firebase-admin initializer for all /api routes.
//
// NAMING: the leading underscore matters — without it, Vercel counts
// this file as its own serverless function even though it has no HTTP
// handler, wasting one of your 12 slots on the Hobby plan for nothing.
// Update every route that does require("./firebaseAdmin") (or
// "./firebase-admin") to require("./_firebase-admin") instead, or
// those routes will break.
//
// Uses the same separate-env-var pattern as your other routes:
//   FIREBASE_PROJECT_ID
//   FIREBASE_CLIENT_EMAIL
//   FIREBASE_PRIVATE_KEY
//
// If your other routes use different env var names, just rename these
// three to match — the rest of the file doesn't need to change.

const admin = require("firebase-admin");

// --- ESM/CJS interop guard ---
// firebase-admin v13+ ships as a dual ESM/CJS package. Depending on how
// Vercel's bundler (esbuild) resolves the require(), you can sometimes get
// back { default: <the real admin namespace> } instead of the namespace
// itself — which makes admin.apps (and admin.auth, admin.firestore, etc.)
// undefined, crashing every route that uses this file at import time.
// This picks whichever shape actually has the real API on it.
const firebaseAdmin = admin.apps ? admin : admin.default;

if (!firebaseAdmin.apps.length) {
  if (!process.env.FIREBASE_PROJECT_ID || !process.env.FIREBASE_CLIENT_EMAIL || !process.env.FIREBASE_PRIVATE_KEY) {
    throw new Error(
      "Missing Firebase Admin env vars — check FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY are set in Vercel Project Settings."
    );
  }
  firebaseAdmin.initializeApp({
    credential: firebaseAdmin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      // Private keys stored in env vars usually have literal "\n" instead
      // of real newlines — this converts them back.
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    }),
  });
}

module.exports = firebaseAdmin;