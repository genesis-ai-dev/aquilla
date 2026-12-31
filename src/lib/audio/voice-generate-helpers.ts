// Thin wrapper around generateAndAttachCellVoice that builds the synth args
// from a CellData + project + session and drives the per-cell tts status badge
// (the same status CellTtsButton shows). Used by the Voice Studio's per-cell
// and "Generate all" flows so every cell synthesizes identically.

import { generateAndAttachCellVoice } from "./generate-voice"
import { LineGoneError, type FollowedLine, type LineTakes } from "./live-line"
import { bornTakePlace } from "./new-take-place"
import { laneVoiceSettings, withVoiceAvailable } from "./lane-voice-view"
import { resolveCastVoice } from "./voices"
import { effectiveSourceText } from "@/lib/cell-text"
import { laneLanguageForTag, sourceLaneLanguage } from "@/lib/lanes/lane-language"
import { setTtsStatus, ttsStatusKey, synthesizeForCell } from "./tts"
import { SIGN_IN_TO_GENERATE_VOICE } from "./tts-engine-error"
import { AiModelConsentDeniedError } from "./ai-consent"
import { isStopped } from "./elevenlabs/pacing"
import type { CellData } from "@/hooks/useCells"
import type { LineDelivery, ProjectRecord } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"
import type { TelemetrySurface } from "@/lib/cell-telemetry"

export interface GenerateCellVoiceArgs {
  /**
   * AQU-646 stage 3: which TRACK this lands on, as a storage slot. Defaults to
   * the shipped one, so every existing caller is unchanged; an added track
   * passes its own id, and its one slot holds recorded and generated takes
   * alike.
   */
  slot?: string
  project: ProjectRecord
  cell: CellData
  session: FrontierSession | null
  username: string
  /** Voice to use. Falls back to the cell's, then the project default. */
  voiceId?: string
  /** Round 8c: the TTS take's permanent name (unset → backfilled later). */
  label?: string
  /**
   * AQU-646 stage 3f: the words to speak, when they are not the cell's own.
   *
   * On a file with an audio-cue sibling the translation lives on the SUBTITLE
   * cells — a cue carries only an English transcript of the soundtrack — so a
   * cue's own `translated` is empty forever and the button sat disabled over
   * lines that were, in fact, translated. The caller resolves the words across
   * the cue links (the same value read-aloud already shows the performer) and
   * passes them here.
   *
   * Absent ⇒ the cell's own text, exactly as before, so every other caller and
   * every other file arrangement is untouched.
   */
  text?: string
  /**
   * …and whose voice says them. Cast assignments are keyed by cell id and made
   * on the subtitle cells, so a cue has none of its own and would otherwise
   * speak in the project default whoever the character is. Absent ⇒ the cell's
   * own id, as before.
   */
  voiceCellId?: string
  /** AQU-2577: see `GenerateAndAttachArgs.lineDelivery`. */
  lineDelivery?: LineDelivery
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1572: see `GenerateAndAttachArgs.surface`. */
  surface?: TelemetrySurface
  /** Decision 11: see `GenerateAndAttachArgs.history`. */
  history?: { selectedBefore: string | null }
  /** AQU-2924: a run's Stop, for a line waiting to try again. */
  signal?: AbortSignal
  /** AQU-2924: see `GenerateAndAttachArgs`. */
  line?: FollowedLine
  labelFor?: (takes: LineTakes | undefined) => string
}

/**
 * Generate + durably attach a voice for one cell. Returns true on success,
 * false when the cell has no target text or generation was declined/failed
 * (status is surfaced via the per-cell tts badge, not thrown).
 */
export async function generateCellVoice(args: GenerateCellVoiceArgs): Promise<boolean> {
  const { project, cell, session, username, voiceId, label, slot } = args
  const text = (args.text ?? cell.translated)?.trim()
  // Not a failure — there is simply nothing to say. Every caller already gates
  // its control on the same emptiness, so this returns quietly, as before.
  if (!text) return false

  // AQU-2511: the settings AS THE LANE SEES THEM — its voices, its cast, its
  // default. Every caller used to hand over `project.ttsSettings` and this
  // resolved against the project-wide blob, so a voice picked for one line
  // (stored per lane) was invisible here and Generate spoke in the project
  // default. Idempotent for the callers that already pass the lane view, and
  // an explicitly named voice stays findable whichever lane it belongs to.
  const ttsSettings = withVoiceAvailable(
    laneVoiceSettings(project.ttsSettings, project.lanes, args.targetLang),
    project.ttsSettings,
    voiceId,
  )

  const statusKey = ttsStatusKey(cell.id)
  // AQU-646 stage 4c: A FAILURE HAS TO LEAVE A MARK. This used to return a
  // bare `false` from ABOVE the first status write, so a signed-out session
  // produced no status at all — the button went quiet and every surface
  // watching this cell went on showing whatever it had. It is the same
  // invisibility the rest of this stage is about, one branch earlier than the
  // catch that handles it. The consent-denied path below still returns false
  // with an IDLE status, on purpose: declining a model download is a choice,
  // not a fault, and must never paint anything red.
  if (!session?.jwt) {
    setTtsStatus(statusKey, {
      kind: "error",
      message: SIGN_IN_TO_GENERATE_VOICE,
    })
    return false
  }
  const onProgress: Parameters<typeof synthesizeForCell>[1]["onProgress"] = (p) => {
    setTtsStatus(statusKey, { kind: "loading", loaded: p.loaded, total: p.total, file: p.file })
    if (p.status === "ready" || (p.total > 0 && p.loaded >= p.total)) {
      setTtsStatus(statusKey, { kind: "synthesizing" })
    }
  }
  setTtsStatus(statusKey, { kind: "loading", loaded: 0, total: 0, file: "" })
  try {
    await generateAndAttachCellVoice({
      slot,
      projectId: project.id,
      fileId: cell.fileId,
      cellId: cell.id,
      text,
      projectTtsSettings: ttsSettings,
      ...(args.lineDelivery ? { lineDelivery: args.lineDelivery } : {}),
      // AQU-646: an explicit caller override wins; otherwise honor persisted
      // cast assignments (diarization's Speaker N → cell mapping) before the
      // cell's own voice, so batch + Voice Studio speak in the assigned voice.
      cellVoiceId:
        voiceId ??
        resolveCastVoice(
          ttsSettings,
          // The linked subtitle's assignment when there is one — see
          // `voiceCellId`. Falls back to this cell's own, which is every
          // non-cue arrangement.
          // AQU-2125: this cell itself (not its id) so its character is found.
          args.voiceCellId ?? cell,
          cell.ttsSettings?.voiceId,
        ).id,
      // AQU-1978: the languages of the LANES this voice belongs to. The
      // project-level pair is retired (AQU-1594/1595) and empty on a new
      // project, which left Inworld with no language and the default voice
      // picked for none — on every regenerate, voice-panel and batch voice.
      geminiContext: {
        sourceLanguage: sourceLaneLanguage(project.lanes) ?? undefined,
        targetLanguage: laneLanguageForTag(args.targetLang ?? "", project.lanes) ?? undefined,
        // SUB-28: media sections speak through their transcript, not the filename.
        original: effectiveSourceText(cell),
        context: cell.context,
        // AQU-2408: no cellLabel — a typed label is a note on the line, not
        // voice direction (docs/decisions/0007). The placeholder renders empty.
      },
      session,
      username,
      ...(label ? { label } : {}),
      ...(args.targetLang ? { targetLang: args.targetLang } : {}),
      onProgress,
      ...(args.surface ? { surface: args.surface } : {}),
      ...(args.history ? { history: args.history } : {}),
      // AQU-2491 (review, Nov 9): its own place, the line's start.
      place: bornTakePlace(cell),
      ...(args.signal ? { signal: args.signal } : {}),
      ...(args.line ? { line: args.line } : {}),
      ...(args.labelFor ? { labelFor: args.labelFor } : {}),
    })
    setTtsStatus(statusKey, { kind: "idle" })
    return true
  } catch (e) {
    // Stopped while waiting to try again: like a declined download, a choice.
    // And a line deleted meanwhile has nothing wrong with it.
    if (e instanceof AiModelConsentDeniedError || e instanceof LineGoneError || isStopped(e, args.signal)) {
      setTtsStatus(statusKey, { kind: "idle" })
      return false
    }
    setTtsStatus(statusKey, { kind: "error", message: e instanceof Error ? e.message : String(e) })
    return false
  }
}
