/**
 * FortyGuard Temperature API client.
 *
 * MOCK IMPLEMENTATION — shaped to match the real service's async job pattern so
 * that the swap at hackathon API-access time (Aug 18) is a configuration change,
 * not a refactor.
 *
 * ── How to go live ──────────────────────────────────────────────────────────
 *  1. Set `VITE_FG_BASE_URL` and `VITE_FG_API_KEY` in `.env.local`.
 *  2. That's it. When both are present `USE_LIVE_API` flips true and the
 *     exported functions issue real fetches instead of resolving from the mock
 *     generator. The live request/response code is already written below.
 *
 * The exported surface — `submitHeatmapRequest`, `pollHeatmapResult`,
 * `fetchZoneSnapshot`, and the `Zone` / `HeatmapResult` shapes — is the
 * contract the rest of the app codes against, and does not change between
 * mock and live.
 *
 * ── WHY the live path is two chained async jobs, not one ───────────────────
 * `POST /heatmap` takes ONE polygon AOI (a whole facility) and returns a GRID
 * of tiles covering that area — not per-zone readings. Getting one zone's
 * temperature means submitting one heatmap job for the facility, then finding
 * which returned tile contains that zone's coordinates (`matchZoneToTile`).
 * This is one heatmap call per facility per poll, covering every zone in it
 * at once — more credit-efficient than a naive per-zone-job design, not less.
 * Heat index needs a second, per-outdoor-zone call to `POST /env_params`
 * (`fetchEnvParams`), since that's where FortyGuard computes its own heat
 * index and humidity for a point — the heatmap tiles don't carry either.
 * See `fetchZoneSnapshot`'s live-only enrichment step for how the two chain.
 *
 * Multi-facility, multi-location support (see `FACILITIES` below) adds a
 * `(facilityId, locationId)` pair to the submit/poll/fetch calls purely to
 * pick which site's zones the mock generator drifts (or, live, which
 * location's zone table a tile grid gets matched against) — neither is part
 * of the FortyGuard request body itself.
 */

// ─── Configuration ──────────────────────────────────────────────────────────

const rawBaseUrl = import.meta.env.VITE_FG_BASE_URL ?? 'https://api.fortyguard.com/v1'
/**
 * Always ends in `/v1` (or another version segment, if one's ever added
 * later) regardless of whether the configured value already includes one.
 *
 * `.env.example` documents `VITE_FG_BASE_URL` as already including `/v1`,
 * but the real vendor's own docs/dashboard list the bare host
 * ("https://api.fortyguard.com") as "the base URL" — an easy, natural value
 * to paste into `.env.local` verbatim. Confirmed live (2026-08-18): the bare
 * host 404s on every route, `/v1`-suffixed is the real one. Normalizing
 * here means either convention works, instead of a silently-wrong base URL
 * being one easy-to-make copy-paste choice away.
 */
const BASE_URL = /\/v\d+$/.test(rawBaseUrl) ? rawBaseUrl : `${rawBaseUrl.replace(/\/$/, '')}/v1`
const API_KEY = import.meta.env.VITE_FG_API_KEY ?? ''

/** Live calls are used only when a base URL *and* a key are both configured. */
export const USE_LIVE_API = Boolean(import.meta.env.VITE_FG_BASE_URL && API_KEY)

/** Header block the real API expects. Unused by the mock path. */
function authHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'api-key': API_KEY,
  }
}

// ─── Domain types ───────────────────────────────────────────────────────────

/** GeoJSON-style ring: [lon, lat] pairs, first point repeated to close. */
export type PolygonAoi = [number, number][]

export type Granularity = 'hourly' | 'daily'

/** Which risk model a zone feeds. Equipment zones drive cooling-load risk;
 *  outdoor zones drive worker heat-stress risk. */
/**
 * `'office'` added alongside the original two — an indoor, people-occupied,
 * climate-controlled(-but-potentially-degraded) space, distinct from both
 * `'equipment'` (unoccupied, cooling-load framing) and `'outdoor'`
 * (occupied, medical-heat-stress framing). See `riskScoring.ts`'s
 * `scoreOfficeRisk` for why office zones get their own thresholds rather
 * than reusing outdoor's OSHA-derived ones. This is the one narrowly-scoped
 * exception to this module otherwise being off-limits this pass: adding a
 * zone kind and one seed zone has to happen where `ZoneKind` and the
 * facility registry already live — no live-API request/response logic
 * here changes. */
export type ZoneKind = 'equipment' | 'outdoor' | 'office'

export interface Zone {
  zone_id: string
  name: string
  lat: number
  lon: number
  ambient_temp_c: number
  humidity_pct: number
  /** ISO-8601 timestamp of the observation. */
  timestamp: string
  /** Local classification — the live API returns tiles, not roles, so this is
   *  joined in from the owning location's zone table below rather than read
   *  off the response. */
  kind: ZoneKind
  /** FortyGuard's own computed heat index for this zone, °C — set only in
   *  live mode, only for outdoor zones, only once `fetchEnvParams` has
   *  resolved (see `fetchZoneSnapshot`'s live-only enrichment step). Absent
   *  in mock mode and for equipment zones, always. When present,
   *  `scoreWorkerRisk` in `lib/riskScoring.ts` prefers this over its own
   *  local Rothfusz-regression calculation — see that function's comment. */
  liveHeatIndexC?: number
}

export interface HeatmapResult {
  activity_id: string
  status: 'processing' | 'completed' | 'failed'
  granularity: Granularity
  requested_at: string
  zones: Zone[]
}

export interface SubmitResponse {
  activity_id: string
}

/** One point of ambient-temperature history for a single zone. */
export interface TempSample {
  /** Epoch milliseconds — Recharts sorts and scales on this. */
  t: number
  /** "14:00" — pre-formatted for the axis so the chart stays presentational. */
  label: string
  ambient_temp_c: number
}

// ─── Facility / location definitions ────────────────────────────────────────

/**
 * Local weather character that shapes the mock generator for one location.
 *
 * Everything here is a mock-only concern — under the live API, ambient temp
 * and humidity arrive on the wire per tile, so a real deployment has no
 * equivalent of this table.
 */
export interface ClimateProfile {
  /** Diurnal swing amplitude, °C. A desert like Phoenix swings hard across the
   *  day; near the equator the sun angle barely changes and the swing is much
   *  flatter. */
  diurnalAmplitudeC: number
  /** Hour of day (0–24, local) at which the diurnal curve bottoms out. */
  diurnalTroughHour: number
  /** Relative-humidity floor/ceiling the mock generator clamps to, % RH. */
  humidityFloor: number
  humidityCeil: number
  /** How strongly humidity moves inversely with a temperature swing, % RH per
   *  °C. Dry desert air swings hard (~1.6); humid equatorial air is already
   *  saturated enough that it barely moves (~0.5) — the RH stays high all day,
   *  which is exactly what makes the NWS heat index run hot there even on a
   *  comparatively mild ambient reading. */
  humidityTempCoeff: number
}

/** Hot, dry Phoenix-metro desert — wide day/night swing, low RH that falls
 *  further as temperature climbs. */
const DESERT_AZ_CLIMATE: ClimateProfile = {
  diurnalAmplitudeC: 3.4,
  diurnalTroughHour: 5,
  humidityFloor: 8,
  humidityCeil: 55,
  humidityTempCoeff: 1.6,
}

/** Hot AND humid Gulf Coast climate. Flatter diurnal curve than the dry AZ
 *  profile (humid coastal air swings much less across a day than dry desert
 *  air does), and a much weaker inverse humidity/temperature relationship,
 *  so RH stays high through the afternoon instead of drying out the way
 *  Chandler's does. */
const HUMID_EQUATORIAL_CLIMATE: ClimateProfile = {
  diurnalAmplitudeC: 1.4,
  diurnalTroughHour: 4,
  humidityFloor: 40,
  humidityCeil: 72,
  humidityTempCoeff: 0.5,
}

/** The two flavors a location can pick, both in the seed data and from the
 *  "Add Facility"/"Add location" forms' climate toggle. */
export type ClimateProfileKind = 'dry' | 'humid'

/**
 * Exactly two canonical profiles — reused everywhere a location needs a
 * climate rather than inventing a third profile system. Ocotillo and Bayou
 * Ship Channel Terminal are these two profiles' original homes; Sonoran
 * Ridge (fictional, always meant to read as "another dry AZ site") now
 * shares Ocotillo's exact numbers under this scheme, which is the one
 * intentional numeric change from the previous per-facility-profile version
 * — harmless, since Sonoran's specific amplitude was never load-bearing for
 * any demo narrative point (unlike the Ocotillo/Bayou Ship Channel Terminal
 * contrast, which is unchanged).
 */
const CLIMATE_PROFILES: Record<ClimateProfileKind, ClimateProfile> = {
  dry: DESERT_AZ_CLIMATE,
  humid: HUMID_EQUATORIAL_CLIMATE,
}

export function resolveClimateProfile(kind: ClimateProfileKind): ClimateProfile {
  return CLIMATE_PROFILES[kind]
}

/**
 * Static per-zone metadata. Positions sit inside the owning location's AOI box.
 *
 * `baseTempC` / `baseHumidity` seed the mock generator only — under the live
 * API these values arrive from the tile response and this table degrades to
 * a pure id → {name, kind} lookup.
 */
export interface ZoneSeed {
  zone_id: string
  name: string
  kind: ZoneKind
  lat: number
  lon: number
  baseTempC: number
  baseHumidity: number
}

/** One physical site — what used to be the whole of a "facility" before a
 *  facility could span more than one place. */
export interface FacilityLocation {
  locationId: string
  name: string
  locality: string
  lat: number
  lon: number
  /** ~1km box around the site, closed ring, [lon, lat] order. */
  aoi: PolygonAoi
  climateProfile: ClimateProfileKind
  zones: ZoneSeed[]
}

/** A company/site-group — one or more physical `FacilityLocation`s. All
 *  three seed facilities currently have exactly one; a facility can grow a
 *  second (or more) via the "Add location" flow. */
export interface Facility {
  facilityId: string
  name: string
  locations: FacilityLocation[]
}

/**
 * The three sites in the demo portfolio. Index 0 is the original single-site
 * dashboard's facility, unchanged, so nothing about that view's behaviour
 * moves when a caller doesn't yet know about the other two. This is the seed
 * value only — the live, possibly-user-extended list lives in `App.tsx`'s
 * React state (see `syncFacilityRegistry` below for how the rest of this
 * module sees it).
 */
export const FACILITIES: Facility[] = [
  {
    // ── Facility 0: Intel Ocotillo Campus area, Chandler AZ ────────────────
    facilityId: 'ocotillo',
    name: 'Ocotillo Fab & Yard Complex',
    locations: [
      {
        locationId: 'main',
        name: 'Ocotillo Fab & Yard Complex',
        locality: 'Chandler, Arizona',
        lat: 33.24591,
        lon: -111.88146,
        climateProfile: 'dry',
        aoi: [
          [-111.8865, 33.2409],
          [-111.8765, 33.2409],
          [-111.8765, 33.2509],
          [-111.8865, 33.2509],
          [-111.8865, 33.2409],
        ],
        zones: [
          {
            zone_id: 'zn-server-a',
            name: 'Server Room A',
            kind: 'equipment',
            lat: 33.2478,
            lon: -111.8838,
            // Straddles both cooling thresholds over a day: safe pre-dawn, elevated by
            // late morning, uptime-risk through the afternoon peak. This is the zone
            // the trend chart plots, so it is deliberately the most mobile.
            baseTempC: 39.6,
            baseHumidity: 18,
          },
          {
            zone_id: 'zn-yard-1',
            name: 'Yard Zone 1',
            kind: 'outdoor',
            lat: 33.2432,
            lon: -111.8852,
            // Open asphalt yard, full sun — holds the danger band all day. This is the
            // zone that drives the "pull the crew" recommendation.
            baseTempC: 42.6,
            baseHumidity: 26,
          },
          {
            zone_id: 'zn-yard-2',
            name: 'Yard Zone 2',
            kind: 'outdoor',
            lat: 33.2461,
            lon: -111.8789,
            // Partial afternoon shade — sits in caution and tips into danger at peak.
            baseTempC: 38.9,
            baseHumidity: 19,
          },
          {
            zone_id: 'zn-dock',
            name: 'Loading Dock',
            kind: 'outdoor',
            lat: 33.2496,
            lon: -111.8811,
            // Covered dock under canopy, so it runs well below open-yard ambient.
            // Without a zone in this range no outdoor zone could ever read "safe":
            // the NWS heat index at 35 °C / 20% RH is already 33 °C, which is the
            // caution band. Shading is the physical reason a real facility has a
            // green outdoor zone in a Phoenix summer at all.
            baseTempC: 33.6,
            baseHumidity: 16,
          },
          {
            zone_id: 'zn-admin-office',
            name: 'Admin Office',
            kind: 'office',
            lat: 33.245,
            lon: -111.8825,
            // Climate-controlled, so it sits well below every outdoor zone's
            // baseline — comfortable most of the day, but the same
            // diurnal+noise walk every zone gets means it plausibly drifts
            // into the reduced-productivity band during a stressed-AC
            // afternoon peak, which is the point: a demonstrable, not
            // permanently-either-state, office zone.
            baseTempC: 25.5,
            baseHumidity: 42,
          },
        ],
      },
    ],
  },
  {
    // ── Facility 1: fictional Gulf Coast petrochemical/refining terminal ──
    // Invented for the demo, not modeled on any specific real operator — the
    // Houston Ship Channel corridor (Pasadena/Deer Park, TX) has several real
    // refineries, so a fictional name avoids reading as any one of them, the
    // same reasoning behind Sonoran Ridge below being fictional too.
    //
    // A different real, non-U.S. site sat here originally, but FortyGuard's
    // live Temperature API is U.S.-only — a non-U.S. location can never pull
    // real data once that's wired in, which defeats the point of using a
    // real platform. Gulf Coast humidity is genuinely comparable to what
    // that site had for this demo's purposes, so the climate profile (see
    // `climateProfile: 'humid'` below) carried over unchanged along with the
    // climate-contrast story it tells: the same danger threshold gets hit at
    // a lower ambient temperature here than at the dry-heat Arizona sites.
    facilityId: 'bayou-terminal',
    name: 'Bayou Ship Channel Terminal',
    locations: [
      {
        locationId: 'main',
        name: 'Bayou Ship Channel Terminal',
        locality: 'Pasadena, Texas',
        lat: 29.73,
        lon: -95.13,
        climateProfile: 'humid',
        aoi: [
          [-95.135, 29.725],
          [-95.125, 29.725],
          [-95.125, 29.735],
          [-95.135, 29.735],
          [-95.135, 29.725],
        ],
        zones: [
          {
            zone_id: 'zn-bay-control',
            name: 'Process Control Room',
            // Framed as process-control infrastructure rather than a literal data
            // center — this is a refining/petrochemical terminal, and the
            // equivalent cooling-risk asset is the electronics/instrumentation
            // room running the process, not a server hall.
            kind: 'equipment',
            lat: 29.7315,
            lon: -95.1313,
            // Gulf Coast humidity makes the HVAC work harder to reject heat than
            // the same ambient reading would in dry air, so this straddles the
            // cooling thresholds much like Ocotillo's Server Room A does.
            baseTempC: 38.4,
            baseHumidity: 50,
          },
          {
            zone_id: 'zn-bay-tankfarm',
            name: 'Tank Farm',
            kind: 'outdoor',
            lat: 29.7285,
            lon: -95.1325,
            // Open storage field, no shade, humid — the zone that best shows the
            // demo point: a moderate ambient reading with Gulf Coast humidity
            // still lands the NWS heat index in the danger band.
            baseTempC: 34.5,
            baseHumidity: 62,
          },
          {
            zone_id: 'zn-bay-loadterm',
            name: 'Loading Terminal',
            kind: 'outdoor',
            lat: 29.7325,
            lon: -95.1275,
            // Ship-channel-adjacent loading area — hot and humid, sits in
            // caution most of the day and tips into danger at peak.
            baseTempC: 33.8,
            baseHumidity: 58,
          },
          {
            zone_id: 'zn-bay-procyard',
            name: 'Process Unit Yard',
            kind: 'outdoor',
            lat: 29.729,
            lon: -95.126,
            // Near live process units — radiant equipment heat pushes this a
            // notch above the other outdoor zones.
            baseTempC: 35.2,
            baseHumidity: 55,
          },
        ],
      },
    ],
  },
  {
    // ── Facility 2: fictional AZ logistics site (invented for the demo) ───
    facilityId: 'sonoran-ridge',
    name: 'Sonoran Ridge Logistics Center',
    locations: [
      {
        locationId: 'main',
        name: 'Sonoran Ridge Logistics Center',
        locality: 'Goodyear, Arizona',
        lat: 33.4283,
        lon: -112.3576,
        climateProfile: 'dry',
        aoi: [
          [-112.3626, 33.4233],
          [-112.3526, 33.4233],
          [-112.3526, 33.4333],
          [-112.3626, 33.4333],
          [-112.3626, 33.4233],
        ],
        zones: [
          {
            zone_id: 'zn-srl-coldstore',
            name: 'Cold Storage Plant Room',
            kind: 'equipment',
            lat: 33.43,
            lon: -112.36,
            // Refrigeration plant room — same straddle-both-thresholds role as
            // Ocotillo's server room, driven by compressor load instead of IT load.
            baseTempC: 39.0,
            baseHumidity: 17,
          },
          {
            zone_id: 'zn-srl-truckyard-n',
            name: 'Truck Yard North',
            kind: 'outdoor',
            lat: 33.432,
            lon: -112.356,
            // Open trailer staging yard, full sun — holds danger most afternoons.
            baseTempC: 41.5,
            baseHumidity: 24,
          },
          {
            zone_id: 'zn-srl-truckyard-s',
            name: 'Truck Yard South',
            kind: 'outdoor',
            lat: 33.425,
            lon: -112.3565,
            // Partial shade from the warehouse block — caution most of the day.
            baseTempC: 37.8,
            baseHumidity: 20,
          },
          {
            zone_id: 'zn-srl-railapron',
            name: 'Rail Transfer Apron',
            kind: 'outdoor',
            lat: 33.4275,
            lon: -112.354,
            // Covered transload canopy — the site's one reliably "safe" outdoor
            // zone, same physical reason Ocotillo's Loading Dock is.
            baseTempC: 34.0,
            baseHumidity: 15,
          },
        ],
      },
    ],
  },
]

/**
 * Live mirror of whichever facilities currently exist.
 *
 * React state in `App.tsx` (`facilities`) is the reactive source of truth —
 * it's what components render from, and it's what changes when a facility or
 * location is added. This module-level copy exists so code several layers
 * below any component — `findZoneContext`, called from `forecastModel.ts`'s
 * lazy per-zone training, and the mock generator's own lookups — can resolve
 * "which facility/location does this zone belong to" without threading the
 * whole facilities list through every function signature in between.
 * `App.tsx` calls `syncFacilityRegistry` unconditionally at the top of every
 * render, so this mirror is never more than one render behind React state —
 * the same non-reactive-module-state pattern `walk` and `jobs` below already
 * use, for the same reason (generator-side state with no component or
 * live-API equivalent).
 */
let registry: Facility[] = FACILITIES

/** Keeps the module-level registry mirror in sync with the live facilities
 *  list. Call unconditionally at the top of `App`'s render body — cheap (an
 *  assignment), and guarantees every hook/effect that runs after it this
 *  render sees the current list. */
export function syncFacilityRegistry(facilities: Facility[]): void {
  registry = facilities
}

/** Looks up a facility by id, throwing on an unknown one rather than silently
 *  falling back — a typo'd facility id is a bug, not a state to render. */
export function getFacility(facilityId: string): Facility {
  const facility = registry.find((f) => f.facilityId === facilityId)
  if (!facility) throw new Error(`Unknown facility: ${facilityId}`)
  return facility
}

/** Looks up one location at one facility, throwing if either is unknown. */
export function getFacilityLocation(facilityId: string, locationId: string): FacilityLocation {
  const facility = getFacility(facilityId)
  const location = facility.locations.find((l) => l.locationId === locationId)
  if (!location) throw new Error(`Unknown location: ${locationId} at facility ${facilityId}`)
  return location
}

/**
 * Locates which facility/location a zone id belongs to, plus its static seed.
 *
 * A live `Zone` reading only carries the current values, not the baseline or
 * climate it was generated against — this is how `lib/forecastModel.ts`
 * recovers both when training a per-zone forecast.
 */
export function findZoneContext(
  zoneId: string,
): { facility: Facility; location: FacilityLocation; seed: ZoneSeed } | undefined {
  for (const facility of registry) {
    for (const location of facility.locations) {
      const seed = location.zones.find((z) => z.zone_id === zoneId)
      if (seed) return { facility, location, seed }
    }
  }
  return undefined
}

// ─── Adding facilities / locations ──────────────────────────────────────────

function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-+|-+$)/g, '')
  return slug || 'site'
}

/** Appends `-2`, `-3`, … until `base` no longer collides with `taken`. */
function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n += 1
  return `${base}-${n}`
}

/** Same ~1km-box convention every seed location's AOI uses: centre ±0.005°,
 *  rounded to 4 decimals, closed ring in [lon, lat] order. */
function boxAoi(lat: number, lon: number): PolygonAoi {
  const round4 = (v: number) => Math.round(v * 10000) / 10000
  const lonMin = round4(lon - 0.005)
  const lonMax = round4(lon + 0.005)
  const latMin = round4(lat - 0.005)
  const latMax = round4(lat + 0.005)
  return [
    [lonMin, latMin],
    [lonMax, latMin],
    [lonMax, latMax],
    [lonMin, latMax],
    [lonMin, latMin],
  ]
}

/**
 * "Standard" zone template for a newly created location: one equipment zone
 * plus three outdoor zones, seeded with baseline temp/humidity typical of the
 * chosen climate — the same shape (and roughly the same numeric ranges) as
 * the hand-authored seed facilities above. v1 of the Add Facility/location
 * form doesn't offer per-zone customization.
 */
interface ZoneTemplateEntry {
  slug: string
  name: string
  kind: ZoneKind
  dLat: number
  dLon: number
  baseTempC: number
  baseHumidity: number
}

/** Small offsets inside the ~1km AOI box, spreading zones across the site the
 *  same way the seed facilities' hand-placed zones do — shared by both
 *  climate baselines below. */
const TEMPLATE_OFFSETS = [
  { dLat: 0.0015, dLon: -0.0006 },
  { dLat: -0.0016, dLon: -0.0016 },
  { dLat: 0.002, dLon: 0.0014 },
  { dLat: -0.0006, dLon: 0.0026 },
] as const

const TEMPLATE_BASELINES: Record<ClimateProfileKind, ZoneTemplateEntry[]> = {
  humid: [
    { slug: 'equip', name: 'Equipment Room', kind: 'equipment', ...TEMPLATE_OFFSETS[0], baseTempC: 37.5, baseHumidity: 50 },
    { slug: 'outdoor-1', name: 'Outdoor Zone 1', kind: 'outdoor', ...TEMPLATE_OFFSETS[1], baseTempC: 34.5, baseHumidity: 62 },
    { slug: 'outdoor-2', name: 'Outdoor Zone 2', kind: 'outdoor', ...TEMPLATE_OFFSETS[2], baseTempC: 33.8, baseHumidity: 58 },
    { slug: 'outdoor-3', name: 'Outdoor Zone 3', kind: 'outdoor', ...TEMPLATE_OFFSETS[3], baseTempC: 35.0, baseHumidity: 55 },
  ],
  dry: [
    { slug: 'equip', name: 'Equipment Room', kind: 'equipment', ...TEMPLATE_OFFSETS[0], baseTempC: 39.2, baseHumidity: 17 },
    { slug: 'outdoor-1', name: 'Outdoor Zone 1', kind: 'outdoor', ...TEMPLATE_OFFSETS[1], baseTempC: 41.8, baseHumidity: 24 },
    { slug: 'outdoor-2', name: 'Outdoor Zone 2', kind: 'outdoor', ...TEMPLATE_OFFSETS[2], baseTempC: 38.0, baseHumidity: 19 },
    { slug: 'outdoor-3', name: 'Outdoor Zone 3', kind: 'outdoor', ...TEMPLATE_OFFSETS[3], baseTempC: 34.2, baseHumidity: 15 },
  ],
}

/**
 * "Standard" zone template for a newly created location: one equipment zone
 * plus three outdoor zones, seeded with baseline temp/humidity typical of the
 * chosen climate — the same shape (and roughly the same numeric ranges) as
 * the hand-authored seed facilities above. v1 of the Add Facility/location
 * form doesn't offer per-zone customization.
 */
function standardZoneTemplate(
  idPrefix: string,
  lat: number,
  lon: number,
  climate: ClimateProfileKind,
): ZoneSeed[] {
  return TEMPLATE_BASELINES[climate].map((entry) => ({
    zone_id: `zn-${idPrefix}-${entry.slug}`,
    name: entry.name,
    kind: entry.kind,
    lat: lat + entry.dLat,
    lon: lon + entry.dLon,
    baseTempC: entry.baseTempC,
    baseHumidity: entry.baseHumidity,
  }))
}

function allZoneIds(facilities: Facility[]): Set<string> {
  return new Set(facilities.flatMap((f) => f.locations.flatMap((l) => l.zones.map((z) => z.zone_id))))
}

/** Fields the "Add location" form collects. */
export interface NewLocationInput {
  name: string
  locality: string
  lat: number
  lon: number
  climateProfile: ClimateProfileKind
}

/** Fields the "Add Facility" form collects — a new facility's first location
 *  plus the facility/company name that owns it. */
export interface NewFacilityInput extends NewLocationInput {
  facilityName: string
}

/**
 * Builds a brand-new facility with one location, from the "Add Facility"
 * form. Ids are checked against `existingFacilities` so they can never
 * collide with a seed facility or anything added earlier this session — zone
 * ids especially matter, since the mock generator's random-walk state below
 * is keyed globally by zone id. Purely a client-side data constructor; the
 * caller (`App.tsx`) puts the result into state and calls
 * `syncFacilityRegistry`.
 */
export function createFacility(input: NewFacilityInput, existingFacilities: Facility[]): Facility {
  const facilityId = uniqueId(slugify(input.facilityName), new Set(existingFacilities.map((f) => f.facilityId)))
  const locationId = 'main'
  const zones = standardZoneTemplate(`${facilityId}-${locationId}`, input.lat, input.lon, input.climateProfile).map(
    (z) => ({ ...z, zone_id: uniqueId(z.zone_id, allZoneIds(existingFacilities)) }),
  )

  return {
    facilityId,
    name: input.facilityName,
    locations: [
      {
        locationId,
        name: input.name,
        locality: input.locality,
        lat: input.lat,
        lon: input.lon,
        aoi: boxAoi(input.lat, input.lon),
        climateProfile: input.climateProfile,
        zones,
      },
    ],
  }
}

/**
 * Builds a new location under an existing facility, from the "Add location"
 * form. Same id-uniqueness guarantee as `createFacility`.
 */
export function createLocation(
  facility: Facility,
  input: NewLocationInput,
  existingFacilities: Facility[],
): FacilityLocation {
  const locationId = uniqueId(slugify(input.name), new Set(facility.locations.map((l) => l.locationId)))
  const zones = standardZoneTemplate(
    `${facility.facilityId}-${locationId}`,
    input.lat,
    input.lon,
    input.climateProfile,
  ).map((z) => ({ ...z, zone_id: uniqueId(z.zone_id, allZoneIds(existingFacilities)) }))

  return {
    locationId,
    name: input.name,
    locality: input.locality,
    lat: input.lat,
    lon: input.lon,
    aoi: boxAoi(input.lat, input.lon),
    climateProfile: input.climateProfile,
    zones,
  }
}

// ─── Mock generator ─────────────────────────────────────────────────────────

/**
 * Generator bounds shared across every location — a safety clamp on the
 * random walk, not a per-climate bound.
 *
 * Open-yard zones sit in the 35–46 °C band a Phoenix summer actually produces.
 * The floor is set lower than that so the shaded loading dock can fall into its
 * real pre-dawn range — clamping every zone at 35 °C would pin the dock to the
 * floor and make "safe" unreachable anywhere outdoors. The same floor now also
 * catches the Gulf Coast site's flatter, cooler pre-dawn trough; that's a
 * harmless simplification, and it doesn't blunt the humidity/heat-index
 * contrast the demo is making, since that contrast comes from the RH term,
 * not from how low the floor clamps to.
 */
const TEMP_FLOOR = 31
const TEMP_CEIL = 46

/**
 * Diurnal shape for a day, as an offset in °C from a zone's baseline, shaped
 * by the location's `ClimateProfile`. Coolest at `diurnalTroughHour`, peaking
 * twelve hours later.
 *
 * Exported so `lib/forecastModel.ts` can generate a synthetic training history
 * from this same shape without duplicating the formula. (`lib/shiftPlanner.ts`
 * no longer projects forward with this directly — see the trained model in
 * `forecastModel.ts` — but the mock generator and the training-data generator
 * both still draw from it, which is the point: it's the one physically
 * motivated curve everything else is built on top of.)
 */
export function diurnalOffset(date: Date, profile: ClimateProfile = DESERT_AZ_CLIMATE): number {
  const hours = date.getHours() + date.getMinutes() / 60
  return -Math.cos(((hours - profile.diurnalTroughHour) / 24) * 2 * Math.PI) * profile.diurnalAmplitudeC
}

/**
 * Per-zone random walk state. Kept in module scope so successive polls drift
 * smoothly instead of resampling independently — a jittery feed would make the
 * risk badges flicker between states, which is exactly the failure mode an
 * operator dashboard must not have.
 *
 * Keyed by zone id, which is unique across every facility and location (and
 * enforced unique for anything added at runtime — see `uniqueId` above), so
 * every zone drifts independently from this one map without needing a
 * facility/location key.
 */
const walk = new Map<string, number>()

function stepWalk(zoneId: string): number {
  const prev = walk.get(zoneId) ?? 0
  // Mean-reverting: pull 12% back toward zero each step, then nudge.
  const next = prev * 0.88 + (Math.random() - 0.5) * 0.55
  const clamped = Math.max(-2.2, Math.min(2.2, next))
  walk.set(zoneId, clamped)
  return clamped
}

/** Exported alongside `diurnalOffset` for the same reason — the training-data
 *  generator in `forecastModel.ts` clamps its synthetic history to the same
 *  physical bounds the live feed uses. */
export function clampTemp(v: number): number {
  return Math.max(TEMP_FLOOR, Math.min(TEMP_CEIL, v))
}

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

function mockZone(seed: ZoneSeed, at: Date, profile: ClimateProfile): Zone {
  const temp = clampTemp(seed.baseTempC + diurnalOffset(at, profile) + stepWalk(seed.zone_id))
  // Relative humidity moves inversely to temperature — how strongly is a
  // property of the climate (see `ClimateProfile.humidityTempCoeff`), not a
  // fixed constant, so a humid site's RH doesn't dry out the way a desert's does.
  const humidity = Math.max(
    profile.humidityFloor,
    Math.min(
      profile.humidityCeil,
      seed.baseHumidity - (temp - seed.baseTempC) * profile.humidityTempCoeff + (Math.random() - 0.5) * 2,
    ),
  )

  return {
    zone_id: seed.zone_id,
    name: seed.name,
    kind: seed.kind,
    lat: seed.lat,
    lon: seed.lon,
    ambient_temp_c: round1(temp),
    humidity_pct: Math.round(humidity),
    timestamp: at.toISOString(),
  }
}

/** In-flight mock jobs, keyed by activity id. */
interface MockJob {
  activityId: string
  granularity: Granularity
  /** Which facility/location this job resolves against — has no live-API
   *  equivalent, it just tells the mock generator where to draw from. */
  facilityId: string
  locationId: string
  submittedAt: number
  readyAt: number
}

const jobs = new Map<string, MockJob>()

let jobCounter = 0

function makeActivityId(): string {
  jobCounter += 1
  const rand = Math.random().toString(36).slice(2, 8)
  return `act_${Date.now().toString(36)}_${jobCounter}_${rand}`
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Poll budget defaults: how many attempts, how far apart, before a caller
 * gives up and throws "did not complete in time". Mock jobs resolve in
 * comfortably under a second, so the short mock budget is generous there.
 * Real jobs are a different story — confirmed live (2026-08-18), a real
 * heatmap job took a full 60s to reach a terminal status. Using the mock
 * budget for both meant a live request gave up (~3s) nearly a minute before
 * a real job would actually have finished — indistinguishable from a hung
 * request from the UI's point of view. Live mode gets a much longer budget;
 * mock mode's is untouched.
 */
const MOCK_POLL_MAX_ATTEMPTS = 12
const MOCK_POLL_INTERVAL_MS = 250
const LIVE_POLL_MAX_ATTEMPTS = 45
const LIVE_POLL_INTERVAL_MS = 2000

// ─── Live API: wire shapes & helpers ────────────────────────────────────────
//
// Everything in this section exists only to translate between this file's
// stable public contract (Zone / HeatmapResult / PolygonAoi, all defined
// above and unchanged since the mock-only version) and FortyGuard's actual
// wire format, which is quite different in shape. None of it is used by the
// mock path. Field/endpoint names below are transcribed from the hackathon's
// Quickstart notebooks (00_setup.ipynb's client + auth setup,
// 01_create_heatmap.ipynb's request/response walkthrough) as relayed in the
// integration brief this code was written against — there is no live key to
// test these against yet (real API access opens Aug 18), so anything not
// pinned down exactly is flagged in a comment rather than guessed silently.

/** A GeoJSON `Polygon` geometry, and the `FeatureCollection` wrapper the real
 *  API wants `polygon_aoi` submitted as — a bare ring (this module's
 *  `PolygonAoi`) isn't valid on its own. */
interface GeoJsonPolygon {
  type: 'Polygon'
  /** `[ring]` — a single outer ring, no holes; that's all this app's AOIs
   *  or tile geometries ever need. */
  coordinates: number[][][]
}
interface GeoJsonFeature<P> {
  type: 'Feature'
  properties: P
  geometry: GeoJsonPolygon
}
interface GeoJsonFeatureCollection<P> {
  type: 'FeatureCollection'
  features: GeoJsonFeature<P>[]
}

/** Wraps this module's `PolygonAoi` ring (already `[lon, lat]`, closed) into
 *  the FeatureCollection shape `POST /heatmap`'s `polygon_aoi` field expects. */
function toAoiFeatureCollection(ring: PolygonAoi): GeoJsonFeatureCollection<Record<string, never>> {
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }],
  }
}

/**
 * The `date_time` object every async job endpoint (`/heatmap`, `/env_params`)
 * takes, in place of a plain ISO string. `filter_type: 1` is a single-hour
 * "current conditions" snapshot — the only mode this app uses; 2–4 (multi-
 * hour / min / max / average windows) aren't exercised here.
 *
 * Derived from local wall-clock time (matching how the rest of this app
 * already treats `Date` objects, e.g. `diurnalOffset`'s `date.getHours()`) —
 * the notebooks don't spell out a timezone convention for this field, so
 * this is a judgment call worth re-checking against a real response once
 * live access opens.
 */
interface LiveDateTime {
  start_date: string
  start_time: string
  filter_type: 1 | 2 | 3 | 4
}

/**
 * Confirmed live (2026-08-18), isolated against the known-good MANHATTAN_POLYGON
 * control from the quickstart repo's `fortyguard/samples.py`: the real API's
 * tile data has a processing lag of a few days, not the AOI, request shape,
 * or missing `analytic_type`. Requesting "yesterday" returned an empty
 * `map_data` (0 tiles) for both Manhattan and Ocotillo; requesting 3+ days
 * back returned a full, real tile grid (278 tiles for Ocotillo, realistic
 * ambient readings) all the way out to a year back. This is ordinary
 * satellite/remote-sensing capture-to-tile latency, not a bug — but it does
 * mean a request for literally "right now" is *guaranteed* empty.
 *
 * Every live `date_time` this module builds is shifted back by this margin,
 * so "live" means "the most recent data that's actually likely to exist"
 * rather than a request that can never succeed. Deliberately conservative —
 * comfortably past the observed 1-day-fails / 3-days-works boundary rather
 * than cutting it close — since the exact lag isn't documented and may vary.
 * Mock mode is unaffected; this only applies inside `toLiveDateTime`, which
 * mock mode never calls.
 */
const LIVE_DATA_LATENCY_DAYS = 4

/**
 * `filter_type: 1` snapshots are only available on the hour — confirmed live
 * (2026-08-18) by holding date/AOI/analytic_type fixed and varying only the
 * minute: "15:00" returned 278 real tiles, while "15:05", "15:07", "15:30",
 * and "12:01" all returned empty `map_data` (0 features) on that same
 * otherwise-fully-covered date. Not documented anywhere in the quickstart
 * client/notebooks — the notebook's own working example happens to use
 * "14:00" and never exercises a non-zero minute. Rounding DOWN (not to
 * nearest) so the requested moment never lands after the actual current
 * time once `LIVE_DATA_LATENCY_DAYS` is applied.
 */
function toLiveDateTime(date: Date, filterType: LiveDateTime['filter_type'] = 1): LiveDateTime {
  const shifted = new Date(date.getTime() - LIVE_DATA_LATENCY_DAYS * 24 * 60 * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    start_date: `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}-${pad(shifted.getDate())}`,
    start_time: `${pad(shifted.getHours())}:00`,
    filter_type: filterType,
  }
}

/** Tile size, meters — spatial resolution of the returned heatmap grid.
 *  Deliberately NOT the same concept as this module's own `Granularity`
 *  ('hourly' | 'daily'), which is a temporal snapshot cadence already
 *  threaded through `submitHeatmapRequest`/`fetchZoneSnapshot`'s public
 *  signature — that parameter keeps its existing meaning and is left alone.
 *  Every facility AOI in this app is ~1 km², so the finest grain (60 m) is
 *  both cheap and gives the most accurate zone-to-tile match in Part 2 below. */
const LIVE_TILE_GRANULARITY_M = 60

/**
 * Selects the snapshot-temperature analysis mode for `POST /heatmap` — as
 * opposed to `time_of_measure` / `exceedance` / `persistence`, which answer
 * different questions over a multi-hour/day window and aren't used here.
 * Confirmed required live (2026-08-18): the real Python client (the
 * quickstart repo's `fortyguard/client.py`) always includes this field, even
 * though it has a Python-side default — omitting it from the request body
 * entirely (as this module did before) reliably produced an empty `map_data`
 * grid, isolated separately from (and in addition to) the date-latency issue
 * `LIVE_DATA_LATENCY_DAYS` fixes; both were required together.
 */
const LIVE_ANALYTIC_TYPE = 'tcm'

/** One tile's properties in a heatmap response's `map_data` FeatureCollection.
 *  Originally assumed `filter_type: 1` (the only mode this app requests)
 *  populated a bare `temperature` field, with `average_temperature`/
 *  `min_temperature`/`max_temperature` reserved for filter_type 3/4
 *  (multi-sample windows). Confirmed WRONG live (2026-08-18): a `filter_type:
 *  1` tile's properties are `{tile_id, average_temperature, min_temperature,
 *  max_temperature}` — `temperature` never appears, and for a single-sample
 *  snapshot all three populated fields are equal (average of one sample =
 *  that sample = its min = its max). `temperature` is kept on the type and
 *  as a fallback below in case some response shape does send it, but
 *  `average_temperature` is the field this app actually reads. */
interface HeatmapTileProperties {
  tile_id: string
  temperature?: number
  average_temperature?: number
  min_temperature?: number
  max_temperature?: number
}

/** Standard ray-casting point-in-polygon test — good enough for the simple,
 *  near-rectangular tiles a heatmap grid returns; no GIS library needed.
 *  `point` and every ring vertex are `[lon, lat]`, matching `PolygonAoi`. */
function pointInRing(point: readonly [number, number], ring: readonly number[][]): boolean {
  const [x, y] = point
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    const crosses = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
    if (crosses) inside = !inside
  }
  return inside
}

/** Centroid of a ring's vertices — drops a repeated closing vertex first so
 *  it isn't double-weighted. Used only as `matchZoneToTile`'s fallback. */
function ringCentroid(ring: readonly number[][]): [number, number] {
  const first = ring[0]
  const last = ring[ring.length - 1]
  const pts = ring.length > 1 && first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring
  let sx = 0
  let sy = 0
  for (const [x, y] of pts) {
    sx += x
    sy += y
  }
  return [sx / pts.length, sy / pts.length]
}

/**
 * Finds which tile in a heatmap response's grid a zone's coordinates fall
 * inside — the join step this whole live-mode rewrite exists for (see the
 * WHY comment at the top of this file): the real API returns one grid
 * covering the whole facility AOI, not per-zone readings, so getting "this
 * zone's temperature" means locating its tile in that grid.
 *
 * Falls back to the nearest tile centroid if the point doesn't fall cleanly
 * inside any tile (e.g. sitting exactly on a shared edge between two tiles —
 * ray-casting can go either way there depending on which edge is tested first).
 */
export function matchZoneToTile(
  zone: { lat: number; lon: number },
  mapData: GeoJsonFeatureCollection<HeatmapTileProperties>,
): HeatmapTileProperties | undefined {
  const point: [number, number] = [zone.lon, zone.lat]

  for (const feature of mapData.features) {
    if (pointInRing(point, feature.geometry.coordinates[0])) return feature.properties
  }

  let best: HeatmapTileProperties | undefined
  let bestDistSq = Infinity
  for (const feature of mapData.features) {
    const [cx, cy] = ringCentroid(feature.geometry.coordinates[0])
    const distSq = (cx - point[0]) ** 2 + (cy - point[1]) ** 2
    if (distSq < bestDistSq) {
      bestDistSq = distSq
      best = feature.properties
    }
  }
  return best
}

/** `result` payload of a completed heatmap job — `GET /status/{activity_id}`
 *  → `data.result` once `status` reaches a terminal-success value. `stats_data`
 *  is AOI-wide aggregate stats; not needed for any per-zone reading this app
 *  currently computes, kept on the type in case a future facility-wide-stat
 *  feature wants it. */
interface HeatmapResultData {
  map_data: GeoJsonFeatureCollection<HeatmapTileProperties>
  stats_data?: unknown
}

/** One location's computed environmental parameters, as `env_params` returns
 *  them. `heat_index_celsius` / `relative_humidity_percent` are what this app
 *  reads; the rest is exposed on `EnvParams` below for a future feature, not
 *  consumed by any current one. */
interface EnvParamsLocationParameters {
  heat_index_celsius: number
  relative_humidity_percent: number
  wet_bulb_temperature_celsius?: number
  air_quality?: unknown
  solar_irradiance?: unknown
}
interface EnvParamsResultData {
  locations: { parameters: EnvParamsLocationParameters }[]
}

/**
 * The outer envelope every real API response wraps its actual payload in —
 * both `POST /heatmap` / `POST /env_params` (submit) and `GET /status/
 * {activity_id}` (poll) return this shape, confirmed against the real API
 * on 2026-08-18 after a live-mode bug report ("polling
 * GET /status/undefined"): the original code assumed `activity_id` (submit)
 * and `status` (poll) sat at the *top level* of the response. They don't —
 * both are one level deeper, under `data`, alongside the eventual `result`
 * once a poll reaches a terminal state:
 *
 *   submit  → { error, status_code, message, data: { activity_id } }
 *   poll    → { error, status_code, message, data: { activity_id, status, result? } }
 *
 * Reading `body.activity_id` (submit) or `body.status` (poll) directly, as
 * the old code did, always got `undefined` — which is exactly how a poll URL
 * ending in the literal string "undefined" happened.
 */
interface LiveApiEnvelope<T> {
  error: boolean
  status_code: number
  message: string
  data: T
}

/**
 * Terminal status strings the real status endpoint uses. The integration
 * brief names both "succeeded" and "completed" as the success terminal value
 * depending on job type/notebook example, without pinning down which one
 * `/heatmap` and `/env_params` specifically return — rather than guess one
 * and risk a poll loop that never terminates against a real job reporting
 * the other, this build treats either as terminal-success. Worth confirming
 * against a real response once live API access opens.
 */
const LIVE_TERMINAL_SUCCESS = new Set(['succeeded', 'completed'])
const LIVE_TERMINAL_FAILURE = new Set(['failed', 'error'])

function isLiveTerminalSuccess(status: string): boolean {
  return LIVE_TERMINAL_SUCCESS.has(status.toLowerCase())
}
function isLiveTerminalFailure(status: string): boolean {
  return LIVE_TERMINAL_FAILURE.has(status.toLowerCase())
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Submit a heatmap job for an area of interest.
 *
 * Mirrors `POST {BASE_URL}/heatmap`, which returns an activity id immediately
 * and computes asynchronously. `facilityId`/`locationId` are mock-only
 * extras — the real request body is `polygon_aoi` (a GeoJSON
 * FeatureCollection, see `toAoiFeatureCollection`) / `date_time` (an object,
 * see `toLiveDateTime`, shifted back by `LIVE_DATA_LATENCY_DAYS`) /
 * `granularity` (spatial tile size in meters, see `LIVE_TILE_GRANULARITY_M`
 * — *not* this function's own `granularity` parameter, which is a different,
 * temporal concept and is left untouched) / `analytic_type` (see
 * `LIVE_ANALYTIC_TYPE` — confirmed required, not just defaultable).
 *
 * The response is wrapped in `LiveApiEnvelope` — `activity_id` lives at
 * `data.activity_id`, not the top level (see that type's comment for the
 * confirmed real shape and the bug this fixes).
 */
export async function submitHeatmapRequest(
  polygonAoi: PolygonAoi,
  dateTime: Date | string,
  granularity: Granularity = 'hourly',
  facilityId: string = FACILITIES[0].facilityId,
  locationId: string = FACILITIES[0].locations[0].locationId,
): Promise<SubmitResponse> {
  if (USE_LIVE_API) {
    const asDate = typeof dateTime === 'string' ? new Date(dateTime) : dateTime
    const res = await fetch(`${BASE_URL}/heatmap`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        polygon_aoi: toAoiFeatureCollection(polygonAoi),
        date_time: toLiveDateTime(asDate),
        granularity: LIVE_TILE_GRANULARITY_M,
        analytic_type: LIVE_ANALYTIC_TYPE,
      }),
    })
    if (!res.ok) {
      throw new Error(`Heatmap submit failed: ${res.status} ${res.statusText}`)
    }
    const envelope = (await res.json()) as LiveApiEnvelope<{ activity_id?: string }>
    const activityId = envelope.data?.activity_id
    // Fail loudly and specifically here rather than letting a falsy
    // activity_id flow into a poll URL that ends in the literal string
    // "undefined" — that 404s with no clue what actually went wrong short of
    // a DevTools network inspection. This is exactly that failure mode,
    // caught at the source instead.
    if (!activityId) {
      throw new Error(
        `Heatmap submit succeeded but no activity_id in response — got: ${JSON.stringify(envelope)}`,
      )
    }
    return { activity_id: activityId }
  }

  // Mock: hand back an id after a brief network-ish pause.
  await delay(120 + Math.random() * 180)
  const activityId = makeActivityId()
  jobs.set(activityId, {
    activityId,
    granularity,
    facilityId,
    locationId,
    submittedAt: Date.now(),
    // Job "computes" for 400–900ms before results are available.
    readyAt: Date.now() + 400 + Math.random() * 500,
  })
  return { activity_id: activityId }
}

/**
 * Poll a submitted job for tile-level results.
 *
 * Mirrors `GET {BASE_URL}/status/{activity_id}` — the same status endpoint
 * every async job type in this API shares (heatmap, env_params, ...).
 * Returns `status: 'processing'` with an empty `zones` array until the job
 * reaches a terminal state, so callers must poll rather than assume one call
 * suffices.
 *
 * `facilityId`/`locationId` matter on both paths here (unlike the old
 * per-zone-job assumption this replaced): the response is one grid of tiles
 * for the *whole* AOI, and matching that grid back to each of this
 * location's zones (see `matchZoneToTile`) is what turns it into per-zone
 * readings.
 *
 * Same `LiveApiEnvelope` wrapping as `submitHeatmapRequest` — `status` (and,
 * once terminal-success, `result`) live at `data.status` / `data.result`,
 * not the top level.
 */
export async function pollHeatmapResult(
  activityId: string,
  facilityId: string = FACILITIES[0].facilityId,
  locationId: string = FACILITIES[0].locations[0].locationId,
): Promise<HeatmapResult> {
  if (USE_LIVE_API) {
    const res = await fetch(`${BASE_URL}/status/${activityId}`, {
      method: 'GET',
      headers: authHeaders(),
    })
    if (!res.ok) {
      throw new Error(`Heatmap poll failed: ${res.status} ${res.statusText}`)
    }
    const envelope = (await res.json()) as LiveApiEnvelope<{
      activity_id?: string
      status?: string
      result?: HeatmapResultData
    }>
    const status = envelope.data?.status
    if (!status) {
      throw new Error(`Heatmap poll succeeded but no status in response — got: ${JSON.stringify(envelope)}`)
    }

    if (isLiveTerminalFailure(status)) {
      return {
        activity_id: activityId,
        status: 'failed',
        granularity: 'hourly',
        requested_at: new Date().toISOString(),
        zones: [],
      }
    }
    if (!isLiveTerminalSuccess(status) || !envelope.data.result) {
      return {
        activity_id: activityId,
        status: 'processing',
        granularity: 'hourly',
        requested_at: new Date().toISOString(),
        zones: [],
      }
    }

    const location = getFacilityLocation(facilityId, locationId)
    const mapData = envelope.data.result.map_data
    const zones: Zone[] = location.zones.map((seed) => {
      const tile = matchZoneToTile(seed, mapData)
      if (!tile) {
        throw new Error(`No heatmap tile matched zone ${seed.zone_id} — empty or malformed map_data`)
      }
      // Real filter_type:1 tiles carry `average_temperature` (equal to
      // min/max for a single-sample snapshot), not a bare `temperature` —
      // see `HeatmapTileProperties`'s comment. `temperature` is checked
      // first only so a future/alternate response shape that does send it
      // still works without a code change.
      const tileTemp = tile.temperature ?? tile.average_temperature
      if (typeof tileTemp !== 'number') {
        throw new Error(
          `Heatmap tile ${tile.tile_id} has no 'temperature' or 'average_temperature' field`,
        )
      }
      return {
        zone_id: seed.zone_id,
        name: seed.name,
        kind: seed.kind,
        lat: seed.lat,
        lon: seed.lon,
        ambient_temp_c: tileTemp,
        // Confirmed against the real API: a heatmap tile's properties are
        // only {tile_id, temperature | average/min/max_temperature} — no
        // humidity field exists at the tile level, for either zone kind.
        // `env_params` is this app's only live humidity source (see
        // `fetchEnvParams`), so `fetchZoneSnapshot`'s live-only enrichment
        // step below calls it for *every* zone now and overwrites this 0
        // placeholder — for outdoor zones with both humidity and the
        // official heat index, for equipment zones with humidity only (see
        // that step's comment for why equipment zones ignore the heat index
        // it also returns). This placeholder only survives through to the
        // UI if that call fails or comes back without a humidity value —
        // still a deliberately obvious "no data" 0 rather than a fabricated
        // plausible-looking number in that case.
        humidity_pct: 0,
        timestamp: new Date().toISOString(),
      }
    })

    return {
      activity_id: activityId,
      status: 'completed',
      granularity: 'hourly',
      requested_at: new Date().toISOString(),
      zones,
    }
  }

  await delay(90 + Math.random() * 120)

  const job = jobs.get(activityId)
  if (!job) {
    return {
      activity_id: activityId,
      status: 'failed',
      granularity: 'hourly',
      requested_at: new Date().toISOString(),
      zones: [],
    }
  }

  const now = new Date()
  if (Date.now() < job.readyAt) {
    return {
      activity_id: activityId,
      status: 'processing',
      granularity: job.granularity,
      requested_at: new Date(job.submittedAt).toISOString(),
      zones: [],
    }
  }

  const location = getFacilityLocation(job.facilityId, job.locationId)
  const profile = resolveClimateProfile(location.climateProfile)
  return {
    activity_id: activityId,
    status: 'completed',
    granularity: job.granularity,
    requested_at: new Date(job.submittedAt).toISOString(),
    zones: location.zones.map((seed) => mockZone(seed, now, profile)),
  }
}

/** What `fetchEnvParams` returns to callers — the two fields this app reads
 *  (`heatIndexC`, `relativeHumidityPct`) plus everything else `env_params`
 *  hands back that no current feature consumes, kept accessible for later. */
export interface EnvParams {
  heatIndexC: number
  relativeHumidityPct: number
  wetBulbTempC?: number
  airQuality?: unknown
  solarIrradiance?: unknown
}

/**
 * Fetches FortyGuard's own computed environmental parameters for one point —
 * the source of the "official" heat index `scoreWorkerRisk` (in
 * `lib/riskScoring.ts`) prefers over its own local Rothfusz-regression
 * calculation whenever this call succeeds.
 *
 * Async submit-then-poll, the same two-stage shape `submitHeatmapRequest` /
 * `pollHeatmapResult` use for the heatmap endpoint: `env_params` is
 * documented as asynchronous under the hood too, just a different submit
 * path (`POST /env_params`) landing on the same shared `GET /status/
 * {activity_id}` poll endpoint every job type in this API uses.
 *
 * Live-mode only — returns `undefined` immediately in mock mode, since mock
 * mode has no real `env_params` data to call and keeps using the local
 * `heatIndexC()` formula exclusively (see this file's header comment).
 * Also returns `undefined` (rather than throwing) on any submit/poll/timeout
 * failure: this is an enhancement over the local fallback, not a hard
 * dependency, so a slow or failed call degrades quietly instead of failing
 * the zone it was enriching. Same `LiveApiEnvelope` wrapping as the heatmap
 * endpoints — `activity_id` and `status` both live under `data`.
 */
export async function fetchEnvParams(
  lat: number,
  lon: number,
  temperature: number,
  dateTime: Date,
  {
    maxAttempts = USE_LIVE_API ? LIVE_POLL_MAX_ATTEMPTS : MOCK_POLL_MAX_ATTEMPTS,
    intervalMs = USE_LIVE_API ? LIVE_POLL_INTERVAL_MS : MOCK_POLL_INTERVAL_MS,
  } = {},
): Promise<EnvParams | undefined> {
  if (!USE_LIVE_API) return undefined

  try {
    const submitRes = await fetch(`${BASE_URL}/env_params`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        latitude: lat,
        longitude: lon,
        temperature,
        date_time: toLiveDateTime(dateTime),
      }),
    })
    if (!submitRes.ok) return undefined
    const submitEnvelope = (await submitRes.json()) as LiveApiEnvelope<{ activity_id?: string }>
    const activityId = submitEnvelope.data?.activity_id
    if (!activityId) return undefined

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const pollRes = await fetch(`${BASE_URL}/status/${activityId}`, {
        method: 'GET',
        headers: authHeaders(),
      })
      if (!pollRes.ok) return undefined
      const envelope = (await pollRes.json()) as LiveApiEnvelope<{
        activity_id?: string
        status?: string
        result?: EnvParamsResultData
      }>
      const status = envelope.data?.status
      if (!status) return undefined

      if (isLiveTerminalFailure(status)) return undefined
      if (isLiveTerminalSuccess(status)) {
        const params = envelope.data.result?.locations[0]?.parameters
        if (!params) return undefined
        return {
          heatIndexC: params.heat_index_celsius,
          relativeHumidityPct: params.relative_humidity_percent,
          wetBulbTempC: params.wet_bulb_temperature_celsius,
          airQuality: params.air_quality,
          solarIrradiance: params.solar_irradiance,
        }
      }
      await delay(intervalMs)
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Convenience wrapper: submit a job for one location and poll it to
 * completion.
 *
 * This is what the UI actually calls. It encapsulates the retry loop so no
 * component has to know the API is asynchronous, and encapsulates picking the
 * right AOI so no component has to know a location's polygon.
 */
export async function fetchZoneSnapshot(
  facilityId: string = FACILITIES[0].facilityId,
  locationId: string = FACILITIES[0].locations[0].locationId,
  dateTime: Date = new Date(),
  granularity: Granularity = 'hourly',
  {
    maxAttempts = USE_LIVE_API ? LIVE_POLL_MAX_ATTEMPTS : MOCK_POLL_MAX_ATTEMPTS,
    intervalMs = USE_LIVE_API ? LIVE_POLL_INTERVAL_MS : MOCK_POLL_INTERVAL_MS,
  } = {},
): Promise<Zone[]> {
  const location = getFacilityLocation(facilityId, locationId)
  const { activity_id } = await submitHeatmapRequest(location.aoi, dateTime, granularity, facilityId, locationId)

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const result = await pollHeatmapResult(activity_id, facilityId, locationId)
    if (result.status === 'completed') {
      if (!USE_LIVE_API) return result.zones

      // Live-only enrichment: env_params gives a per-zone humidity reading
      // for every zone now — confirmed against the real API, a heatmap
      // tile's properties never carry humidity (see the placeholder comment
      // above), so this is the only live humidity source for either zone
      // kind. It also returns the "official" heat index, which only matters
      // for outdoor zones: equipment zones have no `heatIndexSource` concept
      // and never run through `scoreWorkerRisk`, so an equipment zone's
      // `heat_index_celsius` is deliberately read and discarded — humidity
      // is the only field this call is worth making for them, purely for
      // display. Runs in parallel across every zone in the location; one
      // heatmap call already covered the whole facility above (Part 4.1),
      // so this per-zone env_params traffic is the only additional live call
      // this module generates.
      return await Promise.all(
        result.zones.map(async (zone) => {
          const env = await fetchEnvParams(zone.lat, zone.lon, zone.ambient_temp_c, dateTime)
          if (!env) return zone // keep the 0% placeholder — no fabricated fallback

          if (zone.kind === 'outdoor') {
            return { ...zone, humidity_pct: Math.round(env.relativeHumidityPct), liveHeatIndexC: env.heatIndexC }
          }
          // Equipment zone: humidity only, purely cosmetic display data —
          // env.heatIndexC is intentionally unused here. Same "no fabricated
          // fallback" rule as above if the humidity value itself is missing.
          return Number.isFinite(env.relativeHumidityPct)
            ? { ...zone, humidity_pct: Math.round(env.relativeHumidityPct) }
            : zone
        }),
      )
    }
    if (result.status === 'failed') {
      throw new Error(`Heatmap job ${activity_id} failed`)
    }
    await delay(intervalMs)
  }

  throw new Error(`Heatmap job ${activity_id} did not complete in time`)
}

/**
 * Historical ambient-temperature series for one zone at one location.
 *
 * Under the live API this becomes a series of heatmap jobs at past timestamps
 * (or the timeseries endpoint, if access includes it). The return shape is the
 * part that must stay stable.
 */
export async function fetchZoneHistory(
  facilityId: string,
  locationId: string,
  zoneId: string,
  hours = 8,
  endsAt: Date = new Date(),
): Promise<TempSample[]> {
  const location = getFacilityLocation(facilityId, locationId)
  const seed = location.zones.find((z) => z.zone_id === zoneId)
  if (!seed) throw new Error(`Unknown zone: ${zoneId} at ${facilityId}/${locationId}`)
  const profile = resolveClimateProfile(location.climateProfile)

  await delay(160)

  const samples: TempSample[] = []
  // Deterministic wobble keyed off the hour, so the historical curve is stable
  // across re-renders instead of redrawing differently every refresh.
  for (let i = hours; i >= 0; i -= 1) {
    const at = new Date(endsAt.getTime() - i * 60 * 60 * 1000)
    const wobble = Math.sin(at.getHours() * 2.7 + seed.lat) * 0.6
    const temp = clampTemp(seed.baseTempC + diurnalOffset(at, profile) + wobble)
    samples.push({
      t: at.getTime(),
      label: `${String(at.getHours()).padStart(2, '0')}:00`,
      ambient_temp_c: round1(temp),
    })
  }

  return samples
}
