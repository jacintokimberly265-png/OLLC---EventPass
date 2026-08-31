import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  auth,
  db,
  onAuthStateChanged,
  signOut,
  getDoc,
  getDocs,
  getCountFromServer,
  collection,
  onSnapshot,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  where,
  orderBy,
  serverTimestamp,
} from "./firebase-config.js";

// Adjust if your login page has a different filename.
const LOGIN_PAGE = "login.html";

const postsCol = collection(db, "posts");
const commentsCol = collection(db, "comments");

// ---- State ----
let posts = [];
let commentCounts = {}; // postId -> number (fetched via count() aggregation)
let commentsByPostId = {}; // postId -> array of comments, populated on expand
let commentUnsubscribers = {}; // postId -> unsubscribe fn, active while expanded
let expandedPostIds = new Set();

let currentUid = null;
let currentRole = null; // 'admin' | 'staff'
let currentAuthorName = "Admin";

let activeFilter = "all";
let searchTerm = "";

const feedList = document.getElementById("feedList");
const searchInput = document.getElementById("searchInput");
const filterTabs = document.getElementById("filterTabs");

// ---- Small helpers (shared look with the old posts/comments panels) ----
const tagColors = ["#e30b5c", "#1fa971", "#d9a441", "#8b5fbf", "#0b1257"];
function colorFor(id) {
  let hash = 0;
  for (let i = 0; i < String(id).length; i++) hash = (hash * 31 + String(id).charCodeAt(i)) >>> 0;
  return tagColors[hash % tagColors.length];
}
function initials(text) {
  return (text || "").split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}
function formatDate(d) {
  if (!d) return "";
  return new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function statusClass(status) {
  if (status === "published") return "status-live";
  if (status === "scheduled") return "status-scheduled";
  return "status-draft";
}
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}
function formatTime(timestamp) {
  if (!timestamp?.toDate) return "";
  const date = timestamp.toDate();
  const diffMs = Date.now() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 60) return `${diffMins} min${diffMins !== 1 ? "s" : ""} ago`;
  const diffHrs = Math.floor(diffMins / 60);
  if (diffHrs < 24) return `${diffHrs} hour${diffHrs !== 1 ? "s" : ""} ago`;
  const diffDays = Math.floor(diffHrs / 24);
  return `${diffDays} day${diffDays !== 1 ? "s" : ""} ago`;
}
// A post can be edited/deleted by any admin, or by the staff member who
// authored it — mirrors firestore.rules' postsIsValidUpdate/delete logic.
function canManagePost(post) {
  return currentRole === "admin" || (currentRole === "staff" && post.authorUid === currentUid);
}

// ---- Styled confirm modal (replaces window.confirm() for delete
// actions, so they match the rest of the UI instead of the browser's
// native popup) ----
const confirmOverlay = document.getElementById("confirmOverlay");
const confirmTitle = document.getElementById("confirmTitle");
const confirmMessage = document.getElementById("confirmMessage");
const confirmOkBtn = document.getElementById("confirmOkBtn");
const confirmCancelBtn = document.getElementById("confirmCancelBtn");
const confirmCloseBtn = document.getElementById("confirmClose");

function confirmDialog(message, { title = "Are you sure?", confirmLabel = "Delete" } = {}) {
  return new Promise((resolve) => {
    confirmTitle.textContent = title;
    confirmMessage.textContent = message;
    confirmOkBtn.textContent = confirmLabel;
    confirmOverlay.classList.add("show");

    function cleanup(result) {
      confirmOverlay.classList.remove("show");
      confirmOkBtn.removeEventListener("click", onOk);
      confirmCancelBtn.removeEventListener("click", onCancel);
      confirmCloseBtn.removeEventListener("click", onCancel);
      confirmOverlay.removeEventListener("click", onOverlayClick);
      resolve(result);
    }
    function onOk() {
      cleanup(true);
    }
    function onCancel() {
      cleanup(false);
    }
    function onOverlayClick(e) {
      if (e.target === confirmOverlay) cleanup(false);
    }

    confirmOkBtn.addEventListener("click", onOk);
    confirmCancelBtn.addEventListener("click", onCancel);
    confirmCloseBtn.addEventListener("click", onCancel);
    confirmOverlay.addEventListener("click", onOverlayClick);
  });
}

// ---- Stats ----
function renderStats() {
  document.getElementById("statTotal").textContent = posts.length;
  document.getElementById("statPublished").textContent = posts.filter((p) => p.status === "published").length;
  document.getElementById("statScheduled").textContent = posts.filter((p) => p.status === "scheduled").length;
  document.getElementById("statDraft").textContent = posts.filter((p) => p.status === "draft").length;
}

// ---- Comment counts (live aggregation, not a denormalized field — see
// schema plan's counters note: simpler + no drift risk while this feature
// is new). Fetched once per post after the post list loads. ----
async function refreshCommentCounts() {
  await Promise.all(
    posts.map(async (p) => {
      try {
        const snap = await getCountFromServer(query(commentsCol, where("postId", "==", p.id)));
        commentCounts[p.id] = snap.data().count;
      } catch (err) {
        console.error(`Failed to count comments for post ${p.id}:`, err);
      }
    })
  );
}

// ---- Feed rendering ----
function filteredPosts() {
  let list = posts.filter((p) => activeFilter === "all" || p.status === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter(
      (p) => (p.content || "").toLowerCase().includes(q) || (p.authorName || "").toLowerCase().includes(q)
    );
  }
  return list;
}

function renderFeed() {
  const list = filteredPosts();

  if (list.length === 0) {
    feedList.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-inbox"></i>
        No posts match your search or filter.
      </div>`;
    return;
  }

  feedList.innerHTML = list.map((p) => postCardHTML(p)).join("");
  bindFeedInteractions();

  // Re-render any panels that were already expanded before this refresh
  // (e.g. a live post update came in) so they don't silently collapse.
  expandedPostIds.forEach((postId) => {
    const panel = document.getElementById(`comments-${postId}`);
    if (panel) renderCommentsPanel(postId);
  });
}

function postCardHTML(p) {
  const manageable = canManagePost(p);
  const count = commentCounts[p.id];
  const countLabel = count === undefined ? "Comments" : `Comments (${count})`;
  return `
    <div class="feed-post" data-id="${p.id}">
      <div class="feed-post__head">
        <div class="feed-post__author">
          <div class="post-thumb" style="background:${colorFor(p.id)}">${initials(p.authorName || "OL")}</div>
          <div>
            <div><strong>${escapeHtml(p.authorName || "")}</strong></div>
            <div class="feed-post__meta">${formatDate(p.date)}</div>
          </div>
        </div>
        <span class="status-pill ${statusClass(p.status)}">${p.status.charAt(0).toUpperCase() + p.status.slice(1)}</span>
      </div>
      <div class="feed-post__body">${escapeHtml(p.content)}</div>
      <div class="feed-post__footer">
        <button class="feed-comments-toggle" data-toggle="${p.id}">
          <i class="fa-regular fa-comment"></i> ${countLabel}
        </button>
        ${manageable ? `<button class="media-icon-btn edit-post-btn" title="Edit"><i class="fa-solid fa-pen"></i></button>` : ""}
        ${manageable ? `<button class="media-icon-btn danger delete-post-btn" title="Delete"><i class="fa-solid fa-trash"></i></button>` : ""}
      </div>
      <div class="feed-comments-panel" id="comments-${p.id}"></div>
    </div>
  `;
}

function bindFeedInteractions() {
  feedList.querySelectorAll(".feed-comments-toggle").forEach((btn) => {
    btn.addEventListener("click", () => toggleComments(btn.dataset.toggle));
  });
  feedList.querySelectorAll(".edit-post-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const id = e.target.closest(".feed-post").dataset.id;
      openEditModal(posts.find((p) => p.id === id));
    });
  });
  feedList.querySelectorAll(".delete-post-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      const id = e.target.closest(".feed-post").dataset.id;
      const confirmed = await confirmDialog(
        "Its comments will be orphaned but not auto-deleted — delete them separately if needed.",
        { title: "Delete this post?" }
      );
      if (!confirmed) return;
      try {
        await deleteDoc(doc(db, "posts", id));
      } catch (err) {
        console.error("Failed to delete post:", err);
        alert("Couldn't delete this post. Please try again.");
      }
    });
  });
}

// ---- Inline comments panel (expand/collapse per post) ----
function toggleComments(postId) {
  const panel = document.getElementById(`comments-${postId}`);
  if (!panel) return;

  if (expandedPostIds.has(postId)) {
    expandedPostIds.delete(postId);
    panel.classList.remove("show");
    if (commentUnsubscribers[postId]) {
      commentUnsubscribers[postId]();
      delete commentUnsubscribers[postId];
    }
    return;
  }

  expandedPostIds.add(postId);
  panel.classList.add("show");
  panel.innerHTML = `<div class="feed-comments-empty"><i class="fa-solid fa-spinner fa-spin"></i> Loading comments...</div>`;
  startCommentsListener(postId);
}

function startCommentsListener(postId) {
  const q = query(commentsCol, where("postId", "==", postId), orderBy("createdAt", "asc"));
  const unsub = onSnapshot(
    q,
    (snapshot) => {
      commentsByPostId[postId] = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      commentCounts[postId] = snapshot.size;
      renderCommentsPanel(postId);
      // Keep the "Comments (N)" toggle label in sync while the panel is open.
      const toggleBtn = feedList.querySelector(`.feed-comments-toggle[data-toggle="${postId}"]`);
      if (toggleBtn) toggleBtn.innerHTML = `<i class="fa-regular fa-comment"></i> Comments (${snapshot.size})`;
    },
    (err) => {
      console.error(`Failed to load comments for post ${postId}:`, err);
      const panel = document.getElementById(`comments-${postId}`);
      if (panel) panel.innerHTML = `<div class="feed-comments-empty"><i class="fa-solid fa-triangle-exclamation"></i> Couldn't load comments.</div>`;
    }
  );
  commentUnsubscribers[postId] = unsub;
}

function renderCommentsPanel(postId) {
  const panel = document.getElementById(`comments-${postId}`);
  if (!panel) return;
  const list = commentsByPostId[postId] || [];

  if (list.length === 0) {
    panel.innerHTML = `<div class="feed-comments-empty">No comments yet.</div>`;
    return;
  }

  panel.innerHTML = list
    .map(
      (c) => `
    <div class="comment-row ${c.status === "spam" ? "spam" : ""}" data-comment-id="${c.id}" data-post-id="${postId}">
      <div class="avatar" style="background:${colorFor(c.id)}">${initials(c.authorName)}</div>
      <div class="comment-main">
        <div class="comment-head">
          <span class="comment-author">${escapeHtml(c.authorName || "Anonymous")}</span>
          ${c.status === "spam" ? '<span class="badge spam">Spam</span>' : ""}
          <span class="comment-time">${formatTime(c.createdAt)}</span>
        </div>
        <div class="comment-body">${escapeHtml(c.body)}</div>
        <div class="comment-actions">
          <button class="btn btn-outline reply-btn"><i class="fa-solid fa-reply"></i> Reply</button>
          ${
            c.status !== "spam"
              ? `<button class="btn btn-outline spam-btn"><i class="fa-solid fa-ban"></i> Spam</button>`
              : `<button class="btn btn-success-outline unspam-btn"><i class="fa-solid fa-rotate-left"></i> Not spam</button>`
          }
          <button class="btn btn-danger-outline delete-comment-btn"><i class="fa-solid fa-trash"></i> Delete</button>
        </div>
        <div class="reply-box" id="reply-${c.id}">
          <textarea placeholder="Write a reply as OLLC EventPass..."></textarea>
          <div class="reply-actions">
            <button class="btn btn-outline cancel-reply-btn">Cancel</button>
            <button class="btn btn-primary send-reply-btn"><i class="fa-solid fa-paper-plane"></i> Send reply</button>
          </div>
        </div>
      </div>
    </div>
  `
    )
    .join("");

  bindCommentInteractions(panel);
}

function bindCommentInteractions(panel) {
  panel.querySelectorAll(".spam-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const row = e.target.closest(".comment-row");
      setCommentStatus(row.dataset.commentId, "spam");
    });
  });
  panel.querySelectorAll(".unspam-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const row = e.target.closest(".comment-row");
      setCommentStatus(row.dataset.commentId, "visible");
    });
  });
  panel.querySelectorAll(".delete-comment-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const row = e.target.closest(".comment-row");
      deleteComment(row.dataset.commentId);
    });
  });
  panel.querySelectorAll(".reply-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const row = e.target.closest(".comment-row");
      document.getElementById(`reply-${row.dataset.commentId}`).classList.toggle("show");
    });
  });
  panel.querySelectorAll(".cancel-reply-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const box = e.target.closest(".reply-box");
      box.classList.remove("show");
      box.querySelector("textarea").value = "";
    });
  });
  panel.querySelectorAll(".send-reply-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      const box = e.target.closest(".reply-box");
      const row = e.target.closest(".comment-row");
      const textarea = box.querySelector("textarea");
      const replyText = textarea.value.trim();
      if (!replyText) return;

      btn.disabled = true;
      try {
        await addDoc(collection(db, "comments", row.dataset.commentId, "replies"), {
          author: currentAuthorName,
          body: replyText,
          createdAt: serverTimestamp(),
        });
        textarea.value = "";
        box.classList.remove("show");
      } catch (err) {
        console.error("Failed to send reply:", err);
        alert("Couldn't send this reply — please try again.");
      } finally {
        btn.disabled = false;
      }
    });
  });
}

async function setCommentStatus(commentId, status) {
  try {
    await updateDoc(doc(db, "comments", commentId), { status });
    // No manual re-render needed — the per-post onSnapshot listener
    // above will pick up the change automatically.
  } catch (err) {
    console.error("Failed to update comment status:", err);
    alert("Couldn't update this comment — please try again.");
  }
}

async function deleteComment(commentId) {
  const confirmed = await confirmDialog("This can't be undone.", { title: "Delete this comment?" });
  if (!confirmed) return;
  try {
    await deleteDoc(doc(db, "comments", commentId));
  } catch (err) {
    console.error("Failed to delete comment:", err);
    alert("Couldn't delete this comment — please try again.");
  }
}

// ---- Filters & search ----
filterTabs.querySelectorAll(".tag-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    filterTabs.querySelectorAll(".tag-chip").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeFilter = btn.dataset.filter;
    renderFeed();
  });
});
searchInput.addEventListener("input", (e) => {
  searchTerm = e.target.value;
  renderFeed();
});

// ---- Composer (new post) ----
const composerContent = document.getElementById("composerContent");
const composerStatus = document.getElementById("composerStatus");
const composerDate = document.getElementById("composerDate");
const composerPostBtn = document.getElementById("composerPostBtn");

composerDate.value = new Date().toISOString().slice(0, 10);

composerPostBtn.addEventListener("click", async () => {
  const content = composerContent.value.trim();
  const date = composerDate.value;
  if (!content || !date) return;

  composerPostBtn.disabled = true;
  try {
    await addDoc(postsCol, {
      content,
      status: composerStatus.value,
      date,
      authorUid: currentUid,
      authorName: currentAuthorName,
      createdAt: serverTimestamp(),
    });
    composerContent.value = "";
    composerStatus.value = "published";
    composerDate.value = new Date().toISOString().slice(0, 10);
  } catch (err) {
    console.error("Failed to save post:", err);
    alert("Couldn't publish this post. Please try again.");
  } finally {
    composerPostBtn.disabled = false;
  }
});

// ---- Edit modal ----
const modalOverlay = document.getElementById("modalOverlay");
const editPostForm = document.getElementById("editPostForm");
let editingId = null;

function openEditModal(post) {
  if (!post || !canManagePost(post)) return;
  editingId = post.id;
  document.getElementById("editPostContent").value = post.content;
  document.getElementById("editPostStatus").value = post.status;
  document.getElementById("editPostDate").value = post.date;
  modalOverlay.classList.add("show");
}
function closeEditModal() {
  modalOverlay.classList.remove("show");
  editPostForm.reset();
  editingId = null;
}
document.getElementById("closeModal").addEventListener("click", closeEditModal);
document.getElementById("cancelModal").addEventListener("click", closeEditModal);
modalOverlay.addEventListener("click", (e) => {
  if (e.target === modalOverlay) closeEditModal();
});

editPostForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!editingId) return;
  const content = document.getElementById("editPostContent").value.trim();
  const date = document.getElementById("editPostDate").value;
  if (!content || !date) return;

  const submitBtn = editPostForm.querySelector('[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  try {
    // authorUid/authorName are immutable on update (enforced by rules
    // too) so they're deliberately left out of this payload.
    await updateDoc(doc(db, "posts", editingId), {
      content,
      status: document.getElementById("editPostStatus").value,
      date,
    });
    closeEditModal();
  } catch (err) {
    console.error("Failed to save post:", err);
    alert("Couldn't save this post. Please try again.");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

// ---- Real-time posts sync ----
function startPostsListener() {
  const postsQuery = query(postsCol, orderBy("date", "desc"));
  onSnapshot(
    postsQuery,
    async (snapshot) => {
      posts = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderStats();
      renderFeed();
      await refreshCommentCounts();
      renderFeed(); // re-render once counts are in, without blocking the first paint
    },
    (err) => {
      console.error("Failed to load posts:", err);
      feedList.innerHTML = `
        <div class="empty-state">
          <i class="fa-solid fa-triangle-exclamation"></i>
          Couldn't load the page timeline. Check your connection or Firebase config.
        </div>`;
    }
  );
}

// ---- Auth guard ----
// Both admin and staff can manage the official page (per People Admin's
// role model), unlike most other admin panels which are admin-only —
// that's why this does its own inline role check rather than the shared
// protectAdminPage() helper from admin-guard.js. If admin-guard.js grows
// an allowedRoles param later, this can switch over to it.
feedList.innerHTML = `<div class="empty-state"><i class="fa-solid fa-spinner fa-spin"></i> Checking access...</div>`;

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    sessionStorage.removeItem("adminDisplayName");
    window.location.href = LOGIN_PAGE;
    return;
  }

  try {
    const userSnap = await getDoc(doc(db, "users", user.uid));
    const role = userSnap.exists() ? userSnap.data().role : null;

    if (role !== "admin" && role !== "staff") {
      sessionStorage.removeItem("adminDisplayName");
      window.location.href = LOGIN_PAGE;
      return;
    }

    currentUid = user.uid;
    currentRole = role;
    currentAuthorName = user.email || user.displayName || "Admin";
    sessionStorage.setItem("adminDisplayName", currentAuthorName);

    const nameLabel = document.getElementById("adminNameLabel");
    if (nameLabel) nameLabel.textContent = currentAuthorName;

    initSeasonCapacityWidget();
    initTopbarNotifications();

    feedList.innerHTML = `<div class="empty-state"><i class="fa-solid fa-spinner fa-spin"></i> Loading page timeline...</div>`;
    startPostsListener();
  } catch (err) {
    console.error("Failed to verify access:", err);
    window.location.href = LOGIN_PAGE;
  }
});

const logoutBtn = document.getElementById("logoutBtn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    try {
      sessionStorage.removeItem("adminDisplayName");
      await signOut(auth);
      window.location.href = LOGIN_PAGE;
    } catch (err) {
      console.error("Failed to sign out:", err);
    }
  });
}