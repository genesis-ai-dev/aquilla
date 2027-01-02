/**
 * AdminTeamsSection — flat cross-tenant teams table. Verifies columns, search,
 * empty state, and row-click opens the team.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, fireEvent, within } from "@testing-library/react"
import { AdminTeamsSection } from "./AdminTeamsSection"
import type { AdminTeam } from "@/lib/frontier/admin"

const teams: AdminTeam[] = [
  {
    id: 10,
    name: "alpha/translators",
    createdAt: "2026-01-02",
    orgId: 1,
    orgName: "Alpha",
    projectLeadUsername: "al",
    ownerUsername: "owen",
    memberCount: 2,
    projectCount: 1,
  },
  {
    id: 11,
    name: "beta/reviewers",
    createdAt: "2026-02-02",
    orgId: 2,
    orgName: "Beta",
    projectLeadUsername: "be",
    ownerUsername: "betty",
    memberCount: 4,
    projectCount: 3,
  },
]

// The fixtures are dated 2026 and the assertions expect the short, year-less
// form DateTooltip gives a date in the current year. Pin the clock (Date only,
// so waitFor and timers still run) so the suite does not break each New Year.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-07-15T12:00:00Z"))
})
afterEach(() => {
  vi.useRealTimers()
})

describe("AdminTeamsSection", () => {
  it("renders team, org, project lead, owner, members, projects, and created", () => {
    render(<AdminTeamsSection teams={teams} onOpenTeam={vi.fn()} />)
    const table = screen.getByTestId("admin-teams-table")
    expect(screen.getByText("translators")).toBeInTheDocument()
    expect(screen.getByText("Alpha")).toBeInTheDocument()
    expect(screen.getByText("al")).toBeInTheDocument()
    expect(screen.getByText("owen")).toBeInTheDocument()
    expect(within(table).getByText("4")).toBeInTheDocument()
    expect(within(table).getByText("3")).toBeInTheDocument()
    const created = new Date("2026-01-02").toLocaleDateString(undefined, {
      month: "long",
      day: "numeric",
    })
    expect(screen.getByText(created)).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /^Team$/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /^Organization$/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /^Project Lead$/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /^Owner$/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /^Members$/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /^Projects$/i })).toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: /^Created$/i })).toBeInTheDocument()
    expect(table.previousElementSibling).toHaveTextContent(/^2$/)
  })

  it("filters teams by search", () => {
    render(<AdminTeamsSection teams={teams} onOpenTeam={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(/search teams/i), { target: { value: "review" } })
    expect(screen.getByText("reviewers")).toBeInTheDocument()
    expect(screen.queryByText("translators")).not.toBeInTheDocument()
    expect(screen.getByText("1 of 2")).toBeInTheDocument()
  })

  it("leaves Project Lead empty when none is set", () => {
    render(
      <AdminTeamsSection
        teams={[{ ...teams[0], projectLeadUsername: null }]}
        onOpenTeam={vi.fn()}
      />,
    )
    expect(screen.queryByText("al")).not.toBeInTheDocument()
    expect(screen.queryByText("—")).not.toBeInTheDocument()
  })

  it("leaves Owner empty when none is set", () => {
    render(
      <AdminTeamsSection
        teams={[{ ...teams[0], ownerUsername: null }]}
        onOpenTeam={vi.fn()}
      />,
    )
    expect(screen.queryByText("owen")).not.toBeInTheDocument()
  })

  it("shows an empty panel when there are no teams", () => {
    render(<AdminTeamsSection teams={[]} onOpenTeam={vi.fn()} />)
    expect(screen.getByText("No teams yet")).toBeInTheDocument()
  })

  it("calls onOpenTeam when a row is clicked", () => {
    const onOpenTeam = vi.fn()
    render(<AdminTeamsSection teams={teams} onOpenTeam={onOpenTeam} />)
    fireEvent.click(screen.getByText("translators").closest("tr")!)
    expect(onOpenTeam).toHaveBeenCalledWith(teams[0])
  })
})
