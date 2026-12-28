/**
 * apply tests — staged agent events must go through the EXISTING write path
 * (enqueueEvent in events-emit.ts) authored by the current user, with the
 * server-staged ai provenance payload fields intact. These encode the
 * contract's safety story: the agent never gets its own write pipeline.
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import type { StagedEvent } from "./protocol"

vi.mock("@/lib/sync/events-emit", () => ({ enqueueEvent: vi.fn(), enqueueEvents: vi.fn() }))
const { captureCellValidation } = vi.hoisted(() => ({ captureCellValidation: vi.fn() }))
vi.mock("@/lib/cell-telemetry", () => ({ captureCellValidation }))

import { enqueueEvent, enqueueEvents } from "@/lib/sync/events-emit"
import {
  resetProjectTargetLanesForTests,
  setProjectLaneHint,
  setProjectTargetLanes,
} from "@/lib/sync/project-target-lanes"
import { applyStagedEvent, applyStagedEvents, UnsupportedAgentEventError } from "./apply"

const mockEnqueue = vi.mocked(enqueueEvent)
const mockEnqueueMany = vi.mocked(enqueueEvents)
/** The inputs of the one batch write applyStagedEvents makes. */
const batch = () => {
  expect(mockEnqueueMany).toHaveBeenCalledTimes(1)
  return mockEnqueueMany.mock.calls[0][0]
}

const CTX = { projectId: "proj-1", author: "anna" }

function commitEvent(overrides: Partial<StagedEvent> = {}): StagedEvent {
  return {
    kind: "target.cell.commit",
    fileId: "f-1",
    cellId: "c-1",
    parentId: "evt-staged-parent",
    payload: {
      value: "drafted text",
      sourceEventId: "evt-src",
      ai_suggestion: true,
      agent_run_id: "run-1",
    },
    display: { canonicalRef: "MRK 4:1", before: "", after: "drafted text" },
    ...overrides,
  }
}

beforeEach(() => {
  mockEnqueue.mockReset()
  let n = 0
  mockEnqueue.mockImplementation((async (input: { kind: string }) => {
    n++
    return { event: { ...input, id: `evt-${n}` }, eventId: `evt-${n}` }
  }) as unknown as typeof enqueueEvent)
  mockEnqueueMany.mockReset()
  mockEnqueueMany.mockImplementation((async (inputs: { id: string }[]) =>
    inputs.map((input) => ({ event: input, eventId: input.id }))) as unknown as typeof enqueueEvents)
  resetProjectTargetLanesForTests()
})

describe("applyStagedEvent — target.cell.commit", () => {
  it("enqueues through the normal write path with the ai payload fields intact", async () => {
    await applyStagedEvent(commitEvent(), CTX)
    expect(mockEnqueue).toHaveBeenCalledTimes(1)
    const input = mockEnqueue.mock.calls[0][0]
    expect(input.kind).toBe("target.cell.commit")
    expect(input.projectId).toBe("proj-1")
    expect(input.fileId).toBe("f-1")
    expect(input.cellId).toBe("c-1")
    expect(input.author).toBe("anna") // the USER, not the agent
    // Verbatim payload passthrough — provenance must survive Apply.
    expect(input.payload).toEqual({
      value: "drafted text",
      sourceEventId: "evt-src",
      ai_suggestion: true,
      agent_run_id: "run-1",
    })
  })

  it("prefers the live chain head over the staged parentId", async () => {
    await applyStagedEvent(commitEvent(), {
      ...CTX,
      resolveCell: () => ({ targetEventId: "evt-live-head", sourceEventId: "evt-src" }),
    })
    expect(mockEnqueue.mock.calls[0][0].parentId).toBe("evt-live-head")
  })

  it("falls back to the staged parentId, then the live source event id", async () => {
    await applyStagedEvent(commitEvent(), CTX)
    expect(mockEnqueue.mock.calls[0][0].parentId).toBe("evt-staged-parent")

    await applyStagedEvent(commitEvent({ parentId: undefined }), {
      ...CTX,
      resolveCell: () => ({ targetEventId: undefined, sourceEventId: "evt-src-genesis" }),
    })
    expect(mockEnqueue.mock.calls[1][0].parentId).toBe("evt-src-genesis")
  })

  it("rejects a commit without fileId/cellId", async () => {
    await expect(
      applyStagedEvent(commitEvent({ cellId: undefined }), CTX),
    ).rejects.toThrow(/fileId and cellId/)
  })
})

describe("applyStagedEvent — comment.create", () => {
  it("uses the sentinel fileId for project-scoped comments and fills commentId/scope", async () => {
    await applyStagedEvent(
      {
        kind: "comment.create",
        payload: { body: "Inconsistent rendering of 'lamp'." },
        display: {},
      },
      CTX,
    )
    const input = mockEnqueue.mock.calls[0][0]
    expect(input.fileId).toBe("__project__")
    expect(input.parentId).toBeNull()
    const payload = input.payload as {
      body: string
      commentId: string
      scope: unknown
      parentCommentId: unknown
    }
    expect(payload.body).toBe("Inconsistent rendering of 'lamp'.")
    expect(payload.commentId).toBeTruthy()
    expect(payload.scope).toEqual({ kind: "project" })
    expect(payload.parentCommentId).toBeNull()
  })

  it("builds a cell scope from the staged ids and keeps a server-staged scope verbatim", async () => {
    await applyStagedEvent(
      {
        kind: "comment.create",
        fileId: "f-1",
        cellId: "c-9",
        payload: { body: "check this" },
        display: { canonicalRef: "MRK 4:9" },
      },
      CTX,
    )
    expect((mockEnqueue.mock.calls[0][0].payload as { scope: unknown }).scope).toEqual({
      kind: "cell",
      fileId: "f-1",
      cellId: "c-9",
    })

    const stagedScope = { kind: "file", fileId: "f-1" }
    await applyStagedEvent(
      {
        kind: "comment.create",
        fileId: "f-1",
        payload: { body: "file note", scope: stagedScope, commentId: "cm-1" },
        display: {},
      },
      CTX,
    )
    const payload = mockEnqueue.mock.calls[1][0].payload as { scope: unknown; commentId: string }
    expect(payload.scope).toEqual(stagedScope)
    expect(payload.commentId).toBe("cm-1")
  })
})

describe("applyStagedEvent — cell.validate", () => {
  it("pins the staged editEventId, falling back to the live chain head", async () => {
    await applyStagedEvent(
      {
        kind: "cell.validate",
        fileId: "f-1",
        cellId: "c-1",
        payload: { editEventId: "evt-edit" },
        display: { canonicalRef: "MRK 4:1" },
      },
      CTX,
    )
    expect(mockEnqueue.mock.calls[0][0].payload).toEqual({ editEventId: "evt-edit" })
    expect(mockEnqueue.mock.calls[0][0].parentId).toBeNull()

    await applyStagedEvent(
      {
        kind: "cell.validate",
        fileId: "f-1",
        cellId: "c-1",
        payload: {},
        display: {},
      },
      { ...CTX, resolveCell: () => ({ targetEventId: "evt-live-head" }) },
    )
    expect(mockEnqueue.mock.calls[1][0].payload).toEqual({ editEventId: "evt-live-head" })
  })

  it("rejects when no editEventId can be resolved", async () => {
    await expect(
      applyStagedEvent(
        { kind: "cell.validate", fileId: "f-1", cellId: "c-1", payload: {}, display: {} },
        CTX,
      ),
    ).rejects.toThrow(/editEventId/)
  })
})

describe("applyStagedEvent — cell creates (AQU-890)", () => {
  function createEvent(overrides: Partial<StagedEvent> = {}): StagedEvent {
    return {
      kind: "source.cell.create",
      fileId: "f-1",
      cellId: "c-new",
      payload: {
        cellId: "c-new",
        anchorCellId: "c-1",
        value: "Section heading",
        type: "heading",
        ai_suggestion: true,
        agent_run_id: "run-1",
      },
      display: { after: "Section heading" },
      ...overrides,
    }
  }

  it("enqueues source.cell.create as a GENESIS event (parentId null) with provenance intact", async () => {
    await applyStagedEvent(createEvent(), CTX)
    const input = mockEnqueue.mock.calls[0][0]
    expect(input.kind).toBe("source.cell.create")
    expect(input.fileId).toBe("f-1")
    expect(input.cellId).toBe("c-new")
    expect(input.author).toBe("anna")
    // Genesis: isGenesisKind requires a null parent — a create must never
    // chain onto a neighbour's head or the projection rejects it.
    expect(input.parentId).toBeNull()
    expect(input.payload).toEqual({
      cellId: "c-new",
      anchorCellId: "c-1",
      value: "Section heading",
      type: "heading",
      ai_suggestion: true,
      agent_run_id: "run-1",
    })
  })

  it("enqueues target.cell.create the same way", async () => {
    await applyStagedEvent(
      createEvent({ kind: "target.cell.create", payload: { cellId: "c-new", value: "Título" } }),
      CTX,
    )
    const input = mockEnqueue.mock.calls[0][0]
    expect(input.kind).toBe("target.cell.create")
    expect(input.parentId).toBeNull()
    expect(input.payload).toEqual({ cellId: "c-new", value: "Título", anchorCellId: null })
  })

  it("defaults a missing anchorCellId to null (first row) rather than dropping the key", async () => {
    await applyStagedEvent(
      createEvent({ payload: { cellId: "c-new", value: "Heading" } }),
      CTX,
    )
    expect(mockEnqueue.mock.calls[0][0].payload).toMatchObject({ anchorCellId: null })
  })

  it("falls back to the envelope cellId when the payload omits it, and repeats it into the payload", async () => {
    await applyStagedEvent(
      createEvent({ cellId: "c-env", payload: { value: "Heading" } }),
      CTX,
    )
    const input = mockEnqueue.mock.calls[0][0]
    expect(input.cellId).toBe("c-env")
    // The projection reads the new row's id out of the PAYLOAD, so the two
    // must agree or the row lands under a different id than the card showed.
    expect(input.payload).toMatchObject({ cellId: "c-env" })
  })

  it("rejects a create with no cellId anywhere", async () => {
    await expect(
      applyStagedEvent(
        { kind: "source.cell.create", fileId: "f-1", payload: { value: "x" }, display: {} },
        CTX,
      ),
    ).rejects.toThrow(/needs fileId and cellId/)
  })

  it("rejects a create whose payload carries no string value", async () => {
    await expect(
      applyStagedEvent(createEvent({ payload: { cellId: "c-new" } }), CTX),
    ).rejects.toThrow(/needs a string value/)
  })
})

describe("applyStagedEvents — telemetry (AQU-1572)", () => {
  // This path enqueues `cell.validate` itself, past the emit seam that counts
  // every other validation, so it reports its own lines: one event per line,
  // in the seam's shape, and nothing for the proposal's other events.
  it("reports each applied validation once, as the agent's, in its own lane", async () => {
    captureCellValidation.mockClear()
    const validate = (cellId: string, targetLang?: string): StagedEvent => ({
      kind: "cell.validate", fileId: "f-1", cellId,
      payload: { editEventId: `evt-${cellId}`, ...(targetLang ? { targetLang } : {}) },
      display: {},
    })
    await applyStagedEvents([commitEvent(), validate("c-1"), validate("c-2"), validate("c-3", "es")], CTX)
    expect(captureCellValidation).toHaveBeenCalledTimes(3)
    expect(captureCellValidation.mock.calls.map(([validated, t]) => [validated, t])).toEqual([
      [true, expect.objectContaining({ medium: "text", source: "agent", surface: "proposal", projectId: "proj-1", fileId: "f-1", cellId: "c-1", lane: "" })],
      [true, expect.objectContaining({ cellId: "c-2", lane: "" })],
      [true, expect.objectContaining({ cellId: "c-3", lane: "es" })],
    ])
  })

  it("reports a single applied row once (the validation queue's per-row Confirm)", async () => {
    captureCellValidation.mockClear()
    await applyStagedEvent({
      kind: "cell.validate", fileId: "f-1", cellId: "c-9",
      payload: { editEventId: "evt-c-9" }, display: {},
    }, CTX)
    expect(captureCellValidation).toHaveBeenCalledTimes(1)
  })

  it("reports nothing for a proposal with no validations", async () => {
    captureCellValidation.mockClear()
    await applyStagedEvents([commitEvent()], CTX)
    expect(captureCellValidation).not.toHaveBeenCalled()
  })

  it("reports nothing when the enqueue throws", async () => {
    captureCellValidation.mockClear()
    vi.mocked(enqueueEvent).mockRejectedValueOnce(new Error("idb"))
    await expect(applyStagedEvent({
      kind: "cell.validate", fileId: "f-1", cellId: "c-9",
      payload: { editEventId: "evt-c-9" }, display: {},
    }, CTX)).rejects.toThrow("idb")
    expect(captureCellValidation).not.toHaveBeenCalled()
  })
})

describe("applyStagedEvents", () => {
  it("chains successive commits to the SAME cell within one proposal", async () => {
    const ids = await applyStagedEvents(
      [commitEvent(), commitEvent({ payload: { value: "second draft", ai_suggestion: true } })],
      CTX,
    )
    const inputs = batch()
    expect(ids).toEqual(inputs.map((input) => input.id))
    expect(new Set(ids).size).toBe(2)
    // Second commit's parent must be the FIRST commit's freshly-minted id,
    // not the (now stale) staged parentId — otherwise the server sees a
    // losing sibling and dead-letters it.
    expect(inputs[1].parentId).toBe(ids[0])
    expect(mockEnqueue).not.toHaveBeenCalled()
  })

  it("chains a target commit onto a target create for the SAME new cell (AQU-890)", async () => {
    const ids = await applyStagedEvents(
      [
        {
          kind: "target.cell.create",
          fileId: "f-1",
          cellId: "c-new",
          payload: { cellId: "c-new", value: "" },
          display: {},
        },
        commitEvent({ cellId: "c-new", parentId: undefined, payload: { value: "drafted" } }),
      ],
      CTX,
    )
    const inputs = batch()
    expect(inputs[0].parentId).toBeNull()
    // The commit must chain onto the create it just minted — otherwise the
    // server sees a genesis sibling on an occupied slot.
    expect(inputs[1].parentId).toBe(ids[0])
  })

  it("gives a target commit its AD-9 source fallback from a source create in the same proposal", async () => {
    await applyStagedEvents(
      [
        {
          kind: "source.cell.create",
          fileId: "f-1",
          cellId: "c-new",
          payload: { cellId: "c-new", value: "Heading" },
          display: {},
        },
        commitEvent({ cellId: "c-new", parentId: undefined, payload: { value: "Título" } }),
      ],
      CTX,
    )
    // No target head exists, so the commit falls through to the source genesis
    // the previous event minted rather than enqueuing with a null parent.
    const inputs = batch()
    expect(inputs[1].parentId).toBe(inputs[0].id)
  })

  it("queues nothing when any event in the proposal can't be applied", async () => {
    await expect(
      applyStagedEvents([commitEvent(), commitEvent({ cellId: undefined })], CTX),
    ).rejects.toThrow(/needs fileId and cellId/)
    expect(mockEnqueueMany).not.toHaveBeenCalled()
    expect(mockEnqueue).not.toHaveBeenCalled()
  })

  it("throws UnsupportedAgentEventError for kinds the card cannot apply", async () => {
    await expect(
      applyStagedEvent(
        { kind: "assignment.create", payload: {}, display: {} },
        CTX,
      ),
    ).rejects.toBeInstanceOf(UnsupportedAgentEventError)
  })
})

/**
 * AQU-2865: the server used to strip `laneId`/`targetLang` from a staged
 * payload whenever the run named no lane, and `enqueueEvents` refuses a
 * lane-less write on a project whose lanes carry real tags — so Accept threw
 * and the draft was stuck forever. Those payloads still sit in users'
 * sessions, so the apply path resolves their lane instead of refusing them.
 */
describe("applyStagedEvents — lane of a lane-less staged draft (AQU-2865)", () => {
  it("stamps the project's only target lane onto a lane-less commit", async () => {
    setProjectTargetLanes("proj-1", [{ id: "lane-fr", legacyTag: "French" }])
    await applyStagedEvents([commitEvent()], CTX)
    expect(batch()[0].payload).toMatchObject({
      value: "drafted text",
      ai_suggestion: true,
      laneId: "lane-fr",
      targetLang: "French",
    })
  })

  it("stamps the lane the person is working in when the project has several", async () => {
    setProjectTargetLanes("proj-1", [
      { id: "lane-es", legacyTag: "Spanish" },
      { id: "lane-fr", legacyTag: "French" },
    ])
    setProjectLaneHint("proj-1", { laneId: "lane-fr", targetLang: "French" })
    await applyStagedEvents([commitEvent()], CTX)
    expect(batch()[0].payload).toMatchObject({ laneId: "lane-fr", targetLang: "French" })
  })

  it("leaves a payload that NAMES a lane exactly as the server staged it", async () => {
    setProjectTargetLanes("proj-1", [
      { id: "lane-es", legacyTag: "Spanish" },
      { id: "lane-fr", legacyTag: "French" },
    ])
    setProjectLaneHint("proj-1", { laneId: "lane-fr", targetLang: "French" })
    await applyStagedEvents(
      [commitEvent({ payload: { value: "x", laneId: "lane-es", targetLang: "Spanish" } })],
      CTX,
    )
    expect(batch()[0].payload).toMatchObject({ laneId: "lane-es", targetLang: "Spanish" })
  })

  it("leaves the payload untouched when the lane stays unresolved — the emit layer owns that error", async () => {
    setProjectTargetLanes("proj-1", [
      { id: "lane-es", legacyTag: "Spanish" },
      { id: "lane-fr", legacyTag: "French" },
    ])
    await applyStagedEvents([commitEvent()], CTX)
    const payload = batch()[0].payload as Record<string, unknown>
    expect(payload).not.toHaveProperty("laneId")
    expect(payload).not.toHaveProperty("targetLang")
  })

  it("does not touch a source create — it is not addressed by lane", async () => {
    setProjectTargetLanes("proj-1", [{ id: "lane-fr", legacyTag: "French" }])
    await applyStagedEvents(
      [{ kind: "source.cell.create", fileId: "f-1", cellId: "c-new", payload: { value: "Heading" }, display: {} }],
      CTX,
    )
    expect(batch()[0].payload).not.toHaveProperty("laneId")
  })
})
