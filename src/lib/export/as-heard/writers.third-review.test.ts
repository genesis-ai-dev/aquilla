// AQU-2488 (third review, Nov 10): the writers' findings of the third review
// ("exports-third-findings.md"), each as the scenario the reviewer gave. Audio
// is faked as in write.test.ts: each recording is a known length at a known
// level.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { MAX_ENTRY_PART_BYTES, cutMiddle } from "@/lib/export/safe-names"
import { quantisePcm16 } from "@/lib/audio/wav-encode"
import { MAIN, MUSIC, bookLine, fakeAudio, sectionLine, takeId, timedLine, withTake } from "./test-lines"
import { turnedDownNote } from "./write"
import { encodeAudioFile, exportFormatOf, turnDownDb } from "./encode"
import { guardedLevel } from "./peak-guard"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)
const bytes = (s: string) => new TextEncoder().encode(s).byteLength

async function entryNames(blob: Blob): Promise<string[]> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  return Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()
}

/** One episode's two lines, each recorded. */
function episode(): { cells: CellData[]; audio: ReturnType<typeof fakeAudio> } {
  return {
    cells: [withTake(timedLine("a", 1, 2), { ms: 1000 }), withTake(timedLine("b", 3, 4), { ms: 1000 })],
    audio: fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 }, [rec("b")]: { sec: 1, level: 0.2 } }),
  }
}

async function byLine(fileBase: string, format: "original" | "wav"): Promise<string[]> {
  const { cells, audio } = episode()
  const result = await exportAudioPerLine({
    cells, settings: undefined, projectId: "p1", langCode: "ar", fileBase, timing: "source", tracks: [MAIN], format,
    fetchBytes: audio.fetchBytes, decode: audio.decode,
  })
  // Off, a take that plays whole is copied as it was saved (here a webm).
  return (await entryNames(result.blob)).filter((n) => /\.(wav|webm)$/.test(n)).map((n) => n.replace(/\.webm$/, ".wav"))
}

async function byCharacter(fileBase: string): Promise<string[]> {
  const { cells, audio } = episode()
  const result = await exportAudioByCharacter({
    cells, settings: undefined, projectId: "p1", langCode: "ar", fileBase, timing: "source", tracks: [MAIN],
    fetchBytes: audio.fetchBytes, decode: audio.decode,
  })
  return (await entryNames(result.blob)).filter((n) => n.endsWith(".wav"))
}

describe("finding 1: two episodes whose names share their first 60 bytes keep names of their own", () => {
  const PART_1 = "Living on the Edge with Chip Ingram - Keeping Your Head - Part 1"
  const PART_2 = "Living on the Edge with Chip Ingram - Keeping Your Head - Part 2"

  it("By line, with the WAV box off and on: every file names its own episode, whole", async () => {
    for (const format of ["original", "wav"] as const) {
      const one = await byLine(PART_1, format)
      const two = await byLine(PART_2, format)
      expect(one).toEqual([
        "Living_on_the_Edge_with_Chip_Ingram_-_Keeping_Your_Head_-_Part_1_ar_L0001_NO_CHARACTER.wav",
        "Living_on_the_Edge_with_Chip_Ingram_-_Keeping_Your_Head_-_Part_1_ar_L0002_NO_CHARACTER.wav",
      ])
      // Unpacked into one folder, nothing of one episode replaces the other's.
      expect(two.filter((n) => one.includes(n))).toEqual([])
    }
  })

  it("By character too", async () => {
    expect(await byCharacter(PART_1)).toEqual(["Living_on_the_Edge_with_Chip_Ingram_-_Keeping_Your_Head_-_Part_1_ar_NO_CHARACTER.wav"])
    expect(await byCharacter(PART_2)).toEqual(["Living_on_the_Edge_with_Chip_Ingram_-_Keeping_Your_Head_-_Part_2_ar_NO_CHARACTER.wav"])
  })

  it("a name too long for a disk is cut from its middle: its start and its end survive, a code follows, and nothing after it is cut", async () => {
    const series = `${"A very long series title that goes on and on ".repeat(6)}Session 3 of 12`
    const [name] = await byCharacter(series)
    expect(bytes(name)).toBeLessThanOrEqual(MAX_ENTRY_PART_BYTES)
    expect(name.startsWith("A_very_long_series_title")).toBe(true)
    expect(name).toMatch(/Session_3_of_12~[0-9a-f]{6}_ar_NO_CHARACTER\.wav$/)
    const lines = await byLine(series, "wav")
    expect(lines.map((n) => n.slice(n.indexOf("Session_3")).replace(/~[0-9a-f]{6}/, "~code"))).toEqual([
      "Session_3_of_12~code_ar_L0001_NO_CHARACTER.wav", "Session_3_of_12~code_ar_L0002_NO_CHARACTER.wav",
    ])
    for (const n of lines) expect(bytes(n)).toBeLessThanOrEqual(MAX_ENTRY_PART_BYTES)
  })

  // AQU-2488 (fourth review, Nov 10, finding 2): the cut is made once for the
  // export, and a code made from the whole title follows it.
  const HINDI = (part: string) => `${"यह एक बहुत लंबी कहानी है जो चलती रहती है ".repeat(3)}भाग ${part} ${"और फिर कहानी आगे बढ़ती है ".repeat(2)}अंत`
  const ENGLISH = (part: string) => `${"Living on the Edge with Chip Ingram - Keeping Your Head When Everything Around You Is Falling Apart - A Study ".repeat(1)}Session ${part} ${"of the Series on Hope in Hard Times ".repeat(2)}Part 12`
  for (const [script, title, a, b] of [["English", ENGLISH, "03", "04"], ["Hindi", HINDI, "एक", "दो"]] as const) {
    it(`two long ${script} titles that differ only where the cut falls keep names of their own, in every export kind`, async () => {
      for (const names of [
        (t: string) => byLine(t, "wav"), (t: string) => byLine(t, "original"), (t: string) => byCharacter(t),
      ]) {
        const one = await names(title(a))
        const two = await names(title(b))
        expect(two.filter((n) => one.includes(n))).toEqual([])
        for (const n of [...one, ...two]) {
          // Cut, and coded.
          expect(n).toMatch(/~[0-9a-f]{6}_ar_/)
          expect(bytes(n)).toBeLessThanOrEqual(MAX_ENTRY_PART_BYTES)
          expect(n.normalize("NFC")).toBe(n)
        }
      }
    })

    it(`a long ${script} title is cut the same way in every file of one export, whatever follows it`, async () => {
      const { cells, audio } = episode()
      const cast: Record<string, string> = { a: "A", b: "BARTHOLOMEW SON OF TALMAI" }
      const result = await exportAudioPerLine({
        cells, settings: undefined, resolveName: (cell) => cast[cell.id], projectId: "p1", langCode: "ar", fileBase: title(a), timing: "source",
        tracks: [MAIN], format: "wav", fetchBytes: audio.fetchBytes, decode: audio.decode,
      })
      const names = (await entryNames(result.blob)).filter((n) => n.endsWith(".wav"))
      expect(names).toHaveLength(2)
      expect(new Set(names.map((n) => n.slice(0, n.indexOf("_ar_")))).size).toBe(1)
    })
  }

  it("the cut is on letter boundaries in any script", () => {
    const hindi = "यीशु मसीह ने कहा कि ".repeat(10).trim()
    const cut = cutMiddle(hindi, 80)
    expect(bytes(cut)).toBeLessThanOrEqual(80)
    const letters = (t: string) => Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t), (g) => g.segment)
    const whole = letters(hindi)
    const [start, end] = cut.split("_")
    expect(letters(start)).toEqual(whole.slice(0, letters(start).length))
    expect(letters(end)).toEqual(whole.slice(whole.length - letters(end).length))
  })
})

describe("finding 6: names keep their script and are safe to unpack, and every reason is true", () => {
  const unzipped = async (blob: Blob) => {
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const table = async (name: string) => {
      const file = zip.file(name)
      if (!file) return null
      const [header, ...rows] = (await file.async("string")).trim().split("\n")
      const cols = header.split(",")
      return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v])))
    }
    return { names: Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort(), table }
  }

  // AQU-2488 (fourth review, Nov 10, finding 8): short, and true in either timing.
  it("(c) a line with no time is said to have no time, in either timing", async () => {
    const { startTime: _s, endTime: _e, ...noTimes } = withTake(timedLine("b", 0, 0), { ms: 1000 })
    const cells = [withTake(timedLine("a", 1, 2), { ms: 1000 }), noTimes as CellData]
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 }, [rec("b")]: { sec: 1, level: 0.1 } })
    for (const [timing, reason] of [
      ["recordings", "the line has no time"],
      ["source", "the line has no time"],
    ] as const) {
      const result = await exportAudioPerLine({
        cells, settings: undefined, projectId: "p1", langCode: "ar", timing, tracks: [MAIN], format: "wav",
        fetchBytes: audio.fetchBytes, decode: audio.decode,
      })
      expect(result.untimed).toBe(1)
      const left = await (await unzipped(result.blob)).table("not-exported.csv")
      expect(left!.map((r) => [r.cell_id, r.reason])).toEqual([["b", reason]])
    }
  })

  // AQU-2488 (Sam, Nov 10): one naming rule, the WAV box ticked or not.
  it("a folder named like a Windows device, a name ending in a dot, and one that would leave the zip's folder are made safe", async () => {
    const tracks = [{ ...MAIN, name: "Aux" }, { id: "trk-v2", slot: "trk-v2", name: "Voices. 2.", layer: false }, { id: "trk-up", slot: "trk-up", name: "..", layer: false }]
    const cells = [withTake(withTake(withTake(timedLine("a", 1, 2), { ms: 1000 }), { ms: 1000, slot: "trk-v2" }), { ms: 1000, slot: "trk-up" })]
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 }, [rec("a", "trk-v2")]: { sec: 1, level: 0.2 }, [rec("a", "trk-up")]: { sec: 1, level: 0.3 } })
    for (const format of ["wav", "original"] as const) {
      const result = await exportAudioPerLine({
        cells, settings: undefined, projectId: "p1", langCode: "ar", fileBase: "Ep. 3.", timing: "source", tracks, format,
        fetchBytes: audio.fetchBytes, decode: audio.decode,
      })
      expect((await unzipped(result.blob)).names.filter((n) => /\.(wav|webm)$/.test(n)).map((n) => n.replace(/\.webm$/, ".wav"))).toEqual([
        "Voices._2/Ep._3_ar_L0001_NO_CHARACTER.wav",
        "_Aux/Ep._3_ar_L0001_NO_CHARACTER.wav",
        "track/Ep._3_ar_L0001_NO_CHARACTER.wav",
      ])
    }
  })

  it("an Arabic project's files and folders are named in Arabic, the WAV box ticked or not", async () => {
    const tracks = [{ ...MAIN, name: "عربي" }, { id: "trk-2", slot: "trk-2", name: "صوت ٢", layer: false }]
    const cells = [
      withTake(withTake(timedLine("a", 1, 2), { ms: 1000 }), { ms: 1000, slot: "trk-2" }),
      withTake(timedLine("b", 3, 4), { ms: 1000 }),
    ]
    const cast: Record<string, string> = { a: "موسى", b: "هارون" }
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 }, [rec("a", "trk-2")]: { sec: 1, level: 0.2 }, [rec("b")]: { sec: 1, level: 0.3 } })
    for (const format of ["wav", "original"] as const) {
      const result = await exportAudioPerLine({
        cells, settings: undefined, resolveName: (cell) => cast[cell.id], projectId: "p1", langCode: "ar", fileBase: "متى ٥", timing: "source", tracks, format,
        fetchBytes: audio.fetchBytes, decode: audio.decode,
      })
      expect((await unzipped(result.blob)).names.filter((n) => /\.(wav|webm)$/.test(n)).map((n) => n.replace(/\.webm$/, ".wav"))).toEqual([
        "صوت_٢/متى_٥_ar_L0001_موسى.wav",
        "عربي/متى_٥_ar_L0001_موسى.wav",
        "عربي/متى_٥_ar_L0002_هارون.wav",
      ])
    }
  })

  it("(c) a line with a time, in a file of a recording's sections that follows its recordings, is said not to be a section", async () => {
    const cells = [
      withTake(sectionLine("m1", 0, 2), { ms: 1000 }),
      withTake(sectionLine("m2", 2, 4), { ms: 1000 }),
      withTake(timedLine("t", 1, 2), { ms: 1000 }),
    ]
    const audio = fakeAudio({ [rec("m1")]: { sec: 1, level: 0.1 }, [rec("m2")]: { sec: 1, level: 0.1 }, [rec("t")]: { sec: 1, level: 0.1 } })
    const result = await exportAudioPerLine({
      cells, settings: undefined, projectId: "p1", langCode: "ar", timing: "recordings", tracks: [MAIN], format: "wav",
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await unzipped(result.blob)
    expect((await zip.table("manifest.csv"))!.map((r) => r.cell_id)).toEqual(["m1", "m2"])
    expect((await zip.table("not-exported.csv"))!.map((r) => [r.cell_id, r.reason])).toEqual([["t", "the line is not a section of this file's recording"]])
  })

  it("(c) a file with no times whose take nobody measured: the take is measured first, so every line is exported and none is left out", async () => {
    const cells = [withTake(bookLine("a"), { ms: 1000 }), withTake(bookLine("b"), { ms: 1000, unmeasured: true })]
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 }, [rec("b")]: { sec: 1.5, level: 0.1 } })
    const result = await exportAudioPerLine({
      cells, settings: undefined, projectId: "p1", langCode: "ar", timing: "recordings", tracks: [MAIN], format: "wav",
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await unzipped(result.blob)
    expect((await zip.table("manifest.csv"))!.map((r) => [r.cell_id, r.end_seconds])).toEqual([["a", "1"], ["b", "2.5"]])
    expect(zip.names).not.toContain("not-exported.csv")
  })

  it("(d) a line voiced together with another says in shared-lines.csv that it has no file of its own", async () => {
    const shared = { type: "audio", url: "frontier-audio://shared-take.webm", slot: "recording", role: "dub", durationMs: 2000 }
    const cells = [
      { ...timedLine("a", 1, 2), selectedAudioId: "shared-take", attachments: { "shared-take": shared } },
      { ...timedLine("b", 2, 3), selectedAudioId: "shared-take", attachments: { "shared-take": shared } },
    ] as unknown as CellData[]
    const audio = fakeAudio({ "shared-take.webm": { sec: 2, level: 0.1 } })
    const result = await exportAudioPerLine({
      cells, settings: undefined, projectId: "p1", langCode: "ar", timing: "source", tracks: [MAIN], format: "wav",
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await unzipped(result.blob)
    expect(zip.names).toEqual(["ar_L0001_NO_CHARACTER.wav", "manifest.csv", "shared-lines.csv"])
    expect((await zip.table("shared-lines.csv"))!.map((r) => r.note)).toEqual([
      "recorded together with line 1: its sound is in this file and it has no file of its own",
    ])
  })
})

/** A 16-bit mono WAV's samples, as stored. */
async function pcm16(bytes: Uint8Array): Promise<Int16Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 12
  while (at + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(...bytes.subarray(at, at + 4))
    const size = view.getUint32(at + 4, true)
    if (id === "data") return new Int16Array(bytes.slice(at + 8, at + 8 + size).buffer)
    at += 8 + size + (size % 2)
  }
  throw new Error("no data chunk")
}

describe("Sam, Nov 10: a file of one voice that would pass full scale is turned down whole, by one amount its rows state", () => {
  const RATE = 48_000

  it("the amount is in dB, rounded up to a tenth; the note says it", () => {
    expect(turnDownDb(1)).toBe(0)
    expect(turnDownDb(0.5)).toBe(0)
    expect(turnDownDb(1.0000001)).toBe(0.1)
    // 1.25 is 1.94 dB over: 2.0, and the loudest sample lands just under full scale.
    expect(turnDownDb(1.25)).toBe(2)
    expect(1.25 * 10 ** (-2 / 20)).toBeLessThanOrEqual(1)
    expect(1.25 * 10 ** (-2 / 20)).toBeGreaterThan(10 ** (-0.1 / 20))
    expect(turnedDownNote(1.2)).toBe("turned down 1.2 dB to fit")
  })

  it("a narrator at 0.95 for 10 s, overlapped twice by a short line: the whole stem by one amount, so adding it back gives the recordings", async () => {
    const cells = [
      withTake(timedLine("a", 0, 10), { ms: 10_000 }),
      withTake(timedLine("b", 2, 2.05), { ms: 50 }),
      withTake(timedLine("c", 7, 7.05), { ms: 50 }),
    ]
    const audio = fakeAudio({ [rec("a")]: { sec: 10, level: 0.95 }, [rec("b")]: { sec: 0.05, level: 0.3 }, [rec("c")]: { sec: 0.05, level: 0.3 } })
    const result = await exportAudioByCharacter({
      cells, settings: undefined, projectId: "p1", langCode: "en", fileBase: "ep", timing: "source", tracks: [MAIN],
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const stem = await pcm16(await zip.file("ep_en_NO_CHARACTER.wav")!.async("uint8array"))
    const down = 10 ** (-2 / 20)
    // One amount everywhere: the narrator alone, and where the short line is over it.
    const alone = quantisePcm16(Math.fround(Math.fround(0.95) * down))
    for (const sec of [0, 1, 5, 6.5, 9.5, 9.999]) expect(stem[Math.round(sec * RATE)]).toBe(alone)
    expect(stem[Math.round(2.02 * RATE)]).toBe(quantisePcm16(Math.fround(Math.fround(Math.fround(0.95) + Math.fround(0.3)) * down)))
    // Adding the 2.0 dB back gives the recording, to the 16-bit step.
    expect(Math.abs((stem[RATE] / 32767) * 10 ** (2 / 20) - 0.95)).toBeLessThan(2 / 32767)
    const rows = (await zip.file("manifest.csv")!.async("string")).trim().split("\n").slice(1)
    expect(rows).toHaveLength(3)
    for (const row of rows) expect(row.endsWith(",turned down 2.0 dB to fit")).toBe(true)
  })

  it("a stem whose loudest sample is exactly full scale is written as it is, and says nothing", async () => {
    const cells = [withTake(timedLine("a", 0, 1), { ms: 1000 })]
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 1 } })
    const result = await exportAudioByCharacter({
      cells, settings: undefined, projectId: "p1", langCode: "en", fileBase: "ep", timing: "source", tracks: [MAIN],
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect([...new Set(await pcm16(await zip.file("ep_en_NO_CHARACTER.wav")!.async("uint8array")))]).toEqual([32767])
    expect(await zip.file("manifest.csv")!.async("string")).not.toMatch(/turned down/)
  })

  it("a one-voice chapter file is turned down the same way; a Mix of two voices is still guarded as Play is", async () => {
    const cells = [
      withTake(bookLine("v1", { context: "GEN 1:1", group: "GEN 1:1" }), { ms: 1000, gainDb: 6 }),
      withTake(withTake(bookLine("v2", { context: "GEN 2:1", group: "GEN 2:1" }), { ms: 1000, gainDb: 6 }), { ms: 1000, slot: MUSIC.slot }),
    ]
    const audio = fakeAudio({ [rec("v1")]: { sec: 1, level: 0.6 }, [rec("v2")]: { sec: 1, level: 0.6 }, [rec("v2", MUSIC.slot)]: { sec: 1, level: 0.1 } })
    const result = await exportAudioByChapter({ cells, timing: "recordings", tracks: [MAIN, MUSIC], projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    // 0.6 raised 6 dB is 1.197, 1.57 dB over: 1.6 dB down, every sample alike.
    const one = await pcm16(await zip.file("GEN_1.wav")!.async("uint8array"))
    expect([...new Set(one)]).toEqual([quantisePcm16(Math.fround(Math.fround(Math.fround(0.6) * 10 ** (6 / 20)) * 10 ** (-1.6 / 20)))])
    // Two voices: through Play's guard, held under full scale, no note.
    const two = await pcm16(await zip.file("GEN_2.wav")!.async("uint8array"))
    expect(two[RATE / 2] / 32767).toBeCloseTo(guardedLevel(Math.fround(Math.fround(0.6) * 10 ** (6 / 20)) + Math.fround(0.1)), 3)
    const rows = (await zip.file("manifest.csv")!.async("string")).trim().split("\n").slice(1)
    expect(rows.filter((r) => r.startsWith("GEN_1.wav")).every((r) => r.endsWith(",turned down 1.6 dB to fit"))).toBe(true)
    expect(rows.filter((r) => r.startsWith("GEN_2.wav")).some((r) => /turned down/.test(r))).toBe(false)
  })
})

describe("finding 7 (and fourth review, finding 6): one damaged sample costs that one sample, in every file kind", () => {
  const RATE = 48_000
  const tone = () => Float32Array.from({ length: RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / RATE))

  /** The tone through the guard and the format module, in pieces. */
  async function encoded(samples: Float32Array, level: "guard" | "fit"): Promise<{ bytes: Uint8Array; silenced: number }> {
    let silenced = 0
    const blob = await encodeAudioFile({ format: exportFormatOf(undefined), level, onSilenced: (n) => (silenced += n) }, async (write) => {
      for (let at = 0; at < samples.length; at += 4096) await write(samples.slice(at, at + 4096))
    })
    return { bytes: new Uint8Array(await blob.arrayBuffer()), silenced }
  }

  // AQU-2488 (Sam, Nov 10; fourth review, finding 6): a huge finite number is
  // damage too, past 16 times full scale (+24 dBFS). In a file of one voice
  // it does not decide how far the file is turned down: the tone fits.
  const kinds = { guard: "Mix (always guarded)", fit: "file of one voice (turned down only if it would pass full scale)" } as const
  for (const limit of ["guard", "fit"] as const) {
    for (const bad of [Infinity, -Infinity, NaN, 3.4e38, 1e6, 50, -17]) {
      it(`${String(bad)} in a ${kinds[limit]}: silenced, counted, and nothing around it touched`, async () => {
        const damaged = tone()
        damaged[RATE / 2] = bad
        const clean = tone()
        clean[RATE / 2] = 0
        const got = await encoded(damaged, limit)
        const want = await encoded(clean, limit)
        expect(got.silenced).toBe(1)
        expect(want.silenced).toBe(0)
        // Byte for byte the tone with that one sample silent: no duck before
        // it, none after it.
        expect(got.bytes.length).toBe(want.bytes.length)
        expect(got.bytes.every((v, i) => v === want.bytes[i])).toBe(true)
      })
    }
  }
})
