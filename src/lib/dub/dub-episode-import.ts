// One import makes a dubbing episode: "<episode> · Subtitles" and
// "<episode> · Dub", linked. (COMEANDSEE slice 2, Media Redesign board 78;
// Q86, Q106)
//
// The Chosen ships an episode as a subtitle file, a dubbing cue file (a VTT of
// the heard lines; on 207 every cue names its speaker, `<v SIMON>`, on 101 and
// 306 none does), one or two character sheets (one keyed to the subtitle
// lines; on 101 a second keyed to the heard lines), and the film. Dropped
// together into the Import window, this module guesses each file's ROLE and
// works out what the preview says before anything is written: the counts, the
// names of the two files, how many heard lines the auto-linker would pair with
// a subtitle, where the characters come from, and which characters are only
// on the dub sheet. A wrong guess is fixed with the role menus.
//
// Pure; no I/O. The Import window reads the files (locally, once per drop) and
// hands their parsed contents here; the workspace then runs today's steps.

import { detectFileType, type FileReference, type TranslatableString } from "@/lib/parsers/types"
import type { ParsedAudioVtt } from "@/lib/import/audio-vtt"
import type { CameraState, CharacterRow, CharacterSheetColumns } from "@/lib/import/character-sheet"
import { guessCharacterColumns, planCharacterAssignments, readCharacterRows } from "@/lib/import/character-sheet"
import { planAudioCharacterAssignments } from "@/lib/import/audio-character-sheet"
import { scaleCueTimes } from "@/lib/import/audio-vtt"
import { planTimebaseCorrection, type TimebaseCorrection } from "@/lib/import/timebase"
import { autoLinkable, pairedLineCounts, planCueLinks, type LinkableCue } from "@/lib/timeline/cue-links"

/** What a dropped file can be in an episode. "none" leaves it out. "sheet" is
 *  the subtitle character sheet (keyed to the subtitle lines); "cueSheet" the
 *  Dub character sheet (keyed to the heard lines, like 101's
 *  `audio_DL_camera_CODEX.xlsx`). */
export type EpisodeRole = "subtitles" | "cues" | "sheet" | "cueSheet" | "film" | "none"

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
  /** A character sheet's rows. Absent for a spreadsheet with no character
   *  column: it is listed as not used. */
  sheetRows?: readonly CharacterRow[]
  /** The sheet has a camera (a column, or "(ON)" in the name). */
  sheetHasCamera?: boolean
  /** The film's length, when it could be read. */
  durationSec?: number
  /** COMEANDSEE batch 2 (M4, board 78 B): a film LINKED by its address (an
   *  HLS stream such as The Chosen's master.m3u8, or any video link) rather
   *  than dropped as a file. */
  url?: string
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
  /** The Dub character sheet's camera for each heard line (cue id → camera),
   *  when a sheet keyed to the heard lines was dropped. Its names are already
   *  on `heard` as speakers. */
  dubCameras: ReadonlyMap<string, CameraState> | null
  /** A film file to upload and link to the Subtitles file. */
  film: File | null
  /** …or a film's address, linked as it is, with no upload (M4). */
  filmUrl?: string | null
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
        // Any VTT can be the cue file; speaker tags are only the best clue.
        ...(input.heardCues && input.heardCues.length > 0 ? (["cues"] as const) : []),
        "none",
      ]
    case "sheet":
      return input.sheetRows ? ["sheet", "cueSheet", "none"] : ["none"]
    case "film":
      return ["film", "none"]
  }
}

/** A name that says "the heard lines": `audio`, `AUDIO_ONLY`, `timestamps`. */
const CUE_FILE_NAME = /audio|timestamps/i

/**
 * Which of the two VTTs is the cue file, by the best clue there is: the one
 * whose every cue names a speaker; else the one whose name says audio
 * (`audio`, `AUDIO_ONLY`, `timestamps`); else the one with fewer cues, since
 * subtitles are split finer than the lines they subtitle (101: 650 against
 * 548; 207: 805 against 670; 306: 1019 against 617). A guess: the role menus
 * correct it.
 */
export function guessCueFile(pair: readonly [EpisodeInput, EpisodeInput]): EpisodeInput {
  const [a, b] = pair
  const tagged = pair.filter((i) => everyCueHasSpeaker(i.heardCues))
  if (tagged.length === 1) return tagged[0]!
  const named = pair.filter((i) => CUE_FILE_NAME.test(i.name))
  if (named.length === 1) return named[0]!
  return (b.heardCues?.length ?? Infinity) < (a.heardCues?.length ?? Infinity) ? b : a
}

/**
 * Which lines a character sheet is keyed to, by trying it on both: the rows
 * that find no subtitle line by time (the subtitle sheet's own matcher) against
 * the rows that find no heard line by their words (the audio sheet's). Fewer
 * misses wins; on a tie, a name that says audio makes it the Dub's. Measured on
 * 101: the subtitle sheet misses 0 subtitle lines and 217 heard lines; the
 * audio sheet misses 0 heard lines and 155 subtitle lines.
 */
function sheetSide(sheet: EpisodeInput, subs: EpisodeInput, cues: EpisodeInput): { role: "sheet" | "cueSheet"; margin: number } {
  const rows = sheet.sheetRows ?? []
  const subsMissed = planCharacterAssignments({ rows, cells: asLinkable(subs.subtitleCues ?? [], "s") }).unmatchedRows.length
  const cuesMissed = planAudioCharacterAssignments({ rows, cues: asLinkable(cues.heardCues ?? [], "c") }).unmatchedRows.length
  if (cuesMissed !== subsMissed) {
    return { role: cuesMissed < subsMissed ? "cueSheet" : "sheet", margin: Math.abs(cuesMissed - subsMissed) }
  }
  return { role: CUE_FILE_NAME.test(sheet.name) ? "cueSheet" : "sheet", margin: 0 }
}

/**
 * The roles guessed for a drop, or null when the drop is not one dubbing
 * episode (the Import window then carries on exactly as today).
 *
 * One rule: exactly two subtitle files, at least one of them a VTT that can be
 * the cue file; at most two spreadsheets and at most one film; nothing else;
 * and something that says "dubbing": a VTT whose every cue names a speaker, a
 * VTT whose name says audio, or a character sheet. Speaker tags are not
 * required (only 207's cue file has them), but two plain subtitle files with
 * nothing else stay today's import, file by file, as do two episodes in one
 * drop or a stray document. A spreadsheet with no character column is listed,
 * not used.
 */
export function detectEpisodeRoles(inputs: readonly EpisodeInput[]): Map<string, EpisodeRole> | null {
  const subtitleFiles = inputs.filter((i) => i.kind === "subtitle")
  const sheets = inputs.filter((i) => i.kind === "sheet")
  const films = inputs.filter((i) => i.kind === "film")
  if (subtitleFiles.length !== 2 || sheets.length > 2 || films.length > 1) return null
  const pair = subtitleFiles as [EpisodeInput, EpisodeInput]
  const canBeCues = pair.filter((i) => roleOptions(i).includes("cues"))
  if (canBeCues.length === 0) return null
  const cues = canBeCues.length === 1 ? canBeCues[0]! : guessCueFile(pair)
  const subs = pair.find((i) => i !== cues)!
  if (!subs.subtitleCues) return null
  const readable = sheets.filter((s) => s.sheetRows)
  const saysDubbing = everyCueHasSpeaker(cues.heardCues) || CUE_FILE_NAME.test(cues.name) || readable.length > 0
  if (!saysDubbing) return null

  const roles = new Map<string, EpisodeRole>()
  roles.set(cues.key, "cues")
  roles.set(subs.key, "subtitles")
  for (const s of sheets) if (!s.sheetRows) roles.set(s.key, "none")
  const sides = readable.map((s) => ({ sheet: s, ...sheetSide(s, subs, cues) }))
  if (sides.length === 2 && sides[0]!.role === sides[1]!.role) {
    // Each role is one file's: the sheet that fits the side more surely keeps
    // it, the other takes the other side.
    const [keep, give] = sides[0]!.margin >= sides[1]!.margin ? [sides[0]!, sides[1]!] : [sides[1]!, sides[0]!]
    give.role = keep.role === "sheet" ? "cueSheet" : "sheet"
  }
  for (const s of sides) roles.set(s.sheet.key, s.role)
  if (films[0]) roles.set(films[0].key, "film")
  return roles
}

/**
 * Give a file a new role from its menu. Each role is held by one file, so the
 * file that held it before takes this file's old role when it can, else is
 * left out. Swapping the two VTTs swaps the two sheets' roles with them: a
 * sheet keyed to the file that was the subtitles is keyed to it still. Returns
 * a new map.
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
  let swappedFiles = false
  for (const other of inputs) {
    if (other.key === key || roles.get(other.key) !== role) continue
    const taken = roleOptions(other).includes(before) ? before : "none"
    next.set(other.key, taken)
    if ((role === "subtitles" && taken === "cues") || (role === "cues" && taken === "subtitles")) swappedFiles = true
  }
  if (swappedFiles) {
    for (const other of inputs) {
      const held = roles.get(other.key)
      if (held === "sheet") next.set(other.key, "cueSheet")
      else if (held === "cueSheet") next.set(other.key, "sheet")
    }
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

/** A character's name as both sheets are compared: case, spacing and a
 *  trailing full stop aside (101's subtitle sheet writes "ANDREW.", its audio
 *  sheet "ANDREW"). */
export function characterKey(name: string): string {
  return name.replace(/\s+/g, " ").trim().replace(/\s*\.+$/, "").toUpperCase()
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
  /** A spreadsheet; null when it has no character column (not used). */
  sheet?: { rows: number; characters: number; hasCamera: boolean } | null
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
      if (!input.sheetRows) return { sheet: null }
      const rows = input.sheetRows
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
  /** The Dub's own character sheet: the cue file's speaker tags (not a file),
   *  or a dropped sheet keyed to the heard lines. Null when there is neither.
   *  A dropped sheet whose rows don't all find a heard line is not used
   *  (`fits` false), the same refusal the subtitle sheet has. */
  dubSheet:
    | { from: "speakers"; fromFileName: string; characters: number }
    | { from: "sheet"; key: string; fileName: string; characters: number; hasCamera: boolean; fits: boolean; unmatchedRows: number }
    | null
  /** Where the Dub's characters come from: its own sheet (speakers or a
   *  dropped sheet), else the subtitle sheet through the links (rule 82.E),
   *  else nowhere yet. */
  characters: "speakers" | "dubSheet" | "links" | "none"
  /** Heard line id → its character (and camera) from a dropped Dub sheet that
   *  fits; empty otherwise. */
  dubCharacters: ReadonlyMap<string, { castName: string; cameraState?: CameraState }>
  film: { key: string; fileName: string; durationSec: number | null; url?: string } | null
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
  /** D8: the cue file's speaker tags are left out (not the Dub's sheet). */
  speakersLeftOut: boolean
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

/** The cue file's lines with no speaker tags (D8: its speakers left out). */
export function withoutSpeakers(cues: readonly TranslatableString[]): TranslatableString[] {
  return cues.map((c) => {
    if (c.speaker === undefined) return c
    const rest = { ...c }
    delete rest.speaker
    return rest
  })
}

/** "https://cdn.thechosen.media/videos/abc/master.m3u8" →
 *  "cdn.thechosen.media/…/master.m3u8": a film link as its row names it. */
export function filmLinkName(url: string): string {
  try {
    const u = new URL(url)
    const parts = u.pathname.split("/").filter(Boolean)
    const last = parts.at(-1) ?? ""
    return parts.length > 1 ? `${u.host}/…/${last}` : `${u.host}${u.pathname === "/" ? "" : u.pathname}`
  } catch {
    return url
  }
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
  /** COMEANDSEE batch 2 (D8): the cue file's speaker tags are left out as
   *  the Dub's character sheet (its row's menu set to "Leave out"). */
  options: { ignoreSpeakers?: boolean } = {},
): EpisodePlan | null {
  const holding = (role: EpisodeRole) => inputs.find((i) => roles.get(i.key) === role)
  const subs = holding("subtitles")
  const cueFile = holding("cues")
  if (!subs?.subtitleCues || !cueFile?.heardCues) return null
  const sheetInput = holding("sheet")
  const cueSheetInput = holding("cueSheet")
  const filmInput = holding("film")

  const subtitleCues = subs.subtitleCues
  const cueLines = options.ignoreSpeakers ? withoutSpeakers(cueFile.heardCues) : cueFile.heardCues

  // A Dub sheet is keyed to the heard lines by their words (101's sheet is a
  // mirror of its cue file), on the cues as the file wrote them.
  let dubSheet: EpisodePlan["dubSheet"] = null
  const dubCharacters = new Map<string, { castName: string; cameraState?: CameraState }>()
  if (cueSheetInput?.sheetRows) {
    const fit = planAudioCharacterAssignments({ rows: cueSheetInput.sheetRows, cues: asLinkable(cueLines, "") })
    const fits = fit.unmatchedRows.length === 0 && fit.assignments.length > 0
    if (fits) {
      for (const a of fit.assignments) {
        const cue = cueLines[Number(a.cellId)]
        if (cue) dubCharacters.set(cue.id, { castName: a.castName, ...(a.cameraState ? { cameraState: a.cameraState } : {}) })
      }
    }
    dubSheet = {
      from: "sheet",
      key: cueSheetInput.key,
      fileName: cueSheetInput.name,
      characters: fit.distinctCharacters,
      hasCamera: Boolean(cueSheetInput.sheetHasCamera),
      fits,
      unmatchedRows: fit.unmatchedRows.length,
    }
  }
  // The sheet's names stand where it has one; the cue file's speaker tags
  // elsewhere.
  const ownCues = dubCharacters.size > 0
    ? cueLines.map((c) => {
        const named = dubCharacters.get(c.id)
        return named ? { ...c, speaker: named.castName } : c
      })
    : cueLines

  const timebase = timebaseFor(ownCues, subtitleCues)
  const heardCues = timebase ? scaleCueTimes(ownCues, timebase.scale) : [...ownCues]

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

  if (!dubSheet && linesBySpeaker.size > 0) {
    dubSheet = { from: "speakers", fromFileName: cueFile.name, characters: linesBySpeaker.size }
  }
  const dubHasOwn = linesBySpeaker.size > 0
  const characters: EpisodePlan["characters"] = dubHasOwn
    ? (dubCharacters.size > 0 ? "dubSheet" : "speakers")
    : sheet ? "links" : "none"
  const dubHasCamera = dubSheet?.from === "sheet" && dubSheet.fits && dubSheet.hasCamera

  const episodeName = episodeNameFrom(subs.name)
  return {
    episodeName,
    subtitlesName: subtitlesFileName(episodeName),
    dubName: dubEpisodeFileName(episodeName),
    subtitles: { key: subs.key, fileName: subs.name, lines: subtitleCues.length, ...span(subtitleCues) },
    cues: { key: cueFile.key, fileName: cueFile.name, lines: heardCues.length },
    sheet,
    dubSheet,
    characters,
    dubCharacters,
    film: filmInput
      ? { key: filmInput.key, fileName: filmInput.name, durationSec: filmInput.durationSec ?? null, ...(filmInput.url ? { url: filmInput.url } : {}) }
      : null,
    lineUp: { matched, unmatched: heardCues.length - matched },
    dubOnly,
    // A VTT cue file never carries a camera; a Dub sheet may.
    dubTakesCamera: Boolean(sheet?.hasCamera) && !dubHasCamera,
    timebase,
    heardCues,
    speakersLeftOut: Boolean(options.ignoreSpeakers),
  }
}
