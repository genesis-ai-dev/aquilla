// One import makes a dubbing episode: "<episode> · Subtitles" and
// "<episode> · Dub", linked. (COMEANDSEE slice 2, Media Redesign board 78;
// Q86, Q106)
//
// The Chosen ships an episode as a subtitle file, a dubbing cue file (a VTT in
// which every cue names its speaker, `<v SIMON>`), a subtitle character sheet,
// and the film. Dropped together into the Import window, this module reads
// each file's ROLE from its contents, never from its name, and works out what
// the preview says before anything is written: the counts, the names of the
// two files, how many heard lines the auto-linker would pair with a subtitle,
// and which characters are only on the dub sheet.
//
// Pure; no I/O. The Import window reads the files (locally, once per drop) and
// hands their parsed contents here; the workspace then runs today's steps.

import { detectFileType, type FileReference, type TranslatableString } from "@/lib/parsers/types"
import type { ParsedAudioVtt } from "@/lib/import/audio-vtt"
import type { CharacterRow, CharacterSheetColumns } from "@/lib/import/character-sheet"
import { guessCharacterColumns, readCharacterRows } from "@/lib/import/character-sheet"
import { scaleCueTimes } from "@/lib/import/audio-vtt"
import { planTimebaseCorrection, type TimebaseCorrection } from "@/lib/import/timebase"
import { autoLinkable, pairedLineCounts, planCueLinks, type LinkableCue } from "@/lib/timeline/cue-links"

/** What a dropped file can be in an episode. "none" leaves it out. */
export type EpisodeRole = "subtitles" | "cues" | "sheet" | "film" | "none"

/** A dropped file, as the Import window read it. */
export interface EpisodeInput {
  /** Unique within the drop. */
  key: string
  name: string
  kind: "subtitle" | "sheet" | "film"
  /** A subtitle file's lines as today's subtitle import would write them. */
  subtitleCues?: readonly TranslatableString[]
  /** A VTT read as a cue file (`parseAudioVtt`): speakers kept. Absent for
   *  SRT/SBV, which carry no speaker tags and so cannot be a cue file. */
  heardCues?: readonly TranslatableString[]
  /** A character sheet's rows. */
  sheetRows?: readonly CharacterRow[]
  /** The sheet has a camera (a column, or "(ON)" in the name). */
  sheetHasCamera?: boolean
  /** The film's length, when it could be read. */
  durationSec?: number
}

/** The kind of input a dropped file can be, from its name; null for anything
 *  an episode has no place for (the drop is then today's import). */
export function episodeInputKind(fileName: string): EpisodeInput["kind"] | null {
  const type = detectFileType(fileName)
  if (type === "vtt" || type === "srt" || type === "sbv") return "subtitle"
  if (type === "video") return "film"
  if (/\.(?:xlsx|csv)$/i.test(fileName)) return "sheet"
  return null
}

/**
 * What the Import window hands the workspace on "Import 2 files". The
 * workspace runs today's steps with it: the subtitle import (through
 * `importSubtitles`, the Import window's own import of that file, renamed),
 * then, once the new file is open, the sheet, the Dub and the film.
 */
export interface DubEpisodeImport {
  episodeName: string
  subtitlesName: string
  dubName: string
  /** The subtitle file's line count: the workspace waits for this many. */
  subtitleLines: number
  /** Imports the subtitle file as "<episode> · Subtitles" through today's
   *  subtitle import; resolves with the new file. */
  importSubtitles(onProgress?: (done: number, total: number) => void): Promise<FileReference>
  /** The cue file as "Import an audio VTT" reads it, uncorrected… */
  heard: ParsedAudioVtt
  cueFileName: string
  /** …and the correction that import would apply. */
  timebase: TimebaseCorrection | null
  /** The subtitle character sheet's rows, keyed to the new file's lines once
   *  it is open. */
  sheetRows: readonly CharacterRow[] | null
  /** A film file to upload and link to the Subtitles file. */
  film: File | null
}

/** Every cue names its speaker: what makes a VTT a dubbing cue file. */
export function everyCueHasSpeaker(cues: readonly TranslatableString[] | undefined): boolean {
  return Boolean(cues && cues.length > 0 && cues.every((c) => typeof c.speaker === "string" && c.speaker.trim() !== ""))
}

/** The roles a file can be given from its menu. */
export function roleOptions(input: EpisodeInput): EpisodeRole[] {
  switch (input.kind) {
    case "subtitle":
      return [
        ...(input.subtitleCues ? (["subtitles"] as const) : []),
        ...(everyCueHasSpeaker(input.heardCues) ? (["cues"] as const) : []),
        "none",
      ]
    case "sheet":
      return ["sheet", "none"]
    case "film":
      return ["film", "none"]
  }
}

/**
 * The roles read from the files' contents, or null when the drop is not one
 * dubbing episode (the Import window then carries on exactly as today).
 *
 * One rule: exactly one VTT whose every cue names a speaker, exactly one other
 * subtitle file, at most one character sheet and at most one film, and nothing
 * else. Anything more (two episodes in one drop, a stray document) is today's
 * import, file by file.
 */
export function detectEpisodeRoles(inputs: readonly EpisodeInput[]): Map<string, EpisodeRole> | null {
  const subtitleFiles = inputs.filter((i) => i.kind === "subtitle")
  const tagged = subtitleFiles.filter((i) => everyCueHasSpeaker(i.heardCues))
  const plain = subtitleFiles.filter((i) => !everyCueHasSpeaker(i.heardCues) && i.subtitleCues)
  const sheets = inputs.filter((i) => i.kind === "sheet")
  const films = inputs.filter((i) => i.kind === "film")
  if (tagged.length !== 1 || plain.length !== 1 || subtitleFiles.length !== 2) return null
  if (sheets.length > 1 || films.length > 1) return null
  const roles = new Map<string, EpisodeRole>()
  roles.set(tagged[0]!.key, "cues")
  roles.set(plain[0]!.key, "subtitles")
  if (sheets[0]) roles.set(sheets[0].key, "sheet")
  if (films[0]) roles.set(films[0].key, "film")
  return roles
}

/**
 * Give a file a new role from its menu. Each role is held by one file, so the
 * file that held it before takes this file's old role when it can, else is
 * left out. Returns a new map.
 */
export function changeRole(
  inputs: readonly EpisodeInput[],
  roles: ReadonlyMap<string, EpisodeRole>,
  key: string,
  role: EpisodeRole,
): Map<string, EpisodeRole> {
  const next = new Map(roles)
  const before = roles.get(key) ?? "none"
  if (before === role) return next
  next.set(key, role)
  if (role === "none") return next
  for (const other of inputs) {
    if (other.key === key || roles.get(other.key) !== role) continue
    next.set(other.key, roleOptions(other).includes(before) ? before : "none")
  }
  return next
}

/** "TheChosen_207_en_SingleSpeaker_v2.vtt" → "TheChosen_207_en_SingleSpeaker_v2":
 *  the subtitle file's own name, as today's import names a file, without the
 *  extension the two files' suffixes would follow. */
export function episodeNameFrom(subtitleFileName: string): string {
  const stem = subtitleFileName.replace(/\.[^.]+$/, "").trim()
  return stem || subtitleFileName.trim()
}

export const subtitlesFileName = (episode: string): string => `${episode} · Subtitles`
export const dubEpisodeFileName = (episode: string): string => `${episode} · Dub`

/** A character's name as both sheets are compared: case and spacing aside. */
export function characterKey(name: string): string {
  return name.replace(/\s+/g, " ").trim().toUpperCase()
}

/** m:ss, or h:mm:ss past the hour; whole seconds, rounded down. */
export function episodeClock(sec: number): string {
  const whole = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  const h = Math.floor(whole / 3600)
  const m = Math.floor((whole % 3600) / 60)
  const s = whole % 60
  const pad = (n: number) => String(n).padStart(2, "0")
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

/** The first character sheet in a workbook: a sheet with a character column. */
export function readEpisodeSheet(
  sheets: readonly { rows: readonly (readonly string[])[] }[],
): { rows: CharacterRow[]; hasCamera: boolean; columns: CharacterSheetColumns } | null {
  for (const sheet of sheets) {
    const header = sheet.rows[0]
    if (!header) continue
    const columns = guessCharacterColumns(header)
    if (!columns) continue
    const rows = readCharacterRows(sheet.rows, columns)
    if (rows.length === 0) continue
    return { rows, columns, hasCamera: rows.some((r) => r.cameraState !== undefined) }
  }
  return null
}

/** What one dropped file holds, for its row in the preview, whatever its role. */
export interface InputFacts {
  /** Subtitle-kind: its subtitle lines and the span they cover. */
  subtitles?: { lines: number; firstStartSec: number; lastEndSec: number }
  /** A VTT read as cues: how many, and whether every one names a speaker. */
  heard?: { lines: number; allSpeakers: boolean }
  sheet?: { rows: number; characters: number; hasCamera: boolean }
  film?: { durationSec: number | null }
}

function span(cues: readonly TranslatableString[]): { firstStartSec: number; lastEndSec: number } {
  let first = Infinity
  let last = 0
  for (const c of cues) {
    if (typeof c.start === "number") first = Math.min(first, c.start)
    if (typeof c.end === "number") last = Math.max(last, c.end)
  }
  return { firstStartSec: Number.isFinite(first) ? first : 0, lastEndSec: last }
}

export function inputFacts(input: EpisodeInput): InputFacts {
  switch (input.kind) {
    case "subtitle":
      return {
        ...(input.subtitleCues ? { subtitles: { lines: input.subtitleCues.length, ...span(input.subtitleCues) } } : {}),
        ...(input.heardCues ? { heard: { lines: input.heardCues.length, allSpeakers: everyCueHasSpeaker(input.heardCues) } } : {}),
      }
    case "sheet": {
      const rows = input.sheetRows ?? []
      const characters = new Set(rows.filter((r) => r.castName.trim() !== "").map((r) => characterKey(r.castName))).size
      return { sheet: { rows: rows.length, characters, hasCamera: Boolean(input.sheetHasCamera) } }
    }
    case "film":
      return { film: { durationSec: input.durationSec ?? null } }
  }
}

export interface DubOnlyCharacter {
  name: string
  /** How many heard lines the cue file gives them. */
  lines: number
}

export interface EpisodePlan {
  episodeName: string
  subtitlesName: string
  dubName: string
  subtitles: { key: string; fileName: string; lines: number; firstStartSec: number; lastEndSec: number }
  cues: { key: string; fileName: string; lines: number }
  sheet: { key: string; fileName: string; rows: number; characters: number; hasCamera: boolean } | null
  /** Derived from the cue file's speaker tags; not a file. */
  dubSheet: { fromFileName: string; characters: number }
  film: { key: string; fileName: string; durationSec: number | null } | null
  /** Today's auto-linker over the parsed lines: heard lines that pair with at
   *  least one subtitle, and those that pair with none. */
  lineUp: { matched: number; unmatched: number }
  /** On the dub sheet and not on the subtitle sheet, by name. Empty
   *  without a subtitle sheet: there is nothing to compare with. */
  dubOnly: DubOnlyCharacter[]
  /** The subtitle sheet has a camera and the cue file has none, so the Dub
   *  takes its camera from the subtitles (slice 1's rule). */
  dubTakesCamera: boolean
  /** The cue file's clock corrected onto the subtitles' frame grid, as
   *  "Import an audio VTT" does; null when they already agree. */
  timebase: TimebaseCorrection | null
  /** The cue file's lines with that correction applied. */
  heardCues: TranslatableString[]
}

function timebaseFor(
  heard: readonly TranslatableString[],
  subtitles: readonly TranslatableString[],
): TimebaseCorrection | null {
  const cueTimes: number[] = []
  let lastCueSec = 0
  for (const c of heard) {
    if (typeof c.start === "number") cueTimes.push(c.start)
    if (typeof c.end === "number") {
      cueTimes.push(c.end)
      lastCueSec = Math.max(lastCueSec, c.end)
    }
  }
  const referenceTimes: number[] = []
  for (const s of subtitles) {
    if (typeof s.start === "number") referenceTimes.push(s.start)
    if (typeof s.end === "number") referenceTimes.push(s.end)
  }
  if (referenceTimes.length === 0) return null
  const verdict = planTimebaseCorrection({
    cueTimes,
    referenceTimes,
    lastCueSec,
    cueLines: heard.map((c) => ({ startTime: c.start, original: c.original })),
    referenceLines: subtitles.map((s) => ({ startTime: s.start, endTime: s.end, original: s.original })),
  })
  return verdict.kind === "correct"
    ? { cue: verdict.cue, reference: verdict.reference, scale: verdict.scale, driftAtEndSec: verdict.driftAtEndSec }
    : null
}

const asLinkable = (cues: readonly TranslatableString[], prefix: string): LinkableCue[] =>
  cues.map((c, i) => ({
    id: `${prefix}${i}`,
    ...(typeof c.start === "number" ? { startTime: c.start } : {}),
    ...(typeof c.end === "number" ? { endTime: c.end } : {}),
    original: c.original,
  }))

/**
 * What the preview shows for the roles as they stand, or null when there is no
 * subtitle file or no cue file (nothing to make two files from).
 */
export function planEpisode(
  inputs: readonly EpisodeInput[],
  roles: ReadonlyMap<string, EpisodeRole>,
): EpisodePlan | null {
  const holding = (role: EpisodeRole) => inputs.find((i) => roles.get(i.key) === role)
  const subs = holding("subtitles")
  const cueFile = holding("cues")
  if (!subs?.subtitleCues || !cueFile?.heardCues) return null
  const sheetInput = holding("sheet")
  const filmInput = holding("film")

  const subtitleCues = subs.subtitleCues

  const timebase = timebaseFor(cueFile.heardCues, subtitleCues)
  const heardCues = timebase ? scaleCueTimes(cueFile.heardCues, timebase.scale) : [...cueFile.heardCues]

  // Today's auto-linker, exactly as "Import an audio VTT" runs it after the
  // upload, so the count here is the count the import will write.
  const plans = autoLinkable(planCueLinks({
    textCells: asLinkable(subtitleCues, "s"),
    audioCues: asLinkable(heardCues, "c"),
  }))
  const matched = pairedLineCounts(plans).heardLines

  const linesBySpeaker = new Map<string, { name: string; lines: number }>()
  for (const c of heardCues) {
    const name = (c.speaker ?? "").replace(/\s+/g, " ").trim()
    if (!name) continue
    const held = linesBySpeaker.get(characterKey(name))
    if (held) held.lines++
    else linesBySpeaker.set(characterKey(name), { name, lines: 1 })
  }

  let sheet: EpisodePlan["sheet"] = null
  let dubOnly: DubOnlyCharacter[] = []
  if (sheetInput?.sheetRows) {
    const onSheet = new Set(sheetInput.sheetRows.filter((r) => r.castName.trim() !== "").map((r) => characterKey(r.castName)))
    sheet = { key: sheetInput.key, fileName: sheetInput.name, ...inputFacts(sheetInput).sheet! }
    dubOnly = [...linesBySpeaker.entries()]
      .filter(([key]) => !onSheet.has(key))
      .map(([, v]) => ({ name: v.name, lines: v.lines }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  const episodeName = episodeNameFrom(subs.name)
  return {
    episodeName,
    subtitlesName: subtitlesFileName(episodeName),
    dubName: dubEpisodeFileName(episodeName),
    subtitles: { key: subs.key, fileName: subs.name, lines: subtitleCues.length, ...span(subtitleCues) },
    cues: { key: cueFile.key, fileName: cueFile.name, lines: heardCues.length },
    sheet,
    dubSheet: { fromFileName: cueFile.name, characters: linesBySpeaker.size },
    film: filmInput ? { key: filmInput.key, fileName: filmInput.name, durationSec: filmInput.durationSec ?? null } : null,
    lineUp: { matched, unmatched: heardCues.length - matched },
    dubOnly,
    // A VTT cue file never carries a camera, so this is the sheet's question.
    dubTakesCamera: Boolean(sheet?.hasCamera),
    timebase,
    heardCues,
  }
}
