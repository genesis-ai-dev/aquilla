// A line's Details (the website's cell expansion, on the phone): its back-translation as the server has it.
//   GET /api/v1/projects/:id/files/:fileId/backtranslations?cellIds=<cell>   (sync worker, project token)
// Writing one (the website asks the AI for it) stays on a computer for now.

import { request } from './net'
import type { AppServer } from './server'

export type BackTranslation = { text: string; author?: string; at?: number; stale: boolean }

export async function backTranslation(server: AppServer, projectId: string, fileId: string, cellId: string, currentHead?: string | null): Promise<BackTranslation | null> {
  const s = server as AppServer & { syncBase?: string; syncToken?: (p: string, f: string) => Promise<string> }
  if (s.kind !== 'http' || !s.syncBase || !s.syncToken) return null
  const token = await s.syncToken(projectId, '__project__')
  const r = await request<{ backtranslations?: { cellId: string; targetEventId?: string | null; btText?: string; author?: string; createdAt?: number }[] }>(
    `${s.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/backtranslations?cellIds=${encodeURIComponent(cellId)}`,
    { token },
  )
  const b = (r.data.backtranslations ?? []).find((x) => x.cellId === cellId)
  if (!b?.btText) return null
  return { text: b.btText, author: b.author, at: b.createdAt, stale: !!currentHead && !!b.targetEventId && b.targetEventId !== currentHead }
}
