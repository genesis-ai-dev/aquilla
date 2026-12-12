import "fake-indexeddb/auto"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { LocalFolderSyncCard } from "./LocalFolderSyncCard"
import { _resetLocalFolderSyncStoreForTests, upsertLocalFolderLink } from "@/lib/local-folder-sync/store"
import { DEFAULT_OUTPUT_TEMPLATE } from "@/lib/local-folder-sync/path-template"

vi.mock("@/lib/local-folder-sync/adapter", () => ({
  isLocalFolderSyncSupported: vi.fn(() => true),
  pickLocalFolder: vi.fn(),
  createAdapterForLink: vi.fn(async () => null),
}))

import { isLocalFolderSyncSupported } from "@/lib/local-folder-sync/adapter"

const baseProps = {
  projectId: "proj-local-test",
  projectName: "Genesis",
  username: "alice",
  sourceLanguage: "en",
  targetLanguage: "fr",
  getToken: async () => "tok",
}

describe("LocalFolderSyncCard", () => {
  beforeEach(async () => {
    await _resetLocalFolderSyncStoreForTests()
    vi.mocked(isLocalFolderSyncSupported).mockReturnValue(true)
  })

  it("shows an unsupported notice on browsers without File System Access API", async () => {
    vi.mocked(isLocalFolderSyncSupported).mockReturnValue(false)
    render(<LocalFolderSyncCard {...baseProps} />)
    expect(await screen.findByTestId("local-folder-sync-unsupported")).toBeInTheDocument()
  })

  it("renders linked folder controls, live template preview, and rejects unsafe path templates", async () => {
    await upsertLocalFolderLink({
      id: "link-1",
      projectId: "proj-local-test",
      projectName: "Genesis",
      folderName: "TranslationDocs",
      folderPath: "/Users/alice/TranslationDocs",
      backend: "tauri",
      enabled: true,
      includeSubfolders: true,
      writeBackEnabled: true,
      outputTemplate: DEFAULT_OUTPUT_TEMPLATE,
      validatedOnly: false,
      targetLangs: [],
      fileMappings: {},
      createdAt: "2026-12-02T00:00:00.000Z",
    })

    render(<LocalFolderSyncCard {...baseProps} />)

    expect(await screen.findByTestId("local-folder-sync-linked")).toBeInTheDocument()
    expect(screen.getByTestId("local-folder-name")).toHaveTextContent("TranslationDocs")
    expect(screen.getByTestId("local-folder-preset-trigger")).toHaveTextContent(
      DEFAULT_OUTPUT_TEMPLATE,
    )
    expect(screen.getByTestId("local-folder-preset-trigger")).not.toHaveTextContent(
      "subfolder-suffix",
    )
    expect(screen.getByTestId("local-folder-template-preview")).toHaveTextContent(
      "translations/genesis_fr.usfm",
    )

    const input = screen.getByTestId("local-folder-template-input")
    fireEvent.change(input, { target: { value: "../escape/{file}" } })
    await waitFor(() => {
      expect(screen.getByTestId("local-folder-template-error")).toHaveTextContent("..")
    })
  })
})
