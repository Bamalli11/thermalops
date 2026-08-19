import { useCallback, useEffect, useRef, useState } from 'react'
import { markZoneEscalated, markZoneResolved } from '../lib/resolutionRegistry'

/**
 * In-memory action/response log — not persisted, resets on reload.
 *
 * Session scope is deliberate: this is the record of what a supervisor did
 * *during this shift*, not a durable audit trail (that's a backend concern,
 * out of scope for the mock layer). `alert_sent` entries are written
 * automatically by the escalation detector in `useFacilityTelemetry`; the
 * other three action types (`acknowledge` / `dispatch` / `defer_maintenance`)
 * are written by the operator via the action buttons on the Cooling and
 * Worker Safety cards; `resolved` closes one of those out, written either
 * automatically (the zone recovered on its own) or manually ("Mark resolved").
 *
 * Scoped to one location at a time: switching facilities *or* locations
 * starts a fresh log — two locations under the same facility are
 * operationally independent sites, so one's dispatches should never show up
 * mixed into another's.
 */

export type ActionType =
  | 'dispatch'
  | 'acknowledge'
  | 'defer_maintenance'
  | 'intervention'
  | 'adaptation_planned'
  | 'alert_sent'
  /** Auto-logged the moment a zone's Heat Risk Score (`heatRiskScore.ts`)
   *  crosses into the Critical tier — see `useFacilityTelemetry`. Distinct
   *  from `alert_sent`: an alert is a notification about *any* worsening,
   *  this specifically marks the start of a critical episode and its
   *  evacuation/safety instructions, and is what opens an incident grouping
   *  (see `incidentId` below). */
  | 'evacuation_notice'
  | 'resolved'

/** The four action types that represent an operator (or the system) actively
 *  handling a zone *episode* — as opposed to `alert_sent` (a notification,
 *  not a handling step), `resolved` itself (closes one of these out, rather
 *  than being one), or `adaptation_planned` (a structural, permanent
 *  decision that isn't tied to any single episode — see
 *  `lib/adaptationRecommendations.ts` — so it deliberately doesn't arm/re-arm
 *  anything here). A zone with any of these logged *since its last
 *  resolution* is "in progress". `intervention` (a physical cooling measure
 *  — see `lib/coolingInterventions.ts`) counts here too: deploying misting
 *  fans or a shade canopy is a real way of handling a zone, same as
 *  acknowledging or dispatching a crew. */
const ACTIONABLE_TYPES: readonly ActionType[] = ['acknowledge', 'dispatch', 'defer_maintenance', 'intervention']

export interface ActionLogEntry {
  id: string
  timestamp: Date
  zoneId: string
  zoneName: string
  type: ActionType
  actor: string
  note: string
  /** Groups a critical episode's full lifecycle (evacuation notice →
   *  response actions → resolution) so `ActionLogPanel` and the shift report
   *  can render it as one connected episode rather than scattered entries.
   *  Set automatically by `addAction` below for any entry logged against a
   *  zone with a currently-open incident — callers never need to pass this
   *  themselves. `undefined` for entries logged outside any critical
   *  episode (the common case). */
  incidentId?: string
}

/** What a caller supplies — `id` and `timestamp` are stamped by `addAction`. */
export type ActionLogInput = Omit<ActionLogEntry, 'id' | 'timestamp'>

export interface ActionLog {
  /** Newest first. */
  log: ActionLogEntry[]
  addAction: (entry: ActionLogInput) => ActionLogEntry
  /** True if an entry of `type` has been logged for `zoneId` *since that
   *  zone's last resolution* (or ever, if it's never been resolved) — drives
   *  the one-shot "done" state on the action buttons. A `resolved` entry
   *  re-arms this back to false for the types it closed out. */
  hasAction: (zoneId: string, type: ActionType) => boolean
  /** The most recent entry of `type` for `zoneId` since its last resolution,
   *  if any — used to print the timestamp on an already-actioned button
   *  ("✓ Crew dispatched 10:56"). */
  lastAction: (zoneId: string, type: ActionType) => ActionLogEntry | undefined
  /** True if `zoneId` currently has any active (not-yet-resolved)
   *  acknowledge/dispatch/defer_maintenance entry — drives the "in progress"
   *  tag and whether "Mark resolved" is offered. */
  hasActiveAction: (zoneId: string) => boolean
  /** The most recent active actionable entry for `zoneId`, if any — used to
   *  compute "N min after {action}" when a zone resolves. */
  lastActiveAction: (zoneId: string) => ActionLogEntry | undefined
  /** The most recent `resolved` entry for `zoneId`, if any — regardless of
   *  the resolution boundary (`hasAction`/`lastAction` filter *by* that
   *  boundary, so they can never see the resolution that set it). Used to
   *  render "Resolved 14:02 — Site Supervisor" once a zone has been closed
   *  out but its sensor reading hasn't caught up yet. */
  lastResolvedEntry: (zoneId: string) => ActionLogEntry | undefined
  /** True once `zoneId` has a `resolved` entry with no `alert_sent` logged
   *  *after* it — i.e. it was closed out and hasn't genuinely escalated
   *  again since (reuses the existing strict-worsening escalation signal as
   *  the "worsening again" detector, rather than tracking severity-at-
   *  resolution separately). Combine with `!hasActiveAction(zoneId)` at the
   *  call site: a fresh action after resolution should win over this. */
  isQuietlyResolved: (zoneId: string) => boolean
  /**
   * Drops every entry logged against any of `zoneIds`, plus their resolution/
   * incident bookkeeping — used when an "Edit location" zone-count decrease
   * (see `temperatureApi.ts`'s `updateLocation`) removes a zone out from
   * under this log. Session-only state either way, so this is a plain filter,
   * not a soft-delete: there's no audit trail to preserve here that a page
   * reload wouldn't already discard.
   */
  pruneZones: (zoneIds: Set<string>) => void
  /**
   * Single source of truth for closing out a zone's active action: logs a
   * `resolved` entry with `note`, and re-arms the acknowledge/dispatch/
   * defer_maintenance buttons (they can log fresh entries again — a new
   * episode, if the zone escalates again later in the shift). Used by both
   * the automatic recovery detector in `useFacilityTelemetry` and the manual
   * "Mark resolved" button, so the reset logic exists in exactly one place.
   */
  resolveZone: (zoneId: string, zoneName: string, note: string, actor?: string) => ActionLogEntry
}

let seq = 0
function nextId(): string {
  seq += 1
  return `act-${seq}-${Math.random().toString(36).slice(2, 7)}`
}

export function useActionLog(facilityId: string, locationId: string): ActionLog {
  const [log, setLog] = useState<ActionLogEntry[]>([])

  // Mirrors `log`, and the per-zone resolution boundary, in refs rather than
  // relying on the `log` state closure — that keeps every method below at a
  // permanently stable identity ([] deps), the same reason `addAction` was
  // already pulled out this way: useFacilityTelemetry's polling effect
  // depends on several of these, and a churning identity there would reset
  // the poll interval on every log update (including every button click).
  const logRef = useRef<ActionLogEntry[]>([])
  const resolvedAtRef = useRef<Map<string, number>>(new Map())
  // The currently-open critical-incident id per zone, if any — see
  // `incidentId` on `ActionLogEntry`. Opened by an `evacuation_notice` entry,
  // closed by the next `resolved` entry for that zone; entries logged for a
  // zone while its incident is open inherit this id automatically.
  const openIncidentRef = useRef<Map<string, string>>(new Map())

  // A facility *or* location switch clears the log rather than carrying
  // entries over — two locations under one facility are independent sites.
  // Done in an effect (not during render) so ref mutation stays out of the
  // render body — same reset-on-scope-change convention `useFacilityTelemetry`
  // already uses for zones/history on a facility switch.
  const scope = `${facilityId}:${locationId}`
  const prevScope = useRef(scope)
  useEffect(() => {
    if (prevScope.current !== scope) {
      prevScope.current = scope
      logRef.current = []
      resolvedAtRef.current = new Map()
      openIncidentRef.current = new Map()
      setLog([])
    }
  }, [scope])

  const addAction = useCallback((entry: ActionLogInput): ActionLogEntry => {
    // Incident grouping: an `evacuation_notice` opens a fresh incident for
    // this zone if none is already open (an explicit `entry.incidentId` —
    // used when the caller wants a fresh `alert_sent` tagged into the same
    // incident it's about to open — wins over minting a new one). Any other
    // entry for a zone with an open incident silently inherits that id, so
    // callers (the action buttons on the risk cards) never need to know
    // incident grouping exists.
    let incidentId = entry.incidentId ?? openIncidentRef.current.get(entry.zoneId)
    if (entry.type === 'evacuation_notice' && !incidentId) {
      incidentId = `inc-${entry.zoneId}-${Date.now()}`
    }
    if (entry.type === 'evacuation_notice' && incidentId) {
      openIncidentRef.current = new Map(openIncidentRef.current).set(entry.zoneId, incidentId)
    }

    const full: ActionLogEntry = { id: nextId(), timestamp: new Date(), ...entry, incidentId }
    logRef.current = [full, ...logRef.current]
    setLog(logRef.current)
    // A fresh escalation invalidates any stale "resolved" flag in the
    // session-wide registry — see resolutionRegistry.ts. `alert_sent` is the
    // only type that means "this zone just got worse", so it's the only one
    // that needs to clear it here (a resolution setting the flag happens in
    // `resolveZone` below, not through this generic path).
    if (full.type === 'alert_sent') markZoneEscalated(full.zoneId)
    // Closes the incident grouping window — the *next* critical episode (if
    // any) opens a fresh incidentId rather than silently reusing this one.
    if (full.type === 'resolved' && openIncidentRef.current.has(full.zoneId)) {
      const next = new Map(openIncidentRef.current)
      next.delete(full.zoneId)
      openIncidentRef.current = next
    }
    return full
  }, [])

  const hasAction = useCallback((zoneId: string, type: ActionType): boolean => {
    const boundary = resolvedAtRef.current.get(zoneId) ?? -Infinity
    return logRef.current.some((e) => e.zoneId === zoneId && e.type === type && e.timestamp.getTime() > boundary)
  }, [])

  const lastAction = useCallback((zoneId: string, type: ActionType): ActionLogEntry | undefined => {
    const boundary = resolvedAtRef.current.get(zoneId) ?? -Infinity
    return logRef.current.find((e) => e.zoneId === zoneId && e.type === type && e.timestamp.getTime() > boundary)
  }, [])

  const lastActiveAction = useCallback((zoneId: string): ActionLogEntry | undefined => {
    const boundary = resolvedAtRef.current.get(zoneId) ?? -Infinity
    return logRef.current.find(
      (e) => e.zoneId === zoneId && ACTIONABLE_TYPES.includes(e.type) && e.timestamp.getTime() > boundary,
    )
  }, [])

  const hasActiveAction = useCallback((zoneId: string): boolean => Boolean(lastActiveAction(zoneId)), [lastActiveAction])

  const lastResolvedEntry = useCallback(
    (zoneId: string): ActionLogEntry | undefined =>
      logRef.current.find((e) => e.zoneId === zoneId && e.type === 'resolved'),
    [],
  )

  const isQuietlyResolved = useCallback(
    (zoneId: string): boolean => {
      const resolved = lastResolvedEntry(zoneId)
      if (!resolved) return false
      const reescalatedSince = logRef.current.some(
        (e) => e.zoneId === zoneId && e.type === 'alert_sent' && e.timestamp.getTime() > resolved.timestamp.getTime(),
      )
      return !reescalatedSince
    },
    [lastResolvedEntry],
  )

  const pruneZones = useCallback((zoneIds: Set<string>) => {
    if (zoneIds.size === 0) return
    logRef.current = logRef.current.filter((e) => !zoneIds.has(e.zoneId))
    setLog(logRef.current)
    const nextResolved = new Map(resolvedAtRef.current)
    const nextIncidents = new Map(openIncidentRef.current)
    for (const id of zoneIds) {
      nextResolved.delete(id)
      nextIncidents.delete(id)
    }
    resolvedAtRef.current = nextResolved
    openIncidentRef.current = nextIncidents
  }, [])

  const resolveZone = useCallback(
    (zoneId: string, zoneName: string, note: string, actor = 'Site Supervisor'): ActionLogEntry => {
      const entry = addAction({ zoneId, zoneName, type: 'resolved', actor, note })
      resolvedAtRef.current = new Map(resolvedAtRef.current).set(zoneId, entry.timestamp.getTime())
      // Also update the session-wide registry (resolutionRegistry.ts) — the
      // signal that survives a facility/location switch, so the portfolio
      // view (and any other location's roll-up) sees this resolution even
      // after the operator navigates away from this one.
      markZoneResolved(zoneId, entry.timestamp.getTime())
      return entry
    },
    [addAction],
  )

  return {
    log,
    addAction,
    hasAction,
    lastAction,
    hasActiveAction,
    lastActiveAction,
    lastResolvedEntry,
    isQuietlyResolved,
    pruneZones,
    resolveZone,
  }
}
