import { useMemo } from 'react'
import type { Facility } from '../services/temperatureApi'
import { worstLocation, type FacilitySummary } from '../hooks/usePortfolioTelemetry'
import { FACILITY_LABEL, SEVERITY_RANK, worstSeverity } from '../lib/riskScoring'
import { computeFacilityResilienceScore, computePortfolioResilienceScore } from '../lib/resilienceScore'
import { StatusBadge } from './StatusBadge'
import { ResilienceGradeBadge } from './ResilienceGradeBadge'
import { PortfolioMap } from './PortfolioMap'

interface PortfolioViewProps {
  summaries: FacilitySummary[]
  /** Switches back to the single-facility view for this (facility, location)
   *  pair — wired to both a marker click on the map and the "View facility"
   *  row action, so the two entry points behave identically. */
  onSelectLocation: (facilityId: string, locationId: string) => void
  /** Opens the "Add Facility" form. */
  onAddFacility: () => void
  /** Opens the "Edit facility" (name-only) form for one row's facility. */
  onEditFacility: (facility: Facility) => void
}

/**
 * City-portfolio roll-up: worst-of-all-facilities badge, a wide-area map, and
 * a table ranking every facility worst-first. This is the "zoomed out" twin of
 * the single-facility dashboard — same status ramp, same never-color-alone
 * rule, one level up the hierarchy. Rolls up **by facility**, not by
 * location: a facility with more than one site shows its worst location's
 * severity and a location count, not a row per site.
 */
export function PortfolioView({ summaries, onSelectLocation, onAddFacility, onEditFacility }: PortfolioViewProps) {
  const allLoaded = summaries.every((s) => s.risk !== null)

  const portfolioSeverity = worstSeverity(summaries.map((s) => s.risk?.severity ?? 'good'))

  // Name the specific facility driving the roll-up, the same way
  // `rollUpFacilityRisk` names the specific zone within one facility —
  // "Critical" alone doesn't tell an operator which site to open.
  const driverSummary =
    portfolioSeverity !== 'good'
      ? summaries.find((s) => s.risk?.severity === portfolioSeverity)
      : undefined
  const driverText = !allLoaded
    ? 'Acquiring telemetry…'
    : portfolioSeverity === 'good'
      ? 'All facilities nominal'
      : driverSummary
        ? `${driverSummary.facility.name} — ${driverSummary.risk?.driver}`
        : 'Multiple facilities elevated'

  const ranked = useMemo(
    () =>
      [...summaries].sort(
        (a, b) => SEVERITY_RANK[b.risk?.severity ?? 'good'] - SEVERITY_RANK[a.risk?.severity ?? 'good'],
      ),
    [summaries],
  )

  // Resilience Score column — a track record, not a live reading (see
  // `resilienceScore.ts`'s doc comment), integrated into the existing
  // severity-ranked list rather than a second competing ranked list. Every
  // facility here gets the reduced (`actionLog: null`) score: none of them
  // are the currently-selected single-facility view, which is the only
  // place a real action log is available (see `computeFacilityResilienceScore`).
  const resilienceByFacility = useMemo(
    () => new Map(summaries.map((s) => [s.facility.facilityId, computeFacilityResilienceScore(s.facility, null)])),
    [summaries],
  )
  const portfolioResilience = useMemo(
    () => computePortfolioResilienceScore(summaries.map((s) => s.facility)),
    [summaries],
  )

  return (
    <div
      className={[
        'grid min-h-0 gap-3 lg:h-full',
        'grid-cols-1 lg:grid-cols-[minmax(0,1.35fr)_minmax(380px,1fr)]',
      ].join(' ')}
    >
      <PortfolioMap summaries={summaries} onSelectLocation={onSelectLocation} />

      <div className="flex min-h-0 flex-col gap-3 lg:overflow-y-auto lg:pr-0.5">
        {/* Portfolio-wide risk summary badge — worst severity across every
            facility, same fixed severity ramp the single-facility header uses. */}
        <section className="flex items-center justify-between gap-3 rounded-md border border-hairline bg-surface px-4 py-3">
          <div className="min-w-0">
            <div className="text-[10px] tracking-[0.11em] text-ink-muted uppercase">
              Portfolio thermal risk
            </div>
            <div className="max-w-[38ch] truncate text-[11px] text-ink-2" title={driverText}>
              {driverText}
            </div>
          </div>
          <div className="flex flex-none items-center gap-3">
            {allLoaded ? (
              <StatusBadge severity={portfolioSeverity} label={FACILITY_LABEL[portfolioSeverity]} size="lg" />
            ) : (
              <span className="rounded px-3 py-1.5 text-sm font-semibold tracking-[0.1em] text-ink-muted uppercase ring-1 ring-hairline ring-inset">
                —
              </span>
            )}
            {/* Portfolio Resilience Score, alongside — not replacing — the
                live severity badge, same "two different scores shown
                together" pattern the single-facility Header uses for Heat
                Risk Score. */}
            <div className="flex flex-col items-center gap-0.5">
              <ResilienceGradeBadge grade={portfolioResilience.grade} size="lg" />
              <span className="text-[8px] tracking-[0.05em] text-ink-muted uppercase">Resilience</span>
            </div>
          </div>
        </section>

        {/* Ranked list — worst facility first. */}
        <section className="flex min-h-0 flex-1 flex-col rounded-md border border-hairline bg-surface">
          <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
            <div>
              <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
                Facilities by severity
              </h2>
              <p className="text-[11px] text-ink-muted">
                Worst severity first · {summaries.length} facilities · grade = Resilience Score
              </p>
            </div>
            <button
              type="button"
              onClick={onAddFacility}
              className="shrink-0 rounded px-2.5 py-1 text-[10px] font-semibold tracking-[0.04em] uppercase text-ink-2 ring-1 ring-white/15 ring-inset transition-colors hover:bg-white/10 hover:text-ink"
            >
              + Add facility
            </button>
          </div>

          <ul className="divide-y divide-hairline overflow-y-auto">
            {ranked.map((s) => {
              const worst = s.locations.length ? worstLocation(s) : null
              const subtitle =
                s.locations.length > 1 ? `${s.locations.length} locations` : (worst?.location.locality ?? '—')
              const resilience = resilienceByFacility.get(s.facility.facilityId)

              return (
                <li key={s.facility.facilityId} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <div className="text-[13px] font-medium text-ink">{s.facility.name}</div>
                      <button
                        type="button"
                        onClick={() => onEditFacility(s.facility)}
                        title="Edit facility name"
                        aria-label={`Edit ${s.facility.name}`}
                        className="text-[10px] text-ink-muted transition-colors hover:text-ink-2"
                      >
                        ✎
                      </button>
                    </div>
                    <div className="text-[11px] text-ink-muted">{subtitle}</div>
                    <div className="mt-1 truncate text-[11px] text-ink-2" title={s.risk?.driver}>
                      {s.risk ? s.risk.driver : 'Acquiring telemetry…'}
                    </div>
                  </div>

                  <div className="flex flex-none items-start gap-2.5">
                    <div className="flex flex-col items-end gap-1.5">
                      {s.risk ? (
                        <StatusBadge severity={s.risk.severity} label={s.risk.label} />
                      ) : (
                        <span className="rounded px-2 py-0.5 text-[10px] font-semibold text-ink-muted uppercase ring-1 ring-hairline ring-inset">
                          —
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={!worst}
                        onClick={() => worst && onSelectLocation(s.facility.facilityId, worst.location.locationId)}
                        className="rounded px-2.5 py-1 text-[10px] font-semibold tracking-[0.04em] uppercase text-ink-2 ring-1 ring-white/15 ring-inset transition-colors hover:bg-white/10 hover:text-ink disabled:cursor-default disabled:opacity-50"
                      >
                        View facility
                      </button>
                    </div>

                    {/* Resilience Score column — a track record, integrated
                        into this severity-ranked row rather than a second
                        competing list (see `resilienceScore.ts`). */}
                    {resilience && <ResilienceGradeBadge grade={resilience.grade} />}
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      </div>
    </div>
  )
}

