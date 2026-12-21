// AQU-2488 / AQU-2489 (Nov 9): WAV EXPORTS ARE BYTE FOR BYTE WHAT THEY WERE
// before sam/export-formats (MP3) was merged into this branch. Every file of
// every shape — Mix (By chapter, split), Stems (By character), Clips (By
// line, both ways), Data egress's four shapes — in today's WAV and in two
// other WAVs (24-bit, 44.1 kHz stereo), hashed on d4cbfb599, BEFORE the
// merge. The hashes are of each entry's bytes (a zip's own header carries the
// time it was made), the list files included.
//
// AQU-2488 (Sam, Nov 10): with the WAV box's second meaning gone, every WAV
// hash here is still the one taken on d4cbfb599. Only the lists' hashes were
// taken again, from this code: each list lost its four source_* columns (By
// line with the box ticked lost its heard_* ones instead, and its start …
// end_seconds now hold what heard_* held), every other value unchanged.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { assembleAudioEntries, type AudioAssemblyMode } from "@/lib/export/audio-assembly"
import { MAIN, MUSIC, VOICE2, bookLine, fakeAudio, takeId, timedLine, withCutTake, withTake } from "./test-lines"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)

async function sha(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16)
}

async function zipHashes(blob: Blob): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const out: Record<string, string> = {}
  for (const name of Object.keys(zip.files).sort()) {
    if (zip.files[name].dir) continue
    out[name] = await sha(await zip.file(name)!.async("uint8array"))
  }
  return out
}

const blobHash = async (blob: Blob) => sha(new Uint8Array(await blob.arrayBuffer()))

/** A subtitle episode: two characters, an overlap that passes full scale, a
 *  raised take, a cut take, a music bed and a second voice. */
function episode(): CellData[] {
  return [
    withTake(withTake(timedLine("c1", 0, 2), { ms: 2000 }), { ms: 6000, slot: MUSIC.slot }),
    withTake(timedLine("c2", 1, 3), { ms: 2000, gainDb: 3 }),
    withCutTake(timedLine("c3", 3, 6), 3000, [{ trimStartMs: 0, trimEndMs: 1000 }, { trimStartMs: 1500, trimEndMs: 3000, offsetMs: 400 }]),
    withTake(withTake(timedLine("c4", 6, 7), { ms: 1000, fadeInMs: 100, fadeOutMs: 200 }), { ms: 800, slot: VOICE2.slot }),
  ]
}
const episodeAudio = () =>
  fakeAudio({
    [rec("c1")]: { sec: 2, level: [0.6, -0.5] },
    [rec("c1", MUSIC.slot)]: { sec: 6, level: [0.45, 0.3, -0.2, 0.25, 0.1, 0.05] },
    [rec("c2")]: { sec: 2, level: [0.55, 0.4] },
    [rec("c3", undefined, "p1")]: { sec: 3, level: [0.3, -0.35, 0.2] },
    [rec("c4")]: { sec: 1, level: 0.7 },
    [rec("c4", VOICE2.slot)]: { sec: 0.8, level: -0.25 },
  })
const characterOf = (cell: { id: string }) => ({ key: cell.id === "c2" || cell.id === "c4" ? "PETER" : "JESUS", name: cell.id === "c2" || cell.id === "c4" ? "PETER" : "JESUS" })
const resolveName = (cell: CellData) => characterOf(cell).name

/** A book in two chapters, following its recordings. */
function book(): CellData[] {
  return [
    withTake(bookLine("v1", { context: "GEN 1:1", group: "GEN 1:1" }), { ms: 2000 }),
    withTake(withTake(bookLine("v2", { context: "GEN 1:2", group: "GEN 1:2" }), { ms: 1500 }), { ms: 4000, slot: MUSIC.slot }),
    withTake(bookLine("v3", { context: "GEN 2:1", group: "GEN 2:1" }), { ms: 2500, recordingsOffsetMs: 300 }),
  ]
}
const bookAudio = () =>
  fakeAudio({
    [rec("v1")]: { sec: 2, level: [0.95, 0.5] },
    [rec("v2")]: { sec: 1.5, level: 0.6 },
    [rec("v2", MUSIC.slot)]: { sec: 4, level: [0.5, 0.45, 0.2, 0.1] },
    [rec("v3")]: { sec: 2.5, level: [-0.4, 0.3, 0.2] },
  })

const FORMATS = ["wav-16-48k-mono", "wav-24-48k-mono", "wav-16-44k-stereo"] as const

async function everyWav(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const format of FORMATS) {
    const ep = episodeAudio()
    const byCharacter = await exportAudioByCharacter({
      cells: episode(), settings: undefined, resolveName, projectId: "p1", langCode: "ar", fileBase: "ep",
      timing: "source", tracks: [MAIN, VOICE2, MUSIC], clockLengthSec: 9, fetchBytes: ep.fetchBytes, decode: ep.decode, format,
    })
    for (const [k, v] of Object.entries(await zipHashes(byCharacter.blob))) out[`${format} by-character ${k}`] = v
    const ep2 = episodeAudio()
    const byLine = await exportAudioPerLine({
      cells: episode(), settings: undefined, resolveName, projectId: "p1", langCode: "ar", fileBase: "ep",
      timing: "source", tracks: [MAIN, VOICE2, MUSIC], format: "wav", audioFormat: format, fetchBytes: ep2.fetchBytes, decode: ep2.decode,
    })
    for (const [k, v] of Object.entries(await zipHashes(byLine.blob))) out[`${format} by-line-wav-box ${k}`] = v
    const ep3 = episodeAudio()
    const byLineRecordings = await exportAudioPerLine({
      cells: episode(), settings: undefined, resolveName, projectId: "p1", langCode: "ar", fileBase: "ep",
      timing: "recordings", tracks: [MAIN, VOICE2, MUSIC], format: "original", audioFormat: format, fetchBytes: ep3.fetchBytes, decode: ep3.decode,
    })
    for (const [k, v] of Object.entries(await zipHashes(byLineRecordings.blob))) out[`${format} by-line-heard ${k}`] = v
    const bk = bookAudio()
    const byChapter = await exportAudioByChapter({
      cells: book(), timing: "recordings", tracks: [MAIN, MUSIC], projectId: "p1", fetchBytes: bk.fetchBytes, decode: bk.decode, format,
    })
    for (const [k, v] of Object.entries(await zipHashes(byChapter.blob))) out[`${format} by-chapter ${k}`] = v
    for (const mode of ["separate-clips", "file-clip", "voice-clips", "voice-timeline"] as AudioAssemblyMode[]) {
      const eg = episodeAudio()
      const result = await assembleAudioEntries({
        cells: episode(), settings: undefined, projectId: "p1", fileSlug: "ep", langCode: "ar", mode, timing: "source",
        tracks: [MAIN, VOICE2, MUSIC], audioFormat: "wav", fetchBytes: eg.fetchBytes, decode: eg.decode, format, clockLengthSec: 9,
      })
      for (const e of result.entries) out[`${format} egress-${mode} ${e.name}`] = await blobHash(e.data)
    }
  }
  return out
}

describe("WAV exports are byte for byte what they were before MP3 was merged", () => {
  it("every file of every shape, in three WAV formats", async () => {
    const got = await everyWav()
    expect(got).toEqual(PINNED)
  })
})

// AQU-2488 (Sam, Nov 10): THE LIST'S OWN SHAPE, pinned so a change to it is
// made on purpose: its columns, in order, and one row, for every export kind
// (today's WAV). One list and one clock for all of them; By line's is the
// same with its WAV box ticked or not but for the files' endings.
async function firstRows(): Promise<Record<string, [string, string]>> {
  const rows = (text: string): [string, string] => {
    const [header, first] = text.split("\n")
    return [header, first]
  }
  const fromZip = async (blob: Blob) => rows(await (await JSZip.loadAsync(await blob.arrayBuffer())).file("manifest.csv")!.async("string"))
  const out: Record<string, [string, string]> = {}
  const shared = { cells: episode(), settings: undefined, resolveName, projectId: "p1", langCode: "ar", fileBase: "ep", timing: "source" as const, tracks: [MAIN, VOICE2, MUSIC] }
  const a = episodeAudio()
  out["By line"] = await fromZip((await exportAudioPerLine({ ...shared, format: "wav", fetchBytes: a.fetchBytes, decode: a.decode })).blob)
  const b = episodeAudio()
  out["By character"] = await fromZip((await exportAudioByCharacter({ ...shared, clockLengthSec: 9, fetchBytes: b.fetchBytes, decode: b.decode })).blob)
  const c = bookAudio()
  out["By chapter"] = await fromZip((await exportAudioByChapter({ cells: book(), timing: "recordings", tracks: [MAIN, MUSIC], projectId: "p1", fetchBytes: c.fetchBytes, decode: c.decode })).blob)
  for (const mode of ["separate-clips", "file-clip", "voice-clips", "voice-timeline"] as AudioAssemblyMode[]) {
    const e = episodeAudio()
    const result = await assembleAudioEntries({
      cells: episode(), settings: undefined, projectId: "p1", fileSlug: "ep", langCode: "ar", mode, timing: "source",
      tracks: [MAIN, VOICE2, MUSIC], audioFormat: "wav", fetchBytes: e.fetchBytes, decode: e.decode, clockLengthSec: 9,
    })
    out[`Data egress ${mode}`] = rows(await result.entries.find((x) => x.name === "manifest.csv")!.data.text())
  }
  return out
}

const CLIPS_HEADER = "file,track,line,character,start,end,start_seconds,end_seconds,source_start,source_end,source_start_seconds,source_end_seconds,cell_id,reference,piece,take,approved,note,also_lines"
const FILES_HEADER = "file,track,line,character,start,end,start_seconds,end_seconds,source_start,source_end,source_start_seconds,source_end_seconds,cell_id,reference,piece,take,approved,note"
const LIST_SHAPE: Record<string, [string, string]> = {
  "By line": [CLIPS_HEADER, "Target_audio/ep_ar_L0001_JESUS.wav,Target audio,1,JESUS,00:00:00.000,00:00:02.000,0,2,00:00:00.000,00:00:02.000,0,2,c1,,,audio-c1-1700000000-main-take.webm,no,,"],
  "By character": [FILES_HEADER, "ep_ar_JESUS.wav,Target audio,1,JESUS,00:00:00.000,00:00:02.000,0,2,00:00:00.000,00:00:02.000,0,2,c1,,,audio-c1-1700000000-main-take.webm,no,"],
  "By chapter": [FILES_HEADER, "GEN_1.wav,Target audio,1,NO_CHARACTER,00:00:00.000,00:00:02.000,0,2,,,,,v1,GEN 1:1,,audio-v1-1700000000-main-take.webm,no,"],
  "Data egress separate-clips": [CLIPS_HEADER, "Target_audio/L0001_NO_CHARACTER.wav,Target audio,1,NO_CHARACTER,00:00:00.000,00:00:02.000,0,2,00:00:00.000,00:00:02.000,0,2,c1,,,audio-c1-1700000000-main-take.webm,no,,"],
  "Data egress file-clip": [FILES_HEADER, "ep_all.wav,Target audio,1,NO_CHARACTER,00:00:00.000,00:00:02.000,0,2,00:00:00.000,00:00:02.000,0,2,c1,,,audio-c1-1700000000-main-take.webm,no,"],
  "Data egress voice-clips": [FILES_HEADER, "NO_CHARACTER.wav,Target audio,1,NO_CHARACTER,00:00:00.000,00:00:02.000,0,2,00:00:00.000,00:00:02.000,0,2,c1,,,audio-c1-1700000000-main-take.webm,no,"],
  "Data egress voice-timeline": [FILES_HEADER, "NO_CHARACTER_timeline.wav,Target audio,1,NO_CHARACTER,00:00:00.000,00:00:02.000,0,2,00:00:00.000,00:00:02.000,0,2,c1,,,audio-c1-1700000000-main-take.webm,no,"],
}

describe("the list's shape (AQU-2488, Sam, Nov 10)", () => {
  it("its columns in order, and one row, in every export kind", async () => {
    expect(await firstRows()).toEqual(LIST_SHAPE)
  })
})

const PINNED: Record<string, string> = {
  "wav-16-44k-stereo by-chapter GEN_1.wav": "781d38cd33a2c2f8",
  "wav-16-44k-stereo by-chapter GEN_2.wav": "86f3176718e056d1",
  "wav-16-44k-stereo by-chapter manifest.csv": "d8fd7b40166c2cd1",
  "wav-16-44k-stereo by-character ep_ar_JESUS.wav": "fba3e4e2ab9fe7a4",
  "wav-16-44k-stereo by-character ep_ar_Music.wav": "26d086eea03f91bd",
  "wav-16-44k-stereo by-character ep_ar_PETER.wav": "33fa8fa38e3a207a",
  "wav-16-44k-stereo by-character ep_ar_PETER_Voices_2.wav": "b51d1ea55e55d6a8",
  "wav-16-44k-stereo by-character manifest.csv": "43317b7ec0e83a10",
  "wav-16-44k-stereo by-line-heard Music/ep_ar_L0001_JESUS.webm": "9666f8a0917c8b01",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0001_JESUS.webm": "a491a6ee66c0cabb",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0002_PETER.wav": "b961eef6699f1592",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0003p1_JESUS.wav": "f52d2c875d63daca",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0003p2_JESUS.wav": "dcc13981df377864",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0004_PETER.wav": "ba9c8b7e50c43dec",
  "wav-16-44k-stereo by-line-heard Voices_2/ep_ar_L0004_PETER.webm": "d85924bc6bd3bdd0",
  "wav-16-44k-stereo by-line-heard manifest.csv": "765af91011d0916b",
  "wav-16-44k-stereo by-line-wav-box Music/ep_ar_L0001_JESUS.wav": "7f66c346c4e0f1bf",
  "wav-16-44k-stereo by-line-wav-box Target_audio/ep_ar_L0001_JESUS.wav": "47fe51f6382aef90",
  "wav-16-44k-stereo by-line-wav-box Target_audio/ep_ar_L0002_PETER.wav": "7e8d3f18d7a51940",
  "wav-16-44k-stereo by-line-wav-box Target_audio/ep_ar_L0003p1_JESUS.wav": "9839316dec32576a",
  "wav-16-44k-stereo by-line-wav-box Target_audio/ep_ar_L0003p2_JESUS.wav": "ff2dbcba6892c743",
  "wav-16-44k-stereo by-line-wav-box Target_audio/ep_ar_L0004_PETER.wav": "1fb2af82c4403f7e",
  "wav-16-44k-stereo by-line-wav-box Voices_2/ep_ar_L0004_PETER.wav": "0a149c9128ce10bc",
  "wav-16-44k-stereo by-line-wav-box manifest.csv": "6cd71a0e174faf1d",
  "wav-16-44k-stereo egress-file-clip ep_all.wav": "7cb583f2caadaf55",
  "wav-16-44k-stereo egress-file-clip manifest.csv": "875d1619ec81e182",
  "wav-16-44k-stereo egress-separate-clips Music/L0001_NO_CHARACTER.wav": "5ebe6e0e7d03505e",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0001_NO_CHARACTER.wav": "a542522db6fa1359",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0002_NO_CHARACTER.wav": "19a2181193a0d8fa",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0003p1_NO_CHARACTER.wav": "c2ac7aef5b272a32",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0003p2_NO_CHARACTER.wav": "116fb504772f4da9",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0004_NO_CHARACTER.wav": "6fc20790c7749e75",
  "wav-16-44k-stereo egress-separate-clips Voices_2/L0004_NO_CHARACTER.wav": "5a28c95b4a7bd863",
  "wav-16-44k-stereo egress-separate-clips manifest.csv": "1f7810688c846ed4",
  "wav-16-44k-stereo egress-voice-clips Music.wav": "76a919659bc5da48",
  "wav-16-44k-stereo egress-voice-clips NO_CHARACTER.wav": "35dad938e94a16af",
  "wav-16-44k-stereo egress-voice-clips NO_CHARACTER_Voices_2.wav": "892919fee32e30a5",
  "wav-16-44k-stereo egress-voice-clips manifest.csv": "a8ba408051b9f626",
  "wav-16-44k-stereo egress-voice-timeline Music_timeline.wav": "26d086eea03f91bd",
  "wav-16-44k-stereo egress-voice-timeline NO_CHARACTER_Voices_2_timeline.wav": "b51d1ea55e55d6a8",
  "wav-16-44k-stereo egress-voice-timeline NO_CHARACTER_timeline.wav": "b9ad59a17bb911b6",
  "wav-16-44k-stereo egress-voice-timeline manifest.csv": "138dfd6fae433e79",
  "wav-16-48k-mono by-chapter GEN_1.wav": "b1c84e48ef0fc85f",
  "wav-16-48k-mono by-chapter GEN_2.wav": "70d0ff47fcd47c7d",
  "wav-16-48k-mono by-chapter manifest.csv": "d8fd7b40166c2cd1",
  "wav-16-48k-mono by-character ep_ar_JESUS.wav": "16ffd2601a483fdb",
  "wav-16-48k-mono by-character ep_ar_Music.wav": "48db18e829839dd8",
  "wav-16-48k-mono by-character ep_ar_PETER.wav": "b5d38ab7ff6a281f",
  "wav-16-48k-mono by-character ep_ar_PETER_Voices_2.wav": "1f6a5ab2ace81f0f",
  "wav-16-48k-mono by-character manifest.csv": "43317b7ec0e83a10",
  "wav-16-48k-mono by-line-heard Music/ep_ar_L0001_JESUS.webm": "9666f8a0917c8b01",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0001_JESUS.webm": "a491a6ee66c0cabb",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0002_PETER.wav": "7d78dcd8e9660af7",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0003p1_JESUS.wav": "62fbcfb1af767ed3",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0003p2_JESUS.wav": "5508430bf24706ae",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0004_PETER.wav": "01a1f7d1eca4ee64",
  "wav-16-48k-mono by-line-heard Voices_2/ep_ar_L0004_PETER.webm": "d85924bc6bd3bdd0",
  "wav-16-48k-mono by-line-heard manifest.csv": "765af91011d0916b",
  "wav-16-48k-mono by-line-wav-box Music/ep_ar_L0001_JESUS.wav": "0f301ae0d0f78442",
  "wav-16-48k-mono by-line-wav-box Target_audio/ep_ar_L0001_JESUS.wav": "f1506171ab094768",
  "wav-16-48k-mono by-line-wav-box Target_audio/ep_ar_L0002_PETER.wav": "b9ede8c81815fa7b",
  "wav-16-48k-mono by-line-wav-box Target_audio/ep_ar_L0003p1_JESUS.wav": "03dbb8b9b71c5c4a",
  "wav-16-48k-mono by-line-wav-box Target_audio/ep_ar_L0003p2_JESUS.wav": "0c26ca94200127b4",
  "wav-16-48k-mono by-line-wav-box Target_audio/ep_ar_L0004_PETER.wav": "29cb74ca1f57f698",
  "wav-16-48k-mono by-line-wav-box Voices_2/ep_ar_L0004_PETER.wav": "247af561b9335b62",
  "wav-16-48k-mono by-line-wav-box manifest.csv": "6cd71a0e174faf1d",
  "wav-16-48k-mono egress-file-clip ep_all.wav": "1c2d190898de35da",
  "wav-16-48k-mono egress-file-clip manifest.csv": "875d1619ec81e182",
  "wav-16-48k-mono egress-separate-clips Music/L0001_NO_CHARACTER.wav": "3b866470e06d58eb",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0001_NO_CHARACTER.wav": "b35d9a06eeac84e1",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0002_NO_CHARACTER.wav": "9d66db84a823e153",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0003p1_NO_CHARACTER.wav": "533b2de5496cc0e0",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0003p2_NO_CHARACTER.wav": "5a1274798b7c52b3",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0004_NO_CHARACTER.wav": "4d44834d02980740",
  "wav-16-48k-mono egress-separate-clips Voices_2/L0004_NO_CHARACTER.wav": "2d68d5c51932d283",
  "wav-16-48k-mono egress-separate-clips manifest.csv": "1f7810688c846ed4",
  "wav-16-48k-mono egress-voice-clips Music.wav": "bca9a5c94ab15907",
  "wav-16-48k-mono egress-voice-clips NO_CHARACTER.wav": "daaa6e8b6f0ba41a",
  "wav-16-48k-mono egress-voice-clips NO_CHARACTER_Voices_2.wav": "d0bc41d13db92659",
  "wav-16-48k-mono egress-voice-clips manifest.csv": "a8ba408051b9f626",
  "wav-16-48k-mono egress-voice-timeline Music_timeline.wav": "48db18e829839dd8",
  "wav-16-48k-mono egress-voice-timeline NO_CHARACTER_Voices_2_timeline.wav": "1f6a5ab2ace81f0f",
  "wav-16-48k-mono egress-voice-timeline NO_CHARACTER_timeline.wav": "3cc701376565cdf6",
  "wav-16-48k-mono egress-voice-timeline manifest.csv": "138dfd6fae433e79",
  "wav-24-48k-mono by-chapter GEN_1.wav": "f71d005f8962ecd4",
  "wav-24-48k-mono by-chapter GEN_2.wav": "710d7dd03bf1d710",
  "wav-24-48k-mono by-chapter manifest.csv": "d8fd7b40166c2cd1",
  "wav-24-48k-mono by-character ep_ar_JESUS.wav": "2b3d83a06cd445d3",
  "wav-24-48k-mono by-character ep_ar_Music.wav": "eec1b92f995d7d25",
  "wav-24-48k-mono by-character ep_ar_PETER.wav": "4e3ac29a45bc8d4d",
  "wav-24-48k-mono by-character ep_ar_PETER_Voices_2.wav": "20640daf9e1463b9",
  "wav-24-48k-mono by-character manifest.csv": "43317b7ec0e83a10",
  "wav-24-48k-mono by-line-heard Music/ep_ar_L0001_JESUS.webm": "9666f8a0917c8b01",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0001_JESUS.webm": "a491a6ee66c0cabb",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0002_PETER.wav": "74129432981ab77b",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0003p1_JESUS.wav": "080dfffc234cc0bb",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0003p2_JESUS.wav": "d40f6b0d4bbabc3f",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0004_PETER.wav": "781073f8c9ca059f",
  "wav-24-48k-mono by-line-heard Voices_2/ep_ar_L0004_PETER.webm": "d85924bc6bd3bdd0",
  "wav-24-48k-mono by-line-heard manifest.csv": "765af91011d0916b",
  "wav-24-48k-mono by-line-wav-box Music/ep_ar_L0001_JESUS.wav": "24e4cf5222bba7e1",
  "wav-24-48k-mono by-line-wav-box Target_audio/ep_ar_L0001_JESUS.wav": "f6bc75c91dcc2f33",
  "wav-24-48k-mono by-line-wav-box Target_audio/ep_ar_L0002_PETER.wav": "cd734b46212d39c2",
  "wav-24-48k-mono by-line-wav-box Target_audio/ep_ar_L0003p1_JESUS.wav": "3c1063edcd9e47a5",
  "wav-24-48k-mono by-line-wav-box Target_audio/ep_ar_L0003p2_JESUS.wav": "dd93391972aa8f70",
  "wav-24-48k-mono by-line-wav-box Target_audio/ep_ar_L0004_PETER.wav": "ee2e2d72e7015083",
  "wav-24-48k-mono by-line-wav-box Voices_2/ep_ar_L0004_PETER.wav": "6355dd99710a2d3f",
  "wav-24-48k-mono by-line-wav-box manifest.csv": "6cd71a0e174faf1d",
  "wav-24-48k-mono egress-file-clip ep_all.wav": "c2f09675caae22ed",
  "wav-24-48k-mono egress-file-clip manifest.csv": "875d1619ec81e182",
  "wav-24-48k-mono egress-separate-clips Music/L0001_NO_CHARACTER.wav": "9e5f056bb36c9e16",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0001_NO_CHARACTER.wav": "924e68ad64e6c57b",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0002_NO_CHARACTER.wav": "3491bedb7790b2de",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0003p1_NO_CHARACTER.wav": "410bda296fcfeb91",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0003p2_NO_CHARACTER.wav": "50610bf59d1b627b",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0004_NO_CHARACTER.wav": "ab62e80898ac1bb1",
  "wav-24-48k-mono egress-separate-clips Voices_2/L0004_NO_CHARACTER.wav": "07456e56df2e1231",
  "wav-24-48k-mono egress-separate-clips manifest.csv": "1f7810688c846ed4",
  "wav-24-48k-mono egress-voice-clips Music.wav": "b49cc4d45d1e77c9",
  "wav-24-48k-mono egress-voice-clips NO_CHARACTER.wav": "bffa177fe47e630d",
  "wav-24-48k-mono egress-voice-clips NO_CHARACTER_Voices_2.wav": "d79340c716ef240b",
  "wav-24-48k-mono egress-voice-clips manifest.csv": "a8ba408051b9f626",
  "wav-24-48k-mono egress-voice-timeline Music_timeline.wav": "eec1b92f995d7d25",
  "wav-24-48k-mono egress-voice-timeline NO_CHARACTER_Voices_2_timeline.wav": "20640daf9e1463b9",
  "wav-24-48k-mono egress-voice-timeline NO_CHARACTER_timeline.wav": "68a9f7bdc0703267",
  "wav-24-48k-mono egress-voice-timeline manifest.csv": "138dfd6fae433e79",
}
