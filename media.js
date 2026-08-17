// ---- Sample data. Replace with files from your backend/storage. ----
let files = [
  { id: 1, name: 'tech-summit-banner.jpg', type: 'image', size: '1.2 MB', date: '2026-06-28', color: '#e30b5c', icon: 'fa-image' },
  { id: 2, name: 'career-fair-poster.png', type: 'image', size: '2.4 MB', date: '2026-06-25', color: '#1fa971', icon: 'fa-image' },
  { id: 3, name: 'alumni-night-flyer.png', type: 'image', size: '980 KB', date: '2026-06-20', color: '#8b5fbf', icon: 'fa-image' },
  { id: 4, name: 'sponsorship-deck.pdf', type: 'document', size: '3.1 MB', date: '2026-06-18', color: '#e0503c', icon: 'fa-file-pdf' },
  { id: 5, name: 'registration-guidelines.docx', type: 'document', size: '540 KB', date: '2026-06-15', color: '#0b1257', icon: 'fa-file-word' },
  { id: 6, name: 'venue-floor-plan.pdf', type: 'document', size: '1.8 MB', date: '2026-06-12', color: '#d9a441', icon: 'fa-file-pdf' },
  { id: 7, name: 'event-recap-2025.mp4', type: 'video', size: '48.6 MB', date: '2026-06-08', color: '#0b1257', icon: 'fa-film' },
  { id: 8, name: 'speaker-intro-reel.mp4', type: 'video', size: '22.1 MB', date: '2026-06-05', color: '#0b1257', icon: 'fa-film' },
  { id: 9, name: 'attendee-list-export.xlsx', type: 'document', size: '210 KB', date: '2026-06-01', color: '#1fa971', icon: 'fa-file-excel' },
];

let activeFilter = 'all';
let searchTerm = '';
let currentView = 'grid';
let selected = new Set();

const mediaGrid = document.getElementById('mediaGrid');
const mediaListBody = document.getElementById('mediaListBody');
const mediaListEl = document.getElementById('mediaList');
const selectionBar = document.getElementById('selectionBar');
const selectionCount = document.getElementById('selectionCount');

function filteredFiles() {
  let list = files.filter(f => activeFilter === 'all' || f.type === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter(f => f.name.toLowerCase().includes(q));
  }
  return list;
}

function formatDate(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function renderSelectionBar() {
  if (selected.size > 0) {
    selectionBar.classList.add('show');
    selectionCount.textContent = `${selected.size} selected`;
  } else {
    selectionBar.classList.remove('show');
  }
}

function toggleSelect(id) {
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  renderSelectionBar();
  render();
}

function render() {
  const list = filteredFiles();

  if (list.length === 0) {
    mediaGrid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1;">
        <i class="fa-solid fa-folder-open"></i>
        No files match your search or filter.
      </div>`;
    mediaListBody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--ink-500);">No files found.</td></tr>`;
    return;
  }

  // Grid view
  mediaGrid.innerHTML = list.map(f => `
    <div class="media-card ${selected.has(f.id) ? 'selected' : ''}" data-id="${f.id}">
      <div class="media-check" data-select="${f.id}">${selected.has(f.id) ? '<i class="fa-solid fa-check"></i>' : ''}</div>
      <div class="media-thumb" style="background:${f.color}"><i class="fa-solid ${f.icon}"></i></div>
      <div class="media-info">
        <div class="media-name">${f.name}</div>
        <div class="media-meta">${f.size} &middot; ${formatDate(f.date)}</div>
      </div>
    </div>
  `).join('');

  // List view
  mediaListBody.innerHTML = list.map(f => `
    <tr data-id="${f.id}">
      <td><input type="checkbox" ${selected.has(f.id) ? 'checked' : ''} data-select="${f.id}"></td>
      <td>
        <div class="list-name-cell">
          <div class="list-thumb" style="background:${f.color}"><i class="fa-solid ${f.icon}"></i></div>
          <span style="font-weight:600;">${f.name}</span>
        </div>
      </td>
      <td style="text-transform:capitalize;">${f.type}</td>
      <td>${f.size}</td>
      <td>${formatDate(f.date)}</td>
      <td>
        <button class="media-icon-btn danger" data-delete="${f.id}" title="Delete"><i class="fa-solid fa-trash"></i></button>
      </td>
    </tr>
  `).join('');

  // Bind interactions
  mediaGrid.querySelectorAll('.media-check').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSelect(Number(el.dataset.select));
    });
  });
  mediaGrid.querySelectorAll('.media-card').forEach(card => {
    card.addEventListener('click', () => openDetail(Number(card.dataset.id)));
  });
  mediaListBody.querySelectorAll('[data-select]').forEach(cb => {
    cb.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSelect(Number(cb.dataset.select));
    });
  });
  mediaListBody.querySelectorAll('[data-delete]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteFiles([Number(btn.dataset.delete)]);
    });
  });
  mediaListBody.querySelectorAll('tr').forEach(row => {
    row.addEventListener('click', () => openDetail(Number(row.dataset.id)));
  });
}

function deleteFiles(ids) {
  files = files.filter(f => !ids.includes(f.id));
  ids.forEach(id => selected.delete(id));
  renderSelectionBar();
  render();
}

// Filters & search
document.getElementById('filterTabs').querySelectorAll('button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#filterTabs button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeFilter = btn.dataset.filter;
    render();
  });
});
document.getElementById('searchInput').addEventListener('input', (e) => {
  searchTerm = e.target.value;
  render();
});

// View toggle
document.getElementById('viewToggle').querySelectorAll('button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#viewToggle button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentView = btn.dataset.view;
    mediaGrid.classList.toggle('hide', currentView !== 'grid');
    mediaListEl.classList.toggle('show', currentView === 'list');
  });
});

// Selection bar actions
document.getElementById('clearSelection').addEventListener('click', () => {
  selected.clear();
  renderSelectionBar();
  render();
});
document.getElementById('deleteSelected').addEventListener('click', () => {
  deleteFiles(Array.from(selected));
});

// Upload (dropzone + button)
const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');

function handleNewFiles(fileList) {
  Array.from(fileList).forEach(file => {
    const isImage = file.type.startsWith('image/');
    const isVideo = file.type.startsWith('video/');
    const type = isImage ? 'image' : isVideo ? 'video' : 'document';
    const icon = isImage ? 'fa-image' : isVideo ? 'fa-film' : 'fa-file';
    const color = isImage ? '#e30b5c' : isVideo ? '#0b1257' : '#8b5fbf';
    files.unshift({
      id: Math.max(0, ...files.map(f => f.id)) + 1,
      name: file.name,
      type,
      size: (file.size / (1024 * 1024)).toFixed(1) + ' MB',
      date: new Date().toISOString().slice(0, 10),
      color, icon,
    });
    // TODO: replace with your actual upload call, e.g.
    // const formData = new FormData(); formData.append('file', file);
    // fetch('/api/media', { method: 'POST', body: formData });
  });
  render();
}

document.getElementById('uploadBtn').addEventListener('click', () => fileInput.click());
dropzone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (e) => handleNewFiles(e.target.files));

['dragover', 'dragenter'].forEach(evt => {
  dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
});
['dragleave', 'drop'].forEach(evt => {
  dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.remove('dragover'); });
});
dropzone.addEventListener('drop', (e) => {
  if (e.dataTransfer.files.length) handleNewFiles(e.dataTransfer.files);
});

// Detail modal
const modalOverlay = document.getElementById('modalOverlay');
let detailFileId = null;

function openDetail(id) {
  const f = files.find(x => x.id === id);
  if (!f) return;
  detailFileId = id;
  document.getElementById('modalFileName').textContent = f.name;
  document.getElementById('modalPreview').style.background = f.color;
  document.getElementById('modalPreview').innerHTML = `<i class="fa-solid ${f.icon}"></i>`;
  document.getElementById('modalBody').innerHTML = `
    <div class="row"><span>Type</span><span style="text-transform:capitalize;">${f.type}</span></div>
    <div class="row"><span>Size</span><span>${f.size}</span></div>
    <div class="row"><span>Uploaded</span><span>${formatDate(f.date)}</span></div>
  `;
  modalOverlay.classList.add('show');
}
function closeModal() {
  modalOverlay.classList.remove('show');
  detailFileId = null;
}
document.getElementById('closeModal').addEventListener('click', closeModal);
document.getElementById('modalClose2').addEventListener('click', closeModal);
modalOverlay.addEventListener('click', (e) => { if (e.target === modalOverlay) closeModal(); });
document.getElementById('modalDelete').addEventListener('click', () => {
  if (detailFileId) deleteFiles([detailFileId]);
  closeModal();
});

render();