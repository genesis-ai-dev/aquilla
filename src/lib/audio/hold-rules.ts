// AQU-2501 (Sam, Nov 10), stage 2 of the playback rebuild: "Play never runs
// ahead of what it has to play." When something a moment needs is not ready —
// a take not decoded yet, the original's player not seeked, the audio clock
// asleep — Play HOLDS everything together, like a video buffering, and carries
// on together when it is (play-queue.ts, "the hold"). Two numbers govern every
// hold, whatever it waits for, in both timings and under a film:
//
// (Its own module so the film's driver can use the same patience without
// importing the queue, which is enormous and mocked across half the suite.)

/**
 * The one "loading" rule: a hold says "loading", naming the line it waits
 * for, once it has lasted this long — so a hold of a few milliseconds (a take
 * that lands a moment late) never flashes. Until then the transport still
 * says "playing". (It was a line change's wait before it said "loading",
 * `PROG_LINE_WAIT_MS`; the held clock's 1 s and a start's "at once" are gone.)
 */
export const HOLD_SAYS_LOADING_MS = 250

/**
 * The one patience: a hold waits this long for what it is waiting for, then
 * Play moves on past that one thing and says which line it skipped. A thing
 * known never to come (its clip missing, a format the browser refuses) is
 * moved past at once. (It was the readiness gate's patience,
 * `GATE_TIMEOUT_MS`; the held clock's 6 s, which stacked on it, and the
 * film's own 4 s readiness wait are gone.)
 */
export const HOLD_PATIENCE_MS = 6_000
