import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  db,
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
} from "./firebase-config.js";

protectAdminPage((userData, uid) => {
  initSeasonCapacityWidget();
  initTickets();
  initTopbarNotifications(uid);
});

const STATUS_META = {
  issued: { label: "Valid", filterKey: "valid" },
  used: { label: "Checked In", filterKey: "used" },
  // filterKey must match the Voided pill's data-status="voided" in
  // tickets.html — it was "void" here, which never matched the pill's
  // "voided", so clicking the Voided tab always showed zero rows even
  // though the stat card counted them correctly (updateStats() counts
  // by raw t.status, not filterKey, so it wasn't affected by this).
  void: { label: "Voided", filterKey: "voided" },
};

let allTickets = [];
let userDataCache = new Map();  // uid -> user doc data | null
let userEmailCache = new Map(); // email (lowercased) -> user doc data | null
let activeFilter = "all";
let searchQuery = "";
let eventFilter = "All events";

const tbody = document.getElementById("table-body");
const eventSelect = document.getElementById("event-filter");

function initTickets() {
  listenToTickets();
  wireFilterPills();
  wireSearch();
  wireEventFilter();
  wireExport();
}

// ---------------------------------------------------------------------------
// LOAD — collectionGroup across every event's /tickets subcollection.
// ---------------------------------------------------------------------------
function listenToTickets() {
  const ticketsRef = collectionGroup(db, "tickets");
  const q = query(ticketsRef, orderBy("createdAt", "desc"));

  onSnapshot(
    q,
    async (snap) => {
      const rawTickets = snap.docs.map((d) => ({
        id: d.id,
        ref: d.ref,
        ...d.data(),
      }));

      await hydrateCourseSections(rawTickets);

      allTickets = rawTickets;
      populateEventFilterOptions();
      render();
    },
    (err) => {
      // Genuine read failure (permissions, missing composite index,
      // network, etc.) — distinct from the "no tickets exist yet" case,
      // which is handled inside render() instead.
      console.error("Failed to load tickets:", err);
      tbody.innerHTML = `<tr class="empty-row"><td colspan="7">Couldn't load tickets. Please refresh.</td></tr>`;
    }
  );
}

// Builds the same "BSIT 3-B" label used on the user-dashboard sidebar.
// Falls back to just the course (or "—") if yearLevel/section aren't
// set on the profile yet — older accounts created before those fields
// existed.
function formatCourseSection(data) {
  if (!data || !data.course) return "—";
  if (data.yearLevel != null && data.section) {
    return `${data.course} ${data.yearLevel}-${data.section}`;
  }
  return data.course;
}

// Fetches users/{uid} for every ticket, cached by uid so a repeat
// buyer's doc is only fetched once even across many tickets/renders.
//
// Some tickets have a uid that no longer resolves to a real profile —
// most commonly because the buyer deleted their account and later
// signed up again with the same email, which gets a brand-new Firebase
// Auth uid (the ticket still points at the orphaned one). Rather than
// leaving those permanently showing "—", this falls back to matching
// the ticket's owner by attendeeEmail whenever the uid lookup comes up
// empty — whether uid was missing outright, or present but stale.
async function hydrateCourseSections(tickets) {
  const uids = [...new Set(tickets.map((t) => t.uid).filter(Boolean))];
  const uncachedUids = uids.filter((uid) => !userDataCache.has(uid));

  await Promise.all(
    uncachedUids.map(async (uid) => {
      try {
        const snap = await getDoc(doc(db, "users", uid));
        userDataCache.set(uid, snap.exists() ? snap.data() : null);
      } catch (err) {
        console.error("Failed to load profile for uid:", uid, err);
        userDataCache.set(uid, null);
      }
    })
  );

  const needsEmailFallback = tickets.filter((t) => {
    const resolved = t.uid ? userDataCache.get(t.uid) : null;
    return !resolved && t.attendeeEmail;
  });

  const emails = [...new Set(needsEmailFallback.map((t) => t.attendeeEmail.toLowerCase()))];
  const uncachedEmails = emails.filter((email) => !userEmailCache.has(email));

  await Promise.all(
    uncachedEmails.map(async (email) => {
      try {
        const q = query(collection(db, "users"), where("email", "==", email), limit(1));
        const snap = await getDocs(q);
        userEmailCache.set(email, snap.empty ? null : snap.docs[0].data());
      } catch (err) {
        console.error("Failed to load profile for email:", email, err);
        userEmailCache.set(email, null);
      }
    })
  );
}

// Resolves the "BSIT 3-B" style label for one ticket, uid lookup first,
// email fallback second — same priority order used to populate the
// caches above.
function getCourseSectionLabel(t) {
  const byUid = t.uid ? userDataCache.get(t.uid) : null;
  const byEmail = t.attendeeEmail ? userEmailCache.get(t.attendeeEmail.toLowerCase()) : null;
  return formatCourseSection(byUid || byEmail);
}

// ---------------------------------------------------------------------------
// STATUS — a ticket mid-refund (student requested it, or an admin approved
// it from the Registrations page) still has raw status 'issued' until
// paymongo-webhook.js confirms and flips it to 'void'. getEffectiveMeta()
// surfaces that in-between state as its own "Refund Requested" label so it
// doesn't just silently look like a normal Valid ticket here. It stays
// filed under the Valid tab (the Voided tab is reserved for tickets that
// have actually finished refunding) — approving/rejecting the request
// itself is done from the Registrations page's Cancelled tab.
// ---------------------------------------------------------------------------
function getEffectiveMeta(t) {
  if (t.status === "issued" && t.refundRequestedAt) {
    return { label: "Refund Requested", filterKey: "valid", pending: true, rawStatus: t.status };
  }
  const base = STATUS_META[t.status] || { label: t.status || "Unknown", filterKey: t.status };
  return { ...base, pending: false, rawStatus: t.status };
}

// ---------------------------------------------------------------------------
// FILTER DROPDOWN — populated from real event names present in the data,
// not a hardcoded list.
// ---------------------------------------------------------------------------
function populateEventFilterOptions() {
  const previousValue = eventSelect.value;
  const uniqueEvents = [...new Set(allTickets.map((t) => t.eventName).filter(Boolean))];

  eventSelect.innerHTML = `<option>All events</option>`;
  uniqueEvents.forEach((name) => {
    const opt = document.createElement("option");
    opt.textContent = name;
    eventSelect.appendChild(opt);
  });

  // Preserve the admin's current filter selection across re-renders,
  // unless that event no longer has any tickets.
  if (uniqueEvents.includes(previousValue)) {
    eventSelect.value = previousValue;
  } else {
    eventFilter = "All events";
  }
}

// ---------------------------------------------------------------------------
// RENDER
// ---------------------------------------------------------------------------
function render() {
  const filtered = allTickets.filter((t) => {
    const meta = getEffectiveMeta(t);
    const matchesFilter = activeFilter === "all" || meta.filterKey === activeFilter;
    const matchesEvent = eventFilter === "All events" || t.eventName === eventFilter;

    const q = searchQuery.toLowerCase().trim();
    const matchesQuery =
      !q ||
      (t.attendeeName || "").toLowerCase().includes(q) ||
      (t.ticketCode || "").toLowerCase().includes(q);

    return matchesFilter && matchesEvent && matchesQuery;
  });

  if (filtered.length === 0) {
    if (allTickets.length === 0) {
      // Genuinely no tickets in the system yet — no attendee has
      // registered and received a QR ticket for any event.
      tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No tickets yet — once attendees register and receive their QR ticket, they'll show up here.</td></tr>`;
    } else {
      // Tickets exist, just none match the current filter/search/event.
      tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No tickets match these filters.</td></tr>`;
    }
  } else {
    tbody.innerHTML = filtered.map((t) => ticketRowHtml(t)).join("");
    // No row actions to wire anymore — see actionButtons()'s comment.
  }

  updateStats();
}

function ticketRowHtml(t) {
  const meta = getEffectiveMeta(t);
  const section = getCourseSectionLabel(t);
  const dateLabel = formatEventDate(t.eventDate);

  return `
    <tr>
      <td>
        <div class="ticket-id-cell">
          <div class="qr-chip"><i class="fa-solid fa-qrcode"></i></div>
          <span class="ticket-id">${escapeHtml(t.ticketCode || t.id)}</span>
        </div>
      </td>
      <td>
        <div class="holder-name">${escapeHtml(t.attendeeName || "—")}</div>
        <div class="holder-sub">${dateLabel}</div>
      </td>
      <td>${escapeHtml(section)}</td>
      <td class="event-name">${escapeHtml(t.eventName || "—")}</td>
      <td class="price">${money(t.amount)}</td>
      <td>${badge(meta)}</td>
      <td><div class="actions">${actionButtons(t, meta)}</div></td>
    </tr>
  `;
}

function actionButtons(t, meta) {
  // Neither check-in nor voiding is an admin button here anymore.
  // Check-in only happens via an actual QR scan (see scan-logs.js), and
  // cancellation only happens through Approve/Reject on an actual
  // student refund request, reviewed from the Registrations page. This
  // page is a status view — nothing to action from here.
  void t;
  void meta;
  return "";
}

function badge(meta) {
  // Reuses the existing .badge.valid/.used/.voided/.pending CSS classes
  // from tickets.css — mapped from the real 'issued'/'used'/'void'
  // values, with 'pending' layered on top for tickets that have a
  // refund request in flight but haven't been confirmed void yet.
  const classMap = { issued: "valid", used: "used", void: "voided" };
  let cssClass = classMap[meta.rawStatus] || "";
  if (meta.pending) cssClass = "pending";
  return `<span class="badge ${cssClass}"><span class="dot"></span>${escapeHtml(meta.label)}</span>`;
}

// ---------------------------------------------------------------------------
// STATS
// ---------------------------------------------------------------------------
function updateStats() {
  const counts = { issued: 0, used: 0, void: 0 };
  allTickets.forEach((t) => {
    if (counts[t.status] !== undefined) counts[t.status]++;
  });

  setText("stat-total", allTickets.length);
  setText("stat-used", counts.used);
  setText("stat-valid", counts.issued);
  setText("stat-voided", counts.void);
}

// ---------------------------------------------------------------------------
// FILTERS / SEARCH / EXPORT
// ---------------------------------------------------------------------------
function wireFilterPills() {
  const container = document.getElementById("filter-pills");
  if (!container) return;

  container.addEventListener("click", (e) => {
    const pill = e.target.closest(".pill");
    if (!pill) return;

    container.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");

    activeFilter = pill.dataset.status || "all";
    render();
  });
}

function wireSearch() {
  const input = document.getElementById("search-input");
  if (!input) return;

  input.addEventListener("input", (e) => {
    searchQuery = e.target.value;
    render();
  });
}

function wireEventFilter() {
  if (!eventSelect) return;

  eventSelect.addEventListener("change", (e) => {
    eventFilter = e.target.value;
    render();
  });
}

function wireExport() {
  const exportBtn = document.getElementById("export-btn");
  if (!exportBtn) return;

  exportBtn.addEventListener("click", () => {
    if (allTickets.length === 0) {
      alert("Nothing to export.");
      return;
    }

    const statusCounts = { "Valid": 0, "Checked In": 0, "Voided": 0, "Refund Requested": 0 };
    const reportRows = allTickets.map((t) => {
      const meta = getEffectiveMeta(t);
      const section = getCourseSectionLabel(t);
      if (statusCounts[meta.label] !== undefined) statusCounts[meta.label]++;
      return {
        ticketId: t.ticketCode || t.id,
        holder: t.attendeeName || "",
        section,
        event: t.eventName || "",
        price: Number(t.amount) || 0,
        status: meta.label,
      };
    });

    const chartEntries = Object.entries(statusCounts).filter(([, count]) => count > 0);

    window.exportFormalReport({
      filename: `tickets-${new Date().toISOString().slice(0, 10)}`,
      title: "Tickets Report",
      subtitle: "OLLC EventPass — Admin",
      summary: [
        { label: "TICKETS ISSUED", value: document.getElementById("stat-total")?.textContent || "—" },
        { label: "CHECKED IN", value: document.getElementById("stat-used")?.textContent || "—" },
        { label: "VALID", value: document.getElementById("stat-valid")?.textContent || "—" },
        { label: "VOIDED", value: document.getElementById("stat-voided")?.textContent || "—" },
      ],
      chart: chartEntries.length
        ? {
            type: "pie",
            title: "Tickets by Status",
            labels: chartEntries.map(([label]) => label),
            data: chartEntries.map(([, count]) => count),
            colors: ["#22c58b", "#3b6bff", "#e0345c", "#f5b942"],
          }
        : null,
      columns: [
        { header: "Ticket ID", key: "ticketId", width: 18 },
        { header: "Holder", key: "holder", width: 22 },
        { header: "Section", key: "section", width: 16 },
        { header: "Event", key: "event", width: 24 },
        { header: "Price", key: "price", width: 14, format: "currency" },
        { header: "Status", key: "status", width: 18 },
      ],
      rows: reportRows,
    });
  });
}

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------
function money(amount) {
  const n = Number(amount) || 0;
  return "₱" + n.toLocaleString();
}

function formatEventDate(eventDate) {
  if (eventDate?.toDate) {
    return eventDate.toDate().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  return eventDate || "";
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}