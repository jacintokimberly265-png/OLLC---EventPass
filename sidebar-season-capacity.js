import { db, collection, onSnapshot, query, orderBy } from "./firebase-config.js";

const CACHE_KEY = "ollc_admin_season_capacity";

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
  // The Firestore listener below still always runs and will silently
  // correct this the moment fresh data arrives.
  try {
    const cached = sessionStorage.getItem(CACHE_KEY);
    if (cached) {
      const { pct, registered, capacity } = JSON.parse(cached);
      paint(ring, detailLabel, pct, registered, capacity);
    }
  } catch (err) {
    // Corrupt/old cache shape — ignore and just wait for the real listener.
  }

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

      sessionStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ pct, registered: totalRegistered, capacity: totalCapacity })
      );
    },
    (err) => {
      console.error("sidebar-season-capacity: failed to load events", err);
      if (detailLabel) {
        detailLabel.textContent = "Couldn't load";
      }
    }
  );
}