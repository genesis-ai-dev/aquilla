// Projection SQL/bindings for the timeline editor's two new event kinds:
// cell.retime (move/stretch -> start_ms/end_ms on both sides) and
// file.video.set (core video URL merged into files.meta).

import { describe, it, expect } from "vitest"
import { buildEventProjectionStmts, type PersistedEvent } from "../events/event-projection"
import type { EventKind } from "../events/types"

interface RecordedStmt {
  sql: string
  args: unknown[]
}
function makeRecordingDb() {
  const recorded: RecordedStmt[] = []
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          recorded.push({ sql: sql.replace(/\s+/g, " ").trim(), args })
          return this
        },
      } as unknown as AquillaStatement
    },
  } as unknown as AquillaDb
  return { db, recorded }
}

function makeEvent<K extends EventKind>(
  kind: K,
  payload: unknown,
  over: Partial<PersistedEvent> = {},
): PersistedEvent {
  return {
    id: "evt-1",
    schemaVersion: 1,
    projectId: "p1",
    fileId: "f1",
    cellId: "c1",
    parentId: null,
    kind,
    author: "alice",
    payload,
    clientTs: 10,
    serverTs: 100,
    serverSeq: 5,
    ...over,
  } as PersistedEvent
}

describe("cell.retime projection", () => {
  it("updates start_ms/end_ms for the cell across both sides (no side filter)", () => {
    const { db, recorded } = makeRecordingDb()
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("cell.retime", { startMs: 400, endMs: 6000 }),
      [],
    )
    expect(touches).toEqual(["cells"])
    expect(recorded).toHaveLength(1)
    expect(recorded[0].sql).toContain("UPDATE cells SET start_ms = ?, end_ms = ?")
    // Critically: no `side =` clause — timing applies to source AND target rows.
    expect(recorded[0].sql).not.toContain("side =")
    expect(recorded[0].args).toEqual([400, 6000, "p1", "f1", "c1"])
  })
})

describe("file.video.set projection", () => {
  it("merges coreMediaUrl into files.meta and advances event_id", () => {
    const { db, recorded } = makeRecordingDb()
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("file.video.set", { coreMediaUrl: "https://cdn/v.mp4" }, { cellId: null }),
      [],
    )
    expect(touches).toEqual(["files"])
    expect(recorded).toHaveLength(1)
    expect(recorded[0].sql).toContain("UPDATE files")
    expect(recorded[0].sql).toContain("jsonb_build_object('coreMediaUrl'")
    expect(recorded[0].args).toEqual(["https://cdn/v.mp4", "evt-1", "f1", "p1"])
  })

  it("removes the coreMediaUrl key when null", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("file.video.set", { coreMediaUrl: null }, { cellId: null }),
      [],
    )
    expect(recorded[0].sql).toContain("- 'coreMediaUrl'")
    expect(recorded[0].args).toEqual(["evt-1", "f1", "p1"])
  })
})

describe("file.corpus.set projection (sidebar folder)", () => {
  it("is contributor-gated and non-chain-mutating", async () => {
    const { REQUIRED_ROLE } = await import("../events/role-policy")
    const { isChainMutatingKind } = await import("../events/event-projection")
    expect(REQUIRED_ROLE["file.corpus.set"]).toBe(400)
    expect(isChainMutatingKind("file.corpus.set")).toBe(false)
  })

  it("merges corpusMarker into files.meta and advances event_id", () => {
    const { db, recorded } = makeRecordingDb()
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("file.corpus.set", { corpusMarker: "Treasure Hunt Bible" }, { cellId: null }),
      [],
    )
    expect(touches).toEqual(["files"])
    expect(recorded).toHaveLength(1)
    expect(recorded[0].sql).toContain("UPDATE files")
    expect(recorded[0].sql).toContain("jsonb_build_object('corpusMarker'")
    expect(recorded[0].args).toEqual(["Treasure Hunt Bible", "evt-1", "f1", "p1"])
  })

  it("removes the corpusMarker key when null — the file lands in Ungrouped", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("file.corpus.set", { corpusMarker: null }, { cellId: null }),
      [],
    )
    expect(recorded[0].sql).toContain("- 'corpusMarker'")
    expect(recorded[0].args).toEqual(["evt-1", "f1", "p1"])
  })
})

// AQU-1569: hand-placed sidebar order. The regression this guards is the
// rebuild/live split — the order has to survive replaying the event log, which
// it only does because both paths go through buildFileSortIndexSetStmt.
describe("file.reorder projection (hand-placed sidebar order)", () => {
  it("is project-lead-gated and non-chain-mutating", async () => {
    const { REQUIRED_ROLE } = await import("../events/role-policy")
    const { isChainMutatingKind } = await import("../events/event-projection")
    // NOT 400: a reorder relayouts the sidebar for every member, so it sits
    // with file.video.set rather than with the contributor-level file.rename.
    expect(REQUIRED_ROLE["file.reorder"]).toBe(500)
    expect(isChainMutatingKind("file.reorder")).toBe(false)
  })

  it("merges sortIndex into files.meta and advances event_id", () => {
    const { db, recorded } = makeRecordingDb()
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("file.reorder", { sortIndex: 1024 }, { cellId: null }),
      [],
    )
    expect(touches).toEqual(["files"])
    expect(recorded).toHaveLength(1)
    expect(recorded[0].sql).toContain("UPDATE files")
    expect(recorded[0].sql).toContain("jsonb_build_object('sortIndex'")
    // double precision, not text: a midpoint is fractional, and a text cast
    // would make the client's numeric read depend on how Postgres printed it.
    expect(recorded[0].sql).toContain("double precision")
    expect(recorded[0].args).toEqual([1024, "evt-1", "f1", "p1"])
  })

  it("keeps a fractional midpoint intact", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("file.reorder", { sortIndex: 512.5 }, { cellId: null }),
      [],
    )
    expect(recorded[0].args[0]).toBe(512.5)
  })

  it("accepts a negative index — moving a file to the top of its group", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("file.reorder", { sortIndex: -1024 }, { cellId: null }),
      [],
    )
    expect(recorded[0].sql).toContain("jsonb_build_object('sortIndex'")
    expect(recorded[0].args[0]).toBe(-1024)
  })

  it("stores 0 rather than treating it as a clear", () => {
    // 0 is what a renumber stamps on the first file in a group. A truthiness
    // check anywhere on this path would silently unplace it.
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("file.reorder", { sortIndex: 0 }, { cellId: null }),
      [],
    )
    expect(recorded[0].sql).toContain("jsonb_build_object('sortIndex'")
    expect(recorded[0].args).toEqual([0, "evt-1", "f1", "p1"])
  })

  it("removes the sortIndex key when null — the file returns to the automatic order", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("file.reorder", { sortIndex: null }, { cellId: null }),
      [],
    )
    expect(recorded[0].sql).toContain("- 'sortIndex'")
    expect(recorded[0].args).toEqual(["evt-1", "f1", "p1"])
  })

  // The REBUILD path stays permissive where the live handler refuses: rebuild
  // replays already-accepted history, so a value some older build let through
  // must still project to something orderable rather than failing the rebuild.
  it("degrades an unusable historical index to a clear instead of throwing", () => {
    for (const sortIndex of [Number.NaN, Number.POSITIVE_INFINITY, "7", {}]) {
      const { db, recorded } = makeRecordingDb()
      expect(() =>
        buildEventProjectionStmts(
          db,
          makeEvent("file.reorder", { sortIndex }, { cellId: null }),
          [],
        ),
      ).not.toThrow()
      expect(recorded[0].sql).toContain("- 'sortIndex'")
    }
  })

  it("rejects an event with no fileId — the index has nothing to land on", () => {
    const { db } = makeRecordingDb()
    expect(() =>
      buildEventProjectionStmts(
        db,
        makeEvent("file.reorder", { sortIndex: 0 }, { cellId: null, fileId: null }),
        [],
      ),
    ).toThrow(/missing fileId/)
  })
})

describe("file.timing.set projection (pre-merge round: file-level timing mode)", () => {
  it("is maintainer-gated and non-chain-mutating", async () => {
    const { REQUIRED_ROLE } = await import("../events/role-policy")
    const { isChainMutatingKind } = await import("../events/event-projection")
    // AQU-2204: project lead (500) and above choose a file's timing.
    expect(REQUIRED_ROLE["file.timing.set"]).toBe(500)
    expect(isChainMutatingKind("file.timing.set")).toBe(false)
  })

  it("merges timingMode into files.meta and advances event_id", () => {
    const { db, recorded } = makeRecordingDb()
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("file.timing.set", { timingMode: "audioFirst" }, { cellId: null }),
      [],
    )
    expect(touches).toEqual(["files"])
    expect(recorded).toHaveLength(1)
    expect(recorded[0].sql).toContain("UPDATE files")
    expect(recorded[0].sql).toContain("jsonb_build_object('timingMode'")
    expect(recorded[0].args).toEqual(["audioFirst", "evt-1", "f1", "p1"])
  })

  it("removes the timingMode key when null — the file falls back to the project default", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent("file.timing.set", { timingMode: null }, { cellId: null }),
      [],
    )
    expect(recorded[0].sql).toContain("- 'timingMode'")
    expect(recorded[0].args).toEqual(["evt-1", "f1", "p1"])
  })
})

// COMEANDSEE slice 2 (Q84): a Dub's own Delivers, one files.meta key.
describe("file.delivers.set projection (COMEANDSEE slice 2)", () => {
  it("is project-lead-gated and non-chain-mutating", async () => {
    const { REQUIRED_ROLE } = await import("../events/role-policy")
    const { isChainMutatingKind } = await import("../events/event-projection")
    expect(REQUIRED_ROLE["file.delivers.set"]).toBe(500)
    expect(isChainMutatingKind("file.delivers.set")).toBe(false)
  })

  it("merges delivers into files.meta and advances event_id", () => {
    const { db, recorded } = makeRecordingDb()
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("file.delivers.set", { delivers: "text_and_audio" }, { cellId: null }),
      [],
    )
    expect(touches).toEqual(["files"])
    expect(recorded[0].sql).toContain("jsonb_build_object('delivers'")
    expect(recorded[0].args).toEqual(["text_and_audio", "evt-1", "f1", "p1"])
  })

  it("removes the key when null — a Dub delivers Audio again", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(db, makeEvent("file.delivers.set", { delivers: null }, { cellId: null }), [])
    expect(recorded[0].sql).toContain("- 'delivers'")
    expect(recorded[0].args).toEqual(["evt-1", "f1", "p1"])
  })
})

// Stage 1 (first-class timeline tracks). These drive buildEventProjectionStmts
// directly, which IS the rebuild path — rebuild.ts replays history through the
// same function — so a separate rebuild test would assert the same call twice.
// The handler-side validation is covered in file-track-set.test.ts.
describe("file.track.set projection (stage 1: per-track overrides)", () => {
  it("is maintainer-gated and non-chain-mutating", async () => {
    const { REQUIRED_ROLE } = await import("../events/role-policy")
    const { isChainMutatingKind } = await import("../events/event-projection")
    expect(REQUIRED_ROLE["file.track.set"]).toBe(600)
    expect(isChainMutatingKind("file.track.set")).toBe(false)
  })

  it("merges the patch per-field into files.meta.trackOverrides and advances event_id", () => {
    const { db, recorded } = makeRecordingDb()
    const touches = buildEventProjectionStmts(
      db,
      makeEvent(
        "file.track.set",
        { trackId: "source-subtitles", patch: { name: "Captions", order: 2 } },
        { cellId: null },
      ),
      [],
    )
    expect(touches).toEqual(["files"])
    expect(recorded).toHaveLength(1)
    expect(recorded[0].sql).toContain("UPDATE files")
    expect(recorded[0].sql).toContain("jsonb_build_object('trackOverrides'")
    // The per-field merge: strip_nulls over (existing entry || patch), so a
    // concurrent rename and reorder of the same track both survive.
    expect(recorded[0].sql).toContain("jsonb_strip_nulls")
    // trackId binds twice — once as the key written, once to read the entry
    // being merged onto — then the patch JSON, then the chain/row keys.
    expect(recorded[0].args).toEqual([
      "source-subtitles",
      "source-subtitles",
      '{"name":"Captions","order":2}',
      "evt-1",
      "f1",
      "p1",
    ])
  })

  // ── The junk-entry hole (2026-08-27) ───────────────────────────────────
  //
  // A kind-less patch for an id that does not exist used to merge an entry
  // that nothing renders and only the GATED delete could remove. The guard is
  // in SQL because the handler is synchronous and never loads the file's meta;
  // a failing condition is a no-op, which is also the right answer for the
  // race it incidentally fixes — a reorder arriving after someone else's
  // delete no longer resurrects the track as junk.
  it("requires the track to exist for a patch that cannot create one", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent(
        "file.track.set",
        { trackId: "trk-es", patch: { order: 2 } },
        { cellId: null },
      ),
      [],
    )
    expect(recorded[0].sql).toContain("jsonb_exists")
    // `jsonb_exists(...)` and NOT the `?` key-exists operator, which would
    // collide with this driver's bind placeholder.
    expect(recorded[0].sql).not.toContain("-> 'trackOverrides' ?")
    // The id binds a third time, for the existence term.
    expect(recorded[0].args).toEqual([
      "trk-es",
      "trk-es",
      '{"order":2}',
      "evt-1",
      "f1",
      "p1",
      "trk-es",
    ])
  })

  it("does NOT require it when the patch carries a kind, which is what creates one", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent(
        "file.track.set",
        { trackId: "trk-es", patch: { kind: "audio", name: "Spanish", order: 1 } },
        { cellId: null },
      ),
      [],
    )
    expect(recorded[0].sql).not.toContain("jsonb_exists")
    expect(recorded[0].args).toHaveLength(6)
  })

  // A derived row's first reorder legitimately has no entry yet, and
  // drag-to-reorder ships working with the setting off.
  it("does NOT require it for a derived row", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent(
        "file.track.set",
        { trackId: "target-audio", patch: { order: 3 } },
        { cellId: null },
      ),
      [],
    )
    expect(recorded[0].sql).not.toContain("jsonb_exists")
    expect(recorded[0].args).toHaveLength(6)
  })

  it("rides the same upsert when a single field is cleared with null", () => {
    const { db, recorded } = makeRecordingDb()
    buildEventProjectionStmts(
      db,
      makeEvent(
        "file.track.set",
        { trackId: "source-audio", patch: { name: null } },
        { cellId: null },
      ),
      [],
    )
    // Clearing one override is NOT the delete path: the null reaches Postgres
    // inside the patch and jsonb_strip_nulls drops that key alone.
    expect(recorded[0].sql).toContain("jsonb_strip_nulls")
    expect(recorded[0].args).toEqual([
      "source-audio",
      "source-audio",
      '{"name":null}',
      "evt-1",
      "f1",
      "p1",
    ])
  })

  it("removes the whole entry when the patch is null", () => {
    const { db, recorded } = makeRecordingDb()
    const touches = buildEventProjectionStmts(
      db,
      makeEvent("file.track.set", { trackId: "target-audio", patch: null }, { cellId: null }),
      [],
    )
    expect(touches).toEqual(["files"])
    expect(recorded[0].sql).toContain("#- ARRAY['trackOverrides'")
    expect(recorded[0].sql).not.toContain("jsonb_strip_nulls")
    expect(recorded[0].args).toEqual(["target-audio", "evt-1", "f1", "p1"])
  })

  it("throws when fileId is absent", () => {
    const { db } = makeRecordingDb()
    expect(() =>
      buildEventProjectionStmts(
        db,
        makeEvent(
          "file.track.set",
          { trackId: "source-subtitles", patch: { name: "Captions" } },
          { cellId: null, fileId: null },
        ),
        [],
      ),
    ).toThrow(/missing fileId/)
  })
})
