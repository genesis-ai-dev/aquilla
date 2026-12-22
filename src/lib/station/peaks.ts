// AQU-2670 (board 84, spec b7): the Station's peaks at several resolutions,
// built once per recording, so a redraw at any zoom reads about two bins per
// column instead of rescanning the samples.
//
// Each level keeps the loudest |sample| of every bin of 256, 1 024, 4 096 and
// 16 384 samples (a 10-minute take: about 150 000 numbers in all, under a
// fortieth of its samples). Built lazily the first time a recording is drawn
// and kept with its samples (a WeakMap on the sample buffer), so it goes when
// they go.
//
// WEAK HARDWARE (Sam's standing rule): in low-memory mode only the two coarse
// levels are kept; spans too short for them read the samples themselves with
// a stride, so the picture is coarser in between, never wrong, and the
// deepest zoom (a few hundred samples on screen) is always exact.

import { isLowMemoryActive } from "@/lib/perf/low-memory"

export const PEAK_BINS = [256, 1024, 4096, 16384] as const
const COARSE_ONLY = [4096, 16384] as const
/** A raw scan reads at most this many samples per column (today's stride). */
const RAW_READS = 4096

interface Level {
  bin: number
  max: Float32Array
}

const pyramids = new WeakMap<Float32Array, Level[]>()

function buildLevel(from: Float32Array, factor: number, bin: number): Level {
  const n = Math.ceil(from.length / factor)
  const max = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let m = 0
    const end = Math.min(from.length, (i + 1) * factor)
    for (let k = i * factor; k < end; k++) if (from[k] > m) m = from[k]
    max[i] = m
  }
  return { bin, max }
}

/** The levels for these samples, finest first; built on first use. */
export function peakLevelsOf(data: Float32Array, lowMemory = isLowMemoryActive()): Level[] {
  const had = pyramids.get(data)
  if (had) return had
  const first = PEAK_BINS[0]
  const n = Math.ceil(data.length / first)
  const base = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let m = 0
    const end = Math.min(data.length, (i + 1) * first)
    for (let k = i * first; k < end; k++) {
      const v = data[k] < 0 ? -data[k] : data[k]
      if (v > m) m = v
    }
    base[i] = m
  }
  const all: Level[] = [{ bin: first, max: base }]
  for (let j = 1; j < PEAK_BINS.length; j++) all.push(buildLevel(all[j - 1].max, PEAK_BINS[j] / PEAK_BINS[j - 1], PEAK_BINS[j]))
  const kept = lowMemory ? all.filter((l) => (COARSE_ONLY as readonly number[]).includes(l.bin)) : all
  pyramids.set(data, kept)
  return kept
}

/**
 * The loudest |sample| of data[i0, i1): from the coarsest level with at least
 * two bins in the span (a bin straddling an end counts whole, so a column is
 * never drawn lower than its sound), else from the samples themselves.
 */
export function maxAbsIn(data: Float32Array, i0: number, i1: number, levels: Level[] = peakLevelsOf(data)): number {
  const a = Math.max(0, Math.floor(i0))
  const b = Math.min(data.length, Math.ceil(i1))
  if (b <= a) return 0
  const span = b - a
  let lvl: Level | null = null
  for (const l of levels) if (l.bin * 2 <= span) lvl = l
  if (lvl) {
    let m = 0
    const end = Math.min(lvl.max.length, Math.ceil(b / lvl.bin))
    for (let k = Math.floor(a / lvl.bin); k < end; k++) if (lvl.max[k] > m) m = lvl.max[k]
    return m
  }
  const stride = Math.max(1, Math.floor(span / RAW_READS))
  let m = 0
  for (let k = a; k < b; k += stride) {
    const v = data[k] < 0 ? -data[k] : data[k]
    if (v > m) m = v
  }
  return m
}
