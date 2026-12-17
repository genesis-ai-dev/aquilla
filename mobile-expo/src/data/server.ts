// What the phone needs from Aquilla's servers, above the single project's sync (transport.ts): signing in, the
// organizations and projects someone can reach, downloading a project, the Inbox. Two servers answer it:
//   - HttpServer (httpServer.ts) talks to the real identity and sync workers, the same endpoints the website uses.
//   - SampleServer (sampleServer.ts) is a made-up world on the phone, for working without a server (dev fallback,
//     the demo, and the tests).
// Screens only ever see this interface, so which one answers is decided once, at sign-in.

import type { ProjectData, Role } from './types'
import type { SyncTransport } from './transport'
import type { KeyValueStorage } from './storage'

export type Delivers = 'text' | 'audio' | 'both'

export type Account = {
  id: string
  username: string
  email: string
  /** What the app calls them ("Good morning, Ana"). */
  name: string
}

/** A signed-in session. The token is the identity worker's session JWT (or the sample's made-up one). */
export type Session = {
  account: Account
  token: string
  /** Which server: 'sample' or the identity base URL. */
  server: string
  /** Sync worker base URL (HttpServer only). */
  syncBase?: string
  /** Set when the session came from a personal PIN link: it opens only this project. */
  onlyProjectId?: string
}

export type OrgSummary = {
  id: string
  name: string
  role: Role
  personal?: boolean
  /** The organization's own colour for its mark on Home. */
  color?: string
  /**
   * The organization's own image (q307), a full URL. null: the server knows about images and this organization has
   * none (its initials show). undefined: the server doesn't send images yet, so nobody is offered an upload.
   */
  imageUrl?: string | null
}

export type FileSummary = {
  id: string
  name: string
  /** Lines in the file (the server's cell count). */
  lines: number
  validated: number
  /** Lines with a translation (validated or not). */
  translated: number
  recorded?: number
  approved?: number
  /** Group heading in the project ("Old Testament", "Sermons"). */
  group: string
  kind: 'scripture' | 'document' | 'timed'
  /**
   * false when the numbers above aren't known yet: the project list has only line counts, and the progress comes
   * from the sync worker after (AppServer.projectFiles). Progress shows as a skeleton until then, never as 0% (q308).
   */
  counted?: boolean
}

/** Whether a project's progress is known (q308; Session.numbersOf): every file counted, else loading or failed. */
export function numbersState(files: Pick<FileSummary, 'counted'>[], failed: boolean): 'known' | 'loading' | 'failed' {
  if (files.every((f) => f.counted !== false)) return 'known'
  return failed ? 'failed' : 'loading'
}

export type ProjectSummary = {
  id: string
  orgId: string
  orgName: string
  name: string
  sourceLanguage: string
  targetLanguage: string
  delivers: Delivers
  role: Role
  files: FileSummary[]
  archived: boolean
  /** Paused projects (isActive false on the server). */
  paused: boolean
  managerName?: string
  /** The project's deadline (ISO date), when one is set. */
  deadline?: string
  /** Shared with me lately from another organization. */
  isNewlyShared?: boolean
  updatedAt?: number
}

export type NoticeKind = 'mention' | 'reply' | 'assign' | 'validate'

/** Where a link, a notice or a recent place opens. */
export type Place = { projectId: string; fileId?: string; chapterId?: string; lineId?: string }

export type Notice = {
  id: string
  orgId: string
  at: number
  kind: NoticeKind
  text: string
  sub?: string
  read: boolean
  to: Place
}

export type Assignment = {
  id: string
  orgId: string
  what: 'translate' | 'validate' | 'record'
  title: string
  sub: string
  due?: string
  to: Place
}

export type Invitation = { id: string; orgName: string; projectName: string; role: Role; by: string; at: number }

export type DownloadProgress = { done: number; total: number; what: string }

/** A downloaded project and how to keep it in step with the server. */
export type DownloadedProject = { data: ProjectData; meId: string }

export class ServerError extends Error {
  constructor(
    message: string,
    /** 'offline' = no answer (retry later); 'auth' = sign in again; 'refused' = the server said no for good. */
    readonly kind: 'offline' | 'auth' | 'refused' | 'failed',
    readonly status?: number,
  ) {
    super(message)
  }
}

export interface AppServer {
  readonly kind: 'sample' | 'http'
  /** People, links, settings and preferences (area 8). */
  readonly admin: import('./admin').AdminApi
  readonly org: import('./org').OrgApi
  /** New projects and organizations, archiving, assigning work, roles, access and teams (data/manage.ts). */
  readonly manage: import('./manage').ManageApi
  /** Plain words for You → Version and Connection and data ("Local test server", "Sample, on this phone"). */
  readonly label: string
  /** The website's agent for a project (Autopilot, changesets, attached files); real servers only. */
  agentFor?(projectId: string): import('./agentApi').AgentBackend

  signIn(username: string, password: string): Promise<Session>
  /** A personal link's 4-digit PIN. Every failure reads the same (q203): wrong PIN, old link, locked link. */
  redeemPin(linkToken: string, pin: string): Promise<Session>
  /** Picks a stored session back up after a restart (no network needed). */
  resume(session: Session): void
  /** Keeps a long session alive (the website's half-life refresh). Never throws. */
  refresh(): Promise<void>
  signOut(): Promise<void>

  listOrgs(): Promise<OrgSummary[]>
  listProjects(): Promise<ProjectSummary[]>
  notices(): Promise<Notice[]>
  assignments(): Promise<Assignment[]>
  invitations(): Promise<Invitation[]>
  /** Accepts an invitation link (aquilla.app/join/<token>) for the signed-in person. */
  acceptInvite(token: string): Promise<void>
  /** Makes a new source file from verses read on the phone (q222). Lines arrive in order, chapter by chapter. */
  /** `storage` keeps an unfinished import's ids, so trying again carries on into the same file instead of a second one. */
  importSource(projectId: string, file: NewSourceFile, storage?: KeyValueStorage): Promise<{ fileId: string; count: number }>
  /** A new source file read by the website's importers (data/sourceParse.ts), with the website's cell fields. */
  /** `o.laneId`: the lane a bilingual file's translations go in; `o.translations` false leaves them out. */
  importFile(projectId: string, file: import('./sourceParse').ImportFile, storage?: KeyValueStorage, o?: { laneId?: string; translations?: boolean }): Promise<{ fileId: string; count: number; translations?: number; originalStored?: boolean }>

  /** Each file's progress, for Home's bars and a project's file list, without downloading the lines. */
  projectFiles(projectId: string): Promise<FileSummary[]>
  /**
   * Downloads a whole project for the phone (Keep on this phone, or opening it). A cut-off download carries on from
   * the last whole file when tried again. `storage` is the project's own corner, where the transport keeps what the
   * server has.
   */
  downloadProject(projectId: string, onProgress?: (p: DownloadProgress) => void, storage?: KeyValueStorage): Promise<DownloadedProject>
  /** The sync for one downloaded project; `storage` is that project's own corner of the phone's storage. */
  /** `db`: the project's copy in the phone's LiveStore (sync/projectDb.ts); without one, `storage` keeps it. */
  transportFor(projectId: string, data: ProjectData, storage: KeyValueStorage, db?: import('../sync/projectDb').ProjectDb): SyncTransport
  /**
   * Where one project's takes go (data/audio.ts): their files, then the take records. Optional: without it the
   * project's audio uses the sample's pretend audio server over the same connection.
   */
  audioTransportFor?(projectId: string, sync: SyncTransport, storage: KeyValueStorage): import('./transport').AudioTransport
  /**
   * The project's rules as they are now: my role, the floors that grey actions (comments, source text, milestones,
   * labels, validation) and the recording rules. Read when a project opens and with each pull, so a role changed on a
   * computer reaches the phone without downloading the project again. Optional: the sample's rules don't change.
   */
  projectRules?(projectId: string): Promise<ProjectRules>
  /** The server's rows for one file, as the website reads them (Export's More formats takes timings and formatting from them). */
  fileRows?(projectId: string, fileId: string): Promise<import('./cells').CellRow[]>
  /** Shares another project's source into this one, kept up to date (the website's "From another project"). */
  linkSource?(projectId: string, sourceProjectId: string): Promise<{ filesIn: boolean }>
  /** Brings a linked source's files in again (when the first copy didn't arrive). */
  syncLink?(projectId: string): Promise<boolean>
  /**
   * The server's own USFM exporter (the sync worker's GET /files/:id/source, the website's "Download <file>"): the
   * uploaded book with the translation written into its markup. `chapter` cuts one chapter out.
   */
  exportSourceFile?(projectId: string, fileId: string, o: { validatedOnly: boolean; chapter?: number; lane?: string }): Promise<string>
  /** A file's film and timeline tracks (data/mediaSetup.ts). Optional: without it they stay on a computer. */
  readonly media?: import('./mediaSetup').MediaSetupApi
}

/** Role names as people read them (q221: each also says in one line what it lets someone do). */
export const ROLE_NAME: Record<Role, string> = {
  viewer: 'Viewer',
  commenter: 'Commenter',
  reviewer: 'Reviewer',
  contributor: 'Contributor',
  project_lead: 'Project lead',
  maintainer: 'Maintainer',
  owner: 'Owner',
}

export const ROLE_LINE: Record<Role, string> = {
  viewer: 'Reads the project; changes nothing',
  commenter: 'Reads and comments',
  reviewer: 'Comments and validates lines',
  contributor: 'Translates, records, comments and validates',
  project_lead: 'Everything in the project, plus people and settings',
  maintainer: 'Every project in the organization',
  owner: 'The organization itself, billing and deleting',
}

export const ROLE_ORDER: Role[] = ['viewer', 'commenter', 'reviewer', 'contributor', 'project_lead', 'maintainer', 'owner']

export function roleFromWire(name: string | undefined, level?: number): Role {
  if (name && (ROLE_ORDER as string[]).includes(name)) return name as Role
  if (level !== undefined) {
    const i = Math.max(0, Math.min(6, Math.floor(level / 100) - 1))
    return ROLE_ORDER[i]!
  }
  return 'viewer'
}

export function atLeast(role: Role, floor: Role) {
  return ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(floor)
}

/** "a Project lead", "an Owner". */
export function aRole(role: Role) {
  const n = ROLE_NAME[role]
  return (/^[AEIOU]/.test(n) ? 'an ' : 'a ') + n
}

export const DELIVERS_NAME: Record<Delivers, string> = { text: 'Text', audio: 'Audio', both: 'Text and audio' }

export type NewSourceFile = { name: string; bookCode: string; format: 'usfm' | 'text'; verses: { chapter: number; verse: number; text: string }[] }

/** Verses read on the phone ("1:1 words" text) as a new file's cells. */
export function sourceFileOf(file: NewSourceFile): import('./sourceParse').ImportFile {
  return {
    name: file.name,
    fileType: file.format === 'usfm' ? 'usfm' : 'txt',
    bookCode: file.bookCode,
    orderedBy: 'sequence',
    cells: file.verses.map((v) => ({ value: v.text, type: 'verse', canonicalRef: `${file.bookCode} ${v.chapter}:${v.verse}` })),
  }
}

/** What projectRules() reads. */
export type ProjectRules = {
  role: Role
  policy: import('./types').ProjectPolicy
  audio: Partial<import('./audio').AudioPolicy>
}
