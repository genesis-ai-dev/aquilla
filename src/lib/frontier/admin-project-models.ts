// Client for the platform-admin per-project model pins
// (/api/v2/admin/project-models). Same server gate as the rest of the admin
// surface: the worker enforces the admin allowlist and the elevation step.

import { FRONTIER_BASE } from "./auth"
import { fetchWithTimeout } from "./orgs"
import { UserError } from "@/lib/errors/user-error"

/** The two roles a project can be pinned on (mirrors auth-worker ProjectModelOverride). */
export type ProjectModelRole = "chatModel" | "agentModel"

export interface AdminProjectModel {
  id: string
  name: string
  orgName: string | null
  archived: boolean
  /** null = not pinned: the project uses the platform-wide model for the role. */
  chatModel: string | null
  agentModel: string | null
}

export interface AdminProjectModelsResponse {
  /** platform_settings version: pins share that row with the settings form. */
  version: number
  projects: AdminProjectModel[]
}

export interface AdminProjectModelSaved {
  projectId: string
  chatModel: string | null
  agentModel: string | null
  version: number
}

const authHeaders = (jwt: string): Record<string, string> => ({
  Authorization: `Bearer ${jwt}`,
})

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; error?: string }
    return body.message || body.error || `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

export async function getAdminProjectModels(jwt: string): Promise<AdminProjectModelsResponse> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/project-models`, {
    headers: authHeaders(jwt),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as AdminProjectModelsResponse
}

/** Pin one role of one project to `model`, or clear the pin with `null`. */
export async function setAdminProjectModel(
  jwt: string,
  projectId: string,
  role: ProjectModelRole,
  model: string | null,
): Promise<AdminProjectModelSaved> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/project-models/${encodeURIComponent(projectId)}`,
    {
      method: "PUT",
      headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ [role]: model }),
    },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as AdminProjectModelSaved
}
