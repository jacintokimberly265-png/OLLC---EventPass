import {
  auth,
  db,
  onAuthStateChanged,
  doc,
  getDoc,
  updateDoc,
  collection,
  collectionGroup,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  serverTimestamp
} from './firebase-config.js';

// ---- DOM refs (notification bell) ----
const notifBell = document.getElementById('notifBell');
const notifBadge = document.getElementById('notifBadge');
const notifDropdown = document.getElementById('notifDropdown');
const notifList = document.getElementById('notifList');
const dashboardSearch = document.getElementById('dashboardSearch');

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
  document.getElementById('sidebarName').textContent = currentUser.name || 'User';

  const avatarEl = document.getElementById('sidebarAvatar');
  const mainAvatarEl = document.getElementById('sidebarMainAvatar');
  const mainNameEl = document.getElementById('sidebarMainName');
  const mainSectionEl = document.getElementById('sidebarMainSection');

  [avatarEl, mainAvatarEl].forEach((el) => {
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
  await loadNotifications();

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

// ---- Notification bell: dropdown contents ----
async function loadNotifications() {
  if (!notifList || !currentAuthUser) return;

  try {
    const ticketsRef = collectionGroup(db, "tickets");
    const q = query(
      ticketsRef,
      where("uid", "==", currentAuthUser.uid),
      orderBy("createdAt", "desc"),
      limit(10)
    );
    const snapshot = await getDocs(q);

    if (snapshot.empty) {
      notifList.innerHTML = '<div style="padding:16px 14px; font-size:13px; color:var(--text-faint);">No notifications yet.</div>';
      return;
    }

    let latestAt = null;
    let html = '';
    snapshot.forEach((docSnap) => {
      const n = docSnap.data();
      const isUsed = n.status === 'used';
      const ts = (isUsed && n.scannedAt) ? n.scannedAt : n.createdAt;
      const dateObj = ts && ts.toDate ? ts.toDate() : null;
      if (!latestAt && n.createdAt && n.createdAt.toDate) latestAt = n.createdAt.toDate();

      const dateStr = dateObj ? dateObj.toLocaleString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
      }) : '';

      html += `
        <div style="display:flex; gap:10px; padding:10px 14px; border-bottom:1px solid #f2f2f2; font-size:13px; ${isUsed ? 'opacity:0.7;' : ''}">
          <i class="fa-solid ${isUsed ? 'fa-circle-check' : 'fa-ticket'}" style="margin-top:2px; color:${isUsed ? '#22c55e' : '#6366f1'};"></i>
          <div>
            <div style="font-weight:500; color:${isUsed ? '#6b7280' : '#111827'};">
              <span style="color:${isUsed ? '#22c55e' : '#6366f1'}; font-weight:600;">${isUsed ? 'Ticket used' : 'Ticket issued'}</span>
              — ${escapeHtml(n.eventName || '')}
            </div>
            <div style="color:var(--text-faint); font-size:12px; margin-top:2px;">${escapeHtml(dateStr)}</div>
          </div>
        </div>`;
    });
    notifList.innerHTML = html;

    const lastSeen = currentUserData.last_notif_seen_at && currentUserData.last_notif_seen_at.toDate
      ? currentUserData.last_notif_seen_at.toDate() : null;
    const hasUnread = latestAt && (!lastSeen || latestAt > lastSeen);
    notifBadge.style.display = hasUnread ? 'block' : 'none';
  } catch (err) {
    console.error("Failed to load notifications:", err);
    notifList.innerHTML = '<div style="padding:16px 14px; font-size:13px; color:var(--text-faint);">Couldn\'t load notifications.</div>';
  }
}

// ---- Notification bell: toggle + mark as read ----
if (notifBell) {
  notifBell.addEventListener('click', async (e) => {
    e.stopPropagation();
    const isOpen = notifDropdown.style.display === 'block';
    notifDropdown.style.display = isOpen ? 'none' : 'block';

    if (!isOpen && notifBadge.style.display !== 'none') {
      notifBadge.style.display = 'none';
      try {
        await updateDoc(doc(db, "users", currentAuthUser.uid), {
          last_notif_seen_at: serverTimestamp()
        });
      } catch (err) {
        console.error("Failed to mark notifications read:", err);
      }
    }
  });

  document.addEventListener('click', (e) => {
    if (!notifDropdown.contains(e.target) && e.target !== notifBell) {
      notifDropdown.style.display = 'none';
    }
  });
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

// NOTE: this is the single source of truth for the "Enter in search box ->
// go to browse-events.html?search=..." behavior. user-dashboard.html also
// has an inline <script> block that does the exact same thing on the same
// #dashboardSearch element — remove that inline block so this listener
// isn't attached twice. Right now both fire on every Enter keypress with
// an identical resulting URL, so it's harmless today, but it's duplicate
// logic that will silently drift out of sync if either copy is ever
// edited without the other.
if (dashboardSearch) {
  dashboardSearch.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const term = dashboardSearch.value.trim();
    const url = term ? `browse-events.html?search=${encodeURIComponent(term)}` : 'browse-events.html';
    window.location.href = url;
  });
}