// The Dub's reference lane: its Subtitles file's lines, read-only, under the
// Dub's own rows. (COMEANDSEE batch 1, board 9 M1/D2; board 18 References)
//
// Pure. What the board draws:
//   - one card per subtitle line, at the subtitle's own time, reading
//     "85 · ni se trata de los detalles…": the line's number in ITS file, then
//     its translation in the open language, else its English;
//   - the selected heard line's paired subtitles ringed;
//   - the readout "Heard 19: …" then "Subtitle 85: …" (or "Subtitles 84–86:
//     first start–last end").
// The pairings are the Dub's links (`cell_links` Subtitles → Dub), read from
// the Dub: `textForCue` maps a heard line to the subtitles it performs.

import type { CellData } from "@/hooks/useCells"
import { isStructuralCell } from "@/lib/cells/structural"
import type { PullSubtitleLine } from "@/lib/dub/pull-linked-text"
import { importDisplayLabel } from "@/lib/scripture-reference"
import type { CueLinkIndex } from "@/lib/sync/cell-links-read"
import type { CameraState, CellRow } from "@/lib/sync/cells-read-types"

/** One subtitle line as the Dub reads it: what the Pull needs, plus what the
 *  reference lane and the Pairings list draw. */
export interface DubSubtitleLine extends PullSubtitleLine {
  /** The subtitle's own (source) words. */
  original: string
  endTime?: number
  /** Its number in its own file, as that file's table shows it ("85",
   *  or an import's own label such as "697-2"). Empty for a heading. */
  number: string
  /** Its character and camera, when it carries them (question 267: Check
   *  characters compares them with the open file's across the pairings). */
  castName?: string
  cameraState?: CameraState
}

/**
 * The Subtitles file's rows (both sides, already filtered to the open
 * language) → its lines, keyed by id, in the file's order.
 *
 * Numbered the way the text table numbers a line: an import's own display
 * label when it has one, else the count of numbered lines so far (a heading,
 * or a line an import marked unnumbered, takes no number).
 */
export function subtitleLinesFromRows(rows: readonly CellRow[], lane: string): Map<string, DubSubtitleLine> {
  const byId = new Map<string, DubSubtitleLine>()
  const numbering: { id: string; type: string | null; label: string | null | undefined }[] = []
  for (const row of rows) {
    let line = byId.get(row.cellId)
    if (!line) {
      line = { id: row.cellId, translated: "", original: "", number: "" }
      byId.set(row.cellId, line)
    }
    if (row.side === "source") {
      line.original = row.value
      if (typeof row.startMs === "number") line.startTime = row.startMs / 1000
      if (typeof row.endMs === "number") line.endTime = row.endMs / 1000
      const cast = (row.metadata as Record<string, unknown> | null | undefined)?.cast_name
      if (typeof cast === "string" && cast !== "") line.castName = cast
      if (row.cameraState != null) line.cameraState = row.cameraState as CameraState
      numbering.push({ id: row.cellId, type: row.type, label: importDisplayLabel(row.metadata) })
    } else if ((row.targetLang ?? "") === lane) {
      line.translated = row.value
    }
  }
  let ordinal = 0
  for (const { id, type, label } of numbering) {
    if (isStructuralCell(type) || label === null) continue
    ordinal += 1
    byId.get(id)!.number = typeof label === "string" && label ? label : String(ordinal)
  }
  return byId
}

/** The lane's cards: every timed subtitle line, in film order. The card's
 *  number rides in `cellLabel`; its words are the translation, else the
 *  English (the board's `x.es || x.en`). */
export function referenceCells(lines: ReadonlyMap<string, DubSubtitleLine>, fileId: string): CellData[] {
  const out: CellData[] = []
  for (const line of lines.values()) {
    if (typeof line.startTime !== "number") continue
    out.push({
      id: line.id,
      fileId,
      cellLabel: line.number,
      original: line.original,
      translated: line.translated,
      startTime: line.startTime,
      endTime: line.endTime ?? line.startTime,
      context: "",
      group: "",
      type: "cue",
      status: line.translated.trim() ? "unvalidated" : "empty",
      validationStatus: "none",
      activeValidators: [],
      validationHistory: [],
      history: [],
      threads: [],
    })
  }
  return out.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0))
}

/** What a reference card reads: "85 · ni se trata…". */
export function referenceCardText(cell: Pick<CellData, "cellLabel" | "translated" | "original">): string {
  const words = cell.translated?.trim() || cell.original?.trim() || ""
  return cell.cellLabel ? (words ? `${cell.cellLabel} · ${words}` : cell.cellLabel) : words
}

/** The subtitles a heard line performs, in film order. */
export function pairedSubtitles(
  cellId: string | null | undefined,
  links: CueLinkIndex,
  lines: ReadonlyMap<string, DubSubtitleLine>,
): DubSubtitleLine[] {
  if (!cellId) return []
  const ids = links.textForCue.get(cellId) ?? []
  const out: DubSubtitleLine[] = []
  for (const id of ids) {
    const line = lines.get(id)
    if (line) out.push(line)
  }
  return out.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0))
}

/** The heard line a click on a subtitle card selects: the first, in film
 *  order, of those that perform it. Null when nothing does. */
export function heardLineFor(
  subtitleId: string,
  links: CueLinkIndex,
  startOf: (cellId: string) => number | undefined,
): string | null {
  const ids = links.cuesForText.get(subtitleId) ?? []
  let best: string | null = null
  let bestAt = Infinity
  for (const id of ids) {
    const at = startOf(id) ?? Infinity
    if (best === null || at < bestAt) {
      best = id
      bestAt = at
    }
  }
  return best
}

/** The readout's subtitle pill, as data: "Subtitle 85" or "Subtitles 84–86",
 *  from the first's start to the last's end. Null when unpaired. */
export interface SubtitleReadout {
  first: string
  last: string
  count: number
  startSec: number
  endSec: number
}

export function subtitleReadout(paired: readonly DubSubtitleLine[]): SubtitleReadout | null {
  const timed = paired.filter((l) => typeof l.startTime === "number")
  if (timed.length === 0) return null
  const first = timed[0]
  const last = timed[timed.length - 1]
  return {
    first: first.number,
    last: last.number,
    count: timed.length,
    startSec: first.startTime!,
    endSec: last.endTime ?? last.startTime!,
  }
}

/** What the timeline is handed for the reference lane (TimelineEditor). */
export interface ReferenceLaneProps {
  /** "Subtitles" */
  name: string
  /** "from 207 · Subtitles · reference" */
  sub: string
  /** `referenceCells` */
  cells: CellData[]
  /** The subtitles the given heard line performs (ringed). */
  pairedIds(cellId: string | null): ReadonlySet<string>
  /** The heard line a click on this subtitle selects. */
  heardFor(subtitleId: string): string | null
  /** The readout for the current line: its number and its subtitles. Null
   *  when it is not a line of this file. */
  readout(cellId: string): PairingReadout | null
}

export interface PairingReadout {
  /** The heard line's number in the Dub's table ("19"). */
  heard: string | null
  subtitles: SubtitleReadout | null
}
