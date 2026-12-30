#!/usr/bin/env tsx
import { makeMaintenancePostgres } from '../db/shim/postgres'
import {
  fullProgressRecomputeStmts,
  TEXT_AUDIO_STALE_FILES_SQL,
  UNREFERENCED_LINES_STALE_FILES_SQL,
} from '../sync-worker/src/events/progress-projection'
import {
  EMPTY_LINE_VOTES_FILES_SQL,
  recountEmptyLineVotes,
  type EmptyLineVotesFile,
  type RecountOutcome,
} from '../sync-worker/src/events/empty-line-votes-recount'
import type { ManifestR2Bucket } from '../db/shared/virtual-source-store'
import { R2Client } from '../src/lib/migrate/r2-s3'
import { decidePruneGate, PRODUCTION_FLAG } from './phantom-voice-prune'

const EMPTY_LINE_VOTES_FLAG = '--votes-on-empty-lines'

function connectionString(): string {
  const direct = process.env.AQUILLA_DATABASE_URL?.trim()
  if (direct) return direct
  const host = process.env.NEON_PG_HOST?.trim()
  const database = process.env.NEON_PG_DB?.trim() || 'neondb'
  const role = process.env.NEON_PG_ROLE?.trim() || 'neondb_owner'
  const password = process.env.NEON_PG_PASSWORD
  if (!host || !password) throw new Error('NEON_PG_HOST and NEON_PG_PASSWORD are required')
  const url = new URL('postgresql://placeholder')
  url.username = role
  url.password = password
  url.hostname = host
  url.pathname = `/${database}`
  url.searchParams.set('sslmode', 'require')
  return url.toString()
}

/**
 * The bucket holding the sources that are not in Postgres, for the target
 * neon-target named. Undefined (local, or no R2 credentials): those files are
 * reported and left alone.
 */
function manifestBucket(): ManifestR2Bucket | undefined {
  const target = process.env.AQUILLA_NEON_TARGET?.trim()
  const bucket = target === 'production' ? 'aquilla-snapshots' : target === 'dev' ? 'aquilla-snapshots-dev' : undefined
  const accountId = process.env.R2_ACCOUNT_ID?.trim()
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim()
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim()
  if (!bucket || !accountId || !accessKeyId || !secretAccessKey) return undefined
  const client = new R2Client({ accountId, accessKeyId, secretAccessKey })
  return {
    get: async (key) => {
      const body = await client.getObject(bucket, key)
      return body === null ? null : { text: async () => body }
    },
  }
}

/**
 * `--votes-on-empty-lines`: correct the files whose stored counts took votes
 * on empty lines as validated text. DRY RUN unless --apply is passed; it
 * recounts each file and undoes it. Safe to re-run: a file already right is
 * not written.
 *
 *   pnpm neon:backfill:progress:dev --votes-on-empty-lines
 *   pnpm neon:backfill:progress:dev --votes-on-empty-lines --apply
 *   pnpm neon:backfill:progress:prod --votes-on-empty-lines
 *   pnpm neon:backfill:progress:prod --votes-on-empty-lines --apply --production
 *
 * `--only <projectId>` does one project. Run it after the workers are
 * deployed: an older worker counts those votes again at the next edit. Files
 * whose source is not in Postgres also need R2_ACCOUNT_ID, R2_ACCESS_KEY_ID
 * and R2_SECRET_ACCESS_KEY.
 */
async function recountVotesOnEmptyLines(): Promise<void> {
  const args = process.argv.slice(2)
  const onlyAt = args.indexOf('--only')
  const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1] : undefined
  if (onlyAt >= 0 && (!only || only.startsWith('--'))) throw new Error('--only needs a project id')
  const allowed = [EMPTY_LINE_VOTES_FLAG, '--apply', PRODUCTION_FLAG, '--']
  const extra = args.filter((arg) => !allowed.includes(arg))
  if (extra.length > 0) throw new Error(`${EMPTY_LINE_VOTES_FLAG} does not combine with ${extra.join(' ')}`)
  const apply = process.argv.includes('--apply')
  const gate = decidePruneGate({
    apply,
    production: process.argv.includes(PRODUCTION_FLAG),
    target: process.env.AQUILLA_NEON_TARGET?.trim() || undefined,
    localUrl: process.env.AQUILLA_LOCAL_PG_URL?.trim() || undefined,
    applyCommand: 'pnpm neon:backfill:progress',
    action: 'recount progress',
    productionNote: 'Only stored counts are rewritten; no text, vote or recording changes.',
  })
  if (gate.kind === 'refuse') {
    console.error(gate.message)
    process.exit(1)
  }
  if (gate.note) console.log(gate.note)

  const db = makeMaintenancePostgres(connectionString(), 1)
  try {
    // Never queue long behind a live write's locks.
    await db.exec(`SET lock_timeout = '5s'`)
    const r2 = manifestBucket()
    const listed = await db.prepare(EMPTY_LINE_VOTES_FILES_SQL).all<EmptyLineVotesFile>()
    const files = listed.results.filter((file) => !only || file.project_id === only)
    const byOutcome: Record<RecountOutcome | 'failed', EmptyLineVotesFile[]> = {
      changed: [], 'already-right': [], 'source-unavailable': [], 'would-lose-rows': [], failed: [],
    }
    for (const file of files) {
      try {
        byOutcome[await recountEmptyLineVotes(db, r2, file, { apply, now: Date.now() })].push(file)
      } catch (error) {
        byOutcome.failed.push(file)
        console.error(`  project ${file.project_id}  file ${file.id}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const projects = (list: EmptyLineVotesFile[]) => new Set(list.map((file) => file.project_id)).size
    const { changed } = byOutcome
    console.log(
      `${apply ? 'APPLY' : 'DRY RUN'}: ${files.length} file(s) in ${projects(files)} project(s) have votes on empty lines; ` +
        `${changed.length} file(s) in ${projects(changed)} project(s) ${apply ? 'were corrected' : 'would change'}, ` +
        `${byOutcome['already-right'].length} already right.`,
    )
    for (const file of changed) console.log(`  project ${file.project_id}  file ${file.id}`)
    const left = [
      ['source-unavailable', 'left alone: source is not in Postgres and could not be read (R2 credentials?), or it changed during the run'],
      ['would-lose-rows', 'left alone: the recount would drop a chapter or book row; look at it by hand'],
      ['failed', 'not recounted: see the error above; run again'],
    ] as const
    for (const [outcome, why] of left) {
      if (byOutcome[outcome].length === 0) continue
      process.exitCode = 1
      console.log(`${byOutcome[outcome].length} file(s) ${why}`)
      for (const file of byOutcome[outcome]) console.log(`  project ${file.project_id}  file ${file.id}`)
    }
    if (!apply) console.log('Nothing was written.')
  } finally {
    await db.close()
  }
}

async function main(): Promise<void> {
  if (process.argv.includes(EMPTY_LINE_VOTES_FLAG)) return recountVotesOnEmptyLines()
  // Every other mode writes at once, for every file it selects. --apply means
  // someone expected a dry run, so it must not fall through to them.
  if (process.argv.includes('--apply')) throw new Error(`--apply goes with ${EMPTY_LINE_VOTES_FLAG}`)
  const db = makeMaintenancePostgres(connectionString(), 1)
  try {
    const missingOnly = process.argv.includes('--missing-only')
    // AQU-1093/1098: `--missing-books` re-runs only files whose projection
    // predates book rows / audio counts. Three ways to be stale: no file row at
    // all; Scripture with no book row; or live takes on disk while the file row
    // still reports zero audio. That third clause matters — a dubbing file is
    // not Scripture and does have a file row, so without it the selector calls
    // every media project done while its audio counts sit at zero forever.
    // Lets the post-deploy backfill be resumed without redoing the whole DB.
    const missingBooks = process.argv.includes('--missing-books')
    // AQU-1493: `--unreferenced-lines` re-runs Scripture files whose stored
    // line placements (`cell_plan_keys`, migration 0145) are not what the
    // projection would place now. A line with no reference used to count in
    // the file and in no chapter or book; an added line now counts in the
    // chapter of the line above it (front matter at the top of the file), a
    // heading in the chapter of the verse below it, and a book's title on its
    // front matter. The full recompute writes those placements and every
    // progress row counted from them together. The selector walks only files
    // holding a line with no reference and compares the walk with the stored
    // rows cell by cell, so before the first run it picks every such file and
    // afterwards none: safe to re-run. Combines with --missing-books (the dev
    // stack passes both at boot). It starts with WITH, hence the parentheses
    // in the UNION below.
    // Production: apply migration 0145, deploy, then
    // `pnpm neon:backfill:progress:prod --unreferenced-lines` once (`:dev` for
    // the preview database).
    const unreferencedLines = process.argv.includes('--unreferenced-lines')
    // Media redesign slice 1: `--text-and-audio` re-runs only the files whose
    // progress rows have recordings and no joint text × audio histogram yet
    // (migration 0187), which "Text and audio" languages count their finished
    // lines from. Safe to re-run: a re-projected file is never selected again.
    // Production: apply 0187, deploy, then run it once, before or right after
    // applying Sam's Text / Text and audio choices.
    const textAndAudio = process.argv.includes('--text-and-audio')
    const scoped = missingOnly || missingBooks || unreferencedLines || textAndAudio
    const unreferencedSql = UNREFERENCED_LINES_STALE_FILES_SQL
    const { results: files } = await db
      .prepare(textAndAudio
        ? `${TEXT_AUDIO_STALE_FILES_SQL}
            ORDER BY 1, 2`
        : unreferencedLines && !missingBooks
        ? `${unreferencedSql}
            ORDER BY project_id, id`
        : missingBooks
        ? `SELECT f.project_id, f.id
             FROM files f
            WHERE NOT EXISTS (
              SELECT 1 FROM file_section_progress p
               WHERE p.project_id = f.project_id AND p.file_id = f.id
                 AND p.scope = 'file' AND p.section_key = ''
            )
               OR (
                 EXISTS (
                   SELECT 1 FROM cells c
                    WHERE c.project_id = f.project_id AND c.file_id = f.id
                      AND c.side = 'source'
                      AND COALESCE(c.canonical_ref, '') ~ '^\\S+ \\d+:\\d+'
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM file_section_progress p2
                    WHERE p2.project_id = f.project_id AND p2.file_id = f.id
                      AND p2.scope = 'book'
                 )
               )
               OR (
                 EXISTS (
                   SELECT 1 FROM cell_audio ca
                    WHERE ca.project_id = f.project_id AND ca.file_id = f.id
                      AND ca.deleted = 0
                 )
                 AND EXISTS (
                   SELECT 1 FROM file_section_progress p3
                    WHERE p3.project_id = f.project_id AND p3.file_id = f.id
                      AND p3.scope = 'file' AND p3.audio_count = 0
                 )
               )
            ${unreferencedLines ? `UNION (${unreferencedSql})` : ''}
            ORDER BY 1, 2`
        : missingOnly
        ? `SELECT f.project_id, f.id
             FROM files f
            WHERE NOT EXISTS (
              SELECT 1 FROM file_section_progress p
               WHERE p.project_id = f.project_id AND p.file_id = f.id
                 AND p.scope = 'file' AND p.section_key = ''
            )
            ORDER BY f.project_id, f.id`
        : 'SELECT project_id, id FROM files ORDER BY project_id, id')
      .all<{ project_id: string; id: string }>()
    if (files.length === 0 && scoped) return
    let completed = 0
    for (const file of files) {
      const now = Date.now()
      // One short transaction per file. The project sequence-row lock is the
      // same serialization point event writes use, so the snapshot cannot race
      // a live projection update for this project.
      await db.batch([
        db.prepare(
          `INSERT INTO project_seq_counters (project_id, last_seq, rebuilt_seq)
           SELECT ?, COALESCE(MAX(server_seq), 0), 0 FROM events WHERE project_id = ?
           ON CONFLICT (project_id) DO NOTHING`,
        ).bind(file.project_id, file.project_id),
        db.prepare('SELECT project_id FROM project_seq_counters WHERE project_id = ? FOR UPDATE')
          .bind(file.project_id),
        ...fullProgressRecomputeStmts(db, file.project_id, file.id, now),
      ])
      completed++
      if (completed % 100 === 0 || completed === files.length) {
        console.log(`progress backfill: ${completed}/${files.length} files`)
      }
    }
    console.log(`progress backfill complete: ${completed} files`)
  } finally {
    await db.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
