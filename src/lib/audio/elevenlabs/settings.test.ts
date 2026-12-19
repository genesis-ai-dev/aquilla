// The project's ElevenLabs model (AQU-2698).
//
// WHY: LOTE wanted every take made with Eleven v3 and had no place to say so;
// each voice carried its own model, and new voices were stamped Multilingual
// v2. These are the rules that make one project-wide choice hold: which model
// a voice speaks with, and what choosing a model for the project writes.
import { describe, expect, it } from "vitest"
import {
  DEFAULT_ELEVENLABS_MODEL,
  elevenLabsModelName,
  elevenLabsModelOf,
  projectElevenLabsModel,
  projectElevenLabsModelPatch,
  withProjectElevenLabsModel,
} from "./settings"
import type { Voice } from "@/lib/parsers/types"

const mazen: Voice = { id: "mazen", name: "Mazen", provider: "elevenlabs", elevenLabs: { voiceId: "el1" } }
const chip: Voice = { id: "chip", name: "Chip", provider: "elevenlabs", elevenLabs: { voiceId: "el2", modelId: "eleven_v4", settings: { stability: 0.4, similarityBoost: 0.9, style: 0, speed: 1, speakerBoost: true } } }
const narrator: Voice = { id: "narrator", name: "Narrator", provider: "inworld", voiceName: "Dennis" }

describe("the project's ElevenLabs model", () => {
  it("is Multilingual v2 until the project chooses one, so untouched projects keep their model", () => {
    expect(projectElevenLabsModel(undefined)).toBe(DEFAULT_ELEVENLABS_MODEL)
    expect(projectElevenLabsModel({})).toBe("eleven_multilingual_v2")
    expect(projectElevenLabsModel({ elevenLabsModel: " " })).toBe("eleven_multilingual_v2")
    expect(projectElevenLabsModel({ elevenLabsModel: "eleven_v3" })).toBe("eleven_v3")
  })

  it("is what a voice speaks with unless the voice chose its own", () => {
    const v3 = { elevenLabsModel: "eleven_v3" }
    expect(elevenLabsModelOf(mazen, v3)).toBe("eleven_v3")
    expect(elevenLabsModelOf(chip, v3)).toBe("eleven_v4")
    expect(elevenLabsModelOf(mazen, undefined)).toBe("eleven_multilingual_v2")
  })

  it("is filled into the voice sent to the engine, without touching a voice that has its own", () => {
    const v3 = { elevenLabsModel: "eleven_v3" }
    expect(withProjectElevenLabsModel(mazen, v3).elevenLabs).toEqual({ voiceId: "el1", modelId: "eleven_v3" })
    expect(withProjectElevenLabsModel(chip, v3)).toBe(chip)
    expect(withProjectElevenLabsModel(narrator, v3)).toBe(narrator)
    // The stored voice is not changed: it must keep following the project.
    expect(mazen.elevenLabs).toEqual({ voiceId: "el1" })
  })

  it("choosing one puts every ElevenLabs voice on it and leaves everything else about them alone", () => {
    const patch = projectElevenLabsModelPatch([mazen, chip, narrator], "eleven_v3")
    expect(patch.elevenLabsModel).toBe("eleven_v3")
    const [m, c, n] = patch.voices ?? []
    expect(m).toBe(mazen)
    expect(n).toBe(narrator)
    expect(c.elevenLabs).toEqual({ voiceId: "el2", settings: chip.elevenLabs?.settings })
    for (const voice of patch.voices ?? []) expect(elevenLabsModelOf(voice, patch)).toBe(voice.provider === "elevenlabs" ? "eleven_v3" : "eleven_v3")
  })

  it("names a model as ElevenLabs does, and falls back to the id for one it does not know", () => {
    expect(elevenLabsModelName("eleven_v3")).toBe("Eleven v3")
    expect(elevenLabsModelName("eleven_multilingual_sts_v2")).toBe("Multilingual v2")
    expect(elevenLabsModelName("eleven_v9")).toBe("eleven_v9")
  })
})
