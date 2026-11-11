// Client-side export: one track per character, every take sitting at its own
// place on the timeline, zipped.
//
// Sam, 2026-08-18: one track per character on silence, starting at 0:00, to
// drop into a DAW in line with the film.
//
// AQU-2488 (Sam, Nov 9): BY CHARACTER IS STEMS, PER CHARACTER. An export is
// what Play plays, so the stems are written from the list of what plays when
// (lib/export/as-heard), in the file's own Timing choice. They all start at
// 0:00 and are all the same length. Every track that holds sound is in them:
// a second voice (a take on an added voice track) is a stem of its own,
// "<character> (<track>)", so nothing is mixed that a studio could not
// separate again (AQU-2488, review, Nov 9); a layer (music, effects) is a stem
// of its own too. Every piece of a cut take is there. A Bible book,
// which has no times, gets stems too: it follows its recordings.
//
// This module says who a line belongs to, previews who is recorded, and names
// the files. It places nothing.

import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import { assignedCastVoiceId, resolveCastVoice } from "@/lib/audio/voices"
import { isInternalIdName, stripInternalIds } from "./internal-id-names"
import { defaultTrackTakeId } from "./audio-validation-scope"
import { NO_CHARACTER, asHeardTracksFromCells, type AsHeardCharacter, type AsHeardTrack, type ExportTiming } from "./as-heard/list"
import type { SkippedClip } from "./as-heard/render"
import { bundleAsHeard, exportAsHeard, unplacedRecordings } from "./as-heard/run"
import { fileTitlePart } from "./as-heard/write"
import type { ExportFormat } from "./as-heard/encode"

export interface CharacterPreview {
  key: string
  name: string
  color?: string
  /** Lines that have a recording AND a place to put it. */
  clipCount: number
  /** Lines belonging to this character with NOTHING recorded yet. The reason
   *  this preview exists: a character who is entirely unrecorded should be
   *  visible BEFORE the export, not discovered by opening the zip. */
  missingCount: number
  /** Lines with a recording that cannot be placed, having no start time. */
  untimedCount: number
  /** Sum of known attachment durations; null when any clip lacks durationMs. */
  totalDurationMs: number | null
}

/** Pick the best-available audio for a cell: recording slot first, else
 *  generated-voice slot. Returns null when the cell has no usable audio.
 *  AQU-2148: "usable" is the point — a slot whose selected take was removed
 *  falls through to the other rather than resolving to a dead id and dropping
 *  the line out of the deliverable. See `defaultTrackTakeId`. */
function bestAudioId(cell: CellData): string | null {
  return defaultTrackTakeId(cell)
}

/** AQU-2488: the line's take on the first added voice track that holds one
 *  (a layer — music, effects — is nobody's line). */
function addedTrackTakeId(cell: CellData, tracks: readonly AsHeardTrack[] | undefined): string | null {
  for (const track of tracks ?? []) {
    if (track.layer) continue
    const audioId = cell.selectedBySlot?.[track.slot]
    const att = audioId ? cell.attachments?.[audioId] : undefined
    if (audioId && att?.url && att.isDeleted !== true) return audioId
  }
  return null
}

/**
 * What to call a line that nobody has cast. (AQU-646, 2026-08-20)
 *
 * `resolveCastVoice` falls back to the project's built-in Narrator for any
 * cell with no assignment, so every unlabeled line used to collect under a
 * character called **Narrator** — in the export preview, in the project report
 * Anna files per episode, and in a delivered track named `..._NARRATOR.wav`.
 * In a document about who says what, that reads as a character somebody cast,
 * and Sam flagged it on the first real report: there is no Narrator in this
 * episode.
 *
 * The label and the file-name key are separate on purpose. Made into a file
 * name (`fileNamePart`, lib/export/as-heard/write) the display label would
 * become `no_character_assigned`, which is a mouthful in a folder of forty
 * tracks; `NO_CHARACTER` sorts and reads better beside `JESUS` and
 * `NICODEMUS`. (AQU-2488, second review, Nov 9: this used to name
 * `characterKey`, which is gone.)
 */
export const UNNAMED_CHARACTER_LABEL = "(no character assigned)"
export const UNNAMED_CHARACTER_KEY = "NO_CHARACTER"

/**
 * The character this line belongs to, and the key that groups it.
 *
 * "Nobody has cast this" is decided by the absence of an EXPLICIT assignment,
 * never by the resolved voice being the Narrator. The Narrator is editable in
 * place — a project that renames it and genuinely uses it as a character would
 * otherwise have every one of its lines filed under "no character assigned",
 * which is the same class of lie in the opposite direction.
 */
export function characterIdentity(
  cell: CellData,
  settings: ProjectTtsSettings | undefined,
  resolveName?: ResolveCharacterName,
): { key: string; name: string; color?: string } {
  const named = resolveName?.(cell)?.trim() || null
  if (named) {
    const voice = resolveCastVoice(settings, cell, cell.ttsSettings?.voiceId)
    return { key: named, name: named, ...(voice.color ? { color: voice.color } : {}) }
  }
  const explicit = assignedCastVoiceId(settings, cell) ?? cell.ttsSettings?.voiceId
  if (!explicit) return { key: UNNAMED_CHARACTER_KEY, name: UNNAMED_CHARACTER_LABEL }
  const voice = resolveCastVoice(settings, cell, cell.ttsSettings?.voiceId)
  // AQU-1461: A VOICE NAMED BY ITS ID IS NOT A CAST CHARACTER. The New voice
  // modal requires a name, but `voices` is persisted project JSON that imports,
  // other clients and the Agent API all write — so an id can arrive here, and it
  // used to travel straight into `..._a89dec11-d60e-48c1-….wav`. Reusing the
  // uncast label rather than inventing a third one keeps the GROUPING keyed on
  // `voice.id`, so two id-named voices stay two tracks, and lands the delivered
  // file on `NO_CHARACTER` — the name this export already uses for a line with
  // no character to put there.
  if (isInternalIdName(voice.name) || voice.name.trim() === "") {
    return { key: voice.id, name: UNNAMED_CHARACTER_LABEL, ...(voice.color ? { color: voice.color } : {}) }
  }
  return { key: voice.id, name: voice.name, ...(voice.color ? { color: voice.color } : {}) }
}

/**
 * Who a clip belongs to, named the way the rest of the app names them.
 *
 * WHY THIS IS A PARAMETER. Grouping used to go straight to `resolveCastVoice`,
 * which reads `castAssignments`. That is right when the AUDIO character sheet
 * was imported — it writes assignments for cue ids — and silently wrong when
 * only the SUBTITLE sheet was, because a cue then has no assignment of its own
 * and every take collapses into one default-voice group. The caller passes a
 * resolver that goes through the links (`lib/timeline/cue-character.ts`), which
 * is exactly what the chip strip and the recorder already do, so the zip agrees
 * with what was on screen.
 */
export type ResolveCharacterName = (cell: CellData) => string | null

/**
 * Who is in this export, and — the part that matters — who ISN'T.
 *
 * Scans EVERY cell that resolves to a character, recorded or not, which is the
 * lesson from codex-editor's preview. Grouping alone can only describe what
 * will be written, so a character with no takes at all simply vanished from the
 * list; you found out by opening the zip and noticing someone missing. Here a
 * character with nothing recorded appears with a count of zero, before the
 * export runs.
 */
export function previewAudioByCharacter(
  cells: CellData[],
  settings: ProjectTtsSettings | undefined,
  resolveName?: ResolveCharacterName,
  /** AQU-2488: only a file that follows its source needs a line to have a
   *  time to place its take; following the recordings every take has a place. */
  timing: ExportTiming = "source",
  /** AQU-2488: the file's audio tracks. A line recorded only on an added
   *  track is recorded: the stems carry every track. Absent: the main track. */
  tracks?: readonly AsHeardTrack[],
): CharacterPreview[] {
  const order: string[] = []
  const byKey = new Map<string, CharacterPreview>()
  const durationsKnown = new Map<string, boolean>()
  // Placed clips are deduped, so the counts have to be too — a combined take
  // covering four cells is ONE thing to export, not four.
  const countedClips = new Map<string, Set<string>>()

  for (const cell of cells) {
    const identity = characterIdentity(cell, settings, resolveName)
    const key = identity.key
    let row = byKey.get(key)
    if (!row) {
      row = {
        key,
        name: identity.name,
        ...(identity.color ? { color: identity.color } : {}),
        clipCount: 0,
        missingCount: 0,
        untimedCount: 0,
        totalDurationMs: 0,
      }
      byKey.set(key, row)
      order.push(key)
      durationsKnown.set(key, true)
      countedClips.set(key, new Set())
    }

    const audioId = bestAudioId(cell)
    const attachment = audioId ? cell.attachments?.[audioId] : undefined
    if (!audioId || !attachment?.url) {
      // AQU-2488 (second review, Nov 9): recorded only on an added voice
      // track. Not missing, and not in this character's file: its file is
      // that track's stem ("<character> (<track>)", `previewExtraStems`).
      if (addedTrackTakeId(cell, tracks)) continue
      row.missingCount += 1
      continue
    }
    const seen = countedClips.get(key)!
    // AQU-981: a range's lines each hold their own id over one url — one clip.
    if (seen.has(audioId) || seen.has(attachment.url)) continue
    seen.add(audioId)
    seen.add(attachment.url)

    if (timing === "source" && cell.startTime == null) {
      row.untimedCount += 1
      continue
    }
    row.clipCount += 1
    const dur = attachment.durationMs
    if (dur == null) durationsKnown.set(key, false)
    else if (row.totalDurationMs != null) row.totalDurationMs += dur
  }

  // The uncast lines go LAST. They are not a character, so they do not belong
  // in the middle of a cast list sorted by first appearance — and a reader
  // scanning for a name should not have to step over them.
  const ordered = [
    ...order.filter((k) => k !== UNNAMED_CHARACTER_KEY),
    ...order.filter((k) => k === UNNAMED_CHARACTER_KEY),
  ]
  return ordered.map((k) => {
    const row = byKey.get(k)!
    return { ...row, totalDurationMs: durationsKnown.get(k) ? row.totalDurationMs : null }
  })
}

/**
 * AQU-2488 (second review, Nov 9): THE OTHER FILES BY CHARACTER WRITES, beside
 * one per character: a second voice's own stem ("NARRATOR (Voices 2)", a take
 * on an added voice track) and each music or effects track's stem ("Music"),
 * named as the zip names them (lib/export/as-heard/write, `stemsOf`), each
 * with how many recordings it holds. Only those with something recorded.
 */
export function previewExtraStems(
  cells: CellData[],
  settings: ProjectTtsSettings | undefined,
  resolveName: ResolveCharacterName | undefined,
  timing: ExportTiming,
  tracks: readonly AsHeardTrack[] | undefined,
): CharacterPreview[] {
  const rows = new Map<string, CharacterPreview & { seen: Set<string>; known: boolean }>()
  for (const track of tracks ?? []) {
    if (track.slot === "recording") continue
    for (const cell of cells) {
      const audioId = cell.selectedBySlot?.[track.slot]
      const att = audioId ? cell.attachments?.[audioId] : undefined
      if (!audioId || !att?.url || att.isDeleted === true) continue
      const identity = track.layer ? null : characterIdentity(cell, settings, resolveName)
      const key = identity ? `character\u0000${identity.key}\u0000track\u0000${track.id}` : `track\u0000${track.id}`
      let row = rows.get(key)
      if (!row) {
        row = {
          key, name: identity ? `${identity.name} (${track.name})` : track.name,
          ...(identity?.color ? { color: identity.color } : {}),
          clipCount: 0, missingCount: 0, untimedCount: 0, totalDurationMs: 0, seen: new Set(), known: true,
        }
        rows.set(key, row)
      }
      if (row.seen.has(att.url)) continue
      row.seen.add(att.url)
      if (timing === "source" && cell.startTime == null) {
        row.untimedCount += 1
        continue
      }
      row.clipCount += 1
      if (att.durationMs == null) row.known = false
      else row.totalDurationMs = (row.totalDurationMs ?? 0) + att.durationMs
    }
  }
  return [...rows.values()].map(({ seen: _seen, known, ...row }) => ({ ...row, totalDurationMs: known ? row.totalDurationMs : null }))
}

/**
 * AQU-2488: a line's character as the list of what plays when carries it. A
 * line nobody cast is ONE word everywhere — in every file name and in every
 * list (`NO_CHARACTER`).
 */
export function asHeardCharacterOf(
  settings: ProjectTtsSettings | undefined,
  resolveName?: ResolveCharacterName,
): (cell: CellData) => AsHeardCharacter {
  return (cell) => {
    const identity = characterIdentity(cell, settings, resolveName)
    return identity.name === UNNAMED_CHARACTER_LABEL ? { key: identity.key, name: NO_CHARACTER.name } : { key: identity.key, name: identity.name }
  }
}

export interface ExportAudioArgs {
  cells: CellData[]
  settings: ProjectTtsSettings | undefined
  projectId: string
  langCode: string
  /** The episode, for the entry names: `<file>_<lang>_<Character>.wav`.
   *  codex-editor's scheme, and it matters — a dubber ends up with tracks from
   *  several episodes in one folder. */
  fileBase?: string
  /** Fetch raw bytes for one clip. Production passes a closure over
   *  fetchCellAudio + the file's sync token. */
  fetchBytes: (args: { projectId: string; fileId: string; audioId: string; ext: string }) => Promise<Uint8Array>
  /** Decode bytes → mono PCM at 48 kHz. Production passes decodeToMono48k;
   *  tests pass a fake. */
  decode: (bytes: Uint8Array) => Promise<Float32Array>
  onProgress?: (done: number, total: number) => void
  resolveName?: ResolveCharacterName
  /** AQU-2488 (E2): the file's Timing choice, or the other one for this export. */
  timing: ExportTiming
  /** The file's audio tracks; absent, read off the lines' own takes. */
  tracks?: readonly AsHeardTrack[]
  /** E4: the tracks to export; absent, every one. */
  exportSlots?: ReadonlySet<string>
  /** E5: the original, on the lines nobody recorded, as a stem of its own. */
  includeOriginal?: boolean
  /** E6: keep lines with nothing to play as silence (following the recordings). */
  keepSilentLines?: boolean
  /** Only approved recordings: the others are silence in place. */
  onlyApproved?: boolean
  approvalsNeeded?: number
  /** Following the source: how long the file's clock runs (a film's length). */
  clockLengthSec?: number | null
  /** AQU-2488 / AQU-2489: the file format (a format module id or the format); WAV, 16-bit, 48 kHz, mono unless given. */
  format?: ExportFormat
  signal?: AbortSignal
}

export interface ExportAudioResult {
  blob: Blob
  /** Stems written. */
  characters: number
  /** Recordings the export held, written or not. */
  clips: number
  /** Recordings that could not be read. */
  skipped: number
  skippedClips: SkippedClip[]
  /** Recordings on lines with no time, so with no place in the export. */
  untimed: number
  /** AQU-2488 (fifth review, Nov 10): recordings on lines that are not
   *  sections of the file's recording (a file of one recording's sections,
   *  following its recordings), so with no place in it either. Optional only
   *  so a stand-in result may leave it out. */
  notASection?: number
  /** Takes withheld for want of approval, left silent in place. */
  silenced: number
  peakPcmBytes: number
  /** AQU-2488 / AQU-2489 (Nov 9): damaged samples (not numbers) written as
   *  silence, in every file; manifest.csv says how many in each file's rows.
   *  (Optional only so a stand-in result may leave it out: always set.) */
  silencedSamples?: number
  /** AQU-2488 (fifth review, Nov 10): how far each file of one voice that
   *  would have passed full scale was turned down, in dB (optional for the
   *  same reason). */
  turnedDown?: number[]
}

export async function exportAudioByCharacter(args: ExportAudioArgs): Promise<ExportAudioResult> {
  const tracks = args.tracks ?? asHeardTracksFromCells(args.cells)
  // AQU-1461: an id in the file's name rides into every entry of the zip.
  const fileStem = args.fileBase ? stripInternalIds(args.fileBase).trim() : ""
  // AQU-2488 (third review, Nov 10): the file's own name whole, so two
  // episodes of a series are never given the same names; AQU-2488 (fifth
  // review, Nov 10) a long one cut by its own length alone, so an export made
  // again names its files as before (`fileTitlePart`).
  const title = fileStem ? fileTitlePart(fileStem) : ""
  const prefix = `${title ? `${title}_` : ""}${args.langCode}_`
  const exported = await exportAsHeard(
    {
      cells: args.cells, timing: args.timing, tracks,
      exportSlots: args.exportSlots, includeOriginal: args.includeOriginal, keepSilentLines: args.keepSilentLines,
      characterOf: asHeardCharacterOf(args.settings, args.resolveName),
      onlyApproved: args.onlyApproved, approvalsNeeded: args.approvalsNeeded, clockLengthSec: args.clockLengthSec,
      io: { projectId: args.projectId, fetchBytes: args.fetchBytes, decode: args.decode, signal: args.signal },
      format: args.format, onProgress: args.onProgress,
    },
    { shape: "stems", by: "character", prefix },
  )
  // A line with no place on the clock that holds a take: said, not swallowed
  // (on every exported track: AQU-2488, review, Nov 9).
  const { untimed, notASection } = unplacedRecordings(exported)
  return {
    blob: await bundleAsHeard(exported, { signal: args.signal }),
    characters: exported.entries.length,
    clips: exported.clips + untimed + notASection,
    skipped: exported.skipped.length,
    skippedClips: exported.skipped,
    untimed,
    notASection,
    silenced: exported.withheld,
    peakPcmBytes: exported.peakPcmBytes,
    silencedSamples: exported.silencedSamples,
    turnedDown: exported.turnedDown,
  }
}
