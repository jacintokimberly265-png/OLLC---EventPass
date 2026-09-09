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

function cardHTML(event, index) {
    const dateStr = formatDate(event.eventDate);
    const extraClass = index >= COLLAPSED_LIMIT ? " home-events__card--extra" : "";

    return `
        <div class="swiper-slide">
            <a href="event-details.html?id=${encodeURIComponent(event.id)}" class="home-events__card${extraClass}" style="text-decoration:none;">
                <div class="home-events__image">
                  <img src="${event.image || 'images/Gemini_Generated_Image_5uuaeh5uuaeh5uua (1).jpg'}" alt="${event.name || 'Event'}" draggable="false">
                    <span class="home-events__status home-events__status--${event.status}">${statusLabel(event.status)}</span>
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
            ${events.map((e, i) => cardHTML(e, i)).join("")}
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

        renderGrid(ongoingGrid, ongoing, document.getElementById("ongoingViewAllBtn"));
        renderGrid(upcomingGrid, upcoming, document.getElementById("upcomingViewAllBtn"));

        initSwipers();
    } catch (err) {
        console.error("Failed to load home events:", err);
        if (ongoingGrid) ongoingGrid.innerHTML = `<p class="home-events__empty">Unable to load events right now.</p>`;
        if (upcomingGrid) upcomingGrid.innerHTML = `<p class="home-events__empty">Unable to load events right now.</p>`;
    }
}

function setupToggle(btnId, gridEl) {
    const btn = document.getElementById(btnId);
    if (!btn || !gridEl) return;

    // Force the correct COLLAPSED starting state on every page
    // load/refresh. Label reflects the ACTION the button performs:
    // collapsed (fewer cards visible) -> "View all Events" (click to see more)
    // expanded (all cards visible)    -> "View less" (click to collapse)
    let expanded = false;
    gridEl.classList.remove("home-events__grid--expanded");
    gridEl.classList.add("home-events__grid--collapsed");
    btn.classList.remove("is-open");
    btn.innerHTML = 'View all Events <i class="fa-solid fa-chevron-down"></i>';

    btn.addEventListener("click", () => {
        expanded = !expanded;
        gridEl.classList.toggle("home-events__grid--expanded", expanded);
        gridEl.classList.toggle("home-events__grid--collapsed", !expanded);
        btn.classList.toggle("is-open", expanded);
        btn.innerHTML = expanded
            ? 'View less <i class="fa-solid fa-chevron-down"></i>'
            : 'View all Events <i class="fa-solid fa-chevron-down"></i>';
    });
}

setupToggle("ongoingViewAllBtn", ongoingGrid);
setupToggle("upcomingViewAllBtn", upcomingGrid);

loadSplitView();