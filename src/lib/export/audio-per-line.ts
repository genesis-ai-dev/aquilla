// Client-side export: one file per recording, named by line and character.
// (AQU-646, 2026-08-18)
//
// The SECOND of codex-editor's two audio shapes, and the one aquilla was
// missing. Sam, weighing them: "Are you sure it's supposed to be one audio file
// and not a separate track for each recording? With timing data?"
//
// Both are right, for different jobs. `audio-by-character.ts` builds one track
// per character with every take at its timeline second on silence — the
// deliverable for whoever MIXES the episode. This is the deliverable for
// whoever REVIEWS it: one file per line, so a director can listen through, mark
// three takes for re-recording and hand those three back, without anybody
// cutting a forty-minute track apart.
//
// It carries its timing three ways, because different tools read different
// things and a folder of audio files is otherwise silent about where anything
// belongs:
//
//   - in the FILENAME, as the line number, which is what a person reads;
//   - in the WAV itself, as a BWF timestamp a DAW can place from (see
//     `audio-bwf.ts`) — for takes that are WAVs, which recordings and the
//     lossless generated siblings both are;
//   - in a MANIFEST, which covers every file including the webm ones and is
//     the only form a spreadsheet or a script can read without parsing audio.
//
// By default, NO decoding. The character export has to decode because it
// resamples everything onto one timeline; this one copies the stored bytes
// untouched, so it is lossless by construction and fast enough to run on an
// episode with six hundred takes.
//
// AQU-1575 adds the other choice: every take re-encoded as 16-bit / 48 kHz /
// mono WAV, the file a broadcast studio asks for (LOTE's vendor named exactly
// that). The stored takes are not one format — Inworld writes 24 kHz WAV,
// converted takes 22.05 kHz WAV, Gemini and MMS a compressed webm — so "keep the
// originals" hands a studio a folder of mixed rates and codecs. The WAV choice
// decodes through the same path the chapter export uses.

import { applyClipLevelPcm, hasClipLevel } from "@/lib/export/clip-level"
import { blobZipSink, ZipStreamWriter, type ZipSink } from "./zip-stream"

import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import { parseFrontierAudioUrl } from "@/lib/audio/upload"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { resolvePcmWindow } from "@/lib/audio/pcm-window"
import { encodeWavPcm16 } from "@/lib/audio/wav-encode"
import { isDefaultTrackSlot, slotForTrack } from "@/lib/timeline/track-slots"
import type { TimelineTrack } from "@/lib/timeline/tracks"
import { readWavFormat, trimWav, withBwfTimestamp } from "./audio-bwf"
import { targetChipGeom } from "@/lib/timeline/lane-timing"
import { selectedPieceIds } from "@/lib/sync/cell-audio-read-types"
import { stripInternalIds } from "./internal-id-names"
import { neutralizeFormulaLeader } from "./exporters/csv-safety"
import { AUDIO_MANIFEST_FOLDERED_HEADER, AUDIO_MANIFEST_HEADER } from "./exporters/csv-headers"
import { scriptureLabel, scriptureLines, scriptureSegment, type ScriptureLine } from "./scripture-line-names"
import { defaultTrackTakeId, isSilencedForExport } from "./audio-validation-scope"
import {
  characterFileKey,
  characterIdentity,
  characterKey,
  type ResolveCharacterName,
} from "./audio-by-character"

/** The rate a BWF timestamp falls back to when a WAV's own `fmt ` cannot be
 *  read. Only a fallback: see where the timestamp is written. */
const BWF_RATE = 48000

export interface PerLineClip {
  cellId: string
  audioId: string
  url: string
  /** 1-based position of this line in the file, in time order. */
  lineNumber: number
  character: string
  startSec: number | null
  endSec: number | null
  /**
   * AQU-646 stage 4: which TRACK this take is on.
   *
   * Absent on every single-track export, which is what keeps the classic zip
   * byte-identical — see `exportAudioPerLine`. Present, it is the folder the
   * file goes in and a column in the manifest.
   */
  trackId?: string
  trackName?: string
  /** True when the take is a generated voice, which decides whether the
   *  lossless WAV sibling is worth asking for. On the default track this is
   *  `selectedGeneratedVoiceAudioId`; on an added track the slot holds recorded
   *  and generated alike, so it comes off the attachment's `voiceId` — the
   *  discriminator stage 3 verified against all three synthesis paths. */
  generated?: boolean
  /**
   * AQU-1767: which PIECE of a cut take this is (1-based, in clip order).
   * Absent for a take that was never cut. Each piece is its own file, named
   * `…_L0047p2_…`, with its own timestamp — a DAW gets the pieces where the
   * timeline has them, and joining them is a later choice.
   */
  piece?: number
}

/** AQU-1767: a line's take as its pieces — just itself when it was never cut. */
function piecesOfTake(cell: CellData, audioId: string): string[] {
  const ids = selectedPieceIds(cell.attachments, audioId)
  return ids.length > 0 ? ids : [audioId]
}

/**
 * Every recording in the file, in the order they are heard.
 *
 * Line numbers count ALL timed lines, not just the recorded ones, so L047 is
 * the forty-seventh line of the episode whichever of its neighbours happen to
 * have been recorded yet. Numbering only the recorded ones would renumber the
 * whole export every time someone records another take, which makes the files
 * impossible to talk about across two exports.
 */
export function collectPerLineClips(
  cells: CellData[],
  settings: ProjectTtsSettings | undefined,
  resolveName?: ResolveCharacterName,
  /**
   * AQU-646 stage 4: the file's tracks, when it has more than the derived ones.
   *
   * ABSENT ⇒ EXACTLY THE OLD BEHAVIOUR, one clip per line off the default
   * track's two slots. That is not politeness to callers, it is what keeps a
   * single-track project's zip byte-identical to the one it gets today.
   *
   * Present, every audio track is enumerated: the derived dub row through the
   * same two slots as before, and each added track through
   * `selectedBySlot[track.id]` — an added track's slot IS its id, and holds its
   * recorded and generated takes alike (`track-slots.ts`).
   */
  tracks?: readonly TimelineTrack[],
): PerLineClip[] {
  const ordered = [...cells].sort((a, b) => (a.startTime ?? Infinity) - (b.startTime ?? Infinity))
  const audioTracks = tracks?.filter((t) => t.kind === "target-audio" || t.kind === "audio") ?? []
  const clips: PerLineClip[] = []
  let line = 0
  for (const cell of ordered) {
    // NUMBERED PER FILE, NEVER PER TRACK. L047 has to mean the forty-seventh
    // line of the episode in every folder, or the folders cannot be talked
    // about together — "L047 in Spanish" would name a different line from
    // "L047 in Target audio", which is exactly what the numbering exists to
    // prevent across two exports a week apart.
    line += 1
    // Same identity rule as the per-character export, so the two deliverables
    // and the preview cannot name the same line three different ways.
    const identity = characterIdentity(cell, settings, resolveName)
    const base = {
      cellId: cell.id,
      lineNumber: line,
      character: identity.name,
      startSec: cell.startTime ?? null,
      endSec: cell.endTime ?? null,
    }

    if (audioTracks.length === 0) {
      // AQU-2148: the slot that still has audio, not whichever pointer is set.
      const audioId = defaultTrackTakeId(cell)
      if (!audioId) continue
      const pieces = piecesOfTake(cell, audioId)
      pieces.forEach((pieceId, i) => {
        const attachment = cell.attachments?.[pieceId]
        const url = attachment?.url
        if (!url) return
        // AQU-965: validated-only withdrew this take. In THIS deliverable the
        // omission is the absence of the file — the same shape an unrecorded
        // line's absence already has — so there is nothing to write and the
        // line numbering is untouched (it counts every timed line, recorded or
        // not, so the remaining files keep the numbers they would have had).
        // AQU-1767: the scope marks each piece of a cut take on its own, so a
        // withdrawn piece drops only its own file and the others keep their
        // piece numbers.
        if (isSilencedForExport(attachment)) return
        clips.push({
          ...base,
          audioId: pieceId,
          url,
          generated: audioId === cell.selectedGeneratedVoiceAudioId,
          ...(pieces.length > 1 ? { piece: i + 1 } : {}),
        })
      })
      continue
    }

    for (const track of audioTracks) {
      const isDefault = isDefaultTrackSlot(slotForTrack(track.id))
      const audioId = isDefault
        ? defaultTrackTakeId(cell)
        : cell.selectedBySlot?.[track.id]
      if (!audioId) continue
      const pieces = piecesOfTake(cell, audioId)
      pieces.forEach((pieceId, i) => {
        const attachment = cell.attachments?.[pieceId]
        if (!attachment?.url) return
        // AQU-965, as above: a withdrawn take writes no file, on any track.
        if (isSilencedForExport(attachment)) return
        clips.push({
          ...base,
          audioId: pieceId,
          url: attachment.url,
          trackId: track.id,
          trackName: track.name,
          // On the default row the pointer names it; on an added track the one
          // slot holds both kinds, so the take itself has to say.
          generated: isDefault
            ? audioId === cell.selectedGeneratedVoiceAudioId
            : attachment.voiceId != null,
          ...(pieces.length > 1 ? { piece: i + 1 } : {}),
        })
      })
    }
  }
  return clips
}

/**
 * The folder a track's files go in, sanitised and unique.
 *
 * `characterFileKey` is the sanitiser character names already use, so one rule
 * covers both and a track called "Español (M)" cannot produce a name a zip
 * refuses. De-duplicated because track names are free text and REPEAT in
 * practice — the client's own test file carries two tracks both called "Audio",
 * and without this the second would silently overwrite the first's whole
 * folder.
 *
 * THE DE-DUPLICATION FOLDS CASE; THE NAME DOES NOT (2026-08-27). A zip may hold
 * "Spanish/" and "spanish/" quite legally, and macOS and Windows then merge
 * them on extraction and drop one line's take per collision — the exact loss
 * this exists to prevent, arrived at the long way round. Only the uniqueness
 * check is case-blind: lowercasing the name itself would rename every folder
 * that already ships and break its agreement with the character filenames,
 * which one of these tests pins. Same shape as `sanitizeSheetNames`, which
 * folds case for Excel's tab rule and leaves the tab name alone.
 */
export function trackFolderNames(tracks: readonly { id: string; name: string }[]): Map<string, string> {
  const out = new Map<string, string>()
  const used = new Set<string>()
  for (const track of tracks) {
    // No `|| "track"` fallback: `characterKey` already ends in `|| "unnamed"`,
    // so this cannot be empty and that arm was never reachable.
    //
    // AQU-1461: an id is stripped out of the name FIRST. A track always derives a
    // kind label ("Target audio", "Audio") when it has no override, so the id
    // here comes from a stored rename, and a folder called
    // `a89dec11-d60e-48c1-…/` tells whoever opens the zip nothing about which
    // lane its takes are on. `characterFileKey` lands an all-id name on
    // `NO_CHARACTER`, which is a character's word rather than a track's, so the
    // readable part is taken first and only an empty result falls through.
    const readable = stripInternalIds(track.name)
    const base = readable.trim() ? characterFileKey(readable) : "track"
    let name = base
    let n = 2
    while (used.has(name.toLowerCase())) {
      name = `${base}_${n}`
      n += 1
    }
    used.add(name.toLowerCase())
    out.set(track.id, name)
  }
  return out
}

/** `episode_es_L047_JESUS.wav` — the line number BEFORE the character, so the
 *  folder sorts into playing order rather than into alphabetical clumps.
 *
 *  AQU-2560: with `scripture`, `Project_lang_LUK_001_054.wav` instead — see
 *  `ScriptureLine`. Without it the name is the classic one, unchanged. */
export function perLineFileName(
  clip: PerLineClip,
  ext: string,
  opts: { fileBase?: string; langCode: string; projectName?: string; scripture?: ScriptureLine },
): string {
  if (opts.scripture) {
    const project = opts.projectName ? stripInternalIds(opts.projectName) : ""
    const stem = project.trim() ? `${characterKey(project)}_` : ""
    const piece = clip.piece != null ? `_p${clip.piece}` : ""
    // The language is sanitised here. The classic name below carries it as
    // given, and changing that would rename every file it already ships.
    return `${stem}${characterKey(opts.langCode)}_${scriptureSegment(opts.scripture)}${piece}.${ext}`
  }
  // AQU-1461: same guard as the character export — the stem is the file's
  // display name, and an id in it rides into every entry of the zip.
  const fileStem = opts.fileBase ? stripInternalIds(opts.fileBase) : ""
  const stem = fileStem.trim() ? `${characterKey(fileStem)}_` : ""
  const line = String(clip.lineNumber).padStart(4, "0")
  // AQU-1767: a cut take's pieces are told apart right after the line number.
  const piece = clip.piece != null ? `p${clip.piece}` : ""
  return `${stem}${opts.langCode}_L${line}${piece}_${characterFileKey(clip.character)}.${ext}`
}

function csvCell(value: string | number | null): string {
  if (value == null) return ""
  // AQU-2593: a track or character name that starts with a formula character
  // gets the shared spreadsheet guard, the file column too (the target
  // language goes into file names as typed); numbers pass as they are. A
  // file whose name starts with a formula character is therefore listed with
  // an apostrophe in front, the one rule every CSV the app writes follows.
  // A CR is quoted too, or a spreadsheet reads it as the end of the row.
  const text = typeof value === "string" ? neutralizeFormulaLeader(value) : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Seconds as `HH:MM:SS.mmm`, the form every subtitle and edit tool reads. */
export function timecode(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return ""
  const ms = Math.max(0, Math.round(sec * 1000))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const rest = ms % 1000
  const pad = (n: number, w = 2) => String(n).padStart(w, "0")
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(rest, 3)}`
}

/**
 * The sidecar. Written for EVERY export, not only when something is unusual:
 * it is the one artefact that survives a rename, opens in a spreadsheet, and
 * says what a folder of audio files cannot.
 */
export function buildManifestCsv(
  rows: { name: string; clip: PerLineClip }[],
  /**
   * Did the archive get folders? THE SIDECAR DESCRIBES THE ARCHIVE, so this is
   * handed down rather than worked out again here (2026-08-27).
   *
   * It used to be re-derived as "does any clip name a track", which is a
   * different question from the one the zip asks ("did more than one track
   * contribute"), and in production the two always disagreed: the dialog always
   * passes `tracks`, every file has a derived `target-audio` row, and every
   * clip is stamped with its track — so an ordinary single-track project got a
   * FLAT zip and a WIDENED nine-column manifest naming "Target audio" on every
   * row. Exactly the silent schema change the note below forbids. Two
   * predicates that must agree are one predicate, passed.
   */
  foldered: boolean,
): string {
  // THE COLUMN APPEARS ONLY WHEN THERE ARE TRACKS TO NAME. A single-track
  // export's CSV keeps the exact schema it has always had, because something
  // downstream is reading it by position and a silently widened header is the
  // rudest possible change to a sidecar.
  const header = foldered
    ? AUDIO_MANIFEST_FOLDERED_HEADER.join(",")
    : AUDIO_MANIFEST_HEADER.join(",")
  const body = rows.map(({ name, clip }) =>
    [
      csvCell(name),
      // The REAL track name, not the sanitised folder: the sidecar is where the
      // name someone typed survives a filesystem that could not hold it.
      ...(foldered ? [csvCell(clip.trackName ?? "")] : []),
      csvCell(clip.lineNumber),
      csvCell(clip.character),
      csvCell(timecode(clip.startSec)),
      csvCell(timecode(clip.endSec)),
      csvCell(clip.startSec),
      csvCell(clip.endSec),
      csvCell(clip.cellId),
    ].join(","),
  )
  return [header, ...body].join("\n") + "\n"
}

/**
 * AQU-1575: what each take becomes in the zip. "original" copies the stored
 * file, whatever it is; "wav" re-encodes every take as 16-bit / 48 kHz / mono
 * WAV.
 */
export type PerLineFormat = "original" | "wav"

export interface ExportPerLineArgs {
  cells: CellData[]
  settings: ProjectTtsSettings | undefined
  projectId: string
  langCode: string
  fileBase?: string
  fetchBytes: (args: { projectId: string; fileId: string; audioId: string; ext: string }) => Promise<Uint8Array>
  onProgress?: (done: number, total: number) => void
  resolveName?: ResolveCharacterName
  /** AQU-646 stage 4: the file's tracks. Absent ⇒ the single-track export,
   *  unchanged down to the zip entry names. */
  tracks?: readonly TimelineTrack[]
  /** AQU-1575. Absent ⇒ "original", the export as it has always been. */
  format?: PerLineFormat
  /**
   * AQU-2560: name a scripture file's takes by project, language, book,
   * chapter and verse (`ScriptureLine`). Applies only when the file's cells
   * carry verse references; any other file keeps the classic name. Absent ⇒
   * the classic name for every file, as it has always been.
   */
  scriptureNaming?: { projectName: string }
  /** Decode bytes → mono PCM at 48 kHz (production: decodeToMono48k).
   *  Needed only for the "wav" format. */
  decode?: (bytes: Uint8Array) => Promise<Float32Array>
  /**
   * AQU-2838: export only these lines' takes (one part of a split export).
   * Lines keep the numbers they have in the whole file, so L047 is still
   * the forty-seventh line whichever part it lands in.
   */
  onlyCells?: ReadonlySet<string>
  /** AQU-2838: where the zip is written (a file the person picked). Absent ⇒
   *  a Blob built in parts, returned as `blob`. */
  sink?: ZipSink
}

/**
 * AQU-2838 (slow machines): how big an export may grow before the person is
 * offered to split it. The zip is streamed (zip-stream.ts), but on an iPad or
 * phone the finished Blob still lives in the tab's memory, and Safari ends a
 * tab well before 1 GB. A computer keeps the old limit of the zip format.
 */
export const PER_LINE_TOUCH_BUDGET_BYTES = 300 * 1024 * 1024
export const PER_LINE_DESKTOP_BUDGET_BYTES = 2 * 1024 * 1024 * 1024

/** An iPad, iPhone or Android device (iPadOS says it is a Mac, but has touch). */
export function isTouchDevice(): boolean {
  if (typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 1) return true
  return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches
}

export function perLineBudgetBytes(touch = isTouchDevice()): number {
  return touch ? PER_LINE_TOUCH_BUDGET_BYTES : PER_LINE_DESKTOP_BUDGET_BYTES
}

/** Bytes a second, as written: decoded takes are 16-bit 48 kHz mono WAV; a
 *  stored WAV is counted the same (most are 48 kHz or less); anything else
 *  (webm, mp3, m4a) at 128 kbit/s, more than any of them use. */
const WAV_BYTES_PER_SEC = TARGET_RATE * 2
const COMPRESSED_BYTES_PER_SEC = 16_000
/** A take with no length on record, nor on its line. */
const UNKNOWN_TAKE_SEC = 10

/** Each line's estimated bytes in the zip, by cell id, in line order. */
function estimateByCell(args: Pick<ExportPerLineArgs, "cells" | "settings" | "resolveName" | "tracks" | "format">): Map<string, number> {
  const cellById = new Map(args.cells.map((c) => [c.id, c]))
  const out = new Map<string, number>()
  for (const clip of collectPerLineClips(args.cells, args.settings, args.resolveName, args.tracks)) {
    const att = cellById.get(clip.cellId)?.attachments?.[clip.audioId]
    const ext = parseFrontierAudioUrl(clip.url)?.ext ?? ""
    const sec = att?.durationMs != null && att.durationMs > 0
      ? att.durationMs / 1000
      : clip.startSec != null && clip.endSec != null && clip.endSec > clip.startSec
        ? clip.endSec - clip.startSec
        : UNKNOWN_TAKE_SEC
    const wav = args.format === "wav" || hasClipLevel(att) || ext === "wav"
    const bytes = Math.ceil(sec * (wav ? WAV_BYTES_PER_SEC : COMPRESSED_BYTES_PER_SEC)) + 200
    out.set(clip.cellId, (out.get(clip.cellId) ?? 0) + bytes)
  }
  return out
}

/** AQU-2838: about how big the zip will be, before anything is fetched. */
export function estimatePerLineZipBytes(args: Pick<ExportPerLineArgs, "cells" | "settings" | "resolveName" | "tracks" | "format">): number {
  let total = 0
  for (const b of estimateByCell(args).values()) total += b
  return total
}

/**
 * AQU-2838: the lines in parts that each fit `budget`, in line order. A part
 * ends at a chapter's end where the file has chapters (a scripture file), so
 * a chapter is split only when it alone is over the budget; other files are
 * cut wherever the budget runs out.
 */
export function splitPerLineExport(
  args: Pick<ExportPerLineArgs, "cells" | "settings" | "resolveName" | "tracks" | "format">,
  budget: number,
): string[][] {
  const sizes = estimateByCell(args)
  const scripture = scriptureLines(args.cells)
  const chapterOf = (id: string) => {
    const at = scripture?.get(id)
    return at ? `${at.book} ${at.chapter}` : null
  }
  // Lines with takes, grouped by chapter (each line its own group without).
  const groups: { ids: string[]; bytes: number }[] = []
  let lastChapter: string | null = null
  for (const [id, bytes] of sizes) {
    const chapter = chapterOf(id)
    const last = groups[groups.length - 1]
    if (last && chapter != null && chapter === lastChapter) {
      last.ids.push(id)
      last.bytes += bytes
    } else groups.push({ ids: [id], bytes })
    lastChapter = chapter
  }
  const parts: { ids: string[]; bytes: number }[] = []
  for (const g of groups) {
    const last = parts[parts.length - 1]
    if (last && last.bytes + g.bytes <= budget) {
      last.ids.push(...g.ids)
      last.bytes += g.bytes
    } else if (g.bytes <= budget || g.ids.length === 1) {
      parts.push({ ids: [...g.ids], bytes: g.bytes })
    } else {
      // one chapter over the budget on its own: cut it by lines
      for (const id of g.ids) {
        const at = parts[parts.length - 1]
        const b = sizes.get(id) ?? 0
        if (at && at.bytes + b <= budget) {
          at.ids.push(id)
          at.bytes += b
        } else parts.push({ ids: [id], bytes: b })
      }
    }
  }
  return parts.map((p) => p.ids)
}

/** How many clips ahead of the one being written are fetched (and decoded). */
const PREFETCH = 6

export interface PerLineResult<B extends Blob | null = Blob | null> {
  /** The zip, or null when it was written straight to a file (`sink`). */
  blob: B
  files: number
  clips: number
  skipped: number
  untimed: number
  untrimmed: number
}

/** Without a `sink`, the zip comes back as a Blob. */
export async function exportAudioPerLine(args: ExportPerLineArgs & { sink?: undefined }): Promise<PerLineResult<Blob>>
export async function exportAudioPerLine(args: ExportPerLineArgs): Promise<PerLineResult>
export async function exportAudioPerLine(args: ExportPerLineArgs): Promise<PerLineResult> {
  const toWav = args.format === "wav"
  const decode = args.decode
  if (toWav && !decode) throw new Error("audio by line: the WAV format needs a decoder")
  const every = collectPerLineClips(args.cells, args.settings, args.resolveName, args.tracks)
  const clips = args.onlyCells ? every.filter((c) => args.onlyCells!.has(c.cellId)) : every
  // AQU-2838 (slow machines): each file is written into the zip as soon as it
  // is ready and then let go, never all held at once (zip-stream.ts).
  const zip = new ZipStreamWriter(args.sink ?? blobZipSink())
  try {
    return await writePerLine()
  } catch (err) {
    await zip.abort()
    throw err
  }

  async function writePerLine() {
    const manifest: { name: string; clip: PerLineClip }[] = []
    const cellById = new Map(args.cells.map((c) => [c.id, c]))
    const scripture = args.scriptureNaming ? scriptureLines(args.cells) : null
    const used = new Set<string>()
    // ONE FOLDER PER TRACK (Sam, 2026-08-26), and only when a track actually
    // contributed a take. A file with added tracks that nobody has recorded onto
    // still produces the flat classic zip, because a folder holding one thing —
    // or holding everything, with empty siblings — is a worse deliverable than
    // the one this replaced.
    // AQU-2838: off every clip, not just this part's, so the parts of a split
    // export share one folder layout.
    const contributing = args.tracks?.filter((t) => every.some((c) => c.trackId === t.id)) ?? []
    const folders = contributing.length > 1 ? trackFolderNames(contributing) : new Map<string, string>()
    let done = 0
    let skipped = 0
    let untimed = 0
    // Takes that carry a trim this exporter could not apply — every non-WAV.
    // Reported rather than swallowed: the file is longer than the line sounds.
    let untrimmed = 0
    // Fetching, and for "wav" decoding, run up to PREFETCH clips ahead of the
    // one being written, so an 800-line export is not 800 round-trips laid end
    // to end. Everything after the bytes arrive — naming, trimming, counting,
    // the zip — still happens one clip at a time, in order.
    //
    // AQU-1575: a combined generation is attached under ONE id to every line it
    // covers, so decodes are shared by stored id: one decode per take, dropped
    // once the last line that uses it has been written. That holds about
    // PREFETCH takes' audio at a time.
    const keyOf = (clip: PerLineClip): string | null => {
      const parsed = parseFrontierAudioUrl(clip.url)
      return parsed ? `${parsed.audioId}.${parsed.ext}` : null
    }
    const sourceOf = async (clip: PerLineClip): Promise<{ bytes: Uint8Array; ext: string }> => {
      const parsed = parseFrontierAudioUrl(clip.url)!
      const cell = cellById.get(clip.cellId)!
      // Lossless preference, same rule as the character export: a generated
      // voice keeps its original WAV as an unattached sibling under the same
      // id, and an export must never hand over the lossy copy.
      // Off the CLIP, not the cell's default-track pointer: an added track's one
      // slot holds recorded and generated takes alike, so the pointer describes
      // a different track entirely and would call every added-track take
      // "recorded" — handing over the lossy webm where a lossless WAV sibling
      // exists.
      if (clip.generated === true && parsed.ext === "webm") {
        const wav = await args
          .fetchBytes({ projectId: args.projectId, fileId: cell.fileId, audioId: parsed.audioId, ext: "wav" })
          .catch(() => null)
        if (wav && wav.length > 0) return { bytes: wav, ext: "wav" }
      }
      const stored = await args.fetchBytes({
        projectId: args.projectId, fileId: cell.fileId, audioId: parsed.audioId, ext: parsed.ext,
      })
      if (stored.length === 0) throw new Error("empty audio")
      return { bytes: stored, ext: parsed.ext }
    }
    const usesLeft = new Map<string, number>()
    for (const clip of clips) {
      const key = keyOf(clip)
      if (key) usesLeft.set(key, (usesLeft.get(key) ?? 0) + 1)
    }
    const decoded = new Map<string, Promise<Float32Array>>()
    type Loaded = { pcm: Float32Array } | { bytes: Uint8Array; ext: string }
    const leveled = (clip: PerLineClip) => hasClipLevel(cellById.get(clip.cellId)?.attachments?.[clip.audioId])
    const load = (clip: PerLineClip): Promise<Loaded> | null => {
      const key = keyOf(clip)
      if (!key) return null
      // AQU-2327: a take at its own volume or fades is decoded and written as
      // WAV too — an export contains what you hear.
      if (!((toWav || leveled(clip)) && decode)) return sourceOf(clip)
      let pcm = decoded.get(key)
      if (!pcm) {
        pcm = sourceOf(clip).then((src) => decode(src.bytes))
        decoded.set(key, pcm)
      }
      return pcm.then((p) => ({ pcm: p }))
    }
    const loading: (Promise<Loaded> | null)[] = []
    const startLoading = (upTo: number) => {
      while (loading.length < Math.min(upTo, clips.length)) {
        const p = load(clips[loading.length])
        // Awaited in order below; this only stops a failure that is still
        // queued from being reported as unhandled.
        p?.catch(() => {})
        loading.push(p)
      }
    }

    for (const [i, clip] of clips.entries()) {
      startLoading(i + 1 + PREFETCH)
      const loaded = loading[i]
      loading[i] = null
      const parsed = parseFrontierAudioUrl(clip.url)
      if (!parsed) {
        skipped += 1
        done += 1
        args.onProgress?.(done, clips.length)
        continue
      }
      const cell = cellById.get(clip.cellId)!
      let entry: { name: string; bytes: Uint8Array } | null = null
      try {
        const got = await loaded!
        const attachment = cell.attachments?.[clip.audioId]
        let bytes: Uint8Array
        let ext: string
        if ((toWav || hasClipLevel(attachment)) && decode) {
          // AQU-1575: decoded, cut to its trim and written as 16-bit / 48 kHz /
          // mono — the chapter export's path. The source is the one above, so a
          // generated take still starts from its lossless sibling where there is
          // one, and only falls back to decoding the compressed webm.
          const pcm = "pcm" in got ? got.pcm : new Float32Array(0)
          if (pcm.length === 0) throw new Error("empty audio")
          const win = resolvePcmWindow(pcm.length, TARGET_RATE, {
            trimStartMs: attachment?.trimStartMs,
            trimEndMs: attachment?.trimEndMs,
          })
          const kept = applyClipLevelPcm(win.isFull ? pcm : pcm.subarray(win.start, win.end), TARGET_RATE, attachment)
          bytes = new Uint8Array(await encodeWavPcm16(kept, TARGET_RATE).arrayBuffer())
          ext = "wav"
        } else {
          if ("pcm" in got) throw new Error("unreachable: decoded without the wav format")
          const source = got
          bytes = source.bytes
          ext = source.ext

          // …AND WHAT IT PLAYS, NOT EVERYTHING THAT WAS RECORDED (2026-08-27).
          //
          // Sam's ruling: an export contains what you hear. A PCM WAV can be cut
          // by byte range with no decoder, which keeps this format's no-decoding
          // charter intact. Anything else — a webm mic take, an uploaded mp3 —
          // comes back untouched and is counted, because those carry no embedded
          // timestamp at all and travel on the manifest.
          //
          // FOR EVERY LINE, TIMED OR NOT (2026-09-29). This used to run only on a
          // timed line, beside the timestamp: a take trimmed in the recorder on an
          // untimed line went out with the silence or false start its trim hides,
          // and uncounted, so nothing said so.
          const before = bytes
          bytes = trimWav(bytes, {
            trimStartMs: attachment?.trimStartMs,
            trimEndMs: attachment?.trimEndMs,
          })
          const wanted = attachment?.trimStartMs != null || attachment?.trimEndMs != null
          if (wanted && bytes === before) untrimmed += 1
        }

        if (clip.startSec == null) untimed += 1
        else {
          // WHERE THE TAKE SITS, NOT WHERE ITS LINE STARTS.
          //
          // Stage 3 moved placement onto the take (`targetOffsetMs`, with the
          // cell's own offset as the permanent fallback for takes made before
          // there was anywhere else to put one), and this went on stamping
          // `cell.startTime` — so a chip somebody dragged exported at the
          // position it USED to have. `targetChipGeom` is the same resolver the
          // lane draws with, so the DAW and the timeline now agree by
          // construction rather than by coincidence.
          //
          // `placeSec` is the take's AUDIBLE start — anchor plus head trim —
          // which is why the bytes above are the trimmed ones: untrimmed, the
          // line landed in a DAW late by exactly that trim, with the material
          // the trim hides audible in front of it. That is the ordinary case:
          // `take-margins.ts` gives every recorded take a head trim at birth.
          const geom = targetChipGeom(cell, attachment)
          const placeSec = geom?.start ?? clip.startSec
          // AQU-1575: a BWF TimeReference is a count of THIS FILE'S samples, so
          // it is written at the file's own rate. Not every stored WAV is 48 kHz:
          // Inworld takes are 24 kHz and converted takes 22.05 kHz, and stamping
          // those at 48,000 a second put them into a DAW at about twice their
          // real time.
          const rate = readWavFormat(bytes)?.sampleRate ?? BWF_RATE
          // AQU-2560: a scripture line is described by its reference, for the
          // reason it is named by it.
          const at = scripture?.get(clip.cellId)
          bytes = withBwfTimestamp(bytes, {
            // A hyphen, not an em dash: the bext fields are Latin-1 and the
            // writer turns anything above 0xFF into "?", so the pretty dash came
            // out as "NICODEMUS ? line 117" in the delivered files.
            description: `${at ? scriptureLabel(at) : clip.character} - line ${clip.lineNumber}`,
            originator: "Aquilla",
            originatorRef: clip.cellId,
            timeReferenceSamples: placeSec * rate,
          })
        }

        const folder = clip.trackId ? folders.get(clip.trackId) : undefined
        let name = perLineFileName(clip, ext, {
          fileBase: args.fileBase,
          langCode: args.langCode,
          projectName: args.scriptureNaming?.projectName,
          scripture: scripture?.get(clip.cellId),
        })
        // Prefixed BEFORE the collision check, so `used` keys on the full path:
        // two tracks may legitimately hold the same line's take under the same
        // file name, and those are different files rather than a collision.
        if (folder) name = `${folder}/${name}`
        // Two takes on one line, or two lines claiming one shared clip: keep both
        // rather than letting the second overwrite the first silently.
        // Case-blind, for the reason `trackFolderNames` gives: two paths that
        // differ only by case are one path once the zip is unpacked.
        if (used.has(name.toLowerCase())) {
          const dot = name.lastIndexOf(".")
          let n = 2
          let candidate = `${name.slice(0, dot)}_${n}${name.slice(dot)}`
          while (used.has(candidate.toLowerCase())) {
            n += 1
            candidate = `${name.slice(0, dot)}_${n}${name.slice(dot)}`
          }
          name = candidate
        }
        used.add(name.toLowerCase())
        entry = { name, bytes }
      } catch (err) {
        console.warn(`[audio-per-line] skipping ${clip.audioId} (${clip.cellId}):`, err)
        skipped += 1
      }
      // Outside the try: a take that can't be read is skipped and counted, but
      // a zip that can't be written (the disk is full) stops the export.
      if (entry) {
        await zip.add(entry.name, entry.bytes)
        manifest.push({ name: entry.name, clip })
      }
      const key = keyOf(clip)!
      const left = (usesLeft.get(key) ?? 1) - 1
      usesLeft.set(key, left)
      if (left === 0) decoded.delete(key)
      done += 1
      args.onProgress?.(done, clips.length)
    }

    // The same `folders` the zip was built from — see `buildManifestCsv`.
    if (manifest.length > 0) {
      await zip.add("manifest.csv", new TextEncoder().encode(buildManifestCsv(manifest, folders.size > 0)))
    }
    // Nothing is compressed: DEFLATE buys almost nothing on audio and cost a
    // long hang at the end of a big export (AQU-2838: the manifest is stored
    // too, as a stream writes each file once).
    const blob = await zip.finish()
    return { blob, files: manifest.length, clips: clips.length, skipped, untimed, untrimmed }
  }
}
