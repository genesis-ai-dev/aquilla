// The audio module's types, the same as the NitroUI app's Modules/AudioNative/src/AudioTypes.ts, with its enums as
// their names.

/** How a take is stored: AAC in ADTS frames, an .aac (small, the default; whole up to the last frame if the app is
 *  killed) or 16-bit 48 kHz mono WAV (full quality). */
export type RecordFormat = 'compressed' | 'wav'

/** Whether the app may use the microphone. 'blocked' = the person said no and the phone won't ask again;
 *  'unavailable' = the phone has no microphone (or no audio module). On iOS a refusal is always 'blocked': iOS
 *  never shows its dialog a second time. */
export type MicAccess = 'granted' | 'notAsked' | 'denied' | 'blocked' | 'unavailable'

/** A finished recording, already on disk in the app's own folder. */
export interface RecordingResult {
  path: string
  durationSec: number
  sizeBytes: number
}

/** Where the player is. */
export interface PlaybackState {
  positionSec: number
  durationSec: number
  isPlaying: boolean
  /** True while a remote file is still filling the buffer. */
  isBuffering: boolean
}

/** What the server answered to an upload. Status 0 = no answer (no connection, or it dropped); -1 = refused on the
 *  phone (the file is missing); `body` then says why. */
export interface UploadResult {
  status: number
  body: string
}

/** An audio file the person picked, copied into the recordings folder; `name` is its name as they saw it. */
export interface PickedAudio {
  name: string
  path: string
}

/** The app's one clock, which the timeline and the film follow. */
export type Clock = { position: number; playing: boolean; rate: number }
