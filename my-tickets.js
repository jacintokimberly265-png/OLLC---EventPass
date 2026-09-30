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
            // Tickets live at events/{eventId}/tickets/{ticketId} — this
            // collectionGroup query returns docs from any event, so we
            // need to walk back up to the parent event doc's id via the
            // doc reference itself (docSnap.id is just the ticket id).
            const eventId = docSnap.ref.parent.parent.id;
            const ticketId = docSnap.id;
            html += renderTicketCard(ticket, eventId, ticketId);
        });
        ticketContainer.innerHTML = html;
    } catch (err) {
        console.error("Failed to load tickets:", err);
        ticketContainer.innerHTML =
            '<p class="recent-tickets__empty">Something went wrong loading your tickets. Please try again later.</p>';
    }
}

// Statuses written by the backend: 'issued' (paid/free ticket created),
// 'used' (scan-ticket.js on first entry), 'void' (refund confirmed by
// refund-ticket.js / paymongo-webhook.js). Anything else gets a neutral
// label instead of being mislabeled as "Used".
const STATUS_DISPLAY = {
    issued: { label: 'Valid',    caption: 'Scan at entry' },
    used:   { label: 'Used',     caption: 'Scan at entry' },
    void:   { label: 'Refunded', caption: 'Not valid for entry' },
};
const FALLBACK_DISPLAY = { label: 'Ticket', caption: 'Scan at entry' };

function renderTicketCard(ticket, eventId, ticketId) {
    const display = STATUS_DISPLAY[ticket.status] || FALLBACK_DISPLAY;
    const statusLabel = display.label;
    const statusKey = STATUS_DISPLAY[ticket.status] ? ticket.status : 'unknown';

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

    // Same eligibility rule refund-ticket.js enforces server-side: only an
    // 'issued' ticket that was actually paid for via PayMongo (has a
    // paymentId) can be refunded. Mirroring it here just hides/disables
    // the button when the request would fail anyway — the server check
    // in refund-ticket.js is still the real gatekeeper, this is only UI.
    const canRefund = ticket.status === 'issued' && !!ticket.paymentId;
    const alreadyRequested = !!ticket.refundRequestedAt;

    const refundButtonHtml = canRefund
        ? `<button type="button"
                   class="ticket__refund-btn"
                   data-event-id="${escapeHtml(eventId)}"
                   data-ticket-id="${escapeHtml(ticketId)}"
                   ${alreadyRequested ? 'disabled' : ''}>
             ${alreadyRequested ? 'Refund requested…' : 'Cancel / Request Refund'}
           </button>`
        : '';

    // Two representations of the same ticket are rendered side by side:
    // the full desktop card (.ticket__card) and a compact mobile card
    // (.ticket-mobile). CSS shows exactly one of them depending on
    // screen width — see the "MOBILE COMPACT TICKET ROWS" block in
    // style.css. Whichever one is display:none is simply excluded from
    // the grid layout, so this never doubles up visually.
    //
    // On mobile, the tappable row (an <a>) and the refund button are
    // both children of .ticket-mobile__card, which carries the blue
    // ticket styling. The button is a SIBLING of the <a>, not a child:
    // a <button> nested inside an <a> is invalid HTML and makes taps
    // unreliable (the link can fire instead of the button).
    return `
    <div class="ticket__card" data-status="${escapeHtml(statusKey)}">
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
                ${refundButtonHtml}
            </div>
            <details class="qr-collapse" data-qr-collapse>
                <summary>
                    Show QR code
                    <i class="fa-solid fa-chevron-down chevron"></i>
                </summary>
                <div class="qr-collapse__body">
                    <img class="ticket__qr-img" src="${escapeHtml(ticket.qrImageUrl || "")}" alt="Ticket QR code" loading="lazy" decoding="async">
                    <p class="ticket__qr-label">${escapeHtml(display.caption)}</p>
                </div>
            </details>
        </div>
    </div>
    <div class="ticket-mobile">
        <div class="ticket-mobile__card" data-status="${escapeHtml(statusKey)}">
            <a class="ticket-row-mobile" href="${detailsUrl}">
                <span class="ticket-row-mobile__icon"><i class="fa-solid fa-ticket"></i></span>
                <span class="ticket-row-mobile__text">
                    <span class="ticket-row-mobile__title">${escapeHtml(ticket.eventName || "Event")}</span>
                    <span class="ticket-row-mobile__subtitle">${escapeHtml(formattedDate)} &middot; ${escapeHtml(statusLabel)}</span>
                </span>
                <span class="ticket-row-mobile__action" aria-label="Open full ticket"><i class="fa-solid fa-chevron-right"></i></span>
            </a>
            ${refundButtonHtml}
        </div>
    </div>`;
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// Custom confirm modal — replaces the native window.confirm() popup with
// one styled to match the site (see .confirm-modal rules in style.css).
// Returns a Promise<boolean> that resolves true if the user clicked OK,
// false for Cancel, click-outside, or Escape.
function showConfirmModal(message) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'confirm-modal__overlay';

        overlay.innerHTML = `
            <div class="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirmModalMsg">
                <p class="confirm-modal__message" id="confirmModalMsg">${escapeHtml(message)}</p>
                <div class="confirm-modal__actions">
                    <button type="button" class="confirm-modal__btn confirm-modal__btn--cancel">Cancel</button>
                    <button type="button" class="confirm-modal__btn confirm-modal__btn--ok">OK</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const cleanup = (result) => {
            overlay.remove();
            document.removeEventListener('keydown', onKeydown);
            resolve(result);
        };

        const onKeydown = (e) => {
            if (e.key === 'Escape') cleanup(false);
        };
        document.addEventListener('keydown', onKeydown);

        overlay.querySelector('.confirm-modal__btn--ok').addEventListener('click', () => cleanup(true));
        overlay.querySelector('.confirm-modal__btn--cancel').addEventListener('click', () => cleanup(false));
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup(false);
        });

        overlay.querySelector('.confirm-modal__btn--ok').focus();
    });
}

// Custom alert modal — replaces the native window.alert() popup with
// one styled to match the site (reuses the .confirm-modal styles, just
// with a single OK button). Returns a Promise<void> that resolves once
// the user dismisses it.
function showAlertModal(message) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'confirm-modal__overlay';

        overlay.innerHTML = `
            <div class="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="alertModalMsg">
                <p class="confirm-modal__message" id="alertModalMsg">${escapeHtml(message)}</p>
                <div class="confirm-modal__actions">
                    <button type="button" class="confirm-modal__btn confirm-modal__btn--ok">OK</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const cleanup = () => {
            overlay.remove();
            document.removeEventListener('keydown', onKeydown);
            resolve();
        };

        const onKeydown = (e) => {
            if (e.key === 'Escape' || e.key === 'Enter') cleanup();
        };
        document.addEventListener('keydown', onKeydown);

        overlay.querySelector('.confirm-modal__btn--ok').addEventListener('click', cleanup);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup();
        });

        overlay.querySelector('.confirm-modal__btn--ok').focus();
    });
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

// Handles the "Cancel / Request Refund" button. Delegated on the
// container (same pattern as the QR toggle above) so it works for every
// card re-rendered by loadTickets(), including ones added after this
// listener was attached.
ticketContainer.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ticket__refund-btn');
    if (!btn || btn.disabled) return;

    const eventId = btn.dataset.eventId;
    const ticketId = btn.dataset.ticketId;

    const confirmed = await showConfirmModal(
        'Request a refund for this ticket? This cannot be undone once processed.'
    );
    if (!confirmed) return;

    btn.disabled = true;
    const originalText = btn.textContent;
    btn.textContent = 'Requesting…';

    try {
        const user = auth.currentUser;
        if (!user) {
            window.location.href = 'login.html';
            return;
        }
        const idToken = await user.getIdToken();

        const res = await fetch('/api/refund-ticket', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${idToken}`,
            },
            body: JSON.stringify({ eventId, ticketCode: ticketId }),
        });

        const data = await res.json();

        if (!res.ok) {
            await showAlertModal(data.message || 'Could not request a refund. Please try again.');
            btn.disabled = false;
            btn.textContent = originalText;
            return;
        }

        // Success — the actual status flip to 'void' happens later via
        // paymongo-webhook.js once PayMongo confirms the refund, so this
        // just reflects "requested" state rather than pretending the
        // refund is already final. loadTickets() isn't re-run here, so
        // the label stays until the user reloads or Firestore data is
        // re-fetched elsewhere.
        btn.textContent = 'Refund requested…';
        await showAlertModal(data.message);
    } catch (err) {
        console.error('Refund request failed:', err);
        await showAlertModal('Something went wrong requesting the refund. Please try again.');
        btn.disabled = false;
        btn.textContent = originalText;
    }
});