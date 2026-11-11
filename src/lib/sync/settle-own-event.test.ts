// What became of one event this device queued, through the real outbox
// (fake-indexeddb, src/test-setup.ts) and the real flusher, with the server
// faked at fetch. AQU-2503 (third review, Nov 10), finding 4: a Show was
// treated as refused when ANY change in the same send was refused, and a
// refusal that came in a later send was heard by nobody.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { eventsRefusedLater, settleOwnEvent } from "./settle-own-event"
import { flushOutboxBatch, subscribeRejected, type RejectedEntry, type TokenMintResult } from "./outbox-flush"
import { enqueueOutboxEvent, resetOutboxConnectionForTests } from "./outbox"
import { CQRS_SCHEMA_VERSION, type CqrsRawEvent } from "./outbox-types"

let seq = 0
const event = (id: string, kind: "source.cell.visibility.set" | "cell.audio.place" = "source.cell.visibility.set"): CqrsRawEvent<never> => ({
  id,
  schemaVersion: CQRS_SCHEMA_VERSION,
  kind,
  projectId: "p",
  fileId: "f1",
  cellId: id,
  author: "lead",
  payload: kind === "source.cell.visibility.set" ? { hidden: false } : { audioId: "t", recordingsOffsetMs: -4000 },
  clientTs: ++seq,
}) as unknown as CqrsRawEvent<never>

const TOKEN = async (): Promise<TokenMintResult> => ({ token: "tok", status: 200 })
const answer = (body: object) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }))

beforeEach(async () => {
  await resetOutboxConnectionForTests()
  await new Promise<void>((resolve) => {
    const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
    d.onblocked = () => resolve()
    d.onsuccess = () => resolve()
    d.onerror = () => resolve()
  })
})

describe("settleOwnEvent: an event is refused only when the server refuses IT", () => {
  it("another change refused in the same send leaves this one accepted, and is not claimed", async () => {
    await enqueueOutboxEvent(event("place-4", "cell.audio.place"))
    await enqueueOutboxEvent(event("show-3"))
    const heardElsewhere: RejectedEntry[][] = []
    const off = subscribeRejected((entries) => heardElsewhere.push(entries))
    const fetchImpl = answer({ accepted: [{ id: "show-3" }], rejected: [{ id: "place-4", status: 422, reason: "no such take" }] })
    const outcome = await settleOwnEvent("show-3", { getTokenForFile: TOKEN, fetchImpl: fetchImpl as unknown as typeof fetch })
    off()
    expect(outcome).toEqual({ kind: "accepted" })
    // The other change's refusal goes on to the tab-wide listeners, whose it is.
    expect(heardElsewhere.flat().map((e) => e.id)).toEqual(["place-4"])
  })

  it("its own refusal is its outcome", async () => {
    await enqueueOutboxEvent(event("show-3"))
    const fetchImpl = answer({ accepted: [], rejected: [{ id: "show-3", status: 403, reason: "role" }] })
    const outcome = await settleOwnEvent("show-3", { getTokenForFile: TOKEN, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(outcome).toMatchObject({ kind: "refused", status: 403 })
  })
})

describe("settleOwnEvent: a refusal that comes later", () => {
  it("is heard whenever it comes, once, when the flush gave up on the event", async () => {
    await enqueueOutboxEvent(event("show-3"))
    const offline = vi.fn(async () => { throw new TypeError("network down") })
    const refusedLater = vi.fn()
    const outcome = await settleOwnEvent("show-3", { getTokenForFile: TOKEN, fetchImpl: offline as unknown as typeof fetch }, { refusedLater })
    expect(outcome).toEqual({ kind: "accepted" })
    expect(refusedLater).not.toHaveBeenCalled()

    // Back online, the background flusher sends it; the server refuses it.
    const unsub = subscribeRejected((entries) => eventsRefusedLater(entries))
    await flushOutboxBatch({
      getTokenForFile: TOKEN,
      fetchImpl: answer({ accepted: [], rejected: [{ id: "show-3", status: 409, reason: "conflict" }] }) as unknown as typeof fetch,
    })
    unsub()
    eventsRefusedLater([{ id: "show-3", status: 409 }])
    expect(refusedLater).toHaveBeenCalledTimes(1)
    expect(refusedLater).toHaveBeenCalledWith({ status: 409, reason: "conflict" })
  })

  it("is not waited on once the event was settled in the flush", async () => {
    await enqueueOutboxEvent(event("show-3"))
    const refusedLater = vi.fn()
    await settleOwnEvent("show-3", { getTokenForFile: TOKEN, fetchImpl: answer({ accepted: [{ id: "show-3" }], rejected: [] }) as unknown as typeof fetch }, { refusedLater })
    eventsRefusedLater([{ id: "show-3", status: 403 }])
    expect(refusedLater).not.toHaveBeenCalled()
  })
})
