// AQU-2488: lines for the as-heard tests, built the way the app stores them.
// Test support only — nothing in the app imports this.

import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import { DEFAULT_TARGET_TRACK_ID, RECORDING_SLOT } from "@/lib/timeline/track-slots"
import type { AsHeardTrack } from "./list"

export const FILE_ID = "f1"
export const SOURCE_URL = "frontier-audio://audio-f1-1690000000-source.mp3"
export const SOURCE_ID = "audio-f1-1690000000-source.mp3"

export const MAIN: AsHeardTrack = { id: DEFAULT_TARGET_TRACK_ID, slot: RECORDING_SLOT, name: "Target audio", layer: false }
export const VOICE2: AsHeardTrack = { id: "trk-voice2", slot: "trk-voice2", name: "Voices 2", layer: false }
export const MUSIC: AsHeardTrack = { id: "trk-music", slot: "trk-music", name: "Music", layer: true }

function bare(id: string, extra: Partial<CellData>): CellData {
  return {
    id, fileId: FILE_ID, original: "", translated: "", context: "", group: "",
    type: "text", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [],
    attachments: {},
    ...extra,
  } as CellData
}

/** A subtitle line: times, no recording of its own. */
export function timedLine(id: string, startTime: number, endTime: number, extra: Partial<CellData> = {}): CellData {
  return bare(id, { startTime, endTime, ...extra })
}

/** A line of a book: no times. */
export function bookLine(id: string, extra: Partial<CellData> = {}): CellData {
  return bare(id, extra)
}

/** A section of an imported recording: the shared original is chosen on it. */
export function sectionLine(id: string, startTime: number, endTime: number, extra: Partial<CellData> = {}): CellData {
  return bare(id, {
    medium: "media", startTime, endTime, selectedAudioId: SOURCE_ID,
    attachments: {
      [SOURCE_ID]: { type: "audio", url: SOURCE_URL, role: "source", trimStartMs: startTime * 1000, trimEndMs: endTime * 1000 } as CodexCellAttachment,
    },
    ...extra,
  })
}

export interface TakeSpec {
  /** The recording's whole length. */
  ms: number
  /** The track's slot; absent: the main track. */
  slot?: string
  trimStartMs?: number
  trimEndMs?: number
  /** Where its clip's start sits from its line's start, following the source. */
  offsetMs?: number
  /** …and following the recordings. */
  recordingsOffsetMs?: number
  url?: string
  gainDb?: number
  fadeInMs?: number
  fadeOutMs?: number
  /** How many people approved it. */
  approvals?: number
  /** A length nobody measured. */
  unmeasured?: boolean
  label?: string
  /** Its id's last part, when a line holds more than one take on a track. */
  tag?: string
}

export function takeId(cellId: string, slot: string | undefined, tag = "take"): string {
  return `audio-${cellId}-1700000000-${slot ?? "main"}-${tag}.webm`
}

function takeAtt(spec: TakeSpec, audioId: string): CodexCellAttachment {
  return {
    type: "audio",
    url: spec.url ?? `frontier-audio://${audioId}`,
    slot: spec.slot ?? RECORDING_SLOT,
    role: "dub",
    ...(spec.unmeasured ? {} : { durationMs: spec.ms }),
    ...(spec.trimStartMs != null ? { trimStartMs: spec.trimStartMs } : {}),
    ...(spec.trimEndMs != null ? { trimEndMs: spec.trimEndMs } : {}),
    ...(spec.offsetMs != null ? { targetOffsetMs: spec.offsetMs } : {}),
    ...(spec.recordingsOffsetMs != null ? { recordingsOffsetMs: spec.recordingsOffsetMs } : {}),
    ...(spec.gainDb != null ? { gainDb: spec.gainDb } : {}),
    ...(spec.fadeInMs != null ? { fadeInMs: spec.fadeInMs } : {}),
    ...(spec.fadeOutMs != null ? { fadeOutMs: spec.fadeOutMs } : {}),
    ...(spec.label ? { label: spec.label } : {}),
    validatorCount: spec.approvals ?? 0,
  } as CodexCellAttachment
}

/** `cell` with a take chosen on a track. */
export function withTake(cell: CellData, spec: TakeSpec): CellData {
  const audioId = takeId(cell.id, spec.slot, spec.tag)
  const attachments = { ...cell.attachments, [audioId]: takeAtt(spec, audioId) }
  if (spec.slot && spec.slot !== RECORDING_SLOT) {
    return { ...cell, attachments, selectedBySlot: { ...cell.selectedBySlot, [spec.slot]: audioId } }
  }
  return { ...cell, attachments, selectedAudioId: audioId }
}

/**
 * `cell` with a take CUT into pieces: one recording, each piece its own window
 * of it and its own place.
 */
export function withCutTake(
  cell: CellData,
  recordingMs: number,
  pieces: readonly Pick<TakeSpec, "trimStartMs" | "trimEndMs" | "offsetMs" | "recordingsOffsetMs" | "approvals">[],
  slot?: string,
): CellData {
  const rootId = takeId(cell.id, slot, "p1")
  const url = `frontier-audio://${rootId}`
  const attachments: Record<string, CodexCellAttachment> = { ...cell.attachments }
  pieces.forEach((p, i) => {
    const audioId = takeId(cell.id, slot, `p${i + 1}`)
    attachments[audioId] = {
      ...takeAtt({ ms: recordingMs, slot, url, ...p }, audioId),
      ...(i > 0 ? { pieceOf: rootId } : {}),
    } as CodexCellAttachment
  })
  if (slot && slot !== RECORDING_SLOT) {
    return { ...cell, attachments, selectedBySlot: { ...cell.selectedBySlot, [slot]: rootId } }
  }
  return { ...cell, attachments, selectedAudioId: rootId }
}

/** A generated voice chosen on the main track (the recording place untouched). */
export function withGeneratedVoice(cell: CellData, ms: number): CellData {
  const audioId = `audio-${cell.id}-1700000001-gen.wav`
  return {
    ...cell,
    selectedGeneratedVoiceAudioId: audioId,
    attachments: {
      ...cell.attachments,
      [audioId]: { type: "audio", url: `frontier-audio://${audioId}`, slot: "generatedVoice", role: "dub", durationMs: ms, voiceId: "v1" } as CodexCellAttachment,
    },
  }
}
