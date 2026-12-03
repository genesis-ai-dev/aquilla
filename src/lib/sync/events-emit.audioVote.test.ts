// AQU-2733 review 5: a vote is painted onto the take the moment it is sent —
// every surface that votes goes through these two emitters, so "N words
// differ", the row's dot and the tab's dot follow the vote at once (offline
// too: the overlay lives as long as the event sits in the outbox).

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/posthog", () => ({
  default: { scope() { return { ...this, enabled: () => true } }, capture: vi.fn(), opt_in_capturing: vi.fn(), opt_out_capturing: vi.fn() },
}))
vi.mock("./outbox", () => ({
  enqueueOutboxEvent: vi.fn().mockResolvedValue(undefined),
  enqueueOutboxEvents: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("./cqrs-bridge", () => ({ getCqrsOutboxBridge: vi.fn().mockReturnValue(null) }))
vi.mock("./sync-worker-url", () => ({ syncWorkerHttpOrigin: vi.fn().mockReturnValue("http://localhost:8787") }))

import { clearOptimisticShadows, getOptimisticShadows } from "@/lib/audio/audio-attachments-bus"
import { emitCellAudioUnvalidate, emitCellAudioValidate } from "./events-emit"

const CELL = { projectId: "p1", fileId: "f1", cellId: "c1", author: "ana" }
const shadows = () => getOptimisticShadows("f1").get("c1") ?? []

describe("a vote is painted onto its take as it is sent", () => {
  beforeEach(() => clearOptimisticShadows("f1"))

  it("an approve paints your own vote, bound to its event", async () => {
    const id = await emitCellAudioValidate({ ...CELL, audioId: "a1.wav" })
    expect(shadows()).toMatchObject([{ kind: "vote", audioId: "a1.wav", username: "ana", vote: "mine" }])
    await Promise.resolve()
    expect(shadows()[0].eventId).toBe(id)
  })

  it("the app's automatic vote (and an Undo back to it) paints automatic", async () => {
    await emitCellAudioValidate({ ...CELL, audioId: "a1.wav", auto: true })
    expect(shadows()).toMatchObject([{ kind: "vote", vote: "auto" }])
  })

  it("a withdrawal paints no vote; a maintainer's removal of someone else's names them", async () => {
    await emitCellAudioUnvalidate({ ...CELL, audioId: "a1.wav" })
    expect(shadows()).toMatchObject([{ kind: "vote", username: "ana", vote: "none" }])
    await emitCellAudioUnvalidate({ ...CELL, audioId: "a1.wav", targetUsername: "rita" })
    expect(shadows().map((s) => s.kind === "vote" && s.username)).toEqual(["ana", "rita"])
  })
})
