/**
 * AQU-2863: a line whose current translation came from AI shows one quiet
 * "AI draft" word in its header — muted text, not the amber "AI draft · review
 * required" badge AQU-1041 removed. The word reads `cell.aiDrafted`, the same
 * provenance the org overview's AI-drafted stat and bulk-validate read, so it
 * goes away when that does (a person's commit, or a validation, clears it on
 * the server — event-projection, AQU-292).
 */

import { describe, it, expect, afterEach, vi } from "vitest"
import { render, screen, cleanup, act } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { EditorTable } from "./EditorTable"
import { EditorActionsProvider } from "@/context/EditorActionsContext"
import { CellStore } from "@/hooks/useActiveCellStore"
import { en } from "@/lib/i18n/messages/en"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { CellRow } from "@/lib/sync/cells-read-types"

const AI_DRAFT = en["editor.ai.draftBadge"] as string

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

function makeRows(aiDrafted: boolean): CellRow[] {
  return [
    {
      cellId: "cell-1", side: "source", value: "hello", valueHtml: null, type: "text",
      canonicalRef: "GEN 1:1", anchorCellId: null, eventId: "cell-1-source",
      sourceEventId: null, lastEditor: null, lastEditAt: 1, validated: false, wordCount: 1,
    },
    {
      cellId: "cell-1", side: "target", value: "bonjour", valueHtml: null, type: "text",
      canonicalRef: "GEN 1:1", anchorCellId: null, eventId: "cell-1-target",
      sourceEventId: "cell-1-source", lastEditor: "tester", lastEditAt: 2, validated: false,
      wordCount: 1, aiDrafted,
    },
  ]
}

function makeStore(aiDrafted: boolean): CellStore {
  const store = new CellStore()
  store.setRuntime({ projectId: project.id, fileId: "file-1", username: "tester", requiredValidations: 1, auditStats: new Map() })
  store.replaceRows(makeRows(aiDrafted), { full: true, maxServerSeq: 1 })
  return store
}

function renderTable(store: CellStore) {
  const qc = new QueryClient()
  return render(
    <QueryClientProvider client={qc}>
      <EditorActionsProvider value={{}}>
        <EditorTable
          project={project}
          cellStore={store}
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
          cellLabelsEnabled
          sourceTextDirection="ltr"
          targetTextDirection="ltr"
        />
      </EditorActionsProvider>
    </QueryClientProvider>,
  )
}

describe("EditorTable — AQU-2863 quiet AI-draft word on the line", () => {
  it("shows a muted 'AI draft' word, with no pill, for a line the AI drafted", async () => {
    renderTable(makeStore(true))
    await screen.findByText("hello")

    const label = screen.getByText(AI_DRAFT)
    expect(label).toHaveAttribute("data-ai-draft-label")
    expect(label.className).toContain("text-muted-foreground")
    // Quiet: no badge, capsule, border or fill (AQU-1041's amber tag stays gone).
    expect(label.className).not.toMatch(/\b(bg-|border|rounded)/)
    expect(document.body.textContent).not.toMatch(/review required/i)
    // Clear of the row's ⋯ button, or it reads "AI draft…".
    expect(label).toHaveClass("md:me-3")
  })

  it("keeps the aiDrafted provenance that bulk-validate and the org stats read", async () => {
    const store = makeStore(true)
    renderTable(store)
    await screen.findByText("hello")

    expect(store.getCellView("cell-1")?.aiDrafted).toBe(true)
  })

  it("shows nothing for a line a person wrote", async () => {
    renderTable(makeStore(false))
    await screen.findByText("hello")

    expect(screen.queryByText(AI_DRAFT)).toBeNull()
  })

  it("drops the word once a person saves their own text over the AI's", async () => {
    const store = makeStore(true)
    renderTable(store)
    await screen.findByText(AI_DRAFT)

    act(() => {
      store.replaceRows(
        makeRows(true).map((r) => (r.side === "target" ? { ...r, value: "salut", aiDrafted: false, lastEditAt: 3 } : r)),
        { full: true, maxServerSeq: 2 },
      )
    })

    await screen.findByText("salut")
    expect(screen.queryByText(AI_DRAFT)).toBeNull()
  })
})
