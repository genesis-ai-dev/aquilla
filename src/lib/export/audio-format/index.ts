// AQU-2489 (Sam, Nov 9): audio file formats for exports. The whole interface:
//
//   describeAudioFormats()                 the list for the Export window, with
//                                          whether this browser can write each
//   openAudioEncoder(format, sink, opts?)  → { write(channels), close(), abort() }
//   createBlobSink() / fileStreamSink(s)   where the bytes go
//   maxAudioSeconds(format)                the longest file a format can hold:
//                                          ask BEFORE starting, a file that
//                                          hits the limit cannot be finished
//   AudioFormatError                       every refusal, with a code
//
// Everything else in this folder is how those are made.

export {
  AUDIO_FORMATS,
  DEFAULT_AUDIO_FORMAT_ID,
  audioFormatById,
  audioFormatName,
  type AudioChannelCount,
  type AudioFileFormat,
  type AudioFormatInfo,
  type AudioSampleRate,
  type M4aFileFormat,
  type WavFileFormat,
} from "./formats"
export { audioFormatSupport, describeAudioFormats, type DescribedAudioFormat } from "./support"
export type { CannotWriteReason, WriteSupport } from "./m4a-writer"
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
export type { WavDither } from "./wav-writer"
