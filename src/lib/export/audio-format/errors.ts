// AQU-2489 (Sam, Nov 9): the ways writing an audio file can be refused.
//
// A caller shows these to a person, so each one carries a code to word through
// i18n. The English `message` is for logs and for a fallback, not for screen.

export type AudioFormatErrorCode =
  /** This browser has no encoder for the format (M4A in Firefox, on desktop
   *  Linux or ChromeOS, on a Windows "N" edition, or in Safari before 26;
   *  MP3 only where WebAssembly is switched off, or a security policy forbids
   *  compiling it). The message is the plain sentence `cannotWriteMessage`
   *  gives for the reason. Nothing was written. */
  | "cannot-write"
  /** The file would pass the format's size limit (4 GB for all three).
   *  AQU-2489 (review, Nov 9): the file cannot be finished after this and is
   *  to be discarded; `maxAudioSeconds` is the check to make before starting. */
  | "too-large"
  /** The encoder failed part-way: the browser's AAC encoder, or LAME for an
   *  MP3. AQU-2489 (Sam, Nov 9): also, for MP3, when the app's encoder could
   *  not be loaded at all: the app is offline and has not fetched it before
   *  (trying again online works), or a new release has replaced it since
   *  the page was opened (a reload fixes it). Nothing was written then. The
   *  load error is the `cause`. */
  | "encode-failed"
  /** The caller broke the contract: wrong channel count, write after close. */
  | "bad-input"
  /** AQU-2489 (review, Nov 9): the file itself could not be written: the disk
   *  or the browser's storage is full, the drive went away, the stream was
   *  closed. The sink's own error (a `QuotaExceededError`, say) is kept as
   *  `cause`, so a caller can word "out of space" apart from the rest. The
   *  bytes already on the sink are an unfinished file to throw away. */
  | "write-failed"
  /** AQU-2489 (review, Nov 9): the caller cancelled with abort(). The one
   *  outcome of a cancel: the write or close that was going when abort() was
   *  called rejects with this, and so does every call after it. Not a fault to
   *  show a person; the bytes on the sink are an unfinished file to throw
   *  away. */
  | "aborted"

export class AudioFormatError extends Error {
  readonly code: AudioFormatErrorCode

  constructor(code: AudioFormatErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "AudioFormatError"
    this.code = code
  }
}
