/** How a take is stored: AAC in ADTS frames, an .aac (small, the default; whole up to the last frame if the app is killed) or 16-bit 48 kHz mono WAV (full quality). */
export enum RecordFormat {
  Compressed = 0,
  Wav = 1,
}

/** Whether the app may use the microphone. Blocked = the person said no and the phone won't ask again. */
export enum MicAccess {
  Granted = 0,
  NotAsked = 1,
  Denied = 2,
  Blocked = 3,
  /** The phone has no microphone. */
  Unavailable = 4,
}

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

/**
 * What the server answered to an upload. Status 0 = no answer (no connection, or it dropped); -1 = refused on the phone
 * (the file is missing); `body` then says why.
 */
export interface UploadResult {
  status: number
  body: string
}

/** An audio file the person picked, copied into the recordings folder; `name` is its name as they saw it. */
export interface PickedAudio {
  name: string
  path: string
}
