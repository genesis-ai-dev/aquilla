/**
 * AQU-2886 — pinning organizations to the top of the org switcher.
 *
 * The regression this guards: someone in a dozen organizations works in two or
 * three of them, so a pin has to survive a reload, keep its own order, never
 * list an organization twice, and never double as "switch to this org".
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest"
import { render, screen, within, waitFor, act, fireEvent } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { OrgProvider } from "@/context/OrgContext"
import { OrgSwitcher } from "./OrgSwitcher"
import { resetPinnedOrgsForTests } from "@/lib/store/pinned-orgs"

const PINS_KEY = "aq.pinned-orgs.v1:anna"

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({
    session: { jwt: "jwt", username: "anna", createdAt: "x" },
    loading: false,
  }),
}))
vi.mock("@/hooks/usePlatformAdmin", () => ({
  usePlatformAdmin: () => ({ isAdmin: false, loading: false }),
}))
const listMyOrgs = vi.fn()
const listOrgsPage = vi.fn()
const createOrg = vi.fn()
vi.mock("@/lib/frontier/orgs", () => ({
  listMyOrgs: (...a: unknown[]) => listMyOrgs(...a),
  listOrgsPage: (...a: unknown[]) => listOrgsPage(...a),
  createOrg: (...a: unknown[]) => createOrg(...a),
  ORG_SWITCHER_PAGE_SIZE: 40,
}))
const getOrg = vi.fn()
vi.mock("@/lib/frontier/get-org", () => ({ getOrg: (...a: unknown[]) => getOrg(...a) }))
const fetchAccessibleProjects = vi.fn()
// AQU-1357: partial mock — see src/lib/sync/cloud-projects-mock-guard.test.ts.
vi.mock("@/lib/sync/cloud-projects", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/cloud-projects")>()),
  fetchAccessibleProjects: (...a: unknown[]) => fetchAccessibleProjects(...a),
  fetchAccessibleProjectsResult: async (...a: unknown[]) => ({
    ok: true as const,
    projects: await fetchAccessibleProjects(...a),
  }),
}))

const ORGS = [
  { id: 5, name: "Anna’s workspace", role: { level: 700, name: "owner" }, personal: true },
  { id: 1, name: "Alpha Mission", role: { level: 600, name: "maintainer" } },
  { id: 2, name: "Beta Works", role: { level: 700, name: "owner" } },
  { id: 3, name: "Zulu Translations", role: { level: 100, name: "viewer" } },
]

beforeEach(() => {
  localStorage.clear()
  resetPinnedOrgsForTests()
  listMyOrgs.mockReset()
  listOrgsPage.mockReset()
  createOrg.mockReset()
  getOrg.mockReset()
  getOrg.mockResolvedValue(null)
  fetchAccessibleProjects.mockReset()
  fetchAccessibleProjects.mockResolvedValue([])
  listMyOrgs.mockResolvedValue(ORGS)
})
afterEach(() => {
  vi.restoreAllMocks()
  resetPinnedOrgsForTests()
})

async function renderSwitcher() {
  render(
    <MemoryRouter>
      <OrgProvider>
        <OrgSwitcher />
      </OrgProvider>
    </MemoryRouter>,
  )
  await waitFor(() => expect(screen.getByText("All organizations")).toBeInTheDocument())
  await act(async () => {
    screen.getByRole("combobox", { name: /organization switcher/i }).click()
  })
  await screen.findByRole("combobox", { name: /find an organization/i })
}

const row = (name: RegExp) => screen.getByRole("option", { name })

/** The row labels the menu draws, top to bottom. */
function rowOrder(): string[] {
  return screen
    .getAllByRole("option")
    .map((option) => option.textContent ?? "")
}

async function openRowMenu(name: RegExp) {
  await act(async () => {
    fireEvent.contextMenu(row(name), { clientX: 20, clientY: 20 })
  })
  return document.querySelector('[data-slot="context-menu-content"]') as HTMLElement
}

describe("OrgSwitcher pinning (AQU-2886)", () => {
  it("right-click offers Pin to top, which lifts the row into the pinned section", async () => {
    await renderSwitcher()

    // No pins yet: no pinned section, and the browser's own menu is replaced.
    expect(screen.queryByTestId("pinned-orgs")).not.toBeInTheDocument()
    const menu = await openRowMenu(/zulu translations/i)
    const pin = within(menu).getByText("Pin to top")

    await act(async () => {
      fireEvent.click(pin)
    })

    const pinnedSection = screen.getByTestId("pinned-orgs")
    expect(within(pinnedSection).getByText("Zulu Translations")).toBeInTheDocument()
    // The choice is recorded for this account, so it survives a reload.
    expect(localStorage.getItem(PINS_KEY)).toBe("[3]")
    // Lifted out of the alphabetical list rather than copied into both.
    expect(screen.getAllByRole("option", { name: /zulu translations/i })).toHaveLength(1)
    // All organizations and the personal workspace keep their places above it.
    const order = rowOrder()
    expect(order[0]).toMatch(/all organizations/i)
    expect(order[1]).toMatch(/anna’s workspace/i)
    expect(order[2]).toMatch(/zulu translations/i)
    expect(order[3]).toMatch(/alpha mission/i)
  })

  it("right-click on a pinned row offers Unpin, returning it to its alphabetical place", async () => {
    localStorage.setItem(PINS_KEY, "[3]")
    await renderSwitcher()
    expect(within(screen.getByTestId("pinned-orgs")).getByText("Zulu Translations")).toBeInTheDocument()

    const menu = await openRowMenu(/zulu translations/i)
    expect(within(menu).queryByText("Pin to top")).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(within(menu).getByText("Unpin"))
    })

    expect(screen.queryByTestId("pinned-orgs")).not.toBeInTheDocument()
    expect(localStorage.getItem(PINS_KEY)).toBeNull()
    // Back at the bottom of the alphabetical list.
    expect(rowOrder().at(-1)).toMatch(/zulu translations/i)
  })

  it("offers the same pin without a right-click, and pinning does not switch organizations", async () => {
    await renderSwitcher()

    const control = screen.getByRole("button", { name: "Pin Beta Works to the top" })
    expect(control).toHaveAttribute("aria-pressed", "false")
    await act(async () => {
      fireEvent.click(control)
    })

    expect(within(screen.getByTestId("pinned-orgs")).getByText("Beta Works")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Unpin Beta Works" }),
    ).toHaveAttribute("aria-pressed", "true")
    // The press belongs to the pin, not to the row: the active scope stays the
    // all-organizations default the provider set, never the pinned org.
    expect(localStorage.getItem("org:active")).toBe("all")
  })

  // The QA walk's finding on #2380: Base UI hands focus back to the search box
  // whenever something inside the list takes it, so Tab reached the first pin
  // control and bounced — no pin by keyboard, and no "Create" either.
  it("reaches the pin control by keyboard, and the next Tab still reaches Create", async () => {
    const user = userEvent.setup()
    await renderSwitcher()
    const search = screen.getByRole("combobox", { name: /find an organization/i })
    await waitFor(() => expect(search).toHaveFocus())

    // Arrow to a row, Tab to its pin: All organizations → Anna’s → Alpha → Beta.
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}")
    await user.tab()
    expect(screen.getByRole("button", { name: "Pin Beta Works to the top" })).toHaveFocus()

    // Enter pins without switching organizations, and focus follows the row
    // into the pinned section so the next Enter would undo it.
    await user.keyboard("{Enter}")
    expect(within(screen.getByTestId("pinned-orgs")).getByText("Beta Works")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Unpin Beta Works" })).toHaveFocus()
    expect(localStorage.getItem("org:active")).toBe("all")

    // From a pin control the arrow keys go back to walking the list…
    await user.keyboard("{ArrowDown}")
    expect(search).toHaveFocus()

    // …and the pin controls share one tab stop, so "Create" is two Tabs from
    // the search box however many organizations are listed.
    await user.tab()
    expect(screen.getAllByRole("button", { name: /^(pin|unpin) /i })).toContain(document.activeElement)
    await user.tab()
    expect(screen.getByRole("button", { name: "Create" })).toHaveFocus()
  })

  it("keeps the pinned rows in pin order and the rest alphabetical", async () => {
    await renderSwitcher()

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Pin Zulu Translations to the top" }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Pin Alpha Mission to the top" }))
    })

    expect(localStorage.getItem(PINS_KEY)).toBe("[3,1]")
    const pinnedRows = within(screen.getByTestId("pinned-orgs")).getAllByRole("option")
    expect(pinnedRows.map((option) => option.textContent)).toEqual([
      expect.stringMatching(/zulu translations/i),
      expect.stringMatching(/alpha mission/i),
    ])
    expect(rowOrder().at(-1)).toMatch(/beta works/i)
  })

  it("search filters pinned and unpinned alike, with pinned matches first", async () => {
    localStorage.setItem(PINS_KEY, "[3]")
    await renderSwitcher()

    const search = screen.getByRole("combobox", { name: /find an organization/i })
    await act(async () => {
      fireEvent.change(search, { target: { value: "a" } })
    })

    const order = rowOrder()
    // One ranked list while searching — no pinned divider — but the pin leads it.
    expect(screen.queryByTestId("pinned-orgs")).not.toBeInTheDocument()
    expect(order[0]).toMatch(/zulu translations/i)
    expect(order.some((label) => /alpha mission/i.test(label))).toBe(true)
    expect(order.some((label) => /beta works/i.test(label))).toBe(true)

    await act(async () => {
      fireEvent.change(search, { target: { value: "beta" } })
    })
    expect(rowOrder()).toEqual([expect.stringMatching(/beta works/i)])
  })

  it("does not render a pin for an organization the person can no longer see", async () => {
    localStorage.setItem(PINS_KEY, "[3,4242]")
    await renderSwitcher()

    const pinnedRows = within(screen.getByTestId("pinned-orgs")).getAllByRole("option")
    expect(pinnedRows).toHaveLength(1)
    expect(pinnedRows[0].textContent).toMatch(/zulu translations/i)
    // The id stays stored: a list that has not loaded is not access lost.
    expect(localStorage.getItem(PINS_KEY)).toBe("[3,4242]")
  })

  it("pins a guest organization into the same section, in pin order", async () => {
    // A project in an org (id 8) the caller is not a member of → a guest row.
    fetchAccessibleProjects.mockResolvedValue([
      { id: "p1", name: "Proj 1", orgId: 1, role: { level: 100, name: "viewer", source: "org" } },
      {
        id: "p2",
        name: "Proj 2",
        orgId: 8,
        orgName: "Guest Org",
        role: { level: 100, name: "viewer", source: "override" },
      },
    ])
    // Pinned guest first, then a pinned membership: pin order, not section order.
    localStorage.setItem(PINS_KEY, "[8,1]")
    await renderSwitcher()

    await waitFor(() => expect(screen.getByTestId("pinned-orgs")).toBeInTheDocument())
    const pinnedRows = within(screen.getByTestId("pinned-orgs")).getAllByRole("option")
    expect(pinnedRows.map((option) => option.textContent)).toEqual([
      expect.stringMatching(/guest org/i),
      expect.stringMatching(/alpha mission/i),
    ])
    // Lifted out of the guest section rather than listed in both.
    expect(screen.queryByTestId("guest-orgs")).not.toBeInTheDocument()
  })

  it("offers no pin on All organizations or the personal workspace", async () => {
    await renderSwitcher()

    expect(screen.queryByRole("button", { name: /pin all organizations/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /pin anna’s workspace/i })).not.toBeInTheDocument()

    const menu = await openRowMenu(/all organizations/i)
    expect(menu).toBeNull()
  })
})
