// prepare_set_terms (AQU-2968): apply a term list to a project's glossary.
//
// The tool only reads the list and works out the events (term-list-parse.ts,
// term-list-plan.ts). It stages them as an ordinary EmitEvents changeset, so
// validation, the org's glossary-edit floor, approval and history are the ones
// every other term write goes through.

import { resolveProjectRoleShared } from '../../../db/shared/project-roles'
import type { ApiCredentialContext } from '../../../db/shared/api-credentials'
import { legacyEmptyLaneId } from '../../../src/lib/terminology/rendering-lane'
import type { Concept, RenderingStatus, TermRendering } from '../../../src/lib/terminology/types'
import { ROLE } from '../events/role-policy'
import { loadArtifact } from './artifacts-route'
import { EMIT_EVENTS_MAX_EVENTS } from './commands-emit-events'
import { ExternalError } from './errors'
import { loadLaneResolutionContext, resolveTargetLaneId } from './external-lane'
import { mergeConcepts, parseTermList, TermListError, TERM_LIST_MAX_BYTES } from './term-list-parse'
import { planTermList, type LiveConcept, type TermEvent } from './term-list-plan'
import { assertCredentialScope } from './token-bridge'
import type { ExternalEnv } from './types'

/** The ticket's floor. An org may ask for more, which prepare then enforces. */
export const SET_TERMS_REQUIRED_ROLE = ROLE.PROJECT_LEAD

const RENDERING_STATUSES: readonly unknown[] = ['preferred', 'admitted', 'forbidden']
const NAMES_SHOWN = 20

export interface SetTermsPlan {
  /** Empty when the glossary already says everything the list says. */
  events: TermEvent[]
  report: Record<string, unknown>
}

export async function planSetTerms(
  env: ExternalEnv,
  cred: ApiCredentialContext,
  projectId: string,
  args: Record<string, unknown>,
): Promise<SetTermsPlan> {
  const invalid = (message: string) => new ExternalError('validation_failed', message)
  const { status, artifactId, terms } = args
  if (status !== 'draft' && status !== 'active') throw invalid("status must be 'draft' or 'active'")
  if ((typeof artifactId === 'string' && artifactId !== '') === (terms !== undefined)) {
    throw invalid('pass either artifactId (an uploaded list) or terms (an inline list), not both')
  }

  const db = env.AQUILLA_PG as AquillaDb
  await assertCredentialScope(db, cred, projectId)
  const role = await resolveProjectRoleShared(db, { id: cred.userId }, projectId)
  if (!role || role.level < SET_TERMS_REQUIRED_ROLE) {
    throw new ExternalError('permission_denied', 'applying a term list needs the Project Lead role or higher')
  }

  const lanes = await loadLaneResolutionContext(db, projectId, env.LANE_READ_WALL, Number(cred.userId), role.level)
  const laneId = pickLane(lanes, args.laneId, invalid)

  const { concepts, skippedLines } =
    terms !== undefined ? { concepts: inlineTerms(terms, invalid), skippedLines: 0 } : await artifactTerms(env, projectId, artifactId as string)
  if (concepts.length === 0) throw invalid('no terms were found in the list')

  const plan = planTermList({
    list: concepts,
    live: await loadLiveConcepts(db, projectId),
    status,
    laneId,
    legacyEmptyLaneId: legacyEmptyLaneId(lanes.rows),
  })
  const events = plan.events.slice(0, EMIT_EVENTS_MAX_EVENTS)
  const remaining = plan.events.length - events.length
  const named = (names: string[]) => ({ count: names.length, terms: names.slice(0, NAMES_SHOWN) })
  return {
    events,
    report: {
      termsInList: concepts.length,
      added: events.filter((e) => e.kind === 'term.create').length,
      updated: events.filter((e) => e.kind === 'term.update').length,
      unchanged: plan.unchanged,
      laneId,
      // What the reader made of the first rows, so a misread column is caught
      // before a person approves it.
      sample: concepts.slice(0, 5).map((c) => ({
        source: c.sourceTerm,
        targets: c.renderings.map((r) => `${r.rendering} (${r.status})`),
        ...(c.notes ? { note: c.notes } : {}),
      })),
      ...(skippedLines > 0 ? { skippedLines } : {}),
      ...(plan.deprecated.length > 0 ? { skippedRetiredTerms: named(plan.deprecated) } : {}),
      ...(plan.stillDraft.length > 0 ? { alreadyHereAsDraft: named(plan.stillDraft) } : {}),
      ...(remaining > 0
        ? {
            remaining,
            remainingNote: `One changeset holds ${EMIT_EVENTS_MAX_EVENTS} terms. After this one is confirmed, call prepare_set_terms again with the same list; terms already applied are skipped.`,
          }
        : {}),
    },
  }
}

function pickLane(
  ctx: Awaited<ReturnType<typeof loadLaneResolutionContext>>,
  requested: unknown,
  invalid: (message: string) => ExternalError,
): string {
  if (typeof requested === 'string' && requested !== '') {
    const resolved = resolveTargetLaneId(requested, 'laneId', ctx)
    if (!resolved.ok) throw invalid(resolved.message)
    return resolved.lane.id
  }
  const open = ctx.rows.flatMap((row) => {
    const resolved = resolveTargetLaneId(row.id, 'laneId', ctx)
    return resolved.ok ? [resolved.lane] : []
  })
  if (open.length === 1) return open[0].id
  if (open.length === 0) throw invalid('this project has no target language to add renderings to')
  throw invalid(
    `this project has several target languages; pass laneId for the one this list is in: ${open.map((l) => `${l.id} (${l.name})`).join(', ')}`,
  )
}

async function artifactTerms(env: ExternalEnv, projectId: string, artifactId: string) {
  if (!env.SNAPSHOTS) throw new ExternalError('job_failed', 'SNAPSHOTS bucket not configured')
  const row = await loadArtifact(env.AQUILLA_PG as AquillaDb, projectId, artifactId)
  if (!row) throw new ExternalError('not_found', `artifact ${artifactId} not found`)
  if (Number(row.size_bytes) > TERM_LIST_MAX_BYTES) {
    throw new ExternalError('validation_failed', `"${row.name}" is over the ${TERM_LIST_MAX_BYTES / (1024 * 1024)} MB limit for a term list`)
  }
  const object = await env.SNAPSHOTS.get(row.r2_key)
  if (!object) throw new ExternalError('not_found', 'artifact bytes missing from storage')
  try {
    return await parseTermList(row.name, new Uint8Array(await object.arrayBuffer()))
  } catch (err) {
    if (err instanceof TermListError) throw new ExternalError('validation_failed', err.message)
    throw err
  }
}

function inlineTerms(raw: unknown, invalid: (message: string) => ExternalError): Concept[] {
  if (!Array.isArray(raw)) throw invalid('terms must be an array of { source, target, note?, targetStatus? }')
  const now = new Date().toISOString()
  return mergeConcepts(
    raw.map((item: unknown, i) => {
      const t = (item ?? {}) as Record<string, unknown>
      if (typeof t.source !== 'string' || t.source.trim() === '') throw invalid(`terms[${i}].source must be a non-empty string`)
      for (const key of ['target', 'note'] as const) {
        if (t[key] !== undefined && typeof t[key] !== 'string') throw invalid(`terms[${i}].${key} must be a string when present`)
      }
      if (t.targetStatus !== undefined && !RENDERING_STATUSES.includes(t.targetStatus)) {
        throw invalid(`terms[${i}].targetStatus must be preferred, admitted or forbidden`)
      }
      const target = ((t.target as string | undefined) ?? '').trim()
      const renderings: TermRendering[] = target
        ? [{ rendering: target, status: (t.targetStatus as RenderingStatus | undefined) ?? 'preferred' }]
        : []
      return {
        id: String(i),
        sourceTerm: t.source,
        renderings,
        notes: t.note as string | undefined,
        status: 'draft' as const,
        createdAt: now,
      }
    }),
  )
}

async function loadLiveConcepts(db: AquillaDb, projectId: string): Promise<LiveConcept[]> {
  const { results } = await db
    .prepare(
      `SELECT concept_id, source_term, status, renderings, notes, case_sensitive
         FROM concepts WHERE project_id = ? AND deleted_at IS NULL ORDER BY created_at, concept_id`,
    )
    .bind(projectId)
    .all<{
      concept_id: string
      source_term: string
      status: LiveConcept['status']
      renderings: TermRendering[] | string
      notes: string | null
      case_sensitive: number
    }>()
  return results.map((r) => ({
    conceptId: r.concept_id,
    sourceTerm: r.source_term,
    status: r.status,
    renderings: typeof r.renderings === 'string' ? (JSON.parse(r.renderings) as TermRendering[]) : r.renderings,
    notes: r.notes,
    caseSensitive: Number(r.case_sensitive) === 1,
  }))
}
