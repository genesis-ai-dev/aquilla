// "Import 2 files": the episode import's run. (COMEANDSEE slice 2, board 78;
// Q86, Sam Dec 8: the import links nothing)
//
// Today's steps, in one progress toast, each file on its own:
//   1. the subtitle file, through today's import of one file, as
//      "<episode> · Subtitles";
//   2. the cue file, the same way, as "<episode> · Dub": an ordinary file whose
//      lines are its cues and whose characters are its speakers (or a Dub
//      sheet's names); then the workspace opens the Subtitles file;
//   3. once its lines have loaded: the subtitle character sheet, by today's
//      character import, on the Subtitles file; a Dub sheet's camera on the
//      Dub's own lines;
//   4. the film, uploaded to and linked on each file made.
// No reference, no pairing and no character copy between the two files: a
// person adds a reference and lines up, from either file.
//
// Fallbacks (weak networks): each step is today's step with today's retries,
// and every write after the uploads is an outbox event. If the run stops part
// way, each file made is complete on its own; the sheet can be applied with
// Import characters and the film with Film. Nothing is half-made: each upload
// is staged and published whole.

import { toast } from "@/components/ui/toast"
import { mediaOverLimitMessage } from "@/lib/audio/media-limit"
import { buildAudioId, uploadCellAudio } from "@/lib/audio/upload"
import type { DubEpisodeImport } from "@/lib/dub/dub-episode-import"
import { planCharacterAssignments, type CharacterAssignmentPlan, type KeyableCell } from "@/lib/import/character-sheet"
import { t } from "@/lib/i18n/standalone"
import type { FileReference } from "@/lib/parsers/types"
import type { CameraState } from "@/lib/sync/cells-read-types"
import { v7 as uuidv7 } from "uuid"

/** A run waiting for its Subtitles file to open and load. */
export interface DubEpisodeJob {
  episode: DubEpisodeImport
  fileId: string
  /** The Dub, when it was made. */
  dubFileId: string | null
  toastId: string
}

/**
 * Steps 1 and 2: the two files. Resolves with the job to finish once the
 * Subtitles file is open, or null when nothing was made (the toast says why).
 */
export async function startDubEpisodeImport(
  episode: DubEpisodeImport,
  imported: (refs: FileReference[]) => Promise<void> | void,
): Promise<DubEpisodeJob | null> {
  if (!navigator.onLine) {
    toast.add({ type: "error", title: t("importExport.dubEpisode.offline") })
    return null
  }
  const name = episode.subtitlesName
  const toastId = toast.add({ type: "loading", title: t("importExport.dubEpisode.progressSubtitles", { name }), timeout: 0 })
  const progress = (fileName: string) => (done: number, total: number) => {
    if (done % 50 !== 0 && done !== total) return
    toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressSubtitlesCount", { name: fileName, done, total }) })
  }
  let ref: FileReference
  try {
    ref = await episode.importSubtitles(progress(name))
  } catch (e) {
    toast.update(toastId, { type: "error", title: t("importExport.dubEpisode.failed", { name, reason: e instanceof Error ? e.message : String(e) }) })
    return null
  }
  let dub: FileReference | null = null
  toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressSubtitles", { name: episode.dubName }) })
  try {
    dub = await episode.importDub(progress(episode.dubName))
  } catch (e) {
    console.warn("[dub-episode] the Dub was not made", e)
  }
  toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressOpening", { name }) })
  await imported(dub ? [ref, dub] : [ref])
  return { episode, fileId: ref.id, dubFileId: dub?.id ?? null, toastId }
}

export interface FinishDubEpisodeDeps {
  projectId: string
  /** The open Subtitles file's lines, loaded. */
  cells: readonly KeyableCell[]
  /** Today's character import on the open file (`handleImportCharacters`). */
  importCharacters(plan: CharacterAssignmentPlan, episode: { toastId: string }): Promise<void>
  /** A Dub sheet's camera on the Dub's own lines (line id → its character
   *  and camera). */
  setCameras(fileId: string, lines: ReadonlyMap<string, { castName: string; cameraState: CameraState }>): Promise<void>
  /** Today's film link (`applyLinkVideo`), named for the file. */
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

/** Steps 3 and 4, once the Subtitles file is open with its lines loaded. */
export async function finishDubEpisodeImport(job: DubEpisodeJob, deps: FinishDubEpisodeDeps): Promise<void> {
  const { episode, fileId, dubFileId, toastId } = job
  const name = episode.subtitlesName

  if (episode.sheetRows && episode.sheetRows.length > 0) {
    const plan = planCharacterAssignments({ rows: episode.sheetRows, cells: deps.cells })
    // Today's refusal: a row with no line means the sheet is not this file's.
    if (plan.unmatchedRows.length > 0 || plan.assignments.length === 0) {
      toast.add({ type: "warning", title: t("importExport.dubEpisode.sheetNotApplied", { name }) })
    } else {
      toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressSheet", { name }) })
      await deps.importCharacters(plan, { toastId })
    }
  }

  if (dubFileId && episode.dubCameras && episode.dubCameras.size > 0) {
    // The Dub sheet's names are already its lines' characters (they rode in
    // as speakers); its camera is written beside them.
    try {
      await deps.setCameras(dubFileId, episode.dubCameras)
    } catch (e) {
      console.warn("[dub-episode] the Dub sheet's camera was not written", e)
    }
  }

  if (episode.film) {
    // Uploaded once, stored under the Subtitles file, and linked on each file:
    // its address names the file it is stored under (`filmStoredUnder`). A
    // failed upload is not tried again for the Dub; each file says so.
    toast.update(toastId, { type: "loading", title: t("importExport.dubEpisode.progressFilm", { name }) })
    let url: string | null = null
    try {
      url = await (deps.uploadFilm ?? ((f, i) => uploadFilmFile(f, i, deps)))(episode.film, fileId)
    } catch (e) {
      console.warn("[dub-episode] film upload failed", e)
    }
    for (const [id, fileName] of [[fileId, name], ...(dubFileId ? [[dubFileId, episode.dubName]] : [])] as [string, string][]) {
      try {
        if (!url) throw new Error("the film was not uploaded")
        await deps.linkFilm(url, id)
      } catch (e) {
        console.warn("[dub-episode] film link failed", e)
        toast.add({ type: "warning", title: t("importExport.dubEpisode.filmNotLinked", { name: fileName }) })
      }
    }
  }

  toast.update(toastId, dubFileId
    ? { type: "success", title: t("importExport.dubEpisode.done", { subtitles: name, dub: episode.dubName }), timeout: 8000 }
    : { type: "warning", title: t("importExport.dubEpisode.dubNotMade", { name }), timeout: 10_000 })
}
