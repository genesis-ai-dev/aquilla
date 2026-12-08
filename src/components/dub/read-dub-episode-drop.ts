// Reading a drop as a dubbing episode, for the Import window. (COMEANDSEE
// slice 2, board 78)
//
// Local only, once per drop: a drop that cannot be an episode (by its files'
// kinds and counts: two subtitle files, one of them a VTT, at most two
// spreadsheets and one film) costs nothing beyond its names. One that can be
// is read once, here. A subtitle file that can't be read means "not an
// episode", and the drop goes on to today's import, which reports its own
// errors; a spreadsheet with no character column is kept, listed as not used.

import { parseAudioVtt, type ParsedAudioVtt } from "@/lib/import/audio-vtt"
import { decodeImportText } from "@/lib/import/ai-recipe"
import type { PreparedImportFile } from "@/lib/import/import-service"
import { parseCsvToSheet, parseXlsxToSheets } from "@/lib/parsers/spreadsheet"
import { detectFileType, type FileReference } from "@/lib/parsers/types"
import type { CameraState } from "@/lib/sync/cells-read-types"
import {
  detectEpisodeRoles,
  episodeInputKind,
  readEpisodeSheet,
  withoutSpeakers,
  type DubEpisodeImport,
  type EpisodeInput,
  type EpisodePlan,
  type EpisodeRole,
} from "@/lib/dub/dub-episode-import"

export interface DubEpisodeDrop {
  inputs: EpisodeInput[]
  roles: Map<string, EpisodeRole>
  files: Map<string, File>
  prepared: Map<string, PreparedImportFile>
  heard: Map<string, ParsedAudioVtt>
}

export interface ReadDubEpisodeDropDeps {
  /** Today's subtitle parse (`prepareImportFile` with the panel's context). */
  prepare(file: File): Promise<PreparedImportFile>
  /** The film's length in ms, or undefined when it can't be read. */
  measureMs(file: File): Promise<number | undefined>
  onReading?(file: File): void
}

export async function readDubEpisodeDrop(
  list: readonly File[],
  deps: ReadDubEpisodeDropDeps,
): Promise<DubEpisodeDrop | null> {
  if (list.length < 2 || list.length > 5) return null
  const kinds = list.map((f) => episodeInputKind(f.name))
  if (kinds.some((k) => k === null)) return null
  const count = (kind: EpisodeInput["kind"]) => kinds.filter((k) => k === kind).length
  if (count("subtitle") !== 2 || count("sheet") > 2 || count("film") > 1) return null
  const vtts = list.filter((f) => detectFileType(f.name) === "vtt")
  if (vtts.length === 0) return null
  try {
    const heard = new Map<string, ParsedAudioVtt>()
    const keyOf = (file: File) => `${list.indexOf(file)}:${file.name}`
    for (const file of vtts) {
      deps.onReading?.(file)
      heard.set(keyOf(file), parseAudioVtt(decodeImportText(await file.arrayBuffer(), file.name)))
    }

    const inputs: EpisodeInput[] = []
    const files = new Map<string, File>()
    const prepared = new Map<string, PreparedImportFile>()
    for (const [i, file] of list.entries()) {
      const key = keyOf(file)
      files.set(key, file)
      const kind = kinds[i]!
      if (kind === "subtitle") {
        deps.onReading?.(file)
        const ready = await deps.prepare(file)
        // A subtitle file is one result; anything else is not this import's.
        const one = ready.results.length === 1 ? ready.results[0]! : null
        if (one) prepared.set(key, ready)
        inputs.push({
          key, name: file.name, kind,
          ...(one ? { subtitleCues: one.strings } : {}),
          ...(heard.has(key) ? { heardCues: heard.get(key)!.cues } : {}),
        })
      } else if (kind === "sheet") {
        deps.onReading?.(file)
        const sheets = /\.csv$/i.test(file.name)
          ? [parseCsvToSheet(decodeImportText(await file.arrayBuffer(), file.name), file.name)]
          : await parseXlsxToSheets(await file.arrayBuffer())
        const sheet = readEpisodeSheet(sheets)
        inputs.push(sheet
          ? { key, name: file.name, kind, sheetRows: sheet.rows, sheetHasCamera: sheet.hasCamera }
          : { key, name: file.name, kind })
      } else {
        const ms = await deps.measureMs(file).catch(() => undefined)
        inputs.push({ key, name: file.name, kind, ...(ms !== undefined ? { durationSec: ms / 1000 } : {}) })
      }
    }
    const roles = detectEpisodeRoles(inputs)
    return roles ? { inputs, roles, files, prepared, heard } : null
  } catch {
    return null
  }
}

/** The hand-off for "Import 2 files": the plan as the preview left it. Each
 *  file goes through today's import of one file, on its own. */
export function dubEpisodeImportFrom(
  drop: DubEpisodeDrop,
  plan: EpisodePlan,
  roles: ReadonlyMap<string, EpisodeRole>,
  importOne: (
    file: File,
    prepared: PreparedImportFile,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<FileReference>,
): DubEpisodeImport {
  const subsFile = drop.files.get(plan.subtitles.key)!
  const subsReady = drop.prepared.get(plan.subtitles.key)!
  // Today's import names the file after the upload; here it is the preview's
  // name, and the upload's own name stays as provenance.
  const renamedSubs: PreparedImportFile = {
    ...subsReady,
    results: subsReady.results.map((r) => ({ ...r, name: plan.subtitlesName, originalName: r.originalName ?? subsFile.name })),
  }
  // The cue file's lines as the preview read them: its speakers (or a Dub
  // sheet's names) as characters, D8's "leave out" applied, its clock
  // corrected onto the film's frame grid. A cue's id is its line's id.
  const cueFile = drop.files.get(plan.cues.key)!
  const cueReady = drop.prepared.get(plan.cues.key)
  const dubLines = plan.speakersLeftOut ? withoutSpeakers(plan.heardCues) : plan.heardCues
  const sheetKey = [...roles].find(([, role]) => role === "sheet")?.[0]
  const filmKey = [...roles].find(([, role]) => role === "film")?.[0]
  const dubCameras = new Map<string, { castName: string; cameraState: CameraState }>()
  for (const [id, c] of plan.dubCharacters) if (c.cameraState) dubCameras.set(id, { castName: c.castName, cameraState: c.cameraState })
  return {
    episodeName: plan.episodeName,
    subtitlesName: plan.subtitlesName,
    dubName: plan.dubName,
    subtitleLines: plan.subtitles.lines,
    importSubtitles: (onProgress) => importOne(subsFile, renamedSubs, onProgress),
    importDub: (onProgress) => {
      if (!cueReady?.results[0]) return Promise.reject(new Error(cueFile.name))
      const one = cueReady.results[0]
      return importOne(cueFile, {
        ...cueReady,
        results: [{ ...one, name: plan.dubName, originalName: one.originalName ?? cueFile.name, strings: [...dubLines] }],
      }, onProgress)
    },
    sheetRows: sheetKey ? drop.inputs.find((i) => i.key === sheetKey)?.sheetRows ?? null : null,
    dubCameras: dubCameras.size > 0 ? dubCameras : null,
    film: filmKey ? drop.files.get(filmKey) ?? null : null,
  }
}
