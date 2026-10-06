import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
    auth,
    db,
    collection,
    query,
    orderBy,
    getDocs,
    addDoc,
    updateDoc,
    deleteDoc,
    doc,
    serverTimestamp
} from "./firebase-config.js";
import { showConfirmModal, showAlertModal } from "./admin-confirm-modal.js";

const searchInput = document.getElementById('venueSearch');
const tagFilter = document.querySelector('.tag-filter');
const venueGrid = document.querySelector('.venue-grid');
const statGrid = document.querySelector('.stat-grid');

let allVenues = [];
let activeStatus = 'all';
let searchTerm = '';

// Rotating banner palette (icon + gradient), auto-assigned by index so
// admins don't have to pick colors when adding a venue. Matches the
// original hardcoded design's look.
const PALETTE = [
    { icon: 'fa-dumbbell', from: '#ec3f7d', to: '#7a1f4b' },
    { icon: 'fa-lightbulb', from: '#4a6cf7', to: '#1c2a6e' },
    { icon: 'fa-tree', from: '#2fbf87', to: '#0f5c3f' },
    { icon: 'fa-door-open', from: '#e0a72e', to: '#7a5307' },
    { icon: 'fa-place-of-worship', from: '#8b5cf6', to: '#3a1f7a' },
    { icon: 'fa-building-columns', from: '#e05a5a', to: '#7a1f1f' },
];

protectAdminPage((userData, uid) => {
    initSeasonCapacityWidget();
    loadVenues();
    initTopbarNotifications(uid);
});

async function loadVenues() {
    try {
        const venuesRef = collection(db, "venues");
        const q = query(venuesRef, orderBy("name", "asc"));
        const snapshot = await getDocs(q);

        // "eventsHosted" on the venue doc is only ever initialized to 0
        // (see openVenueModal's Add Venue branch below) and nothing
        // increments it when events are created, edited, or deleted.
        // Compute it live from the events collection instead of trusting
        // the stored field, so it always reflects reality. Same pass also
        // tells us which venues currently have a live upcoming booking.
        const { counts: eventCounts, occupiedVenues, bookedCounts } = await getVenueEventData();

        allVenues = [];
        let i = 0;
        snapshot.forEach((docSnap) => {
            const v = docSnap.data();
            const name = v.name || 'Untitled Venue';
            const storedStatus = v.status || 'available';
            // Derive "occupied" from real event data rather than the
            // manually-set field, so the badge can't drift out of sync
            // with what's actually scheduled. "Maintenance" stays a
            // manual-only override (events data can't tell us that); it
            // wins over a matching upcoming event, since taking a venue
            // offline should be respected even if something was already
            // booked there.
            const status = storedStatus === 'maintenance'
                ? 'maintenance'
                : (occupiedVenues.has(name) ? 'occupied' : 'available');
            allVenues.push({
                id: docSnap.id,
                name,
                address: v.address || '',
                capacity: v.capacity ?? 0,
                status,
                eventsHosted: eventCounts.get(name) || 0,
                upcomingBookings: bookedCounts.get(name) || 0,
                image: v.image || null,
                createdAt: v.createdAt?.toDate ? v.createdAt.toDate() : null,
                palette: PALETTE[i % PALETTE.length]
            });
            i++;
        });

        renderStats();
        renderVenues();
    } catch (err) {
        console.error("Failed to load venues:", err);
        if (venueGrid) {
            venueGrid.innerHTML = `<div class="venue-empty">Couldn't load venues — please refresh.</div>`;
        }
    }
}

// Builds two things from the "events" collection in one pass:
//  - counts: Map of venue name -> total event count (historical, all-time)
//  - occupiedVenues: Set of venue names in use RIGHT NOW (an event that has
//    started and not yet ended).
//  - bookedCounts: Map of venue name -> number of future events not yet started.
// Events store venue as a plain name string — whatever was selected in
// add-new-event.js's Venue dropdown at save time — not a venueId, so
// matching here is by exact name. Note: renaming a venue on this page
// will orphan any existing events still pointing at the old name (they
// stop counting toward this venue, and stop keeping it "booked", until
// re-saved).
async function getVenueEventData() {
    const counts = new Map();
    const occupiedVenues = new Set();
    const bookedCounts = new Map();
    const now = new Date();
    // Diagnostics: helps spot why a venue with known events isn't
    // showing as "Occupied" — check the browser console. Common causes
    // are a draft/closed status, a date field that isn't a Firestore
    // Timestamp, or a venue name that doesn't match the venue doc's name
    // exactly (case, spacing, punctuation).
    const skippedForStatus = new Set();
    const skippedForDate = new Set();

    try {
        const eventsRef = collection(db, "events");
        const snapshot = await getDocs(eventsRef);
        snapshot.forEach((docSnap) => {
            const ev = docSnap.data();
            if (!ev.venue) return;
            counts.set(ev.venue, (counts.get(ev.venue) || 0) + 1);

            // Upcoming and ongoing events hold a venue as booked. Keep
            // active as a legacy alias for ongoing.
            if (!['upcoming', 'ongoing', 'active'].includes(ev.status)) {
                // 'draft' and 'closed' are expected, valid statuses that never
                // hold a venue. Only warn about statuses we don't recognize.
                if (!['draft', 'closed'].includes(ev.status)) {
                    skippedForStatus.add(`${ev.venue} (status: "${ev.status}")`);
                }
                return;
            }

            // Published events (upcoming/ongoing/active). The stored status
            // can lag behind reality (it's only auto-closed when an admin
            // opens View All Events), so decide from the real dates:
            //   - not started yet (start > now)  -> a future booking
            //   - started and not ended          -> venue is in use NOW
            //   - ended                          -> ignored
            // If no end time is set, fall back to the start time.
            const startTs = ev.eventDate?.toDate ? ev.eventDate.toDate() : null;
            const endTs = ev.eventEndDate?.toDate ? ev.eventEndDate.toDate() : startTs;
            if (!endTs) {
                // No usable date: trust a stored ongoing/active status, but
                // flag upcoming events since we can't tell if they've passed.
                if (ev.status === 'upcoming') {
                    skippedForDate.add(`${ev.venue} (eventEndDate/eventDate missing or not a Timestamp)`);
                } else {
                    occupiedVenues.add(ev.venue);
                }
                return;
            }
            if (endTs <= now) return; // already ended
            if (startTs && startTs > now) {
                bookedCounts.set(ev.venue, (bookedCounts.get(ev.venue) || 0) + 1);
            } else {
                occupiedVenues.add(ev.venue);
            }
        });

        if (skippedForStatus.size) {
            console.warn('[venues] Events skipped for "Occupied" because their status is not active:', [...skippedForStatus]);
        }
        if (skippedForDate.size) {
            console.warn('[venues] Events skipped for "Occupied" because of a missing/invalid date field:', [...skippedForDate]);
        }
    } catch (err) {
        console.error("Failed to load event data for venues:", err);
        // Fall back to empty data rather than blocking the venues page.
    }
    return { counts, occupiedVenues, bookedCounts };
}

function renderStats() {
    if (!statGrid) return;

    const total = allVenues.length;
    const available = allVenues.filter(v => v.status === 'available').length;
    const occupied = allVenues.filter(v => v.status === 'occupied').length;
    const totalCapacity = allVenues.reduce((sum, v) => sum + (Number(v.capacity) || 0), 0);

    const cards = statGrid.querySelectorAll('.stat-card .num');
    if (cards[0]) cards[0].textContent = total;
    if (cards[1]) cards[1].textContent = available;
    if (cards[2]) cards[2].textContent = occupied;
    if (cards[3]) cards[3].textContent = totalCapacity.toLocaleString('en-US');

    // "+N this month" trend on the Total Venues card: venues whose
    // createdAt falls in the current calendar month. Older docs without
    // a createdAt Timestamp simply aren't counted.
    const now = new Date();
    const addedThisMonth = allVenues.filter(v =>
        v.createdAt &&
        v.createdAt.getFullYear() === now.getFullYear() &&
        v.createdAt.getMonth() === now.getMonth()
    ).length;
    const trendEl = statGrid.querySelector('.stat-card .stat-card__trend');
    if (trendEl) {
        trendEl.textContent = addedThisMonth > 0 ? `+${addedThisMonth} this month` : 'No new venues this month';
    }
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str ?? '';
    return div.innerHTML;
}

function statusLabel(status) {
    return status.charAt(0).toUpperCase() + status.slice(1);
}

function renderVenues() {
    if (!venueGrid) return;

    const visible = allVenues.filter(v => {
        const matchesSearch = v.name.toLowerCase().includes(searchTerm);
        const matchesStatus = activeStatus === 'all' || v.status === activeStatus;
        return matchesSearch && matchesStatus;
    });

    if (visible.length === 0) {
        venueGrid.innerHTML = `<div class="venue-empty">No venues match your search or filter.</div>`;
        return;
    }

    // Build each card independently — if one venue's data is malformed
    // (missing palette entry, bad field, etc.), it's skipped and logged
    // instead of a single throw blanking the entire grid with a stale
    // "no venues match" message.
    const cardsHtml = [];
    visible.forEach(v => {
        try {
            const bannerStyle = v.image
                ? `background:#eee url('${v.image}') center/cover no-repeat;`
                : `background:linear-gradient(135deg,${v.palette.from},${v.palette.to});`;
            cardsHtml.push(`
        <div class="venue-card" data-id="${escapeHtml(v.id)}" data-name="${escapeHtml(v.name)}" data-status="${escapeHtml(v.status)}">
            <div class="venue-banner" style="${bannerStyle}">
                ${v.image ? '' : `<span class="ico"><i class="fa-solid ${v.palette.icon}"></i></span>`}
                <span class="venue-status ${escapeHtml(v.status)}"><span class="dot"></span>${statusLabel(v.status)}</span>
            </div>
            <div class="venue-body">
                <div class="venue-name">${escapeHtml(v.name)}</div>
                <div class="venue-address">
                    <span class="ico"><i class="fa-solid fa-location-dot"></i></span>
                    ${escapeHtml(v.address)}
                </div>
                <div class="venue-meta">
                    <div class="meta-item">
                        <span class="meta-label">CAPACITY</span>
                        <span class="meta-value">${v.capacity ? Number(v.capacity).toLocaleString('en-US') : '—'}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-label">EVENTS HOSTED</span>
                        <span class="meta-value">${v.eventsHosted}</span>
                    </div>
                    ${v.upcomingBookings ? `<div class="meta-item">
                        <span class="meta-label">BOOKED</span>
                        <span class="meta-value">${v.upcomingBookings} upcoming</span>
                    </div>` : ''}
                </div>
                <div class="venue-actions">
                    <button class="btn" data-action="edit"><i class="fa-solid fa-pen"></i> Edit</button>
                    <button class="btn" data-action="view"><i class="fa-solid fa-eye"></i> View</button>
                    <button class="btn" data-action="delete" title="Delete venue"><i class="fa-solid fa-trash"></i> Delete</button>
                </div>
            </div>
        </div>
    `);
        } catch (err) {
            console.error('Failed to render venue card:', v, err);
        }
    });

    if (cardsHtml.length === 0) {
        venueGrid.innerHTML = `<div class="venue-empty">Couldn't display these venues — check the console for details.</div>`;
        return;
    }

    venueGrid.innerHTML = cardsHtml.join('');

    venueGrid.querySelectorAll('.venue-card').forEach(card => {
        const id = card.dataset.id;

        card.querySelector('[data-action="edit"]')?.addEventListener('click', () => {
            const venue = allVenues.find(v => v.id === id);
            if (venue) openVenueModal(venue);
        });

        card.querySelector('[data-action="view"]')?.addEventListener('click', () => {
            const venue = allVenues.find(v => v.id === id);
            if (venue) openVenueViewModal(venue);
        });

        card.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
            const venue = allVenues.find(v => v.id === id);
            if (venue) await deleteVenue(venue);
        });
    });
}

// Deleting a venue is blocked while ANY event still uses it. Events store the
// venue by name, so removing a venue that has events would leave them pointing
// at a venue that no longer exists (and break its Events Hosted / Occupied
// tracking). To retire a venue that has history, set it to Maintenance instead.
async function deleteVenue(venue) {
    if (venue.eventsHosted > 0) {
        const n = venue.eventsHosted;
        await showAlertModal(
            `"${venue.name}" is used by ${n} event${n === 1 ? '' : 's'}, so it can't be deleted. ` +
            `To stop using this venue, edit it and set its status to Maintenance.`
        );
        return;
    }

    const confirmed = await showConfirmModal(
        `Delete "${venue.name}"? This can't be undone.`,
        { confirmLabel: 'Delete' }
    );
    if (!confirmed) return;

    try {
        await deleteDoc(doc(db, 'venues', venue.id));
        await loadVenues();
    } catch (err) {
        console.error('Failed to delete venue:', err);
        await showAlertModal("Couldn't delete this venue — please try again.");
    }
}

// Reads a File into a base64 data URI, e.g. "data:image/png;base64,..."
function fileToDataUri(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read the selected file'));
        reader.readAsDataURL(file);
    });
}

// Uploads a venue photo (if a new file was picked) via api/upload-image.js,
// same endpoint add-new-event.js uses for event banners — it uploads to
// Cloudinary server-side so the API secret never touches the browser.
// If no new file was picked, keep whatever image URL was already on the
// doc (relevant when editing).
async function uploadVenueImageIfPresent(fileInput, existingImageUrl) {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return existingImageUrl;

    const dataUri = await fileToDataUri(file);
    const idToken = await auth.currentUser.getIdToken();

    const res = await fetch('/api/upload-image', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ image: dataUri, filename: file.name }),
    });

    const result = await res.json();

    if (!res.ok || result.status !== 'success') {
        throw new Error(result.message || 'Image upload failed');
    }

    return result.url; // Cloudinary secure_url
}

// ---- Add / Edit modal ----
function openVenueModal(existingVenue) {
    let overlay = document.getElementById('venueFormModal');
    if (overlay) overlay.remove();

    const isEdit = !!existingVenue;

    overlay = document.createElement('div');
    overlay.id = 'venueFormModal';
    overlay.style.cssText = `
        display:flex; position:fixed; inset:0; z-index:2100;
        align-items:center; justify-content:center;
        background:rgba(0,0,0,0.65);
    `;
    overlay.innerHTML = `
        <div style="background:#fff; border-radius:14px; padding:24px;
                    width:90%; max-width:420px; box-shadow:0 20px 50px rgba(0,0,0,0.4);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">
                <h3 style="margin:0; font-size:16px; color:#160f45;">${isEdit ? 'Edit Venue' : 'Add Venue'}</h3>
                <button type="button" id="venueFormClose" style="background:none; border:none; font-size:18px; cursor:pointer; color:#6b7189;">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
            <form id="venueForm" style="display:flex; flex-direction:column; gap:12px;">
                <label style="font-size:12.5px; font-weight:600; color:#160f45;">
                    Venue Name
                    <input type="text" id="venueNameInput" required value="${escapeHtml(existingVenue?.name || '')}"
                           style="width:100%; margin-top:4px; padding:9px 12px; border:1px solid #e7e8f2; border-radius:8px; font-size:13.5px; box-sizing:border-box;">
                </label>
                <label style="font-size:12.5px; font-weight:600; color:#160f45;">
                    Venue Photo <span style="font-weight:400; color:#9aa0b4;">(optional)</span>
                    <div id="venueImagePreview" style="margin-top:6px; width:100%; height:120px; border-radius:8px;
                                background-size:cover; background-position:center; background-color:#f4f4fa;
                                border:1px solid #e7e8f2; ${existingVenue?.image ? `background-image:url('${existingVenue.image}');` : 'display:none;'}"></div>
                    <input type="file" id="venueImageInput" accept="image/png, image/jpeg"
                           style="margin-top:6px; width:100%; font-size:12.5px;">
                </label>
                <label style="font-size:12.5px; font-weight:600; color:#160f45;">
                    Address
                    <input type="text" id="venueAddressInput" required value="${escapeHtml(existingVenue?.address || '')}"
                           style="width:100%; margin-top:4px; padding:9px 12px; border:1px solid #e7e8f2; border-radius:8px; font-size:13.5px; box-sizing:border-box;">
                </label>
                <label style="font-size:12.5px; font-weight:600; color:#160f45;">
                    Capacity
                    <input type="number" id="venueCapacityInput" min="1" required value="${existingVenue?.capacity ?? ''}"
                           style="width:100%; margin-top:4px; padding:9px 12px; border:1px solid #e7e8f2; border-radius:8px; font-size:13.5px; box-sizing:border-box;">
                </label>
                <label style="font-size:12.5px; font-weight:600; color:#160f45;">
                    Status
                    <select id="venueStatusInput"
                            style="width:100%; margin-top:4px; padding:9px 12px; border:1px solid #e7e8f2; border-radius:8px; font-size:13.5px; box-sizing:border-box;">
                        <option value="available" ${existingVenue?.status === 'available' ? 'selected' : ''}>Available</option>
                        <option value="occupied" ${existingVenue?.status === 'occupied' ? 'selected' : ''}>Occupied</option>
                        <option value="maintenance" ${existingVenue?.status === 'maintenance' ? 'selected' : ''}>Maintenance</option>
                    </select>
                </label>
                <div style="display:flex; gap:10px; margin-top:8px;">
                    <button type="button" id="venueFormCancel"
                            style="flex:1; padding:10px 16px; border-radius:8px; border:1px solid #e7e8f2; background:#fff; color:#160f45; font-weight:600; font-size:13.5px; cursor:pointer;">
                        Cancel
                    </button>
                    <button type="submit"
                            style="flex:1; padding:10px 16px; border-radius:8px; border:none; background:#3b6ee0; color:#fff; font-weight:600; font-size:13.5px; cursor:pointer;">
                        ${isEdit ? 'Save Changes' : 'Add Venue'}
                    </button>
                </div>
            </form>
        </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#venueFormClose').addEventListener('click', close);
    overlay.querySelector('#venueFormCancel').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    overlay.querySelector('#venueImageInput').addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const preview = document.getElementById('venueImagePreview');
        preview.style.backgroundImage = `url('${URL.createObjectURL(file)}')`;
        preview.style.display = 'block';
    });

    overlay.querySelector('#venueForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const submitBtn = e.target.querySelector('button[type="submit"]');
        submitBtn.disabled = true;

        try {
            const imageUrl = await uploadVenueImageIfPresent(
                document.getElementById('venueImageInput'),
                existingVenue?.image || null
            );

            const payload = {
                name: document.getElementById('venueNameInput').value.trim(),
                address: document.getElementById('venueAddressInput').value.trim(),
                capacity: Number(document.getElementById('venueCapacityInput').value),
                status: document.getElementById('venueStatusInput').value,
            };
            if (imageUrl) payload.image = imageUrl;

            if (isEdit) {
                await updateDoc(doc(db, "venues", existingVenue.id), payload);
            } else {
                await addDoc(collection(db, "venues"), {
                    ...payload,
                    eventsHosted: 0,
                    createdAt: serverTimestamp()
                });
            }
            close();
            await loadVenues();
        } catch (err) {
            console.error("Failed to save venue:", err);
            alert(`Couldn't save this venue: ${err.message || 'please try again.'}`);
            submitBtn.disabled = false;
        }
    });
}

// ---- Read-only view modal ----
function openVenueViewModal(venue) {
    let overlay = document.getElementById('venueViewModal');
    if (overlay) overlay.remove();

    overlay = document.createElement('div');
    overlay.id = 'venueViewModal';
    overlay.style.cssText = `
        display:flex; position:fixed; inset:0; z-index:2100;
        align-items:center; justify-content:center;
        background:rgba(0,0,0,0.65);
    `;
    overlay.innerHTML = `
        <div style="background:#fff; border-radius:14px; overflow:hidden;
                    width:90%; max-width:420px; box-shadow:0 20px 50px rgba(0,0,0,0.4);">
            <div style="height:110px; ${venue.image
                ? `background:#eee url('${venue.image}') center/cover no-repeat;`
                : `background:linear-gradient(135deg,${venue.palette.from},${venue.palette.to});`}
                        display:flex; align-items:center; justify-content:center; position:relative;">
                ${venue.image ? '' : `<i class="fa-solid ${venue.palette.icon}" style="font-size:32px; color:#fff;"></i>`}
                <button type="button" id="venueViewClose"
                        style="position:absolute; top:10px; right:10px; background:rgba(0,0,0,0.35); border:none;
                               color:#fff; width:28px; height:28px; border-radius:50%; cursor:pointer;">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
            <div style="padding:20px 22px;">
                <h3 style="margin:0 0 10px; font-size:17px; color:#160f45;">${escapeHtml(venue.name)}</h3>
                <p style="margin:0 0 14px; font-size:13.5px; color:#6b7189;">
                    <i class="fa-solid fa-location-dot"></i> ${escapeHtml(venue.address) || 'No address on file'}
                </p>
                <div style="display:flex; gap:20px; font-size:13px;">
                    <div><strong style="display:block; color:#160f45;">${venue.capacity ? Number(venue.capacity).toLocaleString('en-US') : '—'}</strong><span style="color:#6b7189;">Capacity</span></div>
                    <div><strong style="display:block; color:#160f45;">${venue.eventsHosted}</strong><span style="color:#6b7189;">Events Hosted</span></div>
                    <div><strong style="display:block; color:#160f45;">${statusLabel(venue.status)}</strong><span style="color:#6b7189;">Status</span></div>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#venueViewClose').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
}

// ---- Search + filter ----
searchInput?.addEventListener('input', (e) => {
    searchTerm = e.target.value.trim().toLowerCase();
    renderVenues();
});

tagFilter?.querySelectorAll('.tag-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
        tagFilter.querySelectorAll('.tag-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        activeStatus = chip.dataset.filter || 'all';
        renderVenues();
    });
});

// ---- Add Venue button ----
document.getElementById('addVenueBtn')?.addEventListener('click', () => {
    openVenueModal(null);
});

// ---- Export formal Excel report (respects current search + filter) ----
document.getElementById('exportVenuesBtn')?.addEventListener('click', async () => {
    if (typeof window.exportFormalReport !== 'function') {
        alert('Report export is not available. Please refresh the page and try again.');
        return;
    }

    const rows = allVenues.filter(v => {
        const matchesSearch = v.name.toLowerCase().includes(searchTerm);
        const matchesStatus = activeStatus === 'all' || v.status === activeStatus;
        return matchesSearch && matchesStatus;
    }).map(v => ({
        name: v.name,
        address: v.address,
        capacity: Number(v.capacity) || 0,
        status: statusLabel(v.status),
        eventsHosted: v.eventsHosted,
        upcomingBookings: v.upcomingBookings,
        createdAt: v.createdAt
    }));

    const countStatus = (s) => rows.filter(r => r.status.toLowerCase() === s).length;
    const totalCapacity = rows.reduce((sum, r) => sum + r.capacity, 0);

    const filterParts = [];
    if (activeStatus !== 'all') filterParts.push(`Status: ${statusLabel(activeStatus)}`);
    if (searchTerm) filterParts.push(`Search: "${searchTerm}"`);

    try {
        await window.exportFormalReport({
            filename: `OLLC-Venues-${new Date().toISOString().slice(0, 10)}.xlsx`,
            title: 'OLLC EventPass — Venues Report',
            subtitle: filterParts.length ? filterParts.join(' · ') : 'All venues',
            summary: [
                { label: 'TOTAL VENUES', value: rows.length },
                { label: 'AVAILABLE', value: countStatus('available') },
                { label: 'OCCUPIED', value: countStatus('occupied') },
                { label: 'MAINTENANCE', value: countStatus('maintenance') },
                { label: 'TOTAL CAPACITY', value: totalCapacity.toLocaleString('en-US') }
            ],
            columns: [
                { header: 'Venue', key: 'name', width: 30 },
                { header: 'Address', key: 'address', width: 38 },
                { header: 'Capacity', key: 'capacity', width: 14, format: 'number' },
                { header: 'Status', key: 'status', width: 16 },
                { header: 'Events Hosted', key: 'eventsHosted', width: 16, format: 'number' },
                { header: 'Upcoming Bookings', key: 'upcomingBookings', width: 18, format: 'number' },
                { header: 'Date Added', key: 'createdAt', width: 24, format: 'date' }
            ],
            rows,
            charts: [
                {
                    type: 'pie',
                    title: 'Venues by Status',
                    labels: ['Available', 'Occupied', 'Maintenance'],
                    data: [countStatus('available'), countStatus('occupied'), countStatus('maintenance')],
                    colors: ['#22c58b', '#f5b942', '#e0345c']
                },
                {
                    type: 'bar',
                    horizontal: true,
                    title: 'Capacity by Venue',
                    label: 'Capacity',
                    labels: rows.map(r => r.name),
                    data: rows.map(r => r.capacity)
                }
            ]
        });
    } catch (err) {
        console.error('[venues] Export failed:', err);
        alert('Could not generate the report. Please try again.');
    }
});

// ---- Log out ----
// Handled by admin-guard.js's protectAdminPage() — it already wires up
// #logoutBtn (clears the cached sidebar name and signs out via
// admin-login.html). A second listener here used to redirect to
// login.html instead, which fired alongside it and left logout
// landing on two different pages depending on timing. Removed.