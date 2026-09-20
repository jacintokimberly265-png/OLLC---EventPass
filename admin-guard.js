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
//
// To avoid the name flashing "Admin" for a moment on every page load
// while Firebase Auth + Firestore resolve, also drop this tiny inline
// script right after the adminNameLabel element in each page's HTML:
//
//   <script>
//     (function () {
//       var cached = sessionStorage.getItem('adminDisplayName');
//       if (cached) document.getElementById('adminNameLabel').textContent = cached;
//     })();
//   </script>
//
// That just paints the last-known name instantly from sessionStorage
// (client-side only, no secrets, cleared when the tab closes) — the
// real auth/role check below still always runs and can override it.

import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

export function protectAdminPage(onReady) {
    const cachedDisplayName = sessionStorage.getItem('adminDisplayName');
    const label = document.getElementById('adminNameLabel');
    if (label && cachedDisplayName) {
        label.textContent = cachedDisplayName;
    }

    onAuthStateChanged(auth, async (user) => {
        if (!user) {
            sessionStorage.removeItem('adminDisplayName');
            window.location.href = "login.html";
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
            // login.html, that implies they need to log in
            // again, which isn't true and will be confusing.
            sessionStorage.removeItem('adminDisplayName');
            window.location.href = "not-authorized.html";
            return;
        }

        // Require the 6-digit code for THIS sign-in session. verify-otp.js
        // (server) stamps the otpAuthTime claim, and the client refreshes
        // its token after verifying so the claim is present here.
        const tokenResult = await user.getIdTokenResult();
        const claims = tokenResult.claims;
        if (claims.otpAuthTime == null || claims.otpAuthTime !== claims.auth_time) {
            window.location.href = "verify-otp.html";
            return;
        }

        const userData = userDocSnap.data();
        const displayName = user.email;

        // Cache for instant paint on the next page navigation.
        sessionStorage.setItem('adminDisplayName', displayName);

        const label = document.getElementById('adminNameLabel');
        if (label) label.textContent = displayName;

        onReady?.(userData, user.uid);
    });

    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            sessionStorage.removeItem('adminDisplayName');
            await signOut(auth);
            window.location.href = "login.html";
        });
    }
}