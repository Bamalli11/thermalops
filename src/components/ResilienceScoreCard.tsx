import { useMemo } from 'react'
import {
  computeFacilityResilienceScore,
  RESILIENCE_GRADE_META,
  type ResilienceScoreBreakdown,
  type ResilienceTrend,
} from '../lib/resilienceScore'
import type { ActionLog } from '../hooks/useActionLog'
import type { Facility } from '../services/temperatureApi'

const MAX_POINTS = { exposure: 35, response: 30, adaptation: 20, predictive: 15 } as const

const COMPONENT_LABEL: Record<keyof typeof MAX_POINTS, string> = {
  exposure: 'Escalation exposure',
  response: 'Response effectiveness',
  adaptation: 'Adaptation investment',
  predictive: 'Predictive readiness',
}

const TREND_META: Record<ResilienceTrend, { glyph: string; label: string; hex: string }> = {
  improving: { glyph: '▲', label: 'Improving', hex: '#0ca30c' },
  declining: { glyph: '▼', label: 'Declining', hex: '#d03b3b' },
  flat: { glyph: '●', label: 'Steady', hex: '#898781' },
}

function ComponentBar({
  componentKey,
  points,
}: {
  componentKey: keyof typeof MAX_POINTS
  points: number
}) {
  const max = MAX_POINTS[componentKey]
  const pct = max > 0 ? Math.max(0, Math.min(100, (points / max) * 100)) : 0
  return (
    <div>
      <div className="mb-0.5 flex items-baseline justify-between text-[11px]">
        <span className="text-ink-2">{COMPONENT_LABEL[componentKey]}</span>
        <span className="tnum text-ink-muted">
          {points}/{max}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/5">
        <div className="h-full rounded-full bg-series-1" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

interface ResilienceScoreCardProps {
  facility: Facility
  actionLog: ActionLog
  onExportCertificate: () => void
}

/**
 * The facility's Resilience Score — a track record, not a live reading. See
 * `resilienceScore.ts`'s doc comment for the full distinction from the Heat
 * Risk Score shown elsewhere on this dashboard; the subtitle below restates
 * the short version so it reads as intentional in the UI, not confusing.
 *
 * Uses the currently-selected facility's real action log, so this always
 * renders the full 4-component score (`partial: false`) — the reduced,
 * `actionLog: null` version only ever appears in the portfolio leaderboard
 * and certificate for facilities the operator isn't currently looking at.
 */
export function ResilienceScoreCard({ facility, actionLog, onExportCertificate }: ResilienceScoreCardProps) {
  const breakdown: ResilienceScoreBreakdown = useMemo(
    () => computeFacilityResilienceScore(facility, actionLog.log),
    [facility, actionLog.log],
  )
  const gradeMeta = RESILIENCE_GRADE_META[breakdown.grade]
  const trendMeta = TREND_META[breakdown.trend]

  return (
    <section className="flex flex-col rounded-md border border-hairline bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
        <div>
          <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
            Resilience score
          </h2>
          <p className="text-[11px] text-ink-muted">
            Track record over time — distinct from the live Heat Risk Score above
          </p>
        </div>
        <button
          type="button"
          onClick={onExportCertificate}
          className="shrink-0 rounded px-2.5 py-1 text-[10px] font-semibold tracking-[0.04em] uppercase text-ink-2 ring-1 ring-white/15 ring-inset transition-colors hover:bg-white/10 hover:text-ink"
        >
          Export certificate
        </button>
      </div>

      <div className="px-4 py-3">
        <div className="flex items-center gap-4">
          <div
            className="flex size-16 flex-none items-center justify-center rounded-full text-[28px] leading-none font-bold ring-2"
            style={{ color: gradeMeta.hex, borderColor: gradeMeta.hex, boxShadow: `inset 0 0 0 2px ${gradeMeta.hex}` }}
          >
            {breakdown.grade}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="tnum text-[22px] font-semibold text-ink">{breakdown.score}</span>
              <span className="text-[11px] text-ink-muted">/ 100 · {gradeMeta.label}</span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px]" style={{ color: trendMeta.hex }}>
              <span aria-hidden="true" className="text-[8px]">
                {trendMeta.glyph}
              </span>
              <span className="font-medium">{trendMeta.label}</span>
              <span className="tnum text-ink-muted">
                ({breakdown.trendDeltaPts >= 0 ? '+' : ''}
                {breakdown.trendDeltaPts} pts vs last week)
              </span>
            </div>
            <p className="mt-1 text-[10px] text-ink-muted">
              Strongest: {breakdown.strongestFactor} · Weakest: {breakdown.weakestFactor}
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          <ComponentBar componentKey="exposure" points={breakdown.points.exposure} />
          <ComponentBar componentKey="response" points={breakdown.points.response} />
          <ComponentBar componentKey="adaptation" points={breakdown.points.adaptation} />
          <ComponentBar componentKey="predictive" points={breakdown.points.predictive} />
        </div>

        {breakdown.predictiveSampleSize === 0 && (
          <p className="mt-3 text-[10px] leading-relaxed text-ink-muted">
            Predictive readiness has no warnings to measure against yet this session — scored at a neutral
            default until at least one escalation alert has been observed.
          </p>
        )}

        <p className="mt-2 text-[10px] leading-relaxed text-ink-muted">
          Built from a simulated week's escalation pattern, this session's real response log, and structural
          adaptations marked planned — illustrative, not an audited or certified rating.
        </p>
      </div>
    </section>
  )
}
