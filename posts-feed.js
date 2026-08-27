import {
    db,
    collection,
    query,
    where,
    orderBy,
    limit,
    getDocs
} from "./firebase-config.js";

const grid = document.getElementById("newsFeedGrid");

// How many posts to show on the dashboard. This is a preview, not the
// full archive — bump this or add pagination later if you build a
// dedicated "all announcements" page.
const FEED_LIMIT = 6;

function formatDate(dateStr) {
    if (!dateStr) return "";
    const date = new Date(dateStr + "T00:00:00");
    if (isNaN(date)) return "";
    return date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric"
    });
}

function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str ?? "";
    return div.innerHTML;
}

function cardHTML(post) {
    return `
        <article class="news-feed__card">
            <div class="news-feed__card-top">
                <span class="news-feed__badge">${escapeHtml(post.category)}</span>
                <span class="news-feed__date">${formatDate(post.date)}</span>
            </div>
            <h3 class="news-feed__title">${escapeHtml(post.title)}</h3>
            <p class="news-feed__excerpt">${escapeHtml(post.excerpt)}</p>
            <div class="news-feed__author"><i class="fa-solid fa-user"></i> ${escapeHtml(post.author)}</div>
        </article>
    `;
}

async function loadPosts() {
    if (!grid) return;

    try {
        const postsRef = collection(db, "posts");

        // firestore.rules only allows a public LIST query on /posts when
        // it's filtered to status == 'published' (an unfiltered list is
        // admin-only) — see the /posts match block. Do not remove the
        // where() clause, or every visitor's read gets rejected.
        //
        // NOTE: this where() + orderBy() combo on different fields needs
        // a composite index. If this throws a "the query requires an
        // index" error the first time it runs, open the link included in
        // that console error (or add it manually in Firebase Console →
        // Firestore → Indexes: posts, status ASC + date DESC).
        const postsQuery = query(
            postsRef,
            where("status", "==", "published"),
            orderBy("date", "desc"),
            limit(FEED_LIMIT)
        );

        const snapshot = await getDocs(postsQuery);

        if (snapshot.empty) {
            grid.innerHTML = `<p class="news-feed__empty">No announcements yet — check back soon.</p>`;
            return;
        }

        const posts = snapshot.docs.map((docSnap) => docSnap.data());
        grid.innerHTML = posts.map(cardHTML).join("");
    } catch (err) {
        console.error("Failed to load posts:", err);
        grid.innerHTML = `<p class="news-feed__empty">Unable to load announcements right now.</p>`;
    }
}

loadPosts();