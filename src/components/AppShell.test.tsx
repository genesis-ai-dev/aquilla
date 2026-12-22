/**
 * A render throw in `main` used to take down the entire app (single boundary
 * at the app root, see ErrorBoundary.tsx) — that's what turned the invite
 * createdBy bug into a full white screen instead of a contained crash.
 * AppShell now wraps its `main` slot in a route-keyed ErrorBoundary so chrome
 * (sidebar/header/status bar) survives and the user can navigate away.
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import { DOCK_PINNED_FINE_POINTER_QUERY } from "@/hooks/useIsLgUp"
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom"
import { render, screen, fireEvent, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { AppShell } from "./AppShell"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { NavHistoryProvider } from "@/context/NavHistoryContext"

const originalMatchMedia = window.matchMedia

function stubLgUp(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    // A mouse screen: the dock is pinned from lg up (q332 query included).
    matches: query === "(min-width: 1024px)" || query === DOCK_PINNED_FINE_POINTER_QUERY ? matches : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
    onchange: null,
  })) as typeof window.matchMedia
}

function AlwaysThrows(): never {
  throw new Error("main content crash")
}

// Mirrors ProjectWorkspace: ONE AppShell instance stays mounted while an
// internal navigation swaps its `main` content based on the current path —
// AppShell itself is never unmounted by the router, only useLocation()
// changes. Only a route-keyed boundary (not a plain, non-keyed one) resets
// in this scenario.
function StaysMountedAcrossNavigation() {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <button onClick={() => navigate("/b")}>Go to /b</button>
      <AppShell
        header={<div data-testid="header">header</div>}
        statusBar={<div data-testid="status-bar">status</div>}
        sidebar={<div data-testid="sidebar">sidebar</div>}
        main={location.pathname === "/a" ? <AlwaysThrows /> : <div data-testid="content">recovered</div>}
      />
    </>
  )
}

function renderShell(main: React.ReactNode, initialEntries = ["/a"]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppShell
        header={<div data-testid="header">header</div>}
        statusBar={<div data-testid="status-bar">status</div>}
        sidebar={<div data-testid="sidebar">sidebar</div>}
        main={main}
      />
    </MemoryRouter>,
  )
}

describe("AppShell main-content error containment", () => {
  it("collapses the project dock to an Expand strip and puts history in the top bar (q262/q284)", () => {
    render(
      <MemoryRouter initialEntries={["/project/p1/editor"]}>
        <I18nProvider>
          <NavHistoryProvider>
            <AppShell
              logoSlot={<span>Aquilla</span>}
              header={<div>header</div>}
              statusBar={null}
              leftDock={<div>dock</div>}
              railCollapsed
              main={<div>main</div>}
            />
          </NavHistoryProvider>
        </I18nProvider>
      </MemoryRouter>,
    )
    const strip = document.querySelector<HTMLElement>('[data-slot="app-shell-dock-strip"]')!
    // Expand is the strip's only button.
    expect(within(strip).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Expand sidebar"])
    // History sits in the header, horizontal, not in the sidebar.
    const history = screen.getByRole("group", { name: "Page history" })
    expect(history.closest('[data-slot="app-shell-header"]')).not.toBeNull()
    expect(history).not.toHaveClass("flex-col")
    // The sidebar is mounted once, as the hidden overlay, laid out full width.
    const sidebar = document.querySelector<HTMLElement>('[data-slot="app-shell-dock-sidebar"]')!
    expect(sidebar).toHaveAttribute("data-peek", "closed")
    expect(sidebar).toHaveClass("fixed", "invisible")
    expect(sidebar.querySelector('[data-slot="app-shell-sidebar-footer"]')).not.toHaveClass("w-10")
  })

  it("renders main content normally when nothing throws", () => {
    renderShell(<div data-testid="content">hello</div>)
    expect(screen.getByTestId("content")).toBeInTheDocument()
    expect(screen.getByTestId("sidebar")).toBeInTheDocument()
  })

  it("shows a compact fallback in place of main content when it throws, without losing chrome", () => {
    renderShell(<AlwaysThrows />)
    expect(screen.getByText("Something went wrong")).toBeInTheDocument()
    // Chrome outside the boundary is unaffected by the crash.
    expect(screen.getByTestId("sidebar")).toBeInTheDocument()
    expect(screen.getByTestId("header")).toBeInTheDocument()
    expect(screen.getByTestId("status-bar")).toBeInTheDocument()
  })

  it("resets the crashed boundary when the route changes without unmounting AppShell", () => {
    render(
      <MemoryRouter initialEntries={["/a"]}>
        <StaysMountedAcrossNavigation />
      </MemoryRouter>,
    )
    expect(screen.getByText("Something went wrong")).toBeInTheDocument()

    // A route change (new page, safe content this time) must clear the
    // stuck error state — a component-level boundary alone stays tripped
    // forever once caught, since getDerivedStateFromError never resets itself.
    fireEvent.click(screen.getByText("Go to /b"))
    expect(screen.getByTestId("content")).toBeInTheDocument()
    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument()
  })

  it("keeps the header in the same fixed-height band with or without tabs", () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <AppShell
          header={<div>header</div>}
          statusBar={null}
          sidebar={<div>sidebar</div>}
          main={<div>main</div>}
        />
      </MemoryRouter>,
    )

    const header = container.querySelector('[data-slot="app-shell-header"]')
    expect(header).toHaveClass("h-[52px]", "min-h-[52px]", "items-center")

    rerender(
      <MemoryRouter>
        <AppShell
          header={<div>header</div>}
          statusBar={null}
          sidebar={<div>sidebar</div>}
          aboveCard={<div>tabs</div>}
          main={<div>main</div>}
        />
      </MemoryRouter>,
    )

    expect(container.querySelector('[data-slot="app-shell-header"]')).toHaveClass("h-[52px]", "min-h-[52px]", "items-center")
  })

  it("leads the overlay's chrome row with Keep open, at the strip's Expand spot", () => {
    const { container } = render(
      <MemoryRouter>
        <AppShell
          header={<div>header</div>}
          statusBar={null}
          leftDock={<div data-testid="left-dock">dock</div>}
          logoSlot={<span>logo</span>}
          railCollapsed
          main={<div>main</div>}
        />
      </MemoryRouter>,
    )

    const chrome = container.querySelector('[data-slot="app-shell-sidebar-chrome"]')!
    expect(chrome).toHaveClass("ps-3", "justify-between")
    expect(chrome).not.toHaveClass("flex-col", "w-10")
    expect(within(chrome as HTMLElement).getAllByRole("button", { hidden: true })[0]).toHaveAttribute("aria-label", "Keep sidebar open")
  })

  it("puts the pinned dock's own toggle first and its history in the top bar", () => {
    render(
      <MemoryRouter>
        <NavHistoryProvider>
          <AppShell
            header={<div>header</div>}
            statusBar={null}
            leftDock={<div>dock</div>}
            logoSlot={<span>logo</span>}
            logoAccessory={<button type="button">Hide sidebar panel</button>}
            main={<div>main</div>}
          />
        </NavHistoryProvider>
      </MemoryRouter>,
    )
    const chrome = document.querySelector<HTMLElement>('[data-slot="app-shell-sidebar-chrome"]')!
    expect(within(chrome).getAllByRole("button")[0]).toHaveTextContent("Hide sidebar panel")
    expect(within(chrome).queryByRole("group", { name: "Page history" })).toBeNull()
    expect(document.querySelector('[data-slot="app-shell-dock-strip"]')).toBeNull()
    expect(document.querySelector('[data-slot="app-shell-dock-sidebar"]')).toHaveClass("h-full", "w-full")
  })

  it("sits the floating content card flush under the header (no top margin)", () => {
    const { container } = render(
      <MemoryRouter>
        <AppShell
          header={<div>header</div>}
          statusBar={null}
          sidebar={<div>sidebar</div>}
          main={<div>main</div>}
        />
      </MemoryRouter>,
    )

    const card = container.querySelector(".rounded-xl.border.border-border.bg-background")
    expect(card).toHaveClass("mx-2", "mb-2")
    expect(card).not.toHaveClass("m-2")
    expect(card).not.toHaveClass("mt-2")
  })

  it("lays out aside children without a shared width shell", () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <AppShell
          header={<div>header</div>}
          statusBar={null}
          sidebar={<div>sidebar</div>}
          main={<div>main</div>}
          aside={<div data-testid="right-aside">comments</div>}
        />
      </MemoryRouter>,
    )

    expect(screen.getByTestId("right-aside")).toBeInTheDocument()
    expect(container.querySelector('[data-slot="app-shell-aside"]')).not.toBeInTheDocument()

    rerender(
      <MemoryRouter>
        <AppShell
          header={<div>header</div>}
          statusBar={null}
          sidebar={<div>sidebar</div>}
          main={<div>main</div>}
          asideEdge={<div data-testid="aside-edge">tab</div>}
        />
      </MemoryRouter>,
    )

    expect(screen.getByTestId("aside-edge")).toBeInTheDocument()
    expect(screen.queryByTestId("right-aside")).not.toBeInTheDocument()
  })

  it("offers a UI-language control in the chrome when an I18nProvider is present", async () => {
    render(
      <MemoryRouter>
        <I18nProvider>
          <AppShell
            header={<div data-testid="header">header</div>}
            statusBar={<div data-testid="status-bar">status</div>}
            sidebar={<div data-testid="sidebar">sidebar</div>}
            main={<div data-testid="content">content</div>}
          />
        </I18nProvider>
      </MemoryRouter>,
    )
    // Distinct from the Preferences page's own switcher (finding 8) so a
    // screen reader never announces the same name twice with nothing to tell
    // the two apart.
    const trigger = await screen.findByRole("button", { name: "Quick language switch" })
    expect(trigger).toBeInTheDocument()
    const footer = trigger.closest('[data-slot="app-shell-sidebar-footer"]')
    // AQU-1523: the footer stacks two rows; `justify-between` moved onto the
    // release row that still holds build, Help and localization.
    expect(footer).toHaveClass("flex-col", "px-2", "pb-2")
    const utilityRow = trigger.closest('[data-slot="app-shell-sidebar-utility-row"]')
    expect(utilityRow).toHaveClass("justify-between")
    const version = screen.getByRole("button", { name: "Copy build info" })
    expect(version.closest('[data-slot="app-shell-sidebar-footer"]')).toBe(footer)
    // The build label owns its row; Help and localization are on the next one.
    expect(version.closest('[data-slot="app-shell-sidebar-release-row"]')).not.toBeNull()
    expect(version.closest('[data-slot="app-shell-sidebar-utility-row"]')).toBeNull()
    const help = screen.getByRole("button", { name: /help & community/i })
    expect(footer).toContainElement(help)
    expect(help.nextElementSibling).toBe(trigger)
    expect(trigger).toHaveClass("size-8", "text-muted-foreground")
    expect(trigger).not.toHaveClass("border")
    // The picker must list endonyms, not English names — a Burmese speaker
    // looking for their language will not scan for the word "Burmese".
    await userEvent.click(trigger)
    const burmese = await screen.findByRole("menuitemradio", { name: /မြန်မာ/ })
    expect(burmese).toBeInTheDocument()
    expect(burmese.closest("[data-side]")).toHaveAttribute("data-side", "top")
    expect(burmese.closest("[data-align]")).toHaveAttribute("data-align", "start")
  })

  it("keeps version and language controls on one row in the project workspace", async () => {
    render(
      <MemoryRouter>
        <I18nProvider>
          <AppShell
            header={<div data-testid="header">header</div>}
            statusBar={<div data-testid="status-bar">status</div>}
            leftDock={<div data-testid="left-dock">dock</div>}
            main={<div data-testid="content">content</div>}
          />
        </I18nProvider>
      </MemoryRouter>,
    )
    // ProjectWorkspace is the only caller that passes leftDock, and it is the
    // screen a translator works in all day. If the switcher only rendered in the
    // org-chrome layout, changing UI language would mean leaving your work.
    const language = await screen.findByRole("button", { name: "Quick language switch" })
    const version = screen.getByRole("button", { name: "Copy build info" })
    const footer = language.closest('[data-slot="app-shell-sidebar-footer"]')
    expect(footer).toHaveClass("flex-col")
    expect(language.closest('[data-slot="app-shell-sidebar-utility-row"]')).toHaveClass(
      "justify-between",
    )
    expect(version.closest('[data-slot="app-shell-sidebar-footer"]')).toBe(footer)
    const help = screen.getByRole("button", { name: /help & community/i })
    expect(footer).toContainElement(help)
    expect(help).toHaveClass("size-8")
    expect(language).toHaveClass("size-8", "text-muted-foreground")
    expect(language).not.toHaveClass("border")

    await userEvent.click(help)
    const homepage = await screen.findByRole("menuitem", { name: /homepage/i })
    expect(homepage.closest("[data-side]")).toHaveAttribute("data-side", "top")
    expect(homepage.closest("[data-align]")).toHaveAttribute("data-align", "start")
    expect(screen.queryByRole("menuitem", { name: /take the tour/i })).not.toBeInTheDocument()
  })

  // AQU-1548: the labelled Feedback button (AQU-1028) is gone from the footer —
  // feedback is the Help menu's last item again. AQU-1523's rule has to survive
  // that removal: the build label still owns a row alone, because when anything
  // shared its 224px row the label truncated to zero width and a support
  // screenshot no longer carried the release it came from.
  it("drops the Feedback row and leaves the build label alone on its own row", async () => {
    const { container } = render(
      <MemoryRouter>
        <I18nProvider>
          <AppShell
            header={<div data-testid="header">header</div>}
            statusBar={<div data-testid="status-bar">status</div>}
            sidebar={<div data-testid="sidebar">sidebar</div>}
            main={<div data-testid="content">content</div>}
          />
        </I18nProvider>
      </MemoryRouter>,
    )

    const version = await screen.findByRole("button", { name: "Copy build info" })
    const help = screen.getByRole("button", { name: /help & community/i })
    const language = screen.getByRole("button", { name: "Quick language switch" })

    // No standalone feedback control, and no row left behind holding nothing.
    expect(screen.queryByRole("button", { name: "Feedback" })).not.toBeInTheDocument()
    expect(
      container.querySelector('[data-slot="app-shell-sidebar-feedback-row"]'),
    ).toBeNull()

    const releaseRow = version.closest('[data-slot="app-shell-sidebar-release-row"]')
    const utilityRow = help.closest('[data-slot="app-shell-sidebar-utility-row"]')
    expect(releaseRow).not.toBeNull()
    expect(utilityRow).not.toBeNull()

    // The AQU-1523 invariant, unchanged: NOTHING shares the build label's row.
    // Removing Feedback must not let Help or localization drift up into it.
    expect(releaseRow).not.toContainElement(help)
    expect(releaseRow).not.toContainElement(language)
    // The environment badge beside the build label has always lived here; since
    // AQU-2260 it opens its note on click, so it is a button too. Count the rest.
    expect(releaseRow?.querySelectorAll('button:not([data-slot="note-on-click"])')).toHaveLength(1)
    expect(utilityRow).toContainElement(language)

    // Two rows now: account row (end of the sidebar content) → build label →
    // connectivity/Help/localization.
    const footer = version.closest('[data-slot="app-shell-sidebar-footer"]')
    expect(footer?.firstElementChild).toBe(releaseRow)
    expect(releaseRow?.nextElementSibling).toBe(utilityRow)
    expect(utilityRow?.nextElementSibling).toBeNull()
    expect(footer?.previousElementSibling).toContainElement(screen.getByTestId("sidebar"))
  })

  // AQU-1523: the label is the row's reason to exist, so it must be allowed to
  // use the whole width. A fixed or content-sized label would re-create the
  // starvation the preview walk measured, just with a different culprit.
  it("lets the build label span the whole footer width", async () => {
    render(
      <MemoryRouter>
        <I18nProvider>
          <AppShell
            header={<div data-testid="header">header</div>}
            statusBar={null}
            sidebar={<div data-testid="sidebar">sidebar</div>}
            main={<div data-testid="content">content</div>}
          />
        </I18nProvider>
      </MemoryRouter>,
    )

    const version = await screen.findByRole("button", { name: "Copy build info" })
    expect(version).toHaveClass("w-full", "min-w-0")
    // Truncation stays the degradation for a narrower-than-default rail.
    expect(version.querySelector("span")).toHaveClass("truncate")
    // The environment badge stacks above the label rather than beside it.
    const block = version.closest('[data-slot="version-tag"]')
    expect(block).toHaveClass("flex-col", "w-full")
  })

  // AQU-1548: the 40px icon rail loses its feedback icon too — in both dock
  // states the "?" trigger is the only way in, so nothing may survive there.
  it("leaves no Feedback control in the collapsed dock rail", async () => {
    const { container } = render(
      <MemoryRouter>
        <I18nProvider>
          <AppShell
            header={<div>header</div>}
            statusBar={null}
            leftDock={<div data-testid="left-dock">dock</div>}
            logoSlot={<span>logo</span>}
            railCollapsed
            main={<div>main</div>}
          />
        </I18nProvider>
      </MemoryRouter>,
    )

    // The footer lives in the (hidden) overlay now, laid out full width.
    const help = await screen.findByRole("button", { name: /help & community/i, hidden: true })
    const footer = container.querySelector('[data-slot="app-shell-sidebar-footer"]')
    expect(footer).toContainElement(help)
    expect(footer).not.toHaveClass("w-10")
    expect(screen.queryByRole("button", { name: "Feedback" })).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Send feedback to the Aquilla team" }),
    ).not.toBeInTheDocument()
  })
})

describe("AppShell mobile sidebar sheet", () => {
  afterEach(() => {
    window.matchMedia = originalMatchMedia
  })

  it("keeps the in-flow sidebar and hides the sheet trigger at lg and up", () => {
    stubLgUp(true)
    renderShell(<div data-testid="content">hello</div>)
    expect(screen.getByTestId("sidebar")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Open sidebar" })).not.toBeInTheDocument()
    expect(document.querySelector('[data-slot="app-shell-header-body"]')).not.toHaveClass("-ml-2")
  })

  it("opens the org sidebar in a left sheet from a PanelLeft control beside the header", async () => {
    stubLgUp(false)
    renderShell(<div data-testid="content">hello</div>)

    const trigger = screen.getByRole("button", { name: "Open sidebar" })
    expect(trigger).toBeInTheDocument()
    expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument()

    const header = trigger.closest('[data-slot="app-shell-header"]')
    expect(header).not.toBeNull()
    expect(header?.querySelector('[data-slot="app-shell-sidebar-trigger"]')).toContainElement(trigger)
    expect(header?.querySelector('[data-slot="app-shell-header-body"]')).toHaveClass("-ml-2")
    expect(header?.textContent).toMatch(/header/)

    await userEvent.click(trigger)
    const sheet = await screen.findByRole("dialog", { name: "Navigation" })
    expect(sheet).toBeInTheDocument()
    expect(sheet.querySelector('[data-testid="sidebar"]')).toHaveTextContent("sidebar")
  })

  it("q332: a touch screen below 1280px (an iPad sideways) opens the editor leftDock as a sheet, though it is lg-wide", async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(min-width: 1024px)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null,
    })) as unknown as typeof window.matchMedia
    render(
      <MemoryRouter>
        <AppShell
          header={<div data-testid="header">header</div>}
          statusBar={null}
          leftDock={<div data-testid="left-dock">dock</div>}
          logoSlot={<span>logo</span>}
          main={<div data-testid="content">content</div>}
        />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId("left-dock")).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Open sidebar" }))
    const sheet = await screen.findByRole("dialog", { name: "Navigation" })
    expect(sheet.querySelector('[data-testid="left-dock"]')).toHaveTextContent("dock")
  })

  it("opens the editor leftDock in a left sheet from a PanelLeft control beside the header", async () => {
    stubLgUp(false)
    render(
      <MemoryRouter>
        <AppShell
          header={<div data-testid="header">header</div>}
          statusBar={null}
          leftDock={<div data-testid="left-dock">dock</div>}
          logoSlot={<span>logo</span>}
          logoAccessory={<button type="button">Collapse sidebar</button>}
          railCollapsed
          main={<div data-testid="content">content</div>}
        />
      </MemoryRouter>,
    )

    const trigger = screen.getByRole("button", { name: "Open sidebar" })
    expect(trigger).toBeInTheDocument()
    expect(screen.queryByTestId("left-dock")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Collapse sidebar" })).not.toBeInTheDocument()

    await userEvent.click(trigger)
    const sheet = await screen.findByRole("dialog", { name: "Navigation" })
    expect(sheet.querySelector('[data-testid="left-dock"]')).toHaveTextContent("dock")
    const chrome = sheet.querySelector('[data-slot="app-shell-sidebar-chrome"]')
    expect(chrome).not.toHaveClass("w-10", "flex-col")
    expect(sheet.querySelector('[data-testid="left-dock"]')).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Collapse sidebar" })).not.toBeInTheDocument()
  })

  // Mobile Agent (2026-09-30): picking a conversation from the sheet changes
  // only ?conversation= while you are already on /agent. The sheet must still
  // get out of the way, or the chosen conversation opens hidden under it.
  function DockLinks() {
    const navigate = useNavigate()
    return (
      <>
        <button type="button" onClick={() => navigate("/project/p1/agent?conversation=team-chat")}>Pick Team chat</button>
      </>
    )
  }

  function renderDockShell() {
    return render(
      <MemoryRouter initialEntries={["/project/p1/agent?conversation=questions"]}>
        <AppShell
          header={<div data-testid="header">header</div>}
          statusBar={null}
          leftDock={<DockLinks />}
          logoSlot={<span>logo</span>}
          main={<div data-testid="content">content</div>}
        />
      </MemoryRouter>,
    )
  }

  it("closes the sheet when a pick navigates by query alone", async () => {
    stubLgUp(false)
    renderDockShell()
    await userEvent.click(screen.getByRole("button", { name: "Open sidebar" }))
    const sheet = await screen.findByRole("dialog", { name: "Navigation" })
    await userEvent.click(within(sheet).getByRole("button", { name: "Pick Team chat" }))
    // The modal sheet hides the page from the a11y tree while open — read the
    // trigger regardless, and assert on its expanded state.
    expect(screen.getByRole("button", { name: "Open sidebar", hidden: true })).toHaveAttribute("aria-expanded", "false")
  })
})
