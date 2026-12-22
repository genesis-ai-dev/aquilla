import { act, render } from "@testing-library/react"
import { useRef } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { revealInList, usePhoneTyping } from "./usePhoneTyping"

/** A fake visual viewport whose height a test sets, as a keyboard would. */
class FakeViewport extends EventTarget {
  height = 844
  width = 390
  pageTop = 0
  scale = 1
  setHeight(h: number) {
    this.height = h
    this.dispatchEvent(new Event("resize"))
  }
  /** A pinch-zoom: the visible area shrinks by the zoom, in page pixels. */
  zoom(scale: number) {
    this.scale = scale
    this.height = 844 / scale
    this.width = 390 / scale
    this.dispatchEvent(new Event("resize"))
  }
  /** Turning the phone: width and height change in one resize. */
  rotate(width: number, height: number) {
    this.width = width
    this.height = height
    this.dispatchEvent(new Event("resize"))
  }
  /** Safari panning the page to show the caret. */
  pan(pageTop: number) {
    this.pageTop = pageTop
    this.dispatchEvent(new Event("scroll"))
  }
}

let vv: FakeViewport
let phone = true
/** The layout viewport's height (`clientHeight`). */
let layoutHeight = 844

function Harness() {
  const ref = useRef<HTMLDivElement | null>(null)
  const typing = usePhoneTyping(ref)
  return (
    <div ref={ref} data-testid="frame" data-typing={typing ? "yes" : "no"}>
      <div data-grid-row="">
        <div data-testid="box" contentEditable suppressContentEditableWarning tabIndex={0} />
      </div>
      <div data-grid-row="">
        <div data-testid="box2" contentEditable suppressContentEditableWarning tabIndex={0} />
      </div>
      <input data-testid="search" />
    </div>
  )
}

async function flush() {
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(() => r(null)))
  })
}

beforeEach(() => {
  vv = new FakeViewport()
  phone = true
  layoutHeight = 844
  vi.stubGlobal("visualViewport", vv)
  // The layout viewport: the full screen, kept while the keyboard is up.
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => layoutHeight })
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("orientation") ? true : phone,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function setup() {
  const view = render(<Harness />)
  const frame = view.getByTestId("frame")
  const box = view.getByTestId("box")
  const box2 = view.getByTestId("box2")
  // happy-dom does not compute isContentEditable from the attribute.
  Object.defineProperty(box, "isContentEditable", { value: true })
  Object.defineProperty(box2, "isContentEditable", { value: true })
  return { ...view, frame, box, box2 }
}

describe("usePhoneTyping", () => {
  it("steps aside only once the keyboard is up, and fits the frame above it", async () => {
    const { frame, box } = setup()
    act(() => box.focus())
    await flush()
    expect(frame.dataset.typing).toBe("no")
    act(() => vv.setHeight(500))
    expect(frame.dataset.typing).toBe("yes")
    expect(frame.style.height).toBe("500px")
  })

  it("comes back when the keyboard closes with the box still focused (Android back)", async () => {
    const { frame, box } = setup()
    act(() => box.focus())
    await flush()
    act(() => vv.setHeight(500))
    act(() => vv.setHeight(844))
    expect(frame.dataset.typing).toBe("no")
    expect(frame.style.height).toBe("")
  })

  it("starts over after a rotation, so landscape is not taken for the keyboard", async () => {
    const { frame, box } = setup()
    act(() => box.focus())
    await flush()
    // Landscape on a small phone: the whole screen is now 390px tall.
    layoutHeight = 390
    act(() => vv.rotate(844, 390))
    expect(frame.dataset.typing).toBe("no")
    act(() => vv.rotate(844, 200))
    expect(frame.dataset.typing).toBe("yes")
    act(() => vv.rotate(844, 390))
    expect(frame.dataset.typing).toBe("no")
  })

  it("comes back when the box loses focus", async () => {
    const { frame, box, getByTestId } = setup()
    act(() => box.focus())
    await flush()
    act(() => vv.setHeight(500))
    act(() => getByTestId("search").focus())
    await flush()
    expect(frame.dataset.typing).toBe("no")
    expect(frame.style.height).toBe("")
  })

  it("never applies off a phone (desktop, tablets)", async () => {
    phone = false
    const { frame, box } = setup()
    act(() => box.focus())
    await flush()
    act(() => vv.setHeight(500))
    expect(frame.dataset.typing).toBe("no")
    expect(frame.style.height).toBe("")
  })

  it("keeps the chrome away while focus moves from one box to the next", async () => {
    const { frame, box, box2 } = setup()
    act(() => box.focus())
    await flush()
    act(() => vv.setHeight(500))
    expect(frame.dataset.typing).toBe("yes")
    const seen: string[] = []
    const watch = new MutationObserver(() => seen.push(frame.dataset.typing ?? ""))
    watch.observe(frame, { attributes: true, attributeFilter: ["data-typing"] })
    act(() => box2.focus())
    await flush()
    watch.disconnect()
    expect(seen).not.toContain("no")
    expect(frame.dataset.typing).toBe("yes")
  })

  it("steps aside at once when the keyboard is already up as the box takes focus", async () => {
    vv.height = 500
    const { frame, box } = setup()
    act(() => box.focus())
    await flush()
    expect(frame.dataset.typing).toBe("yes")
  })

  it("does not take a pinch-zoom for the keyboard", async () => {
    const { frame, box } = setup()
    act(() => box.focus())
    await flush()
    act(() => vv.zoom(2))
    expect(frame.dataset.typing).toBe("no")
    expect(frame.style.height).toBe("")
  })

  it("follows Safari's pan with top, not a transform (fixed children stay on the screen)", async () => {
    const { frame, box } = setup()
    act(() => box.focus())
    await flush()
    act(() => vv.setHeight(500))
    act(() => vv.pan(120))
    expect(frame.style.transform).toBe("")
    expect(frame.style.position).toBe("relative")
    expect(frame.style.top).toBe("120px")
    act(() => vv.pan(0))
    expect(frame.style.top).toBe("")
    expect(frame.style.position).toBe("")
  })

  it("does not re-scroll the list on Safari's pan, only when the keyboard changes size", async () => {
    const { box } = setup()
    const list = box.closest("[data-testid='frame']") as HTMLElement
    list.style.overflowY = "auto"
    act(() => box.focus())
    await flush()
    act(() => vv.setHeight(500))
    const spy = vi.spyOn(box, "getBoundingClientRect")
    act(() => vv.pan(40))
    expect(spy).not.toHaveBeenCalled()
    act(() => vv.setHeight(480))
    expect(spy).toHaveBeenCalled()
  })
})

describe("revealInList", () => {
  function rect(top: number, bottom: number): DOMRect {
    return { top, bottom, height: bottom - top, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) } as DOMRect
  }

  function scene(boxTop: number, boxBottom: number) {
    const list = document.createElement("div")
    list.style.overflowY = "auto"
    const box = document.createElement("div")
    box.appendChild(document.createTextNode("first line second line third line"))
    list.appendChild(box)
    document.body.appendChild(list)
    list.getBoundingClientRect = () => rect(0, 300)
    box.getBoundingClientRect = () => rect(boxTop, boxBottom)
    return { list, box }
  }

  it("shows a box that fits whole", () => {
    const { list, box } = scene(250, 400)
    revealInList(box)
    expect(list.scrollTop).toBe(400 - 300 + 8)
    list.remove()
  })

  it("shows the caret's line, not the top, of a box taller than the space", () => {
    const { list, box } = scene(-200, 900)
    const sel = window.getSelection()!
    const range = document.createRange()
    range.setStart(box.firstChild!, 20)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)
    const caret = vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([rect(500, 520)] as unknown as DOMRectList)
    list.scrollTop = 0
    revealInList(box)
    // The caret (500–520) is brought up just above the list's bottom edge;
    // aligning the box top would have scrolled it back to -200.
    expect(caret).toHaveBeenCalled()
    expect(list.scrollTop).toBe(520 - 300 + 8)
    caret.mockRestore()
    list.remove()
  })
})
