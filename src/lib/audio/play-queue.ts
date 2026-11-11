// Single-file play queue. Walks cells in order, plays each cell's
// preferred audio (recording > generated voice), and advances on end. The
// caller hands us a snapshot of cells + a "fetch bytes for this attachment"
// callback so the queue stays decoupled from useCellAudio's complex
// per-cell state machine.

import { useMemo, useSyncExternalStore } from "react"
import type { CellData } from "@/hooks/useCells"
import { fetchCellAudio, fetchCellAudioRange, getCellAudioStreamUrl, parseFrontierAudioUrl, audioIdSeededWith, probeCellAudioPresent, WholeFileAnswer } from "./upload"
import { activeTargetForCell, resolveTargetAudio, resolveTargetPieces, sourceClipAudioForCell, type TargetAudioRef } from "./track-audio"
import { isDefaultTrackSlot, RECORDING_SLOT, slotAudible } from "@/lib/timeline/track-slots"
import { selectedPieceIds } from "@/lib/sync/cell-audio-read-types"
import { effectiveAttachmentDurationMs, targetChipGeom, targetDueSec } from "@/lib/timeline/lane-timing"
import { playedProgramme, slotAtProgrammeSec, slotHasNothingToPlay, type Programme, type ProgrammePiece, type ProgrammeSlot } from "@/lib/timeline/programme"
import { buildLayerSchedule, layerIndexAfter, layersDueAt, layersSoundIn, lineTailAt, NO_LAYERS, type LayerSchedule, type ProgLayerRef } from "./play-queue-layers"
import type { AudioTimingMode } from "@/lib/parsers/types"
import { audioSyncTokenFetcherForSession } from "./sync-token-fetcher"
import { audioCacheGet, audioCacheGetRange, audioCacheHas, audioCachePut } from "./bytes-cache"
import { joinedClip, seekableClip, tailCutNow } from "./tail-cut"
import { takePlayWindow } from "./kept-window"
import { preferredPlaybackExt } from "./lossless-sibling"
import { getAudioQualityPref, type AudioQuality } from "@/lib/store/audio-quality-pref"
import { getSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { audioMimeForExt } from "./mime"
import type { FrontierSession } from "@/lib/frontier/types"
import { claimActiveAudio, clearActiveAudioIf, getActiveAudio, type ActiveAudioController } from "./audio-coordinator"
import { t } from "@/lib/i18n/standalone"
import { clipLevelOf, isMixed, mixElement, mixerWakeWait, mixIfAwake, playUnmixed, setMixerVolume, setPlayerMuted, setPlayerVolume, wakeMixer } from "./mixer"
import { createMemoryVoice, DECODE_AHEAD_SEC, decodeSoundAhead, MEMORY_CLIP_MAX_SEC, memoryBytesFree, memoryFailedAt, memoryMayHold, memoryPlaybackReady, memorySound, WHOLE_RECORDING, type ClipSource, type MemorySound, type MemoryVoice, type SoundSpan } from "./memory-clips"
import { getOutputContext, peekOutputContext } from "./output-context"
import { micIsHeld } from "./mic-hold"
import { SCHEDULE_AHEAD_SEC } from "./clip-preview-window"
import { selectQueueForFile, type QueueForFile } from "./queue-scope"
import { isHiddenCell } from "@/lib/cells/hidden"
import { isHandheldDevice } from "@/lib/platform"
import { noteStartDelay, startDelaySec, type PlayerKind } from "./player-start-delay"
import { HOLD_PATIENCE_MS, HOLD_SAYS_LOADING_MS } from "./hold-rules"
import { lineName, sayLineSkipped, sayTapToHear } from "./hold-notice"
import { getVideoController, setHeldIntentListener, setTransportHeld } from "@/lib/timeline/video-controller"

export type { QueueForFile }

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

function setState(next: QueueState): void {
  state = next
  // AQU-2501 (stage 2 review, finding 7): the browser is told whether the run
  // plays (a hold counts as playing) while the queue holds the media keys, and
  // the keys are let go when the run is over.
  if (next.kind === "idle") releaseMediaKeys()
  else mediaKeysShow()
  notify()
}

export function getQueueState(): QueueState { return state }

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

/** User-facing copy for the "this clip has no bytes to play" state. */
export const MISSING_AUDIO_MESSAGE = "This clip's audio is missing."

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useQueueState(): QueueState {
  return useSyncExternalStore(subscribe, () => state, () => IDLE)
}

// ── Current-cell selectors (2026-08-07) ─────────────────────────────────────
// The stacked media lens highlights and follows the RUNNING cell in the text
// table. Selector-shaped subscriptions on the same store: the per-cell hook
// re-renders exactly the two rows affected by a cell boundary, and the id
// hook gives the follow driver one primitive value instead of state objects.

function runningCellId(): string | null {
  return state.kind === "playing" || state.kind === "loading" ? state.cellId : null
}

/** True while the queue is RUNNING (playing/loading) this exact cell. */
export function useIsQueueCurrentCell(cellId: string | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (cellId != null ? runningCellId() === cellId : false),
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

/** Clip seconds while Play All is sounding this cell, otherwise null.
 *  Other rows keep a stable null so the transport tick does not repaint them. */
export function useQueueCellPlayhead(cellId: string | undefined): number | null {
  return useSyncExternalStore(
    subscribeClock,
    () => {
      if (!cellId || state.kind !== "playing" || state.cellId !== cellId) return null
      return progress.currentTime
    },
    () => null,
  )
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
 *  paused there — otherwise null. Unlike useQueueCellPlayhead it holds the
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
}): void {
  state = next.playing && next.cellId
    ? { kind: "playing", cellIndex: 0, cellId: next.cellId }
    : IDLE
  progress = { ...progress, currentTime: next.currentTime, ...(next.duration != null ? { duration: next.duration } : {}) }
  notify()
  notifyProgress()
}

// ── Missing-clip registry (decision 2026-08-05) ─────────────────────────────
// Lines whose dub audio DEFINITIVELY 404'd (deleted, or an upload that never
// completed) — the timeline paints a per-chip badge from this, so the user is
// told even when the verse keeps playing on its other side. cellId → the dub
// attachment audioId that died (the identity the clearing sweep checks).
// Never marked from a probe "unknown" (a flaky network must read as today's
// transient behavior) and never for a pendingSync clip (an outbox take
// legitimately 404s server-side — that is "saving", not "missing").

const missingClips = new Map<string, string>()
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
  if (missingClips.get(cellId) === audioId) return
  const cell = activeContext?.cells.find((c) => c.id === cellId)
  if (cell?.attachments?.[audioId]?.pendingSync) return // saving, not missing
  missingClips.set(cellId, audioId)
  notifyMissing()
}

/** Re-derive the registry against a fresh cell list: an entry survives only
 *  while its cell still exists and still points at the SAME dead clip. */
function sweepMissingClips(cells: readonly CellData[]): void {
  if (missingClips.size === 0) return
  const byId = new Map(cells.map((c) => [c.id, c]))
  let changed = false
  for (const [cellId, audioId] of missingClips) {
    const cell = byId.get(cellId)
    const target = cell ? resolveTargetAudio(cell) : null
    if (!cell || target?.audioId !== audioId || cell.attachments?.[audioId]?.pendingSync) {
      missingClips.delete(cellId)
      changed = true
    }
  }
  if (changed) notifyMissing()
}

function subscribeMissing(listener: () => void): () => void {
  missingListeners.add(listener)
  return () => { missingListeners.delete(listener) }
}

/** Cells whose dub audio is definitively missing (server 404). */
export function useMissingClipCells(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeMissing, () => missingSnapshot, () => EMPTY_MISSING)
}

export function getMissingClipCells(): ReadonlySet<string> {
  return missingSnapshot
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
}

let progress: QueueProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
const progressListeners = new Set<() => void>()

function notifyProgress(): void { for (const l of progressListeners) l() }

function setProgress(patch: Partial<QueueProgress>): void {
  // The clock domain is re-derived on EVERY publish rather than passed in by
  // each of the ~15 writers: the programme and dubbing paths both write
  // `currentTime`, and a writer that forgot the tag would silently hand a
  // per-clip second to a consumer painting a programme position. (AQU-1747)
  progress = { ...progress, ...patch, programmeClock: progOwnsProgressClock() }
  notifyProgress()
}

function subscribeProgress(listener: () => void): () => void {
  progressListeners.add(listener)
  return () => { progressListeners.delete(listener) }
}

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
}

let audibility: TrackAudibility = { source: true, target: true }
const audibilityListeners = new Set<() => void>()

export function setQueueAudibility(next: TrackAudibility): void {
  audibility = {
    source: Boolean(next.source),
    target: Boolean(next.target),
    ...(next.bySlot ? { bySlot: { ...next.bySlot } } : {}),
  }
  // AQU-2471 (review, Nov 9): through setPlayerMuted, which keeps a player
  // straight to the output muted while the main volume is 0 as well.
  if (currentAudio) setPlayerMuted(currentAudio, !audibility.source)
  if (progSpare) setPlayerMuted(progSpare.el, !audibility.source) // AQU-2501 (review 2, Nov 9)
  // PER ENTRY now, not one blanket flag. Adding `slot` to `OverlayEntry` is
  // what gave this sweep something to discriminate on — before it, every
  // overlay in the pool followed the single `target` boolean and there was no
  // way to silence one track and not another.
  for (const e of overlayPool) entrySetMuted(e, !slotAudible(audibility, e.slot))
  for (const l of audibilityListeners) l()
}

export function getQueueAudibility(): TrackAudibility { return audibility }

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
   * on time.
   */
  ringOut?: true
  /**
   * AQU-2501 (review 2, Nov 9): a line's own take on a PLAYER, handed over
   * AHEAD of its line and told to play its measured start delay before its
   * moment (`progTakeAheadOnPlayer`), so it sounds on that moment rather than
   * a start delay after it. `dueSec` is the programme second its window's
   * start is due at; the rest is what puts it back as the made-ready player
   * (`progPrefetch`) if the moment moves before its line opens.
   */
  ahead?: { dueSec: number; clipSec: number; url: string; joinKey: string; quality: AudioQuality }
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
  if (!same && timingMode === "audioFirst" && progIndex >= 0 && activeContext) updateQueueCells(activeContext.cells)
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
  if (timingMode === "audioFirst" && progIndex >= 0 && activeContext) updateQueueCells(activeContext.cells)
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

/** The (cell, slot) pairs currently sounding. A cell alone is not enough: two
 *  takes on one line, on different tracks, are the point of multi-track. */
function soundingKeys(): ReadonlySet<string> {
  // AQU-1767: each entry answers for its track AND for its own piece, so a cut
  // line's second piece is not mistaken for the first one still ringing.
  return new Set(overlayPool.flatMap((e) => [`${e.cellId}\u0000${e.slot}`, overlayPieceKey(e.cellId, e.slot, e.audioId)]))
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
/** The verses of `programme` that are hidden lines. AQU-2251 (Sam, Oct 29):
 *  following the recordings a hidden line is skipped — never played through
 *  in silence, whatever "Skip lines with nothing to play" says. (Following the
 *  source under a film or a recording it is passed through instead: see
 *  `progPlaysThroughSilence`.) */
let progHiddenCellIds: ReadonlySet<string> = new Set()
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
 *  CUED instead of auto-playing after the user said stop. Reset by playAt. */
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
  if (e.element) void playOwn(e.element).catch(() => { /* user-driven, ignore */ })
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
 * the players MADE READY ahead of their turn: the next takes on each track
 * (`dubStash`, two per track) and the next line's own take (`progPrefetch`).
 * A browser counts those too, and on an iPad with eight tracks they doubled
 * the ceiling. Sounding comes first: at the ceiling no player is made ready
 * (stockDub; browser pass, Nov 9: nor for the next line's take —
 * progPrefetchNext), and one already made gives way to a clip that is due
 * (makeRoomForPlayer) before any sounding clip is pushed out.
 * (Review, Nov 9: …except that one seat is always kept for the next line's
 * own take — `seatKeptForNextTake`.)
 */
function playerCount(): number {
  return soundingPlayerCount() + dubStash.size + (progPrefetch ? 1 : 0)
}

/**
 * AQU-2471 (review, Nov 9): following the recordings, ONE seat under the
 * ceiling is always kept for the next line's own take, so the dialogue never
 * pays for the layers. Fix 3 let the layers take every seat at the ceiling;
 * the next line's take then had no player made ready, was loaded cold when its
 * line opened, and the whole transport — every sounding layer, and the take
 * before still ringing on — paused while it loaded, at every line change for
 * as long as the pool was full.
 *
 * The player made ready for it (`progPrefetch`) IS that seat, and is counted
 * in `playerCount` like any other; until it is made, the seat is held empty
 * (1 here). So with a ceiling of 16, at most 15 other things sound while a
 * next line's take is made ready, and a layer that cannot get a seat waits and
 * starts as soon as one of the others is free. A player made ready for a
 * coming LAYER never holds it either: it is a head start, and gives way
 * (progPrefetchNext).
 */
function seatKeptForNextTake(): number {
  if (progPrefetch || progIndex < 0) return 0
  // AQU-2501 (review 2, Nov 9): that player started early, in the pool already.
  if (overlayPool.some((e) => e.ahead)) return 0
  // AQU-2501 (stage 1): and none for a take memory holds: it needs no player.
  return progNextTakeOnPlayer() ? 1 : 0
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
  for (let oldest = oldestPlayer(); oldest && full(); oldest = oldestPlayer()) removeOverlayEntry(oldest)
}

/** The player the ceiling pushes out first: the oldest layer, then the oldest. */
function oldestPlayer(): OverlayEntry | undefined {
  return overlayPool.find((e) => !e.memory && e.layer) ?? overlayPool.find((e) => !e.memory)
}

/**
 * AQU-2471 (browser pass, Nov 9): room for the player a LINE'S OWN take is
 * about to take, following the recordings. A line's own new take is never kept
 * waiting by layers. Its own made-ready player (`adopting`) is a seat it
 * already holds. Without one, at the ceiling, what gives way is first the
 * players made ready for other clips — a head start, not sound — and then the
 * oldest layer sounding on a player: a take on another track before an earlier
 * line's own take that is ringing on under this one (AQU-2432), which is the
 * last to go. So the ceiling holds here too; it used to be passed by one.
 */
function makeRoomForLineTake(adopting: boolean): void {
  const full = () => playerCount() - (adopting ? 1 : 0) >= playerCeiling()
  if (!full()) return
  for (const key of [...dubStash.keys()]) {
    disposeStashed(key)
    if (!full()) return
  }
  // One made ready for some other take (the lines re-flowed since) is no use now.
  if (!adopting) disposeProgPrefetch()
  // (Review, Nov 9): with a seat always kept for the next line's take
  // (seatKeptForNextTake) an ordinary line change never gets here, even one
  // that overlaps the line before. What is left is a line opening with no
  // player made ready for it — the takes of the lines before still ringing on
  // when it was due one, a re-flow, a failed load — and the rule holds there.
  while (full()) {
    const oldest =
      overlayPool.find((e) => !e.memory && e.layer && !isDefaultTrackSlot(e.slot)) ??
      overlayPool.find((e) => !e.memory && e.layer)
    if (!oldest) return
    if (oldest.element && !oldest.element.paused) progLayersHeardOut.add(layerKey(oldest))
    removeOverlayEntry(oldest)
  }
}

function disposeAllOverlays(): void {
  while (overlayPool.length > 0) removeOverlayEntry(overlayPool[overlayPool.length - 1])
  disposeDubStash()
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
 * on time.
 */
function aimTakeEdge(): void {
  clearTakeEdge()
  const audio = currentAudio
  const w = currentTrim
  if (!audio || audio.paused || !w?.take) return
  const now = audio.currentTime
  let edge = w.end
  for (const g of w.gaps ?? []) if (g.start > now && g.start < edge) edge = g.start
  if (!Number.isFinite(edge) || edge <= now) return
  const rate = audio.playbackRate || 1
  takeEdgeTimer = setTimeout(() => {
    takeEdgeTimer = null
    queueTickAt?.(Math.max(currentAudio?.currentTime ?? edge, edge))
  }, ((edge - now) / rate) * 1000)
}

/** Set playback speed for the queue (applies live + to subsequent tracks). */
export function setQueueRate(rate: number): void {
  // AQU-2501: the programme's clock runs on at the new speed from where it is
  // — (review, Nov 9, finding 4) or, held for a player still to sound, stays
  // held there.
  if (progClock?.held) progClock = { ...progClock, rate: rate || 1 }
  else if (progClock) {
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
  }
  aimTakeEdge()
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
  const att = cell && url
    ? Object.values(cell.attachments ?? {}).find((a) => a.url === url && !a.isDeleted && a.role !== "source")
    : undefined
  const level = clipLevelOf(att)
  if (mixElement(audio, slot ?? att?.slot ?? (att ? RECORDING_SLOT : "source"), level, { unlessAsleep: true })) audio.volume = 1
  else playUnmixed(audio, level, progress.volume)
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

/** Give a context that is waking its moment before a master in it is made
 *  again (mixer.ts, `mixerWakeWait`). True: still asleep, make it again. */
async function masterStillAsleep(el: HTMLAudioElement): Promise<boolean> {
  const wait = mixerWakeWait(el.currentSrc || el.src)
  if (wait) await wait
  return currentAudio === el && masterInSleepingMixer(el)
}

// ── Per-cell audio resolution ───────────────────────────────────────────────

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
 * same), so the pool entry, the prefetch and the reconcile all agree.
 */
function progTargetFor(cell: CellData): TargetAudioRef | null {
  return resolveTargetPieces(cell)[0] ?? null
}

/** Which pieces a slot's joined clip holds, for matching a prefetched one. */
function progJoinKey(slot: ProgrammeSlot): string {
  // AQU-2432: and how far each sounds over the one in front.
  return slot.targetPieces?.map((p) => `${p.audioId}@${p.start}-${p.end}+${p.gapBeforeSec ?? 0}-${p.overlapBeforeSec ?? 0}`).join("|") ?? ""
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
 * deliberate one-cell context ("play just this line") builds a one-slot
 * programme that starts at 0, so publishing its clock as a programme position
 * would yank a file-wide playhead to the left edge — exactly the bug the
 * per-take guard was added for, arriving by another route.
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

/** Rebuild the layout from the live cells. Cheap and pure — nothing is stored,
 *  so a trim or a new take just re-flows on the next call. */
function progRebuild(): void {
  const ctx = activeContext
  if (!ctx || timingMode !== "audioFirst") {
    programme = null
    progHiddenCellIds = new Set()
    progUnderLayers = new Set()
    progLayers = NO_LAYERS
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
  // Hidden lines keep their place (the timeline draws them there, faded) but
  // their takes are taken out of what plays: a hidden verse sounds only its
  // original, and one with no original is skipped.
  // AQU-2251: the same answer the timeline's ⋯ asks before it offers "Skip
  // lines with nothing to play", so the row and the playback cannot disagree.
  const played = playedProgramme(ctx.cells, {
    layerSlots: targetSlots.filter((slot) => !isDefaultTrackSlot(slot)),
    layerTrackSlots,
  })
  if (!played) {
    programme = null
    progHiddenCellIds = new Set()
    progUnderLayers = new Set()
    progLayers = NO_LAYERS
    return
  }
  programme = played.programme
  progHiddenCellIds = played.hiddenCellIds
  progUnderLayers = played.underLayers
  progLayers = buildLayerSchedule(programme, ctx.cells)
  setProgress({ duration: programme.totalSec })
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
 * Never a hidden line: with its take taken out it has nothing to hear, and it
 * is stepped over whichever way the setting is.
 *
 * Hidden lines (Sam, Oct 29). Following the recordings, a hidden line is
 * skipped: the playhead jumps it, whatever "Skip lines with nothing to play"
 * says. So is one on the built-in clock (following the source, on a file with
 * no film and no source audio — lib/timeline/silent-lines). Following the
 * source on a file with a film or source audio, it is NOT jumped: the film and
 * its own sound play on across it and only the line's own takes stay silent,
 * because skipping it would cut real time out of the show. Following the
 * source, the queue (the recording's clock) and the dub driver (a film's)
 * already do that: a hidden section keeps its recording (masterAudioForCell),
 * so Play all, next and previous line and seeks pass through it, and
 * planTargetOverlay holds back only its take (play-queue.hidden-lines.test.ts).
 */
function progPlaysThroughSilence(slot: ProgrammeSlot): boolean {
  // AQU-2432 (Sam, Nov 9): an unrecorded line whose ROOM was closed to nothing
  // (the next take dragged earlier against it) has no time to play through —
  // it is stepped over whichever way the setting is, so the take after it
  // follows the take before it at once and it is never "the line playing".
  if (slot.slotLenSec <= HOLD_MIN_SEC) return false
  return slotHasNothingToPlay(slot, progHiddenCellIds, progUnderLayers) && !getSkipSilentLinesPref()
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

/** Whether playback stops at this verse at all (`progNextPlayable`). */
function progIsStop(slot: ProgrammeSlot): boolean {
  if (progHasNoRoom(slot)) return false
  // AQU-2252: a line a layer sounds in is played, even with nothing of its own.
  return progSlotHasSound(slot) || progSlotHolds(slot, slot.startSec) || progPlaysThroughSilence(slot)
}

/** The next verse playback goes to, from `from` onward: one with anything to
 *  play, or — the setting off — any verse at all. -1 when done. Next/previous
 *  line, seeks past the end and the hand-on at a verse's end all ask this. */
function progNextPlayable(from: number): number {
  const slots = programme?.slots ?? []
  for (let i = Math.max(0, from); i < slots.length; i++) {
    if (progIsStop(slots[i])) return i
  }
  return -1
}

function progPrevPlayable(from: number): number {
  const slots = programme?.slots ?? []
  for (let i = Math.min(from, slots.length - 1); i >= 0; i--) {
    if (progIsStop(slots[i])) return i
  }
  return -1
}

/** The next verse with something to HEAR, whatever the setting — what the
 *  prefetch stocks, so the take after a silent verse is warm when it's due. */
function progNextWithSound(from: number): number {
  const slots = programme?.slots ?? []
  for (let i = Math.max(0, from); i < slots.length; i++) {
    if (progSlotHasSound(slots[i])) return i
  }
  return -1
}

function progFinish(): void {
  progClock = null // AQU-2501
  progStopStartWatches() // (review 2, Nov 9)
  progClearAheadTimer()
  progClearGate()
  progClearLead()
  progClearLayerTimer()
  progLeftOut.clear()
  progLayersHeardOut.clear()
  progStopEndStop()
  disposeProgPrefetch()
  progDropSpare() // AQU-2501 (review 2, Nov 9): the original's other player, for a line that will not come
  // AQU-2501 (stage 2 review, finding 7): the run is over, and so is its
  // original's player: nothing is left that a media key (or the browser's own
  // default, once the keys are let go) could play on alone past the last line.
  disposeCurrentSourceOnly()
  disposeAllOverlays()
  progIndex = -1
  setState(IDLE)
}

/** The clocking side reached the end of its verse — on to the next.
 *
 * Pre-merge round: this is the ONE caller that passes `seamless` — an
 * automatic advance is the only situation where "play straight on without a
 * seek" can be correct, and planFreeSourceAdvance's position check keeps
 * every funneled-in case honest (early-ending dubs, gate-timeout parks,
 * gaps). Skips, seeks, resume re-entries and updateQueueCells all keep the
 * full cue path — a user's navigation always seeks. */
function progAdvance(): void {
  const next = progNextPlayable(progIndex + 1)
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
  progClockHandOver(nextSlot) // AQU-2501
  // AQU-2501 (review, Nov 9), finding 7: the line change was noticed after
  // the clock reached it — a long task, timers held back in a background
  // tab — while the audio clock ran on. (Review 2, Nov 9, finding 3): judged
  // against the line the clock is IN now, not the one being left. Lines whose
  // whole time went by meanwhile are over (a take handed over ahead played on
  // its sample all the same); the line the clock is in is played from its
  // start, a little late, the clock following it — and joined where the
  // clock is only when the page was frozen for longer than PROG_FROZEN_SEC.
  const now = progClockSec()
  if (now != null && (now >= nextSlot.startSec + nextSlot.slotLenSec - PROG_END_EPS_SEC || now - nextSlot.startSec > PROG_FROZEN_SEC)) {
    progLandAtClock(now)
    return
  }
  void progPlaySlot(next, null, true, false, /* seamless */ true)
}

/**
 * AQU-2501 (review 2, Nov 9), finding 3: a line entered this long after the
 * clock reached it was behind a FROZEN page, and is joined where the clock
 * is; anything shorter is a late beat and the line is played from its start,
 * the clock following it. Two seconds: above the 0.3-1 s long tasks of a
 * slow phone (a render of a big timeline, a collaborator's update, garbage
 * collection) and the once-a-second timers of a tab in the background, which
 * the last round's 0.3 s caught (cutting a take's first words, or dropping a
 * short line unheard); well below the 6 s freeze the rule was made for, where
 * starting the line from its start would put everything after it that late.
 */
const PROG_FROZEN_SEC = 2

/** Finding 7: carry the run on from programme second `sec`, where the clock
 *  is, keeping the clock (it is the truth: the takes handed to the mixer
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
  if (progIsStop(slot)) {
    // (Review 2, Nov 9, finding 3): from its start when it is not that late.
    if (sec - slot.startSec <= PROG_FROZEN_SEC) void progPlaySlot(index, null, true, false, /* seamless */ true)
    else void progPlaySlot(index, sec, true, false)
    return
  }
  // A line with nothing to play there: on to the next one that has, from its start.
  const next = progNextPlayable(index + 1)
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
 * failed as it played. One left out is not fetched, decoded, cued or held for
 * again: asked for again under the music it starved every later take of a
 * download slot, and the person had already been told it was left out.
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
/** A timer this close to a layer's start fires it (DUE_EARLY_SEC's twin). */
const LAYER_EARLY_SEC = 0.012

const layerKey = (l: { cellId: string; slot: string; audioId: string }) => overlayPieceKey(l.cellId, l.slot, l.audioId)

/** May the layers sound? While the run plays — never while it holds, or a
 *  start waits for what it needs (AQU-2501, stage 2: a hold stops EVERYTHING,
 *  so it carries on together; the line-change wait that let them play on is
 *  gone). */
function progLayersMayPlay(): boolean {
  return timingMode === "audioFirst" && state.kind === "playing" && !progGate
}

/** AQU-2501 (review, Nov 9): may a layer START now? Not while the clock is
 *  held for a player that is starting (findings 2 and 6: it starts with that
 *  player, on its clock) — a take on a player at a speed other than 1×. */
function progLayersMayStart(): boolean {
  return progLayersMayPlay() && !progClock?.held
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
// The clock follows a side only where the side is the better truth — see
// `progKeeper`, the one place that says who keeps time on a line, and
// `progClockRead`. With no context at all (no Web Audio, or the microphone
// held before one was opened) the lines are clocked by their sides, as before.
//
// AQU-2501 (review, Nov 9), finding 2, option (a): a take never overlaps the
// next unless someone dragged it to. A line's own take on a PLAYER starts a
// little after it is told to (40-120 ms), so the clock is HELD at the take's
// start until the player is really moving, and then runs from where the take
// is: the line ends with its take, and the next take starts as it ends. A
// player that stutters mid-take holds the clock the same way. Takes from
// memory after it are exact against that clock and add nothing: the lateness
// of one player take is passed on once, never more than players themselves
// add. (The ring-out below is left for what is within PROG_TOLERANCE_SEC.)

interface ProgClock {
  /** The programme second at `at`. */
  sec: number
  /** When that was (or will be) on the base clock, in seconds. */
  at: number
  rate: number
  /** The audio context's clock, or — while it sleeps (Safari before a tap) — the page's. */
  base: "audio" | "perf"
  /**
   * AQU-2501 (review, Nov 9), findings 2 and 6: HELD at `sec` — it does not
   * run — while the player the line is timed against (`el`: its own take on a
   * player, or the original its take from memory starts with) has been told
   * to play and is not moving yet, or has stopped moving mid-take; or (el
   * null) while a line change waits a moment for a side (`progPlaySlot`).
   * Nothing is handed to the mixer on a held clock, and no layer starts; when
   * `el` moves the clock runs on from where it is (`progReleaseClock`), and
   * `then` starts what waited for it.
   */
  held?: { el: HTMLAudioElement | null; clipSec: number; then: (() => void) | null; sinceMs: number; saidLoading?: true }
}
let progClock: ProgClock | null = null
/** When the clock last moved the playhead (a take from memory has no player to tick it). */
let progClockShownAtMs = -Infinity
/** Watches a held clock's player, every few ms, for the moment it moves. */
let progHeldTimer: ReturnType<typeof setTimeout> | null = null

/**
 * AQU-2501 (review, Nov 9): THE tolerance of the programme's clock. A player
 * this close to the clock is where the clock is; past it the clock follows
 * the player (a late start, a stutter, one reading ahead). So two takes
 * nobody dragged together never overlap by more than this, and a take that
 * ends this close to its line's end ended with its line.
 */
const PROG_TOLERANCE_SEC = 0.02
/** How far a player clocking its line may fall behind before the clock waits
 *  for it: a stall, not a late start (those are under a fifth of a second). */
const PROG_STALL_SEC = 0.3
/** This close to its end a line has reached it (an audio clock moves in steps of about 3 ms). */
const PROG_END_EPS_SEC = 0.003
/** How often a held clock looks at its player. */
const PROG_HELD_POLL_MS = 4
// (AQU-2501, stage 2): a held clock — a take on a player, at a speed other
// than 1×, told to play and not moving yet — says "loading" and is given up
// by the hold's one rule and one patience (hold-rules.ts).

function progClockBaseNow(base: ProgClock["base"]): number | null {
  if (base === "perf") return performance.now() / 1000
  // A context that stops (a phone call) stops the clock with the sound it carries.
  return peekOutputContext()?.currentTime ?? null
}

/** The programme second now, on its own clock; null while it has none. */
function progClockSec(): number | null {
  const c = progClock
  if (!c) return null
  if (c.held) return c.sec
  if (c.base === "perf") {
    // The context has woken since (Safari, a moment after Play): on to its clock.
    const ctx = peekOutputContext()
    if (ctx && ctx.state === "running") {
      const sec = c.sec + (performance.now() / 1000 - c.at) * c.rate
      progClock = { sec, at: ctx.currentTime, rate: c.rate, base: "audio" }
      return sec
    }
  }
  const now = progClockBaseNow(c.base)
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
  const base = ctx.state === "running" ? "audio" : "perf"
  const now = base === "audio" ? ctx.currentTime : performance.now() / 1000
  const was = progClock
  progClock = { sec, at: now + aheadSec, rate: progress.rate || 1, base }
  progClockShownAtMs = -Infinity
  // AQU-2501 (review, Nov 9), finding 8: the clips handed to the mixer ahead
  // were timed on the clock as it was — a take on an added track at the start
  // of the line that now comes in early (the take before ended short) above
  // all. They go, as on any re-anchor, and are handed over again on this one.
  if (was && (was.held || was.base !== base || Math.abs(progAudioAtOn(was, sec) - (now + aheadSec)) > 0.002)) {
    for (const e of [...overlayPool]) if (e.memory?.voice.pending()) removeOverlayEntry(e)
    progRecallAhead() // AQU-2501 (review 2, Nov 9): and the players started early for it
  }
}

/** When `clock` reaches programme second `sec`, on its own base. */
function progAudioAtOn(clock: ProgClock, sec: number): number {
  return clock.at + (sec - clock.sec) / clock.rate
}

/** The clock now reads `sec`: a side it follows, or a new speed. */
function progReanchorClock(sec: number, rate = progClock?.rate ?? 1): void {
  const c = progClock
  const now = c ? progClockBaseNow(c.base) : null
  if (!c || now == null) {
    progClock = null
    return
  }
  const was = c.held ? c.sec : c.sec + (now - c.at) * c.rate
  progClock = { sec, at: now, rate, base: c.base }
  // The clips handed to the mixer ahead were timed on the clock as it was:
  // they go, and are handed over again from where it is now.
  if (Math.abs(sec - was) > 0.002 || rate !== c.rate) {
    for (const e of [...overlayPool]) if (e.memory?.voice.pending()) removeOverlayEntry(e)
    progRecallAhead() // AQU-2501 (review 2, Nov 9): and the players started early for it
  }
}

/** When on the audio context's clock the programme reaches `sec`; null when
 *  the clock is not the audio context's. */
function progAudioAt(sec: number): number | null {
  progClockSec() // a page clock moves onto a context that has woken
  const c = progClock
  if (!c || c.base !== "audio" || c.held) return null
  return c.at + (sec - c.sec) / c.rate
}

/**
 * AQU-2501 (review, Nov 9), findings 2 and 6: hold the clock at programme
 * second `sec` until `el` — told to play at clip second `clipSec`, or
 * stopped there mid-take — is moving (`then` runs then), or until
 * `progReleaseClock` is called (el null: a line change waiting for a side).
 * The clips handed to the mixer ahead on the running clock are let go.
 */
function progHoldClock(sec: number, el: HTMLAudioElement | null, then: (() => void) | null = null): void {
  const c = progClock
  if (!c) return
  const wasThen = c.held?.then ?? null
  progClock = { sec, at: c.at, rate: c.rate, base: c.base, held: { el, clipSec: el?.currentTime ?? 0, then: then ?? wasThen, sinceMs: performance.now() } }
  for (const e of [...overlayPool]) if (e.memory?.voice.pending()) removeOverlayEntry(e)
  progRecallAhead() // AQU-2501 (review 2, Nov 9): and the players started early for it
  if (el) progWatchHeld()
}

function progWatchHeld(): void {
  if (progHeldTimer != null) clearTimeout(progHeldTimer)
  progHeldTimer = setTimeout(() => {
    progHeldTimer = null
    progCheckHeld()
  }, PROG_HELD_POLL_MS)
}

/** Is the held clock's player moving yet? Then the clock runs on from it. */
function progCheckHeld(): void {
  const c = progClock
  const h = c?.held
  if (!c || !h || !h.el) return
  const el = h.el
  const gone = el.paused || el.ended || el.error != null || !el.src
  const moved = gone ? 0 : el.currentTime - h.clipSec
  if (gone || moved > 0.0005) {
    progReleaseClock(c.sec + Math.max(0, moved))
    return
  }
  const waitedMs = performance.now() - h.sinceMs
  if (waitedMs >= HOLD_PATIENCE_MS) {
    progGiveUpHeld(el)
    return
  }
  if (waitedMs >= HOLD_SAYS_LOADING_MS && state.kind === "playing") {
    h.saidLoading = true
    setState({ kind: "loading", ...progStateCell() })
  }
  progWatchHeld()
}

/** Finding 2: the player the clock was held for never moved: given up for
 *  its line (HOLD_PATIENCE_MS), as the gate strikes a side, and says so. */
function progGiveUpHeld(el: HTMLAudioElement): void {
  const slot = progCurrentSlot()
  if (state.kind === "loading" && !progGate) setState({ kind: "playing", ...progStateCell() })
  progReleaseClock()
  if (!slot || state.kind !== "playing") return
  const entry = overlayPool.find((e) => e.element === el && !e.layer)
  if (entry) {
    progSaySkipped(entry.cellId)
    removeOverlayEntry(entry)
    progOnTargetFinished(entry, "error")
    return
  }
}

/** The held clock runs again, from programme second `sec` now. */
function progReleaseClock(sec = progClock?.sec ?? 0): void {
  const c = progClock
  if (!c?.held) return
  if (progHeldTimer != null) clearTimeout(progHeldTimer)
  progHeldTimer = null
  const then = c.held.then
  // A page clock moves onto a context that has woken meanwhile.
  const ctx = peekOutputContext()
  const base = c.base === "perf" && ctx?.state === "running" ? "audio" : c.base
  const now = progClockBaseNow(base)
  if (now == null) {
    progClock = null
    return
  }
  progClock = { sec, at: now, rate: c.rate, base }
  // (Review 2, Nov 9, finding 2): it said "loading" while it waited.
  if (c.held.saidLoading && state.kind === "loading" && !progGate) setState({ kind: "playing", ...progStateCell() })
  then?.()
  // What waited for it: the layers due, and the next take handed over on it.
  if (timingMode === "audioFirst" && state.kind === "playing" && progIndex >= 0) {
    progLayersSync(progLiveSec())
    progScheduleNextTake()
  }
}

/** Anchor the clock where playback starts, unless it runs on from the line
 *  before. AQU-2501 (review 2, Nov 9): `aheadSec` from now — a player
 *  started now sounds its start delay later, and the clock starts with it. */
function progEnsureClock(sec: number, aheadSec = SCHEDULE_AHEAD_SEC): void {
  if (!progClock) progAnchorClock(sec, aheadSec)
}

// ── AQU-2501 (review 2, Nov 9): players started early, not waited for ───────
// The last round met "a take never overlaps the next" by making the clock WAIT
// for every late player: each line on a player came in its player's start
// delay after the one before (40 ms a line in Chromium, 120 ms on an iPad),
// and so did every line under an imported recording, whose take waited for
// its original — even with the original muted. Lateness added up again.
//
// The clock knows each line's moment ahead of time, and a player's start delay
// is much the same every time in one browser (./player-start-delay, measured
// as the run goes). So every player the clock will need at a known moment is
// made ready ahead and told to play that long BEFORE its moment, and sounds on
// it: the next line's own take on a player (AQU-2501, stage 1: only one memory
// cannot hold — any speed but 1×, a clip that is not one of the app's, a long
// one in a format memory cannot cut — since every other take plays from
// memory) and the original under the next line, on a second player of its own
// (`progSpare`). Nothing waits
// for them. Where one really is late beyond PROG_TOLERANCE_SEC all the same
// (a cold stream), the clock still follows it for that line, so takes never
// overlap: that is now a few ms of jitter, not the whole start delay.

/** Programme second `sec` on the clock's own base (the audio context's, or
 *  the page's while it sleeps); null while it is held or there is none. */
function progClockAt(sec: number): number | null {
  progClockSec() // a page clock moves onto a context that has woken
  const c = progClock
  if (!c || c.held) return null
  return c.at + (sec - c.sec) / c.rate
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
  return c && c.base === "audio" && !c.held && out && c.at > out.currentTime ? c.at : undefined
}

/** The clock's base now. */
function progClockNow(): number | null {
  const c = progClock
  return c ? progClockBaseNow(c.base) : null
}

/** A start being timed: told to play at `calledAt` (on `base`) from `clipSec`. */
interface ProgStartWatch {
  el: HTMLAudioElement
  kind: PlayerKind
  base: ProgClock["base"]
  calledAt: number
  clipSec: number
  rate: number
  sinceMs: number
}
const progStartWatches: ProgStartWatch[] = []
let progStartWatchTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Tell a player the programme times to play, and time how long it takes to
 * sound (`noteStartDelay`) — only one that was READY (its start is then its
 * start delay, not a load). `onRefused`: the browser would not start it.
 */
function progPlayTimed(el: HTMLAudioElement, kind: PlayerKind, onRefused?: (e: unknown) => void): void {
  if (!el.paused) return
  const ctxNow = peekOutputContext()
  const base: ProgClock["base"] = progClock?.base ?? (ctxNow?.state === "running" ? "audio" : "perf")
  const now = progClockBaseNow(base)
  if (el.readyState >= 3 && now != null) {
    progStartWatches.push({ el, kind, base, calledAt: now, clipSec: el.currentTime, rate: el.playbackRate || 1, sinceMs: performance.now() })
    progWatchStarts()
  }
  void playOwn(el).catch((e: unknown) => onRefused?.(e))
}

function progStopStartWatches(): void {
  progStartWatches.length = 0
  if (progStartWatchTimer != null) clearTimeout(progStartWatchTimer)
  progStartWatchTimer = null
}

function progWatchStarts(): void {
  if (progStartWatchTimer != null || progStartWatches.length === 0) return
  progStartWatchTimer = setTimeout(() => {
    progStartWatchTimer = null
    progCheckStarts()
  }, PROG_HELD_POLL_MS)
}

/** Has each player being timed started moving? Its start is reckoned back
 *  from where it is, so a look that comes late still measures right. */
function progCheckStarts(): void {
  for (let i = progStartWatches.length - 1; i >= 0; i--) {
    const w = progStartWatches[i]
    const el = w.el
    const gone = el.paused || el.error != null || !el.src || performance.now() - w.sinceMs > 1_000
    const moved = gone ? 0 : el.currentTime - w.clipSec
    if (!gone && moved <= 0.0005) continue
    progStartWatches.splice(i, 1)
    const now = progClockBaseNow(w.base)
    if (!gone && now != null) noteStartDelay(w.kind, now - moved / w.rate - w.calledAt)
  }
  progWatchStarts()
}

/** Aimed at the next moment a player is to be told to play early. */
let progAheadTimer: ReturnType<typeof setTimeout> | null = null

function progClearAheadTimer(): void {
  if (progAheadTimer == null) return
  clearTimeout(progAheadTimer)
  progAheadTimer = null
}

/** Come back at `at` (on the clock's base) to start what is due then. */
function progAimAhead(at: number): void {
  const now = progClockNow()
  if (now == null) return
  const ms = Math.max(0, (at - now) * 1000)
  if (progAheadTimer != null) clearTimeout(progAheadTimer)
  progAheadTimer = setTimeout(() => {
    progAheadTimer = null
    progScheduleNextTake()
  }, ms)
}

/**
 * The original's OTHER player: made ready at the start of the next line's
 * piece of the recording while this line's plays, and told to play its start
 * delay before that line's moment (`progOriginalAhead`); at the line change it
 * becomes the original's player (`progTakeSpare`), and the one before plays
 * out its own line. One player carried the original before, and at a line
 * whose piece does not follow straight on (a gap in the recording, or a take
 * longer or shorter than its piece) it had to be cued again while it was still
 * busy under the line before: its next line came in late, or the end of its
 * line was lost. Where the pieces follow straight on, one player simply runs
 * on, as before.
 */
interface ProgSpare {
  el: HTMLAudioElement
  cellId: string
  /** Its line's piece's start, on the recording's clock. */
  clipSec: number
  /** Told to play, early, for its line's moment. */
  started: boolean
}
let progSpare: ProgSpare | null = null

function progDropSpare(): void {
  const spare = progSpare
  if (!spare) return
  progSpare = null
  progLetGoSourceEl(spare.el)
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

/** Make the original's other player ready for the next line, when it needs one. */
function progPrepareSpare(): void {
  const prog = programme
  const ctx = activeContext
  const slot = progCurrentSlot()
  const j = prog ? progNextPlayable(progIndex + 1) : -1
  const next = j >= 0 ? prog!.slots[j] : null
  const cell = next ? ctx?.cells.find((c) => c.id === next.cellId) : undefined
  const url = cell ? sourceClipAudioForCell(cell)?.url ?? null : null
  const src = currentAudio?.src
  const wanted = Boolean(
    timingMode === "audioFirst" && slot && next && cell && next.sourceWindow && next.sourceLenSec > 0 &&
    src && url && url === currentAttachmentUrl && !progPiecesRunOn(slot, next),
  )
  if (!wanted) {
    progDropSpare()
    return
  }
  const clipSec = next!.sourceWindow!.start
  if (progSpare && progSpare.cellId === next!.cellId && Math.abs(progSpare.clipSec - clipSec) <= 0.001) return
  progDropSpare()
  // The same file, the same bytes: its blob, or its stream.
  const el = new Audio(src!)
  el.preload = "auto"
  el.playbackRate = progress.rate
  el.volume = progress.volume
  setPlayerMuted(el, !audibility.source)
  mixLineElement(el, cell, url)
  progSpare = { el, cellId: next!.cellId, clipSec, started: false }
  progWireSource(el, cell!, ctx!, { src: src!, objectUrl: null, streaming: false, frontier: null, swapped: false })
  if (el.readyState >= 1 && Number.isFinite(el.duration)) el.currentTime = Math.min(clipSec, el.duration)
}

/** Its line's moment is `lineAt` (on the clock's base): tell the original's
 *  other player to play now, or say when to come back. */
function progOriginalAhead(next: ProgrammeSlot, lineAt: number): number | null {
  const spare = progSpare
  if (!spare || spare.started || spare.cellId !== next.cellId || spare.el.error != null) return null
  const playAt = lineAt - startDelaySec("original")
  const now = progClockNow()
  if (now == null) return null
  if (playAt > now + 0.001) return playAt
  if (lineAt < now - PROG_TOLERANCE_SEC) return null // as for a take, above
  if (spare.el.readyState < 1) return null // not loaded yet: it starts as its line opens
  spare.started = true
  progPlayTimed(spare.el, "original")
  return null
}

/** The line change: the original's other player, ready at this line's piece
 *  (and playing, if it was started early), becomes the one playing; the one
 *  before plays out the last moment of its own line or stops. */
function progTakeSpare(slot: ProgrammeSlot): boolean {
  const spare = progSpare
  if (!spare || spare.cellId !== slot.cellId || !slot.sourceWindow || Math.abs(spare.clipSec - slot.sourceWindow.start) > 0.001) return false
  progSpare = null
  const old = currentAudio
  const left = progCurrentSlot()
  currentAudio = spare.el
  pendingStartSeconds = null
  if (old) {
    const end = left?.sourceWindow?.end
    const leftSec = end != null && !old.paused ? (end - old.currentTime) / (old.playbackRate || 1) : 0
    // A late start within the tolerance: its last moment, as a take rings out.
    if (leftSec > DUB_ENDSTOP_EPS_SEC && leftSec <= PROG_TOLERANCE_SEC) {
      old.onpause = null
      setTimeout(() => progLetGoSourceEl(old), leftSec * 1000)
    } else progLetGoSourceEl(old)
  }
  return true
}

/**
 * The next line's own take on a PLAYER: hand its made-ready player over now,
 * told to play its start delay before `dueAt` (on the clock's base), or say
 * when to come back. Only the player made ready for exactly this take.
 */
function progTakeAheadOnPlayer(next: ProgrammeSlot, take: { audioId: string; url: string }, dueSec: number, dueAt: number): number | null {
  const stash = progPrefetch
  const win = next.targetWindow
  const el = stash?.element
  if (
    !win || !stash || !el || el.error != null || el.readyState < 1 ||
    stash.cellId !== next.cellId || stash.audioId !== take.audioId || stash.url !== take.url ||
    stash.joinKey !== progJoinKey(next) || stash.quality !== getAudioQualityPref()
  ) return null
  const now = progClockNow()
  if (now == null) return null
  const playAt = dueAt - startDelaySec("take")
  if (playAt > now + 0.001) return playAt
  // Its moment already gone by (a busy page): not an early start any more —
  // its line cues it as it opens, by the rule for a late line (finding 3).
  if (dueAt < now - PROG_TOLERANCE_SEC) return null
  progPrefetch = null
  const entry: OverlayEntry = {
    cellId: next.cellId,
    slot: RECORDING_SLOT,
    audioId: take.audioId,
    element: null,
    url: null,
    stopAtClipSec: win.end,
    ahead: { dueSec, clipSec: win.start, url: take.url, joinKey: stash.joinKey, quality: stash.quality },
  }
  overlayPool.push(entry)
  wireOverlayElement(entry, { element: el, objectUrl: stash.objectUrl }, win.start, { autostart: false })
  progPlayTimed(el, "take", (e) => progTakeRefused(entry, el, e))
  return null
}

/** A take handed over ahead, before its line opens, whose moment has moved
 *  (a pause, a jump, the clock held or set again): back to being the
 *  made-ready player, at its start, for the hand-over to come again. */
function progRecallAheadTake(entry: OverlayEntry): void {
  const a = entry.ahead
  const el = entry.element
  const i = overlayPool.indexOf(entry)
  if (i >= 0) overlayPool.splice(i, 1)
  if (!a || !el) {
    removeOverlayEntry(entry)
    return
  }
  el.onended = null
  el.onerror = null
  el.ontimeupdate = null
  el.onplaying = null
  el.onloadedmetadata = null
  el.onpause = null
  el.pause()
  el.currentTime = a.clipSec
  const objectUrl = entry.url
  entry.element = null
  entry.url = null
  if (progPrefetch) disposeProgPrefetch()
  progPrefetch = { cellId: entry.cellId, audioId: entry.audioId, url: a.url, joinKey: a.joinKey, quality: a.quality, element: el, objectUrl }
  el.onerror = () => {
    if (progPrefetch?.element === el) disposeProgPrefetch()
  }
}

/** Every player started early for a moment the clock has since moved off. */
function progRecallAhead(): void {
  for (const e of [...overlayPool]) if (e.ahead) progRecallAheadTake(e)
  const spare = progSpare
  if (spare?.started) {
    spare.started = false
    spare.el.pause()
    spare.el.currentTime = spare.clipSec
  }
  progClearAheadTimer()
}

/**
 * The browser would not start a line's own take's player (no tap: Safari's
 * rule for a player started from a timer). AQU-2501 (review 2, Nov 9),
 * finding 2: the line is CROSSED IN SILENCE on the programme's clock — its
 * time passes where the timeline draws it, and the run goes on to the next
 * line, whose player gets its own try. Before AQU-2501 (2a4648358) the run
 * sat "playing" at that line for ever, and so did the last round: the old
 * outcome was itself the bug. The take is not marked missing: it is there.
 */
function progTakeRefused(entry: OverlayEntry, el: HTMLAudioElement, e: unknown): void {
  // A pause, or a new src, while it started: not a refusal.
  if (e instanceof DOMException && e.name === "AbortError") return
  if (!overlayPool.includes(entry) || entry.element !== el || el.error != null || !el.paused) return
  // Started early, before its line: its line tries it again as it opens.
  if (entry.ahead) {
    progRecallAheadTake(entry)
    return
  }
  if (timingMode !== "audioFirst" || entry.layer) return
  // With no programme clock (no Web Audio) nothing would cross it: it fails.
  if (!progClock) {
    removeOverlayEntry(entry)
    progOnTargetFinished(entry, "error")
    return
  }
  const held = progClock.held?.el === el
  removeOverlayEntry(entry)
  if (held) progReleaseClock()
}

/**
 * The line playing is over and the transport goes on to `next`. A line that
 * reached its end on the clock hands over at the very moment the clock
 * reached it — worked out on the clock, not read off a timer that woke late —
 * and where the two lines touch the clock simply runs on; across lines
 * stepped over, `next` starts at that moment. A line whose take really ended
 * short of its end (a player that failed, a recording shorter than measured)
 * ended when that was noticed: `next` starts from now, as it would from Play.
 */
function progClockHandOver(next: ProgrammeSlot): void {
  const slot = progCurrentSlot()
  const now = progClockSec()
  const c = progClock
  if (!slot || now == null || !c) return
  const endSec = slot.startSec + slot.slotLenSec
  // A clock held at the line change (a side still to come) runs again here.
  if (c.held) {
    progAnchorClock(next.startSec, SCHEDULE_AHEAD_SEC)
    return
  }
  // Ended with its line (the clock's few-ms step, a length measured to the
  // ms): exactly at its end, or each hand-over would add its rounding.
  if (now >= endSec - PROG_TOLERANCE_SEC) {
    if (Math.abs(next.startSec - endSec) < 1e-6) return
    progClock = { ...c, sec: next.startSec, at: c.at + (endSec - c.sec) / c.rate }
    return
  }
  progAnchorClock(next.startSec, SCHEDULE_AHEAD_SEC)
}

/**
 * The lines re-flowed (a trim, a drag, a take changed, a line added or gone)
 * while the clock ran, `intoSec` into the line playing. The clock reads that
 * moment of that line where the line now is — or, while its own take sounds,
 * wherever that take now is in it (it is what is heard). A take from memory
 * whose end moved is given its new end; a take handed over ahead for a later
 * line is let go and handed over again at its new moment.
 */
function progReflowClock(slot: ProgrammeSlot, intoSec: number): boolean {
  for (const e of [...overlayPool]) {
    if (!e.layer && !e.ringOut && e.memory?.when != null && e.memory.voice.pending() && e.cellId !== slot.cellId) removeOverlayEntry(e)
  }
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
    if (sound && atClip < win.end - DUB_ENDSTOP_EPS_SEC) progOwnMemoryVoice(entry, plan, sound, atClip, when, slot.startSec + (slot.targetLeadSec ?? 0))
  }
  // AQU-2501 (review, Nov 9), finding 4: the clock KEEPS its place in its
  // line across a re-flow — a text edit, a trim on another line, a
  // collaborator's change, the playback bar sending the lines again. It goes
  // to the line's own take only where the line moved under the take (its
  // start, its pause or its take's head changed): following a late player's
  // reading at every re-flow put that player's lateness back into every line
  // after it, and one told to play a moment ago gave the clock back its start.
  const kept = slot.startSec + intoSec
  const take = entry ? progEntryLineSec(slot, entry) : null
  const held = progClock?.held
  const heldTake = held?.el && entry?.element === held.el && win
    ? slot.startSec + (slot.targetLeadSec ?? 0) + (held.clipSec - win.start)
    : null
  let sec = heldTake ?? (take != null && Math.abs(take - kept) > PROG_TOLERANCE_SEC ? take : kept)
  // AQU-2501 (review, Nov 9), finding 1: never past the line's new end — a
  // trim that ends the take before the playhead, or a shorter take picked,
  // ends the line NOW. The clock is put just short of that end, so the next
  // line's take is handed to the mixer for its very first sample and plays
  // from its own start; read off the take, the clock went past the end and
  // the next take was joined that far in, its first words never heard.
  const lastSec = slot.startSec + slot.slotLenSec - 2 * SCHEDULE_AHEAD_SEC * (progClock?.rate ?? 1)
  const endsNow = sec > lastSec
  if (endsNow) sec = Math.max(slot.startSec, lastSec)
  // Held for a player still to sound: held still, at its place in the line.
  if (held && progClock && !endsNow) progClock = { ...progClock, sec }
  else progReanchorClock(sec)
  return endsNow
}

/** Where on the programme a line's own take is while it SOUNDS; null while it
 *  is paused, still to start, or has no window. */
function progEntryLineSec(slot: ProgrammeSlot, entry: OverlayEntry): number | null {
  const win = slot.targetWindow
  const clip = progSoundingClipSec(entry)
  if (!win || clip == null) return null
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
 * (`progLiveSec` and `progClockRead`, `progCheckBoundary`'s line end and
 * playhead, `progScheduleNextTake`):
 *
 *   "film"     a line only a linked film plays, or the film's stretch after
 *              the last line: the FILM's second is the clock, and the audio
 *              clock is not run (the film bundle, AQU-2253, answers this in
 *              `progFilmKeepsTime`; never on this branch alone)
 *   "hold"     a pause left before a take, a line played through in silence,
 *              a line held under a take on another track, the stretch after
 *              the last line: the audio clock, and the hold's own end
 *   "take"     the line's own take sounds: from memory it IS on the clock; on
 *              a player the clock follows the player (finding 2)
 *   "clock"    nothing of the line's own sounds yet (a gate's wait, a clock
 *              held for a side): the clock alone
 *   "none"     no programme clock (no Web Audio): the sides clock their
 *              lines, as before AQU-2501
 *
 * Lines with a take or an original have the audio clock, with a film
 * following the playhead.
 */
type ProgKeeper = "film" | "hold" | "take" | "clock" | "none"

function progKeeper(slot: ProgrammeSlot | null): ProgKeeper {
  if (progFilmKeepsTime()) return "film"
  if (!progClock) return "none"
  if (!slot || progClock.held || progGate) return "clock"
  if (progLead && progLead.cellId === slot.cellId) return "hold"
  const entry = progMainEntry(slot.cellId)
  // (Review 2, Nov 9): from memory, once it is put on the clock (even before
  // its first sample) the take IS the clock's: nothing else is followed.
  const onClock = entry?.memory ? !entry.memory.voice.paused : entry ? progSoundingClipSec(entry) != null : false
  if (entry && !entry.ahead && onClock) return "take"
  // AQU-2501 (stage 2): the original never keeps time — the clock ends the
  // line, and the original (on a player, up to a tenth of a second after its
  // take where it has to jump) is never followed or waited for mid-line; a
  // stall that stops it holds everything, as any "not ready" does.
  return "clock"
}

/** Finding 5: the film bundle (AQU-2253) answers `progLead?.film != null`
 *  here — a hold whose clock is the film's. This branch has no film lead. */
function progFilmKeepsTime(): boolean {
  return false
}

/** The clock's reading for this line, set right by the side that keeps time
 *  on it (`progKeeper`). */
function progClockRead(slot: ProgrammeSlot, clock: number): number {
  const keeper = progKeeper(slot)
  if (keeper === "take") {
    const entry = progMainEntry(slot.cellId)!
    const el = entry.element
    // From memory the take is on the clock itself.
    if (!el) return clock
    const read = progEntryLineSec(slot, entry)
    // (Review, Nov 9, finding 1): a take past its own trim end has nothing more
    // to say (a trim has just ended it, and it is stopped at once), and one
    // ringing on past its LINE's end takes the clock no further than that end.
    if (read == null || (slot.targetWindow && el.currentTime >= slot.targetWindow.end)) return clock
    const take = Math.min(read, slot.startSec + slot.slotLenSec)
    // Finding 2: behind — it started late, or it stutters — the clock waits
    // for it; ahead (the clock stood still, or a re-flow moved the take), the
    // clock goes to it.
    if (take < clock - PROG_TOLERANCE_SEC) {
      progHoldClock(take, el)
      return take
    }
    if (take > clock + PROG_TOLERANCE_SEC) {
      progReanchorClock(take)
      return take
    }
    return clock
  }
  return clock
}

/** Where the SOUND of the line is: its own take's player while one plays (a
 *  pause holds the place the person heard), else the clock. */
function progHeardSec(): number {
  const slot = progCurrentSlot()
  const entry = slot ? progMainEntry(slot.cellId) : null
  const heard = slot && entry?.element ? progEntryLineSec(slot, entry) : null
  return heard ?? progLiveSec()
}

/** The programme second NOW, read off whatever is clocking the line. */
function progLiveSec(): number {
  const slot = progCurrentSlot()
  if (!slot) return progress.currentTime
  // AQU-2501: the programme's own clock, while it has one — (finding 5) or
  // the film's, where only the film plays.
  if (progKeeper(slot) === "film" && progLead) return progLeadNowSec(progLead)
  const clock = progClockSec()
  if (clock != null) return progClockRead(slot, clock)
  const dub = progMainEntry(slot.cellId)?.element
  if (dub && !dub.paused && slot.targetWindow) {
    return slot.startSec + (slot.targetLeadSec ?? 0) + (dub.currentTime - slot.targetWindow.start)
  }
  const src = currentAudio
  if (src && !src.paused && slot.sourceWindow && src.currentTime < slot.sourceWindow.end) {
    return slot.startSec + (src.currentTime - slot.sourceWindow.start)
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
  abortFetches() // AQU-2501 (stage 1 review, finding 8): a jump
  progSaidSkipped.clear()
  progClearLayerTimer()
  progLeftOut.clear()
  progLayersHeardOut.clear()
  for (const e of [...overlayPool]) if (e.layer) removeOverlayEntry(e)
  // AQU-2501: …and so do a take ringing out and one handed over ahead; the
  // programme's clock is anchored again where the transport lands.
  progDropAhead()
  progDropSpare() // (review 2, Nov 9): the original's other player was for the line after
  progClock = null
}

/** AQU-2501: let go of every line's own take handed to the mixer ahead of its
 *  line, and every one ringing out (a jump, a pause, a re-flow). */
function progDropAhead(): void {
  const playing = progCurrentSlot()?.cellId
  for (const e of [...overlayPool]) {
    if (e.layer || e.ahead) continue
    const ahead = e.memory?.when != null && (e.memory.voice.pending() || e.cellId !== playing)
    if (e.ringOut || ahead) removeOverlayEntry(e)
  }
  // AQU-2501 (review 2, Nov 9): the players started early go back to waiting.
  progRecallAhead()
}

/**
 * Make the pool's layers what the programme says at `atSec`: stop the ones
 * that are over (or were moved), keep the ones sounding, start the ones that
 * are due — only while playing; otherwise they hold where they are.
 */
function progLayersSync(atSec: number): void {
  if (timingMode !== "audioFirst" || !programme || !activeContext || !Number.isFinite(atSec)) return
  const playing = progLayersMayPlay()
  const due = new Map<string, ProgLayerRef>()
  for (const l of layersDueAt(progLayers, atSec, LAYER_EARLY_SEC)) due.set(layerKey(l), l)
  // (Review, Nov 9): one pushed out while heard and since over, or moved, is forgotten.
  for (const key of [...progLayersHeardOut]) if (!due.has(key)) progLayersHeardOut.delete(key)
  for (const entry of [...overlayPool]) {
    if (!entry.layer) continue
    const key = layerKey(entry)
    const l = due.get(key)
    // AQU-2471: a layer from memory handed to the mixer just ahead of its start
    // is not due yet — it stays while its place in the programme does.
    // (review, Nov 9): …and so does one that has since STARTED, on the audio
    // clock, while the line's clock still reads a little short of its start
    // (a player's clock trails, and stands still while a line hands over):
    // stopping it here, to start it again a beat later, was heard as a stutter.
    if (!l && entry.memory && progLayerAt(key, entry.layer.startSec)) {
      const shortSec = entry.layer.startSec - atSec
      const startedAhead = entry.memory.dueSec != null && shortSec > 0 && shortSec <= MEMORY_LEAD_SEC + MEMORY_STARTED_SLACK_SEC
      if (entry.memory.voice.pending() || startedAhead) {
        if (!playing) entryPause(entry)
        continue
      }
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
    if (clipSec != null && clipSec >= l.window.end - DUB_ENDSTOP_EPS_SEC) {
      removeOverlayEntry(entry)
      continue
    }
    if (!entrySounds(entry)) continue
    // (Stage 2): one held with everything carries on with the clock — not
    // while it is held for a player still to sound (a take at another speed).
    if (playing && !progClock?.held && entryPaused(entry)) entryPlay(entry, progClockStartsAt())
    else if (!playing && !entryPaused(entry)) entryPause(entry)
  }
  if (playing && progLayersMayStart()) {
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
    // AQU-2471 (browser pass, Nov 9): …except the one made ready for the next
    // LINE's own take, which keeps its seat so that take comes in on time. It
    // is only ever made while a player is free (progPrefetchNext), so it can
    // no longer be what takes each seat as it comes free: a waiting layer gets
    // the first free player, the one that has waited longest first (`due` is
    // soonest first), joined where the line is by then.
    // (Review, Nov 9): …and never into the seat kept for the next line's own
    // take (seatKeptForNextTake), which is not theirs to take.
    let room = playerCeiling() - (playerCount() - dubStash.size) - seatKeptForNextTake()
    // (Review, Nov 9): a layer pushed out while it was being heard goes first
    // (progLayersHeardOut); the rest keep their order, soonest due first.
    const waiting = [...due.values()].sort((a, b) => Number(progLayersHeardOut.has(layerKey(b))) - Number(progLayersHeardOut.has(layerKey(a))))
    for (const l of waiting) {
      if (progLeftOut.has(layerKey(l))) continue
      // AQU-2432: a line's own take is never fired as its own tail while it
      // is still its line's — it rings on from its line's end (`progRingOn`).
      if (l.tail && progMainEntry(l.cellId)) continue
      // (Stage 3): joined wherever the run is, its tail too — a position is
      // exact, so the last fraction of a second after a jump is no echo.
      const plan = layerFire(l, Math.max(0, atSec - l.startSec))
      if (!memorySoundFor(plan, l.cell)) {
        // AQU-2501 (stage 2): one memory can hold, not there by its moment, is
        // a hold — everything waits for it — never a cold player.
        if (memoryHolds(plan, l.cell)) {
          // (The muted rule): one on a muted track holds nothing, and gets no
          // player: it joins from memory, where the run is, once it lands.
          if (!slotAudible(audibility, l.slot)) {
            decodeAhead(plan, l.cell, activeContext, l.startSec)
            continue
          }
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
    // AQU-2471 (browser pass, Nov 9): the next line's take was not made ready
    // because every player was in use. One is free now and no due layer wanted
    // it (they were served just above): make it ready after all.
    // (Review, Nov 9: the layers above never take that seat, so it is there.)
    if (progPrefetchOwed && playerCount() < playerCeiling()) progPrefetchNext()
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
  if (stop == null || el.currentTime >= stop - DUB_ENDSTOP_EPS_SEC || stop - el.currentTime > PROG_STALL_SEC) return false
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
  if (progClock?.base !== "audio" || progClock.held) return false
  const next = progNextPlayable(progIndex + 1)
  const nextSlot = next >= 0 ? programme?.slots[next] : null
  if (!nextSlot || Math.abs(nextSlot.startSec - endSec) >= 0.001 || l.startSec >= nextSlot.startSec + nextSlot.slotLenSec - 0.001) return false
  // (Review, Nov 9, findings 2, 6 and 9): …only where that line itself starts
  // on the clock. A player of its own that is only started at the line change
  // sounds a moment late, and the clock waits for it; so does a take on
  // another track due with it.
  return progLineStartsOnTheClock(slot, nextSlot)
}

/** Does `next`, opening as `from` ends, start on the programme's clock?
 *  (Review 2, Nov 9): yes when every player of its own is started early for
 *  its moment — its original's other player made ready (or the one playing
 *  runs straight on), its take in memory or on a player made ready — and
 *  always for a muted original, which nothing waits for. */
function progLineStartsOnTheClock(from: ProgrammeSlot, next: ProgrammeSlot): boolean {
  const spareReady = progSpare?.cellId === next.cellId && progSpare.el.readyState >= 1
  if (next.sourceWindow && next.sourceLenSec > 0 && audibility.source && !progPiecesRunOn(from, next) && !spareReady) return false
  if (!next.targetWindow || progTakeAfterLine(next) || (next.targetLeadSec ?? 0) > 0) return true
  const cell = activeContext?.cells.find((c) => c.id === next.cellId)
  const take = cell ? progTargetFor(cell) : null
  if (!cell || !take) return true
  if (memorySoundFor(progOwnPlan(next, take, next.targetWindow.start), cell) != null) return true
  // On a player: made ready for it, or already started early.
  const ahead = overlayPool.some((e) => e.ahead && e.cellId === next.cellId)
  return ahead || (progPrefetch?.cellId === next.cellId && progPrefetch.audioId === take.audioId && (progPrefetch.element?.readyState ?? 0) >= 1)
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

/** The next layers to start, made and loaded ahead of their turn (the same
 *  stash dubbing keeps a line's next takes in); every other let go.
 *  AQU-2471: every short one starting in the next few seconds is decoded into
 *  memory instead, and needs no player made ready once it is there. */
function progStockLayers(atSec: number): void {
  const ctx = activeContext
  if (!ctx) return
  // AQU-2501: and the lines' own takes, so each plays from memory on its sample.
  progDecodeOwnTakesAhead(atSec)
  progFetchAhead(atSec, ctx) // AQU-2501 (stage 2): and further on, downloaded
  const wanted = new Set<string>()
  const { layers } = progLayers
  const from = layerIndexAfter(progLayers, atSec + LAYER_EARLY_SEC)
  for (let i = from; i < layers.length && layers[i].startSec <= atSec + DECODE_AHEAD_SEC; i++) {
    // AQU-2432 + AQU-2471 (review, Nov 9): never a take's tail — it is its
    // line's own take, already sounding on its player when it is due, so its
    // recording in memory would only cost memory (and be heard twice).
    if (layers[i].tail) continue
    if (!progLeftOut.has(layerKey(layers[i]))) decodeAhead(layerFire(layers[i], 0), layers[i].cell, ctx, layers[i].startSec)
  }
  for (let i = from, n = 0; i < layers.length && n < STOCK_AHEAD; i++) {
    const l = layers[i]
    // AQU-2432: a take's tail is its line's own take ringing on — already
    // playing when it is due, unless a jump lands in it.
    if (progLeftOut.has(layerKey(l)) || l.tail) continue
    n++
    if (memorySoundFor(layerFire(l, 0), l.cell)) continue
    wanted.add(stashKey(l.cellId, l.slot, l.audioId))
    stockDub({
      cellId: l.cellId, slot: l.slot, audioId: l.audioId, url: l.url,
      startAtClipSec: l.window.start, stopAtClipSec: l.window.end, dueSec: l.startSec, layer: true,
    }, l.cell, ctx)
  }
  for (const key of [...dubStash.keys()]) if (!wanted.has(key)) disposeStashed(key)
}

/** Aim a timer at the next layer's start, so it sounds then and not on the
 *  boundary check after it. Re-aimed from the live clock at every sync.
 *  AQU-2471: a layer in memory is woken MEMORY_LEAD_SEC before its start
 *  instead, and handed to the mixer timed on the context clock. */
function progAimLayerTimer(atSec: number): void {
  progClearLayerTimer()
  if (!progLayersMayStart()) return
  const { layers } = progLayers
  let next: ProgLayerRef | undefined
  for (let i = layerIndexAfter(progLayers, atSec + LAYER_EARLY_SEC); i < layers.length && !next; i++) {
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
    if (!progLayersMayStart()) return
    // Trust the timer over a clock that has only just ticked; one far behind
    // (a stall) re-aims instead.
    const live = progLiveSec()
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
  const until = liveSec + MEMORY_LEAD_SEC + LAYER_EARLY_SEC
  for (let i = layerIndexAfter(progLayers, liveSec + LAYER_EARLY_SEC); i < layers.length && layers[i].startSec <= until; i++) {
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
  }, 100)
  hold.timer = setTimeout(() => {
    if (progLead !== hold) return
    progClearLead()
    onEnd()
  }, Math.max(0, ((endSec - progHeldFromSec(atSec)) / rate) * 1000))
  progLead = hold
}

/** AQU-2501: where a hold armed at `atSec` really starts — the programme's
 *  clock, when it has run on a little past it (the line opened a moment late). */
function progHeldFromSec(atSec: number): number {
  return Math.max(atSec, progClockSec() ?? atSec)
}

/** A rest this short is a clock's rounding, not a stretch worth holding. */
const HOLD_MIN_SEC = 0.02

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
 */
function progEnterTail(atSec: number, autoplay: boolean, explicit: boolean): boolean {
  const prog = programme
  const lastIndex = (prog?.slots.length ?? 0) - 1
  const last = prog?.slots[lastIndex]
  if (!prog || !last) return false
  const at = Math.max(atSec, last.startSec + last.slotLenSec)
  if (prog.totalSec - at <= HOLD_MIN_SEC || !layersSoundIn(progLayers, at + HOLD_MIN_SEC, Infinity)) return false
  progIndex = lastIndex
  progStartEndStop()
  progClearGate()
  progClearLead()
  // AQU-2501: a last take ringing out plays out its last moment.
  for (const e of [...overlayPool]) if (!e.layer && !e.ringOut) removeOverlayEntry(e)
  progQuiet(currentAudio)
  setProgress({ currentTime: at, duration: prog.totalSec })
  if (!autoplay) {
    progClock = null // AQU-2501: cued, not running
    progCuedExplicit = explicit
    setState({ kind: "paused", ...progStateCell() })
    progLayersSync(at)
    return true
  }
  progEnsureClock(at) // AQU-2501
  setState({ kind: "playing", ...progStateCell() })
  progArmHold(last, at, explicit, prog.totalSec, () => {
    const ctx = activeContext
    progFinish()
    notifyRanOut(ctx)
  })
  progLayersSync(at)
  return true
}

/** AQU-2252: is the transport in the stretch after the last line? */
function progInTail(): boolean {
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
// one. Prefetch + the warmed byte-cache make the cold case rare.
//
// Pre-merge round (Matthew's review): during CONTINUOUS playback the engine
// never seeks — pause/unpause only. An automatic advance whose source element
// already sits at the next verse's window start (contiguous windows into the
// one imported file) leaves a playing element completely alone and bare-
// play()s a parked one (planFreeSourceAdvance); the warm no-dub/prefetched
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
  /** (The muted rule): its own take is on a muted track and was not in
   *  memory, so it is not waited for: the line keeps its time without it. */
  mutedTake?: true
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
}
let progLead: ProgLead | null = null

function progClearLead(): void {
  if (progLead?.timer != null) clearTimeout(progLead.timer)
  if (progLead?.ticker != null) clearInterval(progLead.ticker)
  progLead = null
}

/** The held clock's position right now. */
function progLeadNowSec(lead: ProgLead): number {
  // AQU-2501: on the programme's clock, when it has one (and it has run on
  // past where the hold began).
  const held = lead.atSec + ((performance.now() - lead.startedAt) / 1000) * lead.rate
  return Math.min(Math.max(held, progClockSec() ?? held), lead.endSec)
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
  lead.timer = setTimeout(() => progLeadEnd(lead), Math.max(0, ((endSec - progHeldFromSec(atSec)) / rate) * 1000))
  progLead = lead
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
  if (gate.wantPlay && (side === "target" || audibility.source)) progSaySkipped(gate.cellId)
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
function progGateWaits(gate: ProgGate): void {
  if (progGate !== gate) return
  if (gate.timer == null) {
    gate.since = performance.now()
    gate.timer = setTimeout(() => progGateTimeout(gate), HOLD_PATIENCE_MS)
  }
  if (gate.loadingTimer != null) clearTimeout(gate.loadingTimer)
  setState({ kind: "playing", ...progStateCell() })
  gate.loadingTimer = setTimeout(() => {
    gate.loadingTimer = null
    if (progGate === gate && gate.wantPlay) setState({ kind: "loading", ...progStateCell() })
  }, HOLD_SAYS_LOADING_MS)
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
  for (const l of layersDueAt(progLayers, atSec, LAYER_EARLY_SEC)) {
    // (The muted rule): a take on a muted track holds nothing.
    if (l.tail || progLeftOut.has(layerKey(l)) || !slotAudible(audibility, l.slot)) continue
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
 * can't be probed and are never "missing".
 */
function classifyTargetFailure(
  cellId: string,
  cause: unknown | undefined,
): "missing" | "other" | Promise<"missing" | "other"> {
  if (cause !== undefined) return isMissingAudioError(cause) ? "missing" : "other"
  const ctx = activeContext
  const cell = ctx?.cells.find((c) => c.id === cellId)
  const target = cell ? resolveTargetAudio(cell) : null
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
    (presence) => (presence === "missing" ? "missing" : "other"),
    () => "other",
  )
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
      progAdvance()
      return
    }
    progIndex = idx
    slot = prog.slots[idx]
  }
  const into = Math.min(gate.into, Math.max(0, slot.slotLenSec - 0.001))
  setProgress({ currentTime: slot.startSec + into, duration: prog.totalSec })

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
  // (Stage 2 fix review, finding 5; the owner's open call, built to the
  // recommended answer): once the line's own take is LEFT OUT, only what the
  // person can hear keeps the line's time — a muted original carries it no
  // more than a muted track's take does.
  const cellNow = activeContext?.cells.find((c) => c.id === gate.cellId)
  const ownTake = cellNow ? progTargetFor(cellNow) : null
  const ownLeftOut = ownTake != null && progLeftOut.has(progOwnTakeKey(gate.cellId, ownTake))
  const srcCarries = srcEl != null && (audibility.source || !ownLeftOut)

  if (!gate.wantPlay) {
    progClock = null // AQU-2501: cued, not running
    setState({ kind: "paused", ...progStateCell() })
    progLayersSync(slot.startSec + into)
    return
  }
  // AQU-2501 (review 2, Nov 9): a player only being started now sounds a
  // moment after it is told to (40-120 ms); one started early for this
  // moment, or running on from the line before, is already on it.
  const startingDub = Boolean(dubEl?.paused)
  const startingSrc = Boolean(srcEl?.paused)
  const hearOriginalStart = startingSrc && audibility.source
  // AQU-2501: playback starting here anchors the programme's clock here; a
  // line that came in on time carries on the clock of the line before.
  // (Review 2, Nov 9, finding 1): an original started here with a take from
  // memory over it: the clock starts the original's start delay from now, and
  // the take on it, so the two start together — the take no longer waits for
  // its original to be seen moving (which, at every line, put the original's
  // start delay into the clock).
  if (dubEl || dubMem || srcEl) {
    progEnsureClock(slot.startSec + into, hearOriginalStart && dubMem && !dubEl ? Math.max(SCHEDULE_AHEAD_SEC, startDelaySec("original")) : SCHEDULE_AHEAD_SEC)
  }
  // (Review, Nov 9, finding 7): a take from memory whose whole line has gone
  // by on the clock is not played at all.
  if (dubMem?.memory?.voice.paused && progOwnMemoryStart(dubMem, slot) === "over") {
    removeOverlayEntry(dubMem)
    dubMem = null
  }
  if (!dubEl && !dubMem && !srcCarries) {
    // (Stage 2 review, findings 5 and 13): MOVING ON. What did not come is
    // left out, and everything else keeps its place: a take on another track
    // that sounds in the rest of this line (the music under it) carries the
    // line on the clock, in step, without the missing take — as a line with
    // nothing of its own under a layer is held. Only when nothing else at all
    // would sound here does Play go straight to the next line. (It used to
    // jump always, and the music, held there, came back a line late for the
    // rest of the run.) After a take was left out, a muted track's take is
    // not "something sounds" (above); a line whose own take is muted, and so
    // was not waited for, keeps its time as if it played.
    const at = slot.startSec + into
    const endSec = slot.startSec + slot.slotLenSec
    const notHeard = (l: ProgLayerRef) => progLeftOut.has(layerKey(l)) || (ownLeftOut && !slotAudible(audibility, l.slot))
    if (endSec - at > HOLD_MIN_SEC && (gate.mutedTake || layersSoundIn(progLayers, at, endSec, notHeard))) {
      progEnsureClock(at)
      setState({ kind: "playing", ...progStateCell() })
      progArmHold(slot, at, gate.explicit)
      progLayersSync(at)
      progPrefetchNext()
      progScheduleNextTake()
      return
    }
    progAdvance()
    return
  }
  // (Review 2, Nov 9): a take started early for this line is its line's now.
  if (dubEntry?.ahead) dubEntry.ahead = undefined
  // The take first: the original's `play` event starts the line's players
  // (a system's play), and one started there would not be timed.
  if (dubEl && dubEntry && startingDub) progPlayTimed(dubEl, "take", (e) => progTakeRefused(dubEntry, dubEl, e))
  if (srcEl && startingSrc) progPlayTimed(srcEl, "original")
  setState({ kind: "playing", ...progStateCell() })
  if (dubEl && dubEntry && startingDub) {
    // Finding 2: the line's own take on a player started only now (Play, a
    // seek, a line whose made-ready player was not ready) — the clock waits
    // for it to sound and runs from where it is, so the line ends with its
    // take and the next take comes in as it ends, never over it.
    progHoldClock(progEntryLineSec(slot, dubEntry) ?? slot.startSec + into, dubEl)
  } else if (dubMem) {
    // From memory, on the clock: never held for its original (finding 1).
    progReleaseClock()
    progStartOwnFromMemory(dubMem, slot)
  }
  // AQU-2204: the pause left before the take is waited out from here.
  if (gate.lead) progArmLead(slot, slot.startSec + into, gate.explicit)
  // AQU-2252: the layers sounding here start (or carry on) with the line.
  progLayersSync(slot.startSec + into)
  // This verse is rolling — stock the NEXT one so its boundary is warm.
  progPrefetchNext()
  progPrepareSpare() // AQU-2501 (review 2, Nov 9): and the original's, at its piece
  progScheduleNextTake() // AQU-2501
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
  // away) is a moment not ready: everything holds there until it runs.
  const out = peekOutputContext()
  if (progClock?.base === "audio" && out && out.state !== "running") {
    progHoldMidLine(progClockSec() ?? progress.currentTime)
    return
  }
  // AQU-2501 (review, Nov 9): a clock held for a player that has started
  // moving runs again first (its own watch may not have come round yet).
  progCheckHeld()
  const slot = progCurrentSlot()
  if (!slot) return
  // AQU-2252: the layers first — fired, stopped or resumed against the live
  // clock — then this line's own boundaries.
  const live = progLiveSec()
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
  // AQU-2501: the programme's clock ends a line its own take clocks, so the
  // next line's take comes in at its moment; a player that started a little
  // late plays its last moment out under it (`progRingOut`).
  if (progClock && progClockEndsLine(slot)) {
    const endSec = slot.startSec + slot.slotLenSec
    const leftSec = (endSec - live) / (progress.rate || 1)
    if (leftSec <= PROG_END_EPS_SEC) {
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
  progScheduleNextTake()
  // The source's window end (live).
  const el = currentAudio
  if (el && slot.sourceWindow && !el.paused && el.currentTime >= slot.sourceWindow.end) {
    if (progEffectiveClock(slot) === "source") progLineEnded(slot.startSec + slot.sourceLenSec)
    else {
      setProgress({ currentTime: slot.startSec + slot.sourceLenSec })
      progQuiet(el)
    }
  }
}

function progStartEndStop(): void {
  if (progEndStopTimer != null) return
  progEndStopTimer = setInterval(progCheckBoundary, PROG_ENDSTOP_MS)
}

function progStopEndStop(): void {
  progClearRingOnTimer()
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
  if (leftSec > LAYER_EARLY_SEC) {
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
  // (Review, Nov 9, findings 2, 3 and 5): a line its own take keeps time on
  // (the clock follows a player, and from memory the take is on it), and one
  // only the original plays: the clock, not the original's late player, ends it.
  const keeper = progKeeper(slot)
  if (keeper === "film" || keeper === "hold" || keeper === "none") return false
  // (Review 2, Nov 9, findings 1 and 2): …and one with nothing of its own
  // sounding once nothing holds or gates it — its take refused, or given up
  // after the patience limit, its original muted — on the last line too.
  // Ended only by its sound, such a line left the run "playing" for ever.
  if (keeper === "clock") return !progClock?.held && !progGate
  return progNextPlayable(progIndex + 1) >= 0
}

/** A line's own take whose line is over by the clock: it plays out its last
 *  moment (a player's late start) to its trim end, then goes. */
function progRingOut(entry: OverlayEntry): void {
  entry.ringOut = true
  const el = entry.element
  const stop = entry.stopAtClipSec
  // From memory it stops on its own trim-end sample; a player with no trim at its end.
  if (!el || stop == null) return
  const leftSec = (stop - el.currentTime) / (el.playbackRate || 1)
  if (leftSec <= DUB_ENDSTOP_EPS_SEC) {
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
  const att = activeContext?.cells.find((c) => c.id === entry.cellId)?.attachments?.[entry.audioId]
  const win = programme?.byCellId.get(entry.cellId)?.targetWindow
  const voice = createMemoryVoice({
    sound,
    trackKey: entry.slot,
    // The take's volume and fades, as its player would have them (mixLineElement).
    level: clipLevelOf(att),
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
 * already a few ms gone, the line having opened just after it — joined where
 * the programme is, so the lines after it inherit nothing. "over": its whole
 * window has gone by on the clock (the page was frozen meanwhile); null: no
 * clock or context to time it on (it is started as it is).
 */
function progOwnMemoryStart(
  entry: OverlayEntry,
  slot: ProgrammeSlot,
): { clipSec: number; when: number; sound: MemorySound; follow: boolean } | "over" | null {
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
  let follow = false
  if (when < soonest) {
    const lateSec = soonest - when
    // (Review, Nov 9, findings 1 and 2): later than the tolerance — it was not
    // handed over in time — it starts where its line starts it, its first
    // words heard, and the clock follows it, as it does a late player. A page
    // that was frozen far longer (finding 7; review 2, finding 3: past
    // PROG_FROZEN_SEC) joins it where the clock is.
    if (lateSec > PROG_TOLERANCE_SEC && lateSec <= PROG_FROZEN_SEC) follow = true
    else clipSec += lateSec * (progress.rate || 1)
    when = soonest
  }
  if (clipSec >= win.end - DUB_ENDSTOP_EPS_SEC) return "over"
  return { clipSec, when, sound, follow }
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
  // The clock follows a take that starts late (anchored first: anchoring lets
  // go of what was handed to the mixer on the clock as it was).
  if (start?.follow && slot.targetWindow) progAnchorClock(leadSec + (start.clipSec - slot.targetWindow.start), SCHEDULE_AHEAD_SEC)
  if (!start || !progOwnMemoryVoice(entry, memory.plan, start.sound, start.clipSec, start.when, leadSec)) memory.voice.play()
  return true
}

/** Is `e` this line's own take, handed to the mixer ahead for exactly the
 *  moment the programme's clock now gives it? Then it is adopted as it is. */
function progAheadFits(e: OverlayEntry, slot: ProgrammeSlot, take: { audioId: string }): boolean {
  const m = e.memory
  const win = slot.targetWindow
  // AQU-2501 (review 2, Nov 9): or its player, started early for this line's moment.
  if (e.ahead && e.element && win) {
    return e.audioId === take.audioId &&
      Math.abs(e.ahead.dueSec - (slot.startSec + (slot.targetLeadSec ?? 0))) < 0.001 &&
      Math.abs(e.ahead.clipSec - win.start) < 0.001 &&
      Math.abs((e.stopAtClipSec ?? Infinity) - win.end) < 0.001
  }
  if (!m || m.when == null || !win || e.audioId !== take.audioId) return false
  if (Math.abs(m.plan.startAtClipSec - win.start) > 0.001 || Math.abs((m.plan.stopAtClipSec ?? Infinity) - win.end) > 0.001) return false
  const at = progAudioAt(slot.startSec + (slot.targetLeadSec ?? 0))
  return at != null && Math.abs(at - m.when) < 0.002
}

/**
 * Hand the next own take due — this line's, after the pause left before it,
 * or the next line's — to the mixer now, from memory, timed on the programme's
 * clock to start on its own sample. It is done as soon as the take is in
 * memory and the line before it plays, up to a whole line ahead, so neither a
 * late timer nor a busy page nor a tab in the background (whose timers slow
 * down while its audio clock does not) can make it late. Asked at every line's
 * start, every beat and whenever a clip lands in memory; cheap when it is
 * already handed over. A pause, a jump, a change of speed or a re-flow lets it
 * go, and it is handed over again from the new place. A take that is not in
 * memory is cued at its line's moment on a player, as before.
 */
function progScheduleNextTake(): void {
  progClearAheadTimer()
  if (timingMode !== "audioFirst" || state.kind !== "playing" || progGate || !progClock || progClock.held) return
  // (Review, Nov 9, finding 5): nothing is timed on the audio clock while the
  // film keeps time (it waits when the film buffers); the next take is cued
  // when its line opens.
  if (progKeeper(progCurrentSlot()) === "film") return
  const ctx = activeContext
  const prog = programme
  const slot = progCurrentSlot()
  if (!ctx || !prog || !slot) return
  let next: ProgrammeSlot
  /** When (on the clock's base) the next line opens, and its take is due. */
  let lineAt: number | null
  let sameLine = false
  if (progLead?.then === "take" && progLead.cellId === slot.cellId && !progMainEntry(slot.cellId)) {
    // This line's take, at the end of the pause before it.
    next = slot
    sameLine = true
    lineAt = progClockAt(slot.startSec)
  } else {
    const j = progNextPlayable(progIndex + 1)
    if (j < 0) return
    next = prog.slots[j]
    // From where this line ends, on the clock — across any lines stepped over.
    lineAt = progClockAt(slot.startSec + slot.slotLenSec)
  }
  if (lineAt == null) return
  const dueSec = next.startSec + (next.targetLeadSec ?? 0)
  const dueAt = sameLine ? progClockAt(dueSec) : lineAt + (next.targetLeadSec ?? 0) / progClock.rate
  // AQU-2501 (review 2, Nov 9): the take and the original each on its own
  // moment — the take never waits for its original (finding 1), so neither
  // drifts, and a muted original costs nothing.
  const comeBack: number[] = []
  const takeBack = dueAt == null ? null : progTakeAhead(next, dueSec, dueAt)
  if (takeBack != null) comeBack.push(takeBack)
  if (!sameLine && next.sourceWindow && next.sourceLenSec > 0) {
    progPrepareSpare()
    const back = progOriginalAhead(next, lineAt)
    if (back != null) comeBack.push(back)
  }
  if (comeBack.length > 0) progAimAhead(Math.min(...comeBack))
}

/**
 * Hand the next own take due over ahead: from memory to the mixer, on its own
 * sample (at 1× only), or its made-ready player told to play early
 * (`progTakeAheadOnPlayer`). Null when done or nothing to do; else the moment
 * (on the clock's base) to come back.
 */
function progTakeAhead(next: ProgrammeSlot, dueSec: number, dueAt: number): number | null {
  const ctx = activeContext
  const win = next.targetWindow
  if (!ctx || !win || progTakeAfterLine(next)) return null
  const cell = ctx.cells.find((c) => c.id === next.cellId)
  const take = cell ? progTargetFor(cell) : null
  if (!cell || !take || progLeftOut.has(progOwnTakeKey(next.cellId, take))) return null
  const had = overlayPool.find((e) => e.cellId === next.cellId && !e.layer && !e.ringOut)
  const plan = progOwnPlan(next, take, win.start)
  const sound = memorySoundFor(plan, cell)
  const out = peekOutputContext()
  // From memory only on the audio context's own clock (a page clock is not one a buffer can start on).
  const when = sound && out && progClock?.base === "audio" ? dueAt : null
  if (!sound || !out || when == null) {
    // On a player. Already handed over for this moment: nothing to do.
    if (had?.ahead && had.audioId === take.audioId && Math.abs(had.ahead.dueSec - dueSec) < 0.001) return null
    if (had) return null // its line's own cue, or one from memory, holds it
    return progTakeAheadOnPlayer(next, take, dueSec, dueAt)
  }
  if (had) {
    // Already handed over for this moment — or for one the clock has since left.
    if (had.ahead) progRecallAheadTake(had)
    else {
      if (had.memory?.when == null) return null
      if (had.audioId === take.audioId && Math.abs(had.memory.when - when) < 0.002 && Math.abs(had.memory.dueSec! - dueSec) < 0.001) return null
      if (!had.memory.voice.pending()) return null
      removeOverlayEntry(had)
    }
  }
  // Too late to land on its sample: its line cues it at its moment instead.
  if (when < out.currentTime + SCHEDULE_AHEAD_SEC) return null
  const entry: OverlayEntry = {
    cellId: next.cellId,
    slot: RECORDING_SLOT,
    audioId: take.audioId,
    element: null,
    url: null,
    stopAtClipSec: win.end,
  }
  if (progOwnMemoryVoice(entry, plan, sound, win.start, when, dueSec)) overlayPool.push(entry)
  return null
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
  if (reason === "error" && !fatalExplicit) {
    const verdict = classifyTargetFailure(entry.cellId, cause)
    const applyMark = (v: "missing" | "other") => {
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
    if (fatalExplicit) {
      // HOLD the strike (state stays an honest "loading" — the chip spinner
      // shows) while the verdict resolves: missing → surface the message
      // immediately; anything else → today's strike-and-advance. The
      // still-armed 6s patience timer backstops a hung probe, and the
      // gate-identity check discards a verdict that lost to a seek-away.
      const verdict = classifyTargetFailure(entry.cellId, cause)
      const settle = (v: "missing" | "other") => {
        if (progGate !== gate) return // superseded (seek-away / timeout won)
        if (v === "missing") {
          markClipMissing(entry.cellId, entry.audioId)
          progSurfaceMissing(entry.cellId)
        } else {
          progGateSideFailed(gate, "target")
        }
      }
      if (typeof verdict === "string") settle(verdict)
      else void verdict.then(settle)
      return
    }
    progGateSideFailed(gate, "target")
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
  progLineEnded(progTakeStoppedAt(slot, entry, slot.startSec + takeEndIntoSec))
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
  // AQU-2501: the programme's clock, when it has one — not this player's
  // (one held for this player runs again once it is seen moving).
  progCheckHeld()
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
  currentUrl = resolved.objectUrl
  currentAttachmentUrl = src.url
  audio.playbackRate = progress.rate
  audio.volume = progress.volume
  setPlayerMuted(audio, !audibility.source)
  mixLineElement(audio, cell, currentAttachmentUrl)
  pendingStartSeconds = atClipSec
  progWireSource(audio, cell, ctx, resolved)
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
      if (spare?.el === audio && Number.isFinite(audio.duration)) audio.currentTime = Math.min(spare.clipSec, audio.duration)
      return
    }
    const target = pendingStartSeconds
    pendingStartSeconds = null
    if (target == null) return
    const d = audio.duration
    audio.currentTime = Number.isFinite(d) ? Math.max(0, Math.min(target, d)) : target
  }
  audio.ontimeupdate = () => {
    if (!playing()) return
    const slot = progCurrentSlot()
    if (!slot?.sourceWindow) return
    if (audio.currentTime >= slot.sourceWindow.end) {
      // FORTIFY: same boundary decision as the 60ms authority (which also
      // covers this — the handler just makes an in-between tick land now).
      if (progEffectiveClock(slot) === "source") progLineEnded(slot.startSec + slot.sourceLenSec)
      else {
        // Going quiet for the rest of the verse. Stamp the clock at exactly
        // that moment so it can't sit stale until the dub's next tick.
        setProgress({ currentTime: slot.startSec + slot.sourceLenSec })
        progQuiet(audio)
      }
      return
    }
    // AQU-2501 (review 2, Nov 9): a clock held for this original runs again
    // as soon as it is seen moving (finding 11: not only on a timer, which a
    // tab in the background holds back).
    progCheckHeld()
    if (progEffectiveClock(slot) === "source") {
      setProgress({ currentTime: progClock ? progLiveSec() : slot.startSec + (audio.currentTime - slot.sourceWindow.start) })
    }
  }
  audio.onplaying = () => {
    if (playing()) progCheckHeld() // finding 11, as above
  }
  // AQU-2501 (stage 2): its player stops for want of data (a stream over a
  // slow network) while its line plays: a moment not ready — everything
  // holds there, and its line opens again at that moment once it can play.
  audio.onwaiting = () => {
    // (Finding 8): a muted original's stall holds nothing.
    // (Stage 2 fix review, finding 9): nor one still landing a seek of ours.
    if (!playing() || timingMode !== "audioFirst" || progGate || !audibility.source || audio.seeking) return
    const slot = progCurrentSlot()
    if (slot?.sourceWindow && audio.currentTime < slot.sourceWindow.end) progHoldMidLine(progLiveSec())
  }
  audio.onplay = () => {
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
    // first. Never a take handed over ahead for a later line either.
    for (const e of [...overlayPool]) if (e.element && !e.ahead && !e.ringOut) entryPlay(e)
    setState({ kind: "playing", ...progStateCell() })
  }
  audio.onpause = () => {
    const ours = tookOwnPause(audio)
    if (!playing()) return
    // AQU-2471 (review, Nov 9): the safe moment to move a direct master into
    // the mixer — this pause, or the one the transport makes between lines.
    mixIfAwake(audio)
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
    if (slot && progEffectiveClock(slot) === "source") progLineEnded(slot.startSec + slot.sourceLenSec)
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
          if (state.kind === "playing") void playOwn(audio).catch(() => { /* user-driven */ })
        } catch {
          if (!playing()) return
          const slot = progCurrentSlot()
          if (slot && !progTargetEntry()) progAdvance()
        }
      })()
      return
    }
    // The original can't be loaded — let the dub carry the verse if it can.
    const slot = progCurrentSlot()
    if (slot && !progTargetEntry()) progAdvance()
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

  // Pre-merge round: on an automatic advance, ask whether the source element
  // is ALREADY exactly where this verse begins (contiguous windows into the
  // one imported file — the common case). If so, it is never seeked and never
  // re-cued: "continue" leaves a playing element completely alone, "wake"
  // bare-play()s a parked one. The flag AND the position check must both
  // hold — a skip pressed exactly at a boundary still seeks.
  // AQU-2501 (review 2, Nov 9): …or the original's other player, made ready
  // at this line's piece and started early for its moment, takes over: never
  // cued here, from its line's start.
  const spareTaken = seamless && autoplay && atProgrammeSec == null && progTakeSpare(slot)
  const srcPlan: FreeSourceAdvancePlan = spareTaken
    ? (currentAudio!.paused ? { kind: "wake", intoSec: 0 } : { kind: "continue", intoSec: 0 })
    : seamless && autoplay && atProgrammeSec == null
      ? planFreeSourceAdvance(
          slot.sourceWindow,
          sourceClipAudioForCell(cell)?.url ?? null,
          currentAttachmentUrl,
          currentAudio,
          // AQU-2501 (review, Nov 9), finding 3: on the programme's clock.
          progClock ? PROG_STALL_SEC : undefined,
        )
      : { kind: "cue" }
  const seamlessSrc = srcPlan.kind !== "cue"

  progIndex = index
  progStartEndStop() // idempotent; killed on finish/stop
  // The overshoot a seamless advance accepts (audio already heard past the
  // boundary) becomes the landing offset, so progress stays continuous and
  // monotonic across the seam — and it doubles as the dub's join offset.
  const at = seamlessSrc
    ? slot.startSec + Math.min(srcPlan.intoSec, Math.max(0, slot.slotLenSec - 0.001))
    : Math.max(
        slot.startSec,
        Math.min(atProgrammeSec ?? slot.startSec, slot.startSec + slot.slotLenSec - 0.001),
      )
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
    // A take started early for a line that is not this one goes back to
    // waiting — or, already sounding (its line went by behind a busy page),
    // plays out to its end, as a take rings out.
    if (e.ahead) {
      if (e.element && !e.element.paused && e.element.currentTime > e.ahead.clipSec + 0.001) {
        e.ahead = undefined
        progRingOut(e)
      } else progRecallAheadTake(e)
      continue
    }
    removeOverlayEntry(e)
  }
  pendingDubs = []
  pendingEarlyDubs = [] // belt-and-braces: dubbing-only state, dead in audio-first

  // (Stage 2 fix review, finding 2): a take left out of the run is not cued,
  // nor held for, again until a jump.
  const dubDue = Boolean(
    takeHere && target && !leadAhead && into < leadSec + slot.targetLenSec && !progLeftOut.has(progOwnTakeKey(slot.cellId, target)),
  )
  const sourceDue = Boolean(slot.sourceWindow && into < slot.sourceLenSec)

  // Park the clock at the landing position. Under a gate this is where the
  // playhead honestly WAITS (state "loading" — no rAF extrapolation) instead
  // of running ahead and snapping back when the dub's first tick lands.
  setProgress({ currentTime: at, duration: prog.totalSec })
  ctx.onCellChange?.(progStateCell().cellIndex, slot.cellId)

  if (!autoplay) {
    // Cue paused: position both sides, no gate. Resume re-enters via
    // resumeQueue (which replays the pool + a still-windowed source) —
    // remember whether the USER chose this verse so that re-entry keeps the
    // explicit flag a gate would have carried.
    progClock = null // AQU-2501: cued, not running
    progCuedExplicit = explicit
    if (dubDue && target) progCueTarget(slot, cell, target, intoTake, null)
    if (sourceDue && slot.sourceWindow) {
      await progOpenSource(cell, slot.sourceWindow.start + into)
    } else {
      progQuiet(currentAudio)
    }
    setState({ kind: "paused", ...progStateCell() })
    progLayersSync(at)
    progPrefetchNext()
    return
  }
  // A live start consumes any remembered cue-explicitness — this call's own
  // `explicit` (already in hand) is the truth from here on.
  progCuedExplicit = false
  // AQU-2501 (stage 2): the app's one audio context, opened now if nothing
  // has opened it yet (Play is a tap; never while the microphone is held), so
  // the first take is waited for in memory, not given a player for want of one.
  if (!peekOutputContext() && !micIsHeld()) getOutputContext()

  if (leadAhead && !sourceDue) {
    // AQU-2204: nothing sounds during the pause — hold the clock in silence
    // for it, then the take comes in.
    progQuiet(currentAudio)
    progEnsureClock(at) // AQU-2501
    setState({ kind: "playing", ...progStateCell() })
    progArmLead(slot, at, explicit)
    progLayersSync(at)
    progScheduleNextTake() // AQU-2501: the take after the pause, on its sample
    return
  }
  if (progPlaysThroughSilence(slot)) {
    // AQU-2251: a verse with nothing to hear, and the person wants it played
    // through: it is the verse playing, the clock runs across it in silence,
    // and the next verse follows at its end. Its take-to-come is stocked now.
    progQuiet(currentAudio)
    progEnsureClock(at) // AQU-2501
    setState({ kind: "playing", ...progStateCell() })
    progArmLead(slot, at, explicit, "next")
    progLayersSync(at)
    progPrefetchNext()
    progScheduleNextTake() // AQU-2501
    return
  }
  if (!dubDue && !sourceDue) {
    progQuiet(currentAudio)
    // AQU-2252: …but a layer sounds here — hold the line in silence under it.
    // AQU-2432: or the line's own take comes in at its end.
    if (progSlotHolds(slot, at) || (!takeHere && slot.targetWindow && slot.startSec + slot.slotLenSec - at > HOLD_MIN_SEC)) {
      progEnsureClock(at) // AQU-2501
      setState({ kind: "playing", ...progStateCell() })
      progArmHold(slot, at, explicit)
      progLayersSync(at)
      progScheduleNextTake() // AQU-2501
      return
    }
    // Nothing in this verse can sound from here (both sides already spent,
    // or neither loadable) — don't sit in silence.
    progAdvance()
    return
  }

  // The readiness gate: cue every due side, start them TOGETHER when the
  // last one reports ready. Cached/prefetched sides report synchronously, so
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
    needs: [progClockNeed(slot.cellId), ...progLayerNeeds(at, ctx)].filter((n): n is HoldNeed => n != null),
    since: performance.now(),
    ...(leadAhead ? { lead: true as const } : {}),
  }
  if (dubDue) gate.pending.add("target")
  // A seamless source is NOT pending — the element is already in position
  // (playing or parked). It stays `dueSource` so progStartSides' bare play()
  // is the wake, and strike bookkeeping stays coherent for dub-only gates.
  // (Stage 2 review, finding 8): a MUTED original holds nothing — it keeps no
  // time (the study's rule [q]). It is cued and started with the line, so it
  // is where it should be if it is unmuted, but nothing waits for it.
  if (sourceDue && !seamlessSrc && audibility.source) gate.pending.add("source")
  progGate = gate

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

  // Everything already in position/ready (a seamless source with no dub, or
  // the dub adopted synchronously from prefetch before this line) → start
  // now, in the same tick, with no "loading" flicker.
  progGateRecheck(gate)
  if (progGate !== gate) return
  // AQU-2501 (stage 2): not ready — THE HOLD. What already sounds (the takes
  // on other tracks running on into this line, the original running straight
  // on, a take ringing out) is paused there, on this line's very moment, and
  // starts again with it; Play pressed waits the same way before any sound.
  progHoldAll(at, gate)
  // …and what comes after it is fetched meanwhile, so the next hold is rarer.
  progStockLayers(at)
  progGateWaits(gate)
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
  progPauseEverything(audioAt)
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
    // Muted, it is put there and not waited for (finding 8).
    if (!audibility.source) currentAudio.currentTime = place
    else {
      gate.pending.add("source")
      progCueSource(cell, place, gate)
    }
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
  progPauseEverything(progAudioAt(at))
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
 * absent). The players started early are taken back, and what was handed to
 * the mixer ahead, or rings out, goes; the clock stops.
 */
function progPauseEverything(audioAt: number | null): void {
  progClearLayerTimer()
  progDropAhead()
  progClock = null
  progClearLead()
  progQuiet(currentAudio)
  for (const e of [...overlayPool]) entryPause(e, audioAt ?? undefined)
}

/** Seek on the PROGRAMME clock. Re-opens the landing verse from that point. */
// A seek/click is a user-chosen target (AQU-660 parity) — a missing clip
// there surfaces its state instead of being skipped, hence explicit=true.
function progSeekTo(sec: number, wantPlay: boolean, explicit = true): void {
  const prog = programme
  if (!prog) return
  progLayersPurge() // AQU-2252: a jump
  const at = Math.max(0, sec)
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
  stopQueue()
}

export function getQueueTimingMode(): AudioTimingMode {
  return timingMode
}

// ── AQU-1758: playback that ran off the end of its lines ────────────────────
//
// Not a stop and not a pause: the last line played out and there was nothing
// after it. A book's timeline holds one chapter, and so does the run it
// starts, so this is where the workspace carries Play all on into the next
// chapter. Listeners are told after the queue has gone idle, so starting a new
// run from one is safe.
const ranOutListeners = new Set<(ctx: PlayContext) => void>()

/** Hear when a run plays to the end of its lines. Returns the unsubscribe. */
export function onQueueRanOut(listener: (ctx: PlayContext) => void): () => void {
  ranOutListeners.add(listener)
  return () => { ranOutListeners.delete(listener) }
}

function notifyRanOut(ctx: PlayContext | null): void {
  if (!ctx) return
  for (const listener of [...ranOutListeners]) listener(ctx)
}

// ── Public API ──────────────────────────────────────────────────────────────

export interface PlayContext {
  cells: CellData[]
  projectId: string
  session: FrontierSession
  /** Called when a cell starts playing — useful for scrolling into view. */
  onCellChange?: (cellIndex: number, cellId: string) => void
  /** FORTIFY: a deliberate one-cell context ("play just this line") — the
   *  bar's keep-cells-fresh effect must NOT swap the full file list in, or
   *  single-line play marches on through the file. */
  snapshot?: boolean
}

let activeContext: PlayContext | null = null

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
 */
export function planAdvance(
  cells: CellData[],
  currentIdx: number,
  attachmentUrl: string | null,
  currentTimeSeconds: number,
): AdvancePlan {
  let next = findNextPlayable(cells, currentIdx + 1)
  // AQU-981: one recording shared by several lines (a range uploaded as one
  // file, "Genesis 1:1-3") is attached whole to each of them. Having just
  // played it through, the lines after it that play the SAME whole clip were
  // heard already — skip them instead of replaying it once per line. Only
  // whole clips: a line that plays its own slice of the clip still opens.
  const playedWhole = cells[currentIdx] != null && masterWindowForCell(cells[currentIdx]) == null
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
      return w.start < currentTimeSeconds - REWIND_EPSILON_SEC
        ? { kind: "seamless", index: next, seekTo: w.start }
        : { kind: "seamless", index: next }
    }
    next = findNextPlayable(cells, next + 1)
  }
  return { kind: "stop" }
}

/** Free timing's seamless-advance tolerance: how far the source element may
 *  sit PAST the next verse's window start and still count as "already there".
 *  Overshoot is ≤60ms (the boundary poll) normally, up to one ~250ms
 *  timeupdate tick when the interval is starved — same bar and same rationale
 *  as REWIND_EPSILON_SEC. Note the accepted delta is audio ALREADY HEARD (the
 *  element played through the contiguous boundary), so a generous bound only
 *  mislabels which verse heard it. */
export const PROG_CONTIG_EPSILON_SEC = REWIND_EPSILON_SEC

export type FreeSourceAdvancePlan =
  | { kind: "cue" }
  | { kind: "continue"; intoSec: number }
  | { kind: "wake"; intoSec: number }

/**
 * Pre-merge round (Matthew's review): free timing was audibly jumpy at EVERY
 * verse boundary, because each automatic advance re-cued the source — an
 * unconditional seek (backward, by the boundary poll's overshoot, so the last
 * few tens of ms audibly REPLAYED) plus a pause/play cycle plus a fresh async
 * readiness gate, on an element that was already sitting exactly where the
 * next verse begins. Verse source windows are exactly contiguous by
 * construction (import tiles sections into an exhaustive partition), so
 * during continuous playback the engine never needs to seek at all.
 *
 * This classifies the SOURCE side of an AUTOMATIC advance by ELEMENT
 * POSITION, not window adjacency:
 *
 *   - "continue": the element is playing at the next window's start (plus
 *     accepted overshoot) — touch NOTHING; only bookkeeping moves.
 *   - "wake": the element is parked there (a dub-clocked verse quieted it at
 *     its window end) — bare play(), never a currentTime write.
 *   - "cue": everything else (no window/element/url, a different clip, the
 *     element ended, a gap, an early-ending dub that advanced before the
 *     source reached the boundary, or runaway overshoot under throttled
 *     timers) — today's full open/seek path, which is correct there.
 *
 * The position check is what makes every hostile case degrade safely: a plan
 * is only "continue"/"wake" when playing on from here is EXACTLY right.
 * Explicit navigation never reaches this planner (the seamless flag is passed
 * only by progAdvance), so a user's seek always seeks.
 */
export function planFreeSourceAdvance(
  nextSourceWindow: { start: number; end: number } | null,
  nextSourceUrl: string | null,
  currentUrl: string | null,
  el: { currentTime: number; paused: boolean; ended: boolean } | null,
  playingBehindOkSec = 0.05,
): FreeSourceAdvancePlan {
  if (!nextSourceWindow || !nextSourceUrl || !el || el.ended) return { kind: "cue" }
  if (currentUrl == null || nextSourceUrl !== currentUrl) return { kind: "cue" }
  const delta = el.currentTime - nextSourceWindow.start
  // Behind the window start (early-ending dub advanced first, or a legacy
  // gap-y import whose next window starts ahead): playing on from here would
  // sound the WRONG verse — cue normally. AQU-2501 (review, Nov 9), finding
  // 3: …except an original PLAYING up to that start a little behind the
  // programme's clock (`playingBehindOkSec`: its player started late on a
  // line the clock ended): it is the end of its own line it is playing, and
  // it runs straight on into the next one, never seeked.
  if (delta < -(el.paused ? 0.05 : Math.max(0.05, playingBehindOkSec))) return { kind: "cue" }
  if (delta > PROG_CONTIG_EPSILON_SEC) return { kind: "cue" }
  const intoSec = Math.max(0, delta)
  return el.paused ? { kind: "wake", intoSec } : { kind: "continue", intoSec }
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
  if (timingMode !== "audioFirst" && !plan.layer && dubSkipped.has(overlayPieceKey(plan.cellId, plan.slot, plan.audioId))) return
  const sound = memorySoundFor(plan, cell)
  const ahead = opts?.aheadOfSec != null
  if (ahead && !sound) return
  // (The muted rule): a take memory can hold, on a muted track, not in memory
  // yet: no player either — it comes in from memory once it lands.
  if (!sound && !slotAudible(audibility, plan.slot) && memoryHolds(plan, cell)) {
    decodeAhead(plan, cell, ctx)
    return
  }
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
// line. A player is made ready ahead only for a take memory cannot hold
// (`memoryHolds`); the early starts and the waiting rules for players are
// still here, and are no longer reached for a take in memory.
//
// What stays on players, and why:
//   - the source recording and the film, which are the masters, not the pool;
//   - a clip whose bytes cannot be fetched (not one of the app's clips), one
//     the browser will not decode, a long one in a format that cannot be cut
//     past the memory budget (memory-clips.ts), and every clip at a speed
//     other than 1× (a buffer cannot change speed and keep its pitch);
//   - and, so nothing ever goes silent until the rebuild's stage 2 holds for
//     it, a take that is not in memory by its moment.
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
/** AQU-2471 (review, Nov 9): how far short of a layer's start the line's clock
 *  may still read, beyond the hand-over lead, once the layer has started on
 *  the audio clock — and the layer is left playing rather than restarted. */
const MEMORY_STARTED_SLACK_SEC = 0.15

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
 * memory can hold it and it is on its way? Then no player is made ready for
 * it ahead: the made-ready players, their early starts and their download
 * race are for the clips memory cannot hold (another speed, a clip that is not
 * one of the app's, one the browser will not decode, past the budget).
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
  if (fresh) failedUrls.delete(plan.url)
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
  const bytes = await withPatience(url, signal ?? fetchRun.signal, (own, onBytes) => fetchCellAudio({
    projectId: ctx.projectId,
    fileId: cell.fileId,
    audioId: frontier.audioId,
    ext: frontier.ext,
    getSyncToken: audioSyncTokenFetcherForSession(ctx.session),
    signal: own,
    onBytes,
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
 * the hold's one patience.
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

function abortFetches(): void {
  fetchRun.abort()
  fetchRun = new AbortController()
  missingUrls.clear() // (finding 1): asked again from the new place
  failedUrls.clear()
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
  if (plan.stopAtClipSec != null && clipSec >= plan.stopAtClipSec - DUB_ENDSTOP_EPS_SEC) return "over"
  const att = activeContext?.cells.find((c) => c.id === entry.cellId)?.attachments?.[entry.audioId]
  // (Stage 2 review, finding 12): joined partway into what it keeps — late, or
  // where a hold or a seek put it — it fades in, so the join does not click.
  const keptFrom = plan.layer ? plan.layer.clipStartSec : plan.joinPieces ? clipSec : (att?.trimStartMs ?? 0) / 1000
  const voice = createMemoryVoice({
    sound,
    trackKey: entry.slot,
    level: clipLevelOf(att),
    atSec: clipSec,
    stopAtSec: plan.stopAtClipSec,
    muted: !slotAudible(audibility, entry.slot),
    joins: clipSec > keptFrom + 0.001,
  })
  if (!voice) return "unavailable"
  entry.memory = { voice, plan, dueSec: when != null ? (aheadOfSec ?? (onClock != null ? plan.layer!.startSec : null)) : null }
  voice.onended = () => {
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
/** Takes gone past after the patience: not held for again until a jump. */
const dubSkipped = new Set<string>()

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
  if (timingMode === "audioFirst" || plan.layer || dubSkipped.has(overlayPieceKey(plan.cellId, plan.slot, plan.audioId))) return false
  // (The muted rule): a take on a muted track holds nothing.
  if (!slotAudible(audibility, plan.slot)) return false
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
    dubSkipped.add(overlayPieceKey(p.cellId, p.slot, p.audioId))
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
    if (leadSec > MEMORY_LEAD_SEC + DUE_EARLY_SEC) {
      keep.push(m)
      continue
    }
    // Already gone by: its own tick fires it, joined late, as it always did.
    if (leadSec < -DUE_EARLY_SEC) continue
    if (sounding.has(overlayPieceKey(m.plan.cellId, m.plan.slot, m.plan.audioId))) continue
    // AQU-2501 (stage 2): not ready a moment before its moment: the master
    // holds here, and it comes in on its moment when the master plays on.
    if (dubMustHold(m.plan)) {
      keep.push(m)
      dubHoldFor(m.plan)
      continue
    }
    executeFire(m.plan, { aheadOfSec: m.dueSec })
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
  /** AQU-2252: a layer made ready ahead of its turn, following the recordings. */
  layer?: true
}

function stockNextPiece(plan: Extract<TargetOverlayPlan, { kind: "fire" }>, cell: CellData, ctx: PlayContext): void {
  if (plan.nextPiece) stockDub({ cellId: plan.cellId, slot: plan.slot, ...plan.nextPiece, dueSec: plan.nextDueSec }, cell, ctx)
}

/** Resolve, make and load one dub's player, parked at its start, in the stash. */
function stockDub(next: DubStock, cell: CellData, ctx: PlayContext): void {
  // Following the recordings a line's own take has its own prefetch
  // (progPrefetchNext); only a layer is made ready here (AQU-2252).
  if (timingMode === "audioFirst" && !next.layer) return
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
  // A layer's is never made into the seat kept for the next line's take.
  if (playerCount() + (next.layer ? seatKeptForNextTake() : 0) >= playerCeiling()) return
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
 *  AQU-2471: and every short clip due in the next DECODE_AHEAD_SEC decoded
 *  into memory — one that is there needs no player made ready, and is handed
 *  to the mixer just before its start (scheduleMemoryAhead). */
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
    for (const next of upcoming) {
      if (next.dueSec - atSec > DECODE_AHEAD_SEC) break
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
  stockUpcomingDubs(cells, atSec, opts)
  aimDueTimer()
}

// ── …and fired at its start, not on the tick after it ───────────────────────
// A made-ready take only has to play, but it was still told to on the master's
// next tick: up to 50ms late under the virtual clock, up to 250ms under a
// recording or a film (their timeupdate is ~4Hz) — and a take that late is
// seeked past its start, which stalls Safari as long again. A timer aimed at
// the soonest made-ready take's start fires it then. Each tick re-aims it from
// the live clock; a pause, a jump or a stop drops it.

/** A timer this close to a take's start fires it (a clock read can trail the timer). */
const DUE_EARLY_SEC = 0.012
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
  if (dueSec - clock.sec > DUE_EARLY_SEC) {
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
      for (const slot of targetSlots) {
        const plan = planTargetOverlay(ctx.cells, i, sounding, "advance", atSec, { masterIsExternal: true, slot })
        if (plan.kind === "fire") {
          executeFire(plan)
          fired = true
        }
      }
    }
    if (fired) stockUpcomingDubs(ctx.cells, atSec, { masterIsExternal: true })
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
 * either a resolved src (fresh element) or an ADOPTED prefetched element.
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

/** How far off an adopted prefetch element may already be and still be left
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
  // (Re-)stamp the live properties: an adopted prefetch element sat OUTSIDE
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
    const att = activeContext?.cells.find((c) => c.id === entry.cellId)?.attachments?.[entry.audioId]
    const level = clipLevelOf(att)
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
    // prefetch pre-seek may be stale after a re-flow — and clear any old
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
    if (Math.abs(audio.currentTime - startAtClipSec) > ADOPT_SEEK_SLOP_SEC) applySeek()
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
      void playOwn(audio).catch(() => { /* user-driven, ignore */ })
    }
  }
  if (opts.onReady) {
    const ready = opts.onReady
    // HAVE_FUTURE_DATA now (cached bytes / adopted prefetch) or on canplay.
    if (audio.readyState >= 3) ready()
    else {
      audio.oncanplay = () => {
        audio.oncanplay = null
        ready()
      }
    }
  }
}

/** Less than this left and the dub is stopped now rather than timed again. */
const DUB_ENDSTOP_EPS_SEC = 0.004

/**
 * Stop a dubbing dub AT its trim end, not on the next timeupdate. (AQU-1767)
 *
 * Ticks land ~every 250ms, so a dub used to run up to a quarter-second past
 * its end. A trimmed tail is usually silence and nobody heard it — but a CUT
 * falls mid-speech: Sam's walk (2026-10-15) heard the next piece's first word
 * spoken in the gap, then again when that piece began. A timer is aimed a
 * little short of the end and re-aimed from the live clock until under
 * DUB_ENDSTOP_EPS_SEC remains, so a late timer never carries the dub past it.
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
  if (leftSec <= DUB_ENDSTOP_EPS_SEC) {
    removeOverlayEntry(entry)
    progOnTargetFinished(entry, "ended")
    return
  }
  entry.endStopTimer = setTimeout(() => {
    entry.endStopTimer = null
    if (entry.element === audio) armDubEndStop(entry, audio)
  }, Math.max(1, leftSec * 900))
}

// ── Next-verse prefetch (smooth-playback round) ─────────────────────────────
// While verse N plays, verse N+1's dub is resolved into a cued, pre-seeked
// element. At the boundary the cue path ADOPTS it — readiness is synchronous,
// so the gate opens in the same tick and warm boundaries never flicker
// "loading". Single-slot: the boundary only ever needs the next verse.

interface ProgPrefetch {
  cellId: string
  audioId: string
  url: string
  /** AQU-1767: which pieces a split take's joined clip holds ("" for a take never split). */
  joinKey: string
  /** The device quality pref this stash was resolved under — a flip makes it
   *  inert (never adopted, restocked fresh) with zero event wiring. */
  quality: AudioQuality
  element: HTMLAudioElement | null
  objectUrl: string | null
}

let progPrefetch: ProgPrefetch | null = null

/**
 * AQU-2471 (browser pass, Nov 9): the next line's take was due a made-ready
 * player and did not get one, because every player the ceiling allows was in
 * use. It is made as soon as one is free and no layer is waiting for it
 * (progLayersSync); until then the take makes its own when its line opens.
 */
let progPrefetchOwed = false

function disposeProgPrefetch(): void {
  progPrefetchOwed = false
  const stash = progPrefetch
  if (!stash) return
  progPrefetch = null
  if (stash.element) {
    stash.element.onloadedmetadata = null
    stash.element.pause()
    stash.element.src = ""
  }
  if (stash.objectUrl) URL.revokeObjectURL(stash.objectUrl)
}

/** The next line to HEAR and its own take — what progPrefetchNext makes
 *  ready, and what the seat in `seatKeptForNextTake` is kept for. */
function progNextTake(): { slot: ProgrammeSlot; cell: CellData; target: TargetAudioRef } | null {
  const ctx = activeContext
  const prog = programme
  if (timingMode !== "audioFirst" || !ctx || !prog) return null
  // AQU-2251: past any silent verses played through — what is next to HEAR.
  const next = progNextWithSound(progIndex + 1)
  const slot = next >= 0 ? prog.slots[next] : null
  const cell = slot ? ctx.cells.find((c) => c.id === slot.cellId) : null
  const target = cell && slot?.targetWindow ? progTargetFor(cell) : null
  return slot && cell && target ? { slot, cell, target } : null
}

/** The next line's own take, when it is one memory cannot hold — the only
 *  kind a player is made ready for ahead (AQU-2501, stage 1). */
function progNextTakeOnPlayer(): ReturnType<typeof progNextTake> {
  const next = progNextTake()
  if (!next?.slot.targetWindow) return next
  return memoryHolds(progOwnPlan(next.slot, next.target, next.slot.targetWindow.start), next.cell) ? null : next
}

/** Stock the stash with the NEXT playable verse's dub (no-op when it already
 *  holds it, or when the next verse has none). AQU-2501 (stage 1): only for a
 *  take memory cannot hold. One memory holds is decoded ahead (in memory, or
 *  on its way) and starts on its sample from there; no player races it for
 *  its bytes, and none is started early for it. */
function progPrefetchNext(): void {
  if (timingMode !== "audioFirst") return
  const ctx = activeContext
  if (!ctx || !programme) return
  const nextTake = progNextTakeOnPlayer()
  if (!nextTake) {
    disposeProgPrefetch()
    return
  }
  const { slot, cell, target } = nextTake
  const joinKey = progJoinKey(slot)
  // AQU-2501 (review 2, Nov 9): its player already started early for its moment.
  if (overlayPool.some((e) => e.ahead && e.cellId === slot.cellId && e.audioId === target.audioId)) return
  if (
    progPrefetch &&
    progPrefetch.cellId === slot.cellId &&
    progPrefetch.audioId === target.audioId &&
    progPrefetch.url === target.url &&
    progPrefetch.joinKey === joinKey &&
    progPrefetch.quality === getAudioQualityPref()
  ) {
    return // already stocked
  }
  disposeProgPrefetch()
  // AQU-2471 (browser pass, Nov 9): a player made ready counts against the
  // ceiling, so at the ceiling none is made — the rule the next takes on each
  // track already follow (stockDub). One made anyway, a seventeenth of sixteen,
  // then took every seat that came free, and the layers waiting for a player
  // got in only at a later line change, or never (check 6b).
  // (Review, Nov 9): the seat it takes is kept for it (seatKeptForNextTake),
  // so this is rare; and a player made ready for a coming LAYER is a head
  // start, not sound — it gives way to the next line's take.
  for (const key of [...dubStash.keys()]) {
    if (playerCount() < playerCeiling()) break
    disposeStashed(key)
  }
  if (playerCount() >= playerCeiling()) {
    progPrefetchOwed = true
    return
  }
  const stash: ProgPrefetch = {
    cellId: slot.cellId,
    audioId: target.audioId,
    url: target.url,
    joinKey,
    quality: getAudioQualityPref(),
    element: null,
    objectUrl: null,
  }
  progPrefetch = stash
  const preSeekSec = slot.targetWindow?.start ?? 0
  void (async () => {
    let resolved: ResolvedAudioSrc
    try {
      resolved = slot.targetPieces
        ? await resolveJoinedSrc(target.url, slot.targetPieces, ctx.projectId, cell.fileId, ctx.session)
        : await resolveAudioSrc(target.url, ctx.projectId, cell.fileId, ctx.session, cell)
    } catch {
      if (progPrefetch === stash) progPrefetch = null
      return
    }
    if (progPrefetch !== stash || timingMode !== "audioFirst") {
      if (resolved.objectUrl) URL.revokeObjectURL(resolved.objectUrl)
      return
    }
    const el = new Audio(resolved.src)
    el.preload = "auto"
    stash.element = el
    stash.objectUrl = resolved.objectUrl
    // FORTIFY: a stash that dies while stocked (network blip, sleep/wake,
    // expired stream token) must not be adopted — its error already fired, so
    // the gate's onReady would never come and every affected boundary parked
    // for the full patience window. Drop it; the cue path resolves fresh.
    el.onerror = () => {
      if (progPrefetch === stash) disposeProgPrefetch()
    }
    if (preSeekSec > 0.05) {
      el.onloadedmetadata = () => {
        const d = el.duration
        el.currentTime = Number.isFinite(d) ? Math.max(0, Math.min(preSeekSec, d)) : preSeekSec
      }
    }
  })()
}

/**
 * Audio-first: cue a verse's dub WITHOUT starting it. The entry joins the
 * pool synchronously (membership doubles as the re-entry guard, same as the
 * fire path); readiness/failure is reported to `gate` when one is given.
 * A matching prefetched element is adopted on the spot — synchronous
 * readiness, no resolve round-trip.
 */
function progCueTarget(
  slot: ProgrammeSlot,
  cell: CellData,
  target: { audioId: string; url: string },
  into: number,
  gate: ProgGate | null,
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
  if (prior && gate && progAheadFits(prior, slot, target)) {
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
        if (gate) progGateSideReady(gate, "target")
        return
      }
    }
  }
  // Adoption: identity must match EXACTLY — updateQueueCells re-flows can
  // swap the active take between stash time and now; a mismatch is discarded.
  // FORTIFY: a stash whose element already errored (network blip while
  // stocked) is dead weight — adopting it would park the gate for the full
  // patience window; fall through to a fresh resolve instead.
  const stash = progPrefetch
  const adopt =
    stash &&
    stash.element &&
    stash.element.error == null &&
    stash.cellId === slot.cellId &&
    stash.audioId === target.audioId &&
    stash.url === target.url &&
    stash.joinKey === progJoinKey(slot) &&
    // A quality flip after stocking makes the stash the WRONG bytes — fall
    // through to a fresh resolve, exactly like a take swap.
    stash.quality === getAudioQualityPref()
      ? stash
      : null
  // AQU-2501 (stage 2): a take memory can hold, not in memory yet — on the
  // device, or still to come over the network — is waited for, never given a
  // player: the gate holds until it lands, and it starts on its sample. Its
  // seat in the pool holds its place meanwhile, with no player. Cued paused,
  // it is only fetched: Play opens its line again, through a gate.
  {
    const plan = progOwnPlan(slot, target, win.start + into)
    if (mayWaitForMemory && !adopt && memoryHolds(plan, cell)) {
      // Its line opens: one whose read failed is asked for again, once.
      decodeAhead(plan, cell, ctx, slot.startSec + into, true)
      if (!gate) return
      // (The muted rule): on a muted track it holds nothing — the line keeps
      // its time without it.
      if (!slotAudible(audibility, RECORDING_SLOT)) {
        gate.pending.delete("target")
        gate.dueTarget = false
        gate.mutedTake = true
        return
      }
      const entry: OverlayEntry = {
        cellId: slot.cellId, slot: RECORDING_SLOT, audioId: target.audioId, element: null, url: null, stopAtClipSec: win.end,
      }
      overlayPool.push(entry)
      gate.memoryTake = { entry, plan, cell, target, into }
      return
    }
  }
  makeRoomForLineTake(adopt != null)
  const entry: OverlayEntry = {
    cellId: slot.cellId,
    slot: RECORDING_SLOT,
    audioId: target.audioId,
    element: null,
    url: null,
    stopAtClipSec: win.end,
  }
  overlayPool.push(entry)
  const startAtClipSec = win.start + into

  // FORTIFY: the gate-less cue (positioning while paused) still needs an
  // onReady — if the user resumes BEFORE the resolve lands, resumeQueue can
  // only start elements that exist, so a late-arriving dub must join by
  // itself or the verse plays half-silent (or stalls when the dub clocks it).
  const cueOpts = {
    autostart: false,
    onReady: gate
      ? () => progGateSideReady(gate, "target")
      : () => {
          if (
            timingMode === "audioFirst" &&
            state.kind === "playing" &&
            progCurrentSlot()?.cellId === entry.cellId &&
            entry.element &&
            overlayPool.includes(entry)
          ) {
            const el = entry.element
            progPlayTimed(el, "take", (err) => progTakeRefused(entry, el, err))
          }
        },
  }

  if (adopt?.element) {
    progPrefetch = null
    wireWhenAwake(entry, { element: adopt.element, objectUrl: adopt.objectUrl }, () => startAtClipSec, cueOpts)
    return
  }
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
    const onReady = () => {
      cleanup()
      progGateSideReady(gate, "source")
    }
    const onFail = () => {
      cleanup()
      progGateSideFailed(gate, "source")
    }
    el.addEventListener("canplay", onReady, { once: true })
    el.addEventListener("seeked", onReady, { once: true })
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
  dubbingWantPlay = true // each open starts wanting to play; pause-mid-load clears it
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
    resolved = await resolveAudioSrc(playable.url, ctx.projectId, cell.fileId, ctx.session, cell)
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

  const audio = new Audio(resolved.src)
  currentAudio = audio
  currentUrl = resolved.objectUrl
  currentAttachmentUrl = playable.url
  currentIndex = index
  currentTrim = masterWindowForCell(cell)
  pendingStartSeconds = openingSeek?.cellId === cell.id ? openingSeek.sec : (opts.atSeconds ?? null)
  openingSeek = null
  audio.playbackRate = progress.rate
  audio.volume = progress.volume
  setPlayerMuted(audio, !audibility.source)
  mixLineElement(audio, cell, currentAttachmentUrl)
  setProgress({ currentTime: pendingStartSeconds ?? currentTrim?.start ?? 0, duration: 0 })

  // Handlers read the MUTABLE module state (currentIndex/currentTrim) — with
  // seamless adoption the element outlives the cell it was opened for, so a
  // closure over `index`/`trim` would go stale.
  const stateCell = (): { cellIndex: number; cellId: string } => {
    const c = activeContext?.cells[currentIndex]
    return { cellIndex: currentIndex, cellId: c?.id ?? cell.id }
  }
  const applyAdvance = (plan: AdvancePlan, atSec?: number): void => {
    if (plan.kind === "seamless") {
      // Same clip: audio keeps playing straight through the boundary — just
      // make the next cell current (and rewind only for a real overlap).
      adoptCell(plan.index, plan.seekTo, "advance", plan.seekTo ?? atSec)
      return
    }
    audio.onpause = null // don't let the pause handler flash a "paused" state
    audio.pause()
    if (plan.kind === "stop") {
      const ctx = activeContext
      setState(IDLE)
      disposeCurrent()
      notifyRanOut(ctx)
      return
    }
    void playAt(plan.index)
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
      applyAdvance(planAdvance(activeContext?.cells ?? [], currentIndex, currentAttachmentUrl, atSec), atSec)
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
    mixIfAwake(audio) // AQU-2471 (review, Nov 9): see progOpenSource's onpause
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
    applyAdvance(planAdvance(activeContext?.cells ?? [], currentIndex, currentAttachmentUrl, at))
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
  applyTargetOverlays(ctx.cells, index, "seek", opts.atSeconds ?? currentTrim?.start ?? 0)
  dubStarting = false
  armEarlyDub()

  if (!autoplay || !dubbingWantPlay) {
    // AQU-646 cue-without-play: element loaded + positioned, transport shows
    // paused at the cue point; play/resumeQueue starts exactly there. The
    // coordinator is only claimed onplay, so a cue never steals active audio.
    // FORTIFY: !dubbingWantPlay = the user pressed pause DURING this cold
    // load (there was no element to pause yet) — honor the cancellation by
    // cueing instead of blasting audio a second after they said stop.
    setState({ kind: "paused", cellIndex: index, cellId: cell.id })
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
 *  prefetch can't survive into (or resurrect from) the fallback. */
function progEngageForContext(): boolean {
  progClearGate()
  progClearLead()
  progStopEndStop()
  disposeProgPrefetch()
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
  const prog = programme
  if (!prog) return -1
  for (let ci = Math.max(0, fromIndex); ci < cells.length; ci++) {
    const slot = prog.byCellId.get(cells[ci].id)
    if (slot) {
      const idx = prog.slots.indexOf(slot)
      const playable = progNextPlayable(idx)
      if (playable >= 0) return playable
    }
  }
  return progNextPlayable(0)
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

export function startQueue(ctx: PlayContext, fromIndex: number, explicit = false): void {
  claimMediaKeys()
  if (activeContext && activeContext !== ctx) abortFetches() // AQU-2501 (stage 1 review, finding 8): a file switch
  activeContext = ctx
  // AQU-2471 (review, Nov 9): Play. A sleeping context is asked to wake now,
  // inside the tap; the first players wait a moment for it (wireWhenAwake).
  wakeMixer()
  if (timingMode === "audioFirst" && progEngageForContext()) {
    progLayersPurge() // AQU-2252: a fresh start
    const start = progStartIndexFor(ctx.cells, fromIndex)
    if (start < 0) {
      // FORTIFY: exit through progFinish so the gate/interval/prefetch die
      // with the attempt — a bare IDLE left a pending gate's timer alive,
      // which could resurrect playback from idle seconds later.
      progFinish()
      disposeCurrent()
      return
    }
    void progPlaySlot(start, null, true, explicit)
    return
  }
  const start = findNextPlayable(ctx.cells, Math.max(0, fromIndex))
  if (start < 0) {
    setState(IDLE)
    disposeCurrent()
    return
  }
  void playAt(start, { explicit })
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
  activeContext = ctx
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
 * AQU-646: seek in FILE-TIMELINE seconds (== clip seconds for imported media
 * files). Locates the cell owning the target time, adopts/opens it, and
 * positions playback exactly there — the transport scrubber, ruler, and
 * click-a-section all route through this. `play`: true = ensure playing,
 * false = cue paused, undefined = preserve the current playing/paused state.
 * No-op when the queue is idle — use startQueueAtTime from idle.
 */
export function seekQueueToTime(seconds: number, opts: { play?: boolean } = {}): void {
  const ctx = activeContext
  if (!ctx) return
  if (state.kind === "idle" || state.kind === "error") return
  if (timingMode === "audioFirst" && programme && programme.slots.length > 0) {
    // SUB-53: `seconds` is a PROGRAMME second here — the ruler, the playhead
    // and the transport all speak that clock in audio-first. (When the
    // programme isn't driving — plain content playing through the dubbing
    // fallback — file-second seeking below applies as normal.)
    progSeekTo(seconds, opts.play ?? (state.kind === "playing" || state.kind === "loading"))
    return
  }
  abortFetches() // AQU-2501 (stage 1 review, finding 8): a jump
  dubLetGoHold() // (stage 2): the new place decides afresh
  dubSkipped.clear()
  progSaidSkipped.clear() // (stage 2 fix review, finding 3): said again after a jump
  const idx = state.cellIndex
  const wantPlay = opts.play ?? (state.kind === "playing" || state.kind === "loading")
  const plan = planSeek(ctx.cells, idx, currentAttachmentUrl, Math.max(0, seconds))
  if (plan.kind === "none") return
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
  claimMediaKeys() // AQU-2501 (stage 2)
  activeContext = ctx
  if (opts.play !== false) wakeMixer() // AQU-2471 (review, Nov 9): see startQueue
  if (timingMode === "audioFirst" && progEngageForContext()) {
    progSeekTo(seconds, opts.play ?? true)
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
    // AQU-2501: …and so does one on the programme's clock — where the sound
    // is, which on a player that started a little late is a moment behind
    // the clock. A take handed over ahead, or ringing out, is let go.
    else if (progClock && state.kind === "playing") {
      const slot = progCurrentSlot()
      if (slot) setProgress({ currentTime: Math.min(Math.max(progHeardSec(), slot.startSec), slot.startSec + slot.slotLenSec) })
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
    // Resuming into a still-pending gate: re-arm it (and its suspended
    // patience timer) and report the honest state — the sides start together
    // the moment the gate opens.
    if (progGate) {
      // AQU-2501 (stage 2): it waits on, as a hold does — "playing", then
      // "loading" by the one rule, the patience counted again.
      const gate = progGate
      gate.wantPlay = true
      progGateWaits(gate)
      progGateRecheck(gate)
      return
    }
    const slot = progCurrentSlot()
    if (!slot) return
    // AQU-2252: paused after the last line, under a layer playing out.
    if (progInTail() && progEnterTail(progress.currentTime, true, progCuedExplicit)) return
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
      if ((dubDue && !dubReady) || (sourceDue && audibility.source && !sourceReady)) {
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
    if (currentAudio && slot.sourceWindow && currentAudio.currentTime < slot.sourceWindow.end) {
      started++
      try { await playOwn(currentAudio) } catch { /* user-driven, ignore */ }
    }
    // AQU-2252: the line's own take only — a layer never carries a line, and
    // the sync below brings the layers back.
    for (const e of [...overlayPool]) {
      const el = e.element
      if (el && !e.layer) {
        started++
        // (Review 2, Nov 9, finding 2): one the browser will not start is crossed.
        progPlayTimed(el, "take", (err) => progTakeRefused(e, el, err))
      }
    }
    // FORTIFY: never report "playing" with zero elements started — a verse
    // whose sides all died while paused (struck dub, spent source) would
    // otherwise become a permanent silent "playing" with nothing to tick.
    // Advance instead: the next verse re-cues everything from scratch.
    if (started === 0) {
      progAdvance()
      return
    }
    // AQU-2501: the programme's clock starts again where it was paused.
    progEnsureClock(progress.currentTime)
    setState({ kind: "playing", ...progStateCell() })
    progLayersSync(progLiveSec())
    progScheduleNextTake()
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
  progClock = null // AQU-2501
  progStopStartWatches() // (review 2, Nov 9)
  progClearAheadTimer()
  abortFetches() // AQU-2501 (stage 1 review, finding 8): and what is out is aborted
  releaseMediaKeys() // (stage 2)
  dubLetGoHold()
  dubSkipped.clear()
  progSaidSkipped.clear() // (stage 2 fix review, finding 3): said again after a jump
  servedWhole.clear()
  progressAt.clear()
  progClearGate()
  progClearLead()
  progClearLayerTimer()
  progLeftOut.clear()
  progLayersHeardOut.clear()
  progStopEndStop()
  disposeProgPrefetch()
  disposeCurrent()
  programme = null
  progLayers = NO_LAYERS
  progIndex = -1
  setState(IDLE)
  activeContext = null
}

/** FORTIFY: skips must continue from the errored cell too — AQU-660's
 *  missing-clip error state carries a cellId, and skipping "next" from it
 *  used to restart playback from the top of the file. */
function dubbingSkipAnchor(): number {
  if (state.kind === "playing" || state.kind === "paused" || state.kind === "loading") {
    return state.cellIndex
  }
  if (state.kind === "error" && state.cellId && activeContext) {
    const erroredCellId = state.cellId
    return activeContext.cells.findIndex((c) => c.id === erroredCellId)
  }
  return -1
}

export function skipForward(): void {
  if (!activeContext) return
  if (timingMode === "audioFirst" && progIndex >= 0) {
    const next = progNextPlayable(progIndex + 1)
    if (next < 0) {
      stopQueue()
      return
    }
    progLayersPurge() // AQU-2252: a jump
    void progPlaySlot(next, null, true)
    return
  }
  const next = findNextPlayable(activeContext.cells, dubbingSkipAnchor() + 1)
  if (next < 0) {
    stopQueue()
    return
  }
  void playAt(next)
}

export function skipBack(): void {
  if (!activeContext) return
  if (timingMode === "audioFirst" && progIndex >= 0) {
    // AQU-2252: from the stretch after the last line, back is the last line.
    const prev = progPrevPlayable(progInTail() ? progIndex : progIndex - 1)
    if (prev < 0) return
    progLayersPurge() // AQU-2252: a jump
    void progPlaySlot(prev, null, true)
    return
  }
  const cur = dubbingSkipAnchor()
  const prev = findPrevPlayable(activeContext.cells, cur - 1)
  if (prev < 0) return
  void playAt(prev)
}

/** Refresh the queue's snapshot of cells without restarting playback.
 *  Useful when the user generates voice mid-playback and we want the queue
 *  to reflect the new attachments on the next advance. */
export function updateQueueCells(cells: CellData[]): void {
  if (activeContext) {
    // FORTIFY: a single-cell snapshot (a line's own play button) must NOT be
    // clobbered with the full file list — that made "play this line" march on
    // through the rest of the file and mislabel the now-playing line.
    if (!activeContext.snapshot) activeContext.cells = cells
  }
  // A missing-clip badge lives only as long as its cell still points at the
  // same dead clip — a new take/generation/deletion clears it here.
  sweepMissingClips(cells)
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
      if (clockSec != null && wasSlot) endsNow = progReflowClock(slots[i], clockSec - wasSlot.startSec)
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
            // The removed dub was the only thing sounding — move on.
            progAdvance()
            return
          }
        }
      }
    } else if (onCellId) {
      // FORTIFY: the playing verse left the programme entirely (deleted /
      // merged / timing zeroed). A dangling numeric index mapped the clock
      // through the WRONG verse (or none — a dead-end stuck in "playing").
      // Re-enter cleanly at the nearest surviving verse, or finish.
      const from = Math.min(progIndex, Math.max(0, slots.length - 1))
      const next = slots.length > 0 ? progNextPlayable(from) : -1
      if (next >= 0) {
        progLayersPurge() // AQU-2252: a jump
        void progPlaySlot(next, null, state.kind === "playing")
      } else {
        progFinish()
      }
      return
    }
    // The re-flow may have changed what the NEXT verse's dub is — restock
    // (no-op when the stash still matches; adoption double-checks identity).
    if (progIndex >= 0) progPrefetchNext()
    // AQU-2252: …and where every layer is: a dragged, trimmed or deleted one
    // is stopped, restarted at its new place, or started.
    if (progIndex >= 0) progLayersSync(progLiveSec())
    // AQU-2501: …and the next take handed to the mixer ahead, at its new moment.
    if (progIndex >= 0) progScheduleNextTake()
    // (Review, Nov 9, finding 1): …and a line the edit ended is ended now —
    // its take stopped at its new end, the next one in on its first sample —
    // not at the next beat, while the old take sounds on past its trim.
    if (endsNow && progIndex >= 0 && state.kind === "playing") progCheckBoundary()
    return
  }
  // FORTIFY (dubbing): the transport's identity is a raw index into a swapped
  // array — re-anchor it by cellId so a collaborator's insert/delete above the
  // playing section can't shift which cell is "current", and refresh the trim
  // window so retiming the playing section applies to its end-stop.
  if (!activeContext?.snapshot && (state.kind === "playing" || state.kind === "paused" || state.kind === "loading")) {
    const anchorCellId = state.cellId
    const idx = cells.findIndex((c) => c.id === anchorCellId)
    if (idx >= 0) {
      currentIndex = idx
      currentTrim = masterWindowForCell(cells[idx])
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

/** Whether any cell in the list has playable audio. Drives the bar's
 *  Play button enablement. */
export function hasAnyPlayableAudio(cells: CellData[]): boolean {
  return cells.some((c) => pickPlayableAudio(c) !== undefined)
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
  activeContext = ctx
  if (!externalDubs) externalDubs = { playing: false, lastSec: 0, restock: true }
}

/** Hand playback back (file switch, the picture going away, unmount). */
export function stopExternalDubs(): void {
  if (!externalDubs) return
  abortFetches() // AQU-2501 (stage 1 review, finding 8): the film going away
  dubLetGoHold()
  dubSkipped.clear()
  progSaidSkipped.clear() // (stage 2 fix review, finding 3): said again after a jump
  externalDubs = null
  pendingDubs = []
  disposeAllOverlays()
}

/** The picture's cells changed under us — a take recorded, deleted or retimed. */
export function updateExternalDubCells(cells: CellData[]): void {
  if (!externalDubs || !activeContext) return
  activeContext = { ...activeContext, cells }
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
    dubSkipped.clear()
    progSaidSkipped.clear() // (stage 2 fix review, finding 3): said again after a jump
    disposeAllOverlays()
  }

  // Stage 3: every cell × every TRACK. Still one stateless sweep — the driver
  // needed no state of its own, so the fan-out is the whole change here.
  const sounding = soundingKeys()
  let fired = false
  for (let i = 0; i < ctx.cells.length; i++) {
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
    stockUpcomingDubs(ctx.cells, sec, { masterIsExternal: true })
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
