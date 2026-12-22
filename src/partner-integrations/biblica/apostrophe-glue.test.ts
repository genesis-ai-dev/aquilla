/**
 * AQU-1174: Biblica's English "source serif" apostrophe glue must never ride
 * into a translated cell.
 *
 * The composition tests below run the real importer's output through the real
 * AI-draft normalizer, because the bug lives in that join: the importer marks
 * the glue run as an ordinary editable slot (it has to — its span is part of
 * the protected anchor sequence), and the model then copies the apostrophe
 * straight through into the target.
 */

import { describe, expect, it } from "vitest"
import { parseIdml, type IdmlFormatMetadataV2 } from "@aquilla/idml-roundtrip"
import {
  biblicaFrontBackMatterStory,
  makeBiblicaIdml,
  paragraph,
  run,
} from "@/partner-integrations/biblica/__fixtures__/biblica-idml"
import {
  SAMPLE_EBL,
  makeEblIdml,
  styled,
} from "@/partner-integrations/biblica/ebl/__fixtures__/ebl-idml"
import { extractBiblicaStudyNoteStrings } from "@/partner-integrations/biblica/parsers/biblica"
import { extractEblStrings } from "@/partner-integrations/biblica/parsers/biblica-ebl"
import { normalizeProtectedCompletion } from "@/lib/idml/completion"
import type { TranslatableString } from "@/lib/parsers/types"
import {
  biblicaApostropheGlueSlots,
  clearBiblicaApostropheGlue,
  isBiblicaBookVolumeCell,
  isBiblicaGlueEligibleCell,
} from "./apostrophe-glue"
import { applyBiblicaProtectedHtmlReflow } from "./export-reflow"
import { spyOnLiveInnerHtml } from "@/lib/richtext/inert-html-spy"

const PLAIN = "$ID/[No character style]"
const GLUE = "ʼ"

/** A book-volume note whose English possessive is set as a separate run. */
const BOOK_VOLUME_STORY = [
  paragraph("p-bk", "meta%3abk", run(PLAIN, "GEN")),
  paragraph(
    "p-n",
    "intro%3aip",
    run(PLAIN, "Israel")
      + run("source%20serif", GLUE)
      + run(PLAIN, "s covenant history begins here."),
  ),
]

/**
 * AQU-1961: the same English possessive inside an EBL lesson. EBL guides come
 * out of the same InDesign templates, so the apostrophe is set in its own
 * `source serif` run there too — but an EBL cell's content type is `lesson`,
 * never `notes`.
 */
const EBL_POSSESSIVE_BODY: readonly string[] = [
  styled("b-l1-tag", "07_Lessons:ms1", SAMPLE_EBL.lessonOneTag),
  styled("b-l1-title", "07_Lessons:ms2", SAMPLE_EBL.lessonOneTitle),
  paragraph(
    "b-l1-possessive",
    "07_Lessons%3am",
    run(PLAIN, "Israel")
      + run("source%20serif", GLUE)
      + run(PLAIN, "s covenant history begins here."),
  ),
]

async function importEblCells(): Promise<TranslatableString[]> {
  const bytes = await makeEblIdml({ body: EBL_POSSESSIVE_BODY, badge: [], summary: [] })
  const parsed = await parseIdml(bytes.slice(0))
  const { strings } = await extractEblStrings(bytes.slice(0), async () => parsed)
  return strings
}

async function importCells(
  story?: readonly string[],
): Promise<{ strings: TranslatableString[]; frontBackMatter: boolean }> {
  const bytes = await makeBiblicaIdml(story)
  const parsed = await parseIdml(bytes.slice(0))
  const { strings, frontBackMatter } = await extractBiblicaStudyNoteStrings(
    bytes.slice(0),
    async () => parsed,
    {},
  )
  return { strings, frontBackMatter }
}

/** The draft a model returns: every slot's source text, copied or translated. */
function draftFrom(sourceHtml: string, translate: (text: string) => string): string {
  const container = document.createElement("div")
  container.innerHTML = sourceHtml
  for (const slot of container.querySelectorAll<HTMLElement>("span[data-idml-slot]")) {
    slot.textContent = translate(slot.textContent ?? "")
  }
  return container.firstElementChild!.outerHTML
}

function idmlMetadataOf(cell: TranslatableString): IdmlFormatMetadataV2 {
  return (cell.metadata as { idml: IdmlFormatMetadataV2 }).idml
}

describe("Biblica apostrophe glue", () => {
  it("identifies the glue slot from the source character style", async () => {
    const { strings } = await importCells(BOOK_VOLUME_STORY)
    const cell = strings[0]!

    expect(isBiblicaBookVolumeCell(cell.metadata)).toBe(true)
    expect([...biblicaApostropheGlueSlots(cell.originalHtml!, idmlMetadataOf(cell))])
      .toEqual([1])
  })

  it("drops glue an AI draft copied into a book volume's target", async () => {
    const { strings } = await importCells(BOOK_VOLUME_STORY)
    const cell = strings[0]!
    // The model translates the prose and copies the punctuation-only slot.
    const drafted = draftFrom(
      cell.originalHtml!,
      (text) => text === GLUE ? GLUE : text.toUpperCase(),
    )

    const normalized = normalizeProtectedCompletion(
      { id: cell.id, originalHtml: cell.originalHtml, metadata: cell.metadata },
      drafted,
    )

    expect(normalized.value).not.toContain(GLUE)
    expect(normalized.valueHtml).not.toContain(GLUE)
    // The slot itself survives — only its text goes — so the protected anchor
    // sequence still matches the source package and the cell still exports.
    expect(normalized.valueHtml).toContain('data-idml-slot="1"')
    expect(normalized.value).toBe("ISRAELS COVENANT HISTORY BEGINS HERE.")
  })

  it("keeps a possessive apostrophe in a front/back matter volume", async () => {
    const { strings, frontBackMatter } = await importCells(biblicaFrontBackMatterStory)
    expect(frontBackMatter).toBe(true)
    const cell = strings.find((entry) => entry.original.includes(GLUE))
    expect(cell).toBeDefined()
    expect(isBiblicaBookVolumeCell(cell!.metadata)).toBe(false)

    const drafted = draftFrom(cell!.originalHtml!, (text) => text)
    const normalized = normalizeProtectedCompletion(
      { id: cell!.id, originalHtml: cell!.originalHtml, metadata: cell!.metadata },
      drafted,
    )

    // Prose-heavy front/back matter sets ordinary possessives in the same run,
    // so nothing is stripped there.
    expect(normalized.value).toBe(cell!.original)
  })

  it("keeps translated words a model put in a glue slot", async () => {
    const { strings } = await importCells(BOOK_VOLUME_STORY)
    const cell = strings[0]!
    const drafted = draftFrom(
      cell.originalHtml!,
      (text) => text === GLUE ? "चा" : text.toUpperCase(),
    )

    const normalized = normalizeProtectedCompletion(
      { id: cell.id, originalHtml: cell.originalHtml, metadata: cell.metadata },
      drafted,
    )

    expect(normalized.value).toContain("चा")
  })

  it("leaves a contributor's own apostrophe alone", async () => {
    const { strings } = await importCells(BOOK_VOLUME_STORY)
    const cell = strings[0]!
    // A real apostrophe typed inside a prose slot is target text, not glue.
    const drafted = draftFrom(
      cell.originalHtml!,
      (text) => text === GLUE ? GLUE : `${text.toUpperCase()}'S`,
    )

    const cleared = clearBiblicaApostropheGlue(
      cell.metadata,
      cell.originalHtml!,
      drafted,
      idmlMetadataOf(cell),
    )

    expect(cleared).toContain("'S")
    expect(cleared).not.toContain(GLUE)
  })

  it("leaves a non-Biblica IDML cell untouched", async () => {
    const { strings } = await importCells(BOOK_VOLUME_STORY)
    const cell = strings[0]!
    const drafted = draftFrom(cell.originalHtml!, (text) => text)

    expect(clearBiblicaApostropheGlue(
      { idml: idmlMetadataOf(cell) },
      cell.originalHtml!,
      drafted,
      idmlMetadataOf(cell),
    )).toBe(drafted)
  })

  // AQU-1961 — Anastasia and Atul kept seeing the stray apostrophe after the
  // AQU-1174 fix deployed because the fix only ever matched one content type.
  it("drops glue an AI draft copied into an EBL lesson", async () => {
    const strings = await importEblCells()
    const cell = strings.find((entry) => entry.original.includes("Israel"))
    expect(cell).toBeDefined()
    // The EBL importer records the division, never the study-note type the
    // first fix gated on.
    expect((cell!.metadata as { biblica?: { contentType?: unknown } }).biblica?.contentType)
      .not.toBe("notes")
    expect(isBiblicaBookVolumeCell(cell!.metadata)).toBe(false)
    expect(isBiblicaGlueEligibleCell(cell!.metadata)).toBe(true)
    expect([...biblicaApostropheGlueSlots(cell!.originalHtml!, idmlMetadataOf(cell!))])
      .toEqual([1])

    const drafted = draftFrom(
      cell!.originalHtml!,
      (text) => text === GLUE ? GLUE : text.toUpperCase(),
    )
    const normalized = normalizeProtectedCompletion(
      { id: cell!.id, originalHtml: cell!.originalHtml, metadata: cell!.metadata },
      drafted,
    )

    expect(normalized.value).not.toContain(GLUE)
    expect(normalized.valueHtml).not.toContain(GLUE)
    // The span survives, so the protected anchor sequence still exports.
    expect(normalized.valueHtml).toContain('data-idml-slot="1"')
    expect(normalized.value).toBe("ISRAELS COVENANT HISTORY BEGINS HERE.")
  })

  it("treats every edition's translatable content as glue-eligible, prose matter aside", () => {
    // Every content type the Biblica parsers actually write, per edition.
    const cases: readonly { contentType: string | undefined; eligible: boolean }[] = [
      // Study-Bible volumes (parsers/biblica.ts).
      { contentType: "notes", eligible: true },
      { contentType: "scripture", eligible: true },
      { contentType: "front-back-matter", eligible: false },
      // EBL (parsers/biblica-ebl.ts).
      { contentType: "section", eligible: true },
      { contentType: "topic-intro", eligible: true },
      { contentType: "lesson", eligible: true },
      { contentType: "boxes", eligible: true },
      // Reach4Life (reach4life/note-rules.ts).
      { contentType: "book-intro", eligible: true },
      { contentType: "front-matter", eligible: false },
      // Treasure Hunt (treasure-hunt/notes.ts).
      { contentType: "hunt", eligible: true },
      { contentType: "intro", eligible: true },
      // A unit outside any division carries no content type at all.
      { contentType: undefined, eligible: true },
    ]

    for (const { contentType, eligible } of cases) {
      const metadata = {
        biblica: contentType === undefined ? { version: 1 } : { version: 1, contentType },
      }
      expect(isBiblicaGlueEligibleCell(metadata), `contentType=${contentType}`).toBe(eligible)
    }

    // A generic IDML cell has no Biblica bucket, so nothing is ever stripped.
    expect(isBiblicaGlueEligibleCell({})).toBe(false)
    expect(isBiblicaGlueEligibleCell(null)).toBe(false)
  })
})

describe("hostile cell HTML", () => {
  const metadata = { editableSlotIndexes: [0], slotCount: 1 } as unknown as IdmlFormatMetadataV2
  const hostile =
    `<p><span data-idml-slot="0" data-idml-character-style="${PLAIN}">${GLUE}</span>` +
    '<img src="x" onerror="globalThis.__glueHit = 1"></p>'

  it("is never parsed into the live page by the glue and reflow helpers", () => {
    const spy = spyOnLiveInnerHtml()
    try {
      expect([...biblicaApostropheGlueSlots(hostile, metadata)]).toEqual([0])
      clearBiblicaApostropheGlue({ biblica: { contentType: "notes" } }, hostile, hostile, metadata)
      applyBiblicaProtectedHtmlReflow({ biblica: { contentType: "notes" } }, hostile, hostile, metadata)
      expect(spy.calls.filter((html) => html.includes("onerror"))).toEqual([])
    } finally {
      spy.restore()
    }
  })

  it("normalizes glue and reflow cleanly when globalThis.document is absent (Worker runtime)", async () => {
    const { strings } = await importCells(BOOK_VOLUME_STORY)
    const note = strings.find((entry) => entry.original.includes("Israel"))!
    const drafted = draftFrom(
      note.originalHtml!,
      (text) => (text === GLUE ? GLUE : text.toUpperCase()),
    )
    const savedDocument = globalThis.document
    Object.defineProperty(globalThis, "document", {
      value: undefined,
      configurable: true,
      writable: true,
    })
    try {
      const cleaned = clearBiblicaApostropheGlue(
        note.metadata,
        note.originalHtml!,
        drafted,
        idmlMetadataOf(note),
      )
      expect(cleaned).not.toContain(GLUE)
      expect(cleaned).toContain('data-idml-slot="1"')

      const reflowed = applyBiblicaProtectedHtmlReflow(
        note.metadata,
        note.originalHtml!,
        drafted,
        idmlMetadataOf(note),
      )
      expect(reflowed).not.toContain(GLUE)
    } finally {
      Object.defineProperty(globalThis, "document", {
        value: savedDocument,
        configurable: true,
        writable: true,
      })
    }
  })
})
