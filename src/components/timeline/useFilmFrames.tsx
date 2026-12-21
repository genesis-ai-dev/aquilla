// The film track's frames (AQU-2253): a hidden, muted copy of the film, only
// ever seeked, that draws each tile's moment into a small picture. See
// lib/timeline/film-frames for why frames come from here and what they cost.

import { isTouchDevice } from "@/lib/audio/decode-budget"
import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useHlsVideo } from "@/hooks/useHlsVideo"
import { useMediaPictureUrl } from "@/hooks/useMediaPictureUrl"
import type { FrontierSession } from "@/lib/frontier/types"
import { referencePrefetchAllowed } from "@/lib/net/prefetch-policy"
import { useSaveData } from "@/lib/net/save-data"
import {
  drawnFrameKind,
  drawUntilPictured,
  FilmFrameQueue,
  FrameTimeoutError,
  FrameUnavailableError,
  type CaptureFrame,
  type DrawnFrame,
} from "@/lib/timeline/film-frames"
import { filmFrameStore } from "@/lib/timeline/film-frame-store"
import { setVideoDurationSec } from "@/lib/timeline/video-duration"
import { youTubeVideoId } from "@/lib/video/youtube"

/** The picture each frame is drawn at: board 56's 58 × 36 tile at 2× (and a
 *  little over), so it stays sharp on a high-density screen. */
export const FILM_FRAME_W = 128
export const FILM_FRAME_H = 80
/** Never decode more than this for a 128 px picture: the smallest rendition. */
const GRABBER_MAX_HEIGHT = 240
/** Three frames at 25 fps: see `videoFrameCapture`. */
const FRAME_NUDGE_SEC = 0.12
/** How long one seek may take before that frame is given up on. */
const SEEK_PATIENCE_MS = 8000
/** How long to wait for a seeked frame to reach the screen before drawing it
 *  anyway, and between the tries of a blank draw. */
const PRESENT_PATIENCE_MS = 250
/** How long the one-time play before the first frame may take. */
const PRIME_PATIENCE_MS = 2000
/** AQU-2837: frames for a film that is not a stream. Each one seeks the
 *  original file (1080p, say), not a 240p rendition, so it costs far more;
 *  past this many, a tile shows the nearest frame there is. */
export const NON_STREAM_MAX_FRAMES = 40
/** q238: a computer has the memory and the decoder for twice as many. */
export const NON_STREAM_MAX_FRAMES_COMPUTER = 80

/** Is this address an HLS stream (its frames come from the 240p rendition)? */
export function isStreamSrc(src: string): boolean {
  return /\.m3u8(?:[?#]|$)/i.test(src)
}

function waitFor(video: HTMLVideoElement, event: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let timer = 0
    const done = (ok: boolean) => {
      window.clearTimeout(timer)
      video.removeEventListener(event, onEvent)
      video.removeEventListener("error", onError)
      resolve(ok)
    }
    const onEvent = () => done(true)
    const onError = () => done(false)
    video.addEventListener(event, onEvent)
    video.addEventListener("error", onError)
    timer = window.setTimeout(() => done(false), ms)
  })
}

/**
 * Watch for the element's next frame on screen; the function returned waits
 * for it, at most `ms` longer. Safari can say `seeked` before the new frame is
 * painted, and a draw then comes back black. Started before the seek, so a
 * browser that paints first and says `seeked` after costs no wait at all.
 * Where there is no requestVideoFrameCallback, the next paint.
 */
function watchNextFrame(video: HTMLVideoElement): (ms: number) => Promise<void> {
  if (!("requestVideoFrameCallback" in video)) {
    return () => new Promise((resolve) => window.requestAnimationFrame(() => resolve()))
  }
  let shown = false
  let wake = () => {}
  let handle = video.requestVideoFrameCallback(() => {
    handle = 0
    shown = true
    wake()
  })
  return (ms) =>
    new Promise((resolve) => {
      if (shown) return resolve()
      const timer = window.setTimeout(() => {
        if (handle) video.cancelVideoFrameCallback(handle)
        handle = 0
        resolve()
      }, ms)
      wake = () => {
        window.clearTimeout(timer)
        resolve()
      }
    })
}

/**
 * Play the hidden film for a moment, once, before its first frame. Safari may
 * not decode pictures for a canvas from a film that was only ever loaded for
 * its metadata and never played. Muted, so no browser refuses it; one that
 * does (a "never auto-play" setting) still gets the seeks.
 */
async function primeOnce(video: HTMLVideoElement): Promise<void> {
  const played = video.play().then(
    () => true,
    () => false,
  )
  await Promise.race([played, new Promise((r) => window.setTimeout(r, PRIME_PATIENCE_MS))])
  video.pause()
}

/**
 * Where to seek for a tile's moment: a hair past it, and never into the film's
 * last moments. Tile moments sit on a whole-second grid, and so do a stream's
 * segment boundaries, but a segment's first picture lands a frame or two after
 * its boundary — so a seek exactly onto one fetched the segment before it as
 * well (measured on The Chosen 101: 37 segments for 29 frames at the farthest
 * zoom; three frames later, 29).
 */
export function captureSeekSec(sec: number, duration: number): number {
  const wanted = sec + FRAME_NUDGE_SEC
  return Number.isFinite(duration) && duration > 0 ? Math.min(wanted, Math.max(0, duration - 0.1)) : wanted
}

/** A canvas read that a film from a server that does not allow it refuses. */
function readable<T>(read: () => T): T {
  try {
    return read()
  } catch {
    throw new FrameUnavailableError("the film's pictures cannot be read here")
  }
}

/**
 * Seek the hidden film to `sec` and draw what it shows there, cropped to fill
 * the picture the way a tile's `object-fit: cover` would.
 */

export function videoFrameCapture(video: HTMLVideoElement): CaptureFrame {
  const canvas = document.createElement("canvas")
  canvas.width = FILM_FRAME_W
  canvas.height = FILM_FRAME_H
  const ctx = canvas.getContext("2d")
  let primed: Promise<void> | null = null
  return async (sec) => {
    if (!ctx) throw new FrameUnavailableError("no canvas")
    if (video.error) throw new FrameUnavailableError("the film did not load")
    primed ??= primeOnce(video)
    await primed
    const at = captureSeekSec(sec, video.duration)
    if (Math.abs(video.currentTime - at) > 0.01) {
      const shown = watchNextFrame(video)
      const landed = waitFor(video, "seeked", SEEK_PATIENCE_MS)
      video.currentTime = at
      const ok = await landed
      await shown(ok ? PRESENT_PATIENCE_MS : 0)
      // AQU-2837: on a slow link a seek can outlast its patience. That is the
      // connection, not the film: asked again later, never a failure.
      if (!ok) {
        if (video.error) return null
        throw new FrameTimeoutError()
      }
    }
    if (video.readyState < 2 && !(await waitFor(video, "loadeddata", SEEK_PATIENCE_MS))) {
      if (video.error) return null
      throw new FrameTimeoutError()
    }
    const vw = video.videoWidth
    const vh = video.videoHeight
    if (!vw || !vh) return null
    const scale = Math.max(FILM_FRAME_W / vw, FILM_FRAME_H / vh)
    const sw = FILM_FRAME_W / scale
    const sh = FILM_FRAME_H / scale
    // Cleared first, so a draw that finds no frame shows as empty, not as the
    // last tile's picture.
    const draw = (): DrawnFrame => {
      ctx.clearRect(0, 0, FILM_FRAME_W, FILM_FRAME_H)
      ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, FILM_FRAME_W, FILM_FRAME_H)
      return drawnFrameKind(readable(() => ctx.getImageData(0, 0, FILM_FRAME_W, FILM_FRAME_H).data))
    }
    const kind = await drawUntilPictured(draw, () => watchNextFrame(video)(PRESENT_PATIENCE_MS))
    if (kind === "empty") return null
    return readable(() => canvas.toDataURL("image/jpeg", 0.72))
  }
}

export interface FilmFrames {
  /** The picture for a tile's moment, or null while there is none. The same
   *  function always: a strip redraws on `subscribe` (AQU-2837), so a frame
   *  arriving redraws the lane alone, not the editor around it. */
  frameFor(sec: number): string | null
  /** The moments in view, in the order to fetch them. */
  want(secs: readonly number[]): void
  /** Told when a frame arrives; `version` moves with each. */
  subscribe(listener: () => void): () => void
  version(): number
  /** AQU-2837: fetch nothing while something plays. */
  setPaused(on: boolean): void
  /** The hidden element, to be rendered once somewhere in the lane. */
  grabber: ReactNode
}

export function useFilmFrames({
  src: storedSrc,
  fileId,
  projectId,
  session,
  enabled,
}: {
  src: string
  fileId: string
  projectId?: string
  session?: FrontierSession | null
  /** False: draw the plain strip (a test, a low-data link). */
  enabled: boolean
}): FilmFrames {
  const videoRef = useRef<HTMLVideoElement>(null)
  // A YouTube picture is an embed, not footage we can read: the plain strip.
  // So is a link the browser says to be sparing with (Data Saver, 2G) — the
  // same rule the app's other speculative fetches follow.
  const youTube = youTubeVideoId(storedSrc) != null
  const [allowed] = useState(() => referencePrefetchAllowed())
  // AQU-2836: and the app's Save data switch, live (Safari gives no hint).
  const saveData = useSaveData().on
  const active = enabled && allowed && !saveData && !youTube && Boolean(storedSrc)
  const src = useMediaPictureUrl({ src: storedSrc, projectId, fileId, session, retryKey: 0 }) ?? ""
  const stream = useHlsVideo(videoRef, active ? src : null, {
    maxHeight: GRABBER_MAX_HEIGHT,
    bufferSec: 0.25,
    enabled: active,
  })
  // Not disposed on unmount: its frames live in the per-film cache, and the
  // capture is detached below, so a queue left behind simply goes quiet.
  // AQU-2837: with the frames kept on this device, so a reload fetches none.
  const queue = useMemo(() => new FilmFrameQueue(storedSrc, undefined, { store: filmFrameStore }), [storedSrc])
  // AQU-2837: a film that is not a stream gives each frame from its original.
  const isStream = stream.pipeline === "hls" || isStreamSrc(src) || isStreamSrc(storedSrc)
  useEffect(() => {
    queue.setMaxFrames(isStream ? null : isTouchDevice() ? NON_STREAM_MAX_FRAMES : NON_STREAM_MAX_FRAMES_COMPUTER)
  }, [queue, isStream])

  // The capture is attached once the hidden film can say how big it is.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    // The film bundle's browser pass (Nov 27): a fast or cached film can know
    // its size before React listens to the element (MediaVideoPane's
    // `takeMetadata`), and `loadedmetadata` never comes again: taken here.
    const video = videoRef.current
    if (active && video && video.readyState >= 1) {
      setVideoDurationSec(storedSrc, video.duration)
      setReady(true)
    } else {
      setReady(false)
    }
  }, [src, active, storedSrc, stream.pipeline])
  useEffect(() => {
    const video = videoRef.current
    if (!ready || !video) return
    queue.attach(videoFrameCapture(video))
    return () => queue.attach(null)
  }, [ready, queue])

  // The console seam: what the frames are costing, beside __aqVideoState.
  useEffect(() => {
    if (!import.meta.env.DEV || typeof window === "undefined") return
    ;(window as unknown as Record<string, unknown>).__aqFilmFrames = () => ({
      src: storedSrc,
      pipeline: stream.pipeline,
      active,
      ...queue.stats(),
    })
    return () => {
      delete (window as unknown as Record<string, unknown>).__aqFilmFrames
    }
  }, [queue, storedSrc, stream.pipeline, active])

  const frameFor = useCallback((sec: number) => queue.get(sec), [queue])
  const want = useCallback((secs: readonly number[]) => queue.want(secs), [queue])
  const subscribe = useCallback((listener: () => void) => queue.subscribe(listener), [queue])
  const version = useCallback(() => queue.version(), [queue])
  const setPaused = useCallback((on: boolean) => queue.setPaused(on), [queue])

  const grabber = active && src ? (
    <video
      ref={videoRef}
      // The pipeline is part of the identity, as in the Film panel: the
      // streaming player and the browser never share an element.
      key={`${src}#${stream.pipeline}`}
      src={stream.pipeline === "hls" ? undefined : src}
      data-testid="tl-film-grabber"
      aria-hidden
      tabIndex={-1}
      muted
      playsInline
      preload="metadata"
      // Read back into a canvas, so it must be fetched as a CORS request; a
      // server that refuses gives the plain strip, not a broken one.
      crossOrigin={stream.pipeline === "hls" ? undefined : "anonymous"}
      disablePictureInPicture
      // Not opacity 0: Safari may skip painting frames for an element it can
      // see is invisible, and a canvas drawn from one gets black (AQU-2253).
      className="pointer-events-none absolute left-0 top-0 h-[2px] w-[2px] opacity-[0.01]"
      onLoadedMetadata={(e) => {
        setVideoDurationSec(storedSrc, e.currentTarget.duration)
        setReady(true)
      }}
      onError={() => queue.attach(() => Promise.reject(new FrameUnavailableError("the film did not load")))}
    />
  ) : null

  return { frameFor, want, subscribe, version, setPaused, grabber }
}

/**
 * The editor's one set of film frames, shared by every copy of the film's lane.
 *
 * The timeline draws its lanes in columns (the horizontal list), and each
 * mounted column draws its own copy of the film's lane over its own stretch of
 * time. A grabber in each copy would load the film once per column and mint a
 * clip address per column. So the editor holds the one `useFilmFrames`,
 * renders its grabber once, and hands the lanes this: the pictures, and a way
 * for each copy to say which moments IT shows. The queue fetches them all.
 */
export interface FilmFrameSource {
  frameFor(sec: number): string | null
  /** This copy's moments in view, replacing its last; none, when it goes. */
  wantFor(owner: object, secs: readonly number[]): void
  /** AQU-2837: each lane subscribes itself, so a frame redraws the lanes. */
  subscribe(listener: () => void): () => void
  version(): number
}

export const FilmFramesContext = createContext<FilmFrameSource | null>(null)

export function useSharedFilmFrames(frames: FilmFrames): FilmFrameSource {
  const ownersRef = useRef(new Map<object, readonly number[]>())
  const { frameFor, want, subscribe, version } = frames
  const wantFor = useCallback(
    (owner: object, secs: readonly number[]) => {
      const owners = ownersRef.current
      if (secs.length === 0) owners.delete(owner)
      else owners.set(owner, secs)
      want([...owners.values()].flat())
    },
    [want],
  )
  return useMemo(() => ({ frameFor, wantFor, subscribe, version }), [frameFor, wantFor, subscribe, version])
}
