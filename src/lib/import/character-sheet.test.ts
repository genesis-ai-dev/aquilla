// Reading the character spreadsheet and keying it to a file's cells.
// (AQU-646 stage 6)
//
// The assertion that matters most is a refusal. A wrong keying assigns hundreds
// of characters to lines they do not belong to, silently, with nothing on
// screen to say so — so the direction of the check is the whole safety story:
// a CELL with no row is fine, a ROW with no cell means the sheet is not this
// episode's and the import must stop.
//
// The last block runs against the REAL episode-101 workbook and pins the shape
// measured from it; it skips itself when the file isn't on the machine.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, it, expect } from "vitest"

import {
  guessCharacterColumns,
  readCharacterRows,
  planCharacterAssignments,
  MATCH_TOLERANCE_MS,
  type CharacterSheetColumns,
  type CharacterRow,
} from "./character-sheet"
import { parseXlsxToSheets } from "@/lib/parsers/spreadsheet"

const HEADER = ["ID", "Source", "endTime", "startTime", "timeStamp", "Character Label", "VTT_closest", "Camera"]
// `text` is null: the subtitle sheet carries no copy of the line. Only the
// AUDIO sheet does, which is what lets that one match by wording.
const COLS: CharacterSheetColumns = {
  character: 5,
  camera: 7,
  start: 3,
  range: 4,
  text: null,
  // Her subtitle sheet's `ID` is a contiguous 1..650 (measured), so a
  // positional counter already reproduces it — nothing to store.
  lineNumber: null,
}

const row = (start: string, character: string, camera = ""): string[] => [
  "1", "text", "", start, `${start} --> 00:00:00.000`, character, "", camera,
]

const cell = (id: string, startTime: number) => ({ cellId: id, startTime })

describe("guessCharacterColumns", () => {
  it("finds the real workbook's columns from its headers", () => {
    // `text` finds "Source" — this sheet's copy of the line. Unused here (it
    // keys on timestamps) but the same guesser serves the AUDIO sheet, which
    // matches on wording and needs it.
    expect(guessCharacterColumns(HEADER)).toEqual({
      character: 5, camera: 7, start: 3, range: 4, text: 1,
      // Her subtitle sheet's first column is `ID`, not `Line #` — and it runs a
      // contiguous 1..650 (measured), which our own counter reproduces exactly.
      // Nothing to detect, nothing to store.
      lineNumber: null,
    })
  })

  it("refuses when there is no character column — nothing else can be inferred", () => {
    expect(guessCharacterColumns(["ID", "Source", "startTime"])).toBeNull()
  })

  it("tolerates the naming a different studio might use", () => {
    const g = guessCharacterColumns(["speaker", "in", "angle"])
    expect(g).toEqual({
      character: 0, camera: 2, start: 1, range: null, text: null, lineNumber: null,
    })
    // Singular is the exported header. Come and See's workbook uses the plural.
    for (const header of ["Character Label", "Character Labels"]) {
      expect(guessCharacterColumns(["ID", "Source", "startTime", header])?.character).toBe(3)
    }
  })
})

describe("reading rows", () => {
  it("splits the angle out of the label", () => {
    const [r] = readCharacterRows([HEADER, row("00:00:22.940", "JESUS.  (On)")], COLS)
    expect(r.castName).toBe("JESUS.")
    expect(r.cameraState).toBe("on")
  })

  it("lets the dedicated column win over the embedded angle", () => {
    const [r] = readCharacterRows([HEADER, row("00:00:22.940", "JESUS.  (On)", "Off")], COLS)
    expect(r.cameraState).toBe("off")
    expect(r.cameraDisagrees).toBe(true)
  })

  it("does not call it a disagreement when they agree", () => {
    const [r] = readCharacterRows([HEADER, row("00:00:22.940", "JESUS.  (On)", "On")], COLS)
    expect(r.cameraDisagrees).toBe(false)
  })

  it("keeps Group as Group rather than folding it into mixed", () => {
    // It folded until 2026-08-20. Her sheets use four camera words and a
    // corrected workbook has to be able to write all four back (AQU-646).
    const [r] = readCharacterRows([HEADER, row("00:00:22.940", "CROWD", "Group")], COLS)
    expect(r.cameraState).toBe("group")
  })

  it("reads her Line # column when the sheet has one", () => {
    const withLine: CharacterSheetColumns = { ...COLS, lineNumber: 0 }
    const r = row("00:00:22.940", "JESUS", "On")
    r[0] = "10"
    const [read] = readCharacterRows([HEADER, r], withLine)
    // Her number, and NOT `rowNumber` — that one is this reader's own
    // positional counter, cited in error messages. On the real file they
    // differ on every row.
    expect(read.lineNumber).toBe("10")
    expect(read.rowNumber).toBe(2)
  })

  it("leaves the line number undefined when the cell is blank", () => {
    const withLine: CharacterSheetColumns = { ...COLS, lineNumber: 0 }
    const r = row("00:00:22.940", "JESUS", "On")
    r[0] = "   "
    expect(readCharacterRows([HEADER, r], withLine)[0].lineNumber).toBeUndefined()
  })

  it("keeps a blank character as blank rather than inventing a name", () => {
    const [r] = readCharacterRows([HEADER, row("00:00:22.940", "", "Off")], COLS)
    expect(r.castName).toBe("")
  })

  it("falls back to the range column when there is no start column", () => {
    const rows = [HEADER, row("00:00:22.940", "JESUS.")]
    const [r] = readCharacterRows(rows, { ...COLS, start: null })
    expect(r.startSec).toBeCloseTo(22.94, 3)
  })

  it("cites the sheet's own row numbers, header included", () => {
    const rows = [HEADER, row("00:00:01.000", "A"), row("00:00:02.000", "B")]
    expect(readCharacterRows(rows, COLS).map((r) => r.rowNumber)).toEqual([2, 3])
  })
})

describe("keying rows to cells", () => {
  const rows = readCharacterRows(
    [HEADER, row("00:00:10.000", "JESUS. (On)"), row("00:00:20.000", "MARY (Off)")],
    COLS,
  )

  it("assigns each row to the cell at its timestamp", () => {
    const p = planCharacterAssignments({ rows, cells: [cell("c1", 10), cell("c2", 20)] })
    expect(p.assignments).toEqual([
      { cellId: "c1", castName: "JESUS.", cameraState: "on", rowNumber: 2 },
      { cellId: "c2", castName: "MARY", cameraState: "off", rowNumber: 3 },
    ])
    expect(p.unmatchedRows).toEqual([])
  })

  it("absorbs millisecond rounding", () => {
    const p = planCharacterAssignments({ rows, cells: [cell("c1", 10.02), cell("c2", 19.98)] })
    expect(p.assignments).toHaveLength(2)
  })

  it("takes the NEAREST cell, not the first one within tolerance", () => {
    // Two cells inside the window: the closer one must win, or a row between
    // two lines lands on whichever the loop happened to reach first.
    const p = planCharacterAssignments({
      rows: readCharacterRows([HEADER, row("00:00:10.000", "JESUS.")], COLS),
      cells: [cell("far", 10.02), cell("near", 10.001)],
      toleranceMs: 50,
    })
    expect(p.assignments[0].cellId).toBe("near")
  })

  it("never gives one cell to two rows", () => {
    const p = planCharacterAssignments({
      rows: readCharacterRows(
        [HEADER, row("00:00:10.000", "JESUS."), row("00:00:10.010", "MARY")],
        COLS,
      ),
      cells: [cell("only", 10)],
    })
    expect(p.assignments).toHaveLength(1)
    expect(p.unmatchedRows).toHaveLength(1)
  })

  describe("the refusal is directional", () => {
    it("is SILENT about a cell no row covers", () => {
      // A line nobody wrote a character for. Normal, not a failure.
      const p = planCharacterAssignments({
        rows,
        cells: [cell("c1", 10), cell("c2", 20), cell("c3", 30)],
      })
      expect(p.unmatchedRows).toEqual([])
      expect(p.cellsWithoutRow).toBe(1)
    })

    it("REFUSES a row that matches no cell — the wrong-episode signal", () => {
      const p = planCharacterAssignments({ rows, cells: [cell("c1", 10)] })
      expect(p.unmatchedRows).toEqual([3])
      // ...and it names the sheet's row so the message can cite it.
      expect(p.assignments).toHaveLength(1)
    })

    it("refuses a whole mismatched sheet rather than assigning a lucky few", () => {
      const p = planCharacterAssignments({ rows, cells: [cell("x", 500), cell("y", 600)] })
      expect(p.assignments).toEqual([])
      expect(p.unmatchedRows).toEqual([2, 3])
    })

    it("does not use row COUNT as the test", () => {
      // Equal counts, both wrong. A count check would wave this through; and
      // it would refuse a good file the moment anything legitimately differed.
      const p = planCharacterAssignments({ rows, cells: [cell("x", 500), cell("y", 600)] })
      expect(rows).toHaveLength(2)
      expect(p.unmatchedRows).toHaveLength(2)
    })

    it("refuses a row whose timestamp will not parse", () => {
      const bad = readCharacterRows([HEADER, ["1", "t", "", "not a time", "", "JESUS.", "", ""]], COLS)
      const p = planCharacterAssignments({ rows: bad, cells: [cell("c1", 10)] })
      expect(p.unmatchedRows).toEqual([2])
    })
  })

  it("skips blank-character rows silently and counts them", () => {
    const withBlanks = readCharacterRows(
      [HEADER, row("00:00:10.000", ""), row("00:00:20.000", "MARY")],
      COLS,
    )
    const p = planCharacterAssignments({
      rows: withBlanks,
      cells: [cell("c1", 10), cell("c2", 20)],
    })
    expect(p.blankRows).toBe(1)
    expect(p.unmatchedRows).toEqual([])
    expect(p.assignments).toHaveLength(1)
  })

  describe("recovering a drifted row by position", () => {
    // From Sam's real import (2026-08-15): two of episode 101's rows sit
    // exactly 84ms after the cell they belong to — two frames at 23.976fps,
    // which is the minimum gap between adjacent cues. Widening the tolerance
    // would be the wrong fix, because 84ms IS the neighbour gap.
    const drifted = readCharacterRows(
      [
        HEADER,
        row("00:00:10.000", "A"),
        row("00:00:20.084", "B"), // 84ms late — misses cell c2 at 20.000
        row("00:00:30.000", "C"),
      ],
      COLS,
    )

    it("takes the one free cell its neighbours leave", () => {
      const p = planCharacterAssignments({
        rows: drifted,
        cells: [cell("c1", 10), cell("c2", 20), cell("c3", 30)],
      })
      expect(p.unmatchedRows).toEqual([])
      expect(p.filledByPosition).toBe(1)
      expect(p.assignments.map((a) => a.cellId)).toEqual(["c1", "c2", "c3"])
    })

    it("keeps the assignments in sheet order after filling", () => {
      const p = planCharacterAssignments({
        rows: drifted,
        cells: [cell("c1", 10), cell("c2", 20), cell("c3", 30)],
      })
      expect(p.assignments.map((a) => a.rowNumber)).toEqual([2, 3, 4])
    })

    it("REFUSES rather than guessing when the gap holds two candidates", () => {
      // Two free cells is a guess, and a guess here puts a performance on the
      // wrong line.
      const p = planCharacterAssignments({
        rows: drifted,
        cells: [cell("c1", 10), cell("c2a", 20), cell("c2b", 25), cell("c3", 30)],
      })
      expect(p.filledByPosition).toBe(0)
      expect(p.unmatchedRows).toEqual([3])
    })

    it("cannot rescue a wrong-episode sheet, which is the point", () => {
      // Nothing matches, so nothing brackets anything and the second pass has
      // no neighbours to reason from. The refusal survives intact.
      const p = planCharacterAssignments({
        rows: drifted,
        cells: [cell("x", 500), cell("y", 600), cell("z", 700)],
      })
      expect(p.filledByPosition).toBe(0)
      expect(p.unmatchedRows).toEqual([2, 3, 4])
    })

    it("does not fill at the ends, where there is nothing on one side", () => {
      const ends = readCharacterRows(
        [HEADER, row("00:00:05.500", "First"), row("00:00:20.000", "B")],
        COLS,
      )
      const p = planCharacterAssignments({ rows: ends, cells: [cell("c1", 5), cell("c2", 20)] })
      expect(p.filledByPosition).toBe(0)
      expect(p.unmatchedRows).toEqual([2])
    })
  })

  it("counts the cast", () => {
    const p = planCharacterAssignments({ rows, cells: [cell("c1", 10), cell("c2", 20)] })
    expect(p.distinctCharacters).toBe(2)
  })

  it("keeps the tolerance well inside the gap between neighbouring cues", () => {
    // Two frames at 23.976fps is ~83ms; the tolerance must not reach a
    // neighbour or a row could land on the wrong line.
    expect(MATCH_TOLERANCE_MS).toBeLessThan(40)
  })
})

// ── AQU-2193: a sheet whose times are video timecode ─────────────────────
// Come and See re-delivered episode 101 (Oct 26) with the sheet's times as
// `HH:MM:SS:FF` timecode — a FRAME after the seconds — which the clock reader
// cannot parse, so every row was refused although its `Translation` column
// matched the file's lines word for word. The header and line shapes below are
// theirs; the file's cells carry their own words, as the editor's do.
describe("a sheet whose times are video timecode (AQU-2193)", () => {
  const TC_HEADER = ["Line #", "startTime", "endTime", "Character", "Translation", "Camera", "TC In (orig)", "TC Out (orig)"]
  const tcRow = (line: string, tc: string, who: string, words: string, camera = "ON") =>
    [line, tc, tc, who, words, camera, tc, tc]
  const cols = guessCharacterColumns(TC_HEADER)!
  const cells = [
    { id: "t1", startTime: 4.19, original: "COME AND SEE" },
    { id: "c1", startTime: 63.05, original: "Abba?" },
    { id: "c2", startTime: 66.15, original: "You should be sleeping, little one." },
    { id: "c3", startTime: 68.21, original: "Sit down." },
    { id: "c4", startTime: 70.05, original: "Sit down." },
    { id: "c5", startTime: 73.2, original: "No." },
  ]
  const rows = readCharacterRows(
    [
      TC_HEADER,
      tcRow("10", "00:01:03:05", "LITTLE MARY MAGDALENE\u00a0   (ON)", "Abba?"),
      tcRow("11", "00:01:06:15", "MARY MAGDALENE'S FATHER\u00a0   (ON)", "You should be sleeping, little one."),
      tcRow("13", "00:01:08:21", "MARY MAGDALENE'S FATHER\u00a0   (ON)", "Sit down."),
      tcRow("14", "00:01:10:05", "MARY MAGDALENE'S FATHER\u00a0   (ON)", "Sit down."),
      tcRow("16", "00:01:13:20", "LITTLE MARY MAGDALENE\u00a0   (OFF)", "No.", "OFF"),
    ],
    cols,
  )

  it("reads the timecode as no time at all", () => {
    expect(cols.text).toBe(4)
    expect(rows.every((r) => r.startSec === undefined)).toBe(true)
  })

  it("matches every row by its words instead of refusing the sheet", () => {
    const p = planCharacterAssignments({ rows, cells })
    expect(p.unmatchedRows).toEqual([])
    expect(p.matchedByWords).toBe(5)
    expect(p.assignments.map((a) => [a.rowNumber, a.cellId, a.lineNumber])).toEqual([
      [2, "c1", "10"],
      [3, "c2", "11"],
      // The two identical lines keep their order.
      [4, "c3", "13"],
      [5, "c4", "14"],
      [6, "c5", "16"],
    ])
    expect(p.assignments[4].cameraState).toBe("off")
    expect(p.cellsWithoutRow).toBe(1)
  })

  it("still refuses a sheet whose words are another episode's", () => {
    const other = readCharacterRows(
      [
        TC_HEADER,
        tcRow("10", "00:01:03:05", "JESUS (ON)", "Follow me."),
        tcRow("11", "00:01:06:15", "PETER (ON)", "Where are we going?"),
        tcRow("12", "00:01:08:21", "JESUS (ON)", "No."),
      ],
      cols,
    )
    const p = planCharacterAssignments({ rows: other, cells })
    // "No." exists in both, so it can match; the rest cannot, and those rows
    // are what refuses the sheet.
    expect(p.unmatchedRows).toEqual([2, 3])
  })

  it("leaves a sheet whose times already match exactly as it was", () => {
    const timed = readCharacterRows([HEADER, row("00:00:10.000", "JESUS. (On)")], COLS)
    const p = planCharacterAssignments({ rows: timed, cells: [{ id: "c1", startTime: 10, original: "Hello." }] })
    expect(p.assignments.map((a) => a.cellId)).toEqual(["c1"])
    expect(p.matchedByWords).toBe(0)
  })
})

// ── The real workbook ────────────────────────────────────────────────────
// Client source files live outside the repo so they are never committed.
const MEDIA = path.join(os.homedir(), "Code", "aquilla-app", "the-chosen-media", "101")
const XLSX = path.join(MEDIA, "101_split subs_characters.xlsx")
const VTT = path.join(MEDIA, "TheChosen_101_en_5&2.vtt")
const haveSamples = fs.existsSync(XLSX) && fs.existsSync(VTT)

const TS = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\.(\d{3})\s*-->/
function vttStarts(file: string): { cellId: string; startTime: number }[] {
  const out: { cellId: string; startTime: number }[] = []
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.trim().match(TS)
    if (!m) continue
    out.push({
      cellId: `cell-${out.length}`,
      startTime: (+(m[1] ?? 0)) * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000,
    })
  }
  return out
}

describe.skipIf(!haveSamples)("against The Chosen episode 101", () => {
  it("reads, keys and assigns the whole episode", async () => {
    const buf = fs.readFileSync(XLSX)
    const sheets = await parseXlsxToSheets(
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
    )
    const sheet = sheets[0]
    expect(sheet.rows).toHaveLength(651) // 650 data rows + header

    const cols = guessCharacterColumns(sheet.rows[0])!
    expect(cols).toEqual({
      character: 5, camera: 7, start: 3, range: 4, text: 1, lineNumber: null,
    })

    const rows = readCharacterRows(sheet.rows, cols)
    expect(rows).toHaveLength(650)

    const plan = planCharacterAssignments({ rows, cells: vttStarts(VTT) })

    // EVERY row keys onto a cell. This is the claim the whole feature rests on,
    // and it is luck rather than contract — which is why an unmatched row
    // refuses rather than warning.
    expect(plan.unmatchedRows).toEqual([])
    // The 13 screen-text cards carry no character.
    expect(plan.blankRows).toBe(13)
    // Against the RAW VTT everything matches on timestamp. The imported cells
    // are what drift (see the dialog test) — this file needs no filling.
    expect(plan.filledByPosition).toBe(0)
    expect(plan.assignments).toHaveLength(637)
    // The camera column and the embedded angle never disagree in this file.
    expect(plan.cameraDisagreements).toBe(0)
    // 41 distinct NAMES. The roadmap recorded "48 characters in ep101", which
    // counted raw labels — the same person appears as both "JESUS.  (On)" and
    // "JESUS.  (Off)", so splitting the angle collapses seven of them. 41 is
    // the number the cast gutter and the export voice filter actually see.
    expect(plan.distinctCharacters).toBe(41)
  })
})

// ── AQU-2197: the sheet's timecode read at the frame rate that lines it up ──
// The follow-up to AQU-2193. A timecode sheet now matches BY TIME when some
// common frame rate lines its rows up with the file's lines; the words are
// only the fallback. The file's cells here carry no words at all, so nothing
// below can be the word pass.
describe("a sheet whose times are video timecode, read at its frame rate (AQU-2197)", () => {
  const TC_HEADER = ["Line #", "startTime", "endTime", "Character", "Translation", "Camera", "TC In (orig)", "TC Out (orig)"]
  const cols = guessCharacterColumns(TC_HEADER)!
  const tcs = ["00:01:03:05", "00:01:06:15", "00:01:08:21", "00:01:10:05", "00:01:13:20", "00:02:40:11", "00:09:12:03"]
  const sheet = readCharacterRows(
    [TC_HEADER, ...tcs.map((tc, i) => [String(10 + i), tc, tc, `PERSON ${i} (ON)`, `Words ${i}`, "ON", tc, tc])],
    cols,
  )
  const seconds = (tc: string, fps: number, nominal: number) => {
    const [h, m, s, f] = tc.split(":").map(Number)
    return ((h * 3600 + m * 60 + s) * nominal + f) / fps
  }
  const cellsAt = (fps: number, nominal: number) =>
    tcs.map((tc, i) => ({ id: `c${i}`, startTime: seconds(tc, fps, nominal) }))

  it("keeps the timecode on the row until the rate is known", () => {
    expect(sheet[0].startSec).toBeUndefined()
    expect(sheet[0].startTimecode).toEqual({ hours: 0, minutes: 1, seconds: 3, frames: 5, dropFrame: false })
  })

  it("matches every row by time at 24 frames a second", () => {
    const p = planCharacterAssignments({ rows: sheet, cells: cellsAt(24, 24) })
    expect(p.timecode).toEqual({ rows: 7, frameRate: "24" })
    expect(p.unmatchedRows).toEqual([])
    expect(p.matchedByWords).toBe(0)
    expect(p.assignments.map((a) => a.cellId)).toEqual(["c0", "c1", "c2", "c3", "c4", "c5", "c6"])
  })

  it("tells 23.976 from 24 by the drift", () => {
    const p = planCharacterAssignments({ rows: sheet, cells: cellsAt(24000 / 1001, 24) })
    expect(p.timecode?.frameRate).toBe("23.976")
    expect(p.unmatchedRows).toEqual([])
  })

  it("rules out a rate the frames exceed", () => {
    const fast = readCharacterRows([TC_HEADER, ["1", "00:00:05:27", "", "A (ON)", "x", "ON", "", ""]], cols)
    const p = planCharacterAssignments({ rows: fast, cells: [{ id: "c", startTime: 5 + 27 / 30 }] })
    expect(p.timecode?.frameRate).toBe("30")
  })

  it("does not read the timecode against a file it doesn't fit, and still refuses without words", () => {
    // Their VTT as delivered: the frames written as hundredths. No rate lines
    // the rows up, and with no words to fall back on the sheet is refused.
    const broken = tcs.map((tc, i) => {
      const [h, m, s, f] = tc.split(":").map(Number)
      return { id: `c${i}`, startTime: h * 3600 + m * 60 + s + f / 100 }
    })
    const p = planCharacterAssignments({ rows: sheet, cells: broken })
    expect(p.timecode).toEqual({ rows: 7, frameRate: null })
    expect(p.assignments).toEqual([])
    expect(p.unmatchedRows).toHaveLength(7)
  })
})

describe("two lines that start at the same moment", () => {
  const both = [
    { id: "c1", startTime: 10, original: "We're back." },
    { id: "c2", startTime: 10, original: "Breathe." },
  ]
  const at10 = (over: Partial<CharacterRow>): CharacterRow =>
    ({ rowNumber: 2, castName: "", startSec: 10, text: "", ...over }) as CharacterRow

  it("gives the character to the line with the row's words when the other row has none", () => {
    const p = planCharacterAssignments({
      rows: [at10({ text: "We're back." }), at10({ rowNumber: 3, castName: "NATHANAEL", text: "Breathe." })],
      cells: both,
    })
    expect(p.assignments.map((a) => [a.cellId, a.castName])).toEqual([["c2", "NATHANAEL"]])
    expect(p.blankRows).toBe(1)
  })

  it("holds the first line for a row with no character when the next row's words were edited, or the sheet has none", () => {
    for (const [first, second] of [["We're back.", "Breathe now."], ["", ""]]) {
      const p = planCharacterAssignments({
        rows: [at10({ text: first }), at10({ rowNumber: 3, castName: "NATHANAEL", text: second })],
        cells: both,
      })
      expect(p.assignments.map((a) => a.cellId)).toEqual(["c2"])
    }
  })

  it("never lets a row with no character take the only line another row fits", () => {
    for (const text of ["SCREEN TEXT", ""]) {
      const p = planCharacterAssignments({
        rows: [at10({ text }), at10({ rowNumber: 3, castName: "NATHANAEL", text: text && "Breathe." })],
        cells: [both[1]],
      })
      expect(p.assignments.map((a) => a.cellId)).toEqual(["c2"])
      expect(p.unmatchedRows).toEqual([])
    }
  })

  it("keeps its own line when a named row 84 ms later has a line of its own", () => {
    const p = planCharacterAssignments({
      rows: [
        at10({}),
        at10({ rowNumber: 3, castName: "ANNA" }),
        at10({ rowNumber: 4, castName: "MARY", startSec: 10.084 }),
      ],
      cells: [...both, { id: "c3", startTime: 10.084 }],
    })
    expect(p.assignments.map((a) => [a.cellId, a.castName])).toEqual([["c2", "ANNA"], ["c3", "MARY"]])
  })

  it("never takes a line a named row at that moment needs", () => {
    for (const words of [["Hello.", "We're back.", "Breathe."], ["", "We're back.", "Breathe."], ["", "", ""], ["We're back.", "We're back.", "Breathe."]]) {
      const p = planCharacterAssignments({
        rows: [
          at10({ rowNumber: 2, text: words[0] }),
          at10({ rowNumber: 3, castName: "ANNA", text: words[1] }),
          at10({ rowNumber: 4, castName: "NATHANAEL", text: words[2] }),
        ],
        cells: both,
      })
      expect(p.assignments.map((a) => [a.cellId, a.castName])).toEqual([["c1", "ANNA"], ["c2", "NATHANAEL"]])
      expect(p.unmatchedRows).toEqual([])
    }
  })

  it("does not put a neighbour's character on the line of a row with none, by position", () => {
    const row = (rowNumber: number, castName: string, startSec: number) => ({ rowNumber, castName, startSec, text: "" }) as CharacterRow
    const p = planCharacterAssignments({
      rows: [row(2, "PETER", 10), row(3, "", 20), row(4, "MARY", 30), row(5, "PETER", 40)],
      cells: [{ id: "a", startTime: 10 }, { id: "b", startTime: 20 }, { id: "d", startTime: 40 }],
    })
    expect(p.assignments.map((a) => a.cellId)).toEqual(["a", "d"])
    expect(p.unmatchedRows).toEqual([4])
  })

  it("does not put a neighbour's character on the line of a row with none, by the words", () => {
    const row = (rowNumber: number, castName: string, text: string) => ({ rowNumber, castName, text }) as CharacterRow
    const p = planCharacterAssignments({
      rows: [row(2, "PETER", "Look."), row(3, "", "Yes."), row(4, "MARY", "Yes."), row(5, "PETER", "Come.")],
      cells: [["a", "Look."], ["b", "Yes."], ["c", "Yes."], ["d", "Come."]].map(([id, original], i) => ({ id, original, startTime: 100 + i * 10 })),
    })
    expect(p.assignments.map((a) => [a.cellId, a.castName])).toEqual([["a", "PETER"], ["c", "MARY"], ["d", "PETER"]])
  })

  it("does not put a neighbour's character on that row's line when the line's words were edited", () => {
    const row = (rowNumber: number, castName: string, startSec: number, text: string) => ({ rowNumber, castName, startSec, text }) as CharacterRow
    const byPosition = planCharacterAssignments({
      rows: [row(2, "PETER", 10, "Look."), row(3, "", 20, "Hi there."), row(4, "MARY", 30, "Where?"), row(5, "PETER", 40, "Come.")],
      cells: [{ id: "a", startTime: 10, original: "Look." }, { id: "b", startTime: 20, original: "Hi." }, { id: "d", startTime: 40, original: "Come." }],
    })
    expect(byPosition.assignments.map((a) => a.cellId)).toEqual(["a", "d"])
    const together = planCharacterAssignments({
      rows: [at10({ text: "We are back." }), at10({ rowNumber: 3, castName: "NATHANAEL", text: "Breathe now." })],
      cells: both,
    })
    expect(together.assignments.map((a) => a.cellId)).toEqual(["c2"])
  })

  it("lets a named row have the only line with its words, and a line a frame or two away", () => {
    const row = (rowNumber: number, castName: string, startSec: number | undefined, text: string) => ({ rowNumber, castName, startSec, text }) as CharacterRow
    expect(planCharacterAssignments({
      rows: [row(2, "PETER", undefined, "Look."), row(3, "", undefined, "Yes."), row(4, "MARY", undefined, "Yes."), row(5, "PETER", undefined, "Come.")],
      cells: ["Look.", "Yes.", "Come."].map((original, i) => ({ id: `c${i}`, startTime: 100 + i, original })),
    }).assignments.map((a) => [a.cellId, a.castName])).toEqual([["c0", "PETER"], ["c1", "MARY"], ["c2", "PETER"]])
    expect(planCharacterAssignments({
      rows: [row(2, "PETER", 10, ""), row(3, "", 20.001, ""), row(4, "MARY", 20.085, ""), row(5, "PETER", 40, "")],
      cells: [{ id: "a", startTime: 10 }, { id: "b", startTime: 20.001 }, { id: "d", startTime: 40 }],
    }).assignments.map((a) => [a.cellId, a.castName])).toEqual([["a", "PETER"], ["b", "MARY"], ["d", "PETER"]])
  })

  it("places a row's own words first when the sheet's order differs from the file's", () => {
    const p = planCharacterAssignments({
      rows: [at10({ castName: "NATHANAEL", text: "Breathe now." }), at10({ rowNumber: 3, castName: "ANNA", text: "We're back." })],
      cells: both,
    })
    expect(p.assignments.map((a) => [a.cellId, a.castName])).toEqual([["c2", "NATHANAEL"], ["c1", "ANNA"]])
  })

  it("still assigns by time when the sheet carries no words", () => {
    const p = planCharacterAssignments({
      rows: [at10({ castName: "ANNA" }), at10({ rowNumber: 3, castName: "NATHANAEL" })],
      cells: both,
    })
    expect(p.assignments.map((a) => a.cellId)).toEqual(["c1", "c2"])
  })
})

// ── A sheet whose clock times are frame numbers written as hundredths ─────
// The Chosen 603-605 (2026-12-22): the subtitle file and its character sheet
// carry the same mistake. The subtitle import corrects its half, and the sheet
// must then still fit the corrected lines, by time and not only by words.
describe("a sheet whose times are frames written as hundredths", () => {
  const HEAD = ["ID", "startTime", "Character Label"]
  const cols = guessCharacterColumns(HEAD)!
  // Forty lines across most of an hour, so 24 and 23.976 come apart.
  const times = Array.from({ length: 40 }, (_, i) => ({ whole: 51 + i * 88, frame: (i * 7 + 3) % 24 }))
  const written = ({ whole, frame }: { whole: number; frame: number }) =>
    `00:${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}.${String(frame * 10).padStart(3, "0")}`
  const sheet = readCharacterRows([HEAD, ...times.map((t, i) => [String(i + 1), written(t), `PERSON ${i} (ON)`])], cols)
  const cells = (at: (t: { whole: number; frame: number }) => number) =>
    times.map((t, i) => ({ id: `c${i}`, startTime: at(t) }))
  const inOrder = times.map((_, i) => `c${i}`)

  it.each([["24", 24], ["23.976", 24000 / 1001]] as const)(
    "fits the lines once they are corrected at %s",
    (label, fps) => {
      const p = planCharacterAssignments({ rows: sheet, cells: cells((t) => (t.whole * 24 + t.frame) / fps) })
      expect(p.unmatchedRows).toEqual([])
      expect(p.assignments.map((a) => a.cellId)).toEqual(inOrder)
      expect(p.timecode).toEqual({ rows: 40, frameRate: label })
    },
  )

  it("still fits lines whose times were kept as written", () => {
    const p = planCharacterAssignments({ rows: sheet, cells: cells((t) => t.whole + t.frame / 100) })
    expect(p.unmatchedRows).toEqual([])
    expect(p.assignments.map((a) => a.cellId)).toEqual(inOrder)
    expect(p.timecode).toBeUndefined()
  })

  it("keeps a row someone already corrected by hand", () => {
    const at = (t: { whole: number; frame: number }) => (t.whole * 24 + t.frame) / 24
    const mixed = sheet.map((row, i) => (i === 5 ? { ...row, startSec: at(times[5]) } : row))
    expect(mixed[5].startSec! % 1).toBeGreaterThan(0.29)
    const p = planCharacterAssignments({ rows: mixed, cells: cells(at) })
    expect(p.unmatchedRows).toEqual([])
    expect(p.assignments.map((a) => a.cellId)).toEqual(inOrder)
  })

  it("keeps a corrected row whose true time looks like a frame number itself", () => {
    // Frame 6 at 24 is really .250, which reads as a frame 25 that 24 never has.
    const at = (t: { whole: number; frame: number }) => (t.whole * 24 + t.frame) / 24
    const i = times.findIndex((t) => t.frame === 6)
    expect(i).toBeGreaterThan(-1)
    const p = planCharacterAssignments({
      rows: sheet.map((row, j) => (j === i ? { ...row, startSec: at(times[i]) } : row)),
      cells: cells(at),
    })
    expect(p.unmatchedRows).toEqual([])
    expect(p.assignments.map((a) => a.cellId)).toEqual(inOrder)
    expect(p.timecode?.frameRate).toBe("24")
  })

  it("fits a short file too", () => {
    const p = planCharacterAssignments({
      rows: sheet.slice(0, 6),
      cells: cells((t) => (t.whole * 24 + t.frame) / 24).slice(0, 6),
    })
    expect(p.unmatchedRows).toEqual([])
    expect(p.timecode).toEqual({ rows: 6, frameRate: "24" })
  })

  it("keeps real times that only look like frames when they fit as written", () => {
    // Every line really starts at .200. Two sit off the file by 84 ms, which
    // no frame rate explains better.
    const rows = times.map((t, i) => ({ ...sheet[i], startSec: t.whole + 0.2 }))
    const p = planCharacterAssignments({
      rows,
      cells: times.map((t, i) => ({ id: `c${i}`, startTime: t.whole + 0.2 + (i === 9 || i === 20 ? 0.084 : 0) })),
    })
    expect(p.timecode).toBeUndefined()
    expect(p.assignments.filter((a) => a.cellId !== "c9" && a.cellId !== "c20")).toHaveLength(38)
  })

  it("prefers the times as written when a rate would fit over half, but fewer", () => {
    // Frame 0 and 1 read almost the same either way, so 24 fits these rows
    // too; the two later frames only fit as written.
    const near = times.map((t, i) => ({ whole: t.whole, frame: i < 4 ? 20 : i % 2 }))
    const rows = near.map((t, i) => ({ ...sheet[i], startSec: t.whole + t.frame / 100 }))
    const p = planCharacterAssignments({
      rows,
      cells: near.map((t, i) => ({ id: `c${i}`, startTime: t.whole + t.frame / 100 + (i === 30 ? 0.03 : 0) })),
    })
    expect(p.timecode).toBeUndefined()
    expect(p.assignments.slice(0, 4).map((a) => a.cellId)).toEqual(["c0", "c1", "c2", "c3"])
  })

  it("is still refused by a file it does not belong to", () => {
    const p = planCharacterAssignments({ rows: sheet, cells: cells((t) => t.whole + 40) })
    expect(p.unmatchedRows).toHaveLength(40)
    expect(p.timecode).toBeUndefined()
  })
})
