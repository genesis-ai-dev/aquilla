// Area 8's state: each project's people, invitation links, personal PIN links and settings, and your preferences,
// as last seen (kept on the phone, so the pages open at once and still show something with no signal). Changes
// to settings and preferences save on the phone first, with Undo, and are sent when there is a connection (the
// offline strip counts them). Changes to people need a connection, and say so: who can get in is never left
// half-done on a phone.

import { useSyncExternalStore } from 'react'
import type { AppServer } from '../data/server'
import { ROLE_NAME, ServerError } from '../data/server'
import type { InviteLink, Member, PinLink, ProjectSettings } from '../data/admin'
import type { KeyValueStorage } from '../data/storage'
import type { Role } from '../data/types'

const KEY = 'aquilla.admin.v1'

export type ProjectAdmin = {
  members?: Member[]
  membersError?: string
  invites?: InviteLink[]
  pinLinks: PinLink[]
  settings?: ProjectSettings
  /** Setting changes made on the phone and not sent yet. */
  pending: Record<string, unknown>
  /** Who changed each setting last, and when (shown under its (i)). */
  changedBy: Record<string, { by: string; at: number }>
  at?: number
  /** A new name given on this phone (the project list catches up on its next refresh). */
  name?: string
}

type Persisted = { projects: Record<string, ProjectAdmin>; prefs?: Record<string, unknown>; pendingPrefs: Record<string, unknown> }

export class AdminState {
  private p: Persisted
  private listeners = new Set<() => void>()
  private rev = 0
  loading = new Set<string>()
  error: string | undefined

  constructor(
    private readonly storage: KeyValueStorage,
    private readonly server: () => AppServer,
    private readonly online: () => boolean,
    private readonly me: () => string,
  ) {
    let saved: Partial<Persisted> = {}
    try {
      const raw = storage.get(KEY)
      if (raw) saved = JSON.parse(raw) as Partial<Persisted>
    } catch {
      saved = {}
    }
    this.p = { projects: {}, pendingPrefs: {}, ...saved }
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
  getRev = () => this.rev
  private emit() {
    this.rev += 1
    this.storage.set(KEY, JSON.stringify(this.p))
    for (const l of this.listeners) l()
  }

  project(projectId: string): ProjectAdmin {
    let x = this.p.projects[projectId]
    if (!x) {
      x = { pinLinks: [], pending: {}, changedBy: {} }
      this.p.projects[projectId] = x
    }
    return x
  }

  /** A setting as the phone shows it: a change waiting to be sent, else the server's. */
  setting<T>(projectId: string, key: string, fallback: T): T {
    const x = this.project(projectId)
    if (key in x.pending) return x.pending[key] as T
    const v = x.settings?.settings[key]
    return v === undefined || v === null ? fallback : (v as T)
  }

  get waitingCount() {
    return Object.values(this.p.projects).reduce((n, x) => n + Object.keys(x.pending).length, 0) + Object.keys(this.p.pendingPrefs).length
  }

  private say(e: unknown) {
    if (e instanceof ServerError) return e.kind === 'offline' ? 'No connection: showing what this phone saw last.' : e.message
    return e instanceof Error ? e.message : 'Something went wrong.'
  }

  /** Brings a project's people, links and settings up to date (the last copy stays if it can't). */
  async load(projectId: string, opts: { invites?: boolean } = {}) {
    if (!this.online() || this.loading.has(projectId)) return
    this.loading.add(projectId)
    this.emit()
    const admin = this.server().admin
    const x = this.project(projectId)
    try {
      await this.flush(projectId)
      const [members, settings, invites] = await Promise.allSettled([admin.members(projectId), admin.settings(projectId), opts.invites ? admin.invites(projectId) : Promise.resolve(undefined)])
      if (members.status === 'fulfilled') {
        x.members = members.value
        x.membersError = undefined
      } else x.membersError = this.say(members.reason)
      if (settings.status === 'fulfilled') x.settings = settings.value
      if (invites.status === 'fulfilled' && invites.value) x.invites = invites.value
      x.at = Date.now()
      this.error = undefined
    } catch (e) {
      this.error = this.say(e)
    } finally {
      this.loading.delete(projectId)
      this.emit()
    }
  }

  /** Changes a project setting on the phone at once; it is sent now, or when the connection is back. */
  changeSetting(projectId: string, key: string, value: unknown) {
    const x = this.project(projectId)
    const before = key in x.pending ? x.pending[key] : x.settings?.settings[key]
    x.pending = { ...x.pending, [key]: value }
    x.changedBy[key] = { by: this.me(), at: Date.now() }
    this.emit()
    void this.flush(projectId)
    return () => {
      x.pending = { ...x.pending, [key]: before }
      this.emit()
      void this.flush(projectId)
    }
  }

  /** Sends waiting setting changes (one versioned write). Someone else's change at the same moment wins, with a note. */
  async flush(projectId: string): Promise<string | undefined> {
    const x = this.project(projectId)
    if (!Object.keys(x.pending).length || !this.online()) return undefined
    const admin = this.server().admin
    try {
      const base = x.settings ?? (await admin.settings(projectId))
      const sent = { ...x.pending }
      const saved = await admin.saveSettings(projectId, { ...base.settings, ...sent }, base.version)
      x.settings = saved
      for (const k of Object.keys(sent)) if (x.pending[k] === sent[k]) delete x.pending[k]
      x.pending = { ...x.pending }
      this.emit()
      return undefined
    } catch (e) {
      if (e instanceof ServerError && e.kind === 'offline') return undefined
      const why = this.say(e)
      if (e instanceof ServerError && (e.status === 409 || e.status === 403)) {
        x.pending = {}
        try {
          x.settings = await admin.settings(projectId)
        } catch {
          // keep the last copy
        }
      }
      this.error = why
      this.emit()
      return why
    }
  }

  async setRole(projectId: string, member: Member, role: Role): Promise<string | undefined> {
    if (!this.online()) return 'Changing someone’s role needs a connection.'
    try {
      const api = this.server().admin
      await api.setRole(projectId, member.username, role)
      const x = this.project(projectId)
      // Read the list back: the server reports each person's highest role (an organization role above the project
      // role still wins), so the phone shows what really applies, never just what was picked.
      const fresh = await api.members(projectId).catch(() => undefined)
      x.members = fresh ?? x.members?.map((m) => (m.userId === member.userId ? { ...m, role } : m))
      this.emit()
      const now = fresh?.find((m) => m.userId === member.userId)
      if (now && now.role !== role) return `Saved for this project, but ${member.username} keeps ${ROLE_NAME[now.role]} through the ${now.source === 'org' ? 'organization' : now.source ?? 'organization'}, which is higher.`
      return undefined
    } catch (e) {
      return this.say(e)
    }
  }

  async addPerson(projectId: string, username: string, role: Role): Promise<string | undefined> {
    if (!this.online()) return 'Adding someone needs a connection.'
    try {
      await this.server().admin.setRole(projectId, username, role)
      await this.load(projectId)
      return undefined
    } catch (e) {
      return this.say(e)
    }
  }

  async remove(projectId: string, member: Member): Promise<string | undefined> {
    if (!this.online()) return 'Removing someone needs a connection.'
    try {
      await this.server().admin.removeMember(projectId, member.userId)
      const x = this.project(projectId)
      x.members = x.members?.filter((m) => m.userId !== member.userId)
      this.emit()
      return undefined
    } catch (e) {
      return this.say(e)
    }
  }

  async createInvite(projectId: string, o: { role: Role; email?: string; days?: number | null }): Promise<InviteLink | string> {
    if (!this.online()) return 'Making a link needs a connection.'
    try {
      const link = await this.server().admin.createInvite(projectId, o)
      const x = this.project(projectId)
      x.invites = [link, ...(x.invites ?? [])]
      this.emit()
      return link
    } catch (e) {
      return this.say(e)
    }
  }

  async revokeInvite(projectId: string, token: string): Promise<string | undefined> {
    if (!this.online()) return 'Turning a link off needs a connection.'
    try {
      await this.server().admin.revokeInvite(projectId, token)
      const x = this.project(projectId)
      x.invites = x.invites?.filter((l) => l.token !== token)
      this.emit()
      return undefined
    } catch (e) {
      return this.say(e)
    }
  }

  async createPinLink(projectId: string, member: Member, role: Role): Promise<PinLink | string> {
    if (!this.online()) return 'Making a link needs a connection.'
    const pin = String(1000 + Math.floor(Math.random() * 9000))
    try {
      const link = await this.server().admin.createPinLink(projectId, member, pin, role)
      const x = this.project(projectId)
      x.pinLinks = [link, ...x.pinLinks]
      this.emit()
      return link
    } catch (e) {
      return this.say(e)
    }
  }

  async revokePinLink(projectId: string, token: string): Promise<string | undefined> {
    if (!this.online()) return 'Turning a link off needs a connection.'
    try {
      await this.server().admin.revokePinLink(token)
      const x = this.project(projectId)
      x.pinLinks = x.pinLinks.map((l) => (l.token === token ? { ...l, revoked: true, pin: undefined } : l))
      this.emit()
      return undefined
    } catch (e) {
      return this.say(e)
    }
  }

  async setDeadline(projectId: string, deadline: string | null): Promise<string | undefined> {
    if (!this.online()) return 'Changing the deadline needs a connection.'
    try {
      await this.server().admin.setDeadline(projectId, deadline)
      const x = this.project(projectId)
      if (x.settings) x.settings = { ...x.settings, settings: { ...x.settings.settings, deadline } }
      this.emit()
      return undefined
    } catch (e) {
      return this.say(e)
    }
  }

  async rename(projectId: string, name: string): Promise<string | undefined> {
    if (!this.online()) return 'Renaming needs a connection.'
    try {
      await this.server().admin.rename(projectId, name)
      this.project(projectId).name = name
      this.emit()
      return undefined
    } catch (e) {
      return this.say(e)
    }
  }

  // ---------------------------------------------------------------- preferences (yours, on every device)

  pref<T>(key: string, fallback: T): T {
    if (key in this.p.pendingPrefs) return this.p.pendingPrefs[key] as T
    const v = this.p.prefs?.[key]
    return v === undefined ? fallback : (v as T)
  }

  async loadPrefs() {
    if (!this.online()) return
    try {
      await this.flushPrefs()
      this.p.prefs = await this.server().admin.preferences()
      this.emit()
    } catch {
      // keep the last copy
    }
  }

  setPref(key: string, value: unknown) {
    this.p.pendingPrefs = { ...this.p.pendingPrefs, [key]: value }
    this.emit()
    void this.flushPrefs()
  }

  async flushPrefs() {
    const set = { ...this.p.pendingPrefs }
    if (!Object.keys(set).length || !this.online()) return
    try {
      await this.server().admin.savePreferences(set)
      this.p.prefs = { ...this.p.prefs, ...set }
      for (const k of Object.keys(set)) if (this.p.pendingPrefs[k] === set[k]) delete this.p.pendingPrefs[k]
      this.p.pendingPrefs = { ...this.p.pendingPrefs }
      this.emit()
    } catch {
      // stays waiting
    }
  }

  /** Everything waiting goes out (called when the connection comes back). */
  async flushAll() {
    for (const id of Object.keys(this.p.projects)) await this.flush(id)
    await this.flushPrefs()
  }

  /** Signing out forgets other people's details kept on the phone. */
  clear() {
    if (!Object.keys(this.p.projects).length && !this.p.prefs) return
    this.p = { projects: {}, pendingPrefs: {} }
    this.emit()
  }
}

export function useAdminState(admin: AdminState) {
  useSyncExternalStore(admin.subscribe, admin.getRev)
  return admin
}
