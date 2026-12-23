import { describe, expect, it } from "vitest"
import type { TFunction } from "@/lib/i18n/I18nProvider"
import { milestoneDisplayLabel } from "./milestone-display-label"

const t: TFunction = (key, vars) => `⟦${key}${vars ? ` ${Object.values(vars).join("|")}` : ""}⟧`

describe("milestoneDisplayLabel", () => {
  it("translates the names the importer makes up, keeping a slide's own title", () => {
    expect(milestoneDisplayLabel({ key: "s", kind: "story", label: "Story 3" }, t)).toMatch(/^⟦.* 3⟧$/)
    expect(milestoneDisplayLabel({ key: "p", kind: "part", label: "Part 2" }, t)).toMatch(/^⟦.* 2⟧$/)
    expect(milestoneDisplayLabel({ key: "s", kind: "slide", label: "Slide 4: Welcome" }, t)).toMatch(/^⟦.* 4\|Welcome⟧$/)
    expect(milestoneDisplayLabel({ key: "time:untimed", kind: "time-range", label: "Untimed" }, t)).toMatch(/^⟦/)
  })

  it("leaves names from the file and from people alone", () => {
    expect(milestoneDisplayLabel({ key: "u", kind: "user", label: "Part 2" }, t)).toBe("Part 2")
    expect(milestoneDisplayLabel({ key: "h", kind: "section", label: "Section 2" }, t)).toBe("Section 2")
    expect(milestoneDisplayLabel({ key: "c", kind: "chapter", label: "Matthew 1" }, t)).toBe("Matthew 1")
  })
})
