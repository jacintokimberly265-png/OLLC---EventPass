import { auth, db } from './firebase-config.js';
import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
    doc,
    getDoc,
    collectionGroup,
    query,
    where,
    orderBy,
    getDocs
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

// CHANGED: this file now reuses your shared firebase-config.js (same as
// browse-events.js) instead of re-initializing Firebase with placeholder
// config values. Also bumped the SDK version to 11.0.2 to match your other
// pages.

const ticketContainer = document.getElementById('ticketContainer');
const sidebarAvatar = document.getElementById('sidebarAvatar');
const sidebarName = document.getElementById('sidebarName');

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        // Not logged in — send back to login
        window.location.href = "login.html";
        return;
    }

    // Load user profile info for the sidebar
    try {
        const userSnap = await getDoc(doc(db, "users", user.uid));
        if (userSnap.exists()) {
            const userData = userSnap.data();
            sidebarName.textContent = userData.name || user.email || "User";
            if (userData.avatar) {
                sidebarAvatar.style.backgroundImage = `url('${userData.avatar}')`;
                sidebarAvatar.style.backgroundSize = "cover";
                sidebarAvatar.style.backgroundPosition = "center";
                sidebarAvatar.textContent = "";
            } else {
                sidebarAvatar.textContent = (userData.name || user.email || "U").charAt(0).toUpperCase();
            }
        }
    } catch (err) {
        console.error("Failed to load user profile:", err);
    }

    // Load this user's tickets
    loadTickets(user);
});

async function loadTickets(user) {
    try {
        // CHANGED: tickets live in a SUBCOLLECTION under each event
        // (events/{eventId}/tickets/{ticketId}), not a top-level "tickets"
        // collection. To search across every event for this one user, we
        // need a collectionGroup query targeting "tickets" wherever it
        // appears, filtered by attendeeUid (set by api/get-ticket.js).
        const ticketsRef = collectionGroup(db, "tickets");
        const q = query(
            ticketsRef,
            where("attendeeUid", "==", user.uid),
            orderBy("createdAt", "desc")
        );
        const snapshot = await getDocs(q);

        if (snapshot.empty) {
            ticketContainer.innerHTML =
                '<p class="recent-tickets__empty">You have no tickets yet. <a href="browse-events.html">Browse events</a> to get one.</p>';
            return;
        }

        let html = "";
        snapshot.forEach((docSnap) => {
            const ticket = docSnap.data();
            html += renderTicketCard(ticket);
        });
        ticketContainer.innerHTML = html;
    } catch (err) {
        console.error("Failed to load tickets:", err);
        // CHANGED: a collectionGroup query with where()+orderBy() on
        // different fields needs a composite index. On first run, Firestore
        // will throw a "query requires an index" error in the console with
        // a direct link to create it — click that link once and the query
        // will work from then on.
        ticketContainer.innerHTML =
            '<p class="recent-tickets__empty">Something went wrong loading your tickets. Please try again later.</p>';
    }
}

function renderTicketCard(ticket) {
    const statusLabel = ticket.status === "issued" ? "Valid" : "Used";

    // eventDate may come back as a Firestore Timestamp (from the event doc)
    // rather than a plain string — format it the same way browse-events.js
    // does, so it displays as readable text instead of "[object Object]".
    const formattedDate = ticket.eventDate?.toDate
        ? ticket.eventDate.toDate().toLocaleString('en-US', {
              month: 'short', day: 'numeric', year: 'numeric',
              hour: 'numeric', minute: '2-digit'
          })
        : (ticket.eventDate || "");

    return `
    <div class="ticket__card">
        <div class="ticket__ticket-header">
            <span class="ticket__tag">Admit One</span>
            <span class="ticket__status">${escapeHtml(statusLabel)}</span>
        </div>
        <div class="ticket__grid">
            <div class="ticket__details">
                <p class="ticket__event_name">OLLC EventPass</p>
                <p class="ticket__info">Ticket Number: <strong>#${escapeHtml(ticket.ticketCode || "")}</strong></p>
                <p class="ticket__info">Event: ${escapeHtml(ticket.eventName || "")}</p>
                <p class="ticket__info">Date: ${escapeHtml(formattedDate)}</p>
                <p class="ticket__info">venue: ${escapeHtml(ticket.venue || "")}</p>
            </div>
            <div class="ticket__qr-block">
                <img src="${escapeHtml(ticket.qrImageUrl || "")}" alt="Ticket QR code">
                <p class="ticket__qr-label">Scan at entry</p>
            </div>
        </div>
    </div>`;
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