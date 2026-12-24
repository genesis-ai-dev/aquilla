import { describe, expect, it } from "vitest"
import { ROLE } from "@/lib/frontier/roles"
import { floorLabel } from "./constants"

describe("floorLabel", () => {
  const keyOnly = (key: string) => key

  it("takes a role's name from the catalog, the one the members pages use (AQU-3025)", () => {
    const labelKey = "settings.rosterProgress.optionMaintainer"
    expect(floorLabel(keyOnly, { level: ROLE.MAINTAINER, labelKey })).toBe("common.role.maintainer")
  })

  it("keeps the row text for a choice that is not a role", () => {
    const labelKey = "projectSettings.cellEditing.optionNone"
    expect(floorLabel(keyOnly, { level: null, labelKey })).toBe(labelKey)
  })
})
