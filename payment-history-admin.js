// payment-history-admin.js
//
// Admin-wide payment history. Same underlying data model as
// payment-history.js (attendee-facing): there's no separate "payments"
// collection — every successful GCash payment is a ticket doc written
// by paymongo-webhook.js at events/{eventId}/tickets/{ticketCode}, with
// the payment fields (amount, currency, paymentId, status, createdAt)
// living on that same document. A refund flips status to 'void' (see
// paymongo-webhook.js's handleRefund) and sets refundedAt/refundId.
//
// A ticket can also be MID-refund: refundRequestedAt is set (by the
// student's own request, or by an admin approving/initiating one from
// registrations.js/tickets.js) while status is still 'issued' — it only
// flips to 'void' once paymongo-webhook.js's handleRefund() gets
// PayMongo's confirmation. getEffectiveStatus() below surfaces that
// in-between state as its own "pending_refund" bucket so it shows up
// under the Refunded tab (as "Refund Requested") instead of silently
// looking like a normal Paid transaction.
//
// The difference from the attendee page: this query is UNFILTERED by
// uid — every ticket, from every student, across every event.
//
// FIRESTORE RULES: already support this. firestore.rules has, at the
// top level:
//   match /{path=**}/tickets/{ticketId} {
//     allow list: if isAdmin() || (isSignedIn() && resource.data.uid == request.auth.uid);
//     ...
//   }
// isAdmin() gets an unfiltered collection-group list, so no rules
// changes were needed for this page.
//
// FIRESTORE INDEX: this query only does orderBy('createdAt','desc')
// with no where() clause, so it does NOT need a new composite index —
// the existing single-field index on createdAt (see
// firestore.indexes.json's fieldOverrides) already covers it. Status
// and search filtering below are done client-side against the already
//-loaded snapshot, same pattern admin-dashboard.js uses for its events
// table, specifically to avoid needing more composite indexes.

import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  db,
  collectionGroup,
  query,
  orderBy,
  onSnapshot,
} from "./firebase-config.js";

protectAdminPage((userData, uid) => {
  initPaymentHistoryAdmin();
  initTopbarNotifications(uid);
});

// Same badge classes tickets.js uses for ticket status — .badge.valid/
// .used/.voided/.pending are defined in admin-style.css specifically for
// this issued/used/void/pending-refund state, unlike .status-pill's
// status-live/draft/closed classes which are for EVENT lifecycle, not
// payment status.
const STATUS_META = {
  void: { label: "Refunded", badgeClass: "voided" },
  used: { label: "Paid · Used", badgeClass: "used" },
  issued: { label: "Paid", badgeClass: "valid" },
};

const PENDING_REFUND_META = { label: "Refund Requested", badgeClass: "pending" };

let allPayments = [];
let currentFilter = "all";
let currentSearch = "";
let unsubscribe = null;

function initPaymentHistoryAdmin() {
  watchAllPayments();
  wireFilterTabs();
  wireSearch();
  wireExport();
  initSeasonCapacityWidget();
}

// ---------------------------------------------------------------------------
// LIVE QUERY — every ticket doc, every event, every user. Admin-only per
// firestore.rules (see header comment).
// ---------------------------------------------------------------------------
function watchAllPayments() {
  const ticketsRef = collectionGroup(db, "tickets");
  const q = query(ticketsRef, orderBy("createdAt", "desc"));

  if (unsubscribe) unsubscribe();

  unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      allPayments = snapshot.docs.map((d) => d.data());
      renderStats(allPayments);
      renderTable();
    },
    (err) => {
      console.error("Failed to load payment history:", err);
      const tbody = document.getElementById("paymentsTableBody");
      if (tbody) {
        tbody.innerHTML = `<tr class="empty-row"><td colspan="6">Couldn't load payment history. Please refresh.</td></tr>`;
      }
    }
  );
}

// ---------------------------------------------------------------------------
// STATUS — folds "issued but a refund is in flight" into its own bucket,
// distinct from a plain 'issued' payment and from a fully-'void' one.
// ---------------------------------------------------------------------------
function getEffectiveStatus(payment) {
  const raw = (payment.status || "issued").toLowerCase().trim();
  if (raw === "issued" && payment.refundRequestedAt) {
    return "pending_refund";
  }
  return raw;
}

// ---------------------------------------------------------------------------
// STATS
// ---------------------------------------------------------------------------
function renderStats(payments) {
  let totalRevenue = 0;
  let refundedAmount = 0;

  payments.forEach((p) => {
    const amount = Number(p.amount || 0);
    const effective = getEffectiveStatus(p);
    if (effective === "void" || effective === "pending_refund") {
      // A pending request isn't money back in the attendee's pocket yet,
      // but it's no longer "revenue" either — it's in the process of
      // leaving. Counting it here (rather than in Total Revenue) keeps
      // the two cards summing to the same total either way.
      refundedAmount += amount;
    } else {
      totalRevenue += amount;
    }
  });

  const paidCount = payments.filter((p) => {
    const effective = getEffectiveStatus(p);
    return effective !== "void" && effective !== "pending_refund";
  }).length;
  const avg = paidCount > 0 ? totalRevenue / paidCount : 0;
  const currency = payments[0]?.currency || "PHP";

  setText("statTotalRevenue", formatCurrency(totalRevenue, currency));
  setText("statTransactionCount", payments.length.toLocaleString());
  setText("statRefundedAmount", formatCurrency(refundedAmount, currency));
  setText("statAvgTransaction", formatCurrency(avg, currency));
}

// ---------------------------------------------------------------------------
// TABLE — filter + search applied client-side against allPayments, same
// pattern as admin-dashboard.js's events table.
//
// Filter chip semantics: "Paid" means any payment that actually went
// through and isn't refunded or mid-refund — that includes tickets
// already checked in (status: 'used'), not just unscanned ones (status:
// 'issued'). "Used" narrows that down to just the checked-in subset.
// "Refunded" now covers BOTH fully-refunded tickets (status: 'void')
// AND tickets with a refund request in flight (status still 'issued',
// but refundRequestedAt is set) — so an admin reviewing refunds sees
// pending requests in the same place they'll see the completed ones.
// ---------------------------------------------------------------------------
function matchesFilter(payment, filter) {
  const status = getEffectiveStatus(payment);
  if (filter === "all") return true;
  if (filter === "issued") return status !== "void" && status !== "pending_refund"; // "Paid" tab
  if (filter === "void") return status === "void" || status === "pending_refund"; // "Refunded" tab
  return status === filter; // "used" stays an exact match
}

// The STATUS column's label/color depends on which tab you're looking
// at, not just the raw Firestore status:
// - A pending refund request always shows as "Refund Requested"
//   (amber), regardless of tab — it's never actually "Paid" or "Used"
//   from here on out, and it's not yet "Refunded" either.
// - Under "All": show the literal status otherwise — "Paid" for
//   issued, the combined "Paid · Used" for checked-in tickets (so you
//   can still tell they've been paid AND scanned), "Refunded" for void.
// - Under "Paid": every visible row is labeled just "Paid" (green)
//   even if it's actually been scanned — that tab is about "did this
//   person pay", not "have they checked in yet".
// - Under "Used": every visible row is labeled just "Used" — these
//   rows are already known to be checked-in (that's what the filter
//   matched on), so the combined label would be redundant here.
// - Under "Refunded": literal status for the void rows ("Refunded");
//   pending rows keep showing "Refund Requested" so the two are never
//   confused for each other even though they share a tab.
function displayStatusFor(payment) {
  if (getEffectiveStatus(payment) === "pending_refund") return PENDING_REFUND_META;
  if (currentFilter === "issued") return STATUS_META.issued;
  if (currentFilter === "used") return { label: "Used", badgeClass: "used" };
  return STATUS_META[payment.status] || STATUS_META.issued;
}

function renderTable() {
  const tbody = document.getElementById("paymentsTableBody");
  if (!tbody) return;

  let filtered = allPayments;

  if (currentFilter !== "all") {
    filtered = filtered.filter((p) => matchesFilter(p, currentFilter));
  }

  if (currentSearch) {
    const s = currentSearch.toLowerCase();
    filtered = filtered.filter((p) =>
      (p.attendeeName || "").toLowerCase().includes(s) ||
      (p.attendeeEmail || "").toLowerCase().includes(s) ||
      (p.eventName || "").toLowerCase().includes(s) ||
      (p.ticketCode || "").toLowerCase().includes(s) ||
      (p.paymentId || "").toLowerCase().includes(s)
    );
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="6">${emptyStateMessage()}</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(paymentRowHtml).join("");
}

// Per-tab empty message, so e.g. an empty "Refunded" tab reads as
// "nothing to see here yet" rather than a generic "no matches" that
// looks like something might be broken.
function emptyStateMessage() {
  if (allPayments.length === 0) {
    return "No payments yet — once an attendee pays via GCash, their receipt shows up here.";
  }
  if (currentSearch) {
    return "No payments match your search.";
  }
  switch (currentFilter) {
    case "issued":
      return "No paid tickets right now.";
    case "used":
      return "No tickets have been checked in yet.";
    case "void":
      return "No refunds or pending refund requests yet.";
    default:
      return "No payments match these filters.";
  }
}

function paymentRowHtml(payment) {
  const meta = displayStatusFor(payment);
  const paidOn = payment.createdAt?.toDate ? payment.createdAt.toDate() : null;
  const paidOnLabel = paidOn
    ? paidOn.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })
    : "Processing…";

  const refBits = [];
  if (payment.ticketCode) refBits.push(`Ticket ${escapeHtml(payment.ticketCode)}`);
  if (payment.paymentId) refBits.push(`Ref ${escapeHtml(payment.paymentId)}`);

  return `
    <tr>
      <td>
        <div class="event-cell">
          <div>
            <div class="title">${escapeHtml(payment.attendeeName || "Unknown")}</div>
            <div class="venue">${escapeHtml(payment.attendeeEmail || "—")}</div>
          </div>
        </div>
      </td>
      <td>${escapeHtml(payment.eventName || "Event")}</td>
      <td>${formatCurrency(payment.amount, payment.currency || "PHP")}</td>
      <td style="font-size:12px; color:#666;">${refBits.length ? refBits.join(" &middot; ") : "—"}</td>
      <td><span class="badge ${meta.badgeClass}"><span class="dot"></span>${meta.label}</span></td>
      <td>${escapeHtml(paidOnLabel)}</td>
    </tr>
  `;
}

function wireFilterTabs() {
  const container = document.getElementById("statusFilterContainer");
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
  const input = document.getElementById("paymentSearchInput");
  if (!input) return;

  input.addEventListener("input", (e) => {
    currentSearch = e.target.value.trim();
    renderTable();
  });
}

// ---------------------------------------------------------------------------
// CSV EXPORT — exports whatever is currently filtered/searched, not
// necessarily the full unfiltered set, so what you see is what you get.
// ---------------------------------------------------------------------------
function wireExport() {
  const btn = document.getElementById("exportCsvBtn");
  if (!btn) return;

  btn.addEventListener("click", () => {
    let rows = allPayments;

    if (currentFilter !== "all") {
      rows = rows.filter((p) => matchesFilter(p, currentFilter));
    }
    if (currentSearch) {
      const s = currentSearch.toLowerCase();
      rows = rows.filter((p) =>
        (p.attendeeName || "").toLowerCase().includes(s) ||
        (p.attendeeEmail || "").toLowerCase().includes(s) ||
        (p.eventName || "").toLowerCase().includes(s) ||
        (p.ticketCode || "").toLowerCase().includes(s) ||
        (p.paymentId || "").toLowerCase().includes(s)
      );
    }

    if (rows.length === 0) {
      alert("Nothing to export for the current filters.");
      return;
    }

    // Revenue-by-event chart, same "exclude void" logic as the Total
    // Revenue stat card — a refunded payment didn't actually stay revenue.
    const revenueByEvent = new Map();
    rows.forEach((p) => {
      if (getEffectiveStatus(p) === "void") return;
      const name = p.eventName || "Unknown event";
      revenueByEvent.set(name, (revenueByEvent.get(name) || 0) + Number(p.amount || 0));
    });
    const topEvents = [...revenueByEvent.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);

    const reportRows = rows.map((p) => ({
      attendee: p.attendeeName || "",
      email: p.attendeeEmail || "",
      event: p.eventName || "",
      amount: Number(p.amount || 0),
      currency: p.currency || "PHP",
      status: displayStatusFor(p).label,
      ticketCode: p.ticketCode || "",
      paymentRef: p.paymentId || "",
      paidOn: p.createdAt?.toDate ? p.createdAt.toDate() : null,
    }));

    window.exportFormalReport({
      filename: `payment-history-${new Date().toISOString().slice(0, 10)}`,
      title: "Payment History Report",
      subtitle: "OLLC EventPass — Admin",
      summary: [
        { label: "TOTAL REVENUE", value: document.getElementById("statTotalRevenue")?.textContent || "—" },
        { label: "TRANSACTIONS", value: document.getElementById("statTransactionCount")?.textContent || "—" },
        { label: "REFUNDED", value: document.getElementById("statRefundedAmount")?.textContent || "—" },
        { label: "AVG. TRANSACTION", value: document.getElementById("statAvgTransaction")?.textContent || "—" },
      ],
      chart: topEvents.length
        ? {
            type: "bar",
            title: "Revenue by Event",
            labels: topEvents.map(([name]) => name),
            data: topEvents.map(([, total]) => total),
            label: "Revenue (₱)",
          }
        : null,
      columns: [
        { header: "Attendee", key: "attendee", width: 22 },
        { header: "Email", key: "email", width: 26 },
        { header: "Event", key: "event", width: 24 },
        { header: "Amount", key: "amount", width: 14, format: "currency" },
        { header: "Currency", key: "currency", width: 10 },
        { header: "Status", key: "status", width: 16 },
        { header: "Ticket Code", key: "ticketCode", width: 16 },
        { header: "Payment Ref", key: "paymentRef", width: 22 },
        { header: "Paid On", key: "paidOn", width: 20, format: "date" },
      ],
      rows: reportRows,
    });
  });
}

function csvEscape(value) {
  const str = String(value ?? "");
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------
function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function formatCurrency(amount, currency) {
  const value = Number(amount || 0);
  const symbol = currency === "PHP" ? "₱" : `${currency || ""} `;
  return `${symbol}${value.toLocaleString("en-PH", { minimumFractionDigits: 2 })}`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}