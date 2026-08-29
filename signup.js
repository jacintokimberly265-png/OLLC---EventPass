import { auth, db } from './firebase-config.js';
import { createUserWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

const form = document.getElementById('signupForm');
const errorEl = document.getElementById('signupError');

// Composes the display/attendance-record name, e.g. "Kimberly E. Jacinto".
// Middle name is optional — if omitted, no initial is inserted.
function buildFullName(firstName, middleName, surname) {
  const middleInitial = middleName ? `${middleName.charAt(0).toUpperCase()}. ` : '';
  return `${firstName} ${middleInitial}${surname}`.replace(/\s+/g, ' ').trim();
}

if (!form) {
  console.warn('signup.js: #signupForm not found on this page — skipping signup handler.');
} else {

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const firstName = document.getElementById('signupFirstName').value.trim();
    const middleName = document.getElementById('signupMiddleName').value.trim();
    const surname = document.getElementById('signupSurname').value.trim();
    const email = document.getElementById('signupEmail').value.trim();
    const password = document.getElementById('signupPassword').value;
    const confirmPassword = document.getElementById('signupConfirmPassword').value;
    const course = document.getElementById('signupCourse').value.trim();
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

      window.location.href = "user-dashboard.html";
    } catch (error) {
      console.error("Signup error code:", error.code, error.message);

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