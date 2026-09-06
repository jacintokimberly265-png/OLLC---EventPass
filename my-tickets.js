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

// ---- Sidebar profile: paint instantly from a cached copy so the page
// never shows the static "Loading.../Student" placeholder while the
// Firebase auth + user-doc round trip is in flight. Shared cache key
// with the other dashboard pages — see announcements.js / browse-events.js
// / payment-history.js / user-dashboard.js for the same pattern. ----
const SIDEBAR_CACHE_KEY = 'ollc_sidebarProfile';
const sidebarAvatarEl = document.getElementById('sidebarMainAvatar');
const sidebarNameEl = document.getElementById('sidebarMainName');
const sidebarSectionEl = document.getElementById('sidebarMainSection');

function paintSidebar(data) {
    if (!data) return;
    if (sidebarAvatarEl) {
        if (data.avatar) {
            sidebarAvatarEl.style.backgroundImage = `url('${data.avatar}')`;
            sidebarAvatarEl.style.backgroundSize = 'cover';
            sidebarAvatarEl.style.backgroundPosition = 'center';
            sidebarAvatarEl.textContent = '';
        } else {
            sidebarAvatarEl.style.backgroundImage = '';
            sidebarAvatarEl.textContent = (data.name || 'U').charAt(0).toUpperCase();
        }
    }
    if (sidebarNameEl) sidebarNameEl.textContent = data.name || 'User';
    if (sidebarSectionEl) sidebarSectionEl.textContent = data.course || 'Student';
}

try {
    const cachedProfile = JSON.parse(sessionStorage.getItem(SIDEBAR_CACHE_KEY) || 'null');
    paintSidebar(cachedProfile);
} catch (_) {
    /* corrupted cache — ignore, blank placeholder stays until real data loads */
}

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

        paintSidebar(data);
        try {
            sessionStorage.setItem(SIDEBAR_CACHE_KEY, JSON.stringify({
                name: data.name || 'User',
                course: data.course || 'Student',
                avatar: data.avatar || ''
            }));
        } catch (_) {
            /* sessionStorage unavailable (e.g. private mode) — safe to skip caching */
        }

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
            <details class="qr-collapse" data-qr-collapse>
                <summary>
                    Show QR code
                    <i class="fa-solid fa-chevron-down chevron"></i>
                </summary>
                <div class="qr-collapse__body">
                    <img class="ticket__qr-img" src="${escapeHtml(ticket.qrImageUrl || "")}" alt="Ticket QR code" loading="lazy" decoding="async">
                    <p class="ticket__qr-label">Scan at entry</p>
                </div>
            </details>
        </div>
    </div>`;
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// Only one ticket's QR accordion open at a time. Intercepting the click on
// <summary> directly (rather than relying on the native 'toggle' event) is
// what guarantees this: it lets us close every other accordion and set the
// exact desired state ourselves in one synchronous step, before the browser
// applies its own default open/close behavior for the clicked one.
ticketContainer.addEventListener('click', (e) => {
    const summary = e.target.closest('.qr-collapse > summary');
    if (!summary) return;

    const clicked = summary.parentElement; // the <details data-qr-collapse>
    const wasOpen = clicked.open;

    e.preventDefault(); // stop the native toggle so we can control it manually

    ticketContainer.querySelectorAll('[data-qr-collapse]').forEach((el) => {
        el.open = false;
    });

    // Re-open only if it was previously closed (so clicking an open one closes it)
    clicked.open = !wasOpen;
});