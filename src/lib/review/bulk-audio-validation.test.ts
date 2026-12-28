// AQU-2733 review: a batch approve treats a take carrying only your automatic
// vote as not yet approved by you, and replaces it with your own.
import { describe, it, expect } from "vitest"
import { isBulkAudioUnvalidatableByMe, isBulkAudioValidatableByMe } from "./bulk-audio-validation"
import type { AudioValidationTake } from "@/components/cell/AudioValidationControl"

const take = (over: Partial<AudioValidationTake>): AudioValidationTake => ({
  audioId: "t", label: null, slot: "recording", validatorCount: 0, validators: [], isGenerated: false, canValidate: true, canWithdraw: true, ...over,
})
const cell = { fileId: "f" }

describe("bulk audio approve and your automatic vote", () => {
  it("offers a take carrying only your automatic vote, so the batch makes it yours", () => {
    expect(isBulkAudioValidatableByMe(cell, take({ validators: ["ana"], validatorCount: 1, autoValidators: ["ana"] }), "ana", [], "")).toBe(true)
  })

  it("skips a take you approved yourself", () => {
    expect(isBulkAudioValidatableByMe(cell, take({ validators: ["ana"], validatorCount: 1 }), "ana", [], "")).toBe(false)
  })

  it("a batch withdraw still takes back the automatic vote", () => {
    expect(isBulkAudioUnvalidatableByMe(cell, take({ validators: ["ana"], validatorCount: 1, autoValidators: ["ana"] }), "ana", [], "")).toBe(true)
  })
})
