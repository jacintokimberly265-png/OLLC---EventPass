// ---- Sample data. Replace with data from your backend. ----
let posts = [
  { id: 1, title: 'Tech Summit 2026 Registration Now Open', excerpt: 'Secure your spot for this year\'s biggest tech gathering on campus.', category: 'Announcement', author: 'Admin', status: 'published', date: '2026-06-28' },
  { id: 2, title: 'Career Fair Booth Applications Close Friday', excerpt: 'Companies wishing to reserve a booth must apply before the deadline.', category: 'Event Update', author: 'Admin', status: 'published', date: '2026-06-25' },
  { id: 3, title: 'Alumni Homecoming Night: What to Expect', excerpt: 'A look at the program, venue, and special guests for this year.', category: 'News', author: 'J. Santos', status: 'scheduled', date: '2026-07-18' },
  { id: 4, title: 'Leadership Forum Speaker Lineup Announced', excerpt: 'Draft notes on confirmed speakers, pending final approval.', category: 'Press Release', author: 'Admin', status: 'draft', date: '2026-07-01' },
  { id: 5, title: 'Venue Changes for July Events', excerpt: 'Some sessions have moved rooms — check before you head out.', category: 'Event Update', author: 'M. Reyes', status: 'draft', date: '2026-06-30' },
];

const postsBody = document.getElementById('postsBody');
const searchInput = document.getElementById('searchInput');
const filterTabs = document.getElementById('filterTabs');
let activeFilter = 'all';
let searchTerm = '';

const tagColors = ['#e30b5c', '#1fa971', '#d9a441', '#8b5fbf', '#0b1257'];
function colorFor(id) { return tagColors[id % tagColors.length]; }
function initials(title) {
  return title.split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
}
function formatDate(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function statusClass(status) {
  if (status === 'published') return 'status-live';
  if (status === 'scheduled') return 'status-scheduled';
  return 'status-draft';
}

function renderStats() {
  document.getElementById('statTotal').textContent = posts.length;
  document.getElementById('statPublished').textContent = posts.filter(p => p.status === 'published').length;
  document.getElementById('statScheduled').textContent = posts.filter(p => p.status === 'scheduled').length;
  document.getElementById('statDraft').textContent = posts.filter(p => p.status === 'draft').length;
}

function renderTable() {
  let list = posts.filter(p => activeFilter === 'all' || p.status === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter(p => p.title.toLowerCase().includes(q) || p.author.toLowerCase().includes(q));
  }

  if (list.length === 0) {
    postsBody.innerHTML = `
      <tr class="empty-row">
        <td colspan="6">
          <i class="fa-solid fa-inbox"></i>
          No posts match your search or filter.
        </td>
      </tr>`;
    return;
  }

  postsBody.innerHTML = list.map(p => `
    <tr data-id="${p.id}">
      <td>
        <div class="post-title-cell">
          <div class="post-thumb" style="background:${colorFor(p.id)}">${initials(p.title)}</div>
          <div>
            <div class="post-title">${p.title}</div>
            <div class="post-excerpt">${p.excerpt || ''}</div>
          </div>
        </div>
      </td>
      <td>${p.category}</td>
      <td>${p.author}</td>
      <td><span class="status-pill ${statusClass(p.status)}">${p.status.charAt(0).toUpperCase() + p.status.slice(1)}</span></td>
      <td>${formatDate(p.date)}</td>
      <td>
        <div class="row-actions">
          <button class="media-icon-btn edit-btn" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="media-icon-btn danger delete-btn" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>
      </td>
    </tr>
  `).join('');

  postsBody.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = Number(e.target.closest('tr').dataset.id);
      posts = posts.filter(p => p.id !== id);
      renderStats();
      renderTable();
    });
  });
  postsBody.querySelectorAll('.edit-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = Number(e.target.closest('tr').dataset.id);
      openModal(posts.find(p => p.id === id));
    });
  });
}

filterTabs.querySelectorAll('button').forEach(btn => {
  btn.addEventListener('click', () => {
    filterTabs.querySelectorAll('button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeFilter = btn.dataset.filter;
    renderTable();
  });
});

searchInput.addEventListener('input', (e) => {
  searchTerm = e.target.value;
  renderTable();
});

// ---- Modal ----
const modalOverlay = document.getElementById('modalOverlay');
const modalTitle = document.getElementById('modalTitle');
const postForm = document.getElementById('postForm');
let editingId = null;

function openModal(post) {
  editingId = post ? post.id : null;
  modalTitle.textContent = post ? 'Edit post' : 'New post';
  document.getElementById('postTitle').value = post ? post.title : '';
  document.getElementById('postCategory').value = post ? post.category : 'Announcement';
  document.getElementById('postStatus').value = post ? post.status : 'draft';
  document.getElementById('postExcerpt').value = post ? post.excerpt : '';
  modalOverlay.classList.add('show');
}
function closeModal() {
  modalOverlay.classList.remove('show');
  postForm.reset();
  editingId = null;
}

document.getElementById('newPostBtn').addEventListener('click', () => openModal(null));
document.getElementById('closeModal').addEventListener('click', closeModal);
document.getElementById('cancelModal').addEventListener('click', closeModal);
modalOverlay.addEventListener('click', (e) => { if (e.target === modalOverlay) closeModal(); });

postForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const title = document.getElementById('postTitle').value.trim();
  if (!title) return;

  const data = {
    title,
    category: document.getElementById('postCategory').value,
    status: document.getElementById('postStatus').value,
    excerpt: document.getElementById('postExcerpt').value.trim(),
  };

  if (editingId) {
    posts = posts.map(p => p.id === editingId ? { ...p, ...data } : p);
  } else {
    // TODO: replace with your actual API call, e.g.
    // fetch('/api/posts', { method: 'POST', body: JSON.stringify(data) })
    posts.unshift({
      id: Math.max(0, ...posts.map(p => p.id)) + 1,
      author: 'Admin',
      date: new Date().toISOString().slice(0, 10),
      ...data,
    });
  }

  renderStats();
  renderTable();
  closeModal();
});

renderStats();
renderTable();