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
// being blocked outright. The sidebar is already hidden entirely on
// this page via the event-details-embedded CSS, so there's no
// dashboard chrome to adjust for guests — the only thing that differs
// is where the "back" link goes.
let isSignedIn = false;

onAuthStateChanged(auth, async (user) => {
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
    // Firestore Timestamp has a toDate() method; handle raw dates too just in case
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

function renderEvent(eventId, event) {
    currentEventId = eventId; // store for the Register button handler

    document.title = `${event.name || 'Event'} - OLLC EventPass`;

    const hasPrice = event.price !== undefined && event.price !== null && Number(event.price) > 0;
    const priceDisplay = hasPrice ? `₱${Number(event.price).toFixed(2)}` : 'Free';

    eventContainer.innerHTML = `
        <a href="${backLinkHref()}" class="nav-back"><i class="fa-solid fa-arrow-left"></i> <span> </span></a>
        <div class="event-hero" style="background-image: url('${escapeHtml(event.image || '')}');" aria-label="Event details">
           <div class="event-hero__overlay"></div>
           <div class="event-hero__fold"></div>
           <span class="event-hero__price">${priceDisplay}</span>
            <div class="event-hero__body">
                <div class="event-hero__title-row">
                    <h1>${escapeHtml(event.name || '')}</h1>
                </div>
                <p class="event-hero__desc">${escapeHtml(event.description || '')}</p>
                <div class="meta-row meta-row--vertical">
                    <span><i class="fa-solid fa-calendar-days"></i> ${escapeHtml(formatEventDate(event.eventDate))}</span>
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

async function handleRegisterClick() {
    const btn = document.getElementById('registerBtn');
    const user = auth.currentUser;

    if (!user) {
        // Guest tried to buy — warn them instead of silently blocking the
        // page. They dismiss the alert, then land on signup.html with a
        // redirect back to this exact event (harmless no-op if
        // signup.html doesn't read/use that param).
        alert('You need to sign up or log in first to buy a ticket.');
        const backTo = window.location.pathname + window.location.search;
        window.location.href = `signup.html?redirect=${encodeURIComponent(backTo)}`;
        return;
    }

    if (!currentEventId) {
        alert("No event specified.");
        return;
    }

    // Basic loading state so the button can't be double-clicked while the
    // payment link is being created.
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
    alert('You already have a ticket for this event.');
    btn.disabled = false;
    btn.textContent = "Buy Ticket";
    window.location.href = 'my-tickets.html';
    return;
}

        if (data.status !== 'success' || !data.checkoutUrl) {
            alert(data.message || 'Could not start payment. Please try again.');
            btn.disabled = false;
            btn.textContent = "Buy Ticket";
            return;
        }

        // Redirect to PayMongo's GCash checkout page.
        // After payment, PayMongo sends the user back to payment-success.html,
        // and the actual ticket is created by paymongo-webhook.js once the
        // payment is confirmed server-side.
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