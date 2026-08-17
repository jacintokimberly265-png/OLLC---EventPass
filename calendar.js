// ---- Sample event data. Replace with data from your backend/registrations. ----
const events = [
  { date: '2026-07-02', title: 'Tech Summit 2026 — Day 1', time: '9:00 AM', loc: 'Main Auditorium', tag: 'tag-summit' },
  { date: '2026-07-02', title: 'Speaker check-in', time: '7:30 AM', loc: 'Backstage', tag: 'tag-summit' },
  { date: '2026-07-08', title: 'Annual Career Fair', time: '10:00 AM', loc: 'Gymnasium', tag: 'tag-fair' },
  { date: '2026-07-15', title: 'Leadership Forum', time: '1:00 PM', loc: 'Conference Hall B', tag: 'tag-forum' },
  { date: '2026-07-15', title: 'Panel Q&A', time: '3:00 PM', loc: 'Conference Hall B', tag: 'tag-forum' },
  { date: '2026-07-22', title: 'Alumni Homecoming Night', time: '6:00 PM', loc: 'Rooftop Venue', tag: 'tag-alumni' },
  { date: '2026-07-25', title: 'Tech Summit 2026 — Wrap-up', time: '11:00 AM', loc: 'Main Auditorium', tag: 'tag-summit' },
];

const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];

let viewDate = new Date(2026, 6, 1); // July 2026
let selectedDate = new Date(2026, 6, 15);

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

  const today = new Date(2026, 6, 5); // fixed "today" reference for this demo dataset
  dayGrid.innerHTML = '';

  cells.forEach(cell => {
    const dateStr = fmt(cell.date);
    const dayEvents = eventsFor(dateStr);

    const cellEl = document.createElement('div');
    cellEl.className = 'day-cell' + (cell.other ? ' other-month' : '');
    if (isSameDay(cell.date, today)) cellEl.classList.add('today');
    if (isSameDay(cell.date, selectedDate)) cellEl.classList.add('selected');

    const eventsHtml = dayEvents.slice(0, 2).map(e =>
      `<div class="day-event ${e.tag}">${e.title}</div>`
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
  const today = new Date(2026, 6, 5);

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
        <div class="a-title">${e.title}</div>
        <div class="a-time">${e.time}</div>
        <div class="a-loc">${e.loc}</div>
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
document.getElementById('todayBtn').addEventListener('click', () => {
  viewDate = new Date(2026, 6, 1);
  selectedDate = new Date(2026, 6, 5);
  renderCalendar();
  renderAgenda();
});

renderCalendar();
renderAgenda();