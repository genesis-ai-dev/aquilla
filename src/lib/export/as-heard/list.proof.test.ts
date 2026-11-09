// AQU-2488 (Sam, Nov 9): THE PROOF. An export is what Play plays, so the list
// every export is written from is held here against playback itself.
//
// FOLLOWING THE SOURCE playback has no list: `planTargetOverlay` is asked on
// every tick, for every line and every track, "is a take due now?". This
// harness does what the film's ticker does (`tickExternalDubs`): it steps the
// file's clock from 0:00, asks the REAL planner at every step, keeps the pool
// of takes that are sounding the way the transport keeps it, and writes down
// every take the planner fires — which recording, at which second, from which
// point in it, to where. The list must say exactly that, and nothing else.
//
// FOLLOWING THE RECORDINGS playback has a layout (`playedProgramme`) and a
// schedule for the other tracks (`buildLayerSchedule`). The list is read off
// them; the second half steps the programme's clock and asks the transport's
// own position readers what sounds at each moment.
//
// Where Play itself is odd, a test at the bottom says what Play does and what
// the export does instead.

import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { overlayKey, overlayPieceKey, planTargetOverlay } from "@/lib/audio/play-queue"
import { buildLayerSchedule, layersDueAt } from "@/lib/audio/play-queue-layers"
import { targetChipGeom } from "@/lib/timeline/lane-timing"
import { playedProgramme, slotAtProgrammeSec } from "@/lib/timeline/programme"
import { isDefaultTrackSlot } from "@/lib/timeline/track-slots"
import { buildAsHeardList, type AsHeardClip, type AsHeardList, type AsHeardTrack } from "./list"
import {
  MAIN, MUSIC, VOICE2, bookLine, sectionLine, takeId, timedLine, withCutTake, withGeneratedVoice, withTake,
} from "./test-lines"

// ── The harness: Play, following the source ─────────────────────────────────

const STEP_SEC = 0.01

interface Fired {
  cellId: string
  slot: string
  audioId: string
  /** The tick it fired on. */
  atSec: number
  /** Where in the recording it joined, and where it stops (null: its end). */
  fromClipSec: number
  toClipSec: number | null
}

interface Sounding extends Fired {
  /** When it stops sounding, on the file's clock. */
  untilSec: number
}

/** Two pieces of one cut take whose sounds overlap: the transport lets the
 *  earlier one ring on when the later one fires (`piecesOverlap`). */
function piecesOverlap(cell: CellData, earlier: string, later: string): boolean {
  if (earlier === later) return false
  const a = cell.attachments?.[earlier]
  const b = cell.attachments?.[later]
  if (!a || !b) return false
  const root = (id: string, att: { pieceOf?: string | null }) => att.pieceOf ?? id
  if (root(earlier, a as { pieceOf?: string }) !== root(later, b as { pieceOf?: string })) return false
  const endSec = targetChipGeom(cell, a)?.end
  const startSec = targetChipGeom(cell, b)?.start
  return endSec != null && startSec != null && endSec - startSec > 0.01
}

/**
 * Play the file from 0:00 to `untilSec` the way a film (or the built-in
 * clock) drives it: one sweep of every line and every track per tick.
 */
function playFollowingSource(
  cells: CellData[],
  tracks: readonly AsHeardTrack[],
  untilSec: number,
  opts: { masterIsExternal?: boolean } = { masterIsExternal: true },
): { fired: Fired[]; soundingAt: (sec: number) => string[] } {
  const fired: Fired[] = []
  const history: Sounding[] = []
  let pool: Sounding[] = []
  const steps = Math.ceil(untilSec / STEP_SEC)
  for (let n = 0; n <= steps; n++) {
    const sec = Math.round(n * STEP_SEC * 1000) / 1000
    // A take that reached its end leaves the pool (one that ends exactly on
    // this tick is still in it: its player reports the end afterwards).
    pool = pool.filter((e) => e.untilSec > sec - 1e-9)
    const sounding = new Set(pool.flatMap((e) => [overlayKey(e.cellId, e.slot), overlayPieceKey(e.cellId, e.slot, e.audioId)]))
    for (let i = 0; i < cells.length; i++) {
      for (const track of tracks) {
        const plan = planTargetOverlay(cells, i, sounding, "advance", sec, { ...opts, slot: track.slot })
        if (plan.kind !== "fire") continue
        const cell = cells[i]
        // A fire replaces the same line's entry on the same track, unless the
        // two are pieces that were dragged over one another (`executeFire`).
        pool = pool.filter((e) => !(e.cellId === plan.cellId && e.slot === plan.slot && !piecesOverlap(cell, e.audioId, plan.audioId)))
        const durationMs = cell.attachments?.[plan.audioId]?.durationMs
        const endClipSec = plan.stopAtClipSec ?? (durationMs != null ? durationMs / 1000 : Infinity)
        const entry: Sounding = {
          cellId: plan.cellId, slot: plan.slot, audioId: plan.audioId, atSec: sec,
          fromClipSec: plan.startAtClipSec, toClipSec: plan.stopAtClipSec,
          untilSec: sec + (endClipSec - plan.startAtClipSec),
        }
        pool.push(entry)
        history.push(entry)
        fired.push(entry)
      }
    }
  }
  return {
    fired,
    soundingAt: (sec) => history.filter((e) => e.atSec <= sec && sec < e.untilSec).map((e) => `${e.cellId}/${e.slot}/${e.audioId}`).sort(),
  }
}

const clipKey = (c: Pick<AsHeardClip, "cellId" | "slot" | "audioId">) => `${c.cellId}/${c.slot}/${c.audioId}`

/** Hold a list against a play-through: the same recordings, at the same times. */
function expectListMatchesPlay(list: AsHeardList, play: ReturnType<typeof playFollowingSource>): void {
  const takes = list.clips.filter((c) => !c.original)
  // 1. Play fires exactly the recordings the list holds, each once.
  expect(play.fired.map(clipKey).sort()).toEqual(takes.map(clipKey).sort())
  for (const clip of takes) {
    const f = play.fired.find((x) => clipKey(x) === clipKey(clip))!
    const startOnFile = clip.startSec + list.originSec
    // 2. …on the first tick at or after the second the list says (a take that
    //    starts before 0:00 is joined partway in, at 0:00)…
    const dueSec = Math.max(0, startOnFile)
    expect(f.atSec).toBeGreaterThanOrEqual(dueSec - 1e-9)
    expect(f.atSec - dueSec).toBeLessThan(STEP_SEC + 1e-9)
    // 3. …from the point in the recording the list says it has reached by then…
    expect(f.fromClipSec).toBeCloseTo(clip.window.start + (f.atSec - startOnFile), 6)
    // 4. …and stops where the list's window ends (null: the recording's own end).
    if (f.toClipSec != null) expect(f.toClipSec).toBeCloseTo(clip.window.end, 6)
    else expect(clip.openEnd).toBe(true)
  }
  // 5. At every moment the same set sounds (sampled between ticks, away from
  //    the edges, where the tick's own granularity decides).
  const edges = takes.flatMap((c) => [c.startSec + list.originSec, c.endSec + list.originSec])
  for (let sec = STEP_SEC / 2; sec < list.totalSec + list.originSec + 1; sec += 0.05) {
    if (edges.some((e) => Math.abs(e - sec) <= STEP_SEC * 1.5)) continue
    const fromList = takes
      .filter((c) => c.startSec + list.originSec <= sec && sec < c.endSec + list.originSec)
      .map(clipKey)
      .sort()
    expect({ sec, sounding: play.soundingAt(sec) }).toEqual({ sec, sounding: fromList })
  }
}

function proveFollowingSource(cells: CellData[], tracks: readonly AsHeardTrack[], extra: Partial<Parameters<typeof buildAsHeardList>[0]> = {}): AsHeardList {
  const list = buildAsHeardList({ cells, timing: "source", tracks, ...extra })
  expect(list.unmeasured).toEqual([])
  expectListMatchesPlay(list, playFollowingSource(cells, tracks, list.totalSec + 2))
  return list
}

describe("the list against Play, following the source", () => {
  it("a take on its line, and an unrecorded line as silence", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 1500 }),
      timedLine("b", 2, 4),
      withTake(timedLine("c", 4, 6), { ms: 1800 }),
    ]
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["a", 0, 1.5], ["c", 4, 5.8]])
    // E6: the clock is fixed, so the unrecorded line is silence, in place.
    expect(list.lines.find((l) => l.cellId === "b")).toMatchObject({ state: "silent", startSec: 2, endSec: 4 })
    expect(list.totalSec).toBe(6)
  })

  it("a dragged take: later than its line, and leading its line", () => {
    const cells = [
      withTake(timedLine("a", 1, 3), { ms: 1000, offsetMs: 750 }),
      withTake(timedLine("b", 5, 7), { ms: 1000, offsetMs: -400 }),
    ]
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => c.startSec)).toEqual([1.75, 4.6])
  })

  it("a head-trimmed take: the clip stays put and the sound starts a trim later", () => {
    const cells = [withTake(timedLine("a", 2, 5), { ms: 3000, trimStartMs: 600, trimEndMs: 2500 })]
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips[0]).toMatchObject({ startSec: 2.6, endSec: 4.5, window: { start: 0.6, end: 2.5 }, openEnd: false })
  })

  it("a cut take: every piece, each at its own place, the gap between them silence", () => {
    // A 4 s take cut into 0–1.5 s and 2–4 s (review finding 3's take).
    const cells = [
      withCutTake(timedLine("a", 10, 14), 4000, [
        { trimStartMs: 0, trimEndMs: 1500 },
        { trimStartMs: 2000, trimEndMs: 4000 },
      ]),
    ]
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => [c.piece, c.startSec, c.endSec])).toEqual([[1, 10, 11.5], [2, 12, 14]])
  })

  it("a cut take with a piece dragged over the end of the one before it: both sound", () => {
    const cells = [
      withCutTake(timedLine("a", 10, 14), 4000, [
        { trimStartMs: 0, trimEndMs: 2000 },
        // Its clip start moved 0.8 s earlier: it sounds from 11.2 s, over the first.
        { trimStartMs: 2000, trimEndMs: 4000, offsetMs: -800 },
      ]),
    ]
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => [c.piece, c.startSec, c.endSec])).toEqual([[1, 10, 12], [2, 11.2, 13.2]])
  })

  it("an overlapping pair: a long take runs on under the next line's", () => {
    // Review finding 2's lines A and B, following the source: B comes in at
    // 2.5 s while A is still sounding, and Play plays both.
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 3000 }),
      withTake(timedLine("b", 2, 4), { ms: 3000, offsetMs: 500 }),
    ]
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["a", 0, 3], ["b", 2.5, 5.5]])
    expect(list.totalSec).toBe(5.5)
  })

  it("an added voice track: two takes on one line both sound", () => {
    const cells = [
      withTake(withTake(timedLine("a", 0, 3), { ms: 2000 }), { ms: 1200, slot: VOICE2.slot, offsetMs: 900 }),
      withTake(timedLine("b", 3, 6), { ms: 1000, slot: VOICE2.slot }),
    ]
    const list = proveFollowingSource(cells, [MAIN, VOICE2])
    expect(list.clips.map((c) => [c.cellId, c.trackId, c.startSec])).toEqual([
      ["a", MAIN.id, 0], ["a", VOICE2.id, 0.9], ["b", VOICE2.id, 3],
    ])
  })

  it("a layer: music that starts before its line and runs on over the lines after it", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 1500 }),
      withTake(withTake(timedLine("b", 2, 4), { ms: 1500 }), { ms: 9000, slot: MUSIC.slot, offsetMs: -500, trimStartMs: 200 }),
      timedLine("c", 4, 6),
      withTake(timedLine("d", 6, 8), { ms: 1000 }),
    ]
    const list = proveFollowingSource(cells, [MAIN, MUSIC])
    const music = list.clips.find((c) => c.trackId === MUSIC.id)!
    expect(music).toMatchObject({ startSec: 1.7, endSec: 10.5 })
    // The line nobody recorded has the music over it.
    expect(list.lines.find((l) => l.cellId === "c")?.state).toBe("plays")
    expect(list.totalSec).toBe(10.5)
  })

  it("a file with a film's clock: it starts at 0:00 and lasts as long as the film", () => {
    const cells = [
      withTake(timedLine("a", 12, 15), { ms: 2500 }),
      timedLine("b", 20, 22),
      withTake(timedLine("c", 30, 33), { ms: 2000, offsetMs: 250, trimStartMs: 100 }),
    ]
    const list = proveFollowingSource(cells, [MAIN], { clockLengthSec: 90 })
    expect(list.clips.map((c) => c.startSec)).toEqual([12, 30.35])
    expect(list.originSec).toBe(0)
    expect(list.totalSec).toBe(90)
  })

  it("an imported recording cut into lines, under a film: takes and a generated voice at their places", () => {
    const cells = [
      withTake(sectionLine("a", 0, 3), { ms: 2500 }),
      sectionLine("b", 3, 6),
      // Only a generated voice: Play plays the voice, never the original.
      withGeneratedVoice(sectionLine("c", 6, 9), 1800),
    ]
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => [c.cellId, c.generated, c.startSec])).toEqual([["a", false, 0], ["c", true, 6]])
    // E5: with the original ticked it plays on the line nobody recorded, and
    // only there.
    const withOriginal = buildAsHeardList({ cells, timing: "source", tracks: [MAIN], includeOriginal: true })
    expect(withOriginal.clips.filter((c) => c.original).map((c) => [c.cellId, c.startSec, c.window])).toEqual([
      ["b", 3, { start: 3, end: 6 }],
    ])
  })

  it("a hidden line's take never sounds", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 1500 }),
      withTake(timedLine("b", 2, 4, { hidden: true } as Partial<CellData>), { ms: 1500 }),
    ]
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => c.cellId)).toEqual(["a"])
    expect(list.lines.find((l) => l.cellId === "b")?.state).toBe("hidden")
  })

  it("everything at once", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 3000 }),
      withTake(timedLine("b", 2, 4), { ms: 3000, offsetMs: 500, trimStartMs: 300 }),
      timedLine("c", 4, 6),
      withTake(
        withCutTake(timedLine("d", 6, 10), 4000, [
          { trimStartMs: 0, trimEndMs: 1500 },
          { trimStartMs: 2000, trimEndMs: 4000, offsetMs: 300 },
        ]),
        { ms: 1500, slot: VOICE2.slot, offsetMs: 1000 },
      ),
      withTake(timedLine("e", 10, 12), { ms: 20000, slot: MUSIC.slot, trimEndMs: 12000 }),
      withTake(timedLine("f", 12, 14), { ms: 1000, offsetMs: -250 }),
    ]
    proveFollowingSource(cells, [MAIN, VOICE2, MUSIC], { clockLengthSec: 60 })
  })

  it("some lines of a file: the export starts with the first of them", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 1500 }),
      withTake(timedLine("b", 10, 12), { ms: 1500, offsetMs: -200 }),
      withTake(timedLine("c", 12, 14), { ms: 1000 }),
      withTake(timedLine("d", 20, 22), { ms: 1000 }),
    ]
    const lineIds = new Set(["b", "c"])
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN], lineIds })
    expect(list.originSec).toBe(9.8)
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["b", 0], ["c", 12 - 9.8]])
    // Held against Play playing only those lines' takes.
    const asked = cells.filter((c) => lineIds.has(c.id))
    expectListMatchesPlay(list, playFollowingSource(asked, [MAIN], 16))
  })
})

// ── Play, following the recordings ──────────────────────────────────────────

/** What sounds at `sec` of the programme, asked of the transport's own
 *  readers: the line's take on the main track, and the schedule of the rest. */
function soundingFollowingRecordings(cells: CellData[], tracks: readonly AsHeardTrack[], sec: number): string[] {
  const added = tracks.filter((tr) => !isDefaultTrackSlot(tr.slot))
  const played = playedProgramme(cells, {
    layerSlots: added.map((tr) => tr.slot),
    layerTrackSlots: added.filter((tr) => tr.layer).map((tr) => tr.slot),
  })!
  const prog = played.programme
  const out: string[] = []
  const pos = (n: number) => n.toFixed(3)
  const slot = slotAtProgrammeSec(prog, sec)
  if (slot?.targetWindow) {
    // The take's own clock: 0 where it starts, after the pause before it.
    const first = slot.targetPieces?.[0]
    const takeStart = slot.startSec + (first ? first.atSec : (slot.targetLeadSec ?? 0))
    const into = sec - takeStart
    if (slot.targetPieces) {
      // Its joined copy: each piece where the programme put it.
      for (const p of slot.targetPieces) {
        const at = into - (p.atSec - first!.atSec)
        if (at >= 0 && at < p.end - p.start) out.push(`${slot.cellId}/recording/${p.audioId}@${pos(p.start + at)}`)
      }
    } else if (into >= 0 && into < slot.targetWindow.end - slot.targetWindow.start) {
      const cell = cells.find((c) => c.id === slot.cellId)!
      out.push(`${slot.cellId}/recording/${cell.selectedAudioId}@${pos(slot.targetWindow.start + into)}`)
    }
  }
  for (const l of layersDueAt(buildLayerSchedule(prog, cells), sec, 0)) {
    if (l.joinPieces) {
      // The end of a cut take ringing on: its joined copy, piece by piece.
      const first = l.joinPieces[0]
      const joined = l.window.start + (sec - l.startSec)
      for (const p of l.joinPieces) {
        const at = joined - (p.atSec - first.atSec)
        if (at >= 0 && at < p.end - p.start) out.push(`${l.cellId}/${l.slot}/${p.audioId}@${pos(p.start + at)}`)
      }
      continue
    }
    out.push(`${l.cellId}/${l.slot}/${l.audioId}@${pos(l.window.start + (sec - l.startSec))}`)
  }
  return [...new Set(out)].sort()
}

function proveFollowingRecordings(cells: CellData[], tracks: readonly AsHeardTrack[]): AsHeardList {
  // Every line kept, so the export's clock is the programme's.
  const list = buildAsHeardList({ cells, timing: "recordings", tracks, keepSilentLines: true })
  expect(list.unmeasured).toEqual([])
  const edges = list.clips.flatMap((c) => [c.startSec, c.endSec])
  const lineEdges = list.lines.flatMap((l) => (l.startSec != null ? [l.startSec, l.endSec!] : []))
  for (let sec = 0.005; sec < list.totalSec + 0.5; sec += 0.02) {
    if ([...edges, ...lineEdges].some((e) => Math.abs(e - sec) < 0.002)) continue
    const fromList = list.clips
      .filter((c) => c.startSec <= sec && sec < c.endSec)
      .map((c) => `${c.cellId}/${c.slot}/${c.audioId}@${(c.window.start + (sec - c.startSec)).toFixed(3)}`)
      .sort()
    expect({ sec, sounding: fromList }).toEqual({ sec, sounding: soundingFollowingRecordings(cells, tracks, sec) })
  }
  return list
}

describe("the list against Play, following the recordings", () => {
  // The Nov 9 review's four lines (findings 2 and 18): a sermon file with
  // times and no film. A is 0–2 s with a 3 s take. B is 2–4 s with a 3 s take
  // placed half a second in. C is unrecorded. D is 6–8 s with a 1 s take.
  const sermon = () => [
    withTake(timedLine("A", 0, 2), { ms: 3000 }),
    withTake(timedLine("B", 2, 4), { ms: 3000, offsetMs: 500 }),
    timedLine("C", 4, 6),
    withTake(timedLine("D", 6, 8), { ms: 1000 }),
  ]

  it("the sermon plays for 9.5 s: A at 0–3, B at 3.5–6.5, C silent, D at 8.5", () => {
    const list = proveFollowingRecordings(sermon(), [MAIN])
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["A", 0, 3], ["B", 3.5, 6.5], ["D", 8.5, 9.5]])
    expect(list.lines.map((l) => [l.cellId, l.state, l.startSec, l.endSec])).toEqual([
      ["A", "plays", 0, 3], ["B", "plays", 3, 6.5], ["C", "silent", 6.5, 8.5], ["D", "plays", 8.5, 9.5],
    ])
    expect(list.totalSec).toBe(9.5)
  })

  it("E6: by default the unrecorded line is left out and the lines after it close up", () => {
    const list = buildAsHeardList({ cells: sermon(), timing: "recordings", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["A", 0, 3], ["B", 3.5, 6.5], ["D", 6.5, 7.5]])
    expect(list.lines.find((l) => l.cellId === "C")).toMatchObject({ state: "left-out", startSec: null })
    expect(list.totalSec).toBe(7.5)
  })

  it("a take dragged over the end of the one before it: both sound, on a file with times too (finding 6)", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 3000 }),
      // Its own place following the recordings: 0.8 s before its line would start.
      withTake(timedLine("b", 2, 4), { ms: 2000, recordingsOffsetMs: -800 }),
      withTake(timedLine("c", 4, 6), { ms: 1000 }),
    ]
    const list = proveFollowingRecordings(cells, [MAIN])
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["a", 0, 3], ["b", 2.2, 4.2], ["c", 4.2, 5.2]])
  })

  it("a book: a pause dragged open, a cut take with a gap, a piece over the one in front", () => {
    const cells = [
      withTake(bookLine("v1"), { ms: 2000, offsetMs: 700 }),
      withCutTake(bookLine("v2"), 4000, [
        { trimStartMs: 0, trimEndMs: 1500 },
        { trimStartMs: 2000, trimEndMs: 4000, recordingsOffsetMs: 600 },
      ]),
      withCutTake(bookLine("v3"), 3000, [
        { trimStartMs: 0, trimEndMs: 1500 },
        { trimStartMs: 1500, trimEndMs: 3000, recordingsOffsetMs: -500 },
      ]),
      bookLine("v4", { translated: "A line nobody has read yet." }),
      withTake(bookLine("v5"), { ms: 1000, trimStartMs: 200 }),
    ]
    const list = proveFollowingRecordings(cells, [MAIN])
    expect(list.clips.filter((c) => c.cellId === "v2").map((c) => c.piece)).toEqual([1, 2])
    expect(list.lines.find((l) => l.cellId === "v4")?.state).toBe("silent")
  })

  it("an added voice track and a layer", () => {
    const cells = [
      withTake(withTake(bookLine("v1"), { ms: 2000 }), { ms: 2600, slot: VOICE2.slot, offsetMs: 400 }),
      withTake(withTake(bookLine("v2"), { ms: 1500 }), { ms: 8000, slot: MUSIC.slot, offsetMs: -300, trimStartMs: 100 }),
      bookLine("v3", { translated: "Not read yet." }),
      withTake(bookLine("v4"), { ms: 1000 }),
    ]
    const list = proveFollowingRecordings(cells, [MAIN, VOICE2, MUSIC])
    // The second voice sets its line's length: 0.4 s in, 2.6 s long.
    expect(list.lines[0]).toMatchObject({ startSec: 0, endSec: 3 })
    // By default the unrecorded line stays, because the music sounds over it.
    const closed = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN, VOICE2, MUSIC] })
    expect(closed.lines.find((l) => l.cellId === "v3")?.state).toBe("plays")
    // …and without the music track it is left out.
    const noMusic = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN, VOICE2, MUSIC], exportSlots: new Set([MAIN.slot, VOICE2.slot]) })
    expect(noMusic.lines.find((l) => l.cellId === "v3")?.state).toBe("left-out")
  })

  it("an imported recording: the original is out unless ticked, then plays only where nothing is recorded", () => {
    const cells = [
      withTake(sectionLine("a", 0, 3), { ms: 4000 }),
      sectionLine("b", 3, 5),
      withTake(sectionLine("c", 5, 8), { ms: 1000 }),
    ]
    const out = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    expect(out.clips.map((c) => [c.cellId, c.startSec])).toEqual([["a", 0], ["c", 4]])
    expect(out.lines.find((l) => l.cellId === "b")?.state).toBe("left-out")
    const ticked = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN], includeOriginal: true })
    expect(ticked.clips.map((c) => [c.cellId, Boolean(c.original), c.startSec, c.endSec])).toEqual([
      ["a", false, 0, 4], ["b", true, 4, 6], ["c", false, 6, 7],
    ])
  })
})

// ── Where Play is odd, and what the export does ─────────────────────────────

describe("where Play and the list part ways, on purpose", () => {
  /** One recording uploaded for three verses: each verse holds a take of its
   *  own over the same stored file, untrimmed (bulk upload, AQU-981). */
  const chapterRecording = (line: (id: string) => CellData) =>
    ["v1", "v2", "v3"].map((id) => withTake(line(id), { ms: 9000, url: "frontier-audio://audio-range-1700000000-gen3.mp3" }))

  it("a recording that covers several lines: Play following the recordings plays it once per line; the list holds it once", () => {
    const cells = chapterRecording((id) => bookLine(id))
    const play = playedProgramme(cells, {})!.programme
    // What Play does: three lines of 9 s each, 27 s of the same 9 s.
    expect(play.slots.map((s) => s.slotLenSec)).toEqual([9, 9, 9])
    expect(play.totalSec).toBe(27)
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["v1", 0, 9]])
    expect(list.totalSec).toBe(9)
    expect(list.lines.map((l) => [l.cellId, l.state, l.sharedWith ?? null, l.startSec, l.endSec])).toEqual([
      ["v1", "plays", null, 0, 9], ["v2", "shared", "v1", 0, 9], ["v3", "shared", "v1", 0, 9],
    ])
  })

  it("…and following the source Play starts it again at every line; the list holds it once", () => {
    const cells = chapterRecording((id) => timedLine(id, { v1: 0, v2: 3, v3: 6 }[id]!, { v1: 3, v2: 6, v3: 9 }[id]!))
    const play = playFollowingSource(cells, [MAIN], 16)
    expect(play.fired.map((f) => [f.cellId, f.atSec])).toEqual([["v1", 0], ["v2", 3], ["v3", 6]])
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["v1", 0, 9]])
  })

  it("a line with no times in a file that has them: Play fires its take at 0:00; the list leaves it out and says so", () => {
    const cells = [withTake(timedLine("a", 5, 7), { ms: 1000 }), withTake(bookLine("loose"), { ms: 1000 })]
    const play = playFollowingSource(cells, [MAIN], 8)
    expect(play.fired.map((f) => [f.cellId, f.atSec])).toEqual([["loose", 0], ["a", 5]])
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    expect(list.clips.map((c) => c.cellId)).toEqual(["a"])
    expect(list.lines.find((l) => l.cellId === "loose")?.state).toBe("no-place")
  })

  it("a take whose length nobody measured: Play lets it run to its end; the list asks for it to be measured first", () => {
    const cells = [withTake(timedLine("a", 1, 3), { ms: 0, unmeasured: true })]
    const play = playFollowingSource(cells, [MAIN], 2)
    expect(play.fired.map((f) => [f.cellId, f.atSec, f.toClipSec])).toEqual([["a", 1, null]])
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    expect(list.clips).toEqual([])
    expect(list.unmeasured).toEqual([{ cellId: "a", slot: MAIN.slot, audioId: takeId("a", undefined) }])
    // Following the recordings, on a book, Play has no layout at all for it.
    const book = [withTake(bookLine("v1"), { ms: 0, unmeasured: true })]
    expect(playedProgramme(book, {})).toBeNull()
    expect(buildAsHeardList({ cells: book, timing: "recordings", tracks: [MAIN] }).unmeasured).toHaveLength(1)
  })

  it("under an imported recording Play (not under a film) never overlays a line that is not a section of it, nor one whose original is gone; the list places both", () => {
    const takeOnly = withTake(timedLine("only", 3, 6, { medium: "media" } as Partial<CellData>), { ms: 1000 })
    const subtitle = withTake(timedLine("sub", 6, 9), { ms: 1000 })
    const cells = [withTake(sectionLine("a", 0, 3), { ms: 1000 }), takeOnly, subtitle]
    // The recording as the master: only the section's take is an overlay (the
    // transport plays a take-only section's take itself, off the file's clock).
    const underRecording = playFollowingSource(cells, [MAIN], 10, { masterIsExternal: false })
    expect(underRecording.fired.map((f) => f.cellId)).toEqual(["a"])
    // Under a film all three fire at their places, and that is what the list holds.
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["a", 0], ["only", 3], ["sub", 6]])
  })
})
