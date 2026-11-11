// AQU-2502 (Sam, Nov 9): THE XML PREMIERE PRO AND DAVINCI RESOLVE OPEN (Final
// Cut Pro 7 XML, "xmeml" version 4): one audio-only sequence, one audio track
// per Aquilla track (more where clips overlap), one clipitem per clip. It
// counts in whole frames, so these tests pin how far a clip can land from its
// true time, and that the count never drifts however long the export.

import { describe, expect, it } from "vitest"

import { XMEML_TIMEBASE, xmemlLayout, xmemlSequence, xmlText } from "./xmeml"
import { GOLDEN, MAIN_TRACK, VOICE2_TRACK, clip, input } from "./test-clips"

const RATE = (indent: string) =>
  [`${indent}<rate>`, `${indent}  <timebase>60</timebase>`, `${indent}  <ntsc>FALSE</ntsc>`, `${indent}</rate>`]

const timecode = (indent: string, text: string, frame: number) => [
  `${indent}<timecode>`,
  ...RATE(`${indent}  `),
  `${indent}  <string>${text}</string>`,
  `${indent}  <frame>${frame}</frame>`,
  `${indent}  <displayformat>NDF</displayformat>`,
  `${indent}</timecode>`,
]

/** One clipitem as written, for the golden file. */
function clipitem(n: number, o: { name: string; file: string; path: string; frames: number; start: number; tc?: [string, number]; rate?: number; channels?: number }) {
  const i = "          "
  return [
    `${i}<clipitem id="clipitem-${n}">`,
    `${i}  <name>${o.name}</name>`,
    `${i}  <enabled>TRUE</enabled>`,
    `${i}  <duration>${o.frames}</duration>`,
    ...RATE(`${i}  `),
    `${i}  <start>${o.start}</start>`,
    `${i}  <end>${o.start + o.frames}</end>`,
    `${i}  <in>0</in>`,
    `${i}  <out>${o.frames}</out>`,
    `${i}  <file id="file-${n}">`,
    `${i}    <name>${o.file}</name>`,
    `${i}    <pathurl>${o.path}</pathurl>`,
    ...RATE(`${i}    `),
    `${i}    <duration>${o.frames}</duration>`,
    ...(o.tc ? timecode(`${i}    `, o.tc[0], o.tc[1]) : []),
    `${i}    <media>`,
    `${i}      <audio>`,
    ...(o.rate ? [`${i}        <samplecharacteristics>`, `${i}          <samplerate>${o.rate}</samplerate>`, `${i}        </samplecharacteristics>`] : []),
    ...(o.channels ? [`${i}        <channelcount>${o.channels}</channelcount>`] : []),
    `${i}      </audio>`,
    `${i}    </media>`,
    `${i}  </file>`,
    `${i}  <sourcetrack>`,
    `${i}    <mediatype>audio</mediatype>`,
    `${i}    <trackindex>1</trackindex>`,
    `${i}  </sourcetrack>`,
    `${i}</clipitem>`,
  ]
}

const TRACK_END = ["          <enabled>TRUE</enabled>", "          <locked>FALSE</locked>", "        </track>"]

describe("the XML, in full", () => {
  it("is exactly this for the golden export", () => {
    expect(xmemlSequence(GOLDEN)).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<!DOCTYPE xmeml>",
        '<xmeml version="4">',
        '  <sequence id="sequence-1">',
        "    <name>MAT (ar)</name>",
        "    <duration>300</duration>",
        ...RATE("    "),
        ...timecode("    ", "00:00:00:00", 0),
        "    <media>",
        "      <audio>",
        "        <format>",
        "          <samplecharacteristics>",
        "            <depth>16</depth>",
        "            <samplerate>48000</samplerate>",
        "          </samplecharacteristics>",
        "        </format>",
        "        <track>",
        ...clipitem(1, {
          name: "L0001 · JESUS · JHN 6:5", file: "MAT_ar_L0001_JHN_6_5_JESUS.wav", path: "../Target_audio/MAT_ar_L0001_JHN_6_5_JESUS.wav",
          frames: 120, start: 60, tc: ["00:00:01:00", 60], rate: 48000, channels: 1,
        }),
        ...clipitem(2, {
          name: "L0002 · PETER", file: "MAT_ar_L0002_PETER.wav", path: "../Target_audio/MAT_ar_L0002_PETER.wav",
          frames: 75, start: 210, tc: ["00:00:03:30", 210], rate: 48000, channels: 1,
        }),
        ...TRACK_END,
        "        <track>",
        // Copied as saved, compressed: no rate or channels to state, and no
        // time stamp in the file (only a WAV carries one).
        ...clipitem(3, { name: "L0002 · CROWD", file: "MAT_ar_L0002_CROWD.mp3", path: "../Voices_2/MAT_ar_L0002_CROWD.mp3", frames: 90, start: 195 }),
        ...TRACK_END,
        "      </audio>",
        "    </media>",
        "  </sequence>",
        "</xmeml>",
        "",
      ].join("\n"),
    )
  })

  it("puts no picture in the sequence", () => {
    expect(xmemlSequence(GOLDEN)).not.toMatch(/<video|<mediatype>video/)
  })
})

describe("whole frames", () => {
  it("are 60 a second: the finest rate both programs take", () => {
    expect(XMEML_TIMEBASE).toBe(60)
  })

  it("start a clip on the nearest frame: never more than half a frame (8.3 ms) from its true time", () => {
    const at = (startSec: number) => xmemlLayout(input([clip({ path: "a.wav", startSec, lengthSec: 1 })])).tracks[0].clips[0].start
    expect(at(1.0083)).toBe(60) // 60.498 frames
    expect(at(1.0084)).toBe(61) // 60.504 frames
    for (const s of [0.001, 0.0123, 7.77777, 123.456789]) {
      expect(Math.abs(at(s) / 60 - s)).toBeLessThanOrEqual(1 / 120 + 1e-9)
    }
  })

  it("end a clip inside its file: its length in frames is rounded down, so at most one frame (16.7 ms) of its end is cut", () => {
    const placed = xmemlLayout(input([clip({ path: "a.wav", startSec: 0, lengthSec: 1.999 })])).tracks[0].clips[0]
    expect(placed.frames).toBe(119)
    expect(placed.end - placed.start).toBe(119)
  })

  it("never drift: a take ten hours in is counted from its own place", () => {
    const placed = xmemlLayout(input([clip({ path: "a.wav", startSec: 36_000 + 1 / 3, lengthSec: 2 })])).tracks[0].clips[0]
    expect(placed.start).toBe(2_160_020)
    expect(Number.isInteger(placed.start)).toBe(true)
  })

  it("stay exact past what a float can count, at a rate with the NTSC reduction", () => {
    // 100 hours in, at 23.976 frames a second (24, NTSC).
    const startSec = 360_000.123456
    const placed = xmemlLayout(input([clip({ path: "a.wav", startSec, lengthSec: 1 })]), { timebase: 24, ntsc: true }).tracks[0].clips[0]
    const us = 360_000_123_456n
    const expected = (us * 24_000n * 2n + 1001n * 1_000_000n) / (2n * 1001n * 1_000_000n)
    expect(BigInt(placed.start)).toBe(expected)
    expect(xmemlSequence(input([clip({ path: "a.wav", startSec, lengthSec: 1 })]), { timebase: 24, ntsc: true })).toContain("<ntsc>TRUE</ntsc>")
  })

  it("leave out a clip shorter than one frame, or with no length, and say which", () => {
    const layout = xmemlLayout(
      input([
        clip({ path: "click.wav", startSec: 1, lengthSec: 0.01, lineNumber: 1 }),
        clip({ path: "empty.wav", startSec: 2, lengthSec: 0, lineNumber: 2 }),
        clip({ path: "word.wav", startSec: 3, lengthSec: 0.5, lineNumber: 3 }),
      ]),
    )
    expect(layout.tooShort.map((c) => c.path)).toEqual(["click.wav", "empty.wav"])
    expect(layout.tracks[0].clips.map((p) => p.clip.path)).toEqual(["word.wav"])
    expect(xmemlSequence(input([clip({ path: "click.wav", startSec: 1, lengthSec: 0.01 })]))).not.toContain("<clipitem")
  })

  it("make the sequence as long as the export, or as its last clip if that runs past", () => {
    expect(xmemlLayout(GOLDEN).durationFrames).toBe(300)
    expect(xmemlLayout(input([clip({ path: "a.wav", startSec: 4.5, lengthSec: 2 })])).durationFrames).toBe(390)
  })
})

describe("at every frame rate the session offers", () => {
  // AQU-2502 (review finding 6, Nov 9): 24, 25, 30 and 60, and a film's
  // 23.976 or 29.97.
  const RATES = [
    { timebase: 24, ntsc: false }, { timebase: 25, ntsc: false }, { timebase: 30, ntsc: false }, { timebase: 60, ntsc: false },
    { timebase: 24, ntsc: true }, { timebase: 30, ntsc: true },
  ]
  // Awkward places and lengths, one of them ten hours in.
  const clips = [
    clip({ path: "a.wav", startSec: 0.0123, lengthSec: 1.999 }),
    clip({ path: "b.wav", startSec: 2.0417, lengthSec: 0.0834, lineNumber: 2 }),
    clip({ path: "c.wav", startSec: 7.77777, lengthSec: 3.33333, lineNumber: 3 }),
    clip({ path: "d.wav", startSec: 36_000.0201, lengthSec: 12.3456, lineNumber: 4 }),
  ]
  for (const rate of RATES) {
    const fps = rate.ntsc ? (rate.timebase * 1000) / 1001 : rate.timebase
    it(`keeps end − start equal to out − in, and never asks past a file's end, at ${rate.timebase}${rate.ntsc ? " NTSC" : ""}`, () => {
      const xml = xmemlSequence(input(clips), rate)
      const items = [...xml.matchAll(/<clipitem[\s\S]*?<\/clipitem>/g)].map((m) => m[0])
      expect(items.length).toBeGreaterThan(0)
      for (const item of items) {
        const n = (tag: string) => Number(item.match(new RegExp(`<${tag}>(-?\\d+)</${tag}>`))![1])
        expect(n("end") - n("start")).toBe(n("out") - n("in"))
        const length = clips.find((c) => item.includes(`<name>${c.path}</name>`))!.lengthSec
        expect(n("out") / fps).toBeLessThanOrEqual(length + 1e-9)
        expect(Math.abs(n("start") / fps - clips.find((c) => item.includes(`<name>${c.path}</name>`))!.startSec)).toBeLessThanOrEqual(0.5 / fps + 1e-9)
      }
    })
  }
})

describe("clips that overlap on one track", () => {
  // Two clipitems cannot overlap on one xmeml track: the later goes on a
  // second track for the same Aquilla track, named the same with a number.
  it("go on a second track for that Aquilla track, named the same with a number", () => {
    const layout = xmemlLayout(
      input([
        clip({ path: "a.wav", startSec: 0, lengthSec: 3 }),
        clip({ path: "b.wav", startSec: 2, lengthSec: 3 }),
        clip({ path: "c.wav", startSec: 2.5, lengthSec: 1 }),
        clip({ path: "d.wav", startSec: 6, lengthSec: 1 }),
        clip({ path: "v.wav", startSec: 1, lengthSec: 1, trackId: VOICE2_TRACK.id, trackName: VOICE2_TRACK.name }),
      ]),
    )
    expect(layout.tracks.map((t) => [t.name, t.clips.map((p) => p.clip.path)])).toEqual([
      ["Target audio", ["a.wav", "d.wav"]],
      ["Target audio 2", ["b.wav"]],
      ["Target audio 3", ["c.wav"]],
      ["Voices 2", ["v.wav"]],
    ])
    expect(xmemlSequence(input(layout.tracks.flatMap((t) => t.clips.map((p) => p.clip)))).match(/<track>/g)).toHaveLength(4)
  })

  it("that only touch (one ends on the frame the next starts) stay on one track", () => {
    const layout = xmemlLayout(input([clip({ path: "a.wav", startSec: 0, lengthSec: 1 }), clip({ path: "b.wav", startSec: 1, lengthSec: 1 })]))
    expect(layout.tracks).toHaveLength(1)
  })
})

describe("names and paths in the XML", () => {
  it("escape quotes, ampersands and angle brackets, and sit on one line", () => {
    const xml = xmemlSequence(input(GOLDEN.clips, { name: `Tom & Jerry's "<Episode>"\ntwo` }))
    expect(xml).toContain("<name>Tom &amp; Jerry&apos;s &quot;&lt;Episode&gt;&quot; two</name>")
    expect(xmlText("a\u0001b\u0008c")).toBe("abc")
  })

  // AQU-2502 (fifth review, Nov 10, finding 9): what XML 1.0 holds, said by
  // code point (no control character in a pattern): exactly what it was.
  it("drop exactly what XML 1.0 cannot hold, and keep the rest", () => {
    const dropped = ["\u0000", "\u000b", "\u000c", "\u000e", "\u001f", "\ud800", "\udfff", "\ufffe", "\uffff"]
    for (const ch of dropped) expect(xmlText(`a${ch}b`), JSON.stringify(ch)).toBe("ab")
    for (const ch of ["\ud7ff", "\ue000", "\ufffd", "😀", "𝄞"]) expect(xmlText(`a${ch}b`), JSON.stringify(ch)).toBe(`a${ch}b`)
    // Held, and then put on one line as a space: tab, the line breaks, and
    // the controls XML holds.
    for (const ch of ["\t", "\n", "\r", "\u007f", "\u0085"]) expect(xmlText(`a${ch}b`), JSON.stringify(ch)).toBe("a b")
  })

  // AQU-2502 (review finding 4, Nov 9): a clip shows the person's own words,
  // escaped as XML; its file keeps the safe name.
  it("name each clip by its line, its character as typed and its reference, escaped", () => {
    const xml = xmemlSequence(
      input([clip({ path: "Target_audio/MAT_ar_L0004_PETER_ROCK.wav", startSec: 0, lengthSec: 1, lineNumber: 4, character: 'PETER & "ROCK" <2>', reference: "JHN 6:5" })]),
    )
    expect(xml).toContain("<name>L0004 · PETER &amp; &quot;ROCK&quot; &lt;2&gt; · JHN 6:5</name>")
    expect(xml).toContain("<name>MAT_ar_L0004_PETER_ROCK.wav</name>")
  })

  it("keep Arabic names as they are, and write the path to an Arabic file as an escaped URL", () => {
    const xml = xmemlSequence(
      input([clip({ path: "مسار/MAT_ar_L0001_موسى.wav", startSec: 0, lengthSec: 1, trackName: "مسار", character: "موسى" })], { name: "متى (ar)" }),
    )
    expect(xml).toContain("<name>متى (ar)</name>")
    expect(xml).toContain("<name>MAT_ar_L0001_موسى.wav</name>")
    expect(xml).toContain("<pathurl>../%D9%85%D8%B3%D8%A7%D8%B1/MAT_ar_L0001_%D9%85%D9%88%D8%B3%D9%89.wav</pathurl>")
  })

  it("write every path relative to the XML's folder, with forward slashes and spaces escaped", () => {
    const xml = xmemlSequence(input([clip({ path: "Voices 2/deep/x y.wav", startSec: 0, lengthSec: 1 })]))
    expect(xml).toContain("<pathurl>../Voices%202/deep/x%20y.wav</pathurl>")
    expect(xml).not.toContain("\\")
  })

  it("place each piece of a cut take as its own clipitem, at its own time", () => {
    const layout = xmemlLayout(
      input([
        clip({ path: "L0047p1.wav", startSec: 4, lengthSec: 1.5, piece: 1, lineNumber: 47 }),
        clip({ path: "L0047p2.wav", startSec: 8, lengthSec: 2, piece: 2, lineNumber: 47 }),
      ]),
    )
    expect(layout.tracks[0].clips.map((p) => [p.clip.path, p.start, p.end])).toEqual([["L0047p1.wav", 240, 330], ["L0047p2.wav", 480, 600]])
  })

  it("take the sequence's sample rate from the clips that know theirs, never from a compressed copy", () => {
    const xml = xmemlSequence(
      input([
        clip({ path: "a.wav", startSec: 0, lengthSec: 1, sampleRate: 44100, copied: true }),
        clip({ path: "b.webm", startSec: 1, lengthSec: 1, sampleRate: null, channels: null, copied: true }),
      ]),
    )
    expect(xml).toContain("            <samplerate>44100</samplerate>")
    expect(xml.match(/<channelcount>/g)).toHaveLength(1)
  })

  it("add no audio levels or fades: each clip's file already holds them", () => {
    expect(xmemlSequence(GOLDEN)).not.toMatch(/<filter|<effect/)
  })

  it("state a file's timecode from the stamp the writer put in it, so a program reading the stamp finds the same", () => {
    // On the file's clock, 62.5 s: where the export's 0:00 sits on the film, moved.
    const xml = xmemlSequence(input([clip({ path: "a.wav", startSec: 2, timelineStartSec: 62.5, lengthSec: 1 })]))
    expect(xml).toContain("<string>00:01:02:30</string>")
    expect(xml).toContain("<frame>3750</frame>")
  })

  it("state no timecode for a file the writer stamped nothing into, whatever its name says", () => {
    expect(xmemlSequence(input([clip({ path: "a.wav", startSec: 2, stamped: false, lengthSec: 1 })]))).not.toContain("<frame>120</frame>")
    expect(xmemlSequence(input([clip({ path: "a.wav", startSec: 2, stamped: false, lengthSec: 1 })])).match(/<timecode>/g)).toHaveLength(1)
  })

  it("count a stamp's frame from the stamp in the file's own samples, as a program reading it does", () => {
    // 1.999999 s is 95,999.952 samples at 48 kHz: the stamp holds 96,000, frame 120.
    const xml = xmemlSequence(input([clip({ path: "a.wav", startSec: 2, timelineStartSec: 1.999999, lengthSec: 1, sampleRate: 48000 })]))
    expect(xml).toContain("<frame>120</frame>")
    // …and at 44.1 kHz, 2.01 s is 88,641 samples: frame 120 (120.6 frames in).
    expect(xmemlSequence(input([clip({ path: "b.wav", startSec: 2, timelineStartSec: 2.01, lengthSec: 1, sampleRate: 44100 })]))).toContain("<frame>120</frame>")
  })

  it("take every file's name and extension from its own path, never rebuilt", () => {
    const xml = xmemlSequence(input([clip({ path: "Some Track/odd name.v2.WAV", startSec: 0, lengthSec: 1 })]))
    expect(xml).toContain("<name>odd name.v2.WAV</name>")
    expect(xml).toContain("<pathurl>../Some%20Track/odd%20name.v2.WAV</pathurl>")
  })

  it("follow the app's track order", () => {
    const layout = xmemlLayout(
      input([clip({ path: "a.wav", startSec: 0, lengthSec: 1 }), clip({ path: "v.wav", startSec: 0, lengthSec: 1, trackId: VOICE2_TRACK.id, trackName: VOICE2_TRACK.name })], {
        tracks: [VOICE2_TRACK, MAIN_TRACK],
      }),
    )
    expect(layout.tracks.map((t) => t.name)).toEqual(["Voices 2", "Target audio"])
  })
})
