// payment-history.js
//
// Renders the signed-in attendee's payment history.
//
// IMPORTANT: there is no separate "payments" collection in this app —
// every successful GCash payment already gets written as a ticket doc
// by paymongo-webhook.js (events/{eventId}/tickets/{ticketCode}), with
// the payment fields (amount, currency, paymentId, status, createdAt)
// living right on that same document. A refund flips that doc's status
// to 'void' (see paymongo-webhook.js's handleRefund). So "payment
// history" for a user is just: every ticket doc where uid == me,
// newest first — the exact same collectionGroup('tickets') query
// user-dashboard.js and my-tickets.js already use, just without the
// status == 'issued' filter (we want refunded/used ones to show too).
//
// Firestore security rules already allow this: the {path=**}/tickets
// collection-group "list" rule permits a query filtered to
// where('uid','==', request.auth.uid) for any signed-in user — no
// rules changes needed.
//
// FIRESTORE INDEX: this query filters on uid and orders by createdAt,
// across a collection group, which needs a composite index. If the
// console logs a "The query requires an index" error with a link,
// click it once to create it (collection group: tickets, fields:
// uid Ascending, createdAt Descending). It only needs to be created once.

import {
  auth,
  db,
  onAuthStateChanged,
  doc,
  getDoc,
  collectionGroup,
  query,
  where,
  orderBy,
  onSnapshot,
} from './firebase-config.js';
import { initNotifications } from './notifications.js';

const listEl = document.getElementById('payhistList');
const summaryEl = document.getElementById('payhistSummary');
const summaryTotalPaidEl = document.getElementById('summaryTotalPaid');
const summaryCountEl = document.getElementById('summaryCount');

let unsubscribe = null;

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = 'login.html';
    return;
  }

  // Sidebar profile block + notification bell — same pattern as
  // user-dashboard.js, so this page looks/behaves consistently.
  const userDocRef = doc(db, 'users', user.uid);
  const userDocSnap = await getDoc(userDocRef);

  if (!userDocSnap.exists()) {
    window.location.href = 'login.html';
    return;
  }

  const currentUser = userDocSnap.data();
  populateSidebar(currentUser);
  initNotifications(user, currentUser);

  watchPaymentHistory(user.uid);
});

function populateSidebar(currentUser) {
  const avatarEl = document.getElementById('sidebarMainAvatar');
  const nameEl = document.getElementById('sidebarMainName');
  const sectionEl = document.getElementById('sidebarMainSection');

  if (avatarEl) {
    if (currentUser.avatar) {
      avatarEl.style.backgroundImage = `url('${currentUser.avatar}')`;
      avatarEl.style.backgroundSize = 'cover';
      avatarEl.style.backgroundPosition = 'center';
      avatarEl.textContent = '';
    } else {
      avatarEl.style.backgroundImage = '';
      avatarEl.textContent = (currentUser.name || 'U').charAt(0).toUpperCase();
    }
  }
  if (nameEl) nameEl.textContent = currentUser.name || 'User';
  if (sectionEl) sectionEl.textContent = currentUser.course || 'Student';
}

function watchPaymentHistory(uid) {
  const ticketsRef = collectionGroup(db, 'tickets');
  const q = query(
    ticketsRef,
    where('uid', '==', uid),
    orderBy('createdAt', 'desc')
  );

  if (unsubscribe) unsubscribe();

  unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      const payments = snapshot.docs.map((docSnap) => docSnap.data());
      renderPayments(payments);
    },
    (err) => {
      console.error('Failed to load payment history:', err);
      listEl.innerHTML = `<p class="payhist__error">Unable to load your payment history right now. Please refresh the page.</p>`;
    }
  );
}

function renderPayments(payments) {
  if (payments.length === 0) {
    summaryEl.style.display = 'none';
    listEl.innerHTML = `<p class="payhist__empty">No payments yet. Once you register for a paid event, your receipts will show up here.</p>`;
    return;
  }

  // Total paid excludes refunded (void) tickets — that money was
  // returned, so it shouldn't count toward what the user actually paid.
  let totalPaid = 0;
  payments.forEach((p) => {
    if (p.status !== 'void') totalPaid += Number(p.amount || 0);
  });

  summaryEl.style.display = 'grid';
  summaryTotalPaidEl.textContent = formatCurrency(totalPaid, payments[0]?.currency || 'PHP');
  summaryCountEl.textContent = payments.length;

  listEl.innerHTML = payments.map(renderRow).join('');
}

function renderRow(payment) {
  const { label, cssClass } = statusBadge(payment.status);
  const paidOn = payment.createdAt?.toDate ? payment.createdAt.toDate() : null;
  const paidOnLabel = paidOn
    ? paidOn.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
    : 'Processing…';

  const eventDate = payment.eventDate?.toDate ? payment.eventDate.toDate() : null;
  const eventDateLabel = eventDate
    ? eventDate.toLocaleDateString('en-PH', { dateStyle: 'medium' })
    : (payment.eventDate || null);

  const refBits = [];
  if (payment.ticketCode) refBits.push(`Ticket ${escapeHtml(payment.ticketCode)}`);
  if (payment.paymentId) refBits.push(`Ref ${escapeHtml(payment.paymentId)}`);

  return `
    <div class="payhist__row">
      <div class="payhist__row-main">
        <span class="payhist__event">${escapeHtml(payment.eventName || 'Event')}</span>
        <span class="payhist__meta">
          <span><i class="fa-regular fa-calendar"></i> Paid ${escapeHtml(paidOnLabel)}</span>
          ${eventDateLabel ? `<span><i class="fa-solid fa-calendar-days"></i> Event ${escapeHtml(eventDateLabel)}</span>` : ''}
          <span><i class="fa-brands fa-google-wallet"></i> GCash</span>
        </span>
        ${refBits.length ? `<span class="payhist__ref">${refBits.join(' &middot; ')}</span>` : ''}
      </div>
      <div style="display:flex; align-items:center; gap:14px;">
        <span class="payhist__amount">${formatCurrency(payment.amount, payment.currency || 'PHP')}</span>
        <span class="payhist__status ${cssClass}">${label}</span>
      </div>
    </div>
  `;
}

function statusBadge(status) {
  switch (status) {
    case 'void':
      return { label: 'Refunded', cssClass: 'payhist__status--refunded' };
    case 'used':
      return { label: 'Paid · Used', cssClass: 'payhist__status--used' };
    case 'issued':
    default:
      return { label: 'Paid', cssClass: 'payhist__status--paid' };
  }
}

function formatCurrency(amount, currency) {
  const value = Number(amount || 0);
  const symbol = currency === 'PHP' ? '₱' : `${currency || ''} `;
  return `${symbol}${value.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}