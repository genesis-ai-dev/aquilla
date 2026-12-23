// Per-cell precondition resolution against the live projection (AQU-533 §3).
//
// A changeset pins, per target cell, the exact state it was planned against:
//   - targetHeadEventId — the current target chain head (parentId for the new
//     target.cell.commit); null when no target row exists yet.
//   - sourceEventId — the current source-side cells.event_id (the AD-9 pin
//     stamped into the compiled commit's payload.sourceEventId).
// Commit re-resolves these and returns plan_stale on any drift — Aquilla never
// silently recomputes and applies something other than what was approved.
//
// AQU-538 lanes: target rows are keyed (cell, target_lang), so preconditions
// are lane-qualified — each requested (fileId, cellId, laneId) resolves the
// head of ITS lane only ('' / absent = the default lane). The source pin is
// lane-independent (one shared source per cell), and `targetExists` reports
// whether ANY lane has a target row (existence callers like LinkMedia don't
// care which lane).
//
// This mirrors the same reads route.ts prefetches (prefetchSourceEventIds for
// the source pin; the target head is cells.event_id where side='target').

import { cellKey, laneCellKey } from './commands'
import { wireLegacyTagSql } from '../../../db/shared/lane-sql'
import {
  loadProjectVirtualSourceFiles,
  virtualSourcePinHash,
  type ManifestR2Bucket,
} from '../../../db/shared/virtual-source-store'
import { selectByCellKeys } from '../lib/cell-key-lookup'
import { carriesHumanText, isMachineText } from './event-origin'

export interface CellPrecondition {
  fileId: string
  cellId: string
  /** Target-language lane this precondition pins ('' / absent = default lane). */
  laneId?: string
  /** Current target chain head IN THIS LANE, or null if no such target row. */
  targetHeadEventId: string | null
  /** Current source-side event_id (AD-9 pin), or null if no source cell. */
  sourceEventId: string | null
}

/** Live per-cell state for a set of (fileId, cellId, laneId) triples. */
export interface CellState {
  /** Target chain head in the requested lane, or null. */
  targetHeadEventId: string | null
  sourceEventId: string | null
  sourceExists: boolean
  /** True when ANY lane has a target row for this cell (lane-independent). */
  targetExists: boolean
  /** AQU-1184: the requested lane's target head is an UNREVIEWED machine draft
   *  (`cells.ai_drafted = 1`, AQU-292). A human target commit or a validation
   *  clears the marker, so this is true only while nobody has reviewed the
   *  text. The Agent API refuses to stage a validation over it — see
   *  prepareEmitEvents. Null when no target row exists in the lane. */
  targetAiDrafted: boolean | null
  /** Current target text in the requested lane — the text an approver is being
   *  asked to endorse (AQU-1184 guardrail 2). Null when no target row. */
  targetValue: string | null
  /** AQU-1426: whether the cell is currently PARKED ("Hide cell", AQU-1422).
   *  Read off the shared SOURCE row, because that is the only row that carries
   *  the flag — hiding is per cell, not per lane. Null when no source row
   *  exists (there is no cell to have a visibility). */
  sourceHidden: boolean | null
  /** AQU-2459 Phase B: 122-bit normalized source content hash for virtual
   *  source files (from `virtualSourcePinHash`), stamped onto compiled
   *  `target.cell.commit` events so future upstream revisions only flag
   *  genuinely changed cells as stale. Null for non-virtual or missing cells. */
  sourceContentHash: string | null
}

interface CellRow {
  file_id: string
  cell_id: string
  side: string
  target_lang: string | null
  lane_id: string | null
  event_id: string
  ai_drafted: number | null
  value: string | null
  hidden_at?: number | null
}

/** Resolve current source + lane-qualified target head event ids for the given
 *  cells. The returned map is keyed by laneCellKey(fileId, cellId, laneId).
 *
 *  AQU-2459 Phase B: pass `r2` (`env.SNAPSHOTS`) so files with
 *  `files.source_virtual = TRUE` (which store zero `side = 'source'` rows in
 *  Postgres `cells` except sparse manual overlays) resolve their live source
 *  existence, head `event_id`, `hidden_at`, and `sourceContentHash` from the
 *  isolate-cached R2 revision manifest merged with any sparse Postgres overlay. */
export async function resolveCellStates(
  db: AquillaDb,
  projectId: string,
  cells: readonly { fileId: string; cellId: string; laneId?: string }[],
  r2?: ManifestR2Bucket,
): Promise<Map<string, CellState>> {
  const states = new Map<string, CellState>()
  if (cells.length === 0) return states

  // De-dupe the lookup set: one DB row-set per (fileId, cellId), fanned out to
  // every requested lane of that cell.
  const lanesByCell = new Map<string, { fileId: string; cellId: string; lanes: Set<string> }>()
  for (const c of cells) {
    const key = cellKey(c.fileId, c.cellId)
    let entry = lanesByCell.get(key)
    if (!entry) {
      entry = { fileId: c.fileId, cellId: c.cellId, lanes: new Set() }
      lanesByCell.set(key, entry)
    }
    entry.lanes.add(c.laneId ?? '')
  }
  const list = [...lanesByCell.values()]

  // AQU-1852 / AQU-1982: a whole-book changeset is thousands of cells, so the
  // lookup is paged (lib/cell-key-lookup.ts) rather than sized by the caller's
  // batch. The reads are independent, so paging cannot change the result.
  const results = await selectByCellKeys<CellRow>(
    db,
    list,
    [projectId],
    (placeholders) =>
      `SELECT file_id, cell_id, side, ${wireLegacyTagSql("cells")} AS target_lang, lane_id, event_id, ai_drafted, value, hidden_at FROM cells
       WHERE project_id = ?
         AND side IN ('source', 'target')
         AND (file_id, cell_id) IN (${placeholders})`,
  )

  for (const c of list) {
    for (const lane of c.lanes) {
      states.set(laneCellKey(c.fileId, c.cellId, lane), {
        targetHeadEventId: null,
        sourceEventId: null,
        sourceExists: false,
        targetExists: false,
        targetAiDrafted: null,
        targetValue: null,
        sourceHidden: null,
        sourceContentHash: null,
      })
    }
  }
  for (const r of results) {
    const entry = lanesByCell.get(cellKey(r.file_id, r.cell_id))
    if (!entry) continue
    for (const lane of entry.lanes) {
      const s = states.get(laneCellKey(r.file_id, r.cell_id, lane))
      if (!s) continue
      if (r.side === 'target') {
        s.targetExists = true
        // The external API asks by lanes.id. A staged plan from before
        // AQU-1615 still asks by target_lang. Either match is this lane.
        if (r.lane_id === lane || (r.target_lang ?? '') === lane) {
          s.targetHeadEventId = r.event_id
          s.targetAiDrafted = Number(r.ai_drafted ?? 0) === 1
          s.targetValue = r.value ?? null
        }
      } else {
        s.sourceEventId = r.event_id
        s.sourceExists = true
        // AQU-1426: resolved from the source row only — a target row created
        // AFTER a hide carries no flag of its own (AQU-1422), so reading it
        // from either side would report a parked cell as visible.
        s.sourceHidden = r.hidden_at != null
      }
    }
  }

  // AQU-2459 Phase B: hydrate pure-virtual source files (`source_virtual = TRUE`)
  // from their isolate-cached R2 revision manifest (+ any sparse Postgres source
  // overlay). Non-virtual files short-circuit in one indexed `files` lookup with
  // zero R2 reads.
  if (r2) {
    const fileIds = [...new Set(list.map((c) => c.fileId))]
    const virtualFiles = await loadProjectVirtualSourceFiles(db, r2, projectId, { fileIds })
    if (virtualFiles.length > 0) {
      const virtualByFile = new Map(virtualFiles.map((vf) => [vf.head.fileId, vf]))
      const tombstonedByFile = new Map<string, Set<string>>()
      for (const vf of virtualFiles) {
        if (vf.tombstonedRows.length > 0) {
          tombstonedByFile.set(vf.head.fileId, new Set(vf.tombstonedRows.map((r) => r.cell_id)))
        }
      }
      for (const c of list) {
        const vf = virtualByFile.get(c.fileId)
        if (!vf) continue
        const vrow = vf.byCellId.get(c.cellId)
        const isTombstoned = !vrow && (tombstonedByFile.get(c.fileId)?.has(c.cellId) ?? false)
        for (const lane of c.lanes) {
          const s = states.get(laneCellKey(c.fileId, c.cellId, lane))
          if (!s) continue
          if (vrow) {
            s.sourceExists = true
            s.sourceEventId = vrow.event_id
            s.sourceHidden = vrow.hidden_at != null
            s.sourceContentHash = virtualSourcePinHash(vrow)
          } else if (isTombstoned) {
            // A sparse overlay row with tombstoned_at IS NOT NULL was deleted;
            // clear the source presence that the unfiltered SQL query above saw.
            s.sourceExists = false
            s.sourceEventId = null
            s.sourceHidden = null
            s.sourceContentHash = null
          }
        }
      }
    }
  }

  return states
}

interface OwnershipRow {
  file_id: string
  cell_id: string
  target_lang: string | null
  lane_id: string | null
  value: string | null
  validated: number | null
  endorsement_count: number | null
  ai_drafted: number | null
  payload: string | null
  provenance: unknown
  parent_kind: string | null
}

function isHumanOwned(r: OwnershipRow): boolean {
  if (Number(r.validated ?? 0) === 1 || Number(r.endorsement_count ?? 0) > 0) return true
  if (carriesHumanText(r.payload, r.provenance)) return true
  if (Number(r.ai_drafted ?? 0) === 1 || isMachineText(r.payload, r.provenance)) return false
  if ((r.value ?? '').trim() !== '') return true
  // Clearing a cell keeps its row: value '' under a commit chained on the
  // earlier TARGET text. An import of an untranslated line is also a person's
  // commit of '', but chains on the source event (or nothing): still to do.
  return r.parent_kind?.startsWith('target.cell.') ?? false
}

/** The requested target cells a person owns: text a person validated or wrote,
 *  or a cell a person emptied on purpose. Keyed by laneCellKey.
 *
 *  Not `last_editor` or `ai_drafted = 0` alone: an agent's write lands under
 *  its credential owner's name, and without `externalAiDraft` as
 *  `ai_drafted = 0`. */
export async function resolveHumanOwnedCells(
  db: AquillaDb,
  projectId: string,
  cells: readonly { fileId: string; cellId: string; laneId?: string }[],
): Promise<Set<string>> {
  const unique = [...new Map(cells.map((c) => [cellKey(c.fileId, c.cellId), c])).values()]
  const rows = await selectByCellKeys<OwnershipRow>(
    db,
    unique,
    [projectId],
    (placeholders) =>
      `SELECT cells.file_id, cells.cell_id, ${wireLegacyTagSql('cells')} AS target_lang, cells.lane_id,
              cells.value, cells.validated, cells.endorsement_count, cells.ai_drafted,
              head.payload, head.provenance, parent.kind AS parent_kind
         FROM cells
         LEFT JOIN events head ON head.id = cells.event_id
         LEFT JOIN events parent ON parent.id = head.parent_id
        WHERE cells.project_id = ?
          AND cells.side = 'target'
          AND (cells.file_id, cells.cell_id) IN (${placeholders})`,
  )
  // Keyed by lane id and by legacy tag: resolveCellStates accepts either.
  const owned = new Set<string>()
  for (const r of rows.filter(isHumanOwned)) {
    if (r.lane_id) owned.add(laneCellKey(r.file_id, r.cell_id, r.lane_id))
    owned.add(laneCellKey(r.file_id, r.cell_id, r.target_lang ?? ''))
  }
  return owned
}
