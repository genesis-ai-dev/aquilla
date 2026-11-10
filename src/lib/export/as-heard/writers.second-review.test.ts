// AQU-2488 (second review, Nov 9): the writers' findings of the second
// review ("exports-writers-fixes-findings.md"), each as the scenario the
// reviewer gave, entered at the export a person runs (a Mix, a chapter file,
// a Clip), never at a part of it on its own. Audio is faked as in
// write.test.ts: each recording is a known length at a known level.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { guardedLevel } from "./peak-guard"
import { buildAsHeardList } from "./list"
import { MAIN, MUSIC, bookLine, fakeAudio, takeId, timedLine, withTake } from "./test-lines"
import { writeClips, writeMix } from "./write"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)
const RATE = 48_000

/** A 16-bit mono WAV's samples, as stored (−32768 … 32767). */
async function pcm16(blob: Blob): Promise<Int16Array> {
  const buf = await blob.arrayBuffer()
  const view = new DataView(buf)
  let at = 12
  while (at + 8 <= buf.byteLength) {
    const id = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))
    const size = view.getUint32(at + 4, true)
    if (id === "data") return new Int16Array(buf.slice(at + 8, at + 8 + size))
    at += 8 + size + (size % 2)
  }
  throw new Error("no data chunk")
}

const loudest = (samples: Int16Array) => samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
/** What the guard holds a steady level to, as a 16-bit sample (rounded up). */
const heldTo = (level: number) => Math.ceil(guardedLevel(level) * 32767) + 1

describe("finding 4: a file loud from its very first sample is limited from that sample, not clipped", () => {
  it("a Mix whose two takes start together at 0:00, summing to 1.5", async () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 2000 }),
      withTake(timedLine("b", 0, 2), { ms: 2000 }),
      withTake(timedLine("c", 3, 4), { ms: 1000 }),
    ]
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("a")]: { sec: 2, level: 0.75 }, [rec("b")]: { sec: 2, level: 0.75 }, [rec("c")]: { sec: 1, level: 0.4 } })
    const out = await writeMix(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], name: "ep" })
    const samples = await pcm16(out.entries[0].data)
    // Nothing reaches full scale, from sample 0 on.
    expect(loudest(samples.subarray(0, 600))).toBeLessThanOrEqual(heldTo(1.5))
    expect(loudest(samples)).toBeLessThan(32767)
    // Exactly as long as before, and nothing moved: the loud part stops and
    // the quiet take starts on the same samples as they are placed.
    expect(samples.length).toBe(4 * RATE)
    expect(samples[2 * RATE - 1]).not.toBe(0)
    expect(samples[2 * RATE]).toBe(0)
    expect(samples[3 * RATE - 1]).toBe(0)
    expect(samples[3 * RATE]).toBe(Math.round(Math.fround(0.4) * 32767))
  })

  it("a By chapter file that starts while music and a voice overlap across the cut", async () => {
    const cells = [
      withTake(bookLine("v1", { context: "GEN 1:1", group: "GEN 1:1" }), { ms: 2000 }),
      withTake(withTake(bookLine("v2", { context: "GEN 2:1", group: "GEN 2:1" }), { ms: 2000 }), { ms: 3000, slot: MUSIC.slot }),
    ]
    const audio = fakeAudio({ [rec("v1")]: { sec: 2, level: 0.3 }, [rec("v2")]: { sec: 2, level: 0.75 }, [rec("v2", MUSIC.slot)]: { sec: 3, level: 0.75 } })
    const result = await exportAudioByChapter({
      cells, timing: "recordings", tracks: [MAIN, MUSIC], projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const two = await pcm16(new Blob([(await zip.file("GEN_2.wav")!.async("uint8array")) as BlobPart]))
    expect(loudest(two.subarray(0, 600))).toBeLessThanOrEqual(heldTo(1.5))
    expect(loudest(two)).toBeLessThan(32767)
    // Its length is the music's, and the voice stops where it stops.
    expect(two.length).toBe(3 * RATE)
    const one = await pcm16(new Blob([(await zip.file("GEN_1.wav")!.async("uint8array")) as BlobPart]))
    expect(one.length).toBe(2 * RATE)
    expect(one[0]).toBe(Math.round(Math.fround(0.3) * 32767))
  })

  it("a Clip of a 0.9 take raised by 6 dB", async () => {
    const cells = [withTake(timedLine("a", 10, 11), { ms: 1000, gainDb: 6 })]
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.9 } })
    const out = await writeClips(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], as: "encoded" })
    const samples = await pcm16(out.entries[0].data)
    const raised = 0.9 * 10 ** (6 / 20)
    expect(loudest(samples.subarray(0, 600))).toBeLessThanOrEqual(heldTo(raised))
    expect(loudest(samples)).toBeLessThan(32767)
    expect(samples.length).toBe(RATE)
  })
})
