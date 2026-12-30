// AQU-2266: LangQuest writes a version of several cards as one take, the first
// card the take and the rest its pieces, each card its OWN recording with no
// trims. The line's own player (the rail's play button, the Recording tab)
// used to play the first card's recording and never the rest. It plays them
// one after another, as one take, and the first never waits for the others.
import "fake-indexeddb/auto"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import type { CodexCell } from "@/lib/codex-editor/types"
import type { ProjectRecord } from "@/lib/parsers/types"
import { buildFrontierAudioUrl } from "@/lib/audio/upload"
import { piecesWindowSec, takePlayWindow } from "@/lib/audio/kept-window"
import { langquestAudioId } from "@/lib/langquest/plan"

vi.mock("@/hooks/useFrontierSession", () => ({ useFrontierSession: () => ({ session: null }) }))
vi.mock("@/lib/offline/connectivity", () => ({ isOnline: async () => reach.online }))
// Each card's bytes: on this device, or still to come (a promise), or absent.
const reach = vi.hoisted(() => ({ online: true as boolean, bytes: new Map<string, Uint8Array | Promise<Uint8Array>>(), asked: [] as string[] }))
vi.mock("@/lib/audio/bytes-cache", async () => ({
  ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
  audioCacheGet: async (audioId: string) => { reach.asked.push(audioId); return reach.bytes.get(audioId) ?? null },
  audioCachePut: async () => {},
  audioCacheEvict: async () => {},
}))

import { useCellAudio } from "./useCellAudio"

class FakeAudio {
  static all: FakeAudio[] = []
  src = ""
  currentTime = 0
  readyState = 1
  ended = false
  paused = true
  volume = 1
  error: unknown = null
  onplay: (() => void) | null = null
  onpause: (() => void) | null = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  constructor(src?: string) { if (src) this.src = src; FakeAudio.all.push(this) }
  async play() { this.paused = false; this.ended = false; heard.push(what(this.src)); this.onplay?.() }
  pause() { if (this.paused) return; this.paused = true; this.onpause?.() }
  addEventListener() {}
  removeEventListener() {}
  /** Its recording ran out. */
  end() { this.ended = true; this.paused = true; this.onended?.() }
}
let blobs: Blob[] = []
/** The cards heard, by their number (each card's bytes are as long as that). */
let heard: number[] = []
const what = (src: string) => blobs[Number(src.split(":")[1]) - 1]?.size ?? -1
const player = () => FakeAudio.all.at(-1)!

const CELL_ID = "4f9c2a1e-7b3d-5e6f-8a9b-0c1d2e3f4a5b"
const SECONDS = [0.5, 0.7, 0.9]
const ids = SECONDS.map((_, i) => langquestAudioId(CELL_ID, "take-1", { hash: `01h${i}` }))

beforeEach(() => {
  blobs = []
  heard = []
  FakeAudio.all = []
  reach.online = true
  reach.asked = []
  reach.bytes = new Map(ids.map((id, i) => [id, new Uint8Array(i + 1)]))
  Object.defineProperty(globalThis, "Audio", { writable: true, configurable: true, value: FakeAudio })
  Object.defineProperty(globalThis.URL, "createObjectURL", { writable: true, configurable: true, value: vi.fn((b: Blob) => { blobs.push(b); return `blob:${blobs.length}` }) })
  Object.defineProperty(globalThis.URL, "revokeObjectURL", { writable: true, configurable: true, value: vi.fn() })
})

const project = { id: "p1" } as unknown as ProjectRecord
type Trim = { trimStartMs?: number; trimEndMs?: number }
// The line as the read hands it over after a LangQuest sync (sync.ts): every
// card selected, the first one the slot's pointer, the rest its pieces.
const lineOf = (trims: Record<number, Trim> = {}) => {
  const attachments = Object.fromEntries(ids.map((id, i) => [id, {
    type: "audio", url: buildFrontierAudioUrl(id, "wav"), slot: "recording", durationMs: SECONDS[i] * 1000,
    label: "LangQuest v1", ...(i > 0 ? { pieceOf: ids[0] } : {}), ...trims[i],
  }]))
  return { attachments, cell: { metadata: { attachments, selectedAudioId: ids[0] } } as unknown as CodexCell }
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
const mount = (cell = lineOf().cell) => renderHook(() => useCellAudio(project, cell, "f1")).result

describe("useCellAudio: a LangQuest version of several cards", () => {
  it("plays every card, one after another, and then stops at its start", async () => {
    const r = mount()
    expect(r.current.duration).toBeCloseTo(2.1)
    await act(async () => { await r.current.play() })
    expect(heard).toEqual([1])
    act(() => player().end())
    await settle()
    expect(heard).toEqual([1, 2])
    expect(r.current.isPlaying).toBe(true)
    act(() => player().end())
    await settle()
    expect(heard).toEqual([1, 2, 3])
    expect(r.current.currentTime).toBeCloseTo(1.2)
    act(() => player().end())
    await settle()
    expect(r.current.isPlaying).toBe(false)
    expect(r.current.currentTime).toBe(0)
    // One element all through: Safari refuses to start a new one by itself.
    expect(FakeAudio.all).toHaveLength(1)
    await act(async () => { await r.current.play() })
    expect(heard).toEqual([1, 2, 3, 1])
  })

  it("takes no window from outside, which would be the first card's", async () => {
    const { attachments, cell } = lineOf()
    const r = mount(cell)
    const w = takePlayWindow(attachments, ids[0])
    act(() => r.current.setTrim(w?.start ?? null, 0.1, w?.gaps))
    await act(async () => { await r.current.play() })
    player().currentTime = 0.3
    act(() => player().ontimeupdate?.())
    await settle()
    expect(heard).toEqual([1])
    expect(r.current.currentTime).toBeCloseTo(0.3)
  })

  it("starts the first card while the others are still coming, and waits for one that is late", async () => {
    let arrive: (b: Uint8Array) => void = () => {}
    reach.bytes.set(ids[1], new Promise((res) => { arrive = res }))
    const r = mount()
    await act(async () => { await r.current.play() })
    await settle()
    expect(heard).toEqual([1])
    expect(r.current.state).toBe("ready")
    // Already asked for, before its turn; the third waits behind it.
    expect(reach.asked).toContain(ids[1])
    expect(reach.asked).not.toContain(ids[2])
    act(() => player().end())
    await settle()
    expect(r.current.state).toBe("loading")
    expect(r.current.isPlaying).toBe(true)
    await act(async () => { arrive(new Uint8Array(2)) })
    await settle()
    expect(heard).toEqual([1, 2])
    expect(r.current.state).toBe("ready")
  })

  it("keeps each card's own trims", async () => {
    const r = mount(lineOf({ 0: { trimEndMs: 300 }, 1: { trimStartMs: 200 } }).cell)
    expect(r.current.duration).toBeCloseTo(0.3 + 0.5 + 0.9)
    await act(async () => { await r.current.play() })
    player().currentTime = 0.31
    act(() => player().ontimeupdate?.())
    await settle()
    expect(heard).toEqual([1, 2])
    expect(player().currentTime).toBeCloseTo(0.2)
    expect(r.current.currentTime).toBeCloseTo(0.3)
  })

  it("plays from a click in a later card, and pauses and resumes there", async () => {
    const r = mount()
    act(() => r.current.seek(0.8))
    await settle()
    expect(heard).toEqual([2])
    expect(player().currentTime).toBeCloseTo(0.3)
    act(() => r.current.pause())
    expect(r.current.isPlaying).toBe(false)
    await act(async () => { await r.current.play() })
    expect(heard).toEqual([2, 2])
    expect(player().currentTime).toBeCloseTo(0.3)
    act(() => r.current.seek(0.1))
    await settle()
    expect(heard).toEqual([2, 2, 1])
    expect(player().currentTime).toBeCloseTo(0.1)
  })

  it("does not play when paused while a card is still loading", async () => {
    let arrive: (b: Uint8Array) => void = () => {}
    reach.bytes.set(ids[0], new Promise((res) => { arrive = res }))
    const r = mount()
    act(() => { void r.current.play() })
    await settle()
    act(() => r.current.pause())
    await act(async () => { arrive(new Uint8Array(1)) })
    await settle()
    expect(heard).toEqual([])
    await act(async () => { await r.current.play() })
    expect(heard).toEqual([1])
  })

  it("says so when a later card can't be had offline, and Play goes on from it once it can", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    reach.online = false
    reach.bytes.delete(ids[1])
    const r = mount()
    await act(async () => { await r.current.play() })
    act(() => player().end())
    await settle()
    expect(r.current.state).toBe("error")
    expect(r.current.error?.kind).toBe("offline-unavailable")
    expect(r.current.isPlaying).toBe(false)
    reach.online = true
    reach.bytes.set(ids[1], new Uint8Array(2))
    await act(async () => { await r.current.play() })
    await settle()
    expect(heard).toEqual([1, 2])
    expect(r.current.error).toBeNull()
  })

  it("is one playback with the same take's other player on screen", async () => {
    const { cell } = lineOf()
    const rail = mount(cell)
    const tab = mount(cell)
    await act(async () => { await rail.current.play() })
    await waitFor(() => expect(tab.current.isPlaying).toBe(true))
    act(() => tab.current.pause())
    await waitFor(() => expect(rail.current.isPlaying).toBe(false))
    expect(heard).toEqual([1])
  })

  it("stops, and starts from nothing, when another take plays instead", async () => {
    const one = lineOf().cell
    const other = { metadata: { attachments: { solo: { type: "audio", url: buildFrontierAudioUrl("solo", "wav"), slot: "recording", durationMs: 400 } }, selectedAudioId: "solo" } } as unknown as CodexCell
    const { result, rerender } = renderHook(({ c }) => useCellAudio(project, c, "f1"), { initialProps: { c: one } })
    await act(async () => { await result.current.play() })
    const was = player()
    rerender({ c: other })
    await settle()
    expect(was.paused).toBe(true)
    expect(result.current.isPlaying).toBe(false)
    rerender({ c: one })
    expect(result.current.currentTime).toBe(0)
    await act(async () => { await result.current.play() })
    expect(heard).toEqual([1, 1])
  })

  it("goes on to the next card at a cleaned recording's stated length, not after the silence Remove noise leaves", async () => {
    const clean = ids.map((id) => `dn-audio-${id}`)
    clean.forEach((id, i) => reach.bytes.set(id, new Uint8Array(i + 1)))
    const { attachments } = lineOf()
    const lineWith = (urls: string[]) => ({
      metadata: { selectedAudioId: ids[0], attachments: Object.fromEntries(ids.map((id, i) => [id, { ...attachments[id], url: buildFrontierAudioUrl(urls[i], "webm") }])) },
    }) as unknown as CodexCell
    const cleanedLine = lineWith(clean)
    const playTo = async (r: ReturnType<typeof mount>, sec: number) => {
      player().currentTime = sec
      act(() => player().ontimeupdate?.())
      await settle()
      expect(r.current.error).toBeNull()
    }
    const cleaned = renderHook(() => useCellAudio(project, cleanedLine, "f1"))
    const r = cleaned.result
    await act(async () => { await r.current.play() })
    // The cleaning's own delay: the last of the sound comes a moment late.
    await playTo(r, 0.52)
    expect(heard).toEqual([1])
    await playTo(r, 0.54)
    expect(heard).toEqual([1, 2])
    await playTo(r, 0.74)
    expect(heard).toEqual([1, 2, 3])
    act(() => player().end())
    await settle()
    expect(r.current.isPlaying).toBe(false)
    cleaned.unmount()
    // Any other recording longer than it says plays to its real end.
    const plain = mount(lineWith(ids))
    await act(async () => { await plain.current.play() })
    await playTo(plain, 0.7)
    expect(heard).toEqual([1, 2, 3, 1])
  })

  it("plays every card when nobody knows how long they are", async () => {
    const { attachments } = lineOf()
    const cell = { metadata: { selectedAudioId: ids[0], attachments: Object.fromEntries(ids.map((id) => [id, { ...attachments[id], durationMs: undefined }])) } } as unknown as CodexCell
    const r = mount(cell)
    await act(async () => { await r.current.play() })
    for (let i = 0; i < 2; i++) {
      act(() => player().end())
      await settle()
    }
    expect(heard).toEqual([1, 2, 3])
    // Paused in the last one, it goes on there.
    act(() => r.current.pause())
    await act(async () => { await r.current.play() })
    expect(heard).toEqual([1, 2, 3, 3])
  })

  it("is drawn whole, with a line between the cards", () => {
    const { attachments } = lineOf()
    const w = piecesWindowSec(ids.map((id) => ({ audioId: id, ...attachments[id] })))
    expect(w.start).toBe(0)
    expect(w.end).toBeCloseTo(2.1)
    expect(w.gaps).toEqual([])
    expect(w.cuts.map((c) => Number(c.toFixed(3)))).toEqual([0.5, 1.2])
  })
})
