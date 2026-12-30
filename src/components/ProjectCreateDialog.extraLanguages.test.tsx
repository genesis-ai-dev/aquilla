// AQU-538 / AQU-1240: the self-contained shape's target field is one text
// box per lane, stacked, with a plus button that appends another. Box 0 is
// targetLanguage and the first settings.targetLanes entry; later boxes are
// extras. One create settings PATCH writes the complete registry. See also
// ProjectCreateDialog.linked.test.tsx / ProjectCreateDialog.addAsLane.test.tsx.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { ProjectCreateDialog } from "./ProjectCreateDialog"
import { toast } from "@/components/ui/toast"

// AQU-1352: the destination picker fetches create-targets on open; submit waits
// for it, so resolve to Personal (the server always lists it).
// AQU-1561: the dialog reads the chosen upstream's file list so the lead can
// pick which files to bring in. These tests are about everything else in the
// create flow, so the list resolves to one file and stays all-checked — the
// whole-project default, which keeps `linkProjectSource` carrying no `fileIds`
// exactly as it did before that slice.
vi.mock("@/lib/sync/link-source-preview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sync/link-source-preview")>()
  return {
    ...actual,
    loadUpstreamFileChoices: vi
      .fn()
      .mockResolvedValue([{ id: "up-file-1", name: "MAT", clashes: false }]),
  }
})

vi.mock("@/lib/sync/create-targets", () => ({
  fetchCreateTargets: vi.fn().mockResolvedValue([
    { kind: "personal", orgId: null, name: "Personal", path: ["Personal"], role: 700, teams: [] },
  ]),
}))
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({
    session: { jwt: "tok", username: "wendi" },
    loading: false,
  }),
}))

vi.mock("@/hooks/useAccessibleProjects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useAccessibleProjects")>()
  return {
    ...actual,
    useProjectsForNavigation: () => ({
      projects: [],
      isLoading: false,
      refresh: vi.fn(),
    }),
  }
})

vi.mock("@/lib/sync/cloud-projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sync/cloud-projects")>()
  return { ...actual, createCloudProject: vi.fn().mockResolvedValue(undefined) }
})

vi.mock("@/lib/sync/project-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sync/project-settings")>()
  return {
    ...actual,
    fetchProjectSettings: vi.fn().mockResolvedValue({
      version: 0,
      updatedAt: "2026-07-13T00:00:00.000Z",
      updatedBy: null,
      settings: {},
      lanes: [
        {
          id: "source-lane",
          role: "source",
          language: "",
          name: null,
          langCode: null,
          legacyTag: "",
          position: 0,
          archivedAt: null,
        },
      ],
    }),
    renameProjectLane: vi.fn().mockResolvedValue({ kind: "ok", lane: { id: "source-lane" } }),
    createProjectLane: vi.fn().mockResolvedValue({ kind: "ok", lane: { id: "target-lane" } }),
  }
})

vi.mock("@/lib/sync/archive", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sync/archive")>()
  return {
    ...actual,
    linkProjectSource: vi.fn().mockResolvedValue({
      projectId: "new-proj", sourceProjectId: "upstream-1", mode: "live", consumes: "source",
      gate: "validated", previousSourceProjectId: null, seeded: true,
    }),
    triggerLinkSync: vi.fn().mockResolvedValue(true),
  }
})

vi.mock("@/lib/store/project-index", () => ({
  createProject: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/posthog", () => ({ default: { scope() { return { ...this, enabled: () => true } }, capture: vi.fn() } }))

// AQU-1519: the partial-success warning now rides a toast (the dialog closes),
// so the assertion is on what was handed to the toast manager.
vi.mock("@/components/ui/toast", () => ({
  toast: { add: vi.fn(), close: vi.fn(), update: vi.fn(), promise: vi.fn() },
}))

import { createCloudProject } from "@/lib/sync/cloud-projects"
import { createProject } from "@/lib/store/project-index"
import { createProjectLane, fetchProjectSettings, renameProjectLane } from "@/lib/sync/project-settings"

const mockCreateCloudProject = vi.mocked(createCloudProject)
const mockCreateProject = vi.mocked(createProject)
const mockFetchProjectSettings = vi.mocked(fetchProjectSettings)
const mockRenameProjectLane = vi.mocked(renameProjectLane)
const mockCreateProjectLane = vi.mocked(createProjectLane)

function targetLangInput(index = 0) {
  return index === 0
    ? screen.getByTestId("create-extra-lang-input")
    : screen.getByTestId(`create-target-lang-input-${index}`)
}

function addLaneButton() {
  return screen.getByTestId("create-add-target-lang")
}

function openDialogWithBasics(opts?: { name?: string; source?: string; target?: string }) {
  render(<ProjectCreateDialog onCreated={vi.fn()} />)
  fireEvent.click(screen.getByRole("button", { name: /new project/i }))
  // The wizard asks where the project comes from first (AQU-2105).
  fireEvent.click(screen.getByTestId("project-source-scratch"))

  fireEvent.change(screen.getByPlaceholderText("My translation project"), {
    target: { value: opts?.name ?? "Multilingual Episode 1" },
  })
  fireEvent.change(screen.getByPlaceholderText(/English, Grade 7 English/i), {
    target: { value: opts?.source ?? "English" },
  })
  fireEvent.change(targetLangInput(), { target: { value: opts?.target ?? "French" } })
}

/** Append one box and fill it. Assumes every earlier box is already filled,
 *  since the plus button stays disabled while the last one is blank. */
function addExtraLanguage(tag: string) {
  fireEvent.click(addLaneButton())
  const extras = screen.getAllByTestId(/^create-target-lang-input-\d+$/)
  fireEvent.change(extras[extras.length - 1]!, { target: { value: tag } })
}

// AQU-2263: New Project adds a language with the same "Add language lane" piece as
// Project settings → Languages, in the same words.
describe("ProjectCreateDialog — the shared Add language piece", () => {
  it("is the same Add language button Project settings uses", () => {
    openDialogWithBasics()
    const add = addLaneButton()
    expect(add).toHaveTextContent("Add language lane")
    expect(add).toHaveAttribute("data-add-language")
  })
})

describe("ProjectCreateDialog — self-contained target language chips (AQU-538)", () => {
  beforeEach(() => {
    mockCreateCloudProject.mockClear()
    mockCreateProject.mockClear()
    mockFetchProjectSettings.mockReset()
    mockRenameProjectLane.mockReset()
    mockCreateProjectLane.mockReset()
    mockRenameProjectLane.mockResolvedValue({ kind: "ok", lane: { id: "source-lane" } } as never)
    mockCreateProjectLane.mockResolvedValue({ kind: "ok", lane: { id: "target-lane" } } as never)
    mockFetchProjectSettings.mockResolvedValue({
      version: 0,
      updatedAt: "2026-07-13T00:00:00.000Z",
      updatedBy: null,
      settings: {},
      lanes: [
        {
          id: "source-lane",
          role: "source",
          language: "",
          name: null,
          langCode: null,
          legacyTag: "",
          position: 0,
          archivedAt: null,
        },
      ],
    })
  })

  it("labels the field 'Language lanes' on the default self-contained shape", () => {
    openDialogWithBasics()
    expect(screen.getByText("Language lanes")).toBeTruthy()
    expect(targetLangInput()).toBeTruthy()
    expect(screen.getByTestId("create-target-lang-inputs")).toBeTruthy()
  })

  it("keeps the field label fixed while pluralizing shape copy with lane count", () => {
    openDialogWithBasics()
    fireEvent.click(screen.getByText("Advanced: project shape"))

    expect(screen.getByText("Language lanes")).toBeTruthy()
    expect(
      screen.getByText(/owns both its source and its target\./),
    ).toBeTruthy()
    expect(
      screen.getByTestId("create-shape-linked-target").closest("label")?.textContent,
    ).toMatch(/Linked target/)
    expect(
      screen.getByTestId("create-shape-linked-target").closest("label")?.textContent,
    ).not.toMatch(/Linked targets/)

    addExtraLanguage("es")

    expect(screen.getByText("Language lanes")).toBeTruthy()
    expect(
      screen.getByText(/owns both its source and its targets\./),
    ).toBeTruthy()
    expect(
      screen.getByTestId("create-shape-linked-target").closest("label")?.textContent,
    ).toMatch(/Linked targets/)

    fireEvent.click(screen.getByTestId("create-target-lang-remove-1"))

    expect(screen.getByText("Language lanes")).toBeTruthy()
    expect(
      screen.getByText(/owns both its source and its target\./),
    ).toBeTruthy()
    expect(
      screen.getByTestId("create-shape-linked-target").closest("label")?.textContent,
    ).toMatch(/Linked target/)
    expect(
      screen.getByTestId("create-shape-linked-target").closest("label")?.textContent,
    ).not.toMatch(/Linked targets/)
  })

  it("appends one box per language via the plus button", () => {
    openDialogWithBasics()
    expect(screen.queryAllByTestId(/^create-target-lang-input-\d+$/)).toHaveLength(0)

    addExtraLanguage("es")
    expect(targetLangInput(1)).toHaveProperty("value", "es")

    addExtraLanguage("pt-BR")
    expect(targetLangInput(2)).toHaveProperty("value", "pt-BR")
    expect(targetLangInput()).toHaveProperty("value", "French")
  })

  // AQU-2445: a repeated language used to read as a red error and was then
  // dropped on submit — the project came out with one lane where the person
  // asked for two. It is a warning now, and both lanes are created.
  it("warns about a case-insensitive duplicate of an earlier box, without marking it invalid", () => {
    openDialogWithBasics()
    addExtraLanguage("es")
    addExtraLanguage("ES")

    expect(screen.getByTestId("create-target-lang-warning-2")).toHaveTextContent(
      "Duplicate language lane",
    )
    expect(screen.queryByText("Already added.")).toBeNull()
    expect(targetLangInput(2)).not.toHaveAttribute("aria-invalid", "true")
  })

  it("warns about a duplicate of the primary target language (case-insensitive)", () => {
    openDialogWithBasics({ target: "French" })
    addExtraLanguage("french")

    expect(screen.getByTestId("create-target-lang-warning-1")).toHaveTextContent(
      "Duplicate language lane",
    )
  })

  it("creates BOTH lanes when a language is added twice, saying it meant the duplicate", async () => {
    openDialogWithBasics({ target: "Spanish" })
    addExtraLanguage("spanish")

    await screen.findByTestId("project-create-destination") // AQU-1352: submit waits for targets
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))

    await waitFor(() => {
      expect(mockCreateProjectLane).toHaveBeenCalledTimes(2)
    })
    // Both carry the language as typed — the lane surfaces tell the colliding
    // labels apart themselves (AQU-1784), and either can be renamed after.
    // Only the repeat asks the server to accept a name the project has.
    expect(mockCreateProjectLane.mock.calls.map((call) => call[2])).toEqual([
      { name: "", language: "Spanish", delivers: "text" },
      { name: "", language: "spanish", delivers: "text", allowDuplicateName: true },
    ])
  })

  it("keeps each duplicate lane's own Delivers choice", async () => {
    openDialogWithBasics({ target: "Spanish" })
    addExtraLanguage("Spanish")

    // Both selects read "What Spanish delivers", so go by the box they sit in.
    const user = userEvent.setup()
    await user.click(
      screen.getByTestId("create-target-lang-delivers-1").querySelector("button") ??
        screen.getByTestId("create-target-lang-delivers-1"),
    )
    await user.click(await screen.findByRole("option", { name: "Audio" }))
    expect(screen.getByTestId("create-target-lang-delivers-0")).toHaveTextContent("Text")
    expect(screen.getByTestId("create-target-lang-delivers-1")).toHaveTextContent("Audio")

    await screen.findByTestId("project-create-destination")
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))

    await waitFor(() => {
      expect(mockCreateProjectLane).toHaveBeenCalledTimes(2)
    })
    expect(mockCreateProjectLane.mock.calls.map((call) => call[2])).toEqual([
      { name: "", language: "Spanish", delivers: "text" },
      { name: "", language: "Spanish", delivers: "audio", allowDuplicateName: true },
    ])
  })

  it("keeps the plus button disabled until the last box has a value", () => {
    openDialogWithBasics()
    expect(addLaneButton()).toHaveProperty("disabled", false)

    fireEvent.click(addLaneButton())
    // The box just added is blank, so there is nothing to add another for.
    expect(addLaneButton()).toHaveProperty("disabled", true)

    fireEvent.change(targetLangInput(1), { target: { value: "es" } })
    expect(addLaneButton()).toHaveProperty("disabled", false)
  })

  /** Fill boxes 1..9 so the field sits at its 10-box limit (box 0 already
   *  came from openDialogWithBasics). */
  function fillToBoxLimit() {
    for (let i = 1; i < 10; i += 1) addExtraLanguage(`lang-${i}`)
  }

  it("swaps the plus button for a comma-separated field at the box limit", () => {
    openDialogWithBasics()
    expect(screen.getByTestId("create-add-target-lang")).toBeTruthy()
    expect(screen.queryByTestId("create-bulk-target-langs")).toBeNull()

    fillToBoxLimit()

    expect(screen.queryAllByTestId(/^create-target-lang-input-\d+$/)).toHaveLength(9)
    expect(screen.queryByTestId("create-add-target-lang")).toBeNull()
    expect(screen.getByTestId("create-bulk-target-langs")).toBeTruthy()
  })

  it("turns comma-separated overflow entries into lanes on submit", async () => {
    openDialogWithBasics()
    fillToBoxLimit()

    fireEvent.change(screen.getByTestId("create-bulk-target-langs"), {
      target: { value: "Swahili, Yoruba , Hausa" },
    })
    expect(screen.getByTestId("create-bulk-target-langs-count").textContent).toContain("3")

    await screen.findByTestId("project-create-destination") // AQU-1352: submit waits for targets
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))

    await waitFor(() => {
      expect(mockCreateCloudProject).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(mockCreateProjectLane).toHaveBeenCalledTimes(13)
    })
    expect(mockRenameProjectLane).toHaveBeenCalledWith("tok", expect.any(String), "source-lane", {
      language: "English",
    })
    expect(mockCreateProjectLane.mock.calls.map((call) => call[2])).toEqual([
      { name: "", language: "French", delivers: "text" },
      { name: "", language: "lang-1", delivers: "text" },
      { name: "", language: "lang-2", delivers: "text" },
      { name: "", language: "lang-3", delivers: "text" },
      { name: "", language: "lang-4", delivers: "text" },
      { name: "", language: "lang-5", delivers: "text" },
      { name: "", language: "lang-6", delivers: "text" },
      { name: "", language: "lang-7", delivers: "text" },
      { name: "", language: "lang-8", delivers: "text" },
      { name: "", language: "lang-9", delivers: "text" },
      { name: "", language: "Swahili", delivers: "text" },
      { name: "", language: "Yoruba", delivers: "text" },
      { name: "", language: "Hausa", delivers: "text" },
    ])
  })

  it("drops overflow entries duplicating the primary, a box, or each other", () => {
    openDialogWithBasics({ target: "French" })
    fillToBoxLimit()

    fireEvent.change(screen.getByTestId("create-bulk-target-langs"), {
      target: { value: "french, LANG-3, Swahili, swahili" },
    })

    // Only Swahili is genuinely new — the primary, an existing box, and the
    // repeat within the field itself all drop case-insensitively.
    expect(screen.getByTestId("create-bulk-target-langs-count").textContent).toContain("1")
  })

  it("removes a box via its × button", () => {
    openDialogWithBasics()
    addExtraLanguage("es")

    fireEvent.click(screen.getByTestId("create-target-lang-remove-1"))
    expect(screen.queryAllByTestId(/^create-target-lang-input-\d+$/)).toHaveLength(0)
  })

  it("submit with 2 extras: creates the project, then writes a source lane and one lane per target", async () => {
    openDialogWithBasics({ name: "Multilingual Episode 1", source: "English", target: "French" })
    addExtraLanguage("es")
    addExtraLanguage("pt-BR")

    await screen.findByTestId("project-create-destination") // AQU-1352: submit waits for targets
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))

    await waitFor(() => {
      expect(mockCreateCloudProject).toHaveBeenCalledTimes(1)
    })

    await waitFor(() => {
      expect(mockCreateProjectLane).toHaveBeenCalledTimes(3)
    })
    expect(mockFetchProjectSettings).toHaveBeenCalled()

    const createOrder = mockCreateCloudProject.mock.invocationCallOrder[0]!
    const laneOrder = mockCreateProjectLane.mock.invocationCallOrder[0]!
    expect(createOrder).toBeLessThan(laneOrder)

    expect(mockRenameProjectLane).toHaveBeenCalledWith("tok", expect.any(String), "source-lane", {
      language: "English",
    })
    expect(mockCreateProjectLane.mock.calls.map((call) => call[2])).toEqual([
      { name: "", language: "French", delivers: "text" },
      { name: "", language: "es", delivers: "text" },
      { name: "", language: "pt-BR", delivers: "text" },
    ])

    expect(mockCreateProject).toHaveBeenCalledTimes(1)
  })

  it("submits with no extras and still creates the primary target lane", async () => {
    openDialogWithBasics()
    await screen.findByTestId("project-create-destination") // AQU-1352: submit waits for targets
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))

    await waitFor(() => {
      expect(mockCreateCloudProject).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(mockCreateProjectLane).toHaveBeenCalledTimes(1)
    })
    expect(mockCreateProjectLane).toHaveBeenCalledWith("tok", expect.any(String), {
      name: "",
      language: "French",
      delivers: "text",
    })
  })

  it("creates with only the primary box filled and no lanes added", async () => {
    render(<ProjectCreateDialog onCreated={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: /new project/i }))
    // The wizard asks where the project comes from first (AQU-2105).
    fireEvent.click(screen.getByTestId("project-source-scratch"))
    fireEvent.change(screen.getByPlaceholderText("My translation project"), {
      target: { value: "Draft Primary" },
    })
    fireEvent.change(screen.getByPlaceholderText(/English, Grade 7 English/i), {
      target: { value: "English" },
    })
    fireEvent.change(targetLangInput(), { target: { value: "Swahili" } })
    await screen.findByTestId("project-create-destination") // AQU-1352: submit waits for targets
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))

    await waitFor(() => {
      expect(mockCreateCloudProject).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(mockCreateProjectLane).toHaveBeenCalledTimes(1)
    })
    expect(mockCreateProjectLane).toHaveBeenCalledWith("tok", expect.any(String), {
      name: "",
      language: "Swahili",
      delivers: "text",
    })
  })

  it("a failed lane create still resolves with the created project, closes the dialog, and toasts the warning (AQU-1519)", async () => {
    mockCreateProjectLane.mockResolvedValueOnce({ kind: "error", message: "boom" })

    openDialogWithBasics()
    addExtraLanguage("es")

    await screen.findByTestId("project-create-destination") // AQU-1352: submit waits for targets
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))

    await waitFor(() => {
      expect(mockCreateProject).toHaveBeenCalledTimes(1)
    })

    // AQU-1519: partial success is no longer a reason to hold the dialog open.
    // The project exists, so the dialog closes and the warning survives the
    // close on a toast instead of being wiped by it.
    await waitFor(() => {
      expect(screen.queryByText("Create new project")).toBeNull()
    })
    expect(vi.mocked(toast.add)).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title:
          "Project created; adding extra languages failed — add them in Project settings → Languages.",
      }),
    )
  })

  it("no longer offers the retired source-only shape", () => {
    render(<ProjectCreateDialog onCreated={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: /new project/i }))
    // The wizard asks where the project comes from first (AQU-2105).
    fireEvent.click(screen.getByTestId("project-source-scratch"))
    fireEvent.click(screen.getByText("Advanced: project shape"))

    expect(screen.queryByText(/Source-only/i)).toBeNull()
  })

  it("offers the same multi-lane boxes on the linked-target shape", () => {
    render(<ProjectCreateDialog onCreated={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: /new project/i }))
    // The wizard asks where the project comes from first (AQU-2105).
    fireEvent.click(screen.getByTestId("project-source-scratch"))
    fireEvent.click(screen.getByText("Advanced: project shape"))
    fireEvent.click(screen.getByText(/Linked target/i))

    // A linked target is the Biblica case — one upstream source, several
    // languages — so it needs lanes at creation just as much as a
    // self-contained project does.
    expect(screen.getByText("Language lanes")).toBeTruthy()
    expect(screen.getByTestId("create-extra-lang-input")).toBeTruthy()
    expect(screen.getByTestId("create-add-target-lang")).toBeTruthy()
  })

  it("toggles between the two shapes from the project-shape radios", () => {
    render(<ProjectCreateDialog onCreated={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: /new project/i }))
    // The wizard asks where the project comes from first (AQU-2105).
    fireEvent.click(screen.getByTestId("project-source-scratch"))
    fireEvent.click(screen.getByText("Advanced: project shape"))

    const selfContained = () => screen.getByTestId("create-shape-self-contained")
    const linkedTarget = () => screen.getByTestId("create-shape-linked-target")

    // Self Contained is the default — clone intro + optional upstream are shown.
    expect(selfContained().getAttribute("data-checked")).toBe("")
    expect(screen.getByText(/import a/i)).toBeTruthy()
    expect(screen.getByText("Upstream project")).toBeTruthy()
    // Corpus choice stays hidden until an upstream is picked on self-contained.
    expect(screen.queryByText(/What should become this project's source/i)).toBeNull()

    fireEvent.click(screen.getByText(/Linked target/i))
    expect(linkedTarget().getAttribute("data-checked")).toBe("")
    expect(screen.getByText(/creating a/i)).toBeTruthy()
    expect(screen.getByText("Upstream project")).toBeTruthy()
    expect(screen.getByText(/What should become this project's source/i)).toBeTruthy()
    expect(screen.getByTestId("create-extra-lang-input")).toBeTruthy()

    fireEvent.click(screen.getByText(/Self-contained/i))
    expect(selfContained().getAttribute("data-checked")).toBe("")
    expect(screen.getByText(/import a/i)).toBeTruthy()
    expect(screen.getByText("Upstream project")).toBeTruthy()
    expect(screen.getByTestId("create-extra-lang-input")).toBeTruthy()
  })
  // Media redesign slice 1 (Sam, Oct 22): each target language picks what it
  // delivers, preset to Text.
  it("lets each target language pick what it delivers, every one starting at Text", async () => {
    openDialogWithBasics({ target: "Swahili" })
    addExtraLanguage("French")
    expect(screen.getByTestId("create-target-lang-delivers-0")).toHaveTextContent("Text")
    expect(screen.getByTestId("create-target-lang-delivers-1")).toHaveTextContent("Text")

    const user = userEvent.setup()
    await user.click(screen.getByRole("combobox", { name: "What Swahili delivers" }))
    await user.click(await screen.findByRole("option", { name: "Audio" }))
    expect(screen.getByTestId("create-target-lang-delivers-0")).toHaveTextContent("Audio")

    await screen.findByTestId("project-create-destination") // AQU-1352: submit waits for targets
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))
    await waitFor(() => {
      expect(mockCreateProjectLane).toHaveBeenCalledTimes(2)
    })
    expect(mockCreateProjectLane.mock.calls.map((call) => call[2])).toEqual([
      { name: "", language: "Swahili", delivers: "audio" },
      { name: "", language: "French", delivers: "text" },
    ])
  })

  it("gives each pasted overflow language its own choice, preset to Text", async () => {
    openDialogWithBasics()
    fillToBoxLimit()
    fireEvent.change(screen.getByTestId("create-bulk-target-langs"), {
      target: { value: "Swahili, Yoruba" },
    })
    const list = screen.getByTestId("create-bulk-target-langs-delivers")
    expect(list.querySelectorAll("li")).toHaveLength(2)
    expect(screen.getByRole("combobox", { name: "What Swahili delivers" })).toHaveTextContent("Text")
    expect(screen.getByRole("combobox", { name: "What Yoruba delivers" })).toHaveTextContent("Text")

    const user = userEvent.setup()
    await user.click(screen.getByRole("combobox", { name: "What Yoruba delivers" }))
    await user.click(await screen.findByRole("option", { name: "Text and audio" }))

    await screen.findByTestId("project-create-destination")
    fireEvent.click(screen.getByRole("button", { name: /Create project/i }))
    await waitFor(() => {
      expect(mockCreateProjectLane).toHaveBeenCalledTimes(12)
    })
    const calls = mockCreateProjectLane.mock.calls.map((call) => call[2])
    expect(calls.slice(-2)).toEqual([
      { name: "", language: "Swahili", delivers: "text" },
      { name: "", language: "Yoruba", delivers: "text_and_audio" },
    ])
  })
})

// AQU-2260 (Sam, Oct 29): the language fields' (i) opens its text in place,
// under the label, on click — and closes on a second click. No hover.
describe("ProjectCreateDialog — the language fields' (i) (AQU-2260)", () => {
  it("opens what you can enter, under the label, on click, and shuts it again", async () => {
    render(<ProjectCreateDialog onCreated={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: /new project/i }))
    // The wizard asks where the project comes from first (AQU-2105).
    fireEvent.click(screen.getByTestId("project-source-scratch"))
    const [sourceInfo] = screen.getAllByRole("button", { name: "What can I enter here?" })
    await userEvent.setup().hover(sourceInfo!)
    expect(screen.queryByRole("tooltip")).toBeNull()
    expect(sourceInfo).toHaveAttribute("aria-expanded", "false")
    const note = document.getElementById(sourceInfo!.getAttribute("aria-controls")!)!
    expect(note).toHaveAttribute("data-open", "false")
    fireEvent.click(sourceInfo!)
    expect(sourceInfo).toHaveAttribute("aria-expanded", "true")
    expect(note).toHaveAttribute("data-open", "true")
    expect(note).toHaveTextContent(/Type a language name or a description/)
    fireEvent.click(sourceInfo!)
    expect(note).toHaveAttribute("data-open", "false")
  })
})
