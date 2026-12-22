// The pairings between ONE file and ONE other, out of every `cell_links` row
// that touches the file. (COMEANDSEE; review Dec 8)
//
// The links read for a file come back from both sides and for every other
// file it has ever been paired with. Lining up, the Pairings list, Re-pair,
// Pull and the pulled/changed marks must see only the pairs between the open
// file and the file it is lined up with, and must never touch the rest.
//
// Direction. A pair is stored once, from one file to the other (`fileId` →
// `toFileId`). Seen from the open file it always reads "reference line →
// open line" (`fromCellId` the reference's, `toCellId` the open file's), so
// the same two files lined up from either side see the same pairs. New pairs
// are written the way the stored ones already go (`storedFromReference`); with
// none yet, from the reference to the open file, as before.

import type { CueLink, CueLinkRejection } from "@/lib/sync/cell-links-read"

export interface PairingView {
  rows: CueLink[]
  rejected: CueLinkRejection[]
  /** True when the stored pairs go reference → open file (the write's
   *  `fileId` is the reference); false when they go the other way. */
  storedFromReference: boolean
}

export function pairingView(args: {
  rows: readonly CueLink[]
  rejected: readonly CueLinkRejection[]
  openFileId: string
  referenceFileId: string
  /** The reference's line ids, when read: a pair painted on this device and
   *  not confirmed yet carries no file ids, so it is kept only when its
   *  reference-side line is one of these. Absent: kept. */
  referenceCellIds?: ReadonlySet<string>
}): PairingView {
  const { openFileId: open, referenceFileId: ref } = args
  let forward = 0
  let backward = 0
  for (const r of args.rows) {
    if (r.fromFileId === ref && r.toFileId === open) forward++
    else if (r.fromFileId === open && r.toFileId === ref) backward++
  }
  const storedFromReference = forward > 0 || backward === 0
  const rows: CueLink[] = []
  for (const r of args.rows) {
    if (r.fromFileId === ref && r.toFileId === open) rows.push(r)
    else if (r.fromFileId === open && r.toFileId === ref) {
      rows.push({ ...r, fromFileId: ref, fromCellId: r.toCellId, toFileId: open, toCellId: r.fromCellId })
    } else if (r.fromFileId === "" && r.toFileId === "") {
      // Painted locally, in the stored direction.
      const view = storedFromReference ? r : { ...r, fromCellId: r.toCellId, toCellId: r.fromCellId }
      if (args.referenceCellIds && args.referenceCellIds.size > 0 && !args.referenceCellIds.has(view.fromCellId)) continue
      rows.push(view)
    }
  }
  const rejected = storedFromReference
    ? [...args.rejected]
    : args.rejected.map((r) => ({ fromCellId: r.toCellId, toCellId: r.fromCellId }))
  return { rows, rejected, storedFromReference }
}
