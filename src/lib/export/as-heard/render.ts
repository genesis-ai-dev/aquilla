// AQU-2488 (Sam, Nov 9): turning the list's clips into sound, WITHOUT ever
// holding a long export in memory.
//
// An hour of audio is about 690 MB as decoded 48 kHz floats and 345 MB as the
// 16-bit samples that get written, so a 3.5-hour book cannot sit on the heap,
// as one array or as a cache of its decoded takes. The rules (AQU-1862's, from
// the organization's export, now for every export):
//
//   1. A recording is decoded ONCE, when the first clip that plays it is
//      needed. Every clip of the list that plays it is cut from it there and
//      then — its window, at its volume and fades — quantised to 16-bit and
//      handed to blob storage, which the browser keeps on disk. The decoded
//      floats are dropped before anything else is decoded.
//   2. A file is assembled as a list of blob parts: silence in reusable
//      chunks, a clip that sounds alone as a slice of its own blob (never
//      read), and only the stretches where clips sound over one another read
//      back, a few seconds at a time, summed and held at full scale.
//
// `peakPcmBytes` reports what a run really held, so the bound is a number the
// tests assert and a browser check can record.

import { parseFrontierAudioUrl } from "@/lib/audio/upload"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { toPcm16 } from "@/lib/audio/wav-encode"
import { applyClipLevelPcm } from "@/lib/export/clip-level"
import type { AsHeardClip } from "./list"

/** How the export reads audio. Injected: Web Audio is browser-only, and tests
 *  pass fakes. */
export interface AsHeardIo {
  projectId: string
  /** Fetch one stored recording's bytes (cache-first in production). */
  fetchBytes: (args: { projectId: string; fileId: string; audioId: string; ext: string }) => Promise<Uint8Array>
  /** Decode bytes to mono PCM at 48 kHz (production: decodeToMono48k). */
  decode: (bytes: Uint8Array) => Promise<Float32Array>
  signal?: AbortSignal
}

export interface SkippedClip {
  cellId: string
  audioId: string
  reason: string
}

/** A clip's sound, ready to write: 16-bit samples in blob storage. */
export interface ReadyClip {
  blob: Blob
  samples: number
}

/** Silence is written in chunks of this many samples (about 5.5 s) cut from
 *  one reusable buffer; a stem is mostly silence. */
export const SILENCE_CHUNK_SAMPLES = 1 << 18

/** How many recordings ahead of the one being written are fetched. Bytes
 *  only: decoding ahead would hold several recordings' floats at once. */
const FETCH_AHEAD = 4

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw (signal.reason as unknown) ?? new DOMException("Aborted", "AbortError")
}

export function samplesOf(sec: number): number {
  return Math.round(sec * TARGET_RATE)
}

/**
 * AQU-2488 (review, Nov 9): ONE block of zeros for every stretch of silence,
 * in every stem of every export. A `Blob` built from an array copies it, so
 * each stretch used to be new data: ten stems of a long file cost ten times
 * the file's length in storage (in memory, on Safari and Firefox), for a few
 * minutes of speech. A slice of a blob shares its storage.
 */
let sharedZeros: Blob | null = null
export function silenceBlock(): Blob {
  sharedZeros ??= new Blob([new Uint8Array(SILENCE_CHUNK_SAMPLES * 2)])
  return sharedZeros
}

/** Append `samples` of silence to `parts`, as slices of the shared block. */
export function pushSilence(parts: Blob[], samples: number): void {
  if (samples <= 0) return
  const zeros = silenceBlock()
  let left = samples
  while (left > 0) {
    const n = Math.min(left, SILENCE_CHUNK_SAMPLES)
    parts.push(n === SILENCE_CHUNK_SAMPLES ? zeros : zeros.slice(0, n * 2))
    left -= n
  }
}

interface Recording {
  key: string
  fileId: string
  audioId: string
  ext: string
  /** A generated voice stored as webm keeps a lossless WAV beside it. */
  preferWav: boolean
  /** The clips (by index) that play it and have not been read yet. */
  uses: number[]
  bytes?: Promise<{ bytes: Uint8Array; ext: string }>
  /** How many stored bytes are held for it now (0 once let go). */
  heldBytes: number
  cut?: Promise<void>
}

/**
 * The clips of one export, each decoded when first needed and kept in blob
 * storage until it has been written.
 */
export class ClipStore {
  readonly skipped: SkippedClip[] = []
  peakPcmBytes = 0
  /** AQU-2488 (review, Nov 9): the most STORED bytes (recordings as fetched,
   *  before decoding) the run held at once. Counted apart from the decoded
   *  audio, which is what hid finding 3 from every memory test. */
  peakStoredBytes = 0
  private livePcmBytes = 0
  private liveStoredBytes = 0
  private readonly recordings = new Map<string, Recording>()
  private readonly recordingOf: (Recording | null)[] = []
  private readonly ready = new Map<number, ReadyClip | null>()
  private unread = new Set<string>()
  private unreadCount = 0

  private readonly clips: readonly AsHeardClip[]
  private readonly io: AsHeardIo

  constructor(clips: readonly AsHeardClip[], io: AsHeardIo) {
    this.clips = clips
    this.io = io
    clips.forEach((clip, i) => {
      // A withheld clip is never read: it is silence, or no file.
      if (clip.withheld) {
        this.recordingOf.push(null)
        return
      }
      const parsed = parseFrontierAudioUrl(clip.url)
      if (!parsed) {
        this.recordingOf.push(null)
        this.ready.set(i, null)
        this.skipped.push({ cellId: clip.cellId, audioId: clip.audioId, reason: "unsupported audio URL (legacy clip)" })
        return
      }
      const key = `${clip.fileId}\u0000${parsed.audioId}.${parsed.ext}`
      let rec = this.recordings.get(key)
      if (!rec) {
        rec = {
          key, fileId: clip.fileId, audioId: parsed.audioId, ext: parsed.ext,
          preferWav: clip.generated && parsed.ext === "webm", uses: [], heldBytes: 0,
        }
        this.recordings.set(key, rec)
      }
      rec.uses.push(i)
      this.recordingOf.push(rec)
    })
  }

  private retain(bytes: number): void {
    this.livePcmBytes += bytes
    if (this.livePcmBytes > this.peakPcmBytes) this.peakPcmBytes = this.livePcmBytes
  }

  private release(bytes: number): void {
    this.livePcmBytes -= bytes
  }

  /** Let go of a recording's stored bytes (decoded, or no clip needs them). */
  private letGo(rec: Recording): void {
    rec.bytes = undefined
    this.liveStoredBytes -= rec.heldBytes
    rec.heldBytes = 0
  }

  /** The stored bytes of a clip's recording, as they were saved (the lossless
   *  copy of a generated voice where there is one). */
  storedBytes(index: number): Promise<{ bytes: Uint8Array; ext: string }> | null {
    const rec = this.recordingOf[index]
    if (!rec) return null
    if (!rec.bytes) {
      const fetching = (async () => {
        let got: { bytes: Uint8Array; ext: string } | null = null
        if (rec.preferWav) {
          const wav = await this.io
            .fetchBytes({ projectId: this.io.projectId, fileId: rec.fileId, audioId: rec.audioId, ext: "wav" })
            .catch(() => null)
          if (wav && wav.length > 0) got = { bytes: wav, ext: "wav" }
        }
        got ??= { bytes: await this.io.fetchBytes({ projectId: this.io.projectId, fileId: rec.fileId, audioId: rec.audioId, ext: rec.ext }), ext: rec.ext }
        // Counted only while this fetch is still the one the recording holds.
        if (rec.bytes === fetching) {
          rec.heldBytes = got.bytes.byteLength
          this.liveStoredBytes += rec.heldBytes
          if (this.liveStoredBytes > this.peakStoredBytes) this.peakStoredBytes = this.liveStoredBytes
        }
        return got
      })()
      rec.bytes = fetching
      // Awaited where it is used; this only keeps a failure that is still
      // queued from being reported as unhandled.
      fetching.catch(() => {})
    }
    return rec.bytes
  }

  /** Is this clip's sound already cut and waiting (its recording was decoded
   *  for an earlier clip)? */
  isReady(index: number): boolean {
    return this.ready.get(index) != null
  }

  /** What the clip's recording is stored as ("wav" where a generated voice
   *  keeps a lossless copy). */
  storedExt(index: number): string | null {
    const rec = this.recordingOf[index]
    return rec ? (rec.preferWav ? "wav" : rec.ext) : null
  }

  /**
   * Start fetching the recordings the next clips of THIS PASS will need, so a
   * long export is not one network round-trip after another.
   *
   * AQU-2488 (review, Nov 9): `upcoming` is the clips the writer is about to
   * read, in the order it will read them (one stem's clips, a mix's, the
   * clips in list order). It used to be the whole list's order, so while the
   * narrator's stem was written every other character's recordings were
   * fetched four at a time and held, undecoded, until their own stem's turn:
   * a book's worth of stored WAV on the heap before the second stem started.
   */
  fetchAhead(upcoming: Iterable<number>): void {
    const seen = new Set<Recording>()
    for (const i of upcoming) {
      if (seen.size >= FETCH_AHEAD) break
      const rec = this.recordingOf[i]
      if (!rec || seen.has(rec)) continue
      seen.add(rec)
      if (!rec.cut && rec.uses.length > 0 && !this.ready.has(i)) void this.storedBytes(rec.uses[0])
    }
  }

  private fail(rec: Recording, reason: string): void {
    for (const i of rec.uses) {
      this.ready.set(i, null)
      this.skipped.push({ cellId: this.clips[i].cellId, audioId: this.clips[i].audioId, reason })
    }
  }

  /** Decode a recording and cut every clip that plays it. */
  private cut(rec: Recording): Promise<void> {
    rec.cut ??= (async () => {
      let pcm: Float32Array | null = null
      try {
        const stored = await this.storedBytes(rec.uses[0])!
        // The compressed bytes are not needed again once decoded.
        this.letGo(rec)
        pcm = stored.bytes.length > 0 ? await this.io.decode(stored.bytes) : null
      } catch (err) {
        this.letGo(rec)
        this.fail(rec, `audio failed: ${err instanceof Error ? err.message : String(err)}`)
        return
      }
      if (!pcm || pcm.length === 0) {
        this.fail(rec, "empty audio clip")
        return
      }
      this.retain(pcm.length * 4)
      for (const i of [...rec.uses]) {
        const clip = this.clips[i]
        const start = Math.min(pcm.length, Math.max(0, samplesOf(clip.window.start)))
        // A take with no tail trim sounds to the recording's own end; the list
        // only knows that end from the length somebody stored.
        const end = clip.openEnd ? pcm.length : Math.min(pcm.length, Math.max(start, samplesOf(clip.window.end)))
        // The kept part at its volume and fades, as the timeline plays it.
        const kept = applyClipLevelPcm(pcm.subarray(start, end), TARGET_RATE, clip)
        const quantised = toPcm16(kept)
        this.retain(quantised.byteLength)
        this.ready.set(i, { blob: new Blob([quantised]), samples: quantised.length })
        this.release(quantised.byteLength)
      }
      this.release(pcm.length * 4)
    })()
    return rec.cut
  }

  /** A clip's sound; null when it could not be read (and `skipped` says why)
   *  or was withheld. */
  async get(index: number, upcoming?: Iterable<number>): Promise<ReadyClip | null> {
    throwIfAborted(this.io.signal)
    if (this.ready.has(index)) return this.ready.get(index) ?? null
    const rec = this.recordingOf[index]
    if (!rec) return null
    if (upcoming) this.fetchAhead(upcoming)
    await this.cut(rec)
    return this.ready.get(index) ?? null
  }

  /** The clip has been written (or will not be): let go of its blob, and of
   *  its recording's stored bytes once no clip still needs them. */
  drop(index: number): void {
    const rec = this.recordingOf[index]
    if (!rec) return
    // Kept as "read" (null) so a second ask never decodes again.
    this.ready.set(index, null)
    rec.uses = rec.uses.filter((i) => i !== index)
    if (rec.uses.length === 0) this.letGo(rec)
  }

  /** Was this clip read? False for one withheld, or one that failed. */
  wasRead(index: number): boolean {
    const clip = this.clips[index]
    if (clip.withheld) return false
    if (this.unreadCount !== this.skipped.length) {
      this.unread = new Set(this.skipped.map((s) => `${s.cellId}\u0000${s.audioId}`))
      this.unreadCount = this.skipped.length
    }
    return !this.unread.has(`${clip.cellId}\u0000${clip.audioId}`)
  }
}

export interface MixClip {
  /** Its place in the store. */
  index: number
  /** Where it starts on the file being written, in samples (may be < 0: its
   *  head is cut at 0:00). */
  at: number
  /** How long the list says it sounds, in samples. */
  samples: number
}

/** The clips a pass reads after position `from`, soonest first. */
export function* upcomingOf(order: readonly { index: number }[] | readonly number[], from: number): Generator<number> {
  for (let k = from; k < order.length; k++) {
    const item = order[k]
    yield typeof item === "number" ? item : item.index
  }
}

async function readPcm16(blob: Blob, from: number, count: number): Promise<Int16Array> {
  if (count <= 0) return new Int16Array(0)
  const buf = await blob.slice(from * 2, (from + count) * 2).arrayBuffer()
  return new Int16Array(buf, 0, Math.floor(buf.byteLength / 2))
}

/**
 * The clips laid on `totalSamples` of silence, each at its place, as 16-bit
 * blob parts to join. Where several sound at once they are summed and held at
 * full scale, as a mixer does: no ducking, no cutting off (AQU-2432, rule 7).
 */
export async function mixParts(
  clips: readonly MixClip[],
  totalSamples: number,
  store: ClipStore,
  opts: { onClip?: () => void; signal?: AbortSignal; keep?: boolean } = {},
): Promise<Blob[]> {
  const parts: Blob[] = []
  // Each clip's span on the file, clamped to it.
  const spans = clips
    .map((c) => ({ ...c, from: Math.max(0, c.at), to: Math.min(totalSamples, c.at + c.samples) }))
    .filter((c) => c.to > c.from)
    .sort((a, b) => a.from - b.from)
  const edges = [...new Set([0, totalSamples, ...spans.flatMap((c) => [c.from, c.to])])].sort((a, b) => a - b)
  let next = 0
  let active: typeof spans = []
  for (let e = 0; e + 1 < edges.length; e++) {
    throwIfAborted(opts.signal)
    const from = edges[e]
    const to = edges[e + 1]
    // Clips that ended are finished with; clips that start here come in.
    for (const c of active) {
      if (c.to <= from) {
        if (!opts.keep) store.drop(c.index)
        opts.onClip?.()
      }
    }
    active = active.filter((c) => c.to > from)
    while (next < spans.length && spans[next].from <= from) active.push(spans[next++])

    const sounding: { clip: (typeof spans)[number]; ready: ReadyClip }[] = []
    for (const c of active) {
      // AQU-2488 (review, Nov 9): fetching ahead follows THIS file's clips.
      const ready = await store.get(c.index, upcomingOf(spans, next))
      if (ready) sounding.push({ clip: c, ready })
    }
    if (sounding.length === 0) {
      pushSilence(parts, to - from)
      continue
    }
    if (sounding.length === 1) {
      // Alone: a slice of its own blob, never read. Past the end of what was
      // decoded (a recording shorter than its stored length), silence.
      const { clip, ready } = sounding[0]
      const offset = from - clip.at
      const have = Math.max(0, Math.min(to - from, ready.samples - offset))
      if (have > 0) parts.push(ready.blob.slice(offset * 2, (offset + have) * 2))
      pushSilence(parts, to - from - have)
      continue
    }
    // Several at once: read back a few seconds at a time and sum.
    for (let at = from; at < to; at += SILENCE_CHUNK_SAMPLES) {
      const n = Math.min(SILENCE_CHUNK_SAMPLES, to - at)
      const sum = new Int32Array(n)
      for (const { clip, ready } of sounding) {
        const offset = at - clip.at
        const pcm = await readPcm16(ready.blob, offset, Math.max(0, Math.min(n, ready.samples - offset)))
        for (let k = 0; k < pcm.length; k++) sum[k] += pcm[k]
      }
      const out = new Int16Array(n)
      for (let k = 0; k < n; k++) out[k] = sum[k] > 32767 ? 32767 : sum[k] < -32768 ? -32768 : sum[k]
      parts.push(new Blob([out]))
    }
  }
  for (const c of active) {
    if (!opts.keep) store.drop(c.index)
    opts.onClip?.()
  }
  return parts
}

/**
 * AQU-2489's seam: the samples of a file's parts as floats, a few seconds at a
 * time, for an encoder that is fed and awaited chunk by chunk
 * (`openAudioEncoder(format, sink)` → `await encoder.write([chunk])`). A file's
 * parts stay in blob storage; only the chunk being encoded is on the heap.
 */
export async function* floatChunks(
  parts: readonly Blob[],
  chunkSamples = SILENCE_CHUNK_SAMPLES,
  signal?: AbortSignal,
): AsyncGenerator<Float32Array> {
  for (const part of parts) {
    const total = Math.floor(part.size / 2)
    for (let at = 0; at < total; at += chunkSamples) {
      throwIfAborted(signal)
      const pcm = await readPcm16(part, at, Math.min(chunkSamples, total - at))
      const out = new Float32Array(pcm.length)
      for (let k = 0; k < pcm.length; k++) out[k] = pcm[k] < 0 ? pcm[k] / 0x8000 : pcm[k] / 0x7fff
      yield out
    }
  }
}
