// The ceiling on a project's TTS settings (AQU-1943).
//
// Nothing bounded the project settings blob before this. One production
// project's `ttsSettings` reached 5.45 MB — 31,287 voices and 36,860 cast
// assignments, one voice minted per verse label by an old Codex migration
// (AQU-1942) — and that blob is read by every member on every workspace open
// and every window focus, which is what killed the Voices panel (AQU-1940).
// AQU-1941 prunes the known damage; this is the door, so no writer of the
// voice library (file imports, spreadsheet cast import, diarization,
// clone-voice, the settings form, agents) can ever put a project back there.
//
// The ceiling is deliberately far above any real cast — a dubbing project
// casts tens of voices, not thousands — so it refuses runaway machine writes
// without ever being a limit a producer can reach by hand.
//
// AQU-2940 moved the voices and the per-line maps into rows
// (./tts-settings-rows.ts). Three things follow for the ceiling:
//
// - The byte limit no longer counts the per-line entries that are rows. A
//   cast grows with the number of lines, and a project with 31,000 cast lines
//   was over 1 MB on its cast alone, which refused every voice save it made.
//   Those entries are bounded by their COUNT now, and each by its own size
//   (`MAX_TTS_ENTRY_VALUE_BYTES` in ./tts-ops.ts). The voices still count
//   toward the bytes: the library is a small, hand-made list.
// - The line-delivery and character-resolution maps get a count limit of
//   their own. Before, only the byte limit bounded them.
// - A per-item edit is judged by `ttsSettingsGrowthProblem`: it is refused
//   only when it makes a part that is already over its limit larger. A rename
//   or a delete on an over-limit project goes through.
//
// PURE + dependency-free, like its neighbours in this folder, so both workers
// and the SPA can import it.

import { TTS_ENTRY_MAPS, TTS_LANE_ENTRY_MAP, carriableEntry, carriableLaneTag, type TtsEntryMap } from './tts-ops'

/** Most voices a project's library may hold. */
export const MAX_TTS_VOICES = 2_000

/**
 * Most cell→voice entries a project's casting may hold, counting the
 * project-wide `castAssignments` and every lane's own map together (AQU-2038) —
 * the ceiling is on how much casting the blob carries, not on which map it
 * sits in.
 */
export const MAX_TTS_CAST_ASSIGNMENTS = 100_000

/**
 * Most entries the two other per-line maps may hold together: `lineDelivery`
 * (one per line with its own delivery) and `characterResolutions` (one per
 * settled disagreement between two sheets).
 */
export const MAX_TTS_LINE_ENTRIES = 100_000

/**
 * Largest serialized `ttsSettings` value, in bytes, NOT counting the per-line
 * entries that are stored as rows (see the header).
 */
export const MAX_TTS_SETTINGS_BYTES = 1_048_576

export interface TtsSettingsSize {
  voices: number
  assignments: number
  /** Entries of `lineDelivery` and `characterResolutions` together. */
  lineEntries: number
  /** Serialized size without the per-line entries that are rows. */
  bytes: number
}

/**
 * Bytes this value serializes to. A value that cannot be serialized measures
 * as 0: it cannot be stored either, and that refusal belongs to the caller's
 * own shape check, not to the cap.
 */
function serializedBytes(value: unknown): number {
  try {
    return utf8Bytes(JSON.stringify(value) ?? '')
  } catch {
    return 0
  }
}

function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  // Every runtime we ship on has TextEncoder; counting the code units is a
  // last-resort floor so a measurement never throws.
  return text.length
}

/** Keys in a plain-object map; anything else carries no entries. */
function countEntries(value: unknown): number {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 0
  return Object.keys(value as Record<string, unknown>).length
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The entries of one map that are NOT rows: they stay in the document. */
function documentEntries(map: TtsEntryMap, entries: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entries).filter(([key, value]) => !carriableEntry(map, key, value)))
}

/**
 * The value without the per-line entries that are stored as rows: what the
 * byte limit measures. An entry that cannot be a row (a malformed value, an
 * over-long key) stays in, so the byte limit still bounds it.
 */
function withoutRowEntries(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...value }
  for (const map of TTS_ENTRY_MAPS) {
    const entries = value[map]
    if (!isRecord(entries)) continue
    if (map !== TTS_LANE_ENTRY_MAP) {
      out[map] = documentEntries(map, entries)
      continue
    }
    out[map] = Object.fromEntries(
      Object.entries(entries).map(([tag, cast]) => [
        tag,
        carriableLaneTag(tag) && isRecord(cast) ? documentEntries(map, cast) : cast,
      ]),
    )
  }
  return out
}

/**
 * Count what the cap is about. A non-object (or absent) value measures as
 * empty: it carries no library, and its shape is somebody else's refusal.
 */
export function measureTtsSettings(value: unknown): TtsSettingsSize {
  if (!isRecord(value)) {
    return { voices: 0, assignments: 0, lineEntries: 0, bytes: 0 }
  }
  const settings = value as {
    voices?: unknown
    castAssignments?: unknown
    laneCastAssignments?: unknown
    lineDelivery?: unknown
    characterResolutions?: unknown
  }
  const voices = Array.isArray(settings.voices) ? settings.voices.length : 0
  // AQU-2038: the per-lane casts count too. A lane map that went uncounted
  // would be a way back to the 5 MB blob this cap exists to stop — one lane per
  // language, each holding its own full cast.
  let assignments = countEntries(settings.castAssignments)
  const lanes = settings.laneCastAssignments
  if (typeof lanes === 'object' && lanes !== null && !Array.isArray(lanes)) {
    for (const cast of Object.values(lanes as Record<string, unknown>)) {
      assignments += countEntries(cast)
    }
  }
  const lineEntries = countEntries(settings.lineDelivery) + countEntries(settings.characterResolutions)
  return { voices, assignments, lineEntries, bytes: serializedBytes(withoutRowEntries(value)) }
}

/**
 * Why this TTS settings value is over the cap, or null when it fits. The
 * message names the limit AND the actual count, because the person reading it
 * in a toast has to know how far over they are to act on it.
 */
export function ttsSettingsCapMessage(size: TtsSettingsSize): string | null {
  if (size.voices > MAX_TTS_VOICES) {
    return `ttsSettings.voices holds ${size.voices} voices, over the limit of ${MAX_TTS_VOICES}. `
      + 'Remove voices from the project\'s voice library and save again.'
  }
  if (size.assignments > MAX_TTS_CAST_ASSIGNMENTS) {
    return `ttsSettings.castAssignments holds ${size.assignments} entries, over the limit of `
      + `${MAX_TTS_CAST_ASSIGNMENTS}. Remove cast assignments and save again.`
  }
  if (size.lineEntries > MAX_TTS_LINE_ENTRIES) {
    return `ttsSettings.lineDelivery and characterResolutions hold ${size.lineEntries} entries, over the limit of `
      + `${MAX_TTS_LINE_ENTRIES}. Remove per-line delivery settings and save again.`
  }
  if (size.bytes > MAX_TTS_SETTINGS_BYTES) {
    return `ttsSettings is ${size.bytes} bytes without its per-line entries, over the limit of `
      + `${MAX_TTS_SETTINGS_BYTES}. Remove voices and save again.`
  }
  return null
}

/** Measure and judge in one step. Null means the value fits. */
export function ttsSettingsCapProblem(
  value: unknown,
): { message: string; size: TtsSettingsSize } | null {
  const size = measureTtsSettings(value)
  const message = ttsSettingsCapMessage(size)
  return message ? { message, size } : null
}

/**
 * The cap for a per-item edit (AQU-2940): refuse only an edit that makes a
 * part that is over its limit LARGER. `before` is the value the edit was
 * applied to and `after` the result.
 *
 * A whole-document save is refused when the value is over a limit and
 * changed at all, because it re-sends everything. A per-item edit names what
 * it changes, so it can be judged on that: a project that is already over a
 * limit must be able to rename a voice, and to delete its way back under.
 */
export function ttsSettingsGrowthProblem(
  before: unknown,
  after: unknown,
): { message: string; size: TtsSettingsSize } | null {
  const was = measureTtsSettings(before)
  const size = measureTtsSettings(after)
  const message = ttsSettingsCapMessage({
    voices: size.voices > was.voices ? size.voices : 0,
    assignments: size.assignments > was.assignments ? size.assignments : 0,
    lineEntries: size.lineEntries > was.lineEntries ? size.lineEntries : 0,
    bytes: size.bytes > was.bytes ? size.bytes : 0,
  })
  return message ? { message, size } : null
}
