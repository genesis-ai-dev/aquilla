// Pacing for ElevenLabs speech requests (AQU-2924).
//
// ElevenLabs refuses requests over an account's limit with a 429
// (https://elevenlabs.io/docs/eleven-api/resources/errors): too many at once,
// too many in a short time, or its own service busy. Our sync-worker has a
// limit of its own, also a 429. A refused request made no audio and cost
// nothing, so the line waits and is sent again. NOTHING ELSE is ever sent
// again: a timeout or a lost answer may already have been spoken, and paid for.

import { ElevenLabsError } from "./errors"

/** Speech requests out at once from this tab: the smallest plan allows two
 *  (https://elevenlabs.io/docs/help-center/technical/api-error-code-429). */
const MAX_AT_ONCE = 2
/** Waits between tries when the answer doesn't say how long. */
const BACKOFF_MS = [2_000, 4_000, 8_000, 16_000]
/** The longest wait an answer may ask for in a run, which has a Stop. Our own
 *  limit is per 15 minutes. */
const MAX_WAIT_MS = 16 * 60_000
/** …and for one line, which has none: longer than this, say so instead. */
const MAX_WAIT_WITHOUT_STOP_MS = 60_000

const stoppedError = () => new DOMException("Stopped while waiting for ElevenLabs", "AbortError")

/** `work` was stopped by its run's Stop, not by a failure. */
export function isStopped(error: unknown, signal: AbortSignal | undefined): boolean {
  return Boolean(signal?.aborted) && error instanceof DOMException && error.name === "AbortError"
}

let out = 0
const queue: (() => void)[] = []

async function takeTurn(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw stoppedError()
  if (out < MAX_AT_ONCE) {
    out++
    return
  }
  await new Promise<void>((resolve, reject) => {
    const go = () => {
      signal?.removeEventListener("abort", stop)
      resolve()
    }
    const stop = () => {
      queue.splice(queue.indexOf(go), 1)
      reject(stoppedError())
    }
    queue.push(go)
    signal?.addEventListener("abort", stop, { once: true })
  })
}

/** Hand the turn straight to the next in line, if any. */
function endTurn(): void {
  const next = queue.shift()
  if (next) next()
  else out--
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(stoppedError())
    const stop = () => {
      clearTimeout(timer)
      reject(stoppedError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop)
      resolve()
    }, ms)
    signal?.addEventListener("abort", stop, { once: true })
  })
}

/** A wait of a line already paid for in part. Stop ends it only when more is
 *  left than a line nobody can stop would wait. */
function waitPaidFor(ms: number, refused: ElevenLabsError, signal?: AbortSignal): Promise<void> {
  const until = Date.now() + ms
  return new Promise((resolve, reject) => {
    const stop = () => {
      if (until - Date.now() <= MAX_WAIT_WITHOUT_STOP_MS) return
      clearTimeout(timer)
      reject(refused)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop)
      resolve()
    }, ms)
    signal?.addEventListener("abort", stop, { once: true })
  })
}

export interface PacedStop {
  /** The run's Stop. It ends the waiting, never a request already out: its
   *  audio is being paid for, so it is kept. */
  signal?: AbortSignal
  /** Part of this line is already paid for (its speech, or another card of its
   *  take), so Stop lets the rest of it finish: left half done, the next run
   *  would pay for that part again. */
  paidFor?: boolean
}

/**
 * Send one speech request, in turn, and again while it is refused for going
 * too fast. `prepare` runs before each try (a wait can outlast a sync token)
 * and returns the request.
 */
export async function sendPaced<T>(prepare: () => Promise<() => Promise<T>>, { signal, paidFor }: PacedStop = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const request = await prepare()
    await takeTurn(paidFor ? undefined : signal)
    let refused: ElevenLabsError
    try {
      return await request()
    } catch (error) {
      if (!(error instanceof ElevenLabsError) || error.failure !== "rate limited" || attempt >= BACKOFF_MS.length) throw error
      refused = error
    } finally {
      endTurn()
    }
    const asked = refused.retryAfterSeconds
    const ms = asked != null ? asked * 1000 : BACKOFF_MS[attempt]
    const running = signal && !(paidFor && signal.aborted)
    if (ms > (running ? MAX_WAIT_MS : MAX_WAIT_WITHOUT_STOP_MS)) throw refused
    // Spread out, so lines refused together don't come back together.
    const pause = ms + Math.random() * 1_000
    await (paidFor ? waitPaidFor(pause, refused, signal) : wait(pause, signal))
  }
}
