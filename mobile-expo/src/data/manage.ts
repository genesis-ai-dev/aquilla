// Running projects and organizations from the phone (lane A, Dec 16): the things that used to say "on a computer".
// The same server endpoints as the website, nothing new on the server:
//   - New project: POST /api/v2/projects { id, name, orgId } (src/lib/sync/cloud-projects.ts createCloudProject),
//     then its languages as lane rows, as ProjectCreateDialog does: GET …/settings (lanes), PATCH …/lanes/:source
//     { language }, POST …/lanes { name: '', language, delivers }.
//   - New organization: POST /api/v2/orgs { name }.
//   - Archive: POST /api/v2/projects/:id/archive (Maintainer and up). Restore is OrgApi.restoreProject.
//   - Project manager: PATCH /api/v2/projects/:id/pm { pmUserId }.
//   - Assign work: an assignment.create event to the sync worker's /events with the file's sync token, awaited
//     (src/lib/sync/assignments.ts createAssignment). Chapters: GET …/files/:fileId/chapters.
//   - Organization role: POST /api/v2/orgs/:id/members { username, role } (Owner only). Handing over ownership is
//     the same call with Owner, before leaving.
//   - Access audit: GET /api/v2/orgs/:id/access-audit. A person's access and history: GET …/access/people/:userId.
//   - Removing one way in (src/components/org/access/edit-access-data.ts removeOne): org DELETE …/members/:u,
//     team DELETE …/groups/:g/members/:u, project DELETE /projects/:p/members/:u, lane DELETE …/access/lane-grant.
//   - Languages per person: GET/PUT /api/v2/projects/:id/members/:userId/scopes { scopes: [{ kind: 'lane', value }] }.
//   - Teams: POST …/groups { name }, PATCH …/groups/:g { name }, GET …/groups/:g (its projects), and moving a project
//     the website's way (move-project-data.ts): put it in the new team first, then take it out of the others.
// SampleManage keeps the same things on the phone for the sample.

import { request, uuidv7 } from './net'
import { roleLevel } from './admin'
import { ROLE_NAME, ROLE_ORDER, ServerError, roleFromWire, type Delivers, type OrgSummary, type ProjectSummary } from './server'
import type { Role } from './types'

export type Lane = { id: string; role: 'source' | 'target'; language: string; name: string; legacyTag: string | null }
export type NewProject = { name: string; orgId: string; sourceLanguage: string; targetLanguage: string; delivers: Delivers }
export type AssignKind = 'translate' | 'validate'
export type NewAssignment = {
  projectId: string
  fileId: string
  fileName: string
  assigneeUserId: string
  /** Chapters picked in the file; none = the whole file. */
  chapters: string[]
  lane?: Lane
  /** YYYY-MM-DD, or null for none. */
  deadline: string | null
  kind: AssignKind
}
export type TeamProject = { id: string; name: string; roleLevel: number; laneIds?: string[] }
export type TeamDetail = { id: string; name: string; projects: TeamProject[] }
export type AuditPerson = { userId: string; username: string; name: string; orgRole: Role | null; teams: string[]; projects: { name: string; role: Role }[] }
export type ScopeRef = { type: 'org' | 'team' | 'project' | 'lane'; id: string; name: string }
export type Grant = { grant: { type: ScopeRef['type']; id: string }; path: ScopeRef[]; role: Role; grantedBy: string | null; grantedAt: string | null }
export type HistoryEntry = { kind: 'granted' | 'changed' | 'removed'; at: string; by: string | null; path: ScopeRef[]; before: Role | null; after: Role | null }
export type PersonAccess = { grants: Grant[]; history: HistoryEntry[] }
export type MemberLanes = { laneIds: string[]; lanes: { id: string; name: string }[] }

export interface ManageApi {
  createOrg(name: string): Promise<OrgSummary>
  /** `id` is made once per draft, so trying again after a dropped answer never makes a second project. */
  createProject(id: string, p: NewProject): Promise<{ languagesFailed: boolean }>
  archiveProject(projectId: string): Promise<void>
  setManager(projectId: string, userId: string | null): Promise<void>
  lanes(projectId: string): Promise<Lane[]>
  chapters(projectId: string, fileId: string): Promise<string[]>
  assign(a: NewAssignment): Promise<string>
  setOrgRole(orgId: string, username: string, role: Role): Promise<void>
  accessAudit(orgId: string): Promise<AuditPerson[]>
  personAccess(orgId: string, userId: string): Promise<PersonAccess>
  removeGrant(orgId: string, userId: string, grant: Grant['grant']): Promise<void>
  memberLanes(projectId: string, userId: string): Promise<MemberLanes>
  setMemberLanes(projectId: string, userId: string, laneIds: string[]): Promise<void>
  team(orgId: string, teamId: string): Promise<TeamDetail>
  createTeam(orgId: string, name: string): Promise<{ id: string }>
  renameTeam(orgId: string, teamId: string, name: string): Promise<void>
  /** Puts a project in one team (or none), keeping its role and languages there, as the website's move does. */
  moveProject(orgId: string, projectId: string, to: string | null, from: TeamDetail[]): Promise<void>
}

// ---------------------------------------------------------------- rules the screens and tests share

/** Who can make a project in an organization (the server: org Maintainer and up; your personal space is yours). */
export function canMakeProjectIn(org: OrgSummary) {
  return org.personal === true || ROLE_ORDER.indexOf(org.role) >= ROLE_ORDER.indexOf('maintainer')
}

/** The lanes a new project starts with: the target language once, delivering what was picked. */
export function laneDelivers(d: Delivers): 'text' | 'audio' | 'text_and_audio' {
  return d === 'both' ? 'text_and_audio' : d
}

/** A Date as the deadline the server keeps (YYYY-MM-DD, the website's dateToDeadlineString). */
export function deadlineString(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The quick deadlines Assign work offers beside "Pick a date…": a label and its day (YYYY-MM-DD, the phone's calendar). */
export function quickDeadlines(now: Date): { label: string; day: string }[] {
  const after: [string, number][] = [
    ['In a week', 7],
    ['In two weeks', 14],
    ['In a month', 30],
    ['In three months', 90],
  ]
  return after.map(([label, n]) => ({ label, day: deadlineString(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n)) }))
}

/** "Psalms · 1, 2" for chapters, the file's name alone for the whole file (the website's scopeLabel). */
export function scopeLabel(fileName: string, chapters: string[]) {
  return chapters.length ? `${fileName} · ${chapters.join(', ')}` : fileName
}

const DEFAULT_LANE = new Set(['', 'default', 'default language', '__default__'])

/** The assignment.create event, as the website's createAssignment builds it. */
export function assignmentEvent(a: NewAssignment, author: string, ids: { event: string; assignment: string }, now: number) {
  const tag = (a.lane?.legacyTag ?? '').trim()
  const targetLang = DEFAULT_LANE.has(tag.toLowerCase()) ? undefined : tag
  return {
    id: ids.event,
    schemaVersion: 1,
    kind: 'assignment.create',
    projectId: a.projectId,
    fileId: a.fileId,
    parentId: null,
    author,
    payload: {
      assignmentId: ids.assignment,
      scopeKind: a.chapters.length ? 'chapters' : 'books',
      scope: a.chapters.length ? a.chapters.map((chapter) => ({ fileId: a.fileId, chapter })) : [{ fileId: a.fileId }],
      scopeLabel: scopeLabel(a.fileName, a.chapters),
      assigneeUserId: Number(a.assigneeUserId),
      ...(targetLang ? { targetLang } : {}),
      ...(a.lane?.id ? { laneId: a.lane.id } : {}),
      deadline: a.deadline,
      ...(a.kind === 'validate' ? { kind: 'validate' } : {}),
    },
    clientTs: now,
  }
}

export type MovePlan = { attach: { teamId: string; roleLevel: number; laneIds?: string[] }[]; detach: string[] }

/**
 * Moving a project into one team (or out of every team), the website's planProjectMove: it leaves every other team,
 * and the new team gets the role and languages it had where it was (Viewer when it was in none). Null: no change.
 */
export function planMove(projectId: string, teams: TeamDetail[], to: string | null): MovePlan | null {
  const holding = teams.flatMap((t) => {
    const p = t.projects.find((x) => x.id === projectId)
    return p ? [{ teamId: t.id, roleLevel: p.roleLevel, laneIds: p.laneIds }] : []
  })
  const detach = holding.map((h) => h.teamId).filter((id) => id !== to)
  const already = to !== null && holding.some((h) => h.teamId === to)
  const source = [...holding].sort((a, b) => b.roleLevel - a.roleLevel)[0]
  const attach = to !== null && !already ? [{ teamId: to, roleLevel: source?.roleLevel ?? 100, ...(source?.laneIds ? { laneIds: source.laneIds } : {}) }] : []
  if (!attach.length && !detach.length) return null
  return { attach, detach }
}

/** Plain words for what the server says when it refuses (its own words are for developers). */
export function refusal(e: unknown, said: Partial<Record<number, string>>): Error {
  if (e instanceof ServerError && e.status && said[e.status]) return new ServerError(said[e.status]!, e.kind, e.status)
  if (e instanceof ServerError && e.kind === 'offline') return new ServerError('No connection. Nothing was changed; try again when you’re online.', 'offline')
  return e instanceof Error ? e : new Error('It didn’t work.')
}

/** The access audit as a spreadsheet: one row per person and project. */
export function auditCsv(people: AuditPerson[]) {
  const rows = [['Name', 'Username', 'Organization role', 'Teams', 'Project', 'Project role']]
  for (const p of people) {
    const base = [p.name, p.username, p.orgRole ? ROLE_NAME[p.orgRole] : '', p.teams.join('; ')]
    if (!p.projects.length) rows.push([...base, '', ''])
    for (const x of p.projects) rows.push([...base, x.name, ROLE_NAME[x.role]])
  }
  return rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n')
}

const levelRole = (level: number | null | undefined): Role | null => (level == null ? null : roleFromWire(undefined, level))

type WireLane = { id: string; role: 'source' | 'target'; language?: string | null; name: string | null; legacyTag: string | null; archivedAt?: string | null }
type WireScope = { type: ScopeRef['type']; id: string; name: string }

// ---------------------------------------------------------------- the real server

export class HttpManage implements ManageApi {
  constructor(
    private readonly identityBase: string,
    private readonly syncBase: string,
    private readonly token: () => string,
    private readonly me: () => string,
    private readonly syncToken: (projectId: string, fileId: string) => Promise<string>,
  ) {}

  private req<T>(path: string, o: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } = {}) {
    return request<T>(`${this.identityBase}${path}`, { token: this.token(), method: o.method, body: o.body, retries: o.method && o.method !== 'GET' ? 0 : 2 })
  }

  async createOrg(name: string): Promise<OrgSummary> {
    const r = await this.req<{ id: number | string; name: string }>(`/api/v2/orgs`, { method: 'POST', body: { name } }).catch((e) => {
      throw refusal(e, { 400: 'That name can’t be used. Try a shorter one.' })
    })
    return { id: String(r.data.id), name: r.data.name, role: 'owner' }
  }

  async createProject(id: string, p: NewProject): Promise<{ languagesFailed: boolean }> {
    try {
      await this.req(`/api/v2/projects`, { method: 'POST', body: { id, name: p.name, ...(p.orgId ? { orgId: Number(p.orgId) } : {}) } })
    } catch (e) {
      throw refusal(e, { 403: 'Making a project here needs Maintainer or Owner in the organization.', 409: 'A project with this id already exists. Close this and start again.' })
    }
    // The languages, as the website does after its create: never fatal, said afterwards when one didn't land
    let languagesFailed = false
    try {
      const lanes = await this.lanes(id)
      const source = lanes.find((l) => l.role === 'source')
      if (!source) languagesFailed = true
      else if (p.sourceLanguage.trim()) await this.req(`/api/v2/projects/${encodeURIComponent(id)}/lanes/${encodeURIComponent(source.id)}`, { method: 'PATCH', body: { language: p.sourceLanguage.trim() } })
      if (p.targetLanguage.trim() && !lanes.some((l) => l.role === 'target' && l.language === p.targetLanguage.trim())) {
        await this.req(`/api/v2/projects/${encodeURIComponent(id)}/lanes`, { method: 'POST', body: { name: '', language: p.targetLanguage.trim(), delivers: laneDelivers(p.delivers) } })
      }
    } catch {
      languagesFailed = true
    }
    return { languagesFailed }
  }

  async archiveProject(projectId: string) {
    await this.req(`/api/v2/projects/${encodeURIComponent(projectId)}/archive`, { method: 'POST' }).catch((e) => {
      throw refusal(e, { 403: 'Only a Maintainer or Owner archives a project.' })
    })
  }

  async setManager(projectId: string, userId: string | null) {
    await this.req(`/api/v2/projects/${encodeURIComponent(projectId)}/pm`, { method: 'PATCH', body: { pmUserId: userId === null ? null : Number(userId) } }).catch((e) => {
      throw refusal(e, { 403: 'Only a Maintainer or Owner chooses the project manager.', 400: 'The manager has to be someone in the project.' })
    })
  }

  async lanes(projectId: string): Promise<Lane[]> {
    const r = await this.req<{ lanes?: WireLane[] }>(`/api/v2/projects/${encodeURIComponent(projectId)}/settings`)
    return (r.data.lanes ?? []).filter((l) => !l.archivedAt).map((l) => ({ id: l.id, role: l.role, language: l.language ?? l.name ?? '', name: l.name || l.language || '', legacyTag: l.legacyTag }))
  }

  async chapters(projectId: string, fileId: string) {
    const r = await this.req<{ chapters: string[] }>(`/api/v2/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/chapters`)
    return r.data.chapters ?? []
  }

  async assign(a: NewAssignment): Promise<string> {
    const ids = { event: uuidv7(), assignment: uuidv7() }
    const event = assignmentEvent(a, this.me(), ids, Date.now())
    const token = await this.syncToken(a.projectId, a.fileId)
    const r = await request<{ accepted?: { id: string }[]; rejected?: { id: string; status: number; reason: string }[] }>(`${this.syncBase}/events`, { method: 'POST', token, body: { events: [event] }, retries: 2 })
    const bad = r.data.rejected?.[0]
    if (bad) throw new ServerError(bad.status === 403 ? 'Your role can’t hand out work in this project.' : `The server didn’t take it (${bad.reason || 'refused'}).`, 'refused', bad.status)
    if (!(r.data.accepted ?? []).some((x) => x.id === ids.event)) throw new ServerError('The server didn’t say it kept the assignment. Check Handed out before trying again.', 'failed')
    return ids.assignment
  }

  async setOrgRole(orgId: string, username: string, role: Role) {
    await this.req(`/api/v2/orgs/${orgId}/members`, { method: 'POST', body: { username, role: roleLevel(role) } }).catch((e) => {
      throw refusal(e, { 403: 'Only the organization’s Owner changes organization roles.', 404: 'That person’s account wasn’t found.', 400: 'You can’t change your own organization role.' })
    })
  }

  async accessAudit(orgId: string): Promise<AuditPerson[]> {
    const r = await this.req<{ people: { userId: string; username: string; displayName: string; orgRole: number | null; teams: { name: string }[]; projects: { projectName: string; role: { level: number; name?: string } }[] }[] }>(`/api/v2/orgs/${orgId}/access-audit`).catch((e) => {
      throw refusal(e, { 403: 'The access audit is for the organization’s Maintainers and Owners.' })
    })
    return r.data.people.map((p) => ({
      userId: String(p.userId),
      username: p.username,
      name: p.displayName || p.username,
      orgRole: levelRole(p.orgRole),
      teams: p.teams.map((t) => t.name),
      projects: p.projects.map((x) => ({ name: x.projectName, role: roleFromWire(x.role?.name, x.role?.level) })),
    }))
  }

  async personAccess(orgId: string, userId: string): Promise<PersonAccess> {
    const r = await this.req<{
      grants: { grant: { type: ScopeRef['type']; id: string }; path: WireScope[]; roleLevel: number; grantedBy: string | null; grantedAt: string | null }[]
      history: { kind: HistoryEntry['kind']; at: string; by: string | null; path: WireScope[]; roleBefore: number | null; roleAfter: number | null }[]
    }>(`/api/v2/orgs/${orgId}/access/people/${encodeURIComponent(userId)}`).catch((e) => {
      throw refusal(e, { 403: 'You can’t see this person’s access from your role.' })
    })
    return {
      grants: r.data.grants.map((g) => ({ grant: g.grant, path: g.path, role: roleFromWire(undefined, g.roleLevel), grantedBy: g.grantedBy, grantedAt: g.grantedAt })),
      history: r.data.history.map((h) => ({ kind: h.kind, at: h.at, by: h.by, path: h.path, before: levelRole(h.roleBefore), after: levelRole(h.roleAfter) })),
    }
  }

  async removeGrant(orgId: string, userId: string, grant: Grant['grant']) {
    const said = { 403: 'Your role can’t remove this way in.', 409: 'This is the last Owner; give someone else Owner first.' }
    try {
      if (grant.type === 'org') await this.req(`/api/v2/orgs/${orgId}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' })
      else if (grant.type === 'team') await this.req(`/api/v2/orgs/${orgId}/groups/${encodeURIComponent(grant.id)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' })
      else if (grant.type === 'lane') await this.req(`/api/v2/orgs/${orgId}/access/lane-grant`, { method: 'DELETE', body: { laneId: grant.id, userId } })
      else await this.req(`/api/v2/projects/${encodeURIComponent(grant.id)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' })
    } catch (e) {
      throw refusal(e, said)
    }
  }

  async memberLanes(projectId: string, userId: string): Promise<MemberLanes> {
    const r = await this.req<{ scopes: { kind: string; value: string }[]; laneAccess?: { targetLanes: { id: string; name: string }[] } }>(`/api/v2/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}/scopes`).catch((e) => {
      throw refusal(e, { 403: 'Project leads and up choose people’s languages.' })
    })
    const lanes = r.data.laneAccess?.targetLanes ?? (await this.lanes(projectId)).filter((l) => l.role === 'target').map((l) => ({ id: l.id, name: l.name }))
    return { laneIds: r.data.scopes.filter((s) => s.kind === 'lane').map((s) => s.value), lanes }
  }

  async setMemberLanes(projectId: string, userId: string, laneIds: string[]) {
    const path = `/api/v2/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}/scopes`
    // PUT replaces the whole set: the person's file limits (set on a computer) are read fresh and sent back as they
    // are, so choosing languages never wipes them (an empty set would also widen them to every file)
    const now = await this.req<{ scopes: { kind: string; value: string }[] }>(path).catch((e) => {
      throw refusal(e, { 403: 'Project leads and up choose people’s languages.' })
    })
    const files = now.data.scopes.filter((s) => s.kind === 'file').map((s) => ({ kind: 'file', value: s.value }))
    await this.req(path, { method: 'PUT', body: { scopes: [...laneIds.map((value) => ({ kind: 'lane', value })), ...files] } }).catch((e) => {
      throw refusal(e, { 403: 'Project leads and up choose people’s languages, and only languages they have themselves.', 400: 'Maintainers and Owners work in every language; their languages can’t be narrowed.' })
    })
  }

  async team(orgId: string, teamId: string): Promise<TeamDetail> {
    const r = await this.req<{ id: number | string; name: string; projects: { id: string; name: string; grantedRoleLevel: number; lanesExplicit?: boolean; laneIds?: string[] }[] }>(`/api/v2/orgs/${orgId}/groups/${teamId}`)
    return { id: String(r.data.id), name: r.data.name, projects: r.data.projects.map((p) => ({ id: p.id, name: p.name, roleLevel: p.grantedRoleLevel, ...(p.lanesExplicit ? { laneIds: p.laneIds ?? [] } : {}) })) }
  }

  async createTeam(orgId: string, name: string) {
    const r = await this.req<{ id: number | string }>(`/api/v2/orgs/${orgId}/groups`, { method: 'POST', body: { name } }).catch((e) => {
      throw refusal(e, { 403: 'Making a team needs Maintainer or Owner in the organization.', 409: 'A team with that name is already here.' })
    })
    return { id: String(r.data.id) }
  }

  async renameTeam(orgId: string, teamId: string, name: string) {
    await this.req(`/api/v2/orgs/${orgId}/groups/${teamId}`, { method: 'PATCH', body: { name } }).catch((e) => {
      throw refusal(e, { 403: 'Renaming a team needs Maintainer or Owner in the organization.', 409: 'A team with that name is already here.' })
    })
  }

  async moveProject(orgId: string, projectId: string, to: string | null, from: TeamDetail[]) {
    const plan = planMove(projectId, from, to)
    if (!plan) return
    try {
      for (const a of plan.attach) await this.req(`/api/v2/orgs/${orgId}/groups/${a.teamId}/projects`, { method: 'POST', body: { projectId, roleLevel: a.roleLevel, ...(a.laneIds ? { laneIds: a.laneIds } : {}) } })
      for (const t of plan.detach) await this.req(`/api/v2/orgs/${orgId}/groups/${t}/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' })
    } catch (e) {
      throw refusal(e, { 403: 'Moving projects between teams needs Maintainer or Owner in the organization.' })
    }
  }
}

// ---------------------------------------------------------------- the sample

/** What was made or changed in the sample, laid over its made-up lists (sampleServer.ts reads it). */
export class SampleManage implements ManageApi {
  orgs: OrgSummary[] = []
  projects: ProjectSummary[] = []
  archived = new Map<string, boolean>()
  managers = new Map<string, string | undefined>()
  private orgRoles = new Map<string, Role>()
  private teams: TeamDetail[] = [{ id: 't1', name: 'Bible team', projects: [{ id: 'sample', name: 'Bible · Orrin (sample)', roleLevel: 400 }] }]
  private memberLaneIds = new Map<string, string[]>()
  private removed = new Set<string>()
  readonly made: { assignments: NewAssignment[] } = { assignments: [] }
  private wait = () => new Promise<void>((r) => setTimeout(r, 200))
  private readonly people: Record<string, string> = { '1': 'alice', '2': 'carol', '3': 'bob', '4': 'vera' }

  /** The sample's lists with what was made and changed here. */
  applyOrgs(list: OrgSummary[]) {
    return [...list, ...this.orgs]
  }
  private names = new Map<string, string>()
  applyProjects(list: ProjectSummary[]) {
    for (const p of [...list, ...this.projects]) this.names.set(p.id, p.name)
    return [...list, ...this.projects].map((p) => ({ ...p, archived: this.archived.get(p.id) ?? p.archived, ...(this.managers.has(p.id) ? { managerName: this.managers.get(p.id) } : {}) }))
  }
  restore(projectId: string) {
    this.archived.set(projectId, false)
  }
  /** A person's organization role with the changes made here; you own an organization you made. */
  memberRole(orgId: string, username: string, base: Role): Role {
    const set = this.orgRoles.get(`${orgId}/${username}`)
    if (set) return set
    return username === 'alice' && this.orgs.some((o) => o.id === orgId) ? 'owner' : base
  }

  async createOrg(name: string) {
    await this.wait()
    const o: OrgSummary = { id: `sample-org-${Date.now().toString(36)}`, name, role: 'owner' }
    this.orgs.push(o)
    return o
  }
  async createProject(id: string, p: NewProject) {
    await this.wait()
    if (!this.projects.some((x) => x.id === id)) {
      const org = [...this.orgs, { id: 'hope', name: 'Hope Translation Team' }, { id: 'valley', name: 'Valley Readers' }].find((o) => o.id === p.orgId)
      this.projects.push({ id, orgId: p.orgId, orgName: org?.name ?? '', name: p.name, sourceLanguage: p.sourceLanguage, targetLanguage: p.targetLanguage, delivers: p.delivers, role: 'owner', files: [], archived: false, paused: false, updatedAt: Date.now() })
    }
    return { languagesFailed: false }
  }
  async archiveProject(projectId: string) {
    await this.wait()
    this.archived.set(projectId, true)
  }
  async setManager(projectId: string, userId: string | null) {
    await this.wait()
    this.managers.set(projectId, userId ? this.people[userId] : undefined)
  }
  async lanes(): Promise<Lane[]> {
    return [
      { id: 'lane-src', role: 'source', language: 'English', name: 'English', legacyTag: null },
      { id: 'lane-orrin', role: 'target', language: 'Orrin', name: 'Orrin', legacyTag: '' },
    ]
  }
  async chapters(_p: string, fileId: string) {
    return fileId === 'psalms' ? ['1', '23', '121'] : ['1', '2', '3']
  }
  async assign(a: NewAssignment) {
    await this.wait()
    this.made.assignments.push(a)
    return `sample-assignment-${this.made.assignments.length}`
  }
  async setOrgRole(orgId: string, username: string, role: Role) {
    await this.wait()
    this.orgRoles.set(`${orgId}/${username}`, role)
  }
  async accessAudit(): Promise<AuditPerson[]> {
    await this.wait()
    return [
      { userId: '1', username: 'alice', name: 'Alice', orgRole: 'maintainer', teams: ['Bible team'], projects: [{ name: 'Bible · Orrin (sample)', role: 'maintainer' }, { name: 'Ruth · Orrin audio (sample)', role: 'contributor' }] },
      { userId: '2', username: 'carol', name: 'Carol', orgRole: 'project_lead', teams: ['Bible team'], projects: [{ name: 'Bible · Orrin (sample)', role: 'project_lead' }] },
      { userId: '3', username: 'bob', name: 'Bob', orgRole: 'contributor', teams: [], projects: [{ name: 'Bible · Orrin (sample)', role: 'contributor' }] },
      { userId: '4', username: 'vera', name: 'Vera', orgRole: 'viewer', teams: [], projects: [{ name: 'Bible · Orrin (sample)', role: 'viewer' }] },
    ]
  }
  async personAccess(orgId: string, userId: string): Promise<PersonAccess> {
    await this.wait()
    const day = 86_400_000
    const org: ScopeRef = { type: 'org', id: orgId, name: 'Hope Translation Team' }
    const grants: Grant[] = [
      { grant: { type: 'org', id: orgId }, path: [org], role: userId === '1' ? 'maintainer' : 'contributor', grantedBy: 'alice', grantedAt: new Date(Date.now() - 40 * day).toISOString() },
      { grant: { type: 'team', id: 't1' }, path: [org, { type: 'team', id: 't1', name: 'Bible team' }], role: 'contributor', grantedBy: 'alice', grantedAt: new Date(Date.now() - 30 * day).toISOString() },
      { grant: { type: 'project', id: 'sample' }, path: [org, { type: 'project', id: 'sample', name: 'Bible · Orrin (sample)' }], role: 'contributor', grantedBy: 'carol', grantedAt: new Date(Date.now() - 9 * day).toISOString() },
    ].filter((g) => !this.removed.has(`${userId}/${g.grant.type}/${g.grant.id}`)) as Grant[]
    const changed: HistoryEntry = { kind: 'changed', at: new Date(Date.now() - 2 * day).toISOString(), by: 'alice', path: [org, { type: 'project', id: 'sample', name: 'Bible · Orrin (sample)' }], before: 'reviewer', after: 'contributor' }
    const history: HistoryEntry[] = [
      changed,
      ...grants.map((g) => ({ kind: 'granted' as const, at: g.grantedAt!, by: g.grantedBy, path: g.path, before: null, after: g.role })),
    ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    return { grants, history }
  }
  async removeGrant(_o: string, userId: string, grant: Grant['grant']) {
    await this.wait()
    this.removed.add(`${userId}/${grant.type}/${grant.id}`)
  }
  async memberLanes(projectId: string, userId: string) {
    await this.wait()
    return { laneIds: this.memberLaneIds.get(`${projectId}/${userId}`) ?? [], lanes: [{ id: 'lane-orrin', name: 'Orrin' }, { id: 'lane-orrin-easy', name: 'Orrin (easy reading)' }] }
  }
  async setMemberLanes(projectId: string, userId: string, laneIds: string[]) {
    await this.wait()
    this.memberLaneIds.set(`${projectId}/${userId}`, laneIds)
  }
  async team(_o: string, teamId: string) {
    await this.wait()
    const t = this.teams.find((x) => x.id === teamId)
    if (!t) throw new ServerError('That team isn’t here any more.', 'refused', 404)
    return { ...t, projects: [...t.projects] }
  }
  async createTeam(_o: string, name: string) {
    await this.wait()
    const id = `t${this.teams.length + 1}`
    this.teams.push({ id, name, projects: [] })
    return { id }
  }
  async renameTeam(_o: string, teamId: string, name: string) {
    await this.wait()
    const t = this.teams.find((x) => x.id === teamId)
    if (t) t.name = name
  }
  async moveProject(_o: string, projectId: string, to: string | null, from: TeamDetail[]) {
    await this.wait()
    const plan = planMove(projectId, from, to)
    if (!plan) return
    for (const a of plan.attach) {
      const t = this.teams.find((x) => x.id === a.teamId)
      const name = this.names.get(projectId) ?? this.teams.flatMap((x) => x.projects).find((p) => p.id === projectId)?.name ?? projectId
      t?.projects.push({ id: projectId, name, roleLevel: a.roleLevel, ...(a.laneIds ? { laneIds: a.laneIds } : {}) })
    }
    for (const d of plan.detach) {
      const t = this.teams.find((x) => x.id === d)
      if (t) t.projects = t.projects.filter((p) => p.id !== projectId)
    }
  }
  /** The sample's teams, as OrgApi.teams lists them. */
  teamList() {
    return this.teams.map((t) => ({ id: t.id, name: t.name, members: t.id === 't1' ? 3 : 0, projects: t.projects.length }))
  }
}
