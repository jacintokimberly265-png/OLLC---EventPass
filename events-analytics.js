import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { db, collection, collectionGroup, getDocs } from "./firebase-config.js";

// Chart.js imported directly as an ES module (rather than relying on a
// separate global <script> tag in events-analytics.html) so it's
// guaranteed to be loaded and ready before any chart code below runs —
// no race condition, no dependency on script tag load order/timing.
// Unlike the UMD build (which exposes everything pre-registered on the
// global window.Chart object), the ESM build exports Chart + individual
// pieces (controllers, scales, plugins) as named exports and expects you
// to register what you use — registerables bundles "all of them", which
// matches the UMD build's automatic-registration behavior.
import { Chart, registerables } from "https://cdn.jsdelivr.net/npm/chart.js@4.4.4/+esm";
Chart.register(...registerables);

protectAdminPage(() => {
  initAnalytics();
});

// SCHEMA NOTES (confirmed from your actual Firestore data):
//   events/{eventId}:  { name, venue, price, status, eventDate, description, image }
//     — no confirmed capacity field; code below checks a few common names
//       and falls back gracefully if none exist.
//   events/{eventId}/tickets/{ticketId}:  { amount, eventName, eventId, venue,
//     status, createdAt, attendeeName, attendeeEmail, ticketCode, ... }
//     — nested under each event, so a collectionGroup query is required to
//       read tickets across every event at once.
//     — status values beyond "issued" are unconfirmed, so status breakdown
//       and revenue exclusion use loose pattern matching (see isVoided/isUsed
//       below) rather than hardcoded exact strings. Once you confirm the
//       real values, this can be tightened to exact matches.

async function initAnalytics() {
  const [ticketsSnap, eventsSnap] = await Promise.all([
    getDocs(collectionGroup(db, "tickets")),
    getDocs(collection(db, "events")),
  ]);

  const tickets = ticketsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const events = eventsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  renderStats(tickets, events);
  renderRegistrationsOverTime(tickets);
  renderRevenueByEvent(tickets);
  renderStatusBreakdown(tickets);
  renderTopEvents(tickets);
  renderVenueUtilization(events, tickets);
}

function peso(amount) {
  return `₱${Number(amount || 0).toLocaleString("en-PH", { maximumFractionDigits: 0 })}`;
}

// Loose pattern matching since exact status strings aren't confirmed yet.
function isVoided(status) {
  return typeof status === "string" && /void|cancel/i.test(status);
}
function isUsed(status) {
  return typeof status === "string" && /used|checked/i.test(status);
}

function getTicketAmount(t) {
  // "amount" is the confirmed field name on tickets; "price" kept as a
  // fallback in case older tickets were written before this field existed.
  return Number(t.amount ?? t.price ?? 0);
}

// ---------------------------------------------------------------------------
// STAT CARDS
// ---------------------------------------------------------------------------
function renderStats(tickets, events) {
  const nonVoided = tickets.filter((t) => !isVoided(t.status));
  const totalRevenue = nonVoided.reduce((sum, t) => sum + getTicketAmount(t), 0);
  const avgPrice = nonVoided.length ? totalRevenue / nonVoided.length : 0;

  document.getElementById("statRevenue").textContent = peso(totalRevenue);
  document.getElementById("statTicketsIssued").textContent = tickets.length;
  document.getElementById("statAvgPrice").textContent = peso(avgPrice);
  document.getElementById("statActiveEvents").textContent = events.length;
}

// ---------------------------------------------------------------------------
// REGISTRATIONS OVER TIME (line chart, grouped by day)
// ---------------------------------------------------------------------------
function renderRegistrationsOverTime(tickets) {
  const countsByDay = {};

  tickets.forEach((t) => {
    if (!t.createdAt?.toDate) return;
    const dateKey = t.createdAt.toDate().toLocaleDateString("en-CA");
    countsByDay[dateKey] = (countsByDay[dateKey] || 0) + 1;
  });

  const sortedDates = Object.keys(countsByDay).sort();
  const labels = sortedDates.map((d) =>
    new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" })
  );
  const data = sortedDates.map((d) => countsByDay[d]);

  new Chart(document.getElementById("registrationsChart"), {
    type: "line",
    data: {
      labels: labels.length ? labels : ["No data yet"],
      datasets: [{
        label: "Tickets issued",
        data: data.length ? data : [0],
        borderColor: "#3b6ee0",
        backgroundColor: "rgba(59, 110, 224, 0.1)",
        fill: true,
        tension: 0.3,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
    },
  });
}

// ---------------------------------------------------------------------------
// REVENUE BY EVENT (bar chart)
// ---------------------------------------------------------------------------
function renderRevenueByEvent(tickets) {
  const revenueByEvent = {};

  tickets
    .filter((t) => !isVoided(t.status))
    .forEach((t) => {
      const name = t.eventName || t.event_name || "Unknown event";
      revenueByEvent[name] = (revenueByEvent[name] || 0) + getTicketAmount(t);
    });

  const entries = Object.entries(revenueByEvent).sort((a, b) => b[1] - a[1]);

  new Chart(document.getElementById("revenueChart"), {
    type: "bar",
    data: {
      labels: entries.length ? entries.map((e) => e[0]) : ["No data yet"],
      datasets: [{
        label: "Revenue",
        data: entries.length ? entries.map((e) => e[1]) : [0],
        backgroundColor: "#3b6ee0",
        borderRadius: 6,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: "y",
      plugins: { legend: { display: false } },
      scales: { x: { beginAtZero: true, ticks: { callback: (v) => peso(v) } } },
    },
  });
}

// ---------------------------------------------------------------------------
// TICKET STATUS BREAKDOWN (donut chart) — groups by whatever status
// strings actually appear in the data, rather than assuming fixed values.
// ---------------------------------------------------------------------------
function renderStatusBreakdown(tickets) {
  const counts = {};
  tickets.forEach((t) => {
    const status = t.status || "unknown";
    counts[status] = (counts[status] || 0) + 1;
  });

  const palette = ["#0fa968", "#3b6ee0", "#e0345c", "#f5a623", "#8b3fd1", "#6b7189"];
  const entries = Object.entries(counts);

  new Chart(document.getElementById("statusChart"), {
    type: "doughnut",
    data: {
      labels: entries.length ? entries.map(([status]) => status) : ["No data yet"],
      datasets: [{
        data: entries.length ? entries.map(([, count]) => count) : [1],
        backgroundColor: entries.map((_, i) => palette[i % palette.length]),
        borderWidth: 0,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom" } },
    },
  });
}

// ---------------------------------------------------------------------------
// TOP EVENTS BY ATTENDANCE (ranked list)
// ---------------------------------------------------------------------------
function renderTopEvents(tickets) {
  const countByEvent = {};
  tickets.forEach((t) => {
    const name = t.eventName || t.event_name || "Unknown event";
    countByEvent[name] = (countByEvent[name] || 0) + 1;
  });

  const ranked = Object.entries(countByEvent)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  const container = document.getElementById("topEventsList");

  if (ranked.length === 0) {
    container.innerHTML = `<p class="empty-row">No ticket data yet.</p>`;
    return;
  }

  const maxCount = ranked[0][1];

  container.innerHTML = ranked
    .map(([name, count], i) => `
      <div class="rank-item">
        <div class="rank-item__num">${i + 1}</div>
        <div class="rank-item__body">
          <div class="rank-item__top">
            <span class="rank-item__name">${name}</span>
            <span class="rank-item__count">${count} tickets</span>
          </div>
          <div class="capacity-bar"><div class="capacity-bar__fill" style="width:${(count / maxCount) * 100}%"></div></div>
        </div>
      </div>`)
    .join("");
}

// ---------------------------------------------------------------------------
// VENUE UTILIZATION
// Capacity field existence is unconfirmed, so this checks a few common
// names on the event doc. If NONE of your events have any of these fields,
// it falls back to showing ticket counts per venue (relative bar, no
// percentage) instead of breaking or showing misleading 0% everywhere.
// ---------------------------------------------------------------------------
function getEventCapacity(ev) {
  return ev.capacity ?? ev.seatCapacity ?? ev.maxCapacity ?? ev.seats ?? ev.totalSeats ?? null;
}

function renderVenueUtilization(events, tickets) {
  const ticketCountByVenue = {};
  tickets.forEach((t) => {
    const venue = t.venue || "Unassigned";
    ticketCountByVenue[venue] = (ticketCountByVenue[venue] || 0) + 1;
  });

  const anyCapacityFound = events.some((ev) => getEventCapacity(ev) != null);
  const container = document.getElementById("venueUtilizationList");

  if (!anyCapacityFound) {
    // Fallback: relative ticket counts per venue, no capacity data available.
    const entries = Object.entries(ticketCountByVenue).sort((a, b) => b[1] - a[1]);

    if (entries.length === 0) {
      container.innerHTML = `<p class="empty-row">No venue data yet.</p>`;
      return;
    }

    const max = entries[0][1];
    container.innerHTML = `
      <p style="font-size:12.5px; color:var(--muted,#6b7189); margin:0 0 12px;">
        No seat capacity field found on your events yet — showing ticket counts per venue instead.
      </p>` +
      entries
        .map(([venue, count]) => `
          <div class="venue-item">
            <div style="width:100%">
              <div style="display:flex; justify-content:space-between;">
                <span class="name">${venue}</span>
                <span class="cap">${count} tickets</span>
              </div>
              <div class="capacity-bar"><div class="capacity-bar__fill" style="width:${(count / max) * 100}%"></div></div>
            </div>
          </div>`)
        .join("");
    return;
  }

  // Capacity data exists on at least some events — aggregate properly.
  const byVenue = {};
  events.forEach((ev) => {
    const venue = ev.venue || "Unassigned";
    const cap = getEventCapacity(ev);
    if (!byVenue[venue]) byVenue[venue] = { registered: 0, capacity: 0 };
    if (cap != null) byVenue[venue].capacity += Number(cap) || 0;
  });
  Object.entries(ticketCountByVenue).forEach(([venue, count]) => {
    if (!byVenue[venue]) byVenue[venue] = { registered: 0, capacity: 0 };
    byVenue[venue].registered = count;
  });

  const entries = Object.entries(byVenue);
  container.innerHTML = entries
    .map(([venue, stats]) => {
      const pct = stats.capacity ? Math.min(100, Math.round((stats.registered / stats.capacity) * 100)) : 0;
      return `
        <div class="venue-item">
          <div style="width:100%">
            <div style="display:flex; justify-content:space-between;">
              <span class="name">${venue}</span>
              <span class="cap">${stats.registered} / ${stats.capacity || "?"}</span>
            </div>
            <div class="capacity-bar"><div class="capacity-bar__fill" style="width:${pct}%"></div></div>
          </div>
        </div>`;
    })
    .join("");
}