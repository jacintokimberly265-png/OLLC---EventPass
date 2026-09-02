// Features carousel (dashboard home).
// One dot per card, one scroll-snap step per card, always — on every
// breakpoint. Native touch/trackpad swipe plus two desktop input paths
// (mouse wheel, click-drag) drive a scroll-snap track.
//
// Why the spacer: when more than one card fits on screen (tablet/desktop),
// the track naturally runs out of scroll room before the last card(s) can
// reach the start position — e.g. 3 cards visible out of 5 only leaves
// room to scroll 2 card-widths, not 4. That mismatch is what caused dots
// to desync from swipes. Fix: pad the end of the track with an invisible
// spacer sized to (visible width - one card), so there's always exactly
// (cards.length - 1) card-widths of scroll room, no matter how many cards
// are visible at once. Then "one dot = one card = one scroll step" holds
// everywhere.
(function () {
    var track = document.getElementById('featuresTrack');
    var dotsWrap = document.getElementById('featuresDots');
    if (!track || !dotsWrap) return;

    var cards = Array.prototype.slice.call(track.children);
    if (cards.length === 0) return;

    // Spacer element that stretches the track's scrollable width so every
    // card, including the last ones, can be scrolled to the start edge.
    // Only matters on tablet/mobile — hidden via CSS on desktop, where the
    // track becomes a static grid instead of a scroller.
    var spacer = document.createElement('div');
    spacer.className = 'features__spacer';
    spacer.setAttribute('aria-hidden', 'true');
    spacer.style.flex = '0 0 auto';
    spacer.style.height = '1px';
    spacer.style.scrollSnapAlign = 'none';
    track.appendChild(spacer);

    function cardStep() {
        return cards[0].getBoundingClientRect().width + 20; // card width + track gap
    }

    // spacerWidth = clientWidth - step makes scrollWidth work out to
    // exactly N*step, so maxScroll = scrollWidth - clientWidth =
    // (N-1)*step — one clean step per card, every time.
    function updateSpacer() {
        var step = cardStep();
        var width = track.clientWidth - step;
        spacer.style.width = Math.max(0, width) + 'px';
    }

    // Build exactly one dot per card, fixed — never recalculated per
    // breakpoint, so dot count always equals card count.
    var dots = cards.map(function (_, i) {
        var dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'features__dot';
        dot.setAttribute('aria-label', 'Go to feature ' + (i + 1));
        dot.addEventListener('click', function () {
            track.scrollTo({ left: i * cardStep(), behavior: 'smooth' });
        });
        dotsWrap.appendChild(dot);
        return dot;
    });

    function updateUI() {
        var step = cardStep();
        var activeIndex = step > 0 ? Math.round(track.scrollLeft / step) : 0;
        activeIndex = Math.max(0, Math.min(activeIndex, dots.length - 1));
        dots.forEach(function (dot, i) {
            dot.classList.toggle('is-active', i === activeIndex);
        });
    }

    // ---- Desktop: mouse wheel scrolls the carousel horizontally ----
    track.addEventListener('wheel', function (e) {
        // Only take over vertical wheel input — let real horizontal
        // trackpad gestures pass through untouched.
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        e.preventDefault();
        track.scrollLeft += e.deltaY;
    }, { passive: false });

    // ---- Desktop: click-and-drag to pan, like a touch swipe ----
    var isDragging = false;
    var dragStartX = 0;
    var scrollStartX = 0;

    track.addEventListener('mousedown', function (e) {
        isDragging = true;
        track.classList.add('is-dragging');
        dragStartX = e.pageX;
        scrollStartX = track.scrollLeft;
    });

    window.addEventListener('mousemove', function (e) {
        if (!isDragging) return;
        e.preventDefault();
        track.scrollLeft = scrollStartX - (e.pageX - dragStartX);
    });

    function endDrag() {
        isDragging = false;
        track.classList.remove('is-dragging');
    }
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('mouseleave', endDrag);

    track.addEventListener('scroll', updateUI);
    window.addEventListener('resize', function () {
        updateSpacer();
        updateUI();
    });

    // ---- Initial layout ----
    // Run once immediately (covers the common case), and again after the
    // full page load (covers late-loading fonts/icons — e.g. Font Awesome —
    // that can shift the measured card width after the first pass, and
    // guards against the browser restoring a non-zero scrollLeft on this
    // track from a previous visit/reload, which otherwise desyncs the
    // active dot from where the carousel visually starts).
    function initLayout() {
        track.scrollLeft = 0;
        updateSpacer();
        updateUI();
    }

    initLayout();
    window.addEventListener('load', initLayout);

    // ---- Desktop: collapsible grid with a "View all" toggle ----
    // CSS only applies this visually above 900px (see .features__track--
    // collapsed .feature-card--extra in style.css) — on tablet/mobile the
    // --extra class has no effect, so the carousel above still shows all
    // cards via swipe regardless of this.
    var COLLAPSED_LIMIT = 3;
    var viewAllBtn = document.getElementById('featuresViewAllBtn');

    cards.forEach(function (card, i) {
        if (i >= COLLAPSED_LIMIT) card.classList.add('feature-card--extra');
    });
    track.classList.add('features__track--collapsed');

    if (viewAllBtn) {
        viewAllBtn.addEventListener('click', function () {
            track.classList.toggle('features__track--collapsed');
            var collapsed = track.classList.contains('features__track--collapsed');
            viewAllBtn.classList.toggle('is-open', !collapsed);
            viewAllBtn.innerHTML = (collapsed ? 'View all' : 'Show less') +
                ' <i class="fa-solid fa-chevron-down"></i>';
        });
    }
})();