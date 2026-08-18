/**
 * Equipment diagnosis via thermal-pattern inference.
 *
 * CRITICAL framing: there is no UPS/AC/power sensor anywhere in this app or
 * the real FortyGuard API it's built on — every output here is an *inference*
 * drawn from the zone's own ambient-temperature trend against the normal
 * diurnal curve it's expected to follow, never a direct equipment reading.
 * Every returned diagnosis carries `disclaimer` verbatim for exactly that
 * reason, and every `detail` sentence uses "possible"/"may indicate"/
 * "recommend inspecting" language rather than asserting a confirmed fault —
 * matching the honesty standard `businessImpact.ts`'s "estimate" language and
 * `adaptationRecommendations.ts`'s ranged-not-precise numbers already hold
 * this app's other inferred/predicted outputs to.
 *
 * Detection compares the zone's actual trailing ambient history
 * (`fetchZoneHistory`, already fetched for `CoolingCard`'s trend chart)
 * against what the location's own diurnal model (`diurnalOffset`,
 * `resolveClimateProfile` — the same climate shape `forecastModel.ts` and
 * `incidentHistory.ts` already train and simulate against) says ambient
 * *should* be doing at this time of day. Three patterns are checked, in
 * order of how actionable they are; if none fire, this returns `null`
 * rather than forcing a diagnosis onto ordinary readings.
 */

import {
  diurnalOffset,
  findZoneContext,
  resolveClimateProfile,
  type ClimateProfile,
  type TempSample,
  type Zone,
} from '../services/temperatureApi'

export type EquipmentDiagnosisKind = 'cooling_degradation' | 'airflow_restriction' | 'unstable_pattern'

export interface EquipmentDiagnosis {
  kind: EquipmentDiagnosisKind
  /** Short label suitable for prepending to a card headline, e.g. "Possible
   *  cooling system degradation detected". */
  headline: string
  /** Full sentence(s) — the diagnosis plus a concrete recommendation. */
  detail: string
  /** Always present, always rendered — the honesty line every inferred
   *  output in this module carries. Kept as a separate field (rather than
   *  concatenated into `detail`) so callers can style it as a distinct,
   *  smaller/muted sub-line without string-splitting `detail`. */
  disclaimer: string
}

const DISCLAIMER = 'Inferred from thermal pattern — not a direct equipment sensor reading.'

/** Need at least this many trailing samples for a trend comparison to mean
 *  anything — `fetchZoneHistory`'s default 8-hour window gives 9. */
const MIN_SAMPLES = 4

/** Trailing window (hours) the rapid-rise check looks at — recent enough to
 *  reflect a developing fault, long enough not to fire on ordinary sample
 *  noise. */
const RISE_WINDOW_HOURS = 3
/** °C/hour of *extra* rise — actual minus what the diurnal curve alone
 *  predicts for the same window — before flagging possible cooling
 *  degradation. */
const DEGRADATION_EXCESS_C_PER_HR = 1.4

/** How far (hours) from the profile's diurnal trough still counts as "should
 *  be in its normal overnight cooling window". */
const TROUGH_WINDOW_HOURS = 3
/** The diurnal curve's own expected cooling rate must be at least this
 *  negative (°C/hr) for "should be cooling off" to apply — near the trough
 *  itself the curve is nearly flat, which isn't a meaningful expectation to
 *  hold a real reading to. */
const EXPECTED_COOLING_FLOOR_C_PER_HR = -0.25
/** Actual trailing rate at/above this (°C/hr) while the curve expects
 *  meaningful cooling reads as "not following the normal overnight pattern". */
const STUCK_RATE_C_PER_HR = -0.1

/** Consecutive-delta sign-reversal ratio above which a trailing history
 *  reads as oscillating rather than following the normal single-rise/
 *  single-fall diurnal wobble. */
const OSCILLATION_REVERSAL_RATIO = 0.5

/** Numerically estimates the diurnal curve's own instantaneous rate of
 *  change (°C/hour) at `at`, via a small centered difference — used as the
 *  "what should be happening right now" baseline every pattern check
 *  compares the zone's actual trailing rate against. */
function expectedRateCPerHr(at: Date, profile: ClimateProfile): number {
  const before = diurnalOffset(new Date(at.getTime() - 30 * 60_000), profile)
  const after = diurnalOffset(new Date(at.getTime() + 30 * 60_000), profile)
  return after - before
}

/**
 * Detects an honest, labeled thermal-pattern anomaly for one equipment
 * zone's real ambient trend, or `null` if the trailing history looks like
 * ordinary diurnal behavior.
 */
export function diagnoseEquipmentZone(zone: Zone, history: TempSample[]): EquipmentDiagnosis | null {
  if (zone.kind !== 'equipment') return null
  if (history.length < MIN_SAMPLES) return null

  const ctx = findZoneContext(zone.zone_id)
  if (!ctx) return null
  const profile = resolveClimateProfile(ctx.location.climateProfile)

  const sorted = [...history].sort((a, b) => a.t - b.t)
  const last = sorted[sorted.length - 1]
  const lastAt = new Date(last.t)

  // ── 1. Rapid sustained rise beyond what the diurnal curve alone explains ──
  const windowStart = last.t - RISE_WINDOW_HOURS * 3_600_000
  const windowSamples = sorted.filter((s) => s.t >= windowStart)
  if (windowSamples.length >= 2) {
    const first = windowSamples[0]
    const hoursSpan = (last.t - first.t) / 3_600_000
    if (hoursSpan >= 1) {
      const actualRateCPerHr = (last.ambient_temp_c - first.ambient_temp_c) / hoursSpan
      const expectedRate = expectedRateCPerHr(lastAt, profile)
      const excess = actualRateCPerHr - expectedRate
      if (actualRateCPerHr > 0 && excess >= DEGRADATION_EXCESS_C_PER_HR) {
        return {
          kind: 'cooling_degradation',
          headline: 'Possible cooling system degradation detected',
          detail:
            `Ambient in ${zone.name} has climbed ${actualRateCPerHr.toFixed(1)} °C/h over the last ` +
            `${RISE_WINDOW_HOURS} h — about ${excess.toFixed(1)} °C/h faster than expected for time of ` +
            `day. Recommend inspecting the AC/cooling unit.`,
          disclaimer: DISCLAIMER,
        }
      }
    }
  }

  // ── 2. Plateau at an unusually high floor during a normally-cool window ──
  const hourNow = lastAt.getHours() + lastAt.getMinutes() / 60
  const trough = profile.diurnalTroughHour
  const hoursFromTrough = Math.min(Math.abs(hourNow - trough), 24 - Math.abs(hourNow - trough))
  if (hoursFromTrough <= TROUGH_WINDOW_HOURS) {
    const expectedRate = expectedRateCPerHr(lastAt, profile)
    if (expectedRate <= EXPECTED_COOLING_FLOOR_C_PER_HR) {
      const first = sorted[0]
      const hoursSpan = (last.t - first.t) / 3_600_000
      if (hoursSpan >= 1) {
        const actualRateCPerHr = (last.ambient_temp_c - first.ambient_temp_c) / hoursSpan
        if (actualRateCPerHr >= STUCK_RATE_C_PER_HR) {
          return {
            kind: 'airflow_restriction',
            headline: 'Possible blocked ventilation or airflow restriction',
            detail:
              `${zone.name} is normally cooling off around this time of day, but ambient has held near ` +
              `${last.ambient_temp_c.toFixed(1)} °C instead of dropping — not following the normal ` +
              `overnight cooling pattern. Recommend inspecting for blocked vents or airflow restriction.`,
            disclaimer: DISCLAIMER,
          }
        }
      }
    }
  }

  // ── 3. Rapid oscillation / instability ─────────────────────────────────
  if (sorted.length >= MIN_SAMPLES + 1) {
    const deltas: number[] = []
    for (let i = 1; i < sorted.length; i += 1) {
      deltas.push(sorted[i].ambient_temp_c - sorted[i - 1].ambient_temp_c)
    }
    let reversals = 0
    for (let i = 1; i < deltas.length; i += 1) {
      if (deltas[i] === 0 || deltas[i - 1] === 0) continue
      if (Math.sign(deltas[i]) !== Math.sign(deltas[i - 1])) reversals += 1
    }
    const reversalRatio = deltas.length > 1 ? reversals / (deltas.length - 1) : 0
    if (reversalRatio >= OSCILLATION_REVERSAL_RATIO) {
      return {
        kind: 'unstable_pattern',
        headline: 'Unstable thermal pattern detected',
        detail:
          `Ambient in ${zone.name} has been swinging up and down rather than following a smooth diurnal ` +
          `curve — may indicate an intermittent cooling system fault. Recommend inspection.`,
        disclaimer: DISCLAIMER,
      }
    }
  }

  return null
}
