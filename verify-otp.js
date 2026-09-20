import { auth } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";

// TODO: same Vercel project as scan-ticket, different route
const SEND_OTP_ENDPOINT   = "https://ollc-eventpass.vercel.app/api/send-otp";
const VERIFY_OTP_ENDPOINT = "https://ollc-eventpass.vercel.app/api/verify-otp";

const maskedEmail = document.getElementById('maskedEmail');
const errorMsg    = document.getElementById('errorMsg');
const successMsg  = document.getElementById('successMsg');
const otpForm     = document.getElementById('otpForm');
const otpInput    = document.getElementById('otpInput');
const verifyBtn   = document.getElementById('verifyBtn');
const resendLink  = document.getElementById('resendLink');

let codeSentThisSession = false;
let resendOnCooldown = false;

function getRedirectParam() {
    const params = new URLSearchParams(window.location.search);
    const redirect = params.get('redirect');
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
    const res = await fetch(SEND_OTP_ENDPOINT, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + idToken
        }
    });
    return res.json();
}

onAuthStateChanged(auth, async (user) => {
    if (!user) {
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
        codeSentThisSession = false;
    }
});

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
        const res = await fetch(VERIFY_OTP_ENDPOINT, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + idToken
            },
            body: JSON.stringify({ otp: otpInput.value.trim() })
        });
        const data = await res.json();

        if (data.status === 'success') {
            await user.getIdToken(true); // refresh the token so it carries the new otpAuthTime claim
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
    }, 30000);
});