// AQU-2488: the three shapes written from the list — Mix, Stems, Clips — and
// the list beside them. Audio is faked: each recording is a known length at a
// known level, so a sample read back at a second says which take is sounding.

import { describe, expect, it } from "vitest"
import { buildAsHeardList, type AsHeardArgs } from "./list"
import { ExportTooLongError } from "./encode"
import { CHUNK_SAMPLES, ClipStore, mixInto, samplesOf } from "./render"
import { exportAsHeard } from "./run"
import {
  MAIN, MUSIC, VOICE2, bookLine, fakeAudio, takeId, timedLine, wavSamples, withCutTake, withTake, type FakeRecording,
} from "./test-lines"
import { clipFileStem, fileNamePart, manifestCsv, writeClips, writeMix, writeStems } from "./write"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)

function setup(cells: AsHeardArgs["cells"], recordings: Record<string, FakeRecording>, extra: Partial<AsHeardArgs> = {}) {
  const tracks = extra.tracks ?? [MAIN]
  const list = buildAsHeardList({ cells, timing: "recordings", tracks, ...extra })
  const audio = fakeAudio(recordings)
  const ctx = { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks }
  return { list, audio, ctx }
}

// The Nov 9 review's sermon: A 3 s, B 3 s placed half a second in, C
// unrecorded, D 1 s.
const sermon = () => [
  withTake(timedLine("A", 0, 2), { ms: 3000 }),
  withTake(timedLine("B", 2, 4), { ms: 3000, offsetMs: 500 }),
  timedLine("C", 4, 6),
  withTake(timedLine("D", 6, 8), { ms: 1000 }),
]
const sermonAudio = { [rec("A")]: { sec: 3, level: 0.1 }, [rec("B")]: { sec: 3, level: 0.2 }, [rec("D")]: { sec: 1, level: 0.4 } }

describe("Mix", () => {
  it("is what Play plays: the sermon following its recordings, pause and silent line kept", async () => {
    const { list, ctx } = setup(sermon(), sermonAudio, { keepSilentLines: true })
    const out = await writeMix(list, { ...ctx, name: "sermon" })
    expect(out.entries.map((e) => e.name)).toEqual(["sermon.wav"])
    const wav = await wavSamples(out.entries[0].data)
    expect(wav.seconds).toBeCloseTo(9.5, 4)
    expect([1, 3.25, 5, 7.5, 9].map((s) => Number(wav.at(s).toFixed(2)))).toEqual([0.1, 0, 0.2, 0, 0.4])
    expect(out).toMatchObject({ written: 3, withheld: 0, skipped: [], totalSec: 9.5 })
  })

  it("following the source the same file talks over itself where Play does, summed and held by Play's peak guard", async () => {
    const hot = { ...sermonAudio, [rec("A")]: { sec: 3, level: 0.7 }, [rec("B")]: { sec: 3, level: 0.6 } }
    const { list, ctx } = setup(sermon(), hot, { timing: "source" })
    const wav = await wavSamples((await writeMix(list, { ...ctx, name: "sermon" })).entries[0].data)
    // A 0–3, B 2.5–5.5, D at 6: 8 s on the file's clock.
    expect(wav.seconds).toBeCloseTo(8, 4)
    // AQU-2488 (review, Nov 9): where the two sum to 1.3 they are limited to
    // Play's curve (0.91), not clipped at full scale.
    expect([1, 2.75, 4, 5.75, 6.5, 7.5].map((s) => Number(wav.at(s).toFixed(2)))).toEqual([0.7, 0.91, 0.6, 0, 0.4, 0])
  })

  it("applies each take's trim, volume and fades", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 4000, trimStartMs: 1000, trimEndMs: 3000, gainDb: -6.0206, fadeInMs: 500 })]
    const { list, ctx } = setup(cells, { [rec("v1")]: { sec: 4, level: [0.1, 0.8, 0.8, 0.1] } })
    const wav = await wavSamples((await writeMix(list, { ...ctx, name: "m" })).entries[0].data)
    expect(wav.seconds).toBeCloseTo(2, 4)
    // The kept two seconds at half volume, fading in over the first half second.
    expect(Number(wav.at(1).toFixed(2))).toBe(0.4)
    expect(Number(wav.at(0.25).toFixed(2))).toBe(0.2)
  })

  it("only approved recordings: the unapproved take is silence and the timing holds", async () => {
    const cells = [
      withTake(bookLine("v1"), { ms: 1000, approvals: 1 }),
      withTake(bookLine("v2"), { ms: 2000, approvals: 0 }),
      withTake(bookLine("v3"), { ms: 1000, approvals: 1 }),
    ]
    const { list, ctx, audio } = setup(cells, { [rec("v1")]: { sec: 1, level: 0.1 }, [rec("v2")]: { sec: 2, level: 0.2 }, [rec("v3")]: { sec: 1, level: 0.3 } }, { onlyApproved: true })
    const out = await writeMix(list, { ...ctx, name: "m" })
    const wav = await wavSamples(out.entries[0].data)
    expect(wav.seconds).toBeCloseTo(4, 4)
    expect([0.5, 2, 3.5].map((s) => Number(wav.at(s).toFixed(2)))).toEqual([0.1, 0, 0.3])
    expect(out).toMatchObject({ written: 2, withheld: 1 })
    // Audio that will not ship is never fetched.
    expect(audio.fetched).not.toContain(rec("v2"))
    expect(out.rows.map((r) => [r.lineId, r.file, r.approved, r.note])).toEqual([
      ["v1", "m.wav", true, ""], ["v2", "", false, "not approved"], ["v3", "m.wav", true, ""],
    ])
  })

  it("a recording that cannot be read is left silent and reported; the rest is written", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 1000 }), withTake(bookLine("v2"), { ms: 1000 })]
    const { list, ctx } = setup(cells, { [rec("v1")]: { sec: 1, level: 0.1, broken: true }, [rec("v2")]: { sec: 1, level: 0.3 } })
    const out = await writeMix(list, { ...ctx, name: "m" })
    const wav = await wavSamples(out.entries[0].data)
    expect([0.5, 1.5].map((s) => Number(wav.at(s).toFixed(2)))).toEqual([0, 0.3])
    // AQU-2488 (sixth review, Nov 11): said to be one this browser could not decode.
    expect(out.skipped).toEqual([{ cellId: "v1", audioId: rec("v1"), reason: "audio failed: Unable to decode audio data", undecodable: true }])
    expect(out.rows[0]).toMatchObject({ file: "", note: "the recording could not be read" })
  })

  it("never holds a long export: a recording is decoded once, cut, and let go before the next", async () => {
    // 120 takes of 10 s: twenty minutes, 230 MB as decoded floats.
    const cells = Array.from({ length: 120 }, (_, i) => withTake(bookLine(`v${i}`), { ms: 10_000 }))
    const recordings = Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 10, level: 0.25 }]))
    const { list, ctx, audio } = setup(cells, recordings)
    const out = await writeMix(list, { ...ctx, name: "book" })
    expect(out.totalSec).toBe(1200)
    expect(out.entries[0].data.size).toBe(44 + 1200 * 48000 * 2)
    // One take's floats plus its 16-bit copy — whatever the book's length.
    const oneTake = 10 * 48000 * 4
    expect(out.peakPcmBytes).toBeLessThanOrEqual(oneTake * 1.5)
    expect(audio.decoded).toHaveLength(120)
  })

  it("a cut take is decoded once for all its pieces", async () => {
    const cells = [withCutTake(bookLine("v1"), 4000, [{ trimStartMs: 0, trimEndMs: 1500 }, { trimStartMs: 2000, trimEndMs: 4000, recordingsOffsetMs: 300 }])]
    const { list, ctx, audio } = setup(cells, { [rec("v1", undefined, "p1")]: { sec: 4, level: [0.1, 0.2, 0.3, 0.4] } })
    const wav = await wavSamples((await writeMix(list, { ...ctx, name: "m" })).entries[0].data)
    // 0–1.5 s of the take, 0.3 s of silence, then 2–4 s of it.
    expect(wav.seconds).toBeCloseTo(3.8, 4)
    expect([0.5, 1.25, 1.65, 2.3, 3.3].map((s) => Number(wav.at(s).toFixed(2)))).toEqual([0.1, 0.2, 0, 0.3, 0.4])
    expect(audio.decoded).toEqual([rec("v1", undefined, "p1")])
  })

  it("refuses a file too long for a WAV before anything is fetched, instead of writing a broken one", async () => {
    // A film's clock of 13 hours: longer than a 16-bit 48 kHz mono WAV holds.
    const cells = [withTake(timedLine("a", 10, 12), { ms: 1000 })]
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 } })
    const job = { cells, timing: "source" as const, tracks: [MAIN], clockLengthSec: 13 * 3600, io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode } }
    await expect(exportAsHeard(job, { shape: "mix", name: "ep" })).rejects.toThrow(ExportTooLongError)
    expect(audio.fetched).toEqual([])
  })
})

describe("the mixer", () => {
  it("lays a clip that starts before 0:00 from the part of it that is left", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 2000 })]
    const { list, ctx } = setup(cells, { [rec("v1")]: { sec: 2, level: [0.1, 0.5] } })
    const store = new ClipStore(list.clips, ctx.io)
    const got: number[] = []
    await mixInto([{ index: 0, at: -samplesOf(1.5) }], samplesOf(1), store, async (chunk) => {
      got.push(...chunk)
    })
    expect(got).toHaveLength(48000)
    expect([0.25, 0.75].map((s) => Number(got[Math.round(s * 48000)].toFixed(2)))).toEqual([0.5, 0])
  })
})

describe("Stems", () => {
  const scene = () => [
    withTake(timedLine("a", 0, 2), { ms: 1500 }),
    withTake(withTake(timedLine("b", 2, 4), { ms: 1500 }), { ms: 6000, slot: MUSIC.slot }),
    withTake(timedLine("c", 4, 6), { ms: 1000, slot: VOICE2.slot }),
    withTake(timedLine("d", 6, 8), { ms: 1000 }),
  ]
  const sceneAudio = {
    [rec("a")]: { sec: 1.5, level: 0.1 }, [rec("b")]: { sec: 1.5, level: 0.2 }, [rec("b", MUSIC.slot)]: { sec: 6, level: 0.05 },
    [rec("c", VOICE2.slot)]: { sec: 1, level: 0.3 }, [rec("d")]: { sec: 1, level: 0.4 },
  }
  const who: Record<string, string> = { a: "موسى", b: "JESUS", c: "موسى", d: "JESUS" }
  const characterOf = (cell: { id: string }) => ({ key: who[cell.id], name: who[cell.id] })
  const tracks = [MAIN, VOICE2, MUSIC]

  it("per character: all start at 0:00, all the same length, names in their own script, music as its own stem", async () => {
    const { list, ctx } = setup(scene(), sceneAudio, { timing: "source", tracks, characterOf })
    const out = await writeStems(list, { ...ctx, by: "character", prefix: "ep1_ar_" })
    // AQU-2488 (review, Nov 9): Moses's take on the second voice track is a
    // stem of its own, never summed into his main one.
    expect(out.entries.map((e) => e.name)).toEqual(["ep1_ar_موسى.wav", "ep1_ar_JESUS.wav", "ep1_ar_Music.wav", "ep1_ar_موسى_Voices_2.wav"])
    const wavs = await Promise.all(out.entries.map((e) => wavSamples(e.data)))
    expect(wavs.map((w) => w.seconds)).toEqual([8, 8, 8, 8])
    // Moses: line a on the main track; line c, on the second voice track, in its own stem.
    expect([1, 3, 4.5, 6.5].map((s) => Number(wavs[0].at(s).toFixed(2)))).toEqual([0.1, 0, 0, 0])
    expect([1, 3, 4.5, 6.5].map((s) => Number(wavs[3].at(s).toFixed(2)))).toEqual([0, 0, 0.3, 0])
    expect([1, 3, 4.5, 6.5].map((s) => Number(wavs[1].at(s).toFixed(2)))).toEqual([0, 0.2, 0, 0.4])
    expect([1, 3, 7, 7.9].map((s) => Number(wavs[2].at(s).toFixed(2)))).toEqual([0, 0.05, 0.05, 0.05])
  })

  it("per track: one file per track", async () => {
    const { list, ctx } = setup(scene(), sceneAudio, { timing: "source", tracks, characterOf })
    const out = await writeStems(list, { ...ctx, by: "track" })
    expect(out.entries.map((e) => e.name)).toEqual(["Target_audio.wav", "Music.wav", "Voices_2.wav"])
    const main = await wavSamples(out.entries[0].data)
    expect([1, 3, 4.5, 6.5].map((s) => Number(main.at(s).toFixed(2)))).toEqual([0.1, 0.2, 0, 0.4])
  })

  it("close up the silence: each stem's sound joined with none between", async () => {
    const { list, ctx } = setup(scene(), sceneAudio, { timing: "source", tracks, characterOf })
    const out = await writeStems(list, { ...ctx, by: "character", closeUpSilence: true })
    const moses = await wavSamples(out.entries[0].data)
    expect(moses.seconds).toBeCloseTo(1.5, 4)
    expect(Number(moses.at(1).toFixed(2))).toBe(0.1)
    // The list says where each recording sits in the file it is in.
    expect(out.rows.filter((r) => r.file.startsWith("موسى")).map((r) => [r.file, r.lineId, r.startSec, r.endSec])).toEqual([
      ["موسى.wav", "a", 0, 1.5], ["موسى_Voices_2.wav", "c", 0, 1],
    ])
  })

  it("following the recordings the stems line up on the programme, each with the same lines left out", async () => {
    const cells = [
      withTake(bookLine("v1"), { ms: 2000 }),
      bookLine("v2", { translated: "Not read yet." }),
      withTake(bookLine("v3"), { ms: 1000 }),
    ]
    const names: Record<string, string> = { v1: "NARRATOR", v2: "NARRATOR", v3: "EVE" }
    const { list, ctx } = setup(cells, { [rec("v1")]: { sec: 2, level: 0.1 }, [rec("v3")]: { sec: 1, level: 0.3 } }, {
      characterOf: (cell) => ({ key: names[cell.id], name: names[cell.id] }),
    })
    const out = await writeStems(list, { ...ctx, by: "character" })
    const [narrator, eve] = await Promise.all(out.entries.map((e) => wavSamples(e.data)))
    expect([narrator.seconds, eve.seconds]).toEqual([3, 3])
    expect([Number(narrator.at(1).toFixed(2)), Number(eve.at(1).toFixed(2)), Number(eve.at(2.5).toFixed(2))]).toEqual([0.1, 0, 0.3])
  })
})

describe("Clips", () => {
  it("one file per take or piece, named by the line, in a folder per track when there are several", async () => {
    const cells = [
      withTake(timedLine("a", 0, 2, { context: "JHN 6:5" }), { ms: 1500, label: "Take 3" }),
      withTake(
        withCutTake(timedLine("b", 2, 6), 4000, [{ trimStartMs: 0, trimEndMs: 1500 }, { trimStartMs: 2000, trimEndMs: 4000, offsetMs: 400 }]),
        { ms: 1000, slot: VOICE2.slot },
      ),
    ]
    const { list, ctx } = setup(
      cells,
      { [rec("a")]: { sec: 1.5, level: 0.1 }, [rec("b", undefined, "p1")]: { sec: 4, level: [0.2, 0.3, 0.4, 0.5] }, [rec("b", VOICE2.slot)]: { sec: 1, level: 0.6 } },
      { timing: "source", tracks: [MAIN, VOICE2], characterOf: (c) => (c.id === "a" ? { key: "j", name: "यीशु" } : { key: "NO_CHARACTER", name: "NO_CHARACTER" }) },
    )
    const out = await writeClips(list, { ...ctx, as: "encoded", prefix: "ep1_hi_" })
    expect(out.entries.map((e) => e.name)).toEqual([
      "Target_audio/ep1_hi_L0001_JHN_6_5_यीशु.wav",
      "Target_audio/ep1_hi_L0002p1_NO_CHARACTER.wav",
      "Voices_2/ep1_hi_L0002_NO_CHARACTER.wav",
      "Target_audio/ep1_hi_L0002p2_NO_CHARACTER.wav",
    ])
    // Each piece is its own part of the take, not the whole recording.
    const p2 = await wavSamples(out.entries[3].data)
    expect(p2.seconds).toBeCloseTo(2, 4)
    expect([0.5, 1.5].map((s) => Number(p2.at(s).toFixed(2)))).toEqual([0.4, 0.5])
    // …and the list says where each piece sits.
    expect(out.rows.map((r) => [r.line, r.piece, r.track, r.startSec, r.endSec, r.take])).toEqual([
      [1, null, "Target audio", 0, 1.5, "Take 3"],
      [2, 1, "Target audio", 2, 3.5, rec("b", undefined, "p1")],
      [2, null, "Voices 2", 2, 3, rec("b", VOICE2.slot)],
      [2, 2, "Target audio", 4.4, 6.4, rec("b", undefined, "p2")],
    ])
    // AQU-2488 (Sam, Nov 10): one list, one clock; the track second when
    // there are several. No byte-order mark.
    const csv = manifestCsv(out.rows)
    // AQU-2488 (fifth review, Nov 10): then the line's own times in its
    // source, a second clock (empty here: the export adds them to the
    // writer's rows, run.ts).
    expect(csv.split("\n")[0]).toBe("file,track,line,character,start,end,start_seconds,end_seconds,source_start,source_end,source_start_seconds,source_end_seconds,cell_id,reference,piece,take,approved,note")
    expect(csv.split("\n")[1]).toBe("Target_audio/ep1_hi_L0001_JHN_6_5_यीशु.wav,Target audio,1,यीशु,00:00:00.000,00:00:01.500,0,1.5,,,,,a,JHN 6:5,,Take 3,no,")
  })

  it("copies a recording as it was saved only when that is what plays; a trimmed MP3 is decoded and trimmed", async () => {
    const mp3 = (id: string) => `frontier-audio://audio-${id}-1700000000-up.mp3`
    const cells = [
      withTake(bookLine("v1"), { ms: 2000, url: mp3("v1") }),
      withTake(bookLine("v2"), { ms: 4000, url: mp3("v2"), trimStartMs: 1000, trimEndMs: 3000 }),
      withTake(bookLine("v3"), { ms: 2000, url: mp3("v3"), gainDb: -6.0206 }),
    ]
    const { list, ctx, audio } = setup(cells, {
      "audio-v1-1700000000-up.mp3": { sec: 2, level: 0.1 },
      "audio-v2-1700000000-up.mp3": { sec: 4, level: [0.1, 0.8, 0.8, 0.1] },
      "audio-v3-1700000000-up.mp3": { sec: 2, level: 0.8 },
    })
    const out = await writeClips(list, { ...ctx, as: "original" })
    expect(out.entries.map((e) => e.name)).toEqual(["L0001_NO_CHARACTER.mp3", "L0002_NO_CHARACTER.wav", "L0003_NO_CHARACTER.wav"])
    // The untouched take is the stored bytes. AQU-2488 (fifth review, Nov
    // 10): it was decoded too, only to be measured, as with the box ticked.
    expect(new Uint8Array(await out.entries[0].data.arrayBuffer())[0]).toBe(0xfa)
    expect(audio.decoded).toEqual(["audio-v1-1700000000-up.mp3", "audio-v2-1700000000-up.mp3", "audio-v3-1700000000-up.mp3"])
    const trimmed = await wavSamples(out.entries[1].data)
    expect(trimmed.seconds).toBeCloseTo(2, 4)
    expect(Number(trimmed.at(1).toFixed(2))).toBe(0.8)
    expect(Number((await wavSamples(out.entries[2].data)).at(1).toFixed(2))).toBe(0.4)
  })

  it("only approved recordings: no file for a take short of approval", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 1000, approvals: 1 }), withTake(bookLine("v2"), { ms: 1000 })]
    const { list, ctx } = setup(cells, { [rec("v1")]: { sec: 1, level: 0.1 }, [rec("v2")]: { sec: 1, level: 0.2 } }, { onlyApproved: true })
    const out = await writeClips(list, { ...ctx, as: "encoded" })
    expect(out.entries.map((e) => e.name)).toEqual(["L0001_NO_CHARACTER.wav"])
    expect(out).toMatchObject({ written: 1, withheld: 1 })
  })

  it("stamps each WAV with where it sits on the export's clock", async () => {
    const cells = [withTake(timedLine("a", 10, 12), { ms: 1000, offsetMs: 250 })]
    const { list, ctx } = setup(cells, { [rec("a")]: { sec: 1, level: 0.1 } }, { timing: "source" })
    const out = await writeClips(list, { ...ctx, as: "encoded" })
    const view = new DataView(await out.entries[0].data.arrayBuffer())
    const tag = (o: number) => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3))
    // AQU-2488 (review, Nov 9): the format chunk first, as every WAV the
    // exports wrote before, then the stamp, then the audio.
    expect([tag(0), tag(8), tag(12), tag(36), tag(36 + 8 + 602)]).toEqual(["RIFF", "WAVE", "fmt ", "bext", "data"])
    expect(view.getUint32(4, true)).toBe(view.byteLength - 8)
    // TimeReference: 10.25 s in samples, after description (256), originator (32), reference (32), date (10), time (8).
    expect(view.getUint32(44 + 338, true)).toBe(10.25 * 48000)
  })
})

describe("file names", () => {
  it("keep their script, and lose only what a filesystem cannot hold", () => {
    expect(fileNamePart("موسى")).toBe("موسى")
    expect(fileNamePart("यीशु मसीह")).toBe("यीशु_मसीह")
    expect(fileNamePart("耶稣")).toBe("耶稣")
    expect(fileNamePart('Español (M) / "take"?')).toBe("Español_M_take")
    expect(fileNamePart("a89dec11-d60e-48c1-9f6e-0123456789ab")).toBe("unnamed")
    expect(fileNamePart("..")).toBe("unnamed")
  })

  it("name a clip by its line's own number and reference", () => {
    const clip = { lineNumber: 47, piece: 2, character: { key: "j", name: "JESUS" } } as Parameters<typeof clipFileStem>[0]
    expect(clipFileStem(clip, "JHN 6:5", "swh_")).toBe("swh_L0047p2_JHN_6_5_JESUS")
    expect(clipFileStem({ ...clip, piece: undefined }, null)).toBe("L0047_JESUS")
  })

  // AQU-2595: the language is typed by a person (and so is a scripture file's
  // project name), and both reach every clip's name through its prefix. A
  // slash, a backslash or a ".." in them must never put a file in another
  // folder of the zip, or outside it when unpacked. Their letters stay.
  it("never carry a folder or a step up out of the language or the project into a clip's name", () => {
    const clip = { cellId: "c1", lineNumber: 3, character: { key: "m", name: "MARY" } } as Parameters<typeof clipFileStem>[0]
    const safe = (name: string) => {
      expect(name).not.toMatch(/[\\/]/)
      expect(name.split(/[_]/)).not.toContain("..")
      expect(name).not.toContain("..")
    }
    for (const prefix of ["ep_../../evil_", "ep_ar\\..\\x_", "ep_/etc/passwd_", "ep_ar/sa_"]) safe(clipFileStem(clip, null, prefix))
    expect(clipFileStem(clip, null, "ep_ar/sa_")).toBe("ep_ar_sa_L0003_MARY")
    // Non-English letters stay.
    expect(clipFileStem(clip, null, "حلقة_عربي/../_")).toMatch(/^حلقة_عربي/)
    // A scripture file's prefix: the project's name and the language.
    const scripture = { prefix: "Pattani/../Malay_mfa\\x_", lines: new Map([["c1", { segment: "LUK_001_054", label: "LUK 1:54" }]]) }
    const named = clipFileStem(clip, null, "", { scripture })
    safe(named)
    expect(named).toMatch(/LUK_001_054$/)
    // Nothing else is renamed.
    expect(clipFileStem(clip, "JHN 6:5", "swh_")).toBe("swh_L0003_JHN_6_5_MARY")
    expect(clipFileStem(clip, null, "Pattani_Malay_Bible_mfa_", { scripture: { ...scripture, prefix: "Pattani_Malay_Bible_mfa_" } })).toBe("Pattani_Malay_Bible_mfa_LUK_001_054")
    // …and a clip's track after its verse, as session files name it (AQU-2502).
    const onTrack = clipFileStem(clip, null, "", { scripture, track: "Voices 2" })
    safe(onTrack)
    expect(onTrack).toMatch(/LUK_001_054_Voices_2$/)
  })
})

describe("the format module (AQU-2489)", () => {
  it("hands a file's samples to the encoder a few seconds at a time", async () => {
    const { list, ctx } = setup(sermon(), sermonAudio, { keepSilentLines: true })
    const store = new ClipStore(list.clips, ctx.io)
    const written: number[] = []
    await mixInto(list.clips.map((c, index) => ({ index, at: samplesOf(c.startSec) })), samplesOf(list.totalSec), store, async (chunk) => {
      written.push(chunk.length)
    })
    // 9.5 s, never more than a few seconds at a time.
    expect(written.reduce((a, b) => a + b, 0)).toBe(9.5 * 48000)
    expect(Math.max(...written)).toBeLessThanOrEqual(CHUNK_SAMPLES)
  })
})
