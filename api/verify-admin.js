// api/verifyAdmin.js
// Shared by every route in this folder that needs to confirm "this
// request came from a signed-in admin." Verifies the Firebase ID token
// sent in the Authorization header, then checks users/{uid}.role ==
// 'admin' in Firestore — the same rule your firestore.rules file
// enforces.
//
// NOTE: you already have api/firebase-admin.js initializing the Admin
// SDK elsewhere in this project. If that file exports an initialized
// app (or an `admin`/`db`/`auth` instance), swap the getAdminApp()
// function below to reuse it instead of initializing a second app —
// paste that file's contents and I'll wire it up directly.
//
// Requires the firebase-admin package:
//   npm install firebase-admin
// Uses these env vars (already set in this project):
//   FIREBASE_PROJECT_ID
//   FIREBASE_CLIENT_EMAIL
//   FIREBASE_PRIVATE_KEY
// (Vercel stores multi-line values with literal "\n" sequences, so the
// key is un-escaped below before use.)

import { getApps, initializeApp, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

function getAdminApp() {
  if (getApps().length) return getApps()[0];
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    }),
  });
}

export async function verifyAdmin(req) {
  const authHeader = req.headers.authorization || "";
  const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!idToken) {
    return { ok: false, status: 401, error: "Missing auth token" };
  }

  const app = getAdminApp();

  let decoded;
  try {
    decoded = await getAuth(app).verifyIdToken(idToken);
  } catch (err) {
    return { ok: false, status: 401, error: "Invalid auth token" };
  }

  const userDoc = await getFirestore(app).collection("users").doc(decoded.uid).get();
  const role = userDoc.exists ? userDoc.data().role : null;

  if (role !== "admin") {
    return { ok: false, status: 403, error: "Admin access required" };
  }

  return { ok: true, uid: decoded.uid };
}