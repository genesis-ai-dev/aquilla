// AQU-2670 (Sam, Nov 19; board 84): the Station zooms like the timeline's
// track zoom — smoothly, around the pointer — from the whole take down to
// single samples. This file is the arithmetic: the view's limits, where a zoom
// leaves the view, the slider's scale, the ruler's steps and labels, the span
// readout, and when a dragged time snaps. Pure; the gesture curve itself is
// the timeline's (lib/timeline/zoom-gesture.ts).

/** At the deepest zoom, this many pixels between two samples (spec a1: about
 *  0.05 samples per pixel), so each sample is its own dot. */
export const DEEPEST_PX_PER_SAMPLE = 20
/** Keys and the zoom buttons step by this (the timeline's ⋯ Zoom step). */
export const ZOOM_KEY_STEP = 1.3
/** A ruler label at least this far from the next (the timeline's rule). */
export const RULER_MIN_PX = 64

/** The narrowest and widest span (s) the view may show. */
export function spanLimits(length: number, laneWidthPx: number, rate: number): { minW: number; maxW: number } {
  const maxW = Math.max(1e-6, length)
  const samples = Math.max(8, (laneWidthPx > 0 ? laneWidthPx : 640) / DEEPEST_PX_PER_SAMPLE)
  return { minW: Math.min(maxW, samples / rate), maxW }
}

/**
 * The view after zooming to span `w`, keeping `anchorT` (s) at `anchorFrac`
 * of the lane's width (0 = left edge): the time under the pointer stays under
 * it. Held inside the take.
 */
export function zoomedView(anchorT: number, anchorFrac: number, w: number, length: number): { va: number; w: number } {
  const span = Math.max(1e-9, Math.min(length, w))
  const va = Math.max(0, Math.min(length - span, anchorT - anchorFrac * span))
  return { va, w: span }
}

/** The slider's place 0…1 for span `w` (0 = the whole take), on the same
 *  exponential scale the gestures move along. */
export function sliderOf(w: number, minW: number, maxW: number): number {
  if (!(maxW > minW)) return 0
  return Math.max(0, Math.min(1, Math.log(maxW / w) / Math.log(maxW / minW)))
}

/** The span for a slider place 0…1. */
export function spanAtSlider(pos: number, minW: number, maxW: number): number {
  if (!(maxW > minW)) return maxW
  return maxW * Math.pow(minW / maxW, Math.max(0, Math.min(1, pos)))
}

/** What the readout names: "6.58 s", "400 ms", "48 samples". */
export function spanReading(w: number, rate: number): { unit: "samples" | "ms" | "s"; value: string } {
  const n = w * rate
  if (n <= 200) return { unit: "samples", value: String(Math.round(n)) }
  if (w < 1) return { unit: "ms", value: String(Math.round(w * 1000)) }
  return { unit: "s", value: w.toFixed(2) }
}

/** "0:05.125" (to the ms), or with `fine` one more digit after a thin space,
 *  "0:05.125 1" — a time between samples (board 84 G). */
export function formatStationTimeMs(x: number, fine = false): string {
  const v = Math.max(0, Number.isFinite(x) ? x : 0)
  const digits = fine ? 4 : 3
  const scale = Math.pow(10, digits)
  let u = Math.round(v * scale)
  const m = Math.floor(u / (60 * scale))
  u -= m * 60 * scale
  const s = Math.floor(u / scale)
  const frac = String(u - s * scale).padStart(digits, "0")
  const body = fine ? `${frac.slice(0, 3)}\u2009${frac.slice(3)}` : frac
  return `${m}:${String(s).padStart(2, "0")}.${body}`
}

/** A sample number grouped in threes with thin spaces: 246003 → "246 003". */
export function formatSampleNumber(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")
}

export type RulerUnit = "s" | "ms" | "sample"

const SEC_STEPS = [600, 300, 120, 60, 30, 15, 10, 5, 2, 1, 0.5, 0.25, 0.1]
const MS_STEPS = [0.05, 0.02, 0.01, 0.005, 0.002, 0.001]
const SAMPLE_STEPS = [500, 200, 100, 50, 20, 10, 5, 2, 1]

/**
 * The ruler's step: the finest whose labels sit at least RULER_MIN_PX apart
 * (the timeline's `niceTickSec` rule), going below a second into
 * milliseconds, then counting samples (spec a7, b9).
 */
export function rulerStepFor(w: number, laneWidthPx: number, rate: number): { step: number; unit: RulerUnit } {
  const px = (step: number) => (step / Math.max(1e-12, w)) * Math.max(1, laneWidthPx)
  const steps: { step: number; unit: RulerUnit }[] = [
    ...SEC_STEPS.map((step) => ({ step, unit: "s" as const })),
    ...MS_STEPS.map((step) => ({ step, unit: "ms" as const })),
    ...SAMPLE_STEPS.map((n) => ({ step: n / rate, unit: "sample" as const })).filter((x) => x.step < 0.001),
  ]
  let pick = steps[0]
  for (const s of steps) if (px(s.step) >= RULER_MIN_PX) pick = s
  return pick
}

/** The ruler's ticks over [va, vb], each with its label in the step's unit. */
export function rulerTicksFor(va: number, vb: number, laneWidthPx: number, rate: number, formatSec: (t: number) => string): { t: number; label: string }[] {
  const { step, unit } = rulerStepFor(vb - va, laneWidthPx, rate)
  const out: { t: number; label: string }[] = []
  if (unit === "sample") {
    const n = Math.max(1, Math.round(step * rate))
    for (let k = Math.ceil((va * rate) / n - 1e-9); k * n <= vb * rate + 1e-6 && out.length < 400; k++) {
      out.push({ t: (k * n) / rate, label: formatSampleNumber(k * n) })
    }
    return out
  }
  for (let k = Math.ceil(va / step - 1e-9); k * step <= vb + 1e-9 && out.length < 400; k++) {
    const t = Math.round(k * step * 1e6) / 1e6
    out.push({ t, label: unit === "ms" ? formatStationTimeMs(t) : formatSec(t) })
  }
  return out
}

/**
 * Where a dragged time lands (spec b11; board 84 G: "snapping is off this
 * deep"): on 10 ms while 10 ms is under 3 px, on 1 ms while 1 ms is under
 * 3 px, and nowhere deeper — then it lands where it is dropped (a point keeps
 * its time to the microsecond). Null = snapping is off.
 */
export function snapStep(w: number, laneWidthPx: number): number | null {
  const secPerPx = w / Math.max(1, laneWidthPx)
  if (0.01 <= 3 * secPerPx) return 0.01
  if (0.001 <= 3 * secPerPx) return 0.001
  return null
}

/**
 * q193 (Sam, Dec 5): whether the transport's readouts (the time under Play,
 * Start and End) read to the millisecond with the sample number. The same
 * point where a dragged point's time tag stops reading hundredths: once 10 ms
 * is wider than 3 px, hundredths can't place what is on screen. Normal zoom
 * keeps hundredths.
 */
export function readsMs(w: number, laneWidthPx: number): boolean {
  return laneWidthPx > 0 && snapStep(w, laneWidthPx) !== 0.01
}

/** A time on the snap grid, or as it is when snapping is off. */
export function snapTime(t: number, step: number | null): number {
  if (step == null) return t
  return Math.round(t / step) * step
}

/** How the lane draws its waveform at this zoom: filled peaks; the signed
 *  shape of the voice's cycles (board 84 E); or a line through the samples
 *  once there is less than one sample per pixel (board 84 F). */
export function waveModeFor(w: number, laneWidthPx: number, rate: number): "peaks" | "signed" | "samples" {
  const perPx = (w * rate) / Math.max(1, laneWidthPx)
  if (perPx < 1) return "samples"
  if (perPx < 32) return "signed"
  return "peaks"
}
