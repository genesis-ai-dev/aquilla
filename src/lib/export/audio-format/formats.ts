// AQU-2489 (Sam, Nov 9): the audio file formats an export can be written in.
//
// Until now every joined export was one thing: WAV, 16-bit, 48 kHz, mono. This
// is the list of what it can be instead, as plain data, so the Export window
// can offer a choice without knowing how any of it is written.

import { lameLevelScale } from "./mp3-lame"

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

/**
 * MPEG-1 Layer III at a constant bit rate: the format every player, phone,
 * car stereo and editing program opens. AQU-2489 (Sam, Nov 9): written by
 * LAME, which ships with the app, so every browser can write it.
 *
 * AQU-2489 (review finding 2, Nov 9): one quirk, on Apple's players only
 * (iPhone, iPad, Mac: Music, QuickTime, Safari). They work an MP3's length
 * out from its bytes, and at 44.1 kHz, where frames differ by a byte, that
 * can come out one frame long. Then the file shows 26 ms (1,152 samples)
 * longer than the mix, and at the end it plays the encoder's padding instead
 * of dropping it: 13 to 39 ms of silence (576 to 1,727 samples). The start
 * is exact, and nothing of the mix is cut. Which files, worked out for every length up to
 * ten minutes by the rule Apple's reader follows (audio bytes divided by
 * the average frame, rounded up; mp3-writer.test.ts checks the rule against
 * Apple's reader):
 *   - 96 kbit/s, 44.1 kHz, mono: about half of all lengths;
 *   - 192 kbit/s, 44.1 kHz, stereo: about 1 length in 25;
 *   - 128 kbit/s, 44.1 kHz, stereo: about 1 length in 50;
 *   - 64 kbit/s, 44.1 kHz, mono, and every 48 kHz MP3: never.
 * Other players (ffmpeg's, so Chrome, VLC and most Android players) read
 * the exact length from the file.
 */
export interface Mp3FileFormat {
  container: "mp3"
  sampleRate: AudioSampleRate
  channels: AudioChannelCount
  /** Bits a second, for the whole file (not per channel). Constant. */
  bitrate: number
}

export type AudioFileFormat = WavFileFormat | M4aFileFormat | Mp3FileFormat

/**
 * AQU-2489 (review finding 3, Nov 9): what a format's file is called and
 * typed, in one place. The exporters name, type and title files from this
 * (for an MP3 they had used M4A's, because they took "not WAV" to mean M4A).
 */
export interface AudioFileType {
  /** Without the dot. */
  extension: "wav" | "m4a" | "mp3"
  mimeType: "audio/wav" | "audio/mp4" | "audio/mpeg"
  /** The format's short name for messages: "WAV", "M4A", "MP3". */
  shortName: "WAV" | "M4A" | "MP3"
  /** Whether the file can carry a title (the `title` option of
   *  openAudioEncoder): an MP3's ID3 tag. */
  canWriteTitle: boolean
}

const FILE_TYPES: Record<AudioFileFormat["container"], AudioFileType> = {
  wav: { extension: "wav", mimeType: "audio/wav", shortName: "WAV", canWriteTitle: false },
  m4a: { extension: "m4a", mimeType: "audio/mp4", shortName: "M4A", canWriteTitle: false },
  mp3: { extension: "mp3", mimeType: "audio/mpeg", shortName: "MP3", canWriteTitle: true },
}

/** What a format's file is called and typed: by id, or the format itself
 *  (one from the list or not). */
export function audioFileType(format: AudioFileFormat | string): AudioFileType {
  return FILE_TYPES[resolveAudioFormat(format).container]
}

export interface AudioFormatInfo extends AudioFileType {
  /** Stable, safe to store in a person's export preferences. */
  id: string
  format: AudioFileFormat
  /** Plain English, e.g. "WAV, 24-bit, 48 kHz, stereo". The fields in `format`
   *  carry the same facts for a caller that words it through i18n instead. */
  name: string
  /** Short plain sentences for the Export window's (i) on this row, to show
   *  as they are (or as English keys to word through i18n). Empty when there
   *  is nothing a person needs to know. */
  notes: readonly string[]
  /** MP3 only: how much quieter than the WAV of the same mix the file comes
   *  out, in dB (negative). LAME's own headroom; see MP3_LEVEL_NOTE. */
  levelDb?: number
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

// AQU-2489 (Sam, Nov 9): the MP3 bit rates on offer, two for each channel
// count, the first of each pair the one to suggest:
//   64 kbit/s mono    a voice: the usual podcast rate for speech, about
//                     0.5 MB a minute (a 30-minute mix is ~14 MB).
//   96 kbit/s mono    speech with music under it, kept mono (~0.7 MB a minute).
//   128 kbit/s stereo speech with music in stereo: the usual podcast rate for
//                     a mix, and what LAME needs to keep music clean in
//                     joint stereo (~1 MB a minute).
//   192 kbit/s stereo a music-led mix, for listening (~1.4 MB a minute).
// Constant, not variable: every player counts a constant-rate MP3's length
// and seeks in it exactly, and its size is known before it is written, so
// maxAudioSeconds is exact. More rates than these can be written (any of 64
// to 320 kbit/s, handed over as a format), they are just not listed.
const MP3_BITRATES: Record<AudioChannelCount, readonly number[]> = {
  1: [64_000, 96_000],
  2: [128_000, 192_000],
}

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
  if (format.container === "mp3") {
    return `MP3, ${format.bitrate / 1000} kbit/s, ${rateLabel(format.sampleRate)}, ${channelLabel(format.channels)}`
  }
  return `M4A (AAC), ${rateLabel(format.sampleRate)}, ${channelLabel(format.channels)}`
}

/**
 * AQU-2489 (review finding 6, Nov 9; kept as LAME makes it, the
 * coordinator's call): an MP3 comes out a little quieter than the WAV of the
 * same mix, 0.45 dB up to 160 kbit/s (so at 64, 96 and 128) and 0.26 dB at
 * 192. LAME scales a constant-bit-rate file down by that much so that
 * decoding cannot overshoot into clipping (lameLevelScale in mp3-lame.ts;
 * every program that uses LAME does the same). Taking it away would make a
 * mix that peaks near full scale clip in players. Anyone checking loudness
 * should know: a mix that measures -16 LUFS as WAV measures about -16.45 as
 * a 128 kbit/s MP3. The sentence for the MP3 rows' (i):
 */
export const MP3_LEVEL_NOTE = "An MP3 comes out very slightly quieter than the WAV, so it can't clip in a player."

/**
 * AQU-2489 (review finding 7, Nov 9): an MP3 against picture. Every MP3
 * starts with LAME's lead-in of 576 samples, and says so in its LAME tag.
 * Players that read the tag take it off and start on the mix's first sample:
 * ffmpeg's (so Chrome, Edge, VLC, Audacity and most Android apps; read from
 * its source) and Apple's (Safari, iPhone, iPad, Mac; measured, exact to the
 * sample). Firefox's own MP3 reader also reads it (read from its source, not
 * run). A player that ignores the tag starts late:
 *   - 576 samples (12 ms at 48 kHz, 13 ms at 44.1) if its decoder takes off
 *     its own delay;
 *   - 1,105 samples (23 ms at 48 kHz, 25 ms at 44.1) if it does not;
 *   - 2,257 samples (47 ms at 48 kHz, 51 ms at 44.1, a little more than a
 *     frame of film at 24 fps) if it also plays the Info frame as a frame
 *     of silence.
 * Which players those are is not known from here: not confirmed either way
 * are Android's MediaExtractor and ExoPlayer, Windows Media Foundation,
 * editors' own MP3 importers and hardware players. A Mix and its Stems all
 * carry the same lead-in, so they stay aligned with each other in any one
 * player. Nothing in the file can fix a player that ignores the tag, so a
 * Mix meant to sit under a picture is exported as WAV. The sentence for the
 * MP3 rows' (i):
 */
export const MP3_SYNC_NOTE =
  "In some players an MP3 starts a few hundredths of a second late, so export a mix that has to line up with picture as WAV."

/** `levelDb` for an MP3 at this bit rate: LAME's scale, in dB to 0.01. */
function mp3LevelDb(bitrate: number): number {
  return Math.round(20 * Math.log10(lameLevelScale(bitrate / 1000)) * 100) / 100
}

function wavInfo(bitDepth: 16 | 24, sampleRate: AudioSampleRate, channels: AudioChannelCount): AudioFormatInfo {
  const format: WavFileFormat = { container: "wav", bitDepth, sampleRate, channels }
  return {
    id: `wav-${bitDepth}-${rateId(sampleRate)}-${channelLabel(channels)}`,
    format,
    name: audioFormatName(format),
    ...FILE_TYPES.wav,
    notes: [],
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
    ...FILE_TYPES.m4a,
    notes: [],
  }
}

function mp3Info(bitrate: number, sampleRate: AudioSampleRate, channels: AudioChannelCount): AudioFormatInfo {
  const format: Mp3FileFormat = { container: "mp3", sampleRate, channels, bitrate }
  return {
    id: `mp3-${bitrate / 1000}-${rateId(sampleRate)}-${channelLabel(channels)}`,
    format,
    name: audioFormatName(format),
    ...FILE_TYPES.mp3,
    notes: [MP3_LEVEL_NOTE, MP3_SYNC_NOTE],
    levelDb: mp3LevelDb(bitrate),
  }
}

/** The MP3s, 48 kHz first like the WAVs: mono, then stereo, each with its
 *  suggested rate first. */
function mp3Infos(): AudioFormatInfo[] {
  const rates: AudioSampleRate[] = [48000, 44100]
  const channelCounts: AudioChannelCount[] = [1, 2]
  return rates.flatMap((rate) =>
    channelCounts.flatMap((channels) => MP3_BITRATES[channels].map((bitrate) => mp3Info(bitrate, rate, channels))),
  )
}

/** What every joined export has been until now. First in the list. */
export const DEFAULT_AUDIO_FORMAT_ID = "wav-16-48k-mono"

/** Every format on offer, today's first, then the rest of the WAVs, then the
 *  small ones: M4A, then MP3. */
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
  ...mp3Infos(),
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
