// Live: the open project's WebSocket to the sync server (Dec 14), the same one the laptop and the website use
// (sync-worker project-sync Durable Object; the website's client is src/lib/sync/ws-reconciler.ts). The phone keeps
// its own copy, outbox and pulls exactly as before; the socket only says WHEN to pull:
//
//   - someone else's change ("event.applied") → after 300 ms of quiet, read just the files named (and comments);
//   - the socket (re)opens → one full sync, for whatever was missed while it was closed;
//   - who has which line open ("presence", "lock.*") → "Anna is editing" on that line.
//
// And it tells the others where the phone is: the file and line open (presence.update), and the line being edited
// (focus.claim, renewed while the editor is open, released when it closes), as the website does.
//
// Pings every 25 s; a socket that stops answering is replaced. A closed socket comes back after a jittered wait
// that grows from 5 s to 30 s. The 15-minute token is renewed in band before it runs out ("token.expiry"); if that
// fails the server closes the socket and the reconnect brings a fresh one. The app closes the socket when it goes
// to the background and opens it again when it comes back. Frames are tiny, so Data saver keeps it open.

import type { CellRow } from './cells'

/** What a socket tells its owner. NitroUI's WebSocket gives no close code, so close carries nothing. */
export type SocketEvents = { open(): void; message(data: string): void; close(): void; error(e: Error): void }
export type LiveSocket = { send(data: string): void; close(): void }
export type OpenSocket = (url: string, on: SocketEvents) => LiveSocket

let opener: OpenSocket | undefined
/** The app's socket (native/liveSocket.ts), set at start; without one (tests, the sample) nothing is live. */
export function setSocketOpener(o: OpenSocket | undefined) {
  opener = o
}
export function socketOpener(): OpenSocket | undefined {
  return opener
}

export const PING_MS = 25_000
export const BATCH_MS = 300
export const FIRST_RETRY_MS = 5_000
export const MAX_RETRY_MS = 30_000
export const LEASE_MS = 30_000
/** Renew the token this long before the server's expiry. */
export const TOKEN_LEAD_MS = 20_000

export type Clock = {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(id: unknown): void
  now(): number
  random(): number
}

const realClock: Clock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
  now: () => Date.now(),
  random: () => Math.random(),
}

export type LiveOptions = {
  /** The sync server (http(s)://…); the socket uses ws(s)://. */
  syncBase: string
  projectId: string
  /** Who I am: sent as ?user= (only a server with sign-in turned off reads it; others use the token). */
  username: string
  /** A sync token for the project (the cached one is fine). */
  token(): Promise<string>
  /** Forget the cached token and mint a new one (renewal, or a socket the server turned away). */
  freshToken(): Promise<string>
  /** Did this phone send that event? (its echo needs no pull) */
  isMine(eventId: string): boolean
  /** Someone else changed these files (and maybe recordings): read them now. */
  pull(fileIds: string[], audio: boolean): void
  /** The socket (re)opened: one full sync for whatever was missed. */
  syncNow(): void
  /** Open/closed or who-is-editing changed. */
  onChange(): void
  /**
   * Someone else's change came with the cell's rows: land them now (ProjectStore.applyLive). True when they landed;
   * false (the file isn't on the phone yet) falls back to reading the file.
   */
  applyRows?(fileId: string, rows: CellRow[], by?: string): boolean
  open?: OpenSocket
  clock?: Clock
  /** Per app run; the server replaces this phone's old row with it on a reconnect. */
  connId?: string
}

type Person = { userId: string; currentFileId?: string; focusedCell?: string }

export function liveUrl(syncBase: string, projectId: string, token: string, username: string, connId: string): string {
  const ws = syncBase.replace(/^http(s?):\/\//, (_m, s: string) => (s ? 'wss://' : 'ws://')).replace(/\/+$/, '')
  return `${ws}/parties/project-sync/${encodeURIComponent(projectId)}?token=${encodeURIComponent(token)}&user=${encodeURIComponent(username)}&connId=${encodeURIComponent(connId)}`
}

export function newConnId(random: () => number = Math.random): string {
  let s = 'phone-'
  for (let i = 0; i < 16; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(random() * 36)]
  return s
}

const landsDirectly = (kind: string) => kind.startsWith('target.cell.') || kind === 'cell.validate' || kind === 'cell.unvalidate'

/** The website's check (ws-reconciler parseAppliedRows): one malformed row and the frame is read instead. */
function validRows(rows: unknown[]): rows is CellRow[] {
  return rows.every((r) => !!r && typeof r === 'object' && typeof (r as CellRow).cellId === 'string' && ((r as CellRow).side === 'source' || (r as CellRow).side === 'target'))
}

/** The bare cell of a lock key: the website adds "@lane:<lane>" for a second translation lane. */
function cellOfKey(key: string): string {
  const i = key.indexOf('@lane:')
  return i < 0 ? key : key.slice(0, i)
}

export class LiveConnection {
  /** True while the socket is open: the Live chip says "Live" only then. */
  isOpen = false
  private socket: LiveSocket | undefined
  private stopped = true
  private allowed = true
  private retryWindow = FIRST_RETRY_MS
  private retryTimer: unknown
  private pingTimer: unknown
  private tokenTimer: unknown
  private batchTimer: unknown
  private leaseTimer: unknown
  private lastHeard = 0
  private lastPing = 0
  private pongSeen = false
  /** The last socket opened, then closed before it ever opened (turned away: get a new token next time). */
  private refused = false
  private pendingFiles = new Set<string>()
  private pendingAudio = false
  private people = new Map<string, Person>()
  private presence: { fileId?: string; cellId?: string } = {}
  private claimed: string | undefined
  private readonly clock: Clock
  readonly connId: string

  constructor(private readonly o: LiveOptions) {
    this.clock = o.clock ?? realClock
    this.connId = o.connId ?? newConnId(this.clock.random)
  }

  /** The project opened (or the app came back to the front): connect now. */
  start() {
    this.stopped = false
    this.retryWindow = FIRST_RETRY_MS
    this.connectSoon(0)
  }

  /** The project closed, or the app went to the background: close the socket and stop trying. */
  stop() {
    this.stopped = true
    this.clearRetry()
    this.drop()
  }

  /** No connection, or "pretend there is no signal": close and wait; true again connects at once. */
  setAllowed(on: boolean) {
    if (on === this.allowed) return
    this.allowed = on
    if (!on) {
      this.clearRetry()
      this.drop()
    } else if (!this.stopped && !this.socket) {
      this.retryWindow = FIRST_RETRY_MS
      this.connectSoon(0)
    }
  }

  /** Where I am: the file open, and the line I'm on (or none). Sent now and again after every reconnect. */
  setPresence(p: { fileId?: string; cellId?: string }) {
    if (p.fileId === this.presence.fileId && p.cellId === this.presence.cellId) return
    this.presence = p
    this.sendPresence()
  }

  /** The editor opened on a line: hold it (others see "editing") until release; renewed while held. */
  claim(cellId: string) {
    if (this.claimed === cellId) return
    if (this.claimed) this.release()
    this.claimed = cellId
    this.send({ t: 'focus.claim', cellId, leaseMs: LEASE_MS })
    this.clock.clearInterval(this.leaseTimer)
    this.leaseTimer = this.clock.setInterval(() => {
      if (this.claimed) this.send({ t: 'focus.renew', cellId: this.claimed })
    }, LEASE_MS / 2)
  }

  release() {
    this.clock.clearInterval(this.leaseTimer)
    this.leaseTimer = undefined
    if (!this.claimed) return
    this.send({ t: 'focus.release', cellId: this.claimed })
    if (this.people.delete(`lock:${this.claimed}`)) this.o.onChange()
    this.claimed = undefined
  }

  /** Others' lines being edited right now: cell id → who. */
  editing(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [conn, p] of this.people) {
      if (conn === this.connId || !p.focusedCell) continue
      out[cellOfKey(p.focusedCell)] = p.userId
    }
    return out
  }

  /** Others in the project now (one row per connection): who, and the file they have open. */
  others(): Person[] {
    return [...this.people].filter(([c, p]) => c !== this.connId && !c.startsWith('lock:') && !!p.userId).map(([, p]) => p)
  }

  // ---------------------------------------------------------------- the socket

  private connectSoon(ms: number) {
    this.clearRetry()
    this.retryTimer = this.clock.setTimeout(() => {
      this.retryTimer = undefined
      void this.connect()
    }, ms)
  }

  private clearRetry() {
    if (this.retryTimer !== undefined) this.clock.clearTimeout(this.retryTimer)
    this.retryTimer = undefined
  }

  /** Jittered: anywhere in the back half of a window that doubles from 5 s to 30 s. */
  private scheduleRetry() {
    if (this.stopped || !this.allowed) return
    const w = this.retryWindow
    this.retryWindow = Math.min(MAX_RETRY_MS, w * 2)
    this.connectSoon(Math.round(w / 2 + this.clock.random() * (w / 2)))
  }

  private async connect() {
    if (this.stopped || !this.allowed || this.socket) return
    const open = this.o.open ?? opener
    if (!open) return
    let token: string
    try {
      token = this.refused ? await this.o.freshToken() : await this.o.token()
    } catch {
      this.scheduleRetry()
      return
    }
    if (this.stopped || !this.allowed || this.socket) return
    let opened = false
    const mine: { s?: LiveSocket } = {}
    const isCurrent = () => mine.s !== undefined && this.socket === mine.s
    try {
      mine.s = open(liveUrl(this.o.syncBase, this.o.projectId, token, this.o.username, this.connId), {
        open: () => {
          if (!isCurrent()) return
          opened = true
          this.refused = false
          this.onOpen()
        },
        message: (data) => {
          if (isCurrent()) this.onMessage(data)
        },
        error: () => {},
        close: () => {
          if (!isCurrent()) return
          this.refused = !opened
          this.onClosed()
        },
      })
    } catch {
      this.scheduleRetry()
      return
    }
    // The socket's events always come later (never inside open()), so this is in place before any of them
    this.socket = mine.s
  }

  private onOpen() {
    this.isOpen = true
    this.retryWindow = FIRST_RETRY_MS
    this.lastHeard = this.clock.now()
    this.pongSeen = false
    this.clock.clearInterval(this.pingTimer)
    this.pingTimer = this.clock.setInterval(() => this.ping(), PING_MS)
    // The server forgets a closed socket's presence and lease: say them again
    this.sendPresence()
    if (this.claimed) this.send({ t: 'focus.claim', cellId: this.claimed, leaseMs: LEASE_MS })
    this.o.onChange()
    this.o.syncNow()
  }

  private ping() {
    // The last ping went unanswered for a whole interval (and this server does answer pings): the socket is dead
    // even if Android hasn't noticed (a half-open connection can take minutes to close)
    if (this.pongSeen && this.lastPing > 0 && this.lastHeard < this.lastPing) {
      this.drop()
      this.scheduleRetry()
      return
    }
    this.lastPing = this.clock.now()
    this.sendRaw('{"t":"ping"}')
  }

  private onClosed() {
    this.drop()
    this.scheduleRetry()
  }

  /** Forget the socket (closing it if it's still there) and everything that lived on it. */
  private drop() {
    const s = this.socket
    this.socket = undefined
    this.clock.clearInterval(this.pingTimer)
    this.pingTimer = undefined
    if (this.tokenTimer !== undefined) this.clock.clearTimeout(this.tokenTimer)
    this.tokenTimer = undefined
    this.lastPing = 0
    try {
      s?.close()
    } catch {
      // already closed
    }
    const changed = this.isOpen || this.people.size > 0
    this.isOpen = false
    this.people.clear()
    if (changed) this.o.onChange()
  }

  private send(msg: Record<string, unknown>) {
    this.sendRaw(JSON.stringify(msg))
  }

  private sendRaw(data: string) {
    if (!this.socket || !this.isOpen) return
    try {
      this.socket.send(data)
    } catch {
      // a failed send shows up as the socket closing
    }
  }

  private sendPresence() {
    this.send({ t: 'presence.update', currentFileId: this.presence.fileId ?? null, viewingCell: this.presence.cellId ?? null })
  }

  // ---------------------------------------------------------------- frames

  private onMessage(raw: string) {
    this.lastHeard = this.clock.now()
    let m: Record<string, unknown>
    try {
      m = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }
    if (!m || typeof m !== 'object') return
    switch (m.t) {
      case 'pong':
        this.pongSeen = true
        return
      case 'token.expiry':
        if (typeof m.expiresAt === 'number') this.renewTokenAt(m.expiresAt)
        return
      case 'event.applied':
        this.applied(m)
        return
      case 'presence':
        if (!Array.isArray(m.users)) return
        this.people.clear()
        for (const u of m.users) this.upsert(u)
        this.o.onChange()
        return
      case 'presence.diff':
        this.upsert(m.user)
        this.o.onChange()
        return
      case 'presence.tier1':
        if (Array.isArray(m.users)) for (const u of m.users) this.upsert(u)
        this.o.onChange()
        return
      case 'presence.left':
        this.people.delete(typeof m.connId === 'string' ? m.connId : String(m.userId))
        this.o.onChange()
        return
      case 'lock.claimed':
      case 'lock.released': {
        const cellId = m.cellId
        const by = (m.by ?? {}) as { userId?: unknown }
        if (typeof cellId !== 'string' || typeof by.userId !== 'string') return
        // My own hold on the line my editor has open comes back to me too: that one isn't someone else editing
        if (m.t === 'lock.claimed' && cellId === this.claimed && by.userId === this.o.username) return
        if (m.t === 'lock.claimed') this.people.set(`lock:${cellId}`, { userId: by.userId, focusedCell: cellId })
        else {
          this.people.delete(`lock:${cellId}`)
          for (const p of this.people.values()) if (p.focusedCell === cellId) p.focusedCell = undefined
        }
        this.o.onChange()
        return
      }
    }
  }

  private upsert(u: unknown) {
    if (!u || typeof u !== 'object') return
    const r = u as Record<string, unknown>
    if (typeof r.userId !== 'string') return
    const conn = typeof r.connId === 'string' ? r.connId : r.userId
    const was = this.people.get(conn)
    const focusedCell = typeof r.focusedCell === 'string' ? r.focusedCell : undefined
    // A lock taken through lock.claimed is now on its owner's row: one place for it
    if (was?.focusedCell && was.focusedCell !== focusedCell) this.people.delete(`lock:${was.focusedCell}`)
    this.people.set(conn, { userId: r.userId, currentFileId: typeof r.currentFileId === 'string' ? r.currentFileId : was?.currentFileId, focusedCell })
  }

  private applied(m: Record<string, unknown>) {
    if (typeof m.id === 'string' && m.via !== 'external' && this.o.isMine(m.id)) return
    const kind = typeof m.kind === 'string' ? m.kind : ''
    // A change of a line's words or validation carries the cell's rows: they land at once (no read). Anything else
    // (comments, recordings, files) or a frame without rows (a bulk change of >200 cells) is read as before
    if (typeof m.file === 'string' && Array.isArray(m.rows) && landsDirectly(kind) && validRows(m.rows)) {
      if (this.o.applyRows?.(m.file, m.rows, typeof m.by === 'string' ? m.by : undefined)) return
    }
    if (kind.startsWith('cell.audio')) this.pendingAudio = true
    if (typeof m.file === 'string') this.pendingFiles.add(m.file)
    else if (!kind.startsWith('cell.audio')) this.pendingFiles.add('*')
    // The first change starts the wait; more inside it ride along (a 200-line paste is one pull, not 200)
    if (this.batchTimer !== undefined) return
    this.batchTimer = this.clock.setTimeout(() => {
      this.batchTimer = undefined
      const files = [...this.pendingFiles]
      const audio = this.pendingAudio
      this.pendingFiles.clear()
      this.pendingAudio = false
      if (files.includes('*')) this.o.syncNow()
      else if (files.length > 0 || audio) this.o.pull(files, audio)
    }, BATCH_MS)
  }

  private renewTokenAt(expiresAt: number) {
    if (this.tokenTimer !== undefined) this.clock.clearTimeout(this.tokenTimer)
    const wait = Math.max(1_000, expiresAt - this.clock.now() - TOKEN_LEAD_MS)
    const s = this.socket
    this.tokenTimer = this.clock.setTimeout(() => {
      this.tokenTimer = undefined
      void this.o.freshToken().then(
        (token) => {
          if (this.socket === s) this.send({ t: 'token.refresh', token })
        },
        () => {
          // No new token: the server closes the socket at expiry, and the reconnect asks again
        },
      )
    }, wait)
  }
}
