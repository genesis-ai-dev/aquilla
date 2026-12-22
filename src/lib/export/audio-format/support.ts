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
import { mp3WriteSupport, prepareMp3 } from "./mp3-writer"
import type { CannotWriteReason, WriteSupport } from "./support-reasons"

export { cannotWriteMessage, type CannotWriteReason, type WriteSupport } from "./support-reasons"

export async function audioFormatSupport(
  format: AudioFileFormat | string,
  codecs: AudioCodecs | null = browserAudioCodecs(),
): Promise<WriteSupport> {
  const f = resolveAudioFormat(format)
  if (f.container === "wav") return { canWrite: true }
  if (f.container === "mp3") return mp3WriteSupport()
  return m4aWriteSupport(f, codecs)
}

/**
 * AQU-2489 (review finding 4, Nov 9): can this format be written RIGHT NOW?
 * For exporters to await BEFORE they read any recording. WAV answers at once,
 * M4A asks the browser (as audioFormatSupport does), and MP3 also loads the
 * encoder, so a connection that has dropped since the page opened is found
 * here, with the reason "encoder-unavailable", not at the first file. Once
 * this has said yes for MP3, the encoder is in hand for the rest of the page,
 * offline too. Cheap to call again; a failed load is tried again.
 */
export async function prepareAudioFormat(
  format: AudioFileFormat | string,
  codecs: AudioCodecs | null = browserAudioCodecs(),
): Promise<WriteSupport> {
  const f = resolveAudioFormat(format)
  return f.container === "mp3" ? prepareMp3() : audioFormatSupport(f, codecs)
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
