import { describe, expect, it } from "vitest"

import { CONSTRAINED_AHEAD_SEC, forwardBuffer, linkIsConstrained, pausedAheadSec, PAUSED_MIN_AHEAD_SEC } from "./hls-buffer"

const LIBRARY = { maxBufferLength: 30, maxMaxBufferLength: 600 }

describe("the Film panel's forward buffer (AQU-2273)", () => {
  it("is a few seconds while paused, whatever the link", () => {
    for (const constrained of [false, true]) {
      expect(forwardBuffer({ paused: true, constrained }, LIBRARY)).toEqual({
        maxBufferLength: PAUSED_MIN_AHEAD_SEC,
        maxMaxBufferLength: PAUSED_MIN_AHEAD_SEC,
      })
    }
  })

  it("holds a whole segment plus two seconds while paused, and at least 8 s", () => {
    expect(pausedAheadSec(null)).toBe(8)
    expect(pausedAheadSec(0)).toBe(8)
    expect(pausedAheadSec(4)).toBe(8)
    expect(pausedAheadSec(10)).toBe(12)
    expect(forwardBuffer({ paused: true, constrained: true, targetDuration: 10 }, LIBRARY).maxMaxBufferLength).toBe(12)
  })

  it("is the library's own while playing on an ordinary link", () => {
    expect(forwardBuffer({ paused: false, constrained: false }, LIBRARY)).toBe(LIBRARY)
  })

  it("is a short window while playing on a constrained link", () => {
    expect(forwardBuffer({ paused: false, constrained: true }, LIBRARY)).toEqual({
      maxBufferLength: CONSTRAINED_AHEAD_SEC,
      maxMaxBufferLength: CONSTRAINED_AHEAD_SEC,
    })
  })

  it("never widens a buffer that was already smaller", () => {
    expect(forwardBuffer({ paused: true, constrained: false }, { maxBufferLength: 2, maxMaxBufferLength: 3 })).toEqual({
      maxBufferLength: 2,
      maxMaxBufferLength: 3,
    })
  })
})

describe("which links count as constrained", () => {
  it("says no when the browser says nothing (Safari, Firefox)", () => {
    expect(linkIsConstrained(null, false)).toBe(false)
    expect(linkIsConstrained({}, false)).toBe(false)
  })
  it("says yes for Data Saver, the app's Save data switch, and 3G or slower", () => {
    expect(linkIsConstrained({ saveData: true }, false)).toBe(true)
    expect(linkIsConstrained(null, true)).toBe(true)
    for (const effectiveType of ["slow-2g", "2g", "3g"]) expect(linkIsConstrained({ effectiveType }, false)).toBe(true)
    expect(linkIsConstrained({ effectiveType: "4g" }, false)).toBe(false)
  })
})
