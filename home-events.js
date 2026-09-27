import {
    db,
    collection,
    query,
    where,
    orderBy,
    getDocs
} from "./firebase-config.js";

const ongoingGrid = document.getElementById("ongoingEventsGrid");
const upcomingGrid = document.getElementById("upcomingEventsGrid");

let cachedEvents = null; // avoid refetching every toggle click

// How many cards stay visible while a section is collapsed. Anything
// beyond this index gets a ".home-events__card--extra" class, which CSS
// hides while the grid has ".home-events__grid--collapsed". This makes
// the collapse count-based instead of height-based, so toggling always
// visibly changes what's on screen (previously the collapsed max-height
// happened to be tall enough to fit a single row without clipping
// anything, so the button did nothing but swap its own label).
const COLLAPSED_LIMIT = 3;

let ongoingSwiper = null;
let upcomingSwiper = null;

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

// Just the time portion, e.g. "5:00 AM" — used for the end time so we
// don't repeat the full date again when start and end fall on the same day.
function formatTimeOnly(timestamp) {
    const date = timestamp?.toDate ? timestamp.toDate() : new Date(timestamp);
    if (!timestamp || isNaN(date)) return "";
    return date.toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit"
    });
}

// Combines the event's start date with its end time, e.g.
// "Sep 22, 2026, 5:00 AM – 11:00 PM" when both fall on the same day, or
// "Sep 22, 2026 – Sep 23, 2026" when the event spans multiple days.
// Falls back to just the start date if there's no end date set yet.
function formatDateRange(eventDate, eventEndDate) {
    const startLabel = formatDate(eventDate);
    if (!eventEndDate) return startLabel;

    const startDateObj = eventDate?.toDate ? eventDate.toDate() : new Date(eventDate);
    const endDateObj = eventEndDate?.toDate ? eventEndDate.toDate() : new Date(eventEndDate);
    if (isNaN(endDateObj)) return startLabel;

    const sameDay = !isNaN(startDateObj) &&
        startDateObj.getFullYear() === endDateObj.getFullYear() &&
        startDateObj.getMonth() === endDateObj.getMonth() &&
        startDateObj.getDate() === endDateObj.getDate();

    if (sameDay) {
        const startTime = formatTimeOnly(eventDate);
        const endTime = formatTimeOnly(eventEndDate);
        return startTime && endTime ? `${startLabel}, ${startTime} – ${endTime}` : startLabel;
    }

    return `${startLabel} – ${formatDate(eventEndDate)}`;
}

function statusLabel(status) {
    return status === "ongoing" ? "Ongoing" : "Upcoming";
}

// Keep the public homepage's labels in sync with the admin event list:
// published events become ongoing once their start date has arrived, while
// they remain stored as "upcoming" until an admin closes them.
function displayStatus(event) {
    if (event.status === "ongoing" || event.status === "active") return "ongoing";
    if (!event.eventDate) return "upcoming";

    const startDate = event.eventDate?.toDate
        ? event.eventDate.toDate()
        : new Date(event.eventDate);
    return !isNaN(startDate) && new Date() >= startDate ? "ongoing" : "upcoming";
}

function hasEnded(event) {
    if (!event.eventEndDate) return false;
    const endDate = event.eventEndDate?.toDate
        ? event.eventEndDate.toDate()
        : new Date(event.eventEndDate);
    return !isNaN(endDate) && new Date() >= endDate;
}

function cardHTML(event, index) {
    const dateStr = formatDateRange(event.eventDate, event.eventEndDate);
    const eventStatus = displayStatus(event);
    const extraClass = index >= COLLAPSED_LIMIT ? " home-events__card--extra" : "";

    return `
        <div class="swiper-slide">
            <a href="event-details.html?id=${encodeURIComponent(event.id)}" class="home-events__card${extraClass}" style="text-decoration:none;">
                <div class="home-events__image">
                  <img src="${event.image || 'images/logo-cropped.png'}" alt="${event.name || 'Event'}" draggable="false">
                    <span class="home-events__status home-events__status--${eventStatus}">${statusLabel(eventStatus)}</span>
                </div>
                <div class="home-events__info">
                    <h3 class="home-events__title">${event.name || "Untitled Event"}</h3>
                    <p class="home-events__meta"><i class="fa-solid fa-calendar-days"></i> ${dateStr}</p>
                    <p class="home-events__meta"><i class="fa-solid fa-location-dot"></i> ${event.venue || event.location || "TBA"}</p>
                </div>
            </a>
        </div>
    `;
}

function renderGrid(container, events, btn) {
    if (!container) return;

    if (!events.length) {
        container.innerHTML = `<p class="home-events__empty">No events to show right now.</p>`;
        return;
    }

    container.innerHTML = `
        <div class="swiper-wrapper">
            ${events.map((e, index) => cardHTML(e, index)).join("")}
        </div>
        <div class="swiper-pagination"></div>
    `;
}

function initSwipers() {
    const isMobile = window.matchMedia("(max-width: 900px)").matches;

    if (isMobile) {
        if (!ongoingSwiper && ongoingGrid && ongoingGrid.querySelector(".swiper-wrapper")) {
            ongoingGrid.classList.add("swiper");
            ongoingSwiper = new Swiper(ongoingGrid, {
                effect: "coverflow",
                grabCursor: true,
                centeredSlides: true,
                slidesPerView: "auto",
                spaceBetween: 16,
                coverflowEffect: {
                    rotate: 0,
                    stretch: 0,
                    depth: 100,
                    modifier: 1.5,
                    slideShadows: false
                },
                pagination: { el: ongoingGrid.querySelector(".swiper-pagination"), clickable: true },
                loop: false,
                // Tablet range (600–900px): pin the gap to 16px explicitly.
                // Coverflow's perspective scaling shrinks inactive slides,
                // which visually eats into spaceBetween at wider tablet
                // widths — this keeps the gap consistent regardless.
                breakpoints: {
                    600: { spaceBetween: 16 }
                }
            });
        }
        if (!upcomingSwiper && upcomingGrid && upcomingGrid.querySelector(".swiper-wrapper")) {
            upcomingGrid.classList.add("swiper");
            upcomingSwiper = new Swiper(upcomingGrid, {
                effect: "coverflow",
                grabCursor: true,
                centeredSlides: true,
                slidesPerView: "auto",
                spaceBetween: 16,
                coverflowEffect: {
                    rotate: 0,
                    stretch: 0,
                    depth: 100,
                    modifier: 1.5,
                    slideShadows: false
                },
                pagination: { el: upcomingGrid.querySelector(".swiper-pagination"), clickable: true },
                loop: false,
                breakpoints: {
                    600: { spaceBetween: 16 }
                }
            });
        }
    } else {
        if (ongoingSwiper) { ongoingSwiper.destroy(true, true); ongoingSwiper = null; ongoingGrid.classList.remove("swiper"); }
        if (upcomingSwiper) { upcomingSwiper.destroy(true, true); upcomingSwiper = null; upcomingGrid.classList.remove("swiper"); }
    }
}

window.addEventListener("resize", initSwipers);

async function fetchEvents() {
    if (cachedEvents) return cachedEvents;

    const eventsRef = collection(db, "events");
    const q = query(
        eventsRef,
        where("status", "in", ["upcoming", "ongoing", "active"]),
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
            venue: e.venue || e.location || "",
            eventEndDate: e.eventEndDate || null
        });
    });

    cachedEvents = events;
    return cachedEvents;
}

async function loadSplitView() {
    try {
        const events = await fetchEvents();

        // Status writes can happen after this public query returns. Filter
        // by the end time too, so ended events never appear to students.
        const activeEvents = events.filter(e => !hasEnded(e));
        const ongoing = activeEvents.filter(e => displayStatus(e) === "ongoing");
        const upcoming = activeEvents.filter(e => displayStatus(e) === "upcoming");

        renderGrid(ongoingGrid, ongoing, document.getElementById("ongoingViewAllBtn"));
        renderGrid(upcomingGrid, upcoming, document.getElementById("upcomingViewAllBtn"));

        initSwipers();
    } catch (err) {
        console.error("Failed to load home events:", err);
        if (ongoingGrid) ongoingGrid.innerHTML = `<p class="home-events__empty">Unable to load events right now.</p>`;
        if (upcomingGrid) upcomingGrid.innerHTML = `<p class="home-events__empty">Unable to load events right now.</p>`;
    }
}

// Per-section expand/collapse toggle. Purely a CSS class toggle on the
// grid container — no extra Firestore query, no page navigation.
function setupToggle(btnId, gridEl) {
    const btn = document.getElementById(btnId);
    if (!btn || !gridEl) return;

    // Force the correct COLLAPSED starting state on every page
    // load/refresh, regardless of whatever classes/markup shipped in
    // the HTML. Label reflects what's currently ON SCREEN, not the
    // click action:
    // expanded (all cards visible)    -> "View all Events" (already showing all)
    // collapsed (fewer cards visible) -> "View less" (already showing fewer)
    let expanded = false;
    gridEl.classList.remove("home-events__grid--expanded");
    gridEl.classList.add("home-events__grid--collapsed");
    btn.classList.remove("is-open");
    btn.innerHTML = 'View less <i class="fa-solid fa-chevron-down"></i>';

    btn.addEventListener("click", () => {
        expanded = !expanded;
        gridEl.classList.toggle("home-events__grid--expanded", expanded);
        gridEl.classList.toggle("home-events__grid--collapsed", !expanded);
        btn.classList.toggle("is-open", expanded);
        btn.innerHTML = expanded
            ? 'View all Events <i class="fa-solid fa-chevron-down"></i>'
            : 'View less <i class="fa-solid fa-chevron-down"></i>';
    });
}

setupToggle("ongoingViewAllBtn", ongoingGrid);
setupToggle("upcomingViewAllBtn", upcomingGrid);

loadSplitView();