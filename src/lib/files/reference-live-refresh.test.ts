import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { changesReferenceRead, createReferenceLiveRefresher } from "./reference-live-refresh"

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
  it("any change to the file re-reads, except the echo of a pairing written here", () => {
    expect(changesReferenceRead({ kind: "target.cell.commit", file: "s", ownWrite: false })).toBe(true)
    expect(changesReferenceRead({ kind: "target.cell.commit", file: "s", ownWrite: true })).toBe(true)
    expect(changesReferenceRead({ kind: "cell.retime", file: "s", ownWrite: false })).toBe(true)
    expect(changesReferenceRead({ kind: "cell.link.set", file: "s", ownWrite: true })).toBe(false)
    expect(changesReferenceRead({ kind: "cell.link.set", file: "s", ownWrite: false })).toBe(true)
    expect(changesReferenceRead({ kind: "target.cell.commit", ownWrite: false })).toBe(false)
  })
})
