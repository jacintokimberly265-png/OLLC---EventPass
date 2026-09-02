// Keeps the mobile bottom tab bar's "active" highlight in sync with
// whichever same-page section (#home / #features) is currently selected.
//
// Intentionally does NOT highlight any tab on initial page load — even
// if the URL already has a hash like #home. The highlight only appears
// once the user actually taps a tab (or navigates via hash afterward),
// so a fresh page load shows no tab pre-selected.
document.addEventListener('DOMContentLoaded', function () {
    var links = document.querySelectorAll('.bottom-nav__link');
    if (!links.length) return;

    function hashOf(link) {
        var href = link.getAttribute('href') || '';
        var i = href.indexOf('#');
        return i === -1 ? null : href.slice(i); // e.g. "#features"
    }

    function setActive(hash) {
        links.forEach(function (link) {
            var linkHash = hashOf(link);
            if (linkHash === null) return; // links to other pages (e.g. Events) are left alone
            link.classList.toggle('active', linkHash === hash);
        });
    }

    function clearActive() {
        links.forEach(function (link) {
            link.classList.remove('active');
        });
    }

    // No tab starts active — clear anything the markup might set, and do
    // NOT call setActive() here on load, on purpose.
    clearActive();

    // Give instant feedback the moment a same-page tab is tapped.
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

    // Stay in sync if the hash changes some other way after the initial
    // load (back/forward buttons, manual URL edits, etc.) — this only
    // fires on a CHANGE, so it still never runs on first load.
    window.addEventListener('hashchange', function () {
        setActive(window.location.hash);
    });
});