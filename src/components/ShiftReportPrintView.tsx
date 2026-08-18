import { summarizeImpact } from '../lib/businessImpact'
import type { ActionLog, ActionLogEntry } from '../hooks/useActionLog'
import type { Facility, FacilityLocation, Zone } from '../services/temperatureApi'

interface ShiftReportPrintViewProps {
  facility: Facility
  location: FacilityLocation
  actionLog: ActionLog
  zones: Zone[]
  generatedAt: Date
}

const TYPE_LABEL: Record<ActionLogEntry['type'], string> = {
  dispatch: 'Crew dispatched',
  acknowledge: 'Acknowledged',
  defer_maintenance: 'Maintenance deferred',
  intervention: 'Cooling intervention deployed',
  adaptation_planned: 'Structural adaptation planned',
  alert_sent: 'Alert sent',
  evacuation_notice: 'Evacuation notice issued',
  resolved: 'Resolved',
}

function formatUsd(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
}

/** Same chronological-numbering rule `ActionLogPanel` uses, so "Incident 2"
 *  means the same episode on screen and on the printed report. */
function numberIncidents(log: ActionLogEntry[]): Map<string, number> {
  const earliest = new Map<string, number>()
  for (const entry of log) {
    if (!entry.incidentId) continue
    const t = entry.timestamp.getTime()
    const prev = earliest.get(entry.incidentId)
    if (prev === undefined || t < prev) earliest.set(entry.incidentId, t)
  }
  const ordered = [...earliest.entries()].sort((a, b) => a[1] - b[1])
  return new Map(ordered.map(([id], i) => [id, i + 1]))
}

/**
 * The exportable shift report. Always mounted (see `App.tsx`), but invisible
 * on screen — `.print-only` in `index.css` only shows it inside
 * `@media print`, at which point `.no-print` on the live app shell hides
 * everything else. `window.print()` (wired to the "Export shift report"
 * button on `ActionLogPanel`) is all that's needed to trigger it; there's no
 * separate PDF-generation step, so what's on screen when you print is always
 * this session's real data, not a placeholder.
 *
 * Styled light/print-ready on purpose, independent of the dark console
 * tokens — this should read like something you'd hand to a manager.
 */
export function ShiftReportPrintView({ facility, location, actionLog, zones, generatedAt }: ShiftReportPrintViewProps) {
  const { log } = actionLog
  const impact = summarizeImpact(log, zones)
  const totalEscalations = log.filter((e) => e.type === 'alert_sent').length
  const resolvedCount = log.filter((e) => e.type === 'resolved').length
  const stillActiveCount = zones.filter((z) => actionLog.hasActiveAction(z.zone_id)).length
  const chronological = [...log].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
  const incidentNumbers = numberIncidents(log)

  return (
    <div className="print-only">
      <div className="mx-auto max-w-[800px] bg-white p-8 text-[#111]">
        <div className="border-b-2 border-[#111] pb-3">
          <div className="text-[10px] tracking-[0.14em] text-[#666] uppercase">ThermalOps — Shift Report</div>
          <h1 className="mt-1 text-[20px] font-semibold">
            {/* Single-location facilities currently name their one location
                the same as the facility itself (see temperatureApi.ts's seed
                data) — concatenating both would just repeat the name. */}
            {facility.name}
            {location.name !== facility.name ? ` — ${location.name}` : ''}
          </h1>
          <p className="text-[12px] text-[#444]">{location.locality}</p>
          <p className="text-[11px] text-[#666]">
            Generated {generatedAt.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' })}
          </p>
        </div>

        <h2 className="mt-5 text-[13px] font-semibold uppercase tracking-[0.08em]">Session summary</h2>
        <table className="mt-2 w-full border-collapse text-[12px]">
          <tbody>
            <tr className="border-b border-[#ddd]">
              <td className="py-1.5 pr-3 text-[#444]">Total escalations</td>
              <td className="py-1.5 text-right font-semibold">{totalEscalations}</td>
            </tr>
            <tr className="border-b border-[#ddd]">
              <td className="py-1.5 pr-3 text-[#444]">Resolved</td>
              <td className="py-1.5 text-right font-semibold">{resolvedCount}</td>
            </tr>
            <tr className="border-b border-[#ddd]">
              <td className="py-1.5 pr-3 text-[#444]">Still active</td>
              <td className="py-1.5 text-right font-semibold">{stillActiveCount}</td>
            </tr>
            <tr className="border-b border-[#ddd]">
              <td className="py-1.5 pr-3 text-[#444]">Estimated value protected</td>
              <td className="py-1.5 text-right font-semibold">{formatUsd(impact.totalValueProtected)}</td>
            </tr>
          </tbody>
        </table>
        <p className="mt-1.5 text-[10px] leading-relaxed text-[#777]">
          Estimated value protected is based on general industry reference figures (see ThermalOps' Business
          Impact panel), not facility-specific data. For illustrative purposes.
        </p>

        <h2 className="mt-5 text-[13px] font-semibold uppercase tracking-[0.08em]">Action log</h2>
        {chronological.length === 0 ? (
          <p className="mt-2 text-[12px] text-[#666]">No actions logged this session.</p>
        ) : (
          <table className="mt-2 w-full border-collapse text-[11px]">
            <thead>
              <tr className="border-b-2 border-[#111] text-left uppercase tracking-[0.04em] text-[#666]">
                <th className="py-1.5 pr-2 font-medium">Time</th>
                <th className="py-1.5 pr-2 font-medium">Zone</th>
                <th className="py-1.5 pr-2 font-medium">Type</th>
                <th className="py-1.5 pr-2 font-medium">Incident</th>
                <th className="py-1.5 pr-2 font-medium">Actor</th>
                <th className="py-1.5 font-medium">Note</th>
              </tr>
            </thead>
            <tbody>
              {chronological.map((entry) => {
                const incidentNumber = entry.incidentId ? incidentNumbers.get(entry.incidentId) : undefined
                return (
                  // A left rule on any entry that's part of a critical
                  // episode's incident grouping (see `incidentId` on
                  // `ActionLogEntry`) — same visual language as
                  // `ActionLogPanel`'s on-screen version, so the printed
                  // report groups an episode's escalation → evacuation
                  // notice → response → resolution the same way.
                  <tr
                    key={entry.id}
                    className={['border-b border-[#ddd] align-top', incidentNumber ? 'border-l-2 border-l-[#b32d2d]' : ''].join(' ')}
                  >
                    <td className="py-1.5 pr-2 whitespace-nowrap text-[#444]">
                      {entry.timestamp.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="py-1.5 pr-2 whitespace-nowrap">{entry.zoneName}</td>
                    <td className="py-1.5 pr-2 whitespace-nowrap">{TYPE_LABEL[entry.type]}</td>
                    <td className="py-1.5 pr-2 whitespace-nowrap text-[#b32d2d]">
                      {incidentNumber ? `#${incidentNumber}` : ''}
                    </td>
                    <td className="py-1.5 pr-2 whitespace-nowrap text-[#444]">{entry.actor}</td>
                    <td className="py-1.5 text-[#333]">{entry.note}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}

        <p className="mt-6 border-t border-[#ddd] pt-2 text-[10px] text-[#999]">
          Generated by ThermalOps · mock/demo data · not a record of real facility events.
        </p>
      </div>
    </div>
  )
}
