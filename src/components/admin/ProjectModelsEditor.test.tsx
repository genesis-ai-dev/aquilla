/**
 * ProjectModelsEditor — per-project model pins in the admin console.
 *
 * WHY these behaviours are pinned: a pin changes which model a project spends
 * the platform key on, so one click must save exactly one role of one project,
 * the editor must show what is in force (pinned projects are never hidden
 * behind the search box), and each save must hand the settings row's new
 * version back to the form that shares it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react"
import { ProjectModelsEditor } from "./ProjectModelsEditor"
import { shortModelLabel } from "@/lib/admin/model-label"
import type { AdminProjectModel } from "@/lib/frontier/admin-project-models"

vi.mock("@/lib/frontier/admin-project-models", () => ({
  getAdminProjectModels: vi.fn(),
  setAdminProjectModel: vi.fn(),
}))
import { getAdminProjectModels, setAdminProjectModel } from "@/lib/frontier/admin-project-models"
const mockList = vi.mocked(getAdminProjectModels)
const mockSet = vi.mocked(setAdminProjectModel)

const LUNA = "openai/gpt-5.6-luna"
const SOL = "openai/gpt-6.1-sol"
const ALLOWED = [LUNA, SOL]

const project = (over: Partial<AdminProjectModel> & { id: string; name: string }): AdminProjectModel => ({
  orgName: null,
  archived: false,
  chatModel: null,
  agentModel: null,
  ...over,
})

const PROJECTS = [
  project({ id: "p-luke", name: "Luke Tzotzil", orgName: "Highlands", chatModel: SOL }),
  project({ id: "p-mark", name: "Mark Limbu" }),
  project({ id: "p-john", name: "John Vwanji" }),
]

function renderEditor(onVersionChange = vi.fn()) {
  render(
    <ProjectModelsEditor
      jwt="jwt"
      allowedModels={ALLOWED}
      chatDefault={LUNA}
      agentDefault={LUNA}
      onVersionChange={onVersionChange}
    />,
  )
  return onVersionChange
}

const roleGroup = (role: "Chat" | "Agent", projectName: string) =>
  screen.getByRole("group", { name: `${role} model for ${projectName}` })

const pressed = (group: HTMLElement) =>
  within(group)
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent)

beforeEach(() => {
  vi.clearAllMocks()
  mockList.mockResolvedValue({ version: 5, projects: PROJECTS })
})

describe("ProjectModelsEditor", () => {
  it("lists pinned projects without a search, showing what each role runs on", async () => {
    renderEditor()
    await screen.findByText("Luke Tzotzil")

    expect(pressed(roleGroup("Chat", "Luke Tzotzil"))).toEqual(["gpt-6.1-sol"])
    expect(pressed(roleGroup("Agent", "Luke Tzotzil"))).toEqual(["Platform default"])
    // Unpinned projects stay out of the way until searched for.
    expect(screen.queryByText("Mark Limbu")).toBeNull()
  })

  it("one click pins that role of that project and reports the new settings version", async () => {
    mockSet.mockResolvedValue({ projectId: "p-mark", chatModel: null, agentModel: SOL, version: 6 })
    const onVersionChange = renderEditor()
    await screen.findByText("Luke Tzotzil")

    fireEvent.change(screen.getByLabelText("Find a project to pin"), { target: { value: "limbu" } })
    fireEvent.click(within(roleGroup("Agent", "Mark Limbu")).getByRole("button", { name: "gpt-6.1-sol" }))

    await waitFor(() => expect(mockSet).toHaveBeenCalledWith("jwt", "p-mark", "agentModel", SOL))
    await waitFor(() => expect(onVersionChange).toHaveBeenCalledWith(6))
    expect(pressed(roleGroup("Agent", "Mark Limbu"))).toEqual(["gpt-6.1-sol"])
    // It moved to the pinned list: that is not a failed search.
    expect(screen.queryByText(/No unpinned project matches/)).toBeNull()
    // Now pinned, so it stays listed once the search is cleared.
    fireEvent.change(screen.getByLabelText("Find a project to pin"), { target: { value: "" } })
    expect(screen.getByText("Mark Limbu")).toBeTruthy()
  })

  it("Platform default clears the pin, and an unpinned project leaves the list", async () => {
    mockSet.mockResolvedValue({ projectId: "p-luke", chatModel: null, agentModel: null, version: 6 })
    renderEditor()
    await screen.findByText("Luke Tzotzil")

    fireEvent.click(within(roleGroup("Chat", "Luke Tzotzil")).getByRole("button", { name: "Platform default" }))

    await waitFor(() => expect(mockSet).toHaveBeenCalledWith("jwt", "p-luke", "chatModel", null))
    await waitFor(() => expect(screen.queryByText("Luke Tzotzil")).toBeNull())
    expect(screen.getByText(/No project is pinned/)).toBeTruthy()
  })

  it("clicking the chip already in force saves nothing", async () => {
    renderEditor()
    await screen.findByText("Luke Tzotzil")
    fireEvent.click(within(roleGroup("Chat", "Luke Tzotzil")).getByRole("button", { name: "gpt-6.1-sol" }))
    fireEvent.click(within(roleGroup("Agent", "Luke Tzotzil")).getByRole("button", { name: "Platform default" }))
    expect(mockSet).not.toHaveBeenCalled()
  })

  it("shows the server's reason and keeps the old pin when a save is refused", async () => {
    mockSet.mockRejectedValue(new Error('chatModel "x" is not in the allowed-models list.'))
    const onVersionChange = renderEditor()
    await screen.findByText("Luke Tzotzil")

    fireEvent.click(within(roleGroup("Chat", "Luke Tzotzil")).getByRole("button", { name: "gpt-5.6-luna" }))

    expect(await screen.findByText(/not in the allowed-models list/)).toBeTruthy()
    expect(pressed(roleGroup("Chat", "Luke Tzotzil"))).toEqual(["gpt-6.1-sol"])
    expect(onVersionChange).not.toHaveBeenCalled()
  })

  it("search matches the org name too and says when nothing matches", async () => {
    renderEditor()
    await screen.findByText("Luke Tzotzil")
    const search = screen.getByLabelText("Find a project to pin")

    fireEvent.change(search, { target: { value: "vwanji" } })
    expect(screen.getByText("John Vwanji")).toBeTruthy()
    expect(screen.queryByText("Mark Limbu")).toBeNull()

    fireEvent.change(search, { target: { value: "zzz" } })
    expect(screen.getByText(/No unpinned project matches/)).toBeTruthy()
  })

  it("still shows a pin that has fallen out of the allowed list", async () => {
    mockList.mockResolvedValue({
      version: 5,
      projects: [project({ id: "p-old", name: "Old Pin", chatModel: "legacy/retired-model" })],
    })
    renderEditor()
    await screen.findByText("Old Pin")
    expect(pressed(roleGroup("Chat", "Old Pin"))).toEqual(["retired-model"])
  })
})

describe("shortModelLabel", () => {
  it("drops the provider unless two models would then look alike", () => {
    expect(shortModelLabel("openai/gpt-6-luna", ["openai/gpt-6-luna", "anthropic/claude-haiku-4-5"])).toBe(
      "gpt-6-luna",
    )
    expect(shortModelLabel("azure/gpt-6-luna", ["openai/gpt-6-luna", "azure/gpt-6-luna"])).toBe(
      "azure/gpt-6-luna",
    )
  })
})
