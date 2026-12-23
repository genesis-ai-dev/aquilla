// AQU-538 §3.2 — org "Language Grid" on the project table: lane chips and
// expandable per-lane sub-rows.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { expectClickNote } from "@/test-utils/tooltip"
import { OrgProjectsDataTable } from "./OrgProjectsDataTable"
import type { PortfolioProject } from "@/lib/frontier/portfolio"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"

/** A progress bar's parts inside `el`, as "tone width" in drawing order (AQU-1764). */
const barParts = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>("[data-progress-tone]")]
    .map((part) => `${part.dataset.progressTone} ${part.style.width}`)

// StaffLanePopover pulls org/project members over the network on mount — stub
// it (it's covered by its own wave-A suite). We only assert it's wired here.
const mockNavigate = vi.fn()
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom")
  return { ...actual, useNavigate: () => mockNavigate }
})

vi.mock("@/components/StaffLanePopover", () => ({
  StaffLanePopover: (props: { projectId: string; lane: string }) => (
    <button data-testid={`staff-${props.projectId}-${props.lane}`}>Staff…</button>
  ),
}))

// AssignModal host fetches the roster — stub so the "Assign…" click is
// observable without a network round-trip.
vi.mock("./OrgLaneAssignModal", () => ({
  OrgLaneAssignModal: (props: { projectId: string; lane: string }) => (
    <div data-testid={`assign-open-${props.projectId}-${props.lane}`} />
  ),
}))

// Offline (Tauri desktop, Phase 5) mocks — same convention as
// ProjectOverview.test.tsx's own offline describe block, reused here since
// this table is the OTHER surface that gained offline actions.
let tauriRuntime = false
vi.mock("@/lib/offline/is-tauri", () => ({
  isTauriRuntime: () => tauriRuntime,
}))
const fakeOfflineStore = { id: "fake-offline-store" }
let offlineStoreValue: { store: unknown; loading: boolean; error: Error | null } = {
  store: null,
  loading: false,
  error: null,
}
vi.mock("@/context/OfflineStoreContext", () => ({
  useOfflineStore: () => offlineStoreValue,
}))
let offlineProjectStatus: { projectId: string; status: string } | null = null
let downloadProgressValue: { filesDone: number; filesTotal: number } | null = null
const downloadProjectOffline = vi.fn()
const removeOfflineProject = vi.fn((..._a: unknown[]) => ({ ok: true }))
const getOfflineQueueDepth = vi.fn((..._a: unknown[]) => 0)
vi.mock("@/lib/offline/download", () => ({
  downloadProjectOffline: (...a: unknown[]) => downloadProjectOffline(...a),
  removeOfflineProject: (...a: unknown[]) => removeOfflineProject(...a),
  getOfflineQueueDepth: (...a: unknown[]) => getOfflineQueueDepth(...a),
  useOfflineProjectStatus: () => offlineProjectStatus,
  useDownloadProgress: () => downloadProgressValue,
}))
const toastAdd = vi.fn()
vi.mock("@/components/ui/toast", () => ({
  toast: { add: (...a: unknown[]) => toastAdd(...a), close: vi.fn(), update: vi.fn(), promise: vi.fn() },
}))

function baseProject(overrides: Partial<PortfolioProject>): PortfolioProject {
  return {
    id: "p",
    name: "Project",
    totalCells: 100,
    validatedCells: 0,
    filledCells: 0,
    aiDraftedCells: 0,
    lastEditAt: null,
    audioCells: 0,
    validatedAudioCells: 0,
    recordedMs: 0,
    deadlineAt: null,
    ...overrides,
  }
}

const now = Date.now()

function renderTable(
  projects: PortfolioProject[],
  opts: {
    role?: number
    jwt?: string | null
    viewerUsername?: string | null
    layout?: "page" | "embedded"
    searchValue?: string
    onSearchChange?: (value: string) => void
    searching?: boolean
    hasMore?: boolean
    onLoadMore?: () => void
  } = {},
) {
  const roleByProjectId = new Map<string, CloudProjectSummary["role"]>(
    projects.map((p) => [p.id, { level: opts.role ?? 600, name: "maintainer", source: "direct" }]),
  )
  return render(
    <MemoryRouter>
      <OrgProjectsDataTable
        projects={projects}
        now={now}
        roleByProjectId={roleByProjectId}
        filesByProjectId={new Map()}
        orgId={1}
        jwt={opts.jwt === undefined ? "jwt" : opts.jwt}
        author="anna"
        viewerUsername={opts.viewerUsername ?? null}
        layout={opts.layout ?? "page"}
        searchValue={opts.searchValue}
        onSearchChange={opts.onSearchChange}
        searching={opts.searching}
        hasMore={opts.hasMore}
        onLoadMore={opts.onLoadMore}
      />
    </MemoryRouter>,
  )
}

describe("OrgProjectsDataTable lane chips (AQU-538 §3.2)", () => {
  it("renders admin-style Status before Updated and keeps Updated as a date", () => {
    const stalled = baseProject({
      id: "stalled",
      name: "Stalled Gospels",
      filledCells: 10,
      lastEditAt: now - 30 * 24 * 60 * 60 * 1000,
    })
    renderTable([stalled])

    expect(screen.getByRole("button", { name: /Status/i })).toBeInTheDocument()
    expect(screen.getByText("Stalled")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Updated/i })).toBeInTheDocument()
    // Updated no longer substitutes activity labels for the date.
    const updatedHeader = screen.getByRole("button", { name: /Updated/i })
    const headerRow = updatedHeader.closest("tr")
    const headers = within(headerRow!).getAllByRole("columnheader").map((el) => el.textContent)
    expect(headers.indexOf("Status")).toBeLessThan(headers.indexOf("Updated"))
  })

  it("groups produced and validated shares by medium and opens the exact values", async () => {
    renderTable([baseProject({ id: "metrics", filledCells: 40, validatedCells: 20,
      lanes: [{ lane: "", delivers: "text_and_audio", totalCells: 100, filledCells: 40,
        validatedCells: 20, bothValidatedCells: 1, lastEditAt: now }],
      audioCells: 10, validatedAudioCells: 6 })])
    expect(screen.getByRole("button", { name: "Text" })).toBeInTheDocument()
    expect(screen.queryByRole("columnheader", { name: "Language" })).toBeNull()
    expect(screen.queryByRole("columnheader", { name: "Role" })).toBeNull()
    const text = screen.getByRole("button", { name: "40% translated, 20% validated" })
    const audio = screen.getByRole("button", { name: "10% recorded, 6% of audio validated" })
    expect(barParts(text)).toEqual(["textValidated 20%", "textTranslated 20%"])
    expect(barParts(audio)).toEqual(["audioValidated 6%", "audioRecorded 4%"])
    await expectClickNote(audio, "10% recorded, 6% of audio validated")
  })

  it("uses recent lane activity for Updated even when the last text edit is older", () => {
    const recent = new Date(now)
    recent.setDate(recent.getDate() - 3)
    renderTable([baseProject({
      lastEditAt: now - 30 * 86_400_000,
      lanes: [{ lane: "", totalCells: 10, filledCells: 4, validatedCells: 2, lastEditAt: recent.getTime() }],
    })])
    expect(screen.getByText("3 days ago")).toBeInTheDocument()
  })

  it("lets the embedded overview table scroll horizontally instead of clipping", () => {
    render(
      <MemoryRouter>
        <OrgProjectsDataTable
          layout="embedded"
          showOrg
          testId="project-table"
          projects={[
            {
              ...baseProject({
                id: "wide",
                name: "Retry Test for AQU-712 with a deliberately long project name",
              }),
              orgName: "Dev Org",
            },
          ]}
          now={now}
        />
      </MemoryRouter>,
    )

    const table = screen.getByTestId("project-table")
    expect(table).toHaveClass("min-w-0", "w-full", "mx-0")
    // No overflow-hidden on a virtualized fillHeight root: it clips the
    // LegendList scrollbar track (the bounded Section contains the pane).
    expect(table).not.toHaveClass("overflow-hidden")
    expect(table.className).not.toContain("overflow-x-hidden")
    expect(screen.getByTestId("legend-list-mock")).toBeInTheDocument()
    expect(table.querySelector(".overflow-x-auto")).toBeTruthy()

    const htmlTable = table.querySelector('[data-slot="table"]')
    expect(htmlTable).toHaveClass("w-full")
    expect(htmlTable).not.toHaveClass("min-w-max")

    const nameCell = screen.getByTestId("project-table-name").closest("td")
    expect(nameCell).toHaveClass("min-w-[12rem]")
    expect(nameCell).not.toHaveClass("max-w-0")
    expect(screen.getByTestId("project-table-organization")).toHaveClass("min-w-0", "max-w-full")
    expect(screen.getByRole("button", { name: /^Status$/i })).toBeInTheDocument()
  })

  it("renders teams-style panel chrome and team-detail cell typography", () => {
    renderTable([baseProject({ id: "chrome", name: "Gospels" })])
    expect(screen.getByTestId("org-projects-table")).toHaveClass("rounded-lg!", "bg-card")
    expect(screen.getByRole("textbox", { name: /Search projects/i })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Project/i })).toBeInTheDocument()
    expect(screen.getByText("Gospels")).toHaveClass("font-medium")
    // RoleLabel resolves the localized display name (AQU-511) — "Maintainer",
    // not the raw role name with a CSS capitalize class.
    fireEvent.click(screen.getByTestId("project-row-actions-chrome"))
    expect(screen.getByText("Maintainer")).toBeInTheDocument()
  })

  it("AQU-2105: marks a LangQuest-linked project with the logo and its sync state; unlinked rows carry no mark", () => {
    renderTable([
      baseProject({ id: "lq", name: "Kalam", langquest: { language: "Kalam", health: "broken", lastSyncedAt: null } }),
      baseProject({ id: "plain", name: "Plain" }),
    ])
    const mark = screen.getByTestId("langquest-list-mark")
    expect(mark).toHaveAttribute("data-health", "broken")
    expect(mark).toHaveAttribute("aria-label", "Follows Kalam on LangQuest: Sync broken — reconnect LangQuest")
    expect(within(screen.getByText("Kalam").closest("span")!.parentElement!).getByTestId("langquest-list-mark")).toBe(mark)
    expect(screen.getAllByTestId("langquest-list-mark")).toHaveLength(1)
  })

  it("renders one chip per lane with the '' default lane first, labeled with the target language", () => {
    const p = baseProject({
      id: "p1",
      name: "Gospels",
      lanes: [
        { lane: "", totalCells: 100, filledCells: 68, validatedCells: 40, lastEditAt: now },
        { lane: "es", totalCells: 100, filledCells: 22, validatedCells: 8, lastEditAt: now },
        { lane: "fr", totalCells: 100, filledCells: 50, validatedCells: 30, lastEditAt: now },
      ],
      targetLanguage: "en-target",
    })
    renderTable([p], { layout: "embedded" })

    const defaultChip = screen.getByTestId("lane-chip-p1-")
    expect(defaultChip).toHaveTextContent("en-target")
    expect(defaultChip).toHaveTextContent("68%")
    expect(defaultChip.parentElement).toHaveClass("min-w-0", "max-w-full")
    expect(defaultChip).toHaveClass("min-w-0", "max-w-full", "overflow-hidden")
    const esChip = screen.getByTestId("lane-chip-p1-es")
    expect(esChip).toHaveTextContent("es")
    expect(esChip).toHaveTextContent("22%")
    expect(screen.getByTestId("lane-chip-overflow-p1")).toHaveTextContent("+1")
    // AQU-1764: each chip's mini bar is the shared two-part bar — validated,
    // then translated but not validated — ending at the printed percentage.
    expect(barParts(defaultChip)).toEqual(["textValidated 40%", "textTranslated 28%"])
    expect(barParts(esChip)).toEqual(["textValidated 8%", "textTranslated 14%"])

    // Default lane chip is rendered before the named lane chips.
    const position = esChip.compareDocumentPosition(defaultChip)
    expect(position & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  })

  it("labels a migrated project's default lane from the project target language (AQU-606)", () => {
    // Post-lanes-migration shape: the target lives on project settings, which
    // a resolver that did not read it rendered as "Default".
    const p = baseProject({ id: "p6", name: "Migrated", totalCells: 100, filledCells: 25, targetLanguage: "French" })
    renderTable([p], { layout: "embedded" })

    const chip = screen.getByTestId("lane-chip-p6-")
    expect(chip).toHaveTextContent("French")
    expect(chip).not.toHaveTextContent("Default")
  })

  it("shows the neutral placeholder when the project has no target language (AQU-606)", () => {
    const p = baseProject({ id: "p7", name: "Untargeted", totalCells: 100, filledCells: 25 })
    renderTable([p], { layout: "embedded" })

    expect(screen.getByTestId("lane-chip-p7-")).toHaveTextContent("Default")
  })

  it("renders a single chip for a project with no lane breakdown (single-lane, no regression)", () => {
    // AQU-1596: the chip's label comes off the project's own target language.
    // It used to be able to come from a per-file declared-language hint, which
    // could name a language the lane does not have.
    const p = baseProject({ id: "p2", name: "Ruth", totalCells: 200, filledCells: 100, targetLanguage: "sw" })
    renderTable([p], { layout: "embedded" })

    const chip = screen.getByTestId("lane-chip-p2-")
    expect(chip).toHaveTextContent("sw")
    expect(chip).toHaveTextContent("50%")
    // No named-lane chips and no overflow affordance.
    expect(screen.queryByTestId("lane-chip-overflow-p2")).not.toBeInTheDocument()
  })

  it("opens lane details from the project menu", () => {
    const lanes = [
      { lane: "", totalCells: 100, filledCells: 10, validatedCells: 0, lastEditAt: now },
      { lane: "es", totalCells: 100, filledCells: 20, validatedCells: 0, lastEditAt: now },
      { lane: "fr", totalCells: 100, filledCells: 30, validatedCells: 0, lastEditAt: now },
      { lane: "de", totalCells: 100, filledCells: 40, validatedCells: 0, lastEditAt: now },
    ]
    renderTable([baseProject({ id: "p3", lanes })])

    fireEvent.click(screen.getByTestId("project-row-actions-p3"))
    const overflow = screen.getByRole("menuitem", { name: "Language" })
    expect(screen.queryByTestId("project-lanes-subrow-p3")).not.toBeInTheDocument()
    fireEvent.click(overflow)
    expect(screen.getByTestId("project-lanes-subrow-p3")).toBeInTheDocument()
  })
})

describe("OrgProjectsDataTable expandable lane sub-rows (AQU-538 §3.2)", () => {
  const p = baseProject({
    id: "p1",
    name: "Gospels",
    lanes: [
      { lane: "", totalCells: 100, filledCells: 68, validatedCells: 40, lastEditAt: now },
      { lane: "es", totalCells: 100, filledCells: 22, validatedCells: 8, lastEditAt: now },
    ],
  })

  it("expands from the project menu into one sub-row per lane with correct translated/validated pcts", () => {
    const lanes = [
      { lane: "", totalCells: 100, filledCells: 68, validatedCells: 40, lastEditAt: now },
      { lane: "es", totalCells: 100, filledCells: 22, validatedCells: 8, lastEditAt: now },
      { lane: "fr", totalCells: 100, filledCells: 10, validatedCells: 0, lastEditAt: now },
      { lane: "de", totalCells: 100, filledCells: 10, validatedCells: 0, lastEditAt: now },
    ]
    renderTable([baseProject({ id: "p1", name: "Gospels", lanes, targetLanguage: "en-target" })])
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Language" }))

    const defaultRow = screen.getByTestId("project-lane-row-p1-")
    expect(defaultRow).toHaveTextContent("en-target")
    expect(defaultRow).toHaveTextContent("68%")
    // AQU-2179: the figure names which half it is, as on the overview's
    // Languages table. These languages owe no audio, so that half is absent.
    expect(defaultRow).toHaveTextContent("40% of text validated")
    // AQU-1764: the row's bar is the shared two-part bar, not a translated-only fill.
    expect(barParts(defaultRow)).toEqual(["textValidated 40%", "textTranslated 28%"])

    const esRow = screen.getByTestId("project-lane-row-p1-es")
    expect(esRow).toHaveTextContent("22%")
    expect(esRow).toHaveTextContent("8% of text validated")
  })

  // AQU-2179: these rows draw the same per-language figures as the project
  // overview's Languages table (AQU-2178), so they must split "N% validated"
  // the same way — a language's validated TEXT and its approved RECORDINGS
  // over its own audio total — and print only the halves it owes. A single
  // mixed "done" share here would contradict the overview for one language.
  describe("text validated / audio validated (AQU-2179)", () => {
    // A = Text, B = Audio, C = Text and audio, D = Text with nothing recorded.
    const deliversLanes = [
      { lane: "a", delivers: "text" as const, totalCells: 100, filledCells: 60, validatedCells: 40, lastEditAt: now },
      {
        lane: "b",
        delivers: "audio" as const,
        totalCells: 100,
        filledCells: 50,
        validatedCells: 0,
        audioCells: 50,
        audioTotalCells: 100,
        validatedAudioCells: 10,
        lastEditAt: now,
      },
      {
        lane: "c",
        delivers: "text_and_audio" as const,
        totalCells: 100,
        filledCells: 70,
        validatedCells: 30,
        audioCells: 40,
        audioTotalCells: 100,
        validatedAudioCells: 20,
        bothValidatedCells: 15,
        lastEditAt: now,
      },
      { lane: "d", delivers: "text" as const, totalCells: 100, filledCells: 20, validatedCells: 5, lastEditAt: now },
    ]

    function expandDeliversProject() {
      renderTable([baseProject({ id: "p1", name: "Gospels", lanes: deliversLanes })])
      fireEvent.click(screen.getByTestId("project-row-actions-p1"))
      fireEvent.click(screen.getByRole("menuitem", { name: "Language" }))
    }

    it("prints both halves for a language that delivers text and audio", () => {
      expandDeliversProject()
      const row = screen.getByTestId("project-lane-row-p1-c")
      expect(row).toHaveTextContent("30% of text validated")
      expect(row).toHaveTextContent("20% of audio validated")
    })

    it("shows no text-validated figure for an Audio language", () => {
      expandDeliversProject()
      const row = screen.getByTestId("project-lane-row-p1-b")
      expect(within(row).queryByTestId("project-lane-text-validated-p1-b")).not.toBeInTheDocument()
      expect(row).toHaveTextContent("10% of audio validated")
    })

    it("shows no audio-validated figure — never 0% — for a Text language with nothing recorded", () => {
      expandDeliversProject()
      const row = screen.getByTestId("project-lane-row-p1-d")
      expect(row).toHaveTextContent("5% of text validated")
      expect(within(row).queryByTestId("project-lane-audio-validated-p1-d")).not.toBeInTheDocument()
      expect(row).not.toHaveTextContent("0% of audio validated")
    })

    // The audio half is approved recordings over the LANGUAGE's own audio
    // total, exactly as laneAudioValidatedPct measures it for the overview
    // table and the Progress card's tile — never over the project's total.
    it("measures the audio half against the language's own audio total", () => {
      renderTable([
        baseProject({
          id: "p1",
          name: "Gospels",
          totalCells: 400,
          lanes: [
            ...deliversLanes.slice(0, 3),
            {
              lane: "d",
              delivers: "audio" as const,
              totalCells: 100,
              filledCells: 20,
              validatedCells: 0,
              audioCells: 20,
              audioTotalCells: 40,
              validatedAudioCells: 10,
              lastEditAt: now,
            },
          ],
        }),
      ])
      fireEvent.click(screen.getByTestId("project-row-actions-p1"))
      fireEvent.click(screen.getByRole("menuitem", { name: "Language" }))
      // 10 approved of the language's own 40, not of the project's 400.
      expect(screen.getByTestId("project-lane-row-p1-d")).toHaveTextContent("25% of audio validated")
    })

    // Older servers send no per-language audio counts. Measuring those against
    // the project's denominator is the one way this row could disagree with
    // the overview, so the row says nothing about audio instead.
    it("omits the audio half when the server sent no per-language audio counts", () => {
      expandDeliversProject()
      expect(within(screen.getByTestId("project-lane-row-p1-a")).queryByTestId("project-lane-audio-validated-p1-a"))
        .not.toBeInTheDocument()
    })
  })

  // AQU-1474: the default lane is an explicit, empty `?lane=`, never a bare
  // URL. The editor reads an absent lane param as "keep the lane last used",
  // so a bare link from the default-lane row could open a different lane.
  it("Open links carry ?lane=<tag> for named lanes and an empty ?lane= for the default lane", () => {
    const lanes = [
      { lane: "", totalCells: 100, filledCells: 68, validatedCells: 40, lastEditAt: now },
      { lane: "es", totalCells: 100, filledCells: 22, validatedCells: 8, lastEditAt: now },
      { lane: "fr", totalCells: 100, filledCells: 10, validatedCells: 0, lastEditAt: now },
      { lane: "de", totalCells: 100, filledCells: 10, validatedCells: 0, lastEditAt: now },
    ]
    renderTable([baseProject({ id: "p1", name: "Gospels", lanes, targetLanguage: "en-target" })])
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Language" }))

    const defaultOpen = within(screen.getByTestId("project-lane-row-p1-")).getByRole("link", {
      name: /open/i,
    })
    expect(defaultOpen.getAttribute("href")).toBe("/project/p1/editor?lane=")

    const esOpen = within(screen.getByTestId("project-lane-row-p1-es")).getByRole("link", {
      name: /open/i,
    })
    expect(esOpen.getAttribute("href")).toBe("/project/p1/editor?lane=es")
  })

  it("Assign… on a lane sub-row opens the lane-scoped assign modal", () => {
    const lanes = [
      { lane: "", totalCells: 100, filledCells: 68, validatedCells: 40, lastEditAt: now },
      { lane: "es", totalCells: 100, filledCells: 22, validatedCells: 8, lastEditAt: now },
      { lane: "fr", totalCells: 100, filledCells: 10, validatedCells: 0, lastEditAt: now },
      { lane: "de", totalCells: 100, filledCells: 10, validatedCells: 0, lastEditAt: now },
    ]
    renderTable([baseProject({ id: "p1", name: "Gospels", lanes })])
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Language" }))
    const esRow = screen.getByTestId("project-lane-row-p1-es")
    fireEvent.click(within(esRow).getByRole("button", { name: /assign/i }))
    expect(screen.getByTestId("assign-open-p1-es")).toBeInTheDocument()
  })

  it("row … menu offers Assign work and Add member", () => {
    renderTable([p])
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    expect(screen.getByRole("menuitem", { name: /assign work/i })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: /add member/i })).toBeInTheDocument()
  })

  it("Assign work from the … menu opens the assign modal for the default lane", () => {
    renderTable([p])
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    fireEvent.click(screen.getByRole("menuitem", { name: /assign work/i }))
    expect(screen.getByTestId("assign-open-p1-")).toBeInTheDocument()
  })
})

// AQU-1097: the plan rollup column — "which units are done" at org scale, so a
// PM overseeing several language projects does not have to open each one.
// Beside the open sidebar on an upright iPad the names shrank to one letter:
// every other column has a set width and the table never grew past its box.
describe("a narrow touch screen", () => {
  it("keeps room for project names and lets the table swipe, with only the row menu pinned", () => {
    const real = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width: 899.98px"), media: query,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    })) as unknown as typeof window.matchMedia
    try {
      renderTable([baseProject({ id: "p1", name: "Sermon series", lastEditAt: now })])
      expect(screen.getByText("Sermon series").closest("table")).toHaveClass("min-w-[40.5rem]")
      const cells = screen.getByText("Sermon series").closest("tr")!.querySelectorAll("td")
      expect([...cells].filter((cell) => cell.classList.contains("sticky"))).toEqual([cells[cells.length - 1]])
    } finally {
      window.matchMedia = real
    }
  })
})

describe("units done column", () => {
  it("shows how many units are done out of the total", () => {
    renderTable([baseProject({ id: "p1", name: "Tok Pisin", unitsTotal: 66, unitsDone: 5 })])
    expect(screen.getByTestId("project-table-units-value")).toHaveTextContent("5/66")
  })

  it("never names the unit, because it varies by project", () => {
    // A unit is a book here, an episode in a dub, a document elsewhere. The
    // column must read the same for all three.
    renderTable([baseProject({ id: "p1", unitsTotal: 12, unitsDone: 3 })])
    expect(screen.getByTestId("project-table-units-value").textContent).not.toMatch(/book/i)
  })

  it("shows a dash rather than '0 of 0' when there is nothing to plan", () => {
    renderTable([baseProject({ id: "p1", unitsTotal: 0, unitsDone: 0 })])
    expect(screen.getByTestId("project-table-units-value")).toHaveTextContent("—")
    expect(screen.queryByTestId("project-table-units-overdue")).toBeNull()
  })

  it("shows a dash for a server that predates the plan board", () => {
    // unitsTotal absent entirely — degrade quietly rather than claim 0 of 0.
    renderTable([baseProject({ id: "p1" })])
    expect(screen.getByTestId("project-table-units-value")).toHaveTextContent("—")
  })

  it("flags overdue units beside the count", () => {
    renderTable([baseProject({ id: "p1", unitsTotal: 66, unitsDone: 5, unitsOverdue: 2 })])
    expect(screen.getByTestId("project-table-units-overdue")).toHaveTextContent("2")
    expect(screen.getByTestId("project-table-units-value")).toHaveAttribute("data-units-overdue", "true")
  })

  // AQU-2260 (Sam, Oct 29): the flag says what it counts on click, never on
  // hover, and the click stays on the flag rather than opening the project.
  it("says what the overdue flag counts on click, without opening the row", async () => {
    renderTable([baseProject({ id: "p1", unitsTotal: 66, unitsDone: 5, unitsOverdue: 2 })])
    const flag = screen.getByTestId("project-table-units-overdue").closest("button")
    expect(flag).not.toBeNull()
    await expectClickNote(flag!, "2 units are past their target date")
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it("shows no flag when every unit is on time", () => {
    renderTable([baseProject({ id: "p1", unitsTotal: 66, unitsDone: 5, unitsOverdue: 0 })])
    expect(screen.queryByTestId("project-table-units-overdue")).toBeNull()
  })
})

describe("PM column self marker (AQU-1027)", () => {
  const rows = () => [
    baseProject({ id: "gospels", name: "Gospels", pm: { id: 5, username: "anna" } }),
    baseProject({ id: "ruth", name: "Ruth", pm: { id: 6, username: "mark" } }),
    baseProject({ id: "acts", name: "Acts", pm: null }),
  ]

  it("marks only the rows the viewer manages", () => {
    renderTable(rows(), { viewerUsername: "anna" })

    const marks = screen.getAllByTestId("project-pm-you")
    expect(marks).toHaveLength(1)
    // The marker sits beside the PM's name, not on its own.
    expect(marks[0].closest("td")?.textContent).toContain("anna")
  })

  it("matches the viewer when the stored PM name differs in case", () => {
    const cased = rows().map((p) =>
      p.id === "gospels" ? { ...p, pm: { id: 5, username: "Anna" } } : p,
    )
    renderTable(cased, { viewerUsername: "anna" })
    expect(screen.getAllByTestId("project-pm-you")).toHaveLength(1)
  })

  it("marks nothing when nobody is signed in", () => {
    renderTable(rows(), { viewerUsername: null })
    expect(screen.queryAllByTestId("project-pm-you")).toHaveLength(0)
  })

  it("marks nothing when the viewer manages none of the rows", () => {
    renderTable(rows(), { viewerUsername: "zoe" })
    expect(screen.queryAllByTestId("project-pm-you")).toHaveLength(0)
  })

  // Deliberate non-goal: the embedded all-orgs table drops the PM column
  // entirely, so there is no PM cell to mark. Pinned so it is not "fixed".
  it("is absent in embedded layout, which has no PM column at all", () => {
    renderTable(rows(), { viewerUsername: "anna", layout: "embedded" })
    expect(screen.queryAllByTestId("project-pm-you")).toHaveLength(0)
  })
})

describe("OrgProjectsDataTable async directory", () => {
  it("does not locally filter rows when search is controlled by the parent", () => {
    const onSearchChange = vi.fn()
    renderTable(
      [baseProject({ id: "gospels", name: "Gospels" }), baseProject({ id: "ruth", name: "Ruth" })],
      { searchValue: "zzz", onSearchChange },
    )
    expect(screen.getByText("Gospels")).toBeInTheDocument()
    expect(screen.getByText("Ruth")).toBeInTheDocument()
    fireEvent.change(screen.getByRole("textbox", { name: /Search projects/i }), {
      target: { value: "gos" },
    })
    expect(onSearchChange).toHaveBeenCalledWith("gos")
    expect(screen.getByText("Ruth")).toBeInTheDocument()
  })

  it("shows a spinner in the search field while the directory query is in flight", () => {
    renderTable([baseProject({ id: "gospels", name: "Gospels" })], {
      searchValue: "gos",
      onSearchChange: vi.fn(),
      searching: true,
    })
    const search = screen.getByRole("textbox", { name: /Search projects/i })
    expect(search.closest("[data-slot='input-group']")).toHaveAttribute("aria-busy", "true")
    expect(screen.getByRole("status", { name: /searching/i })).toBeInTheDocument()
    expect(screen.getByText("Gospels")).toBeInTheDocument()
  })

  it("renders the load-more sentinel when another page remains", () => {
    renderTable([baseProject({ id: "gospels", name: "Gospels" })], {
      hasMore: true,
      onLoadMore: vi.fn(),
    })
    expect(screen.getByTestId("project-directory-load-more")).toBeInTheDocument()
  })
})

// Offline actions on the main projects list (Tauri desktop, Phase 5 follow-up):
// this table (routed at /orgs/:orgId/projects) is the actual reachable "main
// projects list" — the standalone ProjectsList.tsx component these actions
// were first asked about living on turned out to be unrouted/unreachable.
describe("OrgProjectsDataTable offline actions (Tauri desktop)", () => {
  beforeEach(() => {
    tauriRuntime = true
    offlineStoreValue = { store: fakeOfflineStore, loading: false, error: null }
    offlineProjectStatus = null
    downloadProgressValue = null
    downloadProjectOffline.mockClear()
    removeOfflineProject.mockClear().mockReturnValue({ ok: true })
    getOfflineQueueDepth.mockClear().mockReturnValue(0)
    toastAdd.mockClear()
  })

  it("does not show an offline badge or row-menu offline items outside Tauri", () => {
    tauriRuntime = false
    renderTable([baseProject({ id: "p1", name: "Gospels" })])
    expect(screen.queryByTestId("offline-ready-badge")).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    expect(screen.queryByRole("menuitem", { name: /offline/i })).not.toBeInTheDocument()
  })

  it("offers Make available offline for a project with no local copy", () => {
    renderTable([baseProject({ id: "p1", name: "Gospels" })])
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    const item = screen.getByRole("menuitem", { name: "Make available offline" })
    fireEvent.click(item)
    expect(downloadProjectOffline).toHaveBeenCalledWith(fakeOfflineStore, "p1", "jwt")
  })

  it("shows the offline badge and Remove offline copy once ready", () => {
    offlineProjectStatus = { projectId: "p1", status: "ready" }
    renderTable([baseProject({ id: "p1", name: "Gospels" })])
    expect(screen.getByTestId("offline-ready-badge")).toBeInTheDocument()
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove offline copy" }))
    expect(removeOfflineProject).toHaveBeenCalledWith(fakeOfflineStore, "p1")
  })

  it("shows a downloading badge with file progress while a download is in flight", () => {
    offlineProjectStatus = { projectId: "p1", status: "downloading" }
    downloadProgressValue = { filesDone: 1, filesTotal: 4 }
    renderTable([baseProject({ id: "p1", name: "Gospels" })])
    expect(screen.getByTestId("offline-downloading-badge")).toHaveTextContent("Downloading… (1/4 files)")
  })

  it("blocks Remove offline copy and toasts an error when writes are still queued", () => {
    offlineProjectStatus = { projectId: "p1", status: "ready" }
    getOfflineQueueDepth.mockReturnValue(2)
    renderTable([baseProject({ id: "p1", name: "Gospels" })])
    fireEvent.click(screen.getByTestId("project-row-actions-p1"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove offline copy" }))
    expect(removeOfflineProject).not.toHaveBeenCalled()
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: expect.stringContaining("haven't synced") }),
    )
  })

  it("does not show offline actions in the embedded (all-orgs overview) table", () => {
    renderTable([baseProject({ id: "p1", name: "Gospels" })], { layout: "embedded" })
    expect(screen.queryByTestId("offline-ready-badge")).not.toBeInTheDocument()
    expect(screen.queryByTestId("project-row-actions-p1")).not.toBeInTheDocument()
  })
})
