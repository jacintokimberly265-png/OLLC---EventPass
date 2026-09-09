// sidebar-scroll.js — SAVES sidebar scroll position as the user scrolls
// or clicks a sidebar link, so the next page load knows where to put it.
//
// Saving and restoring are handled here so every admin page uses the same
// page-specific sessionStorage key and scroll behavior.
//
// Import at the very top of every admin page's module script:
//   import "./sidebar-scroll.js";

(function () {
  var STORAGE_KEY = "admin_sidebar_scroll";

  // One-time cleanup: remove the old global stale key (without pathname)
  // that was used before the fix. Pages now use page-specific keys.
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    // Storage blocked/unavailable — nothing to clean up.
  }

  function getPageStorageKey(pathname) {
    return STORAGE_KEY + "_" + pathname;
  }

  function trackScroll() {
    var sidebar = document.querySelector(".sidebar__scroll, .admin-sidebar");
    if (!sidebar) return;

    try {
      var savedValue = sessionStorage.getItem(getPageStorageKey(window.location.pathname));
      var scrollPos = savedValue === null ? NaN : parseInt(savedValue, 10);
      if (!Number.isNaN(scrollPos) && scrollPos >= 0) {
        var maxScroll = Math.max(sidebar.scrollHeight - sidebar.clientHeight, 0);
        sidebar.scrollTop = Math.min(scrollPos, maxScroll);
      }
    } catch (error) {
      // Storage blocked/unavailable — leave the sidebar at its default position.
    }

    var save = function (pathname) {
      try {
        sessionStorage.setItem(getPageStorageKey(pathname || window.location.pathname), String(sidebar.scrollTop));
      } catch (error) {
        // Ignore storage failures (private mode / blocked access) — worst
        // case, the next page load just doesn't restore scroll position.
      }
    };

    // Covers scrolling with the mouse/trackpad directly...
    sidebar.addEventListener("scroll", function () { save(); }, { passive: true });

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