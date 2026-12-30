import { describe, expect, it } from "vitest"
import {
  ancestors,
  computeMoveProjectDiff,
  connectedAncestor,
  deriveProjectChipCode,
  effectiveProjectIds,
  fileExtension,
  firstDescendantFileName,
  formatOrgFileBytes,
  hasAdminsOnlyAncestorOrSelf,
  moveDestinations,
  orgFileStem,
  parseOrgFileLink,
  projectChipColorIndex,
  refuseMove,
  sanitizeOrgFileName,
  subtreeIds,
  type OrgFileNodeDto,
} from "./org-files"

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
    byteSize: null,
    mimeType: null,
    versionNumber: overrides.kind === "file" ? 1 : 0,
    updatedAt: "2026-12-16T00:00:00.000Z",
    updatedByName: null,
    archivedAt: null,
    uses: [],
    ...overrides,
  }
}

const TREE: OrgFileNodeDto[] = [
  node({
    id: "bss",
    name: "Bible-Study-Series",
    sourceProvider: "google_drive",
    uses: ["fr", "es"],
  }),
  node({
    id: "luke",
    parentId: "bss",
    name: "Luke",
    uses: ["ln"],
  }),
  node({
    id: "l1",
    parentId: "luke",
    kind: "file",
    name: "Luke-Study-01.docx",
  }),
  node({
    id: "not",
    name: "Partner-Study-Notes",
    sourceProvider: "google_drive",
    adminsOnly: true,
  }),
  node({
    id: "n1",
    parentId: "not",
    kind: "file",
    name: "Notes.docx",
  }),
  node({
    id: "hand",
    name: "Handouts",
    uses: ["es"],
  }),
  node({
    id: "sub",
    parentId: "hand",
    name: "Subfolder",
  }),
  node({
    id: "u1",
    kind: "file",
    name: "Key-Biblical-Terms-Brief.md",
    uses: ["fr"],
  }),
]

describe("shared/org-files", () => {
  it("resolves ancestors, connectedAncestor, and effectiveProjectIds with inheritance", () => {
    expect(ancestors(TREE, "l1").map((a) => a.id)).toEqual(["luke", "bss"])
    expect(connectedAncestor(TREE, "l1")?.id).toBe("bss")
    expect(connectedAncestor(TREE, "bss")).toBeUndefined()
    expect(effectiveProjectIds(TREE, "l1", ["fr", "es", "ln"])).toEqual(["fr", "es", "ln"])
    expect(hasAdminsOnlyAncestorOrSelf(TREE, "not")).toBe(true)
    expect(hasAdminsOnlyAncestorOrSelf(TREE, "n1")).toBe(true)
    expect(hasAdminsOnlyAncestorOrSelf(TREE, "l1")).toBe(false)
  })

  it.each([
    { label: "blocks moving item out of connected folder", id: "l1", to: null, expected: { reason: "connected_child", provider: "google_drive" } },
    { label: "blocks dropping root file into connected folder", id: "u1", to: "bss", expected: { reason: "connected_target", provider: "google_drive" } },
    { label: "blocks dropping root file into subfolder inside connected folder", id: "u1", to: "luke", expected: { reason: "connected_target", provider: "google_drive" } },
    { label: "blocks moving folder into itself", id: "hand", to: "hand", expected: { reason: "cycle" } },
    { label: "blocks moving folder into descendant", id: "hand", to: "sub", expected: { reason: "cycle" } },
    { label: "allows moving root file into plain folder", id: "u1", to: "hand", expected: null },
    { label: "allows moving connected root folder into plain folder", id: "bss", to: "hand", expected: null },
    { label: "allows moving nested plain folder back to root", id: "sub", to: null, expected: null },
  ])("refuseMove: $label", ({ id, to, expected }) => {
    expect(refuseMove(TREE, id, to)).toEqual(expected)
  })

  it("computes moveDestinations excluding connected folders and current parent", () => {
    expect(moveDestinations(TREE, "u1")).toEqual([
      { id: null, name: null },
      { id: "hand", name: "Handouts" },
      { id: "sub", name: "Subfolder" },
    ].filter((d) => d.id !== null))
    expect(moveDestinations(TREE, "sub")).toEqual([
      { id: null, name: null },
    ])
  })

  it("computes added and lost projects after moving between folders", () => {
    const movedIntoHandouts = TREE.map((n) =>
      n.id === "u1" ? { ...n, parentId: "hand" } : n,
    )
    expect(computeMoveProjectDiff(TREE, movedIntoHandouts, "u1", ["fr", "es", "ln"])).toEqual({
      added: ["es"],
      lost: [],
    })
    expect(computeMoveProjectDiff(movedIntoHandouts, TREE, "u1", ["fr", "es", "ln"])).toEqual({
      added: [],
      lost: ["es"],
    })
  })

  it("collects subtree IDs, descendant sample file name, chip codes, and sanitizes file names", () => {
    expect(subtreeIds(TREE, "bss").sort()).toEqual(["bss", "l1", "luke"])
    expect(firstDescendantFileName(TREE, "bss")).toBe("Luke-Study-01.docx")
    expect(firstDescendantFileName(TREE, "hand")).toBeNull()
    expect(deriveProjectChipCode("French Bible", "fr-FR")).toBe("FR")
    expect(deriveProjectChipCode("Spanish Study", null)).toBe("SP")
    expect(projectChipColorIndex("proj-1")).toBeGreaterThanOrEqual(0)
    expect(projectChipColorIndex("proj-1")).toBeLessThan(6)
    expect(sanitizeOrgFileName("folder/sub\\doc\u0007.docx")).toBe("doc .docx")
    expect(sanitizeOrgFileName("..")).toBe("file")
  })

  it("extracts stems, extensions, and formats byte counts", () => {
    expect(orgFileStem("path/to/Luke-Study-01.DOCX")).toBe("luke-study-01")
    expect(orgFileStem(".hidden")).toBe(".hidden")
    expect(fileExtension("Luke-Study-01.DOCX")).toBe("docx")
    expect(fileExtension("README")).toBeNull()
    expect(formatOrgFileBytes(null)).toBe("—")
    expect(formatOrgFileBytes(512)).toBe("512 B")
    expect(formatOrgFileBytes(4096)).toBe("4.0 KB")
    expect(formatOrgFileBytes(43008)).toBe("42 KB")
    expect(formatOrgFileBytes(1_572_864)).toBe("1.5 MB")
  })

  it("parses valid org-file origin metadata and ignores invalid payloads", () => {
    expect(
      parseOrgFileLink({ kind: "org-file", orgId: 7, nodeId: "node-1", versionNumber: 2 }),
    ).toEqual({ orgId: 7, nodeId: "node-1", versionNumber: 2 })
    expect(parseOrgFileLink({ kind: "google_drive", fileId: "abc" })).toBeUndefined()
    expect(parseOrgFileLink({ kind: "org-file", orgId: 0, nodeId: "n1" })).toBeUndefined()
    expect(parseOrgFileLink({ kind: "org-file", orgId: 3, nodeId: "  " })).toBeUndefined()
    expect(parseOrgFileLink(null)).toBeUndefined()
  })
})
