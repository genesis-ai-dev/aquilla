/**
 * The timebase correction, made when a file is linked with a reference.
 * (Sam, Dec 11: "re-implement the old correction with linking".)
 *
 * The Chosen's audio-cue VTTs are authored at 24 fps against 23.976 films, so
 * their times run 0.1% early (about 0.9 s by fifteen minutes). "Import an
 * audio VTT" corrected that at import against the subtitles already there
 * (`planTimebaseCorrection`, `scaleCueTimes`, and the record at
 * `meta.aquillaImport.audioVtt.timebase`). Since Dec 8 a Dub is imported on
 * its own, with nothing to compare against, so the same check now runs when
 * the file is linked with its reference — the reference's times are the ones
 * to match, as the subtitles' were at import.
 *
 * Only a "correct" verdict moves anything; "aligned" and "unmeasurable" leave
 * the file alone. A file that already records a correction is never
 * corrected again, and a corrected file measures as aligned anyway.
 *
 * Every line's start and end move together in ONE history step. Each move is
 * an ordinary `cell.retime`, so what hangs on a line (its takes, their cuts)
 * stays on it exactly as it does when a line's time is dragged.
 */
import { applyTimebaseScale, planTimebaseCorrection, type TimebaseVerdict } from "@/lib/import/timebase"
import { recordStep, type StepHandler, type StepOutcome } from "@/lib/history/history"
import { pairingWords } from "./cue-links"

/** The step kind: every line of one file moved onto its reference's timebase. */
export const LINES_TIMEBASE_STEP = "lines.timebase"

/** The record a corrected file carries, as "Import an audio VTT" wrote it. */
export interface RecordedTimebase { fromFps?: string; toFps?: string; scale: number }

/** A line as the check reads it. Times in seconds. */
export interface TimebaseLine {
  id: string
  startTime?: number | null
  endTime?: number | null
  original?: string
  medium?: string | null
  transcription?: string | null
}

export interface LineTiming { startMs: number; endMs: number }
export interface LineMove { cellId: string; before: LineTiming; after: LineTiming }

export type CorrectVerdict = Extract<TimebaseVerdict, { kind: "correct" }>

export interface LinkTimebasePlan {
  verdict: CorrectVerdict
  /** What the file records once corrected. */
  timebase: RecordedTimebase
  /** Every timed line, before and after (ms). */
  moves: LineMove[]
}

export interface LinesTimebaseData {
  fileId: string
  /** The record before the correction (null: none) and after it. */
  before: RecordedTimebase | null
  after: RecordedTimebase
  moves: LineMove[]
}

const timed = (l: TimebaseLine): l is TimebaseLine & { startTime: number; endTime: number } =>
  typeof l.startTime === "number" && typeof l.endTime === "number" &&
  Number.isFinite(l.startTime) && Number.isFinite(l.endTime) && l.endTime >= l.startTime

const toMs = (sec: number) => Math.round(sec * 1000)

/** The words the check matches on: the pairing's own. */
const wordsOf = (l: TimebaseLine) =>
  pairingWords({ original: l.original, medium: l.medium ?? undefined, transcription: l.transcription ?? undefined })

/**
 * What linking `lines` with `referenceLines` should do to `lines`' times: a
 * plan when they run at another speed, null otherwise (already recorded,
 * aligned, or not measurable). Pure.
 */
export function planLinkTimebase({
  lines,
  referenceLines,
  recorded,
}: {
  lines: readonly TimebaseLine[]
  referenceLines: readonly TimebaseLine[]
  /** The correction the file already records, if any. */
  recorded: RecordedTimebase | null | undefined
}): LinkTimebasePlan | null {
  if (recorded) return null
  // A line of an imported recording or film keeps its source cut; its
  // visible span is a separate subtitle span (applyRetimeSubtitle). Such a
  // file is not what this corrects, so it is left alone.
  if (lines.some((l) => l.medium === "media")) return null
  const mine = lines.filter(timed)
  const theirs = referenceLines.filter(timed)
  if (mine.length === 0 || theirs.length === 0) return null
  const verdict = planTimebaseCorrection({
    cueTimes: mine.flatMap((l) => [l.startTime, l.endTime]),
    referenceTimes: theirs.flatMap((l) => [l.startTime, l.endTime]),
    lastCueSec: mine.reduce((m, l) => Math.max(m, l.endTime), 0),
    cueLines: mine.map((l) => ({ startTime: l.startTime, original: wordsOf(l) })),
    referenceLines: theirs.map((l) => ({ startTime: l.startTime, original: wordsOf(l) })),
  })
  if (verdict.kind !== "correct") return null
  const moves: LineMove[] = []
  for (const l of mine) {
    const before = { startMs: toMs(l.startTime), endMs: toMs(l.endTime) }
    const after = {
      startMs: toMs(applyTimebaseScale(l.startTime, verdict.scale)),
      endMs: toMs(applyTimebaseScale(l.endTime, verdict.scale)),
    }
    if (after.startMs !== before.startMs || after.endMs !== before.endMs) moves.push({ cellId: l.id, before, after })
  }
  if (moves.length === 0) return null
  return {
    verdict,
    // As the import recorded it: the rates only when they are known.
    timebase: {
      ...(verdict.cue.fps > 0 ? { fromFps: verdict.cue.label } : {}),
      ...(verdict.reference.fps > 0 ? { toFps: verdict.reference.label } : {}),
      scale: verdict.scale,
    },
    moves,
  }
}

/** What correcting and undoing need from the app. */
export interface TimebaseStepContext {
  /** Whether this person may move line times now (role, and the timing lock). */
  mayMoveTimes(): boolean
  /** A line's own start and end (ms), or null when it is gone or untimed. */
  readTiming(cellId: string): LineTiming | null
  /** Move these lines, as ordinary line retimes. Resolves the lines the
   *  server refused (empty when all landed or are still queued offline), or
   *  null when nothing could be sent at all. */
  retime(fileId: string, moves: ReadonlyArray<{ cellId: string } & LineTiming>): Promise<ReadonlySet<string> | null>
  /** Record (or, with null, remove) the file's correction. */
  writeTimebase(fileId: string, timebase: RecordedTimebase | null): Promise<void>
}

const same = (a: LineTiming | null, b: LineTiming) => a != null && a.startMs === b.startMs && a.endMs === b.endMs

/** What a correction on linking did. */
export interface LinkTimebaseOutcome {
  plan: LinkTimebasePlan
  /** The lines that moved, with the times they now hold (all of `plan.moves`
   *  unless some were refused). Pairing after the correction reads these. */
  landed: LineMove[]
  /** Every line moved and the correction is recorded (the notice says so). */
  complete: boolean
}

/**
 * Correct a file's line times on linking, when the check says so, as one
 * history step. Resolves what it carried out, or null when it moved nothing
 * (no permission, nothing to correct, or every retime was refused).
 */
export async function correctTimebaseOnLink(
  args: {
    fileId: string
    fileName?: string | null
    lines: readonly TimebaseLine[]
    referenceLines: readonly TimebaseLine[]
    recorded: RecordedTimebase | null | undefined
  },
  ctx: TimebaseStepContext,
): Promise<LinkTimebaseOutcome | null> {
  if (!ctx.mayMoveTimes()) return null
  const plan = planLinkTimebase(args)
  if (!plan) return null
  const refused = await ctx.retime(args.fileId, plan.moves.map((m) => ({ cellId: m.cellId, ...m.after })))
  if (refused == null) return null
  // The lines that did move are one step whatever happened to the rest, so
  // Undo always reaches them. Recorded first, so a failed record below
  // cannot strand them.
  const landed = plan.moves.filter((m) => !refused.has(m.cellId))
  if (landed.length === 0) return null
  recordStep<LinesTimebaseData>({
    kind: LINES_TIMEBASE_STEP,
    data: { fileId: args.fileId, before: args.recorded ?? null, after: plan.timebase, moves: landed },
    labelKey: "editor.history.stepTimebase",
    fileId: args.fileId,
    fileName: args.fileName ?? null,
    lane: null,
  })
  // Recorded even when part was refused: the lines that moved are on the
  // reference's timebase now, and a later link measuring again would scale
  // them a second time. (Undo of the step clears it once every line is back.)
  try {
    await ctx.writeTimebase(args.fileId, plan.timebase)
  } catch (e) {
    console.warn("[timebase] the correction's record was not saved", e)
  }
  return { plan, landed, complete: landed.length === plan.moves.length }
}

/**
 * `lines` with the times a correction just wrote (ms → seconds), so the
 * pairing that follows linking compares on corrected times without waiting
 * for a re-read of the file. Lines not moved are returned as they are.
 */
export function withLandedTimes<T extends { id: string; startTime?: number | null; endTime?: number | null }>(
  lines: readonly T[],
  landed: readonly LineMove[],
): T[] {
  if (landed.length === 0) return [...lines]
  const at = new Map(landed.map((m) => [m.cellId, m.after]))
  return lines.map((l) => {
    const t = at.get(l.id)
    return t ? { ...l, startTime: t.startMs / 1000, endTime: t.endMs / 1000 } : l
  })
}

/**
 * Undo and redo for the step. Each line moves back only while it still holds
 * the time this step left; one moved since keeps its new time. The record
 * follows whenever any line moved.
 */
export function timebaseStepHandlers(ctx: TimebaseStepContext): Record<string, StepHandler<never>> {
  const flip = async (d: LinesTimebaseData, which: "undo" | "redo"): Promise<StepOutcome> => {
    if (!ctx.mayMoveTimes()) return { kind: "skipped", reason: "notAllowed" }
    const writes: Array<{ cellId: string } & LineTiming> = []
    let gone = 0
    for (const m of d.moves) {
      const from = which === "undo" ? m.after : m.before
      const to = which === "undo" ? m.before : m.after
      const now = ctx.readTiming(m.cellId)
      if (now == null) gone += 1
      else if (same(now, from)) writes.push({ cellId: m.cellId, ...to })
    }
    if (writes.length === 0) return { kind: "skipped", reason: gone === d.moves.length ? "gone" : "changed" }
    const refused = await ctx.retime(d.fileId, writes)
    if (refused == null || refused.size >= writes.length) return { kind: "failed", error: new Error("retime refused") }
    const moved = writes.length - refused.size
    // The record says the lines are corrected while any of them still is:
    // Undo removes it only once every line is back (else a later link would
    // scale the ones left a second time); Redo writes it whenever one moves.
    if (which === "redo" || moved === d.moves.length) await ctx.writeTimebase(d.fileId, which === "undo" ? d.before : d.after)
    return moved < d.moves.length
      ? { kind: "done", partial: { skipped: d.moves.length - moved } }
      : { kind: "done" }
  }
  return {
    [LINES_TIMEBASE_STEP]: {
      undo: (d: LinesTimebaseData) => flip(d, "undo"),
      redo: (d: LinesTimebaseData) => flip(d, "redo"),
    } as StepHandler<never>,
  }
}

/**
 * The notice after a correction, without frame-rate talk (Sam, Aug 21): which
 * way the lines drifted and how far off the last ones would have been. A
 * drift early means the file's times ran fast; late, slow.
 */
export function timebaseNotice(verdict: Pick<CorrectVerdict, "driftAtEndSec">): {
  key: "editor.references.timebaseRanFast" | "editor.references.timebaseRanSlow"
  seconds: string
} {
  return {
    key: verdict.driftAtEndSec > 0 ? "editor.references.timebaseRanFast" : "editor.references.timebaseRanSlow",
    seconds: Math.abs(verdict.driftAtEndSec).toFixed(1),
  }
}
