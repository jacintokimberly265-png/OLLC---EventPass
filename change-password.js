 import { auth, db } from './firebase-config.js';
    import {
        onAuthStateChanged,
        signOut
    } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
    import {
        doc,
        getDoc,
        collection,
        query,
        where,
        orderBy,
        getDocs
    } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const form = document.getElementById('changePasswordForm');
const currentPasswordInput = document.getElementById('currentPassword');
const newPasswordInput = document.getElementById('newPassword');
const confirmPasswordInput = document.getElementById('confirmPassword');
const errorEl = document.getElementById('passwordError');
const successEl = document.getElementById('passwordSuccess');
const submitBtn = document.getElementById('submitBtn');

let currentUser = null;

onAuthStateChanged(auth, (user) => {
    if (!user) {
        window.location.href = "login.html";
        return;
    }
    currentUser = user;
});

form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideMessages();

    const currentPassword = currentPasswordInput.value;
    const newPassword = newPasswordInput.value;
    const confirmPassword = confirmPasswordInput.value;

    if (!currentPassword || !newPassword || !confirmPassword) {
        showError("Please fill in all password fields.");
        return;
    }
    if (newPassword.length < 8) {
        showError("New password must be at least 8 characters.");
        return;
    }
    if (newPassword !== confirmPassword) {
        showError("New password and confirmation do not match.");
        return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Updating…";

    try {
        // Firebase requires a recent sign-in before changing sensitive info
        // like a password, so we reauthenticate with their current password first.
        const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
        await reauthenticateWithCredential(currentUser, credential);

        await updatePassword(currentUser, newPassword);

        successEl.style.display = 'block';
        form.reset();
        setTimeout(() => {
            window.location.href = "profile-edit.html?password_changed=1";
        }, 1500);
    } catch (err) {
        console.error("Password change failed:", err);
        if (err.code === 'auth/wrong-password' || err.code === 'auth/invalid-credential') {
            showError("Current password is incorrect.");
        } else if (err.code === 'auth/too-many-requests') {
            showError("Too many attempts. Please try again later.");
        } else if (err.code === 'auth/weak-password') {
            showError("New password is too weak. Please choose a stronger one.");
        } else {
            showError("Something went wrong updating your password. Please try again.");
        }
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Update password";
    }
});

function showError(msg) {
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
}

function hideMessages() {
    errorEl.style.display = 'none';
    successEl.style.display = 'none';
}