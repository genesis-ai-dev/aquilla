// A take's volume and fades in an export (AQU-2327, slice 8): the same numbers
// the playback mixer applies (lib/audio/mixer.ts), so an export sounds like
// the timeline. Applied to a clip's KEPT part (after its trim), whose start and
// end are where the fades run from and to.
//
// AQU-2664: the volume is the take's GAIN as lib/audio/take-gain.ts works it
// out, in its stage order — the evening-out correction, then its own volume —
// the one rule the mixer reads too; then its fades; and the peak guard holds
// the sum under full scale, as the mixer's limiter does on playback.

// AQU-2668: the volume is a LINE (lib/audio/volume-line.ts) when the take has
// points: every sample is scaled by the helper's gain at its own moment of the
// recording (`takeGainAt`'s rule, the curve the mixer schedules), so each
// caller names where its kept part starts on the recording's clock.

import { evenOutCorrection, lineOf, takeGainDb, type TakeGainFields } from "@/lib/audio/take-gain"
import type { GainPoint } from "@/lib/audio/volume-line"

export interface ClipLevelFields extends TakeGainFields {
  fadeInMs?: number | null
  fadeOutMs?: number | null
}

/** Does this take play at anything other than its recorded level? */
export function hasClipLevel(att: ClipLevelFields | null | undefined): boolean {
  return Boolean(att && (takeGainDb(att) !== 0 || lineOf(att) != null || (att.fadeInMs ?? 0) > 0 || (att.fadeOutMs ?? 0) > 0))
}

/** Just the level fields, for carrying on an export's own clip records: the
 *  gain as it plays (evening out already in it), its line (AQU-2668, the
 *  correction already in each point), and the fades. */
export function levelFields(att: ClipLevelFields | null | undefined): ClipLevelFields {
  if (!hasClipLevel(att)) return {}
  const line = lineOf(att)
  const c = evenOutCorrection(att).correctionDb
  return {
    gainDb: takeGainDb(att),
    ...(line ? { gainPoints: line.map((p) => ({ atMs: p.atMs, db: p.db + c })) } : {}),
    fadeInMs: att!.fadeInMs ?? null,
    fadeOutMs: att!.fadeOutMs ?? null,
  }
}

/** The line's dB at each sample, walked forward (the points are sorted). */
function lineWalker(points: readonly GainPoint[], offsetDb: number): (ms: number) => number {
  let j = 0
  const last = points.length - 1
  return (ms) => {
    if (ms <= points[0].atMs) return points[0].db + offsetDb
    if (ms >= points[last].atMs) return points[last].db + offsetDb
    while (j < last - 1 && points[j + 1].atMs <= ms) j++
    while (j > 0 && points[j].atMs > ms) j--
    const a = points[j]
    const b = points[j + 1]
    return a.db + ((b.db - a.db) * (ms - a.atMs)) / (b.atMs - a.atMs) + offsetDb
  }
}

/**
 * The kept part with its volume (AQU-2668: its line) and fades applied (a
 * copy); untouched when flat. `keptStartMs` is where the kept part starts on
 * the recording's clock (default: the take's trim start), which the line is on.
 */
export function applyClipLevelPcm(kept: Float32Array, rate: number, att: ClipLevelFields | null | undefined, keptStartMs?: number): Float32Array {
  if (!hasClipLevel(att)) return kept
  const line = lineOf(att)
  const flat = Math.pow(10, takeGainDb(att) / 20)
  const dbAt = line ? lineWalker(line, evenOutCorrection(att).correctionDb) : null
  const startMs = keptStartMs ?? Math.max(0, att!.trimStartMs ?? 0)
  const msPerSample = 1000 / rate
  const fin = Math.round(((att!.fadeInMs ?? 0) / 1000) * rate)
  const fout = Math.round(((att!.fadeOutMs ?? 0) / 1000) * rate)
  const n = kept.length
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let f = dbAt ? Math.exp((dbAt(startMs + i * msPerSample) * Math.LN10) / 20) : flat
    if (fin > 0 && i < fin) f *= i / fin
    if (fout > 0 && i > n - fout) f *= Math.max(0, (n - i) / fout)
    out[i] = guardPeak(kept[i] * f)
  }
  return out
}

/**
 * Where clips SUM (the by-character stems), a peak guard instead of a hard
 * clip: unchanged up to -1 dBFS, then a smooth knee that never passes full
 * scale. Raised takes overlap more often than recorded ones clipped.
 */
export function guardPeak(x: number): number {
  const T = 0.891 // -1 dBFS
  const a = Math.abs(x)
  if (a <= T) return x
  const over = (a - T) / (1 - T)
  return Math.sign(x) * (T + (1 - T) * Math.tanh(over))
}
