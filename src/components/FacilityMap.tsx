import { useMemo } from 'react'
import L from 'leaflet'
import { MapContainer, Marker, Polygon, Popup, TileLayer } from 'react-leaflet'
import { type FacilityLocation, type Zone } from '../services/temperatureApi'
import {
  SEVERITY_META,
  scoreCoolingRisk,
  scoreOfficeRisk,
  scoreWorkerRisk,
  type Severity,
} from '../lib/riskScoring'
import { StatusLegend } from './StatusBadge'

/**
 * Builds a marker that carries the zone's status as a glyph and a name label,
 * not just a fill colour — the map has to stay readable for a colour-blind
 * operator, and an unlabelled dot forces a click to identify anything.
 */
function zoneIcon(zone: Zone, severity: Severity, temp: number): L.DivIcon {
  const { hex, glyph } = SEVERITY_META[severity]
  const pulse =
    severity === 'critical'
      ? `<span class="zone-marker-pulse" style="position:absolute;inset:0;border-radius:9999px;background:${hex};"></span>`
      : ''

  return L.divIcon({
    className: 'zone-marker',
    iconSize: [168, 30],
    iconAnchor: [15, 15],
    html: `
      <div style="display:flex;align-items:center;gap:8px;pointer-events:none;">
        <div style="position:relative;width:30px;height:30px;flex:none;">
          ${pulse}
          <span style="
            position:absolute;inset:3px;border-radius:9999px;
            background:${hex};
            border:2px solid #1a1a19;
            box-shadow:0 0 0 1px ${hex}66, 0 2px 6px rgba(0,0,0,.65);
            display:flex;align-items:center;justify-content:center;
            font-size:11px;line-height:1;color:#0d0d0d;font-weight:700;
          ">${glyph}</span>
        </div>
        <div style="
          background:rgba(13,13,13,.82);border:1px solid rgba(255,255,255,.10);
          border-radius:4px;padding:2px 6px;backdrop-filter:blur(2px);
          font:600 10px/1.35 system-ui,-apple-system,'Segoe UI',sans-serif;
          color:#fff;white-space:nowrap;
        ">
          ${zone.name}
          <span style="color:#898781;font-weight:500;font-variant-numeric:tabular-nums;">
            ${temp.toFixed(1)}°C
          </span>
        </div>
      </div>`,
  })
}

interface FacilityMapProps {
  location: FacilityLocation
  zones: Zone[]
}

export function FacilityMap({ location, zones }: FacilityMapProps) {
  const markers = useMemo(
    () =>
      zones.map((zone) => {
        const cooling = zone.kind === 'equipment' ? scoreCoolingRisk(zone) : null
        const worker = zone.kind === 'outdoor' ? scoreWorkerRisk(zone) : null
        const office = zone.kind === 'office' ? scoreOfficeRisk(zone) : null
        const severity: Severity = (cooling ?? worker ?? office)!.severity
        return { zone, cooling, worker, office, severity }
      }),
    [zones],
  )

  // Leaflet wants [lat, lon]; the AOI is stored [lon, lat] for API parity.
  // Recomputed per location (not module-level) since which AOI applies now
  // depends on which location is selected.
  const aoiLatLngs = useMemo(
    () => location.aoi.map(([lon, lat]) => [lat, lon] as [number, number]),
    [location],
  )
  // Frame the map on the submitted AOI rather than a hardcoded zoom, so the
  // visible extent always matches the area actually being queried.
  const aoiBounds = useMemo(() => L.latLngBounds(aoiLatLngs), [aoiLatLngs])

  return (
    // min-h keeps the map usable when the panels stack on a narrow viewport —
    // in a stacked grid row the flex child would otherwise collapse to nothing.
    <section className="flex min-h-[420px] flex-col overflow-hidden rounded-md border border-hairline bg-surface lg:min-h-0">
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
        <div>
          <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
            Zone map
          </h2>
          <p className="text-[11px] text-ink-muted">
            {zones.length} monitored zones · 1 km AOI
          </p>
        </div>
        <StatusLegend
          labels={{ good: 'Safe', warning: 'Elevated', critical: 'Critical' }}
        />
      </div>

      <div className="relative min-h-0 flex-1">
        <MapContainer
          // Keyed on location id so switching facilities/locations remounts
          // the map — react-leaflet only applies `bounds` on mount, and a
          // plain prop change wouldn't re-frame it on the new site.
          key={location.locationId}
          center={[location.lat, location.lon]}
          bounds={aoiBounds}
          boundsOptions={{ padding: [28, 28] }}
          scrollWheelZoom
          className="absolute inset-0 h-full w-full"
          zoomControl
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            maxZoom={19}
          />

          {/* Area of interest submitted to the heatmap API */}
          <Polygon
            positions={aoiLatLngs}
            pathOptions={{
              color: '#c3c2b7',
              weight: 1,
              opacity: 0.45,
              fillColor: '#c3c2b7',
              fillOpacity: 0.04,
              dashArray: '4 4',
            }}
          />

          {markers.map(({ zone, cooling, worker, office, severity }) => (
            <Marker
              key={zone.zone_id}
              position={[zone.lat, zone.lon]}
              icon={zoneIcon(zone, severity, zone.ambient_temp_c)}
            >
              <Popup>
                <div className="min-w-[188px]">
                  <div className="mb-1 text-[12px] font-semibold text-white">{zone.name}</div>
                  <div className="mb-2 text-[10px] tracking-[0.08em] text-[#898781] uppercase">
                    {zone.kind === 'equipment'
                      ? 'Equipment zone'
                      : zone.kind === 'office'
                        ? 'Office zone'
                        : 'Outdoor work zone'}
                  </div>
                  <dl className="tnum space-y-1 text-[11px]">
                    <div className="flex justify-between gap-4">
                      <dt className="text-[#898781]">Ambient</dt>
                      <dd className="text-white">{zone.ambient_temp_c.toFixed(1)} °C</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-[#898781]">Humidity</dt>
                      <dd className="text-white">{zone.humidity_pct}%</dd>
                    </div>
                    {(worker || office) && (
                      <div className="flex justify-between gap-4">
                        <dt className="text-[#898781]">Heat index</dt>
                        <dd className="text-white">{(worker ?? office)!.heatIndexC.toFixed(1)} °C</dd>
                      </div>
                    )}
                    {cooling && (
                      <div className="flex justify-between gap-4">
                        <dt className="text-[#898781]">Cooling load</dt>
                        <dd className="text-white">+{cooling.loadIncreasePct}%</dd>
                      </div>
                    )}
                    <div className="flex justify-between gap-4 border-t border-white/10 pt-1">
                      <dt className="text-[#898781]">Status</dt>
                      <dd style={{ color: SEVERITY_META[severity].hex }} className="font-semibold">
                        {SEVERITY_META[severity].glyph} {(cooling ?? worker ?? office)!.label}
                      </dd>
                    </div>
                  </dl>
                </div>
              </Popup>
            </Marker>
          ))}
        </MapContainer>
      </div>
    </section>
  )
}
