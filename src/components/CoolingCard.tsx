import type { TempSample } from '../services/temperatureApi'
import { COOLING_BASELINE_C, type CoolingRisk } from '../lib/riskScoring'
import { computeHeatRiskScore } from '../lib/heatRiskScore'
import { diagnoseEquipmentZone } from '../lib/equipmentDiagnosis'
import { describeTimeToCritical } from '../lib/shiftPlanner'
import type { ActionLog } from '../hooks/useActionLog'
import type { ManualZoneInputsApi } from '../hooks/useManualZoneInputs'
import { ActionButton } from './ActionButton'
import { HeatRiskScoreBadge } from './HeatRiskScoreBadge'
import { ManualZoneInput } from './ManualZoneInput'
import { InProgressTag, StatusBadge } from './StatusBadge'
import { TempTrendChart } from './TempTrendChart'

interface CoolingCardProps {
  risks: CoolingRisk[]
  history: TempSample[]
  /** Name of the zone the trend chart below is plotted for — varies per
   *  facility (e.g. "Server Room A" at Ocotillo, "Process Control Room" at
   *  Bayou Ship Channel Terminal), so the card title can't hardcode one
   *  site's zone name. */
  historyZoneName: string
  /** Id of that same zone — `history` above is only ever fetched for this
   *  one equipment zone (see `useFacilityTelemetry`), so the equipment
   *  diagnosis (`diagnoseEquipmentZone`, which needs a real trend series) is
   *  only run against the row whose zone id matches this. */
  historyZoneId: string
  actionLog: ActionLog
  manualInputs: ManualZoneInputsApi
}

function timeLabel(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
}

export function CoolingCard({ risks, history, historyZoneName, historyZoneId, actionLog, manualInputs }: CoolingCardProps) {
  return (
    <section className="flex flex-col rounded-md border border-hairline bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
        <div>
          <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
            Facility cooling
          </h2>
          <p className="text-[11px] text-ink-muted">
            Equipment zones · {COOLING_BASELINE_C} °C design baseline
          </p>
        </div>
      </div>

      <div className="space-y-3 px-4 py-3">
        {risks.map((r) => {
          const deferEntry = actionLog.lastAction(r.zone.zone_id, 'defer_maintenance')
          const deferDoneLabel = deferEntry
            ? `✓ Maintenance deferred ${timeLabel(deferEntry.timestamp)}`
            : ''
          // Whether *anything* is actively being handled on this zone right
          // now — drives the "in progress" tag and the "Mark resolved"
          // button, independent of the deferral button's own done state.
          const active = actionLog.hasActiveAction(r.zone.zone_id)
          // Same "resolved by override while still hot" state
          // WorkerSafetyCard tracks — see its comment for why `active` takes
          // priority and why this can't get stuck once conditions genuinely
          // worsen again.
          const quietlyResolved = !active && actionLog.isQuietlyResolved(r.zone.zone_id)
          const lastResolved = quietlyResolved ? actionLog.lastResolvedEntry(r.zone.zone_id) : undefined
          const heatRisk = computeHeatRiskScore(r.zone, manualInputs.inputs.get(r.zone.zone_id))
          // `history` is only ever fetched for the one zone `historyZoneId`
          // names (see `useFacilityTelemetry`) — every other equipment row
          // (none exist yet in the seed data, but the type allows it) simply
          // has no trend series to diagnose against.
          const diagnosis =
            r.zone.zone_id === historyZoneId ? diagnoseEquipmentZone(r.zone, history) : null
          const timeToCriticalLine =
            heatRisk.tier === 'caution' || heatRisk.tier === 'high' ? describeTimeToCritical(r.zone) : null

          return (
            <div key={r.zone.zone_id} className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5">
                    <div className="text-[13px] font-medium text-ink">{r.zone.name}</div>
                    {active && <InProgressTag />}
                  </div>
                  <div className="tnum text-[11px] text-ink-muted">
                    {r.zone.humidity_pct}% RH ·{' '}
                    {r.headroomC >= 0
                      ? `${r.headroomC.toFixed(1)} °C headroom`
                      : `${Math.abs(r.headroomC).toFixed(1)} °C over ceiling`}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <StatusBadge severity={r.severity} label={r.label} />
                  <HeatRiskScoreBadge score={heatRisk.score} tier={heatRisk.tier} driver={heatRisk.dominantFactor} />
                </div>
              </div>

              {/* Predictive time-to-critical — same prominent treatment as
                  WorkerSafetyCard's, not a muted footnote. Only shown for a
                  caution/high zone actually trending toward critical within
                  the forecast window. */}
              {timeToCriticalLine && (
                <div
                  className="flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[11px] font-medium ring-1 ring-inset"
                  style={{ background: '#ec835a1c', color: '#ec835a', boxShadow: 'inset 0 0 0 1px #ec835a55' }}
                >
                  <span aria-hidden="true" className="text-[10px]">
                    ◆
                  </span>
                  {timeToCriticalLine}
                </div>
              )}

              {/* Equipment diagnosis — thermal-pattern inference, honestly
                  labeled (see `equipmentDiagnosis.ts`). Distinct styling from
                  both the status detail below and the time-to-critical line
                  above, so it reads as its own diagnostic statement rather
                  than blending into the routine "elevated load" narration. */}
              {diagnosis && (
                <div className="rounded bg-serious/10 px-3 py-2 text-[11px] leading-relaxed ring-1 ring-serious/35 ring-inset">
                  <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.09em] text-serious uppercase">
                    <span aria-hidden="true" className="text-[8px]">
                      ◆
                    </span>
                    {diagnosis.headline}
                  </div>
                  <p className="text-ink-2">{diagnosis.detail}</p>
                  <p className="mt-1 text-[10px] text-ink-muted italic">{diagnosis.disclaimer}</p>
                </div>
              )}

              {/* Two figures, side by side — the reading and its consequence. */}
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
                  <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
                    Ambient
                  </div>
                  <div className="text-[22px] leading-tight font-semibold text-ink">
                    {r.zone.ambient_temp_c.toFixed(1)}
                    <span className="ml-0.5 text-[13px] font-normal text-ink-muted">°C</span>
                  </div>
                </div>
                <div className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
                  <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
                    Cooling load
                  </div>
                  <div className="text-[22px] leading-tight font-semibold text-ink">
                    +{r.loadIncreasePct}
                    <span className="ml-0.5 text-[13px] font-normal text-ink-muted">%</span>
                  </div>
                </div>
              </div>

              {quietlyResolved && lastResolved ? (
                // Resolved by supervisor override while ambient was still
                // elevated — a quiet note instead of `r.detail`'s "verify
                // redundant units..." language, which would otherwise keep
                // reading as an open instruction after it's been closed out.
                <div className="rounded bg-white/5 px-3 py-2 text-[11px] leading-relaxed ring-1 ring-hairline ring-inset">
                  <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.09em] text-ink-muted uppercase">
                    <span aria-hidden="true" className="text-[8px]">
                      ☑
                    </span>
                    Resolved — monitoring
                  </div>
                  <p className="text-ink-2">
                    Resolved {timeLabel(lastResolved.timestamp)} — {lastResolved.actor}. Monitoring load —
                    still elevated.
                  </p>
                </div>
              ) : (
                <p className="text-[11px] leading-relaxed text-ink-2">{r.detail}</p>
              )}

              {/* "Mark resolved" is offered whenever this zone has an active
                  logged action, regardless of its current cooling status —
                  the operator may have already handled it even if the sensor
                  hasn't caught up yet. */}
              {(r.status !== 'safe' || active) && (
                <div className="flex justify-end gap-1.5">
                  {r.status !== 'safe' && (
                    <ActionButton
                      label="Defer maintenance"
                      doneLabel={deferDoneLabel}
                      done={Boolean(deferEntry)}
                      onClick={() =>
                        actionLog.addAction({
                          zoneId: r.zone.zone_id,
                          zoneName: r.zone.name,
                          type: 'defer_maintenance',
                          actor: 'Site Supervisor',
                          note: `Non-critical maintenance deferred on ${r.zone.name} — cooling load +${r.loadIncreasePct}% (${r.label.toLowerCase()}).`,
                        })
                      }
                    />
                  )}
                  {active && (
                    <ActionButton
                      label="Mark resolved"
                      doneLabel=""
                      done={false}
                      onClick={() =>
                        actionLog.resolveZone(
                          r.zone.zone_id,
                          r.zone.name,
                          r.status === 'safe'
                            ? 'Marked resolved by Site Supervisor.'
                            : 'Marked resolved by Site Supervisor — load managed, ambient still elevated.',
                        )
                      }
                    />
                  )}
                </div>
              )}

              <ManualZoneInput
                label="Current server load"
                unit="%"
                value={manualInputs.inputs.get(r.zone.zone_id)?.serverLoadPct}
                onChange={(v) => manualInputs.setServerLoad(r.zone.zone_id, v)}
                max={100}
              />
            </div>
          )
        })}

        <div className="border-t border-hairline pt-3">
          <div className="mb-1 text-[11px] font-medium text-ink">
            {historyZoneName} — ambient, last 8 h
          </div>
          <TempTrendChart data={history} />
        </div>
      </div>
    </section>
  )
}
