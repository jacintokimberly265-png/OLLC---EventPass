import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  auth,
  db,
  collection,
  collectionGroup,
  query,
  where,
  onSnapshot,
  doc,
  getDoc,
  getDocs,
  limit,
  writeBatch,
  serverTimestamp,
  arrayUnion,
  updateDoc,
} from "./firebase-config.js";

// ---------------------------------------------------------------------------
// DATA MODEL NOTES
//
// Tickets (events/{eventId}/tickets/{ticketCode}) do NOT carry course/
// yearLevel/section — those live on users/{uid}. So every ticket here gets
// enriched with a lookup into its owner's profile, cached by uid so a
// student with multiple tickets only costs one profile read.
//
// TIME IN / TIME OUT are both written exclusively by api/scan-ticket.js,
// which toggles a ticket's attendance state on every QR scan:
//   issued            -> first entry:   status becomes 'used', scanned_at set
//   used, no time_out -> leaving:       time_out/time_out_by set, time_out_count++
//   used, time_out set-> returning:     time_out/time_out_by cleared, scanned_at refreshed
// A student can leave & return at most MAX_TIME_OUTS times per event before
// further departures are rejected server-side. Every successful toggle is
// also appended to scanHistory: [{ type: 'time_in'|'time_out', at, by }],
// which is what the "View History" modal below reads from.
//
// This page is otherwise READ-ONLY — no manual check-in or time-out
// actions. Staff don't identify students by name/face on a dashboard;
// attendance is recorded by scanning, full stop. The one exception is the
// "Close Event" bulk action below: once a specific event is done, an
// admin can mark everyone still on-site as checked out in one go — this
// bypasses MAX_TIME_OUTS entirely (it's a forced closeout, not a "leave"),
// and is logged with a distinct scanHistory type ('event_closed') so it's
// never confused with a normal departure in the history modal.
//
// ATTENDANCE TRACKING TOGGLE (per event) ------------------------------------
// events/{eventId}.attendanceTrackingEnabled (boolean, default true when the
// field is absent — keeps every pre-existing event behaving exactly as
// before). Some events (e.g. a concert, a one-off public event) aren't
// meant to produce a student attendance record at all — they still use
// tickets/QR scanning to admit people, but scan-ticket.js should treat that
// scan as a plain single-use admission (issued -> used, no time-out toggle,
// no scanHistory) when this flag is false. That server-side behavior lives
// in api/scan-ticket.js, outside this file's scope.
//
// This file's job is just to keep those events out of the attendance
// picture: their tickets are filtered out of every table, stat, filter
// option, CSV export, and the Close Event list, since there's nothing
// meaningful to "attendance-track" or "close out" for them. Staff flip the
// flag from the "Manage Tracking" modal below, which writes directly to the
// event document.
// ---------------------------------------------------------------------------

let rawCheckedInTickets = []; // unfiltered status === 'used' tickets, straight from Firestore
let rawIssuedTickets = [];    // unfiltered status === 'issued' tickets
let checkedInTickets = [];    // rawCheckedInTickets minus tracking-disabled events, enriched with profile data
let issuedTickets = [];       // rawIssuedTickets minus tracking-disabled events, enriched
const userCache = new Map();  // uid -> user doc data | null

// eventId -> { id, name, attendanceTrackingEnabled }, sourced from the
// events collection itself (not derived from tickets) so an event with
// zero scans so far still shows up in the Manage Tracking modal.
let allEvents = [];
let eventTrackingMap = new Map(); // eventId -> boolean

let filters = { event: "all", course: "all", year: "all", section: "all", search: "" };

// Mirrors MAX_TIME_OUTS in api/scan-ticket.js — only used here for display
// (the "x/3 left" badge). If you change the limit there, update it here
// too; this file never enforces it, just shows it.
const MAX_TIME_OUTS = 3;

protectAdminPage((userData, uid) => {
  initSeasonCapacityWidget();
  initTopbarNotifications(uid);
  initAttendance();
});

function initAttendance() {
  listenToEvents((events) => {
    allEvents = events;
    eventTrackingMap = new Map(events.map((e) => [e.id, e.attendanceTrackingEnabled]));
    refreshDerivedTickets();
    renderTrackingModalList(); // no-op if the modal hasn't been opened yet
  });

  listenToTickets("used", (tickets) => {
    rawCheckedInTickets = tickets;
    refreshDerivedTickets();
  });

  listenToTickets("issued", (tickets) => {
    rawIssuedTickets = tickets;
    refreshDerivedTickets();
  });

  wireFilters();
  wireExport();
  wireToggle();
  wireCloseEvent();
  wireManageTracking();
}

// A ticket's event is tracked unless we've explicitly loaded that event's
// doc and found the flag set to false. Defaulting to "tracked" when the
// event hasn't loaded yet (or was deleted) means nothing silently
// disappears from the dashboard due to a load-order race.
function isEventTracked(eventId) {
  return eventTrackingMap.has(eventId) ? eventTrackingMap.get(eventId) !== false : true;
}

// Re-derives the filtered ticket lists from the raw Firestore data
// whenever either the tickets or the events collection changes, then
// re-renders everything downstream. Keeping the filter in one place here
// means renderAttendanceTable/renderStats/exportCsv/etc. never need to
// know about tracking at all — they just consume checkedInTickets/
// issuedTickets as before.
function refreshDerivedTickets() {
  checkedInTickets = rawCheckedInTickets.filter((t) => isEventTracked(t.eventId));
  issuedTickets = rawIssuedTickets.filter((t) => isEventTracked(t.eventId));

  renderFilterOptions();
  renderStats();
  renderAttendanceTable();
  renderNotCheckedInTable();
}

// ---------------------------------------------------------------------------
// LOAD + ENRICH
// ---------------------------------------------------------------------------
function listenToTickets(status, onReady) {
  const q = query(collectionGroup(db, "tickets"), where("status", "==", status));

  onSnapshot(
    q,
    async (snap) => {
      const raw = snap.docs.map((d) => ({
        id: d.id,
        eventId: d.ref.parent.parent.id,
        ...d.data(),
      }));

      await enrichWithProfiles(raw);

      // Base ordering by most recent scan — the alphabetical sort used for
      // display happens later, per-render, in sortByName() below. Keeping
      // this as the underlying order means anything that doesn't go
      // through sortByName still gets a sensible default order.
      raw.sort((a, b) => {
        const at = a.scanned_at?.toMillis ? a.scanned_at.toMillis() : 0;
        const bt = b.scanned_at?.toMillis ? b.scanned_at.toMillis() : 0;
        return bt - at;
      });

      onReady(raw);
    },
    (err) => {
      console.error(`Failed to load '${status}' tickets:`, err);
    }
  );
}

// Loads every event document (not just ones with tickets already scanned)
// so a brand-new event can be toggled off from the Manage Tracking modal
// before its first scan ever happens. Tolerant of either "eventName" or
// "name" as the title field, since this file only ever consumed the
// denormalized eventName already sitting on ticket docs and never read
// the event doc's own title field directly before now.
function listenToEvents(onReady) {
  onSnapshot(
    collection(db, "events"),
    (snap) => {
      const events = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: data.eventName || data.name || data.title || "Untitled Event",
          attendanceTrackingEnabled: data.attendanceTrackingEnabled !== false,
        };
      });
      onReady(events);
    },
    (err) => {
      console.error("Failed to load events:", err);
    }
  );
}

// Some tickets have a uid that no longer resolves to a real profile — most
// commonly because the buyer deleted their account and later signed up
// again with the same email, which gets a brand-new Firebase Auth uid.
// The old ticket still points at the orphaned uid, so a plain getDoc on it
// comes back empty. Rather than leaving those permanently "Unassigned",
// this falls back to matching by email whenever the uid lookup fails —
// whether uid was missing outright, or present but stale. Two separate
// caches (by uid, by email) since the same profile could otherwise be
// fetched/cached twice under two different keys.
const userByEmailCache = new Map(); // email (lowercased) -> user doc data | null

async function enrichWithProfiles(tickets) {
  const uids = [...new Set(tickets.map((t) => t.uid).filter(Boolean))];
  const missingUids = uids.filter((uid) => !userCache.has(uid));

  await Promise.all(
    missingUids.map(async (uid) => {
      try {
        const snap = await getDoc(doc(db, "users", uid));
        userCache.set(uid, snap.exists() ? snap.data() : null);
      } catch (err) {
        console.error("Failed to load profile for uid", uid, err);
        userCache.set(uid, null);
      }
    })
  );

  // Anything whose uid lookup came back empty (no uid at all, or a uid
  // that doesn't resolve to a real doc) gets a second chance via email.
  const needsEmailFallback = tickets.filter((t) => {
    const resolved = t.uid ? userCache.get(t.uid) : null;
    return !resolved && t.attendeeEmail;
  });

  const emails = [...new Set(needsEmailFallback.map((t) => t.attendeeEmail.toLowerCase()))];
  const missingEmails = emails.filter((email) => !userByEmailCache.has(email));

  await Promise.all(
    missingEmails.map(async (email) => {
      try {
        const q = query(collection(db, "users"), where("email", "==", email), limit(1));
        const snap = await getDocs(q);
        userByEmailCache.set(email, snap.empty ? null : snap.docs[0].data());
      } catch (err) {
        console.error("Failed to load profile for email", email, err);
        userByEmailCache.set(email, null);
      }
    })
  );

  tickets.forEach((t) => {
    const byUid = t.uid ? userCache.get(t.uid) : null;
    const byEmail = t.attendeeEmail ? userByEmailCache.get(t.attendeeEmail.toLowerCase()) : null;
    const user = byUid || byEmail || {};

    t.attendeeName = user.name || t.attendeeName || "Unknown";
    t.attendeeEmail = user.email || t.attendeeEmail || "—";
    t.course = user.course || "";
    t.yearLevel = user.yearLevel ?? null;
    t.section = user.section || "";
  });
}

// Alphabetical by attendee name, case-insensitive. "Unknown" entries
// (no matching user profile) sort to the end rather than cluttering the
// top of an alphabetical list under "U".
function sortByName(tickets) {
  return [...tickets].sort((a, b) => {
    const nameA = a.attendeeName || "";
    const nameB = b.attendeeName || "";
    if (nameA === "Unknown" && nameB !== "Unknown") return 1;
    if (nameB === "Unknown" && nameA !== "Unknown") return -1;
    return nameA.localeCompare(nameB, undefined, { sensitivity: "base" });
  });
}

// ---------------------------------------------------------------------------
// FILTER OPTIONS — derived dynamically from loaded data, not hardcoded,
// so this works no matter which courses/years/sections actually exist.
// Selection is preserved across re-renders (onSnapshot fires often).
// ---------------------------------------------------------------------------
function renderFilterOptions() {
  const events = [...new Map(checkedInTickets.map((t) => [t.eventId, t.eventName || "Untitled Event"])).entries()];
  const courses = [...new Set(checkedInTickets.map((t) => t.course).filter(Boolean))].sort();
  const years = [...new Set(checkedInTickets.map((t) => t.yearLevel).filter((v) => v != null))].sort((a, b) => a - b);
  const sections = [...new Set(checkedInTickets.map((t) => t.section).filter(Boolean))].sort();

  populateSelect("filterEventSelect", events.map(([id, name]) => ({ value: id, label: name })), "All Events");
  populateSelect("filterCourseSelect", courses.map((c) => ({ value: c, label: c })), "All Courses");
  populateSelect("filterYearSelect", years.map((y) => ({ value: String(y), label: `Year ${y}` })), "All Years");
  populateSelect("filterSectionSelect", sections.map((s) => ({ value: s, label: `Section ${s}` })), "All Sections");
}

function populateSelect(id, items, allLabel) {
  const el = document.getElementById(id);
  if (!el) return;

  const prevValue = el.value || "all";
  el.innerHTML =
    `<option value="all">${escapeHtml(allLabel)}</option>` +
    items.map((i) => `<option value="${escapeHtml(i.value)}">${escapeHtml(i.label)}</option>`).join("");

  el.value = [...el.options].some((o) => o.value === prevValue) ? prevValue : "all";
}

function wireFilters() {
  document.getElementById("filterEventSelect")?.addEventListener("change", (e) => {
    filters.event = e.target.value;
    renderAttendanceTable();
  });
  document.getElementById("filterCourseSelect")?.addEventListener("change", (e) => {
    filters.course = e.target.value;
    renderAttendanceTable();
  });
  document.getElementById("filterYearSelect")?.addEventListener("change", (e) => {
    filters.year = e.target.value;
    renderAttendanceTable();
  });
  document.getElementById("filterSectionSelect")?.addEventListener("change", (e) => {
    filters.section = e.target.value;
    renderAttendanceTable();
  });
  document.getElementById("attendanceSearchInput")?.addEventListener("input", (e) => {
    filters.search = e.target.value.trim().toLowerCase();
    renderAttendanceTable();
  });
}

function applyFilters(tickets) {
  return tickets.filter((t) => {
    if (filters.event !== "all" && t.eventId !== filters.event) return false;
    if (filters.course !== "all" && t.course !== filters.course) return false;
    if (filters.year !== "all" && String(t.yearLevel) !== filters.year) return false;
    if (filters.section !== "all" && t.section !== filters.section) return false;
    if (filters.search) {
      const haystack = `${t.attendeeName} ${t.attendeeEmail}`.toLowerCase();
      if (!haystack.includes(filters.search)) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// STATS
// ---------------------------------------------------------------------------
function renderStats() {
  const onSite = checkedInTickets.filter((t) => !t.time_out).length;
  const checkedOut = checkedInTickets.filter((t) => t.time_out).length;
  // Falls back to email as the identity key for tickets whose uid is
  // missing or orphaned (see enrichWithProfiles), so they don't collapse
  // into a single bucket and undercount unique attendees.
  const unique = new Set(checkedInTickets.map((t) => t.uid || t.attendeeEmail)).size;

  setText("statCheckedIn", checkedInTickets.length.toLocaleString());
  setText("statOnSite", onSite.toLocaleString());
  setText("statCheckedOut", checkedOut.toLocaleString());
  setText("statUniqueAttendees", unique.toLocaleString());
}

// ---------------------------------------------------------------------------
// MAIN TABLE — checked-in attendees, sorted alphabetically by name.
// Read-only: Time In and Time Out are both written exclusively by
// api/scan-ticket.js on QR scans (toggle logic — see the notes at the top
// of this file). No manual override button; staff record attendance by
// scanning, not by clicking a name on a screen.
// ---------------------------------------------------------------------------
function renderAttendanceTable() {
  const tbody = document.getElementById("attendanceTableBody");
  if (!tbody) return;

  const rows = sortByName(applyFilters(checkedInTickets));

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:24px; color:#888;">No attendance records match.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((t) => attendanceRowHtml(t)).join("");

  rows.forEach((t) => {
    const btn = tbody.querySelector(`[data-history="${t.eventId}_${t.id}"]`);
    if (btn) {
      btn.addEventListener("click", () => openHistoryModal(t));
    }
  });
}

function attendanceRowHtml(t) {
  const courseSection = t.course ? `${t.course} ${t.yearLevel ?? "?"}-${t.section || "?"}` : "Unassigned";
  const timeIn = formatDateTime(t.scanned_at);
  const timeOut = formatDateTime(t.time_out);
  const isOnSite = !t.time_out;
  const timesLeft = t.time_out_count || 0;
  const historyKey = `${t.eventId}_${t.id}`;

  return `
    <tr>
      <td>${escapeHtml(t.attendeeName)}</td>
      <td>${escapeHtml(courseSection)}</td>
      <td>${escapeHtml(t.attendeeEmail)}</td>
      <td>${escapeHtml(t.eventName || "—")}</td>
      <td>${timeIn}</td>
      <td>${timeOut || "—"}</td>
      <td>
        <span class="status-pill ${isOnSite ? "status-onsite" : "status-checkedout"}">${isOnSite ? "On-Site" : "Checked Out"}</span>
        <div style="font-size:11px; color:#888; margin-top:2px;">Left ${timesLeft}/${MAX_TIME_OUTS}</div>
      </td>
      <td>
        <button data-history="${escapeHtml(historyKey)}" style="background:none; border:1px solid #d8dce3; border-radius:6px; padding:4px 10px; font-size:12.5px; cursor:pointer; color:#3b6ee0;">
          <i class="fa-solid fa-clock-rotate-left"></i> View History
        </button>
      </td>
    </tr>
  `;
}

// ---------------------------------------------------------------------------
// SCAN HISTORY MODAL — shows the full in/out timeline for one ticket, read
// from its scanHistory array (written by api/scan-ticket.js on every
// successful toggle: { type: 'time_in'|'time_out', at, by }). Built with a
// single reusable overlay + inline styles rather than relying on CSS
// classes that may not exist in admin-style.css yet.
// ---------------------------------------------------------------------------
function ensureHistoryModal() {
  let overlay = document.getElementById("historyModalOverlay");
  if (overlay) return overlay;

  overlay = document.createElement("div");
  overlay.id = "historyModalOverlay";
  overlay.style.cssText = `
    position:fixed; inset:0; background:rgba(15,20,30,0.45);
    display:none; align-items:center; justify-content:center; z-index:9999;
  `;
  overlay.innerHTML = `
    <div id="historyModalBox" style="background:#fff; border-radius:12px; width:min(420px, 90vw); max-height:80vh; overflow:hidden; display:flex; flex-direction:column; box-shadow:0 12px 40px rgba(0,0,0,0.2);">
      <div style="display:flex; align-items:center; justify-content:space-between; padding:16px 20px; border-bottom:1px solid #eef0f4;">
        <div>
          <div id="historyModalName" style="font-weight:600; font-size:15px;"></div>
          <div id="historyModalSub" style="font-size:12.5px; color:#888;"></div>
        </div>
        <button id="historyModalClose" style="background:none; border:none; font-size:18px; cursor:pointer; color:#888;">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
      <div id="historyModalList" style="padding:12px 20px; overflow-y:auto;"></div>
    </div>
  `;

  document.body.appendChild(overlay);

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeHistoryModal();
  });
  overlay.querySelector("#historyModalClose").addEventListener("click", closeHistoryModal);

  return overlay;
}

function closeHistoryModal() {
  const overlay = document.getElementById("historyModalOverlay");
  if (overlay) overlay.style.display = "none";
}

// Bumped on every open; lets an in-flight staff-name fetch (see below)
// detect it's been superseded by a newer openHistoryModal() call and bail
// out instead of overwriting the modal with the wrong ticket's history.
let historyModalRequestId = 0;

// scanHistory entries only store the staff member's uid (`by`), not their
// name — resolved here via the same users/{uid} doc enrichWithProfiles()
// already reads for attendee profiles, and cached in the same `userCache`
// map (same collection, so no reason to keep a second cache). Only the
// uids missing from the cache are actually fetched.
async function resolveStaffNames(uids) {
  const missing = uids.filter((uid) => !userCache.has(uid));
  await Promise.all(
    missing.map(async (uid) => {
      try {
        const snap = await getDoc(doc(db, "users", uid));
        userCache.set(uid, snap.exists() ? snap.data() : null);
      } catch (err) {
        console.error("Failed to load staff profile for uid", uid, err);
        userCache.set(uid, null);
      }
    })
  );
}

function historyEntryHtml(entry, i) {
  const isTimeIn = entry.type === "time_in";
  const isClosed = entry.type === "event_closed";
  const label = isClosed ? "Event Closed" : isTimeIn ? (i === 0 ? "Entered" : "Returned") : "Left";
  const icon = isClosed ? "fa-door-closed" : isTimeIn ? "fa-right-to-bracket" : "fa-right-from-bracket";
  const color = isClosed ? "#6b7189" : isTimeIn ? "#1e8449" : "#c0392b";
  const time = entry.at?.toDate
    ? entry.at.toDate().toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : "—";
  const staffName = entry.by ? userCache.get(entry.by)?.name || "Unknown staff" : null;

  return `
    <div style="display:flex; align-items:center; gap:10px; padding:9px 0; border-bottom:1px solid #f2f3f6;">
      <span style="color:${color}; width:18px; text-align:center;"><i class="fa-solid ${icon}"></i></span>
      <div style="flex:1;">
        <div style="font-size:13px; font-weight:500;">${escapeHtml(label)}</div>
        <div style="font-size:11.5px; color:#888;">${escapeHtml(time)}${staffName ? ` · by ${escapeHtml(staffName)}` : ""}</div>
      </div>
    </div>
  `;
}

async function openHistoryModal(t) {
  const requestId = ++historyModalRequestId;

  const overlay = ensureHistoryModal();
  const nameEl = document.getElementById("historyModalName");
  const subEl = document.getElementById("historyModalSub");
  const listEl = document.getElementById("historyModalList");

  nameEl.textContent = t.attendeeName || "Unknown";
  subEl.textContent = `${t.eventName || "—"} · Left ${t.time_out_count || 0}/${MAX_TIME_OUTS} times`;

  const history = Array.isArray(t.scanHistory) ? [...t.scanHistory] : [];
  history.sort((a, b) => {
    const at = a.at?.toMillis ? a.at.toMillis() : 0;
    const bt = b.at?.toMillis ? b.at.toMillis() : 0;
    return at - bt; // oldest first, so the timeline reads top-to-bottom chronologically
  });

  overlay.style.display = "flex";

  if (history.length === 0) {
    listEl.innerHTML = `<p style="text-align:center; color:#888; padding:24px 0;">No scan history recorded yet.</p>`;
    return;
  }

  // Names load in a beat after the modal opens (one Firestore round trip
  // for any staff uid not already cached) — show the timeline immediately
  // without the "by" line, then fill it in once resolved, rather than
  // leaving the whole modal blank while waiting.
  listEl.innerHTML = history.map((entry, i) => historyEntryHtml(entry, i)).join("");

  const staffUids = [...new Set(history.map((entry) => entry.by).filter(Boolean))];
  if (staffUids.length === 0) return;

  await resolveStaffNames(staffUids);

  // A different row's "View History" may have been clicked while this
  // fetch was in flight — if so, this response is stale, don't render it.
  if (requestId !== historyModalRequestId) return;

  listEl.innerHTML = history.map((entry, i) => historyEntryHtml(entry, i)).join("");
}

// ---------------------------------------------------------------------------
// NOT YET CHECKED IN — read-only view of issued tickets that haven't been
// scanned in yet. No manual check-in action; attendance is recorded
// exclusively via QR scan (api/scan-ticket.js). Sorted alphabetically by
// name, same as the main table.
// ---------------------------------------------------------------------------
function renderNotCheckedInTable() {
  const tbody = document.getElementById("notCheckedInTableBody");
  if (!tbody) return;

  const rows = sortByName(issuedTickets);

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:#888;">Everyone with an issued ticket has been checked in.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((t) => {
      const courseSection = t.course ? `${t.course} ${t.yearLevel ?? "?"}-${t.section || "?"}` : "Unassigned";
      return `
        <tr>
          <td>${escapeHtml(t.attendeeName)}</td>
          <td>${escapeHtml(courseSection)}</td>
          <td>${escapeHtml(t.attendeeEmail)}</td>
          <td>${escapeHtml(t.eventName || "—")}</td>
          <td><span style="color:#888; font-size:12.5px;">Awaiting QR scan</span></td>
        </tr>
      `;
    })
    .join("");
}

function wireToggle() {
  const btn = document.getElementById("notCheckedInToggleBtn");
  const panel = document.getElementById("notCheckedInPanel");
  if (!btn || !panel) return;

  btn.addEventListener("click", () => {
    const isHidden = panel.style.display === "none";
    panel.style.display = isHidden ? "block" : "none";
    btn.innerHTML = isHidden
      ? `<i class="fa-solid fa-chevron-up"></i> Hide attendees not yet checked in`
      : `<i class="fa-solid fa-chevron-down"></i> Show attendees not yet checked in`;
  });
}

// ---------------------------------------------------------------------------
// CLOSE EVENT — bulk-checks-out everyone still on-site, one or more events
// at a time, bypassing MAX_TIME_OUTS. Independent of the page's Course/
// Year/Section/Event filter (that filter is just for browsing/exporting).
// Clicking the button opens a popup listing every TRACKED event with a
// checkbox and its live on-site count; the admin ticks whichever events
// are done and closes them all in a single batch. Tracking-disabled events
// are excluded here — there's no "on-site" concept for them since
// scan-ticket.js never sets time_out on their tickets in the first place.
// Logged with scanHistory type 'event_closed', not 'time_out', so it never
// reads as a normal departure in the history modal or counts against the
// student's leave limit.
// ---------------------------------------------------------------------------
function wireCloseEvent() {
  const btn = document.getElementById("closeEventBtn");
  if (!btn) return;
  btn.disabled = false;
  btn.addEventListener("click", openCloseEventModal);
}

function ensureCloseEventModal() {
  let overlay = document.getElementById("closeEventModalOverlay");
  if (overlay) return overlay;

  overlay = document.createElement("div");
  overlay.id = "closeEventModalOverlay";
  overlay.style.cssText = `
    position:fixed; inset:0; background:rgba(15,20,30,0.45);
    display:none; align-items:center; justify-content:center; z-index:9999;
  `;
  overlay.innerHTML = `
    <div id="closeEventModalBox" style="background:#fff; border-radius:12px; width:min(440px, 90vw); max-height:80vh; overflow:hidden; display:flex; flex-direction:column; box-shadow:0 12px 40px rgba(0,0,0,0.2);">
      <div style="display:flex; align-items:center; justify-content:space-between; padding:16px 20px; border-bottom:1px solid #eef0f4;">
        <div>
          <div style="font-weight:600; font-size:15px;">Close Events</div>
          <div style="font-size:12.5px; color:#888;">Select one or more events to mark everyone still on-site as checked out.</div>
        </div>
        <button id="closeEventModalClose" style="background:none; border:none; font-size:18px; cursor:pointer; color:#888;">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
      <div id="closeEventModalList" style="padding:8px 12px; overflow-y:auto;"></div>
      <div style="display:flex; align-items:center; justify-content:space-between; padding:14px 20px; border-top:1px solid #eef0f4;">
        <span id="closeEventSelectedCount" style="font-size:12.5px; color:#888;">0 selected</span>
        <button id="closeEventConfirmBtn" disabled
          style="background:#c0392b; color:#fff; border:none; border-radius:6px; padding:8px 16px; font-size:13px; cursor:pointer; opacity:0.5;">
          <i class="fa-solid fa-door-closed"></i> Close Selected
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeCloseEventModal();
  });
  overlay.querySelector("#closeEventModalClose").addEventListener("click", closeCloseEventModal);
  overlay.querySelector("#closeEventConfirmBtn").addEventListener("click", closeSelectedEvents);

  return overlay;
}

function closeCloseEventModal() {
  const overlay = document.getElementById("closeEventModalOverlay");
  if (overlay) overlay.style.display = "none";
}

// Groups currently-checked-in tickets by event, so the popup can show a
// live "N on-site" count per event rather than just a bare name list.
// checkedInTickets is already filtered to tracked events (see
// refreshDerivedTickets), so tracking-disabled events never appear here.
function getEventOnSiteSummary() {
  const map = new Map(); // eventId -> { eventId, eventName, onSite }

  checkedInTickets.forEach((t) => {
    if (!map.has(t.eventId)) {
      map.set(t.eventId, { eventId: t.eventId, eventName: t.eventName || "Untitled Event", onSite: 0 });
    }
    if (!t.time_out) {
      map.get(t.eventId).onSite += 1;
    }
  });

  return [...map.values()].sort((a, b) => b.onSite - a.onSite);
}

function openCloseEventModal() {
  ensureCloseEventModal();
  renderCloseEventModalList();
  document.getElementById("closeEventModalOverlay").style.display = "flex";
}

function renderCloseEventModalList() {
  const listEl = document.getElementById("closeEventModalList");
  if (!listEl) return;

  const summary = getEventOnSiteSummary();

  if (summary.length === 0) {
    listEl.innerHTML = `<p style="text-align:center; color:#888; padding:24px 0;">No checked-in tickets for any event yet.</p>`;
    updateCloseEventConfirmState();
    return;
  }

  listEl.innerHTML = summary
    .map(
      (e) => `
        <label style="display:flex; align-items:center; gap:10px; padding:10px 8px; border-bottom:1px solid #f2f3f6; cursor:${e.onSite === 0 ? "default" : "pointer"};">
          <input type="checkbox" class="close-event-checkbox" data-event-id="${escapeHtml(e.eventId)}" ${e.onSite === 0 ? "disabled" : ""}>
          <div style="flex:1;">
            <div style="font-size:13.5px; font-weight:500; ${e.onSite === 0 ? "color:#aaa;" : ""}">${escapeHtml(e.eventName)}</div>
            <div style="font-size:12px; color:#888;">${e.onSite === 0 ? "All checked out" : `${e.onSite} on-site`}</div>
          </div>
        </label>
      `
    )
    .join("");

  listEl.querySelectorAll(".close-event-checkbox").forEach((cb) => {
    cb.addEventListener("change", updateCloseEventConfirmState);
  });

  updateCloseEventConfirmState();
}

function getSelectedEventIds() {
  return [...document.querySelectorAll(".close-event-checkbox:checked")].map((cb) => cb.dataset.eventId);
}

function updateCloseEventConfirmState() {
  const countEl = document.getElementById("closeEventSelectedCount");
  const confirmBtn = document.getElementById("closeEventConfirmBtn");
  if (!countEl || !confirmBtn) return;

  const selected = getSelectedEventIds();
  countEl.textContent = `${selected.length} selected`;
  confirmBtn.disabled = selected.length === 0;
  confirmBtn.style.opacity = selected.length === 0 ? "0.5" : "1";
}

async function closeSelectedEvents() {
  const selectedEventIds = getSelectedEventIds();
  if (selectedEventIds.length === 0) return;

  const stillOnSite = checkedInTickets.filter((t) => selectedEventIds.includes(t.eventId) && !t.time_out);
  const eventNames = getEventOnSiteSummary()
    .filter((e) => selectedEventIds.includes(e.eventId))
    .map((e) => e.eventName);

  if (stillOnSite.length === 0) {
    alert("Everyone for the selected event(s) is already checked out.");
    return;
  }

  const confirmed = confirm(
    `Close ${selectedEventIds.length} event(s)?\n\n` +
    `${eventNames.join(", ")}\n\n` +
    `This will mark all ${stillOnSite.length} student(s) still on-site across these events as checked out — ` +
    `including anyone who already reached the ${MAX_TIME_OUTS}-leave limit. This cannot be undone from this button.`
  );
  if (!confirmed) return;

  const confirmBtn = document.getElementById("closeEventConfirmBtn");
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Closing…";
  }

  try {
    const batch = writeBatch(db);
    const staffId = auth.currentUser?.uid || null;

    stillOnSite.forEach((t) => {
      const ref = doc(db, "events", t.eventId, "tickets", t.id);
      batch.update(ref, {
        time_out: serverTimestamp(),
        time_out_by: staffId,
        scanHistory: arrayUnion({ type: "event_closed", at: new Date(), by: staffId }),
      });
    });

    await batch.commit();
    // checkedInTickets refreshes shortly via onSnapshot; re-render the
    // modal list now too so counts/checkboxes update immediately instead
    // of waiting on the next snapshot round-trip.
    renderCloseEventModalList();
  } catch (err) {
    console.error("Failed to close selected events:", err);
    alert("Couldn't close the selected events. Please try again.");
    renderCloseEventModalList();
  } finally {
    if (confirmBtn) {
      confirmBtn.innerHTML = `<i class="fa-solid fa-door-closed"></i> Close Selected`;
    }
  }
}

// ---------------------------------------------------------------------------
// MANAGE TRACKING — lets an admin flip attendanceTrackingEnabled per event
// directly from the Attendance page, per the professor's request: some
// events (e.g. a public concert) shouldn't produce a student attendance
// record at all, even though tickets/QR scanning still admit people at the
// door. This writes straight to the event document; api/scan-ticket.js is
// what actually reads the flag at scan time and decides whether to run the
// full time-in/time-out toggle logic or just a single-use admission.
//
// Lists ALL events (from allEvents, sourced from the events collection),
// not just ones with tickets scanned so far — an admin should be able to
// turn tracking off for a concert before its first scan ever happens.
// ---------------------------------------------------------------------------
function wireManageTracking() {
  const btn = document.getElementById("manageTrackingBtn");
  if (!btn) return;
  btn.addEventListener("click", openTrackingModal);
}

function ensureTrackingModal() {
  let overlay = document.getElementById("trackingModalOverlay");
  if (overlay) return overlay;

  overlay = document.createElement("div");
  overlay.id = "trackingModalOverlay";
  overlay.style.cssText = `
    position:fixed; inset:0; background:rgba(15,20,30,0.45);
    display:none; align-items:center; justify-content:center; z-index:9999;
  `;
  overlay.innerHTML = `
    <div id="trackingModalBox" style="background:#fff; border-radius:12px; width:min(460px, 90vw); max-height:80vh; overflow:hidden; display:flex; flex-direction:column; box-shadow:0 12px 40px rgba(0,0,0,0.2);">
      <div style="display:flex; align-items:center; justify-content:space-between; padding:16px 20px; border-bottom:1px solid #eef0f4;">
        <div>
          <div style="font-weight:600; font-size:15px;">Manage Attendance Tracking</div>
          <div style="font-size:12.5px; color:#888; max-width:340px;">Turn tracking off for events that shouldn't produce a student attendance record (e.g. a public concert). Tickets still work for entry either way.</div>
        </div>
        <button id="trackingModalClose" style="background:none; border:none; font-size:18px; cursor:pointer; color:#888; flex-shrink:0;">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
      <div id="trackingModalList" style="padding:8px 12px; overflow-y:auto;"></div>
    </div>
  `;

  document.body.appendChild(overlay);

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeTrackingModal();
  });
  overlay.querySelector("#trackingModalClose").addEventListener("click", closeTrackingModal);

  return overlay;
}

function closeTrackingModal() {
  const overlay = document.getElementById("trackingModalOverlay");
  if (overlay) overlay.style.display = "none";
}

function openTrackingModal() {
  ensureTrackingModal();
  renderTrackingModalList();
  document.getElementById("trackingModalOverlay").style.display = "flex";
}

function renderTrackingModalList() {
  const listEl = document.getElementById("trackingModalList");
  if (!listEl) return; // modal not open yet — nothing to update

  if (allEvents.length === 0) {
    listEl.innerHTML = `<p style="text-align:center; color:#888; padding:24px 0;">No events found.</p>`;
    return;
  }

  const sorted = [...allEvents].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

  listEl.innerHTML = sorted
    .map((e) => {
      const isOn = e.attendanceTrackingEnabled;
      return `
        <label style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:11px 8px; border-bottom:1px solid #f2f3f6; cursor:pointer;">
          <div style="flex:1; min-width:0;">
            <div style="font-size:13.5px; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(e.name)}</div>
            <div style="font-size:12px; color:${isOn ? "#0a9d63" : "#888"};">${isOn ? "Tracking attendance" : "Not tracked — entry only"}</div>
          </div>
          <input type="checkbox" class="tracking-toggle-checkbox" data-event-id="${escapeHtml(e.id)}" ${isOn ? "checked" : ""}>
        </label>
      `;
    })
    .join("");

  listEl.querySelectorAll(".tracking-toggle-checkbox").forEach((cb) => {
    cb.addEventListener("change", (ev) => {
      toggleEventTracking(ev.target.dataset.eventId, ev.target.checked, ev.target);
    });
  });
}

async function toggleEventTracking(eventId, enabled, checkboxEl) {
  if (checkboxEl) checkboxEl.disabled = true;
  try {
    await updateDoc(doc(db, "events", eventId), { attendanceTrackingEnabled: enabled });
    // allEvents/eventTrackingMap refresh shortly via the events onSnapshot
    // listener; re-render now too so the label text flips immediately
    // instead of waiting on the round-trip.
    const evt = allEvents.find((e) => e.id === eventId);
    if (evt) evt.attendanceTrackingEnabled = enabled;
    renderTrackingModalList();
  } catch (err) {
    console.error("Failed to update attendance tracking for event", eventId, err);
    alert("Couldn't update attendance tracking for that event. Please try again.");
    if (checkboxEl) checkboxEl.checked = !enabled; // revert the visible toggle
  } finally {
    if (checkboxEl) checkboxEl.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// CSV EXPORT — exports whatever the current filters show, alphabetically
// by name (matching the on-screen table), so "Export CSV" after picking a
// Course/Year/Section produces exactly that section's spreadsheet, matching
// the folder-per-section structure this page mirrors.
// ---------------------------------------------------------------------------
function wireExport() {
  document.getElementById("exportCsvBtn")?.addEventListener("click", exportCsv);
}

function exportCsv() {
  const rows = sortByName(applyFilters(checkedInTickets));

  if (rows.length === 0) {
    alert("No attendance records to export for the current filters.");
    return;
  }

  // Checked-in count by event, for the chart.
  const countByEvent = new Map();
  rows.forEach((t) => {
    const name = t.eventName || "Unknown event";
    countByEvent.set(name, (countByEvent.get(name) || 0) + 1);
  });
  const topEvents = [...countByEvent.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);

  const reportRows = rows.map((t) => ({
    name: t.attendeeName || "",
    courseSection: t.course ? `${t.course} ${t.yearLevel ?? "?"}-${t.section || "?"}` : "Unassigned",
    email: t.attendeeEmail || "",
    event: t.eventName || "",
    timeIn: t.scanned_at?.toDate ? t.scanned_at.toDate() : null,
    timeOut: t.time_out?.toDate ? t.time_out.toDate() : null,
  }));

  window.exportFormalReport({
    filename: buildExportFilename().replace(/\.csv$/i, ""),
    title: "Attendance Report",
    subtitle: "OLLC EventPass — Admin",
    summary: [
      { label: "TOTAL CHECKED IN", value: document.getElementById("statCheckedIn")?.textContent || "—" },
      { label: "CURRENTLY ON-SITE", value: document.getElementById("statOnSite")?.textContent || "—" },
      { label: "CHECKED OUT", value: document.getElementById("statCheckedOut")?.textContent || "—" },
      { label: "UNIQUE ATTENDEES", value: document.getElementById("statUniqueAttendees")?.textContent || "—" },
    ],
    chart: topEvents.length
      ? {
          type: "bar",
          title: "Checked In by Event",
          labels: topEvents.map(([name]) => name),
          data: topEvents.map(([, count]) => count),
          label: "Attendees",
        }
      : null,
    columns: [
      { header: "Name", key: "name", width: 22 },
      { header: "Course & Section", key: "courseSection", width: 20 },
      { header: "Email", key: "email", width: 26 },
      { header: "Event", key: "event", width: 24 },
      { header: "Time In", key: "timeIn", width: 20, format: "date" },
      { header: "Time Out", key: "timeOut", width: 20, format: "date" },
    ],
    rows: reportRows,
  });
}

function buildExportFilename() {
  const parts = ["attendance"];
  if (filters.course !== "all") parts.push(filters.course);
  if (filters.year !== "all") parts.push(`Yr${filters.year}`);
  if (filters.section !== "all") parts.push(`Sec${filters.section}`);
  return `${parts.join("_")}.csv`;
}

function csvEscape(value) {
  const s = String(value ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------
function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function formatDateTime(timestamp) {
  if (!timestamp || !timestamp.toDate) return "";
  return timestamp.toDate().toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}