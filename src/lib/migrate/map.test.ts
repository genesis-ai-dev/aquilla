import { describe, it, expect, vi } from "vitest"
import { makeIdml } from "../../../packages/idml-roundtrip/src/test-helpers/idml-fixture"
import type { CodexNotebookFile } from "../codex-editor/types"
import { assessIdmlPair } from "./idml"
import { mapFilePairToEvents, collectSpeakers, migratedFileName, type FilePairInput, type MapOptions } from "./map"
import {
  fileIdFor,
  fileVideoSetEventId,
  sourceCellCreateEventId,
  targetCommitEventId,
  validateEventId,
  revalidateEventId,
  REVALIDATION_IDS_SINCE,
} from "./ids"

const OPTS: MapOptions = {
  projectId: "proj-1",
  projectKey: "legacykey",
  sourceLanguage: "eng",
  targetLanguage: "bod",
  fallbackAuthor: "migrate",
  fallbackTs: 1000,
}

// One subtitle cell (source + 2 value-edits = translation history) and one
// milestone (target-only, structural, no edits — never migrated as a pair,
// retracted instead, AQU-930).
function fixture(): FilePairInput {
  const source: CodexNotebookFile = {
    metadata: { id: "f", originalName: "f" },
    cells: [
      { kind: 2, languageId: "html", value: "<p>Hello</p>", metadata: { id: "cue1", type: "text" } },
    ],
  }
  const target: CodexNotebookFile = {
    metadata: { id: "f", originalName: "f" },
    cells: [
      { kind: 2, languageId: "html", value: "1", metadata: { id: "ms1", type: "milestone" } },
      {
        kind: 2,
        languageId: "html",
        value: "<p>བཀྲ་ཤིས།</p>",
        metadata: {
          id: "cue1",
          type: "text",
          edits: [
            { author: "wendilord", timestamp: 200, type: "user-edit", editMap: ["value"], value: "<p>draft</p>" },
            { author: "wendilord", timestamp: 100, type: "user-edit", editMap: ["metadata", "cellLabel"], value: "1:1" },
            {
              author: "randall",
              timestamp: 300,
              type: "user-edit",
              editMap: ["value"],
              value: "<p>བཀྲ་ཤིས།</p>",
              validatedBy: [
                { username: "reviewer1", creationTimestamp: 350, updatedTimestamp: 350, isDeleted: false },
                { username: "gone", creationTimestamp: 360, updatedTimestamp: 360, isDeleted: true },
              ],
            },
          ],
        },
      },
    ],
  }
  return { relPath: "TheChosen_101", name: "TheChosen_101", source, target }
}

describe("mapFilePairToEvents", () => {
  it("migrates legacy Codex IDML as the canonical v2 file/cell/HTML contract", async () => {
    const sourceBlockXml = [
      '<ParagraphStyleRange Self="p1" AppliedParagraphStyle="ParagraphStyle/Body">',
      '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Bold"><Content>Hello</Content></CharacterStyleRange>',
      "</ParagraphStyleRange>",
    ].join("")
    const legacyHtml = [
      '<p class="indesign-paragraph" data-paragraph-style="ParagraphStyle/Body" data-story-id="u1" data-segment-count="1">',
      '<span class="idml-segment" data-segment-index="0" data-character-style="CharacterStyle/Bold">Hello</span>',
      "</p>",
    ].join("")
    const targetHtml = legacyHtml.replace(">Hello</span>", ">Bonjour</span>")
    const metadata = {
      id: "idml-cell",
      type: "text" as const,
      storyId: "u1",
      paragraphId: "p1",
      data: {
        idmlStructure: {
          storyId: "u1",
          paragraphId: "p1",
          contentSegments: ["Hello"],
          contentSegmentCount: 1,
          contentSegmentBreakBefore: [false],
          sourceBlockXml,
          paragraphStyleRange: { appliedParagraphStyle: "ParagraphStyle/Body" },
        },
        relationships: { parentStory: "u1", storyOrder: 0, paragraphOrder: 0 },
      },
    }
    const pair: FilePairInput = {
      relPath: "brochure",
      name: "brochure",
      source: {
        metadata: { id: "f", originalName: "brochure.idml" },
        cells: [{ kind: 2, languageId: "html", value: legacyHtml, metadata }],
      },
      target: {
        metadata: { id: "f", originalName: "brochure.idml" },
        cells: [{
          kind: 2,
          languageId: "html",
          value: targetHtml,
          metadata: {
            ...metadata,
            edits: [{
              author: "translator",
              timestamp: 123,
              type: "user-edit",
              editMap: ["value"],
              value: targetHtml,
            }],
          },
        }],
      },
    }

    const original = await makeIdml({
      "designmap.xml": [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<idPkg:DesignMap xmlns:idPkg="urn:adobe:ns:indesign/idml/1.0/packaging">',
        '<idPkg:Story src="Stories/Story_u1.xml"/>',
        "</idPkg:DesignMap>",
      ].join(""),
      "Stories/Story_u1.xml": [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<idPkg:Story xmlns:idPkg="urn:adobe:ns:indesign/idml/1.0/packaging">',
        '<Story Self="u1">',
        sourceBlockXml,
        "</Story>",
        "</idPkg:Story>",
      ].join(""),
      "Stories/Story_u3.xml": null,
      "Stories/Story_u9.xml": null,
      "Resources/TextVariables.xml": null,
    })
    const assessment = await assessIdmlPair(pair, original)
    expect(assessment.readiness).toBe("native-ready")
    const events = mapFilePairToEvents(pair, {
      ...OPTS,
      idmlAssessment: assessment,
    })
    const file = events.find((event) => event.kind === "file.create")!
    expect(file.payload).toMatchObject({
      fileType: "idml",
      kind: "idml",
      importFormat: "idml",
      parserVersion: "builtin:idml-roundtrip@2",
      importManifest: { profileVersion: "2", fidelity: "content-only" },
    })

    const source = events.find((event) => event.kind === "source.cell.create")!
    expect(source.payload.valueHtml).toContain('data-idml-version="2"')
    expect(source.payload.metadata).toMatchObject({
      idml: { version: 2, slotCount: 1 },
      aquillaImport: {
        profileId: "builtin:idml-roundtrip",
        profileVersion: "2",
        sourceLocator: {
          kind: "idml",
          memberPath: "Stories/Story_u1.xml",
          elementId: "p1",
        },
      },
      legacyCodex: { idmlStructure: { storyId: "u1", paragraphId: "p1" } },
    })

    const target = events.find((event) => event.kind === "target.cell.commit")!
    expect(target.payload.valueHtml).toContain('data-idml-slot="0"')
    expect(target.payload.valueHtml).toContain("Bonjour")
    expect(target.payload.valueHtml).not.toContain("idml-segment")

    const sourceOnlyPair = structuredClone(pair)
    sourceOnlyPair.target!.cells = []
    const sourceOnlyAssessment = await assessIdmlPair(sourceOnlyPair, original)
    expect(sourceOnlyAssessment.readiness).toBe("native-ready")
    const sourceOnlyEvents = mapFilePairToEvents(sourceOnlyPair, {
      ...OPTS,
      idmlAssessment: sourceOnlyAssessment,
    })
    expect(sourceOnlyEvents.filter((event) => event.kind === "source.cell.create")).toHaveLength(1)
    expect(sourceOnlyEvents.find((event) => event.kind === "source.cell.create")!.payload.valueHtml)
      .toContain('data-idml-version="2"')

    const invalidPair = structuredClone(pair)
    const invalidTarget = invalidPair.target!.cells[0]!
    invalidTarget.value = targetHtml.replace('data-segment-index="0"', 'data-segment-index="9"')
    invalidTarget.metadata.edits![0]!.value = invalidTarget.value
    const invalidAssessment = await assessIdmlPair(invalidPair, original)
    expect(invalidAssessment.readiness).toBe("unsupported-legacy-html")
    const invalidEvents = mapFilePairToEvents(invalidPair, {
      ...OPTS,
      idmlAssessment: invalidAssessment,
    })
    expect(invalidEvents.find((event) => event.kind === "file.create")!.payload)
      .toMatchObject({
        importManifest: {
          warningCounts: { "unsupported-legacy-html": 1 },
        },
      })
    expect(invalidEvents.find((event) => event.kind === "source.cell.create")!.payload.metadata)
      .toMatchObject({
        idmlMigration: { readiness: "unsupported-legacy-html" },
      })
    // AQU-1780: the file's diagnostics are counted per cell, never copied.
    expect(invalidAssessment.diagnostics.length).toBeGreaterThan(0)
    const invalidSource = invalidEvents.find((event) => event.kind === "source.cell.create")!
    expect((invalidSource.payload.metadata as { idmlMigration?: unknown }).idmlMigration)
      .toEqual({
        version: 2,
        readiness: "unsupported-legacy-html",
        diagnosticCount: invalidAssessment.diagnostics.length,
      })
    expect(invalidEvents.find((event) => event.kind === "target.cell.commit")!.payload.valueHtml)
      .toContain('data-segment-index="9"')
  })

  // AQU-1196: `files.book_code` is what the sidebar's OT/NT grouping,
  // re-import collision matching and server-side rollups read. A migrated file
  // is named by its `.codex` stem, so a Scripture file's name IS a bare USFM
  // code — stamp it on file.create instead of leaving the column NULL and
  // making every reader guess from the name.
  describe("bookCode on file.create (AQU-1196)", () => {
    const named = (name: string, originalName = name): FilePairInput => ({
      relPath: name,
      name,
      source: {
        metadata: { id: "f", originalName },
        cells: [{ kind: 2, languageId: "html", value: "<p>x</p>", metadata: { id: "c1", type: "text" } }],
      },
    })
    const fileCreatePayload = (pair: FilePairInput) =>
      mapFilePairToEvents(pair, OPTS).find((e) => e.kind === "file.create")!.payload

    it("carries the code when the stem is a known book code", () => {
      expect(fileCreatePayload(named("1CH"))).toMatchObject({ fileType: "codex", bookCode: "1CH" })
      // Codex stems are upper-case, but a lower-case one still names its book.
      expect(fileCreatePayload(named("mat"))).toMatchObject({ bookCode: "MAT" })
    })

    it("omits it for a stem that is not a book code", () => {
      // `intro` and other paratext must stay NULL — the fuzzy file-name
      // detector would read a code out of stems like this one.
      expect(fileCreatePayload(named("intro"))).not.toHaveProperty("bookCode")
      expect(fileCreatePayload(named("TheChosen_101"))).not.toHaveProperty("bookCode")
      expect(fileCreatePayload(named("GEN1-source"))).not.toHaveProperty("bookCode")
    })

    it("omits it for an IDML pair, book-code-shaped name or not", () => {
      // An IDML pair is a layout document; it is never Scripture.
      const payload = fileCreatePayload(named("GEN", "GEN.idml"))
      expect(payload).toMatchObject({ fileType: "idml" })
      expect(payload).not.toHaveProperty("bookCode")
    })
  })

  it("emits file.create + per-cell source.create + per-value-edit target.commit", () => {
    const ev = mapFilePairToEvents(fixture(), OPTS)
    const kinds = ev.map((e) => e.kind)
    expect(kinds.filter((k) => k === "file.create")).toHaveLength(1)
    // cue1 only — the ms1 milestone is a marker, never a pair (AQU-930).
    expect(kinds.filter((k) => k === "source.cell.create")).toHaveLength(1)
    // cue1 has 2 value-edits; the cellLabel edit is ignored; milestone gets none.
    expect(kinds.filter((k) => k === "target.cell.commit")).toHaveLength(2)
  })

  it("never migrates milestone cells as pairs; retracts them so re-runs purge old rows (AQU-930)", () => {
    // m1 (milestone) → v1 (live) → m2 (milestone) → v2 (live). Milestones must
    // produce no create/commit on either lane, must carry two-lane retractions
    // (they live in the target notebook) so a project migrated before the fix
    // is purged on re-run, and must not advance the anchor chain.
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "1", metadata: { id: "m1", type: "milestone" } },
          { kind: 2, languageId: "html", value: "<p>a</p>", metadata: { id: "v1", type: "text" } },
          { kind: 2, languageId: "html", value: "2", metadata: { id: "m2", type: "milestone" } },
          { kind: 2, languageId: "html", value: "<p>b</p>", metadata: { id: "v2", type: "text" } },
        ],
      },
    }
    const ev = mapFilePairToEvents(pair, OPTS)
    for (const id of ["m1", "m2"]) {
      expect(ev.some((e) => e.cellId === id && e.kind === "source.cell.create")).toBe(false)
      expect(ev.some((e) => e.cellId === id && e.kind === "target.cell.commit")).toBe(false)
      expect(ev.some((e) => e.cellId === id && e.kind === "source.cell.delete")).toBe(true)
      expect(ev.some((e) => e.cellId === id && e.kind === "target.cell.delete")).toBe(true)
    }
    const creates = ev.filter((e) => e.kind === "source.cell.create")
    expect(creates.map((e) => e.cellId)).toEqual(["v1", "v2"])
    // v1 opens the chain (m1 skipped); v2 anchors to v1 (m2 skipped).
    expect(creates[0]!.payload.anchorCellId).toBeNull()
    expect(creates[1]!.payload.anchorCellId).toBe("v1")
  })

  it("emits no target retraction for a milestone present only on the source side (AQU-930)", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      source: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "1", metadata: { id: "m1", type: "milestone" } },
        ],
      },
    }
    const ev = mapFilePairToEvents(pair, OPTS)
    expect(ev.some((e) => e.cellId === "m1" && e.kind === "source.cell.delete")).toBe(true)
    expect(ev.some((e) => e.kind === "target.cell.delete")).toBe(false)
  })

  it("preserves original author + legacy timestamp per edit", () => {
    const ev = mapFilePairToEvents(fixture(), OPTS)
    const commits = ev.filter((e) => e.kind === "target.cell.commit")
    expect(commits.map((c) => ({ a: c.author, t: c.clientTs }))).toEqual([
      { a: "wendilord", t: 200 },
      { a: "randall", t: 300 },
    ])
  })

  it("chains the target history: first parent = source create, then prior commit; sourceEventId pins all", () => {
    const ev = mapFilePairToEvents(fixture(), OPTS)
    const fileId = fileIdFor(OPTS.projectKey, "TheChosen_101")
    const srcId = sourceCellCreateEventId(OPTS.projectId, fileId, "cue1")
    const c0 = targetCommitEventId(OPTS.projectId, fileId, "cue1", 0)
    const c2 = targetCommitEventId(OPTS.projectId, fileId, "cue1", 2)
    const commits = ev.filter((e) => e.cellId === "cue1" && e.kind === "target.cell.commit")
    expect(commits[0].id).toBe(c0)
    expect(commits[0].parentId).toBe(srcId)
    expect(commits[1].id).toBe(c2)
    expect(commits[1].parentId).toBe(c0)
    for (const c of commits) expect(c.payload.sourceEventId).toBe(srcId)
  })

  it("strips HTML into value and keeps the rich html in valueHtml", () => {
    const ev = mapFilePairToEvents(fixture(), OPTS)
    const lastCommit = ev.filter((e) => e.kind === "target.cell.commit").at(-1)!
    expect(lastCommit.payload.value).toBe("བཀྲ་ཤིས།")
    expect(lastCommit.payload.valueHtml).toBe("<p>བཀྲ་ཤིས།</p>")
  })

  it("decodes HTML entities into the plain-text value, keeps rich html raw (AQU-674)", () => {
    // Reproduces the Codex→Aquilla data shape that surfaced literal `&nbsp;`
    // in migrated Arabic (Algerian) target text: the HTML carries entities
    // that must NOT survive as literal ASCII in the tags-stripped `value`.
    const input = fixture()
    input.target!.cells[1].metadata.edits![2].value = "<p>فِي&nbsp;ٱلْبَدْءِ&nbsp;&amp;خَلَقَ</p>"
    const ev = mapFilePairToEvents(input, OPTS)
    const lastCommit = ev.filter((e) => e.kind === "target.cell.commit").at(-1)!
    // Plain value is entity-free (spaces separate the words, & is decoded once).
    expect(lastCommit.payload.value).toBe("فِي ٱلْبَدْءِ &خَلَقَ")
    expect(lastCommit.payload.value).not.toMatch(/&[a-z]+;/i)
    // The rich html retains the original entities for HTML rendering.
    expect(lastCommit.payload.valueHtml).toBe("<p>فِي&nbsp;ٱلْبَدْءِ&nbsp;&amp;خَلَقَ</p>")
  })

  it("keeps a Codex footnote in the committed plain text and html (AQU-2735)", () => {
    const note = "Yesu Anó Tuhe, Robbi Bapó Dio dale hubunge hó istimewo."
    const input = fixture()
    input.target!.cells[1].metadata.edits![2].value =
      `<p>nené moye Dio.<sup data-footnote="&lt;p&gt;${note}&lt;/p&gt;" class="footnote-marker">1</sup></p>`
    const ev = mapFilePairToEvents(input, OPTS)
    const lastCommit = ev.filter((e) => e.kind === "target.cell.commit").at(-1)!
    const usfm = `\\f + \\ft ${note}\\f*`
    expect(lastCommit.payload.value).toBe(`nené moye Dio.${usfm}`)
    expect(lastCommit.payload.valueHtml).toBe(`<p>nené moye Dio.${usfm}</p>`)
    expect(lastCommit.payload.valueHtml).not.toContain("data-footnote")
  })

  it("is idempotent: identical input → byte-identical event stream", () => {
    expect(mapFilePairToEvents(fixture(), OPTS)).toEqual(mapFilePairToEvents(fixture(), OPTS))
  })

  it("emits cell.validate only for non-deleted validators on the head commit", () => {
    const ev = mapFilePairToEvents(fixture(), OPTS)
    const validates = ev.filter((e) => e.kind === "cell.validate")
    expect(validates).toHaveLength(1) // reviewer1; 'gone' is soft-deleted
    const fileId = fileIdFor(OPTS.projectKey, "TheChosen_101")
    const head = targetCommitEventId(OPTS.projectId, fileId, "cue1", 2)
    expect(validates[0].author).toBe("reviewer1")
    expect(validates[0].payload).toMatchObject({ editEventId: head })
  })

  it("falls back to fallbackAuthor for cell.validate when the validator has no username (AQU-TBD, project 65)", () => {
    // Reproduces the shape from `the-chosen/portuguese_pt`: validator entries
    // whose username never got recorded. sync-worker's migrate-ingest route
    // rejects the whole chunk on `undefined` author, so this must never
    // surface as a bare `undefined`.
    const input = fixture()
    const headEdit = input.target!.cells[1].metadata.edits![2]
    headEdit.validatedBy = [
      { username: undefined as unknown as string, creationTimestamp: 400, updatedTimestamp: 400, isDeleted: false },
    ]
    const ev = mapFilePairToEvents(input, OPTS)
    const validates = ev.filter((e) => e.kind === "cell.validate")
    expect(validates).toHaveLength(1)
    expect(validates[0].author).toBe(OPTS.fallbackAuthor)
    expect(typeof validates[0].id).toBe("string")
    expect(validates[0].id.length).toBeGreaterThan(0)
  })

  it("keeps ids unique across two validators on the same cell that both lack a username", () => {
    const input = fixture()
    const headEdit = input.target!.cells[1].metadata.edits![2]
    headEdit.validatedBy = [
      { username: "" as unknown as string, creationTimestamp: 400, updatedTimestamp: 400, isDeleted: false },
      { username: "" as unknown as string, creationTimestamp: 450, updatedTimestamp: 450, isDeleted: false },
    ]
    const ev = mapFilePairToEvents(input, OPTS)
    const validates = ev.filter((e) => e.kind === "cell.validate")
    expect(validates).toHaveLength(2)
    expect(validates[0].id).not.toBe(validates[1].id)
    expect(validates[0].author).toBe(OPTS.fallbackAuthor)
    expect(validates[1].author).toBe(OPTS.fallbackAuthor)
  })

  it("skips (and warns once) a validation with no username and no creationTimestamp", () => {
    const input = fixture()
    const headEdit = input.target!.cells[1].metadata.edits![2]
    headEdit.validatedBy = [
      { username: undefined as unknown as string, creationTimestamp: undefined as unknown as number, updatedTimestamp: 0, isDeleted: false },
    ]
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    const ev = mapFilePairToEvents(input, OPTS)
    const validates = ev.filter((e) => e.kind === "cell.validate")
    expect(validates).toHaveLength(0)
    expect(warnSpy).toHaveBeenCalledTimes(1)
    warnSpy.mockRestore()
  })

  it("does not change mapping output for a normal validation with a username (byte-identical to fixture baseline)", () => {
    const before = mapFilePairToEvents(fixture(), OPTS)
    const after = mapFilePairToEvents(fixture(), OPTS)
    expect(after).toEqual(before)
    const validates = after.filter((e) => e.kind === "cell.validate")
    expect(validates).toHaveLength(1)
    expect(validates[0].author).toBe("reviewer1")
  })

  describe("a validator signing off a later edit of a verse they validated before", () => {
    const fileId = fileIdFor(OPTS.projectKey, "TheChosen_101")
    const AFTER = REVALIDATION_IDS_SINCE + 60_000
    const vote = (username: string, at: number, isDeleted = false) =>
      ({ username, creationTimestamp: at, updatedTimestamp: at, isDeleted })
    const validatesOf = (input: FilePairInput) =>
      mapFilePairToEvents(input, OPTS).filter((e) => e.kind === "cell.validate")
    /** The fixture's verse: value edits at indexes 0 and 2, index 2 the head. */
    const withVotes = (first: ReturnType<typeof vote>[], head: ReturnType<typeof vote>[]): FilePairInput => {
      const input = fixture()
      const edits = input.target!.cells[1].metadata.edits!
      edits[0].validatedBy = first
      edits[2].validatedBy = head
      return input
    }

    it("keeps the id a first sign-off has always had", () => {
      const [validate] = validatesOf(withVotes([], [vote("reviewer1", AFTER)]))
      expect(validate.id).toBe(validateEventId(OPTS.projectId, fileId, "cue1", "reviewer1"))
    })

    it("gives the later sign-off an id of its own, on the head commit", () => {
      const [validate] = validatesOf(withVotes([vote("reviewer1", AFTER - 5000)], [vote("reviewer1", AFTER)]))
      expect(validate.id).toBe(revalidateEventId(OPTS.projectId, fileId, "cue1", "reviewer1", 2))
      expect(validate.id).not.toBe(validateEventId(OPTS.projectId, fileId, "cue1", "reviewer1"))
      expect(validate.payload).toMatchObject({ editEventId: targetCommitEventId(OPTS.projectId, fileId, "cue1", 2) })
    })

    // The regression. A verse is imported validated; it is then edited and the
    // same reviewer validates the new text. Before, the second import derived
    // the first validation's id again, the ingest dropped it as a replay, and
    // the verse read unvalidated in Aquilla from then on.
    it("is not swallowed as a replay of the first sign-off on the next import", () => {
      const firstImport = fixture()
      firstImport.target!.cells[1].metadata.edits!.splice(2, 1)
      firstImport.target!.cells[1].metadata.edits![0].validatedBy = [vote("reviewer1", AFTER - 5000)]
      const seen = new Set(mapFilePairToEvents(firstImport, OPTS).map((e) => e.id))
      expect(seen.has(validateEventId(OPTS.projectId, fileId, "cue1", "reviewer1"))).toBe(true)

      const secondImport = mapFilePairToEvents(
        withVotes([vote("reviewer1", AFTER - 5000)], [vote("reviewer1", AFTER)]),
        OPTS,
      )
      const fresh = secondImport.filter((e) => !seen.has(e.id))
      expect(fresh.map((e) => e.kind)).toEqual(["target.cell.commit", "cell.validate"])
      expect(fresh[1].payload).toMatchObject({ editEventId: fresh[0].id })
    })

    it("counts an earlier sign-off the validator has since withdrawn", () => {
      // The first id may have been ingested while that entry was still live.
      const [validate] = validatesOf(withVotes([vote("reviewer1", AFTER - 5000, true)], [vote("reviewer1", AFTER)]))
      expect(validate.id).toBe(revalidateEventId(OPTS.projectId, fileId, "cue1", "reviewer1", 2))
    })

    it("leaves a different validator's first sign-off on that edit alone", () => {
      const validates = validatesOf(
        withVotes([vote("reviewer1", AFTER - 5000)], [vote("reviewer1", AFTER), vote("reviewer2", AFTER)]),
      )
      expect(validates.map((v) => v.id)).toEqual([
        revalidateEventId(OPTS.projectId, fileId, "cue1", "reviewer1", 2),
        validateEventId(OPTS.projectId, fileId, "cue1", "reviewer2"),
      ])
    })

    it("does not re-derive sign-offs made before the cutoff, whatever edit they are on", () => {
      const before = REVALIDATION_IDS_SINCE - 1
      const [validate] = validatesOf(withVotes([vote("reviewer1", before - 5000)], [vote("reviewer1", before)]))
      expect(validate.id).toBe(validateEventId(OPTS.projectId, fileId, "cue1", "reviewer1"))
    })
  })

  it("emits startMs/endMs from legacy timecodes (seconds→ms), keeping cellLabel OUT of canonicalRef", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          {
            kind: 2,
            languageId: "html",
            value: "<p>hi</p>",
            metadata: {
              id: "cueX",
              type: "text",
              cellLabel: "MARY MAGDALENE",
              data: { startTime: 74.658, endTime: 74.908, globalReferences: [] },
              edits: [{ author: "a", timestamp: 1, type: "user-edit", editMap: ["value"], value: "<p>hi</p>" }],
            },
          },
        ],
      },
    }
    const create = mapFilePairToEvents(pair, OPTS).find((e) => e.kind === "source.cell.create")!
    expect(create.payload.startMs).toBe(74658)
    expect(create.payload.endMs).toBe(74908)
    // the character name lives in cellLabel → cast, NOT canonical_ref
    expect(create.payload.canonicalRef).toBeUndefined()
  })

  it("does not recreate cells deleted in Codex, retracts them, and does not anchor through them", () => {
    // c1 (live) → c2 (deleted in Codex) → c3 (live). c3 must anchor to c1, c2
    // must never be recreated, and c2 must carry an explicit retraction so a
    // re-migration purges a row an earlier migration already created
    // (AQU-673 no-recreate + AQU-747 retraction).
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "<p>a</p>", metadata: { id: "c1", type: "text" } },
          { kind: 2, languageId: "html", value: "<p>b</p>", metadata: { id: "c2", type: "text", data: { deleted: true } } },
          { kind: 2, languageId: "html", value: "<p>c</p>", metadata: { id: "c3", type: "text" } },
        ],
      },
    }
    const ev = mapFilePairToEvents(pair, OPTS)
    const creates = ev.filter((e) => e.kind === "source.cell.create")
    expect(creates.map((e) => e.cellId)).toEqual(["c1", "c3"]) // c2 not recreated
    // c2 is never recreated on either lane...
    expect(ev.some((e) => e.cellId === "c2" && e.kind === "source.cell.create")).toBe(false)
    expect(ev.some((e) => e.cellId === "c2" && e.kind === "target.cell.commit")).toBe(false)
    // ...but IS explicitly retracted on both lanes so a re-run removes an
    // already-migrated row (c2 lives in the target notebook, so a target lane
    // was migrated too).
    expect(ev.some((e) => e.cellId === "c2" && e.kind === "source.cell.delete")).toBe(true)
    expect(ev.some((e) => e.cellId === "c2" && e.kind === "target.cell.delete")).toBe(true)
    // c3 anchors to the prior LIVE cell (c1), not the deleted c2.
    const c3create = creates.find((e) => e.cellId === "c3")!
    expect(c3create.payload.anchorCellId).toBe("c1")
  })

  it("retraction ids are deterministic so a re-migration dedupes (AQU-747 idempotency)", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "<p>b</p>", metadata: { id: "c2", type: "text", data: { deleted: true } } },
        ],
      },
    }
    const a = mapFilePairToEvents(pair, OPTS)
    const b = mapFilePairToEvents(pair, OPTS)
    const idsOf = (ev: typeof a) =>
      ev.filter((e) => e.kind.endsWith("cell.delete")).map((e) => `${e.kind}:${e.id}`)
    // Same seeds → identical ids on re-run → INSERT OR IGNORE makes it a no-op.
    expect(idsOf(a)).toEqual(idsOf(b))
    expect(idsOf(a).length).toBe(2) // one source + one target retraction
  })

  it("emits no target retraction for a deleted source-only cell (AQU-747)", () => {
    // Deleted cell present only on the SOURCE side: retract the source lane, but
    // never emit a target delete for a lane that was never migrated.
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      source: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "<p>b</p>", metadata: { id: "c2", type: "text", data: { deleted: true } } },
        ],
      },
    }
    const ev = mapFilePairToEvents(pair, OPTS)
    expect(ev.some((e) => e.cellId === "c2" && e.kind === "source.cell.delete")).toBe(true)
    expect(ev.some((e) => e.kind === "target.cell.delete")).toBe(false)
  })

  it("treats deletion recorded in the edit ledger as latest-edit-wins (delete then restore = present)", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          // deleted at ts 10, restored at ts 20 → still present.
          {
            kind: 2,
            languageId: "html",
            value: "<p>restored</p>",
            metadata: {
              id: "keep",
              type: "text",
              data: { deleted: true },
              edits: [
                { author: "a", timestamp: 10, type: "user-edit", editMap: ["metadata", "data", "deleted"], value: true },
                { author: "a", timestamp: 20, type: "user-edit", editMap: ["metadata", "data", "deleted"], value: false },
              ],
            },
          },
          // deleted at ts 30 with no later restore → dropped, even though
          // data.deleted was left false on the materialized cell.
          {
            kind: 2,
            languageId: "html",
            value: "<p>gone</p>",
            metadata: {
              id: "drop",
              type: "text",
              data: { deleted: false },
              edits: [
                { author: "a", timestamp: 30, type: "user-edit", editMap: ["metadata", "data", "deleted"], value: true },
              ],
            },
          },
        ],
      },
    }
    const ev = mapFilePairToEvents(pair, OPTS)
    const ids = ev.filter((e) => e.kind === "source.cell.create").map((e) => e.cellId)
    expect(ids).toEqual(["keep"])
    // The restored cell is created, never retracted; the still-deleted cell is
    // retracted, never created (AQU-747).
    expect(ev.some((e) => e.cellId === "keep" && e.kind === "source.cell.delete")).toBe(false)
    expect(ev.some((e) => e.cellId === "drop" && e.kind === "source.cell.delete")).toBe(true)
    expect(ev.some((e) => e.cellId === "drop" && e.kind === "source.cell.create")).toBe(false)
  })

  it("collectSpeakers skips cells deleted in Codex", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "x", metadata: { id: "c1", type: "text", cellLabel: "MARY MAGDALENE" } },
          { kind: 2, languageId: "html", value: "y", metadata: { id: "c2", type: "text", cellLabel: "PETER", data: { deleted: true } } },
        ],
      },
    }
    expect(collectSpeakers(pair)).toEqual([{ cellId: "c1", speaker: "MARY MAGDALENE" }])
  })

  it("collectSpeakers maps each cell's cellLabel to a speaker", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "x", metadata: { id: "c1", type: "text", cellLabel: "MARY MAGDALENE" } },
          { kind: 2, languageId: "html", value: "y", metadata: { id: "c2", type: "text" } },
        ],
      },
    }
    expect(collectSpeakers(pair)).toEqual([{ cellId: "c1", speaker: "MARY MAGDALENE" }])
  })

  it("never migrates merged-away cells; retracts them like deleted ones (AQU-944)", () => {
    // v1 (live) → m (merged into v1) → v2 (live). The absorbed cell must not
    // become a pair (its content lives in the survivor), must carry two-lane
    // retractions, and must not advance the anchor chain.
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "<p>a b</p>", metadata: { id: "v1", type: "text" } },
          { kind: 2, languageId: "html", value: "<p>b</p>", metadata: { id: "m", type: "text", data: { merged: true } } },
          { kind: 2, languageId: "html", value: "<p>c</p>", metadata: { id: "v2", type: "text" } },
        ],
      },
    }
    const ev = mapFilePairToEvents(pair, OPTS)
    expect(ev.some((e) => e.cellId === "m" && e.kind === "source.cell.create")).toBe(false)
    expect(ev.some((e) => e.cellId === "m" && e.kind === "target.cell.commit")).toBe(false)
    expect(ev.some((e) => e.cellId === "m" && e.kind === "source.cell.delete")).toBe(true)
    expect(ev.some((e) => e.cellId === "m" && e.kind === "target.cell.delete")).toBe(true)
    const creates = ev.filter((e) => e.kind === "source.cell.create")
    expect(creates.map((e) => e.cellId)).toEqual(["v1", "v2"])
    expect(creates[1]!.payload.anchorCellId).toBe("v1")
  })

  it("treats merge recorded in the edit ledger as latest-edit-wins (merge then unmerge = present)", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          // merged at ts 10, unmerged at ts 20 → still a normal pair even
          // though the materialized flag was left true.
          {
            kind: 2,
            languageId: "html",
            value: "<p>kept</p>",
            metadata: {
              id: "keep",
              type: "text",
              data: { merged: true },
              edits: [
                { author: "a", timestamp: 10, type: "user-edit", editMap: ["metadata", "data", "merged"], value: true },
                { author: "a", timestamp: 20, type: "user-edit", editMap: ["metadata", "data", "merged"], value: false },
              ],
            },
          },
        ],
      },
    }
    const ev = mapFilePairToEvents(pair, OPTS)
    expect(ev.some((e) => e.cellId === "keep" && e.kind === "source.cell.create")).toBe(true)
    expect(ev.some((e) => e.cellId === "keep" && e.kind === "source.cell.delete")).toBe(false)
  })

  it("collectSpeakers skips merged-away cells (AQU-944)", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "x", metadata: { id: "c1", type: "text", cellLabel: "MARY MAGDALENE" } },
          { kind: 2, languageId: "html", value: "y", metadata: { id: "c2", type: "text", cellLabel: "PETER", data: { merged: true } } },
        ],
      },
    }
    expect(collectSpeakers(pair)).toEqual([{ cellId: "c1", speaker: "MARY MAGDALENE" }])
  })

  it("collectSpeakers skips milestone cells — a chapter label is not a speaker (AQU-930)", () => {
    const pair: FilePairInput = {
      relPath: "F",
      name: "F",
      target: {
        metadata: { id: "f", originalName: "f" },
        cells: [
          { kind: 2, languageId: "html", value: "1", metadata: { id: "m1", type: "milestone", cellLabel: "1" } },
          { kind: 2, languageId: "html", value: "x", metadata: { id: "c1", type: "text", cellLabel: "MARY MAGDALENE" } },
        ],
      },
    }
    expect(collectSpeakers(pair)).toEqual([{ cellId: "c1", speaker: "MARY MAGDALENE" }])
  })
})

// AQU-2211: a migrated file lands with the type it had in Codex. The notebook
// names its importer (`importerType`); older notebooks only have the uploaded
// file's name, and some have neither — those stay `codex`, as every migrated
// file did before.
describe("fileType from the Codex notebook (AQU-2211)", () => {
  type Metadata = CodexNotebookFile["metadata"]
  const pairWith = (
    metadata: Partial<Metadata>,
    opts: { name?: string; sourceMetadata?: Partial<Metadata> } = {},
  ): FilePairInput => {
    const name = opts.name ?? "TheChosen_101"
    const cells: CodexNotebookFile["cells"] = [
      { kind: 2, languageId: "html", value: "<p>x</p>", metadata: { id: "c1", type: "text" } },
    ]
    return {
      relPath: name,
      name,
      source: { metadata: { id: "f", originalName: name, ...opts.sourceMetadata }, cells },
      target: { metadata: { id: "f", originalName: name, ...metadata }, cells },
    }
  }
  const fileCreate = (pair: FilePairInput) =>
    mapFilePairToEvents(pair, OPTS).find((e) => e.kind === "file.create")!.payload

  it.each([
    ["usfm", "usfm"],
    ["usfm-experimental", "usfm"],
    ["paratext", "usfm"],
    ["ebible", "ebible"],
    ["ebibleCorpus", "ebible"],
    ["obs", "obs"],
    ["audio", "audio"],
    ["markdown", "md"],
    ["plaintext", "txt"],
    ["spreadsheet", "xlsx"],
    ["spreadsheet-csv", "csv"],
    ["spreadsheet-tsv", "tsv"],
    ["tms", "tmx"],
    ["docx", "docx"],
    ["docx-roundtrip", "docx"],
  ])("importerType %s lands as %s", (importerType, fileType) => {
    expect(fileCreate(pairWith({ importerType }))).toMatchObject({ fileType })
  })

  it("subtitles: VTT, SRT or SBV by the uploaded file's name, VTT when the name does not say", () => {
    expect(fileCreate(pairWith({ importerType: "subtitles", originalName: "TheChosen_101_en_5&2.vtt" })))
      .toMatchObject({ fileType: "vtt" })
    expect(fileCreate(pairWith({ importerType: "subtitles", originalName: "episode.srt" })))
      .toMatchObject({ fileType: "srt" })
    expect(fileCreate(pairWith({ importerType: "subtitles", originalFileName: "episode.sbv", originalName: "episode" })))
      .toMatchObject({ fileType: "sbv" })
    expect(fileCreate(pairWith({ importerType: "subtitles" }))).toMatchObject({ fileType: "vtt" })
  })

  it("the importer wins over the file name — an OBS story is named 01.md in Codex", () => {
    expect(fileCreate(pairWith({ importerType: "obs", originalName: "01.md" }))).toMatchObject({ fileType: "obs" })
  })

  it("no importerType: the extension of originalFileName, then of originalName", () => {
    expect(fileCreate(pairWith({ originalFileName: "mydoc.docx", originalName: "mydoc" })))
      .toMatchObject({ fileType: "docx" })
    expect(fileCreate(pairWith({ originalName: "41MATBENA18.SFM" }))).toMatchObject({ fileType: "usfm" })
    expect(fileCreate(pairWith({ originalName: "README.md" }))).toMatchObject({ fileType: "md" })
    expect(fileCreate(pairWith({ originalName: "104 - Rick Line 1 _12345.wav" }))).toMatchObject({ fileType: "audio" })
    expect(fileCreate(pairWith({ originalName: "test-example.tmx" }))).toMatchObject({ fileType: "tmx" })
  })

  it("neither importerType nor a usable name: stays codex", () => {
    expect(fileCreate(pairWith({ originalName: "1CH" }, { name: "1CH" }))).toMatchObject({ fileType: "codex" })
    expect(fileCreate(pairWith({ originalName: "   " }))).toMatchObject({ fileType: "codex" })
    expect(fileCreate(pairWith({ originalName: "notes.pdf" }))).toMatchObject({ fileType: "codex" })
  })

  it("an importer Aquilla has no type for stays codex, whatever the name says", () => {
    // macula / biblica / pdf / smart-segmenter have no Aquilla counterpart yet,
    // and a newer importer this build has never heard of is in the same
    // position. The importer is the stronger signal, so the name is not read.
    expect(fileCreate(pairWith({ importerType: "macula", originalName: "1CH.macula" }, { name: "1CH" })))
      .toMatchObject({ fileType: "codex" })
    expect(fileCreate(pairWith({ importerType: "pdf", originalName: "paper.pdf" }))).toMatchObject({ fileType: "codex" })
    expect(fileCreate(pairWith({ importerType: "smart-segmenter", originalName: "notes.docx" })))
      .toMatchObject({ fileType: "codex" })
    expect(fileCreate(pairWith({ importerType: "something-newer", originalName: "notes.docx" })))
      .toMatchObject({ fileType: "codex" })
  })

  it("IDML is still detected structurally and stays idml — Biblica's importer included", () => {
    expect(fileCreate(pairWith({ importerType: "biblica", originalName: "JOS-EST.idml" }, { name: "JOS-EST" })))
      .toMatchObject({ fileType: "idml", kind: "idml" })
    expect(fileCreate(pairWith({ importerType: "indesign", originalName: "GEN-DEU.idml" }, { name: "GEN-DEU" })))
      .toMatchObject({ fileType: "idml" })
  })

  it("a Scripture book keeps its book_code whatever type it resolves to (AQU-1196)", () => {
    expect(fileCreate(pairWith({ importerType: "usfm" }, { name: "1CH" })))
      .toMatchObject({ fileType: "usfm", bookCode: "1CH" })
    expect(fileCreate(pairWith({ importerType: "ebibleCorpus" }, { name: "MAT" })))
      .toMatchObject({ fileType: "ebible", bookCode: "MAT" })
    expect(fileCreate(pairWith({ importerType: "macula" }, { name: "GEN" })))
      .toMatchObject({ fileType: "codex", bookCode: "GEN" })
  })

  it("records the raw Codex origin facts as meta.legacyCodex, mapped or not", () => {
    const mapped = fileCreate(pairWith({ importerType: "subtitles", originalName: "ep.vtt", videoUrl: "https://v/1.mp4" }))
    expect(mapped.projectionMeta).toEqual({
      legacyCodex: { importerType: "subtitles", originalName: "ep.vtt", videoUrl: "https://v/1.mp4" },
    })
    const unmapped = fileCreate(pairWith({ importerType: "macula", originalName: "1CH.macula", audioOnly: false }, { name: "1CH" }))
    expect(unmapped.projectionMeta).toEqual({ legacyCodex: { importerType: "macula", originalName: "1CH.macula" } })
    const audio = fileCreate(pairWith({ importerType: "audio", originalName: "take.wav", audioOnly: true }))
    expect(audio.projectionMeta).toEqual({ legacyCodex: { importerType: "audio", originalName: "take.wav", audioOnly: true } })
    // An IDML pair carries them beside its import manifest.
    const idml = fileCreate(pairWith({ importerType: "indesign", originalName: "GEN-DEU.idml" }, { name: "GEN-DEU" }))
    expect(idml.projectionMeta).toEqual({ legacyCodex: { importerType: "indesign", originalName: "GEN-DEU.idml" } })
  })

  it("reads the source notebook for what the target does not say", () => {
    // Codex stamps the importer on the .source first; a bare target name must
    // not shadow the telling one on the source.
    const pair = pairWith(
      { originalName: "episode" },
      { sourceMetadata: { importerType: "subtitles", originalName: "episode.srt" } },
    )
    expect(fileCreate(pair)).toMatchObject({ fileType: "srt" })
    expect(fileCreate(pair).projectionMeta).toEqual({
      legacyCodex: { importerType: "subtitles", originalName: "episode.srt" },
    })
  })

  it("the fixture pair is unchanged: no importer, bare names, codex", () => {
    const payload = fileCreate(fixture())
    expect(payload).toMatchObject({ fileType: "codex", projectionMeta: { legacyCodex: { originalName: "f" } } })
  })
})

describe("a migrated file looks like a native one (Dec 11)", () => {
  type Metadata = CodexNotebookFile["metadata"]
  const cells: CodexNotebookFile["cells"] = [
    { kind: 2, languageId: "html", value: "<p>x</p>", metadata: { id: "c1", type: "text" } },
  ]
  const stem = "subcue_source-0a1b2c3d-1111-4222-8333-444455556666"
  const pair = (target?: Partial<Metadata>, source?: Partial<Metadata>): FilePairInput => ({
    relPath: stem,
    name: stem,
    ...(source !== undefined ? { source: { metadata: { id: "f", originalName: stem, ...source }, cells } } : {}),
    ...(target !== undefined ? { target: { metadata: { id: "f", originalName: stem, ...target }, cells } } : {}),
  })
  const subtitle = { importerType: "subtitles", originalName: "harbour_ep_01.vtt" }
  const events = (p: FilePairInput) => mapFilePairToEvents(p, OPTS)
  const filmEvents = (p: FilePairInput) => events(p).filter((e) => e.kind === "file.video.set")

  it("links a subtitle file's http(s) Codex film the way a native file is linked", () => {
    const url = "https://films.example.org/harbour/ep01.mp4"
    const out = events(pair({ ...subtitle, videoUrl: url }))
    const film = out.filter((e) => e.kind === "file.video.set")
    const fileId = fileIdFor(OPTS.projectKey, stem)
    expect(film).toEqual([{
      id: fileVideoSetEventId(OPTS.projectId, fileId, url),
      kind: "file.video.set",
      fileId,
      cellId: null,
      parentId: null,
      author: OPTS.fallbackAuthor,
      clientTs: OPTS.fallbackTs,
      payload: { coreMediaUrl: url },
    }])
    // Right after the file exists, before any cell.
    expect(out.map((e) => e.kind).slice(0, 2)).toEqual(["file.create", "file.video.set"])
    // The origin record keeps the link too.
    expect(out[0].payload.projectionMeta).toEqual({ legacyCodex: { ...subtitle, videoUrl: url } })
    // Deterministic: a re-run is a replay.
    expect(filmEvents(pair({ ...subtitle, videoUrl: url }))[0].id).toBe(film[0].id)
  })

  it("leaves YouTube links, project paths and non-http links in legacyCodex only", () => {
    for (const videoUrl of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://m.youtube.com/channel/UC123",
      ".project/attachments/files/harbour/ep01.mp4",
      "/Users/someone/films/ep01.mp4",
      "file:///Users/someone/films/ep01.mp4",
      "not a url",
    ]) {
      const out = events(pair({ ...subtitle, videoUrl }))
      expect(out.filter((e) => e.kind === "file.video.set"), videoUrl).toEqual([])
      expect(out[0].payload.projectionMeta, videoUrl).toEqual({ legacyCodex: { ...subtitle, videoUrl } })
    }
  })

  it("links a film only on time-ordered files", () => {
    const videoUrl = "https://films.example.org/a.mp4"
    expect(filmEvents(pair({ importerType: "subtitles", originalName: "a.srt", videoUrl }))).toHaveLength(1)
    expect(filmEvents(pair({ originalName: "a.sbv", videoUrl }))).toHaveLength(1)
    expect(filmEvents(pair({ importerType: "usfm", originalName: "GEN.usfm", videoUrl }))).toEqual([])
    expect(filmEvents(pair({ importerType: "docx", originalName: "a.docx", videoUrl }))).toEqual([])
    expect(filmEvents(pair({ originalName: "plain", videoUrl }))).toEqual([])
  })

  it("names the file as Codex showed it: target fileDisplayName, then source, then the stem", () => {
    const name = (p: FilePairInput) => events(p)[0].payload.name
    expect(name(pair({ fileDisplayName: "  Harbour · Episode 1 " }, { fileDisplayName: "Source name" })))
      .toBe("Harbour · Episode 1")
    expect(name(pair({}, { fileDisplayName: "Source name" }))).toBe("Source name")
    expect(name(pair(undefined, { fileDisplayName: "Source only" }))).toBe("Source only")
    expect(name(pair({ fileDisplayName: "   " }, {}))).toBe(stem)
    expect(name(pair({}))).toBe(stem)
    expect(migratedFileName(pair({ fileDisplayName: "Shown" }))).toBe("Shown")
  })

  it("keeps the stem as the file id and book-code key when a display name is set", () => {
    const book: FilePairInput = {
      relPath: "GEN",
      name: "GEN",
      target: { metadata: { id: "f", originalName: "GEN.usfm", importerType: "usfm", fileDisplayName: "Genesis" }, cells },
    }
    const create = events(book)[0]
    expect(create.fileId).toBe(fileIdFor(OPTS.projectKey, "GEN"))
    expect(create.payload).toMatchObject({ name: "Genesis", bookCode: "GEN", fileType: "usfm" })
  })
})
