/**
 * FRO perf cleanup: onInfractionClick/onOpenComments/onOpenHistory/
 * onAiSetupNeeded/onOpenRecording moved from EditorTable's prop bag into
 * EditorActionsContext (pure pass-through openers, never consumed between
 * EditorTable and the row). This test wires the real EditorTable through the
 * real provider and clicks a real row affordance to prove the context
 * actually reaches EditorRow — a prop-plumbing mistake here would silently
 * disable the "Add comment" button (it only renders when onOpenComments is
 * truthy) rather than throwing a type error.
 */

import { describe, it, expect, vi, afterEach } from "vitest"
import { createHash } from "node:crypto"
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import type { Editor } from "@tiptap/core"
import { EditorTable } from "./EditorTable"
import { EditorActionsProvider, type EditorActionsContextValue } from "@/context/EditorActionsContext"
import { setTtsStatus, ttsStatusKey } from "@/lib/audio/tts"
import { MemoryRouter } from "react-router-dom"
import { CellStore } from "@/hooks/useActiveCellStore"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { markManualStyleAlign, markStyleAlignDirty, resetStyleAlignDirtyForTests } from "@/lib/store/style-align-dirty"
import {
  resetVisibleStyleSegmentsCacheForTests,
  setVisibleStyleSegments,
} from "@/lib/store/visible-style-segments-pref"

vi.mock("@/hooks/useMicPermission", () => ({
  useMicPermission: () => ({ micDenied: true }),
}))

// happy-dom has no real layout engine, so the real LegendList may decide no
// rows are visible. Replace it with a trivial "render every row" stand-in —
// good enough for a single-cell wiring test and independent of layout.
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
        getState: () => ({
          scroll: 0,
          positionAtIndex: (index: number) => index * 140,
          sizeAtIndex: () => 140,
        }),
        scrollToIndex: async () => undefined,
        scrollToOffset: async () => undefined,
      }))

      return React.createElement(
        "div",
        null,
        data.map((item, index) => (
          React.createElement(
            React.Fragment,
            { key: keyExtractor?.(item, index) ?? item },
            renderItem({ item, index }),
          )
        )),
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

function makeRows(id: string): CellRow[] {
  return [
    {
      cellId: id,
      side: "source",
      value: "hello",
      valueHtml: null,
      type: "text",
      canonicalRef: "GEN 1:1",
      anchorCellId: null,
      eventId: `${id}-source`,
      sourceEventId: null,
      lastEditor: null,
      lastEditAt: 1,
      validated: false,
      wordCount: 1,
    },
    {
      cellId: id,
      side: "target",
      value: "bonjour",
      valueHtml: null,
      type: "text",
      canonicalRef: "GEN 1:1",
      anchorCellId: null,
      eventId: `${id}-target`,
      sourceEventId: `${id}-source`,
      lastEditor: "tester",
      lastEditAt: 2,
      validated: false,
      wordCount: 1,
    },
  ]
}

function makeStore(cellId: string): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: project.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  store.replaceRows(makeRows(cellId), { full: true, maxServerSeq: 1 })
  return store
}

// AQU-618: a cell with an EMPTY target so the AI-generate sparkle skips the
// overwrite-confirm dialog and calls onCompleteSingle directly.
function makeEmptyTargetStore(cellId: string): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: project.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  const rows = makeRows(cellId)
  const target = rows.find((r) => r.side === "target")
  if (target) target.value = ""
  store.replaceRows(rows, { full: true, maxServerSeq: 1 })
  return store
}

function makeTwoCellStore(): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: project.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  const first = makeRows("cell-1")
  const firstTarget = first.find((row) => row.side === "target")
  if (firstTarget) firstTarget.value = ""
  const second = makeRows("cell-2").map((row) => ({
    ...row,
    canonicalRef: "GEN 1:2",
  }))
  store.replaceRows([...first, ...second], { full: true, maxServerSeq: 1 })
  return store
}

function makeEmptyIdmlTargetStore(cellId: string): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: project.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  const sourceHtml = '<p data-idml-version="2"><span data-idml-slot="0" data-idml-character-style="CharacterStyle/Body" data-idml-protected="slot">hello</span></p>'
  const targetHtml = '<p data-idml-version="2"><span data-idml-slot="0" data-idml-character-style="CharacterStyle/Body" data-idml-protected="slot"></span></p>'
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
  const rows = makeRows(cellId)
  for (const row of rows) {
    row.metadata = metadata
    if (row.side === "source") row.valueHtml = sourceHtml
    else {
      row.value = ""
      row.valueHtml = targetHtml
    }
  }
  store.replaceRows(rows, { full: true, maxServerSeq: 1 })
  return store
}

function makeStyledIdmlStore(cellId: string): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: project.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  const metadata = {
    idml: {
      version: 2,
      slotCount: 2,
      editableSlotIndexes: [0, 1],
      protectedTokenCount: 0,
      anchorSequenceHash: "not-validated-here",
    },
  }
  const rows = makeRows(cellId)
  for (const row of rows) {
    row.metadata = metadata
    if (row.side === "source") {
      row.value = "Hello WORLD"
      row.valueHtml = "<p data-idml-version=\"2\">Hello WORLD</p>"
    } else {
      row.value = "bonjour monde"
      row.valueHtml = "<p data-idml-version=\"2\">bonjour monde</p>"
    }
  }
  store.replaceRows(rows, { full: true, maxServerSeq: 1 })
  return store
}

function renderTable(
  actions: Partial<EditorActionsContextValue>,
  completing: Map<string, string> = new Map(),
  options?: {
    cellStore?: CellStore
    onAlignStyles?: () => void | Promise<boolean>
    isCompletionConfigured?: boolean
    isCompletionAvailable?: boolean
    onOptimisticEdit?: (cellId: string, patch: { value: string; valueHtml?: string }) => void
    audioOnlyLane?: boolean
    languagesLoading?: boolean
    showFootnotesInline?: boolean
    footnoteViewMode?: "off" | "inline" | "tray"
  },
) {
  const qc = new QueryClient()
  return render(
    // AQU-646 stage 4c: the synth badge's recovery action navigates to voice
    // setup, so it calls `useNavigate()` and cannot mount outside a router.
    // Harmless for every case that never renders the badge.
    <MemoryRouter>
    <QueryClientProvider client={qc}>
      <EditorActionsProvider value={actions}>
        <EditorTable
          project={project}
          cellStore={options?.cellStore ?? makeStore("cell-1")}
          username="tester"
          isCompletionConfigured={options?.isCompletionConfigured ?? false}
          isCompletionAvailable={options?.isCompletionAvailable ?? false}
          completing={completing}
          examples={new Map()}
          errors={new Map()}
          previews={new Map()}
          onCompleteSingle={() => {}}
          onCompleteBatch={() => {}}
          onAlignStyles={options?.onAlignStyles}
          onOptimisticEdit={options?.onOptimisticEdit}
          audioOnlyLane={options?.audioOnlyLane}
          languagesLoading={options?.languagesLoading}
          showFootnotesInline={options?.showFootnotesInline}
          footnoteViewMode={options?.footnoteViewMode}
          healthMap={new Map()}
          lineNumbersEnabled={false}
          cellLabelsEnabled={false}
          sourceTextDirection="ltr"
          targetTextDirection="ltr"
        />
      </EditorActionsProvider>
    </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe("EditorTable — EditorActionsContext wiring", () => {
  afterEach(() => {
    localStorage.clear()
  })

  /**
   * AQU-200: the rail keeps only AI-generate (and, since AQU-2287, record) as
   * direct buttons; comments, history, play, TTS and footnote live behind a
   * single `⋯`.
   * These tests are about the WIRING of those actions, not their placement, so
   * they open the overflow first and assert the same behaviour as before.
   * The popup portals to the document body, so query it off `screen`, not the
   * row — at most one row's overflow is ever open.
   */
  async function openRailOverflow(row?: HTMLElement) {
    const scope = row ? within(row) : screen
    fireEvent.click(await scope.findByRole("button", { name: /^More actions · Translation for/ }))
  }

  // ── AQU-200 regression guard ───────────────────────────────────────────────
  //
  // The rail grew to six-plus buttons plus a chevron and read as noise. The
  // rule that keeps it calm: only AI-generate and record stay direct buttons
  // (the row's other always-visible action, validate, lives in the left
  // gutter), and everything else is reachable through exactly ONE `⋯`. A
  // future feature that wants a rail button has to earn a direct slot or go in
  // the overflow — this test is what says so.
  it("AQU-200: a focused row shows the AI-generate group, record and one ⋯ — no button per action", async () => {
    renderTable({ onOpenComments: vi.fn(), onOpenHistory: vi.fn(), onOpenRecording: vi.fn() })

    const row = (await screen.findByText("bonjour")).closest("[data-grid-row]") as HTMLElement
    const rail = row.querySelector('[data-slot="cell-action-rail"]') as HTMLElement
    expect(rail).not.toBeNull()

    const directLabels = within(rail)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? "")

    // ONE overflow trigger for the whole rail — not one per action group.
    const overflowIndex = directLabels.findIndex((l) => l.startsWith("More actions · Translation for"))
    expect(directLabels.filter((l) => l.startsWith("More actions · Translation for"))).toHaveLength(1)

    // AQU-2287: record is a direct button, after the AI group and right before
    // the `⋯`. The mic renders under its denied label in this fixture (no
    // getUserMedia in happy-dom) — same button, same slot, just a different
    // tooltip.
    const MIC = "Microphone access blocked — click for help"
    expect(directLabels.indexOf(MIC)).toBeGreaterThan(0)
    expect(directLabels.indexOf(MIC)).toBe(overflowIndex - 1)

    // The lower-frequency actions are NOT direct buttons. This is the half
    // that regresses if someone promotes "just one" more onto the rail.
    const collapsed = ["Add comment", "Edit history", "Upload audio file", "Add footnote"]
    for (const label of collapsed) {
      expect(directLabels).not.toContain(label)
    }

    // What's left is the AI-generate group (sparkle + regenerate), record and
    // the two pieces of rail chrome — five at the absolute most, against the
    // nine-odd buttons this rail used to grow to.
    expect(directLabels.length).toBeLessThanOrEqual(5)
    expect(directLabels).toContain("Open cell details")

    // …and every collapsed action that this row's gates allow is still
    // reachable, through that one ⋯ — which no longer carries a second mic.
    await openRailOverflow(rail)
    for (const label of ["Add comment", "Edit history"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument()
    }
    const mics = screen.getAllByRole("button", { name: MIC })
    expect(mics).toHaveLength(1)
    expect(rail).toContainElement(mics[0])
  })

  it("AQU-2287: an audio-only lane's rail has record as its only direct action", async () => {
    renderTable({ onOpenRecording: vi.fn() }, new Map(), { audioOnlyLane: true })

    const row = (await screen.findByText("bonjour")).closest("[data-grid-row]") as HTMLElement
    const rail = row.querySelector('[data-slot="cell-action-rail"]') as HTMLElement
    const directLabels = within(rail)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? "")

    expect(directLabels).toEqual([
      "Microphone access blocked — click for help",
      expect.stringMatching(/^More actions · Translation for/),
      "Open cell details",
    ])
  })

  it("AQU-2287: a row the user can't edit has no record button, in the rail or the ⋯", async () => {
    // Lanes still loading is the cheapest read-only row this harness can make:
    // it drops edit rights the same way a Viewer role or a frozen lane does.
    renderTable({ onOpenRecording: vi.fn() }, new Map(), { languagesLoading: true })

    const row = (await screen.findByText("bonjour")).closest("[data-grid-row]") as HTMLElement
    await openRailOverflow(row)
    expect(screen.queryByRole("button", { name: /Microphone access blocked|Record audio|Recording unavailable/ }))
      .not.toBeInTheDocument()
  })

  // ── AQU-2173 regression guard ──────────────────────────────────────────────
  //
  // The rail is chrome. Every footnote action lives behind the `⋯` (AQU-200),
  // so if pressing `⋯` lets the browser move focus off the cell editor, the
  // text selection — and with it the footnote's anchor — is gone before the
  // menu even paints: the marker lands at the end of the cell with nothing
  // prefilled. Cancelling the mouse-down is what keeps the caret where it is.
  it("AQU-2173: pressing ⋯ cancels its mouse-down so the cell keeps the caret", async () => {
    renderTable({ onOpenComments: vi.fn() })

    const row = (await screen.findByText("bonjour")).closest("[data-grid-row]") as HTMLElement
    const trigger = within(row).getByRole("button", { name: /^More actions · Translation for/ })

    // fireEvent returns false when a cancelable event was preventDefault()ed.
    expect(fireEvent.mouseDown(trigger)).toBe(false)

    // …and the menu still opens on the click that follows.
    fireEvent.click(trigger)
    expect(await screen.findByRole("button", { name: "Add comment" })).toBeInTheDocument()
  })

  // The other half of AQU-2173: because the caret stays in the cell, an Escape
  // aimed at the open menu starts inside the editor. The row has to swallow it
  // there, or the editor's own Escape (AQU-297 — commit and exit to the grid)
  // would fire on the way out and take the caret with it.
  it("AQU-2173: the open ⋯ menu leaves the caret in the cell, and Escape closes only the menu", async () => {
    renderTable({ onOpenComments: vi.fn() })

    // Click into the cell so the editor is mounted and holds the caret — the
    // state this guard is about.
    fireEvent.click(await screen.findByText("bonjour"))
    await waitFor(() => {
      expect(document.querySelector(".ProseMirror")).not.toBeNull()
    })
    const editorSurface = document.querySelector(".ProseMirror") as HTMLElement
    fireEvent.focus(editorSurface)
    const row = editorSurface.closest("[data-grid-row]") as HTMLElement

    // A pointer open, not a bare click: base-ui reads the interaction type to
    // decide whether to pull focus into the popup, and only a keyboard open
    // should (otherwise the menu is unreachable from the `⋯`).
    const trigger = within(row).getByRole("button", { name: /^More actions · Translation for/ })
    fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 })
    fireEvent.mouseDown(trigger, { button: 0 })
    fireEvent.pointerUp(trigger, { pointerType: "mouse", button: 0 })
    fireEvent.mouseUp(trigger, { button: 0 })
    fireEvent.click(trigger, { detail: 1 })
    expect(await screen.findByRole("button", { name: "Add comment" })).toBeInTheDocument()

    // The menu is open and the cell still has the caret — the selection the
    // menu's actions act on is still there to act on.
    expect(document.activeElement).toBe(editorSurface)

    fireEvent.keyDown(editorSurface, { key: "Escape" })

    // Escape closed the menu…
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Add comment" })).not.toBeInTheDocument()
    })
    // …and did nothing else. Let it through to the editor and ProseMirror's own
    // handler blurs it and hands focus back to the grid row (AQU-297), losing
    // the caret with it.
    expect(document.activeElement).toBe(editorSurface)
  })

  // ── AQU-2206 regression guard ──────────────────────────────────────────────
  //
  // AQU-2173 fixed the anchor CAPTURE; the insertion still ignored it. The Add
  // Footnote dialog's autofocused text field pulls focus out of the cell, the
  // editor's blur deactivates the row, and the live editor is gone by the time
  // Add runs — so the row commits the stored text itself. That path appended the
  // marker, which put every footnote at the end of the cell however good the
  // anchor was, and made the dialog's Target preview a lie. This drives the real
  // path: select a word, open the `⋯`, add the note, and read the committed text.
  it("AQU-2206: a footnote added over a selection commits the marker at the anchor, not the end of the cell", async () => {
    const onOptimisticEdit = vi.fn()
    renderTable({ onOpenComments: vi.fn() }, new Map(), {
      cellStore: makeStore("cell-1"),
      onOptimisticEdit,
    })

    // Click into the cell so the editor mounts and can hold a selection.
    fireEvent.click(await screen.findByText("bonjour"))
    await waitFor(() => {
      expect(document.querySelector(".ProseMirror")).not.toBeNull()
    })
    const surface = document.querySelector(".ProseMirror") as HTMLElement & { editor?: Editor }
    const editor = surface.editor!
    act(() => {
      fireEvent.focus(surface)
      // "bon|jour|" — a phrase that is NOT at the end of the cell, which is the
      // whole point: appending and splicing differ only for such a phrase.
      editor.commands.insertContent(" le monde")
      editor.commands.setTextSelection({ from: 1, to: 1 + "bonjour".length })
    })

    // Open the `⋯` the way a pointer does. base-ui reads the interaction type
    // to decide whether to pull focus into the popup, and a focus pull here
    // deactivates the cell before the rail can read its anchor (AQU-2173).
    const row = surface.closest("[data-grid-row]") as HTMLElement
    const trigger = within(row).getByRole("button", { name: /^More actions · Translation for/ })
    fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 })
    fireEvent.mouseDown(trigger, { button: 0 })
    fireEvent.pointerUp(trigger, { pointerType: "mouse", button: 0 })
    fireEvent.mouseUp(trigger, { button: 0 })
    fireEvent.click(trigger, { detail: 1 })
    const addFootnote = await screen.findByRole("button", { name: "Add footnote" })
    // The cell is still live, so there is an anchor left to capture.
    expect(document.querySelector(".ProseMirror")).not.toBeNull()
    // The rail captures the anchor on mouse-DOWN, before focus can move.
    fireEvent.mouseDown(addFootnote)
    fireEvent.click(addFootnote)

    // What the dialog's autofocused field does to the cell: focus leaves the
    // editor, the row deactivates, and the live editor unmounts.
    act(() => { fireEvent.blur(surface) })

    const noteField = await screen.findByRole("textbox", { name: "Footnote text" })
    fireEvent.change(noteField, { target: { value: "bonjour: a greeting" } })
    fireEvent.click(screen.getByRole("button", { name: "Add footnote" }))

    await waitFor(() => {
      expect(onOptimisticEdit).toHaveBeenCalled()
    })
    const committed = onOptimisticEdit.mock.calls.at(-1)![1].value as string
    // The marker sits where the preview promised — right after the anchored
    // phrase — and the rest of the cell still follows it.
    expect(committed).toMatch(/^bonjour\\f [^]*?\\f\* le monde$/)
    expect(committed.endsWith(" le monde")).toBe(true)
    expect(committed).toContain("a greeting")
  })

  it("AQU-3004: adding a second lettered footnote in a later verse continues with c instead of resetting to 1 or skipping to d", async () => {
    const store = new CellStore()
    store.setRuntime({
      projectId: project.id,
      fileId: "file-1",
      username: "tester",
      requiredValidations: 1,
      auditStats: new Map(),
    })
    const v1 = makeRows("cell-1").map((row) =>
      row.side === "target" ? { ...row, value: "premier\\f a \\fr 1:1 \\ft note a\\f*" } : row,
    )
    const v2 = makeRows("cell-2").map((row) => ({
      ...row,
      canonicalRef: "GEN 1:2",
      value: row.side === "target" ? "deuxieme\\f b \\fr 1:2 \\ft note b\\f*" : "second",
    }))
    store.replaceRows([...v1, ...v2], { full: true, maxServerSeq: 1 })

    const onOptimisticEdit = vi.fn()
    renderTable({ onOpenComments: vi.fn() }, new Map(), {
      cellStore: store,
      onOptimisticEdit,
    })

    await screen.findByText("deuxieme")
    const rows = document.querySelectorAll("[data-grid-row]")
    const row2 = rows[1] as HTMLElement
    const trigger = within(row2).getByRole("button", { name: /^More actions · Translation for/ })
    fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 })
    fireEvent.mouseDown(trigger, { button: 0 })
    fireEvent.pointerUp(trigger, { pointerType: "mouse", button: 0 })
    fireEvent.mouseUp(trigger, { button: 0 })
    fireEvent.click(trigger, { detail: 1 })

    const addFootnoteMenu = await screen.findByRole("button", { name: "Add footnote" })
    fireEvent.mouseDown(addFootnoteMenu)
    fireEvent.click(addFootnoteMenu)

    const letteredOption = await screen.findByRole("button", { name: /Lettering/i })
    expect(letteredOption).toHaveAttribute("aria-pressed", "true")
    expect(letteredOption).toHaveTextContent(/^c/)

    const noteField = screen.getByRole("textbox", { name: "Footnote text" })
    fireEvent.change(noteField, { target: { value: "note c" } })
    fireEvent.click(screen.getByRole("button", { name: "Add footnote" }))

    await waitFor(() => {
      expect(onOptimisticEdit).toHaveBeenCalled()
    })
    const committed = onOptimisticEdit.mock.calls.at(-1)![1].value as string
    expect(committed).toContain("\\f c ")
    expect(committed).toContain("\\ft note c\\f*")
  })

  it("AQU-3004: opening Add Footnote in a new chapter resets letter to a while preserving Lettered style (fresh session & persisted preference)", async () => {
    const store = new CellStore()
    store.setRuntime({
      projectId: project.id,
      fileId: "file-1",
      username: "tester",
      requiredValidations: 1,
      auditStats: new Map(),
    })
    const ch1v1 = makeRows("cell-1").map((row) =>
      row.side === "target" ? { ...row, value: "premier\\f a \\fr 1:1 \\ft note a\\f*" } : row,
    )
    const ch2v1 = makeRows("cell-2").map((row) => ({
      ...row,
      canonicalRef: "GEN 2:1",
      anchorCellId: "cell-1",
      value: row.side === "target" ? "chapitre deux" : "chapter two",
    }))
    store.replaceRows([...ch1v1, ...ch2v1], { full: true, maxServerSeq: 1 })

    const onOptimisticEdit = vi.fn((cellId: string, patch: { value: string; valueHtml?: string }) => {
      store.applyOptimisticTargetEdit(cellId, patch)
    })
    renderTable({ onOpenComments: vi.fn() }, new Map(), {
      cellStore: store,
      onOptimisticEdit,
    })

    await screen.findByText("chapitre deux")
    const rows = document.querySelectorAll("[data-grid-row]")
    const row2 = rows[1] as HTMLElement
    const openDialogForRow = async (row: HTMLElement) => {
      const trigger = within(row).getByRole("button", { name: /^More actions · Translation for/ })
      fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 })
      fireEvent.mouseDown(trigger, { button: 0 })
      fireEvent.pointerUp(trigger, { pointerType: "mouse", button: 0 })
      fireEvent.mouseUp(trigger, { button: 0 })
      fireEvent.click(trigger, { detail: 1 })
      const addFootnoteMenu = await screen.findByRole("button", { name: "Add footnote" })
      fireEvent.mouseDown(addFootnoteMenu)
      fireEvent.click(addFootnoteMenu)
    }

    // Fresh session (empty localStorage): chapter 2 defaults to Lettered ("a") from chapter 1's lettered footnote.
    await openDialogForRow(row2)
    const letteredOption = await screen.findByRole("button", { name: /Lettering/i })
    expect(letteredOption).toHaveAttribute("aria-pressed", "true")
    expect(letteredOption).toHaveTextContent(/^a/)

    fireEvent.change(screen.getByRole("textbox", { name: "Footnote text" }), { target: { value: "ch2 note a" } })
    fireEvent.click(screen.getByRole("button", { name: "Add footnote" }))

    await waitFor(() => {
      expect(onOptimisticEdit).toHaveBeenCalledTimes(1)
    })
    expect(onOptimisticEdit.mock.calls[0][1].value).toContain("\\f a ")
    expect(localStorage.getItem(`aquilla:footnoteMarkerStyle:${project.id}`)).toBe("lettered")

    // Explicitly switching to Numbering persists that preference on subsequent opens.
    await openDialogForRow(row2)
    const numberedOption = await screen.findByRole("button", { name: /Numbering/i })
    fireEvent.click(numberedOption)
    expect(numberedOption).toHaveAttribute("aria-pressed", "true")
    fireEvent.change(screen.getByRole("textbox", { name: "Footnote text" }), { target: { value: "explicit num" } })
    fireEvent.click(screen.getByRole("button", { name: "Add footnote" }))

    await waitFor(() => {
      expect(onOptimisticEdit).toHaveBeenCalledTimes(2)
    })
    expect(onOptimisticEdit.mock.calls[1][1].value).toContain("\\f + ")
    expect(localStorage.getItem(`aquilla:footnoteMarkerStyle:${project.id}`)).toBe("numbered")

    await openDialogForRow(row2)
    expect(await screen.findByRole("button", { name: /Numbering/i })).toHaveAttribute("aria-pressed", "true")
  })

  it("AQU-3004: creating a target footnote from a lettered source footnote defaults to Lettered with the next chapter letter", async () => {
    const store = new CellStore()
    store.setRuntime({
      projectId: project.id,
      fileId: "file-1",
      username: "tester",
      requiredValidations: 1,
      auditStats: new Map(),
    })
    const v1 = makeRows("cell-1").map((row) =>
      row.side === "target" ? { ...row, value: "premier\\f a \\fr 1:1 \\ft note a\\f*" } : row,
    )
    const v2 = makeRows("cell-2").map((row) => ({
      ...row,
      canonicalRef: "GEN 1:2",
      anchorCellId: "cell-1",
      value: row.side === "source"
        ? "second\\f b \\fr 1:2 \\ft source note b\\f*"
        : "deuxieme",
    }))
    store.replaceRows([...v1, ...v2], { full: true, maxServerSeq: 1 })
    // Even if the saved preference is numbered, copying a lettered source footnote defaults to Lettered.
    localStorage.setItem(`aquilla:footnoteMarkerStyle:${project.id}`, "numbered")

    renderTable({ onOpenComments: vi.fn() }, new Map(), {
      cellStore: store,
      showFootnotesInline: true,
      footnoteViewMode: "inline",
    })

    const addTargetButton = await screen.findByRole("button", { name: "Add target footnote" })
    fireEvent.click(addTargetButton)

    const letteredOption = await screen.findByRole("button", { name: /Lettering/i })
    expect(letteredOption).toHaveAttribute("aria-pressed", "true")
    expect(letteredOption).toHaveTextContent(/^b/)
  })

  it("clicking the row's comment affordance calls the context's onOpenComments with the cell id", async () => {
    const onOpenComments = vi.fn()
    renderTable({ onOpenComments })

    await openRailOverflow()
    const button = await screen.findByRole("button", { name: "Add comment" })
    fireEvent.click(button)

    expect(onOpenComments).toHaveBeenCalledTimes(1)
    expect(onOpenComments).toHaveBeenCalledWith("cell-1")
  })

  it("does not render the comment affordance when onOpenComments is absent from context", async () => {
    renderTable({})

    // Open the overflow first, or this would pass merely because the action is
    // collapsed — the assertion is about the context gate, not the `⋯`.
    await screen.findByText("bonjour")
    await openRailOverflow()
    expect(screen.queryByRole("button", { name: "Add comment" })).not.toBeInTheDocument()
  })

  it("clicking the row's history affordance calls the context's onOpenHistory with the cell id", async () => {
    const onOpenHistory = vi.fn()
    renderTable({ onOpenHistory })

    await openRailOverflow()
    const button = await screen.findByRole("button", { name: "Edit history" })
    fireEvent.click(button)

    expect(onOpenHistory).toHaveBeenCalledTimes(1)
    expect(onOpenHistory).toHaveBeenCalledWith("cell-1")
  })

  it("does not render the history affordance when onOpenHistory is absent from context", async () => {
    renderTable({})

    // Open the overflow first, or this would pass merely because the action is
    // collapsed — the assertion is about the context gate, not the `⋯`.
    await screen.findByText("bonjour")
    await openRailOverflow()
    expect(screen.queryByRole("button", { name: "Edit history" })).not.toBeInTheDocument()
  })

  it("shows a Saved confirmation after a single-cell AI generate/Replace resolves (AQU-618)", async () => {
    // AQU-670: `true` = the draft committed; "Saved" is now gated on that signal.
    const onCompleteSingle = vi.fn().mockResolvedValue(true)
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <EditorActionsProvider value={{}}>
          <EditorTable
            project={project}
            cellStore={makeEmptyTargetStore("cell-1")}
            username="tester"
            isCompletionConfigured={true}
            isCompletionAvailable={true}
            completing={new Map()}
            examples={new Map()}
            errors={new Map()}
            previews={new Map()}
            onCompleteSingle={onCompleteSingle}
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

    const sparkle = await screen.findByRole("button", { name: "Translate with AI" })
    fireEvent.click(sparkle)

    // Empty target → no overwrite dialog; onCompleteSingle runs directly.
    expect(onCompleteSingle).toHaveBeenCalledTimes(1)
    expect(onCompleteSingle).toHaveBeenCalledWith(expect.objectContaining({ id: "cell-1" }))
    // The "Saved" confirmation appears only AFTER the completion promise
    // resolves — proving the flow returns the user to the cell with a signal
    // that the change landed (the strand-after-Replace bug this fixes).
    expect(await screen.findByText("Saved")).toBeInTheDocument()
  })

  it("does not steal focus back when another cell is activated before AI save resolves (AQU-618)", async () => {
    let resolveCompletion!: (saved: boolean) => void
    const onCompleteSingle = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveCompletion = resolve
    }))
    const qc = new QueryClient()
    const { container } = render(
      <QueryClientProvider client={qc}>
        <EditorActionsProvider value={{}}>
          <EditorTable
            project={project}
            cellStore={makeTwoCellStore()}
            username="tester"
            isCompletionConfigured={true}
            isCompletionAvailable={true}
            completing={new Map()}
            examples={new Map()}
            errors={new Map()}
            previews={new Map()}
            onCompleteSingle={onCompleteSingle}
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

    const firstRow = container.querySelector<HTMLElement>('[data-cell-id="cell-1"]')
    const secondRow = container.querySelector<HTMLElement>('[data-cell-id="cell-2"]')
    expect(firstRow).not.toBeNull()
    expect(secondRow).not.toBeNull()

    fireEvent.click(within(firstRow!).getByRole("button", { name: "Translate with AI" }))
    await waitFor(() => expect(onCompleteSingle).toHaveBeenCalledTimes(1))

    const activation = secondRow!.querySelector<HTMLElement>("[data-target-read-view]")!
    expect(activation).toHaveAttribute("role", "button")
    expect(activation).toHaveAccessibleName(/Translation for .*: hello/)
    fireEvent.keyDown(activation, { key: " " })
    await waitFor(() => expect(secondRow!.querySelector(".ProseMirror")).not.toBeNull())
    expect(secondRow).toContainElement(document.activeElement as HTMLElement)

    await act(async () => resolveCompletion(true))
    expect(await screen.findByText("Saved")).toBeInTheDocument()
    expect(secondRow!.querySelector(".ProseMirror")).not.toBeNull()
    expect(firstRow!.querySelector(".ProseMirror")).toBeNull()
  })

  it("keeps AI drafting enabled for protected IDML cells", async () => {
    const onCompleteSingle = vi.fn().mockResolvedValue(true)
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <EditorActionsProvider value={{}}>
          <EditorTable
            project={project}
            cellStore={makeEmptyIdmlTargetStore("idml-cell")}
            username="tester"
            isCompletionConfigured={true}
            isCompletionAvailable={true}
            completing={new Map()}
            examples={new Map()}
            errors={new Map()}
            previews={new Map()}
            onCompleteSingle={onCompleteSingle}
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

    const sparkle = await screen.findByRole("button", { name: "Translate with AI" })
    expect(sparkle).toBeEnabled()
    fireEvent.click(sparkle)
    await waitFor(() => expect(onCompleteSingle).toHaveBeenCalledWith(
      expect.objectContaining({ id: "idml-cell" }),
    ))
  })

  // AQU-618 regression, dialog path: a NON-empty target routes the sparkle
  // through GenerateOverwriteDialog. Confirming "Replace" must also end in the
  // Saved confirmation — the AQU-591 merge rewired the dialog's onConfirm back
  // to the bare onCompleteSingle and silently dropped it (only the empty-cell
  // path above was covered, so CI stayed green).
  it("shows a Saved confirmation after confirming Replace in the overwrite dialog (AQU-618)", async () => {
    // AQU-670: `true` = the draft committed; "Saved" is now gated on that signal.
    const onCompleteSingle = vi.fn().mockResolvedValue(true)
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <EditorActionsProvider value={{}}>
          <EditorTable
            project={project}
            cellStore={makeStore("cell-1")}
            username="tester"
            isCompletionConfigured={true}
            isCompletionAvailable={true}
            completing={new Map()}
            examples={new Map()}
            errors={new Map()}
            previews={new Map()}
            onCompleteSingle={onCompleteSingle}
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

    const sparkle = await screen.findByRole("button", { name: "Translate with AI" })
    fireEvent.click(sparkle)

    // Non-empty target → the overwrite confirm dialog opens first.
    expect(onCompleteSingle).not.toHaveBeenCalled()
    const replace = await screen.findByRole("button", { name: "Replace" })
    fireEvent.click(replace)

    expect(onCompleteSingle).toHaveBeenCalledTimes(1)
    expect(onCompleteSingle).toHaveBeenCalledWith(expect.objectContaining({ id: "cell-1" }))
    expect(await screen.findByText("Saved")).toBeInTheDocument()
  })

  // AQU-670: a draft that failed to queue (completeSingle resolves `false`) must
  // NOT render the "Saved" confirmation — showing it alongside the failure error
  // gave the translator directly contradictory signals for a lost draft.
  it("does NOT show a Saved confirmation when the single-cell draft fails to queue (AQU-670)", async () => {
    const onCompleteSingle = vi.fn().mockResolvedValue(false)
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <EditorActionsProvider value={{}}>
          <EditorTable
            project={project}
            cellStore={makeEmptyTargetStore("cell-1")}
            username="tester"
            isCompletionConfigured={true}
            isCompletionAvailable={true}
            completing={new Map()}
            examples={new Map()}
            errors={new Map()}
            previews={new Map()}
            onCompleteSingle={onCompleteSingle}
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

    const sparkle = await screen.findByRole("button", { name: "Translate with AI" })
    fireEvent.click(sparkle)

    // The completion was attempted...
    await waitFor(() => expect(onCompleteSingle).toHaveBeenCalledTimes(1))
    // ...but it reported failure, so the "Saved" confirmation must never appear.
    // Give the (unwanted) async confirmation a chance to render, then assert absence.
    await Promise.resolve()
    expect(screen.queryByText("Saved")).not.toBeInTheDocument()
  })
  // AQU-590: an in-progress AI translation must be evident ON the cell, even
  // when the cell already has a translation (the sparkle regenerate/replace
  // case). Before the fix the target-column overlay was suppressed once the
  // cell had text, leaving only the easy-to-miss Queued→Synced status chip.
  it("marks the row as AI-translating while a completion is in progress, even when the cell already has text", async () => {
    renderTable({}, new Map([["cell-1", "generating"]]))

    const cellText = await screen.findByText("bonjour")
    const row = cellText.closest("[data-grid-row]")
    expect(row).not.toBeNull()
    expect(row).toHaveAttribute("data-ai-translating", "true")
    expect(row?.className).toContain("animate-pulse")
    expect(screen.getByRole("progressbar", { name: "Translating…" })).toHaveAttribute("data-pass", "1")
  })

  it("does not mark the row as AI-translating when no completion is running", async () => {
    renderTable({})

    const cellText = await screen.findByText("bonjour")
    const row = cellText.closest("[data-grid-row]")
    expect(row).not.toBeNull()
    expect(row).not.toHaveAttribute("data-ai-translating")
  })

  it("raises and unclamps the row while microphone-permission help is open", async () => {
    renderTable({ onOpenRecording: vi.fn() })

    // AQU-2287: the mic is a direct rail button — no `⋯` to open first.
    const micButton = await screen.findByRole("button", {
      name: "Microphone access blocked — click for help",
    })
    fireEvent.click(micButton)

    expect(screen.getByText("Microphone blocked")).toBeInTheDocument()
    const row = micButton.closest("[data-grid-row]")
    expect(row).toHaveClass("z-30", "overflow-visible")
  })
  // ── 2026-08-07 (wire b): a plain row click points the timeline at the cell ──

  it("a plain row click calls the context's onMediaRowActivate with the cell id", async () => {
    const onMediaRowActivate = vi.fn()
    renderTable({ onMediaRowActivate })
    const row = (await screen.findByText("bonjour")).closest("[data-grid-row]")!
    fireEvent.click(row)
    expect(onMediaRowActivate).toHaveBeenCalledWith("cell-1")
  })

  it("cmd-click is multi-select, never a timeline activate", async () => {
    const onMediaRowActivate = vi.fn()
    renderTable({ onMediaRowActivate })
    const row = (await screen.findByText("bonjour")).closest("[data-grid-row]")!
    fireEvent.click(row, { metaKey: true })
    expect(onMediaRowActivate).not.toHaveBeenCalled()
  })

  it("clicking an interactive control inside the row does not activate the timeline", async () => {
    const onMediaRowActivate = vi.fn()
    renderTable({ onOpenComments: vi.fn(), onMediaRowActivate })
    await openRailOverflow()
    const button = await screen.findByRole("button", { name: "Add comment" })
    fireEvent.click(button)
    expect(onMediaRowActivate).not.toHaveBeenCalled()
  })

  it("puts Align styles last in the overflow of a multi-run IDML cell and omits it elsewhere", async () => {
    const onAlignStyles = vi.fn().mockResolvedValue(true)
    const { unmount } = renderTable(
      { onOpenComments: vi.fn(), onOpenHistory: vi.fn() },
      new Map(),
      {
        cellStore: makeStyledIdmlStore("cell-1"),
        onAlignStyles,
        isCompletionConfigured: true,
        isCompletionAvailable: true,
      },
    )
    await openRailOverflow()
    const popup = document.querySelector('[data-slot="popover-content"]') as HTMLElement
    const names = within(popup).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent ?? "")
    expect(names.at(-1)).toBe("Align styles")
    fireEvent.click(within(popup).getByRole("button", { name: "Align styles" }))
    expect(onAlignStyles).toHaveBeenCalledTimes(1)

    unmount()
    renderTable({ onOpenComments: vi.fn(), onOpenHistory: vi.fn() })
    await openRailOverflow()
    const plainPopup = document.querySelector('[data-slot="popover-content"]') as HTMLElement
    expect(within(plainPopup).queryByRole("button", { name: "Align styles" })).toBeNull()
  })

  it("warns in the corner when a merged plain run was typed into one slot, and the warning runs Align styles", async () => {
    const source = idmlParagraph(idmlSlot(0, "Plain", "Hello ") + idmlSlot(1, "Plain", "world"))
    const target = idmlParagraph(idmlSlot(0, "Plain", "Bonjour monde") + idmlSlot(1, "Plain", ""))
    setVisibleStyleSegments(true)
    markStyleAlignDirty("cell-1", target)
    const onAlignStyles = vi.fn().mockResolvedValue(true)
    try {
      const { unmount } = renderTable(
        { onOpenComments: vi.fn() },
        new Map(),
        {
          cellStore: makePlainRunStore("cell-1", source, target),
          onAlignStyles,
          isCompletionConfigured: true,
          isCompletionAvailable: true,
        },
      )
      const warning = await screen.findByRole("button", { name: "This cell needs Align styles" })
      fireEvent.click(warning)
      expect(onAlignStyles).toHaveBeenCalledTimes(1)
      unmount()

      setVisibleStyleSegments(false)
      renderTable(
        { onOpenComments: vi.fn() },
        new Map(),
        {
          cellStore: makePlainRunStore("cell-1", source, target),
          onAlignStyles,
          isCompletionConfigured: true,
          isCompletionAvailable: true,
        },
      )
      expect(screen.queryByRole("button", { name: "This cell needs Align styles" })).toBeNull()
    } finally {
      setVisibleStyleSegments(false)
      resetVisibleStyleSegmentsCacheForTests()
      resetStyleAlignDirtyForTests()
      localStorage.clear()
    }
  })

  it("flags a re-imported cell in yellow when Align styles was left for a manual pass", async () => {
    const source = idmlParagraph(idmlSlot(0, "Plain", "Hello ") + idmlSlot(1, "Bold", "world"))
    const target = idmlParagraph(idmlSlot(0, "Plain", "Bonjour monde") + idmlSlot(1, "Bold", ""))
    markManualStyleAlign("cell-1")
    setVisibleStyleSegments(false)
    const onAlignStyles = vi.fn().mockResolvedValue(true)
    try {
      renderTable(
        { onOpenComments: vi.fn() },
        new Map(),
        {
          cellStore: makePlainRunStore("cell-1", source, target),
          onAlignStyles,
          isCompletionConfigured: true,
          isCompletionAvailable: true,
        },
      )
      const warning = await screen.findByRole("button", { name: "This cell needs Align styles" })
      fireEvent.click(warning)
      expect(onAlignStyles).toHaveBeenCalledTimes(1)
    } finally {
      resetStyleAlignDirtyForTests()
      resetVisibleStyleSegmentsCacheForTests()
    }
  })

  it("keeps an untranslated IDML cell blank and offers Pass to Style Segments once there is a preview", async () => {
    const source = idmlParagraph(idmlSlot(0, "Plain", "Hello ") + idmlSlot(1, "Bold", "world"))
    const emptyTarget = idmlParagraph(idmlSlot(0, "Plain", "") + idmlSlot(1, "Bold", ""))
    const anchorSequenceHash = createHash("sha256").update([
      "slot:0:editable:CharacterStyle/Plain",
      "slot:1:editable:CharacterStyle/Bold",
    ].join("\u0000")).digest("hex")
    setVisibleStyleSegments(true)
    const onAlignStyles = vi.fn().mockResolvedValue(true)
    try {
      const { unmount } = renderTable(
        { onOpenComments: vi.fn() },
        new Map(),
        { cellStore: makePlainRunStore("cell-1", source, emptyTarget, "", anchorSequenceHash) },
      )
      const blank = await screen.findByText("Hello", { exact: false })
      const row = blank.closest("[data-grid-row]")!
      expect(row.querySelector("[data-editor-cell-surface=\"target\"] [data-idml-slot]")).toBeNull()
      expect(screen.queryByRole("button", { name: "Pass to style segments" })).toBeNull()
      unmount()

      renderTable(
        { onOpenComments: vi.fn() },
        new Map(),
        {
          cellStore: makePlainRunStore("cell-1", source, emptyTarget, "Bonjour", anchorSequenceHash),
          onAlignStyles,
          isCompletionConfigured: true,
          isCompletionAvailable: true,
        },
      )
      const target = (await screen.findByText("Bonjour")).closest("[data-editor-cell-surface=\"target\"]")!
      expect(target.querySelector("[data-idml-slot]")).toBeNull()
      fireEvent.click(screen.getByRole("button", { name: "Pass to style segments" }))
      expect(onAlignStyles).toHaveBeenCalledWith(expect.objectContaining({ translated: "Bonjour" }))

      setVisibleStyleSegments(false)
      expect(screen.getByRole("button", { name: "Pass to style segments" })).toBeInTheDocument()
    } finally {
      setVisibleStyleSegments(false)
      resetVisibleStyleSegmentsCacheForTests()
    }
  })

  it("keeps a placed cell closed while style segments are visible", async () => {
    const source = idmlParagraph(idmlSlot(0, "Body", "Hello ") + idmlSlot(1, "Bold", "world"))
    const target = idmlParagraph(idmlSlot(0, "Body", "Bonjour ") + idmlSlot(1, "Bold", "monde"))
    const hash = createHash("sha256").update([
      "slot:0:editable:CharacterStyle/Body",
      "slot:1:editable:CharacterStyle/Bold",
    ].join("\u0000")).digest("hex")
    setVisibleStyleSegments(true)
    try {
      const { unmount } = renderTable(
        { onOpenComments: vi.fn() },
        new Map(),
        { cellStore: makePlainRunStore("cell-1", source, target, "Bonjour monde", hash) },
      )
      const surface = (await screen.findByText("monde")).closest("[data-target-read-view]") as HTMLElement
      expect(surface.hasAttribute("data-segment-edge-mode")).toBe(true)
      fireEvent.click(surface)
      expect(document.querySelector(".ProseMirror")).toBeNull()
      unmount()

      setVisibleStyleSegments(false)
      renderTable(
        { onOpenComments: vi.fn() },
        new Map(),
        { cellStore: makePlainRunStore("cell-1", source, target, "Bonjour monde", hash) },
      )
      const opened = (await screen.findByText("monde")).closest("[data-target-read-view]") as HTMLElement
      expect(opened.hasAttribute("data-segment-edge-mode")).toBe(false)
      fireEvent.click(opened)
      await waitFor(() => {
        expect(document.querySelector(".ProseMirror")).not.toBeNull()
      })
    } finally {
      setVisibleStyleSegments(false)
      resetVisibleStyleSegmentsCacheForTests()
    }
  })
})

function makePlainRunStore(
  cellId: string,
  sourceHtml: string,
  targetHtml: string,
  targetPlain = "Bonjour monde",
  anchorSequenceHash = "not-validated-here",
): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: project.id,
    fileId: "file-1",
    username: "tester",
    requiredValidations: 1,
    auditStats: new Map(),
  })
  const metadata = {
    idml: {
      version: 2,
      slotCount: 2,
      editableSlotIndexes: [0, 1],
      protectedTokenCount: 0,
      anchorSequenceHash,
    },
  }
  const rows = makeRows(cellId)
  for (const row of rows) {
    row.metadata = metadata
    if (row.side === "source") {
      row.value = "Hello world"
      row.valueHtml = sourceHtml
    } else {
      row.value = targetPlain
      row.valueHtml = targetHtml
    }
  }
  store.replaceRows(rows, { full: true, maxServerSeq: 1 })
  return store
}

function idmlParagraph(inner: string): string {
  return `<p data-idml-version="2">${inner}</p>`
}

function idmlSlot(index: number, face: string, text: string): string {
  return `<span data-idml-slot="${index}" data-idml-character-style="CharacterStyle/${face}" data-idml-protected="slot">${text}</span>`
}

// ── AQU-646 stage 4c ─────────────────────────────────────────────────────────
//
// The row's synth badge — the one carrying the popover with "Open audio setup",
// which is the richest failure surface in the app — watched the WRONG CELL on
// every file with an audio-cue sibling.
//
// Stage 3f moved the voice button beside it to the heard line that performs the
// subtitle, because that is where the audio belongs. The badge stayed on the
// row's own id, so the button wrote its failure to `synth:<cue>` while the
// badge listened on `synth:<subtitle>` and the two never met. On the dubbing
// workflow — every episode The Chosen ships — a voice failure was therefore
// invisible in the table.
describe("EditorTable — the synth badge watches where the audio lives (stage 4c)", () => {
  const CUE_ID = "cue-for-cell-1"
  afterEach(() => {
    setTtsStatus(ttsStatusKey(CUE_ID), { kind: "idle" })
    setTtsStatus(ttsStatusKey("cell-1"), { kind: "idle" })
  })

  /** The arrangement that broke: this row's audio lives on a cue in the sibling
   *  file, which is what `audioHomeFor` reports. */
  const cueHome: Partial<EditorActionsContextValue> = {
    audioHomeFor: () => [{ id: CUE_ID, fileId: "f1-cues" } as never],
    // Not under test — it is the affordance these cases wait on to know the
    // row has settled, and it only renders when its callback exists.
    onOpenComments: () => {},
  }

  it("lights up for a failure filed under the cue that performs the line", async () => {
    setTtsStatus(ttsStatusKey(CUE_ID), {
      kind: "error",
      message: "voice/tts failed (503): TTS not configured",
    })
    renderTable(cueHome)
    // Before the fix this badge never appeared, however loudly the generation
    // had failed — the failure was filed one cell away from the only thing
    // watching for it.
    expect(await screen.findByTestId("synth-status-error")).toBeInTheDocument()
  })

  // …AND STILL FOR ONE FILED UNDER THE ROW ITSELF, which is the half an
  // adversarial review caught me getting wrong. Stage 3f moved only the rail's
  // voice button to the cue; three producers still write under the row's own
  // cell — the audio lens's CellVoicePanel, a voice dropped from the dock, and
  // "Voice together" — and none of them has an error surface of its own. A
  // badge pointed only at the cue trades one blind spot for three.
  it("lights up for a failure filed under the row's own cell too", async () => {
    setTtsStatus(ttsStatusKey("cell-1"), {
      kind: "error",
      message: "voice/tts failed (503): TTS not configured",
    })
    renderTable(cueHome)
    expect(await screen.findByTestId("synth-status-error")).toBeInTheDocument()
  })

  // A run in flight outranks a stale failure on the other key — otherwise the
  // badge announces the outcome of something that is still running.
  it("shows a run in progress rather than the failure it may be replacing", async () => {
    setTtsStatus(ttsStatusKey("cell-1"), { kind: "error", message: "voice/tts failed (503): x" })
    setTtsStatus(ttsStatusKey(CUE_ID), { kind: "synthesizing" })
    renderTable(cueHome)
    expect(await screen.findByTestId("synth-status-busy")).toBeInTheDocument()
    expect(screen.queryByTestId("synth-status-error")).toBeNull()
  })

  // …and the ordinary arrangement is untouched: with no cue sibling the audio
  // home IS the row, so the badge reads exactly the key it always did.
  it("still reads the row's own cell on a file with no cues", async () => {
    setTtsStatus(ttsStatusKey("cell-1"), { kind: "error", message: "voice/tts failed (503): x" })
    renderTable({ onOpenComments: () => {} })
    expect(await screen.findByTestId("synth-status-error")).toBeInTheDocument()
  })
})
