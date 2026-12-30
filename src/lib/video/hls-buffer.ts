// How far ahead the Film panel's player loads. (AQU-2273)
//
// Left to the library, a streamed film loads 30 s ahead at the very least, and
// for a low-bitrate rendition far more: hls.js grows the window until it holds
// `maxBufferSize` (60 MB) of video, up to ten minutes. It does that whether or
// not the film is playing, so simply opening a film and leaving it paused cost
// 35–50 MB. On a phone hotspot or an iPad that is the whole problem.
//
// One rule, two inputs:
// - paused: load only the segment under the playhead and a few seconds after
//   it (at least 8 s, or a segment plus 2 s), so a seek or a press of Play starts at once without the rest;
// - playing: the library's own buffering, or half a minute with Save data on.
//
// A slow link is NOT a reason to load less. It needs more in hand, not less, so
// only Save data (the browser's or the app's own) narrows a playing film. And
// once a film has stalled, pausing it lets it load ahead as it always did:
// that is how someone on a weak link gets through it.
//
// Changed on the running player (hls.js reads these from its config on every
// tick), never by rebuilding it — a rebuild would drop what is loaded and stall.
//
// Fallback: where the browser says nothing about Save data (Safari, Firefox),
// the app's own switch (Preferences) is what counts.

import type { NetworkConditions } from "@/lib/net/prefetch-policy"

/** Paused, at the least: enough that Play starts on a segment or more already
 *  loaded, while the next one (which can take about as long to fetch as it
 *  lasts, at 720p) is on its way — so pressing Play neither drops quality nor
 *  stalls. Also the window when the playlist's segment length is not known yet. */
export const PAUSED_MIN_AHEAD_SEC = 8

/** Paused: a whole segment plus two seconds, and never under the minimum.
 *  `targetDuration` is the playlist's longest segment, null until it loads. */
export function pausedAheadSec(targetDuration: number | null | undefined): number {
  if (targetDuration == null || !Number.isFinite(targetDuration) || targetDuration <= 0) return PAUSED_MIN_AHEAD_SEC
  return Math.max(PAUSED_MIN_AHEAD_SEC, targetDuration + 2)
}

/** Playing with Save data on: enough to ride out a dip, not minutes of film the
 *  person may never watch. In FILM seconds, as all of the library's buffer
 *  settings are, so at 2x speed it covers 15 s of real time. */
export const SAVE_DATA_AHEAD_SEC = 30

/** The two settings that bound the forward buffer. Both are needed:
 *  `maxBufferLength` is only the floor the 60 MB rule grows from. */
export interface ForwardBuffer {
  maxBufferLength: number
  maxMaxBufferLength: number
}

/** Save data, from the browser's hint or the app's own switch. */
export function savesData(conditions: NetworkConditions | null | undefined, saveDataSwitch: boolean): boolean {
  return saveDataSwitch || conditions?.saveData === true
}

/**
 * The forward buffer to use now. `normal` is what the player had before we
 * narrowed it — the library's own settings — and is what playing returns to.
 * `stalled`: this film has already run dry while playing, so a pause is a
 * chance to load ahead, not a reason to stop.
 */
export function forwardBuffer(
  { paused, saveData, stalled = false, targetDuration = null }: {
    paused: boolean
    saveData: boolean
    stalled?: boolean
    targetDuration?: number | null
  },
  normal: ForwardBuffer,
): ForwardBuffer {
  const ahead = paused && !stalled ? pausedAheadSec(targetDuration) : saveData ? SAVE_DATA_AHEAD_SEC : null
  if (ahead == null) return normal
  // Never wider than normal: a caller that already asked for less keeps it.
  return {
    maxBufferLength: Math.min(ahead, normal.maxBufferLength),
    maxMaxBufferLength: Math.min(ahead, normal.maxMaxBufferLength),
  }
}
