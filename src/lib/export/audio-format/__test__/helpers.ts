// AQU-2489 (Sam, Nov 9): shared pieces for the audio-format tests.

import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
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

/** What macOS's `afinfo` says about a file, as text. It throws when Core
 *  Audio cannot open the file at all, which is the failure a phone shows as
 *  "cannot play". Only reads the file's description; nothing is played. */
export function coreAudioInfo(file: Uint8Array, extension: string): string {
  return inTempDir((dir) => {
    const input = join(dir, `in.${extension}`)
    writeFileSync(input, file)
    return execFileSync("/usr/bin/afinfo", [input], { stdio: "pipe" }).toString()
  })
}

/**
 * AQU-2489 (review, Nov 9): what Safari's AAC encoder hands back as its
 * "description" for 48 kHz mono, byte for byte from WebKit bug 302253
 * (https://bugs.webkit.org/show_bug.cgi?id=302253). It should be the two
 * bytes 0x11 0x88; Safari gives the whole 39-byte stream descriptor that has
 * those two bytes inside it (third line from the end).
 */
export const SAFARI_AAC_DESCRIPTION_48K_MONO = new Uint8Array([
  3, 128, 128, 128, 34, // the stream: 34 bytes follow
  0, 0, 0,
  4, 128, 128, 128, 20, // how to decode it: 20 bytes follow
  64, 20, 0, 24, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  5, 128, 128, 128, 2, // the decoder's own config: 2 bytes follow
  17, 136, // AAC-LC, 48 kHz, 1 channel
  6, 128, 128, 128, 1, 2,
])

/** Encode a WAV to raw AAC frames with Core Audio's encoder (the one Safari
 *  and Chrome on a Mac use), so the M4A writer can be fed real AAC in Node.
 *  `adtsFrames` are the same frames with their ADTS headers left on. */
export function coreAudioAacFrames(
  wav: Uint8Array,
  bitrate: number,
): { frames: Uint8Array[]; adtsFrames: Uint8Array[]; sampleRateIndex: number; channels: number } {
  return inTempDir((dir) => {
    const input = join(dir, "in.wav")
    const output = join(dir, "out.aac")
    writeFileSync(input, wav)
    execFileSync("/usr/bin/afconvert", ["-f", "adts", "-d", "aac", "-b", String(bitrate), input, output], { stdio: "pipe" })
    const adts = new Uint8Array(readFileSync(output))
    // ADTS: each frame has a 7-byte header (9 with a checksum) that carries
    // its own length. Strip the headers and what is left is what an MP4 holds.
    const frames: Uint8Array[] = []
    const adtsFrames: Uint8Array[] = []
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
      adtsFrames.push(adts.slice(at, at + length))
      at += length
    }
    return { frames, adtsFrames, sampleRateIndex, channels }
  })
}

// ---------------------------------------------------------------------------
// MP4 boxes, read back.
// ---------------------------------------------------------------------------

export interface Mp4Box {
  type: string
  /** Offset of the box's first byte (its size field) in the file. */
  offset: number
  size: number
  /** Everything after the 8-byte head. */
  body: Uint8Array
}

/** The boxes laid end to end in `bytes[from, to)`. Throws if they do not fill
 *  it exactly, which is how a wrong size anywhere shows up. */
export function mp4Boxes(bytes: Uint8Array, from = 0, to = bytes.byteLength): Mp4Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out: Mp4Box[] = []
  let at = from
  while (at < to) {
    if (at + 8 > to) throw new Error(`mp4: ${to - at} stray bytes at ${at}`)
    const size = view.getUint32(at)
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!)
    if (size < 8 || at + size > to) throw new Error(`mp4: box ${type} at ${at} has the impossible size ${size}`)
    out.push({ type, offset: at, size, body: bytes.subarray(at + 8, at + size) })
    at += size
  }
  return out
}

/** Follow a path of box types down from the top of the file, e.g.
 *  "moov/trak/mdia/mdhd". */
export function mp4Find(bytes: Uint8Array, path: string): Mp4Box {
  let boxes = mp4Boxes(bytes)
  let found: Mp4Box | undefined
  for (const type of path.split("/")) {
    found = boxes.find((b) => b.type === type)
    if (!found) throw new Error(`mp4: no ${type} box on the way to ${path}`)
    const start = found.offset + 8
    boxes = ["moov", "trak", "edts", "mdia", "minf", "stbl", "dinf", "udta"].includes(type)
      ? mp4Boxes(bytes, start, found.offset + found.size)
      : []
  }
  return found!
}

export function be32(bytes: Uint8Array, at: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at)
}

/** What an M4A says about where its real audio starts and how long it is. */
export interface M4aTiming {
  /** The edit list: play from `mediaTime`, for `duration` samples. Null when
   *  the file has none. */
  edit: { duration: number; mediaTime: number; rate: number } | null
  /** The length stated for the film and for the track, in samples. */
  movieDuration: number
  trackDuration: number
  /** The length of everything the frames decode to, lead-in and padding included. */
  mediaDuration: number
  /** The text of the `iTunSMPB` note, or null when the file has none. */
  iTunSMPB: string | null
}

export function m4aTiming(bytes: Uint8Array): M4aTiming {
  const trak = mp4Find(bytes, "moov/trak")
  const hasEdit = mp4Boxes(bytes, trak.offset + 8, trak.offset + trak.size).some((b) => b.type === "edts")
  let edit: M4aTiming["edit"] = null
  if (hasEdit) {
    const elst = mp4Find(bytes, "moov/trak/edts/elst").body
    if (be32(elst, 0) !== 0 || be32(elst, 4) !== 1) throw new Error("mp4: expected a version 0 edit list with one entry")
    edit = { duration: be32(elst, 8), mediaTime: be32(elst, 12), rate: be32(elst, 16) / 0x1_0000 }
  }
  let iTunSMPB: string | null = null
  const moov = mp4Find(bytes, "moov")
  if (mp4Boxes(bytes, moov.offset + 8, moov.offset + moov.size).some((b) => b.type === "udta")) {
    const meta = mp4Find(bytes, "moov/udta/meta")
    // `meta` has a version and flags before its boxes; `----` is a free-form
    // tag: who defined it, its name, its value.
    const ilst = mp4Boxes(bytes, meta.offset + 12, meta.offset + meta.size).find((b) => b.type === "ilst")!
    for (const item of mp4Boxes(bytes, ilst.offset + 8, ilst.offset + ilst.size)) {
      const parts = mp4Boxes(bytes, item.offset + 8, item.offset + item.size)
      const text = (type: string, skip: number) =>
        String.fromCharCode(...parts.find((b) => b.type === type)!.body.subarray(skip))
      if (item.type === "----" && text("mean", 4) === "com.apple.iTunes" && text("name", 4) === "iTunSMPB") {
        iTunSMPB = text("data", 8)
      }
    }
  }
  return {
    edit,
    movieDuration: be32(mp4Find(bytes, "moov/mvhd").body, 16),
    trackDuration: be32(mp4Find(bytes, "moov/trak/tkhd").body, 20),
    mediaDuration: be32(mp4Find(bytes, "moov/trak/mdia/mdhd").body, 16),
    iTunSMPB,
  }
}

// ---------------------------------------------------------------------------
// Stand-ins for the browser's AudioEncoder and AudioData, which Node lacks.
//
// The fake "encodes" by cutting the audio into 1024-sample frames, as AAC
// does, and writing a few bytes that depend on the samples and on the frame's
// number. It is not AAC, so nothing about SOUND is proved with it; what it
// proves is everything around the codec: what the writer feeds the encoder,
// that every frame it hands back lands in the file and its index, and what
// happens when the encoder refuses or fails.
// ---------------------------------------------------------------------------

export interface FakeCodecLog {
  /** Configs `isConfigSupported` was asked about. */
  asked: AudioEncoderConfig[]
  configured: AudioEncoderConfig[]
  /** One entry per AudioData the writer made. */
  fed: { format: string; sampleRate: number; frames: number; channels: number; timestamp: number; planes: Float32Array[]; closed: boolean }[]
  /** The frames the fake handed back, in order. */
  frames: Uint8Array[]
  encoderState: () => string
  /** The most pieces the encoder ever had waiting. */
  maxQueued: number
}

export function fakeAudioCodecs(
  options: {
    supported?: boolean
    /** Make `isConfigSupported` itself throw. */
    supportThrows?: boolean
    /** The decoder description sent with the first frame; null sends none. */
    description?: Uint8Array | null
    /** Report an encoder error once this many frames have been handed back. */
    failAfterFrames?: number
    /** Take this long over each piece, like a slow machine. */
    slowMs?: number
    /** Pad every frame out to this many bytes, so a few of them fill one of
     *  the muxer's 256 KB batches and the sink sees writes mid-file. */
    frameBytes?: number
    /** Hand back THESE frames (real AAC, say) in place of made-up ones: one
     *  for every 1024 samples fed, and whatever is left when flushed, as a
     *  real encoder's lead-in makes it return more frames than it was fed. */
    realFrames?: readonly Uint8Array[]
    /** Stamp the frames with times, the first one at this many microseconds
     *  (negative for an encoder that reports its lead-in that way). Left out,
     *  the frames carry no time at all. */
    firstTimestamp?: number
  } = {},
): { codecs: { AudioEncoder: typeof AudioEncoder; AudioData: typeof AudioData }; log: FakeCodecLog } {
  const description = options.description === undefined ? new Uint8Array([0x11, 0x88]) : options.description
  let state = "unconfigured"
  const log: FakeCodecLog = { asked: [], configured: [], fed: [], frames: [], encoderState: () => state, maxQueued: 0 }

  class FakeAudioData {
    readonly entry: FakeCodecLog["fed"][number]
    constructor(init: { format: string; sampleRate: number; numberOfFrames: number; numberOfChannels: number; timestamp: number; data: Float32Array }) {
      const planes = Array.from({ length: init.numberOfChannels }, (_, c) =>
        init.data.slice(c * init.numberOfFrames, (c + 1) * init.numberOfFrames),
      )
      this.entry = {
        format: init.format,
        sampleRate: init.sampleRate,
        frames: init.numberOfFrames,
        channels: init.numberOfChannels,
        timestamp: init.timestamp,
        planes,
        closed: false,
      }
      log.fed.push(this.entry)
    }
    close() {
      this.entry.closed = true
    }
  }

  class FakeAudioEncoder extends EventTarget {
    static async isConfigSupported(config: AudioEncoderConfig) {
      log.asked.push(config)
      if (options.supportThrows) throw new TypeError("bad config")
      return { supported: options.supported ?? true, config }
    }
    encodeQueueSize = 0
    private readonly init: { output: (chunk: unknown, meta?: unknown) => void; error: (e: Error) => void }
    private channels = 1
    private pending: number[][] = []
    private work: Promise<void> = Promise.resolve()

    constructor(init: { output: (chunk: unknown, meta?: unknown) => void; error: (e: Error) => void }) {
      super()
      this.init = init
    }
    get state() {
      return state
    }
    configure(config: AudioEncoderConfig) {
      log.configured.push(config)
      this.channels = config.numberOfChannels
      this.pending = Array.from({ length: this.channels }, () => [])
      state = "configured"
    }
    private emit(final: boolean) {
      const real = options.realFrames
      const more = () =>
        this.pending[0]!.length >= 1024 ||
        (final && (this.pending[0]!.length > 0 || (real != null && log.frames.length < real.length)))
      while (state === "configured" && more()) {
        const index = log.frames.length
        if (options.failAfterFrames != null && index >= options.failAfterFrames) {
          state = "closed"
          this.init.error(new Error("fake encoder gave up"))
          return
        }
        const bytes: number[] = [index & 0xff, this.channels]
        for (const plane of this.pending) {
          const frame = plane.splice(0, 1024)
          while (frame.length < 1024) frame.push(0)
          for (const at of [0, 256, 512, 768]) bytes.push(Math.round((frame[at]! + 1) * 127.5) & 0xff)
        }
        for (let i = 0; i < index % 7; i += 1) bytes.push(0xa0 + i)
        if (real && index >= real.length) return
        const frameBytes = real ? real[index]!.slice() : new Uint8Array(Math.max(bytes.length, options.frameBytes ?? 0))
        if (!real) frameBytes.set(bytes)
        log.frames.push(frameBytes)
        const chunk = {
          byteLength: frameBytes.byteLength,
          copyTo: (dest: Uint8Array) => dest.set(frameBytes),
          ...(options.firstTimestamp == null
            ? {}
            : { timestamp: options.firstTimestamp + Math.round((index * 1024 * 1_000_000) / log.configured[0]!.sampleRate) }),
        }
        const meta = index === 0 && description ? { decoderConfig: { description } } : index === 0 ? {} : undefined
        this.init.output(chunk, meta)
      }
    }
    encode(data: FakeAudioData) {
      if (state !== "configured") throw new DOMException("closed", "InvalidStateError")
      data.entry.planes.forEach((plane, c) => {
        for (const v of plane) this.pending[c]!.push(v)
      })
      this.encodeQueueSize += 1
      log.maxQueued = Math.max(log.maxQueued, this.encodeQueueSize)
      // Like the real one, the work happens later, off the caller's stack.
      this.work = this.work.then(async () => {
        if (options.slowMs) await new Promise((resolve) => setTimeout(resolve, options.slowMs))
        this.encodeQueueSize -= 1
        this.emit(false)
        this.dispatchEvent(new Event("dequeue"))
      })
    }
    async flush() {
      await this.work
      this.emit(true)
      if (state === "closed") throw new DOMException("closed", "InvalidStateError")
    }
    close() {
      state = "closed"
    }
  }

  return {
    codecs: {
      AudioEncoder: FakeAudioEncoder as unknown as typeof AudioEncoder,
      AudioData: FakeAudioData as unknown as typeof AudioData,
    },
    log,
  }
}

// ---------------------------------------------------------------------------
// AQU-2489 (Sam, Nov 9): MP3.
// ---------------------------------------------------------------------------

/** The MP3 encoder's WebAssembly as the app ships it, from the installed
 *  package. In a browser the app fetches this file from its own server. */
export const LAME_WASM_PATH = createRequire(import.meta.url).resolve("wasm-media-encoders/wasm/mp3")

/**
 * A stand-in for the browser's `fetch` that serves the encoder from disk (a
 * test has no server to fetch it from). It serves that one file and refuses
 * anything else, so a test sees every fetch the MP3 path makes. `fail` makes
 * the next fetches fail the way a browser does offline.
 */
export function lameFromDisk(): { fetch: typeof fetch; fetched: string[]; fail: boolean } {
  const state = {
    fetched: [] as string[],
    fail: false,
    fetch: (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      state.fetched.push(url)
      if (state.fail) throw new TypeError("Failed to fetch")
      if (!url.endsWith("/wasm-media-encoders/wasm/mp3.wasm")) throw new Error(`test fetch: nothing to serve at ${url}`)
      return new Response(new Uint8Array(readFileSync(LAME_WASM_PATH)))
    }) as typeof fetch,
  }
  return state
}

/** CRC-16 with polynomial 0xA001 (reflected 0x8005), from 0, worked bit by
 *  bit: written apart from the module's table-driven one so each checks the
 *  other. Check value: "123456789" gives 0xBB3D. */
export function crc16Reference(bytes: Uint8Array): number {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
  }
  return crc
}

export interface Mp3Frame {
  offset: number
  size: number
  kbps: number
  sampleRate: number
  /** 0 stereo, 1 joint stereo, 2 dual channel, 3 mono. */
  mode: number
  bytes: Uint8Array
}

/** What a file's Info frame says, read the way ffmpeg's mp3dec.c and
 *  Firefox's MP3FrameParser.cpp read it. */
export interface Mp3InfoTag {
  tag: "Info" | "Xing"
  flags: number
  frames?: number
  bytes?: number
  toc?: number[]
  quality?: number
  /** The LAME part, when the flags let a reader reach it. */
  lame?: {
    encoder: string
    method: number
    kbps: number
    delay: number
    padding: number
    misc: number
    musicLength: number
    musicCrc: number
    tagCrc: number
    /** The CRC of everything in the frame before the tag CRC. */
    tagCrcOfBytes: number
  }
}

export interface ParsedMp3 {
  /** The ID3v2 tag in front, if any: its size and its title. */
  id3: { size: number; version: number; title: string | null } | null
  /** The first frame, when it is an Info (or Xing) frame. */
  infoFrame: Mp3Frame | null
  info: Mp3InfoTag | null
  /** The audio frames, after the Info frame. */
  audio: Mp3Frame[]
}

const MPEG1_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const MPEG1_RATES = [44100, 48000, 32000]

/** Walk a whole MP3 file: tag, Info frame, every frame to the last byte.
 *  Throws if anything is out of place, which is how a wrong size shows up. */
export function parseMp3(bytes: Uint8Array): ParsedMp3 {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  let id3: ParsedMp3["id3"] = null
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6]! & 0x7f) << 21) | ((bytes[7]! & 0x7f) << 14) | ((bytes[8]! & 0x7f) << 7) | (bytes[9]! & 0x7f)
    let title: string | null = null
    let p = 10
    while (p + 10 <= 10 + size) {
      const id = String.fromCharCode(...bytes.subarray(p, p + 4))
      const frameSize = view.getUint32(p + 4)
      if (id === "\0\0\0\0" || frameSize === 0) break
      if (id === "TIT2") {
        const body = bytes.subarray(p + 10, p + 10 + frameSize)
        if (body[0] !== 1 || body[1] !== 0xff || body[2] !== 0xfe) throw new Error("id3: TIT2 is not little-endian UTF-16 with a mark")
        const units: number[] = []
        for (let i = 3; i + 1 < body.length; i += 2) units.push(body[i]! | (body[i + 1]! << 8))
        title = String.fromCharCode(...units)
      }
      p += 10 + frameSize
    }
    id3 = { size: 10 + size, version: bytes[3]!, title }
    at = 10 + size
  }
  const frames: Mp3Frame[] = []
  while (at < bytes.length) {
    if (at + 4 > bytes.length) throw new Error(`mp3: ${bytes.length - at} stray bytes at ${at}`)
    if (bytes[at] !== 0xff || (bytes[at + 1]! & 0xfe) !== 0xfa) throw new Error(`mp3: no MPEG-1 Layer III frame at ${at}`)
    const kbps = MPEG1_KBPS[bytes[at + 2]! >> 4]!
    const sampleRate = MPEG1_RATES[(bytes[at + 2]! >> 2) & 3]!
    const size = Math.floor((144_000 * kbps) / sampleRate) + ((bytes[at + 2]! >> 1) & 1)
    if (!kbps || !sampleRate || at + size > bytes.length) throw new Error(`mp3: impossible frame at ${at}`)
    frames.push({ offset: at, size, kbps, sampleRate, mode: bytes[at + 3]! >> 6, bytes: bytes.subarray(at, at + size) })
    at += size
  }
  const first = frames[0]
  let info: Mp3InfoTag | null = null
  if (first) {
    const fv = new DataView(first.bytes.buffer, first.bytes.byteOffset, first.bytes.byteLength)
    let p = 4 + (first.mode === 3 ? 17 : 32)
    const tag = String.fromCharCode(...first.bytes.subarray(p, p + 4))
    if (tag === "Info" || tag === "Xing") {
      const flags = fv.getUint32(p + 4)
      info = { tag, flags }
      p += 8
      if (flags & 1) (info.frames = fv.getUint32(p)), (p += 4)
      if (flags & 2) (info.bytes = fv.getUint32(p)), (p += 4)
      if (flags & 4) (info.toc = [...first.bytes.subarray(p, p + 100)]), (p += 100)
      if (flags & 8) {
        info.quality = fv.getUint32(p)
        p += 4
        const encoder = String.fromCharCode(...first.bytes.subarray(p, p + 9))
        if (encoder.startsWith("LAME")) {
          const l = p
          const delayBytes = first.bytes.subarray(l + 21, l + 24)
          info.lame = {
            encoder,
            method: first.bytes[l + 9]! & 0x0f,
            kbps: first.bytes[l + 20]!,
            delay: (delayBytes[0]! << 4) | (delayBytes[1]! >> 4),
            padding: ((delayBytes[1]! & 0x0f) << 8) | delayBytes[2]!,
            misc: first.bytes[l + 24]!,
            musicLength: fv.getUint32(l + 28),
            musicCrc: fv.getUint16(l + 32),
            tagCrc: fv.getUint16(l + 34),
            tagCrcOfBytes: crc16Reference(first.bytes.subarray(0, l + 34)),
          }
        }
      }
    }
  }
  return { id3, infoFrame: info ? first! : null, info, audio: info ? frames.slice(1) : frames }
}

// ---------------------------------------------------------------------------
// AQU-2489 (review finding 2, Nov 9): reading an MP3 from part-way in, the way
// an app on an iPhone or a Mac does when someone drags the slider: Apple's
// AVFoundation, in its default (fast, not "precise") mode. A small Swift
// program, compiled once per test run, decodes from a seek point and hands
// back the samples and the time it says they start at. Numbers only: nothing
// is ever played.
// ---------------------------------------------------------------------------

export const HAS_SWIFT = HAS_CORE_AUDIO && existsSync("/usr/bin/swiftc")

const APPLE_SEEK_SWIFT = String.raw`
import AVFoundation
import Foundation

// seek-read <file> <start seconds> <seconds> <out.f32>: prints "<presentation seconds> <rate> <channels>"
let args = CommandLine.arguments
let asset = AVURLAsset(url: URL(fileURLWithPath: args[1]))
guard let track = asset.tracks(withMediaType: .audio).first else { exit(2) }
let reader = try AVAssetReader(asset: asset)
let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
  AVFormatIDKey: kAudioFormatLinearPCM,
  AVLinearPCMBitDepthKey: 32,
  AVLinearPCMIsFloatKey: true,
  AVLinearPCMIsNonInterleaved: false,
  AVLinearPCMIsBigEndianKey: false,
])
reader.add(output)
reader.timeRange = CMTimeRange(
  start: CMTime(seconds: Double(args[2])!, preferredTimescale: 1_000_000),
  duration: CMTime(seconds: Double(args[3])!, preferredTimescale: 1_000_000))
guard reader.startReading() else { exit(3) }
var data = Data()
var first = -1.0
var rate = 0.0
var channels = 0
while let buffer = output.copyNextSampleBuffer() {
  if first < 0 {
    first = CMSampleBufferGetPresentationTimeStamp(buffer).seconds
    if let format = CMSampleBufferGetFormatDescription(buffer),
       let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee {
      rate = asbd.mSampleRate
      channels = Int(asbd.mChannelsPerFrame)
    }
  }
  if let block = CMSampleBufferGetDataBuffer(buffer) {
    let length = CMBlockBufferGetDataLength(block)
    var bytes = [UInt8](repeating: 0, count: length)
    CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: &bytes)
    data.append(contentsOf: bytes)
  }
}
try data.write(to: URL(fileURLWithPath: args[4]))
print("\(first) \(rate) \(channels)")
`

let appleSeekBinary: string | null = null

/** Compile the reader once (a few seconds); later calls reuse it. */
export function compileAppleSeekReader(): string {
  if (appleSeekBinary && existsSync(appleSeekBinary)) return appleSeekBinary
  const dir = mkdtempSync(join(tmpdir(), "aqu2489-seek-"))
  const source = join(dir, "seek-read.swift")
  writeFileSync(source, APPLE_SEEK_SWIFT)
  const binary = join(dir, "seek-read")
  execFileSync("/usr/bin/swiftc", ["-O", "-swift-version", "5", "-suppress-warnings", source, "-o", binary], { stdio: "pipe" })
  appleSeekBinary = binary
  return binary
}

export interface SeekRead {
  /** The time AVFoundation says the first sample it returned plays at. */
  presentationSeconds: number
  sampleRate: number
  /** The first channel, from that point on. */
  samples: Float32Array
}

/** Decode `seconds` of `file` from `startSeconds` with AVFoundation's default
 *  seeking. */
export function appleSeekRead(file: Uint8Array, extension: string, startSeconds: number, seconds: number): SeekRead {
  const binary = compileAppleSeekReader()
  return inTempDir((dir) => {
    const input = join(dir, `in.${extension}`)
    const output = join(dir, "out.f32")
    writeFileSync(input, file)
    const said = execFileSync(binary, [input, String(startSeconds), String(seconds), output], { stdio: "pipe" }).toString().trim().split(/\s+/)
    const raw = readFileSync(output)
    const channels = Number(said[2])
    const all = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4))
    const samples = new Float32Array(Math.floor(all.length / channels))
    for (let i = 0; i < samples.length; i += 1) samples[i] = all[i * channels]!
    return { presentationSeconds: Number(said[0]), sampleRate: Number(said[1]), samples }
  })
}

/**
 * Where in `whole` the samples `part[from, from + length)` really are: the
 * position whose samples match them most closely (the same decoder made both,
 * so a true match is near-exact), searched within `window` samples of
 * `around`. Returns the position of `part[0]` in `whole`.
 */
export function locate(whole: Float32Array, part: Float32Array, around: number, window: number, from = 4096, length = 2048): number {
  let best = -1
  let bestError = Infinity
  const lo = Math.max(0, around - window)
  const hi = Math.min(whole.length - length - from, around + window)
  const first = part[from]!
  for (let at = lo; at <= hi; at += 1) {
    if (Math.abs(whole[at + from]! - first) > 0.02) continue
    let error = 0
    for (let i = 0; i < length && error < bestError; i += 1) {
      const d = whole[at + from + i]! - part[from + i]!
      error += d * d
    }
    if (error < bestError) {
      bestError = error
      best = at
    }
  }
  return best
}
