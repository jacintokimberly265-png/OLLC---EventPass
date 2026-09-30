import {
    auth,
    db,
    onAuthStateChanged,
    doc,
    getDoc
} from './firebase-config.js';

const sidebarAvatar = document.getElementById('sidebarAvatar');
const sidebarName = document.getElementById('sidebarName');
const eventContainer = document.getElementById('eventContainer');

let currentEventId = null; // kept in scope so the Register button handler can read it

// This page is public — anyone can view event details without being
// signed in (firestore.rules already allows public read on /events).
// Only the Buy Ticket action (handleRegisterClick, below) requires an
// account; a guest who clicks it gets a warning instead of the page
// being blocked outright.
let isSignedIn = false;

onAuthStateChanged(auth, async (user) => {
    console.log('AUTH STATE:', user); // TEMP — remove after checking
    isSignedIn = !!user;

    if (user) {
        // Load user profile info for the sidebar. The sidebar itself is
        // hidden via CSS on this page, but keep this in sync in case
        // that ever changes.
        try {
            const userSnap = await getDoc(doc(db, "users", user.uid));
            if (userSnap.exists()) {
                const userData = userSnap.data();
                sidebarName.textContent = userData.name || user.email || "User";
                setAvatarDisplay(sidebarAvatar, userData.name, userData.avatar);
            }
        } catch (err) {
            console.error("Failed to load user profile:", err);
        }
    }

    // Always load the event, signed in or not — this page is public.
    await loadEvent();
});

async function loadEvent() {
    const params = new URLSearchParams(window.location.search);
    const eventId = params.get('id');

    if (!eventId) {
        showError("No event specified.");
        return;
    }

    try {
        const eventSnap = await getDoc(doc(db, "events", eventId));

        if (!eventSnap.exists()) {
            showError(`Event not found. <a href="${backLinkHref()}">Back to events</a>`);
            return;
        }

        renderEvent(eventId, eventSnap.data());
    } catch (err) {
        console.error("Failed to load event:", err);
        showError("Something went wrong loading this event. Please try again later.");
    }
}

// Signed-in users came from the dashboard's Browse Events page and
// should go back there; guests came from the public events-public-view
// page (or a direct/shared link) and don't have access to the
// login-gated dashboard, so they go back to the public list instead.
function backLinkHref() {
    return isSignedIn ? 'browse-events.html' : 'events-public-view.html';
}

function formatEventDate(timestamp) {
    if (!timestamp) return '';
    const dateObj = typeof timestamp.toDate === 'function' ? timestamp.toDate() : new Date(timestamp);
    if (isNaN(dateObj.getTime())) return '';
    return dateObj.toLocaleString('en-PH', {
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
    });
}

// Just the time portion, e.g. "5:00 AM" — used for the end time, since
// repeating the full date again ("September 22, 2026, 11:00 PM") would be
// redundant when start and end fall on the same day.
function formatTimeOnly(timestamp) {
    if (!timestamp) return '';
    const dateObj = typeof timestamp.toDate === 'function' ? timestamp.toDate() : new Date(timestamp);
    if (isNaN(dateObj.getTime())) return '';
    return dateObj.toLocaleString('en-PH', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
    });
}

// Combines start and end into one line, e.g.
// "September 22, 2026, 5:00 AM – 11:00 PM" when both fall on the same day,
// or "September 22, 2026, 5:00 AM – September 23, 2026, 1:00 AM" when the
// event runs past midnight. Falls back to just the start time if there's
// no end time set on the event yet.
function formatEventDateRange(startTimestamp, endTimestamp) {
    const startLabel = formatEventDate(startTimestamp);
    if (!endTimestamp) return startLabel;

    const startDate = startTimestamp && typeof startTimestamp.toDate === 'function' ? startTimestamp.toDate() : new Date(startTimestamp);
    const endDate = typeof endTimestamp.toDate === 'function' ? endTimestamp.toDate() : new Date(endTimestamp);
    if (isNaN(endDate.getTime())) return startLabel;

    const sameDay = !isNaN(startDate.getTime()) &&
        startDate.getFullYear() === endDate.getFullYear() &&
        startDate.getMonth() === endDate.getMonth() &&
        startDate.getDate() === endDate.getDate();

    const endLabel = sameDay ? formatTimeOnly(endTimestamp) : formatEventDate(endTimestamp);
    return `${startLabel} – ${endLabel}`;
}

function renderEvent(eventId, event) {
    currentEventId = eventId; // store for the Register button handler

    document.title = `${event.name || 'Event'} - OLLC EventPass`;

    const hasPrice = event.price !== undefined && event.price !== null && Number(event.price) > 0;
    const priceDisplay = hasPrice ? `₱${Number(event.price).toFixed(2)}` : 'Free';

    const isConcert = event.eventType === 'concert';
    eventContainer.innerHTML = `
        <a href="${backLinkHref()}" class="nav-back"><i class="fa-solid fa-arrow-left"></i> <span> </span></a>
        <div class="event-hero${isConcert ? ' event-hero--concert' : ''}"${isConcert ? '' : ` style="background-image: url('${escapeHtml(event.image || '')}');"`} aria-label="Event details">
           ${isConcert ? `<div class="event-hero__poster" style="background-image: url('${escapeHtml(event.image || '')}');" aria-label="${escapeHtml(event.name || 'Concert poster')}"></div>` : '<div class="event-hero__overlay"></div><div class="event-hero__fold"></div>'}
           <span class="event-hero__price">${priceDisplay}</span>
            <div class="event-hero__body">
                <div class="event-hero__title-row">
                    <h1>${escapeHtml(event.name || '')}</h1>
                </div>
                <p class="event-hero__desc">${escapeHtml(event.description || '')}</p>
                <div class="meta-row meta-row--vertical">
                    <span><i class="fa-solid fa-calendar-days"></i> ${escapeHtml(formatEventDateRange(event.eventDate, event.eventEndDate))}</span>
                    <span><i class="fa-solid fa-location-dot"></i> ${escapeHtml(event.venue || '')}</span>
                </div>
                <div class="event-hero__actions">
                    <button type="button" id="registerBtn" class="btn-register">Buy Ticket</button>
                </div>
            </div>
        </div>
    `;

    document.getElementById('registerBtn').addEventListener('click', handleRegisterClick);
}

// ---------------------------------------------------------------------
// Guest-warning modal (replaces the native browser alert()).
// Styled inline so it doesn't depend on style.css having matching
// classes yet — safe to move these rules into style.css later if you'd
// rather keep styling centralized there.
// ---------------------------------------------------------------------
function injectGuestModalStyles() {
    if (document.getElementById('guestModalStyles')) return; // only once

    const style = document.createElement('style');
    style.id = 'guestModalStyles';
    style.textContent = `
        .guest-modal__overlay {
            position: fixed;
            inset: 0;
            background: rgba(10, 6, 30, 0.65);
            backdrop-filter: blur(3px);
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 9999;
            opacity: 0;
            transition: opacity 0.18s ease;
        }
        .guest-modal__overlay.guest-modal--visible {
            opacity: 1;
        }
        .guest-modal__card {
            background: linear-gradient(160deg, #1b1240 0%, #120b2e 100%);
            border: 1px solid rgba(255, 255, 255, 0.08);
            border-radius: 16px;
            padding: 28px 26px 22px;
            width: min(360px, 88vw);
            box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
            transform: translateY(8px) scale(0.98);
            transition: transform 0.18s ease;
            text-align: center;
        }
        .guest-modal__overlay.guest-modal--visible .guest-modal__card {
            transform: translateY(0) scale(1);
        }
        .guest-modal__icon {
            width: 48px;
            height: 48px;
            margin: 0 auto 14px;
            border-radius: 50%;
            background: rgba(99, 102, 241, 0.15);
            color: #818cf8;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 20px;
        }
        .guest-modal__title {
            color: #fff;
            font-size: 17px;
            font-weight: 700;
            margin: 0 0 8px;
        }
        .guest-modal__message {
            color: rgba(255, 255, 255, 0.75);
            font-size: 14px;
            line-height: 1.5;
            margin: 0 0 22px;
        }
        .guest-modal__actions {
            display: flex;
            gap: 8px;
        }
        .guest-modal__btn {
            flex: 1;
            padding: 11px 8px;
            border-radius: 10px;
            font-size: 13px;
            font-weight: 600;
            border: none;
            cursor: pointer;
            text-decoration: none !important;
            transition: opacity 0.15s ease, transform 0.1s ease;
        }
        .guest-modal__btn:focus,
        .guest-modal__btn:active {
            text-decoration: none !important;
        }
        .guest-modal__btn:active {
            transform: scale(0.97);
        }
        .guest-modal__btn--primary {
            background: #4f46e5;
            color: #fff;
        }
        .guest-modal__btn--primary:hover {
            opacity: 0.92;
            text-decoration: underline !important;
        }
        .guest-modal__btn--secondary {
            background: rgba(255, 255, 255, 0.08);
            color: rgba(255, 255, 255, 0.85);
        }
        .guest-modal__btn--secondary:hover {
            background: rgba(255, 255, 255, 0.14);
            text-decoration: underline !important;
        }
        .guest-modal__btn--ghost {
            background: transparent;
            color: rgba(255, 255, 255, 0.55);
        }
        .guest-modal__btn--ghost:hover {
            color: rgba(255, 255, 255, 0.8);
        }
    `;
    document.head.appendChild(style);
}

function showGuestSignupModal(redirectTo) {
    injectGuestModalStyles();

    const overlay = document.createElement('div');
    overlay.className = 'guest-modal__overlay';
    overlay.innerHTML = `
        <div class="guest-modal__card" role="dialog" aria-modal="true" aria-labelledby="guestModalTitle">
            <div class="guest-modal__icon"><i class="fa-solid fa-ticket"></i></div>
            <p class="guest-modal__title" id="guestModalTitle">Log in or sign up to buy a ticket</p>
            <p class="guest-modal__message">You'll need an OLLC EventPass account to purchase and receive your QR ticket.</p>
            <div class="guest-modal__actions">
                <button type="button" class="guest-modal__btn guest-modal__btn--ghost" id="guestModalCancel">Cancel</button>
                <button type="button" class="guest-modal__btn guest-modal__btn--secondary" id="guestModalLogin">Log In</button>
                <button type="button" class="guest-modal__btn guest-modal__btn--primary" id="guestModalSignup">Sign Up</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('guest-modal--visible'));

    function close() {
        overlay.classList.remove('guest-modal--visible');
        setTimeout(() => overlay.remove(), 180);
    }

    overlay.querySelector('#guestModalCancel').addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close();
    });
    overlay.querySelector('#guestModalSignup').addEventListener('click', () => {
        window.location.href = `signup.html?redirect=${encodeURIComponent(redirectTo)}`;
    });
    overlay.querySelector('#guestModalLogin').addEventListener('click', () => {
        window.location.href = `login.html?redirect=${encodeURIComponent(redirectTo)}`;
    });
}

// Shown when a signed-in user tries to buy a ticket they already own
// (server responds with 409). Reuses the guest modal styles.
function showAlreadyOwnedModal() {
    injectGuestModalStyles();

    const overlay = document.createElement('div');
    overlay.className = 'guest-modal__overlay';
    overlay.innerHTML = `
        <div class="guest-modal__card" role="dialog" aria-modal="true" aria-labelledby="ownedModalTitle">
            <div class="guest-modal__icon"><i class="fa-solid fa-circle-check"></i></div>
            <p class="guest-modal__title" id="ownedModalTitle">You already have a ticket</p>
            <p class="guest-modal__message">You've already bought a ticket for this event. You can find your QR ticket in My Tickets.</p>
            <div class="guest-modal__actions">
                <button type="button" class="guest-modal__btn guest-modal__btn--ghost" id="ownedModalClose">Close</button>
                <button type="button" class="guest-modal__btn guest-modal__btn--primary" id="ownedModalView">View My Tickets</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('guest-modal--visible'));

    function close() {
        overlay.classList.remove('guest-modal--visible');
        setTimeout(() => overlay.remove(), 180);
    }

    overlay.querySelector('#ownedModalClose').addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close();
    });
    overlay.querySelector('#ownedModalView').addEventListener('click', () => {
        window.location.href = 'my-tickets.html';
    });
}

async function handleRegisterClick() {
    const btn = document.getElementById('registerBtn');
    const user = auth.currentUser;

    if (!user) {
        // Guest tried to buy — show a styled in-app modal instead of the
        // native browser alert(). They can dismiss it or continue to
        // signup.html with a redirect back to this exact event.
        const backTo = window.location.pathname + window.location.search;
        showGuestSignupModal(backTo);
        return;
    }

    if (!currentEventId) {
        alert("No event specified.");
        return;
    }

    btn.disabled = true;
    btn.textContent = "Starting payment...";

    try {
        const idToken = await user.getIdToken();

        const res = await fetch('/api/create-payment', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${idToken}`,
            },
            body: JSON.stringify({ eventId: currentEventId }),
        });

        const data = await res.json();

        if (res.status === 409) {
            btn.disabled = false;
            btn.textContent = "Buy Ticket";
            showAlreadyOwnedModal();
            return;
        }

        if (data.status !== 'success' || !data.checkoutUrl) {
            alert(data.message || 'Could not start payment. Please try again.');
            btn.disabled = false;
            btn.textContent = "Buy Ticket";
            return;
        }

        window.location.href = data.checkoutUrl;

    } catch (err) {
        console.error('Failed to start payment:', err);
        alert('Something went wrong. Please try again.');
        btn.disabled = false;
        btn.textContent = "Buy Ticket";
    }
}

function showError(message) {
    eventContainer.innerHTML = `
        <a href="${backLinkHref()}" class="nav-back"><i class="fa-solid fa-arrow-left"></i> <span> </span></a>
        <p style="padding: 24px 0;">${message}</p>
    `;
}

function setAvatarDisplay(el, name, avatarUrl) {
    if (!el) return;
    if (avatarUrl) {
        el.style.backgroundImage = `url('${avatarUrl}')`;
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        el.textContent = '';
    } else {
        el.style.backgroundImage = '';
        el.textContent = (name || 'U').charAt(0).toUpperCase();
    }
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// Sidebar profile chevron dropdown (Edit Profile)
(function () {
    var trigger = document.getElementById('sidebarProfileTrigger');
    var dropdown = document.getElementById('sidebarProfileDropdown');
    var profile = document.getElementById('sidebarProfile');
    if (!trigger || !dropdown || !profile) return;

    trigger.addEventListener('click', function (e) {
        e.stopPropagation();
        var isOpen = profile.classList.toggle('open');
        trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });

    document.addEventListener('click', function (e) {
        if (!profile.contains(e.target)) {
            profile.classList.remove('open');
            trigger.setAttribute('aria-expanded', 'false');
        }
    });
})();