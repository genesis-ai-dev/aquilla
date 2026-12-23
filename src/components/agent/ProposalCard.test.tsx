/**
 * ProposalCard tests — the staged-proposal review surface must (1) show the
 * human what will change (canonicalRef, before → after), (2) re-run the
 * deterministic lint on the AFTER text so a rule-violating draft is flagged
 * BEFORE apply, (3) honor the server's role floors on the Apply button, and
 * (4) push applies through the existing write path with the ai provenance
 * payload intact.
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import type { TranslationRule } from "@/lib/parsers/types"
import type { AgentProposal } from "@/lib/agent/protocol"
import type { CellData } from "@/hooks/useCells"
import { ROLE } from "@/lib/agent/role-floors"
import { renderWithTooltips, expectClickNote, expectDisabledNote } from "@/test-utils/tooltip"
import { ProposalCard } from "./ProposalCard"

vi.mock("@/lib/agent/apply", () => ({
  applyStagedEvents: vi.fn(async () => ["evt-1"]),
  // The validation queue applies one row at a time through the singular form.
  applyStagedEvent: vi.fn(async () => "evt-1"),
}))

import { applyStagedEvent, applyStagedEvents } from "@/lib/agent/apply"

const mockApply = vi.mocked(applyStagedEvents)
const mockApplyOne = vi.mocked(applyStagedEvent)

const FORBID_RULE: TranslationRule = {
  id: "rule-forbid",
  name: "No Latin loanwords",
  description: "",
  severity: "major",
  source: "user",
  scope: "project",
  check: { type: "target-forbids", targetPattern: "gloria" },
  enabled: true,
  createdAt: "2026-01-01T00:00:00Z",
}

function makeProposal(overrides: Partial<AgentProposal> = {}): AgentProposal {
  return {
    proposalId: "p-1",
    runId: "run-1",
    summary: "Draft 1 cell in MRK 4",
    events: [
      {
        kind: "target.cell.commit",
        fileId: "f-1",
        cellId: "c-1",
        parentId: "evt-parent",
        payload: {
          value: "drafted gloria text",
          ai_suggestion: true,
          agent_run_id: "run-1",
        },
        display: {
          canonicalRef: "MRK 4:1",
          before: "old translation",
          after: "drafted gloria text",
        },
      },
    ],
    ...overrides,
  }
}

const BASE_PROPS = {
  roleLevel: ROLE.CONTRIBUTOR as number | null,
  rules: [] as TranslationRule[],
  applyContext: { projectId: "proj-1", author: "anna" },
}

beforeEach(() => {
  mockApply.mockClear()
  mockApply.mockResolvedValue(["evt-1"])
  mockApplyOne.mockClear()
  mockApplyOne.mockResolvedValue("evt-1")
})

describe("rendering", () => {
  // AQU-3025: the server's line names raw event kinds in English; the card
  // words the headline itself from the staged events.
  it("shows its own headline, canonicalRef, and before → after texts", () => {
    render(<ProposalCard {...BASE_PROPS} proposal={makeProposal()} />)
    expect(screen.queryByText("Draft 1 cell in MRK 4")).not.toBeInTheDocument()
    expect(screen.getByText("Change 1 translation · MRK 4:1")).toBeInTheDocument()
    expect(screen.getByText("MRK 4:1")).toBeInTheDocument()
    expect(screen.getByText("old translation")).toBeInTheDocument()
    expect(screen.getByText("drafted gloria text")).toBeInTheDocument()
  })

  it("renders a lint badge when the after-text violates an active rule", () => {
    render(<ProposalCard {...BASE_PROPS} proposal={makeProposal()} rules={[FORBID_RULE]} />)
    expect(
      screen.getByText(/"No Latin loanwords": Translation contains a forbidden pattern/),
    ).toBeInTheDocument()
  })

  it("does not lint with disabled rules", () => {
    render(
      <ProposalCard
        {...BASE_PROPS}
        proposal={makeProposal()}
        rules={[{ ...FORBID_RULE, enabled: false }]}
      />,
    )
    expect(screen.queryByText(/forbidden pattern/)).not.toBeInTheDocument()
  })

  it("renders unknown kinds as raw JSON with Apply disabled", () => {
    const proposal = makeProposal({
      events: [
        {
          kind: "assignment.create",
          payload: { assigneeId: 42 },
          display: {},
        },
      ],
    })
    render(<ProposalCard {...BASE_PROPS} proposal={proposal} roleLevel={ROLE.OWNER} />)
    expect(screen.getByText(/not supported yet/)).toBeInTheDocument()
    expect(screen.getByText(/"assigneeId": 42/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled()
  })

  it("renders cell creates as new rows with Apply enabled at their floor (AQU-890)", () => {
    const proposal = makeProposal({
      events: [
        {
          kind: "source.cell.create",
          fileId: "f-1",
          cellId: "c-new",
          payload: { cellId: "c-new", value: "Section heading", anchorCellId: "c-1" },
          display: { after: "Section heading" },
        },
      ],
    })
    render(<ProposalCard {...BASE_PROPS} proposal={proposal} roleLevel={ROLE.PROJECT_LEAD} />)
    // The old behaviour was the "can't apply yet" block — the row must now
    // render as a real change, not raw JSON.
    expect(screen.queryByText(/not supported yet/)).not.toBeInTheDocument()
    expect(screen.queryByText(/can't apply yet/)).not.toBeInTheDocument()
    expect(screen.getByText("New source row")).toBeInTheDocument()
    expect(screen.getByText("(new row)")).toBeInTheDocument()
    expect(screen.getByText("Section heading")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled()
  })

  it("gates source.cell.create at the static mirror floor — the server arbitrates the setting (AQU-890 → 2026-08-21)", () => {
    // The static floor is the lowest reachable one; the project's
    // admit contributors; whether THIS project has opted in is the server's
    // per-event call (sync-worker cell-editing-authority.ts), not a fact the
    // card can know. So a contributor may try, and a viewer still may not.
    const proposal = makeProposal({
      events: [
        {
          kind: "source.cell.create",
          fileId: "f-1",
          cellId: "c-new",
          payload: { cellId: "c-new", value: "Section heading" },
          display: { after: "Section heading" },
        },
      ],
    })
    render(<ProposalCard {...BASE_PROPS} proposal={proposal} roleLevel={ROLE.CONTRIBUTOR} />)
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled()
  })

  it("still refuses a viewer a source.cell.create outright", () => {
    const proposal = makeProposal({
      events: [
        {
          kind: "source.cell.create",
          fileId: "f-1",
          cellId: "c-new",
          payload: { cellId: "c-new", value: "Section heading" },
          display: { after: "Section heading" },
        },
      ],
    })
    render(<ProposalCard {...BASE_PROPS} proposal={proposal} roleLevel={ROLE.VIEWER} />)
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled()
  })
})

describe("role gate", () => {
  it("disables Apply with a reason when the role is below the kind's floor", async () => {
    renderWithTooltips(<ProposalCard {...BASE_PROPS} proposal={makeProposal()} roleLevel={ROLE.REVIEWER} />)
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled()
    expect(screen.getByText("Requires Contributor role or higher")).toBeInTheDocument()
    // AQU-2260: the reason opens on click of the greyed button, never on hover.
    await expectDisabledNote(screen.getByRole("button", { name: "Apply" }), "Requires Contributor role or higher")
  })

  it("enables Apply at the floor and fails open when the role is unknown", () => {
    const { unmount } = render(
      <ProposalCard {...BASE_PROPS} proposal={makeProposal()} roleLevel={ROLE.CONTRIBUTOR} />,
    )
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled()
    unmount()
    render(<ProposalCard {...BASE_PROPS} proposal={makeProposal()} roleLevel={null} />)
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled()
  })
})

describe("apply / discard", () => {
  it("Apply pushes the staged events through the write path with the ai payload intact, then shows applied", async () => {
    const onApplied = vi.fn()
    const proposal = makeProposal()
    render(<ProposalCard {...BASE_PROPS} proposal={proposal} onApplied={onApplied} />)

    fireEvent.click(screen.getByRole("button", { name: "Apply" }))

    await waitFor(() => expect(screen.getByText("Applied")).toBeInTheDocument())
    expect(mockApply).toHaveBeenCalledTimes(1)
    const [events, ctx] = mockApply.mock.calls[0]
    expect(events).toBe(proposal.events)
    expect(events[0].payload).toEqual({
      value: "drafted gloria text",
      ai_suggestion: true,
      agent_run_id: "run-1",
    })
    expect(ctx.projectId).toBe("proj-1")
    expect(ctx.author).toBe("anna")
    expect(onApplied).toHaveBeenCalledWith(["evt-1"], ["c-1"])
    // Action buttons are gone in the applied state.
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument()
  })

  it("a failed apply surfaces the error and returns to idle (retryable)", async () => {
    mockApply.mockRejectedValueOnce(new Error("role 300 below required 400"))
    render(<ProposalCard {...BASE_PROPS} proposal={makeProposal()} />)
    fireEvent.click(screen.getByRole("button", { name: "Apply" }))
    await waitFor(() =>
      expect(screen.getByText(/Apply failed: role 300 below required 400/)).toBeInTheDocument(),
    )
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled()
  })

  it("Discard collapses the card without touching the write path", () => {
    render(<ProposalCard {...BASE_PROPS} proposal={makeProposal()} />)
    fireEvent.click(screen.getByRole("button", { name: "Discard" }))
    expect(screen.getByText(/Discarded: Change 1 translation · MRK 4:1/)).toBeInTheDocument()
    expect(mockApply).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument()
  })
})

// AQU-846 — the drafts landed in a file the user wasn't looking at, and the
// card gave them no way to notice before clicking Apply.
describe("destination file (AQU-846)", () => {
  it("names the file each proposed cell belongs to", () => {
    render(
      <ProposalCard
        {...BASE_PROPS}
        proposal={makeProposal({
          events: [
            {
              kind: "target.cell.commit",
              fileId: "f-gen",
              cellId: "c-1",
              payload: { value: "En el principio" },
              display: { canonicalRef: "GEN 1:1", fileName: "Genesis.usfm", after: "En el principio" },
            },
            {
              kind: "target.cell.commit",
              fileId: "f-mrk",
              cellId: "c-2",
              payload: { value: "Y comenzó" },
              display: { canonicalRef: "MRK 4:1", fileName: "Mark.usfm", after: "Y comenzó" },
            },
          ],
        })}
      />,
    )
    expect(screen.getByText("Genesis.usfm")).toBeInTheDocument()
    expect(screen.getByText("Mark.usfm")).toBeInTheDocument()
  })

  // AQU-2260 (Sam, Oct 29): the file badge says where the change lands on a
  // click, never on hover.
  it("says on click which file a change lands in", async () => {
    renderWithTooltips(
      <ProposalCard
        {...BASE_PROPS}
        proposal={makeProposal({
          events: [{
            kind: "target.cell.commit",
            fileId: "f-gen",
            cellId: "c-1",
            payload: { value: "En el principio" },
            display: { canonicalRef: "GEN 1:1", fileName: "Genesis.usfm", after: "En el principio" },
          }],
        })}
      />,
    )
    await expectClickNote(screen.getByText("Genesis.usfm").closest("button")!, "This change lands in Genesis.usfm")
  })

  it("omits the file badge rather than guessing when the server sent no name", () => {
    render(<ProposalCard {...BASE_PROPS} proposal={makeProposal()} />)
    expect(screen.getByText("MRK 4:1")).toBeInTheDocument()
    expect(screen.queryByText(/\.usfm$/)).not.toBeInTheDocument()
  })
})

/**
 * AQU-1630 — the project's "Allow self-validation" switch is off, so the
 * server refuses a `cell.validate` from the line's own last editor. A
 * prepared validation of the reader's own edit must therefore read as not
 * applicable, with the reason, rather than offering a button whose Apply
 * ends in the red rejection banner.
 */
describe("self-validation gate (AQU-1630)", () => {
  const validationProposal = (cellId: string) =>
    makeProposal({
      summary: "Validate 1 line",
      events: [
        {
          kind: "cell.validate",
          fileId: "f-1",
          cellId,
          payload: { editEventId: "evt-edit" },
          display: { canonicalRef: "MRK 4:1", before: "my own translation" },
        },
      ],
    })

  /** Minimal live cell, carrying only what the gate reads. */
  const cellWithEditor = (cellId: string, lastEditor: string) =>
    ({
      id: cellId,
      fileId: "f-1",
      original: "source",
      translated: "my own translation",
      context: "",
      group: "MRK 4:1",
      type: "text",
      status: "unvalidated",
      validationStatus: "unvalidated",
      activeValidators: [],
      validationHistory: [],
      history: [],
      threads: [],
      lastEditor,
    }) as unknown as CellData

  it("shows the prepared validation as not applicable on the reader's own line", () => {
    render(
      <ProposalCard
        {...BASE_PROPS}
        proposal={validationProposal("c-1")}
        roleLevel={ROLE.REVIEWER}
        allowSelfValidation={false}
        resolveCell={() => cellWithEditor("c-1", "anna")}
      />,
    )
    expect(
      screen.getByText("Not applicable — this project doesn't allow validating your own edit"),
    ).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Validate MRK 4:1" })).not.toBeInTheDocument()
  })

  it("still offers the validation when somebody else last edited the line", () => {
    render(
      <ProposalCard
        {...BASE_PROPS}
        proposal={validationProposal("c-1")}
        roleLevel={ROLE.REVIEWER}
        allowSelfValidation={false}
        resolveCell={() => cellWithEditor("c-1", "bob")}
      />,
    )
    expect(screen.getByRole("button", { name: "Validate MRK 4:1" })).toBeEnabled()
  })

  it("still offers the validation when the project allows self-validation", () => {
    render(
      <ProposalCard
        {...BASE_PROPS}
        proposal={validationProposal("c-1")}
        roleLevel={ROLE.REVIEWER}
        allowSelfValidation
        resolveCell={() => cellWithEditor("c-1", "anna")}
      />,
    )
    expect(screen.getByRole("button", { name: "Validate MRK 4:1" })).toBeEnabled()
  })

  it("blocks Apply on a mixed proposal carrying a validation the reader may not make", () => {
    const proposal = makeProposal({
      events: [
        ...makeProposal().events,
        {
          kind: "cell.validate",
          fileId: "f-1",
          cellId: "c-1",
          payload: { editEventId: "evt-edit" },
          display: { canonicalRef: "MRK 4:1" },
        },
      ],
    })
    render(
      <ProposalCard
        {...BASE_PROPS}
        proposal={proposal}
        roleLevel={ROLE.CONTRIBUTOR}
        allowSelfValidation={false}
        resolveCell={() => cellWithEditor("c-1", "anna")}
      />,
    )
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled()
    expect(
      screen.getByText("Not applicable — this project doesn't allow validating your own edit"),
    ).toBeInTheDocument()
  })
})
