// sidebar-scroll.js — restores sidebar scroll position across admin page navigations.
// Import at the very top of every admin page's module script:
//   import "./sidebar-scroll.js";

(function () {
  var STORAGE_KEY = "admin_sidebar_scroll";

  function restoreScroll() {
    var sidebar = document.querySelector(".sidebar__scroll");
    if (!sidebar) return;

    var saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved !== null) {
      sidebar.scrollTop = parseInt(saved, 10);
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