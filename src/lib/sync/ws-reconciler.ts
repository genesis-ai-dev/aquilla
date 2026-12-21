/**
 * WebSocket client for the per-project Durable Object (Phase 2c).
 *
 * Per AD-1: the DO holds only transient state — focus-lock leases,
 * presence, and the live event broadcast. Per AD-3: writes flow via the
 * outbox; the reconciler ships events over this WS when healthy and
 * falls back to POST `/events` otherwise.
 *
 * Server protocol (mirror of `sync-worker/src/project-do.ts`):
 *
 *   ── Server → client ────────────────────────────────────────────────
 *   { t: "event.applied", id, kind, project, file?, cell? }
 *       Server projected a winning event. Triggers revalidate of useCells,
 *       useCellHistory, etc.
 *   { t: "event.stale", id, reason }
 *       Server rejected an incoming event as a stale sibling (parent-chain
 *       mismatch). Outbox uses this to dead-letter.
 *   { t: "presence", users: [{ connId, userId, focusedCell?, currentFileId?, selection?, ts }] }
 *       Roster snapshot, one row per CONNECTION (a user with two tabs is two
 *       rows). Sent on connect; later changes arrive as presence.diff/left.
 *       AQU-1825: rows for peers in a file other than the receiver's carry
 *       tier-1 fields only (no selection, no viewingCell).
 *   { t: "presence.tier1", users: [{ connId, userId, currentFileId?, focusedCell?, ts }] }
 *       AQU-1825: batched coarse roster delta, project-wide, one frame per
 *       server tick (~250 ms) and only for connections whose coarse state
 *       changed. Tier-2 detail (cursor selection, viewingCell, live draft)
 *       travels in presence.diff / presence.draft, which the server sends
 *       only to the sockets that have the same file open.
 *   { t: "lock.claimed", cellId, by: { userId, ts } }
 *   { t: "lock.released", cellId, by: { userId, ts } }
 *       Focus-lock transitions by another user.
 *   { t: "link.upstream-changed", project, upstream, untilSeq, fileIds, cellIds, filesChanged }
 *       FRO-479 push accelerator: this project's live upstream committed
 *       lane-relevant changes. LOSSY — never load-bearing (see
 *       docs/superpowers/specs/2026-07-06-linked-projects-provenance-invalidation-design.md
 *       §8). A missed frame self-heals via the FRO-476 lazy-pull mirror sync
 *       on next file open; this is purely a latency accelerator for
 *       already-connected clients.
 *
 *   ── Client → server ────────────────────────────────────────────────
 *   { t: "outbox.event", event: OutboxRawEvent }
 *   { t: "focus.claim", cellId, leaseMs?: number }
 *   { t: "focus.renew", cellId }
 *   { t: "focus.release", cellId }
 *   { t: "presence.update", currentFileId?, focusedCell?, viewingCell?, selection? }
 *
 * This file is the *client*. The server-side DO ships in
 * `sync-worker/src/project-do.ts`. Both must remain wire-compatible.
 */

import type { OutboxRawEvent, OutboxEventKind } from "./outbox-types"
import { observeDeployment } from "../release-hints"
import { hintSyncTransport } from "../offline/network-hints"
import { recordSyncBytes } from "./connection-activity"
import type { CellRow } from "./cells-read-types"
import type { TargetPresenceSelection } from "./presence-store"
import type {
  ContextualFrame,
  ContextualRunStatus,
  ContextualSpanPhase,
} from "@/lib/contextual/run-store"
import type { ContextualDraftsFrame } from "@/lib/contextual/drafts-store"

/**
 * Everything a `contextual.activity` message may carry. Run/lane frames drive
 * the pill (run-store); draft bursts drive the in-cell suggestions
 * (drafts-store). They travel on the same channel but land in different
 * stores, so the union lives here rather than in either one.
 */
export type ContextualActivityFrame = ContextualFrame | ContextualDraftsFrame

const MAX_PRESENCE_DRAFT_LENGTH = 16_384

export interface PresenceUser {
  /**
   * Per-socket presence key stamped by the DO. Two tabs (or two people on a
   * shared test account) carry the same `userId` under different connIds.
   * Absent only from pre-connId sync workers — the parser then falls back to
   * `userId` so legacy rosters still key one row per user.
   */
  connId: string
  userId: string
  /** Lock-bearing: the cell this user holds the edit lease on. */
  focusedCell?: string
  /** Non-lock-bearing: the row the user has selected, lease or not. */
  viewingCell?: string
  currentLane?: string
  currentFileId?: string
  selection?: TargetPresenceSelection
  ts: number
}

/**
 * AQU-1825 tier 1: the coarse half of a presence row — who, and which file
 * they have open. Carries no cursor selection and no `viewingCell`; those are
 * tier 2 and only reach the sockets in that same file.
 */
export interface PresenceTier1Row {
  connId: string
  userId: string
  currentLane?: string
  currentFileId?: string
  focusedCell?: string
  ts: number
}

/**
 * AQU-1832: the counts block of a pushed progress frame — the same object the
 * `/progress` GET returns for a file or a section.
 *
 * Declared structurally here rather than imported from the progress resource
 * so the wire parser stays the only thing in this module that knows about
 * progress, and so a field the server adds (it already sends
 * `audioValidationLevels`) rides through untouched instead of being dropped
 * by a narrower re-serialisation. The parser validates the four fields every
 * consumer reads and passes the rest along.
 */
export interface PushedProgressCounts {
  totalCount: number
  filledCount: number
  validatedCount: number
  validationLevels: number[]
  audioCount?: number
  audioValidatedCount?: number
}

export type ProjectWsServerMessage =
  | {
      t: "event.applied"
      id: string
      kind: OutboxEventKind
      project: string
      file?: string
      cell?: string
      /** Actor username — populated by post-2c-γ sync workers. */
      by?: string
      /** Set when the write arrived via the external Agent API channel
       *  (server-verified from the token-bridge minted JWT). Such writes made
       *  no local outbox write, so they are never own-write echoes — even
       *  when `by` matches this client's identity. */
      via?: "external"
      /** `events.server_seq` of this event. Additive; paired with `rows`. */
      serverSeq?: number
      /** The cell's CURRENT projected rows (both sides, all lanes), serialised
       *  exactly as GET …/files/:f/cells?cellIds=<id> returns them. When
       *  present with `serverSeq`, the client lands them directly
       *  (src/lib/sync/live-apply.ts) instead of refetching. */
      rows?: CellRow[]
      /** AQU-1832: a `file.progress.pushed` frame for this event's file rides
       *  later in the SAME broadcast batch, carrying the post-commit numbers.
       *  Handlers skip the `/progress` refetch this frame used to trigger and
       *  let the push land instead. Absent from an older worker, and absent
       *  when the write produced no fan-out, so absent always means "refetch
       *  as before". */
      progressPushed?: boolean
    }
  | { t: "event.stale"; id: string; reason: string }
  | { t: "presence"; users: PresenceUser[] }
  /** Exactly one user's roster-visible state changed (no `selection.draftText`). */
  | { t: "presence.diff"; user: PresenceUser }
  /** One socket left. `connId` falls back to `userId` on pre-connId workers. */
  | { t: "presence.left"; userId: string; connId: string }
  /** Live draft text for one cell; server coalesces to ≤1 per connection per 150 ms. */
  | { t: "presence.draft"; userId: string; connId: string; cellId: string; draftText: string; ts: number }
  /** AQU-1825: batched coarse roster delta — one frame per server tick (~250 ms),
   *  carrying only the connections whose file or lease-held cell changed. */
  | { t: "presence.tier1"; users: PresenceTier1Row[] }
  | { t: "lock.claimed"; cellId: string; by: { userId: string; ts: number } }
  | { t: "lock.released"; cellId: string; by: { userId: string; ts: number } }
  | { t: "project.archived"; project: string; archivedAt?: string; deletedBy?: string }
  | { t: "project.settings.updated"; project: string; version: number }
  | { t: "file.progress.updated"; project: string; file: string; fileCreated: boolean; files?: string[] }
  /** AQU-1832: one file+lane's post-commit progress, shaped like the
   *  `/progress` body so it merges into the resource that read feeds. */
  | {
      t: "file.progress.pushed"
      project: string
      file: string
      /** Target lane tag; '' is the default lane. */
      lane: string
      revision: number
      validationCount: number
      /** The server rewrote every section row — replace, don't upsert. */
      complete: boolean
      counts: PushedProgressCounts
      sections: Array<{ key: string } & PushedProgressCounts>
    }
  /** FRO-346: this user's membership was revoked; the DO closes the socket
   *  (code 4403) right after. `userId` is the presence identity (username). */
  | { t: "member.removed"; project: string; userId: string }
  | {
      t: "link.upstream-changed"
      project: string
      upstream: string
      untilSeq: number
      fileIds: string[]
      cellIds: string[]
      /** AQU-1545: the upstream created or renamed a file — the file list
       *  moves, not just cells. False when an older worker omits it. */
      filesChanged: boolean
    }
  /** Contextual translation pipeline activity (slice D2). LOSSY — never
   *  load-bearing; the run-store mirror re-hydrates from the transport
   *  snapshot on file open. `frame` feeds `applyRemoteFrame` directly. */
  | { t: "contextual.activity"; project: string; frame: ContextualActivityFrame }

/**
 * True when an `event.applied` frame is the echo of a write THIS client just
 * made. The per-project DO broadcasts every winning event back to its origin,
 * but the committing handler already issued a targeted refetch after its
 * outbox flush — so refetching again on the echo just doubles the GET (and the
 * in-flight coalescer can't dedupe it: the handler's refetch is gated behind
 * the flush and lands after this echo's fetch has already cleared). Callers use
 * this to skip the redundant refetch (and to suppress the "remote changed"
 * banner) for their own writes.
 *
 * `by` is only populated by post-2c-γ sync workers. When absent we cannot
 * attribute the write, so we report `false` (treat as remote) — older servers
 * keep their pre-existing "always refetch" behavior rather than risk dropping a
 * real remote change.
 *
 * `via: "external"` marks an Agent API commit (sync-worker external/commit.ts
 * routes agent changesets through /events with a token minted for the
 * credential OWNER, so `by` is the owner's username). If that owner has the
 * project open, no outbox write happened in this client — there is no prior
 * targeted refetch to dedupe against, and suppressing the echo would hide the
 * agent's committed translation until a manual reload. Always remote.
 */
export function isOwnWriteEcho(
  msg: { by?: string; via?: string },
  currentUserId: string,
): boolean {
  if (msg.via === "external") return false
  return !!msg.by && msg.by === currentUserId
}

/**
 * True when a `file.progress.updated` frame means the project's visible file
 * inventory changed, so the client must re-pull its file list.
 *
 * `fileCreated` is the server's explicit signal (first chunk's file.create,
 * and — post-AQU-744 — a finalize that applied the file.restore reveal). The
 * membership check is the defensive layer: staged imports (AQU-635) create the
 * file tombstoned and reveal it only at finalize, so a client whose list was
 * fetched during the staged window receives this frame for a file id it has
 * never seen. That frame IS the reveal, whatever an older deployed worker put
 * in `fileCreated` — without the refetch the file stays invisible until a hard
 * reload.
 */
export function fileInventoryChanged(
  msg: { file: string; fileCreated: boolean; files?: readonly string[] },
  knownFileIds: { has(id: string): boolean },
): boolean {
  if (msg.fileCreated || !knownFileIds.has(msg.file)) return true
  if (msg.files) {
    for (const id of msg.files) {
      if (!knownFileIds.has(id)) return true
    }
  }
  return false
}

/**
 * True when an `event.applied` frame is a validation-state change
 * (`cell.validate` / `cell.unvalidate`). These events project into the
 * audit-stats read (`activeValidators` → the validation pill), NOT the
 * `/files/:fileId/cells` row that the targeted cell refetch pulls — so a
 * remote validation must also poke the per-cell audit-stats read, or the
 * pill shows a stale validated-by state until the next full stats poll.
 */
export function isValidationEvent(kind: string): boolean {
  return kind === "cell.validate" || kind === "cell.unvalidate"
}

export type ProjectWsClientMessage =
  | { t: "outbox.event"; event: OutboxRawEvent }
  | { t: "focus.claim"; cellId: string; leaseMs?: number }
  | { t: "focus.renew"; cellId: string }
  | { t: "focus.release"; cellId: string }
  /** Heartbeat; the DO answers `pong`. Sent by the reconciler itself.
   *  `ts` is accepted by the worker for older clients but no longer sent —
   *  see PING_FRAME. */
  | { t: "ping"; ts?: number }
  /**
   * AQU-1839: a freshly minted sync token for this open socket, sent by the
   * reconciler itself shortly before the current one expires. The DO
   * re-resolves the connection's role from it and pushes the expiry out, so
   * the socket survives instead of being closed at expiry.
   */
  | { t: "token.refresh"; token: string }
  | {
      t: "presence.update"
      currentLane?: string | null
      currentFileId?: string | null
      focusedCell?: string | null
      viewingCell?: string | null
      selection?: TargetPresenceSelection | null
    }

export interface WsReconcilerHandlers {
  /** Fires for every parsed server frame. */
  onMessage?(msg: ProjectWsServerMessage): void
  /**
   * Fires when the WS reaches OPEN state (after each successful reconnect),
   * before any frame from that socket. `connId` is this socket's presence key
   * (fresh per connect) — the presence store filters "self" by it.
   */
  onOpen?(info: { connId: string }): void
  /** Fires on close, before backoff. */
  onClose?(ev: CloseEvent): void
  /** Fires on parse errors or websocket errors. Non-fatal. */
  onError?(err: Error): void
}

export interface WsReconcilerOptions {
  projectId: string
  /** Username / userId for presence messages. Optional — used by ProjectWorkspace. */
  userId?: string
  /**
   * Returns a fresh JWT for the project DO. Called on each connect. Return
   * null when no session — the reconciler stays in the disconnected state
   * and retries when called again.
   */
  getToken(): Promise<string | null>
  /** wss://host or http://host — protocol is normalized. */
  baseUrl: string
  /** Override only for tests. */
  webSocketCtor?: typeof WebSocket
  /**
   * AQU-1838: width of the FIRST reconnect window in ms. The delay is a
   * uniform draw from this window (full jitter), not the window itself, so
   * this is the longest a first reconnect waits — not the shortest.
   */
  minBackoffMs?: number
  /** Cap the reconnect window grows to in ms. */
  maxBackoffMs?: number
  /** Injectable [0,1) source so tests can pin the jitter draw. */
  randomSource?(): number
  /** How often an open socket sends a heartbeat `ping`. 0 disables. */
  heartbeatIntervalMs?: number
  /** A socket that receives nothing within this long of a ping is dead. */
  heartbeatTimeoutMs?: number
  /**
   * AQU-1791: sessionStorage key under which this reconciler keeps its
   * presence `connId`, so every socket this TAB opens for this project reuses
   * one id (see tabConnId). Omit it and each socket gets a fresh random id.
   *
   * Only the channel that publishes presence should pass a key: two
   * reconcilers sharing one key in one tab would each take the other's row
   * over on the server and fight (the DO treats a same-user collision as a
   * returning tab). The workspace's project channel passes one; the agent
   * review and offline adapter sockets do not.
   */
  connIdStorageKey?: string
  /**
   * AQU-1839: how long before the connection's token expires to send a
   * `token.refresh`. Override only for tests.
   *
   * The default is deliberately shorter than the token minter's own 30s
   * refresh window (REFRESH_SAFETY_MS in sync-token.ts): at this point
   * `getToken()` is guaranteed to mint a NEW token rather than hand back the
   * cached one, and a replayed token would not move the expiry.
   */
  tokenRefreshLeadMs?: number
}

// ── Heartbeat ─────────────────────────────────────────────────────────────
//
// A half-open socket — a proxy, NAT, or sleeping laptop dropped one leg —
// stays OPEN on this side indefinitely while the DO has forgotten it, so every
// broadcast is silently missed and nothing ever reconnects. Found live: the
// desktop app's project sockets went silent for ten minutes after a reload
// while a fresh socket on the same channel received every frame.
//
// The DO answers `ping` with `pong`. Only once some socket in this page has
// seen a pong do we start killing silent sockets: a sync-worker that predates
// the pong handler ignores pings, and without this guard every quiet channel
// would be torn down every interval until the worker is deployed.

let serverPongSeen = false

/** Test-only: forget that the server has answered a ping. */
export function __resetHeartbeatForTests(): void {
  serverPongSeen = false
}

/**
 * AQU-1836: the heartbeat frame is a byte-stable constant so the project DO
 * can register it with `setWebSocketAutoResponse` and the Cloudflare runtime
 * can answer it without waking a hibernating Durable Object — an exact string
 * match, so a per-ping `ts` (what this used to send) can never match. Nothing
 * read that echo anyway: a pong only proves the server answers pings
 * (`serverPongSeen`), and liveness is tracked from any received frame.
 *
 * Keep in sync with AUTO_RESPONSE_PING_FRAME in
 * `sync-worker/src/project-do-hibernation.ts`.
 */
const PING_FRAME = JSON.stringify({ t: "ping" } satisfies ProjectWsClientMessage)

/** Cheap pre-check before a JSON.parse: `pong` frames are tiny. */
function isPongFrame(raw: string): boolean {
  if (raw.length > 64 || !raw.includes('"pong"')) return false
  try {
    const frame = JSON.parse(raw)
    if (frame?.t !== "pong") return false
    observeDeployment(frame.v)
    return true
  } catch {
    return false
  }
}

// ── In-band token refresh (AQU-1839) ──────────────────────────────────
//
// A sync token lives 15 minutes, and the DO used to close every socket at its
// token's expiry — so each open tab reconnected four times an hour whether or
// not anyone touched it, and tabs opened together did it in lockstep. Instead
// the DO now tells us when the connection's authorization lapses (`token.expiry`)
// and accepts a fresh token in band, which keeps the socket and still lets the
// server re-resolve the role.
//
// A worker that predates this sends no `token.expiry` frame, so no refresh is
// ever scheduled and the old close-and-reconnect path stands unchanged.

/** Default lead time before expiry at which a refresh is sent. */
const TOKEN_REFRESH_LEAD_MS = 20_000
/** Retry gap when a refresh went out but no new expiry came back. */
const TOKEN_REFRESH_RETRY_MS = 5_000
/** Never schedule a refresh closer than this, however the arithmetic lands. */
const TOKEN_REFRESH_FLOOR_MS = 1_000
/**
 * Attempts per expiry value. A refused refresh is answered with silence by
 * design (the DO keeps the expiry it had), and a client whose clock runs ahead
 * of the server's would otherwise retry at the floor until expiry; after this
 * many tries we stop and let the socket close and reconnect as it used to.
 */
const TOKEN_REFRESH_MAX_ATTEMPTS = 3

/**
 * When to send the next `token.refresh`, given the expiry the server reported.
 * Exported for tests; the floor keeps an already-overdue expiry (clock skew, a
 * refresh the server declined) from scheduling a zero-delay loop.
 */
export function tokenRefreshDelayMs(expiresAt: number, now: number, leadMs: number): number {
  return Math.max(TOKEN_REFRESH_FLOOR_MS, expiresAt - now - leadMs)
}

/** Cheap pre-check before a JSON.parse: `token.expiry` frames are tiny too. */
function parseTokenExpiryFrame(raw: string): { expiresAt: number | null } | null {
  if (raw.length > 128 || !raw.includes('"token.expiry"')) return null
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return null
  }
  if (!obj || typeof obj !== "object") return null
  const m = obj as { t?: unknown; expiresAt?: unknown }
  if (m.t !== "token.expiry") return null
  if (m.expiresAt === null) return { expiresAt: null }
  if (typeof m.expiresAt !== "number" || !Number.isFinite(m.expiresAt)) return null
  return { expiresAt: m.expiresAt }
}

export interface WsReconciler {
  /** Currently connected (WebSocket.OPEN). */
  isConnected(): boolean
  /** Presence key of the current (or most recent) socket; null before the first connect. */
  getConnId(): string | null
  /** Send a client message. Returns true iff the WS is OPEN and the frame queued. */
  send(msg: ProjectWsClientMessage): boolean
  /** Force a reconnect; clears the current socket and re-runs the connect path. */
  reconnect(): void
  /** Close + stop reconnecting. */
  close(): void
}

interface WsHostShape {
  Send: typeof WebSocket
  Open: number
}

/**
 * Build the WS URL for a project. `baseUrl` may be http(s); we normalize to
 * ws(s). Path is `/parties/project-sync/<projectId>` to match partyserver's
 * conventional layout, mirroring `parties/file-sync/...`.
 */
export function buildProjectWsUrl(
  baseUrl: string,
  projectId: string,
  token: string | null,
  userId?: string | null,
  connId?: string | null,
): string {
  const wsBase = baseUrl
    .replace(/^https?:\/\//, (m) => (m === "https://" ? "wss://" : "ws://"))
    .replace(/\/+$/, "")
  const params: string[] = []
  if (token) params.push(`token=${encodeURIComponent(token)}`)
  // ALLOW_UNAUTHENTICATED dev: the DO ignores the token and reads identity
  // from `?user=`, falling back to "anon". Without this the client connects
  // as "anon" while `currentUsername` is something else, so the client's own
  // presence entry is not filtered out and ends up as a self-held focus lock
  // that blocks commits. Auth mode ignores this param (uses claims.username).
  if (userId) params.push(`user=${encodeURIComponent(userId)}`)
  // Per-socket presence key (see newConnId). Old workers ignore it.
  if (connId) params.push(`connId=${encodeURIComponent(connId)}`)
  const suffix = params.length ? `?${params.join("&")}` : ""
  return `${wsBase}/parties/project-sync/${encodeURIComponent(projectId)}${suffix}`
}

/**
 * Fresh presence key for one socket session. Matches the DO's accepted shape
 * (`/^[A-Za-z0-9_-]{8,64}$/`); a collision with a live socket makes the DO
 * mint its own id instead, so this must be random, not derived from identity.
 */
export function newConnId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * AQU-1791: the DO's close code for "another connection of yours took this
 * presence identity over" (sync-worker `project-do.ts`). A duplicated browser
 * tab inherits the original's sessionStorage, so both would present the same
 * connId and take it from each other forever; the loser rotates its stored id,
 * which settles the pair after one round.
 */
export const CONNECTION_SUPERSEDED_CLOSE_CODE = 4409

/**
 * AQU-1831: the DO's close code for "this project is already holding its
 * maximum number of sockets" (sync-worker `project-do.ts`
 * PROJECT_DO_MAX_CONNECTIONS). The socket opens and closes immediately, which
 * would otherwise reset the backoff window on every attempt and turn a full
 * room into a reconnect loop — so this code sends the window straight to its
 * ceiling instead.
 */
export const CONNECTION_LIMIT_CLOSE_CODE = 4429

/** Forget a tab's stored presence key so the next connect mints a fresh one. */
function rotateTabConnId(key: string): void {
  try {
    ;(globalThis as { sessionStorage?: Storage }).sessionStorage?.removeItem(key)
  } catch {
    /* unavailable — the next connect mints one anyway */
  }
}

/**
 * AQU-1791: one presence key per TAB (per `key`), not per socket.
 *
 * A fresh id on every socket meant a reconnect — the normal outcome of a VPN
 * drop, a sleeping laptop or a carrier handover on the field teams' links —
 * asked the DO for a *new* presence row while the old socket's row was still
 * there, so one person in one tab was listed two or three times as "viewing".
 * Re-presenting the same id lets the DO recognise the returning tab and
 * replace its row instead (see resolveConnId in the sync-worker).
 *
 * sessionStorage is per tab and survives a reload, which is exactly the scope
 * a presence row should have. When it is unavailable (private mode, blocked
 * site data, a non-browser host) this degrades to the old per-socket id rather
 * than throwing — the server's heartbeat sweep still clears the ghost.
 */
export function tabConnId(key: string): string {
  let store: Storage | undefined
  try {
    store = (globalThis as { sessionStorage?: Storage }).sessionStorage
    const existing = store?.getItem(key)
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing
  } catch {
    /* unavailable — fall through to a per-socket id */
  }
  const minted = newConnId()
  try {
    store?.setItem(key, minted)
  } catch {
    /* unavailable — the id is still fine for this socket */
  }
  return minted
}

/**
 * AQU-1838: a first reconnect is drawn uniformly from [RECONNECT_FLOOR_MS,
 * 5s]. A sync-worker deploy drops every socket in the fleet at once, and each
 * reconnect costs a socket, possibly a sync-token mint, and the AQU-845 resync
 * fan-out — so the arrival times have to be spread, not merely delayed. The
 * floor keeps a draw near zero from reconnecting hard against a server that is
 * still coming up.
 */
const DEFAULT_FIRST_RECONNECT_WINDOW_MS = 5_000
const RECONNECT_FLOOR_MS = 250

/**
 * Create the reconciler. Begins connecting on the next tick — call `close()`
 * to halt. Listeners can be registered before/after connect; messages
 * delivered before the first listener registration are dropped.
 */
export function createWsReconciler(
  options: WsReconcilerOptions,
  handlers: WsReconcilerHandlers = {},
): WsReconciler {
  // AQU-1838 full jitter: the reconnect delay is a uniform draw from the whole
  // window, and it is the WINDOW — not the delay — that doubles per failed
  // attempt. A 1s floor with up to +25% jitter put every client a redeploy
  // dropped back inside one 250ms band, so 1,000 sockets reconnected (and each
  // minted a sync token and ran a resync fan-out) in lockstep. Drawing across
  // the window spreads the same fleet over seconds.
  const firstWindow = options.minBackoffMs ?? DEFAULT_FIRST_RECONNECT_WINDOW_MS
  const maxBackoff = options.maxBackoffMs ?? 30_000
  const random = options.randomSource ?? Math.random
  // The floor never exceeds half the window, so a caller that configures a
  // deliberately short window (the offline adapter, tests) keeps both its
  // cadence and its jitter instead of being clamped to the default floor.
  const reconnectFloor = Math.min(RECONNECT_FLOOR_MS, Math.round(firstWindow / 2))
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25_000
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000
  const Ctor =
    options.webSocketCtor ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
  if (!Ctor) {
    throw new Error("createWsReconciler: WebSocket unavailable in this environment")
  }
  const host: WsHostShape = { Send: Ctor, Open: Ctor.OPEN }

  let socket: WebSocket | null = null
  let connId: string | null = null
  let closed = false
  let reconnectWindow = firstWindow
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let heartbeatDeadline: ReturnType<typeof setTimeout> | null = null
  let receivedFrames = 0
  let generation = 0
  // AQU-1839 in-band token refresh. `refreshForExpiry` is the expiry the
  // pending timer was scheduled against, so a later one (the server accepted a
  // refresh) resets the attempt budget while a repeat of the same one does not.
  let tokenRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let refreshForExpiry: number | null = null
  let refreshAttempts = 0

  function stopHeartbeat(): void {
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer)
    if (heartbeatDeadline !== null) clearTimeout(heartbeatDeadline)
    heartbeatTimer = null
    heartbeatDeadline = null
  }

  function stopTokenRefresh(): void {
    if (tokenRefreshTimer !== null) clearTimeout(tokenRefreshTimer)
    tokenRefreshTimer = null
    refreshForExpiry = null
    refreshAttempts = 0
  }

  /**
   * Mint a token and hand it to the DO on the open socket. A failure is quiet:
   * the server keeps the expiry it has, closes the socket on schedule, and the
   * normal reconnect re-authenticates from scratch.
   */
  async function sendTokenRefresh(ws: WebSocket): Promise<void> {
    if (closed || socket !== ws || ws.readyState !== host.Open) return
    let token: string | null = null
    try {
      token = await options.getToken()
    } catch (err) {
      if (closed || ws !== socket) return
      const e = err instanceof Error ? err : new Error(String(err))
      safeEmit(() => handlers.onError?.(e))
    }
    if (closed || socket !== ws || ws.readyState !== host.Open) return
    if (token) {
      try {
        const payload = JSON.stringify({ t: "token.refresh", token } satisfies ProjectWsClientMessage)
        ws.send(payload)
        recordSyncBytes("upload", payload)
      } catch {
        /* a failing send surfaces through onerror/onclose */
      }
    }
    // Retry until the server confirms a new expiry (which reschedules this from
    // scratch) or the attempt budget runs out.
    if (refreshForExpiry !== null && refreshAttempts < TOKEN_REFRESH_MAX_ATTEMPTS) {
      armTokenRefresh(ws, TOKEN_REFRESH_RETRY_MS)
    }
  }

  function armTokenRefresh(ws: WebSocket, delayMs: number): void {
    if (tokenRefreshTimer !== null) clearTimeout(tokenRefreshTimer)
    tokenRefreshTimer = setTimeout(() => {
      tokenRefreshTimer = null
      refreshAttempts++
      void sendTokenRefresh(ws)
    }, delayMs)
  }

  /**
   * Apply a `token.expiry` frame. A null expiry means this connection has no
   * token to refresh (the ALLOW_UNAUTHENTICATED dev bypass).
   */
  function onTokenExpiry(ws: WebSocket, expiresAt: number | null): void {
    if (closed || socket !== ws) return
    if (expiresAt === null) {
      stopTokenRefresh()
      return
    }
    if (refreshForExpiry === null || expiresAt > refreshForExpiry) {
      refreshForExpiry = expiresAt
      refreshAttempts = 0
    } else if (refreshAttempts >= TOKEN_REFRESH_MAX_ATTEMPTS) {
      // Same expiry back after a full budget of tries — stop asking and let the
      // server's own expiry close land.
      if (tokenRefreshTimer !== null) clearTimeout(tokenRefreshTimer)
      tokenRefreshTimer = null
      return
    }
    const leadMs = options.tokenRefreshLeadMs ?? TOKEN_REFRESH_LEAD_MS
    armTokenRefresh(ws, tokenRefreshDelayMs(expiresAt, Date.now(), leadMs))
  }

  /**
   * Replace a socket that stopped answering. Doesn't wait for `onclose`: on a
   * half-open socket the closing handshake can take minutes to give up.
   */
  function dropDeadSocket(ws: WebSocket): void {
    if (socket !== ws) return
    stopHeartbeat()
    stopTokenRefresh()
    ws.onopen = null
    ws.onmessage = null
    ws.onerror = null
    ws.onclose = null
    try {
      ws.close(4000, "heartbeat timeout")
    } catch {
      /* swallow */
    }
    socket = null
    const attempt = generation
    hintSyncTransport("sync-failure")
    safeEmit(() => handlers.onError?.(new Error("ws: heartbeat timeout")))
    safeEmit(() => handlers.onClose?.({ code: 4000, reason: "heartbeat timeout", wasClean: false } as CloseEvent))
    if (attempt !== generation) return
    reconnectWindow = firstWindow
    void connect()
  }

  function startHeartbeat(ws: WebSocket): void {
    stopHeartbeat()
    if (heartbeatIntervalMs <= 0) return
    heartbeatTimer = setInterval(() => {
      if (socket !== ws || ws.readyState !== host.Open) {
        stopHeartbeat()
        return
      }
      const beforePing = receivedFrames
      try {
        ws.send(PING_FRAME)
      } catch {
        /* a failing send surfaces through onerror/onclose */
      }
      if (!serverPongSeen || heartbeatDeadline !== null) return
      heartbeatDeadline = setTimeout(() => {
        heartbeatDeadline = null
        if (receivedFrames === beforePing) dropDeadSocket(ws)
      }, heartbeatTimeoutMs)
    }, heartbeatIntervalMs)
  }

  function safeEmit(fn: (() => void) | undefined): void {
    if (!fn) return
    try {
      fn()
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err))
      try {
        handlers.onError?.(e)
      } catch {
        /* swallow */
      }
    }
  }

  function scheduleReconnect(): void {
    if (closed) return
    if (reconnectTimer !== null) return
    // Full jitter: an independent point in [floor, window] per client, so a
    // fleet dropped at the same instant arrives spread over the window instead
    // of all at its end. The window then doubles — the "scale up while the
    // server is failing" half of the fix — capped at maxBackoff.
    const delay = Math.max(reconnectFloor, Math.round(random() * reconnectWindow))
    reconnectWindow = Math.min(maxBackoff, Math.max(firstWindow, reconnectWindow * 2))
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connect()
    }, delay)
  }

  async function connect(): Promise<void> {
    if (closed || socket) return
    // An explicit reconnect can overtake an earlier token mint.
    const attempt = ++generation
    let token: string | null
    try {
      token = await options.getToken()
    } catch (err) {
      if (closed || generation !== attempt) return
      const e = err instanceof Error ? err : new Error(String(err))
      safeEmit(() => handlers.onError?.(e))
      if (generation === attempt) scheduleReconnect()
      return
    }
    if (closed || generation !== attempt) return
    if (!token) {
      // Don't open a doomed socket — the DO 1008-closes on bad/missing
      // tokens which would just trigger another reconnect immediately.
      // Back off and try again; getToken() will succeed once the JWT race
      // or /sync-token outage resolves.
      if (generation === attempt) scheduleReconnect()
      return
    }

    let ws: WebSocket
    const socketConnId = options.connIdStorageKey
      ? tabConnId(options.connIdStorageKey)
      : newConnId()
    try {
      const url = buildProjectWsUrl(
        options.baseUrl,
        options.projectId,
        token,
        options.userId,
        socketConnId,
      )
      ws = new host.Send(url)
    } catch (err) {
      if (closed || generation !== attempt) return
      const e = err instanceof Error ? err : new Error(String(err))
      safeEmit(() => handlers.onError?.(e))
      if (generation === attempt) scheduleReconnect()
      return
    }
    socket = ws
    connId = socketConnId

    ws.onopen = () => {
      if (closed || socket !== ws) return
      reconnectWindow = firstWindow
      hintSyncTransport("sync-open")
      startHeartbeat(ws)
      safeEmit(() => handlers.onOpen?.({ connId: socketConnId }))
    }
    ws.onmessage = (ev: MessageEvent) => {
      if (closed || socket !== ws) return
      // Any frame proves the socket is alive, not just a pong.
      receivedFrames++
      let parsed: ProjectWsServerMessage | null = null
      try {
        const raw = typeof ev.data === "string" ? ev.data : String(ev.data)
        if (isPongFrame(raw)) {
          serverPongSeen = true
          return
        }
        // AQU-1839: the refresh handshake is the reconciler's own business —
        // consumers never see these frames, so the server message union and
        // every onMessage handler stay as they were.
        const expiry = parseTokenExpiryFrame(raw)
        if (expiry) {
          onTokenExpiry(ws, expiry.expiresAt)
          return
        }
        recordSyncBytes("download", raw)
        parsed = parseProjectWsMessage(raw)
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err))
        safeEmit(() => handlers.onError?.(e))
        return
      }
      if (!parsed) {
        safeEmit(() => handlers.onError?.(new Error("ws: unparseable server frame")))
        return
      }
      safeEmit(() => handlers.onMessage?.(parsed))
    }
    ws.onerror = () => {
      if (closed || socket !== ws) return
      // The browser doesn't expose a useful error message on WebSocket.onerror;
      // surface a generic one so callers can count "ws errors" without parsing.
      safeEmit(() => handlers.onError?.(new Error("ws: socket error")))
    }
    ws.onclose = (closeEvent: CloseEvent) => {
      if (closed || socket !== ws) return
      socket = null
      stopHeartbeat()
      stopTokenRefresh()
      if (closeEvent.code === 1006) hintSyncTransport("sync-failure")
      // AQU-1791: our presence identity was taken over by another connection
      // claiming to be this tab — give it up and reconnect under a fresh one.
      if (closeEvent.code === CONNECTION_SUPERSEDED_CLOSE_CODE && options.connIdStorageKey) {
        rotateTabConnId(options.connIdStorageKey)
      }
      // AQU-1831: a full room is not a transient failure of this socket — the
      // DO accepted and immediately closed it, which already reset the window
      // in onopen. Wait out the longest window rather than retrying in a
      // second, which is all a turned-away client can usefully do.
      if (closeEvent.code === CONNECTION_LIMIT_CLOSE_CODE) reconnectWindow = maxBackoff
      safeEmit(() => handlers.onClose?.(closeEvent))
      if (generation === attempt) scheduleReconnect()
    }
  }

  // Defer the first connect to the next tick so callers can register
  // handlers between createWsReconciler() and the first onOpen.
  queueMicrotask(() => {
    if (generation === 0) void connect()
  })

  return {
    isConnected(): boolean {
      return socket !== null && socket.readyState === host.Open
    },
    getConnId(): string | null {
      return connId
    },
    send(msg: ProjectWsClientMessage): boolean {
      if (!socket || socket.readyState !== host.Open) return false
      try {
        const payload = JSON.stringify(msg)
        socket.send(payload)
        recordSyncBytes("upload", payload)
        return true
      } catch {
        return false
      }
    },
    reconnect(): void {
      if (closed) return
      stopHeartbeat()
      stopTokenRefresh()
      if (socket) {
        const previous = socket
        socket = null
        try {
          previous.close()
        } catch {
          /* swallow */
        }
      }
      reconnectWindow = firstWindow
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      void connect()
    },
    close(): void {
      closed = true
      stopHeartbeat()
      stopTokenRefresh()
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      if (socket) {
        try {
          socket.close()
        } catch {
          /* swallow */
        }
        socket = null
      }
    },
  }
}

// ── Wire-format helpers ───────────────────────────────────────────────────

/** `event.applied.rows` guard: every entry must at least be an object with a
 *  string `cellId` and a valid `side`; otherwise the whole field is dropped. */
function parseAppliedRows(raw: unknown): CellRow[] | undefined {
  if (!Array.isArray(raw)) return undefined
  for (const r of raw) {
    if (!r || typeof r !== "object") return undefined
    const o = r as Record<string, unknown>
    if (typeof o.cellId !== "string") return undefined
    if (o.side !== "source" && o.side !== "target") return undefined
  }
  return raw as CellRow[]
}

/**
 * Parse one `event.applied` frame from an already-decoded object. Shared by
 * the WS message parser and the `POST /events` response's `applied[]` (the
 * server serialises both from the same builder, so the author's own flush
 * lands rows through exactly the path a peer's echo does).
 */
export function parseAppliedEventFrame(
  obj: unknown,
): Extract<ProjectWsServerMessage, { t: "event.applied" }> | null {
  if (!obj || typeof obj !== "object") return null
  const m = obj as Record<string, unknown>
  if (
    typeof m.id !== "string" ||
    typeof m.kind !== "string" ||
    typeof m.project !== "string"
  ) {
    return null
  }
  // Minimal shape check on the optional projected rows. Any malformed entry
  // drops the WHOLE field (never a partial row set — replaceRowsForCell
  // would treat a missing side as a deletion); the handler then refetches.
  const rows = parseAppliedRows(m.rows)
  return {
    t: "event.applied",
    id: m.id,
    kind: m.kind as OutboxEventKind,
    project: m.project,
    ...(typeof m.file === "string" ? { file: m.file } : {}),
    ...(typeof m.cell === "string" ? { cell: m.cell } : {}),
    ...(typeof m.by === "string" ? { by: m.by } : {}),
    ...(m.via === "external" ? { via: "external" as const } : {}),
    ...(typeof m.serverSeq === "number" && Number.isFinite(m.serverSeq)
      ? { serverSeq: m.serverSeq }
      : {}),
    ...(rows ? { rows } : {}),
    ...(m.progressPushed === true ? { progressPushed: true as const } : {}),
  }
}

/**
 * AQU-1832: `file.progress.pushed` counts guard. A block missing any field a
 * consumer reads — or carrying a non-numeric level — drops the WHOLE frame,
 * never a partial one: a progress object with a plausible shape and one
 * absent number renders as a percentage that is simply wrong, where a dropped
 * frame just costs the refetch this push was saving.
 */
function parsePushedProgressCounts(raw: unknown): PushedProgressCounts | null {
  if (!raw || typeof raw !== "object") return null
  const o = raw as Record<string, unknown>
  if (
    typeof o.totalCount !== "number" || !Number.isFinite(o.totalCount) ||
    typeof o.filledCount !== "number" || !Number.isFinite(o.filledCount) ||
    typeof o.validatedCount !== "number" || !Number.isFinite(o.validatedCount) ||
    !Array.isArray(o.validationLevels) ||
    o.validationLevels.some((n) => typeof n !== "number" || !Number.isFinite(n))
  ) {
    return null
  }
  return o as unknown as PushedProgressCounts
}

/**
 * Defensive parse of an incoming WS frame. Returns null on malformed input
 * (the caller treats this as a parse error and emits onError).
 */
export function parseProjectWsMessage(raw: string): ProjectWsServerMessage | null {
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return null
  }
  if (!obj || typeof obj !== "object") return null
  const m = obj as Record<string, unknown>
  const t = m.t
  if (t === "event.applied") return parseAppliedEventFrame(m)
  if (t === "event.stale") {
    if (typeof m.id !== "string" || typeof m.reason !== "string") return null
    return { t: "event.stale", id: m.id, reason: m.reason }
  }
  if (t === "presence") {
    if (!Array.isArray(m.users)) return null
    const users: PresenceUser[] = []
    for (const u of m.users) {
      const user = parsePresenceUser(u)
      if (!user) return null
      users.push(user)
    }
    return { t: "presence", users }
  }
  if (t === "presence.diff") {
    const user = parsePresenceUser(m.user)
    if (!user) return null
    return { t: "presence.diff", user }
  }
  if (t === "presence.tier1") {
    if (!Array.isArray(m.users)) return null
    const users: PresenceTier1Row[] = []
    for (const u of m.users) {
      const row = parsePresenceTier1Row(u)
      if (!row) return null
      users.push(row)
    }
    return { t: "presence.tier1", users }
  }
  if (t === "presence.left") {
    if (typeof m.userId !== "string") return null
    const connId = typeof m.connId === "string" ? m.connId : m.userId
    return { t: "presence.left", userId: m.userId, connId }
  }
  if (t === "presence.draft") {
    if (
      typeof m.userId !== "string" ||
      typeof m.cellId !== "string" ||
      typeof m.draftText !== "string" ||
      m.draftText.length > MAX_PRESENCE_DRAFT_LENGTH ||
      typeof m.ts !== "number" ||
      !Number.isFinite(m.ts)
    ) {
      return null
    }
    const connId = typeof m.connId === "string" ? m.connId : m.userId
    return { t: "presence.draft", userId: m.userId, connId, cellId: m.cellId, draftText: m.draftText, ts: m.ts }
  }
  if (t === "lock.claimed" || t === "lock.released") {
    if (typeof m.cellId !== "string" || !m.by || typeof m.by !== "object") return null
    const b = m.by as Record<string, unknown>
    if (typeof b.userId !== "string" || typeof b.ts !== "number") return null
    return {
      t,
      cellId: m.cellId,
      by: { userId: b.userId, ts: b.ts },
    }
  }
  if (t === "project.settings.updated") {
    if (typeof m.project !== "string" || typeof m.version !== "number" || !Number.isInteger(m.version)) {
      return null
    }
    return { t, project: m.project, version: m.version }
  }
  if (t === "file.progress.updated") {
    if (
      typeof m.project !== "string"
      || typeof m.file !== "string"
      || typeof m.fileCreated !== "boolean"
    ) return null
    const files =
      Array.isArray(m.files) && m.files.every((id): id is string => typeof id === "string") && m.files.length > 0
        ? m.files
        : undefined
    return files
      ? { t, project: m.project, file: m.file, fileCreated: m.fileCreated, files }
      : { t, project: m.project, file: m.file, fileCreated: m.fileCreated }
  }
  if (t === "file.progress.pushed") {
    if (
      typeof m.project !== "string"
      || typeof m.file !== "string"
      || typeof m.lane !== "string"
      || typeof m.revision !== "number" || !Number.isFinite(m.revision)
      || typeof m.validationCount !== "number" || !Number.isFinite(m.validationCount)
      || typeof m.complete !== "boolean"
      || !Array.isArray(m.sections)
    ) return null
    const counts = parsePushedProgressCounts(m.counts)
    if (!counts) return null
    const sections: Array<{ key: string } & PushedProgressCounts> = []
    for (const raw of m.sections) {
      const key = (raw as Record<string, unknown> | null)?.key
      if (typeof key !== "string") return null
      const sectionCounts = parsePushedProgressCounts(raw)
      if (!sectionCounts) return null
      sections.push({ ...sectionCounts, key })
    }
    return {
      t,
      project: m.project,
      file: m.file,
      lane: m.lane,
      revision: m.revision,
      validationCount: m.validationCount,
      complete: m.complete,
      counts,
      sections,
    }
  }
  if (t === "member.removed") {
    // FRO-346: the DO sends this to a removed member's sockets right before
    // closing them; the workspace re-fetches the project (which now 403s)
    // and lands on the "you no longer have access" state.
    if (typeof m.project !== "string" || typeof m.userId !== "string") return null
    return { t: "member.removed", project: m.project, userId: m.userId }
  }
  if (t === "contextual.activity") {
    if (typeof m.project !== "string") return null
    const frame = parseContextualFrame(m.frame)
    if (!frame) return null
    return { t: "contextual.activity", project: m.project, frame }
  }
  if (t === "link.upstream-changed") {
    if (
      typeof m.project !== "string" ||
      typeof m.upstream !== "string" ||
      typeof m.untilSeq !== "number" ||
      !Array.isArray(m.fileIds) ||
      !Array.isArray(m.cellIds)
    ) {
      return null
    }
    return {
      t: "link.upstream-changed",
      project: m.project,
      upstream: m.upstream,
      untilSeq: m.untilSeq,
      fileIds: m.fileIds.filter((f): f is string => typeof f === "string"),
      cellIds: m.cellIds.filter((c): c is string => typeof c === "string"),
      filesChanged: m.filesChanged === true,
    }
  }
  return null
}

// Statuses a `contextual.run.state` frame may carry — the broadcast subset of
// ContextualRunStatus (client-only phases "idle"/"starting" never arrive over
// the wire). Mirrors sync-worker/src/contextual-frames.ts.
const CONTEXTUAL_FRAME_STATUSES: ReadonlySet<string> = new Set([
  "running", "pausing", "paused", "parked", "done", "failed", "terminated",
])

/** Within-span phases a `contextual.phase` frame may carry. */
const CONTEXTUAL_SPAN_PHASES: ReadonlySet<string> = new Set([
  "reading", "drafting", "checking", "staging",
])

/** Ceiling on drafts in one `contextual.drafts` frame — mirrors
 *  MAX_DRAFTS_PER_FRAME in auth-worker/src/lib/contextual/tick.ts. Beyond it
 *  the frame is rejected and the client refetches the authoritative list. */
const MAX_CONTEXTUAL_DRAFTS_PER_FRAME = 40

/** Defensive parse of the `frame` payload of a `contextual.activity` message.
 * Field names must match run-store's frame interfaces exactly. */
function parseContextualFrame(value: unknown): ContextualActivityFrame | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const f = value as Record<string, unknown>
  if (typeof f.runId !== "string" || f.runId.length === 0) return null
  if (f.type === "contextual.run.state") {
    if (
      typeof f.fileId !== "string" ||
      typeof f.targetLang !== "string" ||
      typeof f.status !== "string" ||
      !CONTEXTUAL_FRAME_STATUSES.has(f.status) ||
      typeof f.done !== "number" ||
      typeof f.total !== "number" ||
      (f.failed !== undefined && typeof f.failed !== "number")
    ) {
      return null
    }
    return {
      type: "contextual.run.state",
      runId: f.runId,
      fileId: f.fileId,
      targetLang: f.targetLang,
      status: f.status as Exclude<ContextualRunStatus, "idle" | "starting">,
      done: f.done,
      total: f.total,
      ...(typeof f.failed === "number" ? { failed: f.failed } : {}),
    }
  }
  if (f.type === "contextual.scene") {
    if (
      typeof f.sceneBriefId !== "string" ||
      typeof f.spanLabel !== "string" ||
      typeof f.ambiguityCount !== "number" ||
      (f.spanId !== undefined && typeof f.spanId !== "string")
    ) {
      return null
    }
    return {
      type: "contextual.scene",
      runId: f.runId,
      sceneBriefId: f.sceneBriefId,
      spanLabel: f.spanLabel,
      ambiguityCount: f.ambiguityCount,
      ...(typeof f.spanId === "string" ? { spanId: f.spanId } : {}),
    }
  }
  if (f.type === "contextual.span.start") {
    if (
      typeof f.fileId !== "string" ||
      typeof f.spanId !== "string" ||
      f.spanId.length === 0 ||
      typeof f.spanLabel !== "string"
    ) {
      return null
    }
    return {
      type: "contextual.span.start",
      runId: f.runId,
      fileId: f.fileId,
      ...(typeof f.targetLang === "string" ? { targetLang: f.targetLang } : {}),
      spanId: f.spanId,
      spanLabel: f.spanLabel,
    }
  }
  if (f.type === "contextual.phase") {
    if (
      typeof f.spanId !== "string" ||
      f.spanId.length === 0 ||
      typeof f.spanLabel !== "string" ||
      typeof f.phase !== "string" ||
      !CONTEXTUAL_SPAN_PHASES.has(f.phase)
    ) {
      return null
    }
    return {
      type: "contextual.phase",
      runId: f.runId,
      spanId: f.spanId,
      spanLabel: f.spanLabel,
      phase: f.phase as ContextualSpanPhase,
    }
  }
  if (f.type === "contextual.drafts") {
    if (
      typeof f.fileId !== "string" ||
      typeof f.targetLang !== "string" ||
      typeof f.spanLabel !== "string" ||
      !Array.isArray(f.drafts) ||
      (f.drafts.length === 0 && f.truncated !== true) ||
      f.drafts.length > MAX_CONTEXTUAL_DRAFTS_PER_FRAME ||
      (f.truncated !== undefined && typeof f.truncated !== "boolean")
    ) {
      return null
    }
    const drafts: { draftId: string; cellId: string; text: string }[] = []
    for (const raw of f.drafts as unknown[]) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
      const d = raw as Record<string, unknown>
      if (typeof d.draftId !== "string" || d.draftId.length === 0) return null
      if (typeof d.cellId !== "string" || d.cellId.length === 0) return null
      if (typeof d.text !== "string") return null
      drafts.push({ draftId: d.draftId, cellId: d.cellId, text: d.text })
    }
    return {
      type: "contextual.drafts",
      runId: f.runId,
      fileId: f.fileId,
      targetLang: f.targetLang,
      spanLabel: f.spanLabel,
      drafts,
      ...(f.truncated === true ? { truncated: true } : {}),
    }
  }
  if (f.type === "contextual.span") {
    if (
      typeof f.spanLabel !== "string" ||
      typeof f.staged !== "number" ||
      typeof f.skipped !== "number" ||
      typeof f.verdictSummary !== "string" ||
      (f.spanId !== undefined && typeof f.spanId !== "string")
    ) {
      return null
    }
    return {
      type: "contextual.span",
      runId: f.runId,
      spanLabel: f.spanLabel,
      staged: f.staged,
      skipped: f.skipped,
      verdictSummary: f.verdictSummary,
      ...(typeof f.spanId === "string" ? { spanId: f.spanId } : {}),
    }
  }
  return null
}

function parsePresenceUser(u: unknown): PresenceUser | null {
  if (!u || typeof u !== "object") return null
  const r = u as Record<string, unknown>
  if (typeof r.userId !== "string" || typeof r.ts !== "number") return null
  // A present-but-invalid selection (wrong shape, oversized draft) marks
  // the whole frame malformed — same strictness as the other fields.
  if (r.selection !== undefined && !isTargetPresenceSelection(r.selection)) return null
  return {
    connId: typeof r.connId === "string" ? r.connId : r.userId,
    userId: r.userId,
    ts: r.ts,
    ...(typeof r.focusedCell === "string" ? { focusedCell: r.focusedCell } : {}),
    ...(typeof r.viewingCell === "string" ? { viewingCell: r.viewingCell } : {}),
    ...(typeof r.currentLane === "string" ? { currentLane: r.currentLane } : {}),
    ...(typeof r.currentFileId === "string" ? { currentFileId: r.currentFileId } : {}),
    ...(r.selection !== undefined ? { selection: r.selection } : {}),
  }
}

function parsePresenceTier1Row(u: unknown): PresenceTier1Row | null {
  if (!u || typeof u !== "object") return null
  const r = u as Record<string, unknown>
  if (typeof r.userId !== "string" || typeof r.ts !== "number" || !Number.isFinite(r.ts)) return null
  return {
    connId: typeof r.connId === "string" ? r.connId : r.userId,
    userId: r.userId,
    ts: r.ts,
    ...(typeof r.currentLane === "string" ? { currentLane: r.currentLane } : {}),
    ...(typeof r.currentFileId === "string" ? { currentFileId: r.currentFileId } : {}),
    ...(typeof r.focusedCell === "string" ? { focusedCell: r.focusedCell } : {}),
  }
}

function isTargetPresenceSelection(value: unknown): value is TargetPresenceSelection {
  if (!value || typeof value !== "object") return false
  const v = value as Record<string, unknown>
  return (
    v.side === "target" &&
    typeof v.anchor === "number" &&
    Number.isFinite(v.anchor) &&
    typeof v.head === "number" &&
    Number.isFinite(v.head) &&
    (v.draftText === undefined ||
      (typeof v.draftText === "string" && v.draftText.length <= MAX_PRESENCE_DRAFT_LENGTH))
  )
}

// ── AQU-1145 applied-event refresh coalescing ──

export interface ScopedRefreshScope {
  projectId: string
  fileId: string
}

export interface ScopedRefreshSchedulerOptions {
  /** Read at flush time so a delayed callback cannot refresh a newly opened
   *  file with an event that belonged to the previous file. */
  currentScope(): ScopedRefreshScope | null
  refresh(scope: ScopedRefreshScope): void
  /** Fixed collection window. Repeated schedules never extend it. */
  windowMs?: number
}

export interface ScopedRefreshScheduler {
  /** Queue one refresh when `scope` is the currently active scope. */
  schedule(scope: ScopedRefreshScope): void
  /** Cancel pending work and permanently stop this scheduler. */
  dispose(): void
}

const SCOPED_REFRESH_DEFAULT_WINDOW_MS = 50

function sameRefreshScope(
  a: ScopedRefreshScope | null,
  b: ScopedRefreshScope | null,
): boolean {
  return !!a && !!b && a.projectId === b.projectId && a.fileId === b.fileId
}

/**
 * Collapse a burst of applied-event hints into one refresh for the active
 * project/file. The window starts with the first hint and is never extended,
 * so a continuous event stream still refreshes once per window.
 *
 * A scope change replaces any pending scope and starts a fresh window. The
 * callback checks the live scope again before firing, which fences file
 * switches that happen without another event arriving.
 */
export function createScopedRefreshScheduler(
  options: ScopedRefreshSchedulerOptions,
): ScopedRefreshScheduler {
  const windowMs = Math.max(0, options.windowMs ?? SCOPED_REFRESH_DEFAULT_WINDOW_MS)
  let timer: ReturnType<typeof setTimeout> | null = null
  let pendingScope: ScopedRefreshScope | null = null
  let disposed = false

  const cancelTimer = (): void => {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  const startWindow = (scope: ScopedRefreshScope): void => {
    pendingScope = scope
    timer = setTimeout(() => {
      timer = null
      const scheduledScope = pendingScope
      pendingScope = null
      const activeScope = options.currentScope()
      if (!disposed && activeScope && sameRefreshScope(scheduledScope, activeScope)) {
        options.refresh(activeScope)
      }
    }, windowMs)
  }

  return {
    schedule(scope): void {
      if (disposed || !sameRefreshScope(scope, options.currentScope())) return
      if (timer !== null && sameRefreshScope(scope, pendingScope)) return
      // The user switched files and a frame for the new active file arrived
      // before the old window elapsed. Never let the old callback survive.
      cancelTimer()
      startWindow(scope)
    },
    dispose(): void {
      disposed = true
      cancelTimer()
      pendingScope = null
    },
  }
}

// ── AQU-845 reconnect resync ──

/**
 * Build the handler ProjectWorkspace calls from `onOpen`.
 *
 * AQU-845: the per-project DO holds no durable state (AD-1) — it broadcasts
 * `event.applied` live and never replays. So every frame that lands while a
 * client's socket is down (a sync-worker redeploy, a DO eviction, a network
 * blip, a sleeping laptop) is lost to that client *permanently*: the read path
 * only refetches on mount, on file switch, on an `event.applied` frame it
 * actually received, and on window focus/visibilitychange. A peer's committed
 * cell therefore renders blank until the user happens to blur and refocus the
 * window — which is exactly the reported "cells are empty for the other
 * member, then fill in on their own with no user action".
 *
 * Reopening the socket is the signal that a gap may exist, so every reopen
 * pulls the projection back. The FIRST open is skipped: the reconciler is
 * created alongside the initial read, which is already fetching, and firing
 * there would just double the request on every file open.
 *
 * The resync itself is a `?since=` delta in the read path, so the recovery
 * costs one small request per reconnect — not a full re-stream.
 */
export interface ReconnectResyncHandler {
  /** Wire to the reconciler's `onOpen`. */
  handleOpen(): void
  /** Wire to the reconciler's `onClose`. */
  handleClose(): void
}

export interface ReconnectResyncOptions {
  /**
   * A socket that was down for less than this is reopened WITHOUT a resync.
   * Safe because the client's `?since=` cursor is a server sequence that only
   * advances from a delta/full read's own response (`maxServerSeq`) — never
   * from a WS frame — so any `event.applied` missed during a blip still sits
   * above the cursor and rides along on the next soft revalidate (own commit,
   * focus return, the next longer reconnect). The cost of skipping is delayed
   * visibility of a peer's write that landed in that sub-3s window, not loss.
   */
  minDownMs?: number
  /** Injectable clock for tests. */
  now?(): number
}

const RECONNECT_RESYNC_MIN_DOWN_MS = 3_000

export function createReconnectResyncHandler(
  onResync: () => void,
  options: ReconnectResyncOptions = {},
): ReconnectResyncHandler {
  const minDownMs = options.minDownMs ?? RECONNECT_RESYNC_MIN_DOWN_MS
  const now = options.now ?? (() => Date.now())
  let opened = false
  let closedAt: number | null = null
  return {
    handleClose() {
      if (closedAt === null) closedAt = now()
    },
    handleOpen() {
      const downFor = closedAt === null ? null : now() - closedAt
      closedAt = null
      if (!opened) {
        opened = true
        return
      }
      // No close was observed (e.g. reconnect() swapped the socket) → the gap
      // length is unknown; resync to be safe.
      if (downFor !== null && downFor < minDownMs) return
      onResync()
    },
  }
}

// ── FRO-479 push-accelerator client glue ──────────────────────────────────
//
// FRO-479 wiring (done by the swarm orchestrator): ProjectWorkspace.tsx builds
// `createLinkUpstreamChangedHandler` once per WS connect (revalidate routed
// through a ref so the once-created onMessage closure always reaches the
// latest useStaleSourceCells.revalidate, which piggybacks POST /link/sync)
// and dispatches `link.upstream-changed` frames to it in onMessage.
// SWARM-TODO(FRO-479) [live-UI verify]: open upstream project A and its live
// downstream B in two browser windows, edit+commit a source cell in A, and
// confirm B's stale badge + cell text update within a few seconds, no reload.

export interface LinkUpstreamChangedHandlerOptions {
  /** Returns the currently open project id, or null if none/not loaded yet.
   *  Frames for any other project are ignored (a stale reconciler from a
   *  just-closed project, or — defensively — a server bug). */
  currentProjectId(): string | null
  /** Re-reads stale-source state WITHOUT triggering a sync of its own
   *  (`useStaleSourceCells.refetch`) — this handler owns the sync. */
  revalidateStaleSource(): void
  /** POST /link/sync for the currently open project, then whatever refreshes
   *  follow it. `filesChanged` is true when any frame this sync answers said
   *  the upstream created or renamed a file. Return the promise when there is
   *  one: a frame that lands while it is still running is answered by another
   *  sync once it settles, because the running one may have read the upstream
   *  before that frame's change committed. */
  triggerLinkSync(change: { filesChanged: boolean }): Promise<unknown> | void
  /** Debounce window — bursts of frames (e.g. a large upstream re-import)
   *  collapse to one sync per project per window (spec: "one sync per 5s
   *  per project so bursts don't hammer the route"). */
  debounceMs?: number
  /** Optional random jitter (0..jitterMs) to spread out concurrent live
   *  downstreams when a popular upstream finishes a bulk import. Defaults to 0
   *  so deterministic unit tests keep exact timing. */
  jitterMs?: number
  /** Injectable RNG in [0, 1) for tests. */
  random?(): number
  /** Injectable clock for tests. */
  now?(): number
  /** Injectable timer for tests; returns a cancel function. */
  setTimer?(fn: () => void, ms: number): () => void
}

export interface LinkUpstreamChangedHandler {
  (msg: Extract<ProjectWsServerMessage, { t: "link.upstream-changed" }>): void
  /** Drop a sync still waiting for its window. Call when the socket that feeds
   *  this handler is torn down; a sync already running is left to finish. */
  dispose(): void
}

const LINK_UPSTREAM_CHANGED_DEFAULT_DEBOUNCE_MS = 5000

const defaultSetTimer = (fn: () => void, ms: number): (() => void) => {
  const id = setTimeout(fn, ms)
  return () => clearTimeout(id)
}

/**
 * Build a handler for `link.upstream-changed` frames. Always calls
 * `revalidateStaleSource()` immediately (cheap — a GET, and staleness must
 * reflect the frame as soon as possible), but debounces `triggerLinkSync()`
 * per the options window so a burst of upstream commits (e.g. a large
 * re-import) collapses to one `/link/sync` POST instead of hammering the
 * route once per frame.
 *
 * The debounce keeps its trailing edge. The first frame syncs at once; frames
 * inside the window, or while that sync is still running, are not dropped but
 * owed ONE more sync, run when the window closes and the running sync has
 * settled. AQU-1545: the window used to swallow them, so a burst of upstream
 * hides left the open downstream showing only the first until a reload.
 */
export function createLinkUpstreamChangedHandler(
  options: LinkUpstreamChangedHandlerOptions,
): LinkUpstreamChangedHandler {
  const debounceMs = options.debounceMs ?? LINK_UPSTREAM_CHANGED_DEFAULT_DEBOUNCE_MS
  const jitterMs = Math.max(0, options.jitterMs ?? 0)
  const random = options.random ?? (() => Math.random())
  const now = options.now ?? (() => Date.now())
  const setTimer = options.setTimer ?? defaultSetTimer
  // -Infinity, not 0: with an injected `now: () => t` starting at t=0 (as
  // tests do), a `lastSyncAt` of 0 would suppress the very first call.
  let lastSyncAt = -Infinity
  let running = false
  /** A frame arrived that no sync started since has covered. */
  let owed = false
  /** One of those frames created or renamed an upstream file. */
  let owedFilesChanged = false
  let cancelTimer: (() => void) | null = null
  let disposed = false

  const runSync = (): void => {
    cancelTimer = null
    if (disposed) return
    const filesChanged = owedFilesChanged
    owed = false
    owedFilesChanged = false
    running = true
    lastSyncAt = now()
    let pending: Promise<unknown> | void
    try {
      pending = options.triggerLinkSync({ filesChanged })
    } catch {
      pending = undefined
    }
    void Promise.resolve(pending)
      .catch(() => {
        // Best-effort: the lazy pull on the next file open is the floor.
      })
      .finally(() => {
        running = false
        if (owed) arm()
      })
  }

  const arm = (): void => {
    if (disposed || running || cancelTimer) return
    const baseWait = Math.max(0, lastSyncAt + debounceMs - now())
    const extra = jitterMs > 0 ? Math.floor(jitterMs * random()) : 0
    const wait = baseWait + extra
    if (wait <= 0) {
      runSync()
      return
    }
    cancelTimer = setTimer(runSync, wait)
  }

  const handle = (msg: Extract<ProjectWsServerMessage, { t: "link.upstream-changed" }>): void => {
    const pid = options.currentProjectId()
    if (!pid || msg.project !== pid) return

    // Staleness must reflect the frame immediately — cheap GET, no debounce.
    options.revalidateStaleSource()

    owed = true
    if (msg.filesChanged) owedFilesChanged = true
    arm()
  }

  return Object.assign(handle, {
    dispose: () => {
      disposed = true
      cancelTimer?.()
      cancelTimer = null
    },
  })
}
