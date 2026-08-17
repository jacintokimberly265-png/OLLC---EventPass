import { protectAdminPage } from "./admin-guard.js";

// Auth + admin role check now lives in admin-guard.js, shared across
// every admin page (this one, events.js, and future admin pages).
// It fills in #adminNameLabel and wires up #logoutBtn automatically
// if those elements exist on the page.
protectAdminPage((userData) => {
    initAdminDashboard(userData);
});

function initAdminDashboard(userData) {
    // your dashboard rendering logic goes here
}