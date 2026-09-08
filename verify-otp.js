import { auth } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";

// Merged into a single endpoint (api/otp.js, dispatched by action:
// 'send' | 'verify') instead of two standalone routes — Vercel's Hobby
// plan caps serverless functions at 12, and this project was already at
// that limit. Same merge pattern as create-payment.js's create/refund
// actions and cloudinary.js's sign/delete actions.
const OTP_ENDPOINT = "https://ollc-eventpass.vercel.app/api/otp";

const maskedEmail = document.getElementById('maskedEmail');
const errorMsg    = document.getElementById('errorMsg');
const successMsg  = document.getElementById('successMsg');
const otpForm     = document.getElementById('otpForm');
const otpInput    = document.getElementById('otpInput');
const verifyBtn   = document.getElementById('verifyBtn');
const resendLink  = document.getElementById('resendLink');

// Guards against double-sending a code: once per page load (refreshes
// won't spam a new email / reset the failed-attempt counter), and a
// cooldown on the manual resend link. The server enforces the real
// 60s cooldown regardless — these just avoid a confusing 429 message
// for someone who did nothing wrong.
let codeSentThisSession = false;
let resendOnCooldown = false;

// NEW: carry the ?redirect= param through from login.js/signup.js, so a
// guest who was sent here after trying to buy a ticket lands back on
// that exact event once OTP succeeds, instead of always landing on
// user-dashboard.html. Read once on load and reused at verify time —
// this page's own URL never changes mid-flow, so no need to re-read it.
function getRedirectParam() {
    const params = new URLSearchParams(window.location.search);
    const redirect = params.get('redirect');
    // Only accept a same-site relative path — never forward to an
    // absolute/external URL a query param could otherwise inject.
    if (redirect && redirect.startsWith('/') === false && !redirect.includes('://')) {
        return redirect;
    }
    return null;
}
const redirectTo = getRedirectParam();

function maskEmail(email) {
    if (!email) return '—';
    const [name, domain] = email.split('@');
    return name.slice(0, 2) + '***@' + domain;
}

function showError(message) {
    errorMsg.textContent = message;
    errorMsg.style.display = 'block';
    successMsg.style.display = 'none';
}

function showSuccess() {
    successMsg.style.display = 'block';
    errorMsg.style.display = 'none';
}

async function sendCode(user) {
    const idToken = await user.getIdToken();
    const res = await fetch(OTP_ENDPOINT, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + idToken
        },
        body: JSON.stringify({ action: 'send' })
    });
    return res.json();
}

// ---- On load: confirm the user is signed in, then auto-send a code ----
onAuthStateChanged(auth, async (user) => {
    if (!user) {
        // FIXED: preserve the redirect through the "not signed in, go log
        // in" bounce too — e.g. if someone opens this URL directly
        // without ever completing password sign-in first.
        window.location.href = redirectTo
            ? `login.html?redirect=${encodeURIComponent(redirectTo)}`
            : "login.html";
        return;
    }

    maskedEmail.textContent = maskEmail(user.email);

    if (codeSentThisSession) return;
    codeSentThisSession = true;

    const result = await sendCode(user);
    if (result.status !== 'success') {
        showError(result.message || 'Could not send code, try resending.');
        codeSentThisSession = false; // allow a retry if the send actually failed
    }
});

// ---- Verify submitted code ----
otpForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorMsg.style.display = 'none';
    successMsg.style.display = 'none';

    if (!/^\d{6}$/.test(otpInput.value.trim())) {
        showError("Enter the 6-digit code.");
        return;
    }

    verifyBtn.disabled = true;
    verifyBtn.textContent = 'Verifying...';

    try {
        const user = auth.currentUser;
        if (!user) {
            window.location.href = redirectTo
                ? `login.html?redirect=${encodeURIComponent(redirectTo)}`
                : "login.html";
            return;
        }

        const idToken = await user.getIdToken();
        const res = await fetch(OTP_ENDPOINT, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + idToken
            },
            body: JSON.stringify({ action: 'verify', otp: otpInput.value.trim() })
        });
        const data = await res.json();

        if (data.status === 'success') {
            // Redirect based on role — matches this project's actual
            // Firestore role values: admin, staff, attendee
            //
            // FIXED: an attendee with a ?redirect= param (e.g. sent here
            // after trying to buy a ticket while signed out) now goes
            // back to that exact page instead of always landing on
            // user-dashboard.html. Staff and admin still always go to
            // their fixed destinations regardless — a ticket-purchase
            // redirect never makes sense for those roles.
            switch (data.role) {
                case 'admin':
                    window.location.href = "admin-dashboard.html";
                    break;
                case 'staff':
                    window.location.href = "staff-scanner.html";
                    break;
                default:
                    window.location.href = redirectTo || "user-dashboard.html";
            }
        } else {
            showError(data.message || 'Invalid or expired code. Please try again.');
        }
    } catch (err) {
        showError('Network error, try again.');
    } finally {
        verifyBtn.disabled = false;
        verifyBtn.textContent = 'Verify';
    }
});

// ---- Resend ----
resendLink.addEventListener('click', async (e) => {
    e.preventDefault();
    if (resendOnCooldown) return;

    const user = auth.currentUser;
    if (!user) return;

    resendOnCooldown = true;
    resendLink.style.pointerEvents = 'none';
    resendLink.textContent = 'Resending...';
    errorMsg.style.display = 'none';

    const result = await sendCode(user);
    if (result.status === 'success') {
        showSuccess();
    } else {
        showError(result.message || 'Could not resend code.');
    }

    setTimeout(() => {
        resendOnCooldown = false;
        resendLink.style.pointerEvents = '';
        resendLink.textContent = 'Resend';
    }, 30000); // 30s client-side cooldown; server enforces 60s regardless
});