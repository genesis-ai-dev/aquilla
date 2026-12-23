// The Target-audio track (rounds 5-7): one chip per media section that has dub
// audio — a recorded take (mic icon) or a generated voice (sparkles). DAW
// model (round 7): chips are CLIP-ZERO ANCHORED — width = the recording's
// trim-aware length, left = anchor + head-trim; the body drag MOVES the clip
// (anchor), the edge handles TRIM it non-destructively (the remaining audio
// never moves in time) — amber when running long, red when overlapping a
// neighbour's dub (both will sound). Length is never clamped. At rest the
// chip AT FAULT is the one drawn short (2026-08-08), cut at the edge of the
// neighbour it intrudes on — or, when the two intrude on each other, at the
// pair's meet point (2026-08-27, `dualFaultMeetSec`: the shared source border
// when their sections touch, the midpoint of overlap-within-the-gap when they
// don't) — with an outward chevron on the cut; hover restores the true length.

import { useEffect, useId, useRef, useState } from "react"
import { useTimelineOriginPx } from "./timeline-origin"
import type { ReactNode } from "react"
import { AudioLines, AudioWaveform, Check, CheckCheck, ChevronDown, ChevronsLeft, ChevronsRight, CloudAlert, CloudUpload, Ellipsis, EqualApproximately, GraduationCap, Mic, Pencil, Play, Scissors, Sparkles, Square, Trash2, VolumeX, X } from "lucide-react"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { isVoiceChangedAudioId, type ChangeVoiceBlocker } from "@/lib/audio/change-voice"
import { cn } from "@/lib/utils"
import { toast } from "@/components/ui/toast"
import { AppTooltip } from "@/components/ui/tooltip"
import { Spinner } from "@/components/ui/spinner"
import { useVoicingAs } from "@/lib/audio/voicing-as"
import { useQueueStateValue } from "@/lib/audio/play-queue"
import { SlotTooltipScope, TimelineSlotButton } from "./TimelineSlotButton"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { emptySlotFit } from "@/lib/timeline/empty-slot-fit"
import { MIN_SLOT_PX, useHotSlot } from "./slot-hover"
import { isVisible, secToPx, pxToSec, chipRadiusPx } from "@/lib/timeline/scale"
import {
  MIN_CHIP_GRIP_H_PX,
  MIN_CHIP_META_H_PX,
  fitNameBar,
  nameBarPx,
  slotButtonPx,
  slotIconPx,
  TL_CHIP_BOX_CLASS,
  TL_ROW_H_CLASS,
} from "@/lib/timeline/row-metrics"
import { useRowMetrics } from "./useRowMetrics"
import {
  targetChipGeom,
  chipOverflowState,
  chipOverlaps,
  chipTrespass,
  dualFaultMeetSec,
  earliestSoundSec,
  maxAudibleStartSec,
  minAudibleEndSec,
  MIN_TARGET_LEN_SEC,
  type TargetChipGeom,
} from "@/lib/timeline/lane-timing"
import { clampMoveStart, movedTakePlace, pieceLeadInTakeSec, placeAfterRoomMove, type TakePlace } from "@/lib/timeline/take-place"
import type { LineRoomChange } from "@/lib/timeline/line-room"
import { emptyLineMarkers, LINE_MARKER_TAB_PX, type EmptyLineMarkerSpec } from "@/lib/timeline/line-markers"
import { EmptyLineMarker, markerLineName } from "./EmptyLineMarker"
import { useEditorActions } from "@/context/EditorActionsContext"
import { missingTakeKey, sourceClipAudioForCell } from "@/lib/audio/track-audio"
import { canCutAt } from "@/lib/audio/cut-take"
import { pieceTrimLimitsMs } from "@/lib/sync/cell-audio-read-types"
import { pieceNameIn, takeBaseLabel, takeDisplayName } from "@/lib/audio/take-groups"
import { snapSpan, SNAP_THRESHOLD_PX } from "@/lib/timeline/snap"
import { TRACK_BAR_CLASS, TRACK_CHIP_CLASS, TRACK_CHIP_PLAYING_CLASS, WAVE_LOOK, trackHueVars } from "@/lib/timeline/track-colors"
import { isDenoisedAudioId } from "@/lib/audio/upload"
import { DragTimeChip } from "./DragTimeChip"
import { TargetChipWaveform } from "./TargetChipWaveform"
import { useChipPreview, type ChipPreview, type ChipPreviewFactory } from "./useChipPreview"
import { previewWindowForGeom } from "@/lib/audio/clip-preview-window"
import { pauseAllTransports } from "@/lib/audio/transport-pause"
import type { ClipPreviewHandle } from "@/lib/audio/clip-preview"
import { useTargetChipPeaks } from "./useTargetChipPeaks"
import { chipWaveformWindow } from "@/lib/timeline/chip-waveform"
import { WAVEFORM_BINS } from "@/lib/audio/peaks-loader"
import { takeGain, waveLevelScale } from "@/lib/audio/take-gain"
import type { PeaksTarget } from "@/lib/audio/peaks-loader"
import type { FrontierSession } from "@/lib/frontier/types"
import type { TimelineLayout } from "@/lib/timeline/layout"
import type { ProgrammeSlot } from "@/lib/timeline/programme"
import type { CellData } from "@/hooks/useCells"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import { takeBadgeState } from "@/components/cell/audio-validation-state"
import { chipPlaylineClass } from "@/components/audio/chip-classes"
import type { TakeVoiceNote } from "@/lib/audio/take-voice"
import type { TakeMenuRefusals } from "./take-menu-refusals"
import { MenuItemBody } from "@/components/ui/menu-item-body"
import { dragSlopPx } from "@/lib/timeline/drag-slop"
import { useStationSaving } from "@/lib/station/saving"

const ONE_DECIMAL = { minimumFractionDigits: 1, maximumFractionDigits: 1 }

/** AQU-2235: a glyph in the name bar's right end — record, ⋯, play. No
 *  button is drawn around it (board 54); the bar's height is its target. */
const BAR_GLYPH_CLASS =
  "inline-flex h-full w-3.5 items-center justify-center rounded-[3px] text-current opacity-80 outline-none hover:opacity-100 focus-visible:ring-1 focus-visible:ring-ring"

/**
 * AQU-2432 (Sam, Nov 9): a take's move that changed the room of the
 * unrecorded lines before its line. One user action, one history step.
 */
export interface TakeRoomsMove {
  cellId: string
  audioId: string
  /** Each line whose room the move changed, with the room it is left (ms;
   *  null: back at its natural length, nothing stored). */
  rooms: LineRoomChange[]
  /** The take's own place after the move, when the move changed that too (its
   *  pause closed first, or opened once the rooms were whole). Null when the
   *  rooms took all of it: nothing is stored on the take. */
  take: { anchorSec: number; place: TakePlace } | null
}

export interface TargetAudioItem {
  cell: CellData
  kind: "take" | "generated"
  /** The active dub attachment's id (for duration/trim lookup). */
  audioId: string
  /** AQU-1767: which piece of a cut take this is (0-based, clip order), and
   *  how many there are. Absent for a take that was never cut. */
  pieceIndex?: number
  pieceCount?: number
}

export interface TargetAudioLaneProps {
  /** Already derived + time-sorted (from the dialogue lane). */
  items: TargetAudioItem[]
  /** SUB-53: resolves chip geometry — the frozen file clock in dubbing mode,
   *  the laid-out programme in audio-first. Absent = dubbing. */
  layout?: TimelineLayout
  /**
   * AQU-2267: the OTHER timing's layout, built when asked (only a drop
   * asks). A move moves the take by the same distance there too, held by that
   * timing's own limits (its line, its neighbours on this track), so a move
   * states the take's place in both. Absent (this lane's own tests), the
   * other place moves by the same distance with no limits of its own.
   */
  getOtherLayout?: () => TimelineLayout
  pxPerSec: number
  viewStartSec: number
  viewEndSec: number
  selectedId: string | null
  /**
   * AQU-1767 (Sam, 2026-10-14): the line whose take ON THIS LANE is the
   * selected take — the one S splits at the playhead. A selected line alone
   * (from its card or its row) lights its takes more quietly, because S does
   * not act on them.
   */
  selectedTakeCellId?: string | null
  /** The verse the transport is WAITING ON (queue state "loading") — its chip
   *  shows a small spinner while the readiness gate parks. */
  loadingCellId?: string | null
  /** The takes whose dub audio definitively 404'd — their chips carry a
   *  missing badge (decision 2026-08-05). AQU-2495 (review, Nov 9): each a
   *  `missingTakeKey(cellId, audioId)`. It was the line's id, which marked
   *  every take of the line, on every track. */
  missingTakeKeys?: ReadonlySet<string>
  editable: boolean
  /**
   * DOES THE THING DRIVING PLAYBACK HONOUR A DUB'S TRIMS?
   *
   * Renamed from `externalMaster` in stage 6B, because the old name had become
   * a lie: it asked "is a film the master", when the question the one consumer
   * below actually asks is whether the trim handles would tell the truth. Two
   * masters honour trims by firing takes through the overlay pool — the linked
   * PICTURE (video-first) and the VIRTUAL clock (a file with timings and no
   * media at all, stage 3h) — and the second of those was invisible to this
   * gate for a whole round, so a VTT-only file offered no handles anywhere
   * (Sam, 2026-08-27: "trimming just doesn't work... there was no film").
   *
   * The master that does NOT honour them is the queue playing an imported
   * source recording: a take-only section sounds through that master, which
   * ignores dub trims, so a handle there would move nothing. That case keeps
   * its withheld handles — see `resizable` below.
   */
  masterHonorsTrims?: boolean
  snapEnabled?: boolean
  onSelect(id: string): void
  /** AQU-1767 (Sam, 2026-10-14): a clean click on a take selects THAT take,
   *  after `onSelect` has selected its line. */
  /** A plain click chose this take; `audioId` is the chip clicked (a piece for a split take). */
  onSelectTake?(cellId: string, audioId?: string): void
  /** A double-click on a take jumps playback to its line (a single click
   *  selects it and leaves the playhead where it is — Sam, 2026-10-14). */
  onSeek?(id: string): void
  /** Round 6/7: move a chip — the dub's new CLIP-ZERO ANCHOR (file seconds).
   *
   *  AQU-646 stage 3: it also carries the TAKE being moved, not just its line. Placement is
   *  stored per take now — two tracks share a line, and a per-cell anchor
   *  would make dragging one chip move the other.
   *
   *  AQU-2267: and `place`, what to store — the take's place in BOTH timings
   *  after the move (`movedTakePlace`). `anchorSec` stays the anchor in the
   *  timing the move was made in. */
  onRetimeTarget?(cellId: string, anchorSec: number, audioId: string, place: TakePlace): void
  /**
   * AQU-2432 (Sam, Nov 9): a move that changed the ROOM of the unrecorded
   * lines before the take's line — following the recordings, a drag against a
   * line nobody has recorded sets that line's room, never the take's place.
   * Called INSTEAD of `onRetimeTarget` for such a move, so it is one step:
   * every room it changed, and the take's own place when the move changed
   * that too (its pause). Absent, a take stops at its own line's start.
   */
  onMoveTakeRooms?(move: TakeRoomsMove): void
  /** Round 7: trim a chip — the COMPLETE desired trim state (both keys
   *  resolved; undefined clears a key back to the clip edge). */
  onTrimTarget?(cellId: string, audioId: string, trims: { trimStartMs?: number; trimEndMs?: number }): void
  /** AQU-1767: the blade is in hand — a click on a chip cuts it there. */
  bladeActive?: boolean
  /** AQU-1767: cut one take at `atMs`, a position in its own audio. */
  onCutTarget?(cellId: string, audioId: string, atMs: number): void
  /** AQU-1767: what a right-click on a take offers. Absent, it offers nothing. */
  takeMenu?: TakeMenuActions
  /** AQU-1758: a take's voice, when it is not the line's — named on its clip. */
  takeVoiceFor?(cell: CellData, audioId: string): TakeVoiceNote | null
  /** AQU-1758: where the playhead is on this lane's clock, read when a take's
   *  ⋯ opens its menu (Split there splits at the playhead). */
  getPlayheadSec?(): number
  /** Round 8b: corner mic button — opens the recording modal on this cell. */
  onOpenRecording?(cellId: string): void
  /** SUB-51: timed media sections with NO dub yet. Their empty space in this
   *  row reveals a record button on hover, so starting a line doesn't need a
   *  trip to the detail pane. */
  emptyCells?: CellData[]
  /**
   * AQU-2577: a line with words and no speech offers Make speech. AQU-2663:
   * it is a ✨ slot button beside the hover record button (same size, lit
   * together), not a ghost clip. A click picks that line for Make speech
   * (nothing is generated by the click); with Shift, Ctrl or ⌘ held it is
   * added to, or taken out of, the lines already picked. Absent: the empty
   * space keeps only its hover record button.
   */
  onPickGhost?(cellId: string, opts: { additive: boolean }): void
  /** The lines picked for Make speech: their button is `aria-pressed`. */
  pickedGhostIds?: ReadonlySet<string>
  /** The lines whose speech is being made right now: their button shows a spinner. */
  makingSpeechCellIds?: ReadonlySet<string>
  /** AQU-2432 (Sam, Nov 9): draw the marker for a line of `emptyCells` whose
   *  room was closed too narrow to draw (lib/timeline/line-markers). On by
   *  default; off on a track made a layer, whose takes are not laid end to
   *  end, so it has no seam to mark. */
  lineMarkers?: boolean
  /** AQU-2503 (drawing 6): where hidden lines live, for a lead with "Show
   *  hidden cells" on — drawn here as the dashed line only; the tab is the
   *  Lines row's. */
  hiddenMarkers?: readonly EmptyLineMarkerSpec[]
  /** AQU-646: stretches of film with no cell at all. The mic here creates the
   *  blank line first and then opens the recorder. */
  emptySpans?: readonly { startSec: number; endSec: number }[]
  onAddLineAndRecord?(startSec: number, endSec: number): void
  /** AQU-646: what the waveform loader needs to fetch take bytes. All three
   *  absent = no waveforms, which is what this lane's own tests get. */
  projectId?: string | null
  /**
   * The project's required number of audio validators, for the chip's tick.
   *
   * REQUIRED, deliberately. It was optional with a default of 1, and both of
   * TimelineEditor's lane sites simply never passed it — so every clip in the
   * product measured itself against a threshold of one and wore a "fully
   * validated" tick after a single vote, on projects asking for two. A default
   * is exactly what let that go unnoticed: the lane looked like it was doing
   * the comparison, and it was, against the wrong number. Now the compiler
   * asks every caller.
   */
  validationRequirementAudio: number
  fileId?: string | null
  session?: FrontierSession | null
  /** Test/story seam: supplied peaks bypass the loader entirely, so a test can
   *  assert the drawing without mocking OPFS, the network or AudioContext. */
  peaksByAudioId?: ReadonlyMap<string, Float32Array>
  /** Test/story seam, same rule: a supplied factory bypasses the engine
   *  binding, so a test can hold a chip in the PLAYING state — the real engine
   *  ends instantly under happy-dom (no AudioContext), which is right for the
   *  button tests and useless for the mini-playhead's. */
  previewFactory?: ChipPreviewFactory
  /** AQU-646 stage 2: the palette id this track has been given, if any. Absent
   *  or unknown draws the shipped emerald/violet pair — see track-colors. */
  color?: string | null
  /**
   * AQU-646 stage 2: this lane's root testid.
   *
   * DEFAULTS TO THE ONE THAT SHIPPED, and the default is the point: a file can
   * now hold more than one of these, so a single fixed id would give
   * `getByTestId` two matches and throw — in tests that have nothing to do with
   * the new track. The DERIVED dub row keeps `tl-target-lane` byte for byte,
   * so every existing test and browser pass is untouched, and only the added
   * tracks carry a namespaced one.
   *
   * Stage 3 note: the CHIPS still use `tl-target-<cellId>`, which is unique
   * only while one lane holds chips. When added tracks start holding takes,
   * those need namespacing the same way.
   */
  laneTestId?: string
  /**
   * AQU-2235 (Sam's board 51 suggestion): this track is muted, so every take
   * on it is drawn at half strength, name bar and all.
   */
  muted?: boolean
}

type ChipDragMode = "move" | "resize-l" | "resize-r"

interface ChipGeometry {
  item: TargetAudioItem
  geom: TargetChipGeom
  section: { start: number; end: number }
  /** AQU-2215: this take's line in the programme, when there is one. The move
   *  gesture needs its start: following the recordings a take moves inside
   *  its own line, so the line's start is the floor the drag stops at. Null in
   *  dubbing mode, where there is no programme. */
  slot: ProgrammeSlot | null
  resizable: boolean
  /** SUB-53: how the translation compares to the original — audio-first shows
   *  this instead of the amber/red warnings, because running long is the
   *  expected outcome there, not a defect. Null in dubbing mode. */
  ratio: number | null
  /**
   * AQU-2252 (Sam, Oct 29): a take on a track made a LAYER while the file
   * follows its recordings. Its line does not grow to hold it, so it behaves
   * the way a take does following the source: measured against its line,
   * amber running past it, red over the next take on its track, a lead-in
   * allowed, the move clamp stopping at its neighbours.
   */
  layer: boolean
}

/**
 * AQU-1767 (Sam, 2026-10-14): the actions a take's right-click menu offers.
 * Each is optional; a missing one is simply not in the menu.
 */
export interface TakeMenuActions {
  /** AQU-2327: open this take in the Station (its first item, Q1). */
  editInStation?(cellId: string, audioId: string): void
  /** Open the recorder on this line, on this take's track. */
  reRecord?(cellId: string): void
  /** Generate a new voice for this line straight away, on this take's track. */
  regenerate?(cellId: string): void
  /**
   * AQU-2026: re-voice this line's own take into its cast voice. Nothing is
   * synthesized from text — the words and timing are kept. AQU-2499: names
   * the take right-clicked, so an added track's take is the one re-voiced.
   */
  changeVoice?(cellId: string, audioId: string): void
  /**
   * AQU-2026: what Change voice can do on this take, or `null` to leave the
   * item out of the menu entirely (a line whose only sound is the film's own
   * programme audio has nothing of its own to convert).
   */
  changeVoiceState?(cellId: string, audioId: string): ChangeVoiceMenuState | null
  /**
   * AQU-1758 / AQU-2291: "Train a voice from this recording" — New voice on
   * the Train voice tab, THIS take already added as its first recording.
   * Offered on a person's take only (a generated or re-voiced take is not a
   * recording of anyone).
   */
  trainFromTake?(cellId: string, audioId: string): void
  /**
   * AQU-2212: the one-click when the line's voice and its take disagree —
   * "Change to …" / "Generate · …", first in the menu. Read when the menu
   * opens; null when they agree.
   */
  lineVoice?(cellId: string): { action: "change" | "generate"; voiceName: string } | null
  applyLineVoice?(cellId: string): void
  /** Ask for a new name; `current` is the take's name as shown, if it has one. */
  rename?(cellId: string, audioId: string, current: string | null): void
  /** Delete this take, or this piece of a cut take. */
  remove?(cellId: string, audioId: string): void
  /** Add or withdraw your own approval of this take. */
  vote?(cellId: string, audioId: string, validated: boolean): void
  /**
   * Whether you may vote on this take, and whether you already have. AQU-2585:
   * `refusal` is why a take the line measures refuses your vote (the project's
   * rules, your assignment); the item is then greyed with it, not hidden.
   * AQU-2733: `auto` is only your automatic vote so far.
   */
  voteState?(cellId: string, audioId: string): { canVote: boolean; voted: boolean; auto?: boolean; refusal?: string }
  /**
   * AQU-2585: why Split here, Re-record, Rename, Delete take or the approval
   * cannot run for this person. Each refused item stays, greyed out, with its
   * reason as the label, the way a blocked Change voice gives its reason.
   */
  refusals?: TakeMenuRefusals
}

/**
 * AQU-2026: why the per-line Change voice can't run. `no-take` never reaches
 * the menu — the item is left out instead.
 */
export type ChangeVoiceMenuBlocker = ChangeVoiceBlocker | "busy"

/** AQU-2026: what a take's Change voice item offers for one line. */
export interface ChangeVoiceMenuState {
  /** The voice the line is cast to — named in the reason the menu gives. */
  voiceName: string
  /** Why Change voice can't run; null when it can. */
  blocker: ChangeVoiceMenuBlocker | null
  /** AQU-2499 (review, Nov 9): on "shared", how many lines hold the recording. */
  sharedLines?: number
}

function TargetAudioChip({
  chip,
  prevChip,
  prevReach = null,
  prevMeetSec,
  nextChipStartSec,
  nextMeetSec,
  paintOrder,
  audioFirst,
  pxPerSec,
  selected,
  loading: loadingProp,
  missing,
  editable,
  snap,
  onSelect,
  onSelectTake,
  onSeek,
  onRetimeTarget,
  onMoveTakeRooms,
  onTrimTarget,
  bladeActive = false,
  onCutTarget,
  takeMenu,
  takeVoice = null,
  getPlayheadSec,
  onOpenRecording,
  validationRequirementAudio = 1,
  currentUsername = "",
  peaks,
  preview,
  layout,
  muted = false,
  getOtherLayout,
  track,
  lineName,
}: {
  chip: ChipGeometry
  /** AQU-2235: the take's track is muted — drawn at half strength. */
  muted?: boolean
  /** AQU-2503 (browser pass, Nov 10, 2a): its line's name, as the line's
   *  marker names it ("Line 4", a verse's reference, or its label). */
  lineName?: string
  /** AQU-2215: the lane's layout, for the one question only it can answer —
   *  what a MOVE on this chip means, and what to store for it. Absent outside
   *  a timeline (this lane's own tests), which is dubbing's own behaviour. */
  layout?: TimelineLayout
  /** AQU-2267: the other timing's layout, and every take on this track — where
   *  a move carries the take, by the same distance, held by that timing's
   *  limits. See `TargetAudioLaneProps.getOtherLayout`. */
  getOtherLayout?: () => TimelineLayout
  track: readonly TargetAudioItem[]
  // AQU-646 stage 7: NO `color` PROP. The hue reaches this chip as inherited
  // CSS custom properties set on the lane root, so there is nothing to thread
  // and nothing to keep in step — see `trackHueVars`.
  /** AQU-646: this clip's whole-clip peaks, once they have arrived. Absent
   *  means the chip draws as it always did. */
  peaks?: Float32Array
  /** AQU-646 stage 5: this clip bound to the preview engine — the play button
   *  its play button. Absent means it does not exist, which is
   *  what a lane with no project or session hands out and therefore what this
   *  lane's own tests get, exactly as with `peaks`. */
  preview?: ChipPreview
  /** The PREVIOUS chip's span — a chip can begin before its own section
   *  (end-based drag bounds), so its head can lie under this neighbour. */
  prevChip: { start: number; end: number; usingFallback: boolean } | null
  /** AQU-2432: of the chips before this one on its track, the one whose end
   *  reaches furthest — what a take dragged earlier over the end of the take
   *  before it, following the recordings, is drawn short from. */
  prevReach?: { start: number; end: number; usingFallback: boolean } | null
  /** 2026-08-08 / 2026-08-27: when the PREVIOUS chip and this one trespass on
   *  EACH OTHER, its end is no place to yield at — both rest-cut to this
   *  shared meet point instead (`dualFaultMeetSec`, resolved once in the
   *  lane). Null whenever the pair is not mutually at fault. */
  prevMeetSec: number | null
  nextChipStartSec: number | null
  /** …and the mirror: the meet point with the NEXT chip. */
  nextMeetSec: number | null
  /** Higher paints on top — earlier-start chips cover later ones. */
  paintOrder: number
  /** SUB-53: verses are laid out end to end, so nothing overlaps and nothing
   *  "runs long". */
  audioFirst: boolean
  pxPerSec: number
  /** "take": this is the selected take (S splits it). "line": its line is
   *  selected, but not this take. */
  selected: "take" | "line" | false
  /** The transport is parked waiting on this verse's audio (slow load). */
  loading: boolean
  /** This chip's dub audio definitively 404'd. */
  missing: boolean
  editable: boolean
  snap: { enabled: boolean; candidates: number[] }
  onSelect(id: string): void
  /** A plain click chose this take; `audioId` is the chip clicked (a piece for a split take). */
  onSelectTake?(cellId: string, audioId?: string): void
  onSeek?(id: string): void
  /** AQU-646 stage 3: the TAKE being moved, not just its line. Placement is
   *  stored per take now — two tracks share a line, and a per-cell anchor
   *  would make dragging one chip move the other. AQU-2267: `place` is the
   *  take's place in both timings after the move. */
  onRetimeTarget?(cellId: string, anchorSec: number, audioId: string, place: TakePlace): void
  /** AQU-2432 (Sam, Nov 9): see `TargetAudioLaneProps.onMoveTakeRooms`. */
  onMoveTakeRooms?(move: TakeRoomsMove): void
  onTrimTarget?(cellId: string, audioId: string, trims: { trimStartMs?: number; trimEndMs?: number }): void
  bladeActive?: boolean
  onCutTarget?(cellId: string, audioId: string, atMs: number): void
  takeMenu?: TakeMenuActions
  /** AQU-1758: the take's voice, when it is not the line's. */
  takeVoice?: TakeVoiceNote | null
  /** AQU-1758: the playhead on this lane's clock, for the ⋯ menu's Split. */
  getPlayheadSec?(): number
  onOpenRecording?(cellId: string): void
  /** AQU-490: how many validators the project asks for on a recording. */
  validationRequirementAudio?: number
  /** Who is looking. Blank is safe — `takeState` never reads a blank name as
   *  a validator, so an absent session degrades to "not mine", never to a
   *  false single check. */
  currentUsername?: string
}) {
  const t = useT()
  const format = useFormat()
  const originPx = useTimelineOriginPx()
  const { cell } = chip.item
  // Read here rather than handed down: the line being waited on changes as
  // playback moves, and a prop from the editor redrew every lane each time.
  const waitedOn = useQueueStateValue((state) => state.kind === "loading" && state.cellId === cell.id)
  const loading = loadingProp || waitedOn
  const { geom, section } = chip
  // AQU-2252: the rules FOLLOWING THE RECORDINGS gives a take — its line grows
  // to hold it, so it never runs long and moves only inside its line. Every
  // take but one on a track made a layer, which keeps following the source's.
  const freeRules = audioFirst && !chip.layer
  // This chip's own take: its length, its trims and its placement. The geometry
  // and the drag both read it, so it is resolved once here.
  const chipAtt = cell.attachments?.[chip.item.audioId]
  // AQU-2664 (board 72): an evened take wears ≈ on its name bar; its waveform
  // is drawn at the level it plays. Question 129: a take the +12 dB cap held
  // back wears the same ≈ (the cap is normal; the Station says so quietly).
  const chipGain = takeGain(chipAtt)
  const evened = chipGain.evened && chipGain.measured
  const waveScale = waveLevelScale(chipAtt)
  // AQU-1767: the first (or only) piece keeps the chip's historical test id;
  // later pieces add "-p2", "-p3"… so every piece is addressable.
  const testKey = chip.item.pieceIndex ? `${cell.id}-p${chip.item.pieceIndex + 1}` : cell.id
  // AQU-2212: the voice this line is being generated or re-voiced in, if any.
  const voicingAs = useVoicingAs(cell.id)
  // AQU-1767: where the blade would cut, while it hovers over this chip.
  const [bladeX, setBladeX] = useState<number | null>(null)
  // AQU-1767: where the take was right-clicked, so "Split here" cuts there.
  // Taken on pointerdown (which precedes the context menu) and read into state
  // when the menu opens, so the menu draws with the point it will use.
  const contextXRef = useRef<number | null>(null)
  const [menuSplitAtMs, setMenuSplitAtMs] = useState<number | null>(null)
  // AQU-2585: names the reason a refused take-menu item opens from its (i).
  const reasonIdBase = useId()
  const [drag, setDrag] = useState<{ mode: ChipDragMode; dx: number } | null>(null)
  /**
   * AQU-646 stage 5: is THIS chip's own preview sounding?
   *
   * Driven off the handle's lifecycle rather than off "the engine is making
   * noise", which is what lets a unit test enter this state at all — happy-dom
   * has no AudioContext, so nothing here is ever audible there.
   */
  const [previewing, setPreviewing] = useState(false)
  const previewRef = useRef<ClipPreviewHandle | null>(null)
  /**
   * Fetching the clip before it can sound (2026-09-30). On a slow connection
   * that took 14.6s with the button still saying "Play this clip" — nothing on
   * screen said anything had happened. It shows a spinner now, and a second
   * press gives up the wait.
   */
  const [priming, setPriming] = useState(false)
  const primingRef = useRef<{ cancelled: boolean } | null>(null)
  useEffect(() => () => { previewRef.current?.stop() }, [])
  /** The mini-playhead's DOM node — positioned imperatively per frame, so the
   *  60Hz ride never re-renders the chip. */
  const playlineRef = useRef<HTMLSpanElement | null>(null)
  /** The chip root, for the same ride to write `--tl-play-x` — where the
   *  progress fill's gradient splits. */
  const chipRef = useRef<HTMLButtonElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const movedRef = useRef(false)
  // AQU-646 stage 3: how tall this chip is drawn. Outside a timeline (this
  // lane's own tests) the context answers with the shipped 46px chip, so every
  // height gate below reads exactly as it did before it existed.
  const { chipH } = useRowMetrics()
  // SUB-48: this clip is saved on this device but its event is still queued.
  // Sam (Nov 30): …or a Station save is replacing it and is still uploading.
  const stationSaving = useStationSaving(cell.id, chip.item.audioId)
  const pendingSync = Boolean(chipAtt?.pendingSync) || stationSaving
  // AQU-924: saved on this device, and its attach event will NOT reach the
  // server without user action (quarantined / out of retries).
  const syncFailed = Boolean(chipAtt?.syncFailed)
  // AQU-490: validated at a GLANCE, and deliberately not a control.
  //
  // This is a 16px hover corner with play and record already in it; a popover
  // and a vote would not fit and would fight the chip's own drag gestures.
  // The timeline's job here is to show which takes are signed off while you
  // scrub past them — the vote itself lives on the four surfaces that have
  // room for it. The source clip is excluded, so an imported film's own
  // soundtrack never wears a tick.
  const chipTake = chipAtt
  // AQU-490, corrected 2026-09-22: the SAME state machine the gutter reduces
  // through, not a boolean. A boolean could only ever mean "done", so a chip
  // wore a double check the moment ONE person had signed it off — which, at a
  // threshold of two, told the second person their work was finished before
  // they had started. Depth instead: your own vote below the threshold is a
  // single check, a met threshold is a double one, and somebody ELSE's lone
  // vote is nothing at all. (The gutter draws that last case as a filled mic;
  // the chip has no idle affordance to fill, so it stays bare.)
  const chipValidationState = chipTake
    ? takeBadgeState(chipTake, currentUsername, validationRequirementAudio)
    : null

  // AQU-1767 (Sam, 2026-10-15): a piece's cut edge trims back out only as far
  // as its neighbouring piece's edge — in the RECORDING, not on the timeline,
  // so moving pieces about changes nothing here.
  const pieceLimits = (chip.item.pieceCount ?? 1) > 1
    ? pieceTrimLimitsMs(cell.attachments as Parameters<typeof pieceTrimLimitsMs>[0], chip.item.audioId)
    : null

  // A later piece of a take is held to its line as its take is (the take may
  // not start past the line's end), so it may sit and move past that end.
  const pieceLead = (chip.item.pieceCount ?? 1) > 1 ? pieceLeadInTakeSec(cell, chip.item.audioId) : 0

  // The one span transform shared by preview and commit.
  function proposeSpan(mode: ChipDragMode, dxSec: number): { start: number; end: number } {
    const thresholdSec = SNAP_THRESHOLD_PX / pxPerSec
    if (mode === "move") {
      let start = geom.start + dxSec
      const len = geom.end - geom.start
      if (snap.enabled) {
        // Fallback-width chips sit flush on their own section's candidate
        // edges — snapping only the START edge kills the rubber-band.
        const span = geom.usingFallback ? { start, end: start } : { start, end: start + len }
        start = snapSpan(span, "move", snap.candidates, thresholdSec).start
      }
      // END-based bounds (meeting 2026-08-05): the chip may slide back into
      // the previous section's space — a long translation borrowing a short
      // neighbour's slack — but its END may not move before its section's
      // START, and its START may not move past the section's END. The epsilon
      // keeps an audible sliver in-section on both edges and scales with the
      // section so tiny sections can't pin the chip (round-7 fix).
      // 2026-08-06 (Sam): the start also may not pass EITHER NEIGHBOUR's
      // start — overlapping a neighbour's tail is a borrowable corner, but
      // leapfrogging or fully covering another chip painted as an unreadable
      // stack and can never be intentional. The rule is symmetric: the floor
      // stops a backward drag at the previous chip's start, the ceiling stops
      // a forward drag at the next chip's start. Hard floor last: audible
      // start ≥ 0, so nothing sounds before file time zero. (AQU-2495, review,
      // Nov 9: it was "≥ trimStart", which held a head-trimmed take's unheard
      // start inside the file and kept its sound from any earlier line.)
      // `maxAudibleStartSec` / `minAudibleEndSec` ARE these two expressions,
      // extracted (see lane-timing) so the trim arms below can enforce the same
      // bound. Identical arithmetic — the second reads "this chip's END may not
      // fall below `minAudibleEndSec`", which for a fixed length is a floor on
      // its start.
      //
      // AQU-2215: NONE OF THAT APPLIES WHEN THE FILE FOLLOWS ITS RECORDINGS.
      // Every line owns its own stretch of the track there and grows to hold
      // whatever is dragged into it, so there is no neighbour to collide with
      // and no section to keep contact with — what the drag changes is the
      // pause before the take, inside its own line. One bound is left: the
      // line's own start, because a pause cannot be negative (dragging left
      // shortens it back to none and stops).
      //
      // AQU-2432 (Sam, Nov 6): …and now past it, earlier, over the end of the
      // take before it on this track, so one speaker can come in before the
      // other has finished — up to that take's start, never past it (the two
      // may overlap but never swap order); a piece of a cut take, between the
      // pieces either side of it. The layout answers both (`moveBounds`).
      //
      // AQU-2252: …except a take on a track made a layer, whose line does not
      // grow to hold it: every bound above applies to it, against its line.
      //
      // AQU-2267: the arithmetic is `clampMoveStart`, shared with the move's
      // other timing, which it carries the take into by the same distance.
      //
      // AQU-2432 (Sam, Nov 9): against a line NOBODY HAS RECORDED there is no
      // take to come in over. The drag goes on earlier all the same, by
      // closing that line's room (and the rooms of the unrecorded lines
      // before it), and stops at the end of the nearest recorded line — where
      // it can be saved (`onMoveTakeRooms`); elsewhere at its own line's start.
      const bounds = freeRules ? (layout?.moveBounds(cell, chipAtt, chip.item.audioId) ?? null) : null
      start = clampMoveStart(start, {
        free: freeRules,
        floorSec: (onMoveTakeRooms ? bounds?.roomFloorSec : undefined) ?? bounds?.floorSec ?? chip.slot?.startSec ?? null,
        ceilSec: bounds?.ceilSec ?? null,
        section,
        lenSec: len,
        prevChipStartSec: prevChip?.start ?? null,
        nextChipStartSec,
        leadInTakeSec: pieceLead,
      })
      return { start, end: start + len }
    }
    if (mode === "resize-l") {
      let start = geom.start + dxSec
      if (snap.enabled) {
        start = snapSpan({ start, end: geom.end }, "resize-l", snap.candidates, thresholdSec).start
      }
      // trimStart ≥ 0 (start ≥ anchor), len ≥ min. No section term: a chip
      // may legitimately begin before its section now (end-based bounds), so
      // the left trim handle follows the CLIP, not the section. (In free
      // timing chipSection.start === geom.anchor, so this is identical there.)
      // The previous chip's start floors it too — un-trimming a head-trimmed
      // clip must not leapfrog the neighbour the move clamp just protected.
      //
      // …BUT IT STILL MAY NOT LEAVE THE SECTION ALTOGETHER (2026-08-27, found
      // by Sam). The note above defends the absence of a section FLOOR, which
      // stands. A ceiling is the other direction, and it is the bound the move
      // arm has always had: drag a chip to the move clamp's limit and then pull
      // this handle past it, and the audible span ended up entirely after its
      // own line, with no contact at all.
      // AQU-2252: following the recordings, never before the start of the
      // span the layout measures the chip against. That IS `geom.anchor` for a
      // line's main take; a layer's sample zero can sit before its line, and
      // its head trim comes back off only as far as the line's start.
      // AQU-2495 (review, Nov 9): …nor back past the start of the file — the
      // clip's start can sit before it now, and its sound must not. The
      // Station's Start and the Recording tab hold to the same rule.
      const lo = Math.max(
        earliestSoundSec(geom.anchor),
        freeRules ? section.start : -Infinity,
        prevChip?.start ?? -Infinity,
        pieceLimits?.minStartMs != null ? geom.anchor + pieceLimits.minStartMs / 1000 : -Infinity,
      )
      // Floored at `lo` so the clamp cannot invert on a chip whose end already
      // sits before its section — that chip is already outside the invariant,
      // and pinning its handle is better than sending it further out.
      const hi = Math.max(Math.min(geom.end - MIN_TARGET_LEN_SEC, maxAudibleStartSec(section) + pieceLead), lo)
      start = Math.min(Math.max(start, lo), hi)
      return { start, end: geom.end }
    }
    let end = geom.end + dxSec
    if (snap.enabled) {
      end = snapSpan({ start: geom.start, end }, "resize-r", snap.candidates, thresholdSec).end
    }
    // trimEnd ≤ duration, len ≥ min — and the mirror of the ceiling above: the
    // audible END may not be pulled back before the section, or the take stops
    // touching the line it performs.
    const hi = Math.min(
      geom.durationSec != null ? geom.anchor + geom.durationSec : end,
      pieceLimits?.maxEndMs != null ? geom.anchor + pieceLimits.maxEndMs / 1000 : Infinity,
    )
    // Capped by `hi`, because the floor must never demand a LONGER clip than
    // was actually recorded: a short take on a late-starting section cannot
    // reach it, and asking would pin the handle at audio that does not exist.
    const floor = Math.min(Math.max(geom.start + MIN_TARGET_LEN_SEC, minAudibleEndSec(section)), hi)
    end = Math.max(Math.min(end, hi), floor)
    return { start: geom.start, end }
  }

  const span = drag ? proposeSpan(drag.mode, pxToSec(drag.dx, pxPerSec)) : { start: geom.start, end: geom.end }
  // SUB-53: in audio-first every verse owns its own stretch of the track, so
  // there is nothing to run past and nothing to collide with — the warnings
  // would fire on every single line and mean nothing. AQU-2252: a take on a
  // track made a layer is the exception — its line does not hold it.
  //
  // AQU-2432 (Sam, Nov 6): …but a take may now be dragged earlier, over the
  // end of the take before it on its track. That overlap is allowed but not
  // desirable ("Logic doesn't allow overlap at pretty much at all"), so it
  // keeps today's red warning, the way two takes that collide following the
  // source wear it: the take moved over the one before it is the one at
  // fault — red, drawn from where the earlier take ends with the arrow strip
  // at its start, whole on hover, and its details say how much it overlaps.
  // The earlier take is never at fault here (its line grows to hold it).
  const freeOverlaps = freeRules ? chipOverlaps(span, prevReach, null) : null
  const overflow = freeOverlaps
    ? (freeOverlaps.headSec != null ? "overlap" : "none")
    : chipOverflowState(span, section, prevChip, nextChipStartSec)
  const overlaps = freeOverlaps ?? chipOverlaps(span, prevChip, nextChipStartSec)
  // Blame the trespasser: a warning belongs to THIS chip only for territory
  // it left its section to claim (mirrors the chipOverflowState rule). The
  // number is masked on fallback chips — never derived from a guessed width.
  // The head number depends on the PREVIOUS chip's end too, so it is also
  // masked when THAT width is a guess (starts are always measured, so the
  // tail number needs no such mask).
  const { head: headTrespass, tail: tailTrespass } = freeOverlaps
    ? { head: freeOverlaps.headSec != null, tail: false }
    : chipTrespass(span, section, prevChip, nextChipStartSec)
  const tailOverlapSec = tailTrespass && !geom.usingFallback ? overlaps.tailSec : null
  const headOverlapSec =
    headTrespass && !geom.usingFallback && !(freeOverlaps ? prevReach : prevChip)?.usingFallback ? overlaps.headSec : null
  // AQU-2215: following the recordings, only a take that can hold a pause
  // before its line is movable — a split take's pieces and a take of unknown
  // length are placed end to end and have nowhere to go, so they keep the
  // locked chip they have always had rather than springing back from a drag.
  const canMove =
    editable && Boolean(onRetimeTarget) && (layout?.canRetimeTarget(cell, chipAtt, chip.item.audioId) ?? true)
  // SUB-48: a chip that buries a neighbour is PAINTED short so it can never
  // hide one (Sam lost a whole take under one). The logical span is untouched
  // — overflow warnings, trims, snapping and playback all still use the true
  // edges. Hovering (or dragging) reveals the full length, which is exactly
  // when the trim handles appear and must sit on the real edge. Selection
  // deliberately does NOT expand it: selection is sticky, so clicking an
  // overlong chip would re-bury the next one for as long as it stayed
  // selected — the very symptom this fixes.
  //
  // 2026-08-08 (Sam): the chip drawn short is the one AT FAULT, on the side
  // it offends — the same booleans that redden it above, so the paint and the
  // warning can never disagree about who is to blame. Before backdragging
  // existed the cut was always "the left chip yields at the next chip's
  // start", which shortens an innocent neighbour once a chip can be dragged
  // back into it.
  //
  // An offending end yields to the NEIGHBOUR'S OWN EDGE — the least it can
  // give up and still not bury it. When both chips of a pair trespass, each
  // one's edge lies inside the other, so neither is a valid place to stop:
  // they meet back to back (»|«) at the pair's shared meet point instead
  // (2026-08-27, `dualFaultMeetSec` — the midpoint of the zone inside both
  // the audible overlap and the stretch between the two sections; with
  // touching sections that IS the shared border, the old cut). Either way the
  // painted boxes end up disjoint, an innocent chip always paints its true
  // length — and hovering one of a mutually-offending pair now extends its
  // true edge visibly ACROSS the neighbour's resting cut, so the collision
  // the red warns about can actually be seen.
  // SUB-53: inert in audio-first (verses are laid out end to end) — but for a
  // take on a track made a layer (AQU-2252), which its line does not hold, and
  // AQU-2432 a take dragged over the end of the one before it, drawn from
  // where the takes before it end.
  const engaged = hovered || drag !== null
  const headCutSec = headTrespass
    ? (freeOverlaps ? (prevReach?.end ?? section.start) : (prevMeetSec ?? prevChip?.end ?? section.start))
    : null
  const tailCutSec = tailTrespass ? (nextMeetSec ?? nextChipStartSec ?? section.end) : null
  const paintedEnd = !engaged && tailCutSec != null ? tailCutSec : span.end
  // AQU-2503 (Sam, Nov 9; DECISIONS 8a): following the recordings, a line's
  // take is never narrower than the marker's tab — one pulled back over the
  // WHOLE of the take before it (a line brought back without room) is still
  // drawn, red, at the end of it, rather than nothing at all. (A later piece
  // of a cut take keeps the cut it had.)
  const minPaintSec = freeOverlaps && !chip.item.pieceIndex ? LINE_MARKER_TAB_PX / pxPerSec : 0
  const paintedStart = !engaged && headCutSec != null
    ? (minPaintSec > 0 ? Math.max(span.start, Math.min(headCutSec, paintedEnd - minPaintSec)) : headCutSec)
    : span.start
  const truncatedHead = paintedStart > span.start + 0.0005
  const truncatedTail = paintedEnd < span.end - 0.0005
  const truncated = truncatedHead || truncatedTail
  // 2026-08-27 (Sam): a white line rides the chip while ITS OWN preview plays —
  // not interactible, appears with the play button's sound, gone on stop or
  // end. Driven from the ENGINE's clock (`positionSec` is clip seconds, null
  // until sound actually starts — a wall clock would lead by the decode
  // latency), converted here to a left offset inside the painted box; the
  // chip's own overflow-hidden crops it when the box is drawn short. Position
  // lands on the node imperatively so the ride never re-renders the chip.
  useEffect(() => {
    if (!previewing) return
    // Held for the cleanup: the ref's current can have moved on by then.
    const chipEl = chipRef.current
    let raf = 0
    const tick = () => {
      const el = playlineRef.current
      const pos = previewRef.current?.positionSec() ?? null
      if (el) {
        if (pos == null) {
          el.style.opacity = "0"
        } else {
          el.style.opacity = "1"
          el.style.left = `${secToPx(geom.anchor + pos - paintedStart, pxPerSec)}px`
        }
      }
      // The progress fill's split point. No position yet = 0px = the whole
      // chip at the "not yet" rung — press feedback while the decode runs.
      chipEl?.style.setProperty(
        "--tl-play-x",
        pos == null ? "0px" : `${Math.max(0, secToPx(geom.anchor + pos - paintedStart, pxPerSec))}px`,
      )
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      chipEl?.style.removeProperty("--tl-play-x")
    }
  }, [previewing, geom.anchor, paintedStart, pxPerSec])
  // The height term is the same argument as the width one: a trim handle is a
  // target you have to hit, and on a compact band it is smaller than the
  // pointer that has to find it.
  // AQU-1767: with the blade in hand the chip is a cutting surface — no trim
  // handles to catch the pointer, and no move.
  const blade = bladeActive && editable && Boolean(onCutTarget)
  // AQU-1767: a take only has a menu where there is something in it to do.
  const hasMenu = editable && (Boolean(onCutTarget) || Boolean(takeMenu && Object.keys(takeMenu).length > 0))
  /** The take-relative ms under a pointer x, and whether a cut there is legal. */
  const bladeAt = (clientX: number): { atMs: number; ok: boolean; x: number } | null => {
    const el = chipRef.current
    if (!el) return null
    const x = clientX - el.getBoundingClientRect().left
    const sec = paintedStart + pxToSec(x, pxPerSec)
    const atMs = (sec - geom.anchor) * 1000
    return { atMs, ok: canCutAt(chipTake, atMs), x }
  }
  const cutRef = useRef(false)
  // AQU-1758: the menu opened from the ⋯, with Split at the playhead when the
  // playhead is inside this take (null: Split is offered but cannot cut here).
  const moreOpenRef = useRef<{ atMs: number | null } | null>(null)
  const [menuFromMore, setMenuFromMore] = useState(false)
  // AQU-2212: the line's one-click, read as the menu opens (it resolves the
  // line's takes, which is too much to do for every clip on every render).
  const [menuLineVoice, setMenuLineVoice] = useState<{ action: "change" | "generate"; voiceName: string } | null>(null)
  function openMenuFromMore(e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) {
    e.preventDefault()
    e.stopPropagation()
    const sec = getPlayheadSec?.()
    let atMs: number | null = null
    if (sec != null && Number.isFinite(sec) && sec > geom.start && sec < geom.end) {
      const ms = (sec - geom.anchor) * 1000
      if (canCutAt(chipTake, ms)) atMs = ms
    }
    moreOpenRef.current = { atMs }
    const r = e.currentTarget.getBoundingClientRect()
    chipRef.current?.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2, clientX: r.left + r.width / 2, clientY: r.bottom,
    }))
  }
  const canResize =
    !blade && editable && Boolean(onTrimTarget) && chip.resizable &&
    chipH >= MIN_CHIP_GRIP_H_PX &&
    secToPx(geom.end - geom.start, pxPerSec) >= 24

  function beginDrag(mode: ChipDragMode, e: React.PointerEvent) {
    if (blade) {
      // AQU-1767: the blade cuts where it lands, on the primary button only.
      if (mode !== "move" || e.button !== 0 || e.ctrlKey) return
      e.stopPropagation()
      const at = bladeAt(e.clientX)
      if (at?.ok) {
        cutRef.current = true
        onCutTarget?.(cell.id, chip.item.audioId, at.atMs)
      }
      return
    }
    if (mode === "move" ? !canMove : !canResize) return
    // Primary button only, and not a macOS context-click — see the identical
    // guard in TimelineCard.beginDrag for why this is a real bug and not
    // hardening. A right-drag on a take chip moves or trims it today.
    if (e.button !== 0 || e.ctrlKey) return
    e.stopPropagation()
    const startX = e.clientX
    // AQU-2491 (review, Nov 9): a finger's tap wanders further than a mouse's.
    const slopPx = dragSlopPx(e.pointerType)
    try {
      ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    } catch {
      /* happy-dom / unsupported — window listeners still work */
    }
    setDrag({ mode, dx: 0 })
    movedRef.current = false

    const onMove = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - startX) > slopPx) {
        // ON THE THRESHOLD, NOT ON POINTERDOWN. A press that never becomes a
        // drag must stay exactly the click it always was — including that it
        // does not stop the film.
        //
        // The tape-noise grains this used to start are gone (Sam, 2026-08-28:
        // "it actually just sounds awful"). Trimming is silent now; the
        // waveform and the drag readout are the feedback. The PAUSE stays and
        // is now its own rule rather than a consequence: starting to edit a
        // take is a reason to stop playing it, and leaving the transport
        // running under a trim would be a behaviour change nobody asked for.
        if (!movedRef.current && mode !== "move") pauseAllTransports()
        movedRef.current = true
      }
      const dx = ev.clientX - startX
      setDrag((d) => (d ? { ...d, dx } : d))
    }
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
      setDrag(null)
      // AQU-2491 (review, Nov 9): a press that never crossed the drag
      // threshold is a click, and a click saves nothing. The threshold used to
      // decide only "was this a click"; the release still saved the pixel or
      // two the hand slipped, so choosing a take, or double-clicking its name
      // to rename it, moved it in both timings (and a slip on a trim handle
      // trimmed it).
      if (!movedRef.current) return
      const s = proposeSpan(mode, pxToSec(ev.clientX - startX, pxPerSec))
      if (mode === "move") {
        // AQU-2215: the layout inverts the drag, because only it knows what
        // clock the chip was drawn on — the file clock in dubbing, the
        // programme clock when following the recordings, where what moved is
        // the take's pause before its line. Either way what comes back is the
        // FILE-clock anchor, whose offset from the line's start is stored.
        //
        // AQU-2267 (Sam, Oct 29): and the take moves by the same distance in
        // the OTHER timing, held by that timing's own limits — so the move
        // states its place in both. A drag that asks for the place the take
        // already has in this timing — a nudge under the pause threshold, say
        // — changes nothing and records no history step. (It used to be
        // compared with the take's place FOLLOWING THE SOURCE, so following
        // the recordings such a nudge put a take that led its line back on
        // its line's start.)
        //
        // AQU-2432 (Sam, Nov 9): a drag against a line nobody has recorded
        // sets THAT LINE'S ROOM. The rooms take their share of the move first
        // (`roomsForMove`); the take's own place is read from what is left,
        // and when the rooms took all of it nothing is stored on the take.
        // AQU-2432 (review, Nov 9): …but an old pull-back still stored on it
        // is put back on its line's start in the same step (`placeAfterRoomMove`).
        const roomMove = onMoveTakeRooms
          ? (layout?.roomsForMove(cell, chipAtt, chip.item.audioId, geom.start, s.start) ?? null)
          : null
        const moveArgs = { here: layout, other: getOtherLayout?.(), track, take: chip.item, fromStartSec: geom.start }
        const moved = roomMove
          ? placeAfterRoomMove({ ...moveArgs, takeStartSec: roomMove.takeStartSec })
          : movedTakePlace({ ...moveArgs, toStartSec: s.start })
        if (roomMove) {
          onMoveTakeRooms?.({
            cellId: cell.id,
            audioId: chip.item.audioId,
            rooms: roomMove.rooms,
            take: moved ? { anchorSec: moved.anchorSec, place: moved.place } : null,
          })
          return
        }
        if (!moved) return
        onRetimeTarget?.(cell.id, moved.anchorSec, chip.item.audioId, moved.place)
        return
      }
      // Resize = trim. Commit the COMPLETE trim state; at-the-edge clears.
      const trimStartMs = Math.round((s.start - geom.anchor) * 1000)
      const trimEndMs = Math.round((s.end - geom.anchor) * 1000)
      const durationMs = geom.durationSec != null ? Math.round(geom.durationSec * 1000) : null
      const changed = Math.abs(s.start - geom.start) > 0.0005 || Math.abs(s.end - geom.end) > 0.0005
      if (!changed) return
      onTrimTarget?.(cell.id, chip.item.audioId, {
        trimStartMs: trimStartMs <= 10 ? undefined : trimStartMs,
        trimEndMs: durationMs != null && trimEndMs >= durationMs - 10 ? undefined : trimEndMs,
      })
    }
    const onCancel = () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
      setDrag(null)
      // Nothing is committed: the pointer was taken away, so there is no
      // release position to read as intent.
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
  }

  // AQU-646: NO KIND GLYPH IN THE CHIP (Sam, 2026-08-24). A mic or sparkles sat
  // dead centre — which is exactly where speech waveforms peak — so it fought
  // the one thing the chip is now for. The emerald/violet tint already says
  // which kind this is, and `data-kind` still says it to tests and to anyone
  // inspecting. Note the hover-record mic further down is a different control
  // (an action, not a label) and stays.
  const overflowSec = span.end - section.end
  const paintedPx = Math.max(CHIP_MIN_PAINTED_PX, secToPx(paintedEnd - paintedStart, pxPerSec))
  // AQU-646: the waveform's window into this clip. Computed from the PAINTED
  // edges, so a chip cut short by the at-fault rule shows exactly the audio it
  // is drawn over — and hovering, which restores the true edges, widens the
  // window in place without moving a single bar that was already visible.
  // Null whenever the clip's length was never measured: there is no honest
  // mapping from bins to seconds, and a waveform scaled to a guessed width
  // would make a guess look measured.
  //
  // Computed inline rather than in a `useMemo`: this project runs the React
  // Compiler, and a manual memo here made it give up on the whole component
  // ("existing memoization could not be preserved"), which costs far more than
  // the handful of arithmetic ops it was saving. The expensive part — building
  // the path string — is memoised inside TargetChipWaveform, where the inputs
  // are primitives and one stable array.
  const waveWindow =
    peaks && peaks.length > 0
      ? chipWaveformWindow({
          geom,
          paintedStart,
          paintedEnd,
          drag: drag ? { mode: drag.mode, spanStart: span.start } : null,
          bins: peaks.length,
        })
      : null
  const waveform = peaks && waveWindow ? { peaks, ...waveWindow } : null
  // The top-left corner is a single PRIORITY slot — one glyph at a time:
  // missing (permanent, actionable) beats loading (transient seconds) beats
  // saving (informational). Same width discipline as before: the glyph needs
  // room in the PAINTED box, and the hover mic button must leave the corner
  // alone whenever any glyph wants it.
  // AQU-924: `syncFailed` ranks with `missing` — both are permanent and
  // actionable, and unlike "saving" this clip is NOT on its way anywhere. It
  // outranks loading: a spinner over a take that will never sync is a lie.
  const leftGlyph: "missing" | "syncFailed" | "loading" | "saving" | null =
    missing ? "missing" : syncFailed ? "syncFailed" : loading ? "loading" : pendingSync ? "saving" : null
  // AQU-646 stage 3: everything on this chip beyond its kind icon and its
  // colours — the "?" unknown-length badge, that corner priority slot, the
  // hover record button — is fixed-size furniture pinned near the top edge, so
  // on a short chip the chip's own overflow-hidden clips it to a sliver of a
  // circle. Below the meta height they all go.
  //
  // What deliberately STAYS at any height, because it is load-bearing and
  // costs nothing: the kind icon, the amber soft-overflow ring, the red
  // overlap body and the truncation chevrons. A row squeezed down to colour
  // bands must still be able to say "these two dubs collide".
  const fitsBadges = chipH >= MIN_CHIP_META_H_PX
  // AQU-646 stage 5. Withheld while a state glyph holds the corner — see the
  // button's own comment — and needing the same room the record mic does.
  // (AQU-2503: a hidden line never reaches the timeline, so there is no
  // hidden case here.)
  const canPlayHere = Boolean(preview) && leftGlyph == null && fitsBadges
  // AQU-1758 (Sam, decision 4): the take's menu from a ⋯ in its top-right
  // corner, on hover — the same menu a right-click opens. Like the other
  // corner buttons it is one fixed size whatever the take's width, so a
  // narrow take gets the same button; only a row too short for badges hides it.
  const showMoreButton = hasMenu && fitsBadges
  // AQU-2235: where it fits is the name bar's call now (`barRecord` below).
  // AQU-2585: left off, as on a timeline you cannot edit, for a role the take
  // menu refuses Re-record (the bar draws no greyed glyphs).
  const canRecordHere = editable && Boolean(onOpenRecording) && fitsBadges
    && takeMenu?.refusals?.reRecord == null

  // ── AQU-2235 (Sam, Oct 28, board 54): THE NAME BAR ─────────────────────────
  // "We go with medium. We go with the bar name from the take. Double clicking
  // to rename should work. Dragging to move should work." Like a Logic Pro
  // region header: a bar along the top in the track hue at 34%, holding — left
  // to right — the sparkle of an AI voice, the TAKE's name (a piece's, "Take 2
  // · 1 of 2"), and the voice when it is not the line's; at the right end the
  // approval check, and on hover the take's buttons in its place. Everything
  // that used to sit ON the waveform lives here now, so the waveform fills the
  // height under the bar and nothing covers it.
  //
  // The bar is part of the chip, so pressing it starts the chip's own move —
  // the same drag and retime the body has always had, in both timings — and
  // a double-click on the name opens the take menu's own Rename dialog.
  //
  // Under 30px of clip there is no room for one: the clip keeps today's
  // corner marks (the sparkle, the check), as Logic hides region names on
  // short tracks. Every corner control already needed 30px (`fitsBadges`), so
  // the bar takes over exactly where they stopped fitting.
  const barH = nameBarPx(chipH)
  const hasBar = barH > 0
  const isPiece = (chip.item.pieceCount ?? 1) > 1
  // A name somebody typed is user data, never translated; the app's own
  // "Take N" and the placeholder are.
  const takeName =
    takeDisplayName(isPiece ? takeBaseLabel(chipTake?.label) : chipTake?.label, t) ??
    (isDenoisedAudioId(chip.item.audioId) ? t("audio.takesStrip.cleanedLabel") : t("audio.takesStrip.takeFallback"))
  const barName = isPiece
    ? t("editor.timeline.takePieceName", {
        name: takeName,
        n: (chip.item.pieceIndex ?? 0) + 1,
        total: chip.item.pieceCount ?? 1,
      })
    : takeName
  const voiceName = takeVoice ? (takeVoice.takeVoiceName ?? t("editor.voice.removedVoice")) : null
  const validatedState = chipValidationState === "self" || chipValidationState === "full" ? chipValidationState : null
  // The check shows at any width, as the corner tick before the bar did: a
  // narrow take, or one drawn short where it collides, still says it is
  // validated. The name gives way to it.
  const barCheck = validatedState != null
  // What the bar holds gives way from the right as the clip narrows (board
  // 54): the voice, then the name. On hover the record button and the ⋯ take
  // the check's place, and the play button joins them, each only where the
  // name keeps room to be double-clicked beside them — budgeted from what is
  // actually in the bar (`fitNameBar`), not from widths tuned by eye. The ⋯
  // stays at ANY width — AQU-1758 (Sam, decision 4) gave a narrow take the
  // same ⋯ — so the menu is never only a right-click away. A passing state
  // glyph (loading, saving) gives way before any of them: the transport's
  // "loading" appears on the very click that starts a double-click.
  const lastingGlyph = leftGlyph === "missing" || leftGlyph === "syncFailed"
  const glyphFits = leftGlyph != null && fitsBadges && paintedPx >= 20
  const barFit = fitNameBar(paintedPx, {
    sparkle: chip.item.kind === "generated" && paintedPx >= 18,
    unknownLength: geom.usingFallback,
    lastingGlyph: glyphFits && lastingGlyph,
    passingGlyph: glyphFits && !lastingGlyph,
    check: barCheck,
    more: showMoreButton,
    record: canRecordHere,
    play: canPlayHere,
    voice: voiceName != null,
  })
  const showLeftGlyph = glyphFits && (lastingGlyph || barFit.passingGlyph)
  const barShowsName = barFit.name
  const barShowsVoice = barFit.voice
  const barPlay = barFit.play
  const barRecord = barFit.record
  const barMore = barFit.more
  const barHasHover = barPlay || barRecord || barMore
  // AQU-2585: not for a role the take menu refuses Rename; the double-click
  // is then the chip's own, the jump to the line.
  const renameFromBar =
    editable && !blade && takeMenu?.rename && takeMenu.refusals?.rename == null
      ? (e: React.MouseEvent) => {
          e.stopPropagation()
          // A piece is renamed on its own, from the name it is shown by
          // (decision 7) — the menu's call.
          takeMenu.rename?.(cell.id, chip.item.audioId, takeDisplayName(isPiece ? pieceNameIn(cell.attachments, chip.item.audioId) : chipTake?.label, t))
        }
      : undefined
  // The name's node, because a real double-click on it does NOT arrive there:
  // the press starts the chip's move drag, which captures the pointer on the
  // chip, so the browser delivers the click and the double-click to the chip
  // itself. The chip's own double-click asks whether it landed on the name.
  const nameRef = useRef<HTMLSpanElement | null>(null)
  const onName = (e: React.MouseEvent) => {
    const r = nameRef.current?.getBoundingClientRect()
    return r != null && r.width > 0 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
  }

  async function togglePreview() {
    if (previewRef.current) {
      previewRef.current.stop()
      previewRef.current = null
      setPreviewing(false)
      return
    }
    // A press while the clip is still arriving gives up waiting for it.
    if (primingRef.current) {
      primingRef.current.cancelled = true
      primingRef.current = null
      setPriming(false)
      return
    }
    if (!preview) return
    // ASK FIRST, AND SAY SO WHEN THE ANSWER IS NO (2026-08-28). This used to
    // play straight into whatever happened: a clip nobody has measured that is
    // over the byte ceiling is refused deep inside the decode path, so the
    // button made no sound and offered no reason. The device is already
    // resumed by the pointerdown handler, which runs inside the gesture, so
    // awaiting here costs nothing a browser cares about.
    const attempt = { cancelled: false }
    primingRef.current = attempt
    setPriming(true)
    let ready: Awaited<ReturnType<typeof preview.prime>>
    try {
      ready = await preview.prime()
    } finally {
      if (primingRef.current === attempt) {
        primingRef.current = null
        setPriming(false)
      }
    }
    if (attempt.cancelled) return
    if (ready !== "ready") {
      toast.add({
        type: "info",
        title: t(
          ready === "too-long"
            ? "workspace.targetAudioLane.previewTooLong"
            : ready === "too-large"
              ? "workspace.targetAudioLane.previewTooLarge"
              : "workspace.targetAudioLane.previewUnavailable",
        ),
        description:
          ready === "too-large"
            ? t("workspace.targetAudioLane.previewTooLargeDetail")
            : undefined,
      })
      return
    }
    // THE CLIP AS THE TIMELINE DRAWS IT — `takeTrims` gives every recorded take
    // a trim at birth, so this is the ordinary case rather than an edge one.
    const handle = preview.play(previewWindowForGeom(geom), {
      onEnded: () => {
        previewRef.current = null
        setPreviewing(false)
      },
    })
    // ONLY IF IT IS ACTUALLY SOUNDING. An engine with nowhere to play fires
    // `onEnded` SYNCHRONOUSLY and hands back a silent handle; storing that left
    // a dead one in the ref, and every press afterwards took the stop branch
    // above and did nothing at all — the button wedged itself.
    if (handle.isPlaying()) {
      previewRef.current = handle
      setPreviewing(true)
    }
  }
  const kindTitle = t(chip.item.kind === "take" ? "workspace.targetAudioLane.recordedTake" : "editor.audioValidation.generatedTake")
  // SUB-53: audio-first says how the two compare instead of warning. Longer is
  // normal here; shorter is equally unremarkable.
  const lengthNote =
    freeRules && !geom.usingFallback
      ? chip.ratio != null
        ? t("workspace.targetAudioLane.lengthVersusOriginal", {
            sec: format.number(span.end - span.start, ONE_DECIMAL),
            ratio: format.number(chip.ratio, ONE_DECIMAL),
          })
        : t("workspace.targetAudioLane.length", { sec: format.number(span.end - span.start, ONE_DECIMAL) })
      : null
  // Meeting note (2026-08-05): an overlap warns with the NUMBER, in red — how
  // much of this chip double-sounds — not just prose. Secondary notes keep
  // their SUB-48 wording. They are the take's details in its right-click menu.
  const tipLines: ReactNode[] = []
  if (overflow === "overlap") {
    if (tailTrespass) {
      tipLines.push(
        <div key="tail" className="text-red-600 dark:text-red-400">
          {tailOverlapSec != null && (
            <span
              data-testid={`tl-target-${testKey}-tip-overlap`}
              className="font-semibold tabular-nums"
            >
              −{format.duration(tailOverlapSec, "second", ONE_DECIMAL)}{" "}
            </span>
          )}
          <span className="opacity-90">{t("workspace.targetAudioLane.overlapsNext")}</span>
        </div>,
      )
    }
    if (headTrespass) {
      tipLines.push(
        <div key="head" className="text-red-600 dark:text-red-400">
          {headOverlapSec != null && (
            <span
              data-testid={`tl-target-${testKey}-tip-overlap-head`}
              className="font-semibold tabular-nums"
            >
              −{format.duration(headOverlapSec, "second", ONE_DECIMAL)}{" "}
            </span>
          )}
          <span className="opacity-90">{t("workspace.targetAudioLane.overlapsPrevious")}</span>
        </div>,
      )
    }
  } else if (overflow === "soft") {
    tipLines.push(<div key="soft">{t("workspace.targetAudioLane.runsPastSectionTooltip", { sec: format.number(overflowSec, ONE_DECIMAL) })}</div>)
  } else {
    tipLines.push(<div key="kind">{lengthNote ? `${kindTitle} · ${lengthNote}` : kindTitle}</div>)
  }
  // AQU-1758: the take was made in a voice the line no longer has.
  if (takeVoice) {
    tipLines.push(
      <div key="take-voice" data-testid={`tl-target-${testKey}-tip-take-voice`}>
        {takeVoice.takeVoiceName
          ? t("editor.voice.takeVoiceDiffers", { takeVoice: takeVoice.takeVoiceName, lineVoice: takeVoice.lineVoiceName })
          : t("editor.voice.takeVoiceRemoved", { lineVoice: takeVoice.lineVoiceName })}
      </div>,
    )
  }
  // Decision 2026-08-05: a definitively 404'd clip says so, in red.
  if (missing) tipLines.push(<div key="missing" className="font-semibold text-red-600 dark:text-red-400">{t("audio.error.clipMissing")}</div>)
  // SUB-48: never let a guessed width read as a measured one.
  if (geom.usingFallback) tipLines.push(<div key="fallback" className="text-muted-foreground">{t("audio.takesStrip.unknownLengthTooltip")}</div>)
  if (pendingSync) tipLines.push(<div key="saving" className="text-muted-foreground">{t("audio.takesStrip.pendingSyncTooltip")}</div>)
  // AQU-924: a take that never reached the server says so, in red — it used to
  // disappear from the lane entirely.
  if (syncFailed) tipLines.push(<div key="sync-failed" className="font-semibold text-red-600 dark:text-red-400">{t("audio.takesStrip.syncFailedTooltip")}</div>)
  // NOTE (2026-08-08): keyed on the CUTS, not on the painted state — hovering
  // is what opens this tooltip and hovering is also what restores full length,
  // so a line keyed on `truncated` could never actually be read.
  if (headCutSec != null || tailCutSec != null) {
    const drawnShortKey =
      headCutSec != null && tailCutSec != null
        ? "workspace.targetAudioLane.drawnShortNeighboringDubsStay"
        : headCutSec != null
          ? "workspace.targetAudioLane.drawnShortPreviousDubStays"
          : "workspace.targetAudioLane.drawnShortNextDubStays"
    tipLines.push(
      <div key="truncated" className="text-muted-foreground">{t(drawnShortKey)}</div>,
    )
  }
  // AQU-2260 (Sam, Oct 29, third pass): what a take is — its kind and length,
  // an overlap, a missing or unsaved clip, why it is drawn short — sits at the
  // top of its right-click menu as plain lines. Hover shows nothing: a click on
  // the chip moves the playhead, so it cannot open a note.
  const takeDetails = (
    <div
      data-testid={`tl-take-details-${testKey}`}
      className="flex flex-col gap-0.5 px-2 py-1.5 text-xs text-muted-foreground"
    >
      {tipLines}
    </div>
  )

  const chipButton = (
    <button
      type="button"
      ref={chipRef}
      data-testid={`tl-target-${testKey}`}
      // Space after clicking a chip belongs to the TRANSPORT (same opt-in as
      // the timeline cards); the corner record button inside stays native.
      data-spacebar-transport=""
      data-kind={chip.item.kind}
      data-overflow={overflow}
      // AQU-2503 (browser pass, Nov 10, 2a): which take, of which line, on a
      // hover. A take brought back without room sits under the next line's
      // box, and the next line's take, drawn red from where it ends, can be
      // too narrow for its name.
      {...(lineName ? { title: t("editor.timeline.takeOfLine", { take: barName, line: lineName }) } : {})}
      {...(geom.usingFallback ? { "data-unknown-length": "true" } : {})}
      {...(pendingSync ? { "data-pending-sync": "true" } : {})}
      {...(syncFailed ? { "data-sync-failed": "true" } : {})}
      {...(missing ? { "data-missing": "true" } : {})}
      {...(loading ? { "data-loading": "true" } : {})}
      // AQU-646 stage 6F: the flag the LANE lifts itself by, so the drag
      // readout above this chip is not painted over by a neighbouring row. Set
      // here rather than reported upward because the drag already lives in this
      // component and nothing else needs to know about it.
      {...(drag ? { "data-tl-drag": "" } : {})}
      {...(truncated
        ? { "data-truncated": truncatedHead && truncatedTail ? "both" : truncatedHead ? "start" : "end" }
        : {})}
      // The LOGICAL span, unaffected by any rest-state cut — verification
      // reads these, never the painted box.
      data-span-start={span.start.toFixed(3)}
      data-span-end={span.end.toFixed(3)}
      {...(chip.ratio != null ? { "data-ratio": chip.ratio.toFixed(2) } : {})}
      onClick={() => {
        // AQU-1767: a blade click cut the take; it is not also a seek.
        if (cutRef.current) {
          cutRef.current = false
          return
        }
        // AQU-1767 (Sam, 2026-10-14): a click selects the take and leaves the
        // playhead where it is, so S can split it there. Jumping to the line
        // is a double-click.
        onSelect(cell.id)
        if (!movedRef.current) onSelectTake?.(cell.id, chip.item.audioId)
        movedRef.current = false
      }}
      onDoubleClick={(e) => {
        // Not from the play or record button in a corner, and not a blade cut.
        if (blade || (e.target as Element).closest?.('[role="button"]')) return
        // AQU-2235: on the take's name, it renames (see `nameRef`).
        if (renameFromBar && onName(e)) {
          renameFromBar(e)
          return
        }
        onSeek?.(cell.id)
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={(e) => {
        // AQU-2235: a bar glyph with keyboard focus stays showing — hiding it
        // under the focus would drop the focus with it.
        if (!e.currentTarget.contains(document.activeElement)) setHovered(false)
        setBladeX(null)
      }}
      onPointerMove={(e) => {
        if (!blade) return
        const at = bladeAt(e.clientX)
        setBladeX(at?.ok ? at.x : null)
      }}
      {...(blade ? { "data-blade": "" } : {})}
      data-audio-id={chip.item.audioId}
      {...(chip.item.pieceCount ? { "data-piece": `${(chip.item.pieceIndex ?? 0) + 1}/${chip.item.pieceCount}` } : {})}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      // AQU-646 stage 2: A RIGHT-CLICK ON A CHIP OPENS NOTHING, DELIBERATELY.
      // `contextmenu` bubbles, and the lane behind this chip is now a
      // context-menu trigger for its TRACK — so without this, right-clicking a
      // take would offer to rename or delete the track it sits on, which is
      // not what the pointer is over. The track menu is for the track; the chip
      // has its own affordances on it already.
      //
      // The result really is nothing at all: the trigger's own document-level
      // listener suppresses the browser's native menu anywhere inside it, and
      // this stops the custom one. That is the intended outcome, not an
      // oversight — noted here because "nothing happened" is otherwise a
      // reasonable thing to file a bug about.
      //
      // AQU-1767 (Sam, 2026-10-14): unless the take has a menu of its own. The
      // menu's trigger owns `onContextMenu` then (one supplied alongside it
      // replaces it) and stops the event itself, so the track's menu still
      // never opens over a take.
      {...(hasMenu ? {} : {
        onContextMenu: (e: React.MouseEvent) => {
          e.preventDefault()
          e.stopPropagation()
        },
      })}
      onPointerDown={(e) => {
        if (e.button === 2 || e.ctrlKey) contextXRef.current = e.clientX
        beginDrag("move", e)
      }}
      style={{
        // AQU-646 stage 7: NO COLOUR HERE ANY MORE, and that is the headline.
        // The hue arrives as inherited CUSTOM PROPERTIES set once on the lane,
        // and the identity tint below is an ordinary class referencing them —
        // so the state layers beat it by sitting later in the same `cn()`,
        // exactly as they always did. Rev 2 had to put the fill in this style
        // object and gate it on `overflow === "none"`, because an inline style
        // beats every class; that gate is gone with the style.
        left: `${secToPx(paintedStart, pxPerSec) - originPx}px`,
        width: `${paintedPx}px`,
        // Same rule as every other chip, its own smaller cap (was rounded-md).
        // AQU-2235: 4px on a clip under 24px tall (board 51).
        borderRadius: `${chipRadiusPx(paintedPx, chipH < 24 ? 4 : 6)}px`,
        zIndex: (drag ? 2000 : selected || hovered ? 1000 : 0) + paintOrder,
        // AQU-2235: a muted track's takes, whole, bar and all, at the look's
        // own strength (WAVE_LOOK.muted, 50%).
        ...(muted ? { opacity: WAVE_LOOK.muted } : {}),
      }}
      className={cn(
        "group/chip absolute flex touch-none select-none items-center justify-center border",
        // Matt's QA (2026-08-21): the drag readout renders above the chip's
        // bounds, so overflow can't be hidden mid-drag — same trade the
        // timeline cards make; the glyphs inside are small enough to hold.
        drag ? "overflow-visible" : "overflow-hidden",
        // The row's live geometry, or 10-46-10 outside a timeline.
        TL_CHIP_BOX_CLASS,
        // AQU-646 stage 2: THE IDENTITY TINT, AND ITS POSITION IN THIS LIST IS
        // PART OF THE DESIGN. `cn` resolves last-wins per utility group, so
        // every state layer below — dashed fallback, amber soft-overflow,
        // full-body red at-fault, the selection ring — beats the track's
        // colour by sitting after it. Injecting the palette anywhere else, or
        // letting a palette entry introduce a group the warnings do not also
        // set, would let a colour quietly win over an alarm.
        TRACK_CHIP_CLASS,
        // 2026-08-27 (Sam): the preview PROGRESS FILL rides the identity slot
        // — played side at the chip's own rung, unplayed side at the hover
        // rung, split at `--tl-play-x`. Gated off the red at-fault body (a
        // warning still beats playback paint; amber needs no gate, it is
        // border-only) and off fallback chips (a guessed width has no honest
        // progress to draw).
        previewing && !geom.usingFallback && overflow !== "overlap" && TRACK_CHIP_PLAYING_CLASS,
        // An unmeasurable clip spans its section, so say so rather than
        // letting a placeholder width pass for the real thing.
        geom.usingFallback && "border-dashed",
        overflow === "soft" && "border-amber-500 ring-1 ring-amber-400/70",
        // 2026-08-06 (Sam): overlapping chips are ALWAYS a problem — the
        // whole body goes red, not just the border, so it can't be mistaken
        // for the informational src/tgt end difference.
        overflow === "overlap" &&
          "border-red-500 ring-1 ring-red-500/70 bg-red-100/80 text-red-800 dark:bg-red-950/70 dark:text-red-300",
        blade ? "cursor-crosshair" : canMove && "cursor-default",
        "hover:brightness-105",
        selected === "take" && "ring-2 ring-sky-500",
        selected === "line" && "ring-1 ring-sky-500/50",
      )}
    >
      {drag && (
        // Matt's QA (2026-08-21): a dub-take drag used to show NOTHING — the
        // tooltip is disabled mid-drag and there was no readout at all. Same
        // bubble as the timeline cards: a move reads the whole span (sliding
        // a clip keeps its length), a trim reads the edge being pulled.
        <DragTimeChip
          mode={drag.mode}
          startSec={span.start}
          endSec={span.end}
          deltaSec={drag.mode === "resize-r" ? span.end - geom.end : span.start - geom.start}
        />
      )}
      {blade && bladeX != null && (
        // AQU-1767: where the blade will cut — a dashed line under the pointer.
        <span
          aria-hidden
          data-testid={`tl-target-${testKey}-blade-line`}
          style={{ left: `${bladeX}px` }}
          className="pointer-events-none absolute inset-y-0 z-20 w-0 border-l-2 border-dashed border-amber-500"
        />
      )}
      {waveform && (
        // FIRST, so it paints under the handles, the kind icon, the badges and
        // the truncation chevrons — it is the chip's background, not content.
        // It reads `fill-current`, so it inherits whatever colour the body
        // classes above already resolved: emerald or violet by kind, red when
        // this chip is the one at fault in an overlap, and the dark-mode
        // variant of each. No colour logic here at all.
        <TargetChipWaveform
          peaks={waveform.peaks}
          level={waveScale}
          x0={waveform.x0}
          x1={waveform.x1}
          chipH={chipH}
          // AQU-2235: under the name bar, never behind it.
          {...(hasBar ? { topPx: barH, drawH: chipH - 2 - barH } : {})}
          playing={previewing && !geom.usingFallback && overflow !== "overlap"}
          fault={overflow === "overlap"}
        />
      )}
      {canResize && (
        <span
          aria-hidden
          data-testid={`tl-target-${testKey}-handle-l`}
          onPointerDown={(e) => beginDrag("resize-l", e)}
          // AQU-2235: below the name bar, which is the move handle.
          style={hasBar ? { top: barH } : undefined}
          className="absolute inset-y-0 left-0 flex w-[7px] cursor-col-resize items-center justify-center opacity-0 group-hover/chip:opacity-100 bg-background/70"
        >
          <span className="h-4 w-0.5 rounded bg-current" />
        </span>
      )}
      {/* AQU-646 stage 2: THE SPARKLE COMES BACK, ON GENERATED CHIPS ONLY.
          Stage 1b removed both kind glyphs because they sat dead centre, which
          is exactly where speech waveforms peak. It returns because the palette
          landed: a track's two tones are deliberately CLOSE in hue — near
          neighbours saying "same track" — and something has to carry the
          recorded/generated distinction that the tones no longer can. The two
          decisions are complementary, which is why this is not a revert.

          Left, not centre, so the waveform keeps its middle. Inset past the
          7px trim handle rather than sitting on it (Sam, 2026-08-22: "we'd just
          move the sparkles over to the right so that it doesn't collide with
          the left trim handle") — that handle is the control you reach for.

          It inherits `currentColor`, so it is the chip's own text colour in
          both themes and turns red with the body when this chip is the one at
          fault.

          It used to give way to the corner state glyph, which sat on the same
          pixels. AQU-2235 moved that glyph into the name bar, so on a clip too
          short for a bar there is nothing left for it to give way to.
          No recorded-take glyph either way: recorded is the default, generated
          is the exception worth marking. */}
      {/* i18n-exempt "generated" is a TargetAudioItem kind, not copy */}
      {/* AQU-2235: with a name bar the sparkle leads the bar instead. */}
      {chip.item.kind === "generated" && !hasBar && chipH >= MIN_CHIP_GRIP_H_PX && paintedPx >= 24 && (
        <span
          aria-hidden
          data-testid={`tl-target-${testKey}-generated`}
          // AQU-2235: only a clip too short for the bar lands here, and none of
          // the corner buttons or state glyphs fit one, so nothing contests it.
          className="pointer-events-none absolute left-2 top-1/2 z-10 -translate-y-1/2"
        >
          {/* THE SAME GLYPH THAT USED TO SIT DEAD CENTRE, byte for byte
              (Sam, 2026-08-24) — same lucide icon, same 3.5 size, same outline
              rendering inheriting `currentColor`. Only where it sits changed.
              A briefly-tried filled variant read as a blob at this size and is
              gone. */}
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
        </span>
      )}
      {/* AQU-2212: while the line is being generated or re-voiced, a clip too
          short for the name bar (which says it there) still says so, as every
          clip did before the bar (AQU-2235): bottom left, past the sparkle. */}
      {!hasBar && voicingAs && (
        <span
          role="status"
          data-testid={`tl-target-${testKey}-working`}
          className="pointer-events-none absolute bottom-1 left-6 z-10 flex max-w-[calc(100%-2rem)] min-w-0 items-center gap-1 rounded bg-background/70 px-1 text-[10px] leading-4 text-muted-foreground"
        >
          <Spinner className="size-3 shrink-0" />
          <span dir="auto" className="truncate">{t("editor.voice.workingAs", { voice: voicingAs })}</span>
        </span>
      )}
      {/* AQU-2235: THE NAME BAR (see `barH` above). Everything that used to
          sit on the waveform at this height is in here now: the corner state
          glyph, the sparkle, the take's name, the "?" of an unmeasured take,
          the take's voice (AQU-1758's label) — or, while the line is being
          generated or re-voiced, "Voicing as …" in its place (AQU-2212) — the
          check, and on hover the
          play and record buttons and the ⋯ (AQU-1758), as bare glyphs with no
          button drawn around them.

          The corner state glyph keeps its priority order — missing >
          sync-failed > loading > saving — at the bar's RIGHT end, before the
          check: never on the left, where it would push the name along the
          moment it appeared (the transport's "loading" appears on the very
          click that selects a take, and moved the name out from under the
          second click of a double-click — found in the browser).

          The hover glyphs keep BOTH their `stopPropagation` calls (see the
          note these buttons have always carried): without the pointerdown one
          a press would start the bar's move, without the click one the chip
          would also select. */}
      {hasBar && (
        <span
          data-testid={`tl-target-${testKey}-bar`}
          data-bar-h={barH}
          className={cn(
            "absolute inset-x-0 top-0 z-10 flex items-center gap-[5px] overflow-hidden px-[5px]",
            // A warning still beats the track's colour: the red body's bar is red.
            overflow === "overlap" ? "bg-red-500/20" : TRACK_BAR_CLASS,
          )}
          style={{ height: barH, fontSize: barH >= 14 ? 10 : 9, lineHeight: `${barH}px` }}
        >
          <span className="flex min-w-0 flex-1 items-center gap-[5px]">
            {/* i18n-exempt "generated" is a TargetAudioItem kind, not copy */}
            {barFit.sparkle && (
              // Still the only mark of an AI voice; it leads the bar.
              <span aria-hidden data-testid={`tl-target-${testKey}-generated`} className="flex flex-none">
                <Sparkles className={barH >= 14 ? "h-2.5 w-2.5" : "h-[9px] w-[9px]"} />
              </span>
            )}
            {barShowsName && (
              <span
                ref={nameRef}
                data-testid={`tl-target-${testKey}-name`}
                // The take's name, in its own direction (AQU-2340).
                dir="auto"
                className="min-w-0 truncate font-semibold"
                onDoubleClick={renameFromBar}
              >
                {barName}
              </span>
            )}
            {/* AQU-2664 (board 72): after the name, in the bar's own ink. */}
            {evened && (
              <span
                data-testid={`tl-target-${testKey}-evened`}
                role="img"
                aria-label={t("editor.evenOut.clipEvened")}
                title={t("editor.evenOut.clipEvened")}
                className="flex flex-none"
              >
                <EqualApproximately className={barH >= 14 ? "h-2.5 w-2.5" : "h-[9px] w-[9px]"} strokeWidth={2.6} aria-hidden />
              </span>
            )}
            {/* SUB-48: an unmeasurable clip says so instead of quietly
                borrowing the section's width and passing for a measured take. */}
            {geom.usingFallback && (
              <span
                aria-hidden
                data-testid={`tl-target-${testKey}-unknown-length`}
                className="flex-none font-semibold opacity-70"
              >
                ?
              </span>
            )}
            {/* AQU-2212: while the line is being generated or re-voiced, the
                bar says so where the take's voice goes ("Voicing as …", the
                Audio view card's status line), at any width the bar has. */}
            {voicingAs ? (
              <span
                role="status"
                data-testid={`tl-target-${testKey}-working`}
                className="flex min-w-0 items-center gap-1 font-medium opacity-[0.72]"
              >
                <Spinner className={barH >= 14 ? "h-2.5 w-2.5 shrink-0" : "h-[9px] w-[9px] shrink-0"} />
                <span dir="auto" className="truncate">{t("editor.voice.workingAs", { voice: voicingAs })}</span>
              </span>
            ) : null}
            {/* AQU-1758: the take's voice when it is not the line's, lighter;
                the sentence is in the take's right-click details (AQU-2260). */}
            {!voicingAs && barShowsVoice && (
              <span
                data-testid={`tl-target-${testKey}-take-voice`}
                // A voice's name, in its own direction (AQU-2340).
                dir="auto"
                className="min-w-0 truncate font-medium opacity-[0.72]"
              >
                {voiceName}
              </span>
            )}
          </span>
          {/* AQU-2260: no hover; the glyph is named for a screen reader, and
              what it means is in the take's right-click menu. */}
          {showLeftGlyph && (
            <span
              role="img"
              aria-label={
                leftGlyph === "missing"
                  ? t("audio.error.clipMissing")
                  : leftGlyph === "syncFailed"
                    ? t("audio.takesStrip.syncFailedTooltip")
                    : leftGlyph === "loading"
                      ? t("editor.timeline.takeLoading")
                      : t("editor.timeline.takeSaving")
              }
              data-testid={`tl-target-${testKey}-${leftGlyph}`}
              className="flex flex-none"
            >
              {leftGlyph === "missing" ? (
                <VolumeX className="h-2.5 w-2.5 text-red-600 dark:text-red-400" />
              ) : leftGlyph === "syncFailed" ? (
                <CloudAlert className="h-2.5 w-2.5 text-red-600 dark:text-red-400" />
              ) : leftGlyph === "loading" ? (
                <Spinner className="h-2.5 w-2.5" />
              ) : (
                <CloudUpload className="h-2.5 w-2.5 animate-pulse" />
              )}
            </span>
          )}
          {barHasHover && (
            <span
              data-testid={`tl-target-${testKey}-bar-hover`}
              // Out of sight at rest, never display:none: the glyphs sit after
              // the chip in the tab order, so Shift+Tab from the next take
              // must still reach them. Focus inside the chip counts as hover.
              className={cn(
                "flex h-full flex-none items-center gap-0.5",
                hovered
                  ? null
                  : "pointer-events-none absolute right-[5px] top-0 opacity-0 group-hover/chip:pointer-events-auto group-hover/chip:static group-hover/chip:opacity-100",
              )}
            >
              {barPlay && preview && (
                <AppTooltip content={priming ? t("common.loading") : previewing ? t("common.stop") : t("workspace.targetAudioLane.playClip")}>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={priming ? t("common.loading") : previewing ? t("common.stop") : t("workspace.targetAudioLane.playClip")}
                  aria-busy={priming || undefined}
                  data-testid={`tl-target-${testKey}-play`}
                  onPointerDown={(e) => { e.stopPropagation(); preview.prime() }}
                  onClick={(e) => { e.stopPropagation(); togglePreview() }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      e.stopPropagation()
                      togglePreview()
                    }
                  }}
                  className={BAR_GLYPH_CLASS}
                >
                  {priming
                    ? <Spinner className="h-2.5 w-2.5" />
                    : previewing ? <Square className="h-2 w-2 fill-current" /> : <Play className="h-2.5 w-2.5 fill-current" />}
                </span>
                </AppTooltip>
              )}
              {barRecord && onOpenRecording && (
                <AppTooltip content={t("workspace.targetAudioLane.recordAudio")}>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={t("workspace.targetAudioLane.recordAudio")}
                  data-testid={`tl-target-${testKey}-record`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelect(cell.id)
                    onOpenRecording(cell.id)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      e.stopPropagation()
                      onSelect(cell.id)
                      onOpenRecording(cell.id)
                    }
                  }}
                  className={BAR_GLYPH_CLASS}
                >
                  <Mic className="h-2.5 w-2.5" />
                </span>
                </AppTooltip>
              )}
              {barMore && (
                <AppTooltip content={t("editor.rail.moreActions")}>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={t("editor.rail.moreActions")}
                  aria-haspopup="menu"
                  data-testid={`tl-target-${testKey}-more`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={openMenuFromMore}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") openMenuFromMore(e)
                  }}
                  className={BAR_GLYPH_CLASS}
                >
                  <Ellipsis className="h-[11px] w-[11px]" />
                </span>
                </AppTooltip>
              )}
            </span>
          )}
          {barCheck && validatedState && (
            <AppTooltip
              content={validatedState === "full"
                ? t("workspace.targetAudioLane.takeValidated")
                : t("workspace.targetAudioLane.takeValidatedByYou")}
            >
            <span
              data-testid={`tl-target-${testKey}-validated`}
              aria-label={validatedState === "full"
                ? t("workspace.targetAudioLane.takeValidated")
                : t("workspace.targetAudioLane.takeValidatedByYou")}
              className={cn(
                // In the bar's own ink, as board 54 draws it: a green check
                // on the green track's bar read faintly. The colour comes
                // from the bar (TRACK_BAR_CLASS), so it is dark on every
                // palette colour and light on a dark custom one.
                "flex-none items-center",
                // The hover glyphs take its place.
                !barHasHover ? "inline-flex" : hovered ? "hidden" : "inline-flex group-hover/chip:hidden",
              )}
            >
              {validatedState === "full"
                ? <CheckCheck className="h-2.5 w-2.5" strokeWidth={3} />
                : <Check className="h-2.5 w-2.5" strokeWidth={3} />}
            </span>
            </AppTooltip>
          )}
        </span>
      )}
      {/* No bar (a clip under 30px): the approval is a thin strip along the
          top edge, solid once the take is approved and paler while only you
          have approved it, at any width. Nothing sits on the waveform: the
          old corner tick was a 14px circle that covered a short or narrow
          take and was cut off at its edge (Sam, Nov 2), and Logic shows a
          short region the same way, as a strip of colour. */}
      {!hasBar && validatedState && (
        <span
          role="img"
          data-testid={`tl-target-${testKey}-validated`}
          data-state={validatedState}
          title={validatedState === "full"
            ? t("workspace.targetAudioLane.takeValidated")
            : t("workspace.targetAudioLane.takeValidatedByYou")}
          aria-label={validatedState === "full"
            ? t("workspace.targetAudioLane.takeValidated")
            : t("workspace.targetAudioLane.takeValidatedByYou")}
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 z-10 h-[3px] rounded-t-[5px]",
            validatedState === "full" ? "bg-green-500" : "bg-green-500/45",
          )}
        />
      )}
      {/* The preview's mini-playhead (2026-08-27, Sam): white, non-interactive,
          exists only while this chip's own preview sounds. Left/opacity are
          written by the rAF effect above; it mounts hidden so no line flashes
          at x=0 during the decode. The faint dark halo is what keeps a white
          hairline visible over a light-theme chip wash. */}
      {previewing && (
        <span
          aria-hidden
          ref={playlineRef}
          data-testid={`tl-target-${testKey}-playline`}
          // AQU-2235: in the track's darkened hue, over the waveform only.
          className={chipPlaylineClass(chipH)}
          style={hasBar ? { top: barH } : undefined}
        />
      )}
      {/* SUB-48: the cut edge of a chip drawn short — the audio really does
          keep going past here, and the amber/red ring still tells you it
          collides. Hovering restores the full-length paint. */}
      {truncatedHead && (
        <span
          aria-hidden
          data-testid={`tl-target-${testKey}-overflow-head`}
          style={hasBar ? { top: barH } : undefined}
          className={cn(
            "absolute inset-y-0 left-0 flex w-[6px] items-center justify-center",
            overflow === "overlap"
              ? "bg-red-500/25 text-red-700 dark:text-red-300"
              : "bg-amber-400/25 text-amber-700 dark:text-amber-300",
          )}
        >
          <ChevronsLeft className="h-3 w-3" />
        </span>
      )}
      {truncatedTail && (
        <span
          aria-hidden
          data-testid={`tl-target-${testKey}-overflow`}
          style={hasBar ? { top: barH } : undefined}
          className={cn(
            "absolute inset-y-0 right-0 flex w-[6px] items-center justify-center",
            overflow === "overlap"
              ? "bg-red-500/25 text-red-700 dark:text-red-300"
              : "bg-amber-400/25 text-amber-700 dark:text-amber-300",
          )}
        >
          <ChevronsRight className="h-3 w-3" />
        </span>
      )}
      {canResize && (
        <span
          aria-hidden
          data-testid={`tl-target-${testKey}-handle-r`}
          onPointerDown={(e) => beginDrag("resize-r", e)}
          style={hasBar ? { top: barH } : undefined}
          className="absolute inset-y-0 right-0 flex w-[7px] cursor-col-resize items-center justify-center opacity-0 group-hover/chip:opacity-100 bg-background/70"
        >
          <span className="h-4 w-0.5 rounded bg-current" />
        </span>
      )}
    </button>
  )
  if (!hasMenu) {
    // Nothing to do with the take here, so its menu holds only what it is.
    return (
      <ContextMenu>
        <ContextMenuTrigger render={chipButton} />
        <ContextMenuContent className="w-56" data-testid={`tl-take-menu-${testKey}`}>
          {takeDetails}
        </ContextMenuContent>
      </ContextMenu>
    )
  }
  // AQU-1767 (Sam, 2026-10-14): a right-click on a take offers what can be
  // done with it, under what it is (AQU-2260). The trigger renders the chip
  // itself.
  const audioId = chip.item.audioId
  const vote = takeMenu?.vote && takeMenu.voteState ? takeMenu.voteState(cell.id, audioId) : null
  // AQU-2026: the per-line Change voice. On a cut take it converts the whole
  // take whichever piece was right-clicked. AQU-2499 (review, Nov 9): it names
  // this chip's take, so on an added track it is that track's take, not the
  // main track's.
  const changeVoice = takeMenu?.changeVoice && takeMenu.changeVoiceState
    ? takeMenu.changeVoiceState(cell.id, audioId)
    : null
  // The item's reason: a voice with no trained model, a take already in this
  // voice, or a conversion already running on this line (no extra words).
  const changeVoiceBlocked = changeVoice?.blocker ?? null
  // A person's take — a recording, not a generated voice or a re-voiced one —
  // is the only take a voice can be trained from.
  const isHumanTake = chipAtt != null && !chipAtt.voiceId && !isVoiceChangedAudioId(chip.item.audioId)
  // AQU-2585: a role the policy refuses the attach gets the role's reason,
  // ahead of the voice's, as the approval puts the role's reason first.
  const changeVoiceRoleRefusal = takeMenu?.refusals?.changeVoice ?? null
  const changeVoiceReason = changeVoiceRoleRefusal ?? (changeVoiceBlocked === "not-trained"
    ? t("editor.voice.changeVoiceCantRevoice", { name: changeVoice?.voiceName ?? "" })
    : changeVoiceBlocked === "up-to-date"
      ? t("editor.voice.changeVoiceUpToDate", { name: changeVoice?.voiceName ?? "" })
      : changeVoiceBlocked === "shared" // AQU-2499 (review, Nov 9)
        ? t("editor.voice.changeVoiceShared", { count: changeVoice?.sharedLines ?? 2 })
        : null)
  const canSplit = Boolean(onCutTarget) && editable
  // AQU-2585: what this person's role cannot do from here, and why.
  // The approval is also refused by the take's own rules (`vote.refusal`); the
  // role's reason, when there is one, comes first.
  const voteRefusal = takeMenu?.refusals?.vote ?? (vote && !vote.canVote ? vote.refusal : undefined)
  const refused: TakeMenuRefusals = { ...(takeMenu?.refusals ?? {}), ...(voteRefusal != null ? { vote: voteRefusal } : {}) }
  // A refused item keeps its own name, greyed out, and says why behind a
  // click (i), the ⋯ menu's rule (AQU-2260): the reason is the item's
  // accessible description and its label stays its name. An item that runs
  // draws exactly as before.
  const reasonId = (item: keyof TakeMenuRefusals) => `${reasonIdBase}-${item}-reason`
  const refusedAria = (item: keyof TakeMenuRefusals, label: string) =>
    refused[item] == null ? {} : { "aria-describedby": reasonId(item), "aria-label": label }
  const itemBody = (item: keyof TakeMenuRefusals, testId: string, icon: ReactNode, label: string) => {
    const reason = refused[item]
    return reason == null
      ? <>{icon}{label}</>
      : <MenuItemBody icon={icon} label={label} texts={[reason]} textId={reasonId(item)} testId={testId} />
  }
  const splitLabel = t(menuFromMore ? "editor.timeline.takeMenuSplitAtPlayhead" : "editor.timeline.takeMenuSplit")
  const voteLabel = vote
    // A piece is approved on its own (decision 7).
    // AQU-2733: only your automatic vote so far — the item makes it yours.
    ? t(vote.voted ? "editor.timeline.takeMenuUnapprove" : vote.auto ? "editor.timeline.takeMenuApproveAuto" : isPiece ? "editor.timeline.takeMenuApprovePiece" : "editor.timeline.takeMenuApprove")
    : ""
  const renameLabel = t("editor.timeline.takeMenuRename")
  const deleteLabel = t(isPiece ? "editor.timeline.takeMenuDeletePiece" : "editor.timeline.takeMenuDeleteTake")
  const reRecordLabel = t("editor.timeline.takeMenuReRecord")
  const changeVoiceLabel = t("editor.voice.changeVoice")
  const changeVoiceReasonId = `${reasonIdBase}-changeVoice-reason`
  const regenerateLabel = t("editor.timeline.takeMenuRegenerate")
  return (
    <>
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) return
        setMenuLineVoice(takeMenu?.applyLineVoice ? takeMenu.lineVoice?.(cell.id) ?? null : null)
        const fromMore = moreOpenRef.current
        moreOpenRef.current = null
        setMenuFromMore(fromMore != null)
        if (fromMore) {
          contextXRef.current = null
          setMenuSplitAtMs(fromMore.atMs)
          return
        }
        const x = contextXRef.current
        contextXRef.current = null
        const at = x == null ? null : bladeAt(x)
        setMenuSplitAtMs(at?.ok ? at.atMs : null)
      }}
    >
      <ContextMenuTrigger render={chipButton} />
      <ContextMenuContent className="w-56" data-testid={`tl-take-menu-${testKey}`}>
        {takeDetails}
        <ContextMenuSeparator />
        {/* AQU-2327 (Q1): the Station, first — editing the take you are on. */}
        {takeMenu?.editInStation && (
          <>
            <ContextMenuItem data-testid="tl-take-menu-station" onClick={() => takeMenu.editInStation?.(cell.id, audioId)}>
              <AudioWaveform className="h-3.5 w-3.5" />
              {t("editor.station.editIn")}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        {/* AQU-2212: the line's voice and this take part ways — the one click
            that brings them back together, first (the Audio view's card put
            it beside the voice field). */}
        {menuLineVoice && takeMenu?.applyLineVoice && (
          <>
            <ContextMenuItem data-testid="tl-take-menu-apply-voice" onClick={() => takeMenu.applyLineVoice?.(cell.id)}>
              {menuLineVoice.action === "change" ? <AudioLines className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
              {menuLineVoice.action === "change"
                ? t("editor.voice.changeTo", { voice: menuLineVoice.voiceName })
                : t("editor.voice.generateWith", { voice: menuLineVoice.voiceName })}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        {canSplit && (
          <ContextMenuItem
            data-testid="tl-take-menu-split"
            disabled={menuSplitAtMs == null || refused.split != null}
            onClick={() => { if (menuSplitAtMs != null && refused.split == null) onCutTarget?.(cell.id, audioId, menuSplitAtMs) }}
            {...refusedAria("split", splitLabel)}
          >
            {/* No "S" hint: S splits the selected take at the PLAYHEAD; this
                splits where you right-clicked (Sam, 2026-10-14). Opened from
                the take's ⋯ there is no click point, so it splits at the
                playhead (AQU-1758). */}
            {itemBody("split", "tl-take-menu-split", <Scissors className="h-3.5 w-3.5" />, splitLabel)}
          </ContextMenuItem>
        )}
        {takeMenu?.reRecord && (
          <ContextMenuItem
            data-testid="tl-take-menu-rerecord"
            disabled={refused.reRecord != null}
            onClick={() => { if (refused.reRecord == null) takeMenu.reRecord?.(cell.id) }}
            {...refusedAria("reRecord", reRecordLabel)}
          >
            {itemBody("reRecord", "tl-take-menu-rerecord", <Mic className="h-3.5 w-3.5" />, reRecordLabel)}
          </ContextMenuItem>
        )}
        {takeMenu?.regenerate && (
          <ContextMenuItem
            data-testid="tl-take-menu-regenerate"
            disabled={refused.regenerate != null}
            onClick={() => { if (refused.regenerate == null) takeMenu.regenerate?.(cell.id) }}
            {...refusedAria("regenerate", regenerateLabel)}
          >
            {itemBody("regenerate", "tl-take-menu-regenerate", <Sparkles className="h-3.5 w-3.5" />, regenerateLabel)}
          </ContextMenuItem>
        )}
        {/* AQU-2026: Change voice for THIS line, beside Regenerate. The Audio
            tab keeps it on the voice card, and a time-ordered file has no voice
            cards (the lens is the timeline), so this menu is the only place a
            dubbing team can re-voice one line instead of the whole file.

            AQU-2585 (browser pass, Nov 27): a blocked item keeps its name,
            greyed, with the reason behind a click (i), as every refused item
            here does; the reason used to be its label. A conversion already
            running (`busy`) has no words, so no (i). */}
        {changeVoice && takeMenu?.changeVoice && (
          <ContextMenuItem
            data-testid="tl-take-menu-change-voice"
            disabled={changeVoiceBlocked != null || changeVoiceRoleRefusal != null}
            onClick={() => { if (changeVoiceBlocked == null && changeVoiceRoleRefusal == null) takeMenu.changeVoice?.(cell.id, audioId) }}
            {...(changeVoiceReason != null ? { "aria-describedby": changeVoiceReasonId, "aria-label": changeVoiceLabel } : {})}
          >
            {changeVoiceReason == null
              ? <><AudioLines className="h-3.5 w-3.5" />{changeVoiceLabel}</>
              : (
                <MenuItemBody
                  icon={<AudioLines className="h-3.5 w-3.5" />}
                  label={changeVoiceLabel}
                  texts={[changeVoiceReason]}
                  textId={changeVoiceReasonId}
                  testId="tl-take-menu-change-voice"
                />
              )}
          </ContextMenuItem>
        )}
        {/* AQU-1758 put "Make a character from this voice" here; AQU-2291
            made cloning mean training: a person's take opens New voice on the
            Train voice tab with this take as the first recording. */}
        {takeMenu?.trainFromTake && isHumanTake && (
          <ContextMenuItem
            data-testid="tl-take-menu-train-voice"
            onClick={() => takeMenu.trainFromTake?.(cell.id, audioId)}
          >
            <GraduationCap className="h-3.5 w-3.5" />
            {t("editor.voice.trainFromTake")}
          </ContextMenuItem>
        )}
        {vote && (vote.canVote || refused.vote != null) && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              data-testid="tl-take-menu-vote"
              disabled={refused.vote != null}
              onClick={() => { if (refused.vote == null) takeMenu?.vote?.(cell.id, audioId, !vote.voted) }}
              {...refusedAria("vote", voteLabel)}
            >
              {itemBody("vote", "tl-take-menu-vote", vote.voted ? <X className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />, voteLabel)}
            </ContextMenuItem>
          </>
        )}
        {(takeMenu?.rename || takeMenu?.remove) && <ContextMenuSeparator />}
        {takeMenu?.rename && (
          <ContextMenuItem
            data-testid="tl-take-menu-rename"
            disabled={refused.rename != null}
            // A piece is renamed on its own, from the name it is shown by
            // (decision 7).
            onClick={() => {
              if (refused.rename == null) takeMenu.rename?.(cell.id, audioId, takeDisplayName(isPiece ? pieceNameIn(cell.attachments, audioId) : chipTake?.label, t))
            }}
            {...refusedAria("rename", renameLabel)}
          >
            {itemBody("rename", "tl-take-menu-rename", <Pencil className="h-3.5 w-3.5" />, renameLabel)}
          </ContextMenuItem>
        )}
        {takeMenu?.remove && (
          <ContextMenuItem
            variant="destructive"
            data-testid="tl-take-menu-delete"
            disabled={refused.remove != null}
            onClick={() => { if (refused.remove == null) takeMenu.remove?.(cell.id, audioId) }}
            {...refusedAria("remove", deleteLabel)}
          >
            {itemBody("remove", "tl-take-menu-delete", <Trash2 className="h-3.5 w-3.5" />, deleteLabel)}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
    </>
  )
}

/** AQU-2663: whether focus on `el` is keyboard focus (`:focus-visible`).
 *  An engine without the selector throws; treat its focus as keyboard. */
function isFocusVisible(el: Element): boolean {
  try {
    return el.matches(":focus-visible")
  } catch {
    return true
  }
}

/** A take is never drawn narrower than this, however short its audio. The
 *  empty-line fit measures takes at this width too (AQU-2663). */
const CHIP_MIN_PAINTED_PX = 10

/** AQU-2663: a hovered empty line's z — over every clip but a dragged one. */
const SLOT_LIFT_Z = 1999

export function TargetAudioLane({
  items,
  layout,
  getOtherLayout,
  pxPerSec,
  viewStartSec,
  viewEndSec,
  selectedId,
  selectedTakeCellId = null,
  loadingCellId,
  missingTakeKeys,
  editable,
  masterHonorsTrims,
  snapEnabled,
  onSelect,
  onSelectTake,
  onSeek,
  onRetimeTarget,
  onMoveTakeRooms,
  onTrimTarget,
  bladeActive = false,
  onCutTarget,
  takeMenu,
  takeVoiceFor,
  getPlayheadSec,
  onOpenRecording,
  validationRequirementAudio,
  emptyCells,
  onPickGhost,
  pickedGhostIds,
  makingSpeechCellIds,
  lineMarkers: showLineMarkers = true,
  hiddenMarkers,
  emptySpans,
  onAddLineAndRecord,
  projectId,
  fileId,
  session,
  peaksByAudioId,
  previewFactory,
  color,
  laneTestId = "tl-target-lane",
  muted = false,
}: TargetAudioLaneProps) {
  const t = useT()
  const { lineNumberFor } = useEditorActions()
  const originPx = useTimelineOriginPx()
  const audioFirst = layout?.mode === "audioFirst"
  // Resolve every chip first — overflow needs the NEXT chip's start, and
  // snapping needs neighbors' effective edges.
  const chips: ChipGeometry[] = []
  for (const item of items) {
    const att = item.cell.attachments?.[item.audioId]
    const geom = layout ? layout.targetGeom(item.cell, att, item.audioId) : targetChipGeom(item.cell, att)
    const { startTime, endTime } = item.cell
    // AQU-2204: following its recordings, a line with NO times of its own (a
    // verse in a book with no times) still has its slot in the programme, so
    // its take is drawn there; only the source's clock needs the cell's times.
    const section = layout?.chipSection(item.cell, att, item.audioId)
      ?? (typeof startTime === "number" && typeof endTime === "number" ? { start: startTime, end: endTime } : null)
    if (!geom || !section) continue
    const slot = layout?.programme?.byCellId.get(item.cell.id) ?? null
    chips.push({
      item,
      geom,
      section,
      slot,
      // No honest length to trim on fallback chips; in DUBBING a take-only
      // section plays via the MASTER (which ignores dub trims), so a handle
      // there would lie. Audio-first plays the dub as its own clip, trims and
      // all, so only the unknown-length case disqualifies it.
      //
      // 2026-08-14: …and when the PICTURE is the master, that "take-only"
      // reasoning inverts, exactly as planTargetOverlay's masterIsExternal
      // gate already spells out. Every cue is a section of the film whether or
      // not it has a source clip of its own, and takes on a VTT-timed file
      // hang on TEXT cells, which never have one — so this gate was switching
      // the handles off across the whole video-first workflow. The external
      // dub driver fires those takes through the overlay pool, which honours
      // trimStart AND trimEnd, so a handle there tells the truth.
      //
      // 2026-08-27 (stage 6B): AND THE SAME IS TRUE OF THE VIRTUAL CLOCK, which
      // is what `masterHonorsTrims` now carries. Stage 3h gave a file with
      // timings and no media its own transport, driving the very same overlay
      // pool — but this gate was never told, so on a film-less file every
      // clause here was false and the derived row withheld its handles
      // completely. That is the whole of Sam's "trimming just doesn't work".
      //
      // The remaining false case is honest: the queue playing an imported
      // source recording sounds a take-only section through a master that
      // ignores dub trims, so a handle would move nothing.
      resizable:
        !geom.usingFallback &&
        (audioFirst || masterHonorsTrims || sourceClipAudioForCell(item.cell) != null),
      // AQU-2252: a take on another track has its own length, so its line's
      // ratio (the main take's) is not its.
      ratio:
        slot && layout?.takeRole(item.cell, item.audioId) === "main" && slot.targetLenSec > 0 && slot.sourceLenSec > 0
          ? slot.targetLenSec / slot.sourceLenSec
          : null,
      layer: layout?.takeRole(item.cell, item.audioId) === "layer",
    })
  }

  // AQU-1767: in TIME order, not line order. A line's pieces come in clip order,
  // but a piece moved past the next line's chip must still meet its real
  // neighbours — the overlap, trespass and snap rules below all read the array
  // as the left-to-right row. Stable, and a no-op for takes never cut: the move
  // clamp already keeps a chip from passing its neighbour's start.
  chips.sort((a, b) => a.geom.start - b.geom.start)

  // AQU-646: peaks for the chips actually on screen AND actually drawable.
  //
  // Both filters matter. Visibility keeps a 70-minute episode from decoding
  // eight hundred takes to paint the dozen you can see; the duration check
  // keeps us from fetching a clip whose bins could never be mapped to seconds
  // anyway. Built here rather than in the editor because this loop is the only
  // place that has already resolved geometry.
  const peakTargets: PeaksTarget[] = []
  for (const chip of chips) {
    if (chip.geom.durationSec == null) continue
    if (!isVisible(chip.geom.start, chip.geom.end, viewStartSec, viewEndSec)) continue
    const url = chip.item.cell.attachments?.[chip.item.audioId]?.url
    if (!url) continue
    peakTargets.push({
      attachmentKey: chip.item.audioId,
      url,
      // The take's OWN file: a take on an audio cue lives in the hidden
      // sibling, and its bytes are stored under that file's path.
      fileId: chip.item.cell.fileId,
    })
  }
  const loadedPeaks = useTargetChipPeaks({
    targets: peakTargets,
    projectId: projectId ?? null,
    fileId: fileId ?? null,
    session: session ?? null,
    bins: WAVEFORM_BINS,
  })
  const peaksFor = peaksByAudioId ?? loadedPeaks

  // AQU-646 stage 5: the chip's play button, bound to the engine. No mute is
  // threaded through — the button sounds through one by ruling, and the trim
  // grains that DID respect the mute were removed on 2026-08-28.
  const boundPreview = useChipPreview({ projectId: projectId ?? null, session: session ?? null })
  const makePreview = previewFactory ?? boundPreview

  // AQU-1767: by TAKE, not by line — a piece snaps to its sibling's edges, which
  // is how two pieces are laid back end to end.
  const candidatesFor = (audioId: string, section: { start: number; end: number }): number[] => {
    if (!snapEnabled) return []
    const out: number[] = [section.start, section.end]
    for (const c of chips) {
      if (c.item.audioId === audioId) continue
      out.push(c.geom.start, c.geom.end)
    }
    return out
  }

  // Which record slot the pointer is on — ONE for both kinds, so an
  // add-and-record slot and an empty-section slot can never both be lit. Keys
  // are prefixed because a span start and a cell id share no namespace.
  const {
    hotKey,
    menuKey: slotMenuKey,
    setMenuOpen: setSlotMenuOpen,
    focusKey: focusSlotKey,
    setFocusKey: setFocusSlotKey,
    slotHoverProps,
  } = useHotSlot(viewStartSec, pxPerSec)
  // AQU-2663: KEYBOARD focus (`focusSlotKey`) and an open menu
  // (`slotMenuKey`) count as hover for an empty line — that line unfolds and
  // is lifted like the one under the pointer. All three live in useHotSlot,
  // so a scroll or zoom forgets them together.
  // The mic is a circle in a slot with no overflow-hidden, so at a fixed size it
  // draws over the lanes above and below on a short row. Stage 3 hid it there;
  // it shrinks with the ROW HEIGHT instead, because a compact timeline is
  // exactly when you can see every un-dubbed stretch at once and want to record
  // into one. On an EMPTY LINE, width decides what is shown (AQU-2663,
  // `emptySlotFit`): it never overhangs onto the neighbouring clips.
  const { chipH } = useRowMetrics()

  // SUB-51: a record button hiding in the empty space under each dub-free
  // section. Rendered BEFORE the chips and with no z-index, so a real chip —
  // including an overlong neighbour painting across — always wins the pointer.
  //
  // AQU-2432 (Sam, Nov 9, rule 8): a line whose room was closed too narrow to
  // draw — down to none — is drawn as a marker at the seam instead, so it is
  // always possible to see that a line sits there (lib/timeline/line-markers).
  // It shows to everyone, whether or not they can record.
  // AQU-2503: each line's place, for a line the Text table has no number for
  // (`lineNumberFor`), as its marker names it: in the laid-out run, else in
  // the order its takes come.
  const linePositions = new Map<string, number>()
  for (const id of layout?.programme ? layout.programme.slots.map((slot) => slot.cellId) : items.map((item) => item.cell.id)) {
    if (!linePositions.has(id)) linePositions.set(id, linePositions.size + 1)
  }
  const lineMarkers = emptyLineMarkers({
    cells: showLineMarkers ? (emptyCells ?? []) : [],
    programme: layout?.programme,
    pxPerSec,
    viewStartSec,
    viewEndSec,
  })
  const markedCellIds = new Set(lineMarkers.map((m) => m.cell.id))
  //
  // AQU-2585: the hover record button is left off, like the take bar's mic,
  // for a role the take menu refuses Re-record: its take could not be saved.
  const canRecordHere = Boolean(onOpenRecording) && takeMenu?.refusals?.reRecord == null
  const emptySlots =
    editable && (canRecordHere || onPickGhost)
      ? (emptyCells ?? []).flatMap((cell) => {
          // Its marker stands for it: selecting it there is how it is recorded.
          if (markedCellIds.has(cell.id)) return []
          // SUB-53: an un-dubbed verse's slot is just its original's length,
          // so the button sits over exactly where the dub will land.
          const span = layout?.spanFor(cell, "source") ?? null
          const start = span?.start ?? cell.startTime
          const end = span?.end ?? cell.endTime
          if (typeof start !== "number" || typeof end !== "number") return []
          if (!isVisible(start, end, viewStartSec, viewEndSec)) return []
          const widthPx = secToPx(end - start, pxPerSec)
          if (widthPx < MIN_SLOT_PX) return []
          return [{ cell, leftPx: secToPx(start, pxPerSec), widthPx }]
        })
      : []
  // AQU-2663: the clips on this track, so a revealed button on a very narrow
  // line keeps off them. Their full audible span, but never narrower than a
  // clip is drawn (CHIP_MIN_PAINTED_PX); a clip drawn cut short at rest only
  // frees more room than this.
  const clipSpansPx = emptySlots.length
    ? chips.map((c) => {
        const startPx = secToPx(c.geom.start, pxPerSec)
        return { startPx, endPx: Math.max(secToPx(c.geom.end, pxPerSec), startPx + CHIP_MIN_PAINTED_PX) }
      })
    : []

  // AQU-2432: for each chip, the chip before it on this track that reaches
  // furthest — a long take can run on past the short one after it, over the
  // next (following the recordings, three at once).
  const reachBefore: ({ start: number; end: number; usingFallback: boolean } | null)[] = []
  {
    let reach: { start: number; end: number; usingFallback: boolean } | null = null
    for (const c of chips) {
      reachBefore.push(reach)
      if (!reach || c.geom.end > reach.end) reach = { start: c.geom.start, end: c.geom.end, usingFallback: c.geom.usingFallback }
    }
  }

  // 2026-08-08: every chip's fault flags, resolved once. A chip needs its
  // NEIGHBOUR's flag as well as its own: when both trespass on each other,
  // neither's edge is a valid place to stop, so they meet at a shared point
  // between them instead of at each other's (invalid) edges.
  const trespass = chips.map((c, i) =>
    chipTrespass(
      { start: c.geom.start, end: c.geom.end },
      c.section,
      i > 0 ? { start: chips[i - 1].geom.start, end: chips[i - 1].geom.end } : null,
      chips[i + 1]?.geom.start ?? null,
    ),
  )
  // 2026-08-27: THAT shared point, resolved here because a chip cannot compute
  // it alone — it needs its neighbour's SECTION border, which the chips are
  // never handed. `meetAfter[i]` sits between chip i and chip i+1, and exists
  // only when the pair is mutually at fault; chip i reads it as `nextMeetSec`,
  // chip i+1 as `prevMeetSec`, so the two rest-cuts land on the same second
  // and the pair meets »|« even across a gap between their sections.
  const meetAfter = chips.map((c, i) => {
    const next = chips[i + 1]
    if (!next || !trespass[i].tail || !trespass[i + 1].head) return null
    return dualFaultMeetSec(
      { chipStartSec: c.geom.start, chipEndSec: c.geom.end, sectionEndSec: c.section.end },
      { chipStartSec: next.geom.start, chipEndSec: next.geom.end, sectionStartSec: next.section.start },
    )
  })

  return (
    // `isolate`: chip z-indexes stack within the lane — never over the playhead.
    //
    // AQU-646 stage 6F: …EXCEPT WHILE A CHIP IS BEING DRAGGED, when the whole
    // lane is lifted instead. `isolate` collapses this subtree into one unit at
    // the z-auto tier, which is what keeps the chips under the playhead — but
    // it also caps the drag readout, which hangs above the chip's own top edge
    // and belongs above everything. The rows that occlude it are the ones that
    // do NOT isolate: TimelineLane and SourceRegionLane let their cards'
    // `z-10`/`z-20` and their cue-link overlays escape into the shared context,
    // and positive z beats the z-auto tier no matter the DOM order. So a
    // source region one row up painted over the readout of the take being
    // trimmed beneath it (Sam, 2026-08-27).
    //
    // The lift is driven by the chip's own `data-tl-drag`, through `:has()`, so
    // no drag state has to be hoisted into the lane or the editor to make the
    // paint order right. At rest nothing changes at all, which is what keeps
    // the playhead over the chips everywhere except mid-gesture — where the
    // thing under the pointer is what you need to see.
    <SlotTooltipScope>
    <div
      data-testid={laneTestId}
      // AQU-646 stage 7: THE HUE IS SET ONCE, HERE, and inherited by everything
      // inside. Custom properties inherit and set no colour property of their
      // own, so this is both the cheapest way to reach every chip (no prop
      // threading) and the reason the identity tint can stay an ordinary class
      // that the warning states still beat.
      //
      // THE LANE ITSELF PAINTS NOTHING (Sam, 2026-08-27). It briefly wore an
      // 18% wash, from the spec's "lane background behind the grid" — but that
      // value went to the generated-voice chip instead, and a tinted lane
      // competed with the very clips sitting on it.
      style={trackHueVars(color)}
      className={`isolate relative ${TL_ROW_H_CLASS} border-b border-border has-[[data-tl-drag]]:z-40`}
    >
      {(emptySpans ?? []).map((span) => {
        const leftPx = secToPx(span.startSec, pxPerSec)
        const widthPx = secToPx(span.endSec - span.startSec, pxPerSec)
        // Same floor as a section's own slot.
        if (!editable || !onAddLineAndRecord || widthPx < MIN_SLOT_PX) return null
        if (!isVisible(span.startSec, span.endSec, viewStartSec, viewEndSec)) return null
        return (
          <div
            key={`addrec-${span.startSec}`}
            data-testid={`tl-target-add-${span.startSec}`}
            style={{ left: `${leftPx - originPx}px`, width: `${widthPx}px` }}
            className={`absolute ${TL_CHIP_BOX_CLASS} flex items-center justify-center`}
            {...slotHoverProps(`add-${span.startSec}`)}
          >
            {(() => {
              const buttonPx = slotButtonPx(chipH)
              const iconPx = slotIconPx(buttonPx)
              return (
              <TimelineSlotButton
                testId={`tl-target-add-${span.startSec}-record`}
                label={t("editor.timeline.recordOverStretch")}
                hot={hotKey === `add-${span.startSec}`}
                sizePx={buttonPx}
                onClick={() => onAddLineAndRecord(span.startSec, span.endSec)}
              >
                <Mic style={{ width: `${iconPx}px`, height: `${iconPx}px` }} />
              </TimelineSlotButton>
              )
            })()}
          </div>
        )
      })}
      {/* Deliberate silence — a pause someone left before a take, or between
          two pieces of one — is drawn as nothing at all: plain timeline, no
          band, no words (Sam, Oct 28: "It's silence… we could just leave it
          empty"). It still counts in the line's length and plays as silence;
          the take simply starts where the pause ends. */}
      {emptySlots.map(({ cell, leftPx, widthPx }) => (
        <div
          key={`empty-${cell.id}`}
          data-testid={`tl-target-empty-${cell.id}`}
          style={{
            left: `${leftPx - originPx}px`,
            width: `${widthPx}px`,
            // AQU-2663 (review S4): while the pointer is on this line, lift it
            // over the clips — whose inline z runs to paintOrder, +1000 when
            // selected or hovered — so a narrow line's overhanging pair stays
            // reachable. Under a dragged clip's 2000. At rest (picked or not)
            // nothing is lifted: real clips keep the pointer.
            ...([hotKey, focusSlotKey, slotMenuKey].includes(`empty-${cell.id}`) ? { zIndex: SLOT_LIFT_Z } : {}),
          }}
          className={`absolute ${TL_CHIP_BOX_CLASS} flex items-center justify-center`}
          {...slotHoverProps(`empty-${cell.id}`)}
          onFocus={(e) => {
            // KEYBOARD focus only: a mouse click leaves focus on the clicked
            // button, and that must not keep the pair lit once the pointer
            // leaves. The browser's own :focus-visible tells the two apart.
            if (!isFocusVisible(e.target)) return
            setFocusSlotKey(`empty-${cell.id}`)
          }}
          onBlur={(e) => {
            // Focus moving between this line's own buttons keeps it open.
            if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
            const key = `empty-${cell.id}`
            setFocusSlotKey((cur) => (cur === key ? null : cur))
          }}
        >
          {/* AQU-2663 (Sam, Nov 19): Make speech is the record button's
              SIBLING — the same slot button, size and hot slot, side by side
              in one row, centred. What the line offers fits INSIDE it
              (`emptySlotFit`): too narrow for the pair, ONE button with a
              menu; too narrow for that, nothing at rest and the button
              revealed on hover or focus over empty space only. */}
          {(() => {
            const key = `empty-${cell.id}`
            const rowButtonPx = slotButtonPx(chipH)
            // AQU-2585: nor Make speech for a role refused Regenerate (the
            // same write: it saves a take), whose every run would be refused.
            const offersSpeech = Boolean(onPickGhost) && takeMenu?.refusals?.regenerate == null
              && Boolean(cell.translated?.trim() || cell.original?.trim())
            // AQU-2585: no record button for a role the take menu refuses
            // Re-record (`canRecordHere`): its take could not be saved.
            const offersRecord = canRecordHere
            // A line with no words, for a role that may not record: nothing
            // to offer, so no button (the single button below would be ✨).
            if (!offersRecord && !offersSpeech) return null
            const busy = offersSpeech && makingSpeechCellIds?.has(cell.id) === true
            const picked = offersSpeech && pickedGhostIds?.has(cell.id) === true
            const menuOpen = slotMenuKey === key
            // Keyboard focus on the line, or its open menu, counts as the
            // pointer being on it.
            const pointerHere = hotKey === key || focusSlotKey === key || menuOpen
            const fit = emptySlotFit({
              lineLeftPx: leftPx,
              lineWidthPx: widthPx,
              buttonPx: rowButtonPx,
              actions: offersRecord && offersSpeech ? 2 : 1,
              neighbours: clipSpansPx,
            })
            const buttonPx = fit.sizePx
            const iconPx = slotIconPx(buttonPx)
            const iconStyle = { width: `${iconPx}px`, height: `${iconPx}px` }
            const speechGlyph = busy ? <Spinner style={iconStyle} /> : <Sparkles style={iconStyle} aria-hidden />
            const record = () => {
              onSelect(cell.id)
              onOpenRecording?.(cell.id)
            }
            const pickSpeech = (additive: boolean) => {
              if (!additive) onSelect(cell.id)
              onPickGhost?.(cell.id, { additive })
            }

            if (fit.kind === "pair") {
              // A line picked for Make speech, or being made, keeps its ✨
              // showing with the pointer elsewhere — ALONE, centred on the
              // line. The mic is folded (0×0, out of flow, still
              // Tab-reachable) until the pointer or focus is on the line;
              // then the pair is back, centred. (AQU-2663, agreed Nov 19.)
              const hot = pointerHere || picked || busy
              const showMic = pointerHere || !(picked || busy)
              return (
                <div className="flex shrink-0 items-center gap-1">
                  <TimelineSlotButton
                    testId={`tl-target-${key}-record`}
                    label={t("workspace.targetAudioLane.recordAudio")}
                    hot={hot}
                    sizePx={buttonPx}
                    folded={!showMic}
                    onClick={record}
                  >
                    <Mic style={iconStyle} />
                  </TimelineSlotButton>
                  {/* AQU-2577: a click picks this line for Make speech and
                      generates nothing; Shift, Ctrl or ⌘ adds or removes it. */}
                  <TimelineSlotButton
                    testId={`tl-target-${key}-speech`}
                    label={busy ? t("audio.makeSpeech.makingLine") : t("audio.makeSpeech.ghost")}
                    hot={hot}
                    sizePx={buttonPx}
                    pressed={picked}
                    busy={busy}
                    onClick={(e) => pickSpeech(e.shiftKey || e.metaKey || e.ctrlKey)}
                  >
                    {speechGlyph}
                  </TimelineSlotButton>
                </div>
              )
            }

            // ONE button. With both actions it opens a menu; with one it is
            // that action's own button (a line with no words: the mic).
            const reveal = fit.kind === "reveal"
            const hot = pointerHere || (!reveal && (picked || busy))
            const button = offersRecord && offersSpeech ? (
              <TimelineSlotButton
                testId={`tl-target-${key}-menu`}
                // The pick is said, not only coloured (it is not a toggle).
                label={
                  busy
                    ? t("audio.makeSpeech.makingLine")
                    : picked
                      ? t("workspace.targetAudioLane.slotMenuPicked")
                      : t("workspace.targetAudioLane.slotMenu")
                }
                hot={hot}
                sizePx={buttonPx}
                folded={reveal && !pointerHere}
                picked={picked}
                busy={busy}
                menu={{
                  open: menuOpen,
                  // The narrow line whose menu is open stays lit and lifted
                  // while the pointer is in the menu (useHotSlot).
                  onOpenChange: (open) => setSlotMenuOpen(key, open),
                  content: (
                    <>
                      <DropdownMenuItem data-testid={`tl-target-${key}-menu-record`} onClick={record}>
                        <Mic aria-hidden />
                        {t("workspace.targetAudioLane.slotMenuRecord")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        data-testid={`tl-target-${key}-menu-speech`}
                        disabled={busy}
                        // Shift, Ctrl or ⌘ adds or removes, by mouse or by
                        // Enter (the menu hands the keyboard event on).
                        onClick={(e) => pickSpeech(e.shiftKey || e.metaKey || e.ctrlKey)}
                      >
                        <Sparkles aria-hidden />
                        {t("workspace.targetAudioLane.slotMenuMakeSpeech")}
                      </DropdownMenuItem>
                    </>
                  ),
                }}
              >
                {/* At rest a small downward caret (Sam, Nov 19): the button
                    opens a menu of two. Picked shows ✨, busy the spinner. */}
                {busy || picked ? speechGlyph : <ChevronDown style={iconStyle} aria-hidden />}
              </TimelineSlotButton>
            ) : offersRecord ? (
              <TimelineSlotButton
                testId={`tl-target-${key}-record`}
                label={t("workspace.targetAudioLane.recordAudio")}
                hot={hot}
                sizePx={buttonPx}
                folded={reveal && !pointerHere}
                onClick={record}
              >
                <Mic style={iconStyle} />
              </TimelineSlotButton>
            ) : (
              <TimelineSlotButton
                testId={`tl-target-${key}-speech`}
                label={busy ? t("audio.makeSpeech.makingLine") : t("audio.makeSpeech.ghost")}
                hot={hot}
                sizePx={buttonPx}
                folded={reveal && !pointerHere}
                pressed={picked}
                busy={busy}
                onClick={(e) => pickSpeech(e.shiftKey || e.metaKey || e.ctrlKey)}
              >
                {speechGlyph}
              </TimelineSlotButton>
            )
            if (!reveal) return button
            // Too narrow even for one button: revealed only, in a box over
            // the line and the empty space beside it — never a clip — and
            // clipped to the line's edges when there is no empty space. At
            // rest a picked or in-progress line shows a thin primary mark
            // inside its own bounds instead.
            return (
              <>
                {!pointerHere && (picked || busy) && (
                  <span
                    data-testid={`tl-target-${key}-mark`}
                    data-busy={busy ? "true" : undefined}
                    aria-hidden
                    className={cn(
                      "pointer-events-none absolute inset-y-1 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-primary",
                      busy && "motion-safe:animate-pulse",
                    )}
                  />
                )}
                <div
                  data-testid={`tl-target-${key}-box`}
                  // Hidden, it catches no pointer: the line itself is the
                  // hover zone that reveals it, and a click on the line does
                  // what it always did.
                  className={cn(
                    "absolute inset-y-0 flex items-center justify-center",
                    fit.clipped && "overflow-hidden",
                    !pointerHere && "pointer-events-none",
                  )}
                  style={{ left: `${fit.boxLeftPx}px`, width: `${fit.boxWidthPx}px` }}
                >
                  {button}
                </div>
              </>
            )
          })()}
        </div>
      ))}
      {chips.map((chip, i) =>
        isVisible(chip.geom.start, chip.geom.end, viewStartSec, viewEndSec) ? (
          <TargetAudioChip
            // AQU-1767: keyed by TAKE — a cut line has a chip per piece.
            key={`${chip.item.cell.id}:${chip.item.audioId}`}
            chip={chip}
            prevChip={
              i > 0
                ? {
                    start: chips[i - 1].geom.start,
                    end: chips[i - 1].geom.end,
                    usingFallback: chips[i - 1].geom.usingFallback,
                  }
                : null
            }
            prevReach={reachBefore[i]}
            prevMeetSec={i > 0 ? meetAfter[i - 1] : null}
            nextChipStartSec={chips[i + 1]?.geom.start ?? null}
            nextMeetSec={meetAfter[i]}
            paintOrder={chips.length - i}
            audioFirst={Boolean(audioFirst)}
            layout={layout}
            getOtherLayout={getOtherLayout}
            track={items}
            pxPerSec={pxPerSec}
            selected={
              selectedTakeCellId === chip.item.cell.id ? "take" : selectedId === chip.item.cell.id ? "line" : false
            }
            loading={loadingCellId === chip.item.cell.id}
            missing={missingTakeKeys?.has(missingTakeKey(chip.item.cell.id, chip.item.audioId)) ?? false}
            editable={editable}
            snap={{ enabled: Boolean(snapEnabled), candidates: candidatesFor(chip.item.audioId, chip.section) }}
            onSelect={onSelect}
            onSelectTake={onSelectTake}
            onSeek={onSeek}
            onRetimeTarget={onRetimeTarget}
            onMoveTakeRooms={onMoveTakeRooms}
            onTrimTarget={onTrimTarget}
            bladeActive={bladeActive}
            onCutTarget={onCutTarget}
            takeMenu={takeMenu}
            takeVoice={takeVoiceFor ? takeVoiceFor(chip.item.cell, chip.item.audioId) : null}
            getPlayheadSec={getPlayheadSec}
            onOpenRecording={onOpenRecording}
            validationRequirementAudio={validationRequirementAudio}
            currentUsername={session?.username ?? ""}
            peaks={peaksFor.get(chip.item.audioId)}
            preview={makePreview(chip.item.cell, chip.item.audioId, chip.geom.durationSec)}
            muted={muted}
            lineName={markerLineName(chip.item.cell, linePositions.get(chip.item.cell.id) ?? 0, t, lineNumberFor?.(chip.item.cell.id))}
          />
        ) : null,
      )}
      {lineMarkers.map((marker) => (
        <EmptyLineMarker
          key={`marker-${marker.cell.id}`}
          marker={marker}
          selected={selectedId === marker.cell.id}
          // A click selects the line and leaves the playhead where it is, as
          // a click on a take in this row does (Sam, 2026-10-14). On the
          // line's own text rows the marker also takes the playhead to it,
          // as a click on its box there does.
          onSelect={onSelect}
          // Over every take at rest (their paint order counts down from the
          // number of takes); a hovered, selected or dragged take is 1000 up.
          zIndex={chips.length + 1}
        />
      ))}
      {showLineMarkers && hiddenMarkers?.map((marker) => (
        <EmptyLineMarker
          key={`hidden-${marker.cell.id}`}
          marker={marker}
          selected={false}
          onSelect={onSelect}
          lineOnly
          zIndex={chips.length + 1}
        />
      ))}
    </div>
    </SlotTooltipScope>
  )
}
