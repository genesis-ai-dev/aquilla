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
import type { AudioCodecs } from "@/lib/export/audio-format/m4a-writer"
import { checkExportFormat, exportFormatOf, type ExportFormat } from "./encode"
import { buildAsHeardList, splitAsHeardList, type AsHeardArgs, type AsHeardList } from "./list"
import { throwIfAborted, type AsHeardIo, type SkippedClip } from "./render"
import {
  MANIFEST_NAME, longestClosedUpStemSec, manifestCsv, writeClips, writeMix, writeStems,
  type AsHeardEntry, type AsHeardWritten, type ClipOptions, type StemOptions,
} from "./write"
import { zipStore } from "./zip-store"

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
}

export type AsHeardShape =
  | {
      shape: "mix"
      /** The file's name, without its extension. */
      name: string
      /** Split into one file per part (a file's chapters): each its own lines,
       *  each starting at 0:00. Absent: one file. */
      parts?: readonly { name: string; lineIds: ReadonlySet<string> }[]
    }
  | ({ shape: "stems" } & StemOptions)
  | ({ shape: "clips" } & ClipOptions)

export interface AsHeardExport extends AsHeardWritten {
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
 * taken off its line and reported.
 */
export async function measureTakes(
  args: Pick<AsHeardArgs, "cells" | "tracks" | "includeHiddenLines">,
  io: AsHeardIo,
): Promise<{ cells: CellData[]; unreadable: SkippedClip[] }> {
  const { unmeasured } = buildAsHeardList({ ...args, timing: "source" })
  if (unmeasured.length === 0) return { cells: [...args.cells], unreadable: [] }
  const byCell = new Map<string, string[]>()
  for (const u of unmeasured) byCell.set(u.cellId, [...(byCell.get(u.cellId) ?? []), u.audioId])
  const lengthByUrl = new Map<string, Promise<number | string>>()
  const measure = (cell: CellData, url: string): Promise<number | string> => {
    let length = lengthByUrl.get(url)
    if (!length) {
      length = (async () => {
        const parsed = parseFrontierAudioUrl(url)
        if (!parsed) return "unsupported audio URL (legacy clip)"
        try {
          const bytes = await io.fetchBytes({ projectId: io.projectId, fileId: cell.fileId, audioId: parsed.audioId, ext: parsed.ext })
          const pcm = bytes.length > 0 ? await io.decode(bytes) : null
          return pcm && pcm.length > 0 ? Math.max(1, Math.round((pcm.length / TARGET_RATE) * 1000)) : "empty audio clip"
        } catch (err) {
          return `audio failed: ${err instanceof Error ? err.message : String(err)}`
        }
      })()
      lengthByUrl.set(url, length)
    }
    return length
  }
  const unreadable: SkippedClip[] = []
  const cells: CellData[] = []
  for (const cell of args.cells) {
    const ids = byCell.get(cell.id)
    if (!ids) {
      cells.push(cell)
      continue
    }
    throwIfAborted(io.signal)
    const attachments = { ...cell.attachments }
    for (const audioId of ids) {
      const att = attachments[audioId]
      if (!att) continue
      const measured = await measure(cell, att.url)
      if (typeof measured === "number") attachments[audioId] = { ...att, durationMs: measured }
      else {
        attachments[audioId] = { ...att, isDeleted: true }
        unreadable.push({ cellId: cell.id, audioId, reason: measured })
      }
    }
    cells.push({ ...cell, attachments })
  }
  return { cells, unreadable }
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

/** Run one export. The files come back as entries; `bundleAsHeard` zips them. */
export async function exportAsHeard(job: AsHeardJob, shape: AsHeardShape): Promise<AsHeardExport> {
  const { io, format: asked, codecs, onProgress, originalName, ...listArgs } = job
  const format = exportFormatOf(asked)
  // A browser that cannot write the format is told so before anything is
  // fetched.
  await checkExportFormat(format, 0, { codecs })
  const measured = await measureTakes(listArgs, io)
  const args: AsHeardArgs = { ...listArgs, cells: measured.cells }
  const ctx = { io, format, codecs, tracks: job.tracks, originalName }

  // AQU-2488 (review, Nov 9): a Mix split at chapters is ONE mix of the whole
  // file, cut where each chapter starts (`splitAsHeardList`), so music or a
  // voice running across a chapter's end goes on in the next file. It used to
  // be one export per chapter, each blind to the others.
  // Lines in no part (chapter headings left out) are not in the mix at all.
  const inParts = shape.shape === "mix" && shape.parts ? new Set(shape.parts.flatMap((p) => [...p.lineIds])) : null
  const scoped = inParts && args.cells.some((c) => !inParts.has(c.id)) && !args.lineIds ? { ...args, lineIds: inParts } : args
  const whole = buildAsHeardList(scoped)
  const lists: AsHeardList[] =
    shape.shape === "mix" && shape.parts ? splitAsHeardList(whole, shape.parts.map((part) => part.lineIds)) : [whole]
  // …and an export too long for its format before any of it is written.
  await checkExportFormat(format, longestFileSec(lists, shape, job.tracks), { stamped: shape.shape === "clips", codecs })
  // Every recording once: a clip that crosses a cut is in both parts, whole,
  // and is one recording to count.
  const listed = whole.clips.length
  // A take that could not even be measured is still a recording the file
  // holds: counted, so "none could be read" is never told as "none found".
  const clips = listed + measured.unreadable.length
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
    entries: [], rows: [], skipped: [...measured.unreadable], withheld: 0, written: 0, totalSec: 0, peakPcmBytes: 0, peakStoredBytes: 0, lists, whole, clips,
  }
  const add = (written: AsHeardWritten): void => {
    out.entries.push(...written.entries)
    out.rows.push(...written.rows)
    out.skipped.push(...written.skipped)
    out.withheld += written.withheld
    out.written += written.written
    out.totalSec += written.totalSec
    out.peakPcmBytes = Math.max(out.peakPcmBytes, written.peakPcmBytes)
    out.peakStoredBytes = Math.max(out.peakStoredBytes, written.peakStoredBytes)
  }
  if (shape.shape === "mix") {
    for (const [i, list] of lists.entries()) {
      throwIfAborted(io.signal)
      // A part nothing is recorded in is not written as a file of silence.
      if (list.clips.length === 0) continue
      add(await writeMix(list, { ...ctx, name: shape.parts ? shape.parts[i].name : shape.name, onProgress: progressFor(list) }))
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
    add(await writeClips(lists[0], { ...ctx, ...shape, onProgress: progressFor(lists[0]) }))
  }
  return out
}

/** The list as an entry of its own, beside the audio. */
export function manifestEntry(exported: Pick<AsHeardExport, "rows">): AsHeardEntry {
  return { name: MANIFEST_NAME, data: new Blob([manifestCsv(exported.rows)], { type: "text/csv" }) }
}

/** The export's files and its list, as one stored zip. */
export function bundleAsHeard(
  exported: Pick<AsHeardExport, "entries" | "rows">,
  opts?: { signal?: AbortSignal; onProgress?: (doneBytes: number, totalBytes: number) => void },
): Promise<Blob> {
  return zipStore([...exported.entries, manifestEntry(exported)], opts)
}
