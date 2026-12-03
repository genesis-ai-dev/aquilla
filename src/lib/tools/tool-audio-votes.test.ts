// AQU-2733 review 5: a tool is not a person. It can tell the app's automatic
// vote from a person's approval, and its validate never turns the automatic
// one into an approval.

import { describe, it, expect } from "vitest"
import { toolAudioTake, toolValidateLeavesAuto } from "./tool-audio-votes"

const take = (over: Record<string, unknown> = {}) => ({
  audioId: "a1", label: null, slot: "recording", validators: ["ana"], validatorCount: 1,
  isGenerated: false, canValidate: true, ...over,
}) as Parameters<typeof toolAudioTake>[0]

describe("audio.takes tells the automatic vote apart", () => {
  it("carries autoValidators, empty when none", () => {
    expect(toolAudioTake(take({ autoValidators: ["ana"] }))).toMatchObject({ validators: ["ana"], autoValidators: ["ana"] })
    expect(toolAudioTake(take())).toMatchObject({ autoValidators: [], unrecorded: false, blockedReason: null })
  })
})

describe("audio.validate from a tool leaves the automatic vote automatic", () => {
  it("only when the tool's user's one vote is automatic and it is a validate", () => {
    expect(toolValidateLeavesAuto(take({ autoValidators: ["ana"] }), "ana", true)).toBe(true)
    expect(toolValidateLeavesAuto(take({ autoValidators: ["ana"] }), "ana", false)).toBe(false)
    expect(toolValidateLeavesAuto(take(), "ana", true)).toBe(false)
    expect(toolValidateLeavesAuto(take({ validators: [], validatorCount: 0 }), "ana", true)).toBe(false)
    expect(toolValidateLeavesAuto(take({ validators: ["rita"], autoValidators: ["rita"] }), "ana", true)).toBe(false)
    expect(toolValidateLeavesAuto(undefined, "ana", true)).toBe(false)
  })
})
