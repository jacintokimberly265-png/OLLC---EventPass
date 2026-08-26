import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  db,
  collection,
  onSnapshot,
  query,
  orderBy,
  limit,
  getDocs,
} from "./firebase-config.js";
import { resultMeta, resolveAttendeeNames, getCachedAttendeeName } from "./scan-log-helpers.js";

protectAdminPage((userData) => {
  initScanLogsPage(userData);
  initSeasonCapacityWidget();
  initTopbarNotifications();
});

const PAGE_SIZE = 25;

let currentPageLimit = PAGE_SIZE;
let allLogs = [];
let currentFilter = "all";
let currentSearch = "";
let unsubscribeLogs = null;

let eventsMap = new Map(); // eventId -> { name, venue }
let usersMap = new Map();  // uid -> { name, email }

function initScanLogsPage() {
  loadEventsMap();
  loadUsersMap();
  wireFilterTabs();
  wireSearch();
  wireLoadMore();
  listenToScanLogs();
}

// ---------------------------------------------------------------------------
// LOOKUP MAPS — loaded once (not real-time) since event/staff names rarely
// change mid-session. Re-fetch by reloading the page if a name changes.
// ---------------------------------------------------------------------------
async function loadEventsMap() {
  try {
    const snap = await getDocs(collection(db, "events"));
    snap.docs.forEach((d) => {
      const data = d.data();
      eventsMap.set(d.id, { name: data.name || "Untitled Event", venue: data.venue || "" });
    });
    renderSeasonCapacity(snap.docs.map((d) => d.data()));
    renderTable();
  } catch (err) {
    console.error("Failed to load events for scan logs:", err);
  }
}

async function loadUsersMap() {
  try {
    const snap = await getDocs(collection(db, "users"));
    snap.docs.forEach((d) => {
      const data = d.data();
      usersMap.set(d.id, { name: data.name || null, email: data.email || null });
    });
    renderTable();
  } catch (err) {
    console.error("Failed to load users for scan logs:", err);
  }
}

// Mirrors renderSeasonCapacity in admin-dashboard.js so the sidebar ring
// isn't stuck on "Loading…" on this page.
function renderSeasonCapacity(events) {
  const totalCapacity = events.reduce((sum, e) => sum + (e.capacity || 0), 0);
  const totalRegistered = events.reduce((sum, e) => sum + (e.registeredCount || 0), 0);
  const pct = totalCapacity > 0 ? Math.min(100, Math.round((totalRegistered / totalCapacity) * 100)) : 0;

  const ring = document.getElementById("seasonCapacityRing");
  const detailLabel = document.getElementById("seasonCapacityDetail");

  if (ring) {
    ring.style.setProperty("--pct", `${pct}%`);
    ring.setAttribute("data-pct", pct);
  }
  if (detailLabel) {
    detailLabel.textContent = `${totalRegistered.toLocaleString()} of ${totalCapacity.toLocaleString()} seats filled`;
  }
}

// ---------------------------------------------------------------------------
// SCAN LOGS — real-time, capped at currentPageLimit. "Load more" bumps the
// limit and re-subscribes rather than using a cursor, so the list stays
// live (new scans still appear at the top) even after paging deeper.
// ---------------------------------------------------------------------------
function listenToScanLogs() {
  const logsRef = collection(db, "scan_logs");
  const q = query(logsRef, orderBy("created_at", "desc"), limit(currentPageLimit));

  if (unsubscribeLogs) unsubscribeLogs();

  unsubscribeLogs = onSnapshot(
    q,
    async (snap) => {
      allLogs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderTable();

      const loadMoreBtn = document.getElementById("loadMoreBtn");
      if (loadMoreBtn) {
        // If we got fewer docs than we asked for, we've hit the end.
        loadMoreBtn.style.display = snap.docs.length < currentPageLimit ? "none" : "inline-block";
      }

      await resolveAttendeeNames(allLogs);
      renderTable();
    },
    (err) => {
      console.error("Failed to load scan logs:", err);
      const tbody = document.getElementById("scanLogsTableBody");
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:#c0392b;">
          Couldn't load scan logs. Please refresh.
        </td></tr>`;
      }
    }
  );
}

function renderTable() {
  const tbody = document.getElementById("scanLogsTableBody");
  if (!tbody) return;

  let filtered = allLogs;

  if (currentFilter !== "all") {
    filtered = filtered.filter((log) => log.result === currentFilter);
  }

  if (currentSearch) {
    const s = currentSearch.toLowerCase();
    filtered = filtered.filter((log) => {
      const event = eventsMap.get(log.event_id);
      const staff = usersMap.get(log.scanned_by);
      const attendee = getCachedAttendeeName(log.event_id, log.ticket_code);
      return (
        (log.ticket_code || "").toLowerCase().includes(s) ||
        (event?.name || "").toLowerCase().includes(s) ||
        (staff?.name || staff?.email || "").toLowerCase().includes(s) ||
        (attendee || "").toLowerCase().includes(s)
      );
    });
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:#888;">
      No scan activity ${currentFilter !== "all" || currentSearch ? "matches your filters" : "yet"}.
    </td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((log) => scanLogRowHtml(log)).join("");
}

function scanLogRowHtml(log) {
  const meta = resultMeta(log.result);
  const event = eventsMap.get(log.event_id);
  const staff = usersMap.get(log.scanned_by);
  const attendee = getCachedAttendeeName(log.event_id, log.ticket_code);
  const time = log.created_at?.toDate ? formatDateTime(log.created_at.toDate()) : "—";

  return `
    <tr>
      <td>${time}</td>
      <td>${escapeHtml(event?.name || (log.event_id ? "Unknown Event" : "—"))}</td>
      <td><code>${escapeHtml(log.ticket_code || "—")}</code></td>
      <td>${escapeHtml(attendee || (log.ticket_code ? "—" : "—"))}</td>
      <td>${escapeHtml(staff?.name || staff?.email || (log.scanned_by ? "Unknown Staff" : "—"))}</td>
      <td><span class="status-pill ${meta.pillClass}">${meta.label}</span></td>
    </tr>
  `;
}

function wireFilterTabs() {
  const container = document.getElementById("resultFilterContainer");
  if (!container) return;

  container.addEventListener("click", (e) => {
    const chip = e.target.closest(".tag-chip");
    if (!chip) return;

    container.querySelectorAll(".tag-chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");

    currentFilter = chip.dataset.filter || "all";
    renderTable();
  });
}

function wireSearch() {
  const input = document.getElementById("scanLogSearchInput");
  if (!input) return;

  input.addEventListener("input", (e) => {
    currentSearch = e.target.value.trim();
    renderTable();
  });
}

function wireLoadMore() {
  const btn = document.getElementById("loadMoreBtn");
  if (!btn) return;

  btn.addEventListener("click", () => {
    currentPageLimit += PAGE_SIZE;
    listenToScanLogs();
  });
}

function formatDateTime(date) {
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}