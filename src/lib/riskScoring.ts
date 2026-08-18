/**
 * Risk models for the two things a facility manager has to answer at once:
 * is the equipment safe, and are the people safe.
 *
 * Both models reduce to a shared three-step `Severity` so they can be rolled up
 * into one facility-level badge. Domain labels stay distinct ("Uptime risk" vs
 * "Danger") because the two audiences act on different things.
 */

import { USE_LIVE_API, type Zone } from '../services/temperatureApi'

// ─── Shared severity ────────────────────────────────────────────────────────

/** Maps 1:1 onto the fixed status colour ramp in `index.css`. */
export type Severity = 'good' | 'warning' | 'critical'

/** Exported so anything ranking severities (e.g. `PortfolioView` sorting
 *  facilities worst-first) uses this same ordering instead of a parallel copy. */
export const SEVERITY_RANK: Record<Severity, number> = {
  good: 0,
  warning: 1,
  critical: 2,
}

export function worstSeverity(severities: Severity[]): Severity {
  return severities.reduce<Severity>(
    (worst, s) => (SEVERITY_RANK[s] > SEVERITY_RANK[worst] ? s : worst),
    'good',
  )
}

/**
 * Presentation metadata per severity.
 *
 * `glyph` is not decoration — red and green are indistinguishable under
 * deuteranopia, so the glyph and label are what actually carry the state.
 * Never render the colour without them.
 */
export const SEVERITY_META: Record<
  Severity,
  { token: string; glyph: string; hex: string }
> = {
  good: { token: 'good', glyph: '●', hex: '#0ca30c' },
  warning: { token: 'warning', glyph: '▲', hex: '#fab219' },
  critical: { token: 'critical', glyph: '■', hex: '#d03b3b' },
}

// ─── 1. Cooling-load risk (equipment zones) ─────────────────────────────────

/** Ambient temperature at which the cooling plant is specified to operate. */
export const COOLING_BASELINE_C = 25

export const COOLING_THRESHOLDS = {
  /** At or above this, the plant is working measurably harder. */
  elevated: 38,
  /** At or above this, headroom is gone and uptime is at risk. */
  uptime: 42,
} as const

export type CoolingStatus = 'safe' | 'elevated' | 'uptime_risk'

export interface CoolingRisk {
  zone: Zone
  status: CoolingStatus
  severity: Severity
  /** Human label for the status chip. */
  label: string
  /** Estimated increase in cooling load vs the 25 °C design baseline, %. */
  loadIncreasePct: number
  /** °C of headroom before the next threshold; negative once past it. */
  headroomC: number
  detail: string
}

/**
 * Estimated cooling-load increase relative to the design baseline.
 *
 * Linear ~3.6%/°C captures the extra heat the plant has to reject; the
 * quadratic term above 38 °C captures compressor efficiency falling off as
 * condenser approach temperature narrows. This is a demo-grade approximation,
 * not a substitute for the chiller's own performance curve.
 */
export function estimateCoolingLoadIncrease(ambientC: number): number {
  if (ambientC <= COOLING_BASELINE_C) return 0
  const linear = (ambientC - COOLING_BASELINE_C) * 3.6
  const overrun = Math.max(0, ambientC - COOLING_THRESHOLDS.elevated)
  return Math.round(linear + overrun * overrun * 0.35)
}

export function scoreCoolingRisk(zone: Zone): CoolingRisk {
  const t = zone.ambient_temp_c
  const loadIncreasePct = estimateCoolingLoadIncrease(t)

  if (t >= COOLING_THRESHOLDS.uptime) {
    return {
      zone,
      status: 'uptime_risk',
      severity: 'critical',
      label: 'Uptime risk',
      loadIncreasePct,
      headroomC: Math.round((COOLING_THRESHOLDS.uptime - t) * 10) / 10,
      detail:
        `Ambient ${t.toFixed(1)} °C is past the ${COOLING_THRESHOLDS.uptime} °C ceiling. ` +
        `Cooling demand is ~${loadIncreasePct}% over design baseline and the plant has no ` +
        `headroom left. Verify redundant units are online and stage non-critical loads down.`,
    }
  }

  if (t >= COOLING_THRESHOLDS.elevated) {
    return {
      zone,
      status: 'elevated',
      severity: 'warning',
      label: 'Elevated load',
      loadIncreasePct,
      headroomC: Math.round((COOLING_THRESHOLDS.uptime - t) * 10) / 10,
      detail:
        `Ambient ${t.toFixed(1)} °C is drawing ~${loadIncreasePct}% more cooling than design ` +
        `baseline. ${(COOLING_THRESHOLDS.uptime - t).toFixed(1)} °C of headroom before uptime ` +
        `risk — hold off on maintenance that takes a unit offline.`,
    }
  }

  return {
    zone,
    status: 'safe',
    severity: 'good',
    label: 'Within design',
    loadIncreasePct,
    headroomC: Math.round((COOLING_THRESHOLDS.elevated - t) * 10) / 10,
    detail:
      `Ambient ${t.toFixed(1)} °C is inside design envelope. Cooling demand ~${loadIncreasePct}% ` +
      `over the ${COOLING_BASELINE_C} °C baseline, comfortably within plant capacity.`,
  }
}

// ─── 2. Worker heat-stress risk (outdoor zones) ─────────────────────────────

const cToF = (c: number) => (c * 9) / 5 + 32
const fToC = (f: number) => ((f - 32) * 5) / 9

/**
 * NWS heat index (Rothfusz regression), returned in °C.
 *
 * The low-humidity correction is not optional here: Phoenix runs 15–30% RH, and
 * without it the index overstates apparent temperature by several degrees.
 */
export function heatIndexC(tempC: number, humidityPct: number): number {
  const T = cToF(tempC)
  const R = humidityPct

  // Below ~80 °F the regression is unstable; NWS specifies a simple average.
  const simple = 0.5 * (T + 61 + (T - 68) * 1.2 + R * 0.094)
  if ((simple + T) / 2 < 80) return fToC(simple)

  let hi =
    -42.379 +
    2.04901523 * T +
    10.14333127 * R -
    0.22475541 * T * R -
    0.00683783 * T * T -
    0.05481717 * R * R +
    0.00122874 * T * T * R +
    0.00085282 * T * R * R -
    0.00000199 * T * T * R * R

  // Dry-heat correction.
  if (R < 13 && T >= 80 && T <= 112) {
    hi -= ((13 - R) / 4) * Math.sqrt((17 - Math.abs(T - 95)) / 17)
  }
  // Humid correction (retained for completeness — rarely fires in Chandler).
  if (R > 85 && T >= 80 && T <= 87) {
    hi += ((R - 85) / 10) * ((87 - T) / 5)
  }

  return fToC(hi)
}

/** NWS/OSHA heat-index bands, expressed in °C. */
export const HEAT_INDEX_THRESHOLDS = {
  /** 90 °F — "extreme caution" band opens. */
  caution: 32.2,
  /** 103 °F — "danger" band opens. */
  danger: 39.4,
} as const

export type WorkerStatus = 'safe' | 'caution' | 'danger'

export interface WorkerRisk {
  zone: Zone
  status: WorkerStatus
  severity: Severity
  label: string
  /** Apparent temperature, °C. */
  heatIndexC: number
  /** Which calculation `heatIndexC` (above) came from — `'fortyguard'` when
   *  live mode's `env_params` call succeeded and returned a value for this
   *  zone, `'local'` otherwise (mock mode always, or a live call that failed
   *  or hadn't resolved yet). Not surfaced in the UI yet; here so a future
   *  pass can show it with zero rework. See `Zone.liveHeatIndexC`'s comment
   *  in `services/temperatureApi.ts` for where the live value comes from. */
  heatIndexSource: 'fortyguard' | 'local'
  /** OSHA-style work/rest guidance for a moderate workload. */
  workRest: string
  /** Plain-language action for the supervisor. Empty when status is safe. */
  recommendation: string
}

export function scoreWorkerRisk(zone: Zone): WorkerRisk {
  // Prefer FortyGuard's own computed heat index over the local
  // Rothfusz-regression formula whenever live mode actually got one back —
  // mock mode never sets `liveHeatIndexC`, so this is a no-op there and
  // `heatIndexC()` (below) stays the only calculation the mock path ever
  // exercises, unchanged from before live mode existed.
  const live = zone.liveHeatIndexC
  const hi =
    typeof live === 'number' && Number.isFinite(live)
      ? Math.round(live * 10) / 10
      : Math.round(heatIndexC(zone.ambient_temp_c, zone.humidity_pct) * 10) / 10
  const heatIndexSource: WorkerRisk['heatIndexSource'] = typeof live === 'number' ? 'fortyguard' : 'local'

  // Dev-console only, and only in live mode — mock mode's console output
  // (the currently-running demo) must stay exactly as quiet as it is today.
  if (import.meta.env.DEV && USE_LIVE_API) {
    // eslint-disable-next-line no-console
    console.debug(`[heatIndex] ${zone.name} (${zone.zone_id}): ${heatIndexSource} → ${hi.toFixed(1)} °C`)
  }

  if (hi >= HEAT_INDEX_THRESHOLDS.danger) {
    return {
      zone,
      status: 'danger',
      severity: 'critical',
      label: 'Danger',
      heatIndexC: hi,
      heatIndexSource,
      workRest: '15 min work / 45 min rest — shaded or conditioned space',
      recommendation:
        `Pull crew from ${zone.name} — recommend indoor break until conditions ease. ` +
        `Heat index ${hi.toFixed(1)} °C is in the danger band; heat exhaustion is likely and ` +
        `heat stroke possible on continued exertion. Log the stand-down and reassess in 30 min.`,
    }
  }

  if (hi >= HEAT_INDEX_THRESHOLDS.caution) {
    return {
      zone,
      status: 'caution',
      severity: 'warning',
      label: 'Caution',
      heatIndexC: hi,
      heatIndexSource,
      workRest: '40 min work / 20 min rest — water every 15 min',
      recommendation:
        `Rotate crew in ${zone.name} on a 40/20 cycle and confirm shade and water are staged ` +
        `on site. Heat index ${hi.toFixed(1)} °C — cramps and exhaustion possible with ` +
        `prolonged exertion.`,
    }
  }

  return {
    zone,
    status: 'safe',
    severity: 'good',
    label: 'Safe',
    heatIndexC: hi,
    heatIndexSource,
    workRest: 'Normal rotation — water every 20 min',
    recommendation: '',
  }
}

// ─── 2.5. Office comfort/productivity risk (indoor occupied zones) ─────────

/**
 * Indoor, people-occupied, climate-controlled(-but-potentially-degraded)
 * zones — an admin office, not a server room (no cooling-load framing) and
 * not an open yard (no OSHA heat-stress framing). An office at 30 °C is a
 * comfort/productivity problem well before it's anything close to a medical
 * one, so this deliberately does NOT reuse `HEAT_INDEX_THRESHOLDS` — those
 * are OSHA's outdoor-exertion bands, calibrated for someone doing physical
 * work in direct sun. `OFFICE_INDEX_THRESHOLDS` instead reflects the
 * general shape of published office thermal-comfort/productivity research
 * (e.g. Seppänen et al.'s work relating office temperature to measured task
 * performance), where output decline is typically already measurable in the
 * high-20s °C — well below OSHA's 32.2 °C outdoor caution line — and
 * "significant" well below outdoor's 39.4 °C danger line.
 */
export const OFFICE_INDEX_THRESHOLDS = {
  /** Above this, published office-comfort/productivity research shows
   *  measurable output decline — a comfort/productivity threshold, not a
   *  safety one. */
  reducedProductivity: 29,
  /** Above this, impact is significant enough to warrant relocating staff
   *  or an emergency HVAC response — still an operations/comfort
   *  escalation, not a medical one (contrast with outdoor's `danger`
   *  threshold, which IS a medical one). */
  significantImpact: 33,
} as const

export type OfficeStatus = 'comfortable' | 'reduced_productivity' | 'significant_impact'

export interface OfficeRisk {
  zone: Zone
  status: OfficeStatus
  severity: Severity
  label: string
  /** Apparent temperature, °C — same Rothfusz-regression math as
   *  `WorkerRisk`, since people are exposed indoors too, just to a
   *  different (climate-controlled) baseline. */
  heatIndexC: number
  /** Same live/local distinction `WorkerRisk.heatIndexSource` documents. In
   *  practice this is always `'local'` for office zones today — the live
   *  `env_params` enrichment step in `temperatureApi.ts` only requests a
   *  computed heat index for `'outdoor'` zones — kept as the full union
   *  rather than narrowed, so extending that enrichment to office zones
   *  later needs no change here. */
  heatIndexSource: 'fortyguard' | 'local'
  /** Plain-language guidance — comfort/productivity framed
   *  ("consider supplemental cooling"), never the medical-emergency
   *  language `WorkerRisk.recommendation` uses at its danger tier. Empty
   *  when status is comfortable. */
  recommendation: string
}

export function scoreOfficeRisk(zone: Zone): OfficeRisk {
  const live = zone.liveHeatIndexC
  const hi =
    typeof live === 'number' && Number.isFinite(live)
      ? Math.round(live * 10) / 10
      : Math.round(heatIndexC(zone.ambient_temp_c, zone.humidity_pct) * 10) / 10
  const heatIndexSource: OfficeRisk['heatIndexSource'] = typeof live === 'number' ? 'fortyguard' : 'local'

  if (hi >= OFFICE_INDEX_THRESHOLDS.significantImpact) {
    return {
      zone,
      status: 'significant_impact',
      severity: 'critical',
      label: 'Significant impact',
      heatIndexC: hi,
      heatIndexSource,
      recommendation:
        `${zone.name} is well above a comfortable working range (feels-like ${hi.toFixed(1)} °C) — ` +
        `productivity impact is likely significant. Consider relocating staff to a cooler space and ` +
        `escalating to facilities for emergency HVAC service.`,
    }
  }

  if (hi >= OFFICE_INDEX_THRESHOLDS.reducedProductivity) {
    return {
      zone,
      status: 'reduced_productivity',
      severity: 'warning',
      label: 'Reduced productivity',
      heatIndexC: hi,
      heatIndexSource,
      recommendation:
        `Productivity impact likely in ${zone.name} above ${OFFICE_INDEX_THRESHOLDS.reducedProductivity} °C ` +
        `— feels-like ${hi.toFixed(1)} °C. Consider supplemental cooling or a flexible-schedule adjustment ` +
        `until conditions ease.`,
    }
  }

  return {
    zone,
    status: 'comfortable',
    severity: 'good',
    label: 'Comfortable',
    heatIndexC: hi,
    heatIndexSource,
    recommendation: '',
  }
}

// ─── 3. Facility roll-up ────────────────────────────────────────────────────

export interface FacilityRisk {
  severity: Severity
  /** Headline for the top-line badge. */
  label: string
  /** Which module is driving the roll-up. */
  driver: string
  cooling: CoolingRisk[]
  workers: WorkerRisk[]
  offices: OfficeRisk[]
}

/** Exported so `PortfolioView` can label a portfolio-wide worst-severity
 *  roll-up the same way a single facility's is labelled, without duplicating
 *  the wording. */
export const FACILITY_LABEL: Record<Severity, string> = {
  good: 'Normal',
  warning: 'Elevated',
  critical: 'Critical',
}

/**
 * Rolls a facility's zones up into one headline severity/badge.
 *
 * `isQuietlyResolved` is the same predicate `useActionLog` exposes (a zone
 * has been marked resolved and hasn't genuinely re-escalated since) — a zone
 * in that state no longer counts toward the *headline* severity, even though
 * its sensor reading may still be elevated. Without this, an operator who
 * resolves every open incident would keep seeing the facility-wide badge
 * blare "Critical" for something already handled, which reads as a false
 * alert and defeats the point of resolving it. This only affects the
 * `severity`/`label`/`driver` used for the one headline badge — the
 * `cooling`/`workers` arrays returned below are untouched, so every card
 * still renders its own real reading (and its own resolved-vs-urgent state,
 * per `WorkerSafetyCard`/`CoolingCard`).
 *
 * A zone that's still genuinely elevated and has *not* been resolved keeps
 * counting normally — this doesn't hide real, unhandled danger, only danger
 * that's already been acted on.
 */
export function rollUpFacilityRisk(
  zones: Zone[],
  isQuietlyResolved: (zoneId: string) => boolean = () => false,
): FacilityRisk {
  const cooling = zones.filter((z) => z.kind === 'equipment').map(scoreCoolingRisk)
  const workers = zones.filter((z) => z.kind === 'outdoor').map(scoreWorkerRisk)
  const offices = zones.filter((z) => z.kind === 'office').map(scoreOfficeRisk)

  const activeCooling = cooling.filter((c) => !isQuietlyResolved(c.zone.zone_id))
  const activeWorkers = workers.filter((w) => !isQuietlyResolved(w.zone.zone_id))
  const activeOffices = offices.filter((o) => !isQuietlyResolved(o.zone.zone_id))

  const severity = worstSeverity([
    ...activeCooling.map((c) => c.severity),
    ...activeWorkers.map((w) => w.severity),
    ...activeOffices.map((o) => o.severity),
  ])

  // Name the specific zone driving the state — "Critical" alone doesn't tell an
  // operator where to look.
  let driver = 'All zones nominal'
  if (severity !== 'good') {
    const hitCooling = activeCooling.filter((c) => c.severity === severity)
    const hitWorkers = activeWorkers.filter((w) => w.severity === severity)
    const hitOffices = activeOffices.filter((o) => o.severity === severity)
    const names = [
      ...hitWorkers.map((w) => `${w.zone.name} (${w.label.toLowerCase()})`),
      ...hitCooling.map((c) => `${c.zone.name} (${c.label.toLowerCase()})`),
      ...hitOffices.map((o) => `${o.zone.name} (${o.label.toLowerCase()})`),
    ]
    driver = names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2} more` : names.join(', ')
  } else if (
    cooling.some((c) => c.severity !== 'good') ||
    workers.some((w) => w.severity !== 'good') ||
    offices.some((o) => o.severity !== 'good')
  ) {
    // Nothing's actively driving the badge, but some zones are still
    // resolved-and-cooling-down — say so rather than claiming a flat
    // "nominal" for zones that are still physically hot.
    driver = 'Open incidents resolved — some zones still cooling down'
  }

  return { severity, label: FACILITY_LABEL[severity], driver, cooling, workers, offices }
}

/** Severity for a single zone regardless of which model applies to it. */
export function zoneSeverity(zone: Zone): Severity {
  if (zone.kind === 'equipment') return scoreCoolingRisk(zone).severity
  if (zone.kind === 'office') return scoreOfficeRisk(zone).severity
  return scoreWorkerRisk(zone).severity
}
