// AQU-2503 (third review, Nov 10), finding 8: a refused Undo or Redo of a
// Show or Hide gave two messages, the history's "you can no longer make that
// change" and the change's own. The change says why, once (`reported`); the
// history says nothing more. Every other skip is still announced.
import { afterEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { toast } from "@/components/ui/toast"
import { useHistoryReporter } from "./useHistoryReporter"

const step = { labelKey: "editor.history.stepShowRow" }

afterEach(() => vi.restoreAllMocks())

describe("useHistoryReporter", () => {
  it("says nothing more for a skip the change has already reported", () => {
    const add = vi.spyOn(toast, "add").mockImplementation(() => "")
    const { result } = renderHook(() => useHistoryReporter())
    result.current("redo", { step, outcome: { kind: "skipped", reason: "notAllowed", reported: true } })
    expect(add).not.toHaveBeenCalled()
  })

  it("still announces a skip nothing else reported", () => {
    const add = vi.spyOn(toast, "add").mockImplementation(() => "")
    const { result } = renderHook(() => useHistoryReporter())
    result.current("redo", { step, outcome: { kind: "skipped", reason: "notAllowed" } })
    expect(add).toHaveBeenCalledTimes(1)
  })

  // Browser pass (Nov 10): the toasts read "Undid: Show row" while the menu
  // says "Show cell". The menu's words, in both directions.
  it("names a Show or a Hide in the menu's words", () => {
    const add = vi.spyOn(toast, "add").mockImplementation(() => "")
    const { result } = renderHook(() => useHistoryReporter())
    result.current("undo", { step, outcome: { kind: "done" } })
    result.current("redo", { step: { labelKey: "editor.history.stepHideRow" }, outcome: { kind: "done" } })
    expect(add.mock.calls.map(([arg]) => (arg as { title: string }).title)).toEqual(["Undid: Show cell", "Redid: Hide cell"])
  })
})
