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

    updateSpacer();
    updateUI();

    // ---- Bounce-in reveal ----
    // Whenever a card scrolls into view (via the vertical slider, wheel,
    // click-drag, or a swipe), it plays a little elastic overshoot rather
    // than just appearing — matching the reference demo. The observer's
    // first callback reports every card's *initial* state, which we skip
    // so nothing bounces on page load; only actual reveals after that
    // count.
    if ('IntersectionObserver' in window) {
        var firstIOCallback = true;
        var io = new IntersectionObserver(function (entries) {
            if (firstIOCallback) {
                firstIOCallback = false;
                return;
            }
            entries.forEach(function (entry) {
                if (!entry.isIntersecting) return;
                var card = entry.target;
                card.classList.remove('feature-card--bounce');
                void card.offsetWidth; // restart the animation even if it's still mid-play
                card.classList.add('feature-card--bounce');
            });
        }, { root: track, threshold: 0.6 });

        cards.forEach(function (card) { io.observe(card); });

        track.addEventListener('animationend', function (e) {
            if (e.target.classList && e.target.classList.contains('feature-card--bounce')) {
                e.target.classList.remove('feature-card--bounce');
            }
        });
    }

    // ---- Desktop/tablet: vertical slider scrubs the track horizontally ----
    // Thumb near the BOTTOM of the track = start of the cards (Discover
    // Events, Easy Registration, Smart Entry). Dragging the thumb UP
    // reveals the end of the row (Payment Method, AI Features). So the
    // thumb's vertical position is inverted relative to scrollLeft:
    // top of track -> max scroll, bottom of track -> scrollLeft 0.
    var vslider = document.getElementById('featuresVSlider');
    var vthumb = document.getElementById('featuresVSliderThumb');

    if (vslider && vthumb) {
        var vDragging = false;

        function maxThumbTravel() {
            return Math.max(0, vslider.clientHeight - vthumb.offsetHeight);
        }

        function maxTrackScroll() {
            return Math.max(0, track.scrollWidth - track.clientWidth);
        }

        function clamp(n, min, max) {
            return Math.max(min, Math.min(max, n));
        }

        // scrollLeft -> thumb top (inverted: scrollLeft 0 => thumb at bottom)
        function setThumbFromScroll() {
            var maxScroll = maxTrackScroll();
            var scrollPercent = maxScroll > 0 ? track.scrollLeft / maxScroll : 0;
            var travel = maxThumbTravel();
            var top = (1 - scrollPercent) * travel;
            vthumb.style.top = top + 'px';
            vthumb.setAttribute('aria-valuenow', Math.round(scrollPercent * 100));
        }

        // thumb top -> scrollLeft (inverted: top of track => max scroll)
        function setScrollFromThumbTop(top) {
            var travel = maxThumbTravel();
            var thumbPercent = travel > 0 ? top / travel : 0;
            var scrollPercent = 1 - thumbPercent;
            track.scrollLeft = scrollPercent * maxTrackScroll();
        }

        function pointerToThumbTop(e) {
            var rect = vslider.getBoundingClientRect();
            return clamp(e.clientY - rect.top - vthumb.offsetHeight / 2, 0, maxThumbTravel());
        }

        vthumb.addEventListener('pointerdown', function (e) {
            vDragging = true;
            vslider.classList.add('is-dragging');
            track.classList.add('is-dragging'); // scroll-behavior: auto, so it tracks the thumb 1:1 instead of easing
            vthumb.setPointerCapture(e.pointerId);
            e.preventDefault();
        });

        vthumb.addEventListener('pointermove', function (e) {
            if (!vDragging) return;
            var top = pointerToThumbTop(e);
            vthumb.style.top = top + 'px';
            setScrollFromThumbTop(top);
        });

        function endVDrag() {
            vDragging = false;
            vslider.classList.remove('is-dragging');
            track.classList.remove('is-dragging');
        }
        vthumb.addEventListener('pointerup', endVDrag);
        vthumb.addEventListener('pointercancel', endVDrag);

        // Click/tap anywhere else on the track jumps the thumb there too.
        vslider.addEventListener('pointerdown', function (e) {
            if (e.target === vthumb) return;
            var top = pointerToThumbTop(e);
            vthumb.style.top = top + 'px';
            setScrollFromThumbTop(top);
        });

        // Keyboard support: Up/Right reveals later cards, Down/Left earlier.
        vthumb.addEventListener('keydown', function (e) {
            var maxScroll = maxTrackScroll();
            var scrollPercent = maxScroll > 0 ? track.scrollLeft / maxScroll : 0;
            var stepPercent = 0.1;
            if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
                track.scrollLeft = clamp(scrollPercent + stepPercent, 0, 1) * maxScroll;
                setThumbFromScroll();
                e.preventDefault();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
                track.scrollLeft = clamp(scrollPercent - stepPercent, 0, 1) * maxScroll;
                setThumbFromScroll();
                e.preventDefault();
            }
        });

        track.addEventListener('scroll', setThumbFromScroll);
        window.addEventListener('resize', setThumbFromScroll);
        setThumbFromScroll();
    }
})();