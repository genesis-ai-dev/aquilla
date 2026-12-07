// AQU-2327: the Station is a tab beside the text (Sam, Oct 28).
import { afterEach, describe, expect, it } from "vitest"
import { dockView, readStoredDock, startDockLayout } from "./media-dock-layout"

describe("the Station's place in the dock", () => {
  afterEach(() => localStorage.clear())

  it("starts as a tab behind the text, which stays the shown tab", () => {
    const l = startDockLayout()
    expect(l.areas.lr).toEqual(["text", "station", "references"])
    expect(l.active.lr).toBe("text")
    const v = dockView(l, { film: true })
    expect(v.present).toContain("station")
    expect(v.isShowing("station")).toBe(false)
  })

  it("an arrangement saved before it existed gains it beside the text, wherever the text is", () => {
    localStorage.setItem("aquilla:mediaDock:f1", JSON.stringify({ areas: { ll: ["text"], lr: ["film"] }, active: { ll: "text", lr: "film" } }))
    const l = readStoredDock("f1")!
    expect(l.areas.ll).toEqual(["text", "station"])
    expect(l.active.ll).toBe("text")
  })

  it("a caller can leave it out", () => {
    expect(dockView(startDockLayout(), { film: false, station: false }).present).toEqual(["text"])
  })
})

// COMEANDSEE batch 3 (board 18): References, a tab on the right while the
// file has references, never the shown tab to start with.
describe("the References panel's place in the dock", () => {
  afterEach(() => localStorage.clear())

  it("is a tab behind the text only while the file has references", () => {
    const l = startDockLayout()
    expect(dockView(l, { film: true }).present).not.toContain("references")
    const v = dockView(l, { film: true, references: true })
    expect(v.list("lr")).toEqual(["text", "station", "references"])
    expect(v.activeOf("lr")).toBe("text")
    expect(v.isShowing("references")).toBe(false)
  })

  it("an arrangement saved before it existed gains it on the right", () => {
    localStorage.setItem("aquilla:mediaDock:f1", JSON.stringify({ areas: { ll: ["text", "station"], lr: ["film"] }, active: { ll: "text", lr: "film" } }))
    const l = readStoredDock("f1")!
    expect(l.areas.lr).toEqual(["film", "references"])
    expect(l.active.lr).toBe("film")
  })

  it("with every panel saved on the left, it goes behind the text there, not into a column of its own", () => {
    localStorage.setItem("aquilla:mediaDock:f1", JSON.stringify({ areas: { ll: ["film", "text", "station"], lr: [] }, active: { ll: "text", lr: null } }))
    const l = readStoredDock("f1")!
    expect(l.areas).toEqual({ ll: ["film", "text", "station", "references"], lr: [] })
    expect(l.active.ll).toBe("text")
    expect(dockView(l, { film: true, references: true }).exists("lr")).toBe(false)
  })
})
