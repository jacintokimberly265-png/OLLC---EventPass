// script.js — Calendar page, wired to real Firestore /events data.
// No category/type field exists on event docs (only status, eventDate,
// venue, name, etc. — see firestore.rules /events), so events are
// color-coded by status instead of the old sample "event type" tags.
//
// Layout: a mini month calendar on the left picks a date; the right
// column renders that date as a full hour-by-hour day schedule.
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
const weekdayNames = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

const MAX_EVENTS_PER_HOUR = 3; // beyond this, collapse into a "+N more" chip

let events = []; // populated from Firestore: { date, title, time, hour, minute, loc, tag }
let miniViewDate = new Date(); // month currently shown in the mini calendar
let selectedDate = new Date(); // day currently shown in the day schedule (defaults to today)

const miniCalMonth = document.getElementById('miniCalMonth');
const miniDayGrid = document.getElementById('miniDayGrid');
const dayScheduleTitle = document.getElementById('dayScheduleTitle');
const dayScheduleSub = document.getElementById('dayScheduleSub');
const dayScheduleBody = document.getElementById('dayScheduleBody');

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
            hour: d.getHours(),
            minute: d.getMinutes(),
            loc: ev.venue || "TBA",
            tag: STATUS_TAG[ev.status] || "tag-forum",
          };
        });

      renderMiniCalendar();
      renderDaySchedule();
    },
    (err) => {
      console.error("Failed to load events for calendar:", err);
      dayScheduleBody.innerHTML = `<div class="empty-state"><i class="fa-solid fa-calendar-xmark"></i>Couldn't load events. Please refresh.</div>`;
    }
  );
}

// ---------------------------------------------------------------------------
// MINI CALENDAR — compact month grid, picks the day shown on the right.
// ---------------------------------------------------------------------------
function renderMiniCalendar() {
  const year = miniViewDate.getFullYear();
  const month = miniViewDate.getMonth();
  miniCalMonth.textContent = `${monthNames[month]} ${year}`;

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
  miniDayGrid.innerHTML = '';

  cells.forEach(cell => {
    const dateStr = fmt(cell.date);
    const hasEvents = eventsFor(dateStr).length > 0;

    const classes = ['mini-day-cell'];
    if (cell.other) classes.push('other-month');
    if (isSameDay(cell.date, today)) classes.push('today');
    if (isSameDay(cell.date, selectedDate)) classes.push('selected');
    if (hasEvents) classes.push('has-events');

    const cellEl = document.createElement('div');
    cellEl.className = classes.join(' ');
    cellEl.innerHTML = `<span class="num">${cell.day}</span><span class="dot"></span>`;
    cellEl.addEventListener('click', () => {
      selectedDate = cell.date;
      if (cell.other) {
        miniViewDate = new Date(cell.date.getFullYear(), cell.date.getMonth(), 1);
      }
      renderMiniCalendar();
      renderDaySchedule();
    });

    miniDayGrid.appendChild(cellEl);
  });
}

document.getElementById('miniPrev').addEventListener('click', () => {
  miniViewDate = new Date(miniViewDate.getFullYear(), miniViewDate.getMonth() - 1, 1);
  renderMiniCalendar();
});
document.getElementById('miniNext').addEventListener('click', () => {
  miniViewDate = new Date(miniViewDate.getFullYear(), miniViewDate.getMonth() + 1, 1);
  renderMiniCalendar();
});
document.getElementById('todayBtn').addEventListener('click', () => {
  const now = new Date();
  selectedDate = now;
  miniViewDate = new Date(now.getFullYear(), now.getMonth(), 1);
  renderMiniCalendar();
  renderDaySchedule();
});

// ---------------------------------------------------------------------------
// DAY SCHEDULE — full hour-by-hour view for whatever date is selected.
// ---------------------------------------------------------------------------
function renderDaySchedule() {
  const dateStr = fmt(selectedDate);
  const dayEvents = eventsFor(dateStr).slice().sort((a, b) => (a.hour * 60 + a.minute) - (b.hour * 60 + b.minute));
  const today = new Date();
  const isToday = isSameDay(selectedDate, today);

  dayScheduleTitle.textContent = `${weekdayNames[selectedDate.getDay()]}, ${monthNames[selectedDate.getMonth()]} ${selectedDate.getDate()}`;
  dayScheduleSub.textContent = isToday
    ? (dayEvents.length ? `Today · ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}` : 'Today · No events scheduled')
    : (dayEvents.length ? `${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'} scheduled` : 'No events scheduled');

  dayScheduleBody.innerHTML = '';

  if (dayEvents.length === 0) {
    dayScheduleBody.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-calendar-xmark"></i>
        No events scheduled for this day.
      </div>`;
    return;
  }

  for (let h = 0; h <= 23; h++) {
    const label = h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`;
    const slotEvents = dayEvents.filter(e => e.hour === h);
    const isCurrentHour = isToday && h === today.getHours();

    const shown = slotEvents.slice(0, MAX_EVENTS_PER_HOUR);
    const overflow = slotEvents.length - shown.length;

    const row = document.createElement('div');
    row.className = 'hour-row';
    row.innerHTML = `
      <div class="hour-label">${label}</div>
      <div class="hour-slot">
        ${shown.map(e => `
          <div class="schedule-event ${e.tag}">
            <span class="se-time">${escapeHtml(e.time)}</span>
            <span class="se-title">${escapeHtml(e.title)}</span>
            <span class="se-loc">${escapeHtml(e.loc)}</span>
          </div>
        `).join('')}
        ${overflow > 0 ? `<div class="schedule-event more">+${overflow} more</div>` : ''}
      </div>`;

    dayScheduleBody.appendChild(row);

    if (isCurrentHour) {
      const nowLine = document.createElement('div');
      nowLine.className = 'now-line';
      nowLine.style.top = `${row.offsetTop + (today.getMinutes() / 60) * row.offsetHeight}px`;
      dayScheduleBody.appendChild(nowLine);
    }
  }

  // Scroll to the current hour (today) or a sensible default (8 AM) otherwise.
  const scrollHour = isToday ? Math.max(today.getHours() - 1, 0) : 8;
  const targetRow = dayScheduleBody.querySelectorAll('.hour-row')[scrollHour];
  if (targetRow) targetRow.scrollIntoView({ block: 'start' });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}