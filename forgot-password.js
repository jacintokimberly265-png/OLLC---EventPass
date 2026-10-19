import { auth, sendPasswordResetEmail } from './firebase-config.js';

const form = document.getElementById('forgotForm');
const errorEl = document.getElementById('forgotError');
const successEl = document.getElementById('forgotSuccess');

function showError(message) {
  successEl.style.display = 'none';
  errorEl.textContent = message;
  errorEl.style.display = 'block';
}

function showSuccess(message) {
  errorEl.style.display = 'none';
  successEl.textContent = message;
  successEl.style.display = 'block';
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorEl.style.display = 'none';
  successEl.style.display = 'none';

  const email = document.getElementById('forgotEmail').value.trim();

  if (!email) {
    return showError("Please enter your email.");
  }

  const submitBtn = form.querySelector('button[type="submit"]');
  submitBtn.disabled = true;

  try {
    await sendPasswordResetEmail(auth, email);
    // Same message regardless of whether the account exists,
    // so this endpoint can't be used to enumerate registered emails.
    showSuccess("If an account exists for that email, a reset link has been sent.");
    form.reset();
  } catch (error) {
    if (error.code === 'auth/invalid-email') {
      showError("Please enter a valid email address.");
    } else if (error.code === 'auth/user-not-found') {
      // Only thrown when Firebase's email enumeration protection is off.
      // Show the same generic success message as a real account so this
      // form can't be used to discover which emails are registered.
      showSuccess("If an account exists for that email, a reset link has been sent.");
      form.reset();
    } else if (error.code === 'auth/too-many-requests') {
      showError("Too many attempts. Please try again later.");
    } else {
      showError("Something went wrong. Please try again.");
    }
  } finally {
    submitBtn.disabled = false;
  }
});