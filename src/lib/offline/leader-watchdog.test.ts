import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { leaderHasPersisted, watchLeaderLiveness, watchLeaderPersisted } from "./leader-watchdog"

type Status = { isSynced: boolean; pendingCount: number; localHead: string; upstreamHead: string }

function makeStore(initial: Status) {
  let status = initial
  return {
    store: { syncStatus: () => status } as unknown as Parameters<typeof watchLeaderLiveness>[0],
    set: (next: Partial<Status>) => {
      status = { ...status, ...next }
    },
  }
}

const synced: Status = { isSynced: true, pendingCount: 0, localHead: "e0.10", upstreamHead: "e0.10" }
const stuck: Status = { isSynced: false, pendingCount: 3, localHead: "e0.13", upstreamHead: "e0.10" }

describe("watchLeaderLiveness", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("stays quiet while the store is synced", async () => {
    const onStall = vi.fn()
    const { store } = makeStore(synced)
    const stop = watchLeaderLiveness(store, { onStall, stallMs: 5000, checkEveryMs: 1000 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onStall).not.toHaveBeenCalled()
    stop()
  })

  it("reports a stall once when writes stay pending with no upstream progress", async () => {
    const onStall = vi.fn()
    const { store } = makeStore(stuck)
    const stop = watchLeaderLiveness(store, { onStall, stallMs: 5000, checkEveryMs: 1000 })

    await vi.advanceTimersByTimeAsync(5000)
    expect(onStall).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(onStall).toHaveBeenCalledTimes(1)
    expect(onStall).toHaveBeenCalledWith(
      expect.objectContaining({ pendingCount: 3, upstreamHead: "e0.10", localHead: "e0.13", stalledForMs: 5000 }),
    )

    await vi.advanceTimersByTimeAsync(60_000)
    expect(onStall).toHaveBeenCalledTimes(1)
    stop()
  })

  it("treats upstream progress as a live-but-busy leader, even if never fully synced", async () => {
    const onStall = vi.fn()
    const { store, set } = makeStore(stuck)
    const stop = watchLeaderLiveness(store, { onStall, stallMs: 5000, checkEveryMs: 1000 })

    for (let head = 11; head <= 40; head++) {
      set({ upstreamHead: `e0.${head}`, localHead: `e0.${head + 3}` })
      await vi.advanceTimersByTimeAsync(2000)
    }
    expect(onStall).not.toHaveBeenCalled()
    stop()
  })

  it("calls onRecover when a stalled leader catches up, and can report a later stall again", async () => {
    const onStall = vi.fn()
    const onRecover = vi.fn()
    const { store, set } = makeStore(stuck)
    const stop = watchLeaderLiveness(store, { onStall, onRecover, stallMs: 3000, checkEveryMs: 1000 })

    await vi.advanceTimersByTimeAsync(4000)
    expect(onStall).toHaveBeenCalledTimes(1)

    set(synced)
    await vi.advanceTimersByTimeAsync(1000)
    expect(onRecover).toHaveBeenCalledTimes(1)

    set({ ...stuck, localHead: "e0.12" })
    await vi.advanceTimersByTimeAsync(5000)
    expect(onStall).toHaveBeenCalledTimes(2)
    stop()
  })

  it("stops watching, without throwing, once the store's status can't be read", async () => {
    const onStall = vi.fn()
    const syncStatus = vi.fn(() => {
      throw new Error("store shut down")
    })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const stop = watchLeaderLiveness({ syncStatus } as unknown as Parameters<typeof watchLeaderLiveness>[0], {
      onStall,
      stallMs: 3000,
      checkEveryMs: 1000,
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(syncStatus).toHaveBeenCalledTimes(1)
    expect(onStall).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    stop()
    warn.mockRestore()
  })

  it("stops polling once stopped", async () => {
    const onStall = vi.fn()
    const { store } = makeStore(stuck)
    const stop = watchLeaderLiveness(store, { onStall, stallMs: 3000, checkEveryMs: 1000 })
    stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onStall).not.toHaveBeenCalled()
  })
})

describe("leaderHasPersisted", () => {
  it("compares global then client sequence numbers", () => {
    expect(leaderHasPersisted("e5.3", "e5.3")).toBe(true)
    expect(leaderHasPersisted("e5.4", "e5.3")).toBe(true)
    expect(leaderHasPersisted("e6", "e5.3")).toBe(true)
    expect(leaderHasPersisted("e5.2", "e5.3")).toBe(false)
    expect(leaderHasPersisted("e5", "e5.1")).toBe(false)
    expect(leaderHasPersisted("e4.9", "e5")).toBe(false)
  })

  it("compares numbers only, whatever the rebase generation", () => {
    expect(leaderHasPersisted("e5.3r1", "e5.3")).toBe(true)
  })

  it("treats an unreadable head as not persisted", () => {
    expect(leaderHasPersisted("garbage", "e5.3")).toBe(false)
    expect(leaderHasPersisted("e5.3", "")).toBe(false)
  })
})

describe("watchLeaderPersisted", () => {
  type FeedStatus = { upstreamHead: string; localHead: string; isSynced: boolean }
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function makeFeed(upstreamHead: string, localHead = "e3.9") {
    let current: FeedStatus = { upstreamHead, localHead, isSynced: false }
    let broken = false
    const listeners = new Set<(status: FeedStatus) => void>()
    const subscribeSyncStatus = vi.fn((cb: (status: FeedStatus) => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    })
    const store = {
      syncStatus: () => {
        if (broken) throw new Error("shut down")
        return current
      },
      subscribeSyncStatus,
    } as unknown as Parameters<typeof watchLeaderPersisted>[0]
    /** Changes the store's status, then lets one poll see it. */
    const emit = (next: Partial<FeedStatus>) => {
      current = { ...current, ...next }
      vi.advanceTimersByTime(100)
    }
    /** Delivers a status through the subscription, as LiveStore's stream would. */
    const deliver = (status: FeedStatus) => {
      for (const cb of [...listeners]) cb(status)
    }
    /** Changes the store's status and says so through the subscription, with no poll. */
    const push = (next: Partial<FeedStatus>) => {
      current = { ...current, ...next }
      deliver(current)
    }
    return {
      store,
      emit,
      push,
      deliver,
      listeners,
      advance: (next: string) => emit({ upstreamHead: next }),
      shutDown: () => {
        broken = true
        vi.advanceTimersByTime(100)
      },
      subscribeSyncStatus,
    }
  }

  it("calls back at once when the head is already persisted", () => {
    const { store } = makeFeed("e3.2")
    const onPersisted = vi.fn()
    watchLeaderPersisted(store, "e3.1", onPersisted)
    expect(onPersisted).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("calls back once the leader catches up, then stops polling", () => {
    const { store, advance } = makeFeed("e3.0")
    const onPersisted = vi.fn()
    watchLeaderPersisted(store, "e3.2", onPersisted)
    advance("e3.1")
    expect(onPersisted).not.toHaveBeenCalled()
    advance("e3.2")
    advance("e3.3")
    expect(onPersisted).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("ignores a stale status from LiveStore's stream and reads the store instead", () => {
    // subscribeSyncStatus replays states queued since boot: an `isSynced`
    // from before this commit would otherwise release its backup at once.
    const { store, deliver } = makeFeed("e3.0")
    const onPersisted = vi.fn()
    watchLeaderPersisted(store, "e3.1", onPersisted)
    deliver({ upstreamHead: "e3.0", localHead: "e3.0", isSynced: true })
    vi.advanceTimersByTime(1_000)
    expect(onPersisted).not.toHaveBeenCalled()
  })

  it("settles as soon as the subscription says something changed, without waiting for the poll", () => {
    const { store, push, listeners } = makeFeed("e3.0")
    const onPersisted = vi.fn()
    watchLeaderPersisted(store, "e3.1", onPersisted)
    push({ upstreamHead: "e3.1" })
    expect(onPersisted).toHaveBeenCalledOnce()
    expect(listeners.size).toBe(0)
  })

  it("still settles when another subscriber took the update", () => {
    const { store, advance } = makeFeed("e3.0")
    const onPersisted = vi.fn()
    watchLeaderPersisted(store, "e3.1", onPersisted)
    advance("e3.1") // the status changes, the subscription never hears of it
    expect(onPersisted).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("settles the waiters after one whose callback throws", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { store, advance } = makeFeed("e3.0")
    const after = vi.fn()
    watchLeaderPersisted(store, "e3.1", () => {
      throw new Error("journal clear failed")
    })
    watchLeaderPersisted(store, "e3.2", after)
    expect(() => advance("e3.2")).not.toThrow()
    expect(after).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("stops waiting when told to", () => {
    const { store, advance } = makeFeed("e3.0")
    const onPersisted = vi.fn()
    const stop = watchLeaderPersisted(store, "e3.2", onPersisted)
    stop()
    advance("e3.5")
    expect(onPersisted).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("shares one poll between waiters and settles them in order", () => {
    const { store, advance } = makeFeed("e3.0")
    const calls: string[] = []
    watchLeaderPersisted(store, "e3.1", () => calls.push("a"))
    watchLeaderPersisted(store, "e3.2", () => calls.push("b"))
    const stopC = watchLeaderPersisted(store, "e3.3", () => calls.push("c"))
    watchLeaderPersisted(store, "e3.4", () => calls.push("d"))
    expect(vi.getTimerCount()).toBe(1)

    stopC()
    advance("e3.2")
    expect(calls).toEqual(["a", "b"])
    advance("e3.4")
    expect(calls).toEqual(["a", "b", "d"])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("settles everything once the session is fully synced", () => {
    const { store, emit } = makeFeed("e3.0")
    const onPersisted = vi.fn()
    watchLeaderPersisted(store, "e3.4", onPersisted)
    emit({ isSynced: true })
    expect(onPersisted).toHaveBeenCalledOnce()
  })

  it("isn't fooled by another session's event taking its number in a rebase", () => {
    // This session committed e264.1. Another session's push won that number,
    // so this one rebased its edit to e264.2r1.
    const { store, emit } = makeFeed("e264.0", "e264.1")
    const onPersisted = vi.fn()
    watchLeaderPersisted(store, "e264.1", onPersisted)

    emit({ upstreamHead: "e264.1", localHead: "e264.2r1" })
    expect(onPersisted).not.toHaveBeenCalled()
    emit({ upstreamHead: "e264.2r1" })
    expect(onPersisted).toHaveBeenCalledOnce()
  })

  it("starts a fresh poll for a commit after an earlier one settled", () => {
    const { store, advance } = makeFeed("e3.0")
    const first = vi.fn()
    watchLeaderPersisted(store, "e3.1", first)
    advance("e3.1")
    expect(first).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)

    const second = vi.fn()
    watchLeaderPersisted(store, "e3.3", second)
    expect(vi.getTimerCount()).toBe(1)
    advance("e3.3")
    expect(second).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("keeps the caller's backup when the store can't report its status", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const broken = {
      syncStatus: () => {
        throw new Error("shut down")
      },
    } as unknown as Parameters<typeof watchLeaderPersisted>[0]
    const onPersisted = vi.fn()
    const onCannotConfirm = vi.fn()
    watchLeaderPersisted(broken, "e1", onPersisted, onCannotConfirm)
    expect(onPersisted).not.toHaveBeenCalled()
    expect(onCannotConfirm).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it("hands every waiter to its fallback when the store shuts down mid-wait", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { store, shutDown } = makeFeed("e3.0")
    const onPersisted = vi.fn()
    const fallbacks = [vi.fn(), vi.fn()]
    watchLeaderPersisted(store, "e3.1", onPersisted, fallbacks[0])
    watchLeaderPersisted(store, "e3.2", onPersisted, fallbacks[1])
    shutDown()
    expect(onPersisted).not.toHaveBeenCalled()
    for (const fallback of fallbacks) expect(fallback).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    warn.mockRestore()
  })
})
