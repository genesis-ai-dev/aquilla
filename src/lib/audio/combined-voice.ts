// "Voice together": synthesize several selected cells as ONE continuous TTS
// clip (better prosody than gluing separate takes), then let the user mark
// where each line falls inside that clip with a manual divider editor.
//
// How it works:
//   1. Join the selected cells' target text (document order) with a pause
//      separator and synthesize ONE clip in a single TTS call.
//   2. Upload the clip once to R2 (one object, audioId.ext — keys aren't
//      cell-scoped, so one object can back many cells).
//   3. Attach that same audioId/url to every selected cell (generatedVoice),
//      with NO trim yet — each cell initially plays the whole clip.
//   4. The caller opens CombinedBoundaryEditor so the user drags dividers to
//      set each cell's [start,end] slice; those persist as trim (localStorage
//      + a server re-attach) via the same path crop uses.
//
// Boundary detection is deliberately MANUAL (no silence/ASR guessing) — the
// editor is the source of truth. Automatic detection can be layered on later
// as a "suggest splits" assist.

import { protectDesktopWork } from "@/lib/offline/update-work"
import { synthesizeForCell, setTtsStatus, ttsStatusKey } from "./tts"
import { resolveCastVoice } from "./voices"
import { resolveTtsProvider, isServerTtsProvider, normalizeVoiceForProvider, effectiveTtsProvider } from "./tts-providers"
import { withProjectElevenLabsModel } from "./elevenlabs/settings"
import { buildAudioId, uploadCellAudio } from "./upload"
import { uploadLosslessSiblingBestEffort } from "./lossless-sibling"
import { canEncodeOpus, encodeMonoToWebmOpus } from "./opus-encode"
import { decodeToMono48k, TARGET_RATE } from "./decode-mono"
import { audioCachePutBlob } from "./bytes-cache"
import { audioSyncTokenFetcherForSession } from "./sync-token-fetcher"
import { emitCellAudioAttach } from "@/lib/sync/events-emit"
import { bornTakePlace, placeNewTake } from "./new-take-place"
import { notifyAudioAttachmentsChanged } from "./audio-attachments-bus"
import { completeStep, recordGroup, type StepRecord } from "@/lib/history/history"
import { playingInSlot, TAKE_ADD_LABELS, type TakeAddData } from "@/lib/history/take-steps"
import { GENERATED_VOICE_SLOT } from "@/lib/timeline/track-slots"
import { synthesizeServerTts } from "./server-tts"
import { effectiveSourceText } from "@/lib/cell-text"
import { laneLanguageForTag, sourceLaneLanguage } from "@/lib/lanes/lane-language"
import type { CellData } from "@/hooks/useCells"
import type { ProjectRecord, ProjectTtsSettings } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"

/** Keep the joined request a single, sane TTS call (Inworld sync cap is 2000 chars). */
export const MAX_COMBINED_CELLS = 12
export const MAX_COMBINED_CHARS = 2000

/** Pause-inducing separator between cells in the joined text. */
const SEPARATOR = "\n\n"

export interface CombinedVoiceArgs {
  project: ProjectRecord
  fileId: string
  /** Selected cells, already in document order. */
  cells: CellData[]
  settings?: ProjectTtsSettings
  session: FrontierSession | null
  username: string
  /** AQU-1462/1591: the lane this generation performs. Stamped on every attach,
   *  so the shared clip belongs to that lane rather than to the default one.
   *  Omitted for the default lane, which is what an absent tag resolves to. */
  targetLang?: string
  onProgress?: (msg: string) => void
}

export interface CombinedVoiceResult {
  /** Shared clip object name (audioId.ext) attached to every chosen cell. */
  audioId: string
  /** frontier-audio:// url of the shared clip. */
  url: string
  /** Voice the clip was synthesized with (for trim re-attach metadata). */
  voiceId: string
  /** The cells that were actually voiced, in document order (post-cap). */
  cells: CellData[]
  /** True if the selection was capped (too many cells / too much text). */
  truncated: boolean
}

/**
 * Synthesize the selected cells as one clip and attach it (untrimmed) to each.
 * Returns the shared clip + the chosen cells so the caller can open the manual
 * boundary editor. Does NOT set any per-cell trim — that's the editor's job.
 */
export const generateCombinedVoice = protectDesktopWork(async function generateCombinedVoice(args: CombinedVoiceArgs): Promise<CombinedVoiceResult> {
  const { project, fileId, settings, session, username, onProgress } = args
  if (!session?.jwt) throw new Error("Sign in to generate audio")

  // Selectable cells in document order: translated, non-paratext.
  const ordered = args.cells.filter((c) => c.type !== "paratext" && c.translated?.trim())
  if (ordered.length < 2) throw new Error("Select at least two translated lines to voice together")

  // Cap to one sane request (by cell count and total chars).
  const chosen: CellData[] = []
  let chars = 0
  let truncated = false
  for (const c of ordered) {
    const t = c.translated.trim()
    const nextLen = chars + t.length + (chosen.length > 0 ? SEPARATOR.length : 0)
    if (chosen.length >= MAX_COMBINED_CELLS || (chosen.length > 0 && nextLen > MAX_COMBINED_CHARS)) {
      truncated = true
      break
    }
    chosen.push(c)
    chars = nextLen
  }
  if (chosen.length < 2) throw new Error("Selected lines are too long to voice together")

  const statusKeys = chosen.map((c) => ttsStatusKey(c.id))
  const setAll = (s: Parameters<typeof setTtsStatus>[1]) => { for (const k of statusKeys) setTtsStatus(k, s) }

  const voice = resolveCastVoice(settings, chosen[0])
  const provider = voice.provider ?? resolveTtsProvider(settings)
  const joined = chosen.map((c) => c.translated.trim()).join(SEPARATOR)
  const getSyncToken = audioSyncTokenFetcherForSession(session)
  // AQU-1978: the languages of the lanes this clip performs, not the retired
  // project-level pair (AQU-1594/1595), which is empty on a new project.
  const targetLanguage = laneLanguageForTag(args.targetLang ?? "", project.lanes) ?? undefined
  const sourceLanguage = sourceLaneLanguage(project.lanes) ?? undefined

  // AQU-2492 (review, Nov 9): voicing lines together left no Undo step, so
  // ⌘Z after it undid something else. It is ONE step: on every line the
  // clip is an added voice, and Undo takes it away again and gives the line
  // back the voice that played before it, with the added-voice rules (a
  // line whose voice someone has approved or worked on since keeps it).
  // Finding 15 (same review): recorded as it STARTS, waiting on it, so ⌘Z
  // pressed during the seconds it takes waits for it and undoes it, never an
  // older step (whose Redo it would then have cleared). The clip's id is
  // filled in when it lands; a failed run drops the step.
  let landed: (ok: boolean) => void = () => {}
  const stepId = recordGroup(
    { labelKey: "editor.history.stepVoiceTogether", fileId },
    chosen.map((c) => ({
      kind: "take.add",
      data: {
        cellId: c.id,
        audioId: "",
        slot: GENERATED_VOICE_SLOT,
        selectedBefore: playingInSlot(c, GENERATED_VOICE_SLOT),
        // Finding 13: attached whole. Once the divider editor (or anyone)
        // sets the line's slice, the Undo is skipped as "changed since" —
        // never applied over the slices.
        window: {},
      } satisfies TakeAddData,
      labelKey: TAKE_ADD_LABELS.generate,
      fileId,
    })),
    { pending: new Promise<boolean>((resolve) => { landed = resolve }) },
  )

  setAll({ kind: "synthesizing" })
  try {
    let audioId: string
    let ext: string
    let url: string
    // The server-side branch sets the stored clip's type; the client-synth
    // branch overrides when it compresses.
    let combinedMime = "audio/wav"

    if (isServerTtsProvider(provider)) {
      // Server-side (Inworld, or ElevenLabs with the user's key): one call for
      // the whole joined clip; the worker stores it and returns its id.
      onProgress?.("Synthesizing combined clip…")
      const engine = effectiveTtsProvider(provider)
      const server = await synthesizeServerTts({
        provider: engine,
        voice: engine === "elevenlabs" ? withProjectElevenLabsModel(normalizeVoiceForProvider(voice, engine), settings) : voice,
        projectId: project.id,
        fileId,
        cellId: chosen[0].id,
        text: joined,
        targetLanguage,
        getSyncToken,
      })
      audioId = server.result.audioId
      ext = server.ext
      combinedMime = server.mimeType
      url = server.result.url
    } else {
      onProgress?.("Synthesizing combined clip…")
      const ttsBlob = await synthesizeForCell(joined, {
        projectTtsSettings: settings,
        cellVoiceId: voice.id,
        geminiContext: {
          sourceLanguage,
          targetLanguage,
          original: effectiveSourceText(chosen[0]),
          context: chosen[0].context,
          // AQU-2408: no cellLabel — a typed label is not voice direction.
        },
        onProgress: (p) => setAll(
          p.status === "ready" || (p.total > 0 && p.loaded >= p.total)
            ? { kind: "synthesizing" }
            : { kind: "loading", loaded: p.loaded, total: p.total, file: p.file },
        ),
      })

      // FORTIFY: combined "voice together" clips are the LARGEST client-
      // synth generations in the app (up to 12 cells of prosody in one
      // file) and were still uploading raw WAV after the compression round
      // shipped — the exact block generate-voice.ts uses, same fallback.
      const baseId = buildAudioId(chosen[0].id)
      let uploadBlob = ttsBlob
      ext = "wav"
      combinedMime = "audio/wav"
      if (canEncodeOpus()) {
        try {
          const samples = await decodeToMono48k(new Uint8Array(await ttsBlob.arrayBuffer()))
          const encoded = await encodeMonoToWebmOpus(samples, TARGET_RATE)
          uploadBlob = encoded.blob
          combinedMime = encoded.mimeType
          ext = encoded.ext
        } catch (e) {
          console.warn("[combined-voice] opus compress failed; uploading WAV", e)
        }
      }
      const res = await uploadCellAudio({ projectId: project.id, fileId, audioId: baseId, ext, blob: uploadBlob, getSyncToken })
      audioId = res.audioId
      url = res.url
      // Local-first: the exact playable bytes are in hand — stock the byte
      // cache so first playback/peaks/transcription need no re-download.
      void audioCachePutBlob(res.audioId, ext, uploadBlob)
      // Meeting note (2026-08-05): keep the original WAV obtainable — same
      // base id, ext "wav", unattached, best-effort (see lossless-sibling).
      if (ext === "webm") {
        void uploadLosslessSiblingBestEffort({
          projectId: project.id,
          fileId,
          audioId: baseId,
          wavBlob: ttsBlob,
          getSyncToken,
        })
      }
    }
    const objectName = `${audioId}.${ext}`

    // Attach the shared clip to every cell (untrimmed). The boundary editor
    // sets each cell's slice afterward.
    for (const c of chosen) {
      await emitCellAudioAttach({
        projectId: project.id,
        fileId,
        cellId: c.id,
        audioId: objectName,
        url,
        slot: "generatedVoice",
        mimeType: combinedMime,
        voiceId: voice.id,
        // AQU-1591: a generated voice is a performance of ONE language, so it
        // belongs to the lane it was generated in. Without the tag it landed in
        // the default lane and was heard there instead.
        ...(args.targetLang ? { targetLang: args.targetLang } : {}),
        // AQU-1572: one event per cell the clip was attached to, matching the
        // per-cell shape of every other audio event.
        audioOrigin: "generate",
        surface: "voice-together",
        author: username,
      })
      // AQU-2491 (review, Nov 9): its own place, the line's start, so it never
      // reads one an older recording left on the line.
      await placeNewTake({
        projectId: project.id, fileId, cellId: c.id, audioId: objectName, place: bornTakePlace(c),
        ...(args.targetLang ? { targetLang: args.targetLang } : {}),
        author: username,
      })
    }
    notifyAudioAttachmentsChanged(fileId)
    // AQU-2492: the step names the clip now that it exists.
    if (stepId) {
      completeStep(stepId, (data) => ({
        steps: (data as { steps: StepRecord<TakeAddData>[] }).steps.map((part) => ({ ...part, data: { ...part.data, audioId: objectName } })),
      }))
    }
    landed(true)
    setAll({ kind: "idle" })
    return {
      audioId: objectName,
      url,
      voiceId: voice.id,
      cells: chosen,
      truncated,
    }
  } catch (e) {
    landed(false)
    setAll({ kind: "error", message: e instanceof Error ? e.message : String(e) })
    throw e
  }
})
