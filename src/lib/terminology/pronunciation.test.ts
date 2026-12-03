// A concept's pronunciation on its way in. Why it matters: `audioId` becomes
// part of an R2 key and the value replaces the stored one wholesale, so a
// malformed value must be refused whole, never half-applied.
import { describe, it, expect } from "vitest"
import {
  MAX_PHONETIC_LENGTH,
  coercePronunciation,
  hasPronunciation,
  samePronunciation,
} from "./pronunciation"

const CLIP = "0198abc1-2345-7def-89ab-0123456789ab.wav"

describe("coercePronunciation", () => {
  it("keeps a spelling and a clip, from an object or its JSON text", () => {
    expect(coercePronunciation({ phonetic: " eks-uh-JEE-sis ", audioId: CLIP })).toEqual({
      phonetic: "eks-uh-JEE-sis",
      audioId: CLIP,
    })
    expect(coercePronunciation(`{"audioId":"${CLIP}"}`)).toEqual({ audioId: CLIP })
  })

  it("keeps `{}` as `{}`, because that is how an update clears it", () => {
    expect(coercePronunciation({})).toEqual({})
    expect(coercePronunciation({ phonetic: "   " })).toEqual({})
  })

  it("refuses a clip name that could act as a path", () => {
    for (const audioId of ["../x.wav", "a/b.wav", "a\\b.wav", "", ".hidden", 42, "x".repeat(200)]) {
      expect(coercePronunciation({ audioId })).toBeUndefined()
    }
  })

  it("refuses the whole value when one part is malformed, so the good part is not saved alone", () => {
    // Saving only the spelling would silently drop the concept's stored clip.
    expect(coercePronunciation({ phonetic: "ok", audioId: "a/b" })).toBeUndefined()
    expect(coercePronunciation({ phonetic: "x".repeat(MAX_PHONETIC_LENGTH + 1), audioId: CLIP })).toBeUndefined()
    expect(coercePronunciation({ phonetic: 7 })).toBeUndefined()
  })

  it("refuses anything that is not an object", () => {
    for (const raw of [null, 3, "not json", [], "[]"]) expect(coercePronunciation(raw)).toBeUndefined()
  })
})

describe("hasPronunciation / samePronunciation", () => {
  it("treats absent and `{}` as none, and as equal", () => {
    expect(hasPronunciation(undefined)).toBe(false)
    expect(hasPronunciation({})).toBe(false)
    expect(hasPronunciation({ phonetic: "x" })).toBe(true)
    expect(samePronunciation(undefined, {})).toBe(true)
  })

  it("sees a new clip under the same spelling as a change", () => {
    // Re-recording keeps the spelling; the delta must still send the new clip.
    expect(samePronunciation({ phonetic: "x", audioId: CLIP }, { phonetic: "x", audioId: "other.wav" })).toBe(false)
    expect(samePronunciation({ phonetic: "x", audioId: CLIP }, { audioId: CLIP, phonetic: "x" })).toBe(true)
  })
})
