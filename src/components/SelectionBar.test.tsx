/**
 * AQU-365 — Tests that SelectionBar (the multi-select "dynamic island")
 * hides every writing action from a viewer / any role below every action it
 * offers (translate = contributor 400, validate = reviewer 300). Copy stays:
 * it does not write. Mirrors the
 * CommentsDrawer AQU-427 role-gating test pattern.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithTooltips, expectClickNote, expectDisabledNote } from "@/test-utils/tooltip"
import { TooltipProvider } from "@/components/ui/tooltip"

/** AQU-2260 (Sam, Oct 29): a text button carries its own words, so no hover. */
async function expectNoHover(el: Element) {
  await userEvent.setup().hover(el)
  await act(() => new Promise((r) => setTimeout(r, 30)))
  expect(screen.queryByRole("tooltip")).toBeNull()
}

/** The (i) beside a button, opened on a click; returns its note's text. */
async function noteBeside(name: string, text: string | RegExp): Promise<string> {
  await expectClickNote(screen.getByRole("button", { name: `About ${name}` }), text)
  return [...document.querySelectorAll('[data-slot="popover-content"]')].map((n) => n.textContent ?? "").join(" ")
}
import { SelectionBar } from "./SelectionBar"
import { emitCellValidate, emitCellUnvalidate, emitCellAudioValidate, emitCellAudioUnvalidate } from "@/lib/sync/events-emit"
import type { ProjectRecord } from "@/lib/parsers/types"
import { CellStore } from "@/hooks/useActiveCellStore"
import type { CellData } from "@/hooks/useCells"
import type { CellRow } from "@/lib/sync/cells-read-types"
import type { CellAuditStats } from "@/hooks/useCellsAuditStats"
import { ROLE } from "@/lib/frontier/roles"
import type { MemberScope } from "@/lib/sync/member-scopes"
import * as selectionModule from "@/lib/audio/selection"
import { setProgrammeFilm, setQueueTimingMode, startQueue } from "@/lib/audio/play-queue"
import { mergeCellsWithAudio } from "@/hooks/useFileAudioAttachments"
import { resetSkipSilentLinesPrefCacheForTests, setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import type { FrontierSession } from "@/lib/frontier/types"
import { toast } from "@/components/ui/toast"
import posthog from "@/lib/posthog"
import { BATCH_VALIDATE_ATTEMPTED } from "@/lib/event-names"

// AQU-1503: posthog-js is never init'd under happy-dom, so the real module's
// `capture` is not a spyable property. Stub the app's wrapper instead — these
// tests care that the batch-validate event FIRES, which is precisely what the
// surface could not previously prove.
vi.mock("@/lib/posthog", () => ({
  default: { scope() { return { ...this, enabled: () => true } }, capture: vi.fn(), captureException: vi.fn(), opt_in_capturing: vi.fn(), opt_out_capturing: vi.fn() },
}))
import type { AudioAttachmentOut, CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { STALL_WATCHDOG_MS } from "@/test-utils/timeouts"
import { playingInSlot } from "@/lib/history/take-steps"
import * as historyModule from "@/lib/history/history"
import { lineStore, type TestLine, LINE_WORDS } from "@/test-utils/line-store"
import { createHealthCardNamer } from "@/lib/health/health-card-rows"

// AQU-616: mock the emit helpers so bulk validate/unvalidate clicks don't hit
// the real outbox/IDB, and so we can assert they fired alongside the new
// immediate-flush callback. Real exports are spread through for anything else.
vi.mock("@/lib/sync/events-emit", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/events-emit")>()),
  emitCellValidate: vi.fn(() => Promise.resolve("validate-event")),
  emitCellUnvalidate: vi.fn(() => Promise.resolve("unvalidate-event")),
  emitCellAudioValidate: vi.fn(() => Promise.resolve("audio-validate-event")),
  emitCellAudioUnvalidate: vi.fn(() => Promise.resolve("audio-unvalidate-event")),
}))

// AQU-2123: spy on startQueue while keeping the rest of the play queue real —
// its answer for which lines playback stops at (`linesPlaybackStopsAt`, the
// film counted since Nov 12) decides the Play-selected button's own count and
// enablement, so a blanket mock would prove nothing about which lines it found.
vi.mock("@/lib/audio/play-queue", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/audio/play-queue")>()),
  startQueue: vi.fn(),
}))
// The layout itself, watched (and kept), so a test can count how often the
// bar lays a file's lines out.
vi.mock("@/lib/timeline/programme", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/timeline/programme")>()
  return { ...actual, playedProgramme: vi.fn(actual.playedProgramme) }
})
import { playedProgramme } from "@/lib/timeline/programme"

function makeProject(roleLevel: number | null): ProjectRecord {
  const base: ProjectRecord = {
    id: "proj-1",
    name: "Test Project",
    sourceLanguage: "en",
    targetLanguage: "fr",
    createdAt: new Date().toISOString(),
    files: [],
    members: [],
  }
  if (roleLevel !== null) {
    return {
      ...base,
      syncRole: { level: roleLevel, name: "test", source: "server", fetchedAt: new Date().toISOString() },
    }
  }
  return base
}

function makeCell(over: Partial<CellData> = {}): CellData {
  return {
    id: "cell-1",
    fileId: "file-1",
    original: "Hello",
    translated: "",
    context: "GEN 1:1",
    group: "g1",
    type: "text",
    status: "unvalidated",
    validationStatus: "none",
    activeValidators: [],
    validationHistory: [],
    history: [],
    threads: [],
    ...over,
  }
}

const CELLS = [makeCell({ id: "cell-1" }), makeCell({ id: "cell-2" })]

function makeRows(cells: CellData[]): CellRow[] {
  return cells.flatMap((cell, index) => {
    const canonicalRef = cell.context || cell.group || null
    const anchorCellId = index > 0 ? cells[index - 1].id : null
    return [
      {
        cellId: cell.id,
        side: "source",
        value: cell.original,
        valueHtml: cell.originalHtml ?? null,
        type: cell.type,
        canonicalRef,
        anchorCellId,
        eventId: `${cell.id}-source`,
        sourceEventId: null,
        lastEditor: null,
        lastEditAt: 1,
        validated: false,
        wordCount: cell.original.trim().split(/\s+/).filter(Boolean).length,
      },
      {
        cellId: cell.id,
        side: "target",
        value: cell.translated,
        valueHtml: cell.translatedHtml ?? null,
        type: cell.type,
        canonicalRef,
        anchorCellId,
        eventId: `${cell.id}-target`,
        sourceEventId: `${cell.id}-source`,
        // The viewer, unless a test says otherwise. Inert while the project
        // allows self-validation (the default); AQU-1571 tests switch it off.
        lastEditor: cell.lastEditor !== undefined ? cell.lastEditor : "alice",
        lastEditAt: 2,
        validated: false,
        aiDrafted: cell.aiDrafted ?? false,
        wordCount: cell.translated.trim().split(/\s+/).filter(Boolean).length,
      },
    ]
  })
}

// activeValidators reach the store through the auditStats map, keyed by cellId
// (see CellStore.getCellView). Mirror each cell's activeValidators there so a
// makeCell({ activeValidators: [...] }) override actually surfaces on the
// rendered CellData.
function makeAuditStats(cells: CellData[]): Map<string, CellAuditStats> {
  const stats = new Map<string, CellAuditStats>()
  for (const cell of cells) {
    if (cell.activeValidators.length === 0) continue
    stats.set(cell.id, {
      cellId: cell.id,
      editCount: 1,
      contentHash: "",
      lastEditAt: 2,
      lastEditEventId: `${cell.id}-target`,
      activeValidators: cell.activeValidators,
      waivers: [],
    })
  }
  return stats
}

function makeStore(cells: CellData[]): CellStore {
  const store = new CellStore()
  store.setRuntime({
    projectId: "proj-1",
    fileId: "file-1",
    username: "alice",
    requiredValidations: 1,
    auditStats: makeAuditStats(cells),
  })
  store.replaceRows(makeRows(cells), { full: true, maxServerSeq: 1 })
  return store
}

function renderBar(
  project: ProjectRecord,
  cells: CellData[] = CELLS,
  myScopes: MemberScope[] = [],
  activeLane = "",
  extra: Partial<React.ComponentProps<typeof SelectionBar>> = {},
) {
  return renderWithTooltips(
    <SelectionBar
      project={project}
      cellStore={makeStore(cells)}
      session={null}
      username="alice"
      activeLane={activeLane}
      myScopes={myScopes}
      completeBatch={vi.fn()}
      {...extra}
    />,
  )
}

// AQU-490: the file's audio, in the shape the workspace hands down. Until
// 2026-09-21 no test here passed it at all, which is why a suite of 30 stayed
// green over a button that could never appear.
function audioMap(over: Partial<AudioAttachmentOut> = {}): Map<string, CellAudioEntry> {
  const take: AudioAttachmentOut = {
    audioId: "take-1",
    url: "frontier-audio://take-1.webm",
    slot: "recording",
    mimeType: "audio/webm",
    voiceId: null,
    referenceAudioId: null,
    durationMs: 1000,
    label: null,
    trimStartMs: null,
    trimEndMs: null,
    role: "dub",
    validatorCount: 0,
    validators: [],
    recordedBy: "bob",
    ...over,
  }
  return new Map([["cell-1", {
    attachments: { [take.audioId]: take },
    selectedBySlot: { [take.slot]: take.audioId },
    selectedAudioId: take.audioId,
    selectedGeneratedVoiceAudioId: null,
    audioTimings: {},
  }]])
}

describe("SelectionBar — viewer suppression (AQU-365)", () => {
  it("offers copy to a VIEWER (100) and hides the actions that write", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.VIEWER), [
      makeCell({ id: "cell-1", original: "Hello", translated: "Bonjour" }),
      makeCell({ id: "cell-2", original: "World", translated: "" }),
    ])
    expect(screen.getByRole("toolbar", { name: "Selection actions" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Copy source" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Copy target" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: /^Validate text/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^Translate/i })).not.toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it("offers copy for a low unknown role (50) and hides the actions that write", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(makeProject(50), [makeCell({ id: "cell-1", original: "Hello", translated: "Bonjour" })])
    expect(screen.getByRole("button", { name: "Copy source" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: /^Validate text/i })).not.toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it("renders the toolbar for REVIEWER (300) with a selection (can validate, not translate)", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.REVIEWER))
    expect(screen.getByRole("toolbar", { name: "Selection actions" })).toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it("renders the toolbar for CONTRIBUTOR (400) with a selection", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR))
    expect(screen.getByRole("toolbar", { name: "Selection actions" })).toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it("fails open (renders) for a local project with no syncRole", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(null))
    expect(screen.getByRole("toolbar", { name: "Selection actions" })).toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it("floats above the playback bar by its measured height, so Play/Pause stays reachable (question 123)", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR))
    const bar = screen.getByRole("toolbar", { name: "Selection actions" })
    // Its bottom offset is today's 1rem plus the room the playback bar
    // publishes (usePlaybackBarClearance); with no playback bar, just 1rem.
    expect(bar.className).toContain("bottom-[calc(var(--playback-bar-clearance,0px)_+_1rem)]")
    expect(bar.className).not.toMatch(/(^|\s)bottom-4(\s|$)/)
    vi.restoreAllMocks()
  })

  it("renders nothing when there is no selection, regardless of role", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set())
    const { container } = renderBar(makeProject(ROLE.CONTRIBUTOR))
    expect(container.firstChild).toBeNull()
    vi.restoreAllMocks()
  })
})

describe("SelectionBar — copy the selection", () => {
  const write = vi.fn().mockResolvedValue(undefined)
  const writeText = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    write.mockClear()
    writeText.mockClear()
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write, writeText },
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function pastedPlain(): Promise<string> {
    await waitFor(() => {
      expect(write.mock.calls.length + writeText.mock.calls.length).toBeGreaterThan(0)
    })
    if (writeText.mock.calls.length > 0) return String(writeText.mock.calls.at(-1)?.[0])
    const item = write.mock.calls.at(-1)?.[0]?.[0] as ClipboardItem
    return (await item.getType("text/plain")).text()
  }

  it("copies source text in table order, one verse per line, naming each chapter", async () => {
    // Selected out of reading order. The paste follows the table.
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-b", "cell-a", "cell-c"]))
    const cells = [
      makeCell({ id: "cell-a", context: "GEN 1:1", original: "In the beginning", translated: "Au commencement" }),
      makeCell({ id: "cell-b", context: "GEN 1:2", original: "And the earth", translated: "La terre" }),
      makeCell({ id: "cell-c", context: "GEN 2:1", original: "Thus the heavens", translated: "Ainsi les cieux" }),
    ]
    renderBar(makeProject(ROLE.CONTRIBUTOR), cells)

    fireEvent.click(screen.getByRole("button", { name: "Copy source" }))

    expect(await pastedPlain()).toBe(
      "Genesis 1\n1 In the beginning\n2 And the earth\nGenesis 2\n1 Thus the heavens",
    )
  })

  it("copies the target side on its own, and leaves an empty side unavailable", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), [
      makeCell({ id: "cell-1", context: "GEN 1:1", original: "In the beginning", translated: "" }),
    ])
    expect(screen.getByRole("button", { name: "Copy target" })).toBeDisabled()

    fireEvent.click(screen.getByRole("button", { name: "Copy source" }))

    expect(await pastedPlain()).toBe("1 In the beginning")
  })
})

/**
 * Bulk Validate button state + disabled tooltip. The button is enabled only for
 * cells that are eligible AND not already validated by me; when nothing is
 * validatable the tooltip must name the *actual* reason (already validated /
 * untouched AI draft / no translation) rather than always blaming AI drafts.
 */
describe("SelectionBar — bulk Validate eligibility messaging", () => {
  function validateButton() {
    return screen.getByRole("button", { name: /^Validate text cells/i })
  }

  it("enables Validate for a translated, human-touched, not-yet-validated cell", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), [makeCell({ id: "cell-1", translated: "bonjour" })])
    const btn = validateButton()
    expect(btn).toBeEnabled()
    // AQU-2260: "Validate 1 cell" only restated the button; it has no hover.
    await expectNoHover(btn)
    vi.restoreAllMocks()
  })

  it("AQU-633: disables Validate with an out-of-scope reason when the cell's file is not in the user's scope", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(
      makeProject(ROLE.CONTRIBUTOR),
      [makeCell({ id: "cell-1", fileId: "file-1", translated: "bonjour" })],
      [{ kind: "file", value: "some-other-file" }],
    )
    const btn = validateButton()
    expect(btn).toBeDisabled()
    await expectDisabledNote(btn, "Some selected cells are outside your assigned files or language lanes")
    vi.restoreAllMocks()
  })

  it("AQU-633: still enables Validate when the cell's file IS in the user's scope", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(
      makeProject(ROLE.CONTRIBUTOR),
      [makeCell({ id: "cell-1", fileId: "file-1", translated: "bonjour" })],
      [{ kind: "file", value: "file-1" }],
    )
    expect(validateButton()).toBeEnabled()
    vi.restoreAllMocks()
  })

  it("AQU-633: validates an in-scope non-default lane and carries that lane on the event", () => {
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(
      makeProject(ROLE.CONTRIBUTOR),
      [makeCell({ id: "cell-1", fileId: "file-1", translated: "bonjour" })],
      [{ kind: "lane", value: "fr" }],
      "fr",
    )

    fireEvent.click(validateButton())

    expect(emitCellValidate).toHaveBeenCalledWith(
      expect.objectContaining({ cellId: "cell-1", targetLang: "fr" }),
    )
    vi.restoreAllMocks()
  })

  it("disables with an 'already validated by you' reason when all selected are self-validated", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), [
      makeCell({ id: "cell-1", translated: "bonjour", activeValidators: ["alice"] }),
    ])
    const btn = validateButton()
    expect(btn).toBeDisabled()
    await expectDisabledNote(btn, "All selected cells are already validated by you")
    vi.restoreAllMocks()
  })

  // AQU-1703 regression guard (bounce of AQU-1503). Machine-drafted text that
  // nobody has retyped used to disable this button with "untouched AI drafts
  // require individual review". A reviewer's whole job is signing off work they
  // did not type, so the button offers all five and validates all five.
  it("offers and validates machine-drafted cells the caller never edited", async () => {
    vi.mocked(emitCellValidate).mockClear()
    const ids = ["d1", "d2", "d3", "d4", "d5"]
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(ids))
    const drafts = ids.map((id) => makeCell({ id, translated: `auto ${id}`, aiDrafted: true, lastEditor: "other" }))

    renderBar(makeProject(ROLE.CONTRIBUTOR), drafts)
    const btn = validateButton()
    expect(btn).toBeEnabled()
    expect(btn).toHaveTextContent(/Validate text cells\s*5/)
    await expectNoHover(btn)
    fireEvent.click(btn)
    expect(emitCellValidate).toHaveBeenCalledTimes(5)
    vi.restoreAllMocks()
  })

  it("keeps the already-mine guard on a machine-drafted cell", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(
      makeProject(ROLE.CONTRIBUTOR),
      [makeCell({ id: "cell-1", translated: "auto draft", aiDrafted: true, activeValidators: ["alice"] })],
    )
    const btn = validateButton()
    expect(btn).toBeDisabled()
    await expectDisabledNote(btn, "All selected cells are already validated by you")
    vi.restoreAllMocks()
  })

  it("disables with a 'need a translation' reason for an untranslated cell", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), [makeCell({ id: "cell-1", translated: "" })])
    const btn = validateButton()
    expect(btn).toBeDisabled()
    await expectDisabledNote(btn, "Selected cells need a translation first")
    vi.restoreAllMocks()
  })
})

/**
 * AQU-616 — bulk validate/unvalidate must flush the outbox immediately so the
 * confirmed/synced state lands promptly instead of waiting for the ~5s periodic
 * flusher. The SelectionBar signals this to the parent via onValidationCommitted
 * right after it enqueues its events.
 */
describe("SelectionBar — AQU-616 immediate flush on bulk validate", () => {
  function renderWithCommitted(
    onValidationCommitted: () => void,
    cells: CellData[],
    activeLane = "",
  ) {
    return render(
      <SelectionBar
        project={makeProject(ROLE.CONTRIBUTOR)}
        cellStore={makeStore(cells)}
        session={null}
        username="alice"
        activeLane={activeLane}
        myScopes={[]}
        completeBatch={vi.fn()}
        onValidationCommitted={onValidationCommitted}
      />,
    )
  }

  it("enqueues the validate AND fires onValidationCommitted so the parent flushes now", () => {
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    const onValidationCommitted = vi.fn()
    renderWithCommitted(onValidationCommitted, [makeCell({ id: "cell-1", translated: "bonjour" })])

    fireEvent.click(screen.getByRole("button", { name: /^Validate text cells/i }))

    expect(emitCellValidate).toHaveBeenCalledTimes(1)
    expect(onValidationCommitted).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
  })

  it("validates the unsent edit a line is showing, not the synced one under it", () => {
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const store = makeStore([
      makeCell({ id: "cell-1", translated: "bonjour" }),
      makeCell({ id: "cell-2", translated: "salut" }),
    ])
    store.setPendingOverlay(new Map([["cell-1", { value: "bonsoir", eventId: "queued-1" }]]))
    render(
      <SelectionBar
        project={makeProject(ROLE.CONTRIBUTOR)}
        cellStore={store}
        session={null}
        username="alice"
        activeLane=""
        myScopes={[]}
        completeBatch={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: /^Validate text cells/i }))

    expect(vi.mocked(emitCellValidate).mock.calls.map(([v]) => v.editEventId)).toEqual(["queued-1", "cell-2-target"])
    vi.restoreAllMocks()
  })

  it("fires onValidationCommitted after a bulk 'Remove my text validations'", () => {
    vi.mocked(emitCellUnvalidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    const onValidationCommitted = vi.fn()
    renderWithCommitted(
      onValidationCommitted,
      [makeCell({ id: "cell-1", translated: "bonjour", activeValidators: ["alice"] })],
      "fr",
    )

    fireEvent.click(screen.getByRole("button", { name: /Remove my text validations/i }))

    expect(emitCellUnvalidate).toHaveBeenCalledTimes(1)
    expect(emitCellUnvalidate).toHaveBeenCalledWith(
      expect.objectContaining({ cellId: "cell-1", targetLang: "fr" }),
    )
    expect(onValidationCommitted).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
  })

  it("does NOT flush when nothing was eligible (button disabled, no emit)", () => {
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    const onValidationCommitted = vi.fn()
    // Already self-validated → validatableCount 0 → Validate disabled.
    renderWithCommitted(onValidationCommitted, [
      makeCell({ id: "cell-1", translated: "bonjour", activeValidators: ["alice"] }),
    ])

    const btn = screen.getByRole("button", { name: /^Validate text cells/i })
    expect(btn).toBeDisabled()
    fireEvent.click(btn)

    expect(emitCellValidate).not.toHaveBeenCalled()
    expect(onValidationCommitted).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})

/**
 * AQU-1503 — the bulk validate must SAY what it did, including what it left
 * alone. The old loop reported exactly one class of skip ("already
 * validated"); an out-of-scope cell or an unsaved edit dropped out of the
 * count with nothing said, so a user who selected five cells and watched two
 * change had no way to learn why.
 */
describe("SelectionBar — bulk Validate reports what it skipped (AQU-1503)", () => {
  function renderFor(cells: CellData[], myScopes: MemberScope[] = []) {
    return renderBar(makeProject(ROLE.CONTRIBUTOR), cells, myScopes, "", {
      onValidationCommitted: vi.fn(),
    })
  }

  it("validates the eligible cells and names EVERY reason the rest were skipped", () => {
    vi.mocked(emitCellValidate).mockClear()
    const added = vi.spyOn(toast, "add")
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(
      new Set(["ok-1", "ok-2", "empty", "mine"]),
    )
    renderFor([
      makeCell({ id: "ok-1", translated: "bonjour" }),
      makeCell({ id: "ok-2", translated: "salut" }),
      makeCell({ id: "empty", translated: "" }),
      makeCell({ id: "mine", translated: "deja", activeValidators: ["alice"] }),
    ])

    fireEvent.click(screen.getByRole("button", { name: /^Validate text cells/i }))

    expect(emitCellValidate).toHaveBeenCalledTimes(2)
    const description = String(added.mock.calls.at(-1)?.[0].description ?? "")
    // Both classes, not just the "already validated" one the old loop named.
    expect(description).toMatch(/still needs? a translation/i)
    expect(description).toMatch(/already validated/i)
    added.mockRestore()
    vi.restoreAllMocks()
  })

  // Sam, 2026-10-03: a badge of 3 on ten selected lines explained the other
  // seven only in the toast after the click.
  // AQU-2260: behind the (i) beside the button, on a click, never a hover.
  it("says behind its (i) which lines a partial run signs off and why it leaves the rest", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(
      new Set(["ok-1", "ok-2", "mine", "empty"]),
    )
    renderFor([
      makeCell({ id: "ok-1", context: "B4", translated: "bonjour" }),
      makeCell({ id: "ok-2", context: "B5", translated: "salut" }),
      makeCell({ id: "mine", context: "B7", translated: "deja", activeValidators: ["alice"] }),
      makeCell({ id: "empty", context: "B8", translated: "" }),
    ])
    const btn = screen.getByRole("button", { name: /^Validate text cells/i })
    await expectNoHover(btn)
    const note = await noteBeside("Validate text cells", "Validate 2 of 4 selected cells: B4 and B5")
    expect(note).toMatch(/2 will be skipped — .*still needs? a translation.*already validated/i)
    vi.restoreAllMocks()
  })

  it("shortens a long list of lines", async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `ok-${i + 1}`)
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set([...ids, "mine"]))
    renderFor([
      ...ids.map((id, i) => makeCell({ id, context: `L${i + 1}`, translated: `t${i}` })),
      makeCell({ id: "mine", context: "D1", translated: "deja", activeValidators: ["alice"] }),
    ])
    await noteBeside("Validate text cells", "Validate 10 of 11 selected cells: L1, L2, L3, L4, L5, L6, L7, and 3 more")
    vi.restoreAllMocks()
  })

  it("names the lines by row number when one has no reference", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["ok-1", "ok-2", "mine"]))
    renderFor([
      makeCell({ id: "ok-1", context: "B4", translated: "bonjour" }),
      makeCell({ id: "ok-2", context: "", group: "", translated: "salut" }),
      makeCell({ id: "mine", context: "B7", translated: "deja", activeValidators: ["alice"] }),
    ])
    // …so they go by the table's # column instead: their place in the file.
    const note = await noteBeside("Validate text cells", "Validate 2 of 3 selected cells: rows 1 and 2")
    expect(note).not.toContain("B4")
    vi.restoreAllMocks()
  })

  it("says nothing extra when every selected cell was validated", () => {
    vi.mocked(emitCellValidate).mockClear()
    const added = vi.spyOn(toast, "add")
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["ok-1"]))
    renderFor([makeCell({ id: "ok-1", translated: "bonjour" })])

    fireEvent.click(screen.getByRole("button", { name: /^Validate text cells/i }))

    const call = added.mock.calls.at(-1)?.[0]
    expect(call?.type).toBe("success")
    expect(call?.description).toBeUndefined()
    added.mockRestore()
    vi.restoreAllMocks()
  })

  it("reports every attempt to PostHog with its cell count and outcome", () => {
    vi.mocked(emitCellValidate).mockClear()
    const captured = vi.mocked(posthog.capture)
    captured.mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["ok-1", "mine"]))
    renderFor([
      makeCell({ id: "ok-1", translated: "bonjour" }),
      makeCell({ id: "mine", translated: "deja", activeValidators: ["alice"] }),
    ])

    fireEvent.click(screen.getByRole("button", { name: /^Validate text cells/i }))

    // The surface used to emit NOTHING of its own, which is why the original
    // repro could only be argued from an absence of events.
    const batch = captured.mock.calls.find(([name]) => name === BATCH_VALIDATE_ATTEMPTED)
    expect(batch?.[1]).toMatchObject({
      source: "selection",
      outcome: "partial",
      validated_count: 1,
      skipped_already_mine: 1,
    })
    vi.restoreAllMocks()
  })
})

/**
 * AQU-1572 — a bulk action reports one event PER LINE, and the bar reports
 * none of its own. Every `cell validated` / `cell unvalidated` comes out of
 * the emit for that line (cell-telemetry.ts, at the emit seam; one emit is one
 * event, pinned by events-emit.telemetry.test.ts). The emits are mocked here,
 * so any capture of those names would be the bar counting a second time.
 */
describe("SelectionBar — validation telemetry (AQU-1572)", () => {
  const events = (name: string) => vi.mocked(posthog.capture).mock.calls.filter(([n]) => n === name)

  it("validates each eligible line through one emit and reports nothing itself", async () => {
    vi.mocked(posthog.capture).mockClear()
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["ok-1", "ok-2", "mine"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), [
      makeCell({ id: "ok-1", translated: "bonjour" }),
      makeCell({ id: "ok-2", translated: "salut" }),
      makeCell({ id: "mine", translated: "deja", activeValidators: ["alice"] }),
    ], [], "fr", { onValidationCommitted: vi.fn() })

    fireEvent.click(screen.getByRole("button", { name: /^Validate text cells/i }))

    expect(emitCellValidate).toHaveBeenCalledTimes(2)
    expect(vi.mocked(emitCellValidate).mock.calls.map(([input]) => [input.cellId, input.surface, input.auto]))
      .toEqual([["ok-1", "selection", undefined], ["ok-2", "selection", undefined]])
    await Promise.resolve()
    expect(events("cell validated")).toHaveLength(0)
    vi.restoreAllMocks()
  })

  it("removes each of my validations through one emit and reports nothing itself", async () => {
    vi.mocked(posthog.capture).mockClear()
    vi.mocked(emitCellUnvalidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), [
      makeCell({ id: "cell-1", translated: "bonjour", activeValidators: ["alice"] }),
    ], [], "", { onValidationCommitted: vi.fn() })

    fireEvent.click(screen.getByRole("button", { name: /Remove my text validations/i }))

    expect(emitCellUnvalidate).toHaveBeenCalledTimes(1)
    expect(emitCellUnvalidate).toHaveBeenCalledWith(expect.objectContaining({ surface: "selection" }))
    await Promise.resolve()
    expect(events("cell unvalidated")).toHaveLength(0)
    vi.restoreAllMocks()
  })

  it("votes each take through one emit and reports nothing itself", async () => {
    vi.mocked(posthog.capture).mockClear()
    vi.mocked(emitCellAudioValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: audioMap() })

    fireEvent.click(screen.getByRole("button", { name: /^validate audio/i }))

    await vi.waitFor(() => expect(emitCellAudioValidate).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
    expect(emitCellAudioValidate).toHaveBeenCalledWith(expect.objectContaining({ surface: "selection" }))
    expect(events("cell validated")).toHaveLength(0)
    vi.restoreAllMocks()
  })
})

// ---------------------------------------------------------------------------
// AQU-490 — bulk validating recordings
// ---------------------------------------------------------------------------

describe("SelectionBar — Validate recordings", () => {
  const selectBoth = () =>
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))

  it("offers the action, with a count, when the selection holds a validatable take", () => {
    selectBoth()
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: audioMap() })
    const button = screen.getByRole("button", { name: /^validate audio/i })
    expect(button).toBeEnabled()
    expect(button).toHaveTextContent("1")
    vi.restoreAllMocks()
  })

  // Sam's call, 2026-09-21: the Audio view is where recordings are worked on,
  // so this is the one validation that view offers. It used to sit inside the
  // text-only branch, which made it unreachable there.
  it("offers it in the Audio view too, where the text actions do not appear", () => {
    selectBoth()
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: audioMap(), audioMode: true })
    expect(screen.getByRole("button", { name: /^validate audio/i })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^validate$/i })).toBeNull()
    vi.restoreAllMocks()
  })

  // A FILE with no audio shows no audio buttons at all, so a text-only project
  // never grows two controls it can do nothing with. This is the only case
  // where they are absent.
  it("shows neither audio button on a file with no recordings", () => {
    selectBoth()
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: new Map() })
    expect(screen.queryByRole("button", { name: /^validate audio/i })).toBeNull()
    expect(screen.queryByRole("button", { name: /remove my audio validations/i })).toBeNull()
    vi.restoreAllMocks()
  })

  // THE REPORTED BUG. Validating everything used to make the button vanish —
  // the very click that emptied it also hid the way back. It now stays put and
  // goes dark, with its opposite lighting up (Sam, 2026-09-22).
  it("stays visible but disabled once every take already carries my vote", () => {
    selectBoth()
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", {
      audioByCellId: audioMap({ validatorCount: 1, validators: ["alice"] }),
    })
    const validate = screen.getByRole("button", { name: /^validate audio/i })
    expect(validate).toBeDisabled()
    expect(validate).not.toHaveTextContent("1")
    const remove = screen.getByRole("button", { name: /remove my audio validations/i })
    expect(remove).toBeEnabled()
    expect(remove).toHaveTextContent("1")
    vi.restoreAllMocks()
  })

  it("offers the opposite action only when I have a vote to take back", () => {
    selectBoth()
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: audioMap() })
    expect(screen.getByRole("button", { name: /remove my audio validations/i })).toBeDisabled()
    vi.restoreAllMocks()
  })

  // Somebody else's vote is not mine to withdraw.
  it("will not offer to remove a validation that is not mine", () => {
    selectBoth()
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", {
      audioByCellId: audioMap({ validatorCount: 1, validators: ["bob"] }),
    })
    expect(screen.getByRole("button", { name: /remove my audio validations/i })).toBeDisabled()
    expect(screen.getByRole("button", { name: /^validate audio/i })).toBeEnabled()
    vi.restoreAllMocks()
  })

  // Sam, 2026-09-30: in a dubbing file the selected lines' takes live on the
  // heard lines performing them, so a selection of subtitle lines found none
  // and the audio buttons never appeared.
  it("finds the takes on the heard lines performing the selected lines, once each", async () => {
    selectBoth()
    vi.mocked(emitCellAudioValidate).mockClear()
    const heard = {
      ...makeCell({ id: "cue-a" }),
      fileId: "cue-file",
      attachments: {
        "take-c": { slot: "recording", role: "dub", validatorCount: 0, validators: [], recordedBy: "bob" },
      },
      selectedAudioId: "take-c",
    } as unknown as CellData
    // One heard line performing BOTH selected lines: one take, one vote.
    const linked = new Map([
      ["cell-1", [{ cell: heard, sharedWith: 2, hasTake: true, performs: ["cell-1", "cell-2"], partOfSplit: false }]],
      ["cell-2", [{ cell: heard, sharedWith: 2, hasTake: true, performs: ["cell-1", "cell-2"], partOfSplit: false }]],
    ])
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: new Map(), linkedTakesByCell: linked })
    const button = screen.getByRole("button", { name: /^validate audio/i })
    expect(button).toHaveTextContent("1")
    fireEvent.click(button)
    await vi.waitFor(() => expect(emitCellAudioValidate).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
    expect(emitCellAudioValidate).toHaveBeenCalledWith(expect.objectContaining({
      fileId: "cue-file", cellId: "cue-a", audioId: "take-c",
    }))
    vi.restoreAllMocks()
  })

  // AQU-2733 review 5: Undo of a selection's approve (or withdrawal) of your
  // automatic vote brings it back automatic, so the step must say it was.
  it("records that your vote was automatic in the selection's history step", async () => {
    selectBoth()
    const record = vi.spyOn(historyModule, "recordGroup")
    const auto = { validatorCount: 1, validators: ["alice"], autoValidators: ["alice"], recordedBy: "alice" }
    const { unmount } = renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: audioMap(auto) })
    fireEvent.click(screen.getByRole("button", { name: /^validate audio/i }))
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
    expect(record.mock.calls[0][1]).toEqual([expect.objectContaining({
      kind: "vote.audio", data: { cellId: "cell-1", audioId: "take-1", voted: true, before: "auto" },
    })])
    unmount()
    record.mockClear()
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: audioMap(auto) })
    fireEvent.click(screen.getByRole("button", { name: /remove my audio validations/i }))
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
    expect(record.mock.calls[0][1]).toEqual([expect.objectContaining({
      kind: "vote.audio", data: { cellId: "cell-1", audioId: "take-1", voted: false, before: "auto" },
    })])
    vi.restoreAllMocks()
  })

  it("withdraws my vote and says how many it took back", async () => {
    selectBoth()
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", {
      audioByCellId: audioMap({ validatorCount: 1, validators: ["alice"] }),
    })
    fireEvent.click(screen.getByRole("button", { name: /remove my audio validations/i }))
    await vi.waitFor(() => expect(emitCellAudioUnvalidate).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
    expect(emitCellAudioUnvalidate).toHaveBeenCalledWith(expect.objectContaining({
      cellId: "cell-1", audioId: "take-1", author: "alice",
    }))
    // No lane and no target user: a recording is shared by every language, and
    // an absent target means "my own vote".
    const arg = vi.mocked(emitCellAudioUnvalidate).mock.calls[0][0] as unknown as Record<string, unknown>
    expect(arg).not.toHaveProperty("targetLang")
    expect(arg).not.toHaveProperty("targetUsername")
    vi.restoreAllMocks()
  })
})

/**
 * AQU-1459 — the selection bar's Translate must ask the SAME permission the
 * commit asks, and ask it BEFORE the model is called.
 *
 * A validator (Reviewer 300) passes the `cell.validate` check that keeps the
 * whole bar on screen, so the bar stayed up and Translate stayed live for
 * them. Clicking it called `completeBatch` — real tokens — and only then did
 * `commitCompletedCells` refuse every draft with "You do not have permission
 * to commit target cells". This suite is the guard: for a role below the
 * `target.cell.commit` floor the button is disabled, the tooltip names the
 * permission rather than a post-hoc commit failure, and `completeBatch` is
 * never called; the reviewer actions on the same bar are untouched.
 */
describe("SelectionBar — Translate is gated on target.cell.commit (AQU-1459)", () => {
  function translateButton() {
    return screen.getByRole("button", { name: /^Translate/i })
  }

  /** Untranslated cells: Translate would otherwise be enabled with a count. */
  const UNTRANSLATED = [
    makeCell({ id: "cell-1", translated: "" }),
    makeCell({ id: "cell-2", translated: "" }),
  ]

  it("disables Translate for a REVIEWER (300) who cannot commit target cells", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.REVIEWER), UNTRANSLATED)
    const btn = translateButton()
    expect(btn).toBeDisabled()
    await expectDisabledNote(btn, "You need the contributor role to draft translations")
    vi.restoreAllMocks()
  })

  it("never calls the model for a REVIEWER, even on a full 20-cell selection", () => {
    const cells = Array.from({ length: 20 }, (_, i) =>
      makeCell({ id: `cell-${i + 1}`, translated: "" }),
    )
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(
      new Set(cells.map((c) => c.id)),
    )
    const completeBatch = vi.fn()
    renderBar(makeProject(ROLE.REVIEWER), cells, [], "", { completeBatch })

    fireEvent.click(translateButton())

    expect(completeBatch).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it("leaves the reviewer's own validate actions alone", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(makeProject(ROLE.REVIEWER), [makeCell({ id: "cell-1", translated: "bonjour" })])
    expect(screen.getByRole("button", { name: /^Validate text cells/i })).toBeEnabled()
    expect(screen.getByRole("button", { name: /remove my text validations/i })).toBeDisabled()
    vi.restoreAllMocks()
  })

  it("still runs Translate for a CONTRIBUTOR (400), who can commit", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const completeBatch = vi.fn()
    renderBar(makeProject(ROLE.CONTRIBUTOR), UNTRANSLATED, [], "", { completeBatch })
    const btn = translateButton()
    expect(btn).toBeEnabled()

    fireEvent.click(btn)

    expect(completeBatch).toHaveBeenCalledTimes(1)
    expect(completeBatch.mock.calls[0][0]).toHaveLength(2)
    vi.restoreAllMocks()
  })

  it("fails open for a local project with no syncRole", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const completeBatch = vi.fn()
    renderBar(makeProject(null), UNTRANSLATED, [], "", { completeBatch })
    expect(translateButton()).toBeEnabled()

    fireEvent.click(translateButton())

    expect(completeBatch).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
  })
})

// AQU-1572: a write that never queued is not counted — the emit captures only
// after its enqueue resolves (pinned in events-emit.telemetry.test.ts). What is
// left for the bar is that the failure is logged instead of escaping as an
// unhandled rejection, since its loop does not await each write.
describe("SelectionBar — a write that never queued", () => {
  it("is logged, not left as an unhandled rejection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.mocked(emitCellValidate)
      .mockImplementationOnce(() => Promise.resolve("ok"))
      .mockImplementationOnce(() => Promise.reject(new Error("idb full")))
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["ok-1", "ok-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), [
      makeCell({ id: "ok-1", translated: "bonjour" }),
      makeCell({ id: "ok-2", translated: "salut" }),
    ], [], "", { onValidationCommitted: vi.fn() })

    fireEvent.click(screen.getByRole("button", { name: /^Validate text cells/i }))

    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("[validate] enqueue failed:", expect.any(Error)), { timeout: STALL_WATCHDOG_MS })
    warn.mockRestore()
    vi.restoreAllMocks()
  })
})

/**
 * AQU-1571 — the server refuses a text vote on the caller's own latest change
 * when the project switched "Allow self-validation" off, and any vote from a
 * reader the project's minimum role or named-validator list excludes. Both
 * used to come back as a red "failed" banner after a bulk run; the bar now
 * leaves those lines alone and says so.
 */
describe("SelectionBar — the project's text validation rules (AQU-1571)", () => {
  const strict = (level: number = ROLE.CONTRIBUTOR, over: Partial<ProjectRecord> = {}) =>
    ({ ...makeProject(level), allowSelfValidation: false, ...over })
  const validateButton = () => screen.getByRole("button", { name: /^Validate text cells/i })

  it("counts and validates only the lines somebody else changed last", () => {
    vi.mocked(emitCellValidate).mockClear()
    const added = vi.spyOn(toast, "add")
    const captured = vi.mocked(posthog.capture)
    captured.mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["theirs", "own-1", "own-2"]))
    renderBar(strict(), [
      makeCell({ id: "theirs", translated: "bonjour", lastEditor: "bob" }),
      makeCell({ id: "own-1", translated: "salut", lastEditor: "alice" }),
      makeCell({ id: "own-2", translated: "coucou", lastEditor: "alice" }),
    ], [], "", { onValidationCommitted: vi.fn() })

    expect(validateButton()).toHaveTextContent(/1$/)
    fireEvent.click(validateButton())

    expect(emitCellValidate).toHaveBeenCalledTimes(1)
    expect(emitCellValidate).toHaveBeenCalledWith(expect.objectContaining({ cellId: "theirs" }))
    const description = String(added.mock.calls.at(-1)?.[0].description ?? "")
    expect(description).toContain("2 have your latest change, so someone else must validate them")
    const batch = captured.mock.calls.find(([name]) => name === BATCH_VALIDATE_ATTEMPTED)
    expect(batch?.[1]).toMatchObject({ outcome: "partial", validated_count: 1, skipped_own_edit: 2 })
    added.mockRestore()
    vi.restoreAllMocks()
  })

  it("disables Validate with the own-change reason when every line is the reader's", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["own-1", "own-2"]))
    renderBar(strict(), [
      makeCell({ id: "own-1", translated: "salut", lastEditor: "alice" }),
      makeCell({ id: "own-2", translated: "coucou", lastEditor: "alice" }),
    ])
    expect(validateButton()).toBeDisabled()
    await expectDisabledNote(validateButton(), "You made the latest change to these cells, so someone else must validate them")
    vi.restoreAllMocks()
  })

  // A machine-drafted line the reader themselves last committed: the reason is
  // the self-validation rule, which is the one the reader can act on.
  it("names the own change for the reader's own machine-drafted line", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["own-draft"]))
    renderBar(strict(), [makeCell({ id: "own-draft", translated: "auto", aiDrafted: true, lastEditor: "alice" })])
    expect(validateButton()).toBeDisabled()
    await expectDisabledNote(validateButton(), "You made the latest change to these cells, so someone else must validate them")
    vi.restoreAllMocks()
  })

  it("validates the reader's own lines when the project allows it", () => {
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["own-1"]))
    renderBar(strict(ROLE.CONTRIBUTOR, { allowSelfValidation: true }), [
      makeCell({ id: "own-1", translated: "salut", lastEditor: "alice" }),
    ], [], "", { onValidationCommitted: vi.fn() })
    fireEvent.click(validateButton())
    expect(emitCellValidate).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
  })

  it("never treats a line with no known editor as the reader's", () => {
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["old"]))
    renderBar(strict(), [makeCell({ id: "old", translated: "salut", lastEditor: null })], [], "", {
      onValidationCommitted: vi.fn(),
    })
    fireEvent.click(validateButton())
    expect(emitCellValidate).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
  })

  it("tells a reader below the project's minimum role that their role cannot validate here", async () => {
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["theirs"]))
    renderBar(strict(ROLE.CONTRIBUTOR, { validationRoleFloor: "project_lead" }), [
      makeCell({ id: "theirs", translated: "bonjour", lastEditor: "bob" }),
    ])
    expect(validateButton()).toBeDisabled()
    await expectDisabledNote(validateButton(), "Your role cannot validate cells in this project.")
    fireEvent.click(validateButton())
    expect(emitCellValidate).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  // Their role is fine; a role change would not help, so the reason must not
  // name it.
  it("tells a reader left off the named-validator list that the project names who validates", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["theirs"]))
    renderBar(strict(ROLE.PROJECT_LEAD, { validationNamedUsers: ["bob"] }), [
      makeCell({ id: "theirs", translated: "bonjour", lastEditor: "bob" }),
    ])
    expect(validateButton()).toBeDisabled()
    await expectDisabledNote(validateButton(), "Only the people this project names can validate text.")
    vi.restoreAllMocks()
  })

  // AQU-1703: a mixed selection of the reader's own line and a colleague's
  // machine-drafted one. The colleague's line is ordinary review work, so the
  // button offers it; only the reader's own is held back. This used to refuse
  // the whole selection as "untouched AI drafts require individual review".
  it("offers another person's machine-drafted line beside the reader's own", async () => {
    vi.mocked(emitCellValidate).mockClear()
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["own-draft", "their-draft"]))
    renderBar(strict(), [
      makeCell({ id: "own-draft", translated: "auto", aiDrafted: true, lastEditor: "alice" }),
      makeCell({ id: "their-draft", translated: "auto 2", aiDrafted: true, lastEditor: "bob" }),
    ])
    const btn = validateButton()
    expect(btn).toBeEnabled()
    await noteBeside("Validate text cells", "Validate 1 of 2 selected cells")
    fireEvent.click(btn)
    expect(vi.mocked(emitCellValidate).mock.calls.map(([input]) => input.cellId)).toEqual(["their-draft"])
    vi.restoreAllMocks()
  })

  it("says only some lines are the reader's when the rest have no translation", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["own-1", "empty"]))
    renderBar(strict(), [
      makeCell({ id: "own-1", translated: "salut", lastEditor: "alice" }),
      makeCell({ id: "empty", translated: "", lastEditor: null }),
    ])
    expect(validateButton()).toBeDisabled()
    await expectDisabledNote(validateButton(), "Some selected cells have your latest change, so someone else must validate them")
    vi.restoreAllMocks()
  })
})

/**
 * "Voice together" used to fail as an unhandled rejection with nothing on
 * screen: the workspace handler rethrows and the bar only had try/finally.
 * Vitest fails the run on an unhandled rejection, so these tests passing is
 * itself the proof that the bar now catches it.
 */
describe("SelectionBar — Voice together failure", () => {
  const voiceButton = () => screen.getByRole("button", { name: /^Voice together/i })
  const translated = [
    makeCell({ id: "cell-1", translated: "bonjour" }),
    makeCell({ id: "cell-2", translated: "le monde" }),
  ]

  it("says what went wrong, reports it, and lets the reader try again", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const added = vi.spyOn(toast, "add")
    vi.mocked(posthog.captureException).mockClear()
    const failure = new Error("Request failed (503): upstream unavailable")
    const onVoiceTogether = vi.fn(() => Promise.reject(failure))
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated, [], "", { audioMode: true, onVoiceTogether })

    fireEvent.click(voiceButton())

    await vi.waitFor(() => expect(added).toHaveBeenCalledWith(expect.objectContaining({
      type: "error",
      title: "Couldn't voice these lines together",
      // The categoriser's plain words, never the raw "Request failed (503)".
      description: expect.stringMatching(/server error/i),
    })), { timeout: STALL_WATCHDOG_MS })
    expect(posthog.captureException).toHaveBeenCalledWith(failure, {
      surface: "voice-together",
      project_id: "proj-1",
    })
    // Back to idle: the button works again and a second try reaches the handler.
    await vi.waitFor(() => expect(voiceButton()).toBeEnabled(), { timeout: STALL_WATCHDOG_MS })
    fireEvent.click(voiceButton())
    await vi.waitFor(() => expect(onVoiceTogether).toHaveBeenCalledTimes(2), { timeout: STALL_WATCHDOG_MS })
    vi.restoreAllMocks()
  })

  // The pre-flight refusals in combined-voice.ts (signed out, too few lines,
  // lines too long) happen before any row shows an error badge, so this toast
  // is the only thing the reader sees. Those messages are already plain.
  it("shows a pre-flight refusal in its own words", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const added = vi.spyOn(toast, "add")
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated, [], "", {
      audioMode: true,
      onVoiceTogether: () => Promise.reject(new Error("Selected lines are too long to voice together")),
    })

    fireEvent.click(voiceButton())

    await vi.waitFor(() => expect(added).toHaveBeenCalledWith(expect.objectContaining({
      type: "error",
      title: "Couldn't voice these lines together",
      description: "Selected lines are too long to voice together",
    })), { timeout: STALL_WATCHDOG_MS })
    vi.restoreAllMocks()
  })

  // Walk 10-02: a two-line run read "This line uses Inworld TTS…", the
  // single line's badge text. The notice speaks of the lines it voiced.
  it("speaks of these lines, not one line, when a voice engine is the reason", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const added = vi.spyOn(toast, "add")
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated, [], "", {
      audioMode: true,
      onVoiceTogether: () => Promise.reject(new Error("voice/tts failed (503): TTS not configured")),
    })

    fireEvent.click(voiceButton())

    await vi.waitFor(() => expect(added).toHaveBeenCalledWith(expect.objectContaining({
      type: "error",
      title: "Couldn't voice these lines together",
      description:
        "These lines use Inworld TTS, not Gemini. Inworld TTS isn't set up on this server, so a Gemini API key will not fix it.",
    })), { timeout: STALL_WATCHDOG_MS })
    const description = (added.mock.calls.at(-1)?.[0] as { description?: string }).description ?? ""
    expect(description).not.toMatch(/this line/i)
    expect(description).not.toContain("—")
    vi.restoreAllMocks()
  })

  // A toast has no "technical detail" disclosure, so a body that points at
  // one gives way to its heading.
  it("never points a toast reader at a technical detail it does not have", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const added = vi.spyOn(toast, "add")
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated, [], "", {
      audioMode: true,
      onVoiceTogether: () => Promise.reject(new Error('Request failed (400): {"error":"bad"}')),
    })

    fireEvent.click(voiceButton())

    await vi.waitFor(() => expect(added).toHaveBeenCalledWith(expect.objectContaining({
      type: "error",
      title: "Couldn't voice these lines together",
      description: "The AI provider rejected this request",
    })), { timeout: STALL_WATCHDOG_MS })
    vi.restoreAllMocks()
  })
})

// AQU-2492 (review, Nov 9), finding 2: undoing "Voice together" gives every
// line back the voice it played before — so the lines handed to it must say
// what each one plays. Store cells carry no audio; the bar hands over the
// selection WITH its audio merged in, the way the generate dialog sees it.
describe("SelectionBar — Voice together hands over what each line plays (AQU-2492)", () => {
  it("a line's own AI voice reaches Voice together as what that line played before", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const onVoiceTogether = vi.fn(async (_cells: CellData[]) => {})
    const translated = [
      makeCell({ id: "cell-1", translated: "bonjour" }),
      makeCell({ id: "cell-2", translated: "le monde" }),
    ]
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated, [], "", {
      audioMode: true,
      onVoiceTogether,
      audioByCellId: audioMap({ audioId: "g1.webm", slot: "generatedVoice" }),
    })
    fireEvent.click(screen.getByRole("button", { name: /^Voice together/i }))
    await vi.waitFor(() => expect(onVoiceTogether).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
    const handed = onVoiceTogether.mock.calls[0]![0]
    expect(handed.map((c) => c.id)).toEqual(["cell-1", "cell-2"])
    expect(playingInSlot(handed[0], "generatedVoice")).toBe("g1.webm")
    expect(playingInSlot(handed[1], "generatedVoice")).toBeNull()
    // Still the lines' own text: the clip is made from it.
    expect(handed.map((c) => c.translated)).toEqual(["bonjour", "le monde"])
    vi.restoreAllMocks()
  })
})

// AQU-1722 — "Generate voice": the OTHER batch in the audio lens. One take per
// selected line, all in one chosen voice, as opposed to "Voice together"'s one
// shared clip. The two sit side by side, so these tests pin that both are
// offered and that this one is gated on there being something to speak.
describe("selection bar — generate voice (AQU-1722)", () => {
  const generateButton = () => screen.getByRole("button", { name: /^Generate voice/i })
  const translated = [
    makeCell({ id: "cell-1", translated: "bonjour" }),
    makeCell({ id: "cell-2", translated: "le monde" }),
  ]

  it("offers it alongside Voice together in the audio lens", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated, [], "", {
      audioMode: true,
      onVoiceTogether: vi.fn(),
    })
    expect(generateButton()).toBeEnabled()
    expect(screen.getByRole("button", { name: /^Voice together/i })).toBeTruthy()
    vi.restoreAllMocks()
  })

  it("is absent outside the audio lens", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated)
    expect(screen.queryByRole("button", { name: /^Generate voice/i })).toBeNull()
    vi.restoreAllMocks()
  })

  it("stays dark with nothing translated, and says what to do", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1"]))
    renderBar(
      makeProject(ROLE.CONTRIBUTOR),
      [makeCell({ id: "cell-1", translated: "" })],
      [],
      "",
      { audioMode: true },
    )
    expect(generateButton()).toBeDisabled()
    await expectDisabledNote(generateButton(), /Select at least one translated line/i)
    vi.restoreAllMocks()
  })

  it("opens the generate-voice dialog, which prices the batch before it runs", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated, [], "", { audioMode: true })

    fireEvent.click(generateButton())

    // "2 lines · about 3 words · about N cr" — the scope and cost up front.
    expect(await screen.findByText(/2 lines · about 3 words/i)).toBeTruthy()
    vi.restoreAllMocks()
  })
})

// AQU-2260 (Sam, Oct 29): a hover may only NAME an icon-only button. The bar's
// text buttons have none; the two voice batches, which are easy to confuse,
// say how they differ behind an (i) each.
describe("SelectionBar — no hover on text buttons (AQU-2260)", () => {
  const translated = [
    makeCell({ id: "cell-1", translated: "bonjour" }),
    makeCell({ id: "cell-2", translated: "le monde" }),
  ]

  it("Voice together and Generate voice say how they differ behind their (i)s", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), translated, [], "", { audioMode: true, onVoiceTogether: vi.fn() })
    await expectNoHover(screen.getByRole("button", { name: /^Voice together/i }))
    await expectNoHover(screen.getByRole("button", { name: /^Generate voice/i }))
    await noteBeside("Voice together", "Voice 2 lines as one clip")
    await noteBeside("Generate voice", "Generate a take for each of 2 selected lines, in one voice")
    vi.restoreAllMocks()
  })

  it("Translate, Remove my validations and Harmonize have no hover", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(
      makeProject(ROLE.PROJECT_LEAD),
      [makeCell({ id: "cell-1", translated: "bonjour", activeValidators: ["alice"] }), makeCell({ id: "cell-2", translated: "" })],
      [], "", { onHarmonize: vi.fn(), canHarmonize: true },
    )
    await expectNoHover(screen.getByRole("button", { name: /^Translate/i }))
    await expectNoHover(screen.getByRole("button", { name: /^Remove my text validations/i }))
    await expectNoHover(screen.getByTestId("selection-harmonize-btn"))
    vi.restoreAllMocks()
  })

  it("Validate audio and its opposite have no hover", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: audioMap({ validatorCount: 1, validators: ["alice"] }) })
    await expectNoHover(screen.getByRole("button", { name: /^remove my audio validations/i }))
    vi.restoreAllMocks()
  })

  it("Validate audio has no hover when it is open", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.REVIEWER), CELLS, [], "", { audioByCellId: audioMap() })
    await expectNoHover(screen.getByRole("button", { name: /^validate audio/i }))
    vi.restoreAllMocks()
  })
})

describe("SelectionBar — Play selected (AQU-2123)", () => {
  const THREE = [makeCell({ id: "cell-1" }), makeCell({ id: "cell-2" }), makeCell({ id: "cell-3" })]
  const SESSION = { jwt: "t", username: "alice", createdAt: "" } as FrontierSession

  /** `audioMap()` covers one hardcoded cell; a range needs several. */
  function audioMapFor(ids: string[]): Map<string, CellAudioEntry> {
    const one = audioMap()
    return new Map(ids.map((id) => [id, one.get("cell-1")!]))
  }

  const playButton = () => screen.getByRole("button", { name: /Play selected/ })

  beforeEach(() => { vi.mocked(startQueue).mockClear() })
  afterEach(() => { vi.restoreAllMocks() })

  it("plays the selected lines in the TABLE's order, not the order they were clicked", async () => {
    // Picked bottom-up: verse 3, then 1, then 2.
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-3", "cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audioMapFor(["cell-1", "cell-2", "cell-3"]),
    })

    await userEvent.setup().click(playButton())

    expect(startQueue).toHaveBeenCalledTimes(1)
    const [ctx, fromIndex, explicit] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-2", "cell-3"])
    expect(fromIndex).toBe(0)
    expect(explicit).toBe(true)
  })

  it("bounds the run to the selection: a snapshot context, so it cannot run on past the last line", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audioMapFor(["cell-1", "cell-2", "cell-3"]),
    })

    await userEvent.setup().click(playButton())

    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    // `snapshot` is what keeps ProjectWorkspace's ran-out listener from rolling
    // into the next chapter and keeps updateQueueCells from swapping the whole
    // file back in. Without it the run would not stop at the chosen range.
    expect(ctx.snapshot).toBe(true)
    expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-2"])
    expect(ctx.projectId).toBe("proj-1")
  })

  it("counts only the lines that have audio, but still hands the queue every selected line so a silent one is skipped mid-run", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
    // Verse 2 was never recorded.
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audioMapFor(["cell-1", "cell-3"]),
    })

    const btn = playButton()
    expect(btn).not.toBeDisabled()
    expect(btn.textContent).toContain("2")

    await userEvent.setup().click(btn)

    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-2", "cell-3"])
  })

  it("leaves a hidden line out: with \"Show hidden cells\" on, only the visible lines selected go to the queue (AQU-2503)", async () => {
    // A lead with hidden cells shown selects verses 1 to 3; verse 2 is hidden.
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
    const store = new CellStore()
    store.setRuntime({ projectId: "proj-1", fileId: "file-1", username: "alice", requiredValidations: 1, auditStats: new Map(), showHidden: true })
    store.replaceRows(
      makeRows(THREE).map((row) => (row.cellId === "cell-2" && row.side === "source" ? { ...row, hidden: true } : row)),
      { full: true, maxServerSeq: 1 },
    )
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, cellStore: store, audioByCellId: audioMapFor(["cell-1", "cell-2", "cell-3"]),
    })

    // The badge counts the lines it will sound: not the hidden one.
    expect(playButton().textContent).toContain("2")
    await userEvent.setup().click(playButton())

    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-3"])
    expect(ctx.snapshot).toBe(true)
  })

  // Sam, Nov 12 (question 44): on a file with a linked film a line nobody has
  // recorded has the film to play, so it is counted (and the run plays it:
  // play-queue.film-tail.test.ts). With no film, the count above is unchanged.
  /** A file with a linked film, following its recordings, as the workspace
   *  has it: the lines Play plays, with their audio, and the film's word. */
  function filmFile(audio: Map<string, CellAudioEntry>, endSec: number) {
    setQueueTimingMode("audioFirst")
    act(() => setProgrammeFilm({ endSec, cellIds: new Set(THREE.map((c) => c.id)) }, "file-1"))
    return mergeCellsWithAudio(THREE, audio)
  }
  afterEach(() => {
    act(() => setProgrammeFilm(null))
    setQueueTimingMode("dubbing")
  })

  // Question 151 (Sam, Nov 29): following the recordings, a line nobody has
  // recorded is counted with no film too — Play selected plays it in silence.
  it("on a file with a linked film, counts a line nobody has recorded, as it does with no film", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
    // Verse 2 was never recorded.
    const audio = audioMapFor(["cell-1", "cell-3"])
    setQueueTimingMode("audioFirst")
    const lines = mergeCellsWithAudio(THREE, audio)
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: lines,
    })
    expect(playButton().textContent).toContain("3")

    act(() => setProgrammeFilm({ endSec: 60, cellIds: new Set(THREE.map((c) => c.id)) }, "file-1"))
    expect(playButton().textContent).toContain("3")

    await userEvent.setup().click(playButton())
    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-2", "cell-3"])
  })

  // The review (Nov 12), SHOULD 1: the count is what the run plays. A line
  // laid out past the film's end has nothing to play; question 151 (Sam,
  // Nov 29): Play selected plays it in silence all the same, so it counts.
  it("\"Play selected 3\" plays 3: a line past the film's end is counted, played in silence", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
    // cell-1 recorded 1 s [0, 1); cell-2 a stand-in [1, 2.5), the film's to
    // 2 s; cell-3 a stand-in [2.5, 4), past the film's end.
    const audio = audioMapFor(["cell-1"])
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: filmFile(audio, 2),
    })
    expect(playButton().textContent).toContain("3")
  })

  it("on a file with a linked film, plays the chosen lines as a run of the file's lines, so the film follows it", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-3", "cell-1"]))
    const audio = audioMapFor(["cell-1"])
    const lines = filmFile(audio, 60)
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: lines,
    })

    await userEvent.setup().click(playButton())

    const [ctx, fromIndex, explicit] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells).toBe(lines)
    expect(ctx.snapshot).toBeUndefined()
    expect([...(ctx.only ?? [])].sort()).toEqual(["cell-1", "cell-3"])
    expect(fromIndex).toBe(0)
    expect(explicit).toBe(true)
  })

  // The check of the q44 fixes (Nov 12), SHOULD B: the film runs only when
  // every chosen line is among the lines Play plays. A selection reaching
  // past them (a book's other chapter, say) plays every chosen line, as on a
  // file with no film: its recordings back to back, the picture still. No
  // chosen line is left out of the count or the run.
  it("the film runs only when every chosen line is among the lines Play plays", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-3"]))
    const audio = audioMapFor(["cell-1", "cell-3"])
    // The chapter on the timeline holds cell-1 and cell-2; cell-3 is in another.
    const lines = filmFile(audio, 60).slice(0, 2)
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: lines,
    })
    expect(playButton().textContent).toContain("2")

    await userEvent.setup().click(playButton())

    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.snapshot).toBe(true)
    expect(ctx.only).toBeUndefined()
    expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-3"])
  })

  // Sam, Nov 27 (AQU-2798): with Split into milestones on, following the
  // recordings, the milestone is a window onto the film's clock. A run of
  // chosen lines inside it plays each line where it sits there, film or not:
  // a run of the milestone's lines, never the chosen lines laid back to back
  // from the milestone's start.
  it("inside a milestone's window, plays the chosen lines where they sit, with no film too", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-3"]))
    const audio = audioMapFor(["cell-1", "cell-3"])
    const lines = mergeCellsWithAudio(THREE, audio)
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: lines,
      programmeTracks: { layerSlots: [], layerTrackSlots: [], originSec: 750 },
    })
    expect(playButton().textContent).toContain("2")

    await userEvent.setup().click(playButton())

    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells).toBe(lines)
    expect([...(ctx.only ?? [])].sort()).toEqual(["cell-1", "cell-3"])
  })

  it("the first milestone (its window starts at 0:00) does the same", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-3"]))
    const audio = audioMapFor(["cell-1", "cell-3"])
    const lines = mergeCellsWithAudio(THREE, audio)
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: lines,
      programmeTracks: { layerSlots: [], layerTrackSlots: [], originSec: 0 },
    })
    await userEvent.setup().click(playButton())
    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells).toBe(lines)
    expect([...(ctx.only ?? [])].sort()).toEqual(["cell-1", "cell-3"])
  })

  it("a chosen line outside the milestone's lines is never dropped: they play on their own", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-3"]))
    const audio = audioMapFor(["cell-1", "cell-3"])
    const lines = mergeCellsWithAudio(THREE, audio).slice(0, 2)
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: lines,
      programmeTracks: { layerSlots: [], layerTrackSlots: [], originSec: 750 },
    })
    expect(playButton().textContent).toContain("2")
    await userEvent.setup().click(playButton())
    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.only).toBeUndefined()
    expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-3"])
  })

  // The check of the q44 fixes (Nov 12), NOTE C: where a run of chosen lines
  // starts is the queue's to say, from the order it plays them (a book's
  // sequence, a timed file's times), which neither the table's order nor the
  // list's need be. The bar hands it no start of its own.
  it("on a film file, hands the queue the run with no start of its own", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-3"]))
    const audio = audioMapFor(["cell-1", "cell-3"])
    const [one, two, three] = filmFile(audio, 60)
    const lines = [two!, three!, one!]
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: lines,
    })

    await userEvent.setup().click(playButton())

    const [ctx, fromIndex] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells).toBe(lines)
    expect([...(ctx.only ?? [])].sort()).toEqual(["cell-1", "cell-3"])
    expect(fromIndex).toBe(0)
  })

  // The check of the q44 fixes (Nov 12), SHOULD A: the count is the queue's
  // own answer, which turns on the file's timing and its added tracks. The bar
  // is handed the file's timing and tracks, as the strip is, so a change to
  // either moves the count at once. Question 151 (Sam, Nov 29): never on "Skip
  // lines with nothing to play" — Play selected plays every chosen line.
  describe("the count follows the timing, not \"Skip lines with nothing to play\" (question 151)", () => {
    beforeEach(() => {
      localStorage.removeItem("aq.skip-silent-lines.v1")
      resetSkipSilentLinesPrefCacheForTests()
    })
    afterEach(() => {
      act(() => setSkipSilentLinesPref(true))
      localStorage.removeItem("aq.skip-silent-lines.v1")
      resetSkipSilentLinesPrefCacheForTests()
    })
    const bar = (freeTiming: boolean, audio: Map<string, CellAudioEntry>) => (
      <SelectionBar
        project={makeProject(ROLE.CONTRIBUTOR)} cellStore={STORE} session={SESSION} username="alice" activeLane=""
        myScopes={[]} completeBatch={vi.fn()} audioMode audioByCellId={audio}
        playbackLines={mergeCellsWithAudio(THREE, audio)} freeTiming={freeTiming} programmeTracks={NO_TRACKS}
      />
    )
    const STORE = makeStore(THREE)
    const NO_TRACKS = { layerSlots: [], layerTrackSlots: [] }

    it("no film, following the recordings, Skip off: two unrecorded lines are two lines to play", () => {
      setSkipSilentLinesPref(false)
      vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
      renderWithTooltips(bar(true, new Map()))
      expect(playButton()).not.toBeDisabled()
      expect(playButton().textContent).toContain("2")
    })

    it("no film, following the recordings, Skip on: two unrecorded lines are still two lines to play", () => {
      vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
      renderWithTooltips(bar(true, new Map()))
      expect(playButton()).not.toBeDisabled()
      expect(playButton().textContent).toContain("2")
    })

    it("three lines chosen, one recorded: 3 to play, and turning Skip off or on again does not move it", () => {
      vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
      renderWithTooltips(bar(true, audioMapFor(["cell-1"])))
      expect(playButton().textContent).toContain("3")
      act(() => setSkipSilentLinesPref(false))
      expect(playButton().textContent).toContain("3")
      act(() => setSkipSilentLinesPref(true))
      expect(playButton().textContent).toContain("3")
    })

    it("Play selected hands the queue the file's lines to learn a silent line's pace from", async () => {
      vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-2"]))
      const audio = audioMapFor(["cell-1"])
      renderWithTooltips(bar(true, audio))
      await userEvent.setup().click(playButton())
      const [ctx] = vi.mocked(startQueue).mock.calls[0]
      expect(ctx.snapshot).toBe(true)
      expect(ctx.cells.map((c) => c.id)).toEqual(["cell-2"])
      expect(ctx.paceLines?.map((c) => c.id)).toEqual(["cell-1", "cell-2", "cell-3"])
    })

    // The review of question 151: a chosen row Play never plays (a chapter
    // heading the timeline leaves out, a subtitle row of a heard-lines file),
    // with nothing to hear, is not played in silence either.
    it("a chosen row that is not one of the lines Play plays, with nothing to hear, is left out of the run and the count", async () => {
      vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
      renderWithTooltips(
        <SelectionBar
          project={makeProject(ROLE.CONTRIBUTOR)} cellStore={STORE} session={SESSION} username="alice" activeLane=""
          myScopes={[]} completeBatch={vi.fn()} audioMode audioByCellId={new Map()}
          playbackLines={[THREE[0], THREE[2]]} freeTiming programmeTracks={NO_TRACKS}
        />,
      )
      expect(playButton().textContent).toContain("2")
      await userEvent.setup().click(playButton())
      const [ctx] = vi.mocked(startQueue).mock.calls[0]
      expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-3"])
    })

    it("…but a chosen row with audio of its own is still handed on", async () => {
      vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
      const audio = audioMapFor(["cell-2"])
      renderWithTooltips(
        <SelectionBar
          project={makeProject(ROLE.CONTRIBUTOR)} cellStore={STORE} session={SESSION} username="alice" activeLane=""
          myScopes={[]} completeBatch={vi.fn()} audioMode audioByCellId={audio}
          playbackLines={[THREE[0]]} freeTiming programmeTracks={NO_TRACKS}
        />,
      )
      await userEvent.setup().click(playButton())
      const [ctx] = vi.mocked(startQueue).mock.calls[0]
      expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-2"])
    })

    it("the file switched to follow its source with lines chosen: the count follows, 3 to 1", () => {
      vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
      const audio = audioMapFor(["cell-1"])
      const view = renderWithTooltips(bar(true, audio))
      expect(playButton().textContent).toContain("3")
      view.rerender(<TooltipProvider delay={0}>{bar(false, audio)}</TooltipProvider>)
      expect(playButton().textContent).toContain("1")
    })
  })

  // The second check of the q44 fixes (Nov 13), NOTE 2: the stops of the
  // lines Play plays are worked out only when they can be asked: a film
  // behind the lines and something chosen in the Media view. Not on every
  // file that follows its recordings, with nothing chosen, or in the Text view.
  describe("the lines Play plays are laid out only when a film covers them and something is chosen", () => {
    const MANY = Array.from({ length: 50 }, (_, i) => makeCell({ id: `m${i}` }))
    const STORE = makeStore(MANY)
    const bar = (lines: CellData[], audioMode: boolean) => (
      <TooltipProvider delay={0}>
        <SelectionBar project={makeProject(ROLE.CONTRIBUTOR)} cellStore={STORE} session={SESSION} username="alice" activeLane=""
          myScopes={[]} completeBatch={vi.fn()} audioMode={audioMode} audioByCellId={new Map()} playbackLines={lines} freeTiming />
      </TooltipProvider>
    )
    const fileLayouts = () => vi.mocked(playedProgramme).mock.calls.filter(([cells]) => cells.length === 50).length
    beforeEach(() => { vi.mocked(playedProgramme).mockClear() })

    it("no film: nothing chosen, the Text view, a selection, the lines changing: never", () => {
      const spy = vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set())
      const view = render(bar(MANY, false))
      view.rerender(bar([...MANY], false))
      spy.mockReturnValue(new Set(["m3"]))
      view.rerender(bar(MANY, true))
      spy.mockReturnValue(new Set(["m3", "m4"]))
      view.rerender(bar(MANY, true))
      expect(fileLayouts()).toBe(0)
      // And nothing chosen lays out nothing at all.
      expect(vi.mocked(playedProgramme).mock.calls.filter(([cells]) => cells.length === 0)).toHaveLength(0)
    })

    it("a film behind the lines: once when something is chosen, not again for another click", () => {
      act(() => setProgrammeFilm({ endSec: 600, cellIds: new Set(MANY.map((c) => c.id)) }, "file-1"))
      const spy = vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set())
      const view = render(bar(MANY, true))
      expect(fileLayouts()).toBe(0)
      spy.mockReturnValue(new Set(["m3"]))
      view.rerender(bar(MANY, true))
      expect(fileLayouts()).toBe(1)
      spy.mockReturnValue(new Set(["m3", "m4"]))
      view.rerender(bar(MANY, true))
      expect(fileLayouts()).toBe(1)
    })
  })

  // The second check of the q44 fixes (Nov 13), NOTE 3 (aquilla-media's
  // pick): a chosen row that is not on the timeline at all (a chapter heading
  // while "Count headings" is off, an unrecorded hidden line) cannot play
  // anyway, so it is left out of the question; it no longer takes the film
  // away from the rest of the range. The film's word names every line the
  // timeline draws, in every chapter.
  it("a chosen row that is not on the timeline at all does not take the film away from the rest", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
    const audio = audioMapFor(["cell-1", "cell-3"])
    setQueueTimingMode("audioFirst")
    // cell-2 is a heading the timeline does not draw: not among the film's
    // lines, nor the lines Play plays.
    const lines = mergeCellsWithAudio([THREE[0]!, THREE[2]!], audio)
    act(() => setProgrammeFilm({ endSec: 60, cellIds: new Set(["cell-1", "cell-3"]) }, "file-1"))
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audio, freeTiming: true, playbackLines: lines,
    })
    expect(playButton().textContent).toContain("2")

    await userEvent.setup().click(playButton())

    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.cells).toBe(lines)
    expect([...(ctx.only ?? [])].sort()).toEqual(["cell-1", "cell-3"])
  })

  it("with no film, Play selected is still a run of the chosen lines on their own", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-3"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: audioMapFor(["cell-1", "cell-3"]), freeTiming: true, playbackLines: THREE,
    })

    await userEvent.setup().click(playButton())

    const [ctx] = vi.mocked(startQueue).mock.calls[0]
    expect(ctx.snapshot).toBe(true)
    expect(ctx.only).toBeUndefined()
    expect(ctx.cells.map((c) => c.id)).toEqual(["cell-1", "cell-3"])
  })

  it("on a file with a linked film and nothing recorded, Play selected is offered for the film", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    const lines = filmFile(new Map(), 60)
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: new Map(), freeTiming: true, playbackLines: lines,
    })
    expect(playButton()).not.toBeDisabled()
    expect(playButton().textContent).toContain("2")
    act(() => setProgrammeFilm(null))
  })

  it("is disabled, and says why, when not one selected line has audio", async () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: new Map(),
    })

    await expectDisabledNote(playButton(), "None of the selected lines has audio yet")
    expect(startQueue).not.toHaveBeenCalled()
  })

  // AQU-2495 (review, Nov 9): following the recordings, a take on an added
  // track plays too, so lines recorded only on added tracks have something to
  // play. The button counted the main track's takes alone and was greyed with
  // "no audio" over lines the run would play.
  it("following the recordings, counts lines recorded only on an added track, and plays them", async () => {
    const TRACK = "trk-1"
    const trackOnly = (id: string): CellAudioEntry => {
      const take = { ...audioMap().get("cell-1")!.attachments["take-1"], audioId: `voice-${id}`, slot: TRACK }
      return { attachments: { [take.audioId]: take }, selectedBySlot: { [TRACK]: take.audioId }, selectedAudioId: null, selectedGeneratedVoiceAudioId: null, audioTimings: {} }
    }
    // The merge with the film bundle (Nov 19): the bar counts with the timing
    // and tracks it is handed (`freeTiming`, `programmeTracks`), as the
    // workspace hands them, not with what the queue was last told.
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2", "cell-3"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      audioMode: true, session: SESSION, audioByCellId: new Map([["cell-1", trackOnly("cell-1")], ["cell-2", trackOnly("cell-2")]]),
      freeTiming: true, programmeTracks: { layerSlots: [TRACK], layerTrackSlots: [] },
    })
    const btn = playButton()
    expect(btn).not.toBeDisabled()
    // Question 151: cell-3, recorded on no track, is played in silence and counted too.
    expect(btn.textContent).toContain("3")
    await userEvent.setup().click(btn)
    expect(startQueue).toHaveBeenCalledTimes(1)
  })

  // Question 59 with AQU-2579, and question 151 (Sam, Nov 29): following the
  // recordings, Play selected plays a line nobody has recorded in silence for
  // its time, whatever "Skip lines with nothing to play" says — so it is
  // enabled over such lines. Following the source the queue plays none of
  // them, so it stays greyed out there.
  it.each([
    ["Skip off, following the recordings: enabled, and plays them", false, "audioFirst", false],
    ["Skip on, following the recordings: enabled, and plays them", true, "audioFirst", false],
    ["Skip off, following the source: still greyed out", false, "dubbing", true],
    ["Skip on, following the source: still greyed out", true, "dubbing", true],
  ] as const)("no selected line recorded, %s", async (_label, skip, mode, disabled) => {
    setSkipSilentLinesPref(skip)
    setQueueTimingMode(mode)
    try {
      vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
      renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
        audioMode: true, session: SESSION, audioByCellId: new Map(), freeTiming: mode === "audioFirst",
      })
      const btn = playButton()
      expect(btn.hasAttribute("disabled")).toBe(disabled)
      if (!disabled) {
        await userEvent.setup().click(btn)
        expect(startQueue).toHaveBeenCalledTimes(1)
      }
    } finally {
      setSkipSilentLinesPref(true)
      setQueueTimingMode("dubbing")
    }
  })

  it("stays out of the text lens — a selection there offers Translate, not playback", () => {
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), THREE, [], "", {
      session: SESSION, audioByCellId: audioMapFor(["cell-1", "cell-2"]),
    })

    expect(screen.queryByRole("button", { name: /Play selected/ })).toBeNull()
  })
})

/**
 * AQU-2278 — the health card names a line exactly as the selection bar does
 * (AQU-1722's one rule), over the same real store: a split verse piece, a line
 * with only its # column, and a heading ahead of them.
 */
describe("SelectionBar — the health card names lines the same way (AQU-2278)", () => {
  async function namesInBoth(lines: TestLine[], picked: string[]) {
    const store = lineStore(lines)
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set([...picked, "untranslated"]))
    renderBar(makeProject(ROLE.CONTRIBUTOR), [], [], "", { cellStore: store, onValidationCommitted: vi.fn() })
    const name = createHealthCardNamer(store)
    const card = name(picked, undefined, LINE_WORDS)
    return { card, note: await noteBeside("Validate text cells", /Validate 2 of 3 selected cells/) }
  }

  it("by reference, a split verse piece included", async () => {
    const { card, note } = await namesInBoth([
      { id: "title", type: "heading", ref: "RUT 1:h:1" },
      { id: "v4", ref: "RUT 1:4", translated: "kwanza" },
      { id: "v5", ref: "RUT 1:5" },
      { id: "v5-b", splitFrom: "v5", translated: "pili" },
      { id: "untranslated", ref: "RUT 1:6" },
    ], ["v4", "v5-b"])
    expect(card).toEqual(["RUT 1:4", "RUT 1:5b"])
    expect(note).toContain("Validate 2 of 3 selected cells: RUT 1:4 and RUT 1:5b")
    vi.restoreAllMocks()
  })

  it("by the # column, which skips the heading", async () => {
    const { card, note } = await namesInBoth([
      { id: "title", type: "heading" },
      { id: "p1", translated: "kwanza" },
      { id: "p2", translated: "pili" },
      { id: "untranslated" },
    ], ["p1", "p2"])
    expect(card).toEqual(["row 1", "row 2"])
    expect(note).toContain("Validate 2 of 3 selected cells: rows 1 and 2")
    vi.restoreAllMocks()
  })
})

/**
 * Question 130 (Sam, Nov 27): the bar was ~920 px wide and never wrapped, so
 * an upright iPad (820 px) cut off both ends and a phone (390 px) showed only
 * its middle. Now it measures itself against the window and moves what does
 * not fit, from the end, into a More menu; the count, Play selected and Clear
 * never move. happy-dom lays nothing out, so each part's width is given here.
 */
describe("SelectionBar — narrow windows keep every action reachable (question 130)", () => {
  const SESSION = { jwt: "t", username: "alice", createdAt: "" } as FrontierSession
  const WIDTHS: Record<string, number> = { count: 80, divider: 2, more: 70, clear: 28 }
  let viewport = 1440

  function setViewport(width: number) {
    viewport = width
    window.dispatchEvent(new Event("resize"))
  }

  beforeEach(() => {
    viewport = 1440
    vi.mocked(emitCellAudioValidate).mockClear()
    vi.spyOn(document.documentElement, "clientWidth", "get").mockImplementation(() => viewport)
    const real = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const part = this instanceof HTMLElement ? this.dataset.barPart : undefined
      if (!part) return real.call(this)
      const width = part === "item" ? ((this as HTMLElement).dataset.barItem === "play-selected" ? 130 : 120) : WIDTHS[part] ?? 0
      return { x: 0, y: 0, top: 0, left: 0, bottom: 32, right: width, width, height: 32, toJSON: () => ({}) } as DOMRect
    })
    vi.spyOn(selectionModule, "useSelectedIds").mockReturnValue(new Set(["cell-1", "cell-2"]))
  })
  afterEach(() => { vi.restoreAllMocks() })

  const renderAudioBar = () =>
    renderBar(makeProject(ROLE.CONTRIBUTOR), [
      makeCell({ id: "cell-1", translated: "Bonjour" }),
      makeCell({ id: "cell-2", translated: "Monde" }),
    ], [], "", { audioMode: true, session: SESSION, audioByCellId: audioMap(), onVoiceTogether: vi.fn() })

  const bar = () => screen.getByRole("toolbar", { name: "Selection actions" })
  const onBar = (name: RegExp) => within(bar()).queryByRole("button", { name })
  const ALL = [/^Copy source/, /^Copy target/, /^Play selected/, /^Voice together/, /^Generate voice/, /^Validate audio/, /^Remove my audio validations/, /^Delete audio/]

  it("changes nothing on a wide window: every action on the bar, no More", () => {
    renderAudioBar()
    for (const name of ALL) expect(onBar(name)).toBeInTheDocument()
    expect(onBar(/^More$/)).toBeNull()
  })

  it("on a phone keeps the count, Play selected and Clear, and puts every other action in More, where each still works", async () => {
    viewport = 390
    renderAudioBar()
    expect(bar()).toHaveTextContent("2 selected")
    expect(onBar(/^Play selected/)).toBeInTheDocument()
    expect(onBar(/^Clear selection$/)).toBeInTheDocument()
    for (const name of ALL.filter((n) => n.source !== "^Play selected")) expect(onBar(name)).toBeNull()

    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "More" }))
    const rows = screen.getAllByRole("menuitem").map((row) => row.getAttribute("aria-label") ?? row.textContent)
    expect(rows).toEqual([
      expect.stringMatching(/^Copy source/),
      expect.stringMatching(/^Copy target/),
      expect.stringMatching(/^Voice together/),
      expect.stringMatching(/^Generate voice/),
      expect.stringMatching(/^Validate audio/),
      expect.stringMatching(/^Remove my audio validations/),
      expect.stringMatching(/^Delete audio/),
    ])
    // A greyed row keeps its reason behind its (i).
    const off = screen.getByRole("menuitem", { name: /^Remove my audio validations/ })
    expect(off).toHaveAttribute("aria-disabled", "true")
    await user.click(screen.getByRole("button", { name: "About Remove my audio validations" }))
    expect(document.getElementById(screen.getByRole("button", { name: "About Remove my audio validations" }).getAttribute("aria-controls")!))
      .toHaveTextContent("You have not validated any take here")
    // And a row runs its action.
    await user.click(screen.getByRole("menuitem", { name: /^Validate audio/ }))
    await vi.waitFor(() => expect(emitCellAudioValidate).toHaveBeenCalledTimes(1), { timeout: STALL_WATCHDOG_MS })
  })

  it("on an upright iPad moves only what does not fit, from the end, and gives it back when the window widens", async () => {
    viewport = 820
    renderAudioBar()
    for (const name of [/^Copy source/, /^Copy target/, /^Play selected/, /^Voice together/]) expect(onBar(name)).toBeInTheDocument()
    for (const name of [/^Generate voice/, /^Validate audio/, /^Remove my audio validations/]) expect(onBar(name)).toBeNull()
    expect(onBar(/^More$/)).toBeInTheDocument()

    act(() => setViewport(1440))
    await vi.waitFor(() => expect(onBar(/^More$/)).toBeNull())
    for (const name of ALL) expect(onBar(name)).toBeInTheDocument()
  })

  it("on a phone too narrow even for the count, Play selected and Clear, draws More as its icon and drops the count's note", async () => {
    viewport = 390
    WIDTHS.count = 200
    try {
      renderBar(makeProject(ROLE.CONTRIBUTOR), [
        makeCell({ id: "cell-1", original: "Hello" }),
        makeCell({ id: "cell-2", original: "World" }),
      ], [], "", { audioMode: true, session: SESSION, audioByCellId: audioMap() })
      const more = screen.getByRole("button", { name: "More" })
      expect(more).not.toHaveTextContent("More")
      expect(bar()).toHaveTextContent("2 selected")
      expect(bar()).not.toHaveTextContent("need translation")
      expect(onBar(/^Play selected/)).toBeInTheDocument()
      expect(bar().className).toContain("max-w-[calc(100vw-2rem)]")
      await userEvent.setup().click(more)
      expect(screen.getByRole("menuitem", { name: /^Copy source/ })).toBeInTheDocument()
    } finally {
      WIDTHS.count = 80
    }
  })

  it("Esc in the More menu closes the menu, not the selection", async () => {
    viewport = 390
    const clear = vi.spyOn(selectionModule, "clearSelection")
    renderAudioBar()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "More" }))
    await user.keyboard("{Escape}")
    await vi.waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(clear).not.toHaveBeenCalled()
  })
})
