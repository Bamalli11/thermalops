/**
 * Business-impact estimation — translates the action log into an estimated
 * dollar value protected this session, for the Business Impact panel.
 *
 * Every dollar figure below is a clearly-labeled, general industry reference
 * number, not a fact about any specific facility this app has ever measured.
 * A real deployment should replace these constants with a facility's own
 * cost data (insurance actuarial figures, actual downtime cost accounting,
 * etc.) — see each constant's comment for how rough it is. This module exists
 * to make that estimate legible and honestly caveated, not to claim
 * precision it doesn't have.
 */

import { findZoneContext, type Zone } from '../services/temperatureApi'
import { zoneSeverity } from './riskScoring'
import type { ActionLogEntry, ActionType } from '../hooks/useActionLog'

// ─── Reference figures (approximate, industry-general — NOT facility-specific) ─

/**
 * Estimated cost of unplanned industrial/data-center downtime, per
 * incident-hour, USD. Public industry surveys on unplanned data-center and
 * industrial-process outages (e.g. Ponemon Institute / Uptime Institute work
 * in this space) commonly cite figures from the low thousands to well over
 * $9,000 per hour depending on facility size and sector, with wide variance
 * by industry and site. This is a conservative, deliberately round
 * order-of-magnitude placeholder — not a citation of one specific study
 * result, and not a number measured at any facility in this app. Replace
 * with your own facility's actual downtime cost accounting for a real
 * deployment.
 */
export const DOWNTIME_COST_PER_HOUR_USD = 5_000

/**
 * Assumed hours of downtime risk a single managed cooling episode plausibly
 * avoids (deferring non-critical maintenance during a high-load window, or
 * catching rising ambient before it trips an uptime-risk shutdown). This
 * doesn't reliably avoid a full outage — it's a conservative single-hour
 * assumption, not a measurement of any specific incident.
 */
export const ASSUMED_DOWNTIME_HOURS_AVOIDED = 1

/**
 * Estimated average cost of a heat-related worker safety incident — medical
 * treatment, lost work time, and related costs for an OSHA-recordable heat
 * illness. General published references on the average cost of a recordable
 * workplace injury (e.g. National Safety Council "Injury Facts" estimates)
 * commonly land in the tens of thousands of dollars per incident; heat
 * illness specifically can run far higher for a severe case (heat stroke)
 * and lower for a minor one. This is a conservative, rounded general-industry
 * placeholder — not a claim about any specific incident, worker, or facility.
 */
export const WORKER_INCIDENT_COST_USD = 35_000

/**
 * What fraction of the full reference cost a *single* logged response is
 * credited with plausibly having prevented. An acknowledged or dispatched
 * crew doesn't guarantee an incident was avoided — conditions might not have
 * escalated to actual harm even without the response. 15–30% is a
 * defensible, conservative "risk-adjusted value" framing rather than
 * claiming the full reference cost was saved; this uses the midpoint.
 */
export const RISK_ADJUSTMENT_FACTOR = 0.2

/**
 * Estimated value of a single logged cooling intervention (see
 * `lib/coolingInterventions.ts`) — deliberately a modest, flat figure, well
 * below the risk-adjusted worker-safety incident value above. An
 * intervention doesn't resolve an episode by itself (see `estimateImpact`'s
 * comment on why it's valued independently of a `resolved` entry); it's a
 * low-cost mitigation that measurably reduces risk while the episode is
 * still open. $750 is chosen to read as a clear, honest positive ROI against
 * the interventions' own ~$0–800 cost range without implying anywhere near
 * the protective value of a full dispatch-and-resolve.
 */
export const INTERVENTION_VALUE_USD = 750

// ─── Per-action estimate ────────────────────────────────────────────────────

export type ImpactCategory = 'worker-safety' | 'cooling-uptime'

export interface ImpactEstimate {
  entry: ActionLogEntry
  category: ImpactCategory
  /** Estimated risk-adjusted dollar value protected by this resolved episode. */
  dollars: number
}

/**
 * Estimates the value protected by one action-log entry.
 *
 * `resolved` entries carry the main value — an `alert_sent` on its own
 * reflects no response yet (see `summarizeImpact`'s "auto-resolved without
 * action" count for that case, which deliberately carries no dollar figure),
 * and the acknowledge/dispatch/defer_maintenance entries that led up to a
 * resolution aren't separately valued — they're folded into the one
 * `resolved` entry that closes the episode, so counting both would
 * double-count it.
 *
 * `intervention` entries are the one exception: a cooling intervention (see
 * `lib/coolingInterventions.ts`) is valued *immediately*, independent of
 * whether the episode it's part of ever gets a `resolved` entry. It's not
 * "waiting to be resolved" the way an acknowledge/dispatch is — deploying
 * misting fans or a shade canopy has value the moment it happens, so it
 * doesn't wait on (or get folded into) a later resolution the way the other
 * three do.
 *
 * For `resolved` entries, which reference figure applies is read off the
 * zone's *kind* (equipment → cooling/uptime, outdoor → worker safety) rather
 * than the specific preceding action type, since that's a 1:1 mapping in
 * this app: only cooling zones ever get `defer_maintenance`, only outdoor
 * zones ever get `acknowledge`/`dispatch`.
 *
 * Returns `null` for anything else (a fresh `alert_sent` with no response
 * yet), or whose zone can't be resolved to a kind (shouldn't happen for any
 * zone that has ever existed in the live facilities registry, seed or
 * user-added).
 */
export function estimateImpact(entry: ActionLogEntry): ImpactEstimate | null {
  if (entry.type === 'intervention') {
    // Only ever logged against outdoor zones — see WorkerSafetyCard.
    return { entry, category: 'worker-safety', dollars: INTERVENTION_VALUE_USD }
  }

  if (entry.type !== 'resolved') return null
  const ctx = findZoneContext(entry.zoneId)
  if (!ctx) return null

  if (ctx.seed.kind === 'outdoor') {
    return {
      entry,
      category: 'worker-safety',
      dollars: WORKER_INCIDENT_COST_USD * RISK_ADJUSTMENT_FACTOR,
    }
  }
  if (ctx.seed.kind === 'office') {
    // Deliberately no dollar estimate — this app doesn't have a reference
    // figure for "productivity loss" the way it does for a worker-safety
    // incident or a downtime-hour, and inventing a precise-sounding number
    // for one would violate the honesty standard every other estimate here
    // holds to. A resolved office episode is simply excluded from
    // `summarizeImpact`'s dollar totals and `respondedCount` below, rather
    // than assigned a fabricated figure — see `sustainabilityInsights.ts`
    // for where office/comfort value shows up instead, in qualitative terms.
    return null
  }
  return {
    entry,
    category: 'cooling-uptime',
    dollars: DOWNTIME_COST_PER_HOUR_USD * ASSUMED_DOWNTIME_HOURS_AVOIDED * RISK_ADJUSTMENT_FACTOR,
  }
}

// ─── Session summary ─────────────────────────────────────────────────────────

export interface ImpactSummary {
  totalValueProtected: number
  workerSafetyValue: number
  coolingUptimeValue: number
  /** Count of valued responses this session — resolved episodes (each one
   *  had an operator, or the auto-detector acting on a prior operator
   *  action, respond before the zone was marked resolved) plus any logged
   *  cooling interventions, which are valued on their own (see
   *  `estimateImpact`). */
  respondedCount: number
  /** Count of zones that escalated at least once this session, currently
   *  read safe again, and never had an acknowledge/dispatch/defer_maintenance/
   *  intervention action logged for them at any point this session — the
   *  tool caught and tracked these, but no operator response is on record,
   *  so they carry no dollar estimate. (Whole-session, not per-episode: a
   *  zone that was acted on at all this session doesn't also count here for
   *  a *later* silent recovery — kept simple on purpose for a
   *  session-summary panel.) */
  autoResolvedNoActionCount: number
}

const ACTIONABLE_TYPES: readonly ActionType[] = ['acknowledge', 'dispatch', 'defer_maintenance', 'intervention']

/**
 * Rolls the session's action log, plus the current live zone severities
 * (needed to tell "recovered silently" apart from "still elevated"), into
 * one `ImpactSummary`.
 */
export function summarizeImpact(log: ActionLogEntry[], zones: Zone[]): ImpactSummary {
  let workerSafetyValue = 0
  let coolingUptimeValue = 0
  let respondedCount = 0

  for (const entry of log) {
    const estimate = estimateImpact(entry)
    if (!estimate) continue
    respondedCount += 1
    if (estimate.category === 'worker-safety') workerSafetyValue += estimate.dollars
    else coolingUptimeValue += estimate.dollars
  }

  const escalatedZoneIds = new Set(log.filter((e) => e.type === 'alert_sent').map((e) => e.zoneId))
  const actedZoneIds = new Set(log.filter((e) => ACTIONABLE_TYPES.includes(e.type)).map((e) => e.zoneId))

  let autoResolvedNoActionCount = 0
  for (const zone of zones) {
    if (!escalatedZoneIds.has(zone.zone_id)) continue
    if (actedZoneIds.has(zone.zone_id)) continue
    if (zoneSeverity(zone) === 'good') autoResolvedNoActionCount += 1
  }

  return {
    totalValueProtected: workerSafetyValue + coolingUptimeValue,
    workerSafetyValue,
    coolingUptimeValue,
    respondedCount,
    autoResolvedNoActionCount,
  }
}
