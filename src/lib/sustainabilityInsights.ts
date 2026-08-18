/**
 * Sustainability insights — templated, honestly-caveated energy/efficiency
 * recommendations for equipment zones running elevated cooling load. Built
 * on the same `estimateCoolingLoadIncrease` math `riskScoring.ts`'s
 * `CoolingRisk` already computes — not a separate energy model, so a
 * zone's cooling-load percentage always means the same thing wherever it's
 * shown in this app.
 *
 * Every numeric estimate here is either a clearly-labeled, conservative
 * range built on a widely-cited HVAC rule of thumb (never a fabricated
 * precise figure), or omitted entirely in favor of qualitative guidance
 * when no defensible estimate is derivable — the same honesty standard
 * `businessImpact.ts` and `adaptationRecommendations.ts` hold their own
 * numbers to.
 */

import type { CoolingRisk } from './riskScoring'
import type { TempSample } from '../services/temperatureApi'

export interface SustainabilityInsight {
  id: string
  headline: string
  detail: string
  /** Only set when a defensible estimate is derivable from the existing
   *  cooling-load math — never fabricated to look precise. */
  estimatedReductionPctRange?: [number, number]
}

/**
 * Widely-cited HVAC rule of thumb — each 1 °C a cooling setpoint is raised
 * saves roughly this much cooling energy, conservative-to-typical range
 * (DOE/ASHRAE-adjacent guidance on setpoint/energy relationships generally).
 * Used only to build a *range*, and only ever described as a rule of thumb —
 * not a measurement of any specific system in this app.
 */
const ENERGY_SAVINGS_PCT_PER_DEGREE_C: [number, number] = [3, 5]
/** How much of a setpoint increase the first recommendation assumes —
 *  modest enough to stay a comfort-neutral suggestion during non-peak hours,
 *  not a facility-wide thermostat change. */
const SETPOINT_INCREASE_C = 2

/**
 * Generates 1-3 sustainability recommendations for one equipment zone's
 * current cooling risk, using its real trend history (same `TempSample[]`
 * `CoolingCard`'s trend chart already plots, and `equipmentDiagnosis.ts`
 * already analyzes) to tie the second recommendation to the zone's actual
 * observed peak, not a generic "afternoon" guess. Returns an empty array for
 * a zone within design load — there's nothing to recommend against a
 * baseline-normal reading.
 */
export function generateSustainabilityInsights(risk: CoolingRisk, history: TempSample[]): SustainabilityInsight[] {
  if (risk.status === 'safe') return []

  const insights: SustainabilityInsight[] = []

  const [lowPctPerDegree, highPctPerDegree] = ENERGY_SAVINGS_PCT_PER_DEGREE_C
  const lowReduction = Math.round(lowPctPerDegree * SETPOINT_INCREASE_C)
  const highReduction = Math.round(highPctPerDegree * SETPOINT_INCREASE_C)
  insights.push({
    id: 'setpoint-increase',
    headline: `${risk.zone.name} is running ~${risk.loadIncreasePct}% above design cooling load`,
    detail:
      `A ${SETPOINT_INCREASE_C} °C setpoint increase during non-peak hours could reduce cooling energy draw ` +
      `by an estimated ${lowReduction}-${highReduction}% — a widely-cited HVAC rule of thumb (roughly ` +
      `${lowPctPerDegree}-${highPctPerDegree}% per °C of setpoint), not a measurement of this specific system.`,
    estimatedReductionPctRange: [lowReduction, highReduction],
  })

  // Tied to the zone's own observed trend, not a generic time window — only
  // offered when there's enough history to identify a real peak.
  if (history.length >= 4) {
    const peak = history.reduce((best, s) => (s.ambient_temp_c > best.ambient_temp_c ? s : best))
    insights.push({
      id: 'pre-cooling-schedule',
      headline: `Load consistently peaks around ${peak.label}`,
      detail:
        `Pre-cooling ${risk.zone.name} starting an hour ahead of its typical peak (~${peak.label}) can flatten ` +
        `the load curve, so the plant is working ahead of the peak rather than reacting to it.`,
    })
  }

  // Qualitative only — restricted airflow's contribution to load can't be
  // separated from ambient-driven load without real airflow instrumentation
  // this app doesn't have, so no number is attached here.
  if (risk.status === 'uptime_risk') {
    insights.push({
      id: 'airflow-optimization',
      headline: 'Airflow optimization',
      detail:
        `At this load level, verify hot-aisle/cold-aisle containment and filter condition — restricted ` +
        `airflow compounds cooling load beyond what ambient temperature alone explains, and costs nothing ` +
        `to check before assuming the plant itself needs work.`,
    })
  }

  return insights
}
