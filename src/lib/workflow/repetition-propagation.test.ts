// AQU-1391 — the wiring the pure engine can't cover: per-cell AD-2 parents,
// per-cell AD-9 source pins, and the undo snapshot.

import { describe, it, expect, beforeAll } from "vitest"
import { validateIdmlTranslation } from "@aquilla/idml-roundtrip"
import { emptyIdmlEditableHtml } from "@/lib/idml/preview-segment"
import {
  parseRepeatedParagraphUnits,
  repeatedParagraphTargetHtml,
  type RepeatedParagraphUnits,
} from "@/lib/idml/__fixtures__/repeated-paragraphs"
import {
  planRepetitionPropagation,
  buildRepetitionCounts,
  type RepetitionCell,
} from "./repetition-propagation"

const cell = (over: Partial<RepetitionCell> & { id: string }): RepetitionCell => ({
  fileId: "f1",
  original: "Click Save.",
  translated: "",
  status: "empty",
  ...over,
})

describe("planRepetitionPropagation", () => {
  const confirmed = cell({
    id: "c1",
    translated: "Cliquez sur Enregistrer.",
    translatedHtml: "<p>Cliquez sur Enregistrer.</p>",
    status: "validated",
    targetEventId: "t1",
    sourceEventId: "s1",
  })

  it("pins every commit to its OWN target head and source event, not the confirmed cell's", () => {
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [
        confirmed,
        cell({ id: "c2", status: "unvalidated", targetEventId: "t2", sourceEventId: "s2" }),
        cell({ id: "c3", status: "empty", sourceEventId: "s3" }),
      ],
    })

    expect(commits.map((c) => c.cellId)).toEqual(["c2", "c3"])
    expect(commits[0]).toMatchObject({ parentId: "t2", sourceEventId: "s2" })
    // No target row projected yet: the source event is the genesis chain head,
    // and it is still this cell's own source pin.
    expect(commits[1]).toMatchObject({ parentId: "s3", sourceEventId: "s3" })
    for (const c of commits) {
      expect(c.parentId).not.toBe("t1")
      expect(c.sourceEventId).not.toBe("s1")
    }
  })

  it("prefers the workspace resolver's head (a pending outbox commit) over the lagging projection head", () => {
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [confirmed, cell({ id: "c2", status: "unvalidated", targetEventId: "t2", sourceEventId: "s2" })],
      resolveParentId: (c) => (c.id === "c2" ? "pending-2" : null),
    })
    expect(commits[0].parentId).toBe("pending-2")
  })

  it("carries the confirmed cell's value and rich text to each receiver", () => {
    const { commits: [commit] } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [confirmed, cell({ id: "c2", status: "unvalidated", sourceEventId: "s2" })],
    })
    expect(commit.value).toBe("Cliquez sur Enregistrer.")
    expect(commit.valueHtml).toBe("<p>Cliquez sur Enregistrer.</p>")
  })

  it("snapshots the pre-propagation value so Undo can restore it", () => {
    const { commits: [commit] } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [
        confirmed,
        cell({
          id: "c2",
          status: "unvalidated",
          translated: "ancienne valeur",
          translatedHtml: "<p>ancienne valeur</p>",
          sourceEventId: "s2",
        }),
      ],
    })
    expect(commit.previousValue).toBe("ancienne valeur")
    expect(commit.previousValueHtml).toBe("<p>ancienne valeur</p>")
  })

  it("skips validated cells, the confirmed cell, and cells already carrying the text", () => {
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [
        confirmed,
        cell({ id: "validated", status: "validated", translated: "autre", sourceEventId: "s2" }),
        cell({ id: "same", status: "unvalidated", translated: "Cliquez sur Enregistrer.", sourceEventId: "s3" }),
        cell({ id: "eligible", status: "unvalidated", sourceEventId: "s4" }),
      ],
    })
    expect(commits.map((c) => c.cellId)).toEqual(["eligible"])
  })

  it("matches on normalized source (case and whitespace) but not on different text", () => {
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [
        confirmed,
        cell({ id: "loose", original: "  click   SAVE. ", status: "empty", sourceEventId: "s2" }),
        cell({ id: "other", original: "Click Cancel.", status: "empty", sourceEventId: "s3" }),
      ],
    })
    expect(commits.map((c) => c.cellId)).toEqual(["loose"])
  })

  it("never writes across files", () => {
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [confirmed, cell({ id: "other-file", fileId: "f2", status: "empty", sourceEventId: "s2" })],
    })
    expect(commits).toEqual([])
  })

  // AQU-1424 (landed on dev after this planner was written): a parked cell is
  // not work. The store still hands hidden cells to the planner, so the planner
  // is where they have to be dropped.
  it("never writes into a hidden cell", () => {
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [
        confirmed,
        cell({ id: "parked", status: "empty", sourceEventId: "s2", hidden: true }),
        cell({ id: "eligible", status: "empty", sourceEventId: "s3" }),
      ],
    })
    expect(commits.map((c) => c.cellId)).toEqual(["eligible"])
  })

  it("does not propagate out of a hidden cell", () => {
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [{ ...confirmed, hidden: true }, cell({ id: "c2", status: "empty", sourceEventId: "s2" })],
    })
    expect(commits).toEqual([])
  })

  it("returns nothing for an unknown cell, an empty source, or an empty translation", () => {
    expect(planRepetitionPropagation({ confirmedCellId: "nope", cells: [confirmed] }).commits).toEqual([])
    expect(
      planRepetitionPropagation({
        confirmedCellId: "c1",
        cells: [{ ...confirmed, original: "   " }, cell({ id: "c2", original: "   ", status: "empty" })],
      }).commits,
    ).toEqual([])
    expect(
      planRepetitionPropagation({
        confirmedCellId: "c1",
        cells: [{ ...confirmed, translated: "" }, cell({ id: "c2", status: "empty" })],
      }).commits,
    ).toEqual([])
  })
})

describe("buildRepetitionCounts", () => {
  it("counts only sources that repeat, including validated occurrences", () => {
    const counts = buildRepetitionCounts([
      cell({ id: "a" }),
      cell({ id: "b", original: "click   save." , status: "validated" }),
      cell({ id: "c" }),
      cell({ id: "unique", original: "Click Cancel." }),
      cell({ id: "blank", original: "  " }),
    ])
    expect(counts.get("a")).toBe(3)
    expect(counts.get("b")).toBe(3)
    expect(counts.get("c")).toBe(3)
    expect(counts.has("unique")).toBe(false)
    expect(counts.has("blank")).toBe(false)
  })

  it("leaves hidden cells out of the count, so the badge matches what propagates", () => {
    const counts = buildRepetitionCounts([
      cell({ id: "a" }),
      cell({ id: "b" }),
      cell({ id: "parked", hidden: true }),
    ])
    expect(counts.get("a")).toBe(2)
    expect(counts.get("b")).toBe(2)
    expect(counts.has("parked")).toBe(false)

    // Two occurrences, one parked: nothing a translator can see repeats.
    const lone = buildRepetitionCounts([cell({ id: "a" }), cell({ id: "parked", hidden: true })])
    expect(lone.size).toBe(0)
  })

  // AQU-2045: rows made from a recording all store the recording's file name.
  it("counts rows made from a recording by their transcript, never by the file name they all store", () => {
    const fromRecording = (id: string, transcription?: string) =>
      cell({ id, original: "speech.webm", medium: "media", ...(transcription === undefined ? {} : { transcription }) })
    const counts = buildRepetitionCounts([
      fromRecording("m1", "Amen."),
      fromRecording("m2", "In the beginning was the Word."),
      fromRecording("m3", "  amen. "),
      fromRecording("m4"),
      fromRecording("m5"),
      cell({ id: "text", original: "speech.webm" }),
    ])
    expect(counts.get("m1")).toBe(2)
    expect(counts.get("m3")).toBe(2)
    expect(counts.has("m2")).toBe(false)
    // No transcript yet: nothing to repeat.
    expect(counts.has("m4")).toBe(false)
    expect(counts.has("m5")).toBe(false)
    // A text row whose words happen to be the file name is not one of them.
    expect(counts.has("text")).toBe(false)
  })
})

describe("planRepetitionPropagation on rows made from a recording", () => {
  it("fills only rows whose transcript repeats, not every row of the recording", () => {
    const fromRecording = (over: Partial<RepetitionCell> & { id: string }) =>
      cell({ original: "speech.webm", medium: "media", ...over })
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "m1",
      cells: [
        fromRecording({ id: "m1", transcription: "Amen.", translated: "Amina.", status: "validated" }),
        fromRecording({ id: "m2", transcription: "In the beginning was the Word." }),
        fromRecording({ id: "m3", transcription: "Amen." }),
        fromRecording({ id: "m4" }),
      ],
    })
    expect(commits.map((c) => c.cellId)).toEqual(["m3"])
  })

  it("never fills from a row with no transcript yet", () => {
    const { commits } = planRepetitionPropagation({
      confirmedCellId: "m1",
      cells: [
        cell({ id: "m1", original: "speech.webm", medium: "media", translated: "Amina.", status: "validated" }),
        cell({ id: "m2", original: "speech.webm", medium: "media" }),
      ],
    })
    expect(commits).toEqual([])
  })
})

// AQU-2923 — two rows read the same and are built differently. Propagation
// must rebuild each receiving row's rich text on that row's own IDML
// contract; handing it the confirmed row's HTML drops protected anchors,
// which blocks Find & replace and the IDML export for the whole file.
describe("planRepetitionPropagation into protected IDML rows", () => {
  let units: RepeatedParagraphUnits
  let idmlConfirmed: RepetitionCell

  beforeAll(async () => {
    units = await parseRepeatedParagraphUnits()
    idmlConfirmed = cell({
      id: "p-plain",
      original: units.plain.sourceText,
      translated: "Objetivos",
      translatedHtml: repeatedParagraphTargetHtml(units.plain, "Objetivos"),
      originalHtml: units.plain.sourceHtml,
      metadata: { idml: units.plain.metadata },
      status: "validated",
      sourceEventId: "s1",
    })
  })

  it("rebuilds the receiving row's HTML instead of copying the confirmed row's", () => {
    const { commits, skipped } = planRepetitionPropagation({
      confirmedCellId: "p-plain",
      cells: [
        idmlConfirmed,
        cell({
          id: "p-break",
          original: units.withBreak.sourceText,
          originalHtml: units.withBreak.sourceHtml,
          metadata: { idml: units.withBreak.metadata },
          sourceEventId: "s2",
        }),
      ],
    })

    expect(skipped).toEqual([])
    expect(commits).toHaveLength(1)
    expect(commits[0].cellId).toBe("p-break")
    // Never the confirmed row's shell: that one carries no <br> token, and the
    // receiving row's source requires one.
    expect(commits[0].valueHtml).not.toBe(idmlConfirmed.translatedHtml)
    expect(commits[0].valueHtml).toContain('data-idml-token="0"')
    expect(commits[0].valueHtml).toContain("Objetivos")
    expect(
      validateIdmlTranslation(
        units.withBreak.sourceHtml,
        commits[0].valueHtml!,
        units.withBreak.metadata,
      ).valid,
    ).toBe(true)
  })

  it("reports a row whose structure cannot take the text, and writes nothing to it", () => {
    const { commits, skipped } = planRepetitionPropagation({
      confirmedCellId: "p-plain",
      cells: [
        idmlConfirmed,
        cell({
          id: "p-two-slots",
          original: units.twoSlots.sourceText,
          originalHtml: units.twoSlots.sourceHtml,
          metadata: { idml: units.twoSlots.metadata },
          sourceEventId: "s3",
        }),
      ],
    })

    expect(commits).toEqual([])
    expect(skipped).toEqual([
      { cellId: "p-two-slots", fileId: "f1", reason: "slot-boundaries-differ" },
    ])
  })

  it("fills withBreak and skips only twoSlots when the confirmed cell was typed in IDML preview mode", () => {
    const previewConfirmed = cell({
      id: "p-plain-preview",
      original: units.plain.sourceText,
      translated: "Objectifs",
      translatedHtml: emptyIdmlEditableHtml(units.plain.sourceHtml, units.plain.metadata),
      originalHtml: units.plain.sourceHtml,
      metadata: { idml: units.plain.metadata },
      status: "validated",
      sourceEventId: "s1",
    })
    const { commits, skipped } = planRepetitionPropagation({
      confirmedCellId: "p-plain-preview",
      cells: [
        previewConfirmed,
        cell({
          id: "p-break",
          original: units.withBreak.sourceText,
          originalHtml: units.withBreak.sourceHtml,
          translatedHtml: emptyIdmlEditableHtml(units.withBreak.sourceHtml, units.withBreak.metadata),
          metadata: { idml: units.withBreak.metadata },
          sourceEventId: "s2",
        }),
        cell({
          id: "p-two-slots",
          original: units.twoSlots.sourceText,
          originalHtml: units.twoSlots.sourceHtml,
          translatedHtml: emptyIdmlEditableHtml(units.twoSlots.sourceHtml, units.twoSlots.metadata),
          metadata: { idml: units.twoSlots.metadata },
          sourceEventId: "s3",
        }),
      ],
    })

    expect(commits).toHaveLength(1)
    expect(commits[0].cellId).toBe("p-break")
    expect(commits[0].valueHtml).toContain("Objectifs")
    expect(commits[0].valueHtml).toContain('data-idml-token="0"')
    expect(
      validateIdmlTranslation(
        units.withBreak.sourceHtml,
        commits[0].valueHtml!,
        units.withBreak.metadata,
      ).valid,
    ).toBe(true)
    expect(skipped).toEqual([
      { cellId: "p-two-slots", fileId: "f1", reason: "slot-boundaries-differ" },
    ])
  })

  it("leaves rows with no IDML contract on the old path — the confirmed row's rich text", () => {
    const plainConfirmed = cell({
      id: "c1",
      translated: "Cliquez sur Enregistrer.",
      translatedHtml: "<p>Cliquez sur Enregistrer.</p>",
      status: "validated",
      sourceEventId: "s1",
    })
    const { commits, skipped } = planRepetitionPropagation({
      confirmedCellId: "c1",
      cells: [plainConfirmed, cell({ id: "c2", sourceEventId: "s2" })],
    })
    expect(skipped).toEqual([])
    expect(commits[0].valueHtml).toBe("<p>Cliquez sur Enregistrer.</p>")
  })
})
