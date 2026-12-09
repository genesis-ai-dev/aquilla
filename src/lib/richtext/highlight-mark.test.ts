import { describe, it, expect } from "vitest"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import { HighlightMark } from "./highlight-mark"

describe("HighlightMark", () => {
  it("keeps a Word line's <mark> through the editor, and drops it without the mark", () => {
    const html = "<p>Adaptez <mark>cet exemple</mark> ici.</p>"
    const kept = new Editor({ extensions: [StarterKit, HighlightMark], content: html })
    expect(kept.getHTML()).toBe(html)
    kept.destroy()
    const lost = new Editor({ extensions: [StarterKit], content: html })
    expect(lost.getHTML()).toBe("<p>Adaptez cet exemple ici.</p>")
    lost.destroy()
  })
})
