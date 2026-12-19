// Per-project model pins.
//
// A platform admin can pin one project to a different model than the
// platform-wide default, separately for chat/drafting and for the agent. The
// pins live in platform_settings.projectModels, so the chat/agent hot path
// reads them from the same cached settings it already loads (no extra query)
// and the admin console is the only writer.
//
// Precedence at every read site: the project's pin, then the admin-set
// platform model, then the env var, then the hardcoded default.

import type { Env } from "../types"
import {
  loadPlatformSettings,
  savePlatformSettings,
  type PlatformSettings,
  type PlatformSettingsRecord,
  type ProjectModelOverride,
} from "./platform-settings"

/** The model pinned for this project's default chat/drafting requests, if any. */
export function projectChatModel(
  settings: PlatformSettings,
  projectId: string | null | undefined,
): string | undefined {
  if (!projectId) return undefined
  return settings.projectModels?.[projectId]?.chatModel || undefined
}

/** The model pinned for this project's agent work, if any. */
export function projectAgentModel(
  settings: PlatformSettings,
  projectId: string | null | undefined,
): string | undefined {
  if (!projectId) return undefined
  return settings.projectModels?.[projectId]?.agentModel || undefined
}

/**
 * A change to one project's pins. `undefined` leaves a role as it is; `null`
 * or "" clears it back to the platform-wide model.
 */
export interface ProjectModelChange {
  chatModel?: string | null
  agentModel?: string | null
}

/** Apply `change` to one project's entry; drops the entry once it is empty. */
export function applyProjectModelChange(
  current: Record<string, ProjectModelOverride> | undefined,
  projectId: string,
  change: ProjectModelChange,
): Record<string, ProjectModelOverride> {
  const next: Record<string, ProjectModelOverride> = { ...(current ?? {}) }
  const entry: ProjectModelOverride = { ...(next[projectId] ?? {}) }
  for (const role of ["chatModel", "agentModel"] as const) {
    const value = change[role]
    if (value === undefined) continue
    if (value) entry[role] = value
    else delete entry[role]
  }
  if (Object.keys(entry).length > 0) next[projectId] = entry
  else delete next[projectId]
  return next
}

const MAX_SAVE_ATTEMPTS = 4

/**
 * Persist a change to one project's pins. The whole settings row shares one
 * optimistic version, so a concurrent save elsewhere in the console would
 * otherwise bounce this one-click change: re-read and retry instead, which is
 * safe because the change only touches this project's entry.
 */
export async function saveProjectModelChange(
  env: Env,
  projectId: string,
  change: ProjectModelChange,
  userId: number,
): Promise<PlatformSettingsRecord | null> {
  for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt += 1) {
    const current = await loadPlatformSettings(env)
    const projectModels = applyProjectModelChange(
      current.settings.projectModels,
      projectId,
      change,
    )
    const saved = await savePlatformSettings(env, { projectModels }, current.version, userId)
    if (saved.ok) return saved.record
  }
  return null
}
