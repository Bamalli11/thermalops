import { useEffect, useRef, useState } from 'react'
import {
  fetchZoneSnapshot,
  USE_LIVE_API,
  type Facility,
  type FacilityLocation,
  type Zone,
} from '../services/temperatureApi'
import { rollUpFacilityRisk, SEVERITY_RANK, worstSeverity, zoneSeverity, type FacilityRisk, type Severity } from '../lib/riskScoring'
import { isZoneQuietlyResolved, markZoneEscalated } from '../lib/resolutionRegistry'

/**
 * Poll cadence — same reduced live-mode interval `useFacilityTelemetry` uses,
 * for the same confirmed reason (see that hook's own doc comment):
 * FortyGuard's real heatmap data snaps to the hour and carries a ~4-day
 * capture-to-tile latency, so polling faster than that buys no freshness at
 * all, only burned credits. This hook is the highest-volume caller of the
 * two — it polls *every* facility/location in the portfolio continuously,
 * regardless of which view is on screen — so getting this cadence right here
 * matters at least as much as in the single-facility hook. Mock mode keeps
 * the original 5s interval unchanged.
 */
const LIVE_REFRESH_MS = 30 * 60 * 1000
const MOCK_REFRESH_MS = 5000
const REFRESH_MS = USE_LIVE_API ? LIVE_REFRESH_MS : MOCK_REFRESH_MS

/** One location's own rolled-up state, within a `FacilitySummary`. */
export interface LocationSummary {
  location: FacilityLocation
  zones: Zone[]
  risk: FacilityRisk | null
  error: string | null
}

/** One facility's rolled-up state, as shown in a `PortfolioView` row/marker —
 *  the facility-level `risk` is the worst across every one of its locations'
 *  zones combined, per the "roll up by facility, not by location" rule. */
export interface FacilitySummary {
  facility: Facility
  /** One entry per `facility.locations` item, same order. */
  locations: LocationSummary[]
  risk: FacilityRisk | null
}

export interface PortfolioTelemetry {
  /** One entry per `facilities` item, same order. */
  summaries: FacilitySummary[]
  /** True only until every facility has returned its first snapshot. */
  loading: boolean
}

/** The location (within a facility summary) with the worst severity — used
 *  both to plot the facility's single portfolio-map marker and to pick which
 *  location a facility-level click lands on. Falls back to the first location
 *  (stable, deterministic) when nothing has loaded yet or locations tie. */
export function worstLocation(summary: FacilitySummary): LocationSummary {
  return summary.locations.reduce((best, candidate) => {
    const bestRank = best.risk ? SEVERITY_RANK[best.risk.severity] : -1
    const rank = candidate.risk ? SEVERITY_RANK[candidate.risk.severity] : -1
    return rank > bestRank ? candidate : best
  }, summary.locations[0])
}

/**
 * Polls every location of every facility in parallel on the same interval the
 * single-location view uses, independent of which view is on screen — this is
 * what keeps every site's zones drifting continuously, so switching to the
 * portfolio view never shows a stale first reading.
 *
 * Each facility updates its own row as soon as *all* of its locations'
 * snapshots resolve, rather than waiting on other facilities, and holds each
 * location's last known good reading on a failed poll rather than blanking
 * it — the same "never flicker to empty" rule `useFacilityTelemetry` follows.
 *
 * Resolution-aware, the same way the single-facility header is: a zone an
 * operator has resolved (see `lib/resolutionRegistry.ts`) doesn't keep
 * pinning a facility's badge to a stale severity here either, even for a
 * facility the operator isn't currently looking at. That's also why this
 * hook runs its own escalation detection per zone (mirroring
 * `useFacilityTelemetry`'s) rather than only trusting the currently-selected
 * location's — a location resolved once and then navigated away from still
 * needs its own "did this genuinely get worse again" check, or a stale
 * "resolved" flag could quietly survive a real re-escalation happening out
 * of view. No log entries get written from here (only the currently
 * selected location's `useActionLog` does that); this only keeps the shared
 * registry honest.
 *
 * `facilities` is the live (possibly user-extended) list from `App.tsx`'s
 * React state. Adding a facility/location re-runs this effect; existing rows
 * keep their last-known summary rather than resetting to "loading" — only the
 * new row starts blank.
 */
export function usePortfolioTelemetry(facilities: Facility[]): PortfolioTelemetry {
  const [summaries, setSummaries] = useState<FacilitySummary[]>([])
  const [loading, setLoading] = useState(true)
  const mounted = useRef(true)
  // Persists across polls (and across `facilities` changing) — keyed by zone
  // id, which is unique portfolio-wide, so it never needs resetting.
  const prevSeverity = useRef<Map<string, Severity>>(new Map())
  // Guards against overlapping poll cycles — a live-mode heatmap job can now
  // take several minutes to resolve (see `LIVE_POLL_MAX_ATTEMPTS` in
  // temperatureApi.ts — real completion times have grown well past the
  // ~90s this comment used to cite), and this hook polls *every*
  // facility/location in parallel on every tick regardless of which view is
  // on screen. Still comfortably shorter than either mode's `REFRESH_MS`
  // (30min live, 5s mock) in practice, but without this guard a slow tick
  // would still pile more concurrent heatmap submissions on top of whichever
  // are already in flight — multiplying real API calls (and rate-limit/
  // credit usage) for nothing.
  const inFlight = useRef(false)

  useEffect(() => {
    mounted.current = true

    // Preserve any already-loaded rows/locations by id; blank-start anything
    // new (a facility or location just added this session).
    setSummaries((prev) => {
      const prevByFacility = new Map(prev.map((s) => [s.facility.facilityId, s]))
      return facilities.map((facility) => {
        const prevSummary = prevByFacility.get(facility.facilityId)
        const prevByLocation = new Map((prevSummary?.locations ?? []).map((l) => [l.location.locationId, l]))
        const locations = facility.locations.map(
          (location) =>
            prevByLocation.get(location.locationId) ?? { location, zones: [], risk: null, error: null },
        )
        return { facility, locations, risk: prevSummary?.risk ?? null }
      })
    })

    const loadOne = async (facility: Facility) => {
      const results = await Promise.all(
        facility.locations.map(async (location): Promise<LocationSummary> => {
          try {
            const zones = await fetchZoneSnapshot(facility.facilityId, location.locationId, new Date())

            // Escalation detection — same strict-worsening rule
            // `useFacilityTelemetry` uses, just without writing any log
            // entries (there's no action log for a non-selected location to
            // write to). Its only job here is invalidating a stale
            // "resolved" flag the moment a zone genuinely gets worse again.
            for (const zone of zones) {
              const sev = zoneSeverity(zone)
              const prev = prevSeverity.current.get(zone.zone_id)
              if (prev && prev !== sev && worstSeverity([prev, sev]) === sev) {
                markZoneEscalated(zone.zone_id)
              }
              prevSeverity.current.set(zone.zone_id, sev)
            }

            return { location, zones, risk: rollUpFacilityRisk(zones, isZoneQuietlyResolved), error: null }
          } catch (err) {
            return {
              location,
              zones: [],
              risk: null,
              error: err instanceof Error ? err.message : 'Telemetry request failed',
            }
          }
        }),
      )
      if (!mounted.current) return

      setSummaries((prev) =>
        prev.map((s) => {
          if (s.facility.facilityId !== facility.facilityId) return s
          // Hold each location's last-known-good zones on a failed poll
          // rather than blanking it.
          const merged = results.map((r, i) =>
            r.error ? { ...r, zones: s.locations[i]?.zones ?? [], risk: s.locations[i]?.risk ?? null } : r,
          )
          const allZones = merged.flatMap((r) => r.zones)
          return {
            facility,
            locations: merged,
            risk: allZones.length ? rollUpFacilityRisk(allZones, isZoneQuietlyResolved) : null,
          }
        }),
      )
    }

    const loadAll = () => {
      if (inFlight.current) return Promise.resolve()
      inFlight.current = true
      return Promise.all(facilities.map(loadOne))
        .then(() => {
          if (mounted.current) setLoading(false)
        })
        .finally(() => {
          inFlight.current = false
        })
    }

    void loadAll()
    const id = setInterval(() => void loadAll(), REFRESH_MS)
    return () => {
      mounted.current = false
      clearInterval(id)
    }
  }, [facilities])

  return { summaries, loading }
}
