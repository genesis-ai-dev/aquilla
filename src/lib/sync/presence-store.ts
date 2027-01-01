import { useSyncExternalStore } from "react"
import { peerColor } from "@/hooks/useFileSync"

export interface TargetPresenceSelection {
  side: "target"
  anchor: number
  head: number
  /**
   * Ephemeral plain-text snapshot used only to position the remote caret over
   * what the collaborator is currently typing. Durable cell content still
   * flows through target.cell.commit; this is never written to the event log.
   */
  draftText?: string
}

export interface PresenceUserSnapshot {
  /**
   * Per-socket key from the DO. Optional only for rows from pre-connId sync
   * workers (and older tests); the store then keys the row by `userId`.
   */
  connId?: string
  userId: string
  /** Lock-bearing: the cell the user holds the edit lease on. */
  focusedCell?: string
  /** Non-lock-bearing: the row the user is on (selected/reading), lease or not. */
  viewingCell?: string
  currentLane?: string
  currentFileId?: string
  selection?: TargetPresenceSelection
  ts: number
}

/**
 * AQU-1825 tier 1: the coarse half of a presence row, as the batched
 * `presence.tier1` frame carries it — who is connected, which file they have
 * open, and the cell they hold the edit lease on. Everything that moves at
 * typing speed (the cursor `selection`, `viewingCell`, live draft text) is
 * tier 2 and arrives only while that peer shares our file.
 */
export interface PresenceTier1Row {
  connId: string
  userId: string
  currentLane?: string
  currentFileId?: string
  focusedCell?: string
  ts: number
}

export interface ProjectPresencePeer {
  /**
   * Identity of this row. **Cell** rows are per connection, so this is the
   * connection's `connId` — a user with two tabs is two cell peers, which is
   * what lets each tab's caret, selection and live draft render separately.
   * **Roster** rows are per user (AQU-1791), so this is the username.
   */
  peerId: string
  username: string
  color: string
  currentLane?: string
  currentFileId?: string
  focusedCell?: string
  viewingCell?: string
  selection?: TargetPresenceSelection
  /** True iff the peer holds the edit lease on `focusedCell`. */
  isEditing: boolean
  lastSeenAt: number
  /**
   * AQU-1791: how many live connections this row stands for. Set on roster
   * rows, which collapse a user's connections into one entry; absent on cell
   * rows, which stay per connection.
   */
  connectionCount?: number
}

export interface CellPresencePeer extends ProjectPresencePeer {
  cellId: string
}

type Listener = () => void

interface PresenceDraft {
  cellId: string
  draftText: string
  ts: number
}

function sameSelection(
  a: TargetPresenceSelection | undefined,
  b: TargetPresenceSelection | undefined,
): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.side === b.side &&
    a.anchor === b.anchor &&
    a.head === b.head &&
    a.draftText === b.draftText
  )
}

/** Presence rows are keyed per socket; legacy workers send no connId. */
function keyOf(user: Pick<PresenceUserSnapshot, "connId" | "userId">): string {
  return user.connId ?? user.userId
}

function sameUser(a: PresenceUserSnapshot | undefined, b: PresenceUserSnapshot | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    keyOf(a) === keyOf(b) &&
    a.userId === b.userId &&
    a.focusedCell === b.focusedCell &&
    a.viewingCell === b.viewingCell &&
    a.currentLane === b.currentLane &&
    a.currentFileId === b.currentFileId &&
    a.ts === b.ts &&
    sameSelection(a.selection, b.selection)
  )
}

function sameRosterUser(
  a: PresenceUserSnapshot | undefined,
  b: PresenceUserSnapshot | undefined,
): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.userId === b.userId &&
    a.focusedCell === b.focusedCell &&
    a.viewingCell === b.viewingCell &&
    a.currentLane === b.currentLane &&
    a.currentFileId === b.currentFileId
  )
}

/**
 * AQU-1791: how prominent a connection's state is, so a user's connections can
 * collapse to one roster row showing the strongest of them: holding an edit
 * lease beats sitting on a row, which beats merely being online.
 */
function rosterActivityRank(peer: ProjectPresencePeer): number {
  if (peer.isEditing) return 2
  if (peer.focusedCell || peer.viewingCell || peer.currentFileId) return 1
  return 0
}

/**
 * AQU-1791: fold two connections of one user into a single roster row.
 *
 * Presence is keyed per socket, so every extra tab — and every socket a flaky
 * link left behind before the server's heartbeat sweep retires it — used to be
 * its own row: Biblica's field teams saw one colleague listed two or three
 * times as "viewing". The roster is about people, so it shows one row per
 * user, carrying their most active connection's state and a count of the rest.
 */
export function mergeRosterPeers(
  a: ProjectPresencePeer,
  b: ProjectPresencePeer,
): ProjectPresencePeer {
  const rankA = rosterActivityRank(a)
  const rankB = rosterActivityRank(b)
  const winner = rankB > rankA || (rankB === rankA && b.lastSeenAt > a.lastSeenAt) ? b : a
  return {
    ...winner,
    lastSeenAt: Math.max(a.lastSeenAt, b.lastSeenAt),
    connectionCount: (a.connectionCount ?? 1) + (b.connectionCount ?? 1),
  }
}

/** The row a user is on: the lease-held cell wins, else the selected row. */
export function presentCellOf(user: Pick<PresenceUserSnapshot, "focusedCell" | "viewingCell">): string | undefined {
  return user.focusedCell ?? user.viewingCell
}

/** Editor navigation uses row ids, while an editing lease is lane-qualified. */
export function peerRowId(peer: Pick<ProjectPresencePeer, "focusedCell" | "viewingCell">): string | undefined {
  return peer.focusedCell?.split("@lane:")[0] ?? peer.viewingCell
}

function affectedCellIds(
  before: PresenceUserSnapshot | undefined,
  after: PresenceUserSnapshot | undefined,
): string[] {
  const ids = new Set<string>()
  if (before?.focusedCell) ids.add(before.focusedCell)
  if (before?.viewingCell) ids.add(before.viewingCell)
  if (after?.focusedCell) ids.add(after.focusedCell)
  if (after?.viewingCell) ids.add(after.viewingCell)
  return Array.from(ids)
}

export class ProjectPresenceStore {
  /**
   * Every USERNAME form of the current user. Presence frames stamp the
   * connection's `auth.claims.username`, but legacy tokens that predate the
   * username claim fall back to a `user:<numericId>` form (see
   * sync-worker `project-do.ts`); we hold every known self form (AQU-559).
   *
   * These are NOT the primary self filter any more: rows are keyed per
   * connection and "self" is our own socket's `connId` (see setSelfConnId), so
   * another tab — or another person on a shared account — is a visible peer.
   * Username matching is kept for (a) rows from pre-connId workers, which
   * carry no connId, and (b) the synthetic lock-holder row, whose only
   * identity is the lock's username.
   */
  private readonly selfIds: Set<string>
  /** Our own socket's presence key; null until the reconciler opens. */
  private selfConnId: string | null = null
  private users = new Map<string, PresenceUserSnapshot>()
  /**
   * Live draft text per connection, delivered by `presence.draft` frames (and
   * by the `selection.draftText` of a full snapshot). Kept out of `users` so a
   * draft frame never touches roster-visible state — only the cell it belongs to.
   */
  private drafts = new Map<string, PresenceDraft>()
  private lockHolders = new Map<string, string>()
  private rosterListeners = new Set<Listener>()
  private cellListeners = new Map<string, Set<Listener>>()
  private rosterSnapshot: ProjectPresencePeer[] = EMPTY_PEERS
  private cellSnapshots = new Map<string, CellPresencePeer[]>()

  constructor(currentUserId: string | readonly string[]) {
    this.selfIds = new Set(typeof currentUserId === "string" ? [currentUserId] : currentUserId)
  }

  /** Self by socket when the row carries a connId; by username otherwise. */
  private isSelfRow(user: Pick<PresenceUserSnapshot, "connId" | "userId">): boolean {
    if (user.connId !== undefined) return user.connId === this.selfConnId
    return this.selfIds.has(user.userId)
  }

  private isSelfUsername(userId: string): boolean {
    return this.selfIds.has(userId)
  }

  /**
   * Record this client's own socket connId (fresh per connect, from the
   * reconciler's onOpen). Re-filters anything already surfaced so a row that
   * arrived under our connId before we knew it never shows as a peer.
   */
  setSelfConnId(connId: string | null): void {
    if (this.selfConnId === connId) return
    this.selfConnId = connId
    this.refilterSelf()
  }

  private refilterSelf(): void {
    this.rosterSnapshot = this.computePeers()
    this.emitRoster()
    for (const cellId of Array.from(this.cellSnapshots.keys())) {
      this.updateCellSnapshot(cellId)
    }
  }

  /**
   * Register an additional identity for the current user (e.g. the
   * `user:<numericId>` fallback resolved once the project roster loads). Any
   * presence already surfaced under that identity is re-filtered out, so the
   * user never sees themselves even if their own frame arrived first.
   */
  addSelfId(id: string): void {
    if (this.selfIds.has(id)) return
    this.selfIds.add(id)
    this.refilterSelf()
  }

  reset(): void {
    const affected = new Set<string>()
    for (const user of this.users.values()) {
      for (const cellId of affectedCellIds(user, undefined)) affected.add(cellId)
    }
    for (const cellId of this.lockHolders.keys()) affected.add(cellId)
    this.users = new Map()
    this.drafts = new Map()
    this.lockHolders = new Map()
    this.rosterSnapshot = EMPTY_PEERS
    this.cellSnapshots = new Map()
    this.emitRoster()
    for (const cellId of affected) this.emitCell(cellId)
  }

  applyPresenceFrame(users: PresenceUserSnapshot[]): void {
    const next = new Map<string, PresenceUserSnapshot>()
    const affected = new Set<string>()
    let rosterChanged = this.users.size !== users.length

    for (const user of users) {
      const key = keyOf(user)
      next.set(key, user)
      const old = this.users.get(key)
      if (!sameRosterUser(old, user)) rosterChanged = true
      if (!sameUser(old, user)) {
        for (const cellId of affectedCellIds(old, user)) affected.add(cellId)
      }
      if (this.syncDraftFromSnapshot(user) && user.focusedCell) affected.add(user.focusedCell)
    }

    for (const [key, old] of this.users) {
      if (next.has(key)) continue
      rosterChanged = true
      this.drafts.delete(key)
      for (const cellId of affectedCellIds(old, undefined)) affected.add(cellId)
    }

    this.users = next
    if (rosterChanged) {
      this.rosterSnapshot = this.computePeers()
      this.emitRoster()
    }
    for (const cellId of affected) this.updateCellSnapshot(cellId)
  }

  /**
   * `presence.diff`: exactly one user changed. Roster listeners fire only when a
   * roster-visible field changed (focusedCell / currentFileId / joined); cell
   * listeners fire for the cells the user left and entered.
   */
  applyPresenceDiff(user: PresenceUserSnapshot): void {
    const key = keyOf(user)
    const old = this.users.get(key)
    this.users.set(key, user)
    const draftChanged = this.syncDraftFromSnapshot(user)
    if (!sameRosterUser(old, user)) {
      this.rosterSnapshot = this.computePeers()
      this.emitRoster()
    }
    if (sameUser(old, user) && !draftChanged) return
    for (const cellId of affectedCellIds(old, user)) this.updateCellSnapshot(cellId)
  }

  /**
   * AQU-1825 `presence.tier1`: a batch of coarse rows. Applied as a MERGE, not
   * a replace — a tier-1 row says nothing about the cursor, so it must not
   * erase the tier-2 detail we hold for a peer in our own file.
   *
   * The one exception is a peer whose `currentFileId` changed: their cursor,
   * selection and live draft belonged to the file they just left, and we will
   * receive no further tier-2 frames about them, so that detail is dropped
   * here rather than left to linger as a ghost caret.
   */
  applyPresenceTier1(rows: readonly PresenceTier1Row[]): void {
    const affected = new Set<string>()
    let rosterChanged = false

    for (const row of rows) {
      const old = this.users.get(row.connId)
      const coarse: PresenceUserSnapshot = {
        connId: row.connId,
        userId: row.userId,
        ...(row.currentLane !== undefined ? { currentLane: row.currentLane } : {}),
        ...(row.currentFileId !== undefined ? { currentFileId: row.currentFileId } : {}),
        ...(row.focusedCell !== undefined ? { focusedCell: row.focusedCell } : {}),
        ts: row.ts,
      }
      if (!old) {
        this.users.set(row.connId, coarse)
        rosterChanged = true
        for (const cellId of affectedCellIds(undefined, coarse)) affected.add(cellId)
        continue
      }
      const movedFile = old.currentFileId !== coarse.currentFileId || old.currentLane !== coarse.currentLane
      // Same file and same lease: nothing tier 1 reports has changed, so the
      // row stands as it is (keeping the newer tier-2 detail untouched).
      if (!movedFile && old.focusedCell === coarse.focusedCell) continue
      // Coarse fields are authoritative (a cleared `focusedCell` means the
      // lease was released); the tier-2 detail we already hold is re-attached
      // only while the peer stays in the file we are watching.
      const next: PresenceUserSnapshot = movedFile
        ? coarse
        : {
            ...coarse,
            ...(old.viewingCell !== undefined ? { viewingCell: old.viewingCell } : {}),
            ...(old.selection !== undefined ? { selection: old.selection } : {}),
          }
      if (movedFile) this.drafts.delete(row.connId)
      this.users.set(row.connId, next)
      if (!sameRosterUser(old, next)) rosterChanged = true
      for (const cellId of affectedCellIds(old, next)) affected.add(cellId)
    }

    if (rosterChanged) {
      this.rosterSnapshot = this.computePeers()
      this.emitRoster()
    }
    for (const cellId of affected) this.updateCellSnapshot(cellId)
  }

  /** `presence.left`: one socket closed (`connId`; legacy workers send the userId). */
  applyPresenceLeft(connId: string): void {
    const old = this.users.get(connId)
    this.drafts.delete(connId)
    if (!old) return
    this.users.delete(connId)
    this.rosterSnapshot = this.computePeers()
    this.emitRoster()
    for (const cellId of affectedCellIds(old, undefined)) this.updateCellSnapshot(cellId)
  }

  /**
   * `presence.draft`: live draft text for one cell. Notifies ONLY that cell's
   * listeners — never the roster — so typing peers do not re-render the
   * workspace root. Exposed on the cell peer's `selection.draftText`.
   */
  applyPresenceDraft(connId: string, cellId: string, draftText: string, ts: number): void {
    const previous = this.drafts.get(connId)
    if (previous && previous.ts > ts) return
    this.drafts.set(connId, { cellId, draftText, ts })
    if (previous && previous.cellId !== cellId) this.updateCellSnapshot(previous.cellId)
    this.updateCellSnapshot(cellId)
  }

  /**
   * Mirror a snapshot/diff's selection into the drafts map: a user with no
   * selection has no draft; a selection carrying `draftText` IS the draft; a
   * selection without `draftText` (diffs strip it) leaves the live draft alone.
   * Returns true when the stored draft changed.
   */
  private syncDraftFromSnapshot(user: PresenceUserSnapshot): boolean {
    const key = keyOf(user)
    const previous = this.drafts.get(key)
    if (!user.selection) {
      if (!previous) return false
      this.drafts.delete(key)
      return true
    }
    const draftText = user.selection.draftText
    if (draftText === undefined) return false
    const cellId = user.focusedCell
    if (!cellId) return false
    if (previous && previous.cellId === cellId && previous.draftText === draftText) return false
    this.drafts.set(key, { cellId, draftText, ts: user.ts })
    return true
  }

  applyLockClaimed(cellId: string, userId: string): void {
    const previous = this.lockHolders.get(cellId)
    if (previous === userId) return
    this.lockHolders.set(cellId, userId)
    this.updateCellSnapshot(cellId)
  }

  applyLockReleased(cellId: string): void {
    if (!this.lockHolders.has(cellId)) return
    this.lockHolders.delete(cellId)
    this.updateCellSnapshot(cellId)
  }

  /** Raw per-user snapshots (no drafts) — for lock-holder derivation and the
   *  focus-lock hook, which still consume the full-roster frame shape. */
  getUserSnapshots(): (PresenceUserSnapshot & { connId: string })[] {
    return Array.from(this.users.values(), (u) => ({ ...u, connId: keyOf(u) }))
  }

  getPeers(): ProjectPresencePeer[] {
    return this.rosterSnapshot
  }

  private connectionCache: { roster: ProjectPresencePeer[]; peers: ProjectPresencePeer[] } | null = null

  /**
   * One row per CONNECTION (self excluded), the shape cell presence is built
   * from — the roster (getPeers) collapses a user's connections into one row
   * (AQU-1791), which would drop a second tab's row and caret. Recomputed
   * whenever the roster is (every roster-visible change rebuilds it), so a
   * roster listener can read it.
   */
  getConnectionPeers(): ProjectPresencePeer[] {
    if (this.connectionCache?.roster === this.rosterSnapshot) return this.connectionCache.peers
    const peers: ProjectPresencePeer[] = []
    for (const user of this.users.values()) {
      if (!this.isSelfRow(user)) peers.push(this.toPeer(user))
    }
    peers.sort((a, b) => a.username.localeCompare(b.username) || a.peerId.localeCompare(b.peerId))
    this.connectionCache = { roster: this.rosterSnapshot, peers }
    return peers
  }

  getCellPresence(cellId: string): CellPresencePeer[] {
    return this.cellSnapshots.get(cellId) ?? EMPTY_CELL_PEERS
  }

  /**
   * The roster: one row per USER (AQU-1791), keyed by username rather than
   * connId, carrying that user's most active connection's state. Cell
   * presence stays per connection — see computeCellPresence.
   */
  private computePeers(): ProjectPresencePeer[] {
    const byUsername = new Map<string, ProjectPresencePeer>()
    for (const user of this.users.values()) {
      if (this.isSelfRow(user)) continue
      const peer: ProjectPresencePeer = { ...this.toPeer(user), peerId: user.userId, connectionCount: 1 }
      const existing = byUsername.get(user.userId)
      byUsername.set(user.userId, existing ? mergeRosterPeers(existing, peer) : peer)
    }
    // AQU-2655: nobody else here is one array, not a new one per frame. The
    // workspace reads the roster, and a new empty array rendered all of it on
    // every connect and on every frame that named only this user.
    if (byUsername.size === 0) return EMPTY_PEERS
    const peers = Array.from(byUsername.values())
    peers.sort((a, b) => a.username.localeCompare(b.username) || a.peerId.localeCompare(b.peerId))
    return peers
  }

  private computeCellPresence(cellId: string): CellPresencePeer[] {
    const peers: CellPresencePeer[] = []
    const explicitHolder = this.lockHolders.get(cellId)
    // Usernames present on the row — the lock frame only names a username.
    const seen = new Set<string>()

    for (const user of this.users.values()) {
      if (this.isSelfRow(user)) continue
      if (presentCellOf(user) !== cellId && peerRowId(user) !== cellId) continue
      seen.add(user.userId)
      peers.push({ ...this.toPeer(user), cellId })
    }

    // Lock held by a username with no presence row on the cell. Locks are per
    // USER, so our own username here may be this very tab's claim — filter by
    // username, not connId.
    if (explicitHolder && !this.isSelfUsername(explicitHolder) && !seen.has(explicitHolder)) {
      peers.push({
        peerId: explicitHolder,
        username: explicitHolder,
        color: peerColor(explicitHolder),
        cellId,
        focusedCell: cellId,
        isEditing: true,
        lastSeenAt: Date.now(),
      })
    }

    return peers
  }

  private updateCellSnapshot(cellId: string): void {
    const rowId = cellId.split("@lane:")[0]
    if (rowId !== cellId) this.updateCellSnapshot(rowId)
    const next = this.computeCellPresence(cellId)
    if (next.length === 0) {
      this.cellSnapshots.delete(cellId)
    } else {
      this.cellSnapshots.set(cellId, next)
    }
    this.emitCell(cellId)
  }

  subscribeRoster(listener: Listener): () => void {
    this.rosterListeners.add(listener)
    return () => this.rosterListeners.delete(listener)
  }

  subscribeCell(cellId: string, listener: Listener): () => void {
    let listeners = this.cellListeners.get(cellId)
    if (!listeners) {
      listeners = new Set()
      this.cellListeners.set(cellId, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners?.delete(listener)
      if (listeners?.size === 0) this.cellListeners.delete(cellId)
    }
  }

  private toPeer(user: PresenceUserSnapshot): ProjectPresencePeer {
    return {
      peerId: keyOf(user),
      username: user.userId,
      color: peerColor(user.userId),
      currentLane: user.currentLane,
      currentFileId: user.currentFileId,
      focusedCell: user.focusedCell,
      viewingCell: user.viewingCell,
      selection: this.selectionWithDraft(user),
      isEditing: Boolean(user.focusedCell),
      lastSeenAt: user.ts,
    }
  }

  private selectionWithDraft(user: PresenceUserSnapshot): TargetPresenceSelection | undefined {
    const selection = user.selection
    if (!selection) return undefined
    const draft = this.drafts.get(keyOf(user))
    if (!draft || draft.cellId !== user.focusedCell) return selection
    if (selection.draftText === draft.draftText) return selection
    return { ...selection, draftText: draft.draftText }
  }

  private emitRoster(): void {
    for (const listener of this.rosterListeners) listener()
  }

  private emitCell(cellId: string): void {
    const listeners = this.cellListeners.get(cellId)
    if (!listeners) return
    for (const listener of listeners) listener()
  }
}

export function createProjectPresenceStore(currentUserId: string): ProjectPresenceStore {
  return new ProjectPresenceStore(currentUserId)
}

const EMPTY_PEERS: ProjectPresencePeer[] = []
const EMPTY_CELL_PEERS: CellPresencePeer[] = []

export function usePresencePeers(store: ProjectPresenceStore | null): ProjectPresencePeer[] {
  return useSyncExternalStore(
    (listener) => store?.subscribeRoster(listener) ?? (() => undefined),
    () => store?.getPeers() ?? EMPTY_PEERS,
    () => EMPTY_PEERS,
  )
}

export function useCellPresence(
  store: ProjectPresenceStore | null | undefined,
  cellId: string,
): CellPresencePeer[] {
  return useSyncExternalStore(
    (listener) => store?.subscribeCell(cellId, listener) ?? (() => undefined),
    () => store?.getCellPresence(cellId) ?? EMPTY_CELL_PEERS,
    () => EMPTY_CELL_PEERS,
  )
}
