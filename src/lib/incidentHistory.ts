/**
 * Synthetic incident history — a plausible simulated week of escalation
 * events per zone, for the Trend Analytics view.
 *
 * Deliberately built on the same diurnal+noise generation approach the mock
 * feed and `forecastModel.ts`'s training-set generator already use (same
 * mean-reverting walk shape, same humidity relationship, same
 * `diurnalOffset` curve) rather than a separate random model — an
 * "escalation" here is a real threshold crossing of the same risk scoring the
 * live dashboard uses (`zoneSeverity`), just walked across a simulated week
 * instead of read from the live feed. The walk state is local to this
 * generator (not the mock feed's own `walk` map in `temperatureApi.ts`, which
 * is private) so building history never disturbs live zone drift.
 */

import {
  clampTemp,
  diurnalOffset,
  getFacilityLocation,
  resolveClimateProfile,
  type ClimateProfile,
  type Zone,
  type ZoneSeed,
} from '../services/temperatureApi'
import { SEVERITY_RANK, zoneSeverity, type Severity } from './riskScoring'

/** Which response, if any, closed out a synthetic incident. Distinct from
 *  the live app's `ActionType` — this only needs to say *which kind* of
 *  response applied, not carry a full log-entry shape. */
export type SyntheticResponseType = 'acknowledge' | 'dispatch' | 'defer_maintenance' | 'none'

export interface IncidentEvent {
  /** ISO timestamp the escalation began. */
  date: string
  zoneId: string
  zoneName: string
  zoneKind: ZoneSeed['kind']
  /** Worst severity reached during the episode (always 'warning' or
   *  'critical' — an episode is defined by leaving 'good'). */
  severityReached: Severity
  resolved: boolean
  /** Minutes from escalation to recovery — `null` if still unresolved at the
   *  end of the simulated window. */
  timeToResolutionMin: number | null
  response: SyntheticResponseType
}

const SAMPLE_INTERVAL_HOURS = 1

/** Same mean-reverting walk `stepWalk` in `temperatureApi.ts` uses, with its
 *  own local state per call rather than touching that module's (private,
 *  live-feed-only) walk map. */
function simulateHourlySamples(
  seed: ZoneSeed,
  profile: ClimateProfile,
  hours: number,
  now: Date,
): { at: Date; zone: Zone }[] {
  const samples: { at: Date; zone: Zone }[] = []
  let walkState = 0

  for (let i = hours; i >= 0; i -= SAMPLE_INTERVAL_HOURS) {
    const at = new Date(now.getTime() - i * 60 * 60 * 1000)
    walkState = walkState * 0.88 + (Math.random() - 0.5) * 0.55
    walkState = Math.max(-2.2, Math.min(2.2, walkState))
    const temp = clampTemp(seed.baseTempC + diurnalOffset(at, profile) + walkState)
    const humidity = Math.max(
      profile.humidityFloor,
      Math.min(
        profile.humidityCeil,
        seed.baseHumidity - (temp - seed.baseTempC) * profile.humidityTempCoeff + (Math.random() - 0.5) * 2,
      ),
    )
    samples.push({
      at,
      zone: {
        zone_id: seed.zone_id,
        name: seed.name,
        kind: seed.kind,
        lat: seed.lat,
        lon: seed.lon,
        ambient_temp_c: Math.round(temp * 10) / 10,
        humidity_pct: Math.round(humidity),
        timestamp: at.toISOString(),
      },
    })
  }

  return samples
}

/** Plausible response an operator "would have" taken, had this been a live
 *  session — 60% response rate is an arbitrary but reasonable illustrative
 *  split, giving the trend view a believable mix of "responded to" vs.
 *  "auto-resolved, no action" the same way a real shift would. */
function pickResponse(kind: ZoneSeed['kind']): SyntheticResponseType {
  if (Math.random() >= 0.6) return 'none'
  if (kind === 'equipment') return 'defer_maintenance'
  // Office episodes get facilities-style responses (acknowledge the ticket,
  // defer non-urgent HVAC maintenance) — "dispatch crew" doesn't make sense
  // for an admin office the way it does for an outdoor work zone.
  if (kind === 'office') return Math.random() < 0.5 ? 'acknowledge' : 'defer_maintenance'
  return Math.random() < 0.5 ? 'acknowledge' : 'dispatch'
}

/**
 * Walks `days` worth of simulated hourly readings for every zone at one
 * facility location and records each threshold crossing (leaving 'good') as
 * an `IncidentEvent`, with a plausible simulated resolution.
 */
export function generateSyntheticIncidentHistory(
  facilityId: string,
  locationId: string,
  days = 7,
): IncidentEvent[] {
  const location = getFacilityLocation(facilityId, locationId)
  const profile = resolveClimateProfile(location.climateProfile)
  const now = new Date()
  const hours = days * 24
  const events: IncidentEvent[] = []

  for (const seed of location.zones) {
    const samples = simulateHourlySamples(seed, profile, hours, now)

    let episodeStart: Date | null = null
    let peakSeverity: Severity = 'good'
    let prevSeverity: Severity = 'good'

    for (const { at, zone } of samples) {
      const sev = zoneSeverity(zone)

      if (prevSeverity === 'good' && sev !== 'good') {
        episodeStart = at
        peakSeverity = sev
      } else if (episodeStart && sev !== 'good' && SEVERITY_RANK[sev] > SEVERITY_RANK[peakSeverity]) {
        peakSeverity = sev
      } else if (episodeStart && sev === 'good') {
        const minutes = Math.round((at.getTime() - episodeStart.getTime()) / 60_000)
        events.push({
          date: episodeStart.toISOString(),
          zoneId: seed.zone_id,
          zoneName: seed.name,
          zoneKind: seed.kind,
          severityReached: peakSeverity,
          resolved: true,
          timeToResolutionMin: minutes,
          response: pickResponse(seed.kind),
        })
        episodeStart = null
        peakSeverity = 'good'
      }

      prevSeverity = sev
    }

    // Still elevated at the end of the simulated window — an honest
    // "ongoing" entry rather than forcing a resolution that never happened.
    if (episodeStart) {
      events.push({
        date: episodeStart.toISOString(),
        zoneId: seed.zone_id,
        zoneName: seed.name,
        zoneKind: seed.kind,
        severityReached: peakSeverity,
        resolved: false,
        timeToResolutionMin: null,
        response: 'none',
      })
    }
  }

  return events.sort((a, b) => a.date.localeCompare(b.date))
}

/** Cached per (facility, location, days) — this represents a fixed simulated
 *  past, so it's generated once lazily and stays stable for the rest of the
 *  session rather than re-randomizing on every render. */
const cache = new Map<string, IncidentEvent[]>()

export function getIncidentHistory(facilityId: string, locationId: string, days = 7): IncidentEvent[] {
  const key = `${facilityId}:${locationId}:${days}`
  const cached = cache.get(key)
  if (cached) return cached
  const events = generateSyntheticIncidentHistory(facilityId, locationId, days)
  cache.set(key, events)
  return events
}
