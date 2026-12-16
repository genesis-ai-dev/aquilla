// ElevenLabs engine defaults and pure helpers (AQU-2299).
//
// Kept apart from the network client so tts-providers.ts / change-voice.ts can
// import them without pulling fetch code into every voice surface.

import type { MessageKey } from "@/lib/i18n/messages/en"
import type { ElevenLabsVoiceSettings, ProjectTtsSettings, Voice } from "@/lib/parsers/types"

export const DEFAULT_ELEVENLABS_MODEL = "eleven_multilingual_v2"
/** The speech-to-speech model Change voice uses (POST /v1/voice-changer). */
export const ELEVENLABS_STS_MODEL = "eleven_multilingual_sts_v2"

/** The API's documented defaults (text-to-speech/convert `voice_settings`). */
export const DEFAULT_ELEVENLABS_SETTINGS: ElevenLabsVoiceSettings = {
  stability: 0.5,
  similarityBoost: 0.75,
  style: 0,
  speed: 1,
  speakerBoost: true,
}

/** Speed's documented range; the other sliders are 0–1. */
export const ELEVENLABS_SPEED_MIN = 0.7
export const ELEVENLABS_SPEED_MAX = 1.2

export interface ElevenLabsModelOption {
  id: string
  /** ElevenLabs' own product name — not translated. */
  name: string
  descriptionKey: MessageKey
}

/** Curated TTS models, in picker order. Mirrors ELEVENLABS_TTS_MODELS in
 *  sync-worker/src/elevenlabs-api.ts, which filters them to the account. */
export const ELEVENLABS_MODELS: readonly ElevenLabsModelOption[] = [
  { id: "eleven_v4", name: "Eleven v4", descriptionKey: "audio.elevenLabs.modelV4" },
  { id: "eleven_multilingual_v2", name: "Multilingual v2", descriptionKey: "audio.elevenLabs.modelMultilingualV2" },
  { id: "eleven_v3", name: "Eleven v3", descriptionKey: "audio.elevenLabs.modelV3" },
  { id: "eleven_flash_v2_5", name: "Flash v2.5", descriptionKey: "audio.elevenLabs.modelFlash" },
]

/** ElevenLabs recommends a minute or two of clean speech for an instant clone. */
export const ELEVENLABS_CLONE_MIN_SECONDS = 10
export const ELEVENLABS_CLONE_RECOMMENDED_SECONDS = 60
export const ELEVENLABS_CLONE_MAX_CLIPS = 25

/** Conversion fingerprint key — mirrors `elevenLabsVoiceKey` in sync-worker/src/elevenlabs.ts. */
export function elevenLabsConversionKey(voiceId: string): string {
  return `elevenlabs:${voiceId}`
}

export function isElevenLabsVoice(voice: Pick<Voice, "provider" | "elevenLabs">): boolean {
  return voice.provider === "elevenlabs" && Boolean(voice.elevenLabs?.voiceId)
}

/** A voice's settings with every missing knob at its default. */
export function elevenLabsSettingsOf(voice: Pick<Voice, "elevenLabs">): ElevenLabsVoiceSettings {
  return { ...DEFAULT_ELEVENLABS_SETTINGS, ...(voice.elevenLabs?.settings ?? {}) }
}

/**
 * ISO 639-1 code ElevenLabs' `language_code` accepts, from a lane's BCP-47
 * language ("es-419" → "es"). Undefined for anything else; the worker also
 * drops it for Multilingual v2, which detects the language itself.
 */
export function elevenLabsLanguageCode(language: string | undefined): string | undefined {
  const base = language?.trim().toLowerCase().split(/[-_]/)[0]
  return base && /^[a-z]{2}$/.test(base) ? base : undefined
}

/**
 * Models that read audio tags such as `[whispers]` in the text (AQU-2577).
 * ElevenLabs documents tags for v4 and v3 only; Multilingual v2 and Flash
 * would speak a tag aloud, so tags are left out of the text for them.
 */
export const ELEVENLABS_TAG_MODELS: ReadonlySet<string> = new Set(["eleven_v4", "eleven_v3"])

export function elevenLabsModelReadsTags(modelId: string | undefined): boolean {
  return ELEVENLABS_TAG_MODELS.has(modelId ?? DEFAULT_ELEVENLABS_MODEL)
}

/**
 * The project's ElevenLabs model (AQU-2698): what a voice with no model of its
 * own speaks with. Absent on a project that never chose one, which keeps
 * Multilingual v2. A stored id the picker no longer offers still counts: the
 * worker checks its shape, and ElevenLabs answers for a model it has retired.
 */
export function projectElevenLabsModel(settings: Pick<ProjectTtsSettings, "elevenLabsModel"> | undefined): string {
  const stored = settings?.elevenLabsModel?.trim()
  return stored || DEFAULT_ELEVENLABS_MODEL
}

/** The model a voice speaks with: its own, else the project's. */
export function elevenLabsModelOf(
  voice: Pick<Voice, "elevenLabs">,
  settings: Pick<ProjectTtsSettings, "elevenLabsModel"> | undefined,
): string {
  return voice.elevenLabs?.modelId || projectElevenLabsModel(settings)
}

/**
 * The voice as it is sent to the engine: its model filled in from the project
 * when it has none. Not for storing; a stored voice with no model follows the
 * project when the project changes.
 */
export function withProjectElevenLabsModel<V extends Pick<Voice, "elevenLabs">>(
  voice: V,
  settings: Pick<ProjectTtsSettings, "elevenLabsModel"> | undefined,
): V {
  if (!voice.elevenLabs || voice.elevenLabs.modelId) return voice
  return { ...voice, elevenLabs: { ...voice.elevenLabs, modelId: projectElevenLabsModel(settings) } }
}

/**
 * Choosing the project's model (AQU-2698): the project takes it and every
 * ElevenLabs voice follows it. Voices made before the project had a model each
 * stored Multilingual v2 as their own, so leaving them alone would change
 * nothing; a voice can pick its own again afterwards.
 */
export function projectElevenLabsModelPatch(
  voices: readonly Voice[],
  modelId: string,
): Pick<ProjectTtsSettings, "elevenLabsModel" | "voices"> {
  return {
    elevenLabsModel: modelId,
    voices: voices.map((voice) => {
      if (!voice.elevenLabs?.modelId) return voice
      const { modelId: _own, ...rest } = voice.elevenLabs
      return { ...voice, elevenLabs: rest }
    }),
  }
}

/** A model's name as ElevenLabs calls it, for either kind of model; the id when unknown. */
export function elevenLabsModelName(modelId: string): string {
  if (modelId === ELEVENLABS_STS_MODEL) return "Multilingual v2"
  return ELEVENLABS_MODELS.find((m) => m.id === modelId)?.name ?? modelId
}
