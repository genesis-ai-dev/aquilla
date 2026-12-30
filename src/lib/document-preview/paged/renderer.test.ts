import { afterEach, describe, expect, it, vi } from "vitest"
import type { DisplayFormat, DisplayPage, DisplayPageBox } from "./display"
import type { PagedPages } from "./engine"
import { createPagedRenderer, type PagedRenderer } from "./renderer"

const FORMAT: DisplayFormat = {
  id: 0,
  family: "Minion Pro",
  style: "Regular",
  ligatures: false,
  size: 9.5,
  horizontalScale: 0.92,
  tracking: 0,
  shift: 0,
  skew: 0,
  color: "rgb(0 0 0)",
  underline: false,
  strike: false,
}

function display(index: number, text = `text of page ${index}`): DisplayPage {
  return {
    index,
    ops: [
      { op: "path", d: "M0 0L10 0", dx: 0, dy: 0, stroke: "rgb(0 0 0)", strokeWidth: 1 },
      {
        op: "line",
        y: 20,
        key: `Stories/Story_u1.xml#p${index}`,
        slot: 2,
        lastSlot: 2,
        left: 10,
        right: 110,
        height: 10,
        letterSpacing: 0,
        glyphScale: 1,
        runs: [{ x: 10, text, format: 0, wordSpacing: 1.5, elastic: true }],
      },
    ],
    notes: index === 1 ? ["unsupported"] : [],
    unsupported: index === 1 ? ["Table"] : [],
  }
}

const boxes = (count: number): DisplayPageBox[] => Array.from({ length: count }, (_, index) => ({
  width: 400,
  height: 590,
  name: String(index + 1),
  spread: Math.floor((index + 1) / 2),
  side: index % 2 === 0 ? "right" : "left",
}))

let renderer: PagedRenderer | undefined

/** A renderer over the test's document, whose window is 1024 by 768. */
function mount(options: { missing?: boolean; onPick?: (key: string, slot: number) => void } = {}) {
  const asked: number[][] = []
  const texts = new Map<number, string>()
  const requestPages = vi.fn(async (indexes: readonly number[]): Promise<PagedPages> => {
    asked.push([...indexes])
    return {
      formats: asked.length === 1 ? [FORMAT] : [],
      pages: indexes.map((index) => display(index, texts.get(index))),
      timings: {},
    }
  })
  renderer = createPagedRenderer({
    doc: document,
    requestPages,
    labels: { page: (name) => `Page ${name}`, note: (note) => `note:${note}` },
    schedule: (run) => run(),
    ...(options.missing ? { isMissing: () => true } : {}),
    ...(options.onPick ? { onPick: options.onPick } : {}),
  })
  const pages = (): number[] => [...document.querySelectorAll<HTMLElement>(".pp-page")]
    .map((page) => Number(page.dataset.page))
    .sort((left, right) => left - right)
  const settle = async (): Promise<void> => {
    await vi.waitFor(() => expect(requestPages.mock.results.length).toBe(requestPages.mock.calls.length))
    await Promise.all(requestPages.mock.results.map((result) => result.value))
    await Promise.resolve()
  }
  return { renderer, asked, texts, pages, settle }
}

afterEach(() => {
  renderer?.destroy()
  renderer = undefined
  document.documentElement.scrollTop = 0
})

describe("paged renderer", () => {
  it("gives every page its place at once and draws only the ones near the window", async () => {
    const { renderer: paged, asked, pages, settle } = mount()
    paged.setLayout(boxes(40))
    await settle()
    // Fitted to the window's width a page is 1 000 by 1 475 px, with 24 px above each for its flag:
    // the first two reach the window and the screen below it, the other 38 have no elements.
    expect(document.querySelector<HTMLElement>(".pp")!.style.height).toBe(`${40 * 1475 + 40 * 24 + 12}px`)
    expect(pages()).toEqual([0, 1])
    expect(asked).toEqual([[0, 1]])
    expect(document.querySelector(".pp-page svg text")?.textContent).toBe("text of page 0")
    expect(document.querySelector(".pp-page")?.getAttribute("aria-label")).toBe("Page 1")

    document.documentElement.scrollTop = 24 + 10 * (1475 + 24)
    document.dispatchEvent(new Event("scroll"))
    await settle()
    expect(pages()).toEqual([9, 10, 11])
    expect(asked[1]).toEqual([10, 9, 11])
  })

  it("draws a changed page again only when it is on screen, and keeps the old drawing until then", async () => {
    const { renderer: paged, asked, texts, settle } = mount()
    paged.setLayout(boxes(40))
    await settle()
    texts.set(0, "new text")
    texts.set(30, "never seen")
    paged.invalidate([0, 30], false)
    expect(document.querySelector(".pp-page svg text")?.textContent).toBe("text of page 0")
    await settle()
    expect(asked[1]).toEqual([0])
    expect(document.querySelector(".pp-page svg text")?.textContent).toBe("new text")

    paged.invalidate([], true)
    await settle()
    expect(asked[2]).toEqual([0, 1])
  })

  it("writes a run with its format, its place and its spacing, and escapes the package's text", async () => {
    const { renderer: paged, texts, settle } = mount()
    texts.set(0, `<b>"a" & b</b>`)
    paged.setLayout(boxes(1))
    await settle()
    const run = document.querySelector(".pp-page svg text")!
    expect(run.textContent).toBe(`<b>"a" & b</b>`)
    expect(document.querySelector(".pp-page svg b")).toBeNull()
    expect(run.getAttribute("class")).toBe("f0")
    // Set at 92% of its width: the transform narrows it, so the space added to a word is written wider.
    expect(run.getAttribute("transform")).toBe("translate(10 20) scale(0.92 1)")
    expect(run.getAttribute("style")).toBe("word-spacing:1.63px")
    expect([...document.querySelectorAll("style")].some((style) => (
      style.textContent?.includes(`.f0{font-family:"Minion Pro/Regular", "Minion Pro", serif`)
    ))).toBe(true)
  })

  it("flags a page the composer could not set exactly, or whose font is missing", async () => {
    const { renderer: paged, settle } = mount({ missing: true })
    paged.setLayout(boxes(2))
    await settle()
    const flags = [...document.querySelectorAll<HTMLElement>(".pp-flag")]
    expect(flags.map((flag) => flag.textContent)).toEqual(["note:missing-font", "note:unsupported · note:missing-font"])
    expect(flags[1]!.title).toBe("Table")
  })

  it("lays facing pages side by side, reports the line that was clicked, and highlights a paragraph", async () => {
    const onPick = vi.fn()
    const { renderer: paged, settle } = mount({ onPick })
    paged.setLayout(boxes(3))
    paged.setView({ spreads: true, zoom: 1 })
    await settle()
    const [first, second, third] = [...document.querySelectorAll<HTMLElement>(".pp-page")]
    // Page 1 stands alone; pages 2 and 3 are one spread, on one row.
    expect(second!.style.top).toBe(third!.style.top)
    expect(second!.style.top).not.toBe(first!.style.top)
    expect(Number.parseFloat(third!.style.left) - Number.parseFloat(second!.style.left)).toBeCloseTo(400 * 96 / 72)

    second!.querySelector(".ln text")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(onPick).toHaveBeenCalledWith("Stories/Story_u1.xml#p1", 2)

    paged.setActive({ key: "Stories/Story_u1.xml#p1", slots: [] })
    expect([...document.querySelectorAll(".ln.act")].map((line) => line.getAttribute("data-k"))).toEqual(["Stories/Story_u1.xml#p1"])
    // The line holds slot 2 only: a cell that holds another slot of the paragraph does not light it.
    paged.setActive({ key: "Stories/Story_u1.xml#p1", slots: [5] })
    expect(document.querySelector(".ln.act")).toBeNull()
    paged.setActive({ key: "Stories/Story_u1.xml#p1", slots: [5, 2] })
    expect(document.querySelectorAll(".ln.act")).toHaveLength(1)
    paged.setActive(null)
    expect(document.querySelector(".ln.act")).toBeNull()
  })
})
