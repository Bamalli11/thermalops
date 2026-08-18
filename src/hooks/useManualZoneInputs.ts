import { useCallback, useState } from 'react'
import type { ManualZoneInputs } from '../lib/heatRiskScore'

/**
 * Facility-manager-reported per-zone context (server load %, occupancy
 * count) — see `heatRiskScore.ts`'s `ManualZoneInputs` for how these feed
 * into the Heat Risk Score, and why absence is never defaulted.
 *
 * Session-only React state, keyed by zone id — the same ephemeral scope as
 * the rest of this app's manually-entered additions (the action log, etc.).
 * Not reset on a facility/location switch: zone ids are unique across every
 * facility and location in the live registry (see `temperatureApi.ts`), so a
 * plain zone-id-keyed map naturally stays scoped correctly without needing
 * its own reset-on-switch effect.
 */
export interface ManualZoneInputsApi {
  inputs: Map<string, ManualZoneInputs>
  setServerLoad: (zoneId: string, pct: number | null) => void
  setOccupancy: (zoneId: string, count: number | null) => void
}

export function useManualZoneInputs(): ManualZoneInputsApi {
  const [inputs, setInputs] = useState<Map<string, ManualZoneInputs>>(new Map())

  const update = useCallback((zoneId: string, patch: Partial<ManualZoneInputs>) => {
    setInputs((prev) => {
      const next = new Map(prev)
      next.set(zoneId, { ...next.get(zoneId), ...patch })
      return next
    })
  }, [])

  const setServerLoad = useCallback(
    (zoneId: string, pct: number | null) => update(zoneId, { serverLoadPct: pct ?? undefined }),
    [update],
  )
  const setOccupancy = useCallback(
    (zoneId: string, count: number | null) => update(zoneId, { occupancyCount: count ?? undefined }),
    [update],
  )

  return { inputs, setServerLoad, setOccupancy }
}
