import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { __resetMonotonicClockForTests, monotonicNow, monotonicPeek, monotonicStamps } from "./monotonic-clock"

describe("monotonicNow", () => {
  beforeEach(() => __resetMonotonicClockForTests())
  afterEach(() => vi.useRealTimers())

  it("follows the wall clock while it moves forward", () => {
    vi.useFakeTimers({ now: 10_000 })
    expect(monotonicNow()).toBe(10_000)
    vi.setSystemTime(20_000)
    expect(monotonicNow()).toBe(20_000)
  })

  // WHY: the outbox sends oldest-first by this stamp; a clock reset to an
  // earlier date must not sort a new edit ahead of the one it chains on.
  it("keeps increasing when the device clock jumps backwards, across a restart", () => {
    vi.useFakeTimers({ now: 50_000 })
    const before = monotonicNow()
    vi.setSystemTime(1_000)
    expect(monotonicNow()).toBeGreaterThan(before)
    // A fresh page: in-memory state gone, the persisted watermark still holds.
    vi.resetModules()
    return import("./monotonic-clock").then((fresh) => {
      expect(fresh.monotonicNow()).toBeGreaterThan(before + 1)
    })
  })

  it("hands a batch distinct, increasing stamps", () => {
    vi.useFakeTimers({ now: 5_000 })
    const stamps = monotonicStamps(4)
    expect(stamps).toEqual([5_000, 5_001, 5_002, 5_003])
    expect(monotonicNow()).toBe(5_004)
  })

  // WHY: "queued since" checks compared stamps with Date.now(); after the
  // clock ran backwards, records queued long before matched as new.
  it("peeks at the next stamp without taking it", () => {
    vi.useFakeTimers({ now: 50_000 })
    const old = monotonicNow()
    vi.setSystemTime(1_000)
    const since = monotonicPeek()
    expect(since).toBeGreaterThan(old)
    expect(monotonicPeek()).toBe(since)
    expect(monotonicNow()).toBe(since)
  })
})
