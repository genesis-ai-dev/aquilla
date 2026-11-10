import { beforeEach, describe, expect, it } from "vitest"
import {
  canRestore,
  dockView,
  enterFullScreen,
  foldRegion,
  fullScreenRegion,
  movePanel,
  readStoredDock,
  reopenWhenBlank,
  restoreFromFullScreen,
  showPanel,
  startDockLayout,
  undoTargets,
  unfoldRegion,
  writeStoredDock,
} from "./media-dock-layout"

const FILM = { film: true }
const NO_FILM = { film: false }
/** The film and the text alone, as before the Station (AQU-2327) joined them. */
const FILM_TEXT = { film: true, station: false }

describe("the docking model", () => {
  it("starts with the film bottom left and the text bottom right, nothing folded", () => {
    const v = dockView(startDockLayout(), FILM)
    expect(v.list("ll")).toEqual(["film"])
    // AQU-2327: the Station is a tab behind the text.
    expect(v.list("lr")).toEqual(["text", "station"])
    expect(v.openRegions).toEqual(["tl", "ll", "lr"])
  })

  it("an area with no panel on this file does not exist, and is never open", () => {
    const v = dockView(startDockLayout(), NO_FILM)
    expect(v.exists("ll")).toBe(false)
    expect(v.openRegions).toEqual(["tl", "lr"])
  })

  it("folds a region, but never the last one open", () => {
    let l = foldRegion(startDockLayout(), FILM, "ll")
    l = foldRegion(l, FILM, "lr")
    expect(dockView(l, FILM).openRegions).toEqual(["tl"])
    expect(foldRegion(l, FILM, "tl")).toBe(l)
  })

  it("moving a panel to an area that has one makes tabs; the emptied area goes", () => {
    const l = movePanel(startDockLayout(), "text", "ll")
    const v = dockView(l, FILM_TEXT)
    expect(v.list("ll")).toEqual(["film", "text"])
    expect(v.activeOf("ll")).toBe("text")
    expect(v.exists("lr")).toBe(false)
    expect(v.isShowing("film")).toBe(false)
    expect(dockView(showPanel(l, "film"), FILM).isShowing("film")).toBe(true)
  })

  describe("full screen is folds, with a note of what it folded", () => {
    it("folds every other open region and the left panel, and restores exactly that", () => {
      const start = foldRegion(startDockLayout(), FILM, "lr") // the text already folded by hand
      const { layout, foldLeft } = enterFullScreen(start, FILM, "tl", "files")
      expect(foldLeft).toBe(true)
      const v = dockView(layout, FILM)
      expect(v.openRegions).toEqual(["tl"])
      expect(fullScreenRegion(v, true)).toBe("tl")
      expect(canRestore(v, true)).toBe(true)
      expect(undoTargets(layout)).toEqual(["ll", "left"])
      const back = restoreFromFullScreen(layout)
      expect(back.leftTab).toBe("files")
      // The text stays folded: full screen never folded it.
      expect(dockView(back.layout, FILM).openRegions).toEqual(["tl", "ll"])
      expect(back.layout.fullUndo).toEqual([])
    })

    it("is not full screen while the left panel is open", () => {
      const { layout } = enterFullScreen(startDockLayout(), FILM, "lr", null)
      expect(fullScreenRegion(dockView(layout, FILM), false)).toBeNull()
      expect(fullScreenRegion(dockView(layout, FILM), true)).toBe("lr")
    })

    it("showing or unfolding anything else ends it and drops the note", () => {
      const { layout } = enterFullScreen(startDockLayout(), FILM, "tl", "files")
      expect(showPanel(layout, "film").fullUndo).toEqual([])
      expect(unfoldRegion(layout, "lr").fullUndo).toEqual([])
      expect(movePanel(layout, "text", "ll").fullUndo).toEqual([])
    })

    // Review, Oct 29: Alt+1 on a full-screen timeline dropped the note, so
    // Esc no longer restored anything.
    it("unfolding the region that is already open keeps it", () => {
      const { layout } = enterFullScreen(startDockLayout(), FILM, "tl", "files")
      expect(unfoldRegion(layout, "tl")).toBe(layout)
      expect(layout.fullUndo).toEqual(["ll", "lr", "left:files"])
    })

    it("switching tabs inside the full-screen area keeps it", () => {
      const tabs = movePanel(startDockLayout(), "text", "ll")
      const { layout } = enterFullScreen(tabs, FILM_TEXT, "ll", null)
      expect(showPanel(layout, "film").fullUndo).toEqual(["tl"])
    })
  })

  // AQU-2497 (review, Nov 9): the film removed while it had the whole view.
  describe("never blank", () => {
    it("with nothing open, what full screen folded comes back, and the left panel's tab", () => {
      const { layout } = enterFullScreen(startDockLayout(), FILM, "ll", "files")
      expect(dockView(layout, FILM).openRegions).toEqual(["ll"])
      // The film goes: its area no longer exists, and nothing is open.
      expect(dockView(layout, NO_FILM).openRegions).toEqual([])
      const mended = reopenWhenBlank(layout, NO_FILM)
      expect(dockView(mended.layout, NO_FILM).openRegions).toEqual(["tl", "lr"])
      expect(mended.leftTab).toBe("files")
      expect(mended.layout.fullUndo).toEqual([])
    })

    it("keeps a fold full screen did not make", () => {
      // The timeline folded by hand, then the film in full screen.
      const start = foldRegion(startDockLayout(), FILM, "tl")
      const { layout } = enterFullScreen(start, FILM, "ll", null)
      const mended = reopenWhenBlank(layout, NO_FILM)
      expect(dockView(mended.layout, NO_FILM).openRegions).toEqual(["lr"])
    })

    it("with no note to go by, opens everything there is", () => {
      const byHand = foldRegion(foldRegion(startDockLayout(), FILM, "tl"), FILM, "lr")
      expect(dockView(reopenWhenBlank(byHand, NO_FILM).layout, NO_FILM).openRegions).toEqual(["tl", "lr"])
    })

    it("changes nothing while something is open", () => {
      const { layout } = enterFullScreen(startDockLayout(), FILM, "ll", "files")
      expect(reopenWhenBlank(layout, FILM)).toEqual({ layout, leftTab: null })
    })
  })

  describe("storage, per file", () => {
    beforeEach(() => localStorage.clear())

    it("round-trips, and reads nothing for a file never arranged", () => {
      expect(readStoredDock("f1")).toBeNull()
      const l = movePanel(foldRegion(startDockLayout(), FILM, "tl"), "text", "ll")
      writeStoredDock("f1", l)
      expect(readStoredDock("f1")).toEqual(l)
      expect(readStoredDock("f2")).toBeNull()
      writeStoredDock("f1", null)
      expect(readStoredDock("f1")).toBeNull()
    })

    it("puts a panel lost to a bad write back home, and drops junk", () => {
      localStorage.setItem(
        "aquilla:mediaDock:f1",
        JSON.stringify({ areas: { ll: ["film", "nope"], lr: ["film"] }, folded: { tl: "yes" }, fullUndo: ["ll", 3, "left:files"] }),
      )
      const l = readStoredDock("f1")!
      expect(l.areas).toEqual({ ll: ["film"], lr: ["text", "station"] })
      expect(l.folded.tl).toBe(false)
      expect(l.fullUndo).toEqual(["ll", "left:files"])
      localStorage.setItem("aquilla:mediaDock:f1", "{not json")
      expect(readStoredDock("f1")).toBeNull()
    })
  })
})
