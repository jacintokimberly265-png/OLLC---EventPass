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
        snapshot.forEach((docSnap) => {
            const e = docSnap.data();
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
// Mobile hamburger toggle for the off-canvas sidebar.
// Deliberately self-contained here (not delegated to script.js): script.js
// on this page is injected dynamically *after* auth + Firestore resolve,
// which is well after DOMContentLoaded has already fired. If script.js's
// toggle wiring is gated on DOMContentLoaded (as is typical), it silently
// never runs on this page. browse-events.js, by contrast, is a normal
// static <script type="module"> tag that always executes at page-load
// time, so binding the toggle here guarantees it works regardless of
// script.js's internal timing.
(function () {
    const toggleBtn = document.getElementById('sidebarToggle');
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    if (!toggleBtn || !sidebar || !overlay) return;

    function openSidebar() {
        sidebar.classList.add('is-open');
        overlay.classList.add('is-visible');
        toggleBtn.setAttribute('aria-expanded', 'true');
    }

    function closeSidebar() {
        sidebar.classList.remove('is-open');
        overlay.classList.remove('is-visible');
        toggleBtn.setAttribute('aria-expanded', 'false');
    }

    toggleBtn.addEventListener('click', () => {
        if (sidebar.classList.contains('is-open')) {
            closeSidebar();
        } else {
            openSidebar();
        }
    });

    overlay.addEventListener('click', closeSidebar);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeSidebar();
    });
})();