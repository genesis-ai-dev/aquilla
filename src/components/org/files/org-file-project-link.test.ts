import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OrgFileNodeDto } from "../../../../shared/org-files"
import {
  collectOrgFilesForProjectLink,
  syncOrgFilesToProject,
} from "./org-file-project-link"

const mockFetchOrgFileContent = vi.fn<() => Promise<ArrayBuffer>>()
const mockImportFile = vi.fn()
const mockFetchProjectFiles = vi.fn()
const mockFetchSyncToken = vi.fn()
const mockAnnounceProjectRecordChanged = vi.fn()

vi.mock("@/components/org/files/org-files-api", () => ({
  fetchOrgFileContent: (...args: unknown[]) =>
    mockFetchOrgFileContent(...(args as [])),
}))

vi.mock("@/lib/import", () => ({
  importFile: (...args: unknown[]) => mockImportFile(...args),
}))

vi.mock("@/lib/sync/cells-read", () => ({
  fetchProjectFiles: (...args: unknown[]) => mockFetchProjectFiles(...args),
}))

vi.mock("@/lib/sync/sync-token", () => ({
  fetchSyncToken: (...args: unknown[]) => mockFetchSyncToken(...args),
}))

vi.mock("@/lib/sync/project-record-changed", () => ({
  announceProjectRecordChanged: (...args: unknown[]) =>
    mockAnnounceProjectRecordChanged(...args),
}))

function node(
  overrides: Partial<OrgFileNodeDto> & Pick<OrgFileNodeDto, "id" | "name">,
): OrgFileNodeDto {
  return {
    parentId: null,
    kind: "folder",
    sourceProvider: null,
    sourceStatus: "connected",
    saveBack: true,
    adminsOnly: false,
    byteSize: 12,
    mimeType: "text/markdown",
    versionNumber: overrides.kind === "file" ? 1 : 0,
    updatedAt: "2026-12-16T00:00:00.000Z",
    updatedByName: "Alice",
    archivedAt: null,
    uses: [],
    ...overrides,
  }
}

describe("org-file-project-link", () => {
  beforeEach(() => {
    mockFetchOrgFileContent.mockReset()
    mockImportFile.mockReset()
    mockFetchProjectFiles.mockReset()
    mockFetchSyncToken.mockReset()
    mockAnnounceProjectRecordChanged.mockReset()
    mockFetchSyncToken.mockResolvedValue({ token: "sync-jwt" })
    mockFetchOrgFileContent.mockResolvedValue(
      new TextEncoder().encode("# Title\n\nBody").buffer,
    )
    mockImportFile.mockResolvedValue({ refs: [{ id: "f1", name: "Notes.md" }], speakerPairs: [] })
  })

  it("collects active file and descendant folder files while excluding archived files", () => {
    const nodes: OrgFileNodeDto[] = [
      node({ id: "folder-a", name: "Notes" }),
      node({ id: "sub", parentId: "folder-a", name: "Sub" }),
      node({ id: "f-live", parentId: "sub", kind: "file", name: "Live.md" }),
      node({
        id: "f-arch",
        parentId: "folder-a",
        kind: "file",
        name: "Old.md",
        archivedAt: "2026-12-16T01:00:00.000Z",
      }),
    ]
    expect(collectOrgFilesForProjectLink(nodes, "f-live").map((n) => n.id)).toEqual([
      "f-live",
    ])
    expect(collectOrgFilesForProjectLink(nodes, "f-arch")).toEqual([])
    expect(collectOrgFilesForProjectLink(nodes, "folder-a").map((n) => n.id)).toEqual([
      "f-live",
    ])
  })

  it("imports unlinked org files with org-file origin metadata and skips already-linked ones", async () => {
    mockFetchProjectFiles.mockResolvedValue([
      {
        fileId: "existing-1",
        projectId: "p-fr",
        name: "Already.md",
        fileType: "md",
        orgFileLink: { orgId: 1, nodeId: "f-already", versionNumber: 1 },
      },
    ])

    const already = node({ id: "f-already", kind: "file", name: "Already.md" })
    const fresh = node({
      id: "f-fresh",
      kind: "file",
      name: "New-Guide.md",
      versionNumber: 3,
    })

    const result = await syncOrgFilesToProject({
      jwt: "jwt",
      orgId: 1,
      projectId: "p-fr",
      projectName: "French",
      author: "alice",
      files: [already, fresh],
    })

    expect(result).toEqual({ linked: 1, alreadyPresent: 1, failed: [] })
    expect(mockImportFile).toHaveBeenCalledTimes(1)
    const [importedFile, ctx] = mockImportFile.mock.calls[0]
    expect(importedFile.name).toBe("New-Guide.md")
    expect(ctx.projectId).toBe("p-fr")
    expect(ctx.origins.get("*")).toEqual({
      kind: "org-file",
      orgId: 1,
      nodeId: "f-fresh",
      versionNumber: 3,
    })
    expect(mockAnnounceProjectRecordChanged).toHaveBeenCalledWith("p-fr")
  })
})
