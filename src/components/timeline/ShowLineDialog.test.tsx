// AQU-2503 (Sam, Nov 9): the window that brings a hidden line back — drawing 5
// of Hidden Lines Options, element by element, driven by the real plans for
// drawings 3 and 4 (lib/timeline/show-line).
import { fireEvent, render, screen, within } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { planShowLine, type ShowConsequence, type ShowLinePlan } from "@/lib/timeline/show-line"
import { ShowLineDialog, type ShowLineName } from "./ShowLineDialog"

const take = (id: string, ms: number, extra: Record<string, unknown> = {}) => ({
  [`audio-${id}-take.webm`]: { type: "audio", url: `frontier-audio://${id}`, slot: "recording", durationMs: ms, ...extra },
})
const book = (id: string, ms?: number, over: Partial<CellData> = {}): CellData =>
  ({
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    ...(ms ? { selectedAudioId: `audio-${id}-take.webm`, attachments: take(id, ms) } : { attachments: {} }),
    ...over,
  }) as unknown as CellData
/** Drawing 3: five 4 s lines, line 3 hidden (with a take, or without). */
const drawn = (l3Take = true) => [book("1", 4_000), book("2", 4_000), book("3", l3Take ? 4_000 : undefined, { hidden: true }), book("4", 4_000), book("5", 4_000)]
const cue = (id: string, start: number, end: number, over: Partial<CellData> = {}): CellData =>
  ({ id, fileId: "f1", original: id, translated: "", medium: "text", startTime: start, endTime: end, attachments: {}, ...over }) as unknown as CellData
/** Drawing 4: line 2 stretched to 10 s, across where line 3 (8.5–12) began. */
const stretched = [cue("1", 0, 4), cue("2", 4.5, 10), cue("3", 8.5, 12, { hidden: true }), cue("4", 12.5, 16), cue("5", 16.5, 20)]

const nameOf = (cellId: string): ShowLineName => ({ number: cellId })
/** A choice's one line, as read: numbers are isolated in translated prose. */
const says = (id: string) => (screen.getByTestId(`show-line-choice-${id}-says`).textContent ?? "").replace(/[\u2068\u2069]/g, "")
function open(plan: ShowLinePlan) {
  if (plan.kind === "show") throw new Error("no window")
  const onShow = vi.fn()
  const onCancel = vi.fn()
  render(<ShowLineDialog plan={plan} name={nameOf("3")} nameOf={nameOf} onShow={onShow} onCancel={onCancel} />)
  return { onShow, onCancel, dialog: screen.getByTestId("show-line-dialog") }
}

describe("following the recordings (drawing 5)", () => {
  it("as drawn: title, why, two choices with one line each, Cancel and Show line", () => {
    const { dialog } = open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() }))
    expect(within(dialog).getByText("Show line 3 again")).toBeInTheDocument()
    expect(screen.getByTestId("show-line-why")).toHaveTextContent("The lines after it closed up while it was hidden.")
    expect(screen.getByTestId("show-line-choice-makeRoom")).toHaveTextContent("Make room for it")
    expect(says("makeRoom")).toBe("Lines 4 and 5 move 4.0 s later.")
    expect(screen.getByTestId("show-line-choice-withoutRoom")).toHaveTextContent("Bring it back without room")
    expect(says("withoutRoom")).toBe("Nothing moves. Its take plays over line 4's.")
    expect(screen.getByTestId("show-line-cancel")).toHaveTextContent("Cancel")
    expect(screen.getByTestId("show-line-confirm")).toHaveTextContent("Show line")
  })

  it("the first choice is the default", () => {
    const { onShow } = open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() }))
    expect(screen.getByTestId("show-line-choice-makeRoom")).toHaveAttribute("data-selected", "true")
    fireEvent.click(screen.getByTestId("show-line-confirm"))
    expect(onShow).toHaveBeenCalledWith("makeRoom")
  })

  it("picking the other choice brings it back that way", () => {
    const { onShow } = open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() }))
    fireEvent.click(within(screen.getByTestId("show-line-choice-withoutRoom")).getByRole("radio"))
    fireEvent.click(screen.getByTestId("show-line-confirm"))
    expect(onShow).toHaveBeenCalledWith("withoutRoom")
  })

  it("a line with no take: without room shows as the marker", () => {
    open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn(false) }))
    expect(says("withoutRoom")).toBe("Nothing moves. It shows as a marker between the lines.")
  })

  it("Cancel keeps it hidden", () => {
    const { onShow, onCancel } = open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() }))
    fireEvent.click(screen.getByTestId("show-line-cancel"))
    expect(onCancel).toHaveBeenCalled()
    expect(onShow).not.toHaveBeenCalled()
  })

  it("Escape keeps it hidden", () => {
    const { onShow, onCancel } = open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() }))
    fireEvent.keyDown(screen.getByTestId("show-line-dialog"), { key: "Escape" })
    expect(onCancel).toHaveBeenCalled()
    expect(onShow).not.toHaveBeenCalled()
  })

  it("the longer text is behind a click on the (i), not a hover; the choice stays as it was", () => {
    open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() }))
    const text = screen.getByTestId("show-line-choice-withoutRoom-info-text")
    expect(text).toHaveAttribute("data-open", "false")
    fireEvent.mouseEnter(screen.getByTestId("show-line-choice-withoutRoom-info"))
    expect(text).toHaveAttribute("data-open", "false")
    fireEvent.click(screen.getByTestId("show-line-choice-withoutRoom-info"))
    expect(text).toHaveAttribute("data-open", "true")
    expect(text).toHaveTextContent("Drag the takes apart yourself")
    expect(screen.getByTestId("show-line-choice-makeRoom")).toHaveAttribute("data-selected", "true")
  })
})

describe("following the source (drawing 4)", () => {
  it("names the line across its time, and offers old time back, then fit", () => {
    const { onShow } = open(planShowLine({ cellId: "3", timing: "dubbing", lines: stretched }))
    expect(screen.getByTestId("show-line-why")).toHaveTextContent("Line 2 now runs across its time.")
    expect(screen.getByTestId("show-line-choice-oldTime")).toHaveTextContent("Give it its old time back")
    expect(says("oldTime")).toBe("Line 2 is trimmed to end where it starts.")
    expect(screen.getByTestId("show-line-choice-fit")).toHaveTextContent("Fit it into the space that's left")
    expect(says("fit")).toBe("It comes back shorter: 2.0 s instead of 3.5 s.")
    fireEvent.click(screen.getByTestId("show-line-confirm"))
    expect(onShow).toHaveBeenCalledWith("oldTime")
  })

  it("nothing can make room: one line, Cancel and Show line (DECISIONS 3)", () => {
    const lines = [...stretched.map((c) => (c.id === "2" ? cue("2", 4.5, 8) : c)), cue("x", 8.6, 11.9)]
    const plan = planShowLine({ cellId: "3", timing: "dubbing", lines })
    const { onShow } = open(plan)
    expect(screen.queryAllByRole("radio")).toHaveLength(0)
    expect(screen.getByTestId("show-line-why")).toHaveTextContent("It comes back over line x.")
    fireEvent.click(screen.getByTestId("show-line-confirm"))
    expect(onShow).toHaveBeenCalledWith(null)
  })
})

describe("a line known by its name", () => {
  it("is named, not numbered", () => {
    const plan = planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() })
    if (plan.kind === "show") throw new Error("no window")
    const named = (id: string): ShowLineName => ({ text: `Ruth 1:${id}` })
    render(<ShowLineDialog plan={plan} name={named("3")} nameOf={named} onShow={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByText("Show Ruth 1:3 again")).toBeInTheDocument()
    expect(says("makeRoom")).toBe("Ruth 1:4 and Ruth 1:5 move 4.0 s later.")
    expect(says("withoutRoom")).toBe("Nothing moves. Its take plays over Ruth 1:4's.")
  })
})

// Review (Nov 10), finding 12: in a right-to-left interface the explanation
// opens under the choice's name, not under its radio button — start and end
// spacing, never left and right.
describe("right-to-left", () => {
  it("the (i) and its explanation are spaced by start and end, not left and right", () => {
    open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() }))
    const text = screen.getByTestId("show-line-choice-makeRoom-info-text")
    const toggle = screen.getByTestId("show-line-choice-makeRoom-info").parentElement!
    for (const el of [text, toggle]) {
      expect(el.className).not.toMatch(/(^|\s)(pl|pr|ml|mr)-/)
    }
    expect(text.className).toMatch(/(^|\s)ps-8(\s|$)/)
    expect(toggle.className).toMatch(/(^|\s)pe-1(\s|$)/)
  })
})

// Review (Nov 10), finding 10: when the plan changed while the window was
// open, it shows the new choices and says so.
describe("when something changed while it was open", () => {
  it("says so, above the new choices", () => {
    const plan = planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() })
    if (plan.kind === "show") throw new Error("no window")
    render(<ShowLineDialog plan={plan} name={nameOf("3")} nameOf={nameOf} changed onShow={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByTestId("show-line-changed")).toHaveTextContent("Something changed while this was open. Check the choices again.")
  })

  it("says nothing otherwise", () => {
    open(planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() }))
    expect(screen.queryByTestId("show-line-changed")).toBeNull()
  })
})

// Review (Nov 10), finding 4: the (i) describes what happens here, not a red
// take that does not exist.
describe("without room, the next line having no take", () => {
  it("its (i) says the next line gives up its room", () => {
    const lines = [book("1", 4_000), book("2", 4_000), book("3", 4_000, { hidden: true }), book("4"), book("5", 4_000)]
    open(planShowLine({ cellId: "3", timing: "audioFirst", lines }))
    fireEvent.click(screen.getByTestId("show-line-choice-withoutRoom-info"))
    const text = screen.getByTestId("show-line-choice-withoutRoom-info-text")
    expect(text).toHaveTextContent("gives up the room")
    expect(text).not.toHaveTextContent("red")
  })
})

// Question 33 (d), Sam's pick: when the window asks again because something
// changed, it keeps the person's choice while that choice is still offered.
describe("asked again", () => {
  it("starts on the choice the person had made", () => {
    const plan = planShowLine({ cellId: "3", timing: "audioFirst", lines: drawn() })
    if (plan.kind === "show") throw new Error("no window")
    render(<ShowLineDialog plan={plan} name={nameOf("3")} nameOf={nameOf} changed initialChoice="withoutRoom" onShow={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByTestId("show-line-choice-withoutRoom")).toHaveAttribute("data-selected", "true")
    expect(screen.getByTestId("show-line-choice-makeRoom")).not.toHaveAttribute("data-selected")
  })

  it("starts on the first choice when the one made is no longer offered", () => {
    const plan = planShowLine({ cellId: "3", timing: "dubbing", lines: stretched })
    if (plan.kind === "show") throw new Error("no window")
    render(<ShowLineDialog plan={plan} name={nameOf("3")} nameOf={nameOf} changed initialChoice="withoutRoom" onShow={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByTestId("show-line-choice-oldTime")).toHaveAttribute("data-selected", "true")
  })
})

// Third review (Nov 10), finding 7: every sentence true.
describe("the sentences say what happens", () => {
  const NONE = { rooms: [], places: [], retimes: [] }
  const plan = (withoutRoom: ShowConsequence, makeRoom: ShowConsequence = { kind: "moves", cellIds: ["4", "5"], bySec: 4 }): ShowLinePlan => ({
    kind: "choose", timing: "audioFirst", reason: { kind: "closedUp" }, recorded: true,
    choices: [{ id: "makeRoom", writes: NONE, consequence: makeRoom }, { id: "withoutRoom", writes: NONE, consequence: withoutRoom }],
  })

  it("when the lines do not all move by as much, the seconds are said of the one line they are", () => {
    open(plan({ kind: "over", cellId: "4" }, { kind: "moves", cellIds: ["4", "5", "6"], bySec: 1.6, measuredOn: "5" }))
    expect(says("makeRoom")).toBe("Lines 4 to 6 move by different amounts. Line 5 moves 1.6 s later.")
  })

  it("the (i) beside Bring it back without room never says nothing moves while the line above says lines move", () => {
    open(plan({ kind: "moves", cellIds: ["4", "5"], bySec: 0.5 }))
    fireEvent.click(screen.getByTestId("show-line-choice-withoutRoom-info"))
    expect(says("withoutRoom")).toBe("Lines 4 and 5 move 0.5 s later.")
    expect(screen.getByTestId("show-line-choice-withoutRoom-info-text").textContent).not.toMatch(/Nothing moves/)
  })
})
