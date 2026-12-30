// AQU-2489 (Sam, Nov 9): audio file formats for exports. The whole interface:
//
//   describeAudioFormats()                 the list for the Export window, with
//                                          whether this browser can write each
//   prepareAudioFormat(format)             "can it be written RIGHT NOW?": ask
//                                          before reading any recording (for
//                                          MP3 it loads the encoder)
//   openAudioEncoder(format, sink, opts?)  → { write(channels), close(), abort() }
//   createBlobSink() / fileStreamSink(s)   where the bytes go
//   maxAudioSeconds(format)                the longest file a format can hold:
//                                          ask BEFORE starting, a file that
//                                          hits the limit cannot be finished
//   AudioFormatError                       every refusal, with a code
//
// Which browsers can write what:
//   WAV  everywhere.
//   MP3  everywhere. The encoder (LAME) ships with the app and is loaded the
//        first time someone exports an MP3; the only browsers that cannot
//        are ones with WebAssembly switched off.
//   M4A  only where the browser has an AAC encoder of its own: Chrome and
//        Edge on Windows, macOS and Android, and Safari 26 and later. Not in
//        Firefox, not on Linux or ChromeOS, not in older Safari.
//
// Everything else in this folder is how those are made. THIRD-PARTY-NOTICES
// says what ships with the MP3 encoder and under what licence.

export {
  AUDIO_FORMATS,
  DEFAULT_AUDIO_FORMAT_ID,
  MP3_LEVEL_NOTE,
  MP3_SYNC_NOTE,
  audioFileType,
  audioFormatById,
  audioFormatName,
  type AudioChannelCount,
  type AudioFileFormat,
  type AudioFileType,
  type AudioFormatInfo,
  type AudioSampleRate,
  type M4aFileFormat,
  type Mp3FileFormat,
  type WavFileFormat,
} from "./formats"
export {
  audioFormatSupport,
  cannotWriteMessage,
  describeAudioFormats,
  prepareAudioFormat,
  type CannotWriteReason,
  type DescribedAudioFormat,
  type WriteSupport,
} from "./support"
export {
  maxAudioSeconds,
  openAudioEncoder,
  type AudioEncoderOptions,
  type AudioFileEncoder,
  type AudioFileResult,
  type BroadcastStamp,
} from "./encoder"
export { createBlobSink, fileStreamSink, type BlobSink, type ByteSink, type PositionedWriter, type SinkBytes } from "./sink"
export { AudioFormatError, type AudioFormatErrorCode } from "./errors"
export { MP3_ENCODER_NOTICE } from "./mp3-lame"
export type { WavDither } from "./wav-writer"
