import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { FLUSH_PENDING_EDITS_EVENT } from "@/lib/sync/pending-edits"
import type { CellData } from "./useCells"
import { buildCellData, PAINT_COALESCE_MS } from "./useCells"
import type { CellAuditStats } from "./useCellsAuditStats"
import { streamFileCells, fetchCellsByIds, fetchCellsDelta } from "@/lib/sync/cells-read"
import type { CellRow } from "@/lib/sync/cells-read-types"
import {
  flushCellsCacheWrites,
  grantsVersionFromSyncToken,
  mergeCellsDelta,
  readCellsCache,
  scheduleCellsCacheWrite,
  walkAnchorChain,
} from "@/lib/sync/cells-cache"
import { peekOutboxShared, subscribeToOutbox, type OutboxRecord } from "@/lib/sync/outbox"
import { isStructuralCell } from "@/lib/cells/structural"
import { isHiddenCell } from "@/lib/cells/hidden"
import { extractUsfmFootnotes, type ExtractedFootnote } from "@/lib/footnotes/extract"
import { countLetteredFootnotes, countNumericFootnotes } from "@/lib/footnotes/marker-style-pref"
import type { FootnoteMarkerStyle } from "@/lib/footnotes/types"
import { sortByLens } from "@/lib/timeline/derive"
import { splitLineOrigin } from "@/lib/timeline/user-line-origin"
import type { OrderedBy, RuleWaiver } from "@/lib/parsers/types"
import type { FileProgressResponse, ProgressCounts } from "@/lib/progress/file-progress-resource"
import {
  EMPTY_AUDIO_PROGRESS_CELL_IDS,
  sameAudioProgressCellIds,
  type AudioProgressCellIds,
} from "@/lib/progress/audio-progress-cells"
import { deriveMilestoneNavigation, type MilestoneNavigationCell } from "@/lib/milestone-navigation"
import type { ImportMilestoneKind } from "../../shared/import-contract"
import type { FileMilestone } from "../../db/shared/file-milestones"
import type { AiDraftProvenance } from "@/lib/sync/outbox-types"
import { subscribeWindowRegainedFocus } from "@/lib/sync/window-focus-revalidate"
import { useOfflineStore } from "@/context/OfflineStoreContext"
import { readOfflineFileCells, resolveOfflineStore, subscribeToOfflineFileCells } from "@/lib/offline/offline-reads"
import { readQueuedTargetCommits, subscribeToQueuedTargetCommits } from "@/lib/offline/queued-edits"
import { subscribeToDiscardedOfflineCommits } from "@/lib/offline/refused-writes"
import {
  laneCountsAudio,
  laneLineStatus,
  type LaneDelivers,
  type LaneLineState,
} from "@/lib/lanes/lane-delivers"
import { lineRoomMsFromMetadata } from "@/lib/timeline/line-room"

const EMPTY_STATS: ReadonlyMap<string, CellAuditStats> = new Map()
/** AQU-2094: what a sparse audit read says about a cell it leaves out. */
const NO_AUDIT: CellAuditStats = Object.freeze({
  cellId: "",
  editCount: 0,
  contentHash: "",
  lastEditAt: null,
  lastEditEventId: null,
  activeValidators: Object.freeze([]) as unknown as string[],
  validatorDecidedTs: Object.freeze({}) as unknown as Record<string, number>,
  waivers: Object.freeze([]) as unknown as CellAuditStats["waivers"],
})
const EMPTY_TAKES: ReadonlySet<string> = new Set()
/** AQU-2308: stable identity, so the navigation cache holds for a file with
 *  no hand-set milestones (the overwhelmingly common case). */
const EMPTY_USER_MILESTONES: readonly FileMilestone[] = []
/**
 * The per-cell bits the navigation rollup counts, and the progress cache
 * compares: a cell's entry in the mask changes exactly when one of its five
 * figures would. AQU-2110 added the last three; the first two are the pair
 * every surface showed before it.
 */
const FLAG_TRANSLATED = 1
const FLAG_VALIDATED = 2
const FLAG_TEXT_TRANSLATED = 4
const FLAG_AUDIO_RECORDED = 8
const FLAG_AUDIO_VALIDATED = 16
const EMPTY_CELL_IDS: readonly string[] = Object.freeze([])
const EMPTY_SUMMARIES: readonly CellSummary[] = Object.freeze([])
const EMPTY_TEXT_PAIRS: readonly CellTextPair[] = Object.freeze([])
const EMPTY_NAVIGATION: readonly CellNavigationEntry[] = Object.freeze([])
const EMPTY_FOOTNOTES: ExtractedFootnote[] = []
const EMPTY_FOOTNOTE_DETAILS: CellFootnoteDetails = Object.freeze({
  sourceFootnotes: EMPTY_FOOTNOTES,
  targetFootnotes: EMPTY_FOOTNOTES,
  sourceCount: 0,
  targetCount: 0,
  hasFootnotes: false,
})

export type CellViewModel = CellData

// AQU-538 (slice 2): one source, N target lanes; `''` is the default lane.
// `CellRow.targetLang` (slice 1) carries the lane; source rows and every
// pre-lane target row are `''`. This store keys ONE target per cell per view,
// so we filter target rows to the active lane before pairing — identical to
// useCells' `laneOf`. Non-active-lane target rows are retained (see
// `otherLaneTargetRows`) so the cache stays lane-complete and switching lane
// re-derives the view instantly without a refetch. N=1 (only default-lane
// rows) is byte-identical: the filter keeps everything.
/** The lane a row belongs to. Source rows and default-lane targets → `''`. */
function laneOf(row: CellRow): string {
  return row.targetLang ?? ""
}

/** Equality for decoded JSON data. Unsupported objects/cycles conservatively
 * invalidate indexes; key ordering from separate HTTP responses is irrelevant.
 */
function sameJsonData(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true
  if (depth >= 64 || !a || !b || typeof a !== "object" || typeof b !== "object") return false
  if (Object.getOwnPropertySymbols(a).length || Object.getOwnPropertySymbols(b).length) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length
      || Object.keys(a).length !== a.length || Object.keys(b).length !== b.length) return false
    for (let index = 0; index < a.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(a, index) || !Object.prototype.hasOwnProperty.call(b, index)
        || !sameJsonData(a[index], b[index], depth + 1)) return false
    }
    return true
  }
  const plain = (value: object) => Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null
  if (!plain(a) || !plain(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.prototype.hasOwnProperty.call(right, key)
      && sameJsonData(left[key], right[key], depth + 1))
}

export interface CellSummary {
  id: string
  fileId: string
  index: number
  cellLabel?: string
  original: string
  translated: string
  originalHtml?: string
  translatedHtml?: string
  context: string
  group: string
  section?: string
  globalReferences?: string[]
  type: string
  status: CellData["status"]
  validationStatus: CellData["validationStatus"]
  activeValidators: string[]
  validated: boolean
  endorsementCount?: number
  sourceEventId?: string
  targetEventId?: string
  /** The unsent edit `translated` shows (`CellData.pendingTargetEventId`). */
  pendingTargetEventId?: string
  targetSourceEventId?: string | null
  aiDrafted?: boolean
  aiDraft?: AiDraftProvenance
  lastEditAt?: number
  /** AQU-1571: mirrors `CellData.lastEditor` — the active lane's last editor,
   *  so the bulk paths can leave the reader's own latest change alone. */
  lastEditor?: string | null
  startTime?: number
  endTime?: number
  sequenceIndex?: number
  medium?: CellData["medium"]
  transcription?: string
  /** AQU-1424: true while this cell is parked with "Hide cell". Mirrors
   *  `CellData.hidden`, which is read from the SOURCE row only. Absent on a
   *  visible cell. */
  hidden?: boolean
  selectedGeneratedVoiceAudioId?: string
  /** AQU-646: this line carries a recording of its own — see `applyOwnTake`. */
  hasOwnTake?: boolean
  /** AQU-2125: the character this line names (`metadata.cast_name`), trimmed.
   *  Carried so the cast lookup can find a character's voice from a summary.
   *  Absent on a line that names nobody. */
  castName?: string
  /** Media redesign slice 2: mirrors `CellData.audioApproved`. */
  audioApproved?: boolean
  /** Media redesign slice 2: mirrors `CellData.laneStatus`. */
  laneStatus?: CellData["status"]
  /** AQU-2544: mirrors `CellData.paragraphStart`, so a translation import
   *  can pair paragraph by paragraph. Absent on a continuation line. */
  paragraphStart?: boolean
  /** AQU-2544: a PO entry's context (`metadata.po.msgctxt`), so a translation
   *  import keeps two entries with the same msgid apart. */
  msgctxt?: string
}

/**
 * Media redesign slice 2: what the active language delivers, and which of the
 * open file's lines carry a recording in it and an approved one. Set by the
 * workspace from the lane-scoped attachment read, apart from `setRuntime` for
 * the reason `setOwnTakeCellIds` is.
 */
export interface LaneAudioState {
  delivers: LaneDelivers | null
  recorded: ReadonlySet<string>
  approved: ReadonlySet<string>
}

export interface CellTextPair {
  cellId: string
  fileId: string
  sourceText: string
  targetText: string
  validated: boolean
  index: number
}

export interface CellCommitHandle {
  projectId: string
  fileId: string
  cellId: string
  parentId: string | null
  sourceEventId: string | null
}

/**
 * The five figures a division's progress is read from.
 *
 * `translated` / `validated` are the pair every surface has always shown:
 * translated is target text OR a take of the line's own (AQU-646), validated
 * is the projected TEXT flag. AQU-2110 adds the three beside them, counted
 * over the same cells by the same structural and hidden-cell rules:
 *
 *   - `textTranslated`: target text only. What tells an audio-only file
 *     apart — recordings and no text — from one that has both, which is the
 *     per-file decision the chapter picker makes about which figures to show.
 *   - `audioRecorded` / `audioValidated`: the audio pair, from the id sets
 *     the workspace feeds in through `setAudioProgressCellIds`. Audio
 *     validation lives nowhere in the cell projection, so until that lands
 *     both read 0 — which is "not known yet", not "none", and why the picker
 *     only switches to audio figures once something is recorded.
 */
export interface CellNavigationProgress {
  translated: number
  validated: number
  textTranslated: number
  audioRecorded: number
  audioValidated: number
  total: number
}

export interface CellNavigationEntry extends CellNavigationProgress {
  key: string
  label: string
  shortLabel: string
  kind: ImportMilestoneKind
  firstCellId: string
  firstIndex: number
  cellIds: readonly string[]
  subsections: readonly CellNavigationSubsection[]
}

export interface CellNavigationSubsection extends CellNavigationProgress {
  key: string
  label: string
  firstCellId: string
  firstIndex: number
  cellIds: readonly string[]
}

export const MILESTONE_SUBSECTION_SIZE = 50

export interface CellFootnoteDetails {
  sourceFootnotes: ExtractedFootnote[]
  targetFootnotes: ExtractedFootnote[]
  sourceCount: number
  targetCount: number
  hasFootnotes: boolean
}

export interface CellBacktranslationState {
  cellId: string
  targetText: string
  targetEventId: string | null
  hasTargetText: boolean
  savedText: string
  hasSaved: boolean
  stale: boolean
}

interface RuntimeContext {
  projectId: string | null
  fileId: string | null
  username: string
  requiredValidations: number
  auditStats: ReadonlyMap<string, CellAuditStats>
  /**
   * AQU-2094: `auditStats` came from a sparse read, so a cell missing from it
   * has no validators and no waivers. That is an answer, not "not loaded yet":
   * the row's denormalized `validated` column must not speak for the cell.
   */
  auditStatsComplete?: boolean
  /**
   * AQU-646: cells that carry a recording of their OWN (a clip seeded with the
   * cell's id, not the file-seeded imported source clip).
   *
   * A line added into a silence may never get text — the dub is the
   * deliverable — and it still has to count as translated work. Audio does not
   * live in the cell projection at all, so the workspace feeds this in from
   * the attachment hook; without it the store would have to be taught about
   * `cell_audio`, which is a much bigger change for the same answer.
   */
  ownTakeCellIds?: ReadonlySet<string>
  /**
   * AQU-2110: which cells are recorded, and which of those are audio
   * validated, for the navigation rollup's audio figures. Fed in the same way
   * as `ownTakeCellIds` and for the same reason — audio is not in the cell
   * projection — through `setAudioProgressCellIds`. Unlike that set it is
   * not part of any cell's view model, so changing it rebuilds the
   * navigation index and nothing else.
   */
  audioProgressCellIds?: AudioProgressCellIds
  /**
   * Media redesign slice 2: see `LaneAudioState`. Absent, or a language that
   * delivers Text, and every line is counted by its text exactly as before.
   */
  laneAudio?: LaneAudioState
  /**
   * AQU-538: the active target LANE the view renders. `''`/undefined = the
   * default lane (byte-identical to pre-lane behaviour). Optional so existing
   * `setRuntime` callers that predate lanes keep compiling; normalized to `''`.
   */
  lane?: string
  /**
   * AQU-1083: does this project count structural cells (headings, book titles,
   * chapter markers) toward progress? Absent ⇒ yes, which is what every
   * project did before the setting existed.
   *
   * The store owns the counting RULE — what "translated" means for a cell,
   * including the audio-only case — so it is also the right place to decide
   * which cells the rule is applied to. The alternative was recomputing those
   * totals in the sidebar from cell summaries, which would have re-derived
   * "translated" by a different route and drifted from this one.
   *
   * Structural cells stay in `order`, in every navigation index and in the
   * editor: excluding them from PROGRESS is not the same as hiding them.
   */
  countStructural?: boolean
  /**
   * AQU-2308: the file's hand-set milestones (`useFileMilestones`).
   *
   * They are a navigation INPUT, not cell data, so they arrive here rather
   * than on any row: the store owns which division each cell belongs to, and
   * that is the one place the navigator, the split-into-milestones pages and
   * the per-division figures can agree about it.
   *
   * `getNavigationStructure`'s cache compares this by reference, so the hook
   * must hand over a stable array (its `useMemo`d result) or the navigator
   * rebuilds on every render.
   */
  userMilestones?: readonly FileMilestone[]
  /**
   * AQU-1422: reveal cells parked with "Hide cell" instead of dropping them
   * from the display list. Absent ⇒ false, which is what every reader sees.
   *
   * The caller decides who may turn it on — it is the "Show hidden cells"
   * preference, offered only to people who may edit source text. The store just
   * takes the flag: it owns WHICH cells the display list contains, so it is the
   * one place a hidden row can be dropped from the text table, the media lens
   * and the chapter navigation counts together (they all read
   * `getCellIdsForLens`). Filtering in the table alone would have left the row
   * in the timeline and in the sidebar's totals.
   *
   * Unlike `countStructural`, this really does HIDE: a parked cell leaves the
   * display list entirely. It stays in `order`, `sourceById` and `toRows()`, so
   * nothing is lost and revealing it is free.
   */
  showHidden?: boolean
}

interface PendingOverlay {
  value: string
  valueHtml?: string
  eventId?: string
  aiDrafted?: boolean
  aiDraft?: AiDraftProvenance
  /** Target-language lane this edit belongs to (`''` = Project default). */
  targetLang?: string
}

interface OptimisticEdit extends PendingOverlay {
  cellId: string
  targetLang: string
  seq: number
  /**
   * AQU-1571: who the server will record as this lane's last editor once this
   * edit lands, and what the row said before the first unconfirmed edit
   * (carried along a chain of edits). `applyContentOverlays` shows
   * `lastEditor`; the base lets a revert to the confirmed text hand the line
   * back to its real editor instead of to the viewer.
   */
  lastEditor: string | null
  baseValue: string
  baseEditor: string | null
}

const FETCH_RETRY_DELAYS_MS = [2000, 5000, 10000] as const

function targetOverlayKey(cellId: string, targetLang: string): string {
  return `${cellId}\u0000${targetLang}`
}

interface DerivedCache {
  baseVersion: number
  summaries: CellSummary[]
  textPairs: CellTextPair[]
}

/**
 * AQU-1047: counters for the work in this store whose cost scales with the
 * file rather than with what the user touched.
 *
 * A whole-Bible-in-one-file project (~34k cells) only stays usable because the
 * per-cell caches (`viewCache`, `summaryCache`) and the deferred whole-file
 * walks (`computeDerivedIndexes`, `deriveMilestoneNavigation`) keep ordinary
 * interaction proportional to the VIEWPORT, not to the file. That property is
 * invisible from the outside: a memo dependency that quietly starts busting on
 * every keystroke reads identically in a 12-cell test and melts a 34k-cell
 * file. So the store counts the work instead of only doing it.
 *
 * Every field counts CACHE MISSES — work actually performed — never calls. The
 * counters are plain increments on paths that were already allocating objects,
 * so they cost nothing measurable and stay on in production, where
 * `getMemorySnapshot()` reports them alongside the heap figures.
 *
 * See `useActiveCellStore.largeFile.test.ts` for the regression guards built on
 * them, and `useActiveCellStore.largeFile.bench.test.ts` for the benchmark.
 */
/** AQU-1759: what `applyOptimisticQuoteSplit` changed, so a refusal can put it back. */
export interface QuoteSplitUndo {
  /** Every source row the split touched, as it was before. */
  rows: Map<string, CellRow>
  /** The pieces it inserted. */
  insertedIds: string[]
}

export interface CellStoreWorkStats {
  /**
   * Cells visited by a loop whose length is the FILE's, summed across every
   * such loop. The headline number: it is the one counter a full-file walk
   * cannot hide from, because a walk that costs "1 rebuild" at any size costs
   * 4,000 here on a 4,000-cell file and 34,000 on a 34,000-cell one. Ordinary
   * interaction — scrolling, arrowing between cells, typing — must leave it
   * at zero.
   */
  cellsWalked: number
  /** `getCellView` cache misses — one assembled `CellViewModel`. */
  cellViewsBuilt: number
  /** `getCellSummary`/`getAllSummaries` cache misses. */
  cellSummariesBuilt: number
  /** Full `computeDerivedIndexes()` walks (progress + footnotes + sections). */
  derivedIndexRebuilds: number
  /** Full `deriveMilestoneNavigation()` walks (book/chapter structure). */
  navigationStructureRebuilds: number
  /** Full navigation-index rebuilds (per-milestone progress rollups). */
  navigationIndexRebuilds: number
  /** Full `ensureDerivedCache()` walks (summaries + text pairs for the file). */
  derivedCacheRebuilds: number
}

function emptyWorkStats(): CellStoreWorkStats {
  return {
    cellsWalked: 0,
    cellViewsBuilt: 0,
    cellSummariesBuilt: 0,
    derivedIndexRebuilds: 0,
    navigationStructureRebuilds: 0,
    navigationIndexRebuilds: 0,
    derivedCacheRebuilds: 0,
  }
}

export class CellStore {
  private ctx: RuntimeContext = {
    projectId: null,
    fileId: null,
    username: "local",
    requiredValidations: 1,
    auditStats: EMPTY_STATS,
    ownTakeCellIds: EMPTY_TAKES,
    lane: "",
    countStructural: true,
    userMilestones: EMPTY_USER_MILESTONES,
  }

  /** The language the rows are sorted for now. Updated before paint in
   *  `useActiveCellStore`'s layout effect (AQU-2889; decision 11: an undo waits
   *  for it). */
  get viewLane(): string {
    return this.ctx.lane ?? ""
  }

  private order: string[] = []
  // AQU-1442: the file the loaded rows were installed under, which is NOT the
  // same thing as `ctx.fileId`. On a file switch `setRuntime` flips `ctx.fileId`
  // to the incoming file while `order` still holds the outgoing file's rows
  // (`setRuntime` only re-partitions them against the lane), so `getFileId()`
  // alone cannot tell a reader whose rows it is about to resolve against.
  // Stamped wherever rows land, cleared by `reset()`. Read via
  // `getLoadedRowsFileId()`.
  private rowsFileId: string | null = null
  private sourceOrder: string[] = []
  private targetOrder: string[] = []
  private indexById = new Map<string, number>()
  private sourceById = new Map<string, CellRow>()
  private targetById = new Map<string, CellRow>()
  // AQU-538: target rows for NON-active lanes, retained verbatim so `toRows()`
  // (and thus the IDB cache + delta merges) stays lane-complete. They never
  // enter the paired view (`targetById`/`order`). Always empty for N=1.
  private otherLaneTargetRows: CellRow[] = []
  private pendingOverlay = new Map<string, PendingOverlay>()
  // AQU-2654: see `batch()`.
  private batchDepth = 0
  private batchedCellIds: Set<string> | null = null
  private batchedList = false
  private batchedAll = false
  private pendingProgressEventIds: string[] = []
  private optimisticEdits = new Map<string, OptimisticEdit>()
  private freshnessFloors = new Map<string, number>()
  /**
   * AQU-1068: cells this store has watched LEAVE the file — removed here, or
   * removed by a collaborator and confirmed by a delta.
   *
   * It exists to answer one question no other state can: `getCellView` returns
   * null both for "this cell is gone" and for "this store is looking at a
   * different file now", and a write that is in flight when its cell is
   * removed has to tell those apart. Dropping the write is right in the first
   * case and would lose work in the second.
   *
   * Never cleared per-cell except by a rollback that puts the row back —
   * `reset()` clears the whole set, because on a file switch the ids stop
   * meaning anything.
   */
  private removedCellIds = new Set<string>()
  /**
   * AQU-1422: cells parked with "Hide cell", read off each cell's SOURCE row
   * (`CellRow.hidden`) — never off a target row, which carries no flag of its
   * own and would be missing one entirely if it were created after the hide.
   *
   * Kept as state rather than derived per read because a membership change here
   * changes the DISPLAY LIST, and `useCellIds` only re-reads on `listVersion`.
   * A hide arrives through `replaceRowsForCell`, which leaves `order` alone (the
   * cell is still in the file), so without an explicit bump the row would keep
   * rendering until the next reorder.
   */
  private hiddenCellIds: ReadonlySet<string> = EMPTY_TAKES
  /** Memoised `order` minus {@link hiddenCellIds}. Keyed on `listVersion`,
   *  which {@link setHiddenCellIds} bumps, so a hide/show invalidates it. */
  private visibleOrderCache: { listVersion: number; ids: readonly string[] } | null = null
  private cellVersionById = new Map<string, number>()
  // Feeds per-cell versions from one store-lifetime counter that reset() never
  // rewinds. useSyncExternalStore bails out when getCellVersion returns a value
  // the row already rendered with, so a version number may never be reused: a
  // per-cell counter that restarts at 0 on reset() can silently re-inflate
  // (bumpAllCells on audit-stats churn notifies only the audit-changed cells)
  // and land a real data change on an already-seen number — the row then stays
  // stale until remount.
  private versionCounter = 0
  private cellListeners = new Map<string, Set<() => void>>()
  private listListeners = new Set<() => void>()
  private allListeners = new Set<() => void>()
  private laneListeners = new Set<() => void>()
  private listVersion = 0
  private fileVersion = 0
  private derivedVersion = 0
  private writeSeq = 0
  private maxServerSeq: number | null = null
  /** AQU-943: the project incarnation `maxServerSeq` was minted against. A
   *  wipe + re-migration under the same deterministic ids restarts the seq
   *  allocator, which inverts the cursor and makes every delta answer
   *  "nothing newer". Echoed as `?epoch=` so the server can spot that; null ⇒
   *  the cursor is unverifiable and the delta path is skipped. */
  private projectEpoch: number | null = null
  private navIndex: CellNavigationEntry[] = []
  private navigationStructureCache = new WeakMap<readonly string[], {
    cells: MilestoneNavigationCell[]
    /** AQU-2308: the hand-set milestones this structure was derived from. The
     *  cache compares the CELLS it was built from, so without this a
     *  newly-saved milestone would be invisible until a cell changed. */
    userMilestones: readonly FileMilestone[]
    derived: ReturnType<typeof deriveMilestoneNavigation>
  }>()
  private navigationProgressCache = new WeakMap<readonly string[], {
    structure: ReturnType<typeof deriveMilestoneNavigation>
    flags: Uint8Array
    /** AQU-1083: the flags don't encode structural-ness, so a policy flip
     *  must miss this cache even when no cell's translated/validated bit moved. */
    countStructural: boolean
    entries: CellNavigationEntry[]
  }>()
  private fileProgressSnapshot: FileProgressResponse | null = null
  private sectionLabelById = new Map<string, string>()
  private footnoteOffsets = new Map<string, { source: number; target: number; sourceLetter: number; targetLetter: number }>()
  private fileTargetFootnoteStyle: FootnoteMarkerStyle | null = null
  private footnoteCache = new Map<string, {
    sourceText: string
    targetText: string
    details: CellFootnoteDetails
  }>()
  private derivedCache: DerivedCache = { baseVersion: -1, summaries: [], textPairs: [] }
  private derivedIndexesDirty = true
  // AQU-1104: a cell's view is a pure function of its per-cell version (the
  // invariant editor rows already rely on through useCellView), so the built
  // view and its summary are cached per version. A whole-file read after a
  // commit then re-derives only the cells the commit touched, instead of
  // rebuilding 30k views and summaries on every version bump.
  private viewCache = new Map<string, { version: number; view: CellViewModel }>()
  private allViewsCache: CellViewModel[] | null = null
  private summaryCache = new Map<string, { version: number; summary: CellSummary; textPair: CellTextPair }>()
  /** AQU-1047: see `CellStoreWorkStats`. Cumulative for this store instance;
   *  `resetWorkStats()` zeroes it so a caller can measure one interaction. */
  private work: CellStoreWorkStats = emptyWorkStats()

  /**
   * AQU-646: which cells carry a recording of their own.
   *
   * Separate from `setRuntime` because audio is not part of the cell
   * projection — it is fetched by `useFileAudioAttachments`, which resolves
   * after the store is constructed. Changing it re-derives every affected
   * cell's status, so it bumps and emits exactly the cells whose membership
   * changed, keeping the version/emit pairing the audit-stats path documents
   * above.
   */
  setOwnTakeCellIds(ids: ReadonlySet<string>): void {
    const prev = this.ctx.ownTakeCellIds ?? EMPTY_TAKES
    if (prev === ids) return
    const changed = new Set<string>()
    for (const id of ids) if (!prev.has(id)) changed.add(id)
    for (const id of prev) if (!ids.has(id)) changed.add(id)
    this.ctx = { ...this.ctx, ownTakeCellIds: ids }
    if (changed.size === 0) return
    this.bumpCells(changed)
    this.fileVersion++
    this.rebuildDerivedIndexes()
    this.emit(changed)
  }

  /**
   * AQU-2110: which cells are recorded and which are audio validated, for the
   * navigation rollup (the chapter picker and the sidebar's chapter grid).
   *
   * Audio validation is not part of any cell's view model — no row, summary
   * or status reads it — so unlike `setOwnTakeCellIds` this bumps no cell
   * version and rebuilds no derived view. It re-counts the navigation index
   * alone and wakes the whole-file subscribers, which is what moves a
   * chapter's figure the moment a take is validated, with no reload and
   * without touching the file-progress snapshot.
   *
   * The audio bits ride the same flags bitmask the progress cache compares,
   * so a membership change misses that cache on its own and an identical
   * set — a refetch that changed nothing — returns before any work.
   */
  setAudioProgressCellIds(next: AudioProgressCellIds): void {
    const prev = this.ctx.audioProgressCellIds ?? EMPTY_AUDIO_PROGRESS_CELL_IDS
    if (sameAudioProgressCellIds(prev, next)) {
      this.ctx = { ...this.ctx, audioProgressCellIds: next }
      return
    }
    this.ctx = { ...this.ctx, audioProgressCellIds: next }
    // A dirty derived index will rebuild the navigation on its next read;
    // a clean one is re-counted here so the snapshot beside it is kept.
    if (!this.derivedIndexesDirty) {
      this.navIndex = this.buildNavigationIndex(this.order).entries
    }
    this.fileVersion++
    this.emitAll()
  }

  /**
   * Media redesign slice 2: what the active language delivers and which lines
   * are recorded and approved in it. A language that counts its recordings
   * re-derives every line's progress status from them (`applyOwnTake`); a
   * Text language ignores it. The chapter counts read the navigation rollup's
   * audio figures instead, which the workspace feeds the SAME two sets
   * through `setAudioProgressCellIds`. Bumps exactly the cells whose answer
   * changed, or every cell when the choice itself did.
   */
  setLaneAudio(next: LaneAudioState): void {
    const prev = this.ctx.laneAudio
    if (
      prev
      && prev.delivers === next.delivers
      && prev.recorded === next.recorded
      && prev.approved === next.approved
    ) return
    this.ctx = { ...this.ctx, laneAudio: next }
    const wasCounted = laneCountsAudio(prev?.delivers)
    const isCounted = laneCountsAudio(next.delivers)
    if (!wasCounted && !isCounted) return
    if ((prev?.delivers ?? null) !== next.delivers) {
      this.bumpAllCells()
      this.fileVersion++
      this.rebuildDerivedIndexes()
      this.emit(this.order)
      return
    }
    const changed = new Set<string>()
    const diff = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
      for (const id of a) if (!b.has(id)) changed.add(id)
      for (const id of b) if (!a.has(id)) changed.add(id)
    }
    diff(prev?.recorded ?? EMPTY_TAKES, next.recorded)
    diff(prev?.approved ?? EMPTY_TAKES, next.approved)
    if (changed.size === 0) return
    this.bumpCells(changed)
    this.fileVersion++
    this.rebuildDerivedIndexes()
    this.emit(changed)
  }

  /**
   * Media redesign slice 2: a line's state in a language that counts its
   * recordings, or null in a Text language (whose lines keep today's rules).
   */
  private laneLineOf(cellId: string, textFilled: boolean, textValidated: boolean): LaneLineState | null {
    const lane = this.ctx.laneAudio
    if (!lane || !laneCountsAudio(lane.delivers)) return null
    return {
      textFilled,
      textValidated,
      recorded: lane.recorded.has(cellId),
      audioApproved: lane.approved.has(cellId),
    }
  }

  /** The audit entry for a cell (see `RuntimeContext.auditStatsComplete`). */
  private auditOf(cellId: string, stats: ReadonlyMap<string, CellAuditStats> = this.ctx.auditStats): CellAuditStats | undefined {
    return stats.get(cellId) ?? (this.ctx.auditStatsComplete ? NO_AUDIT : undefined)
  }

  setRuntime(next: RuntimeContext): void {
    const prevStats = this.ctx.auditStats
    // AQU-2094: the first sparse read changes what every cell's MISSING entry
    // means, which no diff of the two maps can see — so it refreshes every
    // cell, as a threshold change does.
    const completeChanged = Boolean(this.ctx.auditStatsComplete) !== Boolean(next.auditStatsComplete)
    const nextLane = next.lane ?? ""
    const statsChanged = prevStats !== next.auditStats
    // AQU-1083: a structural-policy flip changes which cells every derived
    // progress number counts, so it invalidates exactly what a threshold
    // change does — hence it rides the same branch below.
    const nextCountStructural = next.countStructural ?? true
    const nextUserMilestones = next.userMilestones ?? this.ctx.userMilestones ?? EMPTY_USER_MILESTONES
    // AQU-2308: a hand-set milestone changes which division every covered cell
    // belongs to, and therefore every per-division figure — the same blast
    // radius a structural-policy flip has, so it rides the same branch.
    const userChanged = this.ctx.username !== next.username
      || this.ctx.requiredValidations !== next.requiredValidations
      || (this.ctx.countStructural ?? true) !== nextCountStructural
      || (this.ctx.userMilestones ?? EMPTY_USER_MILESTONES) !== nextUserMilestones
    const laneChanged = (this.ctx.lane ?? "") !== nextLane
    // AQU-1422: revealing or re-hiding parked cells changes the DISPLAY LIST,
    // not any cell's data — so it bumps `listVersion` (what useCellIds watches)
    // and nothing else. Deliberately NOT folded into `userChanged`, which bumps
    // every cell's version for a progress-rule change; no row's content moved.
    const showHiddenChanged =
      (this.ctx.showHidden ?? false) !== (next.showHidden ?? false)
    // AQU-646: the take set arrives from the attachment hook via its own
    // setter, not from these options, so a runtime update must not blank it.
    this.ctx = {
      ...next,
      lane: nextLane,
      countStructural: nextCountStructural,
      // AQU-2308: same hand-off as the take set — the milestones arrive from
      // their own hook, so a runtime update that omits them must not blank them.
      userMilestones: nextUserMilestones,
      ownTakeCellIds: next.ownTakeCellIds ?? this.ctx.ownTakeCellIds,
      // AQU-2110: same hand-off, same rule.
      audioProgressCellIds: next.audioProgressCellIds ?? this.ctx.audioProgressCellIds,
      laneAudio: next.laneAudio ?? this.ctx.laneAudio,
    }
    if (showHiddenChanged) {
      this.visibleOrderCache = null
      this.listVersion++
      // LIST subscribers only: no cell's data (or version) moved, so waking the
      // per-cell listeners would be a no-op that costs a pass over 30k rows.
      this.emitList()
    }
    if (laneChanged) {
      // AQU-538: re-partition the already-loaded rows against the new active
      // lane. `toRows()` retains every lane's rows, so switching lane re-derives
      // the view (and per-lane progress) instantly, with no refetch. N=1 never
      // reaches here — the hook always passes `''`.
      this.replaceRows(this.toRows(), { full: true, maxServerSeq: this.maxServerSeq })
      // AQU-2889: wake lane-sync subscribers synchronously so the workspace can
      // hold `lanes-loading` until the store has re-partitioned for the open lane.
      for (const listener of this.laneListeners) listener()
      return
    }
    if (statsChanged || userChanged || completeChanged) {
      // Invariant: a per-cell version bump is ALWAYS paired with a per-cell
      // emit of the same set. Editor rows read useSyncExternalStore over
      // getCellVersion; a bump without an emit lets a parent-driven render
      // consume the new version number with the data of that moment, and any
      // later same-version data change looks like "no change" to React — the
      // row then stays stale until remount. The old bumpAllCells()-but-emit-
      // only-the-changed-cells shape here was exactly that: audit-stats churn
      // during a batch silently inflated every cell's version.
      if (userChanged || completeChanged) {
        this.bumpAllCells()
        this.rebuildDerivedIndexes()
        this.emit(this.order)
        return
      }
      const changed = diffChangedAuditCellIds(prevStats, next.auditStats)
      // Refetches and pending overlays may replace the Map without changing
      // any cell. Preserve snapshots and avoid waking the whole workspace.
      if (changed.size === 0) return
      this.bumpCells(changed)
      this.fileVersion++
      this.invalidateDerivedViews()
      this.updateAuditProgress(prevStats, next.auditStats, changed)
      this.emit(changed) // per-cell + list + all listeners
    }
  }

  /**
   * Audit stats ahead of the render that will hand the same map to
   * `setRuntime`: see `UseActiveCellStoreOptions.auditStatsForOutbox`.
   */
  applyAuditStats(auditStats: ReadonlyMap<string, CellAuditStats>): void {
    this.setRuntime({ ...this.ctx, auditStats })
  }

  reset(projectId: string | null, fileId: string | null): void {
    // AQU-2132: a DIFFERENT file's recorded / audio-validated lines say nothing
    // about this one, exactly as `hiddenCellIds` and `removedCellIds` below say
    // nothing about it. Both sets are handed in from the attachment read
    // (`setOwnTakeCellIds` / `setAudioProgressCellIds`), which re-asserts per
    // file, so keeping them across a switch let file B count file A's takes
    // until that read landed — the footer, the chapter picker and the sidebar's
    // chapter grid all read this rollup.
    //
    // Scoped to a file CHANGE on purpose. `reset()` also runs on every full
    // re-read of the SAME file, where the sets are still the truth and the
    // hand-off has nothing new to re-assert: clearing there would blank the
    // three surfaces on a refetch and leave them blank, which is the defect
    // this ticket is about rather than a fix for it.
    const fileChanged = (this.ctx.fileId ?? null) !== (fileId ?? null)
    this.ctx = { ...this.ctx, projectId, fileId }
    if (fileChanged) {
      this.ctx = {
        ...this.ctx,
        ownTakeCellIds: EMPTY_TAKES,
        audioProgressCellIds: EMPTY_AUDIO_PROGRESS_CELL_IDS,
        // Media redesign: the same for the lane's recorded / approved lines;
        // what the language delivers is the project's, and stays.
        ...(this.ctx.laneAudio
          ? { laneAudio: { delivers: this.ctx.laneAudio.delivers, recorded: EMPTY_TAKES, approved: EMPTY_TAKES } }
          : {}),
      }
    }
    // Rows still subscribed to the outgoing cells must hear about the reset —
    // emitAll() alone only wakes subscribeAll consumers (footer/table shell),
    // and a per-cell subscriber left unnotified keeps rendering the old file's
    // content until something else touches its cell.
    const clearedIds = this.order
    this.order = []
    // AQU-1442: the rows these belonged to are gone, so no file owns the
    // (now empty) row set until the next load stamps it.
    this.rowsFileId = null
    this.sourceOrder = []
    this.targetOrder = []
    this.indexById = new Map()
    this.sourceById = new Map()
    this.targetById = new Map()
    this.otherLaneTargetRows = []
    // AQU-1422: another file's parked ids say nothing about this one, and a
    // stale set would filter rows out of the incoming file by coincidence of id.
    this.hiddenCellIds = EMPTY_TAKES
    this.visibleOrderCache = null
    this.pendingOverlay = new Map()
    this.pendingProgressEventIds = []
    this.optimisticEdits = new Map()
    this.freshnessFloors = new Map()
    // A different file's ids say nothing about this one — and keeping them
    // would make `wasRemoved` claim a cell was deleted when the store simply
    // moved on, which is the exact confusion the set exists to prevent.
    this.removedCellIds = new Set()
    this.cellVersionById = new Map()
    this.maxServerSeq = null
    this.projectEpoch = null
    this.writeSeq = 0
    this.footnoteCache = new Map()
    this.navigationStructureCache = new WeakMap()
    this.navigationProgressCache = new WeakMap()
    this.viewCache = new Map()
    this.summaryCache = new Map()
    this.rebuildDerivedIndexes()
    this.listVersion++
    this.fileVersion++
    this.emit(clearedIds)
  }

  /**
   * AQU-2654: apply several mutations as ONE announcement. Every mutator
   * still updates rows, versions and derived indexes as it runs — reads
   * inside the batch see each step — but listeners are told once, when the
   * outermost batch ends, with the union of the cells that changed. Landing
   * one applied frame is three mutations (confirm the shadow, mark the cell
   * fresh, replace its rows); announced one by one that was three passes over
   * every subscriber for a single event.
   */
  batch<T>(run: () => T): T {
    this.batchDepth++
    try {
      return run()
    } finally {
      if (--this.batchDepth === 0) this.flushBatch()
    }
  }

  private flushBatch(): void {
    const cells = this.batchedCellIds
    const list = this.batchedList
    const all = this.batchedAll
    this.batchedCellIds = null
    this.batchedList = false
    this.batchedAll = false
    if (cells) this.emitCells(cells)
    if (list) this.emitList()
    if (all) this.emitAll()
  }

  subscribeList = (listener: () => void): (() => void) => {
    this.listListeners.add(listener)
    return () => this.listListeners.delete(listener)
  }

  subscribeAll = (listener: () => void): (() => void) => {
    this.allListeners.add(listener)
    return () => this.allListeners.delete(listener)
  }

  subscribeViewLane = (listener: () => void): (() => void) => {
    this.laneListeners.add(listener)
    return () => this.laneListeners.delete(listener)
  }

  getViewLane = (): string => this.ctx.lane ?? ""

  subscribeCell = (cellId: string, listener: () => void): (() => void) => {
    let set = this.cellListeners.get(cellId)
    if (!set) {
      set = new Set()
      this.cellListeners.set(cellId, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) this.cellListeners.delete(cellId)
    }
  }

  getListVersion = (): number => this.listVersion
  getAllVersion = (): number => this.fileVersion
  getCellVersion = (cellId: string): number => this.cellVersionById.get(cellId) ?? 0
  getFileId = (): string | null => this.ctx.fileId
  /** AQU-1442: the file the loaded rows actually came from, for readers that
   *  must not resolve a lookup against the outgoing file's rows mid-switch.
   *  `getFileId()` is the file the store is *pointed at*; this is the file the
   *  rows *are*. They differ for the whole window between `setRuntime` flipping
   *  the runtime file and the incoming file's rows landing. Null whenever no
   *  rows are loaded, so a caller never has to pair it with a count check to
   *  know the answer is "none yet". */
  getLoadedRowsFileId = (): string | null => this.order.length === 0 ? null : this.rowsFileId
  getProjectId = (): string | null => this.ctx.projectId
  getCellCount = (): number => this.order.length
  getMaxServerSeq = (): number | null => this.maxServerSeq
  getProjectEpoch = (): number | null => this.projectEpoch
  setProjectEpoch(epoch: number | null): void {
    this.projectEpoch = epoch
  }
  setMaxServerSeq(seq: number | null): void {
    this.maxServerSeq = seq
    // A pending rebuild reads maxServerSeq itself; only a built snapshot needs patching.
    if (!this.derivedIndexesDirty && this.fileProgressSnapshot) {
      this.fileProgressSnapshot = { ...this.fileProgressSnapshot, revision: seq ?? 0 }
    }
  }
  getWriteSeq = (): number => this.writeSeq
  getFreshnessFloor = (cellId: string): number | undefined => this.freshnessFloors.get(cellId)

  getCellIds(): readonly string[] {
    return this.order.length === 0 ? EMPTY_CELL_IDS : this.order
  }

  /** AQU-1422: true while this cell is parked. Read off the SOURCE row. */
  isCellHidden = (cellId: string): boolean => this.hiddenCellIds.has(cellId)

  /** AQU-1422: how many of this file's cells are parked — the "N hidden"
   *  indicator. Counts every hidden cell, whether or not they are being
   *  revealed, because the indicator's job is to say what IS hidden. */
  getHiddenCount = (): number => this.hiddenCellIds.size

  /**
   * AQU-1422: install the parked set, bumping `listVersion` when it moved so
   * `useCellIds` re-reads the display list. Returns whether it changed.
   *
   * Called from both row-ingestion paths rather than derived lazily: the display
   * list is what changes, and its subscribers watch `listVersion`, which a hide
   * would otherwise never touch (the cell is still in `order`).
   */
  private setHiddenCellIds(next: ReadonlySet<string>): boolean {
    const prev = this.hiddenCellIds
    if (prev.size === next.size) {
      let same = true
      for (const id of next) {
        if (!prev.has(id)) { same = false; break }
      }
      if (same) return false
    }
    this.hiddenCellIds = next.size === 0 ? EMPTY_TAKES : next
    this.visibleOrderCache = null
    this.listVersion++
    return true
  }

  /** AQU-1422: rebuild the parked set from the current source rows. */
  private collectHiddenCellIds(): ReadonlySet<string> {
    let hidden: Set<string> | null = null
    for (const [cellId, row] of this.sourceById) {
      if (row.hidden === true) (hidden ??= new Set()).add(cellId)
    }
    return hidden ?? EMPTY_TAKES
  }

  /**
   * AQU-1422: `order` with parked cells dropped.
   *
   * Returns `this.order` ITSELF whenever nothing is filtered out — identity is
   * load-bearing. `useCellIds` hands the result to the editor as
   * `displayCellIds`, and `getNavigationIndex` reuses the store's own index only
   * when that array IS `this.order` (AQU-1104). A fresh array on every read
   * would make every navigation lookup miss, on every file, hidden or not.
   */
  private visibleOrder(): readonly string[] {
    if (this.hiddenCellIds.size === 0 || this.ctx.showHidden === true) return this.order
    const cached = this.visibleOrderCache
    if (cached && cached.listVersion === this.listVersion) return cached.ids
    const filtered = this.order.filter((id) => !this.hiddenCellIds.has(id))
    const ids = filtered.length === this.order.length ? this.order : filtered
    this.visibleOrderCache = { listVersion: this.listVersion, ids }
    return ids
  }

  getCellIdsForLens(orderedBy?: OrderedBy, mediaLayer = false): readonly string[] {
    // AQU-1422: ONE funnel, deliberately. The text table, the media lens and
    // (via displayCellIds) the chapter navigation counts all read this, so
    // dropping a parked cell here drops it from all three together.
    const order = this.visibleOrder()
    if (order.length === 0) return EMPTY_CELL_IDS
    if (orderedBy !== "time") return order
    this.work.cellsWalked += order.length
    const rows = order
      .map((id) => {
        const summary = this.getCellSummary(id)
        return summary ? {
          id,
          startTime: summary.startTime,
          endTime: summary.endTime,
          sequenceIndex: summary.sequenceIndex,
          medium: summary.medium,
        } : null
      })
      .filter((item): item is NonNullable<typeof item> => {
        if (!item) return false
        // AQU-646: the TEXT lens shows media sections too — their transcript
        // IS the translatable source text (an imported audio file's text view
        // was empty before this). The media lens stays media-only.
        return mediaLayer ? item.medium === "media" : true
      })
    return sortByLens(rows, "time").map((row) => row.id)
  }

  findIndexByCellId(cellId: string): number {
    return this.indexById.get(cellId) ?? -1
  }

  findIndexBySection(label: string): number {
    this.ensureDerivedIndexes()
    return this.findNavigationEntryBySection(label)?.firstIndex ?? -1
  }

  /** AQU-1244: the first cell ID of a section, for callers that must scroll by
   *  ID rather than by whole-file index. With "Split into milestones" on the
   *  editor only renders the current milestone's rows, so a whole-file index is
   *  out of range (dropped) or points at an unrelated row of the page already
   *  showing; the ID path turns to the milestone that contains the cell. */
  findCellIdBySection(label: string): string | null {
    this.ensureDerivedIndexes()
    return this.findNavigationEntryBySection(label)?.firstCellId ?? null
  }

  private findNavigationEntryBySection(label: string): CellNavigationEntry | undefined {
    const normalizedKey = legacySectionKey(label)
    return this.navIndex.find((item) => (
      item.key === label || item.label === label || item.key === normalizedKey
    ))
  }

  getSectionLabelForCellId(cellId: string | undefined | null): string {
    if (!cellId) return ""
    this.ensureDerivedIndexes()
    return this.sectionLabelById.get(cellId) ?? ""
  }

  getNavigationIndex(displayCellIds?: readonly string[]): readonly CellNavigationEntry[] {
    this.ensureDerivedIndexes()
    // AQU-1104: the text lens displays the store's own order (getCellIdsForLens
    // returns `this.order` itself), so the index built on every commit can be
    // reused instead of walking all rows again for the same id list.
    const navigation = displayCellIds && displayCellIds !== this.order
      ? this.buildNavigationIndex(displayCellIds).entries
      : this.navIndex
    return navigation.length === 0 ? EMPTY_NAVIGATION : navigation
  }

  getFileProgressSnapshot(): FileProgressResponse | null {
    this.ensureDerivedIndexes()
    return this.fileProgressSnapshot
  }

  // A sibling tab can show an outbox edit before its server echo arrives.
  // Keep the projected head separate so confirmation still requires that echo.
  getPendingTargetEventId(cellId: string, lane: string): string | null {
    const pending = this.pendingOverlay.get(cellId)
    return pending?.targetLang === lane ? pending.eventId ?? null : null
  }

  getPendingProgressEventIds(): readonly string[] {
    return this.pendingProgressEventIds
  }

  getFootnoteOffsets(cellId: string): { source: number; target: number; sourceLetter: number; targetLetter: number } {
    this.ensureDerivedIndexes()
    return this.footnoteOffsets.get(cellId) ?? { source: 0, target: 0, sourceLetter: 0, targetLetter: 0 }
  }

  getFileTargetFootnoteStyle(): FootnoteMarkerStyle | null {
    this.ensureDerivedIndexes()
    return this.fileTargetFootnoteStyle
  }

  getCellFootnotes(cellId: string): CellFootnoteDetails {
    const sourceText = this.sourceById.get(cellId)?.value ?? ""
    const targetText = this.targetById.get(cellId)?.value ?? ""
    if (!sourceText.includes("\\f") && !targetText.includes("\\f")) {
      this.footnoteCache.delete(cellId)
      return EMPTY_FOOTNOTE_DETAILS
    }
    const cached = this.footnoteCache.get(cellId)
    if (cached && cached.sourceText === sourceText && cached.targetText === targetText) {
      return cached.details
    }
    const sourceFootnotes = extractUsfmFootnotes(sourceText)
    const targetFootnotes = extractUsfmFootnotes(targetText)
    const details: CellFootnoteDetails = {
      sourceFootnotes,
      targetFootnotes,
      sourceCount: sourceFootnotes.length,
      targetCount: targetFootnotes.length,
      hasFootnotes: sourceFootnotes.length > 0 || targetFootnotes.length > 0,
    }
    this.footnoteCache.set(cellId, { sourceText, targetText, details })
    return details
  }

  getCellView(cellId: string): CellViewModel | null {
    if (!this.indexById.has(cellId)) return null
    const version = this.cellVersionById.get(cellId) ?? 0
    const cached = this.viewCache.get(cellId)
    if (cached && cached.version === version) return cached.view
    this.work.cellViewsBuilt++
    const source = this.sourceById.get(cellId)
    const target = this.targetById.get(cellId)
    const cell = buildCellData(
      cellId,
      source,
      target,
      this.ctx.fileId ?? "",
      this.ctx.username,
      this.ctx.requiredValidations,
      this.auditOf(cellId),
    )
    this.applyContentOverlays(cell)
    this.applyOwnTake(cell)
    // AQU-2432 (Sam, Nov 9): the room this line is given while it has no
    // recording, for the language being worked in. It is stored on the SOURCE
    // row, one key per language (lib/timeline/line-room), and stamped here —
    // the one place that knows the language — so the layout, the transport and
    // the exports read one field.
    const roomMs = lineRoomMsFromMetadata(source?.metadata, this.ctx.lane)
    if (roomMs !== undefined) cell.recordingsRoomMs = roomMs
    this.viewCache.set(cellId, { version, view: cell })
    return cell
  }

  /**
   * AQU-646: a line whose only target content is a recording.
   *
   * ONE place, deliberately. `deriveStatus` is left alone — it takes only
   * (text, validated) and is called from a dozen contexts, several of which
   * genuinely mean "has text" (few-shot corpora, terminology checks, batch
   * synthesis). Flipping it there would have quietly changed all of them.
   * Flipping the assembled VIEW instead carries the change to exactly the
   * things that ask "is this line done": the status bar, file progress,
   * validation status, the health cache key (status is part of it), and the
   * rule engine's empty-target short-circuit.
   *
   * `hasOwnTake` rides along so consumers that need the distinction — the
   * empty-target check, which must not fire on a deliberately silent line —
   * can see WHY the status is what it is.
   */
  private applyOwnTake(cell: CellData): void {
    // Media redesign slice 2: in a language that counts its recordings, the
    // line's PROGRESS status follows what the language delivers. `status`
    // itself stays the text's, for the dozen readers that mean text.
    const line = this.laneLineOf(cell.id, Boolean(cell.translated.trim()), cell.status === "validated")
    if (line) {
      cell.audioApproved = line.audioApproved
      cell.laneStatus = laneLineStatus(this.ctx.laneAudio?.delivers, line)
    }
    if (!this.ctx.ownTakeCellIds?.has(cell.id)) return
    // ONLY the flag, since 2026-09-22. This used to flip an empty line's
    // status to unvalidated/validated as well, so that a dub with no text
    // counted as translated in the status bar and file progress — the
    // workaround from before audio had its own validation. Sam's ruling now
    // that it does: a line with no text is not translated text, and its
    // progress lives on the audio bar. The flag stays, because navigation
    // ("next unfinished") and the empty-target rule still need to know a
    // silent line is deliberately silent.
    cell.hasOwnTake = true
  }

  getCellBacktranslationState(
    cellId: string,
    savedText = "",
    savedTargetEventId?: string | null,
  ): CellBacktranslationState | null {
    const target = this.targetById.get(cellId)
    const targetText = target?.value ?? ""
    if (!this.indexById.has(cellId)) return null
    return {
      cellId,
      targetText,
      targetEventId: target?.eventId ?? null,
      hasTargetText: targetText.trim().length > 0,
      savedText,
      hasSaved: savedText.trim().length > 0,
      stale: Boolean(savedText.trim() && savedTargetEventId && target?.eventId && savedTargetEventId !== target.eventId),
    }
  }

  getCellSummary(cellId: string): CellSummary | null {
    return this.summaryEntry(cellId)?.summary ?? null
  }

  private summaryEntry(cellId: string): { version: number; summary: CellSummary; textPair: CellTextPair } | null {
    const index = this.indexById.get(cellId)
    if (index == null) return null
    const version = this.cellVersionById.get(cellId) ?? 0
    const cached = this.summaryCache.get(cellId)
    if (cached && cached.version === version && cached.summary.index === index) return cached
    this.work.cellSummariesBuilt++
    const view = this.getCellView(cellId)
    if (!view) return null
    const summary: CellSummary = {
      id: view.id,
      fileId: view.fileId,
      index,
      cellLabel: view.cellLabel,
      original: view.original,
      translated: view.translated,
      originalHtml: view.originalHtml,
      translatedHtml: view.translatedHtml,
      context: view.context,
      group: view.group,
      section: view.section,
      globalReferences: view.globalReferences,
      type: view.type,
      status: view.status,
      validationStatus: view.validationStatus,
      activeValidators: view.activeValidators,
      validated: view.status === "validated",
      endorsementCount: view.endorsementCount,
      sourceEventId: view.sourceEventId,
      targetEventId: view.targetEventId,
      // Batch validate votes from summaries, so it must know the unsent edit too.
      pendingTargetEventId: view.pendingTargetEventId,
      targetSourceEventId: view.targetSourceEventId,
      aiDrafted: view.aiDrafted,
      aiDraft: view.aiDraft,
      lastEditAt: view.lastEditAt,
      lastEditor: view.lastEditor,
      startTime: view.startTime,
      endTime: view.endTime,
      sequenceIndex: view.sequenceIndex,
      medium: view.medium,
      transcription: view.transcription,
      selectedGeneratedVoiceAudioId: view.selectedGeneratedVoiceAudioId,
      hasOwnTake: view.hasOwnTake,
      audioApproved: view.audioApproved,
      laneStatus: view.laneStatus,
      // AQU-1424: so the surfaces that read SUMMARIES rather than rows — the
      // chapter health builder's `isExcluded`, and batch drafting's target list —
      // can apply the same predicate without reaching back into the store's rows.
      hidden: view.hidden,
      paragraphStart: view.paragraphStart,
      ...summaryCastName(view.metadata),
      ...summaryMsgctxt(view.metadata),
    }
    const entry = {
      version,
      summary,
      textPair: {
        cellId,
        fileId: summary.fileId,
        sourceText: summary.original,
        targetText: summary.translated,
        validated: summary.validated,
        index,
      },
    }
    this.summaryCache.set(cellId, entry)
    return entry
  }

  /**
   * AQU-1767 phase 2: a source row's place in the anchor chain and its head —
   * what undoing a removal needs to point the next row back at the restored one
   * (only if nobody has moved it since). Null when there is no source row.
   */
  getSourceChainInfo(cellId: string): { anchorCellId: string | null; eventId: string } | null {
    const source = this.sourceById.get(cellId)
    return source ? { anchorCellId: source.anchorCellId ?? null, eventId: source.eventId } : null
  }

  /**
   * AQU-646: everything removing a line needs — its own source-side chain head,
   * the cell it is anchored to, and the row anchored TO it, whose anchor has to
   * be re-pointed or `walkAnchorChain` appends it at the tail of the file and a
   * delete silently reorders the document.
   *
   * Reads `sourceById` because `CellData` carries neither field.
   */
  getRemovalPlan(cellId: string): {
    /** Empty for a source-less row: there is no source event to chain onto. */
    eventId: string
    anchorCellId: string | null
    successor: { cellId: string; eventId: string } | null
    /** The target-side rows to take with it, per language lane. */
    targetLangs: string[]
    /**
     * AQU-1068: this row has TARGET rows but no source. The caller must emit
     * the per-lane target deletes and nothing else — no source delete, no
     * re-anchor.
     */
    sourceless: boolean
  } | null {
    const source = this.sourceById.get(cellId)
    if (!source) {
      // A GHOST: a translation whose cell was removed while the draft was in
      // flight. The server projects a target row for it and the read route
      // hands it back with no source, so it lands at the tail of the file
      // (see `joinSourceAndTarget`) and used to be unremovable — this branch
      // returning null was the "no way to recover from it" in Matthew's
      // report. There is no chain to mend: nothing can anchor to a cell with
      // no source row.
      const langs = this.laneTargetLangsFor(cellId)
      if (langs.length === 0) return null
      return { eventId: "", anchorCellId: null, successor: null, targetLangs: langs, sourceless: true }
    }
    // AQU-1068: NOT YET CONFIRMED, so not yet removable.
    //
    // An optimistically inserted row has no event id — the outbox has not been
    // flushed. Removing it anyway sends a delete whose parent is the empty
    // string, and worse, a `source.cell.reorder` on the sibling carrying the
    // SAME parent the insert's own reorder already claimed. AD-2 is
    // first-child-wins, so the second is dead-lettered and the sibling is left
    // anchored on the server to a cell that no longer exists — the chain
    // corruption the re-point exists to prevent, arrived at from the other
    // side. Offline it is not even a race: both batches flush together and the
    // later reorder loses every time.
    //
    // The caller reports this rather than failing silently; the window closes
    // as soon as the insert's flush lands.
    if (!source.eventId) return null
    let successor: { cellId: string; eventId: string } | null = null
    for (const [id, row] of this.sourceById) {
      if (row.anchorCellId === cellId) {
        successor = { cellId: id, eventId: row.eventId }
        break
      }
    }
    return {
      eventId: source.eventId,
      anchorCellId: source.anchorCellId,
      successor,
      targetLangs: this.laneTargetLangsFor(cellId),
      sourceless: false,
    }
  }

  /** Every lane holding a target row for this cell, active lane first. */
  private laneTargetLangsFor(cellId: string): string[] {
    const targetLangs: string[] = []
    const own = this.targetById.get(cellId)
    if (own) targetLangs.push(own.targetLang ?? "")
    for (const row of this.otherLaneTargetRows) {
      if (row.cellId === cellId) targetLangs.push(row.targetLang ?? "")
    }
    return targetLangs
  }

  /**
   * AQU-1068: everything INSERTING a cell next to another one needs, for a file
   * with no clock to consult.
   *
   * The timed insert (handleAddLine) picks its neighbours by TIME, because on a
   * subtitle file the clock is what the user is looking at. An ordinary text
   * file has no clock, so the anchor chain IS the order, and this reads it
   * directly.
   *
   * Returns the anchor the NEW cell takes, the row that must be re-pointed at
   * it (its former occupant), and both neighbouring sequence indices so the
   * caller can mint one between them.
   *
   *  - "below": the new cell anchors to `cellId`; whatever was anchored to
   *    `cellId` re-anchors to the new cell.
   *  - "above": the new cell takes `cellId`'s own anchor; `cellId` itself
   *    re-anchors to the new cell. When `cellId` is the chain head that anchor
   *    is null, and the new cell becomes the head — which is exactly why the
   *    re-point is not optional: two rows claiming a null anchor is the bug
   *    getChainHeadCellId documents.
   */
  getInsertPlan(cellId: string, position: "above" | "below"): {
    anchorCellId: string | null
    /** The row whose anchor must be re-pointed at the new cell. */
    reanchor: { cellId: string; eventId: string } | null
    sequenceBefore: number | undefined
    sequenceAfter: number | undefined
  } | null {
    const target = this.sourceById.get(cellId)
    if (!target) return null

    const index = this.order.indexOf(cellId)
    if (index < 0) return null
    const prevId = index > 0 ? this.order[index - 1] : null
    const nextId = index + 1 < this.order.length ? this.order[index + 1] : null
    const seq = (id: string | null) =>
      id == null ? undefined : this.getCellView(id)?.sequenceIndex

    if (position === "below") {
      let successor: { cellId: string; eventId: string } | null = null
      for (const [id, row] of this.sourceById) {
        if (row.anchorCellId === cellId) {
          successor = { cellId: id, eventId: row.eventId }
          break
        }
      }
      return {
        anchorCellId: cellId,
        reanchor: successor,
        sequenceBefore: seq(cellId),
        sequenceAfter: seq(nextId),
      }
    }

    return {
      anchorCellId: target.anchorCellId,
      reanchor: { cellId, eventId: target.eventId },
      sequenceBefore: seq(prevId),
      sequenceAfter: seq(cellId),
    }
  }

  /**
   * The row that starts the file's anchor chain — the one with no cell before
   * it. AQU-646 round 8: inserting a line BEFORE the first cue would otherwise
   * give the file two of these, and walkAnchorChain buckets both under the same
   * null key and breaks the tie by event id. A fresh uuidv7 always sorts last,
   * so the whole original chain got emitted first and the new line landed at the
   * TAIL of store order while display order correctly put it first — the two
   * diverging as far as they possibly can, on a file with a thousand rows.
   *
   * The caller re-points the old head onto the new line, so the invariant holds:
   * exactly one source row has a null anchor.
   *
   * Walks `order` rather than the map so the answer is the FIRST such row in the
   * order the store already resolved, not whichever the map happens to yield.
   */
  getChainHeadCellId(): { cellId: string; eventId: string } | null {
    for (const id of this.order) {
      const row = this.sourceById.get(id)
      if (row && row.anchorCellId == null) return { cellId: id, eventId: row.eventId }
    }
    return null
  }

  getCommitHandle(cellId: string): CellCommitHandle | null {
    if (!this.ctx.projectId || !this.ctx.fileId) return null
    const source = this.sourceById.get(cellId)
    const target = this.targetById.get(cellId)
    if (!source && !target) return null
    return {
      projectId: this.ctx.projectId,
      fileId: this.ctx.fileId,
      cellId,
      parentId: target?.eventId || source?.eventId || null,
      sourceEventId: source?.eventId ?? null,
    }
  }

  getRange(start: number, end: number): CellViewModel[] {
    return this.order
      .slice(Math.max(0, start), Math.max(0, end))
      .map((id) => this.getCellView(id))
      .filter((cell): cell is CellViewModel => cell !== null)
  }

  getCellsByIds(ids: Iterable<string>): CellViewModel[] {
    const out: CellViewModel[] = []
    for (const id of ids) {
      const cell = this.getCellView(id)
      if (cell) out.push(cell)
    }
    return out
  }

  getAllCellViews(): CellViewModel[] {
    // Many workspace consumers read the same version. Resolve its cells once,
    // but retain the public API's fresh array so sorting/splicing a caller's
    // result cannot corrupt subsequent readers.
    if (this.allViewsCache === null) {
      this.work.cellsWalked += this.order.length
      this.allViewsCache = this.getCellsByIds(this.order)
    }
    return this.allViewsCache.slice()
  }

  getAllSummaries(): readonly CellSummary[] {
    this.ensureDerivedCache()
    return this.derivedCache.summaries.length === 0 ? EMPTY_SUMMARIES : this.derivedCache.summaries
  }

  getTextPairs(): readonly CellTextPair[] {
    this.ensureDerivedCache()
    return this.derivedCache.textPairs.length === 0 ? EMPTY_TEXT_PAIRS : this.derivedCache.textPairs
  }

  replaceRows(rows: CellRow[], opts: { maxServerSeq?: number | null; changedCellIds?: Iterable<string>; full?: boolean } = {}): void {
    const changedIds = opts.full ? new Set<string>(this.order) : new Set(opts.changedCellIds ?? [])
    const sourceById = new Map<string, CellRow>()
    const targetById = new Map<string, CellRow>()
    const sourceOrder: string[] = []
    const targetOrder: string[] = []
    const otherLaneTargetRows: CellRow[] = []
    const lane = this.ctx.lane ?? ""

    for (const row of rows) {
      if (row.side === "source") {
        if (!sourceById.has(row.cellId)) sourceOrder.push(row.cellId)
        sourceById.set(row.cellId, row)
      } else {
        // AQU-538: only the active lane's target participates in the paired
        // view; other-lane rows are retained (toRows) but never keyed/rendered.
        if (laneOf(row) !== lane) {
          otherLaneTargetRows.push(row)
          continue
        }
        if (!targetById.has(row.cellId)) targetOrder.push(row.cellId)
        targetById.set(row.cellId, row)
      }
    }

    // A repeated delta may arrive after the targeted acknowledgement already
    // installed those rows. Reuse indexes only for an identical visible
    // projection. Full loads/context changes retain their forced rebuild.
    let indexesUnchanged = !opts.full
      && sourceById.size === this.sourceById.size
      && targetById.size === this.targetById.size
    let comparisons = 0
    const sameRow = (before: CellRow | undefined, after: CellRow | undefined): boolean => {
      if (before === after) return true
      // Bound comparison work for callers supplying a complete fresh clone.
      // Beyond this, conservatively rebuild rather than deep-compare a Bible.
      return ++comparisons <= 64 && sameJsonData(before, after)
    }

    // A delta names every cell an event touched since the watermark, so after
    // a tab return it re-delivers the cells this tab already committed and
    // installed from their acknowledgements, as new objects with the same
    // data. Keep the objects the store holds, so the identity test below sees
    // no change, and do not bump or emit those cells: re-rendering their rows
    // would draw the same thing again. A cell stays changed when it came or
    // went, or when one of its rows in another lane is new.
    if (!opts.full && changedIds.size > 0) {
      const heldOtherLane = new Set(this.otherLaneTargetRows)
      const otherLaneMoved = new Set<string>()
      for (const row of otherLaneTargetRows) {
        if (changedIds.has(row.cellId) && !heldOtherLane.has(row)) otherLaneMoved.add(row.cellId)
      }
      const keepHeld = (held: Map<string, CellRow>, next: Map<string, CellRow>, id: string): boolean => {
        const before = held.get(id)
        const after = next.get(id)
        if (before === after) return true
        if (!before || !after || !sameRow(before, after)) return false
        next.set(id, before)
        return true
      }
      for (const id of changedIds) {
        if (otherLaneMoved.has(id)) continue
        if (!this.sourceById.has(id) && !this.targetById.has(id)) continue
        const sourceHeld = keepHeld(this.sourceById, sourceById, id)
        const targetHeld = keepHeld(this.targetById, targetById, id)
        if (sourceHeld && targetHeld) changedIds.delete(id)
      }
    }

    // AQU-1104: bump only the cells whose rows changed. This used to mark
    // every row as changed, so a delta refresh after each commit bumped all
    // 30k cells of a whole-Bible file, re-rendered every subscribed row, and
    // invalidated every cached view. The delta merge (mergeCellsDelta) keeps
    // the same row object for a cell it did not touch, so identity is the
    // test; a caller that rebuilds every row object still bumps every cell,
    // which is the conservative side of the version/data invariant.
    for (const id of sourceById.keys()) {
      if (this.sourceById.get(id) !== sourceById.get(id) || this.targetById.get(id) !== targetById.get(id)) {
        changedIds.add(id)
        if (indexesUnchanged) indexesUnchanged = sameRow(this.sourceById.get(id), sourceById.get(id))
          && sameRow(this.targetById.get(id), targetById.get(id))
      }
    }
    for (const id of targetById.keys()) {
      if (!sourceById.has(id) && this.targetById.get(id) !== targetById.get(id)) {
        changedIds.add(id)
        if (indexesUnchanged) indexesUnchanged = sameRow(this.targetById.get(id), targetById.get(id))
      }
    }

    const seen = new Set(sourceOrder)
    const order = [...sourceOrder]
    for (const id of targetOrder) {
      if (!seen.has(id)) order.push(id)
    }

    const orderChanged = !sameStringArray(order, this.order)
    if (orderChanged) {
      for (const id of this.order) changedIds.add(id)
      for (const id of order) changedIds.add(id)
      this.listVersion++
    }

    // AQU-1104: keep the array identity when the sequence is unchanged.
    // useCellIds hands `this.order` to the editor as displayCellIds and only
    // re-reads it on listVersion; a fresh array here made every
    // getNavigationIndex(displayCellIds) call miss the store's own index.
    this.order = orderChanged ? order : this.order
    // AQU-1442: every row install goes through here (full load, cached load and
    // delta merge alike), and `doFetch` has already pointed `ctx` at the file it
    // fetched, so this is the provenance of the rows now in `order`.
    this.rowsFileId = this.ctx.fileId
    this.sourceOrder = sourceOrder
    this.targetOrder = targetOrder
    this.sourceById = sourceById
    this.targetById = targetById
    this.otherLaneTargetRows = otherLaneTargetRows
    this.indexById = new Map(order.map((id, index) => [id, index]))
    // AQU-1422: after sourceById is installed, so the parked set is rebuilt from
    // the rows this load actually landed. Bumps listVersion itself when it moved
    // — a delta that only flips `hidden` changes no order and no membership.
    this.setHiddenCellIds(this.collectHiddenCellIds())
    const liveIds = new Set(order)
    for (const id of this.footnoteCache.keys()) {
      if (!liveIds.has(id)) this.footnoteCache.delete(id)
    }
    for (const id of this.viewCache.keys()) {
      if (!liveIds.has(id)) this.viewCache.delete(id)
    }
    for (const id of this.summaryCache.keys()) {
      if (!liveIds.has(id)) this.summaryCache.delete(id)
    }
    if (opts.maxServerSeq !== undefined) this.maxServerSeq = opts.maxServerSeq
    if (indexesUnchanged && !orderChanged) {
      this.invalidateDerivedViews()
      // The projection can be identical while its event watermark advances.
      if (this.fileProgressSnapshot && this.fileProgressSnapshot.revision !== (this.maxServerSeq ?? 0)) {
        this.fileProgressSnapshot = { ...this.fileProgressSnapshot, revision: this.maxServerSeq ?? 0 }
      }
    } else this.rebuildDerivedIndexes()
    this.bumpCells(changedIds)
    this.fileVersion++
    this.emit(changedIds)
  }

  replaceChangedRows(changedCellIds: string[], rows: CellRow[], maxServerSeq?: number): void {
    // AQU-1068: a delta names every cell an event touched and carries those
    // cells' CURRENT rows, so a changed id with no row is the server telling us
    // the cell is gone — the only signal a collaborator's removal ever gives
    // this client. Recorded before the merge, which drops the rows and takes
    // the evidence with it.
    if (changedCellIds.length > 0) {
      const present = new Set(rows.map((row) => row.cellId))
      for (const cellId of changedCellIds) {
        if (!present.has(cellId)) this.removedCellIds.add(cellId)
      }
    }
    const merged = mergeCellsDelta(this.toRows(), changedCellIds, rows)
    this.replaceRows(merged, { changedCellIds, maxServerSeq })
  }

  /**
   * AQU-1068: has this cell left the file, as opposed to never having been in
   * this store? See `removedCellIds`. A write that finds its cell missing asks
   * this before deciding whether to drop itself.
   */
  wasRemoved(cellId: string): boolean {
    return this.removedCellIds.has(cellId)
  }

  /** AQU-2503: the cells `wasRemoved` answers for, as they are now. */
  getRemovedCellIds(): readonly string[] {
    return [...this.removedCellIds]
  }

  /**
   * AQU-1767 phase 2: a removal was undone (`source.cell.restore`), so the
   * cell is back in the file. Forget that it left — or writes made to it from
   * now on would drop themselves as writes to a removed cell — and lift its
   * freshness floor so the confirming read can bring its rows in.
   */
  markRestored(cellId: string): void {
    this.removedCellIds.delete(cellId)
    this.freshnessFloors.delete(cellId)
  }

  toRows(): CellRow[] {
    const rows: CellRow[] = []
    for (const id of this.sourceOrder) {
      const row = this.sourceById.get(id)
      if (row) rows.push(row)
    }
    for (const id of this.targetOrder) {
      const row = this.targetById.get(id)
      if (row) rows.push(row)
    }
    // AQU-538: keep non-active-lane target rows so the cache + delta merges
    // stay lane-complete. Empty for N=1, so byte-identical there.
    for (const row of this.otherLaneTargetRows) rows.push(row)
    return rows
  }

  clearConfirmedShadows(serverRows: CellRow[], fetchStartSeq: number): void {
    if (this.optimisticEdits.size === 0) return
    const changed = new Set<string>()
    let progressUnchanged = true
    const activeLane = this.ctx.lane ?? ""
    for (const row of serverRows) {
      if (row.side !== "target") continue
      const key = targetOverlayKey(row.cellId, laneOf(row))
      const shadow = this.optimisticEdits.get(key)
      if (shadow && shadow.seq <= fetchStartSeq && (row.value ?? "") === shadow.value) {
        if (laneOf(row) === activeLane) {
          // Confirmation can arrive before the fetched row is installed. Read
          // the remaining local layers, not the incoming server value.
          const pending = this.pendingOverlay.get(row.cellId)
          const remainingValue = (pending?.targetLang === activeLane ? pending.value : undefined)
            ?? this.targetById.get(row.cellId)?.value ?? ""
          if (Boolean(shadow.value.trim()) !== Boolean(remainingValue.trim())) progressUnchanged = false
        }
        this.optimisticEdits.delete(key)
        changed.add(row.cellId)
      }
    }
    if (changed.size > 0) {
      this.bumpCells(changed)
      this.fileVersion++
      if (progressUnchanged) this.invalidateDerivedViews()
      else this.rebuildDerivedIndexes()
      this.emit(changed)
    }
  }

  mergeProtectedRows(buffer: CellRow[], fetchStartSeq: number): { rows: CellRow[]; discardedCellIds: Set<string> } {
    const protectedIds = new Set<string>()
    for (const [id, seq] of this.freshnessFloors) if (seq > fetchStartSeq) protectedIds.add(id)
    for (const shadow of this.optimisticEdits.values()) protectedIds.add(shadow.cellId)
    const discardedCellIds = new Set<string>()
    if (protectedIds.size === 0) return { rows: buffer, discardedCellIds }

    // A target row is identified by cell AND lane. Collapsing every target
    // for a cell onto `${cellId}|target` makes a protected concurrent delta
    // keep whichever lane happened to be visited last and silently discard
    // its siblings. The selector can then say `es` while the Spanish target
    // is gone from the in-memory row set even though it projected correctly.
    const protectedRowKey = (row: CellRow): string => (
      row.side === "target"
        ? `${row.cellId}|target|${laneOf(row)}`
        : `${row.cellId}|source`
    )
    const keep = new Map<string, CellRow>()
    for (const row of this.toRows()) {
      if (protectedIds.has(row.cellId)) keep.set(protectedRowKey(row), row)
    }

    const out: CellRow[] = []
    for (const row of buffer) {
      if (!protectedIds.has(row.cellId)) {
        out.push(row)
        continue
      }
      discardedCellIds.add(row.cellId)
      const key = protectedRowKey(row)
      const current = keep.get(key)
      if (current) {
        out.push(current)
        keep.delete(key)
      }
    }
    // AQU-1068: anything still in `keep` is protected but ABSENT from the
    // server's buffer, and pushing it here puts it at the TAIL. For a value
    // edit that was always harmless — the row already had a place in the
    // buffer's order. An optimistically INSERTED row is the first kind that is
    // protected and genuinely absent (a full stream taken before the insert
    // landed cannot contain it), so a just-added line would teleport to the
    // bottom of a sequence-ordered file and stay there until something
    // unrelated refetched. Re-walking the chain puts it back where its anchor
    // says, which is what the delta path effectively already does.
    const appended = keep.size > 0
    for (const row of keep.values()) out.push(row)
    if (!appended) return { rows: out, discardedCellIds }
    const sources: CellRow[] = []
    const rest: CellRow[] = []
    for (const row of out) (row.side === "source" ? sources : rest).push(row)
    return { rows: [...walkAnchorChain(sources), ...rest], discardedCellIds }
  }

  setPendingState(
    next: Map<string, PendingOverlay>,
    nextProgressEventIds: readonly string[],
  ): void {
    const activeLane = this.ctx.lane ?? ""
    const normalized = new Map<string, PendingOverlay>()
    for (const [cellId, overlay] of next) {
      normalized.set(cellId, {
        ...overlay,
        targetLang: overlay.targetLang ?? activeLane,
      })
    }
    const changed = symmetricChangedKeys(
      this.pendingOverlay,
      normalized,
      (a, b) => a.value === b.value
        && a.valueHtml === b.valueHtml
        && a.eventId === b.eventId
        && a.aiDrafted === b.aiDrafted
        && a.aiDraft?.generatedAt === b.aiDraft?.generatedAt
        && a.targetLang === b.targetLang,
    )
    const uniqueProgress = [...new Set(nextProgressEventIds)]
    const progressChanged = uniqueProgress.length !== this.pendingProgressEventIds.length
      || uniqueProgress.some((eventId, index) => (
        eventId !== this.pendingProgressEventIds[index]
      ))
    if (changed.size === 0 && !progressChanged) return
    const progressUnchanged = [...changed].every(cellId => {
      const optimistic = this.optimisticEdits.get(targetOverlayKey(cellId, activeLane))?.value
      const target = this.targetById.get(cellId)?.value ?? ""
      const valueWith = (overlays: Map<string, PendingOverlay>) => {
        const pending = overlays.get(cellId)
        return optimistic ?? (pending?.targetLang === activeLane ? pending.value : undefined) ?? target
      }
      return Boolean(valueWith(this.pendingOverlay).trim()) === Boolean(valueWith(normalized).trim())
    })
    this.pendingOverlay = normalized
    this.pendingProgressEventIds = uniqueProgress
    if (changed.size > 0) {
      this.bumpCells(changed)
      if (progressUnchanged) this.invalidateDerivedViews()
      else this.rebuildDerivedIndexes()
    }
    // Whole-file selectors read getAllVersion(). Any derived overlay change
    // must advance that snapshot too, even when the progress-id set happens
    // to stay equal. One combined update still means one version bump.
    this.fileVersion++
    if (changed.size > 0) this.emit(changed)
    else this.emitAll()
  }

  setPendingOverlay(next: Map<string, PendingOverlay>): void {
    this.setPendingState(next, this.pendingProgressEventIds)
  }

  setPendingProgressEventIds(next: readonly string[]): void {
    this.setPendingState(this.pendingOverlay, next)
  }

  clearOptimisticIfValue(cellId: string, value: string): boolean {
    const key = targetOverlayKey(cellId, this.ctx.lane ?? "")
    const shadow = this.optimisticEdits.get(key)
    if (!shadow || shadow.value !== value) return false
    this.optimisticEdits.delete(key)
    this.bumpCells([cellId])
    this.rebuildDerivedIndexes()
    this.emit([cellId])
    return true
  }

  /**
   * Drop a cell's optimistic shadow regardless of its value. Used when the
   * server reports the shadow's commit as a stale sibling (I2: stale is a
   * rejection): the losing text must stop protecting the row so the winner's
   * projection can land on the next revalidate. `lane` undefined clears the
   * cell's shadow in every lane (the stale entry carries no lane).
   */
  clearOptimisticForCell(cellId: string, lane?: string): boolean {
    const keys: string[] = []
    if (lane !== undefined) {
      if (this.optimisticEdits.has(targetOverlayKey(cellId, lane))) keys.push(targetOverlayKey(cellId, lane))
    } else {
      for (const [key, shadow] of this.optimisticEdits) if (shadow.cellId === cellId) keys.push(key)
    }
    if (keys.length === 0) return false
    for (const key of keys) this.optimisticEdits.delete(key)
    this.bumpCells([cellId])
    this.rebuildDerivedIndexes()
    this.emit([cellId])
    return true
  }

  hasOptimisticEdits(): boolean {
    return this.optimisticEdits.size > 0
  }

  /**
   * AQU-1571: who the line belongs to once an optimistic edit to `value`
   * lands. The viewer, when the text changes from what the server last
   * confirmed or a commit of theirs is already queued for this lane; the
   * confirmed editor otherwise. The second case is the revert a failed
   * enqueue writes back: it must not leave the viewer named as the editor of
   * a line they never changed, or "Allow self-validation" off would block
   * their vote on somebody else's work.
   */
  private optimisticAuthorship(
    cellId: string,
    lane: string,
    value: string,
    existing: CellRow | undefined,
  ): Pick<OptimisticEdit, "lastEditor" | "baseValue" | "baseEditor"> {
    const prior = this.optimisticEdits.get(targetOverlayKey(cellId, lane))
    const baseValue = prior ? prior.baseValue : existing?.value ?? ""
    const baseEditor = prior ? prior.baseEditor : existing?.lastEditor ?? null
    const pending = this.pendingOverlay.get(cellId)
    const queued = pending !== undefined && (pending.targetLang ?? "") === lane
    const lastEditor = value !== baseValue || queued ? this.ctx.username : baseEditor
    return { lastEditor, baseValue, baseEditor }
  }

  applyOptimisticTargetEdit(cellId: string, patch: PendingOverlay): void {
    const existing = this.targetById.get(cellId)
    const lane = this.ctx.lane ?? ""
    const pending = this.pendingOverlay.get(cellId)
    const previousValue = this.optimisticEdits.get(targetOverlayKey(cellId, lane))?.value
      ?? (pending?.targetLang === lane ? pending.value : undefined)
      ?? existing?.value ?? ""
    // Existing paired rows retain structure/validation. Their indexes depend
    // only on filled status and numbered/lettered-footnote counts, not draft wording.
    const indexesUnchanged = existing && this.sourceById.has(cellId)
      && Boolean(previousValue.trim()) === Boolean(patch.value.trim())
      && countNumericFootnotes(existing.value) === countNumericFootnotes(patch.value)
      && countLetteredFootnotes(existing.value) === countLetteredFootnotes(patch.value)
    const canUpdateProgress = !this.derivedIndexesDirty && this.indexById.has(cellId)
      && this.sourceById.has(cellId)
      && countNumericFootnotes(existing?.value ?? "") === countNumericFootnotes(patch.value)
      && countLetteredFootnotes(existing?.value ?? "") === countLetteredFootnotes(patch.value)
    const seq = ++this.writeSeq
    const targetLang = this.ctx.lane ?? ""
    const authorship = this.optimisticAuthorship(cellId, targetLang, patch.value, existing)
    this.optimisticEdits.set(targetOverlayKey(cellId, targetLang), {
      ...patch,
      cellId,
      targetLang,
      seq,
      ...authorship,
    })
    this.freshnessFloors.set(cellId, seq)

    if (existing) {
      this.targetById.set(cellId, {
        ...existing,
        value: patch.value,
        valueHtml: patch.valueHtml ?? null,
        aiDrafted: patch.aiDrafted ?? false,
        aiDraft: patch.aiDrafted ? patch.aiDraft : undefined,
        // AQU-1571: on the row too, so the line stays the viewer's in the
        // window after the server confirms (the overlay is dropped) and
        // before the refetched row, which says the same, is installed.
        lastEditor: authorship.lastEditor,
      })
    } else {
      const source = this.sourceById.get(cellId)
      // No source row (mid-refetch/reset window): the shadow written above is
      // still live data that getCellView overlays, so fall through to the
      // bump + emit below — an early return here left the write invisible to
      // the subscribed row (stale until remount) while the footer moved on.
      if (!source) {
        this.rebuildDerivedIndexes()
        this.bumpCells([cellId])
        this.fileVersion++
        this.emit([cellId])
        return
      }
      this.targetById.set(cellId, {
        ...source,
        side: "target",
        targetLang,
        value: patch.value,
        valueHtml: patch.valueHtml ?? null,
        eventId: "",
        sourceEventId: source.eventId,
        lastEditor: this.ctx.username,
        lastEditAt: Date.now(),
        validated: false,
        aiDrafted: patch.aiDrafted ?? false,
        aiDraft: patch.aiDrafted ? patch.aiDraft : undefined,
        wordCount: patch.value.trim() ? patch.value.trim().split(/\s+/).length : 0,
      })
      if (!this.targetOrder.includes(cellId)) this.targetOrder.push(cellId)
      if (!this.indexById.has(cellId)) {
        this.indexById.set(cellId, this.order.length)
        this.order.push(cellId)
        this.listVersion++
      }
    }

    const target = this.targetById.get(cellId)
    const threshold = Math.min(15, Math.max(1, this.ctx.requiredValidations))
    const audit = this.auditOf(cellId)
    const beforeValidation = validationContribution(audit, existing, threshold)
    const afterValidation = validationContribution(audit, target, threshold)
    const validationUnchanged = beforeValidation.endorsements === afterValidation.endorsements
      && beforeValidation.validated === afterValidation.validated
      && Boolean(existing?.validated) === Boolean(target?.validated)
    const progressUpdated = canUpdateProgress && validationUnchanged
      && this.updateTargetFilledProgress(cellId, Boolean(previousValue.trim()), Boolean(patch.value.trim()))
    if (indexesUnchanged || progressUpdated) this.invalidateDerivedViews()
    else this.rebuildDerivedIndexes()
    this.bumpCells([cellId])
    this.fileVersion++
    this.emit([cellId])
  }

  /**
   * AQU-1068: a cell someone just added, visible on the SAME TICK.
   *
   * Insert used to wait on a flush round-trip plus a confirming read before the
   * row existed at all. On a whole Bible that read is cheap on the wire (the
   * delta carries two or three cells) but expensive here: an insert changes
   * `order`, and `replaceRows` then treats EVERY cell in the file as changed —
   * 31k version bumps and a full derived-index rebuild — so the click sat there
   * for seconds. Applying the insert locally first makes it instant, and the
   * confirming read becomes a correction nobody waits for.
   *
   * The freshness floor is what keeps this safe: it marks the new cell and the
   * re-anchored sibling as newer than any fetch already in flight, so a delta
   * that started before this write cannot resurrect the old order. Same
   * mechanism the target-edit path has used since round 7.
   *
   * ROLLBACK IS THE CALLER'S JOB. A floor protects a row indefinitely, so an
   * insert the server refuses would otherwise leave a phantom that no refetch
   * can clear — `ProjectWorkspace` undoes it on a rejected flush.
   */
  applyOptimisticSourceInsert(row: {
    cellId: string
    anchorCellId: string | null
    /** The row whose anchor now points at the new cell, if there was one. */
    reanchorCellId?: string | null
    sequenceIndex?: number
    value?: string
    startMs?: number
    endMs?: number
    metadata?: Record<string, unknown> | null
  }): void {
    if (this.sourceById.has(row.cellId)) return
    const seq = ++this.writeSeq
    const now = Date.now()
    this.sourceById.set(row.cellId, {
      cellId: row.cellId,
      side: "source",
      targetLang: "",
      value: row.value ?? "",
      valueHtml: null,
      type: null,
      canonicalRef: null,
      anchorCellId: row.anchorCellId,
      // No event id yet — the outbox has not been flushed. `getRemovalPlan`
      // reads this to build a delete's parent, so taking the line straight back
      // before the flush lands is refused rather than sent with a bad parent.
      eventId: "",
      sourceEventId: null,
      lastEditor: this.ctx.username,
      lastEditAt: now,
      validated: false,
      wordCount: 0,
      endorsementCount: 0,
      ...(row.sequenceIndex != null ? { sequenceIndex: row.sequenceIndex } : {}),
      ...(row.startMs != null ? { startMs: row.startMs } : {}),
      ...(row.endMs != null ? { endMs: row.endMs } : {}),
      ...(row.metadata != null ? { metadata: row.metadata } : {}),
    } as CellRow)
    this.freshnessFloors.set(row.cellId, seq)

    // The sibling that used to sit where the new cell now does.
    if (row.reanchorCellId) {
      const sibling = this.sourceById.get(row.reanchorCellId)
      if (sibling) {
        this.sourceById.set(row.reanchorCellId, { ...sibling, anchorCellId: row.cellId })
        this.freshnessFloors.set(row.reanchorCellId, ++this.writeSeq)
      }
    }

    // Position: directly after its anchor, or at the head when it has none.
    // Splicing rather than pushing is the whole point — appending would put the
    // row at the bottom of the file until the confirming read re-walked the
    // chain, which is exactly the drift the anchor re-point exists to prevent.
    const at = row.anchorCellId ? this.sourceOrder.indexOf(row.anchorCellId) : -1
    const insertAt = at >= 0 ? at + 1 : 0
    this.sourceOrder.splice(insertAt, 0, row.cellId)
    const orderAt = row.anchorCellId ? this.order.indexOf(row.anchorCellId) : -1
    this.order.splice(orderAt >= 0 ? orderAt + 1 : 0, 0, row.cellId)
    this.indexById = new Map(this.order.map((id, index) => [id, index]))
    this.listVersion++
    // AQU-1422: an id can be re-used — a removal rolled back, or a re-insert at
    // the same cell id — so the parked set is re-derived from the rows rather
    // than carried. A retained entry would filter the NEW row out of the display
    // list, and nothing on screen would explain why.
    this.setHiddenCellIds(this.collectHiddenCellIds())

    this.rebuildDerivedIndexes()
    this.bumpCells(row.reanchorCellId ? [row.cellId, row.reanchorCellId] : [row.cellId])
    this.fileVersion++
    this.emit(row.reanchorCellId ? [row.cellId, row.reanchorCellId] : [row.cellId])
  }

  /**
   * ...and the same for taking one out. Drops the source row and every lane's
   * target row, re-points the successor onto the removed cell's own anchor, and
   * floors both so an in-flight delta cannot bring the row back.
   *
   * Returns what it removed, so the caller can restore it if the server refuses.
   *
   * AQU-1068: `source` is optional because a GHOST row — target rows whose
   * source was deleted while a draft was in flight — is exactly a row a user
   * needs to be able to take out. Refusing here (as this did) is what left
   * Matthew's stranded translation on screen with no way to remove it.
   */
  applyOptimisticSourceRemove(cellId: string): {
    source: CellRow | undefined
    target: CellRow | undefined
    otherLanes: CellRow[]
    orderIndex: number
    successorCellId: string | null
  } | null {
    const source = this.sourceById.get(cellId)
    const target = this.targetById.get(cellId)
    const hasOtherLane = this.otherLaneTargetRows.some((r) => r.cellId === cellId)
    // Nothing on any side: there is no row here to remove.
    if (!source && !target && !hasOtherLane) return null
    const seq = ++this.writeSeq
    const otherLanes = this.otherLaneTargetRows.filter((r) => r.cellId === cellId)
    const orderIndex = this.order.indexOf(cellId)

    // A ghost has no source row, so nothing can be anchored to it and there is
    // no chain to repair — the successor hunt only applies to a real removal.
    let successorCellId: string | null = null
    if (source) {
      for (const [id, r] of this.sourceById) {
        if (r.anchorCellId === cellId) { successorCellId = id; break }
      }
      if (successorCellId) {
        const successor = this.sourceById.get(successorCellId)!
        this.sourceById.set(successorCellId, { ...successor, anchorCellId: source.anchorCellId })
        this.freshnessFloors.set(successorCellId, ++this.writeSeq)
      }
    }

    this.sourceById.delete(cellId)
    this.targetById.delete(cellId)
    this.otherLaneTargetRows = this.otherLaneTargetRows.filter((r) => r.cellId !== cellId)
    const si = this.sourceOrder.indexOf(cellId)
    if (si >= 0) this.sourceOrder.splice(si, 1)
    const ti = this.targetOrder.indexOf(cellId)
    if (ti >= 0) this.targetOrder.splice(ti, 1)
    if (orderIndex >= 0) this.order.splice(orderIndex, 1)
    this.indexById = new Map(this.order.map((id, index) => [id, index]))
    this.optimisticEdits.delete(targetOverlayKey(cellId, this.ctx.lane ?? ""))
    this.freshnessFloors.set(cellId, seq)
    // The cell has left the file. Anything still in flight for it — an AI draft
    // generating right now — must be dropped rather than re-creating it as a
    // source-less row at the tail.
    this.removedCellIds.add(cellId)
    this.listVersion++
    // AQU-1422: a revealed parked row can be removed from here, and a stale entry
    // would then over-report the "N hidden" count for a cell that no longer
    // exists.
    this.setHiddenCellIds(this.collectHiddenCellIds())

    this.rebuildDerivedIndexes()
    if (successorCellId) this.bumpCells([successorCellId])
    this.fileVersion++
    this.emit(successorCellId ? [cellId, successorCellId] : [cellId])
    return { source, target, otherLanes, orderIndex, successorCellId }
  }

  /**
   * Undo of the two above, for a write the server refused. Restores the rows
   * and the order exactly, and CLEARS the freshness floors — without that the
   * phantom would be protected from every correcting fetch forever.
   */
  rollbackOptimisticSourceChange(
    cellId: string,
    restore?: {
      source: CellRow | undefined
      target: CellRow | undefined
      otherLanes: CellRow[]
      orderIndex: number
      successorCellId: string | null
    } | null,
  ): void {
    // The row is back (or never left), so it is no longer a removed cell — and
    // a write still in flight for it should be allowed to land after all.
    this.removedCellIds.delete(cellId)
    if (restore) {
      if (restore.source) this.sourceById.set(cellId, restore.source)
      if (restore.target) this.targetById.set(cellId, restore.target)
      if (restore.otherLanes.length) this.otherLaneTargetRows = [...this.otherLaneTargetRows, ...restore.otherLanes]
      if (restore.successorCellId) {
        const successor = this.sourceById.get(restore.successorCellId)
        if (successor) this.sourceById.set(restore.successorCellId, { ...successor, anchorCellId: cellId })
        this.freshnessFloors.delete(restore.successorCellId)
      }
      const at = restore.orderIndex >= 0 ? Math.min(restore.orderIndex, this.order.length) : this.order.length
      this.order.splice(at, 0, cellId)
      // Only a row that HAS a source belongs in the source chain. Putting a
      // ghost back there would invent a source row the server never had.
      if (restore.source && !this.sourceOrder.includes(cellId)) this.sourceOrder.splice(at, 0, cellId)
      if (restore.target && !this.targetOrder.includes(cellId)) this.targetOrder.push(cellId)
    } else {
      // Undoing an INSERT: the row and whatever it displaced.
      const inserted = this.sourceById.get(cellId)
      if (inserted) {
        for (const [id, r] of this.sourceById) {
          if (r.anchorCellId === cellId) {
            this.sourceById.set(id, { ...r, anchorCellId: inserted.anchorCellId })
            this.freshnessFloors.delete(id)
            break
          }
        }
      }
      this.sourceById.delete(cellId)
      this.targetById.delete(cellId)
      const si = this.sourceOrder.indexOf(cellId)
      if (si >= 0) this.sourceOrder.splice(si, 1)
      const oi = this.order.indexOf(cellId)
      if (oi >= 0) this.order.splice(oi, 1)
    }
    this.freshnessFloors.delete(cellId)
    this.indexById = new Map(this.order.map((id, index) => [id, index]))
    this.listVersion++
    // AQU-1422: restoring a parked row must restore it PARKED — the snapshot
    // carries its `hidden` flag, so re-deriving is what honours it.
    this.setHiddenCellIds(this.collectHiddenCellIds())
    this.rebuildDerivedIndexes()
    this.fileVersion++
    this.emitAll()
  }

  /**
   * AQU-1759: rows split at their quotation marks, visible on the SAME TICK.
   *
   * The same reasoning as `applyOptimisticSourceInsert`, for the same reason:
   * a split changes `order`, and waiting on the confirming read makes
   * `replaceRows` rebuild every derived index of the file. Applying it here
   * first means that read arrives with the order already right, so it only
   * corrects the handful of rows it touched.
   *
   * Each split row keeps its id and shows its first piece; the later pieces
   * are spliced in after it, chained on each other; and the row that followed
   * it moves onto the last piece. One rebuild and one emit for the whole
   * batch, so the per-file sweep costs the same as a single row.
   *
   * Returns what it changed, for `rollbackOptimisticQuoteSplit` — the floor
   * stamped here would otherwise protect a refused split forever.
   */
  applyOptimisticQuoteSplit(splits: ReadonlyArray<{
    cellId: string
    firstText: string
    pieces: ReadonlyArray<{ cellId: string; value: string; sequenceIndex?: number }>
    successorCellId: string | null
  }>): QuoteSplitUndo {
    const undo: QuoteSplitUndo = { rows: new Map(), insertedIds: [] }
    const changed: string[] = []
    const now = Date.now()
    // First sight of a row is its state before the split: a row that is both
    // split AND the follower of another split row is touched twice.
    const snapshot = (row: CellRow) => { if (!undo.rows.has(row.cellId)) undo.rows.set(row.cellId, row) }
    for (const split of splits) {
      const source = this.sourceById.get(split.cellId)
      if (!source) continue
      snapshot(source)
      this.sourceById.set(split.cellId, { ...source, value: split.firstText, valueHtml: null })
      this.freshnessFloors.set(split.cellId, ++this.writeSeq)
      changed.push(split.cellId)

      let previous = split.cellId
      for (const piece of split.pieces) {
        if (this.sourceById.has(piece.cellId)) continue
        this.sourceById.set(piece.cellId, {
          cellId: piece.cellId,
          side: "source",
          targetLang: "",
          value: piece.value,
          valueHtml: null,
          type: source.type,
          canonicalRef: null,
          anchorCellId: previous,
          // No event id until the flush lands — see applyOptimisticSourceInsert.
          eventId: "",
          sourceEventId: null,
          lastEditor: this.ctx.username,
          lastEditAt: now,
          validated: false,
          wordCount: 0,
          endorsementCount: 0,
          ...(piece.sequenceIndex != null ? { sequenceIndex: piece.sequenceIndex } : {}),
          metadata: { aquillaOrigin: splitLineOrigin(split.cellId) },
        } as CellRow)
        this.freshnessFloors.set(piece.cellId, ++this.writeSeq)
        const sourceAt = this.sourceOrder.indexOf(previous)
        this.sourceOrder.splice(sourceAt >= 0 ? sourceAt + 1 : this.sourceOrder.length, 0, piece.cellId)
        const orderAt = this.order.indexOf(previous)
        this.order.splice(orderAt >= 0 ? orderAt + 1 : this.order.length, 0, piece.cellId)
        undo.insertedIds.push(piece.cellId)
        changed.push(piece.cellId)
        previous = piece.cellId
      }

      const successor = split.successorCellId ? this.sourceById.get(split.successorCellId) : undefined
      if (successor && previous !== split.cellId) {
        snapshot(successor)
        this.sourceById.set(successor.cellId, { ...successor, anchorCellId: previous })
        this.freshnessFloors.set(successor.cellId, ++this.writeSeq)
        changed.push(successor.cellId)
      }
    }
    if (changed.length === 0) return undo
    this.indexById = new Map(this.order.map((id, index) => [id, index]))
    this.listVersion++
    this.setHiddenCellIds(this.collectHiddenCellIds())
    this.rebuildDerivedIndexes()
    this.bumpCells(changed)
    this.fileVersion++
    this.emit(changed)
    return undo
  }

  /** Undo `applyOptimisticQuoteSplit` for a split the server refused. */
  rollbackOptimisticQuoteSplit(undo: QuoteSplitUndo): void {
    const inserted = new Set(undo.insertedIds)
    if (inserted.size === 0 && undo.rows.size === 0) return
    for (const id of inserted) {
      this.sourceById.delete(id)
      this.targetById.delete(id)
      this.freshnessFloors.delete(id)
    }
    this.sourceOrder = this.sourceOrder.filter((id) => !inserted.has(id))
    this.targetOrder = this.targetOrder.filter((id) => !inserted.has(id))
    this.order = this.order.filter((id) => !inserted.has(id))
    for (const row of undo.rows.values()) {
      this.sourceById.set(row.cellId, row)
      this.freshnessFloors.delete(row.cellId)
    }
    this.indexById = new Map(this.order.map((id, index) => [id, index]))
    this.listVersion++
    this.setHiddenCellIds(this.collectHiddenCellIds())
    this.rebuildDerivedIndexes()
    this.bumpCells([...undo.rows.keys(), ...inserted])
    this.fileVersion++
    this.emitAll()
  }

  // Round 7 (AQU-646): optimistic TIMING/metadata patch — chip moves and
  // subtitle retimes apply instantly instead of snapping back for the
  // flush+revalidate round-trip. Mirrors the projections' shapes: startMs/
  // endMs land on BOTH side rows (cell.retime writes both), metadata keys
  // merge/delete on the SOURCE row (cell.lane.retime). Unlike value edits
  // there is NO persistent shadow: every timing write is immediately followed
  // by an awaited flush + revalidate in the SAME handler, so the confirming
  // fetch always arrives next; the freshness floor stamped here makes
  // mergeProtectedRows keep these rows through any CONCURRENT stale fetch.
  applyOptimisticCellTiming(
    cellId: string,
    patch: { startMs?: number; endMs?: number; metadata?: Record<string, number | null> },
  ): void {
    const source = this.sourceById.get(cellId)
    const target = this.targetById.get(cellId)
    if (!source && !target) return
    const seq = ++this.writeSeq
    this.freshnessFloors.set(cellId, seq)
    if (source) {
      const next = { ...source }
      if (patch.startMs !== undefined) next.startMs = patch.startMs
      if (patch.endMs !== undefined) next.endMs = patch.endMs
      if (patch.metadata) {
        const meta: Record<string, unknown> = { ...(source.metadata ?? {}) }
        for (const [key, value] of Object.entries(patch.metadata)) {
          if (value === null) delete meta[key]
          else meta[key] = value
        }
        next.metadata = meta
      }
      this.sourceById.set(cellId, next)
    }
    if (target) {
      const next = { ...target }
      if (patch.startMs !== undefined) next.startMs = patch.startMs
      if (patch.endMs !== undefined) next.endMs = patch.endMs
      this.targetById.set(cellId, next)
    }
    this.rebuildDerivedIndexes()
    this.bumpCells([cellId])
    this.fileVersion++
    this.emit([cellId])
  }

  /**
   * AQU-1422: optimistic park / un-park. Returns the PREVIOUS flag so the caller
   * can put it back if the server refuses, and `null` when there was no source
   * row to patch (nothing was done, so nothing needs rolling back).
   *
   * Sets a freshness floor like every other optimistic path: without one, a
   * correcting read already in flight lands the pre-hide row and the cell
   * reappears for a beat before the confirming read takes it away again.
   *
   * Source row only — `hidden` lives there, and the display-list filter reads it
   * from there.
   */
  applyOptimisticCellHidden(cellId: string, hidden: boolean): boolean | null {
    const source = this.sourceById.get(cellId)
    if (!source) return null
    const previous = source.hidden === true
    if (previous === hidden) return previous
    this.freshnessFloors.set(cellId, ++this.writeSeq)
    this.sourceById.set(cellId, { ...source, hidden: hidden ? true : undefined })
    // Bumps listVersion itself, which is what drops the row from the display
    // list — no order or membership changed, so nothing else would.
    this.setHiddenCellIds(this.collectHiddenCellIds())
    this.rebuildDerivedIndexes()
    this.bumpCells([cellId])
    this.fileVersion++
    this.emit([cellId])
    return previous
  }

  /** Bulk version of applyOptimisticTargetEdit. Stamps optimistic shadows for
   *  every cell in the batch and rebuilds derived indexes + emits ONCE at the
   *  end, instead of once per cell (O(N) not O(N²)). Used by the bulk-import
   *  path so imported cells don't flicker on flush-before-refetch. */
  applyOptimisticTargetEdits(patches: { cellId: string; value: string; valueHtml?: string }[]): void {
    if (patches.length === 0) return
    const changedIds = new Set<string>()
    let orderChanged = false
    for (const patch of patches) {
      const seq = ++this.writeSeq
      const targetLang = this.ctx.lane ?? ""
      const existing = this.targetById.get(patch.cellId)
      const authorship = this.optimisticAuthorship(patch.cellId, targetLang, patch.value, existing)
      this.optimisticEdits.set(targetOverlayKey(patch.cellId, targetLang), {
        cellId: patch.cellId,
        targetLang,
        value: patch.value,
        valueHtml: patch.valueHtml,
        seq,
        ...authorship,
      })
      this.freshnessFloors.set(patch.cellId, seq)

      if (existing) {
        this.targetById.set(patch.cellId, {
          ...existing,
          value: patch.value,
          valueHtml: patch.valueHtml ?? null,
          lastEditor: authorship.lastEditor,
        })
      } else {
        const source = this.sourceById.get(patch.cellId)
        if (!source) {
          changedIds.add(patch.cellId)
          continue
        }
        this.targetById.set(patch.cellId, {
          ...source,
          side: "target",
          targetLang,
          value: patch.value,
          valueHtml: patch.valueHtml ?? null,
          eventId: "",
          sourceEventId: source.eventId,
          lastEditor: this.ctx.username,
          lastEditAt: Date.now(),
          validated: false,
          wordCount: patch.value.trim() ? patch.value.trim().split(/\s+/).length : 0,
        })
        if (!this.targetOrder.includes(patch.cellId)) this.targetOrder.push(patch.cellId)
        if (!this.indexById.has(patch.cellId)) {
          this.indexById.set(patch.cellId, this.order.length)
          this.order.push(patch.cellId)
          orderChanged = true
        }
      }
      changedIds.add(patch.cellId)
    }
    if (orderChanged) this.listVersion++
    this.rebuildDerivedIndexes()
    this.bumpCells(changedIds)
    this.fileVersion++
    this.emit(changedIds)
  }

  markCellFresh(cellId: string): void {
    this.freshnessFloors.set(cellId, ++this.writeSeq)
  }

  /**
   * Put `sourceOrder` back into anchor-chain order.
   *
   * Reuses the cache's `walkAnchorChain` — the same walk the server's read
   * performs, with the same first-child-wins tie-break and the same
   * append-the-unreachable rule, so a broken chain loses no rows. It is also
   * explicitly stacked rather than recursive, which matters here: a Bible's
   * chain is one cell deep per verse, so a recursive walk would overflow at
   * around thirty thousand.
   */
  private resortSourceOrderByChain(): void {
    const rows: CellRow[] = []
    for (const id of this.sourceOrder) {
      const row = this.sourceById.get(id)
      if (row) rows.push(row)
    }
    this.sourceOrder = walkAnchorChain(rows).map((r) => r.cellId)
  }

  replaceRowsForCell(cellId: string, rows: CellRow[]): void {
    const lane = this.ctx.lane ?? ""
    const previousSource = this.sourceById.get(cellId)
    const previousTarget = this.targetById.get(cellId)
    const hadTarget = Boolean(previousTarget)
    const source = rows.find((row) => row.side === "source")
    // AQU-538: a targeted refetch can return this cell's rows across multiple
    // lanes. Only the active-lane target keys the paired view; other-lane rows
    // replace this cell's retained rows so the cache stays lane-complete. For
    // N=1 every target is lane `''`, so this is the old side-only replacement.
    const target = rows.find((row) => row.side === "target" && laneOf(row) === lane)
    const previousOtherTargets = this.otherLaneTargetRows.filter(row => row.cellId === cellId)
    const otherTargets = rows.filter(row => row.side === "target" && laneOf(row) !== lane)
    // Compare complete rows, not just text/event IDs: validation and metadata
    // can change under the same event. A repeated response has nothing to
    // publish. Shadow removal independently advances its subscriber version.
    if (sameJsonData(previousSource, source) && sameJsonData(previousTarget, target)
      && sameJsonData(previousOtherTargets, otherTargets)) return
    // Derived indexes depend on structure, validation, filled state and
    // numbered footnotes—not event IDs, editor names, HTML or draft metadata.
    // Compare the effective source/target fallbacks used by navigation. An
    // optimistic target inherits source fields; its saved row need not repeat
    // them. New inputs must be included when extending computeDerivedIndexes.
    const indexesUnchanged = previousSource && source && previousTarget && target
      && previousSource.anchorCellId === source.anchorCellId
      && previousSource.value === source.value
      && previousSource.canonicalRef === source.canonicalRef
      && (previousTarget.canonicalRef ?? previousSource.canonicalRef) === (target.canonicalRef ?? source.canonicalRef)
      && (previousSource.type ?? previousTarget.type) === (source.type ?? target.type)
      // AQU-1424: a row whose ONLY change is its hidden flag is not "unchanged" —
      // it moves the file's and the chapter's progress, so it has to take the
      // full-rebuild branch. The whole-file `replaceRows` path gets this for free
      // (`sameRow` deep-compares), but this per-cell path enumerates its fields,
      // and the targeted read after a hide is exactly the one that lands here.
      // Without it the percentage stayed put until the next reload, which is the
      // thing this slice promises not to happen.
      && previousSource.hidden === source.hidden
      && navigationStartMs(previousSource, previousTarget) === navigationStartMs(source, target)
      && sameJsonData(previousSource.metadata ?? previousTarget.metadata ?? null, source.metadata ?? target.metadata ?? null)
      && countNumericFootnotes(previousTarget.value) === countNumericFootnotes(target.value)
      && countLetteredFootnotes(previousTarget.value) === countLetteredFootnotes(target.value)
      && (() => {
        const pending = this.pendingOverlay.get(cellId)
        const overlay = this.optimisticEdits.get(targetOverlayKey(cellId, lane))?.value
          ?? (pending?.targetLang === lane ? pending.value : undefined)
        return Boolean((overlay ?? previousTarget.value ?? "").trim())
          === Boolean((overlay ?? target.value ?? "").trim())
      })()
    this.otherLaneTargetRows = this.otherLaneTargetRows.filter((row) => row.cellId !== cellId)
    for (const row of rows) {
      if (row.side === "target" && laneOf(row) !== lane) this.otherLaneTargetRows.push(row)
    }
    const anchorMoved = Boolean(source) && (!previousSource || previousSource.anchorCellId !== source?.anchorCellId)
    const membershipChanged = Boolean(previousSource) !== Boolean(source) || hadTarget !== Boolean(target)
    if (source) {
      // AQU-1068: a targeted read appends, but position is a function of the
      // ANCHORS — so re-derive it whenever they can have changed: a row that is
      // new to us, or one whose anchor moved. A collaborator's insert arrives
      // as both (the new cell, then the sibling it displaced), and the file is
      // only in the right order once the second has landed.
      //
      // Before this, such a cell simply showed up at the bottom until the next
      // full or delta read re-walked the chain. Display order hid it on
      // time-ordered files, where the lens re-sorts by clock; on a
      // sequence-ordered one it was plainly wrong.
      this.sourceById.set(cellId, source)
      if (!previousSource) this.sourceOrder.push(cellId)
      if (anchorMoved) this.resortSourceOrderByChain()
    } else if (previousSource) {
      this.sourceById.delete(cellId)
      this.sourceOrder = this.sourceOrder.filter((id) => id !== cellId)
    }
    if (target) {
      this.targetById.set(cellId, target)
      if (!hadTarget && !this.targetOrder.includes(cellId)) this.targetOrder.push(cellId)
    } else {
      this.targetById.delete(cellId)
      this.targetOrder = this.targetOrder.filter((id) => id !== cellId)
    }

    // Text/health acknowledgements cannot change the union's order. Avoid
    // allocating and comparing a whole-file Set/array for each saved cell.
    if (membershipChanged || anchorMoved || !target) {
      const seen = new Set(this.sourceOrder)
      const nextOrder = [...this.sourceOrder]
      for (const id of this.targetOrder) if (!seen.has(id)) nextOrder.push(id)
      if (!sameStringArray(nextOrder, this.order)) {
        this.listVersion++
        this.order = nextOrder
        this.indexById = new Map(this.order.map((id, index) => [id, index]))
      }
    }
    // AQU-1422: a hide/show arrives here — a targeted read or an `event.applied`
    // frame carrying this cell's rows — and changes no order and no membership,
    // so nothing above would bump `listVersion` and the row would keep rendering
    // until the next reorder. Recomputing the whole set (rather than patching
    // one id) keeps this path honest if the frame also drops the source row.
    if ((previousSource?.hidden ?? false) !== (source?.hidden ?? false)) {
      this.setHiddenCellIds(this.collectHiddenCellIds())
    }
    if (indexesUnchanged && this.updateTargetValidationProgress(cellId, previousTarget, target)) {
      this.invalidateDerivedViews()
    } else this.rebuildDerivedIndexes()
    this.bumpCells([cellId])
    this.fileVersion++
    this.emit([cellId])
  }

  /**
   * AQU-1047: how much file-proportional work this store has done. A snapshot
   * copy, so a caller can diff two readings across one interaction.
   */
  getWorkStats(): Readonly<CellStoreWorkStats> {
    return { ...this.work }
  }

  /** Zero the counters so the next interaction can be measured on its own. */
  resetWorkStats(): void {
    this.work = emptyWorkStats()
  }

  getMemorySnapshot(extra?: Record<string, unknown>): Record<string, unknown> {
    this.ensureDerivedIndexes()
    let textBytes = 0
    let htmlBytes = 0
    for (const id of this.order) {
      const source = this.sourceById.get(id)
      const target = this.targetById.get(id)
      textBytes += roughBytes(source?.value) + roughBytes(target?.value)
      htmlBytes += roughBytes(source?.valueHtml) + roughBytes(target?.valueHtml)
    }
    return {
      projectId: this.ctx.projectId,
      fileId: this.ctx.fileId,
      cells: this.order.length,
      sourceRows: this.sourceById.size,
      targetRows: this.targetById.size,
      pendingEdits: this.pendingOverlay.size,
      optimisticEdits: this.optimisticEdits.size,
      navigationEntries: this.navIndex.length,
      footnoteCacheEntries: this.footnoteCache.size,
      textMB: +(textBytes / 1048576).toFixed(2),
      htmlMB: +(htmlBytes / 1048576).toFixed(2),
      maxServerSeq: this.maxServerSeq,
      // AQU-1047: file-proportional work done so far. On a large file these
      // are the numbers that say whether interaction is viewport-scoped —
      // `cellViewsBuilt` climbing by thousands per keystroke is the tell.
      ...this.work,
      ...extra,
    }
  }

  private applyContentOverlays(cell: CellData): void {
    const pending = this.pendingOverlay.get(cell.id)
    const activeLane = this.ctx.lane ?? ""
    const activePending = pending?.targetLang === activeLane ? pending : undefined
    if (activePending) {
      cell.translated = activePending.value
      // Cleared when the edit is plain text, as for the optimistic one below:
      // the editor hydrates from html first and would open on the old text.
      cell.translatedHtml = activePending.valueHtml
      cell.pendingTargetEventId = activePending.eventId
      cell.status = deriveStatus(activePending.value, false)
      cell.aiDrafted = activePending.aiDrafted ?? false
      cell.aiDraft = activePending.aiDrafted ? activePending.aiDraft : undefined
      cell.hasPendingEdit = true
    }
    const optimistic = this.optimisticEdits.get(targetOverlayKey(cell.id, activeLane))
    if (optimistic) {
      cell.translated = optimistic.value
      // The optimistic value is authoritative for BOTH text and html. When an
      // edit carries no valueHtml (e.g. an AI completion commits plain `text`),
      // clear translatedHtml so the editor's html-first hydration falls back to
      // the fresh plain text instead of re-showing the stale prior html.
      cell.translatedHtml = optimistic.valueHtml
      cell.status = deriveStatus(optimistic.value, false)
      cell.aiDrafted = optimistic.aiDrafted ?? false
      cell.aiDraft = optimistic.aiDrafted ? optimistic.aiDraft : undefined
      cell.hasPendingEdit = true
    }
    // AQU-1571: whose change the line now shows. A pending overlay is a commit
    // of the viewer's still in the outbox, which the server will record as
    // theirs. Without it, the edit's own answer (a revert to the confirmed
    // text keeps the line's real editor).
    if (activePending) cell.lastEditor = this.ctx.username
    else if (optimistic) cell.lastEditor = optimistic.lastEditor
    if (activePending || optimistic) {
      // The overlay changed `translated`/`status`; recompute validationStatus
      // from the overlaid text so the row's aria/ring can't keep reporting
      // "empty" (or a stale validator state) while showing the fresh value.
      cell.validationStatus = deriveValidationStatus(
        cell.status,
        cell.activeValidators,
        this.ctx.username,
        this.ctx.requiredValidations,
      )
    }
  }

  private ensureDerivedCache(): void {
    if (this.derivedCache.baseVersion === this.derivedVersion) return
    this.work.derivedCacheRebuilds++
    this.work.cellsWalked += this.order.length
    const summaries: CellSummary[] = []
    const textPairs: CellTextPair[] = []
    for (const id of this.order) {
      const entry = this.summaryEntry(id)
      if (!entry) continue
      summaries.push(entry.summary)
      textPairs.push(entry.textPair)
    }
    this.derivedCache = { baseVersion: this.derivedVersion, summaries, textPairs }
  }

  /**
   * AQU-1104: every mutation used to rebuild the navigation index, the file
   * and section progress, and the footnote offsets on the spot, walking all
   * rows each time. One commit runs several mutations back to back
   * (optimistic edit, pending overlay, server ack, shadow clearing, audit
   * stats), so a 31k-cell file paid four to six full walks per commit. The
   * rebuild is now deferred to the first read after the mutations settle.
   */
  private rebuildDerivedIndexes(): void {
    this.invalidateDerivedViews()
    this.derivedIndexesDirty = true
  }

  private invalidateDerivedViews(): void {
    this.allViewsCache = null
    this.derivedVersion++
    this.derivedCache = { baseVersion: -1, summaries: [], textPairs: [] }
  }

  /** Text-only target edits change filled counts, not navigation structure.
   * Preserve prior snapshots and copy only affected aggregate branches.
   * Callers must retain the full rebuild for structural/footnote/validation changes.
   */
  private updateTargetFilledProgress(cellId: string, before: boolean, after: boolean): boolean {
    // Media redesign slice 2: a language that counts its recordings counts a
    // line by the shared rule, which these text deltas do not speak for; the
    // full rebuild does.
    if (laneCountsAudio(this.ctx.laneAudio?.delivers)) return false
    const snapshot = this.fileProgressSnapshot
    const source = this.sourceById.get(cellId)
    if (this.derivedIndexesDirty || !snapshot || !source) return false
    const delta = Number(after) - Number(before)
    if (delta === 0) return true
    // A vote counts only over text, so words arriving on (or leaving) a line
    // with one move the validated figure too, which these deltas do not carry.
    if (this.targetById.get(cellId)?.validated) return false
    const key = this.sectionLabelById.get(cellId)
    const entryIndex = this.navIndex.findIndex(entry => entry.key === key)
    const entry = this.navIndex[entryIndex]
    if (!entry) return false
    const position = entry.cellIds.indexOf(cellId)
    if (position < 0) return false
    const subsectionIndex = Math.floor(position / MILESTONE_SUBSECTION_SIZE)
    const section = source.canonicalRef ? sectionLabelFromCanonical(source.canonicalRef) : ""
    this.fileProgressSnapshot = {
      ...snapshot,
      file: { ...snapshot.file, filledCount: snapshot.file.filledCount + delta },
      sections: snapshot.sections.map(counts => counts.key === section
        ? { ...counts, filledCount: counts.filledCount + delta } : counts),
    }
    // Navigation treats an audio take as translated even with empty text, so
    // `translated` holds still on a line that has one — but `textTranslated`
    // is text alone (AQU-2110) and always moves with the edit, or an
    // optimistic first word on an audio-only file would leave the picker
    // believing the file still has no text.
    const hasOwnTake = this.ctx.ownTakeCellIds?.has(cellId) === true
    const patch = <T extends CellNavigationProgress>(counts: T): T => ({
      ...counts,
      textTranslated: counts.textTranslated + delta,
      translated: hasOwnTake ? counts.translated : counts.translated + delta,
    })
    this.navIndex = this.navIndex.map((item, index) => index === entryIndex ? {
      ...patch(item),
      subsections: item.subsections.map((subsection, subIndex) => subIndex === subsectionIndex
        ? patch(subsection) : subsection),
    } : item)
    this.navigationProgressCache.delete(this.order)
    return true
  }

  /** The target text a line shows: the edit in flight, else the saved row. */
  private targetTextOf(cellId: string, target: CellRow | undefined): string {
    const lane = this.ctx.lane ?? ""
    const pending = this.pendingOverlay.get(cellId)
    return this.optimisticEdits.get(targetOverlayKey(cellId, lane))?.value
      ?? (pending?.targetLang === lane ? pending.value : undefined)
      ?? target?.value
      ?? ""
  }

  /** A saved target can add/remove endorsements without changing structure
   * or filled state. Match the distinct file-progress and navigation rules:
   * file totals prefer audit validators, navigation uses the projected flag.
   */
  private updateTargetValidationProgress(cellId: string, previous: CellRow, next: CellRow): boolean {
    if (laneCountsAudio(this.ctx.laneAudio?.delivers)) return false
    const snapshot = this.fileProgressSnapshot
    const source = this.sourceById.get(cellId)
    if (this.derivedIndexesDirty || !snapshot || !source) return false
    const audit = this.auditOf(cellId)
    const before = validationContribution(audit, previous, snapshot.validationCount)
    const after = validationContribution(audit, next, snapshot.validationCount)
    const validatedDelta = Number(after.validated) - Number(before.validated)
    const levels = snapshot.file.validationLevels.map((_, i) =>
      Number(after.endorsements >= i + 1) - Number(before.endorsements >= i + 1))
    // A vote on a line with no text validates no text (see the nav flags).
    const navigationDelta = this.targetTextOf(cellId, next).trim()
      ? Number(Boolean(next.validated)) - Number(Boolean(previous.validated)) : 0
    if (validatedDelta === 0 && levels.every(delta => delta === 0) && navigationDelta === 0) return true
    const key = this.sectionLabelById.get(cellId)
    const entryIndex = this.navIndex.findIndex(entry => entry.key === key)
    const entry = this.navIndex[entryIndex]
    if (!entry) return false
    const position = entry.cellIds.indexOf(cellId)
    if (position < 0) return false
    const subsectionIndex = Math.floor(position / MILESTONE_SUBSECTION_SIZE)
    if (validatedDelta !== 0 || levels.some(delta => delta !== 0)) {
      const section = source.canonicalRef ? sectionLabelFromCanonical(source.canonicalRef) : ""
      const update = <T extends ProgressCounts>(counts: T): T => ({
        ...counts,
        validatedCount: counts.validatedCount + validatedDelta,
        validationLevels: counts.validationLevels.map((value, i) => value + levels[i]),
      })
      this.fileProgressSnapshot = {
        ...snapshot,
        file: update(snapshot.file),
        sections: snapshot.sections.map(counts => counts.key === section ? update(counts) : counts),
      }
    }
    if (navigationDelta !== 0) {
      this.navIndex = this.navIndex.map((item, index) => index === entryIndex ? {
        ...item,
        validated: item.validated + navigationDelta,
        subsections: item.subsections.map((subsection, index) => index === subsectionIndex
          ? { ...subsection, validated: subsection.validated + navigationDelta } : subsection),
      } : item)
      this.navigationProgressCache.delete(this.order)
    }
    return true
  }

  /** Audit changes affect validation counts, not ordering, text or footnotes.
   * Apply deltas to an already-current projection. If another mutation left
   * it dirty, its normal rebuild will read the latest audit map instead.
   */
  private updateAuditProgress(
    previous: ReadonlyMap<string, CellAuditStats>,
    next: ReadonlyMap<string, CellAuditStats>,
    changed: ReadonlySet<string>,
  ): void {
    const snapshot = this.fileProgressSnapshot
    if (this.derivedIndexesDirty || !snapshot) return
    const threshold = snapshot.validationCount
    const deltas = new Map<string, { validated: number; levels: number[] }>()
    const add = (key: string, before: ReturnType<typeof validationContribution>, after: ReturnType<typeof validationContribution>) => {
      let delta = deltas.get(key)
      if (!delta) {
        delta = { validated: 0, levels: new Array<number>(threshold).fill(0) }
        deltas.set(key, delta)
      }
      delta.validated += Number(after.validated) - Number(before.validated)
      for (let level = 1; level <= threshold; level++) {
        delta.levels[level - 1] += Number(after.endorsements >= level) - Number(before.endorsements >= level)
      }
    }
    for (const id of changed) {
      const source = this.sourceById.get(id)
      if (!source) continue
      const target = this.targetById.get(id)
      const before = validationContribution(this.auditOf(id, previous), target, threshold)
      const after = validationContribution(this.auditOf(id, next), target, threshold)
      if (before.endorsements === after.endorsements && before.validated === after.validated) continue
      add("", before, after)
      const section = source.canonicalRef ? sectionLabelFromCanonical(source.canonicalRef) : ""
      if (section) add(section, before, after)
    }
    if (deltas.size === 0) return
    const apply = <T extends ProgressCounts>(counts: T, key: string): T => {
      const delta = deltas.get(key)
      if (!delta) return counts
      return {
        ...counts,
        validatedCount: counts.validatedCount + delta.validated,
        validationLevels: counts.validationLevels.map((count, i) => count + delta.levels[i]),
      }
    }
    this.fileProgressSnapshot = {
      ...snapshot,
      file: apply(snapshot.file, ""),
      sections: snapshot.sections.map(section => apply(section, section.key)),
    }
  }

  private ensureDerivedIndexes(): void {
    if (!this.derivedIndexesDirty) return
    this.derivedIndexesDirty = false
    this.computeDerivedIndexes()
  }

  private computeDerivedIndexes(): void {
    this.work.derivedIndexRebuilds++
    this.work.cellsWalked += this.order.length
    const navigation = this.buildNavigationIndex(this.order)
    const footnoteOffsets = new Map<string, { source: number; target: number; sourceLetter: number; targetLetter: number }>()
    const countsByScope = new Map<string, { source: number; target: number; sourceLetter: number; targetLetter: number }>()
    let fileTargetNumericNotes = 0
    let fileTargetLetterNotes = 0
    const progressThreshold = Math.min(15, Math.max(1, this.ctx.requiredValidations))
    const emptyProgressCounts = (): ProgressCounts => ({
      totalCount: 0,
      filledCount: 0,
      validatedCount: 0,
      validationLevels: new Array(progressThreshold).fill(0),
    })
    const fileProgress = emptyProgressCounts()
    const sectionProgress = new Map<string, ProgressCounts>()

    const addProgress = (counts: ProgressCounts, filled: boolean, endorsements: number, validated: boolean): void => {
      counts.totalCount++
      if (filled) counts.filledCount++
      for (let level = 1; level <= progressThreshold; level++) {
        if (endorsements >= level) counts.validationLevels[level - 1]++
      }
      if (validated) counts.validatedCount++
    }

    for (let index = 0; index < this.order.length; index++) {
      const id = this.order[index]
      const source = this.sourceById.get(id)
      const target = this.targetById.get(id)
      const canonical = target?.canonicalRef ?? source?.canonicalRef ?? null
      const section = navigation.milestoneByCellId.get(id)?.key ?? ""

      // AQU-1083: a structural cell is still a cell — it stays in `order`, in
      // the editor and in the navigation index. It just is not a unit of
      // PROGRESS when the project says so, so it is skipped here and nowhere
      // else. This snapshot is the local overlay the sidebar paints while an
      // edit is in flight; without the same rule the file bar would jump to
      // the unsubtracted total on every keystroke and settle back after.
      // AQU-1424: a cell parked with "Hide cell" is not work, so it leaves BOTH
      // the numerator and the denominator — hiding the last untranslated verse of
      // a 10-cell file reads 100%, and showing it again reads 90%. The server's
      // projection applies the same predicate, so this local overlay and the
      // authoritative figure agree instead of the bar jumping between them.
      //
      // Read off the SOURCE row, never the target: hiding is per cell, not per
      // lane, and a target row created after the hide carries no flag of its own.
      // Deliberately a SEPARATE condition from the structural test beside it —
      // structural is project policy about which cells count, hidden is a person
      // taking one row out of the work, and collapsing them would make a project
      // that counts headings also start counting parked ones.
      if (source && !isHiddenCell(source)
        && (this.ctx.countStructural !== false || !isStructuralCell(source.type))) {
        const audit = this.auditOf(id)
        const endorsements = audit ? audit.activeValidators.length : Math.max(0, target?.endorsementCount ?? 0)
        const authoritative = audit !== undefined || target?.endorsementCount !== undefined
        const validated = authoritative ? endorsements >= progressThreshold : Boolean(target?.validated)
        const activeLane = this.ctx.lane ?? ""
        const pending = this.pendingOverlay.get(id)
        const targetValue = this.optimisticEdits.get(targetOverlayKey(id, activeLane))?.value
          ?? (pending?.targetLang === activeLane ? pending.value : undefined)
          ?? target?.value
          ?? ''
        addProgress(fileProgress, targetValue.trim().length > 0, endorsements, validated)
        const progressSection = source.canonicalRef ? sectionLabelFromCanonical(source.canonicalRef) : ''
        if (progressSection) {
          let counts = sectionProgress.get(progressSection)
          if (!counts) {
            counts = emptyProgressCounts()
            sectionProgress.set(progressSection, counts)
          }
          addProgress(counts, targetValue.trim().length > 0, endorsements, validated)
        }
      }

      const scopeKey = footnoteScopeKey(this.ctx.fileId ?? "", canonical, section)
      const counts = countsByScope.get(scopeKey)
      // Missing offsets already mean zero to readers. Most cells do not
      // follow a numbered footnote, so avoid allocating an entry for each.
      if (counts) footnoteOffsets.set(id, { ...counts })
      const sourceNotes = countNumericFootnotes(source?.value ?? "")
      const targetNotes = countNumericFootnotes(target?.value ?? "")
      const sourceLetterNotes = countLetteredFootnotes(source?.value ?? "")
      const targetLetterNotes = countLetteredFootnotes(target?.value ?? "")
      fileTargetNumericNotes += targetNotes
      fileTargetLetterNotes += targetLetterNotes
      if (sourceNotes || targetNotes || sourceLetterNotes || targetLetterNotes) {
        countsByScope.set(scopeKey, {
          source: (counts?.source ?? 0) + sourceNotes,
          target: (counts?.target ?? 0) + targetNotes,
          sourceLetter: (counts?.sourceLetter ?? 0) + sourceLetterNotes,
          targetLetter: (counts?.targetLetter ?? 0) + targetLetterNotes,
        })
      }
    }
    this.navIndex = navigation.entries
    this.fileProgressSnapshot = this.ctx.fileId && this.sourceOrder.length > 0
      ? {
          fileId: this.ctx.fileId,
          revision: this.maxServerSeq ?? 0,
          validationCount: progressThreshold,
          file: fileProgress,
          sections: [...sectionProgress].map(([key, counts]) => ({ key, ...counts })),
          source: 'projection',
        }
      : null
    this.sectionLabelById = new Map(
      [...navigation.milestoneByCellId].map(([cellId, milestone]) => [cellId, milestone.key]),
    )
    this.footnoteOffsets = footnoteOffsets
    this.fileTargetFootnoteStyle = fileTargetLetterNotes > 0 && fileTargetLetterNotes >= fileTargetNumericNotes
      ? "lettered"
      : fileTargetNumericNotes > 0
        ? "numbered"
        : null
  }

  /** Health and target-text edits change progress, not milestone assignments.
   * Check the actual navigation inputs before doing the multi-pass grouping.
   * Arrays can be mutated by structural edits, so identity alone is not enough.
   */
  private getNavigationStructure(ids: readonly string[]): ReturnType<typeof deriveMilestoneNavigation> {
    const userMilestones = this.ctx.userMilestones ?? EMPTY_USER_MILESTONES
    const cached = this.navigationStructureCache.get(ids)
    if (cached
      && cached.cells.length === ids.length
      && cached.userMilestones === userMilestones
      && ids.every((id, index) => {
      const previous = cached.cells[index]
      const source = this.sourceById.get(id)
      const target = this.targetById.get(id)
      const startMs = navigationStartMs(source, target)
      return previous.id === id
        && previous.original === (source?.value ?? target?.value ?? "")
        && previous.type === (source?.type ?? target?.type ?? null)
        && previous.canonicalRef === (target?.canonicalRef ?? source?.canonicalRef ?? null)
        && previous.startMs === startMs
        && previous.metadata === (source?.metadata ?? target?.metadata ?? null)
      })) return cached.derived
    this.work.navigationStructureRebuilds++
    this.work.cellsWalked += ids.length
    const cells = ids.map((id): MilestoneNavigationCell => {
      const source = this.sourceById.get(id)
      const target = this.targetById.get(id)
      return {
        id,
        original: source?.value ?? target?.value ?? "",
        type: source?.type ?? target?.type ?? null,
        canonicalRef: target?.canonicalRef ?? source?.canonicalRef ?? null,
        startMs: navigationStartMs(source, target),
        metadata: source?.metadata ?? target?.metadata ?? null,
      }
    })
    const derived = deriveMilestoneNavigation(cells, { userMilestones })
    this.navigationStructureCache.set(ids, { cells, userMilestones, derived })
    return derived
  }

  private buildNavigationIndex(ids: readonly string[]): {
    entries: CellNavigationEntry[]
    milestoneByCellId: ReadonlyMap<string, {
      key: string
      kind: ImportMilestoneKind
      label: string
      shortLabel: string
    }>
  } {
    // Counted unconditionally: the `flags` loop below runs over every id even
    // when the cached entries are returned, so entering here is already O(file)
    // whatever the cache says.
    this.work.cellsWalked += ids.length
    const derived = this.getNavigationStructure(ids)
    const cached = this.navigationProgressCache.get(ids)
    const flags = new Uint8Array(ids.length)
    const countStructural = this.ctx.countStructural !== false
    let unchanged = cached?.structure === derived
      && cached.countStructural === countStructural
      && cached.flags.length === ids.length
    for (let index = 0; index < ids.length; index++) {
      const cellId = ids[index]
      const target = this.targetById.get(cellId)
      const targetValue = this.targetTextOf(cellId, target)
      // Navigation counts an audio take as translated, and uses the projected
      // validation flag. Keep these semantics distinct from file progress.
      //
      // AQU-2110: the text-only and audio bits ride the same mask, so a take
      // being validated misses the cache exactly as a text edit does.
      const hasText = targetValue.trim().length > 0
      const audio = this.ctx.audioProgressCellIds
      flags[index] = (hasText || this.ctx.ownTakeCellIds?.has(cellId) ? FLAG_TRANSLATED : 0)
        // An old vote on a line with no text validates no text.
        | (hasText && target?.validated ? FLAG_VALIDATED : 0)
        | (hasText ? FLAG_TEXT_TRANSLATED : 0)
        | (audio?.recorded.has(cellId) ? FLAG_AUDIO_RECORDED : 0)
        | (audio?.audioValidated.has(cellId) ? FLAG_AUDIO_VALIDATED : 0)
      if (cached?.flags[index] !== flags[index]) unchanged = false
    }
    if (unchanged && cached) return { entries: cached.entries, milestoneByCellId: derived.milestoneByCellId }

    this.work.navigationIndexRebuilds++
    const displayIndexByCellId = new Map(ids.map((id, index) => [id, index]))
    const progressFor = (cellIds: readonly string[]): CellNavigationProgress => {
      let translated = 0
      let validated = 0
      let textTranslated = 0
      let audioRecorded = 0
      let audioValidated = 0
      let total = 0
      for (const cellId of cellIds) {
        // AQU-1083: the chapter keeps every cell in `cellIds` — the sidebar
        // still draws a square for a heading, and jumping to the chapter still
        // lands on it. Only the fraction beside the chapter name changes.
        const sourceRow = this.sourceById.get(cellId)
        // AQU-1424: the chapter's fraction excludes parked cells, on BOTH id
        // lists this runs over — the display list (which drops them outright) and
        // the store's own `order` (which keeps them, and is what the sidebar's
        // chapter grid reads). Gating here rather than at the caller is what
        // makes the two agree; the grid still draws the square, and the health
        // builder's `isExcluded` is what colours it "not counted".
        if (isHiddenCell(sourceRow)) continue
        if (this.ctx.countStructural === false
          && isStructuralCell(sourceRow?.type)) continue
        total += 1
        const index = displayIndexByCellId.get(cellId)
        const value = index === undefined ? 0 : flags[index]
        if (value & FLAG_TRANSLATED) translated++
        if (value & FLAG_VALIDATED) validated++
        if (value & FLAG_TEXT_TRANSLATED) textTranslated++
        if (value & FLAG_AUDIO_RECORDED) audioRecorded++
        if (value & FLAG_AUDIO_VALIDATED) audioValidated++
      }
      return { translated, validated, textTranslated, audioRecorded, audioValidated, total }
    }
    const entries = derived.orderedMilestones.map((group): CellNavigationEntry => {
      // AQU-1083: `total` is summed from the subsections rather than read off
      // `group.cellIds.length` because progressFor may skip structural cells.
      const progress: CellNavigationProgress = {
        translated: 0, validated: 0, textTranslated: 0, audioRecorded: 0, audioValidated: 0, total: 0,
      }
      const subsections: CellNavigationSubsection[] = []
      // AQU-2308: a division the file supplied that has hand-set milestones
      // inside it lists THOSE as its sub-entries, by name, instead of the
      // anonymous 50-cell ranges. The division's own `cellIds` — and so its
      // own figures, summed below — are untouched either way: nesting adds a
      // way in, it does not re-partition the parent.
      if (group.named?.length) {
        for (const named of group.named) {
          const cellIds = [...named.cellIds]
          subsections.push({
            key: named.key,
            label: named.label,
            firstCellId: named.firstCellId,
            firstIndex: displayIndexByCellId.get(named.firstCellId) ?? group.firstIndex,
            cellIds,
            ...progressFor(cellIds),
          })
        }
        // The parent's figures still cover the WHOLE division, including any
        // cells no hand-set milestone reaches, so they are summed from the
        // division rather than from these sub-entries.
        const counts = progressFor(group.cellIds)
        progress.translated += counts.translated
        progress.validated += counts.validated
        progress.textTranslated += counts.textTranslated
        progress.audioRecorded += counts.audioRecorded
        progress.audioValidated += counts.audioValidated
        progress.total += counts.total
      } else {
        for (let offset = 0; offset < group.cellIds.length; offset += MILESTONE_SUBSECTION_SIZE) {
          const cellIds = group.cellIds.slice(offset, offset + MILESTONE_SUBSECTION_SIZE)
          const firstCellId = cellIds[0]
          const counts = progressFor(cellIds)
          progress.translated += counts.translated
          progress.validated += counts.validated
          progress.textTranslated += counts.textTranslated
          progress.audioRecorded += counts.audioRecorded
          progress.audioValidated += counts.audioValidated
          progress.total += counts.total
          subsections.push({
            key: `${group.milestone.key}:range:${firstCellId}`,
            label: `${offset + 1}–${offset + cellIds.length}`,
            firstCellId,
            firstIndex: displayIndexByCellId.get(firstCellId) ?? group.firstIndex,
            cellIds,
            ...counts,
          })
        }
      }
      return {
        key: group.milestone.key,
        label: group.milestone.label,
        shortLabel: group.milestone.shortLabel,
        kind: group.milestone.kind,
        firstCellId: group.firstCellId,
        firstIndex: group.firstIndex,
        cellIds: group.cellIds,
        ...progress,
        subsections,
      }
    })
    this.navigationProgressCache.set(ids, { structure: derived, flags, countStructural, entries })
    return { entries, milestoneByCellId: derived.milestoneByCellId }
  }

  private bumpCells(ids: Iterable<string>): void {
    this.allViewsCache = null
    for (const id of ids) {
      this.cellVersionById.set(id, ++this.versionCounter)
    }
  }

  private bumpAllCells(): void {
    this.bumpCells(this.order)
    this.fileVersion++
  }

  private emit(changedIds: Iterable<string>): void {
    if (this.batchDepth > 0) {
      const batched = (this.batchedCellIds ??= new Set<string>())
      for (const id of changedIds) batched.add(id)
      this.batchedList = true
      this.batchedAll = true
      return
    }
    this.emitCells(changedIds)
    this.emitList()
    this.emitAll()
  }

  private emitCells(changedIds: Iterable<string>): void {
    for (const id of changedIds) {
      const listeners = this.cellListeners.get(id)
      if (listeners) for (const listener of Array.from(listeners)) listener()
    }
  }

  private emitList(): void {
    if (this.batchDepth > 0) {
      this.batchedList = true
      return
    }
    for (const listener of Array.from(this.listListeners)) listener()
  }

  private emitAll(): void {
    if (this.batchDepth > 0) {
      this.batchedAll = true
      return
    }
    for (const listener of Array.from(this.allListeners)) listener()
  }
}

export interface UseActiveCellStoreOptions {
  projectId: string | null
  fileId: string | null
  username?: string
  requiredValidations?: number
  auditStats?: ReadonlyMap<string, CellAuditStats>
  /** AQU-2094: see `RuntimeContext.auditStatsComplete`. */
  auditStatsComplete?: boolean
  getToken?: (fileId: string) => Promise<string | null>
  enabled?: boolean
  /**
   * AQU-538: the active target LANE to render. `''` (default) pairs the
   * default-lane target for each cell — byte-identical to the pre-lane view.
   * Switching lane re-derives the view against that lane's target rows (all
   * lanes are already loaded, so no refetch is needed).
   */
  lane?: string
  /** AQU-1083: does this project count headings toward progress? Default yes. */
  countStructural?: boolean
  /** AQU-1422: reveal cells parked with "Hide cell" instead of dropping them
   *  from the display list. Default false. Only ever passed true for someone who
   *  may edit source text — see RuntimeContext.showHidden. */
  showHidden?: boolean
  /** AQU-2308: the file's hand-set milestones (`useFileMilestones`). Must be a
   *  stable array — see RuntimeContext.userMilestones. */
  userMilestones?: readonly FileMilestone[]
  /**
   * The `auditStats` the caller will pass once it has rendered this scan of
   * the outbox, or null when the scan does not change them
   * (`useCellsAuditStatsWithOverlay`). The store applies the answer together
   * with the pending overlay it derives from the same scan, as one
   * announcement. Without it the stats arrive a render later, through
   * `setRuntime`, and every whole-file subscriber is woken again for one
   * outbox change (AQU-2655).
   */
  auditStatsForOutbox?: (all: readonly OutboxRecord[]) => ReadonlyMap<string, CellAuditStats> | null
}

export interface UseActiveCellStoreResult {
  store: CellStore
  /** AQU-2889: the lane `store` is currently partitioned for, updated
   *  synchronously in the layout effect when `lane` changes. */
  viewLane: string
  revalidate: () => void
  /** Explicit recovery after a failed hard load. Unlike a soft revalidate,
   * this restores the loading state while no authoritative rows are present. */
  retry: () => void
  revalidateCell: (cellId: string) => void
  applyOptimisticTargetEdit: (cellId: string, patch: { value: string; valueHtml?: string; aiDrafted?: boolean; aiDraft?: AiDraftProvenance }) => void
  /** Bulk version of applyOptimisticTargetEdit — see CellStore.applyOptimisticTargetEdits. */
  applyOptimisticTargetEdits: (patches: { cellId: string; value: string; valueHtml?: string }[]) => void
  /** Round 7: optimistic TIMING/metadata patch — see CellStore.applyOptimisticCellTiming. */
  applyOptimisticCellTiming: (
    cellId: string,
    patch: { startMs?: number; endMs?: number; metadata?: Record<string, number | null> },
  ) => void
  loadProgress: { loaded: number; total: number | null } | null
  isLoading: boolean
  /** True while rows painted from the device cache are being brought up to
   *  date (the `?since=` delta or a full stream after the paint). */
  isRefreshing: boolean
  isError: boolean
}

// The lane grants of the last sync token minted in this tab, per user and
// project. A file's cached rows are keyed by those grants, so knowing them
// ahead of the next token lets that file paint while its token is minted.
// It only ever picks WHICH snapshot to try first: the token that arrives is
// still the one that decides whether the rows stay (see doFetch).
const lastGrantsVersionByProject = new Map<string, string>()

/** Test-only. */
export function clearLastGrantsVersions(): void {
  lastGrantsVersionByProject.clear()
}

export function useActiveCellStore(opts: UseActiveCellStoreOptions): UseActiveCellStoreResult {
  const {
    projectId,
    fileId,
    username = "local",
    requiredValidations = 1,
    auditStats = EMPTY_STATS,
    auditStatsComplete = false,
    getToken,
    enabled = true,
    lane = "",
    countStructural = true,
    showHidden = false,
    userMilestones = EMPTY_USER_MILESTONES,
  } = opts
  const store = useMemo(() => new CellStore(), [])
  const viewLane = useSyncExternalStore(store.subscribeViewLane, store.getViewLane, () => "")
  // Debug handle for the console and e2e probes. Published from an effect
  // rather than during render — render must stay free of external writes
  // (react-hooks/immutability). `store` is stable for the hook's lifetime, so
  // this runs once per mount.
  useEffect(() => {
    if (typeof window === "undefined") return
    ;(window as typeof window & { __cellStore?: CellStore }).__cellStore = store
  }, [store])
  const [loadProgress, setLoadProgress] = useState<UseActiveCellStoreResult["loadProgress"]>(null)
  const [isLoading, setIsLoading] = useState(false)
  // True from a cache paint until the fetch that brings it up to date ends.
  // `isLoading` stays false through it, since the editor is already usable.
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isError, setIsError] = useState(false)
  const projectRef = useRef(projectId)
  const fileRef = useRef(fileId)
  const enabledRef = useRef(enabled)
  const tokenFetcherRef = useRef(getToken)
  const generationRef = useRef(0)
  const inFlightRef = useRef(false)
  const tokenRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tokenAttemptsRef = useRef(0)
  const grantsVersionRef = useRef("")
  // Rows painted from the cache before their sync token arrived, kept only
  // while that token is still outstanding (see doFetch).
  const paintedAheadRef = useRef<{ pid: string; fid: string; grantsVersion: string } | null>(null)
  const usernameRef = useRef(username)
  usernameRef.current = username
  const cellFetchInFlightRef = useRef<Set<string>>(new Set())
  // I3: queue, don't drop. A second event.applied for a cell while its GET is
  // in flight marks it dirty; the in-flight fetch re-runs once when it lands.
  const cellRevalidateDirtyRef = useRef<Set<string>>(new Set())
  // Same idea for the file-level soft refetch (reconnect / focus resync).
  const pendingSoftRefetchRef = useRef(false)
  // Bounded retry after a delta/full fetch failure; fenced by generation.
  const fetchRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fetchRetryAttemptsRef = useRef(0)
  // Tauri offline read branch — this hook, not useCells.ts, is the ACTUAL
  // workspace cell list (AQU-538 comment at its ProjectWorkspace.tsx call
  // site). `store` here shadows the module's own `CellStore` local below, so
  // this holds the LiveStore instance under a distinct name throughout.
  const { store: offlineStore } = useOfflineStore()
  const offlineStoreRef = useRef(offlineStore)
  const auditStatsForOutboxRef = useRef(opts.auditStatsForOutbox)

  projectRef.current = projectId
  fileRef.current = fileId
  enabledRef.current = enabled
  tokenFetcherRef.current = getToken
  offlineStoreRef.current = offlineStore
  auditStatsForOutboxRef.current = opts.auditStatsForOutbox

  useLayoutEffect(() => {
    // AQU-538: `lane` flows through here; setRuntime re-partitions the loaded
    // rows against it on change (instant lane switch, no refetch). Running in
    // useLayoutEffect guarantees re-partitioning finishes before paint (AQU-2889)
    // and still runs before the (projectId, fileId, enabled) reload effect.
    store.setRuntime({ projectId, fileId, username, requiredValidations, auditStats, auditStatsComplete, lane, countStructural, showHidden, userMilestones })
  }, [auditStats, auditStatsComplete, countStructural, fileId, lane, projectId, requiredValidations, showHidden, userMilestones, store, username])

  // I4 cache hygiene: never persist optimistic values as server rows.
  // `applyOptimisticTargetEdit` mutates the target row in place (value under
  // the OLD eventId), so `toRows()` is only server-truthful while no shadow is
  // live. Skipping the write is chosen over re-deriving server rows because
  // the pre-edit row is not retained anywhere; the next shadow-free fetch
  // refreshes the cache and a stale-but-honest cache is repaired by the delta
  // on reload, whereas a poisoned one paints a rejected edit as saved.
  const persistCellsCache = useCallback((pid: string, fid: string, maxServerSeq?: number, projectEpoch?: number) => {
    if (store.hasOptimisticEdits()) return
    scheduleCellsCacheWrite(pid, fid, store.toRows(), maxServerSeq, projectEpoch, grantsVersionRef.current)
  }, [store])

  const doFetchRef = useRef<(soft?: boolean) => Promise<void>>(async () => {})
  const doFetch = useCallback(async (soft = false) => {
    const pid = projectRef.current
    const fid = fileRef.current
    const isEnabled = enabledRef.current
    const tokenFetcher = tokenFetcherRef.current
    if (fetchRetryTimerRef.current) {
      clearTimeout(fetchRetryTimerRef.current)
      fetchRetryTimerRef.current = null
    }
    if (!isEnabled || !pid || !fid) {
      paintedAheadRef.current = null
      store.reset(pid, fid)
      setLoadProgress(null)
      setIsLoading(false)
      setIsRefreshing(false)
      setIsError(false)
      return
    }
    // AQU-1068: a soft fetch asked for while another fetch is running is
    // QUEUED, not dropped. It used to be dropped — and on a big file the
    // initial stream holds the flight slot for seconds, which is exactly when
    // an insert's confirming refetch arrives. Dropping it left the new row
    // unconfirmed (so removal refused it as unsaved) until something unrelated
    // refetched. One flag, not a queue: every soft fetch means "catch up now",
    // so N requests collapse into one run after the current fetch finishes.
    if (soft && inFlightRef.current) {
      pendingSoftRefetchRef.current = true
      return
    }
    const gen = ++generationRef.current
    setLoadProgress(null)
    inFlightRef.current = true
    // A full fetch supersedes any queued soft one.
    if (!soft) pendingSoftRefetchRef.current = false
    // A full fetch is loading from the moment it is asked for, not from the
    // moment the sync token and the cache read (two async hops) resolve. The
    // project socket can open inside that window, and with zero rows and no
    // loading flag the editor then read "<file> is empty" for a frame — a
    // flash for people, and a gap with no busy region that let the Jev
    // readiness gate through onto a file still loading (QA job 1853).
    if (!soft) setIsLoading(true)

    // Tauri offline branch: an offline-ready project's cells live in the
    // local LiveStore `cells` table (kept live-synced by the Phase 3 sync
    // adapter), so a read is a synchronous local SQLite query — none of the
    // IDB cache / `?since=` delta / paginated-stream machinery below applies.
    // `resolveOfflineStore` returns null for every web request and for a
    // Tauri request whose project isn't fully downloaded, so this is a pure
    // no-op for the unchanged HTTP path. Still routes through
    // `clearConfirmedShadows`/`mergeProtectedRows` — the same guards the
    // online soft-refetch path uses below — because a local optimistic edit
    // can still be ahead of whatever's currently materialized in the `cells`
    // table (its outbox event may not have flushed into LiveStore yet).
    const offlineStoreLive = resolveOfflineStore(offlineStoreRef.current, pid)
    if (offlineStoreLive) {
      try {
        const startSeq = store.getWriteSeq()
        const rows = readOfflineFileCells(offlineStoreLive, pid, fid)
        if (generationRef.current !== gen) return
        store.clearConfirmedShadows(rows, startSeq)
        const { rows: kept } = store.mergeProtectedRows(rows, startSeq)
        store.replaceRows(kept, { full: true })
        store.setMaxServerSeq(null)
        store.setProjectEpoch(null)
        fetchRetryAttemptsRef.current = 0
        setIsError(false)
        setIsLoading(false)
        setIsRefreshing(false)
      } finally {
        if (generationRef.current === gen) inFlightRef.current = false
      }
      return
    }

    // The token is asked for first and awaited second: the cached file can
    // paint while the mint is in flight. The cache is keyed by the token's
    // lane grants, which are not known until it arrives, so the paint uses the
    // grants this user's last token for this project carried (in this tab) and
    // is thrown away below if the new token's differ.
    const tokenPromise: Promise<string | null> = (tokenFetcher ? tokenFetcher(fid) : Promise.resolve(null)).catch(() => null)
    const grantsKey = `${usernameRef.current}\u0000${pid}`
    let paintedAhead: string | null = null
    if (!soft) {
      const held = paintedAheadRef.current
      if (held && held.pid === pid && held.fid === fid && store.getCellCount() > 0) {
        // A retry after a failed mint: the rows are already up, and may carry
        // an edit made since. Leave them be.
        paintedAhead = held.grantsVersion
      } else {
        paintedAheadRef.current = null
        const expected = lastGrantsVersionByProject.get(grantsKey)
        if (expected !== undefined) {
          store.reset(pid, fid)
          const cached = await readCellsCache(pid, fid, expected)
          if (generationRef.current !== gen) return
          if (cached && cached.rows.length > 0) {
            store.replaceRows(cached.rows, { full: true, maxServerSeq: cached.maxServerSeq ?? null })
            store.setProjectEpoch(cached.projectEpoch ?? null)
            setIsLoading(false)
            setIsRefreshing(true)
            paintedAhead = expected
            paintedAheadRef.current = { pid, fid, grantsVersion: expected }
          }
        }
      }
    }

    const token = await tokenPromise
    if (generationRef.current !== gen) return
    if (!token) {
      const attempt = ++tokenAttemptsRef.current
      inFlightRef.current = false
      if (attempt >= 6) {
        setIsError(true)
        setIsLoading(false)
        setIsRefreshing(false)
        return
      }
      const delay = Math.min(4000, 250 * 2 ** (attempt - 1))
      if (tokenRetryRef.current) clearTimeout(tokenRetryRef.current)
      tokenRetryRef.current = setTimeout(() => {
        tokenRetryRef.current = null
        if (generationRef.current === gen) void doFetchRef.current(soft)
      }, delay)
      return
    }
    tokenAttemptsRef.current = 0
    grantsVersionRef.current = grantsVersionFromSyncToken(token)
    lastGrantsVersionByProject.set(grantsKey, grantsVersionRef.current)
    paintedAheadRef.current = null

    let usedCache = false

    if (!soft && paintedAhead === grantsVersionRef.current) {
      // The rows painted ahead of the token are the ones this token unlocks.
      usedCache = true
    } else if (!soft) {
      store.reset(pid, fid)
      const cached = await readCellsCache(pid, fid, grantsVersionRef.current)
      if (generationRef.current !== gen) return
      if (cached && cached.rows.length > 0) {
        store.replaceRows(cached.rows, { full: true, maxServerSeq: cached.maxServerSeq ?? null })
        store.setProjectEpoch(cached.projectEpoch ?? null)
        setIsLoading(false)
        // AQU-1365 review: the paint is a whole file but maybe a stale one;
        // a reader that must not act on stale rows waits for this to clear.
        setIsRefreshing(true)
        usedCache = true
      } else {
        store.setMaxServerSeq(null)
        store.setProjectEpoch(null)
        setIsLoading(true)
        setIsRefreshing(false)
      }
    }

    const effectiveSoft = soft || usedCache
    setIsError(false)
    let paintTimer: ReturnType<typeof setTimeout> | undefined
    try {
      const since = store.getMaxServerSeq()
      // AQU-943: a cursor whose incarnation is unknown (cache entry written
      // before the epoch existed) cannot be validated against a wipe + re-
      // create, so it is not trusted — one full stream re-mints both.
      const epoch = store.getProjectEpoch()
      if (since !== null && epoch !== null) {
        const deltaStartSeq = store.getWriteSeq()
        const result = await fetchCellsDelta(pid, fid, since, token, undefined, epoch)
        if (generationRef.current !== gen) return
        if (result.kind === "delta") {
          let nextWatermark = result.maxServerSeq
          // The server answered with a delta rather than a resync, so it
          // confirmed the cursor's incarnation; pre-AQU-943 servers report
          // none — hold the epoch we already had.
          const nextEpoch = result.projectEpoch ?? epoch
          store.setProjectEpoch(nextEpoch)
          if (result.changedCellIds.length > 0) {
            store.clearConfirmedShadows(result.cells, deltaStartSeq)
            const merged = mergeCellsDelta(store.toRows(), result.changedCellIds, result.cells)
            const { rows: kept, discardedCellIds } = store.mergeProtectedRows(merged, deltaStartSeq)
            store.replaceRows(kept, { changedCellIds: result.changedCellIds, maxServerSeq: discardedCellIds.size > 0 ? since : nextWatermark })
            if (discardedCellIds.size > 0) nextWatermark = since
            persistCellsCache(pid, fid, nextWatermark, nextEpoch ?? undefined)
          } else if (result.maxServerSeq !== since) {
            store.setMaxServerSeq(result.maxServerSeq)
            persistCellsCache(pid, fid, result.maxServerSeq, nextEpoch ?? undefined)
          }
          fetchRetryAttemptsRef.current = 0
          setIsLoading(false)
          setIsRefreshing(false)
          return
        }
      }

      const buffer: CellRow[] = []
      const hardRows: CellRow[] = []
      // Every page contains complete rows; coalesce their publication while
      // keeping soft refetches atomic and preserving in-flight local edits.
      let paintedFirstPage = false
      let lastPaintAt = 0
      const paintRows = () => {
        if (paintTimer) clearTimeout(paintTimer)
        paintTimer = undefined
        if (generationRef.current !== gen) return
        paintedFirstPage = true
        lastPaintAt = Date.now()
        store.replaceRows(store.mergeProtectedRows(hardRows, startSeq).rows, { full: true })
      }
      const pushRows = (rows: CellRow[]): boolean | void => {
        if (generationRef.current !== gen) return false
        if (rows.length === 0) return
        if (effectiveSoft) {
          for (const row of rows) buffer.push(row)
          return
        }
        for (const row of rows) hardRows.push(row)
        const remaining = PAINT_COALESCE_MS - (Date.now() - lastPaintAt)
        if (!paintedFirstPage || remaining <= 0) paintRows()
        else paintTimer ??= setTimeout(paintRows, remaining)
      }

      const startSeq = store.getWriteSeq()
      let streamMaxSeq: number | null = null
      // AQU-943: incarnation of `streamMaxSeq`, taken from the same first page
      // so cursor and epoch always describe the same snapshot.
      let streamEpoch: number | null = null
      let streamTorn = false
      let cursorSeen = false
      const trackStreamMeta = () => {
        let sideFirst: number | null = null
        let sideSeen = false
        return (meta: { maxServerSeq?: number | null; projectEpoch?: number | null }) => {
          const value = typeof meta.maxServerSeq === "number" ? meta.maxServerSeq : null
          if (!cursorSeen) {
            cursorSeen = true
            streamMaxSeq = value
            streamEpoch = typeof meta.projectEpoch === "number" ? meta.projectEpoch : null
          }
          if (!sideSeen) {
            sideSeen = true
            sideFirst = value
          } else if (value !== sideFirst) {
            streamTorn = true
          }
        }
      }

      let loaded = 0
      let total: number | null = null
      const track = trackStreamMeta()
      setLoadProgress({ loaded, total })
      await streamFileCells(pid, fid, token, (rows) => {
        if (generationRef.current !== gen) return false
        // Count source and target entries together, matching the worker total.
        loaded += rows.length
        setLoadProgress({ loaded, total })
        return pushRows(rows)
      }, undefined, (meta) => {
        track(meta)
        total = typeof meta.total === "number" && Number.isFinite(meta.total) ? meta.total : null
      }, undefined, true)
      if (generationRef.current !== gen) return

      let discardedProtected = false
      if (effectiveSoft) {
        store.clearConfirmedShadows(buffer, startSeq)
        const { rows: kept, discardedCellIds } = store.mergeProtectedRows(buffer, startSeq)
        discardedProtected = discardedCellIds.size > 0
        store.replaceRows(kept, { full: true })
      } else {
        // AQU-1068: the hard path replaces EVERY row, and a cold-cache open of
        // a big file streams for seconds — long enough for someone to insert a
        // cell mid-stream. The stream's rows were read before that insert
        // projected, so an unprotected replace silently drops the new row from
        // this tab (the server already has it). Same merge as the soft path:
        // rows written after the stream began survive, and the chain re-walk
        // inside mergeProtectedRows puts an inserted row where its anchor
        // says. `reset()` cleared the floors when this fetch began, so a floor
        // above startSeq here can only mean a write made during the stream.
        store.clearConfirmedShadows(hardRows, startSeq)
        const { rows: kept, discardedCellIds } = store.mergeProtectedRows(hardRows, startSeq)
        discardedProtected = discardedCellIds.size > 0
        store.replaceRows(kept, { full: true })
      }

      const watermark = streamTorn || discardedProtected ? null : streamMaxSeq
      const watermarkEpoch = watermark === null ? null : streamEpoch
      store.setMaxServerSeq(watermark)
      store.setProjectEpoch(watermarkEpoch)
      persistCellsCache(pid, fid, watermark ?? undefined, watermarkEpoch ?? undefined)
      fetchRetryAttemptsRef.current = 0
      setIsLoading(false)
      setIsRefreshing(false)
    } catch (err) {
      if (generationRef.current !== gen) return
      console.warn("[useActiveCellStore] fetch failed:", err)
      setIsError(true)
      setIsLoading(false)
      setIsRefreshing(false)
      // Bounded retry chain (3 attempts, 2s/5s/10s). Previously a failed
      // delta/full fetch left the page on the cache paint with no retry. The
      // timer is fenced by generation and cleared by any newer doFetch, and
      // the attempt counter only resets on success, so it cannot loop.
      const attempt = fetchRetryAttemptsRef.current
      if (attempt < FETCH_RETRY_DELAYS_MS.length) {
        fetchRetryAttemptsRef.current = attempt + 1
        fetchRetryTimerRef.current = setTimeout(() => {
          fetchRetryTimerRef.current = null
          if (generationRef.current === gen) void doFetchRef.current(effectiveSoft)
        }, FETCH_RETRY_DELAYS_MS[attempt])
      }
    } finally {
      if (paintTimer) clearTimeout(paintTimer)
      if (generationRef.current === gen) {
        setLoadProgress(null)
        inFlightRef.current = false
        if (pendingSoftRefetchRef.current) {
          pendingSoftRefetchRef.current = false
          void doFetchRef.current(true)
        }
      }
    }
  }, [persistCellsCache, store])
  doFetchRef.current = doFetch

  useEffect(() => {
    if (tokenRetryRef.current) {
      clearTimeout(tokenRetryRef.current)
      tokenRetryRef.current = null
    }
    store.reset(projectId, fileId)
    void doFetch()
    return () => {
      // A tab switch must persist the last complete tuple before the old
      // file's store is reset for the next scope.
      if (projectId && fileId) void flushCellsCacheWrites(projectId, fileId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, fileId, enabled])

  useEffect(() => {
    if (typeof window === "undefined") return
    const flushAll = () => { void flushCellsCacheWrites() }
    window.addEventListener("pagehide", flushAll)
    // The desktop quit keeps the window visible until the process exits.
    window.addEventListener(FLUSH_PENDING_EDITS_EVENT, flushAll)
    return () => {
      window.removeEventListener("pagehide", flushAll)
      window.removeEventListener(FLUSH_PENDING_EDITS_EVENT, flushAll)
    }
  }, [])

  useEffect(() => {
    if (!enabled || !projectId || !fileId) {
      store.setPendingOverlay(new Map())
      store.setPendingProgressEventIds([])
      return
    }
    const activeProjectId = projectId
    const activeFileId = fileId
    const activeLane = lane
    let cancelled = false
    async function refresh() {
      const all = await peekOutboxShared(2000)
      if (cancelled) return
      const next = new Map<string, PendingOverlay>()
      const outboxEditAt = new Map<string, number>()
      const pendingProgressEventIds: string[] = []
      for (const record of all) {
        if (record.event.projectId !== activeProjectId || record.event.fileId !== activeFileId) continue
        const kind = record.event.kind
        const payload = record.event.payload as {
          value?: string
          valueHtml?: string
          ai_suggestion?: true
          ai_draft?: AiDraftProvenance
          targetLang?: string
        }
        const eventLane = typeof payload.targetLang === "string" ? payload.targetLang : ""
        const laneScoped = kind.startsWith("target.cell.")
          || kind === "cell.validate"
          || kind === "cell.unvalidate"
        if (laneScoped && eventLane !== activeLane) continue
        const failed = (record.status ?? "pending") === "failed"
        if (!failed && (
          kind.startsWith("source.cell.") ||
          kind.startsWith("target.cell.") ||
          kind === "cell.validate" ||
          kind === "cell.unvalidate"
        )) {
          pendingProgressEventIds.push(record.event.id)
        }
        if (kind !== "target.cell.commit" && kind !== "target.cell.create") continue
        const cellId = record.event.cellId
        if (!cellId) continue
        if (failed) {
          if (typeof payload.value === "string") store.clearOptimisticIfValue(cellId, payload.value)
          continue
        }
        if (typeof payload.value !== "string") continue
        next.set(cellId, {
          value: payload.value,
          valueHtml: payload.valueHtml,
          eventId: record.event.id,
          aiDrafted: payload.ai_suggestion === true,
          aiDraft: payload.ai_suggestion === true ? payload.ai_draft : undefined,
          targetLang: eventLane,
        })
        outboxEditAt.set(cellId, record.event.clientTs)
      }
      // Desktop: edits to an offline-ready project wait in LiveStore's queue
      // instead of the outbox. Without them a relaunch while offline shows
      // blank or old text, and the next edit chains on a superseded head. Their
      // ids stay out of pendingProgressEventIds: progress looks those up in the
      // outbox, finds nothing, and takes them for already sent.
      const queued = offlineStore ? readQueuedTargetCommits(offlineStore, activeProjectId, activeFileId) : []
      for (const { id, cellId, clientTs, payload } of queued) {
        const eventLane = payload.targetLang ?? ""
        if (eventLane !== activeLane || typeof payload.value !== "string") continue
        // The outbox can hold a later edit of the same cell.
        if ((outboxEditAt.get(cellId) ?? -Infinity) > clientTs) continue
        const aiDrafted = payload.ai_suggestion === true
        next.set(cellId, {
          value: payload.value,
          valueHtml: payload.valueHtml,
          eventId: id,
          aiDrafted,
          aiDraft: aiDrafted ? payload.ai_draft : undefined,
          targetLang: eventLane,
        })
      }
      const auditStats = auditStatsForOutboxRef.current?.(all) ?? null
      store.batch(() => {
        store.setPendingState(next, pendingProgressEventIds)
        if (auditStats) store.applyAuditStats(auditStats)
      })
    }
    void refresh()
    const unsub = subscribeToOutbox(refresh)
    const unsubQueue = offlineStore
      ? subscribeToQueuedTargetCommits(offlineStore, activeProjectId, activeFileId, () => { void refresh() })
      : undefined
    return () => {
      cancelled = true
      unsub()
      unsubQueue?.()
    }
  }, [enabled, fileId, lane, offlineStore, projectId, store])

  // Tauri offline reactivity: doFetch()/revalidateCell() only re-read the
  // local `cells` table when something calls them (mount, focus regain, a
  // known local write). The Phase 3 sync adapter can also write into that
  // table on its own — an incoming remote commit, or this device's own
  // queued write finally materializing — with nothing else in this hook to
  // notice. This subscription closes that gap for an offline-ready project.
  useEffect(() => {
    const readyStore = resolveOfflineStore(offlineStore, projectId)
    if (!enabled || !readyStore || !projectId || !fileId) return
    return subscribeToOfflineFileCells(readyStore, projectId, fileId, () => { void doFetch(true) })
  }, [projectId, fileId, enabled, offlineStore, doFetch])

  // A refused offline edit the user discarded never reaches the `cells` table,
  // so nothing above would retire its optimistic shadow — the discarded text
  // would stay on screen as if saved.
  useEffect(() => {
    const readyStore = resolveOfflineStore(offlineStore, projectId)
    if (!enabled || !readyStore || !projectId || !fileId) return
    return subscribeToDiscardedOfflineCommits(readyStore, projectId, fileId, (cellId, value) => {
      if (store.clearOptimisticIfValue(cellId, value)) void doFetch(true)
    })
  }, [projectId, fileId, enabled, offlineStore, store, doFetch])

  useEffect(() => () => {
    if (tokenRetryRef.current) clearTimeout(tokenRetryRef.current)
    if (fetchRetryTimerRef.current) clearTimeout(fetchRetryTimerRef.current)
  }, [])

  useEffect(() => {
    if (typeof window === "undefined") return
    return subscribeWindowRegainedFocus(() => { void doFetch(true) })
  }, [doFetch])

  const revalidate = useCallback(() => {
    void doFetch(true)
  }, [doFetch])

  const retry = useCallback(() => {
    void doFetch(false)
  }, [doFetch])

  const refreshCellsCacheFromStore = useCallback((maxServerSeq?: number) => {
    const pid = projectRef.current
    const fid = fileRef.current
    if (!pid || !fid) return
    persistCellsCache(
      pid,
      fid,
      maxServerSeq ?? store.getMaxServerSeq() ?? undefined,
      store.getProjectEpoch() ?? undefined,
    )
  }, [persistCellsCache, store])

  const revalidateCellRef = useRef<(cellId: string) => void>(() => {})
  const revalidateCell = useCallback((cellId: string) => {
    const pid = projectRef.current
    const fid = fileRef.current
    const isEnabled = enabledRef.current
    if (!isEnabled || !pid || !fid) return

    // Tauri offline branch: a LiveStore read for this one cellId is
    // synchronous, so this skips fetchCellsByIds and the in-flight/retry
    // bookkeeping built around its async network call entirely.
    const offlineStoreLive = resolveOfflineStore(offlineStoreRef.current, pid)
    if (offlineStoreLive) {
      const startSeq = store.getWriteSeq()
      const rows = readOfflineFileCells(offlineStoreLive, pid, fid).filter((r) => r.cellId === cellId)
      store.clearConfirmedShadows(rows, startSeq)
      store.replaceRowsForCell(cellId, rows)
      refreshCellsCacheFromStore()
      return
    }

    const tokenFetcher = tokenFetcherRef.current
    if (!tokenFetcher) return
    if (cellFetchInFlightRef.current.has(cellId)) {
      cellRevalidateDirtyRef.current.add(cellId)
      return
    }
    cellFetchInFlightRef.current.add(cellId)
    const gen = generationRef.current
    let exhaustedByDiscard = false
    void (async () => {
      try {
        const token = await tokenFetcher(fid)
        if (!token) return
        for (let attempt = 0; attempt < 2; attempt++) {
          if (generationRef.current !== gen) return
          const startSeq = store.getWriteSeq()
          const rows = await fetchCellsByIds(pid, fid, [cellId], token)
          if (generationRef.current !== gen) return
          if (projectRef.current !== pid || fileRef.current !== fid) return
          const floor = store.getFreshnessFloor(cellId)
          if (floor !== undefined && floor > startSeq) {
            exhaustedByDiscard = true
            continue
          }
          exhaustedByDiscard = false
          store.batch(() => {
            store.clearConfirmedShadows(rows, startSeq)
            store.markCellFresh(cellId)
            store.replaceRowsForCell(cellId, rows)
          })
          refreshCellsCacheFromStore()
          return
        }
      } catch {
        exhaustedByDiscard = false
        if (generationRef.current === gen) void doFetch(true)
      } finally {
        cellFetchInFlightRef.current.delete(cellId)
        const dirty = cellRevalidateDirtyRef.current.delete(cellId)
        if (
          (exhaustedByDiscard || dirty) &&
          generationRef.current === gen &&
          projectRef.current === pid &&
          fileRef.current === fid
        ) {
          revalidateCellRef.current(cellId)
        }
      }
    })()
  }, [doFetch, refreshCellsCacheFromStore, store])
  revalidateCellRef.current = revalidateCell

  const applyOptimisticTargetEdit = useCallback((cellId: string, patch: { value: string; valueHtml?: string; aiDrafted?: boolean; aiDraft?: AiDraftProvenance }) => {
    store.applyOptimisticTargetEdit(cellId, patch)
  }, [store])

  const applyOptimisticTargetEdits = useCallback((patches: { cellId: string; value: string; valueHtml?: string }[]) => {
    store.applyOptimisticTargetEdits(patches)
  }, [store])

  const applyOptimisticCellTiming = useCallback(
    (cellId: string, patch: { startMs?: number; endMs?: number; metadata?: Record<string, number | null> }) => {
      store.applyOptimisticCellTiming(cellId, patch)
    },
    [store],
  )

  useEffect(() => {
    if (typeof window === "undefined") return
    const snapshotHandle = window as typeof window & {
      __aquillaMemorySnapshot?: () => ReturnType<CellStore["getMemorySnapshot"]>
    }
    snapshotHandle.__aquillaMemorySnapshot = () => {
      const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number; totalJSHeapSize?: number } })
        .memory
      const root = document.querySelector("[data-aquilla-editor-root]") ?? document
      const rowCount = root.querySelectorAll("[data-cell-id][data-index]").length
      const prosemirrorCount = root.querySelectorAll(".ProseMirror").length
      const expandedCellCount = root.querySelectorAll('[data-cell-expanded="true"]').length
      const mountedDetailTabs = Array.from(root.querySelectorAll<HTMLElement>("[data-cell-detail-tab]"))
        .map((el) => el.dataset.cellDetailTab)
        .filter(Boolean)
      const nodeCount = document.getElementsByTagName("*").length
      const rowRenderMap = (window as typeof window & { __perfRowRenders?: Map<string, number> }).__perfRowRenders
      const diagnostics = window as typeof window & {
        __aquillaAlignmentModelBuilt?: boolean
        __aquillaBtGenerationInFlight?: number
      }
      return store.getMemorySnapshot({
        usedJSHeapMB: memory?.usedJSHeapSize ? +(memory.usedJSHeapSize / 1048576).toFixed(1) : null,
        totalJSHeapMB: memory?.totalJSHeapSize ? +(memory.totalJSHeapSize / 1048576).toFixed(1) : null,
        domNodes: nodeCount,
        mountedRows: rowCount,
        prosemirrorEditors: prosemirrorCount,
        expandedCellCount,
        mountedDetailTab: mountedDetailTabs[0] ?? null,
        mountedDetailTabs,
        alignmentModelBuilt: Boolean(diagnostics.__aquillaAlignmentModelBuilt),
        btGenerationInFlight: diagnostics.__aquillaBtGenerationInFlight ?? 0,
        rowRenderCounters: rowRenderMap?.size ?? null,
      })
    }
    return () => {
      if (snapshotHandle.__aquillaMemorySnapshot) delete snapshotHandle.__aquillaMemorySnapshot
    }
  }, [store])

  return { store, viewLane, revalidate, retry, revalidateCell, applyOptimisticTargetEdit, applyOptimisticTargetEdits, applyOptimisticCellTiming, loadProgress, isLoading, isRefreshing, isError }
}

/**
 * Anchor a store read to a version counter so the React Compiler keys the
 * surrounding memo on the version. The compiler infers memoization deps from
 * the values REFERENCED in the computation and DISCARDS manual dep arrays —
 * `useMemo(() => store.read(), [store, version])` compiles to a cache guarded
 * only by `store`, so the read is frozen at its mount-time value and the row
 * stays stale forever while the store (and footer) move on. Routing every
 * version-keyed read through this function makes the version an operand the
 * compiler must track.
 */
export function readAtVersion<T>(version: number, read: () => T): T {
  if (Number.isNaN(version)) throw new Error("unreachable: version counters are integers")
  return read()
}

export function useCellIds(store: CellStore, orderedBy?: OrderedBy, mediaLayer = false): readonly string[] {
  const version = useSyncExternalStore(store.subscribeList, store.getListVersion, () => 0)
  return useMemo(
    () => readAtVersion(version, () => store.getCellIdsForLens(orderedBy, mediaLayer)),
    [mediaLayer, orderedBy, store, version],
  )
}

export function useCellView(store: CellStore, cellId: string): CellViewModel | null {
  const subscribe = useCallback((listener: () => void) => store.subscribeCell(cellId, listener), [store, cellId])
  const getSnapshot = useCallback(() => store.getCellVersion(cellId), [store, cellId])
  const version = useSyncExternalStore(subscribe, getSnapshot, () => 0)
  return useMemo(() => readAtVersion(version, () => store.getCellView(cellId)), [cellId, store, version])
}

/**
 * How long a whole-file subscriber waits before it is told the store changed.
 * See `useCellStoreVersion`.
 */
export const WHOLE_FILE_NOTIFY_MS = 32

/**
 * `store.subscribeAll`, told at most once per `WHOLE_FILE_NOTIFY_MS`.
 * Exported for the test that pins the property.
 */
export function subscribeAllCoalesced(store: Pick<CellStore, "subscribeAll">, listener: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const unsubscribe = store.subscribeAll(() => {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      listener()
    }, WHOLE_FILE_NOTIFY_MS)
  })
  return () => {
    unsubscribe()
    if (timer !== null) clearTimeout(timer)
  }
}

/**
 * The store's whole-file version, for components that derive something from
 * EVERY cell (the workspace, the table shell).
 *
 * AQU-2654: such a component re-renders its whole tree, so it is told about a
 * burst of store changes once, a couple of frames later, instead of once per
 * mutation. One commit mutates the store five or six times (the optimistic
 * edit, the pending overlay per outbox change, the applied rows, the audit
 * diff), usually next to a React state update for the same event; each
 * synchronous notification was its own full render, and a second one when the
 * state update rendered. Waiting lets the state update's render read the new
 * version (the snapshot is always live — only the wake-up is late), so the
 * two become one. Rows are NOT affected: they subscribe per cell
 * (`useCellView`) and to the list (`useCellIds`), both told synchronously, so
 * an edit still shows in its row at once.
 */
export function useCellStoreVersion(store: CellStore): number {
  const subscribe = useCallback((listener: () => void) => subscribeAllCoalesced(store, listener), [store])
  return useSyncExternalStore(subscribe, store.getAllVersion, () => 0)
}

export function useCellStoreViews(store: CellStore): CellViewModel[] {
  const version = useCellStoreVersion(store)
  return useMemo(() => readAtVersion(version, () => store.getAllCellViews()), [store, version])
}

function summaryCastName(metadata: CellData["metadata"]): { castName?: string } {
  const raw = metadata?.cast_name
  const name = typeof raw === "string" ? raw.trim() : ""
  return name ? { castName: name } : {}
}

function summaryMsgctxt(metadata: CellData["metadata"]): { msgctxt?: string } {
  const po = metadata?.po
  const raw = po && typeof po === "object" ? (po as { msgctxt?: unknown }).msgctxt : undefined
  return typeof raw === "string" && raw ? { msgctxt: raw } : {}
}

function deriveStatus(translated: string, validated: boolean): CellData["status"] {
  if (!translated || !translated.trim()) return "empty"
  return validated ? "validated" : "unvalidated"
}

function deriveValidationStatus(
  status: CellData["status"],
  activeValidators: string[],
  username: string,
  requiredValidations: number,
): CellData["validationStatus"] {
  if (status === "empty") return "empty"
  if (activeValidators.length === 0) return status === "validated" ? "full-others" : "none"
  if (activeValidators.length >= requiredValidations) {
    return activeValidators.includes(username) ? "full-self" : "full-others"
  }
  return activeValidators.includes(username) ? "self" : "others"
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function waiversEqual(a: readonly RuleWaiver[], b: readonly RuleWaiver[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].ruleId !== b[i].ruleId || a[i].reason !== b[i].reason
      || a[i].waivedAt !== b[i].waivedAt || a[i].waivedBy !== b[i].waivedBy) return false
  }
  return true
}

/** AQU-2296: two `username -> timestamp` records, compared by value. */
function sameStampRecord(
  a: Record<string, number> | undefined,
  b: Record<string, number> | undefined,
): boolean {
  if (a === b) return true
  const left = a ?? {}
  const right = b ?? {}
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => left[key] === right[key])
}

function auditStatsEqual(a: CellAuditStats | undefined, b: CellAuditStats | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  // AQU-2654: `editCount`, `contentHash` and `lastEditAt` are deliberately
  // not compared. No view is built from them (buildCellData reads the
  // validators, their stamps and the waivers), and they are exactly the
  // fields on which the entry derived from an applied commit differs from the
  // optimistic overlay it replaces — which bumped the cell, and re-rendered
  // the workspace, to draw the same thing again.
  return (
    a.lastEditEventId === b.lastEditEventId &&
    sameStringArray(a.activeValidators, b.activeValidators) &&
    // AQU-2296: a re-validation on the SAME head moves one person's
    // `decided_ts` forward without changing the name set, so the stamps have
    // to be compared or the popover would keep showing the older date.
    sameStampRecord(a.validatorDecidedTs, b.validatorDecidedTs) &&
    waiversEqual(a.waivers, b.waivers)
  )
}

/**
 * Cell ids whose audit-stats entry actually changed between two stats maps.
 * Targeted single-cell refetches produce a `new Map(prev)` that shares entry
 * references for every untouched cell, so the `prevStats === nextStats` fast
 * path skips them in O(1) and only the genuinely-changed cell is value-compared
 * — keeping the per-cell emit set small even on Bible-sized files.
 */
function diffChangedAuditCellIds(
  prev: ReadonlyMap<string, CellAuditStats>,
  next: ReadonlyMap<string, CellAuditStats>,
): Set<string> {
  const changed = new Set<string>()
  if (prev === next) return changed
  for (const [id, nextStats] of next) {
    const prevStats = prev.get(id)
    if (prevStats === nextStats) continue
    if (!auditStatsEqual(prevStats, nextStats)) changed.add(id)
  }
  for (const id of prev.keys()) {
    if (!next.has(id)) changed.add(id)
  }
  return changed
}

function symmetricChangedKeys<T>(
  a: ReadonlyMap<string, T>,
  b: ReadonlyMap<string, T>,
  equal: (a: T, b: T) => boolean,
): Set<string> {
  const changed = new Set<string>()
  for (const [key, av] of a) {
    const bv = b.get(key)
    if (bv === undefined || !equal(av, bv)) changed.add(key)
  }
  for (const key of b.keys()) if (!a.has(key)) changed.add(key)
  return changed
}

function navigationStartMs(source: CellRow | undefined, target: CellRow | undefined): number | undefined {
  return typeof source?.startMs === "number" ? source.startMs
    : typeof target?.startMs === "number" ? target.startMs : undefined
}

function validationContribution(audit: CellAuditStats | undefined, target: CellRow | undefined, threshold: number) {
  const endorsements = audit ? audit.activeValidators.length : Math.max(0, target?.endorsementCount ?? 0)
  const authoritative = audit !== undefined || target?.endorsementCount !== undefined
  return { endorsements, validated: authoritative ? endorsements >= threshold : Boolean(target?.validated) }
}

function sectionLabelFromCanonical(ref: string): string {
  const colonIdx = ref.indexOf(":")
  return (colonIdx >= 0 ? ref.slice(0, colonIdx) : ref).trim()
}

function legacySectionKey(label: string): string {
  const match = label.trim().match(/^([1-3]?[A-Z]{2,3})\s+(\d+)$/i)
  if (!match) return label
  const book = match[1].toUpperCase()
  return book === "OBS"
    ? `story:OBS:${Number(match[2])}`
    : `scripture:${book}:${Number(match[2])}`
}

function footnoteScopeKey(fileId: string, canonical: string | null, section: string): string {
  if (canonical) {
    const parsed = parseFootnoteChapterScope(canonical)
    if (parsed) return `${fileId}:${parsed}`
  }
  return `${fileId}:${section || "__file__"}`
}

function parseFootnoteChapterScope(value: string): string | null {
  const canonical = value.match(/\b([1-3]?\s?[A-Z][A-Z0-9]{1,4})\s+(\d+):\d+/i)
  if (canonical) return `${canonical[1].replace(/\s+/g, "").toUpperCase()}:${canonical[2]}`
  const chapterOnly = value.match(/\b(\d+):\d+\b/)
  if (chapterOnly) return `chapter:${chapterOnly[1]}`
  return null
}

function roughBytes(value: string | null | undefined): number {
  return value ? value.length * 2 : 0
}
