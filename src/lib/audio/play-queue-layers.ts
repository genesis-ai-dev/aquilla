// AQU-2252: a programme's LAYERS as the transport schedules them while a file
// follows its recordings — the takes on its other tracks, each with its own
// length and its own place on the programme clock (lib/timeline/programme's
// `ProgrammeLayer`, placed against its line).
//
// Pure: what is laid where, what sounds at a moment, what holds a line, what
// starts next. The transport (play-queue.ts) owns the players, the clock and
// the timers, and asks these on every 60 ms boundary check, so every question
// here is a binary search over the layers' starts, never a walk of all of
// them: a book can carry a layer under thousands of lines.

import type { CellData } from "@/hooks/useCells"
import type { Programme, ProgrammePiece } from "@/lib/timeline/programme"
import { RECORDING_SLOT } from "@/lib/timeline/track-slots"
import { resolveTargetPieces } from "./track-audio"

export interface ProgLayerRef {
  cellId: string
  /** Its line as the transport was handed it — what its player is made from. */
  cell: CellData
  slot: string
  audioId: string
  url: string
  /** Where it starts and stops sounding, on the programme clock. */
  startSec: number
  endSec: number
  /** Its window on its own clip's clock. */
  window: { start: number; end: number }
  /**
   * AQU-2432 (Sam, Nov 6): not a layer but the end of a line's OWN take on
   * the main track that plays on past its line — the line after it was pulled
   * back over it — from where its line ends to where the take does. Both
   * play, mixed, with no cutting off. The transport clocks the line by that
   * take until its line ends, then lets it ring on as this (it is never fired
   * while it is still its line's own); a jump into the stretch fires it here.
   */
  tail?: true
  /** AQU-2432: a tail of a split take — the pieces its joined copy is made
   *  of; `window` is on that copy's clock. */
  joinPieces?: readonly ProgrammePiece[]
}

export interface LayerSchedule {
  /** Every playable layer, soonest first. */
  readonly layers: readonly ProgLayerRef[]
  /** The longest of them. Anything sounding at a moment started no more than
   *  this before it, which bounds every search to a window of starts. */
  readonly maxLenSec: number
}

export const NO_LAYERS: LayerSchedule = { layers: [], maxLenSec: 0 }

/** Slack on the search window's far edge, for sums that round differently. */
const EPS_SEC = 1e-6

export function buildLayerSchedule(prog: Programme | null, cells: readonly CellData[]): LayerSchedule {
  if (!prog) return NO_LAYERS
  const byId = new Map(cells.map((c) => [c.id, c]))
  const layers: ProgLayerRef[] = []
  let maxLenSec = 0
  for (const slot of prog.slots) {
    const cell = byId.get(slot.cellId)
    if (!cell) continue
    // AQU-2432: the line's own take, where it plays on past its line's end.
    const win = slot.targetWindow
    if (win) {
      const takeStartSec = slot.startSec + (slot.targetLeadSec ?? 0)
      const takeEndSec = takeStartSec + (win.end - win.start)
      const fromSec = Math.max(slot.startSec + slot.slotLenSec, takeStartSec)
      const take = resolveTargetPieces(cell)[0]
      if (take?.url && takeEndSec - fromSec > EPS_SEC) {
        maxLenSec = Math.max(maxLenSec, takeEndSec - fromSec)
        layers.push({
          cellId: slot.cellId, cell, slot: RECORDING_SLOT, audioId: take.audioId, url: take.url,
          startSec: fromSec, endSec: takeEndSec, window: { start: win.start + (fromSec - takeStartSec), end: win.end },
          tail: true,
          ...(slot.targetPieces ? { joinPieces: slot.targetPieces } : {}),
        })
      }
    }
    for (const l of slot.layers ?? []) {
      // No honest length → nothing honest to play, the main take's rule too.
      const url = cell.attachments?.[l.audioId]?.url
      if (!l.window || !url) continue
      const startSec = slot.startSec + l.atSec
      const lenSec = l.window.end - l.window.start
      maxLenSec = Math.max(maxLenSec, lenSec)
      layers.push({
        cellId: slot.cellId, cell, slot: l.slot, audioId: l.audioId, url,
        startSec, endSec: startSec + lenSec, window: l.window,
      })
    }
  }
  if (layers.length === 0) return NO_LAYERS
  return { layers: layers.sort((a, b) => a.startSec - b.startSec), maxLenSec }
}

/** The index of the first layer that starts after `sec` — or at it, with
 *  `orAt` (the length when none does). */
export function layerIndexAfter(s: LayerSchedule, sec: number, orAt = false): number {
  let lo = 0
  let hi = s.layers.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const start = s.layers[mid].startSec
    if (orAt ? start < sec : start <= sec) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** The layers sounding at `atSec`, soonest first: started (or within
 *  `earlySec` of their start) and not over. */
export function layersDueAt(s: LayerSchedule, atSec: number, earlySec: number): ProgLayerRef[] {
  const out: ProgLayerRef[] = []
  const end = layerIndexAfter(s, atSec + earlySec)
  for (let i = layerIndexAfter(s, atSec - s.maxLenSec - EPS_SEC); i < end; i++) {
    if (atSec < s.layers[i].endSec) out.push(s.layers[i])
  }
  return out
}

/** Does any layer sound somewhere in [fromSec, toSec)? */
export function layersSoundIn(s: LayerSchedule, fromSec: number, toSec: number, except?: (l: ProgLayerRef) => boolean): boolean {
  const end = layerIndexAfter(s, toSec, /* orAt */ true)
  for (let i = layerIndexAfter(s, fromSec - s.maxLenSec - EPS_SEC); i < end; i++) {
    // `except`: one that will not sound after all (AQU-2501: given up on).
    if (s.layers[i].endSec > fromSec && !except?.(s.layers[i])) return true
  }
  return false
}

/** AQU-2432: the tail of line `cellId`'s own take that starts at `sec` (its
 *  line's end), if the schedule holds one. */
export function lineTailAt(s: LayerSchedule, cellId: string, sec: number): ProgLayerRef | null {
  for (let i = layerIndexAfter(s, sec - 0.001, /* orAt */ true); i < s.layers.length && s.layers[i].startSec <= sec + 0.001; i++) {
    const l = s.layers[i]
    if (l.tail && l.cellId === cellId) return l
  }
  return null
}
