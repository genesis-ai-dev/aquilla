// AQU-2498 (review, Nov 9): the slider takes the width its caller asks for,
// and a press lands where it is drawn, in either direction.
//
// The page lays nothing out here, so a press is measured against a control
// given a width by hand: 100 px from x = 0. What is pinned is the value a
// press 20 px from the left edge gives.
import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render } from "@testing-library/react"
import { Slider } from "./slider"

function drawVolume(onValueChange: (v: number) => void, className?: string) {
  render(
    <Slider
      min={0}
      max={1}
      step={0.01}
      value={[0.5]}
      onValueChange={(next) => onValueChange(Array.isArray(next) ? next[0] : next)}
      aria-label="Volume"
      className={className}
    />,
  )
}

/** A press 20 px in from the control's left edge, the control 100 px wide. */
function pressNearTheLeft() {
  const control = document.querySelector("[data-base-ui-slider-control]") as HTMLElement
  vi.spyOn(control, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, left: 0, right: 100, top: 0, bottom: 10, width: 100, height: 10, toJSON: () => ({}),
  } as DOMRect)
  fireEvent.pointerDown(control, { button: 0, clientX: 20, clientY: 5 })
  fireEvent.pointerUp(document, { button: 0, clientX: 20, clientY: 5 })
}

describe("Slider", () => {
  afterEach(() => {
    document.documentElement.dir = ""
  })

  // The play strip's volume popover was 48 px wide with the slider at 0 px:
  // the default full width is a `data-horizontal:` rule, emitted after plain
  // widths at the same weight, so it beat the strip's `w-28`, and a full
  // width of a popover that sizes itself to its content is nothing.
  it("takes the width its caller asks for", () => {
    drawVolume(() => {}, "w-28")
    const root = document.querySelector("[data-slot='slider']") as HTMLElement
    expect(root.className.split(/\s+/)).toContain("w-28")
    expect(root.className).not.toMatch(/(^|\s)(\S+:)?w-full(\s|$)/)
  })

  it("is full width when its caller asks for none", () => {
    drawVolume(() => {})
    const root = document.querySelector("[data-slot='slider']") as HTMLElement
    expect(root.className.split(/\s+/)).toContain("w-full")
  })

  it("left to right, a press near the left is near the bottom", () => {
    const onChange = vi.fn()
    drawVolume(onChange)
    pressNearTheLeft()
    expect(onChange).toHaveBeenLastCalledWith(0.2)
  })

  // In Arabic or Urdu the slider is drawn from the right (its fill and thumb
  // are placed from the inline start), but a press was measured from the
  // left: a press near one end moved the thumb to the other.
  it("right to left, a press near the left is near the top, as it is drawn", () => {
    document.documentElement.dir = "rtl"
    const onChange = vi.fn()
    drawVolume(onChange)
    pressNearTheLeft()
    expect(onChange).toHaveBeenLastCalledWith(0.8)
  })

  it("inside a part pinned left to right in a right-to-left interface, is measured left to right", () => {
    document.documentElement.dir = "rtl"
    const onChange = vi.fn()
    render(
      <div dir="ltr">
        <Slider min={0} max={1} step={0.01} value={[0.5]} onValueChange={(next) => onChange(Array.isArray(next) ? next[0] : next)} />
      </div>,
    )
    pressNearTheLeft()
    expect(onChange).toHaveBeenLastCalledWith(0.2)
  })
})
