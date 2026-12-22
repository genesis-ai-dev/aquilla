// The React half of the docking layout (useMediaDock): the paths that need
// the hook's own state, ordering and keyboard, which the pure rules in
// media-dock-layout.test.ts cannot reach. (Review of AQU-2196, Oct 29.)
//
// The panel library draws nothing here, so each panel's handle is a recorder:
// what the dock asks of the sizes is what these tests read. Geometry itself
// is the browser pass's job.

import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useMemo, useState } from "react"
import { DOCK_HOST_MOVING, movePanel, startDockLayout, writeStoredDock } from "./media-dock-layout"
import { useMediaDock } from "./useMediaDock"
import { writeStoredVideoPaneWidth } from "./video-pane-layout"
import { noteFittedTimelinePaneHeight } from "./timeline-pane-layout"

type Handle = {
  resize: ReturnType<typeof vi.fn>
  expand: ReturnType<typeof vi.fn>
  collapse: ReturnType<typeof vi.fn>
  getSize: () => { asPercentage: number; inPixels: number }
  isCollapsed: () => boolean
}
const handles = vi.hoisted(() => ({}) as Record<"tl" | "body" | "ll" | "lr", Handle>)

vi.mock("react-resizable-panels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-resizable-panels")>()
  const React = await import("react")
  // The order useMediaDock asks for them in.
  const ORDER = ["tl", "body", "ll", "lr"] as const
  let made = 0
  return {
    ...actual,
    usePanelRef: () =>
      React.useState(() => {
        const handle: Handle = {
          resize: vi.fn(),
          expand: vi.fn(),
          collapse: vi.fn(),
          // Every region laid out and open: nothing for the repairs to do.
          getSize: () => ({ asPercentage: 50, inPixels: 400 }),
          isCollapsed: () => false,
        }
        handles[ORDER[made++ % ORDER.length]] = handle
        return { current: handle }
      })[0],
  }
})

const START = { timelineHeight: 304, videoWidth: 288 }

type Props = { fileId: string; filmPresent?: boolean; covered?: boolean }

/** The dock beside a left panel that really folds and reopens, open on Files. */
function useDockBesideLeftPanel({ fileId, filmPresent = true, covered }: Props) {
  const [tab, setTab] = useState<string | null>("files")
  const left = useMemo(() => ({ tab, isRail: true, setTab }), [tab])
  const dock = useMediaDock({ fileId, timelineStacked: true, filmPresent, start: START, left, covered })
  return { dock, leftTab: tab, setLeftTab: setTab }
}

const setup = (fileId = "f1", filmPresent = true) =>
  renderHook((p: Props) => useDockBesideLeftPanel(p), { initialProps: { fileId, filmPresent } as Props })

/** A key pressed with the focus outside every region. */
const press = (init: KeyboardEventInit) =>
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }))
  })
const FULL_SCREEN = { code: "KeyF", key: "F", metaKey: true, shiftKey: true }
const SHOW_TIMELINE = { code: "Digit1", key: "1", altKey: true }
const SHOW_FILM = { code: "Digit2", key: "2", altKey: true }
const SHOW_TEXT = { code: "Digit3", key: "3", altKey: true }
const ESC = { code: "Escape", key: "Escape" }

/**
 * Esc pressed, cancelable as a real key is, with the focus in a region (blade
 * mode is the timeline's) or in none (a toast's Esc). Returns what a later
 * Esc listener on the window saw: Record now, a toast and a selection of lines
 * each stand down when the key was already taken (`defaultPrevented`).
 */
function escThenLaterListenerSaw(region: "tl" | "ll" | "lr" | null): boolean[] {
  const seen: boolean[] = []
  const later = (e: KeyboardEvent) => {
    if (e.key === "Escape") seen.push(e.defaultPrevented)
  }
  window.addEventListener("keydown", later)
  const box = document.createElement("div")
  if (region) box.dataset.mediaRegion = region
  const inside = document.createElement("button")
  box.appendChild(inside)
  document.body.appendChild(box)
  inside.focus()
  try {
    act(() => {
      inside.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...ESC }))
    })
  } finally {
    window.removeEventListener("keydown", later)
    box.remove()
  }
  return seen
}

const nextFrame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))

describe("useMediaDock", () => {
  beforeEach(() => {
    localStorage.clear()
  })

  describe("full screen keeps its way back", () => {
    // Review finding 2: the folded timeline unfolds through flushSync, whose
    // commit ran the "left panel opened by hand ends full screen" effect
    // while the left panel was still open, and the note was dropped.
    it("from a folded timeline with the left panel open (⌘⇧F, then Esc)", () => {
      writeStoredDock("f1", { ...startDockLayout(), folded: { tl: true, ll: false, lr: false } })
      const { result } = setup()
      press(FULL_SCREEN)
      expect(result.current.dock.fullRegion).toBe("tl")
      expect(result.current.leftTab).toBeNull()
      expect(result.current.dock.layout.fullUndo).toEqual(["ll", "lr", "left:files"])
      expect(result.current.dock.canRestore).toBe(true)

      press(ESC)
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll", "lr"])
      expect(result.current.leftTab).toBe("files")
      expect(result.current.dock.layout.fullUndo).toEqual([])
    })

    // AQU-2327, found in the browser walk: Esc in the Station closed its
    // Insert menu AND ended full screen. A panel with something of its own to
    // dismiss keeps that Esc; once it has nothing, Esc restores as before.
    it("leaves Esc to a panel that has something of its own to dismiss", () => {
      const { result } = setup()
      press(FULL_SCREEN)
      expect(result.current.dock.canRestore).toBe(true)
      const panel = document.createElement("div")
      panel.dataset.ownsEscape = "true"
      const inside = document.createElement("button")
      panel.appendChild(inside)
      document.body.appendChild(panel)
      act(() => {
        inside.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...ESC }))
      })
      expect(result.current.dock.canRestore).toBe(true)
      expect(result.current.dock.fullRegion).toBe("tl")
      delete panel.dataset.ownsEscape
      act(() => {
        inside.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...ESC }))
      })
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll", "lr"])
      panel.remove()
    })

    // Review finding 6: showing the timeline while it is the full-screen
    // region changed nothing on screen but dropped the note.
    it("through Alt+1 while the timeline is the full-screen region", () => {
      const { result } = setup()
      press(FULL_SCREEN)
      expect(result.current.dock.fullRegion).toBe("tl")

      press(SHOW_TIMELINE)
      expect(result.current.dock.fullRegion).toBe("tl")
      expect(result.current.dock.layout.fullUndo).toEqual(["ll", "lr", "left:files"])
      expect(result.current.dock.canRestore).toBe(true)

      press(ESC)
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll", "lr"])
      expect(result.current.leftTab).toBe("files")
    })
  })

  // AQU-2497 (review, Nov 9): the note of what full screen folded is kept
  // until everything on it is open again. It was dropped whole by anything
  // that opened one thing, and the left panel opens on every load. Once full
  // screen has ended, the way back is the Panels menu's Restore, not Esc.
  describe("the way back from full screen survives (AQU-2497)", () => {
    it("a reload: the left panel opening on load takes only itself off the note", () => {
      const first = setup()
      press(FULL_SCREEN)
      expect(first.result.current.dock.layout.fullUndo).toEqual(["ll", "lr", "left:files"])
      first.unmount()

      // The reload: the same file, the left panel open on Files again.
      const { result } = setup()
      expect(result.current.leftTab).toBe("files")
      expect(result.current.dock.view.openRegions).toEqual(["tl"])
      expect(result.current.dock.layout.fullUndo).toEqual(["ll", "lr"])
      expect(result.current.dock.canRestore).toBe(true)

      // The left panel is open: nothing has the whole view, so Esc leaves the
      // layout alone, and the Panels menu's Restore is the way back.
      press(ESC)
      expect(result.current.dock.view.openRegions).toEqual(["tl"])
      act(() => result.current.dock.restore())
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll", "lr"])
      expect(result.current.dock.layout.fullUndo).toEqual([])
      expect(result.current.dock.canRestore).toBe(false)
    })

    it("⌥1 from the Text in full screen, with the timeline folded before: Restore still brings back the film and the left panel", () => {
      writeStoredDock("f1", { ...startDockLayout(), folded: { tl: true, ll: false, lr: false } })
      const { result } = setup()
      // The focus is in the Text (bottom right).
      const text = document.createElement("div")
      text.dataset.mediaRegion = "lr"
      const inside = document.createElement("button")
      text.appendChild(inside)
      document.body.appendChild(text)
      inside.focus()
      try {
        press(FULL_SCREEN)
        expect(result.current.dock.fullRegion).toBe("lr")
        // The timeline was folded already: full screen folded the film and the left panel.
        expect(result.current.dock.layout.fullUndo).toEqual(["ll", "left:files"])

        press(SHOW_TIMELINE)
        expect(result.current.dock.view.openRegions).toEqual(["tl", "lr"])
        expect(result.current.dock.layout.fullUndo).toEqual(["ll", "left:files"])
        expect(result.current.dock.canRestore).toBe(true)

        press(ESC)
        expect(result.current.dock.view.openRegions).toEqual(["tl", "lr"])
        act(() => result.current.dock.restore())
        expect(result.current.dock.view.openRegions).toEqual(["tl", "ll", "lr"])
        expect(result.current.leftTab).toBe("files")
        expect(result.current.dock.layout.fullUndo).toEqual([])
      } finally {
        text.remove()
      }
    })

    it("a panel shown by hand comes off the note; the rest is still restored", () => {
      const { result } = setup()
      press(FULL_SCREEN) // the timeline
      act(() => result.current.dock.show("text"))
      expect(result.current.dock.layout.fullUndo).toEqual(["ll", "left:files"])
      expect(result.current.dock.canRestore).toBe(true)
      // The last region opened by hand: only the left panel is left to restore.
      act(() => result.current.dock.show("film"))
      expect(result.current.dock.layout.fullUndo).toEqual(["left:files"])
      expect(result.current.dock.canRestore).toBe(true)
      press(ESC)
      expect(result.current.leftTab).toBeNull()
      act(() => result.current.dock.restore())
      expect(result.current.leftTab).toBe("files")
      expect(result.current.dock.layout.fullUndo).toEqual([])
      expect(result.current.dock.canRestore).toBe(false)
    })

    it("the note goes once everything on it is open again, and a later fold by hand does not bring it back", () => {
      const { result } = setup()
      press(FULL_SCREEN) // the timeline
      act(() => result.current.dock.show("film"))
      // A glance at the film, folded again by hand: Esc brings back the text
      // and the left panel, and the film stays as the person left it.
      act(() => result.current.dock.fold("ll"))
      expect(result.current.dock.fullRegion).toBe("tl")
      expect(result.current.dock.layout.fullUndo).toEqual(["lr", "left:files"])
      press(ESC)
      expect(result.current.dock.view.openRegions).toEqual(["tl", "lr"])
      expect(result.current.leftTab).toBe("files")

      // Full screen again, and everything opened again one at a time, the
      // left panel last, on another tab: nothing is left on the note.
      act(() => result.current.dock.show("film"))
      press(FULL_SCREEN)
      act(() => result.current.dock.show("text"))
      act(() => result.current.dock.show("film"))
      expect(result.current.dock.layout.fullUndo).toEqual(["left:files"])
      act(() => result.current.setLeftTab("voices"))
      expect(result.current.dock.layout.fullUndo).toEqual([])
      act(() => result.current.dock.fold("ll"))
      expect(result.current.dock.canRestore).toBe(false)
      press(ESC)
      expect(result.current.dock.view.isOpen("ll")).toBe(false)
      expect(result.current.leftTab).toBe("voices")
    })
  })

  // AQU-2497 (review, Nov 9): the note now outlives full screen, so Esc took
  // it as a way back for weeks: it unfolded panels in layouts that do not look
  // like full screen, and took the Esc meant for blade mode, a selection, a
  // toast or Record now. Esc restores only while one region has the whole
  // view; at any other time it leaves the layout alone, and the way back is
  // the Panels menu's Restore.
  describe("Esc restores only while one region has the whole view (AQU-2497)", () => {
    it("full screen, a reload, ⌥2, then Esc in blade mode: the Esc is the timeline's, and the menu's Restore still brings the text back", () => {
      const first = setup()
      press(FULL_SCREEN)
      first.unmount()
      const { result } = setup() // the reload: the left panel opens on Files
      press(SHOW_FILM)
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll"])
      expect(result.current.dock.fullRegion).toBeNull()
      expect(result.current.dock.layout.fullUndo).toEqual(["lr"])

      expect(escThenLaterListenerSaw("tl")).toEqual([false])
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll"])
      expect(result.current.dock.layout.fullUndo).toEqual(["lr"])

      expect(result.current.dock.canRestore).toBe(true)
      act(() => result.current.dock.restore())
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll", "lr"])
      expect(result.current.dock.canRestore).toBe(false)
    })

    it("after full screen has ended, Esc with the focus outside the Station reaches Record now (and a toast)", () => {
      const { result } = setup()
      press(FULL_SCREEN) // the timeline
      press(SHOW_TEXT) // the text and the Station's area open again; the film still folded
      expect(result.current.dock.fullRegion).toBeNull()
      expect(result.current.dock.canRestore).toBe(true)

      expect(escThenLaterListenerSaw("tl")).toEqual([false])
      expect(escThenLaterListenerSaw(null)).toEqual([false])
      expect(result.current.dock.view.openRegions).toEqual(["tl", "lr"])
      expect(result.current.leftTab).toBeNull()
    })

    it("while one region has the whole view, Esc is still the way back, and only the dock acts on it", () => {
      const { result } = setup()
      press(FULL_SCREEN)
      expect(escThenLaterListenerSaw("tl")).toEqual([true])
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll", "lr"])
      expect(result.current.leftTab).toBe("files")
    })
  })

  // AQU-2497 (review, Nov 9): a full screen begun from a layout that was not
  // full screen added to whatever old note was left, so Esc reopened what the
  // person had kept folded since.
  describe("a fresh full screen starts a fresh note (AQU-2497)", () => {
    it("an old note from long ago (the text kept folded since): full screen, Esc, and the text stays folded", () => {
      writeStoredDock("f1", { ...startDockLayout(), folded: { tl: false, ll: false, lr: true }, fullUndo: ["lr"] })
      const { result } = setup()
      press(FULL_SCREEN) // the timeline
      expect(result.current.dock.layout.fullUndo).toEqual(["ll", "left:files"])
      press(ESC)
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll"])
      expect(result.current.leftTab).toBe("files")
      expect(result.current.dock.canRestore).toBe(false)
    })

    it("two full screens in a row with a fold by hand between: the second restores only what it folded", () => {
      const { result } = setup()
      press(FULL_SCREEN)
      press(ESC)
      act(() => result.current.dock.fold("lr"))
      press(FULL_SCREEN)
      expect(result.current.dock.layout.fullUndo).toEqual(["ll", "left:files"])
      press(ESC)
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll"])
      expect(result.current.leftTab).toBe("files")
    })

    it("the first full screen ended by hand, the text folded by hand, then full screen again: Esc goes back to just before the second", () => {
      const { result } = setup()
      press(FULL_SCREEN) // the film, the text and the left panel fold
      press(SHOW_FILM)
      press(SHOW_TEXT)
      expect(result.current.dock.layout.fullUndo).toEqual(["left:files"])
      act(() => result.current.dock.fold("lr"))
      press(FULL_SCREEN)
      expect(result.current.dock.layout.fullUndo).toEqual(["ll"])
      press(ESC)
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll"])
      // The left panel was already folded when this full screen began.
      expect(result.current.leftTab).toBeNull()
    })
  })

  // AQU-2497 (review, Nov 9): the film in full screen, then the film removed
  // (Change video › Clear, Undo of "Link film", a teammate clearing it): the
  // film's area stopped existing with the timeline and the text still folded,
  // so nothing was open, Esc did nothing, and the blank view was saved.
  describe("the media view is never blank (AQU-2497)", () => {
    const stored = () => JSON.parse(localStorage.getItem("aquilla:mediaDock:f1") ?? "null")

    it("the film removed while it has the whole view: what full screen folded comes back", () => {
      const { result, rerender } = setup()
      act(() => result.current.dock.toggleFull("ll"))
      expect(result.current.dock.fullRegion).toBe("ll")
      expect(result.current.leftTab).toBeNull()

      rerender({ fileId: "f1", filmPresent: false })
      expect(result.current.dock.view.openRegions).toEqual(["tl", "lr"])
      expect(result.current.dock.view.isShowing("text")).toBe(true)
      expect(result.current.leftTab).toBe("files")
      expect(result.current.dock.layout.fullUndo).toEqual([])
      // …and what is saved is that, not the blank view.
      expect(stored().folded).toEqual({ tl: false, ll: false, lr: false })

      // The film linked again (Redo): it shows beside the others.
      rerender({ fileId: "f1", filmPresent: true })
      expect(result.current.dock.view.openRegions).toEqual(["tl", "ll", "lr"])
    })

    it("the film removed while the others were folded by hand: everything there is opens", () => {
      const { result, rerender } = setup()
      act(() => result.current.dock.fold("tl"))
      act(() => result.current.dock.fold("lr"))
      expect(result.current.dock.view.openRegions).toEqual(["ll"])
      rerender({ fileId: "f1", filmPresent: false })
      expect(result.current.dock.view.openRegions).toEqual(["tl", "lr"])
    })

    it("a file saved blank before this fix opens with its timeline and text", () => {
      writeStoredDock("f1", { ...startDockLayout(), folded: { tl: true, ll: false, lr: true }, fullUndo: ["tl", "lr", "left:files"] })
      const { result } = setup("f1", false)
      expect(result.current.dock.view.openRegions).toEqual(["tl", "lr"])
      expect(result.current.dock.layout.fullUndo).toEqual([])
    })
  })

  // AQU-2341 (review, Nov 9): the expanded search results are drawn over the
  // whole media view. Its layout keys rearranged a view nobody could see, and
  // ⌘⇧F went to full screen here instead of to the search across all files.
  it("leaves its keys alone while the search results cover the view, and takes them back after", () => {
    writeStoredDock("f1", { ...startDockLayout(), folded: { tl: true, ll: false, lr: false } })
    const { result, rerender } = setup()
    rerender({ fileId: "f1", covered: true })
    press(FULL_SCREEN)
    expect(result.current.dock.fullRegion).toBeNull()
    press(SHOW_TIMELINE)
    expect(result.current.dock.view.isOpen("tl")).toBe(false)

    rerender({ fileId: "f1", covered: false })
    press(FULL_SCREEN)
    expect(result.current.dock.fullRegion).toBe("tl")
  })

  // Review finding 3: the sizes went on in the switch's first commit, which
  // still held the old file's arrangement.
  it("opens the next file's film at its own width, in its own area, and leaves its text alone", async () => {
    // f1: the film bottom right at 400 px. f2: as every file starts, the film
    // bottom left, with no width of its own (its kind's 288).
    writeStoredDock("f1", movePanel(movePanel(startDockLayout(), "film", "lr"), "text", "ll"))
    writeStoredVideoPaneWidth("f1", 400)
    const { result, rerender } = setup("f1")
    await nextFrame()
    expect(result.current.dock.view.areaOf("film")).toBe("lr")
    expect(handles.lr.resize).toHaveBeenCalledWith(400)
    for (const h of Object.values(handles)) h.resize.mockClear()
    const writes = vi.spyOn(window.localStorage, "setItem")

    try {
      rerender({ fileId: "f2" })
      await nextFrame()
      expect(result.current.dock.view.areaOf("film")).toBe("ll")
      expect(handles.ll.resize).toHaveBeenCalledWith(288)
      expect(handles.lr.resize).not.toHaveBeenCalled()
      // …and f1's arrangement was never written under f2, not even for a moment.
      const underF2 = writes.mock.calls.filter(([key]) => key === "aquilla:mediaDock:f2").map(([, raw]) => JSON.parse(raw).areas)
      expect(underF2.length).toBeGreaterThan(0)
      // (AQU-2327: as every file starts, the Station a tab behind the text.)
      for (const areas of underF2) expect(areas).toEqual({ ll: ["film"], lr: ["text", "station", "references"] })
    } finally {
      writes.mockRestore()
    }
  })

  // Text folded, the page reloaded, Text turned back on: an empty 0 px column.
  // Pinned while alone in its row, the area was held at zero by the panel
  // group for good, whatever the dock asked of it after.
  it("pins a folded area only beside an open one", () => {
    const pinned = { minSize: 0, maxSize: 0 }
    writeStoredDock("f2", { ...startDockLayout(), folded: { tl: false, ll: false, lr: true } })
    const left = { tab: null, isRail: true, setTab: () => {} }
    const alone = renderHook(() =>
      useMediaDock({ fileId: "f2", timelineStacked: true, filmPresent: false, start: START, left }),
    )
    expect(alone.result.current.constraints.body).toEqual(pinned)
    expect(alone.result.current.constraints.lr).toEqual({})

    const { result } = setup()
    act(() => result.current.dock.fold("lr"))
    expect(result.current.dock.constraints.lr).toEqual(pinned)
    press(FULL_SCREEN)
    expect(result.current.dock.constraints.body).toEqual(pinned)
    expect(result.current.dock.constraints.ll).toEqual({})
    expect(result.current.dock.constraints.lr).toEqual({})
  })

  // Review finding 7, as Sources › Hide film already did.
  describe("hiding a panel", () => {
    it("one of two tabs: the other shows, and the area they share stays open", () => {
      writeStoredDock("f1", { ...startDockLayout(), areas: { ll: ["film", "text"], lr: [] }, active: { ll: "film", lr: null } })
      const { result } = setup()
      act(() => result.current.dock.hide("film"))
      expect(result.current.dock.view.isOpen("ll")).toBe(true)
      expect(result.current.dock.view.isShowing("text")).toBe(true)
      act(() => result.current.dock.hide("text"))
      expect(result.current.dock.view.isOpen("ll")).toBe(true)
      expect(result.current.dock.view.isShowing("film")).toBe(true)
    })

    it("alone in its area: the area folds", () => {
      const { result } = setup()
      act(() => result.current.dock.hide("film"))
      expect(result.current.dock.view.isOpen("ll")).toBe(false)
      expect(result.current.dock.view.isShowing("text")).toBe(true)
    })
  })

  // Station closed, the page reloaded, then the Station tab: the text was
  // display:none and laid out at 0. LegendList crashes on that collapse, and
  // again if it has to come back from it. A tab behind another keeps the
  // area's size instead.
  it("keeps the text at the area's size when the Station tab opens", () => {
    const { result } = setup()
    const ll = document.createElement("div")
    const lr = document.createElement("div")
    document.body.append(ll, lr)
    act(() => {
      result.current.dock.boxRefs.ll(ll)
      result.current.dock.boxRefs.lr(lr)
    })
    const text = result.current.dock.hosts.text!
    const station = result.current.dock.hosts.station!
    expect(text.style.display).toBe("")
    expect(text.style.visibility).toBe("")
    expect(station.style.display).not.toBe("none")
    expect(station.style.visibility).toBe("hidden")
    expect(station.style.position).toBe("absolute")

    act(() => result.current.dock.activate("station"))
    expect(result.current.dock.view.isShowing("station")).toBe(true)
    expect(result.current.dock.view.isShowing("text")).toBe(false)
    expect(text.parentElement).toBe(lr)
    expect(text.style.display).not.toBe("none")
    expect(text.style.visibility).toBe("hidden")
    expect(text.style.position).toBe("absolute")
    expect(text.inert).toBe(true)
    expect(station.style.display).toBe("")
    expect(station.style.visibility).toBe("")
    expect(station.style.position).toBe("")
    expect(station.inert).toBe(false)
    ll.remove()
    lr.remove()
  })

  // Review finding 4: what the YouTube picture listens for
  // (MediaVideoPane.test.tsx, "moved to another area by the dock").
  it("tells the film's host it is about to move, while it still sits where it was", () => {
    const { result } = setup()
    const ll = document.createElement("div")
    const lr = document.createElement("div")
    document.body.append(ll, lr)
    act(() => {
      result.current.dock.boxRefs.ll(ll)
      result.current.dock.boxRefs.lr(lr)
    })
    const film = result.current.dock.hosts.film!
    expect(film.parentElement).toBe(ll)
    const seenIn: Array<Element | null> = []
    film.addEventListener(DOCK_HOST_MOVING, () => seenIn.push(film.parentElement))

    act(() => result.current.dock.move("film", "lr"))
    expect(film.parentElement).toBe(lr)
    expect(seenIn).toEqual([ll])
    ll.remove()
    lr.remove()
  })
})

// q329 (Sam, Dec 20): until the person drags the timeline's own divider, the
// timeline follows its tracks. Which gesture ends store a height, and where a
// file opens, are the hook's: the fit's geometry is the browser pass's.
describe("the timeline fitted to its tracks (q329)", () => {
  const KEY = "aquilla:timelinePaneHeight2:"
  beforeEach(() => localStorage.clear())

  it("stores nothing at a gesture's end before the file has been fitted", () => {
    const { result } = setup("fit-a")
    act(() => {
      result.current.dock.noteResize("tl", 420)
      result.current.dock.noteLayoutSettled({ isUserInteraction: true })
    })
    expect(localStorage.getItem(KEY + "fit-a")).toBeNull()
  })

  it("a gesture on another divider leaves the fitted height unstored; the timeline's own drag stores it", () => {
    noteFittedTimelinePaneHeight("fit-b", 230)
    const { result } = setup("fit-b")
    act(() => {
      result.current.dock.noteResize("tl", 231)
      result.current.dock.noteLayoutSettled({ isUserInteraction: true })
    })
    expect(localStorage.getItem(KEY + "fit-b")).toBeNull()
    act(() => {
      result.current.dock.noteResize("tl", 300)
      result.current.dock.noteLayoutSettled({ isUserInteraction: true })
    })
    expect(localStorage.getItem(KEY + "fit-b")).toBe("300")
  })

  it("opens a file at its last fitted height, not the kind's starting height", () => {
    noteFittedTimelinePaneHeight("fit-c", 210)
    const { result } = setup("fit-c")
    expect(result.current.dock.defaults.tlHeight).toBe(210)
  })

  it("ignores heights stored under the old key, which any divider used to write", () => {
    localStorage.setItem("aquilla:timelinePaneHeight:fit-d", "460")
    const { result } = setup("fit-d")
    expect(result.current.dock.defaults.tlHeight).toBe(START.timelineHeight)
  })
})
