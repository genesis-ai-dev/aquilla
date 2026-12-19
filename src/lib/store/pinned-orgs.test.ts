import { describe, it, expect, beforeEach } from "vitest"
import {
  getPinnedOrgIds,
  isOrgPinned,
  pinOrg,
  resetPinnedOrgsForTests,
  toggleOrgPin,
  unpinOrg,
} from "./pinned-orgs"

const KEY = (user: string) => `aq.pinned-orgs.v1:${user}`

beforeEach(() => {
  localStorage.clear()
  resetPinnedOrgsForTests()
})

describe("pinned orgs (AQU-2886)", () => {
  it("has no pins for a user who has never pinned one", () => {
    expect(getPinnedOrgIds("anna")).toEqual([])
    expect(isOrgPinned("anna", 7)).toBe(false)
  })

  it("keeps pins in the order they were made", () => {
    pinOrg("anna", 9)
    pinOrg("anna", 2)
    pinOrg("anna", 5)
    expect(getPinnedOrgIds("anna")).toEqual([9, 2, 5])
  })

  it("pinning the same org twice does not list it twice", () => {
    pinOrg("anna", 9)
    pinOrg("anna", 9)
    expect(getPinnedOrgIds("anna")).toEqual([9])
  })

  it("unpinning leaves the other pins in order", () => {
    pinOrg("anna", 9)
    pinOrg("anna", 2)
    pinOrg("anna", 5)
    unpinOrg("anna", 2)
    expect(getPinnedOrgIds("anna")).toEqual([9, 5])
    expect(isOrgPinned("anna", 2)).toBe(false)
  })

  it("toggles both ways", () => {
    toggleOrgPin("anna", 4)
    expect(isOrgPinned("anna", 4)).toBe(true)
    toggleOrgPin("anna", 4)
    expect(isOrgPinned("anna", 4)).toBe(false)
  })

  it("survives a reload — the pins are read back from storage", () => {
    pinOrg("anna", 9)
    pinOrg("anna", 2)
    resetPinnedOrgsForTests()
    expect(getPinnedOrgIds("anna")).toEqual([9, 2])
  })

  it("keys pins per user, so one account never sees another's", () => {
    pinOrg("anna", 9)
    pinOrg("bob", 3)
    expect(getPinnedOrgIds("anna")).toEqual([9])
    expect(getPinnedOrgIds("bob")).toEqual([3])
    expect(localStorage.getItem(KEY("anna"))).toBe("[9]")
    expect(localStorage.getItem(KEY("bob"))).toBe("[3]")
  })

  it("removes the key once the last pin is gone", () => {
    pinOrg("anna", 9)
    unpinOrg("anna", 9)
    expect(localStorage.getItem(KEY("anna"))).toBeNull()
  })

  it("reads an unparseable or wrongly shaped store as empty", () => {
    localStorage.setItem(KEY("anna"), "not json")
    expect(getPinnedOrgIds("anna")).toEqual([])
    resetPinnedOrgsForTests()
    localStorage.setItem(KEY("anna"), '{"orgs":[1]}')
    expect(getPinnedOrgIds("anna")).toEqual([])
  })

  it("drops non-numeric and duplicate entries a hand-edited store holds", () => {
    localStorage.setItem(KEY("anna"), '[3,"4",null,3,5]')
    expect(getPinnedOrgIds("anna")).toEqual([3, 5])
  })
})
