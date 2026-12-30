// Transcribe: what a take says, heard by the server's speech recognition, the website's way (src/lib/audio/
// transcribe.ts + transcribe-hosted.ts, TranscribeEditor.tsx):
//   - the take's kept part is cut into windows of 16 kHz mono WAV (the phone's native renderWav; the server takes
//     only WAV), each POSTed to {identity}/api/v1/audio/transcriptions with the session's JWT;
//   - the words land ON THE TAKE, never in the translation: `cell.audio.attach` with `wordsOnly: true` (adds words,
//     chooses nothing), `timings` and `asr: {text, model}`, as the machine's words;
//   - a person's own wording of the transcript is the same event with `byPerson: true`; a transcript a person wrote
//     is never replaced without asking, and an approved take is never transcribed again (humans override AI).
// Windows are 30 s (the website sends 60 s to Whisper): half the size per request, which suits a weak connection
// and stays well under the server's 2.6 MB limit.

import { alignChunks } from '@/lib/audio/timings'
import { remapTranscriptTimings } from '@/lib/audio/correct-transcript'
import type { WordTiming } from '@/lib/codex-editor/types'

export type { WordTiming }

/** A take's transcript as the server keeps it. */
export type TakeTranscript = {
  /** The words, as shown. */
  words: string
  /** What the speech recognition heard, before any correction. */
  heard?: string
  model?: string
  /** A person saved these words (the server's transcriptByPerson). */
  byPerson?: boolean
  /** An AI cleanup wrote them (the website's "Cleaned up"). */
  cleanedUp?: boolean
  timings: WordTiming[]
}

/** One window of the take, in seconds into its file. */
export type Window = { from: number; to: number }

export const WINDOW_SEC = 30

/** The take's kept part (its trim, less a part taken out) as windows of at most `size` seconds. */
export function windowsOf(take: { trim: [number, number]; cut?: [number, number] }, size = WINDOW_SEC): Window[] {
  const [s, e] = take.trim
  const spans: [number, number][] = take.cut && take.cut[0] > s && take.cut[1] < e ? [[s, take.cut[0]], [take.cut[1], e]] : [[s, e]]
  const out: Window[] = []
  for (const [a, b] of spans) {
    for (let at = a; at < b - 0.05; at += size) out.push({ from: round3(at), to: round3(Math.min(b, at + size)) })
  }
  return out
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * How a take's windows are rendered. A recording on the server is fetched once: its kept span is rendered to one
 * 16 kHz copy on the phone (`whole`), and every window is cut from that copy, instead of each window downloading the
 * whole recording again (a 10-minute take is 20 windows). A file on the phone is cut directly.
 */
export function windowRenders(source: string, windows: Window[], copyPath: string): { whole?: { source: string; fromSec: number; toSec: number }; parts: { source: string; fromSec: number; toSec: number }[] } {
  const remote = /^https?:\/\//i.test(source)
  if (!remote || windows.length < 2) return { parts: windows.map((w) => ({ source, fromSec: w.from, toSec: w.to })) }
  const start = windows[0]!.from
  const end = Math.max(...windows.map((w) => w.to))
  return {
    whole: { source, fromSec: start, toSec: end },
    parts: windows.map((w) => ({ source: copyPath, fromSec: round3(w.from - start), toSec: round3(w.to - start) })),
  }
}

/** The server's answer for one window. */
export type WindowAnswer = { text?: string; chunks?: { text: string; start: number; end: number }[]; model?: string }

/** Every window's words on the file's clock (each window's chunks shifted by where it starts). */
export function joinWindows(parts: { window: Window; answer: WindowAnswer }[]): { text: string; chunks: { text: string; start: number; end: number }[]; model?: string } {
  const chunks: { text: string; start: number; end: number }[] = []
  const texts: string[] = []
  let model: string | undefined
  for (const { window, answer } of parts) {
    if (answer.text?.trim()) texts.push(answer.text.trim())
    model = model ?? answer.model
    for (const c of answer.chunks ?? []) chunks.push({ text: c.text, start: round3(c.start + window.from), end: round3(c.end + window.from) })
  }
  return { text: texts.join(' '), chunks, model }
}

/** The timings for what was heard: against the line's own words when they match one to one, else the transcript's. */
export function timingsFor(chunks: { text: string; start: number; end: number }[], lineText: string | undefined): WordTiming[] {
  return alignChunks(chunks, lineText || undefined)
}

/** The transcript shown for a take: its timed words, else what was heard. */
export function transcriptWords(timings: WordTiming[] | undefined, heard: string | null | undefined): string {
  const w = (timings ?? []).map((t) => t.word).join(' ').trim()
  return w || (heard ?? '').trim()
}

/** A person's own wording: the same timings laid over the new words (correct-transcript.ts). */
export function retimeWords(timings: WordTiming[], words: string): WordTiming[] {
  return remapTranscriptTimings(timings, words, { reindexOffsets: true })
}

/** The BCP-47 tag the server takes (transcribe-hosted.ts hostedLanguageTag), or undefined to let it listen. */
export function languageTag(tag?: string): string | undefined {
  const value = tag?.trim()
  if (!value || /^[0-9a-f]{8}$/i.test(value)) return undefined
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(value) ? value : undefined
}

/** Why a take can't be transcribed now, or undefined. */
export function cantTranscribe(take: { approvals: unknown[]; transcript?: TakeTranscript }, opts: { replacingPerson: boolean }): string | undefined {
  if (take.approvals.length > 0) return 'This take is approved, so its words stay as they are.'
  if (take.transcript?.byPerson && !opts.replacingPerson) return 'A person wrote this transcript.'
  return undefined
}

/** The server's refusal of a window, in plain words. */
export function transcriptionFailure(status: number, code: string | undefined): string {
  if (status === 429) return 'Too many transcriptions at once. Wait a minute, then try again.'
  if (status === 503 && code === 'asr_warming') return 'The speech recognition is starting up. Try again in a minute.'
  if (status === 402) return 'The organization’s AI allowance is used up. The plan is on the organization’s Plan page.'
  if (status === 403) return 'Transcribing is for Contributors and up.'
  if (status === 413 || status === 400) return 'The server couldn’t take this recording’s sound.'
  if (status >= 500) return 'The speech recognition didn’t answer. Try again.'
  return `Transcribing failed (${status}). Try again.`
}

// ---------------------------------------------------------------- the phone's glue (set by the app)

/** Makes a WAV from parts of recordings (the native renderWav); resolves with the seconds written. */
export type WavRenderer = (parts: { source: string; fromSec: number; toSec: number }[], rate: number, outPath: string) => Promise<number>
let wavRenderer: WavRenderer | undefined
let base64Reader: ((path: string) => Promise<string>) | undefined
let tempDir: (() => string) | undefined
let fileRemover: ((path: string) => void) | undefined

export function setTranscribeGlue(g: { render?: WavRenderer; base64?: (path: string) => Promise<string>; tempDir?: () => string; remove?: (path: string) => void }) {
  wavRenderer = g.render
  base64Reader = g.base64
  tempDir = g.tempDir
  fileRemover = g.remove
}

export function transcribeGlue() {
  if (!wavRenderer || !base64Reader || !tempDir) return undefined
  return { render: wavRenderer, base64: base64Reader, tempDir: tempDir, remove: fileRemover ?? (() => {}) }
}

/**
 * Record over (the Station): the parts of the new version, one after another: the take's kept start up to `fromSec`
 * (around a part taken out), the new recording, and, when only a part was recorded over (`untilSec`), the take's
 * kept end after it. The website does the same as a delete then an insert, then renders the whole take.
 */
export function recordOverParts(
  take: { trim: [number, number]; cut?: [number, number] },
  source: string,
  recording: string,
  fromSec: number,
  untilSec?: number,
): { source: string; fromSec: number; toSec: number }[] {
  const [s, e] = take.trim
  const from = Math.max(s, Math.min(e, fromSec))
  const keep = (a: number, b: number) => {
    const out: [number, number][] = []
    if (take.cut && take.cut[0] < b && take.cut[1] > a) {
      if (take.cut[0] > a) out.push([a, take.cut[0]])
      if (take.cut[1] < b) out.push([take.cut[1], b])
    } else out.push([a, b])
    return out.filter(([x, y]) => y - x > 0.02).map(([x, y]) => ({ source, fromSec: round3(x), toSec: round3(y) }))
  }
  const parts = [...keep(s, from), { source: recording, fromSec: 0, toSec: 0 }]
  if (untilSec !== undefined && untilSec < e) parts.push(...keep(Math.max(from, untilSec), e))
  return parts
}
