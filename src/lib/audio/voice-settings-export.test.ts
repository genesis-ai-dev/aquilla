// AQU-3007: unit tests for voice-settings-export.ts

import { describe, it, expect } from "vitest"
import { voiceSettingsToText, voiceSettingsFilename } from "./voice-settings-export"
import type { Voice } from "@/lib/parsers/types"

const BASE_VOICE: Voice = {
  id: "v1",
  name: "Test Voice",
}

describe("voiceSettingsFilename", () => {
  it("slugifies the voice name", () => {
    expect(voiceSettingsFilename({ name: "My Voice" })).toBe("my-voice-settings.txt")
  })

  it("handles names with special chars", () => {
    expect(voiceSettingsFilename({ name: "Voice #1 (EL)" })).toBe("voice-1-el-settings.txt")
  })

  it("falls back to 'voice' for an empty name", () => {
    expect(voiceSettingsFilename({ name: "   " })).toBe("voice-settings.txt")
  })
})

describe("voiceSettingsToText", () => {
  it("includes the voice name and engine", () => {
    const text = voiceSettingsToText({ ...BASE_VOICE, provider: "inworld", voiceName: "Dennis" })
    expect(text).toContain("Name: Test Voice")
    expect(text).toContain("Engine: inworld")
    expect(text).toContain("Base voice: Dennis")
  })

  it("omits undefined optional fields", () => {
    const text = voiceSettingsToText(BASE_VOICE)
    // No accent, no prompt, no language when not set
    expect(text).not.toContain("Accent:")
    expect(text).not.toContain("Prompt:")
    expect(text).not.toContain("Language:")
  })

  it("includes ElevenLabs settings for elevenlabs provider", () => {
    const voice: Voice = {
      ...BASE_VOICE,
      provider: "elevenlabs",
      elevenLabs: {
        voiceId: "some-id",
        voiceName: "Rachel",
        category: "premade",
        modelId: "eleven_multilingual_v2",
        settings: { stability: 0.6, similarityBoost: 0.8, style: 0.1, speed: 1.0, speakerBoost: false },
      },
    }
    const text = voiceSettingsToText(voice)
    expect(text).toContain("Base voice: Rachel")
    expect(text).toContain("Voice category: premade")
    expect(text).toContain("Model: eleven_multilingual_v2")
    expect(text).toContain("Stability: 0.60 (60%)")
    expect(text).toContain("Similarity boost: 0.80 (80%)")
    expect(text).toContain("Speed: 1.00x")
    expect(text).toContain("Speaker boost: off")
  })

  it("never includes voiceId (API credential) in ElevenLabs output", () => {
    const voice: Voice = {
      ...BASE_VOICE,
      provider: "elevenlabs",
      elevenLabs: { voiceId: "secret-voice-id-abc123" },
    }
    const text = voiceSettingsToText(voice)
    expect(text).not.toContain("secret-voice-id-abc123")
  })

  it("notes a cloned ElevenLabs voice without exposing the id", () => {
    const voice: Voice = {
      ...BASE_VOICE,
      provider: "elevenlabs",
      elevenLabs: { voiceId: "clone-id", category: "cloned" },
    }
    const text = voiceSettingsToText(voice)
    expect(text).toContain("Instant Voice Clone")
    expect(text).not.toContain("clone-id")
  })

  it("notes an Inworld quick clone without exposing the reference id", () => {
    const voice: Voice = {
      ...BASE_VOICE,
      provider: "inworld",
      referenceAudioId: "projects/p/voices/v/clip.wav",
    }
    const text = voiceSettingsToText(voice)
    expect(text).toContain("Instant clone")
    expect(text).not.toContain("projects/p/voices/v/clip.wav")
  })

  it("includes Inworld speed, delivery, and quality", () => {
    const voice: Voice = {
      ...BASE_VOICE,
      provider: "inworld",
      speakingRate: 1.2,
      deliveryMode: "CREATIVE",
      audioQuality: "highest",
    }
    const text = voiceSettingsToText(voice)
    expect(text).toContain("Talking speed: 1.20x")
    expect(text).toContain("Delivery: CREATIVE")
    expect(text).toContain("Audio quality: highest")
  })

  it("omits Delivery for Standard quality (flash ignores it)", () => {
    const voice: Voice = {
      ...BASE_VOICE,
      provider: "inworld",
      audioQuality: "standard",
      deliveryMode: "CREATIVE",
    }
    const text = voiceSettingsToText(voice)
    expect(text).not.toContain("Delivery:")
  })

  it("includes custom voice type and speaker name without consent fields", () => {
    const voice: Voice = {
      ...BASE_VOICE,
      customVoice: {
        speakerName: "Alex",
        consentAttestedAt: "2024-01-01T00:00:00Z",
        consentAttestedBy: "user@example.com",
        consentStatementVersion: "1",
        trainingStartedAt: "2024-01-01T00:00:00Z",
      },
    }
    const text = voiceSettingsToText(voice)
    expect(text).toContain("Custom trained voice")
    expect(text).toContain("Speaker name: Alex")
    expect(text).not.toContain("consentAttestedBy")
    expect(text).not.toContain("user@example.com")
  })

  it("ends with a newline", () => {
    const text = voiceSettingsToText(BASE_VOICE)
    expect(text.endsWith("\n")).toBe(true)
  })
})
