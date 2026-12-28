import { describe, it, expect, beforeEach } from "vitest"
import {
  GUTTER_COLLAPSED_PX,
  GUTTER_EXPANDED_PX,
  gutterWidthPx,
  defaultGutterCollapsed,
  loadGutterCollapsed,
  saveGutterCollapsed,
} from "./gutter-width"

describe("the track gutter's two widths (AQU-646 stage 3b)", () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it("is narrow enough to be worth collapsing and wide enough to be worth expanding", () => {
    // Not a tautology: the request was "fully expanded so you can see the full
    // name and all the information", and the old 128px is what failed at that.
    // Both new widths therefore have to be on the far side of it.
    expect(GUTTER_COLLAPSED_PX).toBeLessThan(128)
    expect(GUTTER_EXPANDED_PX).toBeGreaterThan(128)
    expect(gutterWidthPx(true)).toBe(GUTTER_COLLAPSED_PX)
    expect(gutterWidthPx(false)).toBe(GUTTER_EXPANDED_PX)
  })

  it("defaults to expanded on a wide window, so no file opens there with its tracks anonymous", () => {
    expect(loadGutterCollapsed("f1", defaultGutterCollapsed(1440))).toBe(false)
    expect(defaultGutterCollapsed(1024)).toBe(false)
  })

  it("q331: starts collapsed below 1024px (an iPad upright) until the person toggles it", () => {
    expect(defaultGutterCollapsed(820)).toBe(true)
    expect(defaultGutterCollapsed(744)).toBe(true)
    expect(loadGutterCollapsed("f1", defaultGutterCollapsed(820))).toBe(true)
    // Their own expand wins on the narrow window, and their collapse on a wide one.
    saveGutterCollapsed("f1", false)
    expect(loadGutterCollapsed("f1", true)).toBe(false)
    saveGutterCollapsed("f2", true)
    expect(loadGutterCollapsed("f2", false)).toBe(true)
  })

  it("remembers a toggle against the file it was made on", () => {
    saveGutterCollapsed("f1", true)
    expect(loadGutterCollapsed("f1", false)).toBe(true)
    // Sam's call, and the point of it: the OTHER file is untouched. A global
    // preference would have each visit undo the other's.
    expect(loadGutterCollapsed("f2", false)).toBe(false)
  })

  it("reads anything that is not an explicit choice as the window's default", () => {
    for (const junk of ["true", "", "{}", "null"]) {
      localStorage.setItem("aquilla:tlGutterCollapsed:f1", junk)
      expect(loadGutterCollapsed("f1", false)).toBe(false)
      expect(loadGutterCollapsed("f1", true)).toBe(true)
    }
  })

  it("does nothing at all without a file to key on", () => {
    expect(loadGutterCollapsed(null)).toBe(false)
    expect(loadGutterCollapsed(undefined)).toBe(false)
    expect(loadGutterCollapsed("")).toBe(false)
    // And a save with no file must not invent a key — `aquilla:tlGutterCollapsed:`
    // with an empty suffix would be one preference shared by every fileless
    // caller, which is exactly what per-file storage exists to avoid.
    saveGutterCollapsed(null, true)
    expect(localStorage.length).toBe(0)
  })
})
