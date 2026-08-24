import { useState } from 'react'
import {
  fetchSatelliteSegmentation,
  USE_LIVE_API,
  type SatelliteSegmentationOutcome,
  type SatelliteSegmentationResult,
  type Zone,
} from '../services/temperatureApi'
import type { WorkerRisk } from '../lib/riskScoring'
import { connectToStructuralRecommendation, generateShadeRecommendation } from '../lib/shadeAdvisor'
import type { ActionLog } from '../hooks/useActionLog'
import { ActionButton } from './ActionButton'

interface ShadeAdvisorCardProps {
  /** This location's outdoor zones — the same list `WorkerSafetyCard` renders
   *  rows for (`risk?.workers ?? []`), reused here rather than re-filtering
   *  `zones` a second time. */
  risks: WorkerRisk[]
  actionLog: ActionLog
}

/** One zone's analysis state — `undefined` means "not yet analyzed", the
 *  common case, so most zones cost nothing until the operator actually
 *  clicks the button for them. */
type CacheEntry = { status: 'loading' } | SatelliteSegmentationOutcome

/** "Permanent shade structure" — matched by label substring against a
 *  logged `adaptation_planned` note the same way `adaptationRecommendations
 *  .ts`'s own `summarizeAdaptationInvestment` matches recommendations back to
 *  log entries. Kept here as a literal (not imported) since importing the
 *  full `STRUCTURAL_OPTIONS` catalog just for one label would pull in a
 *  matching surface this module doesn't otherwise need. */
const SHADE_STRUCTURE_LABEL = 'Permanent shade structure'

/**
 * Manually-triggered satellite land-cover analysis, one row per outdoor
 * zone at this location — see `temperatureApi.ts`'s "Satellite land-cover
 * segmentation" section for the live-only fetch this drives and the honest
 * three-way outcome (`ok` / `premium_required` / `error`) it can return.
 *
 * Deliberately NOT part of the continuous polling loop: land cover doesn't
 * drift the way ambient temperature does, so this only ever fetches on a
 * click, and caches what it gets back for the rest of the session (per zone
 * id, in local state) rather than re-fetching on every render or facility/
 * location switch — the same zone-id-keyed, no-reset-needed pattern
 * `useManualZoneInputs` already established, just scoped to this one card
 * instead of lifted to `App.tsx`.
 *
 * Renders nothing when this location has no outdoor zones — the same "absent,
 * not empty" rule every other conditionally-relevant card in this app follows.
 */
export function ShadeAdvisorCard({ risks, actionLog }: ShadeAdvisorCardProps) {
  const [cache, setCache] = useState<Map<string, CacheEntry>>(new Map())

  if (risks.length === 0) return null

  async function analyze(zone: Zone) {
    setCache((prev) => new Map(prev).set(zone.zone_id, { status: 'loading' }))
    const outcome = await fetchSatelliteSegmentation(zone.lat, zone.lon, new Date())
    setCache((prev) => new Map(prev).set(zone.zone_id, outcome))
  }

  return (
    <section className="flex flex-col rounded-md border border-hairline bg-surface">
      <div className="border-b border-hairline px-4 py-2.5">
        <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
          Shade siting advisor
        </h2>
        <p className="text-[11px] text-ink-muted">
          Real satellite land cover (FortyGuard Premium) — where new shade would help most
        </p>
      </div>

      {!USE_LIVE_API ? (
        // MOCK MODE: no fabricated land-cover result — satellite segmentation
        // has no mock equivalent anywhere else in this app, and inventing one
        // here would mean presenting a made-up percentage as if it came from
        // real imagery. Shown, not hidden, so the feature's existence isn't a
        // mystery — it just has nothing to do against the local mock feed.
        <p className="px-4 py-3 text-[11px] leading-relaxed text-ink-muted">
          Live API required for landscape analysis — this card activates automatically once running
          against the real FortyGuard API instead of the local mock feed.
        </p>
      ) : (
        <div className="divide-y divide-hairline">
          {risks.map((r) => {
            const entry = cache.get(r.zone.zone_id)
            const hasPlannedShade = actionLog.log.some(
              (e) =>
                e.zoneId === r.zone.zone_id &&
                e.type === 'adaptation_planned' &&
                e.note.includes(SHADE_STRUCTURE_LABEL),
            )

            return (
              <div key={r.zone.zone_id} className="px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-[13px] font-medium text-ink">{r.zone.name}</div>
                  {/* Retry is only offered after a genuine error — a
                      completed analysis or a confirmed plan restriction
                      isn't something clicking again would change within the
                      same session. */}
                  {(!entry || entry.status === 'error') && (
                    <ActionButton
                      label={entry?.status === 'error' ? 'Retry analysis' : 'Analyze shade opportunities'}
                      doneLabel=""
                      done={false}
                      onClick={() => void analyze(r.zone)}
                    />
                  )}
                </div>

                {entry?.status === 'loading' && (
                  <p className="mt-1.5 text-[11px] text-ink-muted">
                    Requesting satellite land-cover analysis…
                  </p>
                )}

                {entry?.status === 'error' && (
                  <p className="mt-1.5 text-[11px] text-critical">{entry.message}</p>
                )}

                {/* PREMIUM-UNAVAILABLE state — a plan limitation, not a
                    malfunction, so this is styled neutrally (muted ink,
                    hairline ring) rather than as an error/red state. */}
                {entry?.status === 'premium_required' && (
                  <div className="mt-1.5 rounded bg-white/5 px-3 py-2 text-[11px] leading-relaxed text-ink-2 ring-1 ring-hairline ring-inset">
                    Landscape analysis requires Premium API access, which isn't currently available. This
                    feature is built and ready — it will activate automatically if the plan is upgraded.
                  </div>
                )}

                {entry?.status === 'ok' && (
                  <ShadeResultBlock result={entry.result} hasPlannedShade={hasPlannedShade} />
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function ShadeResultBlock({
  result,
  hasPlannedShade,
}: {
  result: SatelliteSegmentationResult
  hasPlannedShade: boolean
}) {
  const recommendation = generateShadeRecommendation(result)
  const connection = connectToStructuralRecommendation(result, hasPlannedShade)

  return (
    <div className="mt-1.5 rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
      <div className="text-[12px] font-medium text-ink">{recommendation.headline}</div>
      <p className="mt-1 text-[11px] leading-relaxed text-ink-2">{recommendation.detail}</p>
      <div className="tnum mt-1.5 flex gap-3 text-[10px] text-ink-muted">
        <span>Canopy ~{result.vegetationPct}%</span>
        <span>Impervious/bare ~{result.imperviousPct}%</span>
      </div>
      {connection && (
        <p className="mt-1.5 border-t border-white/10 pt-1.5 text-[10px] leading-relaxed text-ink-muted">
          {connection}
        </p>
      )}
    </div>
  )
}
