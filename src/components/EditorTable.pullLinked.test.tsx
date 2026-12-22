/**
 * COMEANDSEE slice 1 (board 80 B): "Pull linked text" in a Dub line's ⋯ menu,
 * first, and the "pulled from <Subtitles>" mark above a line that holds
 * exactly its linked text. The workspace decides WHAT can be pulled
 * (`pullLinkedText.offered`); the row adds only its own write gate.
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { EditorTable } from "./EditorTable"
import { EditorActionsProvider } from "@/context/EditorActionsContext"
import { CellStore } from "@/hooks/useActiveCellStore"
import { ROLE } from "@/lib/sync/role-policy"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { CellRow } from "@/lib/sync/cells-read-types"

vi.mock("@/hooks/useMicPermission", () => ({
  useMicPermission: () => ({ micDenied: true }),
}))

// Left real, every assertion would depend on how far a fetch happened to get:
// the hook reports `loading: true` first, which the capabilities hook treats as
// locked. Also the lever for the DCS case below.
const dcsCursor = vi.hoisted(() => ({ value: { cursor: null as string | null, loading: false } }))
vi.mock("@/hooks/useDcsUpstreamCursor", () => ({
  useDcsUpstreamCursor: () => dcsCursor.value,
}))

// happy-dom has no layout engine — render every row.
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
          React.createElement(React.Fragment, { key: keyExtractor?.(item, index) ?? item }, renderItem({ item, index })),
        ),
      )
    }),
  }
})

const baseProject: ProjectRecord = {
  id: "proj-1",
  name: "Test Project",
  sourceLanguage: "en",
  targetLanguage: "fr",
  createdAt: "2026-01-01T00:00:00Z",
  files: [],
  members: [],
}

const projectAt = (level: number, over: Partial<ProjectRecord> = {}): ProjectRecord =>
  ({ ...baseProject, syncRole: { level }, ...over }) as ProjectRecord

function row(cellId: string, side: "source" | "target", value: string): CellRow {
  return {
    cellId,
    side,
    value,
    valueHtml: null,
    type: "text",
    canonicalRef: null,
    anchorCellId: null,
    eventId: `${cellId}-${side}`,
    sourceEventId: side === "target" ? `${cellId}-source` : null,
    lastEditor: null,
    lastEditAt: 1,
    validated: false,
    wordCount: 1,
  } as CellRow
}

function makeStore(): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: baseProject.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  store.replaceRows(
    [
      row("704", "source", "Are you in trouble?"),
      row("708", "source", "Why did you wake me up and not the others?"),
      row("708", "target", "لماذا أيقظتني ولم توقظ غيري؟"),
    ],
    { full: true, maxServerSeq: 1 },
  )
  return store
}

function renderTable(
  over: Partial<Parameters<typeof EditorTable>[0]> = {},
  actions: Parameters<typeof EditorActionsProvider>[0]["value"] = {},
) {
  const qc = new QueryClient()
  return render(
    <QueryClientProvider client={qc}>
      <EditorActionsProvider value={actions}>
        <EditorTable
          project={projectAt(ROLE.MAINTAINER)}
          cellStore={makeStore()}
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
          {...over}
        />
      </EditorActionsProvider>
    </QueryClientProvider>,
  )
}


const rowEl = (cellId: string) => document.querySelector(`[data-cell-id="${cellId}"]`) as HTMLElement
const openMenu = (cellId: string) => {
  fireEvent.contextMenu(within(rowEl(cellId)).getByTestId(`cell-menu-${cellId}`))
}

const actionsWith = (over: Partial<NonNullable<Parameters<typeof EditorActionsProvider>[0]["value"]["pullLinkedText"]>> = {}) => ({
  pullLinkedText: {
    offered: (_id: string, text: string) => text.trim() === "",
    pull: vi.fn(),
    holdsLinked: () => false,
    subtitlesName: "207 · Subtitles",
    changedFor: () => false,
    pullAgain: vi.fn(),
    ...over,
  },
})

describe("EditorTable — Pull linked text on a Dub line", () => {
  it("is the first entry of an empty line's menu and pulls that line", async () => {
    const actions = actionsWith()
    renderTable({}, actions)
    await screen.findByText("Are you in trouble?")
    openMenu("704")
    const item = await screen.findByTestId("cell-menu-pull-linked")
    expect(item.textContent).toContain("Pull linked text")
    const menu = item.closest('[role="menu"]') as HTMLElement
    expect(within(menu).getAllByRole("menuitem")[0]).toBe(item)
    fireEvent.click(item)
    expect(actions.pullLinkedText.pull).toHaveBeenCalledWith("704")
  })

  it("is not offered on a line with its own text", async () => {
    renderTable({}, actionsWith())
    await screen.findByText("Why did you wake me up and not the others?")
    openMenu("708")
    await screen.findByTestId("cell-menu-copy-source")
    expect(screen.queryByTestId("cell-menu-pull-linked")).toBeNull()
  })

  it("is not offered to someone who cannot write here", async () => {
    renderTable({ project: projectAt(ROLE.VIEWER) }, actionsWith())
    await screen.findByText("Are you in trouble?")
    openMenu("704")
    await screen.findByTestId("cell-menu-copy-source")
    expect(screen.queryByTestId("cell-menu-pull-linked")).toBeNull()
  })

  it("is absent on every file that is not a Dub", async () => {
    renderTable({}, {})
    await screen.findByText("Are you in trouble?")
    openMenu("704")
    await screen.findByTestId("cell-menu-copy-source")
    expect(screen.queryByTestId("cell-menu-pull-linked")).toBeNull()
  })

  it("marks a line that holds exactly its linked text", async () => {
    renderTable({}, actionsWith({ holdsLinked: (id: string) => id === "708" }))
    const mark = await screen.findByTestId("dub-pulled-mark-708")
    expect(mark.textContent).toBe("pulled from 207 · Subtitles")
    expect(screen.queryByTestId("dub-pulled-mark-704")).toBeNull()
  })
})

// COMEANDSEE slice 2 (board 80 I): "subtitle changed · Pull again".
describe("EditorTable — <reference> changed · Pull again", () => {
  it("replaces the pulled-from mark, and Pull again is a real button for that line", async () => {
    const actions = actionsWith({ holdsLinked: () => true, changedFor: (id: string) => id === "708" })
    renderTable({}, actions)
    const mark = await screen.findByTestId("dub-changed-mark-708")
    expect(mark.textContent).toBe("207 · Subtitles changed·Pull again")
    expect(screen.queryByTestId("dub-pulled-mark-708")).toBeNull()
    const button = within(mark).getByRole("button", { name: "Pull again" })
    fireEvent.click(button)
    expect(actions.pullLinkedText.pullAgain).toHaveBeenCalledWith("708")
  })

  it("is not drawn while the subtitle is unchanged: the pulled-from mark stands", async () => {
    renderTable({}, actionsWith({ holdsLinked: (id: string) => id === "708" }))
    await screen.findByTestId("dub-pulled-mark-708")
    expect(screen.queryByTestId("dub-changed-mark-708")).toBeNull()
  })

  it("asks the workspace with the line's own text", async () => {
    const changedFor = vi.fn(() => false)
    renderTable({}, actionsWith({ changedFor }))
    await screen.findByText("Why did you wake me up and not the others?")
    expect(changedFor).toHaveBeenCalledWith("708", "لماذا أيقظتني ولم توقظ غيري؟")
  })

  it("someone who cannot write here sees the note, without the Pull again button", async () => {
    renderTable({ project: projectAt(ROLE.VIEWER) }, actionsWith({ changedFor: (id: string) => id === "708" }))
    const mark = await screen.findByTestId("dub-changed-mark-708")
    expect(mark.textContent).toBe("207 · Subtitles changed")
    expect(screen.queryByTestId("dub-pull-again-708")).toBeNull()
  })
})
