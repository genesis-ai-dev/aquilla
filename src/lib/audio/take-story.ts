// How a take came to be (AQU-2577), read off what the take itself records.
//
// A take is one of three things, and the clip inspector says which:
//   recorded   a person recorded it
//   spoken     a voice read the line's text (text to speech)
//   revoiced   an earlier take — recorded or spoken — was changed into a
//              character's voice (speech to speech)
//
// A voice-changed take keeps its source in `referenceAudioId` and is named by
// its id (change-voice.ts); a spoken take carries the voice that read it in
// `voiceId`. AQU-2698: an ElevenLabs take also records the model that made it
// (`voiceModel`), so the story names the model that was used, not the one the
// voice uses today.

import { isVoiceChangedAudioId, originalTakeId } from "./change-voice"
import { findVoice } from "./voices"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings, Voice } from "@/lib/parsers/types"

export interface TakeStory {
  kind: "recorded" | "spoken" | "revoiced"
  /** The voice that read the text. Null when a person's recording is underneath, or the voice is gone. */
  reader: Voice | null
  /** The voice the take was changed into. Null unless `revoiced`, or the voice is gone. */
  character: Voice | null
  /** Who recorded the take underneath, when a person did. */
  recordedBy: string | null
  /** AQU-2698: the model that read the text, as the take records it. Null when it recorded none. */
  readerModel: string | null
  /** AQU-2698: the model that changed the voice, as the take records it. */
  characterModel: string | null
}

export function takeStory(cell: CellData, audioId: string, settings: ProjectTtsSettings | undefined): TakeStory | null {
  const attachments = cell.attachments
  const att = attachments?.[audioId]
  if (!attachments || !att) return null
  if (isVoiceChangedAudioId(audioId)) {
    const source = attachments[originalTakeId(attachments, audioId)]
    const sourceIsTake = source && source !== att
    return {
      kind: "revoiced",
      reader: sourceIsTake ? findVoice(settings, source.voiceId) ?? null : null,
      character: findVoice(settings, att.voiceId) ?? null,
      recordedBy: sourceIsTake && !source.voiceId ? source.recordedBy ?? null : null,
      readerModel: sourceIsTake ? source.voiceModel ?? null : null,
      characterModel: att.voiceModel ?? null,
    }
  }
  if (att.voiceId) {
    return { kind: "spoken", reader: findVoice(settings, att.voiceId) ?? null, character: null, recordedBy: null, readerModel: att.voiceModel ?? null, characterModel: null }
  }
  return { kind: "recorded", reader: null, character: null, recordedBy: att.recordedBy ?? null, readerModel: null, characterModel: null }
}
