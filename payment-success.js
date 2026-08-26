import {
  auth,
  db,
  onAuthStateChanged,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot
} from './firebase-config.js';

const loadingState = document.getElementById('loadingState');
const timeoutState = document.getElementById('timeoutState');
const ticketState = document.getElementById('ticketState');

const params = new URLSearchParams(window.location.search);
const eventId = params.get('eventId');

// How long to wait for the webhook to write the ticket before telling
// the user it's taking longer than usual. The webhook itself usually
// fires within a second or two of PayMongo confirming the payment.
const TIMEOUT_MS = 20000;

let unsubscribe = null;
let timeoutHandle = null;

function showTimeout() {
  loadingState.style.display = 'none';
  timeoutState.style.display = 'flex';
}

function renderTicket(ticket) {
  clearTimeout(timeoutHandle);
  if (unsubscribe) unsubscribe();

  document.getElementById('ticketEventName').textContent = ticket.eventName || 'Event';
  const eventDate = ticket.eventDate?.toDate ? ticket.eventDate.toDate() : null;
  const eventDateLabel = eventDate
    ? eventDate.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
    : (ticket.eventDate || 'Date TBA');
  document.getElementById('ticketDate').querySelector('span').textContent = eventDateLabel;
  document.getElementById('ticketVenue').querySelector('span').textContent = ticket.venue || 'Venue TBA';
  document.getElementById('ticketAttendee').querySelector('span').textContent = ticket.attendeeName || 'Guest';

  const amount = Number(ticket.amount || 0);
  document.getElementById('ticketAmount').textContent =
    `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;

  const paidDate = ticket.createdAt?.toDate ? ticket.createdAt.toDate() : new Date();
  document.getElementById('ticketPaidOn').textContent = paidDate.toLocaleString('en-PH', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  document.getElementById('ticketIdValue').textContent = ticket.ticketCode || '—';

  loadingState.style.display = 'none';
  timeoutState.style.display = 'none';
  ticketState.style.display = 'flex';
}

function watchForTicket(uid) {
  if (!eventId) {
    showTimeout();
    return;
  }

  // NOTE: ticket doc IDs are now random ticketCodes (assigned by
  // paymongo-webhook.js to match scan-ticket.js's lookup-by-ticketCode
  // requirement), not a deterministic {uid}_{eventId} id. So instead of
  // watching one known doc path, we watch a QUERY for this user's ticket
  // on this event and take the most recent match.
  const ticketsRef = collection(db, 'events', eventId, 'tickets');
  const q = query(
    ticketsRef,
    where('uid', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(1)
  );

  timeoutHandle = setTimeout(showTimeout, TIMEOUT_MS);

  unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.empty) {
        renderTicket(snapshot.docs[0].data());
      }
    },
    (err) => {
      console.error('Failed to watch ticket:', err);
      showTimeout();
    }
  );
}

onAuthStateChanged(auth, (user) => {
  if (!user) {
    // Not signed in (e.g. session expired mid-payment) — send them to log
    // in, then back to their tickets rather than losing the receipt.
    window.location.href = `login.html?next=my-tickets.html`;
    return;
  }
  watchForTicket(user.uid);
});