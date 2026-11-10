// AQU-2488 (review, Nov 9): where an export's audio files are written. The
// format module's own Blob sink (audio-format/sink.ts) with one difference:
// SILENCE IS NEVER STORED TWICE.
//
// A stem is mostly silence, and every stem of a file is as long as the file.
// Each write to a Blob sink becomes a Blob of its own, and a Blob built from
// an array copies it, so ten stems of an hour-long episode used to cost ten
// hours of storage for a few minutes of speech (in memory, on Safari and
// Firefox). Here a write that is all zeros (the encoder's bytes for silence:
// WAV with no dither, at any depth, rate or channel count) is kept as a slice
// of ONE shared block of zeros, made once for the page and shared by every
// sink, stem and export. A slice of a blob shares its storage.

import type { SinkBytes } from "@/lib/export/audio-format"

/** The shared block of zeros (1 MB). Runs of silence longer than it are
 *  several slices of it. */
const ZERO_BYTES = 1 << 20
let sharedZeros: Blob | null = null
function zeroBlock(): Blob {
  sharedZeros ??= new Blob([new Uint8Array(ZERO_BYTES)])
  return sharedZeros
}

function allZero(bytes: Uint8Array): boolean {
  // Four bytes at a time where the view allows it: a stem's silence is
  // checked at memory speed, and a write with sound in it stops at its first
  // non-zero byte.
  const head = bytes.byteOffset % 4 === 0 ? Math.floor(bytes.byteLength / 4) : 0
  if (head > 0) {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, head)
    for (let i = 0; i < words.length; i++) if (words[i] !== 0) return false
  }
  for (let i = head * 4; i < bytes.byteLength; i++) if (bytes[i] !== 0) return false
  return true
}

export interface SilenceSharingSink {
  write(bytes: SinkBytes): void
  patch(position: number, bytes: SinkBytes): void
  readonly byteLength: number
  /** The finished file. Call after the encoder's close(). */
  toBlob(mimeType: string): Blob
}

export function silenceSharingSink(): SilenceSharingSink {
  const parts: Blob[] = []
  let length = 0
  /** Zeros written and not yet laid down as slices (consecutive silent
   *  writes are joined, so an hour of silence is a few hundred slices). */
  let zeroRun = 0
  const layZeros = (): void => {
    const zeros = zeroBlock()
    while (zeroRun > 0) {
      const n = Math.min(zeroRun, ZERO_BYTES)
      parts.push(n === ZERO_BYTES ? zeros : zeros.slice(0, n))
      zeroRun -= n
    }
  }
  return {
    get byteLength() {
      return length
    },
    write(bytes) {
      if (bytes.byteLength === 0) return
      length += bytes.byteLength
      if (allZero(bytes)) {
        zeroRun += bytes.byteLength
        return
      }
      layZeros()
      parts.push(new Blob([bytes]))
    },
    patch(position, bytes) {
      layZeros()
      if (position < 0 || position + bytes.byteLength > length) {
        throw new RangeError("export sink: patch outside the bytes written so far")
      }
      // As the format module's Blob sink: the part a patch lands in is
      // stitched from its untouched slices and the new bytes, so no audio is
      // read back.
      let partStart = 0
      let from = position
      let remaining: Uint8Array = bytes
      for (let i = 0; i < parts.length && remaining.byteLength > 0; i++) {
        const part = parts[i]
        const partEnd = partStart + part.size
        if (from < partEnd) {
          const at = from - partStart
          const take = Math.min(remaining.byteLength, part.size - at)
          parts[i] = new Blob([part.slice(0, at), remaining.subarray(0, take) as Uint8Array<ArrayBuffer>, part.slice(at + take)])
          remaining = remaining.subarray(take)
          from += take
        }
        partStart = partEnd
      }
    },
    toBlob(mimeType) {
      layZeros()
      return new Blob(parts, { type: mimeType })
    },
  }
}
