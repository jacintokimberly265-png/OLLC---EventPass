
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