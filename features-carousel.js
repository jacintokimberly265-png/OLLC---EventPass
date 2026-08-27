// Features carousel (dashboard home).
// Dots + native touch/trackpad swipe drive a scroll-snap track. On desktop
// (no touch, no horizontal trackpad), two extra input paths are wired up so
// it still "moves forward" the way a touch carousel does:
//   1. Mouse wheel over the carousel is redirected into horizontal scroll.
//   2. Click-and-drag (mouse) pans the track like a touch swipe.
(function () {
    var track = document.getElementById('featuresTrack');
    var dotsWrap = document.getElementById('featuresDots');
    if (!track || !dotsWrap) return;

    var cards = Array.prototype.slice.call(track.children);
    if (cards.length === 0) return;

    // Returns how far the track can actually scroll. On viewports where
    // more than one card fits (tablet/desktop), this is LESS than
    // (cards.length - 1) * cardStep, so dot position/click targets must be
    // based on this real range — not a fixed per-card step — or the last
    // dot(s) become unreachable and clicking them stalls before the final
    // card reaches the start edge.
    function maxScroll() {
        return track.scrollWidth - track.clientWidth;
    }

    // Build one dot per card. Clicking a dot scrolls to that dot's
    // proportional position within the real scrollable range, so the last
    // dot always lands at true max scroll (last card fully in view) instead
    // of stopping short.
    cards.forEach(function (_, i) {
        var dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'features__dot';
        dot.setAttribute('aria-label', 'Go to feature ' + (i + 1));
        dot.addEventListener('click', function () {
            var max = maxScroll();
            var target = (max <= 0 || cards.length === 1)
                ? 0
                : (i / (cards.length - 1)) * max;
            track.scrollTo({ left: target, behavior: 'smooth' });
        });
        dotsWrap.appendChild(dot);
    });
    var dots = Array.prototype.slice.call(dotsWrap.children);

    function updateUI() {
        var max = maxScroll();
        var activeIndex;
        if (max <= 0 || cards.length === 1) {
            activeIndex = 0;
        } else {
            // Map current scroll position proportionally across all dots,
            // rather than assuming one card-width = one dot step.
            activeIndex = Math.round((track.scrollLeft / max) * (cards.length - 1));
        }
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
    window.addEventListener('resize', updateUI);
    updateUI();
})();