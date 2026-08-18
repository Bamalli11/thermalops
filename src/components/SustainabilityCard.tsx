import { generateSustainabilityInsights } from '../lib/sustainabilityInsights'
import type { CoolingRisk } from '../lib/riskScoring'
import type { TempSample } from '../services/temperatureApi'
import type { ActionLog } from '../hooks/useActionLog'
import { ActionButton } from './ActionButton'

interface SustainabilityCardProps {
  risks: CoolingRisk[]
  /** Trend history for `historyZoneId` only — same series `CoolingCard`'s
   *  chart and `equipmentDiagnosis.ts` already use, not a second fetch. */
  history: TempSample[]
  historyZoneId: string
  actionLog: ActionLog
}

function timeLabel(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
}

/**
 * Energy/efficiency recommendations for equipment zones running elevated
 * cooling load — see `sustainabilityInsights.ts` for the honesty standard
 * every figure here holds to. Styled consistently with the adaptation-
 * recommendations pattern in `TrendAnalyticsView` (a "Mark implemented"
 * action per recommendation, reusing the existing `intervention` log type
 * rather than adding a new one — an operational efficiency change like a
 * setpoint adjustment is the same kind of "a cooling measure was deployed"
 * fact `coolingInterventions.ts` already logs, just efficiency-framed
 * instead of worker-safety-framed).
 *
 * Renders nothing when no equipment zone currently has anything to
 * recommend — absent, not an empty section, the same "no filler" rule
 * `TrendAnalyticsView`'s adaptation section already follows.
 */
export function SustainabilityCard({ risks, history, historyZoneId, actionLog }: SustainabilityCardProps) {
  const rows = risks
    .map((risk) => ({
      risk,
      insights: generateSustainabilityInsights(risk, risk.zone.zone_id === historyZoneId ? history : []),
    }))
    .filter((row) => row.insights.length > 0)

  if (rows.length === 0) return null

  return (
    <section className="flex flex-col rounded-md border border-hairline bg-surface">
      <div className="border-b border-hairline px-4 py-2.5">
        <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
          Sustainability
        </h2>
        <p className="text-[11px] text-ink-muted">
          Energy &amp; cooling-efficiency recommendations for elevated-load equipment zones
        </p>
      </div>

      <div className="divide-y divide-hairline">
        {rows.map(({ risk, insights }) => (
          <div key={risk.zone.zone_id} className="px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] font-medium text-ink">{risk.zone.name}</div>
              <span className="tnum rounded bg-white/5 px-2 py-0.5 text-[10px] text-ink-2 ring-1 ring-hairline ring-inset">
                +{risk.loadIncreasePct}% load
              </span>
            </div>

            <div className="mt-2 space-y-2">
              {insights.map((insight) => {
                const implementedEntry = actionLog.log.find(
                  (e) => e.zoneId === risk.zone.zone_id && e.type === 'intervention' && e.note.includes(insight.id),
                )
                return (
                  <div key={insight.id} className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[12px] font-medium text-ink">{insight.headline}</div>
                        {insight.estimatedReductionPctRange && (
                          <div className="tnum text-[10px] text-ink-muted">
                            Est. {insight.estimatedReductionPctRange[0]}-{insight.estimatedReductionPctRange[1]}%
                            energy reduction
                          </div>
                        )}
                      </div>
                      <ActionButton
                        label="Mark implemented"
                        doneLabel={
                          implementedEntry ? `✓ Implemented ${timeLabel(implementedEntry.timestamp)}` : ''
                        }
                        done={Boolean(implementedEntry)}
                        onClick={() =>
                          actionLog.addAction({
                            zoneId: risk.zone.zone_id,
                            zoneName: risk.zone.name,
                            type: 'intervention',
                            actor: 'Site Supervisor',
                            note: `[${insight.id}] ${insight.headline} — implemented for ${risk.zone.name}.`,
                          })
                        }
                      />
                    </div>
                    <p className="mt-1.5 text-[10px] leading-relaxed text-ink-muted">{insight.detail}</p>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      <p className="border-t border-hairline px-4 py-2 text-[10px] leading-relaxed text-ink-muted">
        Estimates are conservative, general HVAC rules of thumb applied to this zone's own cooling-load
        reading — not a measurement of this specific system's actual energy use.
      </p>
    </section>
  )
}
