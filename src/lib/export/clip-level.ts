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
// (as-heard/encode.ts).
//
// AQU-2668: the volume is a LINE (lib/audio/volume-line.ts) when the take has
// points: every sample is scaled by the line's gain at its own moment of the
// recording (`takeGainAt`'s rule, the curve the mixer schedules), so each
// caller names where its kept part starts on the recording's clock.

import { evenOutCorrection, lineOf, takeGainDb, type TakeGainFields } from "@/lib/audio/take-gain"
import { FLAT_MAX_DB, lineDbAt } from "@/lib/audio/volume-line"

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
 * The kept part with its volume (AQU-2668: its line) and fades applied (a
 * copy); untouched when flat. `keptStartMs` is where the kept part starts on
 * the recording's clock (default: the take's trim start), which the line is on.
 */
export function applyClipLevelPcm(kept: Float32Array, rate: number, att: ClipLevelFields | null | undefined, keptStartMs?: number): Float32Array {
  if (!hasClipLevel(att)) return kept
  const line = lineOf(att)
  const flat = Math.pow(10, exportGainDb(att!) / 20)
  // The line's own reading (silence is −∞, so it renders as exact zeros),
  // plus the correction and the track's volume.
  const offsetDb = evenOutCorrection(att).correctionDb + (att!.trackGainDb ?? 0)
  const startMs = keptStart(att!, keptStartMs)
  const msPerSample = 1000 / rate
  const fin = Math.round(((att!.fadeInMs ?? 0) / 1000) * rate)
  const fout = Math.round(((att!.fadeOutMs ?? 0) / 1000) * rate)
  const n = kept.length
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let f = line ? Math.exp(((lineDbAt(line, startMs + i * msPerSample) + offsetDb) * Math.LN10) / 20) : flat
    if (fin > 0 && i < fin) f *= i / fin
    if (fout > 0 && i > n - fout) f *= Math.max(0, (n - i) / fout)
    out[i] = kept[i] * f
  }
  return out
}

/**
 * AQU-2668 in the as-heard engine: how far the take's LINE raises sample `i`
 * of its kept part past the most a flat volume raises a take (FLAT_MAX_DB,
 * +6 dB), as a multiplier (1 where it raises no further). A damaged sample is
 * judged at its take's own volume (as-heard/render.ts `withoutDamage`), which
 * assumed a take is raised +6 dB at most; a line reaches +24 dB, so a word the
 * person raised is sound, never damage. 1 everywhere for a take with no line.
 */
export function lineRaiseOverFlat(att: ClipLevelFields | null | undefined, rate: number, keptStartMs?: number): (i: number) => number {
  const line = lineOf(att)
  if (!line) return () => 1
  const startMs = keptStart(att!, keptStartMs)
  return (i) => {
    const over = lineDbAt(line, startMs + (i * 1000) / rate) - FLAT_MAX_DB
    return over > 0 ? Math.pow(10, over / 20) : 1
  }
}
