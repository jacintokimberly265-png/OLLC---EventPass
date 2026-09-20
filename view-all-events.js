import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
    db,
    collection,
    query,
    orderBy,
    getDocs,
    deleteDoc,
    doc,
    updateDoc
} from "./firebase-config.js";

const eventGrid = document.querySelector('.event-grid');
const tagFilter = document.querySelector('.tag-filter');

let allEvents = [];
let activeStatus = 'all';

protectAdminPage((userData, uid) => {
    initSeasonCapacityWidget();
    loadEvents();
    initTopbarNotifications(uid);
});

async function loadEvents() {
    try {
        // No status filter here on purpose — admins need to see drafts
        // too, unlike browse-events.js which only shows active/upcoming.
        const eventsRef = collection(db, "events");
        const q = query(eventsRef, orderBy("eventDate", "asc"));
        const snapshot = await getDocs(q);

        allEvents = [];
        snapshot.forEach((docSnap) => {
            const e = docSnap.data();
            // Migrate the legacy event status once an admin loads this page.
            // "active" is the old event value; "ongoing" is the canonical
            // lifecycle status used by the current dashboard and homepage.
            if (e.status === 'active') {
                updateDoc(doc(db, 'events', docSnap.id), { status: 'ongoing' })
                    .catch(err => console.error(`Failed to migrate event ${docSnap.id}:`, err));
            }
            const startDate = e.eventDate?.toDate ? e.eventDate.toDate() : null;
            const endDate = e.eventEndDate?.toDate ? e.eventEndDate.toDate() : null;
            const now = new Date();
            const hasEnded = endDate && endDate <= now;
            const hasStarted = startDate && startDate <= now;

            // Close published events automatically after their configured
            // end time. The display status is updated immediately, while
            // this write keeps other admin pages and future loads in sync.
            if (hasEnded && ['upcoming', 'ongoing', 'active'].includes(e.status)) {
                updateDoc(doc(db, 'events', docSnap.id), { status: 'closed' })
                    .catch(err => console.error(`Failed to auto-close event ${docSnap.id}:`, err));
            }
            // Promote published events from "upcoming" to "ongoing" once
            // their start time arrives. Without this, the stored status
            // field stayed "upcoming" forever after the start date passed
            // — computeDisplayStatus() below (and home-events.js on the
            // public homepage) already compute the correct display status
            // live, but anything trusting the raw Firestore field directly
            // (e.g. the Ollie chatbot's event-count queries) kept seeing
            // "upcoming" and undercounted "ongoing". This closes that gap
            // the same way the auto-close write above does.
            else if (hasStarted && !hasEnded && e.status === 'upcoming') {
                updateDoc(doc(db, 'events', docSnap.id), { status: 'ongoing' })
                    .catch(err => console.error(`Failed to promote event ${docSnap.id} to ongoing:`, err));
            }

            allEvents.push({
                id: docSnap.id,
                name: e.name,
                banner: e.image || '',
                status: hasEnded && ['upcoming', 'ongoing', 'active'].includes(e.status)
                    ? 'closed'
                    : (e.status || 'draft'),
                venue: e.venue || e.location || '',
                capacity: e.capacity ?? 0,
                // Keep the card total aligned with the field incremented by
                // ticket purchases and used by the dashboard capacity widget.
                registered: e.registeredCount ?? e.registered ?? 0,
                startDate,
                endDate,
                date: startDate
                    ? startDate.toLocaleDateString('en-US', {
                          month: 'short', day: 'numeric', year: 'numeric'
                      })
                    : e.eventDate
            });
        });

        renderTagFilter();
        renderEvents();
    } catch (err) {
        console.error("Failed to load events:", err);
        if (eventGrid) {
            eventGrid.innerHTML = `<p class="empty-state">Couldn't load events — please refresh.</p>`;
        }
    }
}

// Turns a raw Firestore status ('draft' | 'upcoming' | 'closed') into
// the label actually shown/filtered on this page: 'draft', 'ongoing',
// 'upcoming', or 'closed'.
//
// draft/closed are explicit states and pass through as-is. Published events
// automatically become closed after their configured end time.
// A published event (status === 'upcoming') is split by real time:
//   - now < start        -> 'upcoming' (hasn't started yet)
//   - now >= start        -> 'ongoing'  (has started)
//   - now >= end          -> 'closed'
function computeDisplayStatus(e) {
    if (e.status === 'draft' || e.status === 'closed') return e.status;

    if (!e.startDate) return 'upcoming'; // no date info — safest default
    const now = new Date();
    return now < e.startDate ? 'upcoming' : 'ongoing';
}

function renderTagFilter() {
    if (!tagFilter) return;

    const counts = { all: allEvents.length, ongoing: 0, upcoming: 0, draft: 0, closed: 0 };
    allEvents.forEach(e => {
        const key = computeDisplayStatus(e);
        if (counts[key] !== undefined) counts[key]++;
    });

    tagFilter.innerHTML = `
        <span class="tag-chip${activeStatus === 'all' ? ' active' : ''}" data-status="all">All Events (${counts.all})</span>
        <span class="tag-chip${activeStatus === 'ongoing' ? ' active' : ''}" data-status="ongoing">Ongoing (${counts.ongoing})</span>
        <span class="tag-chip${activeStatus === 'upcoming' ? ' active' : ''}" data-status="upcoming">Upcoming (${counts.upcoming})</span>
        <span class="tag-chip${activeStatus === 'draft' ? ' active' : ''}" data-status="draft">Draft (${counts.draft})</span>
        <span class="tag-chip${activeStatus === 'closed' ? ' active' : ''}" data-status="closed">Closed (${counts.closed})</span>
    `;

    tagFilter.querySelectorAll('.tag-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            activeStatus = chip.dataset.status;
            renderTagFilter();
            renderEvents();
        });
    });
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str ?? '';
    return div.innerHTML;
}

const STATUS_LABELS = {
    draft: 'Draft',
    ongoing: 'Ongoing',
    upcoming: 'Upcoming',
    closed: 'Closed'
};

// Builds the date line shown on each card, e.g. "Aug 11, 2026 · 8:00 AM"
// or "Aug 11, 2026 · 8:00 AM – 5:00 PM" when an end time was set.
// Time is a genuinely optional field on the form (midnight/00:00 is used
// as "no time entered"), so a bare midnight start is treated as
// "no time" and only the date is shown — matches add-new-event.js's own
// hasTime check when it reloads an event for editing.
function formatEventDateTime(e) {
    if (!e.startDate) return e.date || '—';

    const dateStr = e.startDate.toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric'
    });

    const hasStartTime = e.startDate.getHours() !== 0 || e.startDate.getMinutes() !== 0;
    if (!hasStartTime) return dateStr;

    const timeOpts = { hour: 'numeric', minute: '2-digit' };
    const startTimeStr = e.startDate.toLocaleTimeString('en-US', timeOpts);

    if (e.endDate) {
        const endTimeStr = e.endDate.toLocaleTimeString('en-US', timeOpts);
        return `${dateStr} · ${startTimeStr} – ${endTimeStr}`;
    }

    return `${dateStr} · ${startTimeStr}`;
}

// ---- Banner preview modal (used by the "View" eye icon) ----
// Fully inline-styled so it renders correctly regardless of which
// stylesheet the page loads (this page only loads admin-style.css,
// which has no .modal-overlay/.modal-box rules — those only exist
// in style.css, used by the public/user pages).
function openBannerPreview(name, bannerUrl) {
    let overlay = document.getElementById('bannerPreviewModal');

    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'bannerPreviewModal';
        overlay.style.cssText = `
            display:flex; position:fixed; inset:0; z-index:2000;
            align-items:center; justify-content:center;
            background:rgba(0,0,0,0.65);
        `;
        overlay.innerHTML = `
            <div style="background:#fff; border-radius:14px; padding:20px;
                        width:90%; max-width:560px; box-shadow:0 20px 50px rgba(0,0,0,0.4);">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
                    <h3 id="bannerPreviewTitle" style="margin:0; font-size:16px; color:#160f45;"></h3>
                    <button type="button" id="bannerPreviewClose"
                            style="background:none; border:none; font-size:18px; cursor:pointer; color:#6b7189;">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
                <img id="bannerPreviewImg" src="" alt=""
                     style="width:100%; max-height:70vh; object-fit:contain; border-radius:10px; display:block; background:#f0f0f0;">
            </div>
        `;
        document.body.appendChild(overlay);

        overlay.querySelector('#bannerPreviewClose').addEventListener('click', closeBannerPreview);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closeBannerPreview();
        });
    }

    overlay.style.display = 'flex';
    overlay.querySelector('#bannerPreviewTitle').textContent = name || 'Event Banner';
    overlay.querySelector('#bannerPreviewImg').src = bannerUrl || '';
    overlay.querySelector('#bannerPreviewImg').alt = name || 'Event banner';
}

function closeBannerPreview() {
    const overlay = document.getElementById('bannerPreviewModal');
    if (overlay) overlay.style.display = 'none';
}

// ---- Delete confirmation modal (used by the trash icon) ----
// Replaces the native confirm() popup with a styled modal matching
// the banner preview above. Returns a Promise<boolean> so the caller
// can `await` the user's choice the same way confirm() worked.
function confirmDeleteModal(eventName) {
    return new Promise((resolve) => {
        let overlay = document.getElementById('deleteConfirmModal');
        if (overlay) overlay.remove(); // always rebuild so the name/handlers are fresh

        overlay = document.createElement('div');
        overlay.id = 'deleteConfirmModal';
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
                    <i class="fa-solid fa-trash" style="color:#e0345c; font-size:18px;"></i>
                </div>
                <h3 style="margin:0 0 8px; font-size:16px; color:#160f45;">Delete this event?</h3>
                <p style="margin:0 0 22px; font-size:13.5px; color:#6b7189; line-height:1.5;">
                    <strong style="color:#160f45;">${escapeHtml(eventName || 'This event')}</strong> will be permanently removed. This can't be undone.
                </p>
                <div style="display:flex; gap:10px; justify-content:center;">
                    <button type="button" id="deleteCancelBtn"
                            style="flex:1; padding:10px 16px; border-radius:8px; border:1px solid #e7e8f2;
                                   background:#fff; color:#160f45; font-weight:600; font-size:13.5px; cursor:pointer;">
                        Cancel
                    </button>
                    <button type="button" id="deleteConfirmBtn"
                            style="flex:1; padding:10px 16px; border-radius:8px; border:none;
                                   background:#e0345c; color:#fff; font-weight:600; font-size:13.5px; cursor:pointer;">
                        Delete
                    </button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const cleanup = (result) => {
            overlay.remove();
            resolve(result);
        };

        overlay.querySelector('#deleteCancelBtn').addEventListener('click', () => cleanup(false));
        overlay.querySelector('#deleteConfirmBtn').addEventListener('click', () => cleanup(true));
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup(false);
        });
    });
}

function renderEvents() {
    if (!eventGrid) return;

    const visible = activeStatus === 'all'
        ? allEvents
        : allEvents.filter(e => computeDisplayStatus(e) === activeStatus);

    if (visible.length === 0) {
        eventGrid.innerHTML = `<p class="empty-state">No events in this category.</p>`;
        return;
    }

    eventGrid.innerHTML = visible.map(e => {
        const pct = e.capacity > 0 ? Math.round((e.registered / e.capacity) * 100) : 0;
        const displayStatus = computeDisplayStatus(e);
        const statusLabel = STATUS_LABELS[displayStatus] || displayStatus;
        return `
            <div class="event-card" data-id="${escapeHtml(e.id)}">
                <div class="event-card__banner" style="background-image:url('${escapeHtml(e.banner)}')">
                    <span class="event-card__status status-${escapeHtml(displayStatus)}">${escapeHtml(statusLabel)}</span>
                </div>
                <div class="event-card__body">
                    <div class="event-card__title">${escapeHtml(e.name)}</div>
                    <div class="event-card__meta">
                        <div class="event-card__meta-row"><i class="fa-solid fa-calendar-days"></i> ${escapeHtml(formatEventDateTime(e))}</div>
                        <div class="event-card__meta-row"><i class="fa-solid fa-location-dot"></i> ${escapeHtml(e.venue)}</div>
                    </div>
                    <div class="event-card__cap">
                        <div class="event-card__cap-row"><span>${e.registered} / ${e.capacity}</span><span>${pct}%</span></div>
                        <div class="capacity-bar"><div class="capacity-bar__fill" style="width:${pct}%"></div></div>
                    </div>
                    <div class="event-card__footer">
                        <button title="Edit" class="js-edit-event"><i class="fa-solid fa-pen"></i> Edit</button>
                        <button title="View" class="js-view-event"><i class="fa-solid fa-eye"></i> View</button>
                        <button title="Delete" class="danger js-delete-event"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>
            </div>
        `;
    }).join('');

    // Delegate-free per-card wiring — grid is re-rendered on every
    // filter change, so listeners get attached fresh each time.
    eventGrid.querySelectorAll('.event-card').forEach(card => {
        const id = card.dataset.id;

        card.querySelector('.js-edit-event')?.addEventListener('click', () => {
            window.location.href = `add-new-event.html?id=${encodeURIComponent(id)}`;
        });

        // "View" opens a banner image preview modal instead of
        // navigating to event-details.html.
        card.querySelector('.js-view-event')?.addEventListener('click', () => {
            const event = allEvents.find(e => e.id === id);
            if (!event) return;
            openBannerPreview(event.name, event.banner);
        });

        // "Delete" now uses a styled confirmation modal instead of the
        // native browser confirm() popup.
        card.querySelector('.js-delete-event')?.addEventListener('click', async () => {
            const event = allEvents.find(e => e.id === id);
            const confirmed = await confirmDeleteModal(event?.name);
            if (!confirmed) return;

            try {
                await deleteDoc(doc(db, "events", id));
                allEvents = allEvents.filter(e => e.id !== id);
                renderTagFilter();
                renderEvents();
            } catch (err) {
                console.error("Failed to delete event:", err);
                alert("Couldn't delete this event — please try again.");
            }
        });
    });
}