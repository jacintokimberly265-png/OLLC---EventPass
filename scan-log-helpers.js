// scan-log-helpers.js
//
// Shared between admin-dashboard.js (5-item preview panel) and
// scan-logs.js (full history page) so the "what does this result mean"
// and "who does this ticket belong to" logic only lives in one place.
//
// scan_logs/{id} only stores raw IDs (ticket_code, event_id, scanned_by) —
// no human-readable names — because scan-ticket.js writes it from a
// server context that shouldn't have to look anything up just to log an
// attempt. Attendee names live on the ticket doc itself
// (events/{eventId}/tickets/{ticketCode}), so we resolve + cache them
// client-side, lazily, as logs are rendered.

import { db, doc, getDoc } from "./firebase-config.js";

// Reuses the existing status-pill color classes (status-live / status-draft /
// status-closed) already defined in admin-style.css for event status, so no
// new CSS is required — success maps to the "live" (green) look, hard
// failures map to "closed" (red), and the soft "someone already got in"
// case maps to "draft" (neutral/amber).
//
// time_out / time_in_again are the two results scan-ticket.js logs when a
// used ticket's QR is scanned again (attendance toggle, not a fresh
// admission). time_out_limit_reached is logged when a student who's
// already left MAX_TIME_OUTS times tries to leave again and the scan is
// rejected outright.
export const RESULT_META = {
  success:                { label: "Admitted",      pillClass: "status-live" },
  time_out:               { label: "Time Out",      pillClass: "status-draft" },
  time_in_again:          { label: "Time In",       pillClass: "status-draft" },
  time_out_limit_reached: { label: "Limit Reached", pillClass: "status-closed" },
  already_used:           { label: "Already Used",  pillClass: "status-draft" },
  void:                   { label: "Voided",        pillClass: "status-closed" },
  not_found:              { label: "Not Found",     pillClass: "status-closed" },
  invalid_signature:      { label: "Invalid QR",    pillClass: "status-closed" },
  error:                  { label: "Server Error",  pillClass: "status-closed" },
};

export function resultMeta(result) {
  return RESULT_META[result] || { label: result || "Unknown", pillClass: "" };
}

// eventId/ticketCode -> attendee_name | null. Shared module-level cache so
// re-rendering a list (e.g. after a new snapshot) doesn't re-fetch tickets
// that were already resolved.
const ticketCache = new Map();

export function getCachedAttendeeName(eventId, ticketCode) {
  if (!eventId || !ticketCode) return null;
  return ticketCache.get(`${eventId}/${ticketCode}`) ?? null;
}

export async function resolveAttendeeName(eventId, ticketCode) {
  if (!eventId || !ticketCode) return null;

  const key = `${eventId}/${ticketCode}`;
  if (ticketCache.has(key)) return ticketCache.get(key);

  try {
    const ref = doc(db, "events", eventId, "tickets", ticketCode);
    const snap = await getDoc(ref);
    const name = snap.exists() ? snap.data().attendee_name || null : null;
    ticketCache.set(key, name);
    return name;
  } catch (err) {
    console.error(`Failed to resolve attendee name for ${key}:`, err);
    ticketCache.set(key, null);
    return null;
  }
}

// Resolves a whole batch of logs' attendee names in parallel and reports
// back once everything settles, so callers can do a single re-render
// instead of one per ticket.
export async function resolveAttendeeNames(logs) {
  await Promise.all(logs.map((log) => resolveAttendeeName(log.event_id, log.ticket_code)));
}