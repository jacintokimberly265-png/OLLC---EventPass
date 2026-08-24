// api/_firebase-admin.js
// Shared firebase-admin initializer for all /api routes.
//
// NAMING: the leading underscore matters — without it, Vercel counts
// this file as its own serverless function even though it has no HTTP
// handler, wasting one of your 12 slots on the Hobby plan for nothing.
//
// Uses modular subpath imports (firebase-admin/app, /auth, /firestore)
// instead of the top-level `require("firebase-admin")` namespace. The
// top-level namespace is what broke earlier — Vercel's esbuild bundler
// doesn't reliably resolve firebase-admin's dual ESM/CJS export shape,
// so admin.apps / admin.default could both come back undefined. The
// subpath entry points don't have that ambiguity — this is also
// Firebase's own documented recommended pattern going forward.
//
// Env vars expected:
//   FIREBASE_PROJECT_ID
//   FIREBASE_CLIENT_EMAIL
//   FIREBASE_PRIVATE_KEY

const { initializeApp, getApps, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

if (!getApps().length) {
  if (!process.env.FIREBASE_PROJECT_ID || !process.env.FIREBASE_CLIENT_EMAIL || !process.env.FIREBASE_PRIVATE_KEY) {
    throw new Error(
      "Missing Firebase Admin env vars — check FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY are set in Vercel Project Settings."
    );
  }
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      // Private keys stored in env vars usually have literal "\n" instead
      // of real newlines — this converts them back.
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    }),
  });
}

module.exports = {
  auth: getAuth(),
  db: getFirestore(),
};