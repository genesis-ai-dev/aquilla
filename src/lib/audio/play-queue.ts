// Single-file play queue. Walks cells in order, plays each cell's
// preferred audio (recording > generated voice), and advances on end. The
// caller hands us a snapshot of cells + a "fetch bytes for this attachment"
// callback so the queue stays decoupled from useCellAudio's complex
// per-cell state machine.

import { useMemo, useSyncExternalStore } from "react"
import type { CellData } from "@/hooks/useCells"
import { fetchCellAudio, fetchCellAudioRange, forgetTakeFailures, getCellAudioStreamUrl, parseFrontierAudioUrl, audioIdSeededWith, probeCellAudioPresent, WholeFileAnswer } from "./upload"
import { activeTargetForCell, missingTakeKey, resolveTargetAudio, resolveTargetPieces, sourceClipAudioForCell, type TargetAudioRef } from "./track-audio"
import { isDefaultTrackSlot, RECORDING_SLOT, slotAudible, sourceHeard } from "@/lib/timeline/track-slots"
import { selectedPieceIds } from "@/lib/sync/cell-audio-read-types"
import { effectiveAttachmentDurationMs, targetChipGeom, targetDueSec } from "@/lib/timeline/lane-timing"
import { filmIsBehindSlot, filmOverRun, playedProgramme, slotAtProgrammeSec, slotPieces, whatSlotPlays, type ProgrammeTrackOptions, type Programme, type ProgrammeFilm, type ProgrammePiece, type ProgrammeSlot } from "@/lib/timeline/programme"
import { buildLayerSchedule, layerIndexAfter, layersDueAt, layersSoundIn, lineTailAt, NO_LAYERS, type LayerSchedule, type ProgLayerRef } from "./play-queue-layers"
import type { AudioTimingMode } from "@/lib/parsers/types"
import { audioSyncTokenFetcherForSession } from "./sync-token-fetcher"
import { audioCacheGet, audioCacheGetRange, audioCacheHas, audioCachePut } from "./bytes-cache"
import { joinedClip, seekableClip, tailCutNow } from "./tail-cut"
import { takePlayWindow } from "./kept-window"
import { preferredPlaybackExt } from "./lossless-sibling"
import { getAudioQualityPref } from "@/lib/store/audio-quality-pref"
import { getSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { audioMimeForExt } from "./mime"
import type { FrontierSession } from "@/lib/frontier/types"
import { claimActiveAudio, clearActiveAudioIf, getActiveAudio, type ActiveAudioController } from "./audio-coordinator"
import { t } from "@/lib/i18n/standalone"
import { clipLevelOf, isMixed, joinedLevelsOf, mixElement, type ClipLevels, mixerWakeWait, mixIfAwake, playUnmixed, setMixerVolume, setPlayerMuted, setPlayerVolume, wakeMixer } from "./mixer"
import { createMemoryVoice, DECODE_AHEAD_SEC, decodeSoundAhead, MEMORY_CLIP_MAX_SEC, memoryBytesFree, memoryFailedAt, memoryMayHold, memoryPlaybackReady, memorySound, WHOLE_RECORDING, type ClipSource, type MemorySound, type MemoryVoice, type SoundSpan } from "./memory-clips"
import { getOutputContext, peekOutputContext } from "./output-context"
import { getTakeBytes } from "./take-bytes"
import { selectedTakeParts } from "./take-parts"
import { encodeWavPcm16 } from "./wav-encode"
import { micIsHeld } from "./mic-hold"
import { SCHEDULE_AHEAD_SEC } from "./clip-preview-window"
import { takeLevelsOf } from "./take-level"
import { selectQueueForFile, selectQueueStateForFile, type QueueForFile, type QueueStateForFile } from "./queue-scope"
import { isHiddenCell } from "@/lib/cells/hidden"
import { isHandheldDevice } from "@/lib/platform"
import { HOLD_PATIENCE_MS, HOLD_SAYS_LOADING_MS } from "./hold-rules"
import { lineName, sayLineSkipped, sayTapToHear } from "./hold-notice"
import { getVideoController, setHeldIntentListener, setTransportHeld } from "@/lib/timeline/video-controller"

export type { QueueForFile, QueueStateForFile }

export type QueueState =
  | { kind: "idle" }
  | { kind: "loading"; cellIndex: number; cellId: string }
  | { kind: "playing"; cellIndex: number; cellId: string }
  | { kind: "paused"; cellIndex: number; cellId: string }
  | { kind: "error"; message: string; cellId?: string }

const IDLE: QueueState = { kind: "idle" }
let state: QueueState = IDLE
const listeners = new Set<() => void>()

function notify(): void { for (const l of listeners) l() }

function sameState(a: QueueState, b: QueueState): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === "error" || b.kind === "error") return a === b
  if (a.kind === "idle" || b.kind === "idle") return true
  return a.cellIndex === b.cellIndex && a.cellId === b.cellId
}

function setState(next: QueueState): void {
  // An unchanged state is not published: every subscriber re-renders on a new
  // object, and the workspace and the whole timeline are among them.
  const unchanged = sameState(state, next)
  if (!unchanged) state = next
  // AQU-2501 (stage 2 review, finding 7): the browser is told whether the run
  // plays (a hold counts as playing) while the queue holds the media keys, and
  // the keys are let go when the run is over. Kept on an unchanged state too: a
  // start that finds nothing to play claims the keys and lands on idle again.
  if (next.kind === "idle") releaseMediaKeys()
  else mediaKeysShow()
  if (unchanged) return
  notify()
}

export function getQueueState(): QueueState { return state }

/**
 * Question 151 review: is the queue running a run of chosen lines (Play
 * selected: a snapshot context, or one over its file's list, `only`)? Such a
 * run plays a chosen line with nothing to hear in silence whatever "Skip
 * lines with nothing to play" says, so the playback bar keeps its Pause and
 * steps while it runs. Read on a state change (the state and the context
 * change together).
 */
export function queueRunsChosenLines(): boolean {
  return state.kind !== "idle" && Boolean(activeContext?.snapshot || activeContext?.only)
}

/**
 * True when an error is `fetchCellAudio`'s missing-bytes 404 sentinel — the R2
 * object for a `frontier-audio://` clip doesn't exist (deleted, or an upload
 * that never completed). Kept distinct from transient/auth failures so the
 * queue can skip the dead clip and surface a clear "missing" state instead of
 * dead-ending on the raw `audio not found (404): not found` as if playback were
 * simply broken.
 */
export function isMissingAudioError(e: unknown): boolean {
  if (e && typeof e === "object" && "status" in e && (e as { status?: unknown }).status === 404) {
    return true
  }
  return e instanceof Error && e.message.includes("audio not found (404)")
}

/** Marks the "this clip has no bytes to play" state in `QueueState.message`.
 *  Screens show `audio.error.clipMissing` for it, never this English text. */
export const MISSING_AUDIO_MESSAGE = "This clip's audio is missing."

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useQueueState(): QueueState {
  return useSyncExternalStore(subscribe, () => state, () => IDLE)
}

/** One value read off the state. A select that returns a primitive
 *  re-renders only when that value changes, not on every new line. */
export function useQueueStateValue<T>(select: (state: QueueState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state), () => select(IDLE))
}

// ── Current-cell selectors (2026-08-07) ─────────────────────────────────────
// The stacked media lens highlights and follows the RUNNING cell in the text
// table. Selector-shaped subscriptions on the same store: the per-cell hook
// re-renders exactly the two rows affected by a cell boundary, and the id
// hook gives the follow driver one primitive value instead of state objects.

function runningCellId(): string | null {
  return state.kind === "playing" || state.kind === "loading" ? state.cellId : null
}

/** True while the queue is RUNNING (playing/loading) this exact cell.
 *
 *  AQU-2253 (review, Nov 9): but not over a linked film's tail. The queue
 *  stays on the last line there (which keeps it the current line, where the
 *  table rests: `useQueueCurrentCellId`), and no line is playing, so the row
 *  does not keep its "playing" ring for the rest of the film. */
export function useIsQueueCurrentCell(cellId: string | undefined): boolean {
  return useSyncExternalStore(
    subscribeClock,
    () => (cellId != null && !progress.filmTail ? runningCellId() === cellId : false),
    () => false,
  )
}

/** The running cell's id, null when idle/paused/errored. */
export function useQueueCurrentCellId(): string | null {
  return useSyncExternalStore(subscribe, runningCellId, () => null)
}

function subscribeClock(listener: () => void): () => void {
  const unsubState = subscribe(listener)
  const unsubProgress = subscribeProgress(listener)
  return () => { unsubState(); unsubProgress() }
}

/** Where Play is on this line, on the clock its words are timed on: its own
 *  recording's, from the section's start for a shared source clip. Null while
 *  Play is not sounding this line: other rows keep a stable null, so the
 *  transport tick does not repaint them. */
export function useQueueWordTime(cell: CellData | undefined): number | null {
  return useSyncExternalStore(
    subscribeClock,
    () => {
      if (!cell || state.kind !== "playing" || state.cellId !== cell.id) return null
      // AQU-2253 (review, Nov 9): over a linked film's tail no line is sounding.
      if (progress.filmTail) return null
      const sec = progress.currentTime
      const lineSec = queueClockIsFileTime(cell) && typeof cell.startTime === "number" && Number.isFinite(cell.startTime) ? cell.startTime : 0
      const slot = timingMode === "audioFirst" ? programme?.byCellId.get(cell.id) : undefined
      return slot ? programmeWordSec(slot, sec - slot.startSec, lineSec) : sec - lineSec
    },
    () => null,
  )
}

/**
 * AQU-2266: `into` seconds into a line, on the clock its words are timed on.
 * Following the recordings the queue's clock runs over the whole file, so it
 * read right on the first line alone. A take in several recordings
 * (take-parts.ts) is timed on the take's own clock, its pieces end to end; -1
 * where nothing of the line's own is said (a pause, between two pieces).
 */
function programmeWordSec(slot: ProgrammeSlot, into: number, sectionStartSec: number): number {
  const win = slot.targetWindow
  if (!win) return slot.sourceWindow && into < slot.sourceLenSec ? slot.sourceWindow.start + into - sectionStartSec : -1
  const pieces = slotPieces(slot) ?? [{ ...win, atSec: slot.targetLeadSec ?? 0 }]
  let before = 0
  let at = -1
  for (const p of pieces) {
    const heard = into - p.atSec
    // Where one lies over another, the later one.
    if (heard >= 0 && heard < p.end - p.start) at = (slot.ownPieces ? before : p.start) + heard
    before += p.end - p.start
  }
  return at
}

/** What the transport is doing on this cell, or null when it is on another
 *  cell or idle. Every other row keeps a stable null. (AQU-1642 follow-up) */
export function useQueueCellKind(cellId: string | undefined): "playing" | "loading" | "paused" | null {
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!cellId) return null
      if (state.kind !== "playing" && state.kind !== "loading" && state.kind !== "paused") return null
      return state.cellId === cellId ? state.kind : null
    },
    () => null,
  )
}

/** Clip seconds where the transport is on this cell — playing, opening it, or
 *  paused there — otherwise null. Unlike useQueueWordTime it holds the
 *  place while paused, which is what the Audio view's card draws. */
export function useQueueCellPosition(cellId: string | undefined): number | null {
  return useSyncExternalStore(
    subscribeClock,
    () => {
      if (!cellId) return null
      if (state.kind !== "playing" && state.kind !== "loading" && state.kind !== "paused") return null
      return state.cellId === cellId ? progress.currentTime : null
    },
    () => null,
  )
}

/** @internal — drive the playhead hook without opening an audio element. */
export function __setQueuePlaybackForTests(next: {
  cellId: string | null
  currentTime: number
  playing: boolean
  /** The run's length; left as it was when absent. */
  duration?: number
  /** The line is loading (the queue between lines): running, not playing. */
  loading?: boolean
}): void {
  // A tick on the same line publishes progress alone, as a playing element's
  // `timeupdate` does; a fresh state object here would re-render every state
  // subscriber on each tick, which real playback never does.
  const kind = next.loading ? "loading" : "playing"
  const nextCellId = next.playing || next.loading ? next.cellId : null
  const currentCellId = state.kind === kind ? state.cellId : null
  if (nextCellId !== currentCellId || (nextCellId == null && state !== IDLE)) {
    state = nextCellId != null ? { kind, cellIndex: 0, cellId: nextCellId } : IDLE
    notify()
  }
  progress = { ...progress, currentTime: next.currentTime, ...(next.duration != null ? { duration: next.duration } : {}) }
  notifyProgress()
}

// ── Missing-clip registry (decision 2026-08-05) ─────────────────────────────
// Lines whose dub audio DEFINITIVELY 404'd (deleted, or an upload that never
// completed) — the timeline paints a per-chip badge from this, so the user is
// told even when the verse keeps playing on its other side. One entry per
// dead dub attachment (the identity the clearing sweep checks).
// Never marked from a probe "unknown" (a flaky network must read as today's
// transient behavior) and never for a pendingSync clip (an outbox take
// legitimately 404s server-side — that is "saving", not "missing").

// AQU-2495 (review, Nov 9): kept and asked BY TAKE (`missingTakeKey`), not by
// line. A line can hold a take on every track, and a cut take's pieces; one
// entry per line marked them all when one file was gone, and could hold only
// one of two dead takes.
const missingClips = new Map<string, { cellId: string; audioId: string }>()
const EMPTY_MISSING: ReadonlySet<string> = new Set()
/** Cached snapshot — useSyncExternalStore needs a STABLE reference between
 *  changes or every consumer re-renders on every check. */
let missingSnapshot: ReadonlySet<string> = EMPTY_MISSING
const missingListeners = new Set<() => void>()

function notifyMissing(): void {
  missingSnapshot = new Set(missingClips.keys())
  for (const l of missingListeners) l()
}

function markClipMissing(cellId: string, audioId: string): void {
  if (missingClips.has(missingTakeKey(cellId, audioId))) return
  const cell = activeContext?.cells.find((c) => c.id === cellId)
  if (cell?.attachments?.[audioId]?.pendingSync) return // saving, not missing
  // The pieces of a cut take are one file: gone for one, gone for all.
  // AQU-2495 (review, Nov 9): …the pieces cut from the SAME file. A piece
  // saved in the Station, or cleaned, is a file of its own in that take, and
  // is marked only when its own file is gone.
  const url = cell?.attachments?.[audioId]?.url
  const pieces = selectedPieceIds(cell?.attachments, audioId).filter((id) => id === audioId || (url != null && cell?.attachments?.[id]?.url === url))
  for (const id of pieces.length > 0 ? pieces : [audioId]) missingClips.set(missingTakeKey(cellId, id), { cellId, audioId: id })
  notifyMissing()
}

/** Re-derive the registry against a fresh cell list: an entry survives only
 *  while its cell still exists and its track still plays the SAME dead clip. */
function sweepMissingClips(cells: readonly CellData[]): void {
  if (missingClips.size === 0) return
  const byId = new Map(cells.map((c) => [c.id, c]))
  let changed = false
  for (const [key, { cellId, audioId }] of missingClips) {
    const cell = byId.get(cellId)
    const att = cell?.attachments?.[audioId]
    const slot = att?.slot != null && !isDefaultTrackSlot(att.slot) ? att.slot : undefined
    if (!cell || !att || att.pendingSync || !resolveTargetPieces(cell, slot).some((p) => p.audioId === audioId)) {
      missingClips.delete(key)
      changed = true
    }
  }
  if (changed) notifyMissing()
}

function subscribeMissing(listener: () => void): () => void {
  missingListeners.add(listener)
  return () => { missingListeners.delete(listener) }
}

/** The takes whose dub audio is definitively missing (server 404), each as
 *  `missingTakeKey(cellId, audioId)`. */
export function useMissingClipTakes(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeMissing, () => missingSnapshot, () => EMPTY_MISSING)
}

export function getMissingClipTakes(): ReadonlySet<string> {
  return missingSnapshot
}

/** The lines holding such a take. */
export function getMissingClipCells(): ReadonlySet<string> {
  return new Set([...missingClips.values()].map((m) => m.cellId))
}

/** @internal — test isolation. */
export function resetMissingClipsForTests(): void {
  missingClips.clear()
  missingSnapshot = EMPTY_MISSING
}

// ── Playback progress (time/duration/rate/volume) ───────────────────────────
// Kept in a separate store from QueueState so the ~4×/sec timeupdate ticks only
// re-render the playback bar's scrubber, not every QueueState consumer.

export interface QueueProgress {
  /** Seconds on the current CLIP's clock. For an imported media file (one
   *  shared clip, sections windowed by trims) this IS file-timeline seconds,
   *  and `duration` is the file length — the transport + timeline playhead
   *  read it directly. (AQU-646) */
  currentTime: number
  duration: number
  /** Playback speed multiplier (persists across tracks). */
  rate: number
  /** 0..1 volume (persists across tracks). */
  volume: number
  /**
   * AQU-1747: true when `currentTime` is a second on the AUDIO-FIRST
   * PROGRAMME clock — the whole file's verses laid end to end, which is the
   * x-axis a Free-timing timeline draws. It is the audio-first counterpart to
   * `queueClockIsFileTime`: between them a consumer can tell a position it may
   * paint from a per-take clock that restarts at 0 and means nothing outside
   * its own clip. Derived in one place (`progOwnsProgressClock`) rather than
   * set per call site, so it cannot drift from whichever path wrote the value.
   */
  programmeClock: boolean
  /**
   * AQU-2501, review of the dev port (Nov 14), SHOULD 1: the run is held — a
   * gate waiting for what its moment needs (`progGateWaits`), or the source's
   * master stopped for a take (`dubHold`). The clock stands still meanwhile,
   * though the state says "playing" for the hold's first HOLD_SAYS_LOADING_MS
   * (the one "loading" rule), so a consumer drawing a moving playhead parks it
   * on this. Derived in one place (`queueHolds`), as `programmeClock` is.
   */
  held?: boolean
  /**
   * AQU-2711 x AQU-2253 (review, Nov 25): where the bar's span starts, on
   * `currentTime`'s clock: the line-by-line clock's start (a milestone's
   * first heard line), so the bar covers `startSec`..`duration`. Absent: 0.
   */
  startSec?: number
  /**
   * AQU-2253 (Sam, Nov 9): true while the programme's clock is past the last
   * line, running on over a linked film's tail (`progEnterTail`). The queue's
   * state still names the last line there, which is how the run stays its
   * file's; this says no line is playing, so nothing captions the film with
   * the last line's words for the rest of its length. Derived with
   * `programmeClock`, in the same place.
   */
  filmTail?: boolean
  /** AQU-2253 (review, Nov 9): true where the linked FILM is the clock (its
   *  tail, and a line it plays behind with nothing of its own, Sam, Nov 9):
   *  the clock is the film's
   *  own second, reported by the film panel, and waits when the film does.
   *  False under a line the queue plays, where the film follows the queue. */
  filmClock?: boolean
  /** AQU-2253 (review 2, Nov 9): true while the queue has given up waiting on
   *  the film as a line's clock (it said nothing for 3 s) and is listening for
   *  it: the panel reports the film's second while it follows the playhead,
   *  and once it is heard moving it is the clock again on the next line. */
  filmQuiet?: boolean
  /**
   * Sam, Nov 30: "play selected does not move the playhead along the
   * timeline with what is playing." Following the recordings, a run of chosen
   * lines (Play selected's snapshot run) lays only its own lines end to end,
   * so `currentTime` is a second on the run's clock, not the timeline's, and
   * `programmeClock` is false. This says where the run is in a way the
   * timeline can place on its own layout: the line, and the seconds into that
   * line's slot. Absent everywhere else.
   */
  runLine?: { cellId: string; sec: number }
  /**
   * Sam, Nov 30 (again): following the source, Play selected plays a chosen
   * line with no part of a shared recording under it from its own take, so
   * `currentTime` is that take's own second, restarting at 0 on each line,
   * and the playhead stood still. This names the take and the second in it,
   * so the timeline can place it where it draws that take. Absent everywhere
   * else (a run on the shared recording's clock needs nothing more).
   */
  runTake?: { cellId: string; audioId: string; sec: number }
}

let progress: QueueProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
const progressListeners = new Set<() => void>()

function notifyProgress(): void { for (const l of progressListeners) l() }

function setProgress(patch: Partial<QueueProgress>): void {
  // The clock domain is re-derived on EVERY publish rather than passed in by
  // each of the ~15 writers: the programme and dubbing paths both write
  // `currentTime`, and a writer that forgot the tag would silently hand a
  // per-clip second to a consumer painting a programme position. (AQU-1747)
  const programmeClock = progOwnsProgressClock()
  const next = { ...progress, ...patch }
  progress = {
    ...next,
    programmeClock,
    held: queueHolds(),
    // AQU-2253 (review, Nov 9): …or the run is carrying on as the tail it
    // already was, though a take has since made the lines longer.
    filmTail: programmeClock && (progLead?.filmTail === true || progOverFilmTail(next.currentTime)),
    // …or the clock in hand IS the film's, whatever the lines under it do.
    filmClock: programmeClock && (progLead?.film != null || progFilmIsClockAt(next.currentTime)),
    filmQuiet: programmeClock && progFilmQuiet,
    runLine: progRunLineAt(next.currentTime),
    runTake: runTakeAt(next.currentTime),
  }
  notifyProgress()
}

/** Review SHOULD 1 (Nov 14): is the run held? See `QueueProgress.held`. */
function queueHolds(): boolean {
  return progGate?.waits === true || dubHold != null
}

/** A hold began or ended: its progress says so (`QueueProgress.held`). */
function publishHeld(): void {
  if ((progress.held === true) !== queueHolds()) setProgress({})
}

/** Nov 30: `QueueProgress.runLine` — where a selected-lines run following the
 *  recordings is, as a line and the seconds into its slot. A second at or past
 *  the run's end is its last line's end. */
function progRunLineAt(sec: number): { cellId: string; sec: number } | undefined {
  if (timingMode !== "audioFirst" || activeContext?.snapshot !== true) return undefined
  if (!programme || progIndex < 0 || programme.slots.length === 0) return undefined
  const last = programme.slots[programme.slots.length - 1]
  const slot = slotAtProgrammeSec(programme, sec) ?? (sec >= last.startSec ? last : null)
  if (!slot) return undefined
  return { cellId: slot.cellId, sec: Math.min(Math.max(0, sec - slot.startSec), slot.slotLenSec) }
}

/** Nov 30: `QueueProgress.runTake` — following the source, the take a
 *  selected-lines run is playing on its own clock, and the second in it. */
function runTakeAt(sec: number): { cellId: string; audioId: string; sec: number } | undefined {
  if (timingMode === "audioFirst" || activeContext?.snapshot !== true) return undefined
  const cell = activeContext.cells[currentIndex]
  if (!cell || queueClockIsFileTime(cell)) return undefined
  const take = masterAudioForCell(cell)
  // Only once the element in hand is this line's take: while the next line
  // opens, the clock still belongs to the one before.
  if (!take || currentAttachmentUrl !== take.url) return undefined
  return { cellId: cell.id, audioId: take.audioId, sec }
}

export function subscribeQueueProgress(listener: () => void): () => void {
  progressListeners.add(listener)
  return () => { progressListeners.delete(listener) }
}
const subscribeProgress = subscribeQueueProgress

export function useQueueProgress(): QueueProgress {
  return useSyncExternalStore(subscribeProgress, () => progress, () => progress)
}

export function getQueueProgress(): QueueProgress { return progress }

/** Subscribe to the whole transport, scoped to one file's cells. The scoping
 *  rule itself lives in `./queue-scope` — see the note there. (AQU-646) */
export function useQueueForFile(cellIds: ReadonlySet<string>): QueueForFile {
  const s = useQueueState()
  const p = useQueueProgress()
  return useMemo(() => selectQueueForFile(s, p, cellIds), [s, p, cellIds])
}

/** `useQueueForFile` without the clock, for a consumer that draws no time. */
export function useQueueStateForFile(cellIds: ReadonlySet<string>): QueueStateForFile {
  const s = useQueueState()
  return useMemo(() => selectQueueStateForFile(s, cellIds), [s, cellIds])
}

// ── Track audibility (round 5: per-track speaker buttons) ───────────────────
// The SOURCE track is the master element; the TARGET track is the dub overlay.
// Muting is strictly `element.muted` — overlay lifecycle never depends on the
// speaker buttons, so unmuting mid-section is positional (you hear the dub
// exactly where it would have been).

export interface TrackAudibility {
  source: boolean
  target: boolean
  /**
   * AQU-646 stage 3: one flag per ADDED track, keyed by its slot.
   *
   * `source` and `target` stay real fields rather than becoming two more map
   * entries, so `loadAudibility`'s existing parse keeps reading every
   * preference already on disk — every project in the app has one.
   *
   * ABSENT MEANS AUDIBLE, the same default-on rule the two named flags use. A
   * brand-new track is heard without anybody having to opt in, and a flag can
   * only ever be there because someone switched it off.
   */
  bySlot?: Record<string, boolean>
  /**
   * AQU-2664 (board 74): the tracks played ALONE — "source", "target" (the
   * default row) or an added track's slot. Empty or absent: nothing soloed,
   * every track heard by its own mute. Personal, kept with the mutes.
   */
  solo?: string[]
  /**
   * Review M4: the audibility keys of the rows drawn now (the timeline says).
   * Solo entries for anything else are ignored (track-slots `activeSolo`).
   * Not persisted.
   */
  drawn?: string[]
}

let audibility: TrackAudibility = { source: true, target: true }
const audibilityListeners = new Set<() => void>()

/**
 * THE MUTED RULE (AQU-2501, stage 3 fix review, finding 2): mute changes only
 * what is heard. A muted track or a muted original is made ready, held for,
 * started and kept in step exactly as an unmuted one is, at no volume — so an
 * unmute is heard at once, in step, with nothing paused or sought for it (as
 * on dev). Nothing in the timing asks whether a track is muted.
 */
export function setQueueAudibility(next: TrackAudibility): void {
  audibility = {
    source: Boolean(next.source),
    target: Boolean(next.target),
    ...(next.bySlot ? { bySlot: { ...next.bySlot } } : {}),
    ...(next.solo && next.solo.length > 0 ? { solo: [...next.solo] } : {}),
    ...(next.drawn ? { drawn: [...next.drawn] } : {}),
  }
  // AQU-2471 (review, Nov 9): through setPlayerMuted, which keeps a player
  // straight to the output muted while the main volume is 0 as well.
  if (currentAudio) setPlayerMuted(currentAudio, sourceElementMuted(currentAudio))
  if (progSpare) setPlayerMuted(progSpare.el, sourceElementMuted(progSpare.el)) // AQU-2501 (review 2, Nov 9)
  // PER ENTRY now, not one blanket flag. Adding `slot` to `OverlayEntry` is
  // what gave this sweep something to discriminate on — before it, every
  // overlay in the pool followed the single `target` boolean and there was no
  // way to silence one track and not another.
  for (const e of overlayPool) entrySetMuted(e, !slotAudible(audibility, e.slot))
  for (const l of audibilityListeners) l()
}

export function getQueueAudibility(): TrackAudibility { return audibility }

// ── AQU-2253: the film voices the original ──────────────────────────────────
//
// Following the recordings on a file with a film, the film's own sound plays
// straight through with its picture (Sam, Oct 29), on its own clock. The
// programme's original — the same speech, cut into each line's window — must
// then go quiet, or it would sound twice and out of step. It still PLAYS, muted,
// so it goes on clocking its verses exactly as before: nothing about the
// layout, the hand-on or "Skip lines with nothing to play" changes. Following
// the source the recording stays the sound and the picture is the silent one,
// so this only ever touches the programme's own source element.
let progSourceVoicedByFilm = false
/** The element `progOpenSource` opened, the only one this ever mutes. */
let progSourceAudio: HTMLAudioElement | null = null

function sourceElementMuted(el: HTMLAudioElement): boolean {
  // The merge with AQU-2501: the original's other player is the programme's
  // original too, and goes quiet with it.
  return !sourceHeard(audibility) || (progSourceVoicedByFilm && (el === progSourceAudio || el === progSpare?.el) && timingMode === "audioFirst")
}

export function setProgrammeSourceVoicedByFilm(on: boolean): void {
  progSourceVoicedByFilm = on
  if (currentAudio) setPlayerMuted(currentAudio, sourceElementMuted(currentAudio))
  if (progSpare) setPlayerMuted(progSpare.el, sourceElementMuted(progSpare.el))
}

// ── AQU-2253 (Sam, Nov 9): a linked film runs on past the lines ─────────────
//
// Following the recordings, a LINKED film plays on its own clock, so Play runs
// to whichever ends later: the lines or the film. The film is never the
// queue's to play: its picture follows the programme's clock, with its own
// sound (MediaVideoPane). So all the queue does is keep that clock running
// past the last line, to the film's end, exactly as it does under a take on
// another track that runs on past the last line (`progEnterTail`); the picture,
// already playing, simply carries on, and nothing here ever starts it.
//
// The workspace says how long the film is and whose it is (`setProgrammeFilm`),
// and says nothing (null) wherever Play must end with the lines as it always
// did: following the source, an imported film (cut into its lines), a film
// that could not be loaded, one that is not on screen. The lines are named so
// that only a run of that file's whole list runs on over its film: one line
// played on its own, a run of some of the lines (a selection), a book's
// chapter and another file's lines all end where their lines end.
//
// AQU-2253 (Sam, Nov 9): the film is also the lines' SOURCE. "Skip lines with
// nothing to play" lands only where there is literally nothing to play,
// recorded or source, so a line with nothing of its own that the film plays
// behind is played: the playhead crosses it in real time with the film
// running, on the film's clock, whatever the setting says. One rule, in the
// middle of the file as after the last recorded line, with something recorded
// or nothing (lib/timeline/programme's `whatSlotPlays`, `filmOverRun`). Its
// length not known yet still counts (the film may cover the line); past its
// end there is no film.
export type { ProgrammeFilm }
let progFilm: ProgrammeFilm | null = null
const progFilmListeners = new Set<() => void>()
/** The film's end for the run the programme is laid out for, where Play runs
 *  on past the last line to it; 0 when the run has no film to run on over.
 *  Worked out when either changes (`progFilmResolve`), never per line. */
let progFilmEndSec = 0
/** AQU-2253 (Sam, Nov 9): how far the film plays behind the run's lines, on
 *  its clock (Infinity while its length is not known yet; 0 with no film
 *  behind them). A line with nothing of its own that starts before it has the
 *  film to play (`progFilmPlaysUnder`). */
let progFilmCoverSec = 0
/** AQU-2253 (review 2, Nov 9): the film said nothing for 3 s while it was a
 *  line's clock (`FILM_CLOCK_PATIENCE_MS`): a film whose length never came in,
 *  a YouTube player that never loaded, a seek that never landed. Until it is
 *  heard from again, a line it plays behind with nothing of its own is crossed
 *  on the queue's own timer with the film following, as under a recorded
 *  line, and never skipped. Over the film's tail there is nothing but the
 *  film, and the run still waits for it. */
let progFilmQuiet = false
/** The film's last second heard while it was quiet: it is back once a later
 *  report has moved on from it. */
let progFilmQuietSec: number | null = null

/** AQU-2253 (review, Nov 9): the file the workspace's last word was about:
 *  the one on screen. */
let progFilmFileId: string | null = null

export function setProgrammeFilm(film: ProgrammeFilm | null, fileId: string | null = null): void {
  // AQU-2253 (review, Nov 9): another file has come on screen. A run the film
  // is the clock of ends at once, whatever the other file is: its film left
  // the screen with its panel, so nothing would move the run's clock or end
  // it, and left running it would start the film by itself when its file came
  // back. (A run still on its recorded lines plays them out as on any file,
  // and a paused one stays paused.) Not the lines running out: nothing is told.
  if (fileId !== progFilmFileId) {
    progFilmFileId = fileId
    if (progLead?.film && progRunning()) progFinish()
  }
  if (progFilm === film) return
  if (
    progFilm && film && progFilm.endSec === film.endSec && progFilm.cellIds === film.cellIds &&
    (progFilm.runsOn !== false) === (film.runsOn !== false)
  ) return
  // AQU-2253 (review 2, Nov 9): its length come in (or changed), or the film
  // gone or back: a film that went quiet gets a fresh chance.
  if (!film || !progFilm || film.endSec !== progFilm.endSec) progForgetFilmQuiet()
  progFilm = film
  progFilmResolve()
  if (timingMode === "audioFirst" && programme && progIndex >= 0) {
    setProgress({ duration: progEndSec(programme) })
    // Over the film's tail already: its clock runs to the film's NEW end, or,
    // with no film any more (it could not be loaded), the run ends here
    // rather than wait out a film that is not playing. A film whose lines
    // are for the moment not the run's (a line added, and the run's own list
    // arriving a beat later) changes nothing: the next word settles it.
    if (!film || progFilmEndSec > 0) progReenterFilmTail()
    // AQU-2253 (Sam, Nov 9): …and under a line the film plays behind, the
    // same: its clock is held to the film's new end, or, with no film, the
    // rest of the line is crossed on the queue's own.
    if (!film || progFilmCoverSec > 0) progFilmLineRecheck()
  }
  for (const l of progFilmListeners) l()
}

/**
 * The workspace's word about the linked film (see `setProgrammeFilm`), for a
 * surface showing lines: the bottom strip reads it with `filmOverRun` (the
 * length shown before anything plays reaches the film's end where Play runs
 * on to it), and the strip and "Play selected" hand it to
 * `linesPlaybackStopsAt` (Play is offered, and what is counted).
 */
export function useProgrammeFilm(): ProgrammeFilm | null {
  return useSyncExternalStore(
    (l) => {
      progFilmListeners.add(l)
      return () => { progFilmListeners.delete(l) }
    },
    () => progFilm,
    () => progFilm,
  )
}

/**
 * Sam, Nov 12 (question 44): the film is behind every run on the file's clock
 * of the film's lines: a line of it nobody has recorded is a line, played,
 * not skipped, as Play and Play all play it. A run of chosen lines (`only`)
 * still ends with its lines: no run on to the film's end. A run of lines on
 * their own (`snapshot`) has no film behind it (the review, Nov 12): its
 * clock starts at 0:00 wherever its lines are, so the film panel keeps the
 * picture still under it.
 */
function progFilmResolve(): void {
  const ctx = activeContext
  const prog = programme
  const over = timingMode === "audioFirst" && ctx && !ctx.snapshot && prog && prog.slots.length > 0
    ? filmOverRun(progFilm, ctx.cells.map((c) => c.id))
    : null
  progFilmEndSec = ctx?.only ? 0 : over?.runsOnToSec ?? 0
  progFilmCoverSec = over?.coverSec ?? 0
}

/**
 * May the film be this run's clock where only the film plays? Only on a run
 * of the file's lines played through (Play, Play all, Space, a click). Not on
 * a run of chosen lines (`only`): the film follows its clock, the file's, as
 * under a recorded line, and a line only the film plays is crossed on the
 * queue's own timer.
 */
function progFilmMayBeClock(): boolean {
  return !activeContext?.only
}

/** Is this programme second past the last line, on a run with a film to run
 *  on over? (`QueueProgress.filmTail`) */
function progOverFilmTail(sec: number): boolean {
  if (progFilmEndSec <= 0) return false
  const slots = programme?.slots ?? []
  const last = slots[slots.length - 1]
  if (!last || progIndex !== slots.length - 1) return false
  const linesEnd = last.startSec + last.slotLenSec
  return progFilmEndSec - linesEnd > HOLD_MIN_SEC && sec >= linesEnd - 0.001
}

/** AQU-2253 (Sam, Nov 9): a line with nothing of its own that the film plays
 *  behind: the film is its source, so it is played, on the film's clock. */
function progFilmPlaysUnder(slot: ProgrammeSlot): boolean {
  return whatSlotPlays(slot, progUnderLayers, progFilmCoverSec) === "film"
}

/** AQU-2253 (review, Nov 9): is the FILM the clock at this programme second?
 *  Where only the film plays: across a line it plays behind with nothing of
 *  its own (Sam, Nov 9: anywhere in the file, recorded lines or none), and
 *  after the last line once no take on another track still plays out there.
 *  Not in the film's last moment, a still frame (`progArmFilmClock`). */
function progFilmIsClockAt(sec: number): boolean {
  if (!progFilmMayBeClock()) return false
  if (progFilmCoverSec - sec <= FILM_END_GUARD_SEC) return false
  if (progOverFilmTail(sec)) return !layersSoundIn(progLayers, sec + HOLD_MIN_SEC, Infinity)
  // AQU-2253 (review 2, Nov 9): a film that went quiet as a line's clock is
  // not one until it is heard from again (`progFilmGoneQuiet`).
  if (progFilmQuiet) return false
  const slot = programme ? slotAtProgrammeSec(programme, sec) : null
  return slot != null && progFilmPlaysUnder(slot)
}

/** AQU-2253 (review 2, Nov 9): could the film be the clock of a line at this
 *  second: its picture runs there (not its last moment), and it has not gone
 *  quiet. */
function progFilmCanCarryLineAt(sec: number): boolean {
  return progFilmMayBeClock() && !progFilmQuiet && progFilmCoverSec - sec > FILM_END_GUARD_SEC
}

/** How long the run is: the programme, or a linked film that outlasts it. */
function progEndSec(prog: Programme): number {
  return Math.max(prog.totalSec, progFilmEndSec)
}

export function useQueueAudibility(): TrackAudibility {
  return useSyncExternalStore(
    (l) => {
      audibilityListeners.add(l)
      return () => { audibilityListeners.delete(l) }
    },
    () => audibility,
    () => audibility,
  )
}

// ── Single owned audio element ──────────────────────────────────────────────

let currentAudio: HTMLAudioElement | null = null
let currentUrl: string | null = null
let currentSeq = 0

/**
 * AQU-2501 (review 2, Nov 9): the pauses the queue itself asked a player for,
 * not yet heard back from as its `pause` event — per player, so a pause the
 * system makes (headphones unplugged, a pause key, an interruption) can be
 * told from ours. Per player rather than one count: the original now has two
 * players taking turns, and a browser fires `pause` a moment after the call,
 * by when the one it was for may no longer be the one playing.
 */
const ownPauses = new WeakMap<HTMLMediaElement, number>()

/** Pause a player for the queue's own reasons. */
function pauseOwn(el: HTMLMediaElement): void {
  if (el.paused) return
  ownPauses.set(el, (ownPauses.get(el) ?? 0) + 1)
  el.pause()
}

/** AQU-2501 (stage 2): the plays the queue itself asked a player for, not yet
 *  heard back from as its `play` event — so a play the system makes (a
 *  headphone or media-key Play, AirPods put back in) can be told from ours. */
const ownPlays = new WeakMap<HTMLMediaElement, number>()

/** Play a player for the queue's own reasons. */
function playOwn(el: HTMLMediaElement): Promise<void> {
  ownPlays.set(el, (ownPlays.get(el) ?? 0) + 1)
  return el.play()
}

/** Its `play` event: true when it was one the queue asked for. */
function tookOwnPlay(el: HTMLMediaElement): boolean {
  const n = ownPlays.get(el) ?? 0
  if (n <= 0) return false
  if (n === 1) ownPlays.delete(el)
  else ownPlays.set(el, n - 1)
  return true
}

/** Its `pause` event: true when it was one the queue asked for. */
function tookOwnPause(el: HTMLMediaElement): boolean {
  const n = ownPauses.get(el) ?? 0
  if (n <= 0) return false
  if (n === 1) ownPauses.delete(el)
  else ownPauses.set(el, n - 1)
  return true
}

// ── Target-audio overlay pool (rounds 5-7) ──────────────────────────────────
// Dub elements that fire as the master clock crosses each chip's audible
// start. Round 7: a bounded POOL instead of a single element — an overlong
// dub rings to its natural end WHILE the next one starts on time ("both
// sound"; the timeline draws the same overlap). Entries die at their natural
// end, at their trim end-stop, on error, on eviction (oldest, at the player
// ceiling — AQU-2471), or when their cell re-fires (replacement — no echo).

interface OverlayEntry {
  cellId: string
  /**
   * AQU-646 stage 3: WHICH TRACK this overlay belongs to.
   *
   * Everything below used to be keyed by `cellId` alone, which was exact while
   * a line could hold one dub. Extra target-audio tracks mean a line can hold
   * several AND THEY SHOULD ALL SOUND — so the key becomes (cell, slot).
   * Without it three separate places actively suppress the second take:
   * `soundingKeys` below, `planTargetOverlay`'s already-sounding guard, and
   * `executeFire`'s "re-firing a cell replaces its own entry".
   *
   * It is also the discriminator per-track MUTING needs: the audibility sweep
   * had nothing on an entry to tell it which track's flag applied.
   */
  slot: string
  audioId: string
  /** Null while the src resolves — the entry exists from the synchronous
   *  moment of fire so membership doubles as the re-entry guard. */
  element: HTMLAudioElement | null
  /** Object URL to revoke (blob playback only). */
  url: string | null
  /** Trim end on the CLIP's clock; null = play to natural end. */
  stopAtClipSec: number | null
  /** AQU-1767: dubbing's timer aimed at `stopAtClipSec`, between timeupdate ticks. */
  endStopTimer?: ReturnType<typeof setTimeout> | null
  /** AQU-2494 (review, Nov 9): a cut take played as ONE joined copy (following
   *  the recordings): its pieces, so each is mixed at its own volume and fades
   *  where it sits in the copy. Absent on every other entry. */
  joinedPieces?: readonly { audioId: string; start: number; end: number; gapBeforeSec?: number; overlapBeforeSec?: number }[]
  /**
   * AQU-2252: a LAYER — a take on an added track, sounding on its own while
   * the file follows its recordings — and the programme second it was fired
   * to start at. Absent on a line's own take, which is the only entry the
   * programme transport ever clocks a line by: every lookup of "this line's
   * dub" skips layers (`progMainEntry`).
   */
  layer?: { startSec: number }
  /** AQU-2252: where on its clip it was when it was let go — so a line's own
   *  take that stopped short of its window (an error, a clip shorter than its
   *  measured length) says where its sound really ended. */
  lastClipSec?: number
  /**
   * AQU-2471 (Sam, Nov 9): a short clip played from MEMORY — its decoded audio
   * on the mixer — rather than on a player, which `element` would be (it stays
   * null). It carries the plan it was fired with, so it can be handed to a
   * player when the speed changes, and the second it was scheduled for when it
   * was handed to the mixer ahead of its start. Read it through the `entry…`
   * helpers below, which answer for a player and a memory clip alike.
   */
  memory?: { voice: MemoryVoice; plan: FirePlan; dueSec: number | null; when?: number }
  /**
   * AQU-2501 (Sam, Nov 9): a line's own take whose line the programme's clock
   * has ended while its player — which started a little late — still has its
   * last moment to play. It is no line's take any more (`progMainEntry` skips
   * it): it plays out to its end and goes, under the next line, which came in
   * on time. (Stage 3: the one rule for a take on a player — it starts when
   * its player starts, and plays out to its own end.)
   */
  ringOut?: true
}

const overlayPool: OverlayEntry[] = []

/**
 * AQU-2471 (Sam, Nov 9): players are made as clips need them — one when a clip
 * starts, dropped when it ends — with no per-track allowance. Three per track
 * assumed dialogue (two voices overlapping, one slack); effects, footsteps and
 * several tracks over each other blew through it, and a clip due with no
 * player free came in late or not at all.
 *
 * The only limit left is a SAFETY CEILING, because browsers start pausing or
 * refusing audio players somewhere in the dozens, and phones and iPads far
 * sooner than computers. Past it the rule that held at the old cap still
 * holds: the clips already playing carry on, a layer that comes due waits for
 * a player to come free, and a fired take pushes out the oldest layer first.
 */
const PLAYER_CEILING_COMPUTER = 32
const PLAYER_CEILING_HANDHELD = 16
/** Read once, on first use: what kind of device this is does not change. */
let playerCeilingMemo: number | null = null

/**
 * The target slots currently on screen, published by the timeline.
 *
 * A module-level setter rather than a parameter threaded through every
 * `planTargetOverlay` call site — the same shape `setQueueTimingMode` uses, and
 * for the same reason: the call sites are many and none of them has any other
 * business knowing about tracks.
 */
let targetSlots: readonly string[] = [RECORDING_SLOT]

const sameSlots = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((s, i) => s === b[i])

export function setQueueTargetSlots(slots: readonly string[]): void {
  const next = slots.length > 0 ? slots : [RECORDING_SLOT]
  const same = sameSlots(next, targetSlots)
  targetSlots = next
  // AQU-2252: following the recordings the added tracks are laid into the
  // programme, so a track gone or back (an undone deletion, whose cells can
  // land before its track) re-flows one that is playing — as a change to
  // which tracks are layers does.
  if (!same && timingMode === "audioFirst" && progIndex >= 0 && activeContext) queueLinesChanged(activeContext.cells)
}

export function getQueueTargetSlots(): readonly string[] {
  return targetSlots
}

/**
 * AQU-2252 (Sam, Oct 29): the added tracks made LAYERS — their takes set no
 * line's length while the file follows its recordings. Published beside the
 * target slots, by the same workspace, from the same tracks the timeline
 * draws, so the transport lays every line out at the length the timeline
 * shows. A change re-flows a programme that is playing.
 */
let layerTrackSlots: readonly string[] = []

export function setQueueLayerTrackSlots(slots: readonly string[]): void {
  const same = sameSlots(slots, layerTrackSlots)
  layerTrackSlots = [...slots]
  if (same) return
  if (timingMode === "audioFirst" && progIndex >= 0 && activeContext) queueLinesChanged(activeContext.cells)
}

/**
 * Sam, Nov 27: with Split into milestones on, where the milestone's first
 * line sits on the film's clock, following the recordings (the workspace's
 * `milestoneWindowStart`, lib/timeline/sequence-timeline). The programme is
 * laid out from it, so the queue's clock, the bar and a linked film following
 * it read the film's own time, and the bar's span starts there. 0: the whole
 * file, laid out from 0:00 as always. A change re-flows a programme that is
 * playing, as a change of layers does.
 */
let programmeOriginSec = 0

export function setQueueProgrammeOrigin(sec: number): void {
  const next = Number.isFinite(sec) && sec > 0 ? sec : 0
  if (next === programmeOriginSec) return
  programmeOriginSec = next
  if (timingMode === "audioFirst" && progIndex >= 0 && activeContext) queueLinesChanged(activeContext.cells)
}

/** AQU-2471 (Sam, Nov 9): how many players may sound at once — 32 on a
 *  computer, 16 on a phone or an iPad. Not per track: every track shares it. */
function playerCeiling(): number {
  playerCeilingMemo ??= isHandheldDevice() ? PLAYER_CEILING_HANDHELD : PLAYER_CEILING_COMPUTER
  return playerCeilingMemo
}

/** @internal — tests change the device and read the ceiling again. */
export function __resetPlayerCeilingForTests(): void {
  playerCeilingMemo = null
}

/** @internal — tests: the player the queue plays (or paused) the line on —
 *  not one made ready ahead for the next line. */
export function __currentPlayerForTests(): HTMLAudioElement | null {
  return currentAudio
}

/** The (cell, slot) pairs currently sounding. A cell alone is not enough: two
 *  takes on one line, on different tracks, are the point of multi-track. */
function soundingKeys(): ReadonlySet<string> {
  // AQU-1767: each entry answers for its track AND for its own piece, so a cut
  // line's second piece is not mistaken for the first one still ringing.
  const keys = new Set(overlayPool.flatMap((e) => [`${e.cellId}\u0000${e.slot}`, overlayPieceKey(e.cellId, e.slot, e.audioId)]))
  // AQU-2501 (Nov 19): …and what has been heard to its end counts as sounding.
  for (const k of heardToEnd) keys.add(k)
  return keys
}

/**
 * AQU-2501 (Nov 19): the takes (and pieces) that have played to their own end
 * since the last jump or line change. The planner is stateless: "not sounding,
 * and the playhead inside it" means "start it" — and a picture says where it
 * is a little after it was there, so a tick landing just before a take's end,
 * after its audio had played out on the audio clock, started its tail again
 * (a blip of a few ms; with the picture frozen a moment, most of a second
 * heard twice). What has been heard is remembered, and never started again
 * until a jump (`disposeAllOverlays`) or a change to the lines lets it go.
 */
const heardToEnd = new Set<string>()

/** A take, or a piece of one, played to its own end (not failed, not cut off). */
function noteHeardToEnd(entry: OverlayEntry): void {
  heardToEnd.add(overlayKey(entry.cellId, entry.slot))
  heardToEnd.add(overlayPieceKey(entry.cellId, entry.slot, entry.audioId))
}

/** AQU-1767: one PIECE of a cut take on one track. */
export function overlayPieceKey(cellId: string, slot: string, audioId: string): string {
  return `${cellId}\u0000${slot}\u0000${audioId}`
}

export function overlayKey(cellId: string, slot: string): string {
  return `${cellId}\u0000${slot}`
}

/** Round 6: a dub whose start lies AHEAD of the clock — armed here, fired by
 *  the master's ontimeupdate when the clock crosses it. Invariant: non-null
 *  iff the last applied overlay plan was "arm". */
/** AQU-646 stage 3: ONE PER TRACK. It was a single slot, which was exact while
 *  a line could hold one dub; with several tracks, arming track 2's take would
 *  have thrown away track 1's arm and the first would never have fired. */
let pendingDubs: Array<{ cellId: string; slot: string; dueSec: number }> = []

/** Meeting 2026-08-05 (end-based drag bounds): a dub belonging to a LATER
 *  section whose audible start falls inside the CURRENT section's window — a
 *  chip slid backwards into the previous verse's slack. Armed alongside
 *  pendingDub (both slots legitimately coexist); the master tick is the ONLY
 *  fire point. Derived state: unconditionally recomputed at every point the
 *  current cell/position/cells change, so it can never go stale. Dubbing-only. */
let pendingEarlyDubs: Array<{ cellId: string; slot: string; dueSec: number }> = []

// AQU-646: mutable current-segment state, readable by the element handlers.
// With seamless same-clip advance the element OUTLIVES the cell it was opened
// for — handlers must not close over a stale index/trim, they read these.
let currentIndex = -1
let currentTrim: MasterWindow | null = null
/** Fires at the next edge of a line's own take — a split's gap or the trim's
 *  end — so the take stops there and not up to a timeupdate (~250ms) later. */
let takeEdgeTimer: ReturnType<typeof setTimeout> | null = null
/** The cell ATTACHMENT url (e.g. frontier-audio://…) — NOT the resolved src,
 *  so the streaming→blob fallback swap doesn't break same-clip matching. */
let currentAttachmentUrl: string | null = null
/** Seek target applied on loadedmetadata (Safari rejects pre-metadata seeks). */
let pendingStartSeconds: number | null = null
/** A move within a line asked for while its clip was still being fetched. */
let openingSeek: { cellId: string; sec: number } | null = null
/** AQU-1767: the dubbing master's tick, at a given second — for the timer that
 *  fires a made-ready dub at its start. Null with no master open. */
let queueTickAt: ((atSec: number) => void) | null = null

// ── SUB-53: audio-first transport state ─────────────────────────────────────
// In DUBBING everything above holds: the imported file is the master and the
// clock, and dubs ride on top of it. In AUDIO-FIRST the verses are laid out end
// to end (lib/timeline/programme.ts) and both sides of a verse start together;
// whichever side is shorter falls silent for the rest of the verse. Rather than
// a synthetic clock, the LONGER side clocks its own verse — so timing stays
// sample-accurate and cannot drift. The source side still lives on
// `currentAudio` and the dub still lives in the overlay pool, so muting, rate,
// volume and the app-wide audio coordinator all keep working untouched.
let timingMode: AudioTimingMode = "dubbing"
let programme: Programme | null = null
/** AQU-2252: the verses of `programme` a take on another track sounds in (its
 *  own, or one running on from a line before). Such a verse is held under it,
 *  so it has something to hear: "Skip lines with nothing to play" never skips
 *  it, and never plays it through as silence. */
let progUnderLayers: ReadonlySet<string> = new Set()
/** Index into `programme.slots` — the verse the transport is on. */
let progIndex = -1
/** Whether the current PAUSED cue was user-chosen (a click/seek). A paused cue
 *  builds no gate, so the explicit flag would die here — and the resume that
 *  re-enters through progPlaySlot must keep AQU-660 parity: an explicitly
 *  chosen verse whose dub is missing SURFACES that instead of silently
 *  skipping. Set by the cue-paused branch, consumed (reset) by any live
 *  slot open. */
let progCuedExplicit = false
/** FORTIFY: pause-during-a-cold-dubbing-load has no element to pause — this
 *  flag carries the cancellation across playAt's resolve so the load lands
 *  CUED instead of auto-playing after the user said stop. Set by playAt to
 *  whether the open plays when it lands (AQU-2784: a cue's "loading" is not
 *  "playing"). */
let dubbingWantPlay = true

const coordinatorController: ActiveAudioController = {
  isPlaying: () => Boolean(currentAudio && !currentAudio.paused),
  play: async () => { try { await currentAudio?.play() } catch { /* coordinator-driven, ignore */ } },
  pause: () => { currentAudio?.pause() },
}

function removeOverlayEntry(entry: OverlayEntry): void {
  const i = overlayPool.indexOf(entry)
  if (i >= 0) overlayPool.splice(i, 1)
  if (entry.endStopTimer != null) {
    clearTimeout(entry.endStopTimer)
    entry.endStopTimer = null
  }
  const el = entry.element
  if (el) {
    entry.lastClipSec = el.currentTime
    el.onended = null
    el.onerror = null
    el.ontimeupdate = null
    el.onplaying = null
    el.onloadedmetadata = null
    el.onpause = null // AQU-2501 (review 2, Nov 9): let go, not paused by the system
    el.pause()
    el.src = ""
    entry.element = null
  }
  if (entry.url) {
    URL.revokeObjectURL(entry.url)
    entry.url = null
  }
  const memory = entry.memory
  if (memory) {
    entry.lastClipSec = memory.voice.positionSec()
    memory.voice.onended = null
    memory.voice.stop()
    entry.memory = undefined
  }
}

// ── AQU-2471: a pool entry sounds on a player OR from memory ────────────────
// The pool's sweeps (play, pause, mute, where it is) ask these, so no call site
// has to tell a player from a clip played from memory.

/** Loaded and able to sound (a player whose clip resolved, or a clip in memory). */
function entrySounds(e: OverlayEntry): boolean {
  return e.element != null || e.memory != null
}

function entryPaused(e: OverlayEntry): boolean {
  if (e.element) return e.element.paused
  return e.memory ? e.memory.voice.paused : true
}

/** Where it is on its own clip's clock; null while it has nothing to say. */
function entryClipSec(e: OverlayEntry): number | null {
  if (e.element) return e.element.currentTime
  return e.memory ? e.memory.voice.positionSec() : null
}

function entryMuted(e: OverlayEntry): boolean | null {
  if (e.element) return e.element.muted
  return e.memory ? e.memory.voice.muted : null
}

/** May replace the entry in the pool: sweep a copy. `when`: the moment of the
 *  audio clock a take in memory carries on at (AQU-2501, stage 2: with the
 *  programme's clock, after a hold), as soon as it can when absent. */
function entryPlay(e: OverlayEntry, when?: number): void {
  if (e.element) void playOwn(e.element).catch(progStartRefused)
  else if (e.memory) {
    // AQU-2471 (review, Nov 9): the audio context stopped running while it was
    // paused (a phone call, the tab gone away): it carries on from its place
    // on a player, which is heard now and keeps time. (AQU-2501, stage 2:
    // following the recordings the run holds for the clock instead.)
    e.memory.voice.play(when)
  }
}

/** May take the entry out of the pool: sweep a copy. `atTime`: the moment of
 *  the audio clock a take in memory is paused on (now when absent). */
function entryPause(e: OverlayEntry, atTime?: number): void {
  if (e.element) {
    pauseOwn(e.element) // AQU-2501 (review 2, Nov 9): ours, not the system's
    // AQU-2471 (review, Nov 9): a player sent straight to the output while the
    // context was asleep goes into the mixer here, paused, once it runs.
    mixIfAwake(e.element)
    return
  }
  const memory = e.memory
  if (!memory) return
  if (memory.voice.pending()) {
    // Handed to the mixer ahead of its start and not sounding yet: it goes back
    // to waiting for its moment, or a resume would start it early.
    removeOverlayEntry(e)
    // AQU-2501: following the recordings a line's own take handed over ahead
    // is handed over again from the programme's clock when it runs again.
    if (!e.layer && memory.dueSec != null && timingMode !== "audioFirst") memoryAhead.push({ plan: memory.plan, dueSec: memory.dueSec })
    return
  }
  memory.voice.pause(atTime)
}

function entrySetMuted(e: OverlayEntry, muted: boolean): void {
  if (e.element) setPlayerMuted(e.element, muted)
  else e.memory?.voice.setMuted(muted)
}

/** AQU-2471: the players sounding. A clip played from memory has none. */
function soundingPlayerCount(): number {
  let n = 0
  for (const e of overlayPool) if (!e.memory) n++
  return n
}

/**
 * AQU-2471: what the ceiling counts — the players sounding and (review, Nov 9)
 * the players MADE READY ahead of their turn: following the source, the next
 * takes on each track (`dubStash`, two per track); following the recordings,
 * the next line's own take on a player (`progReady`). A browser counts those
 * too, and on an iPad with eight tracks they doubled the ceiling. Sounding
 * comes first: at the ceiling no player is made ready, and one already made
 * gives way to a clip that is due (makeRoomForPlayer, makeRoomForLineTake)
 * before any sounding clip is pushed out.
 */
function playerCount(): number {
  return soundingPlayerCount() + dubStash.size + (progReady ? 1 : 0)
}


/**
 * Room for the player a due clip is about to take. At the ceiling the players
 * made ready for OTHER clips go first — a head start, not sound — then the
 * oldest ringing dub: a layer before a line's own take, which the programme
 * transport clocks the line by. The clip's own made-ready player, if it has
 * one, is the one it is about to take (or replace), so it does not count.
 */
function makeRoomForPlayer(plan: FirePlan): void {
  const ownKey = stashKey(plan.cellId, plan.slot, plan.audioId)
  const full = () => playerCount() - (dubStash.has(ownKey) ? 1 : 0) >= playerCeiling()
  for (const key of [...dubStash.keys()]) {
    if (!full()) return
    if (key !== ownKey) disposeStashed(key)
  }
  // (Second browser pass): the next line's take's player gives way only after
  // every other head start, and before anything sounding.
  if (full()) progDropReady()
  for (let oldest = oldestPlayer(); oldest && full(); oldest = oldestPlayer()) removeOverlayEntry(oldest)
}

/** The player the ceiling pushes out first: the oldest layer, then the oldest. */
function oldestPlayer(): OverlayEntry | undefined {
  return overlayPool.find((e) => !e.memory && e.layer) ?? overlayPool.find((e) => !e.memory)
}

/**
 * AQU-2471 (browser pass, Nov 9): room for the player a LINE'S OWN take is
 * about to take, following the recordings (one memory cannot hold). A line's
 * own new take is never kept waiting by layers. At the ceiling what gives way
 * is the oldest layer sounding on a player: a take on another track before an
 * earlier line's own take that is ringing on under this one (AQU-2432), which
 * is the last to go. (No player made ready for another line is left by then:
 * a line that opens lets go of one that is not its own, `progCueTarget`.)
 */
function makeRoomForLineTake(): void {
  while (playerCount() >= playerCeiling()) if (!pushOutOldestLayer()) return
}

/** The oldest layer on a player gives up its seat for a line's own take (the
 *  first back when a seat frees, if it was being heard). False: none to give. */
function pushOutOldestLayer(aheadSec?: number): boolean {
  // Ahead of the line (`progPrepareTake`): only a layer on another track that
  // is still sounding when the line opens.
  const oldest = aheadSec != null
    ? overlayPool.find((e) => !e.memory && e.layer && !isDefaultTrackSlot(e.slot) && !(secLeftOf(e) <= aheadSec))
    : overlayPool.find((e) => !e.memory && e.layer && !isDefaultTrackSlot(e.slot)) ??
      overlayPool.find((e) => !e.memory && e.layer)
  if (!oldest) return false
  if (oldest.element && !oldest.element.paused) progLayersHeardOut.add(layerKey(oldest))
  removeOverlayEntry(oldest)
  return true
}

/**
 * AQU-2471 (second browser pass, 6c): how long before the next line's take is
 * due its seat is taken from the oldest layer, when every seat is sounding
 * (earlier lines' takes ringing on over it fill the seat kept for it). A
 * player is made and loaded in that time even on a slow iPad (a fifth of a
 * second measured on a computer); the layer stops at most this much sooner
 * than it would have when the line opened.
 */
const SEAT_AHEAD_SEC = 1
/** What a seat that frees by itself must leave for the take's player to load. */
const SEAT_LOAD_SEC = 0.3

/** Seconds a pool player has left to sound (to its stop, or its clip's end);
 *  Infinity when it cannot say. */
function secLeftOf(e: OverlayEntry): number {
  const el = e.element
  if (!el || el.paused) return Infinity
  const end = e.stopAtClipSec ?? (Number.isFinite(el.duration) ? el.duration : null)
  return end == null ? Infinity : Math.max(0, end - el.currentTime) / (el.playbackRate || 1)
}

/** Does any player sounding end by itself within `sec`? */
function aSeatFreesBy(sec: number): boolean {
  return sec > 0 && overlayPool.some((e) => !e.memory && secLeftOf(e) <= sec)
}

function disposeAllOverlays(): void {
  heardToEnd.clear() // AQU-2501: a jump, a stop, a file switch — heard afresh from here
  while (overlayPool.length > 0) removeOverlayEntry(overlayPool[overlayPool.length - 1])
  disposeDubStash()
  progDropReady() // AQU-2501: the next line's take's player made ready
  progSeatOwed = false // …and the seat kept for it, until it is asked for again
}

function disposeCurrent(): void {
  dubLetGoHold() // AQU-2501 (stage 2)
  // Everything resets with the master element — including any armed dub.
  // (Overlay removal alone deliberately does NOT clear pendingDub: a
  // previous dub ending is unrelated to the next section's armed one.)
  pendingDubs = []
  pendingEarlyDubs = []
  disposeAllOverlays()
  progDropSpare() // AQU-2501 (review 2, Nov 9): the original's other player
  if (currentAudio) {
    // Detach handlers BEFORE clearing src: setting src="" re-runs the media
    // load algorithm, which fires a final `error` event on the element. With
    // handlers still attached (and seq unchanged — dispose isn't always
    // followed by a new playAt), that zombie onerror would stomp whatever
    // state the caller just set (e.g. MISSING_AUDIO_MESSAGE) with the generic
    // "Audio failed to load".
    currentAudio.onerror = null
    currentAudio.onended = null
    currentAudio.ontimeupdate = null
    currentAudio.onloadedmetadata = null
    currentAudio.ondurationchange = null
    currentAudio.onpause = null
    currentAudio.onplay = null
    currentAudio.pause()
    currentAudio.src = ""
    currentAudio = null
  }
  if (currentUrl) {
    URL.revokeObjectURL(currentUrl)
    currentUrl = null
  }
  currentIndex = -1
  currentTrim = null
  clearTakeEdge()
  currentAttachmentUrl = null
  pendingStartSeconds = null
  openingSeek = null
  queueTickAt = null
  clearActiveAudioIf(coordinatorController)
  setProgress({ currentTime: 0, duration: 0 })
}

/** Seek within the currently-playing clip (seconds). Internal primitive —
 *  external callers use seekQueueToTime (file-timeline coords). */
function seekQueue(seconds: number): void {
  if (!currentAudio) return
  const d = currentAudio.duration
  currentAudio.currentTime = Number.isFinite(d) ? Math.max(0, Math.min(seconds, d)) : Math.max(0, seconds)
  setProgress({ currentTime: currentAudio.currentTime })
  aimTakeEdge()
}

function clearTakeEdge(): void {
  if (takeEdgeTimer != null) {
    clearTimeout(takeEdgeTimer)
    takeEdgeTimer = null
  }
}

/**
 * Aim the take-edge timer at the next place a line's own take stops sounding:
 * the start of a split's gap, or the end of its trim. The tick it fires steps
 * over the gap or ends the line, the same as a timeupdate there would — only
 * on time. A selected-lines run's part of the source recording gets the same
 * timer (AQU-2579): its jump to the next chosen line lands at the part's end,
 * so none of the line in between is heard.
 */
function aimTakeEdge(): void {
  clearTakeEdge()
  const audio = currentAudio
  const w = currentTrim
  if (!audio || audio.paused || !w || !(w.take || activeContext?.snapshot)) return
  const now = audio.currentTime
  let edge = w.end
  for (const g of w.gaps ?? []) if (g.start > now && g.start < edge) edge = g.start
  if (!Number.isFinite(edge) || edge <= now) return
  const rate = audio.playbackRate || 1
  takeEdgeTimer = setTimeout(() => {
    takeEdgeTimer = null
    // Aimed for a line that is no longer current (a jump on the same
    // recording moves the element without re-aiming): aim again, don't end it.
    if (currentTrim !== w) return aimTakeEdge()
    queueTickAt?.(Math.max(currentAudio?.currentTime ?? edge, edge))
  }, ((edge - now) / rate) * 1000)
}

/** Set playback speed for the queue (applies live + to subsequent tracks). */
export function setQueueRate(rate: number): void {
  // AQU-2501: the programme's clock runs on at the new speed from where it is.
  if (progClock) {
    const sec = progClockSec()
    if (sec != null) progReanchorClock(sec, rate || 1)
  }
  if (currentAudio) currentAudio.playbackRate = rate
  if (progSpare) progSpare.el.playbackRate = rate // AQU-2501 (review 2, Nov 9)
  for (const e of overlayPool) if (e.element) e.element.playbackRate = rate
  setProgress({ rate })
  // AQU-2471: a clip from memory cannot change speed and keep its pitch, as a
  // player does — each one sounding is handed to a player, at its place.
  if ((rate || 1) !== 1) {
    memoryAhead = []
    for (const e of [...overlayPool]) if (e.memory) handMemoryToPlayer(e)
  } else progOwnTakeBackToMemory()
  progPrepareCuedTake() // (browser re-check, E2): paused, the take Play opens
  aimTakeEdge()
  // Question 152 review: a part's end timer aimed at the old speed; the next
  // boundary beat aims it again.
  progClearSourceEdgeTimer()
  // AQU-2253 (Sam, Nov 9): over a linked film's tail the clock is a held one,
  // armed at the old speed; the film has just changed speed, so it follows.
  // AQU-2253 (review, Nov 9): so does every held clock: a line crossed in
  // silence or a take's pause kept the old speed to its end, while a film
  // above it changed at once and was pulled back to the playhead.
  progLeadRetime()
}

/**
 * AQU-2501 (browser-fix review, note 5): back at 1×, a speed change is a
 * change like any — what was handed over is withdrawn and handed over again.
 * The playing line's own take, on a player from the other speed, goes back to
 * memory at its place: the line is opened again where the clock is
 * (`progHoldMidLine`), its take from memory there, waited for like any moment
 * that is not ready. So every take is from memory at 1× at once, and nothing
 * depends on how a browser takes a speed change on a player it is starting
 * (WebKit: a take started at 1.5× and switched to 1× was never heard). A take
 * memory cannot hold stays on its player.
 */
function progOwnTakeBackToMemory(): void {
  if (timingMode !== "audioFirst") return
  const slot = progCurrentSlot()
  const cell = slot ? activeContext?.cells.find((c) => c.id === slot.cellId) : undefined
  const take = cell ? progTargetFor(cell) : null
  if (!slot?.targetWindow || !cell || !take || !progMainEntry(slot.cellId)?.element) return
  if (!memoryHolds(progOwnPlan(slot, take, slot.targetWindow.start), cell)) return
  progHoldMidLine(progLiveSec())
}

/** Set queue volume 0..1 (applies live + to subsequent tracks). An element
 *  going through the mixer (AQU-2327) stays at 1: the mixer's main volume is
 *  its volume, which also reaches iPhone and iPad. */
export function setQueueVolume(vol: number): void {
  const v = Math.max(0, Math.min(1, vol))
  setMixerVolume(v)
  // AQU-2471 (browser pass, Nov 9): a player straight to the output carries
  // its take's own level on its volume too (wireOverlayElement), and (review,
  // Nov 9) so does a master; at 0 it is muted, which iPhone and iPad honour.
  if (currentAudio) setPlayerVolume(currentAudio, v)
  if (progSpare) setPlayerVolume(progSpare.el, v) // AQU-2501 (review 2, Nov 9)
  for (const e of overlayPool) if (e.element) setPlayerVolume(e.element, v)
  setProgress({ volume: v })
}

/** The main player's level for a take: AQU-2266, each card of a LangQuest
 *  version at its own, where `resolveLineSrc` put it in the one clip. */
function lineLevels(attachments: CellData["attachments"], audioId: string): ClipLevels | null {
  const parts = selectedTakeParts(attachments, audioId)
  if (!parts) return takeLevelsOf(attachments, audioId, 0)
  if (parts.some((p) => !(p.lenSec > 0))) return null
  return joinedLevelsOf(parts.map((p) => ({ start: p.startSec, end: p.startSec + p.lenSec, att: attachments![p.audioId] })))
}

/**
 * AQU-2327: send a line's player through the app's one mixer, with its take's
 * volume and fades (cell.audio.gain). The source clip is mixed as recorded.
 * Unroutable elements (a cross-origin stream, no AudioContext) keep `volume`.
 *
 * AQU-2471 (review, Nov 9): the MASTER — a file's source recording, or a line's
 * take playing as the master — gets the pool players' fallback (wireOverlay-
 * Element). Wired into a mixer whose context was asleep and could not wake it
 * said "playing", stayed at 0 s and nothing was heard: no takes fired off its
 * clock, and the playhead stood still. It is only made once its caller has
 * waited for a context that is waking (`mixerWakeWait`); if the context is
 * still not running it plays straight to the output, with the main volume and
 * its take's level on its own volume, and goes into the mixer at its next
 * pause once the context runs (`mixIfAwake`, from its `onpause`).
 */
function mixLineElement(audio: HTMLAudioElement, cell: CellData | undefined, url: string | null, slot?: string): void {
  const found = cell && url
    ? Object.entries(cell.attachments ?? {}).find(([, a]) => a.url === url && !a.isDeleted && a.role !== "source")
    : undefined
  const att = found?.[1]
  // AQU-2494 (review, Nov 9): every piece of a cut take shares its URL, so
  // the take is levelled with all its pieces, each at its own volume and
  // fades on the recording's clock (take-level.ts) — not by whichever piece
  // is listed first.
  const level = found ? lineLevels(cell?.attachments, found[0]) : null
  if (mixElement(audio, slot ?? att?.slot ?? (att ? RECORDING_SLOT : "source"), level, { unlessAsleep: true })) {
    audio.volume = 1
    watchMixerSleep()
  }
  // AQU-2494 (review, Nov 9): a stream (a take not on this device), or a
  // context asleep: it carries its level on the player, as far as a player's
  // volume goes (it cannot raise a take above as recorded).
  else playUnmixed(audio, level, progress.volume)
}

/**
 * A pool take's level: its take's volume and fades, or — a cut take played as
 * ONE joined copy (AQU-2494, review Nov 9) — each piece at its own, where it
 * sits on the copy's clock. The same for a player and a clip from memory.
 */
function entryLevel(
  entry: Pick<OverlayEntry, "cellId" | "audioId">,
  pieces: readonly { audioId: string; start: number; end: number; gapBeforeSec?: number; overlapBeforeSec?: number }[] | undefined,
): ClipLevels | null {
  const atts = activeContext?.cells.find((c) => c.id === entry.cellId)?.attachments
  return pieces
    ? joinedLevelsOf(pieces.map((p) => ({ ...p, att: atts?.[p.audioId] })))
    : clipLevelOf(atts?.[entry.audioId])
}

/**
 * AQU-2471 (browser pass 2, Nov 9), check 7c: is this master wired into a
 * mixer whose context is not running (an iPad after a phone call, Safari
 * outside a tap)? Played, it plays into a context that plays nothing: silent,
 * stuck at its place in Chromium, and with it the playhead and every take
 * timed off it. A player once connected to a context can never be taken out
 * of it again, so such a master is MADE AGAIN, where it was — as a line's own
 * player is while the microphone is held (AQU-2494, useCellAudio) — and the
 * new one, like one made while the context sleeps, plays straight to the
 * output and goes into the mixer at its next pause once the context runs.
 */
function masterInSleepingMixer(el: HTMLAudioElement | null): boolean {
  if (!el || !isMixed(el)) return false
  const ctx = peekOutputContext()
  return Boolean(ctx && ctx.state !== "running")
}

/**
 * AQU-2471 (second browser pass, Nov 9): a master ALREADY PLAYING through the
 * mixer when the device's audio falls asleep under it — an iPad after a phone
 * call, the context "interrupted" or "suspended" — went silent and nothing
 * noticed (Chromium: it stood still, and every take fired off its clock with
 * it). Following the source, the context is asked to wake; still asleep after
 * its moment, the master is made again where it was, as Play makes one (7c):
 * straight to the output, and heard. Following the recordings the run holds
 * for the clock instead (`progCheckBoundary`). One listener on the context —
 * nothing per frame — added when a master first goes through the mixer.
 */
let sleepWatchOn: AudioContext | null = null

function watchMixerSleep(): void {
  const out = peekOutputContext()
  if (!out || sleepWatchOn === out || typeof out.addEventListener !== "function") return
  sleepWatchOn?.removeEventListener?.("statechange", onMixerStateChange)
  sleepWatchOn = out
  out.addEventListener("statechange", onMixerStateChange)
}

function onMixerStateChange(): void {
  const master = currentAudio
  // Following the source, playing on its own (no hold deciding), in the mixer.
  const due = (): boolean => timingMode !== "audioFirst" && !dubHold && state.kind === "playing" && !master?.paused
  if (!master || !due() || !masterInSleepingMixer(master)) return
  void (async () => {
    if (!(await masterStillAsleep(master)) || !due()) return
    void playAt(currentIndex, { atSeconds: master.currentTime, autoplay: true, explicit: true })
  })()
}

/** Give a context that is waking its moment before a master in it is made
 *  again (mixer.ts, `mixerWakeWait`). True: still asleep, make it again. */
async function masterStillAsleep(el: HTMLAudioElement): Promise<boolean> {
  const wait = mixerWakeWait(el.currentSrc || el.src)
  if (wait) await wait
  return currentAudio === el && masterInSleepingMixer(el)
}

// ── Per-cell audio resolution ───────────────────────────────────────────────

/** Whether a line has a take of its own to play (never a hidden line's). */
export function hasPlayableAudio(cell: CellData): boolean {
  return pickPlayableAudio(cell) !== undefined
}

/**
 * Pick the "best" audio attachment for a cell. Prefers a real recording
 * over a generated voice. Returns the attachment URL if one is playable.
 */
function pickPlayableAudio(cell: CellData): { audioId: string; url: string } | undefined {
  // Sam's decision (hidden lines): a hidden line's take is never played. Its
  // section of an imported recording still is — masterAudioForCell asks for
  // the source clip before it gets here.
  if (isHiddenCell(cell)) return undefined
  const ids = [cell.selectedAudioId, cell.selectedGeneratedVoiceAudioId]
  for (const id of ids) {
    if (!id) continue
    const att = cell.attachments?.[id]
    if (!att || att.isDeleted) continue
    return { audioId: id, url: att.url }
  }
  return undefined
}

/**
 * What the MASTER (clock) element plays for a cell. Round 5: for media
 * sections this is ALWAYS the shared source clip when one resolves — even
 * when a take is selected (the take belongs to the target overlay) — so the
 * source track plays continuously and every section keeps owning its
 * file-time span for seeks. Take-only sections and non-media cells fall back
 * to the selection-based pick.
 */
function masterAudioForCell(cell: CellData): { audioId: string; url: string } | undefined {
  if (cell.medium === "media") {
    const src = sourceClipAudioForCell(cell)
    if (src) return src
  }
  return pickPlayableAudio(cell)
}

/**
 * True when the master element for this cell is the shared source clip — i.e.
 * when `progress.currentTime` is FILE-timeline seconds. On the fallback branch
 * above it is a per-take clock that restarts at 0, which no consumer may treat
 * as a position on the file. Deliberately adjacent to `masterAudioForCell` so
 * the two can never drift apart. (AQU-646)
 */
export function queueClockIsFileTime(cell: CellData | undefined | null): boolean {
  return cell?.medium === "media" && sourceClipAudioForCell(cell) != null
}

interface ResolvedAudioSrc {
  src: string
  /** Object URL to revoke on dispose (blob playback only). */
  objectUrl: string | null
  /** AQU-1767: the bytes behind a cached blob, so a trimmed dub can be cut to end at its trim. */
  bytes?: Uint8Array
  /** True when src is an authenticated streaming URL — on media error the
   *  queue retries once via the full-bytes blob path. */
  streaming: boolean
  frontier: { audioId: string; ext: string } | null
  /** True when the quality pref swapped this resolve to the lossless WAV
   *  sibling — retries must then skip the cache write too (fetchFullBlobUrl's
   *  skipCacheWrite rationale). */
  swapped: boolean
}

/** Full-download fallback: fetch all bytes, write through to the OPFS cache,
 *  return a blob object URL. `skipCacheWrite` is set only for a quality-
 *  swapped WAV sibling — 14× bytes the user may never replay must not evict
 *  the compressed baseline the warmer stocked. */
async function fetchFullBlobUrl(
  frontier: { audioId: string; ext: string },
  projectId: string,
  fileId: string,
  session: FrontierSession,
  skipCacheWrite = false,
): Promise<string> {
  const bytes = await fetchCellAudio({
    projectId,
    fileId,
    audioId: frontier.audioId,
    ext: frontier.ext,
    getSyncToken: audioSyncTokenFetcherForSession(session),
  })
  if (!skipCacheWrite) void audioCachePut(frontier.audioId, frontier.ext, bytes)
  // MIME must match the real container — Safari/Firefox reject mistyped or
  // typeless blobs with a bare onerror ("Audio failed to load").
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: audioMimeForExt(frontier.ext) }))
}

/**
 * Resolve a cell attachment to a playable `<audio src>`. Progressive-playback
 * order: OPFS-cached bytes (offline-friendly, zero network) → authenticated
 * streaming URL (first sound before the download finishes; Range/206 handles
 * seeks) → full-download blob when no stream URL could be minted.
 *
 * Meeting 2026-08-05: when `cell` is supplied and the attachment is the
 * cell's GENERATED voice with a compressed primary, the device quality pref
 * may swap the fetch to the lossless WAV sibling (same base id, ext "wav" —
 * see lib/audio/lossless-sibling). The swap is decided HERE, before the
 * stream URL is minted, because stream URLs are minted blind — a missing
 * sibling would only surface as a mid-play element error. The returned
 * `frontier` carries the RESOLVED ext so error-retries refetch coherently.
 */
async function resolveAudioSrc(
  attachmentUrl: string,
  projectId: string,
  fileId: string,
  session: FrontierSession,
  cell?: CellData,
): Promise<ResolvedAudioSrc> {
  const parsed = parseFrontierAudioUrl(attachmentUrl)
  if (!parsed) {
    // Direct (blob: / http) URL — the media element streams it natively.
    return { src: attachmentUrl, objectUrl: null, streaming: false, frontier: null, swapped: false }
  }
  if (!session.jwt) throw new Error("Sign in to play audio")
  // (AQU-2501, stage 2: a player is made only for a take memory cannot hold,
  // which is never downloaded for memory — so nothing is shared, or raced.)
  const { frontier, swapped } = await playbackFrontier(parsed, projectId, fileId, session, cell)
  const cached = await audioCacheGet(frontier.audioId, frontier.ext)
  if (cached) {
    const url = URL.createObjectURL(
      new Blob([cached as BlobPart], { type: audioMimeForExt(frontier.ext) }),
    )
    return { src: url, objectUrl: url, streaming: false, frontier, swapped, bytes: cached }
  }
  const streamUrl = await getCellAudioStreamUrl({
    projectId,
    fileId,
    audioId: frontier.audioId,
    ext: frontier.ext,
    getSyncToken: audioSyncTokenFetcherForSession(session),
  })
  if (streamUrl) return { src: streamUrl, objectUrl: null, streaming: true, frontier, swapped }
  const url = await fetchFullBlobUrl(frontier, projectId, fileId, session, swapped)
  return { src: url, objectUrl: url, streaming: false, frontier, swapped }
}

/** Which clip playback fetches for an attachment: its own, or — the device
 *  quality setting — a generated voice's lossless WAV twin. Shared by the
 *  player's resolve and, AQU-2471, the bytes a clip played from memory decodes. */
async function playbackFrontier(
  parsed: { audioId: string; ext: string },
  projectId: string,
  fileId: string,
  session: FrontierSession,
  cell?: CellData,
): Promise<{ frontier: { audioId: string; ext: string }; swapped: boolean }> {
  // Free classification: the attachment key IS `<id>.<ext>`, so equality with
  // the cell's generated-voice selection marks eligibility — mic takes and
  // source clips never match; server-side WAV voices short-circuit on ext.
  const eligible = Boolean(
    cell && `${parsed.audioId}.${parsed.ext}` === cell.selectedGeneratedVoiceAudioId,
  )
  const ext = await preferredPlaybackExt({
    projectId,
    fileId,
    audioId: parsed.audioId,
    attachmentExt: parsed.ext,
    eligible,
    getSyncToken: audioSyncTokenFetcherForSession(session),
  })
  return { frontier: { audioId: parsed.audioId, ext }, swapped: ext !== parsed.ext }
}

/**
 * AQU-1767: a split webm take's other pieces made seekable ahead of their turn
 * (seekableClip caches them), so none waits for a decode when it is due. The
 * bytes are fetched for it when this piece was streamed.
 */
function warmSplitPieces(
  cell: CellData,
  firedId: string,
  audioId: string,
  ext: string,
  bytes: Uint8Array | undefined,
  ctx: PlayContext,
): void {
  const others = selectedPieceIds(cell.attachments, firedId).filter((id) => id !== firedId)
  if (others.length === 0) return
  const ends = others.map((id) => {
    const ms = cell.attachments?.[id]?.trimEndMs
    return ms != null && Number.isFinite(ms) ? ms / 1000 : null
  })
  const warm = (b: Uint8Array) => { for (const end of ends) void seekableClip(audioId, ext, b, end) }
  if (bytes) { warm(bytes); return }
  void fetchCellAudio({
    projectId: ctx.projectId, fileId: cell.fileId, audioId, ext,
    getSyncToken: audioSyncTokenFetcherForSession(ctx.session),
  }).then(warm, () => { /* they will be made when due */ })
}

/**
 * AQU-1767: the take Free timing plays for a line — its FIRST piece in the
 * recording, which names the take for a split one (buildProgramme reads the
 * same), so the pool entry, the player made ready for it and the reconcile all agree.
 */
function progTargetFor(cell: CellData): TargetAudioRef | null {
  return resolveTargetPieces(cell)[0] ?? null
}

/**
 * AQU-1767 (Sam, 2026-10-15): a split take for Free timing — its pieces'
 * audio joined into one clip, played as one take. Built from the on-device
 * bytes, or from a full download written through to the cache.
 */
async function resolveJoinedSrc(
  url: string,
  pieces: readonly { start: number; end: number; gapBeforeSec?: number; overlapBeforeSec?: number }[],
  projectId: string,
  fileId: string,
  session: FrontierSession,
): Promise<ResolvedAudioSrc> {
  const frontier = parseFrontierAudioUrl(url)
  if (!frontier) throw new Error("Couldn't play this take's pieces")
  if (!session.jwt) throw new Error("Sign in to play audio")
  let bytes = await audioCacheGet(frontier.audioId, frontier.ext)
  if (!bytes) {
    bytes = await fetchCellAudio({
      projectId,
      fileId,
      audioId: frontier.audioId,
      ext: frontier.ext,
      getSyncToken: audioSyncTokenFetcherForSession(session),
    })
    void audioCachePut(frontier.audioId, frontier.ext, bytes)
  }
  const joined = await joinedClip(bytes, frontier.ext, pieces)
  if (!joined) throw new Error("Couldn't play this take's pieces")
  const objectUrl = URL.createObjectURL(joined)
  return { src: objectUrl, objectUrl, streaming: false, frontier, swapped: false }
}

/**
 * AQU-2266: a line's take for the plain line-by-line path. One whose pieces are
 * separate recordings (a LangQuest version's cards) is made into one clip, as
 * one player plays the line; its first card alone was heard. A card that
 * cannot be had is passed over. Any other take is its own recording.
 */
async function resolveLineSrc(
  take: { audioId: string; url: string },
  cell: CellData,
  ctx: PlayContext,
): Promise<ResolvedAudioSrc> {
  const own = () => resolveAudioSrc(take.url, ctx.projectId, cell.fileId, ctx.session, cell)
  const parts = selectedTakeParts(cell.attachments, take.audioId)
  const clips = parts?.map((p) => parseFrontierAudioUrl(p.url)) ?? []
  if (!parts || clips.some((c) => !c) || !ctx.session.jwt) return own()
  const { decodeToMono48k, concatPcm, TARGET_RATE } = await import("@/lib/audio/decode-mono")
  const got = await Promise.allSettled(parts.map(async (part, i) => {
    const { audioId, ext } = clips[i]!
    const pcm = await decodeToMono48k(await getTakeBytes({
      projectId: ctx.projectId, fileId: cell.fileId, audioId, ext,
      getSyncToken: audioSyncTokenFetcherForSession(ctx.session),
    }))
    // To its stated length: a cleaned card's file runs on a little in silence.
    const endSec = part.lenSec > 0 ? part.startSec + part.lenSec : part.endSec
    return pcm.subarray(Math.round(part.startSec * TARGET_RATE), endSec == null ? undefined : Math.round(endSec * TARGET_RATE))
  }))
  const heard = got.flatMap((g) => (g.status === "fulfilled" ? [g.value] : []))
  if (heard.length === 0) return own()
  const objectUrl = URL.createObjectURL(encodeWavPcm16(concatPcm(heard), TARGET_RATE))
  return { src: objectUrl, objectUrl, streaming: false, frontier: null, swapped: false }
}

// ── Programme transport (SUB-53, audio-first only) ──────────────────────────

/** True while the audio-first transport is the one running the show. */
function progRunning(): boolean {
  return timingMode === "audioFirst" && (state.kind === "playing" || state.kind === "loading")
}

/**
 * Is `progress.currentTime` a PROGRAMME second? (AQU-1747)
 *
 * `progIndex >= 0` is already this module's own test for "the programme
 * transport owns playback" (see pauseQueue / resumeQueue / the skips):
 * `progEngageForContext` clears it when a context falls through to the dubbing
 * path, so a take playing on its own per-take clock reads false here and no
 * consumer can mistake that 0 for the left edge of the file.
 *
 * The snapshot exclusion is the other half, and it is not theoretical: a
 * deliberate subset of the file's lines (Play selected, AQU-2123: a range, or
 * one line) builds a programme of its own that starts at 0, so publishing its
 * clock as a programme position would yank a file-wide playhead to the left
 * edge — exactly the bug the per-take guard was added for, arriving by
 * another route.
 */
function progOwnsProgressClock(): boolean {
  return (
    timingMode === "audioFirst" &&
    programme != null &&
    progIndex >= 0 &&
    activeContext?.snapshot !== true
  )
}

function progCurrentSlot(): ProgrammeSlot | null {
  return programme?.slots[progIndex] ?? null
}

/** Pause an element without reporting the whole programme as paused — this is
 *  the silence the shorter side plays out for the rest of its verse. */
function progQuiet(el: HTMLAudioElement | null): void {
  if (!el || el.paused) return
  // (Review 2, Nov 9): its onpause must not report the whole programme as
  // paused — counted per player (`pauseOwn`).
  pauseOwn(el)
}

/** AQU-2252: a line's OWN take in the pool — never one of its layers. */
function progMainEntry(cellId: string): OverlayEntry | null {
  // AQU-2501: …nor one ringing out under the line after it (`ringOut`).
  return overlayPool.find((e) => e.cellId === cellId && !e.layer && !e.ringOut) ?? null
}

function progTargetEntry(): OverlayEntry | null {
  const slot = progCurrentSlot()
  if (!slot) return null
  return progMainEntry(slot.cellId)
}

/**
 * Which side is actually going to end this verse. Normally the declared one —
 * but a dub that failed to load hands the job back to the original rather than
 * stalling the transport; with neither side playable the verse is skipped.
 */
function progEffectiveClock(slot: ProgrammeSlot): "source" | "target" | null {
  // AQU-2204: during a take's pause the take still to come clocks its verse,
  // so a source that ends inside the pause goes quiet instead of advancing.
  // AQU-2252: so does a line held under a take on another track — the hold
  // clocks it, and ends it.
  if (progLead && progLead.cellId === slot.cellId && progLead.then !== "next") return "target"
  if (slot.clock === "target" && !progTargetEntry()) return slot.sourceWindow ? "source" : null
  return slot.clock
}

function progStateCell(): { cellIndex: number; cellId: string } {
  const slot = progCurrentSlot()
  const cells = activeContext?.cells ?? []
  const idx = slot ? cells.findIndex((c) => c.id === slot.cellId) : -1
  return { cellIndex: idx, cellId: slot?.cellId ?? "" }
}

/** The added tracks the programme is laid out with (AQU-2252), and (Sam,
 *  Nov 27) the milestone window's start on the film's clock, if any. */
function progTracks(): ProgrammeTrackOptions {
  return {
    layerSlots: targetSlots.filter((slot) => !isDefaultTrackSlot(slot)),
    layerTrackSlots,
    ...(programmeOriginSec > 0 ? { originSec: programmeOriginSec } : {}),
  }
}

/** Sam, Nov 27: a run off the programme has no milestone window on the bar. */
function progForgetWindowStart(): void {
  if (progress.startSec !== undefined) setProgress({ startSec: undefined })
}

/** Rebuild the layout from the live cells. Cheap and pure — nothing is stored,
 *  so a trim or a new take just re-flows on the next call. */
function progRebuild(): void {
  const ctx = activeContext
  if (!ctx || timingMode !== "audioFirst") {
    programme = null
    progUnderLayers = new Set()
    progLayers = NO_LAYERS
    progFilmResolve()
    progForgetWindowStart()
    return
  }
  // Must match the timeline's own ordering exactly, or the transport and the
  // drawing would disagree about where a verse is: ONE shared answer
  // (programmeLines). AQU-1704: a video-less subtitle import's cues are the
  // verses. AQU-2204: a file with no times at all lays its lines out in order,
  // an unrecorded one at a stand-in length that playback steps over.
  // AQU-2204: following the recordings, every unrecorded line takes its
  // stand-in (layOutProgramme passes the estimator for every file).
  // AQU-2252: the tracks on screen beyond the main one are laid in with it;
  // those made layers set no line's length (Sam, Oct 29).
  // A take whose length was never measured (a generated voice nobody has
  // played yet) has no window the programme can play. On a file with times
  // that is today's rule — the verse is silent — but a file with NO times only
  // reaches the programme through AQU-2204's stand-ins, so there it keeps the
  // plain line-by-line path it always had rather than going quiet
  // (`playedProgramme` is null).
  // AQU-2503: a hidden line is not laid out at all (`programmeLines`), so
  // nothing of it plays and the lines after it close up.
  // AQU-2251: the same answer the timeline's ⋯ asks before it offers "Skip
  // lines with nothing to play", so the row and the playback cannot disagree.
  // Question 151: a run of chosen lines lays its unrecorded ones out at the
  // file's reading pace (`paceLines`), as the timeline draws them. (Sam,
  // Nov 27) progTracks carries the milestone window's origin.
  const played = playedProgramme(ctx.cells, progTracks(), ctx.paceLines)
  if (!played) {
    programme = null
    progUnderLayers = new Set()
    progLayers = NO_LAYERS
    progFilmResolve()
    progForgetWindowStart()
    return
  }
  programme = played.programme
  progUnderLayers = played.underLayers
  progLayers = buildLayerSchedule(programme, ctx.cells)
  // AQU-2253 (Sam, Nov 9): …or as long as a linked film that outlasts the lines.
  progFilmResolve()
  // Sam, Nov 27: the bar covers the milestone's window, from its start.
  setProgress({ duration: progEndSec(programme), startSec: programmeOriginSec > 0 ? programmeOriginSec : undefined })
}

/** A verse with something to hear: an original or a take the programme can
 *  play on the main track. (AQU-2252: a take on another track is a layer — a
 *  verse it sounds in is held under it, `progSlotHolds`.) */
function progSlotHasSound(slot: ProgrammeSlot): boolean {
  return Boolean(slot.sourceWindow || slot.targetWindow)
}

/**
 * AQU-2251 (Sam, Oct 28): is a verse played through even though it has
 * nothing to hear? Only when the person turned "Skip lines with nothing to
 * play" off — then a line nobody has recorded yet (a book's stand-in) takes
 * its time on the timeline in silence, the playhead runs across it, and the
 * next line follows. On, the default, it is stepped over as it always was.
 *
 * Hidden lines (AQU-2503, Sam, Nov 9; question 273, Dec 8): gone from the
 * timeline, as a removed line is, and never this function's question — a film
 * linked or not changes nothing. Lines with no times of their own (and every
 * file following the recordings) are laid out end to end, so the space is
 * removed and the lines after it close up. Following the source, lines keep
 * their own times: the workspace hands the queue and the dub driver no hidden
 * line, so its time is a gap played through in silence (the film or the
 * recording runs on) and the next line is the one playing. A hidden row played from
 * the Text table (a lead with "Show hidden cells" on) still never sounds its
 * takes (`planTargetOverlay`).
 */
function progPlaysThroughSilence(slot: ProgrammeSlot): boolean {
  // AQU-2432 (Sam, Nov 9): an unrecorded line whose ROOM was closed to nothing
  // (the next take dragged earlier against it) has no time to play through —
  // it is stepped over whichever way the setting is, so the take after it
  // follows the take before it at once and it is never "the line playing".
  // The merge with the film bundle: so with a linked film behind it too — the
  // film plays on across the seam, but the line has no time of its own.
  if (slot.slotLenSec <= HOLD_MIN_SEC) return false
  switch (whatSlotPlays(slot, progUnderLayers, progFilmCoverSec)) {
    // AQU-2253 (Sam, Nov 9): "the rule 'skip lines with nothing to play'
    // should only land when there is literally nothing to play: recorded or
    // source." A linked film playing behind the line is its source, so the
    // line is played whatever the setting says: the playhead crosses it in
    // real time with the film running (on the film's clock), and nothing is
    // jumped. Anywhere in the file, with lines recorded or none: past the
    // film's end there is no film, and the setting decides again.
    case "film":
      return true
    case "nothing":
      return playsSilentLines(runSkipsSilentLines(), timingMode)
    default:
      return false
  }
}

/**
 * Question 151 (Sam, Nov 29): "for play selected, disregard the user's 'skip
 * lines' preference and always play through silences." A run of chosen lines
 * (a snapshot context, or one over its file's list, `only`) plays every one
 * of them, a line with nothing to hear in silence for its time; every other
 * run (Play all, Play, the chapter picker) follows "Skip lines with nothing
 * to play".
 */
function runSkipsSilentLines(): boolean {
  const ctx = activeContext
  if (ctx?.snapshot || ctx?.only) return false
  return getSkipSilentLinesPref()
}

/**
 * Question 59: does the queue play a line with nothing to hear through in
 * silence? Only following the recordings, with "Skip lines with nothing to
 * play" off — and for Play selected always, as if it were off (question 151,
 * `runSkipsSilentLines`). Following the source it never does (the file's own
 * clock, or the built-in one, decides that). The one answer for the queue
 * here and for `linesPlaybackStopsAt` (the bar's Play button, Play selected,
 * the chapter picker) and Play all's run into the next chapter.
 */
export function playsSilentLines(skipSilent: boolean, mode: AudioTimingMode): boolean {
  return !skipSilent && mode === "audioFirst"
}

/**
 * AQU-2432 (review, Nov 9): an unrecorded line whose ROOM was closed to
 * nothing has no time to play, so it is never a stop for Next or Previous and
 * never the line playing — whatever sounds under it. A music clip running
 * across the seam made it a line "held under a layer" for a tick.
 */
function progHasNoRoom(slot: ProgrammeSlot): boolean {
  return slot.naturalLenSec != null && slot.slotLenSec <= HOLD_MIN_SEC
}

/** Sam, Nov 12: is this verse one of the run's? Every verse, except in a run
 *  of chosen lines over its file's list (`PlayContext.only`). */
function progSlotInRun(slot: ProgrammeSlot): boolean {
  return activeContext?.only?.has(slot.cellId) ?? true
}

/** Whether playback stops at this verse at all (`progNextPlayable`): one of
 *  the run's (`progSlotInRun`, "Play selected") with room to play
 *  (`progHasNoRoom`, AQU-2432) and anything to play, or — the setting off —
 *  any of the run's at all. AQU-2252: a line a layer sounds in is played,
 *  even with nothing of its own. */
function progIsStop(slot: ProgrammeSlot): boolean {
  if (!progSlotInRun(slot) || progHasNoRoom(slot)) return false
  return progSlotHasSound(slot) || progSlotHolds(slot, slot.startSec) || progPlaysThroughSilence(slot)
}

/** The next verse playback goes to, from `from` onward (`progIsStop`).
 *  -1 when done. Next/previous line, seeks past the end and the hand-on at a
 *  verse's end all ask this. */
function progNextPlayable(from: number): number {
  const slots = programme?.slots ?? []
  for (let i = Math.max(0, from); i < slots.length; i++) {
    if (progIsStop(slots[i])) return i
  }
  return -1
}

/**
 * Sam, Dec 7 ("Play through" off): a run going on by itself stops where the
 * next chapter or milestone begins. The workspace hands over each line's
 * division (`setQueueStopsAtDivisions`) while the switch is off; null while
 * it is on, or where a file has fewer than two.
 */
let stopsAtDivisionOf: ((cellId: string) => string | null) | null = null

/** Hand the queue the divisions a run stops at the end of (null: none). */
export function setQueueStopsAtDivisions(divisionOf: ((cellId: string) => string | null) | null): void {
  stopsAtDivisionOf = divisionOf
}

/**
 * Whether going on from the line playing to slot `to` crosses into another
 * division. The division playing is the last one named at or before it (a
 * line in none, a silence, is in the one before); the next one named that
 * differs is the crossing. The run stops in the player, at the scheduled end
 * of its last line: what lies past it is never started or handed to the
 * mixer (review of the Dec 8 pass: a pause after the fact let 115 ms of the
 * next chapter sound in Chrome).
 */
function progRunOnCrosses(to: number): boolean {
  const divisionOf = stopsAtDivisionOf
  const slots = programme?.slots
  if (!divisionOf || !slots || progIndex < 0) return false
  let here: string | null = null
  for (let i = Math.min(progIndex, slots.length - 1); i >= 0 && here == null; i--) here = divisionOf(slots[i].cellId)
  if (here == null) return false
  for (let k = progIndex + 1; k <= to && k < slots.length; k++) {
    const d = divisionOf(slots[k].cellId)
    if (d != null && d !== here) return true
  }
  return false
}

/** The next line the run goes on to by itself: `progNextPlayable`, short of a
 *  division it would cross into ("Play through" off). Next and Previous are
 *  jumps, and use `progNextPlayable`. */
function progRunOnNext(from: number): number {
  const next = progNextPlayable(from)
  return next >= 0 && progRunOnCrosses(next) ? -1 : next
}

/** The run reached the end of its division with "Play through" off: it waits,
 *  paused, at the start of the next one's first line, so Play goes on from
 *  there. Counted as a move (`jumpSerial`): the bar's own check for a
 *  crossing (the film's and the clock's) does not take Play there for one. */
function progStopAtDivisionEnd(next: number): void {
  jumpSerial++
  progLayersPurge()
  void progPlaySlot(next, null, false)
}

/** `progNextPlayable` would go on, but into another division. */
function progStopsHere(from: number): number {
  const next = progNextPlayable(from)
  return next >= 0 && progRunOnCrosses(next) ? next : -1
}

function progPrevPlayable(from: number): number {
  const slots = programme?.slots ?? []
  for (let i = Math.min(from, slots.length - 1); i >= 0; i--) {
    if (progIsStop(slots[i])) return i
  }
  return -1
}

/** The next verse with something to HEAR, whatever the setting — what is made
 *  ready first (the prepare-ahead rule), so the take after a silent verse is
 *  ready when it's due. */
function progNextWithSound(from: number): number {
  const slots = programme?.slots ?? []
  for (let i = Math.max(0, from); i < slots.length; i++) {
    if (progSlotInRun(slots[i]) && progSlotHasSound(slots[i])) return i
  }
  return -1
}

function progFinish(): void {
  progClock = null // AQU-2501
  progClearGate()
  progClearLead()
  progForgetFilmQuiet() // AQU-2253 (review 2): the next run gives the film a fresh chance
  progClearLayerTimer()
  progLayersHeardOut.clear()
  progStopEndStop()
  progDropSpare() // AQU-2501 (review 2, Nov 9): the original's other player, for a line that will not come
  // AQU-2501 (stage 2 review, finding 7): the run is over, and so is its
  // original's player: nothing is left that a media key (or the browser's own
  // default, once the keys are let go) could play on alone past the last line.
  disposeCurrentSourceOnly()
  disposeAllOverlays()
  progIndex = -1
  setState(IDLE)
}

/** The verse playing is over — on to the next.
 *
 * Pre-merge round: this is the ONE caller that passes `seamless` — an
 * automatic advance is the only situation where "play straight on without a
 * seek" can be correct, and only for a line opened on time (progPlaySlot).
 * Skips, seeks, resume re-entries and updateQueueCells all keep the
 * full cue path — a user's navigation always seeks.
 *
 * AQU-2501 (stage 3): every line ends on the programme's clock, so the next
 * one starts at its end, on the clock (`progClockHandOver`). `skip`: this
 * line has nothing left to play at all (its take left out with nothing else
 * under it, its sides dead) — it is not crossed in silence: the next line
 * starts now.
 */
function progAdvance(skip = false): void {
  const stopAt = progStopsHere(progIndex + 1)
  if (stopAt >= 0) {
    progStopAtDivisionEnd(stopAt)
    return
  }
  const next = progRunOnNext(progIndex + 1)
  if (next < 0) {
    // AQU-2252: a layer running on past the last line is played out first.
    const slot = progCurrentSlot()
    if (slot && progEnterTail(slot.startSec + slot.slotLenSec, true, false)) return
    const ctx = activeContext
    progFinish()
    notifyRanOut(ctx)
    return
  }
  const nextSlot = programme!.slots[next]
  if (skip) {
    if (progClock) progAnchorClock(nextSlot.startSec, SCHEDULE_AHEAD_SEC)
  } else progClockHandOver(nextSlot)
  // AQU-2501 (stage 3): THE FREEZE RULE. A line change noticed late — a long
  // task, a tab in the background — while the audio clock ran on: what was
  // handed to the mixer ahead played on its sample all the same, and the run
  // carries on where the clock is. A line whose whole time went by is not
  // played; the line the clock is in opens there (`progPlaySlot`), joined
  // where the clock is.
  const now = progClockSec()
  if (now != null && now >= nextSlot.startSec + nextSlot.slotLenSec - SAME_MOMENT_SEC) {
    progLandAtClock(now)
    return
  }
  void progPlaySlot(next, null, true, false, /* seamless */ true)
}

/** The freeze rule: carry the run on from programme second `sec`, where the
 *  clock is, keeping the clock (it is the truth: the takes handed to the mixer
 *  meanwhile played on it). */
function progLandAtClock(sec: number): void {
  const prog = programme
  if (!prog) return
  const slot = slotAtProgrammeSec(prog, sec)
  if (!slot) {
    if (progEnterTail(sec, true, false)) return
    const ctx = activeContext
    progFinish()
    notifyRanOut(ctx)
    return
  }
  const index = prog.slots.indexOf(slot)
  // ("Play through" off): a late line change past the division's end lands
  // nowhere in the next one: the run waits at its first line.
  const crossed = progStopsHere(progIndex + 1)
  if (crossed >= 0 && crossed <= index) {
    progStopAtDivisionEnd(crossed)
    return
  }
  if (progIsStop(slot)) {
    void progPlaySlot(index, sec, true, false)
    return
  }
  // A line with nothing to play there: on to the next one that has, from its start.
  const next = progNextPlayable(index + 1)
  if (next >= 0 && progRunOnCrosses(next)) {
    progStopAtDivisionEnd(next)
    return
  }
  if (next < 0) {
    if (progEnterTail(sec, true, false)) return
    const ctx = activeContext
    progFinish()
    notifyRanOut(ctx)
    return
  }
  progReanchorClock(prog.slots[next].startSec)
  void progPlaySlot(next, null, true, false)
}

// ── AQU-2252: layers — the other tracks' takes, following the recordings ────
// Sam, Oct 28 (option A): the main track's take sets each line's length; a take
// on any other track is a LAYER (lib/timeline/programme's `ProgrammeLayer`),
// with its own length and its own place, and it PLAYS: from its own start, for
// its own length, mixed with its line, honouring its track's mute.
//
// A layer rides the overlay pool exactly as a dub over a recording does under
// the dubbing transport — so mute, rate, volume, the made-ready stash and the
// trim-end tail cut all apply to it unchanged — but nothing about it is tied to
// one line's verse: it can start halfway through its line, and run on over the
// next one. So it is scheduled against the PROGRAMME clock, not opened with a
// slot: `progLayersSync` says, for a moment on that clock, which layers sound,
// and is asked at every slot open, every 60 ms boundary check, every pause,
// resume and re-flow, and by a timer aimed at the next layer's start. It never
// clocks a line, never holds a readiness gate, and never starts during one.
//
// What is laid where, and what sounds when, is ./play-queue-layers (pure, and
// searched rather than walked, since all of this runs on every beat); what
// stays here is everything that drives players, the clock and the transport.

/** Every playable layer of the programme, soonest first. Rebuilt with it. */
let progLayers: LayerSchedule = NO_LAYERS
/**
 * Takes LEFT OUT of the run until the next jump (or Stop), by `layerKey`:
 * a layer whose clip failed to load, and (AQU-2501, stage 2 fix review,
 * finding 2) any take — a line's own too — given up on after the patience, or
 * failed as it played; (stage 3 review round) following the source too, one
 * given up on there. One left out is not fetched, decoded, cued, fired or held
 * for again: asked for again under the music it starved every later take of a
 * download slot, and the person had already been told it was left out. A jump
 * forgets it (`abortFetches`).
 */
const progLeftOut = new Set<string>()

/** A line's own take, as `progLeftOut` keys it. */
function progOwnTakeKey(cellId: string, take: { audioId: string }): string {
  return overlayPieceKey(cellId, RECORDING_SLOT, take.audioId)
}

/** Leave line `cellId`'s own take out of the run (`progLeftOut`). */
function progLeaveOutOwnTake(cellId: string): void {
  const cell = activeContext?.cells.find((c) => c.id === cellId)
  const take = cell ? progTargetFor(cell) : null
  if (take) progLeftOut.add(progOwnTakeKey(cellId, take))
}
/**
 * AQU-2471 (review, Nov 9): layers a line's own take pushed out at the ceiling
 * WHILE THEY WERE SOUNDING (makeRoomForLineTake). Each is the one the person
 * was hearing, so when a seat frees it goes back in first, at its place,
 * ahead of the layers that have never sounded. Only if it was sounding: one
 * pushed out before it had made a sound earns nothing by it, and waits its
 * turn with the others, soonest due first.
 */
const progLayersHeardOut = new Set<string>()
let progLayerTimer: ReturnType<typeof setTimeout> | null = null
/**
 * A timer that wakes this close to its moment is at it — a clock read can
 * trail the timer that was aimed at it. One figure for both timings: a layer's
 * start or a line's end following the recordings, a take's start following
 * the source (the master's clock).
 */
const TIMER_SLACK_SEC = 0.012

const layerKey = (l: { cellId: string; slot: string; audioId: string }) => overlayPieceKey(l.cellId, l.slot, l.audioId)

/** May the layers sound? While the run plays — never while it holds, or a
 *  start waits for what it needs (AQU-2501, stage 2: a hold stops EVERYTHING,
 *  so it carries on together; the line-change wait that let them play on is
 *  gone). */
function progLayersMayPlay(): boolean {
  return timingMode === "audioFirst" && state.kind === "playing" && !progGate
}

/** Does any layer still sound in what is left of this line from `atSec`? */
function progSlotHolds(slot: ProgrammeSlot, atSec: number): boolean {
  return layersSoundIn(progLayers, Math.max(atSec, slot.startSec), slot.startSec + slot.slotLenSec)
}

// ── AQU-2501 (Sam, Nov 9): the programme's own clock ─────────────────────────
// Each line used to be clocked by its own take's player: the line ended when
// that player said so, and only then did the next line's take start. Every
// hand-over added the time to notice the end (up to a 60 ms beat) and the next
// player's own start (40–120 ms), and it ADDED UP: take 3 came in a quarter of
// a second after the timeline drew it, a voice on an added track (on time,
// from memory) led its line's own take, and the timeline (and an export made
// from it) was tighter than what Play played.
//
// Now the programme has ONE clock, the audio context's, anchored where
// playback starts (Play, a seek, a skip, a resume, a change of speed, a line
// that had to load) and carried on through every line change: each line's
// place on it is the timeline's layout. A line's own take in memory is handed
// to the mixer ahead, to start on the very sample its line gives it
// (`progScheduleNextTake`); one on a player is started at its line's moment,
// and the clock — not the player's report — ends its line, so a player's late
// start never moves a line after it (`ringOut`).
//
// AQU-2501 (stage 3): the clock follows nothing. A take in memory is on it;
// a take memory cannot hold (another speed, a clip that is not the app's, a
// format the browser will not decode, past the budget) is on a player, and
// starts when its player starts — its start delay after its moment, as on dev —
// and plays out to its own end (`ringOut`). Its player is loaded during the
// line before (stage 3 review: the prepare-ahead rule), so its line opens at
// once; one not ready by its moment holds like anything else. Nothing waits
// for a player to move, nothing is started early, and nothing adds up — one
// start delay, the same on every line. `progKeeper` is the one place that says
// who keeps time on a line. With no context at all (no Web Audio, or the
// microphone held before one was opened) the lines are clocked by their sides,
// as before.

interface ProgClock {
  /** The programme second at `at`. */
  sec: number
  /** When that was (or will be) on the audio context's clock, in seconds.
   *  (Stage 3: always that clock. One that is not running stands still with
   *  the sound it carries, and is a moment not ready: the hold waits for it.) */
  at: number
  rate: number
}
let progClock: ProgClock | null = null
/** When the clock last moved the playhead (a take from memory has no player to tick it). */
let progClockShownAtMs = -Infinity

/**
 * AQU-2501 (stage 3): how far behind its moment a PLAYER can be and still be
 * playing that moment — more than any browser's start delay, less than a
 * stall. A player started at its moment sounds that much late (it is never
 * started early nor followed), so this one figure tells a late start from a
 * stall wherever a player's place is read: the original running straight on
 * into a line that touches its own, and a player playing out its last moment
 * after the clock has ended its line.
 */
const PLAYER_LATE_SEC = 0.3
/**
 * Two moments this close on the audio clock are one — it moves in steps of
 * about 3 ms: a line or a clip this close to its end has reached it, a clock
 * anchored again this close to where it was has not moved, a take handed over
 * this close to its moment is on it. (Stage 3 review round: one figure where
 * there were three, 2, 3 and 4 ms, for the same thing.)
 */
const SAME_MOMENT_SEC = 0.003

/** The audio context's clock now. A context that stops (a phone call) stops
 *  the clock with the sound it carries. */
function progAudioNow(): number | null {
  return peekOutputContext()?.currentTime ?? null
}

/** The programme second now, on its own clock; null while it has none. */
function progClockSec(): number | null {
  const c = progClock
  if (!c) return null
  const now = progAudioNow()
  if (now == null) {
    progClock = null
    return null
  }
  return c.sec + (now - c.at) * c.rate
}

/** Anchor the clock: programme second `sec` is now, or `aheadSec` from now. */
function progAnchorClock(sec: number, aheadSec = 0): void {
  // The app's one context, opened here if nothing has opened it yet (Play is a
  // tap) — never while the microphone is held (mic-hold.ts).
  const ctx = peekOutputContext() ?? (micIsHeld() ? null : getOutputContext())
  if (!ctx || typeof ctx.currentTime !== "number") {
    progClock = null
    return
  }
  const now = ctx.currentTime
  const was = progClock
  progClock = { sec, at: now + aheadSec, rate: progress.rate || 1 }
  progClockShownAtMs = -Infinity
  // AQU-2501 (review, Nov 9), finding 8: the clips handed to the mixer ahead
  // were timed on the clock as it was — a take on an added track at the start
  // of the line that now comes in early (the take before ended short) above
  // all. They go, as on any re-anchor, and are handed over again on this one.
  if (was && Math.abs(progAudioAtOn(was, sec) - (now + aheadSec)) > SAME_MOMENT_SEC) {
    for (const e of [...overlayPool]) if (e.memory?.voice.pending()) removeOverlayEntry(e)
  }
}

/** When `clock` reaches programme second `sec`, on the audio clock. */
function progAudioAtOn(clock: ProgClock, sec: number): number {
  return clock.at + (sec - clock.sec) / clock.rate
}

/** The clock now reads `sec`: a side it follows, or a new speed. */
function progReanchorClock(sec: number, rate = progClock?.rate ?? 1, letGoAhead = true): void {
  const c = progClock
  const now = c ? progAudioNow() : null
  if (!c || now == null) {
    progClock = null
    return
  }
  const was = c.sec + (now - c.at) * c.rate
  progClock = { sec, at: now, rate }
  // The clips handed to the mixer ahead were timed on the clock as it was:
  // they go, and are handed over again from where it is now. (`letGoAhead`
  // false: a re-flow, which lets go only those that no longer fit their line.)
  if (letGoAhead && (Math.abs(sec - was) > SAME_MOMENT_SEC || rate !== c.rate)) {
    for (const e of [...overlayPool]) if (e.memory?.voice.pending()) removeOverlayEntry(e)
  }
}

/** When on the audio context's clock the programme reaches `sec`; null with no clock. */
function progAudioAt(sec: number): number | null {
  const c = progClock
  return c ? c.at + (sec - c.sec) / c.rate : null
}

/** Anchor the clock where playback starts, unless it runs on from the line
 *  before. AQU-2501 (review 2, Nov 9): `aheadSec` from now — a player
 *  started now sounds its start delay later, and the clock starts with it. */
function progEnsureClock(sec: number, aheadSec = SCHEDULE_AHEAD_SEC): void {
  if (!progClock) progAnchorClock(sec, aheadSec)
}

/**
 * AQU-2501 (stage 2): the moment of the audio clock the programme's clock was
 * anchored to start at, while that is still to come — so a take paused with
 * everything (a hold, a pause) carries on on the same sample as the clock;
 * null once it runs.
 */
function progClockStartsAt(): number | undefined {
  const c = progClock
  const out = peekOutputContext()
  return c && out && c.at > out.currentTime ? c.at : undefined
}

// ── AQU-2501 (stage 3): the original under a line, on two players ──────────
// Following the recordings, the original under each line plays its own window
// of the recording on a player (a long original is streamed: rule 2). Where
// the next line's window follows straight on, the one player runs on. Where
// it does not (a gap in the recording, or a take longer or shorter than its
// window), one player would have to jump while still finishing the line
// before, so the original has TWO players taking turns, for the whole run:
// while one plays, the other is sought to the next line's window
// (`progPrepareSpare`); at the line change they swap (`progTakeSpare`). The
// one coming in is started at its line's moment and sounds its start delay
// later — the accepted tenth of a second after its take, at lines where the
// original jumps. Nothing is started early, measured, waited for or followed,
// so nothing adds up. The one before plays out its own window — it, too,
// started that late — and stops at the window's end (`progPlayOut`), then is
// sought to the next line's window in its turn. (Round 3, finding 7: it used
// to be a new player at every such line, each left wired into the mixer.)

interface ProgSpare {
  el: HTMLAudioElement
  /** The line it is sought to the window of; null while it plays out the
   *  line before, or waits to be sought. */
  cellId: string | null
  /** That window's start, on the recording's clock. */
  clipSec: number
  /** Playing out the line before, to its window's end. */
  outTimer: ReturnType<typeof setTimeout> | null
}
let progSpare: ProgSpare | null = null

/** Let go of the original's other player (the run's end, a new file). */
function progDropSpare(): void {
  const spare = progSpare
  if (!spare) return
  progSpare = null
  if (spare.outTimer != null) clearTimeout(spare.outTimer)
  progLetGoSourceEl(spare.el)
}

/**
 * (Stage 3 review, finding 2; rule [o]): the original's players are first
 * played INSIDE a tap: a browser that lets a player start only from a tap
 * (Safari) refuses one first started from a timer or an event. So each is
 * played and paused once, muted, at every tap (Play, a click, Next, Previous)
 * — (stage 3 fix review, finding 3) the one playing as well as the other, or
 * Play re-entering a line plays it from its `seeked`, outside the tap — and
 * the other player when it is made with the first (`progOpenSource`, Play's
 * own moment). Played and paused at once it makes no sound, and its own
 * `play` and `pause` are not the person's (`progPriming`).
 */
function progPrimeOriginal(): void {
  for (const el of [currentAudio, progSpare?.outTimer == null ? progSpare?.el : null]) {
    if (!el || !el.paused || !el.src) continue
    const muted = el.muted
    el.muted = true
    progPriming.add(el)
    void el.play().catch(() => { /* paused at once: the play is interrupted */ })
    // Not started at all (refused, no source): no events will come back.
    if (el.paused) progPriming.delete(el)
    else el.pause()
    el.muted = muted
  }
}

/** The original's players being primed, until their `pause` comes back. */
const progPriming = new WeakSet<HTMLMediaElement>()

/** A Pause: the other player stops playing out the line before; it is sought
 *  to the next line's window when the run plays again. */
function progQuietSpare(): void {
  const spare = progSpare
  if (spare?.outTimer == null) return
  clearTimeout(spare.outTimer)
  spare.outTimer = null
  progQuiet(spare.el)
}

/** Does `next`'s piece follow straight on from `from`'s, on one player? */
function progPiecesRunOn(from: ProgrammeSlot, next: ProgrammeSlot): boolean {
  return Boolean(
    from.sourceWindow && next.sourceWindow &&
    from.sourceLenSec >= from.slotLenSec - 0.001 &&
    Math.abs(next.sourceWindow.start - from.sourceWindow.end) <= 0.001 &&
    Math.abs(next.startSec - (from.startSec + from.slotLenSec)) <= 0.001,
  )
}

/** Seek the original's other player to the next line's window, when that line
 *  needs it — made the first time, then the same one each time after; never
 *  while it is still playing out the line before (it is sought when it is done). */
function progPrepareSpare(): void {
  const prog = programme
  const ctx = activeContext
  const slot = progCurrentSlot()
  const j = prog ? progRunOnNext(progIndex + 1) : -1
  const next = j >= 0 ? prog!.slots[j] : null
  const cell = next ? ctx?.cells.find((c) => c.id === next.cellId) : undefined
  const url = cell ? sourceClipAudioForCell(cell)?.url ?? null : null
  const src = currentAudio?.src
  const wanted = Boolean(
    timingMode === "audioFirst" && slot && next && cell && next.sourceWindow && next.sourceLenSec > 0 &&
    src && url && url === currentAttachmentUrl && !progPiecesRunOn(slot, next),
  )
  if (progSpare && progSpare.el.src !== src) progDropSpare() // another file's
  if (!wanted || progSpare?.outTimer != null) return
  const clipSec = next!.sourceWindow!.start
  if (progSpare && progSpare.cellId === next!.cellId && Math.abs(progSpare.clipSec - clipSec) <= 0.001) return
  // (Only if the one made with the first is gone — it died — is one made here.)
  if (!progSpare) progMakeSpare(src!, cell!, ctx!)
  const el = progSpare!.el
  progSpare = { el, cellId: next!.cellId, clipSec, outTimer: null }
  el.preload = "auto"
  if (el.readyState >= 1 && Number.isFinite(el.duration)) el.currentTime = Math.min(clipSec, el.duration)
}

/** Make the original's other player: the same file, the same bytes (its blob,
 *  or its stream), sought to nothing until a line needs it. */
function progMakeSpare(src: string, cell: CellData, ctx: PlayContext): void {
  progDropSpare()
  const el = new Audio(src)
  el.preload = "metadata"
  el.playbackRate = progress.rate
  el.volume = progress.volume
  progSpare = { el, cellId: null, clipSec: 0, outTimer: null }
  setPlayerMuted(el, sourceElementMuted(el))
  mixLineElement(el, cell, currentAttachmentUrl)
  progWireSource(el, cell, ctx, { src, objectUrl: null, streaming: false, frontier: null, swapped: false })
}

/** The line change: the original's other player, sought to this line's
 *  window, becomes the one playing; the one before plays out its own window. */
function progTakeSpare(slot: ProgrammeSlot): boolean {
  const spare = progSpare
  if (!spare || spare.cellId !== slot.cellId || !slot.sourceWindow || Math.abs(spare.clipSec - slot.sourceWindow.start) > 0.001) return false
  const old = currentAudio
  const left = progCurrentSlot()
  currentAudio = spare.el
  progSourceAudio = spare.el
  pendingStartSeconds = null
  progSpare = old ? { el: old, cellId: null, clipSec: 0, outTimer: null } : null
  if (old) progPlayOut(left?.sourceWindow?.end)
  return true
}

/**
 * AQU-2501 (review of 705fc7ab6, Nov 13): the line playing has gone, and the
 * original's other player is not sought to the next line's window — the lines
 * touch in the recording (it never is: one player runs on), or it is still
 * playing out the line before. The player that played the line gone is
 * stopped and sought there instead, and is taken as the other one would be:
 * started where the line is heard, never waited for (`gate.spare`). Not a
 * player of another file, nor one that has failed: that line's original is
 * opened as at any jump.
 */
function progSeekSourceHere(slot: ProgrammeSlot, cell: CellData): boolean {
  const el = currentAudio
  const url = sourceClipAudioForCell(cell)?.url
  if (timingMode !== "audioFirst" || !el || el.error != null || !slot.sourceWindow || !url || url !== currentAttachmentUrl) return false
  if (el.readyState < 1 || !Number.isFinite(el.duration) || masterInSleepingMixer(el)) return false
  progQuiet(el)
  el.currentTime = Math.min(slot.sourceWindow.start, el.duration)
  pendingStartSeconds = null
  return true
}

/** The original's player for the line before plays out its own window to its
 *  end — it started its start delay late — then stops, and is sought to the
 *  next line's window. Further behind than PLAYER_LATE_SEC it stalled: it
 *  stops now. */
function progPlayOut(end: number | undefined): void {
  const spare = progSpare
  if (!spare) return
  const el = spare.el
  const leftSec = end != null && !el.paused ? (end - el.currentTime) / (el.playbackRate || 1) : 0
  if (leftSec <= SAME_MOMENT_SEC || leftSec > PLAYER_LATE_SEC) {
    progQuiet(el)
    return
  }
  spare.outTimer = setTimeout(() => {
    if (progSpare !== spare) return
    spare.outTimer = null
    progQuiet(el)
    progPrepareSpare()
  }, leftSec * 1000)
}

/**
 * A REFUSED START (stage 3 review, finding 2): the browser would not start a
 * player of the run — a take, the original, a take on another track — for
 * want of a tap (Safari's rule for a player first started from a timer). It is
 * never swallowed: the run pauses where it is, and the person is told that
 * Play carries on — the rule the audio clock that will not wake already has
 * (`progGateTimeout`). Play is a tap, which lets the player start. (It used to
 * be a line crossed in silence for a take, and nothing at all for the original.)
 */
function progStartRefused(e: unknown): void {
  // A pause, a new src or a failed load while it started: not a refusal.
  if (!(e instanceof DOMException) || e.name !== "NotAllowedError") return
  if (timingMode !== "audioFirst" || (state.kind !== "playing" && state.kind !== "loading")) return
  pauseQueue()
  sayTapToHear()
}

/** Start a line's own take on a player: it sounds when its player starts. */
function progPlayTake(_entry: OverlayEntry, el: HTMLAudioElement): void {
  void playOwn(el).catch(progStartRefused)
}

/**
 * The line playing has ended on the programme's clock (stage 3: every line
 * does) and the transport goes on to `next`, which starts at that very end —
 * worked out on the clock, not read off a timer that woke late. Where the two
 * lines touch the clock simply runs on; across lines stepped over, `next`
 * starts at that moment.
 */
function progClockHandOver(next: ProgrammeSlot): void {
  const slot = progCurrentSlot()
  const c = progClock
  if (!slot || !c) return
  const endSec = slot.startSec + slot.slotLenSec
  if (Math.abs(next.startSec - endSec) < 1e-6) return
  progClock = { ...c, sec: next.startSec, at: c.at + (endSec - c.sec) / c.rate }
}

/**
 * The lines re-flowed (a trim, a drag, a take changed, a line added or gone)
 * while the clock ran, `intoSec` into the line playing. The clock reads that
 * moment of that line where the line now is — or, while its own take sounds,
 * wherever that take now is in it (it is what is heard). A take from memory
 * whose end moved is given its new end; a take handed over ahead for a later
 * line whose moment moved is let go and handed over again at its new moment.
 */
function progReflowClock(slot: ProgrammeSlot, intoSec: number, wasLenSec = Infinity): boolean {
  const entry = progMainEntry(slot.cellId)
  const win = slot.targetWindow
  const memory = entry?.memory
  const out = peekOutputContext()
  if (entry && memory && win && out && entry.audioId === memory.plan.audioId && memory.plan.stopAtClipSec !== win.end && !memory.voice.paused) {
    const cell = activeContext?.cells.find((c) => c.id === entry.cellId)
    const plan = { ...memory.plan, stopAtClipSec: win.end }
    const when = Math.max(memory.when ?? 0, out.currentTime + SCHEDULE_AHEAD_SEC)
    const atClip = memory.voice.pending() ? memory.voice.positionSec() : memory.voice.positionSec() + (when - out.currentTime)
    const sound = cell ? memorySoundFor({ ...plan, startAtClipSec: atClip }, cell) : null
    entry.stopAtClipSec = win.end
    if (sound && atClip < win.end - SAME_MOMENT_SEC) progOwnMemoryVoice(entry, plan, sound, atClip, when, slot.startSec + (slot.targetLeadSec ?? 0))
  }
  // AQU-2501 (review, Nov 9), finding 4: the clock KEEPS its place in its
  // line across a re-flow — a text edit, a trim on another line, a
  // collaborator's change, the playback bar sending the lines again. It goes
  // to the line's own take only where the line moved under the take (its
  // start, its pause or its take's head changed): following a late player's
  // reading at every re-flow put that player's lateness back into every line
  // after it, and one told to play a moment ago gave the clock back its start.
  // (Stage 3): only a take in memory — on the clock itself — can say where the
  // line is; a player's reading is never followed.
  const kept = slot.startSec + intoSec
  const take = entry?.memory ? progEntryLineSec(slot, entry) : null
  let sec = take != null && Math.abs(take - kept) > SAME_MOMENT_SEC ? take : kept
  // AQU-2501 (review, Nov 9), finding 1: never past the line's new end — a
  // trim that ends the take before the playhead, or a shorter take picked,
  // ends the line NOW. The clock is put just short of that end, so the next
  // line's take is handed to the mixer for its very first sample and plays
  // from its own start; read off the take, the clock went past the end and
  // the next take was joined that far in, its first words never heard.
  // (Stage 3 review round): only an end the edit put at or before where the
  // clock is — the lines sent again unchanged a few ms before a line's end
  // used to put the clock back those ms, and every line after came in later.
  // (Fourth browser run, 14-d): …and only where the edit ended it. A clock
  // already past the line's end before the edit (the queue turns to a line
  // 41-50 ms after its take started, the take handed over ahead) keeps its
  // place, so the next line, its take sounding on its sample, is turned to as
  // it is: put back, it no longer fitted, and its take was joined again 5 ms
  // later — a hole in it.
  const endSec = slot.startSec + slot.slotLenSec
  const endsNow = intoSec < wasLenSec - SAME_MOMENT_SEC && sec >= endSec - SAME_MOMENT_SEC
  if (endsNow) sec = Math.max(slot.startSec, endSec - 2 * SCHEDULE_AHEAD_SEC * (progClock?.rate ?? 1))
  // (14-d; review of the merge 8c34bd788): the clock keeps its place in the
  // line, and everything laid after it moved with it, so a clip handed to the
  // mixer ahead keeps its moment — the line playing's own take, a later line's
  // a moment before its first sample. Only one that no longer fits its line
  // is let go, and handed over again (it used to be every one: the line's own
  // take was then never handed over again, and a later line's was handed over
  // from "now", late).
  const wasSec = progClockSec()
  progReanchorClock(sec, undefined, false)
  // (Review of 061b17427, Nov 13): …and a take on another track the same way:
  // it is on its sample of the audio clock, so its place moves with the
  // clock's (the layers' sync, after this, keeps it while a layer is placed
  // there still, and starts it again at its place where none is).
  if (wasSec != null) progLayersMoveWithClock(sec - wasSec)
  for (const e of [...overlayPool]) {
    if (!e.layer && !e.ringOut && e.memory?.when != null && e.memory.voice.pending() && e.cellId !== slot.cellId && !progAheadFitsItsLine(e)) removeOverlayEntry(e)
  }
  return endsNow
}

/**
 * AQU-2501 (review of 061b17427, Nov 13): the programme's clock was put
 * `shiftSec` on, at the same moment of the audio clock (a re-flow). Every take
 * on another track in the pool, sounding or handed to the mixer ahead, is
 * where it was on the audio clock — so its place on the programme is that much
 * on too. The one rule for every clip: kept while it is on its sample (a
 * change to the lines above moves every line's second and the clock's alike,
 * and it is kept), let go where it is not (the line playing moved under the
 * clock — its take dragged, or trimmed to end now — and it starts again at its
 * place). It used to be kept by its second on the programme: cut and started
 * again 5 ms later in the first case, played at its old moment in the second.
 */
function progLayersMoveWithClock(shiftSec: number): void {
  if (shiftSec === 0) return
  for (const e of overlayPool) {
    if (!e.layer) continue
    e.layer = { ...e.layer, startSec: e.layer.startSec + shiftSec }
    const m = e.memory
    if (m?.plan.layer) m.plan = { ...m.plan, layer: { ...m.plan.layer, startSec: m.plan.layer.startSec + shiftSec } }
  }
}

/** Where on the programme a line's own take is while it SOUNDS; null while it
 *  is paused, still to start, or has no window. */
function progEntryLineSec(slot: ProgrammeSlot, entry: OverlayEntry): number | null {
  const win = slot.targetWindow
  const clip = progSoundingClipSec(entry)
  // (Fourth browser run, 14-d): a take played to its end says nothing of where
  // its line is now (its end not handled yet: the page busy).
  if (!win || clip == null || clip >= win.end - SAME_MOMENT_SEC) return null
  return slot.startSec + (slot.targetLeadSec ?? 0) + (clip - win.start)
}

/** Where on its own clip an entry is while it sounds (a player playing, a
 *  clip from memory started); null otherwise. */
function progSoundingClipSec(entry: OverlayEntry): number | null {
  if (entry.element) return entry.element.paused ? null : entry.element.currentTime
  const voice = entry.memory?.voice
  if (!voice || voice.paused || voice.pending()) return null
  return voice.positionSec()
}

/**
 * AQU-2501 (review, Nov 9), finding 5: WHO KEEPS TIME on the line playing. One
 * decision, asked by everything that reads or runs the programme's clock
 * (`progLiveSec`, `progCheckBoundary`'s line end and playhead,
 * `progScheduleNextTake`):
 *
 *   "film"     a line only a linked film plays, or the film's stretch after
 *              the last line: the FILM's second is the clock, and the audio
 *              clock is not run (the film bundle, AQU-2253, answers this in
 *              `progFilmKeepsTime`; never on this branch alone)
 *   "hold"     a pause left before a take, a line played through in silence,
 *              a line held under a take on another track, the stretch after
 *              the last line: the audio clock, and the hold's own end
 *   "clock"    everything else: the audio clock alone. (Stage 3: it follows
 *              no side — a take in memory is on it, a take or an original on
 *              a player starts when its player starts and is never followed.)
 *   "none"     no programme clock (no Web Audio): the sides clock their
 *              lines, as before AQU-2501
 */
type ProgKeeper = "film" | "hold" | "clock" | "none"

function progKeeper(slot: ProgrammeSlot | null): ProgKeeper {
  if (progFilmKeepsTime()) return "film"
  if (!progClock) return "none"
  if (slot && !progGate && progLead && progLead.cellId === slot.cellId) return "hold"
  return "clock"
}

/** Finding 5: the film bundle (AQU-2253) answers `progLead?.film != null`
 *  here — a hold whose clock is the film's. This branch has no film lead. */
function progFilmKeepsTime(): boolean {
  return false
}

/** The programme second NOW, read off whatever is clocking the line. */
function progLiveSec(): number {
  const slot = progCurrentSlot()
  if (!slot) return progress.currentTime
  // AQU-2501: the programme's own clock, while it has one — (finding 5) or
  // the film's, where only the film plays.
  if (progKeeper(slot) === "film" && progLead) return progLeadNowSec(progLead)
  const clock = progClockSec()
  if (clock != null) return clock
  const dub = progMainEntry(slot.cellId)?.element
  if (dub && !dub.paused && slot.targetWindow) {
    return slot.startSec + (slot.targetLeadSec ?? 0) + (dub.currentTime - slot.targetWindow.start)
  }
  const src = currentAudio
  if (src && !src.paused && slot.sourceWindow && src.currentTime < slot.sourceWindow.end) {
    // Question 152 review: never before the line's start — a part is ended a
    // few ms early (SOURCE_EDGE_EARLY_SEC), and the next line carries on
    // from there on the same recording.
    return slot.startSec + Math.max(0, src.currentTime - slot.sourceWindow.start)
  }
  // A held clock (a take's pause, a silent verse, a line held under a layer)
  // reads exactly, not at its ticker's last beat.
  if (progLead && progLead.cellId === slot.cellId) return progLeadNowSec(progLead)
  return progress.currentTime
}

/** Where on its own clip a layer fired for `startAtClipSec` should join once it
 *  is loaded — the line has moved on by then. Not a layer: as asked. */
function layerJoinSec(plan: Extract<TargetOverlayPlan, { kind: "fire" }>, startAtClipSec: number): number {
  if (!plan.layer || !progLayersMayPlay()) return startAtClipSec
  return Math.max(startAtClipSec, plan.layer.clipStartSec + (progLiveSec() - plan.layer.startSec))
}

function progClearLayerTimer(): void {
  if (progLayerTimer != null) {
    clearTimeout(progLayerTimer)
    progLayerTimer = null
  }
}

/** A JUMP — a seek, a skip, a fresh start: every sounding layer goes, and the
 *  next sync starts what belongs where the transport landed, at its place. */
function progLayersPurge(): void {
  abortFetches() // AQU-2501 (stage 1 review, finding 8): a jump — and what was left out and said is forgotten
  progClearLayerTimer()
  progLayersHeardOut.clear()
  for (const e of [...overlayPool]) if (e.layer) removeOverlayEntry(e)
  // AQU-2501: …and so do a take ringing out and one handed over ahead; the
  // programme's clock is anchored again where the transport lands. (The
  // original's other player playing out the line before stops with them; one
  // sought to a line's window stays sought there — nothing in a jump moves
  // it — and is sought again only for another line: review of 705fc7ab6.)
  progDropAhead()
  progClock = null
}

/**
 * AQU-2501 (fourth browser run, Nov 13, 15-f): the line playing has gone —
 * removed, merged, its time cleared — and Play goes on with line `index` now.
 * A jump for everything timed (what is out, the layers, the clips handed over
 * ahead), but for the original a line change: its other player, sought to
 * that line's window while the line before played, takes over, never waited
 * for, and the take comes in at once. (Cued and waited for, as at a seek, the
 * take waited out the original's seek: 55-93 ms of silence over an original
 * with gaps.) (Review of 705fc7ab6): where that player was not sought there,
 * the one that played the line gone is sought there instead and taken the
 * same way — the take never waits for its original here.
 */
function progOpenInsteadOf(index: number, wantPlay: boolean): void {
  progLayersPurge()
  progIndex = -1 // no line is playing: none to run on from, none to play out
  void progPlaySlot(index, null, wantPlay, false, true)
}

/** AQU-2501: let go of every line's own take handed to the mixer ahead of its
 *  line, and every one ringing out (a jump, a pause, a re-flow) — except, at a
 *  hold (`keepTails`), the last moment of a take on a player, which plays out
 *  to its own end (stage 3: the one rule for a take on a player). */
function progDropAhead(keepTails = false): void {
  const playing = progCurrentSlot()?.cellId
  for (const e of [...overlayPool]) {
    if (e.layer) continue
    const ahead = e.memory?.when != null && (e.memory.voice.pending() || e.cellId !== playing)
    if ((e.ringOut && !keepTails) || ahead) removeOverlayEntry(e)
  }
  // …and the original's player for the line before, playing out its window.
  if (!keepTails) progQuietSpare()
}

/** The card waited for, and since when its player has not moved. */
let progCardWait: { entry: OverlayEntry; clipSec: number; sinceMs: number } | null = null
/** Cards given up on. Waited for again, once the wait had moved to the next
 *  card, a stuck one put the clock back and that card played over and over. */
const progCardsGivenUp = new WeakSet<OverlayEntry>()

/**
 * AQU-2266: a LangQuest version's cards are one take said in turn, so each
 * waits for the one before it to finish. One on a player started late, and on
 * the clock alone the next came in over its end (and it was then cut). So the
 * clock is put back by what that card still has to play, and everything after
 * it moves with the clock: nothing adds up. Answers the programme second it
 * is then. Not where one was laid over another, nor separate takes: those
 * keep their own moments. A player stuck for the patience is not waited for.
 */
function progWaitForCard(atSec: number): number {
  const slot = progCurrentSlot()
  const cards = slot?.ownPieces
  if (!cards || !progLayersMayPlay()) return atSec
  const entryOf = (audioId: string) => overlayPool.find((e) => e.cellId === slot.cellId && e.audioId === audioId)
  for (let i = 1; i < cards.length; i++) {
    const before = cards[i - 1]
    const startSec = slot.startSec + cards[i].atSec
    if (startSec > atSec + MEMORY_LEAD_SEC + TIMER_SLACK_SEC) break
    if (cards[i].atSec < before.atSec + (before.end - before.start) - SAME_MOMENT_SEC) continue
    const next = entryOf(cards[i].audioId)
    if (next && !next.memory?.voice.pending()) continue
    const entry = entryOf(before.audioId)
    const el = entry?.element
    if (!entry || !el || el.paused || el.ended || progCardsGivenUp.has(entry)) continue
    const clipSec = el.currentTime
    const sec = startSec - (before.end - clipSec)
    if (atSec - sec <= TIMER_SLACK_SEC) {
      // It is over as the next comes in: it stops at its own end, not a beat on.
      if (!entry.ringOut && startSec <= atSec + TIMER_SLACK_SEC) {
        entry.layer = undefined
        progRingOut(entry)
      }
      continue
    }
    if (progCardWait?.entry !== entry || progCardWait.clipSec !== clipSec) progCardWait = { entry, clipSec, sinceMs: performance.now() }
    else if (performance.now() - progCardWait.sinceMs > HOLD_PATIENCE_MS) {
      progCardsGivenUp.add(entry)
      continue
    }
    if (progClock) progReanchorClock(sec)
    // A silence held to the line's end is timed from here again.
    if (progLead?.then === "hold" && !progLead.film) progHoldLine(slot, sec, progLead.explicit)
    return sec
  }
  return atSec
}

/**
 * Make the pool's layers what the programme says at `atSec`: stop the ones
 * that are over (or were moved), keep the ones sounding, start the ones that
 * are due — only while playing; otherwise they hold where they are.
 */
function progLayersSync(atSec: number): void {
  if (timingMode !== "audioFirst" || !programme || !activeContext || !Number.isFinite(atSec)) return
  atSec = progWaitForCard(atSec)
  const playing = progLayersMayPlay()
  const due = new Map<string, ProgLayerRef>()
  for (const l of layersDueAt(progLayers, atSec, TIMER_SLACK_SEC)) due.set(layerKey(l), l)
  // (Review, Nov 9): one pushed out while heard and since over, or moved, is forgotten.
  for (const key of [...progLayersHeardOut]) if (!due.has(key)) progLayersHeardOut.delete(key)
  for (const entry of [...overlayPool]) {
    if (!entry.layer) continue
    const key = layerKey(entry)
    const l = due.get(key)
    // AQU-2471: a layer from memory handed to the mixer just ahead of its start
    // is not due yet — it stays while its place in the programme does. (Stage
    // 3: once started it is on the very clock the line reads, so it is due.)
    if (!l && entry.memory?.voice.pending() && progLayerAt(key, entry.layer.startSec)) {
      if (!playing) entryPause(entry)
      continue
    }
    // Gone from here, or moved (a drag, a head trim, its line re-flowing):
    // stop it; a moved one starts again at its new place below.
    if (!l || Math.abs(l.startSec - entry.layer.startSec) > 0.001) {
      // AQU-2501 (Sam, Nov 9): …but one over on the programme's clock whose
      // player started a little late, still where it was put, plays out its
      // last moment to its trim end, uncut — a line's own take ringing on as
      // its tail (AQU-2432) above all.
      if (!l && progRingsOutLayer(entry, key)) continue
      removeOverlayEntry(entry)
      continue
    }
    due.delete(key)
    // At its own (live) tail trim: stop it now, not on a later tick.
    const clipSec = entryClipSec(entry)
    if (clipSec != null && clipSec >= l.window.end - SAME_MOMENT_SEC) {
      removeOverlayEntry(entry)
      continue
    }
    if (!entrySounds(entry)) continue
    // (Stage 2): one held with everything carries on with the clock.
    if (playing && entryPaused(entry)) entryPlay(entry, progClockStartsAt())
    else if (!playing && !entryPaused(entry)) entryPause(entry)
  }
  if (playing) {
    // At the player ceiling a due layer waits for a player to come free rather
    // than taking one: firing it would push out another due layer, which the
    // next beat would fire again, round and round every 60 ms. The earliest
    // keep theirs (a music bed under the effects starts first); a waiting one
    // joins at its place when one ends. AQU-2471 (Sam, Nov 9): the ceiling is
    // a safety limit (playerCeiling), no longer three players per track, and
    // a layer in memory needs no player at all, so it never waits.
    // (Review, Nov 9: the players made ready count against the ceiling too, but
    // one gives way to a due layer — makeRoomForPlayer — so they are no part
    // of what a due layer must wait for.)
    // A waiting layer gets the first free player, the one that has waited
    // longest first (`due` is soonest first), joined where the line is by then.
    // (Second browser pass): less the seat kept for the next line's take.
    let room = playerCeiling() - soundingPlayerCount() - (progSeatOwed || progReady ? 1 : 0)
    // (Review, Nov 9): a layer pushed out while it was being heard goes first
    // (progLayersHeardOut); the rest keep their order, soonest due first.
    const waiting = [...due.values()].sort((a, b) => Number(progLayersHeardOut.has(layerKey(b))) - Number(progLayersHeardOut.has(layerKey(a))))
    for (const l of waiting) {
      if (progLeftOut.has(layerKey(l))) continue
      // AQU-2432: a line's own take is never fired as its own tail while it
      // is still its line's — it rings on from its line's end (`progRingOn`).
      if (l.tail && progMainEntry(l.cellId)) continue
      // AQU-2266: only the timers' own slack is left of it: it has been heard
      // and let go of a hair early (the next card came in), so it is over. Not
      // so, a page that froze there played its last moment a second time.
      if (atSec > l.startSec && l.endSec - atSec <= TIMER_SLACK_SEC + SAME_MOMENT_SEC) continue
      // (Stage 3): joined wherever the run is, its tail too — a position is
      // exact, so the last fraction of a second after a jump is no echo.
      const plan = layerFire(l, Math.max(0, atSec - l.startSec))
      if (!memorySoundFor(plan, l.cell)) {
        // AQU-2501 (stage 2): one memory can hold, not there by its moment, is
        // a hold — everything waits for it — never a cold player.
        if (memoryHolds(plan, l.cell)) {
          // (One of the next line's is waited for by that line's own gate.)
          const playing = progCurrentSlot()
          if (playing && l.startSec >= playing.startSec + playing.slotLenSec - 0.001) continue
          progHoldMidLine(Math.max(atSec, l.startSec))
          return
        }
        if (room <= 0) continue
        room--
      } else if (!progLayerInThisLine(l)) {
        // AQU-2471 (review, Nov 9): from memory it would sound this instant,
        // ahead of the line it belongs to; it comes in as that line opens.
        continue
      }
      progLayersHeardOut.delete(layerKey(l))
      executeFire(plan)
    }
  }
  progStockLayers(atSec)
  progAimLayerTimer(atSec)
}

/**
 * AQU-2501: a layer on a player that the programme's clock has just run past
 * the end of, with its last moment (its player's late start) still to play:
 * it rings out to its trim end, as a line's own take does (`progRingOut`).
 * Not one moved or gone (it is no longer where it was put), and not a long
 * way short of its end (that is a trim that cut it, or a stall).
 */
function progRingsOutLayer(entry: OverlayEntry, key: string): boolean {
  const el = entry.element
  if (!progClock || !entry.layer || !el || el.paused || !progLayerAt(key, entry.layer.startSec)) return false
  const l = progLayers.layers.find((x) => layerKey(x) === key && Math.abs(x.startSec - entry.layer!.startSec) <= 0.001)
  const stop = l ? Math.min(l.window.end, entry.stopAtClipSec ?? Infinity) : null
  if (stop == null || el.currentTime >= stop - SAME_MOMENT_SEC || stop - el.currentTime > PLAYER_LATE_SEC) return false
  entry.layer = undefined
  entry.stopAtClipSec = stop
  progRingOut(entry)
  return true
}

/** The fire that starts a layer `into` seconds past its start. */
function layerFire(l: ProgLayerRef, into: number): FirePlan {
  return {
    kind: "fire",
    cellId: l.cellId,
    slot: l.slot,
    audioId: l.audioId,
    url: l.url,
    startAtClipSec: l.window.start + into,
    stopAtClipSec: l.window.end,
    exclusive: false,
    layer: { startSec: l.startSec, clipStartSec: l.window.start },
    // AQU-2432: a split take's tail plays its JOINED copy — its window is on
    // that copy's clock, so the fire must say which pieces it is made of.
    ...(l.joinPieces ? { joinPieces: l.joinPieces } : {}),
  }
}

/**
 * AQU-2471 (review, Nov 9): does this layer start inside the line that is
 * playing? The programme clock does not run on through a line change: the
 * change is noticed up to a beat late, and the next line's own take then has
 * to start, while the audio clock runs on. So a layer that starts at or after
 * the end of the line that is playing is never timed against this line's
 * clock: handed to the mixer ahead it sounded before its own line's take did
 * (and, a little into that line, was stopped and started again). It comes in
 * as its line opens, at its moment — from memory still, so with no player to
 * wait for. After the last line there is no line change left to cross.
 */
function progLayerInThisLine(l: ProgLayerRef): boolean {
  const slot = progCurrentSlot()
  if (!slot || progInTail()) return true
  const endSec = slot.startSec + slot.slotLenSec
  if (l.startSec < endSec - 0.001) return true
  // AQU-2501 (Sam, Nov 9): on the programme's clock the clock runs on through
  // the line change, so a layer of the line that comes next — where it starts
  // as this one ends — is timed on it exactly as that line's own take is,
  // and the two start together. (Not across lines stepped over: there the
  // programme jumps, and it comes in as its line opens.)
  if (!progClock) return false
  const next = progRunOnNext(progIndex + 1)
  const nextSlot = next >= 0 ? programme?.slots[next] : null
  // (Stage 3): every line ends on the clock; if that line holds as it opens,
  // the hold lets go of what was handed over for it, unheard, and it comes in
  // after the hold.
  return Boolean(nextSlot && Math.abs(nextSlot.startSec - endSec) < 0.001 && l.startSec < nextSlot.startSec + nextSlot.slotLenSec - 0.001)
}

/** AQU-2471: is the layer `key` still placed at `startSec` in the programme? */
function progLayerAt(key: string, startSec: number): boolean {
  const { layers } = progLayers
  for (let i = layerIndexAfter(progLayers, startSec - 0.001, /* orAt */ true); i < layers.length && layers[i].startSec <= startSec + 0.001; i++) {
    if (layerKey(layers[i]) === key) return true
  }
  return false
}

/** AQU-2471: is this layer already in the pool, at its place — sounding, or
 *  handed to the mixer ahead of its start? */
function progLayerInPool(l: ProgLayerRef): boolean {
  const key = layerKey(l)
  return overlayPool.some((e) => e.layer && Math.abs(e.layer.startSec - l.startSec) <= 0.001 && layerKey(e) === key)
}

/** The next layers to start, decoded into memory ahead of their turn — every
 *  one starting in the next DECODE_AHEAD_SEC (AQU-2471). (AQU-2501, stage 3:
 *  one memory cannot hold gets no player made ready ahead either: like a line's
 *  own take on a player, it starts when its player starts.) */
function progStockLayers(atSec: number): void {
  const ctx = activeContext
  if (!ctx) return
  // AQU-2501: and the lines' own takes, so each plays from memory on its sample.
  progDecodeOwnTakesAhead(atSec)
  progFetchAhead(atSec, ctx) // AQU-2501 (stage 2): and further on, downloaded
  const { layers } = progLayers
  const from = layerIndexAfter(progLayers, atSec + TIMER_SLACK_SEC)
  for (let i = from; i < layers.length && layers[i].startSec <= atSec + DECODE_AHEAD_SEC; i++) {
    // AQU-2432 + AQU-2471 (review, Nov 9): never a take's tail — it is its
    // line's own take, already sounding on its player when it is due, so its
    // recording in memory would only cost memory (and be heard twice).
    if (layers[i].tail) continue
    if (!progLeftOut.has(layerKey(layers[i]))) decodeAhead(layerFire(layers[i], 0), layers[i].cell, ctx, layers[i].startSec)
  }
}

/** Aim a timer at the next layer's start, so it sounds then and not on the
 *  boundary check after it. Re-aimed from the live clock at every sync.
 *  AQU-2471: a layer in memory is woken MEMORY_LEAD_SEC before its start
 *  instead, and handed to the mixer timed on the context clock. */
function progAimLayerTimer(atSec: number): void {
  progClearLayerTimer()
  if (!progLayersMayPlay()) return
  const { layers } = progLayers
  let next: ProgLayerRef | undefined
  for (let i = layerIndexAfter(progLayers, atSec + TIMER_SLACK_SEC); i < layers.length && !next; i++) {
    if (!progLeftOut.has(layerKey(layers[i])) && !layers[i].tail && !progLayerInPool(layers[i])) next = layers[i]
  }
  if (!next) return
  const target = next
  const fromMemory = memorySoundFor(layerFire(target, 0), target.cell) != null
  // (review, Nov 9): only inside the line that is playing. One of a later line
  // needs no timer here: it comes in as its line opens, and that sync aims again.
  if (fromMemory && !progLayerInThisLine(target)) return
  const wakeSec = fromMemory ? target.startSec - MEMORY_LEAD_SEC : target.startSec
  const rate = progress.rate || 1
  progLayerTimer = setTimeout(() => {
    progLayerTimer = null
    if (!progLayersMayPlay()) return
    // Trust the timer over a clock that has only just ticked; one far behind
    // (a stall) re-aims instead.
    const live = progWaitForCard(progLiveSec())
    if (fromMemory) {
      progScheduleMemoryLayers(live)
      progAimLayerTimer(live)
      return
    }
    progLayersSync(target.startSec - live <= 0.1 ? Math.max(live, target.startSec) : live)
  }, Math.max(0, ((wakeSec - atSec) / rate) * 1000))
}

/** AQU-2471: every layer in memory that starts within MEMORY_LEAD_SEC of the
 *  clock, handed to the mixer now to start on its own sample. */
function progScheduleMemoryLayers(liveSec: number): void {
  const { layers } = progLayers
  const until = liveSec + MEMORY_LEAD_SEC + TIMER_SLACK_SEC
  for (let i = layerIndexAfter(progLayers, liveSec + TIMER_SLACK_SEC); i < layers.length && layers[i].startSec <= until; i++) {
    const l = layers[i]
    // AQU-2432 + AQU-2471 (review, Nov 9): a take's tail is never handed to
    // the mixer ahead: its line's own player rings on into it (`progRingOn`),
    // and a second copy from memory would double the end of that take.
    if (l.tail) continue
    // (review, Nov 9): nor one of a later line — and every one after it is too.
    if (!progLayerInThisLine(l)) break
    if (progLeftOut.has(layerKey(l)) || progLayerInPool(l)) continue
    executeFire(layerFire(l, 0), { aheadOfSec: l.startSec })
  }
}

/**
 * A line with nothing of its own to play — no take on the main track, no
 * original — under which a layer sounds (its own, or one running on from the
 * line before): the clock is held through it in silence, to its end, so the
 * layer is heard, then playback moves on. The pause-before-a-take machinery,
 * waiting out the whole line.
 *
 * AQU-2252 (Sam, Oct 29): …and the rest of a line whose own take or original
 * is over while a take on another track still sounds in it (`progLineEnded`),
 * and the stretch after the last line a layer plays out over (`progEnterTail`,
 * which holds to `endSec` and then finishes instead of moving on).
 */
function progArmHold(
  slot: ProgrammeSlot,
  atSec: number,
  explicit: boolean,
  endSec = slot.startSec + slot.slotLenSec,
  onEnd: () => void = progAdvance,
  tickMs = 100,
): void {
  progClearLead()
  const rate = progress.rate || 1
  // A lead like a take's pause, so the clock reads exactly between the
  // ticker's beats (`progLeadNowSec`): a pause lands where it is, and the
  // layers are kept in step with it.
  const hold: ProgLead = {
    cellId: slot.cellId, explicit, then: "hold", atSec, startedAt: performance.now(), rate, endSec, timer: null, ticker: null,
  }
  hold.ticker = setInterval(() => {
    if (progLead !== hold) return
    setProgress({ currentTime: progLeadNowSec(hold) })
  }, tickMs)
  hold.end = () => {
    if (progLead !== hold) return
    progClearLead()
    onEnd()
  }
  hold.timer = setTimeout(hold.end, Math.max(0, ((endSec - progHeldFromSec(atSec)) / rate) * 1000))
  progLead = hold
}

/** AQU-2501: where a hold armed at `atSec` really starts — the programme's
 *  clock, when it has run on a little past it (the line opened a moment late). */
function progHeldFromSec(atSec: number): number {
  return Math.max(atSec, progClockSec() ?? atSec)
}

/** A rest this short is a clock's rounding, not a stretch worth holding. */
const HOLD_MIN_SEC = 0.02
/** AQU-2253: how often the clock is published over a linked film's tail. */
const FILM_TAIL_TICK_MS = 250

/**
 * AQU-2252 (Sam, Oct 29): the line's own sides — its take on the main track,
 * its original — are spent at `atSec`. A take on another track that sets
 * line lengths can be what the line is as long as it is for (Boaz speaking
 * over the narrator, or a line only Boaz recorded under its original), so
 * while one still sounds in what is left of the line the rest of it is held,
 * as the timeline draws it; then on to the next line.
 */
function progLineEnded(atSec: number): void {
  const slot = progCurrentSlot()
  if (slot && state.kind === "playing") {
    const endSec = slot.startSec + slot.slotLenSec
    const at = Math.min(Math.max(atSec, slot.startSec), endSec)
    // AQU-2432: …or the line's own take still to come, at its end.
    if (endSec - at > HOLD_MIN_SEC && (progSlotHolds(slot, at) || progTakeAfterLine(slot))) {
      // The original's part is over (or it never had one): parked where it
      // stopped, which is where the next line's begins.
      progQuiet(currentAudio)
      setProgress({ currentTime: Math.min(progHeldFromSec(at), endSec) })
      progArmHold(slot, at, false)
      progLayersSync(at)
      return
    }
  }
  progAdvance()
}

/**
 * AQU-2252 (Sam, Oct 29): a take on a track made a layer that runs on past
 * the LAST line plays out to its end — the programme is that much longer
 * (`totalSec`), and this is the stretch after the last line: the clock held
 * in silence under the layer from `atSec` (never before the last line's end)
 * to the programme's end, then playback finishes. False when nothing sounds
 * there, which leaves the caller to finish (or land) as it always did.
 *
 * AQU-2253 (Sam, Nov 9): a LINKED film plays on its own clock, so the same
 * stretch is held while the film still runs there, to the film's end: Play
 * runs to whichever ends later, the lines or the film. Its picture and sound
 * are the film panel's, already following this clock; none of the queue's own
 * players sound there (but a layer still playing out).
 */
function progEnterTail(atSec: number, autoplay: boolean, explicit: boolean): boolean {
  // Sam, Nov 12: a run of chosen lines stops at the end of its last one.
  if (activeContext?.only) return false
  const prog = programme
  const lastIndex = (prog?.slots.length ?? 0) - 1
  const last = prog?.slots[lastIndex]
  if (!prog || !last) return false
  const at = Math.max(atSec, last.startSec + last.slotLenSec)
  const layerRuns = prog.totalSec - at > HOLD_MIN_SEC && layersSoundIn(progLayers, at + HOLD_MIN_SEC, Infinity)
  const filmRuns = progFilmEndSec - at > HOLD_MIN_SEC
  if (!layerRuns && !filmRuns) return false
  progIndex = lastIndex
  progStartEndStop()
  progClearGate()
  progClearLead()
  // AQU-2501: a last take ringing out plays out its last moment.
  for (const e of [...overlayPool]) if (!e.layer && !e.ringOut) removeOverlayEntry(e)
  progQuiet(currentAudio)
  setProgress({ currentTime: at, duration: progEndSec(prog) })
  if (!autoplay) {
    progClock = null // AQU-2501: cued, not running
    progCuedExplicit = explicit
    setState({ kind: "paused", ...progStateCell() })
    progLayersSync(at)
    return true
  }
  progEnsureClock(at) // AQU-2501
  setState({ kind: "playing", ...progStateCell() })
  const finish = () => {
    const ctx = activeContext
    progFinish()
    notifyRanOut(ctx)
  }
  if (!layerRuns && progFilmIsClockAt(at)) {
    // AQU-2253 (review, Nov 9): only the film plays from here, so the clock
    // is the film's own, and the run ends when the film reaches its end.
    progArmFilmClock(last, at, explicit, "hold", progFilmEndSec - FILM_END_GUARD_SEC, finish)
  } else {
    // A take on another track still playing out is the queue's own sound, on
    // the queue's own clock, to that take's end; then the film's clock takes
    // over, if the film is longer. (Or the film's last moment, a still frame.)
    const afterLayer = () => {
      const now = programme
      if (!now || !progEnterTail(now.totalSec, true, explicit)) finish()
    }
    progArmHold(
      last, at, explicit,
      layerRuns ? prog.totalSec : progFilmEndSec,
      layerRuns && filmRuns ? afterLayer : finish,
      filmRuns ? FILM_TAIL_TICK_MS : undefined,
    )
  }
  // AQU-2253 (review, Nov 9): the film's tail, and it stays so while this hold
  // is in hand. A take landing now that makes the lines longer than the
  // playhead does not turn the run back into a line (its caption back on the
  // picture, the take run over in silence as if it were playing): the run
  // carries on as the tail it is, and the take is heard on the next Play.
  if (progLead && filmRuns) progLead.filmTail = true
  progLayersSync(at)
  return true
}

// ── AQU-2253 (review, Nov 9): where only the film plays, the film is the clock
//
// Over a linked film's tail, and across the lines while nothing is recorded
// (AQU-2253, Sam, Nov 9: across any line the film plays behind with nothing
// of its own), nothing of the queue's own sounds, and a timer there ran the playhead on
// whatever the film was doing: past a film that was buffering, and to the end
// behind "Click to start" on one the browser would not start.
//
// So the clock there is the FILM's, as it is when a file follows its source.
// The film panel reports the film's own second (`tickProgrammeFilm`, from the
// element's `timeupdate`) and the held clock takes it. A film that is
// buffering, or has not started, reports nothing: the playhead waits and the
// transport says "loading" (the bar's spinner), while the panel's stall ladder
// and "Click to start", the ones it uses following the source, bring the film
// back. The queue still never starts, stops or seeks the film.

/** No word from the film for this long (over two of an element's `timeupdate`
 *  beats): it is buffering or has not started, and the transport says so. */
const FILM_CLOCK_WAIT_MS = 800
/** The film's clock ends this far short of the film's end: the panel holds
 *  the last quarter second as a still frame (video-sync's end guard). */
const FILM_END_GUARD_SEC = 0.3
/** AQU-2253 (review 2, Nov 9): no word from the film for this long while it is
 *  the clock on a LINE, and it is given up as the clock (`progFilmGoneQuiet`).
 *  The queue has no stall figure of its own for a film to reuse (800 ms above
 *  only says "loading"; the readiness gate's 6 s is a take's patience), so 3 s:
 *  well past an ordinary film start or rebuffer, and before the panel's stall
 *  ladder would give up and ask for a click (about 8 s and more). */
const FILM_CLOCK_PATIENCE_MS = 3_000

/** The film is the clock no longer: the line in hand is crossed on. */
function progFilmGoneQuiet(): void {
  progFilmQuiet = true
  progFilmQuietSec = null
  progFilmLineRecheck()
  setProgress({})
}

/** A fresh chance for the film: heard from again, its length come in or
 *  changed, or a new run. */
function progForgetFilmQuiet(): void {
  if (!progFilmQuiet) return
  progFilmQuiet = false
  progFilmQuietSec = null
  setProgress({})
}

/**
 * Film bundle merge (Nov 9): the film, heard from again, takes back the rest
 * of the line the queue's timer was crossing for it. The panel reads
 * `filmClock`, which is true again the moment the film is not quiet, to know
 * that the film is the clock: there it stops keeping the film with the
 * playhead and runs its stall watchdog (nudge, recover, rebuild, "Click to
 * start"). Left on the timer, the playhead ran on over a film the panel no
 * longer kept with it, and a film stalling again was nudged, re-seeked and
 * rebuilt under a clock that was not the film's. Now, as on any line the film
 * carries, a stall is waited for, and after 3 s given up again.
 */
function progFilmBackOnLine(): void {
  const lead = progLead
  const slot = progCurrentSlot()
  if (!lead || lead.film || lead.then !== "next" || !slot || lead.cellId !== slot.cellId) return
  if (!progRunning() || state.kind !== "playing") return
  const now = progLeadNowSec(lead)
  if (!progFilmIsClockAt(now)) return
  const lineEnd = slot.startSec + slot.slotLenSec
  progArmFilmClock(slot, now, lead.explicit, "next", Math.min(lineEnd, progFilmCoverSec - FILM_END_GUARD_SEC), null)
  setProgress({ currentTime: now })
}

/** Hold the clock on the FILM from `atSec`: over the rest of a line with
 *  nothing to play ("next", then the line the film has reached) or over the
 *  film's tail ("hold", then `onEnd`). No timer moves or ends it; its ticker
 *  only notices that the film has gone quiet. */
function progArmFilmClock(
  slot: ProgrammeSlot, atSec: number, explicit: boolean, then: "next" | "hold", endSec: number, onEnd: (() => void) | null,
): void {
  progClearLead()
  const now = performance.now()
  const lead: ProgLead = {
    cellId: slot.cellId, explicit, then, atSec, startedAt: now, rate: progress.rate || 1, endSec, timer: null, ticker: null,
    film: { sec: null, heardAt: now, moving: false, onEnd },
  }
  lead.ticker = setInterval(() => {
    if (progLead !== lead || (state.kind !== "playing" && state.kind !== "loading")) return
    const quietMs = performance.now() - lead.film!.heardAt
    // AQU-2253 (review 2, Nov 9): on a line, waited for long enough: the rest
    // of the line is crossed on the queue's own timer (never skipped).
    if (lead.then === "next" && quietMs >= FILM_CLOCK_PATIENCE_MS) {
      progFilmGoneQuiet()
      return
    }
    if (state.kind !== "playing" || quietMs < FILM_CLOCK_WAIT_MS) return
    lead.film!.moving = false
    setState({ kind: "loading", ...progStateCell() })
  }, FILM_TAIL_TICK_MS)
  progLead = lead
}

/**
 * The film panel's word while the film is the clock: the film is at `sec` of
 * its own time (`over`: and has no more to play). The panel only reports a
 * film that is where the clock is, never one on its way to a seek. The
 * playhead never goes back: a film a little ahead is taken up, one a little
 * behind is waited for.
 */
export function tickProgrammeFilm(sec: number, over = false): void {
  // AQU-2253 (review 2, Nov 9): a film given up as a line's clock is heard
  // from again once it reports moving on (the panel reports it while it
  // follows the playhead too); the next line it carries is its clock again.
  if (progFilmQuiet && progRunning() && Number.isFinite(sec)) {
    if (progFilmQuietSec != null && sec > progFilmQuietSec + 0.001) {
      progForgetFilmQuiet()
      progFilmBackOnLine()
    } else progFilmQuietSec = sec
  }
  const lead = progLead
  const film = lead?.film
  if (!lead || !film || !progRunning() || !Number.isFinite(sec)) return
  const now = performance.now()
  const moved = sec > (film.sec ?? lead.atSec) + 0.001
  film.sec = sec
  if (moved) {
    film.heardAt = now
    film.moving = true
  }
  if (sec > lead.atSec) {
    lead.atSec = Math.min(sec, lead.endSec)
    lead.startedAt = now
  }
  if (over || lead.atSec >= lead.endSec - 0.001) {
    progFilmClockDone(lead, sec, over)
    return
  }
  setProgress({ currentTime: lead.atSec })
  if (moved && state.kind === "loading") setState({ kind: "playing", ...progStateCell() })
}

/** The film changed, or a take landed, under a line the film is carrying on
 *  its own clock. Still the film's: only the hold's end moves. No longer: the
 *  rest of the line is crossed on the queue's clock, never left waiting on
 *  the film; what follows plays or is skipped as the setting says. */
function progFilmLineRecheck(): void {
  const lead = progLead
  const slot = progCurrentSlot()
  if (!lead?.film || lead.then !== "next" || !slot || !progRunning()) return
  const now = progLeadNowSec(lead)
  const lineEnd = slot.startSec + slot.slotLenSec
  // (AQU-2253, review 2: a line whose own take gave up stays the film's too.)
  if (progFilmIsClockAt(now) || (lead.gaveUpTake && progFilmCanCarryLineAt(now))) {
    lead.endSec = Math.min(lineEnd, progFilmCoverSec - FILM_END_GUARD_SEC)
    return
  }
  setState({ kind: "playing", ...progStateCell() })
  progArmLead(slot, Math.min(Math.max(now, slot.startSec), lineEnd), lead.explicit, "next")
}

/** The film's clock reached the end of what it was held over. */
function progFilmClockDone(lead: ProgLead, sec: number, over: boolean): void {
  progClearLead()
  if (lead.film?.onEnd) {
    lead.film.onEnd()
    return
  }
  const prog = programme
  const on = progCurrentSlot()
  if (!prog || !on) return
  // The film ran out under a line (or, AQU-2253 review 2, reached its last
  // moment inside a line whose own take gave up): the rest is crossed as
  // with no film.
  if (over || (lead.gaveUpTake && slotAtProgrammeSec(prog, sec) === on)) {
    setState({ kind: "playing", ...progStateCell() })
    progArmLead(on, lead.atSec, lead.explicit, "next")
    return
  }
  // On to the line the film has reached, at the film's second, so the
  // playhead does not step back to the line's start at every line.
  const slot = slotAtProgrammeSec(prog, sec)
  const index = slot ? prog.slots.indexOf(slot) : -1
  // AQU-2253 (review 2, Nov 9): …but never past a line with sound of its own.
  // The film reports about four times a second, so one report can land past
  // a short take between two lines it carries (a "Yes", a laugh: under about
  // a quarter of a second at 1x, half a second at 2x). The first such line it
  // passed plays, from its start; the film then follows it, as under any take.
  // (Past the last line: every line after this one was passed. A line with
  // no time of its own to play is no stop, whatever sounds across it.)
  const reached = slot ? index : prog.slots.length
  for (let i = progIndex + 1; i < reached; i++) {
    const passed = prog.slots[i]
    if (passed.slotLenSec <= HOLD_MIN_SEC) continue
    if (progSlotHasSound(passed) || progSlotHolds(passed, passed.startSec)) {
      void progPlaySlot(i, null, true, false, true)
      return
    }
  }
  if (slot && index >= progIndex && progPlaysThroughSilence(slot)) {
    void progPlaySlot(index, sec, true, false)
    return
  }
  setProgress({ currentTime: lead.endSec })
  progAdvance()
}

/**
 * AQU-2253 (Sam, Nov 9): playing over a linked film's tail, the held clock was
 * armed for one end. A change of the film (its length arriving, or the film
 * failing) re-enters the stretch from where the clock is now, so the playhead
 * goes on to the film's end; with nothing left to run on over, the run ends
 * here. (A change of speed re-times the hold in place: `progLeadRetime`.)
 */
function progReenterFilmTail(): void {
  const lead = progLead
  if (!lead || lead.then !== "hold" || !progRunning()) return
  const now = progLeadNowSec(lead)
  const finish = () => {
    const ctx = activeContext
    progFinish()
    notifyRanOut(ctx)
  }
  if (lead.film) {
    // The film's own clock, wherever the lines now end under it: it runs to
    // the film's new end, and with no film any more the run ends here.
    if (progFilmEndSec - now > FILM_END_GUARD_SEC) lead.endSec = progFilmEndSec - FILM_END_GUARD_SEC
    else finish()
    return
  }
  const slots = programme?.slots ?? []
  const last = slots[slots.length - 1]
  if (!last || progIndex !== slots.length - 1) return
  if (now < last.startSec + last.slotLenSec - 0.001) return
  if (progEnterTail(now, true, lead.explicit)) return
  finish()
}

/** AQU-2252: is the transport in the stretch after the last line? */
function progInTail(): boolean {
  if (progLead?.filmTail) return true
  const slots = programme?.slots ?? []
  const last = slots[slots.length - 1]
  return Boolean(last && progIndex === slots.length - 1 && progress.currentTime >= last.startSec + last.slotLenSec - 0.001)
}

// ── The readiness gate (smooth-playback round) ──────────────────────────────
// The rule: a verse's audio starts only when every DUE side is ready. Before
// this, progPlaySlot reported "playing" and parked the clock while the dub
// still resolved over the network — the playhead's rAF extrapolation ran ahead
// through the fetch and snapped back on the dub's first tick, and the source
// (an instant seek) started on time while the dub joined late from the verse
// top, so the verse's two sides audibly did not start together. Now both sides
// are CUED, the state says "loading" while anything is cold (the playhead
// parks honestly), and the moment the last side reports ready they start as
// one. Preparing ahead (the prepare-ahead rule) makes the cold case rare.
//
// Pre-merge round (Matthew's review): during CONTINUOUS playback the engine
// never seeks — pause/unpause only. An automatic advance whose source element
// already sits at the next verse's window start (contiguous windows into the
// one imported file) leaves a playing element completely alone and bare-
// play()s a parked one (progPlaySlot); the warm no-dub/made-ready
// boundary completes synchronously with no "loading" flash at all. Seeks
// remain for explicit navigation, clip changes, gaps, and cold cueing of a
// fresh dub element.

// ── AQU-2501 (Sam, Nov 10), stage 2: THE HOLD ─────────────────────────────
// "Play never runs ahead of what it has to play." The readiness gate above is
// the one way of holding, for every moment whose needs are not ready — Play
// pressed, a seek, Next or Previous, a line change, a moment mid-line:
//
//   READY   what the moment needs can start on time: its take in memory (or,
//           for a take memory cannot hold, its player able to play), the
//           original's player sought and able to play, the takes on other
//           tracks due there in memory, and the audio clock running.
//   HOLD    while the run plays, everything already sounding is paused there
//           through the path the Pause button uses (`progPauseEverything`) —
//           the takes on other tracks on the very sample the moment is, the
//           original, the clock and the playhead — and when the gate opens it
//           all starts again together from that place (`progStartSides`).
//           The transport says "playing" for HOLD_SAYS_LOADING_MS, then
//           "loading", naming the line it waits for.
//   PATIENCE after HOLD_PATIENCE_MS what is still not ready is moved past —
//           the run goes on without it — and the person is told which line,
//           once. What is known never to come is moved past at once.
//
// A person's Pause, Stop, seek, Next or Previous during a hold do what they
// do during play: the gate is told not to start, or a new line is opened.
// Looking ahead (decoding the next takes, fetching further on) makes holds
// rare; one happens only where that was not enough.

/** Something else a held moment needs, besides its two sides. */
interface HoldNeed {
  /** The line it is for: named while it waits, and if it is skipped. */
  cellId: string
  /** "ready": it can start on time; "never": it will not come within a hold. */
  state(): "ready" | "waiting" | "never"
  /** Given up on: the run goes on without it. */
  skip(): void
  /** The audio clock itself, which cannot be moved past (`progClockNeed`). */
  clock?: true
  /** Ask for it: fetched and decoded (after the line's own take, which comes
   *  first). `fresh`: as its line opens — one whose read failed is asked again. */
  want?: (fresh?: boolean) => void
  /** The address it is read from: its progress is its patience (findings 2, 3). */
  url?: string
}

interface ProgGate {
  /** Identity token — a newer slot open orphans this gate. */
  token: number
  /** The verse, by cellId (never by slot object — updateQueueCells re-flows
   *  can move slot geometry mid-gate; re-resolve at start time). */
  cellId: string
  /** Seconds into the verse where playback will begin. */
  into: number
  /** Flipped by pause/resume while the gate is pending. */
  wantPlay: boolean
  timer: ReturnType<typeof setTimeout> | null
  /** Sides cued and not yet ready. */
  pending: Set<"source" | "target">
  /** Sides that should START when the gate opens (a side that fails while
   *  pending is struck from here). */
  dueSource: boolean
  dueTarget: boolean
  /** AQU-660 parity (2026-08-05): a user-chosen start on THIS verse — a
   *  definitively missing clip surfaces its state here instead of the verse
   *  being silently skipped (auto-advance is still allowed to skip). */
  explicit: boolean
  /** Review SHOULD 1 (Nov 14): it has waited (`progGateWaits`) — a hold,
   *  not a gate that opened at once. */
  waits?: true
  /** AQU-2501 (stage 2): what else the moment needs (`HoldNeed`), asked again
   *  whenever something lands in memory and on every beat. */
  needs: HoldNeed[]
  /** The line's own take, waiting to come into memory: no player is made
   *  for a take memory can hold (its seat in the pool holds its place). */
  memoryTake?: { entry: OverlayEntry; plan: FirePlan; cell: CellData; target: { audioId: string; url: string }; into: number }
  /** The one "loading" rule: it says so after HOLD_SAYS_LOADING_MS. */
  loadingTimer?: ReturnType<typeof setTimeout> | null
  /** When it began to wait (performance.now()), or was played again after a
   *  Pause: each thing's patience is counted from here, or from its own last
   *  progress (`patienceLeftMs`). */
  since: number
  /** AQU-2204: a pause left before the take is waited out once it opens —
   *  never while it holds (`progArmLead`). */
  lead?: true
  /** AQU-2266: that pause has nothing of the line's own in it: the gate waits
   *  only for a take on another track, and opens into the pause. */
  silentLead?: true
  /** AQU-2501: the original's other player was taken at this line change —
   *  or, moving on from a line that has gone, the one that played it, sought
   *  here then (`progSeekSourceHere`) — never waited for: it is put where the
   *  line is heard from as it starts (`progStartSides`). */
  spare?: true
  /** (Review of da4da3102): its patience was counted again from the network
   *  coming back — once per hold, so a connection that flaps cannot hold it
   *  for ever. */
  patienceFromOnline?: true
}

let progGate: ProgGate | null = null
let progGateSeq = 0

/**
 * AQU-2204 (Sam, Oct 26): a PAUSE someone left before a take
 * (`slot.targetLeadSec`) is waited out, never skipped — the timeline draws it
 * inside the line, so the transport must take as long. Until the pause is over
 * the take isn't due: the verse sounds only its source (or holds the clock in
 * silence), a ticker keeps the clock moving, and at the pause's end the take
 * joins through an ordinary gate.
 *
 * AQU-2251: the same hold plays a verse with NOTHING to hear through, when
 * "Skip lines with nothing to play" is off — the clock is held in silence to
 * the verse's end (`then: "next"`) and the next verse follows. One clock for
 * both, so a silent verse and a take's pause can never move at different
 * speeds.
 */
interface ProgLead {
  cellId: string
  explicit: boolean
  /** What the hold ends in: the take coming in after its pause, or the next
   *  verse after a verse with nothing to hear. AQU-2252: or "hold", the rest
   *  of a line held under a take on another track (`progArmHold`), which ends
   *  in what its own timer was handed. */
  then: "take" | "next" | "hold"
  /** Where the hold started (programme seconds) and when, so the clock can be
   *  read exactly between the ticker's beats — a pause lands where it is. */
  atSec: number
  startedAt: number
  rate: number
  endSec: number
  timer: ReturnType<typeof setTimeout> | null
  ticker: ReturnType<typeof setInterval> | null
  /** AQU-2253 (review, Nov 9): this hold is a linked film's tail, and stays
   *  one whatever the lines under it come to (`progEnterTail`). */
  filmTail?: boolean
  /** What `timer` runs when the hold is over (kept so a change of speed can
   *  re-time it, `progLeadRetime`). */
  end?: () => void
  /** AQU-2253 (review, Nov 9): the FILM is this hold's clock, not a timer
   *  (`progArmFilmClock`); `atSec` is then the clock, moved on by the film's
   *  reports. `sec`: the film's last report; `heardAt`: when it last moved;
   *  `onEnd`: what the film's tail ends in (null: a line, then the next). */
  film?: { sec: number | null; heardAt: number; moving: boolean; onEnd: (() => void) | null }
  /** AQU-2253 (review 2, Nov 9): this line has a take of its own that gave up
   *  (`progCrossRestWithFilm`): the film carries it as a line with nothing. */
  gaveUpTake?: boolean
}
let progLead: ProgLead | null = null

function progClearLead(): void {
  if (progLead?.timer != null) clearTimeout(progLead.timer)
  if (progLead?.ticker != null) clearInterval(progLead.ticker)
  progLead = null
}

/** The held clock's position right now. */
function progLeadNowSec(lead: ProgLead): number {
  const elapsedSec = (performance.now() - lead.startedAt) / 1000
  if (lead.film) {
    // The film's last word, carried on for at most one of its beats.
    const beatSec = lead.film.moving ? Math.min(elapsedSec, FILM_TAIL_TICK_MS / 1000) : 0
    return Math.min(lead.atSec + beatSec * (progress.rate || 1), lead.endSec)
  }
  // AQU-2501: on the programme's clock, when it has one (and it has run on
  // past where the hold began).
  const held = lead.atSec + elapsedSec * lead.rate
  return Math.min(Math.max(held, progClockSec() ?? held), lead.endSec)
}

/**
 * Where the queue's clock is NOW, on the same clock `progress.currentTime`
 * publishes, read straight off whatever is clocking it: the line's playing
 * take or original, or a silent hold's timer. Null when it can't be read
 * this way (not playing, a film is the clock, nothing sounding yet): the
 * caller keeps following the published ticks.
 *
 * Why (Sam, Nov 30: the playhead moved choppily over a take, at the same
 * spots on every replay, while the take's own ▶ glided): `progress` is
 * published on the player's `timeupdate`, about four times a second, at the
 * same spots of the take on every replay. The playhead guessed between those
 * ticks and corrected itself at each one: a stall, then a catch-up. Read
 * every frame, there is nothing to correct.
 */
/**
 * The merge of the live clock with Play selected (Nov 30, both): the queue's
 * clock now (`queueLiveClockSec`), and — for a selected-lines run, whose
 * clock is its own (its chosen lines end to end, or a take's own second) —
 * where that is as a line (`runLine`) or a take (`runTake`), read the way
 * `QueueProgress` says them, so the timeline places it on its own layout
 * every frame as it places the published ticks. Null when it can't be read.
 */
export function queueLivePlace(): {
  sec: number
  runLine?: { cellId: string; sec: number }
  runTake?: { cellId: string; audioId: string; sec: number }
} | null {
  const sec = queueLiveClockSec()
  if (sec == null) return null
  const runLine = progRunLineAt(sec)
  const runTake = runTakeAt(sec)
  return { sec, ...(runLine ? { runLine } : {}), ...(runTake ? { runTake } : {}) }
}

export function queueLiveClockSec(): number | null {
  if (state.kind !== "playing") return null
  // The programme running the show, a selected-lines run's own included: its
  // clock is the one `progress.currentTime` publishes either way (for a run,
  // its chosen lines end to end; `queueLivePlace` says which line that is,
  // `runLine`, and the timeline places it on its own layout). Only the file's
  // own position (`progOwnsProgressClock`) excludes a run; this clock does not.
  if (timingMode === "audioFirst" && programme != null && progIndex >= 0) {
    // AQU-2501 (merged with the playhead's live clock): following the
    // recordings, the programme keeps its own clock (`progLiveSec`: the audio
    // clock, else the players, else a silent hold's timer) — the one it
    // publishes, every 200 ms, from the same reading. Not while it holds for
    // what is not ready, nor while the audio clock is stopped, nor where the
    // film keeps time: the published place is the answer there.
    if (progGate) return null
    const slot = progCurrentSlot()
    if (!slot || progLead?.film || progKeeper(slot) === "film") return null
    const out = peekOutputContext()
    if (progClock && out && out.state !== "running") return null
    return Math.min(Math.max(progLiveSec(), slot.startSec), slot.startSec + slot.slotLenSec)
  }
  if (timingMode === "audioFirst" || !queueTickAt || !currentAudio || currentAudio.paused) return null
  return currentAudio.currentTime
}

/** Hold the clock in silence from `atSec` — to the end of the take's pause,
 *  then bring the take in at its start ("take"); or to the end of the verse,
 *  then go on to the next one ("next", AQU-2251). */
function progArmLead(slot: ProgrammeSlot, atSec: number, explicit: boolean, then: "take" | "next" = "take"): void {
  progClearLead()
  const endSec = then === "take" ? slot.startSec + (slot.targetLeadSec ?? 0) : slot.startSec + slot.slotLenSec
  const rate = progress.rate || 1
  const lead: ProgLead = {
    cellId: slot.cellId, explicit, then, atSec, startedAt: performance.now(), rate, endSec, timer: null, ticker: null,
  }
  lead.ticker = setInterval(() => {
    if (progLead !== lead) return
    setProgress({ currentTime: progLeadNowSec(lead) })
  }, 100)
  lead.end = () => progLeadEnd(lead)
  lead.timer = setTimeout(lead.end, Math.max(0, ((endSec - progHeldFromSec(atSec)) / rate) * 1000))
  progLead = lead
}

/** AQU-2253 (review, Nov 9): a held clock on a timer takes a change of speed
 *  at once, from where it is, and ends when the new speed says. (Not the
 *  film's clock, which is at whatever speed the film is.) */
function progLeadRetime(): void {
  const lead = progLead
  if (!lead || lead.film || lead.timer == null || !lead.end) return
  lead.atSec = progLeadNowSec(lead)
  lead.startedAt = performance.now()
  lead.rate = progress.rate || 1
  clearTimeout(lead.timer)
  lead.timer = setTimeout(lead.end, Math.max(0, ((lead.endSec - lead.atSec) / lead.rate) * 1000))
}

function progLeadEnd(lead: ProgLead): void {
  if (progLead !== lead) return
  progClearLead()
  if (lead.then === "next") {
    // AQU-2251: the silent verse is over — on to the next, as if it had ended.
    if (progCurrentSlot()?.cellId !== lead.cellId) return
    setProgress({ currentTime: lead.endSec })
    progAdvance()
    return
  }
  const slot = progCurrentSlot()
  const cell = slot ? activeContext?.cells.find((c) => c.id === slot.cellId) : undefined
  if (!slot || !cell || slot.cellId !== lead.cellId) return
  const leadSec = slot.targetLeadSec ?? 0
  const target = slot.targetWindow ? progTargetFor(cell) : null
  const sourcePlaying = Boolean(
    currentAudio && !currentAudio.paused && slot.sourceWindow && currentAudio.currentTime < slot.sourceWindow.end,
  )
  // Nothing sounding (or no take any more): land on the take's start like a seek.
  if (!sourcePlaying || !target) {
    void progPlaySlot(progIndex, slot.startSec + leadSec, true, lead.explicit)
    return
  }
  // The source plays on untouched; the take joins it through a dub-only gate.
  // AQU-2501 (stage 2): …or, the take not ready, everything holds there.
  const at = slot.startSec + leadSec
  const gate: ProgGate = {
    token: ++progGateSeq,
    cellId: slot.cellId,
    into: leadSec,
    wantPlay: true,
    timer: null,
    pending: new Set(["target"]),
    dueSource: true,
    dueTarget: true,
    explicit: lead.explicit,
    needs: [],
    since: performance.now(),
  }
  progGate = gate
  publishHeld()
  progCueTarget(slot, cell, target, 0, gate)
  progGateRecheck(gate)
  if (progGate !== gate) return
  progHoldAll(at, gate)
  progGateWaits(gate)
}

function progClearGate(): void {
  if (progGate?.timer != null) clearTimeout(progGate.timer)
  if (progGate?.loadingTimer != null) clearTimeout(progGate.loadingTimer)
  progGate = null
  publishHeld()
}

function progGateSideReady(gate: ProgGate, side: "source" | "target"): void {
  if (progGate !== gate) return
  gate.pending.delete(side)
  progGateMaybeOpen(gate)
}

function progGateSideFailed(gate: ProgGate, side: "source" | "target"): void {
  if (progGate !== gate) return
  gate.pending.delete(side)
  if (side === "source") gate.dueSource = false
  else gate.dueTarget = false
  // AQU-2501 (stage 2): moved past, and said — only when the run was meant
  // to have it (a take that failed while it held, or after the patience) —
  // and (stage 2 fix review, finding 2) a take said to be left out is left
  // out until a jump. (One that failed while paused is tried again by Play.)
  if (gate.wantPlay) progSaySkipped(gate.cellId)
  if (gate.wantPlay && side === "target") progLeaveOutOwnTake(gate.cellId)
  // Start without the dead side once nothing else is pending — the same
  // degrade-to-what-plays rule progEffectiveClock encodes for a vanished dub.
  progGateMaybeOpen(gate)
}

/** Everything the gate waits for is ready (or moved past): it opens. */
function progGateMaybeOpen(gate: ProgGate): void {
  if (progGate === gate && gate.pending.size === 0 && !gate.memoryTake && gate.needs.length === 0) progStartSides(gate)
}

/**
 * AQU-2501 (stage 2): ask again what the gate waits for that has no event of
 * its own — the take coming into memory, the takes on other tracks, the
 * audio clock. Whenever something lands in memory, and on every beat.
 */
function progGateRecheck(gate: ProgGate): void {
  if (progGate !== gate) return
  const m = gate.memoryTake
  if (m) {
    const slot = programme?.byCellId.get(gate.cellId)
    const sound = memorySoundFor(m.plan, m.cell)
    if (!slot || !overlayPool.includes(m.entry)) {
      gate.memoryTake = undefined
      gate.pending.delete("target")
    } else if (sound) {
      gate.memoryTake = undefined
      if (progOwnMemoryVoice(m.entry, m.plan, sound, m.plan.startAtClipSec, null, slot.startSec + (slot.targetLeadSec ?? 0))) gate.pending.delete("target")
      else {
        removeOverlayEntry(m.entry)
        progCueTarget(slot, m.cell, m.target, m.into, gate, false)
      }
    } else if (!memoryHolds(m.plan, m.cell) || memoryFailedFor(m.plan, m.cell)) {
      // Memory cannot hold it after all (past the budget, a format the
      // browser will not decode, its download — or the window it starts in —
      // failed): known at once, not waited out; a player plays it, or says
      // why it cannot.
      gate.memoryTake = undefined
      removeOverlayEntry(m.entry)
      progCueTarget(slot, m.cell, m.target, m.into, gate, false)
    } else if (activeContext) {
      // (Stage 2 review, finding 1): still to come — asked for again. Its load
      // may have been aborted (the jump that opened this line aborts what was
      // out) or have failed since: then this starts it afresh; while one is
      // out it is that one.
      decodeAhead(m.plan, m.cell, activeContext, slot.startSec + (slot.targetLeadSec ?? 0))
    }
  }
  if (progGate !== gate) return
  for (const n of [...gate.needs]) {
    const st = n.state()
    if (st === "waiting") {
      n.want?.() // as for the line's own take, above
      continue
    }
    gate.needs.splice(gate.needs.indexOf(n), 1)
    if (st === "never") {
      n.skip()
      if (gate.wantPlay) progSaySkipped(n.cellId)
    }
  }
  progGateMaybeOpen(gate)
}

/** The lines this run has said it went on without: each is said once. */
const progSaidSkipped = new Set<string>()

function progSaySkipped(cellId: string): void {
  if (progSaidSkipped.has(cellId)) return
  progSaidSkipped.add(cellId)
  const cells = activeContext?.cells ?? []
  const i = cells.findIndex((c) => c.id === cellId)
  sayLineSkipped(lineName(cellId, cells[i]?.cellLabel, Math.max(0, i)))
}

/**
 * AQU-2501 (stage 2): the gate waits, and the run is still running: the one
 * "loading" rule — "playing" for HOLD_SAYS_LOADING_MS, then "loading", each
 * naming the line it waits for — and the one patience.
 */
function progGateWaits(gate: ProgGate, lateSec = 0): void {
  if (progGate !== gate) return
  if (gate.timer == null) {
    // (Browser pass, Nov 12): a hold at a line change noticed late began at
    // the line's moment, when the sound stopped, not when it was noticed.
    gate.since = performance.now() - lateSec * 1000
    gate.timer = setTimeout(() => progGateTimeout(gate), Math.max(0, HOLD_PATIENCE_MS - lateSec * 1000))
  }
  gate.waits = true
  publishHeld()
  setState({ kind: "playing", ...progStateCell() })
  // …and "loading" is said HOLD_SAYS_LOADING_MS after that, once: never
  // restarted by asking again.
  if (gate.loadingTimer != null) return
  gate.loadingTimer = setTimeout(() => {
    gate.loadingTimer = null
    if (progGate === gate && gate.wantPlay) setState({ kind: "loading", ...progStateCell() })
  }, Math.max(0, HOLD_SAYS_LOADING_MS - (performance.now() - gate.since)))
}

/** The audio clock asleep (Safari before a tap, an iPad after a phone call):
 *  a moment cannot start on it — a need of every gate until it runs. */
function progClockNeed(cellId: string): HoldNeed | null {
  const ctx = peekOutputContext()
  if (!ctx || ctx.state === "running") return null
  return {
    cellId,
    // Asked to wake as it is asked (at most once a second: memory-clips).
    state: () => (memoryPlaybackReady() ? "ready" : "waiting"),
    // Never skipped: past the patience the run is paused, and a tap on Play
    // (a gesture the browser lets wake it) carries on (`progGateTimeout`).
    skip: () => {},
    clock: true,
  }
}

/** The takes on other tracks due at programme second `atSec`, that memory
 *  can hold and does not yet: each is fetched, and the moment waits for it. */
function progLayerNeeds(atSec: number, ctx: PlayContext): HoldNeed[] {
  const out: HoldNeed[] = []
  for (const l of layersDueAt(progLayers, atSec, TIMER_SLACK_SEC)) {
    if (progLeftOut.has(layerKey(l))) continue
    // A take's tail is waited for only where `progLayersSync` would start it: a
    // jump into it. Played on into, its line's own player or voice carries it.
    if (l.tail && (progMainEntry(l.cellId) || overlayPool.some((e) => e.layer && layerKey(e) === layerKey(l)))) continue
    const plan = layerFire(l, Math.max(0, atSec - l.startSec))
    if (memorySoundFor(plan, l.cell) || !memoryHolds(plan, l.cell)) continue
    out.push({
      want: (fresh) => decodeAhead(plan, l.cell, ctx, l.startSec, fresh),
      url: plan.url,
      cellId: l.cellId,
      // In memory, or memory cannot hold it after all (a player plays it).
      state: () => (memorySoundFor(plan, l.cell) || !memoryHolds(plan, l.cell) ? "ready" : "waiting"),
      skip: () => { progLeftOut.add(layerKey(l)) },
    })
  }
  return out
}

/**
 * The patience (stage 2 review, findings 2 and 3): each thing the gate waits
 * for that has had HOLD_PATIENCE_MS without progress of ITS OWN since the hold
 * began (`patienceLeftMs`) is moved past — its loads aborted, the person told
 * which line — and what is ready starts (or the line is moved on from, by
 * `progStartSides`). The rest wait on; the timer is aimed at the next one due.
 */
function progGateTimeout(gate: ProgGate): void {
  if (progGate !== gate) return
  gate.timer = null
  let next = Infinity
  /** Has the thing read from `url` (null: no load of its own) run out of patience? */
  const spent = (url: string | null): boolean => {
    const left = patienceLeftMs(gate.since, url)
    if (left > 0) next = Math.min(next, left)
    return left <= 0
  }
  // AQU-2501 (stage 2): the audio clock still asleep — nothing can be moved
  // past: the run is paused, and the person told that Play carries on.
  const clock = gate.needs.find((n) => n.clock)
  if (clock && clock.state() === "waiting" && spent(null)) {
    gate.wantPlay = false
    if (gate.loadingTimer != null) clearTimeout(gate.loadingTimer)
    gate.loadingTimer = null
    setState({ kind: "paused", ...progStateCell() })
    sayTapToHear()
    return
  }
  // The line's own take, in memory to come.
  const m = gate.memoryTake
  let takeSpent = false
  if (m && spent(m.plan.url)) {
    takeSpent = true
    gate.memoryTake = undefined
    removeOverlayEntry(m.entry)
    abortLoadsOf(m.plan.url)
    gate.pending.add("target") // struck below, with the other sides
  }
  // The takes on other tracks due here.
  for (const n of [...gate.needs]) {
    if (n.clock || n.state() === "ready" || !spent(n.url ?? null)) continue
    gate.needs.splice(gate.needs.indexOf(n), 1)
    n.skip()
    abortLoadsOf(n.url)
    progSaySkipped(n.cellId)
  }
  for (const side of [...gate.pending]) {
    if (side === "target") {
      // Its take in memory waits by its own patience (above); one on a player
      // has no load of ours to watch, and is counted from the hold.
      if (gate.memoryTake || (!takeSpent && !spent(null))) continue
      const entry = progMainEntry(gate.cellId)
      if (entry) removeOverlayEntry(entry)
    } else {
      // The original's player: its own reading is its progress (progCueSource).
      if (!spent(currentAttachmentUrl)) continue
      if (currentAudio) {
        // FORTIFY: park a struck SOURCE out of contention — it sits cued at the
        // verse top, and a later pause/resume would otherwise start it there
        // while the dub is already mid-verse: the two sides audibly playing
        // DIFFERENT parts of the verse, the exact misalignment the gate
        // prevents. Seeking it past its window makes resume's "still has audio
        // left" check correctly skip it; the next verse re-cues it fresh.
        const slot = programme?.byCellId.get(gate.cellId)
        if (slot?.sourceWindow) currentAudio.currentTime = slot.sourceWindow.end
      }
    }
    progGateSideFailed(gate, side)
  }
  if (progGate !== gate) return
  if (Number.isFinite(next)) gate.timer = setTimeout(() => progGateTimeout(gate), next)
  progGateMaybeOpen(gate)
}

/** The lines whose own take was left out, and the programme second each keeps
 *  its time to (moving on, decided once — `progCarriedUntil`). Forgotten with
 *  `progLeftOut`. */
const progCarried = new Map<string, number>()

/**
 * A line with nothing of its own to start from `atSec` — nothing due there, or
 * what was due did not come: does it keep its time, held in silence on the
 * clock as the timeline draws it, or does the run go straight on to the next?
 *
 * A take on another track sounding in it, or the line's take still to come at
 * its end: the line keeps its time.
 *
 * MOVING ON (stage 2 review, findings 5 and 13; stage 3 review, finding 4):
 * once its own take is LEFT OUT (`ownLeftOut`), it keeps its time only as far
 * as something is laid in it to play (`progCarriedUntil`), and the run goes
 * straight on from there.
 */
function progLineKeepsTime(slot: ProgrammeSlot, atSec: number, ownLeftOut: boolean, originalAlive = true): boolean {
  const endSec = slot.startSec + slot.slotLenSec
  if (endSec - atSec <= HOLD_MIN_SEC) return false
  const original = originalAlive && slot.sourceWindow != null && atSec < slot.startSec + slot.sourceLenSec - HOLD_MIN_SEC
  if (ownLeftOut) return progCarriedUntil(slot, atSec, original) - atSec > HOLD_MIN_SEC
  const take = slot.targetWindow != null && atSec < slot.startSec + (slot.targetLeadSec ?? 0) + slot.targetLenSec - HOLD_MIN_SEC
  return take || original || progSlotHolds(slot, atSec)
}

/**
 * MOVING ON, decided ONCE, when a line's own take is left out: the line keeps
 * its time to the end of what is laid in the rest of it to play — its
 * original's window (`original`: its player did not fail), a take on another
 * track, muted or not (mute changes only what is heard) — and no further than
 * the line's end; at once when nothing is. Kept (`progCarried`): nothing asks
 * again on every beat.
 */
function progCarriedUntil(slot: ProgrammeSlot, atSec: number, original: boolean): number {
  const known = progCarried.get(slot.cellId)
  if (known != null) return known
  const endSec = slot.startSec + slot.slotLenSec
  let until = original ? Math.min(endSec, slot.startSec + slot.sourceLenSec) : atSec
  for (const l of progLayers.layers) {
    if (l.startSec >= endSec) break
    if (l.endSec <= atSec || progLeftOut.has(layerKey(l))) continue
    until = Math.max(until, Math.min(endSec, l.endSec))
  }
  progCarried.set(slot.cellId, until)
  return until
}

/** Hold a line with nothing of its own sounding, in silence on the clock: to
 *  its end, or — its own take left out — to where what is heard in it ends,
 *  then straight on (moving on). */
function progHoldLine(slot: ProgrammeSlot, atSec: number, explicit: boolean): void {
  const endSec = slot.startSec + slot.slotLenSec
  const until = progCarried.get(slot.cellId)
  if (until != null && until < endSec - SAME_MOMENT_SEC) progArmHold(slot, atSec, explicit, until, () => progAdvance(true))
  else progArmHold(slot, atSec, explicit)
}

/** Decision 2026-08-05: a definitively missing clip on an EXPLICIT start
 *  stops there and says so — same state shape as the dubbing path's
 *  surfaceMissing, so the bar and the detail badge already render it. */
function progSurfaceMissing(cellId: string): void {
  progClearGate()
  progQuiet(currentAudio)
  setState({ kind: "error", message: MISSING_AUDIO_MESSAGE, cellId })
}

/**
 * Verdict for a failed dub load: definitively missing (server 404) or
 * anything else (transient/slow/unknown — keep today's behavior). Sync when
 * the caught error is in hand; a status-less element error (stream URLs are
 * minted blind, so a 404 usually lands as a bare `error` event) needs the
 * 1-byte probe. "unknown" NEVER reads as missing — a flaky network must
 * degrade to the transient path, byte for byte. Non-frontier URLs (blob/http)
 * can't be probed and are never "missing". AQU-2501 (browser-fix review,
 * finding 3): "here" — a player failed, and the store answers that it has the
 * clip: its bytes come, and the browser cannot play them (a format it
 * refuses, a broken file). The player's own error code cannot tell this from
 * a server failing: either, as a player first loads, is "not supported" (4).
 */
function classifyTargetFailure(
  cellId: string,
  cause: unknown | undefined,
  audioId?: string,
): "missing" | "here" | "other" | Promise<"missing" | "here" | "other"> {
  if (cause !== undefined) return isMissingAudioError(cause) ? "missing" : "other"
  const ctx = activeContext
  const cell = ctx?.cells.find((c) => c.id === cellId)
  // AQU-2495 (review, Nov 9): the take that failed is the one asked after — a
  // voice track's take was answered with the main track's.
  const failed = audioId ? cell?.attachments?.[audioId] : undefined
  const target = failed && !failed.isDeleted ? { audioId: audioId!, url: failed.url } : cell ? resolveTargetAudio(cell) : null
  if (!ctx || !cell || !target) return "other"
  const frontier = parseFrontierAudioUrl(target.url)
  if (!frontier) return "other"
  if (cell.attachments?.[target.audioId]?.pendingSync) return "other" // saving
  return probeCellAudioPresent({
    projectId: ctx.projectId,
    fileId: cell.fileId,
    audioId: frontier.audioId,
    ext: frontier.ext,
    getSyncToken: audioSyncTokenFetcherForSession(ctx.session),
  }).then(
    (presence) => (presence === "missing" ? "missing" : presence === "present" ? "here" : "other"),
    () => "other" as const,
  )
}

/**
 * AQU-2253 (review 2, Nov 9): a line under the linked film whose own take gave
 * up (the readiness gate's patience ran out, the take failed to load or died
 * on the way, or could not be resolved) is crossed from `atSec` as a line with
 * nothing of its own: on the film's clock, the film running on. Moving on to
 * the next line instead cut the film forward by the rest of this one, the one
 * jump left on a film file. A take on another track sounding there keeps the
 * queue's own clock (`progArmHold`), and a film that has gone quiet or is at
 * its last moment the queue's timer. False where no film is behind the line,
 * or nothing of it is left: the caller moves on, as it always did.
 */
function progCrossRestWithFilm(slot: ProgrammeSlot, atSec: number, explicit: boolean): boolean {
  if (!filmIsBehindSlot(slot, progFilmCoverSec)) return false
  const lineEnd = slot.startSec + slot.slotLenSec
  const at = Math.min(Math.max(atSec, slot.startSec), lineEnd)
  if (lineEnd - at <= HOLD_MIN_SEC) return false
  progQuiet(currentAudio)
  setState({ kind: "playing", ...progStateCell() })
  if (progSlotHolds(slot, at)) {
    progArmHold(slot, at, explicit)
  } else if (progFilmCanCarryLineAt(at)) {
    progArmFilmClock(slot, at, explicit, "next", Math.min(lineEnd, progFilmCoverSec - FILM_END_GUARD_SEC), null)
    progLead!.gaveUpTake = true
  } else {
    progArmLead(slot, at, explicit, "next")
  }
  // After the lead: the transport says whose clock it is (the film panel
  // reports the film's second only where the film is the clock).
  setProgress({ currentTime: at })
  progLayersSync(at)
  return true
}

/**
 * The gate is open: start every due side TOGETHER, or advance when the verse
 * has nothing left to play. Sets the transport state itself — a dub-only verse
 * has no source `onplay` to do it (and the stamp must come from the CURRENT
 * slot geometry, which may have re-flowed since the gate was armed).
 */
function progStartSides(gate: ProgGate): void {
  if (progGate !== gate) return
  progClearGate()
  const prog = programme
  if (!prog) return
  // Re-resolve the verse by cellId — geometry may have moved under the gate.
  let slot = progCurrentSlot()
  if (!slot || slot.cellId !== gate.cellId) {
    const idx = prog.slots.findIndex((s) => s.cellId === gate.cellId)
    if (idx < 0) {
      progAdvance(true)
      return
    }
    progIndex = idx
    slot = prog.slots[idx]
  }
  const into = Math.min(gate.into, Math.max(0, slot.slotLenSec - 0.001))
  setProgress({ currentTime: slot.startSec + into, duration: progEndSec(prog) })

  const dubEntry = gate.dueTarget ? progMainEntry(gate.cellId) : null
  const dubEl = dubEntry?.element ?? null
  // AQU-2501: or the take from memory, which has no player.
  let dubMem = dubEntry?.memory ? dubEntry : null
  // A DEAD source counts as no source. Normally progCueSource is watching and
  // strikes the side off via progGateSideFailed, but a seamless advance
  // deliberately never cues (the element is already in position), so nothing
  // observes it — and a `srcEl` that can't play would defeat the
  // nothing-left-to-play advance below and leave the transport "playing" in
  // silence with no clock to move it on.
  const srcAlive = currentAudio != null && currentAudio.error == null
  const srcEl = gate.dueSource && srcAlive ? currentAudio : null
  if (gate.dueSource && !srcAlive) gate.dueSource = false
  const cellNow = activeContext?.cells.find((c) => c.id === gate.cellId)
  const ownTake = cellNow ? progTargetFor(cellNow) : null
  const ownLeftOut = ownTake != null && progLeftOut.has(progOwnTakeKey(gate.cellId, ownTake))

  if (!gate.wantPlay) {
    progClock = null // AQU-2501: cued, not running
    setState({ kind: "paused", ...progStateCell() })
    progLayersSync(slot.startSec + into)
    return
  }
  // AQU-2501 (review 2, Nov 9): a player only being started now sounds a
  // moment after it is told to (40-120 ms); one running on from the line
  // before is already on it.
  const startingDub = Boolean(dubEl?.paused)
  const startingSrc = Boolean(srcEl?.paused)
  // AQU-2501: playback starting here anchors the programme's clock here; a
  // line that came in on time carries on the clock of the line before. (Stage
  // 3): the take on it from memory starts on it at once; an original started
  // here sounds its start delay after it — within the accepted tenth — and is
  // never waited for (review 2, finding 1) nor anchored for.
  if (dubEl || dubMem || srcEl) progEnsureClock(slot.startSec + into)
  // (Review, Nov 9, finding 7): a take from memory whose whole line has gone
  // by on the clock is not played at all.
  if (dubMem?.memory?.voice.paused && progOwnMemoryStart(dubMem, slot) === "over") {
    removeOverlayEntry(dubMem)
    dubMem = null
  }
  // (Browser-fix review, finding 1; browser re-check, A): the original's other
  // player, taken at this line change, starts where the line is heard from —
  // where its take is: on its player (one made ready, adopted as it is, from
  // its start), or from memory on the clock, or with no take where the clock
  // is — not at its window's start, however late the change was noticed, so
  // it trails its take by its start delay only. It is never waited for, so
  // nothing holds. A line opened within the timer slack is on time: it is left
  // where it was sought. (A window gone by on the clock is not due at all: the
  // freeze rule opened the line past it — re-check review, finding 3.)
  if (gate.spare && srcEl && startingSrc && slot.sourceWindow) {
    const heardSec = dubEl && dubEntry ? progSecOfClip(dubEntry, dubEl.currentTime) : progClockSec()
    const place = slot.sourceWindow.start + Math.max(0, (heardSec ?? slot.startSec) - slot.startSec)
    if ((place - srcEl.currentTime) / (progress.rate || 1) > TIMER_SLACK_SEC) srcEl.currentTime = Math.min(place, slot.sourceWindow.end)
  }
  // MOVING ON (stage 3 review, finding 4): a line whose own take was left out
  // is decided now, once (`progLineKeepsTime`) — so a mute afterwards, of the
  // original carrying it above all, never moves the playhead.
  if (ownLeftOut) progLineKeepsTime(slot, slot.startSec + into, true, srcEl != null)
  if (gate.silentLead) {
    const at = slot.startSec + into
    progEnsureClock(at)
    setState({ kind: "playing", ...progStateCell() })
    progArmLead(slot, at, gate.explicit)
    progLayersSync(at)
    progPrepareAhead()
    return
  }
  if (!dubEl && !dubMem && !srcEl) {
    // (Stage 2 review, findings 5 and 13): what did not come is left out, and
    // everything else keeps its place: a take on another track that sounds in
    // the rest of this line (the music under it) carries the line on the
    // clock, in step, without the missing take — as a line with nothing of its
    // own under a layer is held. Only when nothing else at all would sound
    // here does Play go straight to the next line. (It used to jump always,
    // and the music, held there, came back a line late for the rest of the run.)
    const at = slot.startSec + into
    if (progLineKeepsTime(slot, at, ownLeftOut, false)) {
      progEnsureClock(at)
      setState({ kind: "playing", ...progStateCell() })
      progHoldLine(slot, at, gate.explicit)
      progLayersSync(at)
      progPrepareAhead()
      return
    }
    // AQU-2253 (review 2, Nov 9): under the film, crossed with it instead.
    if (progCrossRestWithFilm(slot, at, gate.explicit)) return
    progAdvance(true)
    return
  }
  // The take first: the original's `play` event starts the line's players
  // (a system's play). (Stage 3): a take on a player starts when its player
  // starts — nothing waits for it to move, and nothing follows it.
  if (dubEl && dubEntry && startingDub) progPlayTake(dubEntry, dubEl)
  if (srcEl && startingSrc) void playOwn(srcEl).catch(progStartRefused)
  setState({ kind: "playing", ...progStateCell() })
  // From memory, on the clock: never held for its original (finding 1).
  if (dubMem) progStartOwnFromMemory(dubMem, slot)
  // AQU-2204: the pause left before the take is waited out from here.
  if (gate.lead) progArmLead(slot, slot.startSec + into, gate.explicit)
  // AQU-2252: the layers sounding here start (or carry on) with the line.
  progLayersSync(slot.startSec + into)
  progPrepareAhead() // AQU-2501: the next lines' takes and the original's other player
}

// ── Precise end-stop (smooth-playback round) ────────────────────────────────
// timeupdate fires ~every 250ms, so a verse used to run up to ~250ms past its
// boundary before advancing — the extrapolating playhead followed it out and
// snapped back ~5-9px at every boundary. While the programme is PLAYING, a
// 60ms interval reads the live element clocks and fires the same boundary
// conditions the timeupdate handlers check (which stay as fallback; both
// paths are idempotent — progIndex moves synchronously, and a stale check
// re-derives the NEXT verse whose conditions don't hold).

const PROG_ENDSTOP_MS = 60
let progEndStopTimer: ReturnType<typeof setInterval> | null = null

// FORTIFY: this is the SINGLE authority for audio-first verse boundaries, and
// it reads the LIVE programme — never values copied into a pool entry at cue
// time. That one property is what makes mid-verse edits safe: trimming the
// playing verse, a collaborator swapping its take, or a delete all re-flow the
// programme, and the very next 60ms check acts on the new truth (the frozen
// stopAtClipSec copy remains ONLY for the dubbing fire path, whose windows
// cannot re-flow). The element timeupdate handlers delegate here, so the
// conditions cannot diverge.
function progCheckBoundary(): void {
  if (timingMode !== "audioFirst") return
  // AQU-2501 (stage 2): a hold looks again at what it waits for, every beat.
  if (progGate) {
    progGateRecheck(progGate)
    return
  }
  if (state.kind !== "playing") return
  // …and the audio clock stopping under the run (a phone call, the tab sent
  // away) is a moment not ready: everything holds there until it runs. (A
  // stretch of silence — a pause before a take, a line played through or held
  // — keeps its own time; the line after it opens through a hold.)
  const out = peekOutputContext()
  if (progClock && out && out.state !== "running" && !progLead) {
    progHoldMidLine(progClockSec() ?? progress.currentTime)
    return
  }
  const slot = progCurrentSlot()
  if (!slot) return
  // AQU-2252: the layers first — fired, stopped or resumed against the live
  // clock — then this line's own boundaries.
  const live = progWaitForCard(progLiveSec())
  progLayersSync(live)
  // AQU-2501: a take from memory has no player to move the playhead: the
  // clock does, as often as a player's ticks would. (Finding 5: never over a
  // line the film keeps time on: its own reports move the playhead there.)
  if (progClock && performance.now() - progClockShownAtMs >= 200 && progKeeper(slot) !== "film") {
    progClockShownAtMs = performance.now()
    setProgress({ currentTime: Math.min(Math.max(live, slot.startSec), slot.startSec + slot.slotLenSec) })
  }
  const entry = progMainEntry(slot.cellId)
  // AQU-2501: a player playing, or a take from memory sounding.
  const clipSec = entry ? progSoundingClipSec(entry) : null
  if (entry && clipSec != null) {
    const win = slot.targetWindow
    // A re-flow that removed the dub (deleted/replaced take) OR the live trim
    // end being reached both end the dub NOW — no ghost audio from a window
    // that no longer exists.
    if (win == null || clipSec >= win.end) {
      removeOverlayEntry(entry)
      progOnTargetFinished(entry, "ended")
      return
    }
    // AQU-2432: the line is over while its take still sounds.
    // AQU-2501: …where the programme's clock says, when it has one.
    const atSec = progClock ? live : slot.startSec + (slot.targetLeadSec ?? 0) + (clipSec - win.start)
    if (progRingOn(slot, entry, atSec)) return
  }
  // MOVING ON: a line whose own take was left out ends where what is heard in
  // it ends — decided once, when it was left out (`progCarriedUntil`) — and
  // the run goes straight on from there.
  const carried = progCarried.get(slot.cellId)
  if (progClock && !progLead && carried != null && carried < slot.startSec + slot.slotLenSec - SAME_MOMENT_SEC && live >= carried - SAME_MOMENT_SEC) {
    progQuiet(currentAudio)
    progAdvance(true)
    return
  }
  // AQU-2501: the programme's clock ends a line its own take clocks, so the
  // next line's take comes in at its moment; a player that started a little
  // late plays its last moment out under it (`progRingOut`).
  if (progClock && progClockEndsLine(slot)) {
    const endSec = slot.startSec + slot.slotLenSec
    const leftSec = (endSec - live) / (progress.rate || 1)
    if (leftSec <= SAME_MOMENT_SEC) {
      progClearRingOnTimer()
      if (entry && overlayPool.includes(entry)) progRingOut(entry)
      setProgress({ currentTime: endSec })
      progLineEnded(endSec)
      return
    }
    // Aimed at the line's end, between the beats.
    if (progRingOnTimer == null && leftSec < (PROG_ENDSTOP_MS * 1.5) / 1000) {
      progRingOnTimer = setTimeout(() => {
        progRingOnTimer = null
        progCheckBoundary()
      }, leftSec * 1000)
    }
  }
  progPrepareAhead()
  // The source's window end (live). Question 152: a beat lands up to 60 ms
  // past it, and what plays on there is the next line's part of the
  // recording — heard under Play selected, whose next line is elsewhere. So
  // near the end a timer is aimed at it (`progSourceEdgeLeftSec`), as the
  // source-following transport aims one at a part's end (`aimTakeEdge`).
  const el = currentAudio
  if (el && slot.sourceWindow && !el.paused && progSourceEdgeLeftSec(slot, el) <= 0) {
    progClearSourceEdgeTimer()
    // (Stage 3): with the clock, the clock ends the line; the original goes quiet.
    if (!progClock && progEffectiveClock(slot) === "source") progLineEnded(slot.startSec + slot.sourceLenSec)
    else progQuiet(el)
  }
}

/** Question 152: aimed at the end of the current line's part of the source
 *  recording, between the 60 ms beats; `progSourceEdgeFor` is the line's
 *  place in the programme it was aimed for. */
let progSourceEdgeTimer: ReturnType<typeof setTimeout> | null = null
let progSourceEdgeFor = -1
/** A timer this close to a part's end ends it (LAYER_EARLY_SEC's twin): the
 *  element's clock can read a hair short when the timer fires. */
const SOURCE_EDGE_EARLY_SEC = 0.008

function progClearSourceEdgeTimer(): void {
  if (progSourceEdgeTimer == null) return
  clearTimeout(progSourceEdgeTimer)
  progSourceEdgeTimer = null
}

/**
 * Question 152: what is left of `slot`'s part of the source recording playing
 * on `el`, in seconds of real time — 0 once it is (all but) over. When it is
 * near, inside the next beat, a timer is aimed at it that asks the boundary
 * check again, so the part ends on time rather than up to a beat late. Every
 * fire re-reads the live clock and programme, so a pause, seek, re-flow or
 * new line in between leaves it nothing to do.
 */
function progSourceEdgeLeftSec(slot: ProgrammeSlot, el: HTMLAudioElement): number {
  const win = slot.sourceWindow
  if (!win) return Infinity
  const leftSec = (win.end - el.currentTime) / (el.playbackRate || 1)
  if (leftSec <= SOURCE_EDGE_EARLY_SEC) return 0
  // A timer still waiting for a line no longer playing (a seek, a skip, a
  // line its take ended first) gives way to this line's.
  if (progSourceEdgeTimer != null && progSourceEdgeFor !== progIndex) progClearSourceEdgeTimer()
  if (progSourceEdgeTimer == null && leftSec < (PROG_ENDSTOP_MS * 1.5) / 1000) {
    progSourceEdgeFor = progIndex
    progSourceEdgeTimer = setTimeout(() => {
      progSourceEdgeTimer = null
      progCheckBoundary()
    }, Math.max(leftSec * 1000, 4))
  }
  return leftSec
}

function progStartEndStop(): void {
  if (progEndStopTimer != null) return
  progEndStopTimer = setInterval(progCheckBoundary, PROG_ENDSTOP_MS)
}

function progStopEndStop(): void {
  progClearRingOnTimer()
  progClearSourceEdgeTimer()
  if (progEndStopTimer == null) return
  clearInterval(progEndStopTimer)
  progEndStopTimer = null
}

// ── AQU-2432: a take that plays on past its line ────────────────────────────
// Sam, Nov 6: following the recordings a take can be dragged earlier, over the
// end of the take before it, and the overlap plays BOTH takes, mixed at full
// volume, with no ducking and no cutting off. The line before is then shorter
// than its own take (lib/timeline/programme's `pulledBackSec`). Its take clocks
// it until its line ends; there the transport goes on to the next line, whose
// own take comes in, and the earlier take rings on to its end as one of the
// layers (its tail in the layer schedule, `ProgLayerRef.tail`) — the same
// player, never restarted, so nothing is heard twice or cut. Opening a line
// clears only the line's own take, never a layer, so the next line's take on
// the same track does not stop it. A jump into the stretch where it plays on
// (a seek, a click on the line it sounds under) starts it there, as a layer is.

/** Aimed at the moment a line ends under its own take, between the 60 ms beats. */
let progRingOnTimer: ReturnType<typeof setTimeout> | null = null

function progClearRingOnTimer(): void {
  if (progRingOnTimer == null) return
  clearTimeout(progRingOnTimer)
  progRingOnTimer = null
}

/**
 * The line `slot`'s own take, sounding on `audio`, has reached its line's end
 * and runs on past it: let it ring on as its tail and go on to the next line.
 * False while the line has more to play first — a timer is aimed at its end
 * when it is near — or when the take ends with its line.
 */
function progRingOn(slot: ProgrammeSlot, entry: OverlayEntry, atSec: number): boolean {
  const win = slot.targetWindow
  if (!win) return false
  const lineEndSec = slot.startSec + slot.slotLenSec
  const tail = lineTailAt(progLayers, slot.cellId, lineEndSec)
  if (!tail) return false
  // AQU-2501: `atSec`, where the line is: its take's own place, or the
  // programme's clock when it has one.
  const rate = progress.rate || 1
  const leftSec = (lineEndSec - atSec) / rate
  if (leftSec > TIMER_SLACK_SEC) {
    if (progRingOnTimer == null && leftSec < (PROG_ENDSTOP_MS * 1.5) / 1000) {
      progRingOnTimer = setTimeout(() => {
        progRingOnTimer = null
        progCheckBoundary()
      }, leftSec * 1000)
    }
    return false
  }
  progClearRingOnTimer()
  entry.layer = { startSec: tail.startSec }
  setProgress({ currentTime: lineEndSec })
  progAdvance()
  return true
}

/**
 * AQU-2432: the line's own take starts where its line ends — the line after it
 * was pulled back to that take's very start — so all of it sounds under the
 * lines after it (its tail) and its own line is only the pause before it.
 */
function progTakeAfterLine(slot: ProgrammeSlot): boolean {
  return slot.targetWindow != null && (slot.targetLeadSec ?? 0) >= slot.slotLenSec - 0.001
}

// ── AQU-2501 (Sam, Nov 9): each line's own take on the programme's clock ────

/**
 * Does the programme's clock end this line? Yes when its own take clocks it:
 * the clock reaching the line's end is the line's end, whatever the take's
 * player says. Not a pause or a hold (they keep their own end), nor a line
 * the original clocks (its one player runs on through the windows), nor the
 * LAST line: the end of the run follows its sound, so its take plays out.
 */
function progClockEndsLine(slot: ProgrammeSlot): boolean {
  // (Review, Nov 9, findings 2, 3 and 5): the clock, not a player's late
  // report, ends every line it keeps — (review 2, findings 1 and 2) one with
  // nothing of its own sounding too (its take stopped short, or left out after the
  // patience), or it would sit "playing" for ever.
  if (progKeeper(slot) !== "clock" || progGate) return false
  // …except that the run's end follows its last take's sound, which plays out.
  const entry = progMainEntry(slot.cellId)
  return progRunOnNext(progIndex + 1) >= 0 || !entry || progSoundingClipSec(entry) == null
}

/** A line's own take whose line is over by the clock: it plays out its last
 *  moment (a player's late start) to its trim end, then goes. */
function progRingOut(entry: OverlayEntry): void {
  entry.ringOut = true
  const el = entry.element
  const stop = entry.stopAtClipSec
  const memory = entry.memory
  // From memory it stops on its own trim-end sample — (stage 3 fix review,
  // finding 5) unless an edit moved that end too close to give it the new one
  // (`progReflowClock`): then, as a player is, it is stopped at its new end.
  // A player with no trim at its end plays out.
  if (stop == null || (!el && (!memory || memory.plan.stopAtClipSec === stop))) return
  const at = el ? el.currentTime : memory!.voice.positionSec()
  const leftSec = (stop - at) / ((el ? el.playbackRate : progress.rate) || 1)
  if (leftSec <= SAME_MOMENT_SEC) {
    removeOverlayEntry(entry)
    return
  }
  if (entry.endStopTimer != null) clearTimeout(entry.endStopTimer)
  entry.endStopTimer = setTimeout(() => {
    entry.endStopTimer = null
    if (overlayPool.includes(entry)) removeOverlayEntry(entry)
  }, leftSec * 1000)
}

/** The fire a line's own take is played from memory with, from `startAtClipSec`. */
function progOwnPlan(slot: ProgrammeSlot, take: { audioId: string; url: string }, startAtClipSec: number): FirePlan {
  return {
    kind: "fire",
    cellId: slot.cellId,
    slot: RECORDING_SLOT,
    audioId: take.audioId,
    url: take.url,
    startAtClipSec,
    stopAtClipSec: slot.targetWindow?.end ?? null,
    exclusive: false,
    // A split take: from memory its pieces, each at its place on its joined
    // copy's clock (memoryClipFor); on a player that joined copy.
    ...(slot.targetPieces ? { joinPieces: slot.targetPieces } : {}),
  }
}

/**
 * Give a line's own take a clip from memory at `atClipSec`, in place of any it
 * had: started at audio-clock time `when`, or (null) held, ready. `dueSec` is
 * the programme second its window's start is due at. False with no context to
 * play it on (the caller uses a player).
 */
function progOwnMemoryVoice(
  entry: OverlayEntry,
  plan: FirePlan,
  sound: MemorySound,
  atClipSec: number,
  when: number | null,
  dueSec: number,
): boolean {
  const win = programme?.byCellId.get(entry.cellId)?.targetWindow
  const voice = createMemoryVoice({
    sound,
    trackKey: entry.slot,
    // The take's volume and fades, as its player would have them (mixLineElement);
    // a split take's, piece by piece on its joined copy's clock.
    level: entryLevel(entry, plan.joinPieces),
    atSec: atClipSec,
    stopAtSec: plan.stopAtClipSec,
    muted: !slotAudible(audibility, entry.slot),
    // (Stage 2 review, finding 12): opened partway into its take (a hold, a
    // seek): it fades in, so the join does not click.
    joins: win != null && atClipSec > win.start + 0.001,
  })
  if (!voice) return false
  const old = entry.memory?.voice
  if (old) {
    old.onended = null
    old.stop()
  }
  entry.memory = { voice, plan, dueSec, ...(when != null ? { when } : {}) }
  voice.onended = () => {
    removeOverlayEntry(entry)
    progOnTargetFinished(entry, "ended")
  }
  progHoldWhenStarved(entry, voice) // AQU-2501 (stage 2)
  if (when != null) voice.play(when)
  return true
}

/**
 * Where and when a line's own take, cued from memory, starts on the
 * programme's clock: on the very sample its line gives it, or — its moment
 * already gone, the line having opened late (the freeze rule) — joined where
 * the programme is, so the lines after it inherit nothing. "over": its whole
 * window has gone by on the clock (the page was frozen meanwhile); null: no
 * clock or context to time it on (it is started as it is).
 */
function progOwnMemoryStart(
  entry: OverlayEntry,
  slot: ProgrammeSlot,
): { clipSec: number; when: number; sound: MemorySound } | "over" | null {
  const memory = entry.memory
  const win = slot.targetWindow
  const out = peekOutputContext()
  if (!memory || !win) return null
  const cell = activeContext?.cells.find((c) => c.id === entry.cellId)
  let clipSec = memory.voice.positionSec()
  const sound = cell ? memorySoundFor({ ...memory.plan, startAtClipSec: clipSec }, cell) : null
  const leadSec = slot.startSec + (slot.targetLeadSec ?? 0)
  let when = progAudioAt(leadSec + (clipSec - win.start))
  if (!out || !sound || when == null) return null
  const soonest = out.currentTime + SCHEDULE_AHEAD_SEC
  if (when < soonest) {
    clipSec += (soonest - when) * (progress.rate || 1)
    when = soonest
  }
  if (clipSec >= win.end - SAME_MOMENT_SEC) return "over"
  return { clipSec, when, sound }
}

/** Start a line's own take, cued from memory, on the programme's clock
 *  (`progOwnMemoryStart`). False when it was not started: nothing of it is
 *  left to play on the clock (the caller ends its line). */
function progStartOwnFromMemory(entry: OverlayEntry, slot: ProgrammeSlot): boolean {
  const memory = entry.memory
  if (!memory || !memory.voice.paused) return true
  const start = progOwnMemoryStart(entry, slot)
  // AQU-2501 (review, Nov 9), finding 7: a take whose line went by while the
  // page was frozen is NOT played from its start, late, over the next one.
  if (start === "over") return false
  const leadSec = slot.startSec + (slot.targetLeadSec ?? 0)
  if (!start || !progOwnMemoryVoice(entry, memory.plan, start.sound, start.clipSec, start.when, leadSec)) memory.voice.play()
  return true
}

/** Is `e` a line's own take handed over ahead for exactly its line's moment? */
function progAheadFitsItsLine(e: OverlayEntry): boolean {
  const slot = programme?.byCellId.get(e.cellId)
  const cell = slot ? activeContext?.cells.find((c) => c.id === e.cellId) : undefined
  const take = cell ? progTargetFor(cell) : null
  return Boolean(slot && take && progAheadFits(e, slot, take))
}

/** Is `e` this line's own take, handed to the mixer ahead for exactly the
 *  moment the programme's clock now gives it? Then it is adopted as it is. */
function progAheadFits(e: OverlayEntry, slot: ProgrammeSlot, take: { audioId: string }): boolean {
  const m = e.memory
  const win = slot.targetWindow
  if (!m || m.when == null || !win || e.audioId !== take.audioId) return false
  if (Math.abs(m.plan.startAtClipSec - win.start) > 0.001 || Math.abs((m.plan.stopAtClipSec ?? Infinity) - win.end) > 0.001) return false
  const at = progAudioAt(slot.startSec + (slot.targetLeadSec ?? 0))
  return at != null && Math.abs(at - m.when) < SAME_MOMENT_SEC
}

/**
 * Hand the own takes due next — this line's, after the pause left before it,
 * or the lines' after this one — to the mixer now, from memory, each timed on
 * the programme's clock to start on its own sample. It is done as soon as a
 * take is in memory, for every line due within DECODE_AHEAD_SEC (as far on as
 * takes are decoded), so neither a late timer nor a busy page nor a tab in
 * the background (whose timers slow down while its audio clock does not) can
 * make one late — nor a long task that swallows a short line whole (stage 3,
 * the freeze rule). Every line ends on the clock, so each line's moment is
 * known: its place in the layout, across lines stepped over. Asked at every
 * line's start, every beat and whenever a clip lands in memory; cheap when it
 * is already handed over. A pause, a jump, a hold, a change of speed or a
 * re-flow lets them go, and they are handed over again from the new place. A
 * take that is not in memory is opened with its line.
 */
function progScheduleNextTake(): void {
  if (timingMode !== "audioFirst" || state.kind !== "playing" || progGate || !progClock) return
  // (Review, Nov 9, finding 5): nothing is timed on the audio clock while the
  // film keeps time (it waits when the film buffers); the next take is cued
  // when its line opens.
  if (progKeeper(progCurrentSlot()) === "film") return
  const ctx = activeContext
  const prog = programme
  const slot = progCurrentSlot()
  const now = progAudioNow()
  if (!ctx || !prog || !slot || now == null) return
  if (progLead?.then === "take" && progLead.cellId === slot.cellId && !progMainEntry(slot.cellId)) {
    // This line's take, at the end of the pause before it.
    const dueSec = slot.startSec + (slot.targetLeadSec ?? 0)
    const dueAt = progAudioAt(dueSec)
    if (dueAt != null) progTakeAhead(slot, dueSec, dueAt)
    return
  }
  // AQU-2501 (review 2, Nov 9): the take never waits for its original (finding
  // 1), so neither drifts.
  const rate = progClock.rate
  let lineAt = progAudioAt(slot.startSec + slot.slotLenSec)
  for (let j = progRunOnNext(progIndex + 1); j >= 0 && lineAt != null && lineAt <= now + DECODE_AHEAD_SEC; j = progRunOnNext(j + 1)) {
    const next = prog.slots[j]
    progTakeAhead(next, next.startSec + (next.targetLeadSec ?? 0), lineAt + (next.targetLeadSec ?? 0) / rate)
    lineAt += next.slotLenSec / rate
  }
}

/**
 * Hand the next own take due over ahead: from memory to the mixer, on its own
 * sample (at 1× only). One memory cannot hold is on a player, which its line
 * cues as it opens (stage 3).
 */
function progTakeAhead(next: ProgrammeSlot, dueSec: number, dueAt: number): void {
  const ctx = activeContext
  const win = next.targetWindow
  if (!ctx || !win || progTakeAfterLine(next)) return
  const cell = ctx.cells.find((c) => c.id === next.cellId)
  const take = cell ? progTargetFor(cell) : null
  if (!cell || !take || progLeftOut.has(progOwnTakeKey(next.cellId, take))) return
  const had = overlayPool.find((e) => e.cellId === next.cellId && !e.layer && !e.ringOut)
  const plan = progOwnPlan(next, take, win.start)
  const sound = memorySoundFor(plan, cell)
  const out = peekOutputContext()
  const when = sound && out && progClock ? dueAt : null
  if (!sound || !out || when == null) return
  if (had) {
    // Already handed over for this moment — or for one the clock has since left.
    // (Fourth browser run, 14-d): the moment is its sample on the audio clock
    // — a change to the lines above moves every line's programme second, and
    // a clip on its sample still is on it; it used to be let go a moment
    // before its first sample, and its line then joined it late.
    if (had.memory?.when == null) return
    if (had.audioId === take.audioId && Math.abs(had.memory.when - when) < SAME_MOMENT_SEC &&
      Math.abs(had.memory.plan.startAtClipSec - win.start) <= 0.001 && Math.abs((had.memory.plan.stopAtClipSec ?? Infinity) - win.end) <= 0.001) {
      had.memory.dueSec = dueSec
      return
    }
    if (!had.memory.voice.pending()) return
    removeOverlayEntry(had)
  }
  // Too late to land on its sample: its line cues it at its moment instead.
  if (when < out.currentTime + SCHEDULE_AHEAD_SEC) return
  const entry: OverlayEntry = {
    cellId: next.cellId,
    slot: RECORDING_SLOT,
    audioId: take.audioId,
    element: null,
    url: null,
    stopAtClipSec: win.end,
  }
  if (progOwnMemoryVoice(entry, plan, sound, win.start, when, dueSec)) overlayPool.push(entry)
}

/** AQU-2501 (stage 2): the whole takes — every line's own, and every take on
 *  another track — due in the next FETCH_AHEAD_SEC, downloaded in order. */
function progFetchAhead(atSec: number, ctx: PlayContext): void {
  const prog = programme
  if (!prog || progIndex < 0) return
  const wanted: { plan: MemoryPlan; cell: CellData; dueSec: number }[] = []
  for (let i = progIndex; i < prog.slots.length && prog.slots[i].startSec <= atSec + FETCH_AHEAD_SEC; i++) {
    const s = prog.slots[i]
    const cell = s.targetWindow ? ctx.cells.find((c) => c.id === s.cellId) : undefined
    const take = cell ? progTargetFor(cell) : null
    if (!cell || !take || !s.targetWindow || progLeftOut.has(progOwnTakeKey(s.cellId, take))) continue
    wanted.push({ plan: progOwnPlan(s, take, s.targetWindow.start), cell, dueSec: s.startSec })
  }
  const { layers } = progLayers
  for (let i = layerIndexAfter(progLayers, atSec - progLayers.maxLenSec); i < layers.length && layers[i].startSec <= atSec + FETCH_AHEAD_SEC; i++) {
    const l = layers[i]
    if (l.tail || l.endSec <= atSec || progLeftOut.has(layerKey(l))) continue
    wanted.push({ plan: layerFire(l, 0), cell: l.cell, dueSec: l.startSec })
  }
  fetchWholeTakesAhead(wanted.sort((a, b) => a.dueSec - b.dueSec), ctx)
}

/** Decode into memory the own takes of the lines due in the next few seconds
 *  (and the one playing, for a pause or a seek back into it). */
function progDecodeOwnTakesAhead(atSec: number): void {
  const ctx = activeContext
  const prog = programme
  if (!ctx || !prog || progIndex < 0 || (progress.rate || 1) !== 1) return
  for (let i = progIndex; i < prog.slots.length && prog.slots[i].startSec <= atSec + DECODE_AHEAD_SEC; i++) {
    const s = prog.slots[i]
    // AQU-2501 (stage 1): a split take too — its pieces from its recording.
    if (!s.targetWindow) continue
    const cell = ctx.cells.find((c) => c.id === s.cellId)
    const take = cell ? progTargetFor(cell) : null
    if (!cell || !take || progLeftOut.has(progOwnTakeKey(s.cellId, take))) continue
    // AQU-2501 (stage 2): the line playing too — no take memory holds is on
    // a player any more, so nothing else fetches it.
    decodeAhead(progOwnPlan(s, take, s.targetWindow.start), cell, ctx, s.startSec)
  }
  // …and always the next take to HEAR, however far on it is laid: lines
  // stepped over bring it in as soon as this line ends.
  const next = progNextTake()
  if (next?.slot.targetWindow && !progLeftOut.has(progOwnTakeKey(next.slot.cellId, next.target))) {
    decodeAhead(progOwnPlan(next.slot, next.target, next.slot.targetWindow.start), next.cell, ctx, next.slot.startSec)
  }
}

/** A dub stopped — at its trim end, its natural end, or because it failed. */
function progOnTargetFinished(entry: OverlayEntry, reason: "ended" | "error", cause?: unknown): void {
  // AQU-2252: a layer ending ends nothing but itself. One that failed is not
  // fired again until the next jump, or it would be re-fetched every beat.
  if (entry.layer) {
    if (reason === "error") {
      progLeftOut.add(overlayPieceKey(entry.cellId, entry.slot, entry.audioId))
      // AQU-2501 (stage 2): known never to come: gone past at once, and said.
      if (timingMode === "audioFirst") progSaySkipped(entry.cellId)
      // AQU-2495 (review, Nov 9): …and one whose file is gone says so on its
      // own clip, as a line's main take does.
      const verdict = classifyTargetFailure(entry.cellId, cause, entry.audioId)
      const applyMark = (v: "missing" | "here" | "other") => {
        if (v === "missing") markClipMissing(entry.cellId, entry.audioId)
      }
      if (typeof verdict === "string") applyMark(verdict)
      else void verdict.then(applyMark)
    }
    return
  }
  // AQU-2501: nor does a take ringing out under the line after its own.
  if (entry.ringOut) return
  const gate = timingMode === "audioFirst" ? progGate : null
  const gateOwns = Boolean(gate && gate.cellId === entry.cellId)
  // Fatal-explicit: the user pressed play on THIS verse and the dub is its
  // only due side — the verdict decides between surfacing and advancing, so
  // it is handled (and marked) in the gate branch below, not here.
  const fatalExplicit = Boolean(gateOwns && gate!.explicit && !gate!.dueSource)
  // Decision 2026-08-05: every other failed dub is CLASSIFIED fire-and-forget
  // (missing vs transient) BEFORE the audioFirst guard, so dubbing-mode
  // overlay 404s badge their chip too — with zero transport change there.
  // The badge may appear a beat after the strike.
  // (Browser re-check, D): the store is asked once for a failure, and every
  // use of the answer shares it (it was asked twice for a take at its line).
  const verdict = reason === "error" ? classifyTargetFailure(entry.cellId, cause, entry.audioId) : null
  if (verdict != null && !fatalExplicit) {
    const applyMark = (v: "missing" | "here" | "other") => {
      if (v === "missing") markClipMissing(entry.cellId, entry.audioId)
    }
    if (typeof verdict === "string") applyMark(verdict)
    else void verdict.then(applyMark)
  }
  if (timingMode !== "audioFirst") return
  // While a gate is pending for this verse, a cued dub can only FAIL here —
  // route to the gate (which starts what's ready) instead of advancing; both
  // its own error path and the gate acting would double-advance.
  if (gate && gateOwns) {
    // (Browser pass, Nov 12): a take whose player fails as its line opens is a
    // failed read, as a failed download is at 1×: not asked for again (it
    // was, as its line opened), and its line holds for it until the patience
    // runs out there — then it is left out, and the line named (the patience,
    // progGateTimeout). Only one known never to come is moved past at once:
    // gone from the store (a 404) — or, the person having chosen this line,
    // surfaced as missing — or (browser-fix review, finding 3) there, and its
    // player still failed: a format the browser refuses, a broken file. (At
    // another speed, with the server failing, every line used to be named
    // within 2 s and the run ended.) The gate-identity check discards a
    // verdict that lost to a seek-away; the patience backstops a hung probe.
    // (Paused, it is struck as before: Play opens its line again and asks.)
    if (!gate.wantPlay) {
      progGateSideFailed(gate, "target")
      return
    }
    const take = activeContext?.cells.find((c) => c.id === entry.cellId)
    const url = take ? progTargetFor(take)?.url : undefined
    if (url) failedUrls.add(url)
    const settle = (v: "missing" | "here" | "other") => {
      if (progGate !== gate || v === "other") return
      if (v === "missing" && fatalExplicit) {
        markClipMissing(entry.cellId, entry.audioId)
        progSurfaceMissing(entry.cellId)
      } else progGateSideFailed(gate, "target")
    }
    if (verdict == null) progGateSideFailed(gate, "target")
    else if (typeof verdict === "string") settle(verdict)
    else void verdict.then(settle)
    return
  }
  // Advancing is a PLAYING-transport act — a dub ending while paused (its last
  // tick delivered just before the pause) must not auto-start the next verse.
  if (state.kind !== "playing") return
  // AQU-2501 (stage 2): a take that failed as it played is gone past at once,
  // as the patience would have — and said, once; and left out until a jump.
  if (reason === "error") {
    progSaySkipped(entry.cellId)
    progLeftOut.add(layerKey(entry))
  }
  const slot = progCurrentSlot()
  if (!slot || slot.cellId !== entry.cellId) return
  // AQU-2501 (stage 3): with the programme's clock every line ends on it —
  // a take that stops short (its player failed, its recording shorter than
  // measured) leaves the rest of its line to the clock, as the timeline draws
  // it, and the next line comes in at its place. The one authority decides now.
  // A take that FAILED is left out (above): its line keeps its time only if
  // something the person can hear is laid in the rest of it — decided now,
  // once (moving on, `progLineKeepsTime`).
  if (progClock) {
    if (reason === "error" && !progLineKeepsTime(slot, progLiveSec(), true, currentAudio?.error == null)) {
      progAdvance(true)
      return
    }
    progCheckBoundary()
    return
  }
  // With none (no Web Audio): the sides clock their lines, as before AQU-2501.
  // Can the original still carry this verse? (Playing, with window left.)
  const sourceCanCarry = Boolean(
    slot.sourceWindow &&
    currentAudio &&
    !currentAudio.paused &&
    !currentAudio.ended &&
    currentAudio.currentTime < slot.sourceWindow.end,
  )
  if (reason === "error" && sourceCanCarry) {
    // Mid-verse dub death (expired stream token, decode fault) with the
    // original still sounding: let the original carry the rest of the verse —
    // with the entry gone, progEffectiveClock already reports "source", so its
    // ticks resume the clock and the window end advances as normal. Advancing
    // HERE would throw away the remaining source audio.
    return
  }
  // FORTIFY: decide by what can actually still SOUND, not by the slot's
  // declared clock. A re-flow can flip clock to "source" (or null) while the
  // source is already spent/quiet — returning on the clock label alone left
  // the transport in a permanent silent "playing" (the trim/delete stalls).
  //
  // AQU-2252: a take on another track can make the line longer than its own
  // take, so the original may have more of the line to play — it carries the
  // rest (its end then decides) — and once neither has, a take on another
  // track still sounding holds the rest of the line (`progLineEnded`).
  // Read off the programme, not the element: the two started together, so
  // the original has more to play only where the line gives it more than the
  // take — which, before another track could lengthen a line, it never did.
  const takeEndIntoSec = (slot.targetLeadSec ?? 0) + slot.targetLenSec
  const sourceHasMore = slot.sourceLenSec - takeEndIntoSec > HOLD_MIN_SEC
  if (sourceCanCarry && (slot.clock !== "target" || sourceHasMore)) return
  const stoppedAt = progTakeStoppedAt(slot, entry, slot.startSec + takeEndIntoSec)
  // AQU-2253 (review 2, Nov 9): a take dying on its way under the film: the
  // rest of its line is crossed with the film, never jumped.
  if (reason === "error" && progCrossRestWithFilm(slot, stoppedAt, false)) return
  progLineEnded(stoppedAt)
}

/**
 * AQU-2252: where on the programme clock a line's own take stopped sounding —
 * its planned end, or short of it when it failed or its clip ran out early.
 * Holding the rest of the line from the planned end would jump the playhead
 * ahead of the takes still sounding on other tracks, and the hold would then
 * end, and cut them off, before they did. Never behind the clock already
 * shown: an element can reset its position on an error.
 */
function progTakeStoppedAt(slot: ProgrammeSlot, entry: OverlayEntry, plannedEndSec: number): number {
  const win = slot.targetWindow
  const heardSec = win && entry.lastClipSec != null
    ? slot.startSec + (slot.targetLeadSec ?? 0) + (entry.lastClipSec - win.start)
    : -Infinity
  return Math.min(plannedEndSec, Math.max(heardSec, progress.currentTime))
}

/** Keep the programme clock in step with a dub that is clocking its verse.
 *  FORTIFY: clamped to the verse's own span — a live head-trim shifts the
 *  window under an unmoved element, and an unclamped mapping let the playhead
 *  jump outside the verse being heard. */
function progTargetTick(entry: OverlayEntry, audio: HTMLAudioElement): void {
  // AQU-2252: a layer never clocks its line — it may not even be its line's.
  if (entry.layer) return
  const slot = progCurrentSlot()
  if (!slot || slot.cellId !== entry.cellId) return
  if (slot.clock !== "target" || !slot.targetWindow) return
  // AQU-2501: the programme's clock, when it has one — not this player's.
  const t = progClock
    ? progLiveSec()
    : slot.startSec + (slot.targetLeadSec ?? 0) + (audio.currentTime - slot.targetWindow.start)
  setProgress({
    currentTime: Math.min(Math.max(t, slot.startSec), slot.startSec + slot.slotLenSec),
  })
}

/** CUE the imported clip for this verse's original — position it, never start
 *  it. FORTIFY: the old autoplay parameter was never passed true, and its dead
 *  branches encoded a way to start the source WITHOUT the readiness gate —
 *  exactly the bug the gate exists to prevent. Starting sides is exclusively
 *  progStartSides' job now. */
/** Opens (or re-seeks) the source side. Returns how it went so the cue path
 *  can distinguish a definitively MISSING clip (decision 2026-08-05) from a
 *  transient failure — the raw 404 sentinel string is never published as
 *  user-facing state anymore. */
async function progOpenSource(cell: CellData, atClipSec: number): Promise<"open" | "missing" | "error"> {
  const ctx = activeContext
  if (!ctx) return "error"
  const src = sourceClipAudioForCell(cell) ?? pickPlayableAudio(cell)
  if (!src) {
    progQuiet(currentAudio)
    return "error"
  }
  // Every verse is a window into the SAME imported file, so after the first
  // one this is just a seek — no element churn at a verse boundary.
  // AQU-2471 (browser pass 2, Nov 9), 7c: …unless it is wired into a mixer
  // whose context has gone to sleep since: then it is made again, below.
  if (currentAudio && currentAttachmentUrl === src.url && !masterInSleepingMixer(currentAudio)) {
    const el = currentAudio
    el.currentTime = atClipSec
    if (!el.paused) progQuiet(el)
    return "open"
  }

  disposeCurrentSourceOnly()
  const seq = ++currentSeq
  let resolved: ResolvedAudioSrc
  try {
    resolved = await resolveAudioSrc(src.url, ctx.projectId, cell.fileId, ctx.session, cell)
  } catch (e) {
    if (seq !== currentSeq) return "error"
    if (isMissingAudioError(e)) return "missing" // the caller decides how to say it
    setState({ kind: "error", message: e instanceof Error ? e.message : String(e), cellId: cell.id })
    return "error"
  }
  if (seq !== currentSeq) {
    if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
    return "error"
  }
  // AQU-2471 (review, Nov 9): a context that is waking is given its moment
  // before the original's player is wired (mixLineElement).
  const wake = mixerWakeWait(resolved.src)
  if (wake) {
    await wake
    if (seq !== currentSeq) {
      if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
      return "error"
    }
  }

  const audio = new Audio(resolved.src)
  currentAudio = audio
  progSourceAudio = audio
  currentUrl = resolved.objectUrl
  currentAttachmentUrl = src.url
  audio.playbackRate = progress.rate
  audio.volume = progress.volume
  setPlayerMuted(audio, sourceElementMuted(audio))
  mixLineElement(audio, cell, currentAttachmentUrl)
  pendingStartSeconds = atClipSec
  progWireSource(audio, cell, ctx, resolved)
  // (Stage 3 review, finding 2): the original's other player is made with it —
  // the two of them for the whole run — and both are first played here, at
  // Play's own moment (`progPrimeOriginal`).
  if (timingMode === "audioFirst") {
    progMakeSpare(resolved.src, cell, ctx)
    progPrimeOriginal()
  }
  return "open"
}

/**
 * The original's player's handlers. AQU-2501 (review 2, Nov 9): the original
 * has two players taking turns (`progSpare`), so each handler acts only while
 * its player is the one playing (`currentAudio`) — never by the open's
 * sequence number, which both share.
 */
function progWireSource(audio: HTMLAudioElement, cell: CellData, ctx: PlayContext, resolved: ResolvedAudioSrc): void {
  const playing = () => audio === currentAudio
  audio.onloadedmetadata = () => {
    // The player made ready for the next line's piece: parked at its start.
    if (!playing()) {
      const spare = progSpare
      if (spare?.el === audio && spare.cellId != null && Number.isFinite(audio.duration)) audio.currentTime = Math.min(spare.clipSec, audio.duration)
      return
    }
    const target = pendingStartSeconds
    pendingStartSeconds = null
    if (target == null) return
    const d = audio.duration
    const at = Number.isFinite(d) ? Math.max(0, Math.min(target, d)) : target
    // (Stage 3 fix review round): already there (a new player, at 0) — no
    // seek, so nothing waits for one to land.
    if (Math.abs(audio.currentTime - at) > SAME_MOMENT_SEC) audio.currentTime = at
  }
  audio.ontimeupdate = () => {
    if (!playing()) return
    const slot = progCurrentSlot()
    if (!slot?.sourceWindow) return
    if (audio.currentTime >= slot.sourceWindow.end) {
      // FORTIFY: same boundary decision as the 60ms authority (which also
      // covers this — the handler just makes an in-between tick land now).
      // (Stage 3): with the clock, the clock ends the line — asked now, as a
      // take's tick asks it; ended there, the original runs straight on into
      // the next line, untouched. Else it goes quiet for the rest of its line.
      if (!progClock && progEffectiveClock(slot) === "source") progLineEnded(slot.startSec + slot.sourceLenSec)
      else {
        if (progClock) {
          progCheckBoundary()
          if (progCurrentSlot() !== slot) return
        }
        // Going quiet for the rest of the verse. Stamp the clock at exactly
        // that moment so it can't sit stale until the dub's next tick.
        if (!progClock) setProgress({ currentTime: slot.startSec + slot.sourceLenSec })
        progQuiet(audio)
      }
      return
    }
    if (progEffectiveClock(slot) === "source") {
      setProgress({ currentTime: progClock ? progLiveSec() : slot.startSec + (audio.currentTime - slot.sourceWindow.start) })
    }
  }
  // AQU-2501 (stage 2): its player stops for want of data (a stream over a
  // slow network) while its line plays: a moment not ready — everything
  // holds there, and its line opens again at that moment once it can play.
  audio.onwaiting = () => {
    // (Stage 2 fix review, finding 9): not one still landing a seek of ours.
    if (!playing() || timingMode !== "audioFirst" || progGate || audio.seeking) return
    const slot = progCurrentSlot()
    if (slot?.sourceWindow && audio.currentTime < slot.sourceWindow.end) progHoldMidLine(progLiveSec())
  }
  audio.onplay = () => {
    if (progPriming.has(audio)) return // primed in a tap: not a start
    const ours = tookOwnPlay(audio)
    if (!playing()) return
    // AQU-2501 (stage 2; round 3, finding 2): a play the queue did not ask for
    // — a headphone or media-key Play, AirPods put back in — while the run is
    // paused is the person's Play: everything carries on together, as from
    // the Play button. (It used to play the original alone, the take from
    // memory silent, and the run sat "playing" at that line's end for ever.)
    if (!ours && timingMode === "audioFirst" && state.kind === "paused") {
      void resumeQueue()
      return
    }
    // CLAIM (2026-09-29): starting the timeline silences a waveform or a chip
    // preview that is sounding — it used to only record itself, and a take
    // playing in an expanded line's Recording tab went on over the timeline.
    claimActiveAudio(coordinatorController)
    // AQU-2501 (review 2, Nov 9): the players of the line come back with it
    // (a system's play, a resume). Never a take from memory, which is timed
    // on the programme's clock and started there (`progStartSides`): started
    // here it sounded at once, ahead of that clock, whenever this event came
    // first.
    for (const e of [...overlayPool]) if (e.element && !e.ringOut) entryPlay(e)
    setState({ kind: "playing", ...progStateCell() })
  }
  audio.onpause = () => {
    if (progPriming.delete(audio)) return // primed in a tap: not a pause
    const ours = tookOwnPause(audio)
    if (!playing()) return
    // AQU-2471 (review, Nov 9): the safe moment to move a direct master into
    // the mixer — this pause, or the one the transport makes between lines.
    // (Review, Nov 27): in it now, it is watched for the context's sleep too.
    if (mixIfAwake(audio)) watchMixerSleep()
    if (ours || audio.ended) return
    // AQU-2501 (review 2, Nov 9), finding 2: a pause the queue did not make —
    // the system's (headphones unplugged, a pause key, an interruption), or
    // another sound claiming the speaker — pauses the whole run, its clock
    // with it, so Play carries on from here. It used to pause the takes and
    // say "paused" while the programme's clock ran on, and Play then joined
    // the line as far on as the pause had lasted.
    progSystemPaused(audio, () => audio === currentAudio)
  }
  audio.onended = () => {
    if (!playing()) return
    const slot = progCurrentSlot()
    if (slot && !progClock && progEffectiveClock(slot) === "source") progLineEnded(slot.startSec + slot.sourceLenSec)
  }
  let triedBlobFallback = false
  audio.onerror = () => {
    if (!playing()) {
      // The player made ready for the next line's piece died: it is made again.
      if (progSpare?.el === audio) progDropSpare()
      return
    }
    // FORTIFY: the dubbing master retries a failed streaming src once via the
    // full-bytes blob path (expired stream token after a long pause, transient
    // network) — the audio-first source deserves the same self-heal instead of
    // silently losing its side for the rest of the session.
    if (resolved.streaming && resolved.frontier && !triedBlobFallback) {
      triedBlobFallback = true
      void (async () => {
        try {
          const url = await fetchFullBlobUrl(
            resolved.frontier!, ctx.projectId, cell.fileId, ctx.session, resolved.swapped,
          )
          if (!playing()) {
            URL.revokeObjectURL(url)
            return
          }
          if (currentUrl) URL.revokeObjectURL(currentUrl)
          currentUrl = url
          progDropSpare() // it streams the same dead URL
          audio.src = url
          // Re-position at the verse's cue point; if the transport is playing
          // (the gate opened without us), rejoin.
          const slot = progCurrentSlot()
          pendingStartSeconds = slot?.sourceWindow
            ? Math.min(Math.max(slot.sourceWindow.start, slot.sourceWindow.start + (progress.currentTime - slot.startSec)), slot.sourceWindow.end)
            : 0
          if (state.kind === "playing") void playOwn(audio).catch(progStartRefused)
        } catch {
          if (!playing()) return
          const slot = progCurrentSlot()
          if (slot && !progTargetEntry()) progAdvance(true)
        }
      })()
      return
    }
    // The original can't be loaded — let the dub carry the verse if it can.
    const slot = progCurrentSlot()
    if (slot && !progTargetEntry()) progAdvance(true)
  }
}

/**
 * AQU-2501 (review 2, Nov 9), finding 2: a player of the run was paused by
 * something other than the queue. Looked at a task later: a stream that
 * dies can send `pause` just before `error`, and that is a failure (its own
 * handler deals with it), not a pause. Otherwise the whole run pauses.
 */
function progSystemPaused(el: HTMLAudioElement, stillOurs: () => boolean): void {
  setTimeout(() => {
    if (!stillOurs() || !el.paused || el.ended || el.error != null) return
    if (timingMode === "audioFirst" && (state.kind === "playing" || state.kind === "loading")) pauseQueue()
  }, 0)
}

/** A player of the original let go: its handlers off, never heard again.
 *  (Its URL is the file's, `currentUrl`, revoked with the file's players.) */
function progLetGoSourceEl(el: HTMLAudioElement): void {
  el.onwaiting = null
  el.onended = null
  el.onerror = null
  el.ontimeupdate = null
  el.onloadedmetadata = null
  el.onplay = null
  el.onplaying = null
  el.onpause = null
  el.pause()
  el.src = ""
}

/** Tear down just the source element — the dub pool belongs to the verse. */
function disposeCurrentSourceOnly(): void {
  progDropSpare() // AQU-2501 (review 2, Nov 9): the original's other player too
  if (currentAudio) {
    progLetGoSourceEl(currentAudio)
    currentAudio = null
  }
  if (currentUrl) {
    URL.revokeObjectURL(currentUrl)
    currentUrl = null
  }
  currentAttachmentUrl = null
  pendingStartSeconds = null
}

/**
 * Play a verse from `atProgrammeSec` (its start when null). Both sides begin
 * together at the same point in the verse; a side whose audio has already run
 * out by then simply doesn't sound.
 */
async function progPlaySlot(
  index: number,
  atProgrammeSec: number | null,
  autoplay: boolean,
  explicit = false,
  seamless = false,
): Promise<void> {
  const ctx = activeContext
  const prog = programme
  if (!ctx || !prog) return
  const slot = prog.slots[index]
  if (!slot) {
    progFinish()
    return
  }
  const cell = ctx.cells.find((c) => c.id === slot.cellId)
  if (!cell) {
    progFinish()
    return
  }

  // Pre-merge round: during continuous playback the original is never sought.
  // (Stage 3 fix review, findings 4 and 11): one condition for each of its two
  // players, in place of three tolerances. Where this line's window follows
  // straight on from the one playing (`progPiecesRunOn`), the player playing
  // it runs straight on — it is playing this line's sound, where the clock
  // is, however late the line change was noticed — and lands where it is;
  // (stage 3 fix review 2, finding 1) while it is within PLAYER_LATE_SEC of
  // the clock (a player started late, not one that fell behind without saying
  // so: that one is cued where the clock is, like any late original).
  // Otherwise the other player, sought to this window while the line before
  // played, takes over — (browser re-check, Nov 12, A) at every line change,
  // however late it was noticed: it starts where the line is heard from
  // (below), and is never waited for, so nothing holds; it comes in its start
  // delay (and a seek on bytes it has) behind its take. (Real timers notice a
  // line change late often enough — 236 ms on a fresh page — that cueing the
  // playing player then held the run for its seek, cutting into the take just
  // starting; it was done for lines more than 0.12 s late until now.) A skip,
  // a seek or a resume always cues, and a hold waits for its seek.
  const clockAtOpen = seamless ? progClockSec() : null
  const advancing = seamless && autoplay && atProgrammeSec == null
  const before = progCurrentSlot()
  const runsOn = advancing && before != null && progPiecesRunOn(before, slot) &&
    currentAudio != null && !currentAudio.ended && currentAudio.error == null &&
    sourceClipAudioForCell(cell)?.url === currentAttachmentUrl &&
    (clockAtOpen == null || Math.abs(slot.sourceWindow!.start + (clockAtOpen - slot.startSec) - currentAudio.currentTime) <= PLAYER_LATE_SEC)
  // (Review of 705fc7ab6, Nov 13): moving on from a line that has gone (no
  // line before: `progOpenInsteadOf`), the player playing it is free, and
  // where the other one was not sought here it is sought here now and taken
  // the same way — so the take never waits for its original at a move-on.
  const spareTaken = !runsOn && advancing && (progTakeSpare(slot) || (before == null && progSeekSourceHere(slot, cell)))
  const seamlessSrc = spareTaken || runsOn
  // Running on, it lands where it is: the sound already heard past the seam.
  const runOnSec = runsOn ? Math.max(0, currentAudio!.currentTime - slot.sourceWindow!.start) : 0

  progIndex = index
  progStartEndStop() // idempotent; killed on finish/stop
  // The overshoot a seamless advance accepts (audio already heard past the
  // boundary) becomes the landing offset, so progress stays continuous and
  // monotonic across the seam — and it doubles as the dub's join offset.
  const opened = seamlessSrc
    ? slot.startSec + Math.min(runOnSec, Math.max(0, slot.slotLenSec - 0.001))
    : Math.max(
        slot.startSec,
        Math.min(atProgrammeSec ?? slot.startSec, slot.startSec + slot.slotLenSec - 0.001),
      )
  // AQU-2501 (stage 3), the freeze rule: a line the clock reached a moment ago
  // (a line change noticed late) opens where the clock is — (browser re-check,
  // A) with the original's other player taken as with none; only an original
  // running straight on lands where it is. A line opened within the timer
  // slack is on time: it opens at its start. (Re-check review, finding 1): a
  // line that has to HOLD — its own take not ready to start where the clock
  // is — opens at its start: nothing sounds while it holds, so its take is not
  // started that far in (40 ms late cut 38 ms of it), and everything carries
  // on together from the line's moment, as the hold says.
  const lateSec = clockAtOpen != null ? (clockAtOpen - slot.startSec) / (progress.rate || 1) : 0
  const clockNow = seamless && !runsOn && lateSec > TIMER_SLACK_SEC ? clockAtOpen : null
  const lateAt = clockNow != null ? Math.max(opened, Math.min(clockNow, slot.startSec + slot.slotLenSec - 0.001)) : opened
  const at = lateAt > opened && !progOwnTakeReadyAt(slot, cell, lateAt) ? opened : lateAt
  const into = at - slot.startSec
  // AQU-2204: a pause someone left before the take. Until it is over the take
  // isn't due; progArmLead waits it out and brings the take in at its start.
  const leadSec = slot.targetLeadSec ?? 0
  // AQU-2432: a take that starts at its line's end sounds wholly under the
  // lines after it — its line is the pause before it, held to its end.
  const takeHere = Boolean(slot.targetWindow) && !progTakeAfterLine(slot)
  const leadAhead = Boolean(takeHere && leadSec > 0 && into < leadSec - 0.001)
  const intoTake = Math.max(0, into - leadSec)

  // A newer slot open orphans any pending gate (and its timeout — a stale
  // 6s timer must never fire into this verse's cue).
  progClearGate()
  progClearLead()
  // The dub side rides the overlay pool, so the speaker buttons, rate and
  // volume keep applying to it exactly as they do in dubbing mode.
  // AQU-2252: the line's own take only. A layer is not the line's: one still
  // ringing from the line before rings on into this one, and the sync below
  // decides what else sounds (a jump has already purged them).
  // AQU-2501: …but this line's own take, handed to the mixer ahead for its
  // moment, is kept for progCueTarget to adopt; and the take before, ringing
  // out its last moment under this line, plays it out.
  const target = slot.targetWindow ? progTargetFor(cell) : null
  // (Review 2, Nov 9, finding 1): …kept whether or not its original is cued
  // again here: the take never waits for its original, which was started
  // early for this moment on its own player.
  for (const e of [...overlayPool]) {
    if (e.layer || (seamless && e.ringOut)) continue
    if (e.cellId === slot.cellId && target && progAheadFits(e, slot, target)) continue
    // (Stage 3): …and, the clock carrying on, a later line's take handed over
    // ahead for its own moment, still to start.
    if (seamless && e.cellId !== slot.cellId && e.memory?.voice.pending() && progAheadFitsItsLine(e)) continue
    removeOverlayEntry(e)
  }
  pendingDubs = []
  pendingEarlyDubs = [] // belt-and-braces: dubbing-only state, dead in audio-first

  // (Stage 2 fix review, finding 2): a take left out of the run is not cued,
  // nor held for, again until a jump.
  const leftOut = Boolean(target && progLeftOut.has(progOwnTakeKey(slot.cellId, target)))
  const dubDue = Boolean(takeHere && target && !leadAhead && into < leadSec + slot.targetLenSec && !leftOut)
  const sourceDue = Boolean(slot.sourceWindow && into < slot.sourceLenSec)

  // Park the clock at the landing position. Under a gate this is where the
  // playhead honestly WAITS (state "loading" — no rAF extrapolation) instead
  // of running ahead and snapping back when the dub's first tick lands.
  setProgress({ currentTime: at, duration: progEndSec(prog) })
  ctx.onCellChange?.(progStateCell().cellIndex, slot.cellId)

  if (!autoplay) {
    // Cue paused: position both sides, no gate. Resume re-enters via
    // resumeQueue (which replays the pool + a still-windowed source) —
    // remember whether the USER chose this verse so that re-entry keeps the
    // explicit flag a gate would have carried.
    progClock = null // AQU-2501: cued, not running
    progCuedExplicit = explicit
    // (Browser pass, Nov 12): the line's take is not cued here. Cued paused —
    // often as the page opens, before there is any audio context to decode
    // it into — it was given a player, and Play then started that player, so
    // the first take after a reload was played on a player, late and over the
    // take after it. Play opens the line through its gate, which plays the
    // take from memory, holding until it is ready (decoded ahead meanwhile,
    // below, when there is a context to decode into).
    if (sourceDue && slot.sourceWindow) {
      await progOpenSource(cell, slot.sourceWindow.start + into)
    } else {
      progQuiet(currentAudio)
    }
    setState({ kind: "paused", ...progStateCell() })
    progLayersSync(at)
    progPrepareCuedTake()
    return
  }
  // A live start consumes any remembered cue-explicitness — this call's own
  // `explicit` (already in hand) is the truth from here on.
  progCuedExplicit = false
  // AQU-2501 (stage 2): the app's one audio context, opened now if nothing
  // has opened it yet (Play is a tap; never while the microphone is held), so
  // the first take is waited for in memory, not given a player for want of one.
  if (!peekOutputContext() && !micIsHeld()) getOutputContext()

  // AQU-2266: what sounds here on other tracks and is not in memory yet. While
  // there is any, no silence below is entered: the line waits at the gate, as
  // for any side. (Entered without it, the sync found the take missing, held
  // mid-line, opened the line again here, and so on without end: a jump into a
  // LangQuest version's second card, into the pause before a take with music
  // under it, or into a take still ringing on.)
  const layerNeeds = progLayerNeeds(at, ctx)
  const silenceReady = layerNeeds.length === 0
  if (leadAhead && !sourceDue && silenceReady) {
    // AQU-2204: nothing sounds during the pause — hold the clock in silence
    // for it, then the take comes in.
    progQuiet(currentAudio)
    progEnsureClock(at) // AQU-2501
    setState({ kind: "playing", ...progStateCell() })
    progArmLead(slot, at, explicit)
    progLayersSync(at)
    progPrepareAhead() // AQU-2501: the take after the pause, on its sample
    return
  }
  if (progPlaysThroughSilence(slot) && silenceReady) {
    // AQU-2251: a verse with nothing to hear, and the person wants it played
    // through: it is the verse playing, the clock runs across it in silence,
    // and the next verse follows at its end. Its take-to-come is stocked now.
    progQuiet(currentAudio)
    progEnsureClock(at) // AQU-2501
    setState({ kind: "playing", ...progStateCell() })
    // AQU-2253 (review, Nov 9): …on the film's own clock where the film is
    // what plays (Sam, Nov 9: a line it plays behind with nothing of its
    // own), to the line's end or the film's.
    if (progFilmIsClockAt(at)) {
      const lineEnd = slot.startSec + slot.slotLenSec
      progArmFilmClock(slot, at, explicit, "next", Math.min(lineEnd, progFilmCoverSec - FILM_END_GUARD_SEC), null)
    } else {
      progArmLead(slot, at, explicit, "next")
    }
    progLayersSync(at)
    progPrepareAhead() // AQU-2501
    return
  }
  if (!dubDue && !sourceDue) {
    progQuiet(currentAudio)
    // AQU-2252: …but a layer sounds here — hold the line in silence under it.
    // AQU-2432: or the line's own take comes in at its end.
    const keepsTime = progLineKeepsTime(slot, at, leftOut)
    if (keepsTime && silenceReady) {
      progEnsureClock(at) // AQU-2501
      setState({ kind: "playing", ...progStateCell() })
      progHoldLine(slot, at, explicit)
      progLayersSync(at)
      progPrepareAhead() // AQU-2501
      return
    }
    if (!keepsTime) {
      // Nothing in this verse can sound from here (both sides already spent,
      // or neither loadable) — don't sit in silence.
      // AQU-2253 (review 2, Nov 9): …but under the film the film plays there.
      if (progCrossRestWithFilm(slot, at, explicit)) return
      progAdvance(true)
      return
    }
  }

  // The readiness gate: cue every due side, start them TOGETHER when the
  // last one reports ready. Sides made ready ahead report synchronously, so
  // a warm boundary starts in the same tick with no loading flicker.
  const gate: ProgGate = {
    token: ++progGateSeq,
    cellId: slot.cellId,
    into,
    wantPlay: true,
    timer: null,
    pending: new Set(),
    dueSource: sourceDue,
    dueTarget: dubDue,
    explicit,
    // AQU-2501 (stage 2): the audio clock running, and the takes on other
    // tracks due here in memory — asked for once its own take is.
    needs: [progClockNeed(slot.cellId), ...layerNeeds].filter((n): n is HoldNeed => n != null),
    since: performance.now(),
    ...(leadAhead ? { lead: true as const } : {}),
    ...(leadAhead && !sourceDue ? { silentLead: true as const } : {}),
    ...(spareTaken ? { spare: true as const } : {}),
  }
  if (dubDue) gate.pending.add("target")
  // A seamless source is NOT pending — the element is already in position
  // (playing or parked). It stays `dueSource` so progStartSides' bare play()
  // is the wake, and strike bookkeeping stays coherent for dub-only gates.
  if (sourceDue && !seamlessSrc) gate.pending.add("source")
  progGate = gate
  publishHeld()

  // (Re-check review, finding 1): a line opened at its start while the clock
  // is past it holds there first, so everything carries on together from its
  // moment — its take from its first sample, the clock from the line's start.
  const heldAtStart = at < lateAt
  if (heldAtStart) progHoldAll(at, gate)
  if (dubDue && target) progCueTarget(slot, cell, target, intoTake, gate)
  for (const n of [...gate.needs]) n.want?.(true)
  if (sourceDue && slot.sourceWindow) {
    // Seamless: never progCueSource — progOpenSource's same-clip branch is an
    // unconditional seek (backward by the overshoot: an audible replay) plus
    // a pause of the still-playing element. Those two lines ARE the jump.
    if (!seamlessSrc) progCueSource(cell, slot.sourceWindow.start + into, gate)
  } else {
    progQuiet(currentAudio)
  }

  // Everything already in position/ready (a seamless source with no dub, the
  // take handed over ahead, or its player made ready during the line before) → start
  // now, in the same tick, with no "loading" flicker.
  progGateRecheck(gate)
  if (progGate !== gate) return
  // AQU-2501 (stage 2): not ready — THE HOLD. What already sounds (the takes
  // on other tracks running on into this line, the original running straight
  // on, a take ringing out) is paused there, on this line's very moment, and
  // starts again with it; Play pressed waits the same way before any sound.
  if (!heldAtStart) progHoldAll(at, gate)
  // …and what comes after it is fetched meanwhile, so the next hold is rarer.
  progStockLayers(at)
  progGateWaits(gate, Math.max(0, lateSec))
}

/**
 * AQU-2501 (re-check review, finding 1): can this line's own take start at
 * programme second `atSec` without waiting — handed to the mixer ahead for
 * its moment, in memory, or on its made-ready player that need not seek —
 * or is nothing of it due there? (False: the line holds for it.) A player
 * that must be sought there waits for its seek, so its line holds and opens
 * at its start too: the run then carries on from that line's moment, every
 * later line that much later, as after any hold.
 */
function progOwnTakeReadyAt(slot: ProgrammeSlot, cell: CellData, atSec: number): boolean {
  const win = slot.targetWindow
  const target = win ? progTargetFor(cell) : null
  if (!win || !target || progTakeAfterLine(slot)) return true
  const intoTake = atSec - slot.startSec - (slot.targetLeadSec ?? 0)
  if (intoTake < 0 || intoTake >= slot.targetLenSec || progLeftOut.has(progOwnTakeKey(slot.cellId, target))) return true
  const prior = progMainEntry(slot.cellId)
  if (prior && progAheadFits(prior, slot, target)) return true
  if (memorySoundFor(progOwnPlan(slot, target, win.start + intoTake), cell) && memoryPlaybackReady()) return true
  const el = progReady?.el
  return Boolean(
    el && el.error == null && el.readyState >= 3 && progReadyFits(progReady!, slot, target) &&
    Math.abs(el.currentTime - (win.start + intoTake)) / (progress.rate || 1) <= ADOPT_SEEK_SLOP_SEC,
  )
}

/**
 * AQU-2501 (stage 2): hold everything at programme second `atSec`, for
 * `gate`: whatever sounds is paused through the Pause button's own path, the
 * takes in memory on the very sample of the audio clock that second is, so
 * they all carry on together, from that place, when the gate opens. The
 * gate's own take, handed to the mixer ahead for this moment, is kept, cued.
 */
function progHoldAll(atSec: number, gate: ProgGate): void {
  const audioAt = progAudioAt(atSec)
  const own = progMainEntry(gate.cellId)
  if (own?.memory?.when != null) {
    own.memory.voice.pause(own.memory.voice.pending() ? undefined : audioAt ?? undefined)
    own.memory.when = undefined
  }
  progPauseEverything(audioAt, true)
  setProgress({ currentTime: atSec })
  // (Stage 2 review, finding 4): the original running on into this line (its
  // pieces touch) or under a take's pause is sought to the hold's own place,
  // and waited for like any side: it carries on from there, in step with its
  // take, rather than from where its player had got to — a start delay behind,
  // plus however late the hold was noticed, which each hold added to again.
  // The hold pays for a start anyway, so the seek costs nothing audible.
  // (Already exactly there — parked on its place — it is left alone: during
  // continuous playback the original is never sought for nothing.)
  const slot = programme?.byCellId.get(gate.cellId)
  const cell = activeContext?.cells.find((c) => c.id === gate.cellId)
  const into = slot ? atSec - slot.startSec : 0
  const place = slot?.sourceWindow ? slot.sourceWindow.start + into : null
  if (
    place != null && cell && currentAudio && gate.dueSource && !gate.pending.has("source") &&
    into < slot!.sourceLenSec && currentAudio.currentTime !== place
  ) {
    gate.pending.add("source")
    progCueSource(cell, place, gate)
  }
}

/**
 * AQU-2501 (stage 2): a moment MID-LINE that is not ready — a take on another
 * track due there and not in memory, a window of a long take still on its way
 * (`onstarved`), the original's player stalling, the audio clock stopping.
 * Everything is paused on that very moment, and the line is opened again
 * there, through a gate like any other: its take from memory at that place,
 * its original sought to it, and what was not ready waited for.
 */
function progHoldMidLine(sec: number): void {
  if (timingMode !== "audioFirst" || state.kind !== "playing" || progGate || progIndex < 0) return
  const slot = progCurrentSlot()
  if (!slot) return
  const at = Math.max(slot.startSec, Math.min(sec, slot.startSec + slot.slotLenSec - 0.001))
  progPauseEverything(progAudioAt(at), true)
  void progPlaySlot(progIndex, at, true, false)
}

/** Programme second a take in the pool is at when it reaches clip second
 *  `clipSec`: a layer by its own place; a line's own take (or its tail) by
 *  its line's. Null when it is placed nowhere now. */
function progSecOfClip(entry: OverlayEntry, clipSec: number): number | null {
  const plan = entry.memory?.plan
  if (entry.layer && plan?.layer) return plan.layer.startSec + (clipSec - plan.layer.clipStartSec)
  const slot = programme?.byCellId.get(entry.cellId)
  if (!slot?.targetWindow) return null
  return slot.startSec + (slot.targetLeadSec ?? 0) + (clipSec - slot.targetWindow.start)
}

/** A take in memory, following the recordings: what it plays next not here
 *  by its moment is a hold there. */
function progHoldWhenStarved(entry: OverlayEntry, voice: MemoryVoice): void {
  if (timingMode !== "audioFirst") return
  voice.onstarved = (clipSec) => {
    if (entry.memory?.voice !== voice || !overlayPool.includes(entry)) return
    const sec = progSecOfClip(entry, clipSec)
    if (sec != null) progHoldMidLine(sec)
  }
}

/**
 * Pause everything the run sounds — the Pause button's path, and the hold's.
 * `audioAt`: the moment of the audio clock it is all paused on (now when
 * absent). What was handed to the mixer ahead, or rings out, goes (a hold
 * lets a player ring out, and the original's player play out the line
 * before); the clock stops.
 */
function progPauseEverything(audioAt: number | null, hold = false): void {
  progClearLayerTimer()
  progDropAhead(hold)
  progClock = null
  progClearLead()
  progQuiet(currentAudio)
  // A hold leaves a take on a player ringing out its last moment to its end.
  for (const e of [...overlayPool]) if (!(hold && e.ringOut)) entryPause(e, audioAt ?? undefined)
}

/** Seek on the PROGRAMME clock. Re-opens the landing verse from that point. */
// A seek/click is a user-chosen target (AQU-660 parity) — a missing clip
// there surfaces its state instead of being skipped, hence explicit=true.
function progSeekTo(sec: number, wantPlay: boolean, explicit = true): void {
  const prog = programme
  if (!prog) return
  progLayersPurge() // AQU-2252: a jump
  // Sam, Nov 27: a milestone laid out from its window's start has nothing
  // before it; a seek there (a start from 0:00) begins its first line.
  const firstStart = prog.slots[0]?.startSec ?? 0
  const at = Math.max(0, sec, programmeOriginSec > 0 ? Math.min(firstStart, programmeOriginSec) : 0)
  const slot = slotAtProgrammeSec(prog, at)
  if (!slot) {
    // AQU-2252: past the last line, into a layer that plays on there.
    if (progEnterTail(at, wantPlay, explicit)) return
    // Past the end — land on the last verse's FINAL moment rather than
    // nowhere. FORTIFY: this used to pass the verse's START, so dragging the
    // scrubber to the far right replayed the whole last verse.
    const last = progPrevPlayable(prog.slots.length - 1)
    if (last < 0) return
    const s = prog.slots[last]
    void progPlaySlot(last, s.startSec + Math.max(0, s.slotLenSec - 0.001), wantPlay, explicit)
    return
  }
  void progPlaySlot(prog.slots.indexOf(slot), at, wantPlay, explicit)
}

/**
 * SUB-53: tell the queue which job this project is for. Called from the
 * workspace whenever the project's mode resolves or changes. A flip changes
 * what every position MEANS — file seconds vs programme seconds — so the
 * transport stops rather than carry a stale clock across.
 */
export function setQueueTimingMode(mode: AudioTimingMode): void {
  if (timingMode === mode) return
  timingMode = mode
  // AQU-2253: a picture (or the built-in clock) already driving the dubs keeps
  // its context. The workspace starts that driver in the same commit that
  // reports the flip — a file with a film switching to Follows source — and
  // dropping the context here left the film playing with every take silent.
  const driven = externalDubs ? activeContext : null
  stopQueue()
  if (driven && externalDubs) {
    activeContext = driven
    externalDubs.restock = true
  }
}

export function getQueueTimingMode(): AudioTimingMode {
  return timingMode
}

// ── AQU-1758: playback that ran off the end of its lines ────────────────────
//
// Not a stop and not a pause: the last line played out and there was nothing
// after it. A book's timeline holds every chapter, and so does the run it
// starts, so a run that ends here has played to the end of the book. A run
// of one chapter is the only kind the workspace carries on into the next
// chapter (lib/timeline/chapter-pick `carryPlayAllOn`). Listeners are told
// after the queue has gone idle, so starting a new run from one is safe.
/** How a run ran out: `playing` false when it was paused, and its lines that
 *  were left all went (AQU-2503) — Play all then carries on paused. */
export interface RanOut { playing: boolean }

const ranOutListeners = new Set<(ctx: PlayContext, run: RanOut) => void>()

/** Hear when a run plays to the end of its lines. Returns the unsubscribe. */
export function onQueueRanOut(listener: (ctx: PlayContext, run: RanOut) => void): () => void {
  ranOutListeners.add(listener)
  return () => { ranOutListeners.delete(listener) }
}

function notifyRanOut(ctx: PlayContext | null, playing = true): void {
  if (!ctx) return
  for (const listener of [...ranOutListeners]) listener(ctx, { playing })
}

// ── Public API ──────────────────────────────────────────────────────────────

export interface PlayContext {
  cells: CellData[]
  projectId: string
  session: FrontierSession
  /** Called when a cell starts playing — useful for scrolling into view. */
  onCellChange?: (cellIndex: number, cellId: string) => void
  /** FORTIFY: a deliberate subset of the file's lines — Play selected
   *  (AQU-2123), a range or one line. The run plays those lines and only
   *  those: the bar's keep-cells-fresh effect must NOT swap the full file list
   *  in, or the run marches on through the file; the workspace does not carry
   *  it on into the next chapter; and following the source it seeks past what
   *  lies between two chosen lines, at the exact end of each part (AQU-2579).
   *  Its lines are still kept fresh, each chosen line's copy taken from the
   *  strip, and a line gone from its file (hidden or removed) still leaves
   *  it, as from any run (AQU-2503). */
  snapshot?: boolean
  /**
   * Sam, Nov 12 (question 44): a run of chosen lines over their file's list,
   * following the recordings ("Play selected" on a file with a linked film).
   * `cells` is the file's list as Play plays it, so the run's clock is the
   * file's and the film follows it, shown and heard, as under Play all. It
   * plays only these lines, stepping over the others (the playhead and the
   * film jump between chosen lines that are not next to each other), and
   * stops at the end of the last one: no run on to the film's end, and Play
   * all does not go on into the next chapter. It starts at its first chosen
   * stop in the order it plays them, whatever start it is handed.
   */
  only?: ReadonlySet<string>
  /**
   * Question 151: the file's lines, for a run of only some of them (Play
   * selected's snapshot run). Following the recordings, a line with nothing to
   * hear lasts its stand-in length, from its words at a reading pace learned
   * from the recorded lines: learned from these, the file's, so it lasts as
   * long as the timeline draws it, whatever else is chosen. Absent, `cells`.
   */
  paceLines?: readonly CellData[]
}

let activeContext: PlayContext | null = null

/**
 * AQU-2503: THE LINES A RUN WAS HANDED — by whatever started it, or the bottom
 * strip keeping them fresh (`updateQueueCells`) — before the ones gone from
 * their file are taken out (`linesNow`). A line hidden while the run goes is
 * still here, so it is heard again if it is shown again before Play reaches
 * it, in any view.
 */
let handedCells: CellData[] = []

/** Whether a line is gone from its file now: hidden, or removed. `fileId` is
 *  absent when the queue cannot tell which file the line is in. */
export type LineGone = (line: { id: string; fileId?: string | null }) => boolean

/** Published by the workspace (`setQueueLinesGone`). */
let lineGone: LineGone = () => false

/** The run's lines `lineGone` called gone when it was last published: the
 *  answer a line of a file the workspace no longer holds keeps. */
let goneWhenLastTold: ReadonlySet<string> = new Set()

/**
 * Sam, Dec 7 ("Play through" off): counts every deliberate move of playback
 * (a start, a seek, Next or Previous, a stop). Play running on by itself from
 * one line into the next never changes it, so a reader that sees the playing
 * line move into another chapter with the count unchanged knows Play ran on
 * into it, and was not sent there.
 */
let jumpSerial = 0
export function getQueueJumpSerial(): number { return jumpSerial }

/** Returns the next cell index (>= startIndex) that has playable audio. */
function findNextPlayable(cells: CellData[], startIndex: number): number {
  for (let i = startIndex; i < cells.length; i++) {
    if (masterAudioForCell(cells[i])) return i
  }
  return -1
}

function findPrevPlayable(cells: CellData[], startIndex: number): number {
  for (let i = startIndex; i >= 0; i--) {
    if (masterAudioForCell(cells[i])) return i
  }
  return -1
}

/**
 * The [start, end) window (seconds, on the CLIP's clock) the queue must play
 * for a cell, or null to play the whole attachment.
 *
 * Media segments (`medium: "media"`) share one imported clip across N cells,
 * each windowed by startTime/endTime — ignoring the window plays the full file
 * once per cell. Text cells' startTime/endTime are subtitle timings on the
 * video timeline, NOT offsets into their own recording, so they get no window.
 */
/**
 * What the master plays of the clip it opens for a cell, on that clip's clock.
 * `take` marks a line's own take rather than a section of a shared recording.
 */
export interface MasterWindow {
  start: number
  end: number
  /** Stretches inside the window that do not play: a split take's gaps. */
  gaps?: readonly { start: number; end: number }[]
  take?: true
}

/**
 * The part of its clip the master plays for a cell. A media section's window
 * when it has one (trimWindowForCell); otherwise, when the master is the line's
 * own take, that take's kept part — its trim, or a split take's pieces — the
 * same part the line's card, the Recording tab and the recorder play
 * (takePlayWindow). Without this the bottom bar played a trimmed take whole.
 * Null = the whole clip.
 */
export function masterWindowForCell(cell: CellData): MasterWindow | null {
  const section = trimWindowForCell(cell)
  if (section) return section
  if (queueClockIsFileTime(cell)) return null
  const take = masterAudioForCell(cell)
  if (!take) return null
  const kept = takePlayWindow(cell.attachments, take.audioId)
  if (!kept) return null
  return {
    start: kept.start ?? 0,
    end: kept.end ?? Number.POSITIVE_INFINITY,
    ...(kept.gaps && kept.gaps.length > 0 ? { gaps: kept.gaps } : {}),
    take: true,
  }
}

/** Where a second inside a gap resumes: the gap's end. Null outside every gap. */
function pastTakeGap(gaps: MasterWindow["gaps"], sec: number): number | null {
  for (const g of gaps ?? []) if (sec >= g.start && sec < g.end - 0.005) return g.end
  return null
}

export function trimWindowForCell(cell: CellData): { start: number; end: number } | null {
  if (cell.medium !== "media") return null
  // SUB-29/round 5: the window addresses the SHARED IMPORTED CLIP. A take
  // (cellId-seeded audioId) is its own short clip whose clock has nothing to
  // do with the file timeline — but since the master element now plays the
  // source clip even when a take is selected, the window only steps aside for
  // take-ONLY sections (no source clip attachment left to window).
  if (
    cell.selectedAudioId &&
    audioIdSeededWith(cell.selectedAudioId, cell.id) &&
    !sourceClipAudioForCell(cell)
  ) return null
  const { startTime, endTime } = cell
  if (typeof startTime !== "number" || typeof endTime !== "number") return null
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) return null
  if (endTime <= startTime) return null
  return { start: startTime, end: endTime }
}

// ── AQU-646: pure planners (exported for tests) ─────────────────────────────

/** Seamless-advance rewind tolerance: a next window starting slightly before
 *  the current position plays straight on; a genuinely overlapping
 *  diarization turn rewinds to its start. Must exceed the ~250ms timeupdate
 *  tick, or plain overshoot at a boundary would stutter-rewind. */
const REWIND_EPSILON_SEC = 0.35

export type SeekPlan =
  | { kind: "none" }
  | { kind: "element"; index: number; seconds: number }
  | { kind: "seamless"; index: number; seconds: number }
  | { kind: "open"; index: number; seconds: number }

export type AdvancePlan =
  | { kind: "stop" }
  | { kind: "seamless"; index: number; seekTo?: number }
  | { kind: "open"; index: number }

/**
 * Index of the media cell owning file-time `seconds`: the first playable media
 * cell whose window END is past it — [start, end), so a shared tiled boundary
 * belongs to the LATER cell, and on legacy gap-y files a gap resolves to the
 * FOLLOWING cell. -1 when past the last window (or no windowed cells).
 */
export function findCellAtTime(cells: CellData[], seconds: number): number {
  for (let i = 0; i < cells.length; i++) {
    if (!masterAudioForCell(cells[i])) continue
    const w = trimWindowForCell(cells[i])
    if (!w) continue
    if (seconds < w.end) return i
  }
  return -1
}

/** How to reach file-time `seconds` from the current cell/clip. */
export function planSeek(
  cells: CellData[],
  currentIdx: number,
  attachmentUrl: string | null,
  seconds: number,
): SeekPlan {
  const target = findCellAtTime(cells, seconds)
  if (target < 0) {
    // No media window owns this time — a non-media current take can still
    // seek its own element (today's seekQueue semantics).
    const cur = cells[currentIdx]
    if (cur && masterAudioForCell(cur) && !trimWindowForCell(cur)) {
      // …inside the part of its take that plays.
      const kept = masterWindowForCell(cur)
      return { kind: "element", index: currentIdx, seconds: kept ? Math.min(Math.max(seconds, kept.start), kept.end) : seconds }
    }
    return { kind: "none" }
  }
  if (target === currentIdx) return { kind: "element", index: target, seconds }
  const targetUrl = masterAudioForCell(cells[target])?.url
  const sameClip = attachmentUrl != null && targetUrl === attachmentUrl
  return sameClip
    ? { kind: "seamless", index: target, seconds }
    : { kind: "open", index: target, seconds }
}

/**
 * What to do when the current cell's window ends (or the clip ends). Same
 * shared clip → adopt the next cell in place and keep playing (skipping any
 * windows the ~250ms timeupdate overshoot already passed); different clip →
 * open it; nothing left → stop. On legacy gap-y files the next window starts
 * ahead of the current position — no seek is planned, so the gap audio simply
 * plays through (the data-migration-free fix for pre-tiling imports).
 *
 * AQU-2579: a selected-lines run (`onlyItsLines`, a snapshot context) plays
 * only its lines — what lies between two chosen lines is not one of them, so
 * the next one further on than the rewind tolerance is sought to as well.
 */
export function planAdvance(
  cells: CellData[],
  currentIdx: number,
  attachmentUrl: string | null,
  currentTimeSeconds: number,
  /** The line that played: the one at `currentIdx`, unless it has just left
   *  the list (AQU-2503), when the lines after it start at `currentIdx + 1`. */
  played: CellData | undefined = cells[currentIdx],
  /** AQU-2579: a selected-lines run (a snapshot context). */
  onlyItsLines = false,
): AdvancePlan {
  let next = findNextPlayable(cells, currentIdx + 1)
  // AQU-981: one recording shared by several lines (a range uploaded as one
  // file, "Genesis 1:1-3") is attached whole to each of them. Having just
  // played it through, the lines after it that play the SAME whole clip were
  // heard already — skip them instead of replaying it once per line. Only
  // whole clips: a line that plays its own slice of the clip still opens.
  const playedWhole = played != null && masterWindowForCell(played) == null
  while (next >= 0) {
    const url = masterAudioForCell(cells[next])?.url
    const w = trimWindowForCell(cells[next])
    const sameClip = attachmentUrl != null && url === attachmentUrl
    if (sameClip && playedWhole && !w && masterWindowForCell(cells[next]) == null) {
      next = findNextPlayable(cells, next + 1)
      continue
    }
    if (!sameClip || !w) return { kind: "open", index: next }
    if (w.end > currentTimeSeconds) {
      const ahead = w.start - currentTimeSeconds
      return ahead < -REWIND_EPSILON_SEC || (onlyItsLines && ahead > REWIND_EPSILON_SEC)
        ? { kind: "seamless", index: next, seekTo: w.start }
        : { kind: "seamless", index: next }
    }
    next = findNextPlayable(cells, next + 1)
  }
  return { kind: "stop" }
}

// ── Target overlay planner + executor (round 5) ─────────────────────────────

export type TargetOverlayPlan =
  | { kind: "keep" }
  | { kind: "silence" }
  | {
      kind: "fire"
      cellId: string
      /** AQU-646 stage 3: which track this fire belongs to. */
      slot: string
      audioId: string
      url: string
      /** Where to join the CLIP (its own clock): trimStart + progress-into-dub. */
      startAtClipSec: number
      /** Trim end on the clip's clock; null = play to natural end. */
      stopAtClipSec: number | null
      /** Seek semantics: clear the pool first (an earlier section's
       *  overhanging tail does NOT resurrect on seek — documented rule). */
      exclusive: boolean
      /** AQU-1767: the piece after this one, so its player is made and loaded
       *  while this one plays — a player made at its due time starts late
       *  (Safari takes ~200ms to sound a fresh element). */
      nextPiece?: { audioId: string; url: string; startAtClipSec: number; stopAtClipSec: number | null }
      /** AQU-1767: when this line's take was CUT, the start (file seconds) of
       *  the piece after this one — armed as soon as this one fires, so the
       *  next piece sounds even under a master that only re-plans on arms. */
      nextDueSec?: number
      /** AQU-2252: a layer, following the recordings — where it starts on the
       *  programme clock and its window's start on its own clip's, so a fire
       *  that took a while to load joins where the line is by then. */
      layer?: { startSec: number; clipStartSec: number }
      /** AQU-2432: the tail of a split take, played from its joined copy (made
       *  of these pieces) as the line's own take is. */
      joinPieces?: readonly ProgrammePiece[]
    }
  | { kind: "arm"; cellId: string; dueSec: number; overlay: "keep" | "silence" }

/** A plan that fires a clip. */
type FirePlan = Extract<TargetOverlayPlan, { kind: "fire" }>

/**
 * What the dub overlay pool should do when the master clock is at `masterSec`
 * on `index`. ADVANCE is additive — an overhanging previous dub keeps ringing
 * while (round 7: "both sound") a newly-due one fires on top. SEEK is
 * exclusive — only the landing section's dub sounds, joined mid-clip. A dub
 * whose audible start (anchor + trimStart) is still AHEAD returns "arm" (the
 * tick fires it on crossing); one fully in the past stays silent. The
 * `sounding` membership guard covers both the in-flight and playing states;
 * take-only sections never fire (the MASTER plays the take itself).
 */
export interface TargetOverlayOptions {
  /**
   * AQU-646 round 5: the master is something OUTSIDE the queue — the linked
   * picture.
   *
   * Two gates below exist because, in the dubbing arrangement, a cell with no
   * source clip is not a section of the master timeline at all, so firing a dub
   * for it would be nonsense (pinned by "a take-only cell never fires"). When
   * the PICTURE is the master that reasoning inverts: every cue is a section of
   * the film whether or not it has its own recording, and a text cell carrying
   * only a take is exactly the thing that must sound.
   */
  masterIsExternal?: boolean
}

export function planTargetOverlay(
  cells: CellData[],
  index: number,
  sounding: ReadonlySet<string>,
  reason: "advance" | "seek",
  masterSec: number,
  opts?: TargetOverlayOptions & {
    /** AQU-646 stage 3: which TRACK to plan for. Absent = the default dub row,
     *  which is byte-for-byte the behaviour that shipped. */
    slot?: string
  },
): TargetOverlayPlan {
  const cell = cells[index]
  const slot = opts?.slot ?? RECORDING_SLOT
  const isDefaultSlot = isDefaultTrackSlot(slot)
  // Sam's decision (hidden lines on the timeline): a hidden line's takes never
  // sound — under a recording, a film or the built-in clock, on any track.
  // The recording under it plays on; only the dub is held back.
  if (cell && isHiddenCell(cell)) return reason === "seek" ? { kind: "silence" } : { kind: "keep" }
  // `activeTargetForCell` gates on medium:"media"; `resolveTargetAudio` is the
  // same resolution without that gate, and is already what the video-first
  // timeline draws its dub chips from.
  //
  // An ADDED track always uses the ungated resolver at its own slot: the media
  // gate exists to stop a mixed file putting dubs on every subtitle cue, and a
  // track that was aligned deliberately has already answered that question.
  const target = cell
    ? !isDefaultSlot
      ? resolveTargetAudio(cell, slot)
      : opts?.masterIsExternal
        ? resolveTargetAudio(cell)
        : activeTargetForCell(cell)
    : null
  // An added track's takes stand alone — there is no shared source clip in
  // their slot for them to be "the dub over", which is exactly the case the
  // external-master exemption already covers.
  const needsSourceClip = !opts?.masterIsExternal && isDefaultSlot
  if (!cell || !target || (needsSourceClip && !sourceClipAudioForCell(cell))) {
    return reason === "seek" ? { kind: "silence" } : { kind: "keep" }
  }
  // AQU-1767: a take CUT into pieces sounds piece by piece. The one that
  // matters now is the first whose audible end is still ahead of the clock;
  // the piece after it is armed when it fires (`nextDueSec`).
  // AQU-2432 (review, Nov 9): …and that is not sounding already. A piece
  // dragged over the end of the piece before it is planned on its own: it
  // fires at its own start while the earlier one rings on (it used to wait for
  // the earlier one to end and come in partway through), and while it is
  // still ahead it stays ARMED — "keep" would drop its arm, and under a source
  // recording nothing asks for it again.
  const pieces = resolveTargetPieces(cell, isDefaultSlot ? undefined : slot)
    .map((p) => ({ ref: p, geom: targetChipGeom(cell, cell.attachments?.[p.audioId]) }))
    .sort((a, b) => (a.geom?.start ?? 0) - (b.geom?.start ?? 0))
  const cut = pieces.length > 1
  const currentIdx = cut
    ? pieces.findIndex((p) =>
        (p.geom?.end ?? Infinity) > masterSec &&
        !(reason === "advance" && sounding.has(overlayPieceKey(cell.id, slot, p.ref.audioId))),
      )
    : 0
  if (currentIdx < 0) return reason === "seek" ? { kind: "silence" } : { kind: "keep" }
  const piece = cut ? pieces[currentIdx].ref : target
  const nextDueSec = cut ? pieces[currentIdx + 1]?.geom?.start : undefined
  // (cell, slot), not cell: two takes on ONE line, on DIFFERENT tracks, are
  // the point of multi-track — suppressing the second is what this key change
  // exists to stop. A cut line asks after its own PIECE (AQU-1767).
  const soundingKey = cut ? overlayPieceKey(cell.id, slot, piece.audioId) : overlayKey(cell.id, slot)
  if (reason === "advance" && sounding.has(soundingKey)) return { kind: "keep" }
  const att = cell.attachments?.[piece.audioId]
  const geom = targetChipGeom(cell, att)
  const dueSec = geom?.start ?? cell.startTime ?? 0
  if (masterSec < dueSec) {
    return { kind: "arm", cellId: cell.id, dueSec, overlay: reason === "seek" ? "silence" : "keep" }
  }
  const intoDubSec = masterSec - dueSec
  const effMs = effectiveAttachmentDurationMs(att)
  if (effMs != null && intoDubSec >= effMs / 1000) {
    // The dub's audible extent already passed — nothing (new) to sound.
    return reason === "seek" ? { kind: "silence" } : { kind: "keep" }
  }
  const trimStartSec = geom?.trimStartSec ?? 0
  return {
    kind: "fire",
    cellId: cell.id,
    slot,
    audioId: piece.audioId,
    url: piece.url,
    startAtClipSec: trimStartSec + intoDubSec,
    stopAtClipSec: geom?.trimEndSec ?? null,
    exclusive: reason === "seek",
    ...(nextDueSec != null ? { nextDueSec } : {}),
    ...(cut && pieces[currentIdx + 1]
      ? {
          nextPiece: {
            audioId: pieces[currentIdx + 1].ref.audioId,
            url: pieces[currentIdx + 1].ref.url,
            startAtClipSec: pieces[currentIdx + 1].geom?.trimStartSec ?? 0,
            stopAtClipSec: pieces[currentIdx + 1].geom?.trimEndSec ?? null,
          },
        }
      : {}),
  }
}

/**
 * The first LATER section whose dub is due before the CURRENT section's
 * window ends — a chip slid backwards (end-based drag bounds). Plans are
 * otherwise only made per adopted section, so without this lookahead the
 * slid-back head would be silently swallowed at adoption ("both will sound"
 * demands it actually sounds early). One slot, first-eligible-cell-decides:
 * a chain where N+2 reaches back while N+1 has a normal dub fires N+2 at
 * N+1's adoption instead — a pathological layout, accepted for simplicity.
 */
export function planEarlyDub(
  cells: CellData[],
  index: number,
  sounding: ReadonlySet<string>,
  slot: string = RECORDING_SLOT,
): { cellId: string; dueSec: number } | null {
  const cell = cells[index]
  const windowEnd = cell ? trimWindowForCell(cell)?.end : null
  if (windowEnd == null) return null
  const isDefaultSlot = isDefaultTrackSlot(slot)
  for (let i = index + 1; i < cells.length; i++) {
    const next = cells[i]
    if (isHiddenCell(next)) continue // its take never sounds (hidden lines)
    const target = isDefaultSlot ? activeTargetForCell(next) : resolveTargetAudio(next, slot)
    // Dub-less / take-only sections can't fire an overlay — keep scanning.
    // The source-clip requirement is the DEFAULT track's rule; an added
    // track's takes stand alone.
    if (!target || (isDefaultSlot && !sourceClipAudioForCell(next))) continue
    if (sounding.has(overlayKey(next.id, slot))) return null // already ringing
    const due = targetChipGeom(next, next.attachments?.[target.audioId])?.start ?? next.startTime ?? 0
    return due < windowEnd ? { cellId: next.id, dueSec: due } : null
  }
  return null
}

/** Recompute the early-dub slot for the current transport position. Called
 *  after every current-cell overlay plan and on cell re-flows — arming with a
 *  due already in the past is fine (the next tick fires it at offset). */
function armEarlyDub(): void {
  if (timingMode !== "dubbing") {
    pendingEarlyDubs = []
    return
  }
  // One candidate per track: a backward-slid take on track 2 must not be
  // displaced by the absence of one on track 1.
  pendingEarlyDubs = targetSlots.flatMap((slot) => {
    const early = planEarlyDub(activeContext?.cells ?? [], currentIndex, soundingKeys(), slot)
    return early ? [{ ...early, slot }] : []
  })
}

/** QA/debug snapshot — a read-only view of the dub machinery for browser
 *  passes (overlay elements are never in the DOM, so there is nothing to
 *  query otherwise). Not for product code. */
export function getDubDebugSnapshot(): {
  pendingDub: { cellId: string; slot: string; dueSec: number } | null
  pendingEarlyDub: { cellId: string; slot: string; dueSec: number } | null
  pool: { cellId: string; slot: string; audioId: string; clipSec: number | null; muted: boolean; memory: boolean }[]
} {
  return {
    // The dev seam keeps its singular shape — it is a debugging read, and the
    // first arm is what a human wants to see. `pool` below already lists all.
    pendingDub: pendingDubs[0] ? { ...pendingDubs[0] } : null,
    pendingEarlyDub: pendingEarlyDubs[0] ? { ...pendingEarlyDubs[0] } : null,
    pool: overlayPool.map((e) => ({
      cellId: e.cellId,
      // AQU-646 stage 3: WHICH TRACK, and whether it is muted. Two takes on one
      // line is the thing this stage made possible, and "both are sounding, and
      // muting one silences exactly one" is not observable from outside without
      // these two fields — the browser pass asserts on them directly.
      slot: e.slot,
      audioId: e.audioId,
      clipSec: entryClipSec(e),
      muted: entryMuted(e) ?? false,
      // AQU-2471: played from memory, with no player of its own.
      memory: e.memory != null,
    })),
  }
}

// Dev-only QA seam: browser passes must read the LIVE module's state — a
// bare-path dynamic import from page.evaluate can resolve to a SECOND module
// instance once HMR has stamped the graph (its pool would read forever-empty).
if (import.meta.env.DEV && typeof window !== "undefined") {
  ;(window as unknown as Record<string, unknown>).__aqDubDebugSnapshot = getDubDebugSnapshot
  ;(window as unknown as Record<string, unknown>).__aqQueueState = getQueueState
  ;(window as unknown as Record<string, unknown>).__aqQueueProgress = getQueueProgress
  ;(window as unknown as Record<string, unknown>).__aqExternalDubs = getExternalDubsSnapshot
}

/** Execute an overlay plan. Overlay failures are non-fatal — a dub that can't
 *  load just doesn't sound; the master keeps the clock. Every applied plan
 *  overwrites `pendingDub` (the arm invariant). */
function applyTargetOverlay(
  plan: TargetOverlayPlan,
  slot: string = RECORDING_SLOT,
  opts?: { alreadySilenced?: boolean },
): void {
  // Stage 3: each track owns its own arm, so a plan only ever clears or sets
  // ITS OWN. Clearing the list wholesale — which is what the single slot
  // amounted to — would drop another track's pending fire on the floor.
  const others = pendingDubs.filter((d) => d.slot !== slot)
  if (plan.kind === "keep") {
    pendingDubs = others
    return
  }
  if (plan.kind === "silence") {
    pendingDubs = others
    if (!opts?.alreadySilenced) disposeAllOverlays()
    return
  }
  if (plan.kind === "arm") {
    // The dub's start is ahead of the clock — the tick fires it. An armed
    // "keep" lets an overhanging previous dub ring until this one is due.
    pendingDubs = [...others, { cellId: plan.cellId, slot, dueSec: plan.dueSec }]
    if (plan.overlay === "silence" && !opts?.alreadySilenced) disposeAllOverlays()
    return
  }
  pendingDubs = others
  executeFire(plan, opts)
  // AQU-1767: the next piece of a cut take, armed now — under the queue master
  // nothing else would ask for it before the line ends.
  if (plan.nextDueSec != null) {
    pendingDubs = [...pendingDubs, { cellId: plan.cellId, slot, dueSec: plan.nextDueSec }]
  }
}

/**
 * Plan and apply for EVERY track on screen. (AQU-646 stage 3)
 *
 * The call sites all wanted "put the right dub audio on for this moment", which
 * used to mean one plan and now means one per track. Keeping the fan-out here
 * rather than at each of the eight call sites is what stopped this change from
 * touching all of them.
 */
function applyTargetOverlays(
  cells: CellData[],
  index: number,
  reason: "advance" | "seek",
  masterSec: number,
  opts?: TargetOverlayOptions,
): void {
  // A SEEK MEANS "ONLY WHAT BELONGS AT THIS MOMENT SOUNDS" — and it has to be
  // done ONCE, before any track fires.
  //
  // This is the bug a live pass caught and no unit test would have: each
  // track's plan carries `exclusive` on a seek, so looping them meant track 2's
  // fire disposed track 1's the instant after it started. Exactly one dub
  // sounded, and WHICH one depended on the order the slots happened to be in.
  const alreadySilenced = reason === "seek"
  if (alreadySilenced) disposeAllOverlays()
  for (const slot of targetSlots) {
    applyTargetOverlay(
      planTargetOverlay(cells, index, soundingKeys(), reason, masterSec, { ...opts, slot }),
      slot,
      { alreadySilenced },
    )
  }
  stockUpcomingDubs(cells, masterSec, opts)
}

/** AQU-2432 (review, Nov 9): whether two attachments are pieces of ONE cut take
 *  on this line whose windows overlap — the `later` one dragged back over the
 *  end of the `earlier` one, which is still inside its window when it starts. */
function piecesOverlap(cell: CellData, earlier: string, later: string): boolean {
  if (earlier === later) return false
  const a = cell.attachments?.[earlier]
  const b = cell.attachments?.[later]
  if (!a || !b) return false
  const root = (id: string, att: { pieceOf?: string | null }) => att.pieceOf ?? id
  if (root(earlier, a) !== root(later, b)) return false
  const endSec = targetChipGeom(cell, a)?.end
  const startSec = targetChipGeom(cell, b)?.start
  return endSec != null && startSec != null && endSec - startSec > 0.01
}

/** The fire body, callable WITHOUT touching `pendingDub` — the early-dub tick
 *  fires a LATER section's dub while the current section's own dub can still
 *  be legitimately armed; running it through applyTargetOverlay would clobber
 *  that arm.
 *
 *  AQU-2471 (Sam, Nov 9): a short clip already decoded plays from MEMORY, on
 *  the mixer, with no player — so the ceiling never applies to it — and only a
 *  clip that is not ready in memory, or does not qualify, takes a player as it
 *  always did. `aheadOfSec`: the clip is being handed to the mixer just before
 *  its start, which is that second on the master's clock. Such a fire is only
 *  ever from memory; without its clip in memory it does nothing, and the clip
 *  fires on a player at its moment, as before. */
function executeFire(
  plan: FirePlan,
  opts?: { alreadySilenced?: boolean; aheadOfSec?: number },
): void {
  const ctx = activeContext
  if (!ctx) return
  const cell = ctx.cells.find((c) => c.id === plan.cellId)
  if (!cell) return
  // AQU-2501 (stage 2): following the source, a take memory can hold that is
  // not ready at its moment — not in memory, or the audio clock asleep —
  // holds the master; it never gets a cold player, or a silent start.
  if (dubMustHold(plan)) {
    dubHoldFor(plan, opts?.aheadOfSec == null)
    return
  }
  // (Stage 2 fix review, finding 3): one given up on after the patience was
  // said to be left out: it is not heard after all — late on a cold player,
  // or from memory if it lands — until a jump.
  if (progLeftOut.has(overlayPieceKey(plan.cellId, plan.slot, plan.audioId))) return
  const sound = memorySoundFor(plan, cell)
  const ahead = opts?.aheadOfSec != null
  if (ahead && !sound) return
  // Seek semantics: only the landing section's dub sounds. The fan-out has
  // already done this once for the whole moment — see `applyTargetOverlays`.
  if (plan.exclusive && !opts?.alreadySilenced) disposeAllOverlays()
  // Re-firing a cell ON THE SAME TRACK replaces its own entry — never an echo.
  //
  // (cell, slot), not cell: matching on the cell alone would have made track
  // 2's take evict track 1's the instant it fired, so only ever one of them
  // would sound. That is one of the three places that silently enforced "one
  // dub per line".
  //
  // AQU-2252: a layer replaces only ITSELF — two pieces of one take on one
  // track are two layers, each where it was put, and may ring together.
  // AQU-2471: so does a piece handed to the mixer ahead of its start, while
  // the piece before it may still be playing out its last moment.
  //
  // AQU-2432 (review, Nov 9): following the source, neither does a piece of a
  // cut take replace the piece before it that it was dragged over — the
  // earlier one rings on to its own end, as two whole takes do.
  const prior = overlayPool.find((e) =>
    e.cellId === plan.cellId && e.slot === plan.slot &&
    (plan.layer ? e.layer != null && e.audioId === plan.audioId : !e.layer && (!ahead || e.audioId === plan.audioId)) &&
    !(!plan.layer && timingMode !== "audioFirst" && piecesOverlap(cell, e.audioId, plan.audioId)),
  )
  if (prior) removeOverlayEntry(prior)
  // At the player ceiling (AQU-2471: a safety limit, not a per-track
  // allowance) evict the OLDEST ringing dub — a layer before a line's own
  // take, which the programme transport clocks the line by. A clip from
  // memory takes no player, so it pushes nobody out.
  if (!sound) makeRoomForPlayer(plan)
  const entry: OverlayEntry = {
    cellId: plan.cellId,
    slot: plan.slot,
    audioId: plan.audioId,
    element: null,
    url: null,
    stopAtClipSec: plan.stopAtClipSec,
    ...(plan.layer ? { layer: { startSec: plan.layer.startSec } } : {}),
    // AQU-2494: on a player, a split take is its joined copy, levelled piece by piece.
    ...(plan.joinPieces ? { joinedPieces: plan.joinPieces } : {}),
  }
  if (sound) {
    const started = startFromMemory(entry, plan, sound, opts?.aheadOfSec ?? null)
    if (started === "over") return
    if (started === "started") {
      overlayPool.push(entry)
      // A player made ready for it while it decoded is not needed now.
      disposeStashed(stashKey(plan.cellId, plan.slot, plan.audioId))
      stockNextPiece(plan, cell, ctx)
      return
    }
    // No context to play it on after all: a player, as before.
    if (ahead) return
    makeRoomForPlayer(plan)
  }
  overlayPool.push(entry)
  let startAtClipSec = plan.startAtClipSec
  const firedAtMs = performance.now()
  // AQU-1767: the piece after this one, made and loaded while this one plays.
  stockNextPiece(plan, cell, ctx)
  // This piece's own player, made while the one before it played: adopted
  // ready, so it sounds on time.
  const stashed = takeStashedDub(plan)
  if (stashed) {
    wireWhenAwake(entry, stashed, () => layerJoinSec(plan, startAtClipSec), { autostart: true })
    return
  }
  // (Review, Nov 9) One made for it that is not loaded yet, or was cut for
  // another end, is of no use now: it would only count against the ceiling.
  disposeStashed(stashKey(plan.cellId, plan.slot, plan.audioId))
  void (async () => {
    let resolved: ResolvedAudioSrc
    try {
      // AQU-2432: a split take's tail plays from its joined copy, the clock
      // its window is on.
      // AQU-2501 (stage 1): not in memory by its moment — a download for
      // memory on its way is taken if landed, else dropped (progCueTarget).
      resolved = plan.joinPieces
        ? await resolveJoinedSrc(plan.url, plan.joinPieces, ctx.projectId, cell.fileId, ctx.session)
        : await resolveAudioSrc(plan.url, ctx.projectId, cell.fileId, ctx.session, cell)
    } catch (e) {
      removeOverlayEntry(entry)
      // SUB-53: in audio-first this dub may have been the one clocking its
      // verse — hand the job on rather than stall the whole programme. The
      // caught error rides along: a 404 sentinel classifies synchronously.
      progOnTargetFinished(entry, "error", e)
      return
    }
    if (!overlayPool.includes(entry)) {
      // Evicted/replaced/cleared while resolving.
      if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
      return
    }
    // AQU-1767: a trimmed dub plays bytes that END at its trim end, so it stops
    // there by itself, however busy the page is; the timer stays as the
    // fallback for a clip that could not be cut (streamed, or not yet decoded).
    // A dub that must start partway into a clip that states no length (a
    // webm) gets a WAV of it first, or it could not be seeked and would play
    // from the recording's head (Sam's walk: a split take's later pieces).
    // AQU-2252: …and the same for a layer following the recordings, which is
    // played as a dubbing dub is — joined partway in, stopped at its trim end.
    // (A joined copy is already a WAV that states its length.)
    if ((timingMode !== "audioFirst" || plan.layer) && resolved.frontier && !plan.joinPieces) {
      const ext = resolved.frontier.ext
      const mustSeek = startAtClipSec > 0.05 && ext.toLowerCase() !== "wav"
      // The take's other pieces will want the same, moments from now: start
      // on them while this one plays, so they are ready when they are due.
      if (ext.toLowerCase() !== "wav") warmSplitPieces(cell, plan.audioId, resolved.frontier.audioId, ext, resolved.bytes, ctx)
      resolved = await prepareDubClip(resolved, startAtClipSec, plan.stopAtClipSec, cell, ctx)
      if (!overlayPool.includes(entry)) {
        if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
        return
      }
      // The time that took, made up: the clock ran on while the clip was got
      // ready, so the dub joins where the line is now, not where it was.
      if (mustSeek && (progRunning() || (currentAudio && !currentAudio.paused) || externalDubsRunning())) {
        const lateSec = ((performance.now() - firedAtMs) / 1000) * (progress.rate || 1)
        startAtClipSec = plan.stopAtClipSec != null ? Math.min(startAtClipSec + lateSec, plan.stopAtClipSec) : startAtClipSec + lateSec
      }
    }
    wireWhenAwake(entry, { resolved }, () => {
      const at = layerJoinSec(plan, startAtClipSec)
      // A layer whose whole window went by while it loaded.
      return plan.stopAtClipSec != null && at >= plan.stopAtClipSec ? null : at
    }, { autostart: true })
  })()
}

/**
 * AQU-1767: the clip a dubbing dub plays. A trimmed dub plays bytes that END at
 * its trim end, so it stops there by itself, however busy the page is (the
 * timer stays as the fallback for a clip that could not be cut — streamed, or
 * not yet decoded). A dub that must start partway into a clip that states no
 * length (a webm) gets a WAV of it first, or it could not be seeked and would
 * play from the recording's head (Sam's walk: a split take's later pieces).
 */
async function prepareDubClip(
  resolved: ResolvedAudioSrc,
  startAtClipSec: number,
  stopAtClipSec: number | null,
  cell: CellData,
  ctx: PlayContext,
): Promise<ResolvedAudioSrc> {
  if (!resolved.frontier) return resolved
  const { audioId, ext } = resolved.frontier
  const mustSeek = startAtClipSec > 0.05 && ext.toLowerCase() !== "wav"
  let bytes = resolved.bytes
  if (!bytes && mustSeek) {
    try {
      bytes = await fetchCellAudio({
        projectId: ctx.projectId, fileId: cell.fileId, audioId, ext,
        getSyncToken: audioSyncTokenFetcherForSession(ctx.session),
      })
    } catch { /* play it as resolved; the head is the worst of it */ }
  }
  const cut = !bytes
    ? null
    : mustSeek
      ? await seekableClip(audioId, ext, bytes, stopAtClipSec)
      : stopAtClipSec != null
        ? tailCutNow(audioId, ext, bytes, stopAtClipSec)
        : null
  if (!cut) return resolved
  if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
  const url = URL.createObjectURL(cut)
  return { ...resolved, src: url, objectUrl: url, streaming: false }
}

// ── AQU-2471 (Sam, Nov 9): clips played from memory ────────────────────────
// A take, an effect or a footstep is decoded into memory ahead of its turn
// (memory-clips.ts) and played from there, straight into the mixer, with no
// player of its own: hundreds can sound at once, and each starts on its
// planned sample. Its volume and fades, its trim end, its track's mute, pause,
// resume, seeks and the main volume all apply to it as they do to a player.
//
// AQU-2501 (Sam, Nov 10), stage 1 of the playback rebuild: every take at 1×,
// however long, cut or whole, on the device or not — a cut take's pieces each
// from the recording at their place (no joined copy), a recording over a
// minute a window at a time, one not on the device fetched shortly before its
// line. (Stage 3: no player is made ready ahead for a line's own take, and
// none is started early.)
//
// What stays on players, and why:
//   - the source recording and the film, which are the masters, not the pool;
//   - a clip whose bytes cannot be fetched (not one of the app's clips), one
//     the browser will not decode, a long one in a format that cannot be cut
//     past the memory budget (memory-clips.ts), and every clip at a speed
//     other than 1× (a buffer cannot change speed and keep its pitch). Each
//     starts when its player starts, and is waited for, by a hold, only until
//     its player can play.
//
// ON TIME. While playback runs, the clips due in the next DECODE_AHEAD_SEC are
// decoded; a timer wakes MEMORY_LEAD_SEC before each one's start and hands it
// to the mixer then, timed on the context clock, so a late timer never makes
// it late. A clip joined partway (a seek, a resume) starts at its offset into
// the buffer.
//
// Exports do not come through here: they decode and mix offline
// (lib/export/audio-assembly.ts), so nothing there changes.

/** How long before its start a clip in memory is handed to the mixer, timed on
 *  the context clock: a timer that wakes late by less than this (a busy page)
 *  still lands it on its sample. */
const MEMORY_LEAD_SEC = 0.1

/**
 * Under a recording or a film: the clips in memory due in the next few
 * seconds, each with the plan that fires it at its start. Recomputed with the
 * made-ready players (stockUpcomingDubs); a clip leaves it when it is handed
 * to the mixer, and comes back if a pause catches it before it sounds.
 * Following the recordings the layers are scheduled from the programme
 * instead (progAimLayerTimer).
 */
let memoryAhead: Array<{ plan: FirePlan; dueSec: number }> = []

/** What the memory path reads of a fire (or of a dub made ready ahead). */
type MemoryPlan = Pick<FirePlan, "url" | "audioId" | "startAtClipSec" | "stopAtClipSec" | "joinPieces">

/** A clip of the pool that may be played from memory: its cache key, how it
 *  reads, and the stretches of its recording it plays on its own clock. */
interface MemoryClip {
  key: string
  durationSec: number | null
  ext: string
  spans: readonly SoundSpan[]
  /** The quality setting can swap it for its lossless twin: read it whole. */
  swappable: boolean
}

/** A clip of the pool that may be played from memory, or null (a player). */
function memoryClipFor(plan: MemoryPlan, cell: CellData): MemoryClip | null {
  // Only the app's own clips can be fetched as bytes; a stream or any other
  // URL keeps its player.
  const parsed = parseFrontierAudioUrl(plan.url)
  if (!parsed) return null
  const att = cell.attachments?.[plan.audioId]
  // The quality setting can swap a generated voice for its lossless twin
  // (resolveAudioSrc): a different clip in memory.
  const swappable = `${parsed.audioId}.${parsed.ext}` === cell.selectedGeneratedVoiceAudioId
  const ms = att?.durationMs
  return {
    key: swappable ? `${plan.url}|${getAudioQualityPref()}` : plan.url,
    durationSec: ms != null && Number.isFinite(ms) && ms > 0 ? ms / 1000 : null,
    ext: parsed.ext,
    // AQU-2501 (stage 1): a split take's window is on its joined copy's clock;
    // in memory each of its pieces plays from the recording at its place on
    // that clock, which is where the programme puts it (AQU-1767, AQU-2432).
    spans: plan.joinPieces ? spansOfPieces(plan.joinPieces) : WHOLE_RECORDING,
    swappable,
  }
}

/** A split take's pieces as stretches of its recording, each at its place on
 *  the joined copy's clock: where the programme put it, from the first. */
function spansOfPieces(pieces: readonly ProgrammePiece[]): SoundSpan[] {
  const first = pieces[0]?.atSec ?? 0
  return pieces.map((p) => ({ fromSec: p.start, toSec: p.end, atSec: Math.max(0, p.atSec - first) }))
}

/** Where a clip's bytes come from for memory: the device's copy, else the
 *  network — whole, or (a long WAV) a window's range at a time. */
function clipSourceFor(plan: MemoryPlan, clip: MemoryClip, cell: CellData, ctx: PlayContext, dueSec?: number): ClipSource {
  return {
    ext: clip.ext,
    durationSec: clip.durationSec,
    whole: () => loadMemoryBytesOnce(plan.url, cell, ctx, dueSec),
    ...(clip.swappable ? {} : { range: (start: number, end: number) => loadMemoryRange(plan.url, cell, ctx, start, end) }),
  }
}

/** The clip's sound in memory, ready to play from its start, or null for a
 *  player: not in memory (yet), or the transport at another speed. */
function memorySoundFor(plan: MemoryPlan, cell: CellData): MemorySound | null {
  if ((progress.rate || 1) !== 1) return null
  const clip = memoryClipFor(plan, cell)
  if (!clip) return null
  const sound = memorySound(clip.key, clip.spans, plan.startAtClipSec)
  // AQU-2471 (review, Nov 9): …or the audio context not running (Safari, an
  // iPad after a phone call): "not ready", so nothing goes silent or late.
  // (AQU-2501, stage 2: following the recordings that is the hold's to wait
  // for — its clock need — not a reason to take a player.)
  if (!sound) return null
  return sound
}

/**
 * AQU-2501 (stage 1): will this clip play from memory — in memory now, or
 * memory can hold it and it is on its way? Then it is waited for, never given
 * a player; a player is for the clips memory cannot hold (another speed, a
 * clip that is not one of the app's, one the browser will not decode, past the
 * budget, or one missing from the store).
 */
function memoryHolds(plan: MemoryPlan, cell: CellData): boolean {
  if ((progress.rate || 1) !== 1 || missingUrls.has(plan.url)) return false
  const clip = memoryClipFor(plan, cell)
  if (!clip || !peekOutputContext()) return false
  return memoryMayHold(clip.key, { ext: clip.ext, durationSec: clip.durationSec, ranged: !clip.swappable })
}

/** AQU-2501 (stage 2): what this clip plays from its start failed to come. */
function memoryFailedFor(plan: MemoryPlan, cell: CellData): boolean {
  const clip = memoryClipFor(plan, cell)
  return clip != null && memoryFailedAt(clip.key, clip.spans, plan.startAtClipSec)
}

/** Decode this clip into memory ahead of its turn, if it qualifies. `dueSec`:
 *  when it is first needed, so its download takes its turn (soonest first).
 *  `fresh`: asked as its own line opens — one whose read failed is asked for
 *  again (once); any other ask leaves it be (`failedUrls`). */
function decodeAhead(plan: MemoryPlan, cell: CellData, ctx: PlayContext, dueSec?: number, fresh = false): void {
  if (fresh) {
    failedUrls.delete(plan.url)
    freshAsks.add(plan.url) // (browser re-check, D): asked again, not the last failure
  }
  // AQU-2471 (review, Nov 9): at any other speed nothing plays from memory
  // (memorySoundFor), so nothing is decoded for it.
  if ((progress.rate || 1) !== 1 || missingUrls.has(plan.url) || failedUrls.has(plan.url)) return
  const clip = memoryClipFor(plan, cell)
  if (!clip) return
  void decodeSoundAhead(clip.key, clipSourceFor(plan, clip, cell, ctx, dueSec), clip.spans, plan.startAtClipSec, {
    stopSec: plan.stopAtClipSec,
    // In memory now: aim the timer that hands it to the mixer on time.
    onDecoded: () => {
      noteProgress(plan.url) // (stage 2 review, finding 2): it came
      if (activeContext === ctx) memoryClipLanded()
    },
  })
}

/**
 * AQU-2501 (stage 2): the whole-take downloads, ONE queue for the run, so each
 * take is downloaded once and in the order it will be needed. Decoding asks
 * for the takes due in the next DECODE_AHEAD_SEC; fetching asks further on
 * (FETCH_AHEAD_SEC). At most FETCH_AT_ONCE run at a time, the soonest due
 * first; one that lands waits, its bytes in hand, until its decode takes it.
 */
interface WholeFetch {
  /** The programme (or master's) second it is first needed at. */
  dueSec: number
  load: Promise<Uint8Array | null>
  start: () => void
  started: boolean
  landed: boolean
  /** (Stage 2 review, finding 10): its copy is on the device — once landed it
   *  is let go, and its decode reads it back from there. */
  onDevice?: true
  /** Landed with no copy on the device: the bytes it holds, counted against
   *  the memory budget (`memoryBytesFree`). */
  heldBytes?: number
  /** Abort its download (a take due sooner takes its slot). */
  abort: () => void
}
const memoryBytesInFlight = new Map<string, WholeFetch>()

/**
 * How far ahead of the playhead takes are downloaded — decoding stays
 * DECODE_AHEAD_SEC ahead. A minute: a 10 s WAV take is about 1 MB, some 8 s on
 * a 1 Mbit/s hotspot, so on a link barely as fast as the audio itself a minute
 * ahead keeps several takes in hand and nothing waits; a hold is needed only
 * where the link is slower than the audio. (Study, rule [e]; stage 1 review,
 * finding 14: at 8 s ahead, such a take arrived after its line.)
 */
const FETCH_AHEAD_SEC = 60
/** …at most this many at once: the browser allows six connections to the
 *  sync worker, and the outbox and the editor need the others
 *  (bulk-upload/engine.ts). */
const FETCH_AT_ONCE = 2

/**
 * Start the soonest-due downloads waiting, up to FETCH_AT_ONCE running.
 * (Stage 2 review, finding 3): the slots are ALWAYS the soonest-due takes' —
 * one waiting that is due sooner than one running (a take a hold needs now,
 * one asked again after its download failed) takes its slot, and the later
 * one is aborted, to be asked for again in its turn. So downloads that stall
 * without failing, ahead of their lines, never keep a take due sooner waiting.
 */
function pumpFetches(): void {
  const running = [...memoryBytesInFlight.values()].filter((f) => f.started && !f.landed)
  const waiting = [...memoryBytesInFlight.values()].filter((f) => !f.started).sort((a, b) => a.dueSec - b.dueSec)
  for (const f of waiting) {
    if (running.length >= FETCH_AT_ONCE) {
      const latest = running.reduce((a, b) => (b.dueSec > a.dueSec ? b : a))
      if (!(latest.dueSec > f.dueSec)) break
      running.splice(running.indexOf(latest), 1)
      latest.abort()
    }
    f.started = true
    running.push(f)
    f.start()
  }
}

/** `loadMemoryBytes` for a take due at `dueSec`, through the one queue; a
 *  landed download is handed to the decode that asks for it. (Stage 2 review
 *  fix round: it stays known until its take is in memory — fetching ahead
 *  lets it go then — or, forgotten the moment its decode took it, it was
 *  downloaded again before the decode landed.) */
function loadMemoryBytesOnce(url: string, cell: CellData, ctx: PlayContext, dueSec = -Infinity): Promise<Uint8Array | null> {
  const had = memoryBytesInFlight.get(url)
  if (had) {
    had.dueSec = Math.min(had.dueSec, dueSec)
    if (!had.landed) pumpFetches()
    return had.load
  }
  const run = fetchRun.signal
  // Its own abort, with the run's: a take due sooner can take its slot.
  const own = new AbortController()
  if (run.aborted) own.abort()
  else run.addEventListener("abort", () => own.abort(), { once: true })
  let start!: () => void
  const turn = new Promise<void>((resolve) => { start = resolve })
  // (Stage 2 review, finding 1): one still waiting its turn when its run is
  // aborted is ABORTED, not "nothing to decode" — that answer refused the take
  // for the page's life, and it played on a cold player from then on.
  const load = turn.then(() => {
    if (own.signal.aborted) throw new DOMException("its run was aborted", "AbortError")
    return loadMemoryBytes(url, cell, ctx, own.signal)
  })
  const entry: WholeFetch = { dueSec, load, start, started: false, landed: false, abort: () => own.abort() }
  memoryBytesInFlight.set(url, entry)
  const done = (bytes: Uint8Array | null) => {
    entry.landed = true
    if (memoryBytesInFlight.get(url) !== entry) return
    // (Finding 10): fetched ahead and on the device — not held in memory as
    // well; one that could not be written there is held, and counted.
    if (entry.onDevice) memoryBytesInFlight.delete(url)
    else entry.heldBytes = bytes?.byteLength ?? 0
    pumpFetches()
  }
  load.then(done, () => {
    if (memoryBytesInFlight.get(url) === entry) memoryBytesInFlight.delete(url)
    pumpFetches()
  })
  pumpFetches()
  return load
}

/**
 * AQU-2501 (stage 2): download ahead the whole takes due between `fromSec` and
 * FETCH_AHEAD_SEC on (each at its second), through the one queue, so a slow
 * connection gets ahead of the run. A long WAV read a window at a time is not
 * here: its windows are read shortly before they play. Landed ones that are no
 * longer wanted (the run jumped, a take was changed) are let go.
 */
function fetchWholeTakesAhead(wanted: ReadonlyArray<{ plan: MemoryPlan; cell: CellData; dueSec: number }>, ctx: PlayContext): void {
  if ((progress.rate || 1) !== 1) return
  const keep = new Set<string>()
  for (const w of wanted) {
    const clip = memoryClipFor(w.plan, w.cell)
    // (Stage 2 fix review, finding 1): fetching ahead never asks again for one that failed.
    if (!clip || clip.swappable || failedUrls.has(w.plan.url)) continue
    const kind = memoryHolds(w.plan, w.cell) ? memoryHoldingKind(clip) : null
    // In memory already, or not a whole download (a long WAV, by its windows),
    // or (finding 10) on the device already: nothing to fetch ahead.
    if (kind == null || onDeviceUrls.has(w.plan.url) || memorySound(clip.key, clip.spans, w.plan.startAtClipSec)) continue
    keep.add(w.plan.url)
    const had = memoryBytesInFlight.get(w.plan.url)
    if (had) had.dueSec = Math.min(had.dueSec, w.dueSec)
    else {
      // (Stage 2 review, finding 10): what fetching ahead holds in memory
      // (only where the device could not keep a copy) counts against the
      // memory budget: no more is fetched ahead once it would pass what is
      // left of it. Decoded audio is never pushed out for it.
      if (heldAheadBytes() >= memoryBytesFree()) break
      void loadMemoryBytesOnce(w.plan.url, w.cell, ctx, w.dueSec).catch(() => null)
    }
  }
  for (const [url, f] of memoryBytesInFlight) if (f.landed && !keep.has(url)) memoryBytesInFlight.delete(url)
}

/** How memory would hold this clip, when that is a whole download. */
function memoryHoldingKind(clip: MemoryClip): "whole" | null {
  if (clip.durationSec == null || clip.durationSec <= MEMORY_CLIP_MAX_SEC) return "whole"
  // A long MP3 is cut by its bytes, and any other long format decoded whole;
  // only a long WAV is read a window at a time.
  return clip.ext.toLowerCase() === "wav" ? null : "whole"
}

/** The bytes a clip plays from: the device's cache, or a full download
 *  written through to it — the ladder resolveAudioSrc climbs, without the
 *  stream (a buffer needs every byte). */
async function loadMemoryBytes(url: string, cell: CellData, ctx: PlayContext, signal?: AbortSignal): Promise<Uint8Array | null> {
  const parsed = parseFrontierAudioUrl(url)
  if (!parsed) return null
  if (!ctx.session.jwt) throw new Error("Sign in to play audio")
  const { frontier, swapped } = await playbackFrontier(parsed, ctx.projectId, cell.fileId, ctx.session, cell)
  const cached = await audioCacheGet(frontier.audioId, frontier.ext)
  if (cached) {
    noteProgress(url)
    wroteThrough(url) // (finding 10): on the device already
    return cached
  }
  // (Browser re-check, D): a download of it that failed is the answer for
  // fetching ahead, as for the warmer and the waveform, until its line opens
  // and asks afresh.
  const fresh = freshAsks.delete(url)
  const bytes = await withPatience(url, signal ?? fetchRun.signal, (own, onBytes) => fetchCellAudio({
    projectId: ctx.projectId,
    fileId: cell.fileId,
    audioId: frontier.audioId,
    ext: frontier.ext,
    getSyncToken: audioSyncTokenFetcherForSession(ctx.session),
    signal: own,
    onBytes,
    orLastFailure: !fresh,
  })).catch((e: unknown) => noteMissing(url, e))
  // A quality-swapped twin is never written through (fetchFullBlobUrl's rule).
  // (Stage 2 review, finding 10): once its copy is there, a download fetched
  // ahead lets go of its bytes (`wroteThrough`).
  if (!swapped) {
    void audioCachePut(frontier.audioId, frontier.ext, bytes)
      .then(() => audioCacheHas(frontier.audioId, frontier.ext))
      .then((has) => { if (has) wroteThrough(url) }, () => { /* not kept: held, and counted */ })
  }
  return bytes
}

/** (Browser re-check, D): the clips a line opening asked for afresh, until their download is asked for. */
const freshAsks = new Set<string>()

/** The clips this run knows the device has: fetching ahead leaves them be
 *  (their decode reads them from there when it is due). Forgotten at every
 *  jump, Stop and file switch, with what was out (`abortFetches`). */
const onDeviceUrls = new Set<string>()

/** The device now has `url`'s bytes: a landed download fetched ahead lets them go. */
function wroteThrough(url: string): void {
  onDeviceUrls.add(url)
  const f = memoryBytesInFlight.get(url)
  if (!f) return
  if (f.landed) memoryBytesInFlight.delete(url)
  else f.onDevice = true
}

/** The bytes held by downloads fetched ahead that the device could not keep. */
function heldAheadBytes(): number {
  let n = 0
  for (const f of memoryBytesInFlight.values()) n += f.heldBytes ?? 0
  return n
}

/** @internal — what fetching ahead holds in memory (stage 2 review, finding 10). */
export function __heldAheadBytesForTests(): number {
  return heldAheadBytes()
}

/**
 * AQU-2501 (stage 1): bytes [start, end) of a clip — a window of a long WAV:
 * the device's copy, or that range fetched (memory-windows.ts). Nothing else
 * of the recording is read, or kept. Null when there is none to read.
 */
async function loadMemoryRange(url: string, cell: CellData, ctx: PlayContext, start: number, end: number): Promise<Uint8Array | null> {
  const parsed = parseFrontierAudioUrl(url)
  if (!parsed) return null
  if (!ctx.session.jwt) throw new Error("Sign in to play audio")
  let here: Uint8Array | null = null
  try {
    here = await audioCacheGetRange(parsed.audioId, parsed.ext, start, end)
  } catch { /* no cache to read: the network */ }
  if (here) {
    noteProgress(url)
    return here
  }
  // (Stage 1 review, finding 13): answered whole once, and not kept on the
  // device: it is not read a range at a time from the network again.
  if (servedWhole.has(url)) throw new Error("audio fetch: this file is not served a range at a time")
  try {
    const bytes = await withPatience(url, fetchRun.signal, (own, onBytes) => fetchCellAudioRange({
      projectId: ctx.projectId,
      fileId: cell.fileId,
      audioId: parsed.audioId,
      ext: parsed.ext,
      getSyncToken: audioSyncTokenFetcherForSession(ctx.session),
      start,
      end,
      signal: own,
      onBytes,
    }))
    return bytes.byteLength > 0 ? bytes : null
  } catch (e) {
    if (!(e instanceof WholeFileAnswer)) noteMissing(url, e)
    // The whole file came back: that is its one download. It is kept on the
    // device, and every window after this one is read from there.
    servedWhole.add(url)
    await audioCachePut(parsed.audioId, parsed.ext, e.bytes)
    return start < e.bytes.byteLength ? e.bytes.slice(start, end) : null
  }
}

// ── AQU-2501 (stage 2 review, findings 2 and 3): THE PATIENCE ─────────────
// The patience for a thing is HOLD_PATIENCE_MS during which THAT thing made no
// progress; progress of anything else does not reset it. Progress is known
// for each kind of load by the address it reads (a take's clip):
//   - a whole download, a range read (a window of a long WAV, or its header):
//     its bytes arriving, and its last byte;
//   - a read from the device's copy: it coming back;
//   - a decode, which reports nothing: none — so its patience is counted from
//     its bytes being complete (the load's last progress).
// A HOLD moves past a thing that has run out of patience since the hold
// began (`patienceLeftMs`), and that thing's loads are aborted
// (`abortLoadsOf`): they free their download slots and leave nothing behind
// (finding 1); the next need asks again. With the slots always given to the
// soonest-due takes (`pumpFetches`), a connection that stalls without failing
// can never starve every later take. (A load is never given up on by a timer
// of its own: one waiting its turn on a slow link, or in the browser's own
// queue, makes no progress without having stalled.)

/** When each address a run reads last made progress (performance.now()). */
const progressAt = new Map<string, number>()

function noteProgress(url: string): void {
  progressAt.set(url, performance.now())
}

/** The patience a hold that began (or was played again) at `since` has left
 *  for the thing read from `url` (null: a thing with no load of its own — the
 *  audio clock, a take on a player — counted from `since`). ≤ 0: run out. */
function patienceLeftMs(since: number, url: string | null): number {
  const last = Math.max(since, url != null ? progressAt.get(url) ?? -Infinity : -Infinity)
  return HOLD_PATIENCE_MS - (performance.now() - last)
}

/** The loads out, by the address they read. */
const loadsOut = new Map<string, Set<AbortController>>()

/**
 * Run one network load of `url`: its bytes and its end are its progress, and
 * it can be aborted with the run (`run`) or by a hold that gave up on it
 * (`abortLoadsOf`).
 */
async function withPatience<T>(url: string, run: AbortSignal, go: (signal: AbortSignal, onBytes: () => void) => Promise<T>): Promise<T> {
  const own = new AbortController()
  const onRun = (): void => own.abort()
  if (run.aborted) own.abort()
  else run.addEventListener("abort", onRun)
  const out = loadsOut.get(url) ?? new Set<AbortController>()
  out.add(own)
  loadsOut.set(url, out)
  try {
    const got = await go(own.signal, () => noteProgress(url))
    noteProgress(url) // complete: a decode's patience is counted from here
    return got
  } catch (e) {
    // (Stage 2 fix review, finding 1): FAILED, not aborted — not asked for
    // again until its own line opens, or the run jumps (`failedUrls`).
    if (!own.signal.aborted && !(e instanceof WholeFileAnswer)) failedUrls.add(url)
    throw e
  } finally {
    run.removeEventListener("abort", onRun)
    out.delete(own)
    if (out.size === 0 && loadsOut.get(url) === out) loadsOut.delete(url)
  }
}

/** A hold gave up on what `url` holds: its loads are aborted, freeing their slots. */
function abortLoadsOf(url: string | null | undefined): void {
  if (url == null) return
  for (const c of [...(loadsOut.get(url) ?? [])]) c.abort()
}

/** Files a range request was answered whole for (a 200): kept on the device. */
const servedWhole = new Set<string>()

/**
 * AQU-2501 (stage 2 review, finding 1): the clips this run asked for that the
 * store says are not there (a 404) — known never to come, so a hold moves past
 * at once (the player path then says why: the line's "missing" state, or the
 * notice). Not a mark on the take in memory: it is forgotten at every jump,
 * Stop and file switch (`abortFetches`), and the next need asks again.
 */
const missingUrls = new Set<string>()

/**
 * AQU-2501 (stage 2 fix review, finding 1): the clips whose read FAILED this
 * run (a server error, a dropped connection — not an abort, which is asked for
 * again at once). Each is asked for again only when its own line opens
 * (`decodeAhead`'s `fresh`), or after a jump or Stop (`abortFetches`) — never
 * by fetching ahead, nor on every beat while a hold waits for it, which sent
 * hundreds of requests a second at a server that was failing. Not read by
 * `memoryHolds`: the take is still memory's, waited for, and given up on by
 * the hold's one patience. (Re-check review, finding 2): the downloads' own
 * memory of a failure, for the warmer, the waveform and fetching ahead
 * (upload.ts), is forgotten at the same moments.
 */
const failedUrls = new Set<string>()

/** A read of `url` failed: a 404 is noted for the run; any failure rethrown. */
function noteMissing(url: string, e: unknown): never {
  if (isMissingAudioError(e)) missingUrls.add(url)
  throw e
}

/**
 * AQU-2501 (stage 1 review, finding 8): the downloads and range reads this run
 * has out. Stop, a jump and a file switch abort them all — a long download
 * used to carry on after Stop, and a window fetched after a seek landed, and
 * was decoded, for nothing.
 */
let fetchRun = new AbortController()

/**
 * What a hold waits for is asked for afresh, once, as at its line opening: its
 * take into memory, its take's player made again if that failed, and what
 * else the moment needs. (Play into a hold; the failures forgotten while it
 * holds.)
 */
function progGateAskAfresh(gate: ProgGate): void {
  const ctx = activeContext
  if (!ctx || progGate !== gate) return
  const slot = programme?.byCellId.get(gate.cellId)
  if (gate.memoryTake) decodeAhead(gate.memoryTake.plan, gate.memoryTake.cell, ctx, slot?.startSec, true)
  else if (slot && gate.dueTarget && gate.pending.has("target") && !progMainEntry(gate.cellId)) {
    // Its player failed and was let go: made again (its line opening's own ask).
    const cell = ctx.cells.find((c) => c.id === gate.cellId)
    const target = cell ? progTargetFor(cell) : null
    if (cell && target) progCueTarget(slot, cell, target, Math.max(0, gate.into - (slot.targetLeadSec ?? 0)), gate)
  }
  for (const n of [...gate.needs]) n.want?.(true)
  progGateRecheck(gate)
}

/**
 * AQU-2501 (third browser run, item 1): the network back — the browser says
 * so. The failed reads are forgotten, as at a Stop or a jump (one rule: "a
 * failed read is asked again when its line opens, or after a jump or Stop, or
 * once the network is back"), and a line on hold now is asked for again at
 * once. One ask per event. (Review of da4da3102): its patience is counted
 * from the first time the network came back during that hold, and not again:
 * with a connection that flaps (an `online` every 2 s, the server still
 * failing) the line stayed on "loading" for ever. A hold ends at most the
 * patience after the network first came back.
 */
function progBackOnline(): void {
  failedUrls.clear()
  forgetTakeFailures()
  const gate = progGate
  if (timingMode !== "audioFirst" || !gate || !gate.wantPlay) return
  if (!gate.patienceFromOnline) {
    gate.patienceFromOnline = true
    if (gate.timer != null) clearTimeout(gate.timer)
    gate.since = performance.now()
    gate.timer = setTimeout(() => progGateTimeout(gate), HOLD_PATIENCE_MS)
  }
  progGateAskAfresh(gate)
}
{
  // One listener for the page's life — the one a hot reload made before is let go.
  const page = globalThis as { addEventListener?: (type: string, fn: () => void) => void; removeEventListener?: (type: string, fn: () => void) => void; __aqQueueOnline?: () => void }
  if (page.__aqQueueOnline) page.removeEventListener?.("online", page.__aqQueueOnline)
  page.__aqQueueOnline = progBackOnline
  page.addEventListener?.("online", progBackOnline)
}

function abortFetches(): void {
  // (Stage 3 review round): the one place a jump, a Stop or a new file
  // forgets what this run left out, and which lines it has named.
  progLeftOut.clear()
  progCarried.clear()
  progSaidSkipped.clear()
  fetchRun.abort()
  fetchRun = new AbortController()
  missingUrls.clear() // (finding 1): asked again from the new place
  failedUrls.clear()
  forgetTakeFailures() // (re-check review, finding 2): the downloads' own memory of failures, with playback's
  freshAsks.clear()
  onDeviceUrls.clear()
  // Those still waiting their turn resolve to nothing (their run is over).
  for (const f of memoryBytesInFlight.values()) if (!f.started) f.start()
  memoryBytesInFlight.clear()
}

/** A clip just landed in memory: re-aim whichever timer schedules clips. */
function memoryClipLanded(): void {
  if (timingMode === "audioFirst") {
    // AQU-2501 (stage 2): what a hold waits for may be what landed.
    if (progGate) progGateRecheck(progGate)
    if (progLayersMayPlay()) progAimLayerTimer(progLiveSec())
    progScheduleNextTake() // AQU-2501: a line's own take, on its sample
    return
  }
  dubRecheckHold() // AQU-2501 (stage 2)
  aimDueTimer()
}

/**
 * Start (or cue, while the transport is paused) a fire from memory. With
 * `aheadOfSec` it is handed to the mixer before its start: it starts on the
 * context clock at the moment the master's clock reaches that second, or — a
 * timer that woke late — joins it that much into the clip. "over": nothing of
 * it is left to play.
 */
function startFromMemory(
  entry: OverlayEntry,
  plan: FirePlan,
  sound: MemorySound,
  aheadOfSec: number | null,
): "started" | "over" | "unavailable" {
  const out = peekOutputContext()
  if (!out) return "unavailable"
  // The same test a player's autostart makes (wireOverlayElement).
  const sounding = entry.layer
    ? progLayersMayPlay()
    : progRunning() || Boolean(currentAudio && !currentAudio.paused) || externalDubsRunning()
  let clipSec = plan.startAtClipSec
  let when: number | undefined
  const clock = aheadOfSec != null && sounding
    ? entry.layer ? { sec: progLiveSec(), rate: progress.rate || 1 } : memoryAheadClock()
    : null
  // AQU-2501 (Sam, Nov 9): following the recordings a layer goes on the
  // programme's clock: on the very sample its place gives it, or — that
  // already gone by — joined where the programme is, never a beat behind it.
  const onClock = entry.layer && plan.layer && sounding
    ? progAudioAt(plan.layer.startSec + (plan.startAtClipSec - plan.layer.clipStartSec))
    : null
  if (onClock != null) {
    const soonest = out.currentTime + SCHEDULE_AHEAD_SEC
    if (onClock >= soonest) when = onClock
    else {
      clipSec += (soonest - onClock) * (progress.rate || 1)
      when = soonest
    }
  } else if (aheadOfSec != null && clock) {
    const leadSec = (aheadOfSec - clock.sec) / (clock.rate || 1)
    if (leadSec > 0) when = out.currentTime + Math.min(leadSec, 1)
    else clipSec += -leadSec * (clock.rate || 1)
  } else {
    // Fired at its moment: a layer joins where its line is by now.
    clipSec = layerJoinSec(plan, clipSec)
  }
  if (plan.stopAtClipSec != null && clipSec >= plan.stopAtClipSec - SAME_MOMENT_SEC) return "over"
  const att = activeContext?.cells.find((c) => c.id === entry.cellId)?.attachments?.[entry.audioId]
  // (Stage 2 review, finding 12): joined partway into what it keeps — late, or
  // where a hold or a seek put it — it fades in, so the join does not click.
  const keptFrom = plan.layer ? plan.layer.clipStartSec : plan.joinPieces ? clipSec : (att?.trimStartMs ?? 0) / 1000
  const voice = createMemoryVoice({
    sound,
    trackKey: entry.slot,
    level: entryLevel(entry, plan.joinPieces),
    atSec: clipSec,
    stopAtSec: plan.stopAtClipSec,
    muted: !slotAudible(audibility, entry.slot),
    joins: clipSec > keptFrom + 0.001,
  })
  if (!voice) return "unavailable"
  entry.memory = { voice, plan, dueSec: when != null ? (aheadOfSec ?? (onClock != null ? plan.layer!.startSec : null)) : null }
  voice.onended = () => {
    noteHeardToEnd(entry) // AQU-2501 (Nov 19)
    removeOverlayEntry(entry)
    progOnTargetFinished(entry, "ended")
  }
  if (entry.layer) progHoldWhenStarved(entry, voice) // AQU-2501 (stage 2)
  if (sounding) voice.play(when)
  return "started"
}

/**
 * The master's clock, when the clips in `memoryAhead` are timed on it: a
 * film's, or a recording's, whose seconds are the file's. A line's take
 * playing as the master (a line with no recording under it) runs on its own
 * clock from 0, which no take on the file's clock can be timed against — so
 * nothing is handed to the mixer ahead on it, and its clips fire at their
 * moment, from memory when they are there.
 */
function memoryAheadClock(): { sec: number; rate: number } | null {
  const clock = liveDubClock()
  if (!clock || externalDubs) return clock
  return queueClockIsFileTime(activeContext?.cells[currentIndex]) ? clock : null
}

/**
 * The speed moved off 1×: a clip sounding from memory is handed to a player at
 * its place, which keeps its pitch as it changes speed. One not sounding yet
 * just goes: it fires on a player at its moment. (Review, Nov 9: the same for
 * one resumed after the audio context stopped running — entryPlay.)
 */
function handMemoryToPlayer(entry: OverlayEntry): void {
  const memory = entry.memory
  if (!memory) return
  if (memory.voice.pending()) {
    removeOverlayEntry(entry)
    return
  }
  const at = memory.voice.positionSec()
  removeOverlayEntry(entry)
  executeFire({ ...memory.plan, startAtClipSec: at, exclusive: false })
}

// ── AQU-2501 (stage 2): the hold, following the source ──────────────────────
// The master — the source recording on the queue's own player, or the film
// (or the clock of a file with neither) through its registered controller —
// is the clock, so a hold pauses the master, through its own pause, and the
// takes sounding over it with it; when what was due is ready the master plays
// on and the take comes in on its moment, from memory. Decided as the take's
// moment comes near (MEMORY_LEAD_SEC ahead, the hand-over to the mixer), so
// the master stops a moment early rather than run past it. The same one
// "loading" rule and one patience as following the recordings.

/** What the master is held for: takes due that memory can hold and does not
 *  yet, or the audio clock asleep. Null: not held. */
interface DubHold {
  plans: FirePlan[]
  /** (Stage 2 review, finding 9): the plans held at their own moment (a fire
   *  due now: at Play, after a seek, at a tick) — fired from memory when the
   *  hold ends; the rest come in through the hand-over ahead (`memoryAhead`). */
  now: Set<FirePlan>
  /** (Stage 2 review, finding 6): does the person mean the master to play?
   *  A Pause during the hold sticks (false); a Play resumes into it (true). */
  wantPlay: boolean
  /** When it began to wait (or was played again): each take's patience is
   *  counted from here, or from its own last progress (findings 2 and 3). */
  since: number
  saidLoading: boolean
  loadingTimer: ReturnType<typeof setTimeout> | null
  patience: ReturnType<typeof setTimeout> | null
  beat: ReturnType<typeof setInterval> | null
}
let dubHold: DubHold | null = null

/** Is the take this plan fires ready to start on its moment? */
function dubReady(plan: FirePlan): boolean {
  const cell = activeContext?.cells.find((c) => c.id === plan.cellId)
  if (!cell || !memoryHolds(plan, cell)) return true // a player plays it, as before
  return memorySoundFor(plan, cell) != null && memoryPlaybackReady()
}

/** Should this fire hold the master rather than play late or on a player?
 *  (Stage 2 review, finding 9): whatever the master is doing — playing,
 *  about to start, or paused (a hold then waits for the person's Play). It
 *  used to hold only a master already playing, so the take due at Play or
 *  just after a seek started on a cold player. */
function dubMustHold(plan: FirePlan): boolean {
  if (timingMode === "audioFirst" || plan.layer || progLeftOut.has(overlayPieceKey(plan.cellId, plan.slot, plan.audioId))) return false
  return !dubReady(plan)
}

/** (Finding 9): the queue's own recording is being started (Play, a seek
 *  while it plays): the takes due there are fired while it is still paused. */
let dubStarting = false

/** Does the person mean the master to play — playing, held, or about to start? */
function dubMeansPlay(): boolean {
  if (dubHold) return dubHold.wantPlay
  if (externalDubs) return externalDubs.playing
  return Boolean(currentAudio && !currentAudio.paused) || dubStarting
}

/** The master stops for the hold — its own pause (a film's or the clock's
 *  through its controller) — and everything sounding over it with it. */
function dubHoldMaster(): void {
  clearDueTimer()
  if (externalDubs) {
    getVideoController()?.hold?.(true)
    for (const e of [...overlayPool]) entryPause(e)
  } else if (currentAudio && !currentAudio.paused) currentAudio.pause()
}

/** What the person sees (finding 6): while they mean it to play, "playing"
 *  and then "loading" by the one rule — never "paused"; once they paused it,
 *  "paused". The same for the queue's own recording, a film and the clock. */
function dubHoldShow(hold: DubHold): void {
  const shown = hold.wantPlay ? (hold.saidLoading ? "loading" : "playing") : null
  if (externalDubs) {
    setTransportHeld(shown)
    return
  }
  const cellId = activeContext?.cells[currentIndex]?.id ?? hold.plans[0]?.cellId
  if (cellId) setState({ kind: shown ?? "paused", cellIndex: currentIndex, cellId })
}

function dubHoldStopWaiting(hold: DubHold): void {
  if (hold.loadingTimer != null) clearTimeout(hold.loadingTimer)
  if (hold.patience != null) clearTimeout(hold.patience)
  hold.loadingTimer = null
  hold.patience = null
}

/** The hold waits, from now: the one "loading" rule and the one patience. */
function dubHoldWait(hold: DubHold): void {
  dubHoldStopWaiting(hold)
  hold.since = performance.now()
  hold.saidLoading = false
  hold.loadingTimer = setTimeout(() => {
    if (dubHold !== hold) return
    hold.loadingTimer = null
    hold.saidLoading = true
    dubHoldShow(hold)
  }, HOLD_SAYS_LOADING_MS)
  hold.patience = setTimeout(() => dubHoldPatience(hold), HOLD_PATIENCE_MS)
  dubHoldShow(hold)
}

/** The one patience, per take (stage 2 review, findings 2 and 3): each one
 *  not ready is moved past once IT has made no progress for HOLD_PATIENCE_MS. */
function dubHoldPatience(hold: DubHold): void {
  if (dubHold !== hold || !hold.wantPlay) return
  hold.patience = null
  // The clock still asleep: paused, and the person told Play carries on.
  if (!memoryPlaybackReady()) {
    const left = patienceLeftMs(hold.since, null)
    if (left > 0) {
      hold.patience = setTimeout(() => dubHoldPatience(hold), left)
      return
    }
    dubEndHold(false)
    sayTapToHear()
    return
  }
  let next = Infinity
  for (const p of [...hold.plans]) {
    if (dubReady(p)) continue
    const left = patienceLeftMs(hold.since, p.url)
    if (left > 0) {
      next = Math.min(next, left)
      continue
    }
    hold.plans.splice(hold.plans.indexOf(p), 1)
    progLeftOut.add(overlayPieceKey(p.cellId, p.slot, p.audioId))
    abortLoadsOf(p.url)
    progSaySkipped(p.cellId)
  }
  if (hold.plans.every(dubReady)) dubEndHold(true)
  else hold.patience = setTimeout(() => dubHoldPatience(hold), next)
}

/** Hold the master for `plan`'s take; `now`: a fire due at this moment. */
function dubHoldFor(plan: FirePlan, now = false): void {
  const cell = activeContext?.cells.find((c) => c.id === plan.cellId)
  const ctx = activeContext
  // (Stage 2 fix review, finding 1): its moment come — one whose read failed
  // is asked for again, once; asked ahead, or again while held, it is not.
  const fresh = now && !dubHold?.plans.some((p) => p.cellId === plan.cellId && p.audioId === plan.audioId && dubHold!.now.has(p))
  if (cell && ctx) decodeAhead(plan, cell, ctx, undefined, fresh)
  if (dubHold) {
    const i = dubHold.plans.findIndex((p) => p.cellId === plan.cellId && p.audioId === plan.audioId)
    if (i < 0) dubHold.plans.push(plan)
    // Held ahead and now due at its moment: it is fired when the hold ends.
    else if (now && !dubHold.now.has(dubHold.plans[i])) dubHold.plans[i] = plan
    if (now) dubHold.now.add(plan)
    return
  }
  const hold: DubHold = {
    plans: [plan], now: new Set(now ? [plan] : []), wantPlay: dubMeansPlay(), since: performance.now(),
    saidLoading: false, loadingTimer: null, patience: null, beat: null,
  }
  dubHold = hold
  publishHeld()
  // The person's Play and Pause on a film or the clock come here while it holds.
  setHeldIntentListener(dubHoldWant)
  dubHoldMaster()
  // Paused (finding 9): it only waits for the person's Play — no "loading",
  // no patience, until then.
  if (hold.wantPlay) dubHoldWait(hold)
  else dubHoldShow(hold)
  // The audio clock has no event of its own here: looked at on a beat.
  hold.beat = setInterval(dubRecheckHold, PROG_ENDSTOP_MS)
}

/**
 * (Stage 2 review, finding 6): the person's Pause (false) or Play (true)
 * while held — the bar, Space, a media key, the film's own controls. A Pause
 * sticks: the patience stops, and the bar says "paused". A Play carries on
 * if what the hold waits for is here by now, or holds on — the master
 * stopped again if it was started another way — and waits by the one rule.
 */
function dubHoldWant(play: boolean): void {
  const hold = dubHold
  if (!hold) return
  const was = hold.wantPlay
  hold.wantPlay = play
  if (!play) {
    dubHoldStopWaiting(hold)
    dubHoldShow(hold)
    return
  }
  if (hold.plans.every(dubReady)) {
    dubEndHold(true)
    return
  }
  dubHoldMaster()
  if (!was) dubHoldWait(hold)
}

/** Everything the master was held for is ready: it plays on (if the person
 *  still means it to). */
function dubRecheckHold(): void {
  const hold = dubHold
  if (!hold) return
  if (hold.plans.every(dubReady)) {
    dubEndHold(hold.wantPlay)
    return
  }
  // (Stage 2 review, finding 1): what is still to come is asked for again —
  // a load aborted or failed since is started afresh.
  const ctx = activeContext
  if (!ctx) return
  for (const p of hold.plans) {
    const cell = ctx.cells.find((c) => c.id === p.cellId)
    if (cell && !dubReady(p)) decodeAhead(p, cell, ctx)
  }
}

/** Let go of the hold's timers and channels; the caller says what plays. */
function dubDropHold(): DubHold | null {
  const hold = dubHold
  if (!hold) return null
  dubHold = null
  publishHeld()
  dubHoldStopWaiting(hold)
  if (hold.beat != null) clearInterval(hold.beat)
  setHeldIntentListener(null)
  if (externalDubs) setTransportHeld(null)
  return hold
}

/** The hold is over: the master plays on (`play`), or stays paused. */
function dubEndHold(play: boolean): void {
  const hold = dubDropHold()
  if (!hold) return
  // (Finding 9): the takes it held at their own moment come in now, from
  // memory, with the master — cued, and started with it.
  const now = hold.plans.filter((p) => hold.now.has(p))
  const key = (p: FirePlan) => overlayPieceKey(p.cellId, p.slot, p.audioId)
  // …and are no longer handed over ahead as well (they would start twice).
  if (now.length > 0) memoryAhead = memoryAhead.filter((m) => !now.some((p) => key(p) === key(m.plan)))
  for (const p of now) executeFire({ ...p, exclusive: false })
  if (externalDubs) {
    getVideoController()?.hold?.(false, play)
    if (play) for (const e of [...overlayPool]) entryPlay(e)
    return
  }
  const cellId = activeContext?.cells[currentIndex]?.id
  if (!play) {
    if (cellId) setState({ kind: "paused", cellIndex: currentIndex, cellId })
    return
  }
  if (currentAudio?.paused) void currentAudio.play().catch(() => { /* user-driven */ })
}

/** Following the source, the master plays (again): everything over it plays
 *  with it — unless the audio clock is asleep under the takes in memory, when
 *  the master is held for it instead (they would sound nothing). */
function dubPlayPool(): void {
  if (!memoryPlaybackReady()) {
    const inMemory = overlayPool.filter((e) => e.memory)
    if (inMemory.length > 0) {
      for (const e of inMemory) dubHoldFor(e.memory!.plan)
      for (const e of overlayPool) if (!e.memory) entryPause(e)
      return
    }
  }
  for (const e of [...overlayPool]) entryPlay(e)
}

/** A jump, a stop, a file switch or the film going away while held: the hold
 *  is let go (what comes next decides what plays). */
function dubLetGoHold(): void {
  if (!dubDropHold()) return
  if (externalDubs) getVideoController()?.hold?.(false, false)
}

/**
 * Under a recording or a film: hand every clip in memory due within
 * MEMORY_LEAD_SEC to the mixer now, timed to start on its own sample. Fired by
 * the same planner at the same second as a player would be, so it is the same
 * piece, joined at the same place, with the same end.
 */
function scheduleMemoryAhead(): void {
  const clock = memoryAheadClock()
  if (!clock || memoryAhead.length === 0) return
  const sounding = soundingKeys()
  const keep: typeof memoryAhead = []
  for (const m of memoryAhead) {
    const leadSec = m.dueSec - clock.sec
    if (leadSec > MEMORY_LEAD_SEC + TIMER_SLACK_SEC) {
      keep.push(m)
      continue
    }
    // Already gone by: its own tick fires it, joined late, as it always did.
    if (leadSec < -TIMER_SLACK_SEC) continue
    if (sounding.has(overlayPieceKey(m.plan.cellId, m.plan.slot, m.plan.audioId))) continue
    // AQU-2501 (stage 2): not ready a moment before its moment: the master
    // holds here, and it comes in on its moment when the master plays on.
    if (dubMustHold(m.plan)) {
      keep.push(m)
      dubHoldFor(m.plan)
      continue
    }
    executeFire(m.plan, { aheadOfSec: m.dueSec })
    // A take handed over ahead moves "what is next" as much as a fired one,
    // but the film's tick never fires it, so it asks for the next takes itself
    // (on the next tick: `memoryAhead` is replaced just below). Without this a
    // film at 1× held for every third line, whose take was never asked for.
    // Under the queue's own recording the due line restocks already
    // (fireDueQueueDubs → applyTargetOverlays).
    if (externalDubs) externalDubs.restock = true
  }
  memoryAhead = keep
}

// ── AQU-1767: the next piece, made ready while this one plays ───────────────
// A dub's player is made when the dub is due, and a fresh element takes time to
// sound — about a fifth of a second in Safari — so the piece after a cut began
// audibly after its waveform did (Sam's walk, 2026-10-15). While a piece plays,
// the one after it is resolved, made, loaded and parked at its start; when it
// is due it is adopted and only has to play.

interface StashedDub {
  element: HTMLAudioElement | null
  objectUrl: string | null
  stopAtClipSec: number | null
  /** When it is due on the master's clock, for the timer that fires it then. */
  dueSec: number | null
}
const dubStash = new Map<string, StashedDub>()
const stashKey = (cellId: string, slot: string, audioId: string) => `${cellId}|${slot}|${audioId}`

/** A dub to make ready ahead of its turn: one take, or one piece of a cut take. */
interface DubStock {
  cellId: string
  slot: string
  audioId: string
  url: string
  startAtClipSec: number
  stopAtClipSec: number | null
  dueSec?: number
}

function stockNextPiece(plan: Extract<TargetOverlayPlan, { kind: "fire" }>, cell: CellData, ctx: PlayContext): void {
  if (plan.nextPiece) stockDub({ cellId: plan.cellId, slot: plan.slot, ...plan.nextPiece, dueSec: plan.nextDueSec }, cell, ctx)
}

/** Resolve, make and load one dub's player, parked at its start, in the stash. */
function stockDub(next: DubStock, cell: CellData, ctx: PlayContext): void {
  // Following the recordings no player is made ready ahead (stage 3): a take
  // memory cannot hold starts when its player starts.
  if (timingMode === "audioFirst") return
  // AQU-2471: a short clip is decoded into memory instead, and once it is
  // there it needs no player made ready for it. AQU-2501 (stage 1): nor while
  // it is on its way — a player is made ready only for a clip memory cannot hold.
  decodeAhead(next, cell, ctx, next.dueSec)
  if (memoryHolds(next, cell)) return
  const key = stashKey(next.cellId, next.slot, next.audioId)
  const had = dubStash.get(key)
  if (had && had.stopAtClipSec === next.stopAtClipSec) {
    if (next.dueSec != null) had.dueSec = next.dueSec
    return
  }
  if (had) disposeStashed(key)
  // AQU-2471 (review, Nov 9): a player made ready counts against the ceiling,
  // so at the ceiling none is made: the clip gets its player when it is due.
  // (Second browser pass): nor in the seat kept for the next line's take.
  if (playerCount() + seatKeptForNextTake() >= playerCeiling()) return
  const stash: StashedDub = { element: null, objectUrl: null, stopAtClipSec: next.stopAtClipSec, dueSec: next.dueSec ?? null }
  dubStash.set(key, stash)
  void (async () => {
    let resolved: ResolvedAudioSrc
    try {
      resolved = await resolveAudioSrc(next.url, ctx.projectId, cell.fileId, ctx.session, cell)
      resolved = await prepareDubClip(resolved, next.startAtClipSec, next.stopAtClipSec, cell, ctx)
    } catch {
      if (dubStash.get(key) === stash) dubStash.delete(key)
      return
    }
    if (dubStash.get(key) !== stash) {
      if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
      return
    }
    const el = new Audio(resolved.src)
    el.preload = "auto"
    stash.element = el
    stash.objectUrl = resolved.objectUrl
    el.onerror = () => { if (dubStash.get(key) === stash) disposeStashed(key) }
    // Parked at its start; never seek a clip whose length is unknown.
    el.onloadedmetadata = () => {
      if (next.startAtClipSec > 0 && Number.isFinite(el.duration)) {
        el.currentTime = Math.min(next.startAtClipSec, el.duration)
      }
      // Ready now: if it is the next to start, the timer can aim at it.
      if (dubStash.get(key) === stash) aimDueTimer()
    }
  })()
}

/** This fire's own player, if one was made and loaded for it — taken out of the stash. */
function takeStashedDub(plan: Extract<TargetOverlayPlan, { kind: "fire" }>): { element: HTMLAudioElement; objectUrl: string | null } | null {
  const key = stashKey(plan.cellId, plan.slot, plan.audioId)
  const stash = dubStash.get(key)
  if (!stash?.element || stash.element.error != null || stash.element.readyState < 1 || stash.stopAtClipSec !== plan.stopAtClipSec) return null
  dubStash.delete(key)
  const { element } = stash
  element.onerror = null
  element.onloadedmetadata = null
  return { element, objectUrl: stash.objectUrl }
}

function disposeStashed(key: string): void {
  const stash = dubStash.get(key)
  dubStash.delete(key)
  if (!stash) return
  if (stash.element) {
    stash.element.onerror = null
    stash.element.onloadedmetadata = null
    stash.element.pause()
    stash.element.src = ""
  }
  if (stash.objectUrl) URL.revokeObjectURL(stash.objectUrl)
}

function disposeDubStash(): void {
  for (const key of [...dubStash.keys()]) disposeStashed(key)
  memoryAhead = []
  clearDueTimer()
}

// ── The next lines' takes, made ready ahead of their turn ───────────────────
// The piece after a cut was made ready while the one before it played, but a
// LINE's take was still made when it came due, and a fresh player is slow to
// sound: in Safari's engine every line started about a tenth of a second
// behind its waveform, against half that for a piece made ready (measured
// 2026-10-15). So after every plan, each track's next takes to start — the
// next lines' takes, and a cut take's next piece — are made and parked the
// same way, and whatever is no longer among them is let go. A jump or a stop
// throws the lot away with the overlays (disposeAllOverlays); the plan that
// follows stocks afresh from wherever the playhead landed.

/** How many takes ahead each track keeps ready: the next to start and the one
 *  after it, so a short take is not over before its successor has loaded. */
const STOCK_AHEAD = 2

/** A take (or piece) still to start on one track, and — AQU-2471 — the plan
 *  that fires it at its start, for a clip played from memory. */
type UpcomingDub = DubStock & { dueSec: number; plan: FirePlan | null }

/** Every take (or piece) on one track that starts after `atSec`, soonest first. */
function upcomingDubs(
  cells: CellData[],
  atSec: number,
  opts?: TargetOverlayOptions & { slot?: string },
): UpcomingDub[] {
  const slot = opts?.slot ?? RECORDING_SLOT
  const upcoming: UpcomingDub[] = []
  for (let i = 0; i < cells.length; i++) {
    // AQU-2432 (review, Nov 9): what sounds now is looked past, piece by piece,
    // to the first one still ahead — so a piece dragged over the one before it
    // is made ready as itself, for its own start, and one already sounding in
    // the overlap is not made ready a second time.
    const heard = new Set<string>()
    for (let n = 0; n < 64; n++) {
      const now = planTargetOverlay(cells, i, heard, "advance", atSec, opts)
      if (now.kind === "arm") {
        const due = planTargetOverlay(cells, i, heard, "advance", now.dueSec, opts)
        if (due.kind !== "fire") break
        const { cellId, audioId, url, startAtClipSec, stopAtClipSec } = due
        upcoming.push({ cellId, slot, audioId, url, startAtClipSec, stopAtClipSec, dueSec: now.dueSec, plan: due })
        break
      }
      if (now.kind !== "fire") break
      // Sounding now: its next piece is what this line starts next.
      heard.add(overlayKey(now.cellId, slot))
      heard.add(overlayPieceKey(now.cellId, slot, now.audioId))
    }
  }
  return upcoming.sort((a, b) => a.dueSec - b.dueSec)
}

/**
 * The takes (or pieces) on one track that start next after `atSec`, soonest
 * first, at most STOCK_AHEAD. Asked of the same planner that fires them, at
 * their own due second, so what is made ready is exactly what will be fired —
 * the same piece, the same start in the clip, the same end.
 */
export function planUpcomingDubs(
  cells: CellData[],
  atSec: number,
  opts?: TargetOverlayOptions & { slot?: string },
): Array<DubStock & { dueSec: number }> {
  return upcomingDubs(cells, atSec, opts).slice(0, STOCK_AHEAD).map(({ plan: _plan, ...stock }) => stock)
}

/** Keep each track's next takes made and loaded; let go of every other.
 *  AQU-2471: and every short clip due in the next DECODE_AHEAD_SEC (and
 *  always the next STOCK_AHEAD, however far) decoded into memory — one that
 *  is there needs no player made ready, and is handed to the mixer just
 *  before its start (scheduleMemoryAhead). */
function stockUpcomingDubs(cells: CellData[], atSec: number, opts?: TargetOverlayOptions): void {
  const ctx = activeContext
  if (!ctx || timingMode === "audioFirst" || !Number.isFinite(atSec)) return
  const wanted = new Set<string>()
  const ahead: typeof memoryAhead = []
  const byId = new Map(cells.map((c) => [c.id, c]))
  const fetch: { plan: MemoryPlan; cell: CellData; dueSec: number }[] = []
  for (const slot of targetSlots) {
    const upcoming = upcomingDubs(cells, atSec, { ...opts, slot })
    // AQU-2501 (stage 2): downloaded a minute ahead, decoded a few seconds ahead.
    for (const next of upcoming) {
      if (next.dueSec - atSec > FETCH_AHEAD_SEC) break
      const cell = byId.get(next.cellId)
      if (cell && next.plan) fetch.push({ plan: next.plan, cell, dueSec: next.dueSec })
    }
    // The takes due in the next few seconds, and always the next two however
    // far ahead they are: the line after a long gap (a scene break) is decoded
    // during the gap, never first asked for at its own moment.
    for (const [n, next] of upcoming.entries()) {
      if (n >= STOCK_AHEAD && next.dueSec - atSec > DECODE_AHEAD_SEC) break
      const cell = byId.get(next.cellId)
      if (!cell || !next.plan) continue
      decodeAhead(next.plan, cell, ctx, next.dueSec)
      ahead.push({ plan: next.plan, dueSec: next.dueSec })
    }
    for (const next of upcoming.slice(0, STOCK_AHEAD)) {
      const cell = byId.get(next.cellId)
      if (!cell || memorySoundFor(next, cell)) continue
      wanted.add(stashKey(next.cellId, next.slot, next.audioId))
      stockDub(next, cell, ctx)
    }
  }
  memoryAhead = ahead
  fetchWholeTakesAhead(fetch.sort((a, b) => a.dueSec - b.dueSec), ctx)
  for (const key of [...dubStash.keys()]) if (!wanted.has(key)) disposeStashed(key)
}

/**
 * AQU-2471 (review, Nov 9): the cells changed under a recording or a film — a
 * take was moved, deleted or re-recorded while the file plays. The clips
 * waiting in memory for their start (`memoryAhead`) were planned from the cells
 * as they were, and a stored plan fires as it stands: the take sounded at its
 * OLD place, from its OLD audio, and then again (or not at all) at the new one.
 * A take fired on a player never did this — it is planned afresh on the tick.
 * So the list, and the players made ready, are rebuilt from the cells as they
 * are now (`atSec`: the master's second; null when nothing is running, and the
 * next plan stocks afresh), and a clip already handed to the mixer for a moment
 * still to come is taken back to be planned again.
 */
function replanUpcomingDubs(atSec: number | null, opts?: TargetOverlayOptions): void {
  if (timingMode === "audioFirst") return
  for (const e of [...overlayPool]) if (!e.layer && e.memory?.voice.pending()) removeOverlayEntry(e)
  const cells = activeContext?.cells
  if (!cells || atSec == null || !Number.isFinite(atSec)) {
    memoryAhead = []
    clearDueTimer()
    return
  }
  stockUpcomingDubs(externalDubs ? externalCells(cells) : cells, atSec, opts)
  aimDueTimer()
}

// ── …and fired at its start, not on the tick after it ───────────────────────
// A made-ready take only has to play, but it was still told to on the master's
// next tick: up to 50ms late under the virtual clock, up to 250ms under a
// recording or a film (their timeupdate is ~4Hz) — and a take that late is
// seeked past its start, which stalls Safari as long again. A timer aimed at
// the soonest made-ready take's start fires it then. Each tick re-aims it from
// the live clock; a pause, a jump or a stop drops it.

/** A picture's clock not heard from for this long is not running on: a stalled
 *  film must not have its dubs fired on by a guess. Its ticks are ~4Hz. */
const EXTERNAL_TICK_STALE_MS = 600
let dueTimer: ReturnType<typeof setTimeout> | null = null

function clearDueTimer(): void {
  if (dueTimer != null) {
    clearTimeout(dueTimer)
    dueTimer = null
  }
}

/** The dubbing master's second right now, and its speed — null unless it is running. */
function liveDubClock(): { sec: number; rate: number } | null {
  if (timingMode === "audioFirst") return null
  if (externalDubs) {
    if (!externalDubs.playing || externalDubs.lastTickMs == null) return null
    // The picture's clock arrives in ticks; between them it runs on at the
    // speed the dubs themselves play at.
    const sinceMs = performance.now() - externalDubs.lastTickMs
    if (sinceMs > EXTERNAL_TICK_STALE_MS) return null
    const rate = progress.rate || 1
    return { sec: externalDubs.lastSec + (sinceMs / 1000) * rate, rate }
  }
  if (!currentAudio || currentAudio.paused || state.kind !== "playing") return null
  return { sec: currentAudio.currentTime, rate: currentAudio.playbackRate || 1 }
}

/** Aim the timer at the soonest made-ready take still ahead of the clock.
 *  AQU-2471: or MEMORY_LEAD_SEC before the soonest clip in memory, which is
 *  then handed to the mixer timed on the context clock (scheduleMemoryAhead). */
function aimDueTimer(): void {
  clearDueTimer()
  const clock = liveDubClock()
  if (!clock) return
  let soonest = Infinity
  for (const stash of dubStash.values()) {
    if (stash.element && stash.element.readyState >= 1 && stash.dueSec != null && stash.dueSec > clock.sec && stash.dueSec < soonest) {
      soonest = stash.dueSec
    }
  }
  let memorySec = Infinity
  const cells = activeContext?.cells ?? []
  for (const m of memoryAheadClock() ? memoryAhead : []) {
    if (m.dueSec <= clock.sec || m.dueSec >= memorySec) continue
    const cell = cells.find((c) => c.id === m.plan.cellId)
    // AQU-2501 (stage 2): one not ready yet too — the master holds for it then.
    if (cell && (memorySoundFor(m.plan, cell) || dubMustHold(m.plan))) memorySec = m.dueSec
  }
  const forMemory = memorySec - MEMORY_LEAD_SEC < soonest
  const wakeSec = forMemory ? memorySec - MEMORY_LEAD_SEC : soonest
  if (!Number.isFinite(wakeSec)) return
  const dueSec = soonest
  dueTimer = setTimeout(() => {
    dueTimer = null
    if (forMemory) {
      scheduleMemoryAhead()
      aimDueTimer()
      return
    }
    fireDueAt(dueSec)
  }, Math.max(0, ((wakeSec - clock.sec) / clock.rate) * 1000))
}

function fireDueAt(dueSec: number): void {
  const clock = liveDubClock()
  const ctx = activeContext
  if (!clock || !ctx) return
  if (dueSec - clock.sec > TIMER_SLACK_SEC) {
    aimDueTimer() // woke early against the live clock: aim again
    return
  }
  const atSec = Math.max(clock.sec, dueSec)
  if (externalDubs) {
    // What the picture's next tick would do at this second, without moving
    // its record of the clock (a tick that seemed to go backwards is a scrub).
    const sounding = soundingKeys()
    let fired = false
    for (let i = 0; i < ctx.cells.length; i++) {
      if (externalOnly && !externalOnly.has(ctx.cells[i].id)) continue
      for (const slot of targetSlots) {
        const plan = planTargetOverlay(ctx.cells, i, sounding, "advance", atSec, { masterIsExternal: true, slot })
        if (plan.kind === "fire") {
          executeFire(plan)
          fired = true
        }
      }
    }
    if (fired) stockUpcomingDubs(externalCells(ctx.cells), atSec, { masterIsExternal: true })
  } else {
    // The master's own tick, at this second: it fires the dub, or crosses
    // into the section it belongs to and fires it there — and re-aims.
    queueTickAt?.(atSec)
    return
  }
  aimDueTimer()
}

/**
 * Build and wire a pool entry's element. Shared by the dubbing fire path
 * (autostart: today's exact condition) and the audio-first CUE path
 * (autostart false + onReady — the readiness gate starts sides itself, so a
 * half-loaded dub can never self-start while the source is held). `media` is
 * either a resolved src (fresh element) or an ADOPTED made-ready player (following
 * the source, the stash; following the recordings, the next line's take's, `progReady`).
 */
type OverlayMedia = { resolved: ResolvedAudioSrc } | { element: HTMLAudioElement; objectUrl: string | null }

/**
 * AQU-2471 (review, Nov 9): a pool player is wired once the mixer's context is
 * running, or once it is plain that it will not wake — never more than a
 * quarter of a second after it was first asked (mixer.ts, `mixerWakeWait`).
 * Wired into a context that is only waking, it used to go straight to the
 * output for its whole length: the first take or two of every page in Safari.
 * Meanwhile the entry holds its seat with no player, as it does while its clip
 * resolves, so nothing plays it early. `startAt` is asked after the wait (a
 * layer joins where its line is by then); null: its window went by, it goes.
 */
function wireWhenAwake(
  entry: OverlayEntry,
  media: OverlayMedia,
  startAt: () => number | null,
  opts: { autostart: boolean; onReady?: () => void },
): void {
  const wire = (): void => {
    const at = startAt()
    if (at == null) {
      removeOverlayEntry(entry)
      dropOverlayMedia(media)
      return
    }
    wireOverlayElement(entry, media, at, opts)
  }
  const wait = mixerWakeWait("element" in media ? media.element.currentSrc || media.element.src : media.resolved.src)
  if (!wait) {
    wire()
    return
  }
  void wait.then(() => {
    if (overlayPool.includes(entry) && entry.element == null) wire()
    else dropOverlayMedia(media)
  })
}

/** A player, or a resolved clip, that will not be wired after all. */
function dropOverlayMedia(media: OverlayMedia): void {
  if ("element" in media) {
    const el = media.element
    el.onerror = null
    el.onloadedmetadata = null
    el.pause()
    el.src = ""
    if (media.objectUrl) URL.revokeObjectURL(media.objectUrl)
    return
  }
  if (media.resolved.objectUrl) URL.revokeObjectURL(media.resolved.objectUrl)
}

/** How far off an adopted made-ready player may already be and still be left
 *  alone. Skipping the write costs desync: the dub starts at its stash-time
 *  position while the source is `into` seconds past the verse start, so the
 *  bar bounds how far the two sides can drift apart. The boundary poll runs
 *  at 60ms, so a normal `into` is under that; 120ms covers it with margin and
 *  keeps the worst case under the ~150ms where a listener starts hearing two
 *  voices as separate rather than together. */
const ADOPT_SEEK_SLOP_SEC = 0.12

function wireOverlayElement(
  entry: OverlayEntry,
  media: OverlayMedia,
  startAtClipSec: number,
  opts: { autostart: boolean; onReady?: () => void },
): void {
  const audio = "element" in media ? media.element : new Audio(media.resolved.src)
  entry.element = audio
  entry.url = "element" in media ? media.objectUrl : media.resolved.objectUrl
  // (Re-)stamp the live properties: an adopted made-ready player sat OUTSIDE
  // the pool, so rate/volume/audibility sweeps that ran meanwhile missed it.
  audio.playbackRate = progress.rate
  audio.volume = progress.volume
  setPlayerMuted(audio, !slotAudible(audibility, entry.slot))
  // AQU-2327: the take's volume and fades, through the app's one mixer.
  // AQU-2471 (browser pass, Nov 9): …only while the mixer's audio context is
  // RUNNING. With it asleep (Safari outside a tap, an iPad after a phone call)
  // a take is not played from memory and gets this player instead — and wired
  // into the sleeping mixer the player said "playing", never moved and was
  // silent. So it goes straight to the output, as a streamed take's player
  // does, with the main volume, its track's mute and the take's own level on
  // the player itself, as far as a player's volume goes (playUnmixed). It
  // finishes that way: a player is never re-wired while it plays. The context
  // is asked to wake, and the next takes go through the mixer once it has.
  {
    // AQU-2494 (review, Nov 9): a joined copy is levelled piece by piece on
    // its own clock, not by its first piece's level on the recording's clock.
    const level = entryLevel(entry, entry.joinedPieces)
    if (mixElement(audio, entry.slot, level, { unlessAsleep: true })) audio.volume = 1
    else playUnmixed(audio, level, progress.volume)
  }
  const applySeek = () => {
    const d = audio.duration
    // A RECORDED take is a MediaRecorder webm, and that container carries no
    // duration — `duration` reads Infinity until the browser has indexed the
    // whole clip. Seeking one in that state does not do what it looks like:
    // Chrome settles `duration` to however much it has indexed so far (a
    // fraction of a second), lands the playhead past that, and fires `ended`
    // immediately. The take is thrown away without a word of it being heard.
    //
    // Measured 2026-08-12 on a take recorded against a linked picture:
    //   loadedmetadata dur=Infinity → set currentTime=0.213
    //   → seeked@0.21 dur=0.24 → ended@0.24
    // ...against a clip with three real seconds in it. It reproduces roughly
    // one play in three, whenever the fire lands far enough past the anchor to
    // ask for an offset at all — which makes it a coin toss in the dubbing
    // view too, not just over a film.
    //
    // So: no seek until the clip's length is known. Starting a fraction of a
    // second early is a far smaller error than a dub that never sounds.
    //
    // Takes recorded since the WAV round satisfy this guard trivially (a RIFF
    // header states its own length), but the guard is LOAD-BEARING FOREVER:
    // every take already recorded in every project is a webm, and so is every
    // take from anyone who opts out. Do not delete these checks after watching
    // WAV takes work.
    if (!Number.isFinite(d)) return
    audio.currentTime = Math.max(0, Math.min(startAtClipSec, d))
  }
  if (audio.readyState >= 1) {
    // Metadata already loaded (adopted element): position it NOW — its
    // pre-seek may be stale after a re-flow — and clear any old
    // pre-seek handler so it can't fire later with a stale offset.
    //
    // Pre-merge round: SKIP the write when the element already sits within
    // ADOPT_SEEK_SLOP_SEC of the target. A currentTime write momentarily
    // drops readyState below HAVE_FUTURE_DATA even on a fully-buffered
    // element, so re-seeking a correctly pre-seeked stash by the boundary
    // poll's tiny overshoot turned every warm dub adoption asynchronous — one
    // "loading" flip and a parked source per dubbed boundary. A genuinely
    // stale pre-seek (a re-flowed trim) is well past the bar and still seeks.
    audio.onloadedmetadata = null
    // (Browser pass, Nov 12): the slop is how far off it would be HEARD: at
    // another speed a clip second is that much shorter (at 2× a line change
    // noticed 74 ms late was 0.148 s of clip: sought, held, and every later
    // line 110 ms later).
    if (Math.abs(audio.currentTime - startAtClipSec) / (progress.rate || 1) > ADOPT_SEEK_SLOP_SEC) applySeek()
  } else if ("element" in media || startAtClipSec > 0.05) {
    // Join the clip at the offset. Safari rejects pre-metadata seeks (same
    // trick as the master's pendingStartSeconds). FORTIFY: an ADOPTED element
    // whose metadata hasn't landed yet must ALWAYS get this handler — its
    // stash-time pre-seek could target a trim that no longer exists, and
    // leaving the old handler in place started the dub seconds into the clip,
    // silently skipping the words the user just un-trimmed.
    audio.onloadedmetadata = () => {
      if (!overlayPool.includes(entry)) return
      applySeek()
    }
  }
  audio.onended = () => {
    noteHeardToEnd(entry) // AQU-2501 (Nov 19)
    removeOverlayEntry(entry)
    progOnTargetFinished(entry, "ended")
  }
  audio.onerror = () => {
    removeOverlayEntry(entry)
    progOnTargetFinished(entry, "error")
  }
  // AQU-2501 (review 2, Nov 9), finding 2: a pause the queue did not make —
  // the system's (headphones unplugged on Chrome for Android, a headset or
  // keyboard pause key, an iOS interruption) — pauses the whole run, as the
  // original's own player always did: the OS asked for quiet, so the takes in
  // memory must not play on out of a speaker. Before AQU-2501 the run sat
  // "playing" at that line for ever; the last round did the same.
  if (timingMode === "audioFirst") {
    audio.onpause = () => {
      if (tookOwnPause(audio)) return
      progSystemPaused(audio, () => entry.element === audio && overlayPool.includes(entry))
    }
    // AQU-2501 (stage 2): …and a play the queue did not ask for, while the
    // run is paused, is the person's Play (round 3, finding 2).
    audio.onplay = () => {
      if (tookOwnPlay(audio) || entry.element !== audio || state.kind !== "paused") return
      void resumeQueue()
    }
  }
  if (entry.stopAtClipSec != null) {
    audio.ontimeupdate = () => {
      // SUB-53: when this dub is the longer side of its verse it also drives
      // the programme clock (audio-first only; a no-op in dubbing mode).
      progTargetTick(entry, audio)
      if (timingMode === "audioFirst") {
        // FORTIFY: audio-first boundaries have ONE authority reading the LIVE
        // programme (mid-verse trims/deletes re-flow it); this handler just
        // pokes it so a tick between interval beats still lands promptly.
        progCheckBoundary()
        return
      }
      // Dubbing: pool entries own their frozen trim end-stop. A tick lands
      // only every ~250ms, so each one re-aims the timer that stops it on time.
      armDubEndStop(entry, audio)
    }
    // A resume after a pause re-aims it too (a paused dub's timer lapses).
    if (timingMode !== "audioFirst") audio.onplaying = () => armDubEndStop(entry, audio)
  }
  if (opts.autostart) {
    // SUB-53: in audio-first a verse can be dub-only, so the source element
    // may legitimately be paused (or absent) while the programme plays.
    // ...or a linked PICTURE is the master and running (AQU-646 round 5).
    // AQU-2252: a layer only while the programme is PLAYING — never during a
    // readiness gate's wait, which would start it ahead of its line.
    if (entry.layer ? progLayersMayPlay() : progRunning() || (currentAudio && !currentAudio.paused) || externalDubsRunning()) {
      void playOwn(audio).catch(progStartRefused)
    }
  }
  if (opts.onReady) {
    const ready = opts.onReady
    // HAVE_FUTURE_DATA now (cached bytes / an adopted made-ready player) or on canplay.
    if (audio.readyState >= 3) ready()
    else {
      audio.oncanplay = () => {
        audio.oncanplay = null
        ready()
      }
    }
  }
}


/**
 * Stop a dubbing dub AT its trim end, not on the next timeupdate. (AQU-1767)
 *
 * Ticks land ~every 250ms, so a dub used to run up to a quarter-second past
 * its end. A trimmed tail is usually silence and nobody heard it — but a CUT
 * falls mid-speech: Sam's walk (2026-10-15) heard the next piece's first word
 * spoken in the gap, then again when that piece began. A timer is aimed a
 * little short of the end and re-aimed from the live clock until under
 * SAME_MOMENT_SEC remains, so a late timer never carries the dub past it.
 * Audio-first has its own 60ms authority (progCheckBoundary) and is left to it.
 */
function armDubEndStop(entry: OverlayEntry, audio: HTMLAudioElement): void {
  if (entry.endStopTimer != null) {
    clearTimeout(entry.endStopTimer)
    entry.endStopTimer = null
  }
  const stop = entry.stopAtClipSec
  if (stop == null || timingMode === "audioFirst" || audio.paused || !overlayPool.includes(entry)) return
  const leftSec = (stop - audio.currentTime) / (audio.playbackRate || 1)
  if (leftSec <= SAME_MOMENT_SEC) {
    removeOverlayEntry(entry)
    progOnTargetFinished(entry, "ended")
    return
  }
  entry.endStopTimer = setTimeout(() => {
    entry.endStopTimer = null
    if (entry.element === audio) armDubEndStop(entry, audio)
  }, Math.max(1, leftSec * 900))
}

// ── AQU-2501 (stage 3 review, finding 1): THE PREPARE-AHEAD RULE ────────────
// What a line needs is made ready before its moment: decoded if it plays from
// memory (`progDecodeOwnTakesAhead`, then handed to the mixer on its sample by
// `progScheduleNextTake`), loaded if it plays on a player (`progPrepareNextTake`),
// and the original's other player sought to its window (`progPrepareSpare`).
// So at another speed (or with no Web Audio, or a clip that is not the app's)
// the next line's own take has its player resolved and loaded during the line
// before, and its line adopts it as it opens: ready, so the line opens at once
// and nothing holds at the line change — not the music under it, not the
// original running on. It is never started early: it starts when its player
// starts, one start delay late, the same on every line. The hold rule is the
// same for it as for anything: only a player that is not ready by its moment
// (the first line after Play or a jump, a load slower than a line) holds.

interface ProgReady {
  cellId: string
  audioId: string
  url: string
  /** AQU-1767: which pieces a split take's joined clip holds ("" for a take never split). */
  joinKey: string
  /** The quality setting it was resolved under: another is other bytes. */
  quality: ReturnType<typeof getAudioQualityPref>
  el: HTMLAudioElement | null
  objectUrl: string | null
}

/** The next line's own take's player, made ready (`progPrepareNextTake`). */
let progReady: ProgReady | null = null
/**
 * AQU-2471 (second browser pass, Nov 9): the next line's own take plays on a
 * player, so ONE SEAT under the ceiling is kept for it — its player made ready
 * (`progReady`), or, every seat sounding, the first that frees. At the ceiling
 * it was not made ready, and its line opened it cold: everything held while
 * it loaded, about a fifth of a second at every line change. A layer that
 * comes due takes every other free seat (the line's own voice before an old
 * layer, Sam's call on the ceiling).
 */
let progSeatOwed = false

/** The seat kept for the next line's take whose player is not made yet. */
function seatKeptForNextTake(): number {
  return progSeatOwed && !progReady ? 1 : 0
}

function progDropReady(): void {
  const ready = progReady
  if (!ready) return
  progReady = null
  if (ready.el) {
    ready.el.onerror = null
    ready.el.onloadedmetadata = null
    ready.el.pause()
    ready.el.src = ""
  }
  if (ready.objectUrl) URL.revokeObjectURL(ready.objectUrl)
}

/** How a split take's pieces are joined: a different join is other bytes. */
function progJoinKey(slot: ProgrammeSlot): string {
  return slot.targetPieces?.map((p) => `${p.audioId}@${p.start}-${p.end}+${p.gapBeforeSec ?? 0}-${p.overlapBeforeSec ?? 0}`).join("|") ?? ""
}

/** Is `ready` the player for this line's own take `target`, as it is now? */
function progReadyFits(ready: ProgReady, slot: ProgrammeSlot, target: { audioId: string; url: string }): boolean {
  return (
    ready.cellId === slot.cellId &&
    ready.audioId === target.audioId &&
    ready.url === target.url &&
    ready.joinKey === progJoinKey(slot) &&
    ready.quality === getAudioQualityPref()
  )
}

/**
 * The prepare-ahead rule for a take on a player: while the run plays, the next
 * line's own take — when it plays on a player — has its player resolved and
 * loaded (at its window's start), ready for its line to adopt. A player made
 * ready counts against the ceiling (`playerCount`), in the one seat kept for
 * it (`progSeatOwed`): with every seat sounding, it is made in the first that
 * frees, and only a line that opens with none ready opens its own.
 */
function progPrepareNextTake(): void {
  if (timingMode !== "audioFirst" || state.kind !== "playing" || progGate) return
  // (Review, Nov 27, finding 2): in the pause before this line's own take, the
  // take still to come is this line's — the one made ready for it is kept.
  const next = progLeadTake() ?? progNextTake()
  const dueInSec = next ? (next.slot.startSec + (next.slot.targetLeadSec ?? 0) - progLiveSec()) / (progress.rate || 1) : null
  progPrepareTake(next, 0, dueInSec)
}

/**
 * (Browser re-check, Nov 12, E2): the same rule for Play. Paused at a cue at
 * another speed — the playhead come to rest, or the speed chosen — the take
 * Play will open plays on a player, and its player is made ready now, at its
 * place, so Play only has to start it. (Its first sound came 194-317 ms after
 * Play: the player was made and loaded then.) At 1× the take is memory's and
 * nothing is made: a player made at a cue was the first take after a reload
 * played late on a player (browser pass, item 2).
 */
function progPrepareCuedTake(): void {
  if (timingMode !== "audioFirst" || state.kind !== "paused" || progGate) return
  const slot = progCurrentSlot()
  const cell = slot ? activeContext?.cells.find((c) => c.id === slot.cellId) : undefined
  const target = cell && slot?.targetWindow ? progTargetFor(cell) : null
  // Paused in the middle of a run, its take has its player already (and the
  // next line's may be made ready): nothing to do.
  if (!slot || progMainEntry(slot.cellId)) return
  if ((progress.rate || 1) === 1 || !cell || !target) {
    progDropReady()
    return
  }
  progPrepareTake({ slot, cell, target }, Math.max(0, progress.currentTime - slot.startSec - (slot.targetLeadSec ?? 0)))
}

/** Make the player of this line's own take ready, `intoTake` into it, when it plays on a player. */
function progPrepareTake(next: { slot: ProgrammeSlot; cell: CellData; target: TargetAudioRef } | null, intoTake = 0, dueInSec: number | null = null): void {
  const ctx = activeContext
  const win = next?.slot.targetWindow
  // (Stage 3 fix review, finding 1): one whose load failed is a failed read
  // (`failedUrls`): not made again on every beat, but asked for again only
  // when its own line opens, or after a jump or Stop.
  const onPlayer = Boolean(
    ctx && next && win && !progTakeAfterLine(next.slot) &&
    !progLeftOut.has(progOwnTakeKey(next.slot.cellId, next.target)) && !failedUrls.has(next.target.url) &&
    !memoryHolds(progOwnPlan(next.slot, next.target, win.start), next.cell),
  )
  if (!onPlayer || !ctx || !next || !win) {
    progSeatOwed = false
    progDropReady()
    return
  }
  progSeatOwed = true
  if (progReady && progReadyFits(progReady, next.slot, next.target)) return
  progDropReady()
  // AQU-2471 (second browser pass, Nov 9): its seat. Players made ready for
  // other clips give it up (a head start, not sound); one sounding never does
  // — the seat is kept for it as soon as one frees (`progSeatOwed`).
  for (const key of [...dubStash.keys()]) {
    if (playerCount() < playerCeiling()) break
    disposeStashed(key)
  }
  // (6c): every seat sounding (takes ringing on over it hold the kept one), and
  // its moment close: the oldest layer gives it its seat now, as it would when
  // the line opened, so the line does not open on a player still loading.
  // (Review, Nov 27, finding 3): never for a seat that frees by itself in
  // time — a sound ending a load before the moment — and never a sound that
  // would have ended by then, nor an earlier line's own take ringing on.
  if (dueInSec != null && dueInSec <= SEAT_AHEAD_SEC && !aSeatFreesBy(dueInSec - SEAT_LOAD_SEC)) {
    while (playerCount() >= playerCeiling()) if (!pushOutOldestLayer(dueInSec)) break
  }
  if (playerCount() >= playerCeiling()) return
  const { slot, cell, target } = next
  const ready: ProgReady = {
    cellId: slot.cellId,
    audioId: target.audioId,
    url: target.url,
    joinKey: progJoinKey(slot),
    quality: getAudioQualityPref(),
    el: null,
    objectUrl: null,
  }
  progReady = ready
  // (Stage 3 fix review, finding 3): a take's player is made — and first played
  // — outside a tap, as the app's take players always have been, and real
  // Safari plays them. Takes are not given reused players primed in the tap,
  // as the original's are, until the browser pass and the iPad work show they
  // need it; a start that is refused pauses the run and says so meanwhile.
  void (async () => {
    let resolved: ResolvedAudioSrc
    try {
      resolved = slot.targetPieces
        ? await resolveJoinedSrc(target.url, slot.targetPieces, ctx.projectId, cell.fileId, ctx.session)
        : await resolveAudioSrc(target.url, ctx.projectId, cell.fileId, ctx.session, cell)
    } catch {
      // Its line asks again as it opens, and says why if it cannot.
      failedUrls.add(target.url)
      if (progReady === ready) progReady = null
      return
    }
    if (progReady !== ready) {
      if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
      return
    }
    const el = new Audio(resolved.src)
    el.preload = "auto"
    ready.el = el
    ready.objectUrl = resolved.objectUrl
    // One that dies while it waits (a network blip, an expired stream address)
    // is not adopted: its line opens its own.
    el.onerror = () => {
      failedUrls.add(target.url)
      if (progReady === ready) progDropReady()
    }
    const at = Math.min(win.start + intoTake, win.end)
    if (at > 0) {
      el.onloadedmetadata = () => {
        const d = el.duration
        if (Number.isFinite(d)) el.currentTime = Math.min(at, d)
      }
    }
  })()
}

/** Everything the next lines need, made ready ahead (the prepare-ahead rule). */
function progPrepareAhead(): void {
  progScheduleNextTake()
  progPrepareNextTake()
  progPrepareSpare()
}

/** This line's own take while the pause before it is waited out. */
function progLeadTake(): { slot: ProgrammeSlot; cell: CellData; target: TargetAudioRef } | null {
  const lead = progLead
  const slot = lead && lead.then === "take" ? progCurrentSlot() : null
  if (!slot || slot.cellId !== lead!.cellId || progMainEntry(slot.cellId)) return null
  const cell = activeContext?.cells.find((c) => c.id === slot.cellId)
  const target = cell && slot.targetWindow ? progTargetFor(cell) : null
  return cell && target ? { slot, cell, target } : null
}

/** The next line to HEAR and its own take — what is decoded ahead first,
 *  however far on it is laid. */
function progNextTake(): { slot: ProgrammeSlot; cell: CellData; target: TargetAudioRef } | null {
  const ctx = activeContext
  const prog = programme
  if (timingMode !== "audioFirst" || !ctx || !prog) return null
  // AQU-2251: past any silent verses played through — what is next to HEAR.
  const next = progNextWithSound(progIndex + 1)
  if (next >= 0 && progRunOnCrosses(next)) return null
  const slot = next >= 0 ? prog.slots[next] : null
  const cell = slot ? ctx.cells.find((c) => c.id === slot.cellId) : null
  const target = cell && slot?.targetWindow ? progTargetFor(cell) : null
  return slot && cell && target ? { slot, cell, target } : null
}


/**
 * Audio-first: cue a verse's dub WITHOUT starting it. The entry joins the
 * pool synchronously (membership doubles as the re-entry guard, same as the
 * fire path); readiness/failure is reported to `gate` when one is given.
 */
function progCueTarget(
  slot: ProgrammeSlot,
  cell: CellData,
  target: { audioId: string; url: string },
  into: number,
  gate: ProgGate,
  mayWaitForMemory = true,
): void {
  const ctx = activeContext
  const win = slot.targetWindow
  if (!ctx || !win) return
  // Audio-first cues ONE dub per verse — the default track's — so its pool
  // entries carry that slot. See progCueTarget's caller for why Free timing is
  // deliberately single-track for now.
  const prior = progMainEntry(slot.cellId)
  // AQU-2501: handed to the mixer ahead, for exactly this moment of this line:
  // it is this line's take already, sounding (or about to) on its sample.
  if (prior && progAheadFits(prior, slot, target)) {
    progGateSideReady(gate, "target")
    return
  }
  if (prior) removeOverlayEntry(prior)
  // AQU-2501: in memory — no player at all, and it starts on its sample when
  // the gate opens (progStartOwnFromMemory).
  {
    const plan = progOwnPlan(slot, target, win.start + into)
    const sound = memorySoundFor(plan, cell)
    if (sound) {
      const entry: OverlayEntry = {
        cellId: slot.cellId, slot: RECORDING_SLOT, audioId: target.audioId, element: null, url: null, stopAtClipSec: win.end,
      }
      if (progOwnMemoryVoice(entry, plan, sound, win.start + into, null, slot.startSec + (slot.targetLeadSec ?? 0))) {
        overlayPool.push(entry)
        progGateSideReady(gate, "target")
        return
      }
    }
  }
  // AQU-2501 (stage 2): a take memory can hold, not in memory yet — on the
  // device, or still to come over the network — is waited for, never given a
  // player: the gate holds until it lands, and it starts on its sample. Its
  // seat in the pool holds its place meanwhile, with no player. Cued paused,
  // it is only fetched: Play opens its line again, through a gate.
  {
    const plan = progOwnPlan(slot, target, win.start + into)
    if (mayWaitForMemory && memoryHolds(plan, cell)) {
      // Its line opens: one whose read failed is asked for again, once.
      decodeAhead(plan, cell, ctx, slot.startSec + into, true)
      const entry: OverlayEntry = {
        cellId: slot.cellId, slot: RECORDING_SLOT, audioId: target.audioId, element: null, url: null, stopAtClipSec: win.end,
      }
      overlayPool.push(entry)
      gate.memoryTake = { entry, plan, cell, target, into }
      return
    }
  }
  // (Stage 3): one memory cannot hold — on a player, and waited for by the gate
  // like anything else; it starts when its player starts. (Stage 3 review,
  // finding 1, the prepare-ahead rule): its player was loaded during the line
  // before, and is adopted here, ready.
  // A line that opens without it (the run went elsewhere: a long task skipped
  // a line, its take changed) lets it go; the next one is made ready afresh.
  const ready = progReady?.el && progReady.el.error == null && progReadyFits(progReady, slot, target) ? progReady : null
  if (ready) progReady = null
  else progDropReady()
  makeRoomForLineTake()
  const entry: OverlayEntry = {
    cellId: slot.cellId,
    slot: RECORDING_SLOT,
    audioId: target.audioId,
    element: null,
    url: null,
    stopAtClipSec: win.end,
    ...(slot.targetPieces ? { joinedPieces: slot.targetPieces } : {}),
  }
  overlayPool.push(entry)
  const startAtClipSec = win.start + into

  const cueOpts = { autostart: false, onReady: () => progGateSideReady(gate, "target") }

  if (ready?.el) {
    wireWhenAwake(entry, { element: ready.el, objectUrl: ready.objectUrl }, () => startAtClipSec, cueOpts)
    return
  }
  // (A new player, made and first played outside a tap: see progPrepareNextTake.)
  void (async () => {
    let resolved: ResolvedAudioSrc
    try {
      // AQU-2501 (stage 1): a take memory holds that is not in memory by its
      // moment plays on a player, as before — and its download for memory, if
      // one is on its way, is taken if it has landed and dropped if not, so it
      // is downloaded once (the rule for a clip due now: `resolveAudioSrc`).
      resolved = slot.targetPieces
        ? await resolveJoinedSrc(target.url, slot.targetPieces, ctx.projectId, cell.fileId, ctx.session)
        : await resolveAudioSrc(target.url, ctx.projectId, cell.fileId, ctx.session, cell)
    } catch (e) {
      removeOverlayEntry(entry)
      // Routes to the gate while pending; the caught error rides along so a
      // 404 sentinel classifies synchronously (decision 2026-08-05).
      progOnTargetFinished(entry, "error", e)
      return
    }
    if (!overlayPool.includes(entry)) {
      if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
      return
    }
    wireWhenAwake(entry, { resolved }, () => startAtClipSec, cueOpts)
  })()
}

/**
 * Audio-first: cue the source at a clip position and report its readiness to
 * the gate. The same-clip path is a seek on the already-open element (near
 * instant when buffered; 'seeked' covers a streamed unbuffered range); a
 * fresh open reports on 'canplay'.
 */
function progCueSource(cell: CellData, atClipSec: number, gate: ProgGate): void {
  void progOpenSource(cell, atClipSec).then((result) => {
    if (progGate !== gate) return
    if (result === "missing") {
      // Decision 2026-08-05: a definitively missing SOURCE on an explicit
      // start with no dub to carry surfaces "this clip's audio is missing"
      // immediately; otherwise the dub carries exactly as before. No registry
      // mark — the chips represent DUBS, and the shared source affects every
      // verse (per-card badges are a flagged deferral).
      if (gate.explicit && !gate.dueTarget) {
        progSurfaceMissing(cell.id)
        return
      }
      progGateSideFailed(gate, "source")
      return
    }
    const el = currentAudio
    if (!el || state.kind === "error") {
      progGateSideFailed(gate, "source")
      return
    }
    // (Stage 2 fix review, finding 9): not while its seek is still landing —
    // played then, a browser may say `waiting`, which would hold, seek again
    // and start again, round and round.
    if (el.readyState >= 3 && !el.seeking) {
      progGateSideReady(gate, "source")
      return
    }
    // (Stage 2 review, finding 2): what it reads arriving is its progress —
    // its patience is counted from its last bytes, not from anything else's.
    const url = currentAttachmentUrl
    const onProgress = () => { if (url) noteProgress(url) }
    const cleanup = () => {
      el.removeEventListener("canplay", onReady)
      el.removeEventListener("seeked", onReady)
      el.removeEventListener("error", onFail)
      el.removeEventListener("progress", onProgress)
    }
    // (…and not on a `canplay` that comes while the seek is still landing.)
    const onReady = () => {
      if (el.seeking) return
      cleanup()
      progGateSideReady(gate, "source")
    }
    const onFail = () => {
      cleanup()
      progGateSideFailed(gate, "source")
    }
    el.addEventListener("canplay", onReady)
    el.addEventListener("seeked", onReady)
    el.addEventListener("error", onFail, { once: true })
    el.addEventListener("progress", onProgress)
  })
}

/** Make `index` the current cell WITHOUT touching the audio element's source —
 *  the seamless-advance/seek primitive for cells sharing one clip.
 *  `overlayAtSec`: where the master clock WILL be — callers that adopt before
 *  their element seek lands must pass the intended seconds, or the overlay
 *  plans off a stale position. */
/**
 * The dubbing master's fire point: every armed dub whose start `atSec` has
 * reached, and any LATER section's backward-slid dub — planTargetOverlay at
 * the EARLY cell's index supplies the trim-aware offset, past-end suppression,
 * and the sounding guard for free; executeFire (not applyTargetOverlay) leaves
 * the current cell's own arm untouched. Called by the master's tick and by the
 * timer aimed at the next made-ready take (`aimDueTimer`).
 */
function fireDueQueueDubs(atSec: number): void {
  if (pendingDubs.some((d) => atSec >= d.dueSec)) {
    applyTargetOverlays(activeContext?.cells ?? [], currentIndex, "advance", atSec)
  }
  const dueEarly = pendingEarlyDubs.filter((d) => atSec >= d.dueSec)
  if (dueEarly.length > 0) {
    pendingEarlyDubs = pendingEarlyDubs.filter((d) => !dueEarly.includes(d))
    const cells = activeContext?.cells ?? []
    for (const early of dueEarly) {
      const earlyIdx = cells.findIndex((c) => c.id === early.cellId)
      const plan =
        earlyIdx >= 0
          ? planTargetOverlay(cells, earlyIdx, soundingKeys(), "advance", atSec, {
              slot: early.slot,
            })
          : null
      if (plan?.kind === "fire") executeFire(plan)
    }
    armEarlyDub() // self-healing: the next candidates, or none
    stockUpcomingDubs(cells, atSec)
  }
}

function adoptCell(
  index: number,
  seekTo: number | undefined,
  overlayReason: "advance" | "seek",
  overlayAtSec?: number,
): void {
  const ctx = activeContext
  const audio = currentAudio
  if (!ctx || !audio) return
  const cell = ctx.cells[index]
  if (!cell) return
  currentIndex = index
  currentTrim = masterWindowForCell(cell)
  setState({ kind: audio.paused ? "paused" : "playing", cellIndex: index, cellId: cell.id })
  ctx.onCellChange?.(index, cell.id)
  if (seekTo != null) {
    audio.currentTime = seekTo
    setProgress({ currentTime: seekTo })
  }
  applyTargetOverlays(ctx.cells, index, overlayReason, overlayAtSec ?? seekTo ?? audio.currentTime)
  armEarlyDub()
}

/** `explicit` marks a user-chosen start on a specific cell (AQU-660): a
 *  missing clip there surfaces its "missing" state instead of skipping to a
 *  neighbour, which auto-advance is allowed to do. */
async function playAt(index: number, opts: { atSeconds?: number; autoplay?: boolean; explicit?: boolean } = {}): Promise<void> {
  // AQU-2784: an open wants to play only when it was asked to; a cue
  // (autoplay: false) lands paused. Pause-mid-load clears it.
  dubbingWantPlay = opts.autoplay ?? true
  dubLetGoHold() // AQU-2501 (stage 2 review, finding 9): a new place decides afresh
  const ctx = activeContext
  if (!ctx) return
  const cell = ctx.cells[index]
  if (!cell) {
    setState(IDLE)
    disposeCurrent()
    return
  }
  const playable = masterAudioForCell(cell)
  if (!playable) {
    // Hop to next cell that has audio.
    const next = findNextPlayable(ctx.cells, index + 1)
    if (next < 0) {
      setState(IDLE)
      disposeCurrent()
      return
    }
    return playAt(next, { autoplay: opts.autoplay })
  }

  const autoplay = opts.autoplay ?? true

  // AQU-646 seamless fast path: the target cell shares the clip the element
  // already has open (imported media file) — adopt it in place instead of
  // disposing + recreating. No boundary hiccup; cross-cell scrubs are instant.
  // AQU-2471 (browser pass 2, Nov 9), 7c: …not to PLAY a master wired into a
  // mixer whose context has gone to sleep since: it is made again, below.
  if (currentAudio && currentAttachmentUrl === playable.url && !(autoplay && masterInSleepingMixer(currentAudio))) {
    // The element seek happens AFTER adoption — hand the overlay the intended
    // position so it doesn't plan off the pre-seek clock.
    dubStarting = autoplay // (stage 2 review, finding 9)
    adoptCell(index, undefined, "seek", opts.atSeconds ?? masterWindowForCell(cell)?.start)
    dubStarting = false
    const at = opts.atSeconds ?? currentTrim?.start
    if (at != null && currentAudio) {
      currentAudio.currentTime = at
      setProgress({ currentTime: at })
    }
    // (Finding 9): a take due here not ready holds it; the hold starts it.
    if (dubHold) return
    if (autoplay && currentAudio.paused) {
      try { await currentAudio.play() } catch { /* user-driven, ignore */ }
    } else if (!autoplay && !currentAudio.paused) {
      currentAudio.pause()
    }
    return
  }

  disposeCurrent()
  const seq = ++currentSeq
  setState({ kind: "loading", cellIndex: index, cellId: cell.id })
  // 2026-08-08 (bounce forensics): disposeCurrent just reset progress to 0 —
  // on a cross-clip mid-play jump that 0 painted the playhead at x=0 for the
  // whole network resolve. Re-seed the intended start synchronously (the same
  // value the post-resolve code sets) so the readout never sees the reset.
  setProgress({ currentTime: opts.atSeconds ?? masterWindowForCell(cell)?.start ?? 0, duration: 0 })
  ctx.onCellChange?.(index, cell.id)

  const surfaceMissing = (missingCellId: string): void => {
    disposeCurrent()
    setState({ kind: "error", message: MISSING_AUDIO_MESSAGE, cellId: missingCellId })
  }
  // A clip whose bytes are gone must not dead-end the whole transport: during
  // auto-advance we skip to the next clip that has audio, surfacing a clear
  // "missing" state only when none remain (rather than the misleading raw 404).
  // But when the user EXPLICITLY started on this clip (selected it on the
  // timeline and pressed Play), skipping would silently play a neighbour — the
  // reported bug (AQU-660). In that case surface the missing state on the
  // selected clip instead of hopping past it.
  const skipMissingFrom = (missingCellId: string): void => {
    if (opts.explicit) { surfaceMissing(missingCellId); return }
    const next = findNextPlayable(ctx.cells, index + 1)
    if (next >= 0) { void playAt(next, { autoplay: opts.autoplay }); return }
    surfaceMissing(missingCellId)
  }

  let resolved: ResolvedAudioSrc
  try {
    resolved = await resolveLineSrc(playable, cell, ctx)
  } catch (e) {
    if (seq !== currentSeq) return // superseded
    if (isMissingAudioError(e)) { skipMissingFrom(cell.id); return }
    setState({ kind: "error", message: e instanceof Error ? e.message : String(e), cellId: cell.id })
    return
  }
  if (seq !== currentSeq) {
    if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
    return
  }
  // AQU-2471 (review, Nov 9): a context that is waking is given its moment
  // before the master's player is wired (mixLineElement).
  const wake = mixerWakeWait(resolved.src)
  if (wake) {
    await wake
    if (seq !== currentSeq) {
      if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
      return
    }
  }

  // AQU-2503: the line is found again by its id — its lines may have changed
  // while it opened (a line above it hidden or removed).
  const found = ctx.cells.findIndex((c) => c.id === cell.id)
  const audio = new Audio(resolved.src)
  currentAudio = audio
  currentUrl = resolved.objectUrl
  currentAttachmentUrl = playable.url
  currentIndex = found >= 0 ? found : index
  currentTrim = masterWindowForCell(cell)
  pendingStartSeconds = openingSeek?.cellId === cell.id ? openingSeek.sec : (opts.atSeconds ?? null)
  openingSeek = null
  audio.playbackRate = progress.rate
  audio.volume = progress.volume
  setPlayerMuted(audio, !sourceHeard(audibility))
  mixLineElement(audio, cell, currentAttachmentUrl)
  setProgress({ currentTime: pendingStartSeconds ?? currentTrim?.start ?? 0, duration: 0 })

  // Handlers read the MUTABLE module state (currentIndex/currentTrim) — with
  // seamless adoption the element outlives the cell it was opened for, so a
  // closure over `index`/`trim` would go stale.
  const stateCell = (): { cellIndex: number; cellId: string } => {
    const c = activeContext?.cells[currentIndex]
    return { cellIndex: currentIndex, cellId: c?.id ?? cell.id }
  }
  audio.onloadedmetadata = () => {
    if (seq !== currentSeq) return
    const target = pendingStartSeconds ?? currentTrim?.start
    pendingStartSeconds = null
    if (target != null) {
      const d = audio.duration
      audio.currentTime = Number.isFinite(d) ? Math.max(0, Math.min(target, d)) : target
    }
  }
  // One tick of this master at `atSec`: its own timeupdate, or the timer aimed
  // at the next made-ready dub (AQU-1767), which may land a hair before the
  // element's clock reads the dub's start.
  const tickAt = (atSec: number): void => {
    if (seq !== currentSeq) return
    // Round 6: an ARMED dub fires the moment the clock crosses its start.
    // Checked BEFORE the window-end advance — a due within one ~250ms tick of
    // the section end would otherwise be dropped by the advance's replan.
    fireDueQueueDubs(atSec)
    // A split take's gap does not play: carry on from its end.
    const pastGap = currentTrim?.take ? pastTakeGap(currentTrim.gaps, atSec) : null
    if (pastGap != null) {
      audio.currentTime = pastGap
      setProgress({ currentTime: pastGap })
      aimTakeEdge()
      return
    }
    // A media segment's window ends before the shared clip does — treat
    // reaching the window end as this cell's "ended" and advance. A line's own
    // take ends at its trim the same way.
    if (currentTrim && atSec >= currentTrim.end) {
      applyAdvancePlan(planAdvance(activeContext?.cells ?? [], currentIndex, currentAttachmentUrl, atSec, undefined, activeContext?.snapshot), atSec)
      aimDueTimer()
      return
    }
    // …and the next made-ready dub is fired by a timer at its start, not by
    // the tick after it. (AQU-1767)
    aimDueTimer()
    aimTakeEdge()
    setProgress({ currentTime: audio.currentTime })
  }
  queueTickAt = tickAt
  audio.ontimeupdate = () => tickAt(audio.currentTime)
  audio.ondurationchange = () => {
    if (seq !== currentSeq) return
    if (Number.isFinite(audio.duration)) setProgress({ duration: audio.duration })
  }

  audio.onplay = () => {
    if (seq !== currentSeq) return
    // CLAIM (2026-09-29): starting the timeline silences a waveform or a chip
    // preview that is sounding — it used to only record itself, and a take
    // playing in an expanded line's Recording tab went on over the timeline.
    claimActiveAudio(coordinatorController)
    // AQU-2501 (stage 2 review, finding 6): played while held (a key, the
    // system): Play resumes into the hold — stopped again unless it is ready.
    if (dubHold) {
      dubHoldWant(true)
      if (dubHold) return
    }
    // The dub overlays ride the master's transport (rounds 5-7).
    // (AQU-2501, stage 2: or the master holds for a sleeping clock.)
    dubPlayPool()
    if (dubHold) return
    setState({ kind: "playing", ...stateCell() })
    aimDueTimer()
    aimTakeEdge()
  }
  audio.onpause = () => {
    if (seq !== currentSeq) return
    if (mixIfAwake(audio)) watchMixerSleep() // AQU-2471 (review, Nov 9): see progOpenSource's onpause
    for (const e of [...overlayPool]) entryPause(e)
    clearDueTimer()
    clearTakeEdge()
    if (audio.ended) return
    // AQU-2501 (stage 2): held, not paused — "playing", then "loading".
    if (dubHold) return
    setState({ kind: "paused", ...stateCell() })
  }
  audio.onended = () => {
    if (seq !== currentSeq) return
    const at = Number.isFinite(audio.duration) ? audio.duration : Number.POSITIVE_INFINITY
    applyAdvancePlan(planAdvance(activeContext?.cells ?? [], currentIndex, currentAttachmentUrl, at, undefined, activeContext?.snapshot))
  }
  let triedBlobFallback = false
  audio.onerror = () => {
    if (seq !== currentSeq) return
    // Streamed src failed (expired token, transient network) — retry once by
    // downloading the full bytes and swapping the element's src in place so
    // the wired handlers (onended advance, progress) carry over.
    if (resolved.streaming && resolved.frontier && !triedBlobFallback) {
      triedBlobFallback = true
      void (async () => {
        try {
          const url = await fetchFullBlobUrl(
            resolved.frontier!, ctx.projectId, cell.fileId, ctx.session, resolved.swapped,
          )
          if (seq !== currentSeq) {
            URL.revokeObjectURL(url)
            return
          }
          currentUrl = url
          audio.src = url
          await audio.play()
          // Round 6: the src swap reset the element's position — re-derive
          // the dub/arm state for wherever the clock actually is now.
          applyTargetOverlays(activeContext?.cells ?? [], currentIndex, "seek", audio.currentTime)
          armEarlyDub()
        } catch (e) {
          if (seq !== currentSeq) return
          if (isMissingAudioError(e)) { skipMissingFrom(cell.id); return }
          setState({ kind: "error", message: e instanceof Error ? e.message : String(e), cellId: cell.id })
        }
      })()
      return
    }
    setState({ kind: "error", message: t("audio.error.queueLoadFailed"), cellId: cell.id })
  }

  // Fresh element = everything reset (disposeCurrent killed any overlay) —
  // fire or arm this cell's dub. Cued-not-playing elements just cue it too
  // (the executor only starts it when the master is playing).
  dubStarting = autoplay && dubbingWantPlay // (stage 2 review, finding 9)
  applyTargetOverlays(ctx.cells, currentIndex, "seek", opts.atSeconds ?? currentTrim?.start ?? 0)
  dubStarting = false
  armEarlyDub()

  if (!autoplay || !dubbingWantPlay) {
    // AQU-646 cue-without-play: element loaded + positioned, transport shows
    // paused at the cue point; play/resumeQueue starts exactly there. The
    // coordinator is only claimed onplay, so a cue never steals active audio.
    // FORTIFY: !dubbingWantPlay = the user pressed pause DURING this cold
    // load (there was no element to pause yet) — honor the cancellation by
    // cueing instead of blasting audio a second after they said stop.
    setState({ kind: "paused", cellIndex: currentIndex, cellId: cell.id })
    return
  }
  // AQU-2501 (stage 2 review, finding 9): the take due here is not ready —
  // Play holds for it like any other, and the hold starts the recording.
  if (dubHold) return
  try {
    await audio.play()
  } catch (e) {
    if (seq !== currentSeq) return
    // A source that fails to LOAD rejects play() with NotSupportedError and
    // also fires the element's onerror — which owns recovery (blob fallback →
    // missing-bytes skip → MISSING_AUDIO_MESSAGE). Publishing the raw
    // rejection here would race that path and surface "Failed to load because
    // no supported source was found." for a merely-missing clip (AQU-660).
    // Genuine playback refusals (e.g. autoplay's NotAllowedError) don't fire
    // onerror, so they still report here.
    if (e instanceof DOMException && e.name === "NotSupportedError") return
    setState({ kind: "error", message: e instanceof Error ? e.message : String(e), cellId: cell.id })
  }
}

/** Start playback at a specific cell index (or skip forward to the next
 *  cell with audio if the start index has none). `explicit` marks a
 *  user-chosen start (e.g. a selected timeline clip) so a missing clip there
 *  surfaces its "missing" state rather than skipping to a neighbour. */
/** FORTIFY: the audio-first programme only exists for contexts that actually
 *  contain timed media cells. A text/voicing file (or a single-cell snapshot
 *  from a line's play button) in an audioFirst PROJECT must fall through to
 *  the plain dubbing path — routing it through an empty programme silently
 *  killed every play control on non-media files. Returns true when the
 *  programme is live for this context; false = use the dubbing path. Always
 *  clears leftover programme machinery so a prior run's gate/interval/
 *  made-ready players can't survive into (or resurrect from) the fallback. */
function progEngageForContext(): boolean {
  progClearGate()
  progClearLead()
  progStopEndStop()
  progRebuild()
  if (programme && programme.slots.length > 0) return true
  programme = null
  progIndex = -1
  return false
}

/** The programme slot index to start from for a cells-array index: the cell's
 *  own verse, or scanning FORWARD for the next cell that is one (a selected
 *  subtitle/untimed cell starts playback at the nearest following verse, the
 *  same contract as the dubbing path's findNextPlayable). */
function progStartIndexFor(cells: readonly CellData[], fromIndex: number): number {
  if (!programme) return -1
  const at = progStopFrom(cells, fromIndex)
  return at >= 0 ? at : progNextPlayable(0)
}

/** The first verse playback stops at from the line `fromIndex` of `cells` on:
 *  its own verse, or the next line's that is one. -1 when there is none. */
function progStopFrom(cells: readonly CellData[], fromIndex: number): number {
  const prog = programme
  if (!prog) return -1
  for (let ci = Math.max(0, fromIndex); ci < cells.length; ci++) {
    const slot = prog.byCellId.get(cells[ci].id)
    if (slot) {
      const playable = progNextPlayable(prog.slots.indexOf(slot))
      if (playable >= 0) return playable
    }
  }
  return -1
}

/**
 * AQU-2501 (stage 2): media keys, headset buttons and the system's Now Playing
 * controls are the person's Play and Pause while the queue is the transport.
 * A book's takes play from memory with no player at all, so there is no
 * element for the system to pause or play; these handlers route the keys here.
 * Let go when the queue stops, so a film driving its own file keeps its keys.
 */
// (Stage 2 review, finding 7): held only for a run — claimed when one starts,
// let go when it ends (`setState` to idle: the last line played out, Stop, a
// file switch) or when a film or the clock takes the file
// (`startExternalDubs`) — and a key acts only while the run is there to act
// on. The browser is told whether it plays (`mediaKeysShow`), so a single
// Play/Pause key, or an AirPods tap, is sent as the one that is meant.
let mediaKeysHeld = false

function mediaSession(): MediaSession | null {
  const ms = typeof navigator !== "undefined" ? navigator.mediaSession : undefined
  return ms && typeof ms.setActionHandler === "function" ? ms : null
}

function claimMediaKeys(): void {
  const ms = mediaSession()
  if (!ms) return
  try {
    ms.setActionHandler("play", () => { if (mediaKeysHeld && state.kind !== "idle") void resumeQueue() })
    ms.setActionHandler("pause", () => { if (mediaKeysHeld && state.kind !== "idle") pauseQueue() })
    mediaKeysHeld = true
  } catch { /* an action this browser does not know */ }
  mediaKeysShow()
}

function releaseMediaKeys(): void {
  if (!mediaKeysHeld) return
  mediaKeysHeld = false
  const ms = mediaSession()
  if (!ms) return
  try {
    ms.setActionHandler("play", null)
    ms.setActionHandler("pause", null)
    ms.playbackState = "none"
  } catch { /* as above */ }
}

/** Playing (a hold is playing: the person means it to), paused, or neither. */
function mediaKeysShow(): void {
  const ms = mediaSession()
  if (!ms || !mediaKeysHeld) return
  const k = state.kind
  try {
    ms.playbackState = k === "playing" || k === "loading" ? "playing" : k === "paused" ? "paused" : "none"
  } catch { /* a browser without it */ }
}

/** Start a run at line `fromIndex`, or the first after it with anything to
 *  play. `play: false` opens it paused there (AQU-2503: Play all carrying a
 *  paused run into the next chapter). */
export function startQueue(ctx: PlayContext, fromIndex: number, explicit = false, play = true): void {
  jumpSerial++
  claimMediaKeys()
  if (activeContext && activeContext !== ctx) abortFetches() // AQU-2501 (stage 1 review, finding 8): a file switch
  beginRun(ctx)
  // AQU-2471 (review, Nov 9): Play. A sleeping context is asked to wake now,
  // inside the tap; the first players wait a moment for it (wireWhenAwake).
  if (play) wakeMixer()
  if (timingMode === "audioFirst" && progEngageForContext()) {
    progLayersPurge() // AQU-2252: a fresh start
    progPrimeOriginal() // (stage 3 review, finding 2): Play is a tap
    progForgetFilmQuiet()
    // The check of the q44 fixes (Nov 12): a run of chosen lines starts at
    // its own first chosen stop, in the order it plays them; it only moves
    // forward from where it starts, so a start in another order loses lines.
    const start = ctx.only ? progNextPlayable(0) : progStartIndexFor(ctx.cells, fromIndex)
    if (start < 0) {
      // FORTIFY: exit through progFinish so the gate/interval/made-ready players die
      // with the attempt — a bare IDLE left a pending gate's timer alive,
      // which could resurrect playback from idle seconds later.
      progFinish()
      disposeCurrent()
      return
    }
    void progPlaySlot(start, null, play, explicit)
    return
  }
  // The second check of the q44 fixes (Nov 13): the line-by-line path knows
  // nothing of chosen lines (a file whose lines cannot be laid out, a take
  // never measured on a file with no times), so there a run of chosen lines
  // is the chosen lines on their own, as on a file with no film. The last
  // check (Nov 13): played line by line, as the file's lines are here, not
  // asked again (the chosen lines alone can be laid out, and an unrecorded one
  // then played with the film while "Play selected", asked line by line, did
  // not count it).
  if (ctx.only) {
    const { only, ...rest } = ctx
    ctx = { ...rest, cells: ctx.cells.filter((c) => only.has(c.id)), snapshot: true, paceLines: rest.paceLines ?? ctx.cells }
    activeContext = ctx
    fromIndex = 0
  }
  const start = findNextPlayable(ctx.cells, Math.max(0, fromIndex))
  if (start < 0) {
    setState(IDLE)
    disposeCurrent()
    return
  }
  void playAt(start, { explicit, autoplay: play })
}

/**
 * AQU-1642 follow-up: open the run at one line, at a second of its own clip —
 * the Audio view's card and the ⋯ menu's Play. `play: false` opens it paused
 * there, which is how a click on a card's waveform marks the place to start
 * from. Without `atSeconds` it starts where the line's kept audio starts. The
 * line was chosen, so a missing clip there says so rather than skipping on.
 */
export function startQueueAtCell(
  ctx: PlayContext,
  index: number,
  opts: { atSeconds?: number; play?: boolean } = {},
): void {
  jumpSerial++
  beginRun(ctx)
  if (opts.play !== false) wakeMixer() // AQU-2471 (review, Nov 9): see startQueue
  claimMediaKeys() // AQU-2501 (stage 2)
  if (timingMode === "audioFirst" && progEngageForContext()) {
    // A file laid out as a programme has no per-clip second to aim at: start
    // the line, as the bar would.
    if (opts.play !== false) startQueue(ctx, index, true)
    return
  }
  void playAt(index, {
    ...(opts.atSeconds != null ? { atSeconds: opts.atSeconds } : {}),
    autoplay: opts.play ?? true,
    explicit: true,
  })
}

/**
 * AQU-1642 follow-up: move within the line the run is on, to a second of its
 * clip (kept inside the part that plays). Playing or paused stays as it was.
 * False — and nothing moves — when the run is not on this line.
 */
export function seekQueueInCell(cellId: string, seconds: number): boolean {
  jumpSerial++
  const ctx = activeContext
  if (!ctx) return false
  if (state.kind !== "playing" && state.kind !== "paused" && state.kind !== "loading") return false
  if (state.cellId !== cellId) return false
  if (!currentAudio) {
    // Still fetching the line (a drag along a card that has just opened it):
    // the open lands at the latest second instead of starting over.
    const cell = ctx.cells.find((c) => c.id === cellId)
    const w = cell ? masterWindowForCell(cell) : null
    const at = w ? Math.min(Math.max(seconds, w.start), w.end) : seconds
    openingSeek = { cellId, sec: at }
    setProgress({ currentTime: at })
    return true
  }
  const w = currentTrim
  const kept = w ? Math.min(Math.max(seconds, w.start), w.end) : seconds
  const at = pastTakeGap(w?.take ? w.gaps : undefined, kept) ?? kept
  if (currentAudio.readyState < 1) {
    // Still opening: Safari refuses a seek before the metadata, so it lands
    // where the open would have.
    pendingStartSeconds = at
    setProgress({ currentTime: at })
    return true
  }
  seekQueue(at)
  applyTargetOverlays(ctx.cells, currentIndex, "seek", currentAudio.currentTime)
  armEarlyDub()
  return true
}

/**
 * AQU-2784: whether the queue is playing, or loading something that will
 * play when it lands. "Loading" alone is not that: the Media view's restore
 * of the last line cues it PAUSED, and on a file whose audio read lands late
 * it seeks again while that cue is still opening — read as playing, the
 * second seek started the recording by itself (on a book following the
 * recordings, through the programme's seek). A gate waits with its own
 * intent, a held line or film wait only while playing, and an open (playAt)
 * with the one it was given.
 */
function playingOrAboutTo(): boolean {
  if (state.kind === "playing") return true
  if (state.kind !== "loading") return false
  if (progGate) return progGate.wantPlay
  if (progLead) return true
  return dubbingWantPlay
}

/**
 * AQU-646: seek in FILE-TIMELINE seconds (== clip seconds for imported media
 * files). Locates the cell owning the target time, adopts/opens it, and
 * positions playback exactly there — the transport scrubber, ruler, and
 * click-a-section all route through this. `play`: true = ensure playing,
 * false = cue paused, undefined = preserve the current playing/paused state.
 * No-op when the queue is idle — use startQueueAtTime from idle.
 *
 * Question 57: `ordinary` is what Play hands the queue on the surface the
 * seek comes from (the timeline's lines), and `seconds` speaks its clock.
 * During a selected-lines run, a seek to a moment outside the run's lines
 * ends the run and starts ordinary Play there — `startQueueAtTime`, the same
 * call Play makes — playing or paused as the run was. A seek inside one of
 * its lines stays in the run.
 */
export function seekQueueToTime(seconds: number, opts: { play?: boolean; ordinary?: PlayContext } = {}): void {
  jumpSerial++
  const ctx = activeContext
  if (!ctx) return
  if (state.kind === "idle" || state.kind === "error") return
  if (ctx.snapshot && opts.ordinary) {
    const inRun = runSecondAt(opts.ordinary.cells, seconds)
    if (inRun == null) {
      startQueueAtTime(opts.ordinary, seconds, { play: opts.play ?? playingOrAboutTo() })
      return
    }
    seconds = inRun
  }
  // The merge with the film bundle (question 44's `only`): a run of chosen
  // lines over their file's list already speaks the file's clock, so a
  // moment on a line that is not one of its chosen lines starts ordinary Play
  // there, as above.
  if (ctx.only && opts.ordinary && timingMode === "audioFirst" && programme && programme.slots.length > 0) {
    const slot = slotAtProgrammeSec(programme, seconds)
    if (slot && !ctx.only.has(slot.cellId)) {
      startQueueAtTime(opts.ordinary, seconds, { play: opts.play ?? playingOrAboutTo() })
      return
    }
  }
  if (timingMode === "audioFirst" && programme && programme.slots.length > 0) {
    // SUB-53: `seconds` is a PROGRAMME second here — the ruler, the playhead
    // and the transport all speak that clock in audio-first. (When the
    // programme isn't driving — plain content playing through the dubbing
    // fallback — file-second seeking below applies as normal.)
    progSeekTo(seconds, opts.play ?? playingOrAboutTo())
    progPrimeOriginal() // (stage 3 review, finding 2): a click is a tap
    return
  }
  abortFetches() // AQU-2501 (stage 1 review, finding 8): a jump
  dubLetGoHold() // (stage 2): the new place decides afresh
  const wantPlay = opts.play ?? playingOrAboutTo()
  const plan = planSeek(ctx.cells, dubbingLineIndex(), currentAttachmentUrl, Math.max(0, seconds))
  if (plan.kind === "none") return
  // Question 57 review: a selected-lines run plays only its lines, so a
  // moment before the chosen line found goes to that line's start — the line
  // marked is the line heard.
  const runLine = ctx.snapshot ? trimWindowForCell(ctx.cells[plan.index]) : null
  if (runLine && plan.seconds < runLine.start) plan.seconds = runLine.start
  if (!currentAudio) {
    // Still loading — reopen at the target instead of racing the resolve.
    void playAt(plan.index, { atSeconds: plan.seconds, autoplay: wantPlay, explicit: true })
    return
  }
  if (plan.kind === "element") {
    seekQueue(plan.seconds)
    // Same cell, new position — re-derive the dub for it (join mid-clip,
    // re-arm ahead of it, or cut).
    dubStarting = wantPlay // AQU-2501 (stage 2 review, finding 9)
    applyTargetOverlays(ctx.cells, plan.index, "seek", plan.seconds)
    dubStarting = false
    armEarlyDub()
    syncPlayState(wantPlay)
    return
  }
  if (plan.kind === "seamless") {
    // Adoption precedes the element seek — pass the intended seconds.
    dubStarting = wantPlay // AQU-2501 (stage 2 review, finding 9)
    adoptCell(plan.index, undefined, "seek", plan.seconds)
    dubStarting = false
    seekQueue(plan.seconds)
    syncPlayState(wantPlay)
    return
  }
  // A seek is a user-chosen target (AQU-660): if the destination clip's bytes
  // are missing, surface that there instead of skipping to a neighbour.
  void playAt(plan.index, { atSeconds: plan.seconds, autoplay: wantPlay, explicit: true })
}

/**
 * Question 57: a second on the clock of the whole of `file` (what ordinary
 * Play would play), as a second on the running selected-lines run's own
 * clock — or null when the line ordinary Play would be on there is not one of
 * the run's. Following the source both speak file seconds. Following the
 * recordings the run lays only its own lines end to end, so a second inside
 * one of them moves to the same place in that line's slot of the run, and a
 * second past the file's last line is the run's only when that line is the
 * run's last. Any other second no line owns is handed back as it is.
 */
function runSecondAt(file: CellData[], seconds: number): number | null {
  if (timingMode === "audioFirst" && programme && programme.slots.length > 0) {
    const whole = playedProgramme(file, progTracks())?.programme
    const fileSlot = whole ? slotAtProgrammeSec(whole, seconds) : null
    if (whole && !fileSlot && seconds >= whole.totalSec) {
      // Past the file's last line: the run's own past-the-end only when that
      // line is the run's last too; otherwise ordinary Play's.
      const fileLast = whole.slots[whole.slots.length - 1]?.cellId
      const runLast = programme.slots[programme.slots.length - 1]?.cellId
      return fileLast != null && fileLast === runLast ? programme.totalSec + (seconds - whole.totalSec) : null
    }
    if (!fileSlot) return seconds
    const runSlot = programme.byCellId.get(fileSlot.cellId)
    if (!runSlot) return null
    return runSlot.startSec + Math.min(Math.max(0, seconds - fileSlot.startSec), Math.max(0, runSlot.slotLenSec - 0.001))
  }
  const i = findCellAtTime(file, seconds)
  if (i < 0) return seconds
  return (activeContext?.cells ?? []).some((c) => c.id === file[i].id) ? seconds : null
}

function syncPlayState(wantPlay: boolean): void {
  const audio = currentAudio
  if (!audio) return
  // AQU-2501 (stage 2 review, finding 6): the new place holds it (a take due
  // there not ready): the hold decides when it plays, with the person's intent.
  if (dubHold) {
    dubHoldWant(wantPlay)
    return
  }
  // AQU-2471 (browser pass 2, Nov 9), 7c: made again where it was.
  if (wantPlay && audio.paused && masterInSleepingMixer(audio)) {
    void playAt(currentIndex, { atSeconds: audio.currentTime, autoplay: true, explicit: true })
    return
  }
  if (wantPlay && audio.paused) void audio.play().catch(() => { /* user-driven */ })
  else if (!wantPlay && !audio.paused) audio.pause()
}

/** AQU-646: start (or cue, with play:false) the queue at a file-timeline
 *  position — clicking a section / the ruler while the queue is idle. Falls
 *  back to the first playable cell when no window owns the time. */
export function startQueueAtTime(ctx: PlayContext, seconds: number, opts: { play?: boolean } = {}): void {
  jumpSerial++
  claimMediaKeys() // AQU-2501 (stage 2)
  beginRun(ctx)
  if (opts.play !== false) wakeMixer() // AQU-2471 (review, Nov 9): see startQueue
  if (timingMode === "audioFirst" && progEngageForContext()) {
    progSeekTo(seconds, opts.play ?? true)
    progPrimeOriginal() // (stage 3 review, finding 2): a click is a tap
    return
  }
  const at = Math.max(0, seconds)
  const target = findCellAtTime(ctx.cells, at)
  if (target < 0) {
    const start = findNextPlayable(ctx.cells, 0)
    if (start < 0) {
      setState(IDLE)
      disposeCurrent()
      return
    }
    void playAt(start, { autoplay: opts.play ?? true })
    return
  }
  // The user picked this time/section (AQU-660): surface a missing clip here.
  void playAt(target, { atSeconds: at, autoplay: opts.play ?? true, explicit: true })
}

export function pauseQueue(): void {
  if (timingMode === "audioFirst" && (progGate || progIndex >= 0)) {
    // Pausing DURING a gate (the verse is still loading): nothing is sounding
    // yet — just tell the gate not to start when it opens, and SUSPEND its
    // patience timer (FORTIFY: a timer that kept counting through a long
    // pause struck the dub while nobody was listening, so resume silently
    // played the verse half-sided). The gate stays armed so resume needs no
    // re-cue.
    // AQU-2252: the layers stop where they are, and their timer with them.
    progClearLayerTimer()
    if (progGate) {
      // AQU-2501 (stage 2): a hold has already paused everything; Pause
      // only tells it not to start when it opens.
      progGate.wantPlay = false
      if (progGate.timer != null) {
        clearTimeout(progGate.timer)
        progGate.timer = null
      }
      if (progGate.loadingTimer != null) {
        clearTimeout(progGate.loadingTimer)
        progGate.loadingTimer = null
      }
      progPauseEverything(null)
      setState({ kind: "paused", ...progStateCell() })
      return
    }
    // AQU-2204: pausing inside a take's pause stops waiting it out; resume
    // re-enters from where the clock stopped — exactly there, not at the
    // ticker's last beat (AQU-2251: a silent verse pauses the same way;
    // AQU-2252: and so does a line held under a layer).
    if (progLead) setProgress({ currentTime: progLeadNowSec(progLead) })
    // AQU-2501: …and so does one on the programme's clock, where the clock is
    // (stage 3: a take on a player is never followed). A take handed over
    // ahead, or ringing out, is let go.
    else if (progClock && state.kind === "playing") {
      const slot = progCurrentSlot()
      if (slot) setProgress({ currentTime: Math.min(Math.max(progLiveSec(), slot.startSec), slot.startSec + slot.slotLenSec) })
    }
    // The source may already be quiet (its part of the verse is over) while
    // the dub carries on — pause BOTH, then say so once. (AQU-2501, stage 2:
    // the path a hold pauses everything by.)
    progPauseEverything(null)
    setState({ kind: "paused", ...progStateCell() })
    return
  }
  // Dubbing (or audio-first playing plain content through the dubbing path).
  // AQU-2501 (stage 2 review, finding 6): held, the master is already
  // paused: the Pause sticks, and Play resumes into the hold.
  if (dubHold) {
    dubHoldWant(false)
    return
  }
  // FORTIFY: during a cold "loading" there is no element yet — remember the
  // cancellation so playAt cues instead of auto-playing when the load lands.
  if (state.kind === "loading" && !currentAudio) {
    dubbingWantPlay = false
    setState({ kind: "paused", cellIndex: state.cellIndex, cellId: state.cellId })
    return
  }
  currentAudio?.pause()
}

/** Silence EVERYTHING that can sound: the queue (master element, overlay
 *  pool, pending gates — pauseQueue knows all its states) AND whatever
 *  single-cell clip is registered with the coordinator (useCellAudio's
 *  path). Neither call covers the other; both are no-ops when idle. Used by
 *  the recording modal's open path — the mic must never record over
 *  sounding audio. */
export function pauseAllPlayback(): void {
  pauseQueue()
  getActiveAudio()?.pause()
}

export async function resumeQueue(): Promise<void> {
  wakeMixer() // AQU-2471 (review, Nov 9): see startQueue
  if (timingMode === "audioFirst" && (progGate || progIndex >= 0)) {
    progPrimeOriginal() // (stage 3 review, finding 2): Play is a tap
    // Resuming into a still-pending gate: re-arm it (and its suspended
    // patience timer) and report the honest state — the sides start together
    // the moment the gate opens.
    if (progGate) {
      // AQU-2501 (stage 2): it waits on, as a hold does — "playing", then
      // "loading" by the one rule, the patience counted again.
      const gate = progGate
      gate.wantPlay = true
      progGateWaits(gate)
      // (Stage 3 review, finding 6): Play into a hold counts as its line
      // opening: what it waits for is asked for afresh — one whose read
      // failed (the Wi-Fi back), again, once.
      progGateAskAfresh(gate)
      return
    }
    const slot = progCurrentSlot()
    if (!slot) return
    // AQU-2252: paused after the last line, under a layer playing out.
    if (progInTail() && progEnterTail(progress.currentTime, true, progCuedExplicit)) return
    // AQU-2253 (review, Nov 9): paused over the film's tail after a take
    // landed and made the lines longer, the playhead is on a line now, and not
    // the one the tail followed. Play plays that line, from the playhead.
    // (The merge with AQU-2503: only over the tail. A line hidden or removed
    // above the one playing moves its slot, and the paused clock is that
    // line's, re-flowed with it; read here it named another line.)
    const here = progress.filmTail && programme ? slotAtProgrammeSec(programme, progress.currentTime) : null
    if (here && here !== slot) {
      progSeekTo(progress.currentTime, true, progCuedExplicit)
      return
    }
    // AQU-2501 (stage 2): the audio clock asleep (an iPad after a phone call):
    // re-enter, so the line holds until it runs — this tap asked it to wake.
    if (progClockNeed(slot.cellId)) {
      void progPlaySlot(progIndex, progress.currentTime, true, progCuedExplicit)
      return
    }
    // AQU-2204: paused inside a take's pause — re-enter, so the rest of the
    // pause is waited out before the take.
    if (slot.targetWindow && (slot.targetLeadSec ?? 0) > progress.currentTime - slot.startSec + 0.001) {
      void progPlaySlot(progIndex, progress.currentTime, true, progCuedExplicit)
      return
    }
    // AQU-2251: paused on a verse with nothing to hear that is played through —
    // re-enter, so the rest of it is held in silence before the next verse.
    if (progPlaysThroughSilence(slot)) {
      void progPlaySlot(progIndex, progress.currentTime, true, progCuedExplicit)
      return
    }
    // FORTIFY: a resume must obey the same rule as a slot open — sides start
    // TOGETHER. A paused CUE whose dub is still resolving (click-a-verse then
    // Space before the clip arrives) has a due side that is missing or still
    // loading; playing "whatever is alive" reported "playing" with a frozen
    // clock, the playhead extrapolated ahead, and the first real tick rebased
    // it BACKWARD. A due side counts only when its element is READY (the
    // gate's own readyState >= 3 bar) — otherwise re-enter through
    // progPlaySlot, the one start authority: it re-cues from the parked
    // position and gates until every due side is ready.
    {
      const cell = activeContext?.cells.find((c) => c.id === slot.cellId)
      const into = Math.max(0, progress.currentTime - slot.startSec)
      const dubDue = Boolean(
        slot.targetWindow && cell && progTargetFor(cell) && into < (slot.targetLeadSec ?? 0) + slot.targetLenSec,
      )
      const sourceDue = Boolean(slot.sourceWindow && into < slot.sourceLenSec)
      const dubReady = overlayPool.some((e) => !e.layer && e.element && e.element.readyState >= 3)
      const sourceReady = Boolean(
        currentAudio &&
          slot.sourceWindow &&
          currentAudio.currentTime < slot.sourceWindow.end &&
          currentAudio.readyState >= 3,
      )
      if ((dubDue && !dubReady) || (sourceDue && !sourceReady)) {
        // Carry the cue's user-chosen flag: play after clicking a verse whose
        // dub 404s must SURFACE the missing clip (AQU-660 parity), not treat
        // the failure as a silent auto-advance.
        void progPlaySlot(progIndex, slot.startSec + into, true, progCuedExplicit)
        return
      }
      // AQU-2252: paused on a line held under a layer — re-enter, so the rest
      // of the line is held again.
      if (!dubDue && !sourceDue && progSlotHolds(slot, slot.startSec + into)) {
        void progPlaySlot(progIndex, slot.startSec + into, true, progCuedExplicit)
        return
      }
    }
    // (AQU-2501, stage 2: a player of the original or of a take wired into a
    // mixer whose context has gone to sleep is never played into it: the
    // run holds for the clock above, and plays them once it runs.)
    // Only the sides that still have audio left in this verse come back. Ask
    // the ELEMENTS, not the clock — an element's own position is the truth,
    // and a dub that has finished is already out of the pool.
    let started = 0
    // (Stage 3 fix review, finding 3): every player at once, in the tap itself
    // — waiting for one to start played the rest outside it. One refused all
    // the same pauses the run and says so (progStartRefused).
    if (currentAudio && slot.sourceWindow && currentAudio.currentTime < slot.sourceWindow.end) {
      started++
      void playOwn(currentAudio).catch(progStartRefused)
    }
    // AQU-2252: the line's own take only — a layer never carries a line, and
    // the sync below brings the layers back.
    for (const e of [...overlayPool]) {
      const el = e.element
      if (el && !e.layer) {
        started++
        // (Stage 3 fix review, finding 9): a take on a player started its
        // start delay late, so it was paused that far behind the clock; it
        // carries on from where the clock is — one start delay late again,
        // as on every line, not two (its end then over the next take's start).
        const win = e.cellId === slot.cellId ? slot.targetWindow : null
        if (win && peekOutputContext()) {
          const place = win.start + (progress.currentTime - slot.startSec - (slot.targetLeadSec ?? 0))
          if (place > win.start && place < win.end && Math.abs(el.currentTime - place) > SAME_MOMENT_SEC) el.currentTime = place
        }
        // (Stage 3 review, finding 2): one the browser will not start pauses the run, and says so.
        progPlayTake(e, el)
      }
    }
    // FORTIFY: never report "playing" with zero elements started — a verse
    // whose sides all died while paused (struck dub, spent source) would
    // otherwise become a permanent silent "playing" with nothing to tick.
    // Advance instead: the next verse re-cues everything from scratch.
    if (started === 0) {
      progAdvance(true)
      return
    }
    // AQU-2501: the programme's clock starts again where it was paused.
    progEnsureClock(progress.currentTime)
    setState({ kind: "playing", ...progStateCell() })
    progLayersSync(progLiveSec())
    progPrepareAhead()
    return
  }
  // AQU-2501 (stage 2 review, finding 6): held, Play carries on if what the
  // hold waits for is here, or holds on by the one rule.
  if (dubHold) {
    dubHoldWant(true)
    return
  }
  // Dubbing: a resume during a cancelled cold load re-arms the autoplay the
  // pause cancelled (the element may not exist yet).
  if (state.kind === "paused" && !currentAudio) {
    dubbingWantPlay = true
    setState({ kind: "loading", cellIndex: state.cellIndex, cellId: state.cellId })
    return
  }
  if (!currentAudio) return
  // AQU-2471 (browser pass 2, Nov 9), 7c: a master wired into a mixer whose
  // context has gone to sleep since is made again where it was, and heard.
  const master = currentAudio
  if (masterInSleepingMixer(master) && (await masterStillAsleep(master))) {
    void playAt(currentIndex, { atSeconds: master.currentTime, autoplay: true, explicit: true })
    return
  }
  if (currentAudio !== master) return
  try { await currentAudio.play() } catch { /* user-driven, ignore */ }
}

export function stopQueue(): void {
  jumpSerial++
  progClock = null // AQU-2501
  abortFetches() // AQU-2501 (stage 1 review, finding 8): and what is out is aborted
  releaseMediaKeys() // (stage 2)
  dubLetGoHold()
  servedWhole.clear()
  progressAt.clear()
  progClearGate()
  progClearLead()
  progForgetFilmQuiet()
  progClearLayerTimer()
  progLayersHeardOut.clear()
  progStopEndStop()
  disposeCurrent()
  programme = null
  progLayers = NO_LAYERS
  progIndex = -1
  lastPrevious = null
  // Sam, Nov 27: the milestone window's start was this run's.
  progForgetWindowStart()
  setState(IDLE)
  activeContext = null
  handedCells = []
}

/**
 * Where the run is in its lines, following the source: the index of its line,
 * looked up by the line's id. Next, Previous and a seek all read it here.
 * AQU-2503 (third review, Nov 10, finding 2): a stored index went stale when a
 * line above was hidden or removed, and Next skipped a line. FORTIFY: the
 * errored line too — AQU-660's missing-clip error carries its line, and
 * skipping "next" from it used to restart playback from the top of the file.
 */
function dubbingLineIndex(): number {
  const id = "cellId" in state ? state.cellId : undefined
  if (!id || !activeContext) return -1
  return activeContext.cells.findIndex((c) => c.id === id)
}

/**
 * Sam (Nov 30), as Spotify does it: Previous goes to the start of the take
 * that is sounding (or chosen) — where its audio begins on the timeline,
 * which is not always its line's start. Within this sliver of that start it
 * goes on to the line before instead, landing on the start of ITS take, so
 * presses in a row chain back line by line.
 */
export const PREVIOUS_RESTARTS_AFTER_SEC = 0.5

/** A second Previous this soon after the last one is "again" even when
 *  playback has carried the playhead past the sliver (Sam, Nov 30: the
 *  sliver itself was too wide at 1 s; the press window stays 1 s). */
export const PREVIOUS_AGAIN_WITHIN_SEC = 1

/** Sam (Nov 30): Previous and Next leave playback as it was — playing plays
 *  on from the new line, paused stays paused there. */
function progSkipKeepsPlaying(): boolean {
  return state.kind === "playing" || state.kind === "loading"
}

/**
 * Sam (Nov 30): the last Previous, and the line it landed on. Playing, the
 * playhead moves on from a take's start while the next press is on its way;
 * a press within the sliver's time of the last one, still on the line it
 * landed on, is "again", and goes a line further back.
 */
let lastPrevious: { at: number; cellId: string } | null = null

function previousPressedAgain(cellId: string | undefined): boolean {
  return lastPrevious != null && lastPrevious.cellId === cellId &&
    performance.now() - lastPrevious.at < PREVIOUS_AGAIN_WITHIN_SEC * 1000
}

function notePrevious(cellId: string | undefined): void {
  lastPrevious = cellId ? { at: performance.now(), cellId } : null
}

/** Following the recordings: where a line's take starts sounding on the
 *  programme — after any pause left before it. A line with no take of its
 *  own (or one that sounds only under the lines after it) starts at its start. */
function progTakeStartSec(slot: ProgrammeSlot): number {
  return slot.targetWindow && !progTakeAfterLine(slot) ? slot.startSec + (slot.targetLeadSec ?? 0) : slot.startSec
}

/**
 * Line by line: where a line's take starts sounding, on the clock its master
 * reports (`progress.currentTime`). Over a source recording that is the file:
 * the take's own place, which can be later inside its line; on a take of its
 * own, the take's clock: the start of its kept part.
 */
function dubbingTakeStartSec(cell: CellData): number {
  const w = masterWindowForCell(cell)
  if (queueClockIsFileTime(cell)) {
    const target = activeTargetForCell(cell)
    const due = target ? targetDueSec(cell, cell.attachments?.[target.audioId]) : null
    if (due != null && (!w || (due >= w.start && due < w.end))) return due
  }
  return w?.start ?? 0
}

export function skipForward(): void {
  jumpSerial++
  if (!activeContext) return
  if (timingMode === "audioFirst" && progIndex >= 0) {
    const next = progNextPlayable(progIndex + 1)
    if (next < 0) {
      stopQueue()
      return
    }
    progLayersPurge() // AQU-2252: a jump
    progPrimeOriginal() // (stage 3 review, finding 2): a tap
    void progPlaySlot(next, null, progSkipKeepsPlaying())
    return
  }
  // AQU-2495 (review, Nov 9): following the recordings, with the run over
  // (`progIndex` is -1 again), Next fell through to the line-by-line player
  // below: line 1 played on its take's own clock, so the playhead stood still
  // and a film following it stayed stopped. It starts the first line as Play
  // does. (A file that plays line by line in this timing is never idle here
  // mid-run, and `startQueue` takes that path for it as before.)
  if (timingMode === "audioFirst" && state.kind === "idle") {
    startQueue(activeContext, 0)
    return
  }
  const next = findNextPlayable(activeContext.cells, dubbingLineIndex() + 1)
  if (next < 0) {
    stopQueue()
    return
  }
  void playAt(next, { autoplay: state.kind !== "paused" })
}

export function skipBack(): void {
  jumpSerial++
  if (!activeContext) return
  if (timingMode === "audioFirst" && progIndex >= 0) {
    const play = progSkipKeepsPlaying()
    // AQU-2252: from the stretch after the last line, back is the last line.
    if (progInTail()) {
      const last = progPrevPlayable(progIndex)
      if (last < 0) return
      progLayersPurge() // AQU-2252: a jump
      progPrimeOriginal() // (stage 3 review, finding 2): a tap
      void progPlaySlot(last, null, play)
      return
    }
    // Sam (Nov 30): more than the sliver past the start of this line's take
    // (and not pressed again just now), back to that start; else the line
    // before with something to play (the same lines as Next: "Skip lines with
    // nothing to play" decides whether a line with nothing to hear is one),
    // at its take's start; with none before, this take's start. (AQU-2501,
    // merged): where the run is, read off the programme's own clock — the
    // published place can be a beat old, or from before a re-flow.
    const slot = progCurrentSlot()
    const here = slot && progIsStop(slot) ? progIndex : -1
    const restart = here >= 0 && !previousPressedAgain(slot?.cellId) &&
      progLiveSec() - progTakeStartSec(slot!) > PREVIOUS_RESTARTS_AFTER_SEC
    const prev = restart ? here : progPrevPlayable(progIndex - 1)
    const to = prev >= 0 ? prev : here
    const toSlot = programme?.slots[to]
    if (!toSlot) return
    notePrevious(toSlot.cellId)
    progLayersPurge() // AQU-2252: a jump
    progPrimeOriginal() // (stage 3 review, finding 2): a tap
    void progPlaySlot(to, progTakeStartSec(toSlot), play)
    return
  }
  // Line by line (following the source): the same rule, on the master's clock.
  const cells = activeContext.cells
  const cur = dubbingLineIndex()
  const curCell = cells[cur]
  const playing = state.kind === "playing" || state.kind === "loading"
  if (curCell && (playing || state.kind === "paused") && !previousPressedAgain(curCell.id) &&
    progress.currentTime - dubbingTakeStartSec(curCell) > PREVIOUS_RESTARTS_AFTER_SEC) {
    notePrevious(curCell.id)
    seekQueueInCell(curCell.id, dubbingTakeStartSec(curCell))
    return
  }
  const prev = findPrevPlayable(cells, cur - 1)
  if (prev < 0) return
  notePrevious(cells[prev].id)
  void playAt(prev, { atSeconds: dubbingTakeStartSec(cells[prev]), autoplay: playing || state.kind === "idle" })
}

/** A run begins on these lines. */
function beginRun(ctx: PlayContext): void {
  activeContext = ctx
  handedCells = ctx.cells
}

/** The run's lines now: the lines it was handed that are not gone from their file. */
function linesNow(): CellData[] {
  const kept = handedCells.filter((c) => !lineGone(c))
  return kept.length === handedCells.length ? handedCells : kept
}

/**
 * AQU-2503: WHERE THE RUN IS ONCE ITS LINES HAVE CHANGED — the one answer for
 * every change made while a run goes: a line hidden, shown, removed, added,
 * merged, split or moved, in any view, in either timing. The line playing is
 * known by its id. Its index in the new list; or, when it is gone, the index
 * of the first line after it (in the old list) that is still there (`moved`);
 * -1 when there is none.
 */
export function placeInLines(
  before: readonly { id: string }[],
  after: readonly { id: string }[],
  lineId: string,
): { index: number; moved: boolean } {
  const at = after.findIndex((c) => c.id === lineId)
  if (at >= 0) return { index: at, moved: false }
  const indexOf = new Map(after.map((c, i) => [c.id, i]))
  const was = before.findIndex((c) => c.id === lineId)
  for (const c of was >= 0 ? before.slice(was + 1) : []) {
    const i = indexOf.get(c.id)
    if (i != null) return { index: i, moved: true }
  }
  return { index: -1, moved: true }
}

/**
 * AQU-2501 (stage 3 fix review, finding 6): a take's volume or fades changed —
 * every take from memory, sounding or handed to the mixer ahead of its line,
 * takes its level now, on its live gain, so the change is heard this time
 * through. (A take handed over ahead is kept at a re-flow when its moment did
 * not move; it used to be made again, with the new level.)
 */
function refreshMemoryLevels(): void {
  for (const e of overlayPool) {
    if (e.memory) e.memory.voice.setLevel(entryLevel(e, e.memory.plan.joinPieces))
    // (Review, Nov 27, finding 6): …and a take on a player too, so the two
    // never disagree within a run (a volume set, evening out landing).
    else if (e.element) relevel(e.element, e.slot, entryLevel(e, e.joinedPieces))
  }
  // The main player: its take's level read as mixLineElement reads it.
  const master = currentAudio
  if (master && currentAttachmentUrl) {
    const url = currentAttachmentUrl
    for (const cell of activeContext?.cells ?? []) {
      const found = Object.entries(cell.attachments ?? {}).find(([, a]) => a.url === url && !a.isDeleted && a.role !== "source")
      if (!found) continue
      relevel(master, found[1].slot ?? RECORDING_SLOT, lineLevels(cell.attachments, found[0]))
      break
    }
  }
}

/** A player's level now: on its take gain through the mixer, on its own
 *  volume straight to the output. Never wires a player into the mixer. */
function relevel(el: HTMLMediaElement, trackKey: string, level: ClipLevels | null): void {
  if (isMixed(el)) mixElement(el, trackKey, level)
  else playUnmixed(el, level, progress.volume)
}

/** Refresh the queue's snapshot of cells without restarting playback.
 *  Useful when the user generates voice mid-playback and we want the queue
 *  to reflect the new attachments on the next advance. */
export function updateQueueCells(cells: CellData[]): void {
  // The run's lines are the fresh lines the strip hands in, and Play selected
  // follows the same rule as Play all, limited to its own lines. FORTIFY: a
  // snapshot run (Play selected, AQU-2123) must NOT take the full file list —
  // that made a chosen range march on through the rest of the file and
  // mislabel the now-playing line. It keeps the lines chosen at the click, in
  // their order, each one's fresh copy taken from the strip, so a take
  // re-recorded, deleted or dragged mid-run is heard as it is now. A chosen
  // line the strip leaves out (hidden or removed) keeps its old copy, and
  // `linesNow` drops it as gone (AQU-2503).
  if (activeContext != null && !activeContext.snapshot) handedCells = cells
  else if (activeContext != null) {
    const byId = new Map(cells.map((c) => [c.id, c]))
    const fresh = handedCells.map((c) => byId.get(c.id) ?? c)
    if (fresh.some((c, i) => c !== handedCells[i])) handedCells = fresh
  }
  // A missing-clip badge lives only as long as its cell still points at the
  // same dead clip — a new take/generation/deletion clears it here, against
  // the file's lines as the strip hands them in.
  sweepMissingClips(cells)
  queueLinesChanged(activeContext ? linesNow() : cells)
}

/**
 * AQU-2503: the workspace publishes, whenever its lines change, which lines
 * are gone from their file — hidden or removed — read from what it keeps in
 * every view. A take whose line is gone stops now, under the queue and under
 * a film alike. And the run's lines are what it was handed less those, so in
 * the Text view too, where no strip hands the queue new lines, the line
 * playing moves Play on, a later one is never reached, and one shown again is
 * heard. A line the workspace cannot tell about is not gone, so a file being
 * read again changes nothing.
 *
 * `files`: the files the answer is about — the file the workspace holds open,
 * and its heard lines' file (absent: every file). Fifth review (Nov 10),
 * finding 2: Play all goes on playing a file after the person opens another,
 * and the open file's store knows nothing of the first file's lines. So a
 * line of a file the answer is not about keeps the answer it last had, and a
 * line hidden there stays unheard.
 */
export function setQueueLinesGone(isGone: LineGone, files?: readonly (string | null | undefined)[]): void {
  const about = files ? new Set(files.filter((f): f is string => f != null)) : null
  const kept = goneWhenLastTold
  lineGone = about == null ? isGone : (line) => (line.fileId == null || about.has(line.fileId) ? isGone(line) : kept.has(line.id))
  goneWhenLastTold = new Set([...handedCells, ...(activeContext?.cells ?? [])].filter(lineGone).map((c) => c.id))
  if (overlayPool.length > 0) {
    const fileOf = new Map([...handedCells, ...(activeContext?.cells ?? [])].map((c) => [c.id, c.fileId]))
    for (const entry of [...overlayPool]) {
      if (lineGone({ id: entry.cellId, fileId: fileOf.get(entry.cellId) })) removeOverlayEntry(entry)
    }
  }
  const ctx = activeContext
  if (!ctx || externalDubs || !("cellId" in state) || state.cellId == null) return
  const next = linesNow()
  if (next.length === ctx.cells.length && next.every((c, i) => c === ctx.cells[i])) return
  queueLinesChanged(next)
}

/** The run's lines are now `cells`: the queue finds its place in them again
 *  (`placeInLines`) and re-reads everything that hangs off them. */
function queueLinesChanged(cells: CellData[]): void {
  const before = activeContext?.cells ?? []
  if (activeContext) activeContext.cells = cells
  refreshMemoryLevels()
  if (timingMode === "audioFirst" && progIndex >= 0) {
    // SUB-53: a new take or a trim re-flows the layout. Rebuild and keep the
    // transport on the SAME verse — its slot may well have moved.
    const onCellId = programme?.slots[progIndex]?.cellId ?? null
    // AQU-2501: where on its line the programme's clock was, so it reads the
    // same moment of the same line once the line has moved.
    const wasSlot = progCurrentSlot()
    const clockSec = progClockSec()
    progRebuild()
    const slots = programme?.slots ?? []
    const i = onCellId ? slots.findIndex((s) => s.cellId === onCellId) : -1
    // AQU-2501 (review, Nov 9), finding 1: the edit ended the line playing.
    let endsNow = false
    if (i >= 0) {
      progIndex = i
      if (clockSec != null && wasSlot) endsNow = progReflowClock(slots[i], clockSec - wasSlot.startSec, wasSlot.slotLenSec)
      // (Merge into AQU-2503, review of the merge): paused, with no clock
      // running, the playhead keeps its place in its line the same way, so
      // Play carries on there — not where the line used to be (a line hidden
      // above it while paused had Play open the line after it).
      else if (wasSlot && state.kind === "paused" && !progGate) {
        const into = Math.max(0, Math.min(progress.currentTime - wasSlot.startSec, slots[i].slotLenSec - 0.001))
        setProgress({ currentTime: slots[i].startSec + into })
      }
      // FORTIFY: reconcile the SOUNDING dub against the re-flowed truth. A
      // deleted or replaced take otherwise kept its old element ringing
      // (ghost audio) — and once nothing else could sound, the transport sat
      // in a permanent silent "playing".
      const entry = onCellId ? progMainEntry(onCellId) : null
      if (entry) {
        const cell = activeContext?.cells.find((c) => c.id === onCellId)
        const target = cell ? progTargetFor(cell) : null
        const slot = slots[i]
        if (!target || !slot.targetWindow || target.audioId !== entry.audioId) {
          removeOverlayEntry(entry)
          if (
            state.kind === "playing" &&
            !(currentAudio && !currentAudio.paused) &&
            !progGate
          ) {
            // The removed dub was the only thing sounding — move on: at the
            // line's new end, where the edit ended it (the clock is just short
            // of it, so the next take keeps its first sample); else now.
            progAdvance(!endsNow)
            return
          }
        }
      }
    } else if (onCellId) {
      // The line playing is no longer laid out: on to the first line after it
      // that is, or the run ends as any run ends.
      progMoveOn(before, cells, onCellId)
      return
    }
    // AQU-2253 (review, Nov 9): a take may have landed under a line the film
    // was carrying on its own clock.
    progFilmLineRecheck()
    // AQU-2252: …and where every layer is: a dragged, trimmed or deleted one
    // is stopped, restarted at its new place, or started.
    if (progIndex >= 0) progLayersSync(progLiveSec())
    // AQU-2501: …and the next take handed to the mixer ahead, at its new moment.
    if (progIndex >= 0) progPrepareAhead()
    // (Review, Nov 9, finding 1): …and a line the edit ended is ended now —
    // its take stopped at its new end, the next one in on its first sample —
    // not at the next beat, while the old take sounds on past its trim.
    // (Stage 3 fix review, finding 5): …and one whose end it brought close is
    // looked at now too, so the timer is aimed at that end, not a beat after.
    if (progIndex >= 0 && state.kind === "playing") progCheckBoundary()
    return
  }
  // Following the source: the line playing found again by its id, and the
  // trim window refreshed, so retiming the playing section applies to its
  // end-stop.
  if (state.kind === "playing" || state.kind === "paused" || state.kind === "loading") {
    const at = placeInLines(before, cells, state.cellId)
    if (!at.moved) {
      currentIndex = at.index
      currentTrim = masterWindowForCell(cells[at.index])
      if (state.cellIndex !== at.index) setState({ ...state, cellIndex: at.index })
    } else {
      dubbingMoveOn(before, cells, at.index)
    }
  }
  // Round 6/7: an armed dub's due time is a snapshot — refresh it (trim-aware)
  // if the chip was dragged or trimmed while we were waiting on it.
  pendingDubs = pendingDubs.map((armed) => {
    const cell = cells.find((c) => c.id === armed.cellId)
    if (!cell) return armed
    const target = isDefaultTrackSlot(armed.slot)
      ? activeTargetForCell(cell)
      : resolveTargetAudio(cell, armed.slot)
    const due = targetDueSec(cell, target ? cell.attachments?.[target.audioId] : undefined)
    return due != null ? { ...armed, dueSec: due } : armed
  })
  // The early-dub slot re-derives wholesale — a mid-play drag, take swap or
  // delete simply changes what (if anything) it points at.
  armEarlyDub()
  // AQU-2471 (review, Nov 9): …and so do the clips waiting in memory for their
  // start, which would otherwise fire as they were planned. (Under a film,
  // updateExternalDubCells does the same.)
  if (!externalDubs) {
    const running = currentAudio != null && (state.kind === "playing" || state.kind === "paused")
    replanUpcomingDubs(running ? currentAudio!.currentTime : null)
  }
}

/**
 * AQU-2503, following the recordings: the line playing left the run's lines
 * (hidden, removed, merged, its time cleared). Play moves on to the first
 * line after it that is still laid out, playing or paused as it was; with
 * none, the run ends as any run ends — a layer running on past the last line
 * is played out first, and Play all carries on into the next chapter, playing
 * or paused as it was (fourth review, finding 10).
 */
function progMoveOn(before: readonly CellData[], cells: readonly CellData[], cellId: string): void {
  const wantPlay = state.kind === "playing" || (state.kind === "loading" && progGate?.wantPlay !== false)
  const at = placeInLines(before, cells, cellId)
  const next = at.index >= 0 ? progStopFrom(cells, at.index) : -1
  if (next >= 0) {
    // (Fourth browser run, 15-f): a jump for everything timed, a line change
    // for the original — its other player takes over, so the take does not
    // wait for the original's seek (`progOpenInsteadOf`).
    progOpenInsteadOf(next, wantPlay)
    return
  }
  const slots = programme?.slots ?? []
  const last = slots[slots.length - 1]
  if (wantPlay && last && progEnterTail(last.startSec + last.slotLenSec, true, false)) return
  const ctx = activeContext
  progFinish()
  if (ctx) notifyRanOut({ ...ctx, cells: [...before] }, wantPlay)
}

/**
 * AQU-2503, following the source: the line playing left the run's lines. As
 * at the end of a line: on to the first line after it that is still there,
 * playing or paused as it was — over the same recording without a seek, so
 * the recording plays on through its time, which is a gap now — or, with
 * none, the run ends as any run ends, and Play all carries on into the next
 * chapter, playing or paused as it was.
 */
function dubbingMoveOn(before: readonly CellData[], cells: CellData[], from: number): void {
  const ctx = activeContext
  const ranOut = ctx ? { ...ctx, cells: [...before] } : null
  const now = currentAudio?.currentTime ?? 0
  // A line still opening has nothing playing to carry on with: the next line
  // is opened in its place.
  if (state.kind === "loading") {
    const next = from < 0 ? -1 : findNextPlayable(cells, from)
    if (next >= 0) void playAt(next, { autoplay: dubbingWantPlay })
    else applyAdvancePlan({ kind: "stop" }, now, dubbingWantPlay, ranOut)
    return
  }
  const goneId = "cellId" in state ? state.cellId : undefined
  const gone = goneId ? before.find((c) => c.id === goneId) : undefined
  const plan: AdvancePlan = from < 0 ? { kind: "stop" } : planAdvance(cells, from - 1, currentAttachmentUrl, now, gone, ctx?.snapshot)
  applyAdvancePlan(plan, now, state.kind === "playing", ranOut)
}

/**
 * Carry out what `planAdvance` decided: the same clip plays straight on into
 * the next line (rewinding only for a real overlap), another clip is opened,
 * or the run ends — and Play all is told it ran out, and whether it was
 * playing.
 */
function applyAdvancePlan(plan: AdvancePlan, atSec?: number, wantPlay = true, ranOut: PlayContext | null = activeContext): void {
  if (plan.kind === "seamless") {
    adoptCell(plan.index, plan.seekTo, "advance", plan.seekTo ?? atSec)
    return
  }
  const audio = currentAudio
  if (audio) {
    audio.onpause = null // don't let the pause handler flash a "paused" state
    audio.pause()
  }
  if (plan.kind === "stop") {
    setState(IDLE)
    disposeCurrent()
    notifyRanOut(ranOut, wantPlay)
    return
  }
  void playAt(plan.index, { autoplay: wantPlay })
}

/**
 * What `linesPlaybackStopsAt` is asked with: everything the queue's answer
 * turns on, handed over so no caller depends on what the queue was last told
 * (the check of the q44 fixes, Nov 12: a React caller reads each one and
 * works the stops out again when one changes).
 */
export interface PlaybackAsk {
  /** The file follows its recordings (its timing control). */
  freeTiming: boolean
  /** The added tracks laid in with the lines (the workspace's
   *  `programmeTracks`); none when absent. */
  tracks?: ProgrammeTrackOptions
  /** The workspace's word about the linked film (`useProgrammeFilm`). */
  film: ProgrammeFilm | null
  /** "Skip lines with nothing to play" (`useSkipSilentLinesPref`). */
  skipSilent: boolean
}

/** What the queue has been told, as a `PlaybackAsk`: for a caller outside
 *  React (an event handler, a test), which asks at the moment it acts. */
export function queuePlaybackAsk(): PlaybackAsk {
  return {
    freeTiming: timingMode === "audioFirst",
    tracks: {
      layerSlots: targetSlots.filter((slot) => !isDefaultTrackSlot(slot)),
      layerTrackSlots,
      ...(programmeOriginSec > 0 ? { originSec: programmeOriginSec } : {}),
    },
    film: progFilm,
    skipSilent: getSkipSilentLinesPref(),
  }
}

/**
 * The lines of this list that playback stops at, decided as the queue decides
 * them (Sam, Nov 12, question 44, and the review of it). Following the
 * recordings, laid out as the queue plays them (`playedProgramme`), a line is
 * a stop when it has a take, an original or a take on another track to hear,
 * or a linked film behind it (`whatSlotPlays`, with how far the film plays
 * behind these lines, `filmOverRun`: a line laid out past the film's end has
 * none), or, with "Skip lines with nothing to play" off, when it is anything
 * but a hidden line (`progPlaysThroughSilence`). Following the source, and on
 * a file the queue plays line by line, the lines with a take or an original
 * (`masterAudioForCell`).
 *
 * One answer for every surface that asks the queue's question before asking
 * the queue: "Play selected" counts the chosen lines among these, the bottom
 * strip offers Play when there is one, and a chapter picked while Play all
 * plays is played when it has one. Asked with everything it turns on (`ask`).
 */
export function linesPlaybackStopsAt(cells: readonly CellData[], ask: PlaybackAsk): ReadonlySet<string> {
  const played = ask.freeTiming ? playedProgramme(cells, ask.tracks) : null
  if (!played || played.programme.slots.length === 0) {
    return new Set(cells.filter((c) => masterAudioForCell(c) !== undefined).map((c) => c.id))
  }
  const coverSec = filmOverRun(ask.film, cells.map((c) => c.id)).coverSec
  const stops = new Set<string>()
  for (const slot of played.programme.slots) {
    // AQU-2432 (the merge with dev, Nov 19): as the queue stops (`progIsStop`),
    // a line squeezed to no room is never a stop, and one with no time
    // (`progPlaysThroughSilence`) is not crossed for the film or in silence.
    if (progHasNoRoom(slot)) continue
    const plays = whatSlotPlays(slot, played.underLayers, coverSec)
    const crossed = (plays === "film" || (plays === "nothing" && !ask.skipSilent)) && slot.slotLenSec > HOLD_MIN_SEC
    if (plays === "sound" || crossed) stops.add(slot.cellId)
  }
  return stops
}

// ── AQU-2253 (review 2, Nov 9): "is there anything to play in these lines?" ──
//
// Two questions, asked by different callers, so they have two names:
//
//  - `linesPlaybackStopsAt` (above): the queue's own answer, the film behind
//    the lines counted. Asked where a PERSON picks the lines to play: the
//    bottom strip's Play, "Play selected", and a chapter picked in the
//    chapter picker while Play all plays (lib/timeline/chapter-pick's
//    `planChapterPick`). A chapter only the film can play is played when
//    someone asks for it: the film is behind its lines and the lines nobody
//    recorded are crossed with it.
//
//  - `linesHaveAnythingOfTheirOwnToPlay`: a take or an original, the film
//    NOT counted. Asked by Play all's own move into the next chapter when a
//    chapter plays out (lib/timeline/chapter-pick's `nextChapterForPlayAll`,
//    from ProjectWorkspace's `onQueueRanOut`). That move is made only by a
//    run that does not already hold the later chapters (since the
//    whole-book timeline, a run of the timeline holds the whole book and
//    plays them itself, under the film). A run of one chapter started on
//    its own clock from 0:00, where the film behind a chapter nobody has
//    recorded would be the film's opening again: so it goes on only into a
//    chapter with something of its own.

/**
 * A take or an original of the lines' own, the film not counted: what Play
 * all asks of the next chapter before it goes on into it. See above. (What
 * the queue plays for a line itself, `masterAudioForCell`.)
 *
 * AQU-2495 (review, Nov 9; carried in by the merge with dev, Nov 19):
 * following the recordings, a take on an added track is the lines' own too
 * (AQU-2252 lays the tracks into the programme), so Play all goes on into a
 * chapter recorded only on added tracks. `ask` is the timing and tracks to
 * answer for; absent, what the queue was told.
 */
export function linesHaveAnythingOfTheirOwnToPlay(
  cells: CellData[],
  ask?: Pick<PlaybackAsk, "freeTiming" | "tracks">,
): boolean {
  if (cells.some((c) => masterAudioForCell(c) !== undefined)) return true
  const { freeTiming, tracks } = ask ?? queuePlaybackAsk()
  if (!freeTiming) return false
  const played = playedProgramme(cells, tracks)
  return played != null && played.underLayers.size > 0
}

// ── Dubs over a linked picture (AQU-646 round 5) ────────────────────────────
//
// A subtitle file timed against footage has no imported source recording, so
// the queue's master element has nothing to play and its clock means nothing.
// The PICTURE is the master there — and until now that meant a recorded take
// could not be heard against the film it was recorded for, which is the whole
// point of the workflow.
//
// This is not a second engine. Everything below the plan — the overlay pool and
// its eviction, `executeFire`, `wireOverlayElement`, the byte-resolution
// ladder, trims, the audibility sweep — is already clock-agnostic, and
// `planTargetOverlay` already takes the master's second as a plain parameter.
// Only the thing that TICKS changes.
//
// WHY A SWEEP RATHER THAN THE QUEUE'S ARM/FIRE MACHINE. The queue plays a
// programme forward and arms one dub at a time, with a lookahead slot for a
// chip dragged backwards. A film is randomly seekable: the user scrubs, jumps
// between cues, and drags takes off their line by design. So this asks the
// simpler, stateless question every tick — "which dubs should be audible at
// this second, and which of those are not already sounding?" — which is
// idempotent, needs no arm to keep in sync with a scrub, and gets negative
// offsets and overlapping takes for free. The per-cell decision is still
// `planTargetOverlay`, so the timing maths has exactly one home.

/** Set while a linked picture is driving. Null = the queue owns playback.
 *  `restock`: the next takes must be made ready on the next tick — the driver
 *  began, the cells changed, or play was pressed. */
let externalDubs: { playing: boolean; lastSec: number; restock: boolean; lastTickMs?: number } | null = null

/** Beyond this, a clock move is a SCRUB rather than playback — the dubs that
 *  were ringing belong to a part of the film we have left. Generous next to
 *  timeupdate's ~250ms so ordinary play never trips it. */
const EXTERNAL_SEEK_SLOP_SEC = 1.5

/** Begin driving dubs from a picture. Idempotent; refreshes the cell list. */
export function startExternalDubs(ctx: PlayContext): void {
  releaseMediaKeys() // (stage 2 review, finding 7): the film's or the clock's file now
  beginRun(ctx)
  if (!externalDubs) externalDubs = { playing: false, lastSec: 0, restock: true }
}

/**
 * Play selected on the virtual clock (review of the Dec 8 pass): the lines
 * whose takes sound while the clock plays the chosen lines; null, every line.
 * A take of a line not chosen is neither started nor handed to the mixer.
 */
let externalOnly: ReadonlySet<string> | null = null

/** The lines the clock's dubs are made from: the chosen ones, during a run. */
function externalCells(cells: CellData[]): CellData[] {
  const only = externalOnly
  return only ? cells.filter((c) => only.has(c.id)) : cells
}

/** Set (or, null, clear) the lines a Play selected run on the clock sounds. */
export function setExternalDubsOnly(only: ReadonlySet<string> | null): void {
  externalOnly = only
  if (!externalDubs) return
  // What was made ready for the lines left out goes now.
  if (only) disposeAllOverlays()
  externalDubs.restock = true
  replanUpcomingDubs(liveDubClock()?.sec ?? null, { masterIsExternal: true })
}

/** Hand playback back (file switch, the picture going away, unmount). */
export function stopExternalDubs(): void {
  if (!externalDubs) return
  abortFetches() // AQU-2501 (stage 1 review, finding 8): the film going away
  dubLetGoHold()
  externalDubs = null
  externalOnly = null
  pendingDubs = []
  disposeAllOverlays()
}

/** The picture's cells changed under us — a take recorded, deleted or retimed. */
export function updateExternalDubCells(cells: CellData[]): void {
  if (!externalDubs || !activeContext) return
  activeContext = { ...activeContext, cells }
  handedCells = cells
  heardToEnd.clear() // AQU-2501 (Nov 19): a take moved or re-recorded may be heard again
  refreshMemoryLevels()
  externalDubs.restock = true
  // AQU-2471 (review, Nov 9): the clips waiting in memory for their start are
  // planned again now — the timer that hands one to the mixer can come round
  // before the film's next tick does.
  replanUpcomingDubs(liveDubClock()?.sec ?? null, { masterIsExternal: true })
}

/**
 * The picture started or stopped. Overlays follow it exactly, the same way the
 * queue's overlays follow its master element's play/pause.
 */
export function setExternalDubsPlaying(playing: boolean): void {
  if (!externalDubs || externalDubs.playing === playing) return
  externalDubs.playing = playing
  if (playing) {
    externalDubs.restock = true
    wakeMixer() // AQU-2471 (review, Nov 9): Play on the film; see startQueue
  } else clearDueTimer()
  // AQU-2501 (stage 2 review, finding 6): started while held (its own
  // controls): Play resumes into the hold — stopped again unless it is ready.
  if (playing && dubHold) {
    dubHoldWant(true)
    if (dubHold) return
  }
  if (playing) dubPlayPool() // AQU-2501 (stage 2)
  else for (const entry of [...overlayPool]) entryPause(entry)
}

/** True while a picture is driving and running — the overlay autostart test. */
function externalDubsRunning(): boolean {
  return externalDubs?.playing === true
}

/**
 * One tick of the picture's clock. Fires every dub that should be sounding at
 * `sec` and is not already.
 */
export function tickExternalDubs(sec: number): void {
  const ctx = activeContext
  if (!externalDubs || !ctx || !Number.isFinite(sec)) return
  const drift = sec - externalDubs.lastSec
  // Backwards, or further forward than playing could carry us: a scrub. Only
  // then is a wholesale re-cue right — doing it every tick would restart a
  // ringing dub four times a second.
  const seeked = drift < 0 || drift > EXTERNAL_SEEK_SLOP_SEC
  externalDubs.lastSec = sec
  externalDubs.lastTickMs = performance.now()
  if (seeked) {
    abortFetches() // AQU-2501 (stage 1 review, finding 8): a scrub
    // AQU-2501 (stage 2 review, finding 6): a scrub while held keeps the hold
    // and the person's intent, and decides afresh at the new place: what is
    // due there and not ready holds it on; nothing, and it carries on.
    if (dubHold) {
      dubHold.plans = []
      dubHold.now.clear()
      dubHold.since = performance.now()
    }
    disposeAllOverlays()
  }

  // Stage 3: every cell × every TRACK. Still one stateless sweep — the driver
  // needed no state of its own, so the fan-out is the whole change here.
  const sounding = soundingKeys()
  let fired = false
  for (let i = 0; i < ctx.cells.length; i++) {
    if (externalOnly && !externalOnly.has(ctx.cells[i].id)) continue
    for (const slot of targetSlots) {
      // `advance` even on a scrub: `seek` means "silence everything else",
      // which the dispose above has already done, and asking for it per cell
      // would make each cell cancel the one before it.
      const plan = planTargetOverlay(ctx.cells, i, sounding, "advance", sec, {
        masterIsExternal: true,
        slot,
      })
      if (plan.kind === "fire") {
        executeFire(plan)
        fired = true
      }
    }
  }
  // The next takes, made ready while these play. Not every tick: what is next
  // only changes when something starts, the playhead jumps or the cells change.
  if (seeked || fired || externalDubs.restock) {
    externalDubs.restock = false
    stockUpcomingDubs(externalCells(ctx.cells), sec, { masterIsExternal: true })
  }
  if (seeked) dubRecheckHold()
  aimDueTimer()
}

/** DEV seam for the browser passes, beside `__aqDubDebugSnapshot`. */
export function getExternalDubsSnapshot(): {
  driving: boolean
  playing: boolean
  pool: { cellId: string; audioId: string; paused: boolean | null; muted: boolean | null; memory: boolean }[]
} {
  return {
    driving: externalDubs != null,
    playing: externalDubs?.playing === true,
    pool: overlayPool.map((e) => ({
      cellId: e.cellId,
      audioId: e.audioId,
      paused: entrySounds(e) ? entryPaused(e) : null,
      muted: entryMuted(e),
      memory: e.memory != null,
    })),
  }
}
