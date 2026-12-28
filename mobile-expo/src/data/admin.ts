// Area 8: running a project from a phone. People and their roles, invitation links, personal PIN links (q219),
// project settings, the deadline, and your own preferences. One interface, two servers:
//   - HttpAdmin talks to the identity worker with the same endpoints as the website:
//       GET/POST /api/v2/projects/:id/members, DELETE …/members/:userId
//       GET/POST /api/v2/projects/:id/invites, DELETE …/invites/:token
//       POST /api/v2/access-links (a person's link + PIN; project leads and up), POST …/:token/revoke
//       GET/PUT /api/v2/projects/:id/settings (versioned; writes are Maintainer and up)
//       PATCH /api/v2/projects/:id/deadline, PATCH /api/v2/projects/:id (rename), POST …/archive
//       GET/PATCH /api/v2/auth/me/preferences (yours, on every device)
//       GET /api/v2/orgs/:id/members
//   - SampleAdmin keeps the same things on the phone for the sample.
// Every list is cached on the phone by the caller (session.ts), so the screens show the last copy with no signal.

import { writableSettings } from './agentSettings'
import { request } from './net'
import { isoTime } from './org'
import { ROLE_ORDER, ServerError, roleFromWire } from './server'
import type { Role } from './types'

export type Member = { userId: string; username: string; email?: string; role: Role; source?: string; isMe?: boolean }
export type InviteLink = { token: string; role: Role; email?: string | null; createdAt?: string; expiresAt?: string | null }
export type PinLink = { token: string; userId: string; username: string; role: Role; expiresAt: string; pin?: string; revoked?: boolean }
/**
 * A project's settings as the identity worker sends them, with what the project inherits from its organization (the
 * website's useProjectSettings reads the same response): the org policy (export, import and assignment floors), the
 * import floor the project enforces, and the org's media defaults (timing lock, who adds and removes lines).
 */
export type ProjectSettings = {
  settings: Record<string, unknown>
  version: number
  orgPolicy?: { exportMinRole?: number | null; importMinRole?: number; assignmentMinRole?: number; allowSelfAssignment?: boolean }
  importFloor?: { org: number; project: number | null; effective: number }
  orgMediaDefaults?: Record<string, unknown>
}

export interface AdminApi {
  members(projectId: string): Promise<Member[]>
  setRole(projectId: string, username: string, role: Role): Promise<void>
  removeMember(projectId: string, userId: string): Promise<void>
  invites(projectId: string): Promise<InviteLink[]>
  createInvite(projectId: string, o: { role: Role; email?: string; days?: number | null }): Promise<InviteLink>
  revokeInvite(projectId: string, token: string): Promise<void>
  createPinLink(projectId: string, member: Member, pin: string, role: Role): Promise<PinLink>
  revokePinLink(token: string): Promise<void>
  settings(projectId: string): Promise<ProjectSettings>
  saveSettings(projectId: string, settings: Record<string, unknown>, version: number): Promise<ProjectSettings>
  setDeadline(projectId: string, deadline: string | null): Promise<void>
  rename(projectId: string, name: string): Promise<void>
  preferences(): Promise<Record<string, unknown>>
  savePreferences(set: Record<string, unknown>): Promise<void>
  orgMembers(orgId: string): Promise<Member[]>
}

export const roleLevel = (role: Role) => (ROLE_ORDER.indexOf(role) + 1) * 100

/** Where a personal link opens on a phone (the PIN goes separately). */
export const pinLinkUrl = (token: string) => `https://aquilla.app/link/${token}`
export const inviteUrl = (token: string) => `https://aquilla.app/join/${token}`

export class HttpAdmin implements AdminApi {
  constructor(
    private readonly identityBase: string,
    private readonly token: () => string,
    private readonly me: () => string,
  ) {}

  private req<T>(path: string, o: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } = {}) {
    return request<T>(`${this.identityBase}${path}`, { token: this.token(), method: o.method, body: o.body, retries: o.method && o.method !== 'GET' ? 0 : 2 })
  }

  async members(projectId: string): Promise<Member[]> {
    try {
      const r = await this.req<{ members: { userId: number | string; username: string; email?: string; role: { level: number; name: string; source?: string } }[] }>(`/api/v2/projects/${encodeURIComponent(projectId)}/members`)
      return r.data.members.map((m) => ({ userId: String(m.userId), username: m.username, email: m.email, role: roleFromWire(m.role.name, m.role.level), source: m.role.source === 'override' ? 'direct' : m.role.source, isMe: m.username === this.me() }))
    } catch (e) {
      if (e instanceof ServerError && e.status === 403) throw new ServerError('Your organization shows the member list only to some roles. A Project lead can see it.', 'refused', 403)
      throw e
    }
  }

  async setRole(projectId: string, username: string, role: Role) {
    await this.req(`/api/v2/projects/${encodeURIComponent(projectId)}/members`, { method: 'POST', body: { username, role: roleLevel(role), allCurrentLanes: true } })
  }

  async removeMember(projectId: string, userId: string) {
    await this.req(`/api/v2/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' })
  }

  async invites(projectId: string): Promise<InviteLink[]> {
    const r = await this.req<{ invites: { token: string; role: { level: number; name: string }; createdAt: string; expiresAt: string | null; email: string | null }[] }>(`/api/v2/projects/${encodeURIComponent(projectId)}/invites`)
    return r.data.invites.map((i) => ({ token: i.token, role: roleFromWire(i.role.name, i.role.level), createdAt: isoTime(i.createdAt) ?? undefined, expiresAt: isoTime(i.expiresAt), email: i.email }))
  }

  async createInvite(projectId: string, o: { role: Role; email?: string; days?: number | null }): Promise<InviteLink> {
    const r = await this.req<{ token: string; role: number; expiresAt: string | null; email?: string }>(`/api/v2/projects/${encodeURIComponent(projectId)}/invites`, {
      method: 'POST',
      body: { role: roleLevel(o.role), ...(o.email ? { email: o.email } : {}), ...(o.days !== undefined ? { expires_in_days: o.days } : {}), allCurrentLanes: true },
    })
    return { token: r.data.token, role: roleFromWire(undefined, r.data.role), expiresAt: isoTime(r.data.expiresAt), email: r.data.email ?? null }
  }

  async revokeInvite(projectId: string, token: string) {
    await this.req(`/api/v2/projects/${encodeURIComponent(projectId)}/invites/${encodeURIComponent(token)}`, { method: 'DELETE' })
  }

  async createPinLink(projectId: string, member: Member, pin: string, role: Role): Promise<PinLink> {
    const userId = Number(member.userId)
    if (!Number.isInteger(userId)) throw new ServerError('This person has no account number the server knows.', 'refused')
    let r: { data: { token: string; expiresAt: string; role: number } }
    try {
      r = await this.req<{ token: string; expiresAt: string; role: number }>(`/api/v2/access-links`, { method: 'POST', body: { projectId, userId, pin, roleLevel: roleLevel(role) } })
    } catch (e) {
      // The server keeps PIN links behind a switch (ACCESS_LINKS_ENABLED, off on every deployed server for now), and
      // only binds a link to an account with no access anywhere else (a fresh volunteer account).
      if (e instanceof ServerError && e.status === 404 && /switched off/i.test(e.message)) throw new ServerError('Personal PIN links are switched off on this server for now. Use an invitation link instead.', 'refused', 404)
      if (e instanceof ServerError && e.status === 403 && /elsewhere|outside|footprint|other/i.test(e.message)) throw new ServerError('A PIN link only works for a new account that has no access anywhere else. Use an invitation link for this person.', 'refused', 403)
      throw e
    }
    return { token: r.data.token, userId: member.userId, username: member.username, role: roleFromWire(undefined, r.data.role), expiresAt: r.data.expiresAt, pin }
  }

  async revokePinLink(token: string) {
    await this.req(`/api/v2/access-links/${encodeURIComponent(token)}/revoke`, { method: 'POST' })
  }

  async settings(projectId: string): Promise<ProjectSettings> {
    const r = await this.req<Omit<ProjectSettings, 'settings' | 'version'> & { settings?: Record<string, unknown>; version?: number }>(`/api/v2/projects/${encodeURIComponent(projectId)}/settings`)
    return {
      settings: r.data.settings ?? {},
      version: r.data.version ?? 0,
      ...(r.data.orgPolicy ? { orgPolicy: r.data.orgPolicy } : {}),
      ...(r.data.importFloor ? { importFloor: r.data.importFloor } : {}),
      ...(r.data.orgMediaDefaults ? { orgMediaDefaults: r.data.orgMediaDefaults } : {}),
    }
  }

  async saveSettings(projectId: string, settings: Record<string, unknown>, version: number): Promise<ProjectSettings> {
    try {
      const r = await this.req<{ settings?: Record<string, unknown>; version?: number }>(`/api/v2/projects/${encodeURIComponent(projectId)}/settings`, { method: 'PUT', body: { settings: writableSettings(settings), ifMatchVersion: version } })
      return { settings: r.data.settings ?? settings, version: r.data.version ?? version + 1 }
    } catch (e) {
      if (e instanceof ServerError && e.status === 409) throw new ServerError('Someone changed the settings at the same time. The newest are shown; make your change again.', 'refused', 409)
      throw e
    }
  }

  async setDeadline(projectId: string, deadline: string | null) {
    await this.req(`/api/v2/projects/${encodeURIComponent(projectId)}/deadline`, { method: 'PATCH', body: { deadline } })
  }

  async rename(projectId: string, name: string) {
    await this.req(`/api/v2/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body: { name } })
  }

  async preferences(): Promise<Record<string, unknown>> {
    const r = await this.req<{ preferences?: Record<string, unknown> }>(`/api/v2/auth/me/preferences`)
    return r.data.preferences ?? {}
  }

  async savePreferences(set: Record<string, unknown>) {
    await this.req(`/api/v2/auth/me/preferences`, { method: 'PATCH', body: { set } })
  }

  async orgMembers(orgId: string): Promise<Member[]> {
    const r = await this.req<{ members?: { userId?: number | string; id?: number | string; username: string; email?: string; role?: { level: number; name: string } | string; roleLevel?: number }[] }>(`/api/v2/orgs/${encodeURIComponent(orgId)}/members`)
    return (r.data.members ?? []).map((m) => ({
      userId: String(m.userId ?? m.id ?? m.username),
      username: m.username,
      email: m.email,
      role: typeof m.role === 'string' ? roleFromWire(m.role, m.roleLevel) : roleFromWire(m.role?.name, m.role?.level ?? m.roleLevel),
      isMe: m.username === this.me(),
    }))
  }
}

/** The sample's people and settings, kept on the phone. */
export class SampleAdmin implements AdminApi {
  private people: Member[] = [
    { userId: '1', username: 'alice', email: 'alice@example.org', role: 'maintainer', isMe: true },
    { userId: '2', username: 'carol', email: 'carol@example.org', role: 'maintainer' },
    { userId: '3', username: 'bob', email: 'bob@example.org', role: 'contributor' },
    { userId: '4', username: 'vera', email: 'vera@example.org', role: 'viewer' },
  ]
  private links: InviteLink[] = [{ token: 'sample-invite-1', role: 'contributor', createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), expiresAt: new Date(Date.now() + 27 * 86_400_000).toISOString(), email: null }]
  private store: ProjectSettings = { settings: { validationCount: 1, validationCountAudio: 1, commentCreateMinRole: 200, commentResolveMinRole: 400 }, version: 1 }
  private prefs: Record<string, unknown> = { 'recorder.countdown': 'normal', 'recorder.countdownBeep': true, 'recorder.moveOnAfterSaving.v2': false, 'recorder.format': 'wav', 'timeline.snap': true, 'timeline.followPlayhead': true }
  private wait = () => new Promise<void>((r) => setTimeout(r, 250))

  async members() {
    await this.wait()
    return this.people.map((m) => ({ ...m }))
  }
  async setRole(_p: string, username: string, role: Role) {
    await this.wait()
    const found = this.people.find((m) => m.username === username)
    if (found) found.role = role
    else this.people.push({ userId: String(this.people.length + 1), username, role })
  }
  async removeMember(_p: string, userId: string) {
    await this.wait()
    this.people = this.people.filter((m) => m.userId !== userId)
  }
  async invites() {
    await this.wait()
    return this.links.map((l) => ({ ...l }))
  }
  async createInvite(_p: string, o: { role: Role; email?: string; days?: number | null }) {
    await this.wait()
    const link: InviteLink = { token: `sample-invite-${Date.now().toString(36)}`, role: o.role, email: o.email ?? null, createdAt: new Date().toISOString(), expiresAt: o.days === null ? null : new Date(Date.now() + (o.days ?? 30) * 86_400_000).toISOString() }
    this.links.unshift(link)
    return link
  }
  async revokeInvite(_p: string, token: string) {
    await this.wait()
    this.links = this.links.filter((l) => l.token !== token)
  }
  async createPinLink(_p: string, member: Member, pin: string, role: Role): Promise<PinLink> {
    await this.wait()
    return { token: `sample-pin-${Date.now().toString(36)}`, userId: member.userId, username: member.username, role, expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(), pin }
  }
  async revokePinLink() {
    await this.wait()
  }
  async settings() {
    await this.wait()
    return { settings: { ...this.store.settings }, version: this.store.version }
  }
  async saveSettings(_p: string, settings: Record<string, unknown>, version: number) {
    await this.wait()
    if (version !== this.store.version) throw new ServerError('Someone changed the settings at the same time. The newest are shown; make your change again.', 'refused', 409)
    this.store = { settings: { ...settings }, version: version + 1 }
    return { ...this.store }
  }
  async setDeadline(_p: string, deadline: string | null) {
    await this.wait()
    this.store.settings = { ...this.store.settings, deadline }
  }
  async rename() {
    await this.wait()
  }
  async preferences() {
    await this.wait()
    return { ...this.prefs }
  }
  async savePreferences(set: Record<string, unknown>) {
    await this.wait()
    this.prefs = { ...this.prefs, ...set }
  }
  async orgMembers() {
    return this.members()
  }
}
