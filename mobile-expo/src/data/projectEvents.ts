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
export type Waiting = { event: ProjectEvent; said: string }

/** Sends one file's events; answers which the server refused, with why. */
export type SendEvents = (projectId: string, fileId: string, events: ProjectEvent[]) => Promise<{ rejected: { id: string; reason: string }[] }>

const KEY = 'aquilla.projectEvents.v1'

export class ProjectEvents {
  private waiting: Waiting[]
  private sending: Promise<{ refused: { said: string; reason: string }[] }> | undefined
  private listeners = new Set<() => void>()

  constructor(
    private readonly storage: KeyValueStorage,
    private readonly send: SendEvents,
    private readonly me: () => string,
  ) {
    try {
      this.waiting = JSON.parse(storage.get(KEY) ?? '[]') as Waiting[]
    } catch {
      this.waiting = []
    }
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  private save() {
    this.storage.set(KEY, JSON.stringify(this.waiting))
    for (const fn of this.listeners) fn()
  }

  /** Makes an event and keeps it until it is sent. */
  add(projectId: string, fileId: string, kind: string, payload: Record<string, unknown>, said: string, cellId: string | null = null): ProjectEvent {
    const now = Date.now()
    const event: ProjectEvent = { id: uuidv7(now), schemaVersion: 1, kind, projectId, fileId, cellId, parentId: null, author: this.me(), payload, clientTs: now }
    this.waiting.push({ event, said })
    this.save()
    return event
  }

  /** Events for this project still on the phone. */
  pending(projectId?: string): Waiting[] {
    return this.waiting.filter((w) => !projectId || w.event.projectId === projectId)
  }

  /**
   * Sends everything waiting, file by file in the order made. A refused event is dropped (the server said no for
   * good) and reported; with no connection everything stays for next time.
   */
  flush(): Promise<{ refused: { said: string; reason: string }[] }> {
    if (this.sending) return this.sending
    this.sending = (async () => {
      const refused: { said: string; reason: string }[] = []
      try {
        while (this.waiting.length) {
          const first = this.waiting[0]!.event
          // One request per run of events for the same project and file, so the order made is the order sent
          const run: Waiting[] = []
          for (const w of this.waiting) {
            if (w.event.projectId !== first.projectId || w.event.fileId !== first.fileId) break
            run.push(w)
          }
          let r: { rejected: { id: string; reason: string }[] }
          try {
            r = await this.send(first.projectId, first.fileId, run.map((w) => w.event))
          } catch (e) {
            // The whole request refused for good (not a dropped connection): drop the run, say why, carry on
            if (!(e instanceof ServerError) || e.kind !== 'refused') throw e
            r = { rejected: run.map((w) => ({ id: w.event.id, reason: e.message })) }
          }
          const ids = new Set(run.map((w) => w.event.id))
          for (const x of r.rejected) {
            const w = run.find((y) => y.event.id === x.id)
            if (w) refused.push({ said: w.said, reason: x.reason })
          }
          this.waiting = this.waiting.filter((w) => !ids.has(w.event.id))
          this.save()
        }
      } catch (e) {
        // Offline, no answer, or signed out: keep the rest for next time
        if (!(e instanceof ServerError)) throw e
      } finally {
        this.sending = undefined
      }
      return { refused }
    })()
    return this.sending
  }

  /** Drops what's waiting for a project (signing out, or a project removed from the phone). */
  forget(projectId: string) {
    this.waiting = this.waiting.filter((w) => w.event.projectId !== projectId)
    this.save()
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
    return { rejected: (r.data.rejected ?? []).map((x) => ({ id: x.id, reason: x.reason ?? 'refused' })) }
  }
}
