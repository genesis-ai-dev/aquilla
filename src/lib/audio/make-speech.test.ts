// Make speech (AQU-2577): the order the steps run in.
//
// WHY: the recipe spends the user's speech credits and writes takes. A line
// must not be spoken before it has text, must not be cloned when speaking
// failed, a failure must say why, and one failed line must not cost the lines
// after it.
import { describe, expect, it } from "vitest"
import {
  loadMakeSpeechRecipe,
  runMakeSpeech,
  saveMakeSpeechRecipe,
  stepsForLine,
  translateMissing,
  type MakeSpeechActions,
  type MakeSpeechRecipe,
} from "./make-speech"
import { onLine } from "./voice-runs"

const recipe = (over: Partial<MakeSpeechRecipe> = {}): MakeSpeechRecipe => ({
  readerVoiceId: "layla", clone: true, characterVoiceId: "chip", ...over,
})

describe("stepsForLine", () => {
  it("picks the speech steps a line needs", () => {
    const cases: [Partial<MakeSpeechRecipe>, boolean, string[]][] = [
      [{}, true, ["speak", "revoice"]],
      [{ clone: false }, true, ["speak"]],
      [{ characterVoiceId: null }, true, ["speak"]],
      // Reader and character are the same voice: nothing to clone into.
      [{ characterVoiceId: "layla" }, true, ["speak"]],
      // No text: nothing to say. Translating is translateMissing's job.
      [{}, false, []],
    ]
    for (const [over, hasText, steps] of cases) {
      expect(stepsForLine(recipe(over), hasText), JSON.stringify([over, hasText])).toEqual(steps)
    }
  })
})

describe("translateMissing", () => {
  it("drafts only the lines with no text, and leaves them for review", async () => {
    const text = new Set(["b"])
    const translated: string[] = []
    const actions: MakeSpeechActions = {
      hasText: (id) => text.has(id),
      translate: async (id) => { translated.push(id); text.add(id); return id !== "c" },
      speak: async () => true,
      revoice: async () => true,
      failureReason: (id, step) => `${step} ${id} failed: no model`,
    }
    const states = new Map<string, unknown>()
    const drafted = await translateMissing(["a", "b", "c"], actions, (id, s) => states.set(id, s))
    expect(translated).toEqual(["a", "c"])
    expect(drafted).toEqual(["a"])
    expect(Object.fromEntries(states)).toEqual({
      a: { kind: "review" },
      c: { kind: "failed", step: "translate", reason: "translate c failed: no model" },
    })
  })
})

describe("runMakeSpeech", () => {
  it("runs each line's steps in order, and a failed line does not stop the next", async () => {
    const calls: string[] = []
    const actions: MakeSpeechActions = {
      hasText: (id) => id !== "d",
      translate: async () => true,
      speak: async (id, voice) => { calls.push(`speak ${id} ${voice}`); return id !== "b" },
      revoice: async (id, voice) => {
        calls.push(`revoice ${id} ${voice}`)
        if (id === "c") throw new Error("Seed-VC timed out")
        return true
      },
      failureReason: () => "Inworld rejected the voice",
    }
    const seen: string[] = []
    const result = await runMakeSpeech(["a", "b", "c", "d"], recipe(), actions, (id, state) => {
      seen.push(`${id}:${state.kind}${"step" in state ? `:${state.step}` : ""}`)
    })
    expect(calls).toEqual([
      "speak a layla", "revoice a chip",
      "speak b layla",
      "speak c layla", "revoice c chip",
    ])
    expect(Object.fromEntries(result)).toEqual({
      a: { kind: "done" },
      b: { kind: "failed", step: "speak", reason: "Inworld rejected the voice" },
      c: { kind: "failed", step: "revoice", reason: "Seed-VC timed out" },
      d: { kind: "skipped" },
    })
    expect(seen.slice(0, 4)).toEqual(["a:waiting", "b:waiting", "c:waiting", "d:waiting"])
    expect(seen).toContain("a:running:revoice")
  })
})

describe("Stop while a line waits to try again (AQU-2924)", () => {
  const waitForStop = (signal?: AbortSignal) => new Promise<boolean>((resolve) => {
    signal?.addEventListener("abort", () => resolve(false))
  })

  it("puts the line back to waiting, not failed, and starts no other", async () => {
    const abort = new AbortController()
    const spoken: string[] = []
    const result = runMakeSpeech(["a", "b"], recipe(), {
      hasText: () => true,
      translate: async () => true,
      speak: (id, _voice, _delivery, signal) => { spoken.push(id); return waitForStop(signal) },
      revoice: async () => true,
      failureReason: () => undefined,
    }, () => {}, abort.signal)
    abort.abort()
    expect(Object.fromEntries(await result)).toEqual({ a: { kind: "waiting" }, b: { kind: "waiting" } })
    expect(spoken).toEqual(["a"])
  })

  it("finishes a line whose speech is already paid for, then starts no other", async () => {
    const abort = new AbortController()
    const calls: string[] = []
    const result = await runMakeSpeech(["a", "b"], recipe(), {
      hasText: () => true,
      translate: async () => true,
      // Stop is pressed while the line is being spoken.
      speak: async (id) => { calls.push(`speak ${id}`); abort.abort(); return true },
      revoice: async (id, _voice, run) => { calls.push(`revoice ${id} ${run?.paidFor}`); return true },
      failureReason: () => undefined,
    }, () => {}, abort.signal)
    expect(calls).toEqual(["speak a", "revoice a true"])
    expect(Object.fromEntries(result)).toEqual({ a: { kind: "done" }, b: { kind: "waiting" } })
  })

  it("never puts a spoken line back to waiting: the next run would pay for it again", async () => {
    const abort = new AbortController()
    const result = await runMakeSpeech(["a"], recipe(), {
      hasText: () => true,
      translate: async () => true,
      speak: async () => true,
      revoice: async () => { abort.abort(); return false },
      failureReason: () => undefined,
    }, () => {}, abort.signal)
    expect(result.get("a")).toEqual({ kind: "failed", step: "revoice" })
  })
})

describe("a line already being worked on (AQU-2924)", () => {
  it("is not spoken again by a second run, which shows how it came out", async () => {
    const spoken: string[] = []
    let finish: (ok: boolean) => void = () => {}
    const actions: MakeSpeechActions = {
      hasText: () => true,
      translate: async () => true,
      speak: async (id) => { spoken.push(id); return true },
      revoice: (id) => (id === "a" ? new Promise((resolve) => { finish = resolve }) : Promise.resolve(true)),
    }
    const first = new AbortController()
    const older = runMakeSpeech(["a", "b"], recipe(), actions, () => {}, first.signal)
    await new Promise((r) => setTimeout(r))
    // The panel is closed, opened again, and run on the same lines.
    first.abort()
    const again = runMakeSpeech(["a", "b"], recipe(), actions, () => {})
    await new Promise((r) => setTimeout(r))
    expect(spoken).toEqual(["a"])
    finish(true)
    expect(Object.fromEntries(await again)).toEqual({ a: { kind: "done" }, b: { kind: "done" } })
    expect(spoken).toEqual(["a", "b"])
    expect((await older).get("a")).toEqual({ kind: "done" })
    await runMakeSpeech(["a"], recipe({ clone: false }), actions, () => {})
    expect(spoken).toEqual(["a", "b", "a"])
  })

  it("is spoken by the second run when the first was stopped before speaking it", async () => {
    let calls = 0
    const actions: MakeSpeechActions = {
      hasText: () => true,
      translate: async () => true,
      speak: (_id, _voice, _delivery, signal) => ++calls === 1
        ? new Promise((resolve) => signal?.addEventListener("abort", () => setTimeout(() => resolve(false))))
        : Promise.resolve(true),
      revoice: async () => true,
    }
    const first = new AbortController()
    const older = runMakeSpeech(["a"], recipe({ clone: false }), actions, () => {}, first.signal)
    await new Promise((r) => setTimeout(r))
    first.abort()
    const again = await runMakeSpeech(["a"], recipe({ clone: false }), actions, () => {})
    expect((await older).get("a")).toEqual({ kind: "waiting" })
    expect(again.get("a")).toEqual({ kind: "done" })
    expect(calls).toBe(2)
  })

  it("is spoken again when the second run asks for something else", async () => {
    const spoken: string[] = []
    let finish: (ok: boolean) => void = () => {}
    let words = "one"
    const actions: MakeSpeechActions = {
      hasText: () => true, textOf: () => words, translate: async () => true, revoice: async () => true,
      speak: (_id, voice) => {
        spoken.push(`${voice} ${words}`)
        return spoken.length === 1 ? new Promise((resolve) => { finish = resolve }) : Promise.resolve(true)
      },
    }
    const older = runMakeSpeech(["a"], recipe({ clone: false }), actions, () => {})
    await new Promise((r) => setTimeout(r))
    const other = runMakeSpeech(["a"], recipe({ clone: false, readerVoiceId: "sam" }), actions, () => {})
    words = "two"
    const edited = runMakeSpeech(["a"], recipe({ clone: false }), actions, () => {})
    await new Promise((r) => setTimeout(r))
    expect(spoken).toEqual(["layla one"])
    finish(true)
    await Promise.all([older, other, edited])
    expect(spoken.slice().sort()).toEqual(["layla one", "layla two", "sam two"])
  })

  it("waits for another kind of run that is on it", async () => {
    const spoken: string[] = []
    let finish: () => void = () => {}
    const theirs = onLine("a", () => new Promise<void>((resolve) => { finish = resolve }))
    const mine = runMakeSpeech(["a"], recipe({ clone: false }), {
      hasText: () => true, translate: async () => true, revoice: async () => true,
      speak: async (id) => { spoken.push(id); return true },
    }, () => {})
    await new Promise((r) => setTimeout(r))
    expect(spoken).toEqual([])
    finish()
    await Promise.all([theirs, mine])
    expect(spoken).toEqual(["a"])
  })

  it("skips a line deleted while it waited, instead of calling it failed", async () => {
    let there = true
    const result = await runMakeSpeech(["a"], recipe(), {
      hasText: () => there,
      translate: async () => true,
      speak: async () => { there = false; return false },
      revoice: async () => true,
    }, () => {})
    expect(result.get("a")).toEqual({ kind: "skipped" })
  })
})

describe("the remembered recipe", () => {
  it("keeps the voices and the clone toggle, never the delivery", () => {
    saveMakeSpeechRecipe("p1", { ...recipe({ clone: false }), delivery: { settings: { speed: 1.2 }, tags: [] } })
    expect(loadMakeSpeechRecipe("p1")).toEqual(recipe({ clone: false }))
  })

  it("reads a recipe saved before the clone toggle as cloning when it named a character", () => {
    localStorage.clear()
    saveMakeSpeechRecipe("p2", recipe())
    const key = Object.keys(localStorage).find((k) => k.endsWith("p2"))
    expect(key).toBeDefined()
    localStorage.setItem(key ?? "", JSON.stringify({ translate: true, readerVoiceId: "layla", characterVoiceId: "chip" }))
    expect(loadMakeSpeechRecipe("p2")).toEqual(recipe())
  })
})
