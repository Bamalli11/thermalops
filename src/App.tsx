import { useState } from 'react'
import { useFacilityTelemetry } from './hooks/useFacilityTelemetry'
import { usePortfolioTelemetry } from './hooks/usePortfolioTelemetry'
import { useManualZoneInputs } from './hooks/useManualZoneInputs'
import {
  createFacility,
  createLocation,
  FACILITIES,
  getFacility,
  getFacilityLocation,
  syncFacilityRegistry,
  toLocationInput,
  updateLocation,
  type Facility,
  type FacilityLocation,
  type NewFacilityInput,
  type NewLocationInput,
} from './services/temperatureApi'
import { Header, type DashboardView } from './components/Header'
import { FacilityMap } from './components/FacilityMap'
import { CoolingCard } from './components/CoolingCard'
import { WorkerSafetyCard } from './components/WorkerSafetyCard'
import { ActionLogPanel } from './components/ActionLogPanel'
import { BusinessImpactCard } from './components/BusinessImpactCard'
import { EscalationToasts } from './components/EscalationToasts'
import { CriticalEvacuationBanner } from './components/CriticalEvacuationBanner'
import { OfficeComfortCard } from './components/OfficeComfortCard'
import { SustainabilityCard } from './components/SustainabilityCard'
import { ShadeAdvisorCard } from './components/ShadeAdvisorCard'
import { PortfolioView } from './components/PortfolioView'
import { TrendAnalyticsView } from './components/TrendAnalyticsView'
import { ShiftReportPrintView } from './components/ShiftReportPrintView'
import { ResilienceScoreCard } from './components/ResilienceScoreCard'
import { ResilienceCertificatePrintView } from './components/ResilienceCertificatePrintView'
import { computeFacilityResilienceScore } from './lib/resilienceScore'
import { FacilityFormModal } from './components/FacilityFormModal'
import { EditFacilityNameModal } from './components/EditFacilityNameModal'

export default function App() {
  // The live, possibly-user-extended facilities list. `FACILITIES` (imported)
  // is only the static seed, used to initialize this.
  const [facilities, setFacilities] = useState<Facility[]>(FACILITIES)
  // Keeps the module-level registry mirror in `temperatureApi.ts` current
  // *before* any hook below (or anything they call, including forecastModel's
  // lazy per-zone training) reads it this render. See `syncFacilityRegistry`'s
  // own doc comment for why this can't just be a prop threaded everywhere.
  syncFacilityRegistry(facilities)

  const [view, setView] = useState<DashboardView>('facility')
  const [facilityId, setFacilityId] = useState(FACILITIES[0].facilityId)
  const [locationId, setLocationId] = useState(FACILITIES[0].locations[0].locationId)
  // Which of the five facility/location forms is open, if any — a
  // discriminated union rather than a bare mode string because every mode
  // but 'add-facility' needs to know *which* facility (and, for
  // 'edit-location', which location) it's acting on.
  const [activeForm, setActiveForm] = useState<
    | { mode: 'add-facility' }
    | { mode: 'add-location'; facility: Facility }
    | { mode: 'edit-facility'; facility: Facility }
    | { mode: 'edit-location'; facility: Facility; location: FacilityLocation }
    | null
  >(null)
  // Timestamp stamped onto the shift report the moment it's exported, not
  // just "now" recomputed on every render — a report should say when it was
  // generated, not silently drift to whatever time the browser last painted.
  const [reportGeneratedAt, setReportGeneratedAt] = useState(() => new Date())
  // Which of the two print-only views is currently mounted — `index.css`'s
  // `.print-only`/`.no-print` rules assume exactly one such view exists in
  // the DOM at print time, so the shift report and the Resilience
  // Certificate (two distinct exports, see `handleExportReport` /
  // `handleExportCertificate`) are rendered as alternatives, never both at
  // once, rather than each getting its own always-mounted `.print-only`
  // element the way the single shift report used to be the only one of.
  const [printTarget, setPrintTarget] = useState<'report' | 'certificate'>('report')

  const facility = getFacility(facilityId)
  const location = getFacilityLocation(facilityId, locationId)

  const {
    zones,
    risk,
    history,
    historyZoneName,
    historyZoneId,
    initialLoading,
    refreshing,
    error,
    lastUpdated,
    actionLog,
    toasts,
    dismissToast,
    criticalAlerts,
    dismissCriticalAlert,
  } = useFacilityTelemetry(facilityId, locationId)

  // Portfolio telemetry runs continuously regardless of which view is on
  // screen, so all sites keep drifting independently and the portfolio view
  // never opens to a stale first reading.
  const portfolio = usePortfolioTelemetry(facilities)

  // Facility-manager-reported per-zone context (server load %, occupancy) —
  // feeds the Heat Risk Score (heatRiskScore.ts) when set. Deliberately not
  // scoped to (facilityId, locationId) the way `actionLog` is: zone ids are
  // globally unique, so a plain zone-id-keyed map needs no reset-on-switch
  // logic (see `useManualZoneInputs`'s own doc comment).
  const manualInputs = useManualZoneInputs()

  // Shared by the map's marker click and the ranked list's "View facility"
  // button — both just switch back to the single-facility view for that site.
  const selectLocation = (nextFacilityId: string, nextLocationId: string) => {
    setFacilityId(nextFacilityId)
    setLocationId(nextLocationId)
    setView('facility')
  }

  function handleCreateFacility(input: NewFacilityInput) {
    const created = createFacility(input, facilities)
    setFacilities((prev) => [...prev, created])
    setFacilityId(created.facilityId)
    // Switches to the first of however many locations were submitted at
    // once (Part 2) — the location switcher (Header) appears on its own
    // once `created.locations.length > 1`, same as if they'd been added one
    // at a time via "+ location".
    setLocationId(created.locations[0].locationId)
    setView('facility')
    setActiveForm(null)
  }

  function handleCreateLocation(targetFacility: Facility, input: NewLocationInput) {
    const created = createLocation(targetFacility, input, facilities)
    setFacilities((prev) =>
      prev.map((f) =>
        f.facilityId === targetFacility.facilityId ? { ...f, locations: [...f.locations, created] } : f,
      ),
    )
    setLocationId(created.locationId)
    setActiveForm(null)
  }

  function handleUpdateLocation(targetFacility: Facility, targetLocation: FacilityLocation, input: NewLocationInput) {
    const { location: updated, removedZoneIds } = updateLocation(targetFacility, targetLocation, input, facilities)
    setFacilities((prev) =>
      prev.map((f) =>
        f.facilityId !== targetFacility.facilityId
          ? f
          : { ...f, locations: f.locations.map((l) => (l.locationId === targetLocation.locationId ? updated : l)) },
      ),
    )
    // Drop any action-log entries tied to a zone this edit just removed —
    // only meaningful when the edited location is the one currently on
    // screen, since `useActionLog` is scoped to (facilityId, locationId) and
    // never holds entries for any other location in the first place (see
    // that hook's own doc comment).
    if (
      removedZoneIds.length &&
      targetFacility.facilityId === facilityId &&
      targetLocation.locationId === locationId
    ) {
      actionLog.pruneZones(new Set(removedZoneIds))
    }
    setActiveForm(null)
  }

  function handleRenameFacility(targetFacility: Facility, name: string) {
    setFacilities((prev) => prev.map((f) => (f.facilityId === targetFacility.facilityId ? { ...f, name } : f)))
    setActiveForm(null)
  }

  // Stamps the report with the current moment, switches the mounted print
  // view to the shift report, then hands off to the browser's print dialog
  // once that's actually committed to the DOM.
  function handleExportReport() {
    setPrintTarget('report')
    setReportGeneratedAt(new Date())
    requestAnimationFrame(() => window.print())
  }

  function handleExportCertificate() {
    setPrintTarget('certificate')
    setReportGeneratedAt(new Date())
    requestAnimationFrame(() => window.print())
  }

  return (
    <>
      {/* `no-print`: hidden entirely for the shift-report print output, which
          renders from `ShiftReportPrintView` below instead. See index.css. */}
      <div className="no-print flex h-full flex-col bg-plane">
        <Header
          facility={facility}
          location={location}
          onLocationChange={setLocationId}
          onAddLocation={() => setActiveForm({ mode: 'add-location', facility })}
          onEditFacility={() => setActiveForm({ mode: 'edit-facility', facility })}
          onEditLocation={() => setActiveForm({ mode: 'edit-location', facility, location })}
          facilityCount={facilities.length}
          risk={risk}
          zones={zones}
          manualInputs={manualInputs}
          lastUpdated={lastUpdated}
          refreshing={refreshing}
          error={error}
          view={view}
          onViewChange={setView}
        />
        {view !== 'portfolio' && <EscalationToasts toasts={toasts} onDismiss={dismissToast} />}
        {view !== 'portfolio' && (
          <CriticalEvacuationBanner alerts={criticalAlerts} onDismiss={dismissCriticalAlert} />
        )}

        {view !== 'portfolio' && error && (
          <div className="border-b border-critical/30 bg-critical/10 px-5 py-2 text-[11px] text-critical">
            <span aria-hidden="true" className="mr-1.5 text-[8px]">
              ■
            </span>
            Telemetry error — {error}. Showing last known good readings.
          </div>
        )}

        {/* Below `lg` the panels stack and the page scrolls; at `lg` and up
            the dashboard is a fixed-height console that never scrolls as a whole. */}
        <main className="min-h-0 flex-1 overflow-y-auto p-3 lg:overflow-hidden">
          {view === 'portfolio' ? (
            <PortfolioView
              summaries={portfolio.summaries}
              onSelectLocation={selectLocation}
              onAddFacility={() => setActiveForm({ mode: 'add-facility' })}
              onEditFacility={(f) => setActiveForm({ mode: 'edit-facility', facility: f })}
            />
          ) : view === 'trends' ? (
            <TrendAnalyticsView facility={facility} location={location} facilities={facilities} actionLog={actionLog} />
          ) : initialLoading ? (
            <div className="flex h-full items-center justify-center text-[12px] text-ink-muted">
              Submitting heatmap job to temperature API…
            </div>
          ) : (
            <div
              /* Hold the previous render at reduced opacity while refreshing —
                 clearing to a skeleton would read as a dropped sensor feed. */
              className={[
                'grid min-h-0 gap-3 transition-opacity duration-200 lg:h-full',
                'grid-cols-1 lg:grid-cols-[minmax(0,1.35fr)_minmax(430px,1fr)]',
                refreshing ? 'opacity-95' : 'opacity-100',
              ].join(' ')}
            >
              <FacilityMap location={location} zones={zones} />

              <div className="flex min-h-0 flex-col gap-3 lg:overflow-y-auto lg:pr-0.5">
                <CoolingCard
                  risks={risk?.cooling ?? []}
                  history={history}
                  historyZoneName={historyZoneName}
                  historyZoneId={historyZoneId}
                  actionLog={actionLog}
                  manualInputs={manualInputs}
                />
                <SustainabilityCard
                  risks={risk?.cooling ?? []}
                  history={history}
                  historyZoneId={historyZoneId}
                  actionLog={actionLog}
                />
                <WorkerSafetyCard
                  risks={risk?.workers ?? []}
                  allZones={zones}
                  actionLog={actionLog}
                  manualInputs={manualInputs}
                />
                {/* Manually-triggered, live-mode-only — see ShadeAdvisorCard's
                    own doc comment. Sits right after Worker Safety since it's
                    the same outdoor-zone audience, offering a structural
                    (rather than episode-by-episode) answer to the same
                    heat-exposure problem. */}
                <ShadeAdvisorCard risks={risk?.workers ?? []} actionLog={actionLog} />
                {/* Understated on purpose — an additional capability, not a
                    third pillar competing with Cooling/Worker Safety above.
                    Renders nothing when this location has no office zones. */}
                <OfficeComfortCard risks={risk?.offices ?? []} actionLog={actionLog} />
                <ActionLogPanel log={actionLog.log} onExportReport={handleExportReport} />
                <BusinessImpactCard log={actionLog.log} zones={zones} />
                <ResilienceScoreCard
                  facility={facility}
                  actionLog={actionLog}
                  onExportCertificate={handleExportCertificate}
                />
              </div>
            </div>
          )}
        </main>

        {activeForm?.mode === 'add-facility' && (
          <FacilityFormModal
            mode="add-facility"
            onSubmit={(input) => handleCreateFacility(input as NewFacilityInput)}
            onClose={() => setActiveForm(null)}
          />
        )}
        {activeForm?.mode === 'add-location' && (
          <FacilityFormModal
            mode="add-location"
            targetFacilityName={activeForm.facility.name}
            onSubmit={(input) => handleCreateLocation(activeForm.facility, input as NewLocationInput)}
            onClose={() => setActiveForm(null)}
          />
        )}
        {activeForm?.mode === 'edit-location' && (
          <FacilityFormModal
            mode="edit-location"
            targetFacilityName={activeForm.facility.name}
            initialLocation={toLocationInput(activeForm.location)}
            onSubmit={(input) =>
              handleUpdateLocation(activeForm.facility, activeForm.location, input as NewLocationInput)
            }
            onClose={() => setActiveForm(null)}
          />
        )}
        {activeForm?.mode === 'edit-facility' && (
          <EditFacilityNameModal
            facility={activeForm.facility}
            onSubmit={(name) => handleRenameFacility(activeForm.facility, name)}
            onClose={() => setActiveForm(null)}
          />
        )}
      </div>

      {printTarget === 'report' ? (
        <ShiftReportPrintView
          facility={facility}
          location={location}
          actionLog={actionLog}
          zones={zones}
          generatedAt={reportGeneratedAt}
        />
      ) : (
        <ResilienceCertificatePrintView
          facility={facility}
          location={location}
          breakdown={computeFacilityResilienceScore(facility, actionLog.log)}
          generatedAt={reportGeneratedAt}
        />
      )}
    </>
  )
}
