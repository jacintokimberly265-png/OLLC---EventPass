// api/set-user-disabled.js
// POST /api/set-user-disabled
// Body: { targetUid: string, disabled: boolean }
// Header: Authorization: Bearer <caller's Firebase ID token>
//
// Only a signed-in admin (role: "admin" in Firestore `users` collection)
// can call this. It disables or re-enables the TARGET person's Firebase
// Auth account — this is the piece the browser SDK can't do on its own.

const { auth, db } = require("./_firebase-admin");

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const { targetUid, disabled } = req.body;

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
      const decoded = await auth.verifyIdToken(idToken);
      callerUid = decoded.uid;
      // The 6-digit code must have been completed for THIS sign-in session.
      if (decoded.otpAuthTime == null || decoded.otpAuthTime !== decoded.auth_time) {
        return res.status(403).json({ error: "Verification code step not completed" });
      }
    } catch (err) {
      return res.status(401).json({ error: "Invalid or expired token" });
    }

    // --- Confirm the caller is an admin ---
    // NOTE: this project's `users` collection uses the Firebase uid as the
    // DOCUMENT ID itself (see login.js: doc(db, "users", user.uid)) — not a
    // separate `uid` field found via query.
    const callerSnap = await db.collection("users").doc(callerUid).get();

    if (!callerSnap.exists || callerSnap.data().role !== "admin") {
      return res.status(403).json({ error: "Only admins can change account access" });
    }

    // --- Perform the disable/enable ---
    await auth.updateUser(targetUid, { disabled });

    return res.status(200).json({ success: true, targetUid, disabled });
  } catch (err) {
    console.error("set-user-disabled error:", err);
    return res.status(500).json({ error: err.message || "Something went wrong" });
  }
};