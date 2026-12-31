// Generate a cell's voice audio and attach it durably.
//
//   synthesize (Gemini/MMS TTS) → if the resolved voice is a library voice
//   (libraryVoiceId set), re-voice the TTS output into it via the voice forge
//   (RVC) → upload to R2 → emit cell.audio.attach (generatedVoice slot).
//
// Replaces the ripped synth-and-attach.ts path. Returns the playable blob so
// the caller can play immediately without a second fetch (for library voices
// the blob is the converted clip, fetched back from R2).

import { synthesizeForCell } from "./tts"
import { GENERATED_VOICE_SLOT } from "@/lib/timeline/track-slots"
import { canEncodeOpus, encodeMonoToWebmOpus } from "./opus-encode"
import { decodeToMono48k, TARGET_RATE } from "./decode-mono"
import { audioCachePutBlob } from "./bytes-cache"
import { resolveVoice } from "./voices"
import {
  effectiveTtsProvider,
  isServerTtsProvider,
  normalizeVoiceForProvider,
  resolveTtsProvider,
} from "./tts-providers"
import { buildAudioId, uploadCellAudio, fetchCellAudio } from "./upload"
import { uploadLosslessSiblingBestEffort } from "./lossless-sibling"
import { audioSyncTokenFetcherForSession } from "./sync-token-fetcher"
import { convertToLibraryVoice } from "./voice-clone"
import { emitCellAudioAttach } from "@/lib/sync/events-emit"
import { playingInSlot, recordTakeAdded } from "@/lib/history/take-steps"
import { placeNewTake, placedFields, type TakePlace } from "./new-take-place"
import { injectOptimisticAudioAttachment, notifyAudioAttachmentsChanged } from "./audio-attachments-bus"
import { probeDurationMsSafe } from "@/lib/import"
import { lineKey, onLine } from "./voice-runs"
import { LineGoneError, putBackChoice, type FollowedLine, type LineTakes } from "./live-line"
import { synthesizeServerTts } from "./server-tts"
import { lineDeliveryFor, withLineDelivery } from "./line-delivery"
import { withProjectElevenLabsModel } from "./elevenlabs/settings"
import type { FrontierSession } from "@/lib/frontier/types"
import type { TelemetrySurface } from "@/lib/cell-telemetry"
import type { LineDelivery, ProjectTtsSettings } from "@/lib/parsers/types"
import type { GeminiTtsContext } from "./gemini-tts"
import type { SynthOptions } from "./tts"

export interface GenerateAndAttachArgs {
  /**
   * AQU-646 stage 3: which TRACK the voice lands on, as a storage slot.
   *
   * Defaults to `"generatedVoice"` — the default dub row's, unchanged. An added
   * track passes its own id: its ONE slot holds recorded and generated takes
   * alike, so a voice generated there simply becomes that track's selected
   * take, deselecting whatever held it, through the per-(cell, slot) rule the
   * server already enforces. No slot-juggling, because there is nothing to
   * juggle against.
   */
  slot?: string
  projectId: string
  fileId: string
  cellId: string
  text: string
  projectTtsSettings?: ProjectTtsSettings
  /** AQU-2577: this run's delivery for the line, over the one stored in the settings. */
  lineDelivery?: LineDelivery
  cellVoiceId?: string
  geminiContext?: GeminiTtsContext
  session: FrontierSession
  /** Frontier username — author of the cell.audio.attach event. */
  username: string
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** Round 8c: TTS is a TAKE — its permanent name, set at birth. */
  label?: string
  onProgress?: SynthOptions["onProgress"]
  /** AQU-1572: where the generation was asked for ("recorder", "cell"…). Telemetry only. */
  surface?: TelemetrySurface
  /** Decision 11: record an Undo step for the new take, naming the take that
   *  played in its slot before. Omitted by bulk runs, which record none. */
  history?: { selectedBefore: string | null }
  /** AQU-2491 (review, Nov 9): the voice's own place, `bornTakePlace(line)`:
   *  its line's start on a line with times, so a place an older recording left
   *  on the line can't pull it early. */
  place?: TakePlace | null
  /** AQU-2924: a run's Stop, for a line waiting to try again. */
  signal?: AbortSignal
  /** AQU-2924: the line, followed since the run began, by a run that is on it
   *  (`onLine`). Without it, this waits for the line itself. */
  line?: FollowedLine
  /** AQU-2924: names the take as it lands, by the takes the line has then.
   *  Over `label`. */
  labelFor?: (takes: LineTakes | undefined) => string
}

/** AQU-2924: `args` as the line stands when the new take lands on it, and what
 *  its slot goes back to when a take was chosen on it meanwhile. */
function landOn(args: GenerateAndAttachArgs, audioId: string): { args: GenerateAndAttachArgs; putBack?: string | null } {
  const { line } = args
  if (!line) return { args }
  if (line.gone()) throw new LineGoneError()
  const slot = args.slot ?? GENERATED_VOICE_SLOT
  const takes = line.takes()
  const putBack = line.putBack(slot)
  line.made(audioId)
  return {
    args: {
      ...args,
      ...(args.labelFor ? { label: args.labelFor(takes) } : {}),
      ...(args.history ? { history: { selectedBefore: playingInSlot(takes, slot) } } : {}),
    },
    putBack,
  }
}

/** AQU-2924: a take chosen on the line meanwhile keeps its slot. */
function keepChoice(args: GenerateAndAttachArgs, putBack: string | null | undefined): Promise<void> {
  return putBackChoice({
    projectId: args.projectId, fileId: args.fileId, cellId: args.cellId,
    slot: args.slot ?? GENERATED_VOICE_SLOT, author: args.username,
    ...(args.targetLang ? { targetLang: args.targetLang } : {}),
  }, putBack)
}

/** AQU-2491 (review, Nov 9): the new voice's own place, right after its attach. */
function placeGenerated(args: GenerateAndAttachArgs, audioId: string): Promise<string | null> {
  return placeNewTake({
    projectId: args.projectId,
    fileId: args.fileId,
    cellId: args.cellId,
    audioId,
    place: args.place,
    ...(args.targetLang ? { targetLang: args.targetLang } : {}),
    author: args.username,
  })
}

export interface GenerateAndAttachResult {
  audioId: string
  /** frontier-audio://<id>.<ext> stored on the attachment. */
  url: string
  /** Playable bytes (converted clip for library voices, TTS output otherwise).
   *  AQU-2924: on its own promise. The take is on the line by now, so a slow or
   *  failed download is not the voice failing. */
  blob: Promise<Blob>
}

export async function generateAndAttachCellVoice(args: GenerateAndAttachArgs): Promise<GenerateAndAttachResult> {
  if (args.line) return speakAndAttach(args)
  const key = lineKey({ id: args.cellId, fileId: args.fileId }, args.targetLang)
  const made = await onLine(key, () => speakAndAttach(args), { signal: args.signal })
  args.signal?.throwIfAborted()
  return made!
}

async function speakAndAttach(asked: GenerateAndAttachArgs): Promise<GenerateAndAttachResult> {
  let args = asked
  const text = args.text.trim()
  if (!text) throw new Error("Cell has no text to synthesize")
  /** AQU-2924: what to say, read as it is sent. */
  const wordsNow = (): string => {
    if (args.line?.gone()) throw new LineGoneError()
    const now = (args.line?.text() ?? text).trim()
    if (!now) throw new Error("Cell has no text to synthesize")
    return now
  }

  const rawVoice = resolveVoice(args.projectTtsSettings, args.cellVoiceId)
  // Resolve the effective engine: a voice with no provider falls back to the
  // project default (Inworld), which must still route server-side. Leftover
  // OmniVoice / Kokoro ids remap here so generate never hits a removed engine.
  const provider = effectiveTtsProvider(
    rawVoice.provider ?? resolveTtsProvider(args.projectTtsSettings),
  )
  // AQU-2698: a voice with no model of its own speaks with the project's.
  const voice = withProjectElevenLabsModel(
    normalizeVoiceForProvider(rawVoice, provider, { targetLanguage: args.geminiContext?.targetLanguage }),
    args.projectTtsSettings,
  )
  const getSyncToken = audioSyncTokenFetcherForSession(args.session)

  // Inworld and ElevenLabs are server-side: the sync-worker synthesizes,
  // stores the clip in R2, and returns its id — no client synth, no upload.
  // Branch out entirely.
  if (isServerTtsProvider(provider)) {
    // AQU-2577: this line's own delivery (speed, tags) over its voice's. The
    // take is still attributed to `voice`; only what is spoken differs.
    const delivery = args.lineDelivery ?? lineDeliveryFor(args.projectTtsSettings, args.cellId)
    const spoken = withLineDelivery(voice, text, delivery)
    const { result, ext: serverExt, mimeType: serverMime } = await synthesizeServerTts({
      provider,
      voice: spoken.voice,
      projectId: args.projectId,
      fileId: args.fileId,
      cellId: args.cellId,
      text: spoken.text,
      targetLanguage: args.geminiContext?.targetLanguage,
      getSyncToken,
      ...(args.signal ? { signal: args.signal } : {}),
      currentText: () => withLineDelivery(voice, wordsNow(), delivery).text,
    })
    // A Voice library voice has no TTS timbre of its own: the stock voice reads
    // the line in the target language, then the voice forge re-voices that clip
    // into the character. RVC keeps the clip's length, so the duration holds.
    let objectName = result.objectName
    let audioUrl = result.url
    let audioId = result.audioId
    if (voice.libraryVoiceId) {
      const conv = await convertToLibraryVoice({
        projectId: args.projectId,
        fileId: args.fileId,
        libraryVoiceId: voice.libraryVoiceId,
        sourceAudioId: result.objectName,
        getSyncToken,
      })
      objectName = `${conv.audioId}.${conv.ext}`
      audioUrl = conv.url
      audioId = conv.audioId
    }
    const landing = landOn(args, objectName)
    args = landing.args
    const attachEventId = await emitCellAudioAttach({
      projectId: args.projectId,
      fileId: args.fileId,
      cellId: args.cellId,
      audioId: objectName,
      url: audioUrl,
      durationMs: Math.round(result.durationSeconds * 1000),
      slot: args.slot ?? GENERATED_VOICE_SLOT,
      mimeType: voice.libraryVoiceId ? "audio/wav" : serverMime,
      voiceId: voice.id,
      // AQU-2698: the model that spoke it. A character voice's take is the
      // voice forge's, not the reader's, so it carries none.
      ...(provider === "elevenlabs" && !voice.libraryVoiceId && voice.elevenLabs?.modelId ? { voiceModel: voice.elevenLabs.modelId } : {}),
      ...(args.label ? { label: args.label } : {}),
      ...(args.targetLang ? { targetLang: args.targetLang } : {}),
      // AQU-1572
      audioOrigin: "generate",
      ttsProvider: provider,
      surface: args.surface,
      author: args.username,
    })
    const placeEventId = await placeGenerated(args, objectName)
    // Round 8: shadow-inject so the sparkle chip appears at its real length
    // instantly — the notify's refetch would otherwise read pre-flush state.
    injectOptimisticAudioAttachment(args.fileId, args.cellId, {
      audioId: objectName,
      url: audioUrl,
      slot: args.slot ?? GENERATED_VOICE_SLOT,
      mimeType: voice.libraryVoiceId ? "audio/wav" : serverMime,
      voiceId: voice.id,
      ...(provider === "elevenlabs" && !voice.libraryVoiceId && voice.elevenLabs?.modelId ? { voiceModel: voice.elevenLabs.modelId } : {}),
      referenceAudioId: null,
      durationMs: Math.round(result.durationSeconds * 1000),
      label: args.label ?? null,
      trimStartMs: null,
      trimEndMs: null,
      ...placedFields(args.place, placeEventId),
    }, placeEventId ?? attachEventId, { claimSelection: landing.putBack === undefined })
    await keepChoice(args, landing.putBack)
    notifyAudioAttachmentsChanged(args.fileId)
    // The take that was attached: the re-voiced clip for a character voice,
    // or the server-synthesized ElevenLabs take.
    recordGenerated(args, objectName)
    const playExt = voice.libraryVoiceId ? "wav" : serverExt
    const blob = fetchCellAudio({
      projectId: args.projectId,
      fileId: args.fileId,
      audioId,
      ext: playExt,
      getSyncToken,
    }).then((bytes) => new Blob([bytes as BlobPart], { type: voice.libraryVoiceId ? "audio/wav" : serverMime }))
    blob.catch(() => {}) // for whoever plays it to handle
    return { audioId: objectName, url: audioUrl, blob }
  }

  // 1. Multilingual TTS.
  const ttsBlob = await synthesizeForCell(wordsNow(), {
    currentText: wordsNow,
    projectTtsSettings: args.projectTtsSettings,
    cellVoiceId: args.cellVoiceId,
    geminiContext: args.geminiContext,
    onProgress: args.onProgress,
  })

  let audioId: string
  let ext: string
  let url: string
  let playable: Blob
  // Library conversions come back from the worker as WAV; the plain-TTS branch
  // overrides this when it compresses.
  let generatedMimeType = "audio/wav"
  /** Sample-exact duration from the opus encoder, when that path ran. */
  let encodedDurationMs: number | null = null

  if (voice.libraryVoiceId) {
    // 2a. Library voice: re-voice TTS output into the character or trained
    // voice (voice forge). The worker writes the converted wav to R2 and
    // returns its id; fetch it back so we can play the actual converted audio
    // (not the pre-conversion TTS).
    const conv = await convertToLibraryVoice({
      projectId: args.projectId,
      fileId: args.fileId,
      libraryVoiceId: voice.libraryVoiceId,
      source: ttsBlob,
      getSyncToken,
    })
    audioId = conv.audioId
    ext = conv.ext
    url = conv.url
    const bytes = await fetchCellAudio({
      projectId: args.projectId,
      fileId: args.fileId,
      audioId: conv.audioId,
      ext: conv.ext,
      getSyncToken,
    })
    playable = new Blob([bytes as BlobPart], { type: "audio/wav" })
  } else {
    // 2b. Plain TTS. Smooth-playback round: compress before upload — raw WAV
    // is ~14× the size of the webm/opus mic takes already use, and generated
    // voices were the single biggest reason projects grew heavy. WebCodecs
    // encodes many× realtime; where it's unavailable (or the clip defeats
    // decode) fall back to uploading the WAV as before — a size regression,
    // never a broken generation. Existing WAV clips are untouched.
    const baseId = buildAudioId(args.cellId)
    let uploadBlob = ttsBlob
    let uploadMime = "audio/wav"
    ext = "wav"
    if (canEncodeOpus()) {
      try {
        const samples = await decodeToMono48k(new Uint8Array(await ttsBlob.arrayBuffer()))
        const encoded = await encodeMonoToWebmOpus(samples, TARGET_RATE)
        uploadBlob = encoded.blob
        uploadMime = encoded.mimeType
        ext = encoded.ext
        // FORTIFY: the encoder's duration is sample-exact — re-probing the
        // blob with a media element (which can time out and leave the chip
        // "length unknown") threw away a value we had in hand.
        encodedDurationMs = encoded.durationMs
      } catch (e) {
        // FORTIFY: never silent — a browser whose AudioEncoder rejects the
        // opus config would otherwise fall back to WAV on EVERY generation,
        // invisibly, forever.
        console.warn("[generate-voice] opus compress failed; uploading WAV", e)
      }
    }
    const res = await uploadCellAudio({
      projectId: args.projectId,
      fileId: args.fileId,
      audioId: baseId,
      ext,
      blob: uploadBlob,
      getSyncToken,
    })
    audioId = res.audioId
    url = res.url
    playable = uploadBlob
    generatedMimeType = uploadMime
    // Meeting note (2026-08-05): the original WAV stays obtainable — uploaded
    // best-effort under the SAME id with ext "wav", unattached (a second
    // attachment row would read as a duplicate take). Lossless export and the
    // original-quality playback toggle find it by ext-swap convention. Only
    // when the primary went out compressed; fire-and-forget so the attach is
    // never delayed and a sibling failure never fails the generation.
    if (ext === "webm") {
      void uploadLosslessSiblingBestEffort({
        projectId: args.projectId,
        fileId: args.fileId,
        audioId: baseId,
        wavBlob: ttsBlob,
        getSyncToken,
      })
    }
  }

  // FORTIFY: local-first parity with mic and denoised takes — the exact
  // playable bytes are in hand, so stock the byte cache. Without this, the
  // very first Media-lens playback / peaks / transcription of a just-generated
  // clip re-downloaded from R2 (and parked the verse in "loading" for it).
  void audioCachePutBlob(audioId, ext, playable)

  // 3. Attach durably (generatedVoice slot). The bus poke surfaces it via the
  // per-file read; the WS broadcast does the same for collaborators.
  // Round 6: probe the clip's duration so its Target-track chip renders at
  // the generated audio's real length (best-effort).
  const objectName = `${audioId}.${ext}`
  const generatedDurationMs = encodedDurationMs ?? (await probeDurationMsSafe(playable))
  const landing = landOn(args, objectName)
  args = landing.args
  const attachEventId = await emitCellAudioAttach({
    projectId: args.projectId,
    fileId: args.fileId,
    cellId: args.cellId,
    audioId: objectName,
    url,
    slot: args.slot ?? GENERATED_VOICE_SLOT,
    mimeType: generatedMimeType,
    voiceId: voice.id,
    ...(generatedDurationMs != null ? { durationMs: generatedDurationMs } : {}),
    ...(args.label ? { label: args.label } : {}),
    ...(args.targetLang ? { targetLang: args.targetLang } : {}),
    // AQU-1572
    audioOrigin: "generate",
    ttsProvider: provider,
    surface: args.surface,
    author: args.username,
  })
  const placeEventId = await placeGenerated(args, objectName)
  // Round 8: shadow-inject (see the hosted-TTS branch's comment).
  injectOptimisticAudioAttachment(args.fileId, args.cellId, {
    audioId: objectName,
    url,
    slot: args.slot ?? GENERATED_VOICE_SLOT,
    mimeType: generatedMimeType,
    voiceId: voice.id,
    referenceAudioId: null,
    durationMs: generatedDurationMs ?? null,
    label: args.label ?? null,
    trimStartMs: null,
    trimEndMs: null,
    ...placedFields(args.place, placeEventId),
  }, placeEventId ?? attachEventId, { claimSelection: landing.putBack === undefined })
  await keepChoice(args, landing.putBack)
  notifyAudioAttachmentsChanged(args.fileId)
  recordGenerated(args, objectName)

  return { audioId: objectName, url, blob: Promise.resolve(playable) }
}

/** Decision 11: the generated take is an Undo step, when the caller asks. */
function recordGenerated(args: GenerateAndAttachArgs, audioId: string): void {
  if (!args.history) return
  recordTakeAdded(
    "generate",
    { cellId: args.cellId, audioId, slot: args.slot ?? GENERATED_VOICE_SLOT, selectedBefore: args.history.selectedBefore },
    { fileId: args.fileId },
  )
}
