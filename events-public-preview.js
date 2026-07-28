import { db } from './firebase-config.js';
import { collection, getDocs, orderBy, query } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

async function loadEvents() {
  const eventsRef = collection(db, "events");
  const q = query(eventsRef, orderBy("eventDate", "asc"));

  try {
    const snapshot = await getDocs(q);

    window.EVENTS = snapshot.docs.map((docSnap) => {
      const data = docSnap.data();
      const eventDate = data.eventDate?.toDate ? data.eventDate.toDate() : new Date(data.eventDate);

      return {
        id: docSnap.id,
        name: data.name,
        image: data.image,
        status: data.status,
        date: formatDate(eventDate),
        description: data.description,
        detailsUrl: 'event-details.html?id=' + encodeURIComponent(docSnap.id)
      };
    });

    // script.js's renderEvents() runs on DOMContentLoaded and reads window.EVENTS,
    // but since we fetch asynchronously, DOMContentLoaded may fire before this
    // finishes. Dispatch a custom trigger so script.js's logic runs again now
    // that EVENTS actually has data.
    document.dispatchEvent(new Event('DOMContentLoaded'));

  } catch (error) {
    console.error("Error loading events:", error);
    document.querySelectorAll("[data-events-mount]").forEach((container) => {
      container.innerHTML = `<p class="events__empty">Unable to load events right now.</p>`;
    });
  }
}

function formatDate(date) {
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });
}

loadEvents();