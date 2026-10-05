import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  db,
  collection,
  onSnapshot,
} from "./firebase-config.js";

protectAdminPage((userData, uid) => {
  initSeasonCapacityWidget();
  initCalendar();
  initTopbarNotifications(uid);
});

// Matched case-insensitively below (ev.status is normalized to lowercase
// before lookup) — add-new-event.js now always writes lowercase status,
// but this stays defensive in case any older docs still have 'Draft'.
const STATUS_TAG = {
  upcoming: "evt-upcoming",  // crimson
  ongoing: "evt-ongoing",    // green
  active: "evt-ongoing",     // legacy alias for ongoing (same as venues.js / home-events.js)
  draft: "evt-draft",        // amber
  closed: "evt-closed",      // purple
};
const STATUS_LABEL = {
  upcoming: "Upcoming",
  ongoing: "Ongoing",
  active: "Ongoing",
  draft: "Draft",
  closed: "Closed",
};

// Single source of truth for turning a raw Firestore `status` string into
// both the color class and the human-readable label, so anywhere an event
// is rendered (compact pill or the hour popover below) shows the same
// status consistently — including a fallback of "Closed" for any status
// value that doesn't match one of the three known keys.
function getStatusMeta(rawStatus) {
  const key = (rawStatus || "").toLowerCase();
  return {
    tag: STATUS_TAG[key] || "evt-closed",
    label: STATUS_LABEL[key] || "Closed",
  };
}

const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const weekdayNames = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const weekdayShort = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

const MAX_EVENTS_PER_HOUR = 3; // beyond this, collapse into a "+N more" chip

let events = []; // populated from Firestore: { date, title, time, hour, minute, loc, tag }
let miniViewDate = new Date(); // month currently shown in the mini calendar
let selectedDate = new Date(); // day currently shown in the day schedule (defaults to today)

let currentDayEvents = []; // the selected day's events, kept around so the "+N more" popover can look them up
let openPopoverHour = null; // which hour's popover is open, if any (0-23), else null

const miniCalMonth = document.getElementById('miniCalMonth');
const miniDayGrid = document.getElementById('miniDayGrid');
const dsdNum = document.getElementById('dsdNum');
const dsdDay = document.getElementById('dsdDay');
const dsdMonth = document.getElementById('dsdMonth');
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

function isSameWeek(a, b) {
  // Sunday-start week, matching the S M T W T F S header.
  const startOfWeek = (d) => {
    const s = new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());
    s.setHours(0, 0, 0, 0);
    return s.getTime();
  };
  return startOfWeek(a) === startOfWeek(b);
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
          const meta = getStatusMeta(ev.status);
          return {
            date: fmt(d),
            title: ev.name || "Untitled event",
            time: d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
            hour: d.getHours(),
            minute: d.getMinutes(),
            loc: ev.venue || "TBA",
            tag: meta.tag,
            statusLabel: meta.label,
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
// Dynamic month navigation (up = previous month, down = next month, matching
// the reference flyout calendar's arrow layout), plus a full-week highlight
// band around whichever date is selected.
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

  cells.forEach((cell, idx) => {
    const dateStr = fmt(cell.date);
    const hasEvents = eventsFor(dateStr).length > 0;
    const col = idx % 7; // 0 = Sunday, 6 = Saturday

    const classes = ['mini-day-cell'];
    if (cell.other) classes.push('other-month');
    if (isSameDay(cell.date, today)) classes.push('today');
    if (isSameDay(cell.date, selectedDate)) classes.push('selected');
    if (hasEvents) classes.push('has-events');
    if (isSameWeek(cell.date, selectedDate)) {
      classes.push('week-band');
      if (col === 0) classes.push('wb-start');
      if (col === 6) classes.push('wb-end');
    }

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

// Independent prev/next-day arrows on the "Today" schedule panel itself,
// so a specific day can be paged through without going back to the mini
// calendar. Keeps the mini calendar's month view in sync if it crosses
// into a different month.
document.getElementById('dayPrev').addEventListener('click', () => {
  selectedDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() - 1);
  miniViewDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  renderMiniCalendar();
  renderDaySchedule();
});
document.getElementById('dayNext').addEventListener('click', () => {
  selectedDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() + 1);
  miniViewDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  renderMiniCalendar();
  renderDaySchedule();
});

// ---------------------------------------------------------------------------
// DAY SCHEDULE — full hour-by-hour view for whatever date is selected,
// styled like an Outlook day view: date/day header on top, hour labels
// down the left, and a highlighted current-hour row when viewing today.
// ---------------------------------------------------------------------------
function renderDaySchedule() {
  const dateStr = fmt(selectedDate);
  const dayEvents = eventsFor(dateStr).slice().sort((a, b) => (a.hour * 60 + a.minute) - (b.hour * 60 + b.minute));
  const today = new Date();
  const isToday = isSameDay(selectedDate, today);

  currentDayEvents = dayEvents;
  openPopoverHour = null; // the DOM gets wiped below, so any open popover is gone too

  dsdNum.textContent = selectedDate.getDate();
  dsdDay.textContent = weekdayNames[selectedDate.getDay()];
  dsdMonth.textContent = `${monthNames[selectedDate.getMonth()]} ${selectedDate.getFullYear()}`;

  dayScheduleSub.textContent = isToday
    ? (dayEvents.length ? `Today · ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}` : 'Today · No events scheduled')
    : (dayEvents.length ? `${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'} scheduled` : 'No events scheduled');

  dayScheduleBody.innerHTML = '';

  if (dayEvents.length === 0) {
    const banner = document.createElement('div');
    banner.className = 'day-schedule-empty-banner';
    banner.textContent = 'No events scheduled for this day';
    dayScheduleBody.appendChild(banner);
  }

  for (let h = 0; h <= 23; h++) {
    const label = h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`;
    const slotEvents = dayEvents.filter(e => e.hour === h);
    const isCurrentHour = isToday && h === today.getHours();

    const shown = slotEvents.slice(0, MAX_EVENTS_PER_HOUR);
    const overflow = slotEvents.length - shown.length;

    const row = document.createElement('div');
    row.className = 'hour-row' + (isCurrentHour ? ' current-hour' : '');
    row.innerHTML = `
      <div class="hour-label">${label}</div>
      <div class="hour-slot">
        ${shown.map(e => `
          <div class="schedule-event ${e.tag}" title="${escapeHtml(e.title)} — ${escapeHtml(e.statusLabel)}">
            <span class="se-time">${escapeHtml(e.time)}</span>
            <span class="se-title">${escapeHtml(e.title)}</span>
            <span class="se-loc">${escapeHtml(e.loc)}</span>
          </div>
        `).join('')}
        ${overflow > 0 ? `<button type="button" class="schedule-event more" data-hour="${h}" aria-haspopup="true" aria-expanded="false">+${overflow} more</button>` : ''}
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

// ---------------------------------------------------------------------------
// "+N more" POPOVER — clicking the overflow chip on an hour reveals every
// event in that hour (not just the first MAX_EVENTS_PER_HOUR), each labeled
// with its status so closed events are clearly identifiable even though
// they only get 3 pill slots' worth of room in the row itself.
// ---------------------------------------------------------------------------
function closeHourPopover() {
  const existing = dayScheduleBody.querySelector('.hour-popover');
  if (existing) existing.remove();
  const openBtn = dayScheduleBody.querySelector('.schedule-event.more[aria-expanded="true"]');
  if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
  openPopoverHour = null;
}

function openHourPopover(hour, anchorBtn) {
  closeHourPopover();

  const hourEvents = currentDayEvents
    .filter(e => e.hour === hour)
    .sort((a, b) => a.minute - b.minute);

  const pop = document.createElement('div');
  pop.className = 'hour-popover';
  pop.style.top = `${anchorBtn.closest('.hour-row').offsetTop + anchorBtn.closest('.hour-row').offsetHeight}px`;
  pop.innerHTML = `
    <div class="hour-popover__head">
      <span>${hourEvents.length} event${hourEvents.length === 1 ? '' : 's'}</span>
      <button type="button" class="hour-popover__close" aria-label="Close">&times;</button>
    </div>
    <div class="hour-popover__list">
      ${hourEvents.map(e => `
        <div class="hour-popover__item ${e.tag}">
          <span class="hpi-time">${escapeHtml(e.time)}</span>
          <span class="hpi-title">${escapeHtml(e.title)}</span>
          <span class="hpi-loc">${escapeHtml(e.loc)}</span>
          <span class="hpi-status">${escapeHtml(e.statusLabel)}</span>
        </div>
      `).join('')}
    </div>`;

  dayScheduleBody.appendChild(pop);
  pop.querySelector('.hour-popover__close').addEventListener('click', (ev) => {
    ev.stopPropagation();
    closeHourPopover();
  });

  anchorBtn.setAttribute('aria-expanded', 'true');
  openPopoverHour = hour;
}

document.addEventListener('click', (e) => {
  const moreBtn = e.target.closest('.schedule-event.more');
  if (moreBtn && dayScheduleBody.contains(moreBtn)) {
    const hour = Number(moreBtn.dataset.hour);
    if (openPopoverHour === hour) {
      closeHourPopover();
    } else {
      openHourPopover(hour, moreBtn);
    }
    return;
  }
  if (!e.target.closest('.hour-popover')) {
    closeHourPopover();
  }
});

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}