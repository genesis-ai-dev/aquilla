import { describe, expect, it } from "vitest"
import { orderDependenciesFirst } from "./dependency-order"

type W = { id: string; deps: string[] }
const order = (items: W[]) => orderDependenciesFirst(items, (w) => w.id, (w) => w.deps).map((w) => w.id)

describe("orderDependenciesFirst", () => {
  it("keeps the given order when nothing depends on a later item", () => {
    expect(order([{ id: "a", deps: [] }, { id: "b", deps: ["a"] }, { id: "c", deps: [] }])).toEqual(["a", "b", "c"])
  })

  // WHY: a device clock that went backwards sorts an edit ahead of its parent;
  // sent in that order the server logs the newer edit stale and keeps the older text.
  it("moves a parent ahead of the edit chained on it", () => {
    expect(order([{ id: "c2", deps: ["c1"] }, { id: "x", deps: [] }, { id: "c1", deps: ["h"] }])).toEqual(["c1", "c2", "x"])
  })

  it("follows chains several links deep, and validations of a queued commit", () => {
    expect(
      order([
        { id: "v3", deps: ["c3"] },
        { id: "c3", deps: ["c2"] },
        { id: "c2", deps: ["c1"] },
        { id: "c1", deps: [] },
      ]),
    ).toEqual(["c1", "c2", "c3", "v3"])
  })

  it("ignores dependencies that are not queued, and survives a cycle", () => {
    expect(order([{ id: "a", deps: ["b"] }, { id: "b", deps: ["a"] }, { id: "c", deps: ["zzz"] }])).toEqual(["b", "a", "c"])
  })
})
