import { beforeEach, describe, expect, it } from "vitest"
import {
  MEDIA_VIEW_BODY_CLASS,
  canRestore,
  dockView,
  enterFullScreen,
  foldRegion,
  fullScreenRegion,
  leftPanelOpened,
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

    // AQU-2497 (review, Nov 9): it used to drop the whole note, so the rest
    // could no longer be restored.
    it("showing or unfolding something else ends full screen and takes only that off the note", () => {
      const { layout } = enterFullScreen(startDockLayout(), FILM, "tl", "files")
      expect(showPanel(layout, "film").fullUndo).toEqual(["lr", "left:files"])
      expect(unfoldRegion(layout, "lr").fullUndo).toEqual(["ll", "left:files"])
      // The text moved onto the film's folded area: that area opens, and the
      // text's own area is gone with nothing in it.
      expect(movePanel(layout, "text", "ll").fullUndo).toEqual(["lr", "left:files"])
      expect(leftPanelOpened(layout).fullUndo).toEqual(["ll", "lr"])
      expect(leftPanelOpened(startDockLayout())).toEqual(startDockLayout())
    })

    it("can be restored while anything on the note is still folded, not only while one region has the whole view", () => {
      const { layout } = enterFullScreen(startDockLayout(), FILM, "tl", "files")
      // The text shown again: two regions open, the film and the left panel still folded.
      const text = showPanel(layout, "text")
      expect(fullScreenRegion(dockView(text, FILM), true)).toBeNull()
      expect(canRestore(dockView(text, FILM), true)).toBe(true)
      // The left panel open again (a reload): the film is still folded.
      expect(canRestore(dockView(leftPanelOpened(text), FILM), false)).toBe(true)
      // Only the left panel left on the note: restorable while it is folded.
      const film = showPanel(text, "film")
      expect(film.fullUndo).toEqual(["left:files"])
      expect(canRestore(dockView(film, FILM), true)).toBe(true)
      expect(canRestore(dockView(film, FILM), false)).toBe(false)
      // Everything open again by hand: the note is empty, nothing to restore.
      expect(leftPanelOpened(film).fullUndo).toEqual([])
      // A region on the note that this file no longer has brings nothing back.
      const filmOnly = showPanel(leftPanelOpened(layout), "text")
      expect(filmOnly.fullUndo).toEqual(["ll"])
      expect(canRestore(dockView(filmOnly, NO_FILM), false)).toBe(false)
    })

    // AQU-2497 (review, Nov 9): an old note was added to, so Esc reopened what
    // the person had kept folded since.
    it("a full screen begun from a layout that is not full screen starts a fresh note", () => {
      // Long ago: full screen, a reload, ⌥2. The text is still folded and on the note.
      const old = { ...startDockLayout(), folded: { tl: false, ll: false, lr: true }, fullUndo: ["lr" as const] }
      const { layout } = enterFullScreen(old, FILM, "tl", "files")
      expect(layout.fullUndo).toEqual(["ll", "left:files"])
      expect(dockView(restoreFromFullScreen(layout).layout, FILM).openRegions).toEqual(["tl", "ll"])
      // Full screen by hand (everything else folded), with the left panel open: still fresh.
      const byHand = { ...startDockLayout(), folded: { tl: false, ll: true, lr: true }, fullUndo: ["lr" as const] }
      expect(enterFullScreen(byHand, FILM, "tl", "files").layout.fullUndo).toEqual(["left:files"])
    })

    it("full screen on another region while full screen is on keeps the first note, so Restore goes back to where it began", () => {
      const first = enterFullScreen(startDockLayout(), FILM, "tl", "files").layout
      // The left panel is folded now, so no tab is passed.
      const second = enterFullScreen(first, FILM, "ll", null).layout
      expect(fullScreenRegion(dockView(second, FILM), true)).toBe("ll")
      expect(second.fullUndo).toEqual(["lr", "left:files", "tl"])
      const back = restoreFromFullScreen(second)
      expect(dockView(back.layout, FILM).openRegions).toEqual(["tl", "ll", "lr"])
      expect(back.leftTab).toBe("files")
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
      expect(l.areas).toEqual({ ll: ["film"], lr: ["text", "station", "references"] })
      expect(l.folded.tl).toBe(false)
      expect(l.fullUndo).toEqual(["ll", "left:files"])
      localStorage.setItem("aquilla:mediaDock:f1", "{not json")
      expect(readStoredDock("f1")).toBeNull()
    })
  })
})

// AQU-2341: the expanded search results cover the media view from a sibling
// layer at z-20. The ruler, the playhead and the resize grips inside the view
// are z-20 as well and come later in the page, so without a stacking context of
// their own they won the tie and drew over the results (and could be grabbed
// through them). Paint order is the browser's; what is pinned here is the class
// that decides it.
describe("the media view's body under the search results (AQU-2341)", () => {
  it("is its own stacking context", () => {
    expect(MEDIA_VIEW_BODY_CLASS.split(/\s+/)).toContain("isolate")
  })
  it("keeps the box it had: it still fills the column and may shrink", () => {
    expect(MEDIA_VIEW_BODY_CLASS.split(/\s+/)).toEqual(expect.arrayContaining(["min-h-0", "flex-1"]))
  })
  it("adds no z-index of its own, which would lift it back over the results", () => {
    expect(MEDIA_VIEW_BODY_CLASS).not.toMatch(/(^|\s)-?z-/)
  })
})
