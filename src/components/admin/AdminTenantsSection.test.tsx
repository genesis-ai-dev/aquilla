/**
 * AdminTenantsSection — flat org list. Verifies search filters orgs and row
 * click navigates into the org workspace. Nested team expansion lives on Teams.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render as rtlRender, screen, fireEvent, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { AdminTenantsSection } from "./AdminTenantsSection"
import type { AdminOrg, AdminTeam } from "@/lib/frontier/admin"

// Rows link to the org page (rowLink), so every render needs a router.
const render = (ui: React.ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>)

const orgs: AdminOrg[] = [
  { id: 1, name: "Alpha", createdAt: "2026-01-01", ownerUsername: "al", memberCount: 3, projectCount: 2, activeLanguageCount: 12 },
  { id: 2, name: "Beta", createdAt: "2026-02-01", ownerUsername: "be", memberCount: 1, projectCount: 0, activeLanguageCount: 0 },
]
const teams: AdminTeam[] = [
  { id: 10, name: "alpha/translators", createdAt: "2026-01-02", orgId: 1, orgName: "Alpha", projectLeadUsername: "al", ownerUsername: "owen", memberCount: 2, projectCount: 1 },
]

describe("AdminTenantsSection", () => {
  // The table shows "January 1" for a date within the last year and "Jan 2026"
  // for an older one, so the 2026 fixtures need a clock that stays in 2026.
  // Only Date is faked: timers stay real for waitFor and the debounced search.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-07-15T12:00:00Z"))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("shows a per-org team count without nested team rows", () => {
    render(<AdminTenantsSection orgs={orgs} teams={teams} onSelectOrg={vi.fn()} onOpenOrgPath={vi.fn()} />)
    expect(screen.getByText("Alpha")).toBeInTheDocument()
    expect(screen.queryByText("translators")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /expand/i })).not.toBeInTheDocument()
  })

  it("filters orgs by search", () => {
    render(<AdminTenantsSection orgs={orgs} teams={teams} onSelectOrg={vi.fn()} onOpenOrgPath={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(/search organizations/i), { target: { value: "beta" } })
    expect(screen.getByText("Beta")).toBeInTheDocument()
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument()
  })

  it("shows a short created date with tooltip", () => {
    render(<AdminTenantsSection orgs={orgs} teams={teams} onSelectOrg={vi.fn()} onOpenOrgPath={vi.fn()} />)
    const created = new Date("2026-01-01").toLocaleDateString(undefined, {
      month: "long",
      day: "numeric",
    })
    expect(screen.getByText(created)).toBeInTheDocument()
  })

  // AQU-1071: the billing band is a lane count, and reading it meant opening
  // one org's Billing tab at a time. The tenants table carries it per tenant.
  it("shows each tenant's active-lane count, and zero as a real zero", () => {
    render(<AdminTenantsSection orgs={orgs} teams={teams} onSelectOrg={vi.fn()} onOpenOrgPath={vi.fn()} />)
    expect(screen.getByRole("columnheader", { name: /lanes/i })).toBeInTheDocument()
    const alpha = screen.getByText("Alpha").closest("tr")!
    expect(alpha).toHaveTextContent("12")
    // An org with no active lane reads 0, not the "—" reserved for a server that
    // does not send the field at all.
    const beta = screen.getByText("Beta").closest("tr")!
    expect(beta).toHaveTextContent("0")
    expect(beta).not.toHaveTextContent("—")
  })

  it("shows an em dash for a server that does not report lane counts", () => {
    render(
      <AdminTenantsSection
        orgs={[{ id: 3, name: "Gamma", createdAt: "2026-03-01", ownerUsername: "ga", memberCount: 1, projectCount: 1 }]}
        teams={[]}
        onSelectOrg={vi.fn()}
        onOpenOrgPath={vi.fn()}
      />,
    )
    expect(screen.getByText("Gamma").closest("tr")!).toHaveTextContent("—")
  })

  it("calls onSelectOrg when a row is clicked", () => {
    const onOpenOrg = vi.fn()
    render(<AdminTenantsSection orgs={orgs} teams={teams} onSelectOrg={onOpenOrg} onOpenOrgPath={vi.fn()} />)
    fireEvent.click(screen.getByText("Alpha").closest("tr")!)
    expect(onOpenOrg).toHaveBeenCalledWith(1)
  })

  it("links the org name to its admin page for keyboard and new-tab use", () => {
    render(<AdminTenantsSection orgs={orgs} teams={teams} onSelectOrg={vi.fn()} onOpenOrgPath={vi.fn()} />)
    expect(screen.getByRole("link", { name: /Alpha/ })).toHaveAttribute("href", "/admin?tab=tenants&org=1")
  })

  // AQU-1322: admin entry points into the org membership surfaces.
  it("opens an org's People & access page without firing the row click", () => {
    const onOpenOrg = vi.fn()
    const onOpenOrgPath = vi.fn()
    render(<AdminTenantsSection orgs={orgs} teams={teams} onSelectOrg={onOpenOrg} onOpenOrgPath={onOpenOrgPath} />)
    const beta = within(screen.getByText("Beta").closest("tr")!)
    // Members is gone: People & access is the one page for an org's people.
    expect(beta.queryByRole("button", { name: "Members" })).toBeNull()
    fireEvent.click(beta.getByRole("button", { name: "People & access" }))
    expect(onOpenOrgPath).toHaveBeenLastCalledWith(2, "/access")
    expect(onOpenOrg).not.toHaveBeenCalled()
  })
})
