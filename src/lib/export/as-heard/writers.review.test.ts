// AQU-2488 (review, Nov 9): the writers' half of the Nov 9 review
// ("exports-writers-findings.md"), each finding as the scenario the reviewer
// gave. Audio is faked as in write.test.ts: each recording is a known length
// at a known level.

import { describe, expect, it, vi } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { encodeWavPcm16 } from "@/lib/audio/wav-encode"
import { fakeAudioCodecs } from "@/lib/export/audio-format/__test__/helpers"
import { encodeAudioFile, exportFormatOf } from "./encode"
import { buildAsHeardList, type AsHeardArgs } from "./list"
import { exportAsHeard } from "./run"
import { MAIN, bookLine, fakeAudio, takeId, timedLine, withGeneratedVoice, withTake, type FakeRecording } from "./test-lines"
import { fileNamePart, writeClips, writeMix, writeStems } from "./write"
import { uniqueEntryNames, zipStore } from "./zip-store"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)

/** The fake store, with every recording stored as `storedBytes` bytes, and a
 *  count of how many recordings are fetched and not yet decoded at once. */
function storedAudio(recordings: Record<string, FakeRecording>, storedBytes: number) {
  const audio = fakeAudio(recordings)
  let waiting = 0
  let peakWaiting = 0
  return {
    audio,
    peakWaiting: () => peakWaiting,
    io: {
      projectId: "p1",
      fetchBytes: async (args: { projectId: string; fileId: string; audioId: string; ext: string }) => {
        const marker = await audio.fetchBytes(args)
        const bytes = new Uint8Array(storedBytes)
        bytes.set(marker)
        waiting += 1
        peakWaiting = Math.max(peakWaiting, waiting)
        return bytes
      },
      decode: async (bytes: Uint8Array) => {
        waiting -= 1
        return audio.decode(bytes)
      },
    },
  }
}

/**
 * Every byte handed to `new Blob(...)` as an array (not as another Blob or a
 * slice of one): the new storage a run creates.
 */
async function countingNewBlobBytes<T>(run: () => Promise<T>): Promise<{ result: T; bytes: number }> {
  const Original = globalThis.Blob
  let bytes = 0
  class CountingBlob extends Original {
    constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
      super(parts, options)
      for (const p of parts ?? []) {
        if (p instanceof Original) continue
        bytes += typeof p === "string" ? new TextEncoder().encode(p).byteLength : (p as ArrayBufferView | ArrayBuffer).byteLength
      }
    }
  }
  vi.stubGlobal("Blob", CountingBlob)
  try {
    return { result: await run(), bytes }
  } finally {
    vi.unstubAllGlobals()
  }
}

describe("finding 4: the silence in every stem is one shared block, not new data", () => {
  it("ten characters with one line each over 109 s cost about their speech, not ten files' length", async () => {
    const cells: CellData[] = Array.from({ length: 10 }, (_, i) => withTake(timedLine(`l${i}`, i * 12, i * 12 + 1), { ms: 1000 }))
    const recordings = Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 0.1 }]))
    const characterOf = (cell: CellData) => ({ key: cell.id, name: `C${cell.id}` })
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN], characterOf, clockLengthSec: 109 })
    const audio = fakeAudio(recordings)
    const io = { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }
    const { result: out, bytes } = await countingNewBlobBytes(() => writeStems(list, { io, tracks: [MAIN], by: "character" }))
    expect(out.entries).toHaveLength(10)
    // Ten stems of 109 s: 104.6 MB of WAV between them.
    const filesBytes = out.entries.reduce((n, e) => n + e.data.size, 0)
    expect(filesBytes).toBeGreaterThan(100_000_000)
    // Ten seconds of speech is 0.96 MB as 16-bit (1.92 MB as floats). The new
    // storage is that, a few times over at most, and one shared block of
    // zeros — never the stems' length.
    expect(bytes).toBeLessThan(12_000_000)
  })
})

/** A WAV's format and samples (16 or 24-bit, any channel count). */
async function readWav(blob: Blob): Promise<{ chunks: string[]; bits: number; channels: number; rate: number; samples: Int32Array[] }> {
  const buf = await blob.arrayBuffer()
  const view = new DataView(buf)
  const chunks: string[] = []
  let at = 12
  let bits = 0
  let channels = 0
  let rate = 0
  while (at + 8 <= buf.byteLength) {
    const id = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))
    const size = view.getUint32(at + 4, true)
    chunks.push(id)
    if (id === "fmt ") {
      channels = view.getUint16(at + 10, true)
      rate = view.getUint32(at + 12, true)
      bits = view.getUint16(at + 22, true)
    }
    if (id === "data") {
      const bytes = bits / 8
      const frames = Math.floor(size / (bytes * channels))
      const samples = Array.from({ length: channels }, () => new Int32Array(frames))
      for (let f = 0; f < frames; f++) {
        for (let c = 0; c < channels; c++) {
          const o = at + 8 + (f * channels + c) * bytes
          samples[c][f] = bytes === 2 ? view.getInt16(o, true) : ((view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getInt8(o + 2) << 16)))
        }
      }
      return { chunks, bits, channels, rate, samples }
    }
    at += 8 + size + (size % 2)
  }
  throw new Error("no data chunk")
}

describe("finding 10: every writer writes through the format module, in floating point until the encoder", () => {
  // The Nov 9 sermon, following its recordings with the silent line kept:
  // A 0–3 s, B 3.5–6.5 s, C silent 6.5–8.5 s, D 8.5–9.5 s.
  const sermon = (): CellData[] => [
    withTake(timedLine("A", 0, 2), { ms: 3000 }),
    withTake(timedLine("B", 2, 4), { ms: 3000, offsetMs: 500 }),
    timedLine("C", 4, 6),
    withTake(timedLine("D", 6, 8), { ms: 1000 }),
  ]
  const sermonAudio = { [rec("A")]: { sec: 3, level: 0.1 }, [rec("B")]: { sec: 3, level: 0.2 }, [rec("D")]: { sec: 1, level: 0.4 } }
  const mixOf = async (format?: string, extra: Partial<AsHeardArgs> = {}, codecs?: ReturnType<typeof fakeAudioCodecs>["codecs"]) => {
    const list = buildAsHeardList({ cells: sermon(), timing: "recordings", tracks: [MAIN], keepSilentLines: true, ...extra })
    const audio = fakeAudio(sermonAudio)
    return writeMix(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], name: "sermon", format, codecs })
  }

  it("the default format is byte-for-byte what every export wrote before for the same samples", async () => {
    const out = await mixOf()
    const expected = new Float32Array(9.5 * 48000)
    expected.fill(0.1, 0, 3 * 48000)
    expected.fill(0.2, 3.5 * 48000, 6.5 * 48000)
    expected.fill(0.4, 8.5 * 48000, 9.5 * 48000)
    const before = new Uint8Array(await encodeWavPcm16(expected, 48000).arrayBuffer())
    expect(out.entries[0].name).toBe("sermon.wav")
    expect(new Uint8Array(await out.entries[0].data.arrayBuffer())).toEqual(before)
  })

  it("overlaps are summed as floats and rounded once (they were two 16-bit roundings added)", async () => {
    const cells = [withTake(timedLine("a", 0, 2), { ms: 2000 }), withTake(timedLine("b", 1, 3), { ms: 2000 })]
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("a")]: { sec: 2, level: 100.4 / 32767 }, [rec("b")]: { sec: 2, level: 200.4 / 32767 } })
    const out = await writeMix(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], name: "m" })
    const wav = await readWav(out.entries[0].data)
    expect([wav.samples[0][24000], wav.samples[0][72000], wav.samples[0][120000]]).toEqual([100, 301, 200])
  })

  it("a 24-bit WAV holds 24-bit audio, not 16-bit audio in a 24-bit file", async () => {
    const wav = await readWav((await mixOf("wav-24-48k-mono")).entries[0].data)
    expect([wav.bits, wav.rate, wav.channels]).toEqual([24, 48000, 1])
    expect(wav.samples[0][48000]).toBe(Math.round(Math.fround(0.1) * 0x7fffff))
  })

  it("stereo is the same signal on both sides", async () => {
    const wav = await readWav((await mixOf("wav-16-48k-stereo")).entries[0].data)
    expect(wav.channels).toBe(2)
    expect(wav.samples[0]).toEqual(wav.samples[1])
    expect(wav.samples[0][5 * 48000]).toBe(Math.round(Math.fround(0.2) * 0x7fff))
  })

  it("44.1 kHz goes through the format module's own rate converter", async () => {
    const wav = await readWav((await mixOf("wav-16-44k-mono")).entries[0].data)
    expect(wav.rate).toBe(44100)
    expect(wav.samples[0].length).toBeCloseTo(9.5 * 44100, -1)
  })

  it("an M4A is written by the browser's encoder, and a clip in M4A simply carries no time stamp", async () => {
    const fake = fakeAudioCodecs()
    const out = await mixOf("m4a-48k-mono", {}, fake.codecs)
    expect(out.entries[0].name).toBe("sermon.m4a")
    const head = new Uint8Array(await out.entries[0].data.slice(4, 8).arrayBuffer())
    expect(String.fromCharCode(...head)).toBe("ftyp")
    const list = buildAsHeardList({ cells: [withTake(timedLine("a", 10, 12), { ms: 1000 })], timing: "source", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 } })
    const clips = await writeClips(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], as: "encoded", format: "m4a-48k-mono", codecs: fakeAudioCodecs().codecs })
    expect(clips.entries.map((e) => e.name)).toEqual(["L0001_NO_CHARACTER.m4a"])
    // Its place is in the list beside it.
    expect(clips.rows[0]).toMatchObject({ startSec: 10 })
  })

  it("a browser that cannot write the format is told so before anything is fetched", async () => {
    const audio = fakeAudio(sermonAudio)
    const job = { cells: sermon(), timing: "recordings" as const, tracks: [MAIN], format: "m4a-48k-mono", codecs: null, io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode } }
    await expect(exportAsHeard(job, { shape: "mix", name: "m" })).rejects.toMatchObject({ code: "cannot-write" })
    expect(audio.fetched).toEqual([])
  })

  it("Cancel stops the export where it is, the encoder included", async () => {
    const controller = new AbortController()
    const cells = Array.from({ length: 6 }, (_, i) => withTake(timedLine(`l${i}`, i * 60, i * 60 + 1), { ms: 1000 }))
    const audio = fakeAudio(Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 0.1 }])))
    const decode = async (bytes: Uint8Array) => {
      // Cancelled while the third recording is decoded, a minute of silence
      // into the file.
      if (audio.decoded.length === 2) controller.abort()
      return audio.decode(bytes)
    }
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    await expect(
      writeMix(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode, signal: controller.signal }, tracks: [MAIN], name: "m" }),
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(audio.decoded.length).toBe(3)
  })

  it("a Cancel in the middle of an encoder's write reaches the encoder", async () => {
    const controller = new AbortController()
    const run = encodeAudioFile({ format: exportFormatOf(undefined), level: "guard", signal: controller.signal }, async (write) => {
      await write(new Float32Array(48000))
      controller.abort()
      await write(new Float32Array(48000))
      return 0
    })
    await expect(run).rejects.toMatchObject({ name: "AbortError" })
  })
})

describe("finding 5: loud passages are limited the way Play limits them, not hard-clipped", () => {
  const MUSIC_TRACK = { id: "trk-music", slot: "trk-music", name: "Music", layer: true }
  /** Play's peak guard on a steady level above its -1 dBFS threshold, at
   *  ratio 20 (lib/audio/mixer.ts), before Web Audio's make-up gain. */
  const playCurve = (level: number) => 10 ** (-1 / 20) * (level / 10 ** (-1 / 20)) ** (1 / 20)

  it("speech at 0.8 over a music bed at 0.5 sounds at Play's level, never flattened at full scale", async () => {
    const cells = [withTake(withTake(timedLine("a", 0, 4), { ms: 2000, offsetMs: 1000 }), { ms: 4000, slot: MUSIC_TRACK.slot })]
    const tracks = [MAIN, MUSIC_TRACK]
    const list = buildAsHeardList({ cells, timing: "source", tracks })
    const audio = fakeAudio({ [rec("a")]: { sec: 2, level: 0.8 }, [rec("a", MUSIC_TRACK.slot)]: { sec: 4, level: 0.5 } })
    const out = await writeMix(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks, name: "m" })
    const wav = await readWav(out.entries[0].data)
    const at = (sec: number) => wav.samples[0][Math.round(sec * 48000)] / 32767
    // The bed alone, before the speech and once the guard has let go (Play's
    // 100 ms release), at its own level.
    expect(at(0.5)).toBeCloseTo(0.5, 3)
    expect(at(3.9)).toBeCloseTo(0.5, 3)
    // Speech over the bed: 1.3 in, held to Play's curve (0.908), not 1.0.
    expect(at(2)).toBeCloseTo(playCurve(1.3), 2)
    const loudest = wav.samples[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(loudest).toBeLessThan(32767 * 0.95)
  })

  it("a take raised in the Station whose peaks were above -6 dBFS is limited, with nothing over it", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 1000, gainDb: 6 })]
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("v1")]: { sec: 1, level: 0.7 } })
    const io = { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }
    const mix = await readWav((await writeMix(list, { io, tracks: [MAIN], name: "m" })).entries[0].data)
    expect(mix.samples[0][24000] / 32767).toBeCloseTo(playCurve(0.7 * 10 ** (6 / 20)), 2)
    // AQU-2488 (Sam, Nov 10): the same take among Clips is one voice: turned
    // down whole (1.40 is 2.90 dB over, so 3.0 dB), never clipped.
    const clip = await readWav((await writeClips(buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] }), { io: { ...io }, tracks: [MAIN], as: "encoded" })).entries[0].data)
    expect(clip.samples[0][24000] / 32767).toBeCloseTo(0.7 * 10 ** (6 / 20) * 10 ** (-3 / 20), 4)
  })

  it("a clip at its recorded level is written as recorded, however loud", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 1000 })]
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("v1")]: { sec: 1, level: 0.95 } })
    const out = await writeClips(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], as: "encoded" })
    expect((await readWav(out.entries[0].data)).samples[0][24000]).toBe(Math.round(Math.fround(0.95) * 32767))
  })
})

describe("a take with no tail trim: cut and sized by the same end", () => {
  // Stored as 1 s long; the recording itself turns out to be 1.2 s.
  const cells = () => [withTake(timedLine("a", 0, 1), { ms: 1000 }), timedLine("b", 4, 5)]
  const io = () => {
    const audio = fakeAudio({ [rec("a")]: { sec: 1.2, level: 0.3 } })
    return { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }
  }

  it("Mix, Stems and Clips all sound it to the recording's own end, and the list says so", async () => {
    const list = buildAsHeardList({ cells: cells(), timing: "source", tracks: [MAIN] })
    const mix = await writeMix(list, { io: io(), tracks: [MAIN], name: "m" })
    const stems = await writeStems(list, { io: io(), tracks: [MAIN], by: "character" })
    const clips = await writeClips(list, { io: io(), tracks: [MAIN], as: "encoded" })
    const mixWav = await readWav(mix.entries[0].data)
    const stemWav = await readWav(stems.entries[0].data)
    const clipWav = await readWav(clips.entries[0].data)
    const q = Math.round(Math.fround(0.3) * 32767)
    expect([mixWav.samples[0][Math.round(1.1 * 48000)], stemWav.samples[0][Math.round(1.1 * 48000)]]).toEqual([q, q])
    expect(clipWav.samples[0].length).toBe(1.2 * 48000)
    for (const out of [mix, stems, clips]) expect(out.rows[0]).toMatchObject({ startSec: 0, endSec: 1.2 })
  })
})

describe("By chapter is one mix, cut at the chapters", () => {
  it("music running across a chapter's end goes on in the next file, counted once, its rows inside each file", async () => {
    const MUSIC_TRACK = { id: "trk-music", slot: "trk-music", name: "Music", layer: true }
    const cells = [
      withTake(withTake(bookLine("v1", { context: "GEN 1:1", group: "GEN 1:1" }), { ms: 2000 }), { ms: 6000, slot: MUSIC_TRACK.slot }),
      withTake(bookLine("v2", { context: "GEN 2:1", group: "GEN 2:1" }), { ms: 2000 }),
    ]
    const audio = fakeAudio({ [rec("v1")]: { sec: 2, level: 0.1 }, [rec("v1", MUSIC_TRACK.slot)]: { sec: 6, level: 0.05 }, [rec("v2")]: { sec: 2, level: 0.3 } })
    const progress: [number, number][] = []
    const result = await exportAudioByChapter({
      cells, timing: "recordings", tracks: [MAIN, MUSIC_TRACK], projectId: "p1",
      fetchBytes: audio.fetchBytes, decode: audio.decode, onProgress: (d, t) => progress.push([d, t]),
    })
    expect(result.extension).toBe("zip")
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const file = async (name: string) => readWav(new Blob([(await zip.file(name)!.async("uint8array")) as BlobPart]))
    const one = await file("GEN_1.wav")
    const two = await file("GEN_2.wav")
    const at = (wav: Awaited<ReturnType<typeof readWav>>, sec: number) => Number((wav.samples[0][Math.round(sec * 48000)] / 32767).toFixed(2))
    // Chapter 1: its verse over the music, 2 s. Chapter 2: its verse over the
    // rest of the same music, which runs on 2 s past it.
    expect([one.samples[0].length, two.samples[0].length]).toEqual([2 * 48000, 4 * 48000])
    expect([at(one, 1), at(two, 1), at(two, 3)]).toEqual([0.15, 0.35, 0.05])
    // Three recordings, counted once each.
    expect(progress.at(-1)).toEqual([3, 3])
    expect(result.clips).toBe(3)
    const rows = (await zip.file("manifest.csv")!.async("string")).trim().split("\n").slice(1).map((r) => r.split(","))
    const music = rows.filter((r) => r.includes("Music"))
    // The music has a row in each file, each inside its file.
    expect(music.map((r) => r[0])).toEqual(["GEN_1.wav", "GEN_2.wav"])
    for (const r of rows) for (const v of r.slice(0, 12)) if (/^-/.test(v)) throw new Error(`a time below 0:00 in ${r.join(",")}`)
  })
})

describe("findings 6 and 7: every recorded line has a row in By line's lists", () => {
  const unzipped = async (blob: Blob) => {
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const table = async (name: string) => {
      const file = zip.file(name)
      if (!file) return null
      const [header, ...rows] = (await file.async("string")).trim().split("\n")
      const cols = header.split(",")
      return { header, rows: rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v]))) }
    }
    return { names: Object.keys(zip.files), table }
  }

  it("a line with no time in a file that follows its source, and a hidden line, are named in not-exported.csv", async () => {
    const { startTime: _s, endTime: _e, ...noTimes } = withTake(timedLine("b", 0, 0), { ms: 1000 })
    const cells = [
      withTake(timedLine("a", 1, 2), { ms: 1000 }),
      noTimes as CellData,
      { ...withTake(timedLine("c", 3, 4), { ms: 1000 }), hidden: true } as CellData,
    ]
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 }, [rec("b")]: { sec: 1, level: 0.1 }, [rec("c")]: { sec: 1, level: 0.1 } })
    const result = await exportAudioPerLine({
      cells, settings: undefined, projectId: "p1", langCode: "ar", timing: "source", tracks: [MAIN], format: "wav",
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await unzipped(result.blob)
    expect((await zip.table("manifest.csv"))!.rows.map((r) => r.cell_id)).toEqual(["a"])
    const left = (await zip.table("not-exported.csv"))!
    expect(left.header).toBe("line,character,reason,track,reference,take,cell_id")
    // In line order, and with no comma in a reason, so a script that splits
    // on commas reads it whole. Every line is counted, hidden or not, in time
    // order with the line that has no time last.
    expect(left.rows.map((r) => [r.line, r.cell_id, r.reason])).toEqual([
      ["2", "c", "the line is hidden"],
      ["3", "b", "the line has no time"],
    ])
  })

  it("a decoded WAV has its format chunk first, as By line's always did", async () => {
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 } })
    const result = await exportAudioPerLine({
      cells: [withTake(timedLine("a", 1, 2), { ms: 1000 })], settings: undefined, projectId: "p1", langCode: "ar", timing: "source",
      tracks: [MAIN], format: "wav", fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const wav = await readWav(new Blob([(await zip.file("ar_L0001_NO_CHARACTER.wav")!.async("uint8array")) as BlobPart]))
    expect(wav.chunks).toEqual(["fmt ", "bext", "data"])
  })
})

describe("the Clips writer says what each file is, for a studio's session file", () => {
  it("path, track, place, length, rate and channels, line and character, one record per file", async () => {
    const tracks = [MAIN, { id: "trk-v2", slot: "trk-v2", name: "Voices 2", layer: false }]
    const cells = [
      withTake(timedLine("a", 10, 12, { context: "JHN 6:5" }), { ms: 1500, offsetMs: 250, label: "Take 3" }),
      withTake(timedLine("b", 20, 22), { ms: 1000, slot: "trk-v2" }),
    ]
    const list = buildAsHeardList({ cells, timing: "source", tracks, characterOf: (c) => ({ key: c.id, name: c.id === "a" ? "JESUS" : "PETER" }) })
    const audio = fakeAudio({ [rec("a")]: { sec: 1.5, level: 0.1 }, [rec("b", "trk-v2")]: { sec: 1, level: 0.2 } })
    const out = await writeClips(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks, as: "encoded", format: "wav-24-44k-stereo" })
    expect(out.files).toEqual([
      {
        path: "Target_audio/L0001_JHN_6_5_JESUS.wav", trackId: "target-audio", trackName: "Target audio",
        startSec: 10.25, timelineStartSec: 10.25, stamped: true, lengthSec: 1.5, sampleRate: 44100, channels: 2,
        lineNumber: 1, lineId: "a", reference: "JHN 6:5", piece: null, character: "JESUS", take: "Take 3", copied: false,
        // AQU-2502 (review finding 2, Nov 9): the lines whose sound is in it.
        lines: [{ lineNumber: 1, character: "JESUS", reference: "JHN 6:5", piece: null }],
      },
      {
        path: "Voices_2/L0002_PETER.wav", trackId: "trk-v2", trackName: "Voices 2",
        startSec: 20, timelineStartSec: 20, stamped: true, lengthSec: 1, sampleRate: 44100, channels: 2,
        lineNumber: 2, lineId: "b", reference: null, piece: null, character: "PETER", take: rec("b", "trk-v2"), copied: false,
        lines: [{ lineNumber: 2, character: "PETER", reference: null, piece: null }],
      },
    ])
    expect(out.entries.map((e) => e.name)).toEqual(out.files!.map((f) => f.path))
  })
})

describe("finding 8: a take that fails to load is never replaced by another recording", () => {
  it("a recorded take with no stored length whose fetch fails leaves its line silent, not the generated voice", async () => {
    // The line's recorded take (length never stored) and an older generated voice.
    const line = withGeneratedVoice(withTake(timedLine("a", 0, 2), { ms: 2000, unmeasured: true }), 2000)
    const cells = [line, withTake(timedLine("b", 2, 3), { ms: 1000 })]
    const genId = Object.keys(line.attachments!).find((id) => id.endsWith("-gen.wav"))!
    const audio = fakeAudio({ [`${genId}`]: { sec: 2, level: 0.5 }, [rec("b")]: { sec: 1, level: 0.2 } })
    const exported = await exportAsHeard(
      { cells, timing: "source", tracks: [MAIN], io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode } },
      { shape: "mix", name: "m" },
    )
    const wav = await readWav(exported.entries[0].data)
    // Silence where the recorded take was; the next line as recorded.
    expect([wav.samples[0][48000], wav.samples[0][Math.round(2.5 * 48000)] / 32767]).toEqual([0, expect.closeTo(0.2, 3)])
    // The generated voice was never fetched to stand in for it.
    expect(audio.fetched).not.toContain(genId)
    expect(exported.skipped).toEqual([{ cellId: "a", audioId: rec("a"), reason: expect.stringContaining("no such recording") }])
    // …and the list names it, with no other take written in its place.
    expect(exported.rows.filter((r) => r.lineId === "a").map((r) => [r.file, r.take, r.note])).toEqual([["", rec("a"), "the recording could not be read"]])
  })
})

describe("finding 9: Stems per character never mix a second voice into the line's character's stem", () => {
  it("a take on an added voice track is a stem of its own, named for the character and the track; layers keep theirs", async () => {
    const VOICES2 = { id: "trk-voice2", slot: "trk-voice2", name: "Voices 2", layer: false }
    const MUSIC_TRACK = { id: "trk-music", slot: "trk-music", name: "Music", layer: true }
    const tracks = [MAIN, VOICES2, MUSIC_TRACK]
    const line = withTake(withTake(withTake(timedLine("a", 0, 2), { ms: 2000 }), { ms: 2000, slot: VOICES2.slot }), { ms: 2000, slot: MUSIC_TRACK.slot })
    const list = buildAsHeardList({ cells: [line], timing: "source", tracks, characterOf: () => ({ key: "n", name: "NARRATOR" }) })
    const audio = fakeAudio({ [rec("a")]: { sec: 2, level: 0.6 }, [rec("a", VOICES2.slot)]: { sec: 2, level: 0.7 }, [rec("a", MUSIC_TRACK.slot)]: { sec: 2, level: 0.05 } })
    const out = await writeStems(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks, by: "character" })
    expect(out.entries.map((e) => e.name)).toEqual(["NARRATOR.wav", "NARRATOR_Voices_2.wav", "Music.wav"])
    const level = async (i: number) => Number(((await readWav(out.entries[i].data)).samples[0][48000] / 32767).toFixed(2))
    // Each voice alone, as recorded: the studio can still separate them.
    expect([await level(0), await level(1), await level(2)]).toEqual([0.6, 0.7, 0.05])
    expect(out.rows.map((r) => [r.track, r.file])).toEqual([
      ["Target audio", "NARRATOR.wav"], ["Voices 2", "NARRATOR_Voices_2.wav"], ["Music", "Music.wav"],
    ])
  })
})

describe("finding 13: every name unpacks on Windows and macOS, in its own script", () => {
  const bytes = (s: string) => new TextEncoder().encode(s).byteLength

  it("a Windows device name gets a mark before it, with or without an extension, in any case", () => {
    expect(["CON", "Aux", "nul", "COM1", "lpt9", "COM¹"].map((n) => fileNamePart(n))).toEqual(["_CON", "_Aux", "_nul", "_COM1", "_lpt9", "_COM¹"])
    expect(["COM10", "Connie", "Auxiliary"].map((n) => fileNamePart(n))).toEqual(["COM10", "Connie", "Auxiliary"])
    const claim = uniqueEntryNames()
    expect([claim("Aux/L0001_PETER.wav"), claim("Con.wav"), claim("prn.tar.gz")]).toEqual(["_Aux/L0001_PETER.wav", "_Con.wav", "_prn.tar.gz"])
  })

  it("no trailing dots or spaces, no control or direction characters", () => {
    expect(fileNamePart("Peter. ")).toBe("Peter")
    expect(fileNamePart("⁨JHN 6:5⁩")).toBe("JHN_6_5")
    const claim = uniqueEntryNames()
    expect(claim("ep‮1_\u0007x. .wav")).toBe("ep_1__x.wav")
  })

  it("a long name in Hindi is cut by its UTF-8 bytes, on a letter boundary, with room under 255", () => {
    const longHindi = "यीशु मसीह ने कहा कि ".repeat(6)
    const part = fileNamePart(longHindi)
    expect(bytes(part)).toBeLessThanOrEqual(60)
    // Cut between letters, never between a letter and its vowel sign.
    const letters = (t: string) => Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t), (g) => g.segment)
    const whole = letters(longHindi.normalize("NFC").replace(/ /g, "_"))
    expect(letters(part)).toEqual(whole.slice(0, letters(part).length))
    const claim = uniqueEntryNames()
    const name = claim(`${fileNamePart(longHindi)}_hi_L0001_${fileNamePart(longHindi)}_${fileNamePart(longHindi)}_${"नाम".repeat(40)}.wav`)
    expect(bytes(name)).toBeLessThanOrEqual(200)
    expect(name.endsWith(".wav")).toBe(true)
    // …and a second with the same name is told apart within the limit.
    const again = claim(`${fileNamePart(longHindi)}_hi_L0001_${fileNamePart(longHindi)}_${fileNamePart(longHindi)}_${"नाम".repeat(40)}.wav`)
    expect(again).not.toBe(name)
    expect(bytes(again)).toBeLessThanOrEqual(200)
  })

  it("names that differ only by case or by how an accent is encoded are made distinct", () => {
    const claim = uniqueEntryNames()
    const composed = "José.wav"
    const decomposed = "José.wav"
    expect([claim(composed), claim(decomposed), claim("JOSÉ.wav")]).toEqual(["José.wav", "José_2.wav", "JOSÉ_3.wav"])
  })

  it("every entry of the zip is flagged as UTF-8", async () => {
    const zip = await zipStore([{ name: "موسى/L0001_موسى.wav", data: new Blob([new Uint8Array(4)]) }])
    const view = new DataView(await zip.arrayBuffer())
    expect(view.getUint16(6, true) & 0x0800).toBe(0x0800)
  })
})

describe("a film episode runs the film's whole length", () => {
  it("following its source, its Mix lasts the film, not to its last line", async () => {
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 } })
    const result = await exportAudioByChapter({
      cells: [withTake(timedLine("a", 10, 11), { ms: 1000 })], timing: "source", tracks: [MAIN], projectId: "p1",
      fetchBytes: audio.fetchBytes, decode: audio.decode, clockLengthSec: 30,
    })
    expect((await readWav(result.blob)).samples[0].length).toBe(30 * 48000)
  })
})

describe("finding 3: Stems per character hold only the recordings about to be decoded", () => {
  it("40 lines alternating between two characters: the first stem never piles up the second's recordings", async () => {
    const cells: CellData[] = Array.from({ length: 40 }, (_, i) => withTake(timedLine(`l${i}`, i * 2, i * 2 + 2), { ms: 1000 }))
    const recordings = Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 0.1 }]))
    const characterOf = (cell: CellData) => (Number(cell.id.slice(1)) % 2 === 0 ? { key: "A", name: "A" } : { key: "B", name: "B" })
    const args: AsHeardArgs = { cells, timing: "source", tracks: [MAIN], characterOf }
    const list = buildAsHeardList(args)
    const stored = storedAudio(recordings, 100_000)
    const out = await writeStems(list, { io: stored.io, tracks: [MAIN], by: "character" })
    expect(out.entries.map((e) => e.name)).toEqual(["A.wav", "B.wav"])
    // A recording is fetched shortly before it is decoded: a few ahead at
    // most, never the other stem's twenty.
    expect(stored.peakWaiting()).toBeLessThanOrEqual(5)
    // The stored bytes the run held at once, counted beside the decoded audio.
    expect(out.peakStoredBytes).toBeLessThanOrEqual(5 * 100_000)
    expect(stored.audio.decoded).toHaveLength(40)
  })
})
