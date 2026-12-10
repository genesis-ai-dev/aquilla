/**
 * Pure handlers extracted from ProjectSync DO for unit testability.
 *
 * The DO runtime can't be instantiated in vitest (needs the
 * `cloudflare:workers` host), so we extract the wire-format parsing +
 * lock-state transitions into pure functions. The DO class becomes a thin
 * wrapper that owns the WebSocket lifecycle and forwards to these.
 */

import type { OutboxRawEvent, OutboxEventKind } from "./project-do-types"
import type { ContextualFrame } from "./contextual-frames"
import type { CellRowOut } from "./events/cell-row-serialize"

/** Default lease in ms. */
export const PROJECT_DO_DEFAULT_LEASE_MS = 30_000
export const PROJECT_DO_MAX_PRESENCE_DRAFT_LENGTH = 16_384

/**
 * AQU-1831: the most draft text the DO will put on the wire in one
 * `presence.draft` frame.
 *
 * A cell's draft may legitimately run to PROJECT_DO_MAX_PRESENCE_DRAFT_LENGTH
 * (16 KB) — a study note, a book introduction — and the DO keeps all of it in
 * the author's presence row. But a remote caret only needs enough text to
 * render, and re-sending 16 KB to every peer on each keystroke is what the
 * 2026-10-10 scaling audit measured at ~5 MB/s of egress per typist in a
 * 50-person project. Longer drafts go out clipped, with a trailing ellipsis
 * so the peer can see live text and tell that it is clipped.
 */
export const PROJECT_DO_PRESENCE_DRAFT_WIRE_MAX = 2_048

export interface PresenceState {
  /**
   * Stable id of the WebSocket connection this row belongs to. Presence is
   * keyed per CONNECTION, not per user: two tabs (or two people sharing one
   * test account) are two rows carrying the same `userId`. Clients filter
   * "self" by their own connId, never by username.
   */
  connId: string
  userId: string
  /** Lock-bearing: the cell this user holds the edit lease on (focus.claim). */
  focusedCell?: string
  /**
   * Non-lock-bearing "where I am": the row the user has selected/focused in
   * the grid, whether or not they hold (or can hold) its edit lease. Set
   * freely by `presence.update` so viewers, reviewers and contributors whose
   * claim was denied are still visible on the cell they are looking at.
   */
  viewingCell?: string
  currentLane?: string
  currentFileId?: string
  selection?: PresenceSelection
  ts: number
}

export interface PresenceSelection {
  side: "target"
  anchor: number
  head: number
  /** Ephemeral, bounded text used to render a live remote caret. */
  draftText?: string
}

export interface LockState {
  cellId: string
  userId: string
  expiresAt: number
}

// ── Server → client frames ───────────────────────────────────────────────

export interface ServerEventApplied {
  t: "event.applied"
  id: string
  kind: OutboxEventKind
  project: string
  file?: string
  cell?: string
  /** Verified author username (JWT claims) — clients suppress the
   * "changed elsewhere" banner when this matches their own identity. */
  by?: string
  /** Set when the write arrived via the external Agent API channel
   * (token-bridge minted token). Clients must NOT treat such frames as
   * own-write echoes even when `by` matches their identity — the agent's
   * commit made no local outbox write, so the echo refetch is the only way
   * the approving human's editor learns the result. */
  via?: "external"
  /** `events.server_seq` of this event. Present on chain-mutating and
   * validation cell events (additive — older workers omit it). */
  serverSeq?: number
  /** The cell's CURRENT projected rows (both sides, all lanes) AFTER this
   * event's transaction committed, serialised exactly as the by-ids read
   * (GET …/cells?cellIds=) returns them, so clients can apply them without a
   * follow-up refetch. Omitted when a single request touched more than
   * `EVENT_APPLIED_ROWS_MAX_CELLS` cells (clients fall back to refetch). */
  rows?: CellRowOut[]
}
export interface ServerEventStale {
  t: "event.stale"
  id: string
  reason: string
}
/**
 * Full roster snapshot. Sent to a connection on connect. Never carries
 * `selection.draftText` — live drafts travel in `presence.draft`.
 */
export interface ServerPresence {
  t: "presence"
  users: PresenceState[]
}
/** Exactly one user's presence changed. No `selection.draftText`. */
export interface ServerPresenceDiff {
  t: "presence.diff"
  user: PresenceState
}
/** One connection's presence was removed (that socket closed). */
export interface ServerPresenceLeft {
  t: "presence.left"
  userId: string
  connId: string
}
/**
 * Live draft text for a remote caret. The DO rate-limits this per connection
 * (see PresenceTier2Batcher) — coalesce: latest wins — and bounds the text
 * itself (see PROJECT_DO_PRESENCE_DRAFT_WIRE_MAX): a draft longer than the
 * wire cap arrives clipped, so this is not necessarily the author's whole
 * draft.
 */
export interface ServerPresenceDraft {
  t: "presence.draft"
  userId: string
  connId: string
  cellId: string
  draftText: string
  ts: number
}
/**
 * AQU-1825 tier 1: the coarse, project-wide half of presence — who is
 * connected and which file each socket has open. One batched frame per tick
 * (PRESENCE_TIER1_TICK_MS), carrying only the connections whose coarse state
 * actually changed.
 *
 * `focusedCell` rides along because it is lock-bearing and changes at most
 * once per cell the user takes the lease on — the same rate as the
 * `lock.claimed` frame that already goes project-wide — so the roster can
 * still say "editing" for someone in another file. What does NOT ride along
 * is everything that moves at typing speed: `viewingCell`, the cursor
 * `selection`, and live draft text. Those are tier 2, delivered only to the
 * sockets in the same file (see presenceFrameAudience).
 */
export interface PresenceTier1Row {
  connId: string
  userId: string
  currentLane?: string
  currentFileId?: string
  focusedCell?: string
  ts: number
}
export interface ServerPresenceTier1 {
  t: "presence.tier1"
  users: PresenceTier1Row[]
}
export interface ServerLockClaimed {
  t: "lock.claimed"
  cellId: string
  by: { userId: string; ts: number }
}
export interface ServerLockReleased {
  t: "lock.released"
  cellId: string
  by: { userId: string; ts: number }
}
export interface ServerProjectArchived {
  t: "project.archived"
  project: string
  archivedAt: string | null
  deletedBy: string | null
}
/** Identity owns the durable settings row; this frame refreshes connected
 * clients' overlays and validation-derived progress immediately. */
export interface ServerProjectSettingsUpdated {
  t: "project.settings.updated"
  project: string
  version: number
}
/** Sent after a bulk import or mirror sync commits files/cells. */
export interface ServerFileProgressUpdated {
  t: "file.progress.updated"
  project: string
  file: string
  fileCreated: boolean
  /** Optional list of all touched downstream files in a coalesced batch
   *  (e.g. a completed mirror sync). Omitted on single-file notifications. */
  files?: string[]
}
/**
 * AQU-1832: a file's post-commit progress, pushed instead of polled.
 *
 * Shaped field-for-field like the `/progress` GET body it replaces, so the
 * client merges it into the resource that read feeds rather than keeping a
 * second representation of the same numbers. One frame per target lane; the
 * `event.applied` frames for the same request carry `progressPushed: true`
 * and ride ahead of it in the same `broadcast.batch`.
 *
 * The DO relays it like every other frame — it holds no progress state and
 * never synthesises one of these.
 */
export interface ServerFileProgressPushed {
  t: "file.progress.pushed"
  project: string
  file: string
  /** Target lane tag; '' is the default lane. */
  lane: string
  revision: number
  validationCount: number
  /** The pass rewrote every section row, so `sections` is the whole list. */
  complete: boolean
  counts: unknown
  sections: unknown[]
}
/**
 * AQU-346: sent to a removed member's own sockets right before the DO
 * closes them (code 4403). `userId` is the presence identity (username) —
 * the same identity used in presence/lock frames — so the client can
 * compare against its currentUsername.
 */
export interface ServerMemberRemoved {
  t: "member.removed"
  project: string
  userId: string
}
/**
 * AQU-479 push accelerator: notifies a live downstream's connected clients
 * that its upstream committed lane-relevant changes. This is a REALTIME
 * message only — never written to the `events` table, never load-bearing
 * (see the linked-projects design spec §8). A missed/dropped frame is
 * recovered by the existing lazy-pull mirror sync (AQU-476) on next file
 * open; this frame only shaves the latency down to "seconds" for clients
 * that are already connected.
 */
export interface ServerLinkUpstreamChanged {
  t: "link.upstream-changed"
  /** Downstream project this frame targets (the DO's own project id). */
  project: string
  /** Upstream project that committed the change. */
  upstream: string
  /** Highest upstream server_seq in the committed batch — an upper bound the
   *  client can compare against its own last-seen cursor (advisory only;
   *  the authoritative cursor lives server-side in `link-sync.ts`). */
  untilSeq: number
  /** Files touched by the batch (uncapped — batches are already request-scoped). */
  fileIds: string[]
  /** Cell ids touched by the batch, capped (see link-notify.ts) — enough to hint a
   *  targeted refetch without growing the frame unbounded for big imports. */
  cellIds: string[]
  /** AQU-1545: the batch created or renamed a file, so after syncing the
   *  client must re-read the project's file list, not just the open file's
   *  cells. Absent from older workers — read as false. */
  filesChanged?: boolean
}
/**
 * Slice D2: relay of contextual-pipeline activity (run state / scene / span
 * progress) to connected clients. REALTIME ONLY — never written to the event
 * log, never load-bearing; the SPA re-hydrates its mirror from the run
 * snapshot on file open, this frame just removes the polling latency.
 */
export interface ServerContextualActivity {
  t: "contextual.activity"
  project: string
  frame: ContextualFrame
}
/**
 * Reply to a client `ping`, sent to that socket only. Liveness for the
 * client: a socket that stops receiving pongs is half-open (a proxy, NAT or
 * sleeping laptop dropped one leg) and must be replaced — without this the
 * client keeps a dead socket forever and silently misses every broadcast.
 */
export interface ServerPong {
  t: "pong"
  /** Echo of the ping's `ts`, when it sent one. */
  ts?: number
}
/**
 * AQU-1839: the expiry of the verified token this connection is currently
 * authorized by, in epoch ms (null in ALLOW_UNAUTHENTICATED dev, where there
 * is no token to expire). Sent to the socket at handshake and again after
 * every accepted `token.refresh`.
 *
 * Its arrival is also how the client learns this worker supports in-band
 * refresh at all: a worker that predates it sends nothing, and the client
 * keeps the old behaviour of being closed at expiry and reconnecting.
 */
export interface ServerTokenExpiry {
  t: "token.expiry"
  expiresAt: number | null
}

export type ProjectDoServerMessage =
  | ServerPong
  | ServerTokenExpiry
  | ServerEventApplied
  | ServerEventStale
  | ServerPresence
  | ServerPresenceDiff
  | ServerPresenceLeft
  | ServerPresenceDraft
  | ServerPresenceTier1
  | ServerLockClaimed
  | ServerLockReleased
  | ServerProjectArchived
  | ServerProjectSettingsUpdated
  | ServerFileProgressUpdated
  | ServerFileProgressPushed
  | ServerMemberRemoved
  | ServerLinkUpstreamChanged
  | ServerContextualActivity

/**
 * Additive `__broadcast` envelope (PERF-8): POST /events batches all of a
 * project's `event.applied` frames into ONE subrequest per (project, request)
 * instead of one per committed event. The DO unpacks it into the same
 * per-message WS frames clients already parse — the client protocol is
 * unchanged.
 */
export interface ProjectDoBroadcastBatch {
  t: "broadcast.batch"
  messages: ProjectDoServerMessage[]
}

/**
 * Unpack a `__broadcast` POST body into the server frames to fan out.
 *
 * Accepts BOTH the legacy single-message body (any JSON value — mirroring the
 * old handler's cast-and-broadcast leniency; callers are trusted internal
 * workers behind the SYNC_SECRET_KEY gate) and the batched envelope above.
 * A malformed envelope (non-array `messages`) yields no frames rather than
 * leaking the raw envelope to WS clients.
 */
export function unpackBroadcastBody(body: unknown): ProjectDoServerMessage[] {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const m = body as Record<string, unknown>
    if (m.t === "broadcast.batch") {
      return Array.isArray(m.messages) ? (m.messages as ProjectDoServerMessage[]) : []
    }
  }
  return [body as ProjectDoServerMessage]
}

// ── Client → server frames ───────────────────────────────────────────────

export interface ClientOutboxEvent {
  t: "outbox.event"
  event: OutboxRawEvent
}
export interface ClientFocusClaim {
  t: "focus.claim"
  cellId: string
  leaseMs?: number
}
export interface ClientFocusRenew {
  t: "focus.renew"
  cellId: string
}
export interface ClientFocusRelease {
  t: "focus.release"
  cellId: string
}
export interface ClientPresenceUpdate {
  t: "presence.update"
  currentLane?: string | null
  currentFileId?: string | null
  focusedCell?: string | null
  viewingCell?: string | null
  selection?: PresenceSelection | null
}
/** Client heartbeat; answered with `pong` (see ServerPong). */
export interface ClientPing {
  t: "ping"
  ts?: number
}
/**
 * AQU-1839: a freshly minted sync token for THIS connection, sent before the
 * current one expires. Accepting it in-band re-resolves the connection's role
 * and pushes its expiry out, so a tab left open all day keeps one socket
 * instead of being closed and reconnecting every token TTL (15 min).
 */
export interface ClientTokenRefresh {
  t: "token.refresh"
  token: string
}
export type ProjectDoClientMessage =
  | ClientPing
  | ClientTokenRefresh
  | ClientOutboxEvent
  | ClientFocusClaim
  | ClientFocusRenew
  | ClientFocusRelease
  | ClientPresenceUpdate

/**
 * Parse a wire-format JSON string into a typed client message. Returns null
 * when the frame is malformed.
 */
export function parseProjectDoClientMessage(raw: string): ProjectDoClientMessage | null {
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return null
  }
  if (!obj || typeof obj !== "object") return null
  const m = obj as Record<string, unknown>
  const t = m.t
  if (t === "ping") {
    return typeof m.ts === "number" && Number.isFinite(m.ts) ? { t: "ping", ts: m.ts } : { t: "ping" }
  }
  if (t === "token.refresh") {
    if (typeof m.token !== "string" || m.token.length === 0) return null
    return { t: "token.refresh", token: m.token }
  }
  if (t === "focus.claim") {
    if (typeof m.cellId !== "string") return null
    return {
      t: "focus.claim",
      cellId: m.cellId,
      ...(typeof m.leaseMs === "number" ? { leaseMs: m.leaseMs } : {}),
    }
  }
  if (t === "focus.renew" || t === "focus.release") {
    if (typeof m.cellId !== "string") return null
    return { t, cellId: m.cellId }
  }
  if (t === "presence.update") {
    const out: ClientPresenceUpdate = { t: "presence.update" }
    if ("currentLane" in m) {
      if (m.currentLane !== null && typeof m.currentLane !== "string") return null
      out.currentLane = m.currentLane
    }
    if ("currentFileId" in m) {
      if (m.currentFileId !== null && typeof m.currentFileId !== "string") return null
      out.currentFileId = m.currentFileId
    }
    if ("focusedCell" in m) {
      if (m.focusedCell !== null && typeof m.focusedCell !== "string") return null
      out.focusedCell = m.focusedCell
    }
    if ("viewingCell" in m) {
      if (m.viewingCell !== null && typeof m.viewingCell !== "string") return null
      out.viewingCell = m.viewingCell
    }
    if ("selection" in m) {
      if (m.selection !== null && !isPresenceSelection(m.selection)) return null
      out.selection = m.selection
    }
    return out
  }
  if (t === "outbox.event") {
    const ev = m.event
    if (!ev || typeof ev !== "object") return null
    return { t: "outbox.event", event: ev as OutboxRawEvent }
  }
  return null
}

/**
 * Accept the client's connId when it is a sane opaque token and not already
 * held by a live socket of a DIFFERENT user; otherwise mint one.
 *
 * AQU-1791: a collision is no longer necessarily a buggy client. The client
 * now keeps one connId per tab in sessionStorage, so a tab that reconnects
 * after a dirty drop re-presents the id its previous socket used — and that
 * previous socket is still in the DO's connection map, because a socket that
 * dies without a close frame is only noticed by the heartbeat sweep below.
 * Refusing the id there is what produced the reported ghosts: the tab came
 * back under a fresh id and the dead one's row stayed in the roster.
 *
 * So a collision whose holder is the SAME verified user is a takeover: the
 * caller retires the superseded socket and the returning tab reuses its row.
 * A collision across users is still refused (a client must not be able to
 * evict someone else's presence by guessing their connId), as is a collision
 * when the caller passes no identity.
 */
export function resolveConnId(
  requested: string | null,
  connections: ReadonlyMap<unknown, { connId: string; userId?: string }>,
  requestingUserId?: string,
): string {
  if (requested && /^[A-Za-z0-9_-]{8,64}$/.test(requested)) {
    let takenByOther = false
    for (const c of connections.values()) {
      if (c.connId !== requested) continue
      if (requestingUserId !== undefined && c.userId === requestingUserId) continue
      takenByOther = true
      break
    }
    if (!takenByOther) return requested
  }
  return crypto.randomUUID()
}

/**
 * AQU-1791: how long a connection that has proven it heartbeats may go silent
 * before the DO treats its socket as dead and retires it.
 *
 * The client pings every 25s (`heartbeatIntervalMs` in ws-reconciler.ts), so
 * three missed pings is the bar — short enough that a field team's ghost row
 * clears within a couple of minutes, long enough that an ordinary GC pause,
 * a backgrounded tab's throttled timer or one dropped frame never evicts a
 * live user.
 */
export const PRESENCE_HEARTBEAT_TTL_MS = 90_000

/** The per-connection bookkeeping the heartbeat sweep reads. */
export interface HeartbeatTracked {
  connId: string
  userId: string
  /** Epoch ms of the last frame received from this socket. */
  lastSeenAt: number
  /**
   * Whether this socket has ever sent a `ping`. Only a connection that has
   * proven it heartbeats is subject to the TTL — an older client that never
   * pings would otherwise be evicted every TTL while perfectly alive, the
   * same guard the client applies before killing silent sockets
   * (`serverPongSeen` in ws-reconciler.ts).
   */
  heartbeatSeen: boolean
}

/**
 * AQU-1791: connections that are half-open — still in the DO's map, so
 * `sweepOrphanedPresence` (AQU-1374) considers their rows live, but silent
 * well past the heartbeat they themselves established.
 *
 * This is the case AQU-1374 could not reach. A VPN drop, a sleeping laptop or
 * a carrier handover leaves the socket OPEN on the server with no close/error
 * event, so the row keeps a live connId and the roster keeps the ghost until
 * the DO is evicted. The client's own reconnect then adds a second row, which
 * is why one person in one tab was listed two or three times as "viewing".
 *
 * Returns the connections to retire; the caller closes each socket and runs
 * its normal disconnect path, so presence.left / lock.released are emitted
 * exactly as a clean close would.
 */
export function selectStaleConnections<T extends HeartbeatTracked>(
  connections: Iterable<T>,
  now: number,
  ttlMs: number = PRESENCE_HEARTBEAT_TTL_MS,
): T[] {
  const stale: T[] = []
  for (const conn of connections) {
    if (!conn.heartbeatSeen) continue
    if (now - conn.lastSeenAt <= ttlMs) continue
    stale.push(conn)
  }
  return stale
}

// ── Lock state transitions (pure) ─────────────────────────────────────────

/**
 * Who is acting: the socket (`connId`, presence key) and the verified user
 * behind it (`userId`, lock owner). Locks stay per USER — see applyDisconnect.
 */
export interface PresenceIdentity {
  connId: string
  userId: string
}

export interface LockTransitionResult {
  /** New locks map. */
  locks: Map<string, LockState>
  /** New presence map. */
  presence: Map<string, PresenceState>
  /** Server frames to broadcast (in order). */
  emit: ProjectDoServerMessage[]
  /**
   * Frames to send only to the requesting connection — used when a claim is
   * rejected because someone else holds the lock; the server tells the
   * requestor about the existing holder so its optimistic UI can roll back.
   */
  emitTo: ProjectDoServerMessage[]
}

function clone<K, V>(m: ReadonlyMap<K, V>): Map<K, V> {
  return new Map(m)
}

function isPresenceSelection(value: unknown): value is PresenceSelection {
  if (!value || typeof value !== "object") return false
  const v = value as Record<string, unknown>
  return (
    v.side === "target" &&
    typeof v.anchor === "number" &&
    Number.isFinite(v.anchor) &&
    typeof v.head === "number" &&
    Number.isFinite(v.head) &&
    (v.draftText === undefined ||
      (typeof v.draftText === "string" &&
        v.draftText.length <= PROJECT_DO_MAX_PRESENCE_DRAFT_LENGTH))
  )
}

function sameSelection(a: PresenceSelection | undefined, b: PresenceSelection | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.side === b.side &&
    a.anchor === b.anchor &&
    a.head === b.head &&
    a.draftText === b.draftText
  )
}

/**
 * Content equality, deliberately ignoring `ts`: every presence.update stamps
 * `ts = now`, so comparing it made this always false and turned each
 * unchanged repeat (selection re-sends, resumed tabs) into a fan-out
 * `presence.diff` to every peer.
 */
function samePresence(a: PresenceState | undefined, b: PresenceState | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.connId === b.connId &&
    a.userId === b.userId &&
    a.focusedCell === b.focusedCell &&
    a.viewingCell === b.viewingCell &&
    a.currentLane === b.currentLane &&
    a.currentFileId === b.currentFileId &&
    sameSelection(a.selection, b.selection)
  )
}

/**
 * AQU-1831: the wire form of a draft — itself when short enough, otherwise its
 * first PROJECT_DO_PRESENCE_DRAFT_WIRE_MAX characters with the last replaced
 * by an ellipsis.
 */
export function boundPresenceDraftText(text: string): string {
  if (text.length <= PROJECT_DO_PRESENCE_DRAFT_WIRE_MAX) return text
  let cut = text.slice(0, PROJECT_DO_PRESENCE_DRAFT_WIRE_MAX - 1)
  // Never cut a surrogate pair in half: a lone high surrogate is an unpaired
  // code unit, which renders as a replacement character rather than the
  // emoji/CJK glyph it came from.
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut}\u2026`
}

/** Copy of a presence row with `selection.draftText` removed. */
export function stripPresenceDraft(user: PresenceState): PresenceState {
  if (!user.selection || user.selection.draftText === undefined) return user
  const { draftText: _draft, ...selection } = user.selection
  return { ...user, selection }
}

/**
 * AQU-1825: copy of a presence row with the tier-2 detail removed — the
 * cursor `selection` and the non-lock-bearing `viewingCell`. What is left is
 * the coarse "who, and in which file" state that every member of the project
 * may see.
 */
export function stripPresenceDetail(user: PresenceState): PresenceState {
  if (user.selection === undefined && user.viewingCell === undefined) return user
  const { selection: _sel, viewingCell: _viewing, ...coarse } = user
  return coarse
}

/**
 * AQU-1825: the connect snapshot as seen by a socket sitting in `viewerFileId`
 * — full rows for the peers in that same file, coarse (tier-1) rows for
 * everyone else. A socket connects before it has published a file, so at
 * handshake every peer who IS in a file reads as coarse; the DO backfills the
 * detail for one file's peers when the socket announces that it opened it.
 */
export function presenceSnapshotFor(
  presence: ReadonlyMap<string, PresenceState>,
  viewerFileId: string | undefined,
): ServerPresence {
  return {
    t: "presence",
    users: Array.from(presence.values(), (user) =>
      // Dropping the whole `selection` takes the draft text with it, so the
      // coarse branch needs no separate draft strip.
      user.currentFileId === viewerFileId ? stripPresenceDraft(user) : stripPresenceDetail(user),
    ),
  }
}

/** AQU-1825: the tier-1 (coarse) projection of a presence row. */
export function presenceTier1Row(user: PresenceState): PresenceTier1Row {
  return {
    connId: user.connId,
    userId: user.userId,
    ...(user.currentLane !== undefined ? { currentLane: user.currentLane } : {}),
    ...(user.currentFileId !== undefined ? { currentFileId: user.currentFileId } : {}),
    ...(user.focusedCell !== undefined ? { focusedCell: user.focusedCell } : {}),
    ts: user.ts,
  }
}

/**
 * Coarse equality, deliberately ignoring `ts`: a cursor move restamps the
 * presence row without changing anything tier 1 reports, and must not cost
 * the project a frame.
 */
export function sameTier1Row(a: PresenceTier1Row | undefined, b: PresenceTier1Row | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.connId === b.connId &&
    a.userId === b.userId &&
    a.currentLane === b.currentLane &&
    a.currentFileId === b.currentFileId &&
    a.focusedCell === b.focusedCell
  )
}

/**
 * AQU-1825: who a server frame is for.
 *
 * `all` is the project: content events, locks, settings, `presence.left`, and
 * the batched tier-1 roster frame. `file` is the tier-2 audience — the sockets
 * whose own `currentFileId` matches, which is where a cursor or a live draft
 * means anything. A frame about a socket that has no file open scopes to the
 * sockets that likewise have none (clients predating `currentFileId` all sit
 * in that one bucket, so they keep today's behaviour).
 */
export function presenceFrameAudience(
  msg: ProjectDoServerMessage,
  presence: ReadonlyMap<string, PresenceState>,
): { scope: "all" } | { scope: "file"; fileId: string | undefined } {
  if (msg.t === "presence.diff") return { scope: "file", fileId: msg.user.currentFileId }
  if (msg.t === "presence.draft") {
    return { scope: "file", fileId: presence.get(msg.connId)?.currentFileId }
  }
  return { scope: "all" }
}

function presenceDiff(user: PresenceState): ServerPresenceDiff {
  return { t: "presence.diff", user: stripPresenceDraft(user) }
}

/**
 * AQU-1162: the `connId` a presence frame describes, or `undefined` for frames
 * that aren't about one connection's presence. Callers use it to skip the
 * socket the frame is about — a client can't act on its own presence (every
 * consumer filters self rows back out), so echoing it is pure fan-out cost.
 */
export function presenceFrameOwnerConnId(msg: ProjectDoServerMessage): string | undefined {
  if (msg.t === "presence.diff") return msg.user.connId
  if (msg.t === "presence.draft") return msg.connId
  return undefined
}

function clearFocusedPresence(cur: PresenceState, now: number): PresenceState {
  return {
    connId: cur.connId,
    userId: cur.userId,
    ...(cur.currentLane !== undefined ? { currentLane: cur.currentLane } : {}),
    ...(cur.currentFileId ? { currentFileId: cur.currentFileId } : {}),
    // Losing the lease does not move the user: they are still on that row.
    ...(cur.viewingCell ? { viewingCell: cur.viewingCell } : {}),
    ts: now,
  }
}

/**
 * Handle a focus.claim request from a client.
 *
 * RACE-5 ack contract (verified, no changes needed):
 *   - On DENY  → result.emitTo carries a `lock.claimed` frame naming the current
 *     holder; the DO sends it synchronously to the requesting connection only.
 *     The claimer's optimistic UI can roll back immediately without waiting for
 *     a broadcast round-trip.
 *   - On GRANT → result.emit carries `lock.claimed` + `presence.diff` broadcast to
 *     ALL connections (including the claimer). Because the DO is single-threaded
 *     per-instance and processes messages sequentially, the grant is serialised —
 *     no two concurrent claims for the same cell can both succeed.
 *
 * Wave-2 client contract: EditorTable should listen for the `emitTo` deny path
 * (a `lock.claimed` message where `by.userId !== currentUser`) to roll back an
 * optimistic UI lock claim instantly, rather than waiting for the broadcast echo.
 */
export function applyFocusClaim(
  locks: ReadonlyMap<string, LockState>,
  presence: ReadonlyMap<string, PresenceState>,
  who: PresenceIdentity,
  msg: ClientFocusClaim,
  now: number,
): LockTransitionResult {
  const { connId, userId } = who
  const leaseMs = msg.leaseMs ?? PROJECT_DO_DEFAULT_LEASE_MS
  const nextLocks = clone(locks)
  const nextPresence = clone(presence)
  const existing = nextLocks.get(msg.cellId)
  if (existing && existing.userId !== userId && existing.expiresAt > now) {
    return {
      locks: nextLocks,
      presence: nextPresence,
      emit: [],
      emitTo: [
        {
          t: "lock.claimed",
          cellId: msg.cellId,
          by: { userId: existing.userId, ts: existing.expiresAt - leaseMs },
        },
      ],
    }
  }
  nextLocks.set(msg.cellId, {
    cellId: msg.cellId,
    userId,
    expiresAt: now + leaseMs,
  })
  const cur = nextPresence.get(connId) ?? { connId, userId, ts: now }
  const { selection, ...rest } = cur
  const nextUser: PresenceState = {
    ...rest,
    focusedCell: msg.cellId,
    ...(cur.focusedCell === msg.cellId && selection ? { selection } : {}),
    ts: now,
  }
  nextPresence.set(connId, nextUser)
  return {
    locks: nextLocks,
    presence: nextPresence,
    emit: [
      { t: "lock.claimed", cellId: msg.cellId, by: { userId, ts: now } },
      presenceDiff(nextUser),
    ],
    emitTo: [],
  }
}

export function applyFocusRenew(
  locks: ReadonlyMap<string, LockState>,
  presence: ReadonlyMap<string, PresenceState>,
  who: PresenceIdentity,
  msg: ClientFocusRenew,
  now: number,
  leaseMs: number = PROJECT_DO_DEFAULT_LEASE_MS,
): LockTransitionResult {
  const nextLocks = clone(locks)
  const lock = nextLocks.get(msg.cellId)
  if (lock && lock.userId === who.userId) {
    nextLocks.set(msg.cellId, { ...lock, expiresAt: now + leaseMs })
  }
  return { locks: nextLocks, presence: new Map(presence), emit: [], emitTo: [] }
}

export function applyFocusRelease(
  locks: ReadonlyMap<string, LockState>,
  presence: ReadonlyMap<string, PresenceState>,
  who: PresenceIdentity,
  msg: ClientFocusRelease,
  now: number,
): LockTransitionResult {
  const { connId, userId } = who
  const nextLocks = clone(locks)
  const nextPresence = clone(presence)
  const lock = nextLocks.get(msg.cellId)
  if (!lock || lock.userId !== userId) {
    return { locks: nextLocks, presence: nextPresence, emit: [], emitTo: [] }
  }
  nextLocks.delete(msg.cellId)
  const emit: ProjectDoServerMessage[] = [
    { t: "lock.released", cellId: msg.cellId, by: { userId, ts: now } },
  ]
  // Only the releasing socket's row loses focusedCell. A sibling tab of the
  // same user that is still in the cell keeps its row and re-claims the
  // lease itself on the lock.released echo (client AQU-1154 path).
  const cur = nextPresence.get(connId)
  if (cur && cur.focusedCell === msg.cellId) {
    const cleared = clearFocusedPresence(cur, now)
    nextPresence.set(connId, cleared)
    emit.push(presenceDiff(cleared))
  }
  return { locks: nextLocks, presence: nextPresence, emit, emitTo: [] }
}

export function applyPresenceUpdate(
  presence: ReadonlyMap<string, PresenceState>,
  who: PresenceIdentity,
  msg: ClientPresenceUpdate,
  now: number,
): { presence: Map<string, PresenceState>; emit: ProjectDoServerMessage[] } {
  const { connId, userId } = who
  const nextPresence = clone(presence)
  const before = nextPresence.get(connId)
  const next: PresenceState = { ...(before ?? { connId, userId, ts: now }), connId, userId, ts: now }

  if ("currentLane" in msg) {
    if (typeof msg.currentLane === "string") {
      next.currentLane = msg.currentLane
    } else {
      delete next.currentLane
    }
  }
  if ("currentFileId" in msg) {
    if (typeof msg.currentFileId === "string") {
      next.currentFileId = msg.currentFileId
    } else {
      delete next.currentFileId
    }
  }
  if ("focusedCell" in msg) {
    if (typeof msg.focusedCell === "string") {
      // Focus is lock-bearing and must be granted only by focus.claim.
      // presence.update may keep/refresh the existing focused cell, but it
      // cannot acquire a new one by itself.
      if (next.focusedCell !== msg.focusedCell) delete next.selection
    } else {
      delete next.focusedCell
      delete next.selection
    }
  }
  if ("viewingCell" in msg) {
    if (typeof msg.viewingCell === "string") next.viewingCell = msg.viewingCell
    else delete next.viewingCell
  }
  if ("selection" in msg) {
    if (msg.selection && next.focusedCell) {
      next.selection = msg.selection
    } else {
      delete next.selection
    }
  }

  if (samePresence(before, next)) {
    return { presence: nextPresence, emit: [] }
  }

  nextPresence.set(connId, next)
  const emit: ProjectDoServerMessage[] = [presenceDiff(next)]
  const draftText = next.selection?.draftText
  if (draftText !== undefined && next.focusedCell) {
    // AQU-1831: compare what would actually go OUT, not what is stored.
    // Editing past the wire cap produces byte-identical frames, and noticing
    // that is the cheapest way to stop paying 2 KB per keystroke for a draft
    // whose visible head never changes.
    const wire = boundPresenceDraftText(draftText)
    const beforeDraft = before?.selection?.draftText
    const beforeWire = beforeDraft === undefined ? undefined : boundPresenceDraftText(beforeDraft)
    if (wire !== beforeWire) {
      emit.push({
        t: "presence.draft",
        userId,
        connId,
        cellId: next.focusedCell,
        draftText: wire,
        ts: now,
      })
    }
  }
  return { presence: nextPresence, emit }
}

/**
 * AQU-1831: coalescing tick for inbound `presence.update` frames.
 *
 * Tier-2 presence — the caret, the viewed row, the live draft — changes at
 * typing speed: the editor publishes a selection roughly every 120 ms and a
 * draft on each idle debounce. Every frame costs the project DO a parse, a
 * presence-map clone, a content compare and a fan-out to every socket, all on
 * the DO's single thread — so one fast (or misbehaving) client could spend the
 * whole project's latency budget.
 *
 * This bounds that work per CONNECTION. The first update in a window is
 * applied and broadcast immediately, because a one-off — opening a file,
 * clicking a row — must not feel laggy. Everything arriving inside the window
 * is merged into one pending patch and applied once when the window ends, so a
 * client sending 100 frames/s costs the DO 1000/`tickMs` applies per second —
 * five at a 200 ms tick — rather than a hundred.
 *
 * Merging rather than dropping is what makes it safe: `presence.update` is a
 * PATCH, not a full publish — each call site in the workspace sends only the
 * keys it owns — so a discarded frame could strand a peer's row in the file
 * they just left. Coalescing loses intermediate positions (which nobody can
 * read at 120 ms anyway) and never loses the latest one.
 *
 * In-memory only, like the rest of the DO's state, and safe to be: under
 * AQU-1836 hibernation a pending tick keeps the DO resident until it fires
 * (the runtime never hibernates with a `setTimeout` outstanding), so a queued
 * patch is never lost to an eviction; and if the instance does die, the next
 * client publish re-establishes the row.
 */
export const PRESENCE_TIER2_TICK_MS = 200

/**
 * Fold a later patch onto an earlier one. Later keys win; keys only the
 * earlier patch carried survive — including ones explicitly set to `null`,
 * which is how the client clears a field (the parser puts a key in the object
 * only when the client sent it, so spreading preserves that distinction).
 */
export function mergePresenceUpdate(
  base: ClientPresenceUpdate | null,
  next: ClientPresenceUpdate,
): ClientPresenceUpdate {
  if (!base) return next
  return { ...base, ...next, t: "presence.update" }
}

export class PresenceTier2Batcher {
  private readonly windows = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; pending: ClientPresenceUpdate | null }
  >()

  constructor(
    private readonly apply: (connId: string, msg: ClientPresenceUpdate) => void,
    private readonly tickMs: number = PRESENCE_TIER2_TICK_MS,
  ) {}

  push(connId: string, msg: ClientPresenceUpdate): void {
    const open = this.windows.get(connId)
    if (open) {
      open.pending = mergePresenceUpdate(open.pending, msg)
      return
    }
    this.apply(connId, msg)
    this.arm(connId)
  }

  /**
   * Apply a connection's held patch now, ahead of its tick.
   *
   * A held patch was SENT before whatever the socket sends next, so a frame
   * that is handled on arrival must not overtake it. `focus.claim` is such a
   * frame: leaving a cell queues `focusedCell: null` here, entering the next
   * one claims at once, and a tick that fires afterwards would clear the focus
   * the claim just granted — the peer keeps the lease but vanishes from
   * everyone's "X is editing" until they leave the cell.
   *
   * The window stays open, so this adds no applies beyond one per frame that
   * asks for it; later updates still coalesce into the same tick.
   */
  flush(connId: string): void {
    const open = this.windows.get(connId)
    if (!open?.pending) return
    const msg = open.pending
    open.pending = null
    this.apply(connId, msg)
  }

  /** Drop any held patch + timer for a connection (disconnect). */
  clear(connId: string): void {
    const open = this.windows.get(connId)
    if (!open) return
    clearTimeout(open.timer)
    this.windows.delete(connId)
  }

  private arm(connId: string): void {
    const timer = setTimeout(() => {
      const open = this.windows.get(connId)
      if (!open) return
      if (open.pending) {
        const msg = open.pending
        open.pending = null
        this.apply(connId, msg)
        this.arm(connId)
      } else {
        this.windows.delete(connId)
      }
    }, this.tickMs)
    this.windows.set(connId, { timer, pending: null })
  }
}

/**
 * AQU-1831: per-connection token bucket over inbound presence frames.
 *
 * The tick batcher bounds the work one connection can cause, but not the
 * frames it can send: a client looping `presence.update` as fast as the socket
 * drains still makes the DO JSON.parse every one. The bucket is the outer
 * floodgate — wide enough that no legitimate client reaches it (the
 * workspace's publishers together top out near 10/s between caret, draft and
 * viewed-row updates, and the batcher keeps a burst from costing anything),
 * and decisive when one does: the socket is closed rather than quietly
 * degraded, so the condition is visible instead of looking like lag.
 *
 * Closing is also the state-safe answer. Dropping frames could strand a row,
 * because the frames are patches; a closed socket reconnects under
 * ws-reconciler's backoff and republishes its whole presence on open, so the
 * roster re-converges.
 */
export const PRESENCE_FLOOD_BURST = 40
export const PRESENCE_FLOOD_REFILL_PER_SEC = 20

export class PresenceFloodGuard {
  private readonly buckets = new Map<string, { tokens: number; at: number }>()

  constructor(
    private readonly burst: number = PRESENCE_FLOOD_BURST,
    private readonly refillPerSec: number = PRESENCE_FLOOD_REFILL_PER_SEC,
  ) {}

  /** True while the connection is within budget; false once it is flooding. */
  allow(connId: string, now: number): boolean {
    const bucket = this.buckets.get(connId)
    if (!bucket) {
      this.buckets.set(connId, { tokens: this.burst - 1, at: now })
      return true
    }
    const tokens = Math.min(
      this.burst,
      bucket.tokens + (Math.max(0, now - bucket.at) / 1000) * this.refillPerSec,
    )
    bucket.at = now
    if (tokens < 1) {
      bucket.tokens = tokens
      return false
    }
    bucket.tokens = tokens - 1
    return true
  }

  clear(connId: string): void {
    this.buckets.delete(connId)
  }
}

/**
 * AQU-1825: the tier-1 tick. Project-wide presence is coarse enough that one
 * frame every quarter second is indistinguishable from live (the ticket's bar
 * is "within about one second"), and it turns a workshop's O(room²) stream of
 * per-keystroke frames into a bounded trickle.
 */
export const PRESENCE_TIER1_TICK_MS = 250

/**
 * Batches coarse presence changes into one `presence.tier1` frame per tick.
 *
 * Latest-wins per connection, and a push whose coarse row matches what that
 * connection last had sent is dropped outright — so a client publishing
 * presence every ~650 ms while typing, and a cursor moving every ~120 ms,
 * produce no project-wide frames at all between file switches.
 *
 * In-memory only, and safe to be: under AQU-1836 hibernation a pending tick
 * keeps the DO resident until it fires (the runtime never hibernates with a
 * `setTimeout` outstanding), so nothing queued is lost; and `lastSent` is a
 * cache — after an eviction it is empty, so the first push per connection
 * re-sends that connection's coarse row once, which the client merge absorbs.
 */
export class PresenceTier1Batcher {
  private readonly pending = new Map<string, PresenceTier1Row>()
  private readonly lastSent = new Map<string, PresenceTier1Row>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly send: (frame: ServerPresenceTier1) => void,
    private readonly windowMs: number = PRESENCE_TIER1_TICK_MS,
  ) {}

  /** Queue a row; no-op when nothing tier 1 reports has changed. */
  push(row: PresenceTier1Row): void {
    if (sameTier1Row(this.pending.get(row.connId) ?? this.lastSent.get(row.connId), row)) return
    this.pending.set(row.connId, row)
    if (this.timer === null) this.timer = setTimeout(() => this.flush(), this.windowMs)
  }

  /** Drop a connection's queued row and its sent-state (disconnect). */
  clear(connId: string): void {
    this.pending.delete(connId)
    this.lastSent.delete(connId)
    if (this.pending.size === 0) this.cancelTimer()
  }

  /** Send whatever is queued now and close the window. */
  flush(): void {
    this.cancelTimer()
    if (this.pending.size === 0) return
    const users = Array.from(this.pending.values())
    this.pending.clear()
    for (const row of users) this.lastSent.set(row.connId, row)
    this.send({ t: "presence.tier1", users })
  }

  /** Drop every timer and all state (last socket closed / DO shutting down). */
  dispose(): void {
    this.cancelTimer()
    this.pending.clear()
    this.lastSent.clear()
  }

  private cancelTimer(): void {
    if (this.timer === null) return
    clearTimeout(this.timer)
    this.timer = null
  }
}

/**
 * On WS close: drop THIS connection's presence row (always — presence is
 * per-connection) and release the user's locks only when no other socket of
 * theirs remains.
 *
 * Multi-tab safety: focus-locks are per-user (not per-connection) — a lock
 * claimed from tab A must survive tab B closing. Pass `remainingConnectionsForUser`
 * (number of OTHER connections the DO still has open for this userId after
 * removing the closing one). When > 0, locks stay intact so the other tabs
 * can keep editing without losing their claimed cells.
 */
export function applyDisconnect(
  locks: ReadonlyMap<string, LockState>,
  presence: ReadonlyMap<string, PresenceState>,
  who: PresenceIdentity,
  now: number,
  remainingConnectionsForUser = 0,
): LockTransitionResult {
  const { connId, userId } = who
  const nextLocks = clone(locks)
  const nextPresence = clone(presence)
  const hadPresence = nextPresence.delete(connId)
  const emit: ProjectDoServerMessage[] = []
  if (remainingConnectionsForUser === 0) {
    for (const [cellId, lock] of nextLocks) {
      if (lock.userId !== userId) continue
      nextLocks.delete(cellId)
      emit.push({ t: "lock.released", cellId, by: { userId, ts: now } })
    }
  }
  if (hadPresence) emit.push({ t: "presence.left", userId, connId })
  return { locks: nextLocks, presence: nextPresence, emit, emitTo: [] }
}

/**
 * AQU-1839: decide whether an in-band `token.refresh` may re-authorize an open
 * connection. Pure so the policy is testable without a DO host; the caller
 * (ProjectSync) does the signature verification and applies the outcome.
 *
 * Two refusals matter:
 *
 *  - **identity mismatch.** A connection is authorized as one user for its
 *    whole life — presence, lock ownership and event authorship all key off
 *    that identity. Accepting a token minted for somebody else would let one
 *    socket change who it is mid-session, so the refresh is refused and the
 *    connection keeps the authorization it already had.
 *  - **already expired.** A token that is past its own `exp` buys nothing: it
 *    would leave the connection due for the very sweep it was meant to avoid,
 *    and treating it as a refresh would hide a broken client clock.
 *
 * A refresh that does not extend the expiry (a replayed token, or one minted
 * from the same cache) is still accepted: it re-resolves the role, which is
 * the other half of what the expiry close bought (see TOKEN_EXPIRED_CLOSE_CODE).
 */
export type TokenRefreshOutcome =
  | { ok: true; role: number | null; tokenExpiresAt: number }
  | { ok: false; reason: "identity-mismatch" | "expired" }

/**
 * AQU-730: the frame a lane-walled socket receives. `rows` holds the cell's
 * current text in every lane, and one payload goes to the whole project, so a
 * walled caller gets the frame without it and refetches by ids through the
 * cells route, which applies the wall. That is the path every client already
 * takes when a large batch omits `rows`. Any other frame is returned as is.
 */
export function stripAppliedRows(msg: ProjectDoServerMessage): ProjectDoServerMessage {
  if (msg.t !== "event.applied" || msg.rows === undefined) return msg
  const { rows: _rows, ...rest } = msg
  return rest
}

/**
 * [Pen test 2026-11-26] Whether a lane-walled socket may receive this frame.
 * A `presence.draft` is a peer's uncommitted text in whatever lane they are
 * editing, and the frame does not say which lane that is, so a walled socket
 * gets none: it would otherwise read every lane's keystrokes on the file it
 * has open. The caret position still arrives in `presence.diff`; only the
 * live text is withheld. A lane-aware draft (sender's lane checked against
 * the receiver's grants) can lift this later.
 */
export function deliverableToWalledSocket(msg: ProjectDoServerMessage): boolean {
  return msg.t !== "presence.draft"
}

export function resolveTokenRefresh(
  conn: { numericUserId: number | null },
  claims: { userId: number; role: number | null; exp: number },
  now: number,
): TokenRefreshOutcome {
  if (conn.numericUserId !== null && claims.userId !== conn.numericUserId) {
    return { ok: false, reason: "identity-mismatch" }
  }
  const tokenExpiresAt = claims.exp * 1000
  if (tokenExpiresAt <= now) return { ok: false, reason: "expired" }
  return { ok: true, role: claims.role, tokenExpiresAt }
}

/**
 * AQU-1839: drop every focus lock held by one user and emit the releases.
 *
 * Needed when a `token.refresh` downgrades a connection to a read-only role.
 * Before in-band refresh existed, the role change took effect by closing the
 * socket, and the disconnect path released the locks on the way out; keeping
 * the socket open has to release them explicitly, or a demoted user holds
 * every cell they had open until the lease lapses — the exact lock-out the
 * role gate on `focus.claim` exists to prevent.
 *
 * Locks are per user rather than per socket (see applyDisconnect), so this is
 * keyed by userId too: a role is a property of the account, so a downgrade
 * seen on one of the user's sockets applies to all of them.
 */
export function releaseUserLocks(
  locks: ReadonlyMap<string, LockState>,
  userId: string,
  now: number,
): { locks: Map<string, LockState>; emit: ProjectDoServerMessage[] } {
  const nextLocks = clone(locks)
  const emit: ProjectDoServerMessage[] = []
  for (const [cellId, lock] of nextLocks) {
    if (lock.userId !== userId) continue
    nextLocks.delete(cellId)
    emit.push({ t: "lock.released", cellId, by: { userId, ts: now } })
  }
  return { locks: nextLocks, emit }
}

/**
 * AQU-1374: reconcile the presence roster against the DO's live sockets.
 *
 * Presence rows are created at handshake and removed by applyDisconnect, which
 * only runs when the socket's `close`/`error` event fires. A connection that
 * dies without one — a sleeping laptop, a dropped mobile network, a tunnel
 * killed mid-flight — leaves its row behind forever, because nothing else ever
 * revisits the map. The client reconnects under a FRESH connId (see
 * ws-reconciler's `?connId=`, generated per socket session), so each silent
 * drop adds a row rather than replacing one: one person in one tab was showing
 * up as six "viewing" peers to everyone else on the project.
 *
 * Every row is keyed by the connId of the socket that created it, so a row
 * whose connId no longer has a live connection is definitively orphaned. That
 * makes this exact rather than heuristic — unlike a `presence.update`-based
 * TTL, which would evict a live but idle user, since the client publishes
 * presence only on change.
 *
 * AQU-1791: this reaches only rows whose socket has LEFT the connection map.
 * A half-open socket is still in it, so its row still looks live here — that
 * residue is what `selectStaleConnections` (above) retires, keyed off the
 * client's `ping` heartbeat rather than its presence traffic.
 *
 * Emits `presence.left` per dropped row, the same frame applyDisconnect sends,
 * so `PresenceStore.applyPresenceLeft` removes the peer with no client change.
 */
export function sweepOrphanedPresence(
  presence: ReadonlyMap<string, PresenceState>,
  liveConnIds: ReadonlySet<string>,
): { presence: Map<string, PresenceState>; emit: ProjectDoServerMessage[] } {
  const nextPresence = clone(presence)
  const emit: ProjectDoServerMessage[] = []
  for (const [connId, cur] of nextPresence) {
    if (liveConnIds.has(connId)) continue
    nextPresence.delete(connId)
    emit.push({ t: "presence.left", userId: cur.userId, connId })
  }
  return { presence: nextPresence, emit }
}

/**
 * Sweep expired leases. Emits `lock.released` per dropped lease plus a
 * `presence.diff` for each user whose focused cell was cleared by it.
 */
export function sweepExpiredLeases(
  locks: ReadonlyMap<string, LockState>,
  presence: ReadonlyMap<string, PresenceState>,
  now: number,
): { locks: Map<string, LockState>; presence: Map<string, PresenceState>; emit: ProjectDoServerMessage[] } {
  const next = clone(locks)
  const nextPresence = clone(presence)
  const emit: ProjectDoServerMessage[] = []
  for (const [cellId, lock] of next) {
    if (lock.expiresAt > now) continue
    next.delete(cellId)
    emit.push({
      t: "lock.released",
      cellId,
      by: { userId: lock.userId, ts: now },
    })
    // Locks are per user; every socket of that user sitting in the cell
    // loses its focusedCell.
    for (const [connId, cur] of nextPresence) {
      if (cur.userId !== lock.userId || cur.focusedCell !== cellId) continue
      const cleared = clearFocusedPresence(cur, now)
      nextPresence.set(connId, cleared)
      emit.push(presenceDiff(cleared))
    }
  }
  return { locks: next, presence: nextPresence, emit }
}
