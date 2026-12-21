// Attach an existing audio FILE to a cell as a take — the picker path, shared
// by the cell action rail's upload button (AQU-513) and the recording modal's
// "upload a file" control (AQU-646 stage 5).
//
// Extracted from CellAudioUploadButton so the two call sites cannot drift: the
// R2 PUT → cell.audio.attach → orphan-cleanup → optimistic-inject dance below
// has to stay byte-for-byte in step with AudioRecordingModal.save(), and it had
// already fallen four gaps behind when it lived inside a button component.
//
// A plain async function, deliberately NOT a hook: it touches no React state,
// each caller already owns its own uploading/error state (the rail has an
// anchored popover, the modal has a phase machine), and a plain function is
// callable from a phase machine and testable without a renderer.

import { protectDesktopWork } from "@/lib/offline/update-work"
import type { FrontierSession } from "@/lib/frontier/types"
import { buildAudioId, deleteCellAudio, uploadCellAudio } from "@/lib/audio/upload"
import { audioCachePutBlob } from "@/lib/audio/bytes-cache"
import { RECORDING_SLOT } from "@/lib/timeline/track-slots"
import { emitCellAudioAttach, emitCellAudioGain } from "@/lib/sync/events-emit"
import type { TakeLevel } from "@/lib/history/take-steps"
import { injectOptimisticAudioAttachment, notifyAudioAttachmentsChanged } from "@/lib/audio/audio-attachments-bus"
import { audioSyncTokenFetcherForSession } from "@/lib/audio/sync-token-fetcher"
import { markProjectHasAudioDataSoon } from "@/lib/audio/project-audio-state"
import { probeDurationMsSafe } from "@/lib/import"
import { AUDIO_FILE_ACCEPT, AUDIO_FILE_EXT_SET, AUDIO_FORMATS_LABEL, UNPLAYABLE_AUDIO_EXTS } from "@/lib/audio/mime"
import type { TelemetrySurface } from "@/lib/cell-telemetry"
import { recordTakeAdded } from "@/lib/history/take-steps"
import { placeNewTake, placedFields, type TakePlace } from "@/lib/audio/new-take-place"

/** `accept` for the hidden `<input type="file">` — the shared list, not a
 *  hand-written copy of it. AQU-1922: this named 4 of the 10 supported
 *  extensions, so a FLAC/Opus/AAC/WebM file off a phone's Files app (empty or
 *  wrong MIME, the case the extension list exists for) could not be picked at
 *  all, though `validateAudioFile` and playback both handle it. */
export const ACCEPT = AUDIO_FILE_ACCEPT

/** Decision 2026-08-05: audio work is blocked UP FRONT while offline instead
 *  of failing mid-flow with a raw fetch error. One copy of the message, used
 *  by every gate — the recording modal imports this rather than keeping the
 *  local duplicate it used to have. */
export const OFFLINE_MESSAGE =
  "You're offline — recordings can't be saved without a connection. Reconnect and try again."

// 100 MB. Nothing in this path has a progress UI — no bar, no byte counter —
// so an oversized pick is an unexplained multi-minute freeze covering both the
// OPFS warm (the whole file through memory) and the R2 PUT. `uploadCellAudio`
// has its own, slightly lower, hard R2 object cap; this gate is not a duplicate
// of it — it fires BEFORE the cache write and names the file's own size. Files
// landing in the few MB between the two are refused by the upload layer's
// message instead, which is the right one for them (it talks about storage).
const MAX_ATTACH_BYTES = 100 * 1024 * 1024

const mb = (n: number) => Math.round(n / (1024 * 1024))

/** Extension for the R2 object name. Prefer the filename's own extension
 *  (wav/mp3/m4a survive that way); fall back to a mimeType guess, then a
 *  generic default so an upload never fails just because the ext is unclear. */
export function extFromFile(file: File): string {
  const dot = file.name.lastIndexOf(".")
  if (dot > 0 && dot < file.name.length - 1) {
    const fromName = file.name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "")
    if (fromName) return fromName
  }
  const mime = file.type.toLowerCase()
  if (mime.includes("wav")) return "wav"
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3"
  if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac")) return "m4a"
  if (mime.includes("ogg")) return "ogg"
  return "bin"
}

/**
 * Refuse a pick that cannot become a usable take. Returns null when the file
 * is acceptable, otherwise the message to show the user.
 *
 * There was no validation at all before this: a renamed `.txt` uploaded
 * happily and then sat on the cell as a clip that would never play. Honest
 * limit — a renamed `.txt` STILL passes, because this checks the declared type
 * and the extension, not the bytes. A real content sniff is out of scope, and
 * the tempting shortcut of gating on `probeDurationMsSafe` returning undefined
 * would wrongly reject perfectly good files the browser simply can't probe
 * (that helper degrades to undefined by design, including for every
 * MediaRecorder webm).
 */
export function validateAudioFile(file: File): string | null {
  const ext = extFromFile(file)
  // BEFORE the declared-type check, not after: a .wma/.aiff/.amr declares a
  // real `audio/*` type, so trusting the type alone waves through exactly the
  // files no browser can decode — they upload fine and then sit on the line as
  // a take that never plays. Bulk upload has always refused them
  // (bulk-upload/match.ts `UNPLAYABLE_AUDIO_EXTS`, reason `unplayableFormat`),
  // and its comment claimed this path did too; AQU-1922 makes that true.
  if (UNPLAYABLE_AUDIO_EXTS.has(ext)) {
    return `A .${ext} file can't be played in a browser — convert it to ${AUDIO_FORMATS_LABEL} first.`
  }
  const declaredAudio = file.type.toLowerCase().startsWith("audio/")
  if (!declaredAudio && !AUDIO_FILE_EXT_SET.has(ext)) {
    return `That doesn't look like an audio file — pick a ${AUDIO_FORMATS_LABEL}.`
  }
  if (file.size > MAX_ATTACH_BYTES) {
    return `That file is ${mb(file.size)} MB — the limit is ${mb(MAX_ATTACH_BYTES)} MB. ` +
      "Pick a clip of just this line, or trim it first."
  }
  return null
}

export interface AttachAudioFileArgs {
  /**
   * AQU-646 stage 3: which TRACK the file lands on, as a storage slot.
   * Defaults to the dub row's, so the cell action rail is unchanged; the
   * recorder passes its own target track's.
   */
  slot?: string
  session: FrontierSession | null
  projectId: string
  fileId: string
  cellId: string
  file: File
  /** Author attribution for the cell.audio.attach event. */
  username: string
  /** AQU-646 round 8: the take's PERMANENT display name ("Take 3"). The modal
   *  passes `nextTakeLabel(recordingTakes)` because its takes strip is ~100px
   *  below and an unlabelled "Take" beside "Take 1"/"Take 2" reads as a defect.
   *  The rail button passes nothing, deliberately: it has no takes list, and
   *  fetching one to label a single icon click isn't worth the request. */
  label?: string
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1572: where the upload came from, for telemetry ("recorder", "cell"). */
  surface: TelemetrySurface
  /** Decision 11: record an Undo step for the new take, naming the take that
   *  played in its slot before. Omitted by bulk runs, which record none. */
  history?: { selectedBefore: string | null }
  /** AQU-2491 (review, Nov 9): the new take's own place, `bornTakePlace(line)`:
   *  its line's start on a line with times, so a place an older recording left
   *  on the line can't pull it early. */
  place?: TakePlace | null
}

export interface AttachAudioFileResult {
  /** Stored id INCLUDING the extension ("audio-cell12-….wav") — the form the
   *  attachment and every lookup key use, not the bare id `uploadCellAudio`
   *  echoes back. */
  audioId: string
  url: string
  durationMs: number | undefined
}

/**
 * Upload `file` to R2 and attach it to `cellId` as a take in the requested
 * `slot`, defaulting to the dub row's. Throws with a user-presentable message
 * on every failure; the caller owns the busy/error UI and fires its own
 * `onTakeSaved`.
 *
 * NOT auto-transcribed, and that asymmetry with the mic recorder is deliberate
 * — do not "fix" it. A recorded take's blob is provably this line, so Whisper
 * on it is money well spent. An uploaded file routinely is NOT this line: the
 * wrong file gets picked, or someone attaches a 40-minute source clip. Whisper
 * on that is slow, costly, and lands karaoke timings for the wrong content on
 * the cell.
 */
export const attachAudioFileToCell = protectDesktopWork(async function attachAudioFileToCell(args: AttachAudioFileArgs): Promise<AttachAudioFileResult> {
  const { session, projectId, fileId, cellId, file, username, label, slot = RECORDING_SLOT } = args

  // Hard front gate, not a retry: audio bytes can NEVER be queued offline —
  // the outbox carries JSON events only and the bytes go straight to R2 by
  // fetch — so offline is three doomed retries ending in a raw
  // "TypeError: Failed to fetch". One clear sentence instead.
  if (!navigator.onLine) throw new Error(OFFLINE_MESSAGE)
  if (!session?.jwt) throw new Error("Sign in to upload recordings")

  const invalid = validateAudioFile(file)
  if (invalid) throw new Error(invalid)

  const ext = extFromFile(file)
  const audioId = buildAudioId(cellId)
  const getSyncToken = audioSyncTokenFetcherForSession(session)

  // Warm the OPFS byte cache BEFORE the upload (FRO-355), keyed exactly as
  // useCellAudio looks bytes up (audioId+ext of the frontier-audio:// URL), so
  // the clip plays from local bytes with no network and no JWT the moment the
  // attach lands. Mirrors save(): warming first means a FAILED upload leaves an
  // unreachable cache entry that simply ages out of the LRU, where warming
  // after a partial failure could leave a reachable entry pointing at nothing.
  await audioCachePutBlob(audioId, ext, file)

  const result = await uploadCellAudio({ projectId, fileId, audioId, ext, blob: file, getSyncToken })
  markProjectHasAudioDataSoon(projectId)
  const fullAudioId = `${result.audioId}.${result.ext}`

  // Round 6: carry the upload's duration so its Target-track chip renders at
  // the recording's real length. Best-effort — unlike a mic take, nothing here
  // timed the clip, so a probe is the only source there is.
  const durationMs = await probeDurationMsSafe(file)

  await attachUploadedTake({
    projectId,
    fileId,
    cellId,
    audioId: fullAudioId,
    url: result.url,
    slot,
    mimeType: file.type || undefined,
    durationMs,
    label,
    ...(args.targetLang ? { targetLang: args.targetLang } : {}),
    surface: args.surface,
    username,
    place: args.place,
    // F8: the R2 object uploaded fine but the attach event failed — delete it
    // rather than leaking storage. The cleanup itself is non-fatal.
    onEmitFailed: () => {
      void deleteCellAudio({ projectId, fileId, audioId: result.audioId, ext: result.ext, getSyncToken })
    },
  })
  notifyAudioAttachmentsChanged(fileId)
  if (args.history) {
    recordTakeAdded("upload", { cellId, audioId: fullAudioId, slot, selectedBefore: args.history.selectedBefore }, { fileId })
  }

  return { audioId: fullAudioId, url: result.url, durationMs }
})

export interface AttachUploadedTakeArgs {
  projectId: string
  fileId: string
  cellId: string
  /** The stored id INCLUDING its extension ("audio-cell12-….wav"). */
  audioId: string
  /** The frontier-audio:// url of the bytes it plays. AQU-981: a recording
   *  shared over a range of lines is one object, so every line's take names
   *  the same url under its own cell-seeded id. */
  url: string
  slot: string
  mimeType: string | undefined
  durationMs: number | undefined
  label?: string
  targetLang?: string
  surface: TelemetrySurface
  username: string
  /** AQU-2525: the part of the bytes it plays, when it is not all of them (a
   *  recording placed on another line from the Library plays the part it
   *  plays where it came from). */
  trimStartMs?: number
  trimEndMs?: number
  /** AQU-2525: the AI voice that made the bytes, so an AI voice placed on
   *  another line is still one (`isGeneratedTake`). */
  voiceId?: string
  /** AQU-2525 (review, Nov 11): its volume and fades, sent right after the
   *  attach as the `cell.audio.gain` the Station's Save also sends (a take's
   *  level is its own event, never part of the attach). A recording placed on
   *  another line plays as it did where the person heard it. AQU-2668: and its
   *  volume line; "Join into one recording" gives the joined take its pieces'
   *  stitched level. */
  level?: TakeLevel | null
  /** Runs when the attach event could not be queued, before the error is
   *  re-thrown — the caller decides whether the uploaded bytes may go. */
  onEmitFailed?: () => void
  /** AQU-2491 (review, Nov 9): the take's own place, written right after the
   *  attach (lib/audio/new-take-place). Absent or null: none. */
  place?: TakePlace | null
  /** Re-check S2: bulk upload — don't start auto-even for this take. */
  skipAutoEven?: boolean
}

/**
 * The attach half of an upload, shared by the picker (`attachAudioFileToCell`)
 * and bulk upload (AQU-981) so the two write the same take: the
 * cell.audio.attach event, then the optimistic paint that flips `hasAudio`
 * before the outbox flushes. The caller pokes the attachments read.
 */
export const attachUploadedTake = protectDesktopWork(async function attachUploadedTake(args: AttachUploadedTakeArgs): Promise<string> {
  const { projectId, fileId, cellId, audioId, url, slot, mimeType, durationMs, label, username } = args
  let attachEventId: string
  try {
    attachEventId = await emitCellAudioAttach({
      projectId,
      fileId,
      cellId,
      audioId,
      url,
      slot,
      mimeType,
      durationMs,
      label,
      ...(args.trimStartMs !== undefined ? { trimStartMs: args.trimStartMs } : {}),
      ...(args.trimEndMs !== undefined ? { trimEndMs: args.trimEndMs } : {}),
      ...(args.voiceId !== undefined ? { voiceId: args.voiceId } : {}),
      ...(args.targetLang ? { targetLang: args.targetLang } : {}),
      // AQU-1572: the originating attach gesture — this is the one that counts.
      audioOrigin: "attach",
      surface: args.surface,
      author: username,
      ...(args.skipAutoEven ? { skipAutoEven: true } : {}),
    })
  } catch (emitErr) {
    args.onEmitFailed?.()
    throw emitErr
  }
  // AQU-2491 (review, Nov 9): its own place, so it never reads one an older
  // recording left on the line.
  const placeEventId = await placeNewTake({
    projectId, fileId, cellId, audioId, place: args.place,
    ...(args.targetLang ? { targetLang: args.targetLang } : {}),
    author: username,
  })
  const level = args.level && (args.level.gainDb != null || args.level.fadeInMs != null || args.level.fadeOutMs != null || args.level.gainPoints?.length) ? args.level : null
  // Its level, after its attach, as the Station's Save sends it; the paint
  // waits for that last event.
  const levelEventId = level
    ? await emitCellAudioGain({ projectId, fileId, cellId, audioId, ...level, ...(args.targetLang ? { targetLang: args.targetLang } : {}), author: username })
    : null

  // Flip `hasAudio` immediately — the bus poke the caller sends refetches the
  // server projection, but that races the outbox flush and would otherwise
  // leave the gutter icon stale until a manual reload.
  injectOptimisticAudioAttachment(fileId, cellId, {
    audioId,
    url,
    // THE CALLER'S SLOT, not a literal. The emit above already used it; this
    // line did not, so an upload aimed at an added track optimistically
    // claimed the DEFAULT dub row's selection — and could never be confirmed,
    // because `shadowConfirmed` looks the selection up BY SLOT and would find
    // the default row's own take there forever. See the warning in
    // audio-attachments-bus.ts: a plain-string slot means the compiler cannot
    // catch a hard-coded one written where a variable belongs.
    slot,
    mimeType: mimeType ?? null,
    voiceId: args.voiceId ?? null,
    referenceAudioId: null,
    durationMs: durationMs ?? null,
    label,
    trimStartMs: args.trimStartMs ?? null,
    trimEndMs: args.trimEndMs ?? null,
    ...placedFields(args.place, placeEventId),
    ...(level?.gainDb != null ? { gainDb: level.gainDb } : {}),
    ...(level?.fadeInMs != null ? { fadeInMs: level.fadeInMs } : {}),
    ...(level?.fadeOutMs != null ? { fadeOutMs: level.fadeOutMs } : {}),
    ...(level?.gainPoints?.length ? { gainPoints: level.gainPoints } : {}),
  }, levelEventId ?? placeEventId ?? attachEventId)
  return attachEventId
})
