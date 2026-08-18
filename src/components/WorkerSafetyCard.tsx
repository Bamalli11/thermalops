import type { Zone } from '../services/temperatureApi'
import { HEAT_INDEX_THRESHOLDS, SEVERITY_META, type WorkerRisk } from '../lib/riskScoring'
import { describeShiftPlan, describeTimeToCritical, estimateSafeWorkDuration, forecastZoneWindow } from '../lib/shiftPlanner'
import { suggestInterventions } from '../lib/coolingInterventions'
import { computeHeatRiskScore } from '../lib/heatRiskScore'
import type { ActionLog } from '../hooks/useActionLog'
import type { ManualZoneInputsApi } from '../hooks/useManualZoneInputs'
import { ActionButton } from './ActionButton'
import { HeatRiskScoreBadge } from './HeatRiskScoreBadge'
import { ManualZoneInput } from './ManualZoneInput'
import { InProgressTag, StatusBadge } from './StatusBadge'

interface WorkerSafetyCardProps {
  risks: WorkerRisk[]
  /** Full facility snapshot — `suggestAlternateZone` needs every zone, not
   *  just the outdoor ones this card renders rows for. */
  allZones: Zone[]
  actionLog: ActionLog
  manualInputs: ManualZoneInputsApi
}

function timeLabel(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
}

export function WorkerSafetyCard({ risks, allZones, actionLog, manualInputs }: WorkerSafetyCardProps) {
  const actionable = risks.filter((r) => r.recommendation)

  return (
    <section className="flex flex-col rounded-md border border-hairline bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
        <div>
          <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
            Worker safety
          </h2>
          <p className="text-[11px] text-ink-muted">
            Outdoor zones · NWS heat index, caution {HEAT_INDEX_THRESHOLDS.caution} °C / danger{' '}
            {HEAT_INDEX_THRESHOLDS.danger} °C
          </p>
        </div>
        {actionable.length > 0 && (
          <span className="tnum rounded bg-white/5 px-2 py-0.5 text-[10px] text-ink-2 ring-1 ring-hairline ring-inset">
            {actionable.length} need action
          </span>
        )}
      </div>

      <div className="divide-y divide-hairline">
        {risks.map((r) => {
          const planningLine = r.status !== 'safe' ? describeShiftPlan(r.zone, allZones) : null
          const forecast = r.status !== 'safe' ? forecastZoneWindow(r.zone) : null
          const safeWorkDuration = estimateSafeWorkDuration(r, forecast)
          const heatRisk = computeHeatRiskScore(r.zone, manualInputs.inputs.get(r.zone.zone_id))
          // Only a caution/high (not yet critical) reading has a meaningful
          // "will reach critical" prediction to make — see
          // `describeTimeToCritical`'s own null cases.
          const timeToCriticalLine =
            heatRisk.tier === 'caution' || heatRisk.tier === 'high' ? describeTimeToCritical(r.zone) : null

          const ackEntry = actionLog.lastAction(r.zone.zone_id, 'acknowledge')
          const dispatchEntry = actionLog.lastAction(r.zone.zone_id, 'dispatch')
          const ackDoneLabel = ackEntry ? `✓ Acknowledged ${timeLabel(ackEntry.timestamp)}` : ''
          const dispatchDoneLabel = dispatchEntry
            ? `✓ Crew dispatched ${timeLabel(dispatchEntry.timestamp)}`
            : ''
          // Whether *anything* is actively being handled on this zone right
          // now — drives the "in progress" tag and the "Mark resolved"
          // control, independent of which specific button was clicked.
          const active = actionLog.hasActiveAction(r.zone.zone_id)
          // A zone can be simultaneously "not safe" and "already resolved" —
          // the supervisor closed the episode out while the sensor was still
          // reading hot. `active` wins if a *fresh* action has been logged
          // since; `isQuietlyResolved` also stops being true the moment a new
          // escalation (`alert_sent`) fires after the resolution, so this
          // never gets stuck showing a stale "handled" state once conditions
          // genuinely worsen again.
          const quietlyResolved = !active && actionLog.isQuietlyResolved(r.zone.zone_id)
          const lastResolved = quietlyResolved ? actionLog.lastResolvedEntry(r.zone.zone_id) : undefined
          const interventions = suggestInterventions(r)

          return (
            <div key={r.zone.zone_id} className="px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5">
                    <div className="text-[13px] font-medium text-ink">{r.zone.name}</div>
                    {active && <InProgressTag />}
                  </div>
                  <div className="tnum text-[11px] text-ink-muted">
                    {r.zone.ambient_temp_c.toFixed(1)} °C ambient · {r.zone.humidity_pct}% RH
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <StatusBadge severity={r.severity} label={r.label} />
                  <div className="tnum text-[11px] text-ink-2">
                    <span className="text-ink-muted">HI</span>{' '}
                    <span className="text-[14px] font-semibold text-ink">
                      {r.heatIndexC.toFixed(1)}
                    </span>{' '}
                    °C
                  </div>
                  <HeatRiskScoreBadge score={heatRisk.score} tier={heatRisk.tier} driver={heatRisk.dominantFactor} />
                </div>
              </div>

              <div className="mt-2 flex items-center gap-1.5 text-[11px] text-ink-2">
                <span className="text-ink-muted">Work/rest</span>
                <span>{r.workRest}</span>
              </div>

              {/* Predictive time-to-critical — deliberately more visually
                  assertive than the muted planning line below: this is the
                  "managers love predictions more than notifications" feature,
                  so it doesn't get buried as a footnote. Only shown for a
                  caution/high zone that's actually trending toward critical
                  within the forecast window (see `describeTimeToCritical`). */}
              {timeToCriticalLine && (
                <div
                  className="mt-2 flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[11px] font-medium ring-1 ring-inset"
                  style={{ background: '#ec835a1c', color: '#ec835a', boxShadow: 'inset 0 0 0 1px #ec835a55' }}
                >
                  <span aria-hidden="true" className="text-[10px]">
                    ◆
                  </span>
                  {timeToCriticalLine}
                </div>
              )}

              {/* Safe work duration / pull-out time — a specific number a
                  supervisor can act on immediately, given the same visual
                  weight as the recommendation box it sits alongside. */}
              {safeWorkDuration && (
                <div
                  className="mt-2 rounded px-3 py-2 text-[11px] leading-relaxed ring-1 ring-inset"
                  style={{
                    background: `${SEVERITY_META[r.severity].hex}0f`,
                    boxShadow: `inset 0 0 0 1px ${SEVERITY_META[r.severity].hex}33`,
                  }}
                >
                  <div
                    className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.09em] uppercase"
                    style={{ color: SEVERITY_META[r.severity].hex }}
                  >
                    <span aria-hidden="true" className="text-[8px]">
                      ⏱
                    </span>
                    {safeWorkDuration.immediatePullout ? 'Pull-out time' : 'Safe work duration'}
                  </div>
                  {!safeWorkDuration.immediatePullout && (
                    <div className="mb-0.5">
                      <span className="text-[18px] font-semibold text-ink">{safeWorkDuration.minutes}</span>{' '}
                      <span className="text-ink-muted">min before mandatory cooling break</span>
                    </div>
                  )}
                  <p className="text-ink-2">{safeWorkDuration.message}</p>
                </div>
              )}

              {r.recommendation &&
                (quietlyResolved && lastResolved ? (
                  // Resolved by supervisor override while the sensor was
                  // still reading hot — a quiet, neutral-ink note instead of
                  // the full urgent box, so the dashboard doesn't look like
                  // it ignored the "Mark resolved" click. Same glyph
                  // ActionLogPanel uses for a `resolved` entry.
                  <div className="mt-2 rounded bg-white/5 px-3 py-2 text-[11px] leading-relaxed ring-1 ring-hairline ring-inset">
                    <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.09em] text-ink-muted uppercase">
                      <span aria-hidden="true" className="text-[8px]">
                        ☑
                      </span>
                      Resolved — monitoring
                    </div>
                    <p className="text-ink-2">
                      Resolved {timeLabel(lastResolved.timestamp)} — {lastResolved.actor}. Monitoring
                      conditions — ambient still elevated.
                    </p>
                  </div>
                ) : (
                  <div
                    className="mt-2 rounded px-3 py-2 text-[11px] leading-relaxed"
                    style={{
                      background: `${SEVERITY_META[r.severity].hex}14`,
                      boxShadow: `inset 0 0 0 1px ${SEVERITY_META[r.severity].hex}44`,
                    }}
                  >
                    <div
                      className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.09em] uppercase"
                      style={{ color: SEVERITY_META[r.severity].hex }}
                    >
                      <span aria-hidden="true" className="text-[8px]">
                        {SEVERITY_META[r.severity].glyph}
                      </span>
                      Recommended action
                    </div>
                    <p className="text-ink-2">{r.recommendation}</p>

                    {/* Secondary "planning ahead" line — muted and set off by
                        a rule so it reads as forward-looking context, not
                        another urgent instruction competing with the line
                        above it. */}
                    {planningLine && (
                      <p className="mt-1.5 border-t border-white/10 pt-1.5 text-[10px] leading-relaxed text-ink-muted">
                        {planningLine}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap gap-1.5">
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
                      {r.status === 'danger' && (
                        <ActionButton
                          label="Dispatch crew"
                          doneLabel={dispatchDoneLabel}
                          done={Boolean(dispatchEntry)}
                          onClick={() =>
                            actionLog.addAction({
                              zoneId: r.zone.zone_id,
                              zoneName: r.zone.name,
                              type: 'dispatch',
                              actor: 'Site Supervisor',
                              note: `Crew dispatched — pulling ${r.zone.name} to indoor/conditioned space. Heat index ${r.heatIndexC.toFixed(1)} °C.`,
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
                              'Marked resolved by Site Supervisor — crew relocated, conditions still elevated.',
                            )
                          }
                        />
                      )}
                    </div>
                  </div>
                ))}

              {/* Suggested physical cooling measures — a middle option
                  between "do nothing" and "pull the crew". Shown for any
                  not-safe outdoor zone regardless of which box above is
                  showing (urgent or resolved-and-monitoring): a deployed
                  misting fan or shade canopy is just as relevant to a zone
                  that's being actively handled as to one that's already been
                  marked resolved but is still running hot. */}
              {interventions.length > 0 && (
                <div className="mt-2 rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset">
                  <div className="mb-1.5 text-[10px] font-medium tracking-[0.06em] text-ink-muted uppercase">
                    Suggested cooling measures
                  </div>
                  <ul className="space-y-1.5">
                    {interventions.map((iv) => {
                      // Session-wide (not resolution-boundary-scoped) on
                      // purpose: physical equipment like a shade canopy
                      // stays deployed across episodes, unlike a per-episode
                      // acknowledge/dispatch, so this deliberately doesn't
                      // re-arm the way those do.
                      const implementedEntry = actionLog.log.find(
                        (e) =>
                          e.zoneId === r.zone.zone_id && e.type === 'intervention' && e.note.includes(iv.label),
                      )
                      return (
                        <li key={iv.id} className="flex items-start justify-between gap-2 text-[11px]">
                          <div className="min-w-0">
                            <div className="text-ink-2">
                              {iv.label}{' '}
                              <span className="tnum text-ink-muted">· {iv.estCostRange}</span>
                            </div>
                            <div className="text-[10px] text-ink-muted">{iv.note}</div>
                          </div>
                          <ActionButton
                            label="Mark implemented"
                            doneLabel={
                              implementedEntry ? `✓ Implemented ${timeLabel(implementedEntry.timestamp)}` : ''
                            }
                            done={Boolean(implementedEntry)}
                            onClick={() =>
                              actionLog.addAction({
                                zoneId: r.zone.zone_id,
                                zoneName: r.zone.name,
                                type: 'intervention',
                                actor: 'Site Supervisor',
                                note: `Deployed ${iv.label} to ${r.zone.name} — estimated cost ${iv.estCostRange}.`,
                              })
                            }
                          />
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )}

              {/* Zone has already recovered on its own but still has an
                  active logged action — a brief window before the automatic
                  detector in useFacilityTelemetry catches up, or a manual
                  close-out the operator wants to do explicitly. No
                  recommendation box to nest it in here, since the zone is
                  safe. */}
              {!r.recommendation && active && (
                <div className="mt-2 flex justify-end">
                  <ActionButton
                    label="Mark resolved"
                    doneLabel=""
                    done={false}
                    onClick={() =>
                      actionLog.resolveZone(r.zone.zone_id, r.zone.name, 'Marked resolved by Site Supervisor.')
                    }
                  />
                </div>
              )}

              <div className="mt-2">
                <ManualZoneInput
                  label="Current occupancy"
                  unit="people"
                  value={manualInputs.inputs.get(r.zone.zone_id)?.occupancyCount}
                  onChange={(v) => manualInputs.setOccupancy(r.zone.zone_id, v)}
                  max={200}
                />
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
