import { describe, expect, it } from "vitest"
import { viewAfterClipLeaves } from "./rail-view"

describe("viewAfterClipLeaves (AQU-2811)", () => {
  it("a click-off lands on Make speech when it is offered", () => {
    expect(viewAfterClipLeaves("cast", { byBackArrow: false, makeSpeechOffered: true })).toBe("speech")
    expect(viewAfterClipLeaves("speech", { byBackArrow: false, makeSpeechOffered: true })).toBe("speech")
  })
  it("falls back to the roster when Make speech is not offered", () => {
    expect(viewAfterClipLeaves("cast", { byBackArrow: false, makeSpeechOffered: false })).toBe("cast")
    expect(viewAfterClipLeaves("speech", { byBackArrow: false, makeSpeechOffered: false })).toBe("cast")
  })
  it("the back arrow returns to the roster", () => {
    expect(viewAfterClipLeaves("speech", { byBackArrow: true, makeSpeechOffered: true })).toBe("cast")
  })
  it("keeps Add a voice open", () => {
    expect(viewAfterClipLeaves("add", { byBackArrow: false, makeSpeechOffered: true })).toBe("add")
  })
})
