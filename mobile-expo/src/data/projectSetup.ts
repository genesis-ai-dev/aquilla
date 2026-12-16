// A project's languages and its source link, from project settings on the phone. The website's own identity
// endpoints (src/lib/sync/project-settings.ts, archive.ts, cloud-projects.ts); each needs a connection, and the
// server checks who may (languages: the organization's language floor, Project lead by default; links: Project
// leads and up here, and at least a Viewer of the source project).
//   GET   /api/v2/projects/:id/settings            → lanes (the project's languages)
//   PATCH /api/v2/projects/:id/lanes/:laneId        { name?, language? }   change a language
//   POST  /api/v2/projects/:id/lanes                { name, language }     add a translation language
//   GET   /api/v2/projects/:id                      → sourceProjectId
//   POST  /api/v2/projects/:id/link-source          { sourceProjectId, mode: 'live', consumes }
//   POST  /api/v2/projects/:id/detach-source

import { request } from './net'
import { ServerError, type AppServer } from './server'

export type Lane = { id: string; role: 'source' | 'target'; language: string; name: string; archived: boolean }
export type Consumes = 'source' | 'target'

type Http = { identityBase: string; currentToken: string }

function http(server: AppServer): Http | undefined {
  const s = server as AppServer & Partial<Http>
  return s.kind === 'http' && s.identityBase ? { identityBase: s.identityBase, currentToken: s.currentToken ?? '' } : undefined
}

function say(e: unknown, what: string): never {
  if (e instanceof ServerError) {
    if (e.status === 409) throw new ServerError('A language with that name is already in this project.', 'refused', 409)
    if (e.status === 403) throw new ServerError(`Your role doesn’t allow ${what} here.`, 'refused', 403)
    throw e
  }
  throw new ServerError(`Couldn’t ${what}.`, 'failed')
}

/** The sample's own copy (no server). */
const sample = {
  lanes: [
    { id: 'sample-src', role: 'source', language: 'English', name: 'English', archived: false },
    { id: 'sample-tgt', role: 'target', language: 'Spanish', name: 'Spanish', archived: false },
  ] as Lane[],
  source: null as string | null,
}

export async function lanes(server: AppServer, projectId: string): Promise<Lane[]> {
  const h = http(server)
  if (!h) return sample.lanes.map((l) => ({ ...l }))
  const r = await request<{ lanes?: { id: string; role: 'source' | 'target'; language?: string | null; name?: string | null; archivedAt?: unknown }[] }>(`${h.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}/settings`, { token: h.currentToken })
  return (r.data.lanes ?? []).map((l) => ({ id: l.id, role: l.role, language: l.language ?? l.name ?? '', name: l.name ?? l.language ?? '', archived: !!l.archivedAt }))
}

/** Changes a language (its name follows when it was the same as the language). */
export async function changeLane(server: AppServer, projectId: string, lane: Lane, language: string): Promise<void> {
  const body = { language, ...(lane.name === lane.language ? { name: language } : {}) }
  const h = http(server)
  if (!h) {
    sample.lanes = sample.lanes.map((l) => (l.id === lane.id ? { ...l, ...body } : l))
    return
  }
  try {
    await request(`${h.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}/lanes/${encodeURIComponent(lane.id)}`, { method: 'PATCH', token: h.currentToken, body })
  } catch (e) {
    say(e, 'changing languages')
  }
}

export async function addLane(server: AppServer, projectId: string, language: string): Promise<void> {
  const h = http(server)
  if (!h) {
    sample.lanes.push({ id: `sample-${Date.now()}`, role: 'target', language, name: language, archived: false })
    return
  }
  try {
    await request(`${h.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}/lanes`, { method: 'POST', token: h.currentToken, body: { name: language, language } })
  } catch (e) {
    say(e, 'adding languages')
  }
}

export async function sourceLink(server: AppServer, projectId: string): Promise<string | null> {
  const h = http(server)
  if (!h) return sample.source
  const r = await request<{ sourceProjectId?: string | null; project?: { sourceProjectId?: string | null } }>(`${h.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}`, { token: h.currentToken })
  return r.data.sourceProjectId ?? r.data.project?.sourceProjectId ?? null
}

/**
 * Links a source project the way the website's Link a source does by default: a live link that follows the whole
 * project (every file now and later), reading its source text or its translation.
 */
export async function linkSource(server: AppServer, projectId: string, sourceProjectId: string, consumes: Consumes): Promise<void> {
  if (sourceProjectId === projectId) throw new ServerError('A project can’t be its own source.', 'refused', 400)
  const h = http(server)
  if (!h) {
    sample.source = sourceProjectId
    return
  }
  try {
    await request(`${h.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}/link-source`, { method: 'POST', token: h.currentToken, body: { sourceProjectId, mode: 'live', consumes }, timeoutMs: 120_000 })
  } catch (e) {
    say(e, 'linking a source')
  }
}

export async function unlinkSource(server: AppServer, projectId: string): Promise<void> {
  const h = http(server)
  if (!h) {
    sample.source = null
    return
  }
  try {
    await request(`${h.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}/detach-source`, { method: 'POST', token: h.currentToken })
  } catch (e) {
    if (e instanceof ServerError && e.status === 409) return
    say(e, 'unlinking the source')
  }
}
