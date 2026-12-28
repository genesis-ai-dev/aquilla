// The real servers: the identity worker (sign-in, organizations, projects, sync tokens) and the sync worker (files,
// cells, comments, events). Same endpoints and rules as the website (src/lib/frontier, src/lib/sync,
// src/lib/offline/download.ts):
//   - The session JWT goes only to identity, as a Bearer header. Every sync call carries a 15-minute sync token
//     minted for the project (reads: any file id; writes: the event's own file id).
//   - Edits are events with client-made UUIDv7 ids, so a send retried after a dropped answer never applies twice.
//   - A refusal (403) comes back inside a 200 answer, per event; it never holds the rest of the queue.
//   - Others' changes come back through the cells delta (?since=<maxServerSeq>&epoch=), with resync when the
//     server says so. No websocket yet: the phone asks when it syncs (on every change, and every 30 s while a
//     project is open), which suits weak networks better than holding a socket open.

import { spanOf, cellLabel, commentFromRecord, commentSig, fromWireMentions, mentionsUser, eventsFor, fileFromRows, lineIdOf, plain, splitLineId, type CellRow, type CommentRecord, type FileMeta, type ServerCell } from './cells'
import { checkConnection, hash53, jwtClaims, onReach, request, stableId, uuidv7, within } from './net'
import { HttpAdmin, type ProjectSettings } from './admin'
import { withOrgMediaDefaults } from '../../../db/shared/media-setting-defaults'
import { HttpOrg } from './org'
import { HttpManage } from './manage'
import { ServerAgent } from './agentApi'
import {
  ServerError,
  roleFromWire,
  type AppServer,
  type Assignment,
  type DownloadProgress,
  type DownloadedProject,
  type FileSummary,
  type Invitation,
  type NewSourceFile,
  type Notice,
  type OrgSummary,
  type ProjectRules,
  type ProjectSummary,
  type Session,
} from './server'
import type { KeyValueStorage } from './storage'
import type { ImportFile } from './sourceParse'
import { sourceFileOf } from './server'
import type { AudioTransport, ChangeMadeOver, FileLines, PushResult, RefusedPart, ServerLine, SyncTransport } from './transport'
import { HttpAudioTransport } from './httpAudio'
import { HttpMediaSetup } from './mediaSetup'
import { splitAtQuotes as quotePieces } from '@/lib/cells/quote-split'
import { isPlainHtml, planSplitTranslations, planStructure, quoteSplitForRow, type AddedLine, type SourceRow } from './structure'
import type { FileInfo, Line, OutboxEntry, Person, ProjectData, ProjectPolicy } from './types'
import type { ProjectDb } from '../sync/projectDb'

const SERVER_STATE_KEY = 'aquilla.serverstate.v1'
/** Unfinished source imports, so a retry carries on into the same file (importSource). */
const IMPORT_KEY = 'aquilla.import.v1'
/** The largest original the server takes without a checksum header (its legacy buffered upload, 50 MB). */
const ORIGINAL_MAX_BYTES = 50 * 1024 * 1024
const CELL_PAGE = 2000

type ServerState = {
  cells: Record<string, ServerCell>
  cursors: Record<string, { seq: number; epoch: string | number } | undefined>
  files: string[]
  /** Server comment ids this phone already has (others' new comments are the ones not in here). */
  commentsSeen?: string[]
  /**
   * Lines this phone removed that the server took: what the server had and the removal's event, so Undo brings the
   * same row back (source.cell.restore) instead of making a new one.
   */
  removed?: Record<string, { cell: ServerCell; deleteEventId?: string }>
}

/** What one pull round read, applied to the server state only when the whole round succeeds. */
type PullScratch = { cells: ServerState['cells']; cursors: ServerState['cursors']; commentsSeen: ServerState['commentsSeen']; commentsResync: boolean }

type SyncTokenCache = Map<string, { token: string; until: number }>

export type WireProject = {
  id: string
  name: string
  orgId: number | string | null
  orgName?: string | null
  archivedAt: string | null
  isActive?: boolean
  pm?: string | { username?: string } | null
  deadline?: string | null
  role: { level: number; name: string }
  files?: { id: string; name: string; cellCount?: number; declaredSourceLanguage?: string | null; declaredTargetLanguage?: string | null }[]
}

type WireFile = {
  fileId: string
  name: string
  fileType?: string
  cellCount: number
  approvedCount?: number
  filledCount?: number
  audioCount?: number
  audioValidatedCount?: number
  declaredSourceLanguage?: string | null
  declaredTargetLanguage?: string | null
  deletedAt?: number | null
  lastEditAt?: number | null
  /** The sidebar group a person put the file in (file.corpus.set); absent = the phone's own guess. */
  corpusMarker?: string | null
}

export class HttpServer implements AppServer {
  readonly kind = 'http' as const
  private token = ''
  private username = ''
  /** People, links, settings and preferences (area 8). */
  readonly admin: HttpAdmin
  readonly org: HttpOrg
  readonly manage: HttpManage
  readonly media: HttpMediaSetup
  private readonly syncTokens: SyncTokenCache = new Map()

  constructor(
    readonly identityBase: string,
    readonly syncBase: string,
    readonly label: string,
  ) {
    this.admin = new HttpAdmin(identityBase, () => this.token, () => this.username)
    this.org = new HttpOrg(identityBase, () => this.token, () => this.username)
    this.manage = new HttpManage(identityBase, syncBase, () => this.token, () => this.username, (p, f) => this.syncToken(p, f))
    const self = this
    this.media = new HttpMediaSetup(
      {
        syncBase,
        get me() {
          return self.username || 'unknown'
        },
        syncToken: (p, f) => this.syncToken(p, f),
        forgetSyncToken: (p, f) => this.forgetSyncToken(p, f),
        newId: () => uuidv7(),
      },
      (url, o) => request(url, o),
    )
  }

  // ---------------------------------------------------------------- session

  private async finishSignIn(accessToken: string, onlyProjectId?: string): Promise<Session> {
    this.token = accessToken
    const me = await request<{ id: number | string; username: string; email: string; preferences?: { displayName?: string } }>(`${this.identityBase}/api/v2/auth/me`, { token: accessToken })
    this.username = me.data.username
    const name = me.data.preferences?.displayName || me.data.username
    return {
      account: { id: String(me.data.id), username: me.data.username, email: me.data.email ?? '', name: name.charAt(0).toUpperCase() + name.slice(1) },
      token: accessToken,
      server: this.identityBase,
      syncBase: this.syncBase,
      onlyProjectId,
    }
  }

  async signIn(username: string, password: string): Promise<Session> {
    const url = `${this.identityBase}/api/v2/auth/token`
    let r = await request<{ access_token?: string; status?: string }>(url, { method: 'POST', body: { username, password, migration_handshake: true }, timeoutMs: 30_000 })
    if (r.status === 202 || r.data?.status === 'migration_required') {
      r = await request(url, { method: 'POST', body: { username, password, continue_migration: true }, timeoutMs: 60_000 })
    }
    if (!r.data?.access_token) throw new ServerError("That email and password didn't match.", 'refused', 401)
    return this.finishSignIn(r.data.access_token)
  }

  async redeemPin(linkToken: string, pin: string): Promise<Session> {
    try {
      const r = await request<{ access_token: string; project_id: string }>(`${this.identityBase}/api/v2/access-links/${encodeURIComponent(linkToken)}/redeem`, {
        method: 'POST',
        body: { pin },
      })
      return await this.finishSignIn(r.data.access_token, r.data.project_id)
    } catch (e) {
      // One message for every refusal (q203): the server never says which half was wrong, neither does the phone
      if (e instanceof ServerError && (e.kind === 'auth' || e.kind === 'refused')) {
        throw new ServerError(e.status === 429 ? 'Too many tries. Wait a few minutes, then try again.' : "That PIN didn't open this link. Check it, or ask the person who sent it.", 'refused', e.status)
      }
      throw e
    }
  }

  resume(session: Session) {
    this.token = session.token
    this.username = session.account.username
  }

  async refresh() {
    const { iat, exp } = jwtClaims(this.token)
    const now = Date.now() / 1000
    if (!iat || !exp || now < iat + (exp - iat) / 2 || now >= exp) return
    try {
      const r = await request<{ access_token: string }>(`${this.identityBase}/api/v2/auth/refresh`, { method: 'POST', token: this.token })
      if (r.data?.access_token) this.token = r.data.access_token
    } catch {
      // The old token stays good until it expires; try again next time
    }
  }

  get currentToken() {
    return this.token
  }

  /**
   * After a split at quotes: each narration piece takes the voice its line was cast in, on every lane (the website's
   * postSplitCastCopies, POST /api/v2/projects/:id/split-casts; the server reads each line's character itself).
   * 'refused' stands (the role, or not a split piece); 'unsaved' when no answer came.
   */
  async copySplitCasts(projectId: string, fileId: string, splits: { cellId: string; sameKindAsFirst: string[] }[]): Promise<'saved' | 'refused' | 'unsaved'> {
    try {
      await request(`${this.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}/split-casts`, { method: 'POST', token: this.token, body: { fileId, splits }, timeoutMs: 20_000, retries: 2 })
      return 'saved'
    } catch (e) {
      return e instanceof ServerError && e.kind === 'refused' ? 'refused' : 'unsaved'
    }
  }

  async signOut() {
    try {
      await request(`${this.identityBase}/api/v2/auth/logout`, { method: 'POST', token: this.token, retries: 0, timeoutMs: 8000 })
    } catch {
      // Signing out on the phone never waits for the server
    }
    this.token = ''
    this.syncTokens.clear()
  }

  // ---------------------------------------------------------------- lists

  async listOrgs(): Promise<OrgSummary[]> {
    const out: OrgSummary[] = []
    let cursor: string | null | undefined
    do {
      const r = await request<{ orgs: { id: number | string; name: string; role: { level: number; name: string }; personal?: boolean; imageUrl?: string | null }[]; nextCursor?: string | null }>(
        `${this.identityBase}/api/v2/orgs?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        { token: this.token },
      )
      // A personal workspace is the caller's own (the server's findPersonalOrg matches on owner): Owner there, whatever
      // an older membership row says (Sam was shown "Contributor" in his Personal Projects, Dec 15)
      for (const o of r.data.orgs) out.push({ id: String(o.id), name: o.name, role: o.personal ? 'owner' : roleFromWire(o.role?.name, o.role?.level), personal: o.personal, imageUrl: this.orgImageUrl(o.imageUrl) })
      cursor = r.data.nextCursor
    } while (cursor)
    return out
  }

  /** The org image path the identity server sends, as a URL the phone can load (it keeps null and undefined apart). */
  private orgImageUrl(path: string | null | undefined): string | null | undefined {
    if (typeof path !== 'string') return path === null ? null : undefined
    return /^https?:\/\//.test(path) ? path : `${this.identityBase}${path}`
  }

  async listProjects(): Promise<ProjectSummary[]> {
    const out: ProjectSummary[] = []
    let cursor: string | null | undefined
    for (const archived of [false, true]) {
      cursor = undefined
      do {
        const r: { data: { projects: WireProject[]; nextCursor?: string | null } } = await request<{ projects: WireProject[]; nextCursor?: string | null }>(
          `${this.identityBase}/api/v2/projects?limit=100${archived ? '&archived=true' : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
          { token: this.token },
        )
        for (const p of r.data.projects) {
          if (out.some((x) => x.id === p.id)) continue
          out.push(projectFromWire(p))
        }
        cursor = r.data.nextCursor
      } while (cursor)
    }
    return out
  }

  /** Progress per file, from the sync worker (the identity list has only line counts). */
  async projectFiles(projectId: string): Promise<FileSummary[]> {
    const files = await this.listFiles(projectId)
    return files.map(fileFromWire)
  }

  private async listFiles(projectId: string): Promise<WireFile[]> {
    const token = await this.syncToken(projectId, '__offline_download__')
    const out: WireFile[] = []
    let cursor: string | null | undefined
    do {
      const r = await request<{ files: WireFile[]; nextCursor?: string | null }>(
        `${this.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        { token },
      )
      out.push(...r.data.files.filter((f) => !f.deletedAt))
      cursor = r.data.nextCursor
    } while (cursor)
    return out
  }

  /**
   * The Inbox, as the website builds it (src/lib/comments/mention-inbox.ts): there is no notification table; rows
   * are the comments that mention me or reply to a thread I started, in the projects I can reach.
   */
  async notices(): Promise<Notice[]> {
    const projects = (await this.listProjects()).filter((p) => !p.archived).slice(0, 12)
    const out: Notice[] = []
    const me = this.username.toLowerCase()
    let failed = 0
    await Promise.all(
      projects.map(async (p) => {
        let comments: CommentRecord[] = []
        try {
          comments = await this.comments(p.id)
        } catch {
          failed++
          return
        }
        const mine = new Set(comments.filter((c) => c.authorId === me || (c.authorLabel ?? '').toLowerCase() === me).map((c) => c.commentId))
        for (const c of comments) {
          if (c.deletedAt || (c.authorLabel ?? c.authorId).toLowerCase() === me) continue
          const mentions = mentionsUser(c.body, me)
          const reply = c.parentCommentId !== null && mine.has(c.parentCommentId)
          if (!mentions && !reply) continue
          const who = c.authorLabel ?? c.authorId
          const where = c.cellId ? c.cellId : 'the project'
          out.push({
            id: c.commentId,
            orgId: p.orgId,
            at: c.createdAt,
            kind: mentions ? 'mention' : 'reply',
            text: mentions ? `${who} mentioned you on ${where}` : `${who} replied on ${where}`,
            sub: `${p.name} · “${fromWireMentions(plain(c.body)).slice(0, 80)}”`,
            read: false,
            to: { projectId: p.id, fileId: c.fileId ?? undefined, lineId: c.fileId && c.cellId ? lineIdOf(c.fileId, c.cellId) : undefined },
          })
        }
      }),
    )
    // Nothing found while some projects didn't answer is not "all caught up"
    if (failed > 0 && out.length === 0) throw new Error('The inbox did not load')
    return out.sort((a, b) => b.at - a.at).slice(0, 200)
  }

  /** The work handed to me in every organization I'm in (the website's org-wide "Assigned to me"). */
  async assignments(): Promise<Assignment[]> {
    const orgs = await this.listOrgs()
    const out: Assignment[] = []
    let failed = 0
    await Promise.all(
      orgs.map(async (o) => {
        const mine = await this.org.mine(o.id).catch(() => (failed++, []))
        for (const a of mine) {
          const left = a.total - a.done
          out.push({
            id: a.id,
            orgId: o.id,
            what: a.kind,
            title: `${a.kind === 'validate' ? 'Validate' : a.kind === 'record' ? 'Record' : 'Translate'} ${a.label}`,
            sub: `${a.projectName}${a.deadline ? ` · due ${new Date(a.deadline).toLocaleDateString('en', { month: 'short', day: 'numeric' })}` : ''} · ${a.done} of ${a.total}${left === 0 ? ' · done' : ''}`,
            due: a.deadline ?? undefined,
            to: { projectId: a.projectId, fileId: a.fileId ?? undefined },
          })
        }
      }),
    )
    // Nothing found while some organizations didn't answer is not "nothing assigned"
    if (failed > 0 && out.length === 0) throw new Error('Assignments did not load')
    return out
  }

  async invitations(): Promise<Invitation[]> {
    const r = await request<{ invites: { token: string; role: { level: number; name: string }; createdBy: string; createdAt: string; projects: { projectName: string }[] }[] }>(
      `${this.identityBase}/api/v2/invites/mine`,
      { token: this.token },
    )
    return r.data.invites.map((i) => ({
      id: i.token,
      orgName: '',
      projectName: i.projects.map((p) => p.projectName).join(', '),
      role: roleFromWire(i.role?.name, i.role?.level),
      by: i.createdBy,
      at: Date.parse(i.createdAt) || Date.now(),
    }))
  }

  async acceptInvite(token: string): Promise<void> {
    try {
      await request(`${this.identityBase}/api/v2/invites/${encodeURIComponent(token)}/accept`, { method: 'POST', token: this.token, retries: 0 })
    } catch (e) {
      if (e instanceof ServerError && e.status === 404) throw new ServerError('That invitation link isn’t known on this server.', 'refused', 404)
      if (e instanceof ServerError && e.status === 410) throw new ServerError(/used/i.test(e.message) ? 'That invitation was already used.' : /archived/i.test(e.message) ? 'That project has been archived.' : 'That invitation has ended. Ask for a new one.', 'refused', 410)
      if (e instanceof ServerError && e.status === 403) throw new ServerError('That invitation is for another email address.', 'refused', 403)
      throw e
    }
  }

  async importSource(projectId: string, file: NewSourceFile, storage?: KeyValueStorage): Promise<{ fileId: string; count: number }> {
    return this.importFile(projectId, sourceFileOf(file), storage)
  }

  /**
   * A new source file, as the website's import makes it: file.create, then a source.cell.create per line chained by
   * anchor, carrying the website's cell fields (formatting, reference, timing, paragraph start, import record). A
   * bilingual file's translations follow as each line's first target.cell.commit (in `o.laneId`, or the default lane),
   * unless `o.translations` is false. Then the file's original is kept on the server (PUT …/source), as the website
   * keeps it. `originalStored` false: the server didn't take it for good (a role below Project lead, or too big).
   */
  async importFile(projectId: string, file: ImportFile, storage?: KeyValueStorage, o: { laneId?: string; translations?: boolean } = {}): Promise<{ fileId: string; count: number; translations: number; originalStored?: boolean }> {
    const me = this.username || 'unknown'
    // One import attempt keeps its file id, cell ids and event ids until it has gone through: trying again after a
    // dropped connection resends the same events (the server keeps each once) into the same file, never a second one
    const key = `${IMPORT_KEY}:${projectId}:${hash53(`${me}|${file.name}|${file.bookCode ?? ''}|${file.fileType}|${JSON.stringify(file.cells.map((c) => [c.value, c.canonicalRef, c.startMs]))}`, 3).toString(36)}`
    let attempt: { fileId: string; at: number } | undefined
    try {
      attempt = JSON.parse(storage?.get(key) ?? 'null') ?? undefined
    } catch {
      attempt = undefined
    }
    if (!attempt) {
      attempt = { fileId: uuidv7(), at: Date.now() }
      storage?.set(key, JSON.stringify(attempt))
    }
    const { fileId, at: now } = attempt
    let n = 0
    const ev = (kind: string, cellId: string | null, payload: Record<string, unknown>, parentId: string | null = null) => ({ id: stableId(now, `${fileId}|event|${n++}`), schemaVersion: 1, kind, projectId, fileId, cellId, parentId, author: me, payload, clientTs: now })
    const events: ReturnType<typeof ev>[] = [
      ev('file.create', null, {
        name: file.name,
        fileType: file.fileType,
        importFormat: file.fileType,
        orderedBy: file.orderedBy,
        ...(file.bookCode ? { bookCode: file.bookCode } : {}),
        ...(file.corpusMarker ? { corpusMarker: file.corpusMarker } : {}),
      }),
    ]
    let anchor: string | null = null
    const created: { cellId: string; eventId: string }[] = []
    for (const [i, c] of file.cells.entries()) {
      const cellId = stableId(now, `${fileId}|cell|${i}`)
      const e = ev('source.cell.create', cellId, { cellId, anchorCellId: anchor, sequenceIndex: i, ...c })
      events.push(e)
      created.push({ cellId, eventId: e.id })
      anchor = cellId
    }
    // Translations after every line (each chains on its line's create, the website's first commit): later parts
    const translations = o.translations === false ? [] : (file.translations ?? []).filter((t) => created[t.index])
    for (const t of translations) {
      const line = created[t.index]!
      events.push(ev('target.cell.commit', line.cellId, { value: t.value, ...(t.valueHtml ? { valueHtml: t.valueHtml } : {}), sourceEventId: line.eventId, ...(o.laneId ? { laneId: o.laneId } : {}) }, line.eventId))
    }
    const token = await this.syncToken(projectId, fileId)
    // In parts, so a long book never makes one huge request on a weak connection; the file goes first
    for (let i = 0; i < events.length; i += 400) {
      const r = await request<{ rejected?: { id: string; reason?: string }[] }>(`${this.syncBase}/events`, { method: 'POST', token, body: { events: events.slice(i, i + 400) }, retries: 2 })
      const bad = r.data.rejected?.[0]
      if (!bad) continue
      // The file itself refused: nothing is on the server, so a retry starts afresh. Any later refusal leaves part of
      // the file there: the retry key stays, so trying again carries on into the same file instead of a second copy
      if (r.data.rejected!.some((x) => x.id === events[0]!.id)) {
        storage?.remove(key)
        throw new ServerError(`The server didn’t take the new file (${bad.reason ?? 'refused'}).`, 'refused', 409)
      }
      throw new ServerError(`Only part of the file came in (${bad.reason ?? 'refused'}). Try again to send the rest into the same file.`, 'refused', 409)
    }
    // The original, kept beside the file (the website's uploadSourceOriginal). A failed send keeps the retry key, so
    // trying again resends the lines (the server already has them) and the original
    const originalStored = file.original ? await this.putOriginal(projectId, fileId, stableId(now, `${fileId}|artifact`), file.name, file.original) : undefined
    storage?.remove(key)
    return { fileId, count: file.cells.length, translations: translations.length, ...(originalStored !== undefined ? { originalStored } : {}) }
  }

  /** PUT …/files/:id/source: the file's original bytes, as the website stores them (the server checks and hashes them). */
  private async putOriginal(projectId: string, fileId: string, artifactId: string, name: string, original: { text?: string; bytes?: Uint8Array; format: string }): Promise<boolean> {
    const body = original.bytes ?? new TextEncoder().encode(original.text ?? '')
    // Empty, or over what the server takes without a checksum: nothing to keep
    if (body.byteLength === 0 || body.byteLength > ORIGINAL_MAX_BYTES) return false
    try {
      await request(`${this.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/source`, {
        method: 'PUT',
        token: await this.syncToken(projectId, fileId),
        rawBody: body,
        headers: { 'X-Source-Format': original.format, 'X-Artifact-Id': artifactId, 'X-Artifact-Name': encodeURIComponent(name), 'Content-Type': 'application/octet-stream' },
        timeoutMs: 120_000,
        retries: 2,
      })
      return true
    } catch (e) {
      // Refused for good (the role, the format, the size): the lines are in, so the import stands without it
      if (e instanceof ServerError && e.kind === 'refused') return false
      throw new ServerError(`The lines came in, but the original file didn’t (${e instanceof Error ? e.message : 'no answer'}). Try again to send it.`, e instanceof ServerError ? e.kind : 'failed')
    }
  }

  /**
   * Another project's source, shared into this one and kept up to date (the website's "From another project", auth
   * worker POST /api/v2/projects/:id/link-source, live, consuming the upstream's source). Its files are added beside
   * this project's own; nothing here is replaced. When the server's first copy didn't run, the link is synced once
   * (the website's triggerLinkSync). Resolves whether the files came in.
   */
  async linkSource(projectId: string, sourceProjectId: string): Promise<{ filesIn: boolean }> {
    let r: { data: { seeded?: boolean } }
    try {
      r = await request<{ seeded?: boolean }>(`${this.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}/link-source`, {
        method: 'POST',
        token: this.token,
        body: { sourceProjectId, mode: 'live', consumes: 'source' },
        retries: 0,
        timeoutMs: 60_000,
      })
    } catch (e) {
      if (e instanceof ServerError && e.status === 403) throw new ServerError('Sharing a source needs Project lead on this project, and access to the other one.', 'refused', 403)
      if (e instanceof ServerError && e.status === 409) throw new ServerError(e.message || 'Those two projects would share each other’s source in a circle.', 'refused', 409)
      throw e
    }
    if (r.data.seeded !== false) return { filesIn: true }
    return { filesIn: await this.syncLink(projectId) }
  }

  /** Runs a linked source's sync (the sync worker's POST /link/sync); false when it didn't run. */
  async syncLink(projectId: string): Promise<boolean> {
    try {
      const token = await this.syncToken(projectId, '__project__')
      await request(`${this.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/link/sync`, { method: 'POST', token, retries: 1, timeoutMs: 60_000 })
      return true
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------- sync tokens

  async syncToken(projectId: string, fileId: string): Promise<string> {
    const key = `${projectId}/${fileId}`
    const cached = this.syncTokens.get(key)
    if (cached && cached.until > Date.now()) return cached.token
    let tries = 0
    for (;;) {
      try {
        const r = await request<{ token: string; expiresIn: number }>(`${this.identityBase}/api/v2/sync-token`, { method: 'POST', token: this.token, body: { projectId, fileId }, retries: 1 })
        // Renew a minute early so a slow request never carries an expired token
        this.syncTokens.set(key, { token: r.data.token, until: Date.now() + (r.data.expiresIn - 60) * 1000 })
        return r.data.token
      } catch (e) {
        // 503 = a role lookup hiccup: retry rather than treat it as a refusal
        if (e instanceof ServerError && e.status === 503 && tries++ < 2) continue
        throw e
      }
    }
  }

  forgetSyncToken(projectId: string, fileId: string) {
    this.syncTokens.delete(`${projectId}/${fileId}`)
  }

  /** A sync token already in hand and still good (playing a take can't wait for a request). */
  cachedSyncToken(projectId: string, fileId: string): string | undefined {
    const cached = this.syncTokens.get(`${projectId}/${fileId}`)
    return cached && cached.until > Date.now() ? cached.token : undefined
  }

  async comments(projectId: string, fileId?: string): Promise<CommentRecord[]> {
    const token = await this.syncToken(projectId, '__offline_download__')
    const out: CommentRecord[] = []
    let cursor: string | null | undefined
    do {
      const r = await request<{ comments: CommentRecord[]; nextCursor?: string | null }>(
        `${this.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/comments?limit=500${fileId ? `&fileId=${encodeURIComponent(fileId)}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        { token },
      )
      out.push(...(r.data.comments ?? []))
      cursor = r.data.nextCursor
    } while (cursor && out.length < 5000)
    return out
  }

  async fileRows(projectId: string, fileId: string): Promise<CellRow[]> {
    return (await this.fileCells(projectId, fileId)).rows
  }

  /**
   * The sync worker's USFM exporter, with the token the website asks for (one minted for the file). `lane`: the
   * translation language to write in (its tag, as the website's ExportDialog sends it); omitted, the default lane.
   */
  async exportSourceFile(projectId: string, fileId: string, o: { validatedOnly: boolean; chapter?: number; lane?: string }): Promise<string> {
    const token = await this.syncToken(projectId, fileId)
    const q = new URLSearchParams()
    if (o.lane) q.set('lane', o.lane)
    if (o.validatedOnly) q.set('validated', '1')
    if (o.chapter !== undefined) q.set('chapter', String(o.chapter))
    const qs = q.toString()
    try {
      const r = await request<unknown>(`${this.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/source${qs ? `?${qs}` : ''}`, { token, timeoutMs: 45_000 })
      return typeof r.data === 'string' ? r.data : JSON.stringify(r.data)
    } catch (e) {
      // 404: the file was imported without its original (an older import, or one made on a phone)
      if (e instanceof ServerError && e.status === 404) throw new ServerError('The server has no uploaded USFM for this file, so it can’t write the translation back into it. Choose USFM above for a new book file.', 'refused', 404)
      throw e
    }
  }

  /** Every cell of a file (paired source and target rows), page by page. */
  async fileCells(projectId: string, fileId: string): Promise<{ rows: CellRow[]; seq: number; epoch: string | number }> {
    const token = await this.syncToken(projectId, '__offline_download__')
    const rows: CellRow[] = []
    let cursor: string | null | undefined
    let first: { seq: number; epoch: string | number } | undefined
    let pages = 0
    do {
      const r = await request<{ cells: CellRow[]; nextCursor?: string | null; maxServerSeq: number; projectEpoch: string | number }>(
        `${this.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/cells?paired=1&limit=${CELL_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        { token, timeoutMs: 45_000, retries: 3 },
      )
      if (!first) first = { seq: r.data.maxServerSeq, epoch: r.data.projectEpoch }
      rows.push(...r.data.cells)
      cursor = r.data.nextCursor
      pages += 1
    } while (cursor && pages < 200)
    return { rows, seq: first?.seq ?? 0, epoch: first?.epoch ?? 0 }
  }

  // ---------------------------------------------------------------- download

  /**
   * Opens a project from the server: its record and its file list, nothing more. The files' lines come after, one
   * file at a time (HttpSyncTransport.loadFile), so the list shows as soon as the server has said what is in the
   * project and a tapped file opens without waiting for the rest. It used to read every line of every file before
   * showing anything; on a big project or a slow server the screen sat on "Getting the file list" (Sam, Dec 14, on
   * the dev server).
   */
  async downloadProject(projectId: string, onProgress?: (p: DownloadProgress) => void, storage?: KeyValueStorage): Promise<DownloadedProject> {
    onProgress?.({ done: 0, total: 1, what: '' })
    const [rec, files] = await Promise.all([
      request<WireProject & { commentCreateMinRole?: number; commentResolveMinRole?: number }>(`${this.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}`, { token: this.token }),
      this.listFiles(projectId),
    ])
    const data: ProjectData = { id: projectId, name: rec.data.name, people: [], files: {}, chapters: {}, lines: {}, otherBibles: [] }
    for (const f of files) data.files[f.fileId] = placeholderFile(f)
    const people = new Map<string, Person>()
    people.set(this.username, { id: this.username, name: this.username, role: roleFromWire(rec.data.role?.name, rec.data.role?.level) })
    // Everyone in the project with their real roles (for @mentions and names), when this person may see the list;
    // and the project's rules. Neither holds the list up for long: either can come in on the next sync.
    const [members, settings] = await Promise.all([
      within(this.admin.members(projectId), 15_000).catch(() => []),
      within(this.admin.settings(projectId), 15_000).catch(() => undefined),
    ])
    for (const m of members) if (m.username !== this.username) people.set(m.username, { id: m.username, name: m.username, role: m.role })
    data.people = [...people.values()]
    data.policy = rulesFrom(rec.data, settings?.settings, settings).policy
    const state: ServerState = { cells: {}, cursors: {}, files: [], commentsSeen: [] }
    storage?.set(SERVER_STATE_KEY, JSON.stringify(state))
    onProgress?.({ done: 1, total: 1, what: '' })
    return { data, meId: this.username }
  }

  /** One file's lines and their comments, read from the server (HttpSyncTransport.loadFile keeps them). */
  async downloadFile(projectId: string, meta: FileMeta) {
    const [cells, comments] = await Promise.all([
      this.fileCells(projectId, meta.fileId),
      // Comments come in on the next sync if they don't now; the text matters more
      this.comments(projectId, meta.fileId).catch(() => [] as CommentRecord[]),
    ])
    return { ...fileFromRows(meta, cells.rows, comments), seq: cells.seq, epoch: cells.epoch, commentIds: comments.map((c) => c.commentId) }
  }

  async projectRules(projectId: string): Promise<ProjectRules> {
    const [rec, settings] = await Promise.all([
      request<WireProject & { commentCreateMinRole?: number; commentResolveMinRole?: number }>(`${this.identityBase}/api/v2/projects/${encodeURIComponent(projectId)}`, { token: this.token }),
      this.admin.settings(projectId).catch(() => undefined),
    ])
    return rulesFrom(rec.data, settings?.settings, settings)
  }

  /** The website's agent for one project, signed in as this person. */
  agentFor(projectId: string, lane: () => string | undefined = () => undefined) {
    return new ServerAgent(this.identityBase, () => this.token, projectId, lane, undefined, { base: this.syncBase, token: (fileId) => this.syncToken(projectId, fileId) })
  }

  transportFor(projectId: string, _data: ProjectData, storage: KeyValueStorage, db?: ProjectDb): SyncTransport {
    return new HttpSyncTransport(this, projectId, storage, db)
  }

  /** The project's takes go over its text sync's connection and events route (httpAudio.ts). */
  audioTransportFor(projectId: string, sync: SyncTransport, storage: KeyValueStorage): AudioTransport {
    if (!(sync instanceof HttpSyncTransport)) throw new Error('A real project needs the real sync')
    return new HttpAudioTransport(this, sync, projectId, storage)
  }

  get me() {
    return this.username
  }

  /** The session's JWT, for the identity worker's own calls (speech recognition). */
  sessionToken() {
    return this.token
  }
}

/** The server's reason for refusing a validation, as the phone says it. */
/** Events of a line that can be refused while the rest of its change is taken, and which part each is. */
const PART_OF: Record<string, RefusedPart | undefined> = {
  'cell.validate': 'validation',
  'cell.unvalidate': 'validation',
  'cell.retime': 'timing',
  'source.cell.visibility.set': 'hidden',
  'cell.label.set': 'label',
}

export function validationRefusal(reason: string | undefined): string {
  if (/self-validation|before it is saved/i.test(reason ?? '')) return 'this project doesn’t let people validate their own text.'
  if (/allowlist/i.test(reason ?? '')) return 'only the project’s named validators can validate here.'
  const floor = /requires (\w+) or above/i.exec(reason ?? '')?.[1]
  if (floor) return `this project needs ${floor.replace('_', ' ')}s or above to validate.`
  return reason ? `${reason}.` : 'it could not be applied.'
}

const tierOf = <T extends string>(v: unknown, allowed: readonly T[]) => (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : undefined)

/**
 * The project's rules from its record (my role, the comment floors) and its settings (source text, milestone and
 * label tiers; the text and audio validation gates, which the server checks per event). Absent = unrestricted, as
 * the server reads them; the audio keys never fall back to the text ones.
 */
export function rulesFrom(rec: { role?: { level: number; name: string }; commentCreateMinRole?: number; commentResolveMinRole?: number }, settings: Record<string, unknown> | undefined, inherited?: Omit<ProjectSettings, 'settings' | 'version'>): ProjectRules {
  // A media key the project doesn't set follows its organization's default (the timing lock, who adds lines)
  const s = withOrgMediaDefaults(settings ?? {}, inherited?.orgMediaDefaults ?? {}) ?? {}
  const policy: ProjectPolicy = {}
  const org = inherited?.orgPolicy
  if (typeof org?.exportMinRole === 'number') policy.exportMinRole = org.exportMinRole
  if (typeof org?.assignmentMinRole === 'number') policy.assignmentMinRole = org.assignmentMinRole
  const importFloor = inherited?.importFloor?.effective ?? org?.importMinRole
  if (typeof importFloor === 'number') policy.importMinRole = importFloor
  const editing = tierOf(s.cellEditingFloor, ['none', 'commenter', 'reviewer', 'contributor', 'project_lead', 'maintainer'] as const)
  if (editing) policy.cellEditingFloor = editing
  if (typeof rec.commentCreateMinRole === 'number') policy.commentCreateMinRole = rec.commentCreateMinRole
  if (typeof rec.commentResolveMinRole === 'number') policy.commentResolveMinRole = rec.commentResolveMinRole
  const tier = tierOf
  const label = tier(s.cellLabelFloor, ['project_lead', 'maintainer'] as const)
  const milestone = tier(s.milestoneFloor, ['project_lead', 'maintainer'] as const)
  const source = tier(s.sourceTextFloor, ['contributor', 'project_lead', 'maintainer'] as const)
  const vFloor = tier(s.validationRoleFloor, ['reviewer', 'project_lead', 'maintainer'] as const)
  if (label) policy.cellLabelFloor = label
  if (milestone) policy.milestoneFloor = milestone
  if (source) policy.sourceTextFloor = source
  if (vFloor) policy.validationRoleFloor = vFloor
  if (Array.isArray(s.validationNamedUsers)) policy.validationNamedUsers = s.validationNamedUsers.filter((x): x is string => typeof x === 'string')
  if (typeof s.allowSelfValidation === 'boolean') policy.allowSelfValidation = s.allowSelfValidation
  // The server's rule: anything but exactly false is locked
  policy.timingLocked = s.timingLocked !== false
  const aFloor = tier(s.validationRoleFloorAudio, ['reviewer', 'project_lead', 'maintainer'] as const)
  const audio: ProjectRules['audio'] = {
    // Absent = allowed (the server's rule); auto-approving on keep only when the project says so outright
    allowSelf: s.allowSelfValidationAudio !== false,
    selfApprove: s.allowSelfValidationAudio === true,
    roleFloor: aFloor,
    namedApprovers: Array.isArray(s.validationNamedUsersAudio) ? s.validationNamedUsersAudio.filter((x): x is string => typeof x === 'string') : undefined,
    ...(typeof s.validationCountAudio === 'number' && s.validationCountAudio > 0 ? { approvalsNeeded: s.validationCountAudio } : {}),
  }
  return { role: roleFromWire(rec.role?.name, rec.role?.level), policy, audio }
}

/** A file in the list before its lines are on the phone: its name and languages, no chapters yet. */
export function placeholderFile(f: WireFile): FileInfo {
  return {
    id: f.fileId,
    book: f.name.replace(/\.[a-z0-9]{1,5}$/i, ''),
    targetBook: f.name.replace(/\.[a-z0-9]{1,5}$/i, ''),
    sourceLanguage: f.declaredSourceLanguage || 'Source',
    targetLanguage: f.declaredTargetLanguage || 'Translation',
    chapterIds: [],
    sizeBytes: 0,
  }
}

export function projectFromWire(p: WireProject): ProjectSummary {
  const files = p.files ?? []
  const lang = files.find((f) => f.declaredTargetLanguage)?.declaredTargetLanguage ?? ''
  const src = files.find((f) => f.declaredSourceLanguage)?.declaredSourceLanguage ?? ''
  return {
    id: p.id,
    orgId: p.orgId === null ? '' : String(p.orgId),
    orgName: p.orgName ?? '',
    name: p.name,
    sourceLanguage: src,
    targetLanguage: lang,
    delivers: 'text',
    role: roleFromWire(p.role?.name, p.role?.level),
    archived: !!p.archivedAt,
    paused: p.isActive === false,
    managerName: typeof p.pm === 'string' ? p.pm : (p.pm?.username ?? undefined),
    deadline: p.deadline ?? undefined,
    files: files.map((f) => ({ id: f.id, name: f.name, lines: f.cellCount ?? 0, validated: 0, translated: 0, group: groupOf(f.name), kind: 'document' as const, counted: false })),
  }
}

export function fileFromWire(f: WireFile): FileSummary {
  return {
    id: f.fileId,
    name: f.name.replace(/\.[a-z0-9]{1,5}$/i, ''),
    lines: f.cellCount,
    validated: f.approvedCount ?? 0,
    translated: f.filledCount ?? 0,
    recorded: f.audioCount ?? 0,
    approved: f.audioValidatedCount ?? 0,
    group: f.corpusMarker?.trim() || groupOf(f.name),
    kind: /vtt|srt/i.test(f.fileType ?? '') ? 'timed' : /usfm|sfm|usx/i.test(f.fileType ?? '') ? 'scripture' : 'document',
  }
}

const NT = /^(mat|mrk|mar|luk|jhn|joh|act|rom|1co|2co|gal|eph|php|phi|col|1th|2th|1ti|2ti|tit|phm|heb|jas|1pe|2pe|1jn|2jn|3jn|jud|rev)|matthew|mark|luke|john|acts|romans|corinthians|galatians|ephesians|philippians|colossians|thessalonians|timothy|titus|philemon|hebrews|james|peter|jude|revelation/i
const OT = /^(gen|exo|lev|num|deu|jos|jdg|rut|1sa|2sa|1ki|2ki|1ch|2ch|ezr|neh|est|job|psa|pro|ecc|sng|isa|jer|lam|ezk|dan|hos|jol|amo|oba|jon|mic|nam|hab|zep|hag|zec|mal)|genesis|exodus|leviticus|numbers|deuteronomy|joshua|judges|ruth|samuel|kings|chronicles|ezra|nehemiah|esther|job|psalm|proverbs|ecclesiastes|song|isaiah|jeremiah|lamentations|ezekiel|daniel|hosea|joel|amos|obadiah|jonah|micah|nahum|habakkuk|zephaniah|haggai|zechariah|malachi/i
function groupOf(name: string) {
  if (OT.test(name)) return 'Old Testament'
  if (NT.test(name)) return 'New Testament'
  return 'Files'
}

/** Where the transport keeps what the server has (the cells, their cursors, the files on the phone). */
interface ServerStateKeeper {
  load(): ServerState | undefined
  save(state: ServerState): void
}

class KvServerState implements ServerStateKeeper {
  constructor(private readonly storage: KeyValueStorage) {}
  load() {
    try {
      const raw = this.storage.get(SERVER_STATE_KEY)
      return raw ? (JSON.parse(raw) as ServerState) : undefined
    } catch {
      return undefined
    }
  }
  save(state: ServerState) {
    this.storage.set(SERVER_STATE_KEY, JSON.stringify(state))
  }
}

/**
 * In the phone's LiveStore: one row per cell, written only when it changed (the key-value copy rewrote every cell
 * of the project on each sync). A state under the key-value key (an earlier build's, or the empty one a fresh
 * download writes) replaces what LiveStore has, once, and the key is removed.
 */
class DbServerState implements ServerStateKeeper {
  private savedCells = new Map<string, ServerCell>()
  private savedCursors = new Map<string, string>()
  private savedFiles = ''
  private savedSeen = ''
  private savedRemoved = ''
  constructor(
    private readonly db: ProjectDb,
    private readonly legacy: KeyValueStorage,
  ) {}
  load(): ServerState | undefined {
    const fromKv = new KvServerState(this.legacy).load()
    if (this.legacy.get(SERVER_STATE_KEY) !== undefined) {
      const old = this.db.loadServerCells<ServerCell>()
      this.savedCells = new Map(Object.entries(old))
      this.save(fromKv ?? { cells: {}, cursors: {}, files: [] })
      this.legacy.remove(SERVER_STATE_KEY)
    }
    const cells = this.db.loadServerCells<ServerCell>()
    this.savedCells = new Map(Object.entries(cells))
    const cursors = this.db.loadCursors()
    this.savedCursors = new Map(Object.entries(cursors).map(([f, c]) => [f, JSON.stringify(c)]))
    const files = this.db.records.get('serverstate.files')
    const seen = this.db.records.get('serverstate.commentsSeen')
    const removed = this.db.records.get('serverstate.removed')
    this.savedFiles = files ?? ''
    this.savedSeen = seen ?? ''
    this.savedRemoved = removed ?? ''
    if (!files && Object.keys(cells).length === 0) return undefined
    return {
      cells,
      cursors,
      files: files ? (JSON.parse(files) as string[]) : [],
      commentsSeen: seen ? (JSON.parse(seen) as string[]) : undefined,
      ...(removed ? { removed: JSON.parse(removed) as ServerState['removed'] } : {}),
    }
  }
  save(state: ServerState) {
    const changed: { lineId: string; data: unknown }[] = []
    for (const [id, cell] of Object.entries(state.cells)) {
      if (this.savedCells.get(id) === cell) continue
      changed.push({ lineId: id, data: cell })
      this.savedCells.set(id, cell)
    }
    const removed = [...this.savedCells.keys()].filter((id) => !(id in state.cells))
    for (const id of removed) this.savedCells.delete(id)
    const cursors: { fileId: string; seq: number; epoch: string | number }[] = []
    for (const [fileId, cursor] of Object.entries(state.cursors)) {
      if (!cursor) continue
      const json = JSON.stringify(cursor)
      if (this.savedCursors.get(fileId) === json) continue
      cursors.push({ fileId, ...cursor })
      this.savedCursors.set(fileId, json)
    }
    const records: { key: string; value: string }[] = []
    const files = JSON.stringify(state.files)
    if (files !== this.savedFiles) records.push({ key: 'serverstate.files', value: (this.savedFiles = files) })
    const seen = JSON.stringify(state.commentsSeen ?? [])
    if (seen !== this.savedSeen) records.push({ key: 'serverstate.commentsSeen', value: (this.savedSeen = seen) })
    const gone = JSON.stringify(state.removed ?? {})
    if (gone !== (this.savedRemoved || '{}')) records.push({ key: 'serverstate.removed', value: (this.savedRemoved = gone) })
    this.db.saveServerState(changed, removed, cursors, records)
  }
}

/** The row of the lane the phone keeps for this line (its lane id, else its language tag), from a cell's rows. */
function laneRow(rows: CellRow[], cellId: string, known: ServerCell): CellRow | undefined {
  const targets = rows.filter((r) => r.cellId === cellId && r.side === 'target')
  if (targets.length <= 1) return targets[0]
  return (
    targets.find((r) => known.laneId && r.laneId === known.laneId) ??
    targets.find((r) => (r.targetLang ?? '') === known.targetLang) ??
    targets[targets.length - 1]
  )
}

/**
 * A server row over what the phone knew: the new server copy and what the store is told, or nothing if unchanged.
 * `src` is the cell's source row when the read carried it: its words, hiding and label land too (review Dec 16, #1
 * and #3: the phone's copy of the server must move with a change made on a computer, or a later send undoes it).
 */
function landRow(lineId: string, known: ServerCell, t: CellRow | undefined, me: string, actor?: string, src?: CellRow) {
  const span = spanOf(t, src)
  const moved = !!span && (span.startMs !== known.startMs || span.endMs !== known.endMs)
  const srcText = src ? plain(src.value) : undefined
  const srcLabel = src ? (cellLabel(src) ?? '') : undefined
  const sourceMoved =
    !!src && ((known.source !== undefined && srcText !== known.source) || !!src.hidden !== known.hidden || srcLabel !== (known.label ?? '') || (!!src.eventId && src.eventId !== known.sourceEventId))
  const targetMoved = !!t && (known.targetEventId !== t.eventId || known.validated !== t.validated)
  if (!targetMoved && !moved && !sourceMoved) return undefined
  let cell: ServerCell = { ...known, ...span }
  const line: Partial<Line> & { id: string } = { id: lineId, ...span }
  if (src) {
    cell = { ...cell, source: srcText, hidden: !!src.hidden, sourceEventId: src.eventId || known.sourceEventId, anchorCellId: src.anchorCellId ?? known.anchorCellId ?? null, ...(srcLabel ? { label: srcLabel } : { label: undefined }) }
    Object.assign(line, { source: srcText, isHidden: !!src.hidden, label: srcLabel || undefined })
  }
  let who = ''
  if (t) {
    const text = plain(t.value)
    cell = { ...cell, target: text, targetEventId: t.eventId, validated: t.validated, laneId: t.laneId ?? known.laneId, lastEditor: t.lastEditor, aiDrafted: !!t.aiDrafted }
    const by = t.lastEditor ?? 'someone'
    // A vote's own actor is who validated; otherwise the server says only that the cell is validated
    const validator = actor && known.targetEventId === t.eventId && t.validated && !known.validated ? actor : by
    Object.assign(line, { target: text, isAiDraft: !!t.aiDrafted && !t.validated, validations: t.validated ? [{ by: validator, at: t.lastEditAt }] : [] })
    // My own change coming back: quietly keep the server's copy in step
    who = (actor ?? by) === me && by === me ? '' : known.targetEventId === t.eventId ? (actor ?? by) : by
    if (!targetMoved) who = actor && actor !== me ? actor : ''
  } else {
    who = actor && actor !== me ? actor : ''
  }
  return { cell, remote: { line: line as Line, by: who === me ? '' : who } }
}

/**
 * One downloaded project's sync. It remembers what the server has for each line (the server state, kept on the
 * phone with the project) and turns each waiting change into the events between that and the phone's copy.
 */
export class HttpSyncTransport implements SyncTransport {
  private online = true
  private forcedOffline = false
  private readonly listeners = new Set<(isOnline: boolean) => void>()
  private state: ServerState
  private commentsResync = false

  private readonly kept: ServerStateKeeper

  constructor(
    private readonly server: HttpServer,
    private readonly projectId: string,
    storage: KeyValueStorage,
    /** The project's copy in the phone's LiveStore (sync/projectDb.ts); without one, `storage` keeps it. */
    db?: ProjectDb,
  ) {
    this.kept = db ? new DbServerState(db, storage) : new KvServerState(storage)
    this.state = this.kept.load() ?? { cells: {}, cursors: {}, files: [] }
    this.unReach = onReach((ok) => this.setReachable(ok))
  }

  private unReach: (() => void) | undefined

  /** The project was closed: it stops hearing the network and tells nobody anything again. */
  dispose() {
    this.unReach?.()
    this.unReach = undefined
    this.listeners.clear()
  }

  /** Retry while offline: asks the server now (never while pretending there is no signal). */
  async recheck(): Promise<boolean> {
    if (this.forcedOffline) return false
    if (this.isOnline) return true
    await checkConnection()
    return this.isOnline
  }

  get isOnline() {
    return this.online && !this.forcedOffline
  }

  private agentApi?: ServerAgent
  get agent() {
    this.agentApi ??= this.server.agentFor(this.projectId, () => {
      // The lane the phone's lines are in: the row id when the server gave one, else the legacy language tag
      for (const c of Object.values(this.state.cells)) if (c.laneId) return c.laneId
      for (const c of Object.values(this.state.cells)) if (c.targetLang) return c.targetLang
      return undefined
    })
    return this.agentApi
  }

  private setReachable(ok: boolean) {
    if (this.online === ok) return
    const was = this.isOnline
    this.online = ok
    if (was !== this.isOnline) for (const l of this.listeners) l(this.isOnline)
  }

  /** Connection and data → "Pretend there is no signal". */
  setOnline(isOnline: boolean) {
    const was = this.isOnline
    this.forcedOffline = !isOnline
    if (isOnline) this.online = true
    if (was !== this.isOnline) for (const l of this.listeners) l(this.isOnline)
  }

  onConnectivityChange(listener: (isOnline: boolean) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private save() {
    // A closed project's round still on the way writes nothing (a project opened since owns this storage now)
    if (!this.unReach) return
    this.kept.save(this.state)
  }

  /** What the server has for a line (its lane, for audio events). */
  cellOf(lineId: string): ServerCell | undefined {
    return this.state.cells[lineId]
  }

  fileIds(): string[] {
    return this.state.files
  }

  /** Files in the project's list whose lines aren't on this phone yet (they come in one at a time: loadFile). */
  pendingFiles(data: ProjectData): string[] {
    const have = new Set(this.state.files)
    return Object.keys(data.files).filter((id) => !have.has(id))
  }

  /**
   * Reads one file's lines (and their comments) from the server and keeps the server's copy of them, so its lines
   * sync from now on. Resolves to the lines for the store (ProjectStore.addFileLines).
   */
  async loadFile(fileId: string, info: FileInfo): Promise<FileLines> {
    const meta: FileMeta = { fileId, name: info.targetBook || info.book, sourceLanguage: info.sourceLanguage === 'Source' ? '' : info.sourceLanguage, targetLanguage: info.targetLanguage === 'Translation' ? '' : info.targetLanguage }
    const part = await this.server.downloadFile(this.projectId, meta)
    if (!this.unReach) throw new Error('The project was closed.')
    Object.assign(this.state.cells, part.server)
    this.state.cursors[fileId] = { seq: part.seq, epoch: part.epoch }
    if (!this.state.files.includes(fileId)) this.state.files.push(fileId)
    this.state.commentsSeen = [...new Set([...(this.state.commentsSeen ?? []), ...part.commentIds])]
    this.save()
    return { file: part.file, chapters: part.chapters, lines: part.lines }
  }

  lineIdsOf(fileId: string): string[] {
    return Object.keys(this.state.cells).filter((id) => this.state.cells[id]!.fileId === fileId)
  }

  /** Sends events for one file (the audio half's too), with the same token renewal as text edits. */
  sendEvents(fileId: string, events: Record<string, unknown>[]) {
    return this.sendBatch(fileId, events)
  }

  /** What a waiting change is made over: the line's chain head and words on the server (OutboxEntry.baseHead). */
  baseOf(lineId: string): ChangeMadeOver | undefined {
    const c = this.state.cells[lineId]
    if (!c) return undefined
    return {
      head: c.targetEventId,
      target: c.target,
      span: c.startMs !== undefined && c.endMs !== undefined ? { startMs: c.startMs, endMs: c.endMs } : null,
      hidden: c.hidden,
      label: c.label ?? '',
      ...(c.source !== undefined ? { source: c.source } : {}),
    }
  }

  /** The line as the server has it now (the winner a lost change is shown beside). */
  serverLine(lineId: string): ServerLine | undefined {
    const c = this.state.cells[lineId]
    if (!c) return undefined
    return { target: c.target, headId: c.targetEventId, by: c.lastEditor || 'someone', validated: c.validated, isAiDraft: !!c.aiDrafted && !c.validated }
  }

  /** Events this phone sent lately: their echo on the Live socket needs no pull (live.ts). */
  private readonly sentIds = new Set<string>()

  sentByMe(eventId: string): boolean {
    return this.sentIds.has(eventId)
  }

  /** `onlyFiles`: read just these files' changes (Live said someone changed them); else every file. */
  async push(entries: OutboxEntry[], onlyFiles?: string[]): Promise<PushResult> {
    if (!this.isOnline) throw new Error('No connection')
    const me = this.server.me
    const accepted: Record<string, number> = {}
    const refused: NonNullable<PushResult['refused']> = []
    const remote: PushResult['remote'] = []
    const conflicts: { lineId: string; kind: 'text' | 'validation'; mine: string }[] = []
    /** My edits the server took: the head and words a change still waiting on the phone now builds on. */
    const mine: NonNullable<PushResult['mine']> = {}
    /** My validations the server took, with the edit each is pinned to (checked against what the pull reads). */
    const votedOn = new Map<string, { editId: string; words: string }>()
    const now = Date.now()

    // 0. New, removed and brought-back lines and changed sources first (data/structure.ts): a new line's words and
    // validation below need its row on the server
    const structure = await this.pushStructure(entries, me, now, refused)
    const held = structure.held
    remote.push(...structure.remote)
    // A split line: what the split left on the server is what a change waiting on it is now made over
    for (const [lineId, m] of structure.made) mine[lineId] = m
    // A line with no lane of its own (nothing in its file is translated yet): the project's one translation lane
    const laneless = (c: ServerCell | undefined) => !!c && !c.laneId && !c.targetLang
    const lane = entries.some((e) => !held.has(e.lineId) && laneless(this.state.cells[e.lineId])) ? await this.onlyTargetLane() : null

    // 1. Waiting changes, one batch per file (each file's events need a token for that file)
    const byFile = new Map<string, { entry: OutboxEntry; events: Record<string, unknown>[]; headMoved: boolean; sentHead: string | null }[]>()
    for (const entry of entries) {
      if (held.has(entry.lineId)) continue
      let base = this.state.cells[entry.lineId]
      if (!entry.line) {
        // Removed: sent above (or never on the server)
        accepted[entry.lineId] = 1
        continue
      }
      if (!base) {
        refused.push({ lineId: entry.lineId, reason: 'the phone couldn’t tell the server where this new line goes.' })
        continue
      }
      if (lane && laneless(base)) this.state.cells[entry.lineId] = base = { ...base, laneId: lane.id, targetLang: lane.language }
      // Someone else's edit of this line reached the server after this change was made over the old words
      const headMoved = entry.baseHead !== undefined && entry.baseHead !== base.targetEventId
      const myWords = !!entry.line && (entry.baseTarget === undefined || entry.line.target !== entry.baseTarget)
      if (headMoved && entry.line && !myWords && entry.line.validations.some((v) => v.by === me) && !base.validated) {
        // Only my validation, of words that have changed since: not sent (I never saw these words); the line says so
        conflicts.push({ lineId: entry.lineId, kind: 'validation', mine: entry.line.target })
      }
      const split = structure.made.get(entry.lineId)
      const made = {
        head: split ? split.head : entry.baseHead,
        target: split ? split.target : entry.baseTarget,
        skipValidation: headMoved,
        ...(entry.baseSpan !== undefined ? { span: entry.baseSpan } : {}),
        ...(entry.baseHidden !== undefined ? { hidden: entry.baseHidden } : {}),
        ...(entry.baseLabel !== undefined ? { label: entry.baseLabel } : {}),
      }
      // Ids named by the waiting change (line, when it was queued, who) and the event: the same on every retry
      const events = eventsFor(base, entry.line, me, this.projectId, (key) => stableId(entry.queuedAt, `${me}|${this.projectId}|${entry.lineId}|${entry.queuedAt}|${key}`), now, made)
      if (events.length === 0) {
        accepted[entry.lineId] = (entry.line?.rev ?? 0) + 1
        continue
      }
      const list = byFile.get(base.fileId) ?? []
      list.push({ entry, events, headMoved, sentHead: base.targetEventId })
      byFile.set(base.fileId, list)
    }
    for (const [fileId, items] of byFile) {
      const all = items.flatMap((i) => i.events)
      for (let start = 0; start < all.length; start += 100) {
        const batch = all.slice(start, start + 100)
        const result = await this.sendBatch(fileId, batch)
        const rejectedById = new Map(result.rejected.map((r) => [r.id, r]))
        const staleIds = new Set(result.stale.map((s) => s.id))
        for (const item of items) {
          const ids = item.events.filter((e) => batch.includes(e)).map((e) => e.id as string)
          if (ids.length === 0) continue
          const lineId = item.entry.lineId
          const badEvents = item.events.filter((e) => rejectedById.has(e.id as string))
          const bad = badEvents.map((e) => rejectedById.get(e.id as string)).find(Boolean)
          const commitEvent = item.events.find((e) => e.kind === 'target.cell.commit' || e.kind === 'target.cell.create')
          const textRefused = !!commitEvent && rejectedById.has(commitEvent.id as string)
          // Each event of a line stands or falls on its own on the server (review Dec 16, #3): only the parts
          // refused are refused. A refused translation refuses the whole change (its validation was of those words)
          const refusedKinds = new Set(badEvents.map((e) => e.kind as string))
          if (bad && textRefused && item.headMoved && bad.status !== 403) {
            // Refused because the line moved on under it (a create over a translation that now exists): a conflict
            conflicts.push({ lineId, kind: 'text', mine: item.entry.line?.target ?? '' })
            accepted[lineId] = (item.entry.line?.rev ?? 0) + 1
            continue
          }
          if (bad && (textRefused || item.events.every((e) => rejectedById.has(e.id as string)))) {
            refused.push({ lineId, reason: bad.status === 403 ? 'your role here does not allow it.' : bad.reason || 'it could not be applied.' })
            continue
          }
          if (!bad && ids.some((id) => staleIds.has(id))) {
            // Two people, one line, the same moment: the server kept the first (theirs). Mine is not dropped: the
            // line shows "someone else changed this" with my words kept beside it (ProjectStore). Comments in the
            // same change were not stale and were saved.
            conflicts.push({ lineId, kind: 'text', mine: item.entry.line?.target ?? '' })
            const sentComments = item.events.filter((e) => e.kind === 'comment.create').map((e) => e.localCommentId as string)
            const b = this.state.cells[lineId]!
            if (sentComments.length > 0) this.state.cells[lineId] = { ...b, commentIds: [...new Set([...b.commentIds, ...sentComments])] }
            accepted[lineId] = (item.entry.line?.rev ?? 0) + 1
            continue
          }
          // The parts refused while the rest was taken, each said on its own
          const parts = new Set([...refusedKinds].map((k) => PART_OF[k]).filter((x): x is RefusedPart => !!x))
          for (const part of parts) {
            const e = badEvents.find((x) => PART_OF[x.kind as string] === part)!
            const why = rejectedById.get(e.id as string)!
            refused.push({ lineId, reason: part === 'validation' ? validationRefusal(why.reason) : why.status === 403 ? 'your role here does not allow it.' : why.reason ? `${why.reason}.` : 'it could not be applied.', textSaved: true, part })
          }
          // A refused comment: said as before (the comment shows it wasn't sent); the rest of the change was taken
          const commentBad = badEvents.find((e) => (e.kind as string).startsWith('comment.'))
          if (commentBad) {
            const why = rejectedById.get(commentBad.id as string)!
            refused.push({ lineId, reason: why.status === 403 ? 'your role here does not allow it.' : why.reason || 'it could not be applied.' })
          }
          const onlyVote = parts.has('validation')
          // Accepted: the server's copy is now the phone's, for each part the server took
          const base = this.state.cells[lineId]!
          const line = item.entry.line
          if (line) {
            const took = (kind: string) => item.events.some((e) => e.kind === kind && !rejectedById.has(e.id as string))
            // A newer change of this line landed live while mine was on the way (it was made on top of mine): keep it
            const newer = base.targetEventId !== item.sentHead && !!commitEvent
            const commit = newer || textRefused ? undefined : commitEvent
            const sentComments = item.events.filter((e) => e.kind === 'comment.create' && !rejectedById.has(e.id as string)).map((e) => e.localCommentId as string)
            const commentIds = [...new Set([...base.commentIds, ...sentComments])]
            const retimed = took('cell.retime')
            const label = line.label?.trim() ?? ''
            const next: ServerCell = {
              ...base,
              target: commit ? line.target : base.target,
              targetEventId: commit ? (commit.id as string) : base.targetEventId,
              lastEditor: commit ? me : base.lastEditor,
              aiDrafted: commit ? line.isAiDraft : base.aiDrafted,
              validated: onlyVote || item.headMoved || newer ? base.validated : took('cell.validate') ? true : took('cell.unvalidate') ? false : commit ? false : base.validated,
              hidden: took('source.cell.visibility.set') ? line.isHidden : base.hidden,
              ...(took('cell.label.set') ? (label ? { label } : { label: undefined }) : {}),
              ...(retimed ? { startMs: line.startMs, endMs: line.endMs } : {}),
              commentIds,
              commentSigs: Object.fromEntries(line.comments.filter((c) => commentIds.includes(c.id)).map((c) => [c.id, commentSig(c)])),
            }
            this.state.cells[lineId] = next
            if (commit) mine[lineId] = { head: commit.id as string, target: line.target }
            const vote = !onlyVote && item.events.find((e) => e.kind === 'cell.validate')
            if (vote) votedOn.set(lineId, { editId: String((vote.payload as { editEventId?: unknown }).editEventId), words: line.target })
            // The fields the phone has an older copy of (not changed by me, or refused): the line shows the server's
            const back: Partial<Line> = {}
            if (line.isHidden !== next.hidden) back.isHidden = next.hidden
            if (label !== (next.label ?? '')) back.label = next.label
            if (next.startMs !== undefined && next.endMs !== undefined && (line.startMs !== next.startMs || line.endMs !== next.endMs)) Object.assign(back, { startMs: next.startMs, endMs: next.endMs })
            if (Object.keys(back).length > 0) remote.push({ line: { id: lineId, ...back } as Line, by: '' })
          }
          accepted[lineId] = (item.entry.line?.rev ?? 0) + 1
        }
      }
    }
    this.save()

    // 2. Others' changes since the last sync, file by file, then new comments (one call for the project; the cells
    // feed doesn't carry them). Read into a scratch copy: the cursors move only together with handing back what was
    // read, so a failure part way (a dropped connection) leaves the cursors where they were and the next round reads
    // the same changes again instead of skipping them for good.
    const next: PullScratch = { cells: { ...this.state.cells }, cursors: { ...this.state.cursors }, commentsSeen: this.state.commentsSeen, commentsResync: this.commentsResync }
    // A line that lost to someone else's edit is read again whatever Live named, so the phone shows the winner
    const pullFiles = onlyFiles ? [...new Set([...onlyFiles, ...conflicts.map((c) => this.state.cells[c.lineId]?.fileId ?? '')])] : undefined
    for (const fileId of pullFiles ? this.state.files.filter((f) => pullFiles.includes(f)) : this.state.files) {
      try {
        remote.push(...(await this.pullFile(fileId, me, next)))
      } catch (e) {
        if (e instanceof ServerError && e.kind === 'offline') throw e
      }
    }
    try {
      remote.push(...(await this.pullComments(next)))
    } catch (e) {
      if (e instanceof ServerError && e.kind === 'offline') throw e
    }
    // Kept over what is here now: a file whose lines came in while this round ran (loadFile) stays
    this.state.cells = { ...this.state.cells, ...next.cells }
    this.state.cursors = { ...this.state.cursors, ...next.cursors }
    this.state.commentsSeen = [...new Set([...(this.state.commentsSeen ?? []), ...(next.commentsSeen ?? [])])]
    this.commentsResync = next.commentsResync
    // A validation the server took, but someone else's edit was on the line before it arrived (or right after):
    // it counts for words that are no longer there. Said on the line, not dropped silently.
    for (const [lineId, v] of votedOn) {
      const c = this.state.cells[lineId]
      if (c && c.targetEventId !== v.editId && c.lastEditor !== me && !conflicts.some((x) => x.lineId === lineId)) conflicts.push({ lineId, kind: 'validation', mine: v.words })
    }
    this.save()
    return { accepted, remote, refused, mine, conflicts: conflicts.map((c) => ({ ...c, theirs: this.serverLine(c.lineId) })) }
  }

  private targetLane: { id: string; language: string } | null | undefined
  /**
   * The project's translation lane when it has exactly one (its settings' lanes, as Assign work reads them): what a
   * first translation names when nothing in its file says which lane (the server refuses one with no lane in a
   * project with no default). Null when there are several, or none.
   */
  private async onlyTargetLane(): Promise<{ id: string; language: string } | null> {
    if (this.targetLane !== undefined) return this.targetLane
    try {
      const targets = (await this.server.manage.lanes(this.projectId)).filter((l) => l.role === 'target')
      // The server checks that the lane's id and language name the same lane
      this.targetLane = targets.length === 1 ? { id: targets[0]!.id, language: targets[0]!.language } : null
      return this.targetLane
    } catch {
      return null
    }
  }

  /**
   * Of a line's translations (one per lane), the one this phone works in: its lane id, else its language. Only a
   * line with no lane of its own on the phone takes the only one there is (never another language's, review Dec 16).
   */
  private ownLane<T extends { laneId: string | null; targetLang: string }>(base: ServerCell | undefined, lanes: T[]): T | undefined {
    if (base?.laneId || base?.targetLang) return lanes.find((l) => (!!base.laneId && l.laneId === base.laneId) || (!!base.targetLang && l.targetLang === base.targetLang))
    return lanes.length === 1 ? lanes[0] : undefined
  }

  /**
   * The line structure changes in `entries` (data/structure.ts), file by file: a fresh read of the file's rows, the
   * website's events made from it, sent as one batch. A re-point or removal that went stale (someone changed the
   * rows around it at the same moment) is planned again from a new read once, as the website's
   * rebaseStaleCellStructureEvents does.
   *
   * Review Dec 16:
   *   - a changed source (and a split at quotes) is refused when the server's words changed since the phone read
   *     them (#1), or when the server's source has formatting the phone's plain words would wipe (#2);
   *   - a split re-saves every lane's translation of the line the way the website does, pinned to the source from
   *     before the split, and copies the line's voice onto its narration pieces (#30);
   *   - only the lines whose own events were refused are refused; what the server took lands in the phone's copy (#6).
   * Returns the lines whose change wasn't sent, and what a split's lines are now made over on the server.
   */
  private async pushStructure(
    entries: OutboxEntry[],
    me: string,
    now: number,
    refused: NonNullable<PushResult['refused']>,
  ): Promise<{ held: Set<string>; made: Map<string, { head: string | null; target: string }>; remote: PushResult['remote'] }> {
    const held = new Set<string>()
    const made = new Map<string, { head: string | null; target: string }>()
    const remote: PushResult['remote'] = []
    const refuse = (lineId: string, reason: string) => {
      if (held.has(lineId)) return
      held.add(lineId)
      refused.push({ lineId, reason })
    }
    const removedState = (this.state.removed ??= {})
    // The newest line order of each chapter (OutboxEntry.order; the highest orderSeq wins)
    const orders = new Map<string, { seq: number; lineIds: string[] }>()
    entries.forEach((e, i) => {
      if (!e.order) return
      const seq = e.orderSeq ?? i - entries.length
      const had = orders.get(e.order.chapterId)
      if (!had || seq >= had.seq) orders.set(e.order.chapterId, { seq, lineIds: e.order.lineIds })
    })
    const byFile = new Map<string, OutboxEntry[]>()
    for (const e of entries) {
      const base = this.state.cells[e.lineId]
      // The source words the change was made over (what the server had then), else the server's copy now
      const madeSource = e.baseSource ?? base?.source
      const structural = !e.line ? !!base : !base || (madeSource !== undefined && e.line.source !== madeSource)
      if (!structural) continue
      if (!e.lineId.includes('|')) {
        refuse(e.lineId, 'it was added before this phone could send new lines; add it again.')
        continue
      }
      const fileId = base?.fileId ?? splitLineId(e.lineId).fileId
      if (!this.state.files.includes(fileId)) {
        refuse(e.lineId, 'its file isn’t on this phone any more.')
        continue
      }
      byFile.set(fileId, [...(byFile.get(fileId) ?? []), e])
    }
    // Ids asked for by the waiting changes (when each was queued), so a send retried after a dropped answer is the same
    for (const [fileId, list] of byFile) {
      const seed = `${me}|${this.projectId}|${fileId}|structure|${list.map((e) => `${e.lineId}@${e.queuedAt}`).join(',')}`
      const stamp = Math.min(...list.map((e) => e.queuedAt))
      // Each split's pieces (in the order made), by the line split
      const piecesOf = new Map<string, OutboxEntry[]>()
      for (const e of list) if (e.line?.splitFrom) piecesOf.set(e.line.splitFrom, [...(piecesOf.get(e.line.splitFrom) ?? []), e])
      const refuseSplit = (lineId: string, reason: string) => {
        refuse(lineId, reason)
        for (const p of piecesOf.get(lineId) ?? []) refuse(p.lineId, reason)
      }
      /** What each split left on the phone's own lane, once the server took it (kept across a re-plan). */
      const splitDone = new Map<string, { text: string; head: string | null }>()
      const castSplits: { cellId: string; sameKindAsFirst: string[] }[] = []
      for (let attempt = 1; ; attempt++) {
        const read = await this.server.fileCells(this.projectId, fileId)
        const fresh = new Map(read.rows.filter((r) => r.side === 'source').map((r) => [r.cellId, r]))
        const rows: SourceRow[] = [...fresh.values()].map((r) => ({ cellId: r.cellId, anchorCellId: r.anchorCellId ?? null, eventId: r.eventId, sequenceIndex: r.sequenceIndex ?? null, type: r.type }))
        const live = new Set(rows.map((r) => r.cellId))
        const removed = new Set<string>()
        const added = new Map<string, AddedLine>()
        const sourceEdits = new Map<string, string>()
        /** Splits planned in this attempt: the line, its fresh row and pieces. */
        const splits: { lineId: string; cellId: string; row: CellRow; pieces: { text: string; kind: string }[]; pieceIds: string[] }[] = []
        /** Splits the server already has (sent before): their lines' server copy is read from the fresh rows. */
        const already: { lineId: string; cellId: string; pieceIds: string[] }[] = []
        for (const e of list) {
          if (held.has(e.lineId)) continue
          const { cellId } = splitLineId(e.lineId)
          if (!e.line) {
            if (live.has(cellId)) removed.add(cellId)
            continue
          }
          if (e.line.splitFrom) continue // placed with the line it was split from, below
          const row = fresh.get(cellId)
          if (row) {
            const now = plain(row.value)
            if (now === e.line.source) {
              // Already there (an earlier send whose answer was lost, or a re-plan after part of it went in): a split's
              // lines then take what the server has, below
              if (piecesOf.has(e.lineId)) already.push({ lineId: e.lineId, cellId, pieceIds: (piecesOf.get(e.lineId) ?? []).map((p) => splitLineId(p.lineId).cellId) })
              continue
            }
            const madeSource = e.baseSource ?? this.state.cells[e.lineId]?.source
            if (madeSource !== undefined && now !== madeSource) {
              refuseSplit(e.lineId, 'the source changed on the server since this phone read it. Open the line again to see the new words.')
              continue
            }
            const isSplit = piecesOf.has(e.lineId)
            if (isSplit) {
              const q = quoteSplitForRow({ value: row.value, valueHtml: row.valueHtml })
              if (q.refusal === 'formatted') {
                refuseSplit(e.lineId, 'its source has formatting on the server (a footnote or a style) that splitting would wipe. Split it on a computer.')
                continue
              }
              const pieceIds = (piecesOf.get(e.lineId) ?? []).map((p) => splitLineId(p.lineId).cellId)
              if (q.refusal || q.pieces.length !== pieceIds.length + 1 || q.pieces[0]!.text !== e.line.source) {
                refuseSplit(e.lineId, 'the server’s copy of the line doesn’t split into the same pieces. Try it again.')
                continue
              }
              splits.push({ lineId: e.lineId, cellId, row, pieces: q.pieces, pieceIds })
            } else if (!isPlainHtml(row.valueHtml)) {
              refuse(e.lineId, 'its source has formatting on the server (a footnote or a style) that the phone would wipe. Change it on a computer.')
              continue
            }
            sourceEdits.set(cellId, e.line.source)
            continue
          }
          const tomb = removedState[e.lineId]
          added.set(cellId, {
            value: e.line.source,
            ...(tomb ? { restore: { ...(tomb.deleteEventId ? { deleteEventId: tomb.deleteEventId } : {}), anchorCellId: tomb.cell.anchorCellId ?? null, head: tomb.cell.sourceEventId } } : {}),
          })
        }
        // A split's pieces go with it: new rows the server doesn't have yet
        for (const e of list) {
          if (!e.line?.splitFrom || held.has(e.lineId)) continue
          const { cellId } = splitLineId(e.lineId)
          if (live.has(cellId)) continue
          const from = this.state.cells[e.line.splitFrom]
          added.set(cellId, { value: e.line.source, splitFrom: splitLineId(e.line.splitFrom).cellId, type: fresh.get(splitLineId(e.line.splitFrom).cellId)?.type ?? from?.sourceType ?? null })
        }
        const fileOrders = [...orders.values()].map((o) => o.lineIds.filter((id) => id.startsWith(`${fileId}|`) && !held.has(id)).map((id) => splitLineId(id).cellId)).filter((o) => o.length > 0)
        const newId = (key: string) => stableId(stamp, `${seed}|${attempt}|${key}`)
        const plan = planStructure({ projectId: this.projectId, fileId, author: me, now, rows, removed, added, sourceEdits, orders: fileOrders, newId })
        for (const cellId of plan.unplaced) refuse(lineIdOf(fileId, cellId), 'the phone couldn’t tell the server where this new line goes.')
        // Every lane's translation of each split line, as the website writes them (#30)
        const splitPlans = splits.map((sp) => {
          const t = planSplitTranslations({
            projectId: this.projectId,
            fileId,
            author: me,
            now,
            cellId: sp.cellId,
            sourceEventId: sp.row.eventId,
            pieces: sp.pieces,
            pieceCellIds: sp.pieceIds,
            creates: plan.creates,
            targets: read.rows.filter((r) => r.side === 'target' && r.cellId === sp.cellId),
            newId,
          })
          return { ...sp, ...t }
        })
        const events = [...plan.events, ...splitPlans.flatMap((sp) => sp.events)]
        const result = events.length ? await this.sendBatch(fileId, events) : { rejected: [], stale: [] }
        const rejected = new Map(result.rejected.map((r) => [r.id, r]))
        const stale = new Set(result.stale.map((x) => x.id))
        const cellOfEvent = new Map(events.map((ev) => [ev.id as string, ev.cellId as string]))
        if (stale.size > 0 && attempt < 2 && rejected.size === 0) continue
        // Only the lines whose own events were refused (or went stale twice) are refused (#6)
        const why = (r: { status: number; reason: string } | undefined) => (!r ? 'the lines around it changed on the server at the same moment. Try it again.' : r.status === 403 ? 'your role here does not allow it.' : r.reason ? `${r.reason}.` : 'it could not be applied.')
        const badCells = new Map<string, string>()
        for (const ev of events) {
          const id = ev.id as string
          if (!rejected.has(id) && !stale.has(id)) continue
          const cellId = cellOfEvent.get(id)!
          if (!badCells.has(cellId)) badCells.set(cellId, why(rejected.get(id)))
        }
        const inList = new Set(list.map((e) => splitLineId(e.lineId).cellId))
        for (const [cellId, reason] of badCells) {
          const lineId = lineIdOf(fileId, cellId)
          if (inList.has(cellId)) {
            const sp = splitPlans.find((x) => x.cellId === cellId)
            // A split whose own source change was refused: none of it stands (its pieces' rows aside)
            const sourceBad = events.some((ev) => ev.cellId === cellId && (ev.kind as string).startsWith('source.') && (rejected.has(ev.id as string) || stale.has(ev.id as string)))
            if (sp && sourceBad) refuseSplit(lineId, reason)
            else if (sourceBad || events.filter((ev) => ev.cellId === cellId).every((ev) => rejected.has(ev.id as string) || stale.has(ev.id as string))) refuse(lineId, reason)
            continue
          }
          // A neighbour's re-point: the new line before it is on the server, but out of place. Said on that line.
          const reorder = events.find((ev) => ev.cellId === cellId && ev.kind === 'source.cell.reorder')
          const before = reorder ? ((reorder.payload as { anchorCellId?: string | null }).anchorCellId ?? null) : null
          const said = before && inList.has(before) ? lineIdOf(fileId, before) : list.find((e) => !held.has(e.lineId))?.lineId
          if (said) refused.push({ lineId: said, reason: `${reason.replace(/\.$/, '')}; the line is on the server but may sit in the wrong place.`, textSaved: true, part: 'order' })
        }
        // Taken: the phone's copy of the server now has the new rows, without the removed ones. A row an earlier send
        // already made or removed (its answer lost on the way) counts the same.
        const sibling = Object.values(this.state.cells).find((c) => c.fileId === fileId)
        const rowOf = new Map(rows.map((r) => [r.cellId, r]))
        const took = (cellId: string, kind?: string) => !events.some((ev) => ev.cellId === cellId && (!kind || ev.kind === kind) && (rejected.has(ev.id as string) || stale.has(ev.id as string)))
        for (const e of list) {
          const lineId = e.lineId
          const { cellId } = splitLineId(lineId)
          if (held.has(lineId)) continue
          if (!e.line) {
            if (!took(cellId, 'source.cell.delete')) continue
            const cell = this.state.cells[lineId]
            const d = plan.deletes.get(cellId)
            if (cell) removedState[lineId] = { cell: d ? { ...cell, sourceEventId: d.head, anchorCellId: d.anchorCellId } : cell, ...(d ? { deleteEventId: d.eventId } : {}) }
            delete this.state.cells[lineId]
            continue
          }
          if (this.state.cells[lineId]) continue
          if (!rowOf.has(cellId) && !took(cellId)) continue
          const head = plan.heads.get(cellId) ?? rowOf.get(cellId)?.eventId ?? null
          const anchorCellId = plan.anchors.get(cellId) ?? rowOf.get(cellId)?.anchorCellId ?? null
          const tomb = removedState[lineId]
          if (tomb) {
            this.state.cells[lineId] = { ...tomb.cell, sourceEventId: head, anchorCellId }
            delete removedState[lineId]
            continue
          }
          this.state.cells[lineId] = {
            fileId,
            cellId,
            target: '',
            targetEventId: null,
            sourceEventId: head,
            targetLang: sibling?.targetLang ?? '',
            laneId: sibling?.laneId ?? null,
            validated: false,
            hidden: false,
            source: e.line.source,
            anchorCellId,
            sequenceIndex: plan.sequence.get(cellId) ?? rowOf.get(cellId)?.sequenceIndex ?? null,
            sourceType: added.get(cellId)?.type ?? rowOf.get(cellId)?.type ?? null,
            commentIds: [],
            commentSigs: {},
          }
        }
        for (const [cellId, value] of sourceEdits) {
          const lineId = lineIdOf(fileId, cellId)
          if (held.has(lineId) || !took(cellId, 'source.cell.commit')) continue
          if (this.state.cells[lineId]) this.state.cells[lineId] = { ...this.state.cells[lineId]!, source: value }
        }
        // Every row a create, commit or re-point moved: its new head and anchor
        for (const [cellId, head] of plan.heads) {
          const lineId = lineIdOf(fileId, cellId)
          const c = this.state.cells[lineId]
          if (!c || !took(cellId)) continue
          if (c.sourceEventId !== head || c.anchorCellId !== plan.anchors.get(cellId)) this.state.cells[lineId] = { ...c, sourceEventId: head, anchorCellId: plan.anchors.get(cellId) ?? null }
        }
        // A split's translations, on the phone's own lane: what the server now has on the line and on each piece
        for (const sp of splitPlans) {
          if (held.has(sp.lineId)) continue
          const cells = [sp.cellId, ...sp.pieceIds]
          const base = this.state.cells[sp.lineId]
          const lane = this.ownLane(base, sp.lanes)
          cells.forEach((cellId, i) => {
            const lineId = lineIdOf(fileId, cellId)
            const commitId = lane?.commitIds[i] ?? null
            if (commitId && (rejected.has(commitId) || stale.has(commitId))) return
            const text = lane ? lane.texts[i]! : i === 0 ? (base?.target ?? '') : ''
            splitDone.set(lineId, { text, head: commitId ?? this.state.cells[lineId]?.targetEventId ?? null })
          })
          const sameKind = sp.pieceIds.filter((_, i) => sp.pieces[i + 1]!.kind === sp.pieces[0]!.kind)
          if (sameKind.length > 0) castSplits.push({ cellId: sp.cellId, sameKindAsFirst: sameKind })
        }
        for (const a of already) {
          if (held.has(a.lineId)) continue
          const base = this.state.cells[a.lineId]
          const kindOf = (cellId: string) => quotePieces(plain(fresh.get(cellId)?.value ?? '')).pieces[0]?.kind
          for (const cellId of [a.cellId, ...a.pieceIds]) {
            const lineId = lineIdOf(fileId, cellId)
            if (!fresh.has(cellId)) continue
            const targets = read.rows.filter((r) => r.side === 'target' && r.cellId === cellId)
            const row = this.ownLane(base, targets.map((r) => ({ ...r, laneId: r.laneId ?? null, targetLang: r.targetLang ?? '' })))
            splitDone.set(lineId, row ? { text: plain(row.value), head: row.eventId } : { text: '', head: null })
          }
          // The voice copy only fills pieces that have none, so asking again is harmless
          const sameKind = a.pieceIds.filter((c) => kindOf(c) !== undefined && kindOf(c) === kindOf(a.cellId))
          if (sameKind.length > 0) castSplits.push({ cellId: a.cellId, sameKindAsFirst: sameKind })
        }
        break
      }
      // The split lines' new server copy, and what a change still waiting on them is now made over: the words the
      // split left on the phone (so the person's own words typed since are sent, and the split's are not sent again)
      for (const [lineId, done] of splitDone) {
        const c = this.state.cells[lineId]
        if (!c) continue
        const phone = list.find((e) => e.lineId === lineId)?.line
        this.state.cells[lineId] = { ...c, target: done.text, targetEventId: done.head, validated: false, ...(done.head ? { lastEditor: me, aiDrafted: false } : {}) }
        made.set(lineId, { head: done.head, target: phone?.splitTarget ?? done.text })
        // The line left as the split made it shows what the server made (it may have kept or divided differently)
        if (phone && phone.splitTarget !== undefined && phone.target === phone.splitTarget) remote.push({ line: { id: lineId, target: done.text, splitTarget: undefined, validations: [] } as unknown as Line, by: '' })
        else remote.push({ line: { id: lineId, splitTarget: undefined } as unknown as Line, by: '' })
      }
      // Narration after narration keeps the line's voice on every lane (the website's split-casts, AQU-2101)
      if (castSplits.length > 0 && (await this.server.copySplitCasts(this.projectId, fileId, castSplits)) !== 'saved') {
        const first = lineIdOf(fileId, castSplits[0]!.cellId)
        refused.push({ lineId: first, reason: 'the voice of the line wasn’t copied onto its new pieces; cast them on a computer.', textSaved: true, part: 'voice' })
      }
    }
    if (byFile.size > 0) this.save()
    return { held, made, remote }
  }

  private async sendBatch(fileId: string, events: Record<string, unknown>[], retried = false): Promise<{ rejected: { id: string; status: number; reason: string }[]; stale: { id: string }[] }> {
    const token = await this.server.syncToken(this.projectId, fileId)
    const body = { events: events.map(({ localCommentId: _drop, ...e }) => e) }
    for (const e of body.events) if (typeof e.id === 'string') this.sentIds.add(e.id)
    // Kept small: only the last few thousand matter (an echo comes back within a second)
    if (this.sentIds.size > 5000) for (const id of [...this.sentIds].slice(0, this.sentIds.size - 4000)) this.sentIds.delete(id)
    try {
      const r = await request<{ accepted?: { id: string }[]; rejected?: { id: string; status: number; reason: string }[]; stale?: { id: string }[] }>(`${this.server.syncBase}/events`, {
        method: 'POST',
        token,
        body,
        timeoutMs: 30_000,
        // Event ids make a repeated send harmless, so a send with no answer is tried again
        retries: 2,
      })
      const rejected = r.data.rejected ?? []
      if (!retried && rejected.some((x) => x.status === 403 && /downgraded/i.test(x.reason))) {
        this.server.forgetSyncToken(this.projectId, fileId)
        return this.sendBatch(fileId, events.filter((e) => rejected.some((x) => x.id === e.id)), true)
      }
      return { rejected, stale: r.data.stale ?? [] }
    } catch (e) {
      if (e instanceof ServerError && e.kind === 'auth' && !retried) {
        this.server.forgetSyncToken(this.projectId, fileId)
        return this.sendBatch(fileId, events, true)
      }
      throw e
    }
  }

  private async pullFile(fileId: string, me: string, next: PullScratch): Promise<PushResult['remote']> {
    const cursor = next.cursors[fileId]
    const token = await this.server.syncToken(this.projectId, '__offline_download__')
    const base = `${this.server.syncBase}/api/v1/projects/${encodeURIComponent(this.projectId)}/files/${encodeURIComponent(fileId)}/cells?paired=1`
    let rows: CellRow[]
    let changed: string[] | undefined
    if (cursor) {
      const r = await request<{ delta?: boolean; resync?: boolean; changedCellIds?: string[]; cells?: CellRow[]; maxServerSeq: number; projectEpoch: string | number }>(
        `${base}&since=${cursor.seq}&epoch=${encodeURIComponent(String(cursor.epoch))}`,
        { token },
      )
      if (r.data.resync) {
        // The server's history was rebuilt (a restore or reset): its comments are re-read in full too, and the store
        // merges them by id, so nothing the phone missed stays missing.
        next.commentsResync = true
        const full = await this.server.fileCells(this.projectId, fileId)
        rows = full.rows
        next.cursors[fileId] = { seq: full.seq, epoch: full.epoch }
      } else {
        rows = r.data.cells ?? []
        changed = r.data.changedCellIds ?? []
        next.cursors[fileId] = { seq: r.data.maxServerSeq, epoch: r.data.projectEpoch }
      }
    } else {
      const full = await this.server.fileCells(this.projectId, fileId)
      rows = full.rows
      next.cursors[fileId] = { seq: full.seq, epoch: full.epoch }
    }
    const out: PushResult['remote'] = []
    const ids = changed ?? [...new Set(rows.map((r) => r.cellId))]
    for (const cellId of ids) {
      const lineId = lineIdOf(fileId, cellId)
      const known = next.cells[lineId]
      if (!known) continue
      const t = laneRow(rows, cellId, known)
      const src = rows.find((r) => r.cellId === cellId && r.side === 'source')
      if (!t && !src) continue
      const r = landRow(lineId, known, t, me, undefined, src)
      if (!r) continue
      next.cells[lineId] = r.cell
      out.push(r.remote)
    }
    return out
  }

  /**
   * Live: the rows an event.applied frame carries (the cell as the server has it now, every lane) land straight
   * away, without reading the delta (the website does the same, live-apply.ts). The delta cursor doesn't move, so
   * the next pull reads these cells again and finds nothing new. `by`: who made the change (the frame's actor).
   * Undefined when the file's lines aren't on the phone yet.
   */
  applyRows(fileId: string, rows: CellRow[], by?: string): PushResult['remote'] | undefined {
    if (!this.state.files.includes(fileId) || !this.unReach) return undefined
    const out: PushResult['remote'] = []
    for (const cellId of new Set(rows.map((r) => r.cellId))) {
      const lineId = lineIdOf(fileId, cellId)
      const known = this.state.cells[lineId]
      if (!known) continue
      const t = laneRow(rows, cellId, known)
      const src = rows.find((r) => r.cellId === cellId && r.side === 'source')
      if (!t && !src) continue
      const r = landRow(lineId, known, t, this.server.me, by, src)
      if (!r) continue
      this.state.cells[lineId] = r.cell
      out.push(r.remote)
    }
    if (out.length > 0) this.save()
    return out
  }

  /**
   * Lines whose comments changed on the server since the last look (new messages, edits, resolves, deletes): the
   * line's whole comment list, which the store merges by id.
   */
  private async pullComments(next: PullScratch): Promise<PushResult['remote']> {
    const all = (await this.server.comments(this.projectId)).filter((c) => c.scopeKind === 'cell' && c.fileId && c.cellId)
    const seen = new Set(next.commentsSeen ?? [])
    const byLine = new Map<string, CommentRecord[]>()
    for (const c of all) {
      const id = lineIdOf(c.fileId!, c.cellId!)
      byLine.set(id, [...(byLine.get(id) ?? []), c])
    }
    const out: PushResult['remote'] = []
    for (const [lineId, list] of byLine) {
      const cell = next.cells[lineId]
      if (!cell) continue
      const comments = [...list].sort((a, b) => a.createdAt - b.createdAt).map(commentFromRecord)
      const sigs = Object.fromEntries(comments.map((c) => [c.id, commentSig(c)]))
      const fresh = list.filter((c) => !seen.has(c.commentId) && !c.deletedAt)
      const changed = next.commentsResync || !cell.commentSigs || comments.some((c) => cell.commentSigs?.[c.id] !== undefined && cell.commentSigs[c.id] !== sigs[c.id])
      if (fresh.length === 0 && !changed) continue
      next.cells[lineId] = { ...cell, commentIds: [...new Set([...cell.commentIds, ...comments.map((c) => c.id)])], commentSigs: { ...cell.commentSigs, ...sigs } }
      const newest = fresh[fresh.length - 1] ?? list[list.length - 1]!
      const by = newest.authorLabel ?? newest.authorId
      out.push({ line: { id: lineId, comments } as unknown as Line, by: by === this.server.me ? '' : by })
    }
    next.commentsSeen = all.map((c) => c.commentId)
    next.commentsResync = false
    return out
  }

  /**
   * The translation lane this file's lines sync in, from the server's rows (its id when the rows name one, and its
   * tag): what an export writes, and where an import's translations go. Without a file, any of the project's.
   */
  laneOf(fileId?: string): { id: string | null; tag: string } | undefined {
    for (const c of Object.values(this.state.cells)) if ((!fileId || c.fileId === fileId) && (c.targetLang || c.laneId)) return { id: c.laneId ?? null, tag: c.targetLang }
    return undefined
  }

  async downloadBible(): Promise<Record<string, string>> {
    throw new Error('Other Bibles come from a computer for now.')
  }
}

export { splitLineId }
