// AQU-2489 (Sam, Nov 9): the ways writing an audio file can be refused.
//
// A caller shows these to a person, so each one carries a code to word through
// i18n. The English `message` is for logs and for a fallback, not for screen.

export type AudioFormatErrorCode =
  /** This browser has no encoder for the format (M4A in Firefox, on Linux, or
   *  in Safari before 26). Nothing was written. */
  | "cannot-write"
  /** The file would pass the format's size limit (4 GB for both containers). */
  | "too-large"
  /** The browser's encoder failed part-way. */
  | "encode-failed"
  /** The caller broke the contract: wrong channel count, write after close. */
  | "bad-input"

export class AudioFormatError extends Error {
  readonly code: AudioFormatErrorCode

  constructor(code: AudioFormatErrorCode, message: string) {
    super(message)
    this.name = "AudioFormatError"
    this.code = code
  }
}
