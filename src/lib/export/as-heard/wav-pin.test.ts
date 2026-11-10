// AQU-2488 / AQU-2489 (Nov 9): WAV EXPORTS ARE BYTE FOR BYTE WHAT THEY WERE
// before sam/export-formats (MP3) was merged into this branch. Every file of
// every shape — Mix (By chapter, split), Stems (By character), Clips (By
// line, both ways), Data egress's four shapes — in today's WAV and in two
// other WAVs (24-bit, 44.1 kHz stereo), hashed on d4cbfb599, BEFORE the
// merge. The hashes are of each entry's bytes (a zip's own header carries the
// time it was made), the list files included.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { assembleAudioEntries, type AudioAssemblyMode } from "@/lib/export/audio-assembly"
import { MAIN, MUSIC, VOICE2, bookLine, fakeAudio, takeId, timedLine, withCutTake, withTake } from "./test-lines"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)
const MAIN_NAMED = { ...MAIN, name: "Español (M)" }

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
    for (const [k, v] of Object.entries(await zipHashes(byLine.blob))) out[`${format} by-line-vendor ${k}`] = v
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

// AQU-2488 (third review, Nov 10): WITH THE WAV BOX TICKED, BY LINE'S NAMES
// ARE DEV'S. One project run through dev's own `exportAudioPerLine` (48cf9166a,
// unpacked beside this tree, the same fixture, the same fake recordings) and
// through this branch's: names in three scripts, a run of "_", a dot at a
// name's end, an id in a name, a line nobody cast, and three tracks (one named
// in Arabic). Every entry's name, every WAV's bytes and manifest.csv's first
// nine columns are what dev wrote.
const NAMES_CAST = ["José", "موسى", "Peter_ (the rock)", "Peter Jr.", null, "MARY-a89dec11-d60e-48c1-9f6e-0123456789ab"]
const NAMES_TRACKS = [MAIN_NAMED, { ...VOICE2, id: "trk-v2", slot: "trk-v2" }, { ...VOICE2, id: "trk-ar", slot: "trk-ar", name: "مسار" }]
function namesCells(): CellData[] {
  return NAMES_CAST.map((_, i) => {
    let cell = withTake(timedLine(`n${i + 1}`, i * 2, i * 2 + 1.5), { ms: 1000 })
    if (i === 0) cell = withTake(cell, { ms: 800, slot: "trk-v2" })
    if (i === 1) cell = withTake(cell, { ms: 600, slot: "trk-ar" })
    return cell
  })
}
const namesAudio = () =>
  fakeAudio({
    ...Object.fromEntries(NAMES_CAST.map((_, i) => [rec(`n${i + 1}`), { sec: 1, level: 0.1 * (i + 1) }])),
    [rec("n1", "trk-v2")]: { sec: 0.8, level: -0.2 },
    [rec("n2", "trk-ar")]: { sec: 0.6, level: 0.3 },
  })

/** What dev's `exportAudioPerLine` wrote for that project, WAV box ticked. */
const DEV_NAMED: Record<string, string> = {
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0001_Jos.wav": "10bcc433c0040ebf",
  "Voices_2/Serm_n_d_t_Ep._3._ar_L0001_Jos.wav": "7526a12372a4f6f4",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0002_unnamed.wav": "5851f63f2a0340df",
  "unnamed/Serm_n_d_t_Ep._3._ar_L0002_unnamed.wav": "d584680a52db501e",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0003_Peter__the_rock.wav": "9d51a9105f6b497f",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0004_Peter_Jr..wav": "da43384f8f9f9a42",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0005_NO_CHARACTER.wav": "df3a00cad4064a85",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0006_MARY.wav": "d0f7bece15d1201c",
}
const DEV_NAMED_MANIFEST = [
  "file,track,line,character,start,end,start_seconds,end_seconds,cell_id",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0001_Jos.wav,Español (M),1,José,00:00:00.000,00:00:01.500,0,1.5,n1",
  "Voices_2/Serm_n_d_t_Ep._3._ar_L0001_Jos.wav,Voices 2,1,José,00:00:00.000,00:00:01.500,0,1.5,n1",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0002_unnamed.wav,Español (M),2,موسى,00:00:02.000,00:00:03.500,2,3.5,n2",
  "unnamed/Serm_n_d_t_Ep._3._ar_L0002_unnamed.wav,مسار,2,موسى,00:00:02.000,00:00:03.500,2,3.5,n2",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0003_Peter__the_rock.wav,Español (M),3,Peter_ (the rock),00:00:04.000,00:00:05.500,4,5.5,n3",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0004_Peter_Jr..wav,Español (M),4,Peter Jr.,00:00:06.000,00:00:07.500,6,7.5,n4",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0005_NO_CHARACTER.wav,Español (M),5,(no character assigned),00:00:08.000,00:00:09.500,8,9.5,n5",
  "Espa_ol_M/Serm_n_d_t_Ep._3._ar_L0006_MARY.wav,Español (M),6,MARY-a89dec11-d60e-48c1-9f6e-0123456789ab,00:00:10.000,00:00:11.500,10,11.5,n6",
]

describe("with the WAV box ticked, By line's names are dev's (AQU-2488, third review)", () => {
  it("every file's and folder's name, every WAV's bytes, and the list's first nine columns", async () => {
    const audio = namesAudio()
    const result = await exportAudioPerLine({
      cells: namesCells(), settings: undefined, resolveName: (cell) => NAMES_CAST[Number(cell.id.slice(1)) - 1], projectId: "p1",
      langCode: "ar", fileBase: "Sermón d'été: Ep. 3.", timing: "source", tracks: NAMES_TRACKS, format: "wav",
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const hashes = await zipHashes(result.blob)
    const { "manifest.csv": _manifest, ...wavs } = hashes
    expect(wavs).toEqual(DEV_NAMED)
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const manifest = (await zip.file("manifest.csv")!.async("string")).trim().split("\n")
    expect(manifest.map((row) => row.split(",").slice(0, 9).join(","))).toEqual(DEV_NAMED_MANIFEST)
  })
})

const PINNED: Record<string, string> = {
  "wav-16-44k-stereo by-chapter GEN_1.wav": "781d38cd33a2c2f8",
  "wav-16-44k-stereo by-chapter GEN_2.wav": "86f3176718e056d1",
  "wav-16-44k-stereo by-chapter manifest.csv": "f7275902c5eb017a",
  "wav-16-44k-stereo by-character ep_ar_JESUS.wav": "fba3e4e2ab9fe7a4",
  "wav-16-44k-stereo by-character ep_ar_Music.wav": "26d086eea03f91bd",
  "wav-16-44k-stereo by-character ep_ar_PETER.wav": "33fa8fa38e3a207a",
  "wav-16-44k-stereo by-character ep_ar_PETER_Voices_2.wav": "b51d1ea55e55d6a8",
  "wav-16-44k-stereo by-character manifest.csv": "84c7d0a74dba2cf5",
  "wav-16-44k-stereo by-line-heard Music/ep_ar_L0001_JESUS.webm": "9666f8a0917c8b01",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0001_JESUS.webm": "a491a6ee66c0cabb",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0002_PETER.wav": "b961eef6699f1592",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0003p1_JESUS.wav": "f52d2c875d63daca",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0003p2_JESUS.wav": "dcc13981df377864",
  "wav-16-44k-stereo by-line-heard Target_audio/ep_ar_L0004_PETER.wav": "ba9c8b7e50c43dec",
  "wav-16-44k-stereo by-line-heard Voices_2/ep_ar_L0004_PETER.webm": "d85924bc6bd3bdd0",
  "wav-16-44k-stereo by-line-heard manifest.csv": "551db50509bc1fd1",
  "wav-16-44k-stereo by-line-vendor Music/ep_ar_L0001_JESUS.wav": "7f66c346c4e0f1bf",
  "wav-16-44k-stereo by-line-vendor Target_audio/ep_ar_L0001_JESUS.wav": "47fe51f6382aef90",
  "wav-16-44k-stereo by-line-vendor Target_audio/ep_ar_L0002_PETER.wav": "7e8d3f18d7a51940",
  "wav-16-44k-stereo by-line-vendor Target_audio/ep_ar_L0003p1_JESUS.wav": "9839316dec32576a",
  "wav-16-44k-stereo by-line-vendor Target_audio/ep_ar_L0003p2_JESUS.wav": "ff2dbcba6892c743",
  "wav-16-44k-stereo by-line-vendor Target_audio/ep_ar_L0004_PETER.wav": "1fb2af82c4403f7e",
  "wav-16-44k-stereo by-line-vendor Voices_2/ep_ar_L0004_PETER.wav": "0a149c9128ce10bc",
  "wav-16-44k-stereo by-line-vendor manifest.csv": "1f5a7940c99f0e4b",
  "wav-16-44k-stereo egress-file-clip ep_all.wav": "7cb583f2caadaf55",
  "wav-16-44k-stereo egress-file-clip manifest.csv": "2da4d46cacc37099",
  "wav-16-44k-stereo egress-separate-clips Music/L0001_NO_CHARACTER.wav": "5ebe6e0e7d03505e",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0001_NO_CHARACTER.wav": "a542522db6fa1359",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0002_NO_CHARACTER.wav": "19a2181193a0d8fa",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0003p1_NO_CHARACTER.wav": "c2ac7aef5b272a32",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0003p2_NO_CHARACTER.wav": "116fb504772f4da9",
  "wav-16-44k-stereo egress-separate-clips Target_audio/L0004_NO_CHARACTER.wav": "6fc20790c7749e75",
  "wav-16-44k-stereo egress-separate-clips Voices_2/L0004_NO_CHARACTER.wav": "5a28c95b4a7bd863",
  "wav-16-44k-stereo egress-separate-clips manifest.csv": "ee46db714ee009c1",
  "wav-16-44k-stereo egress-voice-clips Music.wav": "76a919659bc5da48",
  "wav-16-44k-stereo egress-voice-clips NO_CHARACTER.wav": "35dad938e94a16af",
  "wav-16-44k-stereo egress-voice-clips NO_CHARACTER_Voices_2.wav": "892919fee32e30a5",
  "wav-16-44k-stereo egress-voice-clips manifest.csv": "27d341101dbf1b6a",
  "wav-16-44k-stereo egress-voice-timeline Music_timeline.wav": "26d086eea03f91bd",
  "wav-16-44k-stereo egress-voice-timeline NO_CHARACTER_Voices_2_timeline.wav": "b51d1ea55e55d6a8",
  "wav-16-44k-stereo egress-voice-timeline NO_CHARACTER_timeline.wav": "b9ad59a17bb911b6",
  "wav-16-44k-stereo egress-voice-timeline manifest.csv": "467de9c972e6fd9e",
  "wav-16-48k-mono by-chapter GEN_1.wav": "b1c84e48ef0fc85f",
  "wav-16-48k-mono by-chapter GEN_2.wav": "70d0ff47fcd47c7d",
  "wav-16-48k-mono by-chapter manifest.csv": "f7275902c5eb017a",
  "wav-16-48k-mono by-character ep_ar_JESUS.wav": "16ffd2601a483fdb",
  "wav-16-48k-mono by-character ep_ar_Music.wav": "48db18e829839dd8",
  "wav-16-48k-mono by-character ep_ar_PETER.wav": "b5d38ab7ff6a281f",
  "wav-16-48k-mono by-character ep_ar_PETER_Voices_2.wav": "1f6a5ab2ace81f0f",
  "wav-16-48k-mono by-character manifest.csv": "84c7d0a74dba2cf5",
  "wav-16-48k-mono by-line-heard Music/ep_ar_L0001_JESUS.webm": "9666f8a0917c8b01",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0001_JESUS.webm": "a491a6ee66c0cabb",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0002_PETER.wav": "7d78dcd8e9660af7",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0003p1_JESUS.wav": "62fbcfb1af767ed3",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0003p2_JESUS.wav": "5508430bf24706ae",
  "wav-16-48k-mono by-line-heard Target_audio/ep_ar_L0004_PETER.wav": "01a1f7d1eca4ee64",
  "wav-16-48k-mono by-line-heard Voices_2/ep_ar_L0004_PETER.webm": "d85924bc6bd3bdd0",
  "wav-16-48k-mono by-line-heard manifest.csv": "551db50509bc1fd1",
  "wav-16-48k-mono by-line-vendor Music/ep_ar_L0001_JESUS.wav": "0f301ae0d0f78442",
  "wav-16-48k-mono by-line-vendor Target_audio/ep_ar_L0001_JESUS.wav": "f1506171ab094768",
  "wav-16-48k-mono by-line-vendor Target_audio/ep_ar_L0002_PETER.wav": "b9ede8c81815fa7b",
  "wav-16-48k-mono by-line-vendor Target_audio/ep_ar_L0003p1_JESUS.wav": "03dbb8b9b71c5c4a",
  "wav-16-48k-mono by-line-vendor Target_audio/ep_ar_L0003p2_JESUS.wav": "0c26ca94200127b4",
  "wav-16-48k-mono by-line-vendor Target_audio/ep_ar_L0004_PETER.wav": "29cb74ca1f57f698",
  "wav-16-48k-mono by-line-vendor Voices_2/ep_ar_L0004_PETER.wav": "247af561b9335b62",
  "wav-16-48k-mono by-line-vendor manifest.csv": "1f5a7940c99f0e4b",
  "wav-16-48k-mono egress-file-clip ep_all.wav": "1c2d190898de35da",
  "wav-16-48k-mono egress-file-clip manifest.csv": "2da4d46cacc37099",
  "wav-16-48k-mono egress-separate-clips Music/L0001_NO_CHARACTER.wav": "3b866470e06d58eb",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0001_NO_CHARACTER.wav": "b35d9a06eeac84e1",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0002_NO_CHARACTER.wav": "9d66db84a823e153",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0003p1_NO_CHARACTER.wav": "533b2de5496cc0e0",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0003p2_NO_CHARACTER.wav": "5a1274798b7c52b3",
  "wav-16-48k-mono egress-separate-clips Target_audio/L0004_NO_CHARACTER.wav": "4d44834d02980740",
  "wav-16-48k-mono egress-separate-clips Voices_2/L0004_NO_CHARACTER.wav": "2d68d5c51932d283",
  "wav-16-48k-mono egress-separate-clips manifest.csv": "ee46db714ee009c1",
  "wav-16-48k-mono egress-voice-clips Music.wav": "bca9a5c94ab15907",
  "wav-16-48k-mono egress-voice-clips NO_CHARACTER.wav": "daaa6e8b6f0ba41a",
  "wav-16-48k-mono egress-voice-clips NO_CHARACTER_Voices_2.wav": "d0bc41d13db92659",
  "wav-16-48k-mono egress-voice-clips manifest.csv": "27d341101dbf1b6a",
  "wav-16-48k-mono egress-voice-timeline Music_timeline.wav": "48db18e829839dd8",
  "wav-16-48k-mono egress-voice-timeline NO_CHARACTER_Voices_2_timeline.wav": "1f6a5ab2ace81f0f",
  "wav-16-48k-mono egress-voice-timeline NO_CHARACTER_timeline.wav": "3cc701376565cdf6",
  "wav-16-48k-mono egress-voice-timeline manifest.csv": "467de9c972e6fd9e",
  "wav-24-48k-mono by-chapter GEN_1.wav": "f71d005f8962ecd4",
  "wav-24-48k-mono by-chapter GEN_2.wav": "710d7dd03bf1d710",
  "wav-24-48k-mono by-chapter manifest.csv": "f7275902c5eb017a",
  "wav-24-48k-mono by-character ep_ar_JESUS.wav": "2b3d83a06cd445d3",
  "wav-24-48k-mono by-character ep_ar_Music.wav": "eec1b92f995d7d25",
  "wav-24-48k-mono by-character ep_ar_PETER.wav": "4e3ac29a45bc8d4d",
  "wav-24-48k-mono by-character ep_ar_PETER_Voices_2.wav": "20640daf9e1463b9",
  "wav-24-48k-mono by-character manifest.csv": "84c7d0a74dba2cf5",
  "wav-24-48k-mono by-line-heard Music/ep_ar_L0001_JESUS.webm": "9666f8a0917c8b01",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0001_JESUS.webm": "a491a6ee66c0cabb",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0002_PETER.wav": "74129432981ab77b",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0003p1_JESUS.wav": "080dfffc234cc0bb",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0003p2_JESUS.wav": "d40f6b0d4bbabc3f",
  "wav-24-48k-mono by-line-heard Target_audio/ep_ar_L0004_PETER.wav": "781073f8c9ca059f",
  "wav-24-48k-mono by-line-heard Voices_2/ep_ar_L0004_PETER.webm": "d85924bc6bd3bdd0",
  "wav-24-48k-mono by-line-heard manifest.csv": "551db50509bc1fd1",
  "wav-24-48k-mono by-line-vendor Music/ep_ar_L0001_JESUS.wav": "24e4cf5222bba7e1",
  "wav-24-48k-mono by-line-vendor Target_audio/ep_ar_L0001_JESUS.wav": "f6bc75c91dcc2f33",
  "wav-24-48k-mono by-line-vendor Target_audio/ep_ar_L0002_PETER.wav": "cd734b46212d39c2",
  "wav-24-48k-mono by-line-vendor Target_audio/ep_ar_L0003p1_JESUS.wav": "3c1063edcd9e47a5",
  "wav-24-48k-mono by-line-vendor Target_audio/ep_ar_L0003p2_JESUS.wav": "dd93391972aa8f70",
  "wav-24-48k-mono by-line-vendor Target_audio/ep_ar_L0004_PETER.wav": "ee2e2d72e7015083",
  "wav-24-48k-mono by-line-vendor Voices_2/ep_ar_L0004_PETER.wav": "6355dd99710a2d3f",
  "wav-24-48k-mono by-line-vendor manifest.csv": "1f5a7940c99f0e4b",
  "wav-24-48k-mono egress-file-clip ep_all.wav": "c2f09675caae22ed",
  "wav-24-48k-mono egress-file-clip manifest.csv": "2da4d46cacc37099",
  "wav-24-48k-mono egress-separate-clips Music/L0001_NO_CHARACTER.wav": "9e5f056bb36c9e16",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0001_NO_CHARACTER.wav": "924e68ad64e6c57b",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0002_NO_CHARACTER.wav": "3491bedb7790b2de",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0003p1_NO_CHARACTER.wav": "410bda296fcfeb91",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0003p2_NO_CHARACTER.wav": "50610bf59d1b627b",
  "wav-24-48k-mono egress-separate-clips Target_audio/L0004_NO_CHARACTER.wav": "ab62e80898ac1bb1",
  "wav-24-48k-mono egress-separate-clips Voices_2/L0004_NO_CHARACTER.wav": "07456e56df2e1231",
  "wav-24-48k-mono egress-separate-clips manifest.csv": "ee46db714ee009c1",
  "wav-24-48k-mono egress-voice-clips Music.wav": "b49cc4d45d1e77c9",
  "wav-24-48k-mono egress-voice-clips NO_CHARACTER.wav": "bffa177fe47e630d",
  "wav-24-48k-mono egress-voice-clips NO_CHARACTER_Voices_2.wav": "d79340c716ef240b",
  "wav-24-48k-mono egress-voice-clips manifest.csv": "27d341101dbf1b6a",
  "wav-24-48k-mono egress-voice-timeline Music_timeline.wav": "eec1b92f995d7d25",
  "wav-24-48k-mono egress-voice-timeline NO_CHARACTER_Voices_2_timeline.wav": "20640daf9e1463b9",
  "wav-24-48k-mono egress-voice-timeline NO_CHARACTER_timeline.wav": "68a9f7bdc0703267",
  "wav-24-48k-mono egress-voice-timeline manifest.csv": "467de9c972e6fd9e",
}
