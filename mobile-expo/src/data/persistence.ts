// Where the project store keeps its copy of a project between launches. Two kinds, one interface:
//
//   - DbPersistence: the phone's LiveStore (sync/schema.ts, sync/projectDb.ts). Each save writes only the lines and
//     outbox entries that changed, as one event.
//   - KvPersistence: key-value storage (MMKV on the phone, MemoryStorage in tests). The fallback when LiveStore
//     can't open, and what every phone used before it. Three keys, so a keystroke never rewrites the whole project:
//     the outbox and settings are written at once; the project copy once changes pause.
//
// A project kept under the key-value storage moves into LiveStore the first time it opens with LiveStore there (its
// copy, outbox and settings), and the old keys are removed so the two can never disagree.

import type { ProjectDb } from '../sync/projectDb'
import type { KeyValueStorage } from './storage'
import type { Line, OutboxEntry, ProjectData } from './types'

export const PROJECT_KEY = 'aquilla.project.v1'
export const OUTBOX_KEY = 'aquilla.outbox.v1'
export const SETTINGS_KEY = 'aquilla.settings.v1'
/**
 * With LiveStore: a copy of the outbox in the key-value storage too, written at once (MMKV is written in place),
 * because LiveStore writes to disk a moment after a commit and an unsent edit must survive the app being killed in
 * that moment. On open it wins over LiveStore's outbox (it is never older).
 */
export const OUTBOX_JOURNAL_KEY = 'aquilla.outbox.journal.v1'

// Every stored value is { v, data }. STORAGE_VERSION is the shape this build writes; MIGRATIONS[n] turns version n
// into n + 1. Version 0 is what the first builds wrote (the bare value, no envelope). A value from a newer build, or
// one that can't be read, is kept aside under its own key (never thrown away) and the app starts clean.
export const STORAGE_VERSION = 1
const MIGRATIONS: Record<number, (key: string, data: unknown) => unknown> = {
  // 0 → 1: the envelope itself; the project copy no longer keeps who was signed in (the signed-in person always wins)
  0: (key, data) => {
    if (key === PROJECT_KEY && data && typeof data === 'object' && 'data' in data) return { data: (data as { data: unknown }).data }
    return data
  },
}

export function keptAsideKey(key: string, why: string, at: number) {
  return `${key}.kept.${why}.${at}`
}

export function readStored<T>(storage: KeyValueStorage, key: string, now: number): T | undefined {
  let raw: string | undefined
  try {
    raw = storage.get(key)
    if (raw === undefined) return undefined
    const parsed = JSON.parse(raw) as unknown
    const isEnvelope = !!parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as { v?: unknown }).v === 'number' && 'data' in parsed
    let v = isEnvelope ? (parsed as unknown as { v: number }).v : 0
    let data = isEnvelope ? (parsed as { data: unknown }).data : parsed
    if (v > STORAGE_VERSION || !Number.isInteger(v) || v < 0) {
      storage.set(keptAsideKey(key, `v${v}`, now), raw)
      return undefined
    }
    if (v < STORAGE_VERSION) {
      while (v < STORAGE_VERSION) {
        data = MIGRATIONS[v]!(key, data)
        v += 1
      }
      writeStored(storage, key, data)
    }
    return data as T
  } catch {
    if (raw !== undefined) storage.set(keptAsideKey(key, 'unreadable', now), raw)
    return undefined
  }
}

export function writeStored(storage: KeyValueStorage, key: string, data: unknown) {
  storage.set(key, JSON.stringify({ v: STORAGE_VERSION, data }))
}

export interface ProjectPersistence {
  readonly kind: 'livestore' | 'kv'
  loadProject(): ProjectData | undefined
  loadOutbox(): OutboxEntry[] | undefined
  /** The project copy now (the store calls this once changes pause, and on close). */
  saveProject(data: ProjectData): void
  /** The outbox now (the store calls this on every change). */
  saveOutbox(outbox: OutboxEntry[]): void
  /** Settings and small records kept with the project (enveloped with readStored/writeStored). */
  readonly records: KeyValueStorage
}

type PersistedProject = { data: ProjectData }

/**
 * Two outboxes for one project as one: per line, the change made last (highest queuedAt) wins, in the order they
 * were made. Used where two copies can each hold changes the other doesn't (MMKV and LiveStore, Dec 14 review).
 */
export function mergeOutboxes(a: OutboxEntry[], b: OutboxEntry[]): OutboxEntry[] {
  const byLine = new Map<string, OutboxEntry>()
  for (const e of [...a, ...b]) {
    const was = byLine.get(e.lineId)
    if (!was || e.queuedAt >= was.queuedAt) byLine.set(e.lineId, e)
  }
  return [...byLine.values()].sort((x, y) => x.queuedAt - y.queuedAt)
}

export class KvPersistence implements ProjectPersistence {
  readonly kind = 'kv' as const
  constructor(
    private readonly storage: KeyValueStorage,
    private readonly now: () => number,
  ) {}
  get records() {
    return this.storage
  }
  loadProject() {
    return readStored<PersistedProject>(this.storage, PROJECT_KEY, this.now())?.data
  }
  /** The outbox, with the journal a LiveStore session wrote (LiveStore didn't open in time this start). */
  loadOutbox() {
    const o = readStored<OutboxEntry[]>(this.storage, OUTBOX_KEY, this.now())
    const j = readStored<OutboxEntry[]>(this.storage, OUTBOX_JOURNAL_KEY, this.now())
    if (!Array.isArray(o) && !Array.isArray(j)) return undefined
    return mergeOutboxes(Array.isArray(j) ? j : [], Array.isArray(o) ? o : [])
  }
  saveProject(data: ProjectData) {
    writeStored(this.storage, PROJECT_KEY, { data } satisfies PersistedProject)
  }
  /** The journal too: when LiveStore is back at the next start, it says what is still waiting (sent ones aren't). */
  saveOutbox(outbox: OutboxEntry[]) {
    writeStored(this.storage, OUTBOX_KEY, outbox)
    writeStored(this.storage, OUTBOX_JOURNAL_KEY, outbox)
  }
}

export class DbPersistence implements ProjectPersistence {
  readonly kind = 'livestore' as const
  /** The lines as last written, by reference: a line the store replaced is a different object. */
  private savedLines = new Map<string, Line>()
  private savedMeta = ''
  /** Outbox entries as last written, with their place. */
  private savedOutbox = new Map<string, { entry: OutboxEntry; order: number }>()
  private nextOrder = 0
  /** An outbox left under the key-value storage, joined with LiveStore's when the outbox is read (loadOutbox). */
  private legacyOutbox: OutboxEntry[] | undefined

  constructor(
    private readonly db: ProjectDb,
    private readonly legacy: KeyValueStorage,
    private readonly now: () => number,
  ) {
    this.adoptLegacy(legacy)
  }

  get records() {
    return this.db.records
  }

  /** A copy kept under the key-value storage (an earlier build): moved in once, then those keys are removed. */
  private adoptLegacy(legacy: KeyValueStorage) {
    const at = this.now()
    const project = legacy.get(PROJECT_KEY) !== undefined ? readStored<PersistedProject>(legacy, PROJECT_KEY, at)?.data : undefined
    const outbox = legacy.get(OUTBOX_KEY) !== undefined ? readStored<OutboxEntry[]>(legacy, OUTBOX_KEY, at) : undefined
    const settings = legacy.get(SETTINGS_KEY)
    if (project && !this.db.hasProject()) {
      this.saveProject(project)
      this.savedLines.clear()
      this.savedMeta = ''
    }
    // Never dropped: joined with LiveStore's outbox line by line when it is read (loadOutbox)
    if (Array.isArray(outbox) && outbox.length > 0) this.legacyOutbox = outbox
    if (settings !== undefined && this.db.records.get(SETTINGS_KEY) === undefined) this.db.records.set(SETTINGS_KEY, settings)
    for (const k of [PROJECT_KEY, SETTINGS_KEY]) legacy.remove(k)
    if (!this.legacyOutbox) legacy.remove(OUTBOX_KEY)
  }

  loadProject() {
    const data = this.db.loadProject()
    if (!data) return undefined
    this.savedLines = new Map(Object.entries(data.lines))
    const { lines: _lines, ...meta } = data
    this.savedMeta = JSON.stringify(meta)
    return data
  }

  /**
   * LiveStore's outbox, unless the journal in MMKV says otherwise: it is written at once on every save (also by a
   * session that ran without LiveStore), so it is never older. An outbox an earlier build left in MMKV is joined in
   * line by line, the change made last winning.
   */
  loadOutbox() {
    const entries = this.db.loadOutbox()
    this.savedOutbox = new Map(entries.map((entry, order) => [entry.lineId, { entry, order }]))
    this.nextOrder = entries.length
    const journal = readStored<OutboxEntry[]>(this.legacy, OUTBOX_JOURNAL_KEY, this.now())
    const base = Array.isArray(journal) ? journal : entries
    const result = this.legacyOutbox ? mergeOutboxes(base, this.legacyOutbox) : base
    if (JSON.stringify(result) !== JSON.stringify(entries) || this.legacyOutbox) this.saveOutbox(result)
    if (this.legacyOutbox) {
      this.legacyOutbox = undefined
      this.legacy.remove(OUTBOX_KEY)
    }
    return result
  }

  saveProject(data: ProjectData) {
    const changed: Line[] = []
    for (const [id, line] of Object.entries(data.lines)) if (this.savedLines.get(id) !== line) changed.push(line)
    const removed = [...this.savedLines.keys()].filter((id) => !(id in data.lines))
    const { lines: _lines, ...meta } = data
    const metaJson = JSON.stringify(meta)
    const metaChanged = metaJson !== this.savedMeta
    this.db.saveProject(metaChanged ? meta : undefined, changed, removed, this.now())
    if (metaChanged) this.savedMeta = metaJson
    for (const l of changed) this.savedLines.set(l.id, l)
    for (const id of removed) this.savedLines.delete(id)
  }

  saveOutbox(outbox: OutboxEntry[]) {
    const set: { entry: OutboxEntry; order: number }[] = []
    const keep = new Set<string>()
    for (const entry of outbox) {
      keep.add(entry.lineId)
      const was = this.savedOutbox.get(entry.lineId)
      if (was && was.entry === entry) continue
      const row = { entry, order: was?.order ?? this.nextOrder++ }
      set.push(row)
      this.savedOutbox.set(entry.lineId, row)
    }
    const removed = [...this.savedOutbox.keys()].filter((id) => !keep.has(id))
    for (const id of removed) this.savedOutbox.delete(id)
    this.db.saveOutbox(set, removed)
    // Written also when empty: an empty journal says "nothing waits", so LiveStore rows it missed removing stay gone
    writeStored(this.legacy, OUTBOX_JOURNAL_KEY, outbox)
  }
}
