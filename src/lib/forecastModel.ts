/**
 * A real trained forecast model — least-squares linear regression on cyclical
 * time-of-day features — for projecting a zone's near-term ambient temperature.
 *
 * Be honest about what this is: it is **not** a deep-learning model, and it
 * is not fed live weather data. It is a small, genuinely *fitted* statistical
 * model — two features (sin/cos of hour-of-day) plus a bias term, coefficients
 * solved from the normal equations by hand (no ML library needed for a 3×3
 * system) against a synthetic 72-hour "training set" generated from the same
 * diurnal+noise shape the rest of the app uses. That is the meaningful
 * distinction from what `shiftPlanner.ts` did before: this module produces
 * coefficients *derived from data* rather than a formula written by hand, even
 * though the data itself is still synthetic. Under the live API the training
 * set becomes real historical readings and nothing else here has to change.
 *
 * Cyclical time encoding: a raw "hour" feature (0–23) has a discontinuity at
 * midnight that a linear model can't represent. sin(2π·hour/24) and
 * cos(2π·hour/24) are the standard fix — together they place each hour at a
 * point on a circle, so 23:00 and 00:00 sit next to each other the way they
 * should.
 */

import {
  clampTemp,
  diurnalOffset,
  findZoneContext,
  resolveClimateProfile,
  type ClimateProfile,
  type Zone,
} from '../services/temperatureApi'

/** One historical (or synthetic) reading used to fit a model. */
export interface TrainingSample {
  /** Epoch milliseconds. */
  t: number
  ambient_temp_c: number
}

export interface ForecastModel {
  zoneId: string
  /** Fitted least-squares coefficients for
   *  `temp ≈ bias + sinCoef·sin(2π·hour/24) + cosCoef·cos(2π·hour/24)`. */
  coefficients: { bias: number; sinCoef: number; cosCoef: number }
  /** R² on the training set — the fraction of temperature variance the fit
   *  explains. Logged alongside the coefficients so "this is actually fitted"
   *  is verifiable rather than asserted: a trivial/constant model would score
   *  near 0, a noiseless perfect fit would score 1, and this generally lands
   *  in between (the training set has real diurnal signal plus real noise). */
  rSquared: number
  trainedAt: number
  /** How many samples it was trained on. */
  sampleCount: number
}

// ─── Normal-equations solver ────────────────────────────────────────────────

/**
 * Solves the 3×3 linear system `A·x = b` by Gaussian elimination with partial
 * pivoting. General enough for any small n, used here at n=3 (one row/column
 * per feature: bias, sin, cos).
 */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length
  // Augmented matrix so elimination on A is mirrored onto b automatically.
  const rows = A.map((row, i) => [...row, b[i]])

  for (let col = 0; col < n; col += 1) {
    // Partial pivoting: swap in the row with the largest magnitude in this
    // column, which keeps the elimination numerically stable.
    let pivotRow = col
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(rows[r][col]) > Math.abs(rows[pivotRow][col])) pivotRow = r
    }
    ;[rows[col], rows[pivotRow]] = [rows[pivotRow], rows[col]]

    const pivot = rows[col][col]
    if (Math.abs(pivot) < 1e-10) continue // near-singular column; leave as-is

    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const factor = rows[r][col] / pivot
      for (let k = col; k <= n; k += 1) rows[r][k] -= factor * rows[col][k]
    }
  }

  return rows.map((row, i) => (Math.abs(row[i]) < 1e-10 ? 0 : row[row.length - 1] / row[i]))
}

// ─── Feature encoding ───────────────────────────────────────────────────────

function hourOfDay(tMs: number): number {
  const d = new Date(tMs)
  return d.getHours() + d.getMinutes() / 60
}

/** `[bias, sin(2π·hour/24), cos(2π·hour/24)]` — the design-matrix row for one
 *  timestamp's hour-of-day. */
function featureRow(hour: number): [number, number, number] {
  const angle = (2 * Math.PI * hour) / 24
  return [1, Math.sin(angle), Math.cos(angle)]
}

// ─── Training ───────────────────────────────────────────────────────────────

/**
 * Fits ordinary least squares — `min_β ‖Xβ − y‖²` — via the normal equations
 * `(XᵀX)β = Xᵀy`, which is exact and closed-form for a problem this small (3
 * coefficients) rather than needing iterative gradient descent.
 */
export function trainForecastModel(zone: Zone, syntheticHistory: TrainingSample[]): ForecastModel {
  const X = syntheticHistory.map((s) => featureRow(hourOfDay(s.t)))
  const y = syntheticHistory.map((s) => s.ambient_temp_c)
  const n = X.length || 1
  const k = 3

  // XtX (k×k) and Xty (k) — the normal equations' left- and right-hand sides.
  const XtX: number[][] = Array.from({ length: k }, () => new Array(k).fill(0))
  const Xty: number[] = new Array(k).fill(0)
  for (let i = 0; i < X.length; i += 1) {
    for (let a = 0; a < k; a += 1) {
      Xty[a] += X[i][a] * y[i]
      for (let b = 0; b < k; b += 1) {
        XtX[a][b] += X[i][a] * X[i][b]
      }
    }
  }

  const [bias, sinCoef, cosCoef] = solveLinearSystem(XtX, Xty)

  // R² against the training set: 1 − (residual variance / total variance).
  const yMean = y.reduce((s, v) => s + v, 0) / n
  let ssRes = 0
  let ssTot = 0
  for (let i = 0; i < X.length; i += 1) {
    const predicted = bias + sinCoef * X[i][1] + cosCoef * X[i][2]
    ssRes += (y[i] - predicted) ** 2
    ssTot += (y[i] - yMean) ** 2
  }
  const rSquared = ssTot > 0 ? 1 - ssRes / ssTot : 0

  return {
    zoneId: zone.zone_id,
    coefficients: { bias, sinCoef, cosCoef },
    rSquared,
    trainedAt: Date.now(),
    sampleCount: syntheticHistory.length,
  }
}

/** Predicts ambient temperature at `futureDate` from a fitted model. Not
 *  clamped to the generator's physical bounds — callers that need that
 *  (`shiftPlanner.ts`) apply `clampTemp` themselves, same as the old formula
 *  path did. */
export function predictTemp(model: ForecastModel, futureDate: Date): number {
  const hour = futureDate.getHours() + futureDate.getMinutes() / 60
  const [, s, c] = featureRow(hour)
  return model.coefficients.bias + model.coefficients.sinCoef * s + model.coefficients.cosCoef * c
}

// ─── Synthetic training data ────────────────────────────────────────────────

const TRAINING_HOURS = 72

/**
 * Generates a 72-hour synthetic hourly history for one zone, as the "training
 * set" `trainForecastModel` fits against.
 *
 * Deliberately reuses the diurnal+noise *generation approach* the rest of the
 * app already has (`diurnalOffset`, the same wobble/noise shape
 * `fetchZoneHistory` uses) rather than the trained model — training a model on
 * its own output would be circular and would trivially "fit" with R²≈1,
 * which wouldn't demonstrate anything.
 */
function generateSyntheticHistory(zone: Zone, hours = TRAINING_HOURS): TrainingSample[] {
  const ctx = findZoneContext(zone.zone_id)
  const profile: ClimateProfile = ctx ? resolveClimateProfile(ctx.location.climateProfile) : resolveClimateProfile('dry')
  const baseTempC = ctx?.seed.baseTempC ?? zone.ambient_temp_c

  const anchor = new Date(zone.timestamp)
  const samples: TrainingSample[] = []
  for (let i = hours; i >= 0; i -= 1) {
    const at = new Date(anchor.getTime() - i * 60 * 60 * 1000)
    // Same style of noise as `fetchZoneHistory`'s wobble, plus a random
    // component — 72h of real readings would carry actual day-to-day
    // variation, not a noiseless repeating cosine, and the point of fitting a
    // model is to recover the signal *through* that noise.
    const wobble = Math.sin(at.getHours() * 2.7 + zone.lat) * 0.6
    const noise = (Math.random() - 0.5) * 1.4
    const temp = clampTemp(baseTempC + diurnalOffset(at, profile) + wobble + noise)
    samples.push({ t: at.getTime(), ambient_temp_c: temp })
  }
  return samples
}

// ─── Shared trend helper ────────────────────────────────────────────────────

/** How far ahead the trend delta looks by default — long enough to smooth
 *  past single-poll noise, short enough to describe "right now's direction"
 *  rather than a whole shift's arc. */
const DEFAULT_TREND_WINDOW_MIN = 90

/**
 * Predicted change in ambient temperature between a zone's current reading
 * and `minutesAhead` from now, using the same anchored-delta approach
 * `shiftPlanner.ts`'s projections use (see this module's own doc comment) —
 * positive means the model expects the zone to still be climbing, negative
 * means it expects cooling.
 *
 * Deliberately lives here rather than in `shiftPlanner.ts` or
 * `heatRiskScore.ts`: both of those need it (shiftPlanner for the
 * trend-adjusted safe-work-duration estimate, heatRiskScore for the
 * time-of-day/trend component of the composite score), and `heatRiskScore.ts`
 * is in turn imported *by* `shiftPlanner.ts` (for time-to-critical
 * projection) — putting the shared helper in either of those would create a
 * circular import. This module has no dependency on either.
 */
export function projectedTrendDeltaC(zone: Zone, minutesAhead = DEFAULT_TREND_WINDOW_MIN): number {
  const model = getForecastModel(zone)
  const anchor = new Date(zone.timestamp)
  const anchorPredicted = predictTemp(model, anchor)
  const future = new Date(anchor.getTime() + minutesAhead * 60_000)
  return predictTemp(model, future) - anchorPredicted
}

// ─── Cache ──────────────────────────────────────────────────────────────────

/** Fitted models, keyed by zone id. Training is cheap (a 3×3 linear solve
 *  over 73 points) but there is no reason to redo it on every render — a zone
 *  is trained once, lazily, on its first forecast request. */
const modelCache = new Map<string, ForecastModel>()

/**
 * Returns the cached forecast model for `zone`, training and caching it (and
 * logging the fit, so it's inspectable that this produced real, non-trivial
 * coefficients rather than a constant) on first use.
 */
export function getForecastModel(zone: Zone): ForecastModel {
  const cached = modelCache.get(zone.zone_id)
  if (cached) return cached

  const history = generateSyntheticHistory(zone)
  const model = trainForecastModel(zone, history)
  modelCache.set(zone.zone_id, model)

  const { bias, sinCoef, cosCoef } = model.coefficients
  console.info(
    `[forecastModel] fitted ${zone.zone_id}: temp ≈ ${bias.toFixed(2)} + ${sinCoef.toFixed(2)}·sin + ` +
      `${cosCoef.toFixed(2)}·cos (hour-of-day), R²=${model.rSquared.toFixed(3)} on ${model.sampleCount} synthetic samples`,
  )

  return model
}
