import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import { db, collection, collectionGroup, getDocs } from "./firebase-config.js";

// Chart.js comes from the vendored /vendor/chartjs/chart.umd.js that
// events-analytics.html already loads before this module runs, so there is
// no static CDN import here that could take the whole page down if the CDN
// is unreachable (and no second copy of Chart.js on the page).
const { Chart } = window;
if (!Chart) {
  console.error("Chart.js did not load — check /vendor/chartjs/chart.umd.js");
} else if (Chart.registerables) {
  Chart.register(...Chart.registerables);
}

protectAdminPage(async (userData, uid) => {
  initSeasonCapacityWidget();
  initTopbarNotifications(uid);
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

// Re-rendering on filter change creates charts on the same canvases, so any
// existing chart on that canvas is destroyed first.
function newChart(canvas, config) {
  Chart.getChart(canvas)?.destroy();
  return new Chart(canvas, config);
}

// Module-scoped (not local to initAnalytics) so wireExport(), called
// once at page load, can still read the latest tickets/events at the
// moment the Export button is actually clicked — same pattern
// registrations.js uses with its module-scoped allTickets.
let allTickets = [];
let allEvents = [];
let allVenues = [];
// Lookup of venue info by lowercased venue name AND lowercased doc id, so
// an event/ticket's "venue" string resolves to the venues collection
// whether it stores the venue's name or its id.
let venueByKey = new Map();

function showAnalyticsError(message) {
  const content = document.querySelector(".content");
  if (!content) return;
  let banner = document.getElementById("analyticsError");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "analyticsError";
    banner.className = "panel";
    banner.style.cssText = "border-left:4px solid #c0392b; padding:14px 18px; color:#c0392b; font-weight:600;";
    content.prepend(banner);
  }
  banner.textContent = message;
}

// Runs one render step in isolation so a failure in one chart doesn't stop
// the others from drawing.
function safeRender(name, fn) {
  try {
    fn();
  } catch (err) {
    console.error(`Analytics: ${name} failed to render`, err);
  }
}

async function initAnalytics() {
  // Wired first so the Export button works regardless of what happens below.
  wireExport();

  try {
    const [ticketsSnap, eventsSnap, venuesSnap] = await Promise.all([
      getDocs(collectionGroup(db, "tickets")),
      getDocs(collection(db, "events")),
      // Venue capacity is the source of truth for utilization %. If this
      // read fails, the page still loads and falls back to ticket counts.
      getDocs(collection(db, "venues")).catch((err) => {
        console.warn("Analytics: could not read venues — utilization % unavailable", err);
        return null;
      }),
    ]);

    // id goes AFTER the spread so a stray "id" field stored inside a
    // document can never overwrite the real Firestore document ID.
    allTickets = ticketsSnap.docs.map((d) => ({
      ...d.data(),
      id: d.id,
      parentEventId: d.ref.parent?.parent?.id || null,
    }));
    allEvents = eventsSnap.docs.map((d) => ({ ...d.data(), id: d.id }));
    allVenues = venuesSnap ? venuesSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];

    venueByKey = new Map();
    allVenues.forEach((v) => {
      const cap = Number(v.capacity);
      const info = { name: v.name || v.id, capacity: cap > 0 ? cap : null };
      if (v.name) venueByKey.set(venueKey(v.name), info);
      venueByKey.set(venueKey(v.id), info);
    });
  } catch (err) {
    console.error("Analytics: failed to load data from Firestore", err);
    showAnalyticsError(
      err && err.code === "permission-denied"
        ? "Couldn't load analytics: Firestore denied access (check the rules for the tickets collection group)."
        : "Couldn't load analytics data. Please refresh and try again."
    );
    return;
  }

  setupFilters();
  renderAll();
}

// ---------------------------------------------------------------------------
// FILTERS (date range on ticket purchase date + single event)
// ---------------------------------------------------------------------------
const filters = { from: "", to: "", eventId: "" };

function ticketEventId(t) {
  return t.parentEventId || t.eventId || t.event_id || null;
}

function getFilteredEvents() {
  return filters.eventId ? allEvents.filter((e) => e.id === filters.eventId) : allEvents;
}

// Event filter only — used by Venue Utilization, which is about seats sold
// vs. seats offered overall and so ignores the date range.
function getEventScopedTickets() {
  return filters.eventId ? allTickets.filter((t) => ticketEventId(t) === filters.eventId) : allTickets;
}

function getFilteredTickets() {
  const from = filters.from ? new Date(`${filters.from}T00:00:00`) : null;
  const to = filters.to ? new Date(`${filters.to}T23:59:59.999`) : null;
  return getEventScopedTickets().filter((t) => {
    if (!from && !to) return true;
    const d = t.createdAt?.toDate ? t.createdAt.toDate() : null;
    if (!d) return false;
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  });
}

function describeFilters() {
  const parts = [];
  if (filters.from || filters.to) {
    parts.push(`Period: ${filters.from || "start"} to ${filters.to || "latest"}`);
  }
  if (filters.eventId) {
    const ev = allEvents.find((e) => e.id === filters.eventId);
    parts.push(`Event: ${ev?.name || filters.eventId}`);
  }
  return parts.join(" · ");
}

function renderAll() {
  const tickets = getFilteredTickets();
  const events = getFilteredEvents();
  safeRender("stats", () => renderStats(tickets, events));
  safeRender("registrations chart", () => renderRegistrationsOverTime(tickets));
  safeRender("revenue chart", () => renderRevenueByEvent(tickets));
  safeRender("status chart", () => renderStatusBreakdown(tickets));
  safeRender("top events chart", () => renderTopEvents(tickets));
  safeRender("venue chart", () => renderVenueUtilization(events, getEventScopedTickets()));
}

function setupFilters() {
  const fromEl = document.getElementById("filterFrom");
  const toEl = document.getElementById("filterTo");
  const eventEl = document.getElementById("filterEvent");
  const resetEl = document.getElementById("filterReset");
  if (!fromEl || !toEl || !eventEl) return;

  [...allEvents]
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
    .forEach((ev) => {
      const opt = document.createElement("option");
      opt.value = ev.id;
      opt.textContent = ev.name || ev.id;
      eventEl.appendChild(opt);
    });

  const apply = () => {
    filters.from = fromEl.value;
    filters.to = toEl.value;
    filters.eventId = eventEl.value;
    toEl.min = fromEl.value || "";
    fromEl.max = toEl.value || "";
    renderAll();
  };

  fromEl.addEventListener("change", apply);
  toEl.addEventListener("change", apply);
  eventEl.addEventListener("change", apply);
  resetEl?.addEventListener("click", () => {
    fromEl.value = "";
    toEl.value = "";
    eventEl.value = "";
    apply();
  });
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
  document.getElementById("statTicketsIssued").textContent = nonVoided.length;
  document.getElementById("statAvgPrice").textContent = peso(avgPrice);
  const activeEvents = events.filter(
    (e) => String(e.status || "").toLowerCase() === "upcoming"
  );
  document.getElementById("statActiveEvents").textContent = activeEvents.length;
}

// ---------------------------------------------------------------------------
// REGISTRATIONS OVER TIME (line chart, grouped by day)
// ---------------------------------------------------------------------------

// Every calendar day from the start to the end of the range (the chosen
// filter dates, else first/last day with data), so quiet days show as 0
// instead of being skipped. Falls back to just the days with data if the
// range is empty/inverted or longer than ~2 years.
function buildDayRange(sortedDates, from, to) {
  const startKey = from || sortedDates[0];
  const endKey = to || sortedDates[sortedDates.length - 1];
  if (!startKey || !endKey || startKey > endKey) return sortedDates;
  const keys = [];
  const cursor = new Date(`${startKey}T12:00:00`);
  const end = new Date(`${endKey}T12:00:00`);
  while (cursor <= end && keys.length <= 731) {
    keys.push(cursor.toLocaleDateString("en-CA"));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys.length > 731 ? sortedDates : keys;
}
function renderRegistrationsOverTime(tickets) {
  const countsByDay = {};

  tickets.forEach((t) => {
    if (isVoided(t.status)) return;
    if (!t.createdAt?.toDate) return;
    const dateKey = t.createdAt.toDate().toLocaleDateString("en-CA");
    countsByDay[dateKey] = (countsByDay[dateKey] || 0) + 1;
  });

  const sortedDates = Object.keys(countsByDay).sort();
  const dayKeys = buildDayRange(sortedDates, filters.from, filters.to);
  // T12:00 (local) avoids the UTC-midnight parse that can show the
  // previous day for users west of UTC.
  const labels = dayKeys.map((d) =>
    new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })
  );
  const data = dayKeys.map((d) => countsByDay[d] || 0);

  newChart(document.getElementById("registrationsChart"), {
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

  newChart(document.getElementById("revenueChart"), {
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

  newChart(document.getElementById("statusChart"), {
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
  tickets.filter((t) => !isVoided(t.status)).forEach((t) => {
    const name = t.eventName || t.event_name || "Unknown event";
    countByEvent[name] = (countByEvent[name] || 0) + 1;
  });

  const ranked = Object.entries(countByEvent)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  const canvas = document.getElementById("topEventsChart");
  ensureRowChartHeight(canvas, ranked.length || 1, 52, 30, 200);

  newChart(canvas, {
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
function venueKey(value) {
  return String(value ?? "").trim().toLowerCase();
}

// Resolves a raw venue string from an event/ticket to the venue's real
// name from the venues collection (case/whitespace-insensitive), so
// "Gym", "gym " and the venue doc id all land in the same bucket.
function canonicalVenueName(raw) {
  const key = venueKey(raw);
  if (!key) return "Unassigned";
  const hit = venueByKey.get(key);
  return hit ? hit.name : String(raw).trim();
}

// Capacity for ONE event: the event's own capacity field if it has one
// (an event can cap attendance below the venue's size), otherwise the
// capacity of the venue it is hosted at (venues.capacity).
function getEventCapacity(ev) {
  const own = ev.capacity ?? ev.seatCapacity ?? ev.maxCapacity ?? ev.seats ?? ev.totalSeats ?? null;
  if (own != null && Number(own) > 0) return Number(own);
  return venueByKey.get(venueKey(ev.venue))?.capacity ?? null;
}

// Draws each row's "seats filled / total capacity · NN%" summary just
// past the end of the plotted bars, in one fixed column shared by every
// row (same x for all of them — only the y, taken from each row's own
// bar, differs). This has to be a manual canvas draw (not
// chartjs-plugin-datalabels) because it sits outside the bar entirely.
//
// The capacity number used to be drawn separately, anchored to the end
// of that specific venue's own gray bar. Venues have wildly different
// capacities sharing one axis, though — a small venue's bar ends early,
// so its capacity number landed by itself out in empty axis space, far
// from the venue's row label and not visibly touching anything. Folding
// it into this fixed right-hand column (next to the percentage, which
// never had that problem) keeps it clearly attached to its row instead.
function makeVenueSummaryLabelPlugin(filled, capacities, percentages) {
  return {
    id: "venueSummaryLabels",
    afterDatasetsDraw(chart) {
      const meta = chart.getDatasetMeta(0);
      const xScale = chart.scales.x;
      if (!xScale) return;
      const { ctx } = chart;
      ctx.save();
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      meta.data.forEach((bar, i) => {
        const cap = capacities[i];
        const pct = percentages[i];
        if (!cap && pct == null) return;

        const filledText = Number(filled[i] || 0).toLocaleString("en-PH");
        const capText = cap != null ? Number(cap).toLocaleString("en-PH") : "—";

        ctx.font = "700 11.5px Inter, sans-serif";
        ctx.fillStyle = "#5b628f";
        const ratioText = `${filledText} / ${capText}`;
        ctx.fillText(ratioText, xScale.right + 10, bar.y);

        if (pct != null) {
          const ratioWidth = ctx.measureText(ratioText).width;
          ctx.font = "800 13px Inter, sans-serif";
          ctx.fillStyle = "#0b1257";
          ctx.fillText(`${pct}%`, xScale.right + 10 + ratioWidth + 10, bar.y);
        }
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
// This measures a label's rendered width against a bar's actual pixel
// width (using the same font the value-label plugin below draws with) to
// decide whether it can sit centered inside the bar, or needs to move
// outside it.
function textFitsInBarWidth(chart, text, barWidthPx) {
  const { ctx } = chart;
  ctx.save();
  ctx.font = "700 11.5px Inter, sans-serif";
  const textWidthPx = ctx.measureText(text).width;
  ctx.restore();
  const horizontalPadding = 10;
  return barWidthPx >= textWidthPx + horizontalPadding;
}

// Draws the "Seats Filled" value label manually, instead of via
// chartjs-plugin-datalabels.
//
// Why manual: chartjs-plugin-datalabels' anchor:'end'/align:'end' is
// meant to push a label further along the bar's own length (i.e.
// further right, for a horizontal bar). On a *stacked* horizontal bar,
// though, that combination doesn't reliably resolve to a horizontal
// offset — in practice it drifted the label down by roughly half a row
// instead. Drawing it directly with the bar element's own real `y`
// (the same approach makeVenueSummaryLabelPlugin uses) avoids that.
function makeVenueValueLabelsPlugin(filled) {
  return {
    id: "venueValueLabels",
    afterDatasetsDraw(chart) {
      const meta = chart.getDatasetMeta(0); // "Seats Filled" bar elements
      const xScale = chart.scales.x;
      if (!xScale) return;
      const { ctx } = chart;
      const zeroX = xScale.getPixelForValue(0);

      ctx.save();
      ctx.font = "700 11.5px Inter, sans-serif";
      ctx.textBaseline = "middle";

      meta.data.forEach((bar, i) => {
        const filledVal = filled[i];
        const rowY = bar.y; // same y source the working percentage labels use

        // "Seats Filled" value — centered inside the navy segment when it
        // fits, otherwise dark text just past the segment's end.
        if (filledVal) {
          const text = Number(filledVal).toLocaleString("en-PH");
          const barWidthPx = Math.abs(bar.width ?? 0);
          if (textFitsInBarWidth(chart, text, barWidthPx)) {
            ctx.fillStyle = "#fff";
            ctx.textAlign = "center";
            ctx.fillText(text, zeroX + barWidthPx / 2, rowY);
          } else {
            ctx.fillStyle = "#0b1257";
            ctx.textAlign = "left";
            ctx.fillText(text, zeroX + barWidthPx + 4, rowY);
          }
        }
      });

      ctx.restore();
    },
  };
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

// Draws the ticket-count value label on the no-capacity fallback chart
// manually, for the same reason as makeVenueValueLabelsPlugin above:
// centered white text inside a bar only works when the bar is wide
// enough to contain it, so this falls back to dark text just past the
// bar's end when it isn't, using the bar element's own y directly rather
// than the third-party plugin's anchor/align resolution.
function makeSingleBarValueLabelsPlugin(values) {
  return {
    id: "singleBarValueLabels",
    afterDatasetsDraw(chart) {
      const meta = chart.getDatasetMeta(0);
      const xScale = chart.scales.x;
      if (!xScale) return;
      const { ctx } = chart;
      const zeroX = xScale.getPixelForValue(0);

      ctx.save();
      ctx.font = "700 11.5px Inter, sans-serif";
      ctx.textBaseline = "middle";

      meta.data.forEach((bar, i) => {
        const value = values[i];
        if (!value) return;
        const text = Number(value).toLocaleString("en-PH");
        const barWidthPx = Math.abs(bar.width ?? 0);
        const rowY = bar.y;

        if (textFitsInBarWidth(chart, text, barWidthPx)) {
          ctx.fillStyle = "#fff";
          ctx.textAlign = "center";
          ctx.fillText(text, zeroX + barWidthPx / 2, rowY);
        } else {
          ctx.fillStyle = "#0b1257";
          ctx.textAlign = "left";
          ctx.fillText(text, zeroX + barWidthPx + 4, rowY);
        }
      });

      ctx.restore();
    },
  };
}

// ---------------------------------------------------------------------------
// EXPORT — one row per event (revenue, ticket counts, capacity/fill),
// same window.exportFormalReport() call every other admin page uses
// (see report-export.js). Unlike Registrations (one row per ticket),
// this page's natural export unit is one row per EVENT, since that's
// what every chart on this page is already aggregated by.
// ---------------------------------------------------------------------------
function wireExport() {
  const btn = document.getElementById("export-btn");
  if (!btn) return;

  btn.addEventListener("click", () => {
    const exportEvents = getFilteredEvents();
    const exportTickets = getFilteredTickets();

    if (exportEvents.length === 0) {
      alert("Nothing to export.");
      return;
    }

    const ticketsByEventId = new Map();
    exportTickets.forEach((t) => {
      const key = ticketEventId(t);
      if (!key) return;
      if (!ticketsByEventId.has(key)) ticketsByEventId.set(key, []);
      ticketsByEventId.get(key).push(t);
    });

    const statusCounts = { Issued: 0, Used: 0, Void: 0 };

    const reportRows = exportEvents.map((ev) => {
      const evTickets = ticketsByEventId.get(ev.id) || [];
      const nonVoided = evTickets.filter((t) => !isVoided(t.status));
      const revenue = nonVoided.reduce((sum, t) => sum + getTicketAmount(t), 0);
      const avgPrice = nonVoided.length ? revenue / nonVoided.length : 0;
      const capacity = getEventCapacity(ev);

      let issued = 0, used = 0, voidCount = 0;
      evTickets.forEach((t) => {
        if (isVoided(t.status)) voidCount++;
        else if (isUsed(t.status)) used++;
        else issued++;
      });
      statusCounts.Issued += issued;
      statusCounts.Used += used;
      statusCounts.Void += voidCount;

      return {
        event: ev.name || "Unknown event",
        venue: ev.venue || "—",
        ticketsIssued: nonVoided.length,
        revenue,
        avgPrice,
        capacity: capacity != null ? capacity : "—",
        percentFilled: capacity ? Math.min(1, nonVoided.length / capacity) : null,
      };
    });

    const chartEntries = Object.entries(statusCounts).filter(([, count]) => count > 0);

    // Revenue by Event — the chart that actually matches this report's own
    // table (Event/Venue/Revenue/etc.), mirroring the on-page "Revenue by
    // Event" panel (horizontal bar, same blue). Capped to the top 10 by
    // revenue so the embedded image stays legible with many events instead
    // of squeezing dozens of thin bars into a fixed-height image.
    const revenueChartRows = reportRows
      .filter((r) => r.revenue > 0)
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10);

    Promise.resolve(window.exportFormalReport({
      filename: `event-analytics-${new Date().toISOString().slice(0, 10)}`,
      title: "Event Analytics Report",
      subtitle: ["OLLC EventPass — Admin", describeFilters()].filter(Boolean).join(" · "),
      summary: [
        { label: "TOTAL REVENUE", value: document.getElementById("statRevenue")?.textContent || "—" },
        { label: "TICKETS ISSUED", value: document.getElementById("statTicketsIssued")?.textContent || "—" },
        { label: "AVG. TICKET PRICE", value: document.getElementById("statAvgPrice")?.textContent || "—" },
        { label: "ACTIVE EVENTS", value: document.getElementById("statActiveEvents")?.textContent || "—" },
      ],
      charts: [
        revenueChartRows.length
          ? {
              type: "bar",
              horizontal: true,
              title: "Revenue by Event",
              labels: revenueChartRows.map((r) => r.event),
              data: revenueChartRows.map((r) => r.revenue),
              colors: revenueChartRows.map(() => "#3b6ee0"),
            }
          : null,
        chartEntries.length
          ? {
              type: "pie",
              title: "Tickets by Status",
              labels: chartEntries.map(([label]) => label),
              data: chartEntries.map(([, count]) => count),
              colors: chartEntries.map(([label]) => getStatusColor(label)),
            }
          : null,
      ],
      columns: [
        { header: "Event", key: "event", width: 24 },
        { header: "Venue", key: "venue", width: 18 },
        { header: "Tickets Issued", key: "ticketsIssued", width: 14, format: "number" },
        { header: "Revenue", key: "revenue", width: 16, format: "currency" },
        { header: "Avg. Price", key: "avgPrice", width: 14, format: "currency" },
        { header: "Capacity", key: "capacity", width: 12 },
        { header: "% Filled", key: "percentFilled", width: 12, format: "percent" },
      ],
      rows: reportRows,
    })).catch((err) => {
      console.error("Export failed", err);
      alert("Export failed. Please try again.");
    });
  });
}

function renderVenueUtilization(events, tickets) {
  const ticketCountByVenue = {};
  tickets.filter((t) => !isVoided(t.status)).forEach((t) => {
    const venue = canonicalVenueName(t.venue);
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

    const fallbackValues = entries.length ? entries.map(([, count]) => count) : [0];

    newChart(canvas, {
      type: "bar",
      data: {
        labels: entries.length ? entries.map(([venue]) => venue) : ["No data yet"],
        datasets: [{
          label: "Tickets",
          data: fallbackValues,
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
          // Value labels are drawn manually by singleBarValueLabelsPlugin
          // below instead of by this plugin — see that function for why.
          datalabels: { display: false },
        },
        scales: {
          x: { beginAtZero: true, ticks: { precision: 0 } },
          y: { grid: { display: false } },
        },
      },
      plugins: [makeSingleBarValueLabelsPlugin(fallbackValues)],
    });
    return;
  }

  // Capacity data exists on at least some events — aggregate properly.
  const byVenue = {};
  events.forEach((ev) => {
    // Seats offered at a venue = the sum of each event's capacity there,
    // so a venue hosting 3 events offers 3x its seats and tickets from all
    // 3 events are measured against that, not against a single event's worth.
    const venue = canonicalVenueName(ev.venue);
    const cap = getEventCapacity(ev);
    if (!byVenue[venue]) byVenue[venue] = { registered: 0, capacity: 0 };
    if (cap != null) byVenue[venue].capacity += Number(cap) || 0;
  });
  Object.entries(ticketCountByVenue).forEach(([venue, count]) => {
    if (!byVenue[venue]) byVenue[venue] = { registered: 0, capacity: 0 };
    byVenue[venue].registered = count;
  });

  // Venues that exist but have no events/tickets yet still show up (0%).
  allVenues.forEach((v) => {
    const name = canonicalVenueName(v.name || v.id);
    if (!byVenue[name]) {
      byVenue[name] = { registered: 0, capacity: venueByKey.get(venueKey(name))?.capacity || 0 };
    }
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

  newChart(canvas, {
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
      layout: { padding: { right: 150 } },
      plugins: {
        legend: { position: "top", align: "start", labels: { boxWidth: 12, boxHeight: 12 } },
        // Value labels ("Seats Filled" number and "Total Capacity"
        // number) are drawn manually by makeVenueValueLabelsPlugin below
        // instead of by this plugin — see that function's comment for
        // why (chartjs-plugin-datalabels mis-positions labels vertically
        // on stacked horizontal bars).
        datalabels: { display: false },
      },
      scales: {
        x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } },
        y: { stacked: true, grid: { display: false } },
      },
    },
    plugins: [makeVenueSummaryLabelPlugin(filled, capacities, percentages), makeVenueValueLabelsPlugin(filled)],
  });
}