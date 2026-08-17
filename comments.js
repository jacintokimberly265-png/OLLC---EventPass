// ---- Sample data. Replace with comments from your backend. ----
let comments = [
  { id: 1, author: 'Maria Santos', email: 'maria.s@example.com', body: 'Excited for the Tech Summit this year! Will there be a livestream option for those who can\'t attend in person?', post: 'Tech Summit 2026 Registration Now Open', status: 'approved', time: '2 hours ago', color: '#2a5ba0' },
  { id: 2, author: 'John Reyes', email: 'jreyes@example.com', body: 'Do booth applications for the career fair include food vendors, or is that a separate process?', post: 'Career Fair Booth Applications Close Friday', status: 'pending', time: '5 hours ago', color: '#1fa971' },
  { id: 3, author: 'Anna Cruz', email: 'anna.cruz@example.com', body: 'Looking forward to seeing everyone at the homecoming night! Is there parking available near the rooftop venue?', post: 'Alumni Homecoming Night: What to Expect', status: 'approved', time: '1 day ago', color: '#8b5fbf' },
  { id: 4, author: 'CryptoDeals4U', email: 'promo@spamsite.net', body: 'Great post! Check out my link for amazing deals on watches and electronics, best prices guaranteed!!!', post: 'Tech Summit 2026 Registration Now Open', status: 'spam', time: '1 day ago', color: '#e0503c' },
  { id: 5, author: 'Mark Villanueva', email: 'mvillanueva@example.com', body: 'Will the leadership forum sessions be recorded for those with scheduling conflicts?', post: 'Leadership Forum Speaker Lineup Announced', status: 'pending', time: '2 days ago', color: '#d9a441' },
  { id: 6, author: 'Grace Lim', email: 'grace.lim@example.com', body: 'Thank you for the update on venue changes, saved me a lot of confusion on the day!', post: 'Venue Changes for July Events', status: 'approved', time: '3 days ago', color: '#6b7a8d' },
];

let activeFilter = 'all';
let searchTerm = '';
let selected = new Set();

const commentsCard = document.getElementById('commentsCard');
const selectionBar = document.getElementById('selectionBar');
const selectionCount = document.getElementById('selectionCount');

function initials(name) {
  return name.split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
}

function updateCounts() {
  document.getElementById('countAll').textContent = comments.length;
  document.getElementById('countPending').textContent = comments.filter(c => c.status === 'pending').length;
  document.getElementById('countApproved').textContent = comments.filter(c => c.status === 'approved').length;
  document.getElementById('countSpam').textContent = comments.filter(c => c.status === 'spam').length;
}

function filteredComments() {
  let list = comments.filter(c => activeFilter === 'all' || c.status === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter(c => c.author.toLowerCase().includes(q) || c.body.toLowerCase().includes(q));
  }
  return list;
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

function setStatus(ids, status) {
  comments = comments.map(c => ids.includes(c.id) ? { ...c, status } : c);
  ids.forEach(id => selected.delete(id));
  updateCounts();
  renderSelectionBar();
  render();
}

function deleteComments(ids) {
  comments = comments.filter(c => !ids.includes(c.id));
  ids.forEach(id => selected.delete(id));
  updateCounts();
  renderSelectionBar();
  render();
}

function render() {
  const list = filteredComments();

  if (list.length === 0) {
    commentsCard.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-comment-slash"></i>
        No comments match your search or filter.
      </div>`;
    return;
  }

  commentsCard.innerHTML = list.map(c => `
    <div class="comment-row ${c.status === 'pending' ? 'pending' : ''} ${c.status === 'spam' ? 'spam' : ''}" data-id="${c.id}">
      <div class="comment-select">
        <input type="checkbox" ${selected.has(c.id) ? 'checked' : ''} data-select="${c.id}">
      </div>
      <div class="avatar" style="background:${c.color}">${initials(c.author)}</div>
      <div class="comment-main">
        <div class="comment-head">
          <span class="comment-author">${c.author}</span>
          <span class="comment-email">${c.email}</span>
          ${c.status === 'pending' ? '<span class="badge pending">Pending</span>' : ''}
          ${c.status === 'spam' ? '<span class="badge spam">Spam</span>' : ''}
          <span class="comment-time">${c.time}</span>
        </div>
        <div class="comment-context">On <a href="#">${c.post}</a></div>
        <div class="comment-body">${c.body}</div>
        <div class="comment-actions">
          ${c.status !== 'approved' ? `<button class="btn btn-success-outline approve-btn"><i class="fa-solid fa-check"></i> Approve</button>` : ''}
          <button class="btn btn-outline reply-btn"><i class="fa-solid fa-reply"></i> Reply</button>
          ${c.status !== 'spam' ? `<button class="btn btn-outline spam-btn"><i class="fa-solid fa-ban"></i> Spam</button>` : `<button class="btn btn-success-outline unspam-btn"><i class="fa-solid fa-rotate-left"></i> Not spam</button>`}
          <button class="btn btn-danger-outline delete-btn"><i class="fa-solid fa-trash"></i> Delete</button>
        </div>
        <div class="reply-box" id="reply-${c.id}">
          <textarea placeholder="Write a reply as Admin..."></textarea>
          <div class="reply-actions">
            <button class="btn btn-outline cancel-reply-btn">Cancel</button>
            <button class="btn btn-primary send-reply-btn"><i class="fa-solid fa-paper-plane"></i> Send reply</button>
          </div>
        </div>
      </div>
    </div>
  `).join('');

  // Bind interactions
  commentsCard.querySelectorAll('[data-select]').forEach(cb => {
    cb.addEventListener('change', (e) => toggleSelect(Number(e.target.dataset.select)));
  });
  commentsCard.querySelectorAll('.approve-btn').forEach(btn => {
    btn.addEventListener('click', (e) => setStatus([Number(e.target.closest('.comment-row').dataset.id)], 'approved'));
  });
  commentsCard.querySelectorAll('.spam-btn').forEach(btn => {
    btn.addEventListener('click', (e) => setStatus([Number(e.target.closest('.comment-row').dataset.id)], 'spam'));
  });
  commentsCard.querySelectorAll('.unspam-btn').forEach(btn => {
    btn.addEventListener('click', (e) => setStatus([Number(e.target.closest('.comment-row').dataset.id)], 'pending'));
  });
  commentsCard.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', (e) => deleteComments([Number(e.target.closest('.comment-row').dataset.id)]));
  });
  commentsCard.querySelectorAll('.reply-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = e.target.closest('.comment-row').dataset.id;
      document.getElementById(`reply-${id}`).classList.toggle('show');
    });
  });
  commentsCard.querySelectorAll('.cancel-reply-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const box = e.target.closest('.reply-box');
      box.classList.remove('show');
      box.querySelector('textarea').value = '';
    });
  });
  commentsCard.querySelectorAll('.send-reply-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const box = e.target.closest('.reply-box');
      const textarea = box.querySelector('textarea');
      if (!textarea.value.trim()) return;
      // TODO: replace with your actual API call, e.g.
      // fetch(`/api/comments/${id}/reply`, { method: 'POST', body: JSON.stringify({ body: textarea.value }) })
      textarea.value = '';
      box.classList.remove('show');
      alert('Reply sent.'); // Replace with an inline confirmation in your real app
    });
  });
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

// Bulk actions
document.getElementById('bulkApprove').addEventListener('click', () => setStatus(Array.from(selected), 'approved'));
document.getElementById('bulkSpam').addEventListener('click', () => setStatus(Array.from(selected), 'spam'));
document.getElementById('bulkDelete').addEventListener('click', () => deleteComments(Array.from(selected)));

updateCounts();
render();