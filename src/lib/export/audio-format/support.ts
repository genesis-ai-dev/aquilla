// AQU-2489 (Sam, Nov 9): can THIS browser write a given format?
//
// WAV is plain arithmetic and always can. MP3 is written by LAME, which ships
// with the app as WebAssembly, so it can wherever WebAssembly runs: every
// browser the app supports. M4A depends on the browser having an AAC
// encoder, which is asked, not guessed from the browser's name: the answer
// differs by browser, by version and by operating system, and it changes as
// browsers ship.

import { AUDIO_FORMATS, resolveAudioFormat, type AudioFileFormat, type AudioFormatInfo } from "./formats"
import { browserAudioCodecs, m4aWriteSupport, type AudioCodecs } from "./m4a-writer"
import { mp3WriteSupport } from "./mp3-writer"

export type CannotWriteReason =
  /** M4A: the browser has no audio encoder at all (Safari before 26, Firefox
   *  for Android). */
  | "no-audio-encoder"
  /** M4A: it has one, but not for AAC (Firefox; any browser on desktop Linux
   *  or ChromeOS; Chrome and Edge on a Windows "N" edition). */
  | "no-aac-encoder"
  /** MP3: the browser cannot run WebAssembly, which the app's MP3 encoder
   *  is. Only where it has been switched off (Apple's Lockdown Mode, some
   *  locked-down company setups) or the page's security policy forbids it. */
  | "no-webassembly"

export type WriteSupport = { canWrite: true } | { canWrite: false; reason: CannotWriteReason }

export async function audioFormatSupport(
  format: AudioFileFormat | string,
  codecs: AudioCodecs | null = browserAudioCodecs(),
): Promise<WriteSupport> {
  const f = resolveAudioFormat(format)
  if (f.container === "wav") return { canWrite: true }
  if (f.container === "mp3") return mp3WriteSupport()
  return m4aWriteSupport(f, codecs)
}

export interface DescribedAudioFormat extends AudioFormatInfo {
  /** Whether this browser can write the format. */
  canWrite: boolean
  /** When it cannot: why, as a code for the Export window to word. */
  cannotWriteReason?: CannotWriteReason
}

/** Every format, with whether this browser can write it. For the Export
 *  window's list: show them all, and grey out or explain the ones it cannot.
 *  WAV and MP3 can be written everywhere; M4A only where the browser has an
 *  AAC encoder. */
export async function describeAudioFormats(
  codecs: AudioCodecs | null = browserAudioCodecs(),
): Promise<DescribedAudioFormat[]> {
  return Promise.all(
    AUDIO_FORMATS.map(async (info) => {
      const support = await audioFormatSupport(info.format, codecs)
      return support.canWrite ? { ...info, canWrite: true } : { ...info, canWrite: false, cannotWriteReason: support.reason }
    }),
  )
}
