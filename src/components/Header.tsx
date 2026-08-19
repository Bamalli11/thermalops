import { useEffect, useState } from 'react'
import { USE_LIVE_API, type Facility, type FacilityLocation, type Zone } from '../services/temperatureApi'
import type { FacilityRisk } from '../lib/riskScoring'
import { worstHeatRiskAcrossZones } from '../lib/heatRiskScore'
import type { ManualZoneInputsApi } from '../hooks/useManualZoneInputs'
import { HeatRiskScoreBadge } from './HeatRiskScoreBadge'
import { StatusBadge } from './StatusBadge'

function useClock(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

export type DashboardView = 'facility' | 'trends' | 'portfolio'

interface HeaderProps {
  facility: Facility
  location: FacilityLocation
  onLocationChange: (locationId: string) => void
  onAddLocation: () => void
  /** Opens the "Edit facility" (name-only) modal for the selected facility. */
  onEditFacility: () => void
  /** Opens the "Edit location" modal, pre-filled with the selected location's
   *  current fields/zone counts. */
  onEditLocation: () => void
  /** Live count, for the portfolio-mode label — not the static seed length,
   *  since facilities can be added at runtime. */
  facilityCount: number
  risk: FacilityRisk | null
  /** Currently-loaded zones for the selected facility/location — used only
   *  to roll the worst per-zone Heat Risk Score up to this header, alongside
   *  (not replacing) `risk`'s own facility-level badge. */
  zones: Zone[]
  manualInputs: ManualZoneInputsApi
  lastUpdated: Date | null
  refreshing: boolean
  error: string | null
  view: DashboardView
  onViewChange: (view: DashboardView) => void
}

export function Header({
  facility,
  location,
  onLocationChange,
  onAddLocation,
  onEditFacility,
  onEditLocation,
  facilityCount,
  risk,
  zones,
  manualInputs,
  lastUpdated,
  refreshing,
  error,
  view,
  onViewChange,
}: HeaderProps) {
  const now = useClock()

  const clock = now.toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const date = now.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })

  return (
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-hairline bg-surface px-5 py-3">
      {/* Identity + view switch */}
      <div className="flex items-center gap-3">
        <div className="leading-tight">
          <h1 className="text-[15px] font-semibold tracking-[0.14em] text-ink uppercase">
            Thermal<span className="text-ink-muted">Ops</span>
          </h1>
          <div className="text-[10px] text-ink-muted">
            Facility-level intelligence for city-scale climate resilience
          </div>
        </div>

        {/* Facility / Trends / Global Portfolio — client-side view toggle, no routing. */}
        <div className="flex items-center gap-0.5 rounded ring-1 ring-hairline ring-inset">
          {(
            [
              ['facility', 'Facility'],
              ['trends', 'Trends'],
              ['portfolio', 'Global Portfolio'],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => onViewChange(v)}
              aria-pressed={view === v}
              className={[
                'rounded px-2.5 py-1 text-[10px] font-semibold tracking-[0.06em] uppercase transition-colors',
                view === v ? 'bg-white/10 text-ink' : 'text-ink-muted hover:text-ink-2',
              ].join(' ')}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="hidden h-8 w-px bg-hairline sm:block" />

        <div className="leading-tight">
          {view !== 'portfolio' ? (
            <>
              <div className="flex items-center gap-2">
                <div className="text-[13px] text-ink">{facility.name}</div>
                <button
                  type="button"
                  onClick={onEditFacility}
                  title="Edit facility name"
                  aria-label="Edit facility name"
                  className="text-[10px] text-ink-muted transition-colors hover:text-ink-2"
                >
                  ✎
                </button>

                {/* Location switcher — only shown once a facility actually
                    has more than one location, so the common (single-site)
                    case never renders empty/disabled chrome. */}
                {facility.locations.length > 1 && (
                  <select
                    value={location.locationId}
                    onChange={(e) => onLocationChange(e.target.value)}
                    aria-label="Location"
                    className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-ink-2 ring-1 ring-hairline ring-inset focus:outline-none"
                  >
                    {facility.locations.map((l) => (
                      <option key={l.locationId} value={l.locationId}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={onAddLocation}
                  title="Add another location to this facility"
                  className="text-[10px] text-ink-muted transition-colors hover:text-ink-2"
                >
                  + location
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="tnum text-[11px] text-ink-muted">
                  {location.locality} · {location.lat.toFixed(5)}, {location.lon.toFixed(5)}
                </div>
                <button
                  type="button"
                  onClick={onEditLocation}
                  title="Edit this location"
                  className="text-[10px] text-ink-muted transition-colors hover:text-ink-2"
                >
                  edit
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="text-[13px] text-ink">Global Portfolio</div>
              {/* No geography claim baked in here — every seed facility is
                  U.S.-based now (see temperatureApi.ts), but a user-added one
                  via "+ Add facility" could be anywhere, so this stays a
                  plain count rather than asserting a specific spread. */}
              <div className="text-[11px] text-ink-muted">{facilityCount} facilities</div>
            </>
          )}
        </div>
      </div>

      {/* Roll-up — the one headline state for the selected facility. Hidden in
          portfolio view, which carries its own worst-of-all-sites badge. */}
      {view !== 'portfolio' && (
        <div className="flex items-center gap-3">
          <div className="text-right leading-tight">
            <div className="text-[10px] tracking-[0.11em] text-ink-muted uppercase">
              Facility thermal risk
            </div>
            <div className="max-w-[34ch] truncate text-[11px] text-ink-2" title={risk?.driver}>
              {risk ? risk.driver : 'Acquiring telemetry…'}
            </div>
          </div>
          {risk ? (
            <StatusBadge severity={risk.severity} label={risk.label} size="lg" />
          ) : (
            <span className="rounded px-3 py-1.5 text-sm font-semibold tracking-[0.1em] text-ink-muted uppercase ring-1 ring-hairline ring-inset">
              —
            </span>
          )}
          {/* Worst per-zone Heat Risk Score, alongside — not instead of —
              the facility badge above. Only rendered once zones have
              actually loaded (an empty roll-up would just show 0 · SAFE,
              which reads as a real all-clear rather than "no data yet"). */}
          {zones.length > 0 &&
            (() => {
              const worst = worstHeatRiskAcrossZones(zones, manualInputs.inputs)
              return worst ? (
                <HeatRiskScoreBadge score={worst.score} tier={worst.tier} size="lg" />
              ) : null
            })()}
        </div>
      )}

      {/* Clock + feed state */}
      <div className="flex items-center gap-3">
        <div className="text-right leading-tight">
          <div className="tnum text-[17px] font-semibold text-ink">{clock}</div>
          <div className="text-[10px] text-ink-muted">{date} · MST</div>
        </div>
        <div className="h-8 w-px bg-hairline" />
        <div className="leading-tight">
          <div className="flex items-center gap-1.5 text-[10px] tracking-[0.09em] uppercase">
            <span
              aria-hidden="true"
              className={[
                'size-1.5 rounded-full',
                error ? 'bg-critical' : refreshing ? 'bg-warning' : 'bg-good',
              ].join(' ')}
            />
            <span className={error ? 'text-critical' : 'text-ink-2'}>
              {error ? 'Feed error' : refreshing ? 'Polling' : 'Live'}
            </span>
          </div>
          <div className="tnum text-[10px] text-ink-muted">
            {USE_LIVE_API ? 'FortyGuard API' : 'Mock feed'}
            {lastUpdated
              ? ` · ${lastUpdated.toLocaleTimeString('en-US', { hour12: false })}`
              : ''}
          </div>
        </div>
      </div>
    </header>
  )
}
