// AQU-2488 (sixth review, Nov 11): the writers' findings of the sixth review
// ("exports-sixth-findings.md") that were fixed, each as the scenario the
// reviewer gave. Audio is faked as in write.test.ts: each recording is a known
// length at a known level, and its "stored bytes" name it.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { assembleAudioEntries } from "@/lib/export/audio-assembly"
import { wavPassesFullScale } from "@/lib/export/audio-bwf"
import { exportAudioPerLine, type PerLineFormat } from "@/lib/export/audio-per-line"
import { MAIN, bookLine, fakeAudio, takeId, timedLine, withCutTake, withTake, type FakeRecording } from "./test-lines"
import { COPIED_UNREAD_NOTE, NOT_EXPORTED } from "./write"

const rec = (cellId: string, tag?: string) => takeId(cellId, undefined, tag)

/** A CSV's rows by its header; a quoted cell is read whole. */
function csvRows(text: string): Record<string, string>[] {
  const lines: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ",") {
      row.push(cell)
      cell = ""
    } else if (ch === "\n") {
      row.push(cell)
      lines.push(row)
      row = []
      cell = ""
    } else cell += ch
  }
  const [header, ...body] = lines
  return (body ?? []).map((r) => Object.fromEntries((header ?? []).map((h, k) => [h, r[k] ?? ""])))
}

async function unzip(blob: Blob) {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const text = async (name: string) => (await zip.file(name)?.async("string")) ?? ""
  return {
    audio: Object.keys(zip.files).filter((n) => !n.endsWith(".csv") && !zip.files[n].dir).sort(),
    bytes: async (name: string) => [...(await zip.file(name)!.async("uint8array"))],
    manifest: csvRows(await text("manifest.csv")),
    notExported: csvRows(await text("not-exported.csv")),
  }
}

describe("finding 1: a recording this browser cannot decode is never lost", () => {
  // A plain take; a voice note this browser cannot decode; and a take whose
  // file is truly missing (its fetch fails).
  const cells = [
    withTake(timedLine("plain", 0, 1), { ms: 1000 }),
    withTake(timedLine("note", 2, 3), { ms: 1000 }),
    withTake(timedLine("gone", 4, 5), { ms: 1000 }),
  ]
  const recordings: Record<string, FakeRecording> = {
    [rec("plain")]: { sec: 1, level: 0.1 },
    [rec("note")]: { sec: 1, level: 0.1, broken: true },
  }

  async function exported(format: PerLineFormat, lines: CellData[] = cells, recs: Record<string, FakeRecording> = recordings) {
    const audio = fakeAudio(recs)
    const result = await exportAudioPerLine({
      cells: lines, settings: undefined, projectId: "p1", langCode: "en", timing: "source", tracks: [MAIN], format,
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    return { result, audio, zip: await unzip(result.blob) }
  }

  it("the box off: its stored bytes are in the zip exactly as saved, under the name the take would have had", async () => {
    const { zip, audio } = await exported("original")
    expect(zip.audio).toEqual(["en_L0001_NO_CHARACTER.webm", "en_L0002_NO_CHARACTER.webm"])
    // The stored bytes (the fake's marker and which recording it is), untouched.
    expect(await zip.bytes("en_L0002_NO_CHARACTER.webm")).toEqual([0xfa, 1, 0])
    // Fetched once and tried once.
    expect(audio.fetched.filter((n) => n === rec("note"))).toHaveLength(1)
    expect(audio.decoded.filter((n) => n === rec("note"))).toHaveLength(1)
  })

  it("…with a row in manifest.csv: its start where it plays, no end (nothing measured it), and a note saying so; not in not-exported.csv", async () => {
    const { zip } = await exported("original")
    const row = zip.manifest.find((r) => r.cell_id === "note")!
    expect(row).toMatchObject({
      file: "en_L0002_NO_CHARACTER.webm", line: "2", start: "00:00:02.000", start_seconds: "2", end: "", end_seconds: "",
      source_start_seconds: "2", source_end_seconds: "3", note: "this browser could not read it: copied as saved, not measured",
    })
    expect(row.note).toBe(COPIED_UNREAD_NOTE)
    // Only the truly missing take is not exported.
    expect(zip.notExported.map((r) => [r.cell_id, r.reason])).toEqual([["gone", NOT_EXPORTED.unreadable]])
  })

  it("…and the Export window is told of it apart from the recording that is truly missing", async () => {
    const { result } = await exported("original")
    expect(result.files).toBe(2)
    expect(result.skippedClips.map((s) => s.cellId)).toEqual(["gone"])
    expect(result.skippedClips[0].undecodable).toBeUndefined()
    expect(result.copiedUnread).toEqual([{ cellId: "note", audioId: rec("note"), reason: "audio failed: Unable to decode audio data", undecodable: true }])
  })

  it("the box ticked: it cannot be converted, so it has no file, and its reason says why and how to get it", async () => {
    const { zip, result } = await exported("wav")
    expect(zip.audio).toEqual(["en_L0001_NO_CHARACTER.wav"])
    expect(zip.notExported.map((r) => [r.cell_id, r.reason])).toEqual([
      ["note", "this browser could not read the recording; untick Convert to WAV (and Add session files, which needs it) to get it as it was saved, or try another browser"],
      ["gone", "the recording could not be read"],
    ])
    expect(result.skippedClips.map((s) => [s.cellId, s.undecodable ?? false])).toEqual([["note", true], ["gone", false]])
    expect(result.copiedUnread ?? []).toEqual([])
  })

  it("a take nobody had measured that this browser cannot decode: copied too, the box off, with neither time; with the box ticked, said the same way", async () => {
    const lines = [withTake(timedLine("plain", 0, 1), { ms: 1000 }), withTake(timedLine("note", 2, 3), { ms: 1000, unmeasured: true })]
    const off = await exported("original", lines)
    expect(off.zip.audio).toEqual(["en_L0001_NO_CHARACTER.webm", "en_L0002_NO_CHARACTER.webm"])
    expect(await off.zip.bytes("en_L0002_NO_CHARACTER.webm")).toEqual([0xfa, 1, 0])
    expect(off.zip.manifest.find((r) => r.cell_id === "note")).toMatchObject({
      file: "en_L0002_NO_CHARACTER.webm", start: "", end: "", start_seconds: "", end_seconds: "", note: COPIED_UNREAD_NOTE,
    })
    expect(off.zip.notExported).toEqual([])
    expect(off.result.skippedClips).toEqual([])
    expect(off.result.copiedUnread?.map((s) => s.cellId)).toEqual(["note"])
    const on = await exported("wav", lines)
    expect(on.zip.audio).toEqual(["en_L0001_NO_CHARACTER.wav"])
    expect(on.zip.notExported.map((r) => [r.cell_id, r.reason])).toEqual([["note", NOT_EXPORTED.undecodable]])
    expect(on.result.skippedClips.map((s) => [s.cellId, s.undecodable])).toEqual([["note", true]])
  })

  it("…but never one that would not be exported: not approved, with only approved recordings asked for", async () => {
    const lines = [withTake(timedLine("note", 2, 3), { ms: 1000, unmeasured: true, approvals: 0 }), withTake(timedLine("ok", 4, 5), { ms: 1000, approvals: 1 })]
    const audio = fakeAudio({ [rec("note")]: { sec: 1, level: 0.1, broken: true }, [rec("ok")]: { sec: 1, level: 0.1 } })
    const result = await exportAudioPerLine({
      cells: lines, settings: undefined, projectId: "p1", langCode: "en", timing: "source", tracks: [MAIN], format: "original", onlyApproved: true,
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await unzip(result.blob)
    expect(zip.audio).toEqual(["en_L0002_NO_CHARACTER.webm"])
    expect(result.copiedUnread ?? []).toEqual([])
  })

  it("a cut take whose recording cannot be decoded is copied once, named for the take, and each piece names that file", async () => {
    const lines = [withCutTake(bookLine("v1"), 2000, [{ trimStartMs: 0, trimEndMs: 1000 }, { trimStartMs: 1000, trimEndMs: 2000 }])]
    const audio = fakeAudio({ [rec("v1", "p1")]: { sec: 2, level: 0.1, broken: true } })
    const result = await exportAudioPerLine({
      cells: lines, settings: undefined, projectId: "p1", langCode: "en", timing: "recordings", tracks: [MAIN], format: "original",
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await unzip(result.blob)
    expect(zip.audio).toEqual(["en_L0001_NO_CHARACTER.webm"])
    expect(zip.manifest.map((r) => [r.file, r.piece, r.start_seconds, r.end_seconds, r.note])).toEqual([
      // The file begins where the first piece plays; where the second begins in it nobody measured.
      ["en_L0001_NO_CHARACTER.webm", "1", "0", "", COPIED_UNREAD_NOTE],
      ["en_L0001_NO_CHARACTER.webm", "2", "", "", COPIED_UNREAD_NOTE],
    ])
    expect(zip.notExported).toEqual([])
    expect(result.files).toBe(1)
    expect(audio.fetched).toHaveLength(1)
  })

  it("Data egress's Clips do the same, through the same writer", async () => {
    const egress = async (audioFormat: "original" | "wav") => {
      const audio = fakeAudio(recordings)
      const result = await assembleAudioEntries({
        cells, settings: undefined, projectId: "p1", fileSlug: "ep", langCode: "en", mode: "separate-clips", timing: "source", tracks: [MAIN],
        audioFormat, fetchBytes: audio.fetchBytes, decode: audio.decode,
      })
      const text = async (name: string) => (result.entries.find((e) => e.name === name) ? await result.entries.find((e) => e.name === name)!.data.text() : "")
      return {
        audio: result.entries.map((e) => e.name).filter((n) => !n.endsWith(".csv")).sort(),
        manifest: csvRows(await text("manifest.csv")),
        notExported: csvRows(await text("not-exported.csv")),
        skipped: result.skipped,
      }
    }
    const off = await egress("original")
    expect(off.audio).toEqual(["L0001_NO_CHARACTER.webm", "L0002_NO_CHARACTER.webm"])
    expect(off.manifest.find((r) => r.cell_id === "note")).toMatchObject({ file: "L0002_NO_CHARACTER.webm", end: "", note: COPIED_UNREAD_NOTE })
    expect(off.notExported.map((r) => r.cell_id)).toEqual(["gone"])
    expect(off.skipped.map((s) => s.cellId)).toEqual(["gone"])
    const on = await egress("wav")
    expect(on.audio).toEqual(["L0001_NO_CHARACTER.wav"])
    expect(on.notExported.map((r) => [r.cell_id, r.reason])).toEqual([["note", NOT_EXPORTED.undecodable], ["gone", NOT_EXPORTED.unreadable]])
  })
})

describe("finding 2: with the box off, a WAV is judged over full scale by its own samples, not by its sound resampled to 48 kHz", () => {
  const STUDIO = 44_100
  /** A mono WAV at `rate`: 16-bit whole numbers, or 32-bit floats. */
  function wav(samples: readonly number[], rate: number, kind: "pcm16" | "float32"): Uint8Array {
    const width = kind === "pcm16" ? 2 : 4
    const bytes = new Uint8Array(44 + samples.length * width)
    const view = new DataView(bytes.buffer)
    const tag = (at: number, s: string) => [...s].forEach((c, k) => view.setUint8(at + k, c.charCodeAt(0)))
    tag(0, "RIFF")
    view.setUint32(4, bytes.length - 8, true)
    tag(8, "WAVE")
    tag(12, "fmt ")
    view.setUint32(16, 16, true)
    view.setUint16(20, kind === "pcm16" ? 1 : 3, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, rate, true)
    view.setUint32(28, rate * width, true)
    view.setUint16(32, width, true)
    view.setUint16(34, width * 8, true)
    tag(36, "data")
    view.setUint32(40, samples.length * width, true)
    samples.forEach((v, k) => (kind === "pcm16" ? view.setInt16(44 + k * 2, Math.round(Math.max(-1, Math.min(1, v)) * 32767), true) : view.setFloat32(44 + k * 4, v, true)))
    return bytes
  }
  /** One second at the studio's rate, at full scale: what a normalised take is. */
  const second = (peak: number) => Array.from({ length: STUDIO }, (_, k) => (k % 2 === 0 ? peak : -peak))
  const url = "frontier-audio://audio-hot-1700000000-main-take.wav"

  /** Exported By line with the box off. The decoder resamples to 48 kHz, so a
   *  take at full scale decodes a little over it between its samples. */
  async function byLine(stored: Uint8Array, trim: { trimStartMs?: number; trimEndMs?: number } = {}) {
    const result = await exportAudioPerLine({
      cells: [withTake(timedLine("hot", 0, 1), { ms: 1000, url, ...trim })], settings: undefined, projectId: "p1", langCode: "en",
      timing: "source", tracks: [MAIN], format: "original",
      fetchBytes: async () => stored,
      decode: async () => {
        const out = new Float32Array(48_000).fill(0.99)
        out[24_000] = 1.03
        return out
      },
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const name = Object.keys(zip.files).find((n) => n.endsWith(".wav"))!
    const file = await zip.file(name)!.async("uint8array")
    const rows = csvRows(await zip.file("manifest.csv")!.async("string"))
    return { result, name, rate: new DataView(file.buffer, file.byteOffset).getUint32(24, true), note: rows[0].note }
  }

  it("a 44.1 kHz 16-bit WAV normalised to full scale is copied as saved, not turned down", async () => {
    const got = await byLine(wav(second(1), STUDIO, "pcm16"))
    expect(got.name).toBe("en_L0001_NO_CHARACTER.wav")
    expect(got.rate).toBe(STUDIO)
    expect(got.note).toBe("")
    expect(got.result.turnedDown).toEqual([])
  })

  it("…and so is one cut by byte range", async () => {
    const got = await byLine(wav(second(1), STUDIO, "pcm16"), { trimStartMs: 100, trimEndMs: 900 })
    expect(got.rate).toBe(STUDIO)
    expect(got.note).toBe("")
  })

  it("a float WAV whose own samples pass full scale is still written again, turned down", async () => {
    const got = await byLine(wav(second(1.2), STUDIO, "float32"))
    expect(got.rate).toBe(48_000)
    expect(got.note).toMatch(/^turned down 0\.3 dB to fit/)
  })

  it("whole-number samples never pass full scale, WAVE_FORMAT_EXTENSIBLE too; a compressed payload is left to the decoded sound", () => {
    const pcm = wav(second(1), STUDIO, "pcm16")
    expect(wavPassesFullScale(pcm)).toBe(false)
    // The same, as WAVE_FORMAT_EXTENSIBLE: a 40-byte fmt naming PCM in its sub-format.
    const ext = new Uint8Array(pcm.length + 24)
    ext.set(pcm.subarray(0, 20))
    const view = new DataView(ext.buffer)
    view.setUint32(16, 40, true)
    view.setUint16(20, 0xfffe, true)
    ext.set(pcm.subarray(22, 36), 22)
    view.setUint16(36, 22, true)
    view.setUint16(44, 1, true)
    ext.set(pcm.subarray(36), 60)
    view.setUint32(4, ext.length - 8, true)
    expect(wavPassesFullScale(ext)).toBe(false)
    const adpcm = pcm.slice()
    new DataView(adpcm.buffer).setUint16(20, 0x0011, true)
    expect(wavPassesFullScale(adpcm)).toBeNull()
    expect(wavPassesFullScale(new Uint8Array([0xfa, 1, 0]))).toBeNull()
    expect(wavPassesFullScale(wav([0.5, -1.01], STUDIO, "float32"))).toBe(true)
  })

  it("a float WAV under full scale in its own samples is copied as saved", async () => {
    const got = await byLine(wav(second(0.999), STUDIO, "float32"))
    expect(got.rate).toBe(STUDIO)
    expect(got.note).toBe("")
  })
})
