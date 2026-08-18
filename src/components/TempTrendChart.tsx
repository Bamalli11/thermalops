import { useState } from 'react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { TempSample } from '../services/temperatureApi'
import { COOLING_THRESHOLDS } from '../lib/riskScoring'

const SERIES = '#3987e5'
const GRID = '#2c2c2a'
const AXIS = '#383835'
const MUTED = '#898781'

/**
 * Deliberately typed against a local shape rather than Recharts' generic
 * `TooltipContentProps` — the library's generics don't infer through the
 * `content` prop, and pinning to its internals breaks on minor upgrades. We
 * only consume three fields.
 */
interface ChartTooltipProps {
  active?: boolean
  label?: string | number
  payload?: readonly { value?: unknown }[]
}

function ChartTooltip({ active, payload, label }: ChartTooltipProps) {
  if (!active || !payload?.length) return null
  const value = Number(payload[0]?.value)
  if (!Number.isFinite(value)) return null
  const band =
    value >= COOLING_THRESHOLDS.uptime
      ? { text: 'Uptime risk', hex: '#d03b3b', glyph: '■' }
      : value >= COOLING_THRESHOLDS.elevated
        ? { text: 'Elevated load', hex: '#fab219', glyph: '▲' }
        : { text: 'Within design', hex: '#0ca30c', glyph: '●' }

  return (
    <div className="rounded border border-hairline bg-plane/95 px-2.5 py-2 shadow-lg">
      <div className="tnum text-[10px] text-ink-muted">{label}</div>
      <div className="tnum text-[15px] font-semibold text-ink">{value.toFixed(1)} °C</div>
      <div className="mt-0.5 flex items-center gap-1 text-[10px]" style={{ color: band.hex }}>
        <span aria-hidden="true" className="text-[7px]">
          {band.glyph}
        </span>
        {band.text}
      </div>
    </div>
  )
}

interface TempTrendChartProps {
  data: TempSample[]
}

/**
 * Ambient trend for the charted equipment zone.
 *
 * One series, so there is no legend box — the card title names what is
 * plotted. The two dashed rules are the cooling thresholds; they are the only
 * dashed strokes in the chart, so dashing reads as "threshold" rather than
 * decorating the grid.
 */
export function TempTrendChart({ data }: TempTrendChartProps) {
  const [view, setView] = useState<'chart' | 'table'>('chart')

  if (!data.length) {
    return (
      <div className="flex h-[188px] items-center justify-center text-[11px] text-ink-muted">
        Loading trend…
      </div>
    )
  }

  const values = data.map((d) => d.ambient_temp_c)
  // Domain must span the thresholds, or the reference rules fall outside the
  // plot. Snapped to even degrees so the ticks land on round numbers rather
  // than whatever the auto-scale picks (34 / 37 / 40 / 44 reads as noise).
  const lo = Math.floor((Math.min(...values, COOLING_THRESHOLDS.elevated) - 1.5) / 2) * 2
  const hi = Math.ceil((Math.max(...values, COOLING_THRESHOLDS.uptime) + 1.5) / 2) * 2
  const ticks = Array.from({ length: Math.floor((hi - lo) / 2) + 1 }, (_, i) => lo + i * 2)
  const last = data[data.length - 1]

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <div className="flex items-center gap-3 text-[10px] text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-0.5 w-3 rounded-full"
              style={{ background: SERIES }}
            />
            Ambient °C
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-0 w-3 border-t border-dashed"
              style={{ borderColor: MUTED }}
            />
            Thresholds
          </span>
        </div>
        <div className="flex items-center gap-0.5 rounded ring-1 ring-hairline ring-inset">
          {(['chart', 'table'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={[
                'rounded px-2 py-0.5 text-[10px] tracking-[0.06em] uppercase transition-colors',
                view === v ? 'bg-white/10 text-ink' : 'text-ink-muted hover:text-ink-2',
              ].join(' ')}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      {view === 'chart' ? (
        <div className="h-[188px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 40, bottom: 4, left: -18 }}>
              <CartesianGrid stroke={GRID} strokeWidth={1} vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: MUTED, fontSize: 10, fontVariant: 'tabular-nums' }}
                tickLine={false}
                axisLine={{ stroke: AXIS }}
                interval="preserveStartEnd"
                minTickGap={18}
              />
              <YAxis
                domain={[lo, hi]}
                ticks={ticks}
                tick={{ fill: MUTED, fontSize: 10 }}
                tickLine={false}
                axisLine={false}
                width={44}
                tickFormatter={(v: number) => `${v}°`}
              />
              <Tooltip
                content={(props) => <ChartTooltip {...props} />}
                cursor={{ stroke: MUTED, strokeWidth: 1 }}
              />

              <ReferenceLine
                y={COOLING_THRESHOLDS.elevated}
                stroke="#fab219"
                strokeDasharray="4 4"
                strokeOpacity={0.7}
                label={{
                  value: `${COOLING_THRESHOLDS.elevated}°`,
                  position: 'right',
                  fill: '#fab219',
                  fontSize: 9,
                }}
              />
              <ReferenceLine
                y={COOLING_THRESHOLDS.uptime}
                stroke="#d03b3b"
                strokeDasharray="4 4"
                strokeOpacity={0.75}
                label={{
                  value: `${COOLING_THRESHOLDS.uptime}°`,
                  position: 'right',
                  fill: '#d03b3b',
                  fontSize: 9,
                }}
              />

              <Line
                type="monotone"
                dataKey="ambient_temp_c"
                stroke={SERIES}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                dot={false}
                isAnimationActive={false}
                activeDot={{
                  r: 4.5,
                  fill: SERIES,
                  stroke: '#1a1a19',
                  strokeWidth: 2,
                }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="h-[188px] overflow-y-auto rounded ring-1 ring-hairline ring-inset">
          <table className="w-full text-left text-[11px]">
            <thead className="sticky top-0 bg-surface">
              <tr className="text-[10px] tracking-[0.08em] text-ink-muted uppercase">
                <th className="px-2.5 py-1.5 font-medium">Time</th>
                <th className="px-2.5 py-1.5 text-right font-medium">Ambient °C</th>
                <th className="px-2.5 py-1.5 text-right font-medium">State</th>
              </tr>
            </thead>
            <tbody className="tnum">
              {data.map((d) => {
                const band =
                  d.ambient_temp_c >= COOLING_THRESHOLDS.uptime
                    ? { t: 'Uptime risk', c: '#d03b3b', g: '■' }
                    : d.ambient_temp_c >= COOLING_THRESHOLDS.elevated
                      ? { t: 'Elevated', c: '#fab219', g: '▲' }
                      : { t: 'Within design', c: '#0ca30c', g: '●' }
                return (
                  <tr key={d.t} className="border-t border-hairline">
                    <td className="px-2.5 py-1 text-ink-2">{d.label}</td>
                    <td className="px-2.5 py-1 text-right text-ink">
                      {d.ambient_temp_c.toFixed(1)}
                    </td>
                    <td className="px-2.5 py-1 text-right" style={{ color: band.c }}>
                      <span aria-hidden="true" className="mr-1 text-[7px]">
                        {band.g}
                      </span>
                      {band.t}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-1.5 text-[10px] text-ink-muted">
        Last reading {last.label} · {last.ambient_temp_c.toFixed(1)} °C
      </p>
    </div>
  )
}
