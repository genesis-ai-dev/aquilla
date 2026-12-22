// AQU-2488 / AQU-2489 (Nov 9, sam/export-formats merged): EVERY AUDIO EXPORT
// CAN BE WRITTEN AS MP3. Not offered in the Export window yet (that comes with
// the new window, beside the line that says MP3 export uses LAME); handed to
// the engine here, it writes `.mp3` files typed `audio/mpeg` in Mix, Stems and
// Clips and in Data egress, listed as every other file is, titled with the
// file's own name. The real encoder (LAME, from disk) writes them; a wrapper
// round the format module's encoder records what it is handed, so the tests
// can see that the limiter, the blocks, the memory and Cancel hold for MP3 as
// they do for WAV.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { assembleAudioEntries } from "@/lib/export/audio-assembly"
import { lameFromDisk, parseMp3 } from "@/lib/export/audio-format/__test__/helpers"
import { guardedLevel } from "./peak-guard"
import { buildAsHeardList } from "./list"
import { CHUNK_SAMPLES } from "./render"
import { exportAsHeard } from "./run"
import { MAIN, MUSIC, bookLine, fakeAudio, takeId, timedLine, withTake, type FakeRecording } from "./test-lines"
import { writeStems } from "./write"

/** What the format module's encoder was handed, file by file. */
const encoders = vi.hoisted(() => ({
  opened: [] as { format: string; title?: string; loudest: number; blocks: number[]; aborted: boolean; closed: boolean }[],
}))
vi.mock("@/lib/export/audio-format", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/export/audio-format")>()
  return {
    ...real,
    openAudioEncoder: async (...args: Parameters<typeof real.openAudioEncoder>) => {
      const file = await real.openAudioEncoder(...args)
      const seen = {
        format: typeof args[0] === "string" ? args[0] : args[0].container, title: args[2]?.title,
        loudest: 0, blocks: [] as number[], aborted: false, closed: false,
      }
      encoders.opened.push(seen)
      return {
        format: file.format,
        write: async (channels: readonly Float32Array[]) => {
          seen.blocks.push(channels[0]!.length)
          for (const v of channels[0]!) seen.loudest = Math.max(seen.loudest, Math.abs(v))
          return file.write(channels)
        },
        close: async () => {
          seen.closed = true
          return file.close()
        },
        abort: () => {
          seen.aborted = true
          file.abort()
        },
      }
    },
  }
})

const MP3 = "mp3-96-48k-mono"
const RATE = 48_000
const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)

const lame = lameFromDisk()
beforeEach(() => {
  encoders.opened.length = 0
  lame.fail = false
  vi.stubGlobal("fetch", lame.fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const unzip = async (blob: Blob) => {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()
  const text = async (name: string) => zip.file(name)!.async("string")
  const bytes = async (name: string) => zip.file(name)!.async("uint8array")
  return { names, text, bytes }
}
/** The `file` column of a list, row by row. */
const filesListed = (csv: string) => {
  const [header, ...rows] = csv.trim().split("\n").map((l) => l.split(","))
  return rows.map((r) => r[header.indexOf("file")])
}

// Asked first, before any other test in this file loads the encoder: the
// format module keeps a loaded encoder for the rest of the page.
describe("an MP3 export made offline", () => {
  it("is refused before any recording is read, and nothing is written", async () => {
    lame.fail = true
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 } })
    const job = { cells: [withTake(timedLine("a", 0, 1), { ms: 1000 })], timing: "source" as const, tracks: [MAIN], format: MP3, io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode } }
    await expect(exportAsHeard(job, { shape: "mix", name: "ep" })).rejects.toMatchObject({ code: "cannot-load", reason: "encoder-unavailable" })
    expect(audio.fetched).toEqual([])
    expect(encoders.opened).toEqual([])
  })
})

describe("MP3, handed to the engine, in every shape", () => {
  const episode = (): CellData[] => [
    withTake(withTake(timedLine("c1", 0, 2), { ms: 2000 }), { ms: 3000, slot: MUSIC.slot }),
    withTake(timedLine("c2", 2.5, 4), { ms: 1500 }),
  ]
  const episodeAudio = () =>
    fakeAudio({ [rec("c1")]: { sec: 2, level: 0.3 }, [rec("c1", MUSIC.slot)]: { sec: 3, level: 0.2 }, [rec("c2")]: { sec: 1.5, level: 0.4 } })
  const characterOf = (cell: CellData) => (cell.id === "c2" ? "PETER" : "JESUS")

  it("By character: .mp3 stems typed audio/mpeg, titled with their own names, listed in manifest.csv", async () => {
    const audio = episodeAudio()
    const result = await exportAudioByCharacter({
      cells: episode(), settings: undefined, resolveName: characterOf, projectId: "p1", langCode: "ar", fileBase: "ep",
      timing: "source", tracks: [MAIN, MUSIC], fetchBytes: audio.fetchBytes, decode: audio.decode, format: MP3,
    })
    const zip = await unzip(result.blob)
    expect(zip.names).toEqual(["ep_ar_JESUS.mp3", "ep_ar_Music.mp3", "ep_ar_PETER.mp3", "manifest.csv"])
    for (const name of zip.names.filter((n) => n.endsWith(".mp3"))) {
      const mp3 = parseMp3(await zip.bytes(name))
      expect(mp3.id3?.title).toBe(name.replace(/\.mp3$/, ""))
      expect(mp3.audio.length).toBeGreaterThan(0)
    }
    expect(filesListed(await zip.text("manifest.csv")).sort()).toEqual(["ep_ar_JESUS.mp3", "ep_ar_Music.mp3", "ep_ar_PETER.mp3"])
  })

  it("By line: one .mp3 per take, typed audio/mpeg, its row naming it (an MP3 carries no broadcast stamp)", async () => {
    const audio = episodeAudio()
    const result = await exportAudioPerLine({
      cells: episode(), settings: undefined, resolveName: characterOf, projectId: "p1", langCode: "ar", fileBase: "ep",
      timing: "source", tracks: [MAIN, MUSIC], format: "wav", audioFormat: MP3, fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await unzip(result.blob)
    const mp3s = zip.names.filter((n) => n.endsWith(".mp3"))
    expect(mp3s).toEqual(["Music/ep_ar_L0001_JESUS.mp3", "Target_audio/ep_ar_L0001_JESUS.mp3", "Target_audio/ep_ar_L0002_PETER.mp3"])
    expect(filesListed(await zip.text("manifest.csv")).sort()).toEqual(mp3s)
    expect(result.clipFiles.map((f) => f.path).sort()).toEqual(mp3s)
    expect(result.clipFiles.map((f) => f.stamped)).toEqual([false, false, false])
    expect(parseMp3(await zip.bytes("Target_audio/ep_ar_L0002_PETER.mp3")).id3?.title).toBe("ep_ar_L0002_PETER")
  })

  it("By chapter: one .mp3 per chapter", async () => {
    const cells = [
      withTake(bookLine("v1", { context: "GEN 1:1", group: "GEN 1:1" }), { ms: 1000 }),
      withTake(bookLine("v2", { context: "GEN 2:1", group: "GEN 2:1" }), { ms: 1000 }),
    ]
    const audio = fakeAudio({ [rec("v1")]: { sec: 1, level: 0.3 }, [rec("v2")]: { sec: 1, level: 0.3 } })
    const result = await exportAudioByChapter({ cells, timing: "recordings", tracks: [MAIN], projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode, format: MP3 })
    const zip = await unzip(result.blob)
    expect(zip.names).toEqual(["GEN_1.mp3", "GEN_2.mp3", "manifest.csv"])
    expect(filesListed(await zip.text("manifest.csv"))).toEqual(["GEN_1.mp3", "GEN_2.mp3"])
  })

  it("Data egress, every shape: .mp3 files typed audio/mpeg, and each folder's list names them", async () => {
    for (const [mode, want] of [
      ["separate-clips", ["Music/L0001_NO_CHARACTER.mp3", "Target_audio/L0001_NO_CHARACTER.mp3", "Target_audio/L0002_NO_CHARACTER.mp3"]],
      ["file-clip", ["ep_all.mp3"]],
      ["voice-clips", ["Music.mp3", "NO_CHARACTER.mp3"]],
      ["voice-timeline", ["Music_timeline.mp3", "NO_CHARACTER_timeline.mp3"]],
    ] as const) {
      const audio = episodeAudio()
      const result = await assembleAudioEntries({
        cells: episode(), settings: undefined, projectId: "p1", fileSlug: "ep", langCode: "ar", mode, timing: "source",
        tracks: [MAIN, MUSIC], audioFormat: "wav", format: MP3, fetchBytes: audio.fetchBytes, decode: audio.decode,
      })
      const audioEntries = result.entries.filter((e) => e.name !== "manifest.csv")
      expect(audioEntries.map((e) => e.name).sort(), mode).toEqual([...want].sort())
      for (const e of audioEntries) expect(e.data.type, `${mode} ${e.name}`).toBe("audio/mpeg")
      const manifest = await result.entries.find((e) => e.name === "manifest.csv")!.data.text()
      expect([...new Set(filesListed(manifest))].sort(), mode).toEqual([...want].sort())
    }
  })
})

describe("what holds for WAV holds for MP3", () => {
  it("the limiter: a Mix whose takes sum to 1.5 from its first sample is held to Play's curve before LAME sees it", async () => {
    const cells = [withTake(timedLine("a", 0, 2), { ms: 2000 }), withTake(timedLine("b", 0, 2), { ms: 2000 })]
    const audio = fakeAudio({ [rec("a")]: { sec: 2, level: 0.75 }, [rec("b")]: { sec: 2, level: 0.75 } })
    const exported = await exportAsHeard(
      { cells, timing: "source", tracks: [MAIN], format: MP3, io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode } },
      { shape: "mix", name: "ep" },
    )
    expect(exported.entries.map((e) => [e.name, e.data.type])).toEqual([["ep.mp3", "audio/mpeg"]])
    expect(encoders.opened).toHaveLength(1)
    expect(encoders.opened[0].loudest).toBeLessThanOrEqual(guardedLevel(1.5) + 1e-6)
  })

  it("the blocks: the encoder is fed a few seconds at a time, never a stem in one piece, and a stem's silence costs no memory", async () => {
    // Ten characters, one second each, on a 109-second clock.
    const cells: CellData[] = Array.from({ length: 10 }, (_, i) => withTake(timedLine(`l${i}`, i * 12, i * 12 + 1), { ms: 1000 }))
    const recordings = Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 0.1 }])) as Record<string, FakeRecording>
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN], characterOf: (cell) => ({ key: cell.id, name: `C${cell.id}` }), clockLengthSec: 109 })
    const audio = fakeAudio(recordings)
    const out = await writeStems(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], by: "character", format: MP3 })
    expect(out.entries).toHaveLength(10)
    for (const seen of encoders.opened) {
      expect(Math.max(...seen.blocks)).toBeLessThanOrEqual(CHUNK_SAMPLES)
      expect(seen.blocks.reduce((n, b) => n + b, 0)).toBe(109 * RATE)
    }
    // One recording's decoded floats at a time, not ten 109-second stems.
    expect(out.peakPcmBytes).toBeLessThanOrEqual(2 * RATE * 4)
  })

  it("fetch once, late, and let go: 40 lines alternating between two characters", async () => {
    const cells: CellData[] = Array.from({ length: 40 }, (_, i) => withTake(timedLine(`l${i}`, i * 2, i * 2 + 2), { ms: 1000 }))
    const recordings = Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 0.1 }])) as Record<string, FakeRecording>
    const audio = fakeAudio(recordings)
    let waiting = 0
    let peakWaiting = 0
    const io = {
      projectId: "p1",
      fetchBytes: async (args: { projectId: string; fileId: string; audioId: string; ext: string }) => {
        const bytes = await audio.fetchBytes(args)
        waiting += 1
        peakWaiting = Math.max(peakWaiting, waiting)
        return bytes
      },
      decode: async (bytes: Uint8Array) => {
        waiting -= 1
        return audio.decode(bytes)
      },
    }
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN], characterOf: (c) => (Number(c.id.slice(1)) % 2 === 0 ? { key: "A", name: "A" } : { key: "B", name: "B" }) })
    const out = await writeStems(list, { io, tracks: [MAIN], by: "character", format: MP3 })
    expect(out.entries.map((e) => e.name)).toEqual(["A.mp3", "B.mp3"])
    expect(peakWaiting).toBeLessThanOrEqual(5)
    expect(audio.fetched).toHaveLength(40)
    expect(audio.decoded).toHaveLength(40)
  })

  it("Cancel reaches the MP3 encoder's abort(), in the middle of the file", async () => {
    const controller = new AbortController()
    const cells = Array.from({ length: 6 }, (_, i) => withTake(timedLine(`l${i}`, i * 60, i * 60 + 1), { ms: 1000 }))
    const audio = fakeAudio(Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 0.1 }])))
    const decode = async (bytes: Uint8Array) => {
      if (audio.decoded.length === 2) controller.abort()
      return audio.decode(bytes)
    }
    await expect(
      exportAsHeard(
        { cells, timing: "source", tracks: [MAIN], format: MP3, io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode, signal: controller.signal } },
        { shape: "mix", name: "ep" },
      ),
    ).rejects.toBeTruthy()
    expect(encoders.opened).toHaveLength(1)
    expect(encoders.opened[0]).toMatchObject({ aborted: true, closed: false })
  })
})

describe("a damaged recording's samples that are not numbers", () => {
  it("are written as silence, and the result and each row of the file say how many, in MP3 and in WAV", async () => {
    for (const [format, ext] of [[MP3, "mp3"], ["wav-16-48k-mono", "wav"]] as const) {
      const audio = fakeAudio({ [rec("a")]: { sec: 2, level: [0.1, Number.NaN] }, [rec("b")]: { sec: 1, level: 0.2 } })
      const result = await exportAudioByCharacter({
        cells: [withTake(timedLine("a", 0, 2), { ms: 2000 }), withTake(timedLine("b", 3, 4), { ms: 1000 })], settings: undefined,
        resolveName: (cell) => (cell.id === "a" ? "JESUS" : "PETER"), projectId: "p1", langCode: "ar", timing: "source", tracks: [MAIN],
        fetchBytes: audio.fetchBytes, decode: audio.decode, format,
      })
      expect(result.silencedSamples, format).toBe(RATE)
      const zip = await unzip(result.blob)
      const [header, ...rows] = (await zip.text("manifest.csv")).trim().split("\n").map((l) => l.split(","))
      const note = (file: string) => rows.find((r) => r[header.indexOf("file")] === file)![header.indexOf("note")]
      expect(note(`ar_JESUS.${ext}`), format).toBe("48000 damaged samples were written as silence")
      expect(note(`ar_PETER.${ext}`), format).toBe("")
    }
  })
})
