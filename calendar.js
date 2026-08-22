// script.js — Calendar page, wired to real Firestore /events data.
// No category/type field exists on event docs (only status, eventDate,
// venue, name, etc. — see firestore.rules /events), so events are
// color-coded by status instead of the old sample "event type" tags.
import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import {
  db,
  collection,
  onSnapshot,
} from "./firebase-config.js";

protectAdminPage(() => {
  initCalendar();
});

const STATUS_TAG = {
  upcoming: "tag-summit",  // crimson
  Draft: "tag-alumni",     // amber
  closed: "tag-forum",     // purple
};
const STATUS_LABEL = {
  upcoming: "Upcoming",
  Draft: "Draft",
  closed: "Closed",
};

const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];

let events = []; // populated from Firestore: { date, title, time, loc, tag }
let viewDate = new Date(); // current month shown
let selectedDate = new Date(); // day selected in the side panel

const dayGrid = document.getElementById('dayGrid');
const currentMonthEl = document.getElementById('currentMonth');
const agendaTitle = document.getElementById('agendaTitle');
const agendaSub = document.getElementById('agendaSub');
const agendaList = document.getElementById('agendaList');

function fmt(date) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

function eventsFor(dateStr) {
  return events.filter(e => e.date === dateStr);
}

function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

// ---------------------------------------------------------------------------
// LOAD — real events from Firestore. /events allows public read per
// firestore.rules, so no admin-only query restriction is needed here.
// ---------------------------------------------------------------------------
function initCalendar() {
  const eventsRef = collection(db, "events");

  onSnapshot(
    eventsRef,
    (snap) => {
      events = snap.docs
        .map((d) => d.data())
        .filter((ev) => ev.eventDate && ev.eventDate.toDate) // skip events with no date set
        .map((ev) => {
          const d = ev.eventDate.toDate();
          return {
            date: fmt(d),
            title: ev.name || "Untitled event",
            time: d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
            loc: ev.venue || "TBA",
            tag: STATUS_TAG[ev.status] || "tag-forum",
          };
        });

      renderCalendar();
      renderAgenda();
    },
    (err) => {
      console.error("Failed to load events for calendar:", err);
      dayGrid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1;"><i class="fa-solid fa-calendar-xmark"></i>Couldn't load events. Please refresh.</div>`;
    }
  );
}

function renderCalendar() {
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  currentMonthEl.textContent = `${monthNames[month]} ${year}`;

  const firstDay = new Date(year, month, 1);
  const startOffset = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();

  const cells = [];
  for (let i = startOffset - 1; i >= 0; i--) {
    cells.push({ day: daysInPrevMonth - i, other: true, date: new Date(year, month - 1, daysInPrevMonth - i) });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ day: d, other: false, date: new Date(year, month, d) });
  }
  while (cells.length % 7 !== 0 || cells.length < 42) {
    const nextDay = cells.length - (startOffset + daysInMonth) + 1;
    cells.push({ day: nextDay, other: true, date: new Date(year, month + 1, nextDay) });
  }

  const today = new Date();
  dayGrid.innerHTML = '';

  cells.forEach(cell => {
    const dateStr = fmt(cell.date);
    const dayEvents = eventsFor(dateStr);

    const cellEl = document.createElement('div');
    cellEl.className = 'day-cell' + (cell.other ? ' other-month' : '');
    if (isSameDay(cell.date, today)) cellEl.classList.add('today');
    if (isSameDay(cell.date, selectedDate)) cellEl.classList.add('selected');

    const eventsHtml = dayEvents.slice(0, 2).map(e =>
      `<div class="day-event ${e.tag}">${escapeHtml(e.title)}</div>`
    ).join('');
    const moreHtml = dayEvents.length > 2 ? `<div class="day-event more">+${dayEvents.length - 2} more</div>` : '';

    cellEl.innerHTML = `<span class="day-number">${cell.day}</span><div class="day-events">${eventsHtml}${moreHtml}</div>`;
    cellEl.addEventListener('click', () => {
      selectedDate = cell.date;
      if (cell.other) {
        viewDate = new Date(cell.date.getFullYear(), cell.date.getMonth(), 1);
      }
      renderCalendar();
      renderAgenda();
    });

    dayGrid.appendChild(cellEl);
  });
}

function renderAgenda() {
  const dateStr = fmt(selectedDate);
  const dayEvents = eventsFor(dateStr);
  const weekday = selectedDate.toLocaleDateString('en-US', { weekday: 'long' });
  const today = new Date();

  agendaTitle.textContent = isSameDay(selectedDate, today) ? "Today's schedule" : 'Schedule';
  agendaSub.textContent = `${weekday}, ${monthNames[selectedDate.getMonth()]} ${selectedDate.getDate()}`;

  if (dayEvents.length === 0) {
    agendaList.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-calendar-xmark"></i>
        No events scheduled for this day.
      </div>`;
    return;
  }

  agendaList.innerHTML = dayEvents.map(e => `
    <div class="agenda-item">
      <span class="agenda-dot ${e.tag}"></span>
      <div class="agenda-details">
        <div class="a-title">${escapeHtml(e.title)}</div>
        <div class="a-time">${escapeHtml(e.time)}</div>
        <div class="a-loc">${escapeHtml(e.loc)}</div>
      </div>
    </div>
  `).join('');
}

document.getElementById('prevMonth').addEventListener('click', () => {
  viewDate = new Date(viewDate.getFullYear(), viewDate.getMonth() - 1, 1);
  renderCalendar();
});
document.getElementById('nextMonth').addEventListener('click', () => {
  viewDate = new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 1);
  renderCalendar();
});

// Guarded — todayBtn doesn't exist in calendar.html yet, so this only
// wires up if you add <button id="todayBtn">Today</button> later.
const todayBtn = document.getElementById('todayBtn');
if (todayBtn) {
  todayBtn.addEventListener('click', () => {
    const now = new Date();
    viewDate = new Date(now.getFullYear(), now.getMonth(), 1);
    selectedDate = now;
    renderCalendar();
    renderAgenda();
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}