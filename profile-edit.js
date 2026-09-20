import {
    auth,
    db,
    onAuthStateChanged,
    signOut,
    deleteUser,
    doc,
    getDoc,
    setDoc,
    updateDoc,
    collectionGroup,
    query,
    where,
    getDocs
} from './firebase-config.js';

// ---- DOM refs ----
const profileAvatar = document.getElementById('profileAvatar');
const avatarCameraIcon = document.getElementById('avatarCameraIcon');
const avatarInput = document.getElementById('avatarInput');
const profileNameHeading = document.getElementById('profileNameHeading');
const profileEmailText = document.getElementById('profileEmailText');
const statTotalTickets = document.getElementById('statTotalTickets');
const statUpcoming = document.getElementById('statUpcoming');
const statAttended = document.getElementById('statAttended');
const firstNameInput = document.getElementById('firstNameInput');
const middleNameInput = document.getElementById('middleNameInput');
const surnameInput = document.getElementById('surnameInput');
const emailInput = document.getElementById('emailInput');
const phoneInput = document.getElementById('phoneInput');
const locationInput = document.getElementById('locationInput');
const courseInput = document.getElementById('courseInput');
const yearLevelInput = document.getElementById('yearLevelInput');
const sectionInput = document.getElementById('sectionInput');
const twoFactorInput = document.getElementById('twoFactorInput');
const emailNotifInput = document.getElementById('emailNotifInput');
const profileForm = document.getElementById('profileForm');
const flashSuccess = document.getElementById('flashSuccess');
const flashError = document.getElementById('flashError');
const flashErrorText = document.getElementById('flashErrorText');
const logoutBtn = document.getElementById('logoutBtn');
const deleteAccountBtn = document.getElementById('deleteAccountBtn');

let currentUser = null;
let currentUserData = null;

// Composes the display/attendance-record name, e.g. "Kimberly E. Jacinto".
function buildFullName(firstName, middleName, surname) {
    // Full middle name (not just an initial), e.g. "Kimberly Eringe Jacinto".
    return [firstName, middleName, surname].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = "login.html";
        return;
    }
    currentUser = user;
    await loadProfile();
    await loadStats();
});

async function loadProfile() {
    const userRef = doc(db, "users", currentUser.uid);
    const snap = await getDoc(userRef);
    currentUserData = snap.exists() ? snap.data() : {};

    const name = currentUserData.name || '';
    const email = currentUserData.email || currentUser.email || '';
    const avatar = currentUserData.avatar || '';


    setAvatarDisplay(profileAvatar, name, avatar);
    if (avatarCameraIcon) avatarCameraIcon.style.display = avatar ? 'none' : 'flex';

    profileNameHeading.textContent = name || 'No name set';
    profileEmailText.textContent = email;

    {
        const firstName = currentUserData.firstName || '';
        const middleName = currentUserData.middleName || '';
        const surname = currentUserData.surname || '';

        if (firstName || surname) {
            firstNameInput.value = firstName;
            middleNameInput.value = middleName;
            surnameInput.value = surname;
        } else if (currentUserData.name) {
            // Legacy account: only the old single "name" string exists
            // (from before First/Middle/Surname was split out). Best-effort
            // split so the fields aren't blank — user should confirm/correct.
            const parts = currentUserData.name.trim().split(/\s+/);
            firstNameInput.value = parts[0] || '';
            surnameInput.value = parts.length > 1 ? parts[parts.length - 1] : '';
            middleNameInput.value = parts.length > 2 ? parts.slice(1, -1).join(' ').replace(/\.$/, '') : '';
        }
    }

    emailInput.value = email;
    phoneInput.value = currentUserData.phone || '';
    locationInput.value = currentUserData.location || '';

    // Older accounts (created before yearLevel/section existed) may only
    // have the old combined "course" string (e.g. "BSIT 3-A") with no
    // structured yearLevel/section. Prefill what we can and let the user
    // confirm/correct the rest — this doubles as a one-time backfill.
    // Uppercase here too in case this is a legacy account whose course
    // was saved lowercase before this fix existed — otherwise re-saving
    // this form unchanged would fail against the new firestore.rules check.
    courseInput.value = (currentUserData.course || '').toUpperCase();
    yearLevelInput.value = currentUserData.yearLevel ? String(currentUserData.yearLevel) : '1';
    sectionInput.value = currentUserData.section || 'A';
    twoFactorInput.checked = currentUserData.two_factor !== false;
    emailNotifInput.checked = currentUserData.email_notifications !== false;
}

function setAvatarDisplay(el, name, avatarUrl) {
    if (!el) return;
    if (avatarUrl) {
        el.style.backgroundImage = `url('${avatarUrl}')`;
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        el.textContent = '';
    } else {
        el.style.backgroundImage = '';
        el.textContent = (name || 'U').charAt(0).toUpperCase();
    }
}

async function loadStats() {
    try {
        // Tickets live in the "tickets" subcollection under each event doc
        // (events/{eventId}/tickets), keyed by uid — same schema used by
        // user-dashboard.js's loadTickets(). A top-level "tickets"
        // collection matched by attendeeEmail doesn't exist in this schema,
        // which is why these stats always showed 0 before.
        const ticketsRef = collectionGroup(db, "tickets");
        const q = query(ticketsRef, where("uid", "==", currentUser.uid));
        const snapshot = await getDocs(q);

        let total = 0, upcoming = 0, attended = 0;
        const now = new Date();

        snapshot.forEach((docSnap) => {
            const t = docSnap.data();
            total++;
            if (t.status === 'used') {
                attended++;
            } else if (t.status === 'issued' && t.eventDate && t.eventDate.toDate && t.eventDate.toDate() >= now) {
                upcoming++;
            }
        });

        statTotalTickets.textContent = total;
        statUpcoming.textContent = upcoming;
        statAttended.textContent = attended;
    } catch (err) {
        console.error("Failed to load ticket stats:", err);
    }
}

// If courseInput is a free-text input (not a <select>), force it
// uppercase live as the user types so what they see matches what gets
// saved. Harmless no-op if it's a <select>.
if (courseInput && courseInput.tagName === 'INPUT') {
    courseInput.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        e.target.value = e.target.value.toUpperCase();
        e.target.setSelectionRange(pos, pos);
    });
}

// ---- Avatar upload (stored as base64 directly in Firestore) ----
const ALLOWED_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_AVATAR_SIZE = 300 * 1024; // 300KB — base64 encoding inflates size ~33%,
                                     // and Firestore documents cap out at 1MB total

avatarInput.addEventListener('change', async () => {
    const file = avatarInput.files[0];
    if (!file || !currentUser) return;
    hideFlashes();

    if (!ALLOWED_AVATAR_TYPES.includes(file.type)) {
        showError("Only JPG, PNG, or WEBP images are allowed.");
        avatarInput.value = '';
        return;
    }
    if (file.size > MAX_AVATAR_SIZE) {
        showError("Image must be smaller than 300KB. Try a smaller photo or compress it first.");
        avatarInput.value = '';
        return;
    }

    try {
        const base64 = await readFileAsDataURL(file);

        await updateDoc(doc(db, "users", currentUser.uid), { avatar: base64 });
        currentUserData.avatar = base64;

        setAvatarDisplay(profileAvatar, currentUserData.name, base64);
        if (avatarCameraIcon) avatarCameraIcon.style.display = 'none';
    } catch (err) {
        console.error("Avatar upload failed:", err);
        showError("Couldn't save your photo. Please try again.");
    }
});

function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("Failed to read file"));
        reader.readAsDataURL(file);
    });
}

// ---- Save profile ----
profileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideFlashes();

    const firstName = firstNameInput.value.trim();
    const middleName = middleNameInput.value.trim();
    const surname = surnameInput.value.trim();
    const name = buildFullName(firstName, middleName, surname);
    const email = emailInput.value.trim();
    const phone = phoneInput.value.trim();
    const location = locationInput.value.trim();
    // Course must always be stored uppercase (e.g. "BSIT") — firestore.rules
    // now rejects any lowercase course write, so normalize here rather
    // than let the save fail with a permission error.
    const course = courseInput.value.trim().toUpperCase();
    const yearLevel = Number(yearLevelInput.value);
    const section = sectionInput.value;
    const twoFactor = twoFactorInput.checked;
    const emailNotifications = emailNotifInput.checked;

    if (!firstName || !surname || !email) {
        showError("First name, surname, and email are required.");
        return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showError("Please enter a valid email address.");
        return;
    }
    if (!course) {
        showError("Course is required.");
        return;
    }

    try {
        await setDoc(doc(db, "users", currentUser.uid), {
            name, firstName, middleName, surname, email, phone, location,
            course, yearLevel, section,
            two_factor: twoFactor,
            email_notifications: emailNotifications
        }, { merge: true });

        // Note: this updates the profile record in Firestore only.
        // If you need the sign-in email itself to change, that requires
        // Firebase Auth's updateEmail() with a recent login/reauth step.

        currentUserData = { ...currentUserData, name, firstName, middleName, surname, email, phone, location, course, yearLevel, section, two_factor: twoFactor, email_notifications: emailNotifications };
        profileNameHeading.textContent = name;
        profileEmailText.textContent = email;

        flashSuccess.style.display = 'flex';
        setTimeout(() => {
            flashSuccess.style.transition = 'opacity 0.4s ease';
            flashSuccess.style.opacity = '0';
            setTimeout(() => { flashSuccess.style.display = 'none'; flashSuccess.style.opacity = '1'; }, 400);
        }, 2500);
    } catch (err) {
        console.error("Failed to save profile:", err);
        showError("Something went wrong saving your profile. Please try again.");
    }
});

function showError(msg) {
    flashErrorText.textContent = msg;
    flashError.style.display = 'flex';
}

function hideFlashes() {
    flashSuccess.style.display = 'none';
    flashError.style.display = 'none';
}

// ---- Logout ----
logoutBtn.addEventListener('click', async () => {
    try {
        await signOut(auth);
        window.location.href = "login.html";
    } catch (err) {
        console.error("Logout failed:", err);
    }
});

// ---- Delete account ----
// Note: Firebase requires a recent sign-in to delete an account. If this
// throws "auth/requires-recent-login", you'll need to re-authenticate the
// user (e.g. reauthenticateWithCredential for email/password, or
// reauthenticateWithPopup for a federated provider) before retrying.
deleteAccountBtn.addEventListener('click', async () => {
    const confirmed = confirm('Are you absolutely sure you want to delete your account?');
    if (!confirmed) return;

    try {
        await deleteUser(currentUser);
        window.location.href = "login.html";
    } catch (err) {
        console.error("Failed to delete account:", err);
        if (err.code === 'auth/requires-recent-login') {
            alert('For security, please log out and log back in, then try deleting your account again.');
        } else {
            alert('Something went wrong deleting your account. Please try again.');
        }
    }
});