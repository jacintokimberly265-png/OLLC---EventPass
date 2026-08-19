// api/_lib/firebaseAdmin.js
// Shared firebase-admin initializer for all /api routes.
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