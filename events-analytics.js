import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import { db, collection, collectionGroup, getDocs } from "./firebase-config.js";
import { Chart, registerables } from "https://cdn.jsdelivr.net/npm/chart.js@4.4.4/+esm";
Chart.register(...registerables);

// Loaded dynamically (not as a static top-level import) on purpose: a
// failed static `import` throws before ANY code in this module runs —
// that's what happened last time a bad CDN path here left the sidebar
// capacity widget stuck on "Loading…" and every chart panel blank, even
// though none of that is related to this optional plugin. A dynamic
// import's failure is contained to just this try/catch instead, so the
// rest of the page still loads normally even if this one CDN request
// ever fails — the Venue Utilization chart just renders without the
// inline value labels.
async function loadDataLabelsPlugin() {
  try {
    const module = await import("https://cdn.jsdelivr.net/npm/chartjs-plugin-datalabels@2/+esm");
    Chart.register(module.default);
  } catch (error) {
    console.warn("chartjs-plugin-datalabels failed to load — charts will render without inline value labels.", error);
  }
}

protectAdminPage(async () => {
  initSeasonCapacityWidget();
  initTopbarNotifications();
  await loadDataLabelsPlugin();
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

// Exact match — firestore.rules' ticketStatusTransitionValid() confirms
// the only possible status values are "issued", "used", and "void".
function isVoided(status) {
  return status === "void";
}
function isUsed(status) {
  return status === "used";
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
      plugins: { legend: { display: false }, datalabels: { display: false } },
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
      plugins: { legend: { display: false }, datalabels: { display: false } },
      scales: { x: { beginAtZero: true, ticks: { callback: (v) => peso(v) } } },
    },
  });
}

// ---------------------------------------------------------------------------
// TICKET STATUS BREAKDOWN (donut chart) — always shows all three known
// statuses (issued/used/void), even at zero count, plus any unexpected
// status string that shows up in the data.
//
// Colors match firestore.rules' ticketStatusTransitionValid(), which is
// the actual source of truth for ticket status values: a ticket starts
// as "issued" and can only ever move to "used" or "void" — there is no
// "valid"/"voided" field value anywhere, those are just CSS class names
// used elsewhere for display. Keep this map in sync with that function.
//   issued -> blue-violet (#8b3fd1) — active, not yet scanned
//   used   -> amber       (#b8860b) — scanned/checked in
//   void   -> red         (#c0392b) — cancelled/voided
// Any other/unexpected status string falls back to a fixed palette
// instead of colliding with these three.
// ---------------------------------------------------------------------------
const STATUS_COLORS = {
  issued: "#8b3fd1",
  used: "#b8860b",
  void: "#c0392b",
};
const FALLBACK_COLORS = ["#3b6ee0", "#0fa968", "#6b7189", "#f5a623"];

// Any status other than issued/used/void is unexpected — a typo, a manual
// Firestore edit, or a future status that hasn't been added to
// STATUS_COLORS yet. Its color is picked by hashing the status text
// itself, not by where it happens to land in Object.entries(counts) —
// entry order depends on the order Firestore returns documents in, which
// isn't guaranteed stable across reloads. Hashing means the same unknown
// status string always gets the same color, every time.
function hashStatusToIndex(status, arrayLength) {
  let hash = 0;
  for (let i = 0; i < status.length; i++) {
    hash = (hash * 31 + status.charCodeAt(i)) >>> 0;
  }
  return hash % arrayLength;
}

function getStatusColor(status) {
  const key = String(status || "").toLowerCase();
  if (STATUS_COLORS[key]) return STATUS_COLORS[key];
  return FALLBACK_COLORS[hashStatusToIndex(key, FALLBACK_COLORS.length)];
}

function renderStatusBreakdown(tickets) {
  // Seed with every known status at 0 first, so Issued/Used/Void all
  // appear in the legend even when a status currently has zero tickets —
  // rather than only showing whichever statuses happen to exist in the
  // data right now (which is why "Issued" was disappearing entirely
  // while it sat at 0).
  const counts = { issued: 0, used: 0, void: 0 };

  tickets.forEach((t) => {
    // Normalize casing so "Used"/"used"/"USED" count as one slice instead
    // of silently splitting into separate wedges of the same status.
    const status = String(t.status || "unknown").toLowerCase();
    counts[status] = (counts[status] || 0) + 1;
  });

  const entries = Object.entries(counts);

  new Chart(document.getElementById("statusChart"), {
    type: "doughnut",
    data: {
      labels: entries.map(([status]) => status.charAt(0).toUpperCase() + status.slice(1)),
      datasets: [{
        data: entries.map(([, count]) => count),
        backgroundColor: entries.map(([status]) => getStatusColor(status)),
        borderWidth: 0,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: "bottom" },
        datalabels: { display: false },
        tooltip: {
          callbacks: {
            label(context) {
              const value = Number(context.raw || 0);
              const total = context.dataset.data.reduce((sum, count) => sum + Number(count || 0), 0);
              const percentage = total > 0 ? ((value / total) * 100).toFixed(1) : "0.0";
              return `${context.label}: ${value} (${percentage}%)`;
            },
          },
        },
      },
    },
  });
}

// Shared by any horizontal bar chart in this file whose wrapper div has a
// fixed CSS height: with a fixed height and a growing number of category
// rows, Chart.js packs the bars edge-to-edge with almost no gap between
// them. Sizing the wrapper based on the actual row count gives each bar
// consistent breathing room instead.
function ensureRowChartHeight(canvas, categoryCount, rowHeight, chromeHeight, minHeight) {
  const wrapper = canvas.parentElement;
  if (!wrapper) return;
  wrapper.style.height = `${Math.max(minHeight, categoryCount * rowHeight + chromeHeight)}px`;
}

// ---------------------------------------------------------------------------
// TOP EVENTS BY ATTENDANCE (horizontal bar chart, teal — matches the
// "Top Ranking Booths" reference style)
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

  const canvas = document.getElementById("topEventsChart");
  ensureRowChartHeight(canvas, ranked.length || 1, 52, 30, 200);

  new Chart(canvas, {
    type: "bar",
    data: {
      labels: ranked.length ? ranked.map(([name]) => name) : ["No data yet"],
      datasets: [{
        label: "Tickets issued",
        data: ranked.length ? ranked.map(([, count]) => count) : [0],
        backgroundColor: "#0aa38a",
        borderRadius: 6,
        barThickness: 22,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: "y",
      // categoryPercentage/barPercentage control how much of each row's
      // allotted vertical space the bar itself fills. Lowering both
      // (defaults are ~0.8/0.9) leaves a visible gap between consecutive
      // bars instead of them sitting almost flush against each other.
      categoryPercentage: 0.6,
      barPercentage: 0.7,
      plugins: { legend: { display: false }, datalabels: { display: false } },
      scales: {
        x: { beginAtZero: true, ticks: { precision: 0 } },
        y: { grid: { display: false } },
      },
    },
  });
}

// ---------------------------------------------------------------------------
// VENUE UTILIZATION (stacked horizontal bar chart — navy "Seats Filled"
// segment + gray "Total Capacity" segment, matching the reference design)
// Capacity field existence is unconfirmed, so this checks a few common
// names on the event doc. If NONE of your events have any of these fields,
// it falls back to a single-color bar of ticket counts (no percentage,
// since there's no capacity to measure against) instead of breaking or
// showing misleading 0% everywhere.
// ---------------------------------------------------------------------------
function getEventCapacity(ev) {
  return ev.capacity ?? ev.seatCapacity ?? ev.maxCapacity ?? ev.seats ?? ev.totalSeats ?? null;
}

// Draws the "70%" style label just past the end of each stacked bar.
// This has to be a manual canvas draw (not chartjs-plugin-datalabels)
// because the label sits outside the bar entirely, anchored to the
// venue's capacity value rather than to either dataset's own segment.
function makePercentageLabelPlugin(percentages) {
  return {
    id: "venuePercentageLabels",
    afterDatasetsDraw(chart) {
      const meta = chart.getDatasetMeta(0);
      const xScale = chart.scales.x;
      if (!xScale) return;
      const { ctx } = chart;
      ctx.save();
      ctx.font = "800 13px Inter, sans-serif";
      ctx.fillStyle = "#0b1257";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      meta.data.forEach((bar, i) => {
        const pct = percentages[i];
        if (pct == null) return;
        ctx.fillText(`${pct}%`, xScale.right + 10, bar.y);
      });
      ctx.restore();
    },
  };
}

// The "Seats Filled" (navy) bar segment shows its value as a white label
// centered inside the bar by default. That only reads correctly if the
// segment is wide enough on screen to actually contain the text — for
// small values (e.g. "41" on an axis that runs into the hundreds/
// thousands) the navy segment is only a handful of pixels wide, so a
// centered white label spills out onto the light-gray "Total Capacity"
// segment beside it and becomes invisible there.
//
// This measures the rendered label against the bar's actual pixel width
// (using the same font datalabels will draw with) so the color/position
// logic below can fall back to placing the label just past the end of
// the bar, in dark text, whenever it wouldn't otherwise fit.
function labelFitsInBar(ctx) {
  const value = ctx.dataset.data[ctx.dataIndex];
  if (!value) return true; // nothing to fit — irrelevant either way

  const meta = ctx.chart.getDatasetMeta(ctx.datasetIndex);
  const bar = meta.data[ctx.dataIndex];
  if (!bar) return true;

  const barWidthPx = Math.abs(bar.width ?? 0);
  const text = Number(value).toLocaleString("en-PH");

  const canvasCtx = ctx.chart.ctx;
  canvasCtx.save();
  canvasCtx.font = "700 11.5px Inter, sans-serif";
  const textWidthPx = canvasCtx.measureText(text).width;
  canvasCtx.restore();

  const horizontalPadding = 10; // matches datalabels' implicit inner spacing
  return barWidthPx >= textWidthPx + horizontalPadding;
}

// The chart's canvas has no fixed height of its own — it stretches to
// fill whatever its wrapper div is sized to (standard Chart.js
// responsive:true behavior). With a short, fixed wrapper height and 4+
// venue rows, each bar gets squeezed into a thin sliver, and a label
// placed just past the end of a tiny "Seats Filled" segment then sits
// close enough to the next row's bar that it reads as belonging to the
// wrong venue. ensureRowChartHeight (defined above, shared with the Top
// Events chart) gives the wrapper a height proportional to the number of
// venues, keeping each row's bar and label anchored to its own row.
function ensureVenueChartHeight(canvas, categoryCount) {
  ensureRowChartHeight(canvas, categoryCount, 56, 40, 220);
}

function renderVenueUtilization(events, tickets) {
  const ticketCountByVenue = {};
  tickets.forEach((t) => {
    const venue = t.venue || "Unassigned";
    ticketCountByVenue[venue] = (ticketCountByVenue[venue] || 0) + 1;
  });

  const anyCapacityFound = events.some((ev) => getEventCapacity(ev) != null);
  const canvas = document.getElementById("venueUtilizationChart");

  if (!anyCapacityFound) {
    // Fallback: no seat capacity field anywhere yet, so there's nothing
    // to compute a percentage against — show ticket counts as a plain
    // single-color bar instead of a misleading 0%-everywhere stacked bar.
    const entries = Object.entries(ticketCountByVenue).sort((a, b) => b[1] - a[1]);

    ensureVenueChartHeight(canvas, entries.length || 1);

    new Chart(canvas, {
      type: "bar",
      data: {
        labels: entries.length ? entries.map(([venue]) => venue) : ["No data yet"],
        datasets: [{
          label: "Tickets",
          data: entries.length ? entries.map(([, count]) => count) : [0],
          backgroundColor: "#e08e00",
          borderRadius: 6,
          barThickness: 22,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: "y",
        layout: { padding: { right: 10 } },
        plugins: {
          legend: { display: false },
          datalabels: {
            font: { weight: "700" },
            formatter: (value) => (value > 0 ? value.toLocaleString("en-PH") : ""),
            // Single-color bar has the same narrow-segment risk as the
            // stacked chart below, so it gets the same fit check: white
            // label inside the bar when there's room, dark label just
            // past the bar's end when there isn't.
            color: (ctx) => (labelFitsInBar(ctx) ? "#fff" : "#0b1257"),
            anchor: (ctx) => (labelFitsInBar(ctx) ? "center" : "end"),
            align: (ctx) => (labelFitsInBar(ctx) ? "center" : "end"),
            offset: (ctx) => (labelFitsInBar(ctx) ? 0 : 4),
          },
        },
        scales: {
          x: { beginAtZero: true, ticks: { precision: 0 } },
          y: { grid: { display: false } },
        },
      },
    });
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
  const labels = entries.map(([venue]) => venue);
  const filled = entries.map(([, s]) => s.registered);
  const capacities = entries.map(([, s]) => s.capacity);
  // Remaining segment is clamped to 0 so a venue that's over capacity
  // (registered > capacity) doesn't produce a negative bar segment —
  // its percentage is separately capped at 100% below.
  const remaining = entries.map(([, s]) => Math.max(s.capacity - s.registered, 0));
  const percentages = entries.map(([, s]) =>
    s.capacity ? Math.min(100, Math.round((s.registered / s.capacity) * 100)) : null
  );

  ensureVenueChartHeight(canvas, labels.length || 1);

  new Chart(canvas, {
    type: "bar",
    data: {
      labels: labels.length ? labels : ["No data yet"],
      datasets: [
        {
          label: "Seats Filled",
          data: labels.length ? filled : [0],
          backgroundColor: "#0b1257",
          stack: "utilization",
          borderRadius: 4,
          barThickness: 26,
        },
        {
          label: "Total Capacity",
          data: labels.length ? remaining : [0],
          backgroundColor: "#d7dbe8",
          stack: "utilization",
          borderRadius: 4,
          barThickness: 26,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: "y",
      layout: { padding: { right: 46 } },
      plugins: {
        legend: { position: "top", align: "start", labels: { boxWidth: 12, boxHeight: 12 } },
        datalabels: {
          font: { weight: "700", size: 11.5 },
          formatter: (value, ctx) => {
            if (!value) return "";
            // The gray "remaining" segment shows the venue's TOTAL
            // capacity (matching the reference design), not the leftover
            // seat count — the leftover number on its own isn't useful
            // at a glance the way "total capacity" is.
            const isCapacitySegment = ctx.datasetIndex === 1;
            const displayValue = isCapacitySegment ? capacities[ctx.dataIndex] : value;
            return displayValue.toLocaleString("en-PH");
          },
          // The navy "Seats Filled" segment defaults to a white label
          // centered inside the bar. For small filled values that segment
          // is too thin to actually contain the text, so the white label
          // spills onto the light-gray "Total Capacity" segment next to
          // it and disappears (that's the bug being fixed here).
          // labelFitsInBar() checks the real rendered width; when it
          // doesn't fit we switch to a dark label anchored just past the
          // end of the navy segment instead. The gray segment's label
          // (capacity) is unaffected — it's already a wide bar and uses
          // dark text on a light background.
          //
          // The gray "Total Capacity" segment used to center its label
          // in the middle of the bar. For a venue with low utilization
          // that gray bar stretches most of the chart's width, so the
          // number ended up landing far from the row's venue name and
          // navy segment — it read as an unrelated floating value rather
          // than "this row's capacity". Anchoring it to the *end* of
          // that venue's own bar instead keeps it clearly attached to
          // the row it belongs to, no matter how wide the bar is.
          color: (ctx) => {
            if (ctx.datasetIndex !== 0) return "#33333f";
            return labelFitsInBar(ctx) ? "#fff" : "#0b1257";
          },
          anchor: (ctx) => {
            if (ctx.datasetIndex === 1) return "end";
            return !labelFitsInBar(ctx) ? "end" : "center";
          },
          align: (ctx) => {
            if (ctx.datasetIndex === 1) return "end";
            return !labelFitsInBar(ctx) ? "end" : "center";
          },
          offset: (ctx) => {
            if (ctx.datasetIndex === 1) return 6;
            return !labelFitsInBar(ctx) ? 4 : 0;
          },
        },
      },
      scales: {
        x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } },
        y: { stacked: true, grid: { display: false } },
      },
    },
    plugins: [makePercentageLabelPlugin(percentages)],
  });
}