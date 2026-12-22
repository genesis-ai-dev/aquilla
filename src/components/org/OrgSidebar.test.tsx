import { describe, it, expect, afterEach, beforeEach, vi } from "vitest"
import { useState } from "react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { OrgProvider } from "@/context/OrgContext"
import { OrgSidebar } from "./OrgSidebar"
import { resetOrgSidebarMemory } from "./org-sidebar-memory"

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "jwt", username: "wendi", createdAt: "x" }, loading: false }),
}))
// Counts sidebar renders: the sidebar draws the switcher on every render.
const sidebarRendered = vi.hoisted(() => vi.fn())
vi.mock("./OrgSwitcher", () => ({
  OrgSwitcher: () => {
    sidebarRendered()
    return null
  },
}))
vi.mock("@/components/AccountSwitcher", () => ({ AccountSwitcher: () => null }))
vi.mock("@/components/HelpMenu", () => ({ HelpMenu: () => null }))
const platformAdmin = vi.hoisted(() => ({ isAdmin: false, loading: false }))
vi.mock("@/hooks/usePlatformAdmin", () => ({
  usePlatformAdmin: () => ({ isAdmin: platformAdmin.isAdmin, loading: platformAdmin.loading }),
}))

const rosterSettings = vi.hoisted(() => ({ canViewRoster: true, canEgress: true, hasFetched: true }))
vi.mock("@/hooks/useOrgSettings", () => ({
  useOrgSettings: () => ({
    canViewRoster: rosterSettings.canViewRoster,
    canEgress: rosterSettings.canEgress,
    egressMinRole: 700,
    hasFetched: rosterSettings.hasFetched,
    rosterViewMinRole: 600,
    canViewMemberProgress: true,
    memberProgressViewMinRole: 600,
    canEdit: true,
    canEditOrgKeys: true,
    orgProviderKeys: {},
    canExport: true,
    exportMinRole: null,
    settings: {},
    orgRules: [],
    promotionRequests: [],
    canRequestPromotion: false,
    version: 1,
    allowSelfAssignment: false,
    termbaseEditMinRole: 500,
    languageEditMinRole: 600,
    refresh: vi.fn(async () => null),
    patch: vi.fn(async () => ({ kind: "ok" as const })),
    requestPromotion: vi.fn(async () => ({ kind: "blocked" as const })),
  }),
}))

const listMyOrgs = vi.fn()
vi.mock("@/lib/frontier/orgs", () => ({
  listMyOrgs: (...a: unknown[]) => listMyOrgs(...a),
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

function renderSidebar(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <OrgProvider>
        <OrgSidebar />
      </OrgProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  resetOrgSidebarMemory()
  listMyOrgs.mockReset()
  fetchAccessibleProjects.mockReset()
  getOrg.mockReset()
  getOrg.mockResolvedValue(null)
  rosterSettings.canViewRoster = true
  rosterSettings.hasFetched = true
  rosterSettings.canEgress = true
  platformAdmin.isAdmin = false
})
afterEach(() => vi.clearAllMocks())

describe("OrgSidebar — shared grants live on /orgs/all, not a peer nav item", () => {
  it("does not render a Shared with you link when the user has cross-org grants", async () => {
    listMyOrgs.mockResolvedValue([])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "p1", name: "Genesis Draft", gitlabProjectId: null, orgId: 99, role: { level: 400, name: "contributor", source: "override" } },
    ])

    renderSidebar("/orgs/all")

    const overview = await screen.findByRole("link", { name: "Overview" })
    expect(overview).toHaveAttribute("href", "/orgs/all")
    expect(screen.queryByRole("link", { name: "Shared with you" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Genesis Draft" })).not.toBeInTheDocument()
  })

  it("does not render Shared with you when all accessible projects are in the user's org", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Come and See", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "p1", name: "In-org project", gitlabProjectId: null, orgId: 1, role: { level: 700, name: "owner", source: "org" } },
    ])

    renderSidebar("/orgs/1")

    await waitFor(() => expect(fetchAccessibleProjects).toHaveBeenCalled())
    expect(screen.queryByText("Shared with you")).not.toBeInTheDocument()
  })
})

describe("OrgSidebar in a guest org (AQU-790)", () => {
  it("hides member-only nav and keeps Projects for this guest org", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "pg", name: "Shared Proj", orgId: 2, orgName: "Guest Org", role: { level: 100, name: "viewer", source: "override" } },
      { id: "ph", name: "Other Shared", orgId: 3, orgName: "Other Guest", role: { level: 100, name: "viewer", source: "override" } },
    ])

    render(
      <MemoryRouter initialEntries={["/orgs/2"]}>
        <OrgProvider>
          <OrgSidebar />
        </OrgProvider>
      </MemoryRouter>,
    )

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/orgs/2/projects"),
    )
    expect(screen.queryByRole("link", { name: "Shared with you" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Overview" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Members" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Organization settings" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Archived projects" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Teams" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Access audit" })).not.toBeInTheDocument()
  })

  // AQU-2458: the one exception to AQU-790's hide. "Assigned to me" lists only
  // the caller's OWN open assignments, so it is not a window into an org they
  // cannot operate on — and for a project-only member it is their only
  // cross-project view of the work they have been handed.
  it("keeps Assigned to me for this guest org — it is the member's own work, not the org's", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([
      { id: "pg", name: "Shared Proj", orgId: 2, orgName: "Guest Org", role: { level: 400, name: "contributor", source: "override" } },
    ])

    render(
      <MemoryRouter initialEntries={["/orgs/2"]}>
        <OrgProvider>
          <OrgSidebar />
        </OrgProvider>
      </MemoryRouter>,
    )

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Assigned to me" })).toHaveAttribute(
        "href",
        "/orgs/2/assigned",
      ),
    )
  })
})

describe("OrgSidebar is not redrawn by the page that holds it (AQU-2654)", () => {
  it("a state change of the page re-renders the page, not the sidebar", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([])
    // Every org page does this: builds <OrgSidebar /> in its own render.
    function Page() {
      const [typed, setTyped] = useState("")
      return (
        <>
          <input aria-label="filter" value={typed} onChange={(event) => setTyped(event.target.value)} />
          <OrgSidebar />
        </>
      )
    }
    render(
      <MemoryRouter initialEntries={["/orgs/1/projects"]}>
        <OrgProvider>
          <Page />
        </OrgProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByRole("link", { name: "Projects" })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId("org-sidebar-pending")).not.toBeInTheDocument())

    sidebarRendered.mockClear()
    for (const value of ["p", "pe", "per", "perf"]) {
      fireEvent.change(screen.getByLabelText("filter"), { target: { value } })
    }
    expect(screen.getByLabelText("filter")).toHaveValue("perf")
    expect(sidebarRendered).not.toHaveBeenCalled()
  })
})

describe("OrgSidebar pending cursor", () => {
  it("prints one cursor at the end of the nav until every permission check has landed", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Come and See", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([])
    platformAdmin.loading = true
    try {
      renderSidebar("/orgs/1")
      await screen.findByRole("link", { name: "Overview" })
      expect(screen.getByTestId("org-sidebar-pending")).toBeInTheDocument()
      expect(document.querySelectorAll("[data-slot='loading-cursor']")).toHaveLength(1)
      // A secondary cursor: it never prints a surrounding loading label.
      expect(screen.getByTestId("org-sidebar-pending").textContent).toBe("")
    } finally {
      platformAdmin.loading = false
    }
  })

  it("drops the cursor once the checks are done", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Come and See", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([])
    renderSidebar("/orgs/1")
    await screen.findByRole("link", { name: "Overview" })
    await waitFor(() => expect(screen.queryByTestId("org-sidebar-pending")).not.toBeInTheDocument())
  })
})

// An entry that lands on its own pushes every entry under it down a row. The
// list may grow at its end, once; it must never reflow what is already drawn.
describe("OrgSidebar gated entries arrive without moving the list", () => {
  const owner = [{ id: 1, name: "Come and See", role: { level: 700, name: "owner" } }]

  it("on a cold start, holds every gated entry until the last check lands, then adds them together", async () => {
    listMyOrgs.mockResolvedValue(owner)
    fetchAccessibleProjects.mockResolvedValue([])
    platformAdmin.loading = true
    try {
      const view = renderSidebar("/orgs/1")
      await screen.findByRole("link", { name: "Assigned to me" })
      // The owner's role already allows these; drawing them now would leave a
      // gap for People & access to open above them a moment later.
      for (const name of ["People & access", "Archived projects", "Data egress", "Organization settings"]) {
        expect(screen.queryByRole("link", { name })).not.toBeInTheDocument()
      }

      platformAdmin.loading = false
      platformAdmin.isAdmin = true
      view.rerender(
        <MemoryRouter initialEntries={["/orgs/1"]}>
          <OrgProvider><OrgSidebar /></OrgProvider>
        </MemoryRouter>,
      )
      for (const name of ["People & access", "Archived projects", "Data egress", "Organization settings", "Admin"]) {
        expect(await screen.findByRole("link", { name })).toBeInTheDocument()
      }
    } finally {
      platformAdmin.loading = false
    }
  })

  it("on a later mount, draws the entries as they last settled while the checks run again", async () => {
    listMyOrgs.mockResolvedValue(owner)
    fetchAccessibleProjects.mockResolvedValue([])
    platformAdmin.isAdmin = true
    const first = renderSidebar("/orgs/1")
    await screen.findByRole("link", { name: "Admin" })
    first.unmount()

    // Every org page mounts its own sidebar, and each mount asks again.
    platformAdmin.loading = true
    platformAdmin.isAdmin = false
    try {
      renderSidebar("/orgs/1")
      await screen.findByRole("link", { name: "Assigned to me" })
      for (const name of ["People & access", "Organization settings", "Admin"]) {
        expect(screen.getByRole("link", { name })).toBeInTheDocument()
      }
      expect(screen.queryByTestId("org-sidebar-pending")).not.toBeInTheDocument()
    } finally {
      platformAdmin.loading = false
    }
  })

  it("does not carry one org's entries over to another", async () => {
    listMyOrgs.mockResolvedValue([...owner, { id: 2, name: "Beta", role: { level: 400, name: "contributor" } }])
    fetchAccessibleProjects.mockResolvedValue([])
    const first = renderSidebar("/orgs/1")
    await screen.findByRole("link", { name: "People & access" })
    first.unmount()

    platformAdmin.loading = true
    try {
      renderSidebar("/orgs/2")
      await screen.findByRole("link", { name: "Assigned to me" })
      expect(screen.queryByRole("link", { name: "People & access" })).not.toBeInTheDocument()
      expect(screen.getByTestId("org-sidebar-pending")).toBeInTheDocument()
    } finally {
      platformAdmin.loading = false
    }
  })
})

describe("OrgSidebar all-organizations scope", () => {
  it("shows Overview (not Projects) as the sole portfolio home link", async () => {
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
      { id: 2, name: "Beta", role: { level: 700, name: "owner" } },
    ])
    fetchAccessibleProjects.mockResolvedValue([])

    renderSidebar("/orgs/all")

    const overview = await screen.findByRole("link", { name: "Overview" })
    expect(overview).toHaveAttribute("href", "/orgs/all")
    expect(overview).toHaveAttribute("data-tour", "nav-overview")
    expect(screen.queryByRole("link", { name: "Projects" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Teams" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Data egress" })).not.toBeInTheDocument()
  })
})

describe("OrgSidebar Data egress entry (AQU-907)", () => {
  it("shows the org-scoped link when the egress policy admits the caller", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([])

    renderSidebar("/orgs/1")

    expect(await screen.findByRole("link", { name: "Data egress" })).toHaveAttribute("href", "/orgs/1/egress")
  })

  it("shows the entry to a below-admin role the owner opened the surface to", async () => {
    // egressMinRole is org policy, not the admin block: a contributor (400)
    // in an org whose owner set the floor at 400 gets the entry even though
    // Archived/Settings stay hidden.
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 400, name: "contributor" } }])
    fetchAccessibleProjects.mockResolvedValue([])

    renderSidebar("/orgs/1")

    expect(await screen.findByRole("link", { name: "Data egress" })).toHaveAttribute("href", "/orgs/1/egress")
    expect(screen.queryByRole("link", { name: "Organization settings" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Access audit" })).not.toBeInTheDocument()
  })

  it("hides the entry when the egress policy excludes the caller", async () => {
    // Default policy is owner-only — a maintainer without an opened floor
    // has no entry.
    rosterSettings.canEgress = false
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 600, name: "maintainer" } }])
    fetchAccessibleProjects.mockResolvedValue([])

    renderSidebar("/orgs/1")

    await screen.findByRole("link", { name: "People & access" })
    expect(screen.queryByRole("link", { name: "Data egress" })).not.toBeInTheDocument()
  })
})

describe("OrgSidebar platform-admin separator", () => {
  it("omits the separator between Overview and Admin on all organizations", async () => {
    platformAdmin.isAdmin = true
    listMyOrgs.mockResolvedValue([
      { id: 1, name: "Acme", role: { level: 700, name: "owner" } },
      { id: 2, name: "Beta", role: { level: 700, name: "owner" } },
    ])
    fetchAccessibleProjects.mockResolvedValue([])

    renderSidebar("/orgs/all")

    expect(await screen.findByRole("link", { name: "Admin" })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Overview" })).toBeInTheDocument()
    expect(screen.queryByTestId("platform-admin-nav-separator")).not.toBeInTheDocument()
  })

  it("keeps the separator before Admin in a member org", async () => {
    platformAdmin.isAdmin = true
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([])

    renderSidebar("/orgs/1")

    expect(await screen.findByRole("link", { name: "Admin" })).toBeInTheDocument()
    expect(screen.getByTestId("platform-admin-nav-separator")).toBeInTheDocument()
  })
})

// A platform admin opens an org they do not belong to. The platform-admin
// check can answer before the org does: the org's id is held back until the
// project directory is in, and its role then comes from a lookup. An Admin
// entry drawn in that gap sits alone under Overview and is pushed down a
// screen when the rest arrive.
describe("OrgSidebar — an org the caller does not belong to", () => {
  it("holds Admin back while the project directory is still out", async () => {
    platformAdmin.isAdmin = true
    listMyOrgs.mockResolvedValue([])
    fetchAccessibleProjects.mockReturnValue(new Promise(() => {}))

    renderSidebar("/orgs/9")

    await waitFor(() => expect(listMyOrgs).toHaveBeenCalled())
    await screen.findByRole("link", { name: "Overview" })
    expect(screen.getByTestId("org-sidebar-pending")).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Admin" })).not.toBeInTheDocument()
  })

  it("holds Admin back until the org is looked up, then adds every gated entry together", async () => {
    platformAdmin.isAdmin = true
    listMyOrgs.mockResolvedValue([])
    fetchAccessibleProjects.mockResolvedValue([])
    let answer: (org: unknown) => void = () => {}
    getOrg.mockReturnValue(new Promise((resolve) => { answer = resolve }))

    renderSidebar("/orgs/9")

    await waitFor(() => expect(getOrg).toHaveBeenCalledWith("jwt", 9))
    expect(screen.getByTestId("org-sidebar-pending")).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Admin" })).not.toBeInTheDocument()

    await act(async () => {
      answer({ id: 9, name: "Catalog Org", role: { level: 700, name: "owner" }, viaPlatformAdmin: true })
    })
    expect(screen.getByRole("link", { name: "Admin" })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Organization settings" })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "People & access" })).toBeInTheDocument()
    expect(screen.queryByTestId("org-sidebar-pending")).not.toBeInTheDocument()
  })
})

describe("OrgSidebar Members nav — AQU-485 roster visibility", () => {
  it("shows the owner's People link immediately while settings are unavailable", async () => {
    rosterSettings.canViewRoster = false
    rosterSettings.hasFetched = false
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([])
    renderSidebar("/orgs/1")
    expect(await screen.findByRole("link", { name: "People & access" })).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Access audit" })).not.toBeInTheDocument()
  })

  it("waits for the roster policy before showing a maintainer either People link", async () => {
    rosterSettings.canViewRoster = false
    rosterSettings.hasFetched = false
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Acme", role: { level: 600, name: "maintainer" } }])
    fetchAccessibleProjects.mockResolvedValue([])
    renderSidebar("/orgs/1")
    // The maintainer's role is in (Comments needs it), but the entries that
    // sit below a gated one are held back with it until the policy lands, so
    // nothing gets pushed down a row when it does.
    await screen.findByRole("link", { name: "Comments across projects" })
    expect(screen.getByTestId("org-sidebar-pending")).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "People & access" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Access audit" })).not.toBeInTheDocument()
  })

  it("shows People & access, and no Members or Teams entry, when the roster floor allows it", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Come and See", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([])

    renderSidebar("/orgs/1")

    // People & access is the one page for people, folders and access: the old
    // Members and Teams pages would be a second door to the same thing.
    expect(await screen.findByRole("link", { name: "People & access" })).toHaveAttribute("href", "/orgs/1/access")
    expect(screen.queryByRole("link", { name: "Members" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Teams" })).not.toBeInTheDocument()
    // AQU-2324: the audit is the People lens; a second entry to the same page would only be a duplicate.
    expect(screen.queryByRole("link", { name: "Access audit" })).not.toBeInTheDocument()
  })

  it("keeps an Access audit door into the People lens for an admin the roster floor hides People & access from", async () => {
    rosterSettings.canViewRoster = false
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Come and See", role: { level: 600, name: "maintainer" } }])
    fetchAccessibleProjects.mockResolvedValue([])

    renderSidebar("/orgs/1")

    expect(await screen.findByRole("link", { name: "Access audit" })).toHaveAttribute("href", "/orgs/1/access?lens=people")
    expect(screen.queryByRole("link", { name: "People & access" })).not.toBeInTheDocument()
  })
})

describe("OrgSidebar settings link — AQU-1338 ambiguous link purpose", () => {
  /**
   * A project view also renders a control labelled "Settings". Two links
   * with the same name and different destinations cannot be told apart by a
   * screen reader's link list, and a live Jev journey followed the wrong one
   * into organization settings and gave up.
   */
  it("names the org settings link for its destination, on screen too (AQU-2261)", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Come and See", role: { level: 700, name: "owner" } }])
    fetchAccessibleProjects.mockResolvedValue([])
    renderSidebar("/orgs/1")
    const link = await screen.findByRole("link", { name: "Organization settings" })
    expect(link).toHaveTextContent("Organization settings")
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument()
  })
})

describe("OrgSidebar Files link — org-level files tree", () => {
  it("shows Files below Projects for Maintainers and Owners and hides it for Contributors and Guests", async () => {
    listMyOrgs.mockResolvedValue([{ id: 1, name: "Come and See", role: { level: 600, name: "maintainer" } }])
    fetchAccessibleProjects.mockResolvedValue([])

    const first = renderSidebar("/orgs/1")
    const filesLink = await screen.findByRole("link", { name: "Files" })
    expect(filesLink).toHaveAttribute("href", "/orgs/1/files")
    first.unmount()

    listMyOrgs.mockResolvedValue([{ id: 1, name: "Come and See", role: { level: 400, name: "contributor" } }])
    renderSidebar("/orgs/1")
    await screen.findByRole("link", { name: "Projects" })
    expect(screen.queryByRole("link", { name: "Files" })).not.toBeInTheDocument()
  })
})
