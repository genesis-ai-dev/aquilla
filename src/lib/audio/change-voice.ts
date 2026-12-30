// AQU-1109 "Change voice": re-voice a cell's EXISTING take into a library
// voice's timbre (voice forge RVC — a character voice or a trained custom
// voice), or into an ElevenLabs voice (speech-to-speech with the user's own
// key, AQU-2299). Never synthesizes from text — the words, timing and performance of
// the take are kept; only who it sounds like changes.
//
// Mirrors denoise-take: the result is a NEW take in the SAME slot as the take
// it came from, selected on attach; the source take stays in the strip and is
// linked from the new one's `referenceAudioId` (the take lineage field on the
// attachment — not a voice clip).
//
// The worker names a converted clip `vc-<fingerprint>-audio-<cellId>-…`
// (sync-worker/src/voice-convert.ts `convertedAudioId`). The fingerprint is the
// library voice it was made with, so a re-run can tell a take converted into
// this voice from one converted into another without a schema change. Ids
// minted by the retired short-clip converter carry a `-q<steps>-` segment after
// the fingerprint; they still parse as voice-changed takes.

import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { FrontierSession } from "@/lib/frontier/types"
import type { Voice } from "@/lib/parsers/types"
import { GENERATED_VOICE_SLOT, RECORDING_SLOT } from "@/lib/timeline/track-slots"
import { pieceGroupOf, slotSelections, type AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"
import { inTakeOrder, isCardTake } from "@/lib/sync/piece-order"
import {
  afterCellAudioAttach, cellAudioAttachEvent, emitCellAudioAttach, emitCellAudioEven, emitCellAudioGain, enqueueEvents,
} from "@/lib/sync/events-emit"
import { playingInSlot, recordTakeAdded } from "@/lib/history/take-steps"
import { probeDurationMsSafe } from "@/lib/import"
import { injectOptimisticAudioAttachment, notifyAudioAttachmentsChanged } from "./audio-attachments-bus"
import { keptTakePlace, placeNewTake, placedFields } from "./new-take-place"
import { audioCachePutBlob } from "./bytes-cache"
import { audioSyncTokenFetcherForSession } from "./sync-token-fetcher"
import { setTtsStatus, ttsStatusKey } from "./tts"
import { SIGN_IN_TO_CHANGE_VOICE } from "./tts-engine-error"
import { deleteCellAudio, fetchCellAudio, audioIdSeededWith, parseFrontierAudioUrl } from "./upload"
import { newPieceAudioId } from "./cut-take"
import { assertTakeOrderKnown } from "./take-parts"
import { convertToLibraryVoice, type ConvertToLibraryVoiceResult } from "./voice-clone"
import { convertElevenLabsSpeech } from "@/lib/sync/elevenlabs"
import { followTakes, putBackChoice, type FollowedTakes, type LiveLine } from "./live-line"
import { isStopped, type PacedStop } from "./elevenlabs/pacing"
import { elevenLabsConversionKey, elevenLabsSettingsOf, isElevenLabsVoice, ELEVENLABS_STS_MODEL } from "./elevenlabs/settings"

const VOICE_CHANGED_PREFIX = "vc-"

/**
 * FNV-1a (32-bit) of a conversion key, as 8 hex chars. Mirrors
 * `voiceReferenceFingerprint` in sync-worker/src/voice-convert.ts, which stamps
 * it into the converted clip's id. Change both or neither.
 */
export function voiceReferenceFingerprint(key: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, "0")
}

/**
 * What a voice's conversions are pinned to: a library voice's model id, or an
 * ElevenLabs voice id (both namespaced). Null when the voice can't convert —
 * only character voices, trained voices and ElevenLabs voices can. Mirrors
 * `libraryVoiceKey` in sync-worker/src/voice-convert.ts and
 * `elevenLabsVoiceKey` in sync-worker/src/elevenlabs.ts.
 */
export function voiceConversionKey(voice: Voice): string | null {
  if (voice.libraryVoiceId) return `library:${voice.libraryVoiceId}`
  if (isElevenLabsVoice(voice) && voice.elevenLabs) return elevenLabsConversionKey(voice.elevenLabs.voiceId)
  return null
}

/** True when an audioId names a Change voice conversion. */
export function isVoiceChangedAudioId(audioId: string): boolean {
  return audioId.startsWith(VOICE_CHANGED_PREFIX)
}

/** True when `audioId` was converted with exactly this conversion key. */
export function voiceChangedWithReference(audioId: string, key: string): boolean {
  return audioId.startsWith(`${VOICE_CHANGED_PREFIX}${voiceReferenceFingerprint(key)}-`)
}

export interface ChangeVoiceTake {
  audioId: string
  slot: string
  attachment: CodexCellAttachment
}

function isImportedSourceClip(cell: CellData, audioId: string, att: CodexCellAttachment): boolean {
  if (att.role === "source") return true
  // A stub without `role`: a media cell's recording that isn't seeded with
  // the cell id is the shared programme clip (SUB-29).
  return cell.medium === "media" && audioId === cell.selectedAudioId && !audioIdSeededWith(audioId, cell.id)
}

/**
 * The take Change voice acts on: the cell's playable take (recording first,
 * then generated voice — the order the voice panel plays them in), never the
 * imported programme clip, whose object is the whole file's audio.
 *
 * AQU-2499 (review, Nov 9): with `audioId`, the take the person picked (a take
 * on an added track, or the one open in the Station) rather than the main
 * track's. A piece of the take playing in its track stands for that take, as
 * on the main track: the whole take, whichever piece was right-clicked.
 */
export function changeVoiceSourceTake(cell: CellData, audioId?: string): ChangeVoiceTake | null {
  if (audioId) return pickedTake(cell, audioId)
  for (const audioId of [cell.selectedAudioId, cell.selectedGeneratedVoiceAudioId]) {
    if (!audioId) continue
    const att = cell.attachments?.[audioId]
    if (!att || att.isDeleted) continue
    if (isImportedSourceClip(cell, audioId, att)) continue
    const slot = att.slot ?? (audioId === cell.selectedAudioId ? RECORDING_SLOT : GENERATED_VOICE_SLOT)
    return { audioId, slot, attachment: att }
  }
  return null
}

function pickedTake(cell: CellData, audioId: string): ChangeVoiceTake | null {
  const att = cell.attachments?.[audioId]
  if (!att || att.isDeleted || isImportedSourceClip(cell, audioId, att)) return null
  const slot = att.slot ?? (audioId === cell.selectedGeneratedVoiceAudioId ? GENERATED_VOICE_SLOT : RECORDING_SLOT)
  const playing = slotSelections({
    selectedBySlot: cell.selectedBySlot,
    selectedAudioId: cell.selectedAudioId ?? null,
    selectedGeneratedVoiceAudioId: cell.selectedGeneratedVoiceAudioId ?? null,
  })[slot]
  const playingAtt = playing ? cell.attachments?.[playing] : undefined
  if (playing && playingAtt && !playingAtt.isDeleted && pieceGroupOf(playingAtt, playing) === pieceGroupOf(att, audioId)) {
    return { audioId: playing, slot, attachment: playingAtt }
  }
  return { audioId, slot, attachment: att }
}

/**
 * Where a fresh Generate should land so it becomes the take you hear when the
 * one playing is a Change voice result.
 *
 * A converted take stays selected in the slot it was made in. Generate normally
 * writes the other slot (`generatedVoice`), and playback prefers a recording,
 * so the new synthesis never sounds and never becomes the circled take. Landing
 * it in the converted take's own slot selects it there and leaves the
 * conversion in the list underneath. A real recording is left alone — it is
 * meant to keep sounding over a generated voice.
 */
export function generateSlotOverVoiceChange(cell: CellData): string | undefined {
  const playing = changeVoiceSourceTake(cell)
  if (!playing || !isVoiceChangedAudioId(playing.audioId)) return undefined
  return playing.slot
}

/**
 * Walk back through earlier conversions to the take a person recorded,
 * imported or generated. Re-converting a conversion compounds artifacts, so a
 * re-run into another voice always starts from the original. Stops at
 * the last take still present when the chain is broken.
 */
export function originalTakeId(
  attachments: Record<string, CodexCellAttachment> | undefined,
  audioId: string,
): string {
  let current = audioId
  for (let hops = 0; hops < 32 && isVoiceChangedAudioId(current); hops++) {
    const parent = attachments?.[current]?.referenceAudioId
    if (!parent || !attachments?.[parent] || attachments[parent].isDeleted) break
    current = parent
  }
  return current
}

/**
 * AQU-2499 (review, Nov 9): which lines hold a take of each stored recording,
 * by the `frontier-audio://` url the worker reads it from. Built once for a
 * file and handed to `recordingSharedBy`. Lines, not takes: the pieces of a
 * cut take all sit on one line, so they count once.
 */
export type RecordingLines = ReadonlyMap<string, ReadonlySet<string>>

type HeldTake = { url: string; isDeleted?: boolean; role?: string | null }

export function recordingLinesOf(
  lines: Iterable<readonly [lineId: string, line: { attachments?: Record<string, HeldTake> | null } | undefined]>,
): RecordingLines {
  const out = new Map<string, Set<string>>()
  for (const [lineId, line] of lines) {
    for (const att of Object.values(line?.attachments ?? {})) {
      if (att.isDeleted || att.role === "source" || !parseFrontierAudioUrl(att.url)) continue
      const held = out.get(att.url) ?? new Set<string>()
      held.add(lineId)
      out.set(att.url, held)
    }
  }
  return out
}

/**
 * AQU-2499 (review, Nov 9): how many lines hold the stored recording Change
 * voice would convert for this take, this line included; 0 with no take.
 *
 * The worker converts the WHOLE recording a take plays. On one line that is
 * right: a whole take, or the pieces of a cut take, which are one line's
 * recording (1). Above 1 the recording is shared by several lines — a chapter
 * uploaded as one file and put on each verse, a Station version saved over
 * several lines — and re-voicing one of them would convert all of it, paid,
 * once per line, and put the whole of it on each line. That is refused.
 */
export function recordingSharedBy(cell: CellData, audioId: string | undefined, lines: RecordingLines): number {
  const take = changeVoiceSourceTake(cell, audioId)
  if (!take) return 0
  const url = cell.attachments?.[originalTakeId(cell.attachments, take.audioId)]?.url ?? ""
  const held = parseFrontierAudioUrl(url) ? lines.get(url) : undefined
  return held ? new Set([cell.id, ...held]).size : 1
}

/** Why Change voice can't run on a cell, or null when it can. AQU-2499:
 *  "shared", its recording is shared by several lines (`recordingSharedBy`). */
export type ChangeVoiceBlocker = "no-take" | "not-trained" | "up-to-date" | "shared"

/** `audioId`: the take the person picked (AQU-2499); else the line's own.
 *  `lines`: the file's `recordingLinesOf`, to refuse a shared recording. */
export function changeVoiceBlocker(cell: CellData, voice: Voice, audioId?: string, lines?: RecordingLines): ChangeVoiceBlocker | null {
  const take = changeVoiceSourceTake(cell, audioId)
  if (!take) return "no-take"
  const key = voiceConversionKey(voice)
  if (!key) return "not-trained"
  if (take.attachment.voiceId === voice.id && voiceChangedWithReference(take.audioId, key)) return "up-to-date"
  if (lines && recordingSharedBy(cell, audioId, lines) > 1) return "shared"
  return null
}

/**
 * "Take 2 → Narrator": where the new take came from and whose voice it is now.
 * Undefined when the source take has no name yet — the takes strip backfills
 * unnamed takes with "Take N" itself.
 */
export function changeVoiceLabel(sourceLabel: string | null | undefined, voiceName: string): string | undefined {
  const from = sourceLabel?.trim()
  return from ? `${from} → ${voiceName}` : undefined
}

/** A re-voiced piece's name: its take's new name and the piece's number. */
function pieceVoiceLabel(pieceLabel: string | null | undefined, takeLabel: string | undefined, voiceName: string): string | undefined {
  const m = pieceLabel ? /^(.*)\s·\s(\d+)$/.exec(pieceLabel) : null
  const name = takeLabel ?? changeVoiceLabel(m ? m[1] : pieceLabel, voiceName)
  return name && m ? `${name} · ${m[2]}` : name
}

export interface ChangeVoiceArgs extends PacedStop {
  projectId: string
  cell: CellData
  voice: Voice
  session: FrontierSession | null
  author: string
  /** The new take's permanent name. Defaults to `changeVoiceLabel`. */
  label?: string
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** Decision 11: record an Undo step for the changed take. Bulk runs leave it off. */
  recordStep?: boolean
  /** AQU-2499: the take picked (an added track's, the Station's); else the line's own. */
  audioId?: string
  /** AQU-2924: the take the line was playing when the work began, when that is
   *  not the one playing now (Make speech re-voices the take it just spoke). */
  playedBefore?: string
  /** AQU-2924: the line as it is now, for one that waited to be re-voiced. */
  live?: LiveLine
  /** AQU-2924: its takes, followed since a whole-file run began. */
  followed?: FollowedTakes
}

/**
 * AQU-2924: ElevenLabs conversions that are paid for but not on their line yet
 * (a later card failed, or the download did), so trying again doesn't pay
 * twice. This tab only; dropped as they are attached.
 */
const paidConversions = new Map<string, ConvertToLibraryVoiceResult>()

export interface ChangeVoiceResult {
  audioId: string
  url: string
}

/** A recording re-voiced and stored, not on the line yet. */
interface Converted {
  conv: ConvertToLibraryVoiceResult
  mimeType: string
  durationMs: number | undefined
  objectName: string
}

/** One piece of the new take (all of it, for a take that is not cut). */
interface NewPart {
  /** The piece it takes its volume, fades and evening out from. */
  from: CodexCellAttachment
  made: Converted
  referenceAudioId: string
  label: string | undefined
  trimStartMs: number | null | undefined
  trimEndMs: number | null | undefined
  place: ReturnType<typeof keptTakePlace>
}

/**
 * `originalTakeId` for a card: a re-voiced version's later pieces have ids of
 * their own, so a conversion is told by the recording it plays.
 */
function originalCardId(attachments: CellData["attachments"], audioId: string): string {
  let current = audioId
  for (let hops = 0; hops < 32; hops++) {
    const att = attachments?.[current]
    const parent = att?.referenceAudioId
    if (!parent || !isVoiceChangedAudioId(parseFrontierAudioUrl(att.url)?.audioId ?? "")) break
    if (!attachments?.[parent] || attachments[parent].isDeleted) break
    current = parent
  }
  return current
}

/** Convert, attach and select. Throws on failure; see `changeCellVoice`. */
export async function changeVoiceForCell(args: ChangeVoiceArgs): Promise<ChangeVoiceResult> {
  const take = changeVoiceSourceTake(args.cell, args.audioId)
  if (args.followed || !take) return changeVoice(args, args.followed)
  const followed = followTakes(args.cell, args.cell, take.slot, {
    live: args.live, was: args.playedBefore, lane: args.targetLang ?? "",
  })
  try {
    return await changeVoice(args, followed)
  } finally {
    followed.stop()
  }
}

async function changeVoice(args: ChangeVoiceArgs, followed: FollowedTakes | undefined): Promise<ChangeVoiceResult> {
  const { projectId, cell, voice, session, author } = args
  if (!session?.jwt) throw new Error(SIGN_IN_TO_CHANGE_VOICE)
  const take = changeVoiceSourceTake(cell, args.audioId)
  if (!take) throw new Error("This line has no take to change.")
  const elevenLabs = isElevenLabsVoice(voice) ? voice.elevenLabs : undefined
  if (!voice.libraryVoiceId && !elevenLabs) {
    throw new Error(`${voice.name} can read text but can't re-voice recordings — Change voice works with character, trained and ElevenLabs voices.`)
  }

  const sourceAudioId = originalTakeId(cell.attachments, take.audioId)
  const label = args.label ?? changeVoiceLabel(cell.attachments?.[sourceAudioId]?.label, voice.name)
  const getSyncToken = audioSyncTokenFetcherForSession(session)
  /** AQU-2924: once any of the line is paid for, Stop lets the rest finish. */
  let paidFor = args.paidFor
  const paidKeys: string[] = []
  /** Re-voice the whole recording take `audioId` plays, and keep a copy here. */
  const convert = async (audioId: string): Promise<Converted> => {
    // AQU-2499 (review, Nov 9): the worker reads the stored recording by name,
    // and a take can play another take's recording (a piece of a cut take, a
    // later line of a range uploaded as one file, a Station version used on
    // several lines), so send the object its url names, as Remove noise does.
    // The new take still links back to the take itself.
    const stored = parseFrontierAudioUrl(cell.attachments?.[audioId]?.url ?? "")
    const storedAudioId = stored ? `${stored.audioId}.${stored.ext}` : audioId
    let conv: ConvertToLibraryVoiceResult
    let paidKey: string | null = null
    if (voice.libraryVoiceId || !elevenLabs) {
      conv = await convertToLibraryVoice({
        projectId,
        fileId: cell.fileId,
        cellId: cell.id,
        libraryVoiceId: voice.libraryVoiceId ?? "",
        sourceAudioId: storedAudioId,
        getSyncToken,
      })
    } else {
      // ElevenLabs speech-to-speech: the worker stores the mp3 under the same
      // vc-<fingerprint>-audio-<cellId>-… naming, keyed on the ElevenLabs voice.
      const voiceSettings = elevenLabsSettingsOf(voice)
      paidKey = JSON.stringify([projectId, cell.fileId, cell.id, args.targetLang ?? "", storedAudioId, elevenLabs.voiceId, voiceSettings])
      conv = paidConversions.get(paidKey) ?? await convertElevenLabsSpeech({
        projectId,
        fileId: cell.fileId,
        cellId: cell.id,
        voiceId: elevenLabs.voiceId,
        sourceAudioId: storedAudioId,
        modelId: ELEVENLABS_STS_MODEL,
        voiceSettings,
        ...(args.signal ? { signal: args.signal } : {}),
        ...(paidFor ? { paidFor } : {}),
      }, getSyncToken)
      paidConversions.set(paidKey, conv)
      paidKeys.push(paidKey)
      paidFor = true
    }
    const mimeType = conv.ext === "mp3" ? "audio/mpeg" : "audio/wav"
    try {
      const bytes = await fetchCellAudio({ projectId, fileId: cell.fileId, audioId: conv.audioId, ext: conv.ext, getSyncToken })
      const blob = new Blob([bytes as BlobPart], { type: mimeType })
      void audioCachePutBlob(conv.audioId, conv.ext, blob)
      return { conv, mimeType, durationMs: await probeDurationMsSafe(blob), objectName: `${conv.audioId}.${conv.ext}` }
    } catch (err) {
      // Gone from storage: only making it again will do.
      if (paidKey && (err as { status?: number }).status === 404) paidConversions.delete(paidKey)
      if (cards) drop(conv)
      throw err
    }
  }
  /** Delete what never reached the line, but keep what was paid for. */
  const drop = (conv: ConvertToLibraryVoiceResult) => {
    if (paidKeys.length > 0) return
    void deleteCellAudio({ projectId, fileId: cell.fileId, audioId: conv.audioId, ext: conv.ext, getSyncToken })
  }

  // AQU-2274: the new voice is the take's own recording re-voiced, so it
  // keeps what was done to the take, as Remove noise does: its kept part, its
  // volume, fades and evening out, and — a cut take — its pieces, each with
  // its own (a deleted piece stays deleted). It came back as the whole raw
  // recording at full volume, with every piece of a cut take joined.
  const group = pieceGroupOf(take.attachment, take.audioId)
  const livePieces = inTakeOrder(Object.entries(cell.attachments ?? {})
    .filter(([id, a]) => !a.isDeleted && (a.slot ?? take.slot) === take.slot && pieceGroupOf(a, id) === group))
  // AQU-2266: a LangQuest version's cards are each their own recording, so
  // each is re-voiced, one at a time, before anything of the new take is
  // stored: a card that fails leaves the line as it was.
  const cards = isCardTake(livePieces)
  const parts: NewPart[] = []
  if (cards) {
    assertTakeOrderKnown(livePieces.map(([audioId, a]) => ({ ...a, audioId })))
    const done = new Map<string, Converted>()
    try {
      for (const [id, from] of livePieces) {
        const originalId = originalCardId(cell.attachments, id)
        const original = cell.attachments![originalId]
        let made = done.get(original.url)
        if (!made) {
          made = await convert(originalId)
          // Re-voiced sample for sample. With one length missing, following the
          // recordings would play the first card alone.
          made.durationMs ??= original.durationMs
          done.set(original.url, made)
        }
        parts.push({
          from, made, referenceAudioId: originalId,
          label: pieceVoiceLabel(original.label, args.label, voice.name),
          trimStartMs: from.trimStartMs, trimEndMs: from.trimEndMs,
          place: keptTakePlace(from),
        })
      }
    } catch (err) {
      for (const { conv } of done.values()) drop(conv)
      throw err
    }
  } else {
    const made = await convert(sourceAudioId)
    // Only what plays the recording that was converted keeps its window: a
    // piece the Station saved over has a recording of its own, whose windows
    // mean nothing in this one (review). A take mixing recordings comes back
    // whole, as before.
    const converted = cell.attachments?.[sourceAudioId]?.url
    const cut = livePieces.length > 1 && livePieces.every(([, a]) => a.url === converted)
    const keepsWindow = cut || take.attachment.url === converted
    for (const [fromId, from] of cut ? livePieces : [[take.audioId, take.attachment] as const]) {
      parts.push({
        from, made,
        // A whole take names the original it was converted from; a piece, its own.
        referenceAudioId: cut ? fromId : sourceAudioId,
        // A piece keeps its number: "Take 1 → Hearth · 2", as a cut names it.
        label: cut ? pieceVoiceLabel(from.label, args.label, voice.name) : label,
        trimStartMs: keepsWindow ? from.trimStartMs : null,
        trimEndMs: keepsWindow ? from.trimEndMs : null,
        // AQU-2491 (review, Nov 9): the take's own recording, re-voiced sample
        // for sample, so it keeps that take's place in both timings: the place
        // of the take picked, else of the original it was converted from. With
        // neither it reads the line's, as they do.
        place: keptTakePlace(from) ?? (cut ? null : keptTakePlace(cell.attachments?.[sourceAudioId])),
      })
    }
  }

  const rootId = parts[0].made.objectName
  const lane = args.targetLang ? { targetLang: args.targetLang } : {}
  const born = parts.map((part, i) => {
    const audioId = i === 0 ? rootId : newPieceAudioId(cell.id, rootId, cards ? i : null)
    const { made: { conv, mimeType, durationMs } } = part
    const attach = {
      projectId,
      fileId: cell.fileId,
      cellId: cell.id,
      audioId,
      url: conv.url,
      slot: take.slot,
      mimeType,
      voiceId: voice.id,
      // AQU-2698: the model that changed the voice (ElevenLabs only).
      ...(elevenLabs && !voice.libraryVoiceId ? { voiceModel: ELEVENLABS_STS_MODEL } : {}),
      referenceAudioId: part.referenceAudioId,
      ...(durationMs != null ? { durationMs } : {}),
      ...(part.label ? { label: part.label } : {}),
      ...(part.trimStartMs != null ? { trimStartMs: part.trimStartMs } : {}),
      ...(part.trimEndMs != null ? { trimEndMs: part.trimEndMs } : {}),
      ...(i > 0 ? { pieceOf: rootId } : {}),
      ...lane,
      author,
    }
    return { part, audioId, attach }
  })
  // AQU-2924: read before the attach, which selects the new take in its slot.
  const selectedBefore = playingInSlot(followed?.takes() ?? cell, take.slot)
  const putBack = followed?.putBack(take.slot)
  // The cards are stored together or not at all, a moment apart, in order.
  let stored: string[] | null = null
  if (cards) {
    const at = Date.now()
    try {
      stored = (await enqueueEvents(born.map(({ attach }, i) => cellAudioAttachEvent({ ...attach, clientTs: at + i })))).map((e) => e.eventId)
    } catch (err) {
      for (const made of new Set(parts.map((p) => p.made))) drop(made.conv)
      throw err
    }
    for (const { attach } of born) afterCellAudioAttach(attach)
  }
  for (const [i, { part, audioId, attach }] of born.entries()) {
    const { from, place } = part
    const attachEventId = stored?.[i] ?? await emitCellAudioAttach(attach)
    for (const key of paidKeys) paidConversions.delete(key) // on the line now
    const placeEventId = await placeNewTake({ projectId, fileId: cell.fileId, cellId: cell.id, audioId, place, ...lane, author })
    const level = { gainDb: from.gainDb ?? null, fadeInMs: from.fadeInMs ?? null, fadeOutMs: from.fadeOutMs ?? null }
    if (level.gainDb != null || level.fadeInMs != null || level.fadeOutMs != null) {
      await emitCellAudioGain({ projectId, fileId: cell.fileId, cellId: cell.id, audioId, ...level, ...lane, author })
    }
    if (from.evenTargetLufs != null) {
      await emitCellAudioEven({ projectId, fileId: cell.fileId, cellId: cell.id, audioId, evenTargetLufs: from.evenTargetLufs, ...lane, author })
    }
    const out: AudioAttachmentOut = {
      audioId,
      url: attach.url,
      slot: take.slot,
      mimeType: attach.mimeType,
      voiceId: voice.id,
      ...(elevenLabs && !voice.libraryVoiceId ? { voiceModel: ELEVENLABS_STS_MODEL } : {}),
      referenceAudioId: part.referenceAudioId,
      durationMs: part.made.durationMs ?? null,
      label: part.label ?? null,
      trimStartMs: part.trimStartMs ?? null,
      trimEndMs: part.trimEndMs ?? null,
      ...(i > 0 ? { pieceOf: rootId } : {}),
      ...placedFields(place, placeEventId),
      ...(level.gainDb != null ? { gainDb: level.gainDb } : {}),
      ...(level.fadeInMs != null ? { fadeInMs: level.fadeInMs } : {}),
      ...(level.fadeOutMs != null ? { fadeOutMs: level.fadeOutMs } : {}),
      ...(from.evenTargetLufs != null ? { evenTargetLufs: from.evenTargetLufs } : {}),
    }
    // A piece rides its take's selection, as a cut's new piece does.
    if (i > 0 || putBack !== undefined) injectOptimisticAudioAttachment(cell.fileId, cell.id, out, placeEventId ?? attachEventId, { claimSelection: false })
    else injectOptimisticAudioAttachment(cell.fileId, cell.id, out, placeEventId ?? attachEventId)
  }
  await putBackChoice({ projectId, fileId: cell.fileId, cellId: cell.id, slot: take.slot, ...lane, author }, putBack)
  notifyAudioAttachmentsChanged(cell.fileId)
  if (args.recordStep) {
    recordTakeAdded(
      "changeVoice",
      {
        cellId: cell.id, audioId: rootId, slot: take.slot, selectedBefore,
        ...(born.length > 1 ? { pieces: born.slice(1).map((b) => b.audioId) } : {}),
      },
      { fileId: cell.fileId },
    )
  }
  return { audioId: rootId, url: parts[0].made.conv.url }
}

/**
 * `changeVoiceForCell` behind the cell's tts badge — the same status the
 * generate button drives, so the spinner and the error popover (which already
 * knows voice-conversion failures) work unchanged. Returns true on success.
 */
export async function changeCellVoice(args: ChangeVoiceArgs): Promise<boolean> {
  const statusKey = ttsStatusKey(args.cell.id)
  setTtsStatus(statusKey, { kind: "synthesizing" })
  try {
    await changeVoiceForCell(args)
    setTtsStatus(statusKey, { kind: "idle" })
    return true
  } catch (e) {
    setTtsStatus(statusKey, isStopped(e, args.signal) ? { kind: "idle" } : { kind: "error", message: e instanceof Error ? e.message : String(e) })
    return false
  }
}
