/**
 * Tests for AQU-316 spreadsheet parser and column mapping utilities.
 * AQU-439: added tests for splitCastName (camera-angle splitting).
 */

import { describe, it, expect } from "vitest"
import JSZip from "jszip"
import {
  parseCsvToSheet,
  parseXlsxToSheets,
  applyColumnMapping,
  guessTableStart,
  mappedRowsToStrings,
  matchPairedRowsToSourceCells,
  splitCastName,
} from "./spreadsheet"

// ─── Where the table starts ──────────────────────────────────────────────────

describe("guessTableStart", () => {
  const start = (csv: string) => guessTableStart(csv.split("\n").map((line) => line.split(",")))

  it.each([
    ["a title above the names", "Chapter one\nref,source,target\nGEN 1:1,Hello,Bonjour", 1],
    ["a title and a blank line", "Chapter one\n\nref,source,target\nGEN 1:1,Hello,Bonjour", 2],
    ["a title padded to the table's width", "Chapter one,,\nref,source,target\nGEN 1:1,Hello,Bonjour", 1],
    ["a table nobody has translated yet", "Chapter one\nsource,target\nHello,\nBye,", 1],
    ["a title that is itself a column name", "Translation\nsource,target\nHello,Bonjour\nBye,Salut", 1],
    ["names we do not know, over full rows", "Chapter one\nTexte,Traduction\nHello,Bonjour\nBye,Salut", 1],
  ])("finds the table under %s", (_what, csv, row) => {
    expect(start(csv)).toBe(row)
  })

  // Starting too low drops lines without a word, so a doubtful sheet starts at
  // its first row.
  it.each([
    ["one column with a stray second cell", "Source\nHello\nWorld,check this\nBye"],
    ["one column without a name and a stray second cell", "Hello\nWorld,check this\nBye\nAgain"],
    ["one column with a line of two known words", "Source\nHello\nstart,end\nBye\nAgain"],
    ["one column padded with empty cells", "Hello,\nWorld,check this\nBye,\nAgain,"],
    ["a word list whose words are column names", "hello,hola\nstart,end\nbye,salut"],
    ["a first row holding one known name", "source,notes\nstart,end\nbye,salut"],
    ["an empty sheet", ""],
  ])("starts at the first row: %s", (_what, csv) => {
    expect(start(csv)).toBe(0)
  })
})

// ─── AQU-439: splitCastName ──────────────────────────────────────────────────

describe("splitCastName", () => {
  it("returns voice + cameraState when a trailing (angle) group is present", () => {
    expect(splitCastName("Mary Magdalene   (on)")).toEqual({
      voice: "Mary Magdalene",
      cameraState: "on",
    })
  })

  it("handles single-space separator", () => {
    expect(splitCastName("Peter (off)")).toEqual({ voice: "Peter", cameraState: "off" })
  })

  it("keeps group as its own state rather than folding it into mixed", () => {
    // It folded into `mixed` until 2026-08-20 (AQU-646). The client's sheets
    // distinguish the two, and collapsing them here meant a corrected workbook
    // could never write `Group` back out.
    expect(splitCastName("Crowd (group)")).toEqual({ voice: "Crowd", cameraState: "group" })
  })

  it("still falls back to mixed for an angle nobody recognises", () => {
    // Not verbatim passthrough: an arbitrary word in the camera column is a
    // value nothing downstream can render or compare.
    expect(splitCastName("Crowd (wide shot)")).toEqual({ voice: "Crowd", cameraState: "mixed" })
  })

  it("maps mixed → mixed", () => {
    expect(splitCastName("Narrator (mixed)")).toEqual({ voice: "Narrator", cameraState: "mixed" })
  })

  it("returns undefined cameraState when no angle group is present", () => {
    expect(splitCastName("Narrator")).toEqual({ voice: "Narrator", cameraState: undefined })
  })

  // AQU-1279: a partner's cast sheet wrote the angle in SQUARE brackets. Only
  // round ones matched, so the angle stayed glued to the name, no cameraState
  // was stored, and the angle reached neither the editor nor the exports.
  it("reads a square-bracketed angle, which a partner's sheet writes", () => {
    expect(splitCastName("Anna   [on]")).toEqual({ voice: "Anna", cameraState: "on" })
    expect(splitCastName("Crowd [Group]")).toEqual({ voice: "Crowd", cameraState: "group" })
    expect(splitCastName("  John  [off]  ")).toEqual({ voice: "John", cameraState: "off" })
  })

  it("still falls back to mixed for an unrecognised square-bracketed angle", () => {
    expect(splitCastName("Anna [wide shot]")).toEqual({ voice: "Anna", cameraState: "mixed" })
  })

  // A group has to open and close with the same bracket; a mismatched pair is
  // not an angle anybody wrote on purpose, so the label stays a name rather
  // than being silently halved.
  it("leaves a mismatched bracket pair alone", () => {
    expect(splitCastName("Anna (on]")).toEqual({ voice: "Anna (on]", cameraState: undefined })
    expect(splitCastName("Anna [on)")).toEqual({ voice: "Anna [on)", cameraState: undefined })
  })

  it("returns undefined cameraState for an empty string", () => {
    expect(splitCastName("")).toEqual({ voice: "", cameraState: undefined })
  })

  it("trims surrounding whitespace from the input", () => {
    expect(splitCastName("  John  (on)  ")).toEqual({ voice: "John", cameraState: "on" })
  })

  it("falls back to mixed for unrecognised angle synonyms", () => {
    // Unknown angles should map to "mixed" (safe default, not fail)
    expect(splitCastName("Anna (side)")).toEqual({ voice: "Anna", cameraState: "mixed" })
  })

  it("does NOT strip parens that are mid-name (not trailing angle group)", () => {
    // A name like "God (voice)" should be treated as name + angle
    const result = splitCastName("God (voice)")
    expect(result.voice).toBe("God")
    expect(result.cameraState).toBe("mixed") // "voice" → unknown → mixed fallback
  })

  it("preserves names that contain parens as part of a longer string (no trailing group)", () => {
    // If the parens are part of the name with no space before, no split.
    // e.g. "Mary(on)" — no space before paren → no angle split
    const result = splitCastName("Mary(on)")
    expect(result.voice).toBe("Mary(on)")
    expect(result.cameraState).toBeUndefined()
  })
})

describe("parseCsvToSheet", () => {
  it("returns rows from a simple CSV", () => {
    const sheet = parseCsvToSheet("a,b,c\n1,2,3\n4,5,6", "test.csv")
    expect(sheet.name).toBe("test.csv")
    expect(sheet.rows).toHaveLength(3)
    expect(sheet.rows[0]).toEqual(["a", "b", "c"])
    expect(sheet.rows[1]).toEqual(["1", "2", "3"])
  })

  it("handles quoted fields with commas", () => {
    const sheet = parseCsvToSheet('"hello, world","foo bar"\nval1,val2', "x.csv")
    expect(sheet.rows[0]).toEqual(["hello, world", "foo bar"])
  })

  it("returns a single-row sheet for a single line", () => {
    const sheet = parseCsvToSheet("source,target", "x.csv")
    expect(sheet.rows).toHaveLength(1)
  })
})

describe("parseXlsxToSheets", () => {
  it("reads centrally indexed DEFLATE entries produced by common XLSX writers", async () => {
    const zip = new JSZip()
    zip.file("xl/workbook.xml", `
      <workbook xmlns:r="relationships"><sheets>
        <sheet name="Translations" sheetId="1" r:id="rId1"/>
      </sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `
      <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/sharedStrings.xml", `
      <sst><si><t>Reference</t></si><si><t>Source</t></si><si><t>GEN 1:1</t></si><si><t>In the beginning</t></si></sst>`)
    zip.file("xl/worksheets/sheet1.xml", `
      <worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>
      </sheetData></worksheet>`)
    const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })

    await expect(parseXlsxToSheets(bytes)).resolves.toEqual([{
      name: "Translations",
      rows: [
        ["Reference", "Source"],
        ["GEN 1:1", "In the beginning"],
      ],
    }])
  })

  it("decodes entities in a workbook with no shared-strings table", async () => {
    // The client's audio character sheet, in miniature: no sharedStrings.xml,
    // every cell `t="str"`, apostrophes as `&apos;`. That type is a STRING but
    // lands on the number/formula branch, which was the one place the decode
    // had not been wired — so "MARY MAGDALENE&apos;S FATHER" would have been
    // filed as a different person from the "MARY MAGDALENE'S FATHER" already
    // in the roster, quietly doubling the cast.
    //
    // The escaping below is SINGLE, matching the real workbook: it contains
    // `&apos;` 148 times and `&amp;apos;` not once (counted 2026-08-20). This
    // fixture double-escaped until then, and passed only because the decoder
    // it was written against unwrapped entities twice — two bugs agreeing.
    const zip = new JSZip()
    zip.file("xl/workbook.xml", `
      <workbook xmlns:r="relationships"><sheets>
        <sheet name="F001 DL" sheetId="1" r:id="rId1"/>
      </sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `
      <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/worksheets/sheet1.xml", `
      <worksheet><sheetData>
        <row r="1"><c r="A1" t="str"><v>Character</v></c><c r="B1" t="str"><v>Translation</v></c></row>
        <row r="2"><c r="A2" t="str"><v>MARY MAGDALENE&apos;S FATHER</v></c><c r="B2" t="str"><v>I can&apos;t sleep.</v></c></row>
      </sheetData></worksheet>`)
    const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })

    const [sheet] = await parseXlsxToSheets(bytes)
    expect(sheet.rows[1]).toEqual(["MARY MAGDALENE'S FATHER", "I can't sleep."])
  })

  it("keeps the columns straight after a formatted cell with nothing in it", async () => {
    const zip = new JSZip()
    zip.file("xl/workbook.xml", `
      <workbook xmlns:r="relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `
      <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/worksheets/sheet1.xml", `
      <worksheet><sheetData>
        <row r="1"><c r="A1" t="str"><v>Text</v></c><c r="B1" t="str"><v>Character</v></c><c r="C1" t="str"><v>Camera</v></c></row>
        <row r="2"><c r="A2" t="str"><v>We're back.</v></c><c r="B2" s="3"/><c r="C2" t="str"><v>ON</v></c></row>
      </sheetData></worksheet>`)
    const [sheet] = await parseXlsxToSheets(await zip.generateAsync({ type: "arraybuffer" }))
    expect(sheet.rows[1]).toEqual(["We're back.", "", "ON"])
  })

  it("keeps shared strings in step after an empty one, and reads inline text in all its pieces", async () => {
    const zip = new JSZip()
    zip.file("xl/workbook.xml", `
      <workbook xmlns:r="relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `
      <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/sharedStrings.xml", `<sst><si><t>MARY</t></si><si/><si><t>PETER</t></si></sst>`)
    zip.file("xl/worksheets/sheet1.xml", `
      <worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="inlineStr"><is><r><t>Come </t></r><r><t>and see</t></r></is></c><c r="E1" t="inlineStr"><is><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></is></c></row>
      </sheetData></worksheet>`)
    const [sheet] = await parseXlsxToSheets(await zip.generateAsync({ type: "arraybuffer" }))
    expect(sheet.rows[0]).toEqual(["MARY", "", "PETER", "Come and see", "東京"])
  })

  it("does not decode an entity twice, so text that IS an entity survives", async () => {
    // The other side of the coin, and the bug this pair of tests now pins from
    // both directions: `&amp;apos;` in the file means the cell's real text is
    // the six characters `&apos;`. Decoding `&amp;` before the named entities
    // turned that into an apostrophe — the reader rewriting the client's own
    // words, with nothing to announce it.
    const zip = new JSZip()
    zip.file("xl/workbook.xml", `
      <workbook xmlns:r="relationships"><sheets>
        <sheet name="Notes" sheetId="1" r:id="rId1"/>
      </sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `
      <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/worksheets/sheet1.xml", `
      <worksheet><sheetData>
        <row r="1"><c r="A1" t="str"><v>write &amp;apos; for an apostrophe</v></c></row>
      </sheetData></worksheet>`)
    const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
    const [sheet] = await parseXlsxToSheets(bytes)
    expect(sheet.rows[0]).toEqual(["write &apos; for an apostrophe"])
  })

  it("decodes a numeric character reference, which is how a CR survives", async () => {
    // Our own writer emits `&#13;`, because a literal carriage return is
    // normalised to a line feed by any conforming parser.
    const zip = new JSZip()
    zip.file("xl/workbook.xml", `
      <workbook xmlns:r="relationships"><sheets>
        <sheet name="Notes" sheetId="1" r:id="rId1"/>
      </sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `
      <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/worksheets/sheet1.xml", `
      <worksheet><sheetData>
        <row r="1"><c r="A1" t="str"><v>first&#13;&#10;second</v></c><c r="B1" t="str"><v>&#x41;</v></c></row>
      </sheetData></worksheet>`)
    const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
    const [sheet] = await parseXlsxToSheets(bytes)
    expect(sheet.rows[0]).toEqual(["first\r\nsecond", "A"])
  })

  it("reads a <t> that carries attributes", async () => {
    // `xml:space="preserve"` is ordinary on a value with leading or trailing
    // spaces, and the inline-string branch used to require a bare `<t>`.
    const zip = new JSZip()
    zip.file("xl/workbook.xml", `
      <workbook xmlns:r="relationships"><sheets>
        <sheet name="S" sheetId="1" r:id="rId1"/>
      </sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `
      <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/worksheets/sheet1.xml", `
      <worksheet><sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve">JESUS. </t></is></c></row>
      </sheetData></worksheet>`)
    const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
    const [sheet] = await parseXlsxToSheets(bytes)
    expect(sheet.rows[0][0]).toBe("JESUS. ")
  })

  it("rejects invalid or empty workbooks instead of showing a blank mapper", async () => {
    await expect(parseXlsxToSheets(new TextEncoder().encode("not a zip").buffer))
      .rejects.toThrow(/Could not read XLSX archive/)
    const empty = await new JSZip().generateAsync({ type: "arraybuffer" })
    await expect(parseXlsxToSheets(empty)).rejects.toThrow(/readable worksheets/)
  })
})

describe("applyColumnMapping", () => {
  const rows = [
    ["ref", "source", "target", "cast", "type"],
    ["GEN 1:1", "In the beginning", "Au commencement", "Narrator", "verse"],
    ["GEN 1:2", "The earth was formless", "La terre était informe", "", "verse"],
  ]

  it("maps columns correctly with header", () => {
    const mapping = { sourceCol: 1, targetCol: 2, labelCol: 0, typeCol: 4, castCol: 3, startCol: null, endCol: null }
    const result = applyColumnMapping(rows, mapping, 1)
    expect(result).toHaveLength(2)
    expect(result[0].original).toBe("In the beginning")
    expect(result[0].translated).toBe("Au commencement")
    expect(result[0].ref).toBe("GEN 1:1")
    expect(result[0].castName).toBe("Narrator")
    expect(result[0].type).toBe("verse")
    expect(result[0].sourceRow).toBe(2)
    expect(result[1].castName).toBeUndefined()
  })

  it("skips rows with empty source column", () => {
    const rowsWithEmpty = [["ref", "source"], ["GEN 1:1", ""], ["GEN 1:2", "Text"]]
    const mapping = { sourceCol: 1, targetCol: null, labelCol: 0, castCol: null, startCol: null, endCol: null }
    const result = applyColumnMapping(rowsWithEmpty, mapping, 1)
    expect(result).toHaveLength(1)
    expect(result[0].ref).toBe("GEN 1:2")
  })

  it("works without header", () => {
    const mapping = { sourceCol: 0, targetCol: 1, labelCol: null, castCol: null, startCol: null, endCol: null }
    const result = applyColumnMapping(rows, mapping, 0) // no header skip
    expect(result[0].original).toBe("ref") // header row treated as data
    expect(result).toHaveLength(3)
  })

  it("parses HH:MM:SS timestamps", () => {
    const tsRows = [["00:01:00", "00:01:30", "Hello"]]
    const mapping = { sourceCol: 2, targetCol: null, labelCol: null, castCol: null, startCol: 0, endCol: 1 }
    const result = applyColumnMapping(tsRows, mapping, 0)
    expect(result[0].start).toBe(60)
    expect(result[0].end).toBe(90)
  })

  it("parses bare numeric timestamps", () => {
    const tsRows = [["3.5", "7.0", "text"]]
    const mapping = { sourceCol: 2, targetCol: null, labelCol: null, castCol: null, startCol: 0, endCol: 1 }
    const result = applyColumnMapping(tsRows, mapping, 0)
    expect(result[0].start).toBe(3.5)
    expect(result[0].end).toBe(7)
  })
})

describe("mappedRowsToStrings", () => {
  it("converts mapped rows to TranslatableString shape", () => {
    const rows = [
      { id: "abc", original: "Hello", translated: "Hola", ref: "GEN 1:1", castName: "Narrator", start: undefined, end: undefined },
    ]
    const strings = mappedRowsToStrings(rows)
    expect(strings).toHaveLength(1)
    expect(strings[0].original).toBe("Hello")
    expect(strings[0].translated).toBe("Hola")
    expect(strings[0].group).toBe("GEN 1:1")
    expect(strings[0].type).toBe("verse")
    expect(strings[0].globalReferences).toEqual(["GEN 1:1"])
    expect(strings[0].section).toBe("GEN 1")
    expect(strings[0].speaker).toBe("Narrator")
  })

  it("uses fallback ref when ref is empty", () => {
    const rows = [
      { id: "xyz", original: "text", translated: "", ref: "", castName: undefined, start: undefined, end: undefined },
    ]
    const strings = mappedRowsToStrings(rows)
    expect(strings[0].group).toBe("row-1")
  })

  it("keeps headings structural even when their label looks like a Scripture reference", () => {
    const [heading] = mappedRowsToStrings([{
      id: "heading",
      original: "Creation",
      translated: "",
      ref: "GEN 1:1",
      type: "heading",
      castName: undefined,
      start: undefined,
      end: undefined,
    }])

    expect(heading.type).toBe("heading")
    expect(heading.globalReferences).toEqual(["GEN 1:h:1"])
    expect(heading.section).toBe("GEN 1")
  })

  it("scopes an unreferenced heading to the following verse without numbering it as that verse", () => {
    const strings = mappedRowsToStrings([
      {
        id: "heading",
        original: "Creation",
        translated: "",
        ref: "",
        type: "heading",
        sourceRow: 2,
        castName: undefined,
        start: undefined,
        end: undefined,
      },
      {
        id: "verse",
        original: "In the beginning",
        translated: "",
        ref: "GEN 1:1",
        type: "verse",
        sourceRow: 3,
        castName: undefined,
        start: undefined,
        end: undefined,
      },
    ])

    expect(strings[0]).toMatchObject({
      type: "heading",
      group: "GEN 1:h:2",
      section: "GEN 1",
      globalReferences: ["GEN 1:h:2"],
    })
  })

  it("preserves non-Scripture labels as metadata instead of canonical references", () => {
    const [record] = mappedRowsToStrings([{
      id: "record",
      original: "Opening",
      translated: "",
      ref: "episode-13",
      castName: undefined,
      start: undefined,
      end: undefined,
    }])

    expect(record.type).toBe("text")
    expect(record.globalReferences).toBeUndefined()
    expect(record.metadata).toEqual({
      aquillaRecipe: { recipeId: "builtin:spreadsheet-mapping", record: 1, field: "source" },
      spreadsheetLabel: "episode-13",
    })
  })

  it("uses mapped timestamps to identify subtitle cues", () => {
    const [cue] = mappedRowsToStrings([{
      id: "cue",
      original: "Hello",
      translated: "",
      ref: "",
      castName: "Narrator",
      start: 1.5,
      end: 3,
    }])

    expect(cue).toMatchObject({ type: "cue", start: 1.5, end: 3, speaker: "Narrator" })
  })
})

describe("matchPairedRowsToSourceCells", () => {
  const sourceCells: import("./spreadsheet").MatchableSourceCell[] = [
    { cellId: "cell-1", fileId: "file-1", translated: "", canonicalRef: "GEN 1:1", sourceEventId: "evt-1" },
    { cellId: "cell-2", fileId: "file-1", translated: "existing", canonicalRef: "GEN 1:2", sourceEventId: "evt-2" },
    { cellId: "cell-3", fileId: "file-1", translated: "", canonicalRef: "GEN 1:3", sourceEventId: "evt-3" },
  ]

  const mappedRows = [
    { id: "r1", original: "In the beginning", translated: "Au commencement", ref: "GEN 1:1", castName: undefined, start: undefined, end: undefined },
    { id: "r2", original: "The earth", translated: "La terre", ref: "GEN 1:2", castName: undefined, start: undefined, end: undefined },
    { id: "r3", original: "Orphan", translated: "Orphelin", ref: "GEN 99:99", castName: undefined, start: undefined, end: undefined },
  ]

  // AQU-2473: a row with a blank translation used to pair as an empty
  // translation, a "conflict" that Select all + Import committed over the
  // line's existing text.
  it("never pairs a blank translation, so it cannot replace an existing one", () => {
    const blankRows = [
      { id: "b1", original: "The earth", translated: "", ref: "GEN 1:2", castName: undefined, start: undefined, end: undefined },
      { id: "b2", original: "And God said", translated: "   ", ref: "GEN 1:3", castName: undefined, start: undefined, end: undefined },
      { id: "b3", original: "In the beginning", translated: "Au commencement", ref: "GEN 1:1", castName: undefined, start: undefined, end: undefined },
    ]
    const result = matchPairedRowsToSourceCells(blankRows, sourceCells)
    expect(result.matched.map((m) => m.cellId)).toEqual(["cell-1"])
    expect(result.matched.some((m) => m.incomingText.trim() === "")).toBe(false)
    // The two lines the file had nothing for are counted as not covered.
    expect(result.unmatchedSourceCount).toBe(2)
    expect(result.orphans).toEqual([])
  })

  it("matches rows to source cells by ref", () => {
    const result = matchPairedRowsToSourceCells(mappedRows, sourceCells)
    expect(result.matched).toHaveLength(2)
    expect(result.matched[0].cellId).toBe("cell-1")
    expect(result.matched[0].hasConflict).toBe(false)
    expect(result.matched[1].cellId).toBe("cell-2")
    expect(result.matched[1].hasConflict).toBe(true)
  })

  it("puts unmatched rows in orphans", () => {
    const result = matchPairedRowsToSourceCells(mappedRows, sourceCells)
    expect(result.orphans).toHaveLength(1)
    expect(result.orphans[0].ref).toBe("GEN 99:99")
  })

  it("counts unmatched source cells", () => {
    const result = matchPairedRowsToSourceCells(mappedRows, sourceCells)
    // GEN 1:3 has no incoming row
    expect(result.unmatchedSourceCount).toBe(1)
  })

  it("sets parentId from sourceEventId when no targetEventId", () => {
    const result = matchPairedRowsToSourceCells(mappedRows, sourceCells)
    expect(result.matched[0].parentId).toBe("evt-1")
  })

  // AQU-2487 (import sweep, Nov 2): two rows with one reference were both
  // listed, both ticked, and both written onto the same line.
  it("gives a line one translation when two rows carry the same reference", () => {
    const twice = [
      mappedRows[0],
      { ...mappedRows[0], id: "r1b", translated: "Au début" },
      mappedRows[1],
    ]
    const result = matchPairedRowsToSourceCells(twice, sourceCells)
    expect(result.matched.map((m) => [m.cellId, m.incomingText])).toEqual([
      ["cell-1", "Au commencement"],
      ["cell-2", "La terre"],
    ])
    // The second row is counted with the rows that found no line.
    expect(result.orphans).toEqual([{ ref: "GEN 1:1", text: "Au début" }])
  })

  // AQU-2487 (review, Nov 9): "the first row takes the line" let a blank first
  // row win: the line was listed with an empty translation, ticked, and the
  // row that held the translation was counted as unmatched.
  it("gives the line to the first row that has a translation, never to a blank one", () => {
    const blankFirst = [
      { ...mappedRows[0], id: "r1a", translated: "" },
      { ...mappedRows[0], id: "r1b", translated: "   " },
      { ...mappedRows[0], id: "r1c", translated: "Au commencement" },
      mappedRows[1],
    ]
    const result = matchPairedRowsToSourceCells(blankFirst, sourceCells)
    expect(result.matched.map((m) => [m.cellId, m.incomingText])).toEqual([
      ["cell-1", "Au commencement"],
      ["cell-2", "La terre"],
    ])
    // A blank row is not a translation that found no line.
    expect(result.orphans).toEqual([])
    // Only GEN 1:3, which the sheet has no row for, is left uncovered.
    expect(result.unmatchedSourceCount).toBe(1)

    // A reference whose only row is blank leaves its line alone.
    const onlyBlank = matchPairedRowsToSourceCells([{ ...mappedRows[1], translated: "" }], sourceCells)
    expect(onlyBlank.matched).toEqual([])
    expect(onlyBlank.orphans).toEqual([])
    expect(onlyBlank.unmatchedSourceCount).toBe(3)
  })
})
