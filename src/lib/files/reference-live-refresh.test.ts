import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { changesReferenceRead, createReferenceLiveRefresher, pairingsKey, pairingsKeyReference, referenceReadsFor } from "./reference-live-refresh"

describe("createReferenceLiveRefresher", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("a burst of edits to one file is one re-read, after the burst goes quiet", () => {
    const refresh = vi.fn()
    const r = createReferenceLiveRefresher({ refresh, delayMs: 1000, maxWaitMs: 10_000 })
    for (let i = 0; i < 5; i++) {
      r.changed("subs")
      vi.advanceTimersByTime(300)
    }
    expect(refresh).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith("subs")
  })

  it("a burst that never goes quiet still re-reads by the max wait", () => {
    const refresh = vi.fn()
    const r = createReferenceLiveRefresher({ refresh, delayMs: 1000, maxWaitMs: 3000 })
    for (let i = 0; i < 20; i++) {
      r.changed("subs")
      vi.advanceTimersByTime(500)
    }
    // 10 s of steady typing: a re-read about every 3 s, never one per keystroke.
    expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(refresh.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it("each file is debounced on its own", () => {
    const refresh = vi.fn()
    const r = createReferenceLiveRefresher({ refresh, delayMs: 1000 })
    r.changed("a")
    r.changed("b")
    r.changed("a")
    vi.advanceTimersByTime(1000)
    expect(refresh.mock.calls.map((c) => c[0]).sort()).toEqual(["a", "b"])
  })

  it("cancel drops what was pending", () => {
    const refresh = vi.fn()
    const r = createReferenceLiveRefresher({ refresh, delayMs: 1000 })
    r.changed("a")
    r.cancel()
    vi.advanceTimersByTime(5000)
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe("changesReferenceRead", () => {
  it("any change to a file re-reads it, the same person's on another device too", () => {
    expect(changesReferenceRead({ kind: "target.cell.commit", file: "s" })).toBe(true)
    expect(changesReferenceRead({ kind: "cell.retime", file: "s" })).toBe(true)
    expect(changesReferenceRead({ kind: "cell.link.set", file: "s" })).toBe(true)
    expect(changesReferenceRead({ kind: "target.cell.commit" })).toBe(false)
  })
})

describe("referenceReadsFor: pairings stored on either file of the link", () => {
  const open = { openFileId: "dub", refersTo: ["subs", "notes"], pairedReferenceId: "subs" }

  it("a pairing stored on the reference's side re-reads the reference (its lines and pairings)", () => {
    expect(referenceReadsFor({ kind: "cell.link.set", file: "subs" }, open)).toEqual(["subs"])
  })

  it("a pairing stored on the open file's side re-reads the pairings with the reference lined up with", () => {
    const keys = referenceReadsFor({ kind: "cell.link.set", file: "dub" }, open)
    expect(keys).toEqual([pairingsKey("subs")])
    expect(pairingsKeyReference(keys[0])).toBe("subs")
  })

  it("other changes to the open file re-read no reference", () => {
    expect(referenceReadsFor({ kind: "target.cell.commit", file: "dub" }, open)).toEqual([])
    expect(referenceReadsFor({ kind: "cell.link.set", file: "dub" }, { ...open, pairedReferenceId: null })).toEqual([])
  })

  it("a file the open one does not refer to re-reads nothing; a plain reference re-reads its lines", () => {
    expect(referenceReadsFor({ kind: "cell.link.set", file: "elsewhere" }, open)).toEqual([])
    expect(referenceReadsFor({ kind: "target.cell.commit", file: "notes" }, open)).toEqual(["notes"])
    expect(pairingsKeyReference("notes")).toBeNull()
  })

  it("someone else's pairings on the open file refresh by themselves, once per burst", () => {
    vi.useFakeTimers()
    const refresh = vi.fn()
    const r = createReferenceLiveRefresher({ refresh, delayMs: 1000 })
    for (let i = 0; i < 4; i++) for (const k of referenceReadsFor({ kind: "cell.link.set", file: "dub" }, open)) r.changed(k)
    vi.advanceTimersByTime(1000)
    expect(refresh.mock.calls).toEqual([[pairingsKey("subs")]])
    vi.useRealTimers()
  })
})
