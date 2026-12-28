// AQU-2266: a LangQuest version of several cards, as every reader of a take
// has it: each card its own recording with no trims, the first the take and
// the rest its pieces. Heard whole, in card order, everywhere.
import { describe, expect, it, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { bookLine, MAIN, withCutTake, withTake } from "@/lib/export/as-heard/test-lines"
import { asHeardTracks, buildAsHeardList } from "@/lib/export/as-heard/list"
import { measureTakes } from "@/lib/export/as-heard/run"
import { previewAudioByCharacter } from "@/lib/export/audio-by-character"
import { fileHasAudio } from "@/lib/audio/file-has-audio"
import { takeRows } from "@/lib/audio/take-groups"
import { takePlayWindow } from "@/lib/audio/kept-window"
import { takeLevelsOf } from "@/lib/audio/take-level"
import { resolveTargetPieces } from "@/lib/audio/track-audio"
import { buildLayerSchedule } from "@/lib/audio/play-queue-layers"
import { buildProgramme } from "@/lib/timeline/programme"
import { buildTimelineLayout } from "@/lib/timeline/layout"
import { cellAudioVotes, pieceTrimLimitsMs, selectedPieceIds, type AudioAttachmentOut, type CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { langquestAudioId } from "./plan"

// The MP3 encoder's file, which nothing here writes with.
vi.mock("@/lib/export/audio-format/mp3-lame", () => ({ lameLevelScale: () => 1 }))

const CELL = "4f9c2a1e-7b3d-5e6f-8a9b-0c1d2e3f4a5b"
// Not in alphabetical order, so sorting by id shows.
const [A, B, C] = ["zz", "mm", "aa"].map((hash) => langquestAudioId(CELL, "take-1", { hash }))
const url = (id: string) => `frontier-audio://${id}.wav`
type Att = Partial<AudioAttachmentOut>
const card = (id: string, ms: number, more: Att = {}): Att => ({
  audioId: id, url: url(id), slot: "recording", durationMs: ms, label: "LangQuest v1", role: "dub",
  ...(id === A ? {} : { pieceOf: A }), ...more,
})
const lineOf = (atts: Att[], id = CELL): CellData => ({
  ...bookLine(id),
  selectedAudioId: atts[0].audioId, selectedBySlot: { recording: atts[0].audioId! },
  attachments: Object.fromEntries(atts.map((a) => [a.audioId, { type: "audio", ...a }])),
}) as unknown as CellData
const cards = () => [card(A, 500), card(B, 700), card(C, 900)]
const opts = { standInLenSec: () => 2 }

describe("the order a version's cards play in", () => {
  it("card order, whatever has been trimmed", () => {
    const line = lineOf([card(A, 500, { trimStartMs: 300 }), card(B, 700, { trimStartMs: 100 }), card(C, 900)])
    expect(resolveTargetPieces(line).map((p) => p.audioId)).toEqual([A, B, C])
  })

  it("the takes list has it as one take in card order", () => {
    expect(takeRows(cards() as AudioAttachmentOut[]).map((r) => r.pieces.map((p) => p.audioId))).toEqual([[A, B, C]])
  })

  it("a card cut in two, or replaced by a new recording, keeps its place", () => {
    const cut = card("audio-x-1-cut.wav", 500, { url: url(A), pieceOf: A, trimStartMs: 250 })
    const replaced = card("audio-x-2-clean.wav", 700, { pieceOf: A, cardTs: 2 })
    const atts = [card(A, 500, { cardTs: 1, trimEndMs: 250 }), card(C, 900, { cardTs: 3 }), cut, replaced]
    const line = lineOf(atts)
    expect(selectedPieceIds(line.attachments, A)).toEqual([A, cut.audioId, replaced.audioId, C])
  })

  it("a cut take's pieces still come in clip order", () => {
    const line = withCutTake(bookLine("a"), 4000, [{ trimStartMs: 2000, trimEndMs: 4000 }, { trimStartMs: 0, trimEndMs: 2000 }])
    expect(resolveTargetPieces(line).map((p) => line.attachments![p.audioId].trimStartMs)).toEqual([0, 2000])
  })
})

describe("one card measured on its own recording", () => {
  it("another card limits neither its trim, its window nor its level", () => {
    const line = lineOf([card(A, 500, { trimEndMs: 400, gainDb: -6 }), card(B, 700), card(C, 900)])
    const atts = line.attachments as unknown as Record<string, AudioAttachmentOut>
    expect(pieceTrimLimitsMs(atts, B)).toEqual({ minStartMs: null, maxEndMs: null })
    expect(takePlayWindow(line.attachments, A)).toEqual({ start: null, end: 0.4 })
    expect(takePlayWindow(line.attachments, B)).toBeNull()
    expect(takeLevelsOf(line.attachments, A, 0.5)).toEqual(takeLevelsOf(lineOf([card(A, 500, { trimEndMs: 400, gainDb: -6 })]).attachments, A, 0.5))
  })
})

describe("following the recordings", () => {
  it("the line lasts as long as every card, and each plays from its own recording in turn", () => {
    const lines = [lineOf(cards()), withTake(bookLine("next"), { ms: 1000 })]
    const prog = buildProgramme(lines, opts)
    expect(prog.slots.map((s) => [s.startSec, s.slotLenSec])).toEqual([[0, 2.1], [2.1, 1]])
    const [slot] = prog.slots
    expect(slot.targetPieces).toBeUndefined()
    expect(slot.targetWindow).toEqual({ start: 0, end: 0.5 })
    const rest = buildLayerSchedule(prog, lines).layers.filter((l) => l.cellId === CELL)
    expect(rest.map((l) => [l.audioId, l.url, l.startSec])).toEqual([[B, url(B), 0.5], [C, url(C), 1.2]])
  })

  it("the timeline draws each card where it plays, and moves it between its neighbours", () => {
    const line = lineOf(cards())
    const layout = buildTimelineLayout("audioFirst", [line], [line], null, opts)
    const at = (id: string) => {
      const g = layout.targetGeom(line, line.attachments![id], id)!
      return [g.start, g.end].map((s) => Math.round(s * 1000) / 1000)
    }
    expect([A, B, C].map(at)).toEqual([[0, 0.5], [0.5, 1.2], [1.2, 2.1]])
    expect(layout.takeRole(line, B)).toBe("main")
    expect(layout.moveBounds(line, line.attachments![B], B)).toMatchObject({ floorSec: 0, ceilSec: 1.2 })
    // Dropped 0.3 s later: a pause of that long before it, nothing else.
    expect(layout.retimeAnchorSec(line, line.attachments![B], 0.8, B)).toBeCloseTo(0.3)
  })

  it("a cut take with a piece the Station saved over plays that piece's own recording", () => {
    const line = withCutTake(bookLine("a"), 4000, [{ trimStartMs: 0, trimEndMs: 2000 }, { trimStartMs: 2000, trimEndMs: 4000 }])
    const second = resolveTargetPieces(line)[1].audioId
    line.attachments![second].url = url("audio-a-9-clean")
    const prog = buildProgramme([line], opts)
    expect(prog.slots[0].slotLenSec).toBe(4)
    expect(buildLayerSchedule(prog, [line]).layers).toMatchObject([{ url: url("audio-a-9-clean"), startSec: 2, window: { start: 2, end: 4 } }])
  })

  it("a cut take in one recording is still one joined clip", () => {
    const line = withCutTake(bookLine("a"), 4000, [{ trimStartMs: 0, trimEndMs: 2000 }, { trimStartMs: 2000, trimEndMs: 4000 }])
    const [slot] = buildProgramme([line], opts).slots
    expect(slot.targetPieces).toHaveLength(2)
    expect(slot.ownPieces).toBeUndefined()
    expect(slot.layers).toBeUndefined()
  })
})

describe("exports", () => {
  it("every card is written, in order, numbered as the take's pieces", () => {
    const lines = [lineOf(cards()), withTake(bookLine("next"), { ms: 1000 })]
    const list = buildAsHeardList({ cells: lines, timing: "recordings", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.audioId, c.url, c.startSec, c.piece, c.pieces]).slice(0, 3)).toEqual([
      [A, url(A), 0, 1, 3], [B, url(B), 0.5, 2, 3], [C, url(C), 1.2, 3, 3],
    ])
    expect(list.clips).toHaveLength(4)
    expect(list.totalSec).toBeCloseTo(3.1)
  })

  it("only approved: each card on its own votes", () => {
    const [a, b, c] = cards()
    const lines = [lineOf([{ ...a, validatorCount: 1 }, { ...b, validatorCount: 0 }, { ...c, validatorCount: 1 }])]
    const list = buildAsHeardList({ cells: lines, timing: "recordings", tracks: [MAIN], onlyApproved: true })
    expect(list.clips.map((x) => x.withheld ?? false)).toEqual([false, true, false])
  })

  it("the by-character preview counts one recording as long as all its cards", () => {
    const [row] = previewAudioByCharacter([lineOf(cards())], undefined, undefined, "recordings", asHeardTracks([], "Target audio"))
    expect(row).toMatchObject({ clipCount: 1, missingCount: 0, totalDurationMs: 2100 })
  })
})

describe("counted as recorded", () => {
  it("the line has audio, and is validated only when every card is", () => {
    const entry = (votes: number[]): CellAudioEntry => ({
      attachments: Object.fromEntries(cards().map((c, i) => [c.audioId, { ...c, validatorCount: votes[i] }])) as Record<string, AudioAttachmentOut>,
      selectedBySlot: { recording: A }, selectedAudioId: A, selectedGeneratedVoiceAudioId: null, audioTimings: {},
    })
    expect(cellAudioVotes(entry([1, 1, 0]))).toBe(0)
    expect(cellAudioVotes(entry([1, 2, 1]))).toBe(1)
    expect(fileHasAudio(new Map([[CELL, entry([0, 0, 0])]]), null)).toBe(true)
  })
})

describe("an export of a version whose card order an older server can't tell", () => {
  it("is left out and named, never written in a wrong order", async () => {
    const io = { projectId: "p", fetchBytes: async () => new Uint8Array(1), decode: async () => new Float32Array(1) }
    const measure = (line: CellData) => measureTakes({ cells: [line], tracks: [MAIN], timing: "recordings" }, io)
    const known = lineOf(cards())
    expect(await measure(known)).toEqual({ cells: [known], unreadable: [] })
    // The second card was saved over: it is listed last, by when that was.
    const replaced = lineOf([card(A, 500), card(C, 900), card("audio-x-2-new.wav", 700)])
    const { cells: [line], unreadable } = await measure(replaced)
    expect(unreadable).toEqual([expect.objectContaining({ cellId: CELL, audioId: A })])
    expect(resolveTargetPieces(line)).toEqual([])
  })
})
