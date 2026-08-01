import { auth, db } from './firebase-config.js';
import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
    doc,
    getDoc,
    collection,
    query,
    where,
    orderBy,
    getDocs
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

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

    // Load events, THEN load script.js so it renders against real data
    await loadEvents();
    loadScriptJs();
});

async function loadEvents() {
    try {
        const eventsRef = collection(db, "events");
        const q = query(
            eventsRef,
            where("status", "in", ["active", "upcoming"]),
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
                // CHANGED: eventDate comes back from Firestore as a Timestamp
                // object, not a plain string — convert it to a readable date
                // before handing it to script.js for rendering.
                date: e.eventDate?.toDate
                    ? e.eventDate.toDate().toLocaleString('en-US', {
                          month: 'short', day: 'numeric', year: 'numeric',
                          hour: 'numeric', minute: '2-digit'
                      })
                    : e.eventDate,
                description: e.description,
                // NEW: price and venue for the redesigned event card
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
    const script = document.createElement('script');
    script.src = 'script.js';
    document.body.appendChild(script);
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