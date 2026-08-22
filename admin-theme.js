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

// --- Preserve sidebar scroll position across page navigations ---
(function () {
  var STORAGE_KEY = "admin_sidebar_scroll";

  function restoreScroll() {
    var sidebar = document.querySelector(".sidebar__scroll");
    if (!sidebar) return;

    var saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved !== null) {
      sidebar.scrollTop = parseInt(saved, 10);
    }

    // Save scroll position whenever a sidebar link is clicked (before navigation)
    sidebar.addEventListener("click", function (e) {
      if (e.target.closest("a")) {
        sessionStorage.setItem(STORAGE_KEY, sidebar.scrollTop);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", restoreScroll);
  } else {
    restoreScroll();
  }
})();