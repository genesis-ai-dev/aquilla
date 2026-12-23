// The organization font library's HTTP client (auth-worker/src/routes/org-fonts.ts).
//
// Font files are licensed to the organization. They are fetched with the
// signed-in person's token, held in memory for the page that draws with them,
// and written nowhere: not to IndexedDB, not into an export, not into a cache
// this code controls.

import type { OrgFontDto, OrgFontsPayload } from "../../../shared/org-fonts"
import { UserError } from "@/lib/errors/user-error"
import { FRONTIER_API_URL } from "@/lib/sync/sync-token"

async function throwIfError(res: Response): Promise<void> {
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "project")
}

/** `projectId` lets someone who is on a project, but not in its organization, read the faces its files need. */
function scope(projectId: string | undefined): string {
  return projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""
}

export async function fetchOrgFonts(
  jwt: string,
  orgId: number,
  projectId?: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgFontsPayload> {
  const res = await fetch(`${apiUrl}/api/v2/orgs/${orgId}/fonts${scope(projectId)}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  })
  await throwIfError(res)
  return (await res.json()) as OrgFontsPayload
}

export async function fetchOrgFontBytes(
  jwt: string,
  orgId: number,
  fontId: string,
  projectId?: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<ArrayBuffer> {
  const res = await fetch(
    `${apiUrl}/api/v2/orgs/${orgId}/fonts/${encodeURIComponent(fontId)}/file${scope(projectId)}`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  await throwIfError(res)
  return res.arrayBuffer()
}

/** The body is the file itself. The server reads the face's names from it; the file's own name is not sent. */
export async function uploadOrgFont(
  jwt: string,
  orgId: number,
  file: Blob,
  apiUrl: string = FRONTIER_API_URL,
): Promise<{ font: OrgFontDto; replaced: boolean }> {
  const res = await fetch(`${apiUrl}/api/v2/orgs/${orgId}/fonts`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/octet-stream" },
    body: file,
  })
  await throwIfError(res)
  return (await res.json()) as { font: OrgFontDto; replaced: boolean }
}

export async function deleteOrgFont(
  jwt: string,
  orgId: number,
  fontId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<void> {
  const res = await fetch(`${apiUrl}/api/v2/orgs/${orgId}/fonts/${encodeURIComponent(fontId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${jwt}` },
  })
  await throwIfError(res)
}
