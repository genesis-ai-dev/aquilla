// A recording's samples for the Station (AQU-2327): the stored bytes (the
// bytes cache first, as the chip's own player does — clip-preview.ts), decoded
// to mono at 48 kHz like every other decode in the app. The last few decodes
// are kept, so going back to a recording, or inserting one, is instant.

import { getTakeBytes } from "@/lib/audio/take-bytes"
import { fitsDecodeBudget, isTouchDevice, sniffAudioShape, TOUCH_DECODE_BUDGET_BYTES, typicalBitsPerSecond } from "@/lib/audio/decode-budget"
import { decodeToMono48k, TARGET_RATE } from "@/lib/audio/decode-mono"
import type { SyncTokenFetcher } from "@/lib/audio/peaks-loader"
import { audioMimeForExt } from "@/lib/audio/mime"
import { parseFrontierAudioUrl } from "@/lib/audio/upload"
import { peakOf, type PcmSource } from "./render"

export interface StationPcm extends PcmSource {
  /** Its loudest sample: every view of it is drawn against this. */
  peak: number
  /** Seconds. */
  duration: number
  /** The stored recording itself, to play it untouched without re-encoding
   *  (slice 12: a long recording plays from its own bytes). */
  original?: Blob
}

export interface LoadPcmArgs {
  url: string
  projectId: string
  /** The file that OWNS the clip (a cue sibling for a linked take). */
  fileId: string
  getSyncToken: SyncTokenFetcher
  /** The whole recording's length, when known: on a phone or an iPad, one too
   *  long to decode is refused before it is downloaded. */
  durationMs?: number | null
}

/** Past this many seconds the Station opens a recording in its long mode:
 *  trims, volume and fades work, deleting and inserting wait
 *  (useStationEditor's STATION_EDIT_MAX_SEC). It refuses nothing by length. */
export const STATION_MAX_SEC = 600

/** AQU-2835: a recording too long for this device's memory, refused before
 *  it is decoded. Only a phone or an iPad refuses. */
export class StationTooLongError extends Error {
  constructor() {
    super("This recording is too long to open in the Station on this device.")
    this.name = "StationTooLongError"
  }
}

export interface StationOpenCheck {
  /** A phone or an iPad. Default: this device. */
  touch?: boolean
  /** Bytes one decode may hold. Default: the touch budget (decode-budget.ts). */
  budget?: number
}

/**
 * AQU-2835: refuse what this device can't hold. The Station decodes the WHOLE
 * recording, even to edit one line of it (an imported line's trims are a
 * window onto it), so `durationMs` is the whole recording's length.
 *
 * A computer opens anything, as it did before AQU-2835: over 10 minutes it
 * opens in the long mode. A phone or an iPad refuses a decode past its memory
 * budget (one line of an hour-long import decoded about 690 MB and crashed the
 * tab); a length nobody knows is estimated from the file's size.
 */
export function assertStationCanOpen(bytes: Uint8Array | null, durationMs?: number | null, check: StationOpenCheck = {}): void {
  if (!(check.touch ?? isTouchDevice())) return
  const budget = check.budget ?? TOUCH_DECODE_BUDGET_BYTES
  const shape = bytes ? sniffAudioShape(bytes) : null
  const seconds = durationMs != null && durationMs > 0 ? durationMs / 1000 : (shape?.seconds ?? null)
  if (!bytes) {
    if (seconds != null && !fitsDecodeBudget({ seconds, rate: TARGET_RATE, channels: null }, budget)) throw new StationTooLongError()
    return
  }
  const cost = { seconds, rate: TARGET_RATE, channels: shape?.channels ?? null, compressedBytes: bytes.length, bitsPerSecond: typicalBitsPerSecond(bytes) }
  if (!fitsDecodeBudget(cost, budget)) throw new StationTooLongError()
}

// AQU-2835: a phone or an iPad keeps two decodes, not six (each can be 10
// minutes of samples).
const KEEP = isTouchDevice() ? 2 : 6
const decoded = new Map<string, Promise<StationPcm>>()

/** The decode's key: the stored object, not the take (one object can back
 *  many takes — pieces, a recording placed on two lines). */
export function pcmKey(url: string): string {
  const f = parseFrontierAudioUrl(url)
  return f ? `${f.audioId}.${f.ext}` : url
}

export function loadStationPcm(args: LoadPcmArgs): Promise<StationPcm> {
  const key = pcmKey(args.url)
  const hit = decoded.get(key)
  if (hit) {
    decoded.delete(key)
    decoded.set(key, hit)
    return hit
  }
  const p = (async () => {
    const f = parseFrontierAudioUrl(args.url)
    if (!f) throw new Error("This recording can't be opened here.")
    // AQU-2835: refused before the download when its length says so.
    assertStationCanOpen(null, args.durationMs)
    // AQU-2835: the one take reader (cache, network with a stall limit, cache).
    const bytes = await getTakeBytes({ projectId: args.projectId, fileId: args.fileId, audioId: f.audioId, ext: f.ext, getSyncToken: args.getSyncToken })
    assertStationCanOpen(bytes, args.durationMs)
    const data = await decodeToMono48k(bytes)
    const original = new Blob([bytes as BlobPart], { type: audioMimeForExt(f.ext) })
    return { data, rate: TARGET_RATE, peak: peakOf(data), duration: data.length / TARGET_RATE, original }
  })()
  decoded.set(key, p)
  p.catch(() => decoded.delete(key))
  while (decoded.size > KEEP) {
    const oldest = decoded.keys().next().value
    if (oldest === undefined) break
    decoded.delete(oldest)
  }
  return p
}

/** Samples someone handed in (a file, a recording), under a key of their own. */
export function putStationPcm(key: string, data: Float32Array, rate = TARGET_RATE): StationPcm {
  const pcm = { data, rate, peak: peakOf(data), duration: data.length / rate }
  decoded.set(key, Promise.resolve(pcm))
  return pcm
}

export function __resetStationPcmForTests(): void {
  decoded.clear()
}
