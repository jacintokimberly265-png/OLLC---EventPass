import {
    auth,
    db,
    onAuthStateChanged,
    doc,
    getDoc,
    collectionGroup,
    query,
    where,
    orderBy,
    getDocs
} from './firebase-config.js';
import { initNotifications } from './notifications.js';

// This file reuses your shared firebase-config.js (same as
// browse-events.js) instead of re-initializing Firebase with placeholder
// config values. SDK version 11.0.2 to match your other pages.

const ticketContainer = document.getElementById('ticketContainer');

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        // Not logged in — send back to login
        window.location.href = "login.html";
        return;
    }

    const userData = await loadSidebarProfile(user);
    loadTickets(user);
    initNotifications(user, userData);
});

async function loadSidebarProfile(user) {
    try {
        const userRef = doc(db, "users", user.uid);
        const snap = await getDoc(userRef);
        const data = snap.exists() ? snap.data() : {};

        const avatarEl = document.getElementById('sidebarMainAvatar');
        const nameEl = document.getElementById('sidebarMainName');
        const sectionEl = document.getElementById('sidebarMainSection');

        if (avatarEl) {
            if (data.avatar) {
                avatarEl.style.backgroundImage = `url('${data.avatar}')`;
                avatarEl.style.backgroundSize = 'cover';
                avatarEl.style.backgroundPosition = 'center';
                avatarEl.textContent = '';
            } else {
                avatarEl.textContent = (data.name || 'U').charAt(0).toUpperCase();
            }
        }
        if (nameEl) nameEl.textContent = data.name || 'User';
        if (sectionEl) sectionEl.textContent = data.course || 'Student';

        return data;
    } catch (err) {
        console.error("Failed to load sidebar profile:", err);
        return {};
    }
}

async function loadTickets(user) {
    try {
        const ticketsRef = collectionGroup(db, "tickets");
        const q = query(
            ticketsRef,
            where("uid", "==", user.uid),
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
                <img src="${escapeHtml(ticket.qrImageUrl || "")}" alt="Ticket QR code" width="500" height="500" loading="lazy" style="aspect-ratio: 1 / 1;">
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