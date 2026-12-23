import { KeyedError } from "@/lib/errors/localized-error"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
import { fetchSyncToken } from "@/lib/sync/sync-token"
import { fetchProjectFiles, fetchAllFileCells } from "@/lib/sync/cells-read"
import { checkingLabel, sectionForRef, type CheckingFile, type CheckingRole, type CheckingUnit } from "./scope"
export interface CheckingSession {
  session: string; guestId: string; name: string; title: string
  role: CheckingRole; projectId: string
}
export interface CheckingRow {
  fileId: string; cellId: string; fileName: string; label: string | null; text: string; side: "source" | "target"
  /** Cell type from the import ("heading", …) and whether the file starts a paragraph here. */
  type?: string | null; paragraphStart?: boolean
}
export interface CheckingAudio {
  fileId: string; cellId: string; audioId: string; url: string
  trimStartMs: number | null; trimEndMs: number | null
}
export interface CheckingContent { rows: CheckingRow[]; audio: CheckingAudio[] }
export interface CheckingLink { token: string; title: string; role: CheckingRole; expiresAt: number; revokedAt: number | null }
/** What each refusal code of sync-worker/src/checking/route.ts tells the guest. */
const REFUSALS: Readonly<Record<string, MessageKey>> = {
  link_unavailable: "projectSettings.checking.linkUnavailable",
  too_many_attempts: "projectSettings.checking.tooManyAttempts",
  too_much_feedback: "projectSettings.checking.tooMuchFeedback",
  name_or_pin_invalid: "projectSettings.checking.nameOrPinInvalid",
  listen_only: "projectSettings.checking.listenOnlyLink",
  recording_unavailable: "projectSettings.checking.recordingUnavailable",
  passage_unavailable: "projectSettings.checking.passageUnavailable",
  selection_unavailable: "projectSettings.checking.selectionUnavailable",
  selection_invalid: "projectSettings.checking.selectionInvalid",
  lead_required: "projectSettings.checking.leadRequired",
}
export async function checkingRequest<T>(path: string, token?: string, body?: unknown): Promise<T> {
  const response = await fetch(`${syncWorkerHttpOrigin()}/checking${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const result = await response.json()
  if (!response.ok) {
    throw new KeyedError(
      result.error ?? "Checking is unavailable.",
      REFUSALS[result.code] ?? "projectSettings.checking.unavailable",
    )
  }
  return result as T
}
export async function loadCheckingFiles(jwt: string, projectId: string): Promise<CheckingFile[]> {
  const projectToken = await fetchSyncToken(jwt, projectId, "any")
  if (projectToken.role.level < 500) throw new KeyedError("Project Lead access is required to share checking links.", "projectSettings.checking.leadRequired")
  const files = await fetchProjectFiles(projectId, projectToken.token)
  const result: CheckingFile[] = []
  // Serial file reads bound load on large projects; no N-file Promise.all.
  for (const file of files.filter(file => file.role !== "audio-cues")) {
    const { token } = await fetchSyncToken(jwt, projectId, file.fileId)
    const cells = await fetchAllFileCells(projectId, file.fileId, token, "source")
    result.push({ fileId: file.fileId, name: file.name, units: cells.map((cell, index) => ({
      cellId: cell.cellId, label: checkingLabel(cell.canonicalRef, index), section: sectionForRef(cell.canonicalRef),
    })) })
  }
  return result
}
export async function createCheckingLink(jwt: string, data: { projectId: string; title: string; role: CheckingRole; units: CheckingUnit[]; pin?: string }) {
  const { token } = await fetchSyncToken(jwt, data.projectId, "any")
  return checkingRequest<{ token: string; expiresAt: number }>("", token, data)
}
export function checkingUrl(token: string) { return `${window.location.origin}/check/${token}` }
