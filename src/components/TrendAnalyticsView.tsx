import { useMemo } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { getIncidentHistory, type IncidentEvent, type SyntheticResponseType } from '../lib/incidentHistory'
import {
  analyzeZonePattern,
  estimatePayback,
  getStructuralRecommendations,
  type ZonePattern,
} from '../lib/adaptationRecommendations'
import type { ActionLog } from '../hooks/useActionLog'
import type { Facility, FacilityLocation } from '../services/temperatureApi'
import { ActionButton } from './ActionButton'

// ─── Cross-facility comparison helpers (Part H) ─────────────────────────────
// Pure aggregations over the same `getIncidentHistory` generator every other
// trend figure in this view already uses — no second synthetic-history
// source, just wider (portfolio-spanning, or longer-window) reads of it.

/** Longer window than the single-facility view's `DAYS` (7) — three weeks
 *  gives each weekday 3 samples instead of 1, which is the minimum for
 *  "worst day of week" to mean anything rather than reporting noise. */
const WEEKDAY_WINDOW_DAYS = 21

interface FacilityEscalationSummary {
  facility: Facility
  escalationCount: number
  daysObserved: number
  ratePerDay: number
  avgResolutionMin: number | null
}

function summarizeFacilityEscalations(facility: Facility, daysObserved: number): FacilityEscalationSummary {
  const events = facility.locations.flatMap((loc) =>
    getIncidentHistory(facility.facilityId, loc.locationId, daysObserved),
  )
  const resolved = events.filter((e) => e.resolved && e.timeToResolutionMin !== null)
  const avgResolutionMin = resolved.length
    ? Math.round(resolved.reduce((sum, e) => sum + (e.timeToResolutionMin ?? 0), 0) / resolved.length)
    : null
  return {
    facility,
    escalationCount: events.length,
    daysObserved,
    ratePerDay: Math.round((events.length / daysObserved) * 10) / 10,
    avgResolutionMin,
  }
}

interface ZoneEscalationSummary {
  zoneId: string
  zoneName: string
  facilityName: string
  escalationCount: number
}

/** Every zone across every facility in the portfolio, ranked by escalation
 *  count — "which zone has the worst record," not just which facility. */
function worstZonesAcrossPortfolio(facilities: Facility[], daysObserved: number, top = 5): ZoneEscalationSummary[] {
  const byZone = new Map<string, ZoneEscalationSummary>()
  for (const facility of facilities) {
    for (const loc of facility.locations) {
      const events = getIncidentHistory(facility.facilityId, loc.locationId, daysObserved)
      for (const e of events) {
        const existing = byZone.get(e.zoneId)
        if (existing) existing.escalationCount += 1
        else byZone.set(e.zoneId, { zoneId: e.zoneId, zoneName: e.zoneName, facilityName: facility.name, escalationCount: 1 })
      }
    }
  }
  return [...byZone.values()].sort((a, b) => b.escalationCount - a.escalationCount).slice(0, top)
}

const WEEKDAY_ORDER = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "Which day of week is worst" — a reframe of "which month is worst" for a
 *  synthetic history window that's realistically a few weeks, not a year;
 *  extending the generator to true monthly-scale synthetic data would cost
 *  more than the feature is worth here. Still clearly a simulated pattern,
 *  not a claim about any specific calendar month. */
function escalationsByWeekday(facility: Facility, daysObserved: number): { day: string; count: number }[] {
  const events: IncidentEvent[] = facility.locations.flatMap((loc) =>
    getIncidentHistory(facility.facilityId, loc.locationId, daysObserved),
  )
  const counts = new Map<string, number>(WEEKDAY_ORDER.map((d) => [d, 0]))
  for (const e of events) {
    const day = new Date(e.date).toLocaleDateString('en-US', { weekday: 'short' })
    if (counts.has(day)) counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  return WEEKDAY_ORDER.map((day) => ({ day, count: counts.get(day) ?? 0 }))
}

const SERIES = '#3987e5'
const GRID = '#2c2c2a'
const AXIS = '#383835'
const MUTED = '#898781'

const DAYS = 7

const RESPONSE_LABEL: Record<SyntheticResponseType, string> = {
  dispatch: 'Dispatch',
  acknowledge: 'Acknowledge',
  defer_maintenance: 'Defer maintenance',
  none: 'Auto-resolved (no action)',
}

/** Same local-shape-not-library-generics approach `TempTrendChart`'s tooltip
 *  uses — Recharts' `content` prop generics don't infer cleanly. */
interface DayTooltipProps {
  active?: boolean
  label?: string | number
  payload?: readonly { value?: unknown }[]
}

function DayCountTooltip({ active, payload, label }: DayTooltipProps) {
  if (!active || !payload?.length) return null
  const value = Number(payload[0]?.value)
  if (!Number.isFinite(value)) return null
  return (
    <div className="rounded border border-hairline bg-plane/95 px-2.5 py-2 shadow-lg">
      <div className="tnum text-[10px] text-ink-muted">{label}</div>
      <div className="tnum text-[15px] font-semibold text-ink">
        {value} escalation{value === 1 ? '' : 's'}
      </div>
    </div>
  )
}

function timeLabel(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
}

function paybackLabel(months: number | null): string {
  if (months === null) return '—'
  const rounded = Math.max(1, Math.round(months))
  return `~${rounded} month${rounded === 1 ? '' : 's'}`
}

interface TrendAnalyticsViewProps {
  facility: Facility
  location: FacilityLocation
  /** Every facility in the live registry — needed for the cross-facility
   *  comparison sections (Part H), which the rest of this view's
   *  single-facility scope doesn't otherwise require. */
  facilities: Facility[]
  actionLog: ActionLog
}

/**
 * Historical trend analytics for the selected facility/location — a
 * simulated week of escalations (see `lib/incidentHistory.ts`), how long
 * they took to close out, and how they got closed. Reachable as its own
 * top-level tab (see `Header`'s view switch), the same pattern the
 * single-facility/portfolio split already uses, rather than being squeezed
 * into the live operational grid.
 */
export function TrendAnalyticsView({ facility, location, facilities, actionLog }: TrendAnalyticsViewProps) {
  const events = useMemo(
    () => getIncidentHistory(facility.facilityId, location.locationId, DAYS),
    [facility.facilityId, location.locationId],
  )

  // ── Cross-facility comparisons (Part H) ──────────────────────────────────
  const facilityComparison = useMemo(
    () =>
      facilities
        .map((f) => summarizeFacilityEscalations(f, DAYS))
        .sort((a, b) => b.ratePerDay - a.ratePerDay),
    [facilities],
  )
  const worstZones = useMemo(() => worstZonesAcrossPortfolio(facilities, DAYS), [facilities])
  const weekdayPattern = useMemo(
    () => escalationsByWeekday(facility, WEEKDAY_WINDOW_DAYS),
    [facility],
  )
  const worstWeekday = useMemo(
    () => weekdayPattern.reduce((best, cur) => (cur.count > best.count ? cur : best), weekdayPattern[0]),
    [weekdayPattern],
  )

  // Structural-fix candidates: outdoor zones that escalate often enough this
  // simulated week to call chronic, not a one-off. Reuses the same
  // `events` — no second synthetic history source.
  const chronicPatterns = useMemo(() => {
    const patterns: ZonePattern[] = []
    for (const zone of location.zones) {
      if (zone.kind !== 'outdoor') continue
      const pattern = analyzeZonePattern(zone.zone_id, events, DAYS)
      if (pattern?.chronic) patterns.push(pattern)
    }
    return patterns
  }, [location.zones, events])
  const recommendations = getStructuralRecommendations()

  const perDay = useMemo(() => {
    const buckets = new Map<string, number>()
    const order: string[] = []
    // Pre-seed every day in the window so a quiet day shows as a zero bar
    // rather than a missing one.
    for (let i = DAYS - 1; i >= 0; i -= 1) {
      const label = new Date(Date.now() - i * 86_400_000).toLocaleDateString('en-US', { weekday: 'short' })
      buckets.set(label, 0)
      order.push(label)
    }
    for (const e of events) {
      const label = new Date(e.date).toLocaleDateString('en-US', { weekday: 'short' })
      if (buckets.has(label)) buckets.set(label, (buckets.get(label) ?? 0) + 1)
    }
    return order.map((day) => ({ day, count: buckets.get(day) ?? 0 }))
  }, [events])

  const resolvedEvents = useMemo(
    () => events.filter((e) => e.resolved && e.timeToResolutionMin !== null),
    [events],
  )
  const avgResolutionMin = resolvedEvents.length
    ? Math.round(
        resolvedEvents.reduce((sum, e) => sum + (e.timeToResolutionMin ?? 0), 0) / resolvedEvents.length,
      )
    : null

  const breakdown = useMemo(() => {
    const counts: Record<SyntheticResponseType, number> = {
      dispatch: 0,
      acknowledge: 0,
      defer_maintenance: 0,
      none: 0,
    }
    let unresolved = 0
    for (const e of events) {
      if (!e.resolved) {
        unresolved += 1
        continue
      }
      counts[e.response] += 1
    }
    return { counts, unresolved }
  }, [events])

  return (
    <div
      className={[
        'grid min-h-0 gap-3 lg:h-full',
        'grid-cols-1 lg:grid-cols-[minmax(0,1.35fr)_minmax(340px,1fr)]',
      ].join(' ')}
    >
      <section className="flex min-h-[420px] flex-col rounded-md border border-hairline bg-surface lg:min-h-0">
        <div className="border-b border-hairline px-4 py-2.5">
          <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
            Escalations per day
          </h2>
          <p className="text-[11px] text-ink-muted">
            {facility.name} — {location.name} · simulated, last {DAYS} days
          </p>
        </div>

        <div className="flex-1 px-4 py-3">
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={perDay} margin={{ top: 8, right: 12, bottom: 4, left: -18 }}>
                <CartesianGrid stroke={GRID} strokeWidth={1} vertical={false} />
                <XAxis
                  dataKey="day"
                  tick={{ fill: MUTED, fontSize: 10 }}
                  tickLine={false}
                  axisLine={{ stroke: AXIS }}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: MUTED, fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  width={44}
                />
                <Tooltip
                  content={(props) => <DayCountTooltip {...props} />}
                  cursor={{ fill: 'rgba(255,255,255,0.05)' }}
                />
                <Bar dataKey="count" fill={SERIES} radius={[2, 2, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-1.5 text-[10px] text-ink-muted">
            {events.length} escalations simulated over {DAYS} days — generated from the same diurnal-plus-noise
            model and severity thresholds the live dashboard scores against, not a separate random model.
          </p>
        </div>
      </section>

      <div className="flex min-h-0 flex-col gap-3 lg:overflow-y-auto lg:pr-0.5">
        <section className="rounded-md border border-hairline bg-surface px-4 py-3">
          <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
            Average time to resolution
          </div>
          <div className="tnum text-[28px] leading-tight font-semibold text-ink">
            {avgResolutionMin !== null ? `${avgResolutionMin} min` : '—'}
          </div>
          <p className="mt-1 text-[10px] text-ink-muted">
            Across {resolvedEvents.length} resolved episodes this simulated week.
          </p>
        </section>

        <section className="flex flex-col rounded-md border border-hairline bg-surface">
          <div className="border-b border-hairline px-4 py-2.5">
            <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
              Response breakdown
            </h2>
            <p className="text-[11px] text-ink-muted">How each escalation was closed out</p>
          </div>
          <ul className="divide-y divide-hairline">
            {(['dispatch', 'acknowledge', 'defer_maintenance', 'none'] as const).map((type) => (
              <li key={type} className="flex items-center justify-between px-4 py-2 text-[11px]">
                <span className="text-ink-2">{RESPONSE_LABEL[type]}</span>
                <span className="tnum font-semibold text-ink">{breakdown.counts[type]}</span>
              </li>
            ))}
            {breakdown.unresolved > 0 && (
              <li className="flex items-center justify-between px-4 py-2 text-[11px]">
                <span className="text-ink-2">Still elevated (unresolved)</span>
                <span className="tnum font-semibold text-ink">{breakdown.unresolved}</span>
              </li>
            )}
          </ul>
        </section>

        {/* Cross-facility comparisons (Part H) — additive to the
            single-facility figures above, not a competing view. Only
            meaningful with more than one facility in the portfolio. */}
        {facilities.length > 1 && (
          <section className="flex flex-col rounded-md border border-hairline bg-surface">
            <div className="border-b border-hairline px-4 py-2.5">
              <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
                Facilities compared
              </h2>
              <p className="text-[11px] text-ink-muted">Escalation rate &amp; response time, worst first</p>
            </div>
            <ul className="divide-y divide-hairline">
              {facilityComparison.map((f) => (
                <li
                  key={f.facility.facilityId}
                  className={[
                    'flex items-center justify-between gap-3 px-4 py-2 text-[11px]',
                    f.facility.facilityId === facility.facilityId ? 'bg-white/[0.03]' : '',
                  ].join(' ')}
                >
                  <span className="min-w-0 truncate text-ink-2">
                    {f.facility.name}
                    {f.facility.facilityId === facility.facilityId && (
                      <span className="ml-1.5 text-[9px] text-ink-muted uppercase">· selected</span>
                    )}
                  </span>
                  <span className="tnum flex flex-none items-center gap-3 text-right">
                    <span className="text-ink">{f.ratePerDay}/day</span>
                    <span className="text-ink-muted">
                      {f.avgResolutionMin !== null ? `${f.avgResolutionMin} min` : '—'}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {worstZones.length > 0 && (
          <section className="flex flex-col rounded-md border border-hairline bg-surface">
            <div className="border-b border-hairline px-4 py-2.5">
              <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
                Worst zones portfolio-wide
              </h2>
              <p className="text-[11px] text-ink-muted">By escalation count, every facility combined</p>
            </div>
            <ul className="divide-y divide-hairline">
              {worstZones.map((z, i) => (
                <li key={z.zoneId} className="flex items-center justify-between gap-3 px-4 py-2 text-[11px]">
                  <span className="min-w-0 truncate text-ink-2">
                    <span className="tnum text-ink-muted">{i + 1}.</span> {z.zoneName}
                    <span className="text-ink-muted"> — {z.facilityName}</span>
                  </span>
                  <span className="tnum flex-none font-semibold text-ink">{z.escalationCount}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="rounded-md border border-hairline bg-surface px-4 py-3">
          <div className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">Worst day of week</div>
          <div className="tnum text-[22px] leading-tight font-semibold text-ink">
            {worstWeekday.count > 0 ? worstWeekday.day : '—'}
          </div>
          <div className="mt-2 flex items-end gap-1.5">
            {weekdayPattern.map((d) => {
              const max = Math.max(1, ...weekdayPattern.map((w) => w.count))
              const heightPct = Math.max(6, (d.count / max) * 100)
              const isWorst = d.day === worstWeekday.day && d.count > 0
              return (
                <div key={d.day} className="flex flex-1 flex-col items-center gap-1">
                  <div className="flex h-12 w-full items-end">
                    <div
                      className={['w-full rounded-t-sm', isWorst ? 'bg-warning' : 'bg-series-1/60'].join(' ')}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                  <span className="text-[9px] text-ink-muted">{d.day}</span>
                </div>
              )
            })}
          </div>
          <p className="mt-2 text-[10px] text-ink-muted">
            {facility.name} — {WEEKDAY_WINDOW_DAYS}-day simulated pattern, not a claim about any specific
            calendar month.
          </p>
        </section>

        {/* Structural/permanent adaptation — only appears for a zone whose
            pattern actually crosses the chronic bar (see
            `analyzeZonePattern`). This is deliberately absent, not
            zero-valued, for every other zone: real filler here would blunt
            the point of only recommending a fix when there's a genuine
            pattern to act on. */}
        {chronicPatterns.length > 0 && (
          <section className="flex flex-col rounded-md border border-hairline bg-surface">
            <div className="border-b border-hairline px-4 py-2.5">
              <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
                Adaptation recommendations
              </h2>
              <p className="text-[11px] text-ink-muted">
                Structural fixes for zones that escalate chronically — reduce how often, not just react
              </p>
            </div>

            <div className="divide-y divide-hairline">
              {chronicPatterns.map((pattern) => (
                <div key={pattern.zoneId} className="px-4 py-3">
                  <div className="text-[13px] font-medium text-ink">{pattern.zoneName}</div>
                  <div className="tnum text-[11px] text-ink-muted">
                    Escalated {pattern.escalationRateLabel} this simulated week ({pattern.escalationCount}{' '}
                    escalations)
                  </div>

                  <div className="mt-2 space-y-2">
                    {recommendations.map((rec) => {
                      const payback = estimatePayback(pattern, rec)
                      const plannedEntry = actionLog.log.find(
                        (e) =>
                          e.zoneId === pattern.zoneId &&
                          e.type === 'adaptation_planned' &&
                          e.note.includes(rec.label),
                      )
                      return (
                        <div
                          key={rec.id}
                          className="rounded bg-surface-2 px-3 py-2 ring-1 ring-hairline ring-inset"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-[12px] font-medium text-ink">{rec.label}</div>
                              <div className="tnum text-[10px] text-ink-muted">
                                {rec.estCostRange} · {rec.projectedEscalationReductionPct}
                              </div>
                            </div>
                            <ActionButton
                              label="Mark planned"
                              doneLabel={
                                plannedEntry ? `✓ Planned ${timeLabel(plannedEntry.timestamp)}` : ''
                              }
                              done={Boolean(plannedEntry)}
                              onClick={() =>
                                actionLog.addAction({
                                  zoneId: pattern.zoneId,
                                  zoneName: pattern.zoneName,
                                  type: 'adaptation_planned',
                                  actor: 'Site Supervisor',
                                  note: `${rec.label} planned for ${pattern.zoneName} (${rec.estCostRange}, projected ${rec.projectedEscalationReductionPct}).`,
                                })
                              }
                            />
                          </div>
                          <p className="mt-1.5 text-[10px] leading-relaxed text-ink-muted">{rec.rationale}</p>
                          <p className="tnum mt-1 text-[10px] text-ink-2">
                            Payback: {paybackLabel(payback.paybackMonths)}
                          </p>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>

            <p className="border-t border-hairline px-4 py-2 text-[10px] leading-relaxed text-ink-muted">
              A projection built on projections: a simulated week's escalation rate, an estimated
              conservative reduction range, and the same general reference incident cost used elsewhere in
              this app — not a guarantee for this specific zone.
            </p>
          </section>
        )}

        <section className="rounded-md border border-hairline bg-surface px-4 py-3">
          <p className="text-[10px] leading-relaxed text-ink-muted">
            Simulated for demonstration — a plausible week generated from the same diurnal-plus-noise model
            and severity thresholds the live dashboard scores against, not a record of real events at this
            facility.
          </p>
        </section>
      </div>
    </div>
  )
}
