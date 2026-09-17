// Simple toggle interaction for notification switches
document.querySelectorAll('.profile__toggle').forEach(function(btn){
  btn.addEventListener('click', function(){
    const isOn = btn.classList.toggle('profile__toggle--on');
    btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
  });
});

document.addEventListener("DOMContentLoaded", () => {
    const currentPage = window.location.pathname.split("/").pop();
    const navLinks = document.querySelectorAll(".sidebar__nav a");

    navLinks.forEach(link => {
        if (link.getAttribute("href") === currentPage) {
            link.classList.add("active");
        } else {
            link.classList.remove("active");
        }
    });
});

document.addEventListener('DOMContentLoaded', () => {
    const navLinks = document.querySelectorAll('.navbar__menu .navbar__links:not(.button), .navbar__btn .navbar__links:not(.button)');
    const currentPage = window.location.pathname.split('/').pop() || 'index.html';

    navLinks.forEach((link) => {
        const href = link.getAttribute('href');
        if (href && (href === currentPage || href === `./${currentPage}`)) {
            link.classList.add('active');
        }

        link.addEventListener('click', () => {
            navLinks.forEach((item) => item.classList.remove('active'));
            link.classList.add('active');
        });
    });
});

// --- Mobile sidebar toggle (User Dashboard, My Tickets, Browse Events, Profile) ---
// CHANGED: script.js can be loaded dynamically (e.g. by browse-events.js, after
// Firestore data has already arrived), so DOMContentLoaded may already have fired
// by the time this runs — same readyState guard used for renderEvents() below.
// This makes script.js the single, reliable owner of the drawer's open/close
// state (including the body scroll lock) on every page, so no other file needs
// its own duplicate toggle wiring — a second handler on the same button risks
// setting document.body.style.overflow = 'hidden' without a matching cleanup,
// which permanently blocks page scroll since inline styles beat every CSS rule.
function initSidebarToggle() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    const openBtn = document.getElementById('sidebarToggle');
    const closeBtn = document.getElementById('sidebarClose'); // may be null now — that's fine

    // Guard clause: only run this on pages that actually have the sidebar markup
    if (!sidebar || !overlay || !openBtn) return;   // CHANGED: removed !closeBtn from this check
    if (openBtn.dataset.toggleBound) return; // safety net: never bind twice on the same button
    openBtn.dataset.toggleBound = 'true';

    function openSidebar() {
        sidebar.classList.add('is-open');
        overlay.classList.add('is-visible');
        document.body.style.overflow = 'hidden'; // stop background scroll while drawer is open
    }

    function closeSidebar() {
        sidebar.classList.remove('is-open');
        overlay.classList.remove('is-visible');
        document.body.style.overflow = '';
    }

    openBtn.addEventListener('click', openSidebar);
    if (closeBtn) {                                   // NEW: only attach if the button exists
        closeBtn.addEventListener('click', closeSidebar);
    }
    overlay.addEventListener('click', closeSidebar);

    // Close the drawer automatically when a nav link is tapped
    document.querySelectorAll('.sidebar__nav a').forEach(function (link) {
        link.addEventListener('click', closeSidebar);
    });

    // If the viewport is resized back to desktop width, make sure
    // the mobile-only classes don't linger.
    window.addEventListener('resize', function () {
        if (window.innerWidth > 768) {
            closeSidebar();
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSidebarToggle);
} else {
    initSidebarToggle();
}
// ============================================
// EVENTS DATA
// NOTE: The EVENTS array is now defined per-page (in an inline <script>
// tag before this file loads, OR fetched from Firestore by that page's
// own JS file, e.g. events-public-view.js), not here. This lets each
// page supply real data — Firestore-backed or hardcoded — without
// conflicting with this shared script.
// ============================================

// ============================================
// RENDER EVENTS
// Two card "modes" rendered from the EVENTS data above:
//
//   compact -> image + name + status dot only (events-public-view.html / navbar previews)
//   full    -> image + date badge + title/price + venue + Buy Ticket Now button (user-dashboard.html)
//
// Usage: add a container with the attribute data-events-mount="compact"
// or data-events-mount="full" anywhere in the page, and this script will
// fill it in automatically once the DOM is ready (or whenever the page's
// own script calls renderEvents() again after loading Firestore data).
// ============================================

function renderCompactEventCard(event) {
    return `
        <div class="event-mini">
            <div class="event-mini__img-wrap">
                <img src="${event.image}" alt="${event.name}" class="event-mini__img">
                <span class="event-mini__dot event-mini__dot--${event.status}" title="${event.status}"></span>
            </div>
            <p class="event-mini__name">${event.name}</p>
        </div>
    `;
}

function renderFullEventCard(event) {
    return `
        <div class="events__card">
            <div class="events__img-wrap">
                <img src="${event.image}" alt="${event.name}" class="events__img">
                ${event.date ? `<span class="events__date-badge">${event.date}</span>` : ""}
            </div>
            <div class="events__info">
                <div class="events__info-top">
                    <h3>${event.name}</h3>
                    ${event.price ? `<span class="events__price">₱${event.price}</span>` : ""}
                </div>
                ${event.venue ? `<p class="events__venue">${event.venue}</p>` : ""}
                <a href="${event.detailsUrl}" class="events__btn">View Details</a>
            </div>
        </div>
    `;
}

// ============================================
// SEARCH
// Reads ?search= from the URL, filters EVENTS by name/description,
// and renders the result into every [data-events-mount] container.
// Pulled into a named function so the Enter-key handler below can
// re-run it without a full page reload.
// ============================================

function renderEvents() {
    if (typeof EVENTS === 'undefined') return; // guard: page didn't define EVENTS yet

    const params = new URLSearchParams(window.location.search);
    const searchTerm = (params.get('search') || '').trim().toLowerCase();

    let eventsToRender = EVENTS;
    if (searchTerm) {
        eventsToRender = EVENTS.filter(function (event) {
            return event.name.toLowerCase().includes(searchTerm) ||
                   (event.description && event.description.toLowerCase().includes(searchTerm));
        });
    }

    document.querySelectorAll("[data-events-mount]").forEach(function (container) {
        const mode = container.getAttribute("data-events-mount");
        const renderFn = mode === "full" ? renderFullEventCard : renderCompactEventCard;

        container.innerHTML = eventsToRender.length
            ? eventsToRender.map(renderFn).join("")
            : `<p class="events__empty">No events found${searchTerm ? ` for "${searchTerm}"` : ""}.</p>`;
    });

    // Keep the search box showing what was searched, on whichever page has one
    if (searchTerm) {
        document.querySelectorAll('.hero__search').forEach(function (input) {
            input.value = params.get('search');
        });
    }
}

// CHANGED: script.js can now be loaded dynamically (e.g. by browse-events.js,
// after Firestore data has already arrived) — meaning DOMContentLoaded may
// have already fired by the time this line runs, so that listener alone
// would never call renderEvents(). We now check document.readyState: if the
// DOM is already parsed by the time this script executes, run immediately;
// otherwise fall back to waiting for the event as before.
if (document.readyState === 'loading') {
    document.addEventListener("DOMContentLoaded", renderEvents);
} else {
    renderEvents();
}

// --- Hero search: Enter key triggers search on any page with .hero__search ---
document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('.hero__search').forEach(function (input) {
        input.addEventListener('keydown', function (e) {
            if (e.key !== 'Enter') return;

            const term = input.value.trim();

            if (document.querySelector('[data-events-mount]')) {
                const url = new URL(window.location.href);
                term ? url.searchParams.set('search', term) : url.searchParams.delete('search');
                window.history.replaceState({}, '', url);
                renderEvents();
            } else {
                // FIXED: events-public-preview.html doesn't exist (dead code —
                // was a leftover name from before the Firebase migration and
                // was never actually deployed). The real Firestore-backed
                // events page, linked everywhere else in the site (navbar,
                // bottom nav, etc.), is events-public-view.html.
                window.location.href = term
                    ? 'events-public-view.html?search=' + encodeURIComponent(term)
                    : 'events-public-view.html';
            }
        });
    });
});

// --- Mobile hamburger menu toggle ---
(function () {
    const toggleBtn = document.getElementById('mobile-menu');
    const menu = document.getElementById('navbar__menu');
    const closeBtn = document.getElementById('navbar-close-btn');

    if (!toggleBtn || !menu || !closeBtn) return;

    function openMenu() {
        menu.classList.add('active');
        toggleBtn.classList.add('is-active');
    }

    function closeMenu() {
        menu.classList.remove('active');
        toggleBtn.classList.remove('is-active');
    }

    toggleBtn.addEventListener('click', openMenu);
    closeBtn.addEventListener('click', closeMenu);

    menu.querySelectorAll('a').forEach(function (link) {
        link.addEventListener('click', closeMenu);
    });

    window.addEventListener('resize', function () {
        if (window.innerWidth > 960) {
            closeMenu();
        }
    });
})();

// --- Password show/hide eye icon (Sign Up / Log In forms) ---
// Any <i> with class .signup__toggle-password or .login__toggle-password
// and a data-target pointing at a password input's id gets wired up here.
// Works regardless of when script.js loads relative to DOMContentLoaded,
// same readyState guard used elsewhere in this file.
function initPasswordToggles() {
    document.querySelectorAll('.signup__toggle-password, .login__toggle-password').forEach(function (icon) {
        if (icon.dataset.toggleBound) return; // never bind twice
        icon.dataset.toggleBound = 'true';

        function toggle() {
            const input = document.getElementById(icon.dataset.target);
            if (!input) return;

            const isHidden = input.type === 'password';
            input.type = isHidden ? 'text' : 'password';

            icon.classList.toggle('fa-eye', !isHidden);
            icon.classList.toggle('fa-eye-slash', isHidden);
            icon.setAttribute('aria-label', isHidden ? 'Hide password' : 'Show password');
        }

        icon.addEventListener('click', toggle);
        // Keyboard accessibility, since the icon isn't a real <button>.
        icon.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggle();
            }
        });
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPasswordToggles);
} else {
    initPasswordToggles();
}