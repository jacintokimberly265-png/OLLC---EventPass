import {
  auth,
  db,
  onAuthStateChanged,
  doc,
  getDoc,
} from './firebase-config.js';

const loadingState = document.getElementById('loadingState');
const timeoutState = document.getElementById('timeoutState');
const ticketState = document.getElementById('ticketState');

const params = new URLSearchParams(window.location.search);
const eventId = params.get('eventId');
const ticketId = params.get('ticketId');

function showNotFound() {
  loadingState.style.display = 'none';
  timeoutState.style.display = 'flex';
}

function renderTicket(ticket) {
  document.getElementById('ticketEventName').textContent = ticket.eventName || 'Event';

  const eventDate = ticket.eventDate?.toDate ? ticket.eventDate.toDate() : null;
  const eventDateLabel = eventDate
    ? eventDate.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
    : (ticket.eventDate || 'Date TBA');
  document.getElementById('ticketDate').querySelector('span').textContent = eventDateLabel;
  document.getElementById('ticketVenue').querySelector('span').textContent = ticket.venue || 'Venue TBA';

  document.getElementById('ticketIdValue').textContent = ticket.ticketCode || '—';
  document.getElementById('ticketQrImg').src = ticket.qrImageUrl || '';

  const statusLabel = ticket.status === 'issued' ? 'Valid ticket' : 'Used ticket';
  document.getElementById('ticketStatusLabel').textContent = statusLabel;

  loadingState.style.display = 'none';
  timeoutState.style.display = 'none';
  ticketState.style.display = 'flex';
}

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    // Not signed in — send to login, then back to My Tickets afterward.
    window.location.href = `login.html?next=my-tickets.html`;
    return;
  }

  if (!eventId || !ticketId) {
    showNotFound();
    return;
  }

  try {
    const ticketRef = doc(db, 'events', eventId, 'tickets', ticketId);
    const snap = await getDoc(ticketRef);

    if (!snap.exists()) {
      showNotFound();
      return;
    }

    const ticket = snap.data();

    // Ownership check: without this, anyone who edits the eventId/ticketId
    // in the URL could view someone else's ticket (including its QR code).
    if (ticket.uid !== user.uid) {
      showNotFound();
      return;
    }

    renderTicket(ticket);
  } catch (err) {
    console.error('Failed to load ticket:', err);
    showNotFound();
  }
});