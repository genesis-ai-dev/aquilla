// AQU-2488 (Sam, Nov 9): one audio export, start to finish — measure what has
// never been measured, make the list of what plays when (./list), write it in
// the shape asked for (./write), and bundle the files with the list that says
// where everything sits (./zip-store).
//
// Every audio export in the app goes through here: the Export window's By
// chapter (Mix, split at chapters), By character (Stems per character) and By
// line (Clips), and the organization's Data egress. One rule, one piece of
// work (E1).

import type { CellData } from "@/hooks/useCells"
import { parseFrontierAudioUrl } from "@/lib/audio/upload"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { AudioFormatError } from "@/lib/export/audio-format"
import type { AudioCodecs } from "@/lib/export/audio-format/m4a-writer"
import { checkExportLength, exportFormatOf, prepareExportFormat, type ExportFormat } from "./encode"
import { resolveTargetPieces } from "@/lib/audio/track-audio"
import { hasTiming } from "@/lib/timeline/derive"
import { GENERATED_VOICE_SLOT, RECORDING_SLOT, isDefaultTrackSlot } from "@/lib/timeline/track-slots"
import { takeOrderKnown } from "@/lib/sync/piece-order"
import { isTakeValidated } from "@/lib/sync/cell-audio-read-types"
import { buildAsHeardList, splitAsHeardList, type AsHeardArgs, type AsHeardLine, type AsHeardList } from "./list"
import { throwIfAborted, type AsHeardIo, type SkippedClip } from "./render"
import {
  MANIFEST_NAME, NOT_EXPORTED, NOT_EXPORTED_NAME, SHARED_LINES_NAME, hasNotExported, joinNotes, longestClosedUpStemSec,
  manifestCsv, notExportedCsv, sharedLineNote, sharedLinesCsv, sharedNote, writeClips, writeMix, writeStems,
  type AsHeardEntry, type AsHeardWritten, type ClipOptions, type ManifestLayout, type ManifestRow, type SharedLineRow, type StemOptions,
  type UnreadTake,
} from "./write"
import { uniqueEntryNames, zipStore } from "./zip-store"
import { pushListOverruns } from "@/lib/export/episode-overrun"

export interface AsHeardJob extends AsHeardArgs {
  io: AsHeardIo
  /** The file format: WAV, 16-bit, 48 kHz, mono unless given (AQU-2489): a
   *  format module id ("wav-24-48k-stereo") or the format itself. */
  format?: ExportFormat
  /** For tests: stand-ins for the browser's AAC encoder. */
  codecs?: AudioCodecs | null
  /** Called as each recording is finished with, across the whole export. */
  onProgress?: (done: number, total: number) => void
  /** What the original is called, in the list and as a stem. */
  originalName?: string
  /** AQU-2838 (review, Dec 5): the takes already measured for the whole
   *  export (`measureJob`), so every part of a split export reads the same
   *  lengths and nothing is fetched to be measured twice. Absent: measured
   *  here. */
  measured?: MeasuredTakes
}

/** What `measureTakes` hands back: the lines with every take's length, and
 *  the takes that could not be measured. */
export type MeasuredTakes = { cells: CellData[]; unreadable: MeasuredUnread[] }

/** The takes nobody has measured, measured for `job` as its export measures
 *  them (AQU-2838, review, Dec 5: once for every part of a split export). */
export function measureJob(job: AsHeardJob): Promise<MeasuredTakes> {
  const { io, format: _f, codecs: _c, onProgress: _p, originalName: _o, measured: _m, ...listArgs } = job
  return measureTakes(listArgs, io)
}

export type AsHeardShape =
  | {
      shape: "mix"
      /** The file's name, without its extension. */
      name: string
      /** Split into one file per part (a file's chapters): each its own lines,
       *  each starting at 0:00. Absent: one file. */
      parts?: readonly { name: string; lineIds: ReadonlySet<string> }[]
      /** AQU-2488 (second review, Nov 9): a file of one voice is that
       *  voice's recordings (By chapter): turned down whole only if it would
       *  pass full scale (`WriteContext.oneVoiceAsRecorded`). */
      oneVoiceAsRecorded?: boolean
      /** AQU-2811: no two clips heard at once — a clip that starts while the
       *  one before it still sounds is moved later (`pushListOverruns`). */
      noOverlap?: boolean
    }
  | ({ shape: "stems" } & StemOptions)
  | ({
      shape: "clips"
      /** AQU-2838 (slow machines): one part of an export split in parts —
       *  only these lines' files and rows (`partOfList`). Absent: every line. */
      onlyLineIds?: ReadonlySet<string>
    } & ClipOptions)

export interface AsHeardExport extends AsHeardWritten {
  /** AQU-2488 (second review, Nov 9): Clips only — lines whose sound is in
   *  another line's file (shared-lines.csv). */
  sharedRows: SharedLineRow[]
  /** How manifest.csv is laid out. */
  layout: ManifestLayout
  /** The list (or one per part of a split Mix) the files were written from. */
  lists: AsHeardList[]
  /** The whole list, before any split: every line of the export once. */
  whole: AsHeardList
  /** Recordings the lists held, written or not. */
  clips: number
}

/**
 * A TAKE NOBODY HAS MEASURED cannot be placed: following the recordings its
 * length is its line's length, and following the source Play lets it run to an
 * end nobody can name. So it is measured here, by decoding it, before the list
 * is made. One that cannot be read is not a take the export can ship: it is
 * taken off its line and reported. (AQU-2488, sixth review, Nov 11: one this
 * browser could not decode is said so, `undecodable`, with its track's slot,
 * and the Clips writer may still copy it as saved: `unreadTakesToCopy`.)
 */
export async function measureTakes(
  args: Pick<AsHeardArgs, "cells" | "tracks" | "includeHiddenLines"> & Partial<Pick<AsHeardArgs, "timing">>,
  io: AsHeardIo,
): Promise<{ cells: CellData[]; unreadable: MeasuredUnread[] }> {
  // AQU-2578: following the source, a take on a line with no time has no
  // place whatever its length, so it is never fetched to be measured (a
  // Bible book's thousand verses were downloaded only to be left out).
  const cellOf = new Map(args.cells.map((c) => [c.id, c]))
  const unordered = withoutUnorderedTakes(args)
  args = { ...args, cells: unordered.cells }
  const unmeasured = buildAsHeardList({ ...args, timing: "source" }).unmeasured.filter((u) => {
    const cell = cellOf.get(u.cellId)
    return !(args.timing === "source" && cell && !hasTiming(cell))
  })
  if (unmeasured.length === 0) return { cells: [...args.cells], unreadable: unordered.unreadable }
  const byCell = new Map<string, string[]>()
  for (const u of unmeasured) byCell.set(u.cellId, [...(byCell.get(u.cellId) ?? []), u.audioId])
  type Unread = { reason: string; undecodable?: true }
  const lengthByUrl = new Map<string, Promise<number | Unread>>()
  const measure = (cell: CellData, url: string): Promise<number | Unread> => {
    let length = lengthByUrl.get(url)
    if (!length) {
      length = (async () => {
        const parsed = parseFrontierAudioUrl(url)
        if (!parsed) return { reason: "unsupported audio URL (legacy clip)" }
        const failed = (err: unknown) => `audio failed: ${err instanceof Error ? err.message : String(err)}`
        let bytes: Uint8Array
        try {
          bytes = await io.fetchBytes({ projectId: io.projectId, fileId: cell.fileId, audioId: parsed.audioId, ext: parsed.ext })
        } catch (err) {
          return { reason: failed(err) }
        }
        try {
          const pcm = bytes.length > 0 ? await io.decode(bytes) : null
          return pcm && pcm.length > 0 ? Math.max(1, Math.round((pcm.length / TARGET_RATE) * 1000)) : { reason: "empty audio clip" }
        } catch (err) {
          return { reason: failed(err), undecodable: true as const }
        }
      })()
      lengthByUrl.set(url, length)
    }
    return length
  }
  const unreadable: MeasuredUnread[] = unordered.unreadable
  const cells: CellData[] = []
  const slotOf = new Map(unmeasured.map((u) => [`${u.cellId}\u0000${u.audioId}`, u.slot]))
  for (const cell of args.cells) {
    const ids = byCell.get(cell.id)
    if (!ids) {
      cells.push(cell)
      continue
    }
    throwIfAborted(io.signal)
    const attachments = { ...cell.attachments }
    const failedSlots = new Set<string>()
    for (const audioId of ids) {
      const att = attachments[audioId]
      if (!att) continue
      const measured = await measure(cell, att.url)
      if (typeof measured === "number") attachments[audioId] = { ...att, durationMs: measured }
      else {
        attachments[audioId] = { ...att, isDeleted: true }
        const slot = slotOf.get(`${cell.id}\u0000${audioId}`) ?? RECORDING_SLOT
        failedSlots.add(slot)
        unreadable.push({ cellId: cell.id, audioId, reason: measured.reason, ...(measured.undecodable ? { undecodable: true as const } : {}), slot })
      }
    }
    cells.push(withoutFailedTakes({ ...cell, attachments }, failedSlots))
  }
  return { cells, unreadable }
}

/**
 * AQU-2266: a LangQuest version whose cards' order nobody knows (an older
 * server does not say where a replaced card plays) is reported and left
 * silent, as a take that cannot be read is: never written in a wrong order.
 */
function withoutUnorderedTakes(args: Pick<AsHeardArgs, "cells" | "tracks">): { cells: CellData[]; unreadable: MeasuredUnread[] } {
  const unreadable: MeasuredUnread[] = []
  const cells = args.cells.map((cell) => {
    const slots = new Set<string>()
    for (const { slot } of args.tracks) {
      const pieces = resolveTargetPieces({ ...cell, hidden: false } as CellData, isDefaultTrackSlot(slot) ? undefined : slot)
      if (takeOrderKnown(pieces.map((p) => [p.audioId, cell.attachments?.[p.audioId]] as const))) continue
      slots.add(slot)
      unreadable.push({ cellId: cell.id, audioId: pieces[0].audioId, reason: "the order of its cards is not known yet", slot })
    }
    return withoutFailedTakes(cell, slots)
  })
  return { cells, unreadable }
}

/** A take `measureTakes` could not measure, and the slot of its track. */
export type MeasuredUnread = SkippedClip & { slot: string }

/**
 * AQU-2488 (sixth review, Nov 11): THE TAKES NOBODY HAD MEASURED THAT THIS
 * BROWSER CANNOT DECODE, which the Clips writer copies as saved with the WAV
 * box off: those the list would have exported. Each is on a line the export
 * holds (not one with no place, hidden, or not asked for), on a track asked
 * for, and approved when only approved recordings are asked for.
 */
function unreadTakesToCopy(unreadable: readonly MeasuredUnread[], whole: AsHeardList, args: AsHeardArgs): UnreadTake[] {
  const lineOf = new Map(whole.lines.map((l) => [l.cellId, l]))
  const cellById = new Map(args.cells.map((c) => [c.id, c]))
  return unreadable.flatMap((u) => {
    if (!u.undecodable) return []
    const line = lineOf.get(u.cellId)
    if (!line || !(line.state === "plays" || line.state === "silent" || line.state === "left-out")) return []
    const track = args.tracks.find((tr) => tr.slot === u.slot)
    if (!track || (args.exportSlots && !args.exportSlots.has(track.slot))) return []
    const cell = cellById.get(u.cellId)
    const att = cell?.attachments?.[u.audioId]
    if (!cell || !att?.url) return []
    const approved = isTakeValidated(att, args.approvalsNeeded ?? 1)
    if (args.onlyApproved && !approved) return []
    return [{ cellId: u.cellId, audioId: u.audioId, reason: u.reason, fileId: cell.fileId, url: att.url, trackId: track.id, line, label: att.label ?? null, approved }]
  })
}

/**
 * AQU-2488 (review, Nov 9): A TAKE THAT FAILED TO LOAD IS NEVER REPLACED BY
 * ANOTHER RECORDING. Marking it deleted alone let the line's next pick sound
 * in its place: on the main track the generated voice is what plays when the
 * recorded take is gone, so a migrated take whose fetch failed went out as the
 * line's older generated voice, under the take's name in the list. The track
 * the take was on is emptied instead (on the main track both of its pointers),
 * so the line is silent there, or has no file, and the take is reported by
 * name.
 */
function withoutFailedTakes(cell: CellData, slots: ReadonlySet<string>): CellData {
  if (slots.size === 0) return cell
  let out = cell
  for (const slot of slots) {
    if (isDefaultTrackSlot(slot)) {
      const { selectedAudioId: _a, selectedGeneratedVoiceAudioId: _g, ...rest } = out
      const bySlot = { ...rest.selectedBySlot }
      delete bySlot[RECORDING_SLOT]
      delete bySlot[GENERATED_VOICE_SLOT]
      out = { ...rest, ...(rest.selectedBySlot ? { selectedBySlot: bySlot } : {}) } as CellData
    } else if (out.selectedBySlot?.[slot]) {
      const bySlot = { ...out.selectedBySlot }
      delete bySlot[slot]
      out = { ...out, selectedBySlot: bySlot }
    }
  }
  return out
}

/** One recording's clip, the same in the whole list and in every part. */
function clipKey(c: AsHeardList["clips"][number]): string {
  return `${c.cellId}\u0000${c.trackId}\u0000${c.audioId}\u0000${c.piece ?? ""}\u0000${c.window.start}`
}

/**
 * AQU-2488 / AQU-2489 (review, Nov 9): the longest file this export writes,
 * in seconds, so a format that cannot hold it is refused before anything is
 * written (`maxAudioSeconds`).
 */
function longestFileSec(lists: readonly AsHeardList[], shape: AsHeardShape, tracks: AsHeardJob["tracks"]): number {
  const lengthOf = (c: AsHeardList["clips"][number]) => Math.max(0, c.endSec - c.startSec)
  if (shape.shape === "clips") return lists[0].clips.reduce((m, c) => (c.withheld ? m : Math.max(m, lengthOf(c))), 0)
  // Joined: each stem is as long as its own sound.
  if (shape.shape === "stems" && shape.closeUpSilence) return longestClosedUpStemSec(lists[0], tracks, shape.by)
  return lists.reduce((m, l) => Math.max(m, l.totalSec), 0)
}

/**
 * AQU-2488 (fifth review, Nov 10): THE BROWSER RAN OUT OF ROOM, memory (an
 * array that could not be made) or the storage it keeps an export's pieces
 * in (a piece that can no longer be read back, a quota), at any stage of an
 * export: said in one plain sentence, as the format module's "write-failed",
 * not in the browser's own words ("The requested file could not be read,
 * typically due to permission problems…").
 */
export function inPlainWords(err: unknown): unknown {
  const ranOut = err instanceof RangeError || (err instanceof DOMException && (err.name === "NotReadableError" || err.name === "QuotaExceededError"))
  return ranOut
    ? new AudioFormatError("write-failed", "The browser ran out of memory or storage while writing the audio, so the export stopped.", { cause: err })
    : err
}

/** Run one export. The files come back as entries; `bundleAsHeard` zips them. */
export function exportAsHeard(job: AsHeardJob, shape: AsHeardShape): Promise<AsHeardExport> {
  return runExport(job, shape).catch((err: unknown) => {
    throw inPlainWords(err)
  })
}

async function runExport(job: AsHeardJob, shape: AsHeardShape): Promise<AsHeardExport> {
  const { io, format: asked, codecs, onProgress, originalName, measured: measuredBefore, ...listArgs } = job
  const format = exportFormatOf(asked)
  // A browser that cannot write the format is told so before anything is
  // fetched (AQU-2488 / AQU-2489, second review, Nov 9: the one place the
  // format is prepared; `prepareAudioFormat` goes here at the merge).
  // AQU-2488 (third review, Nov 10): and Cancel stops it while it loads.
  await prepareExportFormat(format, { codecs, signal: io.signal })

  // AQU-2488 (review, Nov 9): a Mix split at chapters is ONE mix of the whole
  // file, cut where each chapter starts (`splitAsHeardList`), so music or a
  // voice running across a chapter's end goes on in the next file. It used to
  // be one export per chapter, each blind to the others.
  // Lines in no part (chapter headings left out) are not in the mix at all.
  const inParts = shape.shape === "mix" && shape.parts ? new Set(shape.parts.flatMap((p) => [...p.lineIds])) : null
  const listsOf = (args: AsHeardArgs): { whole: AsHeardList; lists: AsHeardList[] } => {
    const scoped = inParts && args.cells.some((c) => !inParts.has(c.id)) && !args.lineIds ? { ...args, lineIds: inParts } : args
    const built = buildAsHeardList(scoped)
    const whole = shape.shape === "mix" && shape.noOverlap ? pushListOverruns(built) : built
    return { whole, lists: shape.shape === "mix" && shape.parts ? splitAsHeardList(whole, shape.parts.map((part) => part.lineIds)) : [whole] }
  }
  const stamped = shape.shape === "clips"
  // AQU-2488 (second review, Nov 9): AN EXPORT TOO LONG FOR ITS FORMAT IS
  // REFUSED TWICE, so that nothing is fetched when the lengths already stored
  // say so. First on those lengths, before anything is fetched: a take nobody
  // has measured is left out of this list, so it can only be shorter than the
  // real one, and an export it already finds too long (a film's clock, a long
  // book) is refused with nothing fetched.
  checkExportLength(format, longestFileSec(listsOf(listArgs).lists, shape, job.tracks), { stamped })
  // A take nobody has measured is then fetched and decoded to learn its
  // length — the one fetch that comes before the final check. It is safe:
  // nothing is written until that check passes, and a refused export writes
  // nothing at all.
  const measured = measuredBefore ?? (await measureTakes(listArgs, io))
  const args: AsHeardArgs = { ...listArgs, cells: measured.cells }
  const ctx = { io, format, codecs, tracks: job.tracks, originalName }
  const built = listsOf(args)
  // AQU-2838: one part of a split By line: the whole export's list, laid out
  // and numbered as for the whole, cut down to the part's lines.
  const part = shape.shape === "clips" && shape.onlyLineIds ? partOfList(built.whole, shape.onlyLineIds) : null
  const whole = part ? part.list : built.whole
  const lists = part ? [part.list] : built.lists
  const unreadable = part ? measured.unreadable.filter((u) => part.lineIds.has(u.cellId)) : measured.unreadable
  // …and again on the measured lengths, before any of it is written.
  checkExportLength(format, longestFileSec(lists, shape, job.tracks), { stamped })
  // Every recording once: a clip that crosses a cut is in both parts, whole,
  // and is one recording to count.
  const listed = whole.clips.length
  // A take that could not even be measured is still a recording the file
  // holds: counted, so "none could be read" is never told as "none found".
  const clips = listed + unreadable.length
  const counted = new Set<string>()
  let doneBefore = 0
  const progressFor = (list: AsHeardList) => {
    const base = doneBefore
    const fresh = list.clips.filter((c) => !counted.has(clipKey(c)))
    for (const c of fresh) counted.add(clipKey(c))
    doneBefore += fresh.length
    return (done: number) => onProgress?.(base + Math.min(done, fresh.length), listed)
  }

  const out: AsHeardExport = {
    entries: [], rows: [], sharedRows: [], layout: {},
    skipped: unreadable.map(({ slot: _slot, ...u }) => u), copiedUnread: [], withheld: 0, written: 0, totalSec: 0, peakPcmBytes: 0, peakStoredBytes: 0, peakCutBytes: 0, silencedSamples: 0, turnedDown: [], lists, whole, clips,
  }
  const add = (written: AsHeardWritten): void => {
    out.entries.push(...written.entries)
    out.rows.push(...written.rows)
    out.skipped.push(...written.skipped)
    out.copiedUnread.push(...written.copiedUnread)
    out.withheld += written.withheld
    if (written.streamed) out.streamed = (out.streamed ?? 0) + written.streamed
    out.written += written.written
    out.totalSec += written.totalSec
    out.peakPcmBytes = Math.max(out.peakPcmBytes, written.peakPcmBytes)
    out.peakStoredBytes = Math.max(out.peakStoredBytes, written.peakStoredBytes)
    out.peakCutBytes = Math.max(out.peakCutBytes, written.peakCutBytes)
    out.silencedSamples += written.silencedSamples
    out.turnedDown.push(...written.turnedDown)
  }
  if (shape.shape === "mix") {
    const claim = uniqueEntryNames()
    for (const [i, list] of lists.entries()) {
      throwIfAborted(io.signal)
      // A part nothing is recorded in is not written as a file of silence.
      if (list.clips.length === 0) continue
      add(await writeMix(list, {
        ...ctx, claim, name: shape.parts ? shape.parts[i].name : shape.name, oneVoiceAsRecorded: shape.oneVoiceAsRecorded, onProgress: progressFor(list),
      }))
    }
    if (lists.length > 1) {
      // Counted once each, as the recordings they are, however many files a
      // crossing clip sounds in.
      const unread = new Map(out.skipped.map((s) => [`${s.cellId}\u0000${s.audioId}\u0000${s.reason}`, s]))
      out.skipped = [...unread.values()]
      out.withheld = whole.clips.filter((c) => c.withheld).length
      out.written = Math.max(0, whole.clips.length - out.withheld - (out.skipped.length - measured.unreadable.length))
      out.totalSec = whole.totalSec
    }
  } else if (shape.shape === "stems") {
    add(await writeStems(lists[0], { ...ctx, ...shape, onProgress: progressFor(lists[0]) }))
  } else {
    // AQU-2488 (sixth review, Nov 11): with the WAV box off, a take nobody
    // had measured that this browser cannot decode is copied as saved too.
    const everyUnreadToCopy = shape.as === "original" ? unreadTakesToCopy(measured.unreadable, built.whole, listArgs) : []
    const unreadToCopy = part ? everyUnreadToCopy.filter((t) => part.lineIds.has(t.cellId)) : everyUnreadToCopy
    // AQU-2838: every part of a split export has the whole export's folders.
    const folderTrackIds = part
      ? [...new Set([...built.whole.clips.filter((c) => !c.withheld).map((c) => c.trackId), ...everyUnreadToCopy.map((t) => t.trackId)])]
      : undefined
    const { onlyLineIds: _only, ...clipOptions } = shape
    const written = await writeClips(lists[0], { ...ctx, ...clipOptions, folderTrackIds, unreadToCopy, onProgress: progressFor(lists[0]) })
    add(written)
    // …and is no longer among those that could not be read.
    const copied = new Set(written.copiedUnread.map((c) => `${c.cellId}\u0000${c.audioId}`))
    out.skipped = out.skipped.filter((c) => !copied.has(`${c.cellId}\u0000${c.audioId}`))
    out.files = written.files
    // AQU-2488 (second review, Nov 9): the list describes the zip — a track
    // column when the files are in a folder per track — and has one row per
    // file.
    out.layout = { trackColumn: written.foldered === true, alsoLines: true }
  }
  const everyRow = everyRecordedLine(out.rows, whole, args, unreadable, {
    onePerFile: shape.shape === "clips",
    // AQU-2488 (sixth review, Nov 11): Clips in the export's format cannot
    // write a recording this browser cannot decode; said so, and the way out.
    undecodableNote: shape.shape === "clips" && shape.as === "encoded" ? NOT_EXPORTED.undecodable : NOT_EXPORTED.unreadable,
  })
  out.rows = everyRow.rows
  out.sharedRows = everyRow.shared
  return out
}

/**
 * AQU-2838 (review, Dec 5): the line whose part a line's files go in: its
 * own, or, for a line whose sound is in another line's file, that line's.
 * The one rule the split's size estimate and `partOfList` both read, so a
 * part is sized by the files it will hold.
 */
export function partCarrierOf(whole: AsHeardList): (cellId: string) => string {
  const carrier = new Map<string, string>()
  for (const l of whole.lines) if (l.state === "shared" && l.sharedWith) carrier.set(l.cellId, l.sharedWith)
  return (cellId) => carrier.get(cellId) ?? cellId
}

/**
 * AQU-2838 (slow machines): ONE PART OF A BY LINE EXPORT SPLIT IN PARTS. The
 * whole list, on the whole export's clock (so every part's manifest.csv
 * places its files on the same clock, and each line keeps its number), with
 * only the part's lines in it: their clips, and every other line not asked
 * for. A line whose sound is in another line's file goes with that file.
 */
export function partOfList(whole: AsHeardList, ids: ReadonlySet<string>): { list: AsHeardList; lineIds: Set<string> } {
  const carrierOf = partCarrierOf(whole)
  const lineIds = new Set(whole.lines.filter((l) => ids.has(carrierOf(l.cellId))).map((l) => l.cellId))
  const notInPart = ({ sharedWith: _shared, hidden: _hidden, ...l }: AsHeardLine): AsHeardLine => ({ ...l, state: "not-asked", startSec: null, endSec: null })
  return {
    list: {
      ...whole,
      clips: whole.clips.filter((c) => lineIds.has(c.cellId)),
      lines: whole.lines.map((l) => (lineIds.has(l.cellId) ? l : notInPart(l))),
    },
    lineIds,
  }
}

/**
 * AQU-2488 (review, Nov 9): EVERY RECORDED LINE HAS A ROW.
 *
 *   - A line whose sound is inside another line's clip (lines voiced
 *     together, a chapter recorded as one file: the list's "shared") gets a
 *     row of its own naming the file its sound is in, with a note saying so,
 *     right after that line's row.
 *   - A line whose recording is in no file (no place in the export, hidden,
 *     unreadable) gets a row with no file and a plain
 *     reason; those rows are not-exported.csv, never manifest.csv.
 */
function everyRecordedLine(
  rows: readonly ManifestRow[],
  whole: AsHeardList,
  args: AsHeardArgs,
  unreadable: readonly SkippedClip[],
  opts: { onePerFile: boolean; undecodableNote: string },
): { rows: ManifestRow[]; shared: SharedLineRow[] } {
  const cellById = new Map(args.cells.map((c) => [c.id, c]))
  const exported = args.tracks.filter((tr) => !args.exportSlots || args.exportSlots.has(tr.slot))
  const lineOf = new Map(whole.lines.map((l) => [l.cellId, l]))
  const takeName = (cellId: string, audioId: string) => cellById.get(cellId)?.attachments?.[audioId]?.label ?? audioId
  const base = (line: AsHeardLine, track: string, take: string, note: string): ManifestRow => ({
    file: "", line: line.lineNumber || null, reference: line.reference, character: line.character.name, track, piece: null,
    startSec: null, endSec: null, take, approved: null, note, lineId: line.cellId,
  })
  const shared: SharedLineRow[] = []

  // Lines whose sound is another line's clip, by the line whose file holds it.
  const sharedBy = new Map<string, AsHeardLine[]>()
  for (const line of whole.lines) {
    if (line.state !== "shared" || !line.sharedWith) continue
    sharedBy.set(line.sharedWith, [...(sharedBy.get(line.sharedWith) ?? []), line])
  }
  const out: ManifestRow[] = []
  for (const row of rows) {
    out.push(row)
    for (const line of sharedBy.get(row.lineId) ?? []) {
      const carrier = whole.clips.find((c) => c.cellId === row.lineId && !c.original && (c.coversCellIds?.includes(line.cellId) ?? true))
      if (!carrier) continue
      const carrierNumber = lineOf.get(row.lineId)?.lineNumber || row.line || 0
      const note = sharedNote(carrierNumber)
      // AQU-2488 (second review, Nov 9): one row per file among Clips. The
      // other lines a file holds are in its row's `also_lines`, and each has
      // its row in shared-lines.csv, so no second row of manifest.csv names
      // the same file (a script that placed each row's file put it down once
      // per line, on top of itself).
      if (opts.onePerFile && row.file) {
        if (line.lineNumber) row.alsoLines = [...(row.alsoLines ?? []), line.lineNumber]
        shared.push({ line: line.lineNumber || null, lineId: line.cellId, file: row.file, note: sharedLineNote(carrierNumber) })
        continue
      }
      const approved = carrier.approved == null ? null : !(carrier.unapprovedCellIds ?? []).includes(line.cellId)
      out.push({
        ...row,
        line: line.lineNumber || null, reference: line.reference, character: line.character.name,
        lineId: line.cellId, approved, alsoLines: undefined,
        note: row.file ? joinNotes(note, row.note) : row.note,
      })
    }
  }

  // Recorded lines with no place in the export at all.
  const has = new Set(out.map((r) => r.lineId))
  for (const line of whole.lines) {
    if (has.has(line.cellId)) continue
    const hidden = line.state === "hidden" || line.hidden === true
    if (!hidden && line.state !== "no-place") continue
    const cell = cellById.get(line.cellId)
    if (!cell) continue
    for (const track of exported) {
      const pieces = resolveTargetPieces({ ...cell, hidden: false } as CellData, isDefaultTrackSlot(track.slot) ? undefined : track.slot)
      for (const piece of pieces) {
        if (!piece.url) continue
        const why = hidden ? NOT_EXPORTED.hidden : hasTiming(cell) ? NOT_EXPORTED.notASection : NOT_EXPORTED.noTime
        out.push(base(line, track.name, takeName(cell.id, piece.audioId), why))
      }
    }
  }
  // Takes that could not even be measured.
  for (const u of unreadable) {
    const line = lineOf.get(u.cellId)
    if (!line || out.some((r) => r.lineId === u.cellId && r.take === takeName(u.cellId, u.audioId))) continue
    const slot = cellById.get(u.cellId)?.attachments?.[u.audioId]?.slot
    const track = args.tracks.find((tr) => tr.slot === slot) ?? args.tracks[0]
    out.push(base(line, track?.name ?? "", takeName(u.cellId, u.audioId), u.undecodable ? opts.undecodableNote : NOT_EXPORTED.unreadable))
  }
  // AQU-2488 (fifth review, Nov 10): each line's own times in its source,
  // beside where it plays.
  const rowsWithCue = out.map((r) => {
    const cell = cellById.get(r.lineId)
    return { ...r, sourceStartSec: cell?.startTime ?? null, sourceEndSec: cell?.endTime ?? null }
  })
  return { rows: rowsWithCue, shared }
}

/**
 * AQU-2488 (fifth review, Nov 10): WHAT EVERY AUDIO EXPORT TELLS THE EXPORT
 * WINDOW beyond its files, one shape for By line, By character and By
 * chapter. (Optional where a stand-in result may leave it out.)
 */
export interface AsHeardReport {
  /** Recordings left out for want of a place, on every exported track, by
   *  why, as not-exported.csv says it: on a line with no time, or on a line
   *  that is not a section of the file's recording. */
  untimed: number
  notASection?: number
  /** Damaged samples written as silence, in every file (each file's rows
   *  say how many). */
  silencedSamples?: number
  /** How far each file of one voice that would have passed full scale was
   *  turned down, in dB. */
  turnedDown?: number[]
}

export function reportOf(exported: AsHeardExport): Required<AsHeardReport> {
  const unplaced = (why: string) => exported.rows.filter((r) => r.file === "" && r.note === why).length
  return {
    untimed: unplaced(NOT_EXPORTED.noTime), notASection: unplaced(NOT_EXPORTED.notASection),
    silencedSamples: exported.silencedSamples, turnedDown: exported.turnedDown,
  }
}

/** The lists of an export, as the writers handed them back. */
export type AsHeardLists = Pick<AsHeardExport, "rows"> & Partial<Pick<AsHeardExport, "sharedRows" | "layout">>

/** The list as an entry of its own, beside the audio. */
export function manifestEntry(exported: AsHeardLists): AsHeardEntry {
  return { name: MANIFEST_NAME, data: new Blob([manifestCsv(exported.rows, exported.layout)], { type: "text/csv" }) }
}

/** AQU-2488 (review, Nov 9): the lists beside the audio — manifest.csv, and
 *  not-exported.csv when a recorded line has no file; AQU-2488 (second
 *  review, Nov 9): and shared-lines.csv when a file holds lines voiced
 *  together (Clips). */
export function listEntries(exported: AsHeardLists): AsHeardEntry[] {
  const shared = exported.sharedRows ?? []
  return [
    manifestEntry(exported),
    ...(hasNotExported(exported.rows)
      ? [{ name: NOT_EXPORTED_NAME, data: new Blob([notExportedCsv(exported.rows)], { type: "text/csv" }) }]
      : []),
    ...(shared.length > 0 ? [{ name: SHARED_LINES_NAME, data: new Blob([sharedLinesCsv(shared)], { type: "text/csv" }) }] : []),
  ]
}

/** The export's files and its lists, as one stored zip. */
export function bundleAsHeard(
  exported: Pick<AsHeardExport, "entries"> & AsHeardLists,
  opts?: { signal?: AbortSignal; onProgress?: (doneBytes: number, totalBytes: number) => void },
): Promise<Blob> {
  return zipStore([...exported.entries, ...listEntries(exported)], opts).catch((err: unknown) => {
    throw inPlainWords(err)
  })
}
