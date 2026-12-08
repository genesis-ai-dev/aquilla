// The phone's project store. Local first: every change applies to the copy on the phone at once, goes into the
// undo list, and waits in the outbox; a background sync sends the outbox whenever there is a connection. No method
// a screen calls waits on the network, so typing, validating, commenting and undo all work offline.

import { can, whyNot, type Action } from './permissions'
import type { KeyValueStorage } from './storage'
import type { SyncTransport } from './transport'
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
  type Role,
  type SyncStatus,
  type UndoEntry,
  type Version,
} from './types'
import { toOrrin } from './orrin'

// Three keys, so a keystroke never rewrites the whole project: the outbox and the settings are small and written at
// once (an edit is on disk before the next frame, even if the app is closed right after); the project copy can be
// large and is written a moment later. On launch, waiting changes are laid back over the project copy, so an edit
// made just before the app closed is there even when the project copy missed it.
export const PROJECT_KEY = 'aquilla.project.v1'
export const OUTBOX_KEY = 'aquilla.outbox.v1'
export const SETTINGS_KEY = 'aquilla.settings.v1'
const SAVE_DELAY_MS = 300
const SYNC_DELAY_MS = 700
const COALESCE_MS = 2 * 60 * 1000
const UNDO_LIMIT = 100

type PersistedProject = { data: ProjectData; me: string }

export type ChapterStats = { total: number; validated: number; translated: number; ai: number; empty: number; hidden: number }

export type Result = { ok: true } | { ok: false; reason: string }

let idCounter = 0
function newId(prefix: string) {
  idCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Reads a stored JSON value; a missing or unreadable value gives undefined (the app starts clean, never crashes). */
function readJson<T>(storage: KeyValueStorage, key: string): T | undefined {
  try {
    const raw = storage.get(key)
    return raw === undefined ? undefined : (JSON.parse(raw) as T)
  } catch {
    return undefined
  }
}

export class ProjectStore {
  private data: ProjectData
  private outbox: OutboxEntry[]
  private undoList: UndoEntry[] = []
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

  constructor(
    initial: ProjectData,
    me: string,
    private readonly transport: SyncTransport,
    private readonly storage: KeyValueStorage,
    private readonly now: () => number = () => Date.now(),
  ) {
    const saved = readJson<PersistedProject>(storage, PROJECT_KEY)
    this.data = saved?.data ?? clone(initial)
    this.meId = saved?.me ?? me
    this.outbox = readJson<OutboxEntry[]>(storage, OUTBOX_KEY) ?? []
    this.settings = { ...defaultSettings, ...readJson<Partial<PhoneSettings>>(storage, SETTINGS_KEY) }
    for (const entry of this.outbox) {
      if (entry.line) this.data.lines[entry.lineId] = clone(entry.line)
      else delete this.data.lines[entry.lineId]
      const chapter = entry.order ? this.data.chapters[entry.order.chapterId] : undefined
      if (chapter && entry.order) this.data.chapters[chapter.id] = { ...chapter, lineIds: [...entry.order.lineIds] }
    }
    // The first launch keeps the downloaded project on the phone straight away
    if (!saved) this.saveProject()
    this.lastSyncedAt = this.now()
    transport.onConnectivityChange((isOnline) => {
      this.emit()
      if (isOnline) this.scheduleSync(0)
    })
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

  private changed(lineIds: string[], order?: OutboxEntry['order']) {
    const at = this.now()
    for (const id of lineIds) {
      const line = this.data.lines[id]
      const existing = this.outbox.findIndex((e) => e.lineId === id)
      const entry: OutboxEntry = {
        lineId: id,
        line: line ? clone(line) : null,
        order: order ?? (existing >= 0 ? this.outbox[existing]!.order : undefined),
        baseRev: line?.rev ?? 0,
        queuedAt: at,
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
    this.storage.set(OUTBOX_KEY, JSON.stringify(this.outbox))
  }

  private saveProject() {
    const p: PersistedProject = { data: this.data, me: this.meId }
    this.storage.set(PROJECT_KEY, JSON.stringify(p))
  }

  private scheduleSave() {
    if (this.saveTimer !== undefined) return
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

  can(action: Action) {
    return can(this.me.role, action)
  }

  /** The (i) text for something I can't do, naming people who can. */
  whyNot(action: Action) {
    const who = this.data.people.filter((p) => p.id !== this.meId && can(p.role, action)).map((p) => p.name)
    return whyNot(action, who)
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
    if (coalesceKey && last && last.label === coalesceKey && at - last.at < COALESCE_MS) {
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
    const ids = lineIds.filter((id) => {
      const l = this.data.lines[id]
      return l && l.target.trim() !== '' && !l.validations.some((v) => v.by === this.meId)
    })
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
    const ids = lineIds.filter((id) => {
      const l = this.data.lines[id]
      return l && (mode === 'replace' || l.target.trim() === '')
    })
    if (ids.length === 0) return { ok: false, reason: 'These lines already have a translation.' }
    this.record(ids.length === 1 ? `AI drafted ${this.refOf(this.mustLine(ids[0]!))}` : `AI drafted ${ids.length} lines`, ids)
    const at = this.now()
    for (const id of ids) {
      const l = this.mustLine(id)
      // The sample's "AI": the Orrin rule, with a word moved when asked for another version
      let text = toOrrin(l.source)
      if (mode === 'replace' && text === l.target) text = text.split(' ').reverse().join(' ')
      this.data.lines[id] = { ...l, target: text, isAiDraft: true, validations: [], history: [{ id: newId('v'), text, author: 'ai', at }, ...l.history] }
    }
    this.changed(ids)
    return { ok: true, count: ids.length }
  }

  addComment(lineId: string, text: string): Result {
    if (!this.can('comment')) return { ok: false, reason: 'Viewers cannot perform this action. You need at least Commenter access.' }
    const line = this.mustLine(lineId)
    const body = text.trim()
    if (body === '') return { ok: false, reason: 'Write a comment first.' }
    this.record(`Commented on ${this.refOf(line)}`, [lineId])
    this.data.lines[lineId] = {
      ...line,
      commentsResolved: false,
      comments: [...line.comments, { id: newId('c'), author: this.meId, at: this.now(), text: body }],
    }
    this.changed([lineId])
    return { ok: true }
  }

  resolveComments(lineId: string): Result {
    if (!this.can('comment')) return { ok: false, reason: this.whyNot('comment') }
    const line = this.mustLine(lineId)
    this.record(`Resolved the thread on ${this.refOf(line)}`, [lineId])
    this.data.lines[lineId] = { ...line, commentsResolved: true }
    this.changed([lineId])
    return { ok: true }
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

  setLabel(lineId: string, label: string): Result {
    if (!this.can('editTranslation')) return { ok: false, reason: this.whyNot('editTranslation') }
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
    const id = newId(`${ch.id}.added`)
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

  /** Splits the source at its first quotation, into the words before it and the quotation itself. */
  splitAtQuotes(lineId: string): Result {
    if (!this.can('changeLines')) return { ok: false, reason: this.whyNot('changeLines') }
    const line = this.mustLine(lineId)
    const at = line.source.search(/[“"]/)
    if (at <= 0) return { ok: false, reason: 'This line has no quotation to split at.' }
    const ch = this.chapter(line.chapterId)
    const id = newId(`${ch.id}.split`)
    this.record(`Split ${this.refOf(line)} at quotes`, [lineId, id], ch.id)
    this.data.lines[lineId] = { ...line, source: line.source.slice(0, at).trim(), validations: [] }
    this.data.lines[id] = { ...line, id, source: line.source.slice(at).trim(), target: '', isAiDraft: false, validations: [], comments: [], history: [], rev: 0 }
    const i = ch.lineIds.indexOf(lineId) + 1
    const order = [...ch.lineIds.slice(0, i), id, ...ch.lineIds.slice(i)]
    this.data.chapters[ch.id] = { ...ch, lineIds: order }
    this.changed([lineId, id], { chapterId: ch.id, lineIds: order })
    return { ok: true }
  }

  /** Find and replace: each item is a line and its new translation. Replacing removes validation on those lines. */
  replaceTargets(items: { lineId: string; text: string }[]): Result & { count?: number } {
    if (!this.can('replace')) return { ok: false, reason: this.whyNot('replace') }
    if (items.length === 0) return { ok: false, reason: 'Tick at least one match.' }
    this.record(`Replaced in ${items.length} lines`, items.map((i) => i.lineId))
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

  undo(): UndoEntry | undefined {
    const entry = this.undoList.shift()
    if (!entry) return undefined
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
    this.storage.set(SETTINGS_KEY, JSON.stringify(this.settings))
    this.emit()
  }

  // ---------------------------------------------------------------- sync

  private scheduleSync(delay: number) {
    if (this.syncTimer !== undefined) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined
      void this.syncNow()
    }, delay)
  }

  /** Sends what is waiting and brings in others' changes. Safe to call any time; never throws. */
  async syncNow(): Promise<void> {
    if (this.isSyncing) return
    if (!this.transport.isOnline) {
      this.emit()
      return
    }
    this.isSyncing = true
    this.emit()
    const sending = [...this.outbox]
    try {
      const result = await this.transport.push(sending)
      // Drop what was sent, unless it changed again while sending
      this.outbox = this.outbox.filter((e) => !sending.some((s) => s.lineId === e.lineId && s.queuedAt === e.queuedAt))
      for (const [id, rev] of Object.entries(result.accepted)) {
        const l = this.data.lines[id]
        if (l) this.data.lines[id] = { ...l, rev }
      }
      for (const { line: remote, by } of result.remote) {
        const local = this.data.lines[remote.id]
        const isWaiting = this.outbox.some((e) => e.lineId === remote.id)
        if (!local) continue
        if (isWaiting) {
          // My unsent change wins; mark the line so I know someone else touched it too
          this.data.lines[remote.id] = { ...local, remoteChange: { by, at: this.now() } }
        } else {
          this.data.lines[remote.id] = { ...remote, remoteChange: { by, at: this.now() } }
        }
      }
      this.failure = undefined
      this.lastSyncedAt = this.now()
    } catch (error) {
      this.failure = this.transport.isOnline ? (error instanceof Error ? error.message : 'Sync failed') : undefined
    } finally {
      this.isSyncing = false
      // Project copy first, then the shorter outbox: a sent edit must be in one or the other at every moment
      this.flush()
      this.saveOutbox()
      this.emit()
      if (this.outbox.length > 0 && this.transport.isOnline && !this.failure) this.scheduleSync(SYNC_DELAY_MS)
    }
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
    this.scheduleSave()
    this.emit()
  }

  /** Sample only: change a person's role. */
  setRole(personId: string, role: Role) {
    this.data.people = this.data.people.map((p) => (p.id === personId ? { ...p, role } : p))
    this.scheduleSave()
    this.emit()
  }
}
