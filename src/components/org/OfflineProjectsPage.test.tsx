import { describe, it, expect, beforeEach, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import type { OfflineStoreContextValue } from "@/context/OfflineStoreContext"
import { OfflineProjectsPage } from "./OfflineProjectsPage"

// The page's own decision between loading, store failure, empty and list —
// the shell around it is stubbed.
vi.mock("@/components/AppShell", () => ({
  AppShell: ({ main }: { main: React.ReactNode }) => <div>{main}</div>,
}))
vi.mock("./OrgSidebar", () => ({ OrgSidebar: () => null }))
vi.mock("./OrgBreadcrumb", () => ({ OrgBreadcrumb: () => null }))
vi.mock("@/context/OrgContext", () => ({ useActiveOrg: () => ({ orgs: [], guestOrgs: [] }) }))
vi.mock("@/hooks/useFrontierSession", () => ({ useFrontierSession: () => ({ session: { username: "anna" } }) }))

let storeState: OfflineStoreContextValue = { store: null, loading: false, error: null }
vi.mock("@/context/OfflineStoreContext", () => ({ useOfflineStore: () => storeState }))
vi.mock("@/lib/offline/offline-project-list", () => ({ useOfflineProjectList: () => [] }))

function renderPage() {
  return render(<MemoryRouter><OfflineProjectsPage orgId={null} /></MemoryRouter>)
}

beforeEach(() => {
  storeState = { store: null, loading: false, error: null }
})

describe("OfflineProjectsPage", () => {
  it("says the store failed rather than that nothing is downloaded", () => {
    storeState = { store: null, loading: false, error: new Error("OPFS lock") }
    renderPage()
    expect(screen.getByTestId("offline-projects-store-error")).toBeInTheDocument()
    expect(screen.queryByTestId("offline-projects-empty")).not.toBeInTheDocument()
  })

  it("shows the empty state when the store is open and holds nothing", () => {
    renderPage()
    expect(screen.getByTestId("offline-projects-empty")).toBeInTheDocument()
  })
})
