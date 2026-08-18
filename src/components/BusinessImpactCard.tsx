import { summarizeImpact } from '../lib/businessImpact'
import { summarizeAdaptationInvestment } from '../lib/adaptationRecommendations'
import type { ActionLogEntry } from '../hooks/useActionLog'
import type { Zone } from '../services/temperatureApi'

interface BusinessImpactCardProps {
  log: ActionLogEntry[]
  zones: Zone[]
}

function formatUsd(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
}

/**
 * Translates the session's action log into an estimated dollar value
 * protected — the "we monitor heat" → "we save you money" panel. All figures
 * come from `lib/businessImpact.ts`'s clearly-labeled reference constants,
 * scaled by a stated risk-adjustment factor; this card's job is to surface
 * that estimate legibly and keep the caveat as visible as the headline
 * number, not to add any judgment of its own.
 */
export function BusinessImpactCard({ log, zones }: BusinessImpactCardProps) {
  const summary = summarizeImpact(log, zones)
  const investment = summarizeAdaptationInvestment(log)

  return (
    <section className="flex flex-col rounded-md border border-hairline bg-surface">
      <div className="border-b border-hairline px-4 py-2.5">
        <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
          Business impact
        </h2>
        <p className="text-[11px] text-ink-muted">Estimated value protected this session</p>
      </div>

      <div className="space-y-3 px-4 py-3">
        <div>
          <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
            Estimated value protected
          </div>
          <div className="tnum text-[28px] leading-tight font-semibold text-ink">
            {formatUsd(summary.totalValueProtected)}
          </div>
        </div>

        {/* Two figures, side by side — same pattern CoolingCard uses for
            reading + consequence, here worker-safety vs cooling/uptime value. */}
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
            <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
              Worker safety
            </div>
            <div className="tnum text-[16px] leading-tight font-semibold text-ink">
              {formatUsd(summary.workerSafetyValue)}
            </div>
          </div>
          <div className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
            <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
              Cooling &amp; uptime
            </div>
            <div className="tnum text-[16px] leading-tight font-semibold text-ink">
              {formatUsd(summary.coolingUptimeValue)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
            <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
              Responded to
            </div>
            <div className="tnum text-[16px] leading-tight font-semibold text-ink">
              {summary.respondedCount}
            </div>
          </div>
          <div className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
            <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
              Auto-resolved, no action
            </div>
            <div className="tnum text-[16px] leading-tight font-semibold text-ink">
              {summary.autoResolvedNoActionCount}
            </div>
          </div>
        </div>

        {/* Kept visually and numerically separate from the value-protected
            total above — a planned structural fix (see the Trends tab's
            Adaptation Recommendations) is a forward-looking capital
            decision, not a resolved-incident value, and folding the two
            together would conflate "what we spent responding" with "what
            we're planning to build". Only shown once something's actually
            been planned, same "no filler" rule the section it comes from
            follows. */}
        {investment.plannedCount > 0 && (
          <div className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
            <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
              Adaptation investment planned
            </div>
            <div className="tnum text-[18px] leading-tight font-semibold text-ink">
              {formatUsd(investment.totalCostMidUsd)}
            </div>
            <div className="text-[10px] text-ink-muted">
              {investment.plannedCount} structural fix{investment.plannedCount === 1 ? '' : 'es'} planned —
              a capital cost, separate from the value-protected total above.
            </div>
          </div>
        )}

        <p className="border-t border-hairline pt-2 text-[10px] leading-relaxed text-ink-muted">
          Estimates based on general industry reference figures, not
          facility-specific data. For illustrative purposes.
        </p>
      </div>
    </section>
  )
}
