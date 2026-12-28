// The Come and See dubbing state that moved out of ProjectWorkspace
// (structure ratchet, AQU-2654): behaviour unchanged.
import { describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useWrittenFileValues } from "./useWrittenFileValues"
import { useLineUpState } from "./useLineUpState"
import { useReferencesMenu } from "./useReferencesMenu"
import { useDubPullWindow, usePullAgainAsk } from "./useDubPullDialogs"
import type { PullPlan } from "@/lib/dub/pull-linked-text"

type F = { id: string; references?: string[] }
const withRefs = (f: F, references: string[]): F => ({ ...f, references })
const agrees = (f: F, v: string[]) => (f.references ?? []).join("|") === v.join("|")

describe("useWrittenFileValues", () => {
  it("shows a written value until the read agrees, then drops it", () => {
    const read: F[] = [{ id: "a" }, { id: "b" }]
    const { result, rerender } = renderHook(({ files }) => useWrittenFileValues(files, withRefs, agrees), { initialProps: { files: read } })
    expect(result.current.files).toBe(read)
    act(() => result.current.write("a", ["r1"]))
    expect(result.current.files[0]).toEqual({ id: "a", references: ["r1"] })
    expect(result.current.files[1]).toBe(read[1])
    // the read agrees: the read's own file is shown again
    const next: F[] = [{ id: "a", references: ["r1"] }, { id: "b" }]
    rerender({ files: next })
    expect(result.current.files).toBe(next)
  })

  it("drops a value for a file that is gone", () => {
    const { result, rerender } = renderHook(({ files }) => useWrittenFileValues(files, withRefs, agrees), { initialProps: { files: [{ id: "a" }] as F[] } })
    act(() => result.current.write("a", ["r1"]))
    rerender({ files: [{ id: "b" }] })
    rerender({ files: [{ id: "a" }] })
    expect(result.current.files).toEqual([{ id: "a" }])
  })
})

describe("useLineUpState", () => {
  const refs = [{ id: "r1" }, { id: "r2" }]
  it("pairs the first reference until one is picked, per file, and counts picks", () => {
    const { result, rerender } = renderHook(({ fileId }) => useLineUpState(fileId, refs, false), { initialProps: { fileId: "f1" } })
    expect(result.current.pairedReference?.id).toBe("r1")
    expect(result.current.nonce).toBe(0)
    act(() => result.current.choose("f1", "r2"))
    expect(result.current.pairedReference?.id).toBe("r2")
    expect(result.current.nonce).toBe(1)
    rerender({ fileId: "f2" })
    expect(result.current.pairedReference?.id).toBe("r1")
  })

  it("has no paired reference beside an Import Source cues sibling", () => {
    const { result } = renderHook(() => useLineUpState("f1", refs, true))
    expect(result.current.pairedReference).toBeNull()
  })
})

describe("useReferencesMenu", () => {
  it("closes when another file opens", () => {
    const { result, rerender } = renderHook(({ fileId }) => useReferencesMenu(fileId, true), { initialProps: { fileId: "f1" } })
    act(() => result.current[1]({ open: true, anchor: null, fileId: "f1" } as never))
    expect(result.current[0].open).toBe(true)
    rerender({ fileId: "f2" })
    expect(result.current[0].open).toBe(false)
  })
})

describe("usePullAgainAsk", () => {
  const ask = { cellId: "c1", line: "3", mine: "mine", theirs: "theirs", busy: false }
  it("replaces the line when it still holds what the window showed", async () => {
    const runPull = vi.fn(async () => 1)
    const onLineChanged = vi.fn()
    const { result } = renderHook(() => usePullAgainAsk({ readCell: () => ({ translated: "mine" }), runPull, onLineChanged }))
    act(() => result.current.setAsk(ask))
    await act(() => result.current.confirm())
    expect(runPull).toHaveBeenCalledWith([{ cellId: "c1", text: "theirs" }], "again")
    expect(onLineChanged).not.toHaveBeenCalled()
    expect(result.current.ask).toBeNull()
  })

  it("never overwrites an edit made since: closes and says so", async () => {
    const runPull = vi.fn(async () => 1)
    const onLineChanged = vi.fn()
    const { result } = renderHook(() => usePullAgainAsk({ readCell: () => ({ translated: "edited" }), runPull, onLineChanged }))
    act(() => result.current.setAsk(ask))
    await act(() => result.current.confirm())
    expect(runPull).not.toHaveBeenCalled()
    expect(onLineChanged).toHaveBeenCalledOnce()
    expect(result.current.ask).toBeNull()
  })
})

describe("useDubPullWindow", () => {
  const plan = { fills: [{ cellId: "c1", text: "t" }] } as unknown as PullPlan
  const base = { linksUsable: true, linkCount: 2, plan: () => plan }

  it("reads fresh on open, then pulls the plan and reports", async () => {
    const runPull = vi.fn(async () => 1)
    const report = vi.fn()
    const { result } = renderHook(() => useDubPullWindow({ ...base, reload: async () => new Map(), runPull, report }))
    await act(() => result.current.open())
    expect(result.current.state).toEqual({ plan, status: "ready", busy: false })
    await act(() => result.current.confirm())
    expect(runPull).toHaveBeenCalledWith(plan.fills)
    expect(report).toHaveBeenCalledWith(1)
    expect(result.current.state).toBeNull()
  })

  it("says to line up first with no pairings, and errors without a fresh read", async () => {
    const opts = { runPull: vi.fn(async () => 0), report: vi.fn() }
    const none = renderHook(() => useDubPullWindow({ ...base, linkCount: 0, reload: async () => new Map(), ...opts }))
    await act(() => none.result.current.open())
    expect(none.result.current.state?.status).toBe("notLinedUp")
    const failed = renderHook(() => useDubPullWindow({ ...base, reload: async () => null, ...opts }))
    await act(() => failed.result.current.open())
    expect(failed.result.current.state).toEqual({ plan: null, status: "error", busy: false })
  })
})
