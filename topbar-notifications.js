// topbar-notifications.js
//
// Powers the two topbar icons shared across every admin page:
//   - #messagesBtn  — badge = count of open support message threads,
//                      dropdown previews the most recent ones.
//   - #notificationsBtn — badge = open messages + events at ≥90% capacity,
//                      combined into one dropdown list.
//
// Neither icon navigates on click anymore — both toggle a small dropdown.
// The dropdown's own "View All" link (messages) is the only way to
// actually navigate to messages.html.
//
// Usage in any admin page's own script, once the page is confirmed to be
// an authorized admin (same spot as initSeasonCapacityWidget()):
//
//   import { initTopbarNotifications } from "./topbar-notifications.js";
//   initTopbarNotifications();
//
// Safe to call on pages that don't have these elements — it just no-ops.

import { db, collection, query, where, orderBy, limit, onSnapshot } from "./firebase-config.js";

const NEAR_CAPACITY_THRESHOLD = 0.9;

export function initTopbarNotifications() {
  wireDropdownToggles();
  initMessagesDropdown();
  initNotificationsBell();
}

// ---------------------------------------------------------------------
// DROPDOWN OPEN/CLOSE
// ---------------------------------------------------------------------
function wireDropdownToggles() {
  const pairs = [
    ["notificationsBtn", "notificationsDropdown"],
    ["messagesBtn", "messagesDropdown"],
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

function timeAgo(date) {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// ---------------------------------------------------------------------
// MESSAGES ICON — open support threads
// ---------------------------------------------------------------------
function initMessagesDropdown() {
  const badge = document.getElementById("messagesBadge");
  const list = document.getElementById("messagesList");
  if (!badge && !list) return;

  const q = query(
    collection(db, "messages"),
    where("status", "==", "open"),
    orderBy("lastMessageAt", "desc"),
    limit(5)
  );

  onSnapshot(
    q,
    (snap) => {
      const threads = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setBadge(badge, threads.length);

      if (!list) return;
      if (threads.length === 0) {
        list.innerHTML = `<p class="empty-row">No open messages.</p>`;
        return;
      }
      list.innerHTML = threads
        .map((t) => {
          const time = t.lastMessageAt?.toDate ? timeAgo(t.lastMessageAt.toDate()) : "";
          return `
            <div class="topbar-dropdown__item">
              <div class="topbar-dropdown__item-title">${escapeHtml(t.name || "Unknown")}</div>
              <div class="topbar-dropdown__item-sub">${escapeHtml(t.subject || "")}</div>
              ${time ? `<div class="topbar-dropdown__item-time">${time}</div>` : ""}
            </div>`;
        })
        .join("");
    },
    (err) => console.error("topbar-notifications: failed to load messages", err)
  );
}

// ---------------------------------------------------------------------
// BELL — open messages + events near capacity, combined
// ---------------------------------------------------------------------
function initNotificationsBell() {
  const badge = document.getElementById("notificationsBadge");
  const list = document.getElementById("notificationsList");
  if (!badge && !list) return;

  let openMessagesCount = 0;
  let capacityAlerts = [];

  function render() {
    const total = openMessagesCount + capacityAlerts.length;
    setBadge(badge, total);
    if (!list) return;

    const items = [];

    if (openMessagesCount > 0) {
      items.push(`
        <div class="topbar-dropdown__item">
          <div class="topbar-dropdown__item-title">
            <i class="fa-solid fa-envelope" style="color:#e30b5c;"></i>
            ${openMessagesCount} open support message${openMessagesCount === 1 ? "" : "s"}
          </div>
          <div class="topbar-dropdown__item-sub">Awaiting a reply</div>
        </div>`);
    }

    capacityAlerts.forEach((a) => {
      items.push(`
        <div class="topbar-dropdown__item">
          <div class="topbar-dropdown__item-title">
            <i class="fa-solid fa-triangle-exclamation" style="color:#d9a441;"></i>
            ${escapeHtml(a.name)}
          </div>
          <div class="topbar-dropdown__item-sub">${a.pct}% full (${a.registered}/${a.capacity})</div>
        </div>`);
    });

    list.innerHTML = items.length ? items.join("") : `<p class="empty-row">No new notifications.</p>`;
  }

  onSnapshot(
    query(collection(db, "messages"), where("status", "==", "open")),
    (snap) => {
      openMessagesCount = snap.size;
      render();
    },
    (err) => console.error("topbar-notifications: messages count failed", err)
  );

  onSnapshot(
    collection(db, "events"),
    (snap) => {
      capacityAlerts = snap.docs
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
      render();
    },
    (err) => console.error("topbar-notifications: events near-capacity failed", err)
  );
}