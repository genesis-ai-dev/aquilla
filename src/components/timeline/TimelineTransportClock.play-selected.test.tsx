// Sam, Nov 30: "play selected does not move the playhead along the timeline
// with what is playing." Following the recordings, Play selected runs on a
// clock of its chosen lines alone (the queue's snapshot run), which is not the
// timeline's, so the playhead stood still. It must follow the run: through a
// recorded line, through a silent one, and across the jump to the next chosen
// line, at that line's place on the timeline.
//
// The real queue plays here (fake <audio> elements and fake timers, as the
// queue's own Play selected tests do) and the real playhead clock reads it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { getQueueProgress, setQueueTimingMode, startQueue, stopQueue, type PlayContext } from "@/lib/audio/play-queue"
import { layOutProgramme } from "@/lib/timeline/programme"
import { resetSkipSilentLinesPrefCacheForTests } from "@/lib/store/skip-silent-lines-pref"
import type { CellData } from "@/hooks/useCells"
import { createPlayheadStore } from "./playhead-store"
import { TimelineTransportClock } from "./TimelineTransportClock"

class FakeAudio {
  static instances: FakeAudio[] = []
  private _t = 0
  get currentTime(): number {
    return this._t
  }
  set currentTime(v: number) {
    this._t = v
  }
  duration = 600
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 4
  preload = ""
  error = null
  src: string
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
  oncanplay: (() => void) | null = null
  onplay: (() => void) | null = null
  onpause: (() => void) | null = null
  constructor(src: string) {
    this.src = src
    FakeAudio.instances.push(this)
    queueMicrotask(() => this.onloadedmetadata?.())
  }
  async play(): Promise<void> {
    this.paused = false
    this.onplay?.()
  }
  pause(): void {
    if (this.paused) return
    this.paused = true
    this.onpause?.()
  }
  tick(t: number): void {
    this._t = t
    this.ontimeupdate?.()
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(() => fn())
  }
  removeEventListener(): void {}
}

/** A line of a book with no times; recorded = a take of `takeMs`. */
function bookLine(id: string, text: string, takeMs?: number): CellData {
  const takeId = `audio-${id}-1700000000-take.webm`
  return {
    id, fileId: "f1", original: text, translated: "", medium: "text",
    ...(takeMs != null ? { selectedAudioId: takeId } : {}),
    attachments:
      takeMs != null ? { [takeId]: { type: "audio", url: `http://audio.test/${id}.webm`, durationMs: takeMs } } : {},
  } as unknown as CellData
}

const session = { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"]
/** What Play selected hands the queue (SelectionBar): the chosen lines, and the file's. */
const selected = (cells: CellData[], file: CellData[]): PlayContext => ({
  cells, projectId: "p1", session, snapshot: true, paceLines: file,
})
const dubEl = (id: string): FakeAudio | undefined =>
  [...FakeAudio.instances].reverse().find((a) => a.src.includes(`/${id}.webm`))
const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

// On the timeline: b1 recorded 2 s → [0, 2); b2 unrecorded (the 1.5 s floor)
// → [2, 3.5); b3 recorded 3 s → [3.5, 6.5); b4 unrecorded → [6.5, 8).
const book = () => [
  bookLine("b1", "b1 words", 2_000), bookLine("b2", "b2 words"),
  bookLine("b3", "b3 words", 3_000), bookLine("b4", "b4 words"),
]

function mountClock(file: CellData[]) {
  const store = createPlayheadStore()
  const programme = layOutProgramme(file).programme
  render(
    <TimelineTransportClock
      store={store}
      cellIds={new Set(file.map((c) => c.id))}
      cells={file}
      audioFirst
      programme={programme}
      scrubbingRef={{ current: false }}
      pxPerSec={100}
      follow={false}
      viewportPx={800}
      trackWidthPx={2000}
      scrollRef={{ current: null }}
      scrollTrackTo={() => {}}
    />,
  )
  return { store, programme }
}

beforeEach(() => {
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
  localStorage.removeItem("aq.skip-silent-lines.v1")
  resetSkipSilentLinesPrefCacheForTests()
  vi.useFakeTimers()
  setQueueTimingMode("audioFirst")
})
afterEach(() => {
  act(() => stopQueue())
  setQueueTimingMode("dubbing")
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetSkipSilentLinesPrefCacheForTests()
})

describe("Play selected moves the timeline's playhead with what is playing (Sam, Nov 30)", () => {
  it("the layout the test reads: b1 [0, 2), b2 [2, 3.5), b3 [3.5, 6.5), b4 [6.5, 8)", () => {
    const starts = layOutProgramme(book()).programme.slots.map((s) => [s.cellId, s.startSec, s.slotLenSec])
    expect(starts).toEqual([["b1", 0, 2], ["b2", 2, 1.5], ["b3", 3.5, 3], ["b4", 6.5, 1.5]])
  })

  it("recorded lines that are not next to each other: along b1, then a jump to b3's place and along it", async () => {
    const file = book()
    const { store } = mountClock(file)
    act(() => startQueue(selected([file[0], file[2]], file), 0))
    await wait()
    act(() => dubEl("b1")!.tick(1.2))
    await wait()
    expect(store.sec()).toBeCloseTo(1.2, 2)
    expect(store.transportPlaying()).toBe(true)
    act(() => dubEl("b1")!.tick(2))
    await wait()
    act(() => dubEl("b3")!.tick(1))
    await wait()
    // On the run's own clock this is 3 s; on the timeline, 1 s into b3.
    expect(store.sec()).toBeCloseTo(4.5, 2)
  })

  it("a silent line: the head runs along it for its time", async () => {
    const file = book()
    const { store } = mountClock(file)
    act(() => startQueue(selected([file[1]], file), 0))
    await wait()
    expect(store.sec()).toBeCloseTo(2, 1)
    await wait(1_000)
    expect(store.sec()).toBeGreaterThan(2.7)
    expect(store.sec()).toBeLessThanOrEqual(3.5)
    expect(store.transportPlaying()).toBe(true)
  })

  it("a mix, with a gap: b1, then the silent b2, then the silent b4 past the unchosen b3", async () => {
    const file = book()
    const { store } = mountClock(file)
    act(() => startQueue(selected([file[0], file[1], file[3]], file), 0))
    await wait()
    act(() => dubEl("b1")!.tick(2))
    await wait()
    await wait(700)
    // In the silent b2 ([2, 3.5)), moving.
    expect(store.sec()).toBeGreaterThan(2.4)
    expect(store.sec()).toBeLessThan(3.5)
    await wait(1_000)
    // Past b2's end the run is on b4: its place on the timeline is 6.5, not
    // the run's 3.5 (b1 + b2 laid end to end).
    expect(store.sec()).toBeGreaterThanOrEqual(6.5)
    expect(store.sec()).toBeLessThanOrEqual(8)
  })

  it("only Play selected's run says where it is on its line: Play all, and following the source, never do", async () => {
    const file = book()
    act(() => startQueue({ cells: file, projectId: "p1", session }, 0))
    await wait()
    expect(getQueueProgress().runLine).toBeUndefined()
    act(() => stopQueue())
    setQueueTimingMode("dubbing")
    act(() => startQueue(selected([file[0], file[2]], file), 0))
    await wait()
    expect(getQueueProgress().runLine).toBeUndefined()
  })
})
