// admin-guard.js
//
// Shared auth + role check for every admin-only page. Import this
// instead of duplicating onAuthStateChanged + role lookup per page.
//
// Usage in a page's own script:
//
//   import { protectAdminPage } from "./admin-guard.js";
//
//   protectAdminPage((userData) => {
//       // page-specific logic goes here, runs only once the
//       // visitor is confirmed to be a signed-in admin
//   });
//
// Requires the page's HTML to have:
//   - an element with id="adminNameLabel" (optional — filled in if present)
//   - a button with id="logoutBtn" (optional — wired up if present)

import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

export function protectAdminPage(onReady) {
    onAuthStateChanged(auth, async (user) => {
        if (!user) {
            window.location.href = "admin-login.html";
            return;
        }

        let userDocSnap;
        try {
            userDocSnap = await getDoc(doc(db, "users", user.uid));
        } catch (err) {
            console.error("admin-guard: failed to load user doc", err);
            window.location.href = "not-authorized.html";
            return;
        }

        if (!userDocSnap.exists() || userDocSnap.data().role !== 'admin') {
            // Signed in but not an admin — don't send them back to
            // admin-login.html, that implies they need to log in
            // again, which isn't true and will be confusing.
            window.location.href = "not-authorized.html";
            return;
        }

        const userData = userDocSnap.data();

        const label = document.getElementById('adminNameLabel');
        if (label) label.textContent = user.email.split('@')[0];

        onReady?.(userData);
    });

    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            await signOut(auth);
            window.location.href = "admin-login.html";
        });
    }
}