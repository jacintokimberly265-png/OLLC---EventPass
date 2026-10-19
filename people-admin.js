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
  sendPasswordResetEmail,
  collection,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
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
  // true = force a fresh token, so the API sees the admin's latest custom
  // claims (e.g. the OTP verification claim) instead of a stale cached one.
  const idToken = await auth.currentUser.getIdToken(true);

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
// HELPERS
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// ---------------------------------------------------------------------------
// CUSTOM DIALOGS — replace the native browser confirm()/alert() popups.
// Fully self-contained: all styling is inline, so this doesn't depend on
// .pa-modal-overlay / .open CSS existing in people-admin.html (if that CSS
// was missing or different, the old version rendered an invisible popup and
// the button looked dead). z-index is high so it always sits on top.
//
// showConfirm(message, opts) -> Promise<boolean>   (message may contain HTML)
// showAlert(message, opts)   -> Promise<void>      (message may contain HTML)
//
// Enter is NOT bound globally any more — the confirm button is auto-focused,
// so Enter works naturally on it, and pressing Enter on Cancel cancels.
// ---------------------------------------------------------------------------
function showDialog({ message, title, okText = "OK", cancelText = null, danger = false, success = false, icon = "fa-circle-exclamation" }) {
  return new Promise((resolve) => {
    const accent = danger ? "#b3261e" : success ? "#17803d" : "#3b6ee0";
    const accentBg = danger ? "#fdecea" : success ? "#e1f6ea" : "#eaf1fd";

    const overlay = document.createElement("div");
    overlay.style.cssText = `
      position:fixed; inset:0; background:rgba(15,20,30,0.55);
      display:flex; align-items:center; justify-content:center; z-index:100000; padding:20px;
    `;
    overlay.innerHTML = `
      <div role="dialog" aria-modal="true" style="background:#fff; border-radius:14px; width:min(440px, 92vw); max-height:85vh; overflow:auto; box-shadow:0 16px 48px rgba(0,0,0,0.3);">
        <div style="padding:22px 24px 6px; display:flex; gap:14px; align-items:flex-start;">
          <div style="width:40px; height:40px; border-radius:50%; background:${accentBg}; color:${accent}; display:flex; align-items:center; justify-content:center; flex-shrink:0; font-size:17px;">
            <i class="fa-solid ${icon}"></i>
          </div>
          <div style="flex:1; min-width:0;">
            <div style="font-weight:700; font-size:16px; color:#1c2333;">${escapeHtml(title)}</div>
            <div style="font-size:13.5px; color:#555; margin-top:6px; line-height:1.5;">${message}</div>
          </div>
        </div>
        <div style="display:flex; justify-content:flex-end; gap:10px; padding:18px 24px 20px;">
          ${cancelText ? `<button type="button" data-act="cancel" style="background:#fff; border:1px solid #d8dce3; border-radius:8px; padding:9px 18px; font-size:13.5px; cursor:pointer; color:#444;">${escapeHtml(cancelText)}</button>` : ""}
          <button type="button" data-act="ok" style="background:${accent}; color:#fff; border:none; border-radius:8px; padding:9px 18px; font-size:13.5px; font-weight:600; cursor:pointer;">${escapeHtml(okText)}</button>
        </div>
      </div>
    `;

    function finish(result) {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      resolve(result);
    }
    function onKey(e) {
      if (e.key === "Escape") finish(false);
    }

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) finish(false);
    });
    overlay.querySelector('[data-act="ok"]').addEventListener("click", () => finish(true));
    overlay.querySelector('[data-act="cancel"]')?.addEventListener("click", () => finish(false));
    document.addEventListener("keydown", onKey);

    document.body.appendChild(overlay);
    overlay.querySelector('[data-act="ok"]').focus();
  });
}

function showConfirm(message, { title = "Please confirm", okText = "OK", danger = false, icon } = {}) {
  return showDialog({
    message,
    title,
    okText,
    cancelText: "Cancel",
    danger,
    icon: icon || (danger ? "fa-triangle-exclamation" : "fa-circle-question"),
  });
}

// message is treated as HTML (like showConfirm), so callers can use <strong>.
// Any dynamic value (emails, names, error text) MUST go through escapeHtml()
// before being placed in the message.
// Pass success: true for a green confirmation (e.g. "email sent").
function showAlert(message, { title = "Something went wrong", icon = "fa-circle-exclamation", danger = true, success = false } = {}) {
  return showDialog({ message, title, okText: "Got it", danger: success ? false : danger, success, icon });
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
          <td>${escapeHtml(log.targetName || "—")}${log.targetRole ? ` <span class="role-badge role-${log.targetRole === "admin" ? "admin" : "staff"}">${log.targetRole === "admin" ? "Admin" : "Staff"}</span>` : ""}</td>
          <td>${escapeHtml(log.performedByEmail || "Unknown")}</td>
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
                <div class="title">${escapeHtml(p.name || "—")}</div>
                <div class="venue">${escapeHtml(p.email || "—")}</div>
              </div>
            </div>
          </td>
          <td><span class="role-badge role-${p.role}">${p.role === "admin" ? "Admin" : "Staff"}</span></td>
          <td>${p.role === "admin" ? "—" : (escapeHtml(p.eventName || "—"))}</td>
          <td><span class="login-badge ${p.hasLogin ? "login-yes" : "login-no"}">${p.hasLogin ? "Has Login" : "No Login"}</span></td>
          <td>${lastLoginDisplay}</td>
          <td>${formatDate(p.createdAt)}</td>
          <td>
            <div class="row-actions">
              ${
                isArchived(p)
                  ? `
                    <button type="button" title="Restore" class="restore-btn" data-id="${p.id}"><i class="fa-solid fa-rotate-left"></i></button>
                    <button type="button" title="Delete Permanently" class="danger delete-btn" data-id="${p.id}"><i class="fa-solid fa-trash"></i></button>
                  `
                  : `
                    <button type="button" title="Edit" class="edit-btn" data-id="${p.id}"><i class="fa-solid fa-pen"></i></button>
                    ${p.hasLogin && p.email ? `<button type="button" title="Send password reset email" class="reset-btn" data-id="${p.id}"><i class="fa-solid fa-key"></i></button>` : ""}
                    <button type="button" title="Archive" class="archive-btn" data-id="${p.id}"><i class="fa-solid fa-box-archive"></i></button>
                  `
              }
            </div>
          </td>
        </tr>`;
    })
    .join("");
}

// Row buttons use ONE delegated listener on the table body instead of
// re-attaching listeners after every render. Works no matter how many times
// the table re-renders, and clicks on the <i> icon inside a button still
// resolve to the button via closest().
tableBody.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-id]");
  if (!btn || !tableBody.contains(btn)) return;

  const id = btn.dataset.id;
  if (btn.classList.contains("edit-btn")) openEditModal(id);
  else if (btn.classList.contains("reset-btn")) handleSendReset(id);
  else if (btn.classList.contains("archive-btn")) handleArchive(id);
  else if (btn.classList.contains("restore-btn")) handleRestore(id);
  else if (btn.classList.contains("delete-btn")) handleDeletePermanent(id);
});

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

// Turns raw Firebase Auth errors into something an admin can act on.
function friendlySaveError(err) {
  switch (err?.code) {
    case "auth/invalid-email":
      return "That email address isn't valid. Please check it and try again.";
    case "auth/weak-password":
      return "That temporary password is too weak. Use at least 8 characters.";
    case "auth/network-request-failed":
      return "Network problem. Check your connection and try again.";
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a moment and try again.";
    default:
      return err?.message || "Something went wrong while saving.";
  }
}

// Turns raw Firebase Auth errors from sendPasswordResetEmail into plain text.
function friendlyResetError(err) {
  switch (err?.code) {
    case "auth/user-not-found":
      return "No login account exists for that email in Firebase Authentication.";
    case "auth/invalid-email":
      return "That email address isn't valid.";
    case "auth/too-many-requests":
      return "Too many reset emails were requested. Please wait a few minutes and try again.";
    case "auth/network-request-failed":
      return "Network problem. Check your connection and try again.";
    default:
      return err?.message || "Couldn't send the password reset email.";
  }
}

// Runs when "Create login" hits auth/email-already-in-use — that email
// already has a Firebase Auth account (e.g. they signed up as an attendee
// earlier, or a previous attempt created the account but didn't finish).
// If the account has a profile in `users`, offer to LINK it to this person
// and set its role, instead of failing outright. Returns { uid } or null
// (null = cancelled / couldn't link; the user has already been told why).
async function linkExistingAccount(email, name, role) {
  let snap = await getDocs(query(collection(db, "users"), where("email", "==", email), limit(1)));
  if (snap.empty && email.toLowerCase() !== email) {
    snap = await getDocs(query(collection(db, "users"), where("email", "==", email.toLowerCase()), limit(1)));
  }

  if (snap.empty) {
    await showAlert(
      `<strong>${escapeHtml(email)}</strong> is already registered in Firebase Authentication, but it has no profile in this system, so it can't be linked automatically. ` +
        `Either delete that account in Firebase Console → Authentication, or use a different email.`,
      { title: "Email already registered" }
    );
    return null;
  }

  const userDoc = snap.docs[0];
  const currentRole = userDoc.data().role || "attendee";

  const ok = await showConfirm(
    `<strong>${escapeHtml(email)}</strong> already has an account (current role: <strong>${escapeHtml(currentRole)}</strong>). ` +
      `Link it to this person and set the role to <strong>${escapeHtml(role)}</strong>? ` +
      `Their existing password stays the same — the temporary password you typed will NOT be applied. ` +
      `We'll email them a password reset link so they can set a new one.`,
    { title: "Email already has an account", okText: "Link, set role & email reset", icon: "fa-link" }
  );
  if (!ok) return null;

  await updateDoc(userDoc.ref, { role, name });

  // Send the reset link from the browser (no serverless function needed).
  // A failure here must not undo the link/role change, so it's isolated.
  let resetSent = false;
  let resetError = "";
  try {
    await sendPasswordResetEmail(auth, email);
    resetSent = true;
  } catch (err) {
    console.error("Failed to send password reset email:", err);
    resetError = friendlyResetError(err);
  }
  return { uid: userDoc.id, resetSent, resetError };
}

personForm.addEventListener("submit", async (e) => {
  e.preventDefault();

  const docId = personDocIdInput.value;
  const existingPerson = docId ? allPeople.find((p) => p.id === docId) : null;

  const name = fullNameInput.value.trim();
  const email = emailInput.value.trim();
  const role = roleSelect.value;

  // Admins aren't tied to an event — only staff are.
  const isStaff = role === "staff";
  const eventId = isStaff ? eventSelect.value : "";
  const eventObj = isStaff ? allEvents.find((ev) => ev.id === eventId) : null;
  const eventName = isStaff ? (eventObj ? eventObj.name : "") : "";

  const wantsLogin = createLoginCheck.checked && !createLoginCheck.disabled;

  // An admin who demotes their own account would lock themselves out.
  if (existingPerson?.uid && existingPerson.uid === auth.currentUser?.uid && role !== "admin") {
    showAlert("You can't change your own role away from Admin — you'd lose access to this panel.", {
      title: "Can't change your own role",
    });
    return;
  }

  const saveBtn = document.getElementById("saveBtn");
  saveBtn.disabled = true;
  saveBtn.textContent = "Saving...";

  try {
    // Start from what's already on the record. (Previously an edit reset
    // hasLogin to false and dropped the uid for anyone who already had a
    // login — so they showed "No Login" afterwards, and archiving them
    // skipped disabling their real login account.)
    let uid = existingPerson?.uid || null;
    let hasLogin = !!existingPerson?.hasLogin;
    let activityNote = "";
    let resetSent = false;
    let resetError = "";

    if (wantsLogin) {
      const password = tempPasswordInput.value;
      if (!password || password.length < 8) {
        showAlert("Temporary password must be at least 8 characters.", { title: "Password too short" });
        return; // `finally` re-enables the Save button
      }

      try {
        uid = await createLoginAccount(email, password);
        await setDoc(doc(db, "users", uid), {
          uid,
          name,
          email,
          role,
          createdAt: serverTimestamp(),
        });
        hasLogin = true;
        activityNote = "Created with login account";
      } catch (authErr) {
        if (authErr?.code !== "auth/email-already-in-use") throw authErr;

        const linked = await linkExistingAccount(email, name, role);
        if (!linked) return; // cancelled, or couldn't link — nothing saved
        uid = linked.uid;
        hasLogin = true;
        resetSent = linked.resetSent;
        resetError = linked.resetError;
        activityNote = resetSent
          ? "Linked to existing login account; password reset email sent"
          : "Linked to existing login account";
      }
    } else if (hasLogin && uid) {
      // Existing login: keep the account's own profile in sync. The role
      // that actually controls access (admin panel, scanner, etc.) lives
      // in users/{uid}.role — changing it only on the eventStaff record
      // did nothing, which is why a role change "didn't work".
      await updateDoc(doc(db, "users", uid), { role, name });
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
      await logActivity("edited", { id: docId, name, role }, activityNote);
    } else {
      const newDocRef = await addDoc(collection(db, "eventStaff"), {
        ...payload,
        status: "active",
        createdAt: serverTimestamp(),
      });
      await logActivity(
        "added",
        { id: newDocRef.id, name, role },
        activityNote || "Created without login"
      );
    }

    closeModal();
    await loadUsersMap();
    await loadPeople();
    await loadActivityLog();

    if (resetSent) {
      await showAlert(
        `A password reset email was sent to <strong>${escapeHtml(email)}</strong>. ` +
          `Tell them to open it (check spam too) and set a new password before logging in.`,
        { title: "Reset email sent", icon: "fa-circle-check", success: true }
      );
    } else if (resetError) {
      await showAlert(
        `The account was linked, but the reset email couldn't be sent: ${escapeHtml(resetError)} ` +
          `You can try again with the key button on their row.`,
        { title: "Reset email not sent", icon: "fa-triangle-exclamation" }
      );
    }
  } catch (err) {
    console.error("Error saving person:", err);
    showAlert(escapeHtml(friendlySaveError(err)), { title: "Couldn't save" });
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = "Save Person";
  }
});

// ---------------------------------------------------------------------------
// SEND PASSWORD RESET EMAIL
// Runs entirely in the browser via Firebase Auth's sendPasswordResetEmail,
// so it needs no serverless function. The person sets their own new
// password from the emailed link.
// ---------------------------------------------------------------------------
async function handleSendReset(docId) {
  const person = allPeople.find((p) => p.id === docId);
  if (!person?.email) return;

  const ok = await showConfirm(
    `Send a password reset email to <strong>${escapeHtml(person.email)}</strong>? They'll get a link to set a new password.`,
    { title: "Send password reset", okText: "Send email", icon: "fa-key" }
  );
  if (!ok) return;

  try {
    await sendPasswordResetEmail(auth, person.email);
    await logActivity("edited", person, "Password reset email sent");
    await loadActivityLog();
    await showAlert(
      `Reset email sent to <strong>${escapeHtml(person.email)}</strong>. Ask them to check spam too.`,
      { title: "Reset email sent", icon: "fa-circle-check", success: true }
    );
  } catch (err) {
    console.error("Error sending password reset:", err);
    showAlert(escapeHtml(friendlyResetError(err)), { title: "Couldn't send reset email" });
  }
}

// ---------------------------------------------------------------------------
// ARCHIVE / RESTORE / PERMANENT DELETE
// ---------------------------------------------------------------------------
async function handleArchive(docId) {
  const person = allPeople.find((p) => p.id === docId);
  console.log("[people-admin] Archive clicked:", docId, person);

  const ok = await showConfirm(
    `Archive <strong>${escapeHtml(person?.name || "this person")}</strong>? You can restore them later from the archived view.`,
    { title: "Archive person", okText: "Archive", danger: true, icon: "fa-box-archive" }
  );
  if (!ok) return;

  try {
    if (person?.hasLogin && person?.uid) {
      // The API route also sets users/{uid}.status = "suspended" server-side.
      await setAuthAccountDisabled(person.uid, true);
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
    showAlert(escapeHtml(err.message || "Something went wrong while archiving."), { title: "Couldn't archive" });
  }
}

async function handleRestore(docId) {
  const person = allPeople.find((p) => p.id === docId);
  const ok = await showConfirm(
    `Restore <strong>${escapeHtml(person?.name || "this person")}</strong> to active staff?`,
    { title: "Restore person", okText: "Restore", icon: "fa-rotate-left" }
  );
  if (!ok) return;
  try {
    if (person?.hasLogin && person?.uid) {
      // The API route also sets users/{uid}.status = "active" server-side.
      await setAuthAccountDisabled(person.uid, false);
    }
    await updateDoc(doc(db, "eventStaff", docId), {
      status: "active",
    });
    await logActivity("restored", person || { id: docId }, person?.hasLogin ? "Login account re-enabled" : "");
    await loadPeople();
    await loadActivityLog();
  } catch (err) {
    console.error("Error restoring person:", err);
    showAlert(escapeHtml(err.message || "Something went wrong while restoring."), { title: "Couldn't restore" });
  }
}

async function handleDeletePermanent(docId) {
  const person = allPeople.find((p) => p.id === docId);
  const safeName = escapeHtml(person?.name || "this person");
  const confirmMsg = person?.hasLogin
    ? `Permanently delete <strong>${safeName}</strong>? This can't be undone. Their login account will still exist separately — only this staff record is removed.`
    : `Permanently delete <strong>${safeName}</strong>? This can't be undone.`;

  const ok = await showConfirm(confirmMsg, { title: "Delete permanently", okText: "Delete", danger: true, icon: "fa-trash" });
  if (!ok) return;

  try {
    await deleteDoc(doc(db, "eventStaff", docId));
    await logActivity("deleted", person || { id: docId }, "Permanently deleted");
    await loadPeople();
    await loadActivityLog();
  } catch (err) {
    console.error("Error deleting person:", err);
    showAlert(escapeHtml(err.message || "Something went wrong while deleting."), { title: "Couldn't delete" });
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