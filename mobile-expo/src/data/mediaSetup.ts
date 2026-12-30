// A file's media set-up, as the website keeps it on the file (files.meta): its film (coreMediaUrl, set and cleared
// by `file.video.set`) and its timeline tracks (trackOverrides, changed one field at a time by `file.track.set`).
// Same events and reads as the website (ProjectWorkspace handleLinkVideo / handleAddTrack / handleRenameTrack /
// handleSetTrackColor / folders), so a track renamed on the phone is renamed on the computer.
//
// These are set-ups a lead does now and then, not line work: they go straight to the server and need a connection
// (no outbox). What the person typed stays in the sheet when a send fails.
//
// The track list is the website's own (lib/timeline/tracks.ts deriveTracksForFile, an import-free module): the rows
// a file derives, with what it has stored merged over them.

import { planCues, subtitleStart, type Cue } from './subtitles'
import { deriveTracksForFile, TRACK_KIND_LABELS, type PersistedTrackOverrides, type TimelineTrack } from '@/lib/timeline/tracks'
import { nextFolderName, nextTrackName } from '@/lib/timeline/track-names'
import { ServerError } from './server'

export type { PersistedTrackOverrides, TimelineTrack }

/** A change to one track, as `file.track.set` takes it: only the fields being changed (null clears one). */
export type TrackPatch = { kind?: 'audio' | 'folder'; name?: string; order?: number; groupId?: string | null; color?: string | null; sourceTrackId?: string }

export type FileMedia = {
  /** The film: a web address (YouTube or a film file), `frontier-audio://<id>.<ext>` for an uploaded one, or null. */
  film: string | null
  tracks: PersistedTrackOverrides
}

export interface MediaSetupApi {
  read(projectId: string, fileId: string): Promise<FileMedia>
  /** `url` null removes the film. */
  setFilm(projectId: string, fileId: string, url: string | null): Promise<void>
  /** One or more track changes, sent together. `patch` null deletes the track. */
  setTracks(projectId: string, fileId: string, changes: { trackId: string; patch: TrackPatch | null }[]): Promise<void>
  /** Subtitles into source lines (data/subtitles.ts): checks the file first; resolves to the number of lines added. */
  addSubtitles?(projectId: string, fileId: string, cues: Cue[]): Promise<number>
}

/** The website's palette ids for a track's colour (lib/timeline/track-colors.ts), with how each looks here. */
export const TRACK_COLORS: { id: string; name: string; hex: string }[] = [
  { id: 'cyan', name: 'Cyan', hex: '#00c3cd' },
  { id: 'azure', name: 'Azure', hex: '#2489eb' },
  { id: 'violet', name: 'Violet', hex: '#865deb' },
  { id: 'magenta', name: 'Magenta', hex: '#d62e90' },
  { id: 'amber', name: 'Amber', hex: '#eba720' },
  { id: 'green', name: 'Green', hex: '#23c179' },
]

/** Only recordings have a colour (track-colors.ts: the dub row and added audio tracks). */
export const colourable = (t: Pick<TimelineTrack, 'kind'>) => t.kind === 'audio' || t.kind === 'target-audio'

/** The track ids the website can't take (they are take slots, not tracks). */
const RESERVED = new Set(['recording', 'generatedVoice'])

/**
 * The file's tracks, as the website draws them. `timed`: a subtitle or other timed file (its source and its
 * translation are text rows of their own).
 */
export function tracksOf(media: FileMedia | undefined, file: { timed: boolean; film: boolean }): TimelineTrack[] {
  return deriveTracksForFile({ trackOverrides: media?.tracks ?? {} }, { isSubtitleImport: file.timed, hasMediaCells: false, hasAudioCues: false, hasLinkedFilm: file.film })
}

/** Folders first-level only: each top-level row, then its members, in the website's order. */
export function trackTree(tracks: TimelineTrack[]): { track: TimelineTrack; members: TimelineTrack[] }[] {
  const folders = new Set(tracks.filter((t) => t.kind === 'folder').map((t) => t.id))
  const top = tracks.filter((t) => !t.groupId || !folders.has(t.groupId))
  return top.map((track) => ({ track, members: track.kind === 'folder' ? tracks.filter((t) => t.groupId === track.id) : [] }))
}

/** An order after every row in one scope (top level, or one folder's members): lib/timeline/track-groups orderForScopeAppend. */
export function orderAfter(tracks: TimelineTrack[], groupId: string | null): number {
  const scope = tracks.filter((t) => (t.groupId ?? null) === groupId)
  return scope.length ? Math.max(...scope.map((t) => t.order)) + 1 : 0
}

export { nextFolderName, nextTrackName }

/** What's wrong with a track name, or undefined (the server's rule: 1 to 120 characters, not blank). */
export function trackNameProblem(name: string): string | undefined {
  if (!name.trim()) return 'Type a name.'
  if (name.length > 120) return 'Names are at most 120 characters.'
  return undefined
}

/** What's wrong with a film address, or undefined: the website's dialog takes http and https addresses. */
export function filmUrlProblem(url: string): string | undefined {
  const u = url.trim()
  if (!u) return 'Paste the film’s address.'
  if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(u)) return 'That isn’t a web address. It starts with https://'
  return undefined
}

export const isYouTube = (url: string) => /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(url)

/** The film's name for a person: the website's filmLabelFor, roughly (the file name, or the site). */
export function filmLabel(url: string): string {
  if (isYouTube(url)) return 'YouTube film'
  const uploaded = /^frontier-audio:\/\/(.+)$/.exec(url)
  if (uploaded) return 'Uploaded film'
  try {
    const path = decodeURIComponent(url.replace(/[?#].*$/, '').split('/').pop() ?? '')
    return path || url.replace(/^https?:\/\//, '').split('/')[0]!
  } catch {
    return url
  }
}

/** Where an uploaded film streams from (`frontier-audio://<id>.<ext>` → the sync worker's audio route). */
export function playableFilm(url: string, o: { syncBase: string; projectId: string; fileId: string; token?: string }): string | undefined {
  const m = /^frontier-audio:\/\/(.+)$/.exec(url)
  if (m) return o.token ? `${o.syncBase}/audio/${encodeURIComponent(o.projectId)}/${encodeURIComponent(o.fileId)}/${m[1]}?t=${encodeURIComponent(o.token)}` : undefined
  if (isYouTube(url)) return undefined
  return /^https?:\/\//i.test(url) ? url : undefined
}

/** A new track id (the website's are UUIDv7; any id it can't mistake for a default row works). */
export function newTrackId(uuid: () => string): string {
  for (;;) {
    const id = uuid()
    if (!RESERVED.has(id) && !Object.hasOwn(TRACK_KIND_LABELS, id)) return id
  }
}

type Host = {
  syncBase: string
  me: string
  syncToken(projectId: string, fileId: string): Promise<string>
  forgetSyncToken(projectId: string, fileId: string): void
  newId(key: string): string
}

/** The real server: GET the file, POST its events. */
export class HttpMediaSetup implements MediaSetupApi {
  constructor(private readonly host: Host, private readonly request: <T>(url: string, o: Record<string, unknown>) => Promise<{ status: number; data: T }>) {}

  async read(projectId: string, fileId: string): Promise<FileMedia> {
    const token = await this.host.syncToken(projectId, '__offline_download__')
    // Ready for playing an uploaded film straight away
    await this.host.syncToken(projectId, fileId).catch(() => undefined)
    const r = await this.request<{ file?: { coreMediaUrl?: string | null; trackOverrides?: PersistedTrackOverrides | null } } & { coreMediaUrl?: string | null; trackOverrides?: PersistedTrackOverrides | null }>(
      `${this.host.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`,
      { token },
    )
    const f = r.data?.file ?? r.data
    return { film: f?.coreMediaUrl ?? null, tracks: f?.trackOverrides ?? {} }
  }

  async setFilm(projectId: string, fileId: string, url: string | null) {
    await this.send(projectId, fileId, [{ kind: 'file.video.set', payload: { coreMediaUrl: url } }])
  }

  async setTracks(projectId: string, fileId: string, changes: { trackId: string; patch: TrackPatch | null }[]) {
    await this.send(
      projectId,
      fileId,
      changes.map((c) => ({ kind: 'file.track.set', payload: { trackId: c.trackId, patch: c.patch } })),
    )
  }

  async addSubtitles(projectId: string, fileId: string, cues: Cue[]): Promise<number> {
    const token = await this.host.syncToken(projectId, '__offline_download__')
    const cells: { cellId: string; side?: string; medium?: string | null; type?: string | null; value?: string | null; sequenceIndex?: number | null }[] = []
    let cursor: string | null | undefined
    let pages = 0
    do {
      const r = await this.request<{ cells: typeof cells; nextCursor?: string | null }>(
        `${this.host.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/cells?paired=1&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        { token, timeoutMs: 45_000, retries: 2 },
      )
      cells.push(...r.data.cells)
      cursor = r.data.nextCursor
      pages++
    } while (cursor && pages < 50)
    const source = [...new Map(cells.filter((c) => c.side !== 'target').map((c) => [c.cellId, c])).values()]
    // An import that stopped part way carries on after the cues already in (subtitleStart)
    const start = subtitleStart(source, cues)
    if ('refusal' in start) throw new ServerError(start.refusal, 'refused', 409)
    const plan = planCues(cues.slice(start.from), () => this.host.newId('cell'), start.anchorCellId, start.sequenceIndex)
    // Sent in order, a batch at a time: each cue is anchored on the one before
    for (let i = 0; i < plan.length; i += 100) {
      try {
        await this.send(projectId, fileId, plan.slice(i, i + 100).map((p) => ({ kind: 'source.cell.create', payload: p, cellId: p.cellId })))
      } catch (e) {
        const isIn = start.from + i
        if (isIn === 0) throw e
        const why = e instanceof Error ? e.message : 'The connection dropped.'
        throw new ServerError(`${isIn} of ${cues.length} subtitle lines came in (${why}). Add the same file again to send the rest.`, e instanceof ServerError ? e.kind : 'failed', e instanceof ServerError ? e.status : undefined)
      }
    }
    return cues.length
  }

  private async send(projectId: string, fileId: string, list: { kind: string; payload: Record<string, unknown>; cellId?: string }[], retried = false): Promise<void> {
    const now = Date.now()
    const events = list.map((e, i) => ({
      id: this.host.newId(`${e.kind}|${fileId}|${now}|${i}|${JSON.stringify(e.payload)}`),
      schemaVersion: 1,
      kind: e.kind,
      projectId,
      fileId,
      cellId: e.cellId ?? null,
      parentId: null,
      author: this.host.me,
      payload: e.payload,
      clientTs: now,
    }))
    const token = await this.host.syncToken(projectId, fileId)
    try {
      const r = await this.request<{ rejected?: { id: string; status: number; reason: string }[] }>(`${this.host.syncBase}/events`, { method: 'POST', token, body: { events }, retries: 2 })
      const bad = r.data?.rejected?.[0]
      if (bad) throw new ServerError(refusalWords(bad.reason), 'refused', bad.status || 403)
    } catch (e) {
      if (e instanceof ServerError && e.kind === 'auth' && !retried) {
        this.host.forgetSyncToken(projectId, fileId)
        return this.send(projectId, fileId, list, true)
      }
      throw e
    }
  }
}

/** The server's reason for a refused set-up, in plain words. */
export function refusalWords(reason: string | undefined): string {
  const r = reason ?? ''
  if (/track editing/i.test(r)) return 'This project doesn’t allow adding, moving or removing tracks. A Maintainer can turn on track editing in Project settings on a computer.'
  if (/role|permission|forbidden/i.test(r)) return 'Your role on this project can’t change this.'
  return r ? `The server didn’t take it (${r}).` : 'The server didn’t take it.'
}

/** The sample: kept on the phone, so the screens work with no server. */
export class SampleMediaSetup implements MediaSetupApi {
  private files = new Map<string, FileMedia>()

  constructor(private readonly initial: (fileId: string) => FileMedia = () => ({ film: null, tracks: {} })) {}

  private get(fileId: string): FileMedia {
    const f = this.files.get(fileId) ?? this.initial(fileId)
    this.files.set(fileId, f)
    return f
  }

  async read(_projectId: string, fileId: string): Promise<FileMedia> {
    const f = this.get(fileId)
    return { film: f.film, tracks: structuredClone(f.tracks) }
  }

  async setFilm(_projectId: string, fileId: string, url: string | null) {
    this.get(fileId).film = url
  }

  /** The sample keeps its own lines: it only counts the cues. */
  async addSubtitles(_projectId: string, _fileId: string, cues: Cue[]): Promise<number> {
    return cues.length
  }

  async setTracks(_projectId: string, fileId: string, changes: { trackId: string; patch: TrackPatch | null }[]) {
    const f = this.get(fileId)
    for (const { trackId, patch } of changes) f.tracks = mergePatch(f.tracks, trackId, patch)
  }
}

/** The server's merge (event-projection file.track.set): field by field; null clears a field; a null patch deletes. */
export function mergePatch(tracks: PersistedTrackOverrides, trackId: string, patch: TrackPatch | null): PersistedTrackOverrides {
  const next = { ...tracks }
  if (patch === null) {
    delete next[trackId]
    return next
  }
  const merged: Record<string, unknown> = { ...(next[trackId] ?? {}) }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete merged[k]
    else if (v !== undefined) merged[k] = v
  }
  next[trackId] = merged
  return next
}

/**
 * The open project's files' media set-ups, read once and kept for the session (the last one read stays when the
 * phone is offline). Writes go to the server first and land here when it takes them.
 */
export class FileMediaCache {
  private files = new Map<string, FileMedia>()
  private loading = new Map<string, Promise<void>>()
  private errors = new Map<string, string>()
  private listeners = new Set<() => void>()
  private rev = 0

  constructor(
    private readonly api: MediaSetupApi,
    readonly projectId: string,
  ) {}

  subscribe = (f: () => void) => {
    this.listeners.add(f)
    return () => {
      this.listeners.delete(f)
    }
  }
  getRevision = () => this.rev
  private emit() {
    this.rev++
    for (const f of this.listeners) f()
  }

  peek(fileId: string): FileMedia | undefined {
    return this.files.get(fileId)
  }
  error(fileId: string): string | undefined {
    return this.errors.get(fileId)
  }
  isLoading(fileId: string): boolean {
    return this.loading.has(fileId)
  }

  /** Reads the file's set-up (again when `force`). Never throws: a failure is kept as the file's error. */
  load(fileId: string, force = false): Promise<void> {
    if (!force && this.files.has(fileId)) return Promise.resolve()
    const running = this.loading.get(fileId)
    if (running) return running
    const p = this.api
      .read(this.projectId, fileId)
      .then((m) => {
        this.files.set(fileId, m)
        this.errors.delete(fileId)
      })
      .catch((e: unknown) => {
        this.errors.set(fileId, e instanceof ServerError && e.kind === 'offline' ? 'No connection: the film and tracks load when you’re back online.' : e instanceof Error ? e.message : 'The film and tracks didn’t load.')
      })
      .finally(() => {
        this.loading.delete(fileId)
        this.emit()
      })
    this.loading.set(fileId, p)
    this.emit()
    return p
  }

  async setFilm(fileId: string, url: string | null): Promise<void> {
    await this.api.setFilm(this.projectId, fileId, url)
    this.files.set(fileId, { ...(this.files.get(fileId) ?? { tracks: {} }), film: url })
    this.emit()
  }

  /** Undefined: this server's set-up can't add subtitles from the phone. */
  get canAddSubtitles(): boolean {
    return !!this.api.addSubtitles
  }

  async addSubtitles(fileId: string, cues: Cue[]): Promise<number> {
    if (!this.api.addSubtitles) throw new Error('Subtitles are added on a computer with this server.')
    return this.api.addSubtitles(this.projectId, fileId, cues)
  }

  async setTracks(fileId: string, changes: { trackId: string; patch: TrackPatch | null }[]): Promise<void> {
    if (changes.length === 0) return
    await this.api.setTracks(this.projectId, fileId, changes)
    let tracks = this.files.get(fileId)?.tracks ?? {}
    for (const c of changes) tracks = mergePatch(tracks, c.trackId, c.patch)
    this.files.set(fileId, { film: this.files.get(fileId)?.film ?? null, tracks })
    this.emit()
  }
}

/** A set-up send's failure in plain words (what the person typed stays in the sheet). */
export function setupFailure(e: unknown): string {
  if (e instanceof ServerError && e.kind === 'offline') return 'This needs a connection. Nothing changed; try again when you’re online.'
  return e instanceof Error ? e.message : 'It didn’t save.'
}
