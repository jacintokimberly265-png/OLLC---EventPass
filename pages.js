// ============================================================
// pages.js — now backed by Firebase Firestore
// ============================================================
// 1. Load this as a module from pages.html:
//      <script type="module" src="pages.js"></script>
// 2. Firebase is initialized once in firebase-config.js. This file
//    only imports from there — never from the SDK directly.
// 3. Firestore collection: "pages". Fields used: title, slug,
//    template, status, date, parentId (page id or null), isHome,
//    icon, color, createdAt.
// ============================================================
import "./sidebar-scroll.js";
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
  writeBatch,
} from "./firebase-config.js";

// Adjust if your login page has a different filename.
const LOGIN_PAGE = "login.html";

const pagesCol = collection(db, "pages");

// ---- Live state (populated from Firestore) ----
let pages = [];

const pagesBody = document.getElementById("pagesBody");
const searchInput = document.getElementById("searchInput");
const filterTabs = document.getElementById("filterTabs");
const pageParentSelect = document.getElementById("pageParent");
let activeFilter = "all";
let searchTerm = "";

function formatDate(d) {
  if (!d) return "";
  return new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function slugify(str) {
  return str.toLowerCase().trim().replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-");
}

function refreshParentOptions(excludeId) {
  pageParentSelect.innerHTML =
    '<option value="">None (top level)</option>' +
    pages.filter((p) => p.id !== excludeId).map((p) => `<option value="${p.id}">${p.title}</option>`).join("");
}

function renderTable() {
  let list = pages.filter((p) => activeFilter === "all" || p.status === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter((p) => p.title.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q));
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

  pagesBody.innerHTML = list
    .map(
      (p) => `
    <tr data-id="${p.id}">
      <td>
        <div class="page-title-cell">
          <div class="page-icon" style="background:${p.color}"><i class="fa-solid ${p.icon}"></i></div>
          <span class="page-title">${p.parentId ? '<span class="child-indent">&#8627;</span>' : ""}${p.title}</span>
          ${p.isHome ? '<span class="home-badge"><i class="fa-solid fa-star"></i> Home</span>' : ""}
        </div>
      </td>
      <td><span class="slug">/${p.slug}</span></td>
      <td>${p.template}</td>
      <td><span class="status-pill status-${p.status === "published" ? "live" : "draft"}">${p.status.charAt(0).toUpperCase() + p.status.slice(1)}</span></td>
      <td>${formatDate(p.date)}</td>
      <td>
        <div class="row-actions">
          <button class="media-icon-btn view-btn" title="View page"><i class="fa-solid fa-eye"></i></button>
          <button class="media-icon-btn edit-btn" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="media-icon-btn danger delete-btn" title="Delete" ${p.isHome ? "disabled" : ""}><i class="fa-solid fa-trash"></i></button>
        </div>
      </td>
    </tr>
  `
    )
    .join("");

  pagesBody.querySelectorAll(".delete-btn:not(:disabled)").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      const id = e.target.closest("tr").dataset.id;
      if (!confirm("Delete this page? Any child pages under it will be deleted too.")) return;
      try {
        // Cascade delete: this page + any direct children, done atomically.
        const childSnap = await getDocsForParent(id);
        const batch = writeBatch(db);
        batch.delete(doc(db, "pages", id));
        childSnap.forEach((childDoc) => batch.delete(childDoc.ref));
        await batch.commit();
      } catch (err) {
        console.error("Failed to delete page:", err);
        alert("Couldn't delete this page. Please try again.");
      }
    });
  });
  pagesBody.querySelectorAll(".edit-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const id = e.target.closest("tr").dataset.id;
      openModal(pages.find((p) => p.id === id));
    });
  });
  pagesBody.querySelectorAll(".view-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const id = e.target.closest("tr").dataset.id;
      const p = pages.find((x) => x.id === id);
      window.open("/" + p.slug, "_blank");
    });
  });
}

async function getDocsForParent(parentId) {
  const childQuery = query(pagesCol, where("parentId", "==", parentId));
  const snap = await getDocs(childQuery);
  return snap.docs;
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
const pageForm = document.getElementById("pageForm");
const pageTitleInput = document.getElementById("pageTitleInput");
const pageSlugInput = document.getElementById("pageSlugInput");
let editingId = null;
let slugManuallyEdited = false;

function openModal(page) {
  editingId = page ? page.id : null;
  slugManuallyEdited = false;
  modalTitle.textContent = page ? "Edit page" : "New page";
  refreshParentOptions(editingId);

  pageTitleInput.value = page ? page.title : "";
  pageSlugInput.value = page ? page.slug : "";
  document.getElementById("pageTemplate").value = page ? page.template : "Default";
  document.getElementById("pageParent").value = page && page.parentId ? page.parentId : "";
  document.getElementById("pageStatus").value = page ? page.status : "draft";
  modalOverlay.classList.add("show");
}
function closeModal() {
  modalOverlay.classList.remove("show");
  pageForm.reset();
  editingId = null;
}

pageSlugInput.addEventListener("input", () => {
  slugManuallyEdited = true;
});
pageTitleInput.addEventListener("input", () => {
  if (!slugManuallyEdited) pageSlugInput.value = slugify(pageTitleInput.value);
});
document.getElementById("newPageBtn").addEventListener("click", () => openModal(null));
document.getElementById("closeModal").addEventListener("click", closeModal);
document.getElementById("cancelModal").addEventListener("click", closeModal);
modalOverlay.addEventListener("click", (e) => {
  if (e.target === modalOverlay) closeModal();
});

pageForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = pageTitleInput.value.trim();
  if (!title) return;

  const parentVal = document.getElementById("pageParent").value;
  const data = {
    title,
    slug: pageSlugInput.value.trim() || slugify(title),
    template: document.getElementById("pageTemplate").value,
    status: document.getElementById("pageStatus").value,
    parentId: parentVal || null,
  };

  const submitBtn = pageForm.querySelector('[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    if (editingId) {
      await updateDoc(doc(db, "pages", editingId), data);
    } else {
      await addDoc(pagesCol, {
        date: new Date().toISOString().slice(0, 10),
        icon: "fa-file",
        color: "#6b7a8d",
        isHome: false,
        createdAt: serverTimestamp(),
        ...data,
      });
    }
    closeModal();
  } catch (err) {
    console.error("Failed to save page:", err);
    alert("Couldn't save this page. Please try again.");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

// ---- Real-time sync from Firestore ----
// Started only after the auth guard below confirms an admin session.
function startPagesListener() {
  const pagesQuery = query(pagesCol, orderBy("date", "desc"));

  onSnapshot(
    pagesQuery,
    (snapshot) => {
      pages = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
      renderTable();
    },
    (err) => {
      console.error("Failed to load pages:", err);
      pagesBody.innerHTML = `
        <tr class="empty-row">
          <td colspan="6"><i class="fa-solid fa-triangle-exclamation"></i> Couldn't load pages. Check your connection or Firebase config.</td>
        </tr>`;
    }
  );
}

// ---- Auth guard ----
// Only a signed-in user whose users/{uid} doc has role == 'admin' can
// see or manage pages here. Anyone else gets bounced to the login page.
pagesBody.innerHTML = `
  <tr class="empty-row">
    <td colspan="6"><i class="fa-solid fa-spinner fa-spin"></i> Checking admin access...</td>
  </tr>`;

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = LOGIN_PAGE;
    return;
  }

  try {
    const userSnap = await getDoc(doc(db, "users", user.uid));
    const role = userSnap.exists() ? userSnap.data().role : null;

    if (role !== "admin") {
      window.location.href = LOGIN_PAGE;
      return;
    }

    const nameLabel = document.getElementById("adminNameLabel");
    if (nameLabel) nameLabel.textContent = user.displayName || user.email || "Admin";

    pagesBody.innerHTML = `
      <tr class="empty-row">
        <td colspan="6"><i class="fa-solid fa-spinner fa-spin"></i> Loading pages...</td>
      </tr>`;
    startPagesListener();
  } catch (err) {
    console.error("Failed to verify admin access:", err);
    window.location.href = LOGIN_PAGE;
  }
});

const logoutBtn = document.getElementById("logoutBtn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    try {
      await signOut(auth);
      window.location.href = LOGIN_PAGE;
    } catch (err) {
      console.error("Failed to sign out:", err);
    }
  });
}