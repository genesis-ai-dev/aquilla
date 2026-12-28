import { Android, iOS, type HybridObject } from 'nitro-core'
import type { MicAccess, PlaybackState, RecordFormat, RecordingResult, UploadResult, PickedAudio } from './AudioTypes'

export * from '#nitro/AudioNative'

/**
 * The phone's audio: the microphone, one player, and waveform peaks. Built for weak phones: recording streams to a
 * file as it goes (nothing held in memory), playback streams from the file or URL, and peaks are read in small
 * decoded chunks, so a long recording is never decoded whole into memory (q236).
 */
@iOS({ language: 'swift', implementation: { className: 'HybridAudioNative' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridAudioNative' } })
export declare class AudioNative extends HybridObject {
  public constructor()

  // ---- Microphone
  /** Cheap check, no prompt. */
  micAccess(): MicAccess
  /** Asks the person (the system dialog) when the phone still may; resolves with the answer. */
  requestMicAccess(): Promise<MicAccess>

  // ---- Recording (one at a time)
  /** Starts recording into `path` (created, or replaced). Rejects when the microphone can't start. */
  startRecording(path: string, format: RecordFormat): Promise<void>
  /** The loudest level since the last call, 0–1. Cheap; call it a few times a second for the live waveform. */
  recordingLevel(): number
  /**
   * Every level measured since the last call, 0–1, LEVELS_PER_SEC of them a second of recording (the loudest of each
   * 20 ms): the live waveform's shape. Drains what it returns; call it a few times a second.
   */
  recordingLevels(): number[]
  /** Seconds recorded so far (0 when not recording). */
  recordingElapsed(): number
  /** Stops and finishes the file. */
  stopRecording(): Promise<RecordingResult>
  /** Stops and deletes the file. */
  cancelRecording(): void
  /**
   * A recording that was still going when the app was killed (or the phone died), as JSON
   * `{"path":string,"format":"wav"|"compressed","startedAt":number(ms since 1970),"sizeBytes":number}`, or '' when there is
   * none. Its file holds everything up to about a second before the end (a WAV's header is repaired on this call).
   * Never reports the recording running now.
   */
  orphanRecording(): string
  /** Forgets the orphan (the file stays; delete it with deleteFile when it isn't kept). */
  clearOrphanRecording(): void

  // ---- Playback (one player; a new play replaces the last)
  /**
   * Plays a file path or an http(s) URL (streamed, never downloaded whole) from `fromSec` to `toSec` (0 = the end),
   * at `rate` (pitch kept). Rejects when the source can't be opened.
   */
  play(source: string, fromSec: number, toSec: number, rate: number): Promise<void>
  pause(): void
  resume(): void
  seek(positionSec: number): void
  setRate(rate: number): void
  /**
   * The Station's edits, applied while the current play runs (set after play): a part to jump over (`skipToSec`
   * 0 = none), a volume change in dB (above 0 boosts), and fades at the start and end of the played range.
   */
  setEdits(skipFromSec: number, skipToSec: number, gainDb: number, fadeInSec: number, fadeOutSec: number): void
  stop(): void
  playbackState(): PlaybackState
  /** Called when playback reaches `toSec` or the end, or fails. Replaces the previous callback. */
  setOnPlaybackEnded(callback: ((failed: boolean) => void) | undefined): void

  // ---- Files
  /** The app's private folder for takes (made if missing). */
  recordingsDir(): string
  /** `count` peak levels (0–1) across a file, decoded in small chunks on a background thread. */
  peaks(path: string, count: number): Promise<number[]>
  /** Length in seconds, read from the file's header (no decoding). */
  duration(path: string): Promise<number>
  fileSize(path: string): number
  deleteFile(path: string): boolean
  /** Free bytes where takes are kept. */
  freeSpace(): number
  /** Lets the person choose an audio file; it's copied into the recordings folder. Resolves '' when cancelled. */
  pickAudioFile(): Promise<string>
  /** Lets the person choose several audio files; each is copied into the recordings folder. [] when cancelled. */
  pickAudioFiles(): Promise<PickedAudio[]>

  // ---- Sending
  /**
   * Sends a file as the body of one request (PUT), streamed from disk so a long take is never held in memory.
   * `authorization` is the whole header value ("Bearer …"). Resolves with the answer; status 0 when there was none, -1 when the file is missing on the phone.
   */
  uploadFile(url: string, path: string, contentType: string, authorization: string): Promise<UploadResult>
  /**
   * Sends bytes [offset, offset + length) of a file as the body of one request (`method`, e.g. PUT for one part of a
   * multipart upload), streamed from disk. `headersJson` is extra headers as a JSON object ('{}' for none).
   * Status -1 = the file is missing or too short; 0 = no answer.
   */
  uploadFilePart(url: string, method: string, path: string, offset: number, length: number, contentType: string, authorization: string, headersJson: string): Promise<UploadResult>
}
