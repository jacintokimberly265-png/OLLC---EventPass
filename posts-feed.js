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

function tickerItemHTML(post) {
    return `<span class="announce-ticker__item">${escapeHtml(post.title)}</span>`;
}

// The ticker (#announceTickerTrack) was markup-only before this — no
// script ever populated it, so it sat on its "Loading announcements…"
// placeholder forever. Reuses the same posts already fetched for the
// grid instead of a second Firestore read. The item list is duplicated
// once so a CSS marquee animation (already defined in style.css for
// .announce-ticker__track) can loop seamlessly without a visible jump.
function renderTicker(posts) {
    const track = document.getElementById("announceTickerTrack");
    if (!track) return;

    if (posts.length === 0) {
        track.innerHTML = `<span class="announce-ticker__item">No announcements yet.</span>`;
        return;
    }

    const itemsHtml = posts.map(tickerItemHTML).join("");
    track.innerHTML = itemsHtml + itemsHtml;
}

async function loadPosts() {
    const track = document.getElementById("announceTickerTrack");
    const ticker = document.getElementById("announceTicker");
    if (!grid && !track) return;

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
        const posts = snapshot.docs.map((docSnap) => docSnap.data());

        if (grid) {
            // The empty state used to render "No announcements yet — check
            // back soon." here, but that's now redundant: the ticker next
            // to the "Latest Announcements" heading already says as much.
            // Leave the grid blank in that case; still show a message if
            // the fetch actually fails (see catch below).
            grid.innerHTML = posts.length === 0
                ? ""
                : posts.map(cardHTML).join("");
        }

        renderTicker(posts);

        // Once there are real announcements, the ticker's text is
        // redundant with the cards now filling the grid below — collapse
        // it down to just the megaphone badge (see .announce-ticker--has-posts
        // in style.css) instead of leaving a text pill next to the heading.
        if (ticker && posts.length > 0) {
            ticker.classList.add("announce-ticker--has-posts");
        }
    } catch (err) {
        console.error("Failed to load posts:", err);
        if (grid) grid.innerHTML = `<p class="news-feed__empty">Unable to load announcements right now.</p>`;
        if (track) track.innerHTML = `<span class="announce-ticker__item">Unable to load announcements.</span>`;
    } finally {
        // The ticker's dark background is a "still loading" cue. Once the
        // fetch has settled — whether it found posts, found none, or
        // failed — mark it done so the CSS transition on .announce-ticker
        // (see style.css) fades the tint out over ~1.8s instead of the
        // background just vanishing the instant the DOM updates.
        if (ticker) ticker.classList.add("announce-ticker--loaded");
    }
}

loadPosts();