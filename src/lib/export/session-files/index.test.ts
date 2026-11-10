// AQU-2502 (Sam, Nov 9): THE SESSION FOLDER a Clips export gains when the tick
// is on — the three kinds, named through the export's own safe names, and a
// README that says in plain words how to open each and how far the XML's
// frames can move a clip.

import { describe, expect, it } from "vitest"

import { uniqueEntryNames } from "@/lib/export/as-heard/zip-store"
import { SESSION_FOLDER, sessionFiles } from "./index"
import { GOLDEN, clip, input } from "./test-clips"

const golden = { ...GOLDEN, prefix: "MAT_ar_" }

describe("the session folder", () => {
  it("holds a README, the REAPER project, the XML and one label file per track", () => {
    expect(SESSION_FOLDER).toBe("session")
    expect(sessionFiles(golden, uniqueEntryNames()).map((f) => f.name)).toEqual([
      "session/README.txt",
      "session/MAT_ar_session.rpp",
      "session/MAT_ar_session.xml",
      "session/MAT_ar_Target_audio_labels.txt",
      "session/MAT_ar_Voices_2_labels.txt",
    ])
  })

  it("is not there at all when the export has no clips", () => {
    expect(sessionFiles({ ...golden, clips: [] }, uniqueEntryNames())).toEqual([])
  })

  it("names its files through the export's safe names: the script kept, what a disk cannot hold replaced", () => {
    const names = sessionFiles(
      { ...input([clip({ path: "a.wav", startSec: 0, lengthSec: 1, trackName: "مسار: \"الصوت\"/2" })], { tracks: [{ id: "target-audio", name: "مسار: \"الصوت\"/2" }] }), prefix: "MAT_ar_" },
      uniqueEntryNames(),
    ).map((f) => f.name)
    expect(names).toContain("session/MAT_ar_مسار_الصوت_2_labels.txt")
  })

  it("never takes a name already in the zip", () => {
    const claim = uniqueEntryNames()
    claim("session/README.txt")
    expect(sessionFiles(golden, claim)[0].name).toBe("session/README_2.txt")
  })

  it("writes each kind from the same clips, with paths from the session folder", () => {
    const files = sessionFiles(golden, uniqueEntryNames())
    const text = (suffix: string) => files.find((f) => f.name.endsWith(suffix))!.text
    expect(text(".rpp")).toContain('FILE "../Target_audio/MAT_ar_L0001_JHN_6_5_JESUS.wav"')
    expect(text(".xml")).toContain("<pathurl>../Target_audio/MAT_ar_L0001_JHN_6_5_JESUS.wav</pathurl>")
    expect(text("Target_audio_labels.txt")).toBe("1.000000\t3.000000\tL0001 · JESUS · JHN 6:5\n3.500000\t4.750000\tL0002 · PETER\n")
  })
})

describe("the README", () => {
  it("is exactly this for the golden export", () => {
    expect(sessionFiles(golden, uniqueEntryNames())[0].text).toBe(
      [
        "Session files for MAT (ar)",
        "",
        "These files open this export's recordings in a studio program, every",
        "take already on its track at the time it plays in Aquilla. They find",
        "the recordings in the folders beside this one, so keep the folders as",
        "they were unzipped. None of them holds any picture.",
        "",
        "MAT_ar_session.rpp",
        "  REAPER: File > Open project, then choose this file.",
        "  One track for each Aquilla track, every take placed to the microsecond.",
        "",
        "MAT_ar_session.xml",
        "  Adobe Premiere Pro: File > Import, then choose this file.",
        "  DaVinci Resolve: File > Import > Timeline, then choose this file.",
        "  If the program says the recordings are missing, show it where they are.",
        "  Premiere: press Locate and pick the first file it asks for, in the",
        "  folders beside this one; it looks for the others from there.",
        "  Resolve: right-click the timeline in the Media Pool, choose Relink Clips",
        "  for Selected Timeline, and pick the export's top folder.",
        "  Its tracks:",
        "    A1  Target audio",
        "    A2  Voices 2",
        "  It places clips on whole frames, 60 a second, so a clip can start up",
        "  to 8.3 ms (half a frame) from its true time, and up to the last",
        "  16.7 ms (one frame) of a clip can be cut.",
        "",
        "MAT_ar_Target_audio_labels.txt",
        "MAT_ar_Voices_2_labels.txt",
        "  Audacity: File > Import > Labels, once for each file. A label for every",
        "  take at its time, named by its line, its character and its reference.",
        "  Labels place no audio: bring the recordings in with File > Import > Audio.",
        "",
        "Every recording already holds its own volume and fades; none of these",
        "files adds any.",
        "",
      ].join("\n"),
    )
  })

  it("names the extra XML tracks that overlapping clips needed", () => {
    const readme = sessionFiles(
      { ...input([clip({ path: "a.wav", startSec: 0, lengthSec: 3 }), clip({ path: "b.wav", startSec: 2, lengthSec: 3, lineNumber: 2 })]), prefix: "MAT_ar_" },
      uniqueEntryNames(),
    )[0].text
    expect(readme).toContain("    A1  Target audio\n    A2  Target audio 2 (takes that overlap others on Target audio)\n")
  })

  it("names every clip left out of the XML for being shorter than one frame", () => {
    const readme = sessionFiles(
      {
        ...input([
          clip({ path: "Target_audio/MAT_ar_L0007_JESUS.wav", startSec: 1, lengthSec: 0.01, lineNumber: 7, character: "JESUS" }),
          clip({ path: "Target_audio/MAT_ar_L0008_JESUS.wav", startSec: 2, lengthSec: 1, lineNumber: 8, character: "JESUS" }),
        ]),
        prefix: "MAT_ar_",
      },
      uniqueEntryNames(),
    )[0].text
    expect(readme).toContain(
      "  Not in it: 1 clip shorter than one frame, which the XML cannot place\n  (it is in the REAPER project):\n    MAT_ar_L0007_JESUS.wav\n",
    )
  })
})
