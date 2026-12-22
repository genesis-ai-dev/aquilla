// The phone's project store. Local first: every change applies to the copy on the phone at once, goes into the
// undo list, and waits in the outbox; a background sync sends the outbox whenever there is a connection. No method
// a screen calls waits on the network, so typing, validating, commenting and undo all work offline.

import { spanProblem } from '@/lib/timeline/timecode'
import { can, whyNot, type Action } from './permissions'
import type { KeyValueStorage } from './storage'
import { DbPersistence, KvPersistence, SETTINGS_KEY, readStored, writeStored, type ProjectPersistence } from './persistence'
import type { ProjectDb } from '../sync/projectDb'
import { atLeast } from './server'
import { uuidv7, within } from './net'
import type { ChangeMadeOver, PushResult, SyncTransport } from './transport'
import { lineIdOf, splitLineId } from './cells'
import { splitAtQuotes as quotePieces } from '@/lib/cells/quote-split'
import {
  defaultSettings,
  lineRef,
  lineState,
  type Chapter,
  type FileInfo,
  type Line,
  type OtherBible,
  type OutboxEntry,
  type Person,
  type PhoneSettings,
  type ProjectData,
  type ProjectPolicy,
  type Role,
  type SyncStatus,
  type UndoEntry,
  type Version,
  type LineConflict,
  type Comment,
  threadsOf,
} from './types'
import { plural } from './words'

// The project copy, its outbox and settings are kept through a ProjectPersistence (data/persistence.ts): the phone's
// LiveStore when it is open, else key-value storage. On launch, waiting changes are laid back over the project copy,
// so an edit made just before the app closed is there even when the project copy missed it.
export { OUTBOX_KEY, PROJECT_KEY, SETTINGS_KEY, STORAGE_VERSION, keptAsideKey } from './persistence'
const SAVE_DELAY_MS = 2000
const SYNC_DELAY_MS = 700
const COALESCE_MS = 2 * 60 * 1000
const UNDO_LIMIT = 100

export type ChapterStats = { total: number; validated: number; translated: number; ai: number; empty: number; hidden: number }

export type Result = { ok: true } | { ok: false; reason: string }

/** What the store needs from the Live socket (data/live.ts LiveConnection) for the editor's hold on a line. */
export type LiveHold = { claim(cellId: string): void; release(): void; setPresence(p: { fileId?: string; cellId?: string }): void }

let idCounter = 0
function newId(prefix: string) {
  idCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export class ProjectStore {
  private data: ProjectData
  private outbox: OutboxEntry[]
  private undoList: UndoEntry[] = []
  /** Orders the chapter-order changes in the outbox, so the newest order wins on replay (not the outbox position). */
  private orderSeq = 0
  private noticeListeners = new Set<(text: string) => void>()
  private listeners = new Set<() => void>()
  private revision = 0
  private meId: string
  private syncTimer: ReturnType<typeof setTimeout> | undefined
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private isSyncing = false
  private lastSyncedAt = 0
  private failure: string | undefined
  private bibleLoading = new Set<string>()
  settings: PhoneSettings
  /** Where this copy is kept: the phone's LiveStore, or key-value storage (data/persistence.ts). */
  private readonly persist: ProjectPersistence
  /** The transport this store sends through (the app reaches it for Pretend offline). */
  transportRef?: unknown

  constructor(
    initial: ProjectData,
    me: string,
    private readonly transport: SyncTransport,
    storage: KeyValueStorage,
    private readonly now: () => number = () => Date.now(),
    /** The project's copy in the phone's LiveStore (sync/projectDb.ts); without one, `storage` keeps it. */
    db?: ProjectDb,
  ) {
    const at = now()
    this.persist = db ? new DbPersistence(db, storage, now) : new KvPersistence(storage, now)
    const saved = this.persist.loadProject()
    this.data = saved ?? clone(initial)
    // The signed-in person, always: acting as someone else (actAs) is a sample/test override for this session only
    this.meId = me
    this.outbox = this.persist.loadOutbox() ?? []
    this.settings = { ...defaultSettings, ...readStored<Partial<PhoneSettings>>(this.persist.records, SETTINGS_KEY, at) }
    // Waiting changes go back over the project copy: every line as it was last changed, then each chapter's newest
    // order (by orderSeq; entries from before orderSeq count by their place in the outbox, oldest first)
    const newestOrder = new Map<string, { seq: number; lineIds: string[] }>()
    this.outbox.forEach((entry, i) => {
      if (entry.line) this.data.lines[entry.lineId] = clone(entry.line)
      else delete this.data.lines[entry.lineId]
      if (!entry.order) return
      const seq = entry.orderSeq ?? i - this.outbox.length
      const known = newestOrder.get(entry.order.chapterId)
      if (!known || seq >= known.seq) newestOrder.set(entry.order.chapterId, { seq, lineIds: entry.order.lineIds })
      this.orderSeq = Math.max(this.orderSeq, seq)
    })
    for (const [chapterId, { lineIds }] of newestOrder) {
      const chapter = this.data.chapters[chapterId]
      if (chapter) this.data.chapters[chapterId] = { ...chapter, lineIds: [...lineIds] }
    }
    // The first launch keeps the downloaded project on the phone straight away
    if (!saved) this.saveProject()
    this.lastSyncedAt = this.now()
    this.unConnectivity = transport.onConnectivityChange((isOnline) => {
      this.emit()
      if (isOnline) {
        this.scheduleSync(0)
        // Files whose lines hadn't come in yet carry on
        void this.loadAllFiles()
      }
    })
  }

  private unConnectivity: (() => void) | undefined
  private disposed = false

  /**
   * The project was closed (or another opened): its last changes go to disk, and it never syncs or writes again, so
   * a closed copy can't send stale changes or write over the open project's storage.
   */
  dispose() {
    if (this.disposed) return
    this.flush()
    this.saveOutbox()
    this.disposed = true
    this.unConnectivity?.()
    this.unConnectivity = undefined
    if (this.syncTimer !== undefined) clearTimeout(this.syncTimer)
    this.syncTimer = undefined
    this.transport.dispose?.()
  }

  // ---------------------------------------------------------------- subscription

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Changes on every update; screens re-read through it (useSyncExternalStore). */
  getRevision = () => this.revision

  private emit() {
    this.revision += 1
    for (const l of this.listeners) l()
  }

  /** Short notes for the person (a refused change, a refused undo); the app shows them as toasts. */
  onNotice(listener: (text: string) => void) {
    this.noticeListeners.add(listener)
    return () => {
      this.noticeListeners.delete(listener)
    }
  }

  private notice(text: string) {
    for (const l of this.noticeListeners) l(text)
  }

  private changed(lineIds: string[], order?: OutboxEntry['order']) {
    const at = this.now()
    const seq = order ? ++this.orderSeq : undefined
    for (const id of lineIds) {
      const line = this.data.lines[id]
      const existing = this.outbox.findIndex((e) => e.lineId === id)
      const previous = existing >= 0 ? this.outbox[existing] : undefined
      // What this change is made over: kept from the first waiting change of the line; else the words the editor
      // opened on (beginEdit), else what the server has now. Its edit is chained on that head (OutboxEntry.baseHead)
      const made: Partial<ChangeMadeOver> = previous
        ? { head: previous.baseHead, target: previous.baseTarget, span: previous.baseSpan, hidden: previous.baseHidden, label: previous.baseLabel, source: previous.baseSource }
        : this.madeOver(id)
      const entry: OutboxEntry = {
        lineId: id,
        line: line ? clone(line) : null,
        order: order ?? previous?.order,
        orderSeq: order ? seq : previous?.orderSeq,
        baseRev: line?.rev ?? 0,
        queuedAt: at,
        ...(made.head !== undefined ? { baseHead: made.head } : {}),
        ...(made.target !== undefined ? { baseTarget: made.target } : {}),
        ...(made.span !== undefined ? { baseSpan: made.span } : {}),
        ...(made.hidden !== undefined ? { baseHidden: made.hidden } : {}),
        ...(made.label !== undefined ? { baseLabel: made.label } : {}),
        ...(made.source !== undefined ? { baseSource: made.source } : {}),
      }
      if (existing >= 0) this.outbox[existing] = entry
      else this.outbox.push(entry)
    }
    this.saveOutbox()
    this.scheduleSave()
    this.scheduleSync(SYNC_DELAY_MS)
    this.emit()
  }

  private saveOutbox() {
    if (this.disposed) return
    this.persist.saveOutbox(this.outbox)
  }

  private saveProject() {
    if (this.disposed) return
    this.persist.saveProject(this.data)
  }

  /** Debounced: the large project copy is written once changes pause, not while someone types. */
  private scheduleSave() {
    if (this.disposed) return
    if (this.saveTimer !== undefined) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.saveProject()
    }, SAVE_DELAY_MS)
  }

  /** Writes the project copy now instead of a moment later (the outbox and settings are always written at once). */
  flush() {
    if (this.saveTimer !== undefined) clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    this.saveProject()
  }

  // ---------------------------------------------------------------- reading

  get project() {
    return this.data
  }

  get me(): Person {
    return this.data.people.find((p) => p.id === this.meId) ?? { id: this.meId, name: this.meId, role: 'viewer' }
  }

  person(id: string): Person | undefined {
    return this.data.people.find((p) => p.id === id)
  }

  /** `lineId`: for a per-line rule (the timing lock leaves a line someone added by hand movable). */
  can(action: Action, lineId?: string) {
    return can(this.me.role, action, this.data.policy, this.meId, this.factsOf(lineId))
  }

  private factsOf(lineId: string | undefined) {
    const line = lineId ? this.data.lines[lineId] : undefined
    return line ? { userAdded: !!line.userAdded || !!line.splitFrom } : undefined
  }

  /** The translation lane a file's lines sync in (any file's, without one), when the server said. */
  laneOf(fileId?: string): { id: string | null; tag: string } | undefined {
    return this.transport.laneOf?.(fileId)
  }

  /**
   * Who last wrote a line's text, as the server counts it for "validate your own text": me while my edit waits to be
   * sent, else the newest version's author (an AI draft's requester isn't known on the phone: undefined).
   */
  private lastEditor(line: Line): string | undefined {
    const waiting = this.outbox.find((e) => e.lineId === line.id)
    if (waiting && line.history[0]?.author === this.meId) return this.meId
    const a = line.history[0]?.author
    return a && a !== 'ai' && a !== 'someone' ? a : undefined
  }

  /** Why I can't validate this line, when the project's own rules say so (role, named validators, my own text). */
  whyNotValidateLine(lineId: string): string | undefined {
    if (!this.can('validate')) return this.whyNot('validate')
    const line = this.data.lines[lineId]
    if (line && this.data.policy?.allowSelfValidation === false && this.lastEditor(line) === this.meId) {
      return 'This project asks someone else to validate your own text.'
    }
    return undefined
  }

  /** Resolving a thread: its author needs only the comment floor; anyone else needs the higher one. */
  canResolveComments(lineId: string) {
    const line = this.data.lines[lineId]
    const open = line ? threadsOf(line).filter((t) => !t.head.resolved) : []
    return open.length === 0 ? this.can('comment') : open.every((t) => this.canResolveThread(lineId, t.head.id))
  }

  /** The (i) text for something I can't do, naming people who can. */
  whyNot(action: Action, lineId?: string) {
    const facts = this.factsOf(lineId)
    const who = this.data.people.filter((p) => p.id !== this.meId && can(p.role, action, this.data.policy, undefined, facts)).map((p) => p.name)
    return whyNot(action, who, this.data.policy, this.meId, facts)
  }

  /** The project's rules from the server (opened, and each sync): my role and the floors that grey actions. */
  setRules(rules: { role?: Role; policy?: ProjectPolicy }) {
    let changed = false
    if (rules.role && rules.role !== this.me.role) {
      const has = this.data.people.some((p) => p.id === this.meId)
      this.data.people = has ? this.data.people.map((p) => (p.id === this.meId ? { ...p, role: rules.role! } : p)) : [...this.data.people, { id: this.meId, name: this.meId, role: rules.role }]
      changed = true
    }
    if (rules.policy && JSON.stringify(rules.policy) !== JSON.stringify(this.data.policy ?? {})) {
      this.data.policy = rules.policy
      changed = true
    }
    if (!changed) return
    this.scheduleSave()
    this.emit()
  }

  file(fileId: string): FileInfo {
    const f = this.data.files[fileId]
    if (!f) throw new Error(`No file ${fileId}`)
    return f
  }

  chapter(chapterId: string): Chapter {
    const c = this.data.chapters[chapterId]
    if (!c) throw new Error(`No chapter ${chapterId}`)
    return c
  }

  line(lineId: string): Line | undefined {
    return this.data.lines[lineId]
  }

  /** The chapter's lines in order. Hidden lines are left out unless asked for. */
  chapterLines(chapterId: string, includeHidden = false): Line[] {
    const out: Line[] = []
    for (const id of this.chapter(chapterId).lineIds) {
      const l = this.data.lines[id]
      if (l && (includeHidden || !l.isHidden)) out.push(l)
    }
    return out
  }

  chapterStats(chapterId: string): ChapterStats {
    const s: ChapterStats = { total: 0, validated: 0, translated: 0, ai: 0, empty: 0, hidden: 0 }
    for (const l of this.chapterLines(chapterId, true)) {
      if (l.isHidden) {
        s.hidden += 1
        continue
      }
      // Progress counts verses, as the mock-up's "4 of 6 validated" does; headings are not lines to finish
      if (l.kind === 'heading') continue
      s.total += 1
      const st = lineState(l)
      if (st === 'validated') s.validated += 1
      else if (st === 'translated') s.translated += 1
      else if (st === 'ai') s.ai += 1
      else s.empty += 1
    }
    return s
  }

  /** Whole-file numbers for the chapter sheet: validated %, translated %, health 0–100. */
  fileStats(fileId: string) {
    let total = 0
    let validated = 0
    let translated = 0
    let health = 0
    for (const cid of this.file(fileId).chapterIds) {
      const s = this.chapterStats(cid)
      total += s.total
      validated += s.validated
      translated += s.validated + s.translated + s.ai
      health += s.validated * 100 + s.translated * 60 + s.ai * 40
    }
    const pct = (n: number) => (total === 0 ? 0 : Math.round((n / total) * 100))
    return { total, validatedPct: pct(validated), translatedPct: pct(translated), health: total === 0 ? 0 : Math.round(health / total), untranslated: total - translated }
  }

  // ---------------------------------------------------------------- files whose lines come after the list

  private fileLoads = new Map<string, Promise<Result>>()
  private fileFailures = new Map<string, string>()
  private loadingAll = false

  /**
   * Whether a file's lines are on the phone: 'ready', 'waiting' (in the list, not read yet), 'loading', or 'failed'
   * with why. A real project opens with its file list only and reads each file's lines after (loadAllFiles), so the
   * list never waits for every line of every file.
   */
  fileState(fileId: string): { kind: 'ready' } | { kind: 'waiting' } | { kind: 'loading' } | { kind: 'failed'; message: string } {
    if (this.fileLoads.has(fileId)) return { kind: 'loading' }
    const failed = this.fileFailures.get(fileId)
    if (failed) return { kind: 'failed', message: failed }
    return this.pendingFiles().includes(fileId) ? { kind: 'waiting' } : { kind: 'ready' }
  }

  /** Files in the list whose lines aren't on the phone yet. */
  pendingFiles(): string[] {
    return this.transport.pendingFiles?.(this.data) ?? []
  }

  /** How long one file may take to come in before it counts as failed (each page of it has its own limit too). */
  static FILE_LOAD_LIMIT_MS = 180_000

  /**
   * Reads one file's lines now (a tapped file goes ahead of the rest). Resolves when they are on the phone, or with
   * why not; a second call while it is on the way waits for the same read.
   */
  loadFile(fileId: string): Promise<Result> {
    const going = this.fileLoads.get(fileId)
    if (going) return going
    const info = this.data.files[fileId]
    if (!info || !this.transport.loadFile || !this.pendingFiles().includes(fileId)) return Promise.resolve({ ok: true })
    if (!this.transport.isOnline) return Promise.resolve({ ok: false, reason: 'This file’s lines aren’t on this phone yet. They come in when you’re back online.' })
    this.fileFailures.delete(fileId)
    const run = (async (): Promise<Result> => {
      try {
        const part = await within(this.transport.loadFile!(fileId, info), ProjectStore.FILE_LOAD_LIMIT_MS)
        if (this.disposed) return { ok: false, reason: 'The project was closed.' }
        this.addFileLines(part)
        return { ok: true }
      } catch (e) {
        const reason = !this.transport.isOnline
          ? 'The connection dropped. It carries on when you’re back online.'
          : e instanceof Error && e.message && e.message !== 'No answer in time'
            ? e.message
            : 'The server didn’t send this file in time.'
        this.fileFailures.set(fileId, reason)
        return { ok: false, reason }
      } finally {
        this.fileLoads.delete(fileId)
        if (!this.disposed) this.emit()
      }
    })()
    this.fileLoads.set(fileId, run)
    this.emit()
    return run
  }

  /** Reads every file still waiting, one at a time, in list order. Stops while offline; safe to call again. */
  async loadAllFiles(): Promise<void> {
    if (this.loadingAll) return
    this.loadingAll = true
    try {
      for (;;) {
        if (this.disposed || !this.transport.isOnline) return
        const next = this.pendingFiles().find((id) => !this.fileFailures.has(id))
        if (!next) return
        await this.loadFile(next)
      }
    } finally {
      this.loadingAll = false
    }
  }

  /** Try again on the files that failed, then the rest. */
  retryFiles() {
    this.fileFailures.clear()
    this.emit()
    void this.loadAllFiles()
  }

  /** A file's lines, in: kept on the phone with the rest of the project. */
  private addFileLines(part: { file: FileInfo; chapters: Record<string, Chapter>; lines: Record<string, Line> }) {
    this.data.files[part.file.id] = part.file
    Object.assign(this.data.chapters, part.chapters)
    const waiting = new Set(this.outbox.map((e) => e.lineId))
    for (const [id, l] of Object.entries(part.lines)) if (!waiting.has(id)) this.data.lines[id] = l
    const known = new Set(this.data.people.map((p) => p.id))
    for (const l of Object.values(part.lines)) {
      for (const v of [...l.validations.map((x) => x.by), ...l.history.map((h) => h.author), ...l.comments.map((c) => c.author)]) {
        if (v !== 'ai' && v !== 'someone' && !known.has(v)) {
          known.add(v)
          this.data.people.push({ id: v, name: v, role: 'contributor' })
        }
      }
    }
    this.flush()
  }

  /** The first line after `from` (in file order) that isn't validated. */
  nextUnfinished(fileId: string, fromLineId?: string): Line | undefined {
    const all = this.file(fileId).chapterIds.flatMap((c) => this.chapterLines(c))
    const start = fromLineId ? all.findIndex((l) => l.id === fromLineId) + 1 : 0
    const ordered = [...all.slice(start), ...all.slice(0, start)]
    return ordered.find((l) => lineState(l) !== 'validated')
  }

  /** The first chapter with nothing validated yet (the chapter sheet's "Next to work on"). */
  nextToWorkOn(fileId: string): Chapter | undefined {
    for (const cid of this.file(fileId).chapterIds) {
      const s = this.chapterStats(cid)
      if (s.validated === 0) return this.chapter(cid)
    }
    return undefined
  }

  otherBibles(): OtherBible[] {
    return this.data.otherBibles
  }

  isBibleLoading(id: string) {
    return this.bibleLoading.has(id)
  }

  get status(): SyncStatus {
    const waiting = this.outbox.length
    if (!this.transport.isOnline) return { kind: 'offline', waiting }
    if (this.failure) return { kind: 'failed', waiting, message: this.failure }
    if (this.isSyncing || waiting > 0) return { kind: 'saving' }
    return { kind: 'synced', at: this.lastSyncedAt }
  }

  get isOnline() {
    return this.transport.isOnline
  }

  /** Changes waiting to send, for "Offline, 2 changes waiting". */
  get waitingCount() {
    return this.outbox.length
  }

  get undoEntries(): readonly UndoEntry[] {
    return this.undoList
  }

  // ---------------------------------------------------------------- changing

  private record(label: string, lineIds: string[], orderOf?: string, coalesceKey?: string) {
    const last = this.undoList[0]
    const at = this.now()
    if (coalesceKey && last && !last.stale && last.label === coalesceKey && at - last.at < COALESCE_MS) {
      last.at = at
      return
    }
    const before: Record<string, Line | null> = {}
    for (const id of lineIds) before[id] = this.data.lines[id] ? clone(this.data.lines[id]!) : null
    const entry: UndoEntry = { id: newId('u'), label: coalesceKey ?? label, at, before }
    if (orderOf) entry.orderBefore = { chapterId: orderOf, lineIds: [...this.chapter(orderOf).lineIds] }
    this.undoList.unshift(entry)
    if (this.undoList.length > UNDO_LIMIT) this.undoList.length = UNDO_LIMIT
  }

  private refOf(line: Line) {
    return lineRef(this.chapter(line.chapterId), line)
  }

  private mustLine(lineId: string): Line {
    const l = this.data.lines[lineId]
    if (!l) throw new Error(`No line ${lineId}`)
    return l
  }

  /**
   * Saves the translation as typed. Repeated saves of the same line within two minutes are one undo step and one
   * version in its history. Editing removes validations (the line has changed since anyone checked it).
   */
  editTarget(lineId: string, text: string): Result {
    if (!this.can('editTranslation')) return { ok: false, reason: this.whyNot('editTranslation') }
    const line = this.mustLine(lineId)
    if (line.target === text) return { ok: true }
    this.record('', [lineId], undefined, `Edited ${this.refOf(line)}`)
    const at = this.now()
    const top = line.history[0]
    const history: Version[] =
      top && top.author === this.meId && at - top.at < COALESCE_MS
        ? [{ ...top, text, at }, ...line.history.slice(1)]
        : [{ id: newId('v'), text, author: this.meId, at }, ...line.history]
    this.data.lines[lineId] = { ...line, target: text, isAiDraft: false, validations: [], history }
    this.changed([lineId])
    return { ok: true }
  }

  editSource(lineId: string, text: string): Result {
    if (!this.can('editSource')) return { ok: false, reason: this.whyNot('editSource') }
    const line = this.mustLine(lineId)
    if (line.source === text) return { ok: true }
    this.record('', [lineId], undefined, `Edited the source of ${this.refOf(line)}`)
    this.data.lines[lineId] = { ...line, source: text }
    this.changed([lineId])
    return { ok: true }
  }

  /** Validates, or removes my validation if I already gave one. */
  toggleValidation(lineId: string): Result & { validated?: boolean } {
    const line = this.mustLine(lineId)
    const mine = line.validations.some((v) => v.by === this.meId)
    return mine ? this.unvalidate([lineId]) : this.validate([lineId])
  }

  validate(lineIds: string[]): Result & { validated?: boolean; count?: number } {
    if (!this.can('validate')) return { ok: false, reason: this.whyNot('validate') }
    const writable = lineIds.filter((id) => {
      const l = this.data.lines[id]
      return l && l.target.trim() !== '' && !l.validations.some((v) => v.by === this.meId)
    })
    // The project's "validate your own text" rule, as the server checks it
    const ids = writable.filter((id) => !this.whyNotValidateLine(id))
    if (writable.length > 0 && ids.length === 0) return { ok: false, reason: this.whyNotValidateLine(writable[0]!)! }
    if (ids.length === 0) return { ok: false, reason: 'Nothing to validate: write the translation first.' }
    const first = this.mustLine(ids[0]!)
    this.record(ids.length === 1 ? `Validated ${this.refOf(first)}` : `Validated ${ids.length} lines`, ids)
    const at = this.now()
    for (const id of ids) {
      const l = this.mustLine(id)
      this.data.lines[id] = { ...l, isAiDraft: false, validations: [...l.validations, { by: this.meId, at }] }
    }
    this.changed(ids)
    return { ok: true, validated: true, count: ids.length }
  }

  unvalidate(lineIds: string[]): Result & { validated?: boolean; count?: number } {
    if (!this.can('validate')) return { ok: false, reason: this.whyNot('validate') }
    const ids = lineIds.filter((id) => this.data.lines[id]?.validations.some((v) => v.by === this.meId))
    if (ids.length === 0) return { ok: false, reason: 'None of these have your validation.' }
    const first = this.mustLine(ids[0]!)
    this.record(ids.length === 1 ? `Removed my validation of ${this.refOf(first)}` : `Removed my validation of ${ids.length} lines`, ids)
    for (const id of ids) {
      const l = this.mustLine(id)
      this.data.lines[id] = { ...l, validations: l.validations.filter((v) => v.by !== this.meId) }
    }
    this.changed(ids)
    return { ok: true, validated: false, count: ids.length }
  }

  /**
   * AI drafts for the given lines (empty ones for "Translate", any for "Another AI version"). Drafting needs the
   * server, so it refuses offline instead of waiting.
   */
  draftWithAI(lineIds: string[], mode: 'empty-only' | 'replace'): Result & { count?: number } {
    if (!this.can('draftAI')) return { ok: false, reason: this.whyNot('draftAI') }
    if (!this.transport.isOnline) return { ok: false, reason: 'AI drafting needs a connection. Your other work still saves on this phone.' }
    const draft = this.transport.draft?.bind(this.transport)
    if (!draft) return { ok: false, reason: 'AI drafting for this project runs on a computer for now. Your other work still saves on this phone.' }
    const ids = lineIds.filter((id) => {
      const l = this.data.lines[id]
      return l && (mode === 'replace' || l.target.trim() === '')
    })
    if (ids.length === 0) return { ok: false, reason: 'These lines already have a translation.' }
    this.record(ids.length === 1 ? `AI drafted ${this.refOf(this.mustLine(ids[0]!))}` : `AI drafted ${ids.length} lines`, ids)
    const at = this.now()
    for (const id of ids) {
      const l = this.mustLine(id)
      const text = draft(l.source, l.target, mode === 'replace')
      this.data.lines[id] = { ...l, target: text, isAiDraft: true, validations: [], history: [{ id: newId('v'), text, author: 'ai', at }, ...l.history] }
    }
    this.changed(ids)
    return { ok: true, count: ids.length }
  }

  /**
   * A new thread on the line, or (with `parentId`) a reply in one. Saved on the phone at once and marked waiting
   * until the server has it. The id is the server's own shape, so a reply to it or an edit of it before it is sent
   * still finds it there.
   */
  addComment(lineId: string, text: string, parentId?: string): Result {
    if (!this.can('comment')) return { ok: false, reason: this.whyNot('comment') }
    const line = this.mustLine(lineId)
    const body = text.trim()
    if (body === '') return { ok: false, reason: 'Write a comment first.' }
    const threads = threadsOf(line)
    if (parentId && !threads.some((t) => t.head.id === parentId)) return { ok: false, reason: 'That thread is gone.' }
    this.record(parentId ? `Replied on ${this.refOf(line)}` : `Commented on ${this.refOf(line)}`, [lineId])
    // Old flat lists become threads now, so the new message has a clear place
    const base = this.explicitThreads(line)
    const comment: Comment = { id: uuidv7(this.now()), author: this.meId, at: this.now(), text: body, parentId: parentId ?? null, pending: true }
    if (!parentId) comment.forTranslation = line.target
    const comments = [...base, comment]
    this.data.lines[lineId] = { ...line, comments, commentsResolved: this.allResolved(comments) }
    this.changed([lineId])
    return { ok: true }
  }

  /** Comments with their thread places written out (an old flat list: the first message is the thread). */
  private explicitThreads(line: Line): Comment[] {
    if (!line.comments.some((c) => c.parentId === undefined)) return line.comments
    const [head, ...rest] = line.comments
    if (!head) return []
    return [{ ...head, parentId: null, resolved: head.resolved ?? line.commentsResolved }, ...rest.map((c) => ({ ...c, parentId: head.id }))]
  }

  private allResolved(comments: Comment[]) {
    const heads = comments.filter((c) => !c.parentId)
    return heads.length > 0 && heads.every((c) => c.resolved)
  }

  private findComment(lineId: string, commentId: string) {
    const line = this.data.lines[lineId]
    return line?.comments.find((c) => c.id === commentId)
  }

  /** Resolving a thread: its author needs only the comment floor; anyone else needs the higher one. */
  canResolveThread(lineId: string, headId: string) {
    const head = this.findComment(lineId, headId)
    return this.can(!head || head.author === this.meId ? 'comment' : 'resolveOthersComments')
  }

  /** Editing: only your own words (the server lets Maintainers edit anyone's; the phone keeps to your own). */
  canEditComment(lineId: string, commentId: string) {
    const c = this.findComment(lineId, commentId)
    return !!c && !c.deleted && c.author === this.meId && this.can('comment')
  }

  /** Deleting: your own messages, or anyone's for a Maintainer and above (the server's rule). */
  canDeleteComment(lineId: string, commentId: string) {
    const c = this.findComment(lineId, commentId)
    return !!c && !c.deleted && (c.author === this.meId ? this.can('comment') : atLeast(this.me.role, 'maintainer'))
  }

  /** A whole resolved thread: Maintainers and above. */
  canDeleteThread(lineId: string, headId: string) {
    const c = this.findComment(lineId, headId)
    return !!c && !!c.resolved && atLeast(this.me.role, 'maintainer')
  }

  setThreadResolved(lineId: string, headId: string, resolved: boolean): Result {
    if (!this.canResolveThread(lineId, headId)) {
      const head = this.findComment(lineId, headId)
      return { ok: false, reason: this.whyNot(!head || head.author === this.meId ? 'comment' : 'resolveOthersComments') }
    }
    const line = this.mustLine(lineId)
    this.record(`${resolved ? 'Resolved' : 'Reopened'} a thread on ${this.refOf(line)}`, [lineId])
    const comments = this.explicitThreads(line).map((c) => (c.id === headId ? { ...c, resolved, pending: true } : c))
    this.data.lines[lineId] = { ...line, comments, commentsResolved: this.allResolved(comments) }
    this.changed([lineId])
    return { ok: true }
  }

  /** Resolves every open thread on the line (the line's ⋯ → Resolve). */
  resolveComments(lineId: string): Result {
    const line = this.mustLine(lineId)
    const open = threadsOf(line).filter((t) => !t.head.resolved)
    if (open.length === 0) return { ok: true }
    for (const t of open) if (!this.canResolveThread(lineId, t.head.id)) return this.setThreadResolved(lineId, t.head.id, true)
    this.record(`Resolved the thread on ${this.refOf(line)}`, [lineId])
    const ids = new Set(open.map((t) => t.head.id))
    const comments = this.explicitThreads(line).map((c) => (ids.has(c.id) ? { ...c, resolved: true, pending: true } : c))
    this.data.lines[lineId] = { ...line, comments, commentsResolved: true }
    this.changed([lineId])
    return { ok: true }
  }

  editComment(lineId: string, commentId: string, text: string): Result {
    if (!this.canEditComment(lineId, commentId)) return { ok: false, reason: 'You can edit only your own words.' }
    const body = text.trim()
    if (body === '') return { ok: false, reason: 'Write something, or delete the message instead.' }
    const line = this.mustLine(lineId)
    this.record(`Edited a comment on ${this.refOf(line)}`, [lineId])
    const comments = this.explicitThreads(line).map((c) => (c.id === commentId ? { ...c, text: body, edited: true, pending: true, failed: undefined } : c))
    this.data.lines[lineId] = { ...line, comments }
    this.changed([lineId])
    return { ok: true }
  }

  /** A small extra record kept with this project on the phone (the agent's chat and memory). */
  readExtra<T>(key: string): T | undefined {
    return readStored<T>(this.persist.records, key, this.now())
  }
  writeExtra(key: string, value: unknown) {
    writeStored(this.persist.records, key, value)
  }

  /** Why AI drafting can't run here now, or undefined when it can (the agent's cards say this before Apply). */
  get draftBlocked(): string | undefined {
    if (!this.can('draftAI')) return this.whyNot('draftAI')
    if (!this.transport.isOnline) return 'AI drafting needs a connection. Your other work still saves on this phone.'
    if (!this.transport.draft) return 'AI drafting for this project runs on a computer for now. Your other work still saves on this phone.'
    return undefined
  }

  /**
   * Keep an AI draft (Drafts to check → Keep): a person takes the words as theirs. Keeping isn't validating: the
   * line becomes "Not validated yet" for someone to check.
   */
  keepDrafts(lineIds: string[]): Result & { count?: number } {
    if (!this.can('editTranslation')) return { ok: false, reason: this.whyNot('editTranslation') }
    const ids = lineIds.filter((id) => this.data.lines[id]?.isAiDraft)
    if (ids.length === 0) return { ok: false, reason: 'Those drafts were already checked.' }
    this.record(ids.length === 1 ? `Kept the AI draft of ${this.refOf(this.mustLine(ids[0]!))}` : `Kept ${ids.length} AI drafts`, ids)
    const at = this.now()
    for (const id of ids) {
      const l = this.mustLine(id)
      this.data.lines[id] = { ...l, isAiDraft: false, history: [{ id: newId('v'), text: l.target, author: this.meId, at }, ...l.history] }
    }
    this.changed(ids)
    return { ok: true, count: ids.length }
  }

  /** Throw an AI draft away: the line goes back to what a person last wrote there, or empty. */
  throwAwayDraft(lineId: string): Result {
    if (!this.can('editTranslation')) return { ok: false, reason: this.whyNot('editTranslation') }
    const l = this.mustLine(lineId)
    if (!l.isAiDraft) return { ok: false, reason: 'That draft was already checked.' }
    const before = l.history.find((h) => h.author !== 'ai')
    this.record(`Threw away the AI draft of ${this.refOf(l)}`, [lineId])
    this.data.lines[lineId] = { ...l, target: before?.text ?? '', isAiDraft: false, validations: [] }
    this.changed([lineId])
    return { ok: true }
  }

  /** Another wording for a line from the AI, without changing it (the agent offers it beside the person's words). */
  wordingFor(lineId: string, current: string, another: boolean): string {
    const l = this.mustLine(lineId)
    return this.transport.draft ? this.transport.draft(l.source, current, another) : ''
  }

  /** The server's agent for this project, when there is one (the sample has none: the phone answers itself). */
  get agentBackend() {
    return this.transport.agent
  }

  /**
   * Applies what the server's agent proposed (its card's Apply): each line gets the words, as an AI draft when the
   * agent drafted them, for a person to check. One Undo puts every line back. Lines whose words changed since the
   * agent read them are left alone and counted.
   */
  applyAgentChanges(items: { lineId: string; before: string; text: string; ai: boolean }[], label: string): Result & { count?: number; skipped?: number } {
    if (!this.can('editTranslation')) return { ok: false, reason: this.whyNot('editTranslation') }
    const fresh = items.filter((i) => this.data.lines[i.lineId] && this.data.lines[i.lineId]!.target.trim() === i.before.trim())
    if (fresh.length === 0) return { ok: false, reason: items.length ? 'These lines changed since the agent read them. Ask again.' : 'There’s nothing here the phone can apply.' }
    this.record(label, fresh.map((i) => i.lineId))
    const at = this.now()
    for (const { lineId, text, ai } of fresh) {
      const l = this.mustLine(lineId)
      this.data.lines[lineId] = { ...l, target: text, isAiDraft: ai, validations: [], history: [{ id: newId('v'), text, author: ai ? 'ai' : this.meId, at }, ...l.history] }
    }
    this.changed(fresh.map((i) => i.lineId))
    return { ok: true, count: fresh.length, skipped: items.length - fresh.length }
  }

  /** A person picks the agent's wording for a line: it becomes an AI draft there, for someone to check. */
  useWording(lineId: string, text: string): Result {
    if (!this.can('editTranslation')) return { ok: false, reason: this.whyNot('editTranslation') }
    const l = this.mustLine(lineId)
    this.record(`Used the agent’s wording for ${this.refOf(l)}`, [lineId])
    this.data.lines[lineId] = { ...l, target: text, isAiDraft: true, validations: [], history: [{ id: newId('v'), text, author: 'ai', at: this.now() }, ...l.history] }
    this.changed([lineId])
    return { ok: true }
  }

  /** Undoes the newest change only when it is this one (a card's own Undo never undoes someone's later work). */
  undoIf(label: string): boolean {
    if (this.undoList[0]?.label !== label) return false
    return this.undo() !== undefined
  }

  /** A comment the server refused, sent again as it is (after the person changed it, or as it was). */
  retryComment(lineId: string, commentId: string): Result {
    const line = this.mustLine(lineId)
    if (!line.comments.some((c) => c.id === commentId)) return { ok: false, reason: 'That comment is gone.' }
    this.data.lines[lineId] = { ...line, comments: line.comments.map((c) => (c.id === commentId ? { ...c, pending: true, failed: undefined } : c)) }
    this.changed([lineId])
    return { ok: true }
  }

  /** Leaves "[deleted]" in its place, so the thread still reads in order. Undo brings it back. */
  deleteComment(lineId: string, commentId: string): Result {
    if (!this.canDeleteComment(lineId, commentId)) return { ok: false, reason: 'Your own messages, or Maintainers for anyone’s.' }
    const line = this.mustLine(lineId)
    this.record(`Deleted a comment on ${this.refOf(line)}`, [lineId])
    const comments = this.explicitThreads(line).map((c) => (c.id === commentId ? { ...c, text: '', deleted: true, pending: true } : c))
    this.data.lines[lineId] = { ...line, comments }
    this.changed([lineId])
    return { ok: true }
  }

  deleteThread(lineId: string, headId: string): Result {
    if (!this.canDeleteThread(lineId, headId)) return { ok: false, reason: 'Maintainers delete resolved threads.' }
    const line = this.mustLine(lineId)
    this.record(`Deleted a thread on ${this.refOf(line)}`, [lineId])
    const comments = this.explicitThreads(line).map((c) => (c.id === headId || c.parentId === headId ? { ...c, text: '', deleted: true, pending: true } : c))
    this.data.lines[lineId] = { ...line, comments, commentsResolved: this.allResolved(comments.filter((c) => !c.deleted)) }
    this.changed([lineId])
    return { ok: true }
  }

  /** Every thread in the project, newest activity first, with its line (the Comments page). */
  allThreads() {
    const out: { line: Line; thread: ReturnType<typeof threadsOf>[number]; last: number }[] = []
    for (const line of Object.values(this.data.lines)) {
      for (const thread of threadsOf(line)) {
        if (thread.head.deleted && thread.replies.every((r) => r.deleted)) continue
        out.push({ line, thread, last: Math.max(thread.head.at, ...thread.replies.map((r) => r.at)) })
      }
    }
    return out.sort((a, b) => b.last - a.last)
  }

  /** Puts an earlier version back as the current translation. A person's restore always wins over the AI's. */
  restoreVersion(lineId: string, versionId: string): Result {
    if (!this.can('editTranslation')) return { ok: false, reason: this.whyNot('editTranslation') }
    const line = this.mustLine(lineId)
    const v = line.history.find((h) => h.id === versionId)
    if (!v) return { ok: false, reason: 'That version is gone.' }
    this.record(`Restored a version of ${this.refOf(line)}`, [lineId])
    const at = this.now()
    this.data.lines[lineId] = {
      ...line,
      target: v.text,
      isAiDraft: false,
      validations: [],
      history: [{ id: newId('v'), text: v.text, author: this.meId, at }, ...line.history],
    }
    this.changed([lineId])
    return { ok: true }
  }

  setHidden(lineId: string, isHidden: boolean): Result {
    if (!this.can('hideLine')) return { ok: false, reason: this.whyNot('hideLine') }
    const line = this.mustLine(lineId)
    this.record(`${isHidden ? 'Hid' : 'Showed'} ${this.refOf(line)}`, [lineId])
    this.data.lines[lineId] = { ...line, isHidden }
    this.changed([lineId])
    return { ok: true }
  }

  /**
   * A timed line's new start and end (Edit timestamps), in milliseconds. The website's rule (timecode.ts
   * spanProblem): the end comes after the start, and the start stays between the starts of the lines either side;
   * overlapping a neighbour is allowed.
   */
  setTimes(lineId: string, startMs: number, endMs: number): Result {
    if (!this.can('retime', lineId)) return { ok: false, reason: this.whyNot('retime', lineId) }
    const line = this.mustLine(lineId)
    if (line.startMs === undefined || line.endMs === undefined) return { ok: false, reason: 'This line has no times to change.' }
    const s = Math.round(startMs)
    const e = Math.round(endMs)
    const timed = this.chapterLines(line.chapterId, true).filter((l) => l.startMs !== undefined)
    const at = timed.findIndex((l) => l.id === lineId)
    const problem = spanProblem(s / 1000, e / 1000, { prevStartSec: at > 0 ? timed[at - 1]!.startMs! / 1000 : null, nextStartSec: at >= 0 && at < timed.length - 1 ? timed[at + 1]!.startMs! / 1000 : null })
    if (problem === 'inverted') return { ok: false, reason: 'The end has to come after the start.' }
    if (problem === 'startsBeforePrevious') return { ok: false, reason: 'The start can’t move before the line above starts.' }
    if (problem === 'startsAfterNext') return { ok: false, reason: 'The start can’t move past the start of the line below.' }
    if (s === line.startMs && e === line.endMs) return { ok: true }
    this.record(`Changed the times of ${this.refOf(line)}`, [lineId])
    this.data.lines[lineId] = { ...line, startMs: s, endMs: e }
    this.changed([lineId])
    return { ok: true }
  }

  setLabel(lineId: string, label: string): Result {
    if (!this.can('setLabel')) return { ok: false, reason: this.whyNot('setLabel') }
    const line = this.mustLine(lineId)
    this.record(`Labelled ${this.refOf(line)}`, [lineId])
    this.data.lines[lineId] = { ...line, label: label.trim() || undefined }
    this.changed([lineId])
    return { ok: true }
  }

  insertLine(lineId: string, where: 'above' | 'below'): Result & { lineId?: string } {
    if (!this.can('changeLines')) return { ok: false, reason: this.whyNot('changeLines') }
    const line = this.mustLine(lineId)
    const ch = this.chapter(line.chapterId)
    // The server's shape of line id (file | cell), so the new row is sent with this id (data/structure.ts)
    const id = lineIdOf(ch.fileId, uuidv7(this.now()))
    this.record(`Inserted a line ${where} ${this.refOf(line)}`, [id], ch.id)
    const added: Line = {
      id,
      chapterId: ch.id,
      kind: 'verse',
      verse: line.verse,
      source: '',
      target: '',
      isAiDraft: false,
      validations: [],
      comments: [],
      commentsResolved: false,
      history: [],
      isHidden: false,
      userAdded: true,
      rev: 0,
    }
    this.data.lines[id] = added
    const at = ch.lineIds.indexOf(lineId) + (where === 'below' ? 1 : 0)
    const order = [...ch.lineIds.slice(0, at), id, ...ch.lineIds.slice(at)]
    this.data.chapters[ch.id] = { ...ch, lineIds: order }
    this.changed([id], { chapterId: ch.id, lineIds: order })
    return { ok: true, lineId: id }
  }

  removeLine(lineId: string): Result {
    if (!this.can('changeLines')) return { ok: false, reason: this.whyNot('changeLines') }
    const line = this.mustLine(lineId)
    const ch = this.chapter(line.chapterId)
    this.record(`Removed ${this.refOf(line)}`, [lineId], ch.id)
    delete this.data.lines[lineId]
    const order = ch.lineIds.filter((id) => id !== lineId)
    this.data.chapters[ch.id] = { ...ch, lineIds: order }
    this.changed([lineId], { chapterId: ch.id, lineIds: order })
    return { ok: true }
  }

  /**
   * Split at quotes, as the website does it (quote-split.ts, AQU-1759): the source splits at its top-level quotation
   * marks into narration and speech; the line keeps its id and becomes the first piece, each later piece is a new
   * line after it. Its translation is divided the same way when it splits into the same pieces, else kept whole on
   * the first piece; either way its validation is cleared (what was approved was the whole line).
   */
  splitAtQuotes(lineId: string): Result {
    if (!this.can('changeLines')) return { ok: false, reason: this.whyNot('changeLines') }
    const line = this.mustLine(lineId)
    const { pieces, refusal } = quotePieces(line.source)
    if (pieces.length < 2) return { ok: false, reason: 'This line has no quotation to split at.' }
    if (refusal) return { ok: false, reason: 'Splitting here would cut the line’s markup in half, so it stays one line.' }
    const own = quotePieces(line.target)
    const divided = !!line.target.trim() && own.refusal === null && own.pieces.length === pieces.length && own.pieces.every((p, i) => p.kind === pieces[i]!.kind)
    const ch = this.chapter(line.chapterId)
    const ids = pieces.slice(1).map(() => lineIdOf(ch.fileId, uuidv7(this.now())))
    this.record(`Split ${this.refOf(line)} at quotes`, [lineId, ...ids], ch.id)
    const first = divided ? own.pieces[0]!.text : line.target
    this.data.lines[lineId] = { ...line, source: pieces[0]!.text, target: first, splitTarget: first, validations: [] }
    ids.forEach((id, i) => {
      const words = divided ? own.pieces[i + 1]!.text : ''
      // A piece has no times of its own (the website makes pieces without a span): it isn't sent a retime (#5)
      this.data.lines[id] = { ...line, id, source: pieces[i + 1]!.text, target: words, splitTarget: words, isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: [], label: undefined, splitFrom: lineId, conflict: undefined, remoteChange: undefined, startMs: undefined, endMs: undefined, rev: 0 }
    })
    const at = ch.lineIds.indexOf(lineId) + 1
    const order = [...ch.lineIds.slice(0, at), ...ids, ...ch.lineIds.slice(at)]
    this.data.chapters[ch.id] = { ...ch, lineIds: order }
    this.changed([lineId, ...ids], { chapterId: ch.id, lineIds: order })
    return { ok: true }
  }

  /** Find and replace: each item is a line and its new translation. Replacing removes validation on those lines. */
  replaceTargets(items: { lineId: string; text: string }[]): Result & { count?: number } {
    if (!this.can('replace')) return { ok: false, reason: this.whyNot('replace') }
    if (items.length === 0) return { ok: false, reason: 'Tick at least one match.' }
    this.record(`Replaced in ${plural(items.length, 'line')}`, items.map((i) => i.lineId))
    const at = this.now()
    for (const { lineId, text } of items) {
      const l = this.mustLine(lineId)
      this.data.lines[lineId] = { ...l, target: text, isAiDraft: false, validations: [], history: [{ id: newId('v'), text, author: this.meId, at }, ...l.history] }
    }
    this.changed(items.map((i) => i.lineId))
    return { ok: true, count: items.length }
  }

  /**
   * Brings in a translation file's words (area 9, q226): each chosen line gets them as a person's words, not
   * validated yet; one Undo puts every line back. Validated lines are only touched when the person chose them.
   */
  importTranslation(items: { lineId: string; text: string }[], fileName: string): Result & { count?: number } {
    if (!this.can('editTranslation')) return { ok: false, reason: this.whyNot('editTranslation') }
    if (items.length === 0) return { ok: false, reason: 'Tick at least one line.' }
    this.record(`Imported ${plural(items.length, 'line')} from ${fileName}`, items.map((i) => i.lineId))
    const at = this.now()
    for (const { lineId, text } of items) {
      const l = this.mustLine(lineId)
      this.data.lines[lineId] = { ...l, target: text, isAiDraft: false, validations: [], history: [{ id: newId('v'), text, author: this.meId, at }, ...l.history] }
    }
    this.changed(items.map((i) => i.lineId))
    return { ok: true, count: items.length }
  }

  /** Clears "carol changed this" once I've looked at the line. Not an undoable change and not sent. */
  markSeen(lineId: string) {
    const l = this.data.lines[lineId]
    if (!l?.remoteChange) return
    this.data.lines[lineId] = { ...l, remoteChange: undefined }
    this.scheduleSave()
    this.emit()
  }

  // ---------------------------------------------------------------- two people, one line

  /** Words the editor opened on, per line it has open (beginEdit): a change made in it is made over these. */
  private editBase = new Map<string, { head: string | null; target: string }>()
  private live: LiveHold | undefined

  private madeOver(lineId: string): Partial<ChangeMadeOver> {
    // The words the editor opened on, over the rest of the server's copy now (times, hidden, label, source)
    return { ...this.transport.baseOf?.(lineId), ...this.editBase.get(lineId) }
  }

  /** The open project's Live socket (session.ts): the editor's hold on its line goes through it. */
  attachLive(live: LiveHold | undefined) {
    this.live = live
  }

  /**
   * The editor opened on a line: remembers the words it opened on (an edit made in it is chained on them, so if
   * someone else's edit lands first, mine shows as a conflict instead of silently replacing theirs), holds the line
   * so others see "<me> is editing" (as the website does), and says who else holds it, if anyone: then the editor
   * should open read-only with "<them> is editing this line".
   */
  beginEdit(lineId: string): { heldBy?: string } {
    const line = this.data.lines[lineId]
    if (!line) return {}
    const waiting = this.outbox.some((e) => e.lineId === lineId)
    const base = this.transport.baseOf?.(lineId)
    if (base && !waiting) this.editBase.set(lineId, { head: base.head, target: base.target })
    const { fileId, cellId } = splitLineId(lineId)
    this.live?.setPresence({ fileId, cellId })
    const heldBy = this.editingBy(lineId)
    if (!heldBy && this.can('editTranslation')) this.live?.claim(cellId)
    return heldBy ? { heldBy } : {}
  }

  /** The editor closed: lets go of the line. */
  endEdit(lineId?: string) {
    if (lineId) this.editBase.delete(lineId)
    else this.editBase.clear()
    this.live?.release()
    if (lineId) this.live?.setPresence({ fileId: splitLineId(lineId).fileId })
  }

  /** Who else is editing this line right now (from Live), for "Anna is editing this line". */
  editingBy(lineId: string): string | undefined {
    const by = this.othersEditing[splitLineId(lineId).cellId]
    return by && by !== this.meId ? by : undefined
  }

  /** Lines where my change lost to someone else's, newest first (a toast can say "2 lines changed under you"). */
  conflicts(): Line[] {
    return Object.values(this.data.lines)
      .filter((l) => l.conflict)
      .sort((a, b) => b.conflict!.at - a.conflict!.at)
  }

  /** "Use mine": my lost words become the line's translation, sent on top of theirs. Theirs stays in the history. */
  useMyVersion(lineId: string): Result {
    const line = this.mustLine(lineId)
    const c = line.conflict
    if (!c) return { ok: false, reason: 'There’s nothing to put back here.' }
    if (c.kind === 'validation') {
      this.data.lines[lineId] = { ...line, conflict: undefined }
      const r = this.validate([lineId])
      if (!r.ok) this.data.lines[lineId] = { ...this.data.lines[lineId]!, conflict: c }
      this.emit()
      return r.ok ? { ok: true } : r
    }
    this.editBase.delete(lineId)
    this.data.lines[lineId] = { ...line, conflict: undefined }
    const r = this.editTarget(lineId, c.mine)
    if (!r.ok) {
      this.data.lines[lineId] = { ...this.data.lines[lineId]!, conflict: c }
      this.emit()
    }
    return r
  }

  /** Keep theirs: the note goes; my words stay in the line's history (Restore this version brings them back). */
  dismissConflict(lineId: string) {
    const l = this.data.lines[lineId]
    if (!l?.conflict) return
    this.data.lines[lineId] = { ...l, conflict: undefined }
    this.scheduleSave()
    this.emit()
  }

  /**
   * Undoes the last change. Refused (with a note) when someone else has changed one of its lines since: putting the
   * old copy back would overwrite their work.
   */
  undo(): UndoEntry | undefined {
    const entry = this.undoList.shift()
    if (!entry) return undefined
    if (entry.stale) {
      this.notice('Someone changed this line since; undo would overwrite it.')
      this.emit()
      return undefined
    }
    const ids = Object.keys(entry.before)
    for (const id of ids) {
      const before = entry.before[id]
      if (before) this.data.lines[id] = clone(before)
      else delete this.data.lines[id]
    }
    if (entry.orderBefore) {
      const ch = this.chapter(entry.orderBefore.chapterId)
      this.data.chapters[ch.id] = { ...ch, lineIds: [...entry.orderBefore.lineIds] }
    }
    this.changed(ids, entry.orderBefore)
    return entry
  }

  /** Undoes every change down to and including this one (Undo history → Undo to here). */
  undoTo(entryId: string) {
    const index = this.undoList.findIndex((e) => e.id === entryId)
    for (let i = 0; i <= index; i++) this.undo()
  }

  updateSettings(patch: Partial<PhoneSettings>) {
    this.settings = { ...this.settings, ...patch }
    writeStored(this.persist.records, SETTINGS_KEY, this.settings)
    this.emit()
  }

  // ---------------------------------------------------------------- sync

  private scheduleSync(delay: number) {
    if (this.disposed) return
    if (this.syncTimer !== undefined) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined
      void this.syncNow()
    }, delay)
  }

  private round: Promise<void> | undefined

  /**
   * Pull to refresh (and Sync now): waits for a round already on the way, then runs a fresh one, which re-asks the
   * server if the phone thinks it's offline, sends what is waiting and reads every change since the last pull. It
   * resolves when that work is done, with what went wrong if anything did, so a spinner ends with the real outcome.
   */
  async refreshNow(): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.disposed) return { ok: false, reason: 'This project is closed.' }
    while (this.round) await this.round
    await this.syncNow()
    if (!this.transport.isOnline) return { ok: false, reason: 'No connection: the server didn’t answer. Your work is saved on this phone and sends when it’s back.' }
    if (this.failure) return { ok: false, reason: `Couldn’t refresh: ${this.failure}` }
    return { ok: true }
  }

  /** Sends what is waiting and brings in others' changes. Safe to call any time; never throws. */
  syncNow(): Promise<void> {
    return this.requestRound()
  }

  /**
   * Live (data/live.ts): someone else changed these files. One round that sends what is waiting and reads just these
   * files' changes (and comments), after any round already on the way.
   */
  pullFiles(fileIds: string[]): Promise<void> {
    return this.requestRound(fileIds)
  }

  /** What has been asked for and not yet read: every file, or these. */
  private wanted: Set<string> | 'all' | undefined

  /**
   * Every sync request joins one queue, so none is lost: a request made while a round runs is served by one more
   * round after it (a full sync asked for during Live's read of one file still reads everything), and requests made
   * meanwhile are joined into that one round. Resolves when the rounds covering this request are done.
   */
  private requestRound(fileIds?: string[]): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (!fileIds) this.wanted = 'all'
    else if (this.wanted !== 'all') {
      const w = this.wanted ?? new Set<string>()
      for (const f of fileIds) w.add(f)
      this.wanted = w
    }
    if (this.round) return this.round
    const round = (async () => {
      while (this.wanted !== undefined && !this.disposed) {
        const take = this.wanted
        this.wanted = undefined
        await this.syncRound(take === 'all' ? undefined : [...take])
      }
    })().finally(() => {
      if (this.round === round) this.round = undefined
    })
    this.round = round
    return round
  }

  /** Lines someone else is editing right now (cell id → who), from Live; the line shows it. */
  othersEditing: Record<string, string> = {}

  setOthersEditing(map: Record<string, string>) {
    const a = Object.entries(this.othersEditing)
    if (a.length === Object.keys(map).length && a.every(([k, v]) => map[k] === v)) return
    this.othersEditing = map
    this.emit()
  }

  /** Others' changes (and my own coming back) over the phone's copy: from a sync round or straight off Live. */
  private applyRemote(remote_: PushResult['remote'], lost: Set<string> = new Set()) {
    for (const { line: remote, by } of remote_) {
      // A lost line already shows the winner (lostTo)
      if (lost.has(remote.id) && remote.target !== undefined) continue
      const local = this.data.lines[remote.id]
      const isWaiting = this.outbox.some((e) => e.lineId === remote.id)
      if (!local) continue
      if (remote.comments && remote.target === undefined) {
        // The server's comments (new ones, edits, resolves), except mine that are still waiting: those win until sent.
        // No "changed by" mark.
        const mine = new Map(local.comments.filter((c) => c.pending || c.failed).map((c) => [c.id, c]))
        const ids = new Set(remote.comments.map((c) => c.id))
        const texts = new Set(remote.comments.map((c) => `${c.author}|${c.text}`))
        const merged = remote.comments.map((c) => mine.get(c.id) ?? c)
        const keep = local.comments.filter((c) => !ids.has(c.id) && (c.pending || c.failed || c.parentId === undefined) && !texts.has(`${c.author}|${c.text}`))
        const comments = [...merged, ...keep].sort((a, b) => a.at - b.at)
        this.data.lines[remote.id] = { ...local, comments, commentsResolved: this.allResolved(comments) }
        continue
      }
      if (by === '') {
        // My own change coming back from the server: keep its copy, nothing to tell
        if (!isWaiting) this.data.lines[remote.id] = { ...local, ...remote }
        continue
      }
      // Undoing an earlier change to this line would now overwrite theirs
      for (const u of this.undoList) if (remote.id in u.before) u.stale = true
      if (isWaiting) {
        // My unsent change wins; mark the line so I know someone else touched it too
        this.data.lines[remote.id] = { ...local, remoteChange: { by, at: this.now() } }
      } else {
        // A transport may send only the fields that changed; the rest of the line stays as the phone has it
        const history = remote.target !== undefined && remote.target !== local.target && !remote.history
          ? [{ id: newId('v'), text: remote.target, author: by, at: this.now() }, ...local.history]
          : (remote.history ?? local.history)
        this.data.lines[remote.id] = { ...local, ...remote, history, remoteChange: { by, at: this.now() } }
      }
    }
  }

  /**
   * Live: someone else's change arrived with the cell's rows (data/live.ts): it shows now, without a read. A line
   * with my change still waiting keeps mine and is marked; when mine goes, the server decides (first edit wins).
   * False when the file's lines aren't on the phone (Live then reads the file instead).
   */
  applyLive(fileId: string, rows: import('./cells').CellRow[], by?: string): boolean {
    if (this.disposed) return true
    const remote = (this.transport as { applyRows?: (f: string, r: typeof rows, b?: string) => PushResult['remote'] | undefined }).applyRows?.(fileId, rows, by)
    if (!remote) return false
    if (remote.length === 0) return true
    this.applyRemote(remote)
    this.scheduleSave()
    this.emit()
    return true
  }

  private async syncRound(onlyFiles?: string[]): Promise<void> {
    if (this.isSyncing || this.disposed) return
    if (!this.transport.isOnline) {
      this.emit()
      // Retry (and pull to refresh) really asks: the server may be back although nothing has said so yet
      if (!this.transport.recheck || !(await this.transport.recheck()) || this.isSyncing || this.disposed) return
    }
    this.isSyncing = true
    this.emit()
    const sending = [...this.outbox]
    try {
      const result = await this.transport.push(sending, onlyFiles)
      // Drop what was sent, unless it changed again while sending
      this.outbox = this.outbox.filter((e) => !sending.some((s) => s.lineId === e.lineId && s.queuedAt === e.queuedAt))
      // A line I typed on again while it was being sent: that change builds on the edit that just went in (it was
      // made over the same words), not on the words before it; otherwise I'd conflict with myself
      for (const [id, base] of Object.entries(result.mine ?? {})) {
        const sent = sending.find((e) => e.lineId === id)
        const i = this.outbox.findIndex((e) => e.lineId === id)
        if (sent && i >= 0 && this.outbox[i]!.baseHead === sent.baseHead) this.outbox[i] = { ...this.outbox[i]!, baseHead: base.head, baseTarget: base.target }
      }
      // The same for the line's times, hiding and label: a field the sent change set is now what a change still
      // waiting is made over (else it would send it again over a computer's newer change). A field it didn't touch
      // keeps what it was made over.
      for (const [id] of Object.entries(result.accepted)) {
        const sent = sending.find((e) => e.lineId === id)
        const i = this.outbox.findIndex((e) => e.lineId === id)
        const now = this.transport.baseOf?.(id)
        if (!sent?.line || i < 0 || !now) continue
        const w = { ...this.outbox[i]! }
        const span = sent.line.startMs !== undefined && sent.line.endMs !== undefined ? `${sent.line.startMs}-${sent.line.endMs}` : undefined
        const sentSpan = sent.baseSpan === undefined ? undefined : sent.baseSpan ? `${sent.baseSpan.startMs}-${sent.baseSpan.endMs}` : ''
        if (sent.baseSpan !== undefined && span !== undefined && span !== sentSpan) w.baseSpan = now.span ?? null
        if (sent.baseHidden !== undefined && sent.line.isHidden !== sent.baseHidden) w.baseHidden = now.hidden
        if (sent.baseLabel !== undefined && (sent.line.label?.trim() ?? '') !== sent.baseLabel) w.baseLabel = now.label
        if (sent.baseSource !== undefined && sent.line.source !== sent.baseSource) w.baseSource = now.source
        this.outbox[i] = w
      }
      for (const { lineId, reason, textSaved, part } of result.refused ?? []) {
        const l = this.data.lines[lineId]
        const ref = l ? this.refOf(l) : 'a line'
        if (textSaved) {
          // Only a part of my change was refused (my validation, new times, hiding, the label, where a new line
          // sits): the rest is on the server. The line shows what the server has for that part (the transport
          // sends it back as a remote line)
          const what = { validation: 'Your validation', timing: 'The new times', hidden: 'Hiding or showing', label: 'The label', order: 'The place', voice: 'The voice' }[part ?? 'validation']
          this.notice(`${what} of ${ref} wasn’t saved: ${reason} The rest was saved.`)
          if ((part ?? 'validation') === 'validation' && l && !this.outbox.some((e) => e.lineId === lineId)) this.data.lines[lineId] = { ...l, validations: l.validations.filter((v) => v.by !== this.meId) }
          continue
        }
        this.notice(`The server refused your change to ${ref}: ${reason} It stays on this phone only.`)
        if (l && l.comments.some((c) => c.pending)) {
          this.data.lines[lineId] = { ...l, comments: l.comments.map((c) => (c.pending ? { ...c, pending: false, failed: reason } : c)) }
        }
      }
      const lost = new Set<string>()
      for (const c of result.conflicts ?? []) {
        lost.add(c.lineId)
        this.lostTo(c)
      }
      for (const [id, rev] of Object.entries(result.accepted)) {
        // My edit went in: the editor still open on this line now builds on it
        const mine = result.mine?.[id]
        if (this.editBase.has(id) && !lost.has(id) && mine) this.editBase.set(id, mine)
        const l = this.data.lines[id]
        const stillWaiting = this.outbox.some((e) => e.lineId === id)
        if (l) this.data.lines[id] = { ...l, rev, comments: stillWaiting ? l.comments : l.comments.map((c) => (c.pending ? { ...c, pending: false, failed: undefined } : c)) }
      }
      this.applyRemote(result.remote, lost)
      this.failure = undefined
      this.lastSyncedAt = this.now()
    } catch (error) {
      this.failure = this.transport.isOnline ? (error instanceof Error ? error.message : 'Sync failed') : undefined
    } finally {
      this.isSyncing = false
      // Closed while this round was on the way: what came back is dropped (the next open reads it again) and nothing
      // is written, so this old copy never lands over the storage of a project opened since
      if (this.disposed) return
      // Project copy first, then the shorter outbox: a sent edit must be in one or the other at every moment
      this.flush()
      this.saveOutbox()
      this.emit()
      if (this.outbox.length > 0 && this.transport.isOnline && !this.failure) this.scheduleSync(SYNC_DELAY_MS)
    }
  }

  /**
   * My change to a line lost to someone else's (PushResult.conflicts): the line shows theirs, with "<them> changed
   * this" and my words kept on it (conflict.mine, and in the history marked lost). Never silently dropped. If I've
   * typed again since it was sent, the newer change is still waiting and decides on its own next round.
   */
  private lostTo(c: NonNullable<PushResult['conflicts']>[number]) {
    const l = this.data.lines[c.lineId]
    if (!l) return
    const at = this.now()
    const by = c.theirs?.by && c.theirs.by !== this.meId ? c.theirs.by : 'Someone else'
    const conflict: LineConflict = { kind: c.kind, mine: c.mine, by, at }
    for (const u of this.undoList) if (c.lineId in u.before) u.stale = true
    this.editBase.delete(c.lineId)
    const ref = this.refOf(l)
    if (this.outbox.some((e) => e.lineId === c.lineId)) {
      this.data.lines[c.lineId] = { ...l, conflict }
    } else if (c.kind === 'validation') {
      const t = c.theirs
      this.data.lines[c.lineId] = {
        ...l,
        ...(t ? { target: t.target, isAiDraft: t.isAiDraft, validations: t.validated ? l.validations.filter((v) => v.by !== this.meId) : [] } : { validations: l.validations.filter((v) => v.by !== this.meId) }),
        history: t && t.target !== l.target ? [{ id: t.headId ?? newId('v'), text: t.target, author: t.isAiDraft ? 'ai' : by, at }, ...l.history] : l.history,
        conflict,
        remoteChange: { by, at },
      }
    } else {
      const t = c.theirs
      // My version stays in the one history, marked lost, under theirs
      const history = l.history.map((h, i) => (i === 0 && h.author === this.meId && h.text === c.mine ? { ...h, lost: true as const } : h))
      if (!history.some((h) => h.lost && h.text === c.mine)) history.unshift({ id: newId('v'), text: c.mine, author: this.meId, at, lost: true })
      if (t) history.unshift({ id: t.headId ?? newId('v'), text: t.target, author: t.isAiDraft ? 'ai' : by, at })
      this.data.lines[c.lineId] = {
        ...l,
        ...(t ? { target: t.target, isAiDraft: t.isAiDraft, validations: t.validated ? [{ by, at }] : [] } : {}),
        history,
        conflict,
        remoteChange: { by, at },
      }
    }
    this.notice(
      c.kind === 'validation'
        ? `${by} changed ${ref} before your validation was sent. Check the new words and validate again.`
        : `${by} changed ${ref} at the same moment. Theirs was kept; your words are saved on the line.`,
    )
  }

  /** Other Bibles → Load: downloads in the background; the sheet shows "Loading…" meanwhile. */
  loadBible(id: string): Result {
    const bible = this.data.otherBibles.find((b) => b.id === id)
    if (!bible || bible.verses || this.bibleLoading.has(id)) return { ok: true }
    if (!this.transport.isOnline) return { ok: false, reason: 'Loading this Bible needs a connection.' }
    this.bibleLoading.add(id)
    this.emit()
    this.transport
      .downloadBible(id)
      .then((verses) => {
        this.data.otherBibles = this.data.otherBibles.map((b) => (b.id === id ? { ...b, verses } : b))
      })
      .catch(() => undefined)
      .finally(() => {
        this.bibleLoading.delete(id)
        this.scheduleSave()
        this.emit()
      })
    return { ok: true }
  }

  /** Sample only: act as another person, to see the Viewer and Contributor screens. */
  actAs(personId: string) {
    this.meId = personId
    this.emit()
  }

  /** Sample only: change a person's role. */
  setRole(personId: string, role: Role) {
    this.data.people = this.data.people.map((p) => (p.id === personId ? { ...p, role } : p))
    this.scheduleSave()
    this.emit()
  }
}
