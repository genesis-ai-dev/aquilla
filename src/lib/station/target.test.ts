import { afterEach, describe, expect, it, vi } from "vitest"
import { __resetStationTargetForTests, followNewTake, getStationTarget, onStationShowRequest, openHiddenPick, openInStation, pickWhileHidden } from "./target"

describe("the Station's open recording", () => {
  afterEach(() => __resetStationTargetForTests())

  it("opens a take and, when asked, asks for its tab to show", () => {
    const show = vi.fn()
    onStationShowRequest(show)
    openInStation({ fileId: "f", cellId: "c", audioId: "a.webm" })
    expect(getStationTarget()).toEqual({ fileId: "f", cellId: "c", audioId: "a.webm" })
    expect(show).not.toHaveBeenCalled()
    openInStation({ fileId: "f", cellId: "c", audioId: "a.webm" }, { show: true })
    expect(show).toHaveBeenCalledTimes(1)
  })

  // Found in the browser (Oct 30): "Edit in the Station" froze the page. The
  // workspace's listener shows the tab inside a flushSync, its effect then
  // re-subscribes a NEW listener, and the walk over the live Set reached it,
  // and the next one, forever.
  it("asks each listener once, even when one re-subscribes while it runs", () => {
    let calls = 0
    let off: () => void = () => {}
    const listen = () => {
      calls += 1
      if (calls > 50) throw new Error("called again and again")
      off()
      off = onStationShowRequest(listen)
    }
    off = onStationShowRequest(listen)
    openInStation({ fileId: "f", cellId: "c", audioId: "a.webm" }, { show: true })
    expect(calls).toBe(1)
  })

  // Sam, Nov 30: a take clicked on the timeline before the Station was opened
  // didn't show in it until it was clicked again.
  it("opens the take chosen while it was hidden when it shows", () => {
    pickWhileHidden({ fileId: "f", cellId: "c", audioId: "a.webm" })
    expect(getStationTarget()).toBeNull()
    openHiddenPick()
    expect(getStationTarget()).toEqual({ fileId: "f", cellId: "c", audioId: "a.webm" })
  })

  it("lets a later way in win over a take chosen while it was hidden", () => {
    pickWhileHidden({ fileId: "f", cellId: "c", audioId: "a.webm" })
    openInStation({ fileId: "f", cellId: "d", audioId: "b.webm" }, { show: true })
    openHiddenPick()
    expect(getStationTarget()).toEqual({ fileId: "f", cellId: "d", audioId: "b.webm" })
  })

  // Sam, Nov 30: after re-recording a line, the Station stayed on the take
  // recorded over instead of the new one.
  it("moves to a new take recorded on the line it shows", () => {
    openInStation({ fileId: "f", cellId: "c", audioId: "old.webm" })
    followNewTake("c", "new.webm")
    expect(getStationTarget()).toEqual({ fileId: "f", cellId: "c", audioId: "new.webm" })
  })

  it("stays put when the new take is on another line", () => {
    openInStation({ fileId: "f", cellId: "c", audioId: "old.webm" })
    followNewTake("d", "new.webm")
    expect(getStationTarget()).toEqual({ fileId: "f", cellId: "c", audioId: "old.webm" })
  })

  it("opens the new take when the line was chosen while the Station was hidden", () => {
    pickWhileHidden({ fileId: "f", cellId: "c", audioId: "old.webm" })
    followNewTake("c", "new.webm")
    openHiddenPick()
    expect(getStationTarget()).toEqual({ fileId: "f", cellId: "c", audioId: "new.webm" })
  })
})
