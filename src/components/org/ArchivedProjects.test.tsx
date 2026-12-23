import { describe, it, expect, afterEach, beforeEach, vi } from "vitest"
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { OrgProvider } from "@/context/OrgContext"
import { openRowMenu } from "@/test-utils/row-menu"
import { ArchivedProjects } from "./ArchivedProjects"

// AQU-1277: OrgSidebar's useOrgSettings fetches /api/v2/orgs/:id/settings.
// fetchOrgSettings swallows its own failures and returns null, so unmocked it
// silently hit production identity while the tests still passed. null is what
// these tests already observed, so behaviour here is unchanged.
vi.mock("@/lib/sync/org-settings", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/org-settings")>()),
  fetchOrgSettings: vi.fn(async () => null),
}))

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "jwt", username: "wendi", createdAt: "x" }, loading: false }),
}))
vi.mock("@/lib/frontier/orgs", () => ({
  listMyOrgs: vi.fn(async () => [{ id: 1, name: "Come and See", role: { level: 700, name: "owner" } }]),
}))
vi.mock("@/components/AccountSwitcher", () => ({ AccountSwitcher: () => null }))

const fetchArchivedProjects = vi.fn()
const fetchOrgDeletedFiles = vi.fn()
// AQU-1357: partial mock — see src/lib/sync/cloud-projects-mock-guard.test.ts.
vi.mock("@/lib/sync/cloud-projects", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/cloud-projects")>()),
  fetchArchivedProjectsResult: async (...a: unknown[]) => ({
    ok: true as const,
    projects: await fetchArchivedProjects(...a),
  }),
  projectsResultError: () => new Error("project load failed"),
  fetchOrgDeletedFilesResult: async (...a: unknown[]) => ({
    ok: true as const,
    files: await fetchOrgDeletedFiles(...a),
  }),
  fetchAccessibleProjectsResult: vi.fn(async () => ({ ok: true as const, projects: [] })),
}))

const unarchiveProjectRemote = vi.fn()
vi.mock("@/lib/sync/archive", () => ({
  unarchiveProjectRemote: (...a: unknown[]) => unarchiveProjectRemote(...a),
}))

const emitFileRestore = vi.fn()
vi.mock("@/lib/sync/events-emit", () => ({
  emitFileRestore: (...a: unknown[]) => emitFileRestore(...a),
  InsufficientRoleError: class InsufficientRoleError extends Error {},
}))

function renderArchived(path = "/orgs/1/archived") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <OrgProvider>
        <Routes>
          <Route path="/orgs/:orgId/archived" element={<ArchivedProjects />} />
          <Route path="/orgs/:orgId/archived/files" element={<ArchivedProjects />} />
        </Routes>
      </OrgProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.clearAllMocks())

describe("ArchivedProjects", () => {
  it("shows explicit progress while archived projects are unresolved", async () => {
    fetchArchivedProjects.mockImplementationOnce(() => new Promise(() => {}))
    renderArchived()

    expect(
      await screen.findByRole("status", { name: "Loading archived projects" }),
    ).toHaveAttribute("aria-busy", "true")
    expect(screen.getByPlaceholderText("Search archived projects…")).toBeInTheDocument()
  })

  it("lists archived projects in a table and restores on click", async () => {
    fetchArchivedProjects.mockResolvedValue([
      {
        id: "old",
        name: "Old Project",
        archivedAt: "2026-01-15T12:00:00.000Z",
        files: [{ id: "f1", name: "a.usfm", type: "usfm", cellCount: 1 }],
        role: { level: 700, name: "owner", source: "org" },
      },
    ])
    unarchiveProjectRemote.mockResolvedValue({ kind: "restored" })
    renderArchived()

    await waitFor(() => expect(fetchArchivedProjects).toHaveBeenCalledWith("jwt", 1))
    expect(await screen.findByTestId("org-archived-projects-table")).toBeInTheDocument()
    expect(screen.getByText("Old Project")).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /Project/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /Archived/i })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "Projects" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "Recently deleted" })).toBeInTheDocument()

    await openRowMenu("More actions for Old Project")
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore" }))
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Restore" }))
    await waitFor(() => expect(unarchiveProjectRemote).toHaveBeenCalledWith("old", "jwt"))
  })

  it("restores from the row right-click context menu", async () => {
    fetchArchivedProjects.mockResolvedValue([
      {
        id: "old",
        name: "Old Project",
        archivedAt: "2026-01-15T12:00:00.000Z",
        files: [],
        role: { level: 700, name: "owner", source: "org" },
      },
    ])
    unarchiveProjectRemote.mockResolvedValue({ kind: "restored" })
    renderArchived()

    const row = (await screen.findByText("Old Project")).closest("tr")
    expect(row).toBeTruthy()
    fireEvent.contextMenu(row!)
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore" }))
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Restore" }))
    await waitFor(() => expect(unarchiveProjectRemote).toHaveBeenCalledWith("old", "jwt"))
  })

  it("shows an empty state when there are no archived projects", async () => {
    fetchArchivedProjects.mockResolvedValue([])
    renderArchived()

    await waitFor(() => expect(fetchArchivedProjects).toHaveBeenCalledWith("jwt", 1))
    expect(await screen.findByText("No archived projects.")).toBeInTheDocument()
    const panel = screen.getByTestId("org-archived-projects-table")
    expect(panel).toHaveClass("border", "bg-card")
    expect(screen.queryByRole("table")).not.toBeInTheDocument()
  })

  // AQU-366: guard against the list clipping instead of scrolling — see
  // ProjectsList.tsx for the full explanation of the flex chain this depends on.
  it("renders the list in a scrollable container (h-full + overflow-y-auto, no clipping)", async () => {
    fetchArchivedProjects.mockResolvedValue([
      { id: "old", name: "Old Project", role: { level: 700, name: "owner", source: "org" } },
    ])
    renderArchived()
    await screen.findByText("Old Project")

    const scrollContainer = screen.getByTestId("archived-projects-scroll")
    expect(scrollContainer.className).toMatch(/\bh-full\b/)
    expect(scrollContainer.className).toMatch(/\boverflow-y-auto\b/)
    expect(scrollContainer.className).not.toMatch(/overflow-hidden/)
  })

  it("lists recently deleted files with a project column and restores on click", async () => {
    fetchArchivedProjects.mockResolvedValue([])
    fetchOrgDeletedFiles.mockResolvedValue([
      {
        fileId: "f-del",
        name: "EXO.usfm",
        projectId: "pa",
        projectName: "John",
        fileType: "usfm",
        cellCount: 20,
        deletedAt: 1700000000000,
      },
    ])
    emitFileRestore.mockResolvedValue("evt-1")
    renderArchived("/orgs/1/archived/files")

    await waitFor(() => expect(fetchOrgDeletedFiles).toHaveBeenCalledWith("jwt", 1))
    expect(await screen.findByTestId("org-deleted-files-table")).toBeInTheDocument()
    expect(screen.getByText("EXO.usfm")).toBeInTheDocument()
    expect(screen.getByText("John")).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /File/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /Project/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /Deleted/i })).toBeInTheDocument()

    await openRowMenu("More actions for EXO.usfm")
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore" }))
    await waitFor(() =>
      expect(emitFileRestore).toHaveBeenCalledWith({
        projectId: "pa",
        fileId: "f-del",
        author: "wendi",
      }),
    )
  })

  it("shows an empty state on the recently deleted tab", async () => {
    fetchArchivedProjects.mockResolvedValue([])
    fetchOrgDeletedFiles.mockResolvedValue([])
    renderArchived("/orgs/1/archived/files")

    expect(await screen.findByText("No recently deleted files.")).toBeInTheDocument()
    expect(screen.getByTestId("org-deleted-files-table")).toHaveClass("border", "bg-card")
  })

  it("does not let a successful files read hide a concurrent projects failure", async () => {
    fetchArchivedProjects.mockRejectedValue(new Error("offline"))
    fetchOrgDeletedFiles.mockResolvedValue([])
    renderArchived("/orgs/1/archived/files")

    expect(await screen.findByText("No recently deleted files.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("tab", { name: "Projects" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't reach the server/i)
  })

  it("does not fetch deleted files until the recently deleted tab is opened", async () => {
    fetchArchivedProjects.mockResolvedValue([])
    fetchOrgDeletedFiles.mockResolvedValue([])
    renderArchived()

    await waitFor(() => expect(fetchArchivedProjects).toHaveBeenCalled())
    expect(fetchOrgDeletedFiles).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("tab", { name: "Recently deleted" }))
    await waitFor(() => expect(fetchOrgDeletedFiles).toHaveBeenCalledWith("jwt", 1))
  })
})
