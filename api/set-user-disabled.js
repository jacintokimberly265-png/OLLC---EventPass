// api/set-user-disabled.js
// POST /api/set-user-disabled
// Body: { targetUid: string, disabled: boolean }
// Header: Authorization: Bearer <caller's Firebase ID token>
//
// ALSO handles { action: "delete-self" } — a signed-in user permanently
// deleting THEIR OWN account (profile, tickets, login). It lives in this
// file only because the project is at Vercel Hobby's 12-function cap (same
// reason cloudinary.js merged two routes). That action does NOT require
// admin; it requires an OTP-verified, recently signed-in session.
//
// For the disable/enable action: only a signed-in admin (role: "admin" in
// Firestore `users` collection) can call this. It disables or re-enables the TARGET person's Firebase
// Auth account — this is the piece the browser SDK can't do on its own.

const { auth, db } = require("./_firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");

const RECENT_LOGIN_SECONDS = 15 * 60; // delete-self needs a sign-in this fresh

// ---------------------------------------------------------------------------
// delete-self: removes everything tied to the CALLER's own uid. Paid tickets
// are retained as anonymized records; other tickets are removed. The login is
// deleted last so a failure part-way leaves a login that can retry deletion.
// ---------------------------------------------------------------------------
async function handleDeleteSelf(req, res) {
  const authHeader = req.headers.authorization || "";
  const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!idToken) {
    return res.status(401).json({ error: "Missing Authorization token" });
  }

  let decoded;
  try {
    decoded = await auth.verifyIdToken(idToken, true);
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired token. Please sign in again." });
  }

  if (decoded.otpAuthTime == null || decoded.otpAuthTime !== decoded.auth_time) {
    return res.status(403).json({
      error: "Verification code step not completed for this session. Sign out, sign back in with your code, then try again.",
    });
  }

  // Same safety Firebase's own deleteUser() enforced client-side.
  if (Math.floor(Date.now() / 1000) - decoded.auth_time > RECENT_LOGIN_SECONDS) {
    return res.status(403).json({
      code: "requires-recent-login",
      error: "For security, log out and log back in, then try deleting your account again.",
    });
  }

  const uid = decoded.uid;
  const userRef = db.collection("users").doc(uid);
  const userSnap = await userRef.get();

  // An admin deleting themselves could leave the system with no admin.
  if (userSnap.exists && userSnap.data().role === "admin") {
    return res.status(403).json({ error: "Admin accounts can't be self-deleted. Ask another admin to remove it." });
  }

  // tickets live at events/{eventId}/tickets/{ticketCode}
  const ticketsSnap = await db.collectionGroup("tickets").where("uid", "==", uid).get();

  // Don't silently destroy money: an active paid ticket must be refunded first.
  const hasActivePaid = ticketsSnap.docs.some((d) => {
    const t = d.data();
    return t.status === "issued" && Number(t.amount) > 0;
  });
  if (hasActivePaid) {
    return res.status(409).json({
      error: "You still have an active paid ticket. Please ask an admin for a refund before deleting your account.",
    });
  }

  // Keep payment records, but remove identity fields and UID-based claims.
  // Free tickets are deleted as before.
  const decrementByEvent = new Map();
  ticketsSnap.docs.forEach((d) => {
    if (Number(d.data().amount) > 0) return;
    if (d.data().status === "void") return; // already decremented when voided
    const eventRef = d.ref.parent.parent;
    const entry = decrementByEvent.get(eventRef.path) || { ref: eventRef, n: 0 };
    entry.n += 1;
    decrementByEvent.set(eventRef.path, entry);
  });

  for (let i = 0; i < ticketsSnap.docs.length; i += 200) {
    const batch = db.batch();
    const chunk = ticketsSnap.docs.slice(i, i + 200);
    const deletedClaims = new Set();

    chunk.forEach((d) => {
      if (Number(d.data().amount) > 0) {
        batch.update(d.ref, {
          uid: FieldValue.delete(),
          attendeeName: "",
          attendee_name: "",
          attendeeEmail: "",
        });
      } else {
        batch.delete(d.ref);
      }

      const claimRef = d.ref.parent.parent.collection("ticketClaims").doc(uid);
      if (!deletedClaims.has(claimRef.path)) {
        batch.delete(claimRef);
        deletedClaims.add(claimRef.path);
      }
    });

    await batch.commit();
  }

  for (const { ref, n } of decrementByEvent.values()) {
    try {
      await ref.update({ registeredCount: FieldValue.increment(-n) });
    } catch (err) {
      // e.g. the event itself was already deleted — nothing to adjust.
      console.error("delete-self: could not adjust registeredCount for", ref.path, err.message);
    }
  }

  await db.collection("otp_codes").doc(uid).delete();
  await userRef.delete();

  try {
    await auth.deleteUser(uid);
  } catch (err) {
    if (err.code !== "auth/user-not-found") throw err;
  }

  return res.status(200).json({ success: true });
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    if ((req.body || {}).action === "delete-self") {
      return await handleDeleteSelf(req, res);
    }

    const { targetUid, disabled } = req.body || {};

    if (!targetUid || typeof disabled !== "boolean") {
      return res.status(400).json({ error: "targetUid and disabled (boolean) are required" });
    }

    // --- Verify the caller ---
    const authHeader = req.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

    if (!idToken) {
      return res.status(401).json({ error: "Missing Authorization token" });
    }

    let callerUid;
    try {
      const decoded = await auth.verifyIdToken(idToken, true);
      callerUid = decoded.uid;
      // The 6-digit code must have been completed for THIS sign-in session.
      if (decoded.otpAuthTime == null || decoded.otpAuthTime !== decoded.auth_time) {
        return res.status(403).json({
          error:
            "Verification code step not completed for this session. Sign out, sign back in with your code, then try again.",
        });
      }
    } catch (err) {
      return res.status(401).json({ error: "Invalid or expired token. Please sign in again." });
    }

    // --- Confirm the caller is an admin ---
    // NOTE: this project's `users` collection uses the Firebase uid as the
    // DOCUMENT ID itself (see login.js: doc(db, "users", user.uid)) — not a
    // separate `uid` field found via query.
    const callerSnap = await db.collection("users").doc(callerUid).get();

    if (!callerSnap.exists || callerSnap.data().role !== "admin") {
      return res.status(403).json({ error: "Only admins can change account access" });
    }

    if (callerSnap.data().status === "suspended") {
      return res.status(403).json({ error: "This account has been suspended." });
    }

    // --- Safety: an admin can't lock themselves out ---
    if (targetUid === callerUid) {
      return res.status(400).json({ error: "You can't disable your own account." });
    }

    // --- Perform the disable/enable ---
    try {
      await auth.updateUser(targetUid, { disabled });
    } catch (err) {
      if (err.code === "auth/user-not-found") {
        return res.status(404).json({
          error: "No login account exists for that person (it may have been deleted from Firebase Authentication).",
        });
      }
      throw err;
    }

    // Disabling an account does NOT end sessions that are already signed in —
    // their existing ID token keeps working until it expires (up to ~1 hour).
    // Revoking refresh tokens stops the account from renewing, so the
    // archived person is actually locked out shortly after.
    if (disabled) {
      await auth.revokeRefreshTokens(targetUid);
    }

    // Mirror the state into Firestore. firestore.rules (isActive) and the
    // send-otp / verify-otp routes read users/{uid}.status, and Firestore rules
    // do NOT check token revocation, so without this a suspended staff/admin
    // keeps Firestore access until their ID token expires. Done last so a
    // failure here leaves the account disabled (fail-safe) and a retry is safe.
    try {
      await db
        .collection("users")
        .doc(targetUid)
        .update({ status: disabled ? "suspended" : "active" });
    } catch (err) {
      if (err.code !== 5) throw err; // 5 = NOT_FOUND: no users doc for this person
    }

    return res.status(200).json({ success: true, targetUid, disabled });
  } catch (err) {
    console.error("set-user-disabled error:", err);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
};