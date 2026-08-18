import type { CriticalAlert } from '../hooks/useFacilityTelemetry'

interface CriticalEvacuationBannerProps {
  alerts: CriticalAlert[]
  onDismiss: (id: string) => void
}

/**
 * Full-width, impossible-to-miss banner surfaced the moment a zone's Heat
 * Risk Score crosses into the Critical tier (`heatRiskScore.ts`) — a step up
 * in urgency from `EscalationToasts`' stacking corner banners, which stay for
 * this app's routine severity escalations. Deliberately does NOT
 * auto-dismiss (see `CriticalAlert`'s doc comment): a supervisor has to
 * actively clear it, the same way a critical alarm on a real SOC console
 * would require acknowledgment rather than quietly timing out.
 *
 * Still follows the app-wide glyph+label accessibility rule — the ■ glyph
 * and "CRITICAL" text carry the state, not the red background alone — even
 * though this is the single most attention-grabbing surface in the app.
 */
export function CriticalEvacuationBanner({ alerts, onDismiss }: CriticalEvacuationBannerProps) {
  if (!alerts.length) return null

  return (
    <div className="flex flex-col gap-2 border-b-2 border-critical bg-critical/15 px-5 py-3">
      {alerts.map((alert) => (
        <div key={alert.id} className="flex items-start gap-3">
          <span aria-hidden="true" className="mt-0.5 text-[18px] text-critical">
            ■
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-[12px] font-bold tracking-[0.08em] text-critical uppercase">
                Critical — {alert.zoneName}
              </span>
              <span className="text-[10px] tracking-[0.06em] text-critical/80 uppercase">
                {alert.kind === 'equipment'
                  ? 'Uptime risk'
                  : alert.kind === 'office'
                    ? 'Facilities response'
                    : 'Evacuate now'}
              </span>
            </div>
            <p className="mt-0.5 text-[12px] leading-relaxed text-ink">{alert.message}</p>
          </div>
          <button
            type="button"
            onClick={() => onDismiss(alert.id)}
            className="shrink-0 rounded px-2.5 py-1 text-[10px] font-semibold tracking-[0.05em] text-critical uppercase ring-1 ring-critical/50 ring-inset transition-colors hover:bg-critical/20"
          >
            Dismiss
          </button>
        </div>
      ))}
    </div>
  )
}
