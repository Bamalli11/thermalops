import { HEAT_RISK_TIER_META, type HeatRiskTier } from '../lib/heatRiskScore'

const TONE: Record<HeatRiskTier, { text: string; bg: string; ring: string }> = {
  safe: { text: 'text-good', bg: 'bg-good/12', ring: 'ring-good/35' },
  caution: { text: 'text-warning', bg: 'bg-warning/12', ring: 'ring-warning/35' },
  // `--color-serious` — already reserved in index.css's fixed status ramp,
  // unused until this tier — Tailwind v4 generates `text-serious`/`bg-serious`/
  // `ring-serious` utilities from it automatically, the same mechanism that
  // makes `text-good`/`text-warning`/`text-critical` above work.
  high: { text: 'text-serious', bg: 'bg-serious/12', ring: 'ring-serious/35' },
  critical: { text: 'text-critical', bg: 'bg-critical/14', ring: 'ring-critical/40' },
}

interface HeatRiskScoreBadgeProps {
  score: number
  tier: HeatRiskTier
  /** `lg` is for the facility-level roll-up in the header. */
  size?: 'sm' | 'lg'
  /** Optional muted caption under the badge naming the dominant scoring
   *  factor — the "why" behind the number (see `computeHeatRiskScore`'s
   *  `dominantFactor`). Omitted in tight layouts. */
  driver?: string
}

/**
 * The Heat Risk Score's display — same glyph-carries-state rule as
 * `StatusBadge`, extended to this score's four tiers (the existing three-tier
 * `Severity` plus `high`, the "between warning and critical" tier — see
 * `heatRiskScore.ts`'s doc comment for how the two systems stay aligned).
 * Shows the numeric score prominently alongside the tier label, e.g.
 * "72 · HIGH RISK", rather than the label alone — the number is what makes
 * this a *score*, not just a fourth status colour.
 */
export function HeatRiskScoreBadge({ score, tier, size = 'sm', driver }: HeatRiskScoreBadgeProps) {
  const tone = TONE[tier]
  const { glyph, label } = HEAT_RISK_TIER_META[tier]

  return (
    <div className="flex flex-col items-end gap-0.5">
      <span
        className={[
          'inline-flex items-center gap-1.5 rounded font-semibold uppercase ring-1 ring-inset whitespace-nowrap',
          tone.text,
          tone.bg,
          tone.ring,
          size === 'lg' ? 'px-3 py-1.5 text-sm tracking-[0.08em]' : 'px-2 py-0.5 text-[10px] tracking-[0.07em]',
        ].join(' ')}
      >
        <span aria-hidden="true" className={size === 'lg' ? 'text-[10px]' : 'text-[8px]'}>
          {glyph}
        </span>
        <span className={['tnum font-bold', size === 'lg' ? 'text-base' : 'text-[12px]'].join(' ')}>{score}</span>
        <span aria-hidden="true" className="opacity-50">
          ·
        </span>
        {label}
      </span>
      {driver && <span className="text-[9px] text-ink-muted">driven by {driver}</span>}
    </div>
  )
}
