import {
  auth,
  db,
  onAuthStateChanged,
  doc,
  getDoc,
  collection,
  query,
  where,
  orderBy,
  getDocs
} from './firebase-config.js';
import { initNotifications } from './notifications.js';

let allPosts = [];
let activeFilter = 'all';
let searchTerm = '';
let visibleCount = 9;
const PAGE_SIZE = 9;

const grid = document.getElementById('announcementsGrid');
const searchInput = document.getElementById('announcementsSearch');
const filterSelect = document.getElementById('announcementsFilter');
const loadMoreBtn = document.getElementById('loadMoreBtn');

// ---- Sidebar profile: paint instantly from a cached copy so the page
// never shows the static "Loading.../Student" placeholder while the
// Firebase auth + user-doc round trip is in flight. Same sessionStorage
// pattern already used for the admin sidebar's display-name persistence. ----
const SIDEBAR_CACHE_KEY = 'ollc_sidebarProfile';
const mainAvatarEl = document.getElementById('sidebarMainAvatar');
const mainNameEl = document.getElementById('sidebarMainName');
const mainSectionEl = document.getElementById('sidebarMainSection');

function paintSidebar(profile) {
  if (!profile) return;
  if (mainAvatarEl) {
    if (profile.avatar) {
      mainAvatarEl.style.backgroundImage = `url('${profile.avatar}')`;
      mainAvatarEl.style.backgroundSize = 'cover';
      mainAvatarEl.style.backgroundPosition = 'center';
      mainAvatarEl.textContent = '';
    } else {
      mainAvatarEl.style.backgroundImage = '';
      mainAvatarEl.textContent = (profile.name || 'U').charAt(0).toUpperCase();
    }
  }
  if (mainNameEl) mainNameEl.textContent = profile.name || 'User';
  if (mainSectionEl) mainSectionEl.textContent = profile.course || 'Student';
}

// Paint from cache synchronously, before Firebase even resolves.
try {
  const cached = JSON.parse(sessionStorage.getItem(SIDEBAR_CACHE_KEY) || 'null');
  paintSidebar(cached);
} catch (_) {
  /* corrupted cache — ignore, static placeholder stays until real data loads */
}

// ---- Auth guard — same pattern as user-dashboard.js ----
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = 'login.html';
    return;
  }

  const userDocRef = doc(db, 'users', user.uid);
  const userDocSnap = await getDoc(userDocRef);

  if (!userDocSnap.exists()) {
    window.location.href = 'login.html';
    return;
  }

  const currentUser = userDocSnap.data();

  paintSidebar(currentUser);
  try {
    sessionStorage.setItem(SIDEBAR_CACHE_KEY, JSON.stringify({
      name: currentUser.name || 'User',
      course: currentUser.course || 'Student',
      avatar: currentUser.avatar || ''
    }));
  } catch (_) {
    /* sessionStorage unavailable (e.g. private mode) — safe to skip caching */
  }

  initNotifications(user, currentUser);

  await loadAnnouncements();
});

function formatDate(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr + 'T00:00:00');
  if (isNaN(date)) return '';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

async function loadAnnouncements() {
  grid.classList.add('announcements__grid--empty');
  grid.innerHTML = `<p class="announcements__empty">Loading announcements...</p>`;

  try {
    const postsRef = collection(db, 'posts');

    // Same public-read shape as posts-feed.js — status == 'published' is
    // required by firestore.rules for a non-admin list query. No limit()
    // here since this page is the full archive; filtering/paging below
    // happens client-side instead.
    const postsQuery = query(
      postsRef,
      where('status', '==', 'published'),
      orderBy('date', 'desc')
    );

    const snapshot = await getDocs(postsQuery);
    allPosts = snapshot.docs.map((docSnap) => docSnap.data());

    visibleCount = PAGE_SIZE;
    render();
  } catch (err) {
    console.error('Failed to load announcements:', err);
    grid.classList.add('announcements__grid--empty');
    grid.innerHTML = `<p class="announcements__empty">Unable to load announcements right now.</p>`;
    loadMoreBtn.style.display = 'none';
  }
}

function filteredPosts() {
  let list = allPosts.filter((p) => activeFilter === 'all' || p.category === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter(
      (p) =>
        (p.title || '').toLowerCase().includes(q) ||
        (p.excerpt || '').toLowerCase().includes(q) ||
        (p.author || '').toLowerCase().includes(q)
    );
  }
  return list;
}

function cardHTML(post, index) {
  return `
    <article class="announcements__card" data-index="${index}">
      <div class="announcements__card-top">
        <span class="announcements__badge">${escapeHtml(post.category)}</span>
        <span class="announcements__date">${formatDate(post.date)}</span>
      </div>
      <h3 class="announcements__title">${escapeHtml(post.title)}</h3>
      <p class="announcements__excerpt">${escapeHtml(post.excerpt)}</p>
      <div class="announcements__author"><i class="fa-solid fa-user"></i> ${escapeHtml(post.author)}</div>
    </article>
  `;
}

function render() {
  const list = filteredPosts();

  if (list.length === 0) {
    grid.classList.add('announcements__grid--empty');
    grid.innerHTML = `<p class="announcements__empty">No announcements match your search or filter.</p>`;
    loadMoreBtn.style.display = 'none';
    return;
  }

  grid.classList.remove('announcements__grid--empty');
  const visible = list.slice(0, visibleCount);
  grid.innerHTML = visible.map((p, i) => cardHTML(p, i)).join('');

  grid.querySelectorAll('.announcements__card').forEach((card) => {
    card.addEventListener('click', () => openModal(visible[Number(card.dataset.index)]));
  });

  loadMoreBtn.style.display = visibleCount < list.length ? 'block' : 'none';
}

filterSelect.addEventListener('change', () => {
  activeFilter = filterSelect.value;
  visibleCount = PAGE_SIZE;
  render();
});

searchInput.addEventListener('input', (e) => {
  searchTerm = e.target.value;
  visibleCount = PAGE_SIZE;
  render();
});

loadMoreBtn.addEventListener('click', () => {
  visibleCount += PAGE_SIZE;
  render();
});

// ---- Read-more modal ----
// Posts currently have no full "content"/body field (see posts.js — the
// admin form only captures title/category/status/excerpt), so this shows
// what's actually available rather than inventing a fake article body.
// Swap modalBody's content for a real content field once the admin form
// grows one.
const modalOverlay = document.getElementById('announcementModalOverlay');
const modalCategory = document.getElementById('modalCategory');
const modalTitle = document.getElementById('modalTitle');
const modalAuthor = document.getElementById('modalAuthor');
const modalDate = document.getElementById('modalDate');
const modalBody = document.getElementById('modalBody');

function openModal(post) {
  if (!post) return;
  modalCategory.textContent = post.category || '';
  modalTitle.textContent = post.title || '';
  modalAuthor.innerHTML = `<i class="fa-solid fa-user"></i> ${escapeHtml(post.author)}`;
  modalDate.innerHTML = `<i class="fa-solid fa-calendar-days"></i> ${formatDate(post.date)}`;
  modalBody.textContent = post.content || post.excerpt || '';
  modalOverlay.classList.add('show');
}

function closeModal() {
  modalOverlay.classList.remove('show');
}

document.getElementById('announcementModalClose').addEventListener('click', closeModal);
modalOverlay.addEventListener('click', (e) => {
  if (e.target === modalOverlay) closeModal();
});