/**
 * AQU-2874 regression guard: the selection bubble is measured from the cell's
 * editable box, never from the selection itself.
 *
 * Anchored to the selection, `placement: "top"` put the toolbar on the line
 * directly above the selected words — inside the same cell — so selecting a
 * word on line 2 hid line 1 of the very text being edited.
 */
import { describe, expect, it } from "vitest"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import { bubbleAnchorElement } from "./bubble-anchor"

function elementWithRect(rect: Partial<DOMRect>): HTMLElement {
  const el = document.createElement("div")
  document.body.appendChild(el)
  el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 0, height: 0, x: 0, y: 0, bottom: 0, right: 0, toJSON: () => ({}), ...rect }) as DOMRect
  return el
}

describe("bubbleAnchorElement", () => {
  it("skips a delayed toolbar measurement after the editor was destroyed", () => {
    const editor = new Editor({ extensions: [StarterKit] })
    editor.destroy()
    expect(bubbleAnchorElement(editor)).toBeNull()
  })

  it("measures the editable box, not the selection", () => {
    const dom = elementWithRect({ top: 120, bottom: 168, left: 40, right: 400, height: 48 })
    const anchor = bubbleAnchorElement({ view: { dom } })
    expect(anchor).not.toBeNull()
    // The whole cell's box: "top" is then above the cell's first line, where
    // no line of its text can be underneath the toolbar.
    expect(anchor?.getBoundingClientRect().top).toBe(120)
    expect(anchor?.getBoundingClientRect().height).toBe(48)
    expect(anchor?.contextElement).toBe(dom)
    expect(anchor?.getClientRects()).toHaveLength(1)
  })

  it("re-reads the rect on every call, so scrolling and growing cells follow", () => {
    const dom = document.createElement("div")
    document.body.appendChild(dom)
    let top = 100
    dom.getBoundingClientRect = () => ({ top, bottom: top + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    const anchor = bubbleAnchorElement({ view: { dom } })
    expect(anchor?.getBoundingClientRect().top).toBe(100)
    top = 60
    expect(anchor?.getBoundingClientRect().top).toBe(60)
  })

  it("falls back to the plugin default when there is nothing mounted to measure", () => {
    expect(bubbleAnchorElement(null)).toBeNull()
    expect(bubbleAnchorElement({ view: null })).toBeNull()
    expect(bubbleAnchorElement({ view: { dom: null } })).toBeNull()
    // Detached: a rect read off it would be all zeros, i.e. the top-left of the
    // viewport — worse than the selection rect it replaced.
    expect(bubbleAnchorElement({ view: { dom: document.createElement("div") } })).toBeNull()
  })
})
