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
const refundBtn = document.getElementById('refundBtn');

// Statuses written by the backend: 'issued' (paymongo-webhook.js /
// get-ticket.js), 'used' (scan-ticket.js on first entry), 'void'
// (refund-ticket.js / paymongo-webhook.js once a refund is confirmed).
// Anything unexpected falls back to a neutral label instead of being
// mislabeled as "Used".
const STATUS_DISPLAY = {
  issued: { label: 'Valid ticket',    icon: 'fa-ticket',       caption: 'Scan at entry' },
  used:   { label: 'Used ticket',     icon: 'fa-circle-check', caption: 'Scan at entry' },
  void:   { label: 'Refunded ticket', icon: 'fa-ban',          caption: 'Not valid for entry' },
};
const FALLBACK_DISPLAY = { label: 'Ticket', icon: 'fa-ticket', caption: 'Scan at entry' };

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

  const display = STATUS_DISPLAY[ticket.status] || FALLBACK_DISPLAY;
  document.getElementById('ticketStatusLabel').textContent = display.label;
  document.getElementById('ticketStatusIcon').className = `fa-solid ${display.icon}`;
  document.getElementById('ticketQrCaption').textContent = display.caption;

  // CSS keys off this attribute (stamp colour, dimmed QR for void tickets).
  ticketState.dataset.status = ticket.status || 'unknown';

  // Same eligibility rule refund-ticket.js enforces server-side, and the
  // same one my-tickets.js's desktop card uses: only an 'issued' ticket
  // that was actually paid for via PayMongo (has a paymentId) can be
  // refunded. This is UI-only — the server check in refund-ticket.js is
  // still the real gatekeeper.
  const canRefund = ticket.status === 'issued' && !!ticket.paymentId;
  const alreadyRequested = !!ticket.refundRequestedAt;

  if (canRefund) {
    refundBtn.style.display = '';
    refundBtn.disabled = alreadyRequested;
    refundBtn.textContent = alreadyRequested ? 'Refund requested…' : 'Cancel / Request Refund';
  } else {
    refundBtn.style.display = 'none';
  }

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

// ---- Refund flow ----
// Same custom confirm/alert modals as my-tickets.js (reuses the same
// .confirm-modal CSS), so the mobile "tap row -> details page" path gets
// the identical refund UX as the desktop card, not a raw browser confirm().
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function showConfirmModal(message) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-modal__overlay';

    overlay.innerHTML = `
      <div class="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirmModalMsg">
        <p class="confirm-modal__message" id="confirmModalMsg">${escapeHtml(message)}</p>
        <div class="confirm-modal__actions">
          <button type="button" class="confirm-modal__btn confirm-modal__btn--cancel">Cancel</button>
          <button type="button" class="confirm-modal__btn confirm-modal__btn--ok">OK</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const cleanup = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKeydown);
      resolve(result);
    };

    const onKeydown = (e) => {
      if (e.key === 'Escape') cleanup(false);
    };
    document.addEventListener('keydown', onKeydown);

    overlay.querySelector('.confirm-modal__btn--ok').addEventListener('click', () => cleanup(true));
    overlay.querySelector('.confirm-modal__btn--cancel').addEventListener('click', () => cleanup(false));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) cleanup(false);
    });

    overlay.querySelector('.confirm-modal__btn--ok').focus();
  });
}

function showAlertModal(message) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-modal__overlay';

    overlay.innerHTML = `
      <div class="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="alertModalMsg">
        <p class="confirm-modal__message" id="alertModalMsg">${escapeHtml(message)}</p>
        <div class="confirm-modal__actions">
          <button type="button" class="confirm-modal__btn confirm-modal__btn--ok">OK</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const cleanup = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKeydown);
      resolve();
    };

    const onKeydown = (e) => {
      if (e.key === 'Escape' || e.key === 'Enter') cleanup();
    };
    document.addEventListener('keydown', onKeydown);

    overlay.querySelector('.confirm-modal__btn--ok').addEventListener('click', cleanup);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) cleanup();
    });

    overlay.querySelector('.confirm-modal__btn--ok').focus();
  });
}

refundBtn.addEventListener('click', async () => {
  if (refundBtn.disabled) return;

  const confirmed = await showConfirmModal(
    'Request a refund for this ticket? This cannot be undone once processed.'
  );
  if (!confirmed) return;

  refundBtn.disabled = true;
  const originalText = refundBtn.textContent;
  refundBtn.textContent = 'Requesting…';

  try {
    const user = auth.currentUser;
    if (!user) {
      window.location.href = 'login.html';
      return;
    }
    const idToken = await user.getIdToken();

    const res = await fetch('/api/refund-ticket', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`,
      },
      body: JSON.stringify({ eventId, ticketCode: ticketId }),
    });

    const data = await res.json();

    if (!res.ok) {
      await showAlertModal(data.message || 'Could not request a refund. Please try again.');
      refundBtn.disabled = false;
      refundBtn.textContent = originalText;
      return;
    }

    // Success — the actual status flip to 'void' happens later via
    // paymongo-webhook.js once PayMongo confirms the refund, so this
    // just reflects "requested" state rather than pretending the refund
    // is already final. The button stays disabled/labeled until the
    // page is reloaded or the ticket is re-fetched elsewhere.
    refundBtn.textContent = 'Refund requested…';
    await showAlertModal(data.message);
  } catch (err) {
    console.error('Refund request failed:', err);
    await showAlertModal('Something went wrong requesting the refund. Please try again.');
    refundBtn.disabled = false;
    refundBtn.textContent = originalText;
  }
});