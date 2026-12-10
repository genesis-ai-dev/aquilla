/**
 * The Codex → Aquilla study-Bible migration, end to end on a four-paragraph
 * package: the real Biblica reader's cells, Codex notebooks as Codex wrote
 * them, the plan, the app's own IDML export read back, and the events.
 */

import { describe, expect, it } from "vitest"
import { codeForLanguageLabel } from "@/lib/lanes/backfill-plan"
import { parseCodexNotebook } from "@/lib/codex-editor/parse-codex"
import { projectIdFor } from "@/lib/migrate/ids"
import type { IngestEvent } from "@/lib/migrate/types"
import { makeBiblicaIdml, paragraph, run } from "@/partner-integrations/biblica/__fixtures__/biblica-idml"
import { currentBsbStems } from "./current-files"
import { bsbProjectId, bsbProjectName, laneLanguageLabel } from "./destination"
import { cellEvents, fileCreateEvent, migrationKey, type EventOptions } from "./events"
import { pairCodexCells } from "./pair-cells"
import { alignPendingCells, copiesOfOneFile, planFile, proveExport, readBiblicaPackage } from "./plan-file"
import { blockers } from "./report"
import type { CodexFilePair, OriginalPackage } from "./types"

const PLAIN = "$ID/[No character style]"
const GLUE = "ʼ"

const STORY = [
  paragraph("p-bk", "meta%3abk", run(PLAIN, "GEN")),
  // A bold lead-in, then a possessive the publisher sets as its own run.
  paragraph(
    "p-1",
    "intro%3aip",
    run("bd", "Noah")
      + run(PLAIN, " built the ark in Israel")
      + run("source%20serif", GLUE)
      + run(PLAIN, "s early days."),
  ),
  paragraph("p-2", "intro%3aip", run(PLAIN, "The flood came.")),
  paragraph("p-3", "intro%3aip", run("bd", "Shem") + run(PLAIN, " was his son.")),
  // A bold phrase the package cuts in two around its apostrophe.
  paragraph(
    "p-4",
    "intro%3aip",
    run("bd", "Israel") + run("source%20serif", GLUE) + run("bd", "s God") + run(PLAIN, " spoke."),
  ),
]

/** A Codex IDML cell: one span per run it kept, numbered as the package numbers them. */
function codexHtml(...runs: readonly [index: number, style: string, text: string][]): string {
  return `<p class="indesign-paragraph" data-segment-count="${runs.length}">`
    + runs.map(([index, style, text]) => (
      `<span class="idml-segment" data-segment-index="${index}" data-character-style="CharacterStyle/${style}">${text}</span>`
    )).join("")
    + `</p>`
}

const SOURCE_1 = codexHtml([0, "bd", "Noah"], [3, PLAIN, " built the ark in Israel's early days."])
const DRAFT_1 = codexHtml([0, "bd", "Noé"], [3, PLAIN, " construisit l'arche."])
const FINAL_1 = codexHtml([0, "bd", "Noé"], [3, PLAIN, " construisit l'arche aux premiers jours d'Israël."])
const SOURCE_2 = codexHtml([0, PLAIN, "The flood came."])
const SOURCE_3 = codexHtml([0, "bd", "Shem"], [1, PLAIN, " was his son."])
// Pasted into Codex: no runs, so nothing says which word is bold.
const PASTED_3 = "<p>Sem était son fils.</p>"
const SOURCE_4 = codexHtml([0, "bd", "Israel's God"], [3, PLAIN, " spoke."])
// One bold word for a bold phrase the package holds in two runs.
const FINAL_4 = codexHtml([0, "bd", "Dieu"], [3, PLAIN, " a parlé."])

function valueEdit(value: string, author: string, timestamp: number, validatedBy?: unknown[]) {
  return { author, timestamp, type: "user-edit", editMap: ["value"], value, ...(validatedBy ? { validatedBy } : {}) }
}

function notebook(cells: readonly { id: string; value: string; edits?: unknown[]; type?: string }[]) {
  return parseCodexNotebook(JSON.stringify({
    metadata: { id: "nb", originalName: "GEN.idml" },
    cells: cells.map((cell) => ({
      kind: 2,
      languageId: "html",
      value: cell.value,
      metadata: { id: cell.id, type: cell.type ?? "text", edits: cell.edits ?? [] },
    })),
  }))
}

async function fixture(): Promise<{ pair: CodexFilePair; original: OriginalPackage }> {
  const bytes = new Uint8Array(await makeBiblicaIdml(STORY))
  const source = notebook([
    { id: "milestone-1", value: "Genesis 1", type: "milestone" },
    { id: "codex-1", value: SOURCE_1 },
    { id: "codex-2", value: SOURCE_2 },
    { id: "codex-3", value: SOURCE_3 },
    { id: "codex-4", value: SOURCE_4 },
  ])
  const target = notebook([
    { id: "milestone-1", value: "Genesis 1", type: "milestone" },
    {
      id: "codex-1",
      value: FINAL_1,
      edits: [
        valueEdit("", "importer", 1000),
        valueEdit(DRAFT_1, "marie", 2000),
        valueEdit(FINAL_1, "marie", 3000, [
          { username: "paul", creationTimestamp: 4000, updatedTimestamp: 4000, isDeleted: false },
          { username: "retracted", creationTimestamp: 3500, updatedTimestamp: 3600, isDeleted: true },
        ]),
      ],
    },
    { id: "codex-2", value: "<p>Le déluge est venu.</p>", edits: [valueEdit("<p>Le déluge est venu.</p>", "marie", 2500)] },
    { id: "codex-3", value: PASTED_3, edits: [valueEdit(PASTED_3, "marie", 2600)] },
    { id: "codex-4", value: FINAL_4, edits: [valueEdit(FINAL_4, "marie", 2700)] },
  ])
  return {
    pair: {
      stem: "GEN-DEU",
      source,
      target,
      displayName: "NEW GEN-DEU (updated)",
      originalName: "GEN.idml",
      originalHash: "ab".repeat(32),
      textDirection: "ltr",
    },
    original: { path: "GEN.idml", name: "GEN.idml", sha256: "ab".repeat(32), bytes },
  }
}

function slotText(valueHtml: string | undefined, slot: number): string | undefined {
  const container = document.createElement("div")
  container.innerHTML = valueHtml ?? ""
  return container.querySelector(`span[data-idml-slot="${slot}"]`)?.textContent ?? undefined
}

const OPTIONS: EventOptions = {
  projectId: "aquilla-project",
  projectKey: migrationKey("codex-project"),
  sourceLanguage: "eng",
  targetLanguage: "fra",
  fallbackAuthor: "legacy-import",
  fallbackTs: 9000,
}

describe("pairing Codex cells with the package's paragraphs", () => {
  it("pairs by wording, in order first, and reports what is on one side only", () => {
    const pairing = pairCodexCells(
      [`Israel${GLUE}s history`, "The flood.", "Only in the package", "Title page"],
      ["Title page", "Israels history", "The  flood.", "Only in Codex"],
    )
    expect(pairing.codexIndexByParsed).toEqual([1, 2, -1, 0])
    expect(pairing.quality).toEqual(["folded", "exact", undefined, "moved"])
    expect(pairing.unpairedCodex).toEqual([3])
  })
})

describe("the copies Codex keeps of a file that was imported again", () => {
  it("groups notebooks cut from one package or headed for one Aquilla name", () => {
    // The names and packages are the shapes the three Codex repositories hold.
    const notebook = (stem: string, displayName: string, originalHash: string) => ({ stem, displayName, originalHash })
    expect(copiesOfOneFile([
      notebook("ACT-REV-old", "ACT-REV", "aaa"),
      notebook("ACT-REV-new", "NEW ACT-REV (updated)", "aaa"),
      // Same package, names that differ once "NEW" is gone.
      notebook("MAT-JOHN-1", "MAT-JOHN (1)", "bbb"),
      notebook("MAT-JOHN-new", "NEW MAT-JOHN", "bbb"),
      // Same name, another package; and a third copy of the first file by name alone.
      notebook("GEN-DEU-old", "GEN-DEU (Updated)", "ccc"),
      notebook("GEN-DEU-new", "NEW GEN-DEU (updated)", "ddd"),
      notebook("ACT-REV-third", "new act-rev", ""),
      notebook("back", "Back Matter", "eee"),
      notebook("dictionary", "Bible Dictionary", "fff"),
    ])).toEqual([
      ["ACT-REV-old", "ACT-REV-new", "ACT-REV-third"],
      ["MAT-JOHN-1", "MAT-JOHN-new"],
      ["GEN-DEU-old", "GEN-DEU-new"],
    ])
  })
})

describe("which notebooks of the three study Bibles are migrated", () => {
  it("takes the nine files open in each Codex project and no earlier copy", () => {
    expect({
      mugq7wjujsqpw3vacai7n: currentBsbStems("mugq7wjujsqpw3vacai7n"),
      z7e5avhq4mjqyc32vj2f3q: currentBsbStems("z7e5avhq4mjqyc32vj2f3q"),
      sq6yrnf91nokt4fbhlpc3: currentBsbStems("sq6yrnf91nokt4fbhlpc3"),
      other: currentBsbStems("some-other-codex-project"),
    }).toEqual({
      mugq7wjujsqpw3vacai7n: [
        "100BACK_140x210-eb02fb10-a3c2-4cda-a857-ab5dbd6b54",
        "100BACK_140x210_20250710-f4ddb97f-d8aa-4496-9507-c",
        "ACT-REV-9c6567ba-f0e8-4406-aa8a-af967de58caf",
        "GEN-DEU-7b83a2a0-8165-47f4-96f4-9f5243851782",
        "ISA-MAL-6bfc5159-ec0b-49be-a75b-452dcfb97108",
        "JOB-SNG-8020602f-54bf-4ae5-8691-bb41f4752f46",
        "JOS-EST-13781b08-e91e-43ca-93ea-a03565cd5eca",
        "MAT-JOHN-45c21dea-1355-4e44-8aa1-3618dbb9bd02",
        "updated_00FRT_140x210-ec7a0130-2f49-49ac-b07c-c464",
      ],
      z7e5avhq4mjqyc32vj2f3q: [
        "100BACK_140x210-855092fa-dd40-4438-a7c1-dcf844a207",
        "100BACK_140x210_20250710-530b3c1c-d8be-48a7-ba92-f",
        "ACT-REV-24674e29-f95c-4d0b-b659-ecb84379c3fb",
        "GEN-DEU-c8a9a517-576a-41cf-bba8-7c81fab8a5af",
        "ISA-MAL-72105a15-ec52-4a14-b302-61b8b11259e2",
        "JOB-SNG-b7c28d76-0502-4fbb-95ad-8c59da99e0a0",
        "JOS-EST-ad330b6d-e0aa-4f6a-931e-70a7ca5e5e66",
        "MAT-JOHN-74ff5c1c-06d0-401a-adee-990c32a1a21d",
        "updated_00FRT_140x210-243dce9a-41ee-49f6-a018-587c",
      ],
      sq6yrnf91nokt4fbhlpc3: [
        "100BACK_140x210-c7fc56b2-b1e9-4132-9071-b9acb5bd80",
        "100BACK_140x210_20250710-90bbd245-9a6f-4fa3-8a72-d",
        "ACT-REV_R-L-5b7ac8d3-9fbb-4acf-90a0-6ac9c20f02e5",
        "GEN-DEU_R-L-2cde812e-348b-434f-9485-dce96b2c5d61",
        "ISA-MAL_R-L-63bb8b22-ddc3-4969-ade0-72cac0ae5857",
        "JOB-SNG_R-L-0cf8cadd-70f2-4814-9763-2f2e4c98b94e",
        "JOS-EST_R-L-a17cdfc8-6950-463d-8a7d-866ca89c9a63",
        "MAT-JHN_R-L-6cb8e95e-6762-4094-a506-40164aece009",
        "updated_00FRT_140x210-af6e4329-d010-4280-9ba4-0cdf",
      ],
      other: undefined,
    })
  })
})

describe("the project a migration creates", () => {
  it("is named for the language and is never one of the Codex pipeline's projects", () => {
    // The tags the three Codex projects record.
    expect(["fra", "ara", "hin", "por", undefined].map(bsbProjectName))
      .toEqual(["French BSB", "Arabic BSB", "Hindi BSB", undefined, undefined])
    const legacyId = "mugq7wjujsqpw3vacai7n"
    expect(bsbProjectId(legacyId)).toBe(bsbProjectId(legacyId))
    expect([projectIdFor(legacyId, "local"), projectIdFor(legacyId, "gitlab")])
      .not.toContain(bsbProjectId(legacyId))
  })
  it("maps Codex language tags to Aquilla lane labels whose BCP 47 codes derive cleanly", () => {
    expect(["eng", "en", "fra", "fre", "fr", "ara", "arb", "ar", "hin", "hi", "por", "fr-CA", "French", "custom-tag", "", undefined].map(laneLanguageLabel))
      .toEqual([
        "English", "English",
        "French", "French", "French",
        "Arabic", "Arabic", "Arabic",
        "Hindi", "Hindi",
        "Portuguese", "Canadian French", "French", "custom-tag", undefined, undefined,
      ])
    expect(["eng", "fra", "ara", "hin"].map((tag) => codeForLanguageLabel(laneLanguageLabel(tag))))
      .toEqual(["en", "fr", "ar", "hi"])
  })
})

describe("migrating a Codex study-Bible file", () => {
  it("places translations by Codex's runs, sends the rest through Align styles, and exports", async () => {
    const { pair, original } = await fixture()
    const parsed = await readBiblicaPackage(original.bytes)
    const plan = await planFile({ pair, original, parsed })

    expect(plan.name).toBe("GEN-DEU")
    expect(plan.codexMilestones).toBe(1)
    expect(plan.unpairedCodex).toEqual([])
    // Paired cells keep Codex's ids, so its comments still find them.
    expect(plan.cells.map((cell) => cell.cellId)).toEqual(["codex-1", "codex-2", "codex-3", "codex-4"])
    expect(plan.cells.map((cell) => cell.outcome)).toEqual(["runs", "single", "pending", "runs"])

    // The translator's bold word is in the bold run; the plain run's words are
    // split around the publisher's apostrophe, which stays empty.
    const first = plan.cells[0]!
    const head = first.commits[first.commits.length - 1]!
    expect(slotText(head.valueHtml, 0)).toBe("Noé")
    expect(slotText(head.valueHtml, 2)).toBe("")
    expect(head.value).toBe("Noé construisit l'arche aux premiers jours d'Israël.")
    // Codex's importer wrote an empty first edit; history starts at the draft.
    expect(first.commits.map((commit) => commit.ledgerIndex)).toEqual([1, 2])

    // Neither bold run is left empty, which the app would read as lost bold.
    const fourth = plan.cells[3]!
    expect(fourth.cutInsideWord).toBe(true)
    const bold = [slotText(fourth.commits[0]!.valueHtml, 0), slotText(fourth.commits[0]!.valueHtml, 2)]
    expect(bold.every((text) => text !== undefined && text.length > 0)).toBe(true)
    expect(bold.join("")).toBe("Dieu")

    plan.exportProof = await proveExport(plan)
    expect(plan.exportProof).toEqual({ ok: true, applied: 4 })
    expect(blockers([plan])).toEqual([
      "GEN-DEU: 1 translation(s) are waiting for Align styles (no model configured)",
    ])

    const asked: string[] = []
    await alignPendingCells(plan, parsed, {
      ask: async (messages) => {
        asked.push(messages[messages.length - 1]!.content)
        return JSON.stringify({ slots: [{ i: 0, t: "Sem" }, { i: 1, t: " était son fils." }] })
      },
    })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain("Sem était son fils.")
    const third = plan.cells[2]!
    expect(third.outcome).toBe("model")
    expect(slotText(third.commits[0]!.valueHtml, 0)).toBe("Sem")

    plan.exportProof = await proveExport(plan)
    expect(plan.exportProof).toEqual({ ok: true, applied: 4 })
    expect(blockers([plan])).toEqual([])
  })

  it("writes the file as a native Biblica import and the history as chained commits", async () => {
    const { pair, original } = await fixture()
    const parsed = await readBiblicaPackage(original.bytes)
    const plan = await planFile({ pair, original, parsed })

    const file = fileCreateEvent(plan, OPTIONS)
    expect(file.payload).toMatchObject({
      name: "GEN-DEU",
      fileType: "idml",
      role: "source",
      importFormat: "idml",
      parserVersion: "builtin:biblica-study-notes@1",
      sourceLanguage: "eng",
      targetLanguage: "fra",
      targetTextDirection: "ltr",
    })

    const events = cellEvents(plan, OPTIONS)
    const of = (cellId: string, kind: string): IngestEvent[] => (
      events.filter((event) => event.cellId === cellId && event.kind === kind)
    )
    const [create] = of("codex-1", "source.cell.create")
    // The source is the package's paragraph with its protected runs, not Codex's HTML.
    expect(create!.payload).toMatchObject({
      cellId: "codex-1",
      anchorCellId: null,
      valueHtml: parsed.strings[0]!.originalHtml,
      metadata: { idml: { version: 2 } },
    })
    expect(of("codex-2", "source.cell.create")[0]!.payload).toMatchObject({ anchorCellId: "codex-1" })

    const commits = of("codex-1", "target.cell.commit")
    expect(commits.map((event) => [event.parentId, event.author, event.clientTs])).toEqual([
      [create!.id, "marie", 2000],
      [commits[0]!.id, "marie", 3000],
    ])
    expect(commits.every((event) => (event.payload as { sourceEventId: string }).sourceEventId === create!.id)).toBe(true)

    // Only the live validation of the edit that stands is carried over.
    const validations = of("codex-1", "cell.validate")
    expect(validations.map((event) => [event.author, event.clientTs, event.payload])).toEqual([
      ["paul", 4000, { editEventId: commits[1]!.id }],
    ])
    expect(new Set(events.map((event) => event.id)).size).toBe(events.length)
    expect(events.every((event) => event.fileId === file.fileId)).toBe(true)
  })
})
