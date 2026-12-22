// Where the film track's frames come from (AQU-2253). DOM-free, so the queue,
// the cache and the give-up rule are testable; the capture itself is handed in.
//
// THE CHOICE, AND WHY. Aquilla's films are HLS streams (a master.m3u8 with
// renditions from 480p to 4K, 4-second fMP4 segments). Their masters carry no
// thumbnail track — no I-frame playlist (EXT-X-I-FRAME-STREAM-INF), no image
// playlist (EXT-X-IMAGE-STREAM-INF) — and nothing else on offer names a
// thumbnail, so there is no cheap picture to point at. The one source is the
// film itself: a hidden, muted <video> of its own (never the Film panel's,
// whose playback a seek would disturb), at the lowest rendition, seeked to
// each tile's moment and drawn into a small canvas.
//
// That costs a seek, and on a stream a segment fetch, per frame. So:
//  - only the tiles in view are asked for, left to right — the timeline
//    draws only what is in view, and so does this;
//  - one capture at a time, so the hidden element never has two seeks in
//    flight (the way hls.js wedges) and the Film panel keeps the bandwidth;
//  - every frame is kept, per film, for the session (a few KB of JPEG each,
//    a bounded number of them), so scrolling back and zooming in and out
//    reuse what was fetched; tile moments snap to a grid for exactly that;
//  - a film that will not give frames (a YouTube picture, a server that
//    refuses them, a canvas the browser will not read) stops being asked
//    after a few tries, and the strip stays its black with the sprockets.
//
// AQU-2837, for a slow hotspot and an old iPad:
//  - nothing is fetched while the film or the recordings play (`setPaused`):
//    the Film panel has the connection to itself;
//  - a film that is not a stream seeks its original (1080p, say) for every
//    frame, so it gets at most `maxFrames` (the caller's cap); past that, a
//    tile shows the nearest frame there is;
//  - frames are kept on the device (`FilmFrameStore`, IndexedDB, about 3 KB
//    each, capped), so a reload or another day fetches none of them again;
//  - a seek that timed out is the connection, not the film: it is asked again
//    later, with a growing wait, and never counts towards giving up.

/** Frames kept per film. ~3 KB each as a small JPEG: well under a megabyte. */
export const FILM_FRAME_CACHE_MAX = 300
/** Consecutive failures before a film is taken to give no frames at all. */
export const FILM_FRAME_MAX_FAILURES = 3

/** Grab the film's picture at `sec`. Resolves the picture's URL (a data: URL),
 *  or null for "not this one". Throws `FrameUnavailableError` for "never". */
export type CaptureFrame = (sec: number) => Promise<string | null>

/** The film can never give frames here (a tainted canvas, a YouTube picture). */
export class FrameUnavailableError extends Error {
  constructor(message = "frames unavailable") {
    super(message)
    this.name = "FrameUnavailableError"
  }
}

/** A seek that ran out of time: the connection, not the film (AQU-2837). */
export class FrameTimeoutError extends Error {
  constructor(message = "the frame took too long") {
    super(message)
    this.name = "FrameTimeoutError"
  }
}

/** Waits before asking again for a frame whose seek timed out. */
export const FILM_FRAME_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const

/** Frames kept on the device (AQU-2837). Reads and writes never throw. */
export interface FilmFrameStore {
  /** A film's kept frames, by moment key. */
  load(film: string): Promise<Map<string, string>>
  put(film: string, key: string, url: string): void
}

export interface FilmFrameQueueOptions {
  store?: FilmFrameStore | null
  /** At most this many frames for this film (a non-stream film). */
  maxFrames?: number
  retryDelaysMs?: readonly number[]
  /** Tests: the clock for retries. */
  setTimer?: (fn: () => void, ms: number) => unknown
}

/** More draws of one frame after a blank one, before the blank is believed. */
export const FILM_FRAME_BLANK_RETRIES = 3
/** A channel at or under this reads as black. */
const BLACK_MAX = 16

/** What one draw of the film put in the picture: nothing at all, only black,
 *  or a picture. */
export type DrawnFrame = "empty" | "black" | "picture"

/** Read a drawn picture's pixels (RGBA, as a canvas's getImageData gives). */
export function drawnFrameKind(rgba: ArrayLike<number>): DrawnFrame {
  let drawn = false
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue
    drawn = true
    if (rgba[i] > BLACK_MAX || rgba[i + 1] > BLACK_MAX || rgba[i + 2] > BLACK_MAX) return "picture"
  }
  return drawn ? "black" : "empty"
}

/**
 * Draw a frame until it shows a picture. Safari can hand back black, or
 * nothing, for a frame it has seeked to but not yet put on screen (Sam's
 * black strip, Oct 29); a beat later the same draw has the picture. So a
 * blank draw gets `FILM_FRAME_BLANK_RETRIES` more, with `settle` between them.
 * Black after all of them is the film's own (a fade, a night scene); empty
 * means the film never drew.
 */
export async function drawUntilPictured(
  draw: () => DrawnFrame,
  settle: (retry: number) => Promise<void>,
): Promise<DrawnFrame> {
  let kind = draw()
  for (let retry = 1; kind !== "picture" && retry <= FILM_FRAME_BLANK_RETRIES; retry++) {
    await settle(retry)
    kind = draw()
  }
  return kind
}

export interface FilmFrameStats {
  captured: number
  failed: number
  unavailable: boolean
  cached: number
  pending: number
  /** Time per captured frame, seek to picture, in ms. */
  avgMs: number
  maxMs: number
}

export const keyOf = (sec: number) => (Math.round(sec * 100) / 100).toFixed(2)

/** Each film's frames outlive the timeline that asked for them: switching
 *  files and back must not fetch them again. */
const caches = new Map<string, Map<string, string>>()

function cacheFor(film: string): Map<string, string> {
  let c = caches.get(film)
  if (!c) {
    c = new Map()
    caches.set(film, c)
  }
  return c
}

/** Films whose kept frames have been read from the device this session. */
const loaded = new Map<string, Promise<void>>()

export function resetFilmFramesForTests(): void {
  caches.clear()
  loaded.clear()
}

export class FilmFrameQueue {
  private readonly cache: Map<string, string>
  private wanted: number[] = []
  private busy = false
  private failures = 0
  private dead = false
  private disposed = false
  private capture: CaptureFrame | null = null
  private readonly listeners = new Set<() => void>()
  private readonly times: number[] = []
  private captured = 0
  private failed = 0
  private paused = false
  /** The moments the strips last asked for. */
  private lastWanted = new Set<string>()
  private ready = true
  private versionN = 0
  /** Timed-out moments, by key: how many times, and whether one is waiting. */
  private readonly retries = new Map<string, { tries: number; waiting: boolean }>()

  private readonly now: () => number
  private readonly film: string
  private opts: FilmFrameQueueOptions

  constructor(
    film: string,
    now: () => number = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
    opts: FilmFrameQueueOptions = {},
  ) {
    this.cache = cacheFor(film)
    this.now = now
    this.film = film
    this.opts = { ...opts }
    const store = opts.store
    if (store && film) {
      // Kept frames first: a moment already on the device is never fetched.
      this.ready = false
      let done = loaded.get(film)
      if (!done) {
        done = store.load(film).then(
          (kept) => {
            for (const [k, url] of kept) if (!this.cache.has(k) && this.cache.size < FILM_FRAME_CACHE_MAX) this.cache.set(k, url)
          },
          () => {},
        )
        loaded.set(film, done)
      }
      void done.then(() => {
        this.ready = true
        this.wanted = this.wanted.filter((sec) => !this.cache.has(keyOf(sec)))
        this.notify()
        this.pump()
      })
    }
  }

  /** Bumped whenever a frame arrives (or the film gives up): a strip that
   *  subscribes redraws on it (AQU-2837: the lane, not the whole editor). */
  version(): number {
    return this.versionN
  }

  /** While the film or the recordings play, fetch nothing (AQU-2837). */
  setPaused(on: boolean): void {
    if (this.paused === on) return
    this.paused = on
    if (!on) this.pump()
  }

  /** A cap on this film's frames (a non-stream film), or none. */
  setMaxFrames(max: number | null): void {
    if (max == null) delete this.opts.maxFrames
    else this.opts.maxFrames = max
    this.notify()
    this.pump()
  }

  /** Frames this film may still fetch, under its cap. */
  private atCap(): boolean {
    const max = this.opts.maxFrames
    return max != null && this.cache.size >= max
  }

  /** The capture to run, once there is an element ready to give pictures;
   *  null takes it away again (the element went). */
  attach(capture: CaptureFrame | null): void {
    this.capture = capture
    this.pump()
  }

  /** The picture for this moment, if it has been fetched. */
  get(sec: number): string | null {
    const own = this.cache.get(keyOf(sec))
    if (own != null) return own
    // At its cap a film fetches no more: the nearest frame stands in.
    return this.atCap() ? this.nearest(sec) : null
  }

  private nearest(sec: number): string | null {
    let best: string | null = null
    let gap = Infinity
    for (const [k, url] of this.cache) {
      const d = Math.abs(Number(k) - sec)
      if (d < gap) {
        gap = d
        best = url
      }
    }
    return best
  }

  /** The moments the strip shows right now, in the order to fetch them. Each
   *  call replaces the last: a tile scrolled out of view is no longer wanted. */
  want(secs: readonly number[]): void {
    if (this.dead || this.disposed) return
    const seen = new Set<string>()
    this.lastWanted = new Set(secs.map(keyOf))
    this.wanted = []
    for (const sec of secs) {
      const k = keyOf(sec)
      if (seen.has(k) || this.cache.has(k) || this.retries.get(k)?.waiting) continue
      seen.add(k)
      this.wanted.push(sec)
    }
    this.pump()
  }

  /** True once the film has shown it will not give frames. */
  get unavailable(): boolean {
    return this.dead
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  stats(): FilmFrameStats {
    const total = this.times.reduce((a, b) => a + b, 0)
    return {
      captured: this.captured,
      failed: this.failed,
      unavailable: this.dead,
      cached: this.cache.size,
      pending: this.wanted.length,
      avgMs: this.times.length ? Math.round(total / this.times.length) : 0,
      maxMs: this.times.length ? Math.round(Math.max(...this.times)) : 0,
    }
  }

  dispose(): void {
    this.disposed = true
    this.capture = null
    this.wanted = []
    this.listeners.clear()
  }

  private notify(): void {
    this.versionN += 1
    for (const l of this.listeners) l()
  }

  private remember(sec: number, url: string): void {
    const k = keyOf(sec)
    this.cache.delete(k)
    this.cache.set(k, url)
    this.opts.store?.put(this.film, k, url)
    while (this.cache.size > FILM_FRAME_CACHE_MAX) {
      const oldest = this.cache.keys().next()
      if (oldest.done) break
      this.cache.delete(oldest.value)
    }
  }

  private pump(): void {
    if (this.busy || this.dead || this.disposed || !this.capture || this.paused || !this.ready) return
    if (this.atCap()) {
      this.wanted = []
      return
    }
    const sec = this.wanted.shift()
    if (sec == null) return
    if (this.cache.has(keyOf(sec)) || this.retries.get(keyOf(sec))?.waiting) {
      this.pump()
      return
    }
    const capture = this.capture
    this.busy = true
    const started = this.now()
    void capture(sec)
      .then(
        (url) => {
          if (this.disposed) return
          if (url) {
            this.failures = 0
            this.retries.delete(keyOf(sec))
            this.captured += 1
            this.times.push(this.now() - started)
            if (this.times.length > 200) this.times.shift()
            this.remember(sec, url)
            this.notify()
          } else {
            this.failed += 1
            this.failures += 1
          }
        },
        (err: unknown) => {
          if (this.disposed) return
          if (err instanceof FrameTimeoutError) {
            this.retryLater(sec)
            return
          }
          this.failed += 1
          this.failures += 1
          if (err instanceof FrameUnavailableError) this.failures = FILM_FRAME_MAX_FAILURES
        },
      )
      .finally(() => {
        this.busy = false
        if (this.disposed) return
        if (this.failures >= FILM_FRAME_MAX_FAILURES) {
          this.dead = true
          this.wanted = []
          this.notify()
          return
        }
        this.pump()
      })
  }

  /** A timed-out moment: asked again after a growing wait, while still in
   *  view; after the last wait, left for the strip's black. */
  private retryLater(sec: number): void {
    const k = keyOf(sec)
    const delays = this.opts.retryDelaysMs ?? FILM_FRAME_RETRY_DELAYS_MS
    const r = this.retries.get(k) ?? { tries: 0, waiting: false }
    if (r.tries >= delays.length) return
    const wait = delays[r.tries]!
    r.tries += 1
    r.waiting = true
    this.retries.set(k, r)
    const timer = this.opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
    timer(() => {
      r.waiting = false
      if (this.disposed || this.dead || this.cache.has(k)) return
      // Only if a strip still shows it: the next `want` decides otherwise.
      if (this.lastWanted.has(k) && !this.wanted.some((s) => keyOf(s) === k)) this.wanted.push(sec)
      this.pump()
    }, wait)
  }
}
