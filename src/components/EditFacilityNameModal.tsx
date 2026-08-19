import { useState, type FormEvent } from 'react'
import type { Facility } from '../services/temperatureApi'
import { Field, inputClass } from './FacilityFormModal'

interface EditFacilityNameModalProps {
  facility: Facility
  onSubmit: (name: string) => void
  onClose: () => void
}

/**
 * Renaming a facility (Part 3) is deliberately its own small modal rather
 * than a mode on `FacilityFormModal`: a facility's own editable surface is
 * just its name (each of its locations is edited individually, via
 * `FacilityFormModal`'s 'edit-location' mode instead), so reusing the full
 * location field set here would mean rendering — and skipping — most of it.
 * Shares its shell chrome and `Field`/`inputClass` styling with
 * `FacilityFormModal` for a consistent look between the two.
 */
export function EditFacilityNameModal({ facility, onSubmit, onClose }: EditFacilityNameModalProps) {
  const [name, setName] = useState(facility.name)
  const [touched, setTouched] = useState(false)
  const valid = name.trim().length > 0

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (!valid) return
    onSubmit(name.trim())
  }

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/60 px-4"
      onClick={onClose}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Edit facility"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[380px] rounded-md border border-hairline bg-surface shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-3">
          <h2 className="text-[12px] font-semibold tracking-[0.08em] text-ink uppercase">Edit facility</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-[13px] text-ink-muted hover:text-ink"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 px-4 py-3.5">
          <Field label="Facility name">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              className={inputClass}
            />
          </Field>

          {touched && !valid && (
            <p className="rounded bg-critical/10 px-2.5 py-2 text-[10px] text-critical ring-1 ring-critical/30 ring-inset">
              Facility name is required.
            </p>
          )}

          <div className="flex items-center justify-between gap-3 pt-1">
            <p className="text-[10px] text-ink-muted">Edits are session-only and reset on reload.</p>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={onClose}
                className="rounded px-3 py-1.5 text-[11px] font-semibold text-ink-muted uppercase tracking-[0.04em] hover:text-ink-2"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded bg-white/10 px-3 py-1.5 text-[11px] font-semibold text-ink uppercase tracking-[0.04em] ring-1 ring-white/15 ring-inset transition-colors hover:bg-white/15"
              >
                Save changes
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
