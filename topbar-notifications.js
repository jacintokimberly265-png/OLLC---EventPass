// topbar-notifications.js
//
// Powers the notifications bell shared across every admin page. Combines
// three live sources into one dropdown feed, newest first:
//
//   1. CAPACITY  — events at ≥90% capacity (always shown; this is a live
//      state, not a discrete event, so it isn't gated by read/unread).
//   2. REFUNDS   — tickets with status "issued" and a refundRequestedAt
//      set, i.e. awaiting admin approve/reject on the Registrations page.
//   3. SCAN ERRORS — scan_logs entries whose result means the scan did
//      NOT admit anyone (already used, void, not found, invalid QR,
//      server error) — successful admissions and time in/out toggles are
//      excluded on purpose, this is meant to flag problems.
//
// Unread tracking: the badge count only reflects REFUNDS/SCAN ERRORS
// newer than this admin's last-seen timestamp (stored on their own
// users/{uid} doc as admin_notif_seen_at, same pattern the student-facing
// notifications.js uses with last_notif_seen_at). CAPACITY items are a
// live status, not a one-time event, so they don't affect the unread
// count — they're always visible in the list but never contribute to the
// red badge number.
//
// Usage in any admin page's own script, once the page is confirmed to be
// an authorized admin (same spot as initSeasonCapacityWidget()). Pass the
// signed-in admin's uid (admin-guard.js's protectAdminPage now hands this
// to onReady as the second argument) so read-state is tracked per admin:
//
//   protectAdminPage((userData, uid) => {
//       initTopbarNotifications(uid);
//   });
//
// Call this exactly once per page load — it wires click listeners and
// opens several live Firestore onSnapshot listeners, so calling it twice
// double-binds the click handler (breaks the open/close toggle) and
// doubles every listener's read cost for the life of the page.
//
// Safe to call on pages that don't have these elements, or without a uid
// — it just no-ops / falls back to "everything unread this session".

import {
  db,
  doc,
  getDoc,
  updateDoc,
  serverTimestamp,
  collection,
  collectionGroup,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
} from "./firebase-config.js";

const NEAR_CAPACITY_THRESHOLD = 0.9;
const REFUND_LIMIT = 15;
const SCAN_ERROR_LIMIT = 15;
const MAX_LIST_ITEMS = 20; // combined cap across refunds + scan errors shown in the dropdown

// Age cutoffs — items older than this are hidden from the bell (the
// underlying data is NOT deleted, so scan_logs stays intact as an audit
// trail). Set to null to disable the cutoff for that source.
//
// Refunds default to null on purpose: a refund request is still awaiting
// admin action no matter how old it is, so hiding it could mean a
// customer never gets an answer. Set to e.g. 14 if you want it hidden too.
const SCAN_ERROR_MAX_AGE_DAYS = 14;
const REFUND_MAX_AGE_DAYS = null;

function cutoffDate(days) {
  return days == null ? null : new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

// Scan results that mean the scan did NOT admit the attendee — see
// scan-logs.js / scan-log-helpers.js for the full result vocabulary.
const FAILURE_RESULTS = ["already_used", "void", "not_found", "invalid_signature", "error"];

let capacityAlerts = [];
let refundItems = [];
let scanErrorItems = [];
let lastSeenAt = null; // Date, or null = treat everything as unread
let currentUid = null;

export function initTopbarNotifications(uid) {
  currentUid = uid || null;

  const wired = wireDropdownToggle();
  if (!wired) return; // this page has no bell markup — nothing else to do

  loadLastSeen().finally(() => {
    listenToCapacityAlerts();
    listenToRefundRequests();
    listenToScanErrors();
  });
}

// ---------------------------------------------------------------------
// DROPDOWN OPEN/CLOSE
// ---------------------------------------------------------------------
function wireDropdownToggle() {
  const btn = document.getElementById("notificationsBtn");
  const drop = document.getElementById("notificationsDropdown");
  if (!btn || !drop) return false;

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const isOpen = drop.classList.contains("show");
    closeDropdown(drop);
    if (!isOpen) {
      drop.classList.add("show");
      markAsSeen();
    }
  });

  document.addEventListener("click", () => closeDropdown(drop));

  return true;
}

function closeDropdown(drop) {
  drop.classList.remove("show");
}

// ---------------------------------------------------------------------
// READ STATE — per-admin, stored on their own users/{uid} doc so it
// doesn't collide with other admins' read state.
// ---------------------------------------------------------------------
async function loadLastSeen() {
  if (!currentUid) return; // no uid passed — fall back to "everything unread"

  try {
    const snap = await getDoc(doc(db, "users", currentUid));
    const seenTs = snap.exists() ? snap.data().admin_notif_seen_at : null;
    lastSeenAt = seenTs && seenTs.toDate ? seenTs.toDate() : null;
  } catch (err) {
    console.error("topbar-notifications: failed to load last-seen timestamp", err);
  }
}

async function markAsSeen() {
  renderBadge(); // clear the badge instantly, don't wait on the network

  if (!currentUid) return;

  lastSeenAt = new Date();
  try {
    await updateDoc(doc(db, "users", currentUid), {
      admin_notif_seen_at: serverTimestamp(),
    });
  } catch (err) {
    console.error("topbar-notifications: failed to save last-seen timestamp", err);
  }
}

// ---------------------------------------------------------------------
// SOURCE 1 — CAPACITY ALERTS (events at ≥90% full)
// ---------------------------------------------------------------------
function listenToCapacityAlerts() {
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
    (err) => console.error("topbar-notifications: capacity alerts failed", err)
  );
}

// ---------------------------------------------------------------------
// SOURCE 2 — REFUND REQUESTS (issued tickets awaiting approve/reject)
// ---------------------------------------------------------------------
function listenToRefundRequests() {
  const ticketsRef = collectionGroup(db, "tickets");
  const q = query(ticketsRef, where("status", "==", "issued"), orderBy("refundRequestedAt", "desc"), limit(REFUND_LIMIT));

  onSnapshot(
    q,
    (snap) => {
      refundItems = snap.docs
        .map((d) => d.data())
        .filter((t) => t.refundRequestedAt) // "issued" alone doesn't mean a refund was requested
        .map((t) => ({
          type: "refund",
          icon: "fa-rotate-left",
          iconColor: "#3b6ee0",
          title: `Refund requested — ${t.attendeeName || "Attendee"}`,
          sub: t.eventName || "Unknown event",
          ts: t.refundRequestedAt.toDate ? t.refundRequestedAt.toDate() : null,
        }));

      render();
    },
    (err) => {
      // Most likely a missing composite index (status + refundRequestedAt)
      // on first deploy — Firestore's error includes a direct console
      // link to create it. Fails closed (no refund items) rather than
      // breaking the rest of the bell.
      console.error("topbar-notifications: refund requests failed", err);
    }
  );
}

// ---------------------------------------------------------------------
// SOURCE 3 — FAILED / ERROR SCANS
// ---------------------------------------------------------------------
function listenToScanErrors() {
  const logsRef = collection(db, "scan_logs");
  const cutoff = cutoffDate(SCAN_ERROR_MAX_AGE_DAYS);

  // The range filter is on created_at, the same field as the orderBy, so
  // the existing (result, created_at desc) index still serves this query.
  const constraints = [where("result", "in", FAILURE_RESULTS)];
  if (cutoff) constraints.push(where("created_at", ">=", cutoff));
  constraints.push(orderBy("created_at", "desc"), limit(SCAN_ERROR_LIMIT));

  const q = query(logsRef, ...constraints);

  onSnapshot(
    q,
    (snap) => {
      scanErrorItems = snap.docs.map((d) => {
        const log = d.data();
        return {
          type: "scan_error",
          icon: "fa-triangle-exclamation",
          iconColor: "#e0345c",
          title: scanErrorLabel(log.result),
          sub: log.ticket_code ? `Ticket ${log.ticket_code}` : "Unknown ticket",
          ts: log.created_at && log.created_at.toDate ? log.created_at.toDate() : null,
        };
      });

      render();
    },
    (err) => console.error("topbar-notifications: scan errors failed", err)
  );
}

function scanErrorLabel(result) {
  const labels = {
    already_used: "Scan rejected — ticket already used",
    void: "Scan rejected — ticket voided",
    not_found: "Scan rejected — ticket not found",
    invalid_signature: "Scan rejected — invalid QR code",
    error: "Scan failed — server error",
  };
  return labels[result] || "Scan rejected";
}

// ---------------------------------------------------------------------
// RENDER — merges all three sources: capacity alerts first (always,
// unread-agnostic), then refunds + scan errors interleaved newest-first.
// ---------------------------------------------------------------------
function render() {
  renderBadge();

  const list = document.getElementById("notificationsList");
  if (!list) return;

  const scanCutoff = cutoffDate(SCAN_ERROR_MAX_AGE_DAYS);
  const refundCutoff = cutoffDate(REFUND_MAX_AGE_DAYS);

  const timedItems = [...refundItems, ...scanErrorItems]
    .filter((i) => i.ts)
    .filter((i) => {
      const cutoff = i.type === "refund" ? refundCutoff : scanCutoff;
      return !cutoff || i.ts >= cutoff;
    })
    .sort((a, b) => b.ts - a.ts)
    .slice(0, MAX_LIST_ITEMS);

  if (capacityAlerts.length === 0 && timedItems.length === 0) {
    list.innerHTML = `<p class="empty-row">No new notifications.</p>`;
    return;
  }

  const capacityHtml = capacityAlerts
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

  const timedHtml = timedItems
    .map((i) => {
      const isUnread = !lastSeenAt || i.ts > lastSeenAt;
      return `
      <div class="topbar-dropdown__item${isUnread ? " topbar-dropdown__item--unread" : ""}">
        <div class="topbar-dropdown__item-title">
          <i class="fa-solid ${i.icon}" style="color:${i.iconColor};"></i>
          ${escapeHtml(i.title)}
        </div>
        <div class="topbar-dropdown__item-sub">${escapeHtml(i.sub)} · ${formatRelativeTime(i.ts)}</div>
      </div>`;
    })
    .join("");

  list.innerHTML = capacityHtml + timedHtml;
}

function renderBadge() {
  const badge = document.getElementById("notificationsBadge");
  if (!badge) return;

  // Capacity alerts never count toward unread — they're a live status,
  // always visible, not a discrete thing to "catch up on".
  const scanCutoff = cutoffDate(SCAN_ERROR_MAX_AGE_DAYS);
  const refundCutoff = cutoffDate(REFUND_MAX_AGE_DAYS);

  const unreadCount = [...refundItems, ...scanErrorItems].filter((i) => {
    if (!i.ts) return false;
    const cutoff = i.type === "refund" ? refundCutoff : scanCutoff;
    if (cutoff && i.ts < cutoff) return false;
    return !lastSeenAt || i.ts > lastSeenAt;
  }).length;

  if (unreadCount > 0) {
    badge.textContent = unreadCount > 9 ? "9+" : String(unreadCount);
    badge.style.display = "flex";
  } else {
    badge.style.display = "none";
  }
}

// ---------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------
function formatRelativeTime(date) {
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