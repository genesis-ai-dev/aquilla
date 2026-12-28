// The safety net under Live: the open project is read on a timer too, because a socket can miss a frame or sit
// half-open. Every 2 minutes while the socket is open (Live carries the changes; this only catches what it missed),
// every 30 seconds while it is closed or still connecting. Nothing while there's no connection (coming back online
// syncs at once on its own). The website polls the same way under its socket.

export const POLL_LIVE_MS = 120_000
export const POLL_NO_SOCKET_MS = 30_000

export type PollClock = {
  now(): number
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(id: unknown): void
}

const realClock: PollClock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
}

export type PollOptions = {
  /** Whether the Live socket is open now. */
  socketOpen(): boolean
  /** Whether there's a connection at all. */
  online(): boolean
  /** One round: send what waits, read others' changes, recordings and rules. */
  run(): void
  clock?: PollClock
}

/** Starts the timer; returns stop. The first round is the caller's (opening a project syncs at once). */
export function startPolling(o: PollOptions): () => void {
  const clock = o.clock ?? realClock
  let last = clock.now()
  // A tick every 5 s decides: cheap, and a socket that drops is covered within 30 s of its last round
  const id = clock.setInterval(() => {
    if (!o.online()) return
    const every = o.socketOpen() ? POLL_LIVE_MS : POLL_NO_SOCKET_MS
    if (clock.now() - last < every - 1_000) return
    last = clock.now()
    o.run()
  }, 5_000)
  return () => clock.clearInterval(id)
}
