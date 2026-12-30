// The Station's Save (AQU-2327, spec item 35). The edited recording is
// rendered whole (its trim, fades and volume stay on the clip — they never
// change the recording), written as 16-bit 48 kHz mono WAV, uploaded, and
// attached as a NEW take on each line that uses it, pointing back at the take
// it was made from (`referenceAudioId`), the way Remove noise already makes a
// cleaned take (denoise-take.ts).
//
// Two ways (Sam, Nov 2): "Save" saves over the take — the take it replaces is
// removed in the same step, as a split take's piece always was (Q6), so the
// line keeps one take, with its name, and its History runs on through the
// removed one; Undo brings it back. "Save as new version" keeps the original
// beside it.
//
// Each placement keeps its track, its place in both timings and its own kept
// part, mapped through the edits so it keeps the same sound. Attaching
// chooses the new take in its slot. All of it is ONE Undo step.

import { audioCachePutBlob } from "@/lib/audio/bytes-cache"
import { notifyAudioAttachmentsChanged, injectOptimisticAudioAttachment, injectOptimisticAudioTrim } from "@/lib/audio/audio-attachments-bus"
import type { SyncTokenFetcher } from "@/lib/audio/peaks-loader"
import { buildAudioId, deleteCellAudio, uploadCellAudio } from "@/lib/audio/upload"
import { encodeWavPcm16 } from "@/lib/audio/wav-encode"
import { fetchWithTimeout } from "@/lib/sync/fetch-timeout"
import { recordStep, withGroup } from "@/lib/history/history"
import { recordTakeAdded, type PieceStretch, type TakeRemoveData } from "@/lib/history/take-steps"
import { emitCellAudioAttach, emitCellAudioEven, emitCellAudioGain, emitCellAudioMeasure, emitCellAudioPlace, emitCellAudioRemove } from "@/lib/sync/events-emit"
import { loudnessClient } from "@/lib/audio/loudness-client"
import type { AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"
import type { VersionChanges } from "@/lib/sync/outbox-types"
import type { GainPoint } from "@/lib/audio/volume-line"

/** One line the new version goes on, and how it sits there. */
export interface VersionPlacement {
  fileId: string
  cellId: string
  /** The take it replaces on that line. */
  fromAudioId: string
  slot: string
  /** AQU-2494 (review, Nov 9): the voice an AI take was made with — on an
   *  added track its only mark — so the new version is still marked AI. */
  voiceId?: string | null
  label: string | null
  /** Its kept part in the NEW recording, ms; null = the edge. */
  trimStartMs: number | null
  trimEndMs: number | null
  targetOffsetMs: number | null
  recordingsOffsetMs: number | null
  /** The take that plays in that slot now (the step gives it back on Undo). */
  selectedBefore: string | null
  /**
   * Q6: one piece of a split take. The new version joins the same take as a
   * piece (`pieceOf` = the take's first piece) in the old piece's place, and
   * the old piece goes — so the other pieces keep playing, untouched, with
   * their approvals.
   */
  pieceOf?: string | null
  /** AQU-2493 (review, Nov 9): with `pieceOf`, the take's other live pieces,
   *  so Undo of the save knows they were there before it. */
  otherPieces?: readonly string[]
  /** AQU-2266: with `pieceOf`, the LangQuest card's place in its version, so
   *  the new piece plays in its turn before the next read says so. */
  cardTs?: number
  /** Its volume and fades (AQU-2327), carried over to the new take.
   *  AQU-2668: and its volume line, on the NEW recording's clock (the
   *  caller carries it through the edits: `lineThroughEdits`). */
  level?: { gainDb: number | null; fadeInMs: number | null; fadeOutMs: number | null; gainPoints?: GainPoint[] | null }
  /** AQU-2664: the loudness the take it replaces is evened out to, carried
   *  over (its own volume above reads relative to it). */
  evenTargetLufs?: number | null
  /** AQU-2492 (review, Nov 9), finding 8: who had approved the take it
   *  replaces, for the step that removes it ("over"). */
  approvedBy?: readonly string[]
  /** AQU-2492 (review, round 2): the stretch of its recording the take it
   *  replaces plays, for the step's Undo and Redo (`PieceStretch`). */
  replacedStretch?: PieceStretch
}

export interface SaveVersionArgs {
  projectId: string
  samples: Float32Array
  rate: number
  placements: readonly VersionPlacement[]
  author: string
  targetLang?: string
  getSyncToken: SyncTokenFetcher
  /** The step's file and name (the file the Station's take lives in). */
  where: { fileId: string; fileName?: string | null }
  /** What the version changed and the lines it goes on, for its History row
   *  (board 40b: "Version 2 saved: a part deleted, audio inserted · used on
   *  line 331"). Rides on each line's attach. */
  changes?: VersionChanges
  /** "over": the take each line had is removed in the same step (Save);
   *  "new" (the default): it is kept (Save as new version). */
  mode?: "over" | "new"
  /** AQU-2836: the Station's Cancel, while the recording uploads. */
  signal?: AbortSignal
}

/**
 * AQU-2836 (review top 10 #8): the upload gives up only when nothing moves for
 * 30 s (or after 10 minutes in all), instead of spinning "Saving…" forever on
 * a stalled hotspot, and is tried again after 2 and then 5 seconds (it was
 * 200 and 800 ms, gone before a dropped link could come back). Its stall
 * clock runs on bytes sent (the request helper sends it with progress).
 */
const SAVE_UPLOAD_LIMITS = { stallMs: 30_000, totalMs: 10 * 60_000 } as const
const SAVE_RETRY_DELAYS_MS = [2_000, 5_000] as const
const saveUploadFetch: typeof fetch = (input, init) =>
  fetchWithTimeout(String(input instanceof Request ? input.url : input), init ?? {}, SAVE_UPLOAD_LIMITS)

export interface SavedVersion {
  /** The new take's id on each line, in `placements` order. */
  audioIds: string[]
  url: string
  durationMs: number
}

export async function saveStationVersion(args: SaveVersionArgs): Promise<SavedVersion> {
  const first = args.placements[0]
  if (!first) throw new Error("Nothing to save")
  const blob = encodeWavPcm16(args.samples, args.rate)
  const durationMs = Math.round((args.samples.length / args.rate) * 1000)
  // One stored object; on a line other than the first, a take of its own.
  const baseId = buildAudioId(first.cellId)
  await audioCachePutBlob(baseId, "wav", blob)
  const up = await uploadCellAudio({
    projectId: args.projectId,
    fileId: first.fileId,
    audioId: baseId,
    ext: "wav",
    blob,
    getSyncToken: args.getSyncToken,
    fetchFn: saveUploadFetch,
    retryDelaysMs: SAVE_RETRY_DELAYS_MS,
    ...(args.signal ? { signal: args.signal } : {}),
  })
  // Cancel pressed as the upload finished: nothing is attached, and the
  // upload goes too, as when the attach fails below.
  if (args.signal?.aborted) {
    void deleteCellAudio({ projectId: args.projectId, fileId: first.fileId, audioId: up.audioId, ext: up.ext, getSyncToken: args.getSyncToken })
    throw new Error("audio upload cancelled")
  }
  const url = up.url
  const objectId = `${up.audioId}.${up.ext}`
  const lane = args.targetLang ? { targetLang: args.targetLang } : {}
  const over = args.mode === "over"
  const changes = args.changes ? { ...args.changes, ...(over ? { over: true } : {}) } : over ? { kinds: [], usedOn: args.placements.map((p) => p.cellId), over: true } : null
  const ids: string[] = []
  let attached = 0
  // AQU-2664: what each line's new take looks like on the page, for the
  // reading's overlay once it is measured (after the save).
  const born: Array<{ p: VersionPlacement; audioId: string; out: AudioAttachmentOut }> = []
  try {
    await withGroup(
      // Its name in Undo, the toast and History: what this Save did.
      { labelKey: over ? "editor.history.stepStationSaveOver" : "editor.history.stepStationVersion", fileId: args.where.fileId, fileName: args.where.fileName ?? null },
      async () => {
        for (const p of args.placements) {
          const audioId = p === first ? objectId : `${buildAudioId(p.cellId)}.${up.ext}`
          ids.push(audioId)
          const eventId = await emitCellAudioAttach({
            projectId: args.projectId,
            fileId: p.fileId,
            cellId: p.cellId,
            audioId,
            url,
            slot: p.slot,
            mimeType: "audio/wav",
            ...(p.voiceId ? { voiceId: p.voiceId } : {}),
            referenceAudioId: p.fromAudioId,
            durationMs,
            ...(p.label ? { label: p.label } : {}),
            ...(p.trimStartMs != null ? { trimStartMs: p.trimStartMs } : {}),
            ...(p.trimEndMs != null ? { trimEndMs: p.trimEndMs } : {}),
            ...(p.pieceOf ? { pieceOf: p.pieceOf } : {}),
            ...(changes ? { versionChanges: changes } : {}),
            ...lane,
            author: args.author,
          })
          attached += 1
          const lvl = p.level
          if (lvl && (lvl.gainDb != null || lvl.fadeInMs != null || lvl.fadeOutMs != null || lvl.gainPoints?.length)) {
            await emitCellAudioGain({ projectId: args.projectId, fileId: p.fileId, cellId: p.cellId, audioId, ...lvl, ...lane, author: args.author })
          }
          if (p.evenTargetLufs != null) {
            await emitCellAudioEven({ projectId: args.projectId, fileId: p.fileId, cellId: p.cellId, audioId, evenTargetLufs: p.evenTargetLufs, ...lane, author: args.author })
          }
          // AQU-2267: both places, so neither timing moves.
          const placeP =
            p.targetOffsetMs != null || p.recordingsOffsetMs != null
              ? emitCellAudioPlace({
                  projectId: args.projectId,
                  fileId: p.fileId,
                  cellId: p.cellId,
                  audioId,
                  targetOffsetMs: p.targetOffsetMs,
                  recordingsOffsetMs: p.recordingsOffsetMs,
                  ...lane,
                  author: args.author,
                })
              : null
          const out: AudioAttachmentOut = {
            audioId,
            url,
            slot: p.slot,
            mimeType: "audio/wav",
            voiceId: p.voiceId ?? null,
            referenceAudioId: p.fromAudioId,
            durationMs,
            trimStartMs: p.trimStartMs,
            trimEndMs: p.trimEndMs,
            targetOffsetMs: p.targetOffsetMs,
            recordingsOffsetMs: p.recordingsOffsetMs,
            ...(p.label ? { label: p.label } : {}),
            ...(p.pieceOf ? { pieceOf: p.pieceOf } : {}),
            ...(p.cardTs != null ? { cardTs: p.cardTs } : {}),
            ...(p.level?.gainDb != null ? { gainDb: p.level.gainDb } : {}),
            ...(p.level?.fadeInMs != null ? { fadeInMs: p.level.fadeInMs } : {}),
            ...(p.level?.fadeOutMs != null ? { fadeOutMs: p.level.fadeOutMs } : {}),
            ...(p.level?.gainPoints?.length ? { gainPoints: p.level.gainPoints } : {}),
            ...(p.evenTargetLufs != null ? { evenTargetLufs: p.evenTargetLufs } : {}),
          }
          born.push({ p, audioId, out })
          injectOptimisticAudioAttachment(
            p.fileId,
            p.cellId,
            out,
            placeP ?? eventId,
          )
          recordTakeAdded(
            "station",
            {
              cellId: p.cellId,
              audioId,
              slot: p.slot,
              selectedBefore: p.selectedBefore,
              // AQU-2493 (review, Nov 9): a piece saved in place joins the
              // pieces already there (the one it replaces comes back on Undo
              // before this step runs), so its Undo doesn't read them as a
              // change made since and leave both pieces on the line.
              ...(p.pieceOf ? { joined: [p.fromAudioId, ...(p.otherPieces ?? [])] } : {}),
              // AQU-2492 (review, round 2): a new piece stands for the stretch
              // of the piece it replaces, which its Redo takes away again.
              // AQU-2541: `replaces` on every Save over a piece, so its Undo and
              // Redo hold the two halves together (take-steps.ts, `together`).
              ...(p.pieceOf ? { replaces: p.fromAudioId } : {}),
              ...(p.pieceOf && p.replacedStretch
                ? { stretches: { [audioId]: { ...p.replacedStretch, pieceOf: p.pieceOf } } }
                : {}),
            },
            { fileId: p.fileId },
          )
          if (p.pieceOf || over) {
            // The take (or piece) it replaces goes, in the same step; Undo
            // brings it back.
            await emitCellAudioRemove({ projectId: args.projectId, fileId: p.fileId, cellId: p.cellId, audioId: p.fromAudioId, ...lane, author: args.author })
            recordStep<TakeRemoveData>({
              kind: "take.remove",
              data: {
                cellId: p.cellId, audioId: p.fromAudioId, slot: p.slot, wasSelected: true, selectedBefore: p.selectedBefore,
                ...(p.approvedBy ? { approvedBy: { [p.fromAudioId]: [...p.approvedBy] } } : {}),
                // AQU-2492 (review, round 2): and where it sat in its take.
                ...(p.replacedStretch ? { stretches: { [p.fromAudioId]: p.replacedStretch } } : {}),
                // AQU-2492 (review, Nov 9), finding 4: its Undo never hands
                // the slot back to the new version, which the same Undo removes.
                replacedBy: audioId,
              },
              labelKey: "editor.history.stepDeleteTake",
              fileId: p.fileId,
            })
          }
        }
      },
      // AQU-2541: on each line saved over a piece, the two halves are undone
      // and redone together or not at all (take-steps.ts, `together`).
      { alwaysGroup: over || args.placements.length > 1 || args.placements.some((p) => p.pieceOf) },
    )
  } catch (err) {
    // Nothing reached the outbox: the upload goes too. Once one line has it,
    // the recording is in use and stays.
    if (attached === 0) {
      void deleteCellAudio({ projectId: args.projectId, fileId: first.fileId, audioId: up.audioId, ext: up.ext, getSyncToken: args.getSyncToken })
    }
    throw err
  }
  for (const fileId of new Set(args.placements.map((p) => p.fileId))) notifyAudioAttachmentsChanged(fileId)
  void measureVersion(args, born, durationMs, lane)
  return { audioIds: ids, url, durationMs }
}

/**
 * AQU-2664: measure each line's new take over the part it plays — AFTER the
 * save, never holding it up, off the page in the loudness worker (else on the
 * page in yielding chunks) — store it, and show it on the page at once. A
 * failure leaves the take unmeasured: it plays at its own volume until Even
 * out measures it (the fallback).
 */
async function measureVersion(
  args: SaveVersionArgs,
  born: ReadonlyArray<{ p: VersionPlacement; audioId: string; out: AudioAttachmentOut }>,
  durationMs: number,
  lane: { targetLang?: string },
): Promise<void> {
  for (const { p, audioId, out } of born) {
    try {
      const a = Math.max(0, Math.round(((p.trimStartMs ?? 0) / 1000) * args.rate))
      const b = p.trimEndMs != null ? Math.min(args.samples.length, Math.round((p.trimEndMs / 1000) * args.rate)) : args.samples.length
      // A copy: the worker takes (transfers) what it measures.
      const r = await loudnessClient().measure([args.samples.slice(a, Math.max(a, b))], args.rate)
      const reading = { loudnessLufs: r.integratedLufs, truePeakDb: r.truePeakDb, loudnessFromMs: p.trimStartMs ?? 0, loudnessToMs: p.trimEndMs }
      const ev = emitCellAudioMeasure({ projectId: args.projectId, fileId: p.fileId, cellId: p.cellId, audioId, durationMs, loudness: reading, ...lane, author: args.author })
      injectOptimisticAudioTrim(p.fileId, p.cellId, { ...out, ...reading }, ev, ["loudnessLufs", "truePeakDb", "loudnessFromMs", "loudnessToMs"])
      await ev
    } catch {
      // The fallback: unmeasured, it plays at its own volume.
    }
  }
  for (const fileId of new Set(born.map((b) => b.p.fileId))) notifyAudioAttachmentsChanged(fileId)
}
