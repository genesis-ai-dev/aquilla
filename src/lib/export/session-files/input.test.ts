// AQU-2502: what every session file is made from, and the small rules they
// share: the tracks in the app's order, paths that resolve from the session
// file's own folder, times to the microsecond with no float drift, names on
// one line.

import { describe, expect, it } from "vitest"

import { clipStem, projectSampleRate, relativeFrom, seconds, sessionTracks, singleLine, micros } from "./input"
import { GOLDEN, MAIN_TRACK, VOICE2_TRACK, clip, input } from "./test-clips"

describe("the tracks of a session", () => {
  it("are the app's tracks in the app's order, each with its clips soonest first", () => {
    const tracks = sessionTracks(GOLDEN)
    expect(tracks.map((t) => t.name)).toEqual(["Target audio", "Voices 2"])
    expect(tracks[0].clips.map((c) => c.startSec)).toEqual([1, 3.5])
  })

  it("leave out a track with nothing in the export", () => {
    const tracks = sessionTracks(input([clip({ path: "a.wav", startSec: 0, lengthSec: 1 })], { tracks: [VOICE2_TRACK, MAIN_TRACK] }))
    expect(tracks.map((t) => t.name)).toEqual(["Target audio"])
  })

  it("follow the app's order even when the clips come in another", () => {
    const later = clip({ path: "b.wav", startSec: 0, lengthSec: 1, trackId: VOICE2_TRACK.id, trackName: VOICE2_TRACK.name })
    const tracks = sessionTracks(input([clip({ path: "a.wav", startSec: 5, lengthSec: 1 }), later], { tracks: [VOICE2_TRACK, MAIN_TRACK] }))
    expect(tracks.map((t) => t.name)).toEqual(["Voices 2", "Target audio"])
  })

  it("add a track the app's list does not name (the original) after the others, under its own name", () => {
    const original = clip({ path: "o.mp3", startSec: 0, lengthSec: 1, trackId: "original", trackName: "Original", character: "ORIGINAL" })
    const tracks = sessionTracks(input([original, clip({ path: "a.wav", startSec: 2, lengthSec: 1 })]))
    expect(tracks.map((t) => [t.id, t.name])).toEqual([[MAIN_TRACK.id, "Target audio"], ["original", "Original"]])
  })
})

describe("paths", () => {
  it("resolve from the folder the session file sits in, with forward slashes", () => {
    expect(relativeFrom("session", "Target_audio/MAT_ar_L0001.wav")).toBe("../Target_audio/MAT_ar_L0001.wav")
    expect(relativeFrom("session", "MAT_ar_L0001.wav")).toBe("../MAT_ar_L0001.wav")
    expect(relativeFrom("a/b", "x/y.wav")).toBe("../../x/y.wav")
    expect(relativeFrom("", "x/y.wav")).toBe("x/y.wav")
  })

  it("name a clip by its file's name without the extension", () => {
    expect(clipStem("Target_audio/MAT_ar_L0001_JHN_6_5_موسى.webm")).toBe("MAT_ar_L0001_JHN_6_5_موسى")
    expect(clipStem("L0001.p2.wav")).toBe("L0001.p2")
  })
})

describe("times", () => {
  it("are whole microseconds, written exactly however long the export", () => {
    expect(seconds(micros(1))).toBe("1")
    expect(seconds(micros(0.1 + 0.2))).toBe("0.3")
    expect(seconds(micros(36_000.001))).toBe("36000.001")
    // Ten hours in, a take's place is still exact to the microsecond.
    expect(seconds(micros(10 * 3600 + 1 / 3))).toBe("36000.333333")
    expect(seconds(micros(0.0000004))).toBe("0")
    expect(seconds(micros(1.5), 6)).toBe("1.500000")
    expect(seconds(micros(0), 6)).toBe("0.000000")
  })

  it("never go below zero", () => {
    expect(micros(-0.25)).toBe(0)
  })
})

describe("names", () => {
  it("sit on one line: newlines, tabs and control characters become spaces", () => {
    expect(singleLine("PETER\nthe\r\nROCK\tSIMON\u0007")).toBe("PETER the ROCK SIMON")
    expect(singleLine("  موسى  ")).toBe("موسى")
  })
})

describe("the project's sample rate", () => {
  it("is the rate most of its clips have", () => {
    const at = (rate: number | null) => clip({ path: `${rate}.wav`, startSec: 0, lengthSec: 1, sampleRate: rate })
    expect(projectSampleRate([at(44100), at(48000), at(44100)])).toBe(44100)
  })

  it("is never guessed from a recording copied as saved: those are left out of the count", () => {
    const at = (rate: number | null) => clip({ path: `${rate}.wav`, startSec: 0, lengthSec: 1, sampleRate: rate })
    expect(projectSampleRate([at(null), at(null), at(44100)])).toBe(44100)
  })

  it("is 48 kHz when no clip says (every one copied as saved)", () => {
    expect(projectSampleRate([clip({ path: "a.mp3", startSec: 0, lengthSec: 1, sampleRate: null, channels: null })])).toBe(48000)
  })
})
