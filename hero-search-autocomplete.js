// hero-search-autocomplete.js
//
// Title/name-only autocomplete for the hero search bars, backed by the real
// /api/search-events Firestore-backed endpoint
// (see api/search-events.js — GET /api/search-events?q=<term>).
//
// That endpoint already does substring matching across name/description/venue
// server-side, so we ask it for candidates and then filter+rank on the client
// down to NAME matches only, with basic typo tolerance (small edit-distance)
// so e.g. "consert" still surfaces "Concert Night".
//
// This intentionally does NOT touch script.js's existing Enter-key behavior
// (redirect to events-public-view.html?search=...) — it only takes over
// when a suggestion is actually open, via a capture-phase listener that runs
// before script.js's own keydown handler.
//
// FIXED: this used to only wire up the desktop navbar input (#heroSearch),
// so the mobile/tablet hero search box (#heroSearchTablet, visible whenever
// the navbar's own search is hidden below 767px / shown via the tablet
// media query) never got autocomplete, arrow-key handling, or the
// capture-phase Enter override at all. Wrapped the whole thing in
// initHeroSearch() with its own local state and called it once per input/
// list pair so both boxes work independently without stepping on each
// other's debounce timers, in-flight fetches, or open/highlighted state.

(function () {
    function initHeroSearch(inputId, listId) {
        const input = document.getElementById(inputId);
        const list = document.getElementById(listId);
        if (!input || !list) return; // guard: only runs on pages with this markup

        const MIN_CHARS = 2;
        const DEBOUNCE_MS = 220;
        const MAX_RESULTS = 6;

        let debounceTimer = null;
        let activeController = null; // AbortController for in-flight fetch
        let currentResults = [];     // currently-rendered suggestion objects
        let highlightedIndex = -1;

        // ---- text normalization + typo tolerance -----------------------------

        function normalize(str) {
            return (str || '')
                .toString()
                .toLowerCase()
                .normalize('NFD').replace(/[\u0300-\u036f]/g, ''); // strip accents
        }

        // Small, fast Levenshtein distance — fine at these string lengths
        // (event names, short search terms), no need for a library.
        function editDistance(a, b) {
            const m = a.length, n = b.length;
            if (m === 0) return n;
            if (n === 0) return m;

            let prev = new Array(n + 1);
            let curr = new Array(n + 1);
            for (let j = 0; j <= n; j++) prev[j] = j;

            for (let i = 1; i <= m; i++) {
                curr[0] = i;
                for (let j = 1; j <= n; j++) {
                    const cost = a[i - 1] === b[j - 1] ? 0 : 1;
                    curr[j] = Math.min(
                        prev[j] + 1,      // deletion
                        curr[j - 1] + 1,  // insertion
                        prev[j - 1] + cost // substitution
                    );
                }
                [prev, curr] = [curr, prev];
            }
            return prev[n];
        }

        // Returns a match "score" for how well `query` matches `name`, or null
        // if it doesn't match closely enough to show. Lower score = better.
        function scoreMatch(query, name) {
            const q = normalize(query);
            const n = normalize(name);
            if (!q) return null;

            if (n === q) return 0;                 // exact
            if (n.startsWith(q)) return 1;          // prefix match
            if (n.includes(q)) return 2;            // substring match

            // Typo-tolerant: compare the query against each word in the name,
            // and against a same-length window of the name, allowing small
            // edit distances that scale with query length.
            const maxDist = q.length <= 4 ? 1 : q.length <= 8 ? 2 : 3;
            const words = n.split(/\s+/);

            let best = Infinity;
            for (const w of words) {
                const d = editDistance(q, w.slice(0, q.length + maxDist));
                if (d < best) best = d;
            }
            if (best <= maxDist) return 3 + best;   // fuzzy match, worse as distance grows

            return null; // not a match
        }

        // ---- rendering ---------------------------------------------------------

        function formatDate(raw) {
            if (!raw) return '';
            // Firestore Timestamps serialized over JSON commonly arrive as
            // { _seconds, _nanoseconds } — handle that alongside plain strings/dates.
            let d;
            if (typeof raw === 'object' && raw !== null && '_seconds' in raw) {
                d = new Date(raw._seconds * 1000);
            } else {
                d = new Date(raw);
            }
            if (isNaN(d)) return typeof raw === 'string' ? raw : '';
            return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        }

        function closeList() {
            list.innerHTML = '';
            list.classList.remove('is-open');
            input.setAttribute('aria-expanded', 'false');
            currentResults = [];
            highlightedIndex = -1;
        }

        function renderList(results) {
            currentResults = results;
            highlightedIndex = -1;

            if (!results.length) {
                list.innerHTML = `<li class="hero__search-suggestions-empty">No matching events</li>`;
                list.classList.add('is-open');
                input.setAttribute('aria-expanded', 'true');
                return;
            }

            list.innerHTML = results.map((event, i) => `
                <li class="hero__search-suggestion" role="option" id="${listId}-suggestion-${i}" data-index="${i}">
                    <img class="hero__search-suggestion-img" src="${event.image || 'images/Gemini_Generated_Image_5uuaeh5uuaeh5uua (1).jpg'}" alt="" loading="lazy">
                    <span class="hero__search-suggestion-text">
                        <span class="hero__search-suggestion-name">${escapeHtml(event.name || 'Untitled event')}</span>
                        ${event.venue || event.date ? `<span class="hero__search-suggestion-meta">${[event.venue, formatDate(event.date)].filter(Boolean).join(' · ')}</span>` : ''}
                    </span>
                </li>
            `).join('');

            list.classList.add('is-open');
            input.setAttribute('aria-expanded', 'true');

            list.querySelectorAll('.hero__search-suggestion').forEach((li) => {
                li.addEventListener('mousedown', (e) => {
                    // mousedown (not click) fires before the input's blur handler
                    e.preventDefault();
                    const i = Number(li.dataset.index);
                    selectSuggestion(currentResults[i]);
                });
                li.addEventListener('mouseenter', () => {
                    setHighlight(Number(li.dataset.index));
                });
            });
        }

        function escapeHtml(str) {
            const div = document.createElement('div');
            div.textContent = str;
            return div.innerHTML;
        }

        function setHighlight(index) {
            const items = list.querySelectorAll('.hero__search-suggestion');
            items.forEach((el) => el.classList.remove('is-highlighted'));
            if (index >= 0 && index < items.length) {
                items[index].classList.add('is-highlighted');
                items[index].scrollIntoView({ block: 'nearest' });
                input.setAttribute('aria-activedescendant', `${listId}-suggestion-${index}`);
            } else {
                input.removeAttribute('aria-activedescendant');
            }
            highlightedIndex = index;
        }

        function selectSuggestion(event) {
            if (!event) return;
            closeList();
            input.value = event.name || '';
            if (event.detailsUrl) {
                window.location.href = event.detailsUrl;
            }
        }

        // ---- fetching ------------------------------------------------------------

        async function fetchAndRender(term) {
            if (activeController) activeController.abort();
            activeController = new AbortController();

            try {
                const res = await fetch(`/api/search-events?q=${encodeURIComponent(term)}`, {
                    signal: activeController.signal,
                });
                const data = await res.json();

                // The endpoint returns a plain array on success, or
                // { status: 'error', message } on failure.
                if (!Array.isArray(data)) {
                    closeList();
                    return;
                }

                // Only keep + rank NAME matches (endpoint itself also matches
                // description/venue, which we intentionally exclude here).
                const ranked = data
                    .map((event) => ({ event, score: scoreMatch(term, event.name || '') }))
                    .filter((r) => r.score !== null)
                    .sort((a, b) => a.score - b.score)
                    .slice(0, MAX_RESULTS)
                    .map((r) => r.event);

                renderList(ranked);
            } catch (err) {
                if (err.name === 'AbortError') return; // superseded by a newer request
                console.error('hero search autocomplete failed:', err);
                closeList();
            }
        }

        // ---- input handling --------------------------------------------------

        input.addEventListener('input', () => {
            const term = input.value.trim();

            clearTimeout(debounceTimer);

            if (term.length < MIN_CHARS) {
                closeList();
                return;
            }

            debounceTimer = setTimeout(() => {
                if (input.value.trim() === term) fetchAndRender(term);
            }, DEBOUNCE_MS);
        });

        input.addEventListener('blur', () => {
            // Slight delay so a suggestion's mousedown/click can still register
            setTimeout(closeList, 120);
        });

        input.addEventListener('focus', () => {
            if (input.value.trim().length >= MIN_CHARS && currentResults.length) {
                list.classList.add('is-open');
                input.setAttribute('aria-expanded', 'true');
            }
        });

        // Arrow keys + Escape only make sense while the list is open — these
        // don't conflict with script.js since it only listens for Enter.
        input.addEventListener('keydown', (e) => {
            if (!list.classList.contains('is-open') || !currentResults.length) return;

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setHighlight(Math.min(highlightedIndex + 1, currentResults.length - 1));
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setHighlight(Math.max(highlightedIndex - 1, 0));
            } else if (e.key === 'Escape') {
                closeList();
            }
        });

        // Capture-phase, attached on `document`, so this runs BEFORE script.js's
        // own bubble-phase Enter handler on the same input (which redirects to
        // events-public-view.html). Only takes over when a suggestion is
        // actually highlighted or available; otherwise script.js's normal
        // behavior proceeds untouched.
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' || e.target !== input) return;
            if (!list.classList.contains('is-open') || !currentResults.length) return;

            e.preventDefault();
            e.stopPropagation();

            const chosen = highlightedIndex >= 0 ? currentResults[highlightedIndex] : currentResults[0];
            selectSuggestion(chosen);
        }, true);

        document.addEventListener('click', (e) => {
            if (e.target !== input && !list.contains(e.target)) closeList();
        });
    }

    // Desktop navbar search bar
    initHeroSearch('heroSearch', 'heroSearchSuggestions');
    // Mobile/tablet hero search bar
    initHeroSearch('heroSearchTablet', 'heroSearchTabletSuggestions');
})();