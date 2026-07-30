import { auth, db } from './firebase-config.js';
import { createUserWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { doc, setDoc } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const form = document.getElementById('signupForm');
const errorEl = document.getElementById('signupError');

form.addEventListener('submit', async (e) => {
  e.preventDefault();

  const name = document.getElementById('signupName').value.trim();
  const email = document.getElementById('signupEmail').value.trim();
  const password = document.getElementById('signupPassword').value;
  const confirmPassword = document.getElementById('signupConfirmPassword').value;
  const agreedToTerms = document.getElementById('terms').checked;

  errorEl.style.display = 'none';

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

  const submitBtn = form.querySelector('.signup__btn');
  submitBtn.disabled = true;
  submitBtn.textContent = "Signing up...";

  try {
    const userCredential = await createUserWithEmailAndPassword(auth, email, password);
    const user = userCredential.user;

    await setDoc(doc(db, "users", user.uid), {
      name,
      email,
      createdAt: new Date()
    });

    window.location.href = "user-dashboard.html";
  } catch (error) {
    console.error("Signup error:", error);
    errorEl.textContent = error.message;
    errorEl.style.display = 'block';
    submitBtn.disabled = false;
    submitBtn.textContent = "Sign up";
  }
});