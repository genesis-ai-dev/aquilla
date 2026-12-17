import type {
  OrgFileDiffSummary,
  OrgFileExportPreviewPayload,
  OrgFileNodeDto,
  OrgFilesPayload,
  OrgFileVersionDto,
} from "../../../../shared/org-files"
import { UserError } from "@/lib/errors/user-error"
import { FRONTIER_API_URL } from "@/lib/sync/sync-token"

async function throwIfError(res: Response): Promise<void> {
  if (!res.ok) {
    throw new UserError(res.status, await res.text().catch(() => ""), "project")
  }
}

export async function fetchOrgFiles(
  jwt: string,
  orgId: number,
  options: { includeArchived?: boolean } = {},
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFilesPayload> {
  const qs = options.includeArchived ? "?includeArchived=1" : ""
  const res = await fetch(`${apiUrl}/api/v2/orgs/${orgId}/files${qs}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  })
  await throwIfError(res)
  return (await res.json()) as OrgFilesPayload
}

export async function createOrgFolder(
  jwt: string,
  orgId: number,
  params: { name: string; parentId?: string | null },
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFileNodeDto> {
  const res = await fetch(`${apiUrl}/api/v2/orgs/${orgId}/files/folders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params),
  })
  await throwIfError(res)
  const data = (await res.json()) as { node: OrgFileNodeDto }
  return data.node
}

export async function uploadOrgFile(
  jwt: string,
  orgId: number,
  file: File,
  parentId?: string | null,
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFileNodeDto> {
  const form = new FormData()
  form.set("file", file)
  if (parentId) form.set("parentId", parentId)
  const res = await fetch(`${apiUrl}/api/v2/orgs/${orgId}/files/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  })
  await throwIfError(res)
  const data = (await res.json()) as { node: OrgFileNodeDto }
  return data.node
}

export async function fetchOrgFileVersions(
  jwt: string,
  orgId: number,
  nodeId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFileVersionDto[]> {
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}/versions`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  await throwIfError(res)
  const data = (await res.json()) as { versions: OrgFileVersionDto[] }
  return data.versions
}

export async function replaceOrgFileVersion(
  jwt: string,
  orgId: number,
  nodeId: string,
  file: File,
  diffSummary?: OrgFileDiffSummary | null,
  apiUrl: string = FRONTIER_API_URL,
): Promise<{ node: OrgFileNodeDto; version: OrgFileVersionDto }> {
  const form = new FormData()
  form.set("file", file)
  if (diffSummary) {
    form.set("diffSummary", JSON.stringify(diffSummary))
  }
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}/versions`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}` },
      body: form,
    },
  )
  await throwIfError(res)
  return (await res.json()) as { node: OrgFileNodeDto; version: OrgFileVersionDto }
}

export async function fetchOrgFileContent(
  jwt: string,
  orgId: number,
  nodeId: string,
  versionNumber?: number,
  apiUrl: string = FRONTIER_API_URL,
): Promise<ArrayBuffer> {
  const suffix =
    versionNumber != null
      ? `versions/${versionNumber}/content`
      : "content"
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}/${suffix}`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  await throwIfError(res)
  return res.arrayBuffer()
}

export async function setOrgFileArchived(
  jwt: string,
  orgId: number,
  nodeId: string,
  archived: boolean,
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFileNodeDto> {
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}/archive`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ archived }),
    },
  )
  await throwIfError(res)
  const data = (await res.json()) as { node: OrgFileNodeDto }
  return data.node
}

export async function fetchOrgFileExportPreview(
  jwt: string,
  orgId: number,
  nodeId: string,
  projectId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFileExportPreviewPayload> {
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}/projects/${encodeURIComponent(projectId)}/export-preview`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  await throwIfError(res)
  return (await res.json()) as OrgFileExportPreviewPayload
}

export async function moveOrgFileNode(
  jwt: string,
  orgId: number,
  nodeId: string,
  parentId: string | null,
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFileNodeDto> {
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}/move`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ parentId }),
    },
  )
  await throwIfError(res)
  const data = (await res.json()) as { node: OrgFileNodeDto }
  return data.node
}

export async function setOrgFileProjectUse(
  jwt: string,
  orgId: number,
  nodeId: string,
  projectId: string,
  enabled: boolean,
  apiUrl: string = FRONTIER_API_URL,
): Promise<string[]> {
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}/projects/${encodeURIComponent(projectId)}`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ enabled }),
    },
  )
  await throwIfError(res)
  const data = (await res.json()) as { ok: true; uses: string[] }
  return data.uses
}

export async function updateOrgFolderSettings(
  jwt: string,
  orgId: number,
  nodeId: string,
  patch: {
    saveBack?: boolean
    adminsOnly?: boolean
    name?: string
    reconnect?: boolean
  },
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFileNodeDto> {
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}/settings`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(patch),
    },
  )
  await throwIfError(res)
  const data = (await res.json()) as { node: OrgFileNodeDto }
  return data.node
}

export async function deleteOrgFileNode(
  jwt: string,
  orgId: number,
  nodeId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<void> {
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/files/${encodeURIComponent(nodeId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${jwt}` },
    },
  )
  await throwIfError(res)
}
