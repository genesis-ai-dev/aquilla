/**
 * The editor's row: a cell with its take attachments (the per-file audio read)
 * and its back-translation overlaid. Moved out of EditorTable.tsx so it can be
 * tested on its own; EditorTable re-exports it.
 */
import type { CellData } from "@/hooks/useCells"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { overlayBacktranslation, type BacktranslationRecord } from "@/lib/completion/bt-record"

export function applyRowOverlays(
  cell: CellData,
  options: {
    audioEntry?: CellAudioEntry
    backtranslation?: BacktranslationRecord
    projectId?: string | null
    /** Legacy tag of the lane on screen. '' is the default lane. */
    lane?: string
  },
): CellData {
  let next = cell

  if (options.audioEntry) {
    const attachments: NonNullable<CellData["attachments"]> = {}
    for (const [audioId, attachment] of Object.entries(options.audioEntry.attachments)) {
      attachments[audioId] = {
        url: attachment.url,
        type: "audio",
        ...(attachment.voiceId ? { voiceId: attachment.voiceId } : {}),
        ...(attachment.referenceAudioId ? { referenceAudioId: attachment.referenceAudioId } : {}),
        ...(attachment.durationMs != null ? { durationMs: attachment.durationMs } : {}),
        // AQU-782: forward the trim window so the text-section Transcribe
        // control windows an imported clip to just this section (mirrors
        // mergeCellsWithAudio). Without it, transcribeCell saw no trim and
        // fell through to whole-clip transcription for every section.
        ...(attachment.trimStartMs != null ? { trimStartMs: attachment.trimStartMs } : {}),
        ...(attachment.trimEndMs != null ? { trimEndMs: attachment.trimEndMs } : {}),
        // The take's own place in each timing (`!= null`: a place of 0 is
        // real), as mergeCellsWithAudio carries it. Missing here, the
        // Recording tab read every take as sitting on its line's start: its
        // Join put the joined take there (AQU-2491) and its trim's floor let
        // a clip's sound start before 0:00 (AQU-2495). Browser pass, Nov 11.
        ...(attachment.targetOffsetMs != null ? { targetOffsetMs: attachment.targetOffsetMs } : {}),
        ...(attachment.recordingsOffsetMs != null ? { recordingsOffsetMs: attachment.recordingsOffsetMs } : {}),
        // AQU-646/AQU-490: THE SECOND COPY OF THIS LIST.
        //
        // `mergeCellsWithAudio` rebuilds attachments field by field and so
        // does this, and the editor's rows go through THIS one. Both are
        // all-optional on both sides, so a field added to one and not the
        // other is dropped silently with no type error — which is exactly
        // what happened: the audio validation control drew an empty gutter on
        // every line of a fully recorded file, because `role` never arrived
        // and every take read as a source clip.
        //
        // `slot` and `selectedBySlot` were missing here for the same reason,
        // which left an added-track take unreachable from the text view even
        // after the rest of that blind spot was fixed.
        ...(attachment.slot ? { slot: attachment.slot } : {}),
        ...(attachment.label != null ? { label: attachment.label } : {}),
        ...(attachment.validatorCount != null ? { validatorCount: attachment.validatorCount } : {}),
        ...(attachment.validators ? { validators: attachment.validators } : {}),
        // AQU-2296: WHEN each of them voted — the date under each name in
        // "Audio validated by". Left off this list, the names arrived and the
        // dates did not: the silent drop described above, one more time.
        ...(attachment.validatorDecidedTs ? { validatorDecidedTs: attachment.validatorDecidedTs } : {}),
        // AQU-2733: which vote is the automatic one, for the transcript check.
        ...(attachment.autoValidators ? { autoValidators: attachment.autoValidators } : {}),
        ...(attachment.role ? { role: attachment.role } : {}),
        ...(attachment.recordedBy != null ? { recordedBy: attachment.recordedBy } : {}),
        // AQU-1767: see mergeCellsWithAudio — the same list, the same rule.
        ...(attachment.pieceOf ? { pieceOf: attachment.pieceOf } : {}),
        ...(attachment.cardTs != null ? { cardTs: attachment.cardTs } : {}),
        // AQU-2733 (browser pass, Nov 25): what ASR heard and the AI-cleanup
        // mark, as mergeCellsWithAudio carries them. Without them every row
        // read its transcript as never corrected, so Transcribe again and the
        // row's Retry replaced a person's correction without asking.
        ...(attachment.asrText != null ? { asrText: attachment.asrText } : {}),
        ...(attachment.asrModel != null ? { asrModel: attachment.asrModel } : {}),
        // AQU-2698: the model that made the take.
        ...(attachment.voiceModel ? { voiceModel: attachment.voiceModel } : {}),
        ...(attachment.transcriptAi ? { transcriptAi: attachment.transcriptAi } : {}),
        // AQU-2733 review: and whose words the transcript is.
        ...(attachment.transcriptByPerson != null ? { transcriptByPerson: attachment.transcriptByPerson } : {}),
        // AQU-2495 (browser pass, Nov 11): and its volume and fades, so a
        // write made from this copy (a Recording-tab trim's overlay) keeps
        // the whole take.
        ...(attachment.gainDb != null ? { gainDb: attachment.gainDb } : {}),
        ...(attachment.fadeInMs != null ? { fadeInMs: attachment.fadeInMs } : {}),
        ...(attachment.fadeOutMs != null ? { fadeOutMs: attachment.fadeOutMs } : {}),
        // AQU-2668: and its volume line.
        ...(attachment.gainPoints?.length ? { gainPoints: attachment.gainPoints } : {}),
        // AQU-2664: the reading and the evened-out target, for the same reason.
        ...(attachment.loudnessLufs != null ? { loudnessLufs: attachment.loudnessLufs } : {}),
        ...(attachment.truePeakDb != null ? { truePeakDb: attachment.truePeakDb } : {}),
        ...(attachment.loudnessFromMs != null ? { loudnessFromMs: attachment.loudnessFromMs } : {}),
        ...(attachment.loudnessToMs != null ? { loudnessToMs: attachment.loudnessToMs } : {}),
        ...(attachment.evenTargetLufs != null ? { evenTargetLufs: attachment.evenTargetLufs } : {}),
      }
    }
    next = {
      ...next,
      attachments,
      selectedBySlot: options.audioEntry.selectedBySlot,
      selectedAudioId: options.audioEntry.selectedAudioId ?? undefined,
      selectedGeneratedVoiceAudioId: options.audioEntry.selectedGeneratedVoiceAudioId ?? undefined,
      audioTimings: options.audioEntry.audioTimings as NonNullable<CellData["audioTimings"]>,
    }
  }

  return overlayBacktranslation(next, options.backtranslation, options.projectId, options.lane ?? "")
}
