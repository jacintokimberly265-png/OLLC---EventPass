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

// Sidebar scroll persistence lives in sidebar-scroll.js, not here — that
// version supports both the .sidebar__scroll and .admin-sidebar markup
// variants used across pages, and restores via requestAnimationFrame
// with a scroll-behavior fix. Having a second, separate implementation
// in this file (different sessionStorage key, no rAF delay) caused the
// two scripts to race and restore to two different scroll positions on
// every page load — that was the sidebar "jump" bug. Removed here;
// sidebar-scroll.js is now the single source of truth for this.
//
// One-time cleanup: drop the old key so it doesn't linger in sessions
// that loaded the previous version of this file before this fix.
sessionStorage.removeItem("ollc_admin_sidebar_scroll");