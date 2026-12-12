/**
 * q262 / q284 (Sam, Dec 10 and 12): on lg+ a collapsed project dock is only an
 * Expand strip. Resting on it slides the sidebar out over the page after a
 * short pause; leaving puts it back after a short pause; Expand and Keep open
 * pin it. Touch: a tap on the strip opens it, a tap outside closes it.
 * Split from AppShell.test.tsx for size.
 */

import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, useNavigate } from "react-router-dom"
import { AppShell } from "./AppShell"
import { LeftDock } from "./LeftDock"

vi.mock("@/components/AccountSwitcher", () => ({ AccountSwitcher: () => null }))
vi.mock("@/hooks/useDockRailPosition", () => ({ useDockRailPosition: () => ({ position: "top" }) }))

const originalMatchMedia = window.matchMedia

function stubLgUp(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === "(min-width: 1024px)" ? matches : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
    onchange: null,
  })) as typeof window.matchMedia
}

function NavigateButton() {
  const navigate = useNavigate()
  return <button type="button" onClick={() => navigate("/project/p1/editor/file/f2")}>Open another file</button>
}

function renderStrip(props: { onDockSnap?: (closed: boolean) => void; leftDock?: React.ReactNode } = {}) {
  return render(
    <MemoryRouter initialEntries={["/project/p1/editor"]}>
      <NavigateButton />
      <AppShell
        logoSlot={<span>logo</span>}
        header={<div>header</div>}
        statusBar={null}
        leftDock={props.leftDock ?? <div>dock</div>}
        railCollapsed
        onDockSnap={props.onDockSnap}
        main={<div data-testid="page">page</div>}
      />
    </MemoryRouter>,
  )
}

const strip = () => document.querySelector<HTMLElement>('[data-slot="app-shell-dock-strip"]')!
const sidebar = () => document.querySelector<HTMLElement>('[data-slot="app-shell-dock-sidebar"]')!
const peek = () => sidebar().getAttribute("data-peek")
// React's pointer enter/leave are built from pointerover/pointerout.
const enter = (el: HTMLElement, pointerType = "mouse") => fireEvent.pointerOver(el, { pointerType })
const leave = (el: HTMLElement, pointerType = "mouse") => fireEvent.pointerOut(el, { pointerType, relatedTarget: screen.getByTestId("page") })

describe("AppShell collapsed strip overlay", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    stubLgUp(true)
  })
  afterEach(() => {
    vi.useRealTimers()
    window.matchMedia = originalMatchMedia
  })

  it("opens only after the pointer rests on the strip, so passing over does nothing", () => {
    renderStrip()
    enter(strip())
    act(() => { vi.advanceTimersByTime(150) })
    leave(strip())
    act(() => { vi.advanceTimersByTime(500) })
    expect(peek()).toBe("closed")

    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    expect(peek()).toBe("open")
    expect(sidebar()).not.toHaveAttribute("inert")
  })

  it("goes back a short pause after the pointer leaves, and stays if it comes back", () => {
    renderStrip()
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    leave(sidebar())
    act(() => { vi.advanceTimersByTime(100) })
    enter(sidebar())
    act(() => { vi.advanceTimersByTime(500) })
    expect(peek()).toBe("open")
    leave(sidebar())
    act(() => { vi.advanceTimersByTime(260) })
    expect(peek()).toBe("closed")
  })

  it("closes on Escape and on a press outside, but not on a press inside", () => {
    renderStrip()
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    fireEvent.pointerDown(sidebar().querySelector("aside")!)
    act(() => { vi.advanceTimersByTime(10) })
    expect(peek()).toBe("open")
    fireEvent.pointerDown(screen.getByTestId("page"))
    act(() => { vi.advanceTimersByTime(10) })
    expect(peek()).toBe("closed")

    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    fireEvent.keyDown(document, { key: "Escape" })
    expect(peek()).toBe("closed")
  })

  it("opens on a tap with touch, ignoring touch enter/leave, and a tap outside closes it", () => {
    renderStrip()
    enter(strip(), "touch")
    act(() => { vi.advanceTimersByTime(500) })
    expect(peek()).toBe("closed")
    fireEvent.pointerDown(strip(), { pointerType: "touch" })
    fireEvent.click(strip())
    expect(peek()).toBe("open")
    leave(strip(), "touch")
    act(() => { vi.advanceTimersByTime(500) })
    expect(peek()).toBe("open")
    fireEvent.pointerDown(screen.getByTestId("page"), { pointerType: "touch" })
    act(() => { vi.advanceTimersByTime(10) })
    expect(peek()).toBe("closed")
  })

  it("closes when something in it navigates (picking a file)", () => {
    renderStrip()
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    fireEvent.click(screen.getByRole("button", { name: "Open another file" }))
    expect(peek()).toBe("closed")
  })

  it("holds the overlay back while the pointer is on the not-production dot", () => {
    renderStrip()
    const dot = document.querySelector<HTMLElement>('[data-slot="environment-dot"]')
    // The test build is not production, so the dot is there.
    expect(dot).not.toBeNull()
    expect(dot).toHaveAccessibleName(/this is not the real site/)
    enter(strip())
    enter(dot!.parentElement!)
    act(() => { vi.advanceTimersByTime(500) })
    expect(peek()).toBe("closed")
  })

  it("pins from Expand, falling back to onDockSnap without a LeftDock", () => {
    const onDockSnap = vi.fn()
    renderStrip({ onDockSnap })
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }))
    expect(onDockSnap).toHaveBeenCalledWith(false)
    expect(peek()).toBe("closed")
  })

  it("shows LeftDock open on its last tab in the overlay and pins that tab from Keep open", () => {
    const onActiveTabChange = vi.fn()
    renderStrip({
      leftDock: (
        <LeftDock
          activeTab={null}
          restoreTab="agent"
          onActiveTabChange={onActiveTabChange}
          filesPanel={<div>Files panel</div>}
          agentPanel={<div>Conversations panel</div>}
          searchPanel={<div>Search panel</div>}
        />
      ),
    })
    // Not mounted until the first slide-out.
    expect(screen.queryByText("Conversations panel")).toBeNull()
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    expect(screen.getByText("Conversations panel")).toBeInTheDocument()
    // A tab picked in the overlay shows there without pinning…
    fireEvent.click(screen.getByRole("button", { name: "Search" }))
    expect(screen.getByText("Search panel")).toBeInTheDocument()
    expect(onActiveTabChange).not.toHaveBeenCalled()
    // …and Keep open pins the tab on show.
    fireEvent.click(screen.getByRole("button", { name: "Keep sidebar open" }))
    expect(onActiveTabChange).toHaveBeenCalledWith("search")
  })

  it("leaves the below-lg sheet as it was: no strip, no top-bar history slot", () => {
    stubLgUp(false)
    renderStrip()
    expect(document.querySelector('[data-slot="app-shell-dock-strip"]')).toBeNull()
    expect(document.querySelector('[data-slot="app-shell-header-history"]')).toBeNull()
    expect(screen.getByRole("button", { name: "Open sidebar" })).toBeInTheDocument()
  })
})
