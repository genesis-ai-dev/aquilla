// The phone's audio, as a local Expo module (modules/aquilla-audio: android/ in Kotlin, ios/ in Swift): the NitroUI
// app's Modules/AudioNative and Modules/MediaNative ported. `AquillaAudio` is null where the module isn't built in
// (web), and a view that isn't built draws an empty box, so screens never crash on a phone without it.
//
// The timeline and the film follow `clock`: pass a new object only when the clock changes (keep it in state or a
// memo), since every new object is sent across and re-syncs the view.

import { NativeModule, requireNativeView, requireOptionalNativeModule } from 'expo'
import { createElement, type ComponentType } from 'react'
import { Platform, View, type NativeSyntheticEvent, type ViewProps } from 'react-native'
import type { Clock, MicAccess, PickedAudio, PlaybackState, RecordFormat, RecordingResult, UploadResult } from './src/types'

export type { Clock, MicAccess, PickedAudio, PlaybackState, RecordFormat, RecordingResult, UploadResult } from './src/types'

type Events = { onPlaybackEnded: (e: { failed: boolean }) => void }

/** The module's calls; the same names and meanings as Modules/AudioNative/src/AudioNative.nitro.ts. */
export declare class AquillaAudioModule extends NativeModule<Events> {
  // ---- Microphone
  /** Cheap check, no prompt. */
  micAccess(): MicAccess
  /** Asks the person (the system dialog) when the phone still may; resolves with the answer. */
  requestMicAccess(): Promise<MicAccess>

  // ---- Recording (one at a time)
  /** Starts recording into `path` (created, or replaced). Rejects when the microphone can't start. */
  startRecording(path: string, format: RecordFormat): Promise<void>
  /** The loudest level since the last call, 0–1. */
  recordingLevel(): number
  /** Every level measured since the last call, 0–1, 50 a second of recording (the loudest of each 20 ms). Drains. */
  recordingLevels(): number[]
  /** Seconds recorded so far (0 when not recording). */
  recordingElapsed(): number
  /** Stops and finishes the file. */
  stopRecording(): Promise<RecordingResult>
  /** Stops and deletes the file. */
  cancelRecording(): void
  /** A recording still going when the app was killed, as JSON {path, format, startedAt, sizeBytes}, or ''. */
  orphanRecording(): string
  /** Forgets the orphan (the file stays). */
  clearOrphanRecording(): void

  // ---- Playback (one player; a new play replaces the last)
  /** Plays a file path or an http(s) URL (streamed) from `fromSec` to `toSec` (0 = the end) at `rate` (pitch kept). */
  play(source: string, fromSec: number, toSec: number, rate: number): Promise<void>
  pause(): void
  resume(): void
  seek(positionSec: number): void
  setRate(rate: number): void
  /** The Station's edits for the current play: a part to jump over (skipTo 0 = none), dB, fades at both ends. */
  setEdits(skipFromSec: number, skipToSec: number, gainDb: number, fadeInSec: number, fadeOutSec: number): void
  stop(): void
  playbackState(): PlaybackState

  // ---- Files
  /** The app's private folder for takes (made if missing). */
  recordingsDir(): string
  /** `count` peak levels (0–1) across a file (or an http(s) URL), decoded in small chunks on a background thread. */
  peaks(path: string, count: number): Promise<number[]>
  /**
   * One mono 16-bit WAV at `rate` Hz made from parts of recordings played one after another (`partsJson`: JSON of
   * [{source, fromSec, toSec}], toSec 0 = the end; a source is a file path or an http(s) URL). Resolves with the
   * seconds written. Transcription windows and recording over the middle of a take use it.
   */
  renderWav(partsJson: string, rate: number, outPath: string): Promise<number>
  /** Length in seconds, read from the file's header. */
  duration(path: string): Promise<number>
  fileSize(path: string): number
  deleteFile(path: string): boolean
  /** The files (not folders) directly in `dir`, as full paths; [] when it doesn't exist. */
  listFiles(dir: string): string[]
  /** Free bytes where takes are kept. */
  freeSpace(): number
  /** Lets the person choose an audio file; copied into the recordings folder. '' when cancelled. */
  pickAudioFile(): Promise<string>
  /** Lets the person choose several audio files; each copied into the recordings folder. [] when cancelled. */
  pickAudioFiles(): Promise<PickedAudio[]>

  // ---- Sending
  /** PUTs a file as the body of one request, streamed from disk. `authorization` is the whole header value. */
  uploadFile(url: string, path: string, contentType: string, authorization: string): Promise<UploadResult>
  /** Sends bytes [offset, offset + length) of a file as one request's body; `headersJson` = extra headers ('{}'). */
  uploadFilePart(url: string, method: string, path: string, offset: number, length: number, contentType: string, authorization: string, headersJson: string): Promise<UploadResult>
}

export const AquillaAudio: AquillaAudioModule | null = Platform.OS === 'android' || Platform.OS === 'ios' ? requireOptionalNativeModule<AquillaAudioModule>('AquillaAudio') : null

/** Called when playback reaches its end or `toSec`, or fails. Returns the remover. */
export function onPlaybackEnded(cb: (failed: boolean) => void): () => void {
  if (!AquillaAudio) return () => {}
  const sub = AquillaAudio.addListener('onPlaybackEnded', (e) => cb(e.failed))
  return () => sub.remove()
}

// ---- Views

function nativeView<P>(name: string): ComponentType<P> | null {
  if (!AquillaAudio) return null
  try {
    return requireNativeView<P>('AquillaAudio', name)
  } catch {
    return null
  }
}

type Unwrapped<T> = (e: NativeSyntheticEvent<T>) => void

export type WaveformViewProps = ViewProps & {
  /** Levels 0–1, evenly across the part of the width given by `extent`. */
  peaks: number[]
  /** The shape's colour, '#RRGGBB' or '#AARRGGBB'. */
  color: string
  /** How much of the width the levels cover, 0–1 (a recording being made grows across its box); 1 normally. */
  extent?: number
  /** 0–1: the part after it is drawn faded (still to play); below 0 draws it all in full colour. */
  progress?: number
  /** 0–1: outside [dimFrom, dimTo] is faded (the parts a trim leaves out). */
  dimFrom?: number
  dimTo?: number
  /** 0–1: a line across the shape here (the live head, the playhead); below 0 for none. */
  head?: number
  headColor?: string
}

const NativeWaveform = nativeView<WaveformViewProps>('AquillaWaveformView')

/** A recording's full waveform: one filled shape mirrored about the middle, drawn natively. */
export function WaveformView(props: WaveformViewProps) {
  if (!NativeWaveform) return createElement(View, { style: props.style, testID: props.testID })
  return createElement(NativeWaveform, { extent: 1, progress: -1, dimFrom: 0, dimTo: 1, head: -1, headColor: '#E53935', ...props })
}

export type TimelineViewProps = ViewProps & {
  /** Everything drawn, as JSON (src/data/timeline.ts TimelineModel). */
  model: string
  /** Where the playhead is and whether it moves on by itself (the view animates between changes). */
  clock: Clock
  /** Points per second; the playhead stays where it is. */
  zoom?: number
  /** The picked clip's id; '' for none. */
  selectedId?: string
  /** A finger touched the tracks (the screen pauses). */
  onTouch?: () => void
  /** The tracks were moved by a finger or a flick; `done` once they rest. */
  onScrub?: (e: { position: number; done: boolean }) => void
  /** A tap: kind is 'clip', 'empty', 'line', 'name' or 'none'. */
  onTap?: (e: { kind: string; id: string }) => void
  /** A grip or a held clip moved: kind 'start' | 'end' (seconds into the file) or 'move' (the clip's new start). */
  onEdit?: (e: { id: string; kind: string; value: number; done: boolean }) => void
  /** A pinch changed the zoom. */
  onZoom?: (e: { pointsPerSecond: number }) => void
}

type NativeTimelineProps = Omit<TimelineViewProps, 'onTouch' | 'onScrub' | 'onTap' | 'onEdit' | 'onZoom'> & {
  onTouch?: Unwrapped<object>
  onScrub?: Unwrapped<{ position: number; done: boolean }>
  onTap?: Unwrapped<{ kind: string; id: string }>
  onEdit?: Unwrapped<{ id: string; kind: string; value: number; done: boolean }>
  onZoom?: Unwrapped<{ pointsPerSecond: number }>
}

const NativeTimeline = nativeView<NativeTimelineProps>('AquillaTimelineView')

/** The phone timeline, drawn natively: the playhead stays in the middle and the tracks slide; pinch zooms. */
export function TimelineView({ onTouch, onScrub, onTap, onEdit, onZoom, ...rest }: TimelineViewProps) {
  if (!NativeTimeline) return createElement(View, { style: rest.style, testID: rest.testID })
  return createElement(NativeTimeline, {
    selectedId: '',
    ...rest,
    onTouch: onTouch ? () => onTouch() : undefined,
    onScrub: onScrub ? (e) => onScrub(e.nativeEvent) : undefined,
    onTap: onTap ? (e) => onTap(e.nativeEvent) : undefined,
    onEdit: onEdit ? (e) => onEdit(e.nativeEvent) : undefined,
    onZoom: onZoom ? (e) => onZoom(e.nativeEvent) : undefined,
  })
}

export type FilmViewProps = ViewProps & {
  /** A file path or an http(s) URL; '' for none. */
  source: string
  /** A still picture (a file path) shown until the film has a frame to show. */
  poster?: string
  /** False shows only the still and opens nothing (Data saver). */
  loaded: boolean
  muted?: boolean
  /** Where the film should be and whether it plays; it re-seeks only when it drifts more than 0.25 s. */
  clock: Clock
  /** Once the film can play, with its length; -1 when it can't be opened. */
  onReady?: (e: { durationSec: number }) => void
}

type NativeFilmProps = Omit<FilmViewProps, 'onReady'> & { onReady?: Unwrapped<{ durationSec: number }> }

const NativeFilm = nativeView<NativeFilmProps>('AquillaFilmView')

/** The film, playback only: it never plays by itself, it follows `clock`. */
export function FilmView({ onReady, ...rest }: FilmViewProps) {
  if (!NativeFilm) return createElement(View, { style: rest.style, testID: rest.testID })
  return createElement(NativeFilm, { poster: '', muted: false, ...rest, onReady: onReady ? (e) => onReady(e.nativeEvent) : undefined })
}
