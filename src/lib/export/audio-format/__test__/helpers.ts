// AQU-2489 (Sam, Nov 9): shared pieces for the audio-format tests.

import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { platform, tmpdir } from "node:os"
import { join } from "node:path"
import type { ByteSink, SinkBytes } from "../sink"

/** A sink that is simply the file in memory, with a log of what was asked of
 *  it. Deliberately not the Blob sink: the writers are checked against the
 *  plainest thing that could be right. */
export function memorySink(): ByteSink & { bytes(): Uint8Array; writes: number; patches: { position: number; length: number }[] } {
  let data = new Uint8Array(1024)
  let length = 0
  const sink = {
    writes: 0,
    patches: [] as { position: number; length: number }[],
    write(bytes: SinkBytes) {
      if (length + bytes.byteLength > data.length) {
        const grown = new Uint8Array(Math.max(data.length * 2, length + bytes.byteLength))
        grown.set(data.subarray(0, length))
        data = grown
      }
      data.set(bytes, length)
      length += bytes.byteLength
      sink.writes += 1
    },
    patch(position: number, bytes: SinkBytes) {
      if (position < 0 || position + bytes.byteLength > length) throw new RangeError("patch outside the file")
      data.set(bytes, position)
      sink.patches.push({ position, length: bytes.byteLength })
    },
    bytes: () => data.slice(0, length),
  }
  return sink
}

export function sine(frequency: number, sampleRate: number, frames: number, amplitude = 0.5, phase = 0): Float32Array {
  const out = new Float32Array(frames)
  for (let i = 0; i < frames; i += 1) out[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / sampleRate + phase)
  return out
}

/** Repeatable "any audio": noise from a fixed seed, so a failure reproduces. */
export function noise(frames: number, seed = 1, amplitude = 0.8): Float32Array {
  const out = new Float32Array(frames)
  let s = seed >>> 0
  for (let i = 0; i < frames; i += 1) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    out[i] = (s / 0x8000_0000 - 1) * amplitude
  }
  return out
}

/** Cut `samples` into pieces of the given sizes, cycling through them. */
export function inChunks(samples: Float32Array, sizes: readonly number[]): Float32Array[] {
  const out: Float32Array[] = []
  let at = 0
  let i = 0
  while (at < samples.length) {
    const size = Math.max(1, sizes[i % sizes.length]!)
    out.push(samples.subarray(at, Math.min(samples.length, at + size)))
    at += size
    i += 1
  }
  return out
}

export function rms(samples: ArrayLike<number>, from = 0, to = samples.length): number {
  let sum = 0
  for (let i = from; i < to; i += 1) sum += samples[i]! * samples[i]!
  return Math.sqrt(sum / Math.max(1, to - from))
}

export function db(ratio: number): number {
  return 20 * Math.log10(ratio)
}

/** The chunks of a RIFF file, by id, as views onto `bytes`. */
export function riffChunks(bytes: Uint8Array): { id: string; start: number; size: number; body: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (o: number) => String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!)
  const out: { id: string; start: number; size: number; body: Uint8Array }[] = []
  let at = 12
  while (at + 8 <= bytes.byteLength) {
    const size = view.getUint32(at + 4, true)
    out.push({ id: tag(at), start: at + 8, size, body: bytes.subarray(at + 8, at + 8 + size) })
    at += 8 + size + (size % 2)
  }
  return out
}

// ---------------------------------------------------------------------------
// A reference decoder that is not ours: macOS's own (Core Audio), through the
// `afconvert` tool every Mac has. It reads what a phone or a DAW on a Mac
// would read. Tests that use it run on a Mac and are skipped elsewhere (CI is
// Linux), so they are a developer-machine check, and say so in their names.
// ---------------------------------------------------------------------------

// `os.platform()`, not `process.platform`: the app's test environment swaps
// `process` for a browser stand-in that has no platform.
export const HAS_CORE_AUDIO = platform() === "darwin" && existsSync("/usr/bin/afconvert")

export interface Decoded {
  sampleRate: number
  /** One array per channel. */
  channels: Float32Array[]
}

function inTempDir<T>(run: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "aqu2489-"))
  try {
    return run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function readFloatWav(bytes: Uint8Array): Decoded {
  const chunks = riffChunks(bytes)
  const fmt = chunks.find((c) => c.id === "fmt ")!
  const data = chunks.find((c) => c.id === "data")!
  const fv = new DataView(fmt.body.buffer, fmt.body.byteOffset, fmt.body.byteLength)
  const channelCount = fv.getUint16(2, true)
  const sampleRate = fv.getUint32(4, true)
  const dv = new DataView(data.body.buffer, data.body.byteOffset, data.body.byteLength)
  const frames = Math.floor(data.size / (4 * channelCount))
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames))
  for (let f = 0; f < frames; f += 1) {
    for (let c = 0; c < channelCount; c += 1) channels[c]![f] = dv.getFloat32((f * channelCount + c) * 4, true)
  }
  return { sampleRate, channels }
}

/** Decode any audio file with Core Audio, to float samples at its own rate. */
export function coreAudioDecode(file: Uint8Array, extension: string): Decoded {
  return inTempDir((dir) => {
    const input = join(dir, `in.${extension}`)
    const output = join(dir, "out.wav")
    writeFileSync(input, file)
    execFileSync("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEF32", input, output], { stdio: "pipe" })
    return readFloatWav(readFileSync(output))
  })
}

/** Encode a WAV to raw AAC frames with Core Audio's encoder (the one Safari
 *  and Chrome on a Mac use), so the M4A writer can be fed real AAC in Node. */
export function coreAudioAacFrames(wav: Uint8Array, bitrate: number): { frames: Uint8Array[]; sampleRateIndex: number; channels: number } {
  return inTempDir((dir) => {
    const input = join(dir, "in.wav")
    const output = join(dir, "out.aac")
    writeFileSync(input, wav)
    execFileSync("/usr/bin/afconvert", ["-f", "adts", "-d", "aac", "-b", String(bitrate), input, output], { stdio: "pipe" })
    const adts = new Uint8Array(readFileSync(output))
    // ADTS: each frame has a 7-byte header (9 with a checksum) that carries
    // its own length. Strip the headers and what is left is what an MP4 holds.
    const frames: Uint8Array[] = []
    let at = 0
    let sampleRateIndex = 0
    let channels = 0
    while (at + 7 <= adts.length) {
      if (adts[at] !== 0xff || (adts[at + 1]! & 0xf0) !== 0xf0) throw new Error("not an ADTS frame")
      const hasChecksum = (adts[at + 1]! & 0x01) === 0
      sampleRateIndex = (adts[at + 2]! >> 2) & 0x0f
      channels = ((adts[at + 2]! & 0x01) << 2) | (adts[at + 3]! >> 6)
      const length = ((adts[at + 3]! & 0x03) << 11) | (adts[at + 4]! << 3) | (adts[at + 5]! >> 5)
      frames.push(adts.slice(at + (hasChecksum ? 9 : 7), at + length))
      at += length
    }
    return { frames, sampleRateIndex, channels }
  })
}
