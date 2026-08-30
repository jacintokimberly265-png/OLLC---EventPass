import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";

protectAdminPage((userData) => {
  initSeasonCapacityWidget();
  initSettings(userData);
});

function initSettings(userData) {
  // Sidebar label — matches admin-guard.js's default on every other page
  // (always the full email), so this page doesn't overwrite the shared
  // cache with a different value.
  const sidebarName = userData?.email || "Admin";

  // "Account" panel below can still show a friendlier name if one's on
  // file, falling back to the email.
  const accountName = userData?.name || userData?.displayName || userData?.email || "Admin";

  // Same cache key used by admin-guard.js.
  sessionStorage.setItem("adminDisplayName", sidebarName);

  setText("adminNameLabel", sidebarName);
  setText("settingsAdminName", accountName);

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