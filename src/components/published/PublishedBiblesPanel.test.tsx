import { describe, it, expect, beforeEach, vi } from "vitest"
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react"
import { PublishedBiblesPanel } from "./PublishedBiblesPanel"
import { enqueueEvents } from "@/lib/sync/events-emit"
import { publishFile } from "@/lib/published/api"

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "test-jwt", username: "test-user" } }),
}))
vi.mock("@/lib/sync/events-emit", () => ({ enqueueEvents: vi.fn(async () => []) }))
vi.mock("@/lib/sync/sync-token", () => ({ fetchSyncToken: async () => ({ token: "sync" }) }))
vi.mock("@/lib/sync/comments-read", () => ({ fetchCommentsForProject: async () => [] }))
vi.mock("@/lib/published/api", () => ({
  listPublished: async () => ({
    files: [{ fileId: "mark", name: "Mark" }, { fileId: "luke", name: "Luke" }],
    languages: [{ laneId: "en", name: "English" }], published: [],
  }),
  reviewUrl: async () => "https://seedbible.org/?annotationRecordKey=team",
  fetchNotes: async () => [{
    id: "id", fileId: "mark", cellId: "v1", ref: "MRK 1:1", html: "<p>Check</p>", replyTo: null,
  }],
  seedBibleUrl: () => "https://seedbible.org",
  publishFile: vi.fn(async () => ({ name: "Test", selection: ["mark"], token: "abc", reviewEnabled: true, approvedOnly: true, license: null })),
}))

beforeEach(() => {
  cleanup()
})

describe("PublishedBiblesPanel", () => {
  it("selects Entire Bible by default, reveals files when Select books is chosen, and publishes the selected file", async () => {
    render(<PublishedBiblesPanel projectId="p1" />)

    // Entire Bible radio is selected by default
    const entireBibleRadio = await screen.findByRole("radio", { name: "Entire Bible" })
    expect(entireBibleRadio).toBeChecked()
    expect(screen.getByRole("radio", { name: "Select books" })).not.toBeChecked()

    // No file checkboxes yet
    expect(screen.queryByRole("checkbox", { name: "Mark" })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox", { name: "Luke" })).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText("Bible name"), { target: { value: "Test" } })
    fireEvent.click(screen.getByRole("radio", { name: "Select books" }))

    // File checkboxes appear
    const markCheckbox = await screen.findByRole("checkbox", { name: "Mark" })
    const lukeCheckbox = screen.getByRole("checkbox", { name: "Luke" })
    expect(markCheckbox).toBeInTheDocument()
    expect(lukeCheckbox).toBeInTheDocument()

    // Publish button is disabled with no selection
    const publishButton = screen.getByRole("button", { name: /publish/i })
    expect(publishButton).toBeDisabled()

    // Select Mark and publish
    fireEvent.click(markCheckbox)
    expect(publishButton).toBeEnabled()
    fireEvent.click(publishButton)

    await waitFor(() => {
      expect(publishFile).toHaveBeenCalledTimes(1)
      expect(publishFile).toHaveBeenCalledWith("test-jwt", "p1", { selection: ["mark"], laneId: "en", name: "Test", approvedOnly: true, license: null })
    })
    fireEvent.click(await screen.findByRole("button", { name: /show review link/i }))
    const optIn = await screen.findByRole("checkbox", { name: /Import new verse notes/ })
    expect(enqueueEvents).not.toHaveBeenCalled()
    fireEvent.click(optIn)
    await waitFor(() => expect(enqueueEvents).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: "comment.create", projectId: "p1", fileId: "mark", cellId: "v1",
        payload: expect.objectContaining({ body: "Seed Bible · MRK 1:1\nCheck" }),
      }),
    ]))
    fireEvent.click(optIn)
  })

  it("publishes unapproved verses only after the publisher unticks the box", async () => {
    vi.mocked(publishFile).mockClear()
    render(<PublishedBiblesPanel projectId="p1" />)
    fireEvent.click(await screen.findByRole("checkbox", { name: "Approved verses only" }))
    fireEvent.change(screen.getByLabelText("Bible name"), { target: { value: "Test" } })
    fireEvent.click(screen.getByRole("button", { name: /publish/i }))
    await waitFor(() => expect(publishFile).toHaveBeenCalledWith("test-jwt", "p1",
      { selection: null, laneId: "en", name: "Test", approvedOnly: false, license: null }))
  })
})
