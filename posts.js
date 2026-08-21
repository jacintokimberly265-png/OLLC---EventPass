// ============================================================
// posts.js — now backed by Firebase Firestore
// ============================================================
// 1. This file is loaded as a module from posts.html:
//      <script type="module" src="posts.js"></script>
// 2. Firebase is initialized once in firebase-config.js (the OLLC
//    EventPass project). This file only imports `db` and the
//    Firestore helpers from there — never from the SDK directly.
// 3. In Firestore, create a collection called "posts". Fields
//    used: title, excerpt, category, author, status, date
//    (date stored as "YYYY-MM-DD" string to match the original UI).
// ============================================================

import {
  auth,
  db,
  onAuthStateChanged,
  signOut,
  getDoc,
  collection,
  onSnapshot,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  orderBy,
  serverTimestamp,
} from "./firebase-config.js";

// Adjust if your login page has a different filename.
const LOGIN_PAGE = "login.html";

const postsCol = collection(db, "posts");

// ---- Live state (populated from Firestore, no more hardcoded array) ----
let posts = [];

const postsBody = document.getElementById("postsBody");
const searchInput = document.getElementById("searchInput");
const filterTabs = document.getElementById("filterTabs");
let activeFilter = "all";
let searchTerm = "";

const tagColors = ["#e30b5c", "#1fa971", "#d9a441", "#8b5fbf", "#0b1257"];
function colorFor(id) {
  // hash the (string) id into a stable color index
  let hash = 0;
  for (let i = 0; i < String(id).length; i++) hash = (hash * 31 + String(id).charCodeAt(i)) >>> 0;
  return tagColors[hash % tagColors.length];
}
function initials(title) {
  return title.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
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

function renderStats() {
  document.getElementById("statTotal").textContent = posts.length;
  document.getElementById("statPublished").textContent = posts.filter((p) => p.status === "published").length;
  document.getElementById("statScheduled").textContent = posts.filter((p) => p.status === "scheduled").length;
  document.getElementById("statDraft").textContent = posts.filter((p) => p.status === "draft").length;
}

function renderTable() {
  let list = posts.filter((p) => activeFilter === "all" || p.status === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter(
      (p) => p.title.toLowerCase().includes(q) || (p.author || "").toLowerCase().includes(q)
    );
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

  postsBody.innerHTML = list
    .map(
      (p) => `
    <tr data-id="${p.id}">
      <td>
        <div class="post-title-cell">
          <div class="post-thumb" style="background:${colorFor(p.id)}">${initials(p.title)}</div>
          <div>
            <div class="post-title">${p.title}</div>
            <div class="post-excerpt">${p.excerpt || ""}</div>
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
  `
    )
    .join("");

  postsBody.querySelectorAll(".delete-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      const id = e.target.closest("tr").dataset.id;
      try {
        await deleteDoc(doc(db, "posts", id));
        // no manual re-render needed — onSnapshot below will pick up the change
      } catch (err) {
        console.error("Failed to delete post:", err);
        alert("Couldn't delete this post. Please try again.");
      }
    });
  });
  postsBody.querySelectorAll(".edit-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const id = e.target.closest("tr").dataset.id;
      openModal(posts.find((p) => p.id === id));
    });
  });
}

filterTabs.querySelectorAll("button").forEach((btn) => {
  btn.addEventListener("click", () => {
    filterTabs.querySelectorAll("button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeFilter = btn.dataset.filter;
    renderTable();
  });
});

searchInput.addEventListener("input", (e) => {
  searchTerm = e.target.value;
  renderTable();
});

// ---- Modal ----
const modalOverlay = document.getElementById("modalOverlay");
const modalTitle = document.getElementById("modalTitle");
const postForm = document.getElementById("postForm");
let editingId = null;

function openModal(post) {
  editingId = post ? post.id : null;
  modalTitle.textContent = post ? "Edit post" : "New post";
  document.getElementById("postTitle").value = post ? post.title : "";
  document.getElementById("postCategory").value = post ? post.category : "Announcement";
  document.getElementById("postStatus").value = post ? post.status : "draft";
  document.getElementById("postExcerpt").value = post ? post.excerpt : "";
  modalOverlay.classList.add("show");
}
function closeModal() {
  modalOverlay.classList.remove("show");
  postForm.reset();
  editingId = null;
}

document.getElementById("newPostBtn").addEventListener("click", () => openModal(null));
document.getElementById("closeModal").addEventListener("click", closeModal);
document.getElementById("cancelModal").addEventListener("click", closeModal);
modalOverlay.addEventListener("click", (e) => {
  if (e.target === modalOverlay) closeModal();
});

postForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = document.getElementById("postTitle").value.trim();
  if (!title) return;

  const data = {
    title,
    category: document.getElementById("postCategory").value,
    status: document.getElementById("postStatus").value,
    excerpt: document.getElementById("postExcerpt").value.trim(),
  };

  const submitBtn = postForm.querySelector('[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    if (editingId) {
      await updateDoc(doc(db, "posts", editingId), data);
    } else {
      await addDoc(postsCol, {
        author: "Admin",
        date: new Date().toISOString().slice(0, 10),
        createdAt: serverTimestamp(),
        ...data,
      });
    }
    closeModal();
  } catch (err) {
    console.error("Failed to save post:", err);
    alert("Couldn't save this post. Please try again.");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

// ---- Real-time sync from Firestore ----
// Any add/edit/delete (from this tab or any other client) updates `posts`
// and re-renders automatically — no manual refetch needed.
const postsQuery = query(postsCol, orderBy("date", "desc"));

postsBody.innerHTML = `
  <tr class="empty-row">
    <td colspan="6"><i class="fa-solid fa-spinner fa-spin"></i> Loading posts...</td>
  </tr>`;

onSnapshot(
  postsQuery,
  (snapshot) => {
    posts = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
    renderStats();
    renderTable();
  },
  (err) => {
    console.error("Failed to load posts:", err);
    postsBody.innerHTML = `
      <tr class="empty-row">
        <td colspan="6"><i class="fa-solid fa-triangle-exclamation"></i> Couldn't load posts. Check your connection or Firebase config.</td>
      </tr>`;
  }
);