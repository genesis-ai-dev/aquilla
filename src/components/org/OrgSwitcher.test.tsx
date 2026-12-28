import { describe, it, expect, afterEach, beforeEach, vi } from "vitest"
import { render, screen, within, waitFor, act, fireEvent } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { OrgProvider } from "@/context/OrgContext"
import { OrgSwitcher } from "./OrgSwitcher"

// Surfaces the current router location so navigation assertions can read it.
function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="loc">{loc.pathname + loc.search}</div>
}

async function openOrgSwitcher(name: string | RegExp) {
  const trigger = screen.getByRole("combobox", { name })
  await act(async () => { trigger.click() })
  await screen.findByRole("combobox", { name: /find an organization/i })
}

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "jwt", username: "anna", createdAt: "x" }, loading: false }),
}))
const platformAdmin = vi.hoisted(() => ({ isAdmin: false, loading: false }))
vi.mock("@/hooks/usePlatformAdmin", () => ({
  usePlatformAdmin: () => ({
    isAdmin: platformAdmin.isAdmin,
    loading: platformAdmin.loading,
  }),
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

beforeEach(() => {
  localStorage.clear()
  listMyOrgs.mockReset()
  listOrgsPage.mockReset()
  createOrg.mockReset()
  fetchAccessibleProjects.mockReset()
  fetchAccessibleProjects.mockResolvedValue([])
  getOrg.mockReset()
  getOrg.mockResolvedValue(null)
  platformAdmin.isAdmin = false
  platformAdmin.loading = false
})
afterEach(() => vi.restoreAllMocks())

describe("OrgSwitcher", () => {
  it("shows the active org and its role, and switches on select", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Come and See", role: { level: 600, name: "maintainer" } },
      { id: 2, name: "Side Org", role: { level: 700, name: "owner" } },
    ])
    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    // Multiple orgs → the switcher defaults to the all-organizations scope.
    await waitFor(() => expect(screen.getByText("All organizations")).toBeInTheDocument())
    // Open the switcher; each org is listed with its role.
    const switcher = screen.getByRole("combobox", { name: "Organization switcher: All organizations" })
    expect(switcher).toBeInTheDocument()
    await act(async () => { switcher.click() })
    expect(screen.getByText("Come and See")).toBeInTheDocument()
    expect(screen.getByText("Maintainer")).toBeInTheDocument()
    expect(screen.getByText("Owner")).toBeInTheDocument()
    // Role is muted meta text, not a members-table badge.
    expect(screen.getByText("Maintainer")).not.toHaveAttribute("data-slot", "badge")
    expect(screen.getByText("Owner")).not.toHaveAttribute("data-slot", "badge")
    // Check is in-flow only on the selected row — no reserved empty slot on others.
    const selected = screen.getByRole("option", { name: /all organizations/i })
    expect(selected.querySelector(".lucide-check")).not.toBeNull()
    const unselected = screen.getByRole("option", { name: /come and see/i })
    expect(unselected.querySelector(".lucide-check")).toBeNull()
    // Selecting an org makes it the active scope and persists it.
    await act(async () => { screen.getByRole("option", { name: /side org/i }).click() })
    await waitFor(() => expect(localStorage.getItem("org:active")).toBe("2"))
  })

  it("capitalizes the Admin chip on platform-admin orgs", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
      { id: 9, name: "Foreign Org", role: { level: 700, name: "admin" }, viaPlatformAdmin: true },
    ])
    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    await waitFor(() => expect(screen.getByText("All organizations")).toBeInTheDocument())
    await act(async () => {
      screen.getByRole("combobox", { name: "Organization switcher: All organizations" }).click()
    })
    expect(screen.getByText("Foreign Org")).toBeInTheDocument()
    expect(screen.getByText("Admin")).toBeInTheDocument()
    expect(screen.queryByText("admin")).not.toBeInTheDocument()
  })

  it("search filters orgs and keeps Create outside the scroll list", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Come and See", role: { level: 600, name: "maintainer" } },
      { id: 2, name: "Side Org", role: { level: 700, name: "owner" } },
      { id: 3, name: "Zebra Corp", role: { level: 100, name: "viewer" } },
    ])
    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    await waitFor(() => expect(screen.getByText("All organizations")).toBeInTheDocument())

    const trigger = screen.getByRole("combobox", { name: "Organization switcher: All organizations" })
    await act(async () => {
      trigger.click()
    })

    const search = screen.getByRole("combobox", { name: /find an organization/i })
    expect(search).toBeInTheDocument()
    // Empty query: no clear (X) control — Base UI would otherwise show it for the selection.
    expect(document.querySelector('[data-slot="combobox-clear"]')).toBeNull()

    fireEvent.change(search, { target: { value: "zebra" } })
    expect(document.querySelector('[data-slot="combobox-clear"]')).not.toBeNull()

    expect(screen.getByText("Zebra Corp")).toBeInTheDocument()
    expect(screen.queryByText("Come and See")).not.toBeInTheDocument()
    expect(screen.queryByText("Side Org")).not.toBeInTheDocument()
    // All-orgs scope is a navigation shortcut, not a searchable org — hide while typing.
    expect(screen.queryByRole("option", { name: /all organizations/i })).not.toBeInTheDocument()
    // Create stays pinned below the scrollable org list.
    expect(screen.getByRole("button", { name: /^create$/i })).toBeInTheDocument()

    // Close keeps the query; reopen clears it so the next session starts fresh.
    fireEvent.keyDown(search, { key: "Escape" })
    await waitFor(() => {
      expect(screen.queryByRole("combobox", { name: /find an organization/i })).not.toBeInTheDocument()
    })
    await act(async () => {
      trigger.click()
    })
    const reopened = await screen.findByRole("combobox", { name: /find an organization/i })
    expect(reopened).toHaveValue("")
    expect(screen.getByText("Come and See")).toBeInTheDocument()
    expect(screen.getByText("Zebra Corp")).toBeInTheDocument()
  })

  it("Escape while focusing the search input closes the popover", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
    ])
    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())

    await act(async () => { screen.getByRole("combobox", { name: /acme/i }).click() })
    const search = await screen.findByRole("combobox", { name: /find an organization/i })
    expect(screen.getByRole("button", { name: /^create$/i })).toBeInTheDocument()

    fireEvent.keyDown(search, { key: "Escape" })

    await waitFor(() => {
      expect(screen.queryByRole("combobox", { name: /find an organization/i })).not.toBeInTheDocument()
    })
  })

  it("create org: opens dialog, types name, submits, calls createOrg", async () => {
    listMyOrgs
      .mockResolvedValueOnce([{ id: 1, name: "Acme", role: { level: 700, name: "owner" } }])
      .mockResolvedValue([
        { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
        { id: 99, name: "New Org", role: { level: 700, name: "owner" } },
      ])
    createOrg.mockResolvedValue({ id: 99, name: "New Org", role: { level: 700, name: "owner" } })

    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())

    // Open the switcher
    await act(async () => { screen.getByRole("combobox", { name: /acme/i }).click() })

    // Click Create in the footer (action, not a combobox option)
    const createItem = await screen.findByRole("button", { name: /^create$/i })
    await act(async () => { createItem.click() })

    // Dialog opens with name field
    const input = await screen.findByLabelText(/organization name/i)
    fireEvent.change(input, { target: { value: "New Org" } })

    // Submit
    await act(async () => { screen.getByRole("button", { name: /create organization/i }).click() })

    await waitFor(() => expect(createOrg).toHaveBeenCalledWith("jwt", "New Org"))
  })

  it("member-only user sees no guest section", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
    ])
    // Accessible projects are all in orgs the caller is already a member of.
    fetchAccessibleProjects.mockResolvedValue([
      { id: "p1", name: "Proj 1", orgId: 1, role: { level: 100, name: "viewer", source: "org" } },
    ])

    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())

    await act(async () => { screen.getByRole("combobox", { name: /acme/i }).click() })

    expect(screen.queryByTestId("guest-orgs")).not.toBeInTheDocument()
    expect(screen.queryByText("Guest")).not.toBeInTheDocument()
  })

  it("guest entry visible with Guest tag below member orgs", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
    ])
    // A project in an org (id 2) the caller is not a member of.
    fetchAccessibleProjects.mockResolvedValue([
      { id: "p1", name: "Proj 1", orgId: 1, role: { level: 100, name: "viewer", source: "org" } },
      { id: "p2", name: "Proj 2", orgId: 2, orgName: "Guest Org", role: { level: 100, name: "viewer", source: "override" } },
    ])

    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())

    await act(async () => { screen.getByRole("combobox", { name: /acme/i }).click() })

    await waitFor(() => expect(screen.getByTestId("guest-orgs")).toBeInTheDocument())
    expect(screen.getByText("Guest Org")).toBeInTheDocument()
    expect(screen.getByText("Guest")).toBeInTheDocument()
    // 1 member org + guest grants: All organizations is the home for shared rows.
    expect(screen.getByRole("option", { name: /all organizations/i })).toBeInTheDocument()
    // Member block above guests → separator between the two sections.
    expect(screen.getByTestId("guest-orgs-separator")).toBeInTheDocument()
  })

  it("guest-only user: no separator above the guest list", async () => {
    listMyOrgs.mockResolvedValue([])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "p2", name: "Proj 2", orgId: 2, orgName: "Guest Org", role: { level: 100, name: "viewer", source: "override" } },
    ])

    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    const trigger = await screen.findByRole("combobox", { name: /organization switcher/i })
    await act(async () => { trigger.click() })

    await waitFor(() => expect(screen.getByTestId("guest-orgs")).toBeInTheDocument())
    expect(screen.getByText("Guest Org")).toBeInTheDocument()
    // Guest-only: All organizations is still listed (it's the shared-grants home),
    // so the guest section sits below a separator.
    expect(screen.getByRole("option", { name: /all organizations/i })).toBeInTheDocument()
    expect(screen.getByTestId("guest-orgs-separator")).toBeInTheDocument()
  })

  // AQU-790: clicking a guest org switches to it using the SAME path convention
  // as an owned org (`/orgs/<id>`, not the divergent `/shared?org=<id>`), and
  // reflects the selection (checkmark + trigger label).
  it("guest org: click navigates to its /orgs/:id/projects page and marks it selected", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
    ])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "p1", name: "Proj 1", orgId: 1, role: { level: 100, name: "viewer", source: "org" } },
      { id: "p2", name: "Proj 2", orgId: 2, orgName: "Guest Org", role: { level: 100, name: "viewer", source: "override" } },
    ])

    render(<MemoryRouter><OrgProvider><OrgSwitcher /><LocationProbe /></OrgProvider></MemoryRouter>)
    await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())

    await act(async () => { screen.getByRole("combobox", { name: /acme/i }).click() })
    await waitFor(() => expect(screen.getByTestId("guest-orgs")).toBeInTheDocument())
    await act(async () => { screen.getByRole("option", { name: /guest org/i }).click() })

    // Lands on the guest org's projects table — guests have no Overview.
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/orgs/2/projects"))
    // …and the trigger now names the guest org as the current scope.
    expect(screen.getByRole("combobox", { name: /guest org/i })).toBeInTheDocument()

    // Reopening shows the checkmark on the guest row and no member/all-orgs check.
    await act(async () => { screen.getByRole("combobox", { name: /guest org/i }).click() })
    const guestSection = screen.getByTestId("guest-orgs")
    expect(guestSection.querySelector(".lucide-check")).not.toBeNull()
  })

  it("ranks exact and prefix matches above substring matches and restores browsing order on clear", async () => {
    const names = ["A personal project", "Personal", "Personal Projects"]
    listMyOrgs.mockResolvedValue(names.map((name, i) => ({ id: i + 1, name, role: { level: 700, name: "owner" } })))
    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    const trigger = await screen.findByRole("combobox", { name: /organization switcher/i })
    await act(async () => { trigger.click() })
    const input = await screen.findByLabelText(/find an organization/i)
    const order = () => screen.getAllByRole("option").flatMap(row =>
      names.filter(name => within(row).queryByText(name, { exact: true })))
    fireEvent.change(input, { target: { value: " PERSONAL " } })
    expect(order()).toEqual(["Personal", "Personal Projects", "A personal project"])
    fireEvent.change(input, { target: { value: "" } })
    expect(order()).toEqual(names)
  })

  // AQU-759: the search box filters the list as you type, and the list stays
  // alphabetical regardless of API order.
  it("many orgs: filters as you type, keeps the list alphabetical", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Zulu Org", role: { level: 700, name: "owner" } },
      { id: 2, name: "Alpha Org", role: { level: 700, name: "owner" } },
      { id: 3, name: "Mike Org", role: { level: 700, name: "owner" } },
      { id: 4, name: "Bravo Org", role: { level: 700, name: "owner" } },
      { id: 5, name: "Yankee Org", role: { level: 700, name: "owner" } },
      { id: 6, name: "Charlie Org", role: { level: 700, name: "owner" } },
    ])
    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    const trigger = await screen.findByRole("combobox", { name: /organization switcher/i })
    await act(async () => { trigger.click() })

    const search = await screen.findByLabelText(/find an organization/i)

    // Rendered alphabetically even though the API returned them out of order.
    const names = screen.getAllByRole("option").map((n) => n.textContent ?? "")
    const order = ["Alpha Org", "Bravo Org", "Charlie Org", "Mike Org", "Yankee Org", "Zulu Org"].map(
      (n) => names.findIndex((t) => t.includes(n)),
    )
    expect(order.every((i) => i >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))

    // Typing filters the list to matching orgs only.
    fireEvent.change(search, { target: { value: "brav" } })
    await waitFor(() => expect(screen.getByText("Bravo Org")).toBeInTheDocument())
    expect(screen.queryByText("Alpha Org")).not.toBeInTheDocument()
    expect(screen.queryByText("Zulu Org")).not.toBeInTheDocument()

    // A query that matches nothing shows an empty state.
    fireEvent.change(search, { target: { value: "zzzzz" } })
    await waitFor(() => expect(screen.getByText(/no organizations found/i)).toBeInTheDocument())
  })

  // A user's own workspace is where they land and create by default, so it is
  // pinned above the alphabetical list and tagged so it reads as "home", not
  // as one more org they happen to own.
  it("pins the personal workspace first with a Personal tag", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Alpha Org", role: { level: 700, name: "owner" } },
      { id: 2, name: "Zed's workspace", role: { level: 700, name: "owner" }, personal: true },
      { id: 3, name: "Bravo Org", role: { level: 600, name: "maintainer" } },
    ])
    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    const trigger = await screen.findByRole("combobox", { name: /organization switcher/i })
    await act(async () => { trigger.click() })
    await screen.findByLabelText(/find an organization/i)

    const options = screen.getAllByRole("option").map((n) => n.textContent ?? "")
    const memberRows = options.filter((t) => /Org|workspace/.test(t))
    expect(memberRows[0]).toContain("Zed's workspace")
    expect(memberRows[0]).toContain("Personal")
    expect(memberRows[1]).toContain("Alpha Org")
    expect(memberRows[1]).not.toContain("Personal")
    expect(memberRows[2]).toContain("Bravo Org")
  })

  // AQU-759 (regression guard for AQU-473): filtering also narrows guest orgs
  // while each surviving guest row keeps its "Guest" tag.
  it("search filters guest orgs and preserves the Guest tag", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Alpha Org", role: { level: 700, name: "owner" } },
      { id: 2, name: "Bravo Org", role: { level: 700, name: "owner" } },
      { id: 3, name: "Charlie Org", role: { level: 700, name: "owner" } },
      { id: 4, name: "Delta Org", role: { level: 700, name: "owner" } },
    ])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "pg", name: "P", orgId: 9, orgName: "Golf Guest", role: { level: 100, name: "viewer", source: "override" } },
      { id: "ph", name: "P2", orgId: 8, orgName: "Hotel Guest", role: { level: 100, name: "viewer", source: "override" } },
    ])
    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
    const trigger = await screen.findByRole("combobox", { name: /organization switcher/i })
    await act(async () => { trigger.click() })

    const search = await screen.findByLabelText(/find an organization/i)
    fireEvent.change(search, { target: { value: "golf" } })

    await waitFor(() => expect(screen.getByText("Golf Guest")).toBeInTheDocument())
    expect(screen.getByText("Guest")).toBeInTheDocument()
    expect(screen.queryByText("Hotel Guest")).not.toBeInTheDocument()
    expect(screen.queryByText("Alpha Org")).not.toBeInTheDocument()
  })

  // AQU-790: returning to a member org from a guest org view is symmetric — from
  // the guest org's own path route (`/orgs/<guestId>`) it swaps to the member
  // org's overview, exactly like switching between two owned orgs.
  it("guest org → member org: selecting a member org navigates back to its overview", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
    ])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "p2", name: "Proj 2", orgId: 2, orgName: "Guest Org", role: { level: 100, name: "viewer", source: "override" } },
    ])

    render(
      <MemoryRouter initialEntries={["/orgs/2"]}>
        <OrgProvider><OrgSwitcher /><LocationProbe /></OrgProvider>
      </MemoryRouter>,
    )
    // On the guest org's path route the trigger already reflects the guest org.
    await waitFor(() => expect(screen.getByRole("combobox", { name: /guest org/i })).toBeInTheDocument())

    await act(async () => { screen.getByRole("combobox", { name: /guest org/i }).click() })
    await act(async () => { screen.getByRole("option", { name: /acme/i }).click() })

    // Org scope is path-based for both, so the overview is `/orgs/1`.
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/orgs/1"))
  })

  // AQU-883: guest orgs are derived ENTIRELY from the project-directory fetch.
  // When that fetch failed the section simply vanished, reading as "you are a
  // guest nowhere" — and for a project-only invitee the whole switcher
  // unmounted, removing the last affordance that could re-issue the fetch.
  describe("project-directory load failure (AQU-883)", () => {
    it("shows a retry row in place of the guest section instead of silently dropping it", async () => {
      listMyOrgs.mockResolvedValue([
        { id: 1, name: "Alpha Org", role: { level: 700, name: "owner" } },
        { id: 2, name: "Bravo Org", role: { level: 700, name: "owner" } },
      ])
      fetchAccessibleProjects.mockRejectedValue(new Error("Failed to fetch"))

      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await screen.findByRole("combobox", { name: /organization switcher/i })
      await openOrgSwitcher(/organization switcher/i)

      // Member orgs still list — the two fetches fail independently.
      expect(screen.getByText("Alpha Org")).toBeInTheDocument()
      expect(await screen.findByTestId("guest-orgs-error")).toBeInTheDocument()
      expect(screen.queryByTestId("guest-orgs")).not.toBeInTheDocument()
    })

    it("Retry re-fetches in place and the recovered guest orgs appear without a reload", async () => {
      listMyOrgs.mockResolvedValue([
        { id: 1, name: "Alpha Org", role: { level: 700, name: "owner" } },
        { id: 2, name: "Bravo Org", role: { level: 700, name: "owner" } },
      ])
      fetchAccessibleProjects.mockRejectedValueOnce(new Error("Failed to fetch"))

      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await screen.findByRole("combobox", { name: /organization switcher/i })
      await openOrgSwitcher(/organization switcher/i)
      await screen.findByTestId("guest-orgs-error")

      fetchAccessibleProjects.mockResolvedValue([
        { id: "pg", name: "P", orgId: 9, orgName: "Golf Guest", role: { level: 100, name: "viewer", source: "override" } },
      ])
      fireEvent.click(screen.getByRole("button", { name: /retry loading shared organizations/i }))

      // Menu stays open, so the recovered guest org lands in place.
      await waitFor(() => expect(screen.getByText("Golf Guest")).toBeInTheDocument())
      expect(screen.queryByTestId("guest-orgs-error")).not.toBeInTheDocument()
    })

    it("keeps a retry affordance for a project-only invitee whose switcher would otherwise unmount", async () => {
      // Zero member orgs: guest orgs were the ONLY reason the switcher rendered.
      listMyOrgs.mockResolvedValue([])
      fetchAccessibleProjects.mockRejectedValueOnce(new Error("Failed to fetch"))

      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      const retry = await screen.findByTestId("org-switcher-projects-error")
      expect(retry).toBeInTheDocument()

      fetchAccessibleProjects.mockResolvedValue([
        { id: "pg", name: "P", orgId: 9, orgName: "Golf Guest", role: { level: 100, name: "viewer", source: "override" } },
      ])
      fireEvent.click(retry)

      // Recovered: the real switcher returns, scoped to the guest org.
      await waitFor(() =>
        expect(screen.getByRole("combobox", { name: /organization switcher/i })).toBeInTheDocument(),
      )
    })

    it("negative case: a successful empty directory still renders no guest section and no error", async () => {
      listMyOrgs.mockResolvedValue([
        { id: 1, name: "Alpha Org", role: { level: 700, name: "owner" } },
        { id: 2, name: "Bravo Org", role: { level: 700, name: "owner" } },
      ])
      fetchAccessibleProjects.mockResolvedValue([])

      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await screen.findByRole("combobox", { name: /organization switcher/i })
      await openOrgSwitcher(/organization switcher/i)

      expect(screen.getByText("Alpha Org")).toBeInTheDocument()
      expect(screen.queryByTestId("guest-orgs-error")).not.toBeInTheDocument()
      expect(screen.queryByTestId("guest-orgs")).not.toBeInTheDocument()
    })
  })

  // AQU-882: a failed org load leaves no activeOrg, no all-orgs scope and no
  // guest orgs — exactly the shape that unmounted the switcher entirely, so the
  // user had no in-app affordance to re-issue the fetch.
  describe("organization load failure (AQU-882)", () => {
    it("stays mounted with a retry affordance instead of unmounting", async () => {
      listMyOrgs.mockRejectedValue(new Error("network down"))
      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)

      const retry = await screen.findByTestId("org-switcher-error")
      expect(retry).toHaveAccessibleName("Retry loading organizations")
      expect(screen.getByText(/couldn’t load organizations/i)).toBeInTheDocument()
    })

    it("reloads organizations in place when the retry affordance is clicked", async () => {
      listMyOrgs.mockRejectedValueOnce(new Error("network down"))
      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      const retry = await screen.findByTestId("org-switcher-error")

      // Backend is reachable again.
      listMyOrgs.mockResolvedValue([
        { id: 1, name: "Come and See", role: { level: 600, name: "maintainer" } },
        { id: 2, name: "Side Org", role: { level: 700, name: "owner" } },
      ])
      fireEvent.click(retry)

      // Same mount: the real switcher replaces the error affordance.
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: "Organization switcher: All organizations" }),
        ).toBeInTheDocument(),
      )
      expect(screen.queryByTestId("org-switcher-error")).not.toBeInTheDocument()
    })

    // The nav sits directly under the switcher, so a switcher that appears
    // late drops every nav entry by a row.
    it("holds its place while the organization list is still loading", async () => {
      listMyOrgs.mockReturnValue(new Promise(() => {}))
      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await waitFor(() => expect(listMyOrgs).toHaveBeenCalled())
      expect(screen.getByTestId("org-switcher-pending")).toBeInTheDocument()
    })

    // A platform admin opens an org they do not belong to. Its name comes
    // from a lookup that starts only once both lists are in, so without the
    // hold the slot closed between "lists loaded" and "lookup answered" and
    // the nav jumped up a row and back down.
    it("holds its place until an org the caller does not belong to is looked up", async () => {
      platformAdmin.isAdmin = true
      listMyOrgs.mockResolvedValue([])
      let answer: (org: unknown) => void = () => {}
      getOrg.mockReturnValue(new Promise((resolve) => { answer = resolve }))
      render(<MemoryRouter initialEntries={["/orgs/9"]}><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)

      await waitFor(() => expect(getOrg).toHaveBeenCalledWith("jwt", 9))
      expect(screen.getByTestId("org-switcher-pending")).toBeInTheDocument()

      await act(async () => {
        answer({ id: 9, name: "Catalog Org", role: { level: 700, name: "owner" }, viaPlatformAdmin: true })
      })
      expect(screen.getByRole("combobox", { name: "Organization switcher: Catalog Org" })).toBeInTheDocument()
      expect(screen.queryByTestId("org-switcher-pending")).not.toBeInTheDocument()
    })

    it("closes the slot when the lookup says there is no such org", async () => {
      listMyOrgs.mockResolvedValue([])
      const { container } = render(
        <MemoryRouter initialEntries={["/orgs/9"]}><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>,
      )
      await waitFor(() => expect(getOrg).toHaveBeenCalledWith("jwt", 9))
      await waitFor(() => expect(screen.queryByTestId("org-switcher-pending")).not.toBeInTheDocument())
      expect(container.querySelector("[role=combobox]")).toBeNull()
    })

    it("still hides itself for a successful load with no member or guest orgs", async () => {
      // Negative case: zero orgs is not a failure — the pre-AQU-882 hide
      // behavior must survive for a genuinely empty (successful) load.
      listMyOrgs.mockResolvedValue([])
      const { container } = render(
        <MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>,
      )
      await waitFor(() => expect(listMyOrgs).toHaveBeenCalled())
      expect(screen.queryByTestId("org-switcher-error")).not.toBeInTheDocument()
      await waitFor(() => expect(container).toBeEmptyDOMElement())
    })
  })

  describe("platform-admin catalog (async combobox)", () => {
    it("loads the first catalog page on open instead of dumping every org from context", async () => {
      platformAdmin.isAdmin = true
      listMyOrgs.mockResolvedValue([
        { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
      ])
      listOrgsPage.mockResolvedValue({
        orgs: [
          { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
          { id: 9, name: "Foreign Org", role: { level: 700, name: "admin" }, viaPlatformAdmin: true },
        ],
        nextCursor: "9:Foreign%20Org",
      })

      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())
      expect(listOrgsPage).not.toHaveBeenCalled()

      await act(async () => {
        screen.getByRole("combobox", { name: /acme/i }).click()
      })
      await waitFor(() => expect(screen.getByText("Foreign Org")).toBeInTheDocument())
      expect(listOrgsPage).toHaveBeenCalledWith(
        "jwt",
        expect.objectContaining({ q: "", limit: 40 }),
      )
      expect(screen.getByTestId("org-switcher-load-more")).toBeInTheDocument()
    })

    // An operator's menu grows a page at a time. It may only grow downward:
    // the rows already on screen are what the pointer is over.
    it("opens on the caller's own orgs and adds the tenancy below them when the page arrives", async () => {
      platformAdmin.isAdmin = true
      const own = [
        { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
        { id: 2, name: "Zeta", role: { level: 700, name: "owner" } },
      ]
      listMyOrgs.mockResolvedValue(own)
      let deliver: (page: unknown) => void = () => {}
      listOrgsPage.mockReturnValue(new Promise((resolve) => { deliver = resolve }))

      render(<MemoryRouter initialEntries={["/orgs/1"]}><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())
      await openOrgSwitcher(/acme/i)

      const names = () => screen.getAllByRole("option").map((o) => o.textContent ?? "")
      // The page is still in flight: the menu is not empty, it shows what it knows.
      await waitFor(() => expect(listOrgsPage).toHaveBeenCalled())
      expect(names().some((n) => n.includes("Acme"))).toBe(true)
      expect(names().some((n) => n.includes("Zeta"))).toBe(true)
      expect(screen.queryByText("No organizations found.")).not.toBeInTheDocument()
      const before = names()

      await act(async () => {
        deliver({
          orgs: [
            ...own,
            { id: 9, name: "Mango Org", role: { level: 700, name: "admin" }, viaPlatformAdmin: true },
          ],
          nextCursor: null,
        })
      })
      await waitFor(() => expect(screen.getByText("Mango Org")).toBeInTheDocument())
      // "Mango" sorts between Acme and Zeta, and must not land between them.
      expect(names().slice(0, before.length)).toEqual(before)
    })

    it("searches the catalog as you type", async () => {
      platformAdmin.isAdmin = true
      listMyOrgs.mockResolvedValue([
        { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
      ])
      listOrgsPage.mockImplementation(async (_jwt: string, opts?: { q?: string }) => {
        const q = opts?.q?.trim().toLowerCase() ?? ""
        if (q === "beta") {
          return {
            orgs: [{ id: 9, name: "Beta Org", role: { level: 700, name: "admin" }, viaPlatformAdmin: true }],
            nextCursor: null,
          }
        }
        return {
          orgs: [
            { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
            { id: 9, name: "Beta Org", role: { level: 700, name: "admin" }, viaPlatformAdmin: true },
          ],
          nextCursor: null,
        }
      })

      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())
      await act(async () => {
        screen.getByRole("combobox", { name: /acme/i }).click()
      })
      await waitFor(() => expect(screen.getByRole("option", { name: /beta org/i })).toBeInTheDocument())

      const search = await screen.findByRole("combobox", { name: /find an organization/i })
      fireEvent.change(search, { target: { value: "beta" } })
      await waitFor(() =>
        expect(listOrgsPage).toHaveBeenCalledWith(
          "jwt",
          expect.objectContaining({ q: "beta" }),
        ),
      )
      await waitFor(() => expect(screen.getByRole("option", { name: /beta org/i })).toBeInTheDocument())
      expect(screen.queryByRole("option", { name: /acme/i })).not.toBeInTheDocument()
    })

    it("shows a spinner in the search field while a catalog query is in flight", async () => {
      platformAdmin.isAdmin = true
      listMyOrgs.mockResolvedValue([
        { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
      ])
      let resolveSearch: ((value: { orgs: unknown[]; nextCursor: null }) => void) | undefined
      listOrgsPage
        .mockResolvedValueOnce({
          orgs: [
            { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
            { id: 9, name: "Beta Org", role: { level: 700, name: "admin" }, viaPlatformAdmin: true },
          ],
          nextCursor: null,
        })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveSearch = resolve
            }),
        )

      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())
      await act(async () => {
        screen.getByRole("combobox", { name: /acme/i }).click()
      })
      await waitFor(() => expect(screen.getByRole("option", { name: /beta org/i })).toBeInTheDocument())

      const search = await screen.findByRole("combobox", { name: /find an organization/i })
      fireEvent.change(search, { target: { value: "beta" } })
      expect(screen.getByRole("status", { name: /searching/i })).toBeInTheDocument()
      expect(search.closest("[data-slot='input-group']")).toHaveAttribute("aria-busy", "true")

      await waitFor(() =>
        expect(listOrgsPage).toHaveBeenCalledWith(
          "jwt",
          expect.objectContaining({ q: "beta" }),
        ),
      )
      await act(async () => {
        resolveSearch?.({
          orgs: [{ id: 9, name: "Beta Org", role: { level: 700, name: "admin" }, viaPlatformAdmin: true }],
          nextCursor: null,
        })
      })
      await waitFor(() =>
        expect(screen.queryByRole("status", { name: /searching/i })).not.toBeInTheDocument(),
      )
    })

    it("keeps a guest-grant org in the Guest section instead of listing it twice as Admin", async () => {
      platformAdmin.isAdmin = true
      listMyOrgs.mockResolvedValue([
        { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
      ])
      fetchAccessibleProjects.mockResolvedValue([
        { id: "p2", name: "Proj 2", orgId: 9, orgName: "Alice Co", role: { level: 100, name: "viewer", source: "override" } },
      ])
      listOrgsPage.mockResolvedValue({
        orgs: [
          { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
          { id: 9, name: "Alice Co", role: { level: 700, name: "admin" }, viaPlatformAdmin: true },
        ],
        nextCursor: null,
      })

      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByText("Acme")).toBeInTheDocument())
      await act(async () => {
        screen.getByRole("combobox", { name: /acme/i }).click()
      })
      await waitFor(() => expect(screen.getByTestId("guest-orgs")).toBeInTheDocument())
      expect(screen.getAllByRole("option", { name: /alice co/i })).toHaveLength(1)
      expect(screen.getByRole("option", { name: /alice co guest/i })).toBeInTheDocument()
      expect(screen.queryByRole("option", { name: /alice co admin/i })).not.toBeInTheDocument()
    })
  })

  // AQU-1113: the switcher used to hardcode an untranslated English
  // "Workspace" for an org with no name, while the breadcrumb, members page
  // and projects page all called the same thing "Organization". One entity,
  // two nouns — and non-English users saw the English word either way.
  describe("unnamed-organization fallback (AQU-1113)", () => {
    it("labels a nameless org 'Organization', never 'Workspace'", async () => {
      listMyOrgs.mockResolvedValue([{ id: 1, name: null, role: { level: 700, name: "owner" } }])
      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)

      const trigger = await screen.findByRole("combobox", { name: "Organization switcher: Organization" })
      expect(trigger).toBeInTheDocument()
      expect(screen.queryByText("Workspace")).not.toBeInTheDocument()
    })

    it("uses the same fallback noun in the dropdown row as on the trigger", async () => {
      listMyOrgs.mockResolvedValue([
        { id: 1, name: null, role: { level: 700, name: "owner" } },
        { id: 2, name: "Side Org", role: { level: 700, name: "owner" } },
      ])
      render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByText("All organizations")).toBeInTheDocument())
      await openOrgSwitcher("Organization switcher: All organizations")

      // Option text is "<mark initials><label><role>", e.g. "OROrganizationOwner".
      const optionTexts = screen.getAllByRole("option").map((o) => o.textContent ?? "")
      expect(optionTexts.some((text) => text.includes("Organization") && text.includes("Owner"))).toBe(true)
      expect(optionTexts.some((text) => text.includes("Workspace"))).toBe(false)
    })
  })
})

// AQU-1489: a project granted directly in an org the caller does not belong to
// is listed on `/orgs/all` and nowhere else (AQU-417). Someone scoped to a
// concrete org therefore saw nothing change when they were added to one, and a
// sign-out was the only thing that surfaced it — signing out writes
// `org:active = all`, so the next sign-in lands on the portfolio that does list
// it. The switcher renders on every org surface, so it is where such a grant
// announces itself after a single page refresh.
describe("OrgSwitcher — a newly shared project announces itself (AQU-1489)", () => {
  const OPENED_KEY = "aq.opened-shared.v1"

  function oneMembershipPlusForeignGrant() {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Biblica", role: { level: 400, name: "contributor" } },
    ])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "own-1", name: "BSB Marathi", orgId: 1, orgName: "Biblica", role: { level: 400, name: "contributor", source: "override" } },
      {
        id: "ebl-1",
        name: "EBL Oromo",
        orgId: 3,
        orgName: "EBL",
        grantedAt: "2026-11-05T10:00:00.000Z",
        role: { level: 400, name: "contributor", source: "override" },
      },
    ])
  }

  it("marks the trigger and the granting org while the caller is scoped to their own org", async () => {
    oneMembershipPlusForeignGrant()

    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)

    await waitFor(() => expect(screen.getByText("Biblica")).toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId("new-shared-org-dot")).toBeInTheDocument())

    await openOrgSwitcher("Organization switcher: Biblica")
    expect(screen.getByText("EBL")).toBeInTheDocument()
    expect(screen.getByTestId("new-shared-org-badge")).toBeInTheDocument()
  })

  it("drops the mark once the caller has opened that project since the grant", async () => {
    oneMembershipPlusForeignGrant()
    localStorage.setItem(
      OPENED_KEY,
      JSON.stringify([{ userId: "anna", projectId: "ebl-1", openedAt: Date.parse("2026-11-05T12:00:00.000Z") }]),
    )

    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)

    await waitFor(() => expect(screen.getByText("Biblica")).toBeInTheDocument())
    await openOrgSwitcher("Organization switcher: Biblica")
    expect(screen.getByText("EBL")).toBeInTheDocument()
    expect(screen.queryByTestId("new-shared-org-badge")).not.toBeInTheDocument()
    expect(screen.queryByTestId("new-shared-org-dot")).not.toBeInTheDocument()
  })

  it("leaves the trigger unmarked when every accessible project is in a membership", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Biblica", role: { level: 400, name: "contributor" } },
    ])
    fetchAccessibleProjects.mockResolvedValue([
      {
        id: "own-1",
        name: "BSB Marathi",
        orgId: 1,
        orgName: "Biblica",
        grantedAt: "2026-11-05T10:00:00.000Z",
        role: { level: 400, name: "contributor", source: "override" },
      },
    ])

    render(<MemoryRouter><OrgProvider><OrgSwitcher /></OrgProvider></MemoryRouter>)

    await waitFor(() => expect(screen.getByText("Biblica")).toBeInTheDocument())
    expect(screen.queryByTestId("new-shared-org-dot")).not.toBeInTheDocument()
  })
})
