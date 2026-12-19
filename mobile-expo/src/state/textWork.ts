// Text work beyond a line's words, as the website does it (Lane B, Dec 16): key terms, recently deleted files, a
// file's name, group and milestones. Reads use the website's own endpoints and are kept on the phone, so each list
// still shows with no signal; writes are the website's sync events, sent through the phone's project-event outbox
// (data/projectEvents.ts) and shown at once, before the server has them.
//
//   Reads (sync worker, project token "__project__"; org list on identity):
//     GET /api/v1/projects/:id/concepts                       key terms
//     GET /api/v1/projects/:id/files?trash=1                  a project's deleted files
//     GET /api/v2/orgs/:orgId/deleted-files                   every deleted file in an organization
//     GET /api/v1/projects/:id/files/:fileId/milestones       a file's hand-set milestones
//   Writes (POST /events): term.create / term.update / term.delete ("__project__"), file.rename, file.corpus.set,
//   file.restore, file.milestone.set / file.milestone.remove (a token for that file).

import { useSyncExternalStore } from 'react'
import { onReach, request, uuidv7 } from '../data/net'
import { httpSender, PROJECT_FILE, ProjectEvents, type ProjectEvent } from '../data/projectEvents'
import { ServerError, type AppServer } from '../data/server'
import type { KeyValueStorage } from '../data/storage'

export type TermStatus = 'active' | 'draft' | 'deprecated'
export type Rendering = { rendering: string; status: 'preferred' | 'admitted' | 'forbidden'; laneId?: string }
export type Term = { id: string; sourceTerm: string; renderings: Rendering[]; notes?: string; status: TermStatus }
export type DeletedFile = { fileId: string; name: string; projectId: string; projectName?: string; deletedAt: number; joinedInto?: string }
export type Milestone = { id: string; name: string; startCellId: string; endCellId: string }
export type Attachment = { id: string; objectName: string; name: string; mimeType: string; sizeBytes: number }
/** Sends a file on the phone as one request's body (the native streamed upload). */
export type Uploader = (url: string, path: string, size: number, contentType: string, authorization: string) => Promise<{ status: number; body: string }>

/** What the server takes (sync-worker attachments route): pictures and PDFs, 25 MB at most; never SVG. */
export const ATTACH_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/tiff', 'application/pdf']
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'application/pdf': 'pdf' }
export function attachRefusal(f: { size: number; mimeType: string }): string | undefined {
  if (!ATTACH_TYPES.includes(f.mimeType)) return 'Only pictures and PDFs can be attached.'
  if (f.size > 25 * 1024 * 1024) return 'That file is too big (25 MB at most).'
  return undefined
}

type Cache = {
  terms: Record<string, Term[]>
  deleted: Record<string, DeletedFile[]>
  orgDeleted: Record<string, DeletedFile[]>
  milestones: Record<string, Milestone[]>
  attachments?: Record<string, Attachment[]>
  /** A file's new name or group, made on this phone: shown until the server's list says the same. */
  files: Record<string, { name?: string; group?: string | null }>
  at: Record<string, number>
}

/** Kept per account (review Dec 16, #4): B never sees A's cached terms, deleted files or milestones. */
const LEGACY_KEY = 'aquilla.textWork.v1'
export const textWorkKey = (account: string) => `aquilla.textWork.v2:${account}`
const empty = (): Cache => ({ terms: {}, deleted: {}, orgDeleted: {}, milestones: {}, files: {}, at: {} })

/** Applies waiting key-term events over the last list read, so a change shows before it is sent. */
export function termsWith(list: Term[], events: Pick<ProjectEvent, 'kind' | 'payload'>[]): Term[] {
  let out = [...list]
  for (const e of events) {
    const p = e.payload as Record<string, unknown> & { conceptId: string }
    if (e.kind === 'term.create') out = [...out.filter((t) => t.id !== p.conceptId), { id: p.conceptId, sourceTerm: String(p.sourceTerm), renderings: (p.renderings as Rendering[]) ?? [], notes: p.notes as string | undefined, status: (p.status as TermStatus) ?? 'draft' }]
    else if (e.kind === 'term.update') out = out.map((t) => (t.id === p.conceptId ? { ...t, ...(p.sourceTerm !== undefined ? { sourceTerm: String(p.sourceTerm) } : {}), ...(p.renderings ? { renderings: p.renderings as Rendering[] } : {}), ...(p.notes !== undefined ? { notes: p.notes as string } : {}) } : t))
    else if (e.kind === 'term.approve') out = out.map((t) => (t.id === p.conceptId ? { ...t, status: 'active' as const } : t))
    else if (e.kind === 'term.delete') out = out.filter((t) => t.id !== p.conceptId)
  }
  return out.sort((a, b) => a.sourceTerm.localeCompare(b.sourceTerm))
}

/** Applies waiting milestone events over a file's last list. */
export function milestonesWith(list: Milestone[], events: Pick<ProjectEvent, 'kind' | 'payload'>[]): Milestone[] {
  let out = [...list]
  for (const e of events) {
    const p = e.payload as Record<string, string>
    if (e.kind === 'file.milestone.set') out = [...out.filter((m) => m.id !== p.milestoneId), { id: p.milestoneId!, name: p.name!, startCellId: p.startCellId!, endCellId: p.endCellId! }]
    else if (e.kind === 'file.milestone.remove') out = out.filter((m) => m.id !== p.milestoneId)
  }
  return out
}

function termFromWire(c: { conceptId: string; sourceTerm: string; renderings?: Rendering[]; notes?: string | null; status?: TermStatus; deletedAt?: unknown }): Term {
  return { id: c.conceptId, sourceTerm: c.sourceTerm, renderings: c.renderings ?? [], notes: c.notes ?? undefined, status: c.status ?? 'active' }
}

export class TextWork {
  readonly events: ProjectEvents
  private caches = new Map<string, Cache>()
  private listeners = new Set<() => void>()
  private revision = 0
  readonly loading = new Set<string>()
  /** The sample's own server-side lists (no server to ask). */
  private sample = { terms: {} as Record<string, Term[]>, deleted: {} as Record<string, DeletedFile[]>, milestones: {} as Record<string, Milestone[]> }

  constructor(
    private readonly storage: KeyValueStorage,
    private readonly server: () => AppServer,
    private readonly canReach: () => boolean,
    private readonly me: () => string,
  ) {
    // The one cache from before Dec 16 can't be told apart by account; it only held copies of server lists, read again
    storage.remove(LEGACY_KEY)
    this.events = new ProjectEvents(storage, (projectId, fileId, events) => this.send(projectId, fileId, events), me)
    this.events.subscribe(() => this.emit())
    // Back online: what was made with no signal goes now
    onReach((ok) => {
      if (ok) void this.flush()
    })
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  getRevision = () => this.revision
  private emit() {
    this.revision += 1
    for (const fn of this.listeners) fn()
  }
  /** The signed-in person's copy of the lists. */
  private get cache(): Cache {
    const who = this.me()
    let c = this.caches.get(who)
    if (!c) {
      try {
        c = { ...empty(), ...(JSON.parse(this.storage.get(textWorkKey(who)) ?? '{}') as Partial<Cache>) }
      } catch {
        c = empty()
      }
      this.caches.set(who, c)
    }
    return c
  }

  private save() {
    this.storage.set(textWorkKey(this.me()), JSON.stringify(this.cache))
    this.emit()
  }

  private get http() {
    const s = this.server() as AppServer & { syncBase?: string; syncToken?: (p: string, f: string) => Promise<string>; currentToken?: string; identityBase?: string }
    return s.kind === 'http' && s.syncToken && s.syncBase ? (s as typeof s & { syncBase: string; syncToken: (p: string, f: string) => Promise<string> }) : undefined
  }

  private async send(projectId: string, fileId: string, events: ProjectEvent[]) {
    const http = this.http
    let r: { rejected: { id: string; reason: string }[] } = { rejected: [] }
    if (http) r = await httpSender(http, request)(projectId, fileId, events)
    else {
      // The sample: apply to its own lists, as a server would
      for (const e of events) {
        if (e.kind.startsWith('term.')) this.sample.terms[projectId] = termsWith(this.sample.terms[projectId] ?? [], [e])
        if (e.kind === 'file.restore') this.sample.deleted[projectId] = (this.sample.deleted[projectId] ?? []).filter((f) => f.fileId !== e.fileId)
        if (e.kind.startsWith('file.milestone.')) this.sample.milestones[`${projectId}/${e.fileId}`] = milestonesWith(this.sample.milestones[`${projectId}/${e.fileId}`] ?? [], [e])
      }
    }
    const refused = new Set(r.rejected.map((x) => x.id))
    this.keepSent(projectId, events.filter((e) => !refused.has(e.id)))
    return r
  }

  /**
   * What the server took goes into the lists read before it (until the next read brings the server's own copy):
   * a sent change leaves the waiting list, so without this a new term, a restored file or a milestone vanished from
   * the screen the moment it was sent.
   */
  private keepSent(projectId: string, sent: ProjectEvent[]) {
    if (sent.length === 0) return
    const terms = sent.filter((e) => e.kind.startsWith('term.'))
    if (terms.length && this.cache.terms[projectId]) this.cache.terms[projectId] = termsWith(this.cache.terms[projectId]!, terms)
    const back = new Set(sent.filter((e) => e.kind === 'file.restore').map((e) => e.fileId))
    if (back.size) {
      if (this.cache.deleted[projectId]) this.cache.deleted[projectId] = this.cache.deleted[projectId]!.filter((f) => !back.has(f.fileId))
      for (const [org, list] of Object.entries(this.cache.orgDeleted)) this.cache.orgDeleted[org] = list.filter((f) => f.projectId !== projectId || !back.has(f.fileId))
    }
    for (const e of sent) {
      if (!e.kind.startsWith('file.milestone.')) continue
      const k = `${projectId}/${e.fileId}`
      if (this.cache.milestones[k]) this.cache.milestones[k] = milestonesWith(this.cache.milestones[k]!, [e])
    }
    this.save()
  }

  /** Sends what's waiting. Returns what the server refused, in plain words, for a toast. */
  async flush(): Promise<string | undefined> {
    if (!this.canReach() || !this.events.pending().length) return undefined
    const r = await this.events.flush()
    this.emit()
    if (!r.refused.length) return undefined
    return r.refused.length === 1 ? `Not saved: ${r.refused[0]!.said} (${r.refused[0]!.reason}).` : `${r.refused.length} changes weren’t saved: ${r.refused[0]!.reason}.`
  }

  /** Makes a change, shows it now, and sends it when it can. Returns the line to show (with "sent when online"). */
  private change(projectId: string, fileId: string, kind: string, payload: Record<string, unknown>, said: string, cellId: string | null = null): string {
    this.events.add(projectId, fileId, kind, payload, said, cellId)
    void this.flush()
    return this.canReach() ? said : `${said} It’s sent when you’re back online.`
  }

  private waiting(projectId: string, filter: (e: ProjectEvent) => boolean) {
    return this.events
      .pending(projectId)
      .map((w) => w.event)
      .filter(filter)
  }

  private async read<T>(key: string, run: () => Promise<T>, keep: (v: T) => void): Promise<string | undefined> {
    if (!this.canReach() || this.loading.has(key)) return undefined
    this.loading.add(key)
    this.emit()
    try {
      await this.flush()
      keep(await run())
      this.cache.at[key] = Date.now()
      this.save()
      return undefined
    } catch (e) {
      return e instanceof ServerError ? e.message : 'The server didn’t answer.'
    } finally {
      this.loading.delete(key)
      this.emit()
    }
  }

  readAt(key: string) {
    return this.cache.at[key]
  }

  // ---------------------------------------------------------------- key terms

  terms(projectId: string): Term[] | undefined {
    const base = this.cache.terms[projectId]
    const ev = this.waiting(projectId, (e) => e.kind.startsWith('term.'))
    return base || ev.length ? termsWith(base ?? [], ev) : undefined
  }

  loadTerms(projectId: string) {
    return this.read(
      `terms:${projectId}`,
      async () => {
        const http = this.http
        if (!http) return this.sample.terms[projectId] ?? (this.sample.terms[projectId] = sampleTerms())
        const token = await http.syncToken(projectId, PROJECT_FILE)
        const r = await request<{ concepts: Parameters<typeof termFromWire>[0][] }>(`${http.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/concepts`, { token })
        return (r.data.concepts ?? []).filter((c) => !c.deletedAt).map(termFromWire)
      },
      (list) => (this.cache.terms[projectId] = list),
    )
  }

  /** Adds a term. `enforce`: checked in Check file at once (leads); otherwise a suggestion for a lead to review. */
  addTerm(projectId: string, sourceTerm: string, renderings: string[], notes: string, enforce: boolean): string {
    return this.change(projectId, PROJECT_FILE, 'term.create', { conceptId: uuidv7(), sourceTerm, renderings: renderingsOf(renderings), status: enforce ? 'active' : 'draft', ...(notes ? { notes } : {}) }, enforce ? `Added “${sourceTerm}”.` : `Suggested “${sourceTerm}”.`)
  }

  updateTerm(projectId: string, t: Term, sourceTerm: string, renderings: string[], notes: string): string {
    const keep = t.renderings.filter((r) => r.status === 'forbidden' || r.laneId)
    const next = [...renderingsOf(renderings), ...keep]
    return this.change(projectId, PROJECT_FILE, 'term.update', { conceptId: t.id, ...(sourceTerm !== t.sourceTerm ? { sourceTerm } : {}), renderings: next, ...(notes !== (t.notes ?? '') ? { notes } : {}) }, `Saved “${sourceTerm}”.`)
  }

  approveTerm(projectId: string, t: Term): string {
    return this.change(projectId, PROJECT_FILE, 'term.approve', { conceptId: t.id }, `“${t.sourceTerm}” is checked now.`)
  }

  deleteTerm(projectId: string, t: Term): string {
    return this.change(projectId, PROJECT_FILE, 'term.delete', { conceptId: t.id }, `Removed “${t.sourceTerm}”.`)
  }

  // ---------------------------------------------------------------- deleted files

  deleted(projectId: string): DeletedFile[] | undefined {
    const base = this.cache.deleted[projectId]
    if (!base) return undefined
    const back = new Set(this.waiting(projectId, (e) => e.kind === 'file.restore').map((e) => e.fileId))
    return base.filter((f) => !back.has(f.fileId))
  }

  loadDeleted(projectId: string) {
    return this.read(
      `deleted:${projectId}`,
      async () => {
        const http = this.http
        if (!http) return this.sample.deleted[projectId] ?? (this.sample.deleted[projectId] = sampleDeleted(projectId))
        const token = await http.syncToken(projectId, PROJECT_FILE)
        const r = await request<{ files: { fileId: string; name: string; deletedAt?: number | null; joinedInto?: { fileId: string; name: string } | null }[] }>(`${http.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files?trash=1&limit=100`, { token })
        return (r.data.files ?? []).filter((f) => f.deletedAt).map((f) => ({ fileId: f.fileId, name: f.name.replace(/\.[a-z0-9]{1,5}$/i, ''), projectId, deletedAt: Number(f.deletedAt), joinedInto: f.joinedInto?.name }))
      },
      (list) => (this.cache.deleted[projectId] = list.sort((a, b) => b.deletedAt - a.deletedAt)),
    )
  }

  orgDeleted(orgId: string): DeletedFile[] | undefined {
    const base = this.cache.orgDeleted[orgId]
    if (!base) return undefined
    return base.filter((f) => !this.waiting(f.projectId, (e) => e.kind === 'file.restore' && e.fileId === f.fileId).length)
  }

  loadOrgDeleted(orgId: string) {
    return this.read(
      `orgDeleted:${orgId}`,
      async () => {
        const s = this.server() as AppServer & { identityBase?: string; currentToken?: string }
        if (s.kind !== 'http' || !s.identityBase) return Object.values(this.sample.deleted).flat().length ? Object.values(this.sample.deleted).flat() : sampleDeleted('sample-bible').map((f) => ({ ...f, projectName: 'Bible' }))
        const r = await request<{ files: { fileId: string; name: string; projectId: string; projectName?: string; deletedAt: number }[] }>(`${s.identityBase}/api/v2/orgs/${encodeURIComponent(orgId)}/deleted-files`, { token: s.currentToken })
        return (r.data.files ?? []).map((f) => ({ fileId: f.fileId, name: f.name.replace(/\.[a-z0-9]{1,5}$/i, ''), projectId: f.projectId, projectName: f.projectName, deletedAt: Number(f.deletedAt) }))
      },
      (list) => (this.cache.orgDeleted[orgId] = list),
    )
  }

  restore(f: DeletedFile): string {
    if (f.joinedInto) return `“${f.name}” was joined into “${f.joinedInto}”, so it can’t come back on its own.`
    return this.change(f.projectId, f.fileId, 'file.restore', {}, `“${f.name}” is back in ${f.projectName ?? 'the project'}.`)
  }

  // ---------------------------------------------------------------- a file's name and group

  fileName(projectId: string, fileId: string): string | undefined {
    return this.cache.files[`${projectId}/${fileId}`]?.name
  }
  /** The group made on this phone: a name, null (no group), or undefined (the server's). */
  fileGroup(projectId: string, fileId: string): string | null | undefined {
    return this.cache.files[`${projectId}/${fileId}`]?.group
  }

  rename(projectId: string, fileId: string, name: string): string {
    const k = `${projectId}/${fileId}`
    this.cache.files[k] = { ...this.cache.files[k], name }
    this.save()
    return this.change(projectId, fileId, 'file.rename', { name }, `Renamed to “${name}”.`)
  }

  moveToGroup(projectId: string, fileId: string, group: string | null): string {
    const k = `${projectId}/${fileId}`
    this.cache.files[k] = { ...this.cache.files[k], group }
    this.save()
    return this.change(projectId, fileId, 'file.corpus.set', { corpusMarker: group }, group ? `Moved to “${group}”.` : 'Moved out of its group.')
  }

  // ---------------------------------------------------------------- attachments

  attachments(projectId: string, lineId: string): Attachment[] | undefined {
    const base = this.cache.attachments?.[`${projectId}/${lineId}`]
    const cell = cellIdOf(lineId)
    const ev = this.waiting(projectId, (e) => e.cellId === cell && e.kind.startsWith('cell.attachment.'))
    if (!base && !ev.length) return undefined
    let out = [...(base ?? [])]
    for (const e of ev) {
      const p = e.payload as Record<string, unknown>
      if (e.kind === 'cell.attachment.add') out = [...out.filter((a) => a.id !== p.attachmentId), { id: String(p.attachmentId), objectName: String(p.objectName), name: String(p.name), mimeType: String(p.mimeType ?? ''), sizeBytes: Number(p.sizeBytes ?? 0) }]
      else if (e.kind === 'cell.attachment.remove') out = out.filter((a) => a.id !== p.attachmentId)
    }
    return out
  }

  loadAttachments(projectId: string, fileId: string, lineId: string) {
    const k = `${projectId}/${lineId}`
    return this.read(
      `attachments:${k}`,
      async () => {
        const http = this.http
        if (!http) return this.cache.attachments?.[k] ?? []
        const token = await http.syncToken(projectId, PROJECT_FILE)
        const r = await request<{ attachments?: { attachmentId: string; objectName: string; name: string; mimeType?: string; sizeBytes?: number }[] }>(
          `${http.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/attachments?fileId=${encodeURIComponent(fileId)}&cellId=${encodeURIComponent(cellIdOf(lineId))}`,
          { token },
        )
        return (r.data.attachments ?? []).map((a) => ({ id: a.attachmentId, objectName: a.objectName, name: a.name, mimeType: a.mimeType ?? '', sizeBytes: a.sizeBytes ?? 0 }))
      },
      (list) => (this.cache.attachments = { ...this.cache.attachments, [k]: list }),
    )
  }

  /**
   * Attaches a file from the phone to a line: its bytes go up first (PUT /attachments/:project/:file/:object, a
   * token for that file; images and PDFs up to 25 MB, as the server allows), then cell.attachment.add.
   * Needs a connection for the upload.
   */
  async attach(projectId: string, fileId: string, lineId: string, f: { name: string; size: number; mimeType: string; path: string }, upload: Uploader): Promise<string> {
    const why = attachRefusal(f)
    if (why) return why
    if (!this.canReach()) return 'Attaching a file needs a connection.'
    const ext = (/\.([A-Za-z0-9]{1,8})$/.exec(f.name)?.[1] ?? EXT[f.mimeType] ?? 'bin').toLowerCase()
    const attachmentId = uuidv7()
    const objectName = `${attachmentId}.${ext}`
    const http = this.http
    if (http) {
      const token = await http.syncToken(projectId, fileId)
      const r = await upload(`${http.syncBase}/attachments/${encodeURIComponent(projectId)}/${encodeURIComponent(fileId)}/${objectName}`, f.path, f.size, f.mimeType, `Bearer ${token}`)
      if (r.status === 413) return 'That file is too big (25 MB at most).'
      if (r.status === 415) return 'Only pictures and PDFs can be attached.'
      if (r.status < 200 || r.status >= 300) return r.status === 0 ? 'The file didn’t go up. Check the connection and try again.' : `The server didn’t take the file (${r.status}).`
    } else {
      const k = `${projectId}/${lineId}`
      this.cache.attachments = { ...this.cache.attachments, [k]: [...(this.cache.attachments?.[k] ?? []), { id: attachmentId, objectName, name: f.name, mimeType: f.mimeType, sizeBytes: f.size }] }
      this.save()
      return `Attached “${f.name}”.`
    }
    return this.change(projectId, fileId, 'cell.attachment.add', { attachmentId, objectName, name: f.name, mimeType: f.mimeType, sizeBytes: f.size }, `Attached “${f.name}”.`, cellIdOf(lineId))
  }

  removeAttachment(projectId: string, fileId: string, lineId: string, a: Attachment): string {
    if (!this.http) {
      const k = `${projectId}/${lineId}`
      this.cache.attachments = { ...this.cache.attachments, [k]: (this.cache.attachments?.[k] ?? []).filter((x) => x.id !== a.id) }
      this.save()
      return `Removed “${a.name}”.`
    }
    return this.change(projectId, fileId, 'cell.attachment.remove', { attachmentId: a.id }, `Removed “${a.name}”.`, cellIdOf(lineId))
  }

  /** Where an attachment opens (a link with its own short-lived token, as the website's). */
  async attachmentUrl(projectId: string, fileId: string, a: Attachment): Promise<string | undefined> {
    const http = this.http
    if (!http) return undefined
    const token = await http.syncToken(projectId, fileId)
    return `${http.syncBase}/attachments/${encodeURIComponent(projectId)}/${encodeURIComponent(fileId)}/${a.objectName}?t=${encodeURIComponent(token)}`
  }

  // ---------------------------------------------------------------- milestones

  milestones(projectId: string, fileId: string): Milestone[] | undefined {
    const base = this.cache.milestones[`${projectId}/${fileId}`]
    const ev = this.waiting(projectId, (e) => e.fileId === fileId && e.kind.startsWith('file.milestone.'))
    return base || ev.length ? milestonesWith(base ?? [], ev) : undefined
  }

  loadMilestones(projectId: string, fileId: string) {
    const k = `${projectId}/${fileId}`
    return this.read(
      `milestones:${k}`,
      async () => {
        const http = this.http
        if (!http) return this.sample.milestones[k] ?? []
        const token = await http.syncToken(projectId, PROJECT_FILE)
        const r = await request<{ milestones: Milestone[] }>(`${http.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/milestones`, { token })
        return (r.data.milestones ?? []).map((m) => ({ id: m.id, name: m.name, startCellId: m.startCellId, endCellId: m.endCellId }))
      },
      (list) => (this.cache.milestones[k] = list),
    )
  }

  setMilestone(projectId: string, fileId: string, m: Omit<Milestone, 'id'> & { id?: string }): string {
    return this.change(projectId, fileId, 'file.milestone.set', { milestoneId: m.id ?? uuidv7(), name: m.name, startCellId: m.startCellId, endCellId: m.endCellId }, m.id ? `Saved “${m.name}”.` : `New milestone “${m.name}”.`)
  }

  removeMilestone(projectId: string, fileId: string, m: Milestone): string {
    return this.change(projectId, fileId, 'file.milestone.remove', { milestoneId: m.id }, `Removed “${m.name}”.`)
  }
}

function renderingsOf(words: string[]): Rendering[] {
  return words
    .map((w) => w.trim())
    .filter(Boolean)
    .map((rendering, i) => ({ rendering, status: i === 0 ? ('preferred' as const) : ('admitted' as const) }))
}

function sampleTerms(): Term[] {
  return [
    { id: 'sample-term-1', sourceTerm: 'LORD', renderings: [{ rendering: 'SEÑOR', status: 'preferred' }], notes: 'For YHWH; small capitals in print.', status: 'active' },
    { id: 'sample-term-2', sourceTerm: 'righteous', renderings: [{ rendering: 'justo', status: 'preferred' }, { rendering: 'recto', status: 'admitted' }], status: 'active' },
    { id: 'sample-term-3', sourceTerm: 'law', renderings: [{ rendering: 'ley', status: 'preferred' }], status: 'draft' },
  ]
}

function sampleDeleted(projectId: string): DeletedFile[] {
  return [{ fileId: 'sample-deleted-1', name: 'Psalms 2 (old import)', projectId, deletedAt: Date.now() - 3 * 86_400_000 }]
}

/** The cell id inside a phone line id ("<fileId>|<cellId>"); the sample's own ids stay whole. */
export function cellIdOf(lineId: string): string {
  const i = lineId.indexOf('|')
  return i < 0 ? lineId : lineId.slice(i + 1)
}

let current: TextWork | undefined
/** Made once at start-up (state/app.tsx). */
export function setTextWork(t: TextWork) {
  current = t
}
export function textWork(): TextWork {
  if (!current) throw new Error('Text work is not set up yet.')
  return current
}

/** The text-work state, re-rendering on every change. */
export function useTextWork(): TextWork {
  const t = textWork()
  useSyncExternalStore(t.subscribe, t.getRevision)
  return t
}
