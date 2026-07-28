import { auth, db } from './firebase-config.js';
import {
    onAuthStateChanged,
    signOut,
    deleteUser
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
    doc,
    getDoc,
    setDoc,
    updateDoc,
    collection,
    query,
    where,
    orderBy,
    limit,
    getDocs,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

// ---- DOM refs ----
const sidebarAvatar = document.getElementById('sidebarAvatar');
const sidebarName = document.getElementById('sidebarName');
const profileAvatar = document.getElementById('profileAvatar');
const avatarCameraIcon = document.getElementById('avatarCameraIcon');
const avatarInput = document.getElementById('avatarInput');
const profileNameHeading = document.getElementById('profileNameHeading');
const profileEmailText = document.getElementById('profileEmailText');
const statTotalTickets = document.getElementById('statTotalTickets');
const statUpcoming = document.getElementById('statUpcoming');
const statAttended = document.getElementById('statAttended');
const nameInput = document.getElementById('nameInput');
const emailInput = document.getElementById('emailInput');
const phoneInput = document.getElementById('phoneInput');
const locationInput = document.getElementById('locationInput');
const twoFactorInput = document.getElementById('twoFactorInput');
const emailNotifInput = document.getElementById('emailNotifInput');
const profileForm = document.getElementById('profileForm');
const flashSuccess = document.getElementById('flashSuccess');
const flashError = document.getElementById('flashError');
const flashErrorText = document.getElementById('flashErrorText');
const logoutBtn = document.getElementById('logoutBtn');
const deleteAccountBtn = document.getElementById('deleteAccountBtn');
const notifBell = document.getElementById('notifBell');
const notifBadge = document.getElementById('notifBadge');
const notifDropdown = document.getElementById('notifDropdown');
const notifList = document.getElementById('notifList');

let currentUser = null;
let currentUserData = null;

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = "login.html";
        return;
    }
    currentUser = user;
    await loadProfile();
    await loadStats();
    await loadNotifications();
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
    setAvatarDisplay(sidebarAvatar, name, avatar);
    sidebarName.textContent = name || email || 'User';

    profileNameHeading.textContent = name || 'No name set';
    profileEmailText.textContent = email;

    nameInput.value = name;
    emailInput.value = email;
    phoneInput.value = currentUserData.phone || '';
    locationInput.value = currentUserData.location || '';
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
        const ticketsRef = collection(db, "tickets");
        const q = query(ticketsRef, where("attendeeEmail", "==", currentUserData.email || currentUser.email));
        const snapshot = await getDocs(q);

        let total = 0, upcoming = 0, attended = 0;
        const now = new Date();

        snapshot.forEach((docSnap) => {
            const t = docSnap.data();
            total++;
            if (t.status === 'used') {
                attended++;
            } else if (t.status === 'issued' && t.eventDateTime && t.eventDateTime.toDate && t.eventDateTime.toDate() >= now) {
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

async function loadNotifications() {
    try {
        const ticketsRef = collection(db, "tickets");
        const q = query(
            ticketsRef,
            where("attendeeEmail", "==", currentUserData.email || currentUser.email),
            orderBy("createdAt", "desc"),
            limit(10)
        );
        const snapshot = await getDocs(q);

        if (snapshot.empty) {
            notifList.innerHTML = '<div style="padding:16px 14px; font-size:13px; color:var(--text-faint);">No notifications yet.</div>';
            return;
        }

        let latestAt = null;
        let html = '';
        snapshot.forEach((docSnap) => {
            const n = docSnap.data();
            const isUsed = n.status === 'used';
            const ts = (isUsed && n.scannedAt) ? n.scannedAt : n.createdAt;
            const dateObj = ts && ts.toDate ? ts.toDate() : null;
            if (!latestAt && n.createdAt && n.createdAt.toDate) latestAt = n.createdAt.toDate();

            const dateStr = dateObj ? dateObj.toLocaleString('en-US', {
                month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
            }) : '';

            html += `
                <div style="display:flex; gap:10px; padding:10px 14px; border-bottom:1px solid #f2f2f2; font-size:13px; ${isUsed ? 'opacity:0.7;' : ''}">
                    <i class="fa-solid ${isUsed ? 'fa-circle-check' : 'fa-ticket'}" style="margin-top:2px; color:${isUsed ? '#22c55e' : '#6366f1'};"></i>
                    <div>
                        <div style="font-weight:500; color:${isUsed ? '#6b7280' : '#111827'};">
                            <span style="color:${isUsed ? '#22c55e' : '#6366f1'}; font-weight:600;">${isUsed ? 'Ticket used' : 'Ticket issued'}</span>
                            — ${escapeHtml(n.eventName || '')}
                        </div>
                        <div style="color:var(--text-faint); font-size:12px; margin-top:2px;">${escapeHtml(dateStr)}</div>
                    </div>
                </div>`;
        });
        notifList.innerHTML = html;

        const lastSeen = currentUserData.last_notif_seen_at && currentUserData.last_notif_seen_at.toDate
            ? currentUserData.last_notif_seen_at.toDate() : null;
        const hasUnread = latestAt && (!lastSeen || latestAt > lastSeen);
        notifBadge.style.display = hasUnread ? 'block' : 'none';
    } catch (err) {
        console.error("Failed to load notifications:", err);
        notifList.innerHTML = '<div style="padding:16px 14px; font-size:13px; color:var(--text-faint);">Couldn\'t load notifications.</div>';
    }
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// ---- Notification bell toggle + mark as read ----
notifBell.addEventListener('click', async (e) => {
    e.stopPropagation();
    const isOpen = notifDropdown.style.display === 'block';
    notifDropdown.style.display = isOpen ? 'none' : 'block';

    if (!isOpen && notifBadge.style.display !== 'none') {
        notifBadge.style.display = 'none';
        try {
            await updateDoc(doc(db, "users", currentUser.uid), {
                last_notif_seen_at: serverTimestamp()
            });
        } catch (err) {
            console.error("Failed to mark notifications read:", err);
        }
    }
});

document.addEventListener('click', (e) => {
    if (!notifDropdown.contains(e.target) && e.target !== notifBell) {
        notifDropdown.style.display = 'none';
    }
});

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
        setAvatarDisplay(sidebarAvatar, currentUserData.name, base64);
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

    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const phone = phoneInput.value.trim();
    const location = locationInput.value.trim();
    const twoFactor = twoFactorInput.checked;
    const emailNotifications = emailNotifInput.checked;

    if (!name || !email) {
        showError("Name and email are required.");
        return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showError("Please enter a valid email address.");
        return;
    }

    try {
        await setDoc(doc(db, "users", currentUser.uid), {
            name, email, phone, location,
            two_factor: twoFactor,
            email_notifications: emailNotifications
        }, { merge: true });

        // Note: this updates the profile record in Firestore only.
        // If you need the sign-in email itself to change, that requires
        // Firebase Auth's updateEmail() with a recent login/reauth step.

        currentUserData = { ...currentUserData, name, email, phone, location, two_factor: twoFactor, email_notifications: emailNotifications };
        profileNameHeading.textContent = name;
        profileEmailText.textContent = email;
        sidebarName.textContent = name;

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

// ---- Sidebar profile chevron dropdown ----
(function () {
    var trigger = document.getElementById('sidebarProfileTrigger');
    var dropdown = document.getElementById('sidebarProfileDropdown');
    var profile = document.getElementById('sidebarProfile');
    if (!trigger || !dropdown || !profile) return;

    trigger.addEventListener('click', function (e) {
        e.stopPropagation();
        var isOpen = profile.classList.toggle('open');
        trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });

    document.addEventListener('click', function (e) {
        if (!profile.contains(e.target)) {
            profile.classList.remove('open');
            trigger.setAttribute('aria-expanded', 'false');
        }
    });
})();

// ---- Detect location ----
(function () {
    var btn = document.getElementById('detectLocationBtn');
    var input = document.getElementById('locationInput');
    if (!btn || !input) return;

    btn.addEventListener('click', function () {
        if (!navigator.geolocation) {
            alert('Geolocation is not supported by your browser.');
            return;
        }

        btn.disabled = true;
        var originalIcon = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

        navigator.geolocation.getCurrentPosition(function (position) {
            var lat = position.coords.latitude;
            var lon = position.coords.longitude;

            fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`)
                .then(function (res) { return res.json(); })
                .then(function (data) {
                    var addr = data.address || {};
                    var city = addr.city || addr.town || addr.municipality || addr.village || '';
                    var region = addr.state || addr.province || '';
                    var country = addr.country || '';
                    var parts = [city, region, country].filter(Boolean);
                    input.value = parts.length ? parts.join(', ') : (lat.toFixed(4) + ', ' + lon.toFixed(4));
                })
                .catch(function () {
                    input.value = lat.toFixed(4) + ', ' + lon.toFixed(4);
                })
                .finally(function () {
                    btn.disabled = false;
                    btn.innerHTML = originalIcon;
                });
        }, function (error) {
            btn.disabled = false;
            btn.innerHTML = originalIcon;
            var msg = 'Unable to detect location.';
            if (error.code === error.PERMISSION_DENIED) msg = 'Location permission was denied.';
            alert(msg);
        });
    });
})();