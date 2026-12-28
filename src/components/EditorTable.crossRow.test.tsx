/**
 * AQU-2655: the whole-file store version is no longer part of the list's
 * `extraData`.
 *
 * LegendList keeps a mounted item's rendered element until its item or
 * `extraData` changes, and re-renders every mounted container, in a commit of
 * its own, when `extraData` does. With the store version in `extraData`, one
 * cell commit (four store wake-ups) re-ran every mounted item four times.
 *
 * The stand-in list below keeps that contract — the other EditorTable suites
 * call `renderItem` on every table render, which hides it — so this suite can
 * hold both halves of the change:
 *  (a) an edit to one cell does not re-run the items of the other rows;
 *  (b) a row still re-renders when what it reads from ANOTHER row changes
 *      (`crossRowKey`), here the footnote numbering after an earlier cell
 *      gains a footnote.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest"
import { render, cleanup, act } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, forwardRef, useImperativeHandle, useMemo, type ComponentProps, type ReactNode } from "react"
import { EditorTable } from "./EditorTable"
import { EditorActionsProvider } from "@/context/EditorActionsContext"
import { CellStore, WHOLE_FILE_NOTIFY_MS } from "@/hooks/useActiveCellStore"
import type { ProjectRecord, RuleInfraction } from "@/lib/parsers/types"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { setPerfLog } from "@/lib/perf-log"

declare global {
  interface Window {
    __perfRowRenders?: Map<string, number>
  }
}

const itemCalls = new Map<string, number>()

vi.mock("@legendapp/list/react", () => {
  function Item({ item, index, extraData, renderItem }: {
    item: string
    index: number
    extraData: unknown
    renderItem: (props: { item: string; index: number }) => ReactNode
  }) {
    // The real container's rule: `useMemo(…, [itemKey, data, extraData])`,
    // which is why `renderItem` and `index` are left out on purpose.
    return useMemo(() => {
      itemCalls.set(item, (itemCalls.get(item) ?? 0) + 1)
      return renderItem({ item, index })
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [item, extraData])
  }
  return {
    LegendList: forwardRef(function MockLegendList({ data, renderItem, extraData }: {
      data: string[]
      extraData: unknown
      renderItem: (props: { item: string; index: number }) => ReactNode
    }, ref) {
      useImperativeHandle(ref, () => ({
        getState: () => ({ scroll: 0, positionAtIndex: (i: number) => i * 140, sizeAtIndex: () => 140 }),
        scrollToIndex: async () => undefined,
        scrollToOffset: async () => undefined,
      }))
      return createElement(
        "div",
        null,
        data.map((item, index) => createElement(Item, { key: item, item, index, extraData, renderItem })),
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
}

function cellRows(id: string, target: string): CellRow[] {
  return [
    {
      cellId: id, side: "source", value: `source ${id}`, valueHtml: null, type: "text",
      canonicalRef: null, anchorCellId: null, eventId: `${id}-s`, sourceEventId: null,
      lastEditor: null, lastEditAt: 1, validated: false, wordCount: 1,
    },
    {
      cellId: id, side: "target", value: target, valueHtml: null, type: "text",
      canonicalRef: null, anchorCellId: null, eventId: `${id}-t`, sourceEventId: `${id}-s`,
      lastEditor: "tester", lastEditAt: 2, validated: false, wordCount: 1,
    },
  ]
}

function makeStore(): CellStore {
  const store = new CellStore()
  store.setRuntime({ projectId: project.id, fileId: "file-1", username: "tester", requiredValidations: 1, auditStats: new Map() })
  store.replaceRows(["a", "b", "c"].flatMap((id) => cellRows(id, `target ${id}`)), { full: true, maxServerSeq: 1 })
  return store
}

const noop = () => {}
const STABLE = {
  completing: new Map<string, string>(),
  examples: new Map(),
  errors: new Map<string, string>(),
  previews: new Map<string, string>(),
  healthMap: new Map(),
  infractions: new Map(),
  rules: [] as never[],
}

function tableProps(store: CellStore): ComponentProps<typeof EditorTable> {
  return {
    project,
    cellStore: store,
    username: "tester",
    isCompletionConfigured: true,
    isCompletionAvailable: true,
    ...STABLE,
    onCompleteSingle: noop,
    onCompleteBatch: noop,
    onCompleteParagraph: noop,
    lineNumbersEnabled: true,
    cellLabelsEnabled: false,
    sourceTextDirection: "ltr" as const,
    targetTextDirection: "ltr" as const,
  } as ComponentProps<typeof EditorTable>
}

function tree(store: CellStore, queryClient: QueryClient, overrides: Partial<ComponentProps<typeof EditorTable>> = {}) {
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(EditorActionsProvider, {
      value: {},
      children: createElement(EditorTable, { ...tableProps(store), ...overrides }),
    }),
  )
}

function mount(store: CellStore) {
  const queryClient = new QueryClient()
  const view = render(tree(store, queryClient))
  return {
    ...view,
    /** The same table with other props, as a workspace render hands them. */
    update: (overrides: Partial<ComponentProps<typeof EditorTable>>) => view.rerender(tree(store, queryClient, overrides)),
  }
}

/** Fire the table shell's coalesced whole-file wake-up (and each row's) and
 *  let what it schedules run. Fake timers: the clock moves because the test
 *  says so, not because the machine was fast enough (AGENTS.md rule 15). */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(WHOLE_FILE_NOTIFY_MS * 3)
  })
}

describe("EditorTable — rows and the whole-file store version (AQU-2655)", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    itemCalls.clear()
    setPerfLog(true)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    setPerfLog(false)
    window.__perfRowRenders?.clear()
  })

  it("an edit to one cell does not re-run the list items of the other rows", async () => {
    const store = makeStore()
    mount(store)
    await settle()
    const before = new Map(itemCalls)
    expect(before.get("a")).toBeGreaterThan(0)

    act(() => store.applyOptimisticTargetEdit("a", { value: "target a, revised" }))
    await settle()

    expect(itemCalls.get("b")).toBe(before.get("b"))
    expect(itemCalls.get("c")).toBe(before.get("c"))
  })

  it("a footnote added to one cell reaches the rows after it, whose list items are not re-run", async () => {
    const store = makeStore()
    mount(store)
    await settle()
    const renders = window.__perfRowRenders!
    const itemsBefore = new Map(itemCalls)
    const rowsBefore = new Map(renders)

    act(() => store.applyOptimisticTargetEdit("b", { value: "target b \\f 1 \\ft note\\f*" }))
    await settle()

    expect(store.getFootnoteOffsets("c").target).toBe(1)
    // The list kept "c"'s item (its cell and `extraData` are the same)…
    expect(itemCalls.get("c")).toBe(itemsBefore.get("c"))
    // …and the row drew again all the same, with the new numbering offset,
    // because it follows what it reads from other rows itself.
    expect(renders.get("c") ?? 0).toBeGreaterThan(rowsBefore.get("c") ?? 0)
    // "a" comes before the footnote: nothing it shows changed.
    expect(itemCalls.get("a")).toBe(itemsBefore.get("a"))
  })

  it("a per-cell map with one changed entry reaches that row, and no list item is re-run", async () => {
    const store = makeStore()
    const view = mount(store)
    await settle()
    const renders = window.__perfRowRenders!
    const itemsBefore = new Map(itemCalls)
    const rowsBefore = new Map(renders)

    // What a health pass hands the table after "b" is committed: a new map,
    // in which only "b"'s entry is new.
    const infraction: RuleInfraction = { ruleId: "rule-1", cellId: "b", fileId: "file-1", reason: "target-forbids", spans: [] }
    view.update({ infractions: new Map([["b", [infraction]]]) })
    await settle()

    expect(Object.fromEntries(itemCalls)).toEqual(Object.fromEntries(itemsBefore))
    expect(renders.get("b") ?? 0).toBeGreaterThan(rowsBefore.get("b") ?? 0)
    expect(renders.get("a")).toBe(rowsBefore.get("a"))
    expect(renders.get("c")).toBe(rowsBefore.get("c"))
  })
})
