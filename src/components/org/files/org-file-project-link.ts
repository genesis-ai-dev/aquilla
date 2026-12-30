import {
  orgFileStem,
  type OrgFileNodeDto,
} from "../../../../shared/org-files"
import { fetchOrgFileContent } from "@/components/org/files/org-files-api"
import { importFile } from "@/lib/import"
import { fetchProjectFiles } from "@/lib/sync/cells-read"
import type { FileSummary } from "@/lib/sync/cells-read-types"
import { announceProjectRecordChanged } from "@/lib/sync/project-record-changed"
import { fetchSyncToken } from "@/lib/sync/sync-token"

export interface SyncOrgFilesResult {
  linked: number
  alreadyPresent: number
  failed: string[]
}

/**
 * Collect all active (non-archived) file nodes that should be materialized into a
 * project when linking a file or folder.
 */
export function collectOrgFilesForProjectLink(
  nodes: readonly OrgFileNodeDto[],
  nodeId: string,
): OrgFileNodeDto[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const target = byId.get(nodeId)
  if (!target) return []
  if (target.kind === "file") {
    return target.archivedAt == null ? [target] : []
  }

  const out: OrgFileNodeDto[] = []
  const visited = new Set<string>()
  const walk = (folderId: string) => {
    if (visited.has(folderId)) return
    visited.add(folderId)
    for (const child of nodes) {
      if (child.parentId !== folderId) continue
      if (child.kind === "file") {
        if (child.archivedAt == null) out.push(child)
      } else {
        walk(child.id)
      }
    }
  }
  walk(target.id)
  return out
}

/**
 * Import any org files not yet materialized in the target project so they show up
 * immediately as linked files in the project sidebar.
 */
export async function syncOrgFilesToProject(args: {
  jwt: string
  orgId: number
  projectId: string
  projectName?: string
  author: string
  files: readonly OrgFileNodeDto[]
}): Promise<SyncOrgFilesResult> {
  if (args.files.length === 0) {
    return { linked: 0, alreadyPresent: 0, failed: [] }
  }

  let existing: FileSummary[]
  try {
    const tokenRes = await fetchSyncToken(
      args.jwt,
      args.projectId,
      "__org-file-link__",
      { projectName: args.projectName },
    )
    existing = await fetchProjectFiles(args.projectId, tokenRes.token)
  } catch {
    existing = []
  }

  const linkedNodeIds = new Set<string>()
  const existingNames = new Set<string>()
  const existingStems = new Set<string>()
  for (const row of existing) {
    if (row.orgFileLink?.nodeId) linkedNodeIds.add(row.orgFileLink.nodeId)
    existingNames.add(row.name.trim().toLowerCase())
    existingStems.add(orgFileStem(row.name))
  }

  const getToken = async (fileId: string): Promise<string | null> => {
    const res = await fetchSyncToken(args.jwt, args.projectId, fileId, {
      projectName: args.projectName,
    })
    return res.token
  }

  let linked = 0
  let alreadyPresent = 0
  const failed: string[] = []

  for (const node of args.files) {
    const lowerName = node.name.trim().toLowerCase()
    const stem = orgFileStem(node.name)
    if (
      linkedNodeIds.has(node.id) ||
      existingNames.has(lowerName) ||
      (stem.length > 0 && existingStems.has(stem))
    ) {
      alreadyPresent += 1
      continue
    }

    try {
      const bytes = await fetchOrgFileContent(args.jwt, args.orgId, node.id)
      const file = new File([bytes], node.name, {
        type: node.mimeType ?? "application/octet-stream",
      })
      const origin: Record<string, unknown> = {
        kind: "org-file",
        orgId: args.orgId,
        nodeId: node.id,
        versionNumber: node.versionNumber,
      }
      await importFile(file, {
        projectId: args.projectId,
        author: args.author,
        identityToken: args.jwt,
        getToken,
        origins: new Map([
          [lowerName, origin],
          ["*", origin],
        ]),
      })
      linked += 1
      linkedNodeIds.add(node.id)
      existingNames.add(lowerName)
      if (stem.length > 0) existingStems.add(stem)
    } catch {
      failed.push(node.name)
    }
  }

  if (linked > 0) {
    announceProjectRecordChanged(args.projectId)
  }

  return { linked, alreadyPresent, failed }
}
