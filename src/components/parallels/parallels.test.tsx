// AQU-2995: a row's chip, the Parallels panel and the store between them, fed
// by the route's own response shape.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import type { ParallelsResponse } from "@/lib/sync/parallels-read"
import {
  configureParallels,
  onParallelsPanelRequested,
  resetParallelsStoreForTest,
} from "@/lib/parallels/parallels-store"
import {
  readParallelsTranslatedOnly,
  resetParallelsTranslatedOnlyForTest,
  writeParallelsTranslatedOnly,
} from "@/lib/parallels/open-state"
import { ParallelRowChip } from "./ParallelRowChip"
import { ParallelsSidebar } from "./ParallelsSidebar"

const RESPONSE: ParallelsResponse = {
  parallels: {
    "psa-18-6": [
      {
        cellId: "sam-22-7",
        fileId: "2sa",
        sourceText: "In my distress I called upon the LORD, and cried to my God",
        targetText: "En mi angustia invoqué al SEÑOR",
        validated: true,
        canonicalRef: "2SA 22:7",
        similarity: 0.9,
      },
      {
        cellId: "psa-120-1",
        fileId: "psa",
        sourceText: "In my distress I cried unto the LORD, and he heard me",
        targetText: "",
        validated: false,
        canonicalRef: "PSA 120:1",
        similarity: 0.62,
        relevance: 0.4,
        sharedSpans: [[6, 14]],
      },
    ],
  },
}

const fileNameFor = (fileId: string) => (fileId === "2sa" ? "2 Samuel" : undefined)

function renderRow(target: string, onInsert?: (text: string) => void) {
  return render(
    <>
      <ParallelRowChip
        cellId="psa-18-6"
        label="PSA 18:6"
        source="In my distress I called upon the LORD, and cried unto my God"
        target={target}
        enabled
        active={false}
        fileNameFor={fileNameFor}
        onInsert={onInsert}
      />
      <ParallelsSidebar
        onClose={() => {}}
        fileNameFor={fileNameFor}
        onOpenVerse={() => {}}
        pairCount={0}
        differCount={0}
      />
    </>,
  )
}

describe("parallel passages in the editor", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(async () => Response.json(RESPONSE))
    vi.stubGlobal("fetch", fetchMock)
    configureParallels({ projectId: "p1", fileId: "psa", lane: "", getJwt: async () => "jwt" })
  })
  afterEach(() => {
    resetParallelsStoreForTest()
    writeParallelsTranslatedOnly(false)
    resetParallelsTranslatedOnlyForTest()
    vi.unstubAllGlobals()
  })

  it("offers an empty verse its parallel's translation, from the row and from the panel", async () => {
    const onInsert = vi.fn()
    const opened = vi.fn()
    onParallelsPanelRequested(opened)
    renderRow("", onInsert)

    const chip = await screen.findByTestId("parallel-chip")
    expect(chip).toHaveAttribute("data-parallel-state", "reuse")
    expect(chip).toHaveTextContent("2SA 22:7 · 90% · translated")
    // One request for the row, asking about this file's cell in this lane.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      fileId: "psa", cellIds: ["psa-18-6"], targetLang: "",
    })

    fireEvent.click(screen.getByTestId("parallel-use"))
    expect(onInsert).toHaveBeenLastCalledWith("En mi angustia invoqué al SEÑOR")

    // The chip opens the panel on this verse: the parallel as a card, the
    // verse that only shares wording listed under it, its shared word marked
    // and no reuse button.
    fireEvent.click(chip)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(await screen.findByTestId("parallel-card-target")).toHaveTextContent("En mi angustia invoqué al SEÑOR")
    const related = screen.getByTestId("parallel-related")
    expect(related).toHaveTextContent("PSA 120:1")
    expect([...related.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["distress"])
    expect(screen.getAllByTestId("parallel-card-use")).toHaveLength(1)
    fireEvent.click(screen.getByTestId("parallel-card-use"))
    expect(onInsert).toHaveBeenCalledTimes(2)

    // "Only translated verses" hides the verse that has no translation, and
    // the choice is kept for the next visit.
    fireEvent.click(screen.getByTestId("parallels-translated-only"))
    expect(screen.queryByTestId("parallel-related")).toBeNull()
    expect(screen.getByTestId("parallel-card")).toBeInTheDocument()
    expect(readParallelsTranslatedOnly()).toBe(true)
    fireEvent.click(screen.getByTestId("parallels-translated-only"))
    expect(screen.getByTestId("parallel-related")).toBeInTheDocument()
  })

  it.each([
    ["En mi angustia invoqué al SEÑOR", "same"],
    ["En mi aflicción llamé al SEÑOR", "differs"],
  ])("says how a translated verse compares with its parallel (%s)", async (target, state) => {
    renderRow(target, vi.fn())
    expect(await screen.findByTestId("parallel-chip")).toHaveAttribute("data-parallel-state", state)
    // Nothing to reuse into a verse that is already translated.
    expect(screen.queryByTestId("parallel-use")).toBeNull()
  })

  // A quotation can read quite differently from the verse it quotes: it is
  // named and shown, but its translation is not offered for this verse.
  it("shows a listed parallel that is not a near-copy, credited and without reuse", async () => {
    const [first, second] = RESPONSE.parallels["psa-18-6"]
    fetchMock.mockImplementation(async () => Response.json({
      parallels: {
        "psa-18-6": [
          { ...first, canonicalRef: "ROM 3:4", similarity: 0.4, sharedSpans: [[6, 14]], listed: true },
          second,
        ],
      },
    } satisfies ParallelsResponse))
    renderRow("", vi.fn())
    const chip = await screen.findByTestId("parallel-chip")
    expect(chip).toHaveAttribute("data-parallel-state", "listed")
    expect(chip).toHaveTextContent("Parallel: ROM 3:4")
    expect(screen.queryByTestId("parallel-use")).toBeNull()

    fireEvent.click(chip)
    const card = await screen.findByTestId("parallel-card")
    expect(card).toHaveTextContent("En mi angustia invoqué al SEÑOR")
    expect(card).not.toHaveTextContent("%")
    expect(screen.queryByTestId("parallel-card-use")).toBeNull()
    expect(screen.getByText("Similar verses")).toBeInTheDocument()
    const credit = screen.getByTestId("ubs-parallels-credit")
    expect(credit).toHaveTextContent("UBS Parallel Passage Database, © 2023 United Bible Societies · CC BY-SA 4.0")
    expect([...credit.querySelectorAll("a")]).toHaveLength(2)
  })

  it("shows no button on a row that cannot take the write", async () => {
    renderRow("")
    await screen.findByTestId("parallel-chip")
    expect(screen.queryByTestId("parallel-use")).toBeNull()
    fireEvent.click(screen.getByTestId("parallel-chip"))
    await screen.findByTestId("parallel-card")
    expect(screen.queryByTestId("parallel-card-use")).toBeNull()
  })
})
