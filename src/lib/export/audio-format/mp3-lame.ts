// AQU-2489 (Sam, Nov 9): the one door to LAME, the MP3 encoder the app ships.
//
// LAME is under the GNU LGPL (version 2 or later), and the app is not, so the
// encoder is kept as a library a person could swap for their own build:
//
//   - It is a file of its own, never part of the app's code: LAME compiled to
//     WebAssembly, `wasm-media-encoders/wasm/mp3.wasm`, exactly as the
//     package ships it (nothing here or in the build changes it). The build
//     copies it out as an asset; this fetches it the first time an MP3 is
//     asked for, and not before.
//   - It is reached only through the functions the WebAssembly exports, the
//     ones the package's C glue defines (src/wasm/lame/lame_enc.c: enc_init,
//     enc_get_pcm, enc_encode, enc_flush, enc_free). A rebuilt LAME with the
//     same glue drops in.
//   - The licence text (LAME-COPYING.txt) is an asset beside it, at
//     LAME_LICENCE_URL, for anything that shows the notice.
//
// AQU-2489 (review findings 9 and 10, Nov 9): the package's own JavaScript is
// not used at all; this file makes the same five calls its 5 KB MIT wrapper
// makes (src/encoder.ts, src/module.ts in wasm-media-encoders 0.7.0; its
// licence is in THIRD-PARTY-NOTICES). Two reasons:
//   - That wrapper's main file also holds LAME, and an Ogg encoder, inlined
//     as base64 text (784 KB). One careless import of it anywhere put a
//     second copy of LAME inside the app's JavaScript. With nothing of the
//     package's JavaScript in use there is nothing to import.
//   - Loading it took a dynamic import(), and a browser may keep a failed
//     import() failed for the rest of the page: offline once, MP3 would stay
//     broken until a reload. A failed fetch is never kept, so here a retry
//     really is a retry.
//
// What the licence asks for, where the source is, and how to swap the file:
// THIRD-PARTY-NOTICES, beside this file.

import lameLicenceUrl from "./LAME-COPYING.txt?url"
import type { AudioChannelCount, AudioSampleRate } from "./formats"
// The package's map names this file `./wasm/mp3`; its `./wasm/mp3.wasm` entry
// points at a file that does not exist (a typo in 0.7.0). A `?url` import is
// only the file's address: nothing is fetched until loadLame().
import lameWasmUrl from "wasm-media-encoders/wasm/mp3?url"

/** Where the encoder's WebAssembly is served from. */
export const LAME_WASM_URL: string = lameWasmUrl
/** Where LAME's licence text (the GNU LGPL, version 2) is served from. */
export const LAME_LICENCE_URL: string = lameLicenceUrl

/**
 * AQU-2489 (review finding 5, Nov 9): the notice LAME's licence (LGPL-2.0,
 * section 6) asks the product to show: that MP3 export uses LAME, that LAME
 * is under the LGPL, the licence's text, and where the source is. `line` is
 * the one short visible line; `text` and the links go behind a click. The
 * desktop About window shows exactly this (src-tauri/src/about.html; a test
 * holds the two together). The web app has no such place yet: the new
 * Export window shows it beside the MP3 choice (THIRD-PARTY-NOTICES).
 */
export const MP3_ENCODER_NOTICE = {
  line: "MP3 export uses LAME",
  text:
    "MP3 files are made with LAME 3.100, © the LAME developers, which is free software under the GNU Library " +
    "General Public License, version 2 or (at your option) any later version.",
  /** The licence's full text, shipped with the app beside the encoder. */
  licenceUrl: LAME_LICENCE_URL,
  /** The exact source of the encoder the app ships. */
  sourceUrl: "https://github.com/arseneyr/lame/tree/98db548e8e851defbba3184125ce10725355c332",
  homepageUrl: "https://lame.sourceforge.io/",
} as const

/** The encoder, as the MP3 writer uses it. `encode` and `finalize` return a
 *  view into the encoder's own memory, valid only until its next call: copy
 *  it before anything else is asked of the encoder. */
export interface LameEncoder {
  encode(channels: readonly Float32Array[]): Uint8Array
  finalize(): Uint8Array
  /** Hand LAME's working memory back. Nothing may be asked of it after. */
  release(): void
}

export interface LameConfig {
  sampleRate: AudioSampleRate
  channels: AudioChannelCount
  /** kbit/s, constant. */
  kbps: number
}

/** What the WebAssembly says it is, from its own version() and mime_type():
 *  the package's 0.7.0 build of LAME's MP3 encoder. A rebuilt file has to say
 *  the same (the package's Makefile writes it in). */
const EXPECTED_BUILD = "wasm-media-encoders-0.7.0"
const EXPECTED_KIND = "audio/mpeg"

/** The functions and memory the encoder's WebAssembly exports (lame_enc.c,
 *  plus Emscripten's own). Pointers are byte offsets into `memory`. */
interface LameExports {
  memory: WebAssembly.Memory
  _initialize(): void
  malloc(bytes: number): number
  free(pointer: number): void
  version(): number
  mime_type(): number
  /** Takes the settings block (see openLameEncoder); returns 0 if refused. */
  enc_init(params: number): number
  /** Room for `samples` per channel; returns where the channels' pointers are. */
  enc_get_pcm(cfg: number, samples: number): number
  enc_get_out_buf(cfg: number): number
  /** Encode `samples` per channel from that room; returns the bytes made. */
  enc_encode(cfg: number, samples: number): number
  enc_flush(cfg: number): number
  enc_free(cfg: number): void
}

let compiling: Promise<WebAssembly.Module> | null = null

/**
 * Fetch and compile the encoder (about 133 KB), once a page. Every MP3 after
 * the first reuses it, offline too. A failure is not kept: the next call
 * fetches again.
 *
 * Fetched and compiled as bytes rather than streamed: streaming compile
 * refuses a file the server does not label `application/wasm`, and the bytes
 * are the same either way.
 */
export function loadLame(): Promise<WebAssembly.Module> {
  compiling ??= (async () => {
    const response = await fetch(LAME_WASM_URL)
    if (!response.ok) throw new Error(`the MP3 encoder's file could not be fetched (HTTP ${response.status})`)
    return WebAssembly.compile(await response.arrayBuffer())
  })().catch((error: unknown) => {
    compiling = null
    throw error
  })
  return compiling
}

function readText(memory: WebAssembly.Memory, pointer: number): string {
  const bytes = new Uint8Array(memory.buffer, pointer)
  const end = bytes.indexOf(0)
  return String.fromCharCode(...bytes.subarray(0, end < 0 ? 0 : end))
}

/**
 * A new LAME encoder, configured: constant bit rate, the file's own sample
 * rate in and out (LAME is never asked to resample, and left to itself it
 * would lower the rate of a low-bit-rate file), one or two channels.
 *
 * Each file gets its own instance and its own memory (16 MB to start), so
 * two files can be written at once.
 */
export async function openLameEncoder(config: LameConfig): Promise<LameEncoder> {
  const module = await loadLame()
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: {
      proc_exit: (code: number) => {
        throw new Error(`the MP3 encoder stopped (exit ${code})`)
      },
    },
    env: { emscripten_notify_memory_growth: () => {} },
  })
  const lame = instance.exports as unknown as LameExports
  lame._initialize()
  const build = readText(lame.memory, lame.version())
  const kind = readText(lame.memory, lame.mime_type())
  if (build !== EXPECTED_BUILD || kind !== EXPECTED_KIND) {
    throw new Error(`the MP3 encoder's file is "${build}" (${kind}), not "${EXPECTED_BUILD}" (${EXPECTED_KIND})`)
  }

  // The settings block (lame_enc.c's PARAMS, packed): channels and sample
  // rate in, bit rate in kbit/s, VBR quality (below 0 means "constant bit
  // rate"), sample rate out.
  const params = lame.malloc(20)
  if (!params) throw new Error("the MP3 encoder ran out of memory")
  const settings = new DataView(lame.memory.buffer, params, 20)
  settings.setUint32(0, config.channels, true)
  settings.setUint32(4, config.sampleRate, true)
  settings.setUint32(8, config.kbps, true)
  settings.setFloat32(12, -1, true)
  settings.setUint32(16, config.sampleRate, true)
  let cfg = lame.enc_init(params)
  lame.free(params)
  if (!cfg) throw new Error(`the MP3 encoder refused ${config.kbps} kbit/s, ${config.sampleRate} Hz, ${config.channels} channel(s)`)

  const alive = (): number => {
    if (!cfg) throw new Error("the MP3 encoder was already let go")
    return cfg
  }
  // Views are made afresh for every call: LAME's memory can grow, and a
  // grown memory leaves old views pointing at nothing.
  const output = (bytes: number): Uint8Array => {
    if (bytes < 0) throw new Error(`the MP3 encoder failed (LAME error ${bytes})`)
    return new Uint8Array(lame.memory.buffer, lame.enc_get_out_buf(alive()), bytes)
  }

  return {
    encode(channels) {
      const samples = channels[0]?.length ?? 0
      const table = lame.enc_get_pcm(alive(), samples)
      if (!table) throw new Error("the MP3 encoder ran out of memory")
      const pointers = new Uint32Array(lame.memory.buffer, table, config.channels)
      for (let c = 0; c < config.channels; c += 1) {
        new Float32Array(lame.memory.buffer, pointers[c]!, samples).set(channels[c] ?? channels[0]!)
      }
      return output(lame.enc_encode(alive(), samples))
    },
    finalize() {
      return output(lame.enc_flush(alive()))
    },
    release() {
      if (cfg) lame.enc_free(cfg)
      cfg = 0
    },
  }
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
