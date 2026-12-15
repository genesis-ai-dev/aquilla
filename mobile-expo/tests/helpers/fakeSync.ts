// A small stand-in for the sync worker and its project socket, for two phones racing on one line in a test.
// It keeps the rules that matter for concurrency the way the real one does (sync-worker/src/events/route.ts,
// project-do.ts):
//   - an edit is a head compare-and-swap: it applies only if its parentId is the cell's current head; otherwise it
//     is logged, 200-accepted and reported in stale[] (AD-2);
//   - a vote is pinned to an edit id, and a cell counts as validated only by votes on its current head;
//   - every applied event goes to every socket in the project as event.applied, with the cell's rows;
//   - focus.claim on a free cell broadcasts lock.claimed; on a held one, the holder's lock.claimed again.
// Plus the cells read (full and ?since= delta), the sync-token mint, comments (none) and /health.

import { setFetcher, setProbeUrl, type Fetcher } from '../../src/data/net'
import type { CellRow } from '../../src/data/cells'
import type { LiveSocket, SocketEvents } from '../../src/data/live'

export const ID = 'http://identity.test'
export const SYNC = 'http://sync.test'

type Target = { value: string; eventId: string; lastEditor: string; lastEditAt: number; aiDrafted: boolean; votes: Map<string, string>; seq: number }
type Cell = { fileId: string; cellId: string; source: string; target: Target | null; seq: number }
export type LoggedEvent = { id: string; kind: string; cellId?: string; parentId?: string | null; author: string; payload: Record<string, unknown>; outcome: 'applied' | 'stale' }

function answer(status: number, body: unknown) {
  const text = JSON.stringify(body)
  return { status, ok: status >= 200 && status < 300, text: async () => text, headers: { get: () => null } }
}

export class FakeSync {
  readonly cells = new Map<string, Cell>()
  readonly log: LoggedEvent[] = []
  seq = 100
  private sockets = new Set<{ user: string; connId: string; on: SocketEvents; open: boolean }>()
  private locks = new Map<string, string>()
  /** Extra wait before each answer and each frame (ms), to make the race windows real. */
  latencyMs = 5

  constructor(
    readonly projectId: string,
    readonly fileId: string,
    verses: { cellId: string; source: string; target?: string; by?: string }[],
  ) {
    for (const v of verses) {
      const seq = ++this.seq
      this.cells.set(v.cellId, {
        fileId,
        cellId: v.cellId,
        source: v.source,
        seq,
        target: v.target ? { value: v.target, eventId: `seed-${v.cellId}`, lastEditor: v.by ?? 'carol', lastEditAt: 1, aiDrafted: false, votes: new Map(), seq } : null,
      })
    }
  }

  install() {
    setProbeUrl(`${SYNC}/health`)
    setFetcher(this.fetcher)
    return this
  }

  target(cellId: string) {
    return this.cells.get(cellId)?.target ?? null
  }

  validated(cellId: string) {
    const t = this.target(cellId)
    return !!t && [...t.votes.values()].some((e) => e === t.eventId)
  }

  rows(c: Cell): CellRow[] {
    const src: CellRow = { cellId: c.cellId, side: 'source', value: c.source, type: 'verse', canonicalRef: c.cellId, eventId: `src-${c.cellId}`, sourceEventId: null, lastEditor: 'importer', lastEditAt: 0, validated: false, sequenceIndex: [...this.cells.keys()].indexOf(c.cellId) }
    if (!c.target) return [src]
    const t = c.target
    return [src, { cellId: c.cellId, side: 'target', targetLang: 'es', laneId: null, value: t.value, type: 'verse', canonicalRef: c.cellId, eventId: t.eventId, sourceEventId: `src-${c.cellId}`, lastEditor: t.lastEditor, lastEditAt: t.lastEditAt, validated: this.validated(c.cellId), aiDrafted: t.aiDrafted }]
  }

  allRows(): CellRow[] {
    return [...this.cells.values()].flatMap((c) => this.rows(c))
  }

  private userOf(auth: string | undefined) {
    const tok = (auth ?? '').replace(/^Bearer /, '')
    return tok.replace(/^(jwt|sync)-/, '')
  }

  private wait() {
    return new Promise((r) => setTimeout(r, this.latencyMs))
  }

  readonly fetcher: Fetcher = async (url, init) => {
    await this.wait()
    if (url.endsWith('/health')) return answer(200, { ok: true })
    const user = this.userOf(init.headers.Authorization)
    if (url === `${ID}/api/v2/sync-token`) return answer(200, { token: `sync-${user}`, expiresIn: 900 })
    if (url.startsWith(`${SYNC}/api/v1/projects/${this.projectId}/comments`)) return answer(200, { comments: [] })
    if (url.startsWith(`${SYNC}/api/v1/projects/${this.projectId}/files/${this.fileId}/cells`)) {
      const since = /[?&]since=(\d+)/.exec(url)?.[1]
      const maxServerSeq = this.seq
      if (since === undefined) return answer(200, { cells: this.allRows(), nextCursor: null, maxServerSeq, projectEpoch: 'e1' })
      const changed = [...this.cells.values()].filter((c) => (c.target?.seq ?? c.seq) > Number(since))
      return answer(200, { delta: true, changedCellIds: changed.map((c) => c.cellId), cells: changed.flatMap((c) => this.rows(c)), maxServerSeq, projectEpoch: 'e1' })
    }
    if (url === `${SYNC}/events` && init.method === 'POST') {
      const body = JSON.parse(init.body ?? '{}') as { events: { id: string; kind: string; cellId?: string; parentId?: string | null; author: string; payload: Record<string, unknown> }[] }
      const accepted: { id: string }[] = []
      const stale: { id: string; fileId: string; cellId: string | null }[] = []
      for (const e of body.events) {
        const known = this.log.find((l) => l.id === e.id)
        if (known) {
          accepted.push({ id: e.id })
          if (known.outcome === 'stale') stale.push({ id: e.id, fileId: this.fileId, cellId: e.cellId ?? null })
          continue
        }
        const c = e.cellId ? this.cells.get(e.cellId) : undefined
        accepted.push({ id: e.id })
        if ((e.kind === 'target.cell.commit' || e.kind === 'target.cell.create') && c) {
          const head = c.target?.eventId ?? null
          if ((e.parentId ?? null) !== head) {
            this.log.push({ ...e, outcome: 'stale' })
            stale.push({ id: e.id, fileId: this.fileId, cellId: c.cellId })
            continue
          }
          c.target = { value: String(e.payload.value), eventId: e.id, lastEditor: user, lastEditAt: Date.now(), aiDrafted: !!e.payload.ai_suggestion, votes: new Map(), seq: ++this.seq }
        } else if (e.kind === 'cell.validate' && c?.target) {
          c.target.votes.set(user, String(e.payload.editEventId))
          c.target.seq = ++this.seq
        } else if (e.kind === 'cell.unvalidate' && c?.target) {
          c.target.votes.delete(user)
          c.target.seq = ++this.seq
        }
        this.log.push({ ...e, outcome: 'applied' })
        if (c) this.broadcast({ t: 'event.applied', id: e.id, kind: e.kind, project: this.projectId, file: this.fileId, cell: c.cellId, by: user, serverSeq: this.seq, rows: this.rows(c) })
      }
      return answer(200, { accepted, rejected: [], stale })
    }
    return answer(404, { error: `no route ${init.method} ${url}` })
  }

  private broadcast(frame: Record<string, unknown>) {
    const data = JSON.stringify(frame)
    for (const s of this.sockets) if (s.open) setTimeout(() => s.open && s.on.message(data), this.latencyMs)
  }

  /** The phone's socket opener (live.ts OpenSocket). */
  readonly open = (url: string, on: SocketEvents): LiveSocket => {
    const q = new URL(url.replace(/^ws/, 'http')).searchParams
    const s = { user: (q.get('token') ?? '').replace(/^sync-/, ''), connId: q.get('connId') ?? '', on, open: false }
    this.sockets.add(s)
    setTimeout(() => {
      s.open = true
      on.open()
      for (const [cellId, holder] of this.locks) on.message(JSON.stringify({ t: 'lock.claimed', cellId, by: { userId: holder, ts: 1 } }))
    }, this.latencyMs)
    return {
      send: (raw) => {
        const m = JSON.parse(raw) as { t: string; cellId?: string }
        if (m.t === 'ping') return setTimeout(() => s.open && on.message('{"t":"pong"}'), 1) && undefined
        if (m.t === 'focus.claim' && m.cellId) {
          const holder = this.locks.get(m.cellId) ?? s.user
          this.locks.set(m.cellId, holder)
          this.broadcast({ t: 'lock.claimed', cellId: m.cellId, by: { userId: holder, ts: Date.now() } })
        }
        if (m.t === 'focus.release' && m.cellId && this.locks.get(m.cellId) === s.user) {
          this.locks.delete(m.cellId)
          this.broadcast({ t: 'lock.released', cellId: m.cellId, by: { userId: s.user, ts: Date.now() } })
        }
      },
      close: () => {
        if (!s.open) return
        s.open = false
        this.sockets.delete(s)
        for (const [cellId, holder] of [...this.locks]) if (holder === s.user) this.locks.delete(cellId)
        setTimeout(() => on.close(), 1)
      },
    }
  }

  /** Every socket drops (the server restarted, the network blinked). */
  dropSockets() {
    for (const s of [...this.sockets]) {
      s.open = false
      this.sockets.delete(s)
      setTimeout(() => s.on.close(), 1)
    }
  }
}

/** Puts the real network back (after a test file that installed the fake). */
export function restoreNet() {
  setProbeUrl(undefined)
  setFetcher((url, init) => fetch(url, init) as never)
}
