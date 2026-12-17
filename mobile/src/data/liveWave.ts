// The recorder's waveforms, drawn the laptop's way (src/components/AudioRecorder/AudioWaveform.tsx and
// src/lib/audio/live-take-shape.ts): while recording, the take so far from the loudest of every 20 ms, scaled to the
// loudest moment so far; after Stop, the take's file read at the timeline's detail and scaled the same way, so Stop
// hands over to a picture that looks like what you were watching.
//
// Dec 14 (S23): the live picture came from one level every 100 ms (the screen's tick), so a 6-second take was 57
// levels stretched across 800 pixels: flat-topped blocks. The native recorder now measures every 20 ms itself
// (Modules/AudioNative Recorder.kt, LevelWindows) and the screen takes all of them each tick.

/** Live levels a second (Modules/AudioNative PeakFold.kt LevelWindows.LEVELS_PER_SEC). */
export const LEVELS_PER_SEC = 50
/** The laptop's floor for scaling a quiet take (src/lib/audio/live-take-shape.ts LIVE_PEAK_FLOOR). */
export const LIVE_PEAK_FLOOR = 0.05
/** At most this many levels cross to the native view each tick (it draws one column per pixel anyway). */
export const LIVE_MAX_POINTS = 1024

/** At most `n` levels, each the loudest of its stretch (a new array every call). */
export function thinMax(levels: ArrayLike<number>, n: number): number[] {
  if (levels.length <= n) return Array.from(levels)
  const out = new Array<number>(n)
  const per = levels.length / n
  for (let i = 0; i < n; i++) {
    let m = 0
    const to = Math.max(Math.floor(i * per) + 1, Math.floor((i + 1) * per))
    for (let j = Math.floor(i * per); j < to; j++) if (levels[j]! > m) m = levels[j]!
    out[i] = m
  }
  return out
}

/** Levels scaled so the loudest reaches the top (never scaled up by more than 1 / LIVE_PEAK_FLOOR). */
export function scaleToLoudest(levels: number[]): number[] {
  let loudest = 0
  for (const v of levels) if (v > loudest) loudest = v
  const k = 1 / Math.max(loudest, LIVE_PEAK_FLOOR)
  return levels.map((v) => Math.min(1, v * k))
}

/** What the live waveform draws: every level so far (thinned for a long take), scaled to the loudest so far. */
export function liveShape(levels: ArrayLike<number>, maxPoints = LIVE_MAX_POINTS): number[] {
  return scaleToLoudest(thinMax(levels, maxPoints))
}
