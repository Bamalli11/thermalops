/**
 * Shade-siting recommendations built from real satellite land-cover data
 * (`temperatureApi.ts`'s `fetchSatelliteSegmentation`), not a simulation —
 * the one place in this app whose numbers come directly off a live FortyGuard
 * response rather than the mock generator or a synthetic-history model. Every
 * recommendation cites the actual canopy/impervious percentages it was built
 * from, the same "never a vague claim without the number behind it" rule the
 * rest of this app's estimate-producing modules already follow.
 *
 * Deliberately separate from `adaptationRecommendations.ts` — that module
 * recommends structure from *escalation history* (a zone that keeps getting
 * too hot); this one recommends it from *land cover* (a zone with nowhere to
 * hide from the sun in the first place). They're independent signals that
 * can agree or disagree, which is exactly what `connectToStructuralRecommendation`
 * below is for.
 */

import type { SatelliteSegmentationResult } from '../services/temperatureApi'

export interface ShadeRecommendation {
  headline: string
  detail: string
}

/** Bare/paved coverage at or above this, combined with canopy at or below
 *  `LOW_CANOPY_PCT`, is what this module calls a strong shade-planting
 *  candidate. Both bars deliberately conservative (a clear majority bare,
 *  canopy in the single digits to just-teens) so "strong candidate" means a
 *  site that's genuinely shadeless, not merely below-average. */
const HIGH_IMPERVIOUS_PCT = 50
const LOW_CANOPY_PCT = 15
/** Canopy at or above this is treated as "already meaningful" — lower
 *  priority for new planting, regardless of how much impervious surface
 *  remains (a site can have both a mature tree line and a large parking lot;
 *  the tree line is still real shade already sited somewhere on the property). */
const HIGH_CANOPY_PCT = 40

/**
 * Turns one zone's real segmentation percentages into a specific, honest
 * recommendation — always citing the actual numbers, never a bare
 * qualitative claim. Three bands, not a forced binary: a mixed/moderate
 * result gets its own measured message rather than being rounded into
 * whichever extreme it's closer to.
 */
export function generateShadeRecommendation(result: SatelliteSegmentationResult): ShadeRecommendation {
  const { vegetationPct, imperviousPct } = result

  if (imperviousPct >= HIGH_IMPERVIOUS_PCT && vegetationPct <= LOW_CANOPY_PCT) {
    return {
      headline: 'Strong candidate for new shade',
      detail:
        `This area shows ~${imperviousPct}% bare or paved ground and minimal tree canopy ` +
        `(~${vegetationPct}%) from satellite imagery — a strong candidate for new shade planting or structure.`,
    }
  }

  if (vegetationPct >= HIGH_CANOPY_PCT) {
    return {
      headline: 'Lower priority — canopy already present',
      detail:
        `This area already shows meaningful tree canopy coverage (~${vegetationPct}%) from satellite ` +
        `imagery — lower priority for new planting than a bare site would be.`,
    }
  }

  return {
    headline: 'Moderate case for shade',
    detail:
      `This area shows a mix of cover from satellite imagery — ~${vegetationPct}% canopy and ` +
      `~${imperviousPct}% bare or paved ground. Shade could help here, but this isn't the clearest ` +
      `opportunity the imagery shows across the portfolio.`,
  }
}

/**
 * Ties a satellite-based recommendation back to this zone's existing
 * chronic-escalation-driven "Permanent shade structure" recommendation
 * (`adaptationRecommendations.ts`), when there's something honest to say —
 * two independent signals (escalation history vs. real land cover) either
 * corroborating or not, rather than treated as unrelated.
 *
 * `hasPlannedShadeEntry` is whether this zone already has a logged
 * `adaptation_planned` entry for that recommendation — read from the action
 * log (see `ShadeAdvisorCard`), not a second draw from the incident-history
 * generator, which is randomized per call and would risk this module and
 * `TrendAnalyticsView` disagreeing about the same zone's pattern from two
 * independently-simulated weeks.
 *
 * Returns `null` when there's nothing worth connecting — a planned entry
 * against land cover that doesn't back it up, or no planned entry and land
 * cover that doesn't suggest one either, both still get a plain `null`
 * rather than a manufactured connection.
 */
export function connectToStructuralRecommendation(
  result: SatelliteSegmentationResult,
  hasPlannedShadeEntry: boolean,
): string | null {
  const landCoverSupportsShade = result.imperviousPct >= HIGH_IMPERVIOUS_PCT && result.vegetationPct <= LOW_CANOPY_PCT

  if (hasPlannedShadeEntry && landCoverSupportsShade) {
    return 'This confirms the existing shade recommendation for this zone — real land cover backs up the escalation-driven case already made.'
  }
  if (!hasPlannedShadeEntry && landCoverSupportsShade) {
    return 'This suggests a stronger case for structural shade here than the escalation pattern alone indicated — worth planning even before this zone crosses the chronic-escalation bar.'
  }
  if (hasPlannedShadeEntry && !landCoverSupportsShade) {
    return "Land cover here doesn't show the bare-ground signature the escalation pattern alone suggested — worth double-checking the planned recommendation against the specific site."
  }
  return null
}
