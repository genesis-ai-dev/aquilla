// The audio-VTT import: an episode's own soundtrack transcript, parsed into
// frozen timeline cues. (AQU-646 stage 2)
//
// The Chosen ships two VTTs per episode — the subtitle file that becomes the
// project's text, and an AUDIO file: ~550 near-verbatim lines timing what is
// actually SAID in the film, deliberately misaligned with the subtitles (71 of
// episode 101's cues have no subtitle partner at all). Those cues never become
// editable rows. They land in a hidden sibling file (`AUDIO_CUES_ROLE`) whose
// only reader is the timeline's Source-audio track.
//
// This module WRAPS `extractVttStrings` instead of changing it: that parser's
// strictness is load-bearing for real subtitle imports. Wrapping costs two
// repairs, both verified against the episode-101 files:
//
//  (a) its timestamp matcher is strict `HH:MM:SS.mmm`, so a perfectly legal
//      short-form cue (`01:03.209 --> 01:03.667`, which WebVTT permits) never
//      opens a cue — and the text lines that follow are then swallowed as
//      junk, so the cue disappears WITH ITS WORDS. The trap here is silent
//      loss, not an untimed row: the parser cannot emit a cue without timings
//      at all. So short-form timestamps are padded before the text is handed
//      over — by `repairShortFormCueTimestamps`, which lives with the parser
//      because the file-scoped target import needs the same rescue — and the
//      repairs are counted for the import report.
//  (b) it strips no markup. Episode 101's subtitle file carries seven `<i>`
//      cues; on a timeline chip that renders as a literal "<i>". So residual
//      cue tags are stripped afterwards, and a cue that was nothing but markup
//      is dropped.
//
// Everything else is left exactly as the file states it — including cues whose
// end is at or before their start. This is a transcript of a finished film:
// the cues are frozen, nothing in the app will ever edit them, and a "repair"
// that moved a boundary would only make the chips disagree with the audio.

import { v7 as uuidv7 } from "uuid"

import { buildBulkCellsWithSpeakers } from "@/lib/import"
import { extractVttStrings, repairShortFormCueTimestamps } from "@/lib/parsers/subtitle"
import { AUDIO_CUES_ROLE, type TranslatableString } from "@/lib/parsers/types"
import { bulkUploadSource } from "@/lib/sync/bulk-import"
import { buildSyntheticRevision } from "@/lib/sync/revision-import"
import type { LinkableCue } from "@/lib/timeline/cue-links"
import { dubFileName } from "@/lib/dub/dub-link"
import { applyTimebaseScale } from "./timebase"

export interface AudioVttReport {
  /** Cues that survived parsing + stripping — what actually gets imported. */
  totalCues: number
  /** Cues whose timestamp line had to be padded to `HH:MM:SS.mmm`. Every one
   *  of these would otherwise have vanished, text and all. */
  repairedShortForm: number
  /** Cues that carried markup (`<i>`, `<c.loud>`, karaoke timings, …). Counts
   *  a cue that stripping emptied too — it appears in `droppedCues` as well. */
  strippedTagCues: number
  /** Timestamp lines in the file that produced no cue: unparseable ranges, a
   *  range with no text under it, or text that was pure markup. */
  droppedCues: number
}

export interface ParsedAudioVtt {
  cues: TranslatableString[]
  report: AudioVttReport
}

/**
 * Cue tags WebVTT allows inside a payload: HTML-ish spans (`<i>`, `</i>`,
 * `<c.loud>`, `<lang en>`, a mid-payload `<v Name>` — the LEADING voice tag is
 * already lifted off into `speaker` by `extractVttStrings`) and karaoke
 * timestamps (`<00:00:01.000>`).
 */
const CUE_TAG = /<(?:\/?[a-zA-Z][^>]*|\d{1,2}:\d{2}(?::\d{2})?\.\d{3})>/g

/** Strip cue markup and flatten the payload to the one line a chip can show.
 *  `hadTags` reports the STRIPPING only — a two-line cue being joined into one
 *  is not markup, and counting it would report hundreds of imaginary repairs
 *  on a file that contained no tags at all. */
function stripCueMarkup(text: string): { text: string; hadTags: boolean } {
  const stripped = text.replace(CUE_TAG, "")
  return { text: stripped.replace(/\s+/g, " ").trim(), hadTags: stripped !== text }
}

/**
 * Parse an audio VTT into frozen cues plus a report the import dialog shows
 * before anything is written. Pure — no network, no ids beyond the ones
 * `extractVttStrings` mints.
 */
export function parseAudioVtt(content: string): ParsedAudioVtt {
  const {
    text: normalized,
    cueLines: looseCueLines,
    repaired: repairedShortForm,
  } = repairShortFormCueTimestamps(content)

  let strippedTagCues = 0
  const cues: TranslatableString[] = []
  for (const cue of extractVttStrings(normalized)) {
    const { text, hadTags } = stripCueMarkup(cue.original)
    if (hadTags) strippedTagCues++
    // A cue that was only markup has nothing to show on a chip and nothing to
    // read aloud; keeping it would put an empty card on the timeline.
    if (text === "") continue
    cues.push({ ...cue, original: text })
  }

  return {
    cues,
    report: {
      totalCues: cues.length,
      repairedShortForm,
      strippedTagCues,
      // Never negative: a `-->` inside a NOTE block would inflate the loose
      // count without the parser ever having refused anything.
      droppedCues: Math.max(0, looseCueLines - cues.length),
    },
  }
}

/**
 * Rescale every cue onto a different frame grid. (AQU-646, 2026-08-14)
 *
 * The ONLY place this module changes a timestamp's value — see `timebase.ts`
 * for why that restraint matters and how the factor is arrived at. Cues with
 * no timing are passed through untouched rather than defaulted to zero: a cue
 * without a start has nothing to correct, and inventing one would put it at
 * the head of the film.
 */
export function scaleCueTimes(
  cues: readonly TranslatableString[],
  scale: number,
): TranslatableString[] {
  if (!Number.isFinite(scale) || scale === 1) return [...cues]
  return cues.map((cue) => ({
    ...cue,
    ...(typeof cue.start === "number" ? { start: applyTimebaseScale(cue.start, scale) } : {}),
    ...(typeof cue.end === "number" ? { end: applyTimebaseScale(cue.end, scale) } : {}),
  }))
}

/** What was done to the cues' clock on the way in, kept in the import manifest
 *  so a timeline that looks half a second off can be traced to a decision
 *  rather than re-derived by whoever is looking at it next. */
export interface AudioVttTimebaseRecord {
  /** The rate the file was authored at, as written for people ("24").
   *  ABSENT when the drift was measured but the rates could not be named —
   *  24/23.976 and 30/29.97 are the same ratio, so an exact correction can
   *  still be one nobody can put a frame rate to. */
  fromFps?: string
  /** The rate it was corrected onto — the anchor file's own. Absent under the
   *  same condition. */
  toFps?: string
  /** Always present: this is what was actually applied. */
  scale: number
}

export interface UploadAudioCueFileArgs {
  projectId: string
  /** The text file these cues time — `files.anchor_file_id`, and the only
   *  route back to the sibling once it is hidden from every file list. */
  anchorFileId: string
  /** Names the sibling after its anchor, so the two are recognisable together
   *  in the one place siblings do surface: the server's row. */
  anchorFileName: string
  /** The Dub's own name, when the caller has chosen one (the dubbing-episode
   *  import names both files after the episode, board 78). Absent: named
   *  after its anchor, `dubFileName`. */
  name?: string
  /** The picked file's name, kept in the import manifest as provenance. */
  sourceFileName: string
  cues: TranslatableString[]
  /** Set when the cues were rescaled onto the anchor's frame grid on the way
   *  in. Recorded, never re-applied — `cues` are already corrected. */
  timebase?: AudioVttTimebaseRecord
  /** Mints a sync-token scoped to (projectId, fileId) — for a brand-new file
   *  that is `getTokenForFile(newFileId)`, as with every fresh import. */
  getToken: (fileId: string) => Promise<string | null>
  signal?: AbortSignal
}

export interface UploadedAudioCueFile {
  fileId: string
  cellCount: number
  /**
   * The cue cells as they were actually written, with the ids the upload
   * minted. Returned so the auto-linker can pair them with the anchor's
   * subtitle cells straight away — the ids exist nowhere else until the
   * sibling is read back, and waiting for that read would mean linking
   * against a file that may not have propagated yet.
   */
  cues: LinkableCue[]
  /**
   * COMEANDSEE slice 1: cue id → the character its speaker tag named (`<v
   * SIMON>`), for the cues that had one. Written onto the line as its
   * character; returned so the import can fill in what the cue file does not
   * carry (the camera) from the subtitle lines it pairs with.
   */
  characters: Map<string, string>
}

/**
 * Write the parsed cues as the anchor file's audio-cue file — since COMEANDSEE
 * slice 1 listed as the episode's Dub file ("<episode> · Dub").
 *
 * The cells are built by `buildBulkCellsWithSpeakers` — the exact mapping a
 * real VTT import uses (UUIDv7 ids, `anchorCellId` chained in cue order,
 * `sequenceIndex`, seconds → `startMs`/`endMs`, `type: "cue"`). Critically it
 * never sets `medium`, so these read as ordinary text cells: `medium` is the
 * app's only cell→surface discriminator, and "media" would put them on the
 * wrong surfaces entirely. Each speaker tag becomes the line's character
 * (`metadata.cast_name`); the dialogue table's speaker pairs are not built.
 *
 * Atomicity comes free from `bulkUploadSource`'s staged-create → finalize: the
 * file is created hidden and only published once every cell has landed, so a
 * half-failed upload leaves a tombstoned file nobody can see rather than a
 * partial track. That is why the caller can safely import first and delete the
 * previous sibling second.
 *
 * No `rawSource`/`rawBytes`: skipping the R2 artifact leg entirely is
 * deliberate. Nothing round-trips these cues back out to a file — they are
 * frozen cue data — and the artifact would only be a second copy to keep.
 */
export async function uploadAudioCueFile(
  args: UploadAudioCueFileArgs,
): Promise<UploadedAudioCueFile> {
  const fileId = uuidv7()
  // COMEANDSEE slice 1 (Q106): the speaker tag on each cue is the Dub's own
  // character sheet, so it is kept as the line's character (`cast_name`, the
  // field casting by character and the character check read). It used to be
  // thrown away, when these rows were cue data nobody could open.
  const { cells } = buildBulkCellsWithSpeakers(args.cues, {
    fileName: args.sourceFileName,
    fileType: "vtt",
    speakerAsCastName: true,
  })
  const characters = new Map<string, string>()
  for (const c of cells) {
    const name = c.metadata?.cast_name
    if (typeof name === "string" && name !== "") characters.set(c.cellId, name)
  }

  await bulkUploadSource({
    projectId: args.projectId,
    fileId,
    file: {
      id: uuidv7(),
      name: args.name ?? dubFileName(args.anchorFileName),
      fileType: "vtt",
      // `role` is the discriminator; `kind: "vtt"` keeps `fileType` deriving as
      // an ordinary subtitle type, so no FileType union has to learn about it.
      role: AUDIO_CUES_ROLE,
      kind: "vtt",
      anchorFileId: args.anchorFileId,
      importFormat: "vtt",
      orderedBy: "time",
      importManifest: {
        audioVtt: {
          sourceFileName: args.sourceFileName,
          cueCount: args.cues.length,
          ...(args.timebase ? { timebase: args.timebase } : {}),
        },
      },
    },
    cells,
    revision: buildSyntheticRevision({
      stamp: "builtin:audio-vtt@1",
      fileType: "vtt",
      cells,
      preserveCellIds: true,
    }),
    getToken: args.getToken,
    signal: args.signal,
  })

  return {
    fileId,
    cellCount: cells.length,
    // `startMs`/`endMs` are absent on an untimed row; leaving the seconds
    // undefined rather than defaulting to 0 keeps the linker's own "no usable
    // timing" branch reachable instead of filing the cue at the film's head.
    cues: cells.map((c) => ({
      id: c.cellId,
      ...(c.startMs !== undefined ? { startTime: c.startMs / 1000 } : {}),
      ...(c.endMs !== undefined ? { endTime: c.endMs / 1000 } : {}),
      original: c.value,
    })),
    characters,
  }
}
