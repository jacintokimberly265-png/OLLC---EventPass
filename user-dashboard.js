import {
  auth,
  db,
  onAuthStateChanged,
  doc,
  getDoc,
  collection,
  collectionGroup,
  query,
  where,
  orderBy,
  getDocs
} from './firebase-config.js';
import { initNotifications } from './notifications.js';

let currentAuthUser = null;
let currentUserData = null;

// ---- Sidebar profile (+ dashboard welcome name): paint instantly from
// a cached copy so the page never shows the static "Loading.../Student"
// placeholder or "Welcome back, User!" while the Firebase auth + user-doc
// round trip is in flight. Shared cache key with the other dashboard
// pages — see announcements.js / my-tickets.js / browse-events.js /
// payment-history.js for the same pattern. ----
const SIDEBAR_CACHE_KEY = 'ollc_sidebarProfile';
const usernameEl = document.getElementById('username');
const mainAvatarEl = document.getElementById('sidebarMainAvatar');
const mainNameEl = document.getElementById('sidebarMainName');
const mainSectionEl = document.getElementById('sidebarMainSection');

// ---- Total Events count: this must reflect events that exist in the
// "events" collection (same source Browse Events reads from), NOT the
// set of events the current user happens to hold tickets for. Cached
// separately so it doesn't flash back to 0 between page loads. ----
const TOTAL_EVENTS_CACHE_KEY = 'ollc_totalEventsCount';

// Builds the sidebar's course line, e.g. "BSIT 3-B". Falls back to just
// the course (or "Student") if yearLevel/section aren't set on the
// profile yet — older accounts created before those fields existed, or
// a profile still mid-edit.
function formatCourseSection(data) {
  if (!data || !data.course) return 'Student';
  if (data.yearLevel != null && data.section) {
    return `${data.course} ${data.yearLevel}-${data.section}`;
  }
  return data.course;
}

function paintSidebar(data) {
  if (!data) return;
  if (usernameEl) usernameEl.textContent = data.name || 'User';
  if (mainAvatarEl) {
    if (data.avatar) {
      mainAvatarEl.style.backgroundImage = `url('${data.avatar}')`;
      mainAvatarEl.style.backgroundSize = 'cover';
      mainAvatarEl.style.backgroundPosition = 'center';
      mainAvatarEl.textContent = '';
    } else {
      mainAvatarEl.style.backgroundImage = '';
      mainAvatarEl.textContent = (data.name || 'U').charAt(0).toUpperCase();
    }
  }
  if (mainNameEl) mainNameEl.textContent = data.name || 'User';
  if (mainSectionEl) mainSectionEl.textContent = formatCourseSection(data);
}

function paintTotalEvents(count) {
  const el = document.getElementById('totalEventsCount');
  if (el && count != null) el.textContent = count;
}

try {
  const cachedProfile = JSON.parse(sessionStorage.getItem(SIDEBAR_CACHE_KEY) || 'null');
  paintSidebar(cachedProfile);
} catch (_) {
  /* corrupted cache — ignore, blank placeholder stays until real data loads */
}

// Paint the Total Events count instantly from cache too, so it doesn't
// sit at 0 (or the static placeholder) while Firestore is in flight.
try {
  const cachedCount = sessionStorage.getItem(TOTAL_EVENTS_CACHE_KEY);
  if (cachedCount != null) paintTotalEvents(cachedCount);
} catch (_) {
  /* ignore — real count loads shortly after anyway */
}

// Wait to see if a user is logged in before doing anything
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    // Not logged in — send them back to login, same as your PHP session check
    window.location.href = "login.html";
    return;
  }

  // Fetch the user's profile from Firestore
  const userDocRef = doc(db, "users", user.uid);
  const userDocSnap = await getDoc(userDocRef);

  if (!userDocSnap.exists()) {
    window.location.href = "login.html";
    return;
  }

  const currentUser = userDocSnap.data();
  currentAuthUser = user;
  currentUserData = currentUser;

  paintSidebar(currentUser);
  try {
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

  // Tickets and the site-wide event count are independent of each other,
  // so load them in parallel rather than one blocking the other.
  await Promise.all([
    loadTickets(user.uid),
    loadTotalEventsCount()
  ]);

  // Load the notification bell's dropdown contents/unread state
  initNotifications(user, currentUserData);

  // Make the UID available to Ollie's chat widget so it can look up this
  // user's own tickets when answering questions.
  window.currentUserUid = user.uid;
});

async function loadTickets(uid) {
  const now = new Date();

  const ticketsRef = collectionGroup(db, "tickets");
  const q = query(
    ticketsRef,
    where("uid", "==", uid),
    where("status", "==", "issued"),
    orderBy("eventDate", "asc")
  );
  const container = document.getElementById('ticketsContainer');

  try {
    const snapshot = await getDocs(q);

    // Filter upcoming tickets (event hasn't happened yet)
    const upcomingTickets = [];

    snapshot.forEach((docSnap) => {
      const ticket = docSnap.data();
      const eventDate = ticket.eventDate?.toDate ? ticket.eventDate.toDate() : new Date(ticket.eventDate);
      if (eventDate >= now) {
        upcomingTickets.push({ ...ticket, _eventDate: eventDate });
      }
    });

    document.getElementById('activeTicketsCount').textContent = upcomingTickets.length;

    if (upcomingTickets.length === 0) {
      container.innerHTML = `<p class="recent-tickets__empty">You have no upcoming tickets yet. <a href="browse-events.html">Browse events</a> to get started.</p>`;
      return;
    }

    container.innerHTML = upcomingTickets.map(ticket => `
      <div class="ticket-row">
        <div class="ticket-info">
          <strong>${escapeHtml(ticket.eventName)}</strong>
          <span>${escapeHtml(formatDate(ticket._eventDate))}</span>
        </div>
        <a href="my-tickets.html" class="view-btn"><i class="fa-solid fa-qrcode"></i> View QR</a>
      </div>
    `).join('');

  } catch (error) {
    console.error("Error loading tickets:", error);
    container.innerHTML = `<p class="recent-tickets__empty">Unable to load tickets right now.</p>`;
  }
}

// Counts events straight from the "events" collection — the same source
// and status filter Browse Events uses ("upcoming" or "ongoing") — so
// this card always matches what a student actually sees there. This is
// intentionally decoupled from loadTickets(): a student with zero
// tickets should still see the real total event count, not 0.
async function loadTotalEventsCount() {
  try {
    const eventsRef = collection(db, "events");
    const q = query(
      eventsRef,
      where("status", "in", ["upcoming", "ongoing"])
    );
    const snapshot = await getDocs(q);
    const count = snapshot.docs.filter((docSnap) => {
      const event = docSnap.data();
      if (!event.eventEndDate) return true;
      const endDate = event.eventEndDate?.toDate
        ? event.eventEndDate.toDate()
        : new Date(event.eventEndDate);
      return isNaN(endDate) || new Date() < endDate;
    }).length;

    paintTotalEvents(count);
    try {
      sessionStorage.setItem(TOTAL_EVENTS_CACHE_KEY, String(count));
    } catch (_) {
      /* sessionStorage unavailable (e.g. private mode) — safe to skip caching */
    }
  } catch (error) {
    console.error("Error loading total events count:", error);
    // Leave whatever's currently painted (cached value or placeholder)
    // rather than zeroing it out on a transient failure.
  }
}

function formatDate(date) {
  if (!(date instanceof Date) || isNaN(date)) return '';
  return date.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}