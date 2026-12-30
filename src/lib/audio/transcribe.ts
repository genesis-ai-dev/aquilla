import { usesHostedTranscription } from "./transcription-preference"
// Main-thread orchestrator: audio bytes → 16kHz Float32 PCM → Whisper worker
// → word-level timings. No Y.Doc dependency — timings are written back via the
// Postgres event log (cell.audio.attach with timings payload).
//
// Owns a single worker instance per page so the Whisper model stays cached in
// memory after the first run.

import { requestAiModelConsent, WHISPER_MODEL, AiModelConsentDeniedError } from "./ai-consent"
import { alignChunks } from "./timings"
import { whisperLanguageFromTag } from "./language"
import { noteModelDownloading, noteModelDownloadSettled } from "./prefetch"
import { setTranscribeStatus } from "./transcribe-status"
import { parseFrontierAudioUrl, audioIdSeededWith } from "./upload"
import { audioCacheGet } from "./bytes-cache"
import { getTakeBytes } from "./take-bytes"
import { applyCorrections } from "./transcript-corrections"
import { loadTranscriptCorrections } from "@/lib/store/transcript-corrections-store"
import { makeAudioSyncTokenFetcher } from "./sync-token-fetcher"
import { cardPiecesOf, clipTag } from "./take-parts"
import { takeOrderKnown } from "@/lib/sync/piece-order"
import { keepSpans, resolvePcmWindow, type KeepSpan, type PcmTrimWindow } from "./pcm-window"
import { hasSharedClipPcm, sharedClipWindow } from "./shared-clip-pcm"
import { decodeSharedClipPcm } from "./shared-clip-decode"
import { emitCellAudioAttach, InsufficientRoleError } from "@/lib/sync/events-emit"
import { denialMessage } from "@/lib/permissions/denial"
import { injectOptimisticAudioWords } from "@/lib/audio/audio-attachments-bus"
import type { WordTiming } from "@/lib/codex-editor/types"
import { wasTakeUndone } from "./undone-takes"
import { t } from "@/lib/i18n/standalone"
import { transcribeHosted, type ZeroShotCellContext } from "./transcribe-hosted"
import type { TranscriptionModel } from "./transcription-model"
import type {
  ResultMessage,
  ErrorMessage,
  ProgressMessage,
  TranscribeRequest,
  ReleaseRequest,
} from "./whisper-worker"
import type { CellData } from "@/hooks/useCells"
import type { FrontierSession } from "@/lib/frontier/types"

export interface TranscriptionProgress {
  status: string
  file: string
  loaded: number
  total: number
}

export interface TranscriptionResult {
  text: string
  /** `clip`: with `TranscriptionOptions.clips`, which of them it was said in;
   *  `start`/`end` are then on that recording's own clock. */
  chunks: Array<{ text: string; start: number; end: number; clip?: number }>
  /** Hosted only: the model the server actually ran. */
  model?: string
  /** Hosted Omnilingual: the word times were spread, not aligned. */
  timingsApproximate?: boolean
  /** AQU-1681: hosted transcription says whether `chunks` are words or
   *  whole segments. Absent from older servers and from on-device Whisper. */
  granularity?: "word" | "segment" | "none"
}

export interface TranscriptionOptions {
  session?: FrontierSession | null
  projectId?: string
  language?: string
  /** The lane's raw language tag, for the hosted path (the server routes by
   *  it). `language` is the Whisper-mapped code the local worker needs. */
  languageTag?: string
  /** A take on a cell: what a zero-shot hosted run draws its examples from. */
  zeroShot?: ZeroShotCellContext
  /** A hosted zero-shot run is waiting for the model to start. */
  onWaitingForModel?: (waiting: boolean) => void
  model?: string
  /** Hosted only: this run's hosted model, in place of the account's
   *  Preferences choice (`model` above is the on-device model id). */
  hostedModel?: TranscriptionModel
  /** Hosted only: what runs, silently, when a zero-shot `hostedModel` cannot
   *  (see `transcribeHosted`'s `quietFallback`). */
  hostedQuietFallback?: TranscriptionModel
  onProgress?: (p: TranscriptionProgress) => void
  /** AQU-646: transcribe only this window of the clip (shared imported clip →
   *  per-cell segment). Absent = whole clip (recorded takes). */
  trim?: PcmTrimWindow
  /**
   * AQU-1767: only these parts of the trim window are heard (a split take's
   * pieces, seconds from the window's start). The gaps are dropped before ASR,
   * and the word times come back on the window's clock as `trim` alone gives
   * them. Absent = the whole window.
   */
  keep?: readonly KeepSpan[]
  /**
   * AQU-2266: a take of several recordings (a LangQuest version's cards), in
   * the order they play, in place of `bytes`. They are heard as one, in one
   * run, and each word comes back with the clip it was said in.
   */
  clips?: ReadonlyArray<{ bytes: Uint8Array; trim: PcmTrimWindow }>
  /** The Transcribe button. A stored Cancel stays quiet on save, and this
   *  press brings the download prompt back. */
  askAgain?: boolean
  /** AQU-1681: `trim` is one row of a recording shared by many rows, known
   *  by this key. The whole clip is then decoded once for all of them
   *  (shared-clip-pcm.ts) instead of once per row. */
  sharedClipKey?: string
  /** AQU-1681: with `sharedClipKey`, the caller may pass no bytes when the
   *  clip is already decoded; this reads them if it is not after all. */
  loadClipBytes?: () => Promise<Uint8Array>
  /** AQU-2835: with `sharedClipKey`, the whole recording's length, ms, when
   *  known (its attachment's `durationMs`), for the decode-memory check. */
  clipDurationMs?: number | null
  /** AQU-1681: hosted only — wait out the per-user limit instead of failing
   *  (see `HostedTranscriptionOptions.onRateLimited`). */
  onRateLimited?: (retryAfterSeconds: number) => Promise<void>
}

const WHISPER_SAMPLE_RATE = 16000

const AudioCtxCtor =
  typeof window !== "undefined"
    ? (window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)
    : null

let workerPromise: Promise<Worker> | null = null
let workerSeq = 0

async function getWorker(): Promise<Worker> {
  if (workerPromise) return workerPromise
  workerPromise = (async () => {
    const mod = await import("./whisper-worker?worker")
    const Ctor = mod.default as new () => Worker
    return new Ctor()
  })()
  workerPromise.catch(() => { workerPromise = null })
  return workerPromise
}

/** @internal — test-only. Pass null to restore the real (dynamically imported) worker. */
export function __setWhisperWorkerForTests(worker: Worker | null): void {
  workerPromise = worker ? Promise.resolve(worker) : null
}

/**
 * AQU-929: deliberately tear the Whisper session down. The worker keeps the
 * model loaded between runs on purpose (re-initialising per cell would be a
 * large regression for bulk transcribe), so this is the explicit hook for
 * giving that memory back — e.g. when a low-memory device is done transcribing.
 * The next transcribe transparently reloads the model from the browser cache.
 */
export async function releaseTranscriber(): Promise<void> {
  if (!workerPromise) return
  const worker = await workerPromise.catch(() => null)
  worker?.postMessage({ type: "release" } satisfies ReleaseRequest)
}

export type { PcmTrimWindow }

/**
 * AQU-646: slice a 16 kHz mono PCM buffer to a trim window. Exported for
 * tests. Out-of-range/absent edges clamp to the clip bounds; an inverted or
 * empty window returns the full clip (defensive — better a long transcript
 * than none).
 */
export function slicePcmToTrim(pcm: Float32Array, trim?: PcmTrimWindow): Float32Array {
  const win = resolvePcmWindow(pcm.length, WHISPER_SAMPLE_RATE, trim)
  if (win.isFull) return pcm
  return pcm.slice(win.start, win.end)
}

/** Downmix (and window) a decoded 16 kHz buffer into exactly the samples we need. */
function extractMonoWindow(buffer: AudioBuffer, trim?: PcmTrimWindow): Float32Array {
  const win = resolvePcmWindow(buffer.length, buffer.sampleRate, trim)
  const out = new Float32Array(win.length)
  if (buffer.numberOfChannels === 1) {
    buffer.copyFromChannel(out, 0, win.start)
    return out
  }
  // Downmix by averaging channels, one channel-sized scratch buffer at a time —
  // never the whole multi-channel clip at once.
  const scratch = new Float32Array(win.length)
  const n = buffer.numberOfChannels
  for (let ch = 0; ch < n; ch++) {
    buffer.copyFromChannel(scratch, ch, win.start)
    for (let i = 0; i < win.length; i++) out[i] += scratch[i] / n
  }
  return out
}

/**
 * Fallback resample for browsers that decode at their own rate regardless of
 * the context we asked for. Renders **only the trim window** (AQU-929) — the
 * old code rendered the whole clip at 16 kHz and then threw most of it away,
 * so a chapter-length shared clip paid full-clip cost for every one of its
 * sections.
 */
async function resampleWindowTo16k(buffer: AudioBuffer, trim?: PcmTrimWindow): Promise<Float32Array> {
  const win = resolvePcmWindow(buffer.length, buffer.sampleRate, trim)
  const startSec = win.start / buffer.sampleRate
  const durationSec = win.length / buffer.sampleRate
  const targetLen = Math.max(1, Math.ceil(durationSec * WHISPER_SAMPLE_RATE))
  const offline = new OfflineAudioContext(1, targetLen, WHISPER_SAMPLE_RATE)
  const src = offline.createBufferSource()
  src.buffer = buffer
  src.connect(offline.destination)
  src.start(0, startSec, durationSec)
  const rendered = await offline.startRendering()
  const out = new Float32Array(rendered.length)
  rendered.copyFromChannel(out, 0, 0)
  return out
}

export async function audioBytesToWhisperPcm(bytes: Uint8Array, trim?: PcmTrimWindow): Promise<Float32Array> {
  if (!AudioCtxCtor) throw new Error("Web Audio API unavailable")
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)

  // AQU-929: decode straight into a 16 kHz context so decodeAudioData resamples
  // *during* decode. Decoding at the device rate materialised a 48 kHz stereo
  // AudioBuffer (~6x the bytes of the mono 16 kHz PCM Whisper actually wants)
  // and then held it alive alongside a full-length resample render — the two
  // together are the bulk of the peak this ticket is about.
  let ctx: AudioContext
  try {
    ctx = new AudioCtxCtor({ sampleRate: WHISPER_SAMPLE_RATE })
  } catch {
    // Some browsers reject non-native context rates; fall back to the default
    // rate and resample the window below.
    ctx = new AudioCtxCtor()
  }
  let buffer: AudioBuffer
  try {
    buffer = await ctx.decodeAudioData(copy.buffer as ArrayBuffer)
  } finally {
    void ctx.close()
  }

  if (buffer.sampleRate === WHISPER_SAMPLE_RATE) return extractMonoWindow(buffer, trim)
  return resampleWindowTo16k(buffer, trim)
}

/**
 * A recording's bytes for transcription: this device's cache first (a take
 * that has not finished uploading is there and nowhere else), else the
 * sync-worker, written through to the cache for the next row or the player.
 */
export async function readClipBytes(args: {
  projectId: string
  fileId: string
  audioId: string
  ext: string
  session: FrontierSession | null
  /** AQU-2837: Cancel. */
  signal?: AbortSignal
  /** AQU-2837: the download's bytes so far (nothing when it was on this device). */
  onProgress?: (received: number, total: number | null) => void
}): Promise<Uint8Array> {
  // AQU-2835: through the one take reader (cache, then a stall-limited
  // download, then the cache again).
  return getTakeBytes({
    projectId: args.projectId,
    fileId: args.fileId,
    audioId: args.audioId,
    ext: args.ext,
    getSyncToken: makeAudioSyncTokenFetcher(() => args.session),
    ...(args.signal ? { signal: args.signal } : {}),
    ...(args.onProgress ? { onProgress: args.onProgress } : {}),
  })
}

/**
 * AQU-2266: several clips' kept parts as one buffer, and a stretch of that
 * buffer back on the clock of the clip it was said in (the one its middle is
 * in, kept within what that clip plays).
 */
export function joinClipPcm(
  clips: ReadonlyArray<{ pcm: Float32Array; startSec: number }>,
  sampleRate: number,
): { pcm: Float32Array; place: (start: number, end: number) => { clip: number; start: number; end: number } } {
  const at: number[] = []
  let total = 0
  for (const { pcm } of clips) {
    at.push(total)
    total += pcm.length
  }
  const pcm = new Float32Array(total)
  clips.forEach((c, i) => pcm.set(c.pcm, at[i]))
  return {
    pcm,
    place: (start, end) => {
      const mid = ((start + end) / 2) * sampleRate
      let k = 0
      while (k + 1 < clips.length && mid >= at[k + 1]) k++
      const len = clips[k].pcm.length / sampleRate
      const on = (sec: number) => clips[k].startSec + Math.max(0, Math.min(len, sec - at[k] / sampleRate))
      return { clip: k, start: on(start), end: on(end) }
    },
  }
}

/**
 * Run Whisper on the given audio bytes. Returns the transcript text and
 * word-level timing chunks.
 */
export async function transcribeAudio(
  bytes: Uint8Array,
  opts: TranscriptionOptions = {},
): Promise<TranscriptionResult> {
  let place: ReturnType<typeof joinClipPcm>["place"] | null = null
  const joined = async (): Promise<Float32Array> => {
    // One decode at a time: a decoded recording is large.
    const heard: { pcm: Float32Array; startSec: number }[] = []
    for (const { bytes: clip, trim } of opts.clips!) {
      heard.push({ pcm: await audioBytesToWhisperPcm(clip, trim), startSec: (trim.trimStartMs ?? 0) / 1000 })
    }
    const all = joinClipPcm(heard, WHISPER_SAMPLE_RATE)
    place = all.place
    return all.pcm
  }
  const onClips = (r: TranscriptionResult): TranscriptionResult =>
    place ? { ...r, chunks: r.chunks.map((c) => ({ ...c, ...place!(c.start, c.end) })) } : r
  const toPcm = () => opts.clips ? joined() : opts.sharedClipKey && opts.trim
    ? sharedClipWindow(
        opts.sharedClipKey,
        opts.trim,
        () => (bytes.byteLength > 0 || !opts.loadClipBytes ? bytes : opts.loadClipBytes()),
        // AQU-1886: a long recording is decoded a minute at a time, so the
        // one decode a batch does is itself bounded.
        (whole) => decodeSharedClipPcm(whole, (clip) => audioBytesToWhisperPcm(clip), { clipDurationMs: opts.clipDurationMs }),
      )
    : audioBytesToWhisperPcm(bytes, opts.trim)
  if (usesHostedTranscription(opts.session, opts.projectId)) {
    const kept = keepSpans(await toPcm(), opts.keep, WHISPER_SAMPLE_RATE)
    return onClips(onWindowClock(await transcribeHosted(kept.pcm, {
      jwt: opts.session!.jwt,
      projectId: opts.projectId!,
      username: opts.session!.username,
      language: opts.languageTag ?? opts.language,
      zeroShot: opts.zeroShot,
      onWaitingForModel: opts.onWaitingForModel,
      ...(opts.hostedModel ? { model: opts.hostedModel } : {}),
      ...(opts.hostedQuietFallback ? { quietFallback: opts.hostedQuietFallback } : {}),
      ...(opts.onRateLimited ? { onRateLimited: opts.onRateLimited } : {}),
    }), kept.toWindowSec))
  }
  const consented = await requestAiModelConsent(WHISPER_MODEL, { askAgain: opts.askAgain })
  if (!consented) throw new AiModelConsentDeniedError(WHISPER_MODEL.id)
  const kept = keepSpans(await toPcm(), opts.keep, WHISPER_SAMPLE_RATE)
  return onClips(onWindowClock(await runWhisperOnPcm(kept.pcm, opts), kept.toWindowSec))
}

/** AQU-1767: word times from a joined buffer, put back on the window's clock. */
function onWindowClock(result: TranscriptionResult, toWindowSec: (sec: number) => number): TranscriptionResult {
  return { ...result, chunks: result.chunks.map((c) => ({ ...c, start: toWindowSec(c.start), end: toWindowSec(c.end) })) }
}

/**
 * Hand a prepared 16 kHz mono PCM window to the Whisper worker and await the
 * transcript. Split out from `transcribeAudio` (which needs Web Audio to make
 * the PCM) so the worker hand-off itself is unit-testable.
 *
 * AQU-929: takes **ownership** of `pcm` — the buffer is transferred to the
 * worker, so it is detached on return here.
 */
export async function runWhisperOnPcm(
  pcm: Float32Array,
  opts: TranscriptionOptions = {},
): Promise<TranscriptionResult> {
  const worker = await getWorker()
  const requestId = `t-${++workerSeq}`

  // The first transcribe on a cold cache downloads the Whisper weights inside
  // this worker, then loads them into the ONNX session. Feed that progress
  // into the shared model-status store so the download toast and the
  // memory-load toast light up — same surface the onboarding prefetch uses.
  let sawDownload = false
  let settled = false

  try {
    const result = await new Promise<ResultMessage>((resolve, reject) => {
      const onMessage = (event: MessageEvent<ResultMessage | ErrorMessage | ProgressMessage>) => {
        const msg = event.data
        if (msg.requestId !== requestId) return
        if (msg.type === "progress") {
          opts.onProgress?.({
            status: msg.status,
            file: msg.file,
            loaded: msg.loaded,
            total: msg.total,
          })
          // "done" / "ready" carry no byte total. They still have to reach the
          // store: done opens the memory-load toast, ready closes it.
          if (msg.total > 0 || msg.status === "done" || msg.status === "downloaded" || msg.status === "cached" || msg.status === "ready") {
            if (msg.status !== "ready") sawDownload = true
            noteModelDownloading("whisper", {
              loaded: msg.loaded,
              total: msg.total,
              file: msg.file,
              status: msg.status,
            })
          }
          return
        }
        worker.removeEventListener("message", onMessage)
        if (msg.type === "result") resolve(msg)
        else reject(new Error((msg as ErrorMessage).message))
      }
      worker.addEventListener("message", onMessage)
      const req: TranscribeRequest = {
        type: "transcribe",
        requestId,
        pcm,
        sampleRate: WHISPER_SAMPLE_RATE,
        language: opts.language,
        model: opts.model,
      }
      // AQU-929: transfer the PCM instead of structured-cloning it — a clone
      // means both threads hold a full copy of the clip for the whole run.
      worker.postMessage(req, [pcm.buffer as ArrayBuffer])
    })

    if (sawDownload) { noteModelDownloadSettled("whisper", true); settled = true }
    return { text: result.text, chunks: result.chunks }
  } catch (e) {
    if (sawDownload && !settled) noteModelDownloadSettled("whisper", false)
    throw e
  }
}

export interface TranscribeCellArgs {
  cell: CellData
  session: FrontierSession | null
  projectId: string
  language?: string
  /**
   * The slot the clip actually lives in, from a caller that knows it.
   *
   * AQU-646: the re-attach below assigns `slot` OUTRIGHT and its sibling-
   * deselect is scoped to that slot, so naming the wrong one moves the clip and
   * drops whatever was selected where it lands. The fallback under this is an
   * INFERENCE, and an inference can only ever distinguish the two slots that
   * existed when it was written — a clip in any third slot reads as
   * "recording". Callers that know the slot must say so; the two that don't
   * (the Recording tab's button, the batch runner) are both working on a cell's
   * own selected clip, where the inference is still right.
   *
   * NOT read off the attachment: the recording modal hands transcription a
   * hand-built cell stub, and adding one more field to that stub is how this
   * class of bug has arrived three times already (SUB-49's durationMs, then the
   * trim wipe). An explicit argument cannot be silently omitted by a stub.
   */
  slot?: string
  /**
   * AQU-1462: lane the member is working in. Omitted for the default lane.
   *
   * AQU-1978: the timings ride a re-attach, and the server scopes that
   * re-attach's sibling-deselect to the lane the event names. With no tag it
   * named the `''` lane, so saving a Spanish take's word timings on an old
   * multi-language project deselected the `''` lane's chosen take on that
   * line. Every caller is working in a lane and passes it.
   *
   * Not sent for a SOURCE segment: the shared programme clip is no lane's
   * take, and a source transcription is a shared write (see authorize.ts).
   */
  targetLang?: string
  /** Set by the Transcribe button so a prior Cancel shows the prompt again. */
  askAgain?: boolean
  /** The batch's "Use automatic": this run skips zero-shot whatever the
   *  account chose. */
  forceAutoModel?: boolean
  /** Hosted only: this run's model, in place of the account's Preferences
   *  choice — the Transcribe lens's Fast/Smart picker. */
  hostedModel?: TranscriptionModel
  /** Hosted only: what a zero-shot `hostedModel` falls back to, with no
   *  prompt or toast (see `transcribeHosted`'s `quietFallback`). */
  hostedQuietFallback?: TranscriptionModel
  /** Two-step transcription: what ASR heard (before learned corrections), the
   *  transcript that was stored, and the model that ran. Called once, after
   *  the attach is queued. */
  onTranscribed?: (result: { heard: string; transcript: string; model: string; timings: WordTiming[] }) => void
  /**
   * AQU-1767 (Sam, 2026-10-14): the live pieces of a SPLIT take, in clip order.
   * The take is transcribed whole — every piece, together, and nothing a
   * piece leaves out — and the timings land on `cell.selectedAudioId`.
   */
  pieces?: ReadonlyArray<{ trimStartMs?: number | null; trimEndMs?: number | null }>
  /** AQU-1681: a batch waits out the hosted per-user limit rather than
   *  failing the row (see `HostedTranscriptionOptions.onRateLimited`). */
  onRateLimited?: (retryAfterSeconds: number) => Promise<void>
  /**
   * AQU-1681: this row's words, already recognised as part of a minute-long
   * stretch of the shared recording (transcribe-chunked.ts). The row's audio
   * is then neither read nor sent anywhere; everything after recognition —
   * learned corrections, alignment, the attach that stores the transcript —
   * is exactly as for a row transcribed on its own.
   */
  prerecognised?: TranscriptionResult
}

/**
 * AQU-1767: a split take's pieces as one trim window (first start to last end)
 * and the spans within it that are heard, in seconds from its start. A piece
 * with no end runs to the clip's end.
 */
export function splitTakeWindow(
  pieces: ReadonlyArray<{ trimStartMs?: number | null; trimEndMs?: number | null }>,
): { trim: PcmTrimWindow; keep: KeepSpan[] } {
  const startMs = Math.min(...pieces.map((p) => p.trimStartMs ?? 0))
  const ends = pieces.map((p) => p.trimEndMs ?? null)
  const endMs = ends.some((e) => e == null) ? null : Math.max(...(ends as number[]))
  return {
    trim: { trimStartMs: startMs > 0 ? startMs : null, trimEndMs: endMs },
    keep: pieces.map((p) => ({
      startSec: ((p.trimStartMs ?? 0) - startMs) / 1000,
      endSec: p.trimEndMs == null ? Infinity : (p.trimEndMs - startMs) / 1000,
    })),
  }
}

// Test seam: transcribeCell calls transcribeAudio through this binding so
// unit tests can stub out the Whisper worker (which is dynamically imported).
// Mirrors the __setRootForTests precedent in bytes-cache.ts.
let transcribeAudioImpl: typeof transcribeAudio = transcribeAudio

/** @internal — test-only. Pass null to restore the real implementation. */
export function __setTranscribeAudioForTests(fn: typeof transcribeAudio | null): void {
  transcribeAudioImpl = fn ?? transcribeAudio
}

/**
 * AQU-2375: how one row's transcription ended, so a batch can count what
 * landed and what did not. The per-cell status store cannot: an imported
 * recording's rows share ONE source-clip audioId, so its status is per clip.
 *
 *   done     — the transcript (or a take's word timings) was stored; `words`
 *              may be 0 for a stretch with no speech in it.
 *   failed   — nothing was stored, for the reason in `message`.
 *   skipped  — nothing to do: no recording on the row, or the on-device
 *              model's consent was declined.
 */
export type TranscribeRowOutcome =
  | { kind: "done"; words: number }
  | { kind: "failed"; message: string }
  | { kind: "skipped" }

/**
 * Transcribe a single cell's selected audio. Drives the per-cell
 * transcribe-status store (so CellTranscribeBadge shows progress), then
 * re-emits a cell.audio.attach with the word-level timings so they land in
 * Postgres durably.
 *
 * Returns the word count on success, or 0 if the cell has no audio / consent
 * was denied. Never throws — errors are stored in transcribe-status.
 * A batch that needs to tell a failure from an empty row uses
 * `transcribeCellOutcome`.
 */
export async function transcribeCell(args: TranscribeCellArgs): Promise<number> {
  const outcome = await transcribeCellOutcome(args)
  return outcome.kind === "done" ? outcome.words : 0
}

/** `transcribeCell`, saying how the row ended (AQU-2375). Never throws. */
export async function transcribeCellOutcome(args: TranscribeCellArgs): Promise<TranscribeRowOutcome> {
  const { cell, session, projectId, language, slot: slotArg, targetLang, askAgain, prerecognised } = args
  const audioId = cell.selectedAudioId
  if (!audioId) return { kind: "skipped" }

  // Early guards write an error status instead of returning silently — the
  // Recording tab renders these via CellTranscribeBadge, and a bare `return 0`
  // left the user with a button that did nothing and no explanation.
  const attachment = cell.attachments?.[audioId]
  const attachmentUrl = attachment?.url
  if (!attachmentUrl) {
    const message = t("audio.error.noDownloadableAudio")
    setTranscribeStatus(audioId, { kind: "error", message })
    return { kind: "failed", message }
  }

  const frontier = parseFrontierAudioUrl(attachmentUrl)
  if (!frontier) {
    const message = t("audio.error.notTranscribableLocation")
    setTranscribeStatus(audioId, { kind: "error", message })
    return { kind: "failed", message }
  }

  // AQU-646 / SUB-29: is this the SOURCE CLIP shared by the file's rows, or
  // somebody's take? (See the trim below.) Decided before the bytes are read
  // because, AQU-1681, a source clip already decoded for an earlier row of
  // the batch need not be read at all — for a feature-length recording that
  // read is tens of megabytes per row.
  const isMediaCell = cell.medium === "media"
  const isSourceSegment = isMediaCell && !audioIdSeededWith(audioId, cell.id)
  const sharedClipKey = isSourceSegment ? `${frontier.audioId}.${frontier.ext}` : undefined
  // AQU-1681: nothing to read when the words are already here.
  const clipHeld = prerecognised !== undefined || (sharedClipKey !== undefined && hasSharedClipPcm(sharedClipKey))

  // Local-first (FRO-355): a just-recorded take's bytes live in the OPFS cache
  // even before — or without — a successful R2 upload, so transcription can run
  // offline and while signed out. Only the network fallback needs a JWT, so the
  // sign-in guard moves below the cache probe.
  const cached = clipHeld ? null : await audioCacheGet(frontier.audioId, frontier.ext)
  if (!clipHeld && !cached && !session?.jwt) {
    const message = t("audio.error.signInToTranscribe")
    setTranscribeStatus(audioId, { kind: "error", message })
    return { kind: "failed", message }
  }

  // AQU-2266: a LangQuest version is heard whole, every card in order. Asked of
  // the line, not of the caller, so Transcribe all and the Transcribe view hear
  // it whole too.
  const cards = isSourceSegment || prerecognised ? null : cardPiecesOf(cell.attachments, audioId)
  if (cards && !takeOrderKnown(cards.map((c) => [c.audioId, cell.attachments?.[c.audioId]] as const))) {
    const message = t("error.network.serverError")
    setTranscribeStatus(audioId, { kind: "error", message })
    return { kind: "failed", message }
  }
  const cardClips = cards?.map((c) => parseFrontierAudioUrl(c.url)) ?? []
  if (cardClips.some((c) => !c)) {
    const message = t("audio.error.notTranscribableLocation")
    setTranscribeStatus(audioId, { kind: "error", message })
    return { kind: "failed", message }
  }
  if (!session?.jwt) {
    for (const c of cardClips) {
      if (await audioCacheGet(c!.audioId, c!.ext)) continue
      const message = t("audio.error.signInToTranscribe")
      setTranscribeStatus(audioId, { kind: "error", message })
      return { kind: "failed", message }
    }
  }

  setTranscribeStatus(audioId, { kind: "loading", loaded: 0, total: 0, file: "" })

  const readBytes = async (): Promise<Uint8Array> =>
    cached ?? readClipBytes({ projectId, fileId: cell.fileId, audioId: frontier.audioId, ext: frontier.ext, session })

  const t0 = Date.now()
  try {
    const bytes = clipHeld || cards ? new Uint8Array(0) : await readBytes()
    const clips: { bytes: Uint8Array; trim: PcmTrimWindow }[] = []
    for (const [i, card] of (cards ?? []).entries()) {
      const { audioId: id, ext } = cardClips[i]!
      const att = cell.attachments?.[card.audioId]
      clips.push({
        bytes: await readClipBytes({ projectId, fileId: cell.fileId, audioId: id, ext, session }),
        trim: { trimStartMs: att?.trimStartMs ?? null, trimEndMs: att?.trimEndMs ?? null },
      })
    }

    setTranscribeStatus(audioId, { kind: "transcribing" })

    // AQU-646: imported media segments share one clip — transcribe only this
    // cell's trim window (and, AQU-1210, a take only its kept part). And route
    // the language through the Whisper tag mapper (raw project language names
    // were being fed to transformers.js verbatim; unmapped → auto-detect).
    //
    // SUB-29: "media segment" must mean the SOURCE CLIP is selected — a user
    // can record a take onto a media cell (dubbing), and that take is target
    // speech: whole-clip transcription, timings against the translation, and
    // it must NEVER write the section's source transcription. Provenance
    // comes from the audioId seed (source clip = fileId, takes = cellId).
    // AQU-1210: a TAKE is transcribed through its trim too, so the transcript
    // is of the part that plays — the operator trimmed that silence (or a
    // false start) off for a reason. An untrimmed take is still the whole clip.
    // Unlike a source section, a take's word times stay on the CLIP's clock
    // (WordTiming.t0 is "seconds from the start of the audio clip"), so they
    // are shifted back by the head trim below.
    // AQU-1767: a split take's window runs from its first piece's start to its
    // last piece's end, and only the pieces themselves are kept within it.
    const split = !cards && !isSourceSegment && args.pieces && args.pieces.length > 1 ? splitTakeWindow(args.pieces) : null
    const takeTrim = cards ? undefined : split
      ? split.trim
      : !isSourceSegment && attachment &&
        ((attachment.trimStartMs ?? 0) > 0 || attachment.trimEndMs != null)
        ? { trimStartMs: attachment.trimStartMs ?? null, trimEndMs: attachment.trimEndMs ?? null }
        : undefined
    const trim = isSourceSegment
      ? { trimStartMs: attachment?.trimStartMs ?? null, trimEndMs: attachment?.trimEndMs ?? null }
      : takeTrim
    const takeHeadSec = takeTrim?.trimStartMs ? takeTrim.trimStartMs / 1000 : 0

    const raw = prerecognised ?? await transcribeAudioImpl(bytes, {
      session,
      projectId,
      language: whisperLanguageFromTag(language) ?? undefined,
      // Omnilingual spec §4: the hosted path sends the raw tag and the server
      // decides between Whisper and Omnilingual.
      ...(language ? { languageTag: language } : {}),
      // Zero-shot learns from the lane's takes, so only a take can use it;
      // the shared source clip is no lane's speech.
      ...(!isSourceSegment && session && !args.forceAutoModel ? {
        zeroShot: {
          cellId: cell.id,
          fileId: cell.fileId,
          ...(targetLang ? { lane: targetLang } : {}),
          getSyncToken: makeAudioSyncTokenFetcher(() => session),
        },
      } : {}),
      onWaitingForModel: (waiting) => {
        setTranscribeStatus(audioId, waiting ? { kind: "transcribing", waiting: "model" } : { kind: "transcribing" })
      },
      askAgain,
      ...(args.hostedModel ? { hostedModel: args.hostedModel } : {}),
      ...(args.hostedQuietFallback ? { hostedQuietFallback: args.hostedQuietFallback } : {}),
      trim,
      ...(split ? { keep: split.keep } : {}),
      ...(cards ? { clips } : {}),
      // Read only if the held clip went away in the meantime.
      ...(sharedClipKey && trim ? { sharedClipKey, loadClipBytes: readBytes, clipDurationMs: attachment?.durationMs } : {}),
      ...(args.onRateLimited ? { onRateLimited: args.onRateLimited } : {}),
      onProgress: (p) => {
        setTranscribeStatus(audioId, {
          kind: "loading",
          loaded: p.loaded,
          total: p.total,
          file: p.file,
        })
        if (p.status === "ready" || (p.total > 0 && p.loaded >= p.total)) {
          setTranscribeStatus(audioId, { kind: "transcribing" })
        }
      },
    })

    // AQU-463: replay the corrections a human has already made in this project
    // over the raw ASR output. Whisper is wrong the same way every time in a
    // low-resource language, and the translator has fixed that word before —
    // they should not have to fix it again. Substitutions are token-for-token
    // (see transcript-corrections.ts), so the chunk list keeps its length and
    // the timings below are the ones ASR produced.
    const learned = loadTranscriptCorrections(projectId)
    const result = learned.length > 0
      ? {
          text: applyCorrections(raw.text, learned),
          chunks: raw.chunks.map((c) => ({ ...c, text: applyCorrections(c.text, learned) })),
        }
      : raw

    const wordCount = result.chunks.length

    // Persist timings durably via the Postgres event log — re-attach the same audioId
    // with the word-level timing chunks so the projection writer can store
    // them. start/end must be char offsets into the cell's plain text — the
    // karaoke decoration maps them against the TipTap doc, so align against
    // cell.translated (transcript offsets as fallback when counts mismatch).
    // Sam, Nov 12 (question 44): why the save was refused, when it was. A row
    // whose transcript could not be saved has not been transcribed for anyone
    // to see: it fails, and a run's Retry offers it again.
    let saveRefused = null as { message: string } | null
    const transcriptText = result.text.trim()
    let storedTimings: WordTiming[] = []
    if (result.chunks.length > 0 || (isSourceSegment && transcriptText)) {
      // AQU-646: for SOURCE segments align timings against the transcript itself
      // (there's no target text yet — the transcript IS the text karaoke maps);
      // takes (incl. dub takes on media cells) align against the translation.
      const aligned = alignChunks(result.chunks, isSourceSegment ? transcriptText : cell.translated)
      const timings = takeHeadSec > 0
        ? aligned.map((w) => ({ ...w, t0: w.t0 + takeHeadSec, t1: w.t1 + takeHeadSec }))
        : cards
          ? aligned.map((w, i) => ({ ...w, clip: clipTag(cards[result.chunks[i].clip ?? 0].url) }))
          : aligned
      storedTimings = timings
      // Signed-out transcribes (cache hit) have no session — the emit queues
      // to the local outbox and can throw a role-gate error. That is caught:
      // the row fails with the error (`saveRefused`), and transcribing it
      // again, or a run's Retry, re-emits it. author falls back to "local".
      //
      // AQU-783: AWAIT the attach so the event is durably in the outbox before
      // transcribeCell resolves. The per-cell / timeline / batch completion
      // handlers flush the outbox and revalidate the cell the moment this
      // promise settles; a fire-and-forget emit let that flush race ahead of
      // the IDB write, so the transcript only surfaced after a manual refresh.
      // Decision 11: the take was undone while it was being transcribed. A
      // re-attach would bring it back (see undone-takes.ts), so the timings
      // stay in memory only.
      const asrHeard = raw.text.trim()
      if (!wasTakeUndone(audioId)) await emitCellAudioAttach({
        projectId,
        fileId: cell.fileId,
        cellId: cell.id,
        audioId,
        url: attachmentUrl,
        // SUB-49: a generated-voice clip must not be relocated into the
        // recording slot by transcribing it (the upsert assigns `slot`
        // outright, and the sibling-deselect above it would drop the real
        // take). Follow the clip's own slot — stated by the caller when it
        // knows, inferred only as a fallback. See TranscribeCellArgs.slot for
        // why the inference cannot be trusted once a third slot exists.
        slot: slotArg ?? (audioId === cell.selectedGeneratedVoiceAudioId ? "generatedVoice" : "recording"),
        timings,
        // AQU-2491 (review, Nov 9): the words land on the take that was chosen
        // when this run STARTED, and a run can take a while (a cold model, a
        // long take, a rate-limit wait, a place in "Transcribe all"). By now
        // the person may have recorded a newer take or deleted this one, so
        // the write adds the words and chooses nothing: the line keeps
        // playing what it plays, and a deleted take stays deleted.
        wordsOnly: true,
        // Preserve attachment fields the projection UPSERT would otherwise
        // null out — belt and braces now that the projection COALESCEs them
        // too (SUB-49).
        //
        // The TRIM WINDOW is deliberately not forwarded here, and forwarding it
        // is not a fix anyone should re-add. This attach lands ~800ms after a
        // take is saved, and callers hand `cell` in as a small hand-built stub
        // (see AudioRecordingModal's save) — so `attachment.trimStartMs` was
        // reliably undefined, the field was omitted, and the projection read
        // that omission as "clear it", wiping the window every recorded take
        // had just been given. The window is owned by `cell.audio.trim` now and
        // an attach can no longer clear one, so this event simply cannot reach
        // it. That is the point: correctness here must not depend on a caller
        // remembering to echo a field back.
        ...(attachment?.durationMs != null ? { durationMs: attachment.durationMs } : {}),
        ...(attachment?.voiceId ? { voiceId: attachment.voiceId } : {}),
        ...(attachment?.referenceAudioId ? { referenceAudioId: attachment.referenceAudioId } : {}),
        // AQU-646/SUB-29: only the SOURCE segment carries the transcript — the
        // server lands it on the cell's `transcription` (translatable source
        // text). Takes are target audio and must not write source text; the
        // guard is attachment PROVENANCE, not cell medium, so a dub take
        // recorded onto a media section can never clobber its transcript.
        ...(isSourceSegment && transcriptText ? { transcription: transcriptText } : {}),
        // Two-step transcription: what ASR heard, BEFORE learned corrections,
        // so the pair kept for cleanup shows the real ASR error.
        ...(raw.text.trim() ? { asr: { text: raw.text.trim(), model: raw.model ?? "unknown" } } : {}),
        // AQU-1978: a take's timings are written in the take's own lane, so
        // the re-attach can never deselect another language's take.
        ...(!isSourceSegment && targetLang ? { targetLang } : {}),
        author: session?.username ?? "local",
      }).then((eventId) => {
        // AQU-2654: the take's words, on every surface showing it, from the
        // write just queued — not from a flush and a re-read of the file. A
        // fresh transcription is never an AI cleanup, so the mark goes.
        injectOptimisticAudioWords(cell.fileId, cell.id, audioId, {
          timings,
          ...(asrHeard ? { asrText: asrHeard, asrModel: raw.model ?? "unknown" } : {}),
          transcriptAi: null,
          // AQU-2733: the machine's words now.
          transcriptByPerson: false,
        }, eventId)
      }).catch((err) => {
        console.warn("[transcribe] emitCellAudioAttach failed (timings not persisted):", err)
        // The review (Nov 12): a role refusal in the app's plain role
        // sentence, as Change voice says it (AQU-2522), not the gate's text.
        saveRefused = {
          message: err instanceof InsufficientRoleError
            ? denialMessage(t, err.required, err.roleLevel)
            : err instanceof Error ? err.message : String(err),
        }
      })
    }

    args.onTranscribed?.({ heard: raw.text.trim(), transcript: transcriptText, model: raw.model ?? "unknown", timings: storedTimings })

    if (saveRefused) {
      setTranscribeStatus(audioId, { kind: "error", message: saveRefused.message })
      return { kind: "failed", message: saveRefused.message }
    }
    setTranscribeStatus(audioId, {
      kind: "done",
      wordCount,
      durationMs: Date.now() - t0,
    })
    return { kind: "done", words: wordCount }
  } catch (e) {
    if (e instanceof AiModelConsentDeniedError) {
      setTranscribeStatus(audioId, { kind: "idle" })
      return { kind: "skipped" }
    }
    const message = e instanceof Error ? e.message : String(e)
    setTranscribeStatus(audioId, { kind: "error", message })
    return { kind: "failed", message }
  }
}
