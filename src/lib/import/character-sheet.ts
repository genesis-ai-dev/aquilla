// The character spreadsheet: reading it, and keying it to a file's cells.
// (AQU-646 stage 6, 2026-08-15)
//
// The Chosen ships a third file per episode alongside the subtitle and audio
// VTTs: an XLSX with one row per subtitle line, carrying who says it and
// whether the camera is on them. Camera state is what makes a line lip-sync
// critical, so it is worth as much as the name.
//
// THIS FILE IS ONLY THE KEYING. Everything downstream already exists —
// `splitCastName` pulls "JESUS.  (On)" apart, `emitCastAssign` writes the name
// AND the camera state, `EditorTable`'s cast gutter and `ExportDialog`'s voice
// filter both read `metadata.cast_name` directly. The earlier cast importer
// (the ImportDialog's "Cell labels / cast" panel, removed 2026-09-01) could not
// take a FOREIGN sheet: it round-tripped a template we generated, keyed by our
// own cell refs. The client's sheet is keyed by timestamp. That difference is
// this module.
//
// THE REFUSAL IS DIRECTIONAL, AND THAT IS THE WHOLE SAFETY STORY. A cell with
// no row is fine and silent — a line nobody wrote a character for. A ROW with
// no cell is not: it means the sheet is not this episode's, and going ahead
// would assign hundreds of characters to lines they do not belong to, silently
// and with nothing on screen to say so. Row-count equality is deliberately NOT
// the test: it refuses a perfectly good file the moment anything legitimately
// differs, and it would still pass a sheet that had drifted by one.
//
// Matching by timestamp is safe HERE in a way it would not be in general,
// because these text cells never move: the source-subtitles lane is frozen for
// imported VTTs (only user-added lines are draggable) and adding lines is off
// by default. If that ever stops being true, this needs revisiting.

import { splitCastName } from "@/lib/parsers/spreadsheet"
import type { CameraState } from "@/lib/sync/cells-read-types"
import { parseTimestampRange } from "@/lib/video/vtt-generator"
import {
  FRAME_RATES,
  couldBeFramesAsHundredths,
  frameRateFor,
  framesAsHundredthsToTimecode,
  parseTimecode,
  timecodeToSeconds,
  type FrameRateLabel,
  type Timecode,
} from "@/lib/parsers/frame-timecode"
import { alignPairs, normalizeCueText } from "./cue-reconcile"

// Re-exported rather than redeclared: this file used to carry its own copy of
// the union, which meant widening it for `group` (2026-08-20) would have left
// the import path three values behind the rest of the app.
export type { CameraState }

/**
 * How close a row's timestamp must be to a cell's start to be the same line.
 *
 * 25ms. Subtitle cues in these files sit at least two frames apart (~83ms at
 * 23.976fps), so this is comfortably inside the gap between neighbours while
 * still absorbing the rounding between the sheet's `HH:MM:SS.mmm` text and the
 * cell's integer `start_ms`.
 */
export const MATCH_TOLERANCE_MS = 25

export interface CharacterSheetColumns {
  /** The character/voice name. Required — without it there is nothing to do. */
  character: number
  /** Dedicated camera column, when the sheet has one. */
  camera: number | null
  /** A plain start timestamp (`00:00:22.940`). */
  start: number | null
  /** A full range (`00:00:22.940 --> 00:00:24.441`), used when there is no
   *  separate start column. */
  range: number | null
  /** The line's own words, when the sheet carries them. The AUDIO character
   *  sheet does, under "Translation", and that column is what lets its rows be
   *  matched to cues by wording instead of by timestamp — see
   *  `audio-character-sheet.ts`. Null on the subtitle sheet, which has none. */
  text: number | null
  /**
   * The client's OWN line numbering, when the sheet carries it.
   *
   * Her audio sheet does, under `Line #`, and it is production numbering
   * rather than a row count: episode 101 runs 10 to 710 across 548 rows, with
   * 86 gaps where lines were cut. Nothing about it is derivable, so an export
   * that does not store it renumbers every line in the file — which is what
   * Sam found in the first real corrected workbook (2026-08-20).
   *
   * Null on the subtitle sheet: its `ID` column is a contiguous 1..650, which
   * a positional counter already reproduces exactly (measured).
   */
  lineNumber: number | null
}

const HEADER_PATTERNS: { key: keyof CharacterSheetColumns; test: RegExp }[] = [
  { key: "character", test: /^(character|character label|character labels|cast|cast[_ ]?name|speaker|voice)$/i },
  { key: "camera", test: /^(camera|camera state|angle|on[/ ]off)$/i },
  { key: "start", test: /^(start|start[_ ]?time|begin|in)$/i },
  { key: "range", test: /^(timestamp|time[_ ]?stamp|timecode|range|cue)$/i },
  { key: "text", test: /^(translation|text|line|dialogue|dialog|source)$/i },
  // AFTER `text` on purpose. That pattern is anchored `^line$`, so the two
  // cannot both match one header — but a sheet headed plainly `Line` should
  // keep meaning the words, which is what it has always meant here.
  { key: "lineNumber", test: /^(line\s*#|line\s*(no\.?|num(ber)?)|#)$/i },
]

/**
 * Guess the mapping from a header row. Null when there is no character column,
 * which is the one field nothing can be inferred without.
 *
 * A guess, not a decision — the panel shows it and lets a person correct it,
 * which is what makes classifying by header safe enough. The 2026-08-12 plan
 * called for classifying by CONTENT SHAPE instead, and that is unnecessary
 * precisely because a human confirms.
 */
export function guessCharacterColumns(header: readonly string[]): CharacterSheetColumns | null {
  const found: Record<string, number> = {}
  header.forEach((raw, i) => {
    const name = (raw ?? "").trim()
    for (const { key, test } of HEADER_PATTERNS) {
      if (found[key] === undefined && test.test(name)) found[key] = i
    }
  })
  if (found.character === undefined) return null
  return {
    character: found.character,
    camera: found.camera ?? null,
    start: found.start ?? null,
    range: found.range ?? null,
    text: found.text ?? null,
    lineNumber: found.lineNumber ?? null,
  }
}

const CAMERA_WORDS: Record<string, CameraState> = {
  on: "on",
  off: "off",
  mixed: "mixed",
  // Its own state since 2026-08-20, not folded into `mixed` — the client's
  // sheets distinguish a group shot from a mixed one, and collapsing them here
  // meant a corrected workbook could never write `Group` back. Same change as
  // `splitCastName` makes for the embedded form.
  group: "group",
}

/** Seconds from `HH:MM:SS.mmm`, `MM:SS.mmm`, or a bare number. */
function parseClock(raw: string): number | undefined {
  const t = (raw ?? "").trim()
  if (!t) return undefined
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  const parts = t.split(":")
  if (parts.length < 2 || parts.length > 3) return undefined
  const nums = parts.map(Number)
  if (nums.some((n) => Number.isNaN(n))) return undefined
  return parts.length === 3
    ? nums[0] * 3600 + nums[1] * 60 + nums[2]
    : nums[0] * 60 + nums[1]
}

export interface CharacterRow {
  /** 1-based row in the sheet, header included — what an error message cites. */
  rowNumber: number
  /** The label as written, angle suffix and all. */
  raw: string
  /** `splitCastName`'s voice: the name with any trailing `(angle)` removed. */
  castName: string
  cameraState: CameraState | undefined
  /** The dedicated column and the embedded angle disagreed. Counted rather
   *  than resolved loudly — see `planCharacterAssignments`. */
  cameraDisagrees: boolean
  startSec: number | undefined
  /**
   * The start as video timecode (`00:01:03:05`), when that is how the sheet
   * wrote it. `startSec` stays undefined for these: timecode means nothing
   * without a frame rate, and the rate is settled against the file's own
   * lines in `planCharacterAssignments`, not guessed here. (AQU-2197)
   */
  startTimecode?: Timecode
  /** The line's own words when the sheet carries them; "" when it does not. */
  text: string
  /**
   * The client's own line number for this row, verbatim and untrimmed of
   * meaning — a string, because it is an identifier rather than a quantity and
   * a value like `10a` must survive. Undefined when the sheet has no such
   * column, or when this row's cell is blank.
   *
   * NOT `rowNumber`, which is this reader's own positional counter and exists
   * to be cited in an error message. They are different numbers on every row
   * of the real file.
   */
  lineNumber: string | undefined
}

/**
 * Read the data rows. Blank-character rows come back too, flagged by an empty
 * `castName`, so the caller can count them rather than lose them silently.
 */
export function readCharacterRows(
  rows: readonly (readonly string[])[],
  cols: CharacterSheetColumns,
  hasHeader = true,
): CharacterRow[] {
  const out: CharacterRow[] = []
  const body = hasHeader ? rows.slice(1) : rows
  const offset = hasHeader ? 2 : 1
  body.forEach((row, i) => {
    const raw = (row[cols.character] ?? "").trim()
    const { voice, cameraState: embedded } = splitCastName(raw)

    // THE DEDICATED COLUMN WINS. Both carry the same vocabulary and on episode
    // 101 they never disagree — but a column is more likely to be maintained
    // than a suffix inside a display string, and the disagreement count below
    // is how a future file tells us if that stops being true.
    const columnRaw = cols.camera == null ? "" : (row[cols.camera] ?? "").trim().toLowerCase()
    const fromColumn = columnRaw ? (CAMERA_WORDS[columnRaw] ?? "mixed") : undefined
    const cameraState = fromColumn ?? embedded

    let startSec = cols.start == null ? undefined : parseClock(row[cols.start] ?? "")
    if (startSec === undefined && cols.range != null) {
      startSec = parseTimestampRange(row[cols.range] ?? "")?.start
    }
    // AQU-2197: video timecode is kept as written; its frame rate is settled
    // against the file's lines when the rows are keyed.
    let startTimecode: Timecode | undefined
    if (startSec === undefined) {
      startTimecode =
        (cols.start == null ? undefined : parseTimecode(row[cols.start] ?? "")) ??
        (cols.range == null ? undefined : parseTimecode((row[cols.range] ?? "").split("-->")[0] ?? ""))
    }

    out.push({
      rowNumber: i + offset,
      raw,
      castName: voice,
      cameraState,
      cameraDisagrees: Boolean(fromColumn && embedded && fromColumn !== embedded),
      startSec,
      ...(startTimecode ? { startTimecode } : {}),
      text: cols.text == null ? "" : (row[cols.text] ?? "").trim(),
      lineNumber:
        cols.lineNumber == null ? undefined : (row[cols.lineNumber] ?? "").trim() || undefined,
    })
  })
  return out
}

/** The slice of a cell this needs. `CellSummary` and `CellData` both satisfy it. */
export interface KeyableCell {
  cellId?: string
  id?: string
  /** Seconds. */
  startTime?: number
  /** The line's own words. Lets a row the timestamps missed be matched by its
   *  wording instead, when the sheet carries the text too — see the word pass
   *  in `planCharacterAssignments`. */
  original?: string
}

export interface CharacterAssignment {
  cellId: string
  castName: string
  cameraState: CameraState | undefined
  rowNumber: number
  /** The client's own line number for this row, when her sheet had the column.
   *  Stored on the cell so an export can hand her numbering back. */
  lineNumber?: string
}

export interface CharacterAssignmentPlan {
  assignments: CharacterAssignment[]
  /** Rows with no character at all — the screen-text cards. Skipped, counted. */
  blankRows: number
  /** Rows whose timestamp matched no cell. NON-EMPTY MEANS REFUSE: the sheet
   *  is not this file's. Row numbers so the message can cite them. */
  unmatchedRows: number[]
  /** Cells no row covered. Fine and silent — reported for completeness only. */
  cellsWithoutRow: number
  /** Rows where the camera column and the embedded angle disagreed. */
  cameraDisagreements: number
  /** Rows the timestamp missed but POSITION recovered — see the second pass in
   *  `planCharacterAssignments`. Worth reporting: it means the sheet and the
   *  subtitles disagree slightly about where some lines start. */
  filledByPosition: number
  /** Rows the timestamp missed but their WORDS matched — see the word pass in
   *  `planCharacterAssignments`. Non-zero means the sheet's times and the
   *  file's disagree (or the sheet's times could not be read at all). */
  matchedByWords: number
  /** How many different people are in this episode. */
  distinctCharacters: number
  /**
   * What happened to rows whose times are video timecode (AQU-2197). `rows`
   * is how many there were; `frameRate` is the rate they were read at, or null
   * when no common rate lined them up with this file's lines — those rows were
   * then left to the word pass. Absent when the sheet has no timecode.
   */
  timecode?: { rows: number; frameRate: FrameRateLabel | null }
}

export interface PlanCharacterAssignmentsArgs {
  rows: readonly CharacterRow[]
  cells: readonly KeyableCell[]
  toleranceMs?: number
}

/** A row's timecode must line up with this share of the file's lines at a
 *  frame rate before the sheet's timecode is read at that rate. */
export const TIMECODE_MIN_SHARE = 0.5

/** How many rows land on a line of their own at these times, and how far off
 *  they are in total. `starts` is sorted, in ms. */
function lineUp(
  rows: readonly CharacterRow[],
  secondsByRow: ReadonlyMap<number, number>,
  starts: readonly number[],
  toleranceMs: number,
): { matches: number; errorMs: number } {
  const claimed = new Set<number>()
  let matches = 0
  let errorMs = 0
  for (const row of rows) {
    const want = Math.round(secondsByRow.get(row.rowNumber)! * 1000)
    // Find the first start within reach, then the nearest free one inside
    // the window.
    let lo = 0
    let hi = starts.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (starts[mid] < want - toleranceMs) lo = mid + 1
      else hi = mid
    }
    let best = -1
    let bestD = Infinity
    for (let i = lo; i < starts.length && starts[i] <= want + toleranceMs; i++) {
      if (claimed.has(i)) continue
      const d = Math.abs(starts[i] - want)
      if (d < bestD) { best = i; bestD = d }
    }
    if (best >= 0) {
      claimed.add(best)
      matches++
      errorMs += bestD
    }
  }
  return { matches, errorMs }
}

interface RateTrial {
  label: FrameRateLabel
  matches: number
  /** Total distance from each matched row to its line, in ms: the tiebreak. */
  errorMs: number
  secondsByRow: Map<number, number>
}

/**
 * Settle the frame rate of a sheet's timecode against the file's own lines.
 * (AQU-2197.)
 *
 * Timecode needs a rate, and the rates differ by more than the match
 * tolerance within a minute: 24 against 23.976 drifts 0.1%, which is 60 ms a
 * minute and about 3.6 s an hour. So each common rate is tried, every row read
 * at it and keyed to the nearest free line within tolerance, and the rate that
 * lines up the most rows wins. A row whose frame a rate never reaches (frame 24
 * at 24 fps) counts against that rate as a row that found no line; it does not
 * rule the rate out, or one odd row would. The winner is used only when it lines up at least half the
 * timecode rows; otherwise the times are not this file's clock at any rate (the
 * file may have been re-timed, or converted wrongly), and the rows are left for
 * the word pass to place, as before.
 */
function settleTimecodeRate(
  rows: readonly CharacterRow[],
  starts: readonly number[],
  toleranceMs: number,
): { rate: FrameRateLabel | null; seconds: Map<number, number>; rows: number; matches: number } {
  const tcRows = rows.filter((r) => r.castName !== "" && r.startSec === undefined && r.startTimecode)
  if (tcRows.length === 0) return { rate: null, seconds: new Map(), rows: 0, matches: 0 }
  const trials: RateTrial[] = []
  for (const rate of FRAME_RATES) {
    const secondsByRow = new Map<number, number>()
    for (const row of tcRows) {
      const sec = timecodeToSeconds(row.startTimecode!, rate)
      if (sec !== undefined) secondsByRow.set(row.rowNumber, sec)
    }
    const readable = tcRows.filter((r) => secondsByRow.has(r.rowNumber))
    const { matches, errorMs } = lineUp(readable, secondsByRow, starts, toleranceMs)
    trials.push({ label: rate.label, matches, errorMs, secondsByRow })
  }
  trials.sort((a, b) => b.matches - a.matches || a.errorMs - b.errorMs)
  const winner = trials[0]
  if (!winner || winner.matches === 0 || winner.matches < Math.ceil(tcRows.length * TIMECODE_MIN_SHARE)) {
    return { rate: null, seconds: new Map(), rows: tcRows.length, matches: 0 }
  }
  return { rate: winner.label, seconds: winner.secondsByRow, rows: tcRows.length, matches: winner.matches }
}

/**
 * Give every row whose time depends on a frame rate its seconds, at the rate
 * that lines the sheet up with the file: rows written as timecode (AQU-2197),
 * and rows whose clock times are frame numbers written as hundredths,
 * `00:00:51.210` for frame 21. (The Chosen 603-605, 2026-12-22.)
 *
 * The second kind comes from the same tool as subtitle files with the same
 * mistake. The subtitle import corrects its half, and the sheet then no longer
 * fitted the file and was refused. Such times also read as ordinary clock
 * times, so they change only when most of the sheet's times have that shape
 * and a frame rate lines up more of them than reading them as written: a file
 * whose times were kept as written still matches the sheet as written.
 */
export function settleRowTimes(
  given: readonly CharacterRow[],
  lineStartsMs: readonly number[],
  toleranceMs: number = MATCH_TOLERANCE_MS,
  /** The lines' words, where known: they settle a time that fits both ways. */
  lines: readonly { startMs: number; text: string }[] = [],
): { rows: readonly CharacterRow[]; timecode?: { rows: number; frameRate: FrameRateLabel | null } } {
  const starts = [...lineStartsMs].sort((a, b) => a - b)
  const tc = settleTimecodeRate(given, starts, toleranceMs)
  const tcRate = tc.rate ? frameRateFor(tc.rate) : null
  // Rows with no character get their time too: it is what keeps them, and the
  // rows beside them, on their own lines.
  const rows = tcRate
    ? given.map((r) => (r.startSec === undefined && r.startTimecode
      ? { ...r, startSec: timecodeToSeconds(r.startTimecode, tcRate) }
      : r))
    : given
  const timecode = tc.rows > 0 ? { timecode: { rows: tc.rows, frameRate: tc.rate } } : {}

  const clock = given.filter((r) => r.castName !== "" && r.startSec !== undefined)
  const framed = clock.filter((r) => couldBeFramesAsHundredths(r.startSec!))
  if (framed.length === 0 || framed.length * 2 < clock.length) return { rows, ...timecode }
  const asWritten = lineUp(framed, new Map(framed.map((r) => [r.rowNumber, r.startSec!])), starts, toleranceMs)
  const asFrames = settleTimecodeRate(
    framed.map((r) => ({ ...r, startSec: undefined, startTimecode: framesAsHundredthsToTimecode(r.startSec!) })),
    starts,
    toleranceMs,
  )
  if (!asFrames.rate || asFrames.matches <= asWritten.matches) return { rows, ...timecode }
  const rate = frameRateFor(asFrames.rate)
  const saysIt = (sec: number, text: string) => {
    const words = normalizeCueText(text)
    return words !== "" && lines.some((l) => Math.abs(l.startMs - Math.round(sec * 1000)) <= toleranceMs && normalizeCueText(l.text) === words)
  }
  const hasLine = (sec: number) => starts.some((s) => Math.abs(s - Math.round(sec * 1000)) <= toleranceMs)
  return {
    // By `given`: a row already settled from timecode is not one of these. A
    // row with no character is converted too, for the audio sheet's order.
    rows: rows.map((r, i) => {
      const t = given[i].startSec
      if (t === undefined || !couldBeFramesAsHundredths(t)) return r
      const sec = timecodeToSeconds(framesAsHundredthsToTimecode(t), rate)
      // A time someone already corrected by hand can end in .250 or .200 and
      // look like the rest. It fits a line as written and not as a frame.
      if (sec === undefined || (!hasLine(sec) && hasLine(t))) return r
      // When it fits a line both ways, the one with its own words is right.
      if (saysIt(t, r.text) && !saysIt(sec, r.text)) return r
      return { ...r, startSec: sec }
    }),
    timecode: { rows: tc.rows + asFrames.rows, frameRate: asFrames.rate },
  }
}

/**
 * Key the sheet's rows onto the file's cells by timestamp. Pure; no I/O.
 *
 * Nearest-within-tolerance rather than first-within-tolerance, so a row sitting
 * between two cells goes to the closer one instead of whichever the loop met
 * first. A cell is claimed once — two rows cannot both take it.
 */
export function planCharacterAssignments({
  rows: sheetRows,
  cells,
  toleranceMs = MATCH_TOLERANCE_MS,
}: PlanCharacterAssignmentsArgs): CharacterAssignmentPlan {
  const timed = cells
    .map((c) => ({
      id: c.cellId ?? c.id ?? "",
      startMs: Math.round((c.startTime ?? NaN) * 1000),
      text: c.original ?? "",
    }))
    .filter((c) => c.id !== "" && Number.isFinite(c.startMs))
    .sort((a, b) => a.startMs - b.startMs)

  // AQU-2197: rows written in video timecode get their seconds here, at the
  // frame rate that lines them up with this file — or stay without a time,
  // for the word pass, when no rate does.
  const { rows, timecode } = settleRowTimes(sheetRows, timed.map((c) => c.startMs), toleranceMs, timed)

  const assignments: CharacterAssignment[] = []
  const unmatchedRows: number[] = []
  const claimed = new Set<string>()
  let blankRows = 0
  let cameraDisagreements = 0

  /** The free line this close to a row that is most likely the row's: one with
   *  its own words first, then the nearest. */
  const nearestFree = (startSec: number, text: string, allowed: (cell: { startMs: number; text: string }) => boolean = () => true) => {
    const wantMs = Math.round(startSec * 1000)
    const words = normalizeCueText(text)
    let best: { id: string; d: number; sameWords: boolean } | null = null
    let choices = 0
    for (const cell of timed) {
      if (claimed.has(cell.id)) continue
      const d = Math.abs(cell.startMs - wantMs)
      if (d > toleranceMs || !allowed(cell)) continue
      choices++
      const sameWords = words !== "" && normalizeCueText(cell.text) === words
      if (!best || (sameWords === best.sameWords ? d < best.d : sameWords)) best = { id: cell.id, d, sameWords }
    }
    return best && { ...(best as { id: string; d: number; sameWords: boolean }), choices }
  }

  /** Lines at this moment that named rows still to come will want. */
  const wantedLater = (from: number, startSec: number) =>
    rows.slice(from + 1).filter((r) =>
      r.castName !== "" && r.startSec !== undefined && Math.abs(r.startSec - startSec) * 1000 <= toleranceMs)

  const waitingBlanks: CharacterRow[] = []
  for (const [index, row] of rows.entries()) {
    if (row.cameraDisagrees) cameraDisagreements++
    // A row with no character has nothing to assign, and is not a failure.
    // Counted so the report can say so. It still holds its own line, so the
    // next row's character cannot land there: two people can start speaking at
    // the same moment (The Chosen 606, 2026-12-22). A named row always comes
    // first: this one holds a line now only when there are more lines at that
    // moment than named rows still to come want, by the words where it has
    // some. Screen text may have no line in the file at all.
    if (row.castName === "") {
      blankRows++
      if (row.startSec === undefined) { waitingBlanks.push(row); continue }
      const words = normalizeCueText(row.text)
      const rivals = wantedLater(index, row.startSec).map((r) => normalizeCueText(r.text))
      const own = words !== ""
        ? nearestFree(row.startSec, row.text, (c) => normalizeCueText(c.text) === words)
        : nearestFree(row.startSec, "", (c) => c.text === "" || !rivals.includes(normalizeCueText(c.text)))
      const spare = words !== ""
        ? own && own.choices > rivals.filter((r) => r === words).length
        : own && (nearestFree(row.startSec, "")?.choices ?? 0) > Math.max(1, rivals.length)
      if (own && spare) claimed.add(own.id)
      else waitingBlanks.push(row)
      continue
    }
    if (row.startSec === undefined) {
      unmatchedRows.push(row.rowNumber)
      continue
    }
    const best = nearestFree(row.startSec, row.text)
    if (!best) {
      unmatchedRows.push(row.rowNumber)
      continue
    }
    claimed.add(best.id)
    assignments.push({
      cellId: best.id,
      castName: row.castName,
      cameraState: row.cameraState,
      rowNumber: row.rowNumber,
      ...(row.lineNumber ? { lineNumber: row.lineNumber } : {}),
    })
  }

  // Every named row has had its pick by time. A line still free where a row
  // with no character stands is that row's, so the passes below cannot give it
  // to a neighbour. Not when the words say otherwise.
  const missed = new Set(unmatchedRows)
  const missedWords = new Set(rows.filter((r) => missed.has(r.rowNumber)).map((r) => normalizeCueText(r.text)).filter(Boolean))
  const homelessBlanks = waitingBlanks.filter((row) => {
    if (row.startSec === undefined) return true
    const words = normalizeCueText(row.text)
    const own = nearestFree(row.startSec, row.text, (c) => {
      const line = normalizeCueText(c.text)
      return line === "" || (words === "" ? !missedWords.has(line) : line === words)
    })
    if (own) claimed.add(own.id)
    return !own
  })

  // ── Word pass: rows whose TIME missed, matched by their WORDS. (AQU-2193,
  // 2026-10-26, from Come and See's re-delivered episode 101.)
  //
  // Their new sheet writes its times as video timecode, `00:01:03:05` — hours,
  // minutes, seconds and a FRAME — which `parseClock` cannot read (AQU-2197
  // now reads it, when a frame rate lines it up with the file), so every
  // row came back unmatched and the whole sheet was refused, though its
  // `Translation` column matched the file's 548 lines word for word. When the
  // sheet carries the line's own words and the cells carry theirs, those
  // words are better evidence than a clock anyway: the same order-preserving
  // alignment the audio sheet uses (`alignPairs`), over only the rows the
  // timestamps left and the cells nobody claimed. Identical wording only, so
  // nothing here is a guess; a wrong-episode sheet still matches almost
  // nothing, and its unmatched rows still refuse it.
  let matchedByWords = 0
  if (unmatchedRows.length > 0 && rows.some((r) => r.text !== "") && timed.some((c) => c.text !== "")) {
    const waiting = new Set(unmatchedRows)
    // A row with no character lines up too, and keeps its line for itself.
    const blanks = new Set(homelessBlanks.filter((r) => r.text !== "").map((r) => r.rowNumber))
    const wanting = rows.filter((r) => waiting.has(r.rowNumber) || blanks.has(r.rowNumber))
    const free = timed.filter((c) => !claimed.has(c.id))
    // An empty line never matches anything, including another empty line.
    const rowKeys = wanting.map((r, i) => normalizeCueText(r.text) || `\u0000row${i}`)
    const cellKeys = free.map((c, j) => normalizeCueText(c.text) || `\u0001cell${j}`)
    const pairs = alignPairs(
      rowKeys,
      cellKeys,
      wanting.map((r) => (r.startSec === undefined ? 0 : Math.round(r.startSec * 1000))),
      free.map((c) => c.startMs),
    )
    for (const [ri, ci] of pairs) {
      const row = wanting[ri]
      const cell = free[ci]
      claimed.add(cell.id)
      if (row.castName === "") continue
      waiting.delete(row.rowNumber)
      assignments.push({
        cellId: cell.id,
        castName: row.castName,
        cameraState: row.cameraState,
        rowNumber: row.rowNumber,
        ...(row.lineNumber ? { lineNumber: row.lineNumber } : {}),
      })
      matchedByWords++
    }
    const left = unmatchedRows.filter((n) => waiting.has(n))
    unmatchedRows.length = 0
    unmatchedRows.push(...left)
  }

  // ── Second pass: recover rows that DRIFTED but are pinned by their
  // neighbours. (2026-08-15, from Sam's real import.)
  //
  // Episode 101's sheet has two rows sitting exactly 84ms after the cell they
  // belong to — two frames at 23.976fps, i.e. the minimum gap between adjacent
  // cues. Widening the tolerance is the WRONG fix for that: 84ms IS the
  // neighbour gap, so a window that reaches it can also reach the wrong line.
  //
  // Position settles it instead, with the same reasoning the cue linker uses.
  // Both lists are in time order, so if the rows either side of an unmatched
  // one took cells N and N+2, the cell at N+1 is the only thing it can be.
  // Requiring EXACTLY one free cell in the gap is what keeps this honest —
  // two candidates is a guess, and a wrong-episode sheet matches nothing at
  // all, so nothing brackets anything and this pass cannot rescue it.
  let filledByPosition = 0
  if (unmatchedRows.length > 0 && assignments.length > 0) {
    const cellIndex = new Map(timed.map((c, i) => [c.id, i]))
    const rowOrder = rows.filter((r) => r.castName !== "")
    const takenIndexFor = new Map(assignments.map((a) => [a.rowNumber, cellIndex.get(a.cellId)!]))
    const stillUnmatched: number[] = []

    for (const rowNumber of unmatchedRows) {
      const at = rowOrder.findIndex((r) => r.rowNumber === rowNumber)
      let before: number | undefined
      let after: number | undefined
      for (let i = at - 1; i >= 0; i--) {
        const t = takenIndexFor.get(rowOrder[i].rowNumber)
        if (t !== undefined) { before = t; break }
      }
      for (let i = at + 1; i < rowOrder.length; i++) {
        const t = takenIndexFor.get(rowOrder[i].rowNumber)
        if (t !== undefined) { after = t; break }
      }
      if (before === undefined || after === undefined) { stillUnmatched.push(rowNumber); continue }

      const free: number[] = []
      for (let i = before + 1; i < after; i++) if (!claimed.has(timed[i].id)) free.push(i)
      if (free.length !== 1) { stillUnmatched.push(rowNumber); continue }

      const row = rows.find((r) => r.rowNumber === rowNumber)!
      const cell = timed[free[0]]
      claimed.add(cell.id)
      takenIndexFor.set(rowNumber, free[0])
      assignments.push({
        cellId: cell.id,
        castName: row.castName,
        cameraState: row.cameraState,
        rowNumber,
        ...(row.lineNumber ? { lineNumber: row.lineNumber } : {}),
      })
      filledByPosition++
    }
    unmatchedRows.length = 0
    unmatchedRows.push(...stillUnmatched)
  }

  assignments.sort((a, b) => a.rowNumber - b.rowNumber)

  return {
    assignments,
    blankRows,
    unmatchedRows,
    cellsWithoutRow: timed.length - claimed.size,
    cameraDisagreements,
    filledByPosition,
    matchedByWords,
    distinctCharacters: new Set(assignments.map((a) => a.castName)).size,
    ...(timecode ? { timecode } : {}),
  }
}
