// Features carousel (dashboard home) — arrow buttons + dots drive a
// native scroll-snap track, so it also works with touch/trackpad swipe
// without any extra code.
(function () {
    var track = document.getElementById('featuresTrack');
    var prevBtn = document.getElementById('featuresPrev');
    var nextBtn = document.getElementById('featuresNext');
    var dotsWrap = document.getElementById('featuresDots');
    if (!track || !prevBtn || !nextBtn || !dotsWrap) return;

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
        var maxScroll = track.scrollWidth - track.clientWidth - 1;
        prevBtn.disabled = track.scrollLeft <= 0;
        nextBtn.disabled = track.scrollLeft >= maxScroll;

        // Highlight the dot for whichever card is closest to the left edge
        var activeIndex = Math.round(track.scrollLeft / cardStep());
        dots.forEach(function (dot, i) {
            dot.classList.toggle('is-active', i === Math.min(activeIndex, dots.length - 1));
        });
    }

    prevBtn.addEventListener('click', function () {
        track.scrollBy({ left: -cardStep(), behavior: 'smooth' });
    });
    nextBtn.addEventListener('click', function () {
        track.scrollBy({ left: cardStep(), behavior: 'smooth' });
    });

    track.addEventListener('scroll', updateUI);
    window.addEventListener('resize', updateUI);
    updateUI();
})();