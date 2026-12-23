import { describe, it, expect, beforeEach } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { RightSidebarPanel } from "./RightSidebarPanel"

describe("RightSidebarPanel", () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it("renders children at the default width and exposes a resize handle", () => {
    const { container } = render(
      <RightSidebarPanel storageKey="test-panel" defaultWidth={320} resizeLabel="Resize test panel">
        <div data-testid="panel-body">body</div>
      </RightSidebarPanel>,
    )

    expect(screen.getByTestId("panel-body")).toBeInTheDocument()
    const shell = container.querySelector('[data-slot="right-sidebar-panel"]')
    expect(shell).toHaveStyle({ width: "320px" })
    expect(screen.getByRole("separator", { name: /resize test panel/i })).toBeInTheDocument()
  })

  it("restores a previously stored width", () => {
    localStorage.setItem("right-sidebar-width:test-panel", "480")
    const { container } = render(
      <RightSidebarPanel storageKey="test-panel" defaultWidth={320}>
        <div>body</div>
      </RightSidebarPanel>,
    )
    expect(container.querySelector('[data-slot="right-sidebar-panel"]')).toHaveStyle({
      width: "480px",
    })
  })

  it("widens on ArrowLeft and persists", () => {
    render(
      <RightSidebarPanel storageKey="test-panel" defaultWidth={320} minWidth={240} maxWidth={640}>
        <div>body</div>
      </RightSidebarPanel>,
    )
    const handle = screen.getByRole("separator", { name: /resize panel/i })
    fireEvent.keyDown(handle, { key: "ArrowLeft" })
    expect(handle).toHaveAttribute("aria-valuenow", "328")
    expect(localStorage.getItem("right-sidebar-width:test-panel")).toBe("328")
  })

  // Mirrored, the panel is on the left of the window and its boundary with the
  // editor is its right edge, so dragging right is what makes it wider.
  it.each([
    { dir: "ltr", key: "ArrowLeft", dragTo: 80 },
    { dir: "rtl", key: "ArrowRight", dragTo: 120 },
  ])("widens away from the panel in $dir", ({ dir, key, dragTo }) => {
    render(
      <div style={{ direction: dir as "ltr" | "rtl" }}>
        <RightSidebarPanel storageKey="test-panel" defaultWidth={320}>
          <div>body</div>
        </RightSidebarPanel>
      </div>,
    )
    const handle = screen.getByRole("separator", { name: /resize panel/i })
    handle.setPointerCapture = () => {}
    fireEvent.keyDown(handle, { key })
    expect(handle).toHaveAttribute("aria-valuenow", "328")
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 100 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: dragTo })
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: dragTo })
    expect(handle).toHaveAttribute("aria-valuenow", "348")
  })
})
