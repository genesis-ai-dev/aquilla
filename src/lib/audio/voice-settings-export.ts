// AQU-3007: Export a voice's settings to a plain-text (.txt) file.
//
// The file is human-readable, one labelled setting per line, and never
// includes API keys, clone IDs, consent records, or any other credentials.
// Cloned and custom voices are supported — their text file notes the voice
// type but omits any private reference.

import type { Voice } from "@/lib/parsers/types"
import { DEFAULT_ELEVENLABS_SETTINGS } from "@/lib/audio/elevenlabs/settings"
import {
  DEFAULT_INWORLD_AUDIO_QUALITY,
  DEFAULT_INWORLD_DELIVERY_MODE,
  INWORLD_SPEAKING_RATE_DEFAULT,
} from "@/lib/audio/inworld-voice-settings"

/** Sanitise a free-text string for a single line of output. */
function safe(value: string | undefined): string {
  if (!value) return ""
  // Collapse newlines/tabs and trim so each setting stays on one line.
  return value.replace(/[\r\n\t]+/g, " ").trim()
}

/** Format a 0–1 percentage knob as "0.75 (75%)". */
function pct(value: number): string {
  return `${value.toFixed(2)} (${Math.round(value * 100)}%)`
}

/**
 * Serialise one voice's settings to a plain-text string.
 *
 * Rules:
 * - No API keys, voice-clone reference ids, consent records, or training ids.
 * - Cloned/custom voices say so, but do not expose the reference.
 * - Every field has a label so the file is self-documenting.
 */
export function voiceSettingsToText(voice: Voice): string {
  const lines: string[] = []

  const push = (label: string, value: string | number | boolean | undefined | null) => {
    if (value === undefined || value === null || value === "") return
    lines.push(`${label}: ${String(value)}`)
  }

  // ── Identity ────────────────────────────────────────────────────────────────
  push("Name", safe(voice.name))

  // Engine
  const provider = voice.provider ?? "inworld"
  push("Engine", provider)

  // ── Inworld / default engine ─────────────────────────────────────────────────
  if (provider === "inworld" || provider === "omnivoice") {
    if (voice.voiceName) push("Base voice", safe(voice.voiceName))
    if (voice.language) push("Language", safe(voice.language))
    if (voice.accent) push("Accent", safe(voice.accent))
    if (voice.pronunciationReference) push("Pronunciation reference", safe(voice.pronunciationReference))
    const quality = voice.audioQuality ?? DEFAULT_INWORLD_AUDIO_QUALITY
    push("Audio quality", quality)
    if (quality === "highest") {
      push("Delivery", voice.deliveryMode ?? DEFAULT_INWORLD_DELIVERY_MODE)
    }
    const rate = voice.speakingRate ?? INWORLD_SPEAKING_RATE_DEFAULT
    push("Talking speed", `${rate.toFixed(2)}x`)
    if (voice.prompt) push("Prompt", safe(voice.prompt))

    // Note cloned voice without exposing the reference id.
    if (voice.referenceAudioId) {
      lines.push("Voice type: Instant clone (reference clip stored in project)")
    }
  }

  // ── Gemini ───────────────────────────────────────────────────────────────────
  if (provider === "gemini") {
    if (voice.voiceName) push("Base voice", safe(voice.voiceName))
    if (voice.language) push("Language", safe(voice.language))
    if (voice.accent) push("Accent", safe(voice.accent))
    if (voice.model) push("Model", safe(voice.model))
    if (voice.prompt) push("Prompt", safe(voice.prompt))
  }

  // ── ElevenLabs ────────────────────────────────────────────────────────────────
  if (provider === "elevenlabs" && voice.elevenLabs) {
    const el = voice.elevenLabs
    if (el.voiceName) push("Base voice", safe(el.voiceName))
    // Category describes the voice type (premade/generated/professional) but not
    // a cloned voice's private reference.
    if (el.category) push("Voice category", el.category)
    if (el.modelId) push("Model", safe(el.modelId))

    const s = { ...DEFAULT_ELEVENLABS_SETTINGS, ...(el.settings ?? {}) }
    push("Stability", pct(s.stability))
    push("Similarity boost", pct(s.similarityBoost))
    push("Style", pct(s.style))
    push("Speed", `${s.speed.toFixed(2)}x`)
    push("Speaker boost", s.speakerBoost ? "on" : "off")

    // Note a cloned voice without exposing the ElevenLabs voiceId.
    if (el.category === "cloned" || voice.elevenLabsClone) {
      lines.push("Voice type: Instant Voice Clone (voice ID stored locally)")
    }
  }

  // ── MMS (device) ─────────────────────────────────────────────────────────────
  if (provider === "mms" || provider === "kokoro") {
    if (voice.language) push("Language", safe(voice.language))
  }

  // ── Custom trained voice ──────────────────────────────────────────────────────
  if (voice.customVoice) {
    lines.push("Voice type: Custom trained voice")
    if (voice.customVoice.speakerName) push("Speaker name", safe(voice.customVoice.speakerName))
  }

  // ── Character / library voice ─────────────────────────────────────────────────
  if (voice.libraryVoiceId) {
    lines.push("Voice type: Character voice (library)")
  }

  return lines.join("\n") + "\n"
}

/** Derive a safe filename from the voice's name. */
export function voiceSettingsFilename(voice: Pick<Voice, "name">): string {
  const slug = voice.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    || "voice"
  return `${slug}-settings.txt`
}
