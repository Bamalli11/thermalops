/**
 * Physical cooling-intervention suggestions for outdoor worker-safety zones —
 * a middle option between "do nothing" and "pull the crew". `WorkerRisk`'s
 * own `recommendation` only ever suggests removing people from a zone; this
 * module suggests making the zone itself more tolerable instead, tiered by
 * how bad conditions already are.
 *
 * Cost ranges are rounded, general market-rate placeholders for the kind of
 * equipment or PPE named — not a quote from any vendor, and not tied to any
 * specific facility. Same honesty standard `businessImpact.ts` applies to its
 * dollar figures.
 */

import type { WorkerRisk } from './riskScoring'

export interface CoolingIntervention {
  id: string
  label: string
  tier: 'caution' | 'danger'
  /** Rounded general market-rate estimate, e.g. "$150-400" — not a quote. */
  estCostRange: string
  note: string
}

/** Caution tier: keeps a crew working more safely in place. */
const CAUTION_TIER: CoolingIntervention[] = [
  {
    id: 'misting-fans',
    label: 'Portable misting fans',
    tier: 'caution',
    estCostRange: '$150-400',
    note: 'Evaporative cooling at the work point — most effective in the low humidity this site typically runs.',
  },
  {
    id: 'shade-canopy',
    label: 'Additional shade canopy/tent',
    tier: 'caution',
    estCostRange: '$200-600',
    note: 'Cuts radiant heat load directly — the single biggest lever available on an open work site.',
  },
  {
    id: 'cooling-towels',
    label: 'Cooling towels / bandanas',
    tier: 'caution',
    estCostRange: '$5-15 per worker',
    note: 'Cheap, immediate relief during a rest cycle — easy to stage at an existing water station.',
  },
  {
    id: 'water-stations',
    label: 'Increase water station density',
    tier: 'caution',
    estCostRange: '$100-300',
    note: 'Shortens the walk to water, the usual reason a hydration schedule slips on a large site.',
  },
]

/** Danger tier: heavier interventions for when light mitigation is no longer
 *  enough on its own — still short of a full evacuation, but closer to it. */
const DANGER_TIER: CoolingIntervention[] = [
  {
    id: 'mandatory-ac-rotation',
    label: 'Mandatory rotation into A/C space',
    tier: 'danger',
    estCostRange: '$0 (procedural)',
    note: 'No equipment cost — a staffing/scheduling change, but the highest-leverage danger-tier response.',
  },
  {
    id: 'cooling-vests',
    label: 'Cooling vests / PPE',
    tier: 'danger',
    estCostRange: '$60-150 per worker',
    note: 'Phase-change or evaporative vests buy meaningful extra safe work time per rotation.',
  },
  {
    id: 'ice-immersion',
    label: 'Ice-water immersion station on standby',
    tier: 'danger',
    estCostRange: '$300-800',
    note: 'The NIOSH-recommended first response to suspected heat stroke — stage it before it is needed.',
  },
  {
    id: 'reduced-crew',
    label: 'Reduce crew size on site',
    tier: 'danger',
    estCostRange: '$0 (procedural)',
    note: 'Fewer people exposed at once — pairs well with a shorter work/rest cycle.',
  },
]

/** How many suggestions to surface at once — enough to give a real choice
 *  without turning the card into a catalog. */
const MAX_SUGGESTIONS = 3

/**
 * The 2-3 most relevant intervention suggestions for a worker-safety zone's
 * current tier — empty for a safe zone, since there's nothing to mitigate.
 */
export function suggestInterventions(worker: WorkerRisk): CoolingIntervention[] {
  if (worker.status === 'danger') return DANGER_TIER.slice(0, MAX_SUGGESTIONS)
  if (worker.status === 'caution') return CAUTION_TIER.slice(0, MAX_SUGGESTIONS)
  return []
}
