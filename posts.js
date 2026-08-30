import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  auth,
  db,
  onAuthStateChanged,
  signOut,
  getDoc,
  getDocs,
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

// ---- Live state (populated from Firestore, no more hardcoded array) ----
let posts = [];
let pagesList = [];

async function loadPageOptions() {
  const select = document.getElementById("postPage");
  if (!select) return;
  try {
    const snap = await getDocs(query(collection(db, "pages"), orderBy("title", "asc")));
    pagesList = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    select.innerHTML =
      '<option value="">— No page (standalone) —</option>' +
      pagesList.map((p) => `<option value="${p.id}">${p.title}</option>`).join("");
  } catch (err) {
    console.error("Failed to load pages for the post form:", err);
  }
}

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

// NOTE: the filter chips (All/Published/Scheduled/Draft) are
// <span class="tag-chip"> elements, not <button>s — querying "button"
// here matched nothing at all, so every chip was silently inert.
filterTabs.querySelectorAll(".tag-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    filterTabs.querySelectorAll(".tag-chip").forEach((b) => b.classList.remove("active"));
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

// ---- Post images (Media Library picker, up to 10) ----
const postImagesGrid = document.getElementById("postImagesGrid");
const postImagesCount = document.getElementById("postImagesCount");
const choosePostImageBtn = document.getElementById("choosePostImageBtn");
const MAX_POST_IMAGES = 10;
let selectedPostImages = []; // array of secureUrl strings

function renderPostImagesGrid() {
  postImagesCount.textContent = selectedPostImages.length;
  choosePostImageBtn.disabled = selectedPostImages.length >= MAX_POST_IMAGES;

  postImagesGrid.innerHTML = selectedPostImages
    .map(
      (url, i) => `
    <div style="position:relative; width:72px; height:72px;">
      <div style="width:100%; height:100%; border-radius:8px; background:url('${url}') center/cover no-repeat; border:1px solid var(--border);"></div>
      <button type="button" class="remove-post-image-btn" data-index="${i}"
        style="position:absolute; top:-6px; right:-6px; width:20px; height:20px; border-radius:50%; border:none; background:var(--danger); color:#fff; font-size:11px; line-height:20px; cursor:pointer;">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>`
    )
    .join("");

  postImagesGrid.querySelectorAll(".remove-post-image-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedPostImages.splice(Number(btn.dataset.index), 1);
      renderPostImagesGrid();
    });
  });
}

function setPostImages(urls) {
  selectedPostImages = Array.isArray(urls) ? urls.slice(0, MAX_POST_IMAGES) : [];
  renderPostImagesGrid();
}

function openModal(post) {
  editingId = post ? post.id : null;
  modalTitle.textContent = post ? "Edit post" : "New post";
  document.getElementById("postTitle").value = post ? post.title : "";
  document.getElementById("postPage").value = post && post.pageId ? post.pageId : "";
  document.getElementById("postCategory").value = post ? post.category : "Announcement";
  document.getElementById("postStatus").value = post ? post.status : "draft";
  document.getElementById("postDate").value = post ? post.date : new Date().toISOString().slice(0, 10);
  document.getElementById("postExcerpt").value = post ? post.excerpt : "";
  document.getElementById("postContent").value = post ? (post.content || "") : "";
  // "images" (array) is current; "image" (single, old) is read as a
  // one-item fallback so any post saved before this change still shows
  // its existing picture instead of appearing empty.
  setPostImages(post ? (post.images || (post.image ? [post.image] : [])) : []);
  modalOverlay.classList.add("show");
}
function closeModal() {
  modalOverlay.classList.remove("show");
  postForm.reset();
  setPostImages([]);
  editingId = null;
}

// ---- Media Library picker modal ----
// Reuses the same "media" Firestore collection the Media page manages —
// picking images here just points the post at those images' existing
// Cloudinary URLs, no new upload. Stays open across multiple picks so
// an admin can build up to 10 images in one visit; each click
// toggles that image in/out of the post's selection.
const mediaPickerOverlay = document.getElementById("mediaPickerOverlay");
const mediaPickerGrid = document.getElementById("mediaPickerGrid");
const closeMediaPickerBtn = document.getElementById("closeMediaPicker");
let mediaLibraryLoaded = false;

function syncMediaPickerSelectedStates() {
  mediaPickerGrid.querySelectorAll(".media-card").forEach((card) => {
    const isSelected = selectedPostImages.includes(card.dataset.url);
    card.classList.toggle("selected", isSelected);
    const checkEl = card.querySelector(".media-check");
    if (checkEl) checkEl.innerHTML = isSelected ? '<i class="fa-solid fa-check"></i>' : "";
  });
}

async function openMediaPicker() {
  mediaPickerOverlay.classList.add("show");

  if (!mediaLibraryLoaded) {
    try {
      const mediaRef = collection(db, "media");
      const q = query(mediaRef, where("type", "==", "image"), orderBy("date", "desc"));
      const snapshot = await getDocs(q);

      if (snapshot.empty) {
        mediaPickerGrid.innerHTML = `<p class="empty-row">No images in your Media Library yet — upload one on the Media page first.</p>`;
        return;
      }

      mediaPickerGrid.innerHTML = snapshot.docs
        .map((docSnap) => {
          const f = docSnap.data();
          return `
            <div class="media-card" data-url="${f.secureUrl}" style="cursor:pointer;">
              <div class="media-check"></div>
              <div class="media-thumb" style="background-image:url('${f.secureUrl}'); background-size:cover; background-position:center;"></div>
              <div class="media-info">
                <div class="media-name">${f.name || "Untitled"}</div>
              </div>
            </div>`;
        })
        .join("");

      mediaPickerGrid.querySelectorAll(".media-card").forEach((card) => {
        card.addEventListener("click", () => {
          const url = card.dataset.url;
          const idx = selectedPostImages.indexOf(url);
          if (idx > -1) {
            selectedPostImages.splice(idx, 1);
          } else {
            if (selectedPostImages.length >= MAX_POST_IMAGES) {
              alert(`You can attach up to ${MAX_POST_IMAGES} images per post.`);
              return;
            }
            selectedPostImages.push(url);
          }
          renderPostImagesGrid();
          syncMediaPickerSelectedStates();
        });
      });

      mediaLibraryLoaded = true;
    } catch (err) {
      console.error("Failed to load media library:", err);
      mediaPickerGrid.innerHTML = `<p class="empty-row">Couldn't load your Media Library. Please try again.</p>`;
      return;
    }
  }

  syncMediaPickerSelectedStates();
}

choosePostImageBtn.addEventListener("click", openMediaPicker);
closeMediaPickerBtn.addEventListener("click", () => mediaPickerOverlay.classList.remove("show"));
mediaPickerOverlay.addEventListener("click", (e) => {
  if (e.target === mediaPickerOverlay) mediaPickerOverlay.classList.remove("show");
});

document.getElementById("newPostBtn").addEventListener("click", () => openModal(null));
document.getElementById("closeModal").addEventListener("click", closeModal);
document.getElementById("cancelModal").addEventListener("click", closeModal);
modalOverlay.addEventListener("click", (e) => {
  if (e.target === modalOverlay) closeModal();
});

postForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = document.getElementById("postTitle").value.trim();
  const date = document.getElementById("postDate").value;
  if (!title || !date) return;

  const content = document.getElementById("postContent").value.trim();
  const pageId = document.getElementById("postPage").value || null;

  const data = {
    title,
    pageId,
    category: document.getElementById("postCategory").value,
    status: document.getElementById("postStatus").value,
    date,
    excerpt: document.getElementById("postExcerpt").value.trim(),
  };
  if (content) data.content = content;
  if (selectedPostImages.length) data.images = selectedPostImages;

  const submitBtn = postForm.querySelector('[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    if (editingId) {
      await updateDoc(doc(db, "posts", editingId), data);
    } else {
      await addDoc(postsCol, {
        author: "Admin",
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
// Started only after the auth guard below confirms an admin session, so we
// never fire a query the security rules would reject.
function startPostsListener() {
  const postsQuery = query(postsCol, orderBy("date", "desc"));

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
}

// ---- Auth guard ----
// Mirrors the eventStaff/comments rules: only a signed-in user whose
// users/{uid} doc has role == 'admin' can see or manage posts. Anyone
// else gets bounced to the login page before any Firestore call runs.
postsBody.innerHTML = `
  <tr class="empty-row">
    <td colspan="6"><i class="fa-solid fa-spinner fa-spin"></i> Checking admin access...</td>
  </tr>`;

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    sessionStorage.removeItem("adminDisplayName");
    window.location.href = LOGIN_PAGE;
    return;
  }

  try {
    const userSnap = await getDoc(doc(db, "users", user.uid));
    const role = userSnap.exists() ? userSnap.data().role : null;

    if (role !== "admin") {
      sessionStorage.removeItem("adminDisplayName");
      window.location.href = LOGIN_PAGE;
      return;
    }

    
   const displayName = user.email || user.displayName || "Admin";
    sessionStorage.setItem("adminDisplayName", displayName);

    const nameLabel = document.getElementById("adminNameLabel");
    if (nameLabel) nameLabel.textContent = displayName;

    initSeasonCapacityWidget();
    initTopbarNotifications();
    loadPageOptions();

    postsBody.innerHTML = `
      <tr class="empty-row">
        <td colspan="6"><i class="fa-solid fa-spinner fa-spin"></i> Loading posts...</td>
      </tr>`;
    startPostsListener();
  } catch (err) {
    console.error("Failed to verify admin access:", err);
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