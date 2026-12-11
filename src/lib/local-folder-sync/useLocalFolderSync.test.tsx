import "fake-indexeddb/auto"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import type { LocalFileEntry, LocalFolderAdapter } from "./adapter"
import { _resetLocalFolderSyncStoreForTests, getLocalFolderLinkForProject } from "./store"
import { useLocalFolderSync } from "./useLocalFolderSync"

const memoryFiles = new Map<string, { bytes: Uint8Array; mtimeMs: number }>()

function makeAdapter(): LocalFolderAdapter {
  return {
    backend: "web-fsa",
    ensurePermission: async () => "granted",
    async listFiles({ includeSubfolders, isIgnored }) {
      const out: LocalFileEntry[] = []
      for (const [relPath, f] of memoryFiles.entries()) {
        if (!includeSubfolders && relPath.includes("/")) continue
        if (isIgnored(relPath)) continue
        out.push({ relPath, size: f.bytes.byteLength, mtimeMs: f.mtimeMs })
      }
      return out.sort((a, b) => a.relPath.localeCompare(b.relPath))
    },
    async readFile(relPath) {
      const f = memoryFiles.get(relPath)
      if (!f) throw new Error(`ENOENT: ${relPath}`)
      return f.bytes
    },
    async writeFile(relPath, bytes) {
      memoryFiles.set(relPath, { bytes, mtimeMs: Date.now() })
    },
    watch: () => () => {},
  }
}

vi.mock("./adapter", () => ({
  isLocalFolderSyncSupported: () => true,
  pickLocalFolder: vi.fn(async () => ({
    backend: "web-fsa" as const,
    folderName: "qa-folder",
  })),
  createAdapterForLink: vi.fn(async () => makeAdapter()),
}))

const importFileMock = vi.fn()
vi.mock("@/lib/import", () => ({
  importFile: (...args: unknown[]) => importFileMock(...args),
}))

vi.mock("./export-file", () => ({
  exportFileForLocalSync: vi.fn(async () => null),
}))

describe("useLocalFolderSync cross-instance serialization", () => {
  beforeEach(async () => {
    await _resetLocalFolderSyncStoreForTests()
    memoryFiles.clear()
    memoryFiles.set("books/sample.usfm", {
      bytes: new TextEncoder().encode("\\id GEN\n\\c 1\n\\v 1 In the beginning"),
      mtimeMs: 1000,
    })
    importFileMock.mockReset()
    let counter = 0
    importFileMock.mockImplementation(async (file: File) => {
      // Yield across microtasks so concurrent hook instances overlap if unlocked.
      await new Promise((r) => setTimeout(r, 25))
      counter += 1
      return {
        refs: [{ id: `file-${counter}`, name: file.name }],
        speakerPairs: [],
      }
    })
  })

  it("imports each file only once when dialog linkFolder() and workspace watcher overlap", async () => {
    const sharedOpts = {
      projectId: "proj-dup-guard",
      projectName: "QA Project",
      username: "qa-bot",
      sourceLanguage: "en",
      targetLanguage: "fr",
      getToken: async () => "tok",
    }

    // Mount ProjectWorkspace's watcher host AND ImportDialog's card hook together.
    const workspace = renderHook(() => useLocalFolderSync({ ...sharedOpts, runWatcher: true }))
    const dialog = renderHook(() => useLocalFolderSync({ ...sharedOpts, runWatcher: false }))

    await waitFor(() => {
      expect(workspace.result.current.loading).toBe(false)
      expect(dialog.result.current.loading).toBe(false)
    })

    await act(async () => {
      await dialog.result.current.linkFolder()
    })

    // Wait for both hook passes (dialog immediate pass + workspace mount pass) to settle.
    await waitFor(
      async () => {
        const stored = await getLocalFolderLinkForProject("proj-dup-guard")
        expect(stored?.fileMappings["books/sample.usfm"]?.fileId).toBe("file-1")
        expect(workspace.result.current.link?.fileMappings["books/sample.usfm"]?.fileId).toBe("file-1")
        expect(workspace.result.current.state.status).toBe("watching")
      },
      { timeout: 3000 },
    )

    // Regression: previously both hooks raced and imported sample.usfm twice!
    expect(importFileMock).toHaveBeenCalledTimes(1)
  })

  it("retries once on a transient Failed to fetch error and lands in watching state", async () => {
    let attempts = 0
    importFileMock.mockImplementation(async (file: File) => {
      attempts += 1
      if (attempts === 1) {
        throw new TypeError("Failed to fetch")
      }
      return {
        refs: [{ id: "file-retry-ok", name: file.name }],
        speakerPairs: [],
      }
    })

    const { result } = renderHook(() =>
      useLocalFolderSync({
        projectId: "proj-retry-fetch",
        projectName: "Retry Project",
        username: "qa-bot",
        sourceLanguage: "en",
        targetLanguage: "fr",
        getToken: async () => "tok",
        runWatcher: false,
      }),
    )

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    await act(async () => {
      await result.current.linkFolder()
    })

    await waitFor(
      () => {
        expect(result.current.link?.fileMappings["books/sample.usfm"]?.fileId).toBe("file-retry-ok")
        expect(result.current.state.status).toBe("watching")
        expect(result.current.state.lastError).toBeNull()
      },
      { timeout: 3000 },
    )
    expect(attempts).toBe(2)
  })
})
