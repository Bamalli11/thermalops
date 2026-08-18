# ThermalOps

Thermal risk console for a portfolio of industrial facilities — currently
**Ocotillo Fab & Yard Complex** (Chandler, Arizona), **Bayou Ship Channel
Terminal** (Pasadena, Texas, fictional), and **Sonoran Ridge Logistics
Center** (Goodyear, Arizona, fictional). Single-facility detail view for
whichever site is selected, plus a Global Portfolio view across all three.

Built for the FortyGuard Hackathon '26, Industrial & Enterprise track.

## The problem

A facility manager running a site with both a server room and outdoor crews is
watching two unrelated systems: a BMS that knows about chiller load, and
(usually) nothing at all that knows about worker heat stress. Neither one
answers the question that actually matters on a 45 °C afternoon:

> Is my equipment safe, and are my people safe, right now?

ThermalOps answers both from a single ambient-temperature feed, and rolls them
into one headline status.

## Why this is a city resilience tool

Industrial parks, refineries, and logistics campuses aren't peripheral to a
city's climate resilience — they're load-bearing pieces of it: the power,
fuel, and goods a city runs on all move through sites exactly like the three
in this portfolio. City-scale heat resilience isn't a separate thing planned
at city hall and layered on top; it's built bottom-up, facility by facility —
a city's ability to keep functioning through extreme heat is the sum of how
well its individual sites keep their equipment running and their people safe.
Get that right at enough facilities and you've gotten it right for the city.

## Running it

```bash
npm install
npm run dev      # http://localhost:5173
```

`npm run build` typechecks and produces a production bundle. `npm run lint`
runs oxlint.

## Architecture

```
src/
  services/temperatureApi.ts     FortyGuard client (mock + live paths), FACILITIES
  lib/riskScoring.ts             Both risk models + facility roll-up
  lib/shiftPlanner.ts            Forecast-driven shift planning
  lib/forecastModel.ts           Trained per-zone forecast model (see Predictive model)
  lib/businessImpact.ts          Dollar-value estimation from the action log (see Business impact)
  lib/incidentHistory.ts         Synthetic week of escalations, for Trend Analytics
  lib/coolingInterventions.ts    Per-episode physical cooling suggestions (reactive)
  lib/adaptationRecommendations.ts  Structural fixes for chronic zones (see Two kinds of climate response)
  lib/resolutionRegistry.ts      Session-wide "is this zone resolved" signal, survives navigation
  hooks/useActionLog.ts          Action/response log, resolution tracking — one location
  hooks/useFacilityTelemetry.ts  Polling, roll-up, refresh state — one location
  hooks/usePortfolioTelemetry.ts Polling for every facility/location, for the portfolio view
  components/                    Header, FacilityMap, PortfolioMap, PortfolioView,
                                 FacilityFormModal, CoolingCard, WorkerSafetyCard,
                                 BusinessImpactCard, TrendAnalyticsView, ShiftReportPrintView,
                                 TempTrendChart, StatusBadge
```

### Data layer

`temperatureApi.ts` mirrors FortyGuard's async job pattern rather than pretending
the API is synchronous:

| Function | Mirrors |
|---|---|
| `submitHeatmapRequest(aoi, dateTime, granularity, facilityId?, locationId?)` | `POST /temperature/heatmap` → `activity_id` |
| `pollHeatmapResult(activityId, facilityId?, locationId?)` | `GET /temperature/heatmap/{id}` → `processing` \| `completed` |
| `fetchZoneSnapshot(facilityId, locationId, ...)` | convenience wrapper that submits and polls to completion |
| `fetchZoneHistory(facilityId, locationId, zoneId, hours)` | historical series for the trend chart |

`facilityId`/`locationId` are mock-only additions — they just tell the
generator which site's zones to resolve against (and, on the live path, which
local zone table to join tile roles from); the request body sent to
FortyGuard itself is unchanged.

Each **location** (`FacilityLocation`, nested under a `Facility` in
`FACILITIES`) carries its own AOI — a ~1 km box around the site, stored
`[lon, lat]` to match the API (converted to Leaflet's `[lat, lon]` at the map
boundary only) — and a `climateProfile` (`'dry'` | `'humid'`) resolving to a
`ClimateProfile`: diurnal swing amplitude/phase and a humidity
floor/ceiling/inverse-temperature coefficient. That's what lets a dry desert
site's swing and a flatter, more humid one drift believably from the same
generator code, whichever facility they belong to.

Mock readings drift on a **mean-reverting random walk** layered on a diurnal
curve, so successive polls move smoothly instead of resampling independently —
a jittery feed would make the status badges flicker between states, which is the
one thing an operations console must not do. Every zone across every location
drifts independently (the walk state is keyed by zone id, which is unique
across the whole portfolio, seed and user-added alike).

### Going live on Aug 18

```bash
cp .env.example .env.local   # fill in VITE_FG_BASE_URL and VITE_FG_API_KEY
```

That's the whole migration. When both variables are present, `USE_LIVE_API`
flips true and the two exported functions issue real `fetch` calls with the
`api-key` header — that code is already written and sits alongside the mock
path. No call sites change, because nothing outside `temperatureApi.ts` knows
the difference.

## Facilities

| Site | Locality | Real site? |
|---|---|---|
| Ocotillo Fab & Yard Complex | Chandler, Arizona | Yes — see disclaimer below |
| Bayou Ship Channel Terminal | Pasadena, Texas | No — invented for this demo |
| Sonoran Ridge Logistics Center | Goodyear, Arizona | No — invented for this demo |

**Ocotillo Fab & Yard Complex** names a real area (Intel's Ocotillo Campus,
Chandler AZ) and its real coordinates for a plausible facility setting.

**Bayou Ship Channel Terminal** is entirely fictional — a plausible Gulf
Coast petrochemical/refining terminal invented for the demo, sited in the
real Houston Ship Channel industrial corridor near Pasadena/Deer Park, TX
(29.7300, -95.1300) but not based on any real company or facility there;
that corridor has several real refineries, so a fictional name and operator
avoid reading as any specific one of them — the same reasoning behind
Sonoran Ridge below. A real, non-U.S. site sat here originally, but
FortyGuard's live Temperature API is U.S.-only, so it was swapped for a
fictional U.S. site that will actually resolve once that API is wired in.
Gulf Coast humidity is genuinely comparable to what the original site had,
so the climate profile — and the climate-contrast story it tells against the
dry-heat Arizona sites — carried over unchanged.

**Sonoran Ridge Logistics Center** is entirely fictional — a plausible AZ
logistics site invented for the demo, not based on any real company or
location.

## Managing facilities

A **facility** (`Facility` in `temperatureApi.ts`) is a company/site-group
that can own more than one physical **location** (`FacilityLocation`) — each
with its own AOI, climate profile, and zones. All three seed facilities above
currently have exactly one location apiece; nothing about the single-facility
view changes for them.

- **Portfolio view → "+ Add facility"** opens a form for a brand-new facility
  and its first location: name, locality, latitude/longitude, a Dry
  heat/Humid heat toggle (reusing the same two `ClimateProfile`s Ocotillo and
  Bayou Ship Channel Terminal already established — there's no third profile
  system), and a fixed "Standard" zone template (1 equipment + 3 outdoor
  zone, seeded from the chosen climate). Submitting switches straight to the
  new facility so you can see it drifting immediately.
- **Facility detail header → "+ location"** opens the same form, minus the
  facility name field, and adds the new location under whichever facility is
  currently selected. Once a facility has more than one location, a small
  dropdown next to its name switches between them — map, cards, and action
  log all follow. A single-location facility never shows that dropdown.
- **Portfolio roll-up is by facility, not by location** — a facility's
  severity badge and map marker reflect the worst of *all* its locations, and
  a multi-location row shows a location count instead of one locality.
  Clicking it (row or marker) lands on that facility's currently-worst
  location.
- **Additions are session-only.** Everything above is plain React state in
  `App.tsx` (`facilities`) — there's no backend in this build to persist to,
  so a page reload goes back to the three seed facilities. The Add
  Facility/location forms say this explicitly.

## Risk models

**Cooling load** (equipment zones) — thresholds at 38 °C (elevated) and 42 °C
(uptime risk). Estimated load increase vs a 25 °C design baseline is
`3.6 %/°C` linear, plus a quadratic term above 38 °C for compressor efficiency
falling off as condenser approach temperature narrows. Demo-grade
approximation, not a substitute for the chiller's own performance curve.

**Worker heat stress** (outdoor zones) — full **NWS Rothfusz regression** heat
index including the low-humidity correction. That correction is not optional
here: Chandler runs 15–30 % RH, and omitting it overstates apparent temperature
by several degrees. Bands follow NWS/OSHA — caution at 32.2 °C (90 °F), danger
at 39.4 °C (103 °F) — and each zone carries work/rest guidance plus a
plain-language action for the supervisor.

**Roll-up** — worst severity across both modules, and the header names the zone
driving it. "Critical" alone doesn't tell an operator where to look.

## Predictive model

The shift planner's forecast (`lib/shiftPlanner.ts` → "projected safe to
resume by ~HH:MM") used to project forward with a hand-written diurnal cosine
formula. It now uses a real, if deliberately small, **fitted statistical
model** — `lib/forecastModel.ts`.

Be precise about what that means: this is **ordinary least-squares linear
regression**, not a neural network or any deep-learning model. It predicts a
zone's ambient temperature from two cyclical time-of-day features —
`sin(2π·hour/24)` and `cos(2π·hour/24)`, the standard way to encode
"time of day" for a linear model so 23:00 and 00:00 sit next to each other
instead of on opposite ends of a broken 0–23 scale — plus a bias term. Per
zone, it generates a 72-hour synthetic "training set" (reusing the same
diurnal-plus-noise generation approach the mock feed already uses, not the
model itself — training a model on its own output would be circular and
would trivially "fit" perfectly) and solves the 3-coefficient normal
equations directly, by hand, via Gaussian elimination — no ML library needed
for a system this small.

What makes this a genuine fit rather than a dressed-up formula: the
coefficients are *derived from data*, not hand-picked, and each zone's model
logs its own fitted `bias / sin / cos` coefficients and R² (the fraction of
training-set variance the fit explains) to the console the first time it's
trained, so the fit is inspectable rather than asserted. Training happens
once per zone, lazily on first forecast request, and is cached — not redone
every render. Under the live API, the synthetic training set becomes real
historical readings and nothing else in this module has to change.

`forecastZoneWindow` anchors the projection to the zone's *current* reading
and moves it by the model's predicted delta between now and the future
timestamp (not the model's raw absolute prediction) — the same anchoring the
old formula-based version used, so the projected curve stays continuous with
the live feed even though the model itself was fit on synthetic history.
Everything downstream — the humidity relationship, the NWS heat-index
calculation, the caution/danger threshold check — is unchanged.

## Business impact, trends & shift reports

Three additions aimed squarely at the "Industrial & Enterprise" track's actual
question — not just "does it detect heat," but "does it save money and does
it leave a paper trail."

**Business impact** (`lib/businessImpact.ts`, `BusinessImpactCard`) turns
resolved episodes into an estimated dollar value protected. Every figure it's
built from is a labeled, general industry reference number (a conservative
downtime-cost-per-hour placeholder, a conservative average heat-incident cost
placeholder — see the comments on each constant for exactly how rough they
are), scaled down by a stated 20% risk-adjustment factor rather than claiming
the full reference cost was "saved." An `alert_sent` with no follow-up action
carries no dollar value on its own — the estimate comes from what was *done*
in response, and the card also counts episodes that resolved with no operator
action at all, so it's honest about the tool's floor value (catching things)
versus its upside (someone acting on them). The fine print — "based on
general industry reference figures, not facility-specific data" — is
deliberately as visible as the headline number.

**Trend analytics** (`lib/incidentHistory.ts`, `TrendAnalyticsView`, reachable
from its own **Trends** tab in the header) simulates a plausible week of
escalations per zone by walking the same diurnal-plus-noise generator and the
same severity thresholds (`riskScoring.ts`'s `zoneSeverity`) the live
dashboard already uses — an "incident" here is a real threshold crossing
under the real model, just simulated across a week instead of read off live
polls. Shows escalations/day, average time-to-resolution, and a breakdown of
how each episode was closed (dispatched, acknowledged, deferred, or
auto-resolved with no action).

**Exportable shift report** (`ShiftReportPrintView`, "Export shift report" on
the Action Log panel) uses `window.print()` with a dedicated print
stylesheet rather than a PDF library — `.print-only`/`.no-print` in
`index.css` swap which tree is visible under `@media print`. The report
markup is mounted in the DOM at all times, fed the same live session state
(action log, current zones) everything else on screen uses, so what prints is
always this session's real data: facility/location, a generated timestamp,
session totals (escalations, resolved vs. still active, estimated value
protected), and the full chronological action log as a table. Styled light
and print-ready on purpose, independent of the dark console tokens.

## Two kinds of climate response

Everything above this section is **reactive adaptation**: responding well to
a heat episode already happening — dispatch a crew, deploy a portable
misting fan, resolve the incident, log what it was worth. That's necessary,
but it's also the ceiling of what most heat-monitoring tools do. It never
asks why the same zone keeps needing a response.

**Structural adaptation** (`lib/adaptationRecommendations.ts`, the
**Adaptation recommendations** section on the **Trends** tab) is the other
half: instead of reacting to each escalation, it reads the pattern *across*
the simulated week already built for Trend Analytics (`lib/incidentHistory.ts`
— reused, not regenerated) and asks whether a zone escalates often enough to
be structural rather than incidental. "Chronic" means escalating on more
than half the observed days. For a zone that crosses that bar, it recommends
a fixed infrastructure fix — a permanent shade structure, a fixed misting
system, reflective surfacing, added tree canopy — instead of another
per-episode response, with a cost range, a conservative projected reduction
in escalation *rate* (a range, e.g. "~40–60% fewer escalations," never a
fabricated single number), and a rough payback estimate built on the same
reference incident cost `lib/businessImpact.ts` already uses elsewhere. A
"Mark planned" action logs the decision, and — deliberately — that shows up
as its own **adaptation investment** line in the Business Impact card,
separate from the resolved-incident dollar total: one is money already
protected by responding, the other is capital proposed to need less
responding in the first place, and conflating them would misrepresent both.

The pitch in one line: **a city's heat resilience isn't just how fast its
facilities respond to heat — it's how well they stop needing to.**

## Design notes

Dark, dense, SOC-console language. Colour is reserved for status; everything
else is a step of neutral.

The status ramp was checked with a palette validator rather than eyeballed, and
it confirmed what any red/green scheme runs into: **red and green sit only
ΔE 4.1 apart under deuteranopia.** So status is never encoded as colour alone —
every badge, map marker, tooltip, and table row ships a glyph and a text label
next to the hue. The map markers also carry their zone name and reading inline,
so identifying a zone never requires a click.

Other deliberate choices:

- One series on the trend chart, so there is **no legend box** — the card title
  names what is plotted. The only dashed strokes are the two cooling
  thresholds, so dashing reads as "threshold" rather than decorating the grid.
- Y-axis ticks snap to even degrees; auto-scaling produced 34/37/40/44, which
  reads as noise.
- The chart has a **table-view twin**, so no value is reachable only by hover.
- Refreshes hold the previous render rather than clearing to a skeleton. On an
  operations console a flicker to empty reads as "sensor lost", which is a much
  louder signal than "we are fetching".

## Known gaps

- **Mock data only.** Every reading is generated client-side. The wiring for
  real data is written but has never run against the live service.
- **The Loading Dock is modelled as a shaded/covered zone** and so runs below
  the 35–46 °C open-yard band. This is deliberate: at 35 °C / 20 % RH the NWS
  heat index is already 33 °C, which is the caution band — so with a hard 35 °C
  floor across every zone, "safe" would be physically unreachable for any
  outdoor zone and the green state would never appear. Shading is the real
  reason a Phoenix facility has a green outdoor zone at all.
- Cooling-load percentages are a rule-of-thumb model, not plant telemetry.
- Three seed facilities, 3–4 zones per location; facilities/locations added
  via the UI are session-only (see **Managing facilities**). No auth, no
  persistence, no alerting backend.
- The forecast model (see **Predictive model** above) is fit on a synthetic
  training set, not real historical readings — the regression machinery is
  real, the data it's trained on today is not.
