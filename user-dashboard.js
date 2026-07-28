import { auth, db } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { doc, getDoc, collection, query, where, orderBy, getDocs } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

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

  // Populate name + avatar
  document.getElementById('username').textContent = currentUser.name || 'User';
  document.getElementById('sidebarName').textContent = currentUser.name || 'User';

  const avatarEl = document.getElementById('sidebarAvatar');
  if (currentUser.avatar) {
    avatarEl.style.backgroundImage = `url('${currentUser.avatar}')`;
    avatarEl.style.backgroundSize = 'cover';
    avatarEl.style.backgroundPosition = 'center';
    avatarEl.textContent = '';
  } else {
    avatarEl.textContent = (currentUser.name || 'U').charAt(0).toUpperCase();
  }

  // Load tickets (assumes a "tickets" collection keyed by attendeeEmail)
  await loadTickets(currentUser.email);
});

async function loadTickets(email) {
  const now = new Date();

  const ticketsRef = collection(db, "tickets");
  const q = query(
    ticketsRef,
    where("attendeeEmail", "==", email),
    where("status", "==", "issued"),
    orderBy("eventDatetime", "asc")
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
      const eventDate = ticket.eventDatetime?.toDate ? ticket.eventDatetime.toDate() : new Date(ticket.eventDatetime);
      if (eventDate >= now) {
        upcomingTickets.push(ticket);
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
          <span>${escapeHtml(ticket.eventDate)}</span>
        </div>
        <a href="my-tickets.html" class="view-btn"><i class="fa-solid fa-qrcode"></i> View QR</a>
      </div>
    `).join('');

  } catch (error) {
    console.error("Error loading tickets:", error);
    container.innerHTML = `<p class="recent-tickets__empty">Unable to load tickets right now.</p>`;
  }
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}