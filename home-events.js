// home-events.js
// Loads "Ongoing" and "Upcoming" events on the public homepage (index.html),
// plus a toggle button that swaps to a combined "All Events" view.
//
// Matches the schema used in browse-events.js:
//   collection: "events"
//   fields: name, image, status ("active" | "upcoming" | ...), eventDate (Timestamp),
//           description, price, venue
//
// This runs on the public homepage (no login required), so unlike
// browse-events.js there's no onAuthStateChanged/auth gate here.

import { db } from "./firebase-config.js";
import {
    collection,
    query,
    where,
    orderBy,
    getDocs
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const ongoingGrid = document.getElementById("ongoingEventsGrid");
const upcomingGrid = document.getElementById("upcomingEventsGrid");
const allEventsGrid = document.getElementById("allEventsGrid");

const viewAllBtn = document.getElementById("viewAllEventsBtn");
const splitView = document.getElementById("splitEventsView");
const allView = document.getElementById("allEventsView");

let cachedEvents = null; // avoid refetching every toggle click
let showingAll = false;

function formatDate(eventDate) {
    if (!eventDate) return "TBA";
    const date = eventDate?.toDate ? eventDate.toDate() : new Date(eventDate);
    if (isNaN(date)) return "TBA";
    return date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric"
    });
}

function statusLabel(status) {
    return status === "active" ? "Ongoing" : "Upcoming";
}

function cardHTML(event) {
    const dateStr = formatDate(event.eventDate);

    return `
        <a href="event-details.html?id=${encodeURIComponent(event.id)}" class="home-events__card" style="text-decoration:none;">
            <div class="home-events__image">
                <img src="${event.image || 'images/logo-cropped.png'}" alt="${event.name || 'Event'}">
                <span class="home-events__status home-events__status--${event.status}">${statusLabel(event.status)}</span>
            </div>
            <div class="home-events__info">
                <h3 class="home-events__title">${event.name || "Untitled Event"}</h3>
                <p class="home-events__meta"><i class="fa-solid fa-calendar-days"></i> ${dateStr}</p>
                <p class="home-events__meta"><i class="fa-solid fa-location-dot"></i> ${event.venue || event.location || "TBA"}</p>
            </div>
        </a>
    `;
}

function renderGrid(container, events) {
    if (!container) return;
    if (!events.length) {
        container.innerHTML = `<p class="home-events__empty">No events to show right now.</p>`;
        return;
    }
    container.innerHTML = events.map(cardHTML).join("");
}

async function fetchEvents() {
    if (cachedEvents) return cachedEvents;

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
            eventDate: e.eventDate,
            description: e.description,
            price: e.price ?? null,
            venue: e.venue || e.location || ""
        });
    });

    cachedEvents = events;
    return cachedEvents;
}

async function loadSplitView() {
    try {
        const events = await fetchEvents();

        const ongoing = events.filter(e => e.status === "active");
        const upcoming = events.filter(e => e.status === "upcoming");

        renderGrid(ongoingGrid, ongoing);
        renderGrid(upcomingGrid, upcoming);
    } catch (err) {
        console.error("Failed to load home events:", err);
        if (ongoingGrid) ongoingGrid.innerHTML = `<p class="home-events__empty">Unable to load events right now.</p>`;
        if (upcomingGrid) upcomingGrid.innerHTML = `<p class="home-events__empty">Unable to load events right now.</p>`;
    }
}

async function loadAllView() {
    try {
        const events = await fetchEvents();
        renderGrid(allEventsGrid, events);
    } catch (err) {
        console.error("Failed to load all events:", err);
        if (allEventsGrid) allEventsGrid.innerHTML = `<p class="home-events__empty">Unable to load events right now.</p>`;
    }
}

if (viewAllBtn) {
    viewAllBtn.addEventListener("click", async () => {
        showingAll = !showingAll;

        if (showingAll) {
            splitView.style.display = "none";
            allView.style.display = "block";
            viewAllBtn.innerHTML = 'Back <i class="fa-solid fa-arrow-left"></i>';
            await loadAllView();
        } else {
            splitView.style.display = "block";
            allView.style.display = "none";
            viewAllBtn.innerHTML = 'View All Events <i class="fa-solid fa-arrow-right"></i>';
        }
    });
}

loadSplitView();