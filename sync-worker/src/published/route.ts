// A public, read-only copy of one translated file, in the JSON format Seed
// Bible reads. Publishing is an export anyone on the internet can read, so:
//   - the whole feature is off unless PUBLISHED_BIBLES_ENABLED is "true";
//   - the project must opt in (`publishedBiblesEnabled`), checked when a link is
//     made and on every public read, so turning it off takes its links down;
//   - making a link takes Maintainer, or the org's export floor if higher;
//   - the creator must still clear that bar on EVERY public read, so a removed
//     or demoted creator's links stop working, as do archived projects' links;
//   - only target text is served (see bible-api.ts).
// The token sits in the path because Seed Bible drops query strings.
import { z } from "zod"
import { verifyTokenForProject } from "../auth"
import { checkProjectMembershipDetailed } from "../events/membership"
import { resolveExportFloor } from "../events/export-floor"
import { ROLE } from "../events/role-policy"
import { orderCellsByAnchor } from "../../../db/shared/link-file-match"
import { TWO_TO_THREE } from "../../../db/shared/asr-models"
import { languageDefaultDirection } from "../../../db/shared/text-direction"
import { loadVirtualSourceFile, type ManifestR2Bucket } from "../../../db/shared/virtual-source-store"
import { laneDisplayName, laneLanguage, laneLanguageCode } from "../../../src/lib/lanes/lane-display"
import {
  availableTranslations, booksResponse, buildBooks, chapterResponse,
  type PublishedLine, type TranslationMeta,
} from "./bible-api"

export interface PublishedEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  SNAPSHOTS?: ManifestR2Bucket
  PUBLISHED_BIBLES_ENABLED?: string
}

interface PublishedRow {
  token: string; project_id: string; file_id: string; lane_id: string; created_by: number | string
  name: string; revoked_at: number | string | null
}

const createSchema = z.object({
  projectId: z.string().min(1).max(256),
  fileId: z.string().min(1).max(256),
  laneId: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(120),
}).strict()

const MAX_BODY_BYTES = 10_000
const jsonError = (error: string, status: number) => Response.json({ error }, { status })
/** One answer for unknown, revoked and no-longer-allowed, so a guess learns nothing. */
const gone = () => jsonError("This published Bible is unavailable.", 404)
const bearer = (request: Request) => request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? ""

/** Fails closed: a role that cannot be read is not a role. */
async function mayPublish(db: AquillaDb, projectId: string, userId: number): Promise<boolean> {
  const live = await db.prepare("SELECT id FROM projects WHERE id = ? AND archived_at IS NULL AND is_active = TRUE")
    .bind(projectId).first()
  if (!live) return false
  const [{ status, roleLevel }, floor] = await Promise.all([
    checkProjectMembershipDetailed(db, projectId, userId),
    resolveExportFloor(db, projectId),
  ])
  return status === "ok" && roleLevel !== null && roleLevel >= Math.max(ROLE.MAINTAINER, floor)
}

/** The project's own opt-in. Absent, false or anything but a real `true` is off. */
async function isEnabled(db: AquillaDb, projectId: string): Promise<boolean> {
  return await db.prepare(`SELECT 1 AS on_now FROM project_settings
    WHERE project_id = ? AND (settings::jsonb)->'publishedBiblesEnabled' = 'true'::jsonb`)
    .bind(projectId).first() !== null
}

/** The file's lines in document order, hidden and deleted ones left out. */
async function loadLines(
  db: AquillaDb, r2: ManifestR2Bucket | undefined, row: Pick<PublishedRow, "project_id" | "file_id" | "lane_id">,
): Promise<PublishedLine[]> {
  const virtual = r2 ? await loadVirtualSourceFile(db, r2, row.project_id, row.file_id) : null
  let sources: Array<{ cellId: string; ref: string | null; type: string | null; paragraphStart: boolean; hidden: boolean }>
  if (virtual) {
    sources = virtual.rows.map((cell) => ({
      cellId: cell.cell_id, ref: cell.canonical_ref, type: cell.type,
      paragraphStart: cell.metadata?.paragraphStart === true, hidden: cell.hidden_at !== null,
    }))
  } else {
    const { results } = await db.prepare(`SELECT cell_id, canonical_ref, type, anchor_cell_id, hidden_at,
        COALESCE(metadata->>'paragraphStart', '') AS paragraph_start
      FROM cells WHERE project_id = ? AND file_id = ? AND side = 'source' AND tombstoned_at IS NULL
      ORDER BY event_id`)
      .bind(row.project_id, row.file_id).all<{
        cell_id: string; canonical_ref: string | null; type: string | null
        anchor_cell_id: string | null; hidden_at: number | string | null; paragraph_start: string
      }>()
    sources = orderCellsByAnchor(results.map((cell) => ({
      cellId: cell.cell_id, anchorCellId: cell.anchor_cell_id, ref: cell.canonical_ref, type: cell.type,
      paragraphStart: cell.paragraph_start === "true", hidden: cell.hidden_at !== null,
    })))
  }
  const { results: targets } = await db.prepare(`SELECT c.cell_id, c.value FROM cells c
    WHERE c.project_id = ? AND c.file_id = ? AND c.side = 'target' AND c.tombstoned_at IS NULL
      AND c.lane_id = ?`)
    .bind(row.project_id, row.file_id, row.lane_id).all<{ cell_id: string; value: string | null }>()
  const textByCell = new Map(targets.map((cell) => [cell.cell_id, cell.value ?? ""]))
  return sources.filter((cell) => !cell.hidden).map((cell) => ({
    ref: cell.ref, type: cell.type, paragraphStart: cell.paragraphStart, text: textByCell.get(cell.cellId) ?? "",
  }))
}

interface Lane { id: string; language: string | null; name: string | null; lang_code: string | null; legacy_tag: string | null }

/** The project's target languages that are still in use. */
async function targetLanes(db: AquillaDb, projectId: string): Promise<Lane[]> {
  const { results } = await db.prepare(`SELECT id, language, name, lang_code, legacy_tag FROM lanes
    WHERE project_id = ? AND role = 'target' AND archived_at IS NULL ORDER BY position, id`)
    .bind(projectId).all<Lane>()
  return results
}

const laneIdentity = (lane: Lane) =>
  ({ role: "target" as const, language: lane.language, name: lane.name, langCode: lane.lang_code })

function translationMeta(row: PublishedRow, lane: Lane, mountPrefix: string): TranslationMeta {
  const identity = laneIdentity(lane)
  const context = { role: "target" as const, legacyTag: lane.legacy_tag }
  const language = laneLanguage(identity, context)
  const code = laneLanguageCode(identity, context)
  const base = code?.split("-")[0].toLowerCase() ?? ""
  return {
    id: `aq_${row.token.slice(0, 8)}`,
    name: row.name,
    shortName: row.name.split(/\s+/).map((word) => [...word][0]).join("").slice(0, 6).toUpperCase(),
    // Seed Bible groups Bibles by three-letter code ("spa"); Aquilla stores "es".
    language: TWO_TO_THREE[base] ?? (base || "und"),
    languageName: language || "Unknown",
    textDirection: languageDefaultDirection(code ?? language),
    apiPath: `${mountPrefix}/published/${row.token}/api`,
  }
}

async function readBody(request: Request): Promise<unknown> {
  // The caller is checked after this, so the size is capped while reading.
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let text = ""
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) { await reader.cancel(); return null }
    text += decoder.decode(value, { stream: true })
  }
  try { return JSON.parse(text + decoder.decode()) as unknown } catch { return null }
}

async function manage(request: Request, url: URL, env: PublishedEnv, db: AquillaDb, secret: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return jsonError("Method not allowed", 405)
  const parsed = request.method === "POST" ? createSchema.safeParse(await readBody(request)) : null
  if (parsed && !parsed.success) return jsonError("Choose a file and a name of up to 120 characters.", 400)
  const projectId = parsed ? parsed.data.projectId : url.searchParams.get("projectId") ?? ""
  const auth = await verifyTokenForProject(bearer(request), projectId, secret)
  if (!auth.ok) return jsonError("Unauthorized", 401)
  if (!await mayPublish(db, projectId, auth.claims.userId)) {
    return jsonError("You need permission to export this project before you can publish from it.", 403)
  }
  if (!parsed) {
    const { results } = await db.prepare(`SELECT p.token, p.name, p.file_id AS "fileId", f.name AS "fileName",
        p.start_book AS "startBook", p.start_chapter AS "startChapter"
      FROM published_bibles p JOIN files f ON f.project_id = p.project_id AND f.id = p.file_id
      WHERE p.project_id = ? AND p.revoked_at IS NULL AND f.deleted_at IS NULL
      ORDER BY p.created_at DESC LIMIT 100`).bind(projectId).all()
    const languages = (await targetLanes(db, projectId))
      .map((lane) => ({ laneId: lane.id, name: laneDisplayName(laneIdentity(lane)) }))
    return Response.json({ published: results, languages })
  }
  if (!await isEnabled(db, projectId)) {
    return jsonError("Turn on Public Bible links in this project's settings first.", 403)
  }
  const { fileId, laneId, name } = parsed.data
  const file = await db.prepare("SELECT name FROM files WHERE project_id = ? AND id = ? AND deleted_at IS NULL")
    .bind(projectId, fileId).first<{ name: string }>()
  if (!file) return jsonError("That file is no longer available.", 404)
  if (!(await targetLanes(db, projectId)).some((lane) => lane.id === laneId)) {
    return jsonError("That language is no longer available.", 404)
  }
  const books = buildBooks(await loadLines(
    db, env.SNAPSHOTS, { project_id: projectId, file_id: fileId, lane_id: laneId },
  ))
  const start = books.flatMap((book) => book.chapters.map((chapter) => ({ book: book.id, chapter })))
    .find(({ chapter }) => chapter.numberOfVerses > 0)
  if (!start) return jsonError("This file has no translated Bible verses in that language.", 400)
  const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "")
  await db.prepare(`INSERT INTO published_bibles 
      (token, project_id, file_id, lane_id, created_by, name, start_book, start_chapter, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(token, projectId, fileId, laneId, auth.claims.userId, name, start.book, start.chapter.number, Date.now()).run()
  return Response.json(
    { token, name, fileId, fileName: file.name, startBook: start.book, startChapter: start.chapter.number },
    { status: 201 },
  )
}

export async function handlePublishedRequest(
  request: Request, env: PublishedEnv, mountPrefix: string,
): Promise<Response | null> {
  const url = new URL(request.url)
  if (url.pathname !== "/published" && !url.pathname.startsWith("/published/")) return null
  if (env.PUBLISHED_BIBLES_ENABLED !== "true") return jsonError("Publishing is switched off.", 404)
  if (!env.AQUILLA_PG || !env.SYNC_SECRET_KEY) return jsonError("Publishing is unavailable.", 503)
  const db = env.AQUILLA_PG
  if (url.pathname === "/published") return manage(request, url, env, db, env.SYNC_SECRET_KEY)

  const route = /^\/published\/([a-f0-9]{64})\/(revoke|api\/(.+)\.json)$/.exec(url.pathname)
  if (!route) return gone()
  const row = await db.prepare(`SELECT p.token, p.project_id, p.file_id, p.lane_id, p.created_by, p.name, p.revoked_at
    FROM published_bibles p JOIN files f ON f.project_id = p.project_id AND f.id = p.file_id AND f.deleted_at IS NULL
    WHERE p.token = ?`).bind(route[1]).first<PublishedRow>()
  if (!row) return gone()

  if (route[2] === "revoke") {
    if (request.method !== "POST") return jsonError("Method not allowed", 405)
    const auth = await verifyTokenForProject(bearer(request), row.project_id, env.SYNC_SECRET_KEY)
    if (!auth.ok || !await mayPublish(db, row.project_id, auth.claims.userId)) return gone()
    await db.prepare("UPDATE published_bibles SET revoked_at = ? WHERE token = ?").bind(Date.now(), row.token).run()
    return Response.json({ revoked: true })
  }

  if (request.method !== "GET") return jsonError("Method not allowed", 405)
  if (row.revoked_at !== null || !await isEnabled(db, row.project_id) || !await mayPublish(db, row.project_id, Number(row.created_by))) return gone()
  const lane = (await targetLanes(db, row.project_id)).find((candidate) => candidate.id === row.lane_id)
  if (!lane) return gone()
  const meta = translationMeta(row, lane, mountPrefix)
  const books = buildBooks(await loadLines(db, env.SNAPSHOTS, row))
  if (route[3] === "available_translations") return Response.json(availableTranslations(meta, books))
  if (route[3] === `${meta.id}/books`) return Response.json(booksResponse(meta, books))
  const chapter = /^([^/]+)\/([1-3]?[A-Z]{2,3})\/(\d{1,3})$/.exec(route[3])
  const found = chapter && chapter[1] === meta.id
    ? chapterResponse(meta, books, chapter[2], Number(chapter[3])) : null
  return found ? Response.json(found) : gone()
}
