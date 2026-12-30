// AQU-2266: the player of a take whose pieces are separate recordings — a
// LangQuest version's cards (lib/audio/take-parts.ts). It plays them one after
// another as ONE take, on the take's own clock: the first sounds as soon as it
// is here, and the rest are fetched behind it, one at a time, so a weak
// connection never makes the first wait for the last.
//
// One audio element throughout, its source changed from card to card: Safari
// lets an element a press has started go on, and would refuse a new one.
//
// useCellAudio picks this or the player of one recording; everything a caller
// sees (one playback per take, mirrored copies, levels, errors) is the same.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useAccountAnalytics } from "@/hooks/useAccountAnalytics"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useT } from "@/lib/i18n/I18nProvider"
import {
  type ActiveAudioController, claimActiveAudio, clearActiveAudioIf, getActiveAudio, notifyActiveAudioChanged, otherCopyOf, playingElsewhere,
} from "@/lib/audio/audio-coordinator"
import { audioCacheEvict, audioCacheGet, audioCachePut } from "@/lib/audio/bytes-cache"
import { isRemoteMediaUrl, mediaUnreachable } from "@/lib/audio/media-reach"
import { micIsHeld } from "@/lib/audio/mic-hold"
import { audioMimeForExt } from "@/lib/audio/mime"
import {
  isMixed, mixElement, mixerVolume, mixerWakeWait, mixIfAwake, onMixerVolume, playUnmixed, setPlayerMuted, setPlayerVolume, wakeMixer,
} from "@/lib/audio/mixer"
import { getOutputContext } from "@/lib/audio/output-context"
import { decodePeaks } from "@/lib/audio/peaks"
import { peaksCacheGet, peaksCachePut } from "@/lib/audio/peaks-cache"
import { fetchPeaksSidecar, publishPeaksSidecarOnce, SIDECAR_BINS } from "@/lib/audio/peaks-sidecar"
import { makeAudioSyncTokenFetcher } from "@/lib/audio/sync-token-fetcher"
import { takeLevelsOf } from "@/lib/audio/take-level"
import { partIndexAt, partsTotalSec, type TakePart } from "@/lib/audio/take-parts"
import { fetchCellAudio, getCellAudioStreamUrl, isDenoisedAudioId, parseFrontierAudioUrl } from "@/lib/audio/upload"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { AudioError, PeaksState, UseCellAudioOptions, UseCellAudioResult } from "./useCellAudio"
import { useMirroredPlayback } from "./useMirroredPlayback"

const NO_PARTS: readonly TakePart[] = []
/** A seek lands this far inside the take's end, as on every take. */
const END_GUARD_SEC = 0.05

/** Remove noise brings the sound out this much late (its frames), so the last
 *  of it is past the recording's stated length by as much. */
const CLEANING_DELAY_SEC = 0.03

/**
 * Where on its recording a part gives way to `next`: the end of what it keeps,
 * or the recording's own. A cleaned recording runs a third of a second on in
 * silence past the length it states (denoise.ts, FLUSH_TAIL_MS), heard as a
 * pause between two cards, so it gives way where its sound is over. Not any
 * other: one that states too short a length still has sound to play.
 */
function handOverSec(part: TakePart, next: TakePart | undefined): number {
  if (part.endSec != null) return part.endSec
  const cleaned = isDenoisedAudioId(parseFrontierAudioUrl(part.url)?.audioId ?? "")
  return next && cleaned && part.lenSec > 0 ? part.startSec + part.lenSec + CLEANING_DELAY_SEC : Infinity
}

const asAudioError = (e: unknown): AudioError =>
  e && typeof e === "object" && "kind" in e
    ? (e as AudioError)
    : { kind: "download-failed", message: e instanceof Error ? e.message : String(e) }

/** The loudest of `peaks` between two fractions of them, in `bins` bins. */
export function peaksBetween(peaks: Float32Array, from: number, to: number, bins: number): Float32Array {
  const out = new Float32Array(bins)
  const [a, len] = [from * peaks.length, (to - from) * peaks.length]
  for (let i = 0; i < bins; i++) {
    const lo = Math.min(peaks.length - 1, Math.floor(a + (i * len) / bins))
    const hi = Math.max(lo + 1, Math.min(peaks.length, Math.floor(a + ((i + 1) * len) / bins)))
    for (let j = lo; j < hi; j++) if (peaks[j] > out[i]) out[i] = peaks[j]
  }
  return out
}

/** `parts` null: another player has the take, and this one does nothing. */
export function useTakePartsAudio(
  project: ProjectRecord,
  parts: readonly TakePart[] | null,
  attachments: Record<string, CodexCellAttachment> | undefined,
  fileId: string,
  opts: UseCellAudioOptions,
): UseCellAudioResult {
  const analytics = useAccountAnalytics()
  const { session } = useFrontierSession()
  const t = useT()
  const [state, setState] = useState<UseCellAudioResult["state"]>("cloud")
  const [error, setError] = useState<AudioError | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTimeState] = useState(0)
  const [peaks, setPeaks] = useState<Float32Array | null>(null)
  const [peaksState, setPeaksState] = useState<PeaksState>("idle")

  // The take: which parts, and what plays of each.
  const takeKey = parts ? `${fileId}|${parts.map((p) => `${p.audioId}@${p.startSec}-${p.endSec ?? ""}`).join("|")}` : null
  const partsRef = useRef<readonly TakePart[]>(NO_PARTS)
  partsRef.current = parts ?? NO_PARTS
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments
  const takeKeyRef = useRef(takeKey)
  takeKeyRef.current = takeKey
  const timeKeyRef = useRef(opts.timeKey)
  timeKeyRef.current = opts.timeKey
  const sessionRef = useRef(session)
  useEffect(() => { sessionRef.current = session }, [session])
  const getSyncToken = useMemo(() => makeAudioSyncTokenFetcher(() => sessionRef.current), [])

  const audioRef = useRef<HTMLAudioElement | null>(null)
  /** What the element holds: a recording's url, as its bytes or streamed. */
  const loadedRef = useRef<{ url: string; streamed: boolean } | null>(null)
  const blobUrlRef = useRef<string | null>(null)
  const heldRef = useRef(new Map<string, Promise<Uint8Array>>())
  const indexRef = useRef(0)
  /** Where the take is, in its own seconds, while no part of it is open. */
  const placeRef = useRef(0)
  /** Playing, as the person sees it: across the change from card to card too. */
  const soundingRef = useRef(false)
  /** Does the last press still want it to sound? */
  const wantRef = useRef(false)
  /** The latest opening of a part; an older one still loading gives way. */
  const openSeqRef = useRef(0)
  const openingRef = useRef(false)
  const rafRef = useRef<number | null>(null)
  const volumeRef = useRef(1)
  const lastTimeKeyRef = useRef<{ key: unknown } | null>(null)

  /** Report the playhead: at once, or per frame (skipped while `timeKey` stands). */
  const showTime = useCallback((sec: number, perFrame = false) => {
    const keyOf = timeKeyRef.current
    if (keyOf) {
      const key = keyOf(sec)
      if (perFrame && lastTimeKeyRef.current && Object.is(lastTimeKeyRef.current.key, key)) return
      lastTimeKeyRef.current = { key }
    }
    setCurrentTimeState(sec)
  }, [])

  const takeTime = useCallback((): number => {
    const a = audioRef.current
    const part = partsRef.current[indexRef.current]
    if (!a || !part || loadedRef.current?.url !== part.url || openingRef.current) return placeRef.current
    return part.atSec + Math.max(0, Math.min(a.currentTime - part.startSec, part.lenSec || Infinity))
  }, [])

  const setSounding = useCallback((on: boolean) => {
    if (soundingRef.current === on) return
    soundingRef.current = on
    setIsPlaying(on)
    notifyActiveAudioChanged()
  }, [])

  // One take, one playback: see useCellAudio, whose rules these are.
  const playRef = useRef<() => Promise<void>>(async () => undefined)
  const pauseRef = useRef<() => void>(() => undefined)
  const seekRef = useRef<(sec: number) => void>(() => undefined)
  const controllerRef = useRef<ActiveAudioController | null>(null)
  const copyKeyRef = useRef<() => string | null>(() => takeKeyRef.current)
  if (controllerRef.current === null) {
    controllerRef.current = {
      isPlaying: () => soundingRef.current,
      play: () => playRef.current(),
      pause: () => pauseRef.current(),
      clipKey: () => takeKeyRef.current,
      currentTime: () => takeTime(),
      seek: (sec) => seekRef.current(sec),
    }
  }
  const { mirrored, mirrorPlaying, mirrorTime } = useMirroredPlayback(controllerRef, copyKeyRef, takeKey, timeKeyRef)

  /** A recording's bytes: this device's copy, else downloaded and kept. */
  const bytesOf = useCallback((url: string): Promise<Uint8Array> => {
    const had = heldRef.current.get(url)
    if (had) return had
    const load = (async (): Promise<Uint8Array> => {
      if (isRemoteMediaUrl(url)) {
        const res = await fetch(url)
        if (!res.ok) throw new Error(`media fetch failed (${res.status})`)
        return new Uint8Array(await res.arrayBuffer())
      }
      const at = parseFrontierAudioUrl(url)
      if (!at) throw { kind: "pointer-invalid", message: t("audio.error.legacyLfsUnsupported", { url }) } as AudioError
      const local = await audioCacheGet(at.audioId, at.ext)
      if (local) return local
      if (await mediaUnreachable()) throw { kind: "offline-unavailable", message: t("audio.error.notAvailableOffline") } as AudioError
      if (!sessionRef.current?.jwt) throw { kind: "no-session", message: t("audio.error.notSignedIn") } as AudioError
      try {
        const bytes = await fetchCellAudio({ projectId: project.id, fileId, audioId: at.audioId, ext: at.ext, getSyncToken })
        void audioCachePut(at.audioId, at.ext, bytes)
        return bytes
      } catch (e) {
        if ((e as { status?: number } | null)?.status !== 404) throw e
        void audioCacheEvict(at.audioId, at.ext)
        throw { kind: "audio-deleted", message: t("audio.error.recordingDeleted") } as AudioError
      }
    })()
    heldRef.current.set(url, load)
    // A failed one is asked for again next time.
    load.catch(() => { if (heldRef.current.get(url) === load) heldRef.current.delete(url) })
    return load
  }, [project.id, fileId, getSyncToken, t])

  const levelOf = useCallback((part: TakePart) =>
    takeLevelsOf(attachmentsRef.current, part.audioId, (attachmentsRef.current?.[part.audioId]?.durationMs ?? 0) / 1000), [])

  /** The card's own volume and fades on the element (useCellAudio's applyLevel). */
  const applyLevel = useCallback(() => {
    const a = audioRef.current
    const part = partsRef.current[indexRef.current]
    if (!a || !part) return
    const level = levelOf(part)
    const slot = attachmentsRef.current?.[part.audioId]?.slot ?? "recording"
    if (isMixed(a)) { mixElement(a, slot, level); return }
    if (level && a.paused && !loadedRef.current?.streamed && !micIsHeld() && mixElement(a, slot, level, { unlessAsleep: true })) return
    setPlayerMuted(a, false)
    playUnmixed(a, level, volumeRef.current * mixerVolume())
  }, [levelOf])
  useEffect(() => { applyLevel() }, [attachments, applyLevel])
  useEffect(() => onMixerVolume((v) => {
    const a = audioRef.current
    if (a && !isMixed(a)) setPlayerVolume(a, volumeRef.current * v)
  }), [])

  const stopTicking = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
  }, [])

  /** Let the element go; the next play makes a new one. */
  const letGo = useCallback(() => {
    stopTicking()
    const a = audioRef.current
    if (a) {
      a.onpause = a.onplay = a.onended = a.onerror = a.ontimeupdate = null
      a.pause()
    }
    audioRef.current = null
    loadedRef.current = null
    if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current)
    blobUrlRef.current = null
  }, [stopTicking])

  const fail = useCallback((e: unknown) => {
    const err = asAudioError(e)
    analytics.captureException(e instanceof Error ? e : new Error(err.message), { audio_error_kind: err.kind })
    // Play tries again from the card that would not come.
    letGo()
    setError(err)
    setState("error")
    setSounding(false)
  }, [analytics, letGo, setSounding])

  // The element's handlers and the frame call these, whichever render made them.
  const openRef = useRef<(index: number, sec: number, bytesOnly?: boolean) => Promise<void>>(async () => undefined)

  /** The part playing is over: on to the next, or the take is. */
  const partOver = useCallback(() => {
    if (openingRef.current || !soundingRef.current) return
    const next = partsRef.current[indexRef.current + 1]
    if (next) {
      void openRef.current(indexRef.current + 1, next.atSec)
      return
    }
    wantRef.current = false
    audioRef.current?.pause()
    stopTicking()
    // Back at its start, for the next play.
    placeRef.current = 0
    indexRef.current = 0
    loadedRef.current = null
    showTime(0)
    setSounding(false)
  }, [setSounding, showTime, stopTicking])

  /** Past the end of what the part keeps? */
  const check = useCallback((perFrame: boolean): boolean => {
    const a = audioRef.current
    const part = partsRef.current[indexRef.current]
    if (!a || !part || openingRef.current) return false
    if (a.currentTime >= handOverSec(part, partsRef.current[indexRef.current + 1])) { partOver(); return true }
    showTime(takeTime(), perFrame)
    return false
  }, [partOver, showTime, takeTime])

  const startTicking = useCallback(() => {
    if (rafRef.current != null) return
    rafRef.current = requestAnimationFrame(function follow() {
      rafRef.current = requestAnimationFrame(follow)
      check(true)
    })
  }, [check])

  /** The parts after `index`, fetched one at a time while the take plays; then
   *  the one that may only have streamed, so a replay needs no network. */
  const fetchAhead = useCallback(async (index: number, seq: number) => {
    for (const part of [...partsRef.current.slice(index + 1), partsRef.current[index]]) {
      if (openSeqRef.current !== seq || !wantRef.current) return
      try { await bytesOf(part.url) } catch { return /* asked for again at its turn, which says why */ }
    }
  }, [bytesOf])

  /** Open a part at a moment of the take, and play it if that is still wanted. */
  const open = useCallback((index: number, sec: number, bytesOnly = false): Promise<void> => {
    const part = partsRef.current[index]
    const self = controllerRef.current
    if (!part || !self) return Promise.resolve()
    const seq = ++openSeqRef.current
    const mine = () => openSeqRef.current === seq
    placeRef.current = sec
    indexRef.current = index
    setError(null)
    openingRef.current = true
    return (async () => {
      try {
        let a = audioRef.current
        // Stopped by us, not the person: they still see it playing.
        if (a && !a.paused) a.pause()
        if (!a || loadedRef.current?.url !== part.url || a.error) {
          const frontier = parseFrontierAudioUrl(part.url)
          let src: string | null = null
          let streamed = false
          const levelled = levelOf(part) != null
          if (!heldRef.current.has(part.url)) {
            // Not here yet. Its sound must not wait for the whole download, so
            // it streams, unless it goes through the mixer, which can't play a
            // stream.
            setState("loading")
            const local = frontier ? await audioCacheGet(frontier.audioId, frontier.ext) : null
            if (!mine()) return
            if (local) heldRef.current.set(part.url, Promise.resolve(local))
            else if (!bytesOnly && !levelled && !(a && isMixed(a))) {
              if (await mediaUnreachable()) throw { kind: "offline-unavailable", message: t("audio.error.notAvailableOffline") } as AudioError
              src = isRemoteMediaUrl(part.url)
                ? part.url
                : frontier && sessionRef.current?.jwt
                  ? await getCellAudioStreamUrl({ projectId: project.id, fileId, audioId: frontier.audioId, ext: frontier.ext, getSyncToken })
                  : null
              streamed = src != null
              if (!mine()) return
            }
          }
          if (!src) {
            let here = false
            const bytes = bytesOf(part.url)
            void bytes.then(() => { here = true }, () => { here = true })
            await Promise.resolve()
            if (!here && mine()) setState("loading")
            const blob = new Blob([(await bytes) as BlobPart], frontier ? { type: audioMimeForExt(frontier.ext) } : undefined)
            if (!mine()) return
            src = URL.createObjectURL(blob)
          }
          if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current)
          blobUrlRef.current = streamed ? null : src
          a = audioRef.current
          if (a) a.src = src
          else {
            a = new Audio(src)
            audioRef.current = a
            const el = a
            el.onplay = () => { if (wantRef.current) setSounding(true); startTicking() }
            el.onpause = () => {
              // Not the pause at a card's end, nor ours between two cards (told
              // late, it may already be playing again).
              if (el.ended || !el.paused || openingRef.current) return
              stopTicking()
              placeRef.current = takeTime()
              setSounding(false)
            }
            el.onended = () => partOver()
            el.ontimeupdate = () => { check(true) }
            el.onerror = () => {
              const at = loadedRef.current
              if (!at || audioRef.current !== el) return
              // A stream that failed: once more, from its bytes.
              if (at.streamed) {
                const sec = takeTime()
                loadedRef.current = null
                void openRef.current(indexRef.current, sec, true)
              } else fail({ kind: "download-failed", message: t("audio.error.streamingFailed") } as AudioError)
            }
          }
          loadedRef.current = { url: part.url, streamed }
          if (levelled && !micIsHeld()) {
            const wait = mixerWakeWait(src)
            if (wait) await wait
            if (!mine()) return
          }
        }
        const from = part.startSec + Math.max(0, sec - part.atSec)
        if (from > 0 || a.currentTime > 0) {
          if (a.readyState < 1) {
            const el = a
            await new Promise<void>((resolve) => {
              el.addEventListener("loadedmetadata", () => resolve(), { once: true })
              el.addEventListener("error", () => resolve(), { once: true })
            })
            if (!mine()) return
          }
          try { a.currentTime = from } catch { /* not seekable: it plays from its start */ }
        }
        applyLevel()
        setState("ready")
        openingRef.current = false
        if (!wantRef.current || getActiveAudio() !== self) { setSounding(false); return }
        void fetchAhead(index, seq)
        try { await a.play() } catch (e) {
          // Another opening took the element over: that one plays it.
          if (!mine()) return
          console.error("[useTakePartsAudio] play() rejected", e)
          setSounding(false)
        }
      } catch (e) {
        if (!mine()) return
        openingRef.current = false
        fail(e)
      }
    })()
  }, [applyLevel, bytesOf, check, fail, fetchAhead, fileId, getSyncToken, levelOf, partOver, project.id, setSounding, startTicking, stopTicking, t, takeTime])
  openRef.current = open

  const play = useCallback(async () => {
    const self = controllerRef.current
    if (!self || partsRef.current.length === 0) return
    const other = otherCopyOf(self, takeKeyRef.current)
    if (other && !soundingRef.current) { await other.play(); return }
    // Wake the mixer inside the press, never while the microphone is held.
    const levelled = partsRef.current.some((p) => levelOf(p) != null)
    const micHeld = micIsHeld()
    if (levelled && !micHeld) {
      getOutputContext()
      wakeMixer()
    }
    claimActiveAudio(self)
    wantRef.current = true
    if (openingRef.current) return // it plays as it opens
    const a = audioRef.current
    if (a && !a.paused) return
    if (a && micHeld && isMixed(a)) letGo()
    const part = partsRef.current[indexRef.current]
    if (audioRef.current && loadedRef.current?.url === part?.url) {
      if (levelled && !micHeld && mixIfAwake(audioRef.current)) applyLevel()
      try { await audioRef.current.play() } catch (e) { console.error("[useTakePartsAudio] play() rejected", e) }
      void fetchAhead(indexRef.current, openSeqRef.current)
      return
    }
    await open(indexRef.current, placeRef.current)
  }, [applyLevel, fetchAhead, letGo, levelOf, open])

  const pause = useCallback(() => {
    wantRef.current = false
    if (soundingRef.current || openingRef.current) {
      const a = audioRef.current
      if (a && !a.paused) a.pause()
      stopTicking()
      if (!openingRef.current) placeRef.current = takeTime()
      setSounding(false)
      return
    }
    const self = controllerRef.current
    if (self) playingElsewhere(self, takeKeyRef.current)?.pause()
  }, [setSounding, stopTicking, takeTime])

  const setVolume = useCallback((v: number) => {
    volumeRef.current = Math.max(0, Math.min(1, v))
    applyLevel()
  }, [applyLevel])

  // A drag reports every pointer move; the take is moved once a frame.
  const seekToRef = useRef<number | null>(null)
  const seekFrameRef = useRef<number | null>(null)
  const seek = useCallback((sec: number) => {
    const self = controllerRef.current
    if (!self || partsRef.current.length === 0) return
    const other = otherCopyOf(self, takeKeyRef.current)
    if (other?.seek) { other.seek(sec); return }
    const at = Math.max(0, Math.min(sec, partsTotalSec(partsRef.current) - END_GUARD_SEC))
    showTime(at)
    if (!audioRef.current && !openingRef.current) {
      placeRef.current = at
      indexRef.current = partIndexAt(partsRef.current, at)
      void playRef.current()
      return
    }
    seekToRef.current = at
    if (seekFrameRef.current != null) return
    seekFrameRef.current = requestAnimationFrame(() => {
      seekFrameRef.current = null
      const to = seekToRef.current
      seekToRef.current = null
      if (to == null) return
      const index = partIndexAt(partsRef.current, to)
      const part = partsRef.current[index]
      const a = audioRef.current
      if (a && !openingRef.current && index === indexRef.current && loadedRef.current?.url === part.url) {
        try { a.currentTime = part.startSec + (to - part.atSec) } catch { /* not seekable yet */ }
        placeRef.current = to
        showTime(to)
        // A click on the waveform means "play from here".
        if (a.paused) void playRef.current()
        return
      }
      claimActiveAudio(self)
      wantRef.current = true
      void openRef.current(index, to)
    })
  }, [showTime])

  const peaksAskedRef = useRef<number | null>(null)
  const requestPeaks = useCallback(async (bins: number, o?: { force?: boolean }) => {
    const all = partsRef.current
    const total = partsTotalSec(all)
    if (all.length === 0 || !(total > 0) || bins <= 0) return
    if (!o?.force && peaksAskedRef.current === bins) return
    peaksAskedRef.current = bins
    const key = takeKeyRef.current
    setPeaksState("loading")
    /** A whole recording's shape: kept here, else the few hundred bytes the
     *  server keeps, else drawn from the recording itself. */
    const shapeOf = async (part: TakePart): Promise<Float32Array> => {
      const kept = await peaksCacheGet(part.audioId, SIDECAR_BINS)
      if (kept) return kept
      const at = parseFrontierAudioUrl(part.url)
      const where = at ? { projectId: project.id, fileId, audioId: at.audioId, ext: at.ext, getSyncToken } : null
      const local = heldRef.current.has(part.url) || (at && (await audioCacheGet(at.audioId, at.ext).catch(() => null)))
      const stored = where && !local ? await fetchPeaksSidecar(where) : null
      const decoded = stored ? null : await decodePeaks(await bytesOf(part.url), SIDECAR_BINS)
      const shape = stored?.peaks ?? decoded!.peaks
      try { await peaksCachePut(part.audioId, shape) } catch { /* non-fatal */ }
      if (where && decoded) void publishPeaksSidecarOnce({ ...where, peaks: decoded.peaks, durationMs: decoded.duration > 0 ? decoded.duration * 1000 : null })
      return shape
    }
    try {
      const out = new Float32Array(bins)
      const shapes = new Map<string, Float32Array>()
      for (const part of all) {
        const shape = shapes.get(part.url) ?? (await shapeOf(part))
        shapes.set(part.url, shape)
        const wholeSec = (attachmentsRef.current?.[part.audioId]?.durationMs ?? 0) / 1000 || part.startSec + part.lenSec
        const [lo, hi] = [part.atSec, part.atSec + part.lenSec].map((s) => Math.round((s / total) * bins))
        if (hi > lo && wholeSec > 0) {
          out.set(peaksBetween(shape, part.startSec / wholeSec, Math.min(1, (part.startSec + part.lenSec) / wholeSec), hi - lo), lo)
        }
      }
      if (takeKeyRef.current !== key) return
      setPeaks(out)
      setPeaksState("ready")
    } catch (e) {
      if (takeKeyRef.current !== key) return
      const { kind } = asAudioError(e)
      setPeaksState(kind === "audio-deleted" ? "missing" : kind === "offline-unavailable" ? "offline" : "error")
    }
  }, [bytesOf, fileId, getSyncToken, project.id])

  playRef.current = play
  pauseRef.current = pause
  seekRef.current = seek

  // Another take, or gone: nothing of this one carries over.
  useEffect(() => {
    if (takeKey == null) return
    const held = heldRef.current
    return () => {
      openSeqRef.current++
      openingRef.current = false
      if (seekFrameRef.current != null) cancelAnimationFrame(seekFrameRef.current)
      seekFrameRef.current = null
      wantRef.current = false
      soundingRef.current = false
      letGo()
      held.clear()
      indexRef.current = 0
      placeRef.current = 0
      peaksAskedRef.current = null
      if (controllerRef.current) clearActiveAudioIf(controllerRef.current)
      setState("cloud")
      setError(null)
      setIsPlaying(false)
      setCurrentTimeState(0)
      setPeaks(null)
      setPeaksState("idle")
    }
  }, [takeKey, letGo])

  // The parts carry their own windows: nothing narrows the take from outside.
  const setTrim = useCallback(() => {}, [])
  const ensureBytes = useCallback(async () => {
    const [first] = partsRef.current
    if (!first) throw { kind: "pointer-missing", message: t("audio.error.noAttachment") } as AudioError
    return bytesOf(first.url)
  }, [bytesOf, t])

  return {
    state,
    error,
    isPlaying: isPlaying || mirrorPlaying,
    currentTime: mirrored ? mirrorTime : currentTime,
    duration: parts ? partsTotalSec(parts) : 0,
    peaks, peaksState,
    play, pause, seek, setVolume, setTrim, requestPeaks, ensureBytes,
  }
}
