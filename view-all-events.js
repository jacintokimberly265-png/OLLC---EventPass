import { protectAdminPage } from "./admin-guard.js";
import { db } from "./firebase-config.js";
import {
    collection,
    query,
    orderBy,
    getDocs,
    deleteDoc,
    doc
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

const eventGrid = document.querySelector('.event-grid');
const tagFilter = document.querySelector('.tag-filter');

let allEvents = [];
let activeStatus = 'all';

protectAdminPage((userData) => {
    loadEvents();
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
            allEvents.push({
                id: docSnap.id,
                name: e.name,
                banner: e.image || '',
                status: e.status || 'draft',
                venue: e.venue || e.location || '',
                capacity: e.capacity ?? 0,
                registered: e.registered ?? 0,
                date: e.eventDate?.toDate
                    ? e.eventDate.toDate().toLocaleDateString('en-US', {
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

function renderTagFilter() {
    if (!tagFilter) return;

    const counts = { all: allEvents.length, live: 0, draft: 0, closed: 0 };
    allEvents.forEach(e => {
        if (counts[e.status] !== undefined) counts[e.status]++;
    });

    tagFilter.innerHTML = `
        <span class="tag-chip${activeStatus === 'all' ? ' active' : ''}" data-status="all">All Events (${counts.all})</span>
        <span class="tag-chip${activeStatus === 'live' ? ' active' : ''}" data-status="live">Live (${counts.live})</span>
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

function renderEvents() {
    if (!eventGrid) return;

    const visible = activeStatus === 'all'
        ? allEvents
        : allEvents.filter(e => e.status === activeStatus);

    if (visible.length === 0) {
        eventGrid.innerHTML = `<p class="empty-state">No events in this category.</p>`;
        return;
    }

    eventGrid.innerHTML = visible.map(e => {
        const pct = e.capacity > 0 ? Math.round((e.registered / e.capacity) * 100) : 0;
        return `
            <div class="event-card" data-id="${escapeHtml(e.id)}">
                <div class="event-card__banner" style="background-image:url('${escapeHtml(e.banner)}')">
                    <span class="event-card__status status-${escapeHtml(e.status)}">${escapeHtml(e.status.charAt(0).toUpperCase() + e.status.slice(1))}</span>
                </div>
                <div class="event-card__body">
                    <div class="event-card__title">${escapeHtml(e.name)}</div>
                    <div class="event-card__meta">
                        <div class="event-card__meta-row"><i class="fa-solid fa-calendar-days"></i> ${escapeHtml(e.date)}</div>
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
            window.location.href = `add-event.html?id=${encodeURIComponent(id)}`;
        });

        card.querySelector('.js-view-event')?.addEventListener('click', () => {
            window.location.href = `event-details.html?id=${encodeURIComponent(id)}`;
        });

        card.querySelector('.js-delete-event')?.addEventListener('click', async () => {
            const event = allEvents.find(e => e.id === id);
            const confirmed = confirm(`Delete "${event?.name || 'this event'}"? This can't be undone.`);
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