// Changes to a project that aren't a line's words: a file's name and group, bringing a deleted file back, a file's
// milestones, key terms. The website sends each as a sync event (POST /events on the sync worker, with a sync token
// minted for the event's file; key terms ride the "__project__" file, as src/lib/sync/events-emit.ts does). The phone
// sends the same events, through its own small outbox: a change made with no signal is kept on the phone (it
// survives a restart) and goes when the phone is back online, in the order it was made. Each event's id is fixed
// when it is made, so sending it twice never applies it twice.

import { uuidv7 } from './net'
import { ServerError } from './server'
import type { KeyValueStorage } from './storage'

/** Must match PROJECT_SENTINEL_FILE_ID in sync-worker/src/events/authorize.ts. */
export const PROJECT_FILE = '__project__'

export type ProjectEvent = {
  id: string
  schemaVersion: 1
  kind: string
  projectId: string
  fileId: string
  cellId: string | null
  parentId: string | null
  author: string
  payload: Record<string, unknown>
  clientTs: number
}

/** A waiting event and, for the screens, what it does in plain words. */
export type Waiting = { event: ProjectEvent; said: string; /** Times the server said "not now" (5xx, 429). */ tries?: number }

/** After this many "not now" answers for one event it is dropped and reported, so it can't hold up the rest for good. */
export const MAX_TRIES = 6

/**
 * Sends one file's events; answers which the server refused, with why and the status it gave (a 5xx or a 429 is the
 * server busy or broken for now: the event is kept and sent again later; any other refusal is for good).
 */
export type SendEvents = (projectId: string, fileId: string, events: ProjectEvent[]) => Promise<{ rejected: { id: string; reason: string; status?: number }[] }>

/**
 * The waiting list is kept per account (review Dec 16, #4): one phone signed in as A, then as B, must never send A's
 * changes with B's sign-in, or show them to B. Lists made before Dec 16 were kept under one key for everyone: each
 * event there goes to the list of the person who made it (its author).
 */
const LEGACY_KEY = 'aquilla.projectEvents.v1'
export const projectEventsKey = (account: string) => `aquilla.projectEvents.v2:${account}`

/** A refusal that says "not now" rather than "no": tried again on the next send. */
export const isRetryable = (status: number | undefined) => status !== undefined && (status >= 500 || status === 429 || status === 408)

export class ProjectEvents {
  private lists = new Map<string, Waiting[]>()
  private sending: Promise<{ refused: { said: string; reason: string }[] }> | undefined
  private listeners = new Set<() => void>()

  constructor(
    private readonly storage: KeyValueStorage,
    private readonly send: SendEvents,
    private readonly me: () => string,
  ) {
    this.adoptLegacy()
  }

  private adoptLegacy() {
    const raw = this.storage.get(LEGACY_KEY)
    if (raw === undefined) return
    let old: Waiting[] = []
    try {
      old = JSON.parse(raw) as Waiting[]
    } catch {
      old = []
    }
    const byAuthor = new Map<string, Waiting[]>()
    for (const w of old) if (w?.event?.author) byAuthor.set(w.event.author, [...(byAuthor.get(w.event.author) ?? []), w])
    for (const [author, list] of byAuthor) this.storage.set(projectEventsKey(author), JSON.stringify([...this.read(author), ...list]))
    this.storage.remove(LEGACY_KEY)
  }

  private read(account: string): Waiting[] {
    try {
      return JSON.parse(this.storage.get(projectEventsKey(account)) ?? '[]') as Waiting[]
    } catch {
      return []
    }
  }

  /** The signed-in person's waiting list. */
  private list(account = this.me()): Waiting[] {
    let l = this.lists.get(account)
    if (!l) {
      l = this.read(account)
      this.lists.set(account, l)
    }
    return l
  }

  private setList(account: string, list: Waiting[]) {
    this.lists.set(account, list)
    this.storage.set(projectEventsKey(account), JSON.stringify(list))
    for (const fn of this.listeners) fn()
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  /** Makes an event and keeps it until it is sent. */
  add(projectId: string, fileId: string, kind: string, payload: Record<string, unknown>, said: string, cellId: string | null = null): ProjectEvent {
    const now = Date.now()
    const who = this.me()
    const event: ProjectEvent = { id: uuidv7(now), schemaVersion: 1, kind, projectId, fileId, cellId, parentId: null, author: who, payload, clientTs: now }
    this.setList(who, [...this.list(who), { event, said }])
    return event
  }

  /** The signed-in person's events for this project still on the phone. */
  pending(projectId?: string): Waiting[] {
    return this.list().filter((w) => !projectId || w.event.projectId === projectId)
  }

  /**
   * Sends the signed-in person's waiting events, file by file in the order made. A refused event is dropped (the
   * server said no for good) and reported; with no connection, or the server busy (5xx, 429), the rest stays for
   * next time. Stops if someone else signs in while it sends.
   */
  flush(): Promise<{ refused: { said: string; reason: string }[] }> {
    if (this.sending) return this.sending
    const who = this.me()
    const job = (async () => {
      const refused: { said: string; reason: string }[] = []
      try {
        while (this.list(who).length && this.me() === who) {
          const waiting = this.list(who)
          const first = waiting[0]!.event
          // One request per run of events for the same project and file, so the order made is the order sent
          const run: Waiting[] = []
          for (const w of waiting) {
            if (w.event.projectId !== first.projectId || w.event.fileId !== first.fileId) break
            run.push(w)
          }
          let r: { rejected: { id: string; reason: string; status?: number }[] }
          try {
            r = await this.send(first.projectId, first.fileId, run.map((w) => w.event))
          } catch (e) {
            // The whole request refused for good (not a dropped connection): drop the run, say why, carry on
            if (!(e instanceof ServerError) || e.kind !== 'refused') throw e
            r = { rejected: run.map((w) => ({ id: w.event.id, reason: e.message, status: e.status })) }
          }
          const tries = new Map(run.map((w) => [w.event.id, w.tries ?? 0]))
          const again = new Set(r.rejected.filter((x) => isRetryable(x.status) && (tries.get(x.id) ?? 0) + 1 < MAX_TRIES).map((x) => x.id))
          const gone = new Set(run.map((w) => w.event.id).filter((id) => !again.has(id)))
          for (const x of r.rejected) {
            if (again.has(x.id)) continue
            const w = run.find((y) => y.event.id === x.id)
            if (w) refused.push({ said: w.said, reason: x.reason })
          }
          this.setList(who, this.list(who).filter((w) => !gone.has(w.event.id)).map((w) => (again.has(w.event.id) ? { ...w, tries: (w.tries ?? 0) + 1 } : w)))
          // The server is busy: what it couldn't take now waits (in order) for the next send
          if (again.size > 0) break
        }
      } catch (e) {
        // Offline, no answer, or signed out: keep the rest for next time
        if (!(e instanceof ServerError)) throw e
      }
      return { refused }
    })()
    // Cleared once it settles (after it is set: a send with nothing to do finishes at once)
    this.sending = job
    void job.then(
      () => (this.sending === job ? (this.sending = undefined) : undefined),
      () => (this.sending === job ? (this.sending = undefined) : undefined),
    )
    return job
  }

  /** Drops what's waiting for a project (signing out, or a project removed from the phone). */
  forget(projectId: string) {
    const who = this.me()
    this.setList(who, this.list(who).filter((w) => w.event.projectId !== projectId))
  }
}

/** Plain words for a refusal, as the sync worker gives it ("forbidden: role 300 < 500"). */
export function refusalWords(reason: string): string {
  if (/role|forbidden|permission/i.test(reason)) return 'Your role here doesn’t allow it.'
  if (/not found|unknown/i.test(reason)) return 'It isn’t on the server any more.'
  return reason
}

/** The real sender: the website's endpoint, with a sync token minted for the event's file. */
export function httpSender(server: { syncBase: string; syncToken(projectId: string, fileId: string): Promise<string> }, post: typeof import('./net').request): SendEvents {
  return async (projectId, fileId, events) => {
    const token = await server.syncToken(projectId, fileId)
    const r = await post<{ rejected?: { id: string; status?: number; reason?: string }[] }>(`${server.syncBase}/events`, { method: 'POST', token, body: { events }, timeoutMs: 30_000, retries: 2 })
    // The status is kept: a 5xx or 429 is "not now" (sent again later), any other refusal is for good
    return { rejected: (r.data.rejected ?? []).map((x) => ({ id: x.id, reason: x.reason ?? 'refused', ...(typeof x.status === 'number' ? { status: x.status } : {}) })) }
  }
}
