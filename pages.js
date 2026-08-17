// ---- Sample data. Replace with pages from your backend. ----
let pages = [
  { id: 1, title: 'Home', slug: '/', template: 'Landing Page', status: 'published', date: '2026-06-30', parentId: null, isHome: true, icon: 'fa-house', color: '#e30b5c' },
  { id: 2, title: 'About Us', slug: 'about-us', template: 'Default', status: 'published', date: '2026-06-27', parentId: null, icon: 'fa-file', color: '#1fa971' },
  { id: 3, title: 'Our Team', slug: 'about-us/team', template: 'Default', status: 'published', date: '2026-06-25', parentId: 2, icon: 'fa-file', color: '#1fa971' },
  { id: 4, title: 'Events', slug: 'events', template: 'Full Width', status: 'published', date: '2026-06-29', parentId: null, icon: 'fa-file', color: '#8b5fbf' },
  { id: 5, title: 'FAQ', slug: 'faq', template: 'Default', status: 'published', date: '2026-06-20', parentId: null, icon: 'fa-file', color: '#d9a441' },
  { id: 6, title: 'Contact', slug: 'contact', template: 'Contact', status: 'published', date: '2026-06-18', parentId: null, icon: 'fa-file', color: '#e0503c' },
  { id: 7, title: 'Sponsorship Packages', slug: 'sponsorship', template: 'Default', status: 'draft', date: '2026-07-01', parentId: null, icon: 'fa-file', color: '#6b7a8d' },
  { id: 8, title: 'Privacy Policy', slug: 'privacy-policy', template: 'Default', status: 'draft', date: '2026-06-10', parentId: null, icon: 'fa-file', color: '#6b7a8d' },
];

const pagesBody = document.getElementById('pagesBody');
const searchInput = document.getElementById('searchInput');
const filterTabs = document.getElementById('filterTabs');
const pageParentSelect = document.getElementById('pageParent');
let activeFilter = 'all';
let searchTerm = '';

function formatDate(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function slugify(str) {
  return str.toLowerCase().trim().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-');
}

function refreshParentOptions(excludeId) {
  pageParentSelect.innerHTML = '<option value="">None (top level)</option>' +
    pages.filter(p => p.id !== excludeId).map(p => `<option value="${p.id}">${p.title}</option>`).join('');
}

function renderTable() {
  let list = pages.filter(p => activeFilter === 'all' || p.status === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter(p => p.title.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q));
  }

  if (list.length === 0) {
    pagesBody.innerHTML = `
      <tr class="empty-row">
        <td colspan="6">
          <i class="fa-solid fa-inbox"></i>
          No pages match your search or filter.
        </td>
      </tr>`;
    return;
  }

  pagesBody.innerHTML = list.map(p => `
    <tr data-id="${p.id}">
      <td>
        <div class="page-title-cell">
          <div class="page-icon" style="background:${p.color}"><i class="fa-solid ${p.icon}"></i></div>
          <span class="page-title">${p.parentId ? '<span class="child-indent">&#8627;</span>' : ''}${p.title}</span>
          ${p.isHome ? '<span class="home-badge"><i class="fa-solid fa-star"></i> Home</span>' : ''}
        </div>
      </td>
      <td><span class="slug">/${p.slug}</span></td>
      <td>${p.template}</td>
      <td><span class="status-pill status-${p.status === 'published' ? 'live' : 'draft'}">${p.status.charAt(0).toUpperCase() + p.status.slice(1)}</span></td>
      <td>${formatDate(p.date)}</td>
      <td>
        <div class="row-actions">
          <button class="media-icon-btn view-btn" title="View page"><i class="fa-solid fa-eye"></i></button>
          <button class="media-icon-btn edit-btn" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="media-icon-btn danger delete-btn" title="Delete" ${p.isHome ? 'disabled' : ''}><i class="fa-solid fa-trash"></i></button>
        </div>
      </td>
    </tr>
  `).join('');

  pagesBody.querySelectorAll('.delete-btn:not(:disabled)').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = Number(e.target.closest('tr').dataset.id);
      pages = pages.filter(p => p.id !== id && p.parentId !== id);
      renderTable();
    });
  });
  pagesBody.querySelectorAll('.edit-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = Number(e.target.closest('tr').dataset.id);
      openModal(pages.find(p => p.id === id));
    });
  });
  pagesBody.querySelectorAll('.view-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = Number(e.target.closest('tr').dataset.id);
      const p = pages.find(x => x.id === id);
      window.open('/' + p.slug, '_blank');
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
const pageForm = document.getElementById('pageForm');
const pageTitleInput = document.getElementById('pageTitleInput');
const pageSlugInput = document.getElementById('pageSlugInput');
let editingId = null;
let slugManuallyEdited = false;

function openModal(page) {
  editingId = page ? page.id : null;
  slugManuallyEdited = false;
  modalTitle.textContent = page ? 'Edit page' : 'New page';
  refreshParentOptions(editingId);

  pageTitleInput.value = page ? page.title : '';
  pageSlugInput.value = page ? page.slug : '';
  document.getElementById('pageTemplate').value = page ? page.template : 'Default';
  document.getElementById('pageParent').value = page && page.parentId ? page.parentId : '';
  document.getElementById('pageStatus').value = page ? page.status : 'draft';
  modalOverlay.classList.add('show');
}
function closeModal() {
  modalOverlay.classList.remove('show');
  pageForm.reset();
  editingId = null;
}

pageSlugInput.addEventListener('input', () => { slugManuallyEdited = true; });
pageTitleInput.addEventListener('input', () => {
  if (!slugManuallyEdited) pageSlugInput.value = slugify(pageTitleInput.value);
});
document.getElementById('newPageBtn').addEventListener('click', () => openModal(null));
document.getElementById('closeModal').addEventListener('click', closeModal);
document.getElementById('cancelModal').addEventListener('click', closeModal);
modalOverlay.addEventListener('click', (e) => { if (e.target === modalOverlay) closeModal(); });

pageForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const title = pageTitleInput.value.trim();
  if (!title) return;

  const parentVal = document.getElementById('pageParent').value;
  const data = {
    title,
    slug: pageSlugInput.value.trim() || slugify(title),
    template: document.getElementById('pageTemplate').value,
    status: document.getElementById('pageStatus').value,
    parentId: parentVal ? Number(parentVal) : null,
  };

  if (editingId) {
    pages = pages.map(p => p.id === editingId ? { ...p, ...data } : p);
  } else {
    // TODO: replace with your actual API call, e.g.
    // fetch('/api/pages', { method: 'POST', body: JSON.stringify(data) })
    pages.push({
      id: Math.max(0, ...pages.map(p => p.id)) + 1,
      date: new Date().toISOString().slice(0, 10),
      icon: 'fa-file',
      color: '#6b7a8d',
      ...data,
    });
  }

  renderTable();
  closeModal();
});

renderTable();