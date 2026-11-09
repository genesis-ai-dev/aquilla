// AQU-2489 (Sam, Nov 9): can THIS browser write a given format?
//
// WAV is plain arithmetic and always can. M4A depends on the browser having an
// AAC encoder, which is asked, not guessed from the browser's name: the answer
// differs by browser, by version and by operating system, and it changes as
// browsers ship.

import { AUDIO_FORMATS, resolveAudioFormat, type AudioFileFormat, type AudioFormatInfo } from "./formats"
import { browserAudioCodecs, m4aWriteSupport, type AudioCodecs, type CannotWriteReason, type WriteSupport } from "./m4a-writer"

export async function audioFormatSupport(
  format: AudioFileFormat | string,
  codecs: AudioCodecs | null = browserAudioCodecs(),
): Promise<WriteSupport> {
  const f = resolveAudioFormat(format)
  return f.container === "wav" ? { canWrite: true } : m4aWriteSupport(f, codecs)
}

export interface DescribedAudioFormat extends AudioFormatInfo {
  /** Whether this browser can write the format. */
  canWrite: boolean
  /** When it cannot: why, as a code for the Export window to word. */
  cannotWriteReason?: CannotWriteReason
}

/** Every format, with whether this browser can write it. For the Export
 *  window's list: show them all, and grey out or explain the ones it cannot. */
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
