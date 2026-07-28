import { auth, db } from './firebase-config.js';
import { signInWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const form = document.getElementById('loginForm');
const errorEl = document.getElementById('loginError');

function showError(message) {
  errorEl.textContent = message;
  errorEl.style.display = 'block';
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
    window.location.href = "verify-otp.html";

  } catch (error) {
    if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password' || error.code === 'auth/user-not-found') {
      showError("Invalid email or password.");
    } else if (error.code === 'auth/too-many-requests') {
      showError("Too many failed attempts. Please try again later.");
    } else {
      showError(error.message);
    }
  }
});