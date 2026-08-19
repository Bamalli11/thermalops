import { useState, type FormEvent, type ReactNode } from 'react'
import {
  DEFAULT_ZONE_COUNTS,
  MAX_ZONE_COUNT_PER_KIND,
  MIN_TOTAL_ZONES,
  type ClimateProfileKind,
  type NewFacilityInput,
  type NewLocationInput,
  type ZoneCounts,
} from '../services/temperatureApi'

/** 'add-facility' collects a facility name plus one-or-more locations (Part
 *  2); 'add-location' collects a single location, added to `targetFacilityName`
 *  (the standalone flow, unchanged); 'edit-location' reuses the exact same
 *  single-location field set to edit `initialLocation` in place (Part 3). */
export type FacilityFormMode = 'add-facility' | 'add-location' | 'edit-location'

interface FacilityFormModalProps {
  mode: FacilityFormMode
  /** Used for the "Add location — {name}" / "Edit location — {name}" heading. */
  targetFacilityName?: string
  /** 'edit-location' only — pre-fills the (single) location block. */
  initialLocation?: NewLocationInput
  onSubmit: (input: NewFacilityInput | NewLocationInput) => void
  onClose: () => void
}

interface LocationFormState {
  /** Stable React key for a location block — not a real location id, just
   *  identity for the add/remove list below. */
  key: string
  locationName: string
  locality: string
  lat: string
  lon: string
  climateProfile: ClimateProfileKind
  zoneCounts: ZoneCounts
}

// A plain incrementing module counter would be called from inside a
// `useState` lazy initializer / state updater (see below) — both of which
// React's StrictMode intentionally double-invokes in development to surface
// impure code, so a shared mutable counter is the wrong tool here even
// though the array it seeds always ends up the right length either way.
// `crypto.randomUUID()` has no shared state to double-invoke against.
function nextKey(): string {
  return crypto.randomUUID()
}

function emptyLocationForm(): LocationFormState {
  return {
    key: nextKey(),
    locationName: '',
    locality: '',
    lat: '',
    lon: '',
    climateProfile: 'dry',
    zoneCounts: { ...DEFAULT_ZONE_COUNTS },
  }
}

function locationFormFromInput(input: NewLocationInput): LocationFormState {
  return {
    key: nextKey(),
    locationName: input.name,
    locality: input.locality,
    lat: String(input.lat),
    lon: String(input.lon),
    climateProfile: input.climateProfile,
    zoneCounts: { ...input.zoneCounts },
  }
}

function validateLocation(loc: LocationFormState): string[] {
  const errors: string[] = []
  if (!loc.locationName.trim()) errors.push('Location name is required.')
  if (!loc.locality.trim()) errors.push('Locality is required.')
  const latNum = Number(loc.lat)
  const lonNum = Number(loc.lon)
  if (loc.lat.trim() === '' || Number.isNaN(latNum) || latNum < -90 || latNum > 90) {
    errors.push('Latitude must be a number between -90 and 90.')
  }
  if (loc.lon.trim() === '' || Number.isNaN(lonNum) || lonNum < -180 || lonNum > 180) {
    errors.push('Longitude must be a number between -180 and 180.')
  }
  const total = loc.zoneCounts.equipment + loc.zoneCounts.outdoor + loc.zoneCounts.office
  if (total < MIN_TOTAL_ZONES) errors.push('At least one zone is required.')
  return errors
}

function toLocationInput(loc: LocationFormState): NewLocationInput {
  return {
    name: loc.locationName.trim(),
    locality: loc.locality.trim(),
    lat: Number(loc.lat),
    lon: Number(loc.lon),
    climateProfile: loc.climateProfile,
    zoneCounts: loc.zoneCounts,
  }
}

/**
 * Shared "Add Facility" / "Add location" / "Edit location" form, rendered as
 * a modal panel.
 *
 * Zone counts are editable per kind (Part 1 — previously a static "Standard"
 * label), and "Add Facility" can collect more than one location in a single
 * submission via repeatable location blocks (Part 2) — "Add location" and
 * "Edit location" always work with exactly one block, so they render the
 * same field set without the add/remove chrome around it. Nothing here
 * persists past a page reload — additions and edits alike live only in
 * `App.tsx`'s React state.
 */
export function FacilityFormModal({ mode, targetFacilityName, initialLocation, onSubmit, onClose }: FacilityFormModalProps) {
  const [facilityName, setFacilityName] = useState('')
  const [locations, setLocations] = useState<LocationFormState[]>(() => [
    initialLocation ? locationFormFromInput(initialLocation) : emptyLocationForm(),
  ])
  const [touched, setTouched] = useState(false)

  const isMultiLocation = mode === 'add-facility'

  function patchLocation(key: string, patch: Partial<LocationFormState>) {
    setLocations((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  }
  function addLocationBlock() {
    setLocations((prev) => [...prev, emptyLocationForm()])
  }
  function removeLocationBlock(key: string) {
    setLocations((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev))
  }

  const locationErrors = locations.map(validateLocation)
  const facilityNameError = mode === 'add-facility' && !facilityName.trim() ? 'Facility name is required.' : null
  // Location errors are prefixed by position only once there's more than one
  // block to disambiguate — a single-location form's errors don't need
  // "Location 1: " noise.
  const errors = [
    ...(facilityNameError ? [facilityNameError] : []),
    ...locationErrors.flatMap((errs, i) => errs.map((e) => (isMultiLocation ? `Location ${i + 1}: ${e}` : e))),
  ]
  const valid = errors.length === 0

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (!valid) return

    if (mode === 'add-facility') {
      const input: NewFacilityInput = { facilityName: facilityName.trim(), locations: locations.map(toLocationInput) }
      onSubmit(input)
    } else {
      onSubmit(toLocationInput(locations[0]))
    }
  }

  const heading =
    mode === 'add-facility'
      ? 'Add facility'
      : mode === 'add-location'
        ? `Add location — ${targetFacilityName}`
        : `Edit location — ${targetFacilityName}`
  const submitLabel = mode === 'add-facility' ? 'Add facility' : mode === 'add-location' ? 'Add location' : 'Save changes'
  const footerNote =
    mode === 'edit-location'
      ? 'Edits are session-only and reset on reload, same as everything else added through these forms.'
      : 'Added facilities reset on reload.'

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
        aria-label={heading}
        onClick={(e) => e.stopPropagation()}
        // max-h + flex column so a long "Add facility" submission (several
        // location blocks) scrolls inside the dialog rather than overflowing
        // the viewport — the header stays put, the form area scrolls.
        className="flex max-h-[85vh] w-full max-w-[440px] flex-col rounded-md border border-hairline bg-surface shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-4 py-3">
          <h2 className="text-[12px] font-semibold tracking-[0.08em] text-ink uppercase">{heading}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-[13px] text-ink-muted hover:text-ink"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
          {mode === 'add-facility' && (
            <Field label="Facility name">
              <input
                type="text"
                value={facilityName}
                onChange={(e) => setFacilityName(e.target.value)}
                placeholder="e.g. Meridian Industries"
                className={inputClass}
              />
            </Field>
          )}

          <p className="text-[10px] leading-relaxed text-ink-muted">
            Latitude/longitude can be found by searching the site name on a map and reading the
            coordinates out of the URL.
          </p>

          {locations.map((loc, i) => (
            <LocationFieldsBlock
              key={loc.key}
              label={isMultiLocation ? `Location ${i + 1}` : undefined}
              value={loc}
              onChange={(patch) => patchLocation(loc.key, patch)}
              // The first location block can never be removed — a facility
              // needs at least one location, so index 0 is the permanent
              // floor the same way `MIN_TOTAL_ZONES` is for zone counts.
              onRemove={isMultiLocation && i > 0 ? () => removeLocationBlock(loc.key) : undefined}
            />
          ))}

          {isMultiLocation && (
            <button
              type="button"
              onClick={addLocationBlock}
              className="w-full rounded border border-dashed border-hairline px-3 py-1.5 text-[11px] font-semibold tracking-[0.04em] text-ink-muted uppercase transition-colors hover:border-white/25 hover:text-ink-2"
            >
              + Add another location
            </button>
          )}

          {touched && !valid && (
            <ul className="space-y-0.5 rounded bg-critical/10 px-2.5 py-2 text-[10px] text-critical ring-1 ring-critical/30 ring-inset">
              {errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          )}

          <div className="flex items-center justify-between gap-3 pt-1">
            <p className="text-[10px] text-ink-muted">{footerNote}</p>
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
                {submitLabel}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}

/** One location's full field set (name/locality/lat/lon/climate/zone
 *  counts) — rendered once for 'add-location'/'edit-location', and once per
 *  block for 'add-facility's repeatable location list. `label`/`onRemove`
 *  are only passed in the latter case. */
function LocationFieldsBlock({
  label,
  value,
  onChange,
  onRemove,
}: {
  label?: string
  value: LocationFormState
  onChange: (patch: Partial<LocationFormState>) => void
  onRemove?: () => void
}) {
  return (
    <div className={label ? 'space-y-3 rounded border border-hairline bg-surface-2/40 p-3' : 'space-y-3'}>
      {label && (
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold tracking-[0.08em] text-ink-2 uppercase">{label}</span>
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="text-[10px] text-ink-muted transition-colors hover:text-critical"
            >
              × Remove
            </button>
          )}
        </div>
      )}

      <Field label="Location name">
        <input
          type="text"
          value={value.locationName}
          onChange={(e) => onChange({ locationName: e.target.value })}
          placeholder="e.g. Houston Terminal"
          className={inputClass}
        />
      </Field>

      <Field label="Locality">
        <input
          type="text"
          value={value.locality}
          onChange={(e) => onChange({ locality: e.target.value })}
          placeholder="e.g. Houston, Texas"
          className={inputClass}
        />
      </Field>

      <div className="grid grid-cols-2 gap-2">
        <Field label="Latitude">
          <input
            type="number"
            step="any"
            value={value.lat}
            onChange={(e) => onChange({ lat: e.target.value })}
            placeholder="29.7604"
            className={`${inputClass} tnum`}
          />
        </Field>
        <Field label="Longitude">
          <input
            type="number"
            step="any"
            value={value.lon}
            onChange={(e) => onChange({ lon: e.target.value })}
            placeholder="-95.3698"
            className={`${inputClass} tnum`}
          />
        </Field>
      </div>

      <Field label="Climate profile">
        <div className="flex gap-1.5">
          {(
            [
              ['dry', 'Dry heat'],
              ['humid', 'Humid heat'],
            ] as const
          ).map(([kind, climateLabel]) => (
            <button
              key={kind}
              type="button"
              onClick={() => onChange({ climateProfile: kind })}
              aria-pressed={value.climateProfile === kind}
              className={[
                'flex-1 rounded px-2.5 py-1.5 text-[11px] font-medium ring-1 ring-inset transition-colors',
                value.climateProfile === kind
                  ? 'bg-white/10 text-ink ring-white/20'
                  : 'text-ink-muted ring-hairline hover:text-ink-2',
              ].join(' ')}
            >
              {climateLabel}
            </button>
          ))}
        </div>
      </Field>

      <ZoneCountFields counts={value.zoneCounts} onChange={(zoneCounts) => onChange({ zoneCounts })} />
    </div>
  )
}

const ZONE_KIND_META: [keyof ZoneCounts, string][] = [
  ['equipment', 'Equipment'],
  ['outdoor', 'Outdoor'],
  ['office', 'Office'],
]

function clampCount(n: number): number {
  return Math.max(0, Math.min(MAX_ZONE_COUNT_PER_KIND, Math.round(Number.isFinite(n) ? n : 0)))
}

/** Editable zone-count steppers per kind (Part 1) — replaces the old static
 *  "Standard (1 equipment + 3 outdoor zones)" label. Reused verbatim for the
 *  Edit Location form, pre-filled with the location's current counts. */
function ZoneCountFields({ counts, onChange }: { counts: ZoneCounts; onChange: (counts: ZoneCounts) => void }) {
  const total = counts.equipment + counts.outdoor + counts.office

  return (
    <Field label={`Zone template · ${total} zone${total === 1 ? '' : 's'} total`}>
      <div className="grid grid-cols-3 gap-1.5">
        {ZONE_KIND_META.map(([kind, kindLabel]) => (
          <div key={kind} className="rounded bg-surface-2 px-2 py-1.5 ring-1 ring-hairline ring-inset">
            <div className="text-[9px] font-medium tracking-[0.05em] text-ink-muted uppercase">{kindLabel}</div>
            <div className="mt-0.5 flex items-center justify-between gap-1">
              <button
                type="button"
                aria-label={`Decrease ${kindLabel} zones`}
                onClick={() => onChange({ ...counts, [kind]: clampCount(counts[kind] - 1) })}
                className="flex size-5 items-center justify-center rounded text-[12px] text-ink-muted hover:bg-white/10 hover:text-ink"
              >
                −
              </button>
              <input
                type="number"
                min={0}
                max={MAX_ZONE_COUNT_PER_KIND}
                value={counts[kind]}
                onChange={(e) => onChange({ ...counts, [kind]: clampCount(Number(e.target.value)) })}
                aria-label={`${kindLabel} zone count`}
                className="tnum w-7 bg-transparent text-center text-[12px] text-ink focus:outline-none"
              />
              <button
                type="button"
                aria-label={`Increase ${kindLabel} zones`}
                onClick={() => onChange({ ...counts, [kind]: clampCount(counts[kind] + 1) })}
                className="flex size-5 items-center justify-center rounded text-[12px] text-ink-muted hover:bg-white/10 hover:text-ink"
              >
                +
              </button>
            </div>
            {counts[kind] === MAX_ZONE_COUNT_PER_KIND && (
              <div className="mt-0.5 text-center text-[8px] text-ink-muted">Max {MAX_ZONE_COUNT_PER_KIND}</div>
            )}
          </div>
        ))}
      </div>
    </Field>
  )
}

export const inputClass =
  'w-full rounded bg-surface-2 px-2.5 py-1.5 text-[12px] text-ink ring-1 ring-hairline ring-inset placeholder:text-ink-muted focus:outline-none focus:ring-white/25'

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[10px] font-medium tracking-[0.06em] text-ink-muted uppercase">{label}</span>
      {children}
    </label>
  )
}
