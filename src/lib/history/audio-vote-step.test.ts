// AQU-2733 review 5: the wiring between a vote, its history step and the
// Undo that brings it back. A step records that your vote was automatic
// before; Undo then re-sends it with the automatic mark.

import { describe, it, expect, vi } from "vitest"
import { audioVoteStepData, sendAudioVote } from "./audio-vote-step"
import { editStepHandlers, type EditStepContext } from "./edit-steps"

describe("audioVoteStepData — what a vote's step remembers", () => {
  it("marks the step when your vote was automatic before", () => {
    expect(audioVoteStepData("c", "a", true, "auto")).toEqual({ cellId: "c", audioId: "a", voted: true, before: "auto" })
    expect(audioVoteStepData("c", "a", false, "auto")).toEqual({ cellId: "c", audioId: "a", voted: false, before: "auto" })
  })
  it("leaves it unmarked otherwise", () => {
    expect(audioVoteStepData("c", "a", true, "none")).toEqual({ cellId: "c", audioId: "a", voted: true })
    expect(audioVoteStepData("c", "a", false, "mine")).toEqual({ cellId: "c", audioId: "a", voted: false })
  })
})

describe("sendAudioVote — the vote Undo and Redo send", () => {
  const base = { projectId: "p", fileId: "f", cellId: "c", audioId: "a", author: "ana", surface: "cell" as const }
  const emitters = () => ({ validate: vi.fn(async () => "e1"), unvalidate: vi.fn(async () => "e2") })

  it("an automatic vote goes back with the automatic mark", async () => {
    const e = emitters()
    await sendAudioVote("auto", base, e)
    expect(e.validate).toHaveBeenCalledWith({ ...base, auto: true })
    expect(e.unvalidate).not.toHaveBeenCalled()
  })
  it("your own vote goes without it; none withdraws", async () => {
    const e = emitters()
    await sendAudioVote("mine", base, e)
    expect(e.validate).toHaveBeenCalledWith(base)
    await sendAudioVote("none", base, e)
    expect(e.unvalidate).toHaveBeenCalledWith(base)
  })

  it("end to end: Undo of an approve that replaced your automatic vote re-sends it automatic", async () => {
    const e = emitters()
    let now: "none" | "auto" | "mine" = "mine"
    const ctx = {
      readAudioVote: () => now,
      setAudioVote: async (cellId: string, audioId: string, to: "none" | "auto" | "mine") => {
        await sendAudioVote(to, { ...base, cellId, audioId }, e)
        now = to
      },
    } as unknown as EditStepContext
    const h = editStepHandlers(ctx)["vote.audio"] as unknown as { undo(d: unknown): Promise<unknown>; redo(d: unknown): Promise<unknown> }
    const step = audioVoteStepData("c", "a", true, "auto")
    expect(await h.undo(step)).toEqual({ kind: "done" })
    expect(e.validate).toHaveBeenLastCalledWith({ ...base, auto: true })
    expect(await h.redo(step)).toEqual({ kind: "done" })
    expect(e.validate).toHaveBeenLastCalledWith(base)
  })
})
