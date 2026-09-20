// api/_verify-admin.js
// Shared by every route in this folder that needs to confirm "this
// request came from a signed-in admin." Verifies the Firebase ID token
// sent in the Authorization header, then checks users/{uid}.role ==
// 'admin' in Firestore — the same rule your firestore.rules file
// enforces.
//
// NAMING: the leading underscore is required — Vercel treats every
// other file directly in api/ as its own serverless function, and this
// project is already at (or near) the Hobby plan's 12-function cap.
// Files starting with "_" are excluded from that count while still
// being importable by sibling files.
//
// Reuses the single firebase-admin app initialized in
// _firebase-admin.js — does NOT create a second Admin app.
//
// _firebase-admin.js exports { auth, db } as already-initialized
// instances (module.exports = { auth: getAuth(), db: getFirestore() }),
// not the old top-level admin.auth()/admin.firestore() namespace — so
// this file imports those two named values directly rather than a
// default "admin" object and calling .auth()/.firestore() on it.

import { auth, db } from "./_firebase-admin.js";

export async function verifyAdmin(req) {
  const authHeader = req.headers.authorization || "";
  const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!idToken) {
    return { ok: false, status: 401, error: "Missing auth token" };
  }

  let decoded;
  try {
    decoded = await auth.verifyIdToken(idToken);
  } catch (err) {
    console.error("_verify-admin: token verification failed", err);
    return { ok: false, status: 401, error: "Invalid auth token" };
  }

  // The 6-digit code must have been completed for THIS sign-in session
  // (custom claim stamped by verify-otp.js).
  if (decoded.otpAuthTime == null || decoded.otpAuthTime !== decoded.auth_time) {
    return { ok: false, status: 403, error: "Verification code step not completed" };
  }

  const userDoc = await db.collection("users").doc(decoded.uid).get();
  const role = userDoc.exists ? userDoc.data().role : null;

  if (role !== "admin") {
    return { ok: false, status: 403, error: "Admin access required" };
  }

  return { ok: true, uid: decoded.uid };
}