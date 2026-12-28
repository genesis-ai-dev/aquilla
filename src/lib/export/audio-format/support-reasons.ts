// AQU-2489 (Sam, Nov 9): why a format cannot be written here, as a code for
// the Export window to word (`CANNOT_WRITE_KEYS`), and in plain English for logs
// and thrown errors. Kept apart from support.ts so the
// writers can use it without importing each other.

import type { MessageKey } from "@/lib/i18n/messages/en"

export type CannotWriteReason =
  /** M4A: the browser has no audio encoder at all (Safari before 26, Firefox
   *  for Android). */
  | "no-audio-encoder"
  /** M4A: it has one, but not for AAC (Firefox; any browser on desktop Linux
   *  or ChromeOS; Chrome and Edge on a Windows "N" edition). */
  | "no-aac-encoder"
  /** MP3: the browser has no WebAssembly, which the app's MP3 encoder is. Only
   *  where it has been switched off (Apple's Lockdown Mode, some locked-down
   *  company setups). */
  | "no-webassembly"
  /** MP3: WebAssembly is there, but a security policy forbids compiling it:
   *  the page's or the app's own, not something the person switched off.
   *  AQU-2489 (review finding 1, Nov 9): the desktop app's own policy did
   *  this until 'wasm-unsafe-eval' was added; a desktop app older than that
   *  fix still says this. */
  | "webassembly-blocked"
  /** MP3: the encoder is the app's own file and could not be loaded: the app
   *  is offline and has not loaded it before in this page, or a new release
   *  replaced it since the page was opened. Not about the browser; asking
   *  again (prepareAudioFormat) really tries again. AQU-2489 (review finding
   *  4, Nov 9). */
  | "encoder-unavailable"

export type WriteSupport = { canWrite: true } | { canWrite: false; reason: CannotWriteReason }

const MESSAGES: Record<CannotWriteReason, string> = {
  "no-audio-encoder": "This browser can't encode audio itself, so it can't make M4A files. Choose MP3 or WAV.",
  "no-aac-encoder": "This browser has no AAC encoder, so it can't make M4A files. Choose MP3 or WAV.",
  "no-webassembly": "This browser has WebAssembly switched off (Lockdown Mode does this), so it can't make MP3 files. Choose WAV.",
  "webassembly-blocked": "This copy of the app doesn't let the MP3 encoder run, so MP3 can't be made here. Choose WAV, or update the app.",
  "encoder-unavailable": "MP3 needs a file this app couldn't load. Check your connection and try again.",
}

/** The same sentences as catalog messages, for a window to show. */
export const CANNOT_WRITE_KEYS: Record<CannotWriteReason, MessageKey> = {
  "no-audio-encoder": "importExport.status.audioNoEncoder",
  "no-aac-encoder": "importExport.status.audioNoAacEncoder",
  "no-webassembly": "importExport.status.audioNoWebAssembly",
  "webassembly-blocked": "importExport.status.audioWebAssemblyBlocked",
  "encoder-unavailable": "importExport.status.audioEncoderUnavailable",
}

/** The reason, in one plain English sentence, for logs and thrown errors. */
export function cannotWriteMessage(reason: CannotWriteReason): string {
  return MESSAGES[reason]
}
