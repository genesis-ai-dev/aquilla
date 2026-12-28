/**
 * Shared domain rules and wire types for Organization-level Files ("One tree").
 * Consumed by both `auth-worker` (authorization, validation, move checks) and
 * the SPA (`OrgFilesPage`, `OrgFilesTree`, `useOrgFileMove`).
 */

export type OrgFileSourceProvider = "google_drive" | "dropbox" | "box" | "local_folder"
export type OrgFileSourceStatus = "connected" | "lost"
export type OrgFileKind = "folder" | "file"

export interface OrgFileDiffSummary {
  added: number
  updated: number
  removed: number
  unitCount: number
  byteDelta: number
  unchanged: boolean
}

export interface OrgFileVersionDto {
  id: string
  nodeId: string
  versionNumber: number
  name: string
  byteSize: number
  contentSha256: string
  mimeType: string | null
  uploadedBy: number
  uploadedByName: string
  uploadedAt: string
  diffSummary: OrgFileDiffSummary | null
}

export interface OrgFileExportPreviewCellDto {
  id: string
  source: string
  sourceHtml: string | null
  translated: string
  translatedHtml: string | null
  type: string | null
  canonicalRef: string | null
  hidden: boolean
  metadata: Record<string, unknown> | null
}

export interface OrgFileExportPreviewRemovedDto {
  cellId: string
  canonicalRef: string | null
  metadata: Record<string, unknown> | null
}

export interface OrgFileExportPreviewPayload {
  linked: boolean
  projectId: string
  projectName: string
  fileId: string | null
  fileName: string
  fileType: string | null
  targetLanguage: string | null
  laneName: string | null
  translatedCount: number
  totalCount: number
  cells: OrgFileExportPreviewCellDto[]
  removedCells: OrgFileExportPreviewRemovedDto[]
}

export interface OrgFileNodeDto {
  id: string
  parentId: string | null
  kind: OrgFileKind
  name: string
  sourceProvider: OrgFileSourceProvider | null
  sourceStatus: OrgFileSourceStatus
  saveBack: boolean
  adminsOnly: boolean
  byteSize: number | null
  mimeType: string | null
  versionNumber: number
  updatedAt: string
  updatedByName: string | null
  archivedAt: string | null
  uses: string[]
}

export interface OrgFileProjectDto {
  id: string
  name: string
  code: string
  colorIndex: number
}

export interface OrgFilesPayload {
  nodes: OrgFileNodeDto[]
  projects: OrgFileProjectDto[]
  canManage: boolean
  archivedCount: number
}

export type MoveRefusal =
  | { reason: "connected_child"; provider: OrgFileSourceProvider }
  | { reason: "cycle" }
  | { reason: "connected_target"; provider: OrgFileSourceProvider }

export const ORG_FILE_CHIP_PALETTES = [
  {
    lightBg: "oklch(0.9 0.045 245)",
    lightBd: "oklch(0.76 0.045 245)",
    darkBg: "oklch(0.32 0.05 245)",
    darkBd: "oklch(0.48 0.06 245)",
  },
  {
    lightBg: "oklch(0.91 0.05 75)",
    lightBd: "oklch(0.76 0.05 75)",
    darkBg: "oklch(0.33 0.055 75)",
    darkBd: "oklch(0.49 0.06 75)",
  },
  {
    lightBg: "oklch(0.9 0.05 165)",
    lightBd: "oklch(0.76 0.05 165)",
    darkBg: "oklch(0.32 0.05 165)",
    darkBd: "oklch(0.48 0.06 165)",
  },
  {
    lightBg: "oklch(0.9 0.045 20)",
    lightBd: "oklch(0.76 0.045 20)",
    darkBg: "oklch(0.32 0.05 20)",
    darkBd: "oklch(0.48 0.06 20)",
  },
  {
    lightBg: "oklch(0.9 0.045 300)",
    lightBd: "oklch(0.76 0.045 300)",
    darkBg: "oklch(0.32 0.05 300)",
    darkBd: "oklch(0.48 0.06 300)",
  },
  {
    lightBg: "oklch(0.9 0.045 205)",
    lightBd: "oklch(0.76 0.045 205)",
    darkBg: "oklch(0.32 0.05 205)",
    darkBd: "oklch(0.48 0.06 205)",
  },
] as const

export function indexOrgFileNodes(
  nodes: readonly OrgFileNodeDto[],
): Map<string, OrgFileNodeDto> {
  return new Map(nodes.map((node) => [node.id, node]))
}

/** Return ancestor nodes from closest parent outward; cycle-guarded. */
export function ancestors(
  nodes: readonly OrgFileNodeDto[],
  id: string,
): OrgFileNodeDto[] {
  const byId = indexOrgFileNodes(nodes)
  const visited = new Set<string>([id])
  const result: OrgFileNodeDto[] = []
  let parentId = byId.get(id)?.parentId ?? null
  while (parentId && !visited.has(parentId)) {
    const parent = byId.get(parentId)
    if (!parent) break
    visited.add(parent.id)
    result.push(parent)
    parentId = parent.parentId
  }
  return result
}

/** Nearest ancestor connected to an external source provider, if any. */
export function connectedAncestor(
  nodes: readonly OrgFileNodeDto[],
  id: string,
): OrgFileNodeDto | undefined {
  return ancestors(nodes, id).find((node) => node.sourceProvider != null)
}

/** True when the node or any of its ancestors is restricted to org admins. */
export function hasAdminsOnlyAncestorOrSelf(
  nodes: readonly OrgFileNodeDto[],
  id: string,
): boolean {
  const byId = indexOrgFileNodes(nodes)
  const self = byId.get(id)
  if (!self) return false
  if (self.adminsOnly) return true
  return ancestors(nodes, id).some((node) => node.adminsOnly)
}

/** Ordered list of all project IDs active on `id` (direct + inherited from ancestors). */
export function effectiveProjectIds(
  nodes: readonly OrgFileNodeDto[],
  id: string,
  orderedProjectIds?: readonly string[],
): string[] {
  const byId = indexOrgFileNodes(nodes)
  const self = byId.get(id)
  if (!self) return []
  const chain = [self, ...ancestors(nodes, id)]
  const active = new Set<string>()
  for (const node of chain) {
    for (const pid of node.uses) active.add(pid)
  }
  if (orderedProjectIds) {
    return orderedProjectIds.filter((pid) => active.has(pid))
  }
  return [...active]
}

/** Check whether moving `id` under `toParentId` (`null` for root) is forbidden. */
export function refuseMove(
  nodes: readonly OrgFileNodeDto[],
  id: string,
  toParentId: string | null,
): MoveRefusal | null {
  const home = connectedAncestor(nodes, id)
  if (home?.sourceProvider) {
    return { reason: "connected_child", provider: home.sourceProvider }
  }
  if (toParentId === null) return null

  const byId = indexOrgFileNodes(nodes)
  const target = byId.get(toParentId)
  if (!target || target.kind !== "folder") {
    return { reason: "cycle" }
  }
  const targetChain = [target, ...ancestors(nodes, toParentId)]
  if (targetChain.some((node) => node.id === id)) {
    return { reason: "cycle" }
  }
  const connected = targetChain.find((node) => node.sourceProvider != null)
  if (connected?.sourceProvider) {
    return { reason: "connected_target", provider: connected.sourceProvider }
  }
  return null
}

export interface MoveDestinationOption {
  id: string | null
  name: string | null
}

/** Valid move destinations for `id`, excluding its current parent. */
export function moveDestinations(
  nodes: readonly OrgFileNodeDto[],
  id: string,
): MoveDestinationOption[] {
  const current = nodes.find((node) => node.id === id)
  if (!current) return []
  const options: MoveDestinationOption[] = [
    { id: null, name: null },
    ...nodes
      .filter((node) => node.kind === "folder" && !refuseMove(nodes, id, node.id))
      .map((node) => ({ id: node.id, name: node.name })),
  ]
  return options.filter((option) => option.id !== current.parentId)
}

/** Return project IDs gained and lost for `id` between two tree snapshots. */
export function computeMoveProjectDiff(
  beforeNodes: readonly OrgFileNodeDto[],
  afterNodes: readonly OrgFileNodeDto[],
  id: string,
  orderedProjectIds?: readonly string[],
): { added: string[]; lost: string[] } {
  const before = new Set(effectiveProjectIds(beforeNodes, id, orderedProjectIds))
  const after = new Set(effectiveProjectIds(afterNodes, id, orderedProjectIds))
  const added = [...after].filter((pid) => !before.has(pid))
  const lost = [...before].filter((pid) => !after.has(pid))
  return { added, lost }
}

/** Collect all descendant IDs of `folderId` (inclusive of `folderId`). */
export function subtreeIds(
  nodes: readonly OrgFileNodeDto[],
  folderId: string,
): string[] {
  const byParent = new Map<string | null, string[]>()
  for (const node of nodes) {
    const list = byParent.get(node.parentId)
    if (list) list.push(node.id)
    else byParent.set(node.parentId, [node.id])
  }
  const visited = new Set<string>()
  const queue = [folderId]
  while (queue.length > 0) {
    const next = queue.shift()!
    if (visited.has(next)) continue
    visited.add(next)
    for (const childId of byParent.get(next) ?? []) {
      queue.push(childId)
    }
  }
  return [...visited]
}

/** Return the first file name found anywhere beneath `folderId`, or null. */
export function firstDescendantFileName(
  nodes: readonly OrgFileNodeDto[],
  folderId: string,
): string | null {
  for (const node of nodes) {
    if (node.kind !== "file") continue
    if (ancestors(nodes, node.id).some((anc) => anc.id === folderId)) {
      return node.name
    }
  }
  return null
}

/** Derive a concise 2-char uppercase chip code from a project's target language or name. */
export function deriveProjectChipCode(
  name: string,
  targetLanguage?: string | null,
): string {
  const rawLang = targetLanguage?.trim() ?? ""
  if (rawLang) {
    const subtag = rawLang.split(/[-_]/)[0]?.replace(/[^A-Za-z0-9]/g, "") ?? ""
    if (subtag.length >= 2) {
      return subtag.slice(0, 2).toUpperCase()
    }
  }
  const letters = name.replace(/[^A-Za-z0-9]/g, "")
  if (letters.length >= 2) return letters.slice(0, 2).toUpperCase()
  if (letters.length === 1) return letters.toUpperCase()
  return "PR"
}

/** Deterministic palette index (0..5) for folder-shaped project chips. */
export function projectChipColorIndex(projectId: string): number {
  let hash = 0
  for (let i = 0; i < projectId.length; i += 1) {
    hash = (hash * 31 + projectId.charCodeAt(i)) >>> 0
  }
  return hash % ORG_FILE_CHIP_PALETTES.length
}

/** Strip directory separators and control characters from uploaded or renamed file/folder names. */
export function sanitizeOrgFileName(raw: string): string {
  const withoutControls = Array.from(raw, (ch) =>
    ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch,
  ).join("")
  const leaf = withoutControls.split(/[\\/]/).filter(Boolean).pop() ?? ""
  const trimmed = leaf.trim()
  if (trimmed === "." || trimmed === "..") return "file"
  return trimmed.slice(0, 200)
}

/** Lowercased filename without its final extension (used to match project files). */
export function orgFileStem(fileName: string): string {
  const leaf = fileName.split(/[\\/]/).pop() ?? fileName
  const trimmed = leaf.trim()
  const dot = trimmed.lastIndexOf(".")
  const stem = dot > 0 ? trimmed.slice(0, dot) : trimmed
  return stem.toLowerCase()
}

/** Lowercased file extension without leading dot, or null if absent. */
export function fileExtension(fileName: string): string | null {
  const leaf = fileName.split(/[\\/]/).pop() ?? fileName
  const dot = leaf.lastIndexOf(".")
  if (dot <= 0 || dot === leaf.length - 1) return null
  return leaf.slice(dot + 1).toLowerCase()
}

/** Human-readable byte size for file headers and version history rows. */
export function formatOrgFileBytes(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) {
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  }
  const mb = kb / 1024
  return `${mb.toFixed(1)} MB`
}

/** Provenance stamp written to `files.meta.aquillaImport.origin` when an org file is linked into a project. */
export interface OrgFileLinkMeta {
  orgId: number
  nodeId: string
  versionNumber?: number
}

/** Extract validated org-file link metadata from `aquillaImport.origin`, or undefined if absent/invalid. */
export function parseOrgFileLink(origin: unknown): OrgFileLinkMeta | undefined {
  if (!origin || typeof origin !== "object" || Array.isArray(origin)) {
    return undefined
  }
  const rec = origin as Record<string, unknown>
  if (rec.kind !== "org-file") return undefined
  const orgId =
    typeof rec.orgId === "number" && Number.isInteger(rec.orgId) && rec.orgId > 0
      ? rec.orgId
      : null
  const nodeId =
    typeof rec.nodeId === "string" && rec.nodeId.trim() ? rec.nodeId.trim() : null
  if (orgId == null || !nodeId) return undefined
  const versionNumber =
    typeof rec.versionNumber === "number" &&
    Number.isInteger(rec.versionNumber) &&
    rec.versionNumber >= 1
      ? rec.versionNumber
      : undefined
  return {
    orgId,
    nodeId,
    ...(versionNumber !== undefined ? { versionNumber } : {}),
  }
}
