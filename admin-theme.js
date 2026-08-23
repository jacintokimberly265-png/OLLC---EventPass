(function () {
  var THEME_KEY = "ollc_admin_theme";

  function getStoredTheme() {
    return localStorage.getItem(THEME_KEY) || "light";
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute(
      "data-theme",
      theme === "dark" ? "dark" : "light"
    );
  }

  // Apply immediately, before body paints.
  applyTheme(getStoredTheme());

  window.AdminTheme = {
    get: getStoredTheme,
    set: function (theme) {
      localStorage.setItem(THEME_KEY, theme === "dark" ? "dark" : "light");
      applyTheme(theme);
    },
    toggle: function () {
      var next = getStoredTheme() === "dark" ? "light" : "dark";
      this.set(next);
      return next;
    }
  };
})();

// ---------------------------------------------------------------------------
// SIDEBAR SCROLL PERSISTENCE
//
// Every admin page is a separate full page load (real <a href> navigation,
// not a single-page-app route) — so .sidebar__scroll is a brand new DOM
// element every time you click a sidebar link, and naturally starts back
// at scrollTop: 0. That's what causes the sidebar to visually "jump to the
// top" on every click instead of staying where you were.
//
// This can't live inside the theme IIFE above — that block runs
// immediately, before <body> (and therefore .sidebar__scroll) exists, by
// design, so the theme applies before first paint. This part has to wait
// for the DOM to actually exist, so it's a separate listener instead.
//
// Fix, three parts:
//   1. Restore the saved scroll position on load, if one exists — keeps
//      the sidebar visually in the same place across a page navigation.
//   2. If there's no saved position yet (first visit this session), fall
//      back to scrolling the active link into view instead of leaving it
//      wherever default layout puts it.
//   3. Save the position continuously as the user scrolls, so it's always
//      fresh right before the next navigation away from the page.
// ---------------------------------------------------------------------------
document.addEventListener("DOMContentLoaded", function () {
  var SCROLL_KEY = "ollc_admin_sidebar_scroll";
  var sidebarScroll = document.querySelector(".sidebar__scroll");

  if (!sidebarScroll) return;

  var saved = sessionStorage.getItem(SCROLL_KEY);

  if (saved !== null) {
    sidebarScroll.scrollTop = parseInt(saved, 10) || 0;
  } else {
    var activeLink = sidebarScroll.querySelector(".sidebar__link.active");
    if (activeLink) {
      activeLink.scrollIntoView({ block: "nearest" });
    }
  }

  sidebarScroll.addEventListener("scroll", function () {
    sessionStorage.setItem(SCROLL_KEY, sidebarScroll.scrollTop);
  });
});