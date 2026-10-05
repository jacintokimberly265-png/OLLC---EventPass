import {
    auth,
    db,
    doc,
    getDoc,
    onAuthStateChanged,
    signOut,
    EmailAuthProvider,
    reauthenticateWithCredential,
    updatePassword
} from './firebase-config.js';

const form = document.getElementById('changePasswordForm');
const currentPasswordInput = document.getElementById('currentPassword');
const newPasswordInput = document.getElementById('newPassword');
const confirmPasswordInput = document.getElementById('confirmPassword');
const errorEl = document.getElementById('passwordError');
const successEl = document.getElementById('passwordSuccess');
const submitBtn = document.getElementById('submitBtn');

let currentUser = null;
// Where to send the user afterward — this page is shared by both
// student and admin accounts, but they have different "account" pages
// (profile-edit.html vs settings.html), so this can't be hardcoded.
let returnPage = 'profile-edit.html';

const backLink = document.getElementById('backLink');

// settings.html links here with ?from=settings, so admins get the right
// back link immediately instead of waiting on the role lookup below.
if (new URLSearchParams(window.location.search).get('from') === 'settings') {
    returnPage = 'settings.html';
    if (backLink) {
        backLink.href = returnPage;
        backLink.textContent = 'Back to settings';
    }
}

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = "login.html";
        return;
    }
    currentUser = user;

    try {
        const snap = await getDoc(doc(db, 'users', user.uid));
        if (snap.exists() && snap.data().role === 'admin') {
            returnPage = 'settings.html';
            if (backLink) {
                backLink.href = returnPage;
                backLink.textContent = 'Back to settings';
            }
        }
    } catch (err) {
        // Role lookup failing shouldn't block changing a password — just
        // keep the student-page default.
        console.error("Failed to check account role:", err);
    }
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
            window.location.href = `${returnPage}?password_changed=1`;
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

// Show/hide password eye icons. This page doesn't load script.js, so the
// toggle lives here (self-contained, can't double-fire with another script).
document.querySelectorAll('.otp__toggle-password').forEach((icon) => {
    const input = document.getElementById(icon.dataset.target);
    if (!input) return;

    function toggle() {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        icon.classList.toggle('fa-eye', !show);
        icon.classList.toggle('fa-eye-slash', show);
        icon.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    }

    icon.addEventListener('click', toggle);
    icon.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
        }
    });
});