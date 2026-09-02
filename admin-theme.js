(function () {
  var THEME_KEY = "ollc_admin_theme";

  function getStoredTheme() {
    try {
      return localStorage.getItem(THEME_KEY) || "light";
    } catch (error) {
      return "light";
    }
  }

  function applyTheme(theme) {
    var resolvedTheme = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", resolvedTheme);
    document.documentElement.style.colorScheme = resolvedTheme;
  }

  // Apply immediately, before body paints. This is the fallback when the
  // page does not have the tiny inline bootstrap script installed before the
  // stylesheet in the `<head>`.
  applyTheme(getStoredTheme());

  window.AdminTheme = {
    get: getStoredTheme,
    set: function (theme) {
      var resolvedTheme = theme === "dark" ? "dark" : "light";
      try {
        localStorage.setItem(THEME_KEY, resolvedTheme);
      } catch (error) {
        // Ignore storage failures (private mode / blocked access), but still
        // apply the current page theme so the UI remains consistent.
      }
      applyTheme(resolvedTheme);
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
try {
  sessionStorage.removeItem("ollc_admin_sidebar_scroll");
} catch (error) {
  // Ignore storage failures (private mode / blocked access) — this is
  // just cleanup, not required for the page to function correctly.
}