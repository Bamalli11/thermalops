import type { ActionLogEntry, ActionType } from '../hooks/useActionLog'

/**
 * Per-type icon + label. Deliberately rendered in neutral ink rather than a
 * status hue — an entry's *type* isn't a severity signal (an acknowledgement
 * of a caution zone and a dispatch to a danger zone aren't "different
 * severities"), so identity here comes from the glyph shape and the label
 * text, the same rule the rest of the app applies to status.
 */
const TYPE_META: Record<ActionType, { glyph: string; label: string }> = {
  dispatch: { glyph: '➤', label: 'Crew dispatched' },
  acknowledge: { glyph: '✓', label: 'Acknowledged' },
  defer_maintenance: { glyph: '‖', label: 'Maintenance deferred' },
  intervention: { glyph: '❄', label: 'Cooling intervention deployed' },
  // A permanent structural decision, not an episode response — a distinct
  // glyph (building-like) so it reads as "capital planning" at a glance
  // among the episode-response entries around it.
  adaptation_planned: { glyph: '▦', label: 'Structural adaptation planned' },
  alert_sent: { glyph: '◆', label: 'Alert sent' },
  // The critical-episode marker — see `incidentId` on `ActionLogEntry`.
  // Distinct glyph from `alert_sent`'s plain diamond: this specifically
  // opens an incident grouping, not just another notification.
  evacuation_notice: { glyph: '⚑', label: 'Evacuation notice issued' },
  // Check-in-circle style, deliberately distinct from acknowledge's plain
  // checkmark — this closes an episode out, rather than just noting it.
  resolved: { glyph: '☑', label: 'Resolved' },
}

function timeLabel(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
}

/**
 * Assigns each distinct `incidentId` seen in `log` a stable, chronological
 * display number ("Incident 1", "Incident 2", …) — by the earliest entry
 * timestamp carrying that id, not by id string order (incident ids embed a
 * zone id of varying length, so they don't sort chronologically as strings).
 */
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

interface ActionLogPanelProps {
  log: ActionLogEntry[]
  /** Triggers the printable shift report (see `ShiftReportPrintView`) — kept
   *  optional so this panel doesn't require a wiring change everywhere it's
   *  used, but the facility detail view always supplies it. */
  onExportReport?: () => void
}

/**
 * Compact, scrollable record of everything logged this session — manual
 * dispatches/acknowledgements/deferrals from the two risk cards, and the
 * automatic escalation alerts from `useFacilityTelemetry`, newest first.
 */
export function ActionLogPanel({ log, onExportReport }: ActionLogPanelProps) {
  // Incident numbers for the grouping strip below — cheap to recompute every
  // render (a session's log realistically stays in the tens-to-low-hundreds
  // of entries), so no memoization needed.
  const incidentNumbers = numberIncidents(log)

  return (
    <section className="flex flex-col rounded-md border border-hairline bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
        <div>
          <h2 className="text-[11px] font-semibold tracking-[0.11em] text-ink uppercase">
            Action log
          </h2>
          <p className="text-[11px] text-ink-muted">Dispatches, acknowledgements &amp; alerts this session</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {log.length > 0 && (
            <span className="tnum rounded bg-white/5 px-2 py-0.5 text-[10px] text-ink-2 ring-1 ring-hairline ring-inset">
              {log.length}
            </span>
          )}
          {onExportReport && (
            <button
              type="button"
              onClick={onExportReport}
              className="rounded px-2.5 py-1 text-[10px] font-semibold tracking-[0.04em] uppercase text-ink-2 ring-1 ring-white/15 ring-inset transition-colors hover:bg-white/10 hover:text-ink"
            >
              Export shift report
            </button>
          )}
        </div>
      </div>

      {log.length === 0 ? (
        <p className="px-4 py-6 text-center text-[11px] text-ink-muted">
          No actions logged yet. Dispatches, acknowledgements, and system alerts will appear here.
        </p>
      ) : (
        <ul className="max-h-[280px] divide-y divide-hairline overflow-y-auto">
          {log.map((entry) => {
            const meta = TYPE_META[entry.type]
            const incidentNumber = entry.incidentId ? incidentNumbers.get(entry.incidentId) : undefined
            return (
              <li
                key={entry.id}
                className={[
                  'flex items-start gap-2.5 px-4 py-2.5',
                  // A critical episode's full lifecycle (evacuation notice →
                  // response actions → resolution) reads as one connected
                  // group via this left rule, rather than scattered entries —
                  // see `incidentId` on `ActionLogEntry`.
                  incidentNumber ? 'border-l-2 border-critical/50 bg-critical/[0.03]' : '',
                ].join(' ')}
              >
                <span
                  aria-hidden="true"
                  className="mt-0.5 w-4 shrink-0 text-center text-[11px] text-ink-muted"
                >
                  {meta.glyph}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-medium text-ink">
                      {meta.label}
                      {incidentNumber && (
                        <span className="rounded bg-critical/15 px-1 py-0.5 text-[8px] font-semibold tracking-[0.05em] text-critical uppercase ring-1 ring-critical/40 ring-inset">
                          Incident {incidentNumber}
                        </span>
                      )}
                    </span>
                    <span className="tnum shrink-0 text-[10px] text-ink-muted">
                      {timeLabel(entry.timestamp)}
                    </span>
                  </div>
                  <div className="text-[10px] text-ink-muted">
                    {entry.zoneName} · {entry.actor}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-ink-2">{entry.note}</p>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
