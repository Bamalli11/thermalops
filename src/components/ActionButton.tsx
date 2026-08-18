interface ActionButtonProps {
  /** Shown before the action has been logged for this zone. */
  label: string
  /** Shown, disabled, after the action has been logged — e.g.
   *  "✓ Crew dispatched 10:56". */
  doneLabel: string
  done: boolean
  onClick: () => void
}

/**
 * A one-shot action button: fires once, then flips to a disabled "done" state
 * for the rest of the session so the operator can see at a glance what's
 * already been handled. Used by WorkerSafetyCard (acknowledge / dispatch) and
 * CoolingCard (defer maintenance) against the shared `useActionLog` instance.
 *
 * Deliberately styled in neutral ink, not a status hue — a logged action is a
 * record, not a severity signal, and this app reserves colour for status.
 */
export function ActionButton({ label, doneLabel, done, onClick }: ActionButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={done}
      className={[
        'rounded px-2.5 py-1 text-[10px] font-semibold tracking-[0.04em] uppercase transition-colors',
        done
          ? 'cursor-default bg-white/5 text-ink-muted ring-1 ring-hairline ring-inset'
          : 'bg-white/10 text-ink-2 ring-1 ring-white/15 ring-inset hover:bg-white/15 hover:text-ink',
      ].join(' ')}
    >
      {done ? doneLabel : label}
    </button>
  )
}
