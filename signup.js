import { auth, db } from './firebase-config.js';
import { createUserWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

const form = document.getElementById('signupForm');
const errorEl = document.getElementById('signupError');

// Accepts only same-site pages for the ?redirect= parameter (no external
// URLs, no "javascript:" links) and returns them in the relative form
// verify-otp.js expects, e.g. "/event-details.html?id=abc" -> "event-details.html?id=abc".
// Returns null when the value is missing or not safe.
function cleanRedirect(raw) {
  if (!raw) return null;
  if (raw.startsWith('//') || raw.includes('\\') || raw.includes('://')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null; // any "scheme:" such as javascript:
  const relative = raw.replace(/^\//, '');
  return relative || null;
}

// Composes the display/attendance-record name, e.g. "Kimberly Eringe Jacinto".
// Middle name is optional — if omitted, it is simply left out.
function buildFullName(firstName, middleName, surname) {
  // Full middle name (not just an initial), e.g. "Kimberly Eringe Jacinto".
  return [firstName, middleName, surname].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

// If #signupCourse is a free-text input (not a <select>), force it
// uppercase live as the user types so what they see matches what gets
// saved. Harmless no-op if the field doesn't exist or is a <select>.
const signupCourseEl = document.getElementById('signupCourse');
if (signupCourseEl && signupCourseEl.tagName === 'INPUT') {
  signupCourseEl.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    e.target.value = e.target.value.toUpperCase();
    e.target.setSelectionRange(pos, pos);
  });
}

if (!form) {
  console.warn('signup.js: #signupForm not found on this page — skipping signup handler.');
} else {

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const firstName = document.getElementById('signupFirstName').value.trim();
    const middleName = document.getElementById('signupMiddleName').value.trim();
    const surname = document.getElementById('signupSurname').value.trim();
    const email = document.getElementById('signupEmail').value.trim().toLowerCase();
    const password = document.getElementById('signupPassword').value;
    const confirmPassword = document.getElementById('signupConfirmPassword').value;
    // Course must always be stored uppercase (e.g. "BSIT") — this is what
    // the admin dashboard groups/filters by, and firestore.rules now
    // rejects any lowercase course write outright, so normalizing here
    // avoids a signup failing with a cryptic permission error.
    const course = document.getElementById('signupCourse').value.trim().toUpperCase();
    const yearLevel = document.getElementById('signupYearLevel').value.trim();
    const section = document.getElementById('signupSection').value.trim().toUpperCase();
    const agreedToTerms = document.getElementById('terms').checked;

    errorEl.style.display = 'none';

    if (!firstName || !surname || !email || !password || !confirmPassword || !course || !yearLevel || !section) {
      errorEl.textContent = "Please fill in all fields.";
      errorEl.style.display = 'block';
      return;
    }

    if (!/^[1-4]$/.test(yearLevel)) {
      errorEl.textContent = "Year Level must be a number from 1 to 4.";
      errorEl.style.display = 'block';
      return;
    }

    if (!/^[A-Z]$/.test(section)) {
      errorEl.textContent = "Section must be a single letter (e.g. A).";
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

    if (password.length < 8) {
      errorEl.textContent = "Password must be at least 8 characters.";
      errorEl.style.display = 'block';
      return;
    }

    const submitBtn = form.querySelector('.signup__btn');
    submitBtn.disabled = true;
    submitBtn.textContent = "Signing up...";

    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;

      const name = buildFullName(firstName, middleName, surname);

      await setDoc(doc(db, "users", user.uid), {
        name,
        firstName,
        middleName,
        surname,
        email,
        course,
        yearLevel: Number(yearLevel),
        section,
        role: "attendee",
        createdAt: serverTimestamp()
      });

      // Signup intentionally skips the OTP code step — only login requires
      // it. If this page was opened with a ?redirect= (e.g. a guest sent
      // here from event-details.js after trying to buy a ticket while
      // signed out), send them back to that exact page instead of always
      // landing on the dashboard.
      const params = new URLSearchParams(window.location.search);
      const redirect = cleanRedirect(params.get('redirect'));
      window.location.href = redirect || "user-dashboard.html";
    } catch (error) {
      console.error("Signup error code:", error.code, error.message);

      let message = error.message;
      if (error.code === 'auth/email-already-in-use') {
        message = "This email is already registered. Try logging in instead.";
      } else if (error.code === 'auth/invalid-email') {
        message = "Please enter a valid email address.";
      } else if (error.code === 'auth/weak-password') {
        message = "Password is too weak. Please choose a stronger password.";
      } else if (error.code === 'auth/password-does-not-meet-requirements') {
        // Thrown when the project's Firebase password policy rejects the
        // password (e.g. minimum length 8) — shown instead of Firebase's raw text.
        message = "Your password doesn't meet the requirements. Use at least 8 characters and choose a stronger password.";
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