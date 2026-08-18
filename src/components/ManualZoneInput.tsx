import { useId } from 'react'

interface ManualZoneInputProps {
  label: string
  unit: string
  value: number | undefined
  onChange: (value: number | null) => void
  max?: number
}

/**
 * A single manually-entered per-zone number (server load % or occupancy
 * count) — see `useManualZoneInputs`. Clearly labeled as manager-reported,
 * not sensor data: the "Manually reported" tag only appears once a value is
 * actually set, and clearing the field (back to blank) removes both the tag
 * and the value's contribution to the Heat Risk Score — no fabricated
 * default is ever substituted for an unset field.
 */
export function ManualZoneInput({ label, unit, value, onChange, max }: ManualZoneInputProps) {
  const inputId = useId()

  return (
    <div className="flex items-center justify-between gap-2 rounded bg-surface-2 px-2.5 py-1.5 ring-1 ring-hairline ring-inset">
      <label htmlFor={inputId} className="text-[10px] text-ink-muted">
        {label}
      </label>
      <div className="flex items-center gap-1.5">
        {typeof value === 'number' && (
          <span className="rounded bg-white/5 px-1 py-0.5 text-[8px] font-semibold tracking-[0.05em] text-ink-muted uppercase ring-1 ring-hairline ring-inset">
            Manually reported
          </span>
        )}
        <input
          id={inputId}
          type="number"
          min={0}
          max={max}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          placeholder="—"
          className="tnum w-14 rounded bg-surface px-1.5 py-0.5 text-right text-[11px] text-ink ring-1 ring-hairline ring-inset focus:outline-none"
        />
        <span className="w-10 text-[10px] text-ink-muted">{unit}</span>
      </div>
    </div>
  )
}
