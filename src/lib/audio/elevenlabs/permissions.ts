// The permissions a restricted ElevenLabs API key needs for everything Aquilla
// does with it (AQU-2811), shown under the key field so a user can make the
// right key the first time.
//
// Derived from the upstream calls the sync-worker makes with the user's key
// (sync-worker/src/elevenlabs-api.ts) — change this list with that file:
//   POST /v1/text-to-speech/{voice_id}    read a line aloud, voice previews   → Text to Speech
//   POST /v1/voice-changer/{voice_id}     Change voice on a take              → Speech to Speech
//   GET  /v2/voices                       your voices; the connect check     → Voices (read)
//   GET  /v1/shared-voices                search the voice library           → Voices (read)
//   POST /v1/voices/add/{owner}/{voice}   add a library voice to the account → Voices (write)
//   POST /v1/voices/add                   Instant Voice Clone                → Voices (write)
//   GET  /v1/models                       the model picker                   → Models
//   GET  /v1/user/subscription            characters left, plan can clone    → User (read), optional:
//                                         a key without it still connects (AQU-2572,
//                                         connectElevenLabsAccount) and shows "Connected".

import type { MessageKey } from "@/lib/i18n/messages/en"

/** The access to pick for a scope on ElevenLabs' API-key page. "access" is an on/off scope. */
export type ElevenLabsPermissionLevel = "access" | "read" | "write"

export interface ElevenLabsKeyPermission {
  /** The scope's name on ElevenLabs' API-key page (English there, so shown as is). */
  scope: string
  level: ElevenLabsPermissionLevel
  /** ElevenLabs' own permission ids this covers, as its missing-permission errors name them. */
  ids: readonly string[]
  /** i18n key: what Aquilla uses it for. */
  purposeKey: MessageKey
  /** Not needed to work; only adds the quota line. */
  optional?: boolean
}

export const ELEVENLABS_KEY_PERMISSIONS: readonly ElevenLabsKeyPermission[] = [
  { scope: "Text to Speech", level: "access", ids: ["text_to_speech"], purposeKey: "audio.elevenLabs.permission.textToSpeech" },
  { scope: "Speech to Speech", level: "access", ids: ["speech_to_speech"], purposeKey: "audio.elevenLabs.permission.speechToSpeech" },
  { scope: "Voices", level: "write", ids: ["voices_read", "voices_write"], purposeKey: "audio.elevenLabs.permission.voices" },
  { scope: "Models", level: "access", ids: ["models_read"], purposeKey: "audio.elevenLabs.permission.models" },
  { scope: "User", level: "read", ids: ["user_read"], purposeKey: "audio.elevenLabs.permission.user", optional: true },
]

const LEVEL_LABEL: Record<ElevenLabsPermissionLevel, string | null> = { access: null, read: "Read", write: "Write" }

/** The chip text, matching ElevenLabs' page: "Text to Speech", "Voices: Write". */
export function elevenLabsPermissionLabel(permission: ElevenLabsKeyPermission): string {
  const level = LEVEL_LABEL[permission.level]
  return level ? `${permission.scope}: ${level}` : permission.scope
}
