import { auth, db } from './firebase-config.js';
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

const signedInAs = document.getElementById('signedInAs');
const goToDashboard = document.getElementById('goToDashboard');
const logoutLink = document.getElementById('logoutLink');

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        // Not signed in at all — nothing to be "not authorized" for,
        // send them to login instead.
        window.location.href = "login.html";
        return;
    }

    signedInAs.textContent = `Signed in as ${user.email}`;
    signedInAs.style.display = 'block';

    // Point "go to my dashboard" at wherever this account actually belongs,
    // rather than assuming attendee.
    try {
        const userDocSnap = await getDoc(doc(db, "users", user.uid));
        const role = userDocSnap.exists() ? userDocSnap.data().role : null;

        if (role === 'staff') {
            goToDashboard.href = "staff-scanner.html";
        } else if (role === 'admin') {
            // Shouldn't normally land here as an admin, but just in case
            goToDashboard.href = "admin-dashboard.html";
        } else {
            goToDashboard.href = "user-dashboard.html";
        }
    } catch (err) {
        // Fall back to the default href already in the HTML (user-dashboard.html)
        console.error('not-authorized.js: could not resolve role', err);
    }
});

logoutLink.addEventListener('click', async (e) => {
    e.preventDefault();
    await signOut(auth);
    window.location.href = "login.html";
});