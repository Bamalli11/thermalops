/**
 * Session-wide "has this zone been resolved, and is it still in that
 * resolved state" signal — the one piece of action-log-derived state that
 * needs to survive a facility/location switch and be visible to code that
 * isn't the currently-selected location's `useActionLog` instance.
 *
 * `useActionLog` itself stays scoped per (facility, location) exactly as
 * before — it resets on switch, by design, so one location's dispatches
 * never show up mixed into another's, and each zone's card still gets its
 * "Resolved HH:MM — actor" text from that scoped log (see its own doc
 * comment). This registry is a narrower, persistent *sibling* signal: enough
 * to know, for the portfolio view (and any facility/location the user has
 * ever interacted with this session, even after navigating away), whether a
 * zone's current severity should count toward a headline badge — reusing
 * the exact "resolved, and no fresher escalation since" rule
 * `useActionLog`'s `isQuietlyResolved` already applies locally.
 *
 * A plain module-level store, the same non-reactive-mutable-state pattern
 * `temperatureApi.ts`'s facility registry mirror and mock-generator `walk`
 * map already use for the same reason — nothing reading this needs React to
 * re-render when it changes; the portfolio poller and each facility's
 * roll-up both just read it fresh at their own poll cadence.
 */
const resolvedZoneIds = new Map<string, number>()

/** Called by `useActionLog.resolveZone` whenever an operator (or the
 *  auto-detector) closes a zone's active episode out. */
export function markZoneResolved(zoneId: string, at: number): void {
  resolvedZoneIds.set(zoneId, at)
}

/** Called whenever a zone's severity is observed to strictly worsen —
 *  invalidates a stale "resolved" flag the moment a zone genuinely
 *  re-escalates, wherever that escalation is detected: the currently
 *  selected location's own poll loop, or the portfolio poller watching a
 *  location the user isn't currently looking at. Without this, a location
 *  resolved once and then navigated away from could quietly go back into
 *  real danger while the portfolio view kept reporting it as handled. */
export function markZoneEscalated(zoneId: string): void {
  resolvedZoneIds.delete(zoneId)
}

/** True if `zoneId` is currently in a resolved-and-not-yet-re-escalated
 *  state, regardless of which facility/location is currently selected. */
export function isZoneQuietlyResolved(zoneId: string): boolean {
  return resolvedZoneIds.has(zoneId)
}
