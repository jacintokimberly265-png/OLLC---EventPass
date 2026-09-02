import { db, collection, onSnapshot, query, orderBy } from "./firebase-config.js";

const CACHE_KEY = "ollc_admin_season_capacity";

// Only the dashboard keeps a live Firestore listener open for this widget.
// Every other admin page just shows the last cached snapshot — no network
// call, no "Loading…" flash, on every sidebar click.
const IS_DASHBOARD = /(^|\/)admin-dashboard\.html$/.test(window.location.pathname);

function paint(ring, detailLabel, pct, registered, capacity) {
  if (ring) {
    ring.style.setProperty("--pct", `${pct}%`);
    ring.setAttribute("data-pct", pct);
  }
  if (detailLabel) {
    detailLabel.textContent = `${registered.toLocaleString()} of ${capacity.toLocaleString()} seats filled`;
  }
}

export function initSeasonCapacityWidget() {
  const ring = document.getElementById("seasonCapacityRing");
  const detailLabel = document.getElementById("seasonCapacityDetail");

  if (!ring && !detailLabel) return;

  // Paint the last-known value instantly (no network round trip) so the
  // ring doesn't flash back to "Loading…" on every sidebar navigation —
  // same trick admin-guard.js already uses for the admin name label.
  let hasCache = false;
  try {
    const cached = sessionStorage.getItem(CACHE_KEY);
    if (cached) {
      const { pct, registered, capacity } = JSON.parse(cached);
      paint(ring, detailLabel, pct, registered, capacity);
      hasCache = true;
    }
  } catch (err) {
    // Corrupt/old cache shape, or storage blocked/unavailable — ignore
    // and just wait for the real listener.
  }

  // Non-dashboard pages stop here: show whatever's cached (or a neutral
  // placeholder if there's nothing cached yet) and never touch Firestore.
  if (!IS_DASHBOARD) {
    if (!hasCache && detailLabel) {
      detailLabel.textContent = "—";
    }
    return;
  }

  // Dashboard only: keep a live listener so the widget stays accurate
  // while an admin is actually looking at it.
  const eventsRef = collection(db, "events");
  const q = query(eventsRef, orderBy("eventDate", "asc"));

  onSnapshot(
    q,
    (snap) => {
      const events = snap.docs.map((d) => d.data());
      const totalCapacity = events.reduce((sum, e) => sum + (e.capacity || 0), 0);
      const totalRegistered = events.reduce((sum, e) => sum + (e.registeredCount || 0), 0);
      const pct = totalCapacity > 0 ? Math.min(100, Math.round((totalRegistered / totalCapacity) * 100)) : 0;

      paint(ring, detailLabel, pct, totalRegistered, totalCapacity);

      try {
        sessionStorage.setItem(
          CACHE_KEY,
          JSON.stringify({ pct, registered: totalRegistered, capacity: totalCapacity })
        );
      } catch (err) {
        // Non-fatal — just means the ring won't have a cached value on
        // the next page load (private mode / blocked / quota exceeded).
      }
    },
    (err) => {
      console.error("sidebar-season-capacity: failed to load events", err);
      if (detailLabel) {
        detailLabel.textContent = "Couldn't load";
      }
    }
  );
}