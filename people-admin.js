// people-admin.js
// Handles the People Admin page: list, add, edit, delete event staff (admin/staff)
// tied to a specific event, with an optional Firebase Auth login.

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
// Creating a user with createUserWithEmailAndPassword() on the DEFAULT app
// automatically signs the browser in as that new user — which would kick you,
// the admin, out of your own session. getSecondaryAuth() (from
// firebase-config.js) hands back a second, separate Firebase app instance
// just for this, so your main admin session is untouched.
// ---------------------------------------------------------------------------
async function createLoginAccount(email, password) {
  const secondaryAuth = getSecondaryAuth();
  const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
  const uid = cred.user.uid;
  await signOutSecondary(secondaryAuth); // don't leave the secondary app signed in
  return uid;
}

// ---------------------------------------------------------------------------
// ACTIVITY LOG
// Every meaningful action on this page (add/edit/archive/restore/delete)
// writes an entry here: what happened, to whom, and which logged-in admin
// did it. Failures to log never block the actual action — losing an audit
// entry is better than blocking someone's work.
// ---------------------------------------------------------------------------
async function logActivity(action, target, details = "") {
  try {
    await addDoc(collection(db, "activityLogs"), {
      action, // "added" | "edited" | "archived" | "restored" | "deleted"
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
// Calls our own Vercel API route (/api/set-user-disabled), which uses the
// Admin SDK server-side — this is the one thing the browser SDK genuinely
// cannot do for another user's account. Throws on failure so callers can
// decide whether to still proceed with the Firestore status change.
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

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "Failed to update login access.");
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
let viewMode = "active"; // "active" | "archived"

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
// LOAD EVENTS (for the "Assigned Event" dropdown)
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
// LOAD USERS MAP (for "Last Login" lookups on people with hasLogin: true)
// ---------------------------------------------------------------------------
async function loadUsersMap() {
  const snap = await getDocs(collection(db, "users"));
  usersByUid = {};
  snap.docs.forEach((d) => {
    // The doc ID itself is the uid in your schema — not a separate field.
    usersByUid[d.id] = { docId: d.id, ...d.data() };
  });
}

// ---------------------------------------------------------------------------
// LOAD ACTIVITY LOG (most recent 20 entries)
// ---------------------------------------------------------------------------
async function loadActivityLog() {
  const logBody = document.getElementById("activityLogBody");
  if (!logBody) return; // panel not on this page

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
// LOAD PEOPLE (eventStaff collection)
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
          <td>${p.eventName || "—"}</td>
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

  // Once an account has a login, don't let this form re-trigger account
  // creation or change the email tied to that login — keep it simple here.
  createLoginCheck.checked = !!person.hasLogin;
  createLoginCheck.disabled = !!person.hasLogin;
  emailInput.disabled = !!person.hasLogin;
  loginPasswordField.classList.remove("show");
  tempPasswordInput.required = false;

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
  const eventId = eventSelect.value;
  const eventObj = allEvents.find((ev) => ev.id === eventId);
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

      // Mirror into your existing `users` collection so the rest of the app's
      // role checks (login, route guards, etc.) recognize this person.
      // No `status` field on creation — matches how your normal signup.js
      // creates attendee accounts (absent status = not suspended).
      await setDoc(doc(db, "users", uid), {
        uid,
        name,
        email,
        role, // "admin" or "staff"
        createdAt: serverTimestamp(),
      });
    }

    const payload = {
      name,
      email,
      role,
      eventId,
      eventName: eventObj ? eventObj.name : "",
      hasLogin,
      ...(uid ? { uid } : {}),
    };

    if (docId) {
      // Editing: don't overwrite hasLogin/uid if it already had a login,
      // and don't touch status here — archiving/restoring is handled separately.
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
//
// Archiving is a soft delete: the record stays in Firestore with
// status: "archived", so you can restore it later if you need that person
// again. Nothing about their login account changes when archived — if they
// have a login (hasLogin: true), it still works. Archiving only removes
// them from your active Event Staff list here.
//
// Permanent delete (only available from the archived view) removes the
// eventStaff record for good. It still does NOT delete their Auth account —
// that needs a Cloud Function with the Admin SDK, same limitation as before.
// ---------------------------------------------------------------------------
async function handleArchive(docId) {
  const person = allPeople.find((p) => p.id === docId);
  if (!confirm(`Archive ${person?.name || "this person"}? You can restore them later from the archived view.`)) {
    return;
  }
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
  if (!confirm(`Restore ${person?.name || "this person"} to active staff?`)) return;
  try {
    if (person?.hasLogin && person?.uid) {
      await setAuthAccountDisabled(person.uid, false);
      // Delete the status field rather than setting "active" — your normal
      // signup flow never writes a status field at all, so this puts the
      // account back to the exact same state a fresh signup leaves it in.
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
    ? `Permanently delete ${person?.name || "this person"}? This can't be undone. Their login account will still exist separately — only this staff record is removed.`
    : `Permanently delete ${person?.name || "this person"}? This can't be undone.`;

  if (!confirm(confirmMsg)) return;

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
(async function init() {
  await loadEvents();
  await loadUsersMap();
  await loadPeople();
  await loadActivityLog();
})();