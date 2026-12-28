// Saving a transcript: a human correction, or an AI cleanup.
//
// One path for both, so the rules that keep a transcript usable hold for each:
// word timings are remapped onto the new words (remapTranscriptTimings) and
// re-offset against the cell's text when this save is what writes it, the
// partial cell.audio.attach echoes the clip's own fields back, and a source
// segment's text also lands on the cell's `transcription`. The differences:
//   - a human correction teaches the project's learned word fixes (AQU-463);
//     an AI cleanup does not — the model must not learn from itself;
//   - an AI cleanup carries `transcriptAi`, the "Cleaned up" mark. A save
//     without it clears the mark on the server (migration 0186).
//
// `clearTranscript` is the other way out: it removes what ASR heard and the
// transcript built on it, so the row reads "Not transcribed yet" again.

import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment, WordTiming } from "@/lib/codex-editor/types"
import { remapTranscriptTimings } from "@/lib/audio/correct-transcript"
import { isSourceSegmentSelected } from "@/lib/audio/batch-audio"
import { learnFromTranscriptCorrection } from "@/lib/store/transcript-corrections-store"
import { emitCellAudioAttach } from "@/lib/sync/events-emit"
import { injectOptimisticAudioWords } from "@/lib/audio/audio-attachments-bus"

export interface TranscriptSaveArgs {
  projectId: string
  owner: CellData
  audioId: string
  attachment: CodexCellAttachment
  /** The transcript's current word timings. */
  timings: readonly WordTiming[]
  text: string
  targetLang?: string
  author: string
  /** Set for an AI cleanup; absent for a human correction. */
  ai?: { model: string; at: number; changes: number }
  /** False for a revert to what ASR heard: undoing an edit is not a word fix
   *  to learn (it would teach the reverse of the person's correction), and
   *  the words are the machine's again (AQU-2733). */
  learn?: boolean
}

/** Queues the save. Resolves once the attach is in the outbox; returns false
 *  when there is nothing to save onto (no timings, no clip url).
 *
 *  AQU-2654: the take's new words are then handed to the file's audio read
 *  (`injectOptimisticAudioWords`), so every surface showing this take has them
 *  at once. No caller needs to flush and re-read the file to see its own save. */
export async function saveTranscript(args: TranscriptSaveArgs): Promise<boolean> {
  const { owner, attachment, timings, text } = args
  if (timings.length === 0 || !attachment.url) return false
  // AQU-2254: when this save also lands `text` on the cell (a source
  // segment's `transcription`, below), the word offsets must describe THAT
  // text — carrying the pre-correction offsets over would leave the karaoke
  // highlight pointing at wording the cleanup deleted. A target cell keeps
  // its own text, so its offsets are carried over as before.
  const textBecomesCellText = isSourceSegmentSelected(owner)
  const nextTimings = remapTranscriptTimings(timings as WordTiming[], text, {
    reindexOffsets: textBecomesCellText,
  })
  if (nextTimings.length === 0) return false
  // AQU-2733: a person's words, unless an AI cleanup wrote them or this puts
  // back what the transcription heard (a Revert).
  const byPerson = !args.ai && args.learn !== false

  if (!args.ai && args.learn !== false) {
    // AQU-463: best-effort and non-blocking — the correction is committed
    // below whatever happens here.
    try {
      learnFromTranscriptCorrection(args.projectId, timings.map((t) => t.word).join(" "), text)
    } catch (err) {
      console.warn("[transcript] learning from correction failed:", err)
    }
  }

  const eventId = await emitCellAudioAttach({
    ...clipFields(args),
    timings: nextTimings,
    ...(textBecomesCellText ? { transcription: text } : {}),
    ...(args.ai ? { transcriptAi: args.ai } : {}),
    ...(byPerson ? { byPerson: true } : {}),
  })
  // A save without the AI mark clears it on the server (see the header).
  injectOptimisticAudioWords(owner.fileId, owner.id, args.audioId, { timings: nextTimings, transcriptAi: args.ai ?? null, transcriptByPerson: byPerson }, eventId)
  return true
}

type ClipArgs = Pick<TranscriptSaveArgs, "projectId" | "owner" | "audioId" | "attachment" | "targetLang" | "author">

/** The clip's own fields, echoed back on every re-attach of it. */
function clipFields({ projectId, owner, audioId, attachment, targetLang, author }: ClipArgs) {
  return {
    projectId,
    fileId: owner.fileId,
    cellId: owner.id,
    audioId,
    url: attachment.url,
    // AQU-646: the clip's own slot, inferred only when it is absent (a
    // hand-built stub). This attach assigns `slot` outright and deselects
    // the clip's siblings in that slot, so guessing it moves the take.
    slot: attachment.slot ?? (audioId === owner.selectedGeneratedVoiceAudioId ? "generatedVoice" as const : "recording" as const),
    ...(attachment.durationMs != null ? { durationMs: attachment.durationMs } : {}),
    ...(attachment.voiceId ? { voiceId: attachment.voiceId } : {}),
    ...(attachment.referenceAudioId ? { referenceAudioId: attachment.referenceAudioId } : {}),
    ...(targetLang ? { targetLang } : {}),
    // AQU-2491 (review, Nov 9): a transcript is words ABOUT a take. Saving or
    // clearing one never makes that take the chosen one (a correction on an
    // older take in the list, a cleanup that finishes after the line was
    // re-recorded), and never brings back a take deleted meanwhile.
    wordsOnly: true,
    author,
  }
}

/**
 * Clear the row: what ASR heard, the word timings (the transcript), the AI
 * mark and, for a source segment, the source transcription. The server keeps
 * `asr_text` through any attach without an `asr` field, so the clear sends an
 * EMPTY one, and `timings: []` (not omitted) so the timings are replaced.
 */
export async function clearTranscript(args: ClipArgs): Promise<boolean> {
  const { owner, attachment } = args
  if (!attachment.url) return false
  const asrModel = attachment.asrModel ?? "none"
  const eventId = await emitCellAudioAttach({
    ...clipFields(args),
    timings: [],
    asr: { text: "", model: asrModel },
    ...(isSourceSegmentSelected(owner) ? { transcription: "" } : {}),
  })
  injectOptimisticAudioWords(owner.fileId, owner.id, args.audioId, { timings: [], asrText: "", asrModel, transcriptAi: null, transcriptByPerson: false }, eventId)
  return true
}
