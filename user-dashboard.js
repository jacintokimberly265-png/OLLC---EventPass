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

  // Populate name + avatar
  document.getElementById('username').textContent = currentUser.name || 'User';

  const mainAvatarEl = document.getElementById('sidebarMainAvatar');
  const mainNameEl = document.getElementById('sidebarMainName');
  const mainSectionEl = document.getElementById('sidebarMainSection');

  [mainAvatarEl].forEach((el) => {
    if (!el) return;
    if (currentUser.avatar) {
      el.style.backgroundImage = `url('${currentUser.avatar}')`;
      el.style.backgroundSize = 'cover';
      el.style.backgroundPosition = 'center';
      el.textContent = '';
    } else {
      el.style.backgroundImage = '';
      el.textContent = (currentUser.name || 'U').charAt(0).toUpperCase();
    }
  });

  if (mainNameEl) mainNameEl.textContent = currentUser.name || 'User';
  if (mainSectionEl) mainSectionEl.textContent = currentUser.course || 'Student';

  // Load tickets — tickets live in the "tickets" subcollection under each
  // event doc (events/{eventId}/tickets), keyed by uid, so we use
  // collectionGroup to search across all events at once.
  await loadTickets(user.uid);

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
    const allEventIds = new Set();

    snapshot.forEach((docSnap) => {
      const ticket = docSnap.data();
      allEventIds.add(ticket.eventId);
      const eventDate = ticket.eventDate?.toDate ? ticket.eventDate.toDate() : new Date(ticket.eventDate);
      if (eventDate >= now) {
        upcomingTickets.push({ ...ticket, _eventDate: eventDate });
      }
    });

    document.getElementById('activeTicketsCount').textContent = upcomingTickets.length;
    document.getElementById('totalEventsCount').textContent = allEventIds.size;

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

function formatDate(date) {
  if (!(date instanceof Date) || isNaN(date)) return '';
  return date.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}