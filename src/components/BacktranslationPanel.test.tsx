import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { ComponentProps } from "react"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { BacktranslationPanel } from "./BacktranslationPanel"
import { LiveBacktranslationPanel } from "./LiveBacktranslationPanel"
import type { FastBtReading, GlossQuery } from "@/lib/completion/fastbt"
import { TooltipProvider } from "@/components/ui/tooltip"
import { expectClickNote, expectDisabledNote } from "@/test-utils/tooltip"
import type { CellData } from "@/hooks/useCells"

function cell(over: Partial<CellData> = {}): CellData {
  return {
    id: "c1",
    fileId: "f1",
    original: "his house",
    translated: "maison de lui",
    targetEventId: "evt-1",
    type: "text",
    status: "unvalidated",
    validationStatus: "none",
    activeValidators: [],
    validationHistory: [],
    history: [],
    threads: [],
    waivers: [],
    hasPendingEdit: false,
    ...over,
  } as CellData
}

function renderPanel(over: Partial<ComponentProps<typeof BacktranslationPanel>> = {}) {
  const props: ComponentProps<typeof BacktranslationPanel> = {
    cell: cell(),
    visibleTranslated: "maison de lui",
    editable: true,
    isBacktranslationConfigured: true,
    statisticalGloss: "",
    alignmentOpen: false,
    onAlignmentOpenChange: vi.fn(),
    alignmentModel: null,
    showAlignment: false,
    ...over,
  }
  return {
    ...render(
      <I18nProvider>
        <TooltipProvider delay={0}>
          <BacktranslationPanel {...props} />
        </TooltipProvider>
      </I18nProvider>,
    ),
    props,
  }
}

describe("BacktranslationPanel", () => {
  it("ignores a late prediction after the draft changes and keeps the correction visible", async () => {
    const panel = (query: GlossQuery, text: string) => (
      <I18nProvider>
        <TooltipProvider delay={0}>
          <LiveBacktranslationPanel
            cell={cell()} visibleTranslated={text} query={query}
            editable alignmentOpen={false} onAlignmentOpenChange={vi.fn()}
            alignmentModel={null} showAlignment={false}
          />
        </TooltipProvider>
      </I18nProvider>
    )
    const reading = (text: string): FastBtReading => ({
      text, semantic: text, sentences: [], words: [], phrases: [],
    })
    let finish!: (value: FastBtReading) => void
    const first = vi.fn(() => new Promise<FastBtReading>(resolve => { finish = resolve }))
    const view = render(panel({ text: "", corrected: false, predict: first }, "maison"))
    await waitFor(() => expect(first).toHaveBeenCalledOnce())
    view.rerender(panel({
      text: "my dwelling", corrected: true, stale: true,
      predict: async () => reading("my house"),
    }, "ma maison"))
    expect(screen.getByText("my dwelling")).toBeTruthy()
    const explore = await screen.findByRole("button", { name: /alternative readings/i })
    await act(async () => finish(reading("obsolete")))
    fireEvent.click(explore)
    expect(screen.getByText("my house")).toBeTruthy()
    expect(screen.queryByText("obsolete")).toBeNull()
    expect(screen.getByText("my dwelling")).toBeTruthy()
  })

  it("offers Generate back-translation when there is a translation and no reading", () => {
    renderPanel()
    expect(screen.getByRole("button", { name: /generate back-translation/i })).toBeTruthy()
    // AQU-1408: the gloss is a section that is simply there, not an expander
    // the reader has to know to open. (The pencil beside it is named
    // "Correct the statistical gloss" — an action on the section, not a
    // disclosure of it, so the exact-match name is what this asserts.)
    expect(screen.getByRole("heading", { name: /statistical gloss/i })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /^statistical gloss$/i })).toBeNull()
  })

  it("shows the statistical gloss before any AI back-translation exists", () => {
    renderPanel({ statisticalGloss: "house of him" })
    expect(screen.getByRole("heading", { name: /statistical gloss/i })).toBeTruthy()
    expect(screen.getByText("house of him")).toBeTruthy()
  })

  it.each([
    { props: { glossLoading: true }, role: "status" },
    { props: { glossError: true }, role: "alert" },
  ])("announces the gloss $role separately from too little evidence", ({ props, role }) => {
    renderPanel(props)
    expect(screen.getByRole(role)).toBeTruthy()
    expect(screen.queryByText(/translate a few more lines/i)).toBeNull()
    expect(screen.queryByRole("button", { name: /alternative readings/i })).toBeNull()
  })

  it("previews overlapping readings without changing the saved correction", async () => {
    const onSaveGloss = vi.fn()
    const onSaveBacktranslation = vi.fn()
    renderPanel({
      statisticalGloss: "his dwelling",
      glossCorrected: true,
      glossStale: true,
      isBacktranslationConfigured: false,
      onSaveGloss,
      onSaveBacktranslation,
      fastBt: {
        text: "house of him",
        semantic: "his house",
        sentences: ["his house", "his home", "his home", "house of him"],
        words: [
          {
            input: "maison", positions: [0], selected: "house", support: 0.62,
            alternatives: [
              { output: "home", support: 0.3, positions: [0] },
              { output: "house of", support: 0.08, positions: [0, 1] },
            ],
          },
          { input: "de", positions: [1], selected: "of", support: 0.95, alternatives: [] },
          { input: "lui", positions: [2], selected: "him", support: 0.77, alternatives: [] },
        ],
        phrases: [
          {
            input: "de lui", output: "his", positions: [1, 2], support: 0.7,
            pairedRows: 3, inputRows: 5, state: "sparse",
          },
          {
            input: "maison … lui", output: "his house", positions: [0, 2],
            support: 0.4, pairedRows: 2, inputRows: 6, state: "sparse",
          },
        ],
      },
    })
    const toggle = screen.getByRole("button", { name: /alternative readings/i, expanded: false })
    expect(screen.queryByText("his home")).toBeNull()
    fireEvent.click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByText("his dwelling")).toBeTruthy()
    expect(screen.getByText(/earlier version/i)).toBeTruthy()
    expect(screen.getByText("his home")).toBeTruthy()
    expect(screen.getByText("his house")).toBeTruthy()
    expect(screen.queryByRole("table")).toBeNull()
    const group = within(screen.getByRole("group", { name: /computed gloss/i }))
    const linked = (s: string) => group.getByText(s).hasAttribute("data-linked")
    fireEvent.click(group.getByText("house"))
    const menu = within(await screen.findByRole("dialog"))
    expect(menu.getByText("62%")).toBeTruthy()
    expect(menu.getByText("30%")).toBeTruthy()
    expect(menu.getByText("home")).toBeTruthy()
    expect(menu.queryByText("de lui")).toBeNull()
    expect(menu.getByText(/ellipsis/i)).toBeTruthy()
    const phrase = menu.getByRole("button", { name: /maison … lui/i })
    fireEvent.mouseEnter(phrase)
    expect(["maison", "de", "lui"].map(linked)).toEqual([true, false, true])
    expect(["house", "of", "him"].map(linked)).toEqual([true, false, true])
    fireEvent.mouseLeave(phrase)
    expect(["maison", "de", "lui"].map(linked)).toEqual([true, false, false])
    const overlapping = menu.getByRole("button", { name: /house of/i })
    fireEvent.focus(overlapping)
    expect(["maison", "de", "lui"].map(linked)).toEqual([true, true, false])
    fireEvent.keyDown(overlapping, { key: "Escape", code: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    fireEvent.click(group.getByText("lui"))
    const last = within(await screen.findByRole("dialog"))
    expect(last.getByText("de lui")).toBeTruthy()
    expect(last.getByText(/together in 3 of 5 examples/i)).toBeTruthy()
    fireEvent.click(last.getByText("his"))
    expect(["maison", "de", "lui"].map(linked)).toEqual([false, true, true])
    fireEvent.click(screen.getByRole("button", { name: "Correct the statistical gloss" }))
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("his dwelling")
    expect(onSaveGloss).not.toHaveBeenCalled()
    expect(onSaveBacktranslation).not.toHaveBeenCalled()
  })

  it("highlights a subphrase only at its own occurrence in a punctuated draft", async () => {
    renderPanel({
      visibleTranslated: "Et Dieu dit, Dieu !",
      statisticalGloss: "and god said god",
      fastBt: {
        text: "and god said god", semantic: "", sentences: [],
        words: [
          {
            positions: [0, 1], input: "Et Dieu", selected: "and god",
            support: 0.54, alternatives: [
              { positions: [0], output: "and", support: 0.24 },
            ],
          },
          { positions: [2], input: "dit", selected: "said", support: 0.7, alternatives: [] },
          { positions: [3], input: "Dieu", selected: "god", support: 0.9, alternatives: [] },
        ],
        phrases: [{
          positions: [1, 2], input: "dieu dit", output: "god spoke",
          pairedRows: 7, inputRows: 9, state: "stable", support: 0.83,
        }],
      },
    })
    const group = within(screen.getByRole("group", { name: /computed gloss/i }))
    expect(group.getByRole("button", { name: /dit.*said.*70%/i }).textContent).toContain("dit,")
    fireEvent.click(group.getByText("Et"))
    const menu = within(await screen.findByRole("dialog"))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")))
    expect(group.getAllByText("Dieu")[0].hasAttribute("data-linked")).toBe(true)
    fireEvent.mouseEnter(menu.getByRole("button", { name: "Et and 24%" }))
    expect(group.getAllByText("Dieu")[0].hasAttribute("data-linked")).toBe(false)
    fireEvent.mouseEnter(menu.getByRole("button", { name: /god spoke/i }))
    expect(group.getByText("Et").hasAttribute("data-linked")).toBe(false)
    expect(group.getByText("dit").hasAttribute("data-linked")).toBe(true)
    expect(group.getAllByText("Dieu").map(el => el.hasAttribute("data-linked")))
      .toEqual([true, false])
  })

  it("reports an unchanged semantic prediction without repeating the gloss", () => {
    renderPanel({
      editable: false,
      statisticalGloss: "house of him",
      fastBt: {
        text: "house of him", semantic: "house of him",
        words: [], phrases: [], sentences: ["house of him"],
      },
    })
    fireEvent.click(screen.getByRole("button", { name: /alternative readings/i }))
    expect(screen.getByText(/matches the gloss above/i)).toBeTruthy()
    expect(screen.getByText("house of him")).toBeTruthy()
    expect(screen.queryByRole("table")).toBeNull()
  })

  // AQU-1408 §3: the order is the point. The gloss is the project's own
  // evidence, so it must precede the AI reading in the document — a reader who
  // meets the smoothed AI reading first has already been anchored by it.
  it("puts the statistical gloss above the AI back-translation", () => {
    const { container } = renderPanel({
      statisticalGloss: "house of him",
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
    })
    const glossHeading = screen.getByRole("heading", { name: /statistical gloss/i })
    const aiHeading = screen.getByText("AI back-translation")
    expect(
      glossHeading.compareDocumentPosition(aiHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(container).toBeTruthy()
  })

  // AQU-1408 §4: each view says what KIND of output it is, on screen, not in a
  // tooltip a reader has to discover by hovering.
  it("shows a visible descriptor for each of the two readings", () => {
    renderPanel({
      statisticalGloss: "house of him",
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
    })
    expect(screen.getByText(/word-for-word gloss built from this project's existing translations/i)).toBeTruthy()
    expect(screen.getByText(/natural-sounding back-translation written by ai/i)).toBeTruthy()
  })

  it("labels an AI back-translation and reassures when it still matches", () => {
    renderPanel({
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
    })
    expect(screen.getByText("AI back-translation")).toBeTruthy()
    expect(screen.getByText("Matches this translation")).toBeTruthy()
    expect(screen.getByText("the house of him")).toBeTruthy()
  })

  // AQU-2736 (Sam, 2026-11-23): once a person rewrote it, it is headed as theirs.
  it("heads a hand-corrected reading as a translator's, not the AI's", () => {
    renderPanel({
      cell: cell({
        backtranslation: "house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: false,
      }),
    })
    expect(screen.getByText("Back-translation (by a translator)")).toBeTruthy()
    expect(screen.queryByText("AI back-translation")).toBeNull()
    expect(screen.queryByText(/written by AI/i)).toBeNull()
  })

  it("asks before Refresh replaces a hand-corrected reading, and keeps it on Cancel", () => {
    const onBt = vi.fn()
    const confirm = vi.fn(() => false)
    window.confirm = confirm
    renderPanel({
      cell: cell({
        backtranslation: "house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: false,
      }),
      visibleTranslated: "maison grande",
      onBacktranslate: onBt,
    })
    fireEvent.click(screen.getByRole("button", { name: /^refresh$/i }))
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/translator wrote/i))
    expect(onBt).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole("button", { name: /^refresh$/i }))
    expect(onBt).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), "refresh")
  })

  it("refreshes an AI reading without asking", () => {
    const onBt = vi.fn()
    const confirm = vi.fn(() => false)
    window.confirm = confirm
    renderPanel({
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
      visibleTranslated: "maison grande",
      onBacktranslate: onBt,
    })
    fireEvent.click(screen.getByRole("button", { name: /^refresh$/i }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onBt).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), "refresh")
  })

  it("does not call a reading out of date over spacing alone", () => {
    renderPanel({
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
      visibleTranslated: "maison  de lui ",
    })
    expect(screen.queryByText(/translation changed after this back-translation/i)).toBeNull()
    expect(screen.getByText("Matches this translation")).toBeTruthy()
  })

  it("keeps a gloss correction written for an earlier version, with a note", () => {
    renderPanel({ statisticalGloss: "house of-him", glossCorrected: true, glossStale: true })
    expect(screen.getByText("house of-him")).toBeTruthy()
    expect(screen.getByText(/corrected for an earlier version/i)).toBeTruthy()
  })

  it("says nothing about the statistical gloss differing when the gloss is a person's correction", () => {
    renderPanel({
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
      statisticalGloss: "his house",
      glossCorrected: true,
    })
    expect(screen.queryByText(/statistical gloss differs/i)).toBeNull()
    expect(screen.queryByRole("button", { name: /use this gloss/i })).toBeNull()
  })

  it("warns when the back-translation describes an earlier version", () => {
    renderPanel({
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
      visibleTranslated: "maison grande",
    })
    expect(screen.getByText(/translation changed after this back-translation/i)).toBeTruthy()
    expect(screen.queryByText("Matches this translation")).toBeNull()
  })

  it("surfaces a statistical disagreement as a clue, not a collapsed afterthought", () => {
    const onSave = vi.fn()
    renderPanel({
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
      statisticalGloss: "his house",
      onSaveBacktranslation: onSave,
    })
    expect(screen.getByText(/statistical gloss differs/i)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /use this gloss/i }))
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c1", translated: "maison de lui" }),
      "his house",
      false,
    )
  })

  it("lets a contributor correct the reading", () => {
    const onSave = vi.fn()
    renderPanel({
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
        backtranslationPolished: true,
      }),
      onSaveBacktranslation: onSave,
    })
    fireEvent.click(screen.getByRole("button", { name: "Edit the back-translation" }))
    const area = screen.getByRole("textbox")
    fireEvent.change(area, { target: { value: "house of him" } })
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }))
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c1" }),
      "house of him",
      false,
    )
  })

  it("locks edit for reviewers", () => {
    renderPanel({
      editable: false,
      cell: cell({
        backtranslation: "the house of him",
        backtranslationForText: "maison de lui",
      }),
    })
    expect(screen.getByLabelText("Contributor+ required to edit back-translations")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /generate back-translation/i })).toBeNull()
  })
})

/**
 * AQU-1408 §1 — the statistical gloss is correctable.
 *
 * Biblica ETT's reviewers could read the gloss, see it was wrong, and do
 * nothing about it: it was computed from validated pairs only, so on a book
 * nobody had validated it was wrong by construction. Josseline called making
 * it editable "the only thing we need". These tests hold the affordance, the
 * role floor, and the way back out of a correction.
 */
describe("BacktranslationPanel — correcting the statistical gloss (AQU-1408 §1)", () => {
  it("lets a contributor correct the gloss", () => {
    const onSaveGloss = vi.fn()
    renderPanel({ statisticalGloss: "house of him", onSaveGloss })
    fireEvent.click(screen.getByRole("button", { name: "Correct the statistical gloss" }))
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "dwelling of-him" } })
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }))
    expect(onSaveGloss).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c1", translated: "maison de lui" }),
      "dwelling of-him",
    )
  })

  // The project with too few pairs to produce a gloss is exactly the project
  // whose reviewers have the most to say. Gating the pencil on the computed
  // gloss existing would lock them out at the moment they need it.
  it("offers the correction even when the corpus produced no gloss", () => {
    renderPanel({ statisticalGloss: "", onSaveGloss: vi.fn() })
    expect(screen.getByText(/translate a few more lines/i)).toBeTruthy()
    expect(screen.getByRole("button", { name: "Correct the statistical gloss" })).toBeTruthy()
  })

  it("clearing the box withdraws the correction rather than cancelling the edit", () => {
    const onSaveGloss = vi.fn()
    renderPanel({ statisticalGloss: "dwelling of-him", glossCorrected: true, onSaveGloss })
    fireEvent.click(screen.getByRole("button", { name: "Correct the statistical gloss" }))
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } })
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }))
    expect(onSaveGloss).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), "")
  })

  it("does not emit a write when the text comes back unchanged", () => {
    const onSaveGloss = vi.fn()
    renderPanel({ statisticalGloss: "house of him", onSaveGloss })
    fireEvent.click(screen.getByRole("button", { name: "Correct the statistical gloss" }))
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }))
    expect(onSaveGloss).not.toHaveBeenCalled()
  })

  it("cancel leaves the gloss and the correction alone", () => {
    const onSaveGloss = vi.fn()
    renderPanel({ statisticalGloss: "house of him", onSaveGloss })
    fireEvent.click(screen.getByRole("button", { name: "Correct the statistical gloss" }))
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "dwelling" } })
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }))
    expect(onSaveGloss).not.toHaveBeenCalled()
    expect(screen.getByText("house of him")).toBeTruthy()
  })

  // A reader weighing the gloss needs to know whether it is the corpus's own
  // guess or a colleague's correction of it.
  it("marks a corrected gloss, and drops the computed-gloss small print", () => {
    renderPanel({ statisticalGloss: "dwelling of-him", glossCorrected: true })
    expect(screen.getByText(/corrected by a translator/i)).toBeTruthy()
    expect(screen.queryByText(/built from your project's existing translations without ai/i)).toBeNull()
  })

  it("keeps the small print on an uncorrected gloss", () => {
    renderPanel({ statisticalGloss: "house of him" })
    expect(screen.queryByText(/corrected by a translator/i)).toBeNull()
    expect(screen.getByText(/built from your project's existing translations without ai/i)).toBeTruthy()
  })

  it("shows a reviewer why they cannot correct it instead of hiding the control", () => {
    renderPanel({ editable: false, statisticalGloss: "house of him" })
    const locked = screen.getByLabelText("Contributor+ required to correct the gloss")
    expect(locked).toBeTruthy()
    expect((locked as HTMLButtonElement).disabled).toBe(true)
  })
})

// AQU-2260 (Sam, Oct 29): a hover may only NAME an icon-only button.
describe("BacktranslationPanel — explanations open on click", () => {
  it("explains the AI back-translation behind its (i), on a click", async () => {
    renderPanel({
      cell: cell({ backtranslation: "the house of him", backtranslationForText: "maison de lui" }),
    })
    await expectClickNote(
      screen.getByRole("button", { name: "About AI back-translation" }),
      "A literal translation back into your source language",
    )
  })

  it("says why a reviewer cannot edit the back-translation, on a click", async () => {
    renderPanel({
      editable: false,
      cell: cell({ backtranslation: "the house of him", backtranslationForText: "maison de lui" }),
    })
    await expectDisabledNote(
      screen.getByLabelText("Contributor+ required to edit back-translations"),
      "Contributor+ required to edit back-translations",
    )
  })

  it("says why a reviewer cannot correct the gloss, on a click", async () => {
    renderPanel({ editable: false, statisticalGloss: "house of him" })
    await expectDisabledNote(
      screen.getByLabelText("Contributor+ required to correct the gloss"),
      "Contributor+ required to correct the gloss",
    )
  })
})
