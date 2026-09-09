// sidebar-scroll.js — SAVES sidebar scroll position as the user scrolls
// or clicks a sidebar link, so the next page load knows where to put it.
//
// Restoring is intentionally NOT done here. This is a module script, so
// it only runs after the browser has already parsed and painted the
// sidebar at scrollTop: 0 — setting scrollTop after that, even one frame
// later, is visible as a jump. The actual restore happens via a tiny
// inline <script> placed directly after the sidebar's scroll container
// in each page's HTML, which runs synchronously during parsing, before
// first paint — so there's nothing to visibly snap into place.
//
// Import at the very top of every admin page's module script:
//   import "./sidebar-scroll.js";

(function () {
  var STORAGE_KEY = "admin_sidebar_scroll";

  function trackScroll() {
    var sidebar = document.querySelector(".sidebar__scroll, .admin-sidebar");
    if (!sidebar) return;

    var save = function (pathname) {
      try {
        sessionStorage.setItem(STORAGE_KEY, String(sidebar.scrollTop));
      } catch (error) {
        // Ignore storage failures (private mode / blocked access) — worst
        // case, the next page load just doesn't restore scroll position.
      }
    };

    // Covers scrolling with the mouse/trackpad directly...
    sidebar.addEventListener("scroll", function () { save(); }, { passive: true });

    // Capture the position before the browser begins following a sidebar
    // link. This runs earlier than a bubbling click handler and avoids losing
    // the final offset during fast navigation.
    sidebar.addEventListener("pointerdown", function () { save(); }, { passive: true, capture: true });

    // Persist the final position even when navigation happens before the
    // browser delivers the last scroll or click event.
    window.addEventListener("pagehide", function () { save(); });
    window.addEventListener("beforeunload", function () { save(); });

    // ...and clicking a link (belt-and-suspenders in case a click
    // navigates away before a scroll event would've fired).
    //
    // Listens on the whole sidebar, not just the scrollable nav list:
    // the footer's Settings gear icon and Log Out button live in
    // .sidebar__footer, a SIBLING of .sidebar__scroll — a listener scoped
    // to .sidebar__scroll alone never sees clicks on them, so navigating
    // to Settings via the gear icon never saved the current scroll
    // position and could restore to a stale one. .sidebar (the common
    // ancestor of both the nav list and the footer) catches everything.
    var clickRoot = sidebar.closest(".sidebar, .admin-page") || sidebar;
    clickRoot.addEventListener("click", function (e) {
      var link = e.target.closest("a");
      if (!link) return;

      // Clicking the link to the page you're already on still triggers a
      // full browser navigation/reload — there's nothing to navigate to,
      // so skip it. Without this, reloading re-runs each page's restore
      // script, which can land the scroll somewhere that doesn't match
      // where the (already-current) active link actually sits.
      if (isSamePage(link)) {
        e.preventDefault();
        return;
      }

      // Save under the page we're navigating TO, not the one we're
      // leaving. The sidebar is the same shared element on every admin
      // page, so the destination should pick up right where the sidebar
      // was left, not restore to whatever it happened to be the last
      // time that particular page was visited.
      save(link.pathname);
    });
  }

  function isSamePage(link) {
    // Compare full paths so this works regardless of relative vs.
    // absolute hrefs, or a trailing "index.html" vs "/".
    return link.pathname === window.location.pathname;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", trackScroll);
  } else {
    trackScroll();
  }
})();