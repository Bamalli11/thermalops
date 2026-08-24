import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchZoneHistory,
  fetchZoneSnapshot,
  getFacilityLocation,
  USE_LIVE_API,
  type TempSample,
  type Zone,
} from '../services/temperatureApi'
import {
  rollUpFacilityRisk,
  scoreCoolingRisk,
  scoreOfficeRisk,
  scoreWorkerRisk,
  worstSeverity,
  zoneSeverity,
  type FacilityRisk,
  type Severity,
} from '../lib/riskScoring'
import { computeHeatRiskScore, scoreToHeatRiskTier, type HeatRiskTier } from '../lib/heatRiskScore'
import { describeEvacuationInstructions } from '../lib/shiftPlanner'
import { useActionLog, type ActionLog, type ActionType } from './useActionLog'

/**
 * Poll cadence. Mock mode keeps the original 5s interval — it's free, local,
 * and a fast tick is what makes the demo feel lively for local dev/testing.
 *
 * Live mode is deliberately much slower. Confirmed directly against the real
 * API (2026-08-18, see `temperatureApi.ts`'s `LIVE_DATA_LATENCY_DAYS` /
 * `toLiveDateTime` comments): FortyGuard's heatmap data only snaps to the
 * hour (a non-hour-aligned request returns empty) and carries a ~4-day
 * capture-to-tile latency. Polling every 5s in live mode was therefore
 * re-fetching byte-identical data thousands of times over — real API credit
 * usage confirmed this (tens of millions of credits burned since going live)
 * with zero freshness benefit, since the underlying data literally cannot
 * change within the polling window. 30 minutes still reads as "live" to
 * someone checking in periodically, while cutting live call volume by
 * roughly 360x versus the old 5s interval — comfortably on the conservative
 * side of what the confirmed hour-snap + 4-day-latency finding would
 * actually justify (an hour or more).
 */
const LIVE_REFRESH_MS = 30 * 60 * 1000
const MOCK_REFRESH_MS = 5000
const REFRESH_MS = USE_LIVE_API ? LIVE_REFRESH_MS : MOCK_REFRESH_MS
const HISTORY_HOURS = 8

/** Readable phrasing for the auto-resolution note ("returned to safe — 14 min
 *  after {word}") — only the four actionable types ever reach here, see
 *  `ActionLog.lastActiveAction`. */
const ACTIVE_ACTION_WORD: Partial<Record<ActionType, string>> = {
  dispatch: 'dispatch',
  acknowledge: 'acknowledgement',
  defer_maintenance: 'deferral',
  intervention: 'cooling intervention',
}

/** A transient banner surfaced the moment a zone's severity gets worse. */
export interface EscalationToast {
  id: string
  severity: Severity
  zoneName: string
  message: string
}

/** A persistent (not auto-dismissing) alert surfaced the moment a zone's
 *  Heat Risk Score crosses into the Critical tier — see
 *  `CriticalEvacuationBanner`. Deliberately a separate, longer-lived signal
 *  from `EscalationToast`: a critical episode's evacuation instructions
 *  shouldn't quietly time out the way a routine escalation toast does. */
export interface CriticalAlert {
  id: string
  zoneId: string
  zoneName: string
  kind: Zone['kind']
  message: string
}

export interface Telemetry {
  zones: Zone[]
  risk: FacilityRisk | null
  history: TempSample[]
  /** Name of the zone the trend history is plotted for — the first equipment
   *  zone at the selected location, so card titles don't hardcode "Server
   *  Room A" for a site that doesn't have one. */
  historyZoneName: string
  /** Id of that same zone — `CoolingCard` needs this (not just the name) to
   *  know which of its rows `history` actually belongs to, for the equipment
   *  diagnosis inference (`equipmentDiagnosis.ts`). */
  historyZoneId: string
  /** True only on the very first load of a location — refetches (and
   *  facility/location switches) hold the previous render instead. */
  initialLoading: boolean
  /** True while a background refresh is in flight. */
  refreshing: boolean
  error: string | null
  lastUpdated: Date | null
  refresh: () => void
  /** Action/response log — dispatches, acknowledgements, deferrals,
   *  resolutions, and the automatic escalation alerts below all share this
   *  one instance, so a manual "Acknowledge" click and an auto-fired alert
   *  land in the same timeline. Scoped to the selected (facilityId,
   *  locationId) pair — see `useActionLog`. */
  actionLog: ActionLog
  /** Escalation toasts currently awaiting display. */
  toasts: EscalationToast[]
  dismissToast: (id: string) => void
  /** Critical-tier evacuation alerts currently awaiting display — unlike
   *  `toasts`, these do not auto-dismiss (see `CriticalAlert`'s doc comment). */
  criticalAlerts: CriticalAlert[]
  dismissCriticalAlert: (id: string) => void
}

/**
 * Polls the temperature API for one facility location on an interval and
 * derives its risk from it. Switching `facilityId`/`locationId` re-points
 * every part of this (snapshot polling, history, action log, escalation
 * baseline) at the new site — the single-location dashboard has no other
 * location-specific state.
 *
 * Deliberately holds the previous snapshot while a refresh is in flight rather
 * than clearing to a skeleton — on an operations console a flicker to empty
 * reads as "sensor lost", which is a different and much louder signal than
 * "we are fetching".
 */
export function useFacilityTelemetry(facilityId: string, locationId: string): Telemetry {
  const location = getFacilityLocation(facilityId, locationId)
  const historyZoneId = location.zones.find((z) => z.kind === 'equipment')?.zone_id ?? location.zones[0].zone_id
  const historyZoneName =
    location.zones.find((z) => z.zone_id === historyZoneId)?.name ?? location.zones[0].name

  const [zones, setZones] = useState<Zone[]>([])
  const [history, setHistory] = useState<TempSample[]>([])
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [toasts, setToasts] = useState<EscalationToast[]>([])
  const [criticalAlerts, setCriticalAlerts] = useState<CriticalAlert[]>([])

  const actionLog = useActionLog(facilityId, locationId)
  // Extracted for stable dependencies below — `actionLog` itself is a fresh
  // object each render, but these methods' own identities never change (see
  // `useActionLog`), so `load` doesn't need to be recreated when the log grows.
  const { addAction, lastActiveAction, resolveZone } = actionLog

  // Guards against a slow response from a previous cycle (or previous
  // facility/location) overwriting a newer one.
  const requestSeq = useRef(0)
  const mounted = useRef(true)
  // Guards against overlapping poll cycles — a live-mode heatmap job can now
  // take several minutes to resolve (see the poll-budget comment on
  // `LIVE_POLL_MAX_ATTEMPTS` in temperatureApi.ts — real completion times
  // have grown well past the ~90s this comment used to cite), still
  // comfortably shorter than either mode's `REFRESH_MS` (30min live, 5s
  // mock) in practice, but this guard costs nothing to keep regardless of
  // cadence. Without it, every tick would fire a brand-new heatmap submission on
  // top of whichever ones are already in flight, multiplying real API calls
  // (and rate-limit/credit usage) many times over for nothing — only the
  // newest call's result is ever kept anyway (see `requestSeq` above), so
  // every earlier overlapping one is pure waste. Reset on a facility/
  // location switch (below) so a still-resolving previous location's
  // request never blocks the new one from starting immediately.
  const inFlight = useRef(false)

  // Previous severity per zone, across polls — the baseline the escalation
  // check below compares against. Absent on a zone's first-ever reading,
  // which intentionally suppresses an alert on initial load (there is no
  // "before" to have escalated from) — that includes the first reading after
  // switching to a location not seen yet this session.
  const prevSeverity = useRef<Map<string, Severity>>(new Map())
  // Same idea, one layer more granular: previous Heat Risk Score *tier* per
  // zone (heatRiskScore.ts's four-tier classification, not the three-tier
  // `Severity` above) — the baseline the critical-episode detector below
  // compares against, deliberately independent of the severity-based
  // escalation check so a zone can escalate (alert_sent) without necessarily
  // also crossing this score's stricter Critical bar in the same poll.
  const prevHeatRiskTier = useRef<Map<string, HeatRiskTier>>(new Map())

  const load = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    const seq = (requestSeq.current += 1)
    setRefreshing(true)
    try {
      const snapshot = await fetchZoneSnapshot(facilityId, locationId, new Date())
      if (!mounted.current || seq !== requestSeq.current) return

      // Simulated alerting: fire only when a zone's severity gets strictly
      // worse than its last reading — not "is critical" on every poll, which
      // would re-alert every 5s for as long as a zone happened to sit in
      // danger. worstSeverity([prev, next]) === next, combined with
      // prev !== next, is exactly "next is strictly worse than prev".
      const escalations: EscalationToast[] = []
      // Critical-episode detector (Heat Risk Score, not the three-tier
      // `Severity` the loop above watches) — deliberately computed without
      // manual inputs (see `computeHeatRiskScore`'s doc comment): this is an
      // automatic system reacting to sensor+model-driven risk, not the
      // facility-manager-reported context those inputs represent.
      const newCriticalAlerts: CriticalAlert[] = []
      for (const zone of snapshot) {
        const sev = zoneSeverity(zone)
        const prevSev = prevSeverity.current.get(zone.zone_id)
        const severityEscalated = Boolean(prevSev && prevSev !== sev && worstSeverity([prevSev, sev]) === sev)

        const heatRiskTier = scoreToHeatRiskTier(computeHeatRiskScore(zone).score)
        const prevTier = prevHeatRiskTier.current.get(zone.zone_id)
        const justTurnedCritical = Boolean(prevTier && prevTier !== 'critical' && heatRiskTier === 'critical')
        // Minted once per newly-critical zone per poll, and shared between
        // this poll's `alert_sent` (if the three-tier severity also
        // escalated this same cycle) and the `evacuation_notice` below, so
        // both land in the same incident grouping from the very start of
        // the episode — see `useActionLog`'s `incidentId`.
        const incidentId = justTurnedCritical ? `inc-${zone.zone_id}-${Date.now()}` : undefined

        if (severityEscalated) {
          const label =
            zone.kind === 'equipment'
              ? scoreCoolingRisk(zone).label
              : zone.kind === 'office'
                ? scoreOfficeRisk(zone).label
                : scoreWorkerRisk(zone).label
          const message = `Notification sent to Site Supervisor — ${zone.name} escalated to ${label.toUpperCase()}.`
          const entry = addAction({
            zoneId: zone.zone_id,
            zoneName: zone.name,
            type: 'alert_sent',
            actor: 'ThermalOps Alerting',
            note: message,
            incidentId,
          })
          escalations.push({ id: entry.id, severity: sev, zoneName: zone.name, message })
        }
        prevSeverity.current.set(zone.zone_id, sev)

        if (justTurnedCritical) {
          const message = describeEvacuationInstructions(zone, snapshot)
          const entry = addAction({
            zoneId: zone.zone_id,
            zoneName: zone.name,
            type: 'evacuation_notice',
            actor: 'ThermalOps Alerting',
            note: message,
            incidentId,
          })
          newCriticalAlerts.push({ id: entry.id, zoneId: zone.zone_id, zoneName: zone.name, kind: zone.kind, message })
        }
        prevHeatRiskTier.current.set(zone.zone_id, heatRiskTier)

        // Auto-resolution: a zone that had an active logged action and has
        // now recovered to safe closes that episode automatically, re-arming
        // the action buttons for the next one. Idempotent by construction —
        // once resolved, `lastActiveAction` returns nothing until a new
        // action gets logged, so this only ever fires once per episode even
        // though it re-checks on every poll.
        if (sev === 'good') {
          const active = lastActiveAction(zone.zone_id)
          if (active) {
            const elapsedMin = Math.max(1, Math.round((Date.now() - active.timestamp.getTime()) / 60_000))
            const actionWord = ACTIVE_ACTION_WORD[active.type] ?? 'the last action'
            resolveZone(
              zone.zone_id,
              zone.name,
              `${zone.name} returned to safe — ${elapsedMin} min after ${actionWord}.`,
              'ThermalOps Alerting',
            )
          }
        }
      }
      if (escalations.length) setToasts((prev) => [...escalations, ...prev])
      if (newCriticalAlerts.length) setCriticalAlerts((prev) => [...newCriticalAlerts, ...prev])

      setZones(snapshot)
      setLastUpdated(new Date())
      setError(null)
    } catch (err) {
      if (!mounted.current || seq !== requestSeq.current) return
      setError(err instanceof Error ? err.message : 'Telemetry request failed')
    } finally {
      inFlight.current = false
      if (mounted.current && seq === requestSeq.current) {
        setRefreshing(false)
        setInitialLoading(false)
      }
    }
  }, [facilityId, locationId, addAction, lastActiveAction, resolveZone])

  useEffect(() => {
    mounted.current = true
    // A facility/location switch is treated like a fresh mount: drop the
    // previous site's zones/history immediately rather than holding them at
    // reduced opacity — those readings live at different map coordinates, so
    // holding them would briefly show stale markers outside the new
    // location's AOI.
    setZones([])
    setHistory([])
    setInitialLoading(true)
    setToasts([])
    setCriticalAlerts([])
    prevSeverity.current = new Map()
    prevHeatRiskTier.current = new Map()
    // A still-resolving previous location's request (live mode can now take
    // several minutes — see `LIVE_POLL_MAX_ATTEMPTS` in temperatureApi.ts)
    // must never block this new location's first load.
    inFlight.current = false
    void load()
    const id = setInterval(() => void load(), REFRESH_MS)
    return () => {
      mounted.current = false
      clearInterval(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facilityId, locationId, load])

  // Historical trend is fetched once per location — it covers hours, so
  // re-pulling it every 5s would burn requests to redraw an identical curve.
  useEffect(() => {
    let alive = true
    void fetchZoneHistory(facilityId, locationId, historyZoneId, HISTORY_HOURS)
      .then((samples) => {
        if (alive) setHistory(samples)
      })
      .catch(() => {
        /* Trend is supplementary; the live badges remain authoritative. */
      })
    return () => {
      alive = false
    }
  }, [facilityId, locationId, historyZoneId])

  // Resolution-aware: a zone the operator has already resolved (even if its
  // sensor reading hasn't caught up) shouldn't keep pinning the headline
  // facility badge to a severity that's already been handled. See
  // `rollUpFacilityRisk`'s own doc comment.
  const risk = zones.length ? rollUpFacilityRisk(zones, actionLog.isQuietlyResolved) : null

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const dismissCriticalAlert = useCallback((id: string) => {
    setCriticalAlerts((prev) => prev.filter((a) => a.id !== id))
  }, [])

  return {
    zones,
    risk,
    history,
    historyZoneName,
    historyZoneId,
    initialLoading,
    refreshing,
    error,
    lastUpdated,
    refresh: () => void load(),
    actionLog,
    toasts,
    dismissToast,
    criticalAlerts,
    dismissCriticalAlert,
  }
}
