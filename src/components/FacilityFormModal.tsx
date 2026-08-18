import { useState, type FormEvent, type ReactNode } from 'react'
import type { ClimateProfileKind, NewFacilityInput, NewLocationInput } from '../services/temperatureApi'

interface FacilityFormModalProps {
  /** 'facility' collects a facility name plus its first location; 'location'
   *  collects only a location, added under `targetFacilityName`. */
  mode: 'facility' | 'location'
  /** Only used in 'location' mode, for the "Add location to {name}" heading. */
  targetFacilityName?: string
  onSubmit: (input: NewFacilityInput | NewLocationInput) => void
  onClose: () => void
}

interface FormState {
  facilityName: string
  locationName: string
  locality: string
  lat: string
  lon: string
  climateProfile: ClimateProfileKind
}

const EMPTY_FORM: FormState = {
  facilityName: '',
  locationName: '',
  locality: '',
  lat: '',
  lon: '',
  climateProfile: 'dry',
}

/**
 * Shared "Add Facility" / "Add location" form, rendered as a modal panel.
 *
 * v1 is deliberately minimal: no per-zone customization (see
 * `standardZoneTemplate` in `temperatureApi.ts` — every new location gets the
 * same "1 equipment + 3 outdoor zones" shape, seeded from whichever climate
 * is picked here), and nothing here persists past a page reload — additions
 * live only in `App.tsx`'s React state.
 */
export function FacilityFormModal({ mode, targetFacilityName, onSubmit, onClose }: FacilityFormModalProps) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [touched, setTouched] = useState(false)

  const latNum = Number(form.lat)
  const lonNum = Number(form.lon)
  const errors: string[] = []
  if (mode === 'facility' && !form.facilityName.trim()) errors.push('Facility name is required.')
  if (!form.locationName.trim()) errors.push('Location name is required.')
  if (!form.locality.trim()) errors.push('Locality is required.')
  if (form.lat.trim() === '' || Number.isNaN(latNum) || latNum < -90 || latNum > 90) {
    errors.push('Latitude must be a number between -90 and 90.')
  }
  if (form.lon.trim() === '' || Number.isNaN(lonNum) || lonNum < -180 || lonNum > 180) {
    errors.push('Longitude must be a number between -180 and 180.')
  }
  const valid = errors.length === 0

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (!valid) return

    const locationInput: NewLocationInput = {
      name: form.locationName.trim(),
      locality: form.locality.trim(),
      lat: latNum,
      lon: lonNum,
      climateProfile: form.climateProfile,
    }
    onSubmit(mode === 'facility' ? { ...locationInput, facilityName: form.facilityName.trim() } : locationInput)
  }

  return (
    // Backdrop — click to dismiss, same as Escape.
    <div
      // z-[1200]: Leaflet's own panes/controls climb as high as z-index 1000
      // (see .leaflet-top/.leaflet-control in leaflet's stylesheet) — a modal
      // meant to sit above everything has to clear that, not just Tailwind's
      // highest default scale step (z-50).
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/60 px-4"
      onClick={onClose}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'facility' ? 'Add facility' : 'Add location'}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[420px] rounded-md border border-hairline bg-surface shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-3">
          <h2 className="text-[12px] font-semibold tracking-[0.08em] text-ink uppercase">
            {mode === 'facility' ? 'Add facility' : `Add location — ${targetFacilityName}`}
          </h2>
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
          {mode === 'facility' && (
            <Field label="Facility name">
              <input
                type="text"
                value={form.facilityName}
                onChange={(e) => setForm((f) => ({ ...f, facilityName: e.target.value }))}
                placeholder="e.g. Meridian Industries"
                className={inputClass}
              />
            </Field>
          )}

          <Field label={mode === 'facility' ? 'First location name' : 'Location name'}>
            <input
              type="text"
              value={form.locationName}
              onChange={(e) => setForm((f) => ({ ...f, locationName: e.target.value }))}
              placeholder="e.g. Houston Terminal"
              className={inputClass}
            />
          </Field>

          <Field label="Locality">
            <input
              type="text"
              value={form.locality}
              onChange={(e) => setForm((f) => ({ ...f, locality: e.target.value }))}
              placeholder="e.g. Houston, Texas"
              className={inputClass}
            />
          </Field>

          <div className="grid grid-cols-2 gap-2">
            <Field label="Latitude">
              <input
                type="number"
                step="any"
                value={form.lat}
                onChange={(e) => setForm((f) => ({ ...f, lat: e.target.value }))}
                placeholder="29.7604"
                className={`${inputClass} tnum`}
              />
            </Field>
            <Field label="Longitude">
              <input
                type="number"
                step="any"
                value={form.lon}
                onChange={(e) => setForm((f) => ({ ...f, lon: e.target.value }))}
                placeholder="-95.3698"
                className={`${inputClass} tnum`}
              />
            </Field>
          </div>
          <p className="text-[10px] leading-relaxed text-ink-muted">
            Latitude/longitude can be found by searching the site name on a map and reading the
            coordinates out of the URL.
          </p>

          <Field label="Climate profile">
            <div className="flex gap-1.5">
              {(
                [
                  ['dry', 'Dry heat'],
                  ['humid', 'Humid heat'],
                ] as const
              ).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, climateProfile: kind }))}
                  aria-pressed={form.climateProfile === kind}
                  className={[
                    'flex-1 rounded px-2.5 py-1.5 text-[11px] font-medium ring-1 ring-inset transition-colors',
                    form.climateProfile === kind
                      ? 'bg-white/10 text-ink ring-white/20'
                      : 'text-ink-muted ring-hairline hover:text-ink-2',
                  ].join(' ')}
                >
                  {label}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Zone template">
            <p className="rounded bg-surface-2 px-2.5 py-1.5 text-[11px] text-ink-2 ring-1 ring-hairline ring-inset">
              Standard (1 equipment + 3 outdoor zones)
            </p>
          </Field>

          {touched && !valid && (
            <ul className="space-y-0.5 rounded bg-critical/10 px-2.5 py-2 text-[10px] text-critical ring-1 ring-critical/30 ring-inset">
              {errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          )}

          <div className="flex items-center justify-between gap-3 pt-1">
            <p className="text-[10px] text-ink-muted">Added facilities reset on reload.</p>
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
                {mode === 'facility' ? 'Add facility' : 'Add location'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}

const inputClass =
  'w-full rounded bg-surface-2 px-2.5 py-1.5 text-[12px] text-ink ring-1 ring-hairline ring-inset placeholder:text-ink-muted focus:outline-none focus:ring-white/25'

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[10px] font-medium tracking-[0.06em] text-ink-muted uppercase">{label}</span>
      {children}
    </label>
  )
}
