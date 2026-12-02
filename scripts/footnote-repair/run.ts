// Command orchestration. Dry-run never opens a database. A write snapshots first,
// checks the endpoint, then repairs one cell per transaction.

import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { decideLive, endpointMatches, partitionPlan, writesEnabled, type WriteGateInput } from "./apply-decision"
import { formatCsv, parseCsv } from "./csv"
import { openDatabase, openReadOnly, readEndpoint, rethrowRedacted } from "./db"
import { SCAN_FILES } from "./files"
import { classify } from "./classify"
import { finalize, totalsCsv } from "./finalize"
import { buildPlan } from "./plan"
import { humanReviewCsv, reviewListCsv } from "./review-csv"
import { fetchContext, scanProject } from "./scan"
import { PRECHECK_SQL, snapshotPlanned } from "./snapshot"
import type { ClassifiedHit, FootnoteEvent, HistRow, HitRow, LaneRow, LiveCell, LiveHead, PlanEntry, RefRow, SnapshotRow } from "./types"
import { HIT_COLUMNS, REPAIR_AUTHOR, SNAPSHOT_COLUMNS } from "./types"
import { writeRepairCell } from "./write-cell"

async function readJson<T>(dir: string, name: string): Promise<T> {
  return JSON.parse(await readFile(path.join(dir, name), "utf8")) as T
}

async function writeJson(dir: string, name: string, value: unknown): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, name), JSON.stringify(value))
}

export async function runScan(dir: string, projectId: string | null): Promise<void> {
  const db = await openReadOnly()
  try {
    const scanned = await scanProject(db, projectId)
    await writeJson(dir, SCAN_FILES.live, scanned.live)
    await writeJson(dir, SCAN_FILES.live2, scanned.live2)
    await writeJson(dir, SCAN_FILES.lanes, scanned.lanes)
    await writeJson(dir, SCAN_FILES.events, scanned.events)
    console.log(`scan: live ${scanned.live.length}, live2 ${scanned.live2.length}, lanes ${scanned.lanes.length}, events ${scanned.events.length}`)
  } catch (err) {
    rethrowRedacted(err)
  } finally {
    await db.close()
  }
}

export async function runClassify(dir: string): Promise<ClassifiedHit[]> {
  const [live, live2, lanes, events] = await Promise.all([
    readJson<LiveCell[]>(dir, SCAN_FILES.live),
    readJson<LiveCell[]>(dir, SCAN_FILES.live2),
    readJson<LaneRow[]>(dir, SCAN_FILES.lanes),
    readJson<FootnoteEvent[]>(dir, SCAN_FILES.events),
  ])
  const hits = classify([...live, ...live2], events, lanes)
  await writeJson(dir, SCAN_FILES.hitsRaw, hits)
  const counts = new Map<string, number>()
  for (const hit of hits) counts.set(hit.action, (counts.get(hit.action) ?? 0) + 1)
  console.log(`classify: ${hits.length} hits`, Object.fromEntries(counts))
  return hits
}

export async function runContext(dir: string): Promise<void> {
  const hits = await readJson<ClassifiedHit[]>(dir, SCAN_FILES.hitsRaw)
  const db = await openReadOnly()
  try {
    const extra = await fetchContext(db, hits)
    await writeJson(dir, SCAN_FILES.refs, extra.refs)
    await writeJson(dir, SCAN_FILES.hist, extra.hist)
    console.log(`context: refs ${extra.refs.length}, hist ${extra.hist.length}`)
  } catch (err) {
    rethrowRedacted(err)
  } finally {
    await db.close()
  }
}

export async function runFinalize(dir: string): Promise<HitRow[]> {
  const [hits, live, live2, refs, lanes, events, hist] = await Promise.all([
    readJson<ClassifiedHit[]>(dir, SCAN_FILES.hitsRaw),
    readJson<LiveCell[]>(dir, SCAN_FILES.live),
    readJson<LiveCell[]>(dir, SCAN_FILES.live2),
    readJson<RefRow[]>(dir, SCAN_FILES.refs),
    readJson<LaneRow[]>(dir, SCAN_FILES.lanes),
    readJson<FootnoteEvent[]>(dir, SCAN_FILES.events),
    readJson<HistRow[]>(dir, SCAN_FILES.hist),
  ])
  const rows = finalize({ hits, live: [...live, ...live2], refs, lanes, events, hist })
  const totals = totalsCsv(rows)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, SCAN_FILES.hits), formatCsv(HIT_COLUMNS, rows as unknown as Array<Record<string, string>>))
  await writeFile(path.join(dir, SCAN_FILES.orgTotals), totals.org)
  await writeFile(path.join(dir, SCAN_FILES.projectTotals), totals.project)
  console.log(`finalize: ${rows.length} rows`)
  return rows
}

export async function runPlan(dir: string): Promise<PlanEntry[]> {
  const [hitsText, live, live2, lanes, events] = await Promise.all([
    readFile(path.join(dir, SCAN_FILES.hits), "utf8"),
    readJson<LiveCell[]>(dir, SCAN_FILES.live),
    readJson<LiveCell[]>(dir, SCAN_FILES.live2),
    readJson<LaneRow[]>(dir, SCAN_FILES.lanes),
    readJson<FootnoteEvent[]>(dir, SCAN_FILES.events),
  ])
  const hits = parseCsv(hitsText) as unknown as HitRow[]
  const plan = buildPlan({ hits, live: [...live, ...live2], lanes, events })
  await writeJson(dir, SCAN_FILES.plan, plan)
  const counts = new Map<string, number>()
  for (const entry of plan) counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1)
  const kept = plan.filter((entry) => entry.status === "planned" && entry.keep_validation).length
  console.log(`plan:`, Object.fromEntries(counts), `keep_validation ${kept}`)
  return plan
}

export async function runReview(dir: string): Promise<void> {
  const plan = await readJson<PlanEntry[]>(dir, SCAN_FILES.plan)
  await writeReviews(dir, plan)
  console.log(`review: ${plan.filter((entry) => entry.status === "review").length} rows`)
}

async function writeReviews(dir: string, plan: readonly PlanEntry[]): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, SCAN_FILES.humanReview), humanReviewCsv(plan))
  await writeFile(path.join(dir, SCAN_FILES.reviewList), reviewListCsv(plan, "footnote repair plan"))
}

export async function runSnapshot(dir: string): Promise<void> {
  const plan = await readJson<PlanEntry[]>(dir, SCAN_FILES.plan)
  const db = await openReadOnly()
  try {
    const snapshot = await snapshotPlanned(db, plan)
    await writeJson(dir, SCAN_FILES.snapshot, snapshot)
    await writeFile(
      path.join(dir, SCAN_FILES.snapshot.replace(/\.json$/, ".csv")),
      formatCsv(SNAPSHOT_COLUMNS, snapshot.map((row) => stringifyRow(row))),
    )
    console.log(`snapshot: ${snapshot.length} rows, missing ${snapshot.filter((row) => row.event_id == null).length}`)
  } catch (err) {
    rethrowRedacted(err)
  } finally {
    await db.close()
  }
}

export async function runDry(dir: string): Promise<void> {
  await runClassify(dir)
  await runFinalize(dir)
  await runPlan(dir)
  await runReview(dir)
  console.log("dry-run: plan written. No database connection opened.")
}

export async function runApply(dir: string, gate: WriteGateInput, opts: { org?: string; grantsPath?: string }): Promise<void> {
  let plan = await readJson<PlanEntry[]>(dir, SCAN_FILES.plan)
  if (opts.org) plan = plan.filter((entry) => entry.org === opts.org)
  const grants = opts.grantsPath
    ? JSON.parse(await readFile(opts.grantsPath, "utf8")) as Record<string, unknown>
    : null
  const parts = partitionPlan(plan, grants && typeof grants === "object" ? grants : null)
  if (!writesEnabled(gate)) {
    await writeReviews(dir, plan)
    console.log(
      `dry-run: ${parts.wouldWrite.length} cells would be written, ${parts.review.length} held for review, ${parts.skipped.length} skipped, ${parts.heldForGrant.length} held because a lane grant would be required. No database connection opened.`,
    )
    console.log("To write: pass --write, --confirm \"write to the database\", and set FOOTNOTE_REPAIR_WRITE=1. A matching AQUILLA_EXPECTED_ENDPOINT is also required.")
    return
  }
  const expected = process.env.AQUILLA_EXPECTED_ENDPOINT
  if (!expected?.trim()) throw new Error("set AQUILLA_EXPECTED_ENDPOINT before a write")
  const readDb = await openReadOnly()
  let snapshot: SnapshotRow[]
  try {
    const actual = await readEndpoint(readDb)
    if (!endpointMatches(actual, expected)) throw new Error("refusing to write: endpoint does not match AQUILLA_EXPECTED_ENDPOINT")
    snapshot = await snapshotPlanned(readDb, parts.wouldWrite)
    await writeJson(dir, SCAN_FILES.snapshot, snapshot)
    await writeFile(
      path.join(dir, SCAN_FILES.snapshot.replace(/\.json$/, ".csv")),
      formatCsv(SNAPSHOT_COLUMNS, snapshot.map((row) => stringifyRow(row))),
    )
    console.log(`snapshot: ${snapshot.length} rows, missing ${snapshot.filter((row) => row.event_id == null).length}`)
  } catch (err) {
    rethrowRedacted(err)
  } finally {
    await readDb.close()
  }
  const byKey = new Map(snapshot.map((row) => [cellKey(row), row]))
  const writeDb = openDatabase()
  const results: Array<Record<string, string>> = []
  const extraReviews: PlanEntry[] = []
  try {
    for (const entry of [...parts.review, ...parts.skipped, ...parts.heldForGrant]) {
      results.push(resultRow(entry, entry.status === "review" ? "review" : "skipped", entry.category ?? "", entry.reason ?? ""))
    }
    for (const entry of parts.wouldWrite) {
      const head = await precheck(writeDb, entry)
      if (!head) {
        results.push(resultRow(entry, "skipped", "precheck_mismatch", "target row missing"))
        continue
      }
      const decision = decideLive(entry, head, byKey.get(cellKey(entry)))
      if (decision.kind !== "write") {
        results.push(resultRow(entry, decision.kind === "review" ? "review" : decision.kind === "held" ? "held" : "skipped", decision.category, decision.reason))
        if (decision.kind === "review") {
          extraReviews.push({ ...entry, status: "review", category: decision.category, reason: decision.reason, restore_text: decision.restoreText })
        }
        continue
      }
      try {
        const written = await writeRepairCell(writeDb, {
          projectId: entry.project_id,
          fileId: entry.file_id,
          cellId: entry.cell_id,
          laneId: entry.lane_id,
          laneTag: entry.lane_tag,
          parentEventId: head.event_id,
          sourceEventId: head.src ?? "",
          newValue: decision.newValue,
          keepValidation: decision.keepValidation,
          priorValidated: head.validated,
          priorEndorsements: head.endorsement_count,
          priorValidatorTotal: head.vals_total,
        })
        results.push(resultRow(entry, "applied", "", "read-back OK", written.eventId, String(written.serverSeq)))
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        results.push(resultRow(entry, "failed", "write_error", message.slice(0, 300)))
        await writeFile(path.join(dir, SCAN_FILES.results), formatCsv(RESULT_COLUMNS, results))
        throw new Error(`write stopped on ${entry.cell_id}: ${message.slice(0, 300)}`, { cause: err })
      }
    }
  } catch (err) {
    rethrowRedacted(err)
  } finally {
    await writeDb.close()
  }
  await writeReviews(dir, [...plan.filter((entry) => entry.status === "review"), ...extraReviews])
  await writeFile(path.join(dir, SCAN_FILES.results), formatCsv(RESULT_COLUMNS, results))
  console.log(`apply: ${results.filter((row) => row.status === "applied").length} written as ${REPAIR_AUTHOR}`)
}

function cellKey(row: { project_id: string; file_id: string; cell_id: string; lane_id: string }): string {
  return `${row.project_id}\0${row.file_id}\0${row.cell_id}\0${row.lane_id}`
}

async function precheck(db: Awaited<ReturnType<typeof openDatabase>>, entry: PlanEntry): Promise<LiveHead | null> {
  const raw = await db.prepare(PRECHECK_SQL).bind(entry.project_id, entry.file_id, entry.cell_id, entry.lane_id).first<unknown>("row")
  return headFromJson(raw)
}

function headFromJson(raw: unknown): LiveHead | null {
  if (raw == null) return null
  const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : raw
  if (!parsed || typeof parsed !== "object") return null
  const row = parsed as Partial<LiveHead>
  if (!row.event_id) return null
  return {
    event_id: String(row.event_id),
    value: row.value ?? null,
    value_html: row.value_html ?? null,
    last_editor: row.last_editor ?? null,
    validated: Number(row.validated || 0),
    endorsement_count: Number(row.endorsement_count || 0),
    src: row.src ?? null,
    lane_role: row.lane_role ?? null,
    lane_archived_at: row.lane_archived_at == null ? null : String(row.lane_archived_at),
    lane_tag: row.lane_tag ?? "",
    ntarget: Number(row.ntarget || 0),
    vals_total: Number(row.vals_total || 0),
  }
}

const RESULT_COLUMNS = ["cell_id", "project_id", "project", "org", "file_id", "lane_id", "ref", "action", "status", "category", "reason", "new_event_id", "server_seq"]

function resultRow(entry: PlanEntry, status: string, category: string, reason: string, eventId = "", seq = ""): Record<string, string> {
  return {
    cell_id: entry.cell_id,
    project_id: entry.project_id,
    project: entry.project,
    org: entry.org,
    file_id: entry.file_id,
    lane_id: entry.lane_id,
    ref: entry.ref,
    action: entry.action,
    status,
    category,
    reason,
    new_event_id: eventId,
    server_seq: seq,
  }
}

function stringifyRow(row: SnapshotRow): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of SNAPSHOT_COLUMNS) out[key] = row[key] == null ? "" : String(row[key])
  return out
}
