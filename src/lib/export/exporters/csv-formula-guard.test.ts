// AQU-2593: one spreadsheet formula guard for every CSV and TSV the app writes.
// Each writer is handed a user-typed value that starts with each of the six
// formula leaders, in every text column it fills from user data. No cell of
// the written file may start with a leader, and the value must come out with
// the guard apostrophe in front.
import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { translate } from "@/lib/i18n/translate"
import { en } from "@/lib/i18n/messages/en"
import { DEFAULT_LOCALE } from "@/lib/i18n/locales"
import type { PlanUnit } from "@/lib/plan/plan-status"
import type { CommentRecord } from "@/lib/sync/comments-read-types"
import { exportCsv } from "./csv"
import { exportTsv } from "./tsv"
import { exportMetadataCsv } from "./metadata-csv"
import { exportConceptsCsv } from "@/lib/terminology/csv"
import { commentThreadsToCsv } from "@/lib/comments/comments-csv"
import { progressRowsToCsv } from "@/lib/progress/progress-csv"
import { planRowsToCsv } from "@/lib/progress/plan-csv"
import { analysisReportToCsv } from "@/lib/analysis/analysis-csv"
import { analyzeFile, buildAnalysisReport } from "@/lib/analysis/report"
import { buildManifestCsv } from "@/lib/export/audio-per-line"
import { orgAccessCsv } from "@/components/org/access/org-access-data"
import { accessAuditCsv } from "@/components/org/access/access-audit-data"

const LEADERS = ["=", "+", "-", "@", "\t", "\r"] as const
const LEADER_SET = new Set<string>(LEADERS)

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
  translate(en, key, vars, DEFAULT_LOCALE)

/**
 * Read a CSV or TSV the way a spreadsheet does: RFC 4180 quoting, and outside
 * a quoted field CRLF, LF or a lone CR ends the row.
 */
function parseRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  const endRow = () => {
    row.push(field)
    rows.push(row)
    row = []
    field = ""
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"' && field === "") quoted = true
    else if (ch === delimiter) { row.push(field); field = "" }
    else if (ch === "\r" && text[i + 1] === "\n") { endRow(); i++ }
    else if (ch === "\n" || ch === "\r") endRow()
    else field += ch
  }
  if (field !== "" || row.length > 0) endRow()
  return rows
}

function makeCell(overrides: Partial<CellData>): CellData {
  return {
    id: "cell-1",
    fileId: "file-1",
    original: "Hello",
    translated: "Bonjour",
    context: "",
    group: "GEN 1:1",
    type: "text",
    status: "unvalidated",
    validationStatus: "none",
    activeValidators: [],
    validationHistory: [],
    history: [],
    threads: [],
    ...overrides,
  }
}

function comment(value: string): CommentRecord {
  return {
    commentId: "c1",
    projectId: "p1",
    scopeKind: "cell",
    fileId: "f1",
    cellId: "GEN 1:1",
    parentCommentId: null,
    body: value,
    resolved: false,
    authorId: "u1",
    authorLabel: value,
    createdAt: Date.UTC(2026, 9, 2, 12, 0, 0),
    updatedAt: Date.UTC(2026, 9, 2, 12, 0, 0),
    deletedAt: null,
  }
}

function planUnit(value: string): PlanUnit {
  return {
    fileId: "f1", fileName: value, sectionKey: "",
    totalCount: 400, filledCount: 288, validatedCount: 124,
    audioCount: 176, audioValidatedCount: 48, lastEditAt: null,
    targetDate: null, doneAt: Date.UTC(2026, 9, 2), doneBy: value,
  } as PlanUnit
}

/** Every writer, fed `value` in each text column it fills from user data. */
const WRITERS: { name: string; delimiter: string; write: (value: string) => string | Promise<string> }[] = [
  {
    name: "bilingual CSV export",
    delimiter: ",",
    write: (v) => exportCsv([makeCell({ group: v, original: v, translated: v })]).text(),
  },
  {
    name: "bilingual TSV export",
    delimiter: "\t",
    write: (v) => exportTsv([makeCell({ group: v, original: v, translated: v })]).text(),
  },
  {
    name: "metadata CSV export",
    delimiter: ",",
    write: (v) => exportMetadataCsv([makeCell({ group: v, cameraState: v } as Partial<CellData>)]).text(),
  },
  {
    name: "glossary CSV export",
    delimiter: ",",
    write: (v) =>
      exportConceptsCsv([
        {
          id: "k1",
          sourceTerm: v,
          renderings: [{ rendering: v, status: "preferred" }],
          notes: v,
          status: "active",
          createdAt: "2026-11-14T00:00:00.000Z",
        },
        { id: "k2", sourceTerm: `${v}2`, renderings: [], notes: v, status: "active", createdAt: "2026-11-14T00:00:00.000Z" },
      ]),
  },
  {
    name: "comments CSV export",
    delimiter: ",",
    write: (v) =>
      commentThreadsToCsv([
        { root: comment(v), replies: [], projectName: v, fileName: v, reference: v },
      ]),
  },
  {
    name: "progress CSV",
    delimiter: ",",
    write: (v) =>
      progressRowsToCsv([{ name: v, filledCount: 1, approvedCount: 1, cellCount: 2, wordCount: 3 }]),
  },
  {
    name: "plan CSV (download and copy)",
    delimiter: ",",
    write: (v) => planRowsToCsv([planUnit(v)], Date.parse("2026-11-14T09:00:00Z")),
  },
  {
    name: "analysis report CSV",
    delimiter: ",",
    write: (v) =>
      analysisReportToCsv(
        buildAnalysisReport(
          [
            analyzeFile({ fileId: "a", name: v, sources: ["one two"] }),
            analyzeFile({ fileId: "b", name: "Exodus", sources: ["three"] }),
          ],
          { scope: "project", label: v },
        ),
      ),
  },
  {
    name: "per-line audio manifest.csv",
    delimiter: ",",
    write: (v) =>
      buildManifestCsv(
        // The file column is the name the export itself generated ([\w.-/] only), so
        // the typed text goes in the track and character columns.
        [{ name: "Genesis_es_L0001_X.wav", clip: { cellId: "q1", lineNumber: 1, character: v, trackName: v, startSec: 0, endSec: 1 } as never }],
        true,
      ),
  },
  {
    name: "org people & access CSV",
    delimiter: ",",
    write: (v) =>
      orgAccessCsv(t, [
        {
          userId: "1",
          displayName: v,
          isGuest: false,
          grants: [
            {
              scopePath: [{ type: "org", id: "1", name: v }],
              roleLevel: 700,
              origin: { kind: "direct" },
              grantedBy: v,
              grantedAt: "2026-09-01T00:00:00.000Z",
            },
          ],
        },
      ]),
  },
  {
    name: "org access audit CSV",
    delimiter: ",",
    write: (v) =>
      accessAuditCsv(t, {
        orgId: 1,
        orgName: v,
        generatedAt: "2026-10-07T03:00:00.000Z",
        people: [
          {
            userId: "2",
            username: "anna",
            displayName: v,
            orgRole: 100,
            teams: [{ teamId: "5", name: v, roleLevel: null }],
            projects: [
              {
                projectId: "pa",
                projectName: v,
                role: { level: 400, name: "contributor", source: "group" },
                lanes: [{ laneId: "lane-es", name: v, roleLevel: 100 }],
              },
            ],
          },
        ],
      }),
  },
]

describe("every CSV/TSV writer guards a leading formula character (AQU-2593)", () => {
  for (const writer of WRITERS) {
    for (const leader of LEADERS) {
      it(`${writer.name}: ${JSON.stringify(leader)}`, async () => {
        const value = `${leader}SUM(A1)`
        const rows = parseRows(await writer.write(value), writer.delimiter)
        const cells = rows.flat()
        const live = cells.filter((cell) => cell.length > 0 && LEADER_SET.has(cell[0]))
        expect(live).toEqual([])
        expect(cells).toContain(`'${value}`)
      })
    }
  }

  it("leaves a plain value as it is in every writer", async () => {
    for (const writer of WRITERS) {
      const cells = parseRows(await writer.write("Genesis"), writer.delimiter).flat()
      expect(cells, writer.name).toContain("Genesis")
      expect(cells.some((cell) => cell.startsWith("'")), writer.name).toBe(false)
    }
  })
})

describe("AQU-2593 (review): what the guard leaves alone", () => {
  it("the audio manifest names a generated file exactly as it is in the zip, even one starting with -", () => {
    const csv = buildManifestCsv(
      [{ name: "-_Prologue_es_L0001_JESUS.wav", clip: { cellId: "q1", lineNumber: 1, character: "- Jesus", trackName: "Main", startSec: 0, endSec: 1 } as never }],
      true,
    )
    const row = parseRows(csv, ",")[1]
    expect(row[0]).toBe("-_Prologue_es_L0001_JESUS.wav")
    expect(row).toContain("'- Jesus")
  })

  it("a generated name that carries typed text (a target language as typed) is still guarded", () => {
    const csv = buildManifestCsv(
      [{ name: "@SUM(1+1)_L0001_JESUS.wav", typedLead: true, clip: { cellId: "q1", lineNumber: 1, character: "Jesus", trackName: "Main", startSec: 0, endSec: 1 } as never }],
      true,
    )
    expect(parseRows(csv, ",")[1][0]).toBe("'@SUM(1+1)_L0001_JESUS.wav")
  })

  it("a generated name with a non-ASCII or spaced language still matches its file in the zip", () => {
    const csv = buildManifestCsv(
      [{ name: "-_Prologue_Português (Brasil)_L0001_Jesus.wav", typedLead: false, clip: { cellId: "q1", lineNumber: 1, character: "Jesus", trackName: "Main", startSec: 0, endSec: 1 } as never }],
      true,
    )
    expect(parseRows(csv, ",")[1][0]).toBe("-_Prologue_Português (Brasil)_L0001_Jesus.wav")
  })

  it("a negative number stays a number", async () => {
    const { toCsvLine } = await import("@/lib/progress/progress-csv")
    expect(toCsvLine([-5, "-5"])).toBe("-5,'-5")
  })
})
