// AQU-981: "Join into one recording" — a take in pieces becomes one new take
// of those pieces, in order. The pieces stay in the take list; the joined
// take is the one that plays (an ordinary attach selects it, exactly as
// recording a new take does).
//
// Two paths, one outcome:
//   - The pieces tile their recording end to end (a recording uploaded in parts
//     and cut at the joins, or a take cut and never trimmed): the joined
//     version IS that recording, so the new take is the same bytes under its
//     own id — nothing is decoded or uploaded.
//   - Otherwise (pieces trimmed, or from different recordings): each piece's
//     audible part is decoded, the parts are joined, and the result is
//     uploaded as a WAV.
//
// AQU-2668 (Sam, Nov 19): the joined take's VOLUME is its pieces' volume
// lines stitched together on its own clock (`joinedLevelOf`), with a 10 ms
// ramp at each seam where the levels differ, so there's no click. This
// replaces question 49's "the first piece's volume wins". A cut's two pieces,
// unchanged since, join back into exactly the line the cut split.

import type { FrontierSession } from "@/lib/frontier/types"
import type { CellData } from "@/hooks/useCells"
import { buildAudioId, parseFrontierAudioUrl, uploadCellAudio } from "@/lib/audio/upload"
import { getTakeBytes } from "@/lib/audio/take-bytes"
import { fitsDecodeBudget, sniffAudioShape, typicalBitsPerSecond } from "@/lib/audio/decode-budget"
import { t } from "@/lib/i18n/standalone"
import { attachUploadedTake } from "@/lib/audio/attach-file"
import { keptTakePlace, type TakePlace } from "@/lib/audio/new-take-place"
import { targetChipGeom, targetOffsetMsFor } from "@/lib/timeline/lane-timing"
import { audioSyncTokenFetcherForSession } from "@/lib/audio/sync-token-fetcher"
import { notifyAudioAttachmentsChanged } from "@/lib/audio/audio-attachments-bus"
import { recordTakeAdded, type TakeLevel } from "@/lib/history/take-steps"
import { stitchLines, type GainPoint } from "@/lib/audio/volume-line"
import { assertTakeOrderKnown } from "@/lib/audio/take-parts"
import { LocalizedError } from "@/lib/errors/localized-error"

export interface JoinPiece {
  audioId: string
  url: string
  trimStartMs?: number | null
  trimEndMs?: number | null
  durationMs?: number | null
  mimeType?: string | null
  /** AQU-2266: what says where a LangQuest card plays (piece-order.ts). */
  pieceOf?: string | null
  referenceAudioId?: string | null
  cardTs?: number
  /** AQU-2491 (review, Nov 9): its own places, which the joined take keeps. */
  targetOffsetMs?: number | null
  recordingsOffsetMs?: number | null
  /** AQU-2668: its volume (a line, or flat) and fades, which the joined take
   *  stitches (`joinedLevelOf`). This replaces AQU-2494's "the level undoing
   *  the cut would give it" (`levelBeforeCut`): a cut's two pieces, unchanged
   *  since, still join back into exactly that level, and a piece changed
   *  since keeps its change in the joined take. */
  gainDb?: number | null
  gainPoints?: readonly GainPoint[] | null
  fadeInMs?: number | null
  fadeOutMs?: number | null
}

/** One piece's level, and where its stretch [fromMs, toMs] of its recording
 *  lands on the joined take's clock (`atMs`). */
export interface JoinedPart {
  gainDb?: number | null
  gainPoints?: readonly GainPoint[] | null
  fadeInMs?: number | null
  fadeOutMs?: number | null
  fromMs: number
  toMs: number
  atMs: number
}

/**
 * AQU-2668: the joined take's level. Its volume: the pieces' lines (or flat
 * volumes) stitched, with a ramp at each seam where they differ
 * (`stitchLines`); one level throughout is a flat volume and no line. Its
 * fades are unchanged: the first piece's fade in and the last fade out (the
 * piece nearest the end that holds one — a cut on this server leaves the
 * take's fade out on its first piece).
 */
export function joinedLevelOf(parts: readonly JoinedPart[]): TakeLevel {
  const stitched = stitchLines(parts.map((p) => ({ points: p.gainPoints, flatDb: p.gainDb ?? 0, fromMs: p.fromMs, toMs: p.toMs, atMs: p.atMs })))
  const fadeOutMs = [...parts].reverse().find((p) => p.fadeOutMs != null)?.fadeOutMs ?? null
  return {
    gainDb: stitched.flatDb === 0 ? null : stitched.flatDb,
    fadeInMs: parts[0]?.fadeInMs ?? null,
    fadeOutMs,
    gainPoints: stitched.points,
  }
}

const levelOfPiece = (p: JoinPiece) => ({ gainDb: p.gainDb, gainPoints: p.gainPoints, fadeInMs: p.fadeInMs, fadeOutMs: p.fadeOutMs })

/** Within this many ms, two edges are the same place (rounding at the cut). */
const EDGE_MS = 2

/**
 * When the pieces cover their one recording from its start to its end with
 * nothing left out, the joined take is that recording: its url. Null otherwise.
 */
export function wholeRecordingOf(pieces: readonly JoinPiece[]): string | null {
  if (pieces.length === 0) return null
  const url = pieces[0].url
  if (pieces.some((p) => p.url !== url)) return null
  const ordered = [...pieces].sort((a, b) => (a.trimStartMs ?? 0) - (b.trimStartMs ?? 0))
  if ((ordered[0].trimStartMs ?? 0) > EDGE_MS) return null
  for (let i = 0; i < ordered.length - 1; i++) {
    const end = ordered[i].trimEndMs
    const nextStart = ordered[i + 1].trimStartMs ?? 0
    if (end == null || Math.abs(end - nextStart) > EDGE_MS) return null
  }
  const last = ordered[ordered.length - 1]
  const duration = last.durationMs ?? null
  if (last.trimEndMs != null && (duration == null || Math.abs(last.trimEndMs - duration) > EDGE_MS)) return null
  return url
}

/**
 * AQU-2491 (merge review, Nov 13): WHERE THE JOINED TAKE SITS. One rule: its
 * clip starts where its first piece's SOUND started, in each timing.
 *
 * The decoded join leaves the first piece's head trim out (`droppedHeadMs`;
 * the whole recording keeps it, and drops nothing). So: take what the piece
 * reads in each timing now, and move each place that marks a clip's start by
 * the head the join dropped. Two facts about what is stored decide which:
 *   1. A place following the source, and a layer's place following the
 *      recordings, mark the clip's start. A main or voice take's place
 *      following the recordings marks its sound (a head trim tightens the
 *      line there), so it stays.
 *   2. A take with no place of its own reads the next one down: following the
 *      source, its line's (on a line with no times, its slot's start);
 *      following the recordings, its place following the source (on the main
 *      track or a voice track, as its line's start when it is before it).
 * The new clip has no head left to hide, so it never starts before 0:00
 * (`targetOffsetMsFor`; AQU-2495). Dropping nothing keeps the piece's places
 * as they are: no place stays no place.
 */
export function joinedTakePlace(
  line: CellData,
  first: JoinPiece,
  droppedHeadMs: number,
  onLayer: boolean,
): TakePlace | null {
  const dropMs = Math.max(0, Math.round(droppedHeadMs))
  if (dropMs === 0) return keptTakePlace(first)
  const timed = typeof line.startTime === "number" && Number.isFinite(line.startTime)
  const lineStartSec = timed ? line.startTime! : 0
  // What the piece reads now, following the source…
  const lineGeom = first.targetOffsetMs == null && timed ? targetChipGeom(line, undefined) : null
  const sourceMs = first.targetOffsetMs ?? (lineGeom ? Math.round((lineGeom.anchor - lineStartSec) * 1000) : 0)
  // …and following the recordings.
  const recordingsMs = first.recordingsOffsetMs ?? (onLayer ? sourceMs : Math.max(0, sourceMs))
  return {
    targetOffsetMs: targetOffsetMsFor(line, lineStartSec + (sourceMs + dropMs) / 1000),
    recordingsOffsetMs: onLayer ? recordingsMs + dropMs : recordingsMs,
  }
}

export interface JoinPiecesArgs {
  session: FrontierSession | null
  projectId: string
  fileId: string
  cellId: string
  /** Every live piece of the take, in clip order. */
  pieces: readonly JoinPiece[]
  /** The line the take is on (the cell holding it), which the joined take is
   *  placed against (`joinedTakePlace`). */
  line: CellData
  /** The take is on a track made a layer (music, effects): following the
   *  recordings its clip is placed as following the source. */
  onLayer: boolean
  slot: string
  targetLang?: string
  username: string
  /** The new take's name. Sam, Oct 29: "Take N", the way the recorder names a
   *  new take — the caller works it out with `nextTakeLabel` over the line's
   *  takes on this track. */
  label?: string
  /** AQU-2492 (review, Nov 9): record an Undo step for the joined take,
   *  naming the take that played in its slot before (the take in pieces). */
  history?: { selectedBefore: string | null }
}

/**
 * The joined take is an added take: Undo takes it away and plays the pieces
 * again. AQU-2492 (review, Nov 9), finding 15: recorded as the join STARTS,
 * waiting on it (`landed`), so ⌘Z pressed while it decodes and uploads waits
 * for it and undoes the join, never an older step. A failed join drops it.
 */
function recordJoined(args: JoinPiecesArgs, audioId: string): (ok: boolean) => void {
  if (!args.history) return () => {}
  let landed: (ok: boolean) => void = () => {}
  const pending = new Promise<boolean>((resolve) => { landed = resolve })
  recordTakeAdded(
    "join",
    { cellId: args.cellId, audioId, slot: args.slot, selectedBefore: args.history.selectedBefore },
    { fileId: args.fileId },
    { pending },
  )
  return landed
}

async function bytesOf(url: string, args: JoinPiecesArgs, getSyncToken: ReturnType<typeof audioSyncTokenFetcherForSession>): Promise<Uint8Array> {
  const parsed = parseFrontierAudioUrl(url)
  if (!parsed) throw new Error("this piece's audio can't be read")
  // AQU-2835: the one take reader (cache, network with a stall limit, cache).
  return getTakeBytes({ projectId: args.projectId, fileId: args.fileId, audioId: parsed.audioId, ext: parsed.ext, getSyncToken })
}

/** Join the pieces into one new take. Returns the new take's id. */
export async function joinTakePieces(args: JoinPiecesArgs): Promise<string> {
  if (!navigator.onLine) throw new Error(t("audio.recordingModal.offlineMessage"))
  if (!args.session?.jwt) throw new Error(t("audio.attach.signInToJoin"))
  if (args.pieces.length < 2) throw new Error("there is nothing to join")
  assertTakeOrderKnown(args.pieces)
  const getSyncToken = audioSyncTokenFetcherForSession(args.session)
  const common = {
    projectId: args.projectId,
    fileId: args.fileId,
    cellId: args.cellId,
    slot: args.slot,
    username: args.username,
    label: args.label,
    surface: "recording-tab" as const,
    ...(args.targetLang ? { targetLang: args.targetLang } : {}),
  }

  const whole = wholeRecordingOf(args.pieces)
  // AQU-2491 (review, Nov 9): made from the pieces, it is placed by their place
  // (the first piece's) rather than reading one an older recording left on the
  // line. Merge review, Nov 13: where that piece's SOUND was — the decoded
  // join leaves its head trim out, the whole recording keeps it.
  const place = joinedTakePlace(args.line, args.pieces[0], whole ? 0 : (args.pieces[0].trimStartMs ?? 0), args.onLayer)
  // AQU-2492 (review, Nov 9), finding 15: the joined take's id, minted before
  // any work, so its Undo step can be recorded as the join starts.
  const baseId = buildAudioId(args.cellId)
  const ext = whole ? (parseFrontierAudioUrl(whole)?.ext ?? "wav") : "wav"
  const audioId = `${baseId}.${ext}`
  const landed = recordJoined(args, audioId)
  try {
    await joinAs(args, getSyncToken, { ...common, place }, whole, baseId, audioId)
  } catch (e) {
    landed(false)
    throw e
  }
  notifyAudioAttachmentsChanged(args.fileId)
  landed(true)
  return audioId
}

async function joinAs(
  args: JoinPiecesArgs,
  getSyncToken: ReturnType<typeof audioSyncTokenFetcherForSession>,
  common: Omit<Parameters<typeof attachUploadedTake>[0], "audioId" | "url" | "mimeType" | "durationMs">,
  whole: string | null,
  baseId: string,
  audioId: string,
): Promise<void> {
  if (whole) {
    const last = [...args.pieces].sort((a, b) => (b.trimEndMs ?? Infinity) - (a.trimEndMs ?? Infinity))[0]
    const durationMs = last.durationMs ?? last.trimEndMs ?? undefined
    // AQU-2668: the same recording, so each piece's line stays where it is.
    const level = joinedLevelOf(args.pieces.map((p) => {
      const fromMs = p.trimStartMs ?? 0
      const toMs = p.trimEndMs ?? p.durationMs ?? durationMs ?? fromMs
      return { ...levelOfPiece(p), fromMs, toMs, atMs: fromMs }
    }))
    await attachUploadedTake({
      ...common,
      audioId,
      url: whole,
      mimeType: args.pieces[0].mimeType ?? undefined,
      durationMs,
      level,
    })
    return
  }

  const { decodeToMono48k, concatPcm, TARGET_RATE } = await import("@/lib/audio/decode-mono")
  const { encodeWavPcm16 } = await import("@/lib/audio/wav-encode")
  const decoded = new Map<string, Float32Array>()
  const parts: Float32Array[] = []
  // AQU-2668: where each piece's sound lands in the joined recording.
  const levelParts: JoinedPart[] = []
  let atMs = 0
  for (const piece of args.pieces) {
    let pcm = decoded.get(piece.url)
    if (!pcm) {
      const bytes = await bytesOf(piece.url, args, getSyncToken)
      // AQU-2835: refused, plainly, when the decode won't fit this device's
      // memory (decode-budget.ts); before, Join decoded with no limit.
      const shape = sniffAudioShape(bytes)
      const seconds = piece.durationMs != null && piece.durationMs > 0 ? piece.durationMs / 1000 : (shape?.seconds ?? null)
      if (!fitsDecodeBudget({ seconds, rate: TARGET_RATE, channels: shape?.channels ?? null, compressedBytes: bytes.length, bitsPerSecond: typicalBitsPerSecond(bytes) })) {
        throw new LocalizedError(t("editor.join.tooLong"))
      }
      pcm = await decodeToMono48k(bytes)
      decoded.set(piece.url, pcm)
    }
    const from = Math.max(0, Math.round(((piece.trimStartMs ?? 0) / 1000) * TARGET_RATE))
    const to = piece.trimEndMs != null ? Math.min(pcm.length, Math.round((piece.trimEndMs / 1000) * TARGET_RATE)) : pcm.length
    if (to > from) {
      parts.push(pcm.subarray(from, to))
      const fromMs = (from / TARGET_RATE) * 1000
      const lenMs = ((to - from) / TARGET_RATE) * 1000
      levelParts.push({ ...levelOfPiece(piece), fromMs, toMs: fromMs + lenMs, atMs })
      atMs += lenMs
    }
  }
  const joined = concatPcm(parts)
  const blob = encodeWavPcm16(joined, TARGET_RATE)
  const result = await uploadCellAudio({ projectId: args.projectId, fileId: args.fileId, audioId: baseId, ext: "wav", blob, getSyncToken })
  await attachUploadedTake({
    ...common,
    // The id the step names: the upload stores the bytes under it.
    audioId,
    url: result.url,
    mimeType: "audio/wav",
    durationMs: Math.round((joined.length / TARGET_RATE) * 1000),
    level: joinedLevelOf(levelParts),
  })
}
