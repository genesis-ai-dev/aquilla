// A public, read-only copy of translated Scripture, in the JSON format Seed
// Bible reads. Publishing is an export anyone on the internet can read, so:
//   - the whole feature is off unless PUBLISHED_BIBLES_ENABLED is "true";
//   - the project must opt in (`publishedBiblesEnabled`), checked when a link is
//     made and on every public read, so turning it off takes its links down;
//   - making a link takes Maintainer, or the org's export floor if higher;
//   - the creator must still clear that bar on EVERY public read, so a removed
//     or demoted creator's links stop working, as do archived projects' links;
//   - only target text is served (see bible-api.ts).
// The token sits in the path because Seed Bible drops query strings.
import { reviewInput, reviewKey, sharedNotes } from "./annotations"
import { manifest, scriptureFile, type Scope, type Passage } from "./manifest"
import { parseUnitRef } from "../../../src/lib/bible-document/unit-ref"
import { z } from "zod"
import { verifyTokenForProject } from "../auth"
import { checkProjectMembershipDetailed } from "../events/membership"
import { resolveExportFloor } from "../events/export-floor"
import { ROLE } from "../events/role-policy"
import { orderCellsByAnchor } from "../../../db/shared/link-file-match"
import { LICENCE_IDS, type LicenceId } from "../../../src/lib/published/licences"
import { TWO_TO_THREE } from "../../../db/shared/asr-models"
import { languageDefaultDirection } from "../../../db/shared/text-direction"
import { loadVirtualSourceFile, type ManifestR2Bucket } from "../../../db/shared/virtual-source-store"
import { laneDisplayName, laneLanguage, laneLanguageCode } from "../../../src/lib/lanes/lane-display"
import {
  availableTranslations, booksResponse, chapterResponse,
  type PublishedLine, type TranslationMeta,
} from "./bible-api"

export interface PublishedEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  SNAPSHOTS?: ManifestR2Bucket
  PUBLISHED_BIBLES_ENABLED?: string
}

interface PublishedRow extends Scope {
  annotation_key: string | null
  token: string; file_id: string | null; created_by: number | string
  name: string; revoked_at: number | string | null; license: LicenceId | null
}

const createSchema = z.object({
  projectId: z.string().min(1).max(256),
  fileId: z.string().min(1).max(256).optional(),
  selection: z.array(z.string().min(1).max(256)).min(1).max(256).nullable().optional(),
  laneId: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  approvedOnly: z.boolean().default(false),
  license: z.enum(LICENCE_IDS).nullable().default(null),
}).strict().refine(x => (x.fileId !== undefined) !== (x.selection !== undefined))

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
  db: AquillaDb, r2: ManifestR2Bucket | undefined, row: Scope & { file_id: string }, passage?: Passage,
): Promise<PublishedLine[]> {
  const virtual = r2 ? await loadVirtualSourceFile(db, r2, row.project_id, row.file_id) : null
  let sources: Array<{ cellId: string; ref: string | null; type: string | null; paragraphStart: boolean; hidden: boolean; blank: boolean }>
  if (virtual) {
    sources = virtual.rows.map((cell) => ({
      cellId: cell.cell_id, ref: cell.canonical_ref, type: cell.type,
      paragraphStart: cell.metadata?.paragraphStart === true, hidden: cell.hidden_at !== null,
      blank: !cell.value.trim(),
    }))
  } else {
    const { results } = await db.prepare(`SELECT cell_id, canonical_ref, type, anchor_cell_id, hidden_at,
        COALESCE(metadata->>'paragraphStart', '') AS paragraph_start,
        value !~ '\\S' AS blank
      FROM cells WHERE project_id = ? AND file_id = ? AND side = 'source' AND tombstoned_at IS NULL
      ORDER BY event_id`)
      .bind(row.project_id, row.file_id).all<{
        cell_id: string; canonical_ref: string | null; type: string | null
        anchor_cell_id: string | null; hidden_at: number | string | null; paragraph_start: string; blank: boolean
      }>()
    sources = orderCellsByAnchor(results.map((cell) => ({
      cellId: cell.cell_id, anchorCellId: cell.anchor_cell_id, ref: cell.canonical_ref, type: cell.type,
      paragraphStart: cell.paragraph_start === "true", hidden: cell.hidden_at !== null, blank: cell.blank,
    })))
  }
  sources = sources.filter(cell => !cell.hidden)
  if (passage) {
    // Unaddressed headings belong to the following verse.
    let include = false
    const selected = new Set<string>()
    for (let i = sources.length - 1; i >= 0; i--) {
      const cell = sources[i]
      const unit = parseUnitRef(cell.ref)
      if (cell.type !== "heading" && cell.type !== "paratext" && !unit.headingMarker && /^\d/.test(unit.label)) {
        include = unit.chapter === passage.chapter && cell.ref?.split(" ")[0].toUpperCase() === passage.book
      }
      if (include) selected.add(cell.cellId)
    }
    sources = sources.filter(cell => selected.has(cell.cellId))
  }
  if (!sources.length) return []
  const { results: targets } = await db.prepare(`SELECT c.cell_id, c.value, c.validated FROM cells c
    WHERE c.project_id = ? AND c.file_id = ? AND c.side = 'target' AND c.tombstoned_at IS NULL
      AND c.lane_id = ? AND c.cell_id IN (SELECT jsonb_array_elements_text(?::text::jsonb))`)
    .bind(row.project_id, row.file_id, row.lane_id, JSON.stringify(sources.map(c => c.cellId))).all<{ cell_id: string; value: string | null; validated: number }>()
  const textByCell = new Map(targets.map((cell) => [cell.cell_id, cell.value ?? ""]))
  if (row.approved_only) {
    // Several lines can make up one verse. Half a verse is not an approved
    // verse, so one unapproved or untranslated line holds back the others.
    const verseOf = (cell: { cellId: string; ref: string | null; type: string | null }) => {
      const { chapter, label } = parseUnitRef(cell.ref)
      // A heading or note can share a verse's address without being part of it.
      return label && cell.type !== "heading" && cell.type !== "paratext" ? `${cell.ref!.split(" ")[0]} ${chapter}:${Number.parseInt(label, 10)}` : cell.cellId
    }
    const approved = new Set(targets.filter(cell => cell.validated === 1).map(cell => cell.cell_id))
    // A blank source line has nothing to translate, so only text on it needs approval.
    const heldBack = new Set(sources.filter(cell => !approved.has(cell.cellId)
      && !(cell.blank && !textByCell.get(cell.cellId)?.trim())).map(verseOf))
    for (const cell of sources) if (heldBack.has(verseOf(cell))) textByCell.delete(cell.cellId)
  }
  return sources.map((cell) => ({
    cellId: cell.cellId, ref: cell.ref, type: cell.type, paragraphStart: cell.paragraphStart, text: textByCell.get(cell.cellId) ?? "",
  }))
}

const byAgent = (event: string) => `COALESCE(${event}.provenance->>'origin' = 'agent', FALSE)`

/**
 * Does the link serve AI text that no person has reviewed? `ai_drafted` alone
 * misses text an agent wrote without declaring it a draft, and an agent can
 * also cast an approval, so both are read from the event log.
 * An imported translation can carry the agent mark too, but is not AI text.
 */
async function hasUnreviewedAi(db: AquillaDb, scope: Scope, fileIds: string[]): Promise<boolean> {
  return await db.prepare(`SELECT 1 AS found FROM cells c
    LEFT JOIN events head ON head.id = c.event_id
    WHERE c.project_id = ? AND c.lane_id = ? AND c.side = 'target' AND c.tombstoned_at IS NULL
      AND c.file_id IN (SELECT jsonb_array_elements_text(?::text::jsonb))
      AND TRIM(c.value) <> '' AND (c.validated = 1 OR NOT ?::boolean)
      AND CASE WHEN c.ai_drafted = 1 THEN TRUE
        -- CASE keeps this order, so only a payload that can match is parsed.
        WHEN ${byAgent("head")} OR head.payload LIKE '%"ai_suggestion"%' OR head.payload LIKE '%"agent_run_id"%'
        THEN (${byAgent("head")} AND head.payload::jsonb->'imported_origin' IS NULL)
          OR head.payload::jsonb->>'ai_suggestion' = 'true' OR head.payload::jsonb->>'agent_run_id' IS NOT NULL
        ELSE FALSE END
      AND NOT EXISTS (SELECT 1 FROM cells s WHERE s.project_id = c.project_id AND s.file_id = c.file_id
        AND s.cell_id = c.cell_id AND s.side = 'source' AND (s.hidden_at IS NOT NULL OR s.tombstoned_at IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM cell_validators v WHERE v.project_id = c.project_id AND v.file_id = c.file_id
        AND v.cell_id = c.cell_id AND v.lane_id = c.lane_id AND v.event_id = c.event_id
        AND NOT EXISTS (SELECT 1 FROM events vote WHERE vote.project_id = v.project_id AND vote.file_id = v.file_id
          AND vote.cell_id = v.cell_id AND vote.kind = 'cell.validate' AND vote.author = v.username
          AND vote.server_ts = v.decided_ts AND ${byAgent("vote")}))
    LIMIT 1`)
    .bind(scope.project_id, scope.lane_id, JSON.stringify(fileIds), scope.approved_only).first() !== null
}

const AI_NOTICE_TTL_MS = 60_000
const AI_NOTICE_WAIT_MS = 5_000
const AI_NOTICE_MAX_LINKS = 500
/** One answer per link, for this isolate only. Holds the promise so that concurrent misses share a scan. */
const aiNotices = new Map<string, { key: string; expiresAt: number; answer: Promise<boolean>; settled: boolean }>()

/**
 * `hasUnreviewedAi` for one link. It reads the whole link, so chapters reuse
 * an answer for up to AI_NOTICE_TTL_MS. File revisions are in the key, so a new
 * edit or approval is seen at once, with its agent mark: both land in one
 * transaction. The TTL bounds what moves no revision, such as a retried commit
 * marking events an earlier attempt left unmarked. The catalog and book list
 * ask again (`live`) and refresh the answer.
 *
 * [Pen test] API security (2026-12-31): a `live` request still joins a scan
 * that is already running. The catalog needs no account, so without this
 * every request sent together started its own scan of the whole link, and
 * one reader with the link could hold as many of them open as they liked. A
 * scan that has not answered yet is as fresh as one started now.
 */
async function unreviewedAi(
  db: AquillaDb, row: PublishedRow, files: Array<{ id: string; revision: string }>, live: boolean,
): Promise<boolean> {
  const key = JSON.stringify([row.project_id, row.lane_id, row.approved_only, files.map(file => [file.id, file.revision])])
  const known = aiNotices.get(row.token)
  if (known?.key === key && Date.now() < known.expiresAt && (!live || !known.settled)) {
    // The request that started a scan can be cancelled, and then it never
    // settles. Stop waiting for it and scan here instead.
    let timer: ReturnType<typeof setTimeout> | undefined
    const gaveUp = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), AI_NOTICE_WAIT_MS) })
    try {
      const answer = await Promise.race([known.answer, gaveUp])
      if (answer !== null) return answer
    } finally {
      clearTimeout(timer)
    }
  }
  const entry = { key, expiresAt: Date.now() + AI_NOTICE_TTL_MS, answer: hasUnreviewedAi(db, row, files.map(file => file.id)), settled: false }
  // A failed scan is dropped below; marking it here keeps a `live` request from waiting on it.
  void entry.answer.then(() => { entry.settled = true }, () => { entry.settled = true })
  aiNotices.delete(row.token)
  aiNotices.set(row.token, entry)
  if (aiNotices.size > AI_NOTICE_MAX_LINKS) aiNotices.delete(aiNotices.keys().next().value!)
  try {
    return await entry.answer
  } catch (error) {
    if (aiNotices.get(row.token) === entry) aiNotices.delete(row.token)
    throw error
  }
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

function translationMeta(row: PublishedRow, lane: Lane, mountPrefix: string): Omit<TranslationMeta, "unreviewedAi"> {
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
    license: row.license,
    approvedOnly: row.approved_only,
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

function publication(db: AquillaDb, env: PublishedEnv, scope: Scope, passage?: Passage) {
  return manifest(db, scope, (file_id, part) =>
    loadLines(db, env.SNAPSHOTS, { ...scope, file_id }, part), passage)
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
        CASE WHEN p.file_id IS NULL THEN p.selection ELSE jsonb_build_array(p.file_id) END AS selection,
        p.annotation_key IS NOT NULL AS "reviewEnabled",
        p.start_book AS "startBook", p.start_chapter AS "startChapter",
        p.approved_only AS "approvedOnly", p.license
      FROM published_bibles p LEFT JOIN files f ON f.project_id = p.project_id AND f.id = p.file_id
      WHERE p.project_id = ? AND p.revoked_at IS NULL AND (p.file_id IS NULL OR (f.id IS NOT NULL AND f.deleted_at IS NULL))
      ORDER BY p.created_at DESC LIMIT 100`).bind(projectId).all()
    const languages = (await targetLanes(db, projectId))
      .map((lane) => ({ laneId: lane.id, name: laneDisplayName(laneIdentity(lane)) }))
    const { results: files } = await db.prepare(`SELECT f.id AS "fileId", f.name
      FROM files f WHERE f.project_id = ? AND ${scriptureFile} ORDER BY f.name, f.id`)
      .bind(projectId).all()
    return Response.json({ published: results, files, languages })
  }
  if (!await isEnabled(db, projectId)) {
    return jsonError("Turn on Public Bible links in this project's settings first.", 403)
  }
  const { fileId, laneId, name, approvedOnly, license } = parsed.data
  const selection = fileId ? [fileId] : parsed.data.selection ?? null
  const scope = { project_id: projectId, lane_id: laneId, selection, approved_only: approvedOnly }
  if (!(await targetLanes(db, projectId)).some((lane) => lane.id === laneId)) {
    return jsonError("That language is no longer available.", 404)
  }
  const { books, files } = await publication(db, env, scope)
  if (selection && files.length !== selection.length) return jsonError("File unavailable.", 404)
  const start = books.flatMap((book) => book.chapters.map((chapter) => ({ book: book.id, chapter })))
    .find(({ chapter }) => chapter.numberOfVerses > 0)
  if (!start) return jsonError(approvedOnly
    ? "There are no approved verses to publish in that language yet."
    : "This file has no translated Bible verses in that language.", 400)
  const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "")
  await db.prepare(`INSERT INTO published_bibles
      (token, project_id, file_id, lane_id, created_by, name, start_book, start_chapter, created_at, selection, approved_only, license)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?, ?)`)
    .bind(token, projectId, fileId ?? null, laneId, auth.claims.userId, name, start.book, start.chapter.number, Date.now(),
      selection ? JSON.stringify(selection) : null, approvedOnly, license).run()
  return Response.json(
    { token, name, fileId, selection, fileName: files[0]?.name, startBook: start.book, startChapter: start.chapter.number, approvedOnly, license },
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

  const route = /^\/published\/([a-f0-9]{64})\/(revoke|upgrade|loads|review|notes|api\/(.+)\.json)$/.exec(url.pathname)
  if (!route) return gone()
  const row = await db.prepare(`SELECT p.token, p.project_id, p.file_id, p.lane_id, p.created_by, p.name, p.revoked_at, p.selection, p.annotation_key,
      p.approved_only, p.license
    FROM published_bibles p LEFT JOIN files f ON f.project_id = p.project_id AND f.id = p.file_id
    WHERE p.token = ? AND (p.file_id IS NULL OR (f.id IS NOT NULL AND f.deleted_at IS NULL))`).bind(route[1]).first<PublishedRow>()
  if (!row) return gone()
  // Old workers can still insert a single-file link during a rolling deploy.
  if (row.file_id !== null) row.selection = [row.file_id]

  if (route[2] === "revoke") {
    if (request.method !== "POST") return jsonError("Method not allowed", 405)
    const auth = await verifyTokenForProject(bearer(request), row.project_id, env.SYNC_SECRET_KEY)
    if (!auth.ok || !await mayPublish(db, row.project_id, auth.claims.userId)) return gone()
    await db.prepare("UPDATE published_bibles SET revoked_at = ? WHERE token = ?").bind(Date.now(), row.token).run()
    return Response.json({ revoked: true })
  }

  if (row.revoked_at !== null || !await isEnabled(db, row.project_id) || !await mayPublish(db, row.project_id, Number(row.created_by))) return gone()
  const lane = (await targetLanes(db, row.project_id)).find((candidate) => candidate.id === row.lane_id)
  if (!lane) return gone()
  const identity = translationMeta(row, lane, mountPrefix)
  if (!route[3]) {
    const auth = await verifyTokenForProject(bearer(request), row.project_id, env.SYNC_SECRET_KEY)
    if (!auth.ok || !await mayPublish(db, row.project_id, auth.claims.userId)) return gone()
    if (route[2] === "loads" && request.method === "GET") {
      const { results } = await db.prepare(`SELECT book, chapter, verses, loads
        FROM published_chapter_loads WHERE token = ? ORDER BY book, chapter, verses`).bind(row.token).all()
      return Response.json(results)
    }
    if (request.method !== "POST") return gone()
    if (route[2] === "upgrade") {
      await db.prepare("UPDATE published_bibles SET file_id = NULL, selection = NULL WHERE token = ?")
        .bind(row.token).run()
      return Response.json({ upgraded: true })
    }
    try {
      if (route[2] === "review") {
        const input = reviewInput.safeParse(await readBody(request))
        if (!row.annotation_key && !input.success) return jsonError("Connect Seed Bible first.", 400)
        const key = row.annotation_key ?? await reviewKey(db, row.token, input.data!.key)
        return Response.json({ key }, { headers: { "Cache-Control": "no-store" } })
      }
      if (route[2] === "notes" && row.annotation_key) {
        const notes = await sharedNotes(row.annotation_key, identity.id,
          passage => publication(db, env, row, passage))
        return Response.json(notes, { headers: { "Cache-Control": "no-store" } })
      }
    } catch {
      return jsonError("Seed Bible feedback is unavailable.", 502)
    }
    return gone()
  }
  if (request.method !== "GET") return jsonError("Method not allowed", 405)
  const chapter = /^([^/]+)\/([1-3]?[A-Z]{2,3})\/(\d{1,3})$/.exec(route[3])
  const passage = chapter && chapter[1] === identity.id
    ? { book: chapter[2], chapter: Number(chapter[3]) } : undefined
  if (!passage && route[3] !== "available_translations" && route[3] !== identity.id + "/books") return gone()
  const { books, files, served } = await publication(db, env, row, passage)
  if (!books.length) return gone()
  const meta = { ...identity, unreviewedAi: await unreviewedAi(db, row, files.filter(file => served.includes(file.id)), !passage) }
  if (!passage) return Response.json(route[3] === "available_translations"
    ? availableTranslations(meta, books) : booksResponse(meta, books))
  const found = chapterResponse(meta, books, passage.book, passage.chapter)
  if (!found) return gone()
  const verses = found.chapter.content.flatMap(item => item.type === "verse" ? [item.number] : [])
  try {
    await db.prepare(`INSERT INTO published_chapter_loads (token, book, chapter, verses)
      VALUES (?, ?, ?, ?) ON CONFLICT (token, book, chapter, verses)
      DO UPDATE SET loads = published_chapter_loads.loads + 1`)
      .bind(row.token, passage.book, passage.chapter, JSON.stringify([...new Set(verses)])).run()
  } catch {
    console.warn("Could not count a published chapter load")
  }
  return Response.json(found)
}
