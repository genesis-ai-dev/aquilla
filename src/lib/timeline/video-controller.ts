// Commanding the linked picture from outside the pane. (AQU-646 round 5)
//
// `video-clock.ts` is the picture talking; this is the picture listening. The
// bottom playback bar has to DRIVE the transport it reports — play, pause,
// scrub, rate, volume — and until now the only channel to the video element was
// a play/pause nonce and a seek stamp threaded as props through the workspace.
//
// A registered controller rather than more props, following the
// `ActiveAudioController` idiom in `lib/audio/audio-coordinator.ts`: the pane
// owns the element and registers a small delegating object that reads it live,
// so a caller never holds a render-time snapshot of a media element's state.
//
// The play/pause NONCE stays for Space. It is a toggle against the element's
// own `paused`, which cannot drift out of step with the native controls the way
// a desired-state command can — see MediaVideoPane's togglePlay effect.

import { useSyncExternalStore } from "react"

export interface VideoController {
  play: () => void
  pause: () => void
  /** True while the element is actually paused. Read live. */
  isPaused: () => boolean
  seek: (sec: number) => void
  setRate: (rate: number) => void
  setVolume: (volume: number) => void
  /**
   * AQU-2501 (stage 2): HOLD the transport — the play queue asks while a take
   * due over it is not ready ("Play never runs ahead of what it has to play").
   * On: stop (or stay stopped), keeping the person's intent. While held, the
   * person's Pause and Play only change that intent, and are told to the queue
   * (`tellHeldIntent`), which decides — the transport is never started here.
   * Off: carry on if the intent is to play and `play` says so, or stay stopped.
   * What the bar shows meanwhile is `useTransportHeld` (stage 2 review,
   * finding 6).
   */
  hold?: (on: boolean, play?: boolean) => void
}

// ── AQU-2501 (stage 2 review, finding 6): the hold, as the person sees it ──
// ONE state for the person whatever the transport is (a film, or the clock of
// a file with neither): while the queue holds it and the person means it to
// play, the bar shows "playing" and then, by the hold's one rule, "loading" —
// never "paused" — and its button means Pause. The queue sets this; the bar's
// transport reads it (transport.ts).

export type TransportHeld = "playing" | "loading" | null
let held: TransportHeld = null
const heldListeners = new Set<() => void>()

export function setTransportHeld(next: TransportHeld): void {
  if (held === next) return
  held = next
  for (const l of heldListeners) l()
}

export function getTransportHeld(): TransportHeld {
  return held
}

export function useTransportHeld(): TransportHeld {
  return useSyncExternalStore(
    (l) => {
      heldListeners.add(l)
      return () => { heldListeners.delete(l) }
    },
    () => held,
    () => null,
  )
}

/** The queue, while it holds the transport: told the person's Play (true) and Pause (false). */
let heldIntent: ((play: boolean) => void) | null = null

export function setHeldIntentListener(listener: ((play: boolean) => void) | null): void {
  heldIntent = listener
}

/** A controller, held: the person pressed Play or Pause (any of its ways). */
export function tellHeldIntent(play: boolean): void {
  heldIntent?.(play)
}

let current: VideoController | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The pane registers on mount. One picture is on screen at a time. */
export function setVideoController(controller: VideoController): void {
  if (current === controller) return
  current = controller
  notify()
}

/** Guarded so a late unmount cannot clear a newer pane's registration. */
export function clearVideoControllerIf(controller: VideoController): void {
  if (current !== controller) return
  current = null
  notify()
}

export function getVideoController(): VideoController | null {
  return current
}

export function useVideoController(): VideoController | null {
  return useSyncExternalStore(subscribe, () => current, () => null)
}
