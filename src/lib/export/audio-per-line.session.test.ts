// AQU-2502 (Sam, Nov 9): SESSION FILES FOR STUDIOS, through the export a
// person presses (By line, the Clips export). A studio that receives the
// Clips zip gets a folder of audio and a list, and has to place every file by
// hand; with the tick on, the zip also holds a REAPER project, the XML
// Premiere and DaVinci Resolve open, and Audacity labels, each placing every
// take on its track at the time it plays in Aquilla.
//
// The first case is the promise to everyone who leaves the tick off: their
// zip is byte for byte what it was before session files existed. Its hash was
// taken from the code at 04bfd7274, before any of this was written.

import { createHash } from "node:crypto"
import JSZip from "jszip"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CellData } from "@/hooks/useCells"
import { exportAudioPerLine, type ExportPerLineArgs } from "./audio-per-line"
import { MAIN, VOICE2, fakeAudio, takeId, timedLine, withCutTake, withTake } from "./as-heard/test-lines"

/** A small episode that touches every branch of the Clips writer: two tracks
 *  (so one folder each), a cut take, a take copied as saved, a take with its
 *  own volume and fades, a trimmed take, Arabic names, and two lines voiced
 *  together on one recording. */
function episode(): Pick<ExportPerLineArgs, "cells" | "tracks" | "resolveName" | "fetchBytes" | "decode"> {
  const names: Record<string, string> = { c1: "موسى", c2: "JESUS", c3: "JESUS", c4: "PETER & \"ROCK\"", c5: "CROWD", c6: "CROWD" }
  const together = { url: "frontier-audio://together-1700000000.webm", type: "audio" as const, durationMs: 2000 }
  const cells: CellData[] = [
    withTake(timedLine("c1", 1, 3, { context: "JHN 6:5" }), { ms: 2000 }),
    withCutTake(timedLine("c2", 4, 8), 4000, [{ trimStartMs: 0, trimEndMs: 1500 }, { trimStartMs: 2000, trimEndMs: 4000, offsetMs: 2000 }]),
    withTake(timedLine("c3", 9, 11), { ms: 2000, gainDb: 3, fadeInMs: 100, fadeOutMs: 200 }),
    withTake(withTake(timedLine("c4", 12, 14), { ms: 2000, trimStartMs: 500 }), { ms: 1500, slot: VOICE2.slot }),
    timedLine("c5", 15, 16, { selectedAudioId: "together", attachments: { together } } as Partial<CellData>),
    timedLine("c6", 16, 17, { selectedAudioId: "together", attachments: { together } } as Partial<CellData>),
  ]
  const audio = fakeAudio({
    [takeId("c1", undefined)]: { sec: 2, level: 0.1 },
    [takeId("c2", undefined, "p1")]: { sec: 4, level: [0.1, 0.2, 0.3, 0.4] },
    [takeId("c3", undefined)]: { sec: 2, level: 0.2 },
    [takeId("c4", undefined)]: { sec: 2, level: 0.3 },
    [takeId("c4", VOICE2.slot)]: { sec: 1.5, level: 0.4 },
    "together-1700000000.webm": { sec: 2, level: 0.5 },
  })
  return { cells, tracks: [MAIN, VOICE2], resolveName: (cell) => names[cell.id] ?? null, fetchBytes: audio.fetchBytes, decode: audio.decode }
}

const base = { settings: undefined, projectId: "p1", langCode: "ar", fileBase: "MAT", timing: "source" as const }

async function sha256(blob: Blob): Promise<string> {
  return createHash("sha256").update(new Uint8Array(await blob.arrayBuffer())).digest("hex")
}

beforeEach(() => {
  // The zip stamps every entry with the time it was made.
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(2026, 10, 9, 12, 0, 0))
})
afterEach(() => vi.useRealTimers())

describe("with the session tick off, the zip is what it always was", () => {
  // Retaken Nov 9 from sam/exports-writers-fixes at 737d4debd, the base this
  // branch merges, by its own code with none of the AQU-2502 commits (the
  // worktree detached at 737d4debd, this fixture and clock run there, the
  // hashes printed and copied here). First taken at 04bfd7274.
  //
  // AQU-2502 (review finding 2, Nov 9): RETAKE THESE FROM THE BASE, NEVER FROM
  // THIS BRANCH. When the base this branch sits on changes the By line zip
  // (sam/exports-writers-fixes, the vendor's list: one manifest row per file,
  // shared-lines.csv, last week's names and stamps), this pin fails for a
  // correct reason. Retake both hashes by running this file against the
  // merged base's own code, WITHOUT the AQU-2502 commits (check the base out
  // in a scratch worktree, add only this test, run it, copy what it prints),
  // then replay the session commits on top. Pasting what this branch's code
  // produces would make the pin prove nothing.
  //
  // Retaken Nov 10 from the base at 02c432ec5 (the third review's fixes).
  //
  // Retaken again Nov 10 from the base at 3ee424d11 (the WAV box changes the
  // file format only, so with it ticked names keep their script and their
  // reference, every line is counted and each WAV is stamped where its take
  // plays; the list has one clock; a one-voice file over full scale is turned
  // down whole), by that base's own code with this test file alone: a
  // scratch worktree detached at 3ee424d11, which has no session code, this
  // file copied in, its first block run, the two hashes it printed copied
  // here.
  //
  // Retaken again Nov 10 from the base at f844a526b (the fifth review's
  // fixes: every take measured the same way with the box or without it, the
  // line's source times back in the list, a long title cut by its own length),
  // the same way: this file alone, run in the base's own worktree, which has
  // no session code.
  const BEFORE = {
    original: "448ea2751df9178be891cdc7542034f0fb21e3965411990b40b78589d280634d",
    wav: "9ebf82a6e6740b182f7bf1436e956fe43daa2b80d04040d50ab72f49e7d6d3e2",
  }

  it("the fixture reaches every branch of the writer", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode() })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect(Object.keys(zip.files)).toEqual([
      "Target_audio/MAT_ar_L0001_JHN_6_5_موسى.webm", // copied as saved
      "Target_audio/MAT_ar_L0002p1_JESUS.wav", // a cut take's pieces
      "Target_audio/MAT_ar_L0002p2_JESUS.wav",
      "Target_audio/MAT_ar_L0003_JESUS.wav", // its own volume and fades
      "Voices_2/MAT_ar_L0004_PETER_ROCK.webm", // a second track
      "Target_audio/MAT_ar_L0004_PETER_ROCK.wav", // trimmed
      "Target_audio/MAT_ar_L0005_CROWD.webm", // two lines voiced together
      "manifest.csv",
      "shared-lines.csv", // line 6, voiced with line 5 (the base's list, 737d4debd)
    ])
  })

  it("copies as saved: byte for byte the zip from before session files", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode() })
    expect(await sha256(result.blob)).toBe(BEFORE.original)
  })

  it("every recording as WAV: byte for byte the zip from before session files", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode(), format: "wav" })
    expect(await sha256(result.blob)).toBe(BEFORE.wav)
  })

  it("and the tick passed as off is the same as no tick", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode(), sessionFiles: false })
    expect(await sha256(result.blob)).toBe(BEFORE.original)
  })
})

/** A written WAV's format, its length in samples and its broadcast-wave
 *  time reference, read from its own chunks. */
function wavInfo(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null
  const chunks = new Map<string, { start: number; size: number }>()
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true)
    chunks.set(tag(at), { start: at + 8, size })
    at += 8 + size + (size % 2)
  }
  const fmt = chunks.get("fmt ")!
  const bext = chunks.get("bext")
  const channels = view.getUint16(fmt.start + 2, true)
  const sampleRate = view.getUint32(fmt.start + 4, true)
  const blockAlign = view.getUint16(fmt.start + 12, true)
  return {
    channels,
    sampleRate,
    samples: chunks.get("data")!.size / blockAlign,
    timeReference: bext ? view.getUint32(bext.start + 342, true) * 2 ** 32 + view.getUint32(bext.start + 338, true) : null,
  }
}

async function unzip(blob: Blob) {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
  return { zip, names, text: (name: string) => zip.file(name)!.async("string"), bytes: (name: string) => zip.file(name)!.async("uint8array") }
}

/** Resolve `rel` from the zip folder `from`, as a program does from the
 *  session file's own folder. */
function resolveFrom(from: string, rel: string): string {
  const parts = from.split("/").filter(Boolean)
  for (const p of rel.split("/")) {
    if (p === "..") parts.pop()
    else if (p !== ".") parts.push(p)
  }
  return parts.join("/")
}

describe("with the session tick on", () => {
  it("adds a session folder, and leaves every other file as the WAV box alone writes it, a second track's names aside", async () => {
    const off = await unzip((await exportAudioPerLine({ ...base, ...episode(), format: "wav" })).blob)
    const on = await unzip((await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })).blob)
    expect(on.names.filter((n) => n.startsWith("session/"))).toEqual([
      "session/README.txt",
      "session/MAT_ar_session.rpp",
      "session/xml/MAT_ar_session_24fps.xml",
      "session/xml/MAT_ar_session_25fps.xml",
      "session/xml/MAT_ar_session_30fps.xml",
      "session/xml/MAT_ar_session_60fps.xml",
      "session/MAT_ar_Target_audio_labels.txt",
      "session/MAT_ar_Voices_2_labels.txt",
    ])
    // Finding 5: the second track's take carries its track in its name.
    const renamed = (n: string) => n.replace("Voices_2/MAT_ar_L0004_PETER_ROCK.wav", "Voices_2/MAT_ar_L0004_PETER_ROCK_Voices_2.wav")
    expect(on.names.filter((n) => !n.startsWith("session/"))).toEqual(off.names.map(renamed))
    for (const name of off.names.filter((n) => !n.endsWith(".csv"))) expect(await on.bytes(renamed(name))).toEqual(await off.bytes(name))
    expect(await on.text("manifest.csv")).toBe((await off.text("manifest.csv")).replace("MAT_ar_L0004_PETER_ROCK.wav,Voices 2", "MAT_ar_L0004_PETER_ROCK_Voices_2.wav,Voices 2"))
  })

  // AQU-2502 (review finding 5, Nov 9): Premiere's and Resolve's relinking
  // find files by name, so two takes under one name (the same line on two
  // tracks) could link the wrong one. With session files on and more than
  // one track, every audio file's name is its own across the zip: a take on
  // any track but the main one carries its track in its name, as a By
  // character stem does.
  it("gives every audio file a name of its own across the zip when there are several tracks", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })
    const zip = await unzip(result.blob)
    const audio = zip.names.filter((n) => !n.startsWith("session/") && !n.endsWith(".csv"))
    expect(audio.filter((n) => n.includes("L0004"))).toEqual(["Voices_2/MAT_ar_L0004_PETER_ROCK_Voices_2.wav", "Target_audio/MAT_ar_L0004_PETER_ROCK.wav"])
    const base_ = audio.map((n) => n.slice(n.lastIndexOf("/") + 1).toLowerCase())
    expect(new Set(base_).size).toBe(base_.length)
    // …and the sessions point at the names written.
    expect(await zip.text("session/MAT_ar_session.rpp")).toContain('FILE "../Voices_2/MAT_ar_L0004_PETER_ROCK_Voices_2.wav"')
  })

  it("keeps names unique even for two tracks with one name", async () => {
    const twin = { ...VOICE2, id: "trk-voice3", slot: "trk-voice3" }
    const cells = [withTake(withTake(timedLine("c1", 1, 3), { ms: 1000, slot: VOICE2.slot }), { ms: 1000, slot: twin.slot })]
    const audio = fakeAudio({ [takeId("c1", VOICE2.slot)]: { sec: 1, level: 0.1 }, [takeId("c1", twin.slot)]: { sec: 1, level: 0.2 } })
    const result = await exportAudioPerLine({ ...base, cells, tracks: [MAIN, VOICE2, twin], fetchBytes: audio.fetchBytes, decode: audio.decode, sessionFiles: true })
    const names = result.clipFiles.map((f) => f.path.slice(f.path.lastIndexOf("/") + 1))
    expect(names).toEqual(["MAT_ar_L0001_NO_CHARACTER_Voices_2.wav", "MAT_ar_L0001_NO_CHARACTER_Voices_2_2.wav"])
  })

  it("names the files of a one-track export exactly as without session files", async () => {
    const cells = [withTake(timedLine("c1", 1, 3), { ms: 2000 })]
    const audio = fakeAudio({ [takeId("c1", undefined)]: { sec: 2, level: 0.1 } })
    const args = { ...base, cells, tracks: [MAIN, VOICE2], fetchBytes: audio.fetchBytes, decode: audio.decode, format: "wav" as const }
    const off = await exportAudioPerLine(args)
    const on = await exportAudioPerLine({ ...args, sessionFiles: true })
    expect(on.clipFiles.map((f) => f.path)).toEqual(off.clipFiles.map((f) => f.path))
  })

  it("points every REAPER item and every XML clip at a file that is in the zip, from the session folder", async () => {
    const on = await unzip((await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })).blob)
    const audio = on.names.filter((n) => !n.startsWith("session/") && !n.endsWith(".csv"))
    const rpp = await on.text("session/MAT_ar_session.rpp")
    const files = [...rpp.matchAll(/FILE "([^"]+)"/g)].map((m) => resolveFrom("session", m[1]))
    expect([...files].sort()).toEqual([...audio].sort())
    for (const rate of [24, 25, 30, 60]) {
      const xml = await on.text(`session/xml/MAT_ar_session_${rate}fps.xml`)
      const urls = [...xml.matchAll(/<pathurl>([^<]+)<\/pathurl>/g)].map((m) => resolveFrom("session/xml", decodeURIComponent(m[1])))
      expect([...urls].sort()).toEqual([...audio].sort())
    }
  })

  // With session files the WAV box is ticked, which changes the file format
  // only (AQU-2488, Sam, Nov 10): names keep their reference and their own
  // script, as in every export.
  it("places each clip at its time on the export's clock", async () => {
    const on = await unzip((await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })).blob)
    const rpp = await on.text("session/MAT_ar_session.rpp")
    const placed = [...rpp.matchAll(/POSITION (\S+)\n\s+LENGTH (\S+)[\s\S]*?FILE "([^"]+)"/g)].map((m) => [m[3].replace(/^.*\//, ""), m[1], m[2]])
    expect(placed).toEqual([
      ["MAT_ar_L0001_JHN_6_5_موسى.wav", "1", "2"],
      ["MAT_ar_L0002p1_JESUS.wav", "4", "1.5"],
      ["MAT_ar_L0002p2_JESUS.wav", "8", "2"],
      ["MAT_ar_L0003_JESUS.wav", "9", "2"],
      ["MAT_ar_L0004_PETER_ROCK.wav", "12.5", "1.5"],
      ["MAT_ar_L0005_CROWD.wav", "15", "2"],
      ["MAT_ar_L0004_PETER_ROCK_Voices_2.wav", "12", "1.5"],
    ])
  })

  // AQU-2502 (review finding 2, Nov 9): ONE SOURCE FOR THE STAMP. The XML
  // states, for each WAV, the timecode the writer stamped into that WAV, read
  // from the same place (`ClipFileRecord.timelineStartSec`), so a change of stamp
  // scheme cannot make the two disagree ("timecode extents do not match").
  it("states for every WAV the timecode its own broadcast stamp carries", async () => {
    for (const timing of ["source", "recordings"] as const) {
      const result = await exportAudioPerLine({ ...base, ...episode(), timing, sessionFiles: true })
      const zip = await unzip(result.blob)
      for (const rate of [24, 25, 30, 60]) {
        const xml = await zip.text(`session/xml/MAT_ar_session_${rate}fps.xml`)
        for (const file of result.clipFiles) {
          const wav = wavInfo(await zip.bytes(file.path))!
          // Found by its path: the path is what the XML points the program at.
          const url = `<pathurl>../../${file.path.split("/").map(encodeURIComponent).join("/")}</pathurl>`
          expect(xml).toContain(url)
          const element = xml.slice(xml.indexOf(url), xml.indexOf("</file>", xml.indexOf(url)))
          const frame = Number(element.match(/<frame>(\d+)<\/frame>/)![1])
          expect(wav.timeReference).not.toBeNull()
          expect(frame).toBe(Math.floor((wav.timeReference! * rate) / wav.sampleRate))
          expect(file.stamped).toBe(true)
        }
      }
    }
  })

  it("carries in each clip's record the lines whose sound is in its file, for every session to read", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })
    const together = result.clipFiles.find((f) => f.path.endsWith("L0005_CROWD.wav"))!
    expect(together.lines).toEqual([
      { lineNumber: 5, character: "CROWD", reference: null, piece: null },
      { lineNumber: 6, character: "CROWD", reference: null, piece: null },
    ])
    const piece = result.clipFiles.find((f) => f.path.endsWith("L0002p2_JESUS.wav"))!
    expect(piece.lines).toEqual([{ lineNumber: 2, character: "JESUS", reference: null, piece: 2 }])
    expect(result.clipFiles.find((f) => f.path.includes("L0001"))!.lines).toEqual([{ lineNumber: 1, character: "موسى", reference: "JHN 6:5", piece: null }])
  })

  it("names the lines voiced together on one recording in its label", async () => {
    const on = await unzip((await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })).blob)
    expect(await on.text("session/MAT_ar_Target_audio_labels.txt")).toContain("15.000000\t17.000000\tL0005 · CROWD + L0006 · CROWD\n")
  })

  it("keeps the real names, quotes and all, where the file names had to change them", async () => {
    const on = await unzip((await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })).blob)
    const labels = await on.text("session/MAT_ar_Target_audio_labels.txt")
    expect(labels).toContain("1.000000\t3.000000\tL0001 · موسى · JHN 6:5\n")
    expect(labels).toContain('\tL0004 · PETER & "ROCK"\n')
  })

  it("adds no volume or fades for a take that has them: its file was written with them", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })
    // The take with +3 dB and fades is not copied: it is written at its level.
    expect(result.clipFiles.find((f) => f.path.endsWith("L0003_JESUS.wav"))!.copied).toBe(false)
    const rpp = await (await unzip(result.blob)).text("session/MAT_ar_session.rpp")
    const item = rpp.slice(rpp.indexOf("POSITION 9\n"), rpp.indexOf("L0003_JESUS.wav"))
    expect(item).toContain("VOLPAN 1 0 1 -1")
    expect(item).toContain("FADEIN 1 0 0 1 0 0 0")
  })

  // AQU-2502 (review finding 1, Nov 9): a studio program may not open a
  // webm or an Ogg/Opus file (Premiere has no WebM or Opus import; REAPER
  // reads webm only through FFmpeg or VLC). With the session tick on, every
  // take is written as WAV, whatever the WAV box says.
  it("writes every take as WAV, the WAV box ticked or not, so every studio program can read it", async () => {
    for (const format of [undefined, "original", "wav"] as const) {
      const result = await exportAudioPerLine({ ...base, ...episode(), format, sessionFiles: true })
      const zip = await unzip(result.blob)
      const audio = zip.names.filter((n) => !n.startsWith("session/") && !n.endsWith(".csv"))
      expect(audio.every((n) => n.endsWith(".wav"))).toBe(true)
      expect(result.clipFiles.map((f) => [f.copied, f.sampleRate, f.channels])).toEqual(result.clipFiles.map(() => [false, 48000, 1]))
      for (const name of audio) expect(wavInfo(await zip.bytes(name))).toMatchObject({ channels: 1, sampleRate: 48000 })
      const rpp = await zip.text("session/MAT_ar_session.rpp")
      expect([...rpp.matchAll(/<SOURCE (\S+)/g)].every((m) => m[1] === "WAVE")).toBe(true)
    }
  })

  it("takes each clip's length from the WAV it wrote, never from the length stored for the take", async () => {
    // Stored as 2.0 s (a webm's wall-clock figure); the recording is 2.3 s.
    const cells = [withTake(timedLine("c1", 1, 3), { ms: 2000 })]
    const audio = fakeAudio({ [takeId("c1", undefined)]: { sec: 2.3, level: 0.1 } })
    const result = await exportAudioPerLine({ ...base, cells, tracks: [MAIN], fetchBytes: audio.fetchBytes, decode: audio.decode, sessionFiles: true })
    const zip = await unzip(result.blob)
    const written = wavInfo(await zip.bytes("MAT_ar_L0001_NO_CHARACTER.wav"))!
    expect(written.samples).toBe(110_400)
    expect(result.clipFiles[0].lengthSec).toBe(2.3)
    expect(await zip.text("session/MAT_ar_session.rpp")).toContain("      POSITION 1\n      LENGTH 2.3\n")
    // 2.3 s is 138 whole frames at 60: the XML asks for no more than the file holds.
    expect(await zip.text("session/xml/MAT_ar_session_60fps.xml")).toContain("<out>138</out>")
    // …and at 24, 55 whole frames (2.29 s), never 56 (2.33 s).
    expect(await zip.text("session/xml/MAT_ar_session_24fps.xml")).toContain("<out>55</out>")
  })

  // AQU-2502 (review finding 7, Nov 9): a stereo upload copied as it was
  // saved could come into Premiere or Resolve as its left channel only (one
  // clipitem names one source track). With session files on, every take is
  // written by the export (finding 1), as the mono WAV Play's mix is made of.
  it("writes a stereo upload as the mono WAV the export makes, never copied as it was saved", async () => {
    const stereo = (() => {
      const frames = 48_000
      const bytes = new Uint8Array(44 + frames * 4)
      const v = new DataView(bytes.buffer)
      const tag = (at: number, t: string) => { for (let i = 0; i < 4; i++) v.setUint8(at + i, t.charCodeAt(i)) }
      tag(0, "RIFF"); v.setUint32(4, bytes.length - 8, true); tag(8, "WAVE")
      tag(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true)
      v.setUint32(24, 48_000, true); v.setUint32(28, 48_000 * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true)
      tag(36, "data"); v.setUint32(40, frames * 4, true)
      return bytes
    })()
    const cells = [withTake(timedLine("c1", 1, 2), { ms: 1000, url: "frontier-audio://upload-1700000000.wav" })]
    const args = {
      ...base, cells, tracks: [MAIN],
      fetchBytes: async () => stereo,
      decode: async () => new Float32Array(48_000).fill(0.25),
    }
    // Without session files (and the WAV box off), it is copied: two channels.
    const off = await exportAudioPerLine(args)
    expect([off.clipFiles[0].copied, off.clipFiles[0].channels]).toEqual([true, 2])
    // With them, written by the export: one channel, and the XML says so.
    const on = await exportAudioPerLine({ ...args, sessionFiles: true })
    expect([on.clipFiles[0].copied, on.clipFiles[0].channels]).toEqual([false, 1])
    const zip = await unzip(on.blob)
    expect(wavInfo(await zip.bytes(on.clipFiles[0].path))).toMatchObject({ channels: 1, sampleRate: 48000 })
    expect(await zip.text("session/xml/MAT_ar_session_60fps.xml")).toContain("<channelcount>1</channelcount>")
  })

  // AQU-2502 (merge with sam/exports-writers-fixes, Nov 10): THE SESSION TICK
  // TICKS THE WAV BOX, which changes the file format and nothing else
  // (AQU-2488, Sam, Nov 10). So the files are named as every export names
  // them: every line counted, hidden or not; the reference and the person's
  // own script kept ("موسى" stays "موسى"). The unique-name rule for several
  // tracks sits on top of those names. The sessions' labels name each take
  // the same way: its line's number, its character as the list calls it, and
  // its reference where it has one.
  it("names the files as every export does, in the person's own script, and labels each take the same way", async () => {
    const cells = [
      withTake(timedLine("h", 0, 0.5, { hidden: true }), { ms: 500 }),
      withTake(timedLine("c1", 1, 3, { context: "JHN 6:5" }), { ms: 2000 }),
      withTake(withTake(timedLine("c2", 4, 6, { context: "JHN 6:8" }), { ms: 1000 }), { ms: 1000, slot: VOICE2.slot }),
      withTake(timedLine("c3", 7, 8), { ms: 1000 }),
    ]
    const audio = fakeAudio({
      [takeId("h", undefined)]: { sec: 0.5, level: 0.1 },
      [takeId("c1", undefined)]: { sec: 2, level: 0.1 },
      [takeId("c2", undefined)]: { sec: 1, level: 0.2 },
      [takeId("c2", VOICE2.slot)]: { sec: 1, level: 0.3 },
      [takeId("c3", undefined)]: { sec: 1, level: 0.4 },
    })
    const names: Record<string, string> = { c1: "موسى", c2: 'PETER & "ROCK"' }
    const args = { ...base, cells, tracks: [MAIN, VOICE2], resolveName: (cell: CellData) => names[cell.id] ?? null, fetchBytes: audio.fetchBytes, decode: audio.decode }
    const on = await exportAudioPerLine({ ...args, sessionFiles: true })
    const wav = await exportAudioPerLine({ ...args, format: "wav" })
    // The WAV box's names, which are every export's (the hidden line is line 1)…
    expect(wav.clipFiles.map((f) => f.path)).toEqual([
      "Target_audio/MAT_ar_L0002_JHN_6_5_موسى.wav",
      "Target_audio/MAT_ar_L0003_JHN_6_8_PETER_ROCK.wav",
      "Voices_2/MAT_ar_L0003_JHN_6_8_PETER_ROCK.wav",
      "Target_audio/MAT_ar_L0004_NO_CHARACTER.wav",
    ])
    // …with the second track's take named for its track, so no name repeats.
    expect(on.clipFiles.map((f) => f.path)).toEqual([
      "Target_audio/MAT_ar_L0002_JHN_6_5_موسى.wav",
      "Target_audio/MAT_ar_L0003_JHN_6_8_PETER_ROCK.wav",
      "Voices_2/MAT_ar_L0003_JHN_6_8_PETER_ROCK_Voices_2.wav",
      "Target_audio/MAT_ar_L0004_NO_CHARACTER.wav",
    ])
    expect(on.clipFiles.map((f) => f.lineNumber)).toEqual([2, 3, 3, 4])
    const zip = await unzip(on.blob)
    expect(await zip.text("session/MAT_ar_Target_audio_labels.txt")).toBe(
      "1.000000\t3.000000\tL0002 · موسى · JHN 6:5\n" +
        '4.000000\t5.000000\tL0003 · PETER & "ROCK" · JHN 6:8\n' +
        "7.000000\t8.000000\tL0004 · NO_CHARACTER\n",
    )
    const rpp = await zip.text("session/MAT_ar_session.rpp")
    expect(rpp).toContain(`      NAME 'L0003 · PETER & "ROCK" · JHN 6:8'\n`)
    expect(rpp).toContain('        FILE "../Voices_2/MAT_ar_L0003_JHN_6_8_PETER_ROCK_Voices_2.wav"\n')
    expect(await zip.text("session/xml/MAT_ar_session_25fps.xml")).toContain("<name>L0003 · PETER &amp; &quot;ROCK&quot; · JHN 6:8</name>")
    // The list beside them is the WAV box's, column for column.
    expect((await zip.text("manifest.csv")).split("\n")[0]).toBe((await unzip(wav.blob).then((z) => z.text("manifest.csv"))).split("\n")[0])
  })

  // AQU-2502 (fourth review, finding 1, Nov 10): an Arabic dubbing project's
  // session zip used to say `unnamed` for every folder and file. Its names
  // are in Arabic now, its folders and its session files alike.
  it("names an Arabic project's folders, files and session files in Arabic", async () => {
    const tracks = [{ ...MAIN, name: "عربي" }, { ...VOICE2, name: "صوت ٢" }]
    const cells = [
      withTake(withTake(timedLine("c1", 1, 3), { ms: 2000 }), { ms: 2000, slot: VOICE2.slot }),
      withTake(timedLine("c2", 4, 6), { ms: 2000 }),
    ]
    const audio = fakeAudio({
      [takeId("c1", undefined)]: { sec: 2, level: 0.1 }, [takeId("c1", VOICE2.slot)]: { sec: 2, level: 0.2 }, [takeId("c2", undefined)]: { sec: 2, level: 0.3 },
    })
    const names: Record<string, string> = { c1: "موسى", c2: "هارون" }
    const result = await exportAudioPerLine({
      ...base, fileBase: "متى ٥", cells, tracks, resolveName: (cell: CellData) => names[cell.id] ?? null,
      fetchBytes: audio.fetchBytes, decode: audio.decode, sessionFiles: true,
    })
    const zip = await unzip(result.blob)
    expect(zip.names.filter((n) => !n.endsWith(".xml") && n !== "session/README.txt")).toEqual([
      "عربي/متى_٥_ar_L0001_موسى.wav",
      "صوت_٢/متى_٥_ar_L0001_موسى_صوت_٢.wav",
      "عربي/متى_٥_ar_L0002_هارون.wav",
      "manifest.csv",
      "session/متى_٥_ar_session.rpp",
      "session/متى_٥_ar_عربي_labels.txt",
      "session/متى_٥_ar_صوت_٢_labels.txt",
    ])
    expect(zip.names.some((n) => n.includes("unnamed"))).toBe(false)
  })

  // AQU-2502 (merge, Nov 9): an MP3 or an M4A can never be a session's: the
  // session tick writes WAV whatever format is asked for.
  it("writes WAV with session files on, even when an MP3 or M4A format is asked for", async () => {
    for (const audioFormat of ["mp3-96-48k-mono", "m4a-48k-mono"]) {
      const cells = [withTake(timedLine("c1", 1, 3), { ms: 2000 })]
      const audio = fakeAudio({ [takeId("c1", undefined)]: { sec: 2, level: 0.1 } })
      const result = await exportAudioPerLine({ ...base, cells, tracks: [MAIN], fetchBytes: audio.fetchBytes, decode: audio.decode, audioFormat, sessionFiles: true })
      expect(result.clipFiles.map((f) => f.path)).toEqual(["MAT_ar_L0001_NO_CHARACTER.wav"])
      const zip = await unzip(result.blob)
      expect(wavInfo(await zip.bytes("MAT_ar_L0001_NO_CHARACTER.wav"))).toMatchObject({ channels: 1, sampleRate: 48000 })
      expect(await zip.text("session/MAT_ar_session.rpp")).toContain("<SOURCE WAVE")
    }
  })

  it("writes no session folder when the export has no clips", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [timedLine("c1", 1, 2)], tracks: [MAIN], sessionFiles: true, fetchBytes: async () => new Uint8Array(), decode: async () => new Float32Array() })
    expect(result.files).toBe(0)
    const zip = await unzip(result.blob)
    expect(zip.names.some((n) => n.startsWith("session/"))).toBe(false)
  })

  it("writes the folder flat beside a flat export: one track, no track folders", async () => {
    const cells = [withTake(timedLine("c1", 1, 3), { ms: 2000 })]
    const audio = fakeAudio({ [takeId("c1", undefined)]: { sec: 2, level: 0.1 } })
    const result = await exportAudioPerLine({ ...base, cells, tracks: [MAIN], fetchBytes: audio.fetchBytes, decode: audio.decode, sessionFiles: true })
    const zip = await unzip(result.blob)
    expect(zip.names).toEqual([
      "MAT_ar_L0001_NO_CHARACTER.wav", "manifest.csv", "session/README.txt", "session/MAT_ar_session.rpp",
      "session/xml/MAT_ar_session_24fps.xml", "session/xml/MAT_ar_session_25fps.xml", "session/xml/MAT_ar_session_30fps.xml", "session/xml/MAT_ar_session_60fps.xml",
      "session/MAT_ar_Target_audio_labels.txt",
    ])
    expect(await zip.text("session/MAT_ar_session.rpp")).toContain('FILE "../MAT_ar_L0001_NO_CHARACTER.wav"')
    // AQU-2502 (review finding 3, Nov 9): …and its README says so.
    expect(await zip.text("session/README.txt")).toContain("The recordings are at the top of the export, beside this folder.")
  })

  // AQU-2502 (review finding 6, Nov 9): the film's frame rate, when the
  // window knows it, picks out the XML that matches.
  it("says which XML matches the film when the export is told the film's frame rate", async () => {
    const readme = await (await unzip((await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true, filmFrameRate: "25" })).blob)).text("session/README.txt")
    expect(readme).toContain("  The film runs at 25 frames a second: open MAT_ar_session_25fps.xml.\n")
  })

  it("tells a studio which track folders a several-track export keeps its recordings in", async () => {
    const readme = await (await unzip((await exportAudioPerLine({ ...base, ...episode(), sessionFiles: true })).blob)).text("session/README.txt")
    expect(readme).toContain("in the track folders at the top of the export, beside\nthis folder:\n  Target_audio\n  Voices_2\n")
  })
})

// AQU-2488 / AQU-2502 (fifth review, Nov 10, finding 4): a long title is cut
// once, by its own length, where the prefix is made, so the session files'
// names carry the same cut and the same code as the audio files', and keep
// their frame rates and track names.
describe("a long title: the session files are named with the audio files' cut", () => {
  const HINDI = (part: string) => `${"यह एक बहुत लंबी कहानी है जो चलती रहती है ".repeat(3)}भाग ${part} ${"और फिर कहानी आगे बढ़ती है ".repeat(2)}अंत`
  const bytes = (s: string) => new TextEncoder().encode(s).byteLength
  const names = async (title: string) =>
    (await unzip((await exportAudioPerLine({ ...base, ...episode(), langCode: "hi", fileBase: title, sessionFiles: true })).blob)).names

  it("keeps every session file's frame rate and track name, and shares no name with another episode's", async () => {
    expect(bytes(HINDI("एक"))).toBeGreaterThan(400)
    const one = await names(HINDI("एक"))
    const two = await names(HINDI("दो"))
    const session = one.filter((n) => n.startsWith("session/") && n !== "session/README.txt")
    const ends = session.map((n) => n.replace(/^.*~[0-9a-f]{6}_hi_/, "…_hi_")).sort()
    expect(ends).toEqual([
      "…_hi_Target_audio_labels.txt", "…_hi_Voices_2_labels.txt", "…_hi_session.rpp",
      "…_hi_session_24fps.xml", "…_hi_session_25fps.xml", "…_hi_session_30fps.xml", "…_hi_session_60fps.xml",
    ])
    // The same cut and code as the audio files.
    const code = (n: string) => n.match(/~[0-9a-f]{6}_hi_/)?.[0]
    expect(new Set(one.filter((n) => /\.(wav|rpp|xml|txt)$/.test(n) && n !== "session/README.txt").map(code))).toEqual(new Set([code(one[0])]))
    for (const n of one) for (const part of n.split("/")) expect(bytes(part)).toBeLessThanOrEqual(200)
    // Unpacked into one folder, only the lists and the README meet: their
    // names are fixed, as manifest.csv's is.
    expect(two.filter((n) => one.includes(n))).toEqual(["manifest.csv", "shared-lines.csv", "session/README.txt"].filter((n) => one.includes(n)))
  })
})

// AQU-2595 (review, Nov 19): a "/" in the language made a folder of every
// session file (`session/MAT_a/b_session.rpp`), one level deeper than its
// relative media links assume, so REAPER, Premiere and Resolve found every
// take offline. The language is cleaned where the prefix is built.
describe("a language name holding a slash, a backslash or '..' (AQU-2595)", () => {
  it.each(["a/b", "a\\b", "..", "x/../../y"])("keeps every session file in session/ or session/xml/, its links finding every take, with %s", async (langCode) => {
    const on = await unzip((await exportAudioPerLine({ ...base, ...episode(), langCode, sessionFiles: true })).blob)
    for (const name of on.names) {
      expect(name).not.toContain("\\")
      expect(name).not.toContain("..")
      const parts = name.split("/")
      if (parts[0] === "session") expect(parts.length === 2 || (parts.length === 3 && parts[1] === "xml")).toBe(true)
      else expect(parts.length).toBeLessThanOrEqual(2)
    }
    const audio = on.names.filter((n) => !n.startsWith("session/") && !n.endsWith(".csv"))
    const rppName = on.names.find((n) => /^session\/[^/]+\.rpp$/.test(n))!
    expect(rppName).toBeDefined()
    const rpp = await on.text(rppName)
    const files = [...rpp.matchAll(/FILE "([^"]+)"/g)].map((m) => resolveFrom("session", m[1]))
    expect([...files].sort()).toEqual([...audio].sort())
    const xmlName = on.names.find((n) => /^session\/xml\/[^/]+\.xml$/.test(n))!
    const xml = await on.text(xmlName)
    const urls = [...xml.matchAll(/<pathurl>([^<]+)<\/pathurl>/g)].map((m) => resolveFrom("session/xml", decodeURIComponent(m[1])))
    expect([...urls].sort()).toEqual([...audio].sort())
  })
})
