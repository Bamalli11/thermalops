import { useMemo } from 'react'
import L from 'leaflet'
import { MapContainer, Marker, TileLayer } from 'react-leaflet'
import { worstLocation, type FacilitySummary } from '../hooks/usePortfolioTelemetry'
import { SEVERITY_META, type Severity } from '../lib/riskScoring'
import { StatusLegend } from './StatusBadge'

/**
 * Facility-level marker: same divIcon-with-inline-label approach
 * `FacilityMap`'s `zoneIcon` uses, one severity level up — the glyph here is
 * the *worst* zone across every one of that facility's locations, not one
 * zone's own reading. `null` severity means telemetry for that facility
 * hasn't landed yet, and is rendered as a neutral pending marker rather than
 * guessing "safe".
 */
function facilityIcon(label: string, severity: Severity | null): L.DivIcon {
  const { hex, glyph } = severity ? SEVERITY_META[severity] : { hex: '#5b5b57', glyph: '…' }
  const pulse =
    severity === 'critical'
      ? `<span class="zone-marker-pulse" style="position:absolute;inset:0;border-radius:9999px;background:${hex};"></span>`
      : ''

  return L.divIcon({
    className: 'zone-marker',
    iconSize: [240, 34],
    iconAnchor: [17, 17],
    html: `
      <div style="display:flex;align-items:center;gap:8px;pointer-events:none;">
        <div style="position:relative;width:34px;height:34px;flex:none;">
          ${pulse}
          <span style="
            position:absolute;inset:3px;border-radius:9999px;
            background:${hex};
            border:2px solid #1a1a19;
            box-shadow:0 0 0 1px ${hex}66, 0 2px 6px rgba(0,0,0,.65);
            display:flex;align-items:center;justify-content:center;
            font-size:13px;line-height:1;color:#0d0d0d;font-weight:700;
          ">${glyph}</span>
        </div>
        <div style="
          background:rgba(13,13,13,.82);border:1px solid rgba(255,255,255,.10);
          border-radius:4px;padding:3px 7px;backdrop-filter:blur(2px);
          font:600 11px/1.35 system-ui,-apple-system,'Segoe UI',sans-serif;
          color:#fff;white-space:nowrap;
        ">
          ${label}
        </div>
      </div>`,
  })
}

interface PortfolioMapProps {
  summaries: FacilitySummary[]
  /** Fires on marker click — same effect as the "View facility" row action:
   *  lands on that facility's worst-severity location. */
  onSelectLocation: (facilityId: string, locationId: string) => void
}

/**
 * Wide-area portfolio map — the same `react-leaflet` setup `FacilityMap`
 * uses, extended to cover the whole portfolio's geographic spread. One
 * marker per *facility* (rolled up, not per location — a facility with two
 * locations still shows a single marker, at whichever location is currently
 * worst), framed via bounds-fitting rather than a fixed zoom level: with
 * every facility currently in the U.S. Southwest/Gulf Coast, `fitBounds`
 * naturally lands around zoom 5–6 without hardcoding a number that would
 * need revisiting if a facility moves (or a future one lands somewhere far
 * enough away to widen the spread again).
 */
export function PortfolioMap({ summaries, onSelectLocation }: PortfolioMapProps) {
  const markers = useMemo(
    () =>
      summaries
        .filter((s) => s.locations.length > 0)
        .map((s) => {
          const worst = worstLocation(s)
          const label =
            s.locations.length > 1
              ? `${s.facility.name} · ${s.locations.length} locations`
              : `${s.facility.name} · ${worst.location.locality}`
          return { facility: s.facility, worst, label, severity: s.risk?.severity ?? null }
        }),
    [summaries],
  )

  const bounds = useMemo(
    () => L.latLngBounds(markers.map((m) => [m.worst.location.lat, m.worst.location.lon] as [number, number])),
    [markers],
  )

  return (
    // min-h keeps the map usable when the panels stack on a narrow viewport —
    // in a stacked grid row the flex child would otherwise collapse to nothing.
    <section className="flex min-h-[420px] flex-col overflow-hidden rounded-md border border-hairline bg-surface lg:min-h-0">
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
        <div>
          <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
            Portfolio map
          </h2>
          <p className="text-[11px] text-ink-muted">{markers.length} facilities monitored</p>
        </div>
        <StatusLegend labels={{ good: 'Normal', warning: 'Elevated', critical: 'Critical' }} />
      </div>

      <div className="relative min-h-0 flex-1">
        {markers.length > 0 && (
          <MapContainer
            bounds={bounds}
            boundsOptions={{ padding: [40, 40] }}
            minZoom={2}
            maxZoom={14}
            scrollWheelZoom
            className="absolute inset-0 h-full w-full"
            zoomControl
          >
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              maxZoom={19}
            />

            {markers.map((m) => (
              <Marker
                key={m.facility.facilityId}
                position={[m.worst.location.lat, m.worst.location.lon]}
                icon={facilityIcon(m.label, m.severity)}
                eventHandlers={{
                  click: () => onSelectLocation(m.facility.facilityId, m.worst.location.locationId),
                }}
              />
            ))}
          </MapContainer>
        )}
      </div>
    </section>
  )
}
