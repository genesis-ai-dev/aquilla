// AQU-2650: the full-episode export (Wendi, 2026-11-17): ONE file, as long as
// the episode, every character's lines at their own place. What she had before
// was the takes glued end to end — a twenty-minute file for a forty-minute
// episode, with nothing where it belongs.
//
// On this branch every audio export is written by the as-heard engine
// (lib/export/as-heard), so Full episode is its Mix, of the VOICES ONLY, as it
// was built for its partner: the music and effects tracks are not in it (the
// branch's other modes carry them). The estimate shown before it runs is read
// off the same plan the export is written from.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { estimateEpisodeExport, exportAudioByCharacter, EXPORT_SECONDS_PER_TAKE, type ExportAudioArgs } from "./audio-by-character"
import { MAIN, MUSIC, VOICE2, bookLine, fakeAudio, takeId, timedLine, wavSamples, withTake } from "./as-heard/test-lines"
import { lameFromDisk, parseMp3 } from "./audio-format/__test__/helpers"

const MP3 = "mp3-96-48k-mono"
const rec = (cellId: string, slot?: string) => `${takeId(cellId, slot)}`

/** Mary at 1 s, John at 3 s (each 0.5 s), a music bed under the whole of
 *  Mary's line, and a second voice on Voices 2 at 3 s too. */
const episode = (): CellData[] => [
  withTake(withTake(timedLine("c1", 1, 2), { ms: 500 }), { ms: 1000, slot: MUSIC.slot }),
  withTake(withTake(timedLine("c2", 3, 4), { ms: 500 }), { ms: 500, slot: VOICE2.slot }),
]
const episodeAudio = () =>
  fakeAudio({
    [rec("c1")]: { sec: 0.5, level: 0.25 },
    [rec("c1", MUSIC.slot)]: { sec: 1, level: 0.125 },
    [rec("c2")]: { sec: 0.5, level: 0.5 },
    [rec("c2", VOICE2.slot)]: { sec: 0.5, level: 0.0625 },
  })

type Over = Partial<ExportAudioArgs> & Pick<ExportAudioArgs, "cells">
const args = (audio: ReturnType<typeof fakeAudio>, over: Over): ExportAudioArgs => ({
  settings: undefined,
  resolveName: (cell) => (cell.id === "c1" ? "MARY" : "JOHN"),
  projectId: "p1",
  langCode: "swh",
  fileBase: "ep",
  timing: "source",
  tracks: [MAIN, VOICE2, MUSIC],
  fetchBytes: audio.fetchBytes,
  decode: audio.decode,
  singleTrack: true,
  ...over,
})
const estimateFor = (a: ExportAudioArgs) =>
  estimateEpisodeExport({
    cells: a.cells, settings: a.settings, resolveName: a.resolveName, timing: a.timing, tracks: a.tracks,
    clockLengthSec: a.clockLengthSec, onlyApproved: a.onlyApproved, approvalsNeeded: a.approvalsNeeded, format: a.format,
  })

describe("Full episode audio: one file, the voices only", () => {
  it("is one WAV, not a zip, with each line at its own time and silence between", async () => {
    const result = await exportAudioByCharacter(args(episodeAudio(), { cells: episode() }))
    expect(result.characters).toBe(1)
    expect(result.fileName).toBe("ep_swh_full-episode.wav")
    expect(result.blob.type).toBe("audio/wav")
    const wav = await wavSamples(result.blob)
    expect(wav.at(0.5)).toBe(0)
    expect(wav.at(1.25)).toBeCloseTo(0.25, 3) // Mary, at 1 s
    expect(wav.at(2.5)).toBe(0) // nobody speaking
    expect(wav.at(3.25)).toBeCloseTo(0.5 + 0.0625, 3) // John and the second voice, at 3 s
  })

  it("leaves the music and effects tracks out", async () => {
    const audio = episodeAudio()
    const result = await exportAudioByCharacter(args(audio, { cells: episode() }))
    const wav = await wavSamples(result.blob)
    // Under Mary's take the music would add 0.125; past her take it would be heard alone.
    expect(wav.at(1.25)).toBeCloseTo(0.25, 3)
    expect(wav.at(1.75)).toBe(0)
    expect(audio.fetched).not.toContain(rec("c1", MUSIC.slot))
  })

  it("on a file whose only recordings are music, writes nothing", async () => {
    const audio = fakeAudio({ [rec("c1", MUSIC.slot)]: { sec: 1, level: 0.125 } })
    const result = await exportAudioByCharacter(args(audio, { cells: [withTake(timedLine("c1", 1, 2), { ms: 1000, slot: MUSIC.slot })] }))
    expect(result.characters).toBe(0)
  })

  it("leaves a line with no time out and says so, rather than gluing it on", async () => {
    const audio = fakeAudio({ [rec("c1")]: { sec: 0.5, level: 0.25 }, [rec("c3")]: { sec: 0.5, level: 0.75 } })
    const result = await exportAudioByCharacter(args(audio, {
      cells: [withTake(timedLine("c1", 1, 2), { ms: 500 }), withTake(bookLine("c3"), { ms: 500 })],
    }))
    expect(result.untimed).toBe(1)
    expect(audio.fetched).not.toContain(rec("c3"))
  })
})

describe("Full episode audio as MP3", () => {
  const lame = lameFromDisk()
  beforeEach(() => vi.stubGlobal("fetch", lame.fetch))
  afterEach(() => vi.unstubAllGlobals())

  it("is offered as the other modes offer it: one .mp3, typed audio/mpeg", async () => {
    const result = await exportAudioByCharacter(args(episodeAudio(), { cells: episode(), format: MP3 }))
    expect(result.characters).toBe(1)
    expect(result.fileName).toBe("ep_swh_full-episode.mp3")
    expect(result.blob.type).toBe("audio/mpeg")
    expect(parseMp3(new Uint8Array(await result.blob.arrayBuffer())).audio.length).toBeGreaterThan(0)
  })

  it("its estimate is the MP3's size, not a WAV's", async () => {
    const a = args(episodeAudio(), { cells: episode(), format: MP3 })
    const estimate = estimateFor(a)
    const result = await exportAudioByCharacter(a)
    expect(Math.abs(estimate.bytes - result.blob.size) / result.blob.size).toBeLessThan(0.15)
  })
})

describe("the Full episode estimate", () => {
  // The number shown before exporting has to be the file you then get, or it
  // is worse than showing nothing.
  it("promises the length and size the export then writes, from the export's own plan", async () => {
    const a = args(episodeAudio(), { cells: episode() })
    const estimate = estimateFor(a)
    const result = await exportAudioByCharacter(a)
    const wav = await wavSamples(result.blob)
    // Two voices' takes and the second voice: the music is not in it.
    expect(estimate.clips).toBe(3)
    expect(estimate.durationSec).toBeCloseTo(wav.seconds, 3)
    expect(Math.abs(estimate.bytes - result.blob.size) / result.blob.size).toBeLessThan(0.01)
    expect(estimate.exportSec).toBe(3 * EXPORT_SECONDS_PER_TAKE)
  })

  it("runs to the film's length when the file follows its source and the film's length is known", () => {
    expect(estimateFor(args(episodeAudio(), { cells: episode(), clockLengthSec: 600 })).durationSec).toBe(600)
  })

  // A take nobody has measured is placed only once the export decodes it; the
  // estimate counts it at its line's length rather than leave it out.
  it("counts a take nobody has measured, at its line's length", () => {
    const estimate = estimateFor(args(episodeAudio(), { cells: [withTake(timedLine("c1", 1, 2), { ms: 500, unmeasured: true })] }))
    expect(estimate.clips).toBe(1)
    expect(estimate.durationSec).toBeCloseTo(2, 3)
  })

  it("is empty when nothing can be placed", () => {
    const audio = episodeAudio()
    expect(estimateFor(args(audio, { cells: [withTake(bookLine("c3"), { ms: 500 })] }))).toMatchObject({ clips: 0, bytes: 0, durationSec: 0 })
  })
})

describe("cancelling a Full episode export", () => {
  it("stops between takes and hands back no file", async () => {
    const abort = new AbortController()
    const audio = episodeAudio()
    let fetched = 0
    const run = exportAudioByCharacter(args(audio, {
      cells: episode(),
      signal: abort.signal,
      fetchBytes: async (f) => {
        fetched += 1
        abort.abort() // cancelled while the first take is on its way
        return audio.fetchBytes(f)
      },
    }))
    await expect(run).rejects.toMatchObject({ name: "AbortError" })
    // The engine reads a few recordings ahead of the one it writes (bytes
    // only), so those already asked for may arrive; the take in hand is the
    // last one decoded, as it was on dev, and nothing more is asked for.
    expect(fetched).toBeLessThanOrEqual(4)
    expect(audio.decoded.length).toBeLessThanOrEqual(1)
  })
})
