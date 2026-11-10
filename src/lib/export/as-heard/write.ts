// AQU-2488 (Sam, Nov 9): THE THREE SHAPES OF AN AUDIO EXPORT (E3), each
// written from the one list of what plays when (./list):
//
//   MIX    one file, as you hear it. Every exported track mixed together.
//   STEMS  one file per track, or per character. All start at 0:00 and all are
//          the same length, so they drop into any audio or video program
//          already lined up. "Close up the silence" joins each stem's sound
//          with no silence between, for a voice sample.
//   CLIPS  one file per take, or per piece of a cut take.
//
// …and one list beside them that says where everything sits (`manifestCsv`).
//
// Every writer writes as it goes (./render): no decoded take is kept once it
// has been written, and no whole file is ever one array.
//
// The file format is a parameter (`ExportAudioFormat`). It is WAV, 16-bit,
// 48 kHz, mono for now; the format module (AQU-2489) plugs in here.

import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { audioMimeForExt } from "@/lib/audio/mime"
import { WAV_HEADER_BYTES, wavHeaderPcm16 } from "@/lib/audio/wav-encode"
import { buildBextPayload, readWavFormat, trimWav, withBwfTimestamp, type BextInfo } from "@/lib/export/audio-bwf"
import { hasClipLevel } from "@/lib/export/clip-level"
import { stripInternalIds } from "@/lib/export/internal-id-names"
import { NO_CHARACTER, ORIGINAL_TRACK_ID, type AsHeardClip, type AsHeardList, type AsHeardTrack } from "./list"
import { ClipStore, mixParts, samplesOf, throwIfAborted, upcomingOf, type AsHeardIo, type MixClip, type SkippedClip } from "./render"
import { uniqueEntryNames } from "./zip-store"

// ── The file format (the seam for AQU-2489) ─────────────────────────────────

//
// HOW THE FORMAT MODULE PLUGS IN. Every writer ends at one call:
// `await format.encode(parts, sampleRate, meta)`, where `parts` are the file's
// 16-bit mono samples as blob parts, in order. A format backed by a streaming
// encoder (`openAudioEncoder(format, sink)` returning `write/close/abort`,
// each `write` awaited) is an `ExportAudioFormat` whose `encode` does:
//
//   const sink = createBlobSink()
//   const encoder = await openAudioEncoder(id, sink, { sampleRate, channels: 1 })
//   try { for await (const chunk of floatChunks(parts)) await encoder.write([chunk]) }
//   catch (err) { await encoder.abort(); throw err }
//   await encoder.close()            // …and the sink's blob is the file
//
// (`floatChunks` is in ./render: a few seconds of floats at a time, so the
// file is never on the heap.) Nothing else in the writers knows the format:
// names take `format.ext`, and `encode` may be async.

export interface ExportAudioFormat {
  /** The file extension, without the dot. */
  ext: string
  mime: string
  /**
   * One file from 16-bit mono samples at `sampleRate`, handed over as blob
   * parts so a long file is never read into memory. `bext`: where the file
   * sits on the export's clock, for formats that can carry it.
   */
  encode(parts: readonly Blob[], sampleRate: number, meta?: { bext?: BextInfo }): Blob | Promise<Blob>
}

/** A WAV's sizes are 32-bit: about 12 hours of 16-bit mono at 48 kHz. */
const WAV_MAX_DATA_BYTES = 0xffffffff - 700

export class ExportTooLongError extends Error {
  constructor() {
    super("This export is too long for one WAV file.")
    this.name = "ExportTooLongError"
  }
}

function wavWithBext(parts: readonly Blob[], sampleRate: number, bext: BextInfo, dataBytes: number): Blob {
  const payload = buildBextPayload(bext)
  const plain = new DataView(wavHeaderPcm16(dataBytes, sampleRate))
  // RIFF/WAVE, then `bext` ahead of `fmt ` and `data`, where a reader expects
  // metadata.
  const head = new ArrayBuffer(12 + 8 + payload.byteLength + (WAV_HEADER_BYTES - 12))
  const bytes = new Uint8Array(head)
  const view = new DataView(head)
  bytes.set(new Uint8Array(plain.buffer, 0, 12), 0)
  view.setUint32(4, head.byteLength - 8 + dataBytes, true)
  bytes.set([0x62, 0x65, 0x78, 0x74], 12) // "bext"
  view.setUint32(16, payload.byteLength, true)
  bytes.set(payload, 20)
  bytes.set(new Uint8Array(plain.buffer, 12, WAV_HEADER_BYTES - 12), 20 + payload.byteLength)
  return new Blob([head, ...parts], { type: "audio/wav" })
}

/** WAV, 16-bit, 48 kHz, mono: LOTE's vendor's spec, and every export's today. */
export const WAV_PCM16_MONO: ExportAudioFormat = {
  ext: "wav",
  mime: "audio/wav",
  encode(parts, sampleRate, meta) {
    let dataBytes = 0
    for (const p of parts) dataBytes += p.size
    if (dataBytes > WAV_MAX_DATA_BYTES) throw new ExportTooLongError()
    if (meta?.bext) return wavWithBext(parts, sampleRate, meta.bext, dataBytes)
    return new Blob([wavHeaderPcm16(dataBytes, sampleRate), ...parts], { type: "audio/wav" })
  },
}

// ── Names ───────────────────────────────────────────────────────────────────

/**
 * A name as part of a file's name, IN ITS OWN SCRIPT. The exports used to
 * reduce every name to plain Latin letters, so a character named in Arabic,
 * Hindi or Chinese became "unnamed", then "unnamed_2". Letters, marks and
 * digits of any script are kept; only what a filesystem cannot hold, and
 * spaces, become "_".
 */
export function fileNamePart(name: string, fallback = "unnamed"): string {
  const cleaned = stripInternalIds(name)
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}‌‍.-]+/gu, "_")
    .replace(/^[_.]+|[_.]+$/g, "")
  return cleaned || fallback
}

function characterFilePart(name: string): string {
  return fileNamePart(name, NO_CHARACTER.name)
}

function csvCell(value: string | number | null | undefined): string {
  if (value == null) return ""
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Seconds as `HH:MM:SS.mmm`, the form every subtitle and edit tool reads. */
export function timecode(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return ""
  const ms = Math.max(0, Math.round(sec * 1000))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const pad = (n: number, w = 2) => String(n).padStart(w, "0")
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`
}

// ── The list in every zip ───────────────────────────────────────────────────

export interface ManifestRow {
  /** The file the recording is in; empty when it is in none. */
  file: string
  line: number
  reference: string | null
  character: string
  track: string
  piece: number | null
  /** On the export's clock (the file it is in starts at 0:00). */
  startSec: number
  endSec: number
  take: string
  /** Null for the original. */
  approved: boolean | null
  /** Why it is in no file, when it is not. */
  note: "" | "not approved" | "could not be read"
  lineId: string
}

export const MANIFEST_NAME = "manifest.csv"

/**
 * ONE LIST IN EVERY ZIP: each recording, the file it is in, its line,
 * character and track, where it starts and ends on the export's clock, which
 * take it is and whether it is approved. Real names, whatever the file names
 * had to become.
 */
export function manifestCsv(rows: readonly ManifestRow[]): string {
  const header = "file,line,reference,character,track,piece,start,end,start_seconds,end_seconds,take,approved,note,line_id"
  const body = rows.map((r) =>
    [
      csvCell(r.file),
      csvCell(r.line),
      csvCell(r.reference),
      csvCell(r.character),
      csvCell(r.track),
      csvCell(r.piece),
      csvCell(timecode(r.startSec)),
      csvCell(timecode(r.endSec)),
      csvCell(Math.round(Math.max(0, r.startSec) * 1000) / 1000),
      csvCell(Math.round(Math.max(0, r.endSec) * 1000) / 1000),
      csvCell(r.take),
      csvCell(r.approved == null ? "" : r.approved ? "yes" : "no"),
      csvCell(r.note),
      csvCell(r.lineId),
    ].join(","),
  )
  // A byte-order mark, so a spreadsheet opens names in Arabic or Hindi as
  // themselves.
  return "﻿" + [header, ...body].join("\n") + "\n"
}

export interface AsHeardEntry {
  name: string
  data: Blob
}

export interface AsHeardWritten {
  /** The audio files, in order. */
  entries: AsHeardEntry[]
  rows: ManifestRow[]
  /** Recordings that could not be read. */
  skipped: SkippedClip[]
  /** Recordings left silent (or with no file) for want of approval. */
  withheld: number
  /** Recordings written. */
  written: number
  /** How long the export runs, in seconds (Clips: the list's length). */
  totalSec: number
  /** The most decoded audio the run held at once, in bytes. */
  peakPcmBytes: number
  /** AQU-2488 (review, Nov 9): the most stored (not yet decoded) recordings'
   *  bytes the run held at once. */
  peakStoredBytes: number
}

interface WriteContext {
  io: AsHeardIo
  format?: ExportAudioFormat
  /** Called as each recording is finished with. */
  onProgress?: (done: number, total: number) => void
  /** What the track of a clip is called (the real name, for the list). */
  tracks: readonly AsHeardTrack[]
  /** What the original is called, in the list and as a stem. */
  originalName?: string
}

function trackNameOf(ctx: WriteContext): (clip: AsHeardClip) => string {
  const byId = new Map(ctx.tracks.map((tr) => [tr.id, tr.name]))
  return (clip) => (clip.trackId === ORIGINAL_TRACK_ID ? (ctx.originalName ?? "Original") : (byId.get(clip.trackId) ?? clip.trackId))
}

function rowsFor(
  list: AsHeardList,
  ctx: WriteContext,
  fileOf: (clip: AsHeardClip, index: number) => string,
  store: ClipStore,
  place: (clip: AsHeardClip, index: number) => { startSec: number; endSec: number } = (c) => c,
): ManifestRow[] {
  const trackName = trackNameOf(ctx)
  const referenceOf = new Map(list.lines.map((l) => [l.cellId, l.reference]))
  return list.clips.map((clip, i) => {
    const failed = !clip.withheld && !store.wasRead(i)
    const at = place(clip, i)
    return {
      file: clip.withheld || failed ? "" : fileOf(clip, i),
      line: clip.lineNumber,
      reference: referenceOf.get(clip.cellId) ?? null,
      character: clip.original ? "" : clip.character.name,
      track: trackName(clip),
      piece: clip.piece ?? null,
      startSec: at.startSec,
      endSec: at.endSec,
      take: clip.original ? "" : (clip.label ?? clip.audioId),
      approved: clip.approved,
      note: clip.withheld ? "not approved" : failed ? "could not be read" : "",
      lineId: clip.cellId,
    }
  })
}

function progressOf(ctx: WriteContext, total: number): () => void {
  let done = 0
  return () => {
    done += 1
    ctx.onProgress?.(Math.min(done, total), total)
  }
}

function toMixClips(list: AsHeardList, pick: (index: number) => boolean = () => true): MixClip[] {
  const out: MixClip[] = []
  list.clips.forEach((clip, index) => {
    if (!pick(index)) return
    out.push({ index, at: samplesOf(clip.startSec), samples: samplesOf(clip.endSec) - samplesOf(clip.startSec) })
  })
  return out
}

function summary(list: AsHeardList, store: ClipStore): Pick<AsHeardWritten, "skipped" | "withheld" | "written" | "peakPcmBytes" | "peakStoredBytes"> {
  const withheld = list.clips.filter((c) => c.withheld).length
  return {
    skipped: store.skipped,
    withheld,
    written: list.clips.length - withheld - store.skipped.length,
    peakPcmBytes: store.peakPcmBytes,
    peakStoredBytes: store.peakStoredBytes,
  }
}

// ── Mix ─────────────────────────────────────────────────────────────────────

/** One file, as you hear it. No file when nothing in it could be written. */
export async function writeMix(list: AsHeardList, ctx: WriteContext & { name: string }): Promise<AsHeardWritten> {
  const format = ctx.format ?? WAV_PCM16_MONO
  const store = new ClipStore(list.clips, ctx.io)
  const total = samplesOf(list.totalSec)
  const parts = await mixParts(toMixClips(list), total, store, { onClip: progressOf(ctx, list.clips.length), signal: ctx.io.signal })
  const done = summary(list, store)
  const name = `${ctx.name}.${format.ext}`
  const entries = done.written > 0 ? [{ name, data: await format.encode(parts, TARGET_RATE) }] : []
  return { entries, rows: rowsFor(list, ctx, () => (entries.length > 0 ? name : ""), store), totalSec: list.totalSec, ...done }
}

// ── Stems ───────────────────────────────────────────────────────────────────

export interface StemOptions {
  /** One stem per track, or per character. */
  by: "track" | "character"
  /** Join each stem's sound with no silence between (a voice sample). The
   *  stems then no longer line up with each other. */
  closeUpSilence?: boolean
  /** Written before and after each stem's name. */
  prefix?: string
  suffix?: string
}

interface Stem {
  key: string
  name: string
  clips: number[]
}

/**
 * Which stem each clip belongs to. Per character, a take on a layer track
 * (music, effects) is nobody's line: it goes to a stem of its own track's
 * name, and so does the original.
 */
function stemsOf(list: AsHeardList, ctx: WriteContext, by: StemOptions["by"]): Stem[] {
  const trackName = trackNameOf(ctx)
  const layers = new Set(ctx.tracks.filter((tr) => tr.layer).map((tr) => tr.id))
  const order: Stem[] = []
  const byKey = new Map<string, Stem>()
  list.clips.forEach((clip, i) => {
    const asTrack = by === "track" || clip.original || layers.has(clip.trackId)
    const key = asTrack ? `track\u0000${clip.trackId}` : `character\u0000${clip.character.key}`
    let stem = byKey.get(key)
    if (!stem) {
      stem = { key, name: asTrack ? trackName(clip) : clip.character.name, clips: [] }
      byKey.set(key, stem)
      order.push(stem)
    }
    stem.clips.push(i)
  })
  return order
}

export async function writeStems(list: AsHeardList, ctx: WriteContext & StemOptions): Promise<AsHeardWritten> {
  const format = ctx.format ?? WAV_PCM16_MONO
  const store = new ClipStore(list.clips, ctx.io)
  const total = samplesOf(list.totalSec)
  const tick = progressOf(ctx, list.clips.length)
  // The name is claimed before the stem is known to hold anything, so a stem
  // left out leaves a gap in the `_2` numbering rather than renaming others.
  const claim = uniqueEntryNames()
  const entries: AsHeardEntry[] = []
  const fileOfClip = new Map<number, string>()
  const placeOfClip = new Map<number, { startSec: number; endSec: number }>()
  for (const stem of stemsOf(list, ctx, ctx.by)) {
    throwIfAborted(ctx.io.signal)
    const name = claim(`${ctx.prefix ?? ""}${characterFilePart(stem.name)}${ctx.suffix ?? ""}.${format.ext}`)
    const mine = new Set(stem.clips)
    let parts: Blob[]
    if (ctx.closeUpSilence) {
      // Each clip after the one before it, in the order they are heard.
      parts = []
      let at = 0
      for (const [k, i] of stem.clips.entries()) {
        const clip = list.clips[i]
        const ready = await store.get(i, upcomingOf(stem.clips, k + 1))
        const samples = samplesOf(clip.endSec) - samplesOf(clip.startSec)
        if (ready) {
          const have = Math.min(samples, ready.samples)
          parts.push(ready.blob.slice(0, have * 2))
          // Where it sits in this file, for the list.
          placeOfClip.set(i, { startSec: at / TARGET_RATE, endSec: (at + have) / TARGET_RATE })
          at += have
        }
        store.drop(i)
        tick()
      }
    } else {
      parts = await mixParts(toMixClips(list, (i) => mine.has(i)), total, store, { onClip: tick, signal: ctx.io.signal })
    }
    // A stem none of whose recordings could be written (unread, or not
    // approved) is left out: nothing of it is in the export.
    if (!stem.clips.some((i) => store.wasRead(i))) continue
    for (const i of stem.clips) fileOfClip.set(i, name)
    entries.push({ name, data: await format.encode(parts, TARGET_RATE) })
  }
  const rows = rowsFor(
    list, ctx,
    (_clip, i) => fileOfClip.get(i) ?? "",
    store,
    (clip, i) => (ctx.closeUpSilence ? (placeOfClip.get(i) ?? { startSec: 0, endSec: 0 }) : clip),
  )
  return { entries, rows, totalSec: list.totalSec, ...summary(list, store) }
}

// ── Clips ───────────────────────────────────────────────────────────────────

export interface ClipOptions {
  /** "original" copies a recording as it was saved WHEN that is what plays —
   *  whole, at its recorded level. Anything trimmed, cut or with its own
   *  volume or fades is written in the export's format either way: an export
   *  contains what you hear. "encoded" writes every clip in that format. */
  as: "original" | "encoded"
  /** Written before each file's name (the file and the language). */
  prefix?: string
}

/** `…L0047p2_JHN_6_5_JESUS`: the line's number among every line of the file
 *  (hidden or not), its piece, its own reference, its character. */
export function clipFileStem(clip: AsHeardClip, reference: string | null, prefix = ""): string {
  const line = String(clip.lineNumber).padStart(4, "0")
  const piece = clip.piece != null ? `p${clip.piece}` : ""
  const ref = reference ? `_${fileNamePart(reference, "")}`.replace(/_$/, "") : ""
  const who = clip.original ? "ORIGINAL" : characterFilePart(clip.character.name)
  return `${prefix}L${line}${piece}${ref}_${who}`
}

export async function writeClips(list: AsHeardList, ctx: WriteContext & ClipOptions): Promise<AsHeardWritten> {
  const format = ctx.format ?? WAV_PCM16_MONO
  const store = new ClipStore(list.clips, ctx.io)
  const tick = progressOf(ctx, list.clips.length)
  const claim = uniqueEntryNames()
  const entries: AsHeardEntry[] = []
  const fileOfClip = new Map<number, string>()
  const referenceOf = new Map(list.lines.map((l) => [l.cellId, l.reference]))
  // ONE FOLDER PER TRACK (Sam, 2026-08-26), and only when more than one track
  // has something in the export.
  const contributing = [...new Set(list.clips.filter((c) => !c.withheld).map((c) => c.trackId))]
  const folders = new Map<string, string>()
  if (contributing.length > 1) {
    const trackName = trackNameOf(ctx)
    const claimFolder = uniqueEntryNames()
    for (const trackId of contributing) {
      const sample = list.clips.find((c) => c.trackId === trackId)!
      folders.set(trackId, claimFolder(fileNamePart(trackName(sample), "track")))
    }
  }

  const clipOrder = list.clips.map((_c, i) => i)
  for (const [i, clip] of list.clips.entries()) {
    throwIfAborted(ctx.io.signal)
    if (clip.withheld) {
      tick()
      continue
    }
    const stem = clipFileStem(clip, referenceOf.get(clip.cellId) ?? null, ctx.prefix)
    const folder = folders.get(clip.trackId)
    const bext: BextInfo = {
      // A hyphen, not a dash: the field is Latin-1.
      description: `${clip.original ? "ORIGINAL" : clip.character.name} - line ${clip.lineNumber}`,
      originator: "Aquilla",
      originatorRef: clip.cellId,
      timeReferenceSamples: Math.max(0, clip.startSec + list.originSec) * TARGET_RATE,
    }
    let data: Blob | null = null
    let ext = format.ext
    try {
      const whole = clip.window.start <= 0 && clip.openEnd
      store.fetchAhead(upcomingOf(clipOrder, i))
      // Copied as stored only when that can be what plays: the whole
      // recording, or a WAV (which is cut by byte range). A piece whose
      // recording was already decoded for the piece before it is not fetched
      // a second time.
      const copyable = whole || store.storedExt(i) === "wav"
      if (ctx.as === "original" && !hasClipLevel(clip) && copyable && !store.isReady(i)) {
        const stored = await store.storedBytes(i)
        if (stored && stored.bytes.length > 0) {
          // A PCM WAV is cut to what plays by byte range, in its own format.
          const cut = whole
            ? stored.bytes
            : trimWav(stored.bytes, { trimStartMs: clip.window.start * 1000, trimEndMs: clip.openEnd ? null : clip.window.end * 1000 })
          if (whole || cut !== stored.bytes) {
            // The stamp counts THIS file's samples, so it is written at the
            // file's own rate (a stored WAV is not always 48 kHz).
            const rate = readWavFormat(cut)?.sampleRate ?? TARGET_RATE
            const stamped = withBwfTimestamp(cut, { ...bext, timeReferenceSamples: Math.max(0, clip.startSec + list.originSec) * rate })
            data = new Blob([stamped as BlobPart], { type: audioMimeForExt(stored.ext) })
            ext = stored.ext
          }
        }
      }
      if (!data) {
        // Decoded, cut to what plays, at its volume and fades.
        const ready = await store.get(i)
        if (ready) data = await format.encode([ready.blob], TARGET_RATE, { bext })
      }
    } catch (err) {
      store.skipped.push({ cellId: clip.cellId, audioId: clip.audioId, reason: `audio failed: ${err instanceof Error ? err.message : String(err)}` })
    }
    store.drop(i)
    if (data) {
      const name = claim(`${folder ? `${folder}/` : ""}${stem}.${ext}`)
      fileOfClip.set(i, name)
      entries.push({ name, data })
    } else if (store.wasRead(i)) {
      store.skipped.push({ cellId: clip.cellId, audioId: clip.audioId, reason: "empty audio clip" })
    }
    tick()
  }
  const rows = rowsFor(list, ctx, (_clip, i) => fileOfClip.get(i) ?? "", store)
  return { entries, rows, totalSec: list.totalSec, ...summary(list, store) }
}

