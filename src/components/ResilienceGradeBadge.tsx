import { RESILIENCE_GRADE_META, type ResilienceGrade } from '../lib/resilienceScore'

interface ResilienceGradeBadgeProps {
  grade: ResilienceGrade
  size?: 'sm' | 'lg'
}

/**
 * Compact letter-grade badge for the Resilience Score (`resilienceScore.ts`)
 * — used wherever a compact indicator is more appropriate than
 * `ResilienceScoreCard`'s full breakdown, e.g. one row of the portfolio
 * leaderboard. The grade letter is itself the accessible label — unlike the
 * glyph-based `StatusBadge`/`HeatRiskScoreBadge`, there's no colour-only
 * state here to guard against, since a bare letter is already text.
 */
export function ResilienceGradeBadge({ grade, size = 'sm' }: ResilienceGradeBadgeProps) {
  const meta = RESILIENCE_GRADE_META[grade]
  return (
    <span
      title={`Resilience score: ${meta.label}`}
      className={[
        'inline-flex flex-none items-center justify-center rounded-full font-bold ring-1 ring-inset',
        size === 'lg' ? 'size-9 text-[16px]' : 'size-6 text-[11px]',
      ].join(' ')}
      style={{ color: meta.hex, borderColor: meta.hex, boxShadow: `inset 0 0 0 1px ${meta.hex}` }}
    >
      {grade}
    </span>
  )
}
