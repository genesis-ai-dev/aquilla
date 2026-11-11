// AQU-2501 (review 2, Nov 9): how long a player takes to SOUND after it is told
// to play. A media element is not a clock: told to play, it makes its first
// sound a moment later — about 40 ms in Chromium and 120 ms in WebKit for a
// player that is ready, much the same every time in one browser. Following the
// recordings, the programme knows each line's moment ahead of time, so every
// player it needs at a known moment is told to play this long BEFORE it
// (play-queue.ts, "started early"), and sounds on the moment.
//
// The figure is measured, not assumed: each start the queue makes of a ready
// player is timed (told to play → moving, back-reckoned from its position, so a
// late look still measures right) and kept, per kind of player. The estimate
// is the median of the last few, with the first guess counted among them until
// there are enough, so one odd start never moves it; a start far beyond any
// browser's (a player that was buffering) is not a start delay and is not kept.
// Where one kind has too few starts yet, the other kind's stand in: one browser
// starts its players alike.

/** The players the programme starts early: a line's own take, and the original. */
export type PlayerKind = "take" | "original"

/** The guess before anything is measured: Chromium's figure, the lower of the
 *  two. Guessing low costs a start that is late (the clock follows it, and
 *  the next start is measured); guessing high would start a player AHEAD of
 *  its moment, over the end of the take before it. */
export const START_DELAY_FIRST_GUESS_SEC = 0.04

/** A start slower than this is a player that was not ready (buffering, a
 *  seek still loading), not its start delay: it is not kept. WebKit's ready
 *  players start in about 120 ms; this leaves twice that. */
export const START_DELAY_MAX_SEC = 0.25

/** How many of the latest starts the median is taken over, per kind. Five:
 *  enough that one odd start never moves it, few enough to follow a browser
 *  that changes (a context woken, an output device changed). */
const START_DELAY_KEEP = 5

const starts: Record<PlayerKind, number[]> = { take: [], original: [] }

/** A ready player of this kind took `sec` from play() to its first sound. */
export function noteStartDelay(kind: PlayerKind, sec: number): void {
  if (!Number.isFinite(sec) || sec < 0 || sec > START_DELAY_MAX_SEC) return
  const kept = starts[kind]
  kept.push(sec)
  if (kept.length > START_DELAY_KEEP) kept.shift()
}

/** How long before its moment a player of this kind is told to play. */
export function startDelaySec(kind: PlayerKind): number {
  const own = starts[kind]
  const other = starts[kind === "take" ? "original" : "take"]
  // Too few of its own: one browser starts its players alike.
  const measured = own.length >= 2 || other.length === 0 ? own : [...other, ...own].slice(-START_DELAY_KEEP)
  const all = [START_DELAY_FIRST_GUESS_SEC, ...measured].slice(-START_DELAY_KEEP)
  const sorted = [...all].sort((a, b) => a - b)
  // The lower middle of an even count: late rather than early (see the guess).
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

/** @internal — test isolation. */
export function __resetStartDelaysForTests(): void {
  starts.take = []
  starts.original = []
}
