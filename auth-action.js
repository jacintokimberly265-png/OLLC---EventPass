import {
  auth,
  verifyPasswordResetCode,
  confirmPasswordReset,
} from "./firebase-config.js";

const params = new URLSearchParams(window.location.search);
const mode = params.get("mode");
const oobCode = params.get("oobCode");

const titleEl = document.getElementById("title");
const messageEl = document.getElementById("message");
const form = document.getElementById("resetForm");
const emailEl = document.getElementById("accountEmail");
const newPassword = document.getElementById("newPassword");
const confirmPassword = document.getElementById("confirmPassword");
const submitBtn = document.getElementById("submitBtn");
const loginLink = document.getElementById("loginLink");
const continueBtn = document.getElementById("continueBtn");

function showMessage(title, text, type = "") {
  titleEl.textContent = title;
  messageEl.textContent = text;
  messageEl.className = `aa-message ${type}`.trim();
}

function friendlyError(err) {
  switch (err?.code) {
    case "auth/expired-action-code":
      return "This link has expired. Ask your admin to send a new reset email.";
    case "auth/invalid-action-code":
      return "This link is invalid or was already used. Ask your admin to send a new reset email.";
    case "auth/user-disabled":
      return "This account is disabled. Contact your admin.";
    case "auth/user-not-found":
      return "No account matches this link.";
    case "auth/weak-password":
      return "Password is too weak. Use at least 6 characters.";
    case "auth/network-request-failed":
      return "Network problem. Check your connection and try again.";
    default:
      return err?.message || "Something went wrong. Please try again.";
  }
}

// Nothing touches Firebase until the person clicks "Continue". Email
// scanners that open links in a headless browser never click, so they
// can't use up the reset code.
function init() {
  if (mode !== "resetPassword" || !oobCode) {
    showMessage("Invalid link", "This page needs a reset link from your email.", "error");
    return;
  }
  showMessage("Reset your password", "Click continue to set a new password for your account.");
  continueBtn.hidden = false;
}

continueBtn.addEventListener("click", async () => {
  continueBtn.disabled = true;
  continueBtn.textContent = "Checking link…";

  try {
    const email = await verifyPasswordResetCode(auth, oobCode);
    emailEl.textContent = email;
    continueBtn.hidden = true;
    showMessage("Set a new password", "Choose a password you haven't used before.");
    form.hidden = false;
    newPassword.focus();
  } catch (err) {
    console.error("verifyPasswordResetCode failed:", err);
    continueBtn.hidden = true;
    showMessage("Can't reset password", friendlyError(err), "error");
  }
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();

  if (newPassword.value.length < 6) {
    showMessage("Set a new password", "Password must be at least 6 characters.", "error");
    return;
  }
  if (newPassword.value !== confirmPassword.value) {
    showMessage("Set a new password", "The two passwords don't match.", "error");
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = "Saving…";

  try {
    await confirmPasswordReset(auth, oobCode, newPassword.value);
    form.hidden = true;
    loginLink.hidden = false;
    showMessage("Password updated", "You can now log in with your new password.", "success");
  } catch (err) {
    console.error("confirmPasswordReset failed:", err);
    showMessage("Couldn't save", friendlyError(err), "error");
    submitBtn.disabled = false;
    submitBtn.textContent = "Save new password";
  }
});

init();