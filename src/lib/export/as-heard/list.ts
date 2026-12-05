// AQU-2488 (Sam, Nov 9): AN EXPORT IS WHAT PLAY PLAYS.
//
// The timeline keeps a list of what plays when. Every audio export is written
// from that list, in the file's own Timing choice. This module IS that list,
// for both timings, as one flat answer: each recording that sounds, the window
// inside it, where it starts on the export's clock, its track, line, piece and
// character, its volume and fades, and whether it is approved — plus where
// every line starts and ends, and how long the whole thing is.
//
// FOLLOWING THE RECORDINGS it is read off what playback already lays out:
// the programme as `playedProgramme` composes it (the lines end to end, each as
// long as its recordings) and `buildLayerSchedule` (the takes on the other
// tracks). Nothing is laid out a second time here.
//
// FOLLOWING THE SOURCE playback never writes a list down: a planner decides
// tick by tick (`planTargetOverlay` in lib/audio/play-queue). The list is built
// from the same place-readers that planner asks (`resolveTargetPieces`,
// `targetChipGeom`, `effectiveAttachmentDurationMs`).
//
// AQU-2488 (review, Nov 9): list.proof.test.ts holds the list against Play
// RUNNING — the film's driver, the queue under an imported recording, and the
// programme transport, each played for real — so a rule here that parts from
// what Play does fails there. Where the export parts from Play on purpose (one
// recording over several lines, the original, a take nobody measured, a line
// with no time), that file says so, one test each.
//
// Pure: no fetching, no decoding, no globals. The timing is an argument (E2),
// so is the set of tracks (E4), the original (E5), what happens to a line with
// nothing to play (E6) and which lines are asked for (E7). The writers
// (lib/export/as-heard/write) turn the list into files.

import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { AudioTimingMode } from "@/lib/parsers/types"
import type { GainPoint } from "@/lib/audio/volume-line"
import { buildLayerSchedule, layersSoundIn } from "@/lib/audio/play-queue-layers"
import { isGeneratedTake, resolveTargetPieces, sourceClipAudioForCell } from "@/lib/audio/track-audio"
import { isHiddenCell } from "@/lib/cells/hidden"
import { isTakeValidated } from "@/lib/sync/cell-audio-read-types"
import { hasTiming } from "@/lib/timeline/derive"
import { effectiveAttachmentDurationMs, targetChipGeom } from "@/lib/timeline/lane-timing"
import { buildProgramme, programmeLines, withoutHiddenTakes, type Programme } from "@/lib/timeline/programme"
import { recordingRuns } from "@/lib/timeline/shared-recording"
import { standInEstimator } from "@/lib/timeline/stand-in"
import { DEFAULT_TARGET_TRACK_ID, RECORDING_SLOT, isDefaultTrackSlot, slotForTrack } from "@/lib/timeline/track-slots"
import { lineNumbersOf, lineReference } from "@/lib/export/audio-line-labels"

/** The two choices of a file's Timing control, as an export names them. */
export type ExportTiming = "source" | "recordings"

export function exportTimingOf(mode: AudioTimingMode | null | undefined): ExportTiming {
  return mode === "audioFirst" ? "recordings" : "source"
}

/** The slot the original is listed under. No take is ever stored in it. */
export const ORIGINAL_SLOT = "original"
export const ORIGINAL_TRACK_ID = "original"

/** One of the file's audio tracks. */
export interface AsHeardTrack {
  /** Its timeline id (`target-audio` for the main one). */
  id: string
  /** Where its takes are stored (`recording` for the main one). */
  slot: string
  name: string
  /** A track made a layer (music, effects): its takes set no line's length. */
  layer: boolean
}

/** Who speaks a line. */
export interface AsHeardCharacter {
  key: string
  name: string
}

/** A line nobody cast. ONE word for it, in every file name and every list. */
export const NO_CHARACTER: AsHeardCharacter = { key: "NO_CHARACTER", name: "NO_CHARACTER" }

export interface AsHeardArgs {
  /** The lines that hold the file's takes, in one language: the file's own
   *  lines, or its heard lines where its takes live on those. */
  cells: readonly CellData[]
  /** E2: an argument, never read from a global. */
  timing: ExportTiming
  /** Every audio track of the file, the main one first. Following the
   *  recordings all of them lay the file out, as they do for Play. */
  tracks: readonly AsHeardTrack[]
  /** E4: the tracks to export, by slot. Absent: every track. Mute and hide are
   *  one person's browser preferences and are never read. */
  exportSlots?: ReadonlySet<string>
  /** E5: the original (the source audio of an imported recording or film), on
   *  the lines nobody recorded. Out unless asked for. */
  includeOriginal?: boolean
  /** E6: following the recordings, keep a line with nothing to play as silence
   *  of its timeline length. Absent: it is left out and the lines after it
   *  close up. Following the source such a line is always silence. */
  keepSilentLines?: boolean
  /** E7: the lines asked for. Absent: the whole file. */
  lineIds?: ReadonlySet<string>
  /** Treat hidden lines as shown. Absent: a hidden line's takes never sound,
   *  as in Play. */
  includeHiddenLines?: boolean
  characterOf?: (cell: CellData) => AsHeardCharacter
  /** How many approvals a take needs to count as approved. */
  approvalsNeeded?: number
  /** Only approved recordings: a take short of approval keeps its place and
   *  is marked `withheld` (silence in a Mix or a Stem, no file among Clips). */
  onlyApproved?: boolean
  /** Following the source: how long the file's clock runs (a film's length),
   *  when that is known. The whole-file export lasts at least this long. */
  clockLengthSec?: number | null
}

export interface AsHeardClip {
  cellId: string
  /** The file the recording is stored under. */
  fileId: string
  /** The line's number among every line of the file, hidden or not, as the
   *  files and the lists name it. */
  lineNumber: number
  trackId: string
  slot: string
  /** The take (or the piece of a cut take) on its line. */
  audioId: string
  url: string
  /** The part of the recording that sounds, in seconds on its own clock. */
  window: { start: number; end: number }
  /** The take has no tail trim: it sounds to the recording's own end. */
  openEnd: boolean
  /** Where it starts and ends on the export's clock. */
  startSec: number
  endSec: number
  /** Which piece of a cut take (1-based) and of how many; absent for a take
   *  never cut. */
  piece?: number
  pieces?: number
  character: AsHeardCharacter
  gainDb: number | null
  fadeInMs: number | null
  fadeOutMs: number | null
  /** AQU-2664: the rest of what the one gain rule reads (take-gain.ts through
   *  clip-level.ts `exportGainDb`): the recording's reading and the target it
   *  was evened out to, an export's mono-loudness stamp, and its track's
   *  volume (−∞ = silence). Absent: as before, its own volume alone. */
  loudnessLufs?: number | null
  truePeakDb?: number | null
  evenTargetLufs?: number | null
  monoLoudness?: "heard" | "meter" | null
  trackGainDb?: number | null
  /** AQU-2668: the take's volume LINE, on its recording's clock (the clock
   *  `window` is on), the person's own points; the correction and the track's
   *  volume go on top (clip-level.ts). Absent: flat at `gainDb`. */
  gainPoints?: readonly GainPoint[] | null
  /** Null for the original, which nobody approves. A recording shared by
   *  several lines is approved only when every one of them being exported
   *  is approved on its own copy (finding 5). */
  approved: boolean | null
  /** AQU-2488 (review finding 5, Nov 9): the lines whose sound this clip
   *  holds, when it is one recording covering several (the carrier first):
   *  those of them being exported. Absent for a clip of one line's take. */
  coversCellIds?: string[]
  /** The lines whose own take in this clip is short of approval — what the
   *  "not validated" warning counts. Absent when it is approved. */
  unapprovedCellIds?: string[]
  /** Only approved recordings were asked for and this one is not. */
  withheld?: true
  /** The original, not a take. */
  original?: true
  /** A generated voice (its lossless copy is preferred when read). */
  generated: boolean
  /** The take's own name ("Take 3"), when it has one. */
  label: string | null
}

export type AsHeardLineState =
  /** Something of the export sounds in it. */
  | "plays"
  /** Nothing sounds in it and it is kept, as silence. */
  | "silent"
  /** Nothing sounds in it, so it was left out and the lines after it closed up. */
  | "left-out"
  /** Its recording is the one already written for the line `sharedWith`. */
  | "shared"
  | "hidden"
  | "not-asked"
  /** It has no place on this clock (a line with no times, following the source). */
  | "no-place"

export interface AsHeardLine {
  cellId: string
  lineNumber: number
  /** The line's own reference ("JHN 6:5"), when it has one. */
  reference: string | null
  character: AsHeardCharacter
  state: AsHeardLineState
  /** On the export's clock; null when the line is not in the export. */
  startSec: number | null
  endSec: number | null
  sharedWith?: string
  /** A hidden line that keeps its time in the export, because Play gives it
   *  time: something from another line sounds over it, or (the original
   *  ticked) its original plays. Its own takes never sound. */
  hidden?: true
}

export interface AsHeardList {
  timing: ExportTiming
  /** Every recording that sounds, soonest first. */
  clips: AsHeardClip[]
  /** Every line handed in, in the order it plays, with what became of it. */
  lines: AsHeardLine[]
  totalSec: number
  /** Following the source: where the export's 0:00 sits on the file's clock
   *  (0 for a whole file). Following the recordings 0, except for a part cut
   *  from a whole list (`splitAsHeardList`): where the part's 0:00 sits on
   *  the whole one's clock. */
  originSec: number
  /** Takes whose length nobody has measured. They cannot be placed honestly;
   *  the caller measures them (lib/export/as-heard/measure) and asks again. */
  unmeasured: { cellId: string; slot: string; audioId: string }[]
}

/** Sounds closer together than this are the same moment (rounding). */
const EPS_SEC = 1e-6
/** The transport's HOLD_MIN_SEC: a rest this short is a clock's rounding,
 *  not a stretch Play holds (lib/audio/play-queue). */
const HOLD_MIN_SEC = 0.02

/** The file's audio tracks as the list wants them, from its timeline tracks. */
export function asHeardTracks(
  tracks: readonly { id: string; kind: string; name?: string; setsLineLengths?: boolean }[] | null | undefined,
  mainName = "Target audio",
): AsHeardTrack[] {
  const main = tracks?.find((tr) => tr.kind === "target-audio")
  const out: AsHeardTrack[] = [
    { id: DEFAULT_TARGET_TRACK_ID, slot: RECORDING_SLOT, name: main?.name?.trim() || mainName, layer: false },
  ]
  for (const tr of tracks ?? []) {
    if (tr.kind !== "audio") continue
    out.push({ id: tr.id, slot: slotForTrack(tr.id), name: tr.name?.trim() || tr.id, layer: tr.setsLineLengths === false })
  }
  return out
}

/**
 * The tracks a set of lines holds takes on, when nothing says what the file's
 * tracks are (the organization's export reads lines, not timelines): the main
 * one, and one for every other slot a line has a take chosen in.
 */
export function asHeardTracksFromCells(cells: readonly CellData[], mainName = "Target audio"): AsHeardTrack[] {
  const out: AsHeardTrack[] = [{ id: DEFAULT_TARGET_TRACK_ID, slot: RECORDING_SLOT, name: mainName, layer: false }]
  const seen = new Set<string>()
  for (const cell of cells) {
    for (const slot of Object.keys(cell.selectedBySlot ?? {})) {
      if (isDefaultTrackSlot(slot) || seen.has(slot)) continue
      seen.add(slot)
      out.push({ id: slot, slot, name: `Track ${out.length + 1}`, layer: false })
    }
  }
  return out
}

function slotArg(slot: string): string | undefined {
  return isDefaultTrackSlot(slot) ? undefined : slot
}


/**
 * ONE RECORDING OVER SEVERAL LINES IS WRITTEN ONCE. A chapter uploaded as one
 * file is attached whole to every verse it covers, and a voice generated for
 * several lines together is attached to each of them. Each line after the
 * first whose take on a track continues that recording is `shared`: its
 * sound is already in the first line's clip.
 *
 * AQU-2488 (review, Nov 9): …but the SAME recording PLACED more than once (a
 * sound effect on line 3 and line 40, a slice of one recording on each line)
 * plays at each place. The rule that
 * tells the two apart is lib/timeline/shared-recording, written once for the
 * export and for Play.
 *
 * Play is not consistent here (see the proof's notes): the plain line-by-line
 * player skips the repeats (AQU-981), the Follows-recordings layout plays the
 * recording once per line, and the Follows-source planner starts it again at
 * every line. The export writes it once.
 */
interface SharedRun {
  slot: string
  /** Every line of it, in play order. */
  cellIds: string[]
  /** AQU-2488 (review finding 5, Nov 9): the line its sound is written
   *  under — the first of its lines being exported, so a set of lines that
   *  leaves out its first verse still has it. */
  carrier: string
  /** Its lines being exported (the carrier first); the carrier alone when
   *  none are. */
  covers: string[]
}

function sharedRuns(lines: readonly CellData[], tracks: readonly AsHeardTrack[], asked: (cellId: string) => boolean): SharedRun[] {
  return tracks.flatMap((track) =>
    recordingRuns(lines, track.slot).map((run) => {
      const inScope = run.cellIds.filter(asked)
      const carrier = inScope[0] ?? run.cellIds[0]
      return { slot: track.slot, cellIds: run.cellIds, carrier, covers: inScope.length > 0 ? inScope : [carrier] }
    }),
  )
}

function markShared(shared: Map<string, Map<string, string>>, cellId: string, slot: string, carrier: string): void {
  const bySlot = shared.get(cellId) ?? new Map<string, string>()
  bySlot.set(slot, carrier)
  shared.set(cellId, bySlot)
}

/** `cell` with its take on `slot` taken off (the copy the layout is handed). */
function withoutTake(cell: CellData, slot: string): CellData {
  if (isDefaultTrackSlot(slot)) {
    const { selectedAudioId: _a, selectedGeneratedVoiceAudioId: _g, ...rest } = cell
    return rest as CellData
  }
  const selectedBySlot = { ...cell.selectedBySlot }
  delete selectedBySlot[slot]
  return { ...cell, selectedBySlot }
}

interface RawClip {
  cell: CellData
  track: AsHeardTrack | null
  audioId: string
  url: string
  window: { start: number; end: number }
  /** On the timing's own clock (the programme's, or the file's). */
  startSec: number
  piece?: number
  pieces?: number
  /** One recording covering several lines: those being exported, whose own
   *  copies decide its approval (finding 5). */
  covers?: readonly CellData[]
  /** Only a stretch of a shared recording, cut before its start or its end:
   *  its fade there is not in it. */
  cutHead?: true
  cutTail?: true
}

type ClipLevelOf = Pick<
  AsHeardClip,
  "gainDb" | "fadeInMs" | "fadeOutMs" | "loudnessLufs" | "truePeakDb" | "evenTargetLufs" | "monoLoudness" | "trackGainDb" | "gainPoints"
>

/** AQU-2664: every field of the take's level, so an export plays it by the
 *  one gain rule the mixer plays it by: evening out, its own volume (AQU-2668:
 *  its volume line) and fades, and (stamped on by `withTrackVolumes`) its
 *  track's volume. */
function levelOf(att: CodexCellAttachment | undefined): ClipLevelOf {
  const a = att as (CodexCellAttachment & { monoLoudness?: "heard" | "meter" | null; trackGainDb?: number | null }) | undefined
  return {
    gainDb: a?.gainDb ?? null,
    fadeInMs: a?.fadeInMs ?? null,
    fadeOutMs: a?.fadeOutMs ?? null,
    ...(a?.loudnessLufs != null ? { loudnessLufs: a.loudnessLufs } : {}),
    ...(a?.truePeakDb != null ? { truePeakDb: a.truePeakDb } : {}),
    ...(a?.evenTargetLufs != null ? { evenTargetLufs: a.evenTargetLufs } : {}),
    ...(a?.monoLoudness ? { monoLoudness: a.monoLoudness } : {}),
    ...(a?.trackGainDb != null && a.trackGainDb !== 0 ? { trackGainDb: a.trackGainDb } : {}),
    ...(Array.isArray(a?.gainPoints) && a.gainPoints.length > 0 ? { gainPoints: a.gainPoints } : {}),
  }
}

export function buildAsHeardList(args: AsHeardArgs): AsHeardList {
  const tracks = args.tracks
  // Every line's number: its place among ALL the lines handed in, by start
  // time, hidden or not — so hiding a line renumbers nothing
  // (lib/export/audio-line-labels).
  const numbers = lineNumbersOf(args.cells)
  const characterOf = args.characterOf ?? (() => NO_CHARACTER)
  const needed = args.approvalsNeeded ?? 1
  const asked = (cellId: string) => !args.lineIds || args.lineIds.has(cellId)
  const exported = (slot: string) => !args.exportSlots || args.exportSlots.has(slot)
  const shown = args.includeHiddenLines
    ? args.cells.map((c) => (isHiddenCell(c) ? { ...c, hidden: false } : c))
    : [...args.cells]

  // A take of unknown length cannot be placed (following the source it would
  // play to an end nobody can name; following the recordings it sets its
  // line's length). The caller measures these first.
  // AQU-2488 (review, Nov 9): this is where the export parts from Play on
  // purpose. On a file with times following its recordings, Play gives such a
  // take no window and plays nothing on its line; the export decodes it to
  // learn its length and plays it (list.proof.test.ts, "Play plays nothing
  // for a take nobody measured").
  const unmeasured: AsHeardList["unmeasured"] = []
  for (const cell of shown) {
    if (isHiddenCell(cell)) continue
    for (const track of tracks) {
      for (const piece of resolveTargetPieces(cell, slotArg(track.slot))) {
        if (effectiveAttachmentDurationMs(cell.attachments?.[piece.audioId]) == null) {
          unmeasured.push({ cellId: cell.id, slot: track.slot, audioId: piece.audioId })
        }
      }
    }
  }

  // Is this line's own take on `slot` approved? (`att`: the one already found.)
  const ownApproved = (cell: CellData, slot: string, att?: CodexCellAttachment): boolean => {
    const own = att ?? cell.attachments?.[resolveTargetPieces(cell, slotArg(slot))[0]?.audioId ?? ""]
    return own ? isTakeValidated(own, needed) : false
  }
  const finishClip = (raw: RawClip, startSec: number): AsHeardClip => {
    const att = raw.cell.attachments?.[raw.audioId]
    const original = raw.track == null
    // AQU-2488 (review finding 5, Nov 9): a recording shared by several lines
    // is in when every one of them being exported is approved on its own copy
    // (bulk upload gives each verse its own take, with its own votes), and
    // out otherwise; the warning names the lines that are not.
    const covers = raw.covers ?? [raw.cell]
    const unapprovedCellIds = original
      ? []
      : covers.filter((c) => !ownApproved(c, raw.track!.slot, c.id === raw.cell.id ? att : undefined)).map((c) => c.id)
    const approved = original ? null : unapprovedCellIds.length === 0
    const lenSec = raw.window.end - raw.window.start
    return {
      cellId: raw.cell.id,
      fileId: raw.cell.fileId,
      lineNumber: numbers.get(raw.cell.id) ?? 0,
      trackId: raw.track?.id ?? ORIGINAL_TRACK_ID,
      slot: raw.track?.slot ?? ORIGINAL_SLOT,
      audioId: raw.audioId,
      url: raw.url,
      window: raw.window,
      openEnd: !original && att?.trimEndMs == null && !raw.cutTail,
      startSec,
      endSec: startSec + lenSec,
      ...(raw.piece != null ? { piece: raw.piece, pieces: raw.pieces } : {}),
      character: characterOf(raw.cell),
      // The original plays at its own level: a take's volume and fades are the
      // take's.
      ...(original ? { gainDb: null, fadeInMs: null, fadeOutMs: null } : levelOf(att)),
      ...(raw.cutHead ? { fadeInMs: null } : {}),
      ...(raw.cutTail ? { fadeOutMs: null } : {}),
      approved,
      ...(raw.covers && raw.covers.length > 1 ? { coversCellIds: raw.covers.map((c) => c.id) } : {}),
      ...(approved === false ? { unapprovedCellIds } : {}),
      ...(args.onlyApproved && approved === false ? { withheld: true as const } : {}),
      ...(original ? { original: true as const } : {}),
      generated: !original && isGeneratedTake(raw.cell, raw.audioId, att),
      label: original ? null : (att?.label ?? null),
    }
  }
  const lineOf = (cell: CellData, state: AsHeardLineState, startSec: number | null, endSec: number | null, sharedWith?: string): AsHeardLine => ({
    cellId: cell.id,
    lineNumber: numbers.get(cell.id) ?? 0,
    reference: lineReference(cell) ?? null,
    character: characterOf(cell),
    state,
    startSec,
    endSec,
    ...(sharedWith ? { sharedWith } : {}),
    ...(state !== "hidden" && startSec != null && isHiddenCell(cell) ? { hidden: true as const } : {}),
  })

  return args.timing === "recordings"
    ? followingRecordings(args, shown, { unmeasured, asked, exported, finishClip, lineOf })
    : followingSource(args, shown, { unmeasured, asked, exported, finishClip, lineOf })
}

interface Shared {
  unmeasured: AsHeardList["unmeasured"]
  asked: (cellId: string) => boolean
  exported: (slot: string) => boolean
  finishClip: (raw: RawClip, startSec: number) => AsHeardClip
  lineOf: (cell: CellData, state: AsHeardLineState, startSec: number | null, endSec: number | null, sharedWith?: string) => AsHeardLine
}

function spansOf(raws: readonly RawClip[]): { start: number; end: number }[] {
  return raws.map((r) => ({ start: r.startSec, end: r.startSec + (r.window.end - r.window.start) }))
}

function longestOf(spans: readonly { start: number; end: number }[]): number {
  return spans.reduce((m, sp) => Math.max(m, sp.end - sp.start), 0)
}

/** Does anything in `spans` (sorted by start) sound inside [from, to)? */
function soundsIn(spans: readonly { start: number; end: number }[], maxLen: number, from: number, to: number): boolean {
  // Binary search to the first span that could still reach `from`.
  let lo = 0
  let hi = spans.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (spans[mid].start < from - maxLen - EPS_SEC) lo = mid + 1
    else hi = mid
  }
  for (let i = lo; i < spans.length && spans[i].start < to - EPS_SEC; i++) {
    if (spans[i].end > from + EPS_SEC) return true
  }
  return false
}

// ── Following the recordings ────────────────────────────────────────────────

/**
 * The programme as Play plays it (`playedProgramme`: the layout, the hidden
 * lines' takes taken out), laid out from `cells` — the lines with a shared
 * recording's later copies taken off — with the reading pace learned from
 * `paceLines`, the lines as Play has them. AQU-2488 (review finding 5, Nov 9):
 * a line nobody recorded is laid out at a stand-in learned from every line
 * with a take, so taking the copies off must not change it: the export's
 * stand-ins are Play's. The same functions Play composes, in the same order.
 */
function playedLayout(
  cells: readonly CellData[],
  paceLines: readonly CellData[],
  tracks: { layerSlots: string[]; layerTrackSlots: string[] },
): { programme: Programme; hiddenCellIds: ReadonlySet<string> } | null {
  const { lines, untimed } = programmeLines(cells)
  const built = buildProgramme(lines, { standInLenSec: standInEstimator(paceLines), ...tracks })
  if (untimed && built.slots.some((slot) => slot.targetLenSec > 0 && slot.targetWindow == null)) return null
  const hiddenCellIds = new Set(lines.filter(isHiddenCell).map((c) => c.id))
  return { programme: withoutHiddenTakes(built, hiddenCellIds), hiddenCellIds }
}

function followingRecordings(args: AsHeardArgs, shown: readonly CellData[], s: Shared): AsHeardList {
  const tracks = args.tracks
  const added = tracks.filter((tr) => !isDefaultTrackSlot(tr.slot))
  const trackBySlot = new Map(tracks.map((tr) => [tr.slot, tr]))
  const mainTrack = tracks.find((tr) => isDefaultTrackSlot(tr.slot)) ?? null

  // The lines Play lays out, in its order; one recording over several of them
  // counts once (lib/timeline/shared-recording), written under the first of
  // its lines being exported. The lines after that one have its take taken
  // off before the layout: their sound is in the carrier's clip.
  const { lines: playLines } = programmeLines(shown)
  const shownById = new Map(shown.map((c) => [c.id, c]))
  const shared = new Map<string, Map<string, string>>()
  const coversOf = new Map<string, CellData[]>()
  for (const run of sharedRuns(playLines, tracks, s.asked)) {
    for (const id of run.cellIds.slice(run.cellIds.indexOf(run.carrier) + 1)) markShared(shared, id, run.slot, run.carrier)
    coversOf.set(`${run.carrier}\u0000${run.slot}`, run.covers.map((id) => shownById.get(id)!))
  }
  const coversFor = (cellId: string, slot: string) => coversOf.get(`${cellId}\u0000${slot}`)
  const cells = shown.map((cell) => {
    const bySlot = shared.get(cell.id)
    if (!bySlot) return cell
    let out = cell
    for (const slot of bySlot.keys()) out = withoutTake(out, slot)
    return out
  })
  const byId = new Map(cells.map((c) => [c.id, c]))

  const played = playedLayout(cells, playLines, {
    layerSlots: added.map((tr) => tr.slot),
    layerTrackSlots: added.filter((tr) => tr.layer).map((tr) => tr.slot),
  })
  const laidOut = new Set(played?.programme.slots.map((sl) => sl.cellId) ?? [])
  const notPlaced = (state: AsHeardLineState = "no-place") =>
    shown.filter((c) => !laidOut.has(c.id)).map((c) => s.lineOf(c, isHiddenCell(c) ? "hidden" : state, null, null))
  // Null: a file with no times holds a take nobody has measured, which Play
  // only plays line by line, with no layout. There is nothing to list yet.
  if (!played) return { timing: "recordings", clips: [], lines: notPlaced(), totalSec: 0, originSec: 0, unmeasured: s.unmeasured }

  const prog = played.programme
  // Play's own schedule of the takes on every other track, and of the ends
  // of main takes that ring on past their lines: what the transport fires,
  // and what holds a line (`progSlotHolds`).
  const schedule = buildLayerSchedule(prog, cells)
  const raws: RawClip[] = []
  for (const slot of prog.slots) {
    const cell = byId.get(slot.cellId)
    if (!cell) continue
    // The line's own take on the main track: whole, to its own end — where
    // the line after it was pulled back over it, it plays on under that one.
    if (slot.targetWindow && mainTrack) {
      const refs = resolveTargetPieces(cell)
      if (slot.targetPieces) {
        slot.targetPieces.forEach((p, i) => {
          const url = cell.attachments?.[p.audioId]?.url
          if (!url) return
          raws.push({
            cell, track: mainTrack, audioId: p.audioId, url,
            window: { start: p.start, end: p.end }, startSec: slot.startSec + p.atSec,
            piece: i + 1, pieces: slot.targetPieces!.length,
          })
        })
      } else if (refs[0]?.url) {
        raws.push({
          cell, track: mainTrack, audioId: refs[0].audioId, url: refs[0].url,
          window: slot.targetWindow, startSec: slot.startSec + (slot.targetLeadSec ?? 0),
          covers: coversFor(cell.id, mainTrack.slot),
        })
      }
    }
    // E5: the original, on a line nobody recorded. Play plays it under a
    // recorded line too when both speakers are on; a delivery does not.
    // AQU-2488 (review finding 3, Nov 9): a hidden line's takes never sound,
    // so it counts as unrecorded, and Play plays its original (its slot keeps
    // `sourceWindow`, clocked by it): the export does too, when it is ticked.
    const hidden = played.hiddenCellIds.has(slot.cellId)
    const recorded = !hidden && (slot.targetLenSec > 0 || Boolean(slot.layers?.some((l) => l.setsLength)))
    if (args.includeOriginal && slot.sourceWindow && !recorded) {
      const src = sourceClipAudioForCell(cell)
      if (src?.url) raws.push({ cell, track: null, audioId: src.audioId, url: src.url, window: slot.sourceWindow, startSec: slot.startSec })
    }
  }
  // The takes on every other track, exactly as the transport schedules them.
  // Its `tail` entries are the ends of main takes already listed whole above.
  for (const layer of schedule.layers) {
    if (layer.tail) continue
    const track = trackBySlot.get(layer.slot)
    if (!track) continue
    const pieces = resolveTargetPieces(layer.cell, layer.slot)
    const at = pieces.findIndex((p) => p.audioId === layer.audioId)
    raws.push({
      cell: layer.cell, track, audioId: layer.audioId, url: layer.url, window: layer.window, startSec: layer.startSec,
      ...(pieces.length > 1 && at >= 0 ? { piece: at + 1, pieces: pieces.length } : {}),
      covers: coversFor(layer.cellId, layer.slot),
    })
  }

  // E7 and E4: only the lines asked for, only the tracks asked for.
  const kept = raws
    .filter((r) => s.asked(r.cell.id) && s.exported(r.track?.slot ?? ORIGINAL_SLOT))
    .sort((a, b) => a.startSec - b.startSec)
  const spans = spansOf(kept)
  const maxLen = longestOf(spans)
  // AQU-2488 (review finding 6, Nov 9): LEAVING A TRACK OUT NEVER MOVES WHAT
  // REMAINS. Muting a track in Play moves nothing (nothing that lays out or
  // skips reads mute), so whether a line has anything to play is asked of
  // every track that holds sound — and of every line, since a line held under
  // another line's music is held in Play whichever lines are asked — never of
  // the ticked ones only. The ticks pick what is written, not where. The one
  // exception is the original (E5): out unless ticked, so a line only it
  // plays has nothing to play.
  const heard = [...raws].sort((a, b) => a.startSec - b.startSec)
  const heardSpans = spansOf(heard)
  const heardMax = longestOf(heardSpans)
  // The lines with a sound of their own, on any track.
  const heardOwn = new Set(heard.filter((r) => r.track != null).map((r) => r.cell.id))

  // AQU-2488 (review finding 3, Nov 9): HOW LONG PLAY GIVES A HIDDEN LINE.
  // Its takes are taken out (`withoutHiddenTakes`), but Play does not always
  // jump it: `progNextPlayable` plays any line with an original or with a
  // take from another line sounding over it (`progSlotHolds`). Then its
  // original plays for its own length, and the rest of the line is held only
  // while something from another line still sounds there (`progLineEnded`);
  // with no original it is held to its end under what sounds over it. Only a
  // hidden line with neither is jumped.
  // NOTE: Play may itself be wrong here against an earlier rule (Sam, Oct 29:
  // following the recordings a hidden line is jumped). The export follows
  // Play, and the proof runs Play: if Play changes, the proof makes this follow.
  const hiddenLineSec = (slot: (typeof prog.slots)[number]): number => {
    const lineEnd = slot.startSec + slot.slotLenSec
    if (slot.sourceWindow) {
      const sourceEnd = slot.startSec + slot.sourceLenSec
      return lineEnd - sourceEnd > HOLD_MIN_SEC && layersSoundIn(schedule, sourceEnd, lineEnd) ? slot.slotLenSec : slot.sourceLenSec
    }
    return layersSoundIn(schedule, slot.startSec, lineEnd) ? slot.slotLenSec : 0
  }

  // E6: a line with nothing to play is left out and the lines after it close
  // up — unless it is kept as silence of its timeline length. "Nothing to
  // play" is asked of the export itself, the way Play asks it of the file
  // (`slotHasNothingToPlay`): nothing of its own, and nothing from another
  // line sounding over it.
  const lines: AsHeardLine[] = []
  const shiftByCell = new Map<string, number>()
  let removedSec = 0
  let endSec = 0
  for (const slot of prog.slots) {
    const cell = byId.get(slot.cellId)
    if (!cell) continue
    const sharedWith = shared.get(cell.id)
    // How much of the line's time the export keeps: all of it, or (a hidden
    // line) what Play gives it, or none.
    let keptSec = slot.slotLenSec
    let state: AsHeardLineState
    if (!s.asked(cell.id)) state = "not-asked"
    else if (played.hiddenCellIds.has(cell.id)) {
      keptSec = hiddenLineSec(slot)
      const heldUnder = keptSec > 0 && layersSoundIn(schedule, slot.startSec, slot.startSec + keptSec)
      if (keptSec > 0 && soundsIn(spans, maxLen, slot.startSec, slot.startSec + keptSec)) state = "plays"
      // Held in Play under a take from another line; or only its original
      // plays there, which is out, so it is a line with nothing to play.
      else if (heldUnder || (keptSec > 0 && args.keepSilentLines)) state = "silent"
      else state = "hidden"
    } else if (sharedWith && !heardOwn.has(cell.id)) state = "shared"
    else if (soundsIn(spans, maxLen, slot.startSec, slot.startSec + slot.slotLenSec)) state = "plays"
    // Something on a track not exported sounds here: kept, as silence.
    else if (soundsIn(heardSpans, heardMax, slot.startSec, slot.startSec + slot.slotLenSec)) state = "silent"
    else state = args.keepSilentLines ? "silent" : "left-out"
    if (state !== "plays" && state !== "silent") keptSec = 0
    const startSec = slot.startSec - removedSec
    if (keptSec > 0) {
      shiftByCell.set(cell.id, removedSec)
      lines.push(s.lineOf(cell, state, startSec, startSec + keptSec))
      endSec = Math.max(endSec, startSec + keptSec)
    } else {
      const first = state === "shared" ? [...sharedWith!.values()][0] : undefined
      lines.push(s.lineOf(cell, state, null, null, first))
    }
    removedSec += slot.slotLenSec - keptSec
  }
  // A clip moves with its own line.
  const clips = kept
    .map((r) => s.finishClip(r, r.startSec - (shiftByCell.get(r.cell.id) ?? 0)))
    .sort((a, b) => a.startSec - b.startSec)
  // A line that shares the recording of the line before it sits where that
  // recording does.
  for (const line of lines) {
    if (line.state !== "shared" || !line.sharedWith) continue
    const over = clips.find((c) => c.cellId === line.sharedWith && !c.original)
    if (over) {
      line.startSec = over.startSec
      line.endSec = over.endSec
    }
  }
  // As long as Play takes: to the end of the last line kept, or of whatever
  // of the asked lines rings on past it, on any track (finding 6: a stem of
  // one track is as long as the rest).
  const reachSec = heard.reduce((t, r) => {
    const shift = shiftByCell.get(r.cell.id)
    return shift == null || !s.asked(r.cell.id) ? t : Math.max(t, r.startSec - shift + (r.window.end - r.window.start))
  }, 0)
  const totalSec = clips.reduce((t, c) => Math.max(t, c.endSec), Math.max(endSec, reachSec))
  // AQU-2488 (review finding 4, Nov 9): some lines whose first one has a
  // lead-in (music placed before its line) start with the lead-in, as a part
  // following the source does, rather than cutting it off at 0:00. The whole
  // file never has one: Play sounds nothing before its start.
  const leadInSec = Math.max(0, -clips.reduce((m, c) => Math.min(m, c.startSec), 0))
  if (leadInSec > EPS_SEC) {
    for (const c of clips) {
      c.startSec += leadInSec
      c.endSec += leadInSec
    }
    for (const l of lines) {
      if (l.startSec != null) l.startSec += leadInSec
      if (l.endSec != null) l.endSec += leadInSec
    }
  }
  return { timing: "recordings", clips, lines: [...lines, ...notPlaced()], totalSec: totalSec + leadInSec, originSec: 0, unmeasured: s.unmeasured }
}

// ── Following the source ────────────────────────────────────────────────────

/**
 * AQU-2488 (review finding 5, Nov 9): one recording over several lines,
 * following the source — the part of it the lines being exported cover. The
 * recording sounds where the first of its lines places it; each line's
 * stretch of it is what sounds from that line's start to the next one's (the
 * first line's from the recording's own start, the last line's to its own
 * end). The lines' times say so, so a set of its lines gets its stretch of it
 * (all of them: the whole recording, once), one clip per run of lines being
 * exported, written under the first of them.
 */
function runStretches(
  run: SharedRun,
  track: AsHeardTrack,
  byId: ReadonlyMap<string, CellData>,
  asked: (cellId: string) => boolean,
  shared: Map<string, Map<string, string>>,
): RawClip[] {
  const first = byId.get(run.cellIds[0])
  const take = first ? resolveTargetPieces(first, slotArg(track.slot))[0] : undefined
  const att = take ? first!.attachments?.[take.audioId] : undefined
  const geom = first ? targetChipGeom(first, att) : null
  const effMs = effectiveAttachmentDurationMs(att)
  if (!first || !take?.url || !geom || effMs == null) return []
  const recStart = geom.start
  const recEnd = geom.start + effMs / 1000
  const startOf = (id: string) => Math.min(recEnd, Math.max(recStart, byId.get(id)?.startTime ?? recStart))
  const out: RawClip[] = []
  let open: { from: number; to: number; ids: string[] } | null = null
  const close = () => {
    if (!open || open.to - open.from <= EPS_SEC) {
      open = null
      return
    }
    const carrier = byId.get(open.ids[0])!
    const own = resolveTargetPieces(carrier, slotArg(track.slot))[0] ?? take
    for (const id of open.ids.slice(1)) markShared(shared, id, track.slot, carrier.id)
    out.push({
      cell: carrier, track, audioId: own.audioId, url: take.url,
      window: { start: geom.trimStartSec + (open.from - recStart), end: geom.trimStartSec + (open.to - recStart) },
      startSec: open.from,
      covers: open.ids.map((id) => byId.get(id)!),
      ...(open.from > recStart + EPS_SEC ? { cutHead: true as const } : {}),
      ...(open.to < recEnd - EPS_SEC ? { cutTail: true as const } : {}),
    })
    open = null
  }
  run.cellIds.forEach((id, i) => {
    if (!asked(id)) {
      close()
      return
    }
    const from = i === 0 ? recStart : startOf(id)
    const to = i === run.cellIds.length - 1 ? recEnd : startOf(run.cellIds[i + 1])
    const current = open as { from: number; to: number; ids: string[] } | null
    if (current) {
      current.to = to
      current.ids.push(id)
    } else open = { from, to, ids: [id] }
  })
  close()
  return out
}

function followingSource(args: AsHeardArgs, shown: readonly CellData[], s: Shared): AsHeardList {
  const tracks = args.tracks
  // The file's clock: every line with times, in time order. A line with no
  // times has no place on it.
  const timed = shown
    .filter((c) => hasTiming(c))
    .sort((a, b) => (a.startTime as number) - (b.startTime as number))
  const timedById = new Map(timed.map((c) => [c.id, c]))
  // One recording over several lines (lib/timeline/shared-recording), by
  // line and track; it is written from its carrier, the first of its lines
  // being exported.
  const shared = new Map<string, Map<string, string>>()
  const runOf = new Map<string, SharedRun>()
  for (const run of sharedRuns(timed, tracks, s.asked)) for (const id of run.cellIds) runOf.set(`${id}\u0000${run.slot}`, run)

  const raws: RawClip[] = []
  for (const cell of timed) {
    if (!s.asked(cell.id)) continue
    // AQU-2488 (review finding 3, Nov 9): a hidden line's takes never sound,
    // but the recording under it plays on (`masterAudioForCell`): with the
    // original ticked, its section of it is in the export, as on any line
    // nobody recorded.
    const hidden = isHiddenCell(cell)
    let recorded = false
    for (const track of hidden ? [] : tracks) {
      const pieces = resolveTargetPieces(cell, slotArg(track.slot))
      if (pieces.length > 0 && !track.layer) recorded = true
      const run = runOf.get(`${cell.id}\u0000${track.slot}`)
      if (run) {
        if (run.carrier === cell.id) raws.push(...runStretches(run, track, timedById, s.asked, shared))
        continue
      }
      // The place-readers the planner asks: where the take's sound starts on
      // the file's clock, and the window of the recording it plays.
      pieces.forEach((piece, i) => {
        const att = cell.attachments?.[piece.audioId]
        const geom = targetChipGeom(cell, att)
        const effMs = effectiveAttachmentDurationMs(att)
        if (!geom || effMs == null || !piece.url) return
        raws.push({
          cell, track, audioId: piece.audioId, url: piece.url,
          window: { start: geom.trimStartSec, end: geom.trimStartSec + effMs / 1000 },
          startSec: geom.start,
          ...(pieces.length > 1 ? { piece: i + 1, pieces: pieces.length } : {}),
        })
      })
    }
    // E5: the original, on a line nobody recorded: its own section of the
    // imported recording, at its own time.
    if (args.includeOriginal && !recorded) {
      const src = sourceClipAudioForCell(cell)
      const start = cell.startTime as number
      const end = cell.endTime as number
      if (src?.url && end > start) raws.push({ cell, track: null, audioId: src.audioId, url: src.url, window: { start, end }, startSec: start })
    }
  }
  raws.sort((a, b) => a.startSec - b.startSec)
  // AQU-2488 (review finding 6, Nov 9): every track that holds sound decides
  // where a part starts and how long the export lasts; the ticked ones are
  // what is written.
  const heardSpans = spansOf(raws)
  const kept = raws.filter((r) => s.exported(r.track?.slot ?? ORIGINAL_SLOT))
  const spans = spansOf(kept)
  const maxLen = longestOf(spans)

  // E7: a whole file starts at 0:00 of its clock, so it drops under the film.
  // A part of one (a chapter, some lines) starts with its first line, or with
  // the first of their takes when one leads its line.
  const askedLines = timed.filter((c) => !isHiddenCell(c) && s.asked(c.id))
  const whole = !args.lineIds
  const originSec = whole
    ? 0
    : Math.max(0, Math.min(
        askedLines.reduce((m, c) => Math.min(m, c.startTime as number), Infinity),
        heardSpans.reduce((m, sp) => Math.min(m, sp.start), Infinity),
      ))
  const origin = Number.isFinite(originSec) ? originSec : 0

  const clips = kept.map((r) => s.finishClip(r, r.startSec - origin))
  const withTake = new Set(clips.filter((c) => !c.original).map((c) => c.cellId))
  const withOriginal = new Set(clips.filter((c) => c.original).map((c) => c.cellId))
  const placed = new Set(timed.map((c) => c.id))
  const lines: AsHeardLine[] = []
  let endSec = 0
  for (const cell of timed) {
    if (isHiddenCell(cell) && !(s.asked(cell.id) && withOriginal.has(cell.id))) {
      lines.push(s.lineOf(cell, "hidden", null, null))
      continue
    }
    if (!s.asked(cell.id)) {
      lines.push(s.lineOf(cell, "not-asked", null, null))
      continue
    }
    const start = (cell.startTime as number) - origin
    const end = (cell.endTime as number) - origin
    const sharedWith = shared.get(cell.id)
    const state: AsHeardLineState = sharedWith && !withTake.has(cell.id)
      ? "shared"
      : soundsIn(spans, maxLen, cell.startTime as number, cell.endTime as number) ? "plays" : "silent"
    // E6: the clock is fixed, so a line with nothing to play is silence.
    lines.push(s.lineOf(cell, state, start, end, state === "shared" ? [...sharedWith!.values()][0] : undefined))
    endSec = Math.max(endSec, end)
  }
  for (const cell of shown) {
    if (!placed.has(cell.id)) lines.push(s.lineOf(cell, isHiddenCell(cell) ? "hidden" : "no-place", null, null))
  }
  const clockEnd = whole && args.clockLengthSec != null && Number.isFinite(args.clockLengthSec) ? args.clockLengthSec : 0
  const reachSec = heardSpans.reduce((t, sp) => Math.max(t, sp.end - origin), 0)
  const totalSec = Math.max(endSec, clockEnd, reachSec)
  return { timing: "source", clips, lines, totalSec, originSec: origin, unmeasured: s.unmeasured }
}

/**
 * AQU-2488 (review finding 4, Nov 9): ONE MIX, SPLIT. A Mix split at chapters
 * is one continuous mix of the whole file cut where each chapter starts — not
 * one export per chapter — so music, a voice or a take that runs across a
 * boundary goes on in the next chapter's file, and the files end to end are
 * what Play played. This cuts a whole list: one list per part (`parts`, each
 * its lines, in any order), each starting at 0:00 where its first line starts
 * on the whole one's clock (the first part at the whole one's 0:00, so
 * nothing before its first line is lost), and lasting to where the next part
 * starts (the last, to the whole one's end).
 *
 * A clip that crosses a cut is in both parts, whole, at its place on each
 * part's clock: it starts before 0:00 in the later one, or ends after its end
 * in the earlier one. The writers cut it there (a Mix is laid on
 * [0, totalSec) and every clip is clamped to it), so each keeps its own
 * volume and fades, measured from its own start and end — the cut is not a
 * fade. A part none of whose lines is in the export holds nothing.
 */
export function splitAsHeardList(whole: AsHeardList, parts: readonly ReadonlySet<string>[]): AsHeardList[] {
  // Where each part starts on the whole one's clock: its first line in the
  // export (a line whose sound is another's clip, `shared`, sits where that
  // clip does, so it does not say where its chapter starts).
  const starts = parts.map((ids) =>
    whole.lines.reduce((m, l) => (ids.has(l.cellId) && l.startSec != null && l.state !== "shared" ? Math.min(m, l.startSec) : m), Infinity),
  )
  const order = parts.map((_, i) => i).filter((i) => Number.isFinite(starts[i])).sort((a, b) => starts[a] - starts[b])
  const cuts = new Map<number, { from: number; to: number }>()
  order.forEach((i, n) => {
    const from = n === 0 ? 0 : starts[i]
    const next = order[n + 1]
    cuts.set(i, { from, to: next != null ? starts[next] : whole.totalSec })
  })
  const notInPart = ({ sharedWith: _shared, hidden: _hidden, ...l }: AsHeardLine): AsHeardLine => ({ ...l, state: "not-asked", startSec: null, endSec: null })
  return parts.map((ids, i) => {
    const cut = cuts.get(i)
    if (!cut) return { ...whole, clips: [], lines: whole.lines.map(notInPart), totalSec: 0 }
    const clips = whole.clips
      .filter((c) => c.endSec > cut.from + EPS_SEC && c.startSec < cut.to - EPS_SEC)
      .map((c) => ({ ...c, startSec: c.startSec - cut.from, endSec: c.endSec - cut.from }))
    const lines = whole.lines.map((l): AsHeardLine =>
      ids.has(l.cellId)
        ? { ...l, startSec: l.startSec != null ? l.startSec - cut.from : null, endSec: l.endSec != null ? l.endSec - cut.from : null }
        : notInPart(l),
    )
    return { ...whole, clips, lines, totalSec: cut.to - cut.from, originSec: whole.originSec + cut.from }
  })
}

/** The lines of a list that would export a recording nobody has approved, on
 *  the tracks the list was made for. */
export function unapprovedLineIds(list: AsHeardList): string[] {
  const ids = new Set<string>()
  // AQU-2488 (review finding 5, Nov 9): by line, as "only approved" judges
  // them — a recording shared by several lines names each line whose own
  // copy is short, not only the one it is written under.
  for (const clip of list.clips) for (const id of clip.unapprovedCellIds ?? []) ids.add(id)
  return [...ids]
}
