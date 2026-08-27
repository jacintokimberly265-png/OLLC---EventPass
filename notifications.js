// notifications.js
//
// Shared notification-bell logic for every logged-in page (User
// Dashboard, My Tickets, Browse Events). This used to live only inside
// user-dashboard.js — pulled out here so all pages share one
// implementation instead of three copies drifting out of sync.
//
// Usage: once a page has `user` (from onAuthStateChanged) and `userData`
// (the user's Firestore doc, for reading last_notif_seen_at), call:
//
//   import { initNotifications } from './notifications.js';
//   initNotifications(user, userData);
//
// Requires the page's HTML to include the same notif-bell markup used
// on user-dashboard.html — #notifBell, #notifBadge, #notifDropdown,
// #notifList — inside a `.dashboard__topbar-right` block. If those
// elements aren't present, this quietly does nothing.

import {
    db,
    doc,
    updateDoc,
    collectionGroup,
    query,
    where,
    orderBy,
    limit,
    getDocs,
    serverTimestamp
} from './firebase-config.js';

export function initNotifications(user, userData) {
    const notifBell = document.getElementById('notifBell');
    const notifBadge = document.getElementById('notifBadge');
    const notifDropdown = document.getElementById('notifDropdown');
    const notifList = document.getElementById('notifList');

    if (!notifBell || !notifBadge || !notifDropdown || !notifList) return;

    loadNotifications(user, userData, notifBadge, notifList);

    notifBell.addEventListener('click', async (e) => {
        e.stopPropagation();
        const isOpen = notifDropdown.style.display === 'block';
        notifDropdown.style.display = isOpen ? 'none' : 'block';

        if (!isOpen && notifBadge.style.display !== 'none') {
            notifBadge.style.display = 'none';
            try {
                await updateDoc(doc(db, "users", user.uid), {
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
}

async function loadNotifications(user, userData, notifBadge, notifList) {
    try {
        const ticketsRef = collectionGroup(db, "tickets");
        const q = query(
            ticketsRef,
            where("uid", "==", user.uid),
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

        const lastSeen = userData && userData.last_notif_seen_at && userData.last_notif_seen_at.toDate
            ? userData.last_notif_seen_at.toDate() : null;
        const hasUnread = latestAt && (!lastSeen || latestAt > lastSeen);
        notifBadge.style.display = hasUnread ? 'block' : 'none';
    } catch (err) {
        console.error("Failed to load notifications:", err);
        notifList.innerHTML = '<div style="padding:16px 14px; font-size:13px; color:var(--text-faint);">Couldn\'t load notifications.</div>';
    }
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str || '';
    return div.innerHTML;
}