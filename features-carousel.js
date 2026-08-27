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

    var dots = [];

    // Distance of one real scroll step: one card's width + the track gap.
    function cardStep() {
        return cards[0].getBoundingClientRect().width + 20;
    }

    // How far the track can actually scroll.
    function maxScroll() {
        return track.scrollWidth - track.clientWidth;
    }

    // How many distinct "pages" exist right now. This is NOT cards.length —
    // when more than one card fits on screen (tablet/desktop), fewer scroll
    // steps exist than there are cards, so dots must match steps, not cards,
    // or one swipe (one card step) skips past multiple dots.
    function stepCount() {
        var max = maxScroll();
        var step = cardStep();
        if (max <= 0 || step <= 0) return 1;
        return Math.round(max / step) + 1;
    }

    // Rebuild the dots to match the current step count. Called on resize
    // too, since how many cards fit (and therefore how many steps exist)
    // changes between mobile/tablet/desktop.
    function rebuildDots() {
        var count = stepCount();
        if (dots.length === count) return; // already correct, avoid flicker

        dotsWrap.innerHTML = '';
        dots = [];
        for (var i = 0; i < count; i++) {
            (function (i) {
                var dot = document.createElement('button');
                dot.type = 'button';
                dot.className = 'features__dot';
                dot.setAttribute('aria-label', 'Go to feature ' + (i + 1));
                dot.addEventListener('click', function () {
                    var target = Math.min(i * cardStep(), maxScroll());
                    track.scrollTo({ left: target, behavior: 'smooth' });
                });
                dotsWrap.appendChild(dot);
                dots.push(dot);
            })(i);
        }
    }

    function updateUI() {
        rebuildDots();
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
    window.addEventListener('resize', updateUI);
    updateUI();
})();