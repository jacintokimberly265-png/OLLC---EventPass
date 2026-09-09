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
  updateDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
} from "./firebase-config.js";

protectAdminPage(() => {
  initSeasonCapacityWidget();
  initRegistrations();
  initTopbarNotifications();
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
// RENDER
// ---------------------------------------------------------------------------
function render() {
  const filtered = allTickets.filter((t) => {
    const meta = STATUS_META[t.status] || { filterKey: t.status };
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
      const voidBtn = tbody.querySelector(`[data-void="${t.id}"]`);
      const checkinBtn = tbody.querySelector(`[data-checkin="${t.id}"]`);
      const viewBtn = tbody.querySelector(`[data-view="${t.id}"]`);

      if (voidBtn) {
        voidBtn.addEventListener("click", () => voidTicket(t, voidBtn));
      }
      if (checkinBtn) {
        checkinBtn.addEventListener("click", () => setStatus(t.ref, "used"));
      }
      if (viewBtn) {
        viewBtn.addEventListener("click", () => showTicketDetails(t));
      }
    });
  }

  updateStats();
  selectAll.checked = false;
}

function registrationRowHtml(t) {
  const meta = STATUS_META[t.status] || { label: t.status || "Unknown" };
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
      <td>${badge(t.status, meta.label)}</td>
      <td><div class="actions">${actionButtons(t)}</div></td>
    </tr>
  `;
}

function actionButtons(t) {
  let extra = "";
  if (t.status === "issued") {
    extra = `
      <button class="action-btn approve" title="Check in" data-checkin="${t.id}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
      <button class="action-btn reject" title="Void" data-void="${t.id}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>`;
  }
  return `
    ${extra}
    <button class="action-btn" title="View" data-view="${t.id}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>
    </button>`;
}

function badge(status, label) {
  const classMap = { issued: "confirmed", used: "confirmed", void: "cancelled" };
  const cssClass = classMap[status] || "";
  return `<span class="badge ${cssClass}"><span class="dot"></span>${escapeHtml(label)}</span>`;
}

// ---------------------------------------------------------------------------
// STATS
// ---------------------------------------------------------------------------
function updateStats() {
  const counts = { issued: 0, used: 0, void: 0 };
  allTickets.forEach((t) => {
    if (counts[t.status] !== undefined) counts[t.status]++;
  });

  document.getElementById("stat-total").textContent = allTickets.length;
  document.getElementById("stat-confirmed").textContent = counts.issued;
  document.getElementById("stat-pending").textContent = counts.used; // "Checked In" shown under this stat slot
  document.getElementById("stat-cancelled").textContent = counts.void;
}

// ---------------------------------------------------------------------------
// ACTIONS
// ---------------------------------------------------------------------------

// Plain status flip — used for check-in, and as the fallback for voiding
// registrations that were never actually paid for (no paymentId, so
// there's nothing to refund through PayMongo).
async function setStatus(ticketRef, newStatus) {
  try {
    const updates = { status: newStatus };
    if (newStatus === "used") {
      updates.scanned_at = serverTimestamp();
      updates.scanned_by = auth.currentUser?.uid || null;
    }
    await updateDoc(ticketRef, updates);
    // No manual re-render needed — onSnapshot picks up the change.
  } catch (err) {
    console.error("Failed to update registration status:", err);
    await showAlertModal("Couldn't update this registration. Please try again.");
  }
}

// Void is the admin-side equivalent of the student's "Cancel / Request
// Refund" button — it represents refunding the registration, not just
// relabeling it. So: confirm first (this is irreversible once PayMongo
// processes it), then if the registration was actually paid for, route
// through the same /api/refund-ticket endpoint the student flow uses so
// the buyer's payment is genuinely refunded. The status itself flips to
// "void" later via paymongo-webhook.js once PayMongo confirms — same as
// the student path — so we don't set it here for paid registrations.
// Only registrations with no paymentId (nothing was ever charged) get
// their status flipped directly, since there's no refund to wait on.
async function voidTicket(t, btn) {
  const hasPayment = !!t.paymentId;

  const confirmed = await showConfirmModal(
    hasPayment
      ? `Void this registration and refund the payment for "${t.attendeeName || 'this student'}"? This cannot be undone once processed.`
      : `Void this registration for "${t.attendeeName || 'this student'}"? This cannot be undone.`,
    { confirmLabel: hasPayment ? "Void & Refund" : "Void" }
  );
  if (!confirmed) return;

  if (btn) {
    btn.disabled = true;
    btn.style.opacity = "0.6";
  }

  if (!hasPayment) {
    // Nothing was ever charged for this registration — just flip the status.
    await setStatus(t.ref, "void");
    if (btn) {
      btn.disabled = false;
      btn.style.opacity = "";
    }
    return;
  }

  try {
    const user = auth.currentUser;
    if (!user) {
      await showAlertModal("Your session expired. Please log in again.");
      return;
    }
    const idToken = await user.getIdToken();

    // eventId isn't stored on the ticket doc itself — it lives in the
    // Firestore path (events/{eventId}/tickets/{ticketId}), same as
    // my-tickets.js derives it from the doc reference.
    const eventId = t.ref.parent.parent.id;

    const res = await fetch("/api/refund-ticket", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ eventId, ticketCode: t.id }),
    });

    const data = await res.json();

    if (!res.ok) {
      await showAlertModal(data.message || "Couldn't process this refund. Please try again.");
      if (btn) {
        btn.disabled = false;
        btn.style.opacity = "";
      }
      return;
    }

    // Success — mirrors the student flow: the refund has been requested
    // with PayMongo, and the ticket's status will flip to "void" once
    // paymongo-webhook.js confirms it. onSnapshot will pick that up and
    // re-render, so no manual UI update needed here beyond the alert.
    await showAlertModal(data.message || "Refund requested. This registration will update automatically once it's confirmed.");
  } catch (err) {
    console.error("Failed to void/refund registration:", err);
    await showAlertModal("Something went wrong processing this refund. Please try again.");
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
  const meta = STATUS_META[t.status] || { label: t.status || "Unknown" };
  const body = document.getElementById("ticket-view-body");
  if (!body) return;

  const row = (label, value) =>
    `<div class="row"><span>${escapeHtml(label)}</span><span>${escapeHtml(value || "—")}</span></div>`;

  body.innerHTML = [
    row("Student", t.attendeeName),
    row("Section", getCourseSectionLabel(t)),
    row("Event", t.eventName),
    row("Date", formatEventDate(t.eventDate)),
    row("Ticket ID", t.ticketCode || t.id),
    row("Status", meta.label),
    row("Email", t.attendeeEmail),
  ].join("");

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
    const header = "Ticket ID,Name,Section,Event,Date,Status\n";
    const rows = allTickets
      .map((t) => {
        const meta = STATUS_META[t.status] || { label: t.status };
        const section = getCourseSectionLabel(t);
        return [
          t.ticketCode || t.id,
          t.attendeeName || "",
          section,
          t.eventName || "",
          formatEventDate(t.eventDate),
          meta.label,
        ]
          .map((field) => `"${String(field).replace(/"/g, '""')}"`)
          .join(",");
      })
      .join("\n");

    const blob = new Blob([header + rows], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "registrations.csv";
    a.click();
    URL.revokeObjectURL(url);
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