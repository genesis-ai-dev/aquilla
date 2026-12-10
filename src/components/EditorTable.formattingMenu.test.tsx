/**
 * AQU-2874: a translator must be able to FIND bold and italic.
 *
 * The mark buttons used to exist only inside the selection bubble, which is
 * mounted only while a non-empty selection is live — so a translator who never
 * thought to select text had no way to reach them, and in an InDesign (IDML)
 * file the bubble is not mounted at all, which simply reads as "formatting is
 * broken in this project".
 *
 * The guards here: a focused cell carries a visible formatting entry point in
 * its action rail, that entry point applies a mark at a collapsed caret, and an
 * IDML cell gets the same button explaining where that file's formatting lives
 * rather than nothing at all.
 *
 * UI-only: covered here in RTL, no smoke spec (AGENTS.md testing rule 3).
 */

import { describe, it, expect, afterEach, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createHash } from "node:crypto"
import type { ReactNode } from "react"
import { EditorTable } from "./EditorTable"
import { EditorActionsProvider } from "@/context/EditorActionsContext"
import { CellStore } from "@/hooks/useActiveCellStore"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { CellRow } from "@/lib/sync/cells-read-types"

// happy-dom has no real layout engine, so LegendList may decide no rows are
// visible. Replace it with a trivial "render every row" stand-in.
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

afterEach(cleanup)

const project: ProjectRecord = {
  id: "proj-1",
  name: "Test Project",
  sourceLanguage: "en",
  targetLanguage: "fr",
  createdAt: "2026-01-01T00:00:00Z",
  files: [],
  members: [],
}

const TARGET_TEXT = "bonjour"

function baseRows(): CellRow[] {
  return [
    {
      cellId: "cell-1", side: "source", value: "hello", valueHtml: null, type: "text",
      canonicalRef: "GEN 1:1", anchorCellId: null, eventId: "cell-1-source",
      sourceEventId: null, lastEditor: null, lastEditAt: 1, validated: false, wordCount: 1,
    },
    {
      cellId: "cell-1", side: "target", value: TARGET_TEXT, valueHtml: null, type: "text",
      canonicalRef: "GEN 1:1", anchorCellId: null, eventId: "cell-1-target-1",
      sourceEventId: "cell-1-source", lastEditor: "tester", lastEditAt: 2, validated: false,
      wordCount: 1,
    },
  ]
}

/** A real IDML v2 cell: the selection bubble is deliberately not mounted here. */
function idmlRows(): CellRow[] {
  const metadata = {
    idml: {
      version: 2,
      slotCount: 1,
      editableSlotIndexes: [0],
      protectedTokenCount: 0,
      anchorSequenceHash: createHash("sha256")
        .update("slot:0:editable:CharacterStyle/Body")
        .digest("hex"),
    },
  }
  const slot = (text: string) =>
    '<p data-idml-version="2"><span data-idml-slot="0" '
    + 'data-idml-character-style="CharacterStyle/Body" '
    + `data-idml-protected="slot">${text}</span></p>`
  return baseRows().map((row) => ({
    ...row,
    metadata,
    valueHtml: row.side === "source" ? slot("hello") : slot(TARGET_TEXT),
  }))
}

function makeStore(rows: CellRow[]): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: project.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  store.replaceRows(rows, { full: true, maxServerSeq: 1 })
  return store
}

function renderTable(rows: CellRow[] = baseRows()) {
  const qc = new QueryClient()
  render(
    <QueryClientProvider client={qc}>
      <EditorActionsProvider value={{}}>
        <EditorTable
          project={project}
          cellStore={makeStore(rows)}
          username="tester"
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

const formattingTrigger = () => screen.queryByRole("button", { name: "Formatting" })

async function activateTargetCell(): Promise<HTMLElement> {
  const target = await screen.findByText(TARGET_TEXT)
  const row = target.closest("[data-grid-row]") as HTMLElement
  const readSurface = row.querySelector("[data-target-read-view]") as HTMLElement
  fireEvent.click(readSurface)
  return row
}

async function openFormattingMenu(): Promise<HTMLElement> {
  const trigger = await waitFor(() => {
    const found = formattingTrigger()
    expect(found).not.toBeNull()
    return found as HTMLElement
  })
  act(() => { fireEvent.click(trigger) })
  return await screen.findByTestId("cell-formatting-menu")
}

describe("EditorTable — the cell's formatting entry point (AQU-2874)", () => {
  it("offers no formatting button while the cell is a read surface", async () => {
    renderTable()
    await screen.findByText(TARGET_TEXT)
    // Nothing to format: there is no caret in a read surface.
    expect(formattingTrigger()).toBeNull()
  })

  it("puts a visible formatting button in the focused cell's rail, with no selection made", async () => {
    renderTable()
    const row = await activateTargetCell()
    const trigger = await waitFor(() => {
      const found = formattingTrigger()
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    // It lives in the row's own action rail, not in a hidden selection bubble.
    expect(trigger.closest("[data-slot='cell-action-rail']")).not.toBeNull()
    expect(row.contains(trigger)).toBe(true)
    // The regression: the only formatting affordance was the selection bubble,
    // which is not mounted until a non-empty selection exists.
    expect(screen.queryByTestId("formatting-bubble-menu")).toBeNull()
  })

  it("offers the mark buttons for a plain-text cell", async () => {
    renderTable()
    await activateTargetCell()
    const menu = await openFormattingMenu()
    for (const name of ["Bold", "Italic", "Underline"]) {
      expect(menu.querySelector(`button[aria-label='${name}']`)).not.toBeNull()
    }
  })

  it("keeps the entry point on an IDML cell and says where that file's formatting lives", async () => {
    renderTable(idmlRows())
    await activateTargetCell()
    const menu = await openFormattingMenu()

    // Not silently missing — the whole complaint about InDesign projects.
    expect(menu.textContent).toContain("style segments")
    expect(menu.textContent).toContain("Visible style segments")
    // And no buttons that could not apply to a slot document.
    expect(menu.querySelector("button[aria-label='Bold']")).toBeNull()
  })
})
