import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import { showConfirmModal, showAlertModal } from "./admin-confirm-modal.js";
import {
  auth,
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
  initRegistrations();
  initTopbarNotifications(uid);
});

const STATUS_META = {
  issued: { label: "Confirmed", filterKey: "confirmed" },
  used: { label: "Checked In", filterKey: "used" },
  void: { label: "Cancelled", filterKey: "cancelled" },
};

let allTickets = [];
let userDataCache = new Map();  // uid -> user doc data | null
let userEmailCache = new Map(); // email (lowercased) -> user doc data | null
let activeFilter = "all";
let searchQuery = "";

const tbody = document.getElementById("table-body");
const selectAll = document.getElementById("select-all");

function initRegistrations() {
  listenToTickets();
  wireFilterPills();
  wireSearch();
  wireSelectAll();
  wireExport();
  wireTicketModal();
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
      render();
    },
    (err) => {
      console.error("Failed to load registrations:", err);
      tbody.innerHTML = `<tr class="empty-row"><td colspan="7">Couldn't load registrations. Please refresh.</td></tr>`;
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
// STATUS — a ticket can be mid-refund (student requested it, or admin
// approved it) while its raw Firestore `status` is still 'issued'; it only
// flips to 'void' once paymongo-webhook.js confirms with PayMongo. That
// in-between state has no representation in STATUS_META, so it silently
// showed as a normal Confirmed ticket. getEffectiveMeta() surfaces it as
// its own "Refund Requested" state that lives under the Cancelled filter,
// alongside tickets that are already fully void.
// ---------------------------------------------------------------------------
function getEffectiveMeta(t) {
  if (t.status === "issued" && t.refundRequestedAt) {
    return { label: "Refund Requested", filterKey: "cancelled", pending: true, rawStatus: t.status };
  }
  const base = STATUS_META[t.status] || { label: t.status || "Unknown", filterKey: t.status };
  return { ...base, pending: false, rawStatus: t.status };
}

// ---------------------------------------------------------------------------
// RENDER
// ---------------------------------------------------------------------------
function render() {
  const filtered = allTickets.filter((t) => {
    const meta = getEffectiveMeta(t);
    const matchesFilter = activeFilter === "all" || meta.filterKey === activeFilter;

    const q = searchQuery.toLowerCase().trim();
    const matchesQuery =
      !q ||
      (t.attendeeName || "").toLowerCase().includes(q) ||
      (t.ticketCode || "").toLowerCase().includes(q) ||
      t.id.toLowerCase().includes(q);

    return matchesFilter && matchesQuery;
  });

  if (filtered.length === 0) {
    if (allTickets.length === 0) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No registrations yet — once attendees register for an event, they'll show up here.</td></tr>`;
    } else {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No registrations match these filters.</td></tr>`;
    }
  } else {
    tbody.innerHTML = filtered.map((t) => registrationRowHtml(t)).join("");

    filtered.forEach((t) => {
      const meta = getEffectiveMeta(t);
      const viewBtn = tbody.querySelector(`[data-view="${t.id}"]`);
      const approveBtn = tbody.querySelector(`[data-approve="${t.id}"]`);
      const rejectBtn = tbody.querySelector(`[data-reject="${t.id}"]`);

      if (viewBtn) {
        viewBtn.addEventListener("click", () => showTicketDetails(t));
      }
      if (approveBtn) {
        approveBtn.addEventListener("click", () => decideRefund(t, "approve", approveBtn));
      }
      if (rejectBtn) {
        rejectBtn.addEventListener("click", () => decideRefund(t, "reject", rejectBtn));
      }
      void meta; // (meta already baked into the row HTML; kept here for clarity)
    });
  }

  updateStats();
  selectAll.checked = false;
}

function registrationRowHtml(t) {
  const meta = getEffectiveMeta(t);
  const section = getCourseSectionLabel(t);
  const dateLabel = formatEventDate(t.eventDate);

  return `
    <tr>
      <td><input type="checkbox" class="row-check" data-id="${t.id}"></td>
      <td>
        <div class="student">
          <div class="student-avatar">${initials(t.attendeeName)}</div>
          <div>
            <div class="student-name">${escapeHtml(t.attendeeName || "—")}</div>
            <div class="student-sub">${escapeHtml(section)}</div>
          </div>
        </div>
      </td>
      <td class="event-name">${escapeHtml(t.eventName || "—")}</td>
      <td class="date-cell">${dateLabel}</td>
      <td class="ticket">${escapeHtml(t.ticketCode || t.id)}</td>
      <td>${badge(meta)}</td>
      <td><div class="actions">${actionButtons(t, meta)}</div></td>
    </tr>
  `;
}

function actionButtons(t, meta) {
  // Pending refund request — admin decides instead of the normal
  // check-in/void pair.
  if (meta.pending) {
    return `
      <button class="action-btn approve" title="Approve refund" data-approve="${t.id}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
      <button class="action-btn reject" title="Reject refund" data-reject="${t.id}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <button class="action-btn" title="View" data-view="${t.id}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>
      </button>`;
  }

  // Voiding a Confirmed ticket directly is intentionally NOT an admin
  // button here — cancellation only happens through Approve/Reject on an
  // actual student refund request (the "pending" branch above). A
  // Confirmed ticket with no request against it just isn't actionable
  // from this table anymore; View is all that's left.
  return `
    <button class="action-btn" title="View" data-view="${t.id}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>
    </button>`;
}

function badge(meta) {
  const classMap = { issued: "confirmed", used: "confirmed", void: "cancelled" };
  let cssClass = classMap[meta.rawStatus] || "";
  if (meta.pending) cssClass = "pending";
  return `<span class="badge ${cssClass}"><span class="dot"></span>${escapeHtml(meta.label)}</span>`;
}

// ---------------------------------------------------------------------------
// STATS
// ---------------------------------------------------------------------------
function updateStats() {
  const counts = { issued: 0, used: 0, void: 0 };
  let pendingRefunds = 0;

  allTickets.forEach((t) => {
    if (counts[t.status] !== undefined) counts[t.status]++;
    if (t.status === "issued" && t.refundRequestedAt) pendingRefunds++;
  });

  document.getElementById("stat-total").textContent = allTickets.length;
  // A ticket mid-refund-request is no longer really "confirmed" — it's
  // pulled out of this count and folded into Cancelled below instead.
  document.getElementById("stat-confirmed").textContent = counts.issued - pendingRefunds;
  document.getElementById("stat-pending").textContent = counts.used; // "Checked In" shown under this stat slot
  document.getElementById("stat-cancelled").textContent = counts.void + pendingRefunds;
}

// ---------------------------------------------------------------------------
// ACTIONS
// ---------------------------------------------------------------------------

// Approve or reject a STUDENT-INITIATED pending refund request (the
// "Refund Requested" rows under the Cancelled filter). Approving calls
// PayMongo through /api/refund-ticket's admin-auth "approve" branch;
// rejecting just clears the request and leaves the ticket valid. This
// is now the ONLY way a registration becomes Cancelled from this admin
// page — there's no direct "void a Confirmed ticket" action anymore.
async function decideRefund(t, action, btn) {
  const confirmed = await showConfirmModal(
    action === "approve"
      ? `Approve the refund request for "${t.attendeeName || 'this student'}"? This will contact PayMongo and cannot be undone once processed.`
      : `Reject the refund request for "${t.attendeeName || 'this student'}"? The ticket stays valid.`,
    { confirmLabel: action === "approve" ? "Approve & Refund" : "Reject Request" }
  );
  if (!confirmed) return;

  await callAdminRefundEndpoint(t, action, btn);
}

// Shared caller for /api/refund-ticket's admin actions — used by both the
// direct admin void flow and the approve/reject-request flow, since both
// end up hitting the same admin-auth-checked branches of that endpoint.
async function callAdminRefundEndpoint(t, action, btn) {
  if (btn) {
    btn.disabled = true;
    btn.style.opacity = "0.6";
  }

  try {
    const user = auth.currentUser;
    if (!user) {
      await showAlertModal("Your session expired. Please log in again.");
      return;
    }
    const idToken = await user.getIdToken();

    // eventId isn't stored on the ticket doc itself — it lives in the
    // Firestore path (events/{eventId}/tickets/{ticketId}).
    const eventId = t.ref.parent.parent.id;

    const res = await fetch("/api/refund-ticket", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ eventId, ticketCode: t.id, action }),
    });

    const data = await res.json();

    if (!res.ok) {
      await showAlertModal(data.message || "Couldn't process this request. Please try again.");
      return;
    }

    // Success — onSnapshot will pick up the resulting Firestore change
    // (either the cleared refund request, or the eventual 'void' flip
    // once the webhook confirms), so no manual re-render needed here.
    await showAlertModal(data.message || "Done.");
  } catch (err) {
    console.error("Failed to process refund action:", err);
    await showAlertModal("Something went wrong. Please try again.");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.style.opacity = "";
    }
  }
}

// ---------------------------------------------------------------------------
// TICKET DETAIL MODAL
// ---------------------------------------------------------------------------
function showTicketDetails(t) {
  const meta = getEffectiveMeta(t);
  const body = document.getElementById("ticket-view-body");
  if (!body) return;

  const row = (label, value) =>
    `<div class="row"><span>${escapeHtml(label)}</span><span>${escapeHtml(value || "—")}</span></div>`;

  const rows = [
    row("Student", t.attendeeName),
    row("Section", getCourseSectionLabel(t)),
    row("Event", t.eventName),
    row("Date", formatEventDate(t.eventDate)),
    row("Ticket ID", t.ticketCode || t.id),
    row("Status", meta.label),
    row("Email", t.attendeeEmail),
  ];

  if (meta.pending) {
    rows.push(row("Refund requested", formatEventDate(t.refundRequestedAt)));
  }

  body.innerHTML = rows.join("");

  const modal = document.getElementById("ticket-view-modal");
  if (modal) modal.classList.add("show");
}

function wireTicketModal() {
  const modal = document.getElementById("ticket-view-modal");
  const closeBtn = document.getElementById("ticket-view-close");
  if (!modal || !closeBtn) return;

  closeBtn.addEventListener("click", () => modal.classList.remove("show"));
  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.classList.remove("show");
  });
}

// ---------------------------------------------------------------------------
// FILTERS / SEARCH / SELECT-ALL / EXPORT
// ---------------------------------------------------------------------------
function wireFilterPills() {
  const container = document.getElementById("filter-pills");
  if (!container) return;

  container.addEventListener("click", (e) => {
    const btn = e.target.closest(".pill");
    if (!btn) return;
    document.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    activeFilter = btn.dataset.status;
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

function wireSelectAll() {
  selectAll.addEventListener("change", (e) => {
    document.querySelectorAll(".row-check").forEach((cb) => (cb.checked = e.target.checked));
  });
}

function wireExport() {
  document.getElementById("export-btn").addEventListener("click", () => {
    if (allTickets.length === 0) {
      alert("Nothing to export.");
      return;
    }

    const statusCounts = { Confirmed: 0, "Checked In": 0, Cancelled: 0 };
    const reportRows = allTickets.map((t) => {
      const meta = getEffectiveMeta(t);
      const section = getCourseSectionLabel(t);
      if (statusCounts[meta.label] !== undefined) statusCounts[meta.label]++;
      return {
        ticketId: t.ticketCode || t.id,
        name: t.attendeeName || "",
        section,
        event: t.eventName || "",
        date: formatEventDate(t.eventDate),
        status: meta.label,
      };
    });

    const chartEntries = Object.entries(statusCounts).filter(([, count]) => count > 0);

    window.exportFormalReport({
      filename: `registrations-${new Date().toISOString().slice(0, 10)}`,
      title: "Registrations Report",
      subtitle: "OLLC EventPass — Admin",
      summary: [
        { label: "TOTAL REGISTRATIONS", value: document.getElementById("stat-total")?.textContent || "—" },
        { label: "CONFIRMED", value: document.getElementById("stat-confirmed")?.textContent || "—" },
        { label: "CHECKED IN", value: document.getElementById("stat-pending")?.textContent || "—" },
        { label: "CANCELLED", value: document.getElementById("stat-cancelled")?.textContent || "—" },
      ],
      chart: chartEntries.length
        ? {
            type: "pie",
            title: "Registrations by Status",
            labels: chartEntries.map(([label]) => label),
            data: chartEntries.map(([, count]) => count),
            colors: ["#22c58b", "#3b6bff", "#e0345c"],
          }
        : null,
      columns: [
        { header: "Ticket ID", key: "ticketId", width: 18 },
        { header: "Name", key: "name", width: 22 },
        { header: "Section", key: "section", width: 16 },
        { header: "Event", key: "event", width: 24 },
        { header: "Date", key: "date", width: 16 },
        { header: "Status", key: "status", width: 16 },
      ],
      rows: reportRows,
    });
  });
}

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------
function initials(name) {
  if (!name) return "?";
  return name.split(" ").map((n) => n[0]).slice(0, 2).join("");
}

function formatEventDate(eventDate) {
  if (eventDate?.toDate) {
    return eventDate.toDate().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  return eventDate || "—";
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}