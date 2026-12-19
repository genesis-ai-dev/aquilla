// Work out what a term list changes in a project's glossary (AQU-2968).
//
// Pure: the list and the live concepts go in, term.create / term.update events
// come out. The rules an agent must not have to get right by hand:
//   - a term already in the glossary is updated, never created a second time;
//   - nothing is removed. A rendering or note the list does not mention stays,
//     and so does every other language's, because term.update replaces the
//     whole rendering list;
//   - a term that already says what the list says produces no event, so running
//     the same list again stages only what is left.

import { renderingLaneId, stampRenderingLanes } from '../../../src/lib/terminology/rendering-lane'
import { sameSourceTerm } from '../../../src/lib/terminology/import-format'
import type { Concept, TermRendering } from '../../../src/lib/terminology/types'

export interface LiveConcept {
  conceptId: string
  sourceTerm: string
  status: 'active' | 'draft' | 'deprecated'
  renderings: TermRendering[]
  notes: string | null
  caseSensitive: boolean
}

export interface TermEvent {
  kind: 'term.create' | 'term.update'
  payload: Record<string, unknown>
}

export interface TermListPlan {
  events: TermEvent[]
  unchanged: number
  /** Listed terms the project has retired. Left alone: a person retired them. */
  deprecated: string[]
  /** Terms already here as drafts. An update cannot activate one. */
  stillDraft: string[]
}

const STATUS_RANK = { active: 0, draft: 1, deprecated: 2 } as const

export function planTermList(input: {
  list: readonly Concept[]
  live: readonly LiveConcept[]
  status: 'draft' | 'active'
  laneId: string
  legacyEmptyLaneId: string | null
}): TermListPlan {
  const { laneId, legacyEmptyLaneId } = input
  const byTerm = new Map<string, LiveConcept[]>()
  for (const concept of input.live) {
    const key = concept.sourceTerm.trim().toLowerCase()
    const bucket = byTerm.get(key)
    if (bucket) bucket.push(concept)
    else byTerm.set(key, [concept])
  }

  const plan: TermListPlan = { events: [], unchanged: 0, deprecated: [], stillDraft: [] }
  for (const term of input.list) {
    const sourceTerm = term.sourceTerm.trim()
    const wanted = dedupe(term.renderings.map((r) => ({ rendering: r.rendering, status: r.status, laneId })))
    const note = term.notes?.trim() ?? ''
    const existing = (byTerm.get(sourceTerm.toLowerCase()) ?? [])
      .filter((c) => sameSourceTerm(c, term))
      .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status])[0]

    if (!existing) {
      plan.events.push({
        kind: 'term.create',
        payload: { sourceTerm, renderings: wanted, status: input.status, ...(note ? { notes: note } : {}) },
      })
      continue
    }
    if (existing.status === 'deprecated') {
      plan.deprecated.push(existing.sourceTerm)
      continue
    }
    if (existing.status === 'draft' && input.status === 'active') plan.stillDraft.push(existing.sourceTerm)

    const merged = mergeRenderings(existing.renderings, wanted, legacyEmptyLaneId)
    const oldNote = existing.notes?.trim() ?? ''
    const addNote = note !== '' && !oldNote.includes(note)
    if (!merged && !addNote) {
      plan.unchanged++
      continue
    }
    plan.events.push({
      kind: 'term.update',
      payload: {
        conceptId: existing.conceptId,
        ...(merged ? { renderings: merged } : {}),
        ...(addNote ? { notes: oldNote ? `${oldNote}\n${note}` : note } : {}),
      },
    })
  }
  return plan
}

const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The last status a list gives a rendering wins. */
function dedupe(renderings: TermRendering[]): TermRendering[] {
  const out: TermRendering[] = []
  for (const r of renderings) {
    const seen = out.find((o) => sameText(o.rendering, r.rendering))
    if (seen) seen.status = r.status
    else out.push({ ...r })
  }
  return out
}

/** Existing renderings plus the list's, or null when the list adds nothing. */
function mergeRenderings(
  existing: readonly TermRendering[],
  wanted: readonly TermRendering[],
  legacyEmptyLaneId: string | null,
): TermRendering[] | null {
  const out = stampRenderingLanes(existing, legacyEmptyLaneId).map((r) => ({ ...r }))
  let changed = false
  for (const want of wanted) {
    const have = out.find(
      (r) => renderingLaneId(r, legacyEmptyLaneId ?? '') === want.laneId && sameText(r.rendering, want.rendering),
    )
    if (!have) {
      out.push({ ...want })
      changed = true
    } else if (have.status !== want.status) {
      have.status = want.status
      changed = true
    }
  }
  return changed ? out : null
}
