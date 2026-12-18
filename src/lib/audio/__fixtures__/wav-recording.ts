// AQU-2501 (stage 1): a long WAV recording for the queue's suites, without its
// megabytes. Its bytes are made as they are read, a range at a time, as the
// windows of a long take read them (memory-windows.ts).
//
//   - Its header NAMES it: an "id  " chunk before its audio, which every window
//     carries, since a window is cut behind the file's own header.
//   - Every sample says which frame of the recording it is — channel 0 the
//     frame's low 15 bits, channel 1 the rest — so a stub decoder that really
//     reads the PCM (`decodeWavFixture`) shows exactly which part of the
//     recording a take is playing, to the sample: a test can never agree with
//     the code by construction about where a window, a piece or a join falls.
//
// Not shipped behaviour.

/** The fixture's rate: the audio context's, so no test has to resample. */
export const FIXTURE_WAV_RATE = 48000
const CHANNELS = 2
const BLOCK = CHANNELS * 2

const tag = (out: Uint8Array, at: number, s: string) => { for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i) }

/** The header of recording `id`, `sec` long: RIFF, fmt, its name, and its audio's chunk header. */
export function wavFixtureHead(id: string, sec: number): Uint8Array {
  const name = new TextEncoder().encode(id)
  const idLen = name.byteLength + (name.byteLength & 1)
  const out = new Uint8Array(12 + 24 + 8 + idLen + 8)
  const dv = new DataView(out.buffer)
  const frames = Math.round(sec * FIXTURE_WAV_RATE)
  tag(out, 0, "RIFF")
  dv.setUint32(4, out.byteLength - 8 + frames * BLOCK, true)
  tag(out, 8, "WAVE")
  tag(out, 12, "fmt ")
  dv.setUint32(16, 16, true)
  dv.setUint16(20, 1, true)
  dv.setUint16(22, CHANNELS, true)
  dv.setUint32(24, FIXTURE_WAV_RATE, true)
  dv.setUint32(28, FIXTURE_WAV_RATE * BLOCK, true)
  dv.setUint16(32, BLOCK, true)
  dv.setUint16(34, 16, true)
  tag(out, 36, "id  ")
  dv.setUint32(40, name.byteLength, true)
  out.set(name, 44)
  const data = 44 + idLen
  tag(out, data, "data")
  dv.setUint32(data + 4, frames * BLOCK, true)
  return out
}

/** Bytes [start, end) of recording `id`, `sec` long (null past its end). */
export function wavFixtureBytes(id: string, sec: number, start: number, end: number): Uint8Array | null {
  const head = wavFixtureHead(id, sec)
  const h = head.byteLength
  const total = h + Math.round(sec * FIXTURE_WAV_RATE) * BLOCK
  const to = Math.min(end, total)
  if (start >= to) return null
  const out = new Uint8Array(to - start)
  if (start < h) out.set(head.subarray(start, Math.min(to, h)))
  // The audio: the whole frames covering the range, then the bytes asked for.
  const d0 = Math.max(start, h) - h
  const d1 = to - h
  if (d1 > d0) {
    const f0 = Math.floor(d0 / BLOCK)
    const f1 = Math.ceil(d1 / BLOCK)
    const pcm = new DataView(new ArrayBuffer((f1 - f0) * BLOCK))
    for (let f = f0; f < f1; f++) {
      pcm.setInt16((f - f0) * BLOCK, f & 0x7fff, true)
      pcm.setInt16((f - f0) * BLOCK + 2, (f >> 15) & 0x7fff, true)
    }
    out.set(new Uint8Array(pcm.buffer, d0 - f0 * BLOCK, d1 - d0), h + d0 - start)
  }
  return out
}

/** A decoded fixture window: which recording, and which frame each sample is. */
export interface FixtureBuffer {
  id: string
  duration: number
  length: number
  numberOfChannels: number
  sampleRate: number
  /** The recording frame sample `i` of this buffer is. */
  frameAt(i: number): number
  getChannelData(ch: number): Float32Array
}

/** A stub decoder that really reads a fixture WAV's PCM; null for other bytes. */
export function decodeWavFixture(b: ArrayBuffer): FixtureBuffer | null {
  const bytes = new Uint8Array(b)
  if (bytes.byteLength < 12 || String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF") return null
  const dv = new DataView(b)
  let id = ""
  for (let off = 12; off + 8 <= bytes.byteLength; ) {
    const name = String.fromCharCode(...bytes.subarray(off, off + 4))
    const size = dv.getUint32(off + 4, true)
    if (name === "id  ") id = new TextDecoder().decode(bytes.subarray(off + 8, off + 8 + size))
    if (name === "data") {
      const pcm = new DataView(b, off + 8, Math.min(size, bytes.byteLength - off - 8))
      const length = Math.floor(pcm.byteLength / BLOCK)
      const ch = (c: number) => {
        const out = new Float32Array(length)
        for (let i = 0; i < length; i++) out[i] = pcm.getInt16(i * BLOCK + c * 2, true) / 32768
        return out
      }
      return {
        id,
        duration: length / FIXTURE_WAV_RATE,
        length,
        numberOfChannels: CHANNELS,
        sampleRate: FIXTURE_WAV_RATE,
        frameAt: (i) => pcm.getInt16(i * BLOCK, true) + pcm.getInt16(i * BLOCK + 2, true) * 32768,
        getChannelData: ch,
      }
    }
    off += 8 + size + (size & 1)
  }
  return null
}

/** The recording frame a scheduled part starts on: `offset` seconds into its buffer. */
export function frameAtOffset(buffer: FixtureBuffer, offsetSec: number): number {
  return buffer.frameAt(Math.round(offsetSec * buffer.sampleRate))
}
