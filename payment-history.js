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
// While a refund is in flight the doc is still status 'issued' but has
// refundRequestedAt set — that in-between state is shown as "Refund
// pending" until the webhook flips the doc to 'void' ("Refunded").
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

// The "Refund pending" badge needs a .payhist__status--pending style. If
// the page CSS doesn't define one yet, inject a minimal amber fallback so
// the badge is never unstyled. Safe to delete once the CSS has its own.
(function ensurePendingBadgeStyle() {
  if (document.getElementById('payhist-pending-style')) return;
  const style = document.createElement('style');
  style.id = 'payhist-pending-style';
  style.textContent =
    '.payhist__status--pending{background:rgba(245,158,11,.15);color:#b45309;}';
  document.head.appendChild(style);
})();

// A refund is "pending" when the ticket is still issued but a refund was
// requested/approved and PayMongo's confirmation hasn't flipped it to void.
function isPendingRefund(p) {
  return p.status === 'issued' && !!p.refundRequestedAt;
}

// ---- Sidebar profile: paint instantly from a cached copy so the page
// never shows the static "Loading.../Student" placeholder while the
// Firebase auth + user-doc round trip is in flight. Shared cache key
// with the other dashboard pages — see announcements.js / browse-events.js
// / my-tickets.js / user-dashboard.js for the same pattern. ----
const SIDEBAR_CACHE_KEY = 'ollc_sidebarProfile';
const sidebarAvatarEl = document.getElementById('sidebarMainAvatar');
const sidebarNameEl = document.getElementById('sidebarMainName');
const sidebarSectionEl = document.getElementById('sidebarMainSection');

// Builds the sidebar's course line, e.g. "BSIT 3-B". Falls back to just
// the course (or "Student") if yearLevel/section aren't set on the
// profile yet — older accounts created before those fields existed, or
// a profile still mid-edit. Kept identical to user-dashboard.js so the
// sidebar never flickers between "BSIT 4-B" and "BSIT" as the user
// navigates between pages that share the same cache key.
function formatCourseSection(data) {
  if (!data || !data.course) return 'Student';
  if (data.yearLevel != null && data.section) {
    return `${data.course} ${data.yearLevel}-${data.section}`;
  }
  return data.course;
}

function populateSidebar(currentUser) {
  if (!currentUser) return;
  if (sidebarAvatarEl) {
    if (currentUser.avatar) {
      sidebarAvatarEl.style.backgroundImage = `url('${currentUser.avatar}')`;
      sidebarAvatarEl.style.backgroundSize = 'cover';
      sidebarAvatarEl.style.backgroundPosition = 'center';
      sidebarAvatarEl.textContent = '';
    } else {
      sidebarAvatarEl.style.backgroundImage = '';
      sidebarAvatarEl.textContent = (currentUser.name || 'U').charAt(0).toUpperCase();
    }
  }
  if (sidebarNameEl) sidebarNameEl.textContent = currentUser.name || 'User';
  if (sidebarSectionEl) sidebarSectionEl.textContent = formatCourseSection(currentUser);
}

try {
  const cachedProfile = JSON.parse(sessionStorage.getItem(SIDEBAR_CACHE_KEY) || 'null');
  populateSidebar(cachedProfile);
} catch (_) {
  /* corrupted cache — ignore, blank placeholder stays until real data loads */
}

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
  try {
    // Cache the FULL profile shape (including yearLevel/section) — this
    // cache key is shared across every dashboard page, so a partial
    // write here (e.g. missing yearLevel/section) clobbers the richer
    // data another page wrote and makes "4-B" disappear the next time
    // any page paints instantly from cache.
    sessionStorage.setItem(SIDEBAR_CACHE_KEY, JSON.stringify({
      name: currentUser.name || 'User',
      course: currentUser.course || 'Student',
      yearLevel: currentUser.yearLevel ?? null,
      section: currentUser.section || '',
      avatar: currentUser.avatar || ''
    }));
  } catch (_) {
    /* sessionStorage unavailable (e.g. private mode) — safe to skip caching */
  }
  initNotifications(user, currentUser);

  watchPaymentHistory(user.uid);
});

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
  // returned — and payments with a refund in flight, since that money is
  // on its way back too.
  let totalPaid = 0;
  payments.forEach((p) => {
    if (p.status !== 'void' && !isPendingRefund(p)) totalPaid += Number(p.amount || 0);
  });

  summaryEl.style.display = 'grid';
  summaryTotalPaidEl.textContent = formatCurrency(totalPaid, payments[0]?.currency || 'PHP');
  summaryCountEl.textContent = payments.length;

  listEl.innerHTML = payments.map(renderRow).join('');
}

function renderRow(payment) {
  const { label, cssClass } = statusBadge(payment);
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

function statusBadge(payment) {
  if (isPendingRefund(payment)) {
    return { label: 'Refund pending', cssClass: 'payhist__status--pending' };
  }
  switch (payment.status) {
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