// AQU-2488 (Sam, Nov 9): turning the list's clips into sound, WITHOUT ever
// holding a long export in memory.
//
// An hour of audio is about 690 MB as decoded 48 kHz floats, so a 3.5-hour
// book cannot sit on the heap, as one array or as a cache of its decoded
// takes. The rules (AQU-1862's, from the organization's export, now for every
// export):
//
//   1. A recording is decoded ONCE, when the first clip that plays it is
//      needed. Every clip of the list that plays it is cut from it there and
//      then — its window, at its volume and fades — and handed to blob
//      storage. The decoded floats are dropped before anything else is
//      decoded.
//   2. A file is written as it is mixed: a few seconds at a time, each clip
//      read back from blob storage and summed where several sound at once,
//      straight into the file's encoder (./encode). Silence is a block of
//      zeros that is never stored.
//
// AQU-2488 / AQU-2489 (review, Nov 9): EVERYTHING STAYS IN FLOATING POINT
// UNTIL THE ENCODER. A clip is kept as 32-bit floats, and overlaps are summed
// as floats; nothing is rounded to 16-bit before mixing. (Clips used to be
// rounded to 16-bit as they were cut, so a 24-bit file would have held 16-bit
// audio, and an overlap was the sum of two roundings.)
//
// AQU-2488 (second review, Nov 9): so where two takes overlap, a 16-bit
// sample can differ from what the old export wrote by up to 2 steps, not 1:
// each of the two old roundings could be off by half a step, and the 16-bit
// writer scales a negative value by 32768 and a positive one by 32767, so a
// loud take and a loud take of the other sign, rounded apart, can land 2
// steps from their sum rounded once. Where nothing overlaps nothing differs.
//
// `peakPcmBytes` and `peakStoredBytes` report what a run really held, so the
// bound is a number the tests assert and a browser check can record.

import { parseFrontierAudioUrl } from "@/lib/audio/upload"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { applyClipLevelPcm, clipGainAt } from "@/lib/export/clip-level"
import { lineOf } from "@/lib/audio/take-gain"
import { GUARD_THRESHOLD, guardWhole } from "./peak-guard"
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
  /** AQU-2488 (sixth review, Nov 11): it was fetched, and this browser could
   *  not decode it. Its bytes are stored, and another browser may read them:
   *  it is not missing. */
  undecodable?: true
}

/** A clip's sound, ready to mix: 32-bit float samples (48 kHz, mono) in blob
 *  storage. */
export interface ReadyClip {
  blob: Blob
  samples: number
  /** AQU-2488 (fifth review, Nov 10): its loudest sample, at its own volume,
   *  and where its damaged samples were silenced (`withoutDamage`), as runs
   *  [from, to) of samples into it. */
  peak: number
  damage: readonly (readonly [number, number])[]
}

/**
 * AQU-2488 (fifth review, Nov 10): A DAMAGED SAMPLE IS JUDGED IN ITS OWN
 * TAKE, before anything is summed. A sample of a take, at the take's own
 * volume, that is not a number or is more than 4 times full scale (+12 dBFS)
 * is damage, not sound: the app raises a take by 6 dB at most, so a take at
 * full scale reaches 2, and only a broken frame or a decoder's glitch reaches
 * 4. It is written as silence and counted there, so it neither sets how far a
 * file is turned down nor ducks the sound around it. Takes summed past 4 are
 * sound, piled up, and are never judged. (AQU-2668: a take raised further,
 * by a line or a track, is judged against that raise: `withoutDamage`.)
 */
export const DAMAGED_ABOVE = 4

/** `block` with each damaged sample silenced (a copy, when it has one), its
 *  loudest sample, and where the damage was.
 *
 *  AQU-2668 (review, Dec 5): ONE RULE, AGAINST THE TAKE'S REAL GAIN. `gainAt(i)`
 *  is the whole factor the export applied to sample `i` (clip-level.ts
 *  `clipGainAt`: its line or flat volume, the evening-out correction, the
 *  track's volume and its fades). Where that raises the take, the bound
 *  rises with it: a sample is damage past DAMAGED_ABOVE × the gain, i.e. its
 *  recording read past 4 times full scale, whatever the line, the correction
 *  and the track added up to. Where it lowers it, the bound stays at
 *  DAMAGED_ABOVE. (A raise judged by the line alone let a glitch through
 *  under a negative correction, and zeroed a hot take on a raised track.)
 *  Read only for a sample already past DAMAGED_ABOVE. */
export function withoutDamage(block: Float32Array, gainAt?: (i: number) => number): { block: Float32Array; peak: number; damage: [number, number][] } {
  let out = block
  let peak = 0
  const damage: [number, number][] = []
  for (let i = 0; i < block.length; i++) {
    const v = block[i] < 0 ? -block[i] : block[i]
    // A NaN fails this.
    if (v <= DAMAGED_ABOVE || (gainAt && v <= DAMAGED_ABOVE * gainAt(i))) {
      if (v > peak) peak = v
      continue
    }
    if (out === block) out = block.slice()
    out[i] = 0
    const last = damage[damage.length - 1]
    if (last && last[1] === i) last[1] = i + 1
    else damage.push([i, i + 1])
  }
  return { block: out, peak, damage }
}

/** How many of a clip's damaged samples lie in [from, to) of it. */
export function damagedIn(ready: ReadyClip, from: number, to: number): number {
  let n = 0
  for (const [a, b] of ready.damage) n += Math.max(0, Math.min(b, to) - Math.max(a, from))
  return n
}

/** Samples mixed and handed to the encoder at a time (about 2.7 s). */
export const CHUNK_SAMPLES = 1 << 17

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
 * AQU-2488 (review, Nov 9): silence, as ONE block of zero samples that is
 * handed to the encoder again and again and never stored (the sink keeps the
 * encoder's zeros as slices of one shared block: ./silence-sink). Read only.
 */
let zeros: Float32Array | null = null
export function silence(samples: number): Float32Array {
  zeros ??= new Float32Array(CHUNK_SAMPLES)
  return zeros.subarray(0, Math.min(samples, CHUNK_SAMPLES))
}

/** `count` float samples of a ready clip, from sample `from`. */
export async function readFloats(blob: Blob, from: number, count: number): Promise<Float32Array> {
  if (count <= 0) return new Float32Array(0)
  const buf = await blob.slice(from * 4, (from + count) * 4).arrayBuffer()
  return new Float32Array(buf, 0, Math.floor(buf.byteLength / 4))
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
  /** AQU-2488 (second review, Nov 9): its one fetch failed; why. */
  fetchFailed?: string
  /** AQU-2488 (sixth review, Nov 11): it was fetched, and this browser could
   *  not decode it. */
  decodeFailed?: true
}

/**
 * The clips of one export, each decoded when first needed and kept in blob
 * storage until it has been written.
 */
export class ClipStore {
  readonly skipped: SkippedClip[] = []
  /** AQU-2488 (sixth review, Nov 11): clips whose recording this browser
   *  could not decode, put in the zip as they were saved after all
   *  (`copiedAsSaved`): no longer among `skipped`. */
  readonly copiedUnread: SkippedClip[] = []
  peakPcmBytes = 0
  /** AQU-2488 (review, Nov 9): the most STORED bytes (recordings as fetched,
   *  before decoding) the run held at once. Counted apart from the decoded
   *  audio, which is what hid finding 3 from every memory test. */
  peakStoredBytes = 0
  /** AQU-2488 (fifth review, Nov 10): the most clip sound, cut and waiting in
   *  blob storage to be written, the run held at once (`heldCutBytes` now). */
  peakCutBytes = 0
  heldCutBytes = 0
  private livePcmBytes = 0
  private liveStoredBytes = 0
  private readonly recordings = new Map<string, Recording>()
  private readonly recordingOf: (Recording | null)[] = []
  private readonly ready = new Map<number, ReadyClip | null>()
  /** How long each clip that was cut sounds, in samples. */
  private readonly cutSamples = new Map<number, number>()
  private unread = new Set<string>()
  private unreadCount = 0

  private readonly clips: readonly AsHeardClip[]
  private readonly io: AsHeardIo
  /** Clips that may be copied as they were saved (By line, the WAV box off):
   *  each recording's stored bytes are kept, once it is decoded (or found not
   *  to be decodable), until its last clip is written. */
  private readonly keepStoredBytes: boolean
  /** Sam, Dec 5 (question 245): a take with a volume line goes through
   *  Play's guard on its own (`guardWhole`) as it is cut. Set for a file of
   *  one voice (By line, By character, a one-voice By chapter file); never
   *  for a Mix, whose whole sum goes through the guard already. */
  private readonly guardLines: boolean
  /** The clips whose loud moments the guard squashed (`squashed`). */
  private readonly squashedClips = new Set<number>()

  constructor(clips: readonly AsHeardClip[], io: AsHeardIo, opts: { keepStoredBytes?: boolean; guardLines?: boolean } = {}) {
    this.clips = clips
    this.io = io
    this.keepStoredBytes = opts.keepStoredBytes === true
    this.guardLines = opts.guardLines === true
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

  /** A clip's sound, cut (or let go: null), counted while it is held. */
  private hold(index: number, ready: ReadyClip | null): void {
    const before = this.ready.get(index)
    if (before) this.heldCutBytes -= before.samples * 4
    if (ready) this.heldCutBytes += ready.samples * 4
    if (this.heldCutBytes > this.peakCutBytes) this.peakCutBytes = this.heldCutBytes
    this.ready.set(index, ready)
  }

  /** Let go of a recording's stored bytes (decoded, or no clip needs them). */
  private letGo(rec: Recording): void {
    rec.bytes = undefined
    this.liveStoredBytes -= rec.heldBytes
    rec.heldBytes = 0
  }

  /**
   * The stored bytes of a clip's recording, as they were saved (the lossless
   * copy of a generated voice where there is one).
   *
   * AQU-2488 (second review, Nov 9): A RECORDING IS FETCHED ONCE. A fetch
   * that failed is not tried again for the next piece of the same take: the
   * second piece of a cut take used to be fetched again after the first
   * failed, and was put in the zip while the lists and the Export window said
   * it could not be read. Every piece of a recording whose fetch failed fails
   * with it.
   */
  storedBytes(index: number): Promise<{ bytes: Uint8Array; ext: string }> | null {
    const rec = this.recordingOf[index]
    if (!rec) return null
    if (rec.fetchFailed != null) return Promise.reject(new Error(rec.fetchFailed))
    if (!rec.bytes) {
      const fetching = (async () => {
        if (rec.preferWav) {
          const wav = await this.io
            .fetchBytes({ projectId: this.io.projectId, fileId: rec.fileId, audioId: rec.audioId, ext: "wav" })
            .catch(() => null)
          if (wav && wav.length > 0) return { bytes: wav, ext: "wav" }
        }
        return { bytes: await this.io.fetchBytes({ projectId: this.io.projectId, fileId: rec.fileId, audioId: rec.audioId, ext: rec.ext }), ext: rec.ext }
      })()
      rec.bytes = fetching
      fetching.then(
        (got) => {
          // Counted only while this fetch is still the one the recording
          // holds (it is let go once decoded).
          if (rec.bytes !== fetching) return
          rec.heldBytes = got.bytes.byteLength
          this.liveStoredBytes += rec.heldBytes
          if (this.liveStoredBytes > this.peakStoredBytes) this.peakStoredBytes = this.liveStoredBytes
        },
        // Awaited where it is used, which says why; this keeps a failure that
        // is still queued from being reported as unhandled, and remembers it.
        (err: unknown) => {
          rec.fetchFailed ??= `audio failed: ${err instanceof Error ? err.message : String(err)}`
        },
      )
    }
    return rec.bytes
  }

  /** How long the clip sounds, in samples, once it has been cut; null before
   *  (or when it could not be read). */
  soundSamples(index: number): number | null {
    return this.cutSamples.get(index) ?? null
  }

  /** Sam, Dec 5 (question 245): the guard squashed this clip's loud moments
   *  (a take with a volume line, in a file of one voice). */
  squashed(index: number): boolean {
    return this.squashedClips.has(index)
  }

  /** AQU-2488 (sixth review, Nov 11): the clip's recording was fetched, and
   *  this browser could not decode it. */
  couldNotDecode(index: number): boolean {
    return this.recordingOf[index]?.decodeFailed === true
  }

  /** One key for every clip that plays the same recording; null for a clip
   *  never read. */
  recordingKey(index: number): string | null {
    return this.recordingOf[index]?.key ?? null
  }

  /**
   * AQU-2488 (sixth review, Nov 11): a clip whose recording this browser
   * could not decode is in the zip after all, as it was saved: it is moved
   * from `skipped` to `copiedUnread`, and counts as read.
   */
  copiedAsSaved(index: number): void {
    const clip = this.clips[index]
    const at = this.skipped.findIndex((s) => s.cellId === clip.cellId && s.audioId === clip.audioId)
    if (at < 0) return
    this.copiedUnread.push(...this.skipped.splice(at, 1))
    // `wasRead` reads `skipped` again.
    this.unreadCount = -1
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
      if (!rec.cut && rec.fetchFailed == null && rec.uses.length > 0 && !this.ready.has(i)) void this.storedBytes(rec.uses[0])
    }
  }

  private fail(rec: Recording, reason: string, undecodable = false): void {
    for (const i of rec.uses) {
      this.ready.set(i, null)
      this.skipped.push({ cellId: this.clips[i].cellId, audioId: this.clips[i].audioId, reason, ...(undecodable ? { undecodable: true as const } : {}) })
    }
  }

  /** Decode a recording and cut every clip that plays it. */
  private cut(rec: Recording): Promise<void> {
    rec.cut ??= (async () => {
      let pcm: Float32Array | null = null
      let stored: { bytes: Uint8Array; ext: string }
      try {
        stored = await this.storedBytes(rec.uses[0])!
      } catch (err) {
        // Its one fetch failed: every clip of it fails with it.
        rec.fetchFailed ??= `audio failed: ${err instanceof Error ? err.message : String(err)}`
        this.fail(rec, rec.fetchFailed)
        return
      }
      try {
        pcm = stored.bytes.length > 0 ? await this.io.decode(stored.bytes) : null
        // The compressed bytes are not needed again once decoded, unless a
        // clip may be copied from them.
        if (!this.keepStoredBytes) this.letGo(rec)
      } catch (err) {
        // AQU-2488 (fifth review, Nov 10): fetched, but not decodable: every
        // clip of it fails, in every export kind, the WAV box ticked or not.
        // It has no length anyone measured, so no place on the list's clock.
        // AQU-2488 (sixth review, Nov 11): NEVER LOST. Its stored bytes are
        // kept where a clip may be copied from them (By line and Data
        // egress's Clips, the WAV box off), and it is copied into the zip as
        // it was saved (./write, `writeClips`); anywhere else it is left out.
        rec.decodeFailed = true
        this.fail(rec, `audio failed: ${err instanceof Error ? err.message : String(err)}`, true)
        if (!this.keepStoredBytes) this.letGo(rec)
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
        const window = pcm.subarray(start, end)
        // The kept part at its volume and fades, as the timeline plays it.
        // Kept as floats: nothing is rounded before it is mixed.
        // AQU-2668: a volume line is on the recording's clock, so the kept
        // part names where it starts on it (the first sample cut).
        const keptStartMs = (start / TARGET_RATE) * 1000
        const kept = applyClipLevelPcm(window, TARGET_RATE, clip, keptStartMs)
        // AQU-2488 (fifth review, Nov 10): its damage judged here, in this
        // take alone. AQU-2668 (review, Dec 5): against the gain it was given,
        // all of it (`clipGainAt`), so a raise is never damage and a cut
        // never hides it.
        const clean = withoutDamage(kept, clipGainAt(clip, TARGET_RATE, kept.length, keptStartMs))
        // Sam, Dec 5 (question 245): A TAKE WITH A VOLUME LINE, IN A FILE OF
        // ONE VOICE, IS SQUASHED AS PLAY SQUASHES IT: through Play's guard
        // (./peak-guard), on its own, after its whole gain, so only its loud
        // moments come down and the file sounds like what was heard. Nothing
        // under the guard's threshold moves, and nothing it hands on passes
        // full scale, so such a take alone never turns its file down
        // (./encode, `turnDownDb`; two overlapping can still sum past it).
        // Every other take keeps the Nov 10 rule.
        let block = clean.block
        let peak = clean.peak
        if (this.guardLines && lineOf(clip) != null && clean.peak > GUARD_THRESHOLD) {
          block = guardWhole(clean.block, TARGET_RATE)
          peak = 0
          for (let k = 0; k < block.length; k++) {
            const v = block[k] < 0 ? -block[k] : block[k]
            if (v > peak) peak = v
          }
          // Said on its row only where the guard lowered a sample.
          for (let k = 0; k < block.length; k++) {
            if (block[k] !== clean.block[k]) {
              this.squashedClips.add(i)
              break
            }
          }
        }
        const copied = (kept !== window ? kept.byteLength : 0) + (clean.block !== kept ? clean.block.byteLength : 0) + (block !== clean.block ? block.byteLength : 0)
        this.retain(copied)
        this.hold(i, { blob: new Blob([block as Float32Array<ArrayBuffer>]), samples: kept.length, peak, damage: clean.damage })
        this.cutSamples.set(i, kept.length)
        this.release(copied)
      }
      this.release(pcm.length * 4)
    })()
    return rec.cut
  }

  /** A clip's sound; null when it could not be read (and `skipped` says why)
   *  or was withheld. `upcoming`: the clips this pass reads next. */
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
    this.hold(index, null)
    rec.uses = rec.uses.filter((i) => i !== index)
    if (rec.uses.length === 0) this.letGo(rec)
  }

  /**
   * AQU-2488 (fifth review, Nov 10): THESE CLIPS ARE WRITTEN AGAIN (a file of
   * one voice that passed full scale, ./encode). Each one that was read is cut
   * again when it is next asked for: its recording fetched again through the
   * export's reader, which reads what is already on the device first (the
   * browser's cache of the recordings, Data egress's own), and decoded again,
   * once for all of them. One that failed stays failed, and is not reported
   * twice.
   */
  again(indices: Iterable<number>): void {
    for (const i of indices) {
      const rec = this.recordingOf[i]
      if (!rec || !this.cutSamples.has(i)) continue
      this.hold(i, null)
      this.ready.delete(i)
      if (!rec.uses.includes(i)) rec.uses.push(i)
      rec.cut = undefined
    }
  }

  /** AQU-2488 (fifth review, Nov 10): let go of every clip's sound and every
   *  recording's stored bytes the store still holds: called when its file is
   *  finished, cancelled or failed, so nothing waits for the garbage
   *  collector to be found. What was read and how long it sounds is kept. */
  dispose(): void {
    for (const [i, ready] of this.ready) if (ready) this.hold(i, null)
    for (const rec of this.recordings.values()) this.letGo(rec)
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
   *  head is cut at 0:00). How long it sounds is how long it was cut. */
  at: number
}

/** The clips a pass reads after position `from`, soonest first. */
export function* upcomingOf(order: readonly { index: number }[] | readonly number[], from: number): Generator<number> {
  for (let k = from; k < order.length; k++) {
    const item = order[k]
    yield typeof item === "number" ? item : item.index
  }
}

interface Sounding {
  clip: MixClip
  ready: ReadyClip
  /** Where it stops on the file, in samples. */
  end: number
}

/**
 * The clips laid on `totalSamples` of silence, each at its place, handed to
 * `write` a few seconds at a time as 48 kHz mono floats. Where several sound
 * at once they are summed, as a mixer does: no ducking, no cutting off
 * (AQU-2432, rule 7). Each clip is decoded when the file reaches it, and let
 * go once it has been written. Resolves to how many of the clips' damaged
 * samples (`withoutDamage`) were laid down as silence.
 */
export async function mixInto(
  clips: readonly MixClip[],
  totalSamples: number,
  store: ClipStore,
  write: (chunk: Float32Array) => Promise<void>,
  opts: { onClip?: (index: number) => void; signal?: AbortSignal } = {},
): Promise<number> {
  const order = [...clips].sort((a, b) => a.at - b.at)
  let damaged = 0
  const finished = (c: MixClip): void => {
    store.drop(c.index)
    opts.onClip?.(c.index)
  }
  let next = 0
  let active: Sounding[] = []
  let t = 0
  while (t < totalSamples) {
    throwIfAborted(opts.signal)
    // Clips that start here come in, each decoded as it is reached.
    while (next < order.length && order[next].at <= t) {
      const clip = order[next++]
      const ready = await store.get(clip.index, upcomingOf(order, next))
      // AQU-2488 (review, Nov 9): how far it sounds is how far it was cut —
      // to its tail trim, or, with none, to the recording's own end, as Play
      // plays it — whatever length was stored for it. (It used to be cut at
      // its decoded end and sized by its stored length, so Mix and Stems lost
      // or padded what Clips kept.) Only the end of the file stops it.
      const end = ready ? Math.min(totalSamples, clip.at + ready.samples) : t
      if (ready && end > t) {
        active.push({ clip, ready, end })
        damaged += damagedIn(ready, t - clip.at, end - clip.at)
      } else finished(clip)
    }
    // The next stretch: up to the next clip that starts or stops.
    let to = Math.min(totalSamples, t + CHUNK_SAMPLES)
    if (next < order.length) to = Math.min(to, order[next].at)
    for (const a of active) to = Math.min(to, a.end)
    const n = to - t
    if (active.length === 0) {
      await write(silence(n))
    } else if (active.length === 1) {
      const a = active[0]
      await write(await readFloats(a.ready.blob, t - a.clip.at, n))
    } else {
      const sum = new Float32Array(n)
      for (const a of active) {
        const pcm = await readFloats(a.ready.blob, t - a.clip.at, n)
        for (let k = 0; k < pcm.length; k++) sum[k] += pcm[k]
      }
      await write(sum)
    }
    t = to
    // Clips that ended are finished with.
    for (const a of active) if (a.end <= t) finished(a.clip)
    active = active.filter((a) => a.end > t)
  }
  for (const a of active) finished(a.clip)
  // Clips that start at or after the end of the file never sound in it.
  while (next < order.length) finished(order[next++])
  return damaged
}

/** A ready clip's samples, to `write`, a few seconds at a time; resolves to
 *  how many of its damaged samples were silenced. */
export async function streamClip(ready: ReadyClip, write: (chunk: Float32Array) => Promise<void>, signal?: AbortSignal): Promise<number> {
  const total = ready.samples
  for (let at = 0; at < total; at += CHUNK_SAMPLES) {
    throwIfAborted(signal)
    await write(await readFloats(ready.blob, at, Math.min(CHUNK_SAMPLES, total - at)))
  }
  return damagedIn(ready, 0, total)
}
