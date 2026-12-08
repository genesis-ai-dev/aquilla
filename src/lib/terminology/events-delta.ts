// AQU-1006 follow-up: the glossary surface used to persist by PATCHing the
// whole `terminology` array back into the project-settings blob. Rewriting
// the array from a stale snapshot is how concurrent adds destroyed each other
// on 2026-09-04, and after the cutover the blob is no longer what anything
// reads — so a page that still wrote there showed its own edits and nothing
// else, while the editor (reading the projection) saw none of them.
//
// The pure store helpers still return the full next array; this module turns
// that into the smallest set of `term.*` events that takes the projection
// from `prev` to `next`. Every write lands in the outbox like any other event.
import type { Concept, TermMatchOptions, TermRendering } from "./types"
import { sameExternalIds } from "./external-ids"
import { hasPronunciation, samePronunciation } from "./pronunciation"
import { noteTermWriteQueued } from "./unsent-term-writes"
import {
  emitTermApprove,
  emitTermCreate,
  emitTermDelete,
  emitTermReject,
  emitTermUpdate,
} from "@/lib/sync/events-emit"

export interface ConceptDeltaInput {
  projectId: string
  author: string
  /** The termbase as last known (server projection or prior optimistic state). */
  prev: Concept[]
  /** The termbase the caller wants. */
  next: Concept[]
}

function sameRenderings(a: TermRendering[], b: TermRendering[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (r, i) =>
      r.rendering === b[i].rendering &&
      r.status === b[i].status &&
      (r.laneId ?? "") === (b[i].laneId ?? ""),
  )
}

/**
 * AQU-1271: compare match options on VALUE, not on serialization. `match` is a
 * JSONB column, so a concept read back from the projection can carry the same
 * options under a different key order than `pruneMatch` emitted — a plain
 * `JSON.stringify` compare would then report a change on every unrelated edit
 * and emit a pointless `term.update`. Form lists are sets, so they sort too.
 */
function sameMatch(a: TermMatchOptions | undefined, b: TermMatchOptions | undefined): boolean {
  const norm = (m: TermMatchOptions | undefined) =>
    JSON.stringify({
      foldMarks: m?.foldMarks ?? null,
      affixes: m?.affixes ?? null,
      forms: [...(m?.forms ?? [])].sort(),
      excludedForms: [...(m?.excludedForms ?? [])].sort(),
    })
  return norm(a) === norm(b)
}

/**
 * Emit the `term.*` events that move the termbase from `prev` to `next`.
 * Resolves with the enqueued event ids, in emission order. Concepts are
 * matched by id; a concept only in `next` is a create, only in `prev` a
 * delete, and one in both is diffed field by field so an untouched concept
 * emits nothing.
 */
export async function emitConceptDelta({ projectId, author, prev, next }: ConceptDeltaInput): Promise<string[]> {
  const ids: string[] = []
  // Each id is noted as unsent the moment it is queued, so the glossary keeps
  // showing this change over any list read before the server has taken it.
  const queued = (id: string) => {
    ids.push(id)
    noteTermWriteQueued(projectId, id)
  }
  const before = new Map(prev.map((c) => [c.id, c]))
  const after = new Map(next.map((c) => [c.id, c]))

  for (const c of next) {
    const was = before.get(c.id)
    if (!was) {
      queued(
        await emitTermCreate({
          projectId,
          conceptId: c.id,
          sourceTerm: c.sourceTerm,
          renderings: c.renderings,
          status: c.status,
          ...(c.notes ? { notes: c.notes } : {}),
          ...(c.caseSensitive ? { caseSensitive: true } : {}),
          ...(c.match ? { match: c.match } : {}),
          ...(c.externalIds?.acai ? { externalIds: c.externalIds } : {}),
          ...(hasPronunciation(c.pronunciation) ? { pronunciation: c.pronunciation } : {}),
          author,
        }),
      )
      continue
    }
    const update: Parameters<typeof emitTermUpdate>[0] = { projectId, conceptId: c.id, author }
    let changed = false
    if (c.sourceTerm !== was.sourceTerm) {
      update.sourceTerm = c.sourceTerm
      changed = true
    }
    if (!sameRenderings(c.renderings, was.renderings)) {
      update.renderings = c.renderings
      changed = true
    }
    if ((c.notes ?? "") !== (was.notes ?? "")) {
      // "" (not undefined) so the projector's COALESCE actually clears notes.
      update.notes = c.notes ?? ""
      changed = true
    }
    if (Boolean(c.caseSensitive) !== Boolean(was.caseSensitive)) {
      update.caseSensitive = Boolean(c.caseSensitive)
      changed = true
    }
    if (!sameMatch(c.match, was.match)) {
      // `{}` (not undefined) so clearing every option actually reaches the
      // projector — same reason `notes` clears with "".
      update.match = c.match ?? {}
      changed = true
    }
    if (!sameExternalIds(c.externalIds, was.externalIds)) {
      // AQU-1693: `{}` unlinks, for the same reason `match` clears with `{}`.
      // An edit that leaves the link alone sends no key, so a stale snapshot
      // never overwrites a link someone else set.
      update.externalIds = c.externalIds?.acai ? c.externalIds : {}
      changed = true
    }
    if (!samePronunciation(c.pronunciation, was.pronunciation)) {
      // `{}` clears, as with the link above. Sent only when it changed, so an
      // edit elsewhere on the concept never rewrites a clip someone just saved.
      update.pronunciation = hasPronunciation(c.pronunciation) ? c.pronunciation : {}
      changed = true
    }
    if (changed) queued(await emitTermUpdate(update))

    if (c.status !== was.status) {
      // Status is a lifecycle verb, not an updatable column: draft → active is
      // an approval, deprecated → active a restore (same event), anything →
      // deprecated an archive. active → draft has no verb; the projection
      // keeps the term active, which is the safe direction.
      if (c.status === "active") {
        queued(await emitTermApprove({ projectId, conceptId: c.id, author }))
      } else if (c.status === "deprecated") {
        queued(await emitTermReject({ projectId, conceptId: c.id, author, mode: "deprecate" }))
      }
    }
  }

  for (const c of prev) {
    if (!after.has(c.id)) queued(await emitTermDelete({ projectId, conceptId: c.id, author }))
  }
  return ids
}
