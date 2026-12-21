// AQU-2838 (slow machines): with the app's mixer, a change of volume, fade or
// trim only moves the mixer's level. It never re-encodes the recording to a
// new WAV (a 5-minute take is ~29 MB, which froze an old iPad on each handle
// release). Without a mixer the level is baked into the samples, as before.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useStationEditor } from "./useStationEditor"
import type { StationHost, StationTake } from "./station-host"
import type { StationTarget } from "@/lib/station/target"

vi.mock("@/lib/station/load", async (orig) => ({
  // AQU-2835: every export the real loader has (its limits, its refusal), with
  // the loading itself replaced below.
  ...(await orig<typeof import("@/lib/station/load")>()),
  assertStationCanOpen: () => {},
  loadStationPcm: async () => ({ data: new Float32Array(48_000 * 10), rate: 48_000, duration: 10, peak: 1 }),
  putStationPcm: (_id: string, p: unknown) => p,
  pcmKey: (u: string) => u,
}))

const calls = vi.hoisted(() => ({ samples: 0, blobs: 0, levels: [] as unknown[], canMix: true }))
vi.mock("@/lib/station/preview", () => ({
  previewCanMix: () => calls.canMix,
  StationPreview: class {
    playing = false
    time = 0
    setSamples() { calls.samples++ }
    setBlob() { calls.blobs++ }
    setLevel(l: unknown) { calls.levels.push(l) }
    setRate() {}
    setLoop() {}
    play() {}
    pause() {}
    dispose() {}
  },
}))

const TAKE = "t.wav"
const att = { url: `frontier-audio://${TAKE}`, type: "audio", durationMs: 10_000 }
const take: StationTake = {
  fileId: "f1",
  cell: { id: "c1", fileId: "f1", attachments: { [TAKE]: att } } as unknown as StationTake["cell"],
  att: att as StationTake["att"],
}
const host = {
  project: { id: "p1" },
  username: "ana",
  editable: true,
  getSyncToken: async () => "jwt",
  readTake: () => take,
  trim: vi.fn(async () => {}),
  setLevel: vi.fn(async () => {}),
} as unknown as StationHost
const target: StationTarget = { fileId: "f1", cellId: "c1", audioId: TAKE }

async function open() {
  const view = renderHook(() => useStationEditor(host, take, target, false))
  await waitFor(() => expect(calls.samples).toBe(1))
  return view
}

beforeEach(() => {
  calls.samples = 0
  calls.blobs = 0
  calls.levels = []
})

describe("Station level changes don't re-encode the recording (AQU-2838)", () => {
  it("with the mixer, volume, fades and trim only set the mixer's level", async () => {
    calls.canMix = true
    const view = await open()
    act(() => view.result.current.setLiveLevel({ gainDb: 3, fadeIn: 0.5, fadeOut: 0 }))
    act(() => view.result.current.setLiveLevel({ gainDb: -2, fadeIn: 0.5, fadeOut: 1 }))
    act(() => view.result.current.setLiveTrim({ a: 1, b: 8 }))
    await new Promise((r) => setTimeout(r, 200))
    expect(calls.samples).toBe(1)
    expect(calls.blobs).toBe(0)
    expect(calls.levels.at(-1)).toEqual({ gainDb: -2, fadeInSec: 0.5, fadeOutSec: 1, startSec: 1, endSec: 8 })
  })

  it("without a mixer, the level is baked into new samples, as before", async () => {
    calls.canMix = false
    const view = await open()
    act(() => view.result.current.setLiveLevel({ gainDb: 3, fadeIn: 0, fadeOut: 0 }))
    await waitFor(() => expect(calls.samples).toBe(2))
    expect(calls.levels).toEqual([])
  })
})
