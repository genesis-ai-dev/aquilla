// AQU-2489 (Sam, Nov 9): the audio file formats an export can be written in.
//
// Until now every joined export was one thing: WAV, 16-bit, 48 kHz, mono. This
// is the list of what it can be instead, as plain data, so the Export window
// can offer a choice without knowing how any of it is written.

/** The app decodes everything at 48 kHz (`TARGET_RATE` in decode-mono.ts);
 *  44.1 kHz is made from it by the resampler. */
export type AudioSampleRate = 44100 | 48000
export type AudioChannelCount = 1 | 2

export interface WavFileFormat {
  container: "wav"
  bitDepth: 16 | 24
  sampleRate: AudioSampleRate
  channels: AudioChannelCount
}

/** AAC in an MP4 audio file: the small format for sending a mix to a phone. */
export interface M4aFileFormat {
  container: "m4a"
  sampleRate: AudioSampleRate
  channels: AudioChannelCount
  /** Bits a second, for the whole file (not per channel). */
  bitrate: number
}

export type AudioFileFormat = WavFileFormat | M4aFileFormat

export interface AudioFormatInfo {
  /** Stable, safe to store in a person's export preferences. */
  id: string
  format: AudioFileFormat
  /** Plain English, e.g. "WAV, 24-bit, 48 kHz, stereo". The fields in `format`
   *  carry the same facts for a caller that words it through i18n instead. */
  name: string
  /** Without the dot. */
  extension: "wav" | "m4a"
  mimeType: "audio/wav" | "audio/mp4"
}

// AQU-2489 (Sam, Nov 9): one small format, sized for speech. 96 kbit/s mono is
// about 0.7 MB a minute (a 30-minute mix is ~22 MB, against ~173 MB as today's
// WAV). Stereo gets 128: both channels carry the same signal unless a caller
// supplies two, and AAC spends almost nothing on the copy.
// AQU-2489 (review, Nov 9): keep both to 96, 128, 160 or 192 kbit/s. Those
// are the only rates the Windows encoder behind Chrome and Edge accepts; any
// other makes M4A read as "cannot write" on Windows.
const M4A_MONO_BITRATE = 96_000
const M4A_STEREO_BITRATE = 128_000

function rateLabel(sampleRate: AudioSampleRate): string {
  return sampleRate === 44100 ? "44.1 kHz" : "48 kHz"
}

function rateId(sampleRate: AudioSampleRate): string {
  return sampleRate === 44100 ? "44k" : "48k"
}

function channelLabel(channels: AudioChannelCount): string {
  return channels === 1 ? "mono" : "stereo"
}

/** The plain name of a format, in the order a person reads a spec sheet. */
export function audioFormatName(format: AudioFileFormat): string {
  if (format.container === "wav") {
    return `WAV, ${format.bitDepth}-bit, ${rateLabel(format.sampleRate)}, ${channelLabel(format.channels)}`
  }
  return `M4A (AAC), ${rateLabel(format.sampleRate)}, ${channelLabel(format.channels)}`
}

function wavInfo(bitDepth: 16 | 24, sampleRate: AudioSampleRate, channels: AudioChannelCount): AudioFormatInfo {
  const format: WavFileFormat = { container: "wav", bitDepth, sampleRate, channels }
  return {
    id: `wav-${bitDepth}-${rateId(sampleRate)}-${channelLabel(channels)}`,
    format,
    name: audioFormatName(format),
    extension: "wav",
    mimeType: "audio/wav",
  }
}

function m4aInfo(channels: AudioChannelCount): AudioFormatInfo {
  const format: M4aFileFormat = {
    container: "m4a",
    // 48 kHz only: it is the rate the app already has, so the small format
    // never pays for a resample, and every phone plays it.
    sampleRate: 48000,
    channels,
    bitrate: channels === 1 ? M4A_MONO_BITRATE : M4A_STEREO_BITRATE,
  }
  return {
    id: `m4a-${rateId(format.sampleRate)}-${channelLabel(channels)}`,
    format,
    name: audioFormatName(format),
    extension: "m4a",
    mimeType: "audio/mp4",
  }
}

/** What every joined export has been until now. First in the list. */
export const DEFAULT_AUDIO_FORMAT_ID = "wav-16-48k-mono"

/** Every format on offer, today's first, then the rest of the WAVs, then the
 *  small one. */
export const AUDIO_FORMATS: readonly AudioFormatInfo[] = [
  wavInfo(16, 48000, 1),
  wavInfo(16, 48000, 2),
  wavInfo(24, 48000, 1),
  wavInfo(24, 48000, 2),
  wavInfo(16, 44100, 1),
  wavInfo(16, 44100, 2),
  wavInfo(24, 44100, 1),
  wavInfo(24, 44100, 2),
  m4aInfo(1),
  m4aInfo(2),
]

export function audioFormatById(id: string): AudioFormatInfo | undefined {
  return AUDIO_FORMATS.find((f) => f.id === id)
}

/** A format given either way round: by its id, or as the format itself. */
export function resolveAudioFormat(format: AudioFileFormat | string): AudioFileFormat {
  if (typeof format !== "string") return format
  const info = audioFormatById(format)
  if (!info) throw new Error(`audio-format: no format with the id "${format}"`)
  return info.format
}
