/**
 * AQU-2503 (Sam, Nov 9): bringing a hidden line back with a choice that writes
 * something besides the Show — "Bring it back without room" (a room, or the
 * next line's takes' places), "Give it its old time back" or "Fit it into the
 * space that's left" (lines' times) — is ONE Undo step, `row.showWith`.
 * "Make room for it" writes nothing else, and stays the plain `row.hidden`
 * show step.
 *
 * ALL OR NOTHING (review, Nov 10, finding 6). Undo checks every part before it
 * writes anything: the line is still shown and every room, place and time is
 * still as the Show left it. If anything was changed since — someone nudged
 * the next line's take — the whole step is left alone (the usual "changed
 * since" skip), never half of it: undoing the rest would hide the line again
 * with the next line still pulled back over it, now over the line before.
 * Undo puts the writes back, then hides the line again (with DECISIONS 9's
 * reset, through the same hide everything else uses); Redo shows it, puts
 * back what that reset moved, and writes again.
 *
 * WRITTEN BEFORE THE SHOW (Part 3: someone else shows a line with a choice):
 * every write is started — painted on screen and queued — before the Show is,
 * so the outbox sends them ahead of it, in the same flush, and another device
 * never draws the line back with no room arranged for it.
 *
 * A REFUSED SHOW OR HIDE CHANGES NOTHING AROUND THE LINE (review, Nov 10,
 * finding 9; second review, finding 4), whichever path asked for it: the
 * first Show, a Redo, an Undo of a Hide or of a Show. If the server refuses
 * it (the person's role changed, the source was locked), what was written
 * with it is put back — or the next line would be left pulled over the line
 * before it, saved, for good — and the step is skipped. One place does that
 * for every path, `changeWithWrites`, which the workspace's one hide runs
 * every change through.
 *
 * Undo of Hide never opens the window (DECISIONS 7): the row step handler
 * shows the line directly.
 */
import { recordStep, type StepHandler, type StepOutcome } from "./history"
import type { RowTiming } from "./row-steps"
import type { StoredTakePlace, TakePlaceData } from "./take-steps"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { LineRoomChange } from "@/lib/timeline/line-room"
import type { ShowLineWrites, ShowTakeMove } from "@/lib/timeline/show-line"

const DONE: StepOutcome = { kind: "done" }
const GONE: StepOutcome = { kind: "skipped", reason: "gone" }
const CHANGED: StepOutcome = { kind: "skipped", reason: "changed" }
const REFUSED: StepOutcome = { kind: "skipped", reason: "notAllowed" }

/**
 * What is written with a Show or a Hide: a Hide's reset of the next line
 * (DECISIONS 9), a Show's choice, the places an Undo or Redo puts back.
 * `write` is started before the change, so it is queued ahead of it (absent:
 * the caller wrote it already); `putBack` undoes it.
 */
export interface WrittenWith {
  write?(): Promise<unknown>
  putBack(): Promise<unknown>
}

/**
 * A Show or a Hide with what is written with it: the writes first, then the
 * change; if the change is refused, every write is put back once it has
 * landed. A refused Show or Hide changes nothing around the line.
 */
export async function changeWithWrites(
  change: () => Promise<boolean>,
  writes: readonly (WrittenWith | undefined)[],
): Promise<boolean> {
  const all = writes.filter((w): w is WrittenWith => w != null)
  const writing = Promise.all(all.map((w) => w.write?.()))
  const ok = await change().catch(() => false)
  await writing.catch(() => undefined)
  if (!ok) await Promise.all(all.map((w) => w.putBack())).catch(() => undefined)
  return ok
}

/** One `row.showWith` step: the Show and everything written with it. */
export interface ShowStepData {
  cellId: string
  rooms: { cellId: string; before: number | null; after: number | null }[]
  places: TakePlaceData[]
  retimes: { cellId: string; mode: "text" | "media"; before: RowTiming; after: RowTiming }[]
  /** The next line's places the Hide of an Undo put back on its own start
   *  (DECISIONS 9); Redo puts them where they were. */
  heals?: TakePlaceData[]
}

export interface ShowLineStepContext {
  /** Whether the line is hidden now; null when it is gone. */
  readHidden(cellId: string): boolean | null
  /** A line's span as Undo compares it (ms); null when gone or untimed. */
  readTiming(cellId: string): RowTiming | null
  /** A line's stored room now, in ms (null: none); undefined when it is gone. */
  readRoom(cellId: string): number | null | undefined
  readTake(cellId: string, audioId: string): CodexCellAttachment | null
  /** How a line's span is retimed: a text line's own times, a media line's subtitle span. */
  rowMode(cellId: string): "text" | "media"
  applyRooms(rooms: readonly LineRoomChange[]): Promise<void>
  applyPlace(cellId: string, audioId: string, place: StoredTakePlace): Promise<void>
  applyRetime(cellId: string, startSec: number, endSec: number): Promise<unknown>
  /**
   * Show or hide the line, through the workspace's one hide — which puts the
   * next line back on its own start when it came in over this one
   * (DECISIONS 9) — with `writtenWith` (`changeWithWrites`: put back if it is
   * refused). Resolves whether it took, and the places that reset moved.
   */
  setHidden(cellId: string, hidden: boolean, writtenWith?: WrittenWith): Promise<{ ok: boolean; heals: TakePlaceData[] }>
  /** Tell the person the line could not be shown, and nothing around it changed. */
  refused?(): void
}

/** Whether a choice writes anything besides the Show. */
export function showWritesAnything(w: ShowLineWrites): boolean {
  return w.rooms.length > 0 || w.places.length > 0 || w.retimes.length > 0
}

const ms = (sec: number) => Math.round(sec * 1000)

/** A planner's move as a history step's place change. */
export function placeChangeOf(m: ShowTakeMove): TakePlaceData {
  return {
    cellId: m.cellId,
    audioId: m.audioId,
    before: m.before.targetOffsetMs,
    after: m.after.targetOffsetMs,
    recordingsBefore: m.before.recordingsOffsetMs,
    recordingsAfter: m.after.recordingsOffsetMs,
  }
}

const placeOf = (p: TakePlaceData, side: "before" | "after"): StoredTakePlace => ({
  targetOffsetMs: (side === "before" ? p.before : p.after) ?? null,
  recordingsOffsetMs: (side === "before" ? p.recordingsBefore : p.recordingsAfter) ?? null,
})

function placeIsAt(ctx: Pick<ShowLineStepContext, "readTake">, p: TakePlaceData, side: "before" | "after"): boolean {
  const att = ctx.readTake(p.cellId, p.audioId)
  const want = placeOf(p, side)
  return att != null &&
    (att.targetOffsetMs ?? null) === want.targetOffsetMs &&
    (att.recordingsOffsetMs ?? null) === want.recordingsOffsetMs
}

/** Every part of the step is as `side` has it, now — a place the Undo's own
 *  reset moved (`d.heals`) counts as where the reset put it. */
function partsAt(ctx: ShowLineStepContext, d: ShowStepData, side: "before" | "after"): boolean {
  const healed = (p: TakePlaceData) =>
    (d.heals ?? []).some((h) => h.cellId === p.cellId && h.audioId === p.audioId && placeIsAt(ctx, h, "after"))
  return d.rooms.every((r) => ctx.readRoom(r.cellId) === r[side]) &&
    d.places.every((p) => placeIsAt(ctx, p, side) || (side === "before" && healed(p))) &&
    d.retimes.every((r) => {
      const now = ctx.readTiming(r.cellId)
      return now != null && now.startMs === r[side].startMs && now.endMs === r[side].endMs
    })
}

/** Write every part as `side` has it: all started at once, painted first. */
function writeParts(ctx: ShowLineStepContext, d: ShowStepData, side: "before" | "after"): Promise<unknown> {
  const started: Promise<unknown>[] = []
  if (d.rooms.length > 0) started.push(ctx.applyRooms(d.rooms.map((r) => ({ cellId: r.cellId, roomMs: r[side] }))))
  for (const p of d.places) started.push(ctx.applyPlace(p.cellId, p.audioId, placeOf(p, side)))
  for (const r of d.retimes) started.push(ctx.applyRetime(r.cellId, r[side].startMs / 1000, r[side].endMs / 1000))
  return Promise.all(started)
}

/** Put back places a Hide's reset moved — each only while still where it put it. */
export async function putBackPlaces(
  ctx: Pick<ShowLineStepContext, "readTake" | "applyPlace">,
  heals: readonly TakePlaceData[] | undefined,
): Promise<void> {
  await Promise.all((heals ?? []).filter((h) => placeIsAt(ctx, h, "after")).map((h) => ctx.applyPlace(h.cellId, h.audioId, placeOf(h, "before"))))
}

const reversed = (p: TakePlaceData): TakePlaceData => ({
  ...p,
  before: p.after,
  after: p.before,
  recordingsBefore: p.recordingsAfter,
  recordingsAfter: p.recordingsBefore,
})

/** A Show putting back places its line's Hide reset moved (`putBackPlaces`),
 *  as written with the Show: if it is refused, the ones it moved go back
 *  where the reset put them. */
export function placesPutBack(
  ctx: Pick<ShowLineStepContext, "readTake" | "applyPlace">,
  heals: readonly TakePlaceData[] | undefined,
): WrittenWith | undefined {
  if (!heals?.length) return undefined
  let moved: TakePlaceData[] = []
  return {
    write: () => {
      moved = heals.filter((h) => placeIsAt(ctx, h, "after"))
      return putBackPlaces(ctx, moved)
    },
    putBack: () => putBackPlaces(ctx, moved.map(reversed)),
  }
}

export async function showLineWithWrites(
  ctx: ShowLineStepContext,
  args: { cellId: string; writes: ShowLineWrites; fileId: string | null; fileName?: string | null },
): Promise<boolean> {
  const { cellId, writes, fileId } = args
  const d: ShowStepData = {
    cellId,
    rooms: writes.rooms.map((r) => ({ cellId: r.cellId, before: ctx.readRoom(r.cellId) ?? null, after: r.roomMs })),
    places: writes.places.map(placeChangeOf),
    retimes: writes.retimes.map((r) => ({
      cellId: r.cellId,
      mode: ctx.rowMode(r.cellId),
      before: { startMs: ms(r.before.start), endMs: ms(r.before.end) },
      after: { startMs: ms(r.after.start), endMs: ms(r.after.end) },
    })),
  }
  let settle: (ok: boolean) => void = () => {}
  const done = new Promise<boolean>((resolve) => { settle = resolve })
  recordStep<ShowStepData>(
    { kind: "row.showWith", data: d, labelKey: "editor.history.stepShowRow", fileId, fileName: args.fileName ?? null },
    undefined,
    { pending: done },
  )
  // The writes first, then the Show, so they are queued ahead of it; refused,
  // the line stays hidden and nothing stays arranged for it (finding 9).
  const ok = await ctx.setHidden(cellId, false, {
    write: () => writeParts(ctx, d, "after"),
    putBack: () => writeParts(ctx, d, "before"),
  }).then((r) => r.ok, () => false)
  if (!ok) ctx.refused?.()
  settle(ok)
  return ok
}

export function showLineStepHandlers(ctx: ShowLineStepContext): Record<string, StepHandler<never>> {
  return {
    "row.showWith": {
      async undo(d: ShowStepData) {
        const hidden = ctx.readHidden(d.cellId)
        if (hidden == null) return GONE
        if (hidden || !partsAt(ctx, d, "after")) return CHANGED
        // Written before the hide, which plans its reset from where they are.
        await writeParts(ctx, d, "before")
        const hid = await ctx.setHidden(d.cellId, true, { putBack: () => writeParts(ctx, d, "after") })
        if (!hid.ok) return REFUSED
        d.heals = hid.heals.length > 0 ? hid.heals : undefined
        return DONE
      },
      async redo(d: ShowStepData) {
        const hidden = ctx.readHidden(d.cellId)
        if (hidden == null) return GONE
        if (!hidden || !partsAt(ctx, d, "before")) return CHANGED
        const back = placesPutBack(ctx, d.heals)
        const shown = await ctx.setHidden(d.cellId, false, {
          write: () => Promise.all([back?.write?.(), writeParts(ctx, d, "after")]),
          putBack: async () => {
            await writeParts(ctx, d, "before")
            await back?.putBack()
          },
        })
        if (!shown.ok) return REFUSED
        d.heals = undefined
        return DONE
      },
    } as StepHandler<never>,
  }
}
