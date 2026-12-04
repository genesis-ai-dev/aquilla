import { describe, expect, it } from "vitest"
import { ELEVENLABS_KEY_PERMISSIONS, elevenLabsPermissionLabel } from "./permissions"

describe("ELEVENLABS_KEY_PERMISSIONS (AQU-2811)", () => {
  it("covers every ElevenLabs permission the worker's upstream calls need", () => {
    // sync-worker/src/elevenlabs-api.ts: tts, voice-changer, /v2/voices +
    // /v1/shared-voices, /v1/voices/add (+ library add), /v1/models, /v1/user/subscription.
    expect(ELEVENLABS_KEY_PERMISSIONS.flatMap((p) => p.ids).sort()).toEqual([
      "models_read", "speech_to_speech", "text_to_speech", "user_read", "voices_read", "voices_write",
    ])
  })
  it("marks only User: Read optional (a key without it still connects, AQU-2572)", () => {
    expect(ELEVENLABS_KEY_PERMISSIONS.filter((p) => p.optional).map(elevenLabsPermissionLabel)).toEqual(["User: Read"])
  })
  it("labels scopes the way ElevenLabs' key page does", () => {
    expect(ELEVENLABS_KEY_PERMISSIONS.map(elevenLabsPermissionLabel)).toEqual([
      "Text to Speech", "Speech to Speech", "Voices: Write", "Models", "User: Read",
    ])
  })
})
