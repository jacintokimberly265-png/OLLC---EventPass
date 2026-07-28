import { auth, db } from './firebase-config.js';
import {
    onAuthStateChanged,
    signOut,
    deleteUser
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
    doc,
    getDoc,
    setDoc,
    updateDoc,
    collection,
    query,
    where,
    orderBy,
    limit,
    getDocs,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const sidebarAvatar = document.getElementById('sidebarAvatar');
const sidebarName = document.getElementById('sidebarName');
const eventContainer = document.getElementById('eventContainer');

let currentEventId = null; // CHANGED: kept in scope so the Register button handler can read it

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = "login.html";
        return;
    }

    // Load user profile info for the sidebar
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
            showError('Event not found. <a href="browse-events.html">Back to events</a>');
            return;
        }

        renderEvent(eventId, eventSnap.data());
    } catch (err) {
        console.error("Failed to load event:", err);
        showError("Something went wrong loading this event. Please try again later.");
    }
}

function renderEvent(eventId, event) {
    currentEventId = eventId; // CHANGED: store for the Register button handler

    document.title = `${event.name || 'Event'} - OLLC EventPass`;

    eventContainer.innerHTML = `
        <a href="browse-events.html" class="nav-back"><i class="fa-solid fa-arrow-left"></i> <span> </span></a>
        <div class="event-preview-card" aria-label="Event preview card">
            <img src="${escapeHtml(event.image || '')}" alt="${escapeHtml(event.name || '')}" class="event-preview-card__img">
            <div class="event-content event-preview-card__content">
                <h1>${escapeHtml(event.name || '')}</h1>
                <div class="meta-row">
                    <span><i class="fa-solid fa-calendar"></i> ${escapeHtml(event.date || '')}</span>
                    <span><i class="fa-solid fa-location-dot"></i> ${escapeHtml(event.venue || '')}</span>
                </div>
                <p>${escapeHtml(event.description || '')}</p>
                <!-- CHANGED: was <a href="get-ticket.php?event_id=..."> — now a
                     button that calls api/get-ticket.js via handleRegisterClick,
                     since ticket issuing now needs a POST request with an
                     Authorization header (Firebase ID token), which a plain
                     link/GET request can't send. -->
                <button type="button" id="registerBtn" class="btn-register">Register Now!</button>
            </div>
        </div>
    `;

    document.getElementById('registerBtn').addEventListener('click', handleRegisterClick);
}

async function handleRegisterClick() {
    const btn = document.getElementById('registerBtn');
    const user = auth.currentUser;

    if (!user) {
        window.location.href = "login.html";
        return;
    }

    if (!currentEventId) {
        alert("No event specified.");
        return;
    }

    // Basic loading state so the button can't be double-clicked while the
    // request (auth check + QR generation + Cloudinary upload) is in flight.
    btn.disabled = true;
    btn.textContent = "Getting your ticket...";

    try {
        const idToken = await user.getIdToken();

        const res = await fetch('/api/get-ticket', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${idToken}`,
            },
            body: JSON.stringify({ eventId: currentEventId }),
        });

        const data = await res.json();

        if (data.status === 'duplicate') {
            alert('You already have a ticket for this event.');
            window.location.href = 'my-tickets.html';
            return;
        }

        if (data.status !== 'ok') {
            alert(data.message || 'Could not get ticket. Please try again.');
            btn.disabled = false;
            btn.textContent = "Register Now!";
            return;
        }

        // Success — go see the new ticket.
        window.location.href = 'my-tickets.html';
    } catch (err) {
        console.error('Failed to get ticket:', err);
        alert('Something went wrong. Please try again.');
        btn.disabled = false;
        btn.textContent = "Register Now!";
    }
}

function showError(message) {
    eventContainer.innerHTML = `
        <a href="browse-events.html" class="nav-back"><i class="fa-solid fa-arrow-left"></i> <span> </span></a>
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