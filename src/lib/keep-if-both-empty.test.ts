import { describe, expect, it } from "vitest"
import { keepIfBothEmpty } from "./keep-if-both-empty"

describe("keepIfBothEmpty", () => {
  it.each([
    ["array", [] as unknown[], [] as unknown[], [1] as unknown[]],
    ["map", new Map<string, number>(), new Map<string, number>(), new Map([["a", 1]])],
    ["set", new Set<string>(), new Set<string>(), new Set(["a"])],
  ])("%s: keeps the held empty value for an empty answer, and takes any other answer", (_kind, held, emptyAnswer, fullAnswer) => {
    expect(keepIfBothEmpty(held, emptyAnswer)).toBe(held)
    expect(keepIfBothEmpty(held, fullAnswer)).toBe(fullAnswer)
    expect(keepIfBothEmpty(fullAnswer, emptyAnswer)).toBe(emptyAnswer)
  })
})
