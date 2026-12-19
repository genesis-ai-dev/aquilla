#!/usr/bin/env tsx
// One-time repair for Codex projects migrated before the migration named
// files, linked films and filled lane languages (see the header of
// scripts/lib/repair-codex-migration.ts for why a re-run cannot do it).
//
// Per migrated project, re-reading its Codex notebooks the way
// scripts/neon-backfill-file-kinds.ts does, and matching rows by the
// deterministic file id (`fileIdFor(projectKey, stem)`), never by name:
//   - a file whose name is still the notebook stem, and that nobody has
//     renamed, takes Codex's `fileDisplayName` (a `file.rename` event);
//   - a VTT/SRT/SBV file with no film, that nobody has given or taken a film,
//     takes its playable Codex `videoUrl` (a `file.video.set` event; the same
//     rule as the migration: http(s), not YouTube, not a path in the project);
//   - the source lane and the `''` default target lane take metadata.json's
//     language names while they are blank (the lane writer the migration uses).
//
// Names and films are owned by the event log — a projection rebuild replays
// events, so a plain UPDATE would be undone by the next rebuild. They are
// written as events with the projection statements the sync worker uses, in
// one transaction per project, like scripts/cast-by-character-fold.ts. Their
// ids are deterministic (`codexRepairEventId`), and a file that already has a
// rename or film event is never a candidate, so a second run writes nothing.
// Lanes are rows, not events (db/shared/lanes.ts), and the lane upsert never
// overwrites a language that is set.
//
// DRY RUN BY DEFAULT — prints what each project would change, writes nothing.
// Pass --apply to write. Dev first, production after the dev output is read.
//
//   pnpm neon:repair:codex-migration:dev                    # dry run, every migrated GitLab project
//   pnpm neon:repair:codex-migration:dev --only 47,1130     # one or more GitLab project ids
//   pnpm neon:repair:codex-migration:dev --apply            # write
//   pnpm neon:repair:codex-migration:prod                   # dry run against production
//   pnpm neon:repair:codex-migration:local --local ~/.codex-projects/<dir>   # a project migrated
//                                                           # from a local folder (scripts/migrate.ts)
//
// GitLab projects need GitLab credentials in the env, as the migrator does:
// FRONTIER_USERNAME + FRONTIER_PASSWORD (preferred) or FRONTIER_TOKEN + GITLAB_URL.
// Reads only from GitLab.
// Flags: --apply  --verbose  --only <gitlabId[,…]>  --limit <projects>
//        --local <codex project folder> (repeatable; replaces the GitLab listing)
//        --author <name> (default legacy-import, the migration's author)
import fs from 'node:fs'
import path from 'node:path'
import { ensureProjectLanes } from '../db/shared/lanes'
import { linkTeamsToLaneStmts } from '../db/shared/lane-grants'
import { makeMaintenancePostgres, type AquillaStatement } from '../db/shim/postgres'
import { parseCodexNotebook } from '../src/lib/codex-editor/parse-codex'
import type { CodexNotebookFile } from '../src/lib/codex-editor/types'
import {
  getProjectById,
  getRepositoryFileRaw,
  getRepositoryTree,
  listProjects,
  type GitLabProject,
} from '../src/lib/migrate/gitlab/api'
import { resolveCredentialsFromEnv, type GitLabCredentials } from '../src/lib/migrate/gitlab/auth'
import { codexRepairEventId, fileIdFor, projectIdFor } from '../src/lib/migrate/ids'
import { codexProjectLanguages } from '../src/lib/migrate/languages'
import { allocateSeqRange, buildBulkEventInsertStmts, buildSettleSeqRangeStmt } from '../sync-worker/src/events/event-insert'
import { buildEventProjectionStmts } from '../sync-worker/src/events/event-projection'
import {
  couldRepairFile,
  decideFileRepair,
  decideLaneRepair,
  describeFileRepair,
  describeLaneChange,
  filmKnownFromRow,
  type CodexPair,
  type FileRepair,
  type LaneRow,
  type MigratedFileRow,
  type PersonTouched,
} from './lib/repair-codex-migration'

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

interface Flags {
  apply: boolean
  verbose: boolean
  only: number[]
  limit: number
  local: string[]
  author: string
}

function parseFlags(argv: readonly string[]): Flags {
  const flags: Flags = {
    apply: false, verbose: false, only: [], limit: Number.POSITIVE_INFINITY, local: [], author: 'legacy-import',
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--apply') flags.apply = true
    else if (arg === '--verbose') flags.verbose = true
    else if (arg === '--only') {
      flags.only = (argv[++i] ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
      if (flags.only.length === 0) throw new Error('--only needs one or more numeric GitLab project ids')
    } else if (arg === '--limit') {
      flags.limit = Number(argv[++i])
      if (!Number.isInteger(flags.limit) || flags.limit <= 0) throw new Error('--limit needs a positive integer')
    } else if (arg === '--local') {
      const dir = argv[++i]
      if (!dir) throw new Error('--local needs a Codex project folder')
      flags.local.push(path.resolve(dir))
    } else if (arg === '--author') {
      const author = argv[++i]?.trim()
      if (!author) throw new Error('--author needs a name')
      flags.author = author
    } else throw new Error(`unknown flag ${arg}`)
  }
  if (flags.local.length > 0 && flags.only.length > 0) throw new Error('--local and --only cannot be combined')
  return flags
}

type Db = ReturnType<typeof makeMaintenancePostgres>

/** Where a migrated project's Codex files are read from. */
interface CodexCheckout {
  label: string
  /** Aquilla project id. */
  projectId: string
  /** The key the migration built file ids from (`fileIdFor(projectKey, stem)`). */
  projectKey: string
  stems(): Promise<{ targets: Set<string>; sources: Set<string> }>
  notebook(side: 'target' | 'source', stem: string): Promise<CodexNotebookFile | undefined>
  metadata(): Promise<unknown>
}

function parseNotebook(raw: string | null): CodexNotebookFile | undefined {
  if (raw === null) return undefined
  try {
    return parseCodexNotebook(raw)
  } catch {
    return undefined
  }
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

const notebookPath = (side: 'target' | 'source', stem: string) =>
  side === 'target' ? `files/target/${stem}.codex` : `.project/sourceTexts/${stem}.source`

function gitlabCheckout(creds: GitLabCredentials, project: GitLabProject): CodexCheckout {
  const ref = project.default_branch ?? 'main'
  const stemsIn = async (dir: string, ext: string) => {
    const entries = await getRepositoryTree(creds, project.id, dir, ref, false)
    return new Set(entries.filter((e) => e.type === 'blob' && e.name.endsWith(ext)).map((e) => e.name.slice(0, -ext.length)))
  }
  return {
    label: `${project.name} [${project.path_with_namespace}] (gitlab ${project.id})`,
    projectId: projectIdFor(String(project.id), 'gitlab'),
    projectKey: String(project.id),
    stems: async () => ({
      targets: await stemsIn('files/target', '.codex'),
      sources: await stemsIn('.project/sourceTexts', '.source'),
    }),
    notebook: async (side, stem) => parseNotebook(await getRepositoryFileRaw(creds, project.id, notebookPath(side, stem), ref)),
    metadata: async () => parseJson(await getRepositoryFileRaw(creds, project.id, 'metadata.json', ref)),
  }
}

/** A Codex folder on disk, keyed the way scripts/migrate.ts keys it. */
function localCheckout(dir: string): CodexCheckout {
  const readOrNull = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)
  const meta = parseJson(readOrNull(path.join(dir, 'metadata.json'))) as Record<string, unknown> | undefined
  if (!meta) throw new Error(`${dir}: no readable metadata.json`)
  const legacyKey = (typeof meta.projectId === 'string' && meta.projectId) || path.basename(dir)
  const projectName = (typeof meta.projectName === 'string' && meta.projectName) || path.basename(dir)
  const stemsIn = (sub: string, ext: string) => {
    const full = path.join(dir, sub)
    if (!fs.existsSync(full)) return new Set<string>()
    return new Set(fs.readdirSync(full).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length)))
  }
  return {
    label: `${projectName} (local ${dir})`,
    projectId: projectIdFor(legacyKey, 'local'),
    projectKey: legacyKey,
    stems: async () => ({ targets: stemsIn('files/target', '.codex'), sources: stemsIn('.project/sourceTexts', '.source') }),
    notebook: async (side, stem) => parseNotebook(readOrNull(path.join(dir, notebookPath(side, stem)))),
    metadata: async () => meta,
  }
}

/** Run `fn` over `items` with at most `width` in flight; results in input order. */
async function mapPooled<T, R>(items: readonly T[], width: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = cursor++
      if (i >= items.length) return
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  return out
}

const TOUCHED_KINDS_SQL = `kind IN ('file.rename', 'file.video.set')`

/**
 * The files that have ever been renamed or had a film set or cleared, by
 * anyone (a person, or an earlier run of this repair), read straight from the
 * event log, plus how many such events the project has: the write below
 * refuses to land if that number moved while the notebooks were being read.
 */
async function personTouched(db: Db, projectId: string): Promise<PersonTouched & { eventCount: number }> {
  const renamed = new Set<string>()
  const filmSet = new Set<string>()
  const { results } = await db
    .prepare(`SELECT file_id, kind FROM events WHERE project_id = ? AND file_id IS NOT NULL AND ${TOUCHED_KINDS_SQL}`)
    .bind(projectId)
    .all<{ file_id: string; kind: string }>()
  for (const { file_id, kind } of results) (kind === 'file.rename' ? renamed : filmSet).add(file_id)
  return { renamed, filmSet, eventCount: results.length }
}

/** Raised inside the write transaction when someone renamed a file or changed a film mid-run. */
const CHANGED_MID_RUN = 'codex-repair: names or films changed during the run'

interface ProjectOutcome {
  renames: number
  films: number
  lanes: number
}

async function repairProject(db: Db, checkout: CodexCheckout, flags: Flags): Promise<ProjectOutcome> {
  const { projectId, projectKey } = checkout
  const { results: rows } = await db
    .prepare(`SELECT id, name, kind, meta FROM files WHERE project_id = ? AND deleted_at IS NULL`)
    .bind(projectId)
    .all<MigratedFileRow>()
  const byId = new Map(rows.map((r) => [r.id, r]))
  const { targets, sources } = await checkout.stems()
  const stems = [...new Set([...targets, ...sources])].sort()
  const matched = stems
    .map((stem) => ({ stem, row: byId.get(fileIdFor(projectKey, stem)) }))
    .filter((m): m is { stem: string; row: MigratedFileRow } => m.row !== undefined)
  const touched = await personTouched(db, projectId)

  const decided = await mapPooled(matched, 6, async ({ stem, row }) => {
    const could = couldRepairFile(row, stem, touched)
    if (!could.name && !could.film) return { stem, row, repair: {} as FileRepair }
    const needPair = could.name || !filmKnownFromRow(row)
    let pair: CodexPair | undefined
    if (needPair) {
      pair = {
        ...(targets.has(stem) ? { target: await checkout.notebook('target', stem) } : {}),
        ...(sources.has(stem) ? { source: await checkout.notebook('source', stem) } : {}),
      }
    }
    return { stem, row, repair: decideFileRepair(row, stem, pair, touched) }
  })
  const fileRepairs = decided.filter((d) => d.repair.rename || d.repair.film)

  const { results: lanes } = await db
    .prepare(`SELECT id, role, language, name, legacy_tag FROM lanes WHERE project_id = ?`)
    .bind(projectId)
    .all<LaneRow>()
  const laneLanguages = codexProjectLanguages(await checkout.metadata()).laneLanguages
  const laneRepair = decideLaneRepair(lanes, laneLanguages)

  const outcome: ProjectOutcome = {
    renames: fileRepairs.filter((d) => d.repair.rename).length,
    films: fileRepairs.filter((d) => d.repair.film).length,
    lanes: laneRepair.changes.length,
  }
  console.log(
    `• ${checkout.label}: ${matched.length} of ${rows.length} files matched a notebook; `
      + `${outcome.renames} rename(s), ${outcome.films} film(s), ${outcome.lanes} lane(s)`,
  )
  for (const { stem, repair } of fileRepairs) for (const line of describeFileRepair(stem, repair)) console.log(`    ${line}`)
  for (const change of laneRepair.changes) console.log(`    ${describeLaneChange(change)}`)
  for (const note of laneRepair.notes) console.log(`    note: ${note}`)
  if (flags.verbose) {
    const unmatched = rows.length - matched.length
    if (unmatched > 0) console.log(`    ${unmatched} file(s) with no notebook behind them, left alone`)
    if (touched.renamed.size > 0) console.log(`    ${touched.renamed.size} file(s) already renamed (by a person or an earlier repair run), names left alone`)
    if (touched.filmSet.size > 0) console.log(`    ${touched.filmSet.size} file(s) whose film was already set or cleared (by a person or an earlier repair run), left alone`)
  }

  if (!flags.apply) return outcome

  if (fileRepairs.length > 0) {
    // Cheap early look at the same condition the in-transaction guard checks,
    // so a change seen now does not leave a seq block pending until its TTL.
    const stillSame = (await personTouched(db, projectId)).eventCount === touched.eventCount
    if (!stillSame) {
      console.log(`    SKIPPED names and films: someone renamed a file or changed a film during the run; re-run this project`)
      outcome.renames = 0
      outcome.films = 0
    }
  }
  if (fileRepairs.length > 0 && outcome.renames + outcome.films > 0) {
    const planned: Array<{ fileId: string; kind: 'file.rename' | 'file.video.set'; payload: unknown }> = []
    for (const { row, repair } of fileRepairs) {
      if (repair.rename) planned.push({ fileId: row.id, kind: 'file.rename', payload: { name: repair.rename.to } })
      if (repair.film) planned.push({ fileId: row.id, kind: 'file.video.set', payload: { coreMediaUrl: repair.film } })
    }
    const firstSeq = await allocateSeqRange(db, projectId, planned.length)
    const now = Date.now()
    const events = planned.map((p, j) => ({
      id: codexRepairEventId(projectId, p.fileId, p.kind),
      schemaVersion: 1,
      projectId,
      fileId: p.fileId,
      cellId: null,
      parentId: null,
      kind: p.kind,
      author: flags.author,
      payload: p.payload,
      clientTs: now,
      serverTs: now + j,
      serverSeq: firstSeq + j,
    }))
    // First statement of the transaction: if a rename or film event landed
    // since the read above (someone working while the notebooks were read),
    // fail the whole write rather than replace their change. Names and films
    // only change through those events, so the count is the whole check.
    const guard = db
      .prepare(
        // The cast is on the CASE result, not a literal: Postgres folds a
        // constant CAST at plan time and would fail every write.
        `SELECT (CASE WHEN (SELECT count(*) FROM events WHERE project_id = ? AND file_id IS NOT NULL AND ${TOUCHED_KINDS_SQL}) <> ?
                      THEN CAST(? AS text) ELSE '0' END)::integer AS changed`,
      )
      .bind(projectId, touched.eventCount, CHANGED_MID_RUN)
    const stmts: AquillaStatement[] = [guard, ...buildBulkEventInsertStmts(
      db,
      events.map(({ payload, ...e }) => ({ ...e, payloadJson: JSON.stringify(payload) })),
    )]
    for (const event of events) buildEventProjectionStmts(db, event, stmts)
    stmts.push(buildSettleSeqRangeStmt(db, projectId, firstSeq))
    try {
      await db.batch(stmts)
    } catch (error) {
      if (!String(error instanceof Error ? error.message : error).includes(CHANGED_MID_RUN)) throw error
      // The seq block stays pending until its TTL, as after any failed ingest.
      console.log(`    SKIPPED names and films: someone renamed a file or changed a film during the run; re-run this project`)
      outcome.renames = 0
      outcome.films = 0
    }
  }
  if (laneRepair.asks.length > 0) {
    // Same as /migrate/ingest: a lane this creates is linked to the project's
    // Codex teams (the first target lane is also granted by ensureProjectLanes).
    const targetLaneIds = async () => new Set((await db
      .prepare(`SELECT id FROM lanes WHERE project_id = ? AND role = 'target'`)
      .bind(projectId)
      .all<{ id: string }>()).results.map((r) => r.id))
    const before = await targetLaneIds()
    await ensureProjectLanes(db, projectId, { lanes: laneRepair.asks })
    for (const laneId of [...(await targetLaneIds())].filter((id) => !before.has(id))) {
      await db.batch(linkTeamsToLaneStmts(db, projectId, laneId, { codex: true }, null))
    }
  }
  return outcome
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2))
  const db = makeMaintenancePostgres(connectionString(), 1)
  try {
    const { results: projectRows } = await db.prepare(`SELECT id FROM projects`).all<{ id: string }>()
    const inDb = new Set(projectRows.map((r) => r.id))

    let checkouts: CodexCheckout[]
    if (flags.local.length > 0) {
      checkouts = flags.local.map(localCheckout)
    } else {
      const creds = await resolveCredentialsFromEnv()
      const gitlabProjects: GitLabProject[] = flags.only.length > 0
        ? (await Promise.all(flags.only.map((id) => getProjectById(creds, id)))).filter((p): p is GitLabProject => p !== null)
        : await listProjects(creds)
      checkouts = gitlabProjects.map((p) => gitlabCheckout(creds, p))
    }
    const missing = checkouts.filter((c) => !inDb.has(c.projectId))
    const present = checkouts.filter((c) => inDb.has(c.projectId))
    console.log(`${present.length} migrated project(s) in this database; ${missing.length} Codex project(s) were never migrated here`)
    if (flags.local.length > 0) for (const c of missing) console.log(`  not migrated: ${c.label} (${c.projectId})`)
    const run = present.slice(0, flags.limit)
    if (run.length < present.length) console.log(`--limit ${flags.limit}: reading ${run.length} of them`)

    const total: ProjectOutcome = { renames: 0, films: 0, lanes: 0 }
    let changed = 0
    for (const checkout of run) {
      const outcome = await repairProject(db, checkout, flags)
      total.renames += outcome.renames
      total.films += outcome.films
      total.lanes += outcome.lanes
      if (outcome.renames + outcome.films + outcome.lanes > 0) changed++
    }
    const summary = `${total.renames} rename(s), ${total.films} film(s), ${total.lanes} lane(s) across ${changed} project(s)`
    console.log(flags.apply ? `written: ${summary}` : `dry run: ${summary} would change, nothing written. Re-run with --apply to write.`)
  } finally {
    await db.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
