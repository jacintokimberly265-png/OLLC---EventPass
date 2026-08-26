import { initTopbarNotifications } from "./topbar-notifications.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import "./sidebar-scroll.js";
import {
  auth,
  db,
  onAuthStateChanged,
  signOut,
  getDoc,
  collection,
  onSnapshot,
  addDoc,
  deleteDoc,
  doc,
  query,
  orderBy,
  serverTimestamp,
} from "./firebase-config.js";

// Adjust if your login page has a different filename.
const LOGIN_PAGE = "login.html";

const mediaCol = collection(db, "media");

// ---- Live state (populated from Firestore) ----
let files = [];
let activeFilter = "all";
let searchTerm = "";
let currentView = "grid";
let selected = new Set();

const mediaGrid = document.getElementById("mediaGrid");
const mediaListBody = document.getElementById("mediaListBody");
const mediaListEl = document.getElementById("mediaList");
const selectionBar = document.getElementById("selectionBar");
const selectionCount = document.getElementById("selectionCount");

function filteredFiles() {
  let list = files.filter((f) => activeFilter === "all" || f.type === activeFilter);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    list = list.filter((f) => f.name.toLowerCase().includes(q));
  }
  return list;
}

function formatDate(d) {
  if (!d) return "";
  return new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatSize(bytes) {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function renderSelectionBar() {
  if (selected.size > 0) {
    selectionBar.classList.add("show");
    selectionCount.textContent = `${selected.size} selected`;
  } else {
    selectionBar.classList.remove("show");
  }
}

function toggleSelect(id) {
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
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
  mediaGrid.innerHTML = list
    .map(
      (f) => `
    <div class="media-card ${selected.has(f.id) ? "selected" : ""}" data-id="${f.id}">
      <div class="media-check" data-select="${f.id}">${selected.has(f.id) ? '<i class="fa-solid fa-check"></i>' : ""}</div>
      <div class="media-thumb" style="${f.type === "image" && f.secureUrl ? `background-image:url('${f.secureUrl}');background-size:cover;background-position:center;` : `background:${f.color}`}">${f.type === "image" && f.secureUrl ? "" : `<i class="fa-solid ${f.icon}"></i>`}</div>
      <div class="media-info">
        <div class="media-name">${f.name}</div>
        <div class="media-meta">${formatSize(f.size)} &middot; ${formatDate(f.date)}</div>
      </div>
    </div>
  `
    )
    .join("");

  // List view
  mediaListBody.innerHTML = list
    .map(
      (f) => `
    <tr data-id="${f.id}">
      <td><input type="checkbox" ${selected.has(f.id) ? "checked" : ""} data-select="${f.id}"></td>
      <td>
        <div class="list-name-cell">
          <div class="list-thumb" style="${f.type === "image" && f.secureUrl ? `background-image:url('${f.secureUrl}');background-size:cover;background-position:center;` : `background:${f.color}`}">${f.type === "image" && f.secureUrl ? "" : `<i class="fa-solid ${f.icon}"></i>`}</div>
          <span style="font-weight:600;">${f.name}</span>
        </div>
      </td>
      <td style="text-transform:capitalize;">${f.type}</td>
      <td>${formatSize(f.size)}</td>
      <td>${formatDate(f.date)}</td>
      <td>
        <button class="media-icon-btn danger" data-delete="${f.id}" title="Delete"><i class="fa-solid fa-trash"></i></button>
      </td>
    </tr>
  `
    )
    .join("");

  // Bind interactions
  mediaGrid.querySelectorAll(".media-check").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSelect(el.dataset.select);
    });
  });
  mediaGrid.querySelectorAll(".media-card").forEach((card) => {
    card.addEventListener("click", () => openDetail(card.dataset.id));
  });
  mediaListBody.querySelectorAll("[data-select]").forEach((cb) => {
    cb.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSelect(cb.dataset.select);
    });
  });
  mediaListBody.querySelectorAll("[data-delete]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteFiles([btn.dataset.delete]);
    });
  });
  mediaListBody.querySelectorAll("tr").forEach((row) => {
    row.addEventListener("click", () => openDetail(row.dataset.id));
  });
}

async function deleteFromCloudinary(publicId, resourceType) {
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch("/api/cloudinary", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ action: "delete", publicId, resourceType }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Delete failed with status ${res.status}`);
  }
}

async function deleteFiles(ids) {
  const targets = files.filter((f) => ids.includes(f.id));

  const results = await Promise.allSettled(
    targets.map(async (f) => {
      if (f.publicId) {
        await deleteFromCloudinary(f.publicId, f.resourceType || "image");
      }
      await deleteDoc(doc(db, "media", f.id));
    })
  );

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length) {
    console.error("Failed to delete some files:", failed);
    alert(`Couldn't delete ${failed.length} of ${targets.length} file(s). Please try again.`);
  }

  ids.forEach((id) => selected.delete(id));
  renderSelectionBar();
  // No manual re-render of `files` needed — onSnapshot below picks up deletions.
}

// Filters & search
// NOTE: the filter chips (All/Images/Documents/Videos) are <span
// class="tag-chip"> elements, not <button>s — the actual <button>s
// inside #filterTabs belong to the nested .view-toggle (grid/list).
// Querying "button" here would miss the chips entirely and instead
// wire this click behavior onto the view-toggle buttons by mistake
// (which don't have data-filter, silently breaking filtering).
document
  .getElementById("filterTabs")
  .querySelectorAll(".tag-chip")
  .forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#filterTabs .tag-chip").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeFilter = btn.dataset.filter;
      render();
    });
  });
document.getElementById("searchInput").addEventListener("input", (e) => {
  searchTerm = e.target.value;
  render();
});

// View toggle
document
  .getElementById("viewToggle")
  .querySelectorAll("button")
  .forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#viewToggle button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentView = btn.dataset.view;
      mediaGrid.classList.toggle("hide", currentView !== "grid");
      mediaListEl.classList.toggle("show", currentView === "list");
    });
  });

// Selection bar actions
document.getElementById("clearSelection").addEventListener("click", () => {
  selected.clear();
  renderSelectionBar();
  render();
});
document.getElementById("deleteSelected").addEventListener("click", () => {
  if (!selected.size) return;
  if (!confirm(`Delete ${selected.size} file(s)? This can't be undone.`)) return;
  deleteFiles(Array.from(selected));
});

// Upload (dropzone + button)
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");

async function uploadToCloudinary(file) {
  const idToken = await auth.currentUser.getIdToken();

  // 1. Get a one-time signature from our own server.
  const signRes = await fetch("/api/cloudinary", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ action: "sign" }),
  });
  if (!signRes.ok) {
    const body = await signRes.json().catch(() => ({}));
    throw new Error(body.error || `Failed to get upload signature (${signRes.status})`);
  }
  const { signature, timestamp, folder, apiKey, cloudName } = await signRes.json();

  // 2. Upload straight to Cloudinary with that signature attached.
  //    Every field sent here must match what the server signed.
  const formData = new FormData();
  formData.append("file", file);
  formData.append("api_key", apiKey);
  formData.append("timestamp", timestamp);
  formData.append("signature", signature);
  formData.append("folder", folder);

  const uploadRes = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/auto/upload`, {
    method: "POST",
    body: formData,
  });
  if (!uploadRes.ok) {
    const body = await uploadRes.json().catch(() => ({}));
    throw new Error(body.error?.message || `Upload failed with status ${uploadRes.status}`);
  }
  return uploadRes.json(); // { public_id, secure_url, resource_type, bytes, format, ... }
}

async function handleNewFiles(fileList) {
  const uploadBtn = document.getElementById("uploadBtn");
  if (uploadBtn) uploadBtn.disabled = true;
  dropzone.classList.add("uploading");

  const uploads = Array.from(fileList).map(async (file) => {
    const isImage = file.type.startsWith("image/");
    const isVideo = file.type.startsWith("video/");
    const type = isImage ? "image" : isVideo ? "video" : "document";
    const icon = isImage ? "fa-image" : isVideo ? "fa-film" : "fa-file";
    const color = isImage ? "#e30b5c" : isVideo ? "#0b1257" : "#8b5fbf";

    try {
      const cloudinaryResult = await uploadToCloudinary(file);

      await addDoc(mediaCol, {
        name: file.name,
        type,
        size: cloudinaryResult.bytes,
        date: new Date().toISOString().slice(0, 10),
        color,
        icon,
        publicId: cloudinaryResult.public_id,
        secureUrl: cloudinaryResult.secure_url,
        resourceType: cloudinaryResult.resource_type,
        format: cloudinaryResult.format || "",
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      console.error(`Failed to upload ${file.name}:`, err);
      alert(`Couldn't upload "${file.name}". Please try again.`);
    }
  });

  await Promise.all(uploads);

  dropzone.classList.remove("uploading");
  if (uploadBtn) uploadBtn.disabled = false;
  // No manual re-render needed — onSnapshot below picks up the new docs.
}

document.getElementById("uploadBtn").addEventListener("click", () => fileInput.click());
dropzone.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", (e) => handleNewFiles(e.target.files));

["dragover", "dragenter"].forEach((evt) => {
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
});
["dragleave", "drop"].forEach((evt) => {
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
  });
});
dropzone.addEventListener("drop", (e) => {
  if (e.dataTransfer.files.length) handleNewFiles(e.dataTransfer.files);
});

// Detail modal
const modalOverlay = document.getElementById("modalOverlay");
let detailFileId = null;

function openDetail(id) {
  const f = files.find((x) => x.id === id);
  if (!f) return;
  detailFileId = id;
  document.getElementById("modalFileName").textContent = f.name;
  const modalPreview = document.getElementById("modalPreview");
  if (f.type === "image" && f.secureUrl) {
    modalPreview.style.background = `url('${f.secureUrl}') center/cover no-repeat`;
    modalPreview.innerHTML = "";
  } else {
    modalPreview.style.background = f.color;
    modalPreview.innerHTML = `<i class="fa-solid ${f.icon}"></i>`;
  }
  document.getElementById("modalBody").innerHTML = `
    <div class="row"><span>Type</span><span style="text-transform:capitalize;">${f.type}</span></div>
    <div class="row"><span>Size</span><span>${formatSize(f.size)}</span></div>
    <div class="row"><span>Uploaded</span><span>${formatDate(f.date)}</span></div>
  `;
  modalOverlay.classList.add("show");
}
function closeModal() {
  modalOverlay.classList.remove("show");
  detailFileId = null;
}
document.getElementById("closeModal").addEventListener("click", closeModal);
document.getElementById("modalClose2").addEventListener("click", closeModal);
modalOverlay.addEventListener("click", (e) => {
  if (e.target === modalOverlay) closeModal();
});
document.getElementById("modalDelete").addEventListener("click", () => {
  if (detailFileId) deleteFiles([detailFileId]);
  closeModal();
});

// ---- Real-time sync from Firestore ----
// Started only after the auth guard below confirms an admin session.
function startMediaListener() {
  const mediaQuery = query(mediaCol, orderBy("date", "desc"));

  onSnapshot(
    mediaQuery,
    (snapshot) => {
      files = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
      render();
    },
    (err) => {
      console.error("Failed to load media:", err);
      mediaGrid.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;">
          <i class="fa-solid fa-triangle-exclamation"></i>
          Couldn't load media. Check your connection or Firebase config.
        </div>`;
    }
  );
}

// ---- Auth guard ----
// Only a signed-in user whose users/{uid} doc has role == 'admin' can
// manage media here. Anyone else gets bounced to the login page.
mediaGrid.innerHTML = `
  <div class="empty-state" style="grid-column:1/-1;">
    <i class="fa-solid fa-spinner fa-spin"></i>
    Checking admin access...
  </div>`;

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

    initSeasonCapacityWidget();
    initTopbarNotifications();

    mediaGrid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1;">
        <i class="fa-solid fa-spinner fa-spin"></i>
        Loading media...
      </div>`;
    startMediaListener();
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