import {
    db,
    collection,
    query,
    where,
    orderBy,
    getDocs
} from './firebase-config.js';

let scriptJsLoaded = false;

// No onAuthStateChanged gate here on purpose — this page is public.
// firestore.rules already allows `allow read: if true;` on /events, so
// anyone (signed in or not) can browse. Buying/registering a ticket is
// gated separately, on event-details.html itself.
loadEvents().then(loadScriptJs);

async function loadEvents() {
    try {
        const eventsRef = collection(db, "events");
        const q = query(
            eventsRef,
            // Matches browse-events.js: "active" is never actually
            // written as a stored status — "upcoming" and "ongoing"
            // are the real values events can have while visible.
            where("status", "in", ["upcoming", "ongoing"]),
            orderBy("eventDate", "asc")
        );
        const snapshot = await getDocs(q);

        const events = [];
        const now = new Date();
        snapshot.forEach((docSnap) => {
            const e = docSnap.data();

            // Stored status stays "upcoming"/"ongoing" until an admin opens
            // View All Events, so hide finished events by time here too:
            // eventEndDate (what add-new-event.js saves), otherwise the end
            // of the event's start day. Same rule as browse-events.js.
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
                // object, not a plain string — convert it to a readable
                // date before handing it to script.js for rendering.
                date: e.eventDate?.toDate
                    ? e.eventDate.toDate().toLocaleString('en-US', {
                          month: 'short', day: 'numeric', year: 'numeric',
                          hour: 'numeric', minute: '2-digit'
                      })
                    : e.eventDate,
                description: e.description,
                price: e.price ?? null,
                venue: e.venue || e.location || "",
                // Anyone can open this — event-details.html itself
                // decides whether to let the visitor actually buy a
                // ticket, or send them to signup.html first.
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