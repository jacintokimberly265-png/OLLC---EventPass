import { auth, db } from './firebase-config.js';
import { createUserWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

const form = document.getElementById('signupForm');
const errorEl = document.getElementById('signupError');

// Guard: if this script ever loads on a page without #signupForm,
// don't throw — just exit quietly instead of crashing the whole file.
if (!form) {
  console.warn('signup.js: #signupForm not found on this page — skipping signup handler.');
} else {

  form.addEventListener('submit', async (e) => {
    // This MUST run first, synchronously, before any other logic —
    // otherwise the browser falls back to a native form submit
    // (page reload + credentials appended to the URL as query params).
    e.preventDefault();

    const name = document.getElementById('signupName').value.trim();
    const email = document.getElementById('signupEmail').value.trim();
    const password = document.getElementById('signupPassword').value;
    const confirmPassword = document.getElementById('signupConfirmPassword').value;
    const agreedToTerms = document.getElementById('terms').checked;

    errorEl.style.display = 'none';

    if (!name || !email || !password || !confirmPassword) {
      errorEl.textContent = "Please fill in all fields.";
      errorEl.style.display = 'block';
      return;
    }

    if (!agreedToTerms) {
      errorEl.textContent = "You must agree to the Privacy Policy and Terms of Service.";
      errorEl.style.display = 'block';
      return;
    }

    if (password !== confirmPassword) {
      errorEl.textContent = "Passwords do not match.";
      errorEl.style.display = 'block';
      return;
    }

    if (password.length < 6) {
      errorEl.textContent = "Password must be at least 6 characters.";
      errorEl.style.display = 'block';
      return;
    }

    const submitBtn = form.querySelector('.signup__btn');
    submitBtn.disabled = true;
    submitBtn.textContent = "Signing up...";

    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;

      // role is locked to "attendee" here AND enforced server-side by
      // firestore.rules (allow create requires role == 'attendee' and
      // no status field) — so even a modified request can't self-promote.
      await setDoc(doc(db, "users", user.uid), {
        name,
        email,
        role: "attendee",
        createdAt: serverTimestamp()
      });

      window.location.href = "user-dashboard.html";
    } catch (error) {
      console.error("Signup error code:", error.code, error.message);

      // Friendlier messages for the most common Firebase auth errors
      let message = error.message;
      if (error.code === 'auth/email-already-in-use') {
        message = "This email is already registered. Try logging in instead.";
      } else if (error.code === 'auth/invalid-email') {
        message = "Please enter a valid email address.";
      } else if (error.code === 'auth/weak-password') {
        message = "Password is too weak. Please choose a stronger password.";
      } else if (error.code === 'auth/unauthorized-domain') {
        message = "This domain isn't authorized for sign up yet. Please contact the site admin.";
      }

      errorEl.textContent = message;
      errorEl.style.display = 'block';
      submitBtn.disabled = false;
      submitBtn.textContent = "Sign up";
    }
  });

}