// sidebar-scroll.js — restores sidebar scroll position across admin page navigations.
// Import at the very top of every admin page's module script:
//   import "./sidebar-scroll.js";

(function () {
  var STORAGE_KEY = "admin_sidebar_scroll";

  function restoreScroll() {
    // Two different sidebar markup patterns exist across admin pages:
    // dashboard.html uses .sidebar > .sidebar__scroll (nested scroll
    // container), while calendar/comments/media/pages/posts/venues use
    // a flat .admin-sidebar that scrolls itself. Support both so this
    // script actually runs on every admin page, not just the dashboard.
    var sidebar = document.querySelector(".sidebar__scroll, .admin-sidebar");
    if (!sidebar) return;

    var saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved !== null) {
      // Force an instant jump regardless of any `scroll-behavior: smooth`
      // set on this element (or inherited from html/body) — otherwise the
      // browser animates scrollTop assignments, which looks like the
      // sidebar "jumping" on every page load.
      var prevBehavior = sidebar.style.scrollBehavior;
      sidebar.style.scrollBehavior = "auto";

      // Wait a frame so this runs after layout has settled (module scripts
      // can fire before the sidebar has its final height), then restore.
      requestAnimationFrame(function () {
        sidebar.scrollTop = parseInt(saved, 10);
        sidebar.style.scrollBehavior = prevBehavior;
      });
    }

    sidebar.addEventListener("click", function (e) {
      if (e.target.closest("a")) {
        sessionStorage.setItem(STORAGE_KEY, sidebar.scrollTop);
      }
    });
  }

  // Module scripts already run after the DOM is parsed, but guard anyway.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", restoreScroll);
  } else {
    restoreScroll();
  }
})();