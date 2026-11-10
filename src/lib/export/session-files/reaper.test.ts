// AQU-2502 (Sam, Nov 9): THE REAPER PROJECT. One track per Aquilla track, in
// the app's order, named as in the app; one item per clip at its start on the
// export's clock, pointing at its file by a path relative to the project.

import { describe, expect, it } from "vitest"

import { reaperProject, rppString } from "./reaper"
import { GOLDEN, VOICE2_TRACK, clip, input } from "./test-clips"

/** The text of every `<ITEM` block, in order. */
const items = (rpp: string) => rpp.split("\n    <ITEM\n").slice(1)

describe("the REAPER project, in full", () => {
  it("is exactly this for the golden export", () => {
    expect(reaperProject(GOLDEN)).toBe(
      [
        '<REAPER_PROJECT 0.1 "6.0" 0',
        "  SAMPLERATE 48000 0 0",
        "  <TRACK",
        '    NAME "Target audio"',
        "    <ITEM",
        "      POSITION 1",
        "      LENGTH 2",
        "      LOOP 0",
        "      FADEIN 1 0 0 1 0 0 0",
        "      FADEOUT 1 0 0 1 0 0 0",
        "      VOLPAN 1 0 1 -1",
        "      SOFFS 0",
        '      NAME "L0001 · JESUS · JHN 6:5"',
        "      <SOURCE WAVE",
        '        FILE "../Target_audio/MAT_ar_L0001_JHN_6_5_JESUS.wav"',
        "      >",
        "    >",
        "    <ITEM",
        "      POSITION 3.5",
        "      LENGTH 1.25",
        "      LOOP 0",
        "      FADEIN 1 0 0 1 0 0 0",
        "      FADEOUT 1 0 0 1 0 0 0",
        "      VOLPAN 1 0 1 -1",
        "      SOFFS 0",
        '      NAME "L0002 · PETER"',
        "      <SOURCE WAVE",
        '        FILE "../Target_audio/MAT_ar_L0002_PETER.wav"',
        "      >",
        "    >",
        "  >",
        "  <TRACK",
        '    NAME "Voices 2"',
        "    <ITEM",
        "      POSITION 3.25",
        "      LENGTH 1.5",
        "      LOOP 0",
        "      FADEIN 1 0 0 1 0 0 0",
        "      FADEOUT 1 0 0 1 0 0 0",
        "      VOLPAN 1 0 1 -1",
        "      SOFFS 0",
        '      NAME "L0002 · CROWD"',
        "      <SOURCE MP3",
        '        FILE "../Voices_2/MAT_ar_L0002_CROWD.mp3"',
        "      >",
        "    >",
        "  >",
        ">",
        "",
      ].join("\n"),
    )
  })
})

describe("strings in a REAPER project", () => {
  // REAPER's own rule (WDL projectcontext.cpp, makeEscapedConfigString): a
  // string is quoted with the first of " ' ` it does not hold; one holding
  // all three is quoted with ` and its own backticks become '. There is no
  // escape character.
  it('are quoted with " when they hold none', () => {
    expect(rppString("Target audio")).toBe('"Target audio"')
    expect(rppString("")).toBe('""')
  })

  it('are quoted with \' when they hold a "', () => {
    expect(rppString('PETER "the ROCK"')).toBe("'PETER \"the ROCK\"'")
  })

  it("are quoted with ` when they hold \" and '", () => {
    expect(rppString(`Mary's "song"`)).toBe("`Mary's \"song\"`")
  })

  it("lose their own backticks to ' when they hold all three", () => {
    expect(rppString(`a"b'c\`d`)).toBe("`a\"b'c'd`")
  })

  it("sit on one line: a newline would end the line in the file", () => {
    expect(rppString("CROWD\nvoices")).toBe('"CROWD voices"')
  })

  it("carry &, <, > as they are (the project is not XML)", () => {
    expect(rppString("Music & <effects>")).toBe('"Music & <effects>"')
  })
})

describe("what a studio sees in REAPER", () => {
  it("keeps names in Arabic and other right-to-left scripts as they are", () => {
    const rpp = reaperProject(
      input([clip({ path: "مسار/MAT_ar_L0001_موسى.wav", startSec: 0, lengthSec: 1, trackName: "مسار الصوت", character: "موسى" })], {
        tracks: [{ id: "target-audio", name: "مسار الصوت" }],
      }),
    )
    expect(rpp).toContain('    NAME "مسار الصوت"')
    expect(rpp).toContain('      NAME "L0001 · موسى"')
    expect(rpp).toContain('        FILE "../مسار/MAT_ar_L0001_موسى.wav"')
  })

  // AQU-2502 (review finding 4, Nov 9): an item shows the person's own words
  // (the line, the character as typed, the reference), the same label the
  // Audacity labels carry; its file stays the safe name.
  it("names each item by its line, its character as typed and its reference, by REAPER's quoting rule", () => {
    const rpp = reaperProject(
      input([clip({ path: "Target_audio/MAT_ar_L0004_PETER_ROCK.wav", startSec: 0, lengthSec: 1, lineNumber: 4, character: 'PETER & "ROCK"', reference: "JHN 6:5" })]),
    )
    expect(rpp).toContain(`      NAME 'L0004 · PETER & "ROCK" · JHN 6:5'\n`)
    expect(rpp).toContain('        FILE "../Target_audio/MAT_ar_L0004_PETER_ROCK.wav"\n')
  })

  it("names an item of lines voiced together by every line in it", () => {
    const together = clip({
      path: "MAT_ar_L0005_CROWD.wav", startSec: 15, lengthSec: 2,
      lines: [{ lineNumber: 5, character: "CROWD", reference: null, piece: null }, { lineNumber: 6, character: "CROWD", reference: null, piece: null }],
    })
    expect(reaperProject(input([together]))).toContain('      NAME "L0005 · CROWD + L0006 · CROWD"\n')
  })

  it("names a track with quotes, ampersands and newlines by REAPER's quoting rule", () => {
    const name = `Peter's "Rock" & co\nB`
    const rpp = reaperProject(input([clip({ path: "a.wav", startSec: 0, lengthSec: 1, trackName: name })], { tracks: [{ id: "target-audio", name }] }))
    expect(rpp).toContain("    NAME `Peter's \"Rock\" & co B`")
  })

  it("keeps clips that overlap on one track on that track (REAPER plays both)", () => {
    const rpp = reaperProject(
      input([
        clip({ path: "a.wav", startSec: 0, lengthSec: 3 }),
        clip({ path: "b.wav", startSec: 2, lengthSec: 3, lineNumber: 2 }),
      ]),
    )
    expect(rpp.match(/<TRACK/g)).toHaveLength(1)
    expect(items(rpp).map((i) => i.match(/POSITION (\S+)/)![1])).toEqual(["0", "2"])
  })

  it("places each piece of a cut take as its own item, at its own time", () => {
    const rpp = reaperProject(
      input([
        clip({ path: "MAT_ar_L0047p1_JESUS.wav", startSec: 4, lengthSec: 1.5, lineNumber: 47, piece: 1 }),
        clip({ path: "MAT_ar_L0047p2_JESUS.wav", startSec: 8, lengthSec: 2, lineNumber: 47, piece: 2 }),
      ]),
    )
    expect(items(rpp).map((i) => [i.match(/POSITION (\S+)/)![1], i.match(/ NAME (.+)/)![1]])).toEqual([
      ["4", '"L0047p1 · NO_CHARACTER"'],
      ["8", '"L0047p2 · NO_CHARACTER"'],
    ])
  })

  it("places a recording of several lines voiced together once", () => {
    const together = clip({
      path: "MAT_ar_L0005_CROWD.webm", startSec: 15, lengthSec: 2, sampleRate: null, channels: null, copied: true,
      lines: [{ lineNumber: 5, character: "CROWD", reference: null, piece: null }, { lineNumber: 6, character: "CROWD", reference: null, piece: null }],
    })
    expect(items(reaperProject(input([together])))).toHaveLength(1)
  })

  it("names each compressed recording's source by its type, and leaves REAPER to read its rate", () => {
    const at = (ext: string) => clip({ path: `x.${ext}`, startSec: 0, lengthSec: 1, sampleRate: null, channels: null, copied: true })
    const rpp = reaperProject(input(["wav", "mp3", "flac", "ogg", "opus", "m4a", "webm"].map(at)))
    expect([...rpp.matchAll(/<SOURCE (\S+)/g)].map((m) => m[1])).toEqual(["WAVE", "MP3", "FLAC", "VORBIS", "OPUS", "VIDEO", "VIDEO"])
    // No clip says its rate: the project's is REAPER's own default, not a guess.
    expect(rpp).toContain("  SAMPLERATE 48000 0 0")
  })

  it("takes the project's sample rate from the clips that know theirs", () => {
    const rpp = reaperProject(
      input([
        clip({ path: "a.wav", startSec: 0, lengthSec: 1, sampleRate: 44100, copied: true }),
        clip({ path: "b.mp3", startSec: 1, lengthSec: 1, sampleRate: null, channels: null, copied: true }),
      ]),
    )
    expect(rpp).toContain("  SAMPLERATE 44100 0 0")
  })

  it("leaves out a clip with no length (nothing to hear), and keeps one shorter than a frame", () => {
    const rpp = reaperProject(
      input([
        clip({ path: "empty.wav", startSec: 1, lengthSec: 0 }),
        clip({ path: "click.wav", startSec: 2, lengthSec: 0.004 }),
      ]),
    )
    expect(items(rpp).map((i) => i.match(/LENGTH (\S+)/)![1])).toEqual(["0.004"])
  })

  it("writes every path with forward slashes, which REAPER reads on Windows too", () => {
    const rpp = reaperProject(input([clip({ path: "Voices_2/deep/x.wav", startSec: 0, lengthSec: 1, trackId: VOICE2_TRACK.id, trackName: VOICE2_TRACK.name })]))
    expect(rpp).toContain('FILE "../Voices_2/deep/x.wav"')
    expect(rpp).not.toContain("\\")
  })

  it("takes every file's path and type from its own path, never rebuilt", () => {
    const rpp = reaperProject(input([clip({ path: "Some Track/odd name.v2.MP3", startSec: 0, lengthSec: 1 })]))
    expect(rpp).toContain('      <SOURCE MP3\n        FILE "../Some Track/odd name.v2.MP3"\n')
  })

  it("places a take ten hours in to the microsecond", () => {
    const rpp = reaperProject(input([clip({ path: "a.wav", startSec: 36_000.000_25, lengthSec: 1 / 3 })]))
    expect(rpp).toContain("      POSITION 36000.00025\n      LENGTH 0.333333\n")
  })

  it("adds no volume and no fades: each clip's file already holds them", () => {
    // The Clips writer decodes a take with its own volume or fades and writes
    // it at that level (lib/export/as-heard/write: hasClipLevel → encoded),
    // so the project plays every item as its file is.
    const rpp = reaperProject(GOLDEN)
    expect(items(rpp).every((i) => i.includes("VOLPAN 1 0 1 -1") && i.includes("FADEIN 1 0 0 1 0 0 0") && i.includes("FADEOUT 1 0 0 1 0 0 0"))).toBe(true)
  })
})
