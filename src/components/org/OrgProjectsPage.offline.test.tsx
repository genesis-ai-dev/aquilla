import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { OrgProjectsPage } from "./OrgProjectsPage"

// `activeOrgId` lags the path by an effect; offline the page must filter by
// the org in the route or it lists another org's (or every org's) projects.
vi.mock("@/context/OrgContext", () => ({
  useActiveOrg: () => ({ offline: true, activeOrgId: 5 }),
}))
vi.mock("./OfflineProjectsPage", () => ({
  OfflineProjectsPage: ({ orgId }: { orgId: number | null }) => (
    <output data-testid="offline-org">{String(orgId)}</output>
  ),
}))

describe("OrgProjectsPage offline", () => {
  it("lists the route's org, not a lagging activeOrgId", () => {
    render(
      <MemoryRouter initialEntries={["/orgs/3/projects"]}>
        <Routes>
          <Route path="/orgs/:orgId/projects" element={<OrgProjectsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId("offline-org")).toHaveTextContent("3")
  })
})
