import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  auth,
  db,
  collectionGroup,
  query,
  where,
  onSnapshot,
  doc,
  getDoc,
  updateDoc,
  serverTimestamp,
} from "./firebase-config.js";

// ---------------------------------------------------------------------------
// DATA MODEL NOTES
//
// Tickets (events/{eventId}/tickets/{ticketCode}) do NOT carry course/
// yearLevel/section — those live on users/{uid}. So every ticket here gets
// enriched with a lookup into its owner's profile, cached by uid so a
// student with multiple tickets only costs one profile read.
//
// TIME IN already exists — api/scan-ticket.js writes status:'used',
// scanned_at, scanned_by (snake_case) inside a transaction when staff scan
// a QR at the door. This page only READS that, never writes it, except for
// the manual "Check In" override below (for QR/scanner failures).
//
// TIME OUT does not exist anywhere yet. This page introduces time_out /
// time_out_by, written directly from here via updateDoc. This is safe
// under the existing firestore.rules: ticketStatusTransitionValid() only
// constrains the `status` field — leaving status untouched while adding
// time_out passes cleanly, no rules changes needed.
// ---------------------------------------------------------------------------

let checkedInTickets = [];   // status === 'used', enriched with profile data
let issuedTickets = [];      // status === 'issued', enriched (for manual check-in panel)
const userCache = new Map(); // uid -> user doc data | null

let filters = { event: "all", course: "all", year: "all", section: "all", search: "" };

protectAdminPage(() => {
  initSeasonCapacityWidget();
  initTopbarNotifications();
  initAttendance();
});

function initAttendance() {
  listenToTickets("used", (tickets) => {
    checkedInTickets = tickets;
    renderFilterOptions();
    renderStats();
    renderAttendanceTable();
  });

  listenToTickets("issued", (tickets) => {
    issuedTickets = tickets;
    renderNotCheckedInTable();
  });

  wireFilters();
  wireExport();
  wireToggle();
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

async function enrichWithProfiles(tickets) {
  const uids = [...new Set(tickets.map((t) => t.uid).filter(Boolean))];
  const missing = uids.filter((uid) => !userCache.has(uid));

  await Promise.all(
    missing.map(async (uid) => {
      try {
        const snap = await getDoc(doc(db, "users", uid));
        userCache.set(uid, snap.exists() ? snap.data() : null);
      } catch (err) {
        console.error("Failed to load profile for", uid, err);
        userCache.set(uid, null);
      }
    })
  );

  tickets.forEach((t) => {
    const user = userCache.get(t.uid) || {};
    t.attendeeName = user.name || t.attendeeName || "Unknown";
    t.attendeeEmail = user.email || t.attendeeEmail || "—";
    t.course = user.course || "";
    t.yearLevel = user.yearLevel ?? null;
    t.section = user.section || "";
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
  const unique = new Set(checkedInTickets.map((t) => t.uid)).size;

  setText("statCheckedIn", checkedInTickets.length.toLocaleString());
  setText("statOnSite", onSite.toLocaleString());
  setText("statCheckedOut", checkedOut.toLocaleString());
  setText("statUniqueAttendees", unique.toLocaleString());
}

// ---------------------------------------------------------------------------
// MAIN TABLE — checked-in attendees, Time In always present, Time Out
// shown once recorded, with a per-row action to record it.
// ---------------------------------------------------------------------------
function renderAttendanceTable() {
  const tbody = document.getElementById("attendanceTableBody");
  if (!tbody) return;

  const rows = applyFilters(checkedInTickets);

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:24px; color:#888;">No attendance records match.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((t) => attendanceRowHtml(t)).join("");

  rows.forEach((t) => {
    const btn = tbody.querySelector(`[data-timeout="${t.eventId}_${t.id}"]`);
    if (btn) {
      btn.addEventListener("click", () => markTimeOut(t.eventId, t.id, btn));
    }
  });
}

function attendanceRowHtml(t) {
  const courseSection = t.course ? `${t.course} ${t.yearLevel ?? "?"}-${t.section || "?"}` : "Unassigned";
  const timeIn = formatDateTime(t.scanned_at);
  const timeOut = formatDateTime(t.time_out);
  const isOnSite = !t.time_out;

  return `
    <tr>
      <td>${escapeHtml(t.attendeeName)}</td>
      <td>${escapeHtml(courseSection)}</td>
      <td>${escapeHtml(t.attendeeEmail)}</td>
      <td>${escapeHtml(t.eventName || "—")}</td>
      <td>${timeIn}</td>
      <td>${timeOut || "—"}</td>
      <td><span class="status-pill ${isOnSite ? "status-onsite" : "status-checkedout"}">${isOnSite ? "On-Site" : "Checked Out"}</span></td>
      <td>
        ${
          isOnSite
            ? `<div class="row-actions"><button title="Record Time Out" data-timeout="${t.eventId}_${t.id}"><i class="fa-solid fa-right-from-bracket"></i> Time Out</button></div>`
            : `<span style="color:#888; font-size:12.5px;">—</span>`
        }
      </td>
    </tr>
  `;
}

async function markTimeOut(eventId, ticketId, btn) {
  btn.disabled = true;
  try {
    await updateDoc(doc(db, "events", eventId, "tickets", ticketId), {
      time_out: serverTimestamp(),
      time_out_by: auth.currentUser?.uid || null,
    });
  } catch (err) {
    console.error("Failed to record time out:", err);
    alert("Couldn't record time out. Please try again.");
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// MANUAL CHECK-IN PANEL — for QR/scanner failures. Sets the same fields
// api/scan-ticket.js sets on a real scan (status/scanned_at/scanned_by),
// so a manually-checked-in attendee is indistinguishable from a scanned
// one afterward. Allowed under firestore.rules: isAdmin() + issued -> used
// is a valid ticketStatusTransitionValid() transition.
// ---------------------------------------------------------------------------
function renderNotCheckedInTable() {
  const tbody = document.getElementById("notCheckedInTableBody");
  if (!tbody) return;

  if (issuedTickets.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:#888;">Everyone with an issued ticket has been checked in.</td></tr>`;
    return;
  }

  tbody.innerHTML = issuedTickets
    .map((t) => {
      const courseSection = t.course ? `${t.course} ${t.yearLevel ?? "?"}-${t.section || "?"}` : "Unassigned";
      return `
        <tr>
          <td>${escapeHtml(t.attendeeName)}</td>
          <td>${escapeHtml(courseSection)}</td>
          <td>${escapeHtml(t.attendeeEmail)}</td>
          <td>${escapeHtml(t.eventName || "—")}</td>
          <td>
            <div class="row-actions">
              <button title="Manually check in" data-checkin="${t.eventId}_${t.id}"><i class="fa-solid fa-check"></i> Check In</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  issuedTickets.forEach((t) => {
    const btn = tbody.querySelector(`[data-checkin="${t.eventId}_${t.id}"]`);
    if (btn) {
      btn.addEventListener("click", () => markManualCheckIn(t.eventId, t.id, btn));
    }
  });
}

async function markManualCheckIn(eventId, ticketId, btn) {
  const confirmed = confirm("Manually check in this attendee? Use this only if their QR code couldn't be scanned.");
  if (!confirmed) return;

  btn.disabled = true;
  try {
    await updateDoc(doc(db, "events", eventId, "tickets", ticketId), {
      status: "used",
      scanned_at: serverTimestamp(),
      scanned_by: auth.currentUser?.uid || null,
    });
  } catch (err) {
    console.error("Failed to manually check in:", err);
    alert("Couldn't check in this attendee. Please try again.");
    btn.disabled = false;
  }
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
      : `<i class="fa-solid fa-chevron-down"></i> Show attendees not yet checked in (manual override)`;
  });
}

// ---------------------------------------------------------------------------
// CSV EXPORT — exports whatever the current filters show, so "Export CSV"
// after picking a Course/Year/Section produces exactly that section's
// spreadsheet, matching the folder-per-section structure this page mirrors.
// ---------------------------------------------------------------------------
function wireExport() {
  document.getElementById("exportCsvBtn")?.addEventListener("click", exportCsv);
}

function exportCsv() {
  const rows = applyFilters(checkedInTickets);

  if (rows.length === 0) {
    alert("No attendance records to export for the current filters.");
    return;
  }

  const header = ["Name", "Course & Section", "Email", "Event", "Time In", "Time Out"];
  const lines = [header.map(csvEscape).join(",")];

  rows.forEach((t) => {
    const courseSection = t.course ? `${t.course} ${t.yearLevel ?? "?"}-${t.section || "?"}` : "Unassigned";
    lines.push(
      [
        t.attendeeName,
        courseSection,
        t.attendeeEmail,
        t.eventName || "",
        formatDateTime(t.scanned_at) || "",
        formatDateTime(t.time_out) || "",
      ]
        .map(csvEscape)
        .join(",")
    );
  });

  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = buildExportFilename();
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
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