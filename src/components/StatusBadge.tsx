import { SEVERITY_META, type Severity } from '../lib/riskScoring'

const TONE: Record<Severity, { text: string; bg: string; ring: string }> = {
  good: { text: 'text-good', bg: 'bg-good/12', ring: 'ring-good/35' },
  warning: { text: 'text-warning', bg: 'bg-warning/12', ring: 'ring-warning/35' },
  critical: { text: 'text-critical', bg: 'bg-critical/14', ring: 'ring-critical/40' },
}

interface StatusBadgeProps {
  severity: Severity
  label: string
  /** `lg` is for the single facility-level roll-up in the header. */
  size?: 'sm' | 'lg'
}

/**
 * The one way status is rendered in this app.
 *
 * Always ships glyph + text alongside the hue. Red and green measure only
 * dE 4.1 apart under deuteranopia, so colour alone would leave the two most
 * consequential states indistinguishable for ~6% of men.
 */
export function StatusBadge({ severity, label, size = 'sm' }: StatusBadgeProps) {
  const tone = TONE[severity]
  const { glyph } = SEVERITY_META[severity]

  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 rounded font-semibold uppercase ring-1 ring-inset whitespace-nowrap',
        tone.text,
        tone.bg,
        tone.ring,
        size === 'lg' ? 'px-3 py-1.5 text-sm tracking-[0.1em]' : 'px-2 py-0.5 text-[10px] tracking-[0.09em]',
      ].join(' ')}
    >
      <span aria-hidden="true" className={size === 'lg' ? 'text-[10px]' : 'text-[8px]'}>
        {glyph}
      </span>
      {label}
    </span>
  )
}

/**
 * Small persistent marker for a zone with an active, not-yet-resolved logged
 * action (acknowledge / dispatch / defer_maintenance) — see `useActionLog`'s
 * `hasActiveAction`. Deliberately neutral ink rather than a status hue: "an
 * operator is handling this" is an operational fact, not a thermal severity,
 * and this app reserves colour for the fixed severity ramp.
 */
export function InProgressTag() {
  return (
    <span className="inline-flex items-center gap-1 rounded bg-white/5 px-1.5 py-0.5 text-[9px] font-semibold tracking-[0.06em] text-ink-2 uppercase ring-1 ring-white/15 ring-inset">
      <span aria-hidden="true" className="text-[8px]">
        ‣
      </span>
      In progress
    </span>
  )
}

/**
 * Legend for the status ramp. Present because a colour scale that carries
 * meaning needs a key that names each state in words.
 */
export function StatusLegend({ labels }: { labels: Record<Severity, string> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {(Object.keys(labels) as Severity[]).map((sev) => (
        <span key={sev} className="inline-flex items-center gap-1.5 text-[10px] text-ink-muted">
          <span aria-hidden="true" style={{ color: SEVERITY_META[sev].hex }} className="text-[8px]">
            {SEVERITY_META[sev].glyph}
          </span>
          {labels[sev]}
        </span>
      ))}
    </div>
  )
}
