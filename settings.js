import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";

protectAdminPage((userData) => {
  initSeasonCapacityWidget();
  initSettings(userData);
});

function initSettings(userData) {
  const name = userData?.name || userData?.displayName || userData?.email?.split("@")[0] || "Admin";

  // Same cache key used by admin-guard.js. This page can show a
  // different name (userData.name) than admin-guard.js's default
  // (email prefix), so cache whatever's actually on screen here.
  sessionStorage.setItem("adminDisplayName", name);

  setText("adminNameLabel", name);
  setText("settingsAdminName", userData?.email || name);

  wireThemeSwitcher();
}

// ---------------------------------------------------------------------------
// THEME
// ---------------------------------------------------------------------------
function wireThemeSwitcher() {
  const lightOption = document.getElementById("themeOptionLight");
  const darkOption = document.getElementById("themeOptionDark");
  if (!lightOption || !darkOption) return;

  function reflectActiveTheme() {
    const current = window.AdminTheme.get();
    lightOption.classList.toggle("active", current === "light");
    darkOption.classList.toggle("active", current === "dark");
  }

  lightOption.addEventListener("click", () => {
    window.AdminTheme.set("light");
    reflectActiveTheme();
  });

  darkOption.addEventListener("click", () => {
    window.AdminTheme.set("dark");
    reflectActiveTheme();
  });

  reflectActiveTheme();
}

// ---------------------------------------------------------------------------
// LOGOUT
// ---------------------------------------------------------------------------
// Handled by admin-guard.js's protectAdminPage() — it already wires up
// #logoutBtn (clears the cached sidebar name and signs out via
// admin-login.html). A second listener here used to redirect to
// login.html instead, which fired alongside it. Removed.

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------
function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}