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
 * A SHOW OR A HIDE HAPPENS WHOLE OR CHANGES NOTHING AROUND THE LINE, decided
 * by its own refusal (third review, Nov 10), whichever path asked for it: the
 * first Show, a Redo, an Undo of a Hide or of a Show. If the server refuses
 * THAT change — now, or whenever its refusal arrives — what was written with
 * it is put back (or the next line would be left pulled over the line before
 * it, saved, for good), each part only where it still is as the write left
 * it, so a refusal never undoes a newer edit; and the step is skipped. A
 * refusal of some other change sent with it decides nothing about it. One
 * place does that for every path, `changeWithWrites`, which the workspace's
 * one hide runs every change through; that hide also tells the person, once,
 * and the skipped step says nothing more (`reported`). Refused after it was
 * taken for done, its step is taken off Undo and Redo then (fourth review,
 * finding 7), as a refusal at once leaves none.
 *
 * Undo of Hide never opens the window (DECISIONS 7): the row step handler
 * shows the line directly.
 */
import { dropStepOf, recordStep, type StepHandler, type StepOutcome } from "./history"
import type { RowTiming } from "./row-steps"
import type { StoredTakePlace, TakePlaceData } from "./take-steps"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import { InsufficientRoleError } from "@/lib/sync/events-emit"
import type { EventRefusal, OwnEventOutcome } from "@/lib/sync/settle-own-event"
import type { LineRoomChange } from "@/lib/timeline/line-room"
import type { ShowLineWrites, ShowTakeMove } from "@/lib/timeline/show-line"

const DONE: StepOutcome = { kind: "done" }
const GONE: StepOutcome = { kind: "skipped", reason: "gone" }
const CHANGED: StepOutcome = { kind: "skipped", reason: "changed" }
/** A Show or Hide the server refused: the change has said so itself. */
export const REFUSED: StepOutcome = { kind: "skipped", reason: "notAllowed", reported: true }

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
 * A Show or a Hide with what is written with it: the writes first, so they are
 * queued ahead of it, then the change. `change` is handed `refused`, to call
 * when the server refuses THIS change, now or whenever the refusal arrives
 * (it resolving false is a refusal too). Then `onRefused` runs — told whether
 * the change had already been taken for done (`late`) — and every write is
 * put back once it has landed, all once. Resolves whether the change stands
 * as far as is known now.
 */
export async function changeWithWrites(
  change: (refused: (forbidden: boolean) => Promise<void>) => Promise<boolean>,
  writes: readonly (WrittenWith | undefined)[],
  onRefused: (forbidden: boolean, late: boolean) => void = () => {},
): Promise<boolean> {
  const all = writes.filter((w): w is WrittenWith => w != null)
  const writing = Promise.all(all.map((w) => w.write?.())).catch(() => undefined)
  let putting: Promise<void> | null = null
  let answered = false
  const refused = (forbidden: boolean): Promise<void> => {
    putting ??= (async () => {
      onRefused(forbidden, answered)
      await writing
      await Promise.all(all.map((w) => w.putBack())).catch(() => undefined)
    })()
    return putting
  }
  const ok = await change(refused).catch(() => false)
  await writing
  if (!ok) await refused(false)
  // From here on a refusal is a late one: the change was taken for done.
  answered = true
  return ok && putting == null
}

/**
 * What a Show or a Hide needs from the workspace (`changeVisibility`).
 */
export interface VisibilityChange {
  /** Whether this person may show and hide lines here — the role check the
   *  menus offering Show and Hide make. */
  mayChange: boolean
  /** Paint the change on screen; null when there is no such line. */
  paint(): boolean | null
  /** Queue the change's event, resolving its id; throws when it is refused
   *  before it is queued (`InsufficientRoleError`), or cannot be queued. */
  emit(): Promise<string>
  /** What became of the event (lib/sync/settle-own-event `settleOwnEvent`):
   *  refused in this flush, or `refusedLater` whenever it is. */
  settle(eventId: string, refusedLater: (refusal: EventRefusal) => void): Promise<OwnEventOutcome>
  /** After a refusal: the line read again from the server — never over a
   *  newer edit — and the event (null: never queued) not raised a second
   *  time by the outbox's own banner. */
  readBack(eventId: string | null): void
  /** The one message a refusal gives: for want of the role, or otherwise. */
  sayRefused(forbidden: boolean): void
  /** The Undo step that made it (its data), taken off Undo and Redo if the
   *  change is refused after it was taken for done (fourth review, finding
   *  7). A refusal at once already leaves no step. */
  step?: object
}

/**
 * AQU-2503: SHOW OR HIDE A LINE, whatever path asked for it — the ⋯ menu, the
 * window, the lead's marker, Undo, Redo, the extension. It happens whole or
 * changes nothing, decided by ITS OWN refusal, never another change's in the
 * same send (third review, Nov 10, finding 4), now or whenever the refusal
 * arrives. Someone who may not make it never starts it: nothing is painted,
 * written or sent, and they are told. Refused: the line is read again from
 * the server, what was written with it is put back where it still is
 * (`changeWithWrites`), and the person is told once. Resolves whether it
 * stands as far as is known now.
 */
export async function changeVisibility(
  change: VisibilityChange,
  writes: readonly (WrittenWith | undefined)[],
): Promise<boolean> {
  if (!change.mayChange) {
    change.sayRefused(true)
    return false
  }
  if (change.paint() === null) return false
  let eventId: string | null = null
  return changeWithWrites(async (refused) => {
    try {
      eventId = await change.emit()
    } catch (err) {
      // Only the role floor is a refusal for want of the role (fourth review,
      // finding 8); the outbox failing to write is a plain failure.
      await refused(err instanceof InsufficientRoleError)
      return false
    }
    const outcome = await change.settle(eventId, (r) => void refused(r.status === 403))
    if (outcome.kind !== "refused") return true
    await refused(outcome.status === 403)
    return false
  }, writes, (forbidden, late) => {
    change.readBack(eventId)
    change.sayRefused(forbidden)
    if (late && change.step) dropStepOf(change.step)
  })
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
  /** Whether this person may show and hide lines here now (the role check
   *  `changeVisibility` makes). */
  mayChange(): boolean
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
   * refused), for the step `step` (`VisibilityChange.step`). Resolves whether
   * it took, and the places that reset moved.
   */
  setHidden(cellId: string, hidden: boolean, writtenWith?: WrittenWith, step?: object): Promise<{ ok: boolean; heals: TakePlaceData[] }>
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

type Side = "before" | "after"
const roomIsAt = (ctx: ShowLineStepContext, r: ShowStepData["rooms"][number], side: Side) => ctx.readRoom(r.cellId) === r[side]
function retimeIsAt(ctx: ShowLineStepContext, r: ShowStepData["retimes"][number], side: Side): boolean {
  const now = ctx.readTiming(r.cellId)
  return now != null && now.startMs === r[side].startMs && now.endMs === r[side].endMs
}

/** Every part of the step is as `side` has it, now — a place the Undo's own
 *  reset moved (`d.heals`) counts as where the reset put it. */
function partsAt(ctx: ShowLineStepContext, d: ShowStepData, side: Side): boolean {
  const healed = (p: TakePlaceData) =>
    (d.heals ?? []).some((h) => h.cellId === p.cellId && h.audioId === p.audioId && placeIsAt(ctx, h, "after"))
  return d.rooms.every((r) => roomIsAt(ctx, r, side)) &&
    d.places.every((p) => placeIsAt(ctx, p, side) || (side === "before" && healed(p))) &&
    d.retimes.every((r) => retimeIsAt(ctx, r, side))
}

/** Write every part as `to` has it: all started at once, painted first. A
 *  put-back (`from`) writes only the parts still as `from` has them, so it
 *  never undoes a newer edit (third review, Nov 10, finding 5). */
function writeParts(ctx: ShowLineStepContext, d: ShowStepData, to: Side, from?: Side): Promise<unknown> {
  const rooms = from ? d.rooms.filter((r) => roomIsAt(ctx, r, from)) : d.rooms
  const places = from ? d.places.filter((p) => placeIsAt(ctx, p, from)) : d.places
  const retimes = from ? d.retimes.filter((r) => retimeIsAt(ctx, r, from)) : d.retimes
  const started: Promise<unknown>[] = []
  if (rooms.length > 0) started.push(ctx.applyRooms(rooms.map((r) => ({ cellId: r.cellId, roomMs: r[to] }))))
  for (const p of places) started.push(ctx.applyPlace(p.cellId, p.audioId, placeOf(p, to)))
  for (const r of retimes) started.push(ctx.applyRetime(r.cellId, r[to].startMs / 1000, r[to].endMs / 1000))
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
    putBack: () => writeParts(ctx, d, "before", "after"),
  }, d).then((r) => r.ok, () => false)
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
        // The role before anything is written (fourth review, finding 3): the
        // writes below come before the hide, so someone who may no longer
        // hide lines is told so by the hide itself, and nothing has moved.
        if (!ctx.mayChange()) {
          await ctx.setHidden(d.cellId, true)
          return REFUSED
        }
        // Written before the hide, which plans its reset from where they are.
        await writeParts(ctx, d, "before")
        const hid = await ctx.setHidden(d.cellId, true, { putBack: () => writeParts(ctx, d, "after", "before") }, d)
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
            await writeParts(ctx, d, "before", "after")
            await back?.putBack()
          },
        }, d)
        if (!shown.ok) return REFUSED
        d.heals = undefined
        return DONE
      },
    } as StepHandler<never>,
  }
}
