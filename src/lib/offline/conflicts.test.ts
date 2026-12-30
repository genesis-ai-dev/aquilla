import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import {
  resetClientLocalStorageOwnerForTests,
  setClientLocalStorageOwner,
} from "@/lib/frontier/client-local-storage"
import {
  __reloadConflictsForTests,
  __resetConflictsForTests,
  conflictForCell,
  dismissConflict,
  getConflictDetails,
  getConflicts,
  markConflict,
  subscribeConflicts,
  useConflicts,
} from "./conflicts"

beforeEach(() => {
  resetClientLocalStorageOwnerForTests()
  setClientLocalStorageOwner("alice")
  localStorage.clear()
  __resetConflictsForTests()
})

afterEach(() => {
  resetClientLocalStorageOwnerForTests()
  localStorage.clear()
})

describe("markConflict / dismissConflict", () => {
  it("adds and removes a key, notifying subscribers on each actual change", () => {
    let notifications = 0
    const unsubscribe = subscribeConflicts(() => {
      notifications++
    })

    markConflict("proj1:file1:GEN 1:1:target")
    expect(getConflicts().has("proj1:file1:GEN 1:1:target")).toBe(true)
    expect(notifications).toBe(1)

    // Idempotent: marking an already-conflicted key doesn't renotify.
    markConflict("proj1:file1:GEN 1:1:target")
    expect(notifications).toBe(1)

    dismissConflict("proj1:file1:GEN 1:1:target")
    expect(getConflicts().has("proj1:file1:GEN 1:1:target")).toBe(false)
    expect(notifications).toBe(2)

    // Dismissing an absent key doesn't renotify.
    dismissConflict("proj1:file1:GEN 1:1:target")
    expect(notifications).toBe(2)

    unsubscribe()
  })
})

describe("useConflicts", () => {
  it("re-renders as conflicts are marked and dismissed", () => {
    const { result } = renderHook(() => useConflicts())
    expect(result.current.has("k1")).toBe(false)

    act(() => {
      markConflict("k1")
    })
    expect(result.current.has("k1")).toBe(true)

    act(() => {
      dismissConflict("k1")
    })
    expect(result.current.has("k1")).toBe(false)
  })
})

describe("persistence and details", () => {
  // WHY: the catch-up overwrites the local copy with the winning text, so
  // this list is the user's only pointer back to their own. A restart used to
  // forget it.
  it("survives a restart, with the offline text", () => {
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "GEN 1:1", eventId: "e1", value: "offline text" })
    __reloadConflictsForTests()
    const entry = getConflictDetails().get("k1")
    expect(entry).toMatchObject({ projectId: "p", fileId: "f", cellId: "GEN 1:1", eventIds: ["e1"], value: "offline text" })
    expect(getConflicts().has("k1")).toBe(true)
  })

  it("collects a chain of stale writes on one cell, keeping the newest text", () => {
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", eventId: "e1", value: "first" })
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", eventId: "e2", value: "second" })
    // A stale validation carries no text; the commit's text stays.
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", eventId: "v2", value: null })
    expect(getConflictDetails().get("k1")).toMatchObject({ eventIds: ["e1", "e2", "v2"], value: "second" })
  })

  it("forgets a dismissed conflict across a restart too", () => {
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", value: "x" })
    dismissConflict("k1")
    __reloadConflictsForTests()
    expect(getConflicts().size).toBe(0)
  })

  it("finds a cell's conflict in the lane its edit was made in, and only there", () => {
    markConflict("p|f|c|target|lane-xyz", { projectId: "p", fileId: "f", cellId: "c", targetLang: "fr", value: "x" })
    expect(conflictForCell(getConflictDetails(), "p", "f", "c", "fr")?.key).toBe("p|f|c|target|lane-xyz")
    // WHY: a French edit's badge used to show in the Spanish view, quoting the
    // French text and opening a history that has no such entry.
    expect(conflictForCell(getConflictDetails(), "p", "f", "c", "es")).toBeUndefined()
    expect(conflictForCell(getConflictDetails(), "p", "f", "other", "fr")).toBeUndefined()
  })

  it("shows an entry whose lane is unknown in every lane", () => {
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", value: "x" })
    expect(conflictForCell(getConflictDetails(), "p", "f", "c", "")?.key).toBe("k1")
    expect(conflictForCell(getConflictDetails(), "p", "f", "c", "fr")?.key).toBe("k1")
  })
})

describe("a long backlog", () => {
  // WHY: past 1,000 the oldest entries used to vanish silently, and with them
  // the user's only pointer back to those lost edits (review of #2402). Their
  // text goes to bound storage; the badge, which opens the history holding
  // the stale branch, stays.
  it("keeps every badge past the text cap, dropping only the oldest entries' text", () => {
    let now = 1_000
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1))
    try {
      for (let i = 0; i < 1_200; i++) {
        markConflict(`k${i}`, { projectId: "p", fileId: "f", cellId: `c${i}`, eventId: `e${i}`, value: `text ${i}` })
      }
    } finally {
      clock.mockRestore()
    }
    const all = getConflictDetails()
    expect(all.size).toBe(1_200)
    expect(all.get("k0")?.value).toBeNull()
    expect(all.get("k199")?.value).toBeNull()
    expect(all.get("k200")?.value).toBe("text 200")
    expect(all.get("k1199")?.value).toBe("text 1199")
    expect(conflictForCell(all, "p", "f", "c0", "")?.key).toBe("k0")
  })
})

describe("account boundary", () => {
  // WHY: the list holds the user's own offline text. On a shared field laptop
  // the next account to sign in saw it as "your version" on its own lines.
  it("keeps each account's conflicts to that account", () => {
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", value: "alice's text" })

    setClientLocalStorageOwner("bob")
    expect(getConflicts().size).toBe(0)
    markConflict("k2", { projectId: "p", fileId: "f", cellId: "d", value: "bob's text" })

    setClientLocalStorageOwner("alice")
    expect([...getConflicts()]).toEqual(["k1"])
    expect(getConflictDetails().get("k1")?.value).toBe("alice's text")
  })

  it("tells subscribers when the account changes", () => {
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", value: "x" })
    const { result } = renderHook(() => useConflicts())
    expect(result.current.has("k1")).toBe(true)
    act(() => setClientLocalStorageOwner("bob"))
    expect(result.current.has("k1")).toBe(false)
  })

  it("writes nothing to storage before the account is known", () => {
    resetClientLocalStorageOwnerForTests()
    __resetConflictsForTests()
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", value: "x" })
    expect(localStorage.length).toBe(0)
  })

  // WHY: a conflict reported before the account resolved lived in memory
  // only, and the resolution then replaced the list with the stored one —
  // dropping the user's only pointer to their lost text (review of #2402).
  it("keeps conflicts marked before the account is known, under the account it resolves to", () => {
    resetClientLocalStorageOwnerForTests()
    __resetConflictsForTests()
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", value: "x" })

    setClientLocalStorageOwner("alice")
    expect([...getConflicts()]).toEqual(["k1"])
    __reloadConflictsForTests()
    expect(getConflictDetails().get("k1")?.value).toBe("x")
  })

  it("does not hand one account's in-between conflicts to the next account", () => {
    getConflicts()
    resetClientLocalStorageOwnerForTests()
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", value: "alice's" })
    setClientLocalStorageOwner("bob")
    expect(getConflicts().size).toBe(0)
  })

  it("never stores the list under an unscoped key", () => {
    markConflict("k1", { projectId: "p", fileId: "f", cellId: "c", value: "x" })
    const stored = Object.keys(localStorage).filter((key) => key.includes("offline-conflicts"))
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatch(/^owner:account:alice:/)
  })
})
