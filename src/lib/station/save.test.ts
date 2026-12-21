import { beforeEach, describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({ attach: [] as unknown[], place: [] as unknown[], remove: [] as unknown[], even: [] as unknown[], measure: [] as unknown[], gain: [] as unknown[] }))
vi.mock("@/lib/audio/upload", () => ({
  buildAudioId: (seed: string) => `audio-${seed}`,
  uploadCellAudio: vi.fn(async (a: { audioId: string }) => ({ audioId: a.audioId, ext: "wav", url: `frontier-audio://${a.audioId}.wav` })),
  deleteCellAudio: vi.fn(async () => {}),
}))
vi.mock("@/lib/audio/bytes-cache", async () => ({
  ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
  audioCachePutBlob: vi.fn(async () => {}) }))
const overlays = vi.hoisted(() => ({ trim: [] as Array<Record<string, unknown>> }))
vi.mock("@/lib/audio/audio-attachments-bus", () => ({
  injectOptimisticAudioAttachment: vi.fn(),
  injectOptimisticAudioTrim: vi.fn((_f: string, _c: string, att: Record<string, unknown>) => overlays.trim.push(att)),
  notifyAudioAttachmentsChanged: vi.fn(),
}))
// The meter, off the page (loudness-client.ts): held here so a test can
// keep it busy and see the save not wait for it.
const meter = vi.hoisted(() => ({ gate: null as Promise<void> | null }))
vi.mock("@/lib/audio/loudness-client", async () => {
  const { measureLoudness } = await import("@/lib/audio/loudness")
  return {
    loudnessClient: () => ({
      measure: async (channels: Float32Array[], rate: number) => {
        if (meter.gate) await meter.gate
        return measureLoudness(channels, rate)
      },
    }),
  }
})
vi.mock("@/lib/sync/events-emit", () => ({
  emitCellAudioAttach: vi.fn(async (x: unknown) => (calls.attach.push(x), "ev")),
  emitCellAudioPlace: vi.fn(async (x: unknown) => (calls.place.push(x), "ev")),
  emitCellAudioRemove: vi.fn(async (x: unknown) => (calls.remove.push(x), "ev")),
  emitCellAudioGain: vi.fn(async (x: unknown) => (calls.gain.push(x), "ev")),
  emitCellAudioEven: vi.fn(async (x: unknown) => (calls.even.push(x), "ev")),
  emitCellAudioMeasure: vi.fn(async (x: unknown) => (calls.measure.push(x), "ev")),
}))

import { historyReady, historyView, matchingSteps, redoLast, registerStepKinds, resetHistoryForTests, setHistoryScope, undoLast } from "@/lib/history/history"
import { clearHistoryStoreForTests } from "@/lib/history/history-store"
import { takeStepHandlers } from "@/lib/history/take-steps"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import { saveStationVersion, type VersionPlacement } from "./save"

const base: VersionPlacement = {
  fileId: "f",
  cellId: "c331",
  fromAudioId: "t2.webm",
  slot: "recording",
  label: "Take 2",
  trimStartMs: null,
  trimEndMs: 2500,
  targetOffsetMs: 120,
  recordingsOffsetMs: null,
  selectedBefore: "t2.webm",
}

describe("Save as new version", () => {
  beforeEach(() => {
    calls.attach.length = 0
    calls.place.length = 0
    calls.remove.length = 0
    calls.even.length = 0
    calls.measure.length = 0
    calls.gain.length = 0
  })

  // AQU-2668: the new version keeps the take's volume line (carried through
  // the edits onto its own clock by the caller), in the same step.
  it("carries the volume line to the new version", async () => {
    const line = [{ atMs: 0, db: 0 }, { atMs: 500, db: -6 }]
    const res = await saveStationVersion({
      projectId: "p",
      samples: new Float32Array(48000),
      rate: 48000,
      placements: [{ ...base, level: { gainDb: -3, fadeInMs: null, fadeOutMs: null, gainPoints: line } }, { ...base, cellId: "c316", fromAudioId: "t1.webm" }],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
    })
    expect(calls.gain).toEqual([expect.objectContaining({ cellId: "c331", audioId: res.audioIds[0], gainDb: -3, gainPoints: line })])
  })

  // AQU-2664 review M3: an evened-out take's new version stays evened out,
  // and its new audio is measured (it is in memory already).
  it("carries the evening out to the new version and measures its audio", async () => {
    const tone = Float32Array.from({ length: 48000 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / 48000))
    const res = await saveStationVersion({
      projectId: "p",
      samples: tone,
      rate: 48000,
      placements: [{ ...base, evenTargetLufs: -16 }, { ...base, cellId: "c316", fromAudioId: "t1.webm" }],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
    })
    expect(calls.even).toEqual([expect.objectContaining({ cellId: "c331", audioId: res.audioIds[0], evenTargetLufs: -16 })])
    await vi.waitFor(() => expect(calls.measure).toHaveLength(2))
    const m = calls.measure[0] as { loudness: { loudnessLufs: number; truePeakDb: number }; audioId: string }
    expect(m.audioId).toBe(res.audioIds[0])
    expect(m.loudness.truePeakDb).toBeCloseTo(-20, 1)
    expect(m.loudness.loudnessLufs).toBeLessThan(-10)
    // Shown on the page at once, not only after the outbox flushes.
    await vi.waitFor(() => expect(overlays.trim.some((o) => o.audioId === res.audioIds[0] && typeof o.loudnessLufs === "number")).toBe(true))
  })

  // AQU-2836: the upload is stall-timed with retries of seconds, and Cancel
  // pressed as it finishes attaches nothing.
  it("uploads with a stall-timed fetch and second-long retries, and a cancelled save attaches nothing", async () => {
    const { uploadCellAudio, deleteCellAudio } = await import("@/lib/audio/upload")
    const abort = new AbortController()
    vi.mocked(uploadCellAudio).mockImplementationOnce(async (a) => {
      abort.abort()
      return { audioId: a.audioId, ext: "wav", url: `frontier-audio://${a.audioId}.wav`, sizeBytes: 1 }
    })
    await expect(saveStationVersion({
      projectId: "p", samples: new Float32Array(4800), rate: 48000,
      placements: [base], author: "ana", getSyncToken: async () => "jwt", where: { fileId: "f" },
      signal: abort.signal,
    })).rejects.toThrow("cancelled")
    const args = vi.mocked(uploadCellAudio).mock.calls.at(-1)![0]
    expect(args.signal).toBe(abort.signal)
    expect(args.retryDelaysMs).toEqual([2_000, 5_000])
    expect(typeof args.fetchFn).toBe("function")
    expect(calls.attach).toHaveLength(0)
    expect(deleteCellAudio).toHaveBeenCalled()
  })

  // Re-check S3: the save never waits for the meter; it measures after.
  it("finishes without waiting for the meter, which runs after it", async () => {
    let open: () => void = () => {}
    meter.gate = new Promise<void>((r) => { open = r })
    try {
      const res = await saveStationVersion({
        projectId: "p", samples: new Float32Array(48000).fill(0.1), rate: 48000,
        placements: [base], author: "ana", getSyncToken: async () => "jwt", where: { fileId: "f" },
      })
      expect(res.audioIds).toHaveLength(1)
      expect(calls.measure).toHaveLength(0)
      open()
      await vi.waitFor(() => expect(calls.measure).toHaveLength(1))
    } finally {
      meter.gate = null
    }
  })

  it("attaches the new version on each line, pointing back at the take it replaces, keeping track, name, trim and place", async () => {
    const res = await saveStationVersion({
      projectId: "p",
      samples: new Float32Array(48000),
      rate: 48000,
      placements: [base, { ...base, cellId: "c316", fromAudioId: "t1.webm", trimEndMs: null, targetOffsetMs: null }],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
    })
    expect(res.audioIds).toEqual(["audio-c331.wav", "audio-c316.wav"])
    expect(calls.attach[0]).toMatchObject({ cellId: "c331", referenceAudioId: "t2.webm", label: "Take 2", slot: "recording", trimEndMs: 2500, durationMs: 1000 })
    expect(calls.attach[1]).toMatchObject({ cellId: "c316", referenceAudioId: "t1.webm", url: "frontier-audio://audio-c331.wav" })
    expect(calls.place).toHaveLength(1)
    expect(calls.remove).toHaveLength(0)
  })

  // Item 30: each line's attach carries what changed and where it went, for
  // the History row ("Version 2 saved: a part deleted · used on line 331").
  it("records what the version changed and the lines it goes on, on every line's attach", async () => {
    const changes = { kinds: ["deleted" as const, "inserted" as const], usedOn: ["c331", "c316"] }
    await saveStationVersion({
      projectId: "p",
      samples: new Float32Array(4800),
      rate: 48000,
      placements: [base, { ...base, cellId: "c316", fromAudioId: "t1.webm" }],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
      changes,
    })
    expect(calls.attach).toHaveLength(2)
    for (const a of calls.attach) expect(a).toMatchObject({ versionChanges: changes })
  })

  it("replaces a piece of a split take in place, as a piece (Q6)", async () => {
    await saveStationVersion({
      projectId: "p",
      samples: new Float32Array(4800),
      rate: 48000,
      placements: [{ ...base, fromAudioId: "piece2.webm", pieceOf: "t3.webm" }],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
    })
    expect(calls.attach[0]).toMatchObject({ pieceOf: "t3.webm" })
    expect(calls.remove[0]).toMatchObject({ audioId: "piece2.webm" })
  })

  it("Save saves over the take: the take it replaces goes in the same step, and the attach says so (Nov 2)", async () => {
    const changes = { kinds: ["deleted" as const], usedOn: ["c331", "c316"] }
    await saveStationVersion({
      projectId: "p",
      samples: new Float32Array(4800),
      rate: 48000,
      placements: [base, { ...base, cellId: "c316", fromAudioId: "t1.webm" }],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
      changes,
      mode: "over",
    })
    expect(calls.attach).toHaveLength(2)
    for (const a of calls.attach) expect(a).toMatchObject({ label: "Take 2", versionChanges: { ...changes, over: true } })
    expect(calls.remove.map((r) => (r as { audioId: string }).audioId)).toEqual(["t2.webm", "t1.webm"])
  })

  // Found in the Nov 2 browser check: Undo after a plain Save said "Undid:
  // Save a new version".
  it("names the Undo step by what Save did: over the take, or a new version", async () => {
    resetHistoryForTests()
    setHistoryScope("p", "ana")
    const args = {
      projectId: "p",
      samples: new Float32Array(4800),
      rate: 48000,
      placements: [base],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
    }
    await saveStationVersion({ ...args, mode: "over" })
    expect(historyView().nextUndo?.labelKey).toBe("editor.history.stepStationSaveOver")
    await saveStationVersion({ ...args, placements: [base, { ...base, cellId: "c316" }], mode: "new" })
    expect(historyView().nextUndo?.labelKey).toBe("editor.history.stepStationVersion")
    resetHistoryForTests()
  })

  // AQU-2492 (review, Nov 9), findings 4 and 8: the step that removes the
  // take Save replaced names the new version (its Undo never hands the slot
  // back to it) and who had approved the old take (only an approval given
  // after the Undo stops the Redo).
  it("the removal in Save's step names the new version and who had approved the old take", async () => {
    resetHistoryForTests()
    setHistoryScope("p", "ana")
    const res = await saveStationVersion({
      projectId: "p",
      samples: new Float32Array(4800),
      rate: 48000,
      placements: [{ ...base, approvedBy: ["ben"] }],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
      mode: "over",
    })
    const named = matchingSteps((kind, data) => {
      const d = data as { audioId?: string; replacedBy?: string; approvedBy?: Record<string, string[]> }
      return kind === "take.remove" && d.audioId === "t2.webm" && d.replacedBy === res.audioIds[0] && d.approvedBy?.["t2.webm"]?.join() === "ben"
    })
    expect(named.undo).toHaveLength(1)
    resetHistoryForTests()
  })

  // AQU-2492 (review, round 2): Save over a piece of a cut take notes, on
  // both halves of its step, the stretch of its recording the replaced piece
  // played, which the new piece stands for: its Undo and Redo are then held
  // to the rule that no two pieces of a take play one stretch.
  it("Save over a piece notes the stretch it replaced, for its Undo and its Redo", async () => {
    resetHistoryForTests()
    setHistoryScope("p", "bob")
    const stretch = { pieceOf: "t1.webm", url: "frontier-audio://t1.webm", startMs: 1000, endMs: 4000 }
    const res = await saveStationVersion({
      projectId: "p",
      samples: new Float32Array(4800),
      rate: 48000,
      placements: [{ ...base, fromAudioId: "p2.webm", pieceOf: "t1.webm", replacedStretch: stretch }],
      author: "bob",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
      mode: "over",
    })
    const added = matchingSteps((kind, data) => {
      const d = data as { audioId?: string; replaces?: string; stretches?: Record<string, unknown> }
      return kind === "take.add" && d.audioId === res.audioIds[0] && d.replaces === "p2.webm" && JSON.stringify(d.stretches?.[res.audioIds[0]]) === JSON.stringify(stretch)
    })
    const removed = matchingSteps((kind, data) => {
      const d = data as { audioId?: string; stretches?: Record<string, unknown> }
      return kind === "take.remove" && d.audioId === "p2.webm" && JSON.stringify(d.stretches?.["p2.webm"]) === JSON.stringify(stretch)
    })
    expect(added.undo).toHaveLength(1)
    expect(removed.undo).toHaveLength(1)
    resetHistoryForTests()
  })

  it("Save as new version keeps the original", async () => {
    await saveStationVersion({
      projectId: "p",
      samples: new Float32Array(4800),
      rate: 48000,
      placements: [base],
      author: "ana",
      getSyncToken: async () => "jwt",
      where: { fileId: "f" },
      changes: { kinds: ["deleted"], usedOn: ["c331"] },
      mode: "new",
    })
    expect(calls.remove).toHaveLength(0)
    expect(calls.attach[0]).not.toMatchObject({ versionChanges: { over: true } })
  })

  // AQU-2493 (review, Nov 9): Undo of a save on one piece of a cut take left
  // both the old piece and the new one on the line: taking the new piece away
  // was skipped as "changed since", because its take still held the pieces
  // that were there all along.
  describe("Undo of a save on one piece of a cut take", () => {
    type Takes = Record<string, Partial<CodexCellAttachment>>
    /** A line's takes, with the workspace's own reads and writes over them. */
    async function world(takes: Takes) {
      // AQU-2541: approvals read from the takes, as the workspace reads them.
      const approvedByOthers = (_c: string, id: string, except?: readonly string[]) =>
        (takes[id] && !takes[id].isDeleted ? (takes[id].validators ?? []) : []).find((v) => v !== "ana" && !except?.includes(v)) ?? null
      resetHistoryForTests()
      await clearHistoryStoreForTests()
      registerStepKinds(
        takeStepHandlers({
          readTake: (_c, id) => (takes[id] && !takes[id].isDeleted ? (takes[id] as CodexCellAttachment) : null),
          selectedIn: () => "t3.webm",
          applyTrim: async () => {},
          applyPlace: async () => {},
          cut: async () => true,
          uncut: async () => {},
          select: async (_c, _slot, id) => {
            if (id) takes[id] = { ...takes[id], isDeleted: false }
          },
          remove: async (_c, id) => {
            takes[id] = { ...takes[id], isDeleted: true }
          },
          rename: async () => {},
          approvedByOthers,
          liveGroup: (_c, id) => {
            const group = takes[id]?.pieceOf ?? id
            return Object.keys(takes).filter((k) => !takes[k].isDeleted && (takes[k].pieceOf ?? k) === group)
          },
        }),
      )
      setHistoryScope("p", "ana")
      await historyReady()
    }
    const live = (takes: Takes) => Object.keys(takes).filter((k) => !takes[k].isDeleted).sort()
    const savePiece = (piece: VersionPlacement) =>
      saveStationVersion({ projectId: "p", samples: new Float32Array(4800), rate: 48000, placements: [piece], author: "ana", getSyncToken: async () => "jwt", where: { fileId: "f" }, mode: "over" })

    it("takes the new piece away and brings the old one back; Redo swaps them again", async () => {
      const takes: Takes = { "t3.webm": { slot: "recording", trimEndMs: 2500 }, "piece2.webm": { slot: "recording", pieceOf: "t3.webm", trimStartMs: 2500 } }
      await world(takes)
      const res = await savePiece({ ...base, fromAudioId: "piece2.webm", pieceOf: "t3.webm", selectedBefore: "t3.webm", otherPieces: ["t3.webm"] })
      // What the save's events did to the line.
      takes[res.audioIds[0]] = { slot: "recording", pieceOf: "t3.webm" }
      takes["piece2.webm"] = { ...takes["piece2.webm"], isDeleted: true }

      expect((await undoLast())?.outcome).toEqual({ kind: "done" })
      expect(live(takes)).toEqual(["piece2.webm", "t3.webm"])
      expect((await redoLast())?.outcome).toEqual({ kind: "done" })
      expect(live(takes)).toEqual([res.audioIds[0], "t3.webm"].sort())
      resetHistoryForTests()
    })

    it("the same for the take's first piece, which the other pieces are named after", async () => {
      const takes: Takes = { "t3.webm": { slot: "recording", trimEndMs: 2500 }, "piece2.webm": { slot: "recording", pieceOf: "t3.webm", trimStartMs: 2500 } }
      await world(takes)
      const res = await savePiece({ ...base, fromAudioId: "t3.webm", pieceOf: "t3.webm", selectedBefore: "t3.webm", otherPieces: ["piece2.webm"] })
      takes[res.audioIds[0]] = { slot: "recording", pieceOf: "t3.webm" }
      takes["t3.webm"] = { ...takes["t3.webm"], isDeleted: true }

      expect((await undoLast())?.outcome).toEqual({ kind: "done" })
      expect(live(takes)).toEqual(["piece2.webm", "t3.webm"])
      resetHistoryForTests()
    })

    it("still leaves the new piece alone when it was cut again since the save", async () => {
      const takes: Takes = { "t3.webm": { slot: "recording", trimEndMs: 2500 }, "piece2.webm": { slot: "recording", pieceOf: "t3.webm", trimStartMs: 2500 } }
      await world(takes)
      const res = await savePiece({ ...base, fromAudioId: "piece2.webm", pieceOf: "t3.webm", selectedBefore: "t3.webm", otherPieces: ["t3.webm"] })
      takes[res.audioIds[0]] = { slot: "recording", pieceOf: "t3.webm" }
      takes["piece2.webm"] = { ...takes["piece2.webm"], isDeleted: true }
      // Someone cut the saved piece in two.
      takes["piece3.wav"] = { slot: "recording", pieceOf: "t3.webm" }

      // AQU-2541: and so the old piece stays gone too: both halves or neither.
      expect((await undoLast())?.outcome).toEqual({ kind: "skipped", reason: "changed" })
      expect(live(takes)).toContain(res.audioIds[0])
      expect(live(takes)).toContain("piece3.wav")
      expect(live(takes)).not.toContain("piece2.webm")
      resetHistoryForTests()
    })

    // AQU-2541: someone else approved the saved piece. Its half is held, and
    // the old piece's with it, or both would play the same audio.
    it("someone else approved the saved piece: neither half is undone", async () => {
      const takes: Takes = { "t3.webm": { slot: "recording", trimEndMs: 2500 }, "piece2.webm": { slot: "recording", pieceOf: "t3.webm", trimStartMs: 2500 } }
      await world(takes)
      const res = await savePiece({ ...base, fromAudioId: "piece2.webm", pieceOf: "t3.webm", selectedBefore: "t3.webm", otherPieces: ["t3.webm"], approvedBy: [], replacedStretch: { pieceOf: "t3.webm", url: null, startMs: 2500, endMs: null } })
      takes[res.audioIds[0]] = { slot: "recording", pieceOf: "t3.webm", validators: ["carol"] }
      takes["piece2.webm"] = { ...takes["piece2.webm"], isDeleted: true }

      expect((await undoLast())?.outcome).toEqual({ kind: "skipped", reason: "approved", by: "carol" })
      expect(live(takes)).toEqual([res.audioIds[0], "t3.webm"].sort())
      resetHistoryForTests()
    })

    // Finding 4: a Save over a WHOLE take, as the Station writes it (its
    // delete notes the old take's stretch too). Carol approved the new take:
    // the Undo still brings the old take back beside it.
    it("a Save over a whole take: the old take comes back beside the approved new one", async () => {
      const takes: Takes = { "t2.webm": { slot: "recording", url: "frontier-audio://t2.webm", durationMs: 4000 } }
      await world(takes)
      const res = await savePiece({ ...base, approvedBy: [], replacedStretch: { pieceOf: "t2.webm", url: "frontier-audio://t2.webm", startMs: 0, endMs: 4000 } })
      takes[res.audioIds[0]] = { slot: "recording", validators: ["carol"] }
      takes["t2.webm"] = { ...takes["t2.webm"], isDeleted: true }

      expect((await undoLast())?.outcome).toEqual({ kind: "done", partial: { skipped: 1 } })
      expect(live(takes)).toEqual([res.audioIds[0], "t2.webm"].sort())
      resetHistoryForTests()
    })

    // A Save used on two lines: the open line's take was a piece, the other
    // line's a whole take. Carol approved the new piece: only the piece
    // line's two halves are held; the other line is undone.
    it("a Save on two lines holds only the piece line's halves together", async () => {
      const takes: Takes = {
        "t3.webm": { slot: "recording", trimEndMs: 2500 },
        "piece2.webm": { slot: "recording", pieceOf: "t3.webm", trimStartMs: 2500 },
        "t1.webm": { slot: "recording", url: "frontier-audio://t1.webm", durationMs: 3000 },
      }
      await world(takes)
      const res = await saveStationVersion({
        projectId: "p", samples: new Float32Array(4800), rate: 48000, author: "ana", getSyncToken: async () => "jwt", where: { fileId: "f" }, mode: "over",
        placements: [
          { ...base, fromAudioId: "piece2.webm", pieceOf: "t3.webm", selectedBefore: "t3.webm", otherPieces: ["t3.webm"], approvedBy: [], replacedStretch: { pieceOf: "t3.webm", url: null, startMs: 2500, endMs: null } },
          { ...base, cellId: "c316", fromAudioId: "t1.webm", selectedBefore: "t1.webm", approvedBy: [], replacedStretch: { pieceOf: "t1.webm", url: "frontier-audio://t1.webm", startMs: 0, endMs: 3000 } },
        ],
      })
      const [piece, other] = res.audioIds
      takes[piece] = { slot: "recording", pieceOf: "t3.webm", validators: ["carol"] }
      takes[other] = { slot: "recording" }
      takes["piece2.webm"] = { ...takes["piece2.webm"], isDeleted: true }
      takes["t1.webm"] = { ...takes["t1.webm"], isDeleted: true }

      expect((await undoLast())?.outcome).toEqual({ kind: "done", partial: { skipped: 2 } })
      // The piece line as the Save left it; the other line as before it.
      expect(live(takes)).toEqual([piece, "t1.webm", "t3.webm"].sort())
      resetHistoryForTests()
    })
  })
})
