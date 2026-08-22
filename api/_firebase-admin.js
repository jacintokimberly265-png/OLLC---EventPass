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

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      // Private keys stored in env vars usually have literal "\n" instead
      // of real newlines — this converts them back.
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    }),
  });
}

module.exports = admin;