// Batch transcribe-all and synth-all drivers.
//
// Both follow the same pattern:
//   1. Filter cells to those with work to do.
//   2. Run them sequentially with a small concurrency window (default: 2).
//   3. Maintain a cancellation flag so the AudioBulkProgressBanner can stop it.
//   4. Expose progress via a lightweight pub-sub store (`batch-progress.ts`)
//      so the banner re-renders.
//
// Progress is intentionally separate from the per-cell transcribe-status /
// tts-status stores — the banner shows aggregate throughput, per-cell badges
// show per-cell state.

import { addBatchConnectionWait, addBatchWait, getBatchProgress, removeBatchConnectionWait, removeBatchWait, setBatchProgress, type BatchKind } from "./batch-progress"
import { browserOffline, isNetworkFailureMessage, waitForOnline } from "@/lib/net/online"

export { getBatchProgress, useBatchProgress, type BatchKind, type BatchProgress } from "./batch-progress"

/**
 * AQU-1681: wait out the hosted transcription limit, showing the banner when
 * the batch carries on. Checks the cancel flag every second so Cancel does not
 * have to sit out a 15-minute window; throws when cancelled.
 */
async function waitOutTranscriptionLimit(
  retryAfterSeconds: number,
  onWaiting?: (untilMs: number | null) => void,
): Promise<void> {
  // A second over what the limiter asked for, so the retry lands in the new window.
  const until = Date.now() + Math.ceil(retryAfterSeconds + 1) * 1000
  addBatchWait(until)
  onWaiting?.(until)
  try {
    while (Date.now() < until) {
      if (_transcribeCancelFlag) throw new Error("transcription cancelled")
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(1000, until - Date.now())))
    }
  } finally {
    removeBatchWait(until)
    onWaiting?.(null)
  }
}

// ---------------------------------------------------------------------------
// AQU-2836: offline means pause, not fail
// ---------------------------------------------------------------------------

/** How long a job waits, in all, for the connection before it fails as before
 *  (the fallback: the run's report offers Retry for those rows). */
export const MAX_CONNECTION_WAIT_MS = 10 * 60_000
/** With the browser saying "online" yet requests failing (a hotspot that lost
 *  its signal), the waits between tries. */
const CONNECTION_RETRY_MS = [5_000, 10_000, 20_000, 30_000] as const

/**
 * Run `job` again for as long as it fails because the connection went:
 * "Waiting for connection…" shows in the batch banner meanwhile, and the job
 * goes on as soon as the browser is back online (or after a short wait when
 * it never said it was offline). Cancel ends the wait at once. After
 * `MAX_CONNECTION_WAIT_MS` the last result stands.
 */
export async function pauseWhileOffline<T>(
  job: () => Promise<T>,
  failedForNetwork: (result: T) => boolean,
  isCancelled: () => boolean,
): Promise<T> {
  const since = Date.now()
  for (let attempt = 0; ; attempt += 1) {
    const result = await job()
    if (!failedForNetwork(result) || isCancelled()) return result
    const left = MAX_CONNECTION_WAIT_MS - (Date.now() - since)
    if (left <= 0) return result
    const until = Date.now() + Math.min(left, CONNECTION_RETRY_MS[Math.min(attempt, CONNECTION_RETRY_MS.length - 1)]!)
    addBatchConnectionWait()
    try {
      // A second at a time, so Cancel never waits long.
      while (!isCancelled()) {
        if (browserOffline()) {
          if (Date.now() - since >= MAX_CONNECTION_WAIT_MS) break
          await waitForOnline(undefined, 1_000)
          continue
        }
        const now = Date.now()
        if (now >= until) break
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(1_000, until - now)))
      }
    } finally {
      removeBatchConnectionWait()
    }
    if (isCancelled()) return result
  }
}

/** A row that failed because the connection went, not because of the row. */
export function rowFailedForNetwork(outcome: TranscribeRowOutcome): boolean {
  return outcome.kind === "failed" && (browserOffline() || isNetworkFailureMessage(outcome.message))
}

// ---------------------------------------------------------------------------
// Generic batch runner
// ---------------------------------------------------------------------------

const CONCURRENCY = 2

/**
 * Run `fn` over `items` with a sliding concurrency window.
 * Stops accepting new work when `isCancelled()` returns true (in-flight jobs
 * complete naturally).
 *
 * AQU-1722: exported as `runBatchJobs` so the selection-driven voice batch
 * (`batch-voice.ts`) runs on THIS queue rather than standing up a second one.
 * One queue means one progress slot, one banner, and one Cancel button — two
 * would both write `_progress` and the banner's Cancel would reach whichever
 * happened to be on screen.
 */
export async function runBatchJobs<T>(
  items: T[],
  fn: (item: T) => Promise<unknown>,
  opts: {
    kind: BatchKind
    isCancelled: () => boolean
    onItemDone: (item: T) => void
    /** AQU-1681: how many units of progress an item is (a minute of a
     *  recording is all of its rows). Default 1. */
    weightOf?: (item: T) => number
  },
): Promise<void> {
  const { kind, isCancelled, onItemDone } = opts
  const weightOf = opts.weightOf ?? (() => 1)
  const total = items.reduce((n, item) => n + weightOf(item), 0)
  let done = 0
  let idx = 0

  setBatchProgress({ kind, total, done, cancelled: false })

  async function runNext(): Promise<void> {
    while (idx < items.length) {
      if (isCancelled()) break
      const item = items[idx++]
      await fn(item)
      done += weightOf(item)
      onItemDone(item)
      setBatchProgress({
        kind,
        total,
        done,
        cancelled: isCancelled(),
      })
    }
  }

  const workers = Array.from({ length: CONCURRENCY }, () => runNext())
  await Promise.all(workers)

  setBatchProgress(null)
}

// ---------------------------------------------------------------------------
// Transcribe-all
// ---------------------------------------------------------------------------

import type { CellData } from "@/hooks/useCells"
import type { FrontierSession } from "@/lib/frontier/types"
import { sessionKey } from "@/lib/frontier/session-store"
import { transcribeCellOutcome, type TranscribeRowOutcome, type TranscriptionResult } from "./transcribe"
import { planTranscriptionChunks, transcribeChunk, type TranscriptionChunk } from "./transcribe-chunked"
import { sourceClipWindowSeconds } from "./transcribe-hosted"
import { pinSharedClipPcm } from "./shared-clip-pcm"
import { usesHostedTranscription } from "./transcription-preference"
import { getTranscriptionModel } from "./transcription-model"
import { batchAudioSeconds, zeroShotBatchCostLine } from "./zero-shot-batch"
import { confirmZeroShotBatch } from "./omni-warmup-toast"
import { audioIdSeededWith } from "./upload"
import { getTranscribeStatus } from "./transcribe-status"
import { queuedTranscriptKey, typedTextKey, readQueuedTranscripts, settleDeliveredTranscripts, type QueuedTranscripts } from "./queued-transcripts"
import { pageIsLeaving, startStoredTranscribeRun, type StoredTranscribeRun, type TranscribeRunHandle, type TranscribeRunKind } from "./transcribe-runs"
import { followForVoicing, type LiveLineOf } from "./live-line"
import { generateCellVoice } from "./voice-generate-helpers"
import { ttsStatusKey, getTtsStatus } from "./tts"
import type { ProjectRecord } from "@/lib/parsers/types"

let _transcribeCancelFlag = false
let _synthCancel = new AbortController()
let _measureCancelFlag = false

export function cancelBatchTranscribe() {
  _transcribeCancelFlag = true
}

export function cancelBatchSynth() {
  _synthCancel.abort()
}

/** AQU-1722: arm the synth cancel for a fresh run, and return its signal.
 *  Shared by `runSynthAll` and the selection-driven voice batch, which share
 *  it because they share the one progress slot the banner's Cancel targets. */
export function resetBatchSynthCancel(): AbortSignal {
  _synthCancel = new AbortController()
  return _synthCancel.signal
}

export function isBatchSynthCancelled(): boolean {
  return _synthCancel.signal.aborted
}

export function cancelBatchMeasure() {
  _measureCancelFlag = true
}

export interface TranscribeAllArgs {
  cells: CellData[]
  projectId: string
  session: FrontierSession | null
  /** AQU-646: language of SOURCE speech (imported media segments). */
  sourceLanguage?: string
  /** Language of TARGET speech (recorded takes). Falls back to `language`. */
  targetLanguage?: string
  /** @deprecated single-language callers; used as targetLanguage fallback. */
  language?: string
  /**
   * AQU-1462: lane the member is working in. Omitted for the default lane.
   * AQU-1978: forwarded to every take's timings re-attach (see
   * `TranscribeCellArgs.targetLang`) — not the language above, the lane's tag.
   */
  targetLang?: string
  /** AQU-928: run every cell that HAS audio, not just the ones missing a
   *  transcript. For an explicitly chosen scope — the sections the user
   *  selected on the timeline — "already transcribed" is not a reason to do
   *  nothing; re-running is exactly what the per-cell Transcribe button does.
   *  In-flight cells are still skipped. Never set for transcribe-all, which
   *  is a fill-in-the-gaps pass over the whole file. */
  force?: boolean
  /**
   * How far along, for callers that report it themselves. Fires once with
   * `done === 0` BEFORE any work starts, so a caller can put its total on
   * screen while the first cell is still waiting on the Whisper model — which
   * on a cold run is most of the wait. Not fired at all when nothing needs
   * transcribing, so a caller can tell "no work" from "no progress yet".
   */
  onProgress?: (done: number, total: number) => void
  /** The project's org, so a zero-shot batch can show its share of the
   *  week's remaining credits. Without it the confirm shows credits. */
  orgId?: number | null
  /** @internal — test seam for the zero-shot confirm toast. */
  confirmZeroShot?: typeof confirmZeroShotBatch
  /** AQU-1681: the hosted limit paused the batch until this time (epoch ms);
   *  null when it carries on. For a caller showing its own progress. */
  onWaiting?: (untilMs: number | null) => void
  /**
   * AQU-2375: keep this run so a page reload does not end it. The page that
   * next opens `fileId` carries it on (see transcribe-runs.ts). Omitted, the
   * run lives and dies with the page, as before.
   */
  keep?: { fileId: string; fileName: string; kind: TranscribeRunKind }
  /**
   * AQU-2375: this run carries on a kept run that a reload stopped. `cells`
   * are its rows still to do; what already landed or failed is in `stored`,
   * so the progress and the report count the whole run. The run's own cost
   * choice is reused: nobody is asked again.
   */
  carryOn?: {
    stored: StoredTranscribeRun
    handle: TranscribeRunHandle
    /** The rows that failed before the reload, as this page has them, so the
     *  report's Retry can reach them too. */
    failedCells?: CellData[]
  }
  /** @internal — test seam: AQU-2523's read of this device's queued
   *  transcripts. */
  readQueued?: typeof readQueuedTranscripts
}

/** AQU-2375: one row that did not transcribe, and why. `cell` is there for a
 *  row of this page's run; a row that failed before a reload has only its id. */
export interface TranscribeRowFailure {
  cellId: string
  message: string
  cell?: CellData
}

/**
 * AQU-2375: what a run did, counted per row — so the end of a run can say how
 * many landed and how many did not, instead of one flat "Transcribed N".
 * A run that carried on after a reload counts the whole run.
 */
export interface TranscribeRunReport {
  /** Rows the run set out to transcribe. 0 when there was nothing to do or
   *  the cost was declined (`started` is then false). */
  total: number
  /** Rows whose transcript (or word timings) landed. */
  transcribed: number
  /** Rows that failed. */
  failed: TranscribeRowFailure[]
  /** Rows never reached, because the run was cancelled. */
  notRun: number
  cancelled: boolean
  /** False when nothing ran at all. */
  started: boolean
  /** AQU-2375 (review, Nov 9): the page went away mid-run (a reload). Nothing
   *  failed and the run is still kept, for the next page to carry on; callers
   *  say nothing. */
  interrupted?: boolean
  /**
   * Of the rows counted in `transcribed`, those whose audio held no speech
   * (music, silence), so there were no words to keep (Sam, Nov 12: the one
   * closing message, with AQU-2521's reasons added). Said by a run that counts
   * them; absent, they count as transcribed.
   */
  heardNothing?: number
}

const NOTHING_RAN: TranscribeRunReport = { total: 0, transcribed: 0, failed: [], notRun: 0, cancelled: false, started: false }

/** AQU-928: is there any audio on this cell to run ASR over? The first gate of
 *  `needsTranscription`, split out because a forced (user-selected) run needs
 *  this half of the predicate without the "is it missing" half. */
export function canTranscribeCell(c: CellData): c is CellData & { selectedAudioId: string } {
  return Boolean(c.selectedAudioId)
}

/**
 * AQU-646: a cell needs transcription when it has a recording and either
 * (media segment) no transcript text yet, or (recorded take) no word timings
 * for that recording. Shared by runTranscribeAll and the workspace menu count.
 *
 * AQU-2523: `queued` is this device's transcripts still on their way to the
 * server (queued-transcripts.ts). A recording in it is transcribed, whatever
 * the read says yet.
 */
export function needsTranscription(c: CellData, queued?: QueuedTranscripts): boolean {
  if (!canTranscribeCell(c)) return false
  const key = queued ? queuedTranscriptKey(c.id, c.selectedAudioId) : ""
  // SUB-29: the source-vs-take split is attachment PROVENANCE, not cell
  // medium — a dub take recorded onto a media section follows the take rule.
  if (isSourceSegmentSelected(c)) return !c.transcription?.trim() && !queued?.text.has(key) && !queued?.text.has(typedTextKey(c.id))
  if (queued?.timings.has(key)) return false
  const existingTimings = c.audioTimings?.[c.selectedAudioId]
  return !existingTimings || existingTimings.length === 0
}

/** SUB-29: true when a media cell's selected recording is the IMPORTED SOURCE
 *  CLIP (audioId seeded with the fileId) rather than a user take (seeded with
 *  the cellId). Ambiguous/legacy ids on media cells default to source — the
 *  safe side for transcription. Shared by the batch predicates + language
 *  routing here and in the workspace call sites. */
export function isSourceSegmentSelected(c: CellData): boolean {
  if (c.medium !== "media" || !c.selectedAudioId) return false
  return !audioIdSeededWith(c.selectedAudioId, c.id)
}

/**
 * Run ASR on every cell that needs it (see `needsTranscription`).
 * Uses the same per-cell `transcribeCell` path the per-cell badge uses.
 */
export async function runTranscribeAll(args: TranscribeAllArgs): Promise<TranscribeRunReport> {
  const { cells, projectId, session, carryOn } = args
  const targetLanguage = args.targetLanguage ?? args.language

  // AQU-2523: read when the run starts, not when the menu was drawn, so a
  // transcript queued since (or one queued before a reload) is not sent again.
  // A forced run re-transcribes on purpose and does not ask.
  if (!args.force) settleDeliveredTranscripts(cells, isSourceSegmentSelected)
  const queued = args.force
    ? undefined
    : await (args.readQueued ?? readQueuedTranscripts)(projectId, cells.flatMap((c) => c.fileId ? [c.fileId] : []))
  const targets = cells.filter((c) => {
    // AQU-928: a forced run keeps only the "has audio" half of the gate — the
    // caller already decided WHICH cells; re-transcribing one that has a
    // transcript is the point.
    if (args.force ? !canTranscribeCell(c) : !needsTranscription(c, queued)) return false
    // Skip cells already being transcribed.
    const st = getTranscribeStatus(c.selectedAudioId!)
    if (st.kind === "loading" || st.kind === "transcribing") return false
    return true
  })

  // AQU-2375: carrying a run on counts what landed before the reload.
  // AQU-2523: and what was made but not yet noted as done when it reloaded:
  // its transcript is on its way to the server or already read, so it is not
  // sent again.
  const noted = new Set(carryOn ? [...carryOn.stored.doneIds, ...carryOn.stored.failed.map((f) => f.cellId)] : [])
  const madeUnnoted = carryOn && queued
    ? cells.filter((c) => !noted.has(c.id) && canTranscribeCell(c) && !needsTranscription(c, queued)).length
    : 0
  const priorDone = carryOn ? carryOn.stored.doneIds.length + madeUnnoted : 0
  const priorFailed: TranscribeRowFailure[] = carryOn
    ? carryOn.stored.failed
        .filter((f) => !targets.some((c) => c.id === f.cellId))
        .map((f) => {
          const cell = carryOn.failedCells?.find((c) => c.id === f.cellId)
          return cell ? { ...f, cell } : { ...f }
        })
    : []
  const total = carryOn ? Math.max(carryOn.stored.cellIds.length, priorDone + priorFailed.length + targets.length) : targets.length

  if (targets.length === 0) {
    if (!carryOn) return NOTHING_RAN
    carryOn.handle.end()
    return { total, transcribed: priorDone, failed: priorFailed, notRun: total - priorDone - priorFailed.length, cancelled: false, started: true }
  }

  // A zero-shot batch shows its cost first; a single run never does. A run
  // carried on after a reload was already agreed to, so it keeps its choice.
  let forceAutoModel = carryOn?.stored.forceAutoModel ?? false
  if (!carryOn && session && usesHostedTranscription(session, projectId)
    && getTranscriptionModel(session.username) === "omni-zs") {
    const costLine = await zeroShotBatchCostLine({
      jwt: session.jwt, projectId, orgId: args.orgId, audioSec: batchAudioSeconds(targets),
    })
    const choice = await (args.confirmZeroShot ?? confirmZeroShotBatch)({ count: targets.length, costLine })
    if (choice === "cancel") return NOTHING_RAN
    forceAutoModel = choice === "auto"
  }

  // AQU-2375: keep the run (or the one carried on) until it ends.
  const kept: TranscribeRunHandle | null = carryOn?.handle ?? (args.keep
    ? startStoredTranscribeRun({
        id: `${args.keep.fileId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        projectId,
        fileId: args.keep.fileId,
        fileName: args.keep.fileName,
        kind: args.keep.kind,
        cellIds: targets.map((c) => c.id),
        force: Boolean(args.force),
        // AQU-2375 (review, Nov 9): whose run (the account's key, as dev keeps
        // local data), and in which language.
        ...(session?.username ? { username: sessionKey(session) } : {}),
        lane: args.targetLang ?? "",
        ...(forceAutoModel ? { forceAutoModel } : {}),
        ...(args.sourceLanguage ? { sourceLanguage: args.sourceLanguage } : {}),
        ...(targetLanguage ? { targetLanguage } : {}),
        ...(args.targetLang ? { targetLang: args.targetLang } : {}),
      })
    : null)

  const outcomes = new Map<string, TranscribeRowOutcome>()
  const noteRow = (cell: CellData, outcome: TranscribeRowOutcome) => {
    // Cancel ends a row that was waiting out the limit by throwing, which
    // the row reports as a failure; it was stopped, not failed.
    // AQU-2375 (review, Nov 9): nor did a row fail whose request a reload cut
    // off. Written down as failed, the run carried on would skip it and report
    // "Failed to fetch"; unwritten, it is simply still to do.
    const ended: TranscribeRowOutcome = outcome.kind === "failed" && (_transcribeCancelFlag || pageIsLeaving()) ? { kind: "skipped" } : outcome
    outcomes.set(cell.id, ended)
    kept?.row(cell.id, ended)
  }

  _transcribeCancelFlag = false
  args.onProgress?.(priorDone, total)
  let completed = priorDone

  // AQU-646/SUB-29: language follows the audio by PROVENANCE — source
  // segments are source speech; every take (incl. dub takes on media cells)
  // voices the target text.
  const languageFor = (cell: CellData) =>
    isSourceSegmentSelected(cell) ? (args.sourceLanguage ?? targetLanguage) : targetLanguage
  const waitForLimit = (retryAfterSeconds: number) => waitOutTranscriptionLimit(retryAfterSeconds, args.onWaiting)
  const stopped = () => _transcribeCancelFlag || pageIsLeaving()
  // AQU-2836: a row the connection failed waits for it and goes again.
  const transcribeRow = (cell: CellData, prerecognised?: TranscriptionResult) =>
    pauseWhileOffline(() => transcribeRowOnce(cell, prerecognised), rowFailedForNetwork, stopped)
  const transcribeRowOnce = (cell: CellData, prerecognised?: TranscriptionResult) =>
    transcribeCellOutcome({
      cell,
      session,
      projectId,
      language: languageFor(cell),
      ...(args.targetLang ? { targetLang: args.targetLang } : {}),
      ...(forceAutoModel ? { forceAutoModel } : {}),
      // AQU-1681: a batch waits out the hosted limit instead of failing rows.
      onRateLimited: waitForLimit,
      ...(prerecognised ? { prerecognised } : {}),
    })

  // AQU-1681: a recording split into many rows is sent a minute at a time
  // (transcribe-chunked.ts), so an episode's ~900 rows are ~55 hosted
  // requests rather than ~900 against a limit of 60 per 15 minutes. Hosted
  // only: on-device Whisper has no limit, and keeps its row-at-a-time run. A
  // forced run (the sections the user selected) also stays row by row: the
  // person asked for those rows again, one Transcribe press each. A "minute"
  // is as long as the account's model takes in one request — 30 s when the
  // audio goes to Omnilingual.
  const plan = !args.force && session && usesHostedTranscription(session, projectId)
    ? planTranscriptionChunks(
        targets,
        sourceClipWindowSeconds(session.username, args.sourceLanguage ?? targetLanguage) * 1000,
      )
    : { chunks: [] as TranscriptionChunk[], single: targets }
  type Job = { chunk: TranscriptionChunk } | { cell: CellData }
  const jobs: Job[] = [...plan.chunks.map((chunk) => ({ chunk })), ...plan.single.map((cell) => ({ cell }))]
  const weightOf = (job: Job) => ("chunk" in job ? job.chunk.rows.length : 1)

  // The decoded recording stays for the whole run, waits included.
  const unpin = pinSharedClipPcm()
  try {
    await runBatchJobs(
      jobs,
      async (job) => {
        if ("chunk" in job) {
          // AQU-2836: a minute whose request the connection failed (every row
          // failed with it) waits for the connection and is sent again.
          const byRow = await pauseWhileOffline(
            () => transcribeChunk(job.chunk, {
              session: session!,
              projectId,
              language: languageFor(job.chunk.rows[0]!.cell),
              onRateLimited: waitForLimit,
              onWarming: waitForLimit,
              transcribeRow,
              isCancelled: () => _transcribeCancelFlag,
            }),
            (outcomes) => outcomes.size > 0 && [...outcomes.values()].every(rowFailedForNetwork),
            stopped,
          )
          for (const { cell } of job.chunk.rows) noteRow(cell, byRow.get(cell.id) ?? { kind: "skipped" })
        } else {
          noteRow(job.cell, await transcribeRow(job.cell))
        }
      },
      {
        kind: "transcribe",
        // A page that is going sends nothing more.
        isCancelled: () => _transcribeCancelFlag || pageIsLeaving(),
        weightOf,
        onItemDone: (job) => {
          // The per-cell badge handles its own state; this is for whoever is
          // watching the whole batch rather than one line.
          completed += weightOf(job)
          args.onProgress?.(completed, total)
        },
      },
    )
  } finally {
    unpin()
    // Ended, cancelled or thrown: the run is over, so nothing carries it on.
    // AQU-2375 (review, Nov 9): unless the page is going. A reload fails the
    // request in flight and script outlives it long enough to get here; ending
    // the run then deleted the record the next page carries on from.
    if (!pageIsLeaving()) kept?.end()
  }
  const interrupted = pageIsLeaving()

  const failed: TranscribeRowFailure[] = [...priorFailed]
  let transcribed = priorDone
  for (const cell of targets) {
    const outcome = outcomes.get(cell.id)
    if (outcome?.kind === "done") transcribed++
    else if (outcome?.kind === "failed") failed.push({ cellId: cell.id, message: outcome.message, cell })
  }
  return {
    total,
    transcribed,
    failed,
    notRun: Math.max(0, total - transcribed - failed.length),
    cancelled: _transcribeCancelFlag,
    started: true,
    ...(interrupted ? { interrupted: true } : {}),
  }
}

// ---------------------------------------------------------------------------
// Synth-all
// ---------------------------------------------------------------------------

export interface SynthAllArgs {
  cells: CellData[]
  project: ProjectRecord
  session: FrontierSession | null
  username: string
  /**
   * AQU-646 stage 3f: turn one source cell into the units of work it implies.
   *
   * Returns EMPTY for a cell that needs nothing, and MORE THAN ONE when a
   * subtitle is performed by several heard lines — each of which gets the whole
   * line (Sam's ruling), because skipping the second is how a dub ends up
   * half-silent with nothing on screen saying so.
   *
   * Absent ⇒ each cell speaks its own text onto itself.
   */
  resolveTargets?: (cell: CellData) => SynthTarget[]
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-2924: a line as it is now; the last ones are reached long after the start. */
  liveLine?: LiveLineOf
}

/** AQU-646: a cell needs synthesis when it has translated text but no
 *  generated voice yet. Shared by runSynthAll and the workspace menu count. */
export function needsSynthesis(c: CellData): boolean {
  return Boolean(c.translated?.trim()) && !c.selectedGeneratedVoiceAudioId
}

/**
 * One unit of work for a bulk synth run: the words, and the cell they go on.
 * AQU-646 stage 3f.
 *
 * THE TWO ARE NOT ALWAYS THE SAME CELL. On a file with an audio-cue sibling the
 * translation lives on the subtitle and the audio belongs on the heard lines
 * that perform it — so "synthesize everything" over the file's own cells wrote
 * every generated voice somewhere the timeline cannot draw it, 650 times.
 *
 * Sam's ruling (2026-08-25): a subtitle performed by two heard lines generates
 * onto BOTH, each speaking the whole line, so nothing is silently skipped. The
 * caller trims. That is why this is a LIST rather than a redirect.
 */
export interface SynthTarget {
  /** The cell the take attaches to — a cue, or the source cell itself. */
  cell: CellData
  /** The words, from wherever they actually live. */
  text: string
  /** Whose cast assignment picks the voice — see `generateCellVoice`. */
  voiceCellId?: string
}

// ---------------------------------------------------------------------------
// Measure-all (duration backfill for takes that predate duration capture)
// ---------------------------------------------------------------------------

import type { AudioAttachmentOut, CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { parseFrontierAudioUrl, fetchCellAudio } from "./upload"
import { audioCacheGet, audioCachePut } from "./bytes-cache"
import { makeAudioSyncTokenFetcher } from "./sync-token-fetcher"
import { probeDurationMsSafe } from "@/lib/import"
import { emitCellAudioMeasure } from "@/lib/sync/events-emit"
import { isOwnSelection } from "./own-take"
import { normaliseAudioIdSeed } from "../../../db/shared/audio-id"
import {
  injectOptimisticAudioAttachment,
  notifyAudioAttachmentsChanged,
} from "./audio-attachments-bus"

/**
 * A take needs its length measured when nothing recorded one at attach time
 * (pre-duration-capture recordings; their chips draw at fallback width and
 * Free timing cannot lay them out).
 *
 * The hard part is NOT-measuring the SHARED clips, whose per-cell length comes
 * from each cell's trim window rather than from the object — writing the whole
 * object's length onto them would stretch every participating chip across the
 * entire clip, and the fill-only projection makes that permanent. There are
 * two such objects and they hide in different ways:
 *
 *   - the imported source clip, seeded with the FILE id and attached to every
 *     media section;
 *   - the combined "voice together" generation, seeded with the FIRST chosen
 *     cell's id (combined-voice.ts) and attached untrimmed to all of them —
 *     so on cells 2..N it looks like an ordinary foreign-seeded take, and on
 *     cell 1 it looks like that cell's own take.
 *
 * So a take qualifies only when it is the line's own take AND no other cell
 * in the file carries the same object, AND it is not seeded with another
 * line of this file: a chip that keeps its guessed width is a far better
 * outcome than one measured wrong and unfixable.
 *
 * AQU-2498 (review, Nov 9): "the line's own take" is the app's one rule
 * (own-take.ts), in its form for when only the file's audio is known
 * (`isOwnSelection`: a recording carried by more than one line is nobody's
 * take). Takes migrated from Codex keep Codex's file name: `audio-<time>-
 * <random>` before Oct 2025, `audio-gen-1:1-<time>-<random>` until Dec 2025.
 * Since AQU-2411 both are the line's own everywhere else: they draw on the
 * timeline, play and count. Measure offered only the first, so one of the
 * second that came without a length stayed at a guessed width and could not
 * be trimmed or cut. The voiced-together clip stays out even once only one
 * line still holds it: its seed is another line of this file
 * (`isLineOfThisFile`, given the seed an id built for that line carries).
 */
export function attachmentNeedsMeasure(
  fileId: string,
  cellId: string,
  att: AudioAttachmentOut,
  isSharedAcrossCells: (audioId: string) => boolean,
  isLineOfThisFile: (seed: string) => boolean,
): boolean {
  if (att.durationMs != null) return false
  if (att.pendingSync) return false
  // AQU-924: the attach never reached the server, so there is no row for a
  // measure event to fill — and emitting one would queue a second undeliverable
  // event behind the first. Retrying the attach is the only thing that helps.
  if (att.syncFailed) return false
  if (isSharedAcrossCells(att.audioId)) return false
  // Carried by this line alone (the shared case is out above).
  if (!isOwnSelection({ id: cellId, fileId }, att.audioId, att, NOT_SHARED)) return false
  if (audioIdSeededWith(att.audioId, cellId)) return true
  const seed = seedOf(att.audioId)
  return seed === null || !isLineOfThisFile(seed)
}

const NOT_SHARED: ReadonlySet<string> = new Set()

/** The seed of an id built the way `buildAudioId` builds one,
 *  `audio-{seed}-{timestamp}-{random}` with its extension or without; null
 *  for one that is not (a Codex take's `audio-<time>-<random>`). */
function seedOf(audioId: string): string | null {
  return /^audio-(.+)-\d+-[a-z0-9]+(?:\.[a-z0-9]+)?$/i.exec(audioId)?.[1] ?? null
}

export interface MeasureTarget {
  cellId: string
  att: AudioAttachmentOut
}

/** Every take in the file that `attachmentNeedsMeasure` — the banner's count
 *  and the batch's work-list come from the same enumeration. */
export function takesNeedingMeasure(
  fileId: string,
  byCellId: ReadonlyMap<string, CellAudioEntry>,
): MeasureTarget[] {
  // How many cells carry each object: >1 means a shared clip (see above).
  const cellsPerAudioId = new Map<string, number>()
  for (const entry of byCellId.values()) {
    for (const audioId of Object.keys(entry.attachments)) {
      cellsPerAudioId.set(audioId, (cellsPerAudioId.get(audioId) ?? 0) + 1)
    }
  }
  const isShared = (audioId: string) => (cellsPerAudioId.get(audioId) ?? 0) > 1
  // The seed an id built for each line carries (`buildAudioId`).
  const lineSeeds = new Set(Array.from(byCellId.keys(), normaliseAudioIdSeed))
  const isLineOfThisFile = (seed: string) => lineSeeds.has(seed)

  const out: MeasureTarget[] = []
  for (const [cellId, entry] of byCellId) {
    for (const att of Object.values(entry.attachments)) {
      if (attachmentNeedsMeasure(fileId, cellId, att, isShared, isLineOfThisFile)) out.push({ cellId, att })
    }
  }
  return out
}

export interface MeasureAllArgs {
  projectId: string
  fileId: string
  byCellId: ReadonlyMap<string, CellAudioEntry>
  session: FrontierSession | null
  username: string
}

export interface MeasureAllResult {
  measured: number
  /** Bytes missing (404) or undecodable — these can only be re-recorded. */
  failed: number
}

/**
 * Download, decode, and record the real length of every legacy take in the
 * file. Deliberately user-initiated (the timeline notice's button) — never
 * silent. Each measurement is a narrow `cell.audio.measure` event: fill-only
 * on the server, so it can never overwrite fresher data, and it never touches
 * selection — measuring a non-selected take must not promote it.
 */
export async function runMeasureAll(args: MeasureAllArgs): Promise<MeasureAllResult> {
  const { projectId, fileId, byCellId, session, username } = args
  const targets = takesNeedingMeasure(fileId, byCellId)
  const result: MeasureAllResult = { measured: 0, failed: 0 }
  if (targets.length === 0) return result
  // One progress slot, three batch kinds: starting on top of a running batch
  // would make both write and clear it (and the banner's Cancel would target
  // whichever happened to be displayed). The button is disabled while one
  // runs; this closes the gap between that render and the click.
  if (getBatchProgress() != null) return result

  _measureCancelFlag = false

  await runBatchJobs(
    targets,
    async ({ cellId, att }) => {
      try {
        const frontier = parseFrontierAudioUrl(att.url)
        if (!frontier) {
          result.failed++
          return
        }
        // Local-first, like transcribe: a take's bytes may live in the OPFS
        // cache; only the network fallback needs a session.
        let bytes = await audioCacheGet(frontier.audioId, frontier.ext)
        if (!bytes) {
          bytes = await fetchCellAudio({
            projectId,
            fileId,
            audioId: frontier.audioId,
            ext: frontier.ext,
            getSyncToken: makeAudioSyncTokenFetcher(() => session),
          })
          void audioCachePut(frontier.audioId, frontier.ext, bytes)
        }
        const durationMs = await probeDurationMsSafe(
          new Blob([bytes as BlobPart], { type: att.mimeType ?? "audio/webm" }),
        )
        if (durationMs == null || !(durationMs > 0)) {
          result.failed++
          return
        }
        const rounded = Math.round(durationMs)
        // AWAIT the emit: it rejects when the account is below the event's
        // role floor (and on an IDB write failure), and an unawaited promise
        // would let every such take count as measured — a run that saved
        // nothing would report full success.
        const eventId = await emitCellAudioMeasure({
          projectId,
          fileId,
          cellId,
          audioId: att.audioId,
          durationMs: rounded,
          author: username,
        })
        // Paint immediately, WITHOUT claiming selection — the whole point of
        // the measure event is that fixing an arbitrary take never changes
        // which take is active.
        injectOptimisticAudioAttachment(
          fileId,
          cellId,
          { ...att, durationMs: rounded },
          eventId,
          { claimSelection: false },
        )
        notifyAudioAttachmentsChanged(fileId)
        result.measured++
      } catch {
        // 404 / network / decode failure: the take keeps its fallback-width
        // chip; the caller reports the count.
        result.failed++
      }
    },
    {
      kind: "measure",
      isCancelled: () => _measureCancelFlag,
      onItemDone: () => { /* the notice's count shrinks via the bus */ },
    },
  )

  return result
}

/**
 * Generate TTS voice for every cell that has translated text but no generated
 * voice attachment yet. Uses the same `generateCellVoice` path the per-cell
 * voice panel uses.
 */
export async function runSynthAll(args: SynthAllArgs): Promise<void> {
  const { cells, project, session, username } = args

  // Target: cells with translated text but no generated voice audio.
  //
  // `resolveTargets` (stage 3f) is how a caller says "the words and the home
  // are different cells" — see `SynthTarget`. Absent ⇒ each cell speaks its own
  // text onto itself, which is every arrangement without audio cues and is
  // byte-for-byte what this did before.
  const targets: SynthTarget[] = (
    args.resolveTargets
      ? cells.flatMap((c) => args.resolveTargets!(c))
      : cells.filter(needsSynthesis).map((c) => ({ cell: c, text: c.translated!.trim() }))
  ).filter((t) => {
    if (!t.text.trim()) return false
    // Skip cells already being synthesized. Keyed on the cell the take lands
    // on, which is what `generateCellVoice` sets the badge for.
    const st = getTtsStatus(ttsStatusKey(t.cell.id))
    if (st.kind === "loading" || st.kind === "synthesizing") return false
    return true
  })

  if (targets.length === 0) return

  const signal = resetBatchSynthCancel()
  const following = followForVoicing(targets.map((t) => t.cell), { liveLine: args.liveLine, lane: args.targetLang })

  await runBatchJobs(
    targets,
    (t) =>
      generateCellVoice({
        project,
        cell: t.cell,
        ...(args.targetLang ? { targetLang: args.targetLang } : {}),
        session,
        username,
        text: t.text,
        voiceCellId: t.voiceCellId,
        surface: "generate-all", // AQU-1572
        signal,
        ...following.of(t.cell),
      }),
    {
      kind: "synth",
      isCancelled: () => signal.aborted,
      onItemDone: () => { /* per-cell badge handles its own state */ },
    },
  ).finally(() => following.stop())
}
