// How to say a concept's source term: a phonetic spelling, a recorded clip, or
// both. Voice actors meet Greek and Hebrew terms they have to say aloud.
//
// Every way in (a term.* payload, a JSONB row) goes through
// `coercePronunciation`: `audioId` becomes part of an R2 key, so a malformed
// value must never be stored.
//
// Relative imports only: the sync-worker projection imports this module.

import type { ConceptPronunciation } from "./model"

/** A clip's object name: a plain file name, never a path. */
const AUDIO_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}$/
export const MAX_PHONETIC_LENGTH = 200
/**
 * A pronunciation clip is one word or phrase. 5 MB is about 50 seconds of the
 * mono WAV the recorder makes. Enforced by the upload route and checked in the
 * client before the upload starts.
 */
export const MAX_PRONUNCIATION_AUDIO_BYTES = 5 * 1024 * 1024

/** A well-formed clip name; null when `value` is not one. */
export function pronunciationAudioIdOf(value: unknown): string | null {
  return typeof value === "string" && AUDIO_ID.test(value) ? value : null
}

/**
 * The pronunciation in `raw` (an object, or its JSON text), or undefined when
 * `raw` is not one. `{}` stays `{}`: it is how an update says "clear". A blank
 * spelling is dropped; a malformed `audioId` or an over-long spelling makes the
 * whole value malformed, so a bad write changes nothing.
 */
export function coercePronunciation(raw: unknown): ConceptPronunciation | undefined {
  let value = raw
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const { phonetic: phoneticRaw, audioId: audioIdRaw } = value as { phonetic?: unknown; audioId?: unknown }
  const out: ConceptPronunciation = {}
  if (phoneticRaw !== undefined) {
    if (typeof phoneticRaw !== "string") return undefined
    const phonetic = phoneticRaw.trim()
    if (phonetic.length > MAX_PHONETIC_LENGTH) return undefined
    if (phonetic) out.phonetic = phonetic
  }
  if (audioIdRaw !== undefined) {
    const audioId = pronunciationAudioIdOf(audioIdRaw)
    if (!audioId) return undefined
    out.audioId = audioId
  }
  return out
}

/** True when there is a spelling or a clip to show. */
export function hasPronunciation(value: ConceptPronunciation | undefined | null): value is ConceptPronunciation {
  return Boolean(value?.phonetic || value?.audioId)
}

/** The same pronunciation, comparing values; absent and `{}` are both "none". */
export function samePronunciation(a: ConceptPronunciation | undefined, b: ConceptPronunciation | undefined): boolean {
  return (a?.phonetic ?? "") === (b?.phonetic ?? "") && (a?.audioId ?? null) === (b?.audioId ?? null)
}
