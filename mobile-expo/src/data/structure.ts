// Line structure changes made on the phone (insert above or below, remove, split at quotes, a changed source), as
// the website sends them to the sync worker (ProjectWorkspace handleAddCell / removeLineCore / handleSplitAtQuotes,
// quote-split-plan.ts, applyRestoreRow):
//   - a new line is one `source.cell.create` (anchored on the line before it, with the website's user-insert or
//     split-from origin and a sequence index between its neighbours);
//   - a changed source is a `source.cell.commit` on the source chain's head;
//   - whatever sat where a new line now sits, or after a removed one, is re-pointed with `source.cell.reorder`;
//   - a removed line is a `source.cell.delete` (the server takes its translations, takes and comments with it);
//   - a removed line brought back by Undo after the removal was sent is a `source.cell.restore` of that removal.
// Creates first, then source commits, then re-points, then deletes: the same order the website batches them, so
// every re-point's new anchor already exists, and a re-point chains on its row's newest head.
//
// The plan is made from a FRESH read of the file's rows (as the website's split is): a re-point or a delete chained
// on an old head is a stale sibling the server drops. Pure, so the tests run it without a server.

import { sequenceBetween } from '@/lib/timeline/derive'
import { splitLineOrigin, userLineOrigin } from '@/lib/timeline/user-line-origin'

/** A source row as the server has it now (the cells read). `eventId` is the row's source chain head. */
export type SourceRow = { cellId: string; anchorCellId: string | null; eventId: string; sequenceIndex?: number | null; type?: string | null }

/** A line the phone added (or brought back) that the server doesn't have as a live row. */
export type AddedLine = {
  value: string
  /** The line it was split off (split at quotes): the website's aquillaOrigin.splitFrom. */
  splitFrom?: string
  type?: string | null
  /** Undo of a removal the server already took: restore it instead of making a new row. */
  restore?: { deleteEventId?: string; anchorCellId: string | null; head: string | null }
}

export type StructureInput = {
  projectId: string
  fileId: string
  author: string
  now: number
  rows: SourceRow[]
  /** Lines removed on the phone (cell ids). */
  removed: Set<string>
  added: Map<string, AddedLine>
  /** New source words per cell (split's first piece, or an edited source). */
  sourceEdits: Map<string, string>
  /** The chapters' line order on the phone after the changes, as cell ids of this file. */
  orders: string[][]
  /** Ids for the events, asked for by what each is (so a retried send keeps them). */
  newId: (key: string) => string
}

export type StructurePlan = {
  events: Record<string, unknown>[]
  /** New lines the plan couldn't place (no neighbour the server has): not sent. */
  unplaced: string[]
  /** Each touched row's source head after the plan, and its anchor. */
  heads: Map<string, string>
  anchors: Map<string, string | null>
  sequence: Map<string, number | undefined>
  /** The delete event of each removed row (kept so Undo can restore it). */
  deletes: Map<string, { eventId: string; head: string; anchorCellId: string | null }>
}

/**
 * The file's order on the server: the website's anchor-chain walk (cells-read-route / cells-cache): the head is the
 * row with no anchor, each row is followed by the rows anchored on it (lowest event id first, with its whole run).
 */
export function walkChain(rows: SourceRow[]): string[] {
  const byAnchor = new Map<string, SourceRow[]>()
  for (const r of rows) {
    const k = r.anchorCellId ?? ''
    byAnchor.set(k, [...(byAnchor.get(k) ?? []), r])
  }
  for (const list of byAnchor.values()) list.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0))
  const out: string[] = []
  const seen = new Set<string>()
  const stack = [...(byAnchor.get('') ?? [])].reverse()
  while (stack.length) {
    const r = stack.pop()!
    if (seen.has(r.cellId)) continue
    seen.add(r.cellId)
    out.push(r.cellId)
    const kids = byAnchor.get(r.cellId) ?? []
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!)
  }
  // Rows on a broken chain (anchored on a row that's gone) go at the end, as the server's read puts them
  for (const r of rows) if (!seen.has(r.cellId)) out.push(r.cellId)
  return out
}

export function planStructure(input: StructureInput): StructurePlan {
  const { projectId, fileId, author, now, newId } = input
  const rowOf = new Map(input.rows.map((r) => [r.cellId, r]))
  const serverOrder = walkChain(input.rows)

  // Where the server's rows sit after the restores (a restored row comes back on its own old anchor)
  const anchor = new Map<string, string | null>(input.rows.map((r) => [r.cellId, r.anchorCellId]))
  const head = new Map<string, string>(input.rows.map((r) => [r.cellId, r.eventId]))
  const seq = new Map<string, number | undefined>(input.rows.map((r) => [r.cellId, r.sequenceIndex ?? undefined]))

  // 1. The order the file should have: the server's, less the removed rows, with each added row placed after the
  // line before it on the phone (or before the line after it, at a chapter's start)
  const want = serverOrder.filter((c) => !input.removed.has(c))
  const placed = new Set(want)
  const unplaced: string[] = []
  for (const order of input.orders) {
    order.forEach((cellId, i) => {
      if (!input.added.has(cellId) || placed.has(cellId) || input.removed.has(cellId)) return
      const before = [...order.slice(0, i)].reverse().find((c) => placed.has(c))
      const after = order.slice(i + 1).find((c) => placed.has(c))
      if (before !== undefined) want.splice(want.indexOf(before) + 1, 0, cellId)
      else if (after !== undefined) want.splice(want.indexOf(after), 0, cellId)
      else return
      placed.add(cellId)
    })
  }
  for (const cellId of input.added.keys()) if (!placed.has(cellId) && !input.removed.has(cellId)) unplaced.push(cellId)

  const events: Record<string, unknown>[] = []
  const envelope = (kind: string, cellId: string, parentId: string | null, payload: Record<string, unknown>) => {
    const e = { id: newId(`${kind}|${cellId}|${parentId ?? ''}|${JSON.stringify(payload)}`), schemaVersion: 1, kind, projectId, fileId, cellId, parentId, author, payload, clientTs: now }
    events.push(e)
    return e.id
  }

  // 2. Restores, then creates in file order (each new row anchored on the row before it, which exists by then)
  for (const [cellId, a] of input.added) {
    if (!a.restore || !placed.has(cellId)) continue
    envelope('source.cell.restore', cellId, null, a.restore.deleteEventId ? { deleteEventId: a.restore.deleteEventId } : {})
    anchor.set(cellId, a.restore.anchorCellId)
    if (a.restore.head) head.set(cellId, a.restore.head)
  }
  want.forEach((cellId, i) => {
    const a = input.added.get(cellId)
    if (!a || a.restore) return
    const prev = i > 0 ? want[i - 1]! : null
    // Between the neighbours' order keys, so nothing is renumbered (the website's sequenceBetween)
    const before = prev ? seq.get(prev) : undefined
    const next = want.slice(i + 1).find((c) => seq.get(c) !== undefined)
    const sequenceIndex = sequenceBetween(before, next ? seq.get(next) : undefined)
    seq.set(cellId, sequenceIndex)
    const origin = a.splitFrom ? splitLineOrigin(a.splitFrom) : userLineOrigin()
    const id = envelope('source.cell.create', cellId, null, {
      cellId,
      anchorCellId: prev,
      value: a.value,
      ...(a.type ? { type: a.type } : {}),
      sequenceIndex,
      metadata: { aquillaOrigin: { ...origin, createdAt: now } },
    })
    anchor.set(cellId, prev)
    head.set(cellId, id)
  })

  // 3. Changed source words, chained on the row's head
  for (const [cellId, value] of input.sourceEdits) {
    const h = head.get(cellId)
    if (!h || input.removed.has(cellId) || (input.added.has(cellId) && !input.added.get(cellId)!.restore)) continue
    head.set(cellId, envelope('source.cell.commit', cellId, h, { value }))
  }

  // 4. Every row that now follows a different row is re-pointed, on its newest head
  want.forEach((cellId, i) => {
    const prev = i > 0 ? want[i - 1]! : null
    if (anchor.get(cellId) === prev) return
    const h = head.get(cellId)
    if (!h) return
    head.set(cellId, envelope('source.cell.reorder', cellId, h, { anchorCellId: prev }))
    anchor.set(cellId, prev)
  })

  // 5. Removals, each chained on the removed row's head (the server's cascade takes its translations along)
  const deletes: StructurePlan['deletes'] = new Map()
  for (const cellId of input.removed) {
    const r = rowOf.get(cellId)
    if (!r) continue
    const h = head.get(cellId) ?? r.eventId
    deletes.set(cellId, { eventId: envelope('source.cell.delete', cellId, h, {}), head: h, anchorCellId: anchor.get(cellId) ?? null })
  }

  return { events, unplaced, heads: head, anchors: anchor, sequence: seq, deletes }
}
