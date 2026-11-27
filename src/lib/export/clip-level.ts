// A take's volume and fades in an export (AQU-2327, slice 8): the same numbers
// the playback mixer applies (lib/audio/mixer.ts), so an export sounds like
// the timeline. Applied to a clip's KEPT part (after its trim), whose start and
// end are where the fades run from and to.
//
// AQU-2664: the volume is the take's GAIN as lib/audio/take-gain.ts works it
// out, in its stage order — the evening-out correction, then its own volume —
// the one rule the mixer reads too; then its fades. The peak guard is not
// here: it holds the SUM under full scale where the clips meet, once, as the
// mixer's limiter does on playback (AQU-2488: as-heard/peak-guard.ts).

import { takeGainDb, type TakeGainFields } from "@/lib/audio/take-gain"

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
  return Boolean(att && (exportGainDb(att) !== 0 || (att.fadeInMs ?? 0) > 0 || (att.fadeOutMs ?? 0) > 0))
}

/** The kept part with its volume and fades applied (a copy); untouched when flat. */
export function applyClipLevelPcm(kept: Float32Array, rate: number, att: ClipLevelFields | null | undefined): Float32Array {
  if (!hasClipLevel(att)) return kept
  const g = Math.pow(10, exportGainDb(att!) / 20)
  const fin = Math.round(((att!.fadeInMs ?? 0) / 1000) * rate)
  const fout = Math.round(((att!.fadeOutMs ?? 0) / 1000) * rate)
  const n = kept.length
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let f = g
    if (fin > 0 && i < fin) f *= i / fin
    if (fout > 0 && i > n - fout) f *= Math.max(0, (n - i) / fout)
    out[i] = kept[i] * f
  }
  return out
}
