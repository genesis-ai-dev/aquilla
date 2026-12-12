/**
 * Write a proved plan into its new Aquilla project.
 *
 * The project is created here (`aquilla-project.ts`), never chosen: the
 * migration does not write into a project that something else made.
 *
 * Nothing here decides anything: the plans are final when they arrive. This
 * sends them through the same trusted endpoints the general Codex migration
 * uses (`/migrate/ingest`, `/migrate/finalize`), uploads each original package
 * as the file's source artifact so IDML export works from the first minute,
 * and then reads every file back to check what Aquilla now holds against what
 * was planned.
 *
 * Where it writes is named in the environment, never defaulted to production:
 *
 *   AQUILLA_SYNC_BASE     sync-worker origin (default: the local dev stack)
 *   AQUILLA_AUTH_BASE     auth-worker origin (default: the local dev stack)
 *   SYNC_SECRET_KEY       the sync-worker's migration secret
 *   AQUILLA_ACCESS_TOKEN  a signed-in session token of a maintainer of the
 *                         organization (creates the project, uploads the
 *                         originals, reads the result back)
 *
 * Every event id is derived from the Codex data, so applying twice — after an
 * interruption, or to pick up one more file — adds only what is missing.
 */

import fs from "node:fs"
import path from "node:path"
import { collectCellAudio, audioAttachEvent } from "@/lib/migrate/audio"
import { mapComments } from "@/lib/migrate/comments"
import { sourceArtifactIdFor } from "@/lib/migrate/ids"
import type { IngestEvent } from "@/lib/migrate/types"
import {
  pairedCellsForIdmlAlignment,
  unplacedIdmlTranslationCount,
} from "@/lib/idml/align-reimported-targets"
import type { CellRow, CellsPage } from "@/lib/sync/cells-read-types"
import { uploadSourceOriginal } from "@/lib/sync/source-upload"
import { laneLanguageLabel } from "@/partner-integrations/biblica/codex-migration/destination"
import {
  cellEvents,
  fileCreateEvent,
  migrationKey,
  planFileId,
  type EventOptions,
} from "@/partner-integrations/biblica/codex-migration/events"
import type { FilePlan } from "@/partner-integrations/biblica/codex-migration/plan-file"
import { summarizeFile } from "@/partner-integrations/biblica/codex-migration/report"
import type { CodexProject } from "@/partner-integrations/biblica/codex-migration/types"
import { installMigrateRunnerHeader } from "../../../lib/migrate-runner-header"
import { createDestination, refuse, setLaneLanguages, type AquillaSession, type Destination } from "./aquilla-project"

const INGEST_CHUNK = 1000
const LOCAL_SYNC = "http://127.0.0.1:8789"
const LOCAL_AUTH = "http://127.0.0.1:8788"
const FALLBACK_AUTHOR = "legacy-import"
// English is the source of every Biblica Study Bible project. Codex's own
// record is not reliable here: the Hindi project names `aaf`.
const SOURCE_LANGUAGE = "eng"

export interface ApplyEnvironment {
  readonly syncBase: string
  readonly authBase: string
  readonly syncSecret: string
  readonly accessToken?: string
}

export interface ApplyArgs {
  readonly environment: ApplyEnvironment
  readonly session: AquillaSession
  readonly project: CodexProject
  readonly plans: readonly FilePlan[]
  /** The new project, checked before the planning began. */
  readonly destination: Destination
  readonly sourceLanguage?: string
  readonly targetLanguage?: string
  readonly audio: boolean
}

/** Whether `target` (already resolved) lies inside `dir`, not beside or above it. */
export function isInside(dir: string, target: string): boolean {
  const relative = path.relative(path.resolve(dir), target)
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
}

function isLocal(base: string): boolean {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname)
  } catch {
    return false
  }
}

function devVarsSecret(): string | undefined {
  const file = path.resolve("sync-worker", ".dev.vars")
  if (!fs.existsSync(file)) return undefined
  const line = fs.readFileSync(file, "utf8").split(/\r?\n/).find((entry) => /^\s*SYNC_SECRET_KEY\s*=/.test(entry))
  return line?.split("=").slice(1).join("=").trim().replace(/^["']|["']$/g, "") || undefined
}

export function readApplyEnvironment(): ApplyEnvironment {
  const syncBase = (process.env.AQUILLA_SYNC_BASE?.trim() || LOCAL_SYNC).replace(/\/+$/, "")
  const authBase = (process.env.AQUILLA_AUTH_BASE?.trim() || LOCAL_AUTH).replace(/\/+$/, "")
  if (isLocal(syncBase) !== isLocal(authBase)) {
    throw new Error("AQUILLA_SYNC_BASE and AQUILLA_AUTH_BASE must name the same environment; one is local and the other is not")
  }
  // The local dev stack's secret is in its own .dev.vars. A deployed worker's
  // secret is never read from a file in the repository.
  const syncSecret = process.env.SYNC_SECRET_KEY?.trim() || (isLocal(syncBase) ? devVarsSecret() : undefined)
  if (!syncSecret) throw new Error("SYNC_SECRET_KEY is not set")
  const accessToken = process.env.AQUILLA_ACCESS_TOKEN?.trim()
  if (!accessToken && !isLocal(authBase)) {
    throw new Error("AQUILLA_ACCESS_TOKEN is not set; creating the project needs a maintainer of the organization")
  }
  return { syncBase, authBase, syncSecret, ...(accessToken ? { accessToken } : {}) }
}

async function ingest(
  environment: ApplyEnvironment,
  projectId: string,
  events: readonly IngestEvent[],
  label: string,
): Promise<void> {
  for (let start = 0; start < events.length; start += INGEST_CHUNK) {
    const response = await fetch(`${environment.syncBase}/migrate/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${environment.syncSecret}` },
      body: JSON.stringify({
        projectId,
        events: events.slice(start, start + INGEST_CHUNK),
        deferFileCounters: true,
      }),
    })
    if (!response.ok) await refuse(response, `ingest (${label})`)
    process.stdout.write(`\r  ${label}: ${Math.min(start + INGEST_CHUNK, events.length)}/${events.length} events`)
  }
  if (events.length > 0) process.stdout.write("\n")
}

async function existingEventIds(environment: ApplyEnvironment, projectId: string): Promise<Set<string>> {
  const ids = new Set<string>()
  let after = 0
  for (;;) {
    const response = await fetch(
      `${environment.syncBase}/migrate/event-ids?projectId=${encodeURIComponent(projectId)}&after=${after}&limit=50000`,
      { headers: { Authorization: `Bearer ${environment.syncSecret}` } },
    )
    if (!response.ok) await refuse(response, "reading the project's existing events")
    const page = await response.json() as { ids: string[]; lastSeq: number; more: boolean }
    for (const id of page.ids) ids.add(id)
    if (!page.more) return ids
    after = page.lastSeq
  }
}

function syncTokens(environment: ApplyEnvironment, jwt: string, projectId: string) {
  const tokens = new Map<string, string>()
  return async (fileId: string): Promise<string> => {
    const cached = tokens.get(fileId)
    if (cached) return cached
    const response = await fetch(`${environment.authBase}/api/v2/sync-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ projectId, fileId }),
    })
    if (!response.ok) await refuse(response, "sync token")
    const token = (await response.json() as { token: string }).token
    tokens.set(fileId, token)
    return token
  }
}

async function readBackCells(
  environment: ApplyEnvironment,
  projectId: string,
  fileId: string,
  token: string,
): Promise<CellRow[]> {
  const rows: CellRow[] = []
  let cursor: string | null = null
  do {
    const query = `paired=1&limit=2000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`
    const response = await fetch(
      `${environment.syncBase}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/cells?${query}`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    if (!response.ok) await refuse(response, "reading the migrated cells back")
    const page = await response.json() as CellsPage
    rows.push(...page.cells)
    cursor = page.nextCursor
  } while (cursor)
  return rows
}

async function applyAudio(
  args: ApplyArgs,
  options: EventOptions,
  getToken: (fileId: string) => Promise<string>,
): Promise<void> {
  const { environment, project } = args
  const aquillaProjectId = args.destination.projectId
  for (const plan of args.plans) {
    const fileId = planFileId(options.projectKey, plan)
    const migrated = new Set(plan.cells.map((cell) => cell.cellId))
    const events: IngestEvent[] = []
    let missing = 0
    for (const cell of plan.pair.target?.cells ?? []) {
      if (!migrated.has(cell.metadata.id)) continue
      for (const clip of collectCellAudio(cell)) {
        const absolute = path.resolve(project.dir, clip.diskRelPath)
        // The path comes from the notebook JSON: a `../` in it would read and
        // upload a file of the operator's from outside the project folder.
        if (!isInside(project.dir, absolute)) {
          missing += 1
          continue
        }
        // A file this small is a Git LFS pointer, not the recording.
        if (!fs.existsSync(absolute) || fs.statSync(absolute).size < 1024) {
          missing += 1
          continue
        }
        const response = await fetch(
          `${environment.syncBase}/audio/${aquillaProjectId}/${fileId}/${encodeURIComponent(clip.aquillaAudioId)}`,
          {
            method: "PUT",
            headers: {
              "Content-Type": clip.mimeType || "application/octet-stream",
              Authorization: `Bearer ${await getToken(fileId)}`,
            },
            body: fs.readFileSync(absolute),
          },
        )
        if (!response.ok) await refuse(response, `audio ${clip.aquillaAudioId}`)
        events.push(audioAttachEvent(cell.metadata.id, clip, {
          projectId: aquillaProjectId,
          fileId,
          fallbackAuthor: options.fallbackAuthor,
          fallbackTs: options.fallbackTs,
        }))
      }
    }
    if (missing > 0) console.log(`  ${plan.name}: ${missing} recording(s) are not on disk (Git LFS pointers?) and were skipped`)
    await ingest(environment, aquillaProjectId, events, `${plan.name} audio`)
  }
}

/** Returns the number of files whose read-back disagrees with the plan. */
export async function applyMigration(args: ApplyArgs): Promise<number> {
  const { environment, project, plans, destination } = args
  const aquillaProjectId = destination.projectId
  installMigrateRunnerHeader()
  const projectKey = migrationKey(project.legacyId)
  const sourceLanguage = args.sourceLanguage ?? SOURCE_LANGUAGE
  const targetLanguage = args.targetLanguage ?? project.targetLanguageTag
  if (!args.sourceLanguage && project.sourceLanguageTag && project.sourceLanguageTag !== SOURCE_LANGUAGE) {
    console.log(`  note: Codex records the source language as "${project.sourceLanguageTag}"; writing "${SOURCE_LANGUAGE}" (override with --source-language)`)
  }
  const options: EventOptions = {
    projectId: aquillaProjectId,
    projectKey,
    sourceLanguage,
    ...(targetLanguage ? { targetLanguage } : {}),
    fallbackAuthor: FALLBACK_AUTHOR,
    fallbackTs: Date.now(),
  }

  console.log(`\nApplying to "${destination.name}" in ${destination.orgName} at ${environment.syncBase}`)
  await createDestination(args.session, destination)
  console.log(destination.exists
    ? `  project ${aquillaProjectId} was made by an earlier run; continuing it`
    : `  created project ${aquillaProjectId}`)
  const getToken = syncTokens(environment, args.session.jwt, aquillaProjectId)

  const fileEvents = plans.map((plan) => fileCreateEvent(plan, options))
  const planned = plans.map((plan) => cellEvents(plan, options))
  let commentEvents: IngestEvent[] = []
  let droppedComments = 0
  if (project.comments !== undefined) {
    const migrated = new Set(plans.flatMap((plan) => {
      const fileId = planFileId(projectKey, plan)
      return plan.cells.map((cell) => `${fileId}\u0000${cell.cellId}`)
    }))
    const comments = mapComments(project.comments, {
      projectId: aquillaProjectId,
      projectKey,
      fallbackTs: options.fallbackTs,
    })
    commentEvents = comments.filter((event) => migrated.has(`${event.fileId ?? ""}\u0000${event.cellId ?? ""}`))
    droppedComments = comments.length - commentEvents.length
  }
  const ours = new Set<string>([
    ...fileEvents.map((event) => event.id),
    ...planned.flatMap((events) => events.map((event) => event.id)),
    ...commentEvents.map((event) => event.id),
  ])
  const existing = await existingEventIds(environment, aquillaProjectId)
  let already = 0
  for (const id of existing) if (ours.has(id)) already += 1
  const foreign = existing.size - already
  console.log(`  the project holds ${existing.size} event(s): ${already} from an earlier run of this migration, ${foreign} from elsewhere`)
  // The project is this migration's own. Events and none of them ours means
  // the id belongs to something else, and nothing is written into that.
  if (already === 0 && foreign > 0) {
    throw new Error(`Project ${aquillaProjectId} holds ${foreign} event(s) and none from this migration; it is not the project this migration made. Nothing was written.`)
  }
  if (foreign > 0) console.log("  note: people have worked in the project since; this run only adds what is missing from the migration")

  await ingest(environment, aquillaProjectId, fileEvents, "files")

  for (const plan of plans) {
    const fileId = planFileId(projectKey, plan)
    const bytes = plan.original.bytes
    const uploaded = await uploadSourceOriginal({
      projectId: aquillaProjectId,
      fileId,
      artifactId: sourceArtifactIdFor(aquillaProjectId, fileId, plan.original.sha256),
      bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      format: "idml",
      artifactName: plan.original.name,
      bindingRole: "source",
      profileId: plan.normalized.profileId,
      profileVersion: plan.normalized.profileVersion,
      fidelity: "content-only",
      getToken,
      baseUrl: environment.syncBase,
    })
    if (uploaded.sha256.toLowerCase() !== plan.original.sha256) {
      throw new Error(`${plan.name}: the stored original hashes ${uploaded.sha256}, not ${plan.original.sha256}`)
    }
    console.log(`  ${plan.name}: original stored (${plan.original.name})`)
  }

  for (const [index, plan] of plans.entries()) {
    await ingest(environment, aquillaProjectId, planned[index]!, plan.name)
  }

  if (project.comments !== undefined) {
    if (droppedComments > 0) {
      console.log(`  ${droppedComments} comment(s) are on cells the package has no paragraph for and were not migrated`)
    }
    await ingest(environment, aquillaProjectId, commentEvents, "comments")
  }

  if (args.audio) await applyAudio(args, options, getToken)

  const fileIds = plans.map((plan) => planFileId(projectKey, plan))
  const finalized = await fetch(`${environment.syncBase}/migrate/finalize`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${environment.syncSecret}` },
    body: JSON.stringify({ projectId: aquillaProjectId, fileIds }),
  })
  if (!finalized.ok) await refuse(finalized, "finalize")

  const laneResult = await setLaneLanguages(args.session, aquillaProjectId, {
    ...(laneLanguageLabel(sourceLanguage) ? { source: laneLanguageLabel(sourceLanguage) } : {}),
    ...(laneLanguageLabel(targetLanguage) ? { target: laneLanguageLabel(targetLanguage) } : {}),
  })
  if (laneResult.updated.length > 0) {
    console.log(`  lanes: source "${laneResult.source ?? "(unset)"}", target "${laneResult.target ?? "(unset)"}"`)
  }

  console.log("\nRead back from Aquilla:")
  let mismatched = 0
  for (const plan of plans) {
    const fileId = planFileId(projectKey, plan)
    const rows = await readBackCells(environment, aquillaProjectId, fileId, await getToken(fileId))
    const cells = pairedCellsForIdmlAlignment(rows)
    const summary = summarizeFile(plan)
    const translated = cells.filter((cell) => (cell.translated ?? "").trim()).length
    const unplaced = unplacedIdmlTranslationCount(cells)
    const expectedUnplaced = summary.outcomes.pending + summary.outcomes.unstyled
    const ok = cells.length === summary.paragraphs && translated === summary.translated && unplaced <= expectedUnplaced
    if (!ok) mismatched += 1
    console.log(
      `  ${ok ? "ok" : "!!"}  ${plan.name}: ${cells.length}/${summary.paragraphs} cells, `
      + `${translated}/${summary.translated} translations, ${unplaced} the app would still offer to align`,
    )
  }
  return mismatched
}
