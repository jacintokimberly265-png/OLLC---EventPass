import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { auth, db, doc, setDoc } from "./firebase-config.js";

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
  // file, falling back to the email. Kept as a mutable variable (not
  // const) since wireNameEdit() below updates it in place on save.
  let accountName = userData?.name || userData?.displayName || userData?.email || "Admin";

  // Same cache key used by admin-guard.js.
  try {
    sessionStorage.setItem("adminDisplayName", sidebarName);
  } catch (error) {
    // Storage blocked/unavailable — sidebar label just won't be
    // pre-cached for the next page load.
  }

  setText("adminNameLabel", sidebarName);
  setText("settingsAdminName", accountName);

  wireThemeSwitcher();
  wireNameEdit(accountName);
}

// ---------------------------------------------------------------------------
// EDIT NAME — pencil icon toggles a small inline input + Save/Cancel.
// Only the "Account" panel's friendly display name changes here — the
// sidebar identity intentionally stays tied to email (see the comment on
// sidebarName above), so this never touches sessionStorage's
// 'adminDisplayName' or the #adminNameLabel sidebar element.
// ---------------------------------------------------------------------------
function wireNameEdit(initialName) {
  const displayEl = document.getElementById("settingsAdminName");
  const editWrap = document.getElementById("nameEditWrap");
  const input = document.getElementById("nameEditInput");
  const editBtn = document.getElementById("nameEditBtn");
  const saveBtn = document.getElementById("nameSaveBtn");
  const cancelBtn = document.getElementById("nameCancelBtn");
  if (!displayEl || !editWrap || !input || !editBtn || !saveBtn || !cancelBtn) return;

  function enterEditMode() {
    input.value = initialName === "Admin" ? "" : initialName;
    displayEl.style.display = "none";
    editWrap.style.display = "flex";
    editBtn.style.display = "none";
    input.focus();
  }

  function exitEditMode() {
    displayEl.style.display = "block";
    editWrap.style.display = "none";
    editBtn.style.display = "inline-flex";
  }

  editBtn.addEventListener("click", enterEditMode);
  cancelBtn.addEventListener("click", exitEditMode);

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveBtn.click();
    if (e.key === "Escape") exitEditMode();
  });

  saveBtn.addEventListener("click", async () => {
    const newName = input.value.trim();
    if (!newName) {
      input.focus();
      return;
    }

    const uid = auth.currentUser?.uid;
    if (!uid) return;

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";

    try {
      await setDoc(doc(db, "users", uid), { name: newName }, { merge: true });
      initialName = newName;
      displayEl.textContent = newName;
      exitEditMode();
    } catch (err) {
      console.error("Failed to save name:", err);
      alert("Couldn't save your name. Please try again.");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save";
    }
  });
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