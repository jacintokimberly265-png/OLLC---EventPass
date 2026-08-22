// comments.js
// Fully dynamic version — loads/updates/deletes comments from Firestore's
// "comments" collection, and saves replies into a "replies" subcollection
// under each comment. Keeps all existing element IDs from comments.html
// so no further HTML changes are needed.

import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import {
    db,
    collection,
    query,
    orderBy,
    getDocs,
    doc,
    updateDoc,
    deleteDoc,
    addDoc,
    serverTimestamp
} from "./firebase-config.js";

let comments = [];
let activeFilter = 'all';
let searchTerm = '';
let selected = new Set();

const commentsCard = document.getElementById('commentsCard');
const selectionBar = document.getElementById('selectionBar');
const selectionCount = document.getElementById('selectionCount');

// Rotating avatar color palette — assigned by index so admins don't
// need to store a color per comment in Firestore.
const PALETTE = ['#2a5ba0', '#1fa971', '#8b5fbf', '#e0503c', '#d9a441', '#6b7a8d'];

protectAdminPage((userData) => {
    loadComments();
});

async function loadComments() {
    commentsCard.innerHTML = `<div class="empty-state"><i class="fa-solid fa-spinner fa-spin"></i>Loading comments...</div>`;

    try {
        const commentsRef = collection(db, "comments");
        const q = query(commentsRef, orderBy("createdAt", "desc"));
        const snapshot = await getDocs(q);

        comments = [];
        snapshot.forEach((docSnap, i) => {
            const c = docSnap.data();
            comments.push({
                id: docSnap.id,
                author: c.author || 'Anonymous',
                email: c.email || '',
                body: c.body || '',
                post: c.post || '',
                status: c.status || 'pending',
                time: formatTime(c.createdAt),
                color: PALETTE[i % PALETTE.length]
            });
        });

        updateCounts();
        render();
    } catch (err) {
        console.error("Failed to load comments:", err);
        commentsCard.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i>Couldn't load comments — please refresh.</div>`;
    }
}

function formatTime(timestamp) {
    if (!timestamp?.toDate) return '';
    const date = timestamp.toDate();
    const diffMs = Date.now() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 60) return `${diffMins} min${diffMins !== 1 ? 's' : ''} ago`;
    const diffHrs = Math.floor(diffMins / 60);
    if (diffHrs < 24) return `${diffHrs} hour${diffHrs !== 1 ? 's' : ''} ago`;
    const diffDays = Math.floor(diffHrs / 24);
    return `${diffDays} day${diffDays !== 1 ? 's' : ''} ago`;
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str ?? '';
    return div.innerHTML;
}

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

// ---- Real Firestore writes ----
async function setStatus(ids, status) {
    try {
        await Promise.all(ids.map(id => updateDoc(doc(db, "comments", id), { status })));
        comments = comments.map(c => ids.includes(c.id) ? { ...c, status } : c);
        ids.forEach(id => selected.delete(id));
        updateCounts();
        renderSelectionBar();
        render();
    } catch (err) {
        console.error("Failed to update comment status:", err);
        alert("Couldn't update these comments — please try again.");
    }
}

async function deleteComments(ids) {
    if (!confirm(`Delete ${ids.length} comment${ids.length !== 1 ? 's' : ''}? This can't be undone.`)) return;

    try {
        await Promise.all(ids.map(id => deleteDoc(doc(db, "comments", id))));
        comments = comments.filter(c => !ids.includes(c.id));
        ids.forEach(id => selected.delete(id));
        updateCounts();
        renderSelectionBar();
        render();
    } catch (err) {
        console.error("Failed to delete comments:", err);
        alert("Couldn't delete these comments — please try again.");
    }
}

async function sendReply(commentId, body) {
    await addDoc(collection(db, "comments", commentId, "replies"), {
        author: 'Admin',
        body,
        createdAt: serverTimestamp()
    });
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
        <div class="comment-row ${c.status === 'pending' ? 'pending' : ''} ${c.status === 'spam' ? 'spam' : ''}" data-id="${escapeHtml(c.id)}">
            <div class="comment-select">
                <input type="checkbox" ${selected.has(c.id) ? 'checked' : ''} data-select="${escapeHtml(c.id)}">
            </div>
            <div class="avatar" style="background:${c.color}">${initials(c.author)}</div>
            <div class="comment-main">
                <div class="comment-head">
                    <span class="comment-author">${escapeHtml(c.author)}</span>
                    <span class="comment-email">${escapeHtml(c.email)}</span>
                    ${c.status === 'pending' ? '<span class="badge pending">Pending</span>' : ''}
                    ${c.status === 'spam' ? '<span class="badge spam">Spam</span>' : ''}
                    <span class="comment-time">${escapeHtml(c.time)}</span>
                </div>
                <div class="comment-context">On <a href="#">${escapeHtml(c.post)}</a></div>
                <div class="comment-body">${escapeHtml(c.body)}</div>
                <div class="comment-actions">
                    ${c.status !== 'approved' ? `<button class="btn btn-success-outline approve-btn"><i class="fa-solid fa-check"></i> Approve</button>` : ''}
                    <button class="btn btn-outline reply-btn"><i class="fa-solid fa-reply"></i> Reply</button>
                    ${c.status !== 'spam' ? `<button class="btn btn-outline spam-btn"><i class="fa-solid fa-ban"></i> Spam</button>` : `<button class="btn btn-success-outline unspam-btn"><i class="fa-solid fa-rotate-left"></i> Not spam</button>`}
                    <button class="btn btn-danger-outline delete-btn"><i class="fa-solid fa-trash"></i> Delete</button>
                </div>
                <div class="reply-box" id="reply-${escapeHtml(c.id)}">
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
        cb.addEventListener('change', (e) => toggleSelect(e.target.dataset.select));
    });
    commentsCard.querySelectorAll('.approve-btn').forEach(btn => {
        btn.addEventListener('click', (e) => setStatus([e.target.closest('.comment-row').dataset.id], 'approved'));
    });
    commentsCard.querySelectorAll('.spam-btn').forEach(btn => {
        btn.addEventListener('click', (e) => setStatus([e.target.closest('.comment-row').dataset.id], 'spam'));
    });
    commentsCard.querySelectorAll('.unspam-btn').forEach(btn => {
        btn.addEventListener('click', (e) => setStatus([e.target.closest('.comment-row').dataset.id], 'pending'));
    });
    commentsCard.querySelectorAll('.delete-btn').forEach(btn => {
        btn.addEventListener('click', (e) => deleteComments([e.target.closest('.comment-row').dataset.id]));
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
        btn.addEventListener('click', async (e) => {
            const box = e.target.closest('.reply-box');
            const textarea = box.querySelector('textarea');
            const commentId = e.target.closest('.comment-row').dataset.id;
            const replyText = textarea.value.trim();
            if (!replyText) return;

            btn.disabled = true;
            try {
                await sendReply(commentId, replyText);
                textarea.value = '';
                box.classList.remove('show');
                alert('Reply sent.');
            } catch (err) {
                console.error("Failed to send reply:", err);
                alert("Couldn't send this reply — please try again.");
            } finally {
                btn.disabled = false;
            }
        });
    });
}

// Filters & search — FIXED: was querySelectorAll('button'), but the
// HTML uses <span class="tag-chip">, not <button>, so the old selector
// matched nothing and clicking Pending/Approved/Spam did nothing.
document.getElementById('filterTabs').querySelectorAll('.tag-chip').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('#filterTabs .tag-chip').forEach(b => b.classList.remove('active'));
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