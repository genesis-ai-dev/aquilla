// Correct the stored counts of files that took votes on empty lines as
// validated text. The projection no longer does (TEXT_VALIDATOR_BUCKET_SQL),
// but a file nobody edits keeps the counts it had.
// `scripts/neon-backfill-progress.ts --votes-on-empty-lines` runs this.
//
// Two kinds of file, two recounts. A file whose source is not in Postgres
// (`files.source_virtual`) has no source rows for the SQL recompute to count,
// so that recompute would delete its chapter and book rows. It is recounted
// from its stored manifest or not at all.
import {
  getVirtualFileHead,
  type ManifestR2Bucket,
  type VirtualFileHead,
} from '../../../db/shared/virtual-source-store'
import type { StoredRevisionManifest } from '../../../db/shared/file-revision'
import type { AquillaDb } from '../../../db/shim/postgres'
import { fileCountersRecomputeStmt } from './event-projection'
import { fullProgressRecomputeStmts } from './progress-projection'
import { buildVirtualFileProgressStmts } from './virtual-progress'

export interface EmptyLineVotesFile {
  project_id: string
  id: string
  source_virtual: boolean
}

export type RecountOutcome =
  /** The stored counts were wrong: corrected, or on a dry run, would be. */
  | 'changed'
  | 'already-right'
  /** Left alone: its source is missing or damaged, or moved on during the run. */
  | 'source-unavailable'
  /** Left alone: the recount would have dropped a chapter, book or file row. */
  | 'would-lose-rows'

/** Files with a vote on a line whose translation is empty. Binds nothing. */
export const EMPTY_LINE_VOTES_FILES_SQL = `SELECT f.project_id, f.id, f.source_virtual
             FROM files f
             JOIN (
               SELECT DISTINCT c.project_id, c.file_id
                 FROM cells c
                WHERE c.side = 'target'
                  AND (c.endorsement_count > 0 OR c.validated = 1)
                  AND TRIM(COALESCE(c.value, '')) = ''
             ) voted ON voted.project_id = f.project_id AND voted.file_id = f.id
            ORDER BY f.project_id, f.id`

interface StoredCounts {
  /** Every count the file stores, without the clocks a recount always moves. */
  counts: string
  /** Which chapter, book and file rows it has. */
  rows: string[]
}

async function storedCounts(db: AquillaDb, projectId: string, fileId: string): Promise<StoredCounts> {
  const file = await db
    .prepare(
      `SELECT (to_jsonb(f) - 'updated_at')::text AS counts FROM files f WHERE f.project_id = ? AND f.id = ?`,
    )
    .bind(projectId, fileId)
    .first<{ counts: string }>()
  const { results } = await db
    .prepare(
      `SELECT p.scope, p.section_key, p.lane_id, (to_jsonb(p) - 'updated_at' - 'revision')::text AS counts
         FROM file_section_progress p
        WHERE p.project_id = ? AND p.file_id = ?
        ORDER BY p.scope, p.section_key, p.lane_id`,
    )
    .bind(projectId, fileId)
    .all<{ scope: string; section_key: string; lane_id: string; counts: string }>()
  return {
    counts: JSON.stringify([file?.counts, results.map((row) => row.counts)]),
    rows: results.map((row) => JSON.stringify([row.scope, row.section_key, row.lane_id])),
  }
}

/**
 * The file's stored source, read once and not kept: a run may walk thousands
 * of files. Null when it is missing, does not parse, or is not this revision
 * of this file. A failed request throws, and the caller goes on to the next.
 */
async function readManifest(r2: ManifestR2Bucket, head: VirtualFileHead): Promise<StoredRevisionManifest | null> {
  const object = await r2.get(head.manifestR2Key)
  if (!object) return null
  let manifest: StoredRevisionManifest | null
  try {
    manifest = JSON.parse(await object.text()) as StoredRevisionManifest | null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
  const isThisSource = manifest?.fileId === head.fileId &&
    manifest.revisionN === head.headRevisionN &&
    Array.isArray(manifest.units) &&
    manifest.units.every((unit) => typeof unit?.cellId === 'string')
  return isThisSource ? manifest : null
}

/** Thrown to undo the transaction: a dry run, or a recount not worth keeping. */
class Undo extends Error {
  constructor(readonly outcome: RecountOutcome) {
    super(outcome)
  }
}

/**
 * Recount one file. A dry run does the same recount and undoes it, so what it
 * reports is what `apply` would do. A file already right is undone as well,
 * which is why a second run writes nothing.
 */
export async function recountEmptyLineVotes(
  db: AquillaDb,
  r2: ManifestR2Bucket | undefined,
  file: EmptyLineVotesFile,
  opts: { apply: boolean; now: number },
): Promise<RecountOutcome> {
  const { project_id: projectId, id: fileId } = file
  // Read the source BEFORE the transaction, which holds the project's lock.
  const head = file.source_virtual ? await getVirtualFileHead(db, projectId, fileId) : null
  const manifest = head && r2 ? await readManifest(r2, head) : null
  if (file.source_virtual && !manifest) return 'source-unavailable'

  if (!db.transaction) throw new Error('recountEmptyLineVotes needs a transaction')
  try {
    return await db.transaction(async (tx) => {
      // The project's sequence row is what every event write locks first, so
      // the recount cannot race a live one.
      await tx
        .prepare(
          `INSERT INTO project_seq_counters (project_id, last_seq, rebuilt_seq)
           SELECT ?, COALESCE(MAX(server_seq), 0), 0 FROM events WHERE project_id = ?
           ON CONFLICT (project_id) DO NOTHING`,
        )
        .bind(projectId, projectId)
        .run()
      await tx
        .prepare('SELECT project_id FROM project_seq_counters WHERE project_id = ? FOR UPDATE')
        .bind(projectId)
        .run()

      // Asked again under the lock: a new source can arrive between the listing
      // and here, and can change which of the two recounts is the right one.
      const now = await tx
        .prepare('SELECT source_virtual FROM files WHERE project_id = ? AND id = ?')
        .bind(projectId, fileId)
        .first<{ source_virtual: boolean }>()
      const headNow = file.source_virtual ? await getVirtualFileHead(tx, projectId, fileId) : null
      if (now?.source_virtual !== file.source_virtual || headNow?.manifestR2Key !== head?.manifestR2Key) {
        throw new Undo('source-unavailable')
      }

      const before = await storedCounts(tx, projectId, fileId)
      let stmts
      if (headNow && manifest) {
        stmts = await buildVirtualFileProgressStmts(tx, { get: async () => null }, {
          projectId,
          fileId,
          updatedAt: opts.now,
          preloaded: { head: headNow, manifest },
        })
        if (!stmts) throw new Undo('source-unavailable')
      } else {
        stmts = [
          fileCountersRecomputeStmt(tx, projectId, fileId, opts.now),
          ...fullProgressRecomputeStmts(tx, projectId, fileId, opts.now),
        ]
      }
      for (const stmt of stmts) await stmt.run()

      const after = await storedCounts(tx, projectId, fileId)
      if (file.source_virtual) {
        const kept = new Set(after.rows)
        if (before.rows.some((row) => !kept.has(row))) throw new Undo('would-lose-rows')
      }
      if (after.counts === before.counts) throw new Undo('already-right')
      if (!opts.apply) throw new Undo('changed')
      return 'changed' as const
    })
  } catch (error) {
    if (error instanceof Undo) return error.outcome
    throw error
  }
}
