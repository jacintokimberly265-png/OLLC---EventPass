import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { auth, signOut } from "./firebase-config.js";

protectAdminPage((userData) => {
  initSettings(userData);
});

function initSettings(userData) {
  const name = userData?.name || userData?.displayName || userData?.email?.split("@")[0] || "Admin";

  setText("adminNameLabel", name);
  setText("settingsAdminName", userData?.email || name);

  wireThemeSwitcher();
  wireLogout();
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
function wireLogout() {
  const logoutBtn = document.getElementById("logoutBtn");
  if (!logoutBtn) return;

  logoutBtn.addEventListener("click", async () => {
    try {
      await signOut(auth);
      window.location.href = "login.html";
    } catch (err) {
      console.error("Logout failed:", err);
      alert("Couldn't log out. Please try again.");
    }
  });
}

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------
function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}