// Area 8, the organization: its people and access, the work handed out, archived projects, and the settings every
// project starts from. One interface, two servers, as admin.ts:
//   - HttpOrg talks to the identity worker with the website's endpoints:
//       GET /api/v2/orgs/:id/members, GET …/members/:userId/projects (owners), DELETE …/members/me (leave)
//       GET/POST /api/v2/orgs/:id/invites, DELETE …/invites/:token
//       GET /api/v2/orgs/:id/assignments/workload, GET …/assignments/mine
//       GET /api/v2/orgs/:id/groups (teams)
//       GET/PUT /api/v2/orgs/:id/settings (versioned), POST …/settings/:slug/reset-project-overrides
//       PATCH /api/v2/orgs/:id (rename, owners), DELETE /api/v2/projects/:id/archive (restore, owners)
//   - SampleOrg keeps the same things on the phone for the sample.

import { request } from './net'
import { ServerError, roleFromWire } from './server'
import type { Role } from './types'

export type OrgMember = { userId: string; username: string; email?: string; role: Role; lastActiveAt?: string | null; isMe?: boolean }
export type OrgInvite = { token: string; email: string | null; role: Role; createdAt?: string; expiresAt?: string | null }
export type OrgWork = {
  id: string
  projectId: string
  projectName: string
  fileId: string | null
  username: string
  label: string
  kind: 'translate' | 'validate' | 'record'
  done: number
  total: number
  deadline: string | null
}
export type OrgTeam = { id: string; name: string; members: number; projects: number }
export type OrgSettings = {
  settings: Record<string, unknown>
  version: number
  /** How many projects set their own value, per setting key (shown as "N projects changed this" with Reset). */
  overrides: Record<string, number>
}

export interface OrgApi {
  members(orgId: string): Promise<OrgMember[]>
  memberProjects(orgId: string, userId: string): Promise<{ id: string; name: string; role: Role }[]>
  invites(orgId: string): Promise<OrgInvite[]>
  invite(orgId: string, o: { email: string; role: Role }): Promise<OrgInvite>
  cancelInvite(orgId: string, token: string): Promise<void>
  workload(orgId: string): Promise<OrgWork[]>
  mine(orgId: string): Promise<OrgWork[]>
  teams(orgId: string): Promise<OrgTeam[]>
  settings(orgId: string): Promise<OrgSettings>
  /** The whole settings object (the server replaces it as one), with the version it was read at. */
  saveSettings(orgId: string, settings: Record<string, unknown>, version: number): Promise<OrgSettings>
  resetOverrides(orgId: string, key: string): Promise<void>
  rename(orgId: string, name: string): Promise<void>
  leave(orgId: string): Promise<void>
  restoreProject(projectId: string): Promise<void>
}

/** The org settings the phone shows, and the slugs the server takes to reset projects that changed them. */
export const RESET_SLUG: Record<string, string> = {
  countStructuralCells: 'count-structural',
  validationCount: 'validation-count',
  validationCountAudio: 'validation-count-audio',
  autoPropagateRepetitions: 'auto-propagate-repetitions',
}

/**
 * Postgres times come as "2026-12-09 16:15:31.82784-06", which the phone's JavaScript can't read; this makes them
 * ISO ("2026-12-09T16:15:31.827-06:00"). Anything it can't read stays as it was.
 */
export function isoTime(t: string | null | undefined): string | null {
  if (!t) return null
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(t.trim())
  if (!m) return t
  const ms = m[3] ? m[3].slice(0, 4).padEnd(4, '0') : ''
  const zone = !m[4] ? 'Z' : m[4] === 'Z' ? 'Z' : m[4].length === 3 ? `${m[4]}:00` : m[4].includes(':') ? m[4] : `${m[4].slice(0, 3)}:${m[4].slice(3)}`
  return `${m[1]}T${m[2]}${ms}${zone}`
}

const level = (role: Role) => ({ viewer: 100, commenter: 200, reviewer: 300, contributor: 400, project_lead: 500, maintainer: 600, owner: 700 })[role]
const kindOf = (k: string | undefined): OrgWork['kind'] => (k === 'validate' ? 'validate' : k === 'record' ? 'record' : 'translate')

type WireWork = {
  assignmentId: string
  projectId: string
  projectName: string
  fileId: string | null
  username?: string | null
  scopeLabel: string
  cellsTotal: number
  cellsDone: number
  deadline: string | null
  kind?: string
}

export class HttpOrg implements OrgApi {
  constructor(
    private readonly identityBase: string,
    private readonly token: () => string,
    private readonly me: () => string,
  ) {}

  private req<T>(path: string, o: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } = {}) {
    return request<T>(`${this.identityBase}${path}`, { token: this.token(), method: o.method, body: o.body, retries: o.method && o.method !== 'GET' ? 0 : 2 })
  }

  async members(orgId: string): Promise<OrgMember[]> {
    const r = await this.req<{ members: { userId: number; username: string; email?: string; role: { level: number; name: string }; lastActiveAt?: string | null }[] }>(`/api/v2/orgs/${orgId}/members`)
    return r.data.members.map((m) => ({ userId: String(m.userId), username: m.username, email: m.email, role: roleFromWire(m.role?.name, m.role?.level), lastActiveAt: isoTime(m.lastActiveAt), isMe: m.username === this.me() }))
  }

  async memberProjects(orgId: string, userId: string) {
    try {
      const r = await this.req<{ projects: { id: string; name: string; role: { level: number; name: string } }[] }>(`/api/v2/orgs/${orgId}/members/${encodeURIComponent(userId)}/projects`)
      return r.data.projects.map((x) => ({ id: x.id, name: x.name, role: roleFromWire(x.role?.name, x.role?.level) }))
    } catch (e) {
      if (e instanceof ServerError && e.status === 403) throw new ServerError('Only the organization’s Owner sees each person’s projects.', 'refused', 403)
      throw e
    }
  }

  async invites(orgId: string): Promise<OrgInvite[]> {
    const r = await this.req<{ invites: { token: string; email?: string | null; role?: { level: number; name: string } | number; createdAt?: string; expiresAt?: string | null }[] }>(`/api/v2/orgs/${orgId}/invites`)
    return r.data.invites.map((i) => ({ token: i.token, email: i.email ?? null, role: typeof i.role === 'number' ? roleFromWire(undefined, i.role) : roleFromWire(i.role?.name, i.role?.level), createdAt: isoTime(i.createdAt) ?? undefined, expiresAt: isoTime(i.expiresAt) }))
  }

  async invite(orgId: string, o: { email: string; role: Role }): Promise<OrgInvite> {
    const r = await this.req<{ token: string; email?: string; role?: number; expiresAt?: string | null }>(`/api/v2/orgs/${orgId}/invites`, { method: 'POST', body: { email: o.email, role: level(o.role) } })
    return { token: r.data.token, email: r.data.email ?? o.email, role: o.role, createdAt: new Date().toISOString(), expiresAt: r.data.expiresAt ?? null }
  }

  async cancelInvite(orgId: string, token: string) {
    await this.req(`/api/v2/orgs/${orgId}/invites/${encodeURIComponent(token)}`, { method: 'DELETE' })
  }

  private work(rows: WireWork[], me?: string): OrgWork[] {
    return rows.map((a) => ({ id: a.assignmentId, projectId: a.projectId, projectName: a.projectName, fileId: a.fileId, username: a.username ?? me ?? '', label: a.scopeLabel, kind: kindOf(a.kind), done: a.cellsDone, total: a.cellsTotal, deadline: isoTime(a.deadline) }))
  }

  async workload(orgId: string) {
    try {
      const r = await this.req<{ assignments: WireWork[] }>(`/api/v2/orgs/${orgId}/assignments/workload`)
      return this.work(r.data.assignments)
    } catch (e) {
      if (e instanceof ServerError && e.status === 403) throw new ServerError('Your organization shows the team’s workload only to some roles.', 'refused', 403)
      throw e
    }
  }

  async mine(orgId: string) {
    const r = await this.req<{ assignments: WireWork[] }>(`/api/v2/orgs/${orgId}/assignments/mine`)
    return this.work(r.data.assignments, this.me())
  }

  async teams(orgId: string) {
    const r = await this.req<{ groups: { id: number | string; name: string; memberCount: number; projectCount: number }[] }>(`/api/v2/orgs/${orgId}/groups`)
    return r.data.groups.map((g) => ({ id: String(g.id), name: g.name, members: g.memberCount, projects: g.projectCount }))
  }

  private settingsFrom(d: { settings?: Record<string, unknown>; version?: number; overrideProjects?: Record<string, { total: number }> }): OrgSettings {
    const overrides: Record<string, number> = {}
    for (const [k, v] of Object.entries(d.overrideProjects ?? {})) overrides[k] = v?.total ?? 0
    return { settings: d.settings ?? {}, version: d.version ?? 0, overrides }
  }

  async settings(orgId: string) {
    const r = await this.req<{ settings?: Record<string, unknown>; version?: number; overrideProjects?: Record<string, { total: number }> }>(`/api/v2/orgs/${orgId}/settings`)
    return this.settingsFrom(r.data)
  }

  async saveSettings(orgId: string, settings: Record<string, unknown>, version: number) {
    try {
      await this.req(`/api/v2/orgs/${orgId}/settings`, { method: 'PUT', body: { settings, ifMatchVersion: version } })
    } catch (e) {
      if (e instanceof ServerError && e.status === 409) throw new ServerError('Someone changed these settings at the same time. The newest are shown; make your change again.', 'refused', 409)
      if (e instanceof ServerError && e.status === 403) throw new ServerError('Only the organization’s Owner changes who can do what.', 'refused', 403)
      throw e
    }
    return this.settings(orgId)
  }

  async resetOverrides(orgId: string, key: string) {
    const slug = RESET_SLUG[key]
    if (!slug) throw new ServerError('This setting can’t be reset from here.', 'refused', 400)
    await this.req(`/api/v2/orgs/${orgId}/settings/${slug}/reset-project-overrides`, { method: 'POST' })
  }

  async rename(orgId: string, name: string) {
    await this.req(`/api/v2/orgs/${orgId}`, { method: 'PATCH', body: { name } })
  }

  async leave(orgId: string) {
    await this.req(`/api/v2/orgs/${orgId}/members/me`, { method: 'DELETE' })
  }

  async restoreProject(projectId: string) {
    await this.req(`/api/v2/projects/${encodeURIComponent(projectId)}/archive`, { method: 'DELETE' })
  }
}

/** The sample organization's people, work and settings, kept on the phone. */
export class SampleOrg implements OrgApi {
  /** The sample's teams and archived projects live with what lane A's actions changed (data/manage.ts). */
  constructor(private readonly changes?: { teamList(): OrgTeam[]; restore(projectId: string): void; memberRole(orgId: string, username: string, base: Role): Role }) {}
  private people: OrgMember[] = [
    { userId: '1', username: 'alice', email: 'alice@example.org', role: 'maintainer', isMe: true, lastActiveAt: new Date().toISOString() },
    { userId: '2', username: 'carol', email: 'carol@example.org', role: 'project_lead' },
    { userId: '3', username: 'bob', email: 'bob@example.org', role: 'contributor' },
    { userId: '4', username: 'vera', email: 'vera@example.org', role: 'viewer' },
  ]
  private pending: OrgInvite[] = [{ token: 'sample-org-invite', email: 'esther@example.org', role: 'contributor', createdAt: new Date(Date.now() - 9 * 86_400_000).toISOString(), expiresAt: null }]
  private store: OrgSettings = { settings: { commentCreateMinRole: 200, commentResolveMinRole: 300, assignmentMinRole: 500, allowSelfAssignment: false, exportMinRole: 400, importMinRole: 500 }, version: 1, overrides: { countStructuralCells: 1 } }
  private wait = () => new Promise<void>((r) => setTimeout(r, 200))

  async members(orgId: string) {
    await this.wait()
    return this.people.map((m) => ({ ...m, role: this.changes ? this.changes.memberRole(orgId, m.username, m.role) : m.role }))
  }
  async memberProjects(_o: string, userId: string) {
    await this.wait()
    const m = this.people.find((x) => x.userId === userId)
    return m ? [{ id: 'sample-bible', name: 'Bible · Orrin (sample)', role: m.role }] : []
  }
  async invites() {
    await this.wait()
    return this.pending.map((i) => ({ ...i }))
  }
  async invite(_o: string, o: { email: string; role: Role }) {
    await this.wait()
    const i: OrgInvite = { token: `sample-org-${Date.now().toString(36)}`, email: o.email, role: o.role, createdAt: new Date().toISOString(), expiresAt: null }
    this.pending.unshift(i)
    return i
  }
  async cancelInvite(_o: string, token: string) {
    await this.wait()
    this.pending = this.pending.filter((i) => i.token !== token)
  }
  async workload(): Promise<OrgWork[]> {
    await this.wait()
    return [
      { id: 'w1', projectId: 'sample-bible', projectName: 'Bible · Orrin (sample)', fileId: 'psalms', username: 'alice', label: 'Psalms 1', kind: 'validate', done: 4, total: 6, deadline: new Date(Date.now() + 2 * 86_400_000).toISOString() },
      { id: 'w2', projectId: 'sample-bible', projectName: 'Bible · Orrin (sample)', fileId: 'psalms', username: 'bob', label: 'Psalms 23', kind: 'translate', done: 0, total: 6, deadline: new Date(Date.now() - 86_400_000).toISOString() },
    ]
  }
  async mine() {
    return (await this.workload()).filter((w) => w.username === 'alice')
  }
  async teams() {
    await this.wait()
    return this.changes?.teamList() ?? [{ id: 't1', name: 'Bible team', members: 3, projects: 1 }]
  }
  async settings() {
    await this.wait()
    return { ...this.store, settings: { ...this.store.settings } }
  }
  async saveSettings(_o: string, settings: Record<string, unknown>, version: number) {
    await this.wait()
    if (version !== this.store.version) throw new ServerError('Someone changed these settings at the same time. The newest are shown; make your change again.', 'refused', 409)
    this.store = { ...this.store, settings: { ...settings }, version: version + 1 }
    return this.settings()
  }
  async resetOverrides(_o: string, key: string) {
    await this.wait()
    this.store.overrides = { ...this.store.overrides, [key]: 0 }
  }
  async rename() {
    await this.wait()
  }
  async leave() {
    await this.wait()
    throw new ServerError('The sample organization can’t be left; sign out to leave the sample.', 'refused', 400)
  }
  async restoreProject(projectId: string) {
    await this.wait()
    this.changes?.restore(projectId)
  }
}
