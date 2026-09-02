// Keeps the mobile bottom tab bar's "active" highlight in sync with
// whichever same-page section (#home / #features) is currently selected.
// The markup hardcodes Home as active by default, so without this the
// highlight never moves when Features (or Home again) is tapped.
document.addEventListener('DOMContentLoaded', function () {
    var links = document.querySelectorAll('.bottom-nav__link');
    if (!links.length) return;

    function hashOf(link) {
        var href = link.getAttribute('href') || '';
        var i = href.indexOf('#');
        return i === -1 ? null : href.slice(i); // e.g. "#features"
    }

    function setActive(hash) {
        var target = hash && hash !== '#' ? hash : '#home';
        links.forEach(function (link) {
            var linkHash = hashOf(link);
            if (linkHash === null) return; // links to other pages (e.g. Events) are left alone
            link.classList.toggle('active', linkHash === target);
        });
    }

    // Set the correct tab active on initial load (handles direct links
    // like index.html#features, and plain index.html/#home).
    setActive(window.location.hash);

    // Give instant feedback the moment a same-page tab is tapped, rather
    // than waiting on the browser's hashchange/scroll timing.
    links.forEach(function (link) {
        link.addEventListener('click', function () {
            var linkHash = hashOf(link);
            if (linkHash !== null) {
                setActive(linkHash);
            }
            // Links to other pages (Events -> login.html) navigate away
            // normally; the new page starts with its own default state.
        });
    });

    // Stay in sync if the hash changes some other way (back/forward
    // buttons, manual URL edits, etc.).
    window.addEventListener('hashchange', function () {
        setActive(window.location.hash);
    });
});