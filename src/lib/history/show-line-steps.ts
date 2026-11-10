/**
 * AQU-2503 (Sam, Nov 9): bringing a hidden line back with a choice that writes
 * something besides the Show — "Bring it back without room" (a room, or the
 * next line's takes' places), "Give it its old time back" or "Fit it into the
 * space that's left" (lines' times) — is ONE Undo step. "Make room for it"
 * writes nothing else, and stays today's plain show step.
 *
 * Recorded with the Show first and the writes after it, so Undo puts the
 * writes back, newest first, and then hides the line again; Redo shows it and
 * writes them again. Each part is an ordinary step (`row.hidden`,
 * `line.room`, `take.place`, `row.retime`) with its usual "changed since?"
 * guard, so a part someone has changed since is left alone.
 *
 * WRITTEN BEFORE THE SHOW (Part 3: someone else shows a line with a choice):
 * every write is started — painted on screen and queued — before the Show is,
 * so the outbox sends them ahead of it, in the same flush, and another device
 * never draws the line back with no room arranged for it. Nothing is waited
 * for inside the group: its steps are all recorded at once, so no other
 * action's step can join it.
 *
 * Undo of Hide never opens the window (DECISIONS 7): the row step handler
 * shows the line directly.
 */
import { recordStep, withGroup } from "./history"
import type { LineRoomStepData } from "./line-room-steps"
import type { RowHiddenData, RowRetimeData } from "./row-steps"
import type { StoredTakePlace, TakePlaceData } from "./take-steps"
import type { LineRoomChange } from "@/lib/timeline/line-room"
import type { ShowLineWrites } from "@/lib/timeline/show-line"

export interface ShowLineWriter {
  /** A line's stored room now, in ms (null: none); undefined when it is gone. */
  readRoom(cellId: string): number | null | undefined
  /** How a line's span is retimed: a text line's own times, a media line's subtitle span. */
  rowMode(cellId: string): "text" | "media"
  applyRooms(rooms: readonly LineRoomChange[]): Promise<void>
  applyPlace(cellId: string, audioId: string, place: StoredTakePlace): Promise<void>
  applyRetime(cellId: string, startSec: number, endSec: number): Promise<unknown>
  /** Show the line. Resolves false when the server refused it. */
  show(cellId: string): Promise<boolean>
}

/** Whether a choice writes anything besides the Show. */
export function showWritesAnything(w: ShowLineWrites): boolean {
  return w.rooms.length > 0 || w.places.length > 0 || w.retimes.length > 0
}

const ms = (sec: number) => Math.round(sec * 1000)

export async function showLineWithWrites(
  w: ShowLineWriter,
  args: { cellId: string; writes: ShowLineWrites; fileId: string | null; fileName?: string | null },
): Promise<boolean> {
  const { cellId, writes, fileId } = args
  const fileName = args.fileName ?? null
  const label = { labelKey: "editor.history.stepShowRow", fileId, fileName }
  const { done } = await withGroup(label, async () => {
    let settleShow: (ok: boolean) => void = () => {}
    const showDone = new Promise<boolean>((resolve) => { settleShow = resolve })
    recordStep<RowHiddenData>(
      { kind: "row.hidden", data: { cellId, hidden: false }, labelKey: "editor.history.stepShowRow", fileId, fileName },
      undefined,
      { pending: showDone },
    )
    const started: Promise<unknown>[] = []
    if (writes.rooms.length > 0) {
      recordStep<LineRoomStepData>({
        kind: "line.room",
        data: { rooms: writes.rooms.map((r) => ({ cellId: r.cellId, before: w.readRoom(r.cellId) ?? null, after: r.roomMs })) },
        labelKey: "editor.history.stepLineRoom",
        fileId,
        fileName,
      })
      started.push(w.applyRooms(writes.rooms))
    }
    for (const p of writes.places) {
      recordStep<TakePlaceData>({
        kind: "take.place",
        data: {
          cellId: p.cellId,
          audioId: p.audioId,
          before: p.before.targetOffsetMs,
          after: p.after.targetOffsetMs,
          recordingsBefore: p.before.recordingsOffsetMs,
          recordingsAfter: p.after.recordingsOffsetMs,
        },
        labelKey: "editor.history.stepMove",
        fileId,
        fileName,
      })
      started.push(w.applyPlace(p.cellId, p.audioId, p.after))
    }
    for (const r of writes.retimes) {
      recordStep<RowRetimeData>({
        kind: "row.retime",
        data: {
          cellId: r.cellId,
          mode: w.rowMode(r.cellId),
          before: { startMs: ms(r.before.start), endMs: ms(r.before.end) },
          after: { startMs: ms(r.after.start), endMs: ms(r.after.end) },
        },
        labelKey: "editor.history.stepRetimeRow",
        fileId,
        fileName,
      })
      started.push(w.applyRetime(r.cellId, r.after.start, r.after.end))
    }
    // The Show last of all, so it is queued after what makes room for it.
    const showing = w.show(cellId).catch(() => false)
    void showing.then(settleShow)
    // Handed out unwaited: the group closes with its steps, and the writes
    // finish after it.
    return { done: Promise.all([...started, showing]).then(() => showing) }
  }, { alwaysGroup: true })
  return done
}
