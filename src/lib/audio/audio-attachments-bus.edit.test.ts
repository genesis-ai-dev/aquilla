// AQU-2540 (review): edits of one take still saving share one overlay, and it
// follows the newest edit's event, so it lasts until that edit has left the
// outbox — not the grace after the first one left.
import { beforeEach, describe, expect, it } from "vitest"
import { clearOptimisticShadows, getOptimisticShadows, injectOptimisticAudioEdit, markShadowsSettled } from "./audio-attachments-bus"
import type { AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"

const TAKE: AudioAttachmentOut = {
  audioId: "t1", url: "frontier-audio://t1.wav", slot: "recording", mimeType: "audio/wav", voiceId: null,
  referenceAudioId: null, durationMs: 4000, trimStartMs: null, trimEndMs: null, gainDb: null,
}
const shadow = () => getOptimisticShadows("f1").get("c1")?.[0]
// The workspace hands the bus its emits' promises, resolved once queued.
const queued = async (id: string) => { const p = Promise.resolve(id); await p; return p }
const tick = () => new Promise((r) => setTimeout(r, 0))

describe("an edit overlay with a second edit merged in", () => {
  beforeEach(() => clearOptimisticShadows("f1"))

  it("is one overlay with both edits' fields, bound to the newer event", async () => {
    injectOptimisticAudioEdit("f1", "c1", { ...TAKE, trimStartMs: 500 }, ["trimStartMs", "trimEndMs"], queued("evt-trim"))
    await tick()
    injectOptimisticAudioEdit("f1", "c1", { ...TAKE, gainDb: -6 }, ["gainDb", "fadeInMs", "fadeOutMs"], queued("evt-gain"))
    await tick()
    expect(getOptimisticShadows("f1").get("c1")).toHaveLength(1)
    expect(shadow()).toMatchObject({ eventId: "evt-gain", phase: "queued", att: { trimStartMs: 500, gainDb: -6 } })
    const s = shadow()
    expect(s?.kind === "attach" ? s.fields : null).toEqual(["trimStartMs", "trimEndMs", "gainDb", "fadeInMs", "fadeOutMs"])
  })

  it("does not start its grace when the first edit's event leaves the outbox", async () => {
    injectOptimisticAudioEdit("f1", "c1", { ...TAKE, trimStartMs: 500 }, ["trimStartMs", "trimEndMs"], queued("evt-trim"))
    await tick()
    injectOptimisticAudioEdit("f1", "c1", { ...TAKE, gainDb: -6 }, ["gainDb", "fadeInMs", "fadeOutMs"], queued("evt-gain"))
    await tick()
    expect(markShadowsSettled("f1", new Set(["evt-trim"]), Date.now())).toBe(false)
    expect(shadow()?.phase).toBe("queued")
  })
})
