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

// Posts are body-only now (no title/category) — this is what shows on
// cards/ticker instead of a headline.
const PREVIEW_LENGTH = 140;
const TICKER_PREVIEW_LENGTH = 60;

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

function preview(content, maxLength) {
    const clean = (content || "").trim();
    return clean.length > maxLength ? clean.slice(0, maxLength).trimEnd() + "…" : clean;
}

// ---- New-announcement tracking ----
// The ticker should only ever announce posts published after a visitor's
// *first* visit — not replay the whole existing backlog to brand-new
// users, and not re-announce anything already shown. So instead of a
// growing "seen" set, this tracks a single "last announced post" pointer:
// anything newer than that (i.e. appears before it in the desc-sorted
// list) is new; anything at or before it has already been accounted for.
// A first-time visitor (no pointer yet) just has the pointer silently
// set to the current newest post — nothing in the existing backlog gets
// announced, only whatever gets published from here on. localStorage
// (not sessionStorage) so this persists across browser sessions, not
// just the current tab. The Announcements page itself is unaffected —
// it always shows the full history regardless of this pointer.
const LAST_ANNOUNCED_KEY = "ollc_lastAnnouncedId";

function getLastAnnouncedId() {
    try {
        return localStorage.getItem(LAST_ANNOUNCED_KEY);
    } catch (_) {
        return null;
    }
}

function setLastAnnouncedId(id) {
    try {
        localStorage.setItem(LAST_ANNOUNCED_KEY, id);
    } catch (_) {
        /* localStorage unavailable (e.g. private mode) — the ticker will
           just re-announce on next load, which is a reasonable fallback */
    }
}

function cardHTML(post) {
    return `
        <article class="news-feed__card">
            <div class="news-feed__card-top">
                <span class="news-feed__badge"><i class="fa-solid fa-circle-check"></i> Official</span>
                <span class="news-feed__date">${formatDate(post.date)}</span>
            </div>
            <p class="news-feed__excerpt">${escapeHtml(preview(post.content, PREVIEW_LENGTH))}</p>
            <div class="news-feed__author"><i class="fa-solid fa-shield-halved"></i> OLLC EventPass</div>
        </article>
    `;
}

function tickerItemHTML(post) {
    return `<span class="announce-ticker__item">${escapeHtml(preview(post.content, TICKER_PREVIEW_LENGTH))}</span>`;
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

// When there's a real announcement, the glass pill shows the scrolling
// content(s), plays through the marquee loop exactly twice, then fades
// away (background + text together) leaving just the megaphone badge —
// the cards below already carry the actual announcements after that.
// Forcing the animation via inline style (rather than a CSS iteration-
// count class) guarantees it restarts cleanly from 0, and animationend
// only fires once a *finite* iteration-count run completes, which is
// exactly the "after two loops" signal we need.
function playTickerTwiceThenCollapse(ticker, track) {
    track.style.animation = "none";
    void track.offsetWidth; // force reflow so the animation restarts from scratch
    track.style.animation = "announce-ticker-scroll 22s linear 2";

    track.addEventListener(
        "animationend",
        () => {
            ticker.classList.add("announce-ticker--loaded");
            ticker.classList.add("announce-ticker--has-posts");
        },
        { once: true }
    );
}

async function loadPosts() {
    const track = document.getElementById("announceTickerTrack");
    const ticker = document.getElementById("announceTicker");
    if (!grid && !track) return;

    try {
        const postsRef = collection(db, "posts");

        // firestore.rules only allows a public LIST query on /posts when
        // it's filtered to status == 'published' (an unfiltered list is
        // admin/staff-only) — see the /posts match block. Do not remove
        // the where() clause, or every visitor's read gets rejected.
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
        const posts = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));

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

        // Ticker only ever announces posts published after the visitor's
        // last visit (see LAST_ANNOUNCED_KEY above) — old announcements
        // stay visible in the "Latest Announcements" cards below and on
        // the full Announcements page, but never scroll through the
        // ticker again, and a first-time visitor doesn't get the whole
        // backlog announced either.
        if (posts.length === 0) {
            // Nothing in Firestore at all — show the empty-state text,
            // not the default "Loading…" placeholder forever.
            renderTicker([]);
            if (ticker) ticker.classList.add("announce-ticker--loaded");
        } else {
            const lastAnnouncedId = getLastAnnouncedId();

            let newPosts;
            if (lastAnnouncedId === null) {
                // Brand-new visitor — don't retroactively announce the
                // existing backlog. Just establish the baseline below so
                // only posts published from here on ever count as new.
                newPosts = [];
            } else {
                const baselineIndex = posts.findIndex((p) => p.id === lastAnnouncedId);
                // If the old baseline post fell off the fetched page
                // (e.g. more than FEED_LIMIT posts published since last
                // visit), treat everything currently fetched as new
                // rather than silently announcing nothing.
                newPosts = baselineIndex === -1 ? posts : posts.slice(0, baselineIndex);
            }

            if (newPosts.length > 0) {
                renderTicker(newPosts);
                if (ticker && track) playTickerTwiceThenCollapse(ticker, track);
            } else {
                // Nothing new since last visit — skip the scrolling intro
                // entirely and go straight to the collapsed, icon-only state.
                if (ticker) {
                    ticker.classList.add("announce-ticker--loaded");
                    ticker.classList.add("announce-ticker--has-posts");
                }
            }

            // Advance the baseline to the current newest post either way,
            // so "new" keeps meaning "since last visit" going forward.
            setLastAnnouncedId(posts[0].id);
        }
    } catch (err) {
        console.error("Failed to load posts:", err);
        if (grid) grid.innerHTML = `<p class="news-feed__empty">Unable to load announcements right now.</p>`;
        if (track) track.innerHTML = `<span class="announce-ticker__item">Unable to load announcements.</span>`;
        if (ticker) ticker.classList.add("announce-ticker--loaded");
    }
}

loadPosts();