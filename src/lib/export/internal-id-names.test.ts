// AQU-1461: no internal id may reach a delivered audio-export filename.
//
// Covers the guard itself and all three segments the ticket named as candidate
// sources, through the real exporters rather than the helper alone — the bug was
// a name travelling from project data into a zip entry, so the regression has to
// be pinned where that journey ends.
import { describe, it, expect } from "vitest"
import JSZip from "jszip"

import { isInternalIdName, stripInternalIds } from "./internal-id-names"
import {
  characterIdentity,
  exportAudioByCharacter,
  UNNAMED_CHARACTER_KEY,
  UNNAMED_CHARACTER_LABEL,
} from "./audio-by-character"
import { exportAudioPerLine, type ExportPerLineArgs } from "./audio-per-line"
import { asHeardTracks } from "./as-heard/list"
import { fileNamePart } from "./as-heard/write"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

/** The id Jade's export actually shipped, completed to a full UUID. */
const REPORTED_ID = "a89dec11-d60e-48c1-9f3a-7b2c4d5e6f70"

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "", group: "",
    type: "cue", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

const audioCell = (id: string, startTime: number) =>
  cell({
    id,
    startTime,
    endTime: startTime + 1,
    selectedAudioId: `${id}-take`,
    attachments: { [`${id}-take`]: { url: `frontier-audio://${id}-take.wav`, type: "audio/wav", durationMs: 1000 } },
  })

/** AQU-2488: the exports are written from the list of what plays when; a
 *  dubbing episode follows its source. One second of audio per recording. */
const io = {
  projectId: "p1",
  timing: "source" as const,
  fetchBytes: async () => new Uint8Array([1, 2, 3, 4]),
  decode: async () => new Float32Array(48000).fill(0.1),
}

/** The audio entries of a zip (the list beside them, manifest.csv, apart). */
const audioNames = async (blob: Blob): Promise<string[]> =>
  Object.keys((await JSZip.loadAsync(await blob.arrayBuffer())).files).filter((n) => !n.endsWith(".csv") && !n.endsWith("/"))

describe("stripInternalIds", () => {
  it("leaves a name with no id in it byte-identical", () => {
    // The whole point of the guard being narrow: every export that already
    // produced readable names must be unchanged.
    for (const name of ["episode-101", "JESUS", "Mary Magdalene", "Target audio", "ACT_2", "a89dec11"]) {
      expect(stripInternalIds(name)).toBe(name)
    }
  })

  it("keeps the readable part of a name that merely contains an id", () => {
    expect(stripInternalIds(`episode-101-${REPORTED_ID}`)).toBe("episode-101")
    expect(stripInternalIds(`${REPORTED_ID}-episode-101`)).toBe("episode-101")
    expect(stripInternalIds(`ep ${REPORTED_ID} 101`)).toBe("ep_101")
  })

  it("empties a name that is nothing but an id, in any case", () => {
    expect(stripInternalIds(REPORTED_ID)).toBe("")
    expect(stripInternalIds(REPORTED_ID.toUpperCase())).toBe("")
    expect(isInternalIdName(REPORTED_ID)).toBe(true)
    expect(isInternalIdName("JESUS")).toBe(false)
    // An empty name is not an id — it has its own fallbacks already.
    expect(isInternalIdName("")).toBe(false)
  })

  it("does not depend on call order", () => {
    // A global regex carries `lastIndex` between calls; a hit must not make the
    // next miss answer wrongly.
    expect(isInternalIdName(REPORTED_ID)).toBe(true)
    expect(stripInternalIds("JESUS")).toBe("JESUS")
    expect(isInternalIdName(REPORTED_ID)).toBe(true)
  })
})

describe("the character segment (AQU-1461 candidate 2)", () => {
  const idNamedVoice: ProjectTtsSettings = {
    voices: [{ id: REPORTED_ID, name: REPORTED_ID }],
    castAssignments: { c1: REPORTED_ID },
  }

  it("reads a voice named by its id as an uncast line, not as a character", () => {
    const identity = characterIdentity(cell({ id: "c1" }), idNamedVoice)
    expect(identity.name).toBe(UNNAMED_CHARACTER_LABEL)
    // Still grouped by the voice, so two id-named voices stay two tracks.
    expect(identity.key).toBe(REPORTED_ID)
  })

  it("still names a properly named cast voice after the character", () => {
    const named: ProjectTtsSettings = {
      voices: [{ id: REPORTED_ID, name: "Mary" }],
      castAssignments: { c1: REPORTED_ID },
    }
    expect(characterIdentity(cell({ id: "c1" }), named).name).toBe("Mary")
  })

  // AQU-2488 (review, Nov 9): file names come from `fileNamePart` now (the
  // old character key is gone), which strips an id the same way.
  it("strips an id that rode in on part of a name", () => {
    expect(fileNamePart(`MARY-${REPORTED_ID}`)).toBe("MARY")
    expect(fileNamePart("JESUS")).toBe("JESUS")
  })

  it("ships no UUID in the character export's entry names", async () => {
    const result = await exportAudioByCharacter({ cells: [audioCell("c1", 1)], settings: idNamedVoice, langCode: "swh", ...io })
    const names = await audioNames(result.blob)
    expect(names).toEqual([`swh_${UNNAMED_CHARACTER_KEY}.wav`])
    expect(names.join()).not.toContain("a89dec11")
    // …nor in the list beside them, where the character is the same one word.
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const manifest = await zip.file("manifest.csv")!.async("string")
    expect(manifest.split("\n")[1].split(",").slice(0, 3)).toEqual([`swh_${UNNAMED_CHARACTER_KEY}.wav`, "1", UNNAMED_CHARACTER_KEY])
  })
})

describe("the file-name segment (AQU-1461 candidate 1)", () => {
  // AQU-2488: a clip's file is named `<file>_<lang>_L<line>_<CHARACTER>`; the
  // file segment is the file's display name, checked here through the export.
  const perLine = (over: Partial<ExportPerLineArgs>) =>
    exportAudioPerLine({ cells: [audioCell("c1", 1)], settings: undefined, langCode: "swh", resolveName: () => "JESUS", ...io, ...over })

  it("drops a stem that is nothing but an id rather than shipping it", async () => {
    expect(await audioNames((await perLine({ fileBase: REPORTED_ID })).blob)).toEqual(["swh_L0001_JESUS.wav"])
  })

  it("keeps the readable part of a stem that contains an id", async () => {
    expect(await audioNames((await perLine({ fileBase: `episode-101-${REPORTED_ID}` })).blob)).toEqual(["episode-101_swh_L0001_JESUS.wav"])
  })

  it("leaves an ordinary stem untouched", async () => {
    expect(await audioNames((await perLine({ fileBase: "episode-101" })).blob)).toEqual(["episode-101_swh_L0001_JESUS.wav"])
  })

  it("ships no UUID in the per-line export's entry names", async () => {
    const result = await perLine({ fileBase: REPORTED_ID, resolveName: undefined })
    const names = await audioNames(result.blob)
    expect(names).toContain(`swh_L0001_${UNNAMED_CHARACTER_KEY}.wav`)
    expect(names.join()).not.toContain("a89dec11")
  })

  it("also keeps the id out of the character export's stem", async () => {
    const result = await exportAudioByCharacter({
      cells: [audioCell("c1", 1)],
      settings: { voices: [{ id: "v-mary", name: "Mary" }], castAssignments: { c1: "v-mary" } },
      langCode: "swh",
      fileBase: `episode-101-${REPORTED_ID}`,
      ...io,
    })
    expect(await audioNames(result.blob)).toEqual(["episode-101_swh_Mary.wav"])
  })
})

describe("the track-folder segment (AQU-1461 candidate 3)", () => {
  // AQU-2488: By line writes one folder per track when more than one track
  // has a recording in the export. A line with a take on every track, so every
  // track's folder is in the zip.
  const OTHER_ID = "b1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d"
  const onEveryTrack = (trackIds: string[]): CellData => {
    const base = audioCell("c1", 1)
    const attachments = { ...base.attachments }
    const selectedBySlot: Record<string, string> = {}
    for (const id of trackIds) {
      attachments[`c1-${id}`] = { url: `frontier-audio://c1-${id}.wav`, type: "audio/wav", slot: id, durationMs: 1000 }
      selectedBySlot[id] = `c1-${id}`
    }
    return { ...base, attachments, selectedBySlot }
  }
  const foldersFor = async (tracks: { id: string; name: string }[]): Promise<string[]> => {
    const result = await exportAudioPerLine({
      cells: [onEveryTrack(tracks.map((t) => t.id))],
      settings: undefined,
      langCode: "swh",
      tracks: asHeardTracks([
        { id: "target-audio", kind: "target-audio", name: "Target audio" },
        ...tracks.map((t) => ({ ...t, kind: "audio" })),
      ]),
      ...io,
    })
    return (await audioNames(result.blob)).map((n) => n.split("/")[0])
  }

  it("never names a folder after an id", async () => {
    const folders = await foldersFor([
      { id: "t1", name: REPORTED_ID },
      { id: "t2", name: `Spanish-${REPORTED_ID}` },
    ])
    expect(folders).toEqual(["Target_audio", "track", "Spanish"])
    expect(fileNamePart(REPORTED_ID, "track")).toBe("track")
  })

  it("still de-duplicates once ids are stripped", async () => {
    // Two tracks whose names differ only by their id collapse to one readable
    // name, and the second must not silently overwrite the first's folder.
    const folders = await foldersFor([
      { id: "t1", name: `Audio-${REPORTED_ID}` },
      { id: "t2", name: `Audio-${OTHER_ID}` },
      { id: "t3", name: REPORTED_ID },
      { id: "t4", name: OTHER_ID },
    ])
    expect(folders).toEqual(["Target_audio", "Audio", "Audio_2", "track", "track_2"])
  })
})
