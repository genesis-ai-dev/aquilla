// AQU-2503 (third review, Nov 10): WHEN THE LIST OF LINES CHANGES WHILE A RUN
// GOES, THE QUEUE FINDS ITS PLACE AGAIN BY THE LINE ITSELF — one routine for
// every change (play-queue `placeInLines`). The line playing is known by its
// id: if it is still there, that is where the run is; if it is gone, Play
// moves on to the first line after it that is still there; with none, the run
// ends as any run ends. Next, Previous, Space and the strip read that one
// place.
//
// The whole table, run through the real queue and, in the Media view, the
// real bottom strip:
//   {hide, show, remove}
//   × {a line above, the playing line, a line below, the last line, the only
//      line, two at once}
//   × {follows recordings, follows source (one imported recording), follows
//      source (each line its own clip)}
//   × {playing, paused, loading}
//   × {Media view (the strip hands the queue its new lines), Text view (no
//      strip: only what the workspace publishes reaches the queue)}
// For each cell: what the run is on straight after the change and what is
// heard when that line ends, and whether Play all is told the run ran out;
// what Next does; what Previous does; what Space does. A
// Show of "the playing line" or of "the only line" cannot happen (a hidden
// line is never the one playing), so those cells are not in the table.
//
// In the Media view the strip is handed the lines as the workspace hands them
// (no hidden or removed line) before the workspace publishes which are gone,
// the order the app runs them in (a child's effect runs before its parent's),
// and Space, Previous and Next are the strip's. In the Text view the strip is
// unmounted before the change, and Space, Previous and Next are the transport
// calls its buttons make. Each of the four checks starts again from the
// change, so none hides another (a press re-reads the place it lands on).
//
// AQU-2501 (merged, review of the merge): the "follows recordings" column is
// run twice — with no audio context, its takes on players (the fallback with
// no Web Audio), and with one, its takes the app's own clips played from
// memory on the audio clock, as the app plays them at 1×.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { TooltipProvider } from "@/components/ui/tooltip"

/** (Memory column) takes whose bytes are held back, by line, until `releaseBytes`. */
const bytesHeld = vi.hoisted(() => ({ lines: new Set<string>(), waiting: [] as (() => void)[] }))
vi.mock("@/lib/audio/upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeCellAudioPresent: async () => "unknown",
  getCellAudioStreamUrl: async () => null,
  // A take's bytes name it (the stand-in decodes them back to its line).
  fetchCellAudio: async (args: { audioId: string }) => {
    if (bytesHeld.lines.has(/audio-([a-z0-9]+)-/.exec(args.audioId)?.[1] ?? "")) await new Promise<void>((r) => bytesHeld.waiting.push(r))
    return new TextEncoder().encode(args.audioId)
  },
}))
vi.mock("@/lib/audio/bytes-cache", () => ({
  audioCacheGet: async () => null,
  audioCachePut: async () => undefined,
  audioCacheHas: async () => false,
  audioCacheGetRange: async () => null,
}))
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: null, loading: false }),
}))
// The lines arrive with their takes; nothing is fetched.
vi.mock("@/hooks/useFileAudioAttachments", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/useFileAudioAttachments")>()
  return { ...actual, useFileAudioAttachments: () => ({ byCellId: new Map(), hasLoaded: true }) }
})

import { VoicePlaybackBar } from "@/components/voice/VoicePlaybackBar"
import { getQueueState, onQueueRanOut, pauseQueue, placeInLines, resumeQueue, setQueueAudibility, setQueueLayerTrackSlots, setQueueLinesGone, setQueueTargetSlots, setQueueTimingMode, skipBack, skipForward, stopQueue } from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { CellStore } from "@/hooks/useActiveCellStore"
import type { FrontierSession } from "@/lib/frontier/types"
import { mergeCellsDelta } from "@/lib/sync/cells-cache"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { createLiveApplier, type AppliedEventFrame } from "@/lib/sync/live-apply"
import { linesGoneIn } from "@/lib/timeline/media-lines"
import { carryPlayAllOn } from "@/lib/timeline/chapter-pick"
import { HOLD_SAYS_LOADING_MS } from "./hold-rules"
import { advanceQueueAudioClock, queueAudioNow, queueSources, withQueueAudioContext } from "./__fixtures__/queue-audio-context"

/** The memory column is running: takes are the app's own clips, from memory. */
let fromMemory = false
const releaseBytes = () => {
  bytesHeld.lines.clear()
  for (const r of bytesHeld.waiting.splice(0)) r()
}

/** An audio element. `defer` holds a clip's bytes back — the queue says
 *  "loading" until `makeReady`. */
class FakeAudio {
  static instances: FakeAudio[] = []
  static defer: (src: string) => boolean = () => false
  src: string
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  currentTime = 0
  duration = 600
  readyState = 4
  preload = ""
  error = null
  deferred: boolean
  onended: null | (() => void) = null
  onerror: null | (() => void) = null
  ontimeupdate: null | (() => void) = null
  onloadedmetadata: null | (() => void) = null
  ondurationchange: null | (() => void) = null
  onpause: null | (() => void) = null
  onplay: null | (() => void) = null
  onplaying: null | (() => void) = null
  oncanplay: null | (() => void) = null
  private held: (() => void)[] = []
  private listeners = new Map<string, Set<() => void>>()
  constructor(src = "") {
    this.src = src
    this.deferred = FakeAudio.defer(src)
    if (this.deferred) this.readyState = 0
    FakeAudio.instances.push(this)
    if (!this.deferred) queueMicrotask(() => this.onloadedmetadata?.())
  }
  async play(): Promise<void> {
    if (this.deferred) await new Promise<void>((resolve) => this.held.push(resolve))
    if (this.src === "") return
    this.paused = false
    this.onplay?.()
  }
  pause(): void {
    if (this.paused) return
    this.paused = true
    this.onpause?.()
  }
  makeReady(): void {
    if (!this.deferred) return
    this.deferred = false
    this.readyState = 4
    this.onloadedmetadata?.()
    this.oncanplay?.()
    this.emit("canplay")
    for (const resolve of this.held.splice(0)) resolve()
  }
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
    if (!this.deferred && (type === "canplay" || type === "seeked")) queueMicrotask(() => this.emit(type))
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn)
  }
  private emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn()
  }
  tick(t: number): void {
    this.currentTime = t
    this.ontimeupdate?.()
  }
}

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0))
  })
}
const SESSION = { jwt: "t", username: "dev", createdAt: "" } as unknown as FrontierSession
const CLIP = "http://audio.test/clip.mp3"
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"
const takePlayers = (id: string) => FakeAudio.instances.filter((a) => a.src.includes(`take-${id}.`))
/** Line `id`'s take sounding from memory now: started, not stopped, not over. */
const memorySounding = (id: string) => {
  const now = queueAudioNow()
  return queueSources.filter((s) => s.buffer?.line === id && s.started != null && s.started.when <= now + 0.02 &&
    (s.stopsAt == null || s.stopsAt > now) && now < s.started.when + s.started.duration)
}
const sounding = (id: string): unknown[] => fromMemory ? memorySounding(id) : takePlayers(id).filter((a) => !a.paused)
type Timing = "recordings" | "source" | "clips"
/** Following the source, "clips": each line its own clip (fourth review,
 *  finding 6) — the run opens the next line's clip, never playing one on. */
const clipUrl = (id: string) => `http://audio.test/clip-${id}.mp3`
/** The element playing line `id`'s part of the recording: the one shared
 *  recording, or the line's own clip. */
const clip = (id?: string) => {
  const url = timing === "clips" && id ? clipUrl(id) : CLIP
  return [...FakeAudio.instances].reverse().find((a) => a.src === url)
}
/** Following the source: 5 s sections of an imported recording — one shared
 *  by every line, or each line's own clip — each line with a 2 s take at its
 *  start. Following the recordings: lines laid end to end, each its 2 s take. */
function line(id: string, n: number, timing: Timing): CellData {
  const takeId = `audio-${id}-1700000000-take.wav`
  const source = timing !== "recordings"
  // (Memory column) one of the app's own clips: played from memory.
  const takeUrl = fromMemory && !source ? `frontier-audio://${takeId}` : `http://audio.test/take-${id}.wav`
  return {
    id, fileId: "f1", original: "", translated: "", cellLabel: `Line ${id}`,
    medium: source ? "media" : "text",
    startTime: n * 5, endTime: n * 5 + 5,
    selectedAudioId: takeId,
    attachments: {
      [takeId]: { type: "audio", url: takeUrl, durationMs: 2000 },
      ...(timing === "source" ? { [SOURCE_ID]: { type: "audio", url: CLIP } } : {}),
      ...(timing === "clips" ? { [`audio-f1-1690000000-${id}.mp3`]: { type: "audio", url: clipUrl(id) } } : {}),
    },
  } as unknown as CellData
}

type Action = "hide" | "show" | "remove"
type Which = "above" | "playing" | "below" | "last" | "only" | "two"
type When = "playing" | "paused" | "loading"
type View = "media" | "text"

/** Each row: the run's lines, the line playing, and the lines changed. A Show
 *  brings back lines hidden earlier in the same run. */
const ROWS: Record<Action, Partial<Record<Which, { lines: string[]; playing: string; changed: string[] }>>> = {
  hide: {
    above: { lines: ["l1", "l2", "l3", "l4"], playing: "l3", changed: ["l1"] },
    playing: { lines: ["l1", "l2", "l3", "l4"], playing: "l2", changed: ["l2"] },
    below: { lines: ["l1", "l2", "l3", "l4"], playing: "l2", changed: ["l3"] },
    last: { lines: ["l1", "l2", "l3", "l4"], playing: "l4", changed: ["l4"] },
    only: { lines: ["l1"], playing: "l1", changed: ["l1"] },
    two: { lines: ["l1", "l2", "l3", "l4"], playing: "l2", changed: ["l2", "l3"] },
  },
  remove: {
    above: { lines: ["l1", "l2", "l3", "l4"], playing: "l3", changed: ["l1"] },
    playing: { lines: ["l1", "l2", "l3", "l4"], playing: "l2", changed: ["l2"] },
    below: { lines: ["l1", "l2", "l3", "l4"], playing: "l2", changed: ["l3"] },
    last: { lines: ["l1", "l2", "l3", "l4"], playing: "l4", changed: ["l4"] },
    only: { lines: ["l1"], playing: "l1", changed: ["l1"] },
    two: { lines: ["l1", "l2", "l3", "l4"], playing: "l2", changed: ["l2", "l3"] },
  },
  show: {
    above: { lines: ["l1", "l2", "l3", "l4"], playing: "l3", changed: ["l2"] },
    below: { lines: ["l1", "l2", "l3", "l4"], playing: "l2", changed: ["l3"] },
    last: { lines: ["l1", "l2", "l3", "l4"], playing: "l3", changed: ["l4"] },
    two: { lines: ["l1", "l2", "l3", "l4"], playing: "l2", changed: ["l3", "l4"] },
  },
}

/** What the rule says, worked out from the row alone. */
function expected(action: Action, row: { lines: string[]; playing: string; changed: string[] }) {
  const left = action === "show" ? row.lines : row.lines.filter((id) => !row.changed.includes(id))
  const at = row.lines.indexOf(row.playing)
  const on = left.includes(row.playing) ? row.playing : (row.lines.slice(at + 1).find((id) => left.includes(id)) ?? null)
  const i = on ? left.indexOf(on) : -1
  return {
    left,
    on,
    before: i > 0 ? left[i - 1] : null,
    after: i >= 0 && i < left.length - 1 ? left[i + 1] : null,
  }
}

const cells: { [id: string]: CellData } = {}
let timing: Timing = "source"
const linesOf = (ids: readonly string[]) => ids.map((id) => cells[id])

/** The strip, with the app's tooltip provider on every render. */
const strip = (ids: readonly string[], startCellId?: string) => (
  <TooltipProvider delay={0}><VoicePlaybackBar
    variant="strip"
    cells={linesOf(ids)}
    projectId="p1"
    session={SESSION}
    settings={undefined}
    freeTiming={timing === "recordings"}
    startCellId={startCellId ?? null}
  /></TooltipProvider>
)

/** What the workspace publishes: these lines are gone from their file. */
const publishGone = (gone: readonly string[]) => setQueueLinesGone(({ id }) => gone.includes(id))

/** End what is on now: following the source, its section of the recording
 *  (its take first comes in at the section's start); following the recordings,
 *  its take. */
async function playOut(id: string): Promise<void> {
  const n = Number(id.slice(1)) - 1
  if (timing !== "recordings") {
    if (clip(id)!.currentTime < n * 5 + 0.01) {
      clip(id)!.tick(n * 5 + 0.01)
      await settle()
    }
    expect(sounding(id), `${id}'s take comes in`).toHaveLength(1)
    clip(id)!.tick(n * 5 + 5.01)
    await settle()
  } else if (fromMemory) {
    // On the audio clock: it is moved on past the take's end.
    const take = memorySounding(id).at(-1)
    expect(take, `${id}'s take plays`).toBeDefined()
    advanceQueueAudioClock(take!.started!.when + take!.started!.duration - queueAudioNow() + 0.005)
    await settle()
  } else {
    const take = takePlayers(id).filter((a) => !a.paused).at(-1)
    expect(take, `${id}'s take plays`).toBeDefined()
    take!.tick(2)
    await settle()
  }
}

beforeEach(() => {
  // The workspace's last answer about which lines are gone outlives a run
  // (hidden lines' design: it publishes on every change): reset per test.
  setQueueLinesGone(() => false)
  releaseBytes()
  FakeAudio.instances = []
  FakeAudio.defer = () => false
  vi.stubGlobal("Audio", FakeAudio)
  setQueueAudibility({ source: true, target: true })
})
afterEach(() => {
  setQueueLinesGone(() => false)
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.unstubAllGlobals()
})

describe("placeInLines: the one answer", () => {
  it("finds the line playing by its id, wherever it is now", () => {
    expect(placeInLines([{ id: "a" }, { id: "b" }, { id: "c" }], [{ id: "b" }, { id: "c" }], "c")).toEqual({ index: 1, moved: false })
  })
  it("when it is gone, the first line after it that is still there", () => {
    expect(placeInLines([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], [{ id: "a" }, { id: "d" }], "b")).toEqual({ index: 1, moved: true })
  })
  it("with none after it, none", () => {
    expect(placeInLines([{ id: "a" }, { id: "b" }], [{ id: "a" }], "b")).toEqual({ index: -1, moved: true })
  })
})

const CELLS: [Action, Which, Timing, When, View][] = []
for (const action of ["hide", "show", "remove"] as const) {
  for (const which of ["above", "playing", "below", "last", "only", "two"] as const) {
    if (!ROWS[action][which]) continue
    for (const t of ["recordings", "source", "clips"] as const) {
      for (const when of ["playing", "paused", "loading"] as const) {
        for (const view of ["media", "text"] as const) CELLS.push([action, which, t, when, view])
      }
    }
  }
}

function cellTable(action: Action, which: Which, t: Timing, when: When, view: View): void {
  const row = ROWS[action][which]!
  const want = expected(action, row)

  /** Start the run on the line playing, in the state the cell names, and
   *  (for a Show) hide the lines to be shown, in the same view. Returns the
   *  strip's rerender, or null in the Text view. */
  async function arrange(): Promise<{ rerender: (ui: React.ReactElement) => void } | null> {
    timing = t
    setQueueTimingMode(t === "recordings" ? "audioFirst" : "dubbing")
    for (const id of row.lines) cells[id] = line(id, Number(id.slice(1)) - 1, t)
    if (when === "loading") {
      // Following the source the recording is the master (the shared one, or
      // the line's own clip); following the recordings the line's own take is
      // — on a player, or (the memory column) its bytes still to come.
      if (fromMemory) bytesHeld.lines.add(row.playing)
      else FakeAudio.defer = t === "source" ? (src) => src === CLIP
        : t === "clips" ? (src) => src === clipUrl(row.playing)
        : (src) => src.includes(`take-${row.playing}.`)
    }
    const { rerender, unmount } = render(strip(row.lines, row.playing))
    await settle()
    const pressedAt = performance.now()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    if (when === "loading" && t === "recordings") {
      // AQU-2501 (merged): following the recordings a line whose take is not
      // ready HOLDS — "playing" until the hold has lasted HOLD_SAYS_LOADING_MS,
      // then "loading" — and its take has not started. (Review of the merge,
      // note 1): which of the two, by how long the hold has lasted; only a
      // run slowed to within 50 ms of the threshold cannot tell.
      expect(getQueueState(), "the run holds on its line").toMatchObject({ cellId: row.playing })
      const heldMs = performance.now() - pressedAt
      if (heldMs < HOLD_SAYS_LOADING_MS - 50) expect(getQueueState().kind).toBe("playing")
      else if (heldMs > HOLD_SAYS_LOADING_MS + 50) expect(getQueueState().kind).toBe("loading")
      else expect(["playing", "loading"]).toContain(getQueueState().kind)
      expect(sounding(row.playing), "its take has not started").toHaveLength(0)
    } else {
      expect(getQueueState(), "the run starts on its line").toMatchObject({ kind: when === "loading" ? "loading" : "playing", cellId: row.playing })
    }
    if (when !== "loading" && t !== "recordings") {
      // A second into the line.
      clip(row.playing)!.tick((Number(row.playing.slice(1)) - 1) * 5 + 1)
      await settle()
    }
    if (when === "paused") {
      fireEvent.keyDown(document.body, { key: " ", code: "Space" })
      await settle()
      expect(getQueueState()).toMatchObject({ kind: "paused", cellId: row.playing })
    }
    if (view === "text") unmount()
    if (action === "show") await change(view === "media" ? rerender : null, row.lines.filter((id) => !row.changed.includes(id)), row.changed)
    return view === "media" ? { rerender } : null
  }

  /** The change, as the app makes it: the strip handed the lines as they are
   *  now (Media view), then the workspace publishing which are gone. */
  async function change(rerender: ((ui: React.ReactElement) => void) | null, now: readonly string[], gone: readonly string[]): Promise<void> {
    act(() => {
      if (rerender) rerender(strip(now, row.playing))
      publishGone(gone)
    })
    await settle()
  }

  /** The cell's change. Then, for "loading", the bytes arrive. */
  async function act_(media: { rerender: (ui: React.ReactElement) => void } | null): Promise<void> {
    await change(media?.rerender ?? null, want.left, action === "show" ? [] : row.changed)
    if (when === "loading") {
      releaseBytes()
      for (const a of FakeAudio.instances) a.makeReady()
      FakeAudio.defer = () => false
      await settle()
    }
  }

  const kindAfter = when === "paused" ? "paused" : "playing"

  /** Space, Previous and Next: the strip's own in the Media view; in the Text
   *  view, where no strip is on screen, the transport calls its buttons make. */
  const press = async (key: "space" | "previous" | "next") => {
    if (view === "media") {
      if (key === "space") fireEvent.keyDown(document.body, { key: " ", code: "Space" })
      else fireEvent.click(screen.getByLabelText(key === "next" ? "Next line" : "Previous line"))
    } else {
      await act(async () => {
        if (key === "next") skipForward()
        else if (key === "previous") skipBack()
        else if (getQueueState().kind === "playing") pauseQueue()
        else await resumeQueue()
      })
    }
    await settle()
  }

  it("the run is on the right line, and the right line is heard when it ends", async () => {
    const media = await arrange()
    // Fourth review (Nov 10), finding 6: Play all is told when the run runs
    // out (so it carries on into the next chapter), and whether it was
    // playing — and only then.
    const ranOut: boolean[] = []
    const off = onQueueRanOut((_ctx, run) => ranOut.push(run.playing))
    await act_(media)
    off()
    for (const id of row.changed) if (action !== "show") expect(sounding(id), `${id} is silent`).toHaveLength(0)
    if (!want.on) {
      expect(getQueueState().kind).toBe("idle")
      expect(FakeAudio.instances.filter((a) => !a.paused)).toHaveLength(0)
      expect(ranOut, "Play all is told the run ran out").toEqual([when !== "paused"])
      return
    }
    expect(ranOut, "the run goes on, so Play all is told nothing").toEqual([])
    expect(getQueueState()).toMatchObject({ kind: kindAfter, cellId: want.on })
    if (when === "paused") {
      await press("space")
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: want.on })
    }
    await playOut(want.on)
    if (want.after) {
      expect(getQueueState()).toMatchObject({ kind: "playing", cellId: want.after })
      if (t === "recordings") expect(sounding(want.after), `${want.after} is heard`).toHaveLength(1)
      else {
        clip(want.after)!.tick((Number(want.after.slice(1)) - 1) * 5 + 0.02)
        await settle()
        expect(sounding(want.after), `${want.after} is heard`).toHaveLength(1)
      }
    } else {
      expect(getQueueState().kind).toBe("idle")
    }
  })

  it("Next goes to the line after the right one", async () => {
    await act_(await arrange())
    if (!want.on) return expect(getQueueState().kind).toBe("idle")
    await press("next")
    // (Merged with Sam's Nov 30 rule): Next leaves playback as it was —
    // paused stays paused, on the new line.
    if (want.after) expect(getQueueState()).toMatchObject({ kind: kindAfter, cellId: want.after })
    else expect(getQueueState().kind, "Next from the last line ends the run").toBe("idle")
  })

  it("Previous goes to the line before the right one", async () => {
    await act_(await arrange())
    if (!want.on) return expect(getQueueState().kind).toBe("idle")
    await press("previous")
    // (Merged with Previous as Spotify does it, Sam Nov 30): a second into
    // the line (the source and clips columns), Previous starts the right line
    // again, and pressed again goes to the line before it. (A run moved on
    // from a line hidden or removed is at the start of the line after it.)
    const movedOn = action !== "show" && row.changed.includes(row.playing)
    if (t !== "recordings" && when !== "loading" && !movedOn) {
      expect(getQueueState()).toMatchObject({ cellId: want.on })
      await press("previous")
    }
    // With no line before it, Previous stays where it is.
    expect(getQueueState()).toMatchObject({ cellId: want.before ?? want.on })
  })

  it("Space pauses or resumes the right line, and never starts again from the top", async () => {
    await act_(await arrange())
    if (!want.on) return expect(getQueueState().kind).toBe("idle")
    await press("space")
    expect(getQueueState()).toMatchObject({ kind: kindAfter === "playing" ? "paused" : "playing", cellId: want.on })
    await press("space")
    expect(getQueueState()).toMatchObject({ kind: kindAfter, cellId: want.on })
  })
}

describe.each(CELLS)("%s %s, following the %s, %s, in the %s view", cellTable)

// …and the "follows recordings" column with an audio context: its takes from
// memory on the audio clock, as at 1× in the app ("loading": the take's bytes
// held back until the change is made).
describe.each(CELLS.filter(([, , t]) => t === "recordings"))("%s %s, following the %s (takes from memory), %s, in the %s view", (...cell) => {
  withQueueAudioContext({
    decode: (bytes) => ({ duration: 2, line: /audio-([a-z0-9]+)-/.exec(new TextDecoder().decode(bytes))?.[1] ?? "" }),
  })
  beforeEach(() => { fromMemory = true })
  afterEach(() => { fromMemory = false })
  cellTable(...cell)
})

// Third review (Nov 10), finding 1: "if there is none, the run ends the way a
// run normally ends" — in a book during Play all, that is going on into the
// next chapter, which the workspace does when the run tells it it ran out,
// finding the chapter from the run's lines. Fourth review, finding 10: a run
// that was paused follows the same rule — Play all is told, and that it was
// paused, so the next chapter opens paused on its first line.
describe.each(["recordings", "source"] as const)("the last line gone, following the %s: the run ends as any run ends", (t) => {
  async function playLast(ids: string[]) {
    timing = t
    setQueueTimingMode(t === "recordings" ? "audioFirst" : "dubbing")
    for (const id of ids) cells[id] = line(id, Number(id.slice(1)) - 1, t)
    render(strip(ids, ids.at(-1)))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: ids.at(-1) })
  }

  it.each([["the only verse of its chapter", ["l1"]], ["the last verse", ["l1", "l2"]]])("%s hidden while it plays: Play all is told the run ran out, with the run's lines", async (_name, ids) => {
    const ranOut: [string[], boolean][] = []
    const off = onQueueRanOut((ctx, run) => ranOut.push([ctx.cells.map((c) => c.id), run.playing]))
    await playLast(ids)
    act(() => publishGone([ids.at(-1)!]))
    await settle()
    off()
    expect(getQueueState().kind).toBe("idle")
    expect(ranOut).toEqual([[ids, true]])
  })

  it.each([["the only verse of its chapter", ["l1"]], ["the last verse", ["l1", "l2"]]])("%s hidden while paused: Play all is told the run ran out, paused", async (_name, ids) => {
    const ranOut: [string[], boolean][] = []
    const off = onQueueRanOut((ctx, run) => ranOut.push([ctx.cells.map((c) => c.id), run.playing]))
    await playLast(ids)
    fireEvent.keyDown(document.body, { key: " ", code: "Space" })
    await settle()
    act(() => publishGone([ids.at(-1)!]))
    await settle()
    off()
    expect(getQueueState().kind).toBe("idle")
    expect(ranOut).toEqual([[ids, false]])
  })
})

// Browser pass (Nov 10), 11b and 11d: while another file opens, the workspace
// still has the book's chapters to hand for a moment. A run of the book that
// ended then went on into its next chapter, which played for a fifth of a
// second before the new file's timing stopped it. Play all carries on into
// the next chapter of the book that is open (the workspace's own call,
// lib/timeline/chapter-pick `carryPlayAllOn`).
describe("Play all carries on into the next chapter of the book that is open", () => {
  const CHAPTERS = [{ key: "1", cellIds: ["l1", "l2"] }, { key: "2", cellIds: ["l3", "l4"] }]

  async function playOutChapterOne(openFileId: string) {
    timing = "recordings"
    setQueueTimingMode("audioFirst")
    for (const id of ["l1", "l2", "l3", "l4"]) cells[id] = line(id, Number(id.slice(1)) - 1, "recordings")
    const book = { fileId: openFileId, chapters: CHAPTERS, cells: linesOf(["l1", "l2", "l3", "l4"]) }
    const off = onQueueRanOut((ctx, ran) => { carryPlayAllOn(book, ctx, ran) })
    render(strip(["l1", "l2"], "l1"))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    await playOut("l1")
    await playOut("l2")
    off()
  }

  it("the book open: chapter 2 plays", async () => {
    await playOutChapterOne("f1")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l3" })
    expect(sounding("l3")).toHaveLength(1)
  })

  it("another file open: the run ends there, and nothing of chapter 2 plays", async () => {
    await playOutChapterOne("f2")
    expect(getQueueState().kind).toBe("idle")
    expect(sounding("l3")).toHaveLength(0)
  })
})

// The run's lines are what it was handed less those gone, and a re-flow that
// changes no line (a track added, or made a layer, while Play runs) keeps what
// it was handed: a line hidden meanwhile is still heard once shown again.
describe("following the recordings, a track change while a line is hidden (Text view)", () => {
  afterEach(() => {
    setQueueTargetSlots([])
    setQueueLayerTrackSlots([])
  })

  it("the line shown again afterwards is still heard", async () => {
    timing = "recordings"
    setQueueTimingMode("audioFirst")
    for (const id of ["l1", "l2", "l3"]) cells[id] = line(id, Number(id.slice(1)) - 1, "recordings")
    const { unmount } = render(strip(["l1", "l2", "l3"], "l1"))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    unmount()
    act(() => publishGone(["l2"]))
    act(() => setQueueTargetSlots(["recording", "music-track"]))
    act(() => setQueueLayerTrackSlots(["music-track"]))
    act(() => publishGone([]))
    await settle()
    await playOut("l1")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l2" })
    expect(sounding("l2")).toHaveLength(1)
  })
})

// Fourth review (Nov 10), finding 6: one cell with the change fed through the
// real cell store, as the workspace feeds it (lib/timeline/media-lines
// `linesGoneIn`), not a stand-in. While the file is read again the workspace
// publishes nothing (finding 2; pinned in ProjectWorkspace.hiddenLines.test.ts),
// so the line playing plays on until the read is done.
describe("fed through the real cell store, following the source, playing, in the Text view", () => {
  const sourceRow = (cellId: string, sequenceIndex: number): CellRow => ({
    cellId, side: "source", targetLang: "", value: cellId, valueHtml: null, type: null, canonicalRef: null,
    anchorCellId: null, eventId: `source-${cellId}`, sourceEventId: null, lastEditor: "alice", lastEditAt: 1,
    validated: false, wordCount: 1, endorsementCount: 0, sequenceIndex,
  }) as CellRow
  const rowsOf = (ids: readonly string[]) => ids.map((id) => sourceRow(id, Number(id.slice(1)) - 1))

  /** Play all on line 2 of `ids`, a second in, the strip gone (the Text view),
   *  with the store holding the file and the workspace's answer published. */
  async function playLine2(ids: readonly string[]) {
    timing = "source"
    setQueueTimingMode("dubbing")
    for (const id of ids) cells[id] = line(id, Number(id.slice(1)) - 1, "source")
    const store = new CellStore()
    store.reset("p1", "f1")
    store.replaceRows(rowsOf(ids), { full: true })
    // As the workspace publishes, with `open` the file open in it: only while
    // the store positively holds that file, about it.
    let open = "f1"
    const publish = () => act(() => {
      const told = linesGoneIn(store, { openFileId: open, heardHidden: new Set(), heardFileId: null })
      if (told) setQueueLinesGone(told.isGone, told.files)
    })
    const { unmount } = render(strip(ids, "l2"))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    clip()!.tick(6)
    await settle()
    unmount()
    publish()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l2" })
    expect(sounding("l2")).toHaveLength(1)
    return { store, publish, openFile: (fileId: string) => { open = fileId } }
  }

  it("hide the line playing: a re-read changes nothing; once the store knows line 2 is hidden, Play moves on", async () => {
    const ALL = ["l1", "l2", "l3"]
    const { store, publish } = await playLine2(ALL)

    // The file is read again, page by page; nothing is published until it is done.
    store.reset("p1", "f1")
    store.replaceRows(rowsOf(["l1"]), { full: true })
    store.replaceRows(rowsOf(ALL), { full: true })
    publish()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l2" })
    expect(sounding("l2")).toHaveLength(1)

    // Line 2 is hidden here.
    store.applyOptimisticCellHidden("l2", true)
    publish()
    await settle()
    expect(sounding("l2")).toHaveLength(0)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l3" })
  })

  // Fifth review (Nov 10), finding 1: a collaborator's removal arrives as a
  // live frame carrying no rows for the cell, or a refetch delta naming it
  // with none, and the store records neither as removed. The line is gone
  // because the open file no longer holds it.
  it("a collaborator removes the line playing, then a later line: the take stops at once, and the later line is never heard", async () => {
    const ALL = ["l1", "l2", "l3", "l4"]
    const { store, publish } = await playLine2(ALL)

    // A live frame: line 2's rows, none.
    createLiveApplier({ store, revalidateCell: () => {} }).apply({
      t: "event.applied", id: "ev-1", kind: "source.cell.delete", project: "p1", file: "f1", cell: "l2", by: "bob", serverSeq: 7, rows: [],
    } as unknown as AppliedEventFrame)
    publish()
    await settle()
    expect(sounding("l2")).toHaveLength(0)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l3" })

    // A refetch delta: line 4 changed, with no rows.
    const deltaStartSeq = store.getWriteSeq()
    store.replaceRows(store.mergeProtectedRows(mergeCellsDelta(store.toRows(), ["l4"], []), deltaStartSeq).rows, { changedCellIds: ["l4"] })
    publish()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l3" })
    await playOut("l3")
    expect(getQueueState().kind).toBe("idle")
    expect(sounding("l4")).toHaveLength(0)
  })

  // Fifth review (Nov 10), finding 2: Play all goes on playing the file after
  // the person opens another, and the store then holds the other file, which
  // knows nothing of this one's lines. A line hidden here keeps its answer.
  // Browser pass (Nov 10), 11b: the store goes through another file opening
  // as the store hook takes it (pointed at the new file while it still holds
  // this one's rows, then emptied, then the new file's rows), and the
  // workspace is asked at every step.
  it("the playing file's line hidden, then another file opened: the hidden line is not heard", async () => {
    const ALL = ["l1", "l2", "l3", "l4"]
    const { store, publish, openFile } = await playLine2(ALL)
    store.applyOptimisticCellHidden("l3", true)
    publish()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l2" })

    // Another file is opened; Play all plays on.
    openFile("f2")
    store.setRuntime({ projectId: "p1", fileId: "f2" } as never)
    publish()
    store.reset("p1", "f2")
    publish()
    store.replaceRows([sourceRow("m1", 0), sourceRow("m2", 1)], { full: true })
    publish()
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l2" })
    await playOut("l2")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l4" })
    clip("l4")!.tick(15.02)
    await settle()
    expect(sounding("l4")).toHaveLength(1)
    expect(sounding("l3")).toHaveLength(0)
  })
})
