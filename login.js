import { auth, db, signInWithEmailAndPassword, doc, getDoc } from './firebase-config.js';

const form = document.getElementById('loginForm');
const errorEl = document.getElementById('loginError');

function showError(message) {
  errorEl.textContent = message;
  errorEl.style.display = 'block';
}

// Accepts only same-site pages for the redirect parameter (no external URLs,
// no "javascript:" links) and returns them in the relative form verify-otp.js
// expects, e.g. "/event-details.html?id=abc" -> "event-details.html?id=abc".
function cleanRedirect(raw) {
  if (!raw) return null;
  if (raw.startsWith('//') || raw.includes('\\') || raw.includes('://')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null; // any "scheme:" such as javascript:
  const relative = raw.replace(/^\//, '');
  return relative || null;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorEl.style.display = 'none';

  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
    
  if (!email || !password) {
    return showError("Please enter email and password.");
  }

  try {
    // Sign in with Firebase Auth
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    const user = userCredential.user;

    // Fetch their profile from Firestore to check role/status
    const userDocRef = doc(db, "users", user.uid);
    const userDocSnap = await getDoc(userDocRef);

    if (!userDocSnap.exists()) {
      return showError("Account data not found. Please contact support.");
    }

    const userData = userDocSnap.data();

    if (userData.status === 'suspended') {
      return showError("This account has been suspended.");
    }

    // Send them to the OTP step instead of straight to a dashboard.
    // verify-otp.html reads auth.currentUser, sends the code itself,
    // and does the role-based redirect once the code is verified.
    // (The suspended/status check above is just early UX — send-otp.js
    // and verify-otp.js re-check status server-side, since this client
    // check alone doesn't stop someone from calling those endpoints
    // directly with a valid ID token.)
    //
    // FIXED: this used to always send everyone to a bare
    // "verify-otp.html" with no memory of where they came from. A guest
    // who got sent here from event-details.js's guest gate (via
    // login.html?redirect=event-details.html%3Fid%3D...) would
    // therefore land on their dashboard after verifying, not back on
    // the event they actually wanted. Now: if this page itself was
    // opened with a ?redirect= param, forward that same param onto
    // verify-otp.html so it can carry it the rest of the way through
    // OTP verification. If there's no redirect param (the normal
    // top-level login flow), this is a no-op and behavior is unchanged.
    const params = new URLSearchParams(window.location.search);
    // payment-success.js and ticket-details.js send ?next=..., other pages send ?redirect=...
    const redirect = cleanRedirect(params.get('redirect') || params.get('next'));
    window.location.href = redirect
      ? `verify-otp.html?redirect=${encodeURIComponent(redirect)}`
      : "verify-otp.html";

  } catch (error) {
    if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password' || error.code === 'auth/user-not-found') {
      showError("Invalid email or password.");
    } else if (error.code === 'auth/too-many-requests') {
      showError("Too many failed attempts. Please try again later.");
    } else if (error.code === 'auth/user-disabled') {
      // Thrown by Firebase Auth itself for accounts archived via People
      // Admin (set-user-disabled.js) — rejected before OTP even starts.
      showError("Your access has been revoked. Contact an admin if you believe this is a mistake.");
    } else {
      showError(error.message);
    }
  }
});