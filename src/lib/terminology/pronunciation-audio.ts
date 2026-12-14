// Storing and reading a concept's pronunciation clip.
// Server: sync-worker/src/term-pronunciation.ts.
//
// A clip is stored FIRST and named by a `term.update` afterwards, so a failed
// upload never leaves a concept naming bytes that do not exist. A clip is read
// with the token in a header and played from the fetched bytes, so no token
// travels in a URL.
//
// A SUBSCRIBED term's clip (AQU-2825) lives under the termbase project, which
// the reader is usually no member of. The read then names the termbase in the
// path and the subscriber in `subscriberProjectId`, and sends the subscriber's
// own token: the subscription is what licenses it, server-side.

import { v7 as uuidv7 } from "uuid"
import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
import { MAX_PRONUNCIATION_AUDIO_BYTES } from "./pronunciation"

export class PronunciationAudioError extends Error {
  /** 0 when the clip was refused before any request (too large, not audio). */
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
    this.name = "PronunciationAudioError"
  }
}

const EXTENSION_BY_TYPE: Record<string, string> = {
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/flac": "flac",
}

function baseType(type: string): string {
  return type.split(";")[0].trim().toLowerCase()
}

/** True for a file the clip route will keep as audio. */
export function isPronunciationAudio(blob: Blob): boolean {
  return baseType(blob.type).startsWith("audio/")
}

function clipUrl(projectId: string, audioId: string, subscriberProjectId?: string): string {
  return (
    `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}` +
    `/term-audio/${encodeURIComponent(audioId)}` +
    (subscriberProjectId ? `?subscriberProjectId=${encodeURIComponent(subscriberProjectId)}` : "")
  )
}

/** Store `blob` as a new clip. Resolves with the name to save on the concept. */
export async function uploadPronunciationAudio(projectId: string, blob: Blob, jwt: string): Promise<string> {
  if (!isPronunciationAudio(blob)) throw new PronunciationAudioError(0, "not an audio file")
  if (blob.size === 0) throw new PronunciationAudioError(0, "empty clip")
  if (blob.size > MAX_PRONUNCIATION_AUDIO_BYTES) throw new PronunciationAudioError(413, "clip too large")
  const type = baseType(blob.type)
  const audioId = `${uuidv7()}.${EXTENSION_BY_TYPE[type] ?? "audio"}`
  const res = await fetch(clipUrl(projectId, audioId), {
    method: "PUT",
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": type },
    body: blob,
  })
  if (!res.ok) {
    throw new PronunciationAudioError(res.status, `pronunciation upload failed: HTTP ${res.status}`)
  }
  return audioId
}

/**
 * The clip's bytes.
 *
 * `projectId` is the project the clip is STORED under — the termbase's, for a
 * subscribed term. Pass the reader's own project as `subscriberProjectId`
 * then, and `jwt` stays the token for that project (AQU-2825).
 */
export async function fetchPronunciationAudio(
  projectId: string,
  audioId: string,
  jwt: string,
  options?: { subscriberProjectId?: string },
): Promise<Blob> {
  const res = await fetch(clipUrl(projectId, audioId, options?.subscriberProjectId), {
    headers: { Authorization: `Bearer ${jwt}` },
  })
  if (!res.ok) {
    throw new PronunciationAudioError(res.status, `pronunciation read failed: HTTP ${res.status}`)
  }
  return await res.blob()
}
