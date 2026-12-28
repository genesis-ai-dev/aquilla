// AQU-2488 (Sam, Nov 9): THE PROOF. An export is what Play plays, so the list
// every export is written from is held here against playback itself.
//
// AQU-2488 (review, Nov 9): WHAT IT COVERS. Play has three drivers, and the
// list is held against each of them, running:
//
//   - FOLLOWING THE SOURCE under a film or the built-in clock (a subtitle file
//     with no film), the dub driver asks `planTargetOverlay` at every tick,
//     for every line and every track, "is a take due now?". The first harness
//     steps that planner across the file's clock the way the film's ticker
//     does; the same fixtures are then played through the real driver
//     (`tickExternalDubs`, its pool, its timers, the players it makes).
//
//   - FOLLOWING THE SOURCE with an imported recording as the master (a sermon
//     or an episode whose own recording was imported and cut into lines), the
//     queue plays that recording and fires the takes over it (`playAt`,
//     `adoptCell`, `fireDueQueueDubs`, the arms and the made-ready takes).
//
//   - FOLLOWING THE RECORDINGS, the programme transport lays the lines end to
//     end and plays them (`progPlaySlot`, `progLayersSync`, the holds, the
//     pauses before takes, "Skip lines with nothing to play").
//
// The last two, and the film's driver, are run for real (./play-sim): the
// transport, unchanged, against players that keep time like a browser's, on a
// fake clock. Whatever every player sounds — which recording, from which point
// in it, at which moment, to where — must be what the list says, and nothing
// else; the takes' volume and fades are what Play hands its mixer; each take's
// approval is the one on the take Play played; and the export lasts as long as
// Play takes to play it.
//
// Not covered: a set of lines against Play seeking to them (Play has no such
// door; "some lines" is held against Play playing a file that holds only
// them), the speed control, a browser's own loading delays, and the memory
// clips of AQU-2471 (no audio context here: every clip is on a player).
//
// Where Play itself is wrong or odd, a test at the bottom says what Play does
// and what the export does instead. Those marked AQU-2500 are Play's bugs: the
// fixer of that ticket flips them.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/audio/upload", async (importOriginal) => {
  const sim = await import("./play-sim")
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    probeCellAudioPresent: async () => "unknown",
    getCellAudioStreamUrl: sim.simStreamUrl,
    fetchCellAudio: sim.simBytes,
  }
})
vi.mock("@/lib/audio/bytes-cache", () => ({ audioCacheGet: async () => null, audioCachePut: async () => undefined }))
vi.mock("@/lib/audio/mixer", async (importOriginal) => {
  const sim = await import("./play-sim")
  return { ...(await importOriginal<Record<string, unknown>>()), mixElement: sim.simMixElement }
})
vi.mock("@/lib/audio/tail-cut", async (importOriginal) => {
  const sim = await import("./play-sim")
  return { ...(await importOriginal<Record<string, unknown>>()), joinedClip: sim.simJoinedClip }
})

import type { CellData } from "@/hooks/useCells"
import {
  onQueueRanOut, overlayKey, overlayPieceKey, planTargetOverlay, setExternalDubsPlaying, setQueueAudibility,
  setQueueLayerTrackSlots, setQueueTargetSlots, setQueueTimingMode, startExternalDubs, startQueue,
  stopExternalDubs, stopQueue, tickExternalDubs, type PlayContext,
} from "@/lib/audio/play-queue"
import { resetSkipSilentLinesPrefCacheForTests, setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { isTakeValidated } from "@/lib/sync/cell-audio-read-types"
import { targetChipGeom } from "@/lib/timeline/lane-timing"
import { playedProgramme } from "@/lib/timeline/programme"
import { buildAsHeardList, type AsHeardArgs, type AsHeardClip, type AsHeardList, type AsHeardTrack } from "./list"
import { SimAudio, simCells, simInstall, simNowSec, simSounds, simStartClock, simUninstall, type Sound } from "./play-sim"
import {
  MAIN, MUSIC, VOICE2, bookLine, sectionLine, takeId, timedLine, withCutTake, withGeneratedVoice, withTake,
} from "./test-lines"

// ── Harness 1: the planner, following the source under a film ──────────────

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

function proveFollowingSource(cells: CellData[], tracks: readonly AsHeardTrack[], extra: Partial<AsHeardArgs> = {}): AsHeardList {
  const list = buildAsHeardList({ cells, timing: "source", tracks, ...extra })
  expect(list.unmeasured).toEqual([])
  expectListMatchesPlay(list, playFollowingSource(cells, tracks, list.totalSec + 2))
  return list
}

// ── Harness 2: Play, run for real ───────────────────────────────────────────

const ctxFor = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("Audio", SimAudio)
  setQueueAudibility({ source: true, target: true })
})

afterEach(() => {
  stopQueue()
  stopExternalDubs()
  setQueueTimingMode("dubbing")
  setQueueTargetSlots(["recording"])
  setQueueLayerTrackSlots([])
  simUninstall()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.removeItem("aq.skip-silent-lines.v1")
  resetSkipSilentLinesPrefCacheForTests()
})

type Driver =
  /** Following the recordings: the programme transport. */
  | "programme"
  /** Following the source, the imported recording the master: the queue. */
  | "recording"
  /** Following the source under a film: the dub driver, ticked at 4 Hz. */
  | "film"

interface PlayRun {
  sounds: Sound[]
  /** When Play said it had run out, on the run's clock; null if it never did. */
  endedAtSec: number | null
}

/** Press Play at the top of the file and let it run to its end. */
async function playForReal(
  cells: readonly CellData[],
  tracks: readonly AsHeardTrack[],
  how: { driver: Driver; skipSilentLines?: boolean; sourceSec?: number; untilSec?: number; lengths?: Record<string, number> },
): Promise<PlayRun> {
  simInstall({ sourceSec: how.sourceSec })
  setSkipSilentLinesPref(how.skipSilentLines ?? true)
  setQueueTimingMode(how.driver === "programme" ? "audioFirst" : "dubbing")
  // The workspace publishes the tracks on screen, and which are layers.
  setQueueTargetSlots(tracks.map((t) => t.slot))
  setQueueLayerTrackSlots(tracks.filter((t) => t.layer).map((t) => t.slot))
  const played = simCells(cells, how.lengths)
  let endedAtSec: number | null = null
  const off = onQueueRanOut(() => { endedAtSec ??= simNowSec() })
  simStartClock()
  let film: ReturnType<typeof setInterval> | null = null
  if (how.driver === "film") {
    startExternalDubs(ctxFor(played))
    setExternalDubsPlaying(true)
    tickExternalDubs(0)
    film = setInterval(() => tickExternalDubs(simNowSec()), 250)
  } else {
    startQueue(ctxFor(played), 0)
  }
  const untilSec = how.untilSec ?? 600
  while (endedAtSec == null && simNowSec() < untilSec) await vi.advanceTimersByTimeAsync(50)
  if (film) clearInterval(film)
  off()
  // Whatever still sounds stops here, so it is written down.
  stopQueue()
  stopExternalDubs()
  return { sounds: simSounds(), endedAtSec }
}

/** Within this, two moments are one: a made-ready take is fired up to
 *  DUE_EARLY_SEC (12 ms) ahead of its start, a layer up to LAYER_EARLY_SEC. */
const TOL_SEC = 0.02

interface Heard {
  url: string
  cellId: string | null
  track: string
  fromSec: number
  toSec: number
  clipFromSec: number
  clipToSec: number
}

const sameKey = (a: Heard, b: Heard) => a.url === b.url && a.cellId === b.cellId && a.track === b.track
const close = (a: number, b: number) => Math.abs(a - b) <= TOL_SEC
const sameSound = (a: Heard, b: Heard) =>
  sameKey(a, b) && close(a.fromSec, b.fromSec) && close(a.toSec, b.toSec) && close(a.clipFromSec, b.clipFromSec) && close(a.clipToSec, b.clipToSec)
const row = (h: Heard) =>
  `${h.cellId ?? "original"}/${h.track} ${h.fromSec.toFixed(2)}–${h.toSec.toFixed(2)} (its ${h.clipFromSec.toFixed(2)}–${h.clipToSec.toFixed(2)})`

/** One recording sounding on, across two players or a re-cue, is one sound. */
function joinedUp(sounds: readonly Heard[]): Heard[] {
  const out: Heard[] = []
  for (const s of [...sounds].sort((a, b) => a.fromSec - b.fromSec)) {
    const prev = out.find((o) => sameKey(o, s) && close(o.toSec, s.fromSec) && close(o.clipToSec, s.clipFromSec))
    if (prev) {
      prev.toSec = Math.max(prev.toSec, s.toSec)
      prev.clipToSec = Math.max(prev.clipToSec, s.clipToSec)
    } else out.push({ ...s })
  }
  return out
}

function heardInList(list: AsHeardList): (Heard & { clip: AsHeardClip })[] {
  return list.clips.map((clip) => ({
    clip,
    url: clip.url,
    cellId: clip.original ? null : clip.cellId,
    track: clip.original ? "source" : clip.slot,
    fromSec: clip.startSec + list.originSec,
    toSec: clip.endSec + list.originSec,
    clipFromSec: clip.window.start,
    clipToSec: clip.window.end,
  }))
}

/**
 * Hold a list against what Play sounded:
 *   1. every take Play sounded is a clip of the list — the same recording, on
 *      the same line and track, from the same point in it, at the same
 *      moment, to the same end — and the list holds nothing Play did not
 *      sound (on the tracks exported);
 *   2. each clip's volume and fades are what Play handed its mixer for it,
 *      measured from the same kept part of the recording;
 *   3. each clip's approval is the one on the take Play played;
 *   4. the original, where the list has it, is what Play's recording played
 *      there (Play plays it under every line; the export only where nothing is
 *      recorded, E5);
 *   5. the export lasts as long as Play took to play the file.
 */
function expectPlayIsTheList(
  list: AsHeardList,
  run: PlayRun,
  opts: { cells: readonly CellData[]; exportSlots?: ReadonlySet<string>; approvalsNeeded?: number; total?: boolean },
): void {
  const exported = (track: string) => !opts.exportSlots || opts.exportSlots.has(track)
  const played = joinedUp(run.sounds.filter((s) => s.cellId != null && exported(s.track)))
  const inList = heardInList(list).filter((h) => h.cellId != null)
  // 1. Each sound Play made, read as the list's clip where they agree.
  const unpaired = [...inList]
  const pairs: { play: Heard & { level?: Sound["level"] }; list: (typeof inList)[number] }[] = []
  const playRows = played.map((p) => {
    const at = unpaired.findIndex((l) => sameSound(l, p))
    if (at < 0) return row(p)
    const [l] = unpaired.splice(at, 1)
    pairs.push({ play: p, list: l })
    return row(l)
  })
  expect(playRows.sort()).toEqual(inList.map(row).sort())

  const byId = new Map(opts.cells.map((c) => [c.id, c]))
  for (const { play, list: l } of pairs) {
    const att = byId.get(l.clip.cellId)?.attachments?.[l.clip.audioId]
    // 3. The take Play played is this clip's, and so is its approval.
    expect(att?.url).toBe(play.url)
    expect({ clip: row(l), approved: l.clip.approved }).toEqual({ clip: row(l), approved: isTakeValidated(att!, opts.approvalsNeeded ?? 1) })
    // 2. Its volume and fades (a cut take's joined copy is handed one level
    //    for all of it, so its pieces are not read here).
    if (play.level === undefined) continue
    const level = play.level
    const asList = { gainDb: l.clip.gainDb ?? 0, fadeInSec: (l.clip.fadeInMs ?? 0) / 1000, fadeOutSec: (l.clip.fadeOutMs ?? 0) / 1000 }
    expect({ clip: row(l), ...asList }).toEqual({
      clip: row(l), gainDb: level?.gainDb ?? 0, fadeInSec: level?.fadeInSec ?? 0, fadeOutSec: level?.fadeOutSec ?? 0,
    })
    if (level) {
      expect(level.startSec).toBeCloseTo(l.clip.window.start, 6)
      expect(level.endSec ?? Infinity).toBeCloseTo(l.clip.window.end, 6)
    }
  }

  // 4. The original.
  const recording = run.sounds.filter((s) => s.cellId == null)
  for (const o of heardInList(list).filter((h) => h.cellId == null)) {
    const under = recording.find((s) => s.fromSec <= o.fromSec + TOL_SEC && s.toSec >= o.toSec - TOL_SEC)
    expect({ original: row(o), heard: under != null }).toEqual({ original: row(o), heard: true })
    expect(under!.clipFromSec + (o.fromSec - under!.fromSec)).toBeCloseTo(o.clipFromSec, 1)
  }

  // 5. How long it lasts.
  if (opts.total !== false && run.endedAtSec != null) {
    expect({ totalSec: Number(list.totalSec.toFixed(2)) }).toEqual({ totalSec: Number(run.endedAtSec.toFixed(2)) })
  }
}

/** Make the list and hold it against Play, run for real. */
async function proveForReal(
  cells: CellData[],
  tracks: readonly AsHeardTrack[],
  args: Omit<Partial<AsHeardArgs>, "cells" | "tracks">,
  how: { driver: Driver; sourceSec?: number },
): Promise<AsHeardList> {
  const timing = how.driver === "programme" ? "recordings" : "source"
  const list = buildAsHeardList({ cells, timing, tracks, ...args })
  expect(list.unmeasured).toEqual([])
  // Following the recordings, "keep lines with nothing to play as silence" is
  // Play with "Skip lines with nothing to play" off.
  const run = await playForReal(cells, tracks, {
    driver: how.driver,
    skipSilentLines: !args.keepSilentLines,
    sourceSec: how.sourceSec,
    untilSec: list.totalSec + list.originSec + 2,
  })
  // A film plays on past the last take; it is not the dubs that end it.
  expectPlayIsTheList(list, run, { cells, exportSlots: args.exportSlots, approvalsNeeded: args.approvalsNeeded, total: how.driver !== "film" })
  return list
}

// ── Following the source, under a film or the built-in clock ──────────────

const sourceFixtures: Record<string, { cells: () => CellData[]; tracks: readonly AsHeardTrack[]; extra?: Partial<AsHeardArgs> }> = {
  "a take on its line, and an unrecorded line as silence": {
    cells: () => [withTake(timedLine("a", 0, 2), { ms: 1500 }), timedLine("b", 2, 4), withTake(timedLine("c", 4, 6), { ms: 1800 })],
    tracks: [MAIN],
  },
  "a dragged take: later than its line, and leading its line": {
    cells: () => [withTake(timedLine("a", 1, 3), { ms: 1000, offsetMs: 750 }), withTake(timedLine("b", 5, 7), { ms: 1000, offsetMs: -400 })],
    tracks: [MAIN],
  },
  "a head-trimmed take": {
    cells: () => [withTake(timedLine("a", 2, 5), { ms: 3000, trimStartMs: 600, trimEndMs: 2500 })],
    tracks: [MAIN],
  },
  "a cut take, with a piece dragged over the one before it": {
    cells: () => [withCutTake(timedLine("a", 10, 14), 4000, [{ trimStartMs: 0, trimEndMs: 2000 }, { trimStartMs: 2000, trimEndMs: 4000, offsetMs: -800 }])],
    tracks: [MAIN],
  },
  "a long take running on under the next line's": {
    cells: () => [withTake(timedLine("a", 0, 2), { ms: 3000 }), withTake(timedLine("b", 2, 4), { ms: 3000, offsetMs: 500 })],
    tracks: [MAIN],
  },
  // AQU-2488 (review, Nov 9): the same recording placed more than once plays
  // at each place (lib/timeline/shared-recording).
  "a sound effect placed on line 1 and again on line 3": {
    cells: () => [
      withTake(withTake(timedLine("a", 0, 2), { ms: 1000 }), { ms: 1500, slot: MUSIC.slot, url: "frontier-audio://audio-lib-1700000000-sting.wav" }),
      withTake(timedLine("b", 2, 4), { ms: 1000 }),
      withTake(withTake(timedLine("c", 4, 6), { ms: 1000 }), { ms: 1500, slot: MUSIC.slot, url: "frontier-audio://audio-lib-1700000000-sting.wav", offsetMs: 300 }),
    ],
    tracks: [MAIN, MUSIC],
  },
  "one recording cut into slices, a slice on each of two neighbouring lines": {
    cells: () => [
      withTake(timedLine("v1", 0, 3), { ms: 9000, url: "frontier-audio://audio-range-1700000000-gen3.mp3", trimEndMs: 3000 }),
      withTake(timedLine("v2", 3, 6), { ms: 9000, url: "frontier-audio://audio-range-1700000000-gen3.mp3", trimStartMs: 3000, trimEndMs: 6000, offsetMs: -3000 }),
    ],
    tracks: [MAIN],
  },
  "everything at once, with volume and fades": {
    cells: () => [
      withTake(timedLine("a", 0, 2), { ms: 3000, gainDb: -6, fadeInMs: 200 }),
      withTake(timedLine("b", 2, 4), { ms: 3000, offsetMs: 500, trimStartMs: 300, fadeOutMs: 400, approvals: 1 }),
      timedLine("c", 4, 6),
      withTake(
        withCutTake(timedLine("d", 6, 10), 4000, [{ trimStartMs: 0, trimEndMs: 1500 }, { trimStartMs: 2000, trimEndMs: 4000, offsetMs: 300 }]),
        { ms: 1500, slot: VOICE2.slot, offsetMs: 1000, gainDb: 3 },
      ),
      withTake(timedLine("e", 10, 12), { ms: 20000, slot: MUSIC.slot, trimEndMs: 12000, gainDb: -12, fadeInMs: 1000, fadeOutMs: 2000 }),
      withTake(timedLine("f", 12, 14), { ms: 1000, offsetMs: -250 }),
    ],
    tracks: [MAIN, VOICE2, MUSIC],
    extra: { clockLengthSec: 60 },
  },
}

describe("the list against Play, following the source", () => {
  it("a take on its line, and an unrecorded line as silence", () => {
    const cells = sourceFixtures["a take on its line, and an unrecorded line as silence"].cells()
    const list = proveFollowingSource(cells, [MAIN])
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["a", 0, 1.5], ["c", 4, 5.8]])
    // E6: the clock is fixed, so the unrecorded line is silence, in place.
    expect(list.lines.find((l) => l.cellId === "b")).toMatchObject({ state: "silent", startSec: 2, endSec: 4 })
    expect(list.totalSec).toBe(6)
  })

  it("a dragged take: later than its line, and leading its line", () => {
    const list = proveFollowingSource(sourceFixtures["a dragged take: later than its line, and leading its line"].cells(), [MAIN])
    expect(list.clips.map((c) => c.startSec)).toEqual([1.75, 4.6])
  })

  it("a head-trimmed take: the clip stays put and the sound starts a trim later", () => {
    const list = proveFollowingSource(sourceFixtures["a head-trimmed take"].cells(), [MAIN])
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
    const list = proveFollowingSource(sourceFixtures["a cut take, with a piece dragged over the one before it"].cells(), [MAIN])
    expect(list.clips.map((c) => [c.piece, c.startSec, c.endSec])).toEqual([[1, 10, 12], [2, 11.2, 13.2]])
  })

  it("an overlapping pair: a long take runs on under the next line's", () => {
    // Review finding 2's lines A and B, following the source: B comes in at
    // 2.5 s while A is still sounding, and Play plays both.
    const list = proveFollowingSource(sourceFixtures["a long take running on under the next line's"].cells(), [MAIN])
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
    const f = sourceFixtures["everything at once, with volume and fades"]
    proveFollowingSource(f.cells(), f.tracks, f.extra)
  })

  for (const name of [
    "a sound effect placed on line 1 and again on line 3",
    "one recording cut into slices, a slice on each of two neighbouring lines",
  ]) {
    it(`${name}: each place plays`, () => {
      const f = sourceFixtures[name]
      const list = proveFollowingSource(f.cells(), f.tracks)
      expect(new Set(list.clips.map((c) => c.cellId)).size).toBe(f.cells().length === 2 ? 2 : 3)
    })
  }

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

  // The same files, played through the film's real driver: its pool, its
  // made-ready takes and the timer that fires them, its end-stops.
  describe("…and played through the film's driver, for real", () => {
    for (const [name, f] of Object.entries(sourceFixtures)) {
      it(name, async () => {
        await proveForReal(f.cells(), f.tracks, f.extra ?? {}, { driver: "film" })
      })
    }
  })
})

// ── Following the source, under its own imported recording ─────────────────

describe("the list against Play, following the source under the file's imported recording", () => {
  // A sermon whose recording was imported and cut into lines, end to end.
  const sermon = (): CellData[] => [
    withTake(sectionLine("a", 0, 3), { ms: 2500, gainDb: -3, fadeOutMs: 300, approvals: 1 }),
    // Nobody recorded b: the recording plays on under it.
    sectionLine("b", 3, 6),
    // Dragged later, inside its own section.
    withTake(sectionLine("c", 6, 9), { ms: 1800, offsetMs: 400, trimStartMs: 200 }),
    // Dragged earlier, over the end of the section before it.
    withTake(sectionLine("d", 9, 12), { ms: 1500, offsetMs: -500 }),
    withCutTake(sectionLine("e", 12, 16), 4000, [{ trimStartMs: 0, trimEndMs: 1500 }, { trimStartMs: 2000, trimEndMs: 4000 }]),
    sectionLine("f", 16, 18),
  ]

  it("every take at its place, from the recording's own clock", async () => {
    const list = await proveForReal(sermon(), [MAIN], {}, { driver: "recording", sourceSec: 18 })
    expect(list.clips.map((c) => [c.cellId, Number(c.startSec.toFixed(3))])).toEqual([["a", 0], ["c", 6.6], ["d", 8.5], ["e", 12], ["e", 14]])
    expect(list.totalSec).toBe(18)
  })

  it("an added voice track, and music running on over the lines after its own", async () => {
    const cells = sermon()
    cells[1] = withTake(cells[1], { ms: 1000, slot: VOICE2.slot, offsetMs: 500, fadeInMs: 100 })
    cells[2] = withTake(cells[2], { ms: 7000, slot: MUSIC.slot, offsetMs: -1000, gainDb: -10 })
    await proveForReal(cells, [MAIN, VOICE2, MUSIC], {}, { driver: "recording", sourceSec: 18 })
  })

  it("with the original ticked, it is the recording, where nobody recorded", async () => {
    const list = await proveForReal(sermon(), [MAIN], { includeOriginal: true }, { driver: "recording", sourceSec: 18 })
    expect(list.clips.filter((c) => c.original).map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["b", 3, 6], ["f", 16, 18]])
  })

  it("a hidden line's take never sounds; the recording plays on under it", async () => {
    const cells = sermon().map((c) => (c.id === "c" ? ({ ...c, hidden: true } as CellData) : c))
    const list = await proveForReal(cells, [MAIN], {}, { driver: "recording", sourceSec: 18 })
    expect(list.clips.map((c) => c.cellId)).not.toContain("c")
  })

  it("one track alone: the voice track's takes where Play plays them, and the file as long", async () => {
    const cells = sermon()
    cells[1] = withTake(cells[1], { ms: 1000, slot: VOICE2.slot, offsetMs: 500 })
    cells[5] = withTake(cells[5], { ms: 4000, slot: MUSIC.slot, offsetMs: -3000 })
    const list = await proveForReal(cells, [MAIN, VOICE2, MUSIC], { exportSlots: new Set([VOICE2.slot]) }, { driver: "recording", sourceSec: 18 })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["b", 3.5]])
  })

  it("a hidden line's original, ticked, is the recording Play plays on under it", async () => {
    const cells = sermon().map((c) => (c.id === "c" ? ({ ...c, hidden: true } as CellData) : c))
    const list = await proveForReal(cells, [MAIN], { includeOriginal: true }, { driver: "recording", sourceSec: 18 })
    expect(list.clips.filter((c) => c.original).map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["b", 3, 6], ["c", 6, 9], ["f", 16, 18]])
  })

  it("only approved: a take short of approval is marked, at the place Play plays it", async () => {
    const list = await proveForReal(sermon(), [MAIN], { onlyApproved: true }, { driver: "recording", sourceSec: 18 })
    expect(list.clips.map((c) => [c.cellId, c.withheld ?? false])).toEqual([["a", false], ["c", true], ["d", true], ["e", true], ["e", true]])
  })
})

// ── Following the recordings: the programme transport ───────────────────────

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

  it("the sermon kept whole plays for 9.5 s: A at 0–3, B at 3.5–6.5, C silent, D at 8.5", async () => {
    const list = await proveForReal(sermon(), [MAIN], { keepSilentLines: true }, { driver: "programme" })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["A", 0, 3], ["B", 3.5, 6.5], ["D", 8.5, 9.5]])
    expect(list.lines.map((l) => [l.cellId, l.state, l.startSec, l.endSec])).toEqual([
      ["A", "plays", 0, 3], ["B", "plays", 3, 6.5], ["C", "silent", 6.5, 8.5], ["D", "plays", 8.5, 9.5],
    ])
    expect(list.totalSec).toBe(9.5)
  })

  it("E6: by default the unrecorded line is left out and the lines after it close up, as Play skips it", async () => {
    const list = await proveForReal(sermon(), [MAIN], {}, { driver: "programme" })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["A", 0, 3], ["B", 3.5, 6.5], ["D", 6.5, 7.5]])
    expect(list.lines.find((l) => l.cellId === "C")).toMatchObject({ state: "left-out", startSec: null })
    expect(list.totalSec).toBe(7.5)
  })

  it("a take dragged over the end of the one before it: both sound, on a file with times too (finding 6)", async () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 3000 }),
      // Its own place following the recordings: 0.8 s before its line would start.
      withTake(timedLine("b", 2, 4), { ms: 2000, recordingsOffsetMs: -800 }),
      withTake(timedLine("c", 4, 6), { ms: 1000 }),
    ]
    const list = await proveForReal(cells, [MAIN], {}, { driver: "programme" })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["a", 0, 3], ["b", 2.2, 4.2], ["c", 4.2, 5.2]])
  })

  const bookWithEverything = () => [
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
    withTake(bookLine("v5"), { ms: 1000, trimStartMs: 200, gainDb: -4, fadeInMs: 150 }),
  ]

  it("a book: a pause dragged open, a cut take with a gap, a piece over the one in front, a line nobody read kept as silence", async () => {
    const list = await proveForReal(bookWithEverything(), [MAIN], { keepSilentLines: true }, { driver: "programme" })
    expect(list.clips.filter((c) => c.cellId === "v2").map((c) => c.piece)).toEqual([1, 2])
    expect(list.lines.find((l) => l.cellId === "v4")?.state).toBe("silent")
  })

  it("…and the same book with the line nobody read left out, as Play skips it", async () => {
    const list = await proveForReal(bookWithEverything(), [MAIN], {}, { driver: "programme" })
    expect(list.lines.find((l) => l.cellId === "v4")?.state).toBe("left-out")
  })

  const voicesAndMusic = () => [
    withTake(withTake(bookLine("v1"), { ms: 2000 }), { ms: 2600, slot: VOICE2.slot, offsetMs: 400, fadeOutMs: 500 }),
    withTake(withTake(bookLine("v2"), { ms: 1500, approvals: 2 }), { ms: 8000, slot: MUSIC.slot, offsetMs: -300, trimStartMs: 100, gainDb: -9 }),
    bookLine("v3", { translated: "Not read yet." }),
    withTake(bookLine("v4"), { ms: 1000 }),
  ]

  it("an added voice track and a layer: the line nobody read stays, because the music sounds over it", async () => {
    const list = await proveForReal(voicesAndMusic(), [MAIN, VOICE2, MUSIC], {}, { driver: "programme" })
    // The second voice sets its line's length: 0.4 s in, 2.6 s long.
    expect(list.lines[0]).toMatchObject({ startSec: 0, endSec: 3 })
    expect(list.lines.find((l) => l.cellId === "v3")?.state).toBe("plays")
  })

  // AQU-2488 (review finding 6, Nov 9): leaving a track out never moves what
  // remains. Muting a track in Play moves nothing, and the export follows
  // Play: "nothing to play" is asked of every track that holds sound.
  it("the voices without the music: every take where Play plays it, the line under the music kept as silence", async () => {
    const exportSlots = new Set([MAIN.slot, VOICE2.slot])
    const list = await proveForReal(voicesAndMusic(), [MAIN, VOICE2, MUSIC], { exportSlots }, { driver: "programme" })
    expect(list.lines.find((l) => l.cellId === "v3")).toMatchObject({ state: "silent" })
    const all = buildAsHeardList({ cells: voicesAndMusic(), timing: "recordings", tracks: [MAIN, VOICE2, MUSIC] })
    expect(list.clips.map((c) => [c.cellId, c.slot, c.startSec])).toEqual(all.clips.filter((c) => exportSlots.has(c.slot)).map((c) => [c.cellId, c.slot, c.startSec]))
    expect(list.totalSec).toBe(all.totalSec)
  })

  it("the music alone lasts as long as the whole file, and sits where the whole file has it", async () => {
    const cells = [
      withTake(bookLine("v1"), { ms: 2000 }),
      withTake(withTake(bookLine("v2"), { ms: 1500 }), { ms: 1000, slot: MUSIC.slot, offsetMs: 200 }),
      withTake(bookLine("v3"), { ms: 3000 }),
    ]
    const list = await proveForReal(cells, [MAIN, MUSIC], { exportSlots: new Set([MUSIC.slot]) }, { driver: "programme" })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["v2", 2.2]])
    expect(list.totalSec).toBe(6.5)
  })

  it("a sound effect placed on line 1 and again on line 3 plays at both", async () => {
    const sting = "frontier-audio://audio-lib-1700000000-sting.wav"
    const cells = [
      withTake(withTake(bookLine("v1"), { ms: 2000 }), { ms: 1500, slot: MUSIC.slot, url: sting }),
      withTake(bookLine("v2"), { ms: 1000 }),
      withTake(withTake(bookLine("v3"), { ms: 2000 }), { ms: 1500, slot: MUSIC.slot, url: sting, offsetMs: 500 }),
    ]
    const list = await proveForReal(cells, [MAIN, MUSIC], {}, { driver: "programme" })
    expect(list.clips.filter((c) => c.slot === MUSIC.slot).map((c) => [c.cellId, c.startSec])).toEqual([["v1", 0], ["v3", 3.5]])
  })

  it("one recording cut into slices, a slice on each of two neighbouring lines, plays each slice", async () => {
    const chapter = "frontier-audio://audio-range-1700000000-gen3.mp3"
    const cells = [
      withTake(bookLine("v1"), { ms: 9000, url: chapter, trimEndMs: 3000 }),
      withTake(bookLine("v2"), { ms: 9000, url: chapter, trimStartMs: 3000, trimEndMs: 6000 }),
    ]
    const list = await proveForReal(cells, [MAIN], {}, { driver: "programme" })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.window])).toEqual([["v1", 0, { start: 0, end: 3 }], ["v2", 3, { start: 3, end: 6 }]])
  })

  it("music running on past the last line: the file lasts until it ends", async () => {
    const cells = [
      withTake(bookLine("v1"), { ms: 2000 }),
      withTake(withTake(bookLine("v2"), { ms: 1500 }), { ms: 6000, slot: MUSIC.slot, offsetMs: 500 }),
    ]
    const list = await proveForReal(cells, [MAIN, MUSIC], {}, { driver: "programme" })
    expect(list.totalSec).toBe(8.5)
  })

  // AQU-2488 (review finding 7, Nov 9): …and so does a take the last line was
  // pulled back over: it rings on past the last line, and the file lasts
  // until it ends (the writers size every file by the list's length).
  it("a take the last line was pulled back over rings on past it: the file lasts until it ends", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 5000 }), withTake(bookLine("v2"), { ms: 1000, recordingsOffsetMs: -3000 })]
    const list = await proveForReal(cells, [MAIN], {}, { driver: "programme" })
    expect(list.totalSec).toBe(5)
    expect(list.totalSec).toBe(playedProgramme(cells, {})!.programme.totalSec)
  })

  it("only approved: a take short of approval is marked, and keeps the place Play plays it at", async () => {
    const list = await proveForReal(voicesAndMusic(), [MAIN, VOICE2, MUSIC], { onlyApproved: true, approvalsNeeded: 2 }, { driver: "programme" })
    expect(list.clips.filter((c) => !c.withheld).map((c) => c.cellId)).toEqual(["v2"])
  })

  it("a hidden line, with nothing over it, is jumped: the lines after it close up", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 2000 }), withTake(bookLine("v2", { hidden: true } as Partial<CellData>), { ms: 3000 }), withTake(bookLine("v3"), { ms: 1000 })]
    const list = await proveForReal(cells, [MAIN], {}, { driver: "programme" })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["v1", 0], ["v3", 2]])
  })

  // AQU-2488 (review finding 3, Nov 9): the export gives a hidden line the
  // time Play gives it. Play then held one under a take from another line, or
  // for its original, and the note here said: "If Play is changed to jump
  // them always, these runs fail until the list follows it." AQU-2503 (Sam,
  // Nov 9) changed Play: a hidden line is not laid out at all — it takes no
  // time, nothing of it plays, and the lines after it close up — and at the
  // merge of the two the list follows it. Each run below is still Play itself.
  it("a hidden line under music from the line before it takes no time, as in Play: the next line follows on under the music", async () => {
    const cells = [
      withTake(withTake(bookLine("v1"), { ms: 2000 }), { ms: 20000, slot: MUSIC.slot }),
      withTake(bookLine("v2", { hidden: true } as Partial<CellData>), { ms: 3000 }),
      withTake(bookLine("v3"), { ms: 2000 }),
    ]
    const list = await proveForReal(cells, [MAIN, MUSIC], {}, { driver: "programme" })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["v1", 0], ["v1", 0], ["v3", 2]])
    expect(list.lines.find((l) => l.cellId === "v2")).toMatchObject({ state: "hidden", startSec: null, endSec: null })
  })

  it("a hidden line pulled back over the take before it takes no time either, as in Play", async () => {
    const cells = [
      withTake(bookLine("v1"), { ms: 3000 }),
      withTake(bookLine("v2", { hidden: true } as Partial<CellData>), { ms: 2000, recordingsOffsetMs: -1000 }),
      withTake(bookLine("v3"), { ms: 1000 }),
    ]
    const list = await proveForReal(cells, [MAIN], {}, { driver: "programme" })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["v1", 0], ["v3", 3]])
  })

  const hiddenSection = () => [
    withTake(sectionLine("a", 0, 3), { ms: 2000 }),
    withTake(sectionLine("b", 3, 6, { hidden: true } as Partial<CellData>), { ms: 4000 }),
    withTake(sectionLine("c", 6, 9), { ms: 1000 }),
  ]

  it("a hidden line's original, ticked, is not played, as Play does not play it: the line after it follows straight on", async () => {
    const list = await proveForReal(hiddenSection(), [MAIN], { includeOriginal: true }, { driver: "programme", sourceSec: 9 })
    expect(list.clips.map((c) => [c.cellId, Boolean(c.original), c.startSec, c.endSec])).toEqual([
      ["a", false, 0, 2], ["c", false, 2, 3],
    ])
  })

  it("…and it is never kept as silence: a hidden line is not a line with nothing to play, it is not laid out", async () => {
    const list = await proveForReal(hiddenSection(), [MAIN], { keepSilentLines: true }, { driver: "programme", sourceSec: 9 })
    expect(list.lines.find((l) => l.cellId === "b")).toMatchObject({ state: "hidden", startSec: null, endSec: null })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["a", 0], ["c", 2]])
  })

  const importedRecording = () => [
    withTake(sectionLine("a", 0, 3), { ms: 4000 }),
    sectionLine("b", 3, 5),
    withTake(sectionLine("c", 5, 8), { ms: 1000 }),
  ]

  it("an imported recording, the original out and the line it alone plays kept as silence: every take where Play plays it", async () => {
    const list = await proveForReal(importedRecording(), [MAIN], { keepSilentLines: true }, { driver: "programme", sourceSec: 8 })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["a", 0], ["c", 6]])
    expect(list.lines.find((l) => l.cellId === "b")).toMatchObject({ state: "silent", startSec: 4, endSec: 6 })
  })

  it("…ticked, it plays where nothing is recorded, as Play plays it there", async () => {
    const list = await proveForReal(importedRecording(), [MAIN], { includeOriginal: true }, { driver: "programme", sourceSec: 8 })
    expect(list.clips.map((c) => [c.cellId, Boolean(c.original), c.startSec, c.endSec])).toEqual([
      ["a", false, 0, 4], ["b", true, 4, 6], ["c", false, 6, 7],
    ])
  })
})

// ── Where Play and the list part ways ───────────────────────────────────────

describe("where Play and the list part ways, on purpose", () => {
  /** One recording uploaded for three verses: each verse holds a take of its
   *  own over the same stored file, untrimmed (bulk upload, AQU-981). */
  const chapterRecording = (line: (id: string) => CellData) =>
    ["v1", "v2", "v3"].map((id) => withTake(line(id), { ms: 9000, url: "frontier-audio://audio-range-1700000000-gen3.mp3" }))

  // AQU-2500 (review finding 1, a Play bug): Play plays a recording that covers
  // several lines once per line. When Play is fixed, Play's run here is the
  // list's, and these two tests become proofs like the rest.
  it("AQU-2500: a recording that covers several lines: Play following the recordings plays it once per line; the list holds it once", async () => {
    const cells = chapterRecording((id) => bookLine(id))
    const play = await playForReal(cells, [MAIN], { driver: "programme" })
    // What Play does: three lines of 9 s each, 27 s of the same 9 s.
    expect(play.sounds.map((s) => [s.cellId, s.fromSec, s.toSec])).toEqual([["v1", 0, 9], ["v2", 9, 18], ["v3", 18, 27]])
    expect(play.endedAtSec).toBe(27)
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["v1", 0, 9]])
    expect(list.totalSec).toBe(9)
    expect(list.lines.map((l) => [l.cellId, l.state, l.sharedWith ?? null, l.startSec, l.endSec])).toEqual([
      ["v1", "plays", null, 0, 9], ["v2", "shared", "v1", 0, 9], ["v3", "shared", "v1", 0, 9],
    ])
  })

  it("AQU-2500: …and following the source Play starts it again at every line, over itself; the list holds it once", async () => {
    const cells = chapterRecording((id) => timedLine(id, { v1: 0, v2: 3, v3: 6 }[id]!, { v1: 3, v2: 6, v3: 9 }[id]!))
    const planner = playFollowingSource(cells, [MAIN], 16)
    expect(planner.fired.map((f) => [f.cellId, f.atSec])).toEqual([["v1", 0], ["v2", 3], ["v3", 6]])
    const film = await playForReal(cells, [MAIN], { driver: "film", untilSec: 16 })
    expect(film.sounds.map((s) => [s.cellId, Number(s.fromSec.toFixed(2))])).toEqual([["v1", 0], ["v2", 3], ["v3", 6]])
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["v1", 0, 9]])
  })

  // AQU-2488 (review, Nov 9): the limit of the rule in
  // lib/timeline/shared-recording. Nothing stored tells a sound reused on two
  // neighbouring lines from one recording made for both, so it is taken as
  // one, and written once. Play plays it at both (here rightly: the two do not
  // overlap). A line between them without it would make them two placements.
  it("the same sound on two neighbouring lines, ten seconds apart: Play plays both; the list takes it as one recording over both", async () => {
    const crowd = "frontier-audio://audio-lib-1700000000-crowd.wav"
    const cells = [withTake(timedLine("c1", 10, 11), { ms: 1000, url: crowd }), withTake(timedLine("c2", 20, 21), { ms: 1000, url: crowd })]
    const film = await playForReal(cells, [MAIN], { driver: "film", untilSec: 22 })
    expect(film.sounds.map((s) => [s.cellId, Number(s.fromSec.toFixed(2))])).toEqual([["c1", 10], ["c2", 20]])
    expect(buildAsHeardList({ cells, timing: "source", tracks: [MAIN] }).clips.map((c) => [c.cellId, c.startSec])).toEqual([["c1", 10]])
  })

  // AQU-2500 (review finding 8, a Play bug).
  it("AQU-2500: a line with no times in a file that has them: Play fires its take at 0:00; the list leaves it out and says so", () => {
    const cells = [withTake(timedLine("a", 5, 7), { ms: 1000 }), withTake(bookLine("loose"), { ms: 1000 })]
    const play = playFollowingSource(cells, [MAIN], 8)
    expect(play.fired.map((f) => [f.cellId, f.atSec])).toEqual([["loose", 0], ["a", 5]])
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    expect(list.clips.map((c) => c.cellId)).toEqual(["a"])
    expect(list.lines.find((l) => l.cellId === "loose")?.state).toBe("no-place")
  })

  // AQU-2500 (found by this proof, Nov 9; the review suspected it): under its
  // imported recording, a take dragged past the end of its own section never
  // sounds. The section after it is planned when the recording reaches it,
  // and that plan replaces the arm the dragged take was waiting on.
  it("AQU-2500: under the imported recording, a take dragged past the end of its own section never sounds in Play; the list places it", async () => {
    const cells = [
      withTake(sectionLine("a", 0, 3), { ms: 1000, offsetMs: 3500 }),
      withTake(sectionLine("b", 3, 6), { ms: 1000, offsetMs: 1000 }),
    ]
    const play = await playForReal(cells, [MAIN], { driver: "recording", sourceSec: 6 })
    expect(play.sounds.filter((s) => s.cellId).map((s) => [s.cellId, Number(s.fromSec.toFixed(2))])).toEqual([["b", 4]])
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["a", 3.5], ["b", 4]])
    // Under a film it does sound, where the list has it.
    await proveForReal(cells, [MAIN], {}, { driver: "film" })
  })

  // AQU-2500 (found by this proof, Nov 9): …and the last section's end stops
  // everything, so a take still sounding there is cut off.
  it("AQU-2500: under the imported recording, a take running past the last section is cut where the recording ends; the list keeps it whole", async () => {
    const cells = [withTake(sectionLine("a", 0, 3), { ms: 1000 }), withTake(sectionLine("b", 3, 6), { ms: 4000 })]
    const play = await playForReal(cells, [MAIN], { driver: "recording", sourceSec: 6 })
    expect(play.sounds.filter((s) => s.cellId === "b").map((s) => [s.fromSec, s.toSec])).toEqual([[3, 6]])
    expect(play.endedAtSec).toBe(6)
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    expect(list.clips.find((c) => c.cellId === "b")).toMatchObject({ startSec: 3, endSec: 7 })
    expect(list.totalSec).toBe(7)
  })

  // E5 with E6 (Sam, Nov 9): the original is out unless ticked, and then a
  // line only the original plays has nothing to play: following the
  // recordings it is left out and the lines after it close up. Play has no
  // such choice — its Source speaker mutes the original but moves nothing.
  it("following the recordings, with the original out, a line only the original plays is left out; Play plays the original there", async () => {
    const cells = [withTake(sectionLine("a", 0, 3), { ms: 4000 }), sectionLine("b", 3, 5), withTake(sectionLine("c", 5, 8), { ms: 1000 })]
    const play = await playForReal(cells, [MAIN], { driver: "programme", sourceSec: 8 })
    // (AQU-2501 at the merge with AQU-2488) To the hundredth, as the proof
    // holds every moment (TOL_SEC): the programme takes a line within 3 ms of
    // its end as ended (play-queue, SAME_MOMENT_SEC), so line c starts at
    // 5.999. What this holds is that Play plays line b's two seconds of the
    // original first — 6, where the list has 4.
    expect(play.sounds.filter((s) => s.cellId).map((s) => [s.cellId, Math.round(s.fromSec * 100) / 100])).toEqual([["a", 0], ["c", 6]])
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["a", 0], ["c", 4]])
    expect(list.lines.find((l) => l.cellId === "b")?.state).toBe("left-out")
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

  // AQU-2488 (review, Nov 9): Play's choice, kept apart on purpose. On a file
  // with times following its recordings, Play gives a take nobody has
  // measured no window, so that line plays nothing (and, with nothing to
  // play, is skipped). The export measures it by decoding (run.ts,
  // `measureTakes`) and plays it, at its measured length.
  it("on a file with times following the recordings, Play plays nothing for a take nobody measured; the export measures it and plays it", async () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 1000 }),
      withTake(timedLine("b", 2, 4), { ms: 0, unmeasured: true }),
      withTake(timedLine("c", 4, 6), { ms: 1000 }),
    ]
    const play = await playForReal(cells, [MAIN], { driver: "programme", lengths: { [cells[1].attachments![takeId("b", undefined)].url]: 1.5 } })
    expect(play.sounds.map((s) => [s.cellId, s.fromSec])).toEqual([["a", 0], ["c", 1]])
    const before = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    expect(before.unmeasured.map((u) => u.cellId)).toEqual(["b"])
    // As the export hands it in once it has decoded the take: 1.5 s long.
    const measured = cells.map((c) => c.id !== "b" ? c : {
      ...c, attachments: { ...c.attachments, [takeId("b", undefined)]: { ...c.attachments![takeId("b", undefined)], durationMs: 1500 } },
    } as CellData)
    const list = buildAsHeardList({ cells: measured, timing: "recordings", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.endSec])).toEqual([["a", 0, 1], ["b", 1, 2.5], ["c", 2.5, 3.5]])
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
