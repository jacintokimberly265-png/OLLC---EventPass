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
    onSnapshot
} from './firebase-config.js';
import { initNotifications } from './notifications.js';

// This file reuses your shared firebase-config.js (same as
// browse-events.js) instead of re-initializing Firebase with placeholder
// config values. SDK version 11.0.2 to match your other pages.

const ticketContainer = document.getElementById('ticketContainer');

// Tracks tickets with a refund request currently in flight on THIS page
// load — i.e. between the moment the user clicks "Confirm" in the modal
// and the moment the /api/refund-ticket response comes back. This is
// purely a client-side loading indicator; it's separate from the
// server-confirmed `refundRequestedAt` field on the ticket doc itself,
// which is what actually prevents duplicate refund requests server-side
// (see refund-ticket.js). Keyed by ticketId.
const refundInFlight = new Set();

let currentUser = null;
let latestTicketDocs = []; // most recent onSnapshot result, re-rendered on demand

// ---- Sidebar profile: paint instantly from a cached copy so the page
// never shows the static "Loading.../Student" placeholder while the
// Firebase auth + user-doc round trip is in flight. Shared cache key
// with the other dashboard pages — see announcements.js / browse-events.js
// / payment-history.js / user-dashboard.js for the same pattern. ----
const SIDEBAR_CACHE_KEY = 'ollc_sidebarProfile';
const sidebarAvatarEl = document.getElementById('sidebarMainAvatar');
const sidebarNameEl = document.getElementById('sidebarMainName');
const sidebarSectionEl = document.getElementById('sidebarMainSection');

// Builds the sidebar's course line, e.g. "BSIT 3-B". Falls back to just
// the course (or "Student") if yearLevel/section aren't set on the
// profile yet — older accounts created before those fields existed, or
// a profile still mid-edit. Kept identical to user-dashboard.js so the
// sidebar never flickers between "BSIT 4-B" and "BSIT" as the user
// navigates between pages that share the same cache key.
function formatCourseSection(data) {
    if (!data || !data.course) return 'Student';
    if (data.yearLevel != null && data.section) {
        return `${data.course} ${data.yearLevel}-${data.section}`;
    }
    return data.course;
}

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
    if (sidebarSectionEl) sidebarSectionEl.textContent = formatCourseSection(data);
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

    currentUser = user;
    const userData = await loadSidebarProfile(user);
    listenToTickets(user);
    initNotifications(user, userData);
});

async function loadSidebarProfile(user) {
    try {
        const userRef = doc(db, "users", user.uid);
        const snap = await getDoc(userRef);
        const data = snap.exists() ? snap.data() : {};

        paintSidebar(data);
        try {
            // Cache the FULL profile shape (including yearLevel/section) —
            // this cache key is shared across every dashboard page, so a
            // partial write here (e.g. missing yearLevel/section) clobbers
            // the richer data another page wrote and makes "4-B" disappear
            // the next time any page paints instantly from cache.
            sessionStorage.setItem(SIDEBAR_CACHE_KEY, JSON.stringify({
                name: data.name || 'User',
                course: data.course || 'Student',
                yearLevel: data.yearLevel ?? null,
                section: data.section || '',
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

// ---------------------------------------------------------------------
// LOAD — live query instead of a one-time getDocs(). A requested refund
// doesn't flip the ticket to 'void' immediately (see refund-ticket.js) —
// that only happens once paymongo-webhook.js gets PayMongo's async
// confirmation. A live listener means this page updates itself the
// moment that happens, instead of showing a stale "Valid" ticket until
// the user manually refreshes.
// ---------------------------------------------------------------------
function listenToTickets(user) {
    const ticketsRef = collectionGroup(db, "tickets");
    const q = query(
        ticketsRef,
        where("uid", "==", user.uid),
        orderBy("createdAt", "desc")
    );

    onSnapshot(
        q,
        (snapshot) => {
            latestTicketDocs = snapshot.docs;
            renderTickets();
        },
        (err) => {
            console.error("Failed to load tickets:", err);
            ticketContainer.innerHTML =
                '<p class="recent-tickets__empty">Something went wrong loading your tickets. Please try again later.</p>';
        }
    );
}

function renderTickets() {
    if (latestTicketDocs.length === 0) {
        ticketContainer.innerHTML =
            '<p class="recent-tickets__empty">You have no tickets yet. <a href="browse-events.html">Browse events</a> to get one.</p>';
        return;
    }

    let html = "";
    latestTicketDocs.forEach((docSnap) => {
        const ticket = docSnap.data();
        // Tickets live at events/{eventId}/tickets/{ticketId} — this
        // collectionGroup query returns docs from any event, so we
        // need to walk back up to the parent event doc's id via the
        // doc reference itself (docSnap.id is just the ticket id).
        const eventId = docSnap.ref.parent.parent.id;
        const ticketId = docSnap.id;
        html += renderTicketCard(ticket, eventId, ticketId);
    });
    ticketContainer.innerHTML = html;
    wireCancelButtons();
}

// Turns a raw ticket status into what's actually shown to the attendee.
// FIXED: this used to be `ticket.status === "issued" ? "Valid" : "Used"`,
// which meant a refunded ('void') ticket was mislabeled as "Used" —
// there was no branch for void at all. Now all three real statuses
// (issued/used/void) get their own label.
function statusLabel(status) {
    if (status === "issued") return "Valid";
    if (status === "used") return "Used";
    if (status === "void") return "Refunded";
    return "Unknown";
}

function statusClass(status) {
    if (status === "issued") return "ticket__status--valid";
    if (status === "used") return "ticket__status--used";
    if (status === "void") return "ticket__status--refunded";
    return "";
}

// A ticket is refund-eligible if: it's still 'issued' (not checked in,
// not already refunded — matches refund-ticket.js's server-side check),
// it actually has a paymentId (free/direct tickets from get-ticket.js
// have nothing to refund), and it doesn't already have a recent
// refundRequestedAt (server-side cooldown — see REFUND_REQUEST_COOLDOWN_MS
// in refund-ticket.js; mirrored here client-side just so the button
// doesn't invite a request the server would reject anyway).
const REFUND_COOLDOWN_MS = 2 * 60 * 1000;

function isRefundPending(ticket) {
    const lastRequestedMs = ticket.refundRequestedAt?.toMillis ? ticket.refundRequestedAt.toMillis() : 0;
    return lastRequestedMs > 0 && (Date.now() - lastRequestedMs) < REFUND_COOLDOWN_MS;
}

function canRequestRefund(ticket) {
    return ticket.status === "issued" && !!ticket.paymentId && !isRefundPending(ticket);
}

function renderTicketCard(ticket, eventId, ticketId) {
    const label = statusLabel(ticket.status);
    const cls = statusClass(ticket.status);

    // eventDate may come back as a Firestore Timestamp (from the event doc)
    // rather than a plain string — format it the same way browse-events.js
    // does, so it displays as readable text instead of "[object Object]".
    const formattedDate = ticket.eventDate?.toDate
        ? ticket.eventDate.toDate().toLocaleString('en-US', {
              month: 'short', day: 'numeric', year: 'numeric',
              hour: 'numeric', minute: '2-digit'
          })
        : (ticket.eventDate || "");

    const detailsUrl = `ticket-details.html?eventId=${encodeURIComponent(eventId)}&ticketId=${encodeURIComponent(ticketId)}`;

    // Cancel/Refund button area — three states:
    //   1. Refund request in flight on THIS page load (refundInFlight set)
    //      -> spinner, disabled
    //   2. Refund already requested and awaiting webhook confirmation
    //      (ticket.refundRequestedAt set, within cooldown) -> "Refund Pending"
    //      pill, disabled
    //   3. Eligible -> live "Cancel / Request Refund" button
    // Anything else (used, void, no paymentId) renders no button at all.
    let actionHtml = '';
    if (refundInFlight.has(ticketId)) {
        actionHtml = `<button class="ticket__refund-btn" disabled><i class="fa-solid fa-spinner fa-spin"></i> Processing…</button>`;
    } else if (isRefundPending(ticket)) {
        actionHtml = `<span class="ticket__refund-pending"><i class="fa-solid fa-clock"></i> Refund Pending</span>`;
    } else if (canRequestRefund(ticket)) {
        actionHtml = `<button class="ticket__refund-btn" data-refund-btn data-event-id="${escapeHtml(eventId)}" data-ticket-code="${escapeHtml(ticket.ticketCode || ticketId)}" data-event-name="${escapeHtml(ticket.eventName || '')}">
            <i class="fa-solid fa-xmark"></i> Cancel / Request Refund
        </button>`;
    }

    // Two representations of the same ticket are rendered side by side:
    // the full desktop card (.ticket__card) and a compact mobile row
    // (.ticket-row-mobile). CSS shows exactly one of them depending on
    // screen width — see the "MOBILE COMPACT TICKET ROWS" block in
    // style.css. Whichever one is display:none is simply excluded from
    // the grid layout, so this never doubles up visually.
    return `
    <div class="ticket__card">
        <div class="ticket__ticket-header">
            <span class="ticket__tag">Admit One</span>
            <span class="ticket__status ${cls}">${escapeHtml(label)}</span>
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
        ${actionHtml ? `<div class="ticket__actions">${actionHtml}</div>` : ''}
    </div>
    <a class="ticket-row-mobile" href="${detailsUrl}">
        <span class="ticket-row-mobile__icon"><i class="fa-solid fa-ticket"></i></span>
        <span class="ticket-row-mobile__text">
            <span class="ticket-row-mobile__title">${escapeHtml(ticket.eventName || "Event")}</span>
            <span class="ticket-row-mobile__subtitle">${escapeHtml(formattedDate)} &middot; ${escapeHtml(label)}</span>
        </span>
        <span class="ticket-row-mobile__action" aria-label="Open full ticket"><i class="fa-solid fa-chevron-right"></i></span>
    </a>`;
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// Only one ticket's QR accordion open at a time (desktop card only —
// the mobile row navigates to its own page instead of expanding inline).
ticketContainer.addEventListener('click', (e) => {
    const summary = e.target.closest('.qr-collapse > summary');
    if (!summary) return;

    const clicked = summary.parentElement;
    const wasOpen = clicked.open;

    e.preventDefault();

    ticketContainer.querySelectorAll('[data-qr-collapse]').forEach((el) => {
        el.open = false;
    });

    clicked.open = !wasOpen;
});

// ---------------------------------------------------------------------
// CANCEL / REFUND
// ---------------------------------------------------------------------
function wireCancelButtons() {
    ticketContainer.querySelectorAll('[data-refund-btn]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const eventId = btn.dataset.eventId;
            const ticketCode = btn.dataset.ticketCode;
            const eventName = btn.dataset.eventName || 'this event';

            const confirmed = await confirmRefundModal(eventName);
            if (!confirmed) return;

            await requestRefund(eventId, ticketCode);
        });
    });
}

async function requestRefund(eventId, ticketCode) {
    // ticketCode doubles as the ticket doc's id (see get-ticket.js /
    // paymongo-webhook.js — the doc ID IS the ticketCode), so it's used
    // here as the refundInFlight key too.
    refundInFlight.add(ticketCode);
    renderTickets();

    try {
        const idToken = await currentUser.getIdToken();

        // Merged into create-payment.js (action: 'refund') instead of a
        // standalone endpoint — Vercel's Hobby plan caps serverless
        // functions at 12, and this project was already at that limit.
        // See the header comment in create-payment.js for the full
        // reasoning (same merge pattern cloudinary.js already uses).
        const res = await fetch('/api/create-payment', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ action: 'refund', eventId, ticketCode }),
        });

        const result = await res.json();

        if (!res.ok || result.status !== 'success') {
            alert(result.message || "Couldn't process the refund. Please try again.");
        }
        // On success, no need to manually flip local state to "pending" —
        // refund-ticket.js already set refundRequestedAt server-side, and
        // the live onSnapshot listener will pick that up and re-render
        // with the "Refund Pending" pill on its own, typically within a
        // moment.
    } catch (err) {
        console.error('Failed to request refund:', err);
        alert("Couldn't process the refund. Please check your connection and try again.");
    } finally {
        refundInFlight.delete(ticketCode);
        renderTickets();
    }
}

// Styled confirmation modal, same inline-styled pattern used elsewhere
// in this codebase (e.g. view-all-events.js's confirmDeleteModal) so it
// renders correctly regardless of which stylesheet a given page loads.
function confirmRefundModal(eventName) {
    return new Promise((resolve) => {
        let overlay = document.getElementById('refundConfirmModal');
        if (overlay) overlay.remove();

        overlay = document.createElement('div');
        overlay.id = 'refundConfirmModal';
        overlay.style.cssText = `
            display:flex; position:fixed; inset:0; z-index:2100;
            align-items:center; justify-content:center;
            background:rgba(0,0,0,0.65);
        `;
        overlay.innerHTML = `
            <div style="background:#fff; border-radius:14px; padding:24px;
                        width:90%; max-width:400px; box-shadow:0 20px 50px rgba(0,0,0,0.4); text-align:center;">
                <div style="width:48px; height:48px; border-radius:50%; margin:0 auto 14px;
                            background:#fdeef2; display:flex; align-items:center; justify-content:center;">
                    <i class="fa-solid fa-rotate-left" style="color:#e0345c; font-size:18px;"></i>
                </div>
                <h3 style="margin:0 0 8px; font-size:16px; color:#160f45;">Cancel this registration?</h3>
                <p style="margin:0 0 22px; font-size:13.5px; color:#6b7189; line-height:1.5;">
                    Your ticket for <strong style="color:#160f45;">${escapeHtml(eventName)}</strong> will be cancelled
                    and a refund will be requested. This can take a few minutes to process and can't be undone.
                </p>
                <div style="display:flex; gap:10px; justify-content:center;">
                    <button type="button" id="refundCancelBtn"
                            style="flex:1; padding:10px 16px; border-radius:8px; border:1px solid #e7e8f2;
                                   background:#fff; color:#160f45; font-weight:600; font-size:13.5px; cursor:pointer;">
                        Keep Ticket
                    </button>
                    <button type="button" id="refundConfirmBtn"
                            style="flex:1; padding:10px 16px; border-radius:8px; border:none;
                                   background:#e0345c; color:#fff; font-weight:600; font-size:13.5px; cursor:pointer;">
                        Cancel &amp; Refund
                    </button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const cleanup = (result) => {
            overlay.remove();
            resolve(result);
        };

        overlay.querySelector('#refundCancelBtn').addEventListener('click', () => cleanup(false));
        overlay.querySelector('#refundConfirmBtn').addEventListener('click', () => cleanup(true));
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup(false);
        });
    });
}