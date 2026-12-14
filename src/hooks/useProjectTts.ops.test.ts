// AQU-2940: a voice or cast edit leaves this hook as the ops it amounts to,
// so the server writes only what changed.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import type { TtsOp } from "../../db/shared/tts-ops"

vi.mock("@/lib/posthog", () => ({
  default: { scope() { return { ...this, enabled: () => true } }, capture: vi.fn() },
}))
vi.mock("@/lib/store/project-index", () => ({ patchProject: vi.fn(async () => {}) }))

import { useProjectTts, type TtsSyncOutcome } from "./useProjectTts"
import { loadUnsentTtsOps } from "@/lib/store/project-tts-store"

const PROJECT = "proj-tts-ops"

const narrator = { id: "narrator", name: "Narrator", provider: "inworld" as const, voiceName: "Ashley", language: "en-US" }
const mary = { id: "v-mary", name: "Mary", provider: "inworld" as const, voiceName: "Olivia", language: "en-US" }

function bigCast(): Record<string, string> {
  const cast: Record<string, string> = {}
  for (let i = 0; i < 31_000; i++) cast[`cell-${i}`] = "narrator"
  return cast
}

type Sync = (tts: Omit<ProjectTtsSettings, "apiKey">, ops: TtsOp[] | null) => Promise<TtsSyncOutcome>

function setup(server: ProjectTtsSettings, onSync: Sync) {
  return renderHook(() => useProjectTts(PROJECT, server, [], onSync, "en"))
}

describe("useProjectTts sends an edit as ops (AQU-2940)", () => {
  beforeEach(() => localStorage.clear())

  it("a rename on a project with 31,000 cast lines is one op", async () => {
    const server: ProjectTtsSettings = { provider: "inworld", voices: [narrator, mary], castAssignments: bigCast() }
    const onSync = vi.fn<Sync>(async () => ({ rejected: false, sent: true }))
    const { result } = setup(server, onSync)

    await act(async () => {
      await result.current.saveTts({ voices: [narrator, { ...mary, name: "Maria" }] })
    })
    await waitFor(() => expect(onSync).toHaveBeenCalledTimes(1))
    const [value, ops] = onSync.mock.calls[0]!
    expect(ops).toEqual([{ op: "voice.put", voice: { ...mary, name: "Maria" } }])
    // The whole value is still handed over: it is what a server that cannot
    // take ops is sent.
    expect(Object.keys(value.castAssignments ?? {})).toHaveLength(31_000)
    await waitFor(() => expect(loadUnsentTtsOps(PROJECT)).toEqual([]))
  })

  it("casting lines sends those lines", async () => {
    const server: ProjectTtsSettings = { provider: "inworld", voices: [narrator, mary], castAssignments: { c1: "narrator" } }
    const onSync = vi.fn<Sync>(async () => ({ rejected: false, sent: true }))
    const { result } = setup(server, onSync)
    act(() => result.current.assignCells(["c2", "c3"], "v-mary"))
    await waitFor(() => expect(onSync).toHaveBeenCalledTimes(1))
    const ops = onSync.mock.calls[0]![1]
    expect(ops).not.toBeNull()
    expect(ops!.every((op) => op.op === "entry.put")).toBe(true)
    expect(ops!.map((op) => (op.op === "entry.put" ? [op.key, op.value] : null))).toEqual([["c2", "v-mary"], ["c3", "v-mary"]])
  })

  it("an edit that did not reach the server is sent again with the next one", async () => {
    const server: ProjectTtsSettings = { provider: "inworld", voices: [narrator, mary] }
    const onSync = vi
      .fn<Sync>()
      .mockResolvedValueOnce({ rejected: false, sent: false }) // offline
      .mockResolvedValue({ rejected: false, sent: true })
    const { result } = setup(server, onSync)

    await act(async () => {
      await result.current.saveTts({ voices: [narrator, { ...mary, name: "Maria" }] })
    })
    await waitFor(() => expect(onSync).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(loadUnsentTtsOps(PROJECT)).toHaveLength(1))

    await act(async () => {
      await result.current.saveTts({ defaultVoiceId: "v-mary" })
    })
    await waitFor(() => expect(onSync).toHaveBeenCalledTimes(2))
    // (The star is the open lane's default, AQU-2038, hence the key.)
    expect(onSync.mock.calls[1]![1]).toEqual([
      { op: "voice.put", voice: { ...mary, name: "Maria" } },
      { op: "doc.set", key: "laneDefaultVoiceId", value: { "": "v-mary" } },
    ])
    await waitFor(() => expect(loadUnsentTtsOps(PROJECT)).toEqual([]))
  })

  it("a refused value is not sent again with every later edit", async () => {
    const server: ProjectTtsSettings = { provider: "inworld", voices: [narrator] }
    const onSync = vi
      .fn<Sync>()
      .mockResolvedValueOnce({ rejected: true })
      .mockResolvedValue({ rejected: false, sent: true })
    const { result } = setup(server, onSync)
    await act(async () => {
      await result.current.saveTts({ voices: [narrator, mary] })
    })
    await waitFor(() => expect(loadUnsentTtsOps(PROJECT)).toEqual([]))
    // The refused voice was rolled back locally, so the next edit starts
    // from the copy without it and names only itself.
    await waitFor(() => expect(result.current.allVoices).toHaveLength(1))
    await act(async () => {
      await result.current.saveTts({ defaultVoiceId: "narrator" })
    })
    await waitFor(() => expect(onSync).toHaveBeenCalledTimes(2))
    expect(onSync.mock.calls[1]![1]).toEqual([
      { op: "doc.set", key: "laneDefaultVoiceId", value: { "": "narrator" } },
    ])
  })

  it("an edit no op can name is sent as the whole value, and stays owed until it arrives", async () => {
    const server: ProjectTtsSettings = { provider: "inworld", voices: [narrator] }
    const onSync = vi
      .fn<Sync>()
      .mockResolvedValueOnce({ rejected: false, sent: false })
      .mockResolvedValue({ rejected: false, sent: true })
    const { result } = setup(server, onSync)
    // A voice with no id cannot be a row, so no op can carry it.
    const noId = { name: "No id" } as unknown as (typeof narrator)
    await act(async () => {
      await result.current.saveTts({ voices: [narrator, noId] })
    })
    await waitFor(() => expect(onSync).toHaveBeenCalledTimes(1))
    expect(onSync.mock.calls[0]![1]).toBeNull()
    await waitFor(() => expect(loadUnsentTtsOps(PROJECT)).toBeNull())

    // The next edit could be said as ops, but the whole value is still owed.
    await act(async () => {
      await result.current.saveTts({ defaultVoiceId: "narrator" })
    })
    await waitFor(() => expect(onSync).toHaveBeenCalledTimes(2))
    expect(onSync.mock.calls[1]![1]).toBeNull()
    expect(onSync.mock.calls[1]![0].laneDefaultVoiceId).toEqual({ "": "narrator" })
    expect(onSync.mock.calls[1]![0].voices).toHaveLength(2)
    await waitFor(() => expect(loadUnsentTtsOps(PROJECT)).toEqual([]))
  })

  it("the Gemini key stays on the device: changing it sends no op", async () => {
    const server: ProjectTtsSettings = { provider: "inworld", voices: [narrator] }
    const onSync = vi.fn<Sync>(async () => ({ rejected: false, sent: true }))
    const { result } = setup(server, onSync)
    await act(async () => {
      await result.current.saveTts({ apiKey: "device-only" })
    })
    await waitFor(() => expect(onSync).toHaveBeenCalledTimes(1))
    const [value, ops] = onSync.mock.calls[0]!
    expect(ops).toEqual([])
    expect("apiKey" in value).toBe(false)
  })
})
