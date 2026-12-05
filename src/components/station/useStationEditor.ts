// The Station's state for one open recording (AQU-2327): its samples, the
// edit list over them, the kept part, the selection, the view and the
// player. Behaviour follows the working build (board 40b) unless a comment
// says otherwise.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { claimActiveAudio, clearActiveAudioIf, type ActiveAudioController } from "@/lib/audio/audio-coordinator"
import {
  clampTrim,
  clipFlat,
  lengthOf,
  lineThroughEdits,
  mapWindow,
  MIN_KEPT_SEC,
  placeSegments,
  round3,
  shiftTime,
  round2,
  segmentsOf,
  type ClipMix,
  type EditOp,
  type PlacedSegment,
} from "@/lib/station/edit-list"
import { audioCacheGet } from "@/lib/audio/bytes-cache"
import { minHeadTrimSec } from "@/lib/timeline/lane-timing"
import { decodeToMono48k } from "@/lib/audio/decode-mono"
import { draftKey, EMPTY_DRAFT, pushDraft, readDraft, startShiftAfter, undoDraft, writeDraft, type DraftSource, type StationDraft } from "@/lib/station/drafts"
import { loadStationPcm, putStationPcm, type StationPcm } from "@/lib/station/load"
import { previewCanMix, StationPreview } from "@/lib/station/preview"
import { mixWhole, renderSegments, type PcmSource } from "@/lib/station/render"
import { stationClipLevel, stationLevelOf } from "@/lib/station/station-level"
import type { StationTarget } from "@/lib/station/target"
import { FLAT_MAX_DB, FLAT_MIN_DB, LINE_MAX_DB, normalizeLine, sameLine, shiftLine, storedPointDb, type GainPoint } from "@/lib/audio/volume-line"
import { spanLimits, zoomedView } from "@/lib/station/zoom"
import { glideZoom, zoomFromWheel } from "@/lib/timeline/zoom-gesture"
import type { StationHost, StationTake } from "./station-host"

export const BASE_SRC = "base"
/** The draft line's own clock, carried through edits made after it was shaped. */
const DRAFT_LINE_SRC = "draft-line"
/** The recording being made with Record now, while it runs (slice 14). */
export const LIVE_SRC = "live"
/** Slice 12: past this, a recording plays from its own bytes. */
export const STATION_LONG_SEC = 120
/** Slice 12: past this, deleting and inserting wait for block-by-block
 *  rendering; trims, approval, volume and fades work at any length. */
export const STATION_EDIT_MAX_SEC = 600
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

export interface Selection {
  a: number
  b: number
}

/**
 * A selection wider than a point. Deliberately not a type guard: "not a
 * range" still leaves a point selection, so a guard's false branch (which
 * would narrow `sel` to null) is wrong.
 */
export const isRange = (s: Selection | null): boolean => s != null && s.b - s.a > 0.005

/** The kept part after one edit, keeping its sound (40b). null = the stored
 *  trim carried through, when End was still at the recording's edge. */
export function shiftTrim(op: EditOp, trimA: number, trimB: number, endAtEdge: boolean): { a: number; b: number } | null {
  if (endAtEdge && trimA === 0) return null
  return { a: round2(shiftTime(trimA, op)), b: endAtEdge ? -1 : round2(shiftTime(trimB, op)) }
}

export function useStationEditor(host: StationHost, take: StationTake, target: StationTarget, visible: boolean) {
  const { project, getSyncToken } = host
  const url = take.att.url
  const [pcm, setPcm] = useState<StationPcm | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    let live = true
    loadStationPcm({ url, projectId: project.id, fileId: take.fileId, getSyncToken })
      .then((p) => {
        if (live) setPcm(p)
      })
      .catch(() => {
        if (live) setError(true)
      })
    return () => {
      live = false
    }
  }, [url, project.id, take.fileId, getSyncToken])

  // ——— Unsaved sound edits (deletes and inserts), kept per recording in
  // this browser until saved or undone (Q5, lib/station/drafts.ts).
  const key = draftKey(target)
  const [draft, setDraftState] = useState<StationDraft>(() => readDraft(key) ?? EMPTY_DRAFT)
  const setDraft = useCallback(
    (d: StationDraft) => {
      setDraftState(d)
      writeDraft(key, d)
    },
    [key],
  )
  const ops = draft.ops

  // Inserted audio's samples, by the key its operation names.
  const [sources, setSources] = useState<Record<string, PcmSource>>({})
  // Slice 14 (Sam, Nov 2): Record now records here. While it runs, the
  // recording so far is drawn at the cursor as its own part and what comes
  // after slides along; it is not an edit until it stops.
  const [live, setLive] = useState<{ at: number; src: PcmSource } | null>(null)
  const lookup = useCallback(
    (src: string): PcmSource | null => (src === BASE_SRC ? pcm : src === LIVE_SRC ? (live?.src ?? null) : (sources[src] ?? null)),
    [pcm, sources, live],
  )
  // A draft brought back after a reload: load its inserted audio again.
  // AQU-2493 (review, Nov 9): an insert whose audio can't be loaded again (a
  // file or a recording made here lives only in this device's audio cache,
  // which drops its oldest entries) is remembered as lost, so Save can refuse
  // to write silence in its place.
  const restoring = useRef(new Set<string>())
  // (Review, Nov 9, finding 14) Why each could not be loaded: "gone" — a file
  // or a recording made here that is no longer in this device's cache;
  // "failed" — it could not be loaded this time (part of another recording,
  // fetched over the network, offline say), so it can be tried again.
  const [lost, setLost] = useState<ReadonlyMap<string, "gone" | "failed">>(() => new Map())
  const lostRef = useRef(lost)
  lostRef.current = lost
  useEffect(() => {
    for (const [id, meta] of Object.entries(draft.sources)) {
      if (sources[id] || restoring.current.has(id)) continue
      restoring.current.add(id)
      const done = (p: PcmSource | null, why: "gone" | "failed" = "failed") => {
        if (p) setSources((m) => ({ ...m, [id]: p }))
        else setLost((m) => new Map(m).set(id, why))
      }
      if (meta.kind === "take") {
        loadStationPcm({ url: meta.url, projectId: project.id, fileId: meta.fileId, getSyncToken }).then((p) => done(p), () => done(null))
      } else {
        void audioCacheGet(meta.cacheId, meta.ext)
          .then((bytes) => (bytes ? decodeToMono48k(bytes) : null))
          .then((data) => done(data ? putStationPcm(id, data) : null, "gone"), () => done(null))
      }
    }
  }, [draft.sources, sources, project.id, getSyncToken, lost])
  /** AQU-2493 (review, Nov 9), finding 14: try loading again the inserted
   *  audio that could not be loaded last time. */
  const retryInserts = useCallback(() => {
    const failed = [...lostRef.current].filter(([, why]) => why === "failed").map(([id]) => id)
    if (failed.length === 0) return
    for (const id of failed) restoring.current.delete(id)
    setLost((m) => {
      const next = new Map(m)
      for (const id of failed) next.delete(id)
      return next
    })
  }, [])

  const placed: PlacedSegment[] = useMemo(() => {
    const shown: EditOp[] = live ? [...ops, { kind: "ins", at: live.at, src: LIVE_SRC, len: live.src.data.length / live.src.rate, label: "" }] : [...ops]
    return placeSegments(segmentsOf(BASE_SRC, pcm?.duration ?? 0, shown))
  }, [pcm, ops, live])
  const length = useMemo(() => Math.max(MIN_KEPT_SEC, lengthOf(placed)), [placed])
  // AQU-2493 (review, Nov 9): inserted audio still in the recording that has
  // no samples here: "loading" while it is being loaded again, "lost" when it
  // can't be. Either way a save would write silence where it sits.
  // (Finding 14) "failed" when one could not be loaded this time, and may load
  // if tried again.
  const insertsMissing = useMemo((): "loading" | "lost" | "failed" | null => {
    const without = placed.filter((g) => g.src !== BASE_SRC && g.src !== LIVE_SRC && !sources[g.src])
    if (without.length === 0) return null
    if (without.some((g) => lost.get(g.src) === "failed")) return "failed"
    return without.some((g) => lost.has(g.src)) ? "lost" : "loading"
  }, [placed, sources, lost])

  // ——— The kept part: the take's stored trim (carried through any unsaved
  // edits so it keeps its sound), or the draft's own, or the edge being dragged.
  const storedA = (take.att.trimStartMs ?? 0) / 1000
  const storedB = take.att.trimEndMs != null ? take.att.trimEndMs / 1000 : -1
  const baseTrim = useMemo(() => {
    if (ops.length === 0) return { a: storedA, b: storedB }
    if (draft.trim) return draft.trim
    const w = mapWindow({ start: storedA, end: storedB < 0 ? (pcm?.duration ?? 0) : storedB }, ops)
    return { a: w.start, b: storedB < 0 ? -1 : w.end }
  }, [ops, draft.trim, storedA, storedB, pcm])
  const [liveTrim, setLiveTrim] = useState<{ a: number; b: number } | null>(null)
  // AQU-2495 (review, Nov 9): Start comes back only as far as keeps the
  // take's sound inside the file, the rule the timeline's left trim handle
  // holds to: its clip may start before 0:00, its sound may not.
  const startFloor = minHeadTrimSec(take.cell, take.att)
  const { trimA, trimB } = clampTrim(liveTrim ? Math.max(startFloor, liveTrim.a) : baseTrim.a, liveTrim?.b ?? baseTrim.b, length)
  // ——— Volume and fades (items 21–22): the clip's own data (cell.audio.gain),
  // or the corner / line being dragged. They never change the recording.
  const stored = useMemo(
    () => ({ gainDb: take.att.gainDb ?? 0, fadeIn: (take.att.fadeInMs ?? 0) / 1000, fadeOut: (take.att.fadeOutMs ?? 0) / 1000 }),
    [take.att.gainDb, take.att.fadeInMs, take.att.fadeOutMs],
  )
  const [liveLevel, setLiveLevel] = useState<{ gainDb: number; fadeIn: number; fadeOut: number } | null>(null)
  const level = liveLevel ?? stored
  // AQU-2664: the evening-out correction plays and draws under the volume
  // line, as on the timeline; the line itself stays the take's own volume.
  const { correctionDb } = stationLevelOf(take.att)
  // AQU-2668: the take's volume line, carried through the edits onto the
  // edited recording's clock, which the preview plays and the waveform draws.
  const gainPoints = take.att.gainPoints
  const throughEdits = useMemo(
    () => (gainPoints?.length ? lineThroughEdits(gainPoints, take.att.gainDb ?? 0, placed, BASE_SRC).points : null),
    [gainPoints, take.att.gainDb, placed],
  )
  // AQU-2668 (board 75): the line's points as they are being shaped — a
  // point added, dragged or removed shows (and plays) at once and is saved
  // on release as one Undo step. Undefined = nothing being shaped.
  const [livePoints, setLivePoints] = useState<GainPoint[] | null | undefined>(undefined)
  const storedPoints = useMemo(() => (gainPoints?.length ? gainPoints : null), [gainPoints])
  // Sam, Nov 30 (the DAW way): the line is always editable. With no edits
  // waiting it is shaped on the recording's own clock and saved on the take
  // at once. With deletes or inserts unsaved it is shaped on the EDITED clock
  // (the one seen and heard): the shaped line is kept in the draft, one Undo
  // step each, carried through any later edit, and Save stores it as the new
  // version's line (drafts.ts `line`). Only Record now, while it runs, holds it.
  const unsavedLine = useMemo((): GainPoint[] | null | undefined => {
    const dl = draft.line
    if (!dl || ops.length === 0) return undefined
    if (dl.afterOps >= ops.length || !dl.points?.length) return dl.points
    const lenThen = lengthOf(placeSegments(segmentsOf(BASE_SRC, pcm?.duration ?? 0, ops.slice(0, dl.afterOps))))
    const later = placeSegments(segmentsOf(DRAFT_LINE_SRC, lenThen, ops.slice(dl.afterOps)))
    return lineThroughEdits(dl.points, 0, later, DRAFT_LINE_SRC).points
  }, [draft.line, ops, pcm?.duration])
  const editing = ops.length > 0
  const basePoints: readonly GainPoint[] | null = editing ? (unsavedLine !== undefined ? unsavedLine : throughEdits) : storedPoints
  const lineEditable = !live
  const points: readonly GainPoint[] | null = livePoints !== undefined ? livePoints : basePoints
  const line = livePoints !== undefined ? (livePoints?.length ? livePoints : null) : editing && unsavedLine !== undefined ? unsavedLine : throughEdits
  const clip: ClipMix = useMemo(
    () => ({ trimA, trimB, fadeIn: level.fadeIn, fadeOut: level.fadeOut, gainDb: level.gainDb, correctionDb, ...(line?.length ? { line } : {}) }),
    [trimA, trimB, level.fadeIn, level.fadeOut, level.gainDb, correctionDb, line],
  )
  /** AQU-2668: save the volume line as one Undo step (`take.gain`), with the
   *  volume and fades as stored. No points: the take goes back to one flat
   *  volume, `flatDb` (the last point's level, or the line's average). */
  const commitLine = useCallback(
    async (next: readonly GainPoint[] | null, flatDb?: number) => {
      setLivePoints(undefined)
      const norm = normalizeLine(next)
      if (sameLine(norm, basePoints)) return
      if (editing) {
        // Edits wait unsaved: the line waits with them, on their clock.
        setDraft(pushDraft(draft, { line: { points: norm, afterOps: ops.length } }))
        return
      }
      const flat = norm ? (take.att.gainDb ?? null) : Math.max(FLAT_MIN_DB, Math.min(FLAT_MAX_DB, Math.round((flatDb ?? take.att.gainDb ?? 0) * 2) / 2))
      await host.setLevel(target.cellId, target.audioId, {
        gainDb: flat === 0 ? null : flat,
        fadeInMs: take.att.fadeInMs ?? null,
        fadeOutMs: take.att.fadeOutMs ?? null,
        gainPoints: norm,
      })
    },
    [basePoints, draft, editing, host, ops.length, setDraft, take.att.fadeInMs, take.att.fadeOutMs, take.att.gainDb, target.audioId, target.cellId],
  )
  /** Board 75 Q/R: − and + on a shaped line move every point by `deltaDb`
   *  (each held at +6; silence stays silent). */
  const shiftPoints = useCallback(
    (deltaDb: number) => (basePoints?.length ? commitLine(shiftLine(basePoints, deltaDb)) : Promise.resolve()),
    [commitLine, basePoints],
  )
  // The one selected point (board 75 E). Picking a point clears the audio
  // selection and selecting audio clears the point, so ⌫ only ever means one
  // thing. Kept by its TIME (review, Nov 30), so an Undo or a colleague's
  // change that adds or removes an earlier point never moves the selection
  // onto a neighbour; `selPoint` is its index now, null when it is gone.
  const [selPointAt, setSelPointAt] = useState<number | null>(null)
  const setSelPoint = setSelPointAt
  const selPoint = useMemo(() => {
    if (selPointAt == null || !points) return null
    const i = points.findIndex((p) => p.atMs === selPointAt)
    return i < 0 ? null : i
  }, [points, selPointAt])
  const pointsRef = useRef(points)
  pointsRef.current = points
  /** Remove point `i` (⌫, Option-click, its menu). The last one leaves the
   *  take flat at that point's level. */
  const deletePoint = useCallback(
    async (i: number) => {
      if (!basePoints || i < 0 || i >= basePoints.length) return
      setSelPoint(null)
      const gone = basePoints[i]
      const rest = basePoints.filter((_, k) => k !== i)
      if (rest.length) {
        await commitLine(rest)
        return
      }
      // The last point: the take goes flat at its level. A flat volume holds
      // FLAT_MIN_DB…FLAT_MAX_DB only (older copies read it), so a level outside
      // that — quieter, louder, or silence — stays a line of one point at the take's start,
      // which plays flat at exactly that level (review, Nov 30: never louder
      // than the person left it).
      const db = gone.db
      // While edits wait unsaved there is no flat volume to set: one point.
      if (editing || db == null || db < FLAT_MIN_DB || db > FLAT_MAX_DB) await commitLine([{ atMs: 0, db }])
      else await commitLine(null, db)
    },
    [basePoints, commitLine, editing],
  )

  /** Save the level as one Undo step (`take.gain`). */
  const commitLevel = useCallback(
    async (next: { gainDb: number; fadeIn: number; fadeOut: number }) => {
      setLiveLevel(null)
      const half = Math.max(0, (trimB - trimA) / 2)
      // Review (Nov 30): an unchanged volume goes back exactly as stored — a
      // shaped take's stored volume is its line's average (to 0.1 dB), and
      // rounding it here would read as a volume change and move the line
      // when only a fade was touched.
      let gainDb =
        next.gainDb === stored.gainDb ? stored.gainDb : next.gainDb === -Infinity ? -Infinity : Math.min(LINE_MAX_DB, Math.round(next.gainDb * 2) / 2)
      const fadeIn = Math.max(0, Math.min(half, round2(next.fadeIn)))
      const fadeOut = Math.max(0, Math.min(half, round2(next.fadeOut)))
      // Sam, Nov 30: the volume reaches +24 dB and down to −∞. The flat volume
      // (gain_db) holds FLAT_MIN_DB…FLAT_MAX_DB only (older copies read it), so
      // a level outside that is saved as a line of one point at the take's
      // start, which plays flat at exactly that level — the rule a take's
      // last deleted point already follows.
      if (gainDb !== stored.gainDb && !storedPoints && (gainDb < FLAT_MIN_DB || gainDb > FLAT_MAX_DB)) {
        await host.setLevel(target.cellId, target.audioId, {
          gainDb: stored.gainDb === 0 ? null : stored.gainDb,
          fadeInMs: fadeIn > 0 ? Math.round(fadeIn * 1000) : null,
          fadeOutMs: fadeOut > 0 ? Math.round(fadeOut * 1000) : null,
          gainPoints: [{ atMs: 0, db: storedPointDb(gainDb) }],
        })
        return
      }
      // Otherwise (a flat take in range, or a shaped one, whose line moves by
      // the change) the flat volume is held in its own limits.
      if (gainDb !== stored.gainDb) gainDb = Math.max(FLAT_MIN_DB, Math.min(FLAT_MAX_DB, gainDb))
      if (gainDb === stored.gainDb && fadeIn === stored.fadeIn && fadeOut === stored.fadeOut) return
      await host.setLevel(target.cellId, target.audioId, {
        gainDb: gainDb === 0 ? null : gainDb,
        fadeInMs: fadeIn > 0 ? Math.round(fadeIn * 1000) : null,
        fadeOutMs: fadeOut > 0 ? Math.round(fadeOut * 1000) : null,
      })
    },
    [host, stored, storedPoints, target.audioId, target.cellId, trimA, trimB],
  )

  /** Save a trim as one Undo step; null on an end = back to the edge. While
   *  sound edits are unsaved, the trim waits with them for the new version. */
  const commitTrim = useCallback(
    async (a: number, b: number) => {
      const c = clampTrim(Math.max(startFloor, a), b, length)
      setLiveTrim(null)
      if (ops.length > 0) {
        setDraft(pushDraft(draft, { trim: { a: c.trimA, b: c.trimB } }))
        return
      }
      const startMs = c.trimA > 0.0005 ? Math.round(c.trimA * 1000) : undefined
      const endMs = c.trimB < length - 0.0005 ? Math.round(c.trimB * 1000) : undefined
      const curStart = take.att.trimStartMs ?? undefined
      const curEnd = take.att.trimEndMs ?? undefined
      if ((curStart ?? 0) === (startMs ?? 0) && curEnd === endMs) return
      await host.trim(target.cellId, target.audioId, { trimStartMs: startMs, trimEndMs: endMs })
    },
    [draft, host, length, ops.length, setDraft, startFloor, take.att.trimEndMs, take.att.trimStartMs, target.audioId, target.cellId],
  )

  // ——— Selection
  const [sel, setSel] = useState<Selection | null>(null)
  const select = useCallback((a: number, b: number) => {
    setSel({ a: Math.min(a, b), b: Math.max(a, b) })
    setSelPoint(null)
  }, [])
  /** Select point `i` of the points as they are now (null: none). */
  const pickPoint = useCallback((i: number | null) => {
    const p = i == null ? null : pointsRef.current?.[i]
    setSelPointAt(p ? p.atMs : null)
    if (p) setSel(null)
  }, [])
  /** Select the point at `atMs` (one just added or dragged there). */
  const pickPointAt = useCallback((atMs: number) => {
    setSelPointAt(atMs)
    setSel(null)
  }, [])
  const clearSel = useCallback(() => setSel(null), [])

  // ——— View. AQU-2670 (board 84): a span of any width from the whole take
  // down to a few dozen samples (DEEPEST_PX_PER_SAMPLE apart), zoomed
  // smoothly like the timeline's track zoom. `span` null = fitted, so the
  // whole take stays shown as its length changes.
  const [laneWidth, setLaneWidth] = useState(0)
  const rate = pcm?.rate ?? 48000
  const { minW, maxW } = spanLimits(length, laneWidth, rate)
  const [span, setSpan] = useState<number | null>(null)
  const [viewStart, setViewStart] = useState(0)
  const w = span == null ? maxW : Math.max(minW, Math.min(maxW, span))
  const va = Math.max(0, Math.min(length - w, viewStart))
  const whole = w >= maxW - 1e-9
  const view = { va, vb: va + w, w, zoom: maxW / w, whole, minW, maxW, rate, laneWidth }

  // ——— The player (lib/station/preview.ts says why it is an element)
  const [playT, setPlayT] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeedState] = useState(1)
  const [loop, setLoop] = useState(false)
  const controllerRef = useRef<ActiveAudioController | null>(null)
  const preview = useMemo(
    () =>
      new StationPreview({
        onTime: (t) => setPlayT(t),
        onEnded: () => setPlaying(false),
      }),
    [],
  )
  useEffect(() => () => {
    preview.dispose()
    if (controllerRef.current) clearActiveAudioIf(controllerRef.current)
  }, [preview])

  // AQU-2838 (slow machines): with the app's mixer, the volume, fades and
  // trim are the mixer's alone. Dragging them only moves the mixer's level;
  // it never re-encodes the recording to WAV or makes a new object URL (a
  // 5-minute take is ~29 MB, which froze an old iPad on each handle release).
  // Without a mixer (no AudioContext) they are baked into the samples, as
  // before, so there the samples still follow the clip.
  const mixable = previewCanMix()
  // AQU-2668: the volume line rides in the same level (stationClipLevel).
  const mixLevel = useMemo(() => stationClipLevel(clip), [clip])
  // Declared before the samples effect, so a new source is routed with the
  // level already in place.
  useEffect(() => {
    if (mixable) preview.setLevel(mixLevel)
  }, [mixable, mixLevel, preview])
  // Only the no-mixer fallback bakes the level in, so only it listens to it.
  const bakeClip = mixable ? null : clip

  // The samples it plays: the recording as it stands. A plain recording plays
  // its own decode; an edited one is rendered (debounced, so a run of edits
  // doesn't render on every one). It depends on the recording, its edits and
  // their placement, never on the level while a mixer plays it.
  useEffect(() => {
    if (!pcm) return
    // A plain recording plays from its own bytes (no re-encode: slice 12),
    // its volume and fades applied by the mixer.
    // Only a long one, and never a recorder's webm: a MediaRecorder webm has
    // no duration, and seeking one ends it (clip-preview.ts), so short takes
    // and webm play from a WAV render instead.
    const playOriginal = pcm.original && pcm.duration > STATION_LONG_SEC && !pcm.original.type.includes("webm")
    const bakedFlat = !bakeClip || clipFlat(bakeClip)
    if (ops.length === 0 && playOriginal && pcm.original && bakedFlat) {
      preview.setBlob(pcm.original, { mix: mixable })
      return
    }
    if (ops.length === 0 && bakedFlat) {
      preview.setSamples(pcm.data, pcm.rate, { mix: mixable })
      return
    }
    const id = setTimeout(() => {
      const whole = ops.length === 0 ? pcm.data : renderSegments(placed, lookup, pcm.rate)
      // The mixer applies the volume and fades (and guards the peak); with no
      // AudioContext they are baked into the samples instead.
      if (!bakeClip) preview.setSamples(whole, pcm.rate, { mix: true })
      else preview.setSamples(mixWhole(whole, pcm.rate, bakeClip), pcm.rate)
    }, 150)
    return () => clearTimeout(id)
  }, [pcm, ops, placed, lookup, preview, mixable, bakeClip])

  const pause = useCallback(() => {
    preview.pause()
    setPlaying(false)
  }, [preview])

  const playRange = useCallback(
    (from: number, to: number) => {
      if (!pcm) return
      host.pauseOtherPlayback()
      const controller: ActiveAudioController = controllerRef.current ?? {
        isPlaying: () => preview.playing,
        play: async () => {},
        pause: () => {
          preview.pause()
          setPlaying(false)
        },
      }
      controllerRef.current = controller
      claimActiveAudio(controller)
      preview.play(from, to, speed, loop)
      setPlayT(from)
      setPlaying(true)
    },
    [host, loop, pcm, preview, speed],
  )

  const togglePlay = useCallback(() => {
    if (playing) {
      pause()
      return
    }
    if (sel && isRange(sel) && sel.b - sel.a > 0.02) {
      playRange(sel.a, sel.b)
      return
    }
    let from = sel ? sel.a : playT != null && playT >= trimA && playT < trimB ? playT : trimA
    if (from < trimA || from >= trimB) from = trimA
    playRange(from, trimB)
  }, [pause, playRange, playT, playing, sel, trimA, trimB])

  const setSpeed = useCallback(
    (x: number) => {
      // 40b: a new speed while playing pauses it.
      if (playing) pause()
      setSpeedState(x)
      preview.setRate(x)
    },
    [pause, playing, preview],
  )

  // Sam, Nov 30 (Logic's curve tool): while on, a drag on the volume line
  // between two points bends that segment instead of moving it. Holding ⌘
  // (Ctrl elsewhere) turns it on for as long as it is held (StationLevels).
  const [curveTool, setCurveTool] = useState(false)
  const toggleCurveTool = useCallback(() => setCurveTool((on) => !on), [])

  const toggleLoop = useCallback(() => {
    setLoop((on) => {
      const next = !on
      if (playing) preview.setLoop(next ? (sel && isRange(sel) ? sel.a : trimA) : null)
      return next
    })
  }, [playing, preview, sel, trimA])

  // Out of sight (its tab hidden, the area folded): it stops.
  useEffect(() => {
    if (!visible) pause()
  }, [visible, pause])

  // Zoomed in, the view keeps the playhead in sight (40b: 10% from the left).
  useEffect(() => {
    if (!playing || playT == null || whole) return
    if (playT > va + w || playT < va) setViewStart(Math.max(0, playT - w * 0.1))
  }, [playT, playing, va, w, whole])

  /** Zoom to span `nw`, keeping `anchorT` at `anchorFrac` of the lane's
   *  width (the time under the pointer stays under it). */
  const zoomTo = useCallback(
    (nw: number, anchorT: number, anchorFrac: number) => {
      const held = Math.max(minW, Math.min(maxW, nw))
      const v = zoomedView(anchorT, anchorFrac, held, length)
      setSpan(held >= maxW - 1e-9 ? null : v.w)
      setViewStart(v.va)
    },
    [length, maxW, minW],
  )
  /** The keys and buttons (= and −, ×1.3): around the playhead while it
   *  plays, else the selection's middle, else the lane's centre (spec a3). */
  const zoomBy = useCallback(
    (f: number) => {
      const focus = playing && playT != null ? playT : sel ? (sel.a + sel.b) / 2 : playT != null ? playT : va + w / 2
      const frac = focus >= va && focus <= va + w ? (focus - va) / w : 0.5
      zoomTo(w / f, focus, frac)
    },
    [playT, playing, sel, va, w, zoomTo],
  )
  /** 0 and Fit: the whole take. */
  const fit = useCallback(() => {
    setSpan(null)
    setViewStart(0)
  }, [])
  // The pinch / ⌘ or Ctrl + scroll glide: the timeline's accumulator and
  // easing (lib/timeline/zoom-gesture.ts) on pixels per second, anchored on
  // the pointer through every frame of the glide.
  const glide = useRef<{ target: number; cur: number; anchor: { t: number; frac: number }; raf: number | null } | null>(null)
  const zoomToRef = useRef(zoomTo)
  zoomToRef.current = zoomTo
  const pxPerSec = laneWidth > 0 ? laneWidth / w : 0
  const wheelZoom = useCallback(
    (deltaY: number, anchorT: number, anchorFrac: number) => {
      if (!(laneWidth > 0)) return
      const minPps = laneWidth / maxW
      const maxPps = laneWidth / minW
      const g = glide.current ?? { target: pxPerSec, cur: pxPerSec, anchor: { t: anchorT, frac: anchorFrac }, raf: null }
      g.target = zoomFromWheel(g.target, deltaY, minPps, maxPps)
      g.anchor = { t: anchorT, frac: anchorFrac }
      glide.current = g
      const step = () => {
        const cur = glide.current
        if (!cur) return
        const next = glideZoom(cur.cur, cur.target)
        cur.cur = next
        zoomToRef.current(laneWidth / next, cur.anchor.t, cur.anchor.frac)
        if (next !== cur.target) cur.raf = requestAnimationFrame(step)
        else glide.current = null
      }
      if (g.raf == null) step()
    },
    [laneWidth, maxW, minW, pxPerSec],
  )
  useEffect(() => () => {
    if (glide.current?.raf != null) cancelAnimationFrame(glide.current.raf)
    glide.current = null
  }, [])

  /** Keep this (item 17): the selection becomes the kept part, one Undo step. */
  const keepSelection = useCallback(async () => {
    if (!sel || !isRange(sel)) return
    pause()
    const a = round2(sel.a)
    const b = round2(sel.b)
    setSel(null)
    await commitTrim(a, b)
  }, [commitTrim, pause, sel])

  // ——— Delete this / Insert audio here (items 17–18): unsaved until a new
  // version is saved. The trim keeps its place in the sound (40b).
  // An End still at the recording's own edge stays at the edge.
  const atEdge = trimB >= length - 1e-6 && storedB < 0 && draft.trim == null
  const deleteSelection = useCallback(() => {
    if (!sel || !isRange(sel)) return
    pause()
    const op: EditOp = { kind: "del", a: round3(sel.a), b: round3(sel.b) }
    const tr = shiftTrim(op, trimA, trimB, atEdge)
    // AQU-2493 (review, Nov 9): how far this moved Start, from where it is now.
    setDraft(pushDraft(draft, { ops: [...ops, op], trim: tr, startShiftSec: startShiftAfter(draft, op, trimA) }))
    setSel({ a: op.a, b: op.a })
  }, [atEdge, draft, ops, pause, sel, setDraft, trimA, trimB])

  const insertAudio = useCallback(
    (id: string, src: PcmSource & { duration?: number }, meta: DraftSource) => {
      if (!sel) return
      pause()
      const len = round3(src.data.length / src.rate)
      const op: EditOp = { kind: "ins", at: round3(sel.a), src: id, len, label: meta.label }
      setSources((m) => ({ ...m, [id]: src }))
      const tr = shiftTrim(op, trimA, trimB, atEdge)
      setDraft(pushDraft(draft, { ops: [...ops, op], trim: tr, sources: { ...draft.sources, [id]: meta }, startShiftSec: startShiftAfter(draft, op, trimA) }))
      setSel({ a: op.at, b: op.at + len })
    },
    [atEdge, draft, ops, pause, sel, setDraft, trimA, trimB],
  )

  /** Undo the newest unsaved edit; false when there is none (Q4: then the
   *  project's Undo is the one to use). */
  const undoUnsaved = useCallback((): boolean => {
    const prev = undoDraft(draft)
    if (!prev) return false
    pause()
    setDraft(prev)
    setSel(null)
    return true
  }, [draft, pause, setDraft])

  const setScope = useCallback((scope: "clip" | "all") => setDraft({ ...draft, scope }), [draft, setDraft])
  /** Sam, Nov 30: drop every unsaved change (Discard changes); the draft it
   *  dropped is returned so the Station can offer to bring it back. */
  const discardUnsaved = useCallback((): StationDraft | null => {
    if (draft.ops.length === 0) return null
    pause()
    const was = draft
    setDraft(EMPTY_DRAFT)
    setSel(null)
    return was
  }, [draft, pause, setDraft])
  const restoreDraft = useCallback((d: StationDraft) => setDraft(d), [setDraft])
  /** After a save: the edits are in the new version now. */
  const clearDraft = useCallback(() => setDraft(EMPTY_DRAFT), [setDraft])

  return {
    draft,
    deleteSelection,
    insertAudio,
    live,
    setLive,
    undoUnsaved,
    setScope,
    clearDraft,
    status: error ? ("error" as const) : pcm ? ("ready" as const) : ("loading" as const),
    pcm,
    lookup,
    ops,
    sources,
    setSources,
    placed,
    insertsMissing,
    retryInserts,
    length,
    trimA,
    trimB,
    clip,
    liveTrim,
    setLiveTrim,
    commitTrim,
    level,
    setLiveLevel,
    commitLevel,
    sel,
    select,
    clearSel,
    view,
    setViewStart,
    setLaneWidth,
    zoomTo,
    zoomBy,
    fit,
    wheelZoom,
    points,
    lineEditable,
    setLivePoints,
    commitLine,
    shiftPoints,
    selPoint,
    pickPoint,
    pickPointAt,
    deletePoint,
    playT,
    setPlayT,
    playing,
    togglePlay,
    pause,
    playRange,
    speed,
    setSpeed,
    loop,
    toggleLoop,
    curveTool,
    toggleCurveTool,
    unsavedLine,
    discardUnsaved,
    restoreDraft,
    keepSelection,
  }
}

export type StationEditor = ReturnType<typeof useStationEditor>
