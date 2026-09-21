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

const DEFAULT_SUCCESS_TEXT = 'A new code was sent to your email.';

let codeSentThisSession = false;
let resendOnCooldown = false;

// Accepts only same-site pages for the ?redirect= parameter (no external
// URLs, no "javascript:" links) and returns them in relative form, e.g.
// "/event-details.html?id=abc" -> "event-details.html?id=abc".
// FIXED: this used to reject every value that started with "/", but
// event-details.js sends exactly that (window.location.pathname + search),
// so guests were dropped on their dashboard instead of the event they wanted.
function getRedirectParam() {
    const raw = new URLSearchParams(window.location.search).get('redirect');
    if (!raw) return null;
    if (raw.startsWith('//') || raw.includes('\\') || raw.includes('://')) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null; // any "scheme:" such as javascript:
    const relative = raw.replace(/^\//, '');
    return relative || null;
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

function showSuccess(message = DEFAULT_SUCCESS_TEXT) {
    successMsg.textContent = message;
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
    if (result.status === 'success') return;

    // A code was sent moments ago (for example right after login, or when an
    // admin page sent you back here). That code is still valid, so this is
    // not an error: tell the person to use it.
    if (result.message && result.message.startsWith('Please wait')) {
        showSuccess('A code was already sent to your email. Please check your inbox and enter it below.');
        return;
    }

    showError(result.message || 'Could not send code, try resending.');
    codeSentThisSession = false;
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
            // The server just stamped this sign-in as code-verified. Refresh the
            // login token so the stamp is present before we open any protected
            // page (admin pages, staff scanner, Firestore rules all check it).
            await user.getIdToken(true);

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