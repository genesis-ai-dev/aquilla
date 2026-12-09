import { afterEach, describe, expect, it } from "vitest"
import { parseInertHtml } from "./inert-html"
import { spyOnLiveInnerHtml } from "./inert-html-spy"
import { readSourceDistributionSlots } from "@/lib/idml/segment-distribution"
import { plainTextFromProtectedHtml } from "@/lib/idml/protected-html"

declare global {
  interface Window {
    __inertHtmlHits?: number
  }
}

const PAYLOAD =
  '<p><span data-idml-slot="0" data-idml-character-style="CharacterStyle/Bold">Word</span>' +
  '<img src="x" onerror="window.__inertHtmlHits = (window.__inertHtmlHits ?? 0) + 1"></p>'

describe("parseInertHtml", () => {
  afterEach(() => {
    delete window.__inertHtmlHits
  })

  it("parses into a document that is not the live page", () => {
    const container = parseInertHtml(PAYLOAD)
    expect(container.ownerDocument).not.toBe(document)
    // No browsing context: nothing in it can load or run.
    expect(container.ownerDocument.defaultView).toBeNull()
  })

  it("keeps the queries callers rely on", () => {
    const container = parseInertHtml(PAYLOAD)
    const paragraph = container.firstElementChild
    expect(paragraph instanceof HTMLParagraphElement).toBe(true)
    expect(container.children).toHaveLength(1)
    const slot = container.querySelector('span[data-idml-slot="0"]')
    expect(slot?.getAttribute("data-idml-character-style")).toBe("CharacterStyle/Bold")
    expect(paragraph?.outerHTML).toContain('data-idml-slot="0"')
  })

  it("IDML helpers never parse cell HTML into the live page", async () => {
    const spy = spyOnLiveInnerHtml()
    try {
      expect(readSourceDistributionSlots(PAYLOAD, [0])).toEqual([
        { index: 0, style: "CharacterStyle/Bold", text: "Word" },
      ])
      expect(plainTextFromProtectedHtml(PAYLOAD, [])).toBe("Word")
      expect(spy.calls.filter((html) => html.includes("onerror"))).toEqual([])
    } finally {
      spy.restore()
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(window.__inertHtmlHits).toBeUndefined()
  })

  it("the spy does catch a live-document parse", () => {
    const spy = spyOnLiveInnerHtml()
    try {
      document.createElement("div").innerHTML = "<b>x</b>"
      expect(spy.calls).toEqual(["<b>x</b>"])
    } finally {
      spy.restore()
    }
  })
})
