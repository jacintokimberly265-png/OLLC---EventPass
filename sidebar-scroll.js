// sidebar-scroll.js — SAVES sidebar scroll position as the user scrolls
// or clicks a sidebar link, so the next page load knows where to put it.
//
// Restoring is intentionally NOT done here. This is a module script, so
// it only runs after the browser has already parsed and painted the
// sidebar at scrollTop: 0 — setting scrollTop after that, even one frame
// later, is visible as a jump. The actual restore happens via a tiny
// inline <script> placed directly after the sidebar's scroll container
// in each page's HTML (see admin-sidebar-restore snippet below), which
// runs synchronously during parsing, before first paint — so there's
// nothing to visibly snap into place.
//
// Import at the very top of every admin page's module script:
//   import "./sidebar-scroll.js";

(function () {
  var STORAGE_KEY = "admin_sidebar_scroll";

  function trackScroll() {
    var sidebar = document.querySelector(".sidebar__scroll, .admin-sidebar");
    if (!sidebar) return;

    var save = function () {
      sessionStorage.setItem(STORAGE_KEY, sidebar.scrollTop);
    };

    // Covers scrolling with the mouse/trackpad directly...
    sidebar.addEventListener("scroll", save, { passive: true });
    // ...and clicking a link (belt-and-suspenders in case a click
    // navigates away before a scroll event would've fired).
    sidebar.addEventListener("click", function (e) {
      if (e.target.closest("a")) save();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", trackScroll);
  } else {
    trackScroll();
  }
})();