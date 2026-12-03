// Terminology concept read API. (AQU-1006 follow-up)
//
//   GET /api/v1/projects/:projectId/concepts
//   Query params (all optional):
//     includeDeleted — '1' to include tombstoned rows (audit views only)
//
// Returns { concepts: ConceptRowOut[] } ordered by created_at ASC.
//
// Auth: sync-token JWT scoped to projectId; minimum role VIEWER — reading the
// termbase is not privileged. WRITING is where the two-tier authority lives
// (see termbase-authority.ts); a viewer who can see the enforced terms in
// their editor can necessarily see them here.
//
// Every query is scoped by the verified projectId from the JWT, so a token for
// project A cannot read project B's termbase.

import { verifyTokenForProject } from '../auth'
import { readBlobConcepts } from './migrate-concepts'
import { coerceExternalIds } from '../../../src/lib/terminology/external-ids'
import { coercePronunciation, hasPronunciation } from '../../../src/lib/terminology/pronunciation'

export interface ConceptsReadEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
}

interface ConceptRowRaw {
  concept_id: string
  project_id: string
  source_term: string
  // JSONB comes back as a parsed array through the shim, but a legacy/hand
  // -written row can still surface a string. `toOut` normalizes both.
  renderings: unknown
  notes: string | null
  status: string
  case_sensitive: number
  match_options: unknown
  external_ids: unknown
  pronunciation: unknown
  created_by: string | null
  created_at: number
  updated_at: number
  deleted_at: number | null
}

export interface ConceptRenderingOut {
  rendering: string
  status: 'preferred' | 'admitted' | 'forbidden'
  /** `lanes.id`. Absent means the project's `legacy_tag === ''` lane. */
  laneId?: string
}

/** Mirrors `TermMatchOptions` in src/lib/terminology/types.ts. */
export interface TermMatchOptionsOut {
  foldMarks?: boolean
  affixes?: boolean
  forms?: string[]
  excludedForms?: string[]
}

/** Mirrors `ConceptExternalIds` in src/lib/terminology/model.ts (AQU-1693). */
export interface ConceptExternalIdsOut {
  acai: string
}

/** Mirrors `ConceptPronunciation` in src/lib/terminology/model.ts. */
export interface ConceptPronunciationOut {
  phonetic?: string
  audioId?: string
}

export interface ConceptRowOut {
  conceptId: string
  projectId: string
  sourceTerm: string
  renderings: ConceptRenderingOut[]
  notes: string | null
  status: 'active' | 'draft' | 'deprecated'
  caseSensitive: boolean
  matchOptions: TermMatchOptionsOut | null
  /** The Bible entity the concept names; null when not linked. */
  externalIds: ConceptExternalIdsOut | null
  /** How to say the source term; null when the concept has neither a spelling nor a clip. */
  pronunciation: ConceptPronunciationOut | null
  createdBy: string | null
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

/**
 * Normalize `renderings` to an array.
 *
 * Defensive on purpose: this column feeds rule compilation, and
 * `compileConceptsToRules` calls `.filter` on it unguarded. A row whose
 * renderings arrived as a JSON string (or as null from a partial write) would
 * throw inside the client's rule pass and take the whole editor's QA surface
 * down with it — a far worse failure than one concept silently having no
 * renderings.
 */
function parseRenderings(raw: unknown): ConceptRenderingOut[] {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return []
    }
  }
  if (!Array.isArray(value)) return []
  return value.filter(
    (r): r is ConceptRenderingOut =>
      typeof r === 'object' && r !== null &&
      typeof (r as { rendering?: unknown }).rendering === 'string' &&
      ((r as { status?: unknown }).status === 'preferred' ||
        (r as { status?: unknown }).status === 'admitted' ||
        (r as { status?: unknown }).status === 'forbidden'),
  )
}

/**
 * Normalize `match_options` to a validated options object or null.
 *
 * Defensive for the same reason as `parseRenderings`: this column feeds
 * rule compilation / match resolution, so a malformed value must resolve to
 * "no options" (all defaults) rather than propagate garbage or throw.
 */
function parseMatchOptions(raw: unknown): TermMatchOptionsOut | null {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const obj = value as Record<string, unknown>
  const out: TermMatchOptionsOut = {}
  if (typeof obj.foldMarks === 'boolean') out.foldMarks = obj.foldMarks
  if (typeof obj.affixes === 'boolean') out.affixes = obj.affixes
  if (Array.isArray(obj.forms) && obj.forms.every((f) => typeof f === 'string')) {
    out.forms = obj.forms as string[]
  }
  if (Array.isArray(obj.excludedForms) && obj.excludedForms.every((f) => typeof f === 'string')) {
    out.excludedForms = obj.excludedForms as string[]
  }
  return out
}

/**
 * AQU-1693: normalize `external_ids` to a link or null. A malformed value, or
 * the `{}` an unlink stores, is no link: the client must never see a half-link.
 */
function parseExternalIds(raw: unknown): ConceptExternalIdsOut | null {
  const acai = coerceExternalIds(raw)?.acai
  return acai ? { acai } : null
}

/** `pronunciation` as stored, or null: a malformed value, or the `{}` a clear stores. */
function parsePronunciation(raw: unknown): ConceptPronunciationOut | null {
  const value = coercePronunciation(raw)
  return value && hasPronunciation(value) ? value : null
}

function toOut(row: ConceptRowRaw): ConceptRowOut {
  const status = row.status === 'active' || row.status === 'deprecated' ? row.status : 'draft'
  return {
    conceptId: row.concept_id,
    projectId: row.project_id,
    sourceTerm: row.source_term,
    renderings: parseRenderings(row.renderings),
    notes: row.notes,
    status,
    caseSensitive: row.case_sensitive === 1,
    matchOptions: parseMatchOptions(row.match_options),
    externalIds: parseExternalIds(row.external_ids),
    pronunciation: parsePronunciation(row.pronunciation),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  }
}

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/concepts$/

export async function handleConceptsReadRequest(
  request: Request,
  env: ConceptsReadEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = url.pathname.match(PATH_RE)
  if (!match) return null
  if (request.method !== 'GET') return null

  if (!env.SYNC_SECRET_KEY) {
    return new Response('SYNC_SECRET_KEY not configured', { status: 500 })
  }
  if (!env.AQUILLA_PG) {
    return new Response('AQUILLA_PG binding not configured', { status: 500 })
  }

  const projectId = decodeURIComponent(match[1])

  const authHeader = request.headers.get('Authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null
  if (!token) {
    return new Response('missing Authorization header', { status: 401 })
  }

  const auth = await verifyTokenForProject(token, projectId, env.SYNC_SECRET_KEY)
  if (!auth.ok) {
    return new Response(auth.reason, { status: auth.status })
  }

  const includeDeleted = url.searchParams.get('includeDeleted') === '1'

  const parts: string[] = [
    'SELECT',
    '  concept_id, project_id, source_term, renderings, notes,',
    '  status, case_sensitive, match_options, external_ids, pronunciation, created_by, created_at, updated_at, deleted_at',
    'FROM concepts',
    'WHERE project_id = ?',
  ]
  const binds: unknown[] = [projectId]
  // Matches concepts_project_live_idx, the partial index this read exists for.
  if (!includeDeleted) parts.push('AND deleted_at IS NULL')
  parts.push('ORDER BY created_at ASC')

  const sql = parts.join(' ')

  try {
    const result = await env.AQUILLA_PG.prepare(sql)
      .bind(...binds)
      .all<ConceptRowRaw>()
    const concepts: ConceptRowOut[] = result.results.map(toOut)

    // AQU-1006 follow-up: READ-ONLY fallback to the legacy settings blob for a
    // project that has not been migrated yet (scripts/migrate-concepts.ts).
    //
    // WHY A FALLBACK AT ALL, given the cutover was meant to be clean: a big
    // termbase cannot be migrated inside a request. The largest on dev carries
    // 961 concepts — measured at over two minutes — so a migrate-on-read would
    // blow the Worker's budget, fail, and leave the project showing an EMPTY
    // termbase on every subsequent read. An empty termbase is exactly the
    // symptom that alarmed people on 2026-09-04, and it is worse here because
    // it also silently disables every terminology check in the editor.
    //
    // WHY THIS DOES NOT REOPEN THE BUG: the blob is only ever READ here, never
    // written. The data loss came from WRITES — each add rewrote the whole
    // array from a stale snapshot. Every write now goes to the event log, so a
    // read-only fallback carries none of that risk. It is pure legacy decode.
    //
    // Only when the projection is genuinely empty, so a migrated project never
    // pays for this and can never be contaminated by leftover blob rows.
    if (concepts.length === 0) {
      const legacy = await readBlobConcepts(env.AQUILLA_PG, projectId)
      if (legacy.length > 0) {
        console.warn(
          `concepts: serving ${legacy.length} legacy blob concept(s) for ${projectId}; ` +
          'run scripts/migrate-concepts.ts --apply to migrate',
        )
        return Response.json({ concepts: legacy })
      }
    }
    return Response.json({ concepts })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('concepts read failed:', message)
    return new Response('concepts read failed', { status: 500 })
  }
}
