import { afterEach, describe, expect, it, vi } from "vitest"
import {
  cannotConfirmPersist,
  forgetStallRescueForTests,
  holdJournalUntilPersisted,
  isInOutboxInstead,
  isRescueCopyInFlight,
  isRescuedFromOfflineQueue,
  noteDiscardedFromOutbox,
  noteRescuedOutcomes,
  rescuedOutcome,
  rescueUnpersistedOfflineWrites,
  subscribeRescuedFromOfflineQueue,
  untilJournalClearedOrStalled,
} from "./offline-stall-rescue"
import { __resetLeaderStalledForTests, setLeaderStalled } from "@/lib/offline/leader-watchdog"
import type { OutboxRecord } from "./outbox"

const neverPersisted = () => () => {}

afterEach(() => {
  forgetStallRescueForTests()
  __resetLeaderStalledForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("rescueUnpersistedOfflineWrites", () => {
  it("hands the rows to IndexedDB before the copy lands, so neither queue sends them twice", async () => {
    holdJournalUntilPersisted([{ id: "e1", event: { projectId: "p1" } } as OutboxRecord], neverPersisted, () => {}, () => {})
    let markedDuringCopy = false
    await rescueUnpersistedOfflineWrites(async () => {
      markedDuringCopy = isRescuedFromOfflineQueue("e1")
    })
    expect(markedDuringCopy).toBe(true)
    expect(isRescuedFromOfflineQueue("e1")).toBe(true)
  })

  it("gives the rows back to the offline queue when the copy fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const clearJournal = vi.fn()
    holdJournalUntilPersisted([{ id: "e1", event: { projectId: "p1" } } as OutboxRecord], neverPersisted, clearJournal, () => {})
    const safe = await rescueUnpersistedOfflineWrites(async () => {
      throw new Error("disk full")
    })
    expect(safe).toBe(false)
    expect(isRescuedFromOfflineQueue("e1")).toBe(false)
    expect(clearJournal).not.toHaveBeenCalled()
  })

  it("still copies the rows when a listener throws (one reading a store that shut down)", async () => {
    // Seen in the real app: DesktopUpdatePrompt re-reads the offline queue on
    // every change, and on a shut-down store that read throws. With one edit
    // there is one rescue call, so a throw here left the edit uncopied.
    vi.spyOn(console, "warn").mockImplementation(() => {})
    subscribeRescuedFromOfflineQueue(() => {
      throw new Error("Store has been shut down")
    })
    const clearJournal = vi.fn()
    holdJournalUntilPersisted([{ id: "e1", event: { projectId: "p1" } } as OutboxRecord], cannotConfirmPersist, clearJournal, () => {})
    const copy = vi.fn(async () => {})
    expect(await rescueUnpersistedOfflineWrites(copy)).toBe(true)
    expect(copy).toHaveBeenCalledOnce()
    expect(clearJournal).toHaveBeenCalledOnce()
    // Not left "copying": it counts as IndexedDB's.
    expect(isRescueCopyInFlight("e1")).toBe(false)
    expect(isInOutboxInstead("e1")).toBe(true)
  })
})

describe("isInOutboxInstead", () => {
  it("is false until the rescue's copy has landed, so children of the row stay held back", async () => {
    holdJournalUntilPersisted([{ id: "e1", event: { projectId: "p1" } } as OutboxRecord], neverPersisted, () => {}, () => {})
    let duringCopy: boolean | undefined
    await rescueUnpersistedOfflineWrites(async () => {
      duringCopy = isInOutboxInstead("e1")
    })
    expect(duringCopy).toBe(false)
    expect(isInOutboxInstead("e1")).toBe(true)
  })
})

describe("holdJournalUntilPersisted on a store that can't confirm", () => {
  it("asks for a rescue straight away, and the rescue clears the entry", async () => {
    const clearJournal = vi.fn()
    const rescue = vi.fn()
    holdJournalUntilPersisted([{ id: "e1", event: { projectId: "p1" } } as OutboxRecord], cannotConfirmPersist, clearJournal, rescue)
    expect(rescue).toHaveBeenCalledOnce()
    expect(clearJournal).not.toHaveBeenCalled()

    expect(await rescueUnpersistedOfflineWrites(async () => {})).toBe(true)
    expect(clearJournal).toHaveBeenCalledOnce()
  })
})

describe("noteRescuedOutcomes", () => {
  it("records outcomes for rescued ids only, and returns the refused ones to hand back", async () => {
    holdJournalUntilPersisted([{ id: "e1", event: { projectId: "p1" } } as OutboxRecord], neverPersisted, () => {}, () => {})
    await rescueUnpersistedOfflineWrites(async () => {})
    const handedBack = noteRescuedOutcomes({ stale: ["other"], refused: [{ id: "e1", status: 422 }, { id: "other2", status: 422 }] })
    expect([...handedBack]).toEqual(["e1"])
    expect(rescuedOutcome("e1")).toBe("refused")
    expect(rescuedOutcome("other")).toBeUndefined()
  })

  it("hands nothing back while the leader is stalled: a 403 stays quarantined, any other refusal is dropped", async () => {
    holdJournalUntilPersisted(
      [{ id: "e1", event: { projectId: "p1" } }, { id: "e2", event: { projectId: "p1" } }] as OutboxRecord[],
      neverPersisted,
      () => {},
      () => {},
    )
    await rescueUnpersistedOfflineWrites(async () => {})
    setLeaderStalled(true)
    try {
      const handedBack = noteRescuedOutcomes({ stale: [], refused: [{ id: "e1", status: 403 }, { id: "e2", status: 422 }] })
      expect([...handedBack]).toEqual([])
      expect(rescuedOutcome("e1")).toBeUndefined()
      expect(rescuedOutcome("e2")).toBe("discarded")
    } finally {
      __resetLeaderStalledForTests()
    }
  })

  it("hands nothing back for an edit rescued because its store shut down, which reports no stall", async () => {
    // Its queue row may exist only in the dead store's memory: handed back,
    // the refused copy would leave IndexedDB with nowhere to go.
    holdJournalUntilPersisted(
      [{ id: "e1", event: { projectId: "p1" } }, { id: "e2", event: { projectId: "p1" } }] as OutboxRecord[],
      cannotConfirmPersist,
      () => {},
      () => {},
    )
    holdJournalUntilPersisted([{ id: "e3", event: { projectId: "p1" } } as OutboxRecord], neverPersisted, () => {}, () => {})
    await rescueUnpersistedOfflineWrites(async () => {})
    const handedBack = noteRescuedOutcomes({
      stale: [],
      refused: [{ id: "e1", status: 403 }, { id: "e2", status: 422 }, { id: "e3", status: 422 }],
    })
    // e3's store could still confirm it (the leader isn't stalled): handed back as usual.
    expect([...handedBack]).toEqual(["e3"])
    expect(rescuedOutcome("e1")).toBeUndefined()
    expect(rescuedOutcome("e2")).toBe("discarded")
  })
})

describe("noteDiscardedFromOutbox", () => {
  it("is undone when the copy uploads anyway, so the row is dequeued rather than reverted", async () => {
    holdJournalUntilPersisted(
      [{ id: "e1", event: { projectId: "p1" } }, { id: "e2", event: { projectId: "p1" } }] as OutboxRecord[],
      neverPersisted,
      () => {},
      () => {},
    )
    await rescueUnpersistedOfflineWrites(async () => {})
    noteDiscardedFromOutbox(["e1", "e2"])
    // e1's POST was already out when Discard was clicked; e2 really was discarded.
    noteRescuedOutcomes({ accepted: ["e1"], stale: [], refused: [] })
    expect(rescuedOutcome("e1")).toBeUndefined()
    expect(rescuedOutcome("e2")).toBe("discarded")
  })

  it("leaves a stale upload's outcome as stale", async () => {
    holdJournalUntilPersisted([{ id: "e1", event: { projectId: "p1" } } as OutboxRecord], neverPersisted, () => {}, () => {})
    await rescueUnpersistedOfflineWrites(async () => {})
    noteDiscardedFromOutbox(["e1"])
    noteRescuedOutcomes({ accepted: ["e1"], stale: ["e1"], refused: [] })
    expect(rescuedOutcome("e1")).toBe("stale")
  })
})

describe("rescueUnpersistedOfflineWrites after an error", () => {
  it("still finishes, and later rescues still run, when clearing a journal entry throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    holdJournalUntilPersisted([{ id: "e1", event: { projectId: "p1" } } as OutboxRecord], neverPersisted, () => {
      throw new Error("localStorage gone")
    }, () => {})
    expect(await rescueUnpersistedOfflineWrites(async () => {})).toBe(true)

    const copy = vi.fn(async () => {})
    holdJournalUntilPersisted([{ id: "e2", event: { projectId: "p1" } } as OutboxRecord], neverPersisted, () => {}, () => {})
    expect(await rescueUnpersistedOfflineWrites(copy)).toBe(true)
    expect(copy).toHaveBeenCalledOnce()
  })
})

describe("untilJournalClearedOrStalled", () => {
  it("waits for the journal entry to clear", async () => {
    let clear = () => {}
    const cleared = new Promise<void>((resolve) => {
      clear = resolve
    })
    let done = false
    let result: boolean | undefined
    void untilJournalClearedOrStalled(cleared).then((wasCleared) => {
      done = true
      result = wasCleared
    })
    await Promise.resolve()
    expect(done).toBe(false)
    clear()
    await vi.waitFor(() => expect(done).toBe(true))
    expect(result).toBe(true)
  })

  it("stops waiting once the leader is reported stalled", async () => {
    const wait = untilJournalClearedOrStalled(new Promise<void>(() => {}))
    setLeaderStalled(true)
    await expect(wait).resolves.toBe(false)
  })

  it("gives up after the wait", async () => {
    vi.useFakeTimers()
    const wait = untilJournalClearedOrStalled(new Promise<void>(() => {}), 1_000)
    vi.advanceTimersByTime(1_000)
    await expect(wait).resolves.toBe(false)
  })
})
