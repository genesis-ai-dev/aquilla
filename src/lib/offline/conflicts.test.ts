import { describe, it, expect, beforeEach } from "vitest"
import { act, renderHook } from "@testing-library/react"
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
  __resetConflictsForTests()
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

  it("finds a cell's conflict whatever its lane key", () => {
    markConflict("p|f|c|target|lane-xyz", { projectId: "p", fileId: "f", cellId: "c", value: "x" })
    expect(conflictForCell(getConflictDetails(), "p", "f", "c")?.key).toBe("p|f|c|target|lane-xyz")
    expect(conflictForCell(getConflictDetails(), "p", "f", "other")).toBeUndefined()
  })
})
