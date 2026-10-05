import {
    auth,
    db,
    onAuthStateChanged,
    doc,
    getDoc,
    collection,
    query,
    where,
    orderBy,
    getDocs
} from './firebase-config.js';
import { initNotifications } from './notifications.js';

let scriptJsLoaded = false;

// ---- Sidebar profile: paint instantly from a cached copy so the page
// never shows the static "Loading.../Student" placeholder while the
// Firebase auth + user-doc round trip is in flight. Shared cache key
// with the other dashboard pages — see announcements.js / my-tickets.js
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
    initNotifications(user, userData);

    // Load events, THEN load script.js so it renders against real data
    await loadEvents();
    loadScriptJs();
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

async function loadEvents() {
    try {
        const eventsRef = collection(db, "events");
        const q = query(
            eventsRef,
            // "active" was never actually written anywhere as a stored
            // status — the admin dashboard's "Active" toggle writes
            // "upcoming", and the only other real status once an event
            // has started is "ongoing". Matching against "active" here
            // silently excluded every currently-happening event from the
            // browse page.
            where("status", "in", ["upcoming", "ongoing"]),
            orderBy("eventDate", "asc")
        );
        const snapshot = await getDocs(q);

        const events = [];
        const now = new Date();
        snapshot.forEach((docSnap) => {
            const e = docSnap.data();

            // Nothing flips an event's stored status to "ended" when its
            // date passes, so a stale "upcoming"/"ongoing" status kept
            // finished events on this page. Hide them by date instead:
            // eventEndDate (the field add-new-event.js saves), otherwise
            // treat the event as over once its calendar day is done.
            const startRaw = e.eventDate?.toDate ? e.eventDate.toDate() : (e.eventDate ? new Date(e.eventDate) : null);
            const endRaw = e.eventEndDate?.toDate ? e.eventEndDate.toDate() : (e.eventEndDate ? new Date(e.eventEndDate) : null);
            let cutoff = endRaw;
            if (!cutoff && startRaw && !isNaN(startRaw)) {
                cutoff = new Date(startRaw);
                cutoff.setHours(23, 59, 59, 999);
            }
            if (cutoff && !isNaN(cutoff) && cutoff < now) return;

            events.push({
                id: docSnap.id,
                name: e.name,
                image: e.image,
                status: e.status,
                // eventDate comes back from Firestore as a Timestamp
                // object, not a plain string — convert it to a readable date
                // before handing it to script.js for rendering.
                date: e.eventDate?.toDate
                    ? e.eventDate.toDate().toLocaleString('en-US', {
                          month: 'short', day: 'numeric', year: 'numeric',
                          hour: 'numeric', minute: '2-digit'
                      })
                    : e.eventDate,
                description: e.description,
                // price and venue for the redesigned event card
                // (title + price row, location line under it).
                price: e.price ?? null,
                venue: e.venue || e.location || "",
                detailsUrl: `event-details.html?id=${encodeURIComponent(docSnap.id)}`
            });
        });

        window.EVENTS = events;
    } catch (err) {
        console.error("Failed to load events:", err);
        window.EVENTS = [];
    }
}

function loadScriptJs() {
    if (scriptJsLoaded) return;
    scriptJsLoaded = true;

    const script = document.createElement('script');
    script.src = 'script.js';
    document.body.appendChild(script);
}
// NOTE: the mobile hamburger toggle used to be re-implemented here as a
// self-contained IIFE, because script.js's own toggle wiring is gated on
// DOMContentLoaded, and script.js is injected into this page dynamically
// *after* auth + Firestore resolve — usually after DOMContentLoaded has
// already fired, making that listener dead on arrival.
//
// The problem: that timing isn't a guarantee, only a common case. On a
// fast/cached load (warm Firestore IndexedDB cache, warm HTTP cache),
// DOMContentLoaded can still be pending when script.js's listener
// registers — so BOTH this file's handler and script.js's handler would
// end up bound to the same #sidebarToggle/#sidebarOverlay. script.js's
// version sets document.body.style.overflow = 'hidden' while the drawer
// is open; having two independent handlers racing on the same elements
// risked that inline style getting set without a guaranteed matching
// reset, which permanently blocks page scroll (inline styles override
// every CSS rule, including the mobile overflow:auto fix in style.css).
//
// Fixed properly instead: script.js now uses the same document.readyState
// check as renderEvents() below, so it reliably binds exactly once no
// matter when it's injected. It's the single source of truth for the
// drawer on every dashboard page now, so no duplicate wiring is needed here.