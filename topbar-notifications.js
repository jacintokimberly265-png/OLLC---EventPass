// topbar-notifications.js
//
// Powers the notifications bell shared across every admin page:
//   - #notificationsBtn — badge = events at ≥90% capacity, shown in a
//                          dropdown list.
//
// The icon doesn't navigate on click — it toggles a small dropdown.
//
// Usage in any admin page's own script, once the page is confirmed to be
// an authorized admin (same spot as initSeasonCapacityWidget()):
//
//   import { initTopbarNotifications } from "./topbar-notifications.js";
//   initTopbarNotifications();
//
// Call this exactly once per page load — it wires click listeners and
// opens a live Firestore onSnapshot listener, so calling it twice double-
// binds the click handler (breaks the open/close toggle) and doubles the
// listener's read cost for the life of the page.
//
// Safe to call on pages that don't have these elements — it just no-ops.

import { db, collection, onSnapshot } from "./firebase-config.js";

const NEAR_CAPACITY_THRESHOLD = 0.9;

export function initTopbarNotifications() {
  wireDropdownToggles();
  initNotificationsBell();
}

// ---------------------------------------------------------------------
// DROPDOWN OPEN/CLOSE
// ---------------------------------------------------------------------
function wireDropdownToggles() {
  const pairs = [
    ["notificationsBtn", "notificationsDropdown"],
  ];

  let wired = false;

  pairs.forEach(([btnId, dropId]) => {
    const btn = document.getElementById(btnId);
    const drop = document.getElementById(dropId);
    if (!btn || !drop) return;

    wired = true;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const isOpen = drop.classList.contains("show");
      closeAllDropdowns();
      if (!isOpen) drop.classList.add("show");
    });
  });

  if (wired) {
    document.addEventListener("click", closeAllDropdowns);
  }
}

function closeAllDropdowns() {
  document.querySelectorAll(".topbar-dropdown.show").forEach((d) => d.classList.remove("show"));
}

// ---------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------
function setBadge(el, count) {
  if (!el) return;
  if (count > 0) {
    el.textContent = count > 9 ? "9+" : String(count);
    el.style.display = "flex";
  } else {
    el.style.display = "none";
  }
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// ---------------------------------------------------------------------
// BELL — events near capacity
// ---------------------------------------------------------------------
function initNotificationsBell() {
  const badge = document.getElementById("notificationsBadge");
  const list = document.getElementById("notificationsList");
  if (!badge && !list) return;

  onSnapshot(
    collection(db, "events"),
    (snap) => {
      const capacityAlerts = snap.docs
        .map((d) => d.data())
        .filter((e) => (e.capacity || 0) > 0)
        .map((e) => ({
          name: e.name || "Untitled event",
          capacity: e.capacity,
          registered: e.registeredCount || 0,
          pct: Math.round(((e.registeredCount || 0) / e.capacity) * 100),
        }))
        .filter((e) => e.pct / 100 >= NEAR_CAPACITY_THRESHOLD)
        .sort((a, b) => b.pct - a.pct)
        .slice(0, 5);

      setBadge(badge, capacityAlerts.length);

      if (!list) return;

      if (capacityAlerts.length === 0) {
        list.innerHTML = `<p class="empty-row">No new notifications.</p>`;
        return;
      }

      list.innerHTML = capacityAlerts
        .map(
          (a) => `
          <div class="topbar-dropdown__item">
            <div class="topbar-dropdown__item-title">
              <i class="fa-solid fa-triangle-exclamation" style="color:#d9a441;"></i>
              ${escapeHtml(a.name)}
            </div>
            <div class="topbar-dropdown__item-sub">${a.pct}% full (${a.registered}/${a.capacity})</div>
          </div>`
        )
        .join("");
    },
    (err) => console.error("topbar-notifications: events near-capacity failed", err)
  );
}