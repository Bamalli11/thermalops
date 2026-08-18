import { useEffect } from 'react'
import { SEVERITY_META } from '../lib/riskScoring'
import type { EscalationToast } from '../hooks/useFacilityTelemetry'

/** Brief — long enough to read a one-sentence alert, short enough to not
 *  accumulate into a wall of stale banners on a console left open all shift. */
const AUTO_DISMISS_MS = 6000

interface EscalationToastsProps {
  toasts: EscalationToast[]
  onDismiss: (id: string) => void
}

/**
 * Top-right, stacking escalation banners — fired the moment a zone's severity
 * gets worse (see `useFacilityTelemetry`). Each is also logged to the action
 * log, so a toast missed in the moment is never the only record of it.
 */
export function EscalationToasts({ toasts, onDismiss }: EscalationToastsProps) {
  if (!toasts.length) return null

  return (
    // z-[1100]: Leaflet's own panes/controls climb as high as z-index 1000
    // (see .leaflet-top/.leaflet-control in leaflet's stylesheet), which sits
    // right over the map these toasts float above — Tailwind's highest
    // default step (z-50) isn't enough to clear that.
    <div className="pointer-events-none fixed top-16 right-3 z-[1100] flex w-[min(360px,calc(100vw-24px))] flex-col gap-2">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  )
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: EscalationToast
  onDismiss: (id: string) => void
}) {
  useEffect(() => {
    const id = setTimeout(() => onDismiss(toast.id), AUTO_DISMISS_MS)
    return () => clearTimeout(id)
  }, [toast.id, onDismiss])

  const { hex, glyph } = SEVERITY_META[toast.severity]

  return (
    <div
      role="alert"
      className="toast-item pointer-events-auto rounded border bg-surface px-3 py-2.5 shadow-lg"
      style={{ borderColor: `${hex}66`, boxShadow: '0 8px 24px rgba(0,0,0,.5)' }}
    >
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-0.5 text-[10px]" style={{ color: hex }}>
          {glyph}
        </span>
        <div className="min-w-0 flex-1">
          <div
            className="text-[10px] font-semibold tracking-[0.09em] uppercase"
            style={{ color: hex }}
          >
            Escalation — {toast.zoneName}
          </div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-2">{toast.message}</p>
        </div>
        <button
          type="button"
          onClick={() => onDismiss(toast.id)}
          aria-label="Dismiss"
          className="shrink-0 text-[11px] text-ink-muted hover:text-ink"
        >
          ✕
        </button>
      </div>
    </div>
  )
}
