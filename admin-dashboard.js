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
  where,
  limit,
  getDocs,
  doc,
  deleteDoc,
  getCountFromServer,
} from "./firebase-config.js";
import { showConfirmModal, showAlertModal } from "./admin-confirm-modal.js";
import { resultMeta, resolveAttendeeNames, getCachedAttendeeName } from "./scan-log-helpers.js";

protectAdminPage((userData, uid) => {
  initAdminDashboard(userData);
  initTopbarNotifications(uid);
});

const STATUS_META = {
  ongoing: { label: "Ongoing", pillClass: "status-ongoing" },
  upcoming: { label: "Upcoming", pillClass: "status-upcoming" },
  draft: { label: "Draft", pillClass: "status-draft" },
  closed: { label: "Closed", pillClass: "status-closed" },
};

const ACTIVITY_META = {
  added: { icon: "fa-user-plus", colorClass: "icon-teal", verb: "added" },
  edited: { icon: "fa-pen", colorClass: "icon-navy", verb: "edited" },
  archived: { icon: "fa-box-archive", colorClass: "icon-amber", verb: "archived" },
  restored: { icon: "fa-rotate-left", colorClass: "icon-teal", verb: "restored" },
  deleted: { icon: "fa-trash", colorClass: "icon-crimson", verb: "deleted" },
};

let allEvents = [];
let currentFilter = "all";
let currentSearch = "";

function getDisplayStatus(event) {
  if (event.status === "ongoing" || event.status === "active") return "ongoing";
  if (event.status === "draft" || event.status === "closed") return event.status;
  if (!event.eventDate) return "upcoming";

  const startDate = event.eventDate?.toDate
    ? event.eventDate.toDate()
    : new Date(event.eventDate);
  return !isNaN(startDate) && new Date() >= startDate ? "ongoing" : "upcoming";
}

function initAdminDashboard(userData) {
  listenToEvents();
  listenToRecentActivity();
  listenToScanActivity();
  loadRegisteredStudentsCount();
  wireFilterTabs();
  wireSearch();
  wireEventViewModal();
  initSeasonCapacityWidget();
}

// ---------------------------------------------------------------------------
// EVENTS — real-time listener so registeredCount / status changes made
// elsewhere (or directly in Firestore Console) reflect here immediately.
// ---------------------------------------------------------------------------
function listenToEvents() {
  const eventsRef = collection(db, "events");
  const q = query(eventsRef, orderBy("eventDate", "asc"));

  onSnapshot(
    q,
    (snap) => {
      allEvents = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderStatCards(allEvents);
      renderEventsTable();
      renderVenueCapacity(allEvents);
    },
    (err) => {
      console.error("Failed to load events:", err);
      const tbody = document.getElementById("eventsTableBody");
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:#c0392b;">
          Couldn't load events. Please refresh.
        </td></tr>`;
      }
    }
  );
}

function renderStatCards(events) {
  const ongoingEvents = events.filter((e) => getDisplayStatus(e) === "ongoing");
  const totalRegistered = events.reduce((sum, e) => sum + (e.registeredCount || 0), 0);
  const venueSet = new Set(events.map((e) => e.venue).filter(Boolean));

  const venueTotals = getVenueTotals(events);
  const nearCapacityCount = venueTotals.filter(
    (v) => v.capacity > 0 && v.registered / v.capacity >= 0.9
  ).length;

  setText("statActiveEvents", ongoingEvents.length);
  setText("statTicketsIssued", totalRegistered.toLocaleString());
  setText("statVenuesInUse", venueSet.size);

  const upcomingCount = events.filter((e) => getDisplayStatus(e) === "upcoming").length;
  setText(
    "trendActiveEvents",
    upcomingCount > 0 ? `${upcomingCount} upcoming` : "No Active Events"
  );
  setText("trendTicketsIssued", "");
  setText(
    "trendVenuesInUse",
    nearCapacityCount > 0 ? `${nearCapacityCount} near capacity` : "All clear"
  );
}

async function loadRegisteredStudentsCount() {
  try {
    const usersRef = collection(db, "users");
    const q = query(usersRef, where("role", "==", "attendee"));
    const snap = await getDocs(q);
    setText("statRegisteredStudents", snap.size.toLocaleString());
  } catch (err) {
    console.error("Failed to load student count:", err);
    setText("statRegisteredStudents", "—");
  }
}

// ---------------------------------------------------------------------------
// EVENTS TABLE — filter + search applied client-side against allEvents
// ---------------------------------------------------------------------------
function renderEventsTable() {
  const tbody = document.getElementById("eventsTableBody");
  if (!tbody) return;

  let filtered = allEvents;

  if (currentFilter !== "all") {
    filtered = filtered.filter((e) => getDisplayStatus(e) === currentFilter);
  }

  if (currentSearch) {
    const s = currentSearch.toLowerCase();
    filtered = filtered.filter((e) => (e.name || "").toLowerCase().includes(s));
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:#888;">
      No events match.
    </td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((event) => eventRowHtml(event)).join("");

  filtered.forEach((event) => {
    const editBtn = tbody.querySelector(`[data-edit="${event.id}"]`);
    const viewBtn = tbody.querySelector(`[data-view="${event.id}"]`);
    const deleteBtn = tbody.querySelector(`[data-delete="${event.id}"]`);

    if (editBtn) {
      editBtn.addEventListener("click", () => {
        window.location.href = `add-new-event.html?id=${event.id}`;
      });
    }
    if (viewBtn) {
      viewBtn.addEventListener("click", () => {
        openEventViewModal(event);
      });
    }
    if (deleteBtn) {
      deleteBtn.addEventListener("click", () => deleteEventFromTable(event));
    }
  });
}

// Deletes an event from the dashboard table. Blocked while the event still has
// active tickets (issued or checked in): deleting it would leave paid tickets
// pointing at an event that no longer exists, and would NOT refund anyone.
// Tickets that were refunded/cancelled (void) don't count. The table updates
// on its own because it is driven by a live Firestore listener.
async function deleteEventFromTable(event) {
  const name = event.name || "this event";
  try {
    const countSnap = await getCountFromServer(
      query(collection(db, "events", event.id, "tickets"), where("status", "in", ["issued", "used"]))
    );
    const activeTickets = countSnap.data().count;

    if (activeTickets > 0) {
      await showAlertModal(
        `"${name}" has ${activeTickets} active ticket${activeTickets === 1 ? "" : "s"}, so it can't be deleted. ` +
        `Tickets that were already issued must be refunded or cancelled first.`
      );
      return;
    }

    const confirmed = await showConfirmModal(`Delete "${name}"? This can't be undone.`, { confirmLabel: "Delete" });
    if (!confirmed) return;

    await deleteDoc(doc(db, "events", event.id));
  } catch (err) {
    console.error("Failed to delete event:", err);
    await showAlertModal("Couldn't delete this event — please try again.");
  }
}

function eventRowHtml(event) {
  const displayStatus = getDisplayStatus(event);
  const status = STATUS_META[displayStatus] || { label: displayStatus || "Unknown", pillClass: "" };
  const registered = event.registeredCount || 0;
  const capacity = event.capacity || 0;
  const dateStr = formatEventDate(event.eventDate);
  const thumb = event.image ? event.image : "";

  return `
    <tr>
      <td>
        <div class="event-cell">
          <div class="event-thumb" style="background-image:url('${escapeHtml(thumb)}')"></div>
          <div>
            <div class="title">${escapeHtml(event.name || "Untitled Event")}</div>
            <div class="venue">${escapeHtml(event.venue || "—")}</div>
          </div>
        </div>
      </td>
      <td>${dateStr}</td>
      <td>${registered} / ${capacity}</td>
      <td><span class="status-pill ${status.pillClass}">${status.label}</span></td>
      <td>
        <div class="row-actions">
          <button title="Edit" data-edit="${event.id}"><i class="fa-solid fa-pen"></i></button>
          <button title="View" data-view="${event.id}"><i class="fa-solid fa-eye"></i></button>
          <button title="Delete" class="danger" data-delete="${event.id}"><i class="fa-solid fa-trash"></i></button>
        </div>
      </td>
    </tr>
  `;
}

function wireFilterTabs() {
  const container = document.getElementById("tagFilterContainer");
  if (!container) return;

  container.addEventListener("click", (e) => {
    const chip = e.target.closest(".tag-chip");
    if (!chip) return;

    container.querySelectorAll(".tag-chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");

    currentFilter = chip.dataset.filter || "all";
    renderEventsTable();
  });
}

function wireSearch() {
  const input = document.getElementById("eventSearchInput");
  if (!input) return;

  input.addEventListener("input", (e) => {
    currentSearch = e.target.value.trim();
    renderEventsTable();
  });
}

// ---------------------------------------------------------------------------
// EVENT QUICK-VIEW MODAL — read-only preview triggered by the table's
// "View" (eye) button. No navigation away from the dashboard.
// ---------------------------------------------------------------------------
function wireEventViewModal() {
  const modal = document.getElementById("eventViewModal");
  const closeBtn = document.getElementById("eventViewModalClose");

  if (closeBtn) {
    closeBtn.addEventListener("click", closeEventViewModal);
  }

  if (modal) {
    modal.addEventListener("click", (e) => {
      // Only close when the backdrop itself is clicked, not the modal box.
      if (e.target === modal) closeEventViewModal();
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeEventViewModal();
  });
}

function openEventViewModal(event) {
  const modal = document.getElementById("eventViewModal");
  if (!modal) return;

  const status = STATUS_META[event.status] || { label: event.status || "Unknown", pillClass: "" };
  const thumb = event.image ? event.image : "";

  const thumbEl = document.getElementById("eventViewThumb");
  if (thumbEl) thumbEl.style.backgroundImage = thumb ? `url('${thumb}')` : "";

  setText("eventViewName", event.name || "Untitled Event");

  const statusEl = document.getElementById("eventViewStatus");
  if (statusEl) {
    statusEl.textContent = status.label;
    statusEl.className = `status-pill ${status.pillClass}`;
  }

  setText("eventViewVenue", event.venue || "—");
  setText("eventViewDate", formatEventDate(event.eventDate));
  setText("eventViewRegistered", `${event.registeredCount || 0} / ${event.capacity || 0}`);

  modal.classList.add("show");
}

function closeEventViewModal() {
  const modal = document.getElementById("eventViewModal");
  if (modal) modal.classList.remove("show");
}

// ---------------------------------------------------------------------------
// VENUE CAPACITY — no venues collection exists yet, so totals are derived
// by grouping events by their venue string and summing capacity/registeredCount.
// ---------------------------------------------------------------------------
function getVenueTotals(events) {
  const map = new Map();

  events.forEach((e) => {
    const venue = e.venue || "Unassigned";
    if (!map.has(venue)) {
      map.set(venue, { venue, capacity: 0, registered: 0 });
    }
    const entry = map.get(venue);
    entry.capacity += e.capacity || 0;
    entry.registered += e.registeredCount || 0;
  });

  return Array.from(map.values()).sort((a, b) => b.capacity - a.capacity);
}

function renderVenueCapacity(events) {
  const container = document.getElementById("venueCapacityList");
  if (!container) return;

  const totals = getVenueTotals(events);

  if (totals.length === 0) {
    container.innerHTML = `<p style="color:#888; padding:12px 0;">No venue data yet.</p>`;
    return;
  }

  container.innerHTML = totals
    .map((v) => {
      const pct = v.capacity > 0 ? Math.min(100, Math.round((v.registered / v.capacity) * 100)) : 0;
      return `
        <div class="venue-item">
          <div style="width:100%">
            <div style="display:flex; justify-content:space-between;">
              <span class="name">${escapeHtml(v.venue)}</span>
              <span class="cap">${v.registered} / ${v.capacity}</span>
            </div>
            <div class="capacity-bar"><div class="capacity-bar__fill" style="width:${pct}%"></div></div>
          </div>
        </div>
      `;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// RECENT ACTIVITY — reads activityLogs, which per your current security
// rules only ever gets written by People Admin actions (staff added/edited/
// archived/restored/deleted). This panel will stay empty until something
// writes to that collection — event/ticket activity isn't logged yet.
// ---------------------------------------------------------------------------
function listenToRecentActivity() {
  const container = document.getElementById("activityList");
  if (!container) return;

  const logsRef = collection(db, "activityLogs");
  const q = query(logsRef, orderBy("timestamp", "desc"));

  onSnapshot(
    q,
    (snap) => {
      const logs = snap.docs.map((d) => d.data()).slice(0, 5);

      if (logs.length === 0) {
        container.innerHTML = `<p style="color:#888; padding:12px 0;">No recent activity yet.</p>`;
        return;
      }

      container.innerHTML = logs.map((log) => activityItemHtml(log)).join("");
    },
    (err) => {
      console.error("Failed to load activity logs:", err);
      container.innerHTML = `<p style="color:#c0392b; padding:12px 0;">Couldn't load recent activity.</p>`;
    }
  );
}

function activityItemHtml(log) {
  const meta = ACTIVITY_META[log.action] || { icon: "fa-circle-info", colorClass: "icon-navy", verb: log.action };
  const who = log.performedByEmail ? log.performedByEmail.split("@")[0] : "Admin";
  const target = log.targetName || "a record";
  const time = log.timestamp ? formatRelativeTime(log.timestamp.toDate()) : "";

  return `
    <div class="activity-item">
      <div class="activity-icon ${meta.colorClass}"><i class="fa-solid ${meta.icon}"></i></div>
      <div>
        <div class="activity-text"><b>${escapeHtml(who)}</b> ${meta.verb} <b>${escapeHtml(target)}</b></div>
        <div class="activity-time">${time}</div>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// SCAN ACTIVITY — dashboard preview of scan_logs (written by
// api/scan-ticket.js on every scan attempt, success or rejected). Shows the
// 5 most recent; the full filterable/searchable history lives on
// scan-logs.html. Event names come from allEvents (already loaded above);
// attendee names are resolved lazily from the ticket doc since scan_logs
// itself only stores ticket_code/event_id.
// ---------------------------------------------------------------------------
function listenToScanActivity() {
  const container = document.getElementById("scanActivityList");
  if (!container) return;

  const logsRef = collection(db, "scan_logs");
  const q = query(logsRef, orderBy("created_at", "desc"), limit(5));

  onSnapshot(
    q,
    async (snap) => {
      const logs = snap.docs.map((d) => d.data());

      if (logs.length === 0) {
        container.innerHTML = `<p style="color:#888; padding:12px 0;">No scan activity yet.</p>`;
        return;
      }

      container.innerHTML = logs.map((log) => scanActivityItemHtml(log)).join("");

      // Attendee names resolve async; re-render this small list once they're in.
      await resolveAttendeeNames(logs);
      container.innerHTML = logs.map((log) => scanActivityItemHtml(log)).join("");
    },
    (err) => {
      console.error("Failed to load scan activity:", err);
      container.innerHTML = `<p style="color:#c0392b; padding:12px 0;">Couldn't load scan activity.</p>`;
    }
  );
}

function scanActivityItemHtml(log) {
  const meta = resultMeta(log.result);
  const event = allEvents.find((e) => e.id === log.event_id);
  const attendee = getCachedAttendeeName(log.event_id, log.ticket_code);
  const time = log.created_at?.toDate ? formatRelativeTime(log.created_at.toDate()) : "";

  const who = attendee || (log.ticket_code ? `Ticket ${log.ticket_code}` : "A scan");
  const where = event?.name ? ` at <b>${escapeHtml(event.name)}</b>` : "";

  return `
    <div class="activity-item">
      <div class="activity-icon icon-navy"><i class="fa-solid fa-qrcode"></i></div>
      <div>
        <div class="activity-text">
          <b>${escapeHtml(who)}</b>${where} — <span class="status-pill ${meta.pillClass}">${meta.label}</span>
        </div>
        <div class="activity-time">${time}</div>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------
function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function formatEventDate(timestamp) {
  if (!timestamp || !timestamp.toDate) return "—";
  const date = timestamp.toDate();
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatRelativeTime(date) {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}