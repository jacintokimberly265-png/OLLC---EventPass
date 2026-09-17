import "./sidebar-scroll.js";
import { protectAdminPage } from "./admin-guard.js";
import { initSeasonCapacityWidget } from "./sidebar-season-capacity.js";
import { initTopbarNotifications } from "./topbar-notifications.js";
import {
  db,
  auth,
  getSecondaryAuth,
  createUserWithEmailAndPassword,
  signOut as signOutSecondary,
  collection,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
} from "./firebase-config.js";

// ---------------------------------------------------------------------------
// ACCOUNT CREATION
// ---------------------------------------------------------------------------
async function createLoginAccount(email, password) {
  const secondaryAuth = getSecondaryAuth();
  const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
  const uid = cred.user.uid;
  await signOutSecondary(secondaryAuth);
  return uid;
}

// ---------------------------------------------------------------------------
// ACTIVITY LOG
// ---------------------------------------------------------------------------
async function logActivity(action, target, details = "") {
  try {
    await addDoc(collection(db, "activityLogs"), {
      action,
      targetId: target.id || null,
      targetName: target.name || "",
      targetRole: target.role || "",
      performedByUid: auth.currentUser?.uid || null,
      performedByEmail: auth.currentUser?.email || "Unknown",
      details,
      timestamp: serverTimestamp(),
    });
  } catch (err) {
    console.error("Failed to write activity log:", err);
  }
}

// ---------------------------------------------------------------------------
// ENABLE / DISABLE THE PERSON'S FIREBASE AUTH ACCOUNT
// ---------------------------------------------------------------------------
async function setAuthAccountDisabled(targetUid, disabled) {
  const idToken = await auth.currentUser.getIdToken();

  const res = await fetch("/api/set-user-disabled", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ targetUid, disabled }),
  });

  // Read the body as text first — if the API route is missing/misconfigured,
  // the host (e.g. Vercel) returns a plain-text/HTML "page not found" body
  // instead of JSON, and calling res.json() directly throws a confusing
  // "Unexpected token ... is not valid JSON" error. Parsing manually lets
  // us surface what actually went wrong.
  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    if (res.status === 404) {
      throw new Error(
        "Login access couldn't be updated: the /api/set-user-disabled endpoint was not found (404). " +
          "This API route may be missing from the deployment — check that api/set-user-disabled exists on the server."
      );
    }
    throw new Error(
      `Login access couldn't be updated: the server returned an unexpected response (status ${res.status}). ` +
        `${raw ? raw.slice(0, 120) : ""}`
    );
  }

  if (!res.ok) {
    throw new Error(data.error || `Failed to update login access (status ${res.status}).`);
  }
  return data;
}

// ---------------------------------------------------------------------------
// STATE
// ---------------------------------------------------------------------------
let allPeople = [];
let allEvents = [];
let usersByUid = {};
let currentRoleFilter = "all";
let currentSearch = "";
let viewMode = "active";

// ---------------------------------------------------------------------------
// DOM REFS
// ---------------------------------------------------------------------------
const tableBody = document.getElementById("peopleTableBody");
const searchInput = document.getElementById("searchInput");
const tagChips = document.querySelectorAll(".tag-chip");

const modalOverlay = document.getElementById("personModalOverlay");
const modalTitle = document.getElementById("modalTitle");
const personForm = document.getElementById("personForm");
const personDocIdInput = document.getElementById("personDocId");
const fullNameInput = document.getElementById("fullName");
const emailInput = document.getElementById("email");
const roleSelect = document.getElementById("roleSelect");
const eventSelect = document.getElementById("eventSelect");
const assignedEventField = document.getElementById("assignedEventField");
const createLoginCheck = document.getElementById("createLoginCheck");
const loginPasswordField = document.getElementById("loginPasswordField");
const tempPasswordInput = document.getElementById("tempPassword");

const addPersonBtn = document.getElementById("addPersonBtn");
const closeModalBtn = document.getElementById("closeModalBtn");
const cancelModalBtn = document.getElementById("cancelModalBtn");

const toggleArchivedBtn = document.getElementById("toggleArchivedBtn");
const toggleArchivedIcon = document.getElementById("toggleArchivedIcon");
const toggleArchivedLabel = document.getElementById("toggleArchivedLabel");
const archivedCountWrap = document.getElementById("archivedCountWrap");
const archivedBanner = document.getElementById("archivedBanner");
const archivedCountEl = document.getElementById("archivedCount");

const statTotal = document.getElementById("statTotal");
const statAdmins = document.getElementById("statAdmins");
const statStaff = document.getElementById("statStaff");
const statLogins = document.getElementById("statLogins");

// ---------------------------------------------------------------------------
// CUSTOM CONFIRM MODAL
// Replaces the native browser confirm() popup (which renders as a generic,
// scary-looking "[site] says" dialog) with a styled modal that matches the
// rest of the app. Reuses the .pa-modal-overlay / .pa-modal classes already
// defined in people-admin.html. Returns a Promise<boolean> just like
// confirm() did, so call sites just need `await showConfirm(...)` instead
// of `confirm(...)`.
// ---------------------------------------------------------------------------
function showConfirm(message, { title = "Please confirm", okText = "OK", danger = false } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "pa-modal-overlay open";
    overlay.innerHTML = `
      <div class="pa-modal" style="max-width:420px;">
        <div class="pa-modal__head">
          <h2>${title}</h2>
          <button type="button" class="pa-modal__close" data-role="close"><i class="fa-solid fa-xmark"></i></button>
        </div>
        <p style="margin:0 0 4px; font-size:14px; color:#333; line-height:1.5;">${message}</p>
        <div class="pa-modal__actions">
          <button type="button" class="btn btn-outline" data-role="cancel">Cancel</button>
          <button type="button" class="primary-btn" data-role="ok" style="${danger ? "background:#b3261e; border-color:#b3261e;" : ""}">${okText}</button>
        </div>
      </div>`;

    function cleanup(result) {
      overlay.remove();
      document.removeEventListener("keydown", onKeydown);
      resolve(result);
    }

    function onKeydown(e) {
      if (e.key === "Escape") cleanup(false);
      if (e.key === "Enter") cleanup(true);
    }

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) cleanup(false);
    });
    overlay.querySelector('[data-role="close"]').addEventListener("click", () => cleanup(false));
    overlay.querySelector('[data-role="cancel"]').addEventListener("click", () => cleanup(false));
    overlay.querySelector('[data-role="ok"]').addEventListener("click", () => cleanup(true));

    document.addEventListener("keydown", onKeydown);
    document.body.appendChild(overlay);
  });
}

// ---------------------------------------------------------------------------
// ROLE-BASED "ASSIGNED EVENT" VISIBILITY
// Admins aren't tied to a single event — only staff (who scan tickets at
// a specific event's check-in) need one. Hides the field entirely for
// Admin, and drops the browser's native "required" validation with it.
// ---------------------------------------------------------------------------
function updateAssignedEventVisibility() {
  const isStaff = roleSelect.value === "staff";
  assignedEventField.style.display = isStaff ? "block" : "none";
  eventSelect.required = isStaff;
  if (!isStaff) {
    eventSelect.value = "";
  }
}

roleSelect.addEventListener("change", updateAssignedEventVisibility);

// ---------------------------------------------------------------------------
// LOAD EVENTS
// ---------------------------------------------------------------------------
async function loadEvents() {
  const snap = await getDocs(collection(db, "events"));
  allEvents = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  eventSelect.innerHTML = '<option value="">Select event</option>';
  allEvents.forEach((ev) => {
    const opt = document.createElement("option");
    opt.value = ev.id;
    opt.textContent = ev.name || "(untitled event)";
    eventSelect.appendChild(opt);
  });
}

// ---------------------------------------------------------------------------
// LOAD USERS MAP
// ---------------------------------------------------------------------------
async function loadUsersMap() {
  const snap = await getDocs(collection(db, "users"));
  usersByUid = {};
  snap.docs.forEach((d) => {
    usersByUid[d.id] = { docId: d.id, ...d.data() };
  });
}

// ---------------------------------------------------------------------------
// LOAD ACTIVITY LOG
// ---------------------------------------------------------------------------
async function loadActivityLog() {
  const logBody = document.getElementById("activityLogBody");
  if (!logBody) return;

  const q = query(collection(db, "activityLogs"), orderBy("timestamp", "desc"), limit(20));
  const snap = await getDocs(q);

  if (snap.empty) {
    logBody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:20px; color:#888;">No activity yet.</td></tr>`;
    return;
  }

  const actionLabels = {
    added: "Added",
    edited: "Edited",
    archived: "Archived",
    restored: "Restored",
    deleted: "Deleted permanently",
  };

  logBody.innerHTML = snap.docs
    .map((d) => {
      const log = d.data();
      return `
        <tr>
          <td>${actionLabels[log.action] || log.action}</td>
          <td>${log.targetName || "—"}${log.targetRole ? ` <span class="role-badge role-${log.targetRole}">${log.targetRole === "admin" ? "Admin" : "Staff"}</span>` : ""}</td>
          <td>${log.performedByEmail || "Unknown"}</td>
          <td>${formatDate(log.timestamp)}</td>
        </tr>`;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// LOAD PEOPLE
// ---------------------------------------------------------------------------
async function loadPeople() {
  const q = query(collection(db, "eventStaff"), orderBy("createdAt", "desc"));
  const snap = await getDocs(q);
  allPeople = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  renderTable();
  renderStats();
}

// ---------------------------------------------------------------------------
// RENDER
// ---------------------------------------------------------------------------
function isArchived(p) {
  return p.status === "archived";
}

function renderStats() {
  const active = allPeople.filter((p) => !isArchived(p));
  const archived = allPeople.filter((p) => isArchived(p));

  statTotal.textContent = active.length;
  statAdmins.textContent = active.filter((p) => p.role === "admin").length;
  statStaff.textContent = active.filter((p) => p.role === "staff").length;
  statLogins.textContent = active.filter((p) => p.hasLogin).length;
  archivedCountEl.textContent = archived.length;
}

function getFilteredPeople() {
  return allPeople.filter((p) => {
    const matchesView = viewMode === "archived" ? isArchived(p) : !isArchived(p);
    const matchesRole = currentRoleFilter === "all" || p.role === currentRoleFilter;
    const searchTarget = `${p.name || ""} ${p.email || ""}`.toLowerCase();
    const matchesSearch = searchTarget.includes(currentSearch.toLowerCase());
    return matchesView && matchesRole && matchesSearch;
  });
}

function formatDate(timestamp) {
  if (!timestamp || !timestamp.toDate) return "—";
  return timestamp.toDate().toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function renderTable() {
  const people = getFilteredPeople();

  if (people.length === 0) {
    tableBody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding:24px; color:#888;">
          No people found.
        </td>
      </tr>`;
    return;
  }

  tableBody.innerHTML = people
    .map((p) => {
      const initials = (p.name || "?")
        .split(" ")
        .map((w) => w[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();

      const userRecord = p.uid ? usersByUid[p.uid] : null;
      const lastLoginDisplay = p.hasLogin ? formatDate(userRecord?.lastLogin) : "—";

      return `
        <tr data-id="${p.id}">
          <td>
            <div class="event-cell">
              <div class="event-thumb" style="display:flex; align-items:center; justify-content:center; background:#eee; font-weight:600; color:#555;">${initials}</div>
              <div>
                <div class="title">${p.name || "—"}</div>
                <div class="venue">${p.email || "—"}</div>
              </div>
            </div>
          </td>
          <td><span class="role-badge role-${p.role}">${p.role === "admin" ? "Admin" : "Staff"}</span></td>
          <td>${p.role === "admin" ? "—" : (p.eventName || "—")}</td>
          <td><span class="login-badge ${p.hasLogin ? "login-yes" : "login-no"}">${p.hasLogin ? "Has Login" : "No Login"}</span></td>
          <td>${lastLoginDisplay}</td>
          <td>${formatDate(p.createdAt)}</td>
          <td>
            <div class="row-actions">
              ${
                isArchived(p)
                  ? `
                    <button title="Restore" class="restore-btn" data-id="${p.id}"><i class="fa-solid fa-rotate-left"></i></button>
                    <button title="Delete Permanently" class="danger delete-btn" data-id="${p.id}"><i class="fa-solid fa-trash"></i></button>
                  `
                  : `
                    <button title="Edit" class="edit-btn" data-id="${p.id}"><i class="fa-solid fa-pen"></i></button>
                    <button title="Archive" class="archive-btn" data-id="${p.id}"><i class="fa-solid fa-box-archive"></i></button>
                  `
              }
            </div>
          </td>
        </tr>`;
    })
    .join("");

  tableBody.querySelectorAll(".edit-btn").forEach((btn) =>
    btn.addEventListener("click", () => openEditModal(btn.dataset.id))
  );
  tableBody.querySelectorAll(".archive-btn").forEach((btn) =>
    btn.addEventListener("click", () => handleArchive(btn.dataset.id))
  );
  tableBody.querySelectorAll(".restore-btn").forEach((btn) =>
    btn.addEventListener("click", () => handleRestore(btn.dataset.id))
  );
  tableBody.querySelectorAll(".delete-btn").forEach((btn) =>
    btn.addEventListener("click", () => handleDeletePermanent(btn.dataset.id))
  );
}

// ---------------------------------------------------------------------------
// MODAL HANDLING
// ---------------------------------------------------------------------------
function openAddModal() {
  modalTitle.textContent = "Add Person";
  personForm.reset();
  personDocIdInput.value = "";
  loginPasswordField.classList.remove("show");
  tempPasswordInput.required = false;
  emailInput.disabled = false;
  createLoginCheck.disabled = false;
  updateAssignedEventVisibility();
  modalOverlay.classList.add("open");
}

function openEditModal(docId) {
  const person = allPeople.find((p) => p.id === docId);
  if (!person) return;

  modalTitle.textContent = "Edit Person";
  personDocIdInput.value = docId;
  fullNameInput.value = person.name || "";
  emailInput.value = person.email || "";
  roleSelect.value = person.role || "";
  eventSelect.value = person.eventId || "";

  createLoginCheck.checked = !!person.hasLogin;
  createLoginCheck.disabled = !!person.hasLogin;
  emailInput.disabled = !!person.hasLogin;
  loginPasswordField.classList.remove("show");
  tempPasswordInput.required = false;

  updateAssignedEventVisibility();
  modalOverlay.classList.add("open");
}

function closeModal() {
  modalOverlay.classList.remove("open");
  personForm.reset();
}

createLoginCheck.addEventListener("change", () => {
  const show = createLoginCheck.checked && !createLoginCheck.disabled;
  loginPasswordField.classList.toggle("show", show);
  tempPasswordInput.required = show;
});

addPersonBtn.addEventListener("click", openAddModal);
closeModalBtn.addEventListener("click", closeModal);
cancelModalBtn.addEventListener("click", closeModal);
modalOverlay.addEventListener("click", (e) => {
  if (e.target === modalOverlay) closeModal();
});

// ---------------------------------------------------------------------------
// SAVE (create or update)
// ---------------------------------------------------------------------------
personForm.addEventListener("submit", async (e) => {
  e.preventDefault();

  const docId = personDocIdInput.value;
  const name = fullNameInput.value.trim();
  const email = emailInput.value.trim();
  const role = roleSelect.value;

  // Admins aren't tied to an event — only staff are.
  const isStaff = role === "staff";
  const eventId = isStaff ? eventSelect.value : "";
  const eventObj = isStaff ? allEvents.find((ev) => ev.id === eventId) : null;
  const eventName = isStaff ? (eventObj ? eventObj.name : "") : "";

  const wantsLogin = createLoginCheck.checked && !createLoginCheck.disabled;

  const saveBtn = document.getElementById("saveBtn");
  saveBtn.disabled = true;
  saveBtn.textContent = "Saving...";

  try {
    let uid = null;
    let hasLogin = false;

    if (wantsLogin) {
      const password = tempPasswordInput.value;
      if (!password || password.length < 6) {
        alert("Temporary password must be at least 6 characters.");
        saveBtn.disabled = false;
        saveBtn.textContent = "Save Person";
        return;
      }
      uid = await createLoginAccount(email, password);
      hasLogin = true;

      await setDoc(doc(db, "users", uid), {
        uid,
        name,
        email,
        role,
        createdAt: serverTimestamp(),
      });
    }

    const payload = {
      name,
      email,
      role,
      eventId,
      eventName,
      hasLogin,
      ...(uid ? { uid } : {}),
    };

    if (docId) {
      await updateDoc(doc(db, "eventStaff", docId), payload);
      await logActivity("edited", { id: docId, name, role });
    } else {
      const newDocRef = await addDoc(collection(db, "eventStaff"), {
        ...payload,
        status: "active",
        createdAt: serverTimestamp(),
      });
      await logActivity(
        "added",
        { id: newDocRef.id, name, role },
        wantsLogin ? "Created with login account" : "Created without login"
      );
    }

    closeModal();
    await loadPeople();
    await loadActivityLog();
  } catch (err) {
    console.error("Error saving person:", err);
    alert(err.message || "Something went wrong while saving.");
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = "Save Person";
  }
});

// ---------------------------------------------------------------------------
// ARCHIVE / RESTORE / PERMANENT DELETE
// ---------------------------------------------------------------------------
async function handleArchive(docId) {
  const person = allPeople.find((p) => p.id === docId);
  const ok = await showConfirm(
    `Archive <strong>${person?.name || "this person"}</strong>? You can restore them later from the archived view.`,
    { title: "Archive person", okText: "Archive", danger: true }
  );
  if (!ok) return;
  try {
    if (person?.hasLogin && person?.uid) {
      await setAuthAccountDisabled(person.uid, true);
      await updateDoc(doc(db, "users", person.uid), { status: "suspended" });
    }
    await updateDoc(doc(db, "eventStaff", docId), {
      status: "archived",
      archivedAt: serverTimestamp(),
    });
    await logActivity("archived", person || { id: docId }, person?.hasLogin ? "Login account disabled" : "");
    await loadPeople();
    await loadActivityLog();
  } catch (err) {
    console.error("Error archiving person:", err);
    alert(err.message || "Something went wrong while archiving.");
  }
}

async function handleRestore(docId) {
  const person = allPeople.find((p) => p.id === docId);
  const ok = await showConfirm(
    `Restore <strong>${person?.name || "this person"}</strong> to active staff?`,
    { title: "Restore person", okText: "Restore" }
  );
  if (!ok) return;
  try {
    if (person?.hasLogin && person?.uid) {
      await setAuthAccountDisabled(person.uid, false);
      await updateDoc(doc(db, "users", person.uid), { status: deleteField() });
    }
    await updateDoc(doc(db, "eventStaff", docId), {
      status: "active",
    });
    await logActivity("restored", person || { id: docId }, person?.hasLogin ? "Login account re-enabled" : "");
    await loadPeople();
    await loadActivityLog();
  } catch (err) {
    console.error("Error restoring person:", err);
    alert(err.message || "Something went wrong while restoring.");
  }
}

async function handleDeletePermanent(docId) {
  const person = allPeople.find((p) => p.id === docId);
  const confirmMsg = person?.hasLogin
    ? `Permanently delete <strong>${person?.name || "this person"}</strong>? This can't be undone. Their login account will still exist separately — only this staff record is removed.`
    : `Permanently delete <strong>${person?.name || "this person"}</strong>? This can't be undone.`;

  const ok = await showConfirm(confirmMsg, { title: "Delete permanently", okText: "Delete", danger: true });
  if (!ok) return;

  try {
    await deleteDoc(doc(db, "eventStaff", docId));
    await logActivity("deleted", person || { id: docId }, "Permanently deleted");
    await loadPeople();
    await loadActivityLog();
  } catch (err) {
    console.error("Error deleting person:", err);
    alert(err.message || "Something went wrong while deleting.");
  }
}

// ---------------------------------------------------------------------------
// FILTERS
// ---------------------------------------------------------------------------
tagChips.forEach((chip) => {
  chip.addEventListener("click", () => {
    tagChips.forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    currentRoleFilter = chip.dataset.role;
    renderTable();
  });
});

searchInput.addEventListener("input", (e) => {
  currentSearch = e.target.value;
  renderTable();
});

toggleArchivedBtn.addEventListener("click", () => {
  viewMode = viewMode === "active" ? "archived" : "active";

  if (viewMode === "archived") {
    toggleArchivedIcon.className = "fa-solid fa-arrow-left";
    toggleArchivedLabel.textContent = "View Active";
    archivedCountWrap.style.display = "none";
    archivedBanner.classList.add("show");
  } else {
    toggleArchivedIcon.className = "fa-solid fa-box-archive";
    toggleArchivedLabel.textContent = "View Archived";
    archivedCountWrap.style.display = "inline";
    archivedBanner.classList.remove("show");
  }

  renderTable();
});

// ---------------------------------------------------------------------------
// INIT
// ---------------------------------------------------------------------------
// This page previously ran init() unconditionally with no auth check at
// all — unlike every other admin page, it never confirmed the visitor
// was a signed-in admin before loading staff records, activity logs, or
// exposing the "create login" / "disable account" / "delete permanently"
// actions. Gated behind protectAdminPage() now, matching the rest of the
// admin panel.
protectAdminPage(async (userData, uid) => {
  initSeasonCapacityWidget();
  initTopbarNotifications(uid);
  await loadEvents();
  await loadUsersMap();
  await loadPeople();
  await loadActivityLog();
});