// AQU-1681: transcribe a recording that was split into many rows a minute at a
// time, not a row at a time.
//
// Hosted transcription allows each person 60 requests per 15 minutes
// (auth-worker/src/routes/transcription.ts). One request per row meant an
// episode cut into ~900 rows got 60 of them transcribed and the rest refused.
// Sam's ruling (2026-10-15): send about a minute of audio per request — the
// most one request carries — cut at row boundaries so no row is split across
// two requests, then hand each returned word back to the row it was spoken
// in. A row longer than a minute goes on its own (and is sent in one-minute
// windows, as before).
//
// Only the rows' own stretches are sent, back to back with half a second of
// silence between them, not the recording end to end. Episode 101's 901 rows
// hold 31 of its 55 minutes; the rest is music and silence between lines.
// Sending only the speech is 46 requests and 38 billed minutes for that
// episode, where sending the recording through was 64 requests (over the
// limit, so a quarter-hour wait) and all 55 minutes. The half second keeps
// lines apart for the recogniser the way the pause between them did, and it
// is where a word that lands between two rows is decided.
//
// The hosted route returns per-word timings (`timestamp_granularities:
// ["word", "segment"]`) and says so (`granularity`). If a response only has
// segment timings — a sentence can span two rows — or has text with no
// timings at all, that minute's rows are transcribed one by one instead.
//
// Rows that already have their text are never sent, and since only the rows
// being transcribed are in the audio, none of their words can land anywhere.

import type { CellData } from "@/hooks/useCells"
import type { FrontierSession } from "@/lib/frontier/types"
import { audioIdSeededWith, parseFrontierAudioUrl } from "./upload"
import { setTranscribeStatus } from "./transcribe-status"
import { sharedClipWindow } from "./shared-clip-pcm"
import { decodeSharedClipPcm } from "./shared-clip-decode"
import { AsrWarmingError, transcribeHosted } from "./transcribe-hosted"
import { WARMUP_CAP_MS } from "./omni-warmup"
import { audioBytesToWhisperPcm, readClipBytes, type TranscribeRowOutcome, type TranscriptionResult } from "./transcribe"

/** The most audio one hosted request carries for Whisper and Qwen
 *  (transcribe-hosted.ts windows at exactly this), so a minute is one
 *  request. Omnilingual takes 30 s: the batch passes the model's window as
 *  `maxMs` (`sourceClipWindowSeconds`). */
export const CHUNK_MAX_MS = 60_000

/** The server's "the model is still starting" (503 `asr_warming`) asks for
 *  another try in 10 seconds; the error the client throws does not carry it. */
export const WARMING_RETRY_SECONDS = 10

/**
 * Send, and while a cold Omnilingual service answers "warming", wait and send
 * the same audio again — for up to the 6 minutes the zero-shot warm-up allows.
 * Without `onWarming` (or past the cap) the refusal is an error, as before.
 */
export async function sendWaitingOutWarmup<T>(
  send: () => Promise<T>,
  onWarming: ((retryAfterSeconds: number) => Promise<void>) | undefined,
  capMs = WARMUP_CAP_MS,
): Promise<T> {
  const startedAt = Date.now()
  for (;;) {
    try {
      return await send()
    } catch (error) {
      if (!(error instanceof AsrWarmingError) || !onWarming || Date.now() - startedAt >= capMs) throw error
      await onWarming(WARMING_RETRY_SECONDS)
    }
  }
}

/** Silence put between two rows' stretches in a minute. */
export const JOIN_SILENCE_MS = 500

const SAMPLE_RATE = 16_000

export interface ChunkRow {
  cell: CellData
  /** The row's stretch of the shared recording (its trim window), ms. */
  startMs: number
  endMs: number
  /** Where the stretch starts in the audio sent, ms. */
  offsetMs: number
}

export interface TranscriptionChunk {
  /** The shared recording, as transcription names it: `<audioId>.<ext>`. */
  clipKey: string
  /** Length of the audio sent: the stretches and the silences between. */
  durationMs: number
  rows: ChunkRow[]
}

/** A row of a shared recording: its key and stretch, or null when the row is
 *  a take, has no stretch, or lives somewhere transcription cannot read. */
function sharedRecordingRow(cell: CellData): { clipKey: string; startMs: number; endMs: number } | null {
  const audioId = cell.selectedAudioId
  if (cell.medium !== "media" || !audioId || audioIdSeededWith(audioId, cell.id)) return null
  const attachment = cell.attachments?.[audioId]
  const frontier = attachment?.url ? parseFrontierAudioUrl(attachment.url) : null
  const startMs = attachment?.trimStartMs
  const endMs = attachment?.trimEndMs
  if (!frontier || typeof startMs !== "number" || typeof endMs !== "number" || !(endMs > startMs)) return null
  return { clipKey: `${frontier.audioId}.${frontier.ext}`, startMs, endMs }
}

/**
 * Pack the rows to transcribe into minutes, in the recording's order. Rows
 * that cannot be packed — takes, rows with no stretch, a row over a minute
 * long, a row with no neighbour to share a request with — come back in
 * `single`, for the row-by-row path.
 */
export function planTranscriptionChunks(
  targets: readonly CellData[],
  maxMs: number = CHUNK_MAX_MS,
): { chunks: TranscriptionChunk[]; single: CellData[] } {
  const chunks: TranscriptionChunk[] = []
  const single: CellData[] = []
  const byClip = new Map<string, Array<{ cell: CellData; startMs: number; endMs: number }>>()
  for (const cell of targets) {
    const row = sharedRecordingRow(cell)
    if (!row) {
      single.push(cell)
      continue
    }
    const list = byClip.get(row.clipKey) ?? []
    list.push({ cell, startMs: row.startMs, endMs: row.endMs })
    byClip.set(row.clipKey, list)
  }

  for (const [clipKey, rows] of byClip) {
    rows.sort((a, b) => a.startMs - b.startMs)
    let current: TranscriptionChunk | null = null
    const close = () => {
      if (current && current.rows.length >= 2) chunks.push(current)
      else if (current) single.push(current.rows[0]!.cell)
      current = null
    }
    for (const { cell, startMs, endMs } of rows) {
      const length = endMs - startMs
      if (length > maxMs) {
        single.push(cell)
        continue
      }
      if (current && current.durationMs + JOIN_SILENCE_MS + length <= maxMs) {
        const offsetMs: number = current.durationMs + JOIN_SILENCE_MS
        current.rows.push({ cell, startMs, endMs, offsetMs })
        current.durationMs = offsetMs + length
      } else {
        close()
        current = { clipKey, durationMs: length, rows: [{ cell, startMs, endMs, offsetMs: 0 }] }
      }
    }
    close()
  }
  return { chunks, single }
}

/**
 * Hand a minute's words back to its rows. `result` is timed from the start of
 * the audio sent; each row's share comes back timed from the start of the
 * row, exactly as if the row had been transcribed alone.
 *
 * A word belongs to the row whose stretch holds its middle, else (a word in
 * the silence between two stretches) to the nearer one. Each row's text is cut
 * out of the full transcript between its first word and the next row's, so
 * punctuation and languages written without spaces survive; if a word cannot
 * be found in the transcript the row's words are joined with spaces instead.
 *
 * Null when the words cannot be placed: segment-level timings, word times
 * the model spread over its window rather than heard (Omnilingual's
 * `timingsApproximate`), or text with no timings at all. The caller then
 * transcribes those rows one by one.
 */
export function assignWordsToRows(
  result: TranscriptionResult,
  chunk: TranscriptionChunk,
): Map<string, TranscriptionResult> | null {
  const out = new Map<string, TranscriptionResult>()
  if (result.granularity === "segment" || result.timingsApproximate) return null
  if (result.chunks.length === 0) {
    if (result.text.trim()) return null
    for (const row of chunk.rows) out.set(row.cell.id, { text: "", chunks: [] })
    return out
  }

  const rows = chunk.rows
  const words = result.chunks.map((w) => ({ text: w.text, startMs: w.start * 1000, endMs: w.end * 1000 }))
  const rowOf = words.map((w) => {
    const mid = (w.startMs + w.endMs) / 2
    let best = 0
    let bestDistance = Number.POSITIVE_INFINITY
    for (let r = 0; r < rows.length; r += 1) {
      const from = rows[r]!.offsetMs
      const to = from + (rows[r]!.endMs - rows[r]!.startMs)
      const distance = mid < from ? from - mid : mid >= to ? mid - to : 0
      if (distance < bestDistance) {
        best = r
        bestDistance = distance
        if (distance === 0) break
      }
    }
    return best
  })

  // Where each word sits in the transcript, in order.
  const text = result.text
  const positions: number[] = []
  let cursor = 0
  for (const w of words) {
    const needle = w.text.trim()
    const at = needle ? text.indexOf(needle, cursor) : -1
    if (at < 0) break
    positions.push(at)
    cursor = at + needle.length
  }
  const located = positions.length === words.length

  const firstWordOfRow = new Map<number, number>()
  rowOf.forEach((r, i) => { if (!firstWordOfRow.has(r)) firstWordOfRow.set(r, i) })
  const rowsWithWords = [...firstWordOfRow.keys()].sort((a, b) => a - b)

  rows.forEach((row, r) => {
    const mine = words.map((w, i) => ({ w, i })).filter(({ i }) => rowOf[i] === r)
    if (mine.length === 0) {
      out.set(row.cell.id, { text: "", chunks: [] })
      return
    }
    let rowText: string
    if (located) {
      const k = rowsWithWords.indexOf(r)
      const from = k === 0 ? 0 : positions[firstWordOfRow.get(r)!]!
      const next = rowsWithWords[k + 1]
      const to = next === undefined ? text.length : positions[firstWordOfRow.get(next)!]!
      rowText = text.slice(from, to).trim()
    } else {
      rowText = mine.map(({ w }) => w.text.trim()).filter(Boolean).join(" ")
    }
    out.set(row.cell.id, {
      text: rowText,
      chunks: mine.map(({ w }) => ({
        text: w.text,
        start: Math.max(0, (w.startMs - row.offsetMs) / 1000),
        end: Math.max(0, (w.endMs - row.offsetMs) / 1000),
      })),
      ...(result.granularity ? { granularity: result.granularity } : {}),
    })
  })
  return out
}

export interface ChunkRunContext {
  session: FrontierSession
  projectId: string
  /** The rows' language tag as the project names it; the server routes by it. */
  language?: string
  onRateLimited?: (retryAfterSeconds: number) => Promise<void>
  /** The Omnilingual service is still starting: wait this long, then the same
   *  minute is sent again (see `sendWaitingOutWarmup`). May throw to give up. */
  onWarming?: (retryAfterSeconds: number) => Promise<void>
  /** Finish one row: with its words, or (no words given) transcribe it on its
   *  own. The batch passes `transcribeCellOutcome`; a row whose finisher says
   *  nothing counts as done (AQU-2375). */
  transcribeRow: (cell: CellData, recognised?: TranscriptionResult) => Promise<TranscribeRowOutcome | void>
  /** Recognise a minute. Injected by tests; defaults to the shared-clip PCM
   *  and the hosted route. */
  recognise?: (chunk: TranscriptionChunk, ctx: ChunkRunContext) => Promise<TranscriptionResult>
  /** True once the batch was cancelled: the rows go back to idle. */
  isCancelled?: () => boolean
}

/**
 * The audio a minute sends: each row's stretch at its offset, silence between.
 * The recording is decoded once (or was handed over already decoded) and held
 * by shared-clip-pcm.ts; each stretch is a copy cut from it.
 */
export async function chunkPcm(
  chunk: TranscriptionChunk,
  windowOf: (row: ChunkRow) => Promise<Float32Array>,
): Promise<Float32Array> {
  const out = new Float32Array(Math.ceil((chunk.durationMs / 1000) * SAMPLE_RATE))
  for (const row of chunk.rows) {
    const stretch = await windowOf(row)
    const at = Math.round((row.offsetMs / 1000) * SAMPLE_RATE)
    out.set(stretch.subarray(0, Math.max(0, out.length - at)), at)
  }
  return out
}

async function recogniseChunk(chunk: TranscriptionChunk, ctx: ChunkRunContext): Promise<TranscriptionResult> {
  const first = chunk.rows[0]!.cell
  const att = first.attachments?.[first.selectedAudioId!]
  const url = att?.url ?? ""
  const frontier = parseFrontierAudioUrl(url)!
  const pcm = await chunkPcm(chunk, (row) => sharedClipWindow(
    chunk.clipKey,
    { trimStartMs: row.startMs, trimEndMs: row.endMs },
    () => readClipBytes({
      projectId: ctx.projectId, fileId: first.fileId, audioId: frontier.audioId, ext: frontier.ext, session: ctx.session,
    }),
    // AQU-1886: bounded, a minute at a time, for a long recording.
    (bytes) => decodeSharedClipPcm(bytes, (clip) => audioBytesToWhisperPcm(clip), { clipDurationMs: att?.durationMs }),
  ))
  // The account's model choice applies as for a row of the source clip
  // transcribed alone: never zero-shot (no lane's speech to learn from), and
  // the raw language tag, so the server can route by it.
  // The automatic model sends a language Whisper lacks to Omnilingual, which
  // answers "warming" while it starts; the batch waits that out rather than
  // failing the minute's rows.
  return sendWaitingOutWarmup(() => transcribeHosted(pcm, {
    jwt: ctx.session.jwt,
    projectId: ctx.projectId,
    username: ctx.session.username,
    language: ctx.language,
    ...(ctx.onRateLimited ? { onRateLimited: ctx.onRateLimited } : {}),
  }), ctx.onWarming)
}

/** Transcribe one minute's rows with one request (more only for a refusal
 *  that is waited out), then store each row's share. Resolves with how each
 *  row ended, by row id (AQU-2375): a minute the service refused fails every
 *  row in it, and a cancelled one leaves them skipped. */
export async function transcribeChunk(
  chunk: TranscriptionChunk,
  ctx: ChunkRunContext,
): Promise<Map<string, TranscribeRowOutcome>> {
  const outcomes = new Map<string, TranscribeRowOutcome>()
  for (const { cell } of chunk.rows) setTranscribeStatus(cell.selectedAudioId!, { kind: "transcribing" })
  let result: TranscriptionResult
  try {
    result = await (ctx.recognise ?? recogniseChunk)(chunk, ctx)
  } catch (err) {
    const cancelled = ctx.isCancelled?.() ?? false
    const message = err instanceof Error ? err.message : String(err)
    for (const { cell } of chunk.rows) {
      setTranscribeStatus(cell.selectedAudioId!, cancelled ? { kind: "idle" } : { kind: "error", message })
      outcomes.set(cell.id, cancelled ? { kind: "skipped" } : { kind: "failed", message })
    }
    return outcomes
  }
  const finish = async (cell: CellData, recognised?: TranscriptionResult) => {
    outcomes.set(cell.id, (await ctx.transcribeRow(cell, recognised)) ?? { kind: "done", words: 0 })
  }
  const perRow = assignWordsToRows(result, chunk)
  if (!perRow) {
    console.warn(
      `[transcribe] AQU-1681: the transcription of ${chunk.rows.length} rows came back without word timings ` +
      `(${result.timingsApproximate ? "approximate" : result.granularity ?? "none"}); transcribing those rows one by one`,
    )
    for (const { cell } of chunk.rows) await finish(cell)
    return outcomes
  }
  for (const { cell } of chunk.rows) await finish(cell, perRow.get(cell.id))
  return outcomes
}
