// Sam, Dec 11: the old "Import an audio VTT" timebase correction, made when a
// file is linked with a reference. Made-up lines only: a file authored at 24
// fps against a 23.976 reference runs every time 1.001 too small.
import { beforeEach, describe, expect, it } from "vitest"
import { historyReady, registerStepKinds, resetHistoryForTests, setHistoryScope, undoLast, redoLast, historyView } from "@/lib/history/history"
import { clearHistoryStoreForTests } from "@/lib/history/history-store"
import {
  correctTimebaseOnLink,
  withLandedTimes,
  planLinkTimebase,
  timebaseNotice,
  timebaseStepHandlers,
  type LineTiming,
  type RecordedTimebase,
  type TimebaseLine,
  type TimebaseStepContext,
} from "./timebase-on-link"

const WORDS = ["Get out.", "Better hope.", "Impressive.", "I'll pay you double.", "It can't wait.", "Don't worry, Rabbi.", "I see him.", "No.",
  "Where are you going?", "Come with me.", "Not today.", "We need water.", "Who sent you?", "Listen to me.", "Stay here.", "Look at that."]
const reference: TimebaseLine[] = Array.from({ length: 160 }, (_, i) => {
  const start = 30 + i * 6.25
  return { id: `s${i}`, startTime: start, endTime: start + 1.5, original: `${WORDS[i % WORDS.length]} ${i}` }
})
const slow = (sec: number) => Math.round((sec / 1.001) * 1000) / 1000
/** The same lines authored at 24 fps. */
const wrongSpeed = (): TimebaseLine[] =>
  reference.map((s, i) => ({ id: `h${i}`, startTime: slow(s.startTime!), endTime: slow(s.endTime!), original: s.original }))
const aligned = (): TimebaseLine[] => reference.map((s, i) => ({ ...s, id: `h${i}` }))

/** A file in memory: its lines' times (ms), its record, and who may move them. */
function fakeFile(lines: TimebaseLine[], opts: { may?: boolean; recorded?: RecordedTimebase | null } = {}) {
  const times = new Map<string, LineTiming>(lines.map((l) => [l.id, { startMs: Math.round(l.startTime! * 1000), endMs: Math.round(l.endTime! * 1000) }]))
  const state = { recorded: opts.recorded ?? null, retimes: 0, may: opts.may ?? true, refuse: new Set<string>() }
  const ctx: TimebaseStepContext = {
    mayMoveTimes: () => state.may,
    readTiming: (id) => times.get(id) ?? null,
    retime: async (_fileId, moves) => {
      state.retimes += 1
      for (const m of moves) if (!state.refuse.has(m.cellId)) times.set(m.cellId, { startMs: m.startMs, endMs: m.endMs })
      return new Set([...state.refuse].filter((id) => moves.some((m) => m.cellId === id)))
    },
    writeTimebase: async (_fileId, tb) => { state.recorded = tb },
  }
  const now = (): TimebaseLine[] => lines.map((l) => ({ ...l, startTime: times.get(l.id)!.startMs / 1000, endTime: times.get(l.id)!.endMs / 1000 }))
  return { times, state, ctx, now }
}

beforeEach(async () => {
  resetHistoryForTests()
  await clearHistoryStoreForTests()
  setHistoryScope("p1", "sam")
  await historyReady()
})

describe("timebase correction on linking", () => {
  it("corrects a wrong-speed file once, onto the reference's times, recording what the import recorded", async () => {
    const lines = wrongSpeed()
    const f = fakeFile(lines)
    const out = await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: null }, f.ctx)
    expect(out?.complete).toBe(true)
    const plan = out?.plan
    expect(plan?.verdict.scale).toBeCloseTo(1.001, 6)
    expect(plan?.moves).toHaveLength(160)
    expect(f.state.recorded).toEqual(plan!.timebase)
    expect(f.state.recorded?.scale).toBeCloseTo(1.001, 6)
    // The last line is back on its reference within a millisecond (it was ~1 s early).
    expect(Math.abs(f.times.get("h159")!.startMs - reference[159].startTime! * 1000)).toBeLessThanOrEqual(1)
    expect(historyView().undoSteps).toHaveLength(1)

    // Never twice: the record is there, and the times now measure aligned.
    expect(await correctTimebaseOnLink({ fileId: "dub", lines: f.now(), referenceLines: reference, recorded: f.state.recorded }, f.ctx)).toBeNull()
    expect(planLinkTimebase({ lines: f.now(), referenceLines: reference, recorded: null })).toBeNull()
    expect(f.state.retimes).toBe(1)
    expect(historyView().undoSteps).toHaveLength(1)
  })

  it("is one step: Undo puts every time and the record back, Redo corrects again", async () => {
    const lines = wrongSpeed()
    const f = fakeFile(lines)
    const off = registerStepKinds(timebaseStepHandlers(f.ctx))
    const original = new Map(f.times)
    await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: null }, f.ctx)
    const corrected = new Map(f.times)
    expect((await undoLast())?.outcome.kind).toBe("done")
    expect(f.times).toEqual(original)
    expect(f.state.recorded).toBeNull()
    expect((await redoLast())?.outcome.kind).toBe("done")
    expect(f.times).toEqual(corrected)
    expect(f.state.recorded?.scale).toBeCloseTo(1.001, 6)
    off()
  })

  it("Undo leaves a line moved since where it was moved", async () => {
    const lines = wrongSpeed()
    const f = fakeFile(lines)
    const off = registerStepKinds(timebaseStepHandlers(f.ctx))
    await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: null }, f.ctx)
    f.times.set("h3", { startMs: 1, endMs: 2 })
    const r = await undoLast()
    expect(r?.outcome).toEqual({ kind: "done", partial: { skipped: 1 } })
    expect(f.times.get("h3")).toEqual({ startMs: 1, endMs: 2 })
    expect(f.times.get("h4")!.startMs).toBe(Math.round(lines[4].startTime! * 1000))
    off()
  })

  it("a refusal part-way keeps the lines that moved as one Undo step, recorded so they are never scaled twice", async () => {
    const lines = wrongSpeed()
    const f = fakeFile(lines)
    const off = registerStepKinds(timebaseStepHandlers(f.ctx))
    f.state.refuse = new Set(["h7"])
    const out = await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: null }, f.ctx)
    expect(out?.complete).toBe(false)
    expect(out?.landed).toHaveLength(159)
    expect(out?.landed.some((m) => m.cellId === "h7")).toBe(false)
    expect(f.state.recorded?.scale).toBeCloseTo(1.001, 6)
    // A later link does not correct again.
    expect(await correctTimebaseOnLink({ fileId: "dub", lines: f.now(), referenceLines: reference, recorded: f.state.recorded }, f.ctx)).toBeNull()
    expect(historyView().undoSteps).toHaveLength(1)
    f.state.refuse = new Set()
    expect((await undoLast())?.outcome.kind).toBe("done")
    for (const l of lines) expect(f.times.get(l.id)!.startMs).toBe(Math.round(l.startTime! * 1000))
    expect(f.state.recorded).toBeNull()
    off()
  })

  it("an Undo that puts back only some lines keeps the record (the rest are still corrected)", async () => {
    const lines = wrongSpeed()
    const f = fakeFile(lines)
    const off = registerStepKinds(timebaseStepHandlers(f.ctx))
    await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: null }, f.ctx)
    f.times.set("h3", { startMs: 1, endMs: 2 })
    expect((await undoLast())?.outcome).toEqual({ kind: "done", partial: { skipped: 1 } })
    expect(f.state.recorded?.scale).toBeCloseTo(1.001, 6)
    off()
  })

  it("leaves a file of media lines alone", async () => {
    const lines = wrongSpeed().map((l) => ({ ...l, medium: "media", transcription: l.original }))
    expect(planLinkTimebase({ lines, referenceLines: reference, recorded: null })).toBeNull()
  })

  it("leaves an aligned file untouched", async () => {
    const lines = aligned()
    const f = fakeFile(lines)
    expect(await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: null }, f.ctx)).toBeNull()
    expect(f.state.retimes).toBe(0)
    expect(f.state.recorded).toBeNull()
    expect(historyView().undoSteps).toHaveLength(0)
  })

  it("leaves the file untouched for someone who may not move line times", async () => {
    const lines = wrongSpeed()
    const f = fakeFile(lines, { may: false })
    expect(await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: null }, f.ctx)).toBeNull()
    expect(f.state.retimes).toBe(0)
    expect(f.state.recorded).toBeNull()
    expect(historyView().undoSteps).toHaveLength(0)
  })

  it("leaves a file alone that already records a correction", async () => {
    const lines = wrongSpeed()
    const f = fakeFile(lines, { recorded: { fromFps: "24", toFps: "23.976", scale: 1.001 } })
    expect(await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: f.state.recorded }, f.ctx)).toBeNull()
    expect(f.state.retimes).toBe(0)
  })

  it("does nothing when the drift cannot be measured", () => {
    expect(planLinkTimebase({ lines: wrongSpeed().slice(0, 5), referenceLines: reference.slice(0, 5), recorded: null })).toBeNull()
  })
})

describe("withLandedTimes (pairing after linking reads the corrected times)", () => {
  it("gives the lines the times the correction wrote, before any re-read of the file", async () => {
    const lines = wrongSpeed()
    const f = fakeFile(lines)
    const out = await correctTimebaseOnLink({ fileId: "dub", lines, referenceLines: reference, recorded: null }, f.ctx)
    // `lines` is the read from before the correction; nothing re-read it.
    const after = withLandedTimes(lines, out!.landed)
    expect(after[159].startTime).toBeCloseTo(reference[159].startTime!, 2)
    expect(lines[159].startTime).not.toBeCloseTo(reference[159].startTime!, 2)
    // On these times the file measures aligned, as the pairing then sees it.
    expect(planLinkTimebase({ lines: after, referenceLines: reference, recorded: null })).toBeNull()
  })

  it("leaves a line that was refused (not moved) where it was", () => {
    const lines: TimebaseLine[] = [{ id: "a", startTime: 1, endTime: 2 }, { id: "b", startTime: 3, endTime: 4 }]
    const after = withLandedTimes(lines, [{ cellId: "a", before: { startMs: 1000, endMs: 2000 }, after: { startMs: 1001, endMs: 2002 } }])
    expect(after).toEqual([{ id: "a", startTime: 1.001, endTime: 2.002 }, { id: "b", startTime: 3, endTime: 4 }])
  })
})

describe("timebaseNotice (no frame-rate talk, Sam Aug 21)", () => {
  it("says which way the lines drifted and how far, in seconds", () => {
    expect(timebaseNotice({ driftAtEndSec: 2.64 })).toEqual({ key: "editor.references.timebaseRanFast", seconds: "2.6" })
    expect(timebaseNotice({ driftAtEndSec: -1.05 })).toEqual({ key: "editor.references.timebaseRanSlow", seconds: "1.1" })
  })
  it("its words never name a frame rate", async () => {
    const { editor } = await import("@/lib/i18n/namespaces/editor")
    const messages = JSON.stringify(editor).match(/"editor\.references\.timebase[A-Za-z]*":\s*"[^"]*"/g) ?? []
    expect(messages.length).toBeGreaterThanOrEqual(3)
    for (const m of messages) expect(m).not.toMatch(/fps|frame/i)
  })
})
