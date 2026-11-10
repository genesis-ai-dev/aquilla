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
  it("holds a README, the REAPER project, an XML for each of four frame rates and one label file per track", () => {
    expect(SESSION_FOLDER).toBe("session")
    expect(sessionFiles(golden, uniqueEntryNames()).map((f) => f.name)).toEqual([
      "session/README.txt",
      "session/MAT_ar_session.rpp",
      "session/xml/MAT_ar_session_24fps.xml",
      "session/xml/MAT_ar_session_25fps.xml",
      "session/xml/MAT_ar_session_30fps.xml",
      "session/xml/MAT_ar_session_60fps.xml",
      "session/MAT_ar_Target_audio_labels.txt",
      "session/MAT_ar_Voices_2_labels.txt",
    ])
  })

  // AQU-2502 (review finding 6, Nov 9): a studio imports the XML into the
  // project that holds the film, at the film's rate, and Resolve keeps one
  // frame rate a project. So there is an XML for each common rate, each at
  // its own rate's whole frames.
  it("writes each XML at its own frame rate, with paths from the xml folder", () => {
    const files = sessionFiles(golden, uniqueEntryNames()).filter((f) => f.name.endsWith(".xml"))
    expect(files.map((f) => f.text.match(/<timebase>(\d+)<\/timebase>/)![1])).toEqual(["24", "25", "30", "60"])
    for (const f of files) {
      expect(f.text).toContain("<ntsc>FALSE</ntsc>")
      expect(f.text).toContain("<pathurl>../../Target_audio/MAT_ar_L0001_JHN_6_5_JESUS.wav</pathurl>")
    }
  })

  it("adds an XML at the film's own rate when the film runs at 23.976 or 29.97", () => {
    const names = sessionFiles({ ...golden, filmFrameRate: "23.976" }, uniqueEntryNames()).map((f) => f.name)
    expect(names.filter((n) => n.startsWith("session/xml/"))).toEqual([
      "session/xml/MAT_ar_session_23.976fps.xml",
      "session/xml/MAT_ar_session_24fps.xml",
      "session/xml/MAT_ar_session_25fps.xml",
      "session/xml/MAT_ar_session_30fps.xml",
      "session/xml/MAT_ar_session_60fps.xml",
    ])
    const ntsc = sessionFiles({ ...golden, filmFrameRate: "23.976" }, uniqueEntryNames()).find((f) => f.name.includes("23.976"))!.text
    expect(ntsc).toContain("<timebase>24</timebase>")
    expect(ntsc).toContain("<ntsc>TRUE</ntsc>")
    expect(sessionFiles({ ...golden, filmFrameRate: "25" }, uniqueEntryNames()).filter((f) => f.name.endsWith(".xml"))).toHaveLength(4)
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
    expect(text("_60fps.xml")).toContain("<pathurl>../../Target_audio/MAT_ar_L0001_JHN_6_5_JESUS.wav</pathurl>")
    expect(text("Target_audio_labels.txt")).toBe("1.000000\t3.000000\tL0001 · JESUS · JHN 6:5\n3.500000\t4.750000\tL0002 · PETER\n")
  })
})

describe("the README", () => {
  it("is exactly this for the golden export", () => {
    expect(sessionFiles(golden, uniqueEntryNames())[0].text).toBe(
      [
        "Session files for MAT (ar)",
        "",
        "These files open this export's recordings in a studio program. REAPER,",
        "Premiere Pro and DaVinci Resolve put every take on its track at the time",
        "it plays in Aquilla; Audacity gets a label for each take to place it by.",
        "None of them holds any picture.",
        "",
        "The recordings are in the track folders at the top of the export, beside",
        "this folder:",
        "  Target_audio",
        "  Voices_2",
        "Keep the folders as they were unzipped: the session files find them there.",
        "",
        "MAT_ar_session.rpp",
        "  REAPER: File > Open project, then choose this file.",
        "  One track for each Aquilla track, every take placed to the microsecond.",
        "",
        "xml",
        "  Adobe Premiere Pro and DaVinci Resolve open these, one for each frame",
        "  rate: open the one that matches your project's. Each places clips on",
        "  whole frames, so a clip can start up to half a frame from its true time,",
        "  and up to one frame of its end can be cut:",
        "    MAT_ar_session_24fps.xml",
        "      24 frames a second: starts within 20.8 ms; up to 41.7 ms of an end cut.",
        "    MAT_ar_session_25fps.xml",
        "      25 frames a second: starts within 20.0 ms; up to 40.0 ms of an end cut.",
        "    MAT_ar_session_30fps.xml",
        "      30 frames a second: starts within 16.7 ms; up to 33.3 ms of an end cut.",
        "    MAT_ar_session_60fps.xml",
        "      60 frames a second, the most exact: starts within 8.3 ms; up to",
        "      16.7 ms of an end cut.",
        "  The XML cannot know where the export was unzipped, so the program may",
        "  ask where the recordings are.",
        "  Adobe Premiere Pro: File > Import, then choose the file. If Link Media",
        "  opens, leave Relink others automatically ticked, press Locate, and",
        "  choose the file it asks for, in its track folder at the top of the",
        "  export. Premiere finds the others by name; if any stay offline, press",
        "  Locate again for one of them.",
        "  DaVinci Resolve: File > Import > Timeline, then choose the file. If its",
        "  clips come in offline, select them in the Media Pool, right-click, choose",
        "  Relink Selected Clips, and pick the export's top folder; if any stay",
        "  offline, relink them again from their track folder.",
        "  Every recording in this export has a name of its own, so finding them",
        "  by name always links the right take.",
        "  Their tracks:",
        "    A1  Target audio",
        "    A2  Voices 2",
        "",
        "MAT_ar_Target_audio_labels.txt",
        "MAT_ar_Voices_2_labels.txt",
        "  Audacity: File > Import > Labels, once for each file. A label for every",
        "  take at its time, named by its line, its character and its reference.",
        "  Labels place no audio. File > Import > Audio brings each recording in on",
        "  a track of its own, starting at 0:00: drag each one to the start of its",
        "  label.",
        "",
        "Every recording already holds its own volume and fades; none of these",
        "files adds any.",
        "",
      ].join("\n"),
    )
  })

  // AQU-2502 (review finding 3, Nov 9): the README says where the
  // recordings really are in the zip it is in.
  it("says the recordings sit loose at the top of a one-track export", () => {
    const readme = sessionFiles(
      { ...input([clip({ path: "MAT_ar_L0001_JESUS.wav", startSec: 1, lengthSec: 1 })], { tracks: [GOLDEN.tracks[0]] }), prefix: "MAT_ar_" },
      uniqueEntryNames(),
    )[0].text
    expect(readme).toContain(
      "The recordings are at the top of the export, beside this folder. Keep the\n" +
        "export's files where they were unzipped: the session files find them there.\n",
    )
    expect(readme).toContain("  choose the file it asks for, at the top of the export. Premiere finds\n  the others by name; if any stay offline, press Locate again for one of\n  them.\n")
    expect(readme).toContain("  Relink Selected Clips, and pick the export's top folder.\n")
    expect(readme).not.toContain("track folder")
  })

  it("says Audacity's imported audio starts at 0:00 and is dragged to its label", () => {
    const readme = sessionFiles(golden, uniqueEntryNames())[0].text
    expect(readme).toContain("File > Import > Audio brings each recording in on\n  a track of its own, starting at 0:00: drag each one to the start of its\n  label.")
    // …so the opening never says Audacity places the takes.
    expect(readme).toContain("Audacity gets a label for each take to place it by.")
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
      "  Not in any of them: 1 clip shorter than one frame, which they cannot\n  place (it is in the REAPER project):\n    MAT_ar_L0007_JESUS.wav\n",
    )
  })

  it("names a clip left out of only the XMLs whose frames are longer than it", () => {
    // 30 ms is under a frame at 24, 25 and 30 a second, and nearly two at 60.
    const readme = sessionFiles(
      { ...input([clip({ path: "Target_audio/MAT_ar_L0007_JESUS.wav", startSec: 1, lengthSec: 0.03, lineNumber: 7 })]), prefix: "MAT_ar_" },
      uniqueEntryNames(),
    )[0].text
    expect(readme).toContain(
      "  Not in MAT_ar_session_24fps.xml, MAT_ar_session_25fps.xml or\n  MAT_ar_session_30fps.xml: 1 clip shorter than one frame there, which they\n  cannot place (it is in the REAPER project):\n    MAT_ar_L0007_JESUS.wav\n",
    )
  })

  it("says which XML matches the film, when the film's frame rate is known", () => {
    expect(sessionFiles({ ...golden, filmFrameRate: "25" }, uniqueEntryNames())[0].text).toContain(
      "      16.7 ms of an end cut.\n  The film runs at 25 frames a second: open MAT_ar_session_25fps.xml.\n",
    )
    const ntsc = sessionFiles({ ...golden, filmFrameRate: "29.97" }, uniqueEntryNames())[0].text
    expect(ntsc).toContain("    MAT_ar_session_29.97fps.xml\n      29.97 frames a second: starts within 16.7 ms; up to 33.4 ms of an end cut.\n")
    expect(ntsc).toContain("  The film runs at 29.97 frames a second: open MAT_ar_session_29.97fps.xml.\n")
    expect(sessionFiles(golden, uniqueEntryNames())[0].text).not.toContain("The film runs")
  })
})
