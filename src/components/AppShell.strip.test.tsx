/**
 * Sam, Dec 22: one button opens the sidebar beside the page and closes it.
 * Closed, resting a mouse on the button or on the page's far edge slides the
 * sidebar out over the page (q262 / q284). Touch only ever uses the button.
 * Split from AppShell.test.tsx for size.
 */

import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPortal } from "react-dom"
import { MemoryRouter, useNavigate } from "react-router-dom"
import { AppShell } from "./AppShell"
import { LeftDock, type DockTab } from "./LeftDock"
import { useDockTabs } from "@/hooks/useDockTabs"
import { DOCK_PINNED_QUERY } from "@/hooks/useIsLgUp"

vi.mock("@/components/AccountSwitcher", () => ({ AccountSwitcher: () => null }))
const preferences = vi.hoisted(() => ({ position: "top" as "top" | "left" }))
vi.mock("@/hooks/useDockRailPosition", () => ({ useDockRailPosition: () => preferences }))

const originalMatchMedia = window.matchMedia

function stubLgUp(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === DOCK_PINNED_QUERY ? matches : false,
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

function renderStrip(props: {
  onDockSnap?: (closed: boolean) => void
  leftDock?: React.ReactNode
} = {}) {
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
        dockStorageKey="p1"
        main={<div data-testid="page">page</div>}
      />
    </MemoryRouter>,
  )
}

const strip = () => document.querySelector<HTMLElement>('[data-slot="app-shell-sidebar-edge"]')!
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

  it("keeps what was typed in a panel when the sidebar is closed with its button", () => {
    const shell = (closed: boolean) => (
      <MemoryRouter initialEntries={["/project/p1/editor"]}>
        <AppShell
          header={<div>header</div>}
          statusBar={null}
          leftDock={<LeftDock activeTab={closed ? null : "files"} restoreTab="files" onActiveTabChange={vi.fn()} filesPanel={<input aria-label="Filter" />} agentPanel={<div />} searchPanel={<div />} />}
          railCollapsed={closed}
          dockStorageKey="p1"
          main={<div data-testid="page">page</div>}
        />
      </MemoryRouter>
    )
    const { rerender } = render(shell(false))
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "Sea" } })
    rerender(shell(true))
    expect(screen.getByLabelText("Filter")).toHaveValue("Sea")
    rerender(shell(false))
    expect(screen.getByLabelText("Filter")).toHaveValue("Sea")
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

  it("docks from a touch tap on the button, and never slides out for touch", () => {
    const onDockSnap = vi.fn()
    renderStrip({ onDockSnap })
    enter(strip(), "touch")
    act(() => { vi.advanceTimersByTime(600) })
    expect(peek()).toBe("closed")
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }))
    expect(onDockSnap).toHaveBeenCalledWith(false)
    expect(peek()).toBe("closed")
  })

  it("slides out from the button as well as the edge", () => {
    renderStrip()
    enter(document.querySelector<HTMLElement>('[data-slot="app-shell-sidebar-button"]')!)
    act(() => { vi.advanceTimersByTime(260) })
    expect(peek()).toBe("open")
  })

  it("closes when something in it navigates (picking a file)", () => {
    renderStrip()
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    fireEvent.click(screen.getByRole("button", { name: "Open another file" }))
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

  it("keeps the overlay inert while back, and the resize handle off while it is out", () => {
    renderStrip()
    const handle = document.querySelector('[data-slot="resizable-handle"]')!
    expect(sidebar()).toHaveAttribute("inert")
    expect(handle).not.toHaveAttribute("aria-disabled")
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    // The library hit-tests its handle across the whole group, overlay included.
    expect(handle).toHaveAttribute("aria-disabled", "true")
  })

  it("counts a press in a menu portalled out of the overlay as inside", () => {
    function PortalMenu() {
      return createPortal(<button type="button">Menu item</button>, document.body)
    }
    renderStrip({ leftDock: <div>dock<PortalMenu /></div> })
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    fireEvent.pointerDown(screen.getByRole("button", { name: "Menu item" }))
    act(() => { vi.advanceTimersByTime(10) })
    expect(peek()).toBe("open")
  })

  /** The strip fills x 0–48; the pointer is where the test last put it. */
  const placeStrip = () => vi.spyOn(strip(), "getBoundingClientRect").mockReturnValue({ left: 0, right: 48, top: 0, bottom: 800 } as DOMRect)

  it("stays back after Escape while the pointer rests where the strip lands", () => {
    renderStrip()
    placeStrip()
    enter(strip())
    fireEvent.pointerMove(strip(), { pointerType: "mouse", clientX: 20, clientY: 400 })
    act(() => { vi.advanceTimersByTime(260) })
    expect(peek()).toBe("open")
    fireEvent.keyDown(document.body, { key: "Escape" })
    enter(strip())
    act(() => { vi.advanceTimersByTime(600) })
    expect(peek()).toBe("closed")
    leave(strip())
    fireEvent.pointerMove(screen.getByTestId("page"), { pointerType: "mouse", clientX: 500, clientY: 400 })
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    expect(peek()).toBe("open")
  })

  it("stays out while a drag that began in it strays off, and goes back when it ends outside", () => {
    renderStrip()
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    fireEvent.pointerDown(sidebar(), { pointerType: "mouse", clientX: 100, clientY: 100 })
    leave(sidebar())
    act(() => { vi.advanceTimersByTime(600) })
    expect(peek()).toBe("open")
    fireEvent(document.body, new MouseEvent("dragend", { bubbles: true, clientX: 700, clientY: 100 }))
    act(() => { vi.advanceTimersByTime(260) })
    expect(peek()).toBe("closed")
  })

  it("ignores a pen, like touch", () => {
    renderStrip()
    enter(strip(), "pen")
    act(() => { vi.advanceTimersByTime(600) })
    expect(peek()).toBe("closed")
  })

  it("leaves an Escape someone else handled alone, and hands focus back to Expand", () => {
    renderStrip({ leftDock: <input aria-label="Filter files" /> })
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    handled.preventDefault()
    act(() => { document.dispatchEvent(handled) })
    expect(peek()).toBe("open")
    screen.getByRole("textbox", { name: "Filter files" }).focus()
    fireEvent.keyDown(document, { key: "Escape" })
    expect(peek()).toBe("closed")
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Expand sidebar" }))
  })

  it("does not close on pointer leave while someone types in the overlay", () => {
    renderStrip({ leftDock: <input aria-label="Filter files" /> })
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    screen.getByRole("textbox", { name: "Filter files" }).focus()
    leave(sidebar())
    act(() => { vi.advanceTimersByTime(500) })
    expect(peek()).toBe("open")
  })

  it("pins from a touch tap on Expand", () => {
    const onDockSnap = vi.fn()
    renderStrip({ onDockSnap })
    const expand = screen.getByRole("button", { name: "Expand sidebar" })
    fireEvent.pointerDown(expand, { pointerType: "touch" })
    fireEvent.click(expand)
    expect(onDockSnap).toHaveBeenCalledWith(false)
    expect(peek()).toBe("closed")
  })

  it("opens at the pinned dock's width and keeps it on every tab", () => {
    localStorage.setItem("left-dock-width:p1", "300")
    try {
      renderStrip({
        leftDock: (
          <LeftDock
            activeTab={null}
            restoreTab="files"
            filesPanel={<div>Files panel</div>}
            agentPanel={<div>Conversations panel</div>}
            searchPanel={<div>Search panel</div>}
            voicesPanel={<div>Voices panel</div>}
          />
        ),
      })
      expect(sidebar().style.width).toBe("300px")
      enter(strip())
      act(() => { vi.advanceTimersByTime(260) })
      fireEvent.click(screen.getByRole("button", { name: "Voices" }))
      expect(sidebar().style.width).toBe("300px")
    } finally {
      localStorage.removeItem("left-dock-width:p1")
    }
  })

  it("starts below a notice that pushes the shell down", () => {
    renderStrip()
    const frame = sidebar().closest<HTMLElement>(".h-screen")!
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({ top: 33 } as DOMRect)
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    expect(sidebar().style.top).toBe("33px")
  })

  it("keeps the overlay's panel after it has slid back, so a search or an open window survives", () => {
    renderStrip({
      leftDock: (
        <LeftDock
          activeTab={null}
          restoreTab="files"
          filesPanel={<div>Files panel</div>}
          agentPanel={<div>Conversations panel</div>}
          searchPanel={<div>Search panel</div>}
        />
      ),
    })
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    expect(screen.getByText("Files panel")).toBeInTheDocument()
    fireEvent.keyDown(document, { key: "Escape" })
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.getByText("Files panel")).toBeInTheDocument()
  })

  it("leaves the below-lg sheet as it was: no strip, no top-bar history slot", () => {
    stubLgUp(false)
    renderStrip()
    expect(document.querySelector('[data-slot="app-shell-sidebar-edge"]')).toBeNull()
    expect(document.querySelector('[data-slot="app-shell-header-history"]')).toBeNull()
    expect(screen.getByRole("button", { name: "Open sidebar" })).toBeInTheDocument()
  })
})

describe("AppShell with the tabs in a column on the side", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    stubLgUp(true)
    preferences.position = "left"
  })
  afterEach(() => {
    vi.useRealTimers()
    window.matchMedia = originalMatchMedia
    preferences.position = "top"
  })

  function Workspace({ initial = null }: { initial?: DockTab | null }) {
    const { activeTab, lastOpenTab, setActiveTab } = useDockTabs(initial ?? "files", initial !== null)
    return (
      <MemoryRouter initialEntries={["/project/p1/editor"]}>
        <AppShell
          logoSlot={<span>logo</span>}
          header={<div>header</div>}
          statusBar={null}
          leftDock={
            <LeftDock
              activeTab={activeTab}
              restoreTab={lastOpenTab}
              onActiveTabChange={setActiveTab}
              agentBadge={3}
              filesPanel={<input aria-label="Filter" />}
              agentPanel={<div>Conversations panel</div>}
              searchPanel={<input aria-label="Find" />}
            />
          }
          railCollapsed={activeTab === null}
          onDockSnap={(closed) => setActiveTab(closed ? null : lastOpenTab)}
          dockStorageKey="p1"
          main={<div data-testid="page">page</div>}
        />
      </MemoryRouter>
    )
  }
  const icon = (name: string) => screen.getByRole("button", { name })

  it("keeps the column in the page while closed, one click from any panel, badge included", () => {
    render(<Workspace />)
    expect(sidebar()).not.toHaveClass("fixed")
    expect(sidebar()).not.toHaveAttribute("inert")
    expect(sidebar()).not.toHaveAttribute("data-peek")
    expect(screen.getByLabelText("3 unread")).toBeInTheDocument()
    expect(screen.queryByText("Conversations panel")).toBeNull()

    fireEvent.click(icon("Agent"))
    expect(screen.getByText("Conversations panel")).toBeVisible()
    fireEvent.click(icon("Agent"))
    expect(icon("Agent")).toHaveAttribute("aria-pressed", "false")
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument()
  })

  it("never slides out: no edge, and resting on the column or its button does nothing", () => {
    render(<Workspace />)
    expect(strip()).toBeNull()
    expect(document.querySelector('[data-slot="app-shell-sidebar-button"]')).toBeNull()
    enter(sidebar())
    enter(icon("Expand sidebar"))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(sidebar()).not.toHaveAttribute("data-peek")
    expect(icon("Expand sidebar")).toBeInTheDocument()
  })

  it("opens and closes from one button at the top of the column, keeping focus on it", () => {
    render(<Workspace />)
    const chrome = () => document.querySelector<HTMLElement>('[data-slot="app-shell-sidebar-chrome"]')!
    expect(chrome()).toContainElement(icon("Expand sidebar"))
    expect(chrome()).toHaveClass("min-h-11", "ps-1")
    fireEvent.click(icon("Expand sidebar"))
    expect(screen.getByLabelText("Filter")).toBeVisible()
    expect(chrome()).toHaveClass("min-h-11", "ps-1")
    expect(document.activeElement).toBe(icon("Hide sidebar panel"))
    fireEvent.click(icon("Hide sidebar panel"))
    expect(document.activeElement).toBe(icon("Expand sidebar"))
  })

  it("uses the compact footer while closed", () => {
    render(<Workspace />)
    const slot = (name: string) => document.querySelector(`[data-slot="app-shell-sidebar-${name}"]`)
    expect(slot("footer")).toHaveClass("w-10")
    expect(slot("release-row")).toHaveClass("hidden")
    fireEvent.click(icon("Files"))
    expect(slot("footer")).not.toHaveClass("w-10")
    expect(slot("release-row")).not.toHaveClass("hidden")
  })

  it("keeps what was typed when closed, and when the tabs move while open or closed", () => {
    const { rerender } = render(<Workspace initial="search" />)
    const typed = () => expect(screen.getByLabelText("Find")).toHaveValue("Sea")
    const move = (position: "top" | "left") => {
      preferences.position = position
      rerender(<Workspace initial="search" />)
    }
    fireEvent.change(screen.getByLabelText("Find"), { target: { value: "Sea" } })
    move("top")
    typed()
    move("left")
    typed()
    fireEvent.click(icon("Search"))
    typed()
    move("top")
    typed()
    expect(peek()).toBe("closed")
    move("left")
    typed()
    expect(sidebar()).not.toHaveAttribute("data-peek")
    fireEvent.click(icon("Search"))
    typed()
  })

  it("opens the tab that was picked in the slid-out sidebar before the tabs moved", () => {
    preferences.position = "top"
    const { rerender } = render(<Workspace />)
    enter(strip())
    act(() => { vi.advanceTimersByTime(260) })
    fireEvent.click(icon("Search"))
    fireEvent.change(screen.getByLabelText("Find"), { target: { value: "Sea" } })
    preferences.position = "left"
    rerender(<Workspace />)
    fireEvent.click(icon("Expand sidebar"))
    expect(screen.getByLabelText("Find")).toHaveValue("Sea")
    expect(icon("Search")).toHaveAttribute("aria-pressed", "true")
  })

  it("leaves the narrow window's sheet as it was", () => {
    stubLgUp(false)
    render(<Workspace />)
    expect(sidebar()).toBeNull()
    expect(icon("Open sidebar")).toBeInTheDocument()
  })
})
