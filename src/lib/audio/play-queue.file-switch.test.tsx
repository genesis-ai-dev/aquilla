// AQU-2503 (browser pass, Nov 10, 11b and 11d): ANOTHER FILE OPENED WHILE
// PLAY ALL PLAYS A BOOK. Run through the real cell store and its hook (the
// network stood in for), the real bottom strip and the real queue, with the
// workspace's own calls for what reaches playback, in the workspace's order:
// the store hook's effects, then what it tells playback is gone
// (lib/timeline/media-lines `linesGoneIn`), then the file's timing handed to
// the queue, and Play all's run into the next chapter
// (lib/timeline/chapter-pick `carryPlayAllOn`). The strip, a child, runs its
// effects first, as in the app.
//
// What it shows: a file with no timing of its own reads "Follows source"
// until its lines are read, so opening one while a book that follows its
// recordings plays hands the queue a new timing, and the queue stops (as on
// dev, where this is the same). A file with the same timing leaves Play all
// playing the book, and a verse hidden before the switch stays unheard.
// Neither ever starts a chapter of the book again: the strip hands the queue
// the whole book, as the timeline has it (dev's whole-book timeline), so a
// run plays every chapter itself and nothing carries it on afterwards.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { useEffect, useLayoutEffect, useMemo, useRef } from "react"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { CellRow } from "@/lib/sync/cells-read-types"

vi.mock("@/lib/audio/upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeCellAudioPresent: async () => "unknown",
  getCellAudioStreamUrl: async () => null,
}))
vi.mock("@/lib/audio/bytes-cache", () => ({ audioCacheGet: async () => null, audioCachePut: async () => undefined }))
vi.mock("@/hooks/useFrontierSession", () => ({ useFrontierSession: () => ({ session: null, loading: false }) }))
vi.mock("@/lib/sync/cells-read", () => ({ streamFileCells: vi.fn(), fetchCellsByIds: vi.fn(), fetchCellsDelta: vi.fn() }))
vi.mock("@/lib/sync/cells-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sync/cells-cache")>()),
  readCellsCache: vi.fn(async () => null),
  scheduleCellsCacheWrite: vi.fn(),
  flushCellsCacheWrites: vi.fn(async () => undefined),
}))
/** Each file's takes, as its audio read returns them. */
const AUDIO = new Map<string, Map<string, unknown>>()
vi.mock("@/hooks/useFileAudioAttachments", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/useFileAudioAttachments")>()
  return { ...actual, useFileAudioAttachments: (_p: string | null, fileId: string | null) => ({ byCellId: AUDIO.get(fileId ?? "") ?? new Map(), hasLoaded: true }) }
})

import { streamFileCells } from "@/lib/sync/cells-read"
import { VoicePlaybackBar } from "@/components/voice/VoicePlaybackBar"
import { getQueueState, onQueueRanOut, setQueueAudibility, setQueueLinesGone, setQueueTimingMode, stopQueue } from "./play-queue"
import { CellStore, readAtVersion, useActiveCellStore, useCellStoreVersion } from "@/hooks/useActiveCellStore"
import { mergeCellsWithAudio } from "@/hooks/useFileAudioAttachments"
import { linesGoneIn, withoutHiddenLines } from "@/lib/timeline/media-lines"
import { carryPlayAllOn, type OpenBook } from "@/lib/timeline/chapter-pick"
import { resolveFileTimingMode } from "@/lib/parsers/types"
import { hasNothingToFollow } from "@/lib/timeline/stand-in"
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
  private listeners = new Map<string, Set<() => void>>()
  constructor(src = "") {
    this.src = src
    FakeAudio.instances.push(this)
    queueMicrotask(() => this.onloadedmetadata?.())
  }
  async play(): Promise<void> {
    if (this.src === "") return
    this.paused = false
    this.onplay?.()
  }
  pause(): void {
    if (this.paused) return
    this.paused = true
    this.onpause?.()
  }
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
    if (type === "canplay" || type === "seeked") queueMicrotask(() => this.emit(type))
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

const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0))
  })
}
const SESSION = { jwt: "t", username: "dev", createdAt: "" } as unknown as FrontierSession
const sourceRow = (cellId: string, i: number): CellRow => ({
  cellId, side: "source", targetLang: "", value: cellId, valueHtml: null, type: null, canonicalRef: null,
  anchorCellId: null, eventId: `source-${cellId}`, sourceEventId: null, lastEditor: "alice", lastEditAt: 1,
  validated: false, wordCount: 1, endorsementCount: 0, sequenceIndex: i,
}) as CellRow

/** The book: two chapters, a 2 s take on every verse, following its recordings. */
const CHAPTERS = [{ key: "1", cellIds: ["a1", "a2", "a3", "a4"] }, { key: "2", cellIds: ["b1", "b2"] }]
const BOOK = CHAPTERS.flatMap((c) => c.cellIds)
const takeOf = (id: string) => `audio-${id}-1700000000-take.wav`
AUDIO.set("book", new Map(BOOK.map((id) => [id, {
  attachments: { [takeOf(id)]: { url: `http://audio.test/take-${id}.wav`, durationMs: 2000, slot: "recording" } },
  selectedBySlot: { recording: takeOf(id) }, selectedAudioId: takeOf(id), selectedGeneratedVoiceAudioId: null, audioTimings: {},
}])))
/** "text": no timing of its own, no takes (I · Text only). "same": follows its recordings. */
const FILES: Record<string, { id: string; timingMode?: "audioFirst" | "dubbing" }> = {
  book: { id: "book", timingMode: "audioFirst" },
  text: { id: "text" },
  same: { id: "same", timingMode: "audioFirst" },
}
const ROWS: Record<string, string[]> = { book: BOOK, text: ["m1", "m2"], same: ["n1", "n2"] }

const players = (id: string) => FakeAudio.instances.filter((a) => a.src.includes(`take-${id}.`))
const sounding = (id: string) => players(id).filter((a) => !a.paused)
async function playOut(id: string): Promise<void> {
  const take = sounding(id).at(-1)
  expect(take, `${id}'s take plays`).toBeDefined()
  take!.tick(2)
  await settle()
}

/** The store the workspace holds, for a test to act on. */
const storeOf: { current: CellStore | null } = { current: null }

/** The workspace, as far as what reaches playback goes. */
function Workspace({ fileId }: { fileId: string }) {
  const { store: cellStore, isLoading: cellsLoading, isRefreshing: cellsRefreshing, isError: cellsError } = useActiveCellStore({
    projectId: "p1", fileId, username: "dev", getToken: async () => "jwt", enabled: true,
  })
  useEffect(() => { storeOf.current = cellStore })
  const cellStoreVersion = useCellStoreVersion(cellStore)
  const legacyCells = useMemo(() => readAtVersion(cellStoreVersion, () => cellStore.getAllCellViews()), [cellStore, cellStoreVersion])
  const merged = useMemo(() => mergeCellsWithAudio(withoutHiddenLines(legacyCells), (AUDIO.get(fileId) ?? new Map()) as never), [legacyCells, fileId])
  // The book's chapters come from the lines the store holds, so for a moment
  // after another file opens they are still the book's.
  const chapters = legacyCells.some((c) => c.id === "a1") ? CHAPTERS : []
  // What playback is told is gone, as the workspace tells it.
  useEffect(() => {
    if (cellsLoading || cellsRefreshing || cellsError) return
    const told = readAtVersion(cellStoreVersion, () => linesGoneIn(cellStore, { openFileId: fileId, heardHidden: new Set(), heardFileId: null }))
    if (told) setQueueLinesGone(told.isGone, told.files)
  }, [fileId, cellStore, cellStoreVersion, cellsLoading, cellsRefreshing, cellsError])
  // The file's timing, handed to the queue.
  const nothingToFollow = hasNothingToFollow(legacyCells.filter((c) => c.fileId === fileId))
  const timingMode = resolveFileTimingMode(FILES[fileId] as never, undefined, { nothingToFollow })
  useEffect(() => { setQueueTimingMode(timingMode) }, [timingMode])
  // Play all's run into the next chapter.
  const bookRef = useRef<OpenBook | null>(null)
  useLayoutEffect(() => {
    bookRef.current = chapters.length > 0 ? { fileId, chapters, cells: merged } : null
  })
  useEffect(() => onQueueRanOut((ctx, ran) => {
    ranOut.push(ctx.cells.map((c) => c.id).join(","))
    carryPlayAllOn(bookRef.current, ctx, ran)
  }), [])
  // The strip has what the timeline has: the whole file, every chapter of a
  // book (dev's whole-book timeline, merged Nov 14).
  const barCells = merged
  return (
    <TooltipProvider delay={0}>
      <VoicePlaybackBar variant="strip" cells={barCells} projectId="p1" session={SESSION} settings={undefined} freeTiming={timingMode === "audioFirst"} startCellId={null} />
    </TooltipProvider>
  )
}
let ranOut: string[] = []

beforeEach(() => {
  // The workspace's last answer about which lines are gone outlives a run
  // (hidden lines' design: it publishes on every change): reset per test.
  setQueueLinesGone(() => false)
  FakeAudio.instances = []
  vi.stubGlobal("Audio", FakeAudio)
  setQueueAudibility({ source: true, target: true })
  vi.mocked(streamFileCells).mockImplementation(async (_p, f, _jwt, onPage) => {
    await new Promise((r) => setTimeout(r, 1))
    await onPage(ROWS[f].map((id, i) => sourceRow(id, i)), true)
  })
  ranOut = []
})
afterEach(() => {
  setQueueLinesGone(() => false)
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.unstubAllGlobals()
})

/** Play all on the book, from its first verse. */
async function playBook() {
  await settle()
  await settle()
  fireEvent.click(screen.getByLabelText("Play all"))
  await settle()
  expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a1" })
}

describe("another file opened while Play all plays a book that follows its recordings", () => {
  it("a file with no timing of its own: Play all stops at once, as on dev, and nothing of the next chapter plays", async () => {
    const { rerender } = render(<Workspace fileId="book" />)
    await playBook()
    act(() => { rerender(<Workspace fileId="text" />) })
    expect(getQueueState().kind).toBe("idle")
    for (let i = 0; i < 4; i++) await settle()
    expect(getQueueState().kind).toBe("idle")
    expect(ranOut, "the run is never told it ran out").toEqual([])
    expect(sounding("b1")).toHaveLength(0)
  })

  it("a file following its recordings too: Play all plays on through the whole book, a verse hidden before is never heard, and nothing starts the book again", async () => {
    const { rerender } = render(<Workspace fileId="book" />)
    await playBook()
    act(() => { storeOf.current!.applyOptimisticCellHidden("a3", true) })
    await settle()
    act(() => { rerender(<Workspace fileId="same" />) })
    for (let i = 0; i < 4; i++) await settle()
    expect(storeOf.current!.getLoadedRowsFileId()).toBe("same")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a1" })
    await playOut("a1")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a2" })
    await playOut("a2")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "a4" })
    expect(players("a3").filter((a) => !a.paused)).toHaveLength(0)
    // The run is the whole book, so it plays chapter 2 itself, once…
    await playOut("a4")
    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "b1" })
    await playOut("b1")
    await playOut("b2")
    expect(ranOut).toEqual(["a1,a2,a4,b1,b2"])
    // …and when it has played out, nothing starts it again.
    const madeForB1 = players("b1").length
    for (let i = 0; i < 4; i++) await settle()
    expect(getQueueState().kind).toBe("idle")
    expect(ranOut).toHaveLength(1)
    expect(players("b1")).toHaveLength(madeForB1)
    expect(sounding("b1")).toHaveLength(0)
  })
})
