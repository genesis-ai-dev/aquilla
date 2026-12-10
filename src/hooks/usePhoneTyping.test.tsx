import { act, render } from "@testing-library/react"
import { useRef } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { usePhoneTyping } from "./usePhoneTyping"

/** A fake visual viewport whose height a test sets, as a keyboard would. */
class FakeViewport extends EventTarget {
  height = 844
  pageTop = 0
  setHeight(h: number) {
    this.height = h
    this.dispatchEvent(new Event("resize"))
  }
}

let vv: FakeViewport
let phone = true

function Harness() {
  const ref = useRef<HTMLDivElement | null>(null)
  const typing = usePhoneTyping(ref)
  return (
    <div ref={ref} data-testid="frame" data-typing={typing ? "yes" : "no"}>
      <div data-grid-row="">
        <div data-testid="box" contentEditable suppressContentEditableWarning tabIndex={0} />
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
  vi.stubGlobal("visualViewport", vv)
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: phone,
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
  // happy-dom does not compute isContentEditable from the attribute.
  Object.defineProperty(box, "isContentEditable", { value: true })
  return { ...view, frame, box }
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
})
