// AQU-2502 (Sam, Nov 9): AUDACITY LABELS. Audacity's own label-file format:
// one label a line, start, end and text, tab-separated, times in seconds. A
// label track is flat, so one file per Aquilla track. A studio imports each
// with File > Import > Labels; labels place no audio.

import { describe, expect, it } from "vitest"

import { audacityLabel, audacityLabelTracks, audacityLabels } from "./audacity"
import { GOLDEN, clip, input } from "./test-clips"

describe("the label files, in full", () => {
  it("are exactly these for the golden export: one per track, in the app's order", () => {
    expect(audacityLabelTracks(GOLDEN)).toEqual([
      {
        trackId: "target-audio",
        trackName: "Target audio",
        text: "1.000000\t3.000000\tL0001 · JESUS · JHN 6:5\n3.500000\t4.750000\tL0002 · PETER\n",
      },
      {
        trackId: "trk-voice2",
        trackName: "Voices 2",
        text: "3.250000\t4.750000\tL0002 · CROWD\n",
      },
    ])
  })
})

describe("a label", () => {
  it("is the line's number, its character and its reference", () => {
    expect(audacityLabel(clip({ path: "a.wav", startSec: 0, lengthSec: 1, lineNumber: 47, character: "JESUS", reference: "JHN 6:5" }))).toBe("L0047 · JESUS · JHN 6:5")
  })

  it("leaves the reference out when the line has none", () => {
    expect(audacityLabel(clip({ path: "a.wav", startSec: 0, lengthSec: 1, lineNumber: 3, character: "NO_CHARACTER" }))).toBe("L0003 · NO_CHARACTER")
  })

  it("names the piece of a cut take, as its file does", () => {
    const pieces = [1, 2].map((piece) => clip({ path: `p${piece}.wav`, startSec: piece * 4, lengthSec: 1, lineNumber: 47, piece, character: "JESUS" }))
    expect(audacityLabels(pieces)).toBe("4.000000\t5.000000\tL0047p1 · JESUS\n8.000000\t9.000000\tL0047p2 · JESUS\n")
  })

  it("names every line of a recording voiced together, once", () => {
    const together = clip({
      path: "MAT_ar_L0005_CROWD.webm", startSec: 15, lengthSec: 2, lineNumber: 5, character: "CROWD",
      lines: [
        { lineNumber: 5, character: "CROWD", reference: null, piece: null },
        { lineNumber: 6, character: "CROWD", reference: null, piece: null },
      ],
    })
    expect(audacityLabels([together])).toBe("15.000000\t17.000000\tL0005 · CROWD + L0006 · CROWD\n")
  })

  it("keeps Arabic and other right-to-left names as they are, in UTF-8 with no byte-order mark", () => {
    const text = audacityLabels([clip({ path: "a.wav", startSec: 0, lengthSec: 1, character: "موسى", reference: "يوحنا ٦:٥" })])
    expect(text).toBe("0.000000\t1.000000\tL0001 · موسى · يوحنا ٦:٥\n")
    expect(text.charCodeAt(0)).not.toBe(0xfeff)
  })

  it("turns a tab or a newline in a name into a space: either would break the file's columns", () => {
    expect(audacityLabel(clip({ path: "a.wav", startSec: 0, lengthSec: 1, character: "PETER\tthe\nROCK", reference: 'JHN "6"\r\n5' }))).toBe(
      'L0001 · PETER the ROCK · JHN "6" 5',
    )
  })

  it("is a point label for a clip with no length", () => {
    expect(audacityLabels([clip({ path: "a.wav", startSec: 2.5, lengthSec: 0 })])).toBe("2.500000\t2.500000\tL0001 · NO_CHARACTER\n")
  })

  it("is exact ten hours in", () => {
    expect(audacityLabels([clip({ path: "a.wav", startSec: 36_000 + 1 / 3, lengthSec: 0.25 })])).toBe("36000.333333\t36000.583333\tL0001 · NO_CHARACTER\n")
  })

  it("carries no path, volume or fade: a label places no audio", () => {
    const text = audacityLabelTracks(GOLDEN).map((t) => t.text).join("")
    expect(text).not.toMatch(/\.wav|\.mp3|\//)
  })

  it("comes soonest first, whatever order the clips arrive in", () => {
    const text = audacityLabelTracks(input([clip({ path: "b.wav", startSec: 5, lengthSec: 1, lineNumber: 2 }), clip({ path: "a.wav", startSec: 1, lengthSec: 1 })]))[0].text
    expect(text.split("\n")[0].startsWith("1.000000")).toBe(true)
  })
})
