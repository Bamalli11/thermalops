import { OFFICE_INDEX_THRESHOLDS, SEVERITY_META, type OfficeRisk } from '../lib/riskScoring'
import type { ActionLog } from '../hooks/useActionLog'
import { ActionButton } from './ActionButton'
import { StatusBadge } from './StatusBadge'

interface OfficeComfortCardProps {
  risks: OfficeRisk[]
  actionLog: ActionLog
}

function timeLabel(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
}

/**
 * Office comfort/productivity — an additional capability, not a third
 * pillar competing with Cooling/Worker Safety. Deliberately understated:
 * compact rows, no cooling-intervention catalog, no dispatch button (an
 * office doesn't get a crew dispatched to it) — just a status, a
 * comfort/productivity-framed recommendation, and a single Acknowledge
 * action. Renders nothing at all when the selected location has no office
 * zones, rather than an empty section, so most facilities' card stacks are
 * completely unaffected by this existing.
 */
export function OfficeComfortCard({ risks, actionLog }: OfficeComfortCardProps) {
  if (risks.length === 0) return null

  return (
    <section className="flex flex-col rounded-md border border-hairline bg-surface">
      <div className="border-b border-hairline px-4 py-2">
        <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
          Office comfort
        </h2>
        <p className="text-[11px] text-ink-muted">
          Indoor occupied zones · productivity impact above {OFFICE_INDEX_THRESHOLDS.reducedProductivity} °C,
          significant above {OFFICE_INDEX_THRESHOLDS.significantImpact} °C
        </p>
      </div>

      <div className="divide-y divide-hairline">
        {risks.map((r) => {
          const ackEntry = actionLog.lastAction(r.zone.zone_id, 'acknowledge')
          const ackDoneLabel = ackEntry ? `✓ Acknowledged ${timeLabel(ackEntry.timestamp)}` : ''

          return (
            <div key={r.zone.zone_id} className="px-4 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-ink">{r.zone.name}</div>
                  <div className="tnum text-[10px] text-ink-muted">
                    {r.zone.ambient_temp_c.toFixed(1)} °C ambient · HI {r.heatIndexC.toFixed(1)} °C
                  </div>
                </div>
                <StatusBadge severity={r.severity} label={r.label} />
              </div>

              {r.recommendation && (
                <div
                  className="mt-1.5 flex items-start justify-between gap-2 rounded px-2.5 py-1.5 text-[11px] leading-relaxed"
                  style={{ background: `${SEVERITY_META[r.severity].hex}0f` }}
                >
                  <p className="text-ink-2">{r.recommendation}</p>
                  <ActionButton
                    label="Acknowledge"
                    doneLabel={ackDoneLabel}
                    done={Boolean(ackEntry)}
                    onClick={() =>
                      actionLog.addAction({
                        zoneId: r.zone.zone_id,
                        zoneName: r.zone.name,
                        type: 'acknowledge',
                        actor: 'Site Supervisor',
                        note: `Acknowledged ${r.label.toLowerCase()} conditions in ${r.zone.name} (HI ${r.heatIndexC.toFixed(1)} °C).`,
                      })
                    }
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
