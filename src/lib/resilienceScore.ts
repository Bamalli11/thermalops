/**
 * Resilience Score — a facility- (and portfolio-) level track record of how
 * well a site handles heat exposure over time. This is a DIFFERENT score
 * from `heatRiskScore.ts`'s live Heat Risk Score, deliberately never
 * combined with it:
 *
 *   Heat Risk Score  → "what's happening right now, per zone" — a live
 *                        snapshot that changes every poll.
 *   Resilience Score → "how well does this facility handle heat over time"
 *                        — a track record built from a simulated week's
 *                        pattern of escalations, responses, and investment,
 *                        that only moves as that history changes.
 *
 * An underwriter or investor reading this wants the track record, not
 * today's weather — see `ResilienceScoreCard`'s subtitle, which states this
 * distinction in the UI too, since two differently-named "scores" in one
 * app needs to read as intentional.
 *
 * ── Composite (weights sum to 100) ──────────────────────────────────────
 *  · Exposure severity        — 35 pts — how often, and how badly, this
 *    facility's zones escalate (`incidentHistory.ts`'s simulated week).
 *  · Response effectiveness   — 30 pts — how fast episodes close out, and
 *    how often they get an active response rather than just clearing on
 *    their own.
 *  · Adaptation investment    — 20 pts — of this facility's chronically-
 *    escalating zones, how many have a structural fix actually marked
 *    "planned" (`adaptationRecommendations.ts`), not just reacted to.
 *  · Predictive readiness     — 15 pts — approximated (see below).
 *
 * ── The predictive-readiness approximation, honestly ────────────────────
 * There's no clean historical measure of "did this facility act on a
 * warning before it escalated further" — `incidentHistory.ts`'s simulated
 * week records *that* an episode got a response and how it was eventually
 * closed, not the time lag between a specific warning and the response to
 * it. Rather than fabricate that measure, this component is instead
 * computed from THIS SESSION's real action log: for every `alert_sent` /
 * `evacuation_notice` entry, did an actionable response
 * (acknowledge/dispatch/defer_maintenance/intervention) land on the same
 * zone within `READINESS_RESPONSE_WINDOW_MIN`? That's a genuine behavioral
 * signal, but a thin one early in a session — with zero warnings observed
 * yet, it falls back to a neutral (not punitive) default rather than
 * asserting a real measurement. See `predictiveSampleSize` on the returned
 * breakdown, which the UI uses to caveat a low-sample score.
 *
 * ── Why some facilities only get a partial score ────────────────────────
 * `useActionLog` is scoped to whichever one (facility, location) is
 * currently selected — a facility the operator isn't looking at right now
 * has no live action log anywhere in this app (see that hook's own doc
 * comment). Adaptation investment and predictive readiness both need one,
 * so `computeFacilityResilienceScore` accepts `actionLog: null` for any
 * facility without one: exposure and response are rescaled to fill the
 * full 100 points on their own, `partial: true` is set on the result, and
 * every caller (leaderboard, portfolio aggregate) surfaces that instead of
 * silently guessing. The single-facility `ResilienceScoreCard` is the one
 * place with a real action log to score against, so it's the only place
 * the full 4-component score ever appears. The portfolio-wide aggregate
 * uses the reduced score for every facility uniformly, on purpose — mixing
 * full and partial scores into one average would make the portfolio number
 * jump around purely because of which facility happens to be selected in
 * the UI, not because anything about the portfolio actually changed.
 */

import { getIncidentHistory, type IncidentEvent } from './incidentHistory'
import { analyzeZonePattern } from './adaptationRecommendations'
import type { ActionLogEntry, ActionType } from '../hooks/useActionLog'
import type { Facility } from '../services/temperatureApi'

// ─── Grade ───────────────────────────────────────────────────────────────────

export type ResilienceGrade = 'A' | 'B' | 'C' | 'D' | 'F'

/**
 * Letter grade over the raw number — this score is explicitly
 * insurer/investor-facing, and a letter grade is the more scannable,
 * industry-familiar convention for that audience (credit ratings,
 * efficiency labels) than a bare 0-100 figure, which is the Heat Risk
 * Score's own convention for its live-operations audience. The number is
 * still returned alongside the grade for anyone who wants the precision.
 */
export function scoreToGrade(score: number): ResilienceGrade {
  if (score >= 90) return 'A'
  if (score >= 80) return 'B'
  if (score >= 70) return 'C'
  if (score >= 60) return 'D'
  return 'F'
}

export const RESILIENCE_GRADE_META: Record<ResilienceGrade, { label: string; hex: string }> = {
  A: { label: 'Excellent', hex: '#0ca30c' },
  B: { label: 'Good', hex: '#5fb32f' },
  C: { label: 'Fair', hex: '#fab219' },
  D: { label: 'Weak', hex: '#ec835a' },
  F: { label: 'Poor', hex: '#d03b3b' },
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

// ─── Component 1: exposure severity ─────────────────────────────────────────

/** Weighted escalations/day at or above which exposure scores zero —
 *  roughly "every zone escalates, and deeply, daily." A critical episode
 *  counts double a warning-only one, since exposure severity should track
 *  more than raw event count. */
const EXPOSURE_WORST_PER_DAY = 3

function exposureFraction(events: IncidentEvent[], daysObserved: number): number {
  if (daysObserved <= 0) return 0.5
  const weighted = events.reduce((sum, e) => sum + (e.severityReached === 'critical' ? 2 : 1), 0)
  const perDay = weighted / daysObserved
  return clamp01(1 - perDay / EXPOSURE_WORST_PER_DAY)
}

// ─── Component 2: response effectiveness ────────────────────────────────────

/** Time-to-resolution at/below which speed scores full marks, and at/above
 *  which it scores zero — linear between. */
const RESPONSE_FAST_MIN = 20
const RESPONSE_SLOW_MIN = 180

function responseFraction(events: IncidentEvent[]): number {
  const resolved = events.filter((e) => e.resolved && e.timeToResolutionMin !== null)
  const speedFraction = resolved.length
    ? clamp01(
        1 -
          (resolved.reduce((s, e) => s + (e.timeToResolutionMin ?? 0), 0) / resolved.length - RESPONSE_FAST_MIN) /
            (RESPONSE_SLOW_MIN - RESPONSE_FAST_MIN),
      )
    : 0.5 // no resolved episodes to measure yet — neutral, not punitive
  // Coverage: fraction of every episode (resolved or not) that got an
  // active response rather than clearing (or sitting) with none logged.
  const coverageFraction = events.length ? events.filter((e) => e.response !== 'none').length / events.length : 0.5
  return speedFraction * 0.5 + coverageFraction * 0.5
}

// ─── Component 3: adaptation investment ─────────────────────────────────────

function adaptationFraction(log: ActionLogEntry[], chronicZoneIds: string[]): number {
  if (chronicZoneIds.length === 0) return 1 // nothing chronic to invest against
  const plannedZoneIds = new Set(log.filter((e) => e.type === 'adaptation_planned').map((e) => e.zoneId))
  const covered = chronicZoneIds.filter((id) => plannedZoneIds.has(id)).length
  return clamp01(covered / chronicZoneIds.length)
}

// ─── Component 4: predictive readiness (approximated — see module doc) ─────

/** Mirrors `useActionLog`'s own private `ACTIONABLE_TYPES` — kept as a
 *  separate local list rather than importing a non-exported constant, the
 *  same small-mirrored-constant tolerance `riskScoring.ts`'s `SEVERITY_META`
 *  hexes already have against `index.css`. */
const ACTIONABLE_TYPES: readonly ActionType[] = ['acknowledge', 'dispatch', 'defer_maintenance', 'intervention']

/** Minutes after a warning within which a logged actionable response counts
 *  as "acted on before further escalation" — generous enough for real
 *  supervisor reaction time, tight enough to mean something. */
const READINESS_RESPONSE_WINDOW_MIN = 10

function predictiveReadinessFraction(log: ActionLogEntry[]): { fraction: number; sampleSize: number } {
  const warnings = log.filter((e) => e.type === 'alert_sent' || e.type === 'evacuation_notice')
  if (warnings.length === 0) return { fraction: 0.5, sampleSize: 0 }

  let actedOn = 0
  for (const warning of warnings) {
    const respondedFast = log.some(
      (e) =>
        e.zoneId === warning.zoneId &&
        ACTIONABLE_TYPES.includes(e.type) &&
        e.timestamp.getTime() >= warning.timestamp.getTime() &&
        e.timestamp.getTime() - warning.timestamp.getTime() <= READINESS_RESPONSE_WINDOW_MIN * 60_000,
    )
    if (respondedFast) actedOn += 1
  }
  return { fraction: clamp01(actedOn / warnings.length), sampleSize: warnings.length }
}

// ─── Weights ─────────────────────────────────────────────────────────────────

const W_EXPOSURE = 35
const W_RESPONSE = 30
const W_ADAPTATION = 20
const W_PREDICTIVE = 15

const FACTOR_LABEL = {
  exposure: 'escalation exposure',
  response: 'response effectiveness',
  adaptation: 'adaptation investment',
  predictive: 'predictive readiness',
} as const

export type ResilienceTrend = 'improving' | 'declining' | 'flat'

export interface ResilienceScoreBreakdown {
  score: number
  grade: ResilienceGrade
  points: { exposure: number; response: number; adaptation: number; predictive: number }
  /** True when `actionLog` was unavailable — adaptation and predictive
   *  readiness are omitted rather than guessed, and exposure/response are
   *  rescaled to fill the full 100 points alone. See module doc comment. */
  partial: boolean
  strongestFactor: string
  weakestFactor: string
  /** Alerts observed this session usable for the predictive-readiness
   *  check — 0 means that component fell back to its neutral default. */
  predictiveSampleSize: number
  trend: ResilienceTrend
  /** This week's vs. the prior week's reduced (exposure+response only)
   *  score, in points — the number behind `trend`. Always comparable across
   *  facilities regardless of `partial`, since it never touches the
   *  action-log-based components. */
  trendDeltaPts: number
}

function gatherEvents(facility: Facility, daysObserved: number): IncidentEvent[] {
  return facility.locations.flatMap((loc) => getIncidentHistory(facility.facilityId, loc.locationId, daysObserved))
}

/** This-week-vs-last-week trend, built from a 14-day pull of the same
 *  generator (`getIncidentHistory`'s own `days` parameter, not a separate
 *  history source) split at the 7-day mark, comparing the reduced
 *  (exposure+response only) score between the two halves — the two
 *  components that don't depend on a real, session-scoped action log, so
 *  this stays meaningful (and comparable across facilities) regardless of
 *  which facility's action log is currently available. */
function computeTrend(facility: Facility): { trend: ResilienceTrend; trendDeltaPts: number } {
  const TREND_WINDOW_DAYS = 14
  const HALF_DAYS = TREND_WINDOW_DAYS / 2
  const cutoff = Date.now() - HALF_DAYS * 86_400_000

  const all = facility.locations.flatMap((loc) =>
    getIncidentHistory(facility.facilityId, loc.locationId, TREND_WINDOW_DAYS),
  )
  const thisWeek = all.filter((e) => new Date(e.date).getTime() >= cutoff)
  const lastWeek = all.filter((e) => new Date(e.date).getTime() < cutoff)

  const reducedScore = (events: IncidentEvent[]): number => {
    const exposure = exposureFraction(events, HALF_DAYS)
    const response = responseFraction(events)
    return Math.round(((exposure * W_EXPOSURE + response * W_RESPONSE) * 100) / (W_EXPOSURE + W_RESPONSE))
  }

  const thisWeekScore = reducedScore(thisWeek)
  const lastWeekScore = reducedScore(lastWeek)
  const delta = thisWeekScore - lastWeekScore

  const FLAT_THRESHOLD_PTS = 3
  const trend: ResilienceTrend = delta > FLAT_THRESHOLD_PTS ? 'improving' : delta < -FLAT_THRESHOLD_PTS ? 'declining' : 'flat'
  return { trend, trendDeltaPts: delta }
}

/**
 * Computes one facility's Resilience Score. Pass the real `actionLog.log`
 * for whichever (facility, location) is currently selected in the app to
 * get the full 4-component score; pass `null` for any other facility (see
 * module doc comment) to get the honest reduced 2-component version.
 */
export function computeFacilityResilienceScore(
  facility: Facility,
  actionLog: ActionLogEntry[] | null,
  daysObserved = 7,
): ResilienceScoreBreakdown {
  const events = gatherEvents(facility, daysObserved)
  const exposure = exposureFraction(events, daysObserved)
  const response = responseFraction(events)
  const { trend, trendDeltaPts } = computeTrend(facility)

  if (actionLog === null) {
    const points = {
      exposure: Math.round((exposure * W_EXPOSURE * 100) / (W_EXPOSURE + W_RESPONSE)),
      response: Math.round((response * W_RESPONSE * 100) / (W_EXPOSURE + W_RESPONSE)),
      adaptation: 0,
      predictive: 0,
    }
    const score = Math.max(0, Math.min(100, Math.round(points.exposure + points.response)))
    const active = { exposure: points.exposure, response: points.response } as const
    const activeEntries = Object.entries(active) as [keyof typeof active, number][]
    const best = activeEntries.reduce((a, b) => (b[1] > a[1] ? b : a))
    const worst = activeEntries.reduce((a, b) => (b[1] < a[1] ? b : a))

    return {
      score,
      grade: scoreToGrade(score),
      points,
      partial: true,
      strongestFactor: FACTOR_LABEL[best[0]],
      weakestFactor: FACTOR_LABEL[worst[0]],
      predictiveSampleSize: 0,
      trend,
      trendDeltaPts,
    }
  }

  const zoneIds = facility.locations.flatMap((loc) => loc.zones.map((z) => z.zone_id))
  const chronicZoneIds = zoneIds.filter((id) => analyzeZonePattern(id, events, daysObserved)?.chronic)
  const adaptation = adaptationFraction(actionLog, chronicZoneIds)
  const { fraction: predictive, sampleSize } = predictiveReadinessFraction(actionLog)

  const points = {
    exposure: Math.round(exposure * W_EXPOSURE * 10) / 10,
    response: Math.round(response * W_RESPONSE * 10) / 10,
    adaptation: Math.round(adaptation * W_ADAPTATION * 10) / 10,
    predictive: Math.round(predictive * W_PREDICTIVE * 10) / 10,
  }
  const score = Math.max(
    0,
    Math.min(100, Math.round(points.exposure + points.response + points.adaptation + points.predictive)),
  )

  const entries = Object.entries(points) as [keyof typeof points, number][]
  const best = entries.reduce((a, b) => (b[1] > a[1] ? b : a))
  const worst = entries.reduce((a, b) => (b[1] < a[1] ? b : a))

  return {
    score,
    grade: scoreToGrade(score),
    points,
    partial: false,
    strongestFactor: FACTOR_LABEL[best[0]],
    weakestFactor: FACTOR_LABEL[worst[0]],
    predictiveSampleSize: sampleSize,
    trend,
    trendDeltaPts,
  }
}

/**
 * Portfolio-wide Resilience Score — the average of every facility's reduced
 * (exposure+response only, `actionLog: null`) score, uniformly, regardless
 * of which facility is currently selected in the single-facility view. See
 * module doc comment for why this deliberately never mixes in a full
 * 4-component score even for the selected facility.
 */
export function computePortfolioResilienceScore(facilities: Facility[], daysObserved = 7): ResilienceScoreBreakdown {
  if (facilities.length === 0) {
    return {
      score: 0,
      grade: 'F',
      points: { exposure: 0, response: 0, adaptation: 0, predictive: 0 },
      partial: true,
      strongestFactor: FACTOR_LABEL.exposure,
      weakestFactor: FACTOR_LABEL.exposure,
      predictiveSampleSize: 0,
      trend: 'flat',
      trendDeltaPts: 0,
    }
  }

  const perFacility = facilities.map((f) => computeFacilityResilienceScore(f, null, daysObserved))
  const avg = (pick: (b: ResilienceScoreBreakdown) => number) =>
    Math.round((perFacility.reduce((sum, b) => sum + pick(b), 0) / perFacility.length) * 10) / 10

  const points = {
    exposure: avg((b) => b.points.exposure),
    response: avg((b) => b.points.response),
    adaptation: 0,
    predictive: 0,
  }
  const score = Math.round(avg((b) => b.score))
  const trendDeltaPts = Math.round(avg((b) => b.trendDeltaPts) * 10) / 10
  const FLAT_THRESHOLD_PTS = 3
  const trend: ResilienceTrend =
    trendDeltaPts > FLAT_THRESHOLD_PTS ? 'improving' : trendDeltaPts < -FLAT_THRESHOLD_PTS ? 'declining' : 'flat'

  const active = { exposure: points.exposure, response: points.response } as const
  const activeEntries = Object.entries(active) as [keyof typeof active, number][]
  const best = activeEntries.reduce((a, b) => (b[1] > a[1] ? b : a))
  const worst = activeEntries.reduce((a, b) => (b[1] < a[1] ? b : a))

  return {
    score,
    grade: scoreToGrade(score),
    points,
    partial: true,
    strongestFactor: FACTOR_LABEL[best[0]],
    weakestFactor: FACTOR_LABEL[worst[0]],
    predictiveSampleSize: 0,
    trend,
    trendDeltaPts,
  }
}
