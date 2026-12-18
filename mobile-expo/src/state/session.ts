// Who is signed in and everything around the projects: organizations, the projects list, the Inbox, recent places,
// what is kept on the phone, and the one project open now (q199: one file at a time). Lists are kept on the phone
// as last seen, so Home opens at once and still shows something with no signal (weak networks); a refresh replaces
// them when the server answers.

import { HttpServer, HttpSyncTransport } from '../data/httpServer'
import { LiveConnection, socketOpener } from '../data/live'
import { startPolling } from '../sync/poll'
import { localDb, localDbOpening, whenLocalDb, type LocalDb, type ProjectDb } from '../sync/projectDb'
import { canProbe, checkConnection, onReach, setProbeUrl, within } from '../data/net'
import { SampleServer, SAMPLE_PROJECT_ID } from '../data/sampleServer'
import { importLaneOf } from '../data/sourceParse'
import { numbersState, ServerError, type AppServer, type Assignment, type FileSummary, type Invitation, type NewSourceFile, type Notice, type OrgSummary, type Place, type ProjectSummary, type Session } from '../data/server'
import type { KeyValueStorage } from '../data/storage'
import { OUTBOX_KEY, PROJECT_KEY, ProjectStore, SETTINGS_KEY } from '../data/store'
import { OUTBOX_JOURNAL_KEY } from '../data/persistence'
import type { ProjectData } from '../data/types'
import { AUDIO_KEY, AUDIO_OUTBOX_KEY, AUDIO_SETTINGS_KEY, AudioStore, emptyAudio } from '../data/audio'
import { makeSampleAudio } from '../data/sampleAudio'
import { FileMediaCache, filmLabel, playableFilm } from '../data/mediaSetup'
import { SAMPLE_FILM_URL } from '../data/sampleServer'
import { PRETEND_OFFLINE_SWITCH } from './testBuild'
import { MAC_HOST } from '../platform/macHost'
import { SampleAudioTransport } from '../data/transport'

/** What the audio store needs from the phone (native/audio.ts); tests pass nothing. */
export type AudioDeps = { recordingsDir: () => string; deleteFile: (path: string) => void }

export type ServerChoice = { id: 'aquilla' | 'dev' | 'local'; label: string; identity?: string; sync?: string }

/** Where the phone can sign in. The local test server runs on the Mac (MAC_HOST: 10.0.2.2 from the Android emulator, localhost from the iOS simulator). */
export const SERVERS: ServerChoice[] = [
  { id: 'aquilla', label: 'Aquilla', identity: 'https://api.aquilla.app/identity', sync: 'https://api.aquilla.app/sync' },
  { id: 'dev', label: 'Aquilla dev', identity: 'https://api.dev.aquilla.app/identity', sync: 'https://api.dev.aquilla.app/sync' },
  { id: 'local', label: 'Local test server', identity: `http://${MAC_HOST}:9301`, sync: `http://${MAC_HOST}:9302` },
]

/** While offline, the app asks the signed-in server's sync worker (/health) on its own until it answers (net.ts). */
function probeFor(server: AppServer) {
  setProbeUrl(server instanceof HttpServer ? `${server.syncBase}/health` : undefined)
}

/**
 * The server for a choice. The sample is no longer a server anyone can pick (q326, Sam Dec 18: "leave out the sample
 * entirely"); a choice without addresses still makes the on-phone sample, which only the tests use (their fixture),
 * and it stands in while signed out.
 */
export function makeServer(choice: { identity?: string; sync?: string; label?: string }): AppServer {
  if (!choice.identity || !choice.sync) return new SampleServer()
  return new HttpServer(choice.identity, choice.sync, choice.label ?? 'Aquilla')
}

/** A recent place: a chapter someone had open (Home's "Pick up where you left off", q199). */
export type Recent = Place & { fileId: string; chapterId: string; title: string; projectName: string; at: number; validated?: number; total?: number
  /** One letter per line for the pick-up bar: v validated, t translated, a AI draft, e empty (first 80 lines). */
  marks?: string }

export type HomeShow = 'org' | 'all' | 'shared'
export type Prefs = {
  homeShow: HomeShow
  homeSort: 'recent' | 'updated' | 'name' | 'progress'
  theme: 'system' | 'light' | 'dark'
  textSize: number
  lowMemory: boolean
  notifyEmail: boolean
  audioLoad: 'tap' | 'around' | 'all'
  saveMobileData: boolean
  /**
   * Preferences → Match interface (q325): the Bible text in the interface's sans (Geist) instead of Literata, like
   * Claude's Response font. Off by default. Kept on this phone. It replaced "Use phone's font" (systemFont), which
   * set everything in the phone's own fonts; that meant something else, so its saved value is dropped, not carried.
   */
  matchInterface?: boolean
  /** Organizations whose Getting started card was closed with its ×. */
  hiddenGettingStarted?: string[]
}

const defaultPrefs: Prefs = { homeShow: 'org', homeSort: 'recent', theme: 'system', textSize: 1, lowMemory: false, notifyEmail: true, audioLoad: 'around', saveMobileData: true }

type Persisted = {
  session?: Session
  orgId?: string
  orgs: OrgSummary[]
  projects: ProjectSummary[]
  notices: Notice[]
  readNotices: string[]
  deletedNotices: string[]
  assignments: Assignment[]
  invitations: Invitation[]
  recent: Recent[]
  /** Project ids kept on this phone, with who I was when it was downloaded. */
  kept: Record<string, { meId: string; at: number; bytes: number }>
  prefs: Prefs
  listsAt?: number
  /** When the server last answered with the assignments, and with the Inbox (notices and invitations). */
  assignmentsAt?: number
  noticesAt?: number
  /** Set once the markers above were filled in from an older save */
  listMarks?: 1
}

/**
 * Whether a list has come from the server yet (Sam Dec 17: skeletons until it has; never an empty-state sentence
 * like "Nothing is assigned" before the server answered): 'known' once it has, ever, for this account; until then
 * 'loading', or 'offline' / 'failed' with one plain line.
 */
export type ListState = 'known' | 'loading' | 'offline' | 'failed'

/** The failed-load card's line: plain words, never the server's own ("Internal server error"); Retry sits beside it. */
export const LIST_FAILED_LINE = 'Something went wrong on the server.'
const LIST_SLOW_LINE = 'The server didn’t answer in time.'

/** Why the lists didn't load, for that card: a server that never answered, or one that failed; no server detail. */
export function listFailedLine(e: unknown): string {
  return e instanceof ServerError && e.kind === 'failed' && e.status === undefined ? LIST_SLOW_LINE : LIST_FAILED_LINE
}

const KEY = 'aquilla.session.v1'
/** Where "Pretend there is no signal" is kept across a restart (app/state.tsx writes it). */
export const PRETEND_OFFLINE_KEY = 'aquilla.pretendOffline'
/** Recordings in progress (path → where), and ones a killed app left behind, waiting for their project to open. */
const RECORDING_KEY = 'aquilla.recordings.v1'
export type Orphan = { path: string; format: 'wav' | 'compressed'; startedAt: number; sizeBytes: number }
type RecordingNotes = { going: Record<string, { projectId?: string; lineId?: string }>; left: (Orphan & { projectId?: string; lineId?: string })[] }

/** Each project gets its own corner of the phone's storage, so two projects never share an outbox. */
export class ScopedStorage implements KeyValueStorage {
  constructor(
    private readonly inner: KeyValueStorage,
    private readonly prefix: string,
  ) {}
  get(key: string) {
    return this.inner.get(this.prefix + key)
  }
  set(key: string, value: string) {
    this.inner.set(this.prefix + key, value)
  }
  remove(key: string) {
    this.inner.remove(this.prefix + key)
  }
}

export type OpenState =
  | { kind: 'none' }
  | { kind: 'downloading'; projectId: string; done: number; total: number; what: string }
  | { kind: 'failed'; projectId: string; message: string; isOffline: boolean }
  | { kind: 'open'; projectId: string }

export class SessionStore {
  /** How long opening a project (its record and file list) may take before the page says so and offers Try again. */
  static OPEN_LIMIT_MS = 60_000
  private p: Persisted
  private listeners = new Set<() => void>()
  private revision = 0
  server: AppServer
  /** False while the last request found no server. */
  isOnline = true
  /** "Pretend there is no signal" (You → Testing, Preferences → Data). Only test builds can turn it on. */
  pretendOffline = false
  /** Whether this build shows the pretend switches (app/testBuild.ts); tests turn it on. */
  pretendAllowed = PRETEND_OFFLINE_SWITCH
  /** The connection came back while the lists were already being read: read them again when that round ends. */
  private refreshAgain = false
  isRefreshing = false
  /** Why the lists last failed to load, in plain words (the session ended, or the server failed); cleared when they load. */
  listError: string | undefined
  progress: Record<string, FileSummary[]> = {}
  private progressFailed = new Set<string>()
  open: OpenState = { kind: 'none' }
  project: ProjectStore | undefined
  /** The open project's takes and their uploads (data/audio.ts); made with the project, in its corner of storage. */
  audio: AudioStore | undefined
  /** The open project's files' film and tracks (data/mediaSetup.ts), when the server has them. */
  media: FileMediaCache | undefined
  private projectUnsub: (() => void) | undefined
  /** The open project's poll under Live (sync/poll.ts): every 2 min with the socket open, 30 s without. */
  private stopPolling: (() => void) | undefined
  /** The open project's Live socket (data/live.ts); none for the sample or without a socket on this platform. */
  live: LiveConnection | undefined
  /** In the background the socket is closed (and opens again on coming back). */
  private inBackground = false

  constructor(
    private readonly storage: KeyValueStorage,
    private readonly audioDeps: AudioDeps = { recordingsDir: () => '', deleteFile: () => {} },
  ) {
    let saved: Partial<Persisted> = {}
    try {
      const raw = storage.get(KEY)
      if (raw) saved = JSON.parse(raw) as Partial<Persisted>
    } catch {
      saved = {}
    }
    this.p = {
      orgs: [],
      projects: [],
      notices: [],
      readNotices: [],
      deletedNotices: [],
      assignments: [],
      invitations: [],
      recent: [],
      kept: {},
      ...saved,
      prefs: { ...defaultPrefs, ...saved.prefs },
    }
    // Saved by a build before these existed: the lists it kept came with the rest (once; later saves keep their own)
    if (this.p.listMarks === undefined) {
      if (this.p.listsAt !== undefined) {
        this.p.assignmentsAt ??= this.p.listsAt
        this.p.noticesAt ??= this.p.listsAt
      }
      this.p.listMarks = 1
    }
    // "Use phone's font" is gone (q325): its saved value meant the phone's own fonts, not Match interface
    if ('systemFont' in this.p.prefs) {
      delete (this.p.prefs as Prefs & { systemFont?: boolean }).systemFont
      this.save()
    }
    // The sample was a server people could pick until Dec 18 (q326): anyone still on it starts signed out, and
    // Sign in opens on Aquilla (platform/testBuild.ts forgets an admin's choice of it). Their lists were the made-up
    // organization's; the next sign-in, a different account, replaces them.
    if (this.p.session?.server === 'sample') {
      this.p.session = undefined
      this.save()
    }
    const s = this.p.session
    this.server = s ? makeServer({ identity: s.server, sync: s.syncBase }) : new SampleServer()
    if (s) this.server.resume(s)
    probeFor(this.server)
    onReach((ok) => {
      if (ok !== this.isOnline) {
        this.isOnline = ok
        this.live?.setAllowed(this.canReach)
        this.emit()
        // Back online: Home's lists ("Lists as of 19 min ago") are read again now, not on the next tab change
        if (ok && this.p.session && !this.pretendOffline) {
          if (this.isRefreshing) this.refreshAgain = true
          else void this.refresh()
        }
      }
    })
  }

  // ---------------------------------------------------------------- subscription

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
  getRevision = () => this.revision
  private emit() {
    this.revision += 1
    for (const l of this.listeners) l()
  }
  /** The server renewed the sign-in (refresh): keep the new token, so the next start doesn't use the old one. */
  private keepToken() {
    const token = (this.server as { currentToken?: string }).currentToken
    if (this.p.session && token && token !== this.p.session.token) {
      this.p.session = { ...this.p.session, token }
      this.save()
    }
  }

  private save() {
    this.storage.set(KEY, JSON.stringify(this.p))
  }

  // ---------------------------------------------------------------- reading

  get session() {
    return this.p.session
  }
  /** The server ended the session (the sign-in page says so; nothing on the phone is lost). */
  get sessionEnded() {
    return this.listError?.startsWith('Your session') ?? false
  }

  get isSignedIn() {
    return !!this.p.session
  }
  get me() {
    return this.p.session?.account
  }
  get prefs() {
    return this.p.prefs
  }
  get orgs() {
    return this.p.orgs
  }
  get org(): OrgSummary | undefined {
    return this.p.orgs.find((o) => o.id === this.p.orgId) ?? this.p.orgs.find((o) => !o.personal) ?? this.p.orgs[0]
  }
  get projects() {
    const only = this.p.session?.onlyProjectId
    return only ? this.p.projects.filter((p) => p.id === only) : this.p.projects
  }
  projectById(id: string) {
    return this.p.projects.find((p) => p.id === id)
  }
  orgProjects(orgId = this.org?.id) {
    return this.projects.filter((p) => p.orgId === orgId && !p.archived)
  }
  filesOf(projectId: string): FileSummary[] {
    return this.progress[projectId] ?? this.projectById(projectId)?.files ?? []
  }
  get notices() {
    return this.p.notices.filter((n) => !this.p.deletedNotices.includes(n.id)).map((n) => ({ ...n, read: n.read || this.p.readNotices.includes(n.id) }))
  }
  get unreadCount() {
    return this.notices.filter((n) => !n.read).length
  }
  get assignments() {
    return this.p.assignments
  }
  get invitations() {
    return this.p.invitations
  }
  get recent() {
    return this.p.recent
  }
  isKept(projectId: string) {
    return projectId in this.p.kept
  }
  get kept() {
    return this.p.kept
  }
  get listsAt() {
    return this.p.listsAt
  }
  /**
   * A round of reading the lists has ended since the app opened with the server reachable (answered or not). A round
   * cut short by no connection doesn't count: coming back online then asks again with skeletons, not "didn't load"
   * (phone-round2 q308: Projects stood blank for 90 s after airplane mode).
   */
  private refreshedOnce = false
  /** Bumped when another person signs in, so a round started for the last one doesn't write into theirs. */
  private sessionGen = 0
  /** Known once the server has answered (ever, for this account); offline, or failed once a round ended without it. */
  private listStateOf(at: number | undefined): ListState {
    if (at !== undefined) return 'known'
    if (!this.canReach) return 'offline'
    // Once a round has ended without it, later rounds (the timer, coming back online) keep saying so instead of
    // flickering back to skeletons every time; a pull-to-refresh shows its own spinner
    return this.refreshedOnce ? 'failed' : 'loading'
  }
  /** Organizations and projects (Home's header and project cards, the organization page). */
  get listsState(): ListState {
    return this.listStateOf(this.p.listsAt)
  }
  /** Assigned to you. */
  get assignmentsState(): ListState {
    return this.listStateOf(this.p.assignmentsAt)
  }
  /** The Inbox: notices and invitations. */
  get noticesState(): ListState {
    return this.listStateOf(this.p.noticesAt)
  }
  /** Online as far as the phone can tell, and not pretending otherwise. */
  get canReach() {
    return this.isOnline && !this.pretendOffline
  }

  // ---------------------------------------------------------------- signing in and out

  async signIn(choice: ServerChoice, username: string, password: string) {
    const server = makeServer({ identity: choice.identity, sync: choice.sync, label: choice.label })
    const session = await server.signIn(username, password)
    this.startSession(server, session)
  }

  /** Sends a new source file to the server, then reads the project again so it shows. */
  async importSource(projectId: string, file: NewSourceFile) {
    if (!this.canReach) throw new ServerError('Importing source text needs a connection.', 'offline')
    this.project?.flush()
    const r = await this.server.importSource(projectId, file, this.storage)
    await this.refresh()
    // The phone's copy doesn't know the new file: read the project again (only when nothing waits to send; else
    // the file shows after Keep on this phone is turned off and on, and the caller says so)
    const again = this.removeKept(projectId).ok
    if (again) await this.openProject(projectId)
    return { ...r, shown: again }
  }

  /**
   * Sends new source files read by the website's importers (a multi-book file or a Paratext project makes several),
   * one after another, then reads the project again once so they show. A file already sent stays if a later one fails
   * (the error says how many went), and trying again resends only into the same files.
   */
  async importFiles(projectId: string, files: import('../data/sourceParse').ImportFile[], onProgress?: (done: number, total: number) => void) {
    if (!this.canReach) throw new ServerError('Importing source text needs a connection.', 'offline')
    this.project?.flush()
    const made: { fileId: string; count: number; translations?: number }[] = []
    // A bilingual file's translations go in the project's translation lane, as the website commits them in the open one
    const lane = files.some((f) => f.translations?.length) ? await this.importLane(projectId) : {}
    try {
      for (const f of files) {
        onProgress?.(made.length, files.length)
        made.push(await this.server.importFile(projectId, f, this.storage, lane))
      }
    } catch (e) {
      if (made.length) {
        await this.refresh().catch(() => undefined)
        const msg = e instanceof Error ? e.message : 'The connection dropped.'
        // `sent`: how many of the list are in, so trying again sends only the rest (never a second copy)
        throw Object.assign(new ServerError(`${made.length} of ${files.length} files came in; the rest didn’t (${msg}). Try again to send the rest.`, e instanceof ServerError ? e.kind : 'failed'), { sent: made.length })
      }
      throw e
    }
    onProgress?.(files.length, files.length)
    await this.refresh()
    const again = this.removeKept(projectId).ok
    if (again) await this.openProject(projectId)
    const offered = files.reduce((n, f) => n + (f.translations?.length ?? 0), 0)
    const translations = made.reduce((n, f) => n + (f.translations ?? 0), 0)
    return { files: made, count: made.reduce((n, f) => n + f.count, 0), shown: again, translations, translationsLeft: offered - translations }
  }

  /**
   * Where an import's translations go: the project's one translation lane, or the default lane when it has none; with
   * several, the lane this phone works in for the project. Unknown (several and not opened here): left out, and the
   * import says so (`translations: false`).
   */
  private async importLane(projectId: string): Promise<{ laneId?: string; translations?: boolean }> {
    const open = this.project?.project.id === projectId ? this.project.laneOf() : undefined
    let targets: { id: string }[]
    try {
      targets = (await this.server.manage.lanes(projectId)).filter((l) => l.role === 'target')
    } catch {
      return open?.id ? { laneId: open.id } : { translations: false }
    }
    return importLaneOf(targets, open?.id ?? undefined)
  }

  /**
   * Shares another project's source into this one, kept up to date (the website's "From another project"). Then reads
   * the project again so the new files show. `filesIn` false: the link is saved but its files haven't arrived
   * (bringLinkedFiles tries again).
   */
  async linkSource(projectId: string, sourceProjectId: string) {
    if (!this.canReach) throw new ServerError('Sharing a source needs a connection.', 'offline')
    if (!this.server.linkSource) throw new ServerError('The sample can’t share sources. Sign in to a server.', 'refused', 403)
    this.project?.flush()
    const r = await this.server.linkSource(projectId, sourceProjectId)
    return { ...r, shown: r.filesIn ? await this.readAgain(projectId) : false }
  }

  /** Brings a linked source's files in again, when they didn't arrive with the link. */
  async bringLinkedFiles(projectId: string) {
    if (!this.canReach || !this.server.syncLink) return { filesIn: false, shown: false }
    const filesIn = await this.server.syncLink(projectId)
    return { filesIn, shown: filesIn ? await this.readAgain(projectId) : false }
  }

  /** After the server gained files: the project list again, and this project read again when nothing waits to send. */
  private async readAgain(projectId: string) {
    await this.refresh()
    const again = this.removeKept(projectId).ok
    if (again) await this.openProject(projectId)
    return again
  }

  /** Accepts an invitation link for the signed-in person; the project then shows on Home. */
  async acceptInvite(token: string) {
    if (!this.canReach) throw new ServerError('Opening an invitation needs a connection.', 'offline')
    await this.server.acceptInvite(token)
    this.p.invitations = this.p.invitations.filter((i) => i.id !== token)
    this.save()
    await this.refresh()
  }

  async redeemPin(choice: ServerChoice, linkToken: string, pin: string) {
    const server = makeServer({ identity: choice.identity, sync: choice.sync, label: choice.label })
    const session = await server.redeemPin(linkToken, pin)
    this.startSession(server, session)
    return session.onlyProjectId
  }

  private startSession(server: AppServer, session: Session) {
    const sameAccount = this.p.session?.account.username === session.account.username && this.p.session?.server === session.server
    this.server = server
    probeFor(server)
    this.p.session = session
    if (!sameAccount) {
      // Another person on this phone: their lists, not the last person's
      this.closeProject()
      this.p = { ...this.p, orgs: [], projects: [], notices: [], readNotices: [], deletedNotices: [], assignments: [], invitations: [], recent: [], kept: {}, orgId: undefined, listsAt: undefined, assignmentsAt: undefined, noticesAt: undefined }
      this.refreshedOnce = false
      this.sessionGen++
    }
    // A round still running belongs to the last sign-in: ask again once it ends
    if (this.isRefreshing) this.refreshAgain = true
    this.save()
    this.emit()
    void this.refresh()
  }

  /** Signing out keeps unsent changes on the phone (they send when the same person signs back in). */
  async signOut() {
    this.project?.flush()
    this.closeProject()
    const server = this.server
    this.p.session = undefined
    this.save()
    this.emit()
    await server.signOut()
  }

  // ---------------------------------------------------------------- lists

  /**
   * q307: this phone changed an organization's picture (a URL, or null for its letters again). Shown at once, not
   * after a refresh that may be skipped because one is already running; then the lists are read again.
   */
  setOrgImage(orgId: string, imageUrl: string | null) {
    this.p.orgs = this.p.orgs.map((o) => (o.id === orgId ? { ...o, imageUrl } : o))
    this.save()
    this.emit()
    if (this.isRefreshing) this.refreshAgain = true
    else if (this.canReach) void this.refresh()
  }

  async refresh(): Promise<void> {
    if (!this.p.session || this.isRefreshing) return
    if (this.pretendOffline) {
      this.emit()
      return
    }
    this.isRefreshing = true
    this.emit()
    const gen = this.sessionGen
    let cutOff = false
    try {
      await this.server.refresh()
      this.keepToken()
      const [orgs, projects] = await Promise.all([this.server.listOrgs(), this.server.listProjects()])
      if (gen !== this.sessionGen) return
      this.p.orgs = orgs
      this.p.projects = projects
      if (!orgs.some((o) => o.id === this.p.orgId)) this.p.orgId = (orgs.find((o) => !o.personal) ?? orgs[0])?.id
      this.p.listsAt = Date.now()
      this.listError = undefined
      this.save()
      this.emit()
      // The rest can trail behind: none of it holds Home up
      let inboxOk = true
      let assignedOk = true
      const [notices, assignments, invitations] = await Promise.all([
        this.server.notices().catch(() => ((inboxOk = false), this.p.notices)),
        this.server.assignments().catch(() => ((assignedOk = false), this.p.assignments)),
        this.server.invitations().catch(() => ((inboxOk = false), this.p.invitations)),
      ])
      if (gen !== this.sessionGen) return
      this.p.notices = notices
      this.p.assignments = assignments
      this.p.invitations = invitations
      if (assignedOk) this.p.assignmentsAt = Date.now()
      if (inboxOk) this.p.noticesAt = Date.now()
      this.save()
      for (const p of this.orgProjects().slice(0, 12)) void this.loadProgress(p.id)
    } catch (e) {
      if (gen !== this.sessionGen) return
      if (e instanceof ServerError && e.kind === 'auth') {
        this.listError = 'Your session ended. Sign in again; nothing on this phone is lost.'
      } else if (e instanceof ServerError && e.kind === 'offline') {
        // No connection is not a failed load: the offline lines say it, and the last real failure (if any) stays
        cutOff = true
      } else {
        this.listError = listFailedLine(e)
      }
    } finally {
      this.isRefreshing = false
      if (gen === this.sessionGen && !cutOff) this.refreshedOnce = true
      this.emit()
      if (this.refreshAgain) {
        this.refreshAgain = false
        if (this.canReach) void this.refresh()
      }
    }
  }

  async loadProgress(projectId: string) {
    // A retry shows the skeleton again rather than the old "didn't load"
    if (this.progressFailed.delete(projectId)) this.emit()
    try {
      this.progress[projectId] = await this.server.projectFiles(projectId)
      this.progressFailed.delete(projectId)
      this.emit()
    } catch {
      // Keeps the last numbers; with none, the bars say so instead of staying a skeleton
      if (!this.progress[projectId]) {
        this.progressFailed.add(projectId)
        this.emit()
      }
    }
  }

  /**
   * Whether a project's progress numbers are known (q308): 'known' once the sync worker has answered with each file's
   * counts (or the server's list carries them, as the sample's does); 'loading' until then; 'failed' when asking
   * didn't work and there are no numbers. Bars show a skeleton while 'loading', never a made-up 0%.
   */
  numbersOf(projectId: string): 'known' | 'loading' | 'failed' {
    return numbersState(this.filesOf(projectId), this.progressFailed.has(projectId))
  }

  setOrg(orgId: string) {
    this.p.orgId = orgId
    this.p.prefs.homeShow = 'org'
    this.save()
    this.emit()
    for (const p of this.orgProjects().slice(0, 12)) if (!this.progress[p.id]) void this.loadProgress(p.id)
  }

  setPrefs(patch: Partial<Prefs>) {
    this.p.prefs = { ...this.p.prefs, ...patch }
    this.save()
    this.emit()
  }

  markNotice(id: string, read: boolean) {
    this.p.readNotices = read ? [...new Set([...this.p.readNotices, id])] : this.p.readNotices.filter((x) => x !== id)
    this.save()
    this.emit()
  }
  markAllRead() {
    const before = this.p.readNotices
    this.p.readNotices = [...new Set([...before, ...this.p.notices.map((n) => n.id)])]
    this.save()
    this.emit()
    return () => {
      this.p.readNotices = before
      this.save()
      this.emit()
    }
  }
  deleteNotices(ids: string[]) {
    const before = this.p.deletedNotices
    this.p.deletedNotices = [...new Set([...before, ...ids])]
    this.save()
    this.emit()
    return () => {
      this.p.deletedNotices = before
      this.save()
      this.emit()
    }
  }

  setPretendOffline(on: boolean) {
    // A build for other people has no such switch: nothing turns it on there
    if (on && !this.pretendAllowed) return
    this.pretendOffline = on
    const t = this.project?.transportRef as { setOnline?: (v: boolean) => void } | undefined
    t?.setOnline?.(!on)
    this.live?.setAllowed(this.canReach)
    this.emit()
    if (!on) void this.refresh()
  }

  /**
   * At start: "Pretend there is no signal" lasts across a restart in a test build, so waiting edits stay waiting
   * until it is switched off. A build without the switch drops a stored "on" (an older build's), whatever it says.
   */
  restorePretendOffline() {
    if (!this.pretendAllowed) {
      this.storage.remove(PRETEND_OFFLINE_KEY)
      return
    }
    if (this.storage.get(PRETEND_OFFLINE_KEY) === '1') this.setPretendOffline(true)
  }

  // ---------------------------------------------------------------- the open project

  /** This person's copy of a project in the phone's LiveStore (the same corner as projectStorage). */
  private projectDb(projectId: string, local: LocalDb | undefined): ProjectDb | undefined {
    return local?.forProject(this.p.session?.account.username ?? '', projectId)
  }

  private projectStorage(projectId: string) {
    return new ScopedStorage(this.storage, `p:${this.p.session?.account.username ?? ''}:${projectId}:`)
  }

  /** The sample project was kept under unscoped keys before projects had their own corner: move it once. */
  private adoptLegacySample(scoped: KeyValueStorage) {
    if (scoped.get(PROJECT_KEY) !== undefined) return
    for (const k of [PROJECT_KEY, OUTBOX_KEY, SETTINGS_KEY, AUDIO_KEY, AUDIO_OUTBOX_KEY, AUDIO_SETTINGS_KEY]) {
      const v = this.storage.get(k)
      if (v !== undefined) {
        scoped.set(k, v)
        this.storage.remove(k)
      }
    }
  }

  /**
   * Opens a project: the copy on the phone when there is one (no network needed), else downloads it. Resolves to
   * the store, or undefined with `open` saying why not.
   */
  /** Each open gets a ticket; an open whose ticket is no longer the latest stops at its next step (review, Dec 14). */
  private openTicket = 0
  /** The open on the way, reused by a second open of the same project (no second store, no second download). */
  private opening: { projectId: string; promise: Promise<ProjectStore | undefined> } | undefined
  /** How long to wait for LiveStore when the project's only copy on the phone is in it. */
  static LOCAL_COPY_WAIT_MS = 60_000

  openProject(projectId: string): Promise<ProjectStore | undefined> {
    // Signed out (Log out while a page that opens projects was still on screen): nothing opens
    if (!this.p.session) return Promise.resolve(undefined)
    if (this.open.kind === 'open' && this.open.projectId === projectId && this.project) return Promise.resolve(this.project)
    if (this.opening?.projectId === projectId) return this.opening.promise
    const ticket = ++this.openTicket
    const promise = this.openWork(projectId, ticket).finally(() => {
      if (this.opening?.promise === promise) this.opening = undefined
    })
    this.opening = { projectId, promise }
    return promise
  }

  private async openWork(projectId: string, ticket: number): Promise<ProjectStore | undefined> {
    // Another open (or a close) came after this one: it stops here, touching nothing
    const stale = () => ticket !== this.openTicket
    this.teardownProject()
    const storage = this.projectStorage(projectId)
    if (this.server.kind === 'sample' && projectId === SAMPLE_PROJECT_ID) this.adoptLegacySample(storage)
    // The phone's LiveStore (sync/projectDb.ts), when it opened; else the project stays on key-value storage
    let local = await whenLocalDb()
    if (stale()) return undefined
    const kept = this.p.kept[projectId]
    if (!local && localDbOpening() && kept && storage.get(PROJECT_KEY) === undefined) {
      // The copy on this phone is in LiveStore, which is still opening: wait for it rather than call it missing
      this.open = { kind: 'downloading', projectId, done: 0, total: 1, what: 'Opening the copy on this phone' }
      this.emit()
      local = await whenLocalDb(SessionStore.LOCAL_COPY_WAIT_MS)
      if (stale()) return undefined
    }
    const db = this.projectDb(projectId, local)
    // Which storage this project opens from (to check on a phone that LiveStore, not the fallback, holds it)
    console.log(
      `[sync] open ${projectId}: ${db ? (db.hasProject() ? `LiveStore copy (${db.outboxCount()} waiting)` : 'LiveStore, no copy yet') : 'MMKV (LiveStore not open)'}` +
        (storage.get(PROJECT_KEY) !== undefined ? ', MMKV copy present (moves in once)' : ''),
    )
    let data: ProjectData | undefined
    let meId = kept?.meId ?? this.p.session?.account.username ?? ''
    if (!kept || (storage.get(PROJECT_KEY) === undefined && !db?.hasProject())) {
      if (!this.canReach) {
        this.open = { kind: 'failed', projectId, message: 'This project isn’t on this phone yet. It opens when you’re back online.', isOffline: true }
        this.emit()
        return undefined
      }
      this.open = { kind: 'downloading', projectId, done: 0, total: 1, what: '' }
      this.emit()
      try {
        // The record and the file list only (each file's lines come after, loadAllFiles below), under one time
        // limit: the page never waits on a server that doesn't answer
        const d = await within(
          this.server.downloadProject(
            projectId,
            (pr) => {
              if (stale() || this.open.kind !== 'downloading' || this.open.projectId !== projectId) return
              this.open = { kind: 'downloading', projectId, done: pr.done, total: pr.total, what: pr.what }
              this.emit()
            },
            storage,
          ),
          SessionStore.OPEN_LIMIT_MS,
        )
        if (stale()) return undefined
        data = d.data
        meId = d.meId
      } catch (e) {
        if (stale() || this.open.kind !== 'downloading' || this.open.projectId !== projectId) return undefined
        const offline = (e instanceof ServerError && e.kind === 'offline') || !this.canReach
        const late = !(e instanceof ServerError) && e instanceof Error && e.message === 'No answer in time'
        this.open = {
          kind: 'failed',
          projectId,
          message: offline
            ? 'The connection dropped while opening this project. Try again when you have signal.'
            : late || (e instanceof ServerError && e.kind === 'failed')
              ? 'The server didn’t send this project’s file list in time. Try again.'
              : e instanceof Error && e.message
                ? `This project didn’t open: ${e.message}`
                : 'This project didn’t open. Try again.',
          isOffline: offline,
        }
        this.emit()
        return undefined
      }
    }
    if (stale()) return undefined
    // Right before the new one goes in: nothing else may still be open
    this.teardownProject()
    const placeholder: ProjectData = data ?? { id: projectId, name: this.projectById(projectId)?.name ?? '', people: [], files: {}, chapters: {}, lines: {}, otherBibles: [] }
    const transport = this.server.transportFor(projectId, placeholder, storage, db)
    const store = new ProjectStore(placeholder, meId, transport, storage, undefined, db)
    store.transportRef = transport
    if (this.pretendOffline) (transport as { setOnline?: (v: boolean) => void }).setOnline?.(false)
    // Opening a project keeps it: the website's offline copy works the same way (Keep on this phone can remove it)
    // Roughly what the copy takes (LiveStore's SQLite holds about what the key-value copy did)
    const bytes = db ? Object.values(store.project.lines).reduce((n, l) => n + (l.source.length + l.target.length) * 2 + 400, 0) : (storage.get(PROJECT_KEY)?.length ?? 0) * 2
    this.p.kept[projectId] = { meId, at: Date.now(), bytes }
    this.save()
    // Its audio: the sample has made-up takes; a real project starts empty and reads the server's (audioTransportFor)
    const audioTransport = this.server.audioTransportFor?.(projectId, transport, storage) ?? new SampleAudioTransport(transport)
    const initialAudio = this.server.kind === 'sample' && projectId === SAMPLE_PROJECT_ID ? makeSampleAudio(this.audioDeps.recordingsDir()) : emptyAudio()
    const media = this.server.media ? new FileMediaCache(this.server.media, projectId) : undefined
    this.media = media
    const server = this.server
    const audio = new AudioStore(initialAudio, meId, () => store.me.role, audioTransport, storage, {
      deleteFile: this.audioDeps.deleteFile,
      // The film the file has on the server (linked or changed on the phone or a computer); the sample's own demo
      // film, and a file whose set-up isn't read yet, use the audio data's
      film: (chapterId) => {
        const fileId = store.project.chapters[chapterId]?.fileId
        const m = fileId ? media?.peek(fileId) : undefined
        if (!fileId || !m || m.film === SAMPLE_FILM_URL) return undefined
        if (!m.film) return null
        const url = playableFilm(m.film, { syncBase: (server as { syncBase?: string }).syncBase ?? '', projectId, fileId, token: (server as { cachedSyncToken?: (p: string, f: string) => string | undefined }).cachedSyncToken?.(projectId, fileId) })
        return url ? { name: filmLabel(m.film), url, thumbEvery: 0, thumbCount: 0, durationSec: 0, sizeBytes: 0 } : null
      },
      // A timed file's lines carry their own times (Edit timestamps moves them); the media views read them from here
      span: (lineId) => {
        const l = store.line(lineId)
        return l?.startMs !== undefined && l.endMs !== undefined ? [l.startMs / 1000, l.endMs / 1000] : undefined
      },
    })
    this.audio = audio
    this.recovered = this.adoptOrphans(projectId, audio)
    this.project = store
    this.open = { kind: 'open', projectId }
    this.projectUnsub = store.subscribe(() => this.emit())
    // Others' changes: Live tells the phone the moment someone changes a line (data/live.ts); asking every 30 s still
    // runs underneath (cheap: an unchanged file answers with nothing), every 2 minutes while the socket is open
    this.stopPolling = startPolling({
      socketOpen: () => !!this.live?.isOpen,
      online: () => transport.isOnline,
      run: () => {
        void store.syncNow()
        void audio.pull()
        void this.refreshRules(projectId, store, audio)
      },
    })
    this.startLive(projectId, store, audio, transport)
    void store.syncNow().then(() => audio.pull())
    void this.refreshRules(projectId, store, audio)
    // Each file's lines, one at a time, while the list is already on screen (a tapped file goes first)
    void store.loadAllFiles()
    this.emit()
    return store
  }

  /**
   * A real refresh (pull to refresh, Sync now): asks the server whether it answers right now, then sends everything
   * waiting on this phone (text and recordings), reads every change since the last pull for the open project (its
   * lines, comments, takes and rules) and the project lists. There is no socket to reconnect: the phone asks on each
   * round (httpServer.ts), so a fresh round is the reconnect. Resolves when all of that has finished, with the
   * failure if there was one; nothing here stops on a timer.
   */
  async refreshNow(): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.pretendOffline) return { ok: false, reason: '“Pretend to be offline” is on. Turn it off to refresh.' }
    if (canProbe() && !(await checkConnection())) {
      this.emit()
      return { ok: false, reason: 'No connection: the server didn’t answer. Your work is saved on this phone and sends when it’s back.' }
    }
    const store = this.project
    const audio = this.audio
    const projectId = this.open.kind === 'open' ? this.open.projectId : undefined
    const [text, audioFailure] = await Promise.all([
      store ? store.refreshNow() : Promise.resolve({ ok: true as const }),
      audio ? this.syncAudio(audio) : Promise.resolve(undefined),
      store && audio && projectId ? this.refreshRules(projectId, store, audio) : Promise.resolve(),
      this.p.session ? this.refreshLists() : Promise.resolve(),
    ])
    this.emit()
    if (!text.ok) return text
    if (audioFailure) return { ok: false, reason: `Recordings didn’t send: ${audioFailure}` }
    if (this.listError) return { ok: false, reason: this.listError }
    return { ok: true }
  }

  /**
   * The recordings' part of a refresh: waits for an upload round already on the way (sync() skips while one runs),
   * runs a fresh one, reads others' takes, and returns what went wrong, if anything.
   */
  private async syncAudio(audio: AudioStore): Promise<string | undefined> {
    while (audio.status.sending) await new Promise<void>((resolve) => { const off = audio.subscribe(() => { if (!audio.status.sending) { off(); resolve() } }) })
    await audio.sync()
    await audio.pull()
    return audio.status.failure
  }

  /** The lists' refresh, waiting for one already on the way instead of skipping it. */
  private async refreshLists() {
    while (this.isRefreshing) await new Promise<void>((resolve) => { const off = this.subscribe(() => { if (!this.isRefreshing) { off(); resolve() } }) })
    await this.refresh()
  }

  /**
   * My role and the project's rules as the server has them now (opened, and with each pull): a role or a floor changed
   * on a computer greys or opens actions here without downloading the project again. Offline, the last ones stay.
   */
  async refreshRules(projectId: string, store: ProjectStore, audio: AudioStore) {
    if (!this.server.projectRules || !this.canReach) return
    try {
      const rules = await this.server.projectRules(projectId)
      if (this.project !== store) return
      store.setRules({ role: rules.role, policy: rules.policy })
      audio.setPolicy(rules.audio)
    } catch {
      // The last rules stay until the next round
    }
  }

  private notes(): RecordingNotes {
    try {
      return { going: {}, left: [], ...(JSON.parse(this.storage.get(RECORDING_KEY) ?? '{}') as Partial<RecordingNotes>) }
    } catch {
      return { going: {}, left: [] }
    }
  }

  /** The recorder started a file: remember which project and line it is for, in case the app is killed. */
  recordingStarted(path: string, lineId?: string) {
    const n = this.notes()
    n.going[path] = { projectId: this.open.kind === 'open' ? this.open.projectId : undefined, lineId }
    this.storage.set(RECORDING_KEY, JSON.stringify(n))
  }

  /** The recording finished (kept or thrown away) the normal way. */
  recordingEnded(path: string) {
    const n = this.notes()
    delete n.going[path]
    this.storage.set(RECORDING_KEY, JSON.stringify(n))
  }

  /**
   * At launch: takes the recordings a killed app left behind from the native recorder (each one once), with where
   * they were for; each comes back in its project when that opens (adoptOrphans).
   */
  collectOrphans(next: () => Orphan | undefined, clear: () => void) {
    const n = this.notes()
    for (let i = 0, o = next(); o && i < 10; i++, o = next()) {
      if (!n.left.some((x) => x.path === o!.path)) n.left.push({ ...o, ...n.going[o.path] })
      delete n.going[o.path]
      clear()
    }
    this.storage.set(RECORDING_KEY, JSON.stringify(n))
  }

  /** Recordings left behind for this project (or for no known project) come back in it. Resolves to how many. */
  private adoptOrphans(projectId: string, audio: AudioStore): number {
    const n = this.notes()
    const mine = n.left.filter((o) => !o.projectId || o.projectId === projectId)
    if (mine.length === 0) return 0
    for (const o of mine) audio.recover({ ...o, lineId: o.projectId === projectId ? o.lineId : undefined })
    n.left = n.left.filter((o) => !mine.includes(o))
    this.storage.set(RECORDING_KEY, JSON.stringify(n))
    return mine.length
  }

  static LIVE_POLL_MS = 120_000

  private startLive(projectId: string, store: ProjectStore, audio: AudioStore, transport: unknown) {
    const server = this.server
    if (!(server instanceof HttpServer) || !(transport instanceof HttpSyncTransport) || !socketOpener()) return
    const TOKEN_FILE = '__offline_download__'
    const live: LiveConnection = new LiveConnection({
      syncBase: server.syncBase,
      projectId,
      username: server.me,
      token: () => server.syncToken(projectId, TOKEN_FILE),
      freshToken: () => {
        server.forgetSyncToken(projectId, TOKEN_FILE)
        return server.syncToken(projectId, TOKEN_FILE)
      },
      isMine: (id) => transport.sentByMe(id),
      pull: (files, withAudio) => {
        if (files.length > 0) void store.pullFiles(files)
        if (withAudio) void audio.pull()
      },
      syncNow: () => {
        void store.syncNow().then(() => audio.pull())
      },
      // Someone else's edit or validation arrives with the cell's rows: it shows at once, no read
      applyRows: (fileId, rows, by) => store.applyLive(fileId, rows, by),
      onChange: () => {
        if (this.live !== live) return
        store.setOthersEditing(live.editing())
        this.emit()
      },
    })
    this.live = live
    // The editor's hold on its line ("dev is editing") goes through this socket (ProjectStore.beginEdit)
    store.attachLive(live)
    live.setAllowed(this.canReach)
    if (!this.inBackground) live.start()
  }

  /** The app went to the background (true) or came back to the front: the Live socket closes and opens with it. */
  setInBackground(on: boolean) {
    if (on === this.inBackground) return
    this.inBackground = on
    if (on) this.live?.stop()
    else this.live?.start()
  }

  /**
   * The Live chip: "Live" only while the socket is open; the sample has no server to be live with. With no project
   * open (still downloading, or it didn't open) there is no socket to wait for: "Online", not a "Connecting…" that
   * never ends (Sam saw "Connecting… · Synced" on a project stuck downloading, Dec 15).
   */
  get liveState(): 'live' | 'connecting' | 'online' | 'offline' {
    if (!this.canReach) return 'offline'
    if (this.server.kind === 'sample' || !socketOpener()) return 'live'
    if (!this.live) return 'online'
    return this.live.isOpen ? 'live' : 'connecting'
  }

  /** How many recordings came back when the open project opened (the app says so once). */
  recovered = 0

  /** Closes the open project, and stops any open still on the way. */
  closeProject() {
    this.openTicket++
    this.opening = undefined
    this.teardownProject()
  }

  private teardownProject() {
    // Its stores stop hearing the network and never write again: a closed copy can't sync stale changes or land over
    // the storage of the project opened next (or the same one opened again)
    this.project?.dispose()
    this.audio?.dispose()
    this.projectUnsub?.()
    this.projectUnsub = undefined
    this.stopPolling?.()
    this.stopPolling = undefined
    this.live?.stop()
    this.live = undefined
    this.project = undefined
    this.audio = undefined
    this.media = undefined
    this.open = { kind: 'none' }
  }

  /** Keep on this phone → off: removes the copy (refused while changes still wait to send). */
  removeKept(projectId: string): { ok: boolean; reason?: string } {
    const storage = this.projectStorage(projectId)
    const journal = storage.get(OUTBOX_JOURNAL_KEY)
    const outbox = `${storage.get(OUTBOX_KEY) ?? ''}${journal ?? ''}`
    const audioOutbox = storage.get(AUDIO_OUTBOX_KEY)
    const db = this.projectDb(projectId, localDb())
    // The journal, when there is one, is what waits (LiveStore's rows can lag it)
    if (outbox.includes('"lineId"') || (audioOutbox && audioOutbox.includes('"takeId"')) || (db && journal === undefined && db.outboxCount() > 0)) return { ok: false, reason: 'Some changes here haven’t been sent yet. Remove it once they have.' }
    if (this.open.kind === 'open' && this.open.projectId === projectId) this.closeProject()
    db?.removeCopy()
    for (const k of [PROJECT_KEY, OUTBOX_KEY, OUTBOX_JOURNAL_KEY, SETTINGS_KEY, 'aquilla.serverstate.v1', AUDIO_KEY, AUDIO_OUTBOX_KEY]) storage.remove(k)
    delete this.p.kept[projectId]
    this.save()
    this.emit()
    return { ok: true }
  }

  /** Remembers where I was (Home's "Pick up where you left off" and All recent places). */
  visit(r: Omit<Recent, 'at'>) {
    const at = Date.now()
    this.p.recent = [{ ...r, at }, ...this.p.recent.filter((x) => !(x.projectId === r.projectId && x.chapterId === r.chapterId))].slice(0, 12)
    this.save()
    this.emit()
  }
}
