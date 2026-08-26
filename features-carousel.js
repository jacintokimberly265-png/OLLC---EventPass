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

    // Build one dot per card
    cards.forEach(function (_, i) {
        var dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'features__dot';
        dot.setAttribute('aria-label', 'Go to feature ' + (i + 1));
        dot.addEventListener('click', function () {
            cards[i].scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
        });
        dotsWrap.appendChild(dot);
    });
    var dots = Array.prototype.slice.call(dotsWrap.children);

    function cardStep() {
        // card width + the track's gap (20px)
        return cards[0].getBoundingClientRect().width + 20;
    }

    function updateUI() {
        // Highlight the dot for whichever card is closest to the left edge
        var activeIndex = Math.round(track.scrollLeft / cardStep());
        dots.forEach(function (dot, i) {
            dot.classList.toggle('is-active', i === Math.min(activeIndex, dots.length - 1));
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