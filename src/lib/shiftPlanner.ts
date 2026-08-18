/**
 * Predictive shift planning — projects a zone's near-term thermal trajectory
 * so a supervisor can plan around it, not just react to the current reading.
 *
 * Forecasts now come from a real fitted model (`forecastModel.ts` — a
 * least-squares regression on cyclical time-of-day features) rather than a
 * hand-written diurnal formula. The projection is anchored to the zone's
 * *current* reading and moved by the model's predicted *delta* between now
 * and the future timestamp, rather than trusting the model's absolute
 * prediction outright — that keeps the trajectory continuous with the live
 * reading even though the model was fit on synthetic history, the same
 * anchoring rationale the old formula-based version used. The generator's
 * internal random-walk state is private to `temperatureApi.ts` and has no
 * live-API equivalent, so anchoring to the public reading instead keeps this
 * module working unchanged once real data lands.
 */

import { clampTemp, type Zone } from '../services/temperatureApi'
import { type ForecastModel, getForecastModel, predictTemp, projectedTrendDeltaC } from './forecastModel'
import {
  HEAT_INDEX_THRESHOLDS,
  heatIndexC,
  scoreCoolingRisk,
  scoreOfficeRisk,
  scoreWorkerRisk,
  type WorkerRisk,
} from './riskScoring'
import { computeHeatRiskScore, scoreToHeatRiskTier } from './heatRiskScore'

/** Minutes between projection samples. 15 min gives a "~18:40"-style estimate
 *  without implying more precision than a diurnal-curve model actually has. */
const STEP_MINUTES = 15

/**
 * Projects `zone`'s ambient temperature and humidity forward to `at`, using
 * the fitted forecast model's predicted *delta* between the zone's anchor
 * reading and `at` (see this module's doc comment for why anchored-delta
 * rather than the model's raw absolute prediction). `anchorPredicted` is the
 * model's prediction at the zone's own anchor timestamp — callers compute it
 * once and pass it through rather than recomputing it on every step.
 *
 * Shared by `forecastZoneWindow` (projects to the first 'safe' heat-index
 * crossing) and `forecastTimeToCritical` (projects to the first Heat Risk
 * Score 'critical' crossing) — both need the same projected-state shape, just
 * check a different threshold against it.
 */
function projectZoneState(zone: Zone, model: ForecastModel, anchorPredicted: number, at: Date): Zone {
  const delta = predictTemp(model, at) - anchorPredicted
  const projectedTemp = clampTemp(zone.ambient_temp_c + delta)
  const tempDelta = projectedTemp - zone.ambient_temp_c
  // Humidity forecast: same inverse-with-temperature relationship documented
  // in the mock generator's dry-heat model — an approximation, not a
  // humidity forecast in its own right.
  const projectedHumidity = Math.max(8, Math.min(55, zone.humidity_pct - tempDelta * 1.6))
  return {
    ...zone,
    ambient_temp_c: projectedTemp,
    humidity_pct: projectedHumidity,
    timestamp: at.toISOString(),
  }
}

export interface ZoneForecast {
  /** Hours ahead of the zone's last reading, fractional. */
  hoursAhead: number
  /** Projected timestamp at which status would first read 'safe'. */
  at: Date
  /** Pre-formatted "HH:MM", matching the trend chart's axis convention. */
  atLabel: string
  /** Projected NWS heat index at `at`, °C. */
  projectedHeatIndexC: number
}

/**
 * Projects a worker zone's ambient temperature forward using the zone's
 * trained forecast model (see `forecastModel.ts`) and returns the earliest
 * future point at which its heat-index status would fall to 'safe'.
 *
 * Returns `null` when the zone is already safe (nothing to forecast), or when
 * it doesn't clear the caution threshold within `hoursAhead`.
 */
export function forecastZoneWindow(zone: Zone, hoursAhead = 12): ZoneForecast | null {
  if (scoreWorkerRisk(zone).status === 'safe') return null

  const model = getForecastModel(zone)
  const anchor = new Date(zone.timestamp)
  const anchorPredicted = predictTemp(model, anchor)
  const steps = Math.round((hoursAhead * 60) / STEP_MINUTES)

  for (let step = 1; step <= steps; step += 1) {
    const at = new Date(anchor.getTime() + step * STEP_MINUTES * 60_000)
    const projected = projectZoneState(zone, model, anchorPredicted, at)
    const hi = heatIndexC(projected.ambient_temp_c, projected.humidity_pct)

    if (hi < HEAT_INDEX_THRESHOLDS.caution) {
      return {
        hoursAhead: (step * STEP_MINUTES) / 60,
        at,
        atLabel: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
        projectedHeatIndexC: Math.round(hi * 10) / 10,
      }
    }
  }

  return null
}

// ─── Predictive time-to-critical ────────────────────────────────────────────

/**
 * Projects `zone` forward (same model, same step cadence as
 * `forecastZoneWindow`) and returns the minutes-from-now at which its Heat
 * Risk Score (`heatRiskScore.ts`) would first cross into the 'critical' tier,
 * or `null` if it's already critical (nothing to project *into*) or doesn't
 * reach it within `hoursAhead`.
 *
 * This is the "managers love predictions more than notifications" line — see
 * where it's surfaced on `WorkerSafetyCard`/`CoolingCard` for a caution/high
 * zone that isn't critical yet.
 */
export function forecastTimeToCritical(zone: Zone, hoursAhead = 6): number | null {
  if (scoreToHeatRiskTier(computeHeatRiskScore(zone).score) === 'critical') return null

  const model = getForecastModel(zone)
  const anchor = new Date(zone.timestamp)
  const anchorPredicted = predictTemp(model, anchor)
  const steps = Math.round((hoursAhead * 60) / STEP_MINUTES)

  for (let step = 1; step <= steps; step += 1) {
    const at = new Date(anchor.getTime() + step * STEP_MINUTES * 60_000)
    const projected = projectZoneState(zone, model, anchorPredicted, at)
    if (scoreToHeatRiskTier(computeHeatRiskScore(projected).score) === 'critical') {
      return Math.max(0, Math.round((at.getTime() - Date.now()) / 60_000))
    }
  }

  return null
}

/**
 * The prominent, specific forward-risk line — "reaches critical in
 * approximately N minutes" — for a zone that's trending toward, but hasn't
 * yet reached, the Heat Risk Score's critical tier. Returns `null` exactly
 * when `forecastTimeToCritical` does (already critical, or not trending that
 * way within the window), so callers can treat "line to show" and "has a
 * projection" as the same check.
 */
export function describeTimeToCritical(zone: Zone, hoursAhead = 6): string | null {
  const minutes = forecastTimeToCritical(zone, hoursAhead)
  if (minutes === null) return null
  if (minutes < 1) {
    return `Based on current trend, ${zone.name} is about to reach critical.`
  }
  return `Based on current trend, ${zone.name} will reach critical in approximately ${minutes} min.`
}

// ─── Safe work duration / pull-out time ─────────────────────────────────────

export interface SafeWorkDurationEstimate {
  /** Minutes of safe continued work before a mandatory cooling break. `null`
   *  (alongside `immediatePullout: true`) means there is no safe further
   *  work window left. */
  minutes: number | null
  immediatePullout: boolean
  message: string
}

/** Base safe-work minutes for the caution tier, before trend adjustment —
 *  mirrors the "40 min work" already stated in `scoreWorkerRisk`'s
 *  caution-tier `workRest` string (riskScoring.ts). Kept as its own constant
 *  rather than parsed out of that string, but must stay numerically in sync
 *  with it. The danger tier doesn't need an equivalent constant: it always
 *  resolves to the immediate-pullout branch below, matching that same
 *  `workRest` string's "15 min work" already reading as a stopgap, not a
 *  sustainable cycle. */
const BASE_CAUTION_WORK_MINUTES = 40

/** A projected rise this fast (°C over `TREND_WINDOW_MIN`) shrinks the base
 *  window to its floor — beyond this the estimate bottoms out rather than
 *  continuing to shrink. */
const RAPID_RISE_C = 2
const TREND_WINDOW_MIN = 90
/** However fast conditions are rising, never estimate less than this many
 *  minutes for a caution-tier zone — below this it should already be read as
 *  the danger tier's immediate-pullout case, not a very short countdown. */
const MIN_CAUTION_MINUTES = 5

/**
 * Combines the current heat-index trend with the OSHA-style work/rest
 * guidance `scoreWorkerRisk` already computes into one specific, actionable
 * countdown: how much longer a crew can safely keep working before a
 * mandatory break, or whether they should be pulled now.
 *
 * `forecast` (from `forecastZoneWindow`, or `null`) is optional context, not
 * a required input to the countdown itself — when present, its "safe to
 * resume by ~HH:MM" projection is folded into the message as reassurance
 * about when conditions ease, alongside (not instead of) the countdown.
 *
 * Returns `null` for an already-safe zone (nothing to estimate).
 */
export function estimateSafeWorkDuration(
  worker: WorkerRisk,
  forecast: ZoneForecast | null,
): SafeWorkDurationEstimate | null {
  if (worker.status === 'safe') return null

  if (worker.status === 'danger') {
    return {
      minutes: null,
      immediatePullout: true,
      message:
        `Immediate pull-out recommended for ${worker.zone.name} — heat index ` +
        `${worker.heatIndexC.toFixed(1)} °C is already in the danger band.`,
    }
  }

  const trendDeltaC = projectedTrendDeltaC(worker.zone, TREND_WINDOW_MIN)
  const risingFactor = Math.max(0, Math.min(1, trendDeltaC / RAPID_RISE_C))
  // Shrinks up to 60% of the base window at the worst-case rise rate — never
  // all the way to 0 from trend alone; a zone that's actually crossed into
  // the danger tier hits the immediate-pullout branch above instead.
  const minutes = Math.max(MIN_CAUTION_MINUTES, Math.round(BASE_CAUTION_WORK_MINUTES * (1 - risingFactor * 0.6)))

  const trendNote = risingFactor > 0.15 ? ' Conditions are trending up, shortening the standard window.' : ''
  const forecastNote = forecast ? ` Conditions projected to ease back to safe by ~${forecast.atLabel}.` : ''

  return {
    minutes,
    immediatePullout: false,
    message:
      `Crew can safely continue in ${worker.zone.name} for approximately ${minutes} min before a ` +
      `mandatory cooling break.${trendNote}${forecastNote}`,
  }
}

export interface AlternateZoneSuggestion {
  zone: Zone
  distanceKm: number
}

/** Haversine distance, km. The facility is ~1 km across, so this mostly just
 *  gives a stable "nearest" ordering rather than real-world navigation. */
function distanceKm(a: Zone, b: Zone): number {
  const R = 6371
  const dLat = ((b.lat - a.lat) * Math.PI) / 180
  const dLon = ((b.lon - a.lon) * Math.PI) / 180
  const lat1 = (a.lat * Math.PI) / 180
  const lat2 = (b.lat * Math.PI) / 180
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Nearest zone that is currently safe — somewhere to move a crew right now.
 *
 * Prefers other outdoor zones (like-for-like relocation). Falls back to any
 * currently safe zone in the facility — e.g. an equipment room under design
 * load, which doubles as the "indoor break" space the danger-band
 * recommendation already points to — if no outdoor zone is currently safe.
 */
export function suggestAlternateZone(zone: Zone, allZones: Zone[]): AlternateZoneSuggestion | null {
  const others = allZones.filter((z) => z.zone_id !== zone.zone_id)

  const isSafe = (z: Zone): boolean => {
    if (z.kind === 'outdoor') return scoreWorkerRisk(z).status === 'safe'
    if (z.kind === 'office') return scoreOfficeRisk(z).status === 'comfortable'
    return scoreCoolingRisk(z).status === 'safe'
  }

  const outdoorSafe = others.filter((z) => z.kind === 'outdoor' && isSafe(z))
  const pool = outdoorSafe.length ? outdoorSafe : others.filter(isSafe)
  if (!pool.length) return null

  return pool.reduce<AlternateZoneSuggestion | null>((best, candidate) => {
    const distance = distanceKm(zone, candidate)
    return !best || distance < best.distanceKm ? { zone: candidate, distanceKm: distance } : best
  }, null)
}

/**
 * Composes the secondary "planning ahead" line shown under the urgent
 * recommendation on WorkerSafetyCard — combines a forecast recovery window
 * with a safe zone to relocate to right now, when either is available.
 *
 * Returns `null` when the zone is already safe, or when neither a forecast
 * nor an alternate zone applies (nothing useful to add to the urgent line).
 */
export function describeShiftPlan(zone: Zone, allZones: Zone[]): string | null {
  const forecast = forecastZoneWindow(zone)
  const alternate = suggestAlternateZone(zone, allZones)
  if (!forecast && !alternate) return null

  const parts: string[] = []
  if (forecast) {
    parts.push(
      `Outdoor work projected safe to resume in ${zone.name} by ~${forecast.atLabel} ` +
        `(HI ${forecast.projectedHeatIndexC.toFixed(1)}°C forecast).`,
    )
  }
  if (alternate) {
    parts.push(`${alternate.zone.name} is safe now if crew needs to relocate.`)
  }
  return parts.join(' ')
}

// ─── Critical-tier evacuation instructions ──────────────────────────────────

/**
 * Kind-appropriate evacuation/safety instructions for a zone that has just
 * crossed into the Heat Risk Score's Critical tier (see `heatRiskScore.ts`)
 * — the text shown on `CriticalEvacuationBanner`. Outdoor zones get a
 * concrete relocation target from `suggestAlternateZone` when one exists and
 * medical-urgency language; equipment zones get uptime-protection
 * instructions; office zones get comfort/facilities-response language —
 * deliberately NOT the same "evacuate, medical risk" framing as outdoor,
 * since an office reaching this tier is a severe HVAC/comfort failure, not
 * the same order of physical danger an open work site is (see
 * `OFFICE_INDEX_THRESHOLDS`'s doc comment in `riskScoring.ts`).
 */
export function describeEvacuationInstructions(zone: Zone, allZones: Zone[]): string {
  if (zone.kind === 'outdoor') {
    const alternate = suggestAlternateZone(zone, allZones)
    const destination = alternate ? alternate.zone.name : 'the nearest conditioned space'
    return (
      `Evacuate crew from ${zone.name} to ${destination} immediately. Do not resume work until ` +
      `conditions clear the caution threshold.`
    )
  }
  if (zone.kind === 'office') {
    const alternate = suggestAlternateZone(zone, allZones)
    const destination = alternate ? alternate.zone.name : 'another space'
    return (
      `Office comfort in ${zone.name} has reached a significant-impact level — ambient is well above a ` +
      `productive/comfortable range. Relocate staff to ${destination} if practical and escalate to ` +
      `facilities for emergency HVAC service.`
    )
  }
  return (
    `Critical uptime risk in ${zone.name} — verify redundant cooling is online, and prepare for graceful ` +
    `shutdown of non-critical load if conditions persist.`
  )
}
