// What the export dialog was set to last time, per project and per user.
// (AQU-646, 2026-08-20)
//
// Sam: "let's make this Export dialog state being remembered per project but
// also per user." Both halves matter. A dubbing project is worked one way —
// audio, by character, every time — and a translation project another, so one
// global memory would fight itself; and two people sharing a machine should
// not inherit each other's last click.
//
// Shape and storage discipline copied from `lib/frontier/last-location-store.ts`:
// a single versioned key holding an LRU array keyed by (user, project), every
// read and write wrapped, and a cap so a machine with a hundred projects on it
// does not grow the entry without bound.
//
// EVERY FIELD IS VALIDATED ON READ, against the live lists rather than against
// what was stored. Format ids and section names come and go — `character-sheets`
// and `project-report` did not exist a week ago — so a value from an older
// build has to fall back to the default rather than select a format that is no
// longer offered, or open a section that no longer renders.

import { audioFormatById } from "@/lib/export/audio-format/formats"
import { EPISODE_LAYOUTS, type EpisodeLayout } from "@/lib/export/episode-overrun"

const STORAGE_KEY = "aq.exportdlg.v1"
const MAX_ENTRIES = 50

/**
 * Entries saved before this number existed have an `episodeLayout` nobody may
 * have picked. For one day (releases 2026.12.04.01 to 2026.12.05.01)
 * "no-overlap" was the default, and the dialog saves every setting whenever it
 * is open, so opening it once stored "no-overlap". Changing the default to
 * "timed" did not reach those people: their full episodes kept moving lines off
 * their cues while the per-character files stayed right. The layout in an
 * older entry is therefore ignored once; the other settings are kept.
 */
const ENTRY_REV = 2

/** Which of the three sections is open. `null` is all-collapsed, which is what
 *  a first-ever open looks like. */
export type ExportSection = "audio" | "subtitle" | "fold"

/** Which file the subtitle section exports: the subtitle rows, or the audio
 *  cues that were imported beside them. */
export type SubtitleTarget = "subtitle" | "audio"

export interface ExportDialogMemory {
  section: ExportSection | null
  audioMode: "audio-by-character" | "audio-episode" | "audio-by-line" | "audio-chapter"
  subtitleTarget: SubtitleTarget
  /** The chosen format inside the third section. */
  foldFormat: string | null
  cueSplitting: boolean
  excludeLabels: boolean
  includeSource: boolean
  /** Chapter-audio stitch: play heading takes inside each chapter file. */
  includeChapterHeadings: boolean
  /** AQU-1575: Audio by line copies the stored files, or writes every take
   *  as 16-bit / 48 kHz / mono WAV. */
  lineAudioFormat: "original" | "wav"
  /** Sam, question 93: an audio export's mono loudness — as heard, or as a
   *  single-channel meter reads it (export/mono-loudness.ts). */
  monoLoudness: "heard" | "meter"
  /** AQU-2811: the full episode keeps lines from overlapping (a long take
   *  pushes the next line later) or keeps every line at its own time. */
  episodeLayout: EpisodeLayout
  /** AQU-2502: Audio by line adds session files for studios (a REAPER
   *  project, the XML Premiere and Resolve open, Audacity labels). */
  lineSessionFiles: boolean
  /** AQU-2489 (Sam, Nov 9): the file format of the joined audio exports (Full
   *  episode, By character, By chapter), a format module id. Checked against
   *  what this browser can write where it is shown (AudioFormatOption). */
  audioFormat: string
}

export const DEFAULT_EXPORT_MEMORY: ExportDialogMemory = {
  section: null,
  audioMode: "audio-by-character",
  subtitleTarget: "subtitle",
  foldFormat: null,
  cueSplitting: false,
  excludeLabels: false,
  includeSource: false,
  includeChapterHeadings: false,
  lineAudioFormat: "original",
  monoLoudness: "heard",
  // Every line at its own time. A dub that goes back under the picture has to
  // land each line on its cue, and "no-overlap" moved lines silently — up to a
  // second late after a run of long takes (Wendi, 2026-12-04: a line cued at
  // 1:03.05 exported at 1:04.22). A voice-only dub opts into "no-overlap".
  episodeLayout: "timed",
  lineSessionFiles: false,
  audioFormat: "wav-16-48k-mono",
}

interface Entry {
  userId: string
  projectId: string
  state: ExportDialogMemory
  /** Missing on entries older than `ENTRY_REV`. */
  rev?: number
}

const SECTIONS: readonly ExportSection[] = ["audio", "subtitle", "fold"]
const AUDIO_MODES: readonly ExportDialogMemory["audioMode"][] = [
  "audio-by-character",
  "audio-episode",
  "audio-by-line",
  "audio-chapter",
]
const TARGETS: readonly SubtitleTarget[] = ["subtitle", "audio"]
const LINE_AUDIO_FORMATS: readonly ExportDialogMemory["lineAudioFormat"][] = ["original", "wav"]
const MONO_LOUDNESS: readonly ExportDialogMemory["monoLoudness"][] = ["heard", "meter"]

const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
}

/**
 * A stored blob turned into something safe to render from.
 *
 * Exported for its own tests: this is the function standing between a stale or
 * hand-edited localStorage value and the dialog's state, and every field it
 * lets through unchecked is a way for the dialog to open in a state it cannot
 * actually be in.
 */
export function normalizeExportMemory(raw: unknown): ExportDialogMemory {
  if (!raw || typeof raw !== "object") return DEFAULT_EXPORT_MEMORY
  const v = raw as Record<string, unknown>
  return {
    // An unrecognised section collapses everything rather than falling back to
    // a real one. A stale value naming a section that no longer exists says
    // nothing about which of the current three the person wanted, and opening
    // one on that basis is a guess dressed as a memory.
    section: SECTIONS.includes(v.section as ExportSection) ? (v.section as ExportSection) : null,
    audioMode: oneOf(v.audioMode, AUDIO_MODES, DEFAULT_EXPORT_MEMORY.audioMode),
    subtitleTarget: oneOf(v.subtitleTarget, TARGETS, DEFAULT_EXPORT_MEMORY.subtitleTarget),
    // NOT validated against a list here — the format ids live in the dialog and
    // change with the file type. The caller checks it against what it is
    // actually offering, which is the only place that knows.
    foldFormat: typeof v.foldFormat === "string" ? v.foldFormat : null,
    cueSplitting: bool(v.cueSplitting, false),
    excludeLabels: bool(v.excludeLabels, false),
    includeSource: bool(v.includeSource, false),
    includeChapterHeadings: bool(v.includeChapterHeadings, false),
    lineAudioFormat: oneOf(v.lineAudioFormat, LINE_AUDIO_FORMATS, DEFAULT_EXPORT_MEMORY.lineAudioFormat),
    monoLoudness: oneOf(v.monoLoudness, MONO_LOUDNESS, DEFAULT_EXPORT_MEMORY.monoLoudness),
    episodeLayout: oneOf(v.episodeLayout, EPISODE_LAYOUTS, DEFAULT_EXPORT_MEMORY.episodeLayout),
    lineSessionFiles: bool(v.lineSessionFiles, false),
    // Only an id the format module knows; whether this browser can write it
    // is the dialog's call (shownAudioFormat), and an M4A stays remembered.
    audioFormat: typeof v.audioFormat === "string" && audioFormatById(v.audioFormat)
      ? v.audioFormat
      : DEFAULT_EXPORT_MEMORY.audioFormat,
  }
}

function readAll(): Entry[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as Entry[]) : []
  } catch {
    return []
  }
}

function writeAll(entries: Entry[]): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // localStorage full / disabled — non-fatal, the dialog just opens fresh.
  }
}

/** What this user last chose in this project, or the defaults. Never throws and
 *  never returns a half-valid object — see `normalizeExportMemory`. */
export function readExportMemory(userId: string, projectId: string): ExportDialogMemory {
  const found = readAll().find((e) => e.userId === userId && e.projectId === projectId)
  if (!found) return DEFAULT_EXPORT_MEMORY
  const state = normalizeExportMemory(found.state)
  return found.rev === ENTRY_REV
    ? state
    : { ...state, episodeLayout: DEFAULT_EXPORT_MEMORY.episodeLayout }
}

/**
 * Whether this user has EVER had the dialog remembered in this project.
 *
 * Needed because `section: null` is ambiguous on its own — it is both the
 * default for a first-ever open and a faithful record of a user who collapsed
 * everything before closing. The two deserve different treatment: a first open
 * defaults the native-format section open (the primary "Download <name>.<ext>"
 * journey lives inside it, and an all-collapsed dialog buried the one-click
 * path e2e treats as THE export journey — subtitle-voice-roundtrip caught
 * this); a deliberate all-collapsed is the user's own arrangement and is kept.
 */
export function hasExportMemory(userId: string, projectId: string): boolean {
  return readAll().some((e) => e.userId === userId && e.projectId === projectId)
}

/** Remember this user's choices in this project, promoted to the front of the
 *  LRU list. */
export function writeExportMemory(
  userId: string,
  projectId: string,
  state: ExportDialogMemory,
): void {
  const entries = readAll()
  const filtered = entries.filter((e) => !(e.userId === userId && e.projectId === projectId))
  writeAll([{ userId, projectId, state, rev: ENTRY_REV }, ...filtered].slice(0, MAX_ENTRIES))
}
