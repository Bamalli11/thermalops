import { RESILIENCE_GRADE_META, type ResilienceScoreBreakdown } from '../lib/resilienceScore'
import type { Facility, FacilityLocation } from '../services/temperatureApi'

interface ResilienceCertificatePrintViewProps {
  facility: Facility
  location: FacilityLocation
  breakdown: ResilienceScoreBreakdown
  generatedAt: Date
}

const COMPONENT_ROWS: { key: keyof ResilienceScoreBreakdown['points']; label: string; max: number }[] = [
  { key: 'exposure', label: 'Escalation exposure', max: 35 },
  { key: 'response', label: 'Response effectiveness', max: 30 },
  { key: 'adaptation', label: 'Adaptation investment', max: 20 },
  { key: 'predictive', label: 'Predictive readiness', max: 15 },
]

/**
 * The exportable Resilience Certificate — a distinct print target from
 * `ShiftReportPrintView`, swapped in via `App.tsx`'s `printTarget` state (see
 * its own comment for why only one `.print-only` view is ever mounted at
 * once). Same light/print-ready styling as the shift report, since both
 * should read as things you'd actually hand to someone outside the console.
 *
 * This is explicitly NOT an insurance or regulatory certificate — every
 * copy on this page says so, not just a footnote, since a clean one-page
 * "certificate" layout with a letter grade could otherwise be mistaken for
 * one.
 */
export function ResilienceCertificatePrintView({
  facility,
  location,
  breakdown,
  generatedAt,
}: ResilienceCertificatePrintViewProps) {
  const gradeMeta = RESILIENCE_GRADE_META[breakdown.grade]

  return (
    <div className="print-only">
      <div className="mx-auto max-w-[800px] bg-white p-10 text-[#111]">
        <div className="text-center">
          <div className="text-[10px] tracking-[0.18em] text-[#888] uppercase">ThermalOps Resilience Certificate</div>
          <h1 className="mt-2 text-[24px] font-semibold">
            {facility.name}
            {location.name !== facility.name ? ` — ${location.name}` : ''}
          </h1>
          <p className="text-[12px] text-[#555]">{location.locality}</p>
        </div>

        <div className="mx-auto mt-8 flex max-w-[420px] items-center justify-center gap-6 rounded-lg border-2 p-6" style={{ borderColor: gradeMeta.hex }}>
          <div className="text-[64px] leading-none font-bold" style={{ color: gradeMeta.hex }}>
            {breakdown.grade}
          </div>
          <div className="text-left">
            <div className="text-[28px] leading-tight font-semibold">{breakdown.score} / 100</div>
            <div className="text-[13px] font-medium" style={{ color: gradeMeta.hex }}>
              {gradeMeta.label}
            </div>
          </div>
        </div>

        <h2 className="mt-8 text-[12px] font-semibold uppercase tracking-[0.08em]">Score breakdown</h2>
        <table className="mt-2 w-full border-collapse text-[12px]">
          <thead>
            <tr className="border-b-2 border-[#111] text-left uppercase tracking-[0.04em] text-[#666]">
              <th className="py-1.5 pr-2 font-medium">Component</th>
              <th className="py-1.5 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {COMPONENT_ROWS.map((row) => (
              <tr key={row.key} className="border-b border-[#ddd]">
                <td className="py-1.5 pr-2">{row.label}</td>
                <td className="tnum py-1.5 text-right font-semibold">
                  {breakdown.points[row.key]} / {row.max}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <p className="mt-2 text-[10px] leading-relaxed text-[#777]">
          {breakdown.partial
            ? 'Based on escalation exposure and response effectiveness only — adaptation investment and predictive readiness require an active session at this facility to measure and are not included here.'
            : `Strongest component: ${breakdown.strongestFactor}. Weakest: ${breakdown.weakestFactor}.`}
        </p>

        <h2 className="mt-6 text-[12px] font-semibold uppercase tracking-[0.08em]">Trend</h2>
        <p className="mt-1 text-[12px] text-[#333]">
          {breakdown.trend === 'improving'
            ? `Improving — up ${breakdown.trendDeltaPts} pts vs. the prior simulated week.`
            : breakdown.trend === 'declining'
              ? `Declining — down ${Math.abs(breakdown.trendDeltaPts)} pts vs. the prior simulated week.`
              : 'Steady — no material change vs. the prior simulated week.'}
        </p>

        <div className="mt-10 border-t-2 border-[#111] pt-3">
          <p className="text-[11px] leading-relaxed font-medium text-[#333]">
            Resilience rating powered by FortyGuard Temperature Intelligence — for illustrative purposes only,
            not an official insurance, regulatory, or safety certification.
          </p>
          <p className="mt-1.5 text-[10px] leading-relaxed text-[#888]">
            Built from a simulated escalation history, this session's logged responses, and structural
            adaptations marked planned in ThermalOps — a demonstration data model, not an audited or
            independently verified record of this facility's real performance.
          </p>
          <p className="mt-3 text-[10px] text-[#999]">
            Generated {generatedAt.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' })}
          </p>
        </div>
      </div>
    </div>
  )
}
