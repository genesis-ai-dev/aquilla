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
import { lineDbAt, type GainPoint } from "@/lib/audio/volume-line"
import { guardPeak } from "@/lib/audio/peak-guard"

export interface ClipLevelFields extends TakeGainFields {
  fadeInMs?: number | null
  fadeOutMs?: number | null
  /** AQU-2664: the take's TRACK volume, dB (the header's fader), stamped on
   *  by `withTrackVolumes` for an export. Playback never reads it: there the
   *  mixer's track node applies it. */
  trackGainDb?: number | null
  /** On an export's own clip record (`levelFields`): the evening-out
   *  correction the record's line is raised by. Kept apart from the points
   *  (Sam, Nov 30): a segment is straight on screen between the person's own
   *  points, so a level added to the points would bend it. */
  lineOffsetDb?: number | null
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

/** Just the level fields, for carrying on an export's own clip records: the
 *  take's gain as it plays (evening out already in it), its line (AQU-2668,
 *  the correction already in each point), the TRACK's volume on its own
 *  (review M3: folded together, a track at −∞ read as 0 dB, since a take's
 *  gain must be finite), and the fades. `exportGainDb` adds the two. */
export function levelFields(att: ClipLevelFields | null | undefined): ClipLevelFields {
  if (!hasClipLevel(att)) return {}
  const line = lineOf(att)
  const c = evenOutCorrection(att).correctionDb
  return {
    gainDb: takeGainDb(att),
    ...(line ? { gainPoints: line, ...(c ? { lineOffsetDb: c } : {}) } : {}),
    trackGainDb: att!.trackGainDb ?? null,
    fadeInMs: att!.fadeInMs ?? null,
    fadeOutMs: att!.fadeOutMs ?? null,
  }
}

/** The line's dB at each sample: the model's own reading (silence is −∞,
 *  so it renders as exact zeros), plus the correction. */
function lineWalker(points: readonly GainPoint[], offsetDb: number): (ms: number) => number {
  return (ms) => lineDbAt(points, ms) + offsetDb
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
  // The line's own reading, plus the correction and the track's volume.
  const dbAt = line ? lineWalker(line, evenOutCorrection(att).correctionDb + (att!.lineOffsetDb ?? 0) + (att!.trackGainDb ?? 0)) : null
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
 * clip (lib/audio/peak-guard.ts, shared with the playback mixer's ceiling).
 */
export { guardPeak }
