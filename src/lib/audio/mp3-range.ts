// AQU-2835: read one section of a long MP3 over the network, not the whole
// recording. Trimming one line of an hour-long sermon re-measured it by
// downloading all 57 MB again; ten trims were 570 MB of hotspot data.
//
// A constant-bitrate MP3 has the same number of bytes every second, so the
// bytes of [start, end) follow from the file's size and length. The range is
// widened by a second each side, read with a Range request, and cut at the
// first real frame (a header whose length lands on another header) so it
// decodes on its own (mp3-window.ts); where that frame sits in time follows the
// same way. Only for constant bitrate: a VBR file (a Xing or VBRI header) has no
// such rule, so it is null and the caller falls back.

import { id3v2Length, parseMp3FrameHeader } from "./mp3-chunks"

/** Bytes to read first: the ID3 tag (usually small) and the first frames. */
export const MP3_HEAD_BYTES = 64 * 1024

export interface Mp3SectionRange {
  /** Byte range to request, [start, end). */
  start: number
  end: number
  /** Bytes per second of audio. */
  bytesPerSec: number
  /** Where the audio's first frame starts. */
  audioStart: number
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, Math.min(b.length, at + n)))

/** A VBR stream announces itself in its first frame. */
function isVbr(head: Uint8Array, at: number, len: number): boolean {
  const frame = ascii(head, at, Math.min(len, 200))
  return frame.includes("Xing") || frame.includes("VBRI")
}

/**
 * The byte range holding [startSec, endSec) (plus `marginSec` each side) of a
 * constant-bitrate MP3 of `totalBytes` and `durationSec`, from its first bytes.
 * Null when it isn't one.
 */
export function mp3SectionRange(head: Uint8Array, totalBytes: number, durationSec: number, startSec: number, endSec: number, marginSec = 1): Mp3SectionRange | null {
  if (!(durationSec > 0) || !(totalBytes > 0)) return null
  const at = id3v2Length(head)
  const h = parseMp3FrameHeader(head, at)
  if (!h) return null
  const next = parseMp3FrameHeader(head, at + h.length)
  if (!next || next.sampleRate !== h.sampleRate) return null
  if (isVbr(head, at, h.length)) return null
  const bytesPerSec = (totalBytes - at) / durationSec
  const byteAt = (sec: number) => at + Math.max(0, sec) * bytesPerSec
  const start = Math.max(at, Math.floor(byteAt(startSec - marginSec)))
  const end = Math.min(totalBytes, Math.ceil(byteAt(endSec + marginSec)))
  if (end <= start) return null
  return { start, end, bytesPerSec, audioStart: at }
}

/**
 * The range's bytes from its first real frame, and that frame's time in the
 * recording, seconds. Null when no frame is found.
 */
export function alignMp3Range(bytes: Uint8Array, rangeStart: number, plan: Pick<Mp3SectionRange, "bytesPerSec" | "audioStart">): { bytes: Uint8Array; atSec: number } | null {
  const limit = Math.min(bytes.length - 4, 64 * 1024)
  for (let p = 0; p <= limit; p++) {
    const h = parseMp3FrameHeader(bytes, p)
    if (!h) continue
    const next = parseMp3FrameHeader(bytes, p + h.length)
    if (!next || next.sampleRate !== h.sampleRate) continue
    return { bytes: bytes.subarray(p), atSec: (rangeStart + p - plan.audioStart) / plan.bytesPerSec }
  }
  return null
}
