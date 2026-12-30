// Question 279 review: the References dropdown never comes back open on its
// own — it closes when another file opens and when its button goes.
import { describe, expect, it } from "vitest"

import { CLOSED_FILE_REFERENCES_MENU, referencesMenuFor, type FileReferencesMenuState } from "./ReferencesMenu"

const openOn = (fileId: string): FileReferencesMenuState => ({ open: true, anchor: null, fileId })

describe("referencesMenuFor", () => {
  it("stays open on the file it was opened on while that file is joined", () => {
    const menu = openOn("a")
    expect(referencesMenuFor(menu, "a", true)).toBe(menu)
  })

  it("closes when another file opens", () => {
    expect(referencesMenuFor(openOn("a"), "b", true)).toBe(CLOSED_FILE_REFERENCES_MENU)
  })

  it("closes when the file is no longer joined (its button is gone)", () => {
    expect(referencesMenuFor(openOn("a"), "a", false)).toBe(CLOSED_FILE_REFERENCES_MENU)
  })

  it("keeps a link mark's request for the file it opens", () => {
    // The mark opens file b and the dropdown together: once b is open it stays.
    const menu = openOn("b")
    expect(referencesMenuFor(menu, "b", true)).toBe(menu)
  })

  it("leaves a closed dropdown alone", () => {
    expect(referencesMenuFor(CLOSED_FILE_REFERENCES_MENU, "b", false)).toBe(CLOSED_FILE_REFERENCES_MENU)
  })
})
