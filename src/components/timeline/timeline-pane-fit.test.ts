import { describe, expect, it } from "vitest"
import {
  fitTimelinePaneHeight,
  MEDIA_BODY_MIN_SHARE,
  TIMELINE_FIT_GAP_PX,
  TIMELINE_PANE_MIN_HEIGHT,
} from "./timeline-pane-layout"

// q329 (Sam, Dec 20): the bottom panel opens about 5 mm below the last track.
describe("fitting the timeline to its tracks (q329)", () => {
  it("takes away the empty space under the last track, leaving the gap", () => {
    // iPad sideways, measured: a 452 px timeline whose ruler and two tracks
    // fill 160 of the 415 px they scroll in.
    const px = fitTimelinePaneHeight({ currentPx: 452, contentPx: 160, viewportPx: 415, groupPx: 452 + 190 })
    expect(px).toBe(452 - (415 - 160) + TIMELINE_FIT_GAP_PX)
  })

  it("grows for more tracks, but the panel below keeps its share of the view", () => {
    const group = 800
    const px = fitTimelinePaneHeight({ currentPx: 300, contentPx: 900, viewportPx: 260, groupPx: group })
    expect(px).toBe(Math.round(group * (1 - MEDIA_BODY_MIN_SHARE)))
  })

  it("leaves the split alone when the view is too short for both floors", () => {
    expect(fitTimelinePaneHeight({ currentPx: 150, contentPx: 100, viewportPx: 120, groupPx: 290 })).toBeNull()
  })

  it("never goes under the timeline's own floor", () => {
    expect(fitTimelinePaneHeight({ currentPx: 300, contentPx: 0, viewportPx: 260, groupPx: 900 })).toBe(TIMELINE_PANE_MIN_HEIGHT)
  })
})
