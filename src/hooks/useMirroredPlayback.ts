// One take, one playback: a player shows, as its own, what another copy of its
// take is playing (the row's button, the Recording tab, the recorder).

import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import { getActiveAudio, otherCopyOf, subscribeActiveAudio, type ActiveAudioController } from "@/lib/audio/audio-coordinator"

export function useMirroredPlayback(
  controllerRef: RefObject<ActiveAudioController | null>,
  copyKeyRef: RefObject<() => string | null>,
  clipKey: string | null,
  timeKeyRef: RefObject<((t: number) => unknown) | undefined>,
): { mirrored: ActiveAudioController | null; mirrorPlaying: boolean; mirrorTime: number } {
  // ── One take, one playback ──────────────────────────────────────────────
  // While another copy of this take is the one last played (the Audio view
  // card above the Recording tab, the recorder over either), this copy shows
  // that playback as its own — playing or paused, at that copy's position —
  // and its button, play and scrub all go there (see play, pause, seek).
  const [mirrored, setMirrored] = useState<ActiveAudioController | null>(null)
  const [mirrorPlaying, setMirrorPlaying] = useState(false)
  const [mirrorTime, setMirrorTimeState] = useState(0)
  const lastMirrorKeyRef = useRef<{ key: unknown } | null>(null)
  const setMirrorTime = useCallback((t: number, perFrame = false) => {
    const keyOf = timeKeyRef.current
    if (keyOf) {
      const key = keyOf(t)
      if (perFrame && lastMirrorKeyRef.current && Object.is(lastMirrorKeyRef.current.key, key)) return
      lastMirrorKeyRef.current = { key }
    }
    setMirrorTimeState(t)
  }, [timeKeyRef])
  useEffect(() => {
    const self = controllerRef.current
    if (!self) return
    const check = () => {
      const other = otherCopyOf(self, copyKeyRef.current())
      setMirrored(other)
      setMirrorPlaying(Boolean(other?.isPlaying()))
      if (other?.currentTime) setMirrorTime(other.currentTime())
    }
    check()
    return subscribeActiveAudio(check)
  }, [clipKey, setMirrorTime, controllerRef, copyKeyRef])
  useEffect(() => {
    if (!mirrorPlaying || !mirrored?.currentTime) return
    let frame = requestAnimationFrame(function follow() {
      // Stale once the coordinator has moved on; the check above clears it.
      if (getActiveAudio() === mirrored) setMirrorTime(mirrored.currentTime?.() ?? 0, true)
      frame = requestAnimationFrame(follow)
    })
    return () => cancelAnimationFrame(frame)
  }, [mirrored, mirrorPlaying, setMirrorTime])
  return { mirrored, mirrorPlaying, mirrorTime }
}
