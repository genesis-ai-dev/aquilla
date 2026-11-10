// AQU-2488: the Nov 9 review's export findings, each as the scenario the
// reviewer gave, run through the export a person presses. Every one of these
// failed before today's exports were moved onto the list of what plays when.
//
//   dev-io 2   By character talks over itself on a file that follows its recordings
//   dev-io 3   By character and the organization's export drop every piece of a cut take but the first
//   dev-io 4   a chapter uploaded as one recording comes out once per verse
//   dev-io 14  By chapter keeps every decoded take in memory
//   dev-io 18  the stitched file drops dragged pauses and skips an unrecorded line
//   dev-io 19  By line writes each piece of a cut MP3 as the whole recording, all at one time
//   overlap 6  an overlap heard following the recordings is not in the export of a file with times
//
// (dev-io 7, exporting from the Text view, is export-cells.test.ts.)

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { assembleAudioEntries } from "@/lib/export/audio-assembly"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { MAIN, bookLine, fakeAudio, takeId, timedLine, wavSamples, withCutTake, withTake, type FakeRecording } from "./test-lines"

const rec = (cellId: string, tag?: string) => takeId(cellId, undefined, tag)

function io(recordings: Record<string, FakeRecording>) {
  const audio = fakeAudio(recordings)
  return { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode, audio }
}

async function unzip(blob: Blob): Promise<Map<string, Blob>> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const out = new Map<string, Blob>()
  for (const name of Object.keys(zip.files)) {
    if (!zip.files[name].dir) out.set(name, new Blob([await zip.files[name].async("uint8array") as BlobPart]))
  }
  return out
}

const levels = async (blob: Blob, seconds: number[]) => {
  const wav = await wavSamples(blob)
  return seconds.map((s) => Number(wav.at(s).toFixed(2)))
}

// The review's four lines: a sermon file with times and no film, set to
// Follows recordings. A is 0–2 s with a 3 s take. B is 2–4 s with a 3 s take
// placed half a second in. C is unrecorded. D is 6–8 s with a 1 s take.
const sermon = (): CellData[] => [
  withTake(timedLine("A", 0, 2), { ms: 3000 }),
  withTake(timedLine("B", 2, 4), { ms: 3000, offsetMs: 500 }),
  timedLine("C", 4, 6),
  withTake(timedLine("D", 6, 8), { ms: 1000 }),
]
const sermonAudio = { [rec("A")]: { sec: 3, level: 0.1 }, [rec("B")]: { sec: 3, level: 0.2 }, [rec("D")]: { sec: 1, level: 0.4 } }

describe("dev-io 2: By character on a file that follows its recordings", () => {
  // AQU-2488 (review finding 9, Nov 9): with the options the By character
  // button really passes (ExportDialog: the cells, the file's timing and
  // tracks, the approval choice, the cast names, the file's name, progress —
  // and no "keep lines with nothing to play"), so the stem is what a person
  // gets: the unrecorded C closed up, as Play with "Skip lines with nothing
  // to play" on (the default).
  it("lays the takes where Play plays them: A at 0–3, B at 3.5–6.5, D at 6.5, nothing talking over anything", async () => {
    const result = await exportAudioByCharacter({
      cells: sermon(), timing: "recordings", tracks: [MAIN],
      onlyApproved: false, approvalsNeeded: 1,
      resolveName: () => null, settings: undefined, langCode: "ar", fileBase: "sermon",
      onProgress: () => {},
      ...io(sermonAudio),
    })
    const files = await unzip(result.blob)
    const stem = files.get("sermon_ar_NO_CHARACTER.wav")!
    expect((await wavSamples(stem)).seconds).toBeCloseTo(7.5, 4)
    // 2.75 s: only A (it used to be A and B together). 3.25 s: the pause. 7 s: D.
    expect(await levels(stem, [1, 2.75, 3.25, 5, 7])).toEqual([0.1, 0.1, 0, 0.2, 0.4])
  })

  it("…and with the \"keep as silence\" option (no button passes it yet), C keeps its time: 9.5 s", async () => {
    const result = await exportAudioByCharacter({
      cells: sermon(), settings: undefined, langCode: "ar", timing: "recordings", tracks: [MAIN], keepSilentLines: true, ...io(sermonAudio),
    })
    const stem = (await unzip(result.blob)).get("ar_NO_CHARACTER.wav")!
    expect((await wavSamples(stem)).seconds).toBeCloseTo(9.5, 4)
    expect(await levels(stem, [1, 2.75, 3.25, 5, 7.5, 9])).toEqual([0.1, 0.1, 0, 0.2, 0, 0.4])
  })
})

describe("dev-io 3: every piece of a cut take", () => {
  // A dubbing episode: a 4 s take cut into 0–1.5 s and 2–4 s.
  const episode = (): CellData[] => [
    withCutTake(timedLine("a", 10, 14), 4000, [{ trimStartMs: 0, trimEndMs: 1500 }, { trimStartMs: 2000, trimEndMs: 4000 }]),
  ]
  const audio = { [rec("a", "p1")]: { sec: 4, level: [0.1, 0.2, 0.3, 0.4] } }

  it("By character holds both pieces, each at its place", async () => {
    const result = await exportAudioByCharacter({ cells: episode(), settings: undefined, langCode: "sw", timing: "source", tracks: [MAIN], ...io(audio) })
    const stem = (await unzip(result.blob)).get("sw_NO_CHARACTER.wav")!
    // 10–11.5 s the first piece, silence where the cut left a gap, 12–14 s the second.
    expect(await levels(stem, [10.5, 11.25, 11.75, 12.5, 13.5])).toEqual([0.1, 0.2, 0, 0.3, 0.4])
  })

  it("the organization's export holds both pieces in one file, and writes each as its own clip", async () => {
    const one = await assembleAudioEntries({ cells: episode(), settings: undefined, fileSlug: "ep1", langCode: "sw", mode: "file-clip", timing: "source", ...io(audio) })
    const joined = one.entries.find((e) => e.name.endsWith(".wav"))!.data
    expect((await wavSamples(joined)).seconds).toBeCloseTo(14, 4)
    // AQU-2488 (review finding 9, Nov 9): the length alone would hold with the
    // second piece missing (a whole file lasts to its last line's end). Both
    // pieces sound, each at its place, with the cut's gap silent between.
    expect(await levels(joined, [10.5, 11.25, 11.75, 12.5, 13.5])).toEqual([0.1, 0.2, 0, 0.3, 0.4])
    const clips = await assembleAudioEntries({ cells: episode(), settings: undefined, fileSlug: "ep1", langCode: "sw", mode: "separate-clips", timing: "source", ...io(audio) })
    const wavs = clips.entries.filter((e) => e.name.endsWith(".wav"))
    expect(wavs).toHaveLength(2)
    expect((await wavSamples(wavs[1].data)).seconds).toBeCloseTo(2, 4)
  })
})

describe("dev-io 4: a chapter uploaded as one recording", () => {
  it("is written once, not once per verse", async () => {
    const url = "frontier-audio://audio-range-1700000000-gen3.mp3"
    const cells = ["GEN 3:1", "GEN 3:2", "GEN 3:3"].map((ref, i) => withTake(bookLine(`v${i + 1}`, { context: ref, group: ref }), { ms: 9000, url }))
    const result = await exportAudioByChapter({ cells, timing: "recordings", tracks: [MAIN], ...io({ "audio-range-1700000000-gen3.mp3": { sec: 9, level: 0.3 } }) })
    expect(result.extension).toBe("wav")
    // Nine seconds, not twenty-seven.
    expect((await wavSamples(result.blob)).seconds).toBeCloseTo(9, 4)
  })
})

describe("dev-io 14: a long book by chapter", () => {
  // AQU-2488 (review finding 9, Nov 9): this counts DECODED audio only, in the
  // writer's own accounting (`peakPcmBytes`). It is not the tab's memory: the
  // stored bytes of recordings fetched ahead are not in it.
  it("lets each decoded take go once it is written (counting decoded audio only, not the tab's memory)", async () => {
    const cells = Array.from({ length: 60 }, (_, i) => withTake(bookLine(`v${i}`, { context: `GEN 1:${i + 1}`, group: `GEN 1:${i + 1}` }), { ms: 10_000 }))
    const recordings = Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 10, level: 0.2 }]))
    const result = await exportAudioByChapter({ cells, timing: "recordings", tracks: [MAIN], ...io(recordings) })
    expect((await wavSamples(result.blob)).seconds).toBeCloseTo(600, 3)
    // One take's decoded audio (10 s of 48 kHz floats) and its 16-bit copy —
    // not the ten minutes' 115 MB the old stitch held to the end.
    expect(result.peakPcmBytes).toBeLessThanOrEqual(10 * 48000 * 4 * 1.5)
  })
})

describe("dev-io 18: the stitched file of a file with times that follows its recordings", () => {
  it("keeps the dragged pause; an unrecorded line closes up, or is silence when asked", async () => {
    const closed = await exportAudioByChapter({ cells: sermon(), timing: "recordings", tracks: [MAIN], ...io(sermonAudio) })
    // A 0–3, the half-second pause, B 3.5–6.5, D 6.5–7.5.
    expect((await wavSamples(closed.blob)).seconds).toBeCloseTo(7.5, 4)
    expect(await levels(closed.blob, [1, 3.25, 5, 7])).toEqual([0.1, 0, 0.2, 0.4])
    const kept = await exportAudioByChapter({ cells: sermon(), timing: "recordings", tracks: [MAIN], keepSilentLines: true, ...io(sermonAudio) })
    // What Play plays with nothing skipped: 9.5 s.
    expect((await wavSamples(kept.blob)).seconds).toBeCloseTo(9.5, 4)
    expect(await levels(kept.blob, [7.5, 9])).toEqual([0, 0.4])
  })
})

describe("dev-io 19: By line with original files, an MP3 take cut in three", () => {
  it("writes each piece as its own part of the recording, and the list says where each sits", async () => {
    const url = "frontier-audio://audio-a-1700000000-up.mp3"
    const cut = withCutTake(timedLine("a", 20, 26), 6000, [
      { trimStartMs: 0, trimEndMs: 2000 }, { trimStartMs: 2000, trimEndMs: 4000 }, { trimStartMs: 4000, trimEndMs: 6000 },
    ])
    // The pieces of an uploaded MP3 share its stored file.
    const cells = [{ ...cut, attachments: Object.fromEntries(Object.entries(cut.attachments!).map(([id, a]) => [id, { ...a, url }])) } as CellData]
    const result = await exportAudioPerLine({
      cells, settings: undefined, langCode: "ar", timing: "source", tracks: [MAIN], format: "original",
      ...io({ "audio-a-1700000000-up.mp3": { sec: 6, level: [0.1, 0.1, 0.3, 0.3, 0.5, 0.5] } }),
    })
    const files = await unzip(result.blob)
    const names = [...files.keys()].filter((n) => n !== "manifest.csv").sort()
    expect(names).toEqual(["ar_L0001p1_NO_CHARACTER.wav", "ar_L0001p2_NO_CHARACTER.wav", "ar_L0001p3_NO_CHARACTER.wav"])
    for (const [i, name] of names.entries()) {
      const wav = await wavSamples(files.get(name)!)
      expect(wav.seconds).toBeCloseTo(2, 4)
      expect(Number(wav.at(1).toFixed(2))).toBe([0.1, 0.3, 0.5][i])
    }
    const table = (await files.get("manifest.csv")!.text()).trim().split("\n").map((r) => r.split(","))
    // Read by column name: the manifest keeps the vendor's column order and adds its own columns after it.
    const col = (name: string) => table[0].indexOf(name)
    // start_seconds and end_seconds: each piece its own.
    expect(table.slice(1).map((r) => [r[col("piece")], r[col("start_seconds")], r[col("end_seconds")]]))
      .toEqual([["1", "20", "22"], ["2", "22", "24"], ["3", "24", "26"]])
  })
})

describe("overlap 6: an overlap on a file with times that follows its recordings", () => {
  it("is in the stitched export, mixed, as Play plays it", async () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 3000 }),
      // Dragged 0.8 s over the end of the take before it.
      withTake(timedLine("b", 2, 4), { ms: 2000, recordingsOffsetMs: -800 }),
    ]
    const result = await exportAudioByChapter({ cells, timing: "recordings", tracks: [MAIN], ...io({ [rec("a")]: { sec: 3, level: 0.2 }, [rec("b")]: { sec: 2, level: 0.3 } }) })
    // a 0–3, b 2.2–4.2: 4.2 s, not 5 s end to end.
    expect((await wavSamples(result.blob)).seconds).toBeCloseTo(4.2, 4)
    expect(await levels(result.blob, [1, 2.6, 3.5])).toEqual([0.2, 0.5, 0.3])
  })
})
