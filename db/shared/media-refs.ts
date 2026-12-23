// AQU-2114 — the one copy of "which R2 media objects a project still
// references", shared by the two jobs that must never disagree about it:
//
//   • the nightly R2 cleanup (AQU-1856, sync-worker/src/r2-gc.ts) deletes
//     everything NOT in this set;
//   • the dev audio copy (scripts/dev-audio-copy.ts) copies exactly what IS in
//     this set from the prod bucket into the dev bucket.
//
// A second, drifted copy of these queries would mean dev copies objects its own
// nightly cleanup then deletes, every night. So the queries live here, keyed on
// the bare `AquillaDb` handle (db/shim/postgres.ts) that both a Worker and a
// `tsx` maintenance script can supply, and `r2-gc.ts` re-exports them for its
// existing callers.
//
// The commentary on WHY each reference is kept came with the queries from the
// cleanup, and is as load-bearing here: a reference missed here is media the
// cleanup deletes and the copy never restores.

import type { AquillaDb } from "../shim/postgres"
import { isUndefinedTableError } from "./tts-settings-rows"

export type GcNamespace = "audio" | "voice" | "artifact"

/** Suffix of the Inworld instant-clone id cache that rides alongside a quick
 *  clone's reference clip (sync-worker/src/tts.ts); it maps onto its clip so it
 *  lives or dies with it. */
export const CLONE_CACHE_SUFFIX = ".inworld.json"
/** AQU-2095: suffix of the stored-waveform sidecar that rides alongside a clip.
 *  Mirrors PEAKS_SIDECAR_SUFFIX in src/lib/audio/peaks-sidecar.ts. */
export const PEAKS_SIDECAR_SUFFIX = ".peaks"

/** AQU-2671: an AI voice made in the browser uploads its compressed take and
 *  the original WAV under the same base id (src/lib/audio/lossless-sibling.ts),
 *  and no cell_audio row names the WAV. So every `<base>.wav` audio key
 *  classifies onto this base ref, `{fileId}/{base}#lossless-sibling`, which names
 *  no object; `loadAudioRefs` adds it for each live name `<base>.webm`,
 *  `.opus`, `.mp3` — or `.wav`, so a take that IS a WAV still keeps itself. */
export const LOSSLESS_SIBLING_REF_SUFFIX = "#lossless-sibling"
const LOSSLESS_SIBLING_EXT = ".wav"
const LOSSLESS_SIBLING_OWNER_EXTS = [".webm", ".opus", ".mp3", LOSSLESS_SIBLING_EXT]

/** The base ref a `.wav` sibling of `name` classifies onto, or null when `name`
 *  is not a kind of take that can own one. Case-insensitive, as the sweep is. */
export function losslessSiblingRef(name: string): string | null {
  const lower = name.toLowerCase()
  const ext = LOSSLESS_SIBLING_OWNER_EXTS.find((e) => lower.endsWith(e))
  if (!ext || name.length === ext.length) return null
  return name.slice(0, -ext.length) + LOSSLESS_SIBLING_REF_SUFFIX
}

/**
 * Split a bucket key (prefix already stripped) into the namespace it belongs to
 * and the identity to look up. Returns null for anything not swept — which is
 * everything except the three media namespaces.
 */
export function classifyKey(rest: string): { namespace: GcNamespace; projectId: string; ref: string } | null {
  const parts = rest.split("/")
  if (parts[0] === "projects") {
    // projects/{pid}/files/{fid}/audio/{audioId}
    if (parts.length === 6 && parts[2] === "files" && parts[4] === "audio") {
      const [, projectId, , fileId, , audioId] = parts
      if (!projectId || !fileId || !audioId) return null
      // AQU-2095: a `.peaks` sidecar is the clip's waveform, not a clip of its
      // own — no cell_audio row will ever name it. Map it back onto the clip it
      // describes, as the voice namespace does for the clone cache, so it is
      // kept while the clip is live and collected with it.
      const clip = audioId.endsWith(PEAKS_SIDECAR_SUFFIX)
        ? audioId.slice(0, -PEAKS_SIDECAR_SUFFIX.length)
        : audioId
      if (!clip) return null
      // AQU-2671: a WAV is matched by base id, to the live take beside it.
      const ref = clip.toLowerCase().endsWith(LOSSLESS_SIBLING_EXT)
        ? (losslessSiblingRef(clip) ?? clip)
        : clip
      return { namespace: "audio", projectId, ref: `${fileId}/${ref}` }
    }
    // projects/{pid}/voices/{refId} and the {refId}.inworld.json clone cache,
    // which lives or dies with the clip it was derived from. Custom-voice
    // consent records (voices/custom/{voiceId}/consent.json) are deeper and
    // never classified, so never swept.
    if (parts.length === 4 && parts[2] === "voices") {
      const [, projectId, , name] = parts
      if (!projectId || !name) return null
      const ref = name.endsWith(CLONE_CACHE_SUFFIX)
        ? name.slice(0, -CLONE_CACHE_SUFFIX.length)
        : name
      if (!ref) return null
      return { namespace: "voice", projectId, ref }
    }
    return null
  }
  if (parts[0] === "artifacts") {
    // artifacts/{pid}/{artifactId} and artifacts/{pid}/{artifactId}/original.ext
    if (parts.length === 3 || parts.length === 4) {
      const [, projectId, artifactId] = parts
      if (!projectId || !artifactId) return null
      return { namespace: "artifact", projectId, ref: artifactId }
    }
    return null
  }
  return null
}

/**
 * The audio object a take's url plays: `frontier-audio://{name}` names an
 * object in the take's own file; an `/audio/{project}/{file}/{name}` path names
 * its file too. Anything else (an outside media URL, a legacy LFS link) is not
 * in this bucket and keeps nothing alive.
 */
export function playedObject(url: string | null): { fileId: string | null; name: string } | null {
  if (!url) return null
  const scheme = "frontier-audio://"
  if (url.startsWith(scheme)) {
    const name = url.slice(scheme.length)
    return name && !name.includes("/") ? { fileId: null, name } : null
  }
  const path = url.match(/^\/audio\/[^/]+\/([^/]+)\/([^/]+)$/)
  if (path) return { fileId: decodeURIComponent(path[1]!), name: decodeURIComponent(path[2]!) }
  return null
}

/** Library step 2, slice 0: how long a REMOVED take keeps its audio, counted
 *  from its removal (`cell_audio.deleted_ts`). Undo brings a removed take
 *  back by choosing it again, so its bytes must outlive the removal for as
 *  long as Undo (and, later, the Library's Delete) can offer it back. The one
 *  number to change; 30 days is the pick pending Sam's answer (question 342). */
export const REMOVED_AUDIO_KEEP_DAYS = 30
export const REMOVED_AUDIO_KEEP_MS = REMOVED_AUDIO_KEEP_DAYS * 24 * 60 * 60 * 1000
/** When a take removed before migration 0243 counts as removed: nobody wrote
 *  that down, and most lost their audio long ago, but one removed just before
 *  the release still has it and gets its window too. A day by which 0243 is
 *  live; a window after it, this does nothing. */
export const REMOVED_BEFORE_STAMPS_TS = Date.UTC(2027, 0, 15)

/** Every `(fileId, audioId)` an audio object is still reachable through.
 *  `now` is the clock the removed-take window is measured on (the sweep
 *  passes its own, so a test can move it). */
export async function loadAudioRefs(
  db: AquillaDb,
  projectId: string,
  now: number = Date.now(),
): Promise<Set<string>> {
  const refs = new Set<string>()
  // Every name also keeps its `.wav` sibling's base ref (AQU-2671), which is how
  // `classifyKey` spells every `.wav` key — a WAV take included.
  const add = (fileId: string, name: string) => {
    refs.add(`${fileId}/${name}`)
    const sibling = losslessSiblingRef(name)
    if (sibling) refs.add(`${fileId}/${sibling}`)
  }
  // Live takes, and takes removed less than REMOVED_AUDIO_KEEP_MS ago.
  // `deleted = 1` is the soft-delete the projection writes; once its window
  // has passed its bytes ARE collectable — that is the point of sweeping
  // regenerated and removed takes. Inside the window they are kept, because
  // Undo un-deletes the row and would otherwise hand back a take with no
  // sound. A row removed before migration 0243 has no `deleted_ts`; see
  // REMOVED_BEFORE_STAMPS_TS.
  //
  // A live take keeps three names alive, not one: its own id, the object its
  // url plays, and the take it was cut from. They differ for a cut piece
  // (AQU-1767): `cell.audio.cut` gives each later piece a new id but the SAME
  // url, so every piece plays the original take's bytes. Keyed on the id alone,
  // deleting a cut take's first piece (the original row) left those bytes with
  // no live id, and the next sweep deleted the audio the surviving pieces play.
  const takes = await db
    .prepare(
      `SELECT file_id, audio_id, url, piece_of FROM cell_audio
        WHERE project_id = ? AND (deleted = 0 OR COALESCE(deleted_ts, ?) > ?)`,
    )
    .bind(projectId, REMOVED_BEFORE_STAMPS_TS, now - REMOVED_AUDIO_KEEP_MS)
    .all<{ file_id: string; audio_id: string; url: string | null; piece_of: string | null }>()
  for (const r of takes.results ?? []) {
    add(r.file_id, r.audio_id)
    if (r.piece_of) add(r.file_id, r.piece_of)
    const played = playedObject(r.url)
    if (played) add(played.fileId ?? r.file_id, played.name)
  }

  // Agent-API audio artifacts: the bytes sit in the per-file audio layout keyed
  // by the artifact id standing in for a file id (schema.sql, 0064).
  const artifactAudio = await db
    .prepare(
      `SELECT id::text AS id, audio_id FROM artifacts
        WHERE project_id = ? AND kind = 'audio' AND audio_id IS NOT NULL`,
    )
    .bind(projectId)
    .all<{ id: string; audio_id: string }>()
  for (const r of artifactAudio.results ?? []) {
    add(r.id, r.audio_id)
    // `uuid::text` is canonical lowercase; the key was written from whatever the
    // uploader generated. They agree today, but a case mismatch would read as
    // "orphaned" and delete referenced media, so admit both spellings — a false
    // KEEP costs storage, a false DELETE costs someone's audio.
    add(r.id.toLowerCase(), r.audio_id)
  }

  // A queued/running diarization job still has to fetch its input.
  const jobs = await db
    .prepare(
      `SELECT file_id, audio_object FROM diarization_jobs
        WHERE project_id = ? AND status IN ('queued', 'running')`,
    )
    .bind(projectId)
    .all<{ file_id: string; audio_object: string }>()
  for (const r of jobs.results ?? []) add(r.file_id, r.audio_object)

  return refs
}

/**
 * Every voices/ clip id a voice or a take still points at, as far as Postgres
 * can tell. Custom-voice training recordings are named only by their consent
 * record in R2, not by any row — the sweep adds those itself
 * (`customVoiceTrainingRefs`, read by sync-worker/src/r2-gc.ts).
 */
export async function loadVoiceRefs(
  db: AquillaDb,
  projectId: string,
  now: number = Date.now(),
): Promise<Set<string>> {
  const refs = new Set<string>()
  // The voice library lives in the project settings blob, so a clip assigned
  // to a voice is in use even before it has voiced a single line:
  //   • designPreviewAudioId — the Inworld voice-design preview the voice
  //     plays back when opened (docs/INWORLD-TTS.md);
  //   • referenceAudioId — an Inworld quick clone's clip (and, on voices from
  //     before AQU-2291, a Seed-VC clone's: kept too — a false KEEP costs
  //     storage, a false DELETE costs someone's audio).
  const voices = await db
    .prepare(
      `SELECT DISTINCT r.ref
         FROM project_settings ps,
              jsonb_array_elements(
                CASE WHEN jsonb_typeof(ps.settings::jsonb -> 'ttsSettings' -> 'voices') = 'array'
                     THEN ps.settings::jsonb -> 'ttsSettings' -> 'voices'
                     ELSE '[]'::jsonb END
              ) AS v,
              LATERAL (VALUES (v->>'designPreviewAudioId'), (v->>'referenceAudioId')) AS r(ref)
        WHERE ps.project_id = ? AND r.ref IS NOT NULL`,
    )
    .bind(projectId)
    .all<{ ref: string }>()
  for (const r of voices.results ?? []) if (r.ref) refs.add(r.ref)

  // AQU-2940: a project's voices are rows once it has moved, and the document
  // then holds only the voices that could not be rows. Both are read: a clip
  // missed here is a clip the sweep deletes.
  try {
    const rowVoices = await db
      .prepare(
        `SELECT DISTINCT r.ref
           FROM project_tts_voices v,
                LATERAL (VALUES (v.voice->>'designPreviewAudioId'), (v.voice->>'referenceAudioId')) AS r(ref)
          WHERE v.project_id = ? AND r.ref IS NOT NULL`,
      )
      .bind(projectId)
      .all<{ ref: string }>()
    for (const r of rowVoices.results ?? []) if (r.ref) refs.add(r.ref)
  } catch (err) {
    // The table is not there yet (worker deployed before migration 0226): no
    // project has rows, so the document above is the whole library.
    if (!isUndefinedTableError(err)) throw err
  }

  // And any take that records the voices/ clip it was made from, so "revert
  // to source" keeps working — a removed take inside its keep window too
  // (REMOVED_AUDIO_KEEP_MS), since Undo can bring it back.
  const takes = await db
    .prepare(
      `SELECT DISTINCT reference_audio_id AS ref FROM cell_audio
        WHERE project_id = ? AND (deleted = 0 OR COALESCE(deleted_ts, ?) > ?) AND reference_audio_id IS NOT NULL`,
    )
    .bind(projectId, REMOVED_BEFORE_STAMPS_TS, now - REMOVED_AUDIO_KEEP_MS)
    .all<{ ref: string }>()
  for (const r of takes.results ?? []) if (r.ref) refs.add(r.ref)

  return refs
}

/** Custom-voice consent records: `voices/custom/{voiceId}/consent.json` under a
 *  project prefix. Mirrors `customVoiceConsentKey` in sync-worker/src/custom-voice.ts. */
export const CUSTOM_VOICE_CONSENT_RE = /\/voices\/custom\/[^/]+\/consent\.json$/

/**
 * The training recordings a custom voice's consent record names. They live in
 * the same voices/ store as every other clip and no Postgres row points at
 * them, so without this the sweep would delete a real person's recordings — the
 * evidence the audit record describes — a day after training started.
 *
 * Throws on a record it cannot read: the caller must then treat the project's
 * whole voices/ namespace as "cannot tell", never as "nothing referenced".
 */
export function customVoiceTrainingRefs(consentJson: string): string[] {
  const parsed: unknown = JSON.parse(consentJson)
  const ids = (parsed as { referenceAudioIds?: unknown } | null)?.referenceAudioIds
  if (!Array.isArray(ids)) throw new Error("consent record has no referenceAudioIds")
  return ids.filter((id): id is string => typeof id === "string" && id.length > 0)
}
