// AQU-2488 (third review, Nov 10): the writers' findings of the third review
// ("exports-third-findings.md"), each as the scenario the reviewer gave. Audio
// is faked as in write.test.ts: each recording is a known length at a known
// level.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { MAX_ENTRY_PART_BYTES, cutMiddle } from "@/lib/export/safe-names"
import { MAIN, fakeAudio, takeId, timedLine, withTake } from "./test-lines"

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

  it("a name too long for a disk is cut from its middle: its start and its end survive, and nothing after it is cut", async () => {
    const series = `${"A very long series title that goes on and on ".repeat(6)}Session 3 of 12`
    const [name] = await byCharacter(series)
    expect(bytes(name)).toBeLessThanOrEqual(MAX_ENTRY_PART_BYTES)
    expect(name.startsWith("A_very_long_series_title")).toBe(true)
    expect(name.endsWith("Session_3_of_12_ar_NO_CHARACTER.wav")).toBe(true)
    const lines = await byLine(series, "wav")
    expect(lines.map((n) => n.slice(n.indexOf("Session_3")))).toEqual(["Session_3_of_12_ar_L0001_NO_CHARACTER.wav", "Session_3_of_12_ar_L0002_NO_CHARACTER.wav"])
    for (const n of lines) expect(bytes(n)).toBeLessThanOrEqual(MAX_ENTRY_PART_BYTES)
  })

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
