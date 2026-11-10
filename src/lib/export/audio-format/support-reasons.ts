// AQU-2489 (Sam, Nov 9): why a format cannot be written here, as a code for
// the Export window to word, and in plain English for logs and for a window
// that has no wording of its own yet. Kept apart from support.ts so the
// writers can use it without importing each other.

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

export type WriteSupport = { canWrite: true } | { canWrite: false; reason: CannotWriteReason }

const MESSAGES: Record<CannotWriteReason, string> = {
  "no-audio-encoder": "This browser can't encode audio itself, so it can't make M4A files. Choose MP3 or WAV.",
  "no-aac-encoder": "This browser has no AAC encoder, so it can't make M4A files. Choose MP3 or WAV.",
  "no-webassembly": "This browser has WebAssembly switched off (Lockdown Mode does this), so it can't make MP3 files. Choose WAV.",
  "webassembly-blocked": "This copy of the app doesn't let the MP3 encoder run, so MP3 can't be made here. Choose WAV, or update the app.",
}

/** The reason, in one plain sentence a person can act on. */
export function cannotWriteMessage(reason: CannotWriteReason): string {
  return MESSAGES[reason]
}
