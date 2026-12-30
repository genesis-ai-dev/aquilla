/**
 * AQU-538 (slice 2): the active target LANE threads from ProjectWorkspace
 * through EditorTable → MemoizedRow → EditorRow into the target-side emits.
 * This test renders the real EditorTable with a non-default `activeLane`,
 * clicks the row's validation affordance, and proves the emitted
 * `cell.validate` carries `targetLang` — the same prop path the hand-edit
 * `target.cell.commit` uses. The default lane (`''`) is asserted separately to
 * lock in the byte-identical N=1 wire.
 */

import { afterEach, describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { EditorTable } from "./EditorTable"
import { EditorActionsProvider } from "@/context/EditorActionsContext"
import { CellStore } from "@/hooks/useActiveCellStore"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { ROLE } from "@/lib/frontier/roles"
import type { MemberScope } from "@/lib/sync/member-scopes"
import {
  attachContextualDrafts,
  hydrateContextualDrafts,
  resetContextualDraftsStore,
} from "@/lib/contextual/drafts-store"
import { STALL_WATCHDOG_MS } from "@/test-utils/timeouts"

// Capture target-side emits without touching IndexedDB / posthog. Every helper
// EditorTable imports must be present so the module resolves. `vi.hoisted`
// lets the spies exist before the hoisted `vi.mock` factory runs.
const { emitCellValidate, emitCellUnvalidate, emitTargetCellCommit, reviewContextualDraft } = vi.hoisted(() => ({
  emitCellValidate: vi.fn(() => Promise.resolve("validate-event")),
  emitCellUnvalidate: vi.fn(() => Promise.resolve("unvalidate-event")),
  emitTargetCellCommit: vi.fn(() => Promise.resolve("commit-event")),
  reviewContextualDraft: vi.fn(() => Promise.resolve()),
}))
vi.mock("@/lib/sync/events-emit", async () => ({
  emitCellValidate,
  emitCellUnvalidate,
  emitTargetCellCommit,
  emitTargetCellCommitAndValidate: (await import("@/test-utils/commit-and-validate-double"))
    .commitAndValidateDouble(emitTargetCellCommit, emitCellValidate),
  emitSourceCellCommit: vi.fn(() => Promise.resolve("source-event")),
  emitCellWaive: vi.fn(() => Promise.resolve("waive-event")),
  emitCellUnwaive: vi.fn(() => Promise.resolve("unwaive-event")),
}))
vi.mock("@/lib/contextual/transport", () => ({ reviewContextualDraft }))
// AQU-1572: the emit reports each validation itself (cell-telemetry.ts, at the
// emit seam). With the emits mocked, any capture here would be the row
// reporting a second time on its own.
const { captureCellValidation } = vi.hoisted(() => ({ captureCellValidation: vi.fn() }))
vi.mock("@/lib/cell-telemetry", () => ({ captureCellValidation, captureAudioAction: vi.fn() }))

// happy-dom has no layout engine — replace the virtualized list with a trivial
// "render every row" stand-in (same shim as EditorTable.editorActions.test).
vi.mock("@legendapp/list/react", async () => {
  const React = await import("react")
  return {
    LegendList: React.forwardRef(function MockLegendList({
      data,
      renderItem,
      keyExtractor,
    }: {
      data: string[]
      renderItem: (props: { item: string; index: number }) => ReactNode
      keyExtractor?: (item: string, index: number) => string
    }, ref) {
      React.useImperativeHandle(ref, () => ({
        getState: () => ({ scroll: 0, positionAtIndex: (i: number) => i * 140, sizeAtIndex: () => 140 }),
        scrollToIndex: async () => undefined,
        scrollToOffset: async () => undefined,
      }))
      return React.createElement(
        "div",
        null,
        data.map((item, index) =>
          React.createElement(
            React.Fragment,
            { key: keyExtractor?.(item, index) ?? item },
            renderItem({ item, index }),
          ),
        ),
      )
    }),
  }
})

const project: ProjectRecord = {
  id: "proj-1",
  name: "Test Project",
  sourceLanguage: "en",
  targetLanguage: "fr",
  createdAt: "2026-01-01T00:00:00Z",
  files: [],
  members: [],
  // project_lead (500): canValidate true, passes canPerform("cell.validate").
  syncRole: { level: ROLE.PROJECT_LEAD, name: "test", source: "server", fetchedAt: "2026-01-01T00:00:00Z" },
}

function makeRows(
  id: string,
  targetValue = "bonjour",
  sourceMetadata?: Record<string, unknown>,
): CellRow[] {
  return [
    {
      cellId: id, side: "source", value: "hello", valueHtml: null, type: "text",
      canonicalRef: "GEN 1:1", anchorCellId: null, eventId: `${id}-source`,
      sourceEventId: null, lastEditor: null, lastEditAt: 1, validated: false, wordCount: 1,
      ...(sourceMetadata ? { metadata: sourceMetadata } : {}),
    },
    {
      cellId: id, side: "target", value: targetValue, valueHtml: null, type: "text",
      canonicalRef: "GEN 1:1", anchorCellId: null, eventId: `${id}-target`,
      sourceEventId: `${id}-source`, lastEditor: "tester", lastEditAt: 2, validated: false, wordCount: 1,
    },
  ]
}

function makeStore(cellId: string, targetValue?: string, sourceMetadata?: Record<string, unknown>): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: project.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  store.replaceRows(makeRows(cellId, targetValue, sourceMetadata), { full: true, maxServerSeq: 1 })
  return store
}

function renderTable(
  activeLane: string,
  myScopes: MemberScope[] = [],
  targetValue?: string,
  sourceMetadata?: Record<string, unknown>,
) {
  const qc = new QueryClient()
  return render(
    <QueryClientProvider client={qc}>
      <EditorActionsProvider value={{ myScopes }}>
        <EditorTable
          project={project}
          cellStore={makeStore("cell-1", targetValue, sourceMetadata)}
          username="tester"
          activeLane={activeLane}
          isCompletionConfigured={false}
          isCompletionAvailable={false}
          completing={new Map()}
          examples={new Map()}
          errors={new Map()}
          previews={new Map()}
          onCompleteSingle={() => {}}
          onCompleteBatch={() => {}}
          healthMap={new Map()}
          lineNumbersEnabled={false}
          cellLabelsEnabled={false}
          sourceTextDirection="ltr"
          targetTextDirection="ltr"
        />
      </EditorActionsProvider>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  resetContextualDraftsStore()
})

describe("EditorTable — active lane threads into target-side emits", () => {
  it("carries the active lane as targetLang on validate", async () => {
    emitCellValidate.mockClear()
    renderTable("fr")
    const button = await screen.findByRole("button", { name: /Click to validate/ })
    fireEvent.click(button)
    expect(emitCellValidate).toHaveBeenCalledTimes(1)
    expect(emitCellValidate).toHaveBeenCalledWith(
      expect.objectContaining({ cellId: "cell-1", editEventId: "cell-1-target", targetLang: "fr" }),
    )
  })

  // AQU-1572: "toggling text validation in the editor produces one cell
  // validated event with medium=text". One emit is one event (the seam test
  // pins that), so the click must reach exactly one emit and report nothing
  // beside it.
  it("reports a validation from the cell's control once, through its one emit", async () => {
    emitCellValidate.mockClear()
    captureCellValidation.mockClear()
    renderTable("fr")
    fireEvent.click(await screen.findByRole("button", { name: /Click to validate/ }))
    await vi.waitFor(() => expect(emitCellValidate).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
    expect(emitCellValidate).toHaveBeenCalledWith(expect.objectContaining({
      fileId: "file-1", cellId: "cell-1", targetLang: "fr", surface: "cell",
    }))
    // A click is a review: not marked as the app's own vote.
    expect(emitCellValidate).not.toHaveBeenCalledWith(expect.objectContaining({ auto: true }))
    expect(captureCellValidation).not.toHaveBeenCalled()
  })

  it("passes the default lane ('') unchanged so N=1 stays byte-identical", async () => {
    emitCellValidate.mockClear()
    renderTable("")
    const button = await screen.findByRole("button", { name: /Click to validate/ })
    fireEvent.click(button)
    expect(emitCellValidate).toHaveBeenCalledTimes(1)
    expect(emitCellValidate).toHaveBeenCalledWith(
      expect.objectContaining({ cellId: "cell-1", targetLang: "" }),
    )
  })

  // AQU-581 review: the automatic validate that follows your own edit went to
  // the MAIN language — editing Spanish validated the German row, and a member
  // limited to Spanish had it refused ("…the main language at the time").
  it("validates your own edit in the lane you edited, not the main language", async () => {
    emitCellValidate.mockClear()
    emitTargetCellCommit.mockClear()
    reviewContextualDraft.mockClear()
    hydrateContextualDrafts(attachContextualDrafts(project.id, "file-1", "fr"), [
      { draftId: "draft-fr", cellId: "cell-1", text: "Bonjour le monde" },
    ])
    renderTable("fr", [], "")
    fireEvent.click(await screen.findByRole("button", { name: "Use this translation" }))
    await vi.waitFor(() => expect(emitCellValidate).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
    expect(emitTargetCellCommit).toHaveBeenCalledWith(expect.objectContaining({ targetLang: "fr" }))
    expect(emitCellValidate).toHaveBeenCalledWith(expect.objectContaining({ cellId: "cell-1", targetLang: "fr" }))
    // AQU-1572: the vote an edit casts for itself is still reported, marked
    // auto so the deliberate reviews can be counted without it.
    expect(emitCellValidate).toHaveBeenCalledWith(expect.objectContaining({ auto: true }))
    emitTargetCellCommit.mockClear()
  })

  it("AQU-633: disables the per-cell validate action outside the member's lane scope", async () => {
    emitCellValidate.mockClear()
    renderTable("fr", [{ kind: "lane", value: "es" }])

    const button = await screen.findByRole("button", { name: /^Text not validated — .*\.$/ })
    expect(button.getAttribute("aria-label")).not.toMatch(/click/i)
    // aria-disabled rather than disabled, so its hover can still say why
    // (2026-09-23). The click must still do nothing.
    expect(button).toHaveAttribute("aria-disabled", "true")
    fireEvent.click(button)
    expect(emitCellValidate).not.toHaveBeenCalled()
  })

  it("never renders a default-lane Autopilot draft inside a multilingual editor lane", () => {
    hydrateContextualDrafts(attachContextualDrafts(project.id, "file-1", ""), [
      { draftId: "draft-default", cellId: "cell-1", text: "Default-lane proposal" },
    ])

    renderTable("fr", [], "")

    expect(screen.queryByText("Default-lane proposal")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Use this translation" })).not.toBeInTheDocument()
    expect(emitTargetCellCommit).not.toHaveBeenCalled()
  })

  it("keeps and does not report a draft when the real editor enqueue fails", async () => {
    emitTargetCellCommit.mockRejectedValueOnce(new Error("Outbox unavailable"))
    reviewContextualDraft.mockClear()
    hydrateContextualDrafts(attachContextualDrafts(project.id, "file-1", ""), [
      { draftId: "draft-default", cellId: "cell-1", text: "Proposal must survive" },
    ])
    renderTable("", [], "")

    fireEvent.click(screen.getByRole("button", { name: "Use this translation" }))

    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Use this translation" })).not.toBeDisabled(), { timeout: STALL_WATCHDOG_MS })
    expect(screen.getByText("Proposal must survive")).toBeInTheDocument()
    expect(screen.getByText("Outbox unavailable")).toBeInTheDocument()
    expect(reviewContextualDraft).not.toHaveBeenCalled()
  })

  it("keeps and does not report a draft when the IDML commit guard refuses it synchronously", async () => {
    emitTargetCellCommit.mockClear()
    reviewContextualDraft.mockClear()
    hydrateContextualDrafts(attachContextualDrafts(project.id, "file-1", ""), [
      { draftId: "draft-idml", cellId: "cell-1", text: "Plain text cannot replace IDML anchors" },
    ])
    renderTable("", [], "", { idml: null })

    fireEvent.click(screen.getByRole("button", { name: "Use this translation" }))

    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Use this translation" })).not.toBeDisabled(), { timeout: STALL_WATCHDOG_MS })
    expect(screen.getByText("Plain text cannot replace IDML anchors")).toBeInTheDocument()
    expect(emitTargetCellCommit).not.toHaveBeenCalled()
    expect(reviewContextualDraft).not.toHaveBeenCalled()
  })
})
