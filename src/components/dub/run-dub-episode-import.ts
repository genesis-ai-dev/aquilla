// "Import 2 files": the dubbing-episode import's run. (COMEANDSEE slice 2,
// board 78; Q86, Q106)
//
// Today's steps, in one progress toast:
//   1. the subtitle file, through today's subtitle import, as
//      "<episode> · Subtitles" — then the workspace opens it;
//   2. once its lines have loaded (the workspace steps below are the open
//      file's): the subtitle character sheet, by today's character import;
//   3. the Dub, by the same steps "Import an audio VTT" runs (upload anchored
//      to the Subtitles file, pair by time, its own characters — the cue
//      speakers, or a Dub sheet's names and camera — then whatever is still
//      empty from the subtitle lines through the links, rule 82.E — given the
//      sheet's answers just written, which the cell views may not show yet);
//   4. the film, uploaded and linked once, to the Subtitles file (77.5).
//
// Fallbacks (weak networks): each step is today's step with today's retries,
// and every write after the subtitle upload is an outbox event. If the run
// stops after the Subtitles file is made (tab closed, a step refused), the
// file is complete on its own: the Dub can still be added with today's
// "Import an audio VTT" (Sources › Source cues), the sheet with Import
// characters, the film with Film. Nothing is half-made: the Dub's upload is
// staged and published whole, as it always is.

import { toast } from "@/components/ui/toast"
import { mediaOverLimitMessage } from "@/lib/audio/media-limit"
import { buildAudioId, uploadCellAudio } from "@/lib/audio/upload"
import type { DubEpisodeImport } from "@/lib/dub/dub-episode-import"
import type { ParsedAudioVtt } from "@/lib/import/audio-vtt"
import { planCharacterAssignments, type CharacterAssignmentPlan, type KeyableCell } from "@/lib/import/character-sheet"
import type { TimebaseCorrection } from "@/lib/import/timebase"
import { t } from "@/lib/i18n/standalone"
import type { FileReference } from "@/lib/parsers/types"
import type { CameraState } from "@/lib/sync/cells-read-types"
import { v7 as uuidv7 } from "uuid"

/** A run waiting for its Subtitles file to open and load. */
export interface DubEpisodeJob {
  episode: DubEpisodeImport
  fileId: string
  toastId: string
}

/**
 * Step 1: the Subtitles file. Resolves with the job to finish once the file
 * is open, or null when nothing was made (the toast says why).
 */
export async function startDubEpisodeImport(
  episode: DubEpisodeImport,
  imported: (ref: FileReference) => Promise<void> | void,
): Promise<DubEpisodeJob | null> {
  if (!navigator.onLine) {
    toast.add({ type: "error", title: t("importExport.dubEpisode.offline") })
    return null
  }
  const name = episode.subtitlesName
  const toastId = toast.add({ type: "loading", title: t("importExport.dubEpisode.progressSubtitles", { name }), timeout: 0 })
  let ref: FileReference
  try {
    ref = await episode.importSubtitles((done, total) => {
      if (done % 50 !== 0 && done !== total) return
      toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressSubtitlesCount", { name, done, total }) })
    })
  } catch (e) {
    toast.update(toastId, { type: "error", title: t("importExport.dubEpisode.failed", { name, reason: e instanceof Error ? e.message : String(e) }) })
    return null
  }
  toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressOpening", { name }) })
  await imported(ref)
  return { episode, fileId: ref.id, toastId }
}

export interface FinishDubEpisodeDeps {
  projectId: string
  /** The open Subtitles file's lines, loaded. */
  cells: readonly KeyableCell[]
  /** Today's character import on the open file (`handleImportCharacters`). */
  importCharacters(plan: CharacterAssignmentPlan, episode: { toastId: string }): Promise<void>
  /** Today's "Import an audio VTT" on the open file (`handleImportAudioVtt`). */
  importDub(
    parsed: ParsedAudioVtt,
    sourceFileName: string,
    timebase: TimebaseCorrection | null,
    episode: {
      toastId: string
      dubName: string
      subtitleOverrides?: ReadonlyMap<string, { castName: string; cameraState?: CameraState }>
      dubCameras?: ReadonlyMap<string, CameraState>
    },
  ): Promise<{ heardLines: number } | null>
  /** Today's film link (`applyLinkVideo`), named for the Subtitles file. */
  linkFilm(url: string, fileId: string): Promise<void>
  getToken(fileId: string): Promise<string | null>
  /** Tests replace the upload. */
  uploadFilm?: (file: File, fileId: string) => Promise<string>
}

/** The film stored as an imported film is: the file's own upload, by the
 *  same route (multipart when large) and limit. */
async function uploadFilmFile(file: File, fileId: string, deps: FinishDubEpisodeDeps): Promise<string> {
  const tooLarge = mediaOverLimitMessage([file])
  if (tooLarge) throw new Error(tooLarge)
  const upload = await uploadCellAudio({
    projectId: deps.projectId,
    fileId,
    audioId: buildAudioId(fileId),
    ext: (file.name.split(".").pop() || "bin").toLowerCase(),
    blob: file,
    artifactId: uuidv7(),
    artifactName: file.name,
    getSyncToken: (_p, f) => deps.getToken(f),
  })
  return upload.url
}

/** Steps 2–4, once the Subtitles file is open with its lines loaded. */
export async function finishDubEpisodeImport(job: DubEpisodeJob, deps: FinishDubEpisodeDeps): Promise<void> {
  const { episode, fileId, toastId } = job
  const name = episode.subtitlesName

  let overrides: Map<string, { castName: string; cameraState?: CameraState }> | undefined
  if (episode.sheetRows && episode.sheetRows.length > 0) {
    const plan = planCharacterAssignments({ rows: episode.sheetRows, cells: deps.cells })
    // Today's refusal: a row with no line means the sheet is not this file's.
    if (plan.unmatchedRows.length > 0 || plan.assignments.length === 0) {
      toast.add({ type: "warning", title: t("importExport.dubEpisode.sheetNotApplied", { name }) })
    } else {
      toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressSheet", { name }) })
      await deps.importCharacters(plan, { toastId })
      overrides = new Map(plan.assignments.map((a) => [
        a.cellId,
        { castName: a.castName, ...(a.cameraState ? { cameraState: a.cameraState } : {}) },
      ]))
    }
  }

  const dub = await deps.importDub(episode.heard, episode.cueFileName, episode.timebase, {
    toastId,
    dubName: episode.dubName,
    ...(overrides ? { subtitleOverrides: overrides } : {}),
    ...(episode.dubCameras ? { dubCameras: episode.dubCameras } : {}),
  })
  // The Dub step has said what went wrong in the shared toast; say how to
  // finish the episode by hand.
  // The shared toast never stays spinning: it ends here as a warning.
  if (!dub) toast.update(toastId, { type: "warning", title: t("importExport.dubEpisode.dubNotMade", { name }), timeout: 10_000 })

  if (episode.film || episode.filmUrl) {
    if (dub) toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressFilm", { name }) })
    try {
      // M4: a linked film (an HLS stream) is linked as it is, no upload.
      const url = episode.filmUrl
        ?? await (deps.uploadFilm ?? ((f, id) => uploadFilmFile(f, id, deps)))(episode.film!, fileId)
      await deps.linkFilm(url, fileId)
    } catch (e) {
      console.warn("[dub-episode] film link failed", e)
      toast.add({ type: "warning", title: t("importExport.dubEpisode.filmNotLinked", { name }) })
    }
  }

  if (dub) {
    toast.update(toastId, {
      type: "success",
      title: t("importExport.dubEpisode.done", { subtitles: name, dub: episode.dubName, count: dub.heardLines }),
      timeout: 8000,
    })
  }
}
