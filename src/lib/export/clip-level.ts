// A take's volume and fades in an export (AQU-2327, slice 8): the same numbers
// the playback mixer applies (lib/audio/mixer.ts), so an export sounds like
// the timeline. Applied to a clip's KEPT part (after its trim), whose start and
// end are where the fades run from and to.
//
// AQU-2664: the volume is the take's GAIN as lib/audio/take-gain.ts works it
// out, in its stage order — the evening-out correction, then its own volume —
// the one rule the mixer reads too; then its fades. The peak guard is not
// here: it holds the SUM under full scale where the clips meet, once, as the
// mixer's limiter does on playback (AQU-2488: as-heard/peak-guard.ts), and a
// file of one voice that would pass full scale is turned down whole
// (as-heard/encode.ts), except that a take with a volume line in such a file
// goes through the guard on its own (Sam, Dec 5, question 245: as-heard/render.ts).
//
// AQU-2668: the volume is a LINE (lib/audio/volume-line.ts) when the take has
// points: every sample is scaled by the line's gain at its own moment of the
// recording (`takeGainAt`'s rule, the curve the mixer schedules), so each
// caller names where its kept part starts on the recording's clock.

import { evenOutCorrection, lineOf, takeGainDb, type TakeGainFields } from "@/lib/audio/take-gain"
import { lineDbAt } from "@/lib/audio/volume-line"

export interface ClipLevelFields extends TakeGainFields {
  fadeInMs?: number | null
  fadeOutMs?: number | null
  /** AQU-2664: the take's TRACK volume, dB (the header's fader), stamped on
   *  by `withTrackVolumes` for an export. Playback never reads it: there the
   *  mixer's track node applies it. */
  trackGainDb?: number | null
}

/** The gain an export applies: the take's stages, then its track's volume
 *  (−∞ = silence). The one helper every export path goes through. */
export function exportGainDb(att: ClipLevelFields): number {
  return takeGainDb(att) + (att.trackGainDb ?? 0)
}

/** Does this take play at anything other than its recorded level? */
export function hasClipLevel(att: ClipLevelFields | null | undefined): boolean {
  return Boolean(att && (exportGainDb(att) !== 0 || lineOf(att) != null || (att.fadeInMs ?? 0) > 0 || (att.fadeOutMs ?? 0) > 0))
}

/** Where the kept part starts on the recording's clock, ms, when the caller
 *  does not say: the take's trim start. */
function keptStart(att: ClipLevelFields, keptStartMs: number | undefined): number {
  return keptStartMs ?? Math.max(0, att.trimStartMs ?? 0)
}

/**
 * The factor the export multiplies sample `i` of the kept part by: its gain
 * (AQU-2668: its line's reading at that moment, plus the correction and the
 * track's volume; the flat gain without a line) and its fades. 1 everywhere
 * for a take at its recorded level. `n` is the kept part's length in samples
 * (the fade out runs to its end); `keptStartMs` is where it starts on the
 * recording's clock (default: the take's trim start), which the line is on.
 */
export function clipGainAt(att: ClipLevelFields | null | undefined, rate: number, n: number, keptStartMs?: number): (i: number) => number {
  if (!hasClipLevel(att)) return () => 1
  const line = lineOf(att)
  const flat = Math.pow(10, exportGainDb(att!) / 20)
  // The line's own reading (silence is −∞, so it renders as exact zeros),
  // plus the correction and the track's volume.
  const offsetDb = evenOutCorrection(att).correctionDb + (att!.trackGainDb ?? 0)
  const startMs = keptStart(att!, keptStartMs)
  const msPerSample = 1000 / rate
  const fin = Math.round(((att!.fadeInMs ?? 0) / 1000) * rate)
  const fout = Math.round(((att!.fadeOutMs ?? 0) / 1000) * rate)
  return (i) => {
    let f = line ? Math.exp(((lineDbAt(line, startMs + i * msPerSample) + offsetDb) * Math.LN10) / 20) : flat
    if (fin > 0 && i < fin) f *= i / fin
    if (fout > 0 && i > n - fout) f *= Math.max(0, (n - i) / fout)
    return f
  }
}

/**
 * The kept part with its volume (AQU-2668: its line) and fades applied (a
 * copy); untouched when flat. `keptStartMs` is where the kept part starts on
 * the recording's clock (default: the take's trim start), which the line is on.
 */
export function applyClipLevelPcm(kept: Float32Array, rate: number, att: ClipLevelFields | null | undefined, keptStartMs?: number): Float32Array {
  if (!hasClipLevel(att)) return kept
  const n = kept.length
  const gainAt = clipGainAt(att, rate, n, keptStartMs)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = kept[i] * gainAt(i)
  return out
}
