// Review (Nov 10), finding 1: a line hidden while it plays stops at once and
// Play moves on — through the REAL bottom strip, its real transport hook and
// the real queue, as the app runs them. Before, a hidden playing line played
// on to its end, the strip said nothing was playing, and Space started again
// from the top.
//
// The app's path when a line is hidden: the workspace hands the strip the
// lines without it, and publishes which lines are gone (setQueueLinesGone)
// — here in both orders. The published list is what moves the queue on: the
// strip hands the queue no lines while the line playing is not among them, so
// a list that lacks it for any other reason (a removal, another chapter) never
// moves the queue (second review, findings 1 and 2).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { TooltipProvider } from "@/components/ui/tooltip"

vi.mock("@/lib/audio/upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeCellAudioPresent: async () => "unknown",
  getCellAudioStreamUrl: async () => null,
}))
vi.mock("@/lib/audio/bytes-cache", () => ({
  audioCacheGet: async () => null,
  audioCachePut: async () => undefined,
}))
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: null, loading: false }),
}))
// The lines arrive with their takes; nothing is fetched.
vi.mock("@/hooks/useFileAudioAttachments", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/useFileAudioAttachments")>()
  return { ...actual, useFileAudioAttachments: () => ({ byCellId: new Map(), hasLoaded: true }) }
})

import { VoicePlaybackBar } from "./VoicePlaybackBar"
import { getQueueState, setQueueLinesGone, setQueueTimingMode, stopQueue, setQueueAudibility } from "@/lib/audio/play-queue"
import { resolveTimelineChapter, scopeCells } from "@/lib/timeline/sequence-timeline"
import type { CellData } from "@/hooks/useCells"
import type { FrontierSession } from "@/lib/frontier/types"

class FakeAudio {
  static instances: FakeAudio[] = []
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
  onended: null | (() => void) = null
  onerror: null | (() => void) = null
  ontimeupdate: null | (() => void) = null
  onloadedmetadata: null | (() => void) = null
  ondurationchange: null | (() => void) = null
  onpause: null | (() => void) = null
  onplay: null | (() => void) = null
  onplaying: null | (() => void) = null
  oncanplay: null | (() => void) = null
  constructor(src = "") {
    this.src = src
    FakeAudio.instances.push(this)
  }
  play(): Promise<void> {
    this.paused = false
    this.onplay?.()
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
    this.onpause?.()
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(): void {}
  tick(t: number): void {
    this.currentTime = t
    this.ontimeupdate?.()
  }
}

/** What the workspace publishes: these lines are gone from their file. */
const goneLines = (ids: readonly string[]) => ({ id }: { id: string }) => ids.includes(id)
const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  })
}
const SESSION = { jwt: "t", username: "dev", createdAt: "" } as unknown as FrontierSession
const CLIP = "http://audio.test/clip.mp3"
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"
const takePlayers = (id: string) => FakeAudio.instances.filter((a) => a.src.includes(`take-${id}`))
const sounding = (id: string) => takePlayers(id).filter((a) => !a.paused && a.src !== "")

/** A line with a 2 s take; `source` gives it a section of an imported recording. */
function line(id: string, start: number, end: number, opts: { source?: boolean; fileId?: string } = {}): CellData {
  const takeId = `audio-${id}-1700000000-take.wav`
  return {
    id, fileId: opts.fileId ?? "f1", original: "", translated: "", cellLabel: `Line ${id}`,
    medium: opts.source ? "media" : "text",
    startTime: start, endTime: end,
    selectedAudioId: takeId,
    attachments: {
      [takeId]: { type: "audio", url: `http://audio.test/take-${id}.wav`, durationMs: 2000 },
      ...(opts.source ? { [SOURCE_ID]: { type: "audio", url: CLIP } } : {}),
    },
  } as unknown as CellData
}

beforeEach(() => {
  // The workspace's last answer about which lines are gone outlives a run
  // (hidden lines' design: it publishes on every change): reset per test.
  setQueueLinesGone(() => false)
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
  setQueueAudibility({ source: true, target: true })
})
afterEach(() => {
  setQueueLinesGone(() => false)
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.unstubAllGlobals()
})

describe.each([
  ["the bottom strip", "strip"],
  ["the audio toolbar's bar", "bar"],
] as const)("%s: a line hidden while it plays (review, finding 1)", (_name, variant) => {
  // The app's tooltip provider around it, on every render: a rerender without
  // it would mount a new bar, which is not what the app does.
  const bar = (cells: CellData[], freeTiming = false) => (
    <TooltipProvider delay={0}><VoicePlaybackBar
      variant={variant === "strip" ? "strip" : undefined}
      cells={cells}
      projectId="p1"
      session={SESSION}
      settings={undefined}
      freeTiming={freeTiming}
    /></TooltipProvider>
  )
  /** The app hiding `id`: new lines to the strip, the hidden set published. */
  const hide = (rerender: (ui: React.ReactElement) => void, cells: CellData[], id: string, hiddenFirst: boolean, freeTiming = false) => {
    act(() => {
      if (hiddenFirst) setQueueLinesGone(goneLines([id]))
      rerender(bar(cells, freeTiming))
      if (!hiddenFirst) setQueueLinesGone(goneLines([id]))
    })
  }

  it.each([false, true])("following the source with a recording: the take stops at once, the next line is the one playing, Space pauses (hidden set first: %s)", async (hiddenFirst) => {
    const s1 = line("s1", 0, 5, { source: true }), s2 = line("s2", 5, 10, { source: true }), s3 = line("s3", 10, 15, { source: true })
    const { rerender } = render(bar([s1, s2, s3]))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    const clip = FakeAudio.instances.find((a) => a.src === CLIP)!
    clip.tick(5.01)
    await settle()
    clip.tick(6)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })
    expect(sounding("s2")).toHaveLength(1)

    hide(rerender, [s1, s3], "s2", hiddenFirst)
    await settle()
    expect(sounding("s2")).toHaveLength(0)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s3" })
    // The recording plays on through the gap.
    expect(clip.paused).toBe(false)
    expect(clip.currentTime).toBe(6)
    // The strip is still this file's transport: Space pauses, never restarts.
    fireEvent.keyDown(document.body, { key: " ", code: "Space" })
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "s3" })
    expect(clip.currentTime).toBe(6)
  })

  it.each([false, true])("following the recordings: the take stops at once and Play moves on to the next line (hidden set first: %s)", async (hiddenFirst) => {
    setQueueTimingMode("audioFirst")
    const v1 = line("v1", 0, 4), v2 = line("v2", 4, 8), v3 = line("v3", 8, 12)
    const { rerender } = render(bar([v1, v2, v3], true))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    takePlayers("v1")[0]!.tick(2)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    expect(sounding("v2")).toHaveLength(1)

    hide(rerender, [v1, v3], "v2", hiddenFirst, true)
    await settle()
    expect(sounding("v2")).toHaveLength(0)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v3" })
    fireEvent.keyDown(document.body, { key: " ", code: "Space" })
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "v3" })
  })

  // Second review (Nov 10), finding 1: the strip hands the queue no lines while
  // the line playing is not among them. Handed [s1, s3, s4], the queue kept its
  // old place number and counted on from it in the new list, so s3 was never
  // heard and the strip named s4. The queue keeps its own list instead.
  it("following the source with a recording, a line removed while it plays: the line after it is the next one heard", async () => {
    const s1 = line("s1", 0, 5, { source: true }), s2 = line("s2", 5, 10, { source: true })
    const s3 = line("s3", 10, 15, { source: true }), s4 = line("s4", 15, 20, { source: true })
    const { rerender } = render(bar([s1, s2, s3, s4]))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    const clip = FakeAudio.instances.find((a) => a.src === CLIP)!
    clip.tick(5.01)
    await settle()
    clip.tick(6)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })

    act(() => rerender(bar([s1, s3, s4])))
    await settle()
    clip.tick(10.01)
    await settle()
    clip.tick(11)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s3" })
    expect(sounding("s3")).toHaveLength(1)
  })

  // Second review (Nov 10), finding 2: in a book, the workspace shows the
  // chapter playback is on only while its verse is one of the file's lines;
  // once that verse is hidden it shows the chapter the Text table is on
  // (`resolveTimelineChapter`). Handed that other chapter's lines, the queue
  // started at the same position there. It goes on in its own chapter.
  it.each([false, true])("in a book, the verse playing hidden while the Text table is on another chapter: Play goes on in its own chapter (hidden set first: %s)", async (hiddenFirst) => {
    setQueueTimingMode("audioFirst")
    const verses = ["v1", "v2", "v3", "w1", "w2", "w3"].map((id, i) => line(id, i * 4, i * 4 + 4))
    const chapters = [{ key: "A", cellIds: ["v1", "v2", "v3"] }, { key: "B", cellIds: ["w1", "w2", "w3"] }]
    // What the workspace hands the strip; the table has been scrolled to B.
    const shown = (lines: CellData[], queueCellId: string | null) =>
      scopeCells(lines, resolveTimelineChapter({ chapters, chosenKey: "B", queueCellId }))
    const { rerender } = render(bar(shown(verses, "v1"), true))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    takePlayers("v1")[0]!.tick(2)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })

    const rest = verses.filter((c) => c.id !== "v2")
    expect(shown(rest, null).map((c) => c.id)).toEqual(["w1", "w2", "w3"])
    hide(rerender, shown(rest, null), "v2", hiddenFirst, true)
    await settle()
    expect(sounding("v2")).toHaveLength(0)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v3" })
  })

  it("a file switch hands the queue nothing: what plays on the other file plays on", async () => {
    const s1 = line("s1", 0, 5, { source: true }), s2 = line("s2", 5, 10, { source: true })
    const { rerender } = render(bar([s1, s2]))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    const clip = FakeAudio.instances.find((a) => a.src === CLIP)!
    clip.tick(5.01)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })
    act(() => rerender(bar([line("x1", 0, 3, { fileId: "f2" }), line("x2", 3, 6, { fileId: "f2" })])))
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s2" })
    expect(sounding("s2")).toHaveLength(1)
    expect(clip.currentTime).toBe(5.01)
  })

  // Second review (Nov 10), finding 3: Play all started in the Media view runs
  // on in the Text view, where no strip is on screen to hand the queue new
  // lines. Only the published hidden lines reach it there: the line playing
  // stops and Play moves on, and a later hidden line is never reached.
  it("in the Text view, following the recordings: a hidden playing line stops, and a later hidden line is not played", async () => {
    setQueueTimingMode("audioFirst")
    const v = ["v1", "v2", "v3", "v4"].map((id, i) => line(id, i * 4, i * 4 + 4))
    const { unmount } = render(bar(v, true))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v1" })
    unmount()

    act(() => setQueueLinesGone(goneLines(["v1"])))
    await settle()
    expect(sounding("v1")).toHaveLength(0)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v2" })
    act(() => setQueueLinesGone(goneLines(["v1", "v3"])))
    await settle()
    takePlayers("v2")[0]!.tick(2)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "v4" })
    expect(takePlayers("v3")).toHaveLength(0)
  })

  it("in the Text view, following the source with a recording: a later hidden line's take never sounds", async () => {
    const s = ["s1", "s2", "s3", "s4"].map((id, i) => line(id, i * 5, i * 5 + 5, { source: true }))
    const { unmount } = render(bar(s))
    await settle()
    fireEvent.click(screen.getByLabelText("Play all"))
    await settle()
    const clip = FakeAudio.instances.find((a) => a.src === CLIP)!
    clip.tick(1)
    await settle()
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s1" })
    unmount()

    act(() => setQueueLinesGone(goneLines(["s3"])))
    await settle()
    for (const t of [5.01, 6, 10.01, 11, 15.01, 16]) {
      clip.tick(t)
      await settle()
    }
    expect(takePlayers("s3").filter((a) => !a.paused)).toHaveLength(0)
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "s4" })
    expect(sounding("s4")).toHaveLength(1)
  })
})
