// Project-scoped file read routes.
//
//   GET /api/v1/projects/:projectId/files            (?trash=1, ?limit=&cursor=, ?lane=)
//   GET /api/v1/projects/:projectId/files/:fileId    (?lane=)
//
// AQU-2118: `?lane=<tag>` pins the FILLED / APPROVED counters (and, AQU-2111,
// the audio pair beside them) to that target lane's progress row — the
// sidebar passes the lane its switcher shows.
// Without it the counters stay pinned to the project's bridge / only lane,
// byte-identical to before.
//
// The listing returns { files, nextCursor }. `limit` (max 500) turns on keyset
// paging; `nextCursor` is null when there is no further page. Without `limit`
// every file comes back in one response, as before.
//
// Both return the same shape (one record vs an array). Reads the `files`
// table directly — the rollup counters there are projected from the event
// log via writeProjection() on every onSave, so a /files response is the
// dashboard's view of the project without round-tripping through Y.Doc.
//
// Auth: Authorization: Bearer <sync-token JWT>. The token's `projectId`
// claim must match the path's :projectId. Token role is implicitly the
// project-membership check (identity mints tokens only for members).

import { readFileExtension, type FileExtensionMeta } from '../../../shared/tools/file-extension'
import { parseOrgFileLink, type OrgFileLinkMeta } from '../../../shared/org-files'
import { verifyTokenForProject, type SyncTokenClaims } from "../auth"
import { resolveCorpusMarker } from "./corpus-marker"
import { usableSortIndex } from "./sort-index"
import { loadTargetLaneIdentities } from "../../../db/shared/lane-visibility"
import { sourceLaneIdSql, targetLaneIdSql } from "../../../db/shared/lane-sql"
import { readDeclaredLanguages } from "../../../db/shared/file-declared-languages"
import { notHiddenFileSql } from "../../../db/shared/counted-files"
import { lanesForRequestedTag, legacyTagsForVisibleLanes } from "../../../src/lib/lanes/read-wall"
import { laneTagAllowed, loadTargetLanes, visibleLanesForRead } from "./lane-read-wall"
import { effectiveThresholdSql } from '../../../db/shared/validation-threshold'
import { loadJoinedCopies, type JoinedInto } from './joined-copies'

export interface FilesReadEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  /** AQU-730. Unset locally and in e2e. */
  LANE_READ_WALL?: string
}

interface FileRowRaw {
  id: string
  project_id: string
  name: string
  role: string | null
  kind: string | null
  anchor_file_id: string | null
  event_id: string
  meta: string
  cell_count: number
  approved_count: number
  filled_count: number
  /** AQU-2111: the audio twin of the pair above, for this file's pinned lane.
   *  Zero when the file has no projection row — `files` carries no audio
   *  rollup to fall back on, exactly as the per-file progress read has it. */
  audio_count: number
  audio_validated_count: number
  /** Untouched machine drafts for a one-language project. Null when several
   *  target languages mean the files counter is not this lane's number. */
  ai_drafted_count: number | null
  word_count: number
  last_edit_at: number | null
  deleted_at: number | null
  /** AQU-656: true when file_source_blobs has a row (pointer or legacy inline). */
  has_original_source: boolean | number | null
  head_revision_n?: number | null
  source_virtual?: boolean | null
}

interface FileSummary {
  fileId: string
  projectId: string
  name: string
  /** Backward-compatible: derived from `kind ?? role ?? 'codex'`. */
  fileType: string
  role: string | null
  kind: string | null
  /** The file this one hangs off. A `role: "audio-cues"` sibling points at the
   *  text file whose timeline its cues annotate; that pairing is the only link
   *  between them, since the sibling never appears in a file list. Null on
   *  ordinary files. */
  anchorFileId: string | null
  eventId: string
  /** AQU-1596: what the file's header *claimed*, as import information. Never
   *  a lane's language — a Macula file declares `hbo`, and a translation
   *  imported into the French lane may declare Spanish. Surfaces that show a
   *  language to a user read it off the lane, not off here. */
  declaredSourceLanguage: string | null
  declaredTargetLanguage: string | null
  sourceTextDirection: 'ltr' | 'rtl' | null
  targetTextDirection: 'ltr' | 'rtl' | null
  /** Timeline-segment-model order lens, read from meta. Null ⇒ client treats
   *  it as 'sequence'. */
  orderedBy: string | null
  /** Timeline editor: core video URL for the preview, read from meta. Null ⇒
   *  no video linked. */
  coreMediaUrl: string | null
  /** The file's audio timing mode (file.timing.set), read from meta. Null ⇒
   *  the project-level default applies. */
  timingMode: 'dubbing' | 'audioFirst' | null
  /** The file's own Delivers (file.delivers.set), read from meta. Null ⇒
   *  none of its own: it delivers its language's (question 276, Sam, Dec 10). */
  delivers: 'text' | 'audio' | 'text_and_audio' | null
  /** The file's added references (file.references.set), read from meta: the
   *  ids of the other files it shows as read-only rows. [] ⇒ none. */
  references: string[]
  /**
   * What the audio-VTT import did about drift, read from
   * `meta.aquillaImport.audioVtt.timebase`. Null on every file that is not an
   * audio-cue sibling, and on siblings imported before this was recorded.
   *
   * Forwarded rather than recomputed: the measurement happened once, against
   * the reference file, at import — there is nothing here that could measure it
   * again, and a second opinion that disagreed with the correction actually
   * applied would be worse than silence. The project report reads this to say
   * whether an episode's cues were corrected, aligned, or never measurable.
   */
  audioVttTimebase: { fromFps?: string; toFps?: string; scale: number } | null
  /** Per-track deltas keyed by track id (file.track.set), read from meta —
   *  NEVER the full track list, which the client derives. Null ⇒ the file
   *  draws the three defaults. Patch fields stay widened (`kind: string`)
   *  because a newer client may have persisted a kind this build cannot name;
   *  the route's job is to forward it intact, not to judge it. */
  trackOverrides: Record<
    string,
    { kind?: string; name?: string; order?: number; groupId?: string; color?: string; sourceTrackId?: string; setsLineLengths?: boolean }
  > | null
  /** Sidebar folder. Null when the file is ungrouped. */
  corpusMarker: string | null
  /** AQU-1569: hand-placed position within the sidebar group. Null when
   *  nobody has reordered that group — the automatic order applies. */
  sortIndex: number | null
  cellCount: number
  approvedCount: number
  /** Target cells with content (TRIM(value) != ''): the "translated" count. */
  filledCount: number
  /**
   * Untouched machine drafts. A number for a project with one target
   * language. Null when several languages make `files.ai_drafted_count` a
   * sum this listing cannot attribute to the pinned lane.
   */
  aiDraftedCount: number | null
  /**
   * AQU-2111: lines with a take of their own, and lines whose weakest chosen
   * take meets the project's AUDIO validation requirement.
   *
   * Same rules as the per-file progress read and the Dashboard's audio tiles:
   * the weakest selected dub take decides, an imported source clip is not a
   * recording, and the structural-cell policy subtracts from both halves. An
   * audio-only project reads 0 translated here and always will — these are the
   * numbers that say how much of it is done.
   */
  audioCount: number
  audioValidatedCount: number
  wordCount: number
  lastEditAt: number | null
  /** AQU-272: epoch-ms when this file was soft-deleted, or null if active. */
  deletedAt: number | null
  /** AQU-656: original import blob exists (R2 or legacy raw_source). */
  hasOriginalSource: boolean
  /** AQU-2459: the source side is a revision chain (`files.head_revision_n`).
   *  A provider that refreshes the file must post a revision, because cells a
   *  revision inserted do not carry the provider's own deterministic ids. */
  revisioned: boolean
  /** AQU-2459 Phase B: true when source cells live solely in the R2 manifest. */
  sourceVirtual: boolean
  /** Smart Extensions apiRev 7: files.meta.extension (kind, tags, group,
   *  owner, meta). Null on ordinary files. */
  extension: FileExtensionMeta | null
  /** AQU-2549: in the Recently deleted list only — the project's own file this
   *  copy was joined into. Such a copy cannot be restored (joined-copies.ts). */
  joinedInto?: JoinedInto
  orgFileLink?: OrgFileLinkMeta | null
}

/** Shape-check the recorded correction. `scale` is the only field that must be
 *  there — a drift measured from the words is exact even when neither frame
 *  rate could be named (24-against-23.976 and 30-against-29.97 are the same
 *  ratio), so the labels are optional by design. */
function normalizeTimebase(raw: unknown): FileSummary['audioVttTimebase'] {
  if (!raw || typeof raw !== 'object') return null
  const t = raw as { fromFps?: unknown; toFps?: unknown; scale?: unknown }
  if (typeof t.scale !== 'number' || !Number.isFinite(t.scale)) return null
  return {
    ...(typeof t.fromFps === 'string' ? { fromFps: t.fromFps } : {}),
    ...(typeof t.toFps === 'string' ? { toFps: t.toFps } : {}),
    scale: t.scale,
  }
}

function mapRow(row: FileRowRaw): FileSummary {
  let meta: {
    source_text_direction?: string
    target_text_direction?: string
    sourceTextDirection?: string
    targetTextDirection?: string
    orderedBy?: string
    coreMediaUrl?: string
    timingMode?: string
    delivers?: unknown
    references?: unknown
    trackOverrides?: unknown
    aquillaImport?: { audioVtt?: { timebase?: unknown }; origin?: unknown }
    corpusMarker?: unknown
    parserVersion?: unknown
    sortIndex?: unknown
  } = {}
  try {
    meta = row.meta ? JSON.parse(row.meta) : {}
  } catch {
    meta = {}
  }
  return {
    fileId: row.id,
    projectId: row.project_id,
    name: row.name,
    fileType: row.kind ?? row.role ?? 'codex',
    role: row.role,
    kind: row.kind,
    anchorFileId: row.anchor_file_id,
    eventId: row.event_id,
    ...readDeclaredLanguages(meta),
    sourceTextDirection: normalizeTextDirection(meta.source_text_direction ?? meta.sourceTextDirection),
    targetTextDirection: normalizeTextDirection(meta.target_text_direction ?? meta.targetTextDirection),
    orderedBy: meta.orderedBy ?? null,
    coreMediaUrl: meta.coreMediaUrl ?? null,
    timingMode: meta.timingMode === 'dubbing' || meta.timingMode === 'audioFirst' ? meta.timingMode : null,
    delivers: meta.delivers === 'text' || meta.delivers === 'audio' || meta.delivers === 'text_and_audio' ? meta.delivers : null,
    references: Array.isArray(meta.references) ? meta.references.filter((id): id is string => typeof id === 'string') : [],
    audioVttTimebase: normalizeTimebase(meta.aquillaImport?.audioVtt?.timebase),
    trackOverrides: normalizeTrackOverrides(meta.trackOverrides),
    corpusMarker: resolveCorpusMarker(meta) ?? null,
    sortIndex: usableSortIndex(meta.sortIndex) ?? null,
    cellCount: row.cell_count,
    approvedCount: row.approved_count,
    filledCount: row.filled_count,
    aiDraftedCount: row.ai_drafted_count == null ? null : Number(row.ai_drafted_count),
    audioCount: row.audio_count,
    audioValidatedCount: row.audio_validated_count,
    wordCount: row.word_count,
    lastEditAt: row.last_edit_at,
    deletedAt: row.deleted_at ?? null,
    hasOriginalSource: Boolean(row.has_original_source),
    revisioned: row.head_revision_n != null,
    sourceVirtual: Boolean(row.source_virtual),
    extension: readFileExtension(meta),
    orgFileLink: parseOrgFileLink(meta.aquillaImport?.origin) ?? null,
  }
}

function normalizeTextDirection(value: string | undefined): 'ltr' | 'rtl' | null {
  return value === 'ltr' || value === 'rtl' ? value : null
}

// Unlike the scalars above, this one is shape-checked rather than value-checked:
// an array is `typeof 'object'` and would reach the client's merge as a map with
// numeric keys, and the projection's delete branch (`#- ARRAY[…]`) can leave an
// empty map behind, which means the same thing as no key at all. Both collapse
// to null so the client has exactly one "no overrides" case to handle.
function normalizeTrackOverrides(value: unknown): FileSummary['trackOverrides'] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const overrides = value as NonNullable<FileSummary['trackOverrides']>
  return Object.keys(overrides).length > 0 ? overrides : null
}

// Active listing:  GET /api/v1/projects/:projectId/files
// Single file:     GET /api/v1/projects/:projectId/files/:fileId
// Trash listing:   GET /api/v1/projects/:projectId/files?trash=1
const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/files(?:\/([^/]+))?$/

export async function handleFilesReadRequest(
  request: Request,
  env: FilesReadEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = url.pathname.match(PATH_RE)
  if (!match) return null
  if (request.method !== "GET") return null

  if (!env.SYNC_SECRET_KEY) {
    return new Response("SYNC_SECRET_KEY not configured", { status: 500 })
  }
  if (!env.AQUILLA_PG) {
    return new Response("AQUILLA_PG binding not configured", { status: 500 })
  }

  const projectId = decodeURIComponent(match[1])
  const fileId = match[2] ? decodeURIComponent(match[2]) : null

  const authHeader = request.headers.get("Authorization") ?? ""
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null
  if (!token) {
    return new Response("missing Authorization header", { status: 401 })
  }

  const auth = await verifyTokenForProject(token, projectId, env.SYNC_SECRET_KEY)
  if (!auth.ok) {
    return new Response(auth.reason, { status: auth.status })
  }
  // null: wall off, Maintainer, or platform — the file clock stays.
  // A set: newest file-scope progress clock among those lanes. The file
  // clock is the max over every cell, including lanes this caller cannot
  // see, and the list sorts by it.
  const grantedTags = await grantedLaneTagsForFiles(env, projectId, auth.claims)

  // AQU-2118: an explicit `?lane=<tag>` pins the FILLED / APPROVED counters
  // below to that lane's progress row instead of the legacy pin. The tag is
  // resolved to its lane id here and BOUND into the `thr` CTE, never spliced.
  // `pinnedLane` is null when no lane was named (the legacy pin), that lane's
  // id, or '' for a tag no lane carries or one the lane read wall hides from
  // this caller — which matches no row and takes no files-counter fallback,
  // so filled and approved read 0 (see resolveLanePin).
  const requestedLane = (url.searchParams.get("lane") ?? "").trim()
  const pin = requestedLane ? await resolveLanePin(env, projectId, auth.claims, requestedLane) : null
  const pinnedLane = pin === null ? null : pin.laneId

  // Threshold-aware approved count from the default lane's progress row.
  // `files.filled_count` and `files.approved_count` sum every target lane.
  // A missing progress row uses them only when the project has at most one
  // target lane — none yet counts as one, because the lanes row may not
  // exist yet, and an archived lane still counts, because its cells stay in
  // the sum. Then the sum is that lane, and it is the only fill before the
  // first progress row. Two or more target lanes make a missing row an empty
  // lane (0). The denominator still falls back to `files.cell_count` either
  // way: distinct cells, shared by every lane. For a projected file the
  // approved count is the histogram mass at or above the threshold. The
  // threshold, and that lane count, are resolved ONCE in a CTE: the previous
  // shape re-parsed `project_settings.settings` as jsonb inside a correlated
  // subquery, i.e. per histogram bucket per file row.
  //
  // AQU-1083: the same CTE resolves whether this project counts structural
  // cells — its own answer, else its org's, else yes — from the STORED
  // GENERATED columns, never the blob. Every number below is then
  // `total − structural` when it excludes, and the structural histogram is
  // summed above the same threshold (`sa`) so validated subtracts bucket-wise.
  const less = (amount: string) => `CASE WHEN COALESCE(thr.exclude_structural, false) THEN ${amount} ELSE 0 END`
  const columns =
    "f.id, f.project_id, f.name, f.role, f.kind, f.anchor_file_id, f.event_id, f.meta, " +
    // GREATEST(0, …) throughout: a file backfilled before its projection row
    // existed can carry a structural count without a matching total, and a
    // negative denominator would render as a nonsense percentage.
    // AQU-1599: the denominator and its structural share are facts about the
    // SOURCE text, so they come off the source lane's row (`ps`). They used to
    // ride the `target_lang = ''` row beside the counters below, which made
    // every file in the list read 0 of 0 the moment that lane was archived.
    //
    // `p` sits between `ps` and the files counter because a row projected
    // before AQU-1599 has no source-lane sibling until AQU-1616's recompute
    // gives it one, and every lane's row carried the same denominator then —
    // so the pinned lane's row still answers correctly, and the stale
    // `files.cell_count` stays the last resort it has always been.
    `GREATEST(0, COALESCE(ps.total_count, p.total_count, f.cell_count) - ${less("COALESCE(ps.structural_count, p.structural_count, f.structural_cell_count)")}) AS cell_count, ` +
    `CASE WHEN p.file_id IS NOT NULL
            THEN GREATEST(0, COALESCE(a.approved, 0) - ${less("COALESCE(sa.approved, 0)")})
            WHEN thr.one_target_lane
            THEN GREATEST(0, f.approved_count - ${less("f.structural_approved_count")})
            ELSE 0
          END AS approved_count, ` +
    `CASE WHEN p.file_id IS NOT NULL
            THEN GREATEST(0, p.filled_count - ${less("p.structural_filled_count")})
            WHEN thr.one_target_lane
            THEN GREATEST(0, f.filled_count - ${less("f.structural_filled_count")})
            ELSE 0
          END AS filled_count, ` +
    // Untouched machine drafts. `files.ai_drafted_count` sums every target
    // lane, so it is this lane's number only for a one-language project —
    // the same limit the filled-count fallback keeps. Several languages have
    // no per-lane draft counter on the progress row; null tells the client
    // not to invent one from the sum.
    `CASE WHEN thr.one_target_lane
            THEN GREATEST(0, f.ai_drafted_count - ${less("f.structural_ai_drafted_count")})
            ELSE NULL
          END AS ai_drafted_count, ` +
    // AQU-2111: the audio pair, off the same pinned-lane row. There is no
    // `files` counter to fall back on — the projection is the only source, as
    // the per-file progress read already documents — so a file with no row
    // reads 0, which is what that read reports for it too.
    `CASE WHEN p.file_id IS NOT NULL
            THEN GREATEST(0, p.audio_count - ${less("p.structural_audio_count")})
            ELSE 0
          END AS audio_count, ` +
    // AQU-490: validated is the histogram mass at or above the project's AUDIO
    // threshold, never the stored `audio_validated_count` (fixed at one vote).
    `CASE WHEN p.file_id IS NOT NULL
            THEN GREATEST(0, COALESCE(aa.approved, 0) - ${less("COALESCE(saa.approved, 0)")})
            ELSE 0
          END AS audio_validated_count, ` +
    "f.word_count, f.last_edit_at, f.deleted_at, " +
    "(b.file_id IS NOT NULL) AS has_original_source, f.head_revision_n, f.source_virtual"
  // Anchored on the bound project id rather than on either table, so the CTE
  // always yields exactly one row: a project that has never had a settings row
  // still gets its org's default, and the threshold still resolves from the
  // settings alone.
  const thresholdCte =
    // AQU-1771: project → org → 1, from the generated columns.
    `WITH thr AS (SELECT ${effectiveThresholdSql('ps.validation_count', 'os.validation_count')} AS n, ` +
    // AQU-2111: resolved in the same CTE as the text threshold, and project →
    // org → 1 by the same rule. A project that asks for two listens must not
    // have its sidebar call a one-vote line validated.
    `${effectiveThresholdSql('ps.validation_count_audio', 'os.validation_count_audio')} AS na, ` +
    "COALESCE(ps.count_structural, os.count_structural) = 'false' AS exclude_structural, " +
    // AQU-2118: the lane `?lane=` named, read by the progress join below. The
    // files-counter fallback is for the lane whose fill that sum IS — the
    // project's only target lane, named or not — and never for a '' pin,
    // which names none.
    "q.pinned_lane AS pinned_lane_id, " +
    "COALESCE(q.pinned_lane, 'x') <> '' AND (SELECT COUNT(*) FROM lanes l WHERE l.project_id = q.id AND l.role = 'target') <= 1 AS one_target_lane " +
    "FROM (SELECT ?::text AS id, ?::text AS pinned_lane) q " +
    "LEFT JOIN project_settings ps ON ps.project_id = q.id " +
    "LEFT JOIN projects pr ON pr.id = q.id " +
    "LEFT JOIN org_settings os ON os.org_id = pr.org_id)"
  const joins =
    // AQU-538: file_section_progress now materializes one row per lane. Without
    // `?lane=` the FILLED / APPROVED counters stay pinned to one lane so that
    // N=1 stays byte-identical and an N>1 file does not fan out into one
    // listing row per lane. AQU-2118: `?lane=<tag>` names the lane instead —
    // the sidebar passes the one its switcher shows — and that pin is bound
    // into `thr`, which is why `thr` is joined FIRST below (one row, ON true;
    // its place in the join order changes nothing else).
    //
    // AQU-1599: pinned by LANE ID, not `target_lang = ''`. The source lane's
    // row carries '' there too — its `legacy_tag` is NULL — so the old pin
    // matched two rows per file and summed the default lane's translations
    // onto the source lane's empty ones.
    //
    // AQU-1594: which lane. A project that still has the '' bridge stays
    // pinned to it. A project whose only target lane is tagged with its
    // language uses that lane. Several tagged lanes and no bridge match nothing
    // here, so the file is not repeated once per lane. Neither join below adds
    // a bind: each subquery reads `f.project_id`, and the bridge's tag is a
    // literal.
    " LEFT JOIN thr ON true" +
    ` LEFT JOIN file_section_progress p ON p.project_id = f.project_id AND p.file_id = f.id AND p.scope = 'file' AND p.section_key = '' AND p.lane_id = COALESCE(thr.pinned_lane_id, ${targetLaneIdSql("f.project_id", "''")}, ` +
    "(SELECT CASE WHEN COUNT(*) = 1 THEN MIN(l.id) END FROM public.lanes l WHERE l.project_id = f.project_id AND l.role = 'target'))" +
    // The lane-independent half of the same row set: the source lane's.
    ` LEFT JOIN file_section_progress ps ON ps.project_id = f.project_id AND ps.file_id = f.id AND ps.scope = 'file' AND ps.section_key = '' AND ps.lane_id = ${sourceLaneIdSql("f.project_id")}` +
    " LEFT JOIN LATERAL (SELECT SUM(entry.value::integer)::integer AS approved FROM jsonb_each_text(p.validator_histogram) entry WHERE entry.key::integer >= COALESCE(thr.n, 1)) a ON true" +
    // AQU-1083: the structural share of the same buckets, for the subtraction.
    " LEFT JOIN LATERAL (SELECT SUM(entry.value::integer)::integer AS approved FROM jsonb_each_text(p.structural_validator_histogram) entry WHERE entry.key::integer >= COALESCE(thr.n, 1)) sa ON true" +
    // AQU-2111: the audio histogram and its structural share, at the AUDIO
    // threshold.
    " LEFT JOIN LATERAL (SELECT SUM(entry.value::integer)::integer AS approved FROM jsonb_each_text(p.audio_validator_histogram) entry WHERE entry.key::integer >= COALESCE(thr.na, 1)) aa ON true" +
    " LEFT JOIN LATERAL (SELECT SUM(entry.value::integer)::integer AS approved FROM jsonb_each_text(p.structural_audio_validator_histogram) entry WHERE entry.key::integer >= COALESCE(thr.na, 1)) saa ON true" +
    " LEFT JOIN file_source_blobs b ON b.file_id = f.id AND b.project_id = f.project_id"
  const orderBy = "ORDER BY f.last_edit_at DESC NULLS LAST, f.name ASC, f.id ASC"

  // ?trash=1 returns soft-deleted files only; default returns active files only.
  const trash = url.searchParams.get("trash") === "1"

  if (fileId) {
    const tagList = grantedTags === null ? [] : [...grantedTags]
    const fileColumns = grantedTags === null
      ? columns
      : columns.replace("f.last_edit_at", `${visibleLastEditSql(tagList.length)} AS last_edit_at`)
    const sql = `${thresholdCte} SELECT ${fileColumns} FROM files f${joins} WHERE f.project_id = ? AND f.id = ?`
    const row = await env.AQUILLA_PG.prepare(sql)
      .bind(projectId, pinnedLane, ...tagList, projectId, fileId)
      .first<FileRowRaw>()
    if (!row) return new Response("file not found", { status: 404 })
    await settleLaneCounts(env, projectId, auth.claims, pin, [row])
    return Response.json({ file: mapRow(row) })
  }

  // ?limit=&cursor= keyset pagination over (last_edit_at DESC NULLS LAST,
  // name ASC, id ASC). Without `limit` the listing is unpaged, exactly as
  // before; `nextCursor` is null on the last (or only) page.
  const limitRaw = url.searchParams.get("limit")
  const limit = limitRaw === null ? null : parseFilesLimit(limitRaw)
  if (limitRaw !== null && limit === null) return new Response("invalid limit", { status: 400 })
  const cursorRaw = url.searchParams.get("cursor")
  const cursor = cursorRaw ? decodeFilesCursor(cursorRaw) : null
  if (cursorRaw && !cursor) return new Response("invalid cursor", { status: 400 })

  const tombstoneFilter = trash ? "deleted_at IS NOT NULL" : "deleted_at IS NULL"
  // AQU-1626: both listings drop the hidden companion files — the cue sheet an
  // audio workflow records against, a linked video's caption track. They were
  // never meant to appear in a file list (the client has always filtered them
  // out of the sidebar by role), and an agent reading this API had no such
  // filter, so a 500-cue track read back as 500 files' worth of untranslated
  // work. The single-file fetch above deliberately keeps no such filter: the
  // audio workflow follows `anchor_file_id` straight to its cue sheet, and a
  // hidden file is ordinary readable content once you know its id.
  // Smart Extensions apiRev 7: `?extensionData=1` also lists the extension
  // data files (hidden everywhere else), for the extension host that owns them.
  //
  // COMEANDSEE slice 2: `?dubs=1` also lists the audio cue files — each
  // episode's Dub file, which the workspace lists and draws its own progress
  // bar for. Opt-in, so an agent reading this API still sees work only.
  const shownRoles = [
    ...(url.searchParams.get("extensionData") === "1" ? ["'extension-data'"] : []),
    ...(url.searchParams.get("dubs") === "1" ? ["'audio-cues'"] : []),
  ]
  const hiddenFilter = shownRoles.length > 0
    ? `(${notHiddenFileSql("f")} OR f.role IN (${shownRoles.join(", ")}))`
    : notHiddenFileSql("f")
  const where: string[] = [`f.project_id = ?`, `f.${tombstoneFilter}`, hiddenFilter]
  // Unrestricted: [threshold project, pinned lane, page project]. Restricted:
  // the lane tags bind inside the clock subquery, which sits between the
  // pinned lane and the page project.
  const tagList = grantedTags === null ? [] : [...grantedTags]
  const binds: unknown[] = grantedTags === null
    ? [projectId, pinnedLane, projectId]
    : [projectId, pinnedLane, ...tagList, projectId]
  const clock = grantedTags === null ? "f.last_edit_at" : "f.visible_last_edit"
  if (cursor) {
    if (cursor.lastEditAt === null) {
      // Already inside the NULLS LAST tail: only later (name, id) NULL rows remain.
      where.push(`${clock} IS NULL AND (f.name > ? OR (f.name = ? AND f.id > ?))`)
      binds.push(cursor.name, cursor.name, cursor.id)
    } else {
      where.push(
        `(${clock} < ? OR ${clock} IS NULL OR (${clock} = ? AND (f.name > ? OR (f.name = ? AND f.id > ?))))`,
      )
      binds.push(cursor.lastEditAt, cursor.lastEditAt, cursor.name, cursor.name, cursor.id)
    }
  }
  // Page `files` FIRST, then join the progress/histogram work onto only the
  // rows that made the page. Joining before the sort makes the planner
  // expand every file's histogram just to discard all but one page; on
  // PGlite that is the difference between ~60 ms and ~1.4 s at 1000 files.
  // The outer ORDER BY re-asserts the order the CTE produced.
  //
  // A restricted caller sorts by the granted-lane clock instead. That clock
  // is one indexed MAX per file, computed before the page cut so the cursor
  // matches the value the response returns. Histogram joins stay on the page.
  const listColumns = grantedTags === null
    ? columns
    : columns.replace("f.last_edit_at", "f.visible_last_edit AS last_edit_at")
  const listOrder = grantedTags === null
    ? orderBy
    : "ORDER BY f.visible_last_edit DESC NULLS LAST, f.name ASC, f.id ASC"
  const pageFrom = grantedTags === null
    ? "files f"
    : `(SELECT f.*, ${visibleLastEditSql(tagList.length)} AS visible_last_edit FROM files f) f`
  const pageSql =
    `SELECT * FROM ${pageFrom} WHERE ${where.join(" AND ")} ${listOrder}` +
    (limit !== null ? " LIMIT ?" : "")
  if (limit !== null) binds.push(limit + 1)
  const sql =
    `${thresholdCte}, page AS (${pageSql}) SELECT ${listColumns} FROM page f${joins} ${listOrder}`
  const result = await env.AQUILLA_PG.prepare(sql)
    .bind(...binds)
    .all<FileRowRaw>()
  const rows = result.results
  const page = limit !== null && rows.length > limit ? rows.slice(0, limit) : rows
  await settleLaneCounts(env, projectId, auth.claims, pin, page)
  const last = page[page.length - 1]
  const nextCursor =
    limit !== null && rows.length > limit && last
      ? encodeFilesCursor({
          lastEditAt: last.last_edit_at === null ? null : Number(last.last_edit_at),
          name: last.name,
          id: last.id,
        })
      : null
  const files = page.map(mapRow)
  if (trash && files.length > 0) {
    const joined = await loadJoinedCopies(env.AQUILLA_PG, projectId)
    for (const file of files) {
      const into = joined.get(file.fileId)
      if (into) file.joinedInto = into
    }
  }
  return Response.json({ files, nextCursor })
}

export const FILES_MAX_PAGE = 500

/**
 * `null` keeps `files.last_edit_at` (wall off, Maintainer, platform).
 * A set is the legacy tags whose file-scope progress clocks this caller
 * may see. Empty means no target lane, so the clock is null.
 */
async function grantedLaneTagsForFiles(
  env: FilesReadEnv,
  projectId: string,
  claims: SyncTokenClaims,
): Promise<ReadonlySet<string> | null> {
  if (!env.AQUILLA_PG) return null
  const visible = visibleLanesForRead(env.LANE_READ_WALL, claims)
  if (visible === null) return null
  const identities = await loadTargetLaneIdentities(env.AQUILLA_PG, projectId)
  return legacyTagsForVisibleLanes(identities, visible) ?? new Set<string>()
}

/** Newest file-scope progress edit among the granted tags. No placeholders when there are no tags. */
function visibleLastEditSql(tagCount: number): string {
  if (tagCount === 0) return "NULL::bigint"
  const placeholders = Array.from({ length: tagCount }, () => "?").join(", ")
  // AQU-1599: the granted lanes are TARGET lanes, so the join says so rather
  // than matching `target_lang`, which the source lane's row also carries ''
  // in. Same binds, same positions — the tags move from the column to the
  // lane row they came from.
  return `(SELECT MAX(v.last_edit_at) FROM file_section_progress v
     JOIN public.lanes vl
       ON vl.project_id = v.project_id AND vl.id = v.lane_id AND vl.role = 'target'
    WHERE v.project_id = f.project_id AND v.file_id = f.id
      AND v.scope = 'file' AND v.section_key = ''
      AND vl.legacy_tag IN (${placeholders}))`
}

/**
 * AQU-2118: what `?lane=<tag>` pins the counters to.
 *
 * `laneId` is the named lane's id, or '' when no lane of this project carries
 * the tag: that matches no progress row and takes no files-counter fallback,
 * so filled and approved read 0 over the source denominator, as `/progress`
 * reads an unknown tag (AQU-1977). `hidden` is the lane read wall refusing the
 * lane to this caller (AQU-730): the listing is still served, every counter
 * zeroed, as `/progress` answers it. The tag matches a lane the way the wall
 * matches one — by legacy tag or display name, exactly once.
 */
interface LanePin {
  laneId: string
  hidden: boolean
}

async function resolveLanePin(
  env: FilesReadEnv,
  projectId: string,
  claims: SyncTokenClaims,
  lane: string,
): Promise<LanePin> {
  if (!env.AQUILLA_PG) return { laneId: "", hidden: true }
  const matches = lanesForRequestedTag(await loadTargetLanes(env.AQUILLA_PG, projectId), lane)
  const match = matches.length === 1 ? matches[0] : undefined
  if (!match) return { laneId: "", hidden: false }
  const visible = visibleLanesForRead(env.LANE_READ_WALL, claims)
  if (!laneTagAllowed(visible, match.id)) return { laneId: "", hidden: true }
  return { laneId: match.id, hidden: false }
}

/**
 * The counters a response carries once the page is cut. No lane named: the
 * legacy pin, with the read wall's replacement below. A named lane the wall
 * allowed already carries its own numbers. A hidden one reads 0 of 0.
 */
async function settleLaneCounts(
  env: FilesReadEnv,
  projectId: string,
  claims: SyncTokenClaims,
  pin: LanePin | null,
  rows: FileRowRaw[],
): Promise<void> {
  if (pin === null) return hideUngrantedDefaultLaneCounts(env, projectId, claims, rows)
  if (pin.hidden) zeroCounters(rows)
}

function zeroCounters(rows: FileRowRaw[]): void {
  for (const row of rows) {
    row.cell_count = 0
    row.filled_count = 0
    row.approved_count = 0
    // AQU-2111: the audio pair is lane-scoped exactly as the text pair is.
    // Leaving it behind would publish, to a caller walled off from every
    // target lane (or from the one `?lane=` named), the one set of counters
    // that is not zero on an audio-only project.
    row.audio_count = 0
    row.audio_validated_count = 0
  }
}

/**
 * The files list's counters are pinned to the default lane so a project with
 * several lanes does not fan out into one row per lane. That pin is the
 * default lane's counts. When the wall is on and this caller was not granted
 * that lane, replace those counts with the lanes they were granted. Every
 * lane's progress row carries a copy of the same source-cell denominator
 * (`total_count`, `structural_count`), so that denominator is taken once;
 * filled and validated are the work on each lane and are summed. A grant of
 * the default lane leaves the pin alone: it is one lane they can see, not a
 * sum of the others.
 */
async function hideUngrantedDefaultLaneCounts(
  env: FilesReadEnv,
  projectId: string,
  claims: SyncTokenClaims,
  rows: FileRowRaw[],
): Promise<void> {
  if (!env.AQUILLA_PG || rows.length === 0) return
  const visible = visibleLanesForRead(env.LANE_READ_WALL, claims)
  if (visible === null) return
  const identities = await loadTargetLaneIdentities(env.AQUILLA_PG, projectId)
  const tags = legacyTagsForVisibleLanes(identities, visible) ?? new Set<string>()
  if (tags.has("")) return

  if (tags.size === 0) {
    zeroCounters(rows)
    return
  }

  const fileIds = rows.map((row) => row.id)
  const tagList = [...tags]
  const filePlaceholders = fileIds.map(() => "?").join(", ")
  const tagPlaceholders = tagList.map(() => "?").join(", ")
  const less = (amount: string) =>
    `CASE WHEN COALESCE(thr.exclude_structural, false) THEN ${amount} ELSE 0 END`
  const { results } = await env.AQUILLA_PG.prepare(
    `WITH thr AS (
       SELECT ${effectiveThresholdSql('ps.validation_count', 'os.validation_count')} AS n,
              ${effectiveThresholdSql('ps.validation_count_audio', 'os.validation_count_audio')} AS na,
              COALESCE(ps.count_structural, os.count_structural) = 'false' AS exclude_structural
         FROM (SELECT ?::text AS id) q
         LEFT JOIN project_settings ps ON ps.project_id = q.id
         LEFT JOIN projects pr ON pr.id = q.id
         LEFT JOIN org_settings os ON os.org_id = pr.org_id
     )
     SELECT p.file_id AS file_id,
            MAX(GREATEST(0, p.total_count - ${less("p.structural_count")}))::int AS cell_count,
            SUM(GREATEST(0, p.filled_count - ${less("p.structural_filled_count")}))::int AS filled_count,
            SUM(GREATEST(0, COALESCE(a.approved, 0) - ${less("COALESCE(sa.approved, 0)")}))::int AS approved_count,
            SUM(GREATEST(0, p.audio_count - ${less("p.structural_audio_count")}))::int AS audio_count,
            SUM(GREATEST(0, COALESCE(aa.approved, 0) - ${less("COALESCE(saa.approved, 0)")}))::int AS audio_validated_count
       FROM file_section_progress p
       JOIN public.lanes pl
         ON pl.project_id = p.project_id AND pl.id = p.lane_id AND pl.role = 'target'
       CROSS JOIN thr
       LEFT JOIN LATERAL (
         SELECT SUM(entry.value::integer)::integer AS approved
           FROM jsonb_each_text(p.validator_histogram) entry
          WHERE entry.key::integer >= COALESCE(thr.n, 1)
       ) a ON true
       LEFT JOIN LATERAL (
         SELECT SUM(entry.value::integer)::integer AS approved
           FROM jsonb_each_text(p.structural_validator_histogram) entry
          WHERE entry.key::integer >= COALESCE(thr.n, 1)
       ) sa ON true
       LEFT JOIN LATERAL (
         SELECT SUM(entry.value::integer)::integer AS approved
           FROM jsonb_each_text(p.audio_validator_histogram) entry
          WHERE entry.key::integer >= COALESCE(thr.na, 1)
       ) aa ON true
       LEFT JOIN LATERAL (
         SELECT SUM(entry.value::integer)::integer AS approved
           FROM jsonb_each_text(p.structural_audio_validator_histogram) entry
          WHERE entry.key::integer >= COALESCE(thr.na, 1)
       ) saa ON true
      WHERE p.project_id = ?
        AND p.scope = 'file' AND p.section_key = ''
        AND p.file_id IN (${filePlaceholders})
        AND pl.legacy_tag IN (${tagPlaceholders})
      GROUP BY p.file_id`,
  )
    .bind(projectId, projectId, ...fileIds, ...tagList)
    .all<{
      file_id: string
      cell_count: number
      filled_count: number
      approved_count: number
      audio_count: number
      audio_validated_count: number
    }>()

  const byFile = new Map((results ?? []).map((row) => [row.file_id, row]))
  for (const row of rows) {
    const counts = byFile.get(row.id)
    row.cell_count = counts ? Number(counts.cell_count) || 0 : 0
    row.filled_count = counts ? Number(counts.filled_count) || 0 : 0
    row.approved_count = counts ? Number(counts.approved_count) || 0 : 0
    row.audio_count = counts ? Number(counts.audio_count) || 0 : 0
    row.audio_validated_count = counts ? Number(counts.audio_validated_count) || 0 : 0
  }
}

interface FilesCursor {
  lastEditAt: number | null
  name: string
  id: string
}

function parseFilesLimit(raw: string): number | null {
  const n = Math.floor(Number(raw))
  if (!Number.isFinite(n) || n < 1) return null
  return Math.min(n, FILES_MAX_PAGE)
}

/** Opaque keyset cursor: base64url JSON of the last row's sort key. */
export function encodeFilesCursor(c: FilesCursor): string {
  return btoa(JSON.stringify([c.lastEditAt, c.name, c.id]))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function decodeFilesCursor(raw: string): FilesCursor | null {
  try {
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/")
    const parsed: unknown = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)))
    if (!Array.isArray(parsed) || parsed.length !== 3) return null
    const [lastEditAt, name, id] = parsed as unknown[]
    if (lastEditAt !== null && (typeof lastEditAt !== "number" || !Number.isFinite(lastEditAt))) return null
    if (typeof name !== "string" || typeof id !== "string" || !id) return null
    return { lastEditAt, name, id }
  } catch {
    return null
  }
}
