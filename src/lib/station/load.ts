// A recording's samples for the Station (AQU-2327): the stored bytes (the
// bytes cache first, as the chip's own player does — clip-preview.ts), decoded
// to mono at 48 kHz like every other decode in the app. The last few decodes
// are kept, so going back to a recording, or inserting one, is instant.

import { getTakeBytes } from "@/lib/audio/take-bytes"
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
}

const KEEP = 6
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
    // AQU-2835: the one take reader (cache, network with a stall limit, cache).
    const bytes = await getTakeBytes({ projectId: args.projectId, fileId: args.fileId, audioId: f.audioId, ext: f.ext, getSyncToken: args.getSyncToken })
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
