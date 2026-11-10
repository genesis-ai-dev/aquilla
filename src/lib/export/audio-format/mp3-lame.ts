// AQU-2489 (Sam, Nov 9): the one door to LAME, the MP3 encoder the app ships.
//
// LAME is under the GNU LGPL (version 2 or later), and the app is not, so the
// encoder is kept as a library a person could swap for their own build:
//
//   - It is a file of its own, never part of the app's code: LAME compiled to
//     WebAssembly, `wasm-media-encoders/wasm/mp3.wasm`, exactly as the
//     package ships it (nothing here or in the build changes it). The build
//     copies it out as an asset; this fetches it when it is needed.
//   - It is reached only through the package's small, documented interface
//     (configure, encode, finalize), from the package's MIT-licensed wrapper.
//   - Neither is loaded until someone exports an MP3: both come in by dynamic
//     import, so they sit in a chunk of their own and the main bundle carries
//     neither. Nothing else in the app imports the package (this is the only
//     file that names it, and only inside import()).
//   - The licence text (LAME-COPYING.txt) is loaded the same way, so every
//     build that carries the encoder carries the licence beside it.
//
// What the licence asks for, where the source is, and how to swap the file:
// THIRD-PARTY-NOTICES, beside this file.

import type { AudioChannelCount, AudioSampleRate } from "./formats"

/** The encoder, as the MP3 writer uses it. `encode` and `finalize` return a
 *  view into the encoder's own memory, valid only until its next call: copy
 *  it before anything else is asked of the encoder. */
export interface LameEncoder {
  encode(channels: readonly Float32Array[]): Uint8Array
  finalize(): Uint8Array
}

export interface LameConfig {
  sampleRate: AudioSampleRate
  channels: AudioChannelCount
  /** kbit/s, constant. */
  kbps: number
}

/** Bit rates the package's wrapper accepts, kbit/s. */
type WrapperBitrate = 8 | 16 | 24 | 32 | 40 | 48 | 64 | 80 | 96 | 112 | 128 | 160 | 192 | 224 | 256 | 320

interface LoadedLame {
  createEncoder: typeof import("wasm-media-encoders").createEncoder
  module: WebAssembly.Module
}

let loading: Promise<LoadedLame> | null = null

async function load(): Promise<LoadedLame> {
  const [createEncoder, wasm] = await Promise.all([
    // Taken apart right here, in this exact shape, on purpose: it is what
    // lets the bundler keep ONLY `createEncoder`. The package's main file
    // also carries the encoder (and an Ogg one) inlined as base64 text for
    // its own convenience functions; a plain `import()` brings that along,
    // which puts a second copy of LAME inside the app's JavaScript (measured
    // in a production build with the repo's Vite 8.3.5, Nov 9: a 784 KB
    // chunk; in this shape, 5 KB and no LAME in it).
    import("wasm-media-encoders").then(({ createEncoder }) => createEncoder),
    // The package's map names this file `./wasm/mp3`; its `./wasm/mp3.wasm`
    // entry points at a file that does not exist (a typo in 0.7.0).
    import("wasm-media-encoders/wasm/mp3?url"),
    import("./LAME-COPYING.txt?url"),
  ])
  // Fetched and compiled here rather than handed to the package as a URL: the
  // package would compile it with `instantiateStreaming`, which refuses a
  // file the server does not label `application/wasm`; the bytes are the
  // same either way.
  const response = await fetch(wasm.default)
  if (!response.ok) throw new Error(`the MP3 encoder's file could not be fetched (HTTP ${response.status})`)
  const module = await WebAssembly.compile(await response.arrayBuffer())
  return { createEncoder, module }
}

/**
 * A new LAME encoder, configured: constant bit rate, the file's own sample
 * rate in and out (LAME is never asked to resample, and left to itself it
 * would lower the rate of a low-bit-rate file), one or two channels.
 *
 * The first call fetches and compiles the encoder (about 130 KB, once a
 * page); later ones reuse it. A failed load is not kept, so the next export
 * tries again.
 */
export async function openLameEncoder(config: LameConfig): Promise<LameEncoder> {
  loading ??= load().catch((error: unknown) => {
    loading = null
    throw error
  })
  const { createEncoder, module } = await loading
  const encoder = await createEncoder("audio/mpeg", module)
  encoder.configure({
    sampleRate: config.sampleRate,
    channels: config.channels,
    bitrate: config.kbps as WrapperBitrate,
    outputSampleRate: config.sampleRate,
  })
  return encoder
}

/**
 * AQU-2489 (Sam, Nov 9): what LAME does to the level. At a constant bit rate
 * it scales the audio down a little before encoding, so that the decoded file
 * has room for the overshoot MP3 coding adds and does not clip: by 0.95
 * (0.45 dB) up to 160 kbit/s, 0.97 (0.26 dB) at 192, 0.98 at 224, none at
 * 256 and 320. It is LAME's own default (its presets table), the same in
 * every program that uses LAME, and it is left as it is: undoing it would let
 * a mix that peaks near full scale clip in every player.
 *
 * So an MP3 of a mix is this much quieter than the WAV of it, which matters
 * to anyone measuring loudness: an MP3 meant to measure -16 LUFS at 128
 * kbit/s needs the mix at -15.55. Measured, mono and stereo, every rate: a
 * 1 kHz tone decoded by macOS's own decoder comes out at exactly these.
 */
export function lameLevelScale(kbps: number): number {
  if (kbps <= 160) return 0.95
  if (kbps <= 192) return 0.97
  if (kbps <= 224) return 0.98
  return 1
}

/** The encoder LAME's own frames come from: its tag says the same. */
export const LAME_VERSION = "3.100"

/**
 * LAME's lead-in, in samples: what it puts in front of the audio before the
 * first real sample, at any rate, when it is not resampling (it never is
 * here). A decoder adds its own 529 on top and takes both off when the file
 * says so (mp3-file.ts writes it into the LAME tag).
 *
 * Measured, not just read from LAME's source (ENCDELAY in encoder.h): a click
 * at sample 10,000, encoded and decoded by macOS's own MP3 decoder from a
 * file that says nothing, comes out at sample 10,576, at both 44.1 and 48 kHz.
 */
export const LAME_ENCODER_DELAY = 576
