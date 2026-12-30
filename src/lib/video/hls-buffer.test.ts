import { describe, expect, it } from "vitest"

import { forwardBuffer, pausedAheadSec, PAUSED_MIN_AHEAD_SEC, SAVE_DATA_AHEAD_SEC, savesData } from "./hls-buffer"

const LIBRARY = { maxBufferLength: 30, maxMaxBufferLength: 600 }

describe("the Film panel's forward buffer (AQU-2273)", () => {
  it("is a few seconds while paused, with Save data on or off", () => {
    for (const saveData of [false, true]) {
      expect(forwardBuffer({ paused: true, saveData }, LIBRARY)).toEqual({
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
    expect(forwardBuffer({ paused: true, saveData: true, targetDuration: 10 }, LIBRARY).maxMaxBufferLength).toBe(12)
  })

  it("is the library's own while playing, Save data off", () => {
    expect(forwardBuffer({ paused: false, saveData: false }, LIBRARY)).toBe(LIBRARY)
  })

  it("is half a minute while playing with Save data on", () => {
    expect(forwardBuffer({ paused: false, saveData: true }, LIBRARY)).toEqual({
      maxBufferLength: SAVE_DATA_AHEAD_SEC,
      maxMaxBufferLength: SAVE_DATA_AHEAD_SEC,
    })
  })

  it("lets a film that has stalled load ahead while paused, within Save data", () => {
    expect(forwardBuffer({ paused: true, saveData: false, stalled: true }, LIBRARY)).toBe(LIBRARY)
    expect(forwardBuffer({ paused: true, saveData: true, stalled: true }, LIBRARY).maxMaxBufferLength).toBe(SAVE_DATA_AHEAD_SEC)
  })

  it("never widens a buffer that was already smaller", () => {
    expect(forwardBuffer({ paused: true, saveData: false }, { maxBufferLength: 2, maxMaxBufferLength: 3 })).toEqual({
      maxBufferLength: 2,
      maxMaxBufferLength: 3,
    })
  })
})

describe("Save data", () => {
  it("is the browser's hint or the app's switch, and nothing else", () => {
    expect(savesData(null, false)).toBe(false)
    expect(savesData({}, false)).toBe(false)
    expect(savesData({ saveData: true }, false)).toBe(true)
    expect(savesData(null, true)).toBe(true)
    // A slow link needs more loaded ahead, not less.
    expect(savesData({ effectiveType: "2g" }, false)).toBe(false)
  })
})
