// Turns the editor's cells into text patches for the paged preview.
//
// The text a page shows is the text an export would write. So each cell goes
// through the export's own per-cell step (`idmlCellContract`, with the partner
// normalizer), after the same placement the flow preview applies to a line
// that is still being typed (idml-placement.ts). What comes out is slot texts,
// and a patch is "slot n of this paragraph is now this text".
//
// Cells are compared by identity: the cell store hands back the same object
// for a cell that did not change, so an edit costs one cell's contract, not a
// file's. This runs in an effect, never in render.

import { idmlLayoutParagraphKey } from "@aquilla/idml-roundtrip"
import type { CellData } from "@/hooks/useCells"
import { idmlCellContract, idmlLocator, type IdmlTargetHtmlNormalizer } from "@/lib/export/exporters/idml-core"
import { isUserAddedLine } from "@/lib/timeline/user-line-origin"
import { placeIdmlTranslationsForPreview } from "../idml-placement"
import type { PagedPatch, PagedPatchPiece } from "./document"

type SlotText = readonly [slot: number, text: string | null]

interface Entry {
  /** The cell this was computed from: the same object means nothing to do. */
  readonly cell: CellData
  /** The paragraph range the cell is in. Absent for a cell that is not in the package. */
  readonly key?: string
  readonly slots: readonly SlotText[]
  readonly pieces: readonly PagedPatchPiece[]
  /** Several style runs and a sentence not divided between them yet: shown in the first. */
  readonly approximated: boolean
  /** The export refuses this cell as it is; the page keeps what it last showed for it. */
  readonly behind: boolean
}

export interface PagedCellUpdate {
  /** One patch per paragraph whose text may have changed. */
  readonly patches: PagedPatch[]
  readonly approximated: number
  readonly behind: number
}

/** A cell's place on the pages: its paragraph range and the slots of it the cell holds. */
export interface PagedCellPlace {
  readonly key: string
  readonly slots: readonly number[]
}

export class PagedCellPatches {
  private readonly entries = new Map<string, Entry>()
  private readonly byKey = new Map<string, Set<string>>()
  /** Every slot a patch has written, per paragraph: a slot no cell claims any more goes back to its source. */
  private readonly written = new Map<string, Set<number>>()
  /** The last patch made for each paragraph. A server ack hands back a new cell with the same text: nothing to send. */
  private readonly sent = new Map<string, string>()
  private readonly normalize: IdmlTargetHtmlNormalizer | undefined
  private approximated = 0
  private behind = 0

  constructor(normalize?: IdmlTargetHtmlNormalizer) {
    this.normalize = normalize
  }

  private compute(cell: CellData, prior: Entry | undefined): Entry {
    const none: Entry = { cell, slots: [], pieces: [], approximated: false, behind: false }
    if (isUserAddedLine(cell)) return none
    const locator = idmlLocator(cell.metadata)
    if (!locator) return none
    const key = idmlLayoutParagraphKey(locator.memberPath, locator.elementPath)

    // A hidden cell contributes no translation to an export (scopeRoundTripCells); nor here.
    const visible = cell.hidden === true
      ? { ...cell, translated: "", ...(cell.translatedHtml !== undefined ? { translatedHtml: "" } : {}) }
      : cell
    const placed = placeIdmlTranslationsForPreview([visible])
    try {
      const contract = idmlCellContract(placed.cells[0]!, this.normalize)
      const text = (position: number): string | null => (
        contract.hasTranslation ? contract.targetSlots[position] ?? "" : null
      )
      if (contract.rejoin) {
        // One of several cells cut from this paragraph: it holds ranges of the owner's slots.
        const pieces = contract.rejoin.ranges.flatMap((range, position): PagedPatchPiece[] => {
          const slot = locator.slotIndexes[range.slot]
          return slot === undefined ? [] : [[slot, range.start, range.end, text(position)]]
        })
        return { cell, key, slots: [], pieces, approximated: placed.approximated > 0, behind: false }
      }
      const editable = new Set(contract.metadata.editableSlotIndexes)
      const slots = locator.slotIndexes.flatMap((slot, position): SlotText[] => (
        editable.has(position) ? [[slot, text(position)]] : []
      ))
      return { cell, key, slots, pieces: [], approximated: placed.approximated > 0, behind: false }
    } catch {
      // What the export would refuse is not drawn; the cell keeps its last good text.
      const kept = prior?.key === key ? prior : undefined
      return { cell, key, slots: kept?.slots ?? [], pieces: kept?.pieces ?? [], approximated: false, behind: true }
    }
  }

  private count(entry: Entry | undefined, by: 1 | -1): void {
    if (!entry) return
    if (entry.approximated) this.approximated += by
    if (entry.behind) this.behind += by
  }

  private unlink(id: string, entry: Entry, dirty: Set<string>): void {
    if (!entry.key) return
    dirty.add(entry.key)
    const ids = this.byKey.get(entry.key)
    ids?.delete(id)
    if (ids?.size === 0) this.byKey.delete(entry.key)
  }

  private patchFor(key: string): PagedPatch {
    const whole = new Map<number, string | null>()
    const pieces: PagedPatchPiece[] = []
    for (const id of this.byKey.get(key) ?? []) {
      const entry = this.entries.get(id)!
      for (const [slot, text] of entry.slots) whole.set(slot, text)
      pieces.push(...entry.pieces)
    }
    const inPieces = new Set(pieces.map((piece) => piece[0]))
    const written = this.written.get(key) ?? new Set<number>()
    for (const slot of written) {
      if (!whole.has(slot) && !inPieces.has(slot)) whole.set(slot, null)
    }
    for (const slot of whole.keys()) written.add(slot)
    for (const slot of inPieces) written.add(slot)
    this.written.set(key, written)
    return { key, slots: [...whole], ...(pieces.length > 0 ? { pieces } : {}) }
  }

  /** Take the file's cells as they are now; get back what changed since the last call. */
  update(cells: readonly CellData[]): PagedCellUpdate {
    const dirty = new Set<string>()
    const seen = new Set<string>()
    for (const cell of cells) {
      seen.add(cell.id)
      const prior = this.entries.get(cell.id)
      if (prior?.cell === cell) continue
      const entry = this.compute(cell, prior)
      this.count(prior, -1)
      this.count(entry, 1)
      if (prior && prior.key !== entry.key) this.unlink(cell.id, prior, dirty)
      this.entries.set(cell.id, entry)
      if (!entry.key) continue
      dirty.add(entry.key)
      const ids = this.byKey.get(entry.key)
      if (ids) ids.add(cell.id)
      else this.byKey.set(entry.key, new Set([cell.id]))
    }
    if (seen.size !== this.entries.size) {
      for (const [id, entry] of this.entries) {
        if (seen.has(id)) continue
        this.count(entry, -1)
        this.entries.delete(id)
        this.unlink(id, entry, dirty)
      }
    }
    const patches: PagedPatch[] = []
    for (const key of dirty) {
      const patch = this.patchFor(key)
      const signature = JSON.stringify(patch)
      if (this.sent.get(key) === signature) continue
      this.sent.set(key, signature)
      patches.push(patch)
    }
    return {
      patches,
      approximated: this.approximated,
      behind: this.behind,
    }
  }

  /** Where a cell's text is on the pages. */
  place(cellId: string): PagedCellPlace | undefined {
    const entry = this.entries.get(cellId)
    if (!entry?.key) return undefined
    return { key: entry.key, slots: [...entry.slots.map(([slot]) => slot), ...entry.pieces.map(([slot]) => slot)] }
  }

  /** The cell that holds a slot of a paragraph: the one a click on a line of the page goes to. */
  cellAt(key: string, slot: number): string | undefined {
    let first: string | undefined
    for (const id of this.byKey.get(key) ?? []) {
      first ??= id
      const entry = this.entries.get(id)!
      if (entry.slots.some(([held]) => held === slot) || entry.pieces.some(([held]) => held === slot)) return id
    }
    // A line with no slot of its own (a locked run, a line break) still belongs to the paragraph.
    return first
  }
}
