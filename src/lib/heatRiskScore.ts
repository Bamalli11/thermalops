/**
 * Heat Risk Score — one explainable 0-100 number per zone, rolling up
 * everything else this app already knows about a zone's thermal state into a
 * single figure a facility manager can act on at a glance.
 *
 * Deliberately transparent, not a black box: every weight below is a plain
 * constant with a comment justifying it, and `computeHeatRiskScore` returns
 * the per-component point contributions alongside the total so the number is
 * always traceable back to *why*, not just *what*.
 *
 * ── Composite (weights sum to 100) ──────────────────────────────────────────
 *  · Ambient / heat-index band position   — up to 65 pts (the primary signal)
 *  · Humidity                             — up to  7 pts (secondary context)
 *  · Time-of-day / forecast trend         — up to 13 pts (forward-looking)
 *  · Historical escalation frequency      — up to 10 pts (structural pattern)
 *  · Manual inputs (load / occupancy)     — up to  5 pts (only if set)
 *
 * ── Why this isn't a fifth, disconnected scale ──────────────────────────────
 * `riskScoring.ts`'s existing three-tier `Severity` (good/warning/critical)
 * stays the source of truth for the badges and roll-ups that already exist —
 * this module doesn't replace or recompute it. What it *does* do is use the
 * exact same threshold constants (`HEAT_INDEX_THRESHOLDS`, `COOLING_THRESHOLDS`)
 * as the input to its own band-position curve, and that curve is calibrated
 * (see `MID_BAND`/`HI_BAND` below) so that a reading right at the existing
 * "caution"/"elevated" threshold lands right at this score's Safe→Caution
 * breakpoint (25), and a reading right at the existing "danger"/"uptime"
 * threshold lands right at this score's Caution→High Risk breakpoint (55).
 * The two systems agree at every point the old one already drew a line — the
 * new score just keeps going from there, using the trend/history/manual
 * context the old threshold check never had room for, to answer a sharper
 * question than "did it cross the line": *how* critical, really, right now.
 * That's also why crossing into this score's own top tier (Critical, 80+) is
 * deliberately harder than merely crossing the old 'danger'/'uptime_risk'
 * threshold — reaching it means the reading is well past that line, or still
 * climbing, or chronically recurring, not just past it once.
 */

import {
  findZoneContext,
  type Zone,
  type ZoneKind,
} from '../services/temperatureApi'
import {
  COOLING_BASELINE_C,
  COOLING_THRESHOLDS,
  HEAT_INDEX_THRESHOLDS,
  OFFICE_INDEX_THRESHOLDS,
  heatIndexC,
} from './riskScoring'
import { projectedTrendDeltaC } from './forecastModel'
import { getIncidentHistory } from './incidentHistory'

// ─── Tiers ───────────────────────────────────────────────────────────────────

export type HeatRiskTier = 'safe' | 'caution' | 'high' | 'critical'

/** Score breakpoints — the four-tier analog of `riskScoring.ts`'s
 *  `Severity`. See this module's doc comment for how these were calibrated
 *  against the existing threshold system rather than picked arbitrarily. */
export const HEAT_RISK_BREAKPOINTS = {
  caution: 25,
  high: 55,
  critical: 80,
} as const

export function scoreToHeatRiskTier(score: number): HeatRiskTier {
  if (score >= HEAT_RISK_BREAKPOINTS.critical) return 'critical'
  if (score >= HEAT_RISK_BREAKPOINTS.high) return 'high'
  if (score >= HEAT_RISK_BREAKPOINTS.caution) return 'caution'
  return 'safe'
}

/** Presentation metadata per tier, parallel to `riskScoring.ts`'s
 *  `SEVERITY_META`. `high` is the one genuinely new tier, sitting between the
 *  existing warning/critical hues — it reuses `--color-serious` (already
 *  defined in `index.css`'s fixed status ramp but unused until now) rather
 *  than inventing a new colour outside that ramp. Every tier still ships a
 *  glyph distinct from all the others, same accessibility rule as
 *  `SEVERITY_META`: colour never carries state alone. */
export const HEAT_RISK_TIER_META: Record<HeatRiskTier, { label: string; glyph: string; hex: string }> = {
  safe: { label: 'Safe', glyph: '●', hex: '#0ca30c' },
  caution: { label: 'Caution', glyph: '▲', hex: '#fab219' },
  high: { label: 'High risk', glyph: '◆', hex: '#ec835a' },
  critical: { label: 'Critical', glyph: '■', hex: '#d03b3b' },
}

// ─── Band-position curve (shared shape, per-kind thresholds) ───────────────

/** Fraction of the 65-pt band budget reached exactly at the existing
 *  caution/elevated threshold — calibrated so `MID_BAND * BAND_WEIGHT ≈ 25`,
 *  the Safe→Caution breakpoint. */
const MID_BAND = 0.38
/** Fraction of the band budget reached exactly at the existing
 *  danger/uptime threshold — calibrated so `HI_BAND * BAND_WEIGHT ≈ 55`, the
 *  Caution→High Risk breakpoint. */
const HI_BAND = 0.85

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t)
}

/**
 * Maps a raw value (heat index °C for outdoor zones, ambient °C for
 * equipment zones) onto 0-1 via a three-segment curve: comfortable→mid
 * (0→`MID_BAND`), mid→hi (`MID_BAND`→`HI_BAND`), and hi→beyond (`HI_BAND`→1,
 * saturating `beyondSpan` past `hi` — the same width as the mid→hi segment,
 * so the curve's three segments are evenly paced rather than the last one
 * dragging on indefinitely).
 */
function bandPosition(value: number, comfort: number, mid: number, hi: number): number {
  if (value <= comfort) return 0
  if (value <= mid) return lerp(0, MID_BAND, (value - comfort) / (mid - comfort))
  if (value <= hi) return lerp(MID_BAND, HI_BAND, (value - mid) / (hi - mid))
  const beyondSpan = hi - mid
  return lerp(HI_BAND, 1, (value - hi) / beyondSpan)
}

/** Below this heat index / ambient, risk is negligible — the curve's floor. */
const OUTDOOR_COMFORT_C = 24
/** Office zones are climate-controlled by default, so their comfort floor
 *  sits below outdoor's — a mildly warm but still air-conditioned office is
 *  genuinely lower-risk than an equivalent outdoor reading. */
const OFFICE_COMFORT_C = 20

/** Resolves a zone's heat index, preferring FortyGuard's own computed value
 *  when live mode supplied one (see `Zone.liveHeatIndexC`), same fallback
 *  rule `scoreWorkerRisk`/`scoreOfficeRisk` apply — kept as its own helper
 *  here rather than calling either of those, since this module needs the
 *  number for both outdoor and office zones without coupling to one
 *  particular status function. */
function resolvedHeatIndexC(zone: Zone): number {
  const live = zone.liveHeatIndexC
  return typeof live === 'number' && Number.isFinite(live) ? live : heatIndexC(zone.ambient_temp_c, zone.humidity_pct)
}

// ─── Humidity component ─────────────────────────────────────────────────────

/**
 * Outdoor zones: heat index already folds humidity in heavily, so this stays
 * a small secondary nudge for humidity beyond what's typical at a dry desert
 * site (compounds perceived exertion a bit past what the heat-index formula
 * alone communicates) — not a second full accounting of the same effect.
 *
 * Equipment zones have no heat index at all, so humidity is this score's
 * only humidity signal for them: a U-shaped band around the ASHRAE-style
 * "safe for electronics" range (~20-60% RH) — too dry risks electrostatic
 * discharge, too humid risks condensation/corrosion, both real equipment
 * risks independent of ambient temperature.
 */
function humidityComponent(kind: ZoneKind, humidityPct: number): number {
  if (kind === 'equipment') {
    const LOW = 20
    const HIGH = 60
    if (humidityPct >= LOW && humidityPct <= HIGH) return 0
    const distance = humidityPct < LOW ? LOW - humidityPct : humidityPct - HIGH
    return clamp01(distance / 25)
  }
  const MUGGY_FLOOR = 40
  if (humidityPct <= MUGGY_FLOOR) return 0
  return clamp01((humidityPct - MUGGY_FLOOR) / 40)
}

// ─── Trend component ─────────────────────────────────────────────────────────

/** A projected rise this fast (°C over the trend window) reads as
 *  maximally-concerning forward risk — beyond this the component saturates
 *  rather than continuing to grow, so one runaway projection can't dominate
 *  the whole score. A flat or falling trend contributes nothing (never
 *  negative — this is additive risk, not a bonus for improving conditions). */
const RAPID_RISE_C = 2.5

function trendComponent(zone: Zone): number {
  const deltaC = projectedTrendDeltaC(zone)
  return clamp01(deltaC / RAPID_RISE_C)
}

// ─── Historical escalation component ────────────────────────────────────────

/** Escalation episodes in the simulated week (see `incidentHistory.ts`) at or
 *  above which a zone's history alone maxes out this component — roughly
 *  "escalated most days", the bar `adaptationRecommendations.ts` already
 *  treats as chronic. */
const HISTORY_SATURATION_COUNT = 5

function historyComponent(zone: Zone): number {
  const ctx = findZoneContext(zone.zone_id)
  if (!ctx) return 0
  const history = getIncidentHistory(ctx.facility.facilityId, ctx.location.locationId)
  const count = history.filter((e) => e.zoneId === zone.zone_id).length
  return clamp01(count / HISTORY_SATURATION_COUNT)
}

// ─── Manual inputs (Part F) ──────────────────────────────────────────────────

/** Facility-manager-reported context for one zone — never sensor data, and
 *  never assumed present. Absence means absence: a zone with no manual input
 *  set simply doesn't get this component, rather than defaulting to a number
 *  ("50% load") that would silently masquerade as a real reading. */
export interface ManualZoneInputs {
  /** Equipment zones only — current server/rack load, 0-100. */
  serverLoadPct?: number
  /** Outdoor zones only — current headcount on site. */
  occupancyCount?: number
}

/** Server load above this is where reduced cooling margin starts counting —
 *  below it, load is assumed within normal operating range and contributes
 *  nothing extra. */
const LOAD_FLOOR_PCT = 50
/** Occupancy at/above this counts as this component's maximum — higher
 *  stakes (more people exposed), not a hotter reading, so it saturates
 *  rather than growing without bound for a large crew. */
const OCCUPANCY_SATURATION_COUNT = 20

function manualComponent(kind: ZoneKind, manual: ManualZoneInputs | undefined): number {
  if (!manual) return 0
  if (kind === 'equipment') {
    if (typeof manual.serverLoadPct !== 'number') return 0
    return clamp01((manual.serverLoadPct - LOAD_FLOOR_PCT) / (100 - LOAD_FLOOR_PCT))
  }
  if (typeof manual.occupancyCount !== 'number') return 0
  return clamp01(manual.occupancyCount / OCCUPANCY_SATURATION_COUNT)
}

// ─── Composite ───────────────────────────────────────────────────────────────

const BAND_WEIGHT = 65
const HUMIDITY_WEIGHT = 7
const TREND_WEIGHT = 13
const HISTORY_WEIGHT = 10
const MANUAL_WEIGHT = 5

export interface HeatRiskScoreBreakdown {
  zone: Zone
  score: number
  tier: HeatRiskTier
  /** Point contribution of each component, for transparency — these sum to
   *  `score` (before the final 0-100 clamp, which only ever bites at the very
   *  extreme end). */
  points: {
    band: number
    humidity: number
    trend: number
    history: number
    manual: number
  }
  /** Label of whichever component contributed the most points — the "why"
   *  a manager sees alongside the number, e.g. "current reading" vs
   *  "worsening trend" vs "repeat escalations". */
  dominantFactor: string
}

/**
 * Computes the composite Heat Risk Score for one zone. `manualInputs` is
 * optional and only ever nudges the score when actually set for this zone
 * (see `manualComponent`) — omit it entirely for any caller that doesn't have
 * (or shouldn't use) manager-reported context, such as the automatic
 * critical-tier escalation detector in `useFacilityTelemetry`, which reacts
 * to sensor+model-driven risk only.
 */
export function computeHeatRiskScore(zone: Zone, manualInputs?: ManualZoneInputs): HeatRiskScoreBreakdown {
  // Equipment zones score against raw ambient (cooling-load framing); both
  // people-occupied kinds (outdoor, office) score against heat index —
  // office zones are exposed people too, just indoors and to a different
  // baseline (see `OFFICE_INDEX_THRESHOLDS`'s own doc comment).
  const value = zone.kind === 'equipment' ? zone.ambient_temp_c : resolvedHeatIndexC(zone)
  // Equipment zones use `COOLING_BASELINE_C` (25 °C, the same design
  // baseline `estimateCoolingLoadIncrease` measures from) as their comfort
  // floor — the direct equipment analog of outdoor's `OUTDOOR_COMFORT_C`.
  const { comfort, mid, hi } =
    zone.kind === 'equipment'
      ? { comfort: COOLING_BASELINE_C, mid: COOLING_THRESHOLDS.elevated, hi: COOLING_THRESHOLDS.uptime }
      : zone.kind === 'office'
        ? { comfort: OFFICE_COMFORT_C, mid: OFFICE_INDEX_THRESHOLDS.reducedProductivity, hi: OFFICE_INDEX_THRESHOLDS.significantImpact }
        : { comfort: OUTDOOR_COMFORT_C, mid: HEAT_INDEX_THRESHOLDS.caution, hi: HEAT_INDEX_THRESHOLDS.danger }
  const band = bandPosition(value, comfort, mid, hi)

  const humidity = humidityComponent(zone.kind, zone.humidity_pct)
  const trend = trendComponent(zone)
  const history = historyComponent(zone)
  const manual = manualComponent(zone.kind, manualInputs)

  const points = {
    band: Math.round(band * BAND_WEIGHT * 10) / 10,
    humidity: Math.round(humidity * HUMIDITY_WEIGHT * 10) / 10,
    trend: Math.round(trend * TREND_WEIGHT * 10) / 10,
    history: Math.round(history * HISTORY_WEIGHT * 10) / 10,
    manual: Math.round(manual * MANUAL_WEIGHT * 10) / 10,
  }

  const raw = points.band + points.humidity + points.trend + points.history + points.manual
  const score = Math.round(Math.max(0, Math.min(100, raw)))
  const tier = scoreToHeatRiskTier(score)

  const factorLabels: Record<keyof typeof points, string> = {
    band: 'current reading',
    humidity: 'humidity',
    trend: 'worsening trend',
    history: 'repeat escalations',
    manual: zone.kind === 'equipment' ? 'reported server load' : 'reported occupancy',
  }
  const dominantKey = (Object.keys(points) as (keyof typeof points)[]).reduce((best, key) =>
    points[key] > points[best] ? key : best,
  )
  const dominantFactor = factorLabels[dominantKey]

  return { zone, score, tier, points, dominantFactor }
}

/** Worst (highest-scoring) zone across a facility — used to roll a Heat Risk
 *  Score up to the facility-level header badge alongside (not replacing) the
 *  existing `FacilityRisk` badge. Returns `null` for an empty zone list
 *  (nothing loaded yet). */
export function worstHeatRiskAcrossZones(
  zones: Zone[],
  manualInputs?: Map<string, ManualZoneInputs>,
): HeatRiskScoreBreakdown | null {
  if (!zones.length) return null
  return zones
    .map((z) => computeHeatRiskScore(z, manualInputs?.get(z.zone_id)))
    .reduce((worst, cur) => (cur.score > worst.score ? cur : worst))
}
