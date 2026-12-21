// The timeline editor: composes the lanes, ruler, playhead and chip strip into
// the top of the Media-lens surface. Owns zoom (persisted per file), horizontal
// scroll, and selection. The rows scroll in one horizontal LegendList of
// fixed-width time columns that share the track column's scrollbar, so a
// wheel tick moves columns without re-rendering the editor. The ruler stays
// on that same pixel axis. No media dependency of its own — the play queue
// is the master clock, and the linked video lives beside the text table as
// MediaVideoPane (AQU-646).

import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import {
  AudioLines,
  Captions,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ClipboardCheck,
  Eye,
  EyeOff,
  FastForward,
  Film,
  FolderInput,
  FolderPlus,
  Link2,
  LocateFixed,
  Magnet,
  Minus,
  Redo2,
  Scissors,
  Undo2,
  MoreHorizontal,
  Plus,
  Users,
  LockOpen,
  Rows3,
  X,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { useTakeDeselected } from "./useTakeDeselected"
import { useHistoryView } from "@/lib/history/useHistory"
import { stepLabel } from "@/lib/history/step-label"
import { beforeHistoryMove, redoLast, undoLast, type HistoryResult } from "@/lib/history/history"
import { announceShortcutAction, ModeCue, undoKeysLabel } from "@/components/ui/shortcut-cue"
import { canCutAt } from "@/lib/audio/cut-take"
import { isTextEntryTarget } from "@/lib/history/arbiter"
import { deriveLanes } from "@/lib/timeline/lanes"
import { standInEstimator } from "@/lib/timeline/stand-in"
import { layOutProgramme, playStartLineId, programmeLines, recordingsLines } from "@/lib/timeline/programme"
import { hiddenLineMarkers, LINE_MARKER_TAB_PX, type EmptyLineMarkerSpec } from "@/lib/timeline/line-markers"
import { hasTiming } from "@/lib/timeline/derive"
import { deriveSourceRegions, EMPTY_SOURCE_REGIONS, type SourceRegionMap } from "@/lib/timeline/source-regions"
import { isUserAddedLine } from "@/lib/timeline/user-lines"
import { Spinner } from "@/components/ui/spinner"
import { OverflowMenu, type OverflowMenuItem } from "@/components/OverflowMenu"
import { SourceRegionLane } from "./SourceRegionLane"
import { FilmTrackLane } from "./FilmTrackLane"
import { FilmFramesContext, useFilmFrames, useSharedFilmFrames } from "./useFilmFrames"
import { filmKindOf, filmPiecesFor } from "@/lib/timeline/film-pieces"
import { cueIdOfChip, cuesOnFilmPieces, filmFolderPlan, FILM_FOLDER_ID } from "@/lib/timeline/film-folder"
import { VideoSoundSourcePicker } from "./VideoSoundSourcePicker"
import type { PlaybackSource } from "@/lib/audio/playback-source"
import type { LaneLinkOverlay } from "./CueLinkOverlay"
import { CueLinkConfirmDialog } from "./CueLinkConfirmDialog"
import { AddTrackDialog } from "./AddTrackDialog"
import { RenameTakeDialog } from "./RenameTakeDialog"
import { DeleteTrackDialog } from "./DeleteTrackDialog"
import { trackMenuItems, trackMenuIsEmpty, trackMenuScopes } from "./TrackMenuItems"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InfoNote } from "@/components/ui/info-note"
import { TimingModeControl } from "./TimingModeControl"
import { createMenuHandle } from "@/components/ui/menu-parts"
import { EMPTY_CUE_LINK_INDEX, type CueLinkIndex } from "@/lib/sync/cell-links-read"
import { MIN_ADDABLE_SPAN_SEC } from "@/lib/timeline/lane-timing"
import { buildTimelineLayout, TRACK_PAD_SEC, type TimelineLayout } from "@/lib/timeline/layout"
import type { TakePlace } from "@/lib/timeline/take-place"
import { gutterWidthPx, loadGutterCollapsed, saveGutterCollapsed } from "@/lib/timeline/gutter-width"
import { CORNER_ICON_BTN, PanelControlButtons, TimelineMenu, dockKeys, type RegionLayoutControls } from "./MediaPanelChrome"
import {
  deriveTracksForFile,
  SOURCE_CUES_TRACK_NAME,
  type TimelineTrack,
  type TrackKind,
} from "@/lib/timeline/tracks"
import { computeFollowScroll } from "@/lib/timeline/follow"
import { secToPx, pxToSec, clampScrollLeft, zoomCeiling, ZOOM_MIN, ZOOM_MAX, ZOOM_DEFAULT } from "@/lib/timeline/scale"
import { glideZoom, wheelZoomSpeed, zoomFromWheel } from "@/lib/timeline/zoom-gesture"
import { cellIdNearestStart, resumeScrollLeft } from "@/lib/timeline/resume-place"
import { timeSlices } from "@/lib/timeline/horizontal-slices"
import {
  chipHeightPx,
  chipPadPx,
  clampRowHeight,
  folderRowHPx,
  MIN_LABEL_SUB_H_PX,
  ROW_H_DEFAULT,
  ROW_H_MAX,
  ROW_H_MIN,
  TL_ROW_H_CLASS,
} from "@/lib/timeline/row-metrics"
import {
  applyPendingOrders,
  applyPendingScopes,
  orderForDrop,
  withoutPendingOrder,
  withPendingScopeOrders,
  type PendingTrackScope,
} from "@/lib/timeline/track-reorder"
import { SCRUB_SEEK_THROTTLE_MS } from "@/lib/timeline/scrub"
import {
  buildTrackRows,
  contentFileIdsOfShownTracks,
  hiddenTracksOf,
  folderMembers,
  scopeSiblings,
  type ScopeSiblings,
  type TrackRow,
} from "@/lib/timeline/track-groups"
import { loadCollapsedFolders, loadHiddenTracks, saveCollapsedFolders, saveHiddenTracks, toggleCollapsed } from "@/lib/timeline/track-collapse"
import { filmTrackHueVars, TRACK_ACCENT_CLASS, TRACK_DOT_CLASS, trackHueVarsFor } from "@/lib/timeline/track-colors"
import type { SummarySpan } from "@/lib/timeline/summary-band"
import { TimelineFolderLane } from "./TimelineFolderLane"
import {
  createGutterDragStore,
  useGutterGapShift,
  useGutterIndent,
  type FolderPreview,
  type GutterDragGap,
  type GutterDragStore,
} from "./gutter-drag-store"
import type { DragEndEvent, DragMoveEvent, DragOverEvent, DragStartEvent } from "@dnd-kit/core"
import {
  TIMELINE_ROOT_GROUP,
  SortableTrackBlock,
  TrackReorderDnd,
  TrackSortableList,
  FOLDER_ENTER_DWELL_MS,
  FOLDER_EXIT_DWELL_MS,
  TRACK_ORDER_SAVE_QUIET_MS,
  TRACK_RELEASE_SETTLE_MS,
  adjustTrackDrop,
  canDragTrack,
  commitTrackReorder,
  dragGapForDrop,
  folderDragEdge,
  orderAboveClosedFolder,
  orderBesideFolder,
  paintLaneNode,
  paintLaneShifts,
  resolveTrackDrop,
  shouldRetainTopDragGap,
  type TrackLaneShift,
} from "./track-gutter-dnd"
import {
  TRACK_MOVE_MAX_WAIT_MS,
  playTrackMove,
  snapshotTrackMove,
  trackMoveLanded,
  type TrackMoveSnapshot,
} from "./track-move-flip"
import { RowMetricsContext, useRowMetrics, type RowMetrics } from "./useRowMetrics"
// Read-only queue subscriptions only — playback COMMANDS stay in the
// workspace (onSeekToTime), keeping this component testable with a spy prop.
// Round 5 exception: the per-track speaker buttons write muting themselves —
// a pure element-level concern with no workspace state. Stage 2 moved that
// write behind lib/audio/audibility, because the video pane's header carries a
// mute button too now and two components each merging a toggle into their OWN
// copy of the preference clobber one another.
import { useQueueStateValue, useMissingClipTakes } from "@/lib/audio/play-queue"
import { selectQueueStateForFile } from "@/lib/audio/queue-scope"
import { seedAudibility, setDrawnRows, toggleAudibility, toggleSolo, trackAudible, trackHeard, trackSoloed, useQueueAudibility } from "@/lib/audio/audibility"
import { setTrackGainDb } from "@/lib/audio/mixer"
import { applyFilmSoundDb, FILM_SOUND_TRACK_ID } from "@/lib/audio/track-volume"
import { EvenOutButton, FilmVolumeMuteOnlyNote, MuteSoloPair, TrackFader, type EvenState } from "./TrackMixControls"
import { useFilmVolumeMuteOnly } from "@/lib/audio/film-volume"

import { isInEditableContext, isTopAudioShortcutOwner, pushAudioShortcutOverride } from "@/lib/audio/audio-coordinator"
import { spacebarShouldToggle } from "@/lib/audio/playback-keys"
import { resolveTargetAudio, resolveTargetPieces, type TargetAudioRef } from "@/lib/audio/track-audio"
import { programmeTrackSlots, RECORDING_SLOT, slotForTrack, slotsForTrack, trackIdForSlot } from "@/lib/timeline/track-slots"
import { nextFolderName, nextTrackName } from "@/lib/timeline/track-names"
import { usePersonPref } from "@/lib/prefs/person-prefs"
import { timelineFollowPlayheadPref, timelineSnapPref } from "@/lib/prefs/person-pref-list"
import { setMediaCursorCell, setMediaSyncActive } from "@/lib/timeline/media-cursor"
import { useVideoClockPlaying } from "@/lib/timeline/video-clock"
import { useVideoDurationSec } from "@/lib/timeline/video-duration"
import { useUiSlot } from "@/lib/ui-slots"
import { setAudioQualityPref, useAudioQualityPref } from "@/lib/store/audio-quality-pref"
import { setSkipSilentLinesPref, useSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { useBatchProgress, canTranscribeCell } from "@/lib/audio/batch-audio"
import { useOnline } from "@/hooks/useOnline"
import { TimelineHorizontalList, TimelineScrollingRuler } from "./TimelineHorizontalList"
import { TimelineOrigin } from "./timeline-origin"
import { createTimelineScrollBus, TimelineScrollBusContext, type TimelineScrollBus } from "./timeline-scroll-bus"
import { TimelineLane } from "./TimelineLane"
import { TargetAudioLane, type ChangeVoiceMenuState, type TakeMenuActions, type TakeRoomsMove, type TargetAudioItem } from "./TargetAudioLane"
import type { TakeMenuRefusals } from "./take-menu-refusals"
import { MenuItemBody } from "@/components/ui/menu-item-body"
import { toast } from "@/components/ui/toast"
import type { TakeVoiceNote } from "@/lib/audio/take-voice"
import { TimelineTransportClock } from "./TimelineTransportClock"
import { useCreatePlayheadStore } from "./playhead-store"
import { TimelineCurrentChip } from "./TimelineCurrentChip"
import {
  applySelect,
  EMPTY_SELECTION,
  readTrackSelectMods,
  selectedIdsInOrder,
  type SelectMods,
  type TimelineSelection,
} from "./selection"
import { HIGH_LATENCY_SEC } from "@/lib/audio/output-latency"
import { useOutputLatency } from "./useOutputLatency"
import type { CellData } from "@/hooks/useCells"
import { type AudioTimingMode, type ProjectRecord } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { AppTooltip } from "@/components/ui/tooltip"
import { useT } from "@/lib/i18n/I18nProvider"
import { Button } from "@/components/ui/button"
import { readValidationCountAudio } from "@/lib/progress/read-validation-count"
import { createWheelDeviceMemory, wheelAction, type WheelAction } from "./wheelInput"

/** A text-table row click or chapter pick, consumed once per `nonce`. */
export type TimelineActivateRequest = {
  cellId: string
  nonce: number
  /** Roll playback from this line. Absent keeps the cue-only row-click rule. */
  play?: boolean
  /** Ease the scroll. A chapter pick uses this; a row click jumps. */
  smooth?: boolean
  /** Where the line sits in the view. A chapter pick uses `"start"`. */
  align?: "start" | "center"
}

/** The stretch of the timeline a lane draws: one column of the horizontal
 *  list, or the unmeasured fallback window. */
type LaneWindow = { startSec: number; endSec: number }

export interface TimelineEditorProps {
  cells: CellData[]
  coreMediaUrl: string | null
  /** AQU-2426: a Source audio clip's own menu (Split into lines…) and its "Not split into lines yet" notice. */
  sourceClipExtras?: (cell: CellData) => Pick<import("./TimelineCard").TimelineCardProps, "recordingMenu" | "notice"> | null
  /**
   * AQU-646 stage 6B: is the VIRTUAL clock driving this file?
   *
   * A file with timings and no media of its own gets a synthetic transport
   * (stage 3h) that fires takes through the same overlay pool the film does —
   * so, like the film, it honours a dub's trims. The lane needs to know,
   * because the trim handles are withheld when the thing playing would ignore
   * them, and a film-less file otherwise looked untrimmable.
   *
   * AN EXPLICIT PROP, NOT DERIVED IN HERE from the clock's own second. The
   * editor already subscribes to `useVirtualClockSec`, but that goes null with
   * the transport's momentary state, and "can this be trimmed" is a structural
   * question about the file, not about whether it happens to be running.
   */
  virtualIsTransport?: boolean
  /**
   * AQU-2251 (Sam, Oct 29): can "Skip lines with nothing to play" change
   * anything on this file, under its current timing — does it have a line with
   * nothing to play that is not hidden? The ⋯ offers the row only then. Worked
   * out by the workspace over the WHOLE file (a book's every chapter, since
   * Play all carries on into the next), with `skipSilentLinesCanChange` — and
   * asked only while the ⋯ is open, because that lays out every chapter.
   */
  skipSilentLinesApplies?: () => boolean
  editable: boolean
  /** Used to scope the persisted zoom preference. */
  fileId: string
  /** Round 6 (SUB-36): retiming exists ONLY on the subtitle row — the source
   *  split is frozen at import. Media cells get an independent subtitle span;
   *  text cells' own timing IS their subtitle timing (the workspace routes).
   *  (Renamed from `onRetime` when the source row was frozen.) */
  onRetimeSubtitle(cellId: string, startSec: number, endSec: number): void
  /**
   * AQU-1758: the file is in reading order (a Bible book, a document), not
   * timed. Its text chips never drag: a drag would give a verse a time, and
   * quietly turn the book into a timed file one verse at a time.
   */
  sequenceOrdered?: boolean
  /**
   * AQU-1758 (Sam's decision 7): the Sources menu shows — the project's
   * "film and sources" setting, off by default for a project of books and
   * documents. Absent reads as shown.
   */
  showSources?: boolean
  /**
   * AQU-646: the project's timing lock. When on, every imported row and cue is
   * frozen for everyone — including project leads, which Sam asked for
   * explicitly. Lines someone added here are exempt: they carry no imported
   * timing to corrupt.
   *
   * Absent reads as LOCKED at the call site, not here, so a project whose
   * settings have not arrived does not flash the handles up and then take
   * them away.
   */
  timingLocked?: boolean
  /** Round 6/7: move a section's dub chip — its clip-zero anchor (file sec). */
  /** AQU-646 stage 3: the TAKE being moved, not just its line. Placement is
   *  stored per take now — two tracks share a line, and a per-cell anchor
   *  would make dragging one chip move the other.
   *  AQU-2267: `place` is what to store — the take's place in both timings
   *  after the move, each held by its own timing's limits. */
  onRetimeTarget?(cellId: string, anchorSec: number, audioId: string, place: TakePlace): void
  /** AQU-2432 (Sam, Nov 9): following the recordings, a take dragged against
   *  a line nobody has recorded sets that line's ROOM — every room the drag
   *  changed, and the take's own place when it changed that too, as one step.
   *  Fired instead of `onRetimeTarget` for such a drag. */
  onMoveTakeRooms?(move: TakeRoomsMove): void
  /** Matt's QA (2026-08-21): a drag on an AUDIO-CUE chip, final bounds in
   *  seconds, fired once on pointer-up. The workspace commits it as
   *  `cell.retime` against the hidden sibling — the same event a re-import's
   *  reconcile emits. Offered only while the project's timings are unlocked;
   *  absent leaves the Source-audio row frozen exactly as it always was. */
  onRetimeCue?(cellId: string, startSec: number, endSec: number): void
  /** Round 7: trim a dub chip — complete trim state (undefined clears). */
  onTrimTarget?(cellId: string, audioId: string, trims: { trimStartMs?: number; trimEndMs?: number }): void
  /** AQU-1767 phase 1: cut dub takes into independent pieces. `atMs` is a
   *  position in each take's OWN audio. One call is one user action (one
   *  history step), however many cuts it carries. Absent = no blade. */
  onCutTargets?(cuts: { cellId: string; audioId: string; atMs: number }[]): void
  /**
   * AQU-1767 (Sam, 2026-10-14): a take's right-click menu. Each absent action
   * is left out of the menu. `slot` is the take's track's storage slot.
   */
  onRegenerateVoice?(cellId: string, slot: string): void
  /** AQU-2026: re-voice one line's existing take into its cast voice. Both
   *  halves are needed for the item to appear — the run and the state that
   *  says what it may do (see `TakeMenuActions`). AQU-2499: both name the
   *  take right-clicked, so an added track's take is the one re-voiced. */
  onChangeVoice?(cellId: string, take?: { audioId?: string }): void
  changeVoiceStateFor?(cellId: string, audioId?: string): ChangeVoiceMenuState | null
  /** AQU-1758 / AQU-2291: "Train a voice from this recording" on a take's
   *  menu. Absent leaves it out (someone who may not make voices). */
  onTrainFromTake?(cellId: string, audioId: string): void
  /** AQU-2212: "Change to …" / "Generate · …" when a line's voice and its
   *  take disagree, first in its take's menu (lib/audio/line-voice). */
  lineVoiceFor?(cellId: string): { action: "change" | "generate"; voiceName: string } | null
  onApplyLineVoice?(cellId: string): void
  /** AQU-1758: a take's voice, when it is not the line's — its clip names it. */
  takeVoiceFor?(cell: CellData, audioId: string): TakeVoiceNote | null
  onRenameTake?(cellId: string, audioId: string, label: string): void
  onRemoveTake?(cellId: string, audioId: string): void
  onVoteTake?(cellId: string, audioId: string, validated: boolean): void
  /** AQU-2327: open a take in the Station (its ⋯ menu's first item). */
  onEditInStation?(cellId: string, audioId: string): void
  /** AQU-2327: a plain click chose a take (the Station follows it while it shows). */
  onTakeChosen?(cellId: string, audioId: string): void
  /** AQU-2811: the selected take was dropped (a click off it, onto another
   *  line or a cue, or its track hidden). The Voices rail leaves the clip
   *  inspector for Make speech. */
  onTakeDeselected?(): void
  voteStateFor?(cellId: string, audioId: string): { canVote: boolean; voted: boolean; auto?: boolean; refusal?: string }
  /** AQU-2585: why the take menu's Split here, Re-record, Rename, Delete take
   *  or approval cannot run for this person; each is greyed out with it.
   *  Absent: they all run. */
  takeMenuRefusals?: TakeMenuRefusals
  /** AQU-1767: what Undo/Redo from the toolbar did, so the workspace can say
   *  so (the same report the keyboard shortcut gives). Absent = no buttons. */
  onHistoryResult?(which: "undo" | "redo", result: HistoryResult): void
  /** Round 7 (SUB-44): Space — toggle queue playback (playing→pause,
   *  paused→resume, idle→start). The editor claims the app-wide audio
   *  shortcut while mounted so a last-played single cell can't steal Space. */
  onTogglePlay?(): void
  /** AQU-2341 (review, Nov 9): the expanded search results are drawn over the
   *  whole view. The timeline stays mounted underneath and hears its keys on
   *  the window, so out of sight they stand down: Space and ⌘/Ctrl+Enter (the
   *  transport), B and S (the blade and the split). */
  covered?: boolean
  /** When provided, shows a "Link video" control that opens the workspace's
   *  link dialog. The dialog lives up there because the video pane offers the
   *  same action from its could-not-load state. */
  onRequestLinkVideo?(): void
  /**
   * Canvas board 55, option E: the linked film's own actions, which head the
   * Sources menu now that the top bar has no film button — its name, Change
   * (the link dialog, which also clears it) and Hide / Show. Absent: the
   * Sources menu's plain "Film" row, which opens the link dialog.
   */
  film?: {
    name: string
    /** The file's own name, e.g. "TheChosen_101_720p.mov": an imported film's
     *  folder is called this (Nov 8). Absent, the folder takes `name`. */
    fileName?: string
    showing: boolean
    onHide(): void
    onShow(): void
  }
  /**
   * AQU-646: add a line over a stretch of the film that has no cell of its own
   * — the "T" in the Subtitles track, and the mic in the Target audio track
   * (which creates the same blank line and then opens the recorder). Resolves
   * to the new cell's id, or null if it could not be made.
   */
  onAddLine?(startSec: number, endSec: number, opts?: { thenRecord?: boolean }): Promise<string | null>
  /**
   * May this user add and remove cells here at all?
   *
   * AQU-1068 collapsed the old MAY/SHOULD pair into one answer. There used to
   * be a second `allowLineCreation` prop carrying the project's policy, kept
   * separate so that switching policy off could not strand a line somebody had
   * already made. The tier that replaced it governs adds and removes together
   * — "that setting is enabling lines being added or removed" — so a single
   * authority is now the thing that keeps the surfaces agreeing.
   */
  canAddLine?: boolean
  /** Take back a line someone added, while it is still empty. */
  onRemoveLine?(cellId: string): void
  /** False disables the control — `file.video.set` needs project lead access,
   *  and the emit throws rather than failing quietly. */
  canLinkVideo?: boolean
  /** AQU-646 stage 2: open the audio-VTT import dialog. It lives up in the
   *  workspace for the same reason the link-video one does — it owns the upload
   *  and the refresh. Presence renders the control. */
  onRequestImportAudioVtt?(): void
  onRequestImportCaptions?(): void
  canImportCaptions?: boolean
  /**
   * Sam's D3 (2026-10-05): this file is a linked video whose rows have loaded
   * and there are none. Each prompt is said once, where it belongs: the empty
   * Source text lane reads "No captions yet" with Attach captions inline (the
   * same caption dialog as the Sources menu), and the dashed Source audio
   * placeholder reads "The video's own sound" instead of a raw time range.
   * `captionTrackCount` > 0 means captions are on the timeline already, in
   * their own tracks, so the Source text lane does not claim there are none.
   * Absent/null for every other file.
   */
  linkedVideoEmpty?: { captionTrackCount: number } | null
  onRequestAlignScript?(): void
  canAlignScript?: boolean
  /**
   * AQU-1139: open the Extract-subtitles dialog — read a clip's sidecar
   * subtitle file into THIS file's source lane. Lives up in the workspace with
   * the other two for the same reason: it owns the emit and the refresh.
   *
   * Presence renders the row. The workspace withholds it unless the file is
   * time-ordered and has no source text of its own — extracting over existing
   * cues is a reconcile, which is `import-file-target.ts`'s job, not this one's.
   */
  onRequestExtractSubtitles?(): void
  /** False disables it. Same floor and same reasoning as the audio-VTT import:
   *  the extraction creates cells, so a button below `source.cell.create`
   *  (PROJECT_LEAD) could only mint a 403. */
  canExtractSubtitles?: boolean
  /** How many timed source cells this file already has — the Subtitles row's
   *  state badge, and the reason the row can read "imported" rather than
   *  offering an extraction that would duplicate them. */
  subtitleCueCount?: number
  /** AQU-646 stage 6: the character spreadsheet. */
  onRequestImportCharacters?(): void
  canImportCharacters?: boolean
  /** How many cells already carry a cast name — the Characters row's state. */
  characterCount?: number
  /** How many HEARD lines carry a character — the audio sheet's own count. */
  audioCharacterCount?: number
  /** A character write is in flight — hundreds of events, so the row says so
   *  rather than showing a count that is about to change. */
  charactersWriting?: boolean
  /** Links where the two character sheets contradict each other. Non-zero puts
   *  an amber count on the Characters row: two independent opinions disagreeing
   *  is the one signal neither sheet can give on its own. */
  characterDisagreements?: number
  /** Open the list of those disagreements. */
  onReviewCharacterDisagreements?(): void
  /**
   * May this person use the CHECK tools at all?
   *
   * Reviewing pairings and settling character disagreements is setup work that
   * happens BEFORE a file is handed to translators and dubbers — and they are
   * exactly the contributors who should not be re-deciding it afterwards. The
   * client's own producer sets the projects up, so she clears this; a
   * contributor does not. (Sam, 2026-08-18.)
   *
   * Absent ⇒ allowed, so every existing caller and test is unaffected.
   */
  canCheck?: boolean
  /**
   * Stage 4: the cells that CARRY TARGET AUDIO, when that is not this file's
   * own cells — the audio cues, merged with their attachments.
   *
   * A subtitle line performed as two heard lines needs two takes, and
   * `cell_audio.selected` is per (cell, slot), so the takes have to hang on the
   * cues. Absent ⇒ the historic arrangement, takes on this file's cells.
   */
  targetCells?: CellData[] | null
  /**
   * AQU-646 stage 3f: which cells actually HOLD this section's recordings.
   *
   * On a file with an audio-cue sibling that is the heard lines performing the
   * subtitle, in the cue file — never the subtitle cell itself. The workspace
   * owns the answer because it owns the links; this component only needs to
   * know that "does it have audio" and "what do we run over" must be asked of
   * the same cells. Absent ⇒ the cell itself.
   */
  takeCellsFor?: (cellId: string) => readonly CellData[]
  /** Linking mode turned on or off here. The workspace opens its review
   *  drawer in step, so the drawer being open IS the mode. */
  onLinkingModeChange?(on: boolean): void
  /** Push the mode from outside — the drawer's own close button. Nonce-keyed
   *  like `activateRequest`, so setting it to the same value twice still
   *  fires. */
  linkingModeRequest?: { on: boolean; nonce: number }
  /** An audio cue chip was selected. Separate from `onChipActivated`, which
   *  scrolls the dialogue table BY CELL ID — a cue has no row there, so it
   *  reaches the table through its links instead. */
  onCueActivated?(cueCellId: string): void
  /** Stage 4: which subtitle line each heard line performs. Empty until an
   *  audio VTT has been imported and the auto-linker has run. */
  cueLinks?: CueLinkIndex
  /** The auto-linker is writing pairings right now — several hundred events,
   *  a few seconds. Without a sign of life the row looks like a matcher that
   *  did nothing rather than one still working. */
  cueLinksPending?: boolean
  /** The links READ failed — which must render differently from "no links":
   *  when we couldn't ask, we don't know what is linked, and painting every
   *  chip as an orphan would state a fact nobody has. */
  cueLinksFailed?: boolean
  /** Add or remove one pairing. Absent ⇒ linking mode is not offered at all. */
  onToggleCueLink?(textCellId: string, cueCellId: string, linked: boolean): void
  /** False disables it. The import creates cells, so the server enforces
   *  `source.cell.create` (PROJECT_LEAD): offering a button that can only mint
   *  a 403 is worse than offering none. */
  canImportAudioVtt?: boolean
  /** Whether an audio-cue sibling already exists for this file — the control
   *  then REPLACES rather than adds, and says so. */
  hasAudioCueTrack?: boolean
  /**
   * AQU-646 stage 2: the audio VTT's cues — the cells of the hidden sibling
   * file, transcript in `original`, times in seconds, and no `medium` (they are
   * not media, and they are not this file's text either).
   *
   * They arrive as their own prop rather than inside `cells` deliberately:
   * `medium` is the app's only cell→surface discriminator, so a cue mixed into
   * `cells` would land in the dialogue table, the counters, the exports, the
   * search index and the play queue. Timeline-only means timeline-only. null =
   * no sibling has been imported, and there is no Source-audio row at all.
   */
  audioCues?: CellData[] | null
  /** AQU-646: navigate audio playback to a file-timeline second — ruler
   *  clicks and clean card clicks route through this (the workspace decides
   *  whether to jump the live queue or cue a paused one). */
  onSeekToTime?(sec: number): void
  /**
   * AQU-1117: the same destination, but "start playing there" rather than "cue
   * there, paused". Only "Play from this cue" sends it; ruler clicks, chip
   * clicks and text-table row clicks keep their cue-only contract.
   *
   * A SIBLING CALLBACK, NOT A FLAG ON `onSeekToTime` — the rule immediately
   * below still holds. It is also why the intent travels down here at all
   * rather than the press site simply calling play: the second is computed here
   * (`layout.seekSecFor`), and a play issued before this call has landed starts
   * the film wherever it was last paused and jumps afterwards. One call, one
   * destination, one intent. Falls back to `onSeekToTime` when unwired, so an
   * arrangement with no play command still cues.
   */
  onPlayFromTime?(sec: number): void
  /**
   * AQU-646 stage 5: the playhead is being dragged / has been released.
   *
   * BRACKETING, NOT A FLAG ON `onSeekToTime`. A scrub says three different
   * things — it has begun (the only moment a pause is correct), it is at X, and
   * it ended at X (an ordinary seek needing no special treatment) — and folding
   * them into one callback's arity is the shape this repo already has a scar
   * from. `onSeekToTime` stays a one-argument call for every caller it has.
   */
  onScrubStart?(): void
  onScrubEnd?(): void
  /** 2026-08-07: the empty-target chips' hover record button (the one
   *  detail-pane action that lives on the lanes, not in the table below). */
  /** AQU-646 stage 3: which TRACK's slot the take should land in. The default
   *  dub row passes "recording", so its behaviour is unchanged. */
  onOpenRecording?(cellId: string, slot: string): void
  /** AQU-2577: pick a line for Make speech from its sparkle beside the mic on the dub row. */
  onPickGhost?(cellId: string, opts: { additive: boolean }): void
  pickedGhostIds?: ReadonlySet<string>
  makingSpeechCellIds?: ReadonlySet<string>
  /** AQU-1684: the slot the recorder is recording into while it is open, else
   *  null — that track may not be hidden from under the take. */
  recordingSlot?: string | null
  /** AQU-646 round 3 (text→media trace): seeds selection on mount — fills the
   *  chip strip, centers the track on the clip, and cues playback (paused)
   *  at its start via onSeekToTime, same semantics as a clean card click. */
  initialSelectedCellId?: string | null
  /** AQU-646 round 3 (media→text trace): mirrors every selection change up. */
  onSelectedCellChange?(cellId: string | null): void
  /** The line under the middle of the timeline after the reader scrolls it.
   *  A reload opens the file on this line. */
  onResumePlace?(cellId: string): void
  /** 2026-08-07 (wire a): fires on USER chip clicks only — the workspace
   *  scrolls the text table to the matching row. Programmatic selection
   *  (activateRequest, the mount trace) stays silent to avoid echo loops. */
  onChipActivated?(cellId: string): void
  /** 2026-08-07 (wire b): a text-table row click, as a nonce'd request —
   *  selects the chip and centers/cues exactly like a chip click.
   *  AQU-1117: `play` marks the one sender that means "and roll from there"
   *  ("Play from this cue"); absent/false keeps the row-click cue-only rule.
   *  A chapter pick passes `smooth` and `align: "start"`: the same move the
   *  chapter navigator makes in the text, eased, with the chapter's first
   *  line at the start of the view. */
  activateRequest?: TimelineActivateRequest | null
  /** SUB-53: which job this FILE is for (pre-merge round: per-file, resolved
   *  via resolveFileTimingMode). "dubbing" (the default) draws the track
   *  against the imported recording's clock; "audioFirst" lays the verses out
   *  end to end at their real lengths. */
  timingMode?: AudioTimingMode
  /** Pre-merge round: change THIS FILE's mode (file.timing.set). Absent = the
   *  control is read-only (the server requires maintainer to write it). */
  onChangeTimingMode?(mode: AudioTimingMode): void
  /**
   * The file's playback sound, offered on the Source audio lane beside its mute
   * button (Sam, Oct 5): the same choice as the "Sound: …" pill in the video's
   * corner, read and changed through the same store. Absent unless the file
   * has both a YouTube video's own sound and an uploaded recording.
   */
  soundSource?: {
    value: PlaybackSource
    recordingName: string | null
    onChange(next: PlaybackSource): void
  }
  /** AQU-646 stage 1: withhold the timing-mode control altogether. A subtitle
   *  import resolves to Original timing whatever it has stored, so there is
   *  only one mode it can be in — a picker with a single choice, or a label
   *  saying so, is a question the user cannot act on. */
  hideTimingMode?: boolean
  /** AQU-2204 (board 24): the file has no times and no source recording, so
   *  there is nothing to follow: "Follows source" is greyed out with why. */
  timingSourceUnavailable?: boolean
  /**
   * Media redesign, layout: the timeline's own Full screen, Fold and ⋯, which
   * sit in its corner cell beside "Tracks" — the timeline has no title row.
   * The workspace owns the panels, so this only offers the controls. Absent
   * outside the media view: the corner then carries the ⋯ alone, with the
   * timeline's settings.
   */
  layoutControls?: RegionLayoutControls
  /** Needed by the missing-audio probe behind the chip strip's badge. */
  project?: ProjectRecord
  /** Fires when the highlighted section changes so a sibling transport (the
   *  bottom playback bar) can start playback from the selected section. */
  onSelectCell?(cellId: string | null): void
  /** Every selected line, in file order (the highlighted one plus any added
   *  with Shift/⌘-click). Make speech runs on exactly these. */
  onSelectionChange?(cellIds: readonly string[]): void
  /** AQU-928: run transcription over exactly these sections. Present = the
   *  media view shows its section-scoped transcribe row; absent (read-only
   *  users, focused unit tests) = no row at all, since the run would emit
   *  events the server would reject. */
  onTranscribeSections?(cellIds: string[]): void
  /** Session for the missing-audio probe that badges a selected clip whose
   *  recording is permanently gone. Absent (focused unit tests) → no probe. */
  session?: FrontierSession | null
  /** Per-file audio-attachment reads (from useFileAudioAttachments). Timeline
   *  cells carry no attachments, so the probe resolves the selected clip's take
   *  from this map. Absent → no badge. */
  audioByCellId?: Map<string, CellAudioEntry>
  /** Pre-merge round: recordings that predate duration capture draw at
   *  fallback width and break Free timing's layout. When any exist in this
   *  file, a notice row offers a deliberate, user-initiated fix (never
   *  silent). Absent (focused tests) → no notice. */
  legacyMeasure?: {
    /** Takes in the file with no measured length. 0 = no notice. */
    count: number
    /** Kick the measure-all batch (progress rides AudioBulkProgressBanner). */
    onMeasure(): void
  }
  /** AQU-646 stage 1: the rows to draw, top to bottom — the label gutter and
   *  the lanes are both this one list, so they cannot fall out of step the way
   *  two hand-mirrored blocks of JSX could. Absent (focused tests, any other
   *  mount) = the three derived defaults, unchanged from what this editor has
   *  always drawn. */
  tracks?: TimelineTrack[]
  /** Independently imported text belongs to its referenced hidden cue file. */
  textTrackCells?: Readonly<Record<string, CellData[]>>
  /**
   * AQU-2503 (Sam, Nov 9; drawing 6): the file's hidden lines, handed in ONLY
   * for a lead with "Show hidden cells" on — for everyone else it is absent,
   * and nothing of a hidden line reaches the timeline. Each is drawn as a
   * marker where it lives (lib/timeline/line-markers, `hiddenLineMarkers`):
   * its tab in the Lines row, its dashed line through the takes rows.
   */
  hiddenLines?: readonly CellData[]
  /** AQU-2503: "Show cell" from a hidden line's marker. */
  onShowHiddenLine?(cellId: string): void
  /** Fired when this person hides or shows a track, so a hidden track's
   *  content file is not fetched. */
  onHiddenTracksChange?(ids: ReadonlySet<string>): void
  textTrackErrors?: Readonly<Record<string, Error>>
  onRetryTextTrack?(fileId: string): void
  onRetimeTextTrack?(fileId: string, cellId: string, startSec: number, endSec: number): void
  /**
   * AQU-646 stage 3: give one track a new sort key, because the user dragged
   * its name up or down the gutter (or pressed Alt+Arrow on it). The order is
   * PROJECT-WIDE — the workspace persists it with `file.track.set` — so this is
   * a write, not a view preference, and the number is a SORT KEY: fractional
   * and negative values are normal, and only the named track changes.
   *
   * ABSENT IS THE PERMISSION GATE, and it withholds the whole affordance: no
   * pointerdown handler and no tab stop. Rendering a
   * draggable-looking row that mints a 403 on release is the same lie
   * `hideTimingMode` was added to stop telling — a control you cannot use is
   * worse than no control, because you have to try it to find out.
   */
  onReorderTrack?(trackId: string, order: number): void
  /**
   * AQU-646 stage 2: rename one track.
   *
   * SEPARATE FROM `trackEditing` BELOW, AND THAT SEPARATION IS THE DESIGN.
   * Renaming is maintainer work that already ships; the `allowTrackEditing`
   * setting defaults OFF, and a new setting must not silently take an existing
   * capability away from every project that has one. Splitting the callbacks is
   * what makes the type system carry that rule instead of a comment: there is
   * no way to withhold `trackEditing` and accidentally withhold rename too.
   */
  onRenameTrack?(trackId: string, name: string): void
  /**
   * Recolour tracks — one value per track, one write. SEPARATE FROM
   * `trackEditing` for the same reason as rename (Sam, 2026-09-26): a colour is
   * how a track looks, the Audio view offers it on projects that never turn
   * track editing on, and the server treats it as ordinary maintainer work.
   */
  onSetTrackColor?(updates: ReadonlyArray<{ trackId: string; color: string | null }>): void
  /**
   * AQU-2664 (board 74): save a track's volume, dB (the header's fader). Shared
   * and exported, on the maintainer clearance like colour. Absent: the fader is
   * drawn but cannot be moved.
   */
  onSetTrackVolume?(trackId: string, db: number): void
  /**
   * Sam, Nov 27: the film's own volume, dB (track-volume.ts `filmSoundDb`),
   * for the slider beside the film's M | S. Saved through `onSetTrackVolume`
   * on the Source audio row's id. Absent: 0 dB.
   */
  filmVolumeDb?: number
  /**
   * Sam, Nov 27: with Split into milestones on, the open milestone's WINDOW
   * onto the film's own clock: `startSec` is where it starts (the
   * workspace's `milestoneWindowStart`, lib/timeline/sequence-timeline).
   * The timeline then scrolls over the milestone's stretch only, from its
   * start to its last line's end, with film times on the ruler; following
   * the recordings its lines are laid out from its start; and opening one
   * brings the view and the playhead (and so the film) to its start. Null or
   * absent: the whole file, from 0:00 to the film's end, as always.
   */
  milestoneWindow?: { key: string; startSec: number } | null
  /**
   * AQU-2664 (boards 71, 74): Even out. `states` is each track's ≈ (only the
   * tracks holding takes are in it); `open` opens the one Even out window on
   * these tracks. Absent for anyone who may not even takes out.
   */
  evenOut?: {
    states: ReadonlyMap<string, EvenState>
    /** `from`: the track whose ⋯ or ≈ opened it (evidence 71F). */
    open(trackIds: readonly string[], from?: string): void
    /** The tracks selected here, so the file menu's window can offer them. */
    selectionChanged?(trackIds: readonly string[]): void
  }
  /**
   * AQU-1566 (Sam's option b): turn this caption track into the file's own
   * rows. The workspace passes it only on a linked video with no rows, to a
   * maintainer, and asks for confirmation before anything is written. Like
   * rename it is NOT part of `trackEditing`: it needs no track-editing switch.
   */
  onPromoteTrackToRows?(trackId: string): void
  /**
   * …and everything that RESTRUCTURES the timeline. Present only when the
   * caller has both maintainer clearance and the project's `allowTrackEditing`
   * setting.
   *
   * ABSENT IS THE GATE, exactly as it is for `onReorderTrack`: no menu items,
   * no Add-track button, nothing to find. Sam's ruling (2026-08-22) is that
   * with the setting off the controls do not exist rather than being greyed
   * out — a disabled row advertises a capability the project has switched off
   * and invites someone to go hunting for why it will not click.
   *
   * The server refuses these independently (track-editing-authority.ts), so
   * this is the affordance, not the permission.
   */
  trackEditing?: {
    /** Returns the new track's id, so the editor can open the rename on it —
     *  a folder called "Folder" is not a name, and asking straight away is the
     *  difference between naming it and meaning to. */
    onAdd(spec: { kind: "audio" | "folder"; name: string; sourceTrackId?: string | null }): string
    // Stage 2b: every one of these takes a LIST, because the menu acts on the
    // selection. A single right-clicked row is simply a list of one, which
    // keeps one code path rather than a bulk path shadowing a single one.
    onLeaveFolder(trackIds: readonly string[]): void
    /** A DRAG that crossed a folder wall: one patch carrying both fields,
     *  because a track arriving in a new scope needs a rank in it and its old
     *  number ranks it somewhere else entirely. */
    onMoveToScope(trackId: string, groupId: string | null, order: number): void
    /** The menu's "Move to": these tracks go to the bottom of that folder. */
    onMoveToFolder?(trackIds: readonly string[], folderId: string): void
    /**
     * "Move to" moves (folder changes and new folders) are drawn at once and
     * held, like drops, until the track list has been left alone for
     * `TRACK_ORDER_SAVE_QUIET_MS`. This saves the ones being held; the editor
     * calls it on the same clock and triggers that save its own drops.
     */
    onSaveMoves?(): void
    onCreateFolderFrom(trackIds: readonly string[]): string
    onDelete(trackIds: readonly string[]): void
    /**
     * AQU-2252 (Sam, Oct 29): "Sets line lengths" on added audio tracks —
     * `false` makes them layers. Offered only while the file follows its
     * recordings: following the source, nothing sets a line's length.
     */
    onSetLineLengths?(trackIds: readonly string[], sets: boolean): void
  }
}

/** The default prop, resolved ONCE. A `deriveTracksForFile(null)` call in the
 *  parameter list would hand every render a new array and churn every memo
 *  downstream of it. */
const DEFAULT_TRACKS = deriveTracksForFile(null)

const zoomKey = (fileId: string) => `aquilla:timelineZoom:${fileId}`

/**
 * AQU-1767: one lane item per PIECE of a line's take. A take never cut is one
 * item, exactly as before; a cut take is its pieces, numbered in clip order so
 * each chip has a stable test id ("…-p2") beside the first's unchanged one.
 */
/**
 * The file's lanes as `mode` lays them out. AQU-2204: following its
 * recordings, a file with NO times at all (an audio Bible book) lays its lines
 * out in order — each at its recording's length, or a dashed stand-in from its
 * text — instead of parking them all in the Untimed strip. The same rule as the
 * transport's (programmeLines). AQU-2267: a function, so the other timing's
 * layout (a move's second place) is built from the same lines.
 */
/** AQU-2503: no hidden-line markers — the same array, so the lanes' memos hold. */
const NO_HIDDEN_MARKERS: readonly EmptyLineMarkerSpec[] = []

/** AQU-2503: the hidden-line markers a time column draws — any whose line or
 *  tab reaches into the window. A marker is placed in canvas pixels; the
 *  column's lane draws it less the column's origin (`useTimelineOriginPx`). */
function hiddenMarkersInWindow(
  markers: readonly EmptyLineMarkerSpec[],
  startSec: number,
  endSec: number,
  pxPerSec: number,
): readonly EmptyLineMarkerSpec[] {
  if (markers.length === 0) return NO_HIDDEN_MARKERS
  const fromPx = secToPx(startSec, pxPerSec)
  const toPx = secToPx(endSec, pxPerSec)
  const inWindow = markers.filter((m) =>
    Math.max(m.atPx, m.tabLeftPx + LINE_MARKER_TAB_PX) >= fromPx && Math.min(m.atPx, m.tabLeftPx) <= toPx)
  return inWindow.length > 0 ? inWindow : NO_HIDDEN_MARKERS
}

function timelineLanes(cells: readonly CellData[], mode: AudioTimingMode) {
  const lanes = deriveLanes(cells)
  if (mode === "audioFirst" && lanes.dialogue.length === 0 && lanes.subtitle.length === 0 && lanes.untimed.length > 0) {
    return { dialogue: lanes.dialogue, subtitle: lanes.untimed, untimed: [] as CellData[], standInLines: true }
  }
  return { ...lanes, standInLines: false }
}

function piecesAsItems(cell: CellData, pieces: readonly TargetAudioRef[]): TargetAudioItem[] {
  return pieces.map((p, i) => ({
    cell,
    kind: p.kind,
    audioId: p.audioId,
    ...(pieces.length > 1 ? { pieceIndex: i, pieceCount: pieces.length } : {}),
  }))
}

function loadZoom(fileId: string): number {
  try {
    const v = Number(localStorage.getItem(zoomKey(fileId)))
    return Number.isFinite(v) && v >= ZOOM_MIN && v <= ZOOM_MAX ? v : ZOOM_DEFAULT
  } catch {
    return ZOOM_DEFAULT
  }
}

const rowHeightKey = (fileId: string) => `aquilla:timelineRowHeight:${fileId}`

/**
 * Stage 3's vertical zoom, remembered PER FILE exactly as the horizontal one is
 * (Sam's call): a four-row episode and a two-row dubbing file want different
 * heights, and one global setting would have each visit undo the other.
 *
 * Clamped on the way in as well as on the way out. The stored number is written
 * by whatever build the user last opened this file in, and a value from a wider
 * range — or a fractional one — would blur every `border-b` down the timeline
 * (see `clampRowHeight`).
 */
function loadRowHeight(fileId: string): number {
  try {
    const v = Number(localStorage.getItem(rowHeightKey(fileId)))
    return Number.isFinite(v) && v >= ROW_H_MIN && v <= ROW_H_MAX ? clampRowHeight(v) : ROW_H_DEFAULT
  } catch {
    return ROW_H_DEFAULT
  }
}

/**
 * Everything a gutter row needs to be reordered, or undefined for a user who
 * may not — in which case the row renders exactly the DOM it always has.
 * The pointer drag is the row itself; this only keeps the keyboard.
 */
interface LaneLabelReorder {
  trackId: string
  onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>): void
}

/** How far the lane prompt keeps from the visible left edge, and from the end
 *  of a lane long enough to hold it. */
const LANE_PROMPT_INSET_PX = 10

/**
 * Sam's D3 (2026-10-05): the empty Source text lane of a linked video with no
 * rows says what is missing, in the lane where the captions will appear, with
 * the way to add them right there. Below the people who may attach captions it
 * is the statement alone.
 *
 * PLACED BY THE BROWSER, NOT BY A SCROLL OFFSET. It is `position: sticky` with
 * a left inset, so it sits a few pixels in from the timeline's visible left
 * edge however the column is scrolled, and its margins keep it inside a lane
 * long enough to hold it: scrolled to a long lane's end, it stops short of
 * that end rather than running past it.
 *
 * It is always one line and exactly as wide as its words. In Free timing an
 * empty file's timeline is about two seconds, a lane of about 76 px at normal
 * zoom, and the prompt simply runs past that lane's end. It was once held to
 * the lane and clipped there ("No captior" over "· Attach c"), and once placed
 * from the editor's remembered scroll offset, which a zoom on a timeline that
 * cannot scroll pushed past the lane altogether (walk r3, 2026-10-05).
 */
/**
 * AQU-2251: the ⋯'s "Skip lines with nothing to play" row, offered only where
 * `applies` says it can change something. Its own component so that answer —
 * a layout of every chapter of a book — is worked out when the ⋯ opens and
 * mounts it, not on every edit.
 */
function SkipSilentLinesItem({ applies }: { applies: () => boolean }) {
  const t = useT()
  const skipSilentLines = useSkipSilentLinesPref()
  const shown = useMemo(() => applies(), [applies])
  if (!shown) return null
  return (
    <DropdownMenuCheckboxItem
      checked={skipSilentLines}
      onCheckedChange={(on) => setSkipSilentLinesPref(on)}
      data-testid="tl-skip-silent-toggle"
    >
      <FastForward />
      {t("editor.timeline.skipSilentLines")}
    </DropdownMenuCheckboxItem>
  )
}

function LinkedVideoLanePrompt({ onAttach }: { onAttach?: () => void }) {
  const t = useT()
  return (
    <div data-testid="tl-linked-video-lane-prompt"
      className="pointer-events-none z-10 flex h-full items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground"
      style={{
        position: "sticky",
        left: `${LANE_PROMPT_INSET_PX}px`,
        marginLeft: `${LANE_PROMPT_INSET_PX}px`,
        marginRight: `${LANE_PROMPT_INSET_PX}px`,
        width: "max-content",
      }}>
      <span>{t("editor.timeline.noCaptionsYet")}</span>
      {onAttach && <>
        <span aria-hidden>·</span>
        <Button variant="link" size="xs" className="pointer-events-auto h-auto px-0 text-xs" onClick={onAttach}>
          {t("importExport.captionTrack.attach")}
        </Button>
      </>}
    </div>
  )
}

/** A gutter block with its cross-folder gap slide read straight from the drag
 *  store. A member also counters its folder block's slide (see `counterShiftY`). */
function GapShiftedTrackBlock({
  gutterDrag,
  folderId = null,
  ...block
}: Omit<ComponentProps<typeof SortableTrackBlock>, "shiftY" | "counterShiftY"> & {
  gutterDrag: GutterDragStore
  folderId?: string | null
}) {
  const shift = useGutterGapShift(gutterDrag, block.id)
  const folderShift = useGutterGapShift(gutterDrag, folderId)
  return (
    <SortableTrackBlock
      {...block}
      shiftY={shift - folderShift}
      counterShiftY={folderId == null ? undefined : folderShift}
    />
  )
}

function LaneLabel({
  name,
  sub,
  dot,
  hueVars,
  trailing,
  subSlot,
  reorder,
  folder,
  indented: restingIndent,
  dragIndent,
  renaming,
  selected,
  onRowClick,
  collapsed,
  mix = false,
  dimmed = false,
  className,
  ...rest
}: {
  /** AQU-2664 (board 74): the row carries the mix strip (M | S, fader, ≈),
   *  so it takes Logic's spacing: 6px between the parts, 8px / 6px inside. */
  mix?: boolean
  /** AQU-2664: the track is muted — its name and kind at 55%. */
  dimmed?: boolean
  name: string
  sub: string
  /** Drawn on the sublabel's line instead of `sub`, and gated the same way
   *  (gone in short rows and in the collapsed strip). Sam, Oct 5: the Source
   *  audio lane's "Sound: Video ▾" pill lives here, because on the name's line
   *  beside the speaker it cut "Source audio" down to "Sour…". */
  subSlot?: ReactNode
  dot: string
  /**
   * AQU-646 stage 7: the row's hue, as inherited custom properties.
   *
   * EVERY row has one now — the derived rows' fixed colours went through the
   * same vocabulary as the pickable ones, so the gutter reads as one system.
   * Absent only for a folder, which is a heading rather than a track.
   */
  hueVars?: Record<string, string>
  trailing?: ReactNode
  reorder?: LaneLabelReorder
  /** AQU-646 stage 2: this row's name is being edited in place. */
  renaming?: { onCommit(name: string): void; onCancel(): void }
  /** AQU-646 stage 2b: this track is in the selection. A TINT AND NO RING
   *  (Sam, 2026-08-24) — the ring is the chip selection's mark, and two
   *  different selections wearing the same one would be unreadable. */
  selected?: boolean
  /** A plain click on the row, with its modifiers. Withheld while renaming —
   *  the field owns the pointer then. */
  onRowClick?(e: ReactMouseEvent<HTMLDivElement>): void

  /** AQU-646 stage 2: this row is a folder. Its dot becomes a disclosure
   *  control, because a folder's colour says nothing and its open/closed state
   *  says everything. `trackId` is carried here rather than read off `reorder`
   *  — that one is withheld from anyone who cannot reorder, and the toggle is
   *  not a reorder affordance. */
  folder?: { trackId: string; collapsed: boolean; memberCount: number; onToggle(): void }
  /** …and this row is inside one. */
  indented?: boolean
  /** Where a drag in the air would put this row, which overrides `indented`. */
  dragIndent?: { store: GutterDragStore; trackId: string }
  /** AQU-646 stage 3b: the whole gutter is collapsed to a strip, so this row
   *  keeps only the glyphs that still mean something without words. ALL ROWS
   *  TOGETHER OR NONE (Sam) — there is no per-row version of this, which is why
   *  it arrives as a plain prop off one piece of editor state rather than
   *  anything the row itself owns. */
  collapsed?: boolean
} & Omit<React.HTMLAttributes<HTMLDivElement>, "children">) {
  const t = useT()
  const indented = useGutterIndent(dragIndent, restingIndent ?? false)
  const renameRef = useRef<HTMLInputElement>(null)
  const renameFocused = useRef(false)
  const isRenaming = renaming != null
  useEffect(() => {
    if (!isRenaming) {
      renameFocused.current = false
      return
    }
    // A tick, not `autoFocus` — see the note on the input itself. The menu that
    // started this rename hands focus back to its trigger on close, and it does
    // that after the input has mounted.
    const timer = setTimeout(() => {
      renameRef.current?.focus()
      renameRef.current?.select()
    }, 0)
    return () => clearTimeout(timer)
  }, [isRenaming])
  // The same ruler the chips beside this label degrade against. Stage 3 wired
  // it for them and left the gutter rendering at full size into a clip, which
  // is why the names printed over each other at the compact end.
  const { rowH } = useRowMetrics()
  // AQU-646 stage 4b: THIS row's height, which for a folder is no longer the
  // dial's. Folders are slim fixed headings now, and every "does it fit"
  // decision below must measure the row it is actually in — gating the
  // sublabel on the global `rowH` would render two stacked lines (~30px) into
  // a 27px content box and clip the second one mid-glyph, exactly the fault
  // MIN_LABEL_SUB_H_PX exists to prevent.
  const ownRowH = folder ? folderRowHPx(rowH) : rowH
  return (
    // `overflow-hidden` because the two lines inside are fixed-size chrome and
    // the row around them is not any more: at the compact end of the vertical
    // zoom the sublabel is taller than its row, and without the clip it would
    // print across the label below it rather than being cut off by it.
    //
    // The whole row is the drag handle. A short press is still a click.
    // `role="listitem"` and deliberately NOT
    // `role="button"`: the app's
    // keyboard layer treats buttons as controls that refuse Space
    // (`spacebarShouldToggle`), so a focused label would silently kill the
    // timeline's transport key.
    <div
      // AQU-646 stage 2: `...rest` FIRST, so nothing a caller passes can
      // overwrite the row's own contract — the drag attribute, the roles, the
      // handlers. It exists because `ContextMenuTrigger` substitutes this
      // element via `render=` rather than wrapping it, which is what keeps the
      // gutter's `role="list"` owning `role="listitem"` children directly;
      // an intervening generic element breaks that ownership for assistive
      // tech. `className` is merged rather than spread, at the bottom.
      {...rest}
      // How tests and the reorder slot find the row. A data attribute and
      // not a testid, and only on the rows that can be reordered: the gutter's
      // contract is that it renders what the hardcoded rows did, and the
      // untimed strip below the tracks is not one of them.
      data-tl-track-row={reorder ? "" : undefined}
      data-tl-track-id={folder?.trackId ?? reorder?.trackId}
      role={reorder ? "listitem" : undefined}
      aria-roledescription={reorder ? t("editor.timeline.sortableTrackRole") : undefined}
      tabIndex={reorder ? 0 : undefined}
      onKeyDown={renaming ? undefined : reorder?.onKeyDown}
      onClick={renaming ? undefined : onRowClick}
      data-selected={selected ? "" : undefined}
      className={cn(
        "flex items-center gap-1 overflow-hidden border-b border-border",
        // AQU-646 stage 7: THE 4px IDENTITY BAR, from Sam's spec ("track header
        // accent"). A CLASS ON THIS ROOT, deliberately, and not a new element:
        // an accent span would become the row's `firstElementChild`, which the
        // drop-indent test reads to decide whether the CONTENT is indented, and
        // a `before:` pseudo-element would escape to the wrong ancestor because
        // this root's `relative` is withheld from anyone who cannot reorder.
        //
        // It sits AFTER `border-border`: tailwind-merge folds `border-color`
        // into the per-side groups, so a later bare border colour would wipe an
        // earlier `border-l-*`. Do not reorder these two.
        hueVars && TRACK_ACCENT_CLASS,
        // Collapsed, the two surviving glyphs sit CENTRED as a pair rather than
        // pushed to opposite walls: `justify-between` across 44px would strand
        // the dot on one edge and the speaker on the other with nothing
        // between them, which reads as two unrelated columns instead of one
        // track. The padding comes in to match — px-3 either side of a 44px
        // strip leaves 20px, which the speaker alone does not fit in.
        collapsed ? "justify-center px-1.5" : mix ? "gap-1.5 ps-2 pe-1.5" : "justify-between px-3",
        // AQU-646 stage 4b: a folder row's height is min(28, dial) — dynamic,
        // so it arrives as an inline style below rather than this class. Both
        // columns must agree byte for byte (TimelineFolderLane computes the
        // same `folderRowHPx`), or every row beneath the folder drifts out of
        // line with its own lane and takes the drag hit-testing with it.
        folder ? undefined : TL_ROW_H_CLASS,
        // Everything on this line is withheld from a user who cannot reorder,
        // down to the `relative` — the row a viewer sees is byte-for-byte the
        // row that shipped. The row itself is what the pointer drags.
        reorder && "group relative select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500",
        // 2026-08-27 (Sam): THE FOLDER ROW IS A GREY BAND, continuous across
        // both columns — TimelineFolderLane paints the same token on its half.
        // Opaque and lifted above the gutter's edge rule (z-30 over the
        // rule's z-20), which is what lets the band cover the rule's 1px and
        // run unbroken into its lane; see the rule's own comment. BEFORE the
        // lift and the selection tint, so both still win their groups — and a
        // LIFTED folder drops back under the rule (the lift's z-10 wins the z
        // group), which is today's look for every travelling row.
        folder && "relative z-30 bg-[color:var(--tl-folder-band)]",
        // The selection tint. Before `className`, so a caller can still override.
        selected && "bg-accent",
        className,
      )}
      style={{
        // AQU-646 stage 7: the hue, for the accent bar and the dot. Inherited,
        // so both read it without either being handed a colour.
        ...hueVars,
        ...(folder ? { height: `${ownRowH}px` } : undefined),
      }}
      // Collapsed, the row has no visible name — so it gets one that a pointer
      // and a screen reader can still find. `title` is the hover tooltip, which
      // is the whole recovery path for "which track is this?" without
      // expanding; `aria-label` names the listitem, which otherwise announces
      // as its speaker button alone. Both are withheld when the name is
      // actually on screen: a tooltip repeating visible text is noise, and an
      // aria-label there would override the row's real content.
      title={collapsed ? name : rest.title}
      aria-label={collapsed ? name : rest["aria-label"]}
    >
      {/* The indent is on the CONTENT, not the row, so the row's background
          still spans the full gutter. A member steps in past the folder's
          own name, which is what makes the nest readable. It eases on the
          rows' slide curve while this node stays mounted (a drag). A menu
          move remounts the row in its new folder, so that transition never
          runs; playTrackMove eases this element's padding instead. */}
      <div
        data-tl-track-indent=""
        className={cn(
          "flex min-w-0 flex-col gap-0.5 transition-[padding-left] duration-[180ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
          indented && !collapsed && "pl-6",
          // Board 74: the name takes what the strip leaves, at gap 1px.
          mix && !collapsed && "flex-1 gap-px",
          dimmed && "opacity-55",
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          {/* AQU-646 stage 2: a folder's disclosure control stands where every
              other row's colour dot stands, so the column of glyphs stays a
              column. A real <button>, so a press on it does not start a drag —
              the same way the speaker toggle is protected. */}
          {folder ? (
            <button
              type="button"
              data-testid={`tl-folder-toggle-${folder.trackId}`}
              aria-expanded={!folder.collapsed}
              aria-label={
                folder.collapsed
                  ? t("editor.timeline.folderExpandAria", { name })
                  : t("editor.timeline.folderCollapseAria", { name })
              }
              onClick={folder.onToggle}
              className="-ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {folder.collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          ) : (
            <span className={cn("h-1.5 w-1.5 shrink-0 rounded-sm", dot)} />
          )}
          {/* TRUNCATE, NEVER WRAP — and this was wrong at every row height, not
              just the short ones. A two-word name did not fit the old 128px
              gutter beside a grip and a dot, so it wrapped to two lines; that
              is a four-line label in a row built for two, which is most of what
              made the compact end overflow so badly. A plain span, because the
              parity test matches `span.font-semibold` and this one must not.
              (Stage 3b took the expanded gutter to 240px, which is what
              actually FIXED that name — but the truncate stays: a user can call
              a track anything, and there is no width that fits every name.) */}
          {collapsed ? null : renaming ? (
            // AQU-646 stage 2: renaming in place, and the INPUT REPLACES ONLY
            // THE NAME SPAN — the row's own root element is untouched. That is
            // deliberate: `beginTrackDrag` counts `[data-tl-track-row]`
            // elements and bails when the count disagrees with the rendered
            // rows, so swapping the row's root for an editor would kill
            // dragging for every OTHER row while one was being renamed, with
            // no error to say why.
            <input
              ref={renameRef}
              data-testid={`tl-track-rename-${folder?.trackId ?? reorder?.trackId ?? name}`}
              defaultValue={name}
              aria-label={name}
              // The blur guard, and it is fixing a REAL bug rather than a test
              // artefact. The rename is started from a menu item, and Base UI
              // restores focus to the menu's trigger when the menu closes —
              // which lands AFTER this input mounts. With `autoFocus` and an
              // unguarded `onBlur`, the sequence was: input focuses, menu
              // hands focus back to the row, input blurs, and the commit fires
              // with the untouched name before the user has typed a character.
              // The field vanished the instant it appeared.
              //
              // So focus is deferred by a tick (past the menu's restoration,
              // exactly as the file sidebar's rename does it) and the commit is
              // withheld until the field has actually held focus.
              onFocus={() => { renameFocused.current = true }}
              // The row is a drag handle and a key target; neither should see
              // the typing.
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === "Enter") renaming.onCommit(e.currentTarget.value)
                else if (e.key === "Escape") renaming.onCancel()
              }}
              // Clicking away KEEPS the edit, matching the file sidebar's
              // rename and every other in-place editor in the app. Losing a
              // typed name to a stray click is the worse mistake — Escape is
              // right there and says "throw it away" unambiguously.
              onBlur={(e) => { if (renameFocused.current) renaming.onCommit(e.currentTarget.value) }}
              // A name keeps its own direction inside the left-to-right grid
              // (AQU-2340): an Arabic name is typed and read right to left.
              dir="auto"
              className="min-w-0 flex-1 rounded-sm border border-input bg-background px-1 py-0 text-xs font-semibold outline-none focus:ring-1 focus:ring-sky-500"
            />
          ) : (
            <span dir="auto" className="truncate">{name}</span>
          )}
        </span>
        {/* The sublabel is the first thing to go as the row shrinks — see
            MIN_LABEL_SUB_H_PX — and it is gone outright when the gutter is a
            strip, where even the NAME does not fit. */}
        {!collapsed && ownRowH >= MIN_LABEL_SUB_H_PX && (
          subSlot ?? <span dir="auto" className="truncate text-[10px] text-muted-foreground">{sub}</span>
        )}
      </div>
      {/* ONE FLEX CHILD, NOT A FRAGMENT'S WORTH.
          `trailing` carries the speaker AND the `⋯`, and a fragment spreads
          them into the row's flex as two separate children — so
          `justify-between` put its free space BETWEEN them and the speaker
          drifted to wherever the name's width left it. Sam, 2026-08-24:
          "differently named tracks are leading to differently aligned
          mute/unmute buttons." Wrapped, the pair is a single child pinned to
          the right wall, and every row's speaker lands in one column. */}
      {trailing && <span className={cn("flex shrink-0 items-center", mix && !collapsed ? "gap-1.5" : "gap-0.5")}>{trailing}</span>}
    </div>
  )
}

// How this build DRAWS each kind: the sublabel under the name, the colour of
// the dot beside it, and whether the row carries a speaker button (with the
// name that button uses for the thing it mutes).
//
// Deliberately not part of the persisted track contract in lib/timeline/tracks.
// That contract is data — it syncs between clients, outlives this build, and a
// client that has never seen a kind still has to store it faithfully. A zinc
// dot and the words "text · reading" are this build's rendering of a kind, and
// a later one is free to draw the same track completely differently without
// anybody migrating anything.
const TRACK_RENDER: Record<
  TrackKind,
  {
    sub: string
    dot: string
    /** AQU-646 stage 3: a SLOT, not one of two fixed names — every audio track
     *  can be muted now, and an added track's key is its own id, which only the
     *  track knows. Null here means "this kind has nothing to mute"; the gutter
     *  fills in the per-track answer. */
    audibilityKey: string | null
    speakerName: string
  }
> = {
  // No speaker button: the Subtitles row makes no sound to mute.
  "source-subtitles": { sub: "text · reading", dot: TRACK_DOT_CLASS, audibilityKey: null, speakerName: "" },
  // The speaker button publishes into the play queue, which can only reach the
  // queue's OWN elements — so it belongs to this row only while the row is an
  // imported recording's dialogue. Stage 2: on a subtitle file this row draws
  // the audio VTT's cues, which are text and make no sound at all, and the
  // film's soundtrack is silenced from the video pane's own header instead
  // (see the gutter below, which withholds the button in that arrangement).
  "source-audio": { sub: "original speech", dot: TRACK_DOT_CLASS, audibilityKey: "source", speakerName: "source audio" },
  // Emerald like the dub row beneath it — same side of the file — but pale, so
  // the two subtitle-shaped rows are never mistaken for each other at a glance.
  "target-subtitles": { sub: "text · translated", dot: TRACK_DOT_CLASS, audibilityKey: null, speakerName: "" },
  "target-audio": { sub: "takes · generated", dot: TRACK_DOT_CLASS, audibilityKey: "target", speakerName: "target audio" },
  // ── The two kinds a USER makes (stage 2) ──────────────────────────────────
  // Neither carries a speaker button. A folder makes no sound of its own — the
  // tracks inside it do, and each has its own — and an added audio track holds
  // no takes until stage 3 gives it a slot, so there is nothing yet to mute.
  //
  // The `dot` here is only the FALLBACK. Added audio tracks resolve theirs
  // through the palette (track-colors.ts), which is why the derived rows'
  // entries above stay literal: source subtitles' grey and source audio's
  // aquilla blue are deliberate and not up for recolouring (Sam, 2026-08-22).
  folder: { sub: "group", dot: TRACK_DOT_CLASS, audibilityKey: null, speakerName: "" },
  audio: { sub: "takes · generated", dot: TRACK_DOT_CLASS, audibilityKey: null, speakerName: "" },
}

const NO_SUMMARY_SPANS: SummarySpan[] = []

/**
 * The colour of the dot beside a track's name.
 *
 * The kind's own dot, unless the track is one a user may recolour AND has been.
 * Source subtitles keeps its grey and source audio its aquilla blue — both are
 * statements about what those rows ARE, not unassigned defaults, and Sam has
 * ruled twice that they do not change (2026-08-22).
 */
export function TimelineEditor({
  cells,
  coreMediaUrl,
  sourceClipExtras,
  editable,
  fileId,
  onRetimeSubtitle,
  sequenceOrdered = false,
  showSources = true,
  onRetimeTarget,
  onMoveTakeRooms,
  onRetimeCue,
  virtualIsTransport = false,
  skipSilentLinesApplies,
  timingLocked = false,
  onTrimTarget,
  onCutTargets,
  onRegenerateVoice,
  onChangeVoice,
  changeVoiceStateFor,
  onTrainFromTake,
  lineVoiceFor,
  onApplyLineVoice,
  takeVoiceFor,
  onRenameTake,
  onRemoveTake,
  onVoteTake,
  onEditInStation,
  onTakeChosen,
  onTakeDeselected,
  voteStateFor,
  takeMenuRefusals,
  onHistoryResult,
  onTogglePlay,
  covered = false,
  onRequestLinkVideo,
  film,
  onAddLine,
  canAddLine,
  onRemoveLine,
  canLinkVideo = true,
  onRequestImportAudioVtt,
  onRequestImportCaptions,
  canImportCaptions = true,
  linkedVideoEmpty = null,
  onRequestAlignScript,
  canAlignScript = false,
  onRequestExtractSubtitles,
  canExtractSubtitles = true,
  subtitleCueCount = 0,
  onRequestImportCharacters,
  canImportCharacters = false,
  characterCount = 0,
  audioCharacterCount = 0,
  charactersWriting = false,
  characterDisagreements = 0,
  onReviewCharacterDisagreements,
  canCheck = true,
  targetCells,
  takeCellsFor,
  onLinkingModeChange,
  linkingModeRequest,
  onCueActivated,
  cueLinks,
  cueLinksFailed = false,
  cueLinksPending = false,
  onToggleCueLink,
  canImportAudioVtt = true,
  hasAudioCueTrack = false,
  audioCues,
  onSeekToTime,
  onPlayFromTime,
  onScrubStart,
  onScrubEnd,
  onOpenRecording,
  onPickGhost,
  pickedGhostIds,
  makingSpeechCellIds,
  recordingSlot = null,
  initialSelectedCellId,
  onSelectedCellChange,
  onResumePlace,
  onChipActivated,
  activateRequest,
  timingMode = "dubbing",
  onChangeTimingMode,
  hideTimingMode = false,
  timingSourceUnavailable = false,
  soundSource,
  layoutControls,
  project,
  onSelectCell,
  onSelectionChange,
  onTranscribeSections,
  session,
  audioByCellId,
  legacyMeasure,
  tracks: tracksProp = DEFAULT_TRACKS,
  textTrackCells,
  hiddenLines,
  onShowHiddenLine,
  onHiddenTracksChange,
  textTrackErrors,
  onRetryTextTrack,
  onRetimeTextTrack,
  onReorderTrack,
  onRenameTrack,
  onPromoteTrackToRows,
  onSetTrackColor,
  onSetTrackVolume,
  filmVolumeDb = 0,
  milestoneWindow = null,
  evenOut,
  trackEditing,
}: TimelineEditorProps) {
  const t = useT()
  /** Drops painted here but not yet handed to `onReorderTrack` (`orders`) or
   *  `onMoveToScope` (`scopes`). A track is in one or the other, never both. */
  const [unsavedOrders, setUnsavedOrders] = useState<{
    fileId: string
    orders: ReadonlyMap<string, number>
    scopes: ReadonlyMap<string, PendingTrackScope>
  } | null>(null)
  const tracks = useMemo(
    () => (unsavedOrders?.fileId === fileId
      ? applyPendingScopes(applyPendingOrders(tracksProp, unsavedOrders.orders), unsavedOrders.scopes)
      : tracksProp),
    [tracksProp, unsavedOrders, fileId],
  )
  const folderTracks = useMemo(() => tracks.filter((tr) => tr.kind === "folder"), [tracks])
  const audioFirst = timingMode === "audioFirst"
  // AQU-646 stage 6B: the two masters that fire takes through the overlay pool
  // — and therefore honour their trims. See the lane's `masterHonorsTrims`.
  const masterHonorsTrims = Boolean(coreMediaUrl) || virtualIsTransport
  // The zoom asked for. What is drawn is `pxPerSec`, held under the ceiling
  // a file of this length allows.
  const [chosenPxPerSec, setPxPerSec] = useState(() => loadZoom(fileId))
  // Stage 3: the OTHER zoom. Every row container and every chip box reads these
  // three numbers through CSS custom properties on the root below, so one state
  // value resizes the gutter, four lanes and everything drawn on them at once —
  // there is no second copy of the geometry to fall out of step.
  const [rowH, setRowH] = useState(() => loadRowHeight(fileId))
  // AQU-646 stage 3b: the gutter is a strip or it is fully expanded, for EVERY
  // row at once. One boolean, held here rather than in the rows, because "they
  // would all do so at once" (Sam) is the requirement — a per-row version of
  // this would not be a smaller feature, it would be a different one.
  const [gutterCollapsed, setGutterCollapsed] = useState(() => loadGutterCollapsed(fileId))
  const rowMetrics = useMemo<RowMetrics>(
    () => ({ rowH, chipH: chipHeightPx(rowH), chipPad: chipPadPx(rowH) }),
    [rowH],
  )
  // Dismissal is per-visit on purpose: while unmeasured takes remain, the
  // notice returns next time the timeline mounts — quiet, but not forgotten.
  // It is keyed by FILE because this component is not remounted on a file
  // switch (same subtree, no key), so a bare boolean would have silenced the
  // notice for every other file in the session.
  const [measureDismissedFor, setMeasureDismissedFor] = useState<string | null>(null)
  const measureNoteDismissed = measureDismissedFor === fileId
  const online = useOnline()
  const batchProgress = useBatchProgress()
  // Stage 2: the queue's store is the single source of truth for muting, shared
  // with the video pane's header button. This is a read; every write goes
  // through toggleAudibility, which merges against the store.
  const audibility = useQueueAudibility()
  // AQU-2264: a preference that follows the person, shared with
  // Preferences → Recording, so a change in either place shows in both.
  const snapOn = usePersonPref(timelineSnapPref)
  // AQU-1767: the blade. Personal and per-session — a tool in your hand, not a
  // setting — and off whenever cutting is not possible here.
  const [bladeOn, setBladeOn] = useState(false)
  // AQU-2585: names the reason the corner ⋯'s blade item opens from its (i).
  const bladeReasonId = useId()
  // AQU-1767 (Sam, 2026-10-14): the take a click selected — a line on one
  // track. S splits it at the playhead. It lapses the moment the selected line
  // is a different one, and a click on a card or row drops it.
  const [selectedTake, setSelectedTake] = useState<{ cellId: string; slot: string } | null>(null)
  const history = useHistoryView()
  // AQU-646 stage 2: which folders this person has closed, on THIS file.
  // Personal state — folder membership syncs, but whether a folder is open is
  // where somebody is looking, and syncing that would fold a collaborator's
  // timeline up under them while they worked.
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(() =>
    loadCollapsedFolders(fileId),
  )
  // The editor is not remounted when the sidebar moves to another file, so the
  // set has to be re-read: without this, file B would open with file A's
  // folders closed — and since the ids do not match, closed on nothing, which
  // reads as the collapse state being ignored.
  useEffect(() => {
    setCollapsedFolders(loadCollapsedFolders(fileId))
  }, [fileId])
  // AQU-1684: which tracks this person has hidden on THIS file — the same
  // personal, per-file, on-this-device state as folder collapse (Sam's
  // decision), re-read on a file switch for the same reason. A hidden track
  // is not drawn and nothing is built for it: no lane, no chips, no
  // waveforms, no content-file fetch. The queue still sounds every track
  // from `tracks`, hidden or not, and mute stays the speaker's.
  const [hiddenTrackIds, setHiddenTrackIds] = useState<ReadonlySet<string>>(() => loadHiddenTracks(fileId))
  useEffect(() => {
    setHiddenTrackIds(loadHiddenTracks(fileId))
  }, [fileId])
  useEffect(() => {
    onHiddenTracksChange?.(hiddenTrackIds)
  }, [hiddenTrackIds, onHiddenTracksChange])

  /**
   * The rows to draw: the tracks, with folder members lifted under their
   * folders and closed folders' members left out.
   *
   * NOT `useMemo`, deliberately. The React Compiler is on in this project and a
   * hand-written memo makes it skip optimising the whole component (the lesson
   * from TargetAudioLane in stage 1); it memoises this for us. And the work is
   * one pass over a handful of rows, so there was never anything to save.
   *
   * BOTH COLUMNS MAP THIS ONE ARRAY. That is what makes "the gutter and the
   * lanes render the same list, in the same order" a property of the code
   * rather than a coincidence two `.map` calls have to keep agreeing on.
   */
  // The folder preview and the cross-folder gap, read by the gutter rows alone.
  // The preview only changes the indent. The row stays under the pointer,
  // and the folder write waits until the pointer comes up. The gap is the room
  // a cross-folder drag is opening while it is still in the air: which folder
  // the dragged track would land in (null = the top level) and how far each
  // other row slides to make that room. Set from the same resolution the
  // release commits, so the gap shown is the landing made.
  const [gutterDrag] = useState(createGutterDragStore)
  const setFolderPreview = gutterDrag.setPreview
  const setDragGap = gutterDrag.setGap
  // Nov 8 (the film bundle): an IMPORTED film's picture, sound and heard
  // lines are one folder at the top, named after the file
  // (lib/timeline/film-folder). It is drawn as a pinned block where the film
  // alone sat, so its Source audio row leaves the list below — the list the
  // drag code measures — and no write can ever name the folder.
  const filmKind = useMemo(() => filmKindOf(coreMediaUrl, cells), [coreMediaUrl, cells])
  // The film lane's frames, once for the editor: every column of the
  // horizontal list draws its own copy of the lane (useFilmFrames).
  const filmFrames = useFilmFrames({
    src: coreMediaUrl ?? "",
    fileId,
    projectId: project?.id,
    session,
    enabled: Boolean(coreMediaUrl),
  })
  const sharedFilmFrames = useSharedFilmFrames(filmFrames)
  // AQU-2837: iPhone and iPad, where the film's volume can't be set: Mute alone.
  const filmVolumeMuteOnly = useFilmVolumeMuteOnly()
  const filmFolder = filmFolderPlan({ filmKind, tracks, hasAudioCues: audioCues != null })
  const listedTracks = filmFolder ? filmFolder.rest : tracks
  const filmFolderOpen = filmFolder != null && !collapsedFolders.has(FILM_FOLDER_ID)
  const trackRows = buildTrackRows(listedTracks, collapsedFolders, hiddenTrackIds)

  function toggleFolder(folderId: string) {
    setCollapsedFolders((prev) => {
      const next = toggleCollapsed(prev, folderId)
      saveCollapsedFolders(fileId, next)
      return next
    })
  }

  // ── AQU-646 stage 2: track editing ────────────────────────────────────────
  /** Which track's name is being edited in place; null while none is. */
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null)
  /** The add-track dialog, which has a decision to make (what to line up with)
   *  and therefore cannot be an in-place edit the way a new folder is. */
  const [addingTrack, setAddingTrack] = useState(false)
  /** The track a delete has been asked about, held while the confirmation is
   *  open — by ID, so a collaborator's edit landing mid-question cannot leave
   *  the dialog holding a stale copy of the row. */
  const [deletingTrackIds, setDeletingTrackIds] = useState<readonly string[]>([])

  /**
   * The menu roots, one per track, created on demand and kept for the session.
   *
   * A ref rather than state: creating a handle is not a render-visible change,
   * and putting it in state would re-render the whole editor the first time
   * anybody hovered a row.
   */
  const menuHandles = useRef(new Map<string, ReturnType<typeof createMenuHandle>>())
  function menuHandleFor(trackId: string) {
    const existing = menuHandles.current.get(trackId)
    if (existing) return existing
    const created = createMenuHandle()
    menuHandles.current.set(trackId, created)
    return created
  }

  /** Is there anything to put in a track's menu at all? AQU-1684: there always
   *  is now — anyone may hide a track on their own screen, viewers included
   *  (Sam's decision), so every row has the menu; for a viewer it holds Hide
   *  alone. Before, a row with neither rename clearance nor the editing
   *  setting had no trigger, no `⋯`, nothing. */
  const canHideTracks = Boolean(fileId)
  const hasTrackMenu = Boolean(onRenameTrack || onSetTrackColor || trackEditing || onPromoteTrackToRows || canHideTracks || evenOut)
  /** AQU-2664: the tracks that hold takes Even out can act on. */
  const evenOutStates = evenOut?.states
  const evenOutTrackIds = useMemo(() => new Set(evenOutStates?.keys() ?? []), [evenOutStates])
  /** AQU-2664 (board 71B): ≈ opens on this track, or on the selection when
   *  this track is one of two or more selected. */
  function openEvenOutFrom(trackId: string) {
    if (!evenOut) return
    const chosen = selectedTrackIdSet.has(trackId) ? menuTargets(trackId).filter((tr) => evenOutTrackIds.has(tr.id)).map((tr) => tr.id) : []
    evenOut.open(chosen.length >= 2 ? chosen : [trackId], trackId)
  }
  /** AQU-2252: "Sets line lengths" — only while the file follows its
   *  recordings, where a track's takes are what set a line's length. */
  const lineLengthsAction = audioFirst ? trackEditing?.onSetLineLengths : undefined

  // ── AQU-1684: hiding tracks ───────────────────────────────────────────────
  /** The lane a primary-button press began in, until it is let go: a chip or
   *  region being dragged there. Its track may not be hidden mid-gesture. */
  const [pressedLaneTrackId, setPressedLaneTrackId] = useState<string | null>(null)
  function pressLane(trackId: string, e: ReactPointerEvent<HTMLDivElement>) {
    // A right-click (or a macOS ctrl+click) opens the menu; it is no drag.
    if (e.button !== 0 || e.ctrlKey) return
    setPressedLaneTrackId(trackId)
    const release = () => {
      setPressedLaneTrackId(null)
      window.removeEventListener("pointerup", release, true)
      window.removeEventListener("pointercancel", release, true)
    }
    window.addEventListener("pointerup", release, true)
    window.addEventListener("pointercancel", release, true)
  }
  /** Tracks that may not be hidden right now: the one the recorder is taking
   *  into and the lane a drag is under way in. */
  function busyTrackIds(): ReadonlySet<string> {
    const busy = new Set<string>()
    if (recordingSlot) busy.add(trackIdForSlot(recordingSlot))
    if (pressedLaneTrackId) busy.add(pressedLaneTrackId)
    return busy
  }
  function hideTracks(trackIds: readonly string[]) {
    const busy = busyTrackIds()
    // The row being reordered too. Its menu cannot be open mid-drag, so it is
    // checked here and not drawn: a render per lift and drop redraws every lane.
    const dragged = draggedTrackRef.current
    const hiding = trackIds.filter((id) => !busy.has(id) && id !== dragged)
    if (hiding.length === 0) return
    setHiddenTrackIds((prev) => {
      const next = new Set(prev)
      for (const id of hiding) next.add(id)
      saveHiddenTracks(fileId, next)
      return next
    })
    // Nothing stays selected, renamed or picked on a lane that is not drawn:
    // S would split a take nobody can see.
    setTrackSelection((cur) =>
      hiding.includes(cur.primaryId ?? "") || cur.extraIds.some((id) => hiding.includes(id)) ? EMPTY_SELECTION : cur,
    )
    if (renamingTrackId && hiding.includes(renamingTrackId)) setRenamingTrackId(null)
    if (selectedTake && hiding.includes(trackIdForSlot(selectedTake.slot))) setSelectedTake(null)
  }
  function showTracks(trackIds: readonly string[]) {
    setHiddenTrackIds((prev) => {
      const next = new Set(prev)
      for (const id of trackIds) next.delete(id)
      saveHiddenTracks(fileId, next)
      return next
    })
  }
  /** What "Hidden tracks" lists: hidden ones that still exist, never a folder. */
  const hiddenTracks = hiddenTracksOf(listedTracks, hiddenTrackIds)

  /**
   * AQU-646 stage 2b: which TRACKS are selected.
   *
   * A SECOND, INDEPENDENT SELECTION — it has nothing to do with the chip
   * selection above it. Clicking a track does not move the media cursor, does
   * not fill the chip strip and does not touch playback; the two are different
   * objects and the only thing they share is the fold that computes them.
   *
   * It exists to SCOPE EDITS (Sam, 2026-08-24: select several tracks, then
   * right-click to recolour or delete them at once), so it is offered exactly
   * where the menu is. On a row with no menu it would be a highlight that does
   * nothing, and stage 2's rule is that such a row stays byte-identical to the
   * one that shipped.
   */
  const [trackSelection, setTrackSelection] = useState<TimelineSelection>(EMPTY_SELECTION)
  // A file change invalidates every id in it.
  useEffect(() => {
    setTrackSelection(EMPTY_SELECTION)
    setRenamingTrackId(null)
  }, [fileId])

  /**
   * The ids a track selection may contain, in the order they are drawn.
   *
   * FOLDERS ARE EXCLUDED, and that is the whole of "folders are not tracks"
   * (Sam, 2026-08-24) expressed in one line: a folder cannot enter a selection,
   * so no bulk operation can ever be handed one, and a shift-range that spans a
   * folder simply steps over it rather than swallowing it.
   */
  const selectableTrackIds = trackRows
    .filter((row) => row.track.kind !== "folder")
    .map((row) => row.track.id)

  const selectedTrackIds = selectedIdsInOrder(trackSelection, selectableTrackIds)
  const selectedTrackIdSet = new Set(selectedTrackIds)
  // AQU-2664: the workspace's Even out window offers the selection when it is
  // opened from the file menu.
  const selectionKey = selectedTrackIds.join("\u0000")
  const reportSelection = evenOut?.selectionChanged
  useEffect(() => {
    reportSelection?.(selectionKey ? selectionKey.split("\u0000") : [])
  }, [selectionKey, reportSelection])

  /** Fold a click on a track row into the selection. */
  function selectTrack(trackId: string, mods: SelectMods | undefined) {
    setTrackSelection((current) => applySelect(current, trackId, mods, selectableTrackIds))
  }

  /** Set by a drag that actually moved, so the `click` that follows knows not
   *  to be read as a selection. Cleared by whoever reads it. */
  const trackDragMovedRef = useRef(false)

  /**
   * A plain click on a gutter row.
   *
   * A FOLDER OPENS AND CLOSES INSTEAD OF SELECTING (Sam, 2026-08-24: "folders
   * are not tracks"). The disclosure triangle already does this; the whole row
   * doing it is what makes a folder feel like a heading rather than a row you
   * failed to select.
   */
  function onTrackRowClick(rowIndex: number, e: ReactMouseEvent<HTMLDivElement>) {
    // The speaker, the `⋯`, the disclosure triangle and the rename field all
    // own their own clicks. A drag that already moved is not a click either.
    if (e.target instanceof Element && e.target.closest("button, input")) return
    if (trackDragMovedRef.current) {
      trackDragMovedRef.current = false
      return
    }
    const row = trackRows[rowIndex]
    if (!row) return
    if (row.track.kind === "folder") {
      toggleFolder(row.track.id)
      return
    }
    selectTrack(row.track.id, readTrackSelectMods(e))
  }

  /**
   * The tracks a menu opened on `trackId` should act on.
   *
   * Right-clicking a track that is NOT in the selection makes it the selection
   * first — Finder's and Logic's behaviour, and Sam's call. Without it, a menu
   * opened on one row could silently delete three others.
   */
  function menuTargets(trackId: string): TimelineTrack[] {
    if (!selectedTrackIdSet.has(trackId)) {
      const single = tracks.find((tr) => tr.id === trackId)
      return single ? [single] : []
    }
    const chosen = new Set(selectedTrackIds)
    return tracks.filter((tr) => chosen.has(tr.id))
  }

  /**
   * Would a menu opened on this row contain nothing at all? Then it must not
   * open. (Sam, 2026-08-24: "we shouldn't even have a drop down thingy show up
   * in the first place.")
   *
   * It happens for real: with several derived tracks selected there is nothing
   * to offer — Rename is single-track only, colour needs every target
   * colourable, and none of them can be deleted — so with track editing off the
   * list is empty, and an empty popup appeared over the timeline.
   *
   * ASKED WITH `menuTargets`, THE SAME FUNCTION THE MENU ITSELF USES, so the
   * question and the answer can never be about different rows. It is pure, so
   * this is safe to call while rendering.
   */
  function trackMenuEmpty(trackId: string): boolean {
    return trackMenuIsEmpty(
      trackMenuScopes({
        targets: menuTargets(trackId),
        canRename: Boolean(onRenameTrack),
        canColour: Boolean(onSetTrackColor),
        canEdit: Boolean(trackEditing),
        canPromote: Boolean(onPromoteTrackToRows),
        canHide: canHideTracks,
        canSetLengths: Boolean(lineLengthsAction),
        canMoveToFolder: Boolean(trackEditing?.onMoveToFolder),
        folders: folderTracks,
        canEvenOut: Boolean(evenOut),
        evenOutTrackIds: evenOutTrackIds,
      }),
    )
  }

  /**
   * …and the state change that makes the rule above true rather than merely
   * computed: right-clicking outside the selection MOVES the selection there
   * first, so the menu you are looking at is about the rows that are lit.
   *
   * A FOLDER CLEARS IT. Folders are not selectable, so a menu opened on one is
   * about that folder alone — leaving three tracks lit behind an open folder
   * menu would say the opposite.
   */
  function onTrackContextMenu(trackId: string) {
    const track = tracks.find((tr) => tr.id === trackId)
    if (!track || track.kind === "folder") {
      setTrackSelection(EMPTY_SELECTION)
      return
    }
    if (selectedTrackIdSet.has(trackId)) return
    setTrackSelection({ primaryId: trackId, extraIds: [] })
  }
  const deletingTracks = tracks.filter((tr) => deletingTrackIds.includes(tr.id))

  /**
   * How many recordings a delete would take with the track.
   *
   * Slot-keyed: a take belongs to the DEFAULT dub row when its slot is
   * `"recording"`, and to an added track when its slot is that track's id (see
   * the `AudioSlot` note in audio-attachments-bus).
   *
   * IT HAS TO LOOK IN TWO PLACES, and the second one is why this number was
   * wrong (stage 6D). `audioByCellId` is the ACTIVE file's audio read, but on a
   * file with an audio-cue sibling every take lives on the SIBLING's cells —
   * which reach this component already merged, as `targetCells`. Counting only
   * the active map made the confirmation say "This track has no recordings on
   * it" and then orphan them: Sam deleted two tracks on 2026-08-27 and left two
   * live, selected, unreachable takes behind in the database.
   *
   * The two sources are disjoint by construction (a cue cell is never in the
   * active file's map), so summing them cannot double-count.
   */
  function takeCountForTrack(track: TimelineTrack): number {
    if (track.kind === "folder") return 0
    const slot = slotForTrack(track.id)
    let count = 0
    // `audioByCellId`, NOT the `cells` prop: timeline cells carry no
    // attachments of their own — the per-file audio read is where they live,
    // already filtered to the live ones (`deleted = 0`) and already carrying
    // each clip's slot.
    for (const entry of audioByCellId?.values() ?? []) {
      for (const att of Object.values(entry.attachments)) {
        if (att.slot === slot) count += 1
      }
    }
    // …and the cue sibling's cells, which arrive with their audio already
    // merged onto them.
    for (const c of targetCells ?? []) {
      for (const att of Object.values(c.attachments ?? {})) {
        if (att.slot === slot) count += 1
      }
    }
    return count
  }

  // "Move to" moves rows the way a drop does: measured now, slid once the move
  // paints. `openOnLanding` is a closed destination folder, opened in the same
  // pass so the track is seen arriving instead of vanishing into it.
  const pendingTrackMove = useRef<{ snapshot: TrackMoveSnapshot; openOnLanding: string | null } | null>(null)
  function armTrackMove(trackIds: readonly string[], destinationFolderId: string | null) {
    const root = editorRef.current
    if (!root) return
    const chosen = new Set(trackIds)
    pendingTrackMove.current = {
      snapshot: snapshotTrackMove(
        root,
        tracks.filter((tr) => chosen.has(tr.id)).map((tr) => ({ id: tr.id, groupId: tr.groupId ?? null })),
      ),
      openOnLanding: destinationFolderId,
    }
  }
  useLayoutEffect(() => {
    const pending = pendingTrackMove.current
    const root = editorRef.current
    if (!pending || !root) return
    if (performance.now() - pending.snapshot.at > TRACK_MOVE_MAX_WAIT_MS) {
      pendingTrackMove.current = null
      return
    }
    if (!trackMoveLanded(pending.snapshot, tracks)) return
    const destination = pending.openOnLanding
    if (destination && collapsedFolders.has(destination)) {
      // Re-renders before paint; this effect plays the move on that pass.
      const next = new Set(collapsedFolders)
      next.delete(destination)
      saveCollapsedFolders(fileId, next)
      setCollapsedFolders(next)
      return
    }
    pendingTrackMove.current = null
    playTrackMove(root, pending.snapshot)
  }, [tracks, collapsedFolders, fileId])

  /** A "Move to" move waits for the list to settle, as a drop does. Offline it
   *  saves now, so a refusal is said while the move is still in mind. */
  function holdMenuMove() {
    if (online) armQuietSave()
    else saveUnsavedOrders()
  }

  function trackMenu(track: TimelineTrack): ReactNode {
    // Stage 2b: the menu acts on the SELECTION when the row it was opened on is
    // part of one — see `menuTargets`, which also makes an outside row the
    // selection first so the menu can never act on rows you cannot see.
    const targets = menuTargets(track.id)
    return trackMenuItems({
      targets,
      t,
      onRename: onRenameTrack ? setRenamingTrackId : undefined,
      onSetColor: onSetTrackColor,
      onPromote: onPromoteTrackToRows,
      ...(canHideTracks ? { onHide: hideTracks, busyTrackIds: busyTrackIds() } : {}),
      folders: folderTracks,
      ...(evenOut ? { evenOut: { trackIds: evenOutTrackIds, open: (ids: readonly string[]) => evenOut.open(ids, track.id) } } : {}),
      editing: trackEditing
        ? {
            onLeaveFolder: (trackIds) => {
              armTrackMove(trackIds, null)
              trackEditing.onLeaveFolder(trackIds)
              holdMenuMove()
            },
            onMoveToFolder: trackEditing.onMoveToFolder
              ? (trackIds, folderId) => {
                  armTrackMove(trackIds, folderId)
                  trackEditing.onMoveToFolder?.(trackIds, folderId)
                  holdMenuMove()
                }
              : undefined,
            onCreateFolderFrom: (trackIds) => {
              armTrackMove(trackIds, null)
              const folderId = trackEditing.onCreateFolderFrom(trackIds)
              holdMenuMove()
              // The workspace draws the new row before saving it, so the
              // field is focused as it appears, with no second gesture.
              setRenamingTrackId(folderId)
              setTrackSelection(EMPTY_SELECTION)
            },
            // Deleting really deletes — the recordings go with the track — so
            // it asks first (Sam, 2026-08-22). The menu opens the question; the
            // dialog is what calls through.
            onDelete: setDeletingTrackIds,
            onSetLineLengths: lineLengthsAction,
          }
        : undefined,
    })
  }
  const audioQuality = useAudioQualityPref()
  // Seeded by the text→media trace (AQU-646 round 3): the seed alone opens
  // the detail pane and rings the card.
  const [selectedId, setSelectedId] = useState<string | null>(() => initialSelectedCellId ?? null)
  // AQU-928: the sections selected ALONGSIDE the primary chip — purely a batch
  // scope for the transcribe row. Every rule about how a click changes this
  // lives in `applySelect`; this component only stores the two halves.
  const [extraIds, setExtraIds] = useState<readonly string[]>([])
  const [viewportPx, setViewportPx] = useState(0)
  // Follow playhead (AQU-2264): the button is a preference that follows the
  // person, remembered and shared with Preferences → Recording. A manual scroll
  // during playback lets go of the playhead for a while (`followReleased`);
  // starting playback or a deliberate jump takes it back — but only when the
  // preference is on. (It used to be one useState(true): reset on reload, and
  // turned back on by every press of play even after you turned it off.)
  const followPref = usePersonPref(timelineFollowPlayheadPref)
  const [followReleased, setFollowReleased] = useState(false)
  const follow = followPref && !followReleased
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)
  const bindScroll = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node
    setScrollEl(node)
  }, [])
  /** Horizontal offset for the ruler and the gap label. Not React state: a
   *  wheel tick must not re-render the lanes. */
  const scrollBusRef = useRef<TimelineScrollBus | null>(null)
  if (!scrollBusRef.current) scrollBusRef.current = createTimelineScrollBus()
  const scrollBus = scrollBusRef.current
  /** The clipped label column, and the div inside it that carries the vertical
   *  offset. The gutter is not scrolled by us — see `handleTrackScroll` — and
   *  when the browser scrolls it anyway `handleGutterScroll` hands the offset
   *  back to the track column (AQU-1632). */
  const gutterRef = useRef<HTMLDivElement>(null)
  const gutterInnerRef = useRef<HTMLDivElement>(null)
  /** The header strip over the names, which `revealGutterRow` keeps a focused
   *  row out from under (AQU-2236). */
  const gutterHeaderRef = useRef<HTMLDivElement>(null)
  /** Set by a keyboard move that went through, for the layout effect that
   *  reveals the moved row once the new order lands (AQU-2236). */
  const keyboardMovedRef = useRef(false)
  /** The horizontal offset this component has already reacted to. Stage 3 made
   *  the track column scroll in y as well, so a scroll event no longer implies
   *  a horizontal move — everything keyed on one has to check first. */
  const lastScrollLeft = useRef(0)
  /** Programmatic scrolls stamp this; the onScroll handler treats scroll
   *  events within 150ms of a stamp as our own, not a user disengage. */
  const lastProgrammaticScrollAt = useRef(0)
  const resumeGestureRef = useRef(false)
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** A chapter pick eases the column. The animation lasts longer than the
   *  150ms stamp, and its scroll events are still ours. */
  const smoothScrollingRef = useRef(false)
  const smoothScrollCleanupRef = useRef<(() => void) | null>(null)
  /** The restored line, and how far it sits from the left edge. A later clock
   *  change keeps that spot instead of sliding the view backward. */
  const traceHoldRef = useRef<{ id: string; at: number; offsetPx: number } | null>(null)
  const traceWatchRef = useRef(0)
  useEffect(() => {
    resumeGestureRef.current = false
    smoothScrollCleanupRef.current?.()
    smoothScrollCleanupRef.current = null
    smoothScrollingRef.current = false
    traceHoldRef.current = null
    traceWatchRef.current += 1
    return () => {
      if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current)
    }
  }, [fileId])
  const folderExitTimer = useRef<number | null>(null)
  const folderEnterTimer = useRef<number | null>(null)
  const folderEnterTarget = useRef<string | null>(null)
  const folderExitMove = useRef<((event: PointerEvent) => void) | null>(null)
  const folderExitUp = useRef<((event: PointerEvent) => void) | null>(null)
  const folderPreviewCommitted = useRef(false)
  /** The last gap painted, so a drag-over that changes nothing re-renders nothing. */
  const dragGapKey = useRef<string | null>(null)
  /** Where the pointer rested to begin the empty-folder dwell, so the folder
   *  sliding out from under a still pointer cannot cancel its own dwell. */
  const folderEnterAnchor = useRef<{ folderId: string; x: number; y: number } | null>(null)
  const folderHomeRef = useRef<{ trackId: string; folderId: string; top: number; bottom: number } | null>(null)
  /** The track in the air, so it cannot be hidden mid-drag. */
  const draggedTrackRef = useRef<string | null>(null)
  const folderPreviewRef = useRef<FolderPreview | null>(null)
  const baseRowsRef = useRef(trackRows)
  baseRowsRef.current = trackRows
  const liveTrackEditing = useRef(trackEditing)
  liveTrackEditing.current = trackEditing
  useEffect(() => () => {
    if (folderExitTimer.current != null) window.clearTimeout(folderExitTimer.current)
    if (folderEnterTimer.current != null) window.clearTimeout(folderEnterTimer.current)
    if (folderExitMove.current) document.removeEventListener("pointermove", folderExitMove.current)
    if (folderExitUp.current) document.removeEventListener("pointerup", folderExitUp.current)
  }, [])
  // The preview stays up through the write. Once the tracks themselves show
  // the same place, the indent is the row's own and the preview can go.
  useEffect(() => {
    const preview = folderPreviewRef.current
    if (!preview) return
    const track = tracks.find((item) => item.id === preview.trackId)
    if (!track) return
    const arrived = preview.kind === "enter"
      ? track.groupId === preview.folderId
      : (track.groupId ?? null) === null
    if (arrived) {
      folderPreviewRef.current = null
      setFolderPreview(null)
    }
  }, [tracks])
  /** Lane copies of each row's slide. A ref, painted onto the lane nodes:
   *  storing it in state re-rendered every time column on each pointer move. */
  const editorRef = useRef<HTMLDivElement>(null)
  const laneShiftsRef = useRef<Map<string, TrackLaneShift>>(new Map())
  const reportLaneShift = useCallback((id: string, shift: TrackLaneShift | null) => {
    const shifts = laneShiftsRef.current
    // y 0 is a real position while a drag is underway: the lane has to ease
    // back to it. Only a null report means the row is at rest again.
    if (shift == null) {
      if (!shifts.delete(id)) return
    } else {
      const current = shifts.get(id)
      if (
        current
        && current.y === shift.y
        && current.hidden === shift.hidden
        && current.transition === shift.transition
        && current.hold === shift.hold
        && current.lift === shift.lift
      ) {
        return
      }
      shifts.set(id, shift)
    }
    const root = editorRef.current
    if (root) paintLaneShifts(root, shifts)
  }, [])
  const bindLaneShift = useCallback((node: HTMLDivElement | null) => {
    if (node) paintLaneNode(node, laneShiftsRef.current)
  }, [])
  const clock = useCreatePlayheadStore()
  // AQU-1758: read (never rendered from) when a take's ⋯ opens its menu.
  const getPlayheadSec = clock.sec
  const chipStripSlot = useUiSlot("media-chip-strip")
  // Media redesign, layout: the workspace's top bar, where the tools go.
  const topToolsSlot = useUiSlot("media-top-tools")
  // Board 55, option E: the bar holds what the mock-up draws and nothing
  // more, so in it the editing tools (undo, redo, the blade) always live in
  // the timeline corner's ⋯ — History, ⌘Z / ⌘⇧Z, B and S are the quick ways.
  // Outside the media view (no bar) they stay in the tools row.
  const compactTools = Boolean(topToolsSlot)

  // AQU-646: bridge the audio play-queue into the timeline clock. Progress is
  // file-timeline seconds for imported media (one shared clip); the cellIdSet
  // guard keeps a stale singleton queue (playing another file) from hijacking
  // this timeline's playhead.
  // AQU-2253 (browser pass, Nov 9): …and following the recordings, a file with
  // an audio cue file plays its HEARD LINES (the workspace's `playbackCells`),
  // whose ids are not its subtitle lines'. Scoped to the subtitle lines alone,
  // the queue playing them read as another file's: the playhead stood where it
  // was clicked while the film, its caption and the bottom strip ran on.
  const cellIdSet = useMemo(
    () => new Set([...cells, ...recordingsLines<CellData[]>([], audioCues ? targetCells : null, audioFirst)].map((c) => c.id)),
    [cells, audioCues, targetCells, audioFirst],
  )
  // AQU-928: what "from here to there" means for a Shift-click — the file's own
  // cell order, i.e. the order the text table below shows, not lane order.
  const orderedIds = useMemo(() => cells.map((c) => c.id), [cells])
  // `queueRunning` (playing OR loading) exists because the readiness gate flips
  // playing→loading→playing at a cold verse boundary. `playing` stays STRICT
  // (the playhead's rAF interpolation must park during a gate — that's the
  // whole point), but the follow re-engage below keys on running, or every cold
  // boundary would re-yank a user who deliberately scrolled away mid-playback.
  // Two flags off the queue's STATE, and not its line. Every render here
  // redraws every mounted time column; its seconds tick ~4×/sec
  // (`TimelineTransportClock` reads them) and its line changes on every verse
  // (`TimelineCurrentChip` reads that, and each chip reads whether it is the
  // one being waited on — decision 2026-08-05, a small spinner).
  const queueActive = useQueueStateValue((state) => selectQueueStateForFile(state, cellIdSet).active)
  const queueRunning = useQueueStateValue((state) => selectQueueStateForFile(state, cellIdSet).running)
  // A definitively 404'd dub shows a missing badge.
  // AQU-2495 (review, Nov 9): by take, so one dead file marks one clip.
  const missingTakeKeys = useMissingClipTakes()
  /**
   * AQU-646 stage 5: the playhead is being dragged, so the hand owns the
   * clock. The transport writers in `TimelineTransportClock` stand down while
   * this is set: a transport's landed position is always BEHIND the pointer,
   * because the picture is being seeked on a throttle, and letting them write
   * yanked the head back to where the throttle last sampled.
   */
  const scrubbingRef = useRef(false)
  // The workspace crossing is the expensive part of a seek — it re-renders a
  // tree the size of the whole project view — so it is throttled while the
  // picture's own coalescer handles the element. Leading and TRAILING: without
  // the trailing edge the last thing the hand did might never be sent.
  const scrubSendRef = useRef<{ at: number; timer: ReturnType<typeof setTimeout> | null }>({ at: 0, timer: null })
  useEffect(() => () => { if (scrubSendRef.current.timer) clearTimeout(scrubSendRef.current.timer) }, [])
  const videoPlaying = useVideoClockPlaying()
  const outputLatencySec = useOutputLatency()
  useEffect(() => {
    // Starting playback is an explicit "watch this" — re-engage follow. Keyed
    // on running (playing OR loading) so a gate's brief "loading" dip doesn't
    // count as a fresh start.
    //
    // Round 5: EITHER transport. This was queue-only, so on a file the picture
    // drives there was no rising edge to key on — once the user scrolled away
    // or jumped, follow was released for good and pressing play never took it
    // back. The follow SCROLL below was already video-aware; only its
    // re-engagement was not, which is why the track looked half-fixed.
    if (queueRunning || videoPlaying) setFollowReleased(false)
  }, [queueRunning, videoPlaying])
  // AQU-2837: no film frames are fetched while anything plays; the Film panel
  // and the takes have the connection to themselves.
  const pauseFilmFrames = filmFrames.setPaused
  useEffect(() => {
    pauseFilmFrames(queueRunning || videoPlaying)
  }, [pauseFilmFrames, queueRunning, videoPlaying])

  // Where the open milestone's stretch of film starts, in seconds and pixels.
  // Read by the scroll and wheel handlers, which close over older renders.
  // Declared above them, and written on every render where both values are
  // worked out, further down.
  const clipRef = useRef({ startSec: 0, startPx: 0 })

  // Measure the scroll viewport before first paint + on resizes — the
  // windowing math and follow-scroll both need a real clientWidth.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    setViewportPx(el.clientWidth)
    el.style.setProperty("--tl-scroll-left", `${el.scrollLeft + clipRef.current.startPx}px`)
    scrollBus.set(el.scrollLeft, el.clientWidth)
    if (typeof ResizeObserver === "undefined") return // happy-dom
    const ro = new ResizeObserver(() => {
      setViewportPx(el.clientWidth)
      el.style.setProperty("--tl-scroll-left", `${el.scrollLeft + clipRef.current.startPx}px`)
      scrollBus.set(el.scrollLeft, el.clientWidth)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Publish THIS FILE's persisted mute preference into the store. Keyed on the
  // file and on nothing else, deliberately: seeding on any other dependency
  // would read the disk copy back over a toggle made this session, and the
  // video pane seeds the same value on its own mount — see seedAudibility.
  useEffect(() => {
    seedAudibility(fileId)
  }, [fileId])

  // Stage 3: RE-READ THE PER-FILE VIEW PREFERENCES WHEN THE FILE CHANGES.
  //
  // Both are `useState(() => load…(fileId))`, and an initialiser runs once —
  // but this component is NOT remounted on a file switch (same subtree, no
  // key), so without this the two settings Sam asked to be remembered per file
  // were in fact remembered per session: open episode 2 and it kept episode 1's
  // zoom, then wrote it back under episode 2's key the moment you touched a
  // stepper. The horizontal zoom has carried that gap since it shipped; the row
  // height would have arrived with it, and one of the pair silently behaving
  // differently from the other is exactly what reads as a bug rather than as a
  // limitation. Skipped on the first run for the file we mounted with, so a
  // freshly-mounted editor never re-renders for values it already has.
  const loadedPrefsFor = useRef(fileId)
  useEffect(() => {
    if (loadedPrefsFor.current === fileId) return
    loadedPrefsFor.current = fileId
    setPxPerSec(loadZoom(fileId))
    setRowH(loadRowHeight(fileId))
    setGutterCollapsed(loadGutterCollapsed(fileId))
  }, [fileId])

  // Writing it back. Its own effect rather than a write inside the toggle
  // handler, so the value on disk is always the value on screen — including
  // the one the line above just loaded, which a handler-only write would never
  // see. `saveGutterCollapsed` no-ops on the default, so this leaves no key
  // behind for a file nobody ever collapsed.
  useEffect(() => {
    saveGutterCollapsed(fileId, gutterCollapsed)
  }, [fileId, gutterCollapsed])

  // Round 7 (SUB-44): transport keys while the timeline is on screen.
  // Space = play/pause the QUEUE; Cmd/Ctrl+Enter = back to the very start.
  // The editor claims the app-wide audio shortcut for its lifetime so the
  // global handler (which may target a last-played single cell) yields.
  const onTogglePlayRef = useRef(onTogglePlay)
  onTogglePlayRef.current = onTogglePlay
  const onSeekToTimeRef = useRef(onSeekToTime)
  onSeekToTimeRef.current = onSeekToTime
  // AQU-2341 (review, Nov 9): covered by the search results, no key acts here.
  // The claim on Space is kept, so the playback strip and the last-played
  // clip stay stood down too: nothing plays out of sight.
  const coveredRef = useRef(covered)
  coveredRef.current = covered
  useEffect(() => {
    const releaseOverride = pushAudioShortcutOverride()
    const onKeyDown = (e: KeyboardEvent) => {
      if (coveredRef.current) return
      if (isInEditableContext(e.target)) return
      // SUB-52: the timeline holds this claim for as long as it is mounted,
      // and the recording modal opens on top of it without unmounting it —
      // so Space was starting playback here at the same time as it started
      // the recording. Stand down whenever something has claimed above us.
      if (!isTopAudioShortcutOwner(releaseOverride.owner)) return
      // FORTIFY: the shared predicate also refuses Space when focus sits on a
      // button/slider/menu item — with only the editable-context check, Space
      // on a focused control (mute button, an open dialog's default button)
      // toggled the transport underneath instead of activating the control.
      if (spacebarShouldToggle(e)) {
        e.preventDefault() // keep Space from scrolling the page
        onTogglePlayRef.current?.()
        return
      }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        // The timeline's start: a milestone's window starts at its start.
        onSeekToTimeRef.current?.(clipRef.current.startSec)
        const el = scrollRef.current
        if (el) {
          lastProgrammaticScrollAt.current = performance.now()
          el.scrollLeft = 0
          scrollBus.set(0, el.clientWidth)
        }
        setFollowReleased(false)
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      releaseOverride()
    }
  }, [])


  // AQU-2204: following its recordings, a book with no times lays its lines
  // out in order (see `timelineLanes`).
  const { subtitle, dialogue, untimed } = useMemo(() => timelineLanes(cells, timingMode), [cells, timingMode])
  // Review M4: the rows drawn now, by their audibility keys, so a soloed track
  // that is deleted or hidden is ignored rather than silencing every other row.
  // The film's pinned rows are drawn rows too: its own row carries the
  // "source" switch when the file has no Source audio recording, and its
  // folder (heading or Source audio row) always does. Left out, the film's S
  // lit and nothing went quiet (the film bundle's browser pass, Nov 27).
  const filmCarriesSourceSwitch = Boolean(coreMediaUrl) && (filmFolder != null || dialogue.length === 0)
  const drawnAudioKey = [
    ...(filmCarriesSourceSwitch ? ["source"] : []),
    ...tracks
      .filter((tr) => !hiddenTrackIds.has(tr.id))
      .map((tr) => TRACK_RENDER[tr.kind]?.audibilityKey ?? (tr.kind === "audio" ? slotForTrack(tr.id) : null))
      .filter((k): k is string => k != null),
  ].join("\u0000")
  useEffect(() => {
    setDrawnRows(drawnAudioKey ? drawnAudioKey.split("\u0000") : [])
  }, [drawnAudioKey, fileId])
  // A hidden track's captions are not laid out. The parent stops fetching
  // them; this also drops a file that was already in hand when it was hidden.
  const shownTextTrackCells = useMemo(() => {
    if (!textTrackCells || hiddenTrackIds.size === 0) return textTrackCells
    const shown = new Set(contentFileIdsOfShownTracks(tracks, hiddenTrackIds))
    const hiddenFile = tracks.some((track) => track.contentFileId && !shown.has(track.contentFileId))
    if (!hiddenFile) return textTrackCells
    const out: Record<string, CellData[]> = {}
    for (const [id, cells] of Object.entries(textTrackCells)) {
      if (shown.has(id)) out[id] = cells
    }
    return out
  }, [textTrackCells, tracks, hiddenTrackIds])
  const independentTextCells = useMemo(
    () => Object.values(shownTextTrackCells ?? {}).flat(),
    [shownTextTrackCells],
  )
  const independentTextLayout = useMemo(
    () => buildTimelineLayout("dubbing", independentTextCells, [], null),
    [independentTextCells],
  )
  // WHAT KIND OF FILE THIS IS — not what any row draws. Stage 2 killed the band
  // this flag was born for (it was `drawsSourceBand`) and kept every other
  // reader untouched, because not one of them was ever about the band: a VTT
  // timed against footage whose cells are ALL text, because deriveLanes fills
  // the dialogue lane from `medium: "media"` cells and a subtitle import makes
  // none.
  //
  // The first reader is the one that hurts. The layout's duration floor is the
  // only thing that makes the track reach the end of the FOOTAGE rather than
  // stopping after the last cue — on a 70-minute episode whose final subtitle
  // lands at 68:12, losing it makes the last four minutes unreachable on every
  // row at once, with nothing on screen to suggest they exist. It must never
  // become conditional on whether an audio VTT has been imported.
  const videoDurationSec = useVideoDurationSec(coreMediaUrl)
  const subtitleFileWithFootage = Boolean(coreMediaUrl) && dialogue.length === 0
  // AQU-2204 (board 22): how long the file comes out with each choice, so the
  // effect shows before anyone picks. Following the source: the source's own
  // end (or the film's, when it runs longer). Following the recordings: the
  // programme, laid out exactly as that choice lays it.
  // AQU-2252 (Sam, Oct 29): the file's added tracks, and which of them are
  // layers — the same answer the transport lays the file out from, so the
  // drawing, the Timing menu and the playback agree about every line.
  // Keyed on the answer, not on the tracks: renaming or recolouring a track
  // makes a new tracks array, and must not lay the whole file out again.
  // Sam, Nov 27: following the recordings an open milestone is laid out from
  // where it sits in the whole file (`windowStartSec`), as the transport lays it.
  const windowStartSec = milestoneWindow ? Math.max(0, milestoneWindow.startSec) : 0
  const programmeOriginSec = audioFirst && windowStartSec > 0 ? windowStartSec : 0
  const programmeTracksKey = JSON.stringify({ ...programmeTrackSlots(tracks), ...(programmeOriginSec > 0 ? { originSec: programmeOriginSec } : {}) })
  const programmeTracks = useMemo(
    () => JSON.parse(programmeTracksKey) as ReturnType<typeof programmeTrackSlots> & { originSec?: number },
    [programmeTracksKey],
  )
  // Group D (Nov 5): a file with an audio cue file keeps its takes on the cue
  // sheet's heard lines (`targetCells`, merged with their audio), so following
  // the recordings it is THEIR lines that are laid end to end, as the
  // transport plays them (`recordingsLines`). The subtitle cards and the
  // Source cues row stay with the film, on the film's clock.
  const recordedCells = recordingsLines(cells, audioCues ? targetCells : null, true)
  const heardLines = useMemo(
    () => (recordedCells === cells ? null : programmeLines(recordedCells).lines),
    [recordedCells, cells],
  )
  const timingLengths = useMemo(() => {
    let sourceEnd = 0
    for (const c of cells) if (hasTiming(c) && typeof c.endTime === "number") sourceEnd = Math.max(sourceEnd, c.endTime)
    const filmSec = subtitleFileWithFootage && videoDurationSec ? videoDurationSec : 0
    // AQU-1758: the same layout the transport plays and the bottom strip shows.
    const recorded = layOutProgramme(recordedCells, programmeTracks).programme
    // A length, so a milestone laid out from its window's start counts from there.
    return { dubbing: Math.max(sourceEnd, filmSec) || null, audioFirst: Math.max(0, recorded.totalSec - programmeOriginSec) || null }
  }, [cells, recordedCells, subtitleFileWithFootage, videoDurationSec, programmeTracks, programmeOriginSec])
  // The lines this file's programme is laid out from: the heard lines of an
  // audio cue file where its takes live on them, else an imported recording's
  // sections, else the subtitles.
  // AQU-2227 (review, Nov 9): the heard lines come first. With the recording's
  // sections first, a file that has both was laid out from lines holding no
  // take, and every take chip vanished following the recordings.
  const programmeCells = heardLines ?? (dialogue.length > 0 ? dialogue : subtitle)
  // SUB-53: the single answer to "where does this go on the track?". Dubbing
  // returns the pre-SUB-53 geometry verbatim; audio-first returns the laid-out
  // programme. Everything below reads positions through this.
  const layout = useMemo<TimelineLayout>(
    () =>
      buildTimelineLayout(
        timingMode,
        cells,
        // AQU-1704: Free timing on a video-less subtitle import. No media cells,
        // so the cues are the verses; export stitches them the same way.
        programmeCells,
        subtitleFileWithFootage ? videoDurationSec : null,
        // AQU-2204: following the recordings, every unrecorded line takes a
        // stand-in length from its words, timed file or not. AQU-2252: the
        // takes on the file's added tracks set their lines' lengths too, but
        // for the tracks made layers.
        { standInLenSec: standInEstimator(programmeCells), ...programmeTracks },
      ),
    [timingMode, cells, programmeCells, subtitleFileWithFootage, videoDurationSec, programmeTracks],
  )
  // AQU-2267 (Sam, Oct 29): the OTHER timing, laid out the same way. A move
  // moves a take by the same distance in both timings, each held by its own
  // limits, so the lanes need the other timing's layout to say where the take
  // lands there (lib/timeline/take-place). Built from the same lines, tracks
  // and stand-ins that timing lays the file out from when it is chosen.
  // Only a drop reads it, so it is built then: built on every change, a long
  // subtitle film followed by its source laid every line out a second time,
  // with stand-ins, on each edit.
  const getOtherLayout = useCallback((): TimelineLayout => {
    const other: AudioTimingMode = timingMode === "audioFirst" ? "dubbing" : "audioFirst"
    const lanes = timelineLanes(cells, other)
    const lines = heardLines ?? (lanes.dialogue.length > 0 ? lanes.dialogue : lanes.subtitle)
    return buildTimelineLayout(
      other,
      cells,
      lines,
      subtitleFileWithFootage ? videoDurationSec : null,
      { standInLenSec: standInEstimator(lines), ...programmeTracks },
    )
  }, [timingMode, cells, heardLines, subtitleFileWithFootage, videoDurationSec, programmeTracks])
  // The TEXT cues' regions. NOTHING RENDERS THESE ANY MORE — the band they fed
  // is gone. They survive for `addableSpans` below, i.e. for the two places that
  // ask "is there a stretch of film here with no line on it": the pencil in the
  // Subtitles row and the mic in the Target audio row. Both are questions about
  // the TEXT, which is why this still sweeps `cells` and not the audio cues.
  //
  // Gated on "no media cells", NOT on footage: a timed VTT with no video
  // linked has the same silences, and the text table already offers inserts
  // into them, so hiding the pencils here made the two surfaces disagree
  // (AQU-1068 round 4). With no footage the duration is null and the regions
  // span the cells' own extent — head and between-cue gaps, no invented tail.
  const sourceRegions = useMemo(
    () => (dialogue.length === 0 ? deriveSourceRegions(cells, videoDurationSec) : EMPTY_SOURCE_REGIONS),
    [dialogue, cells, videoDurationSec],
  )
  // The Source-audio row's own map, from the hidden sibling's cues. Same sweep,
  // a different set of boundaries: the audio VTT transcribes the film's
  // soundtrack, so its cues are misaligned with the subtitle cues by nature (on
  // episode 101, 71 of them have no text partner at all).
  const audioRegions = useMemo(
    () => deriveSourceRegions(audioCues ?? [], videoDurationSec),
    [audioCues, videoDurationSec],
  )
  // A click on a silence in that row is SEEK-ONLY now. Round 8's other half —
  // `onRevealGap`, which scrolled the text table to the lines either side and
  // pulsed them — is gone with the band, and deliberately not reconnected: it
  // found those lines by matching the gap's exact start second against the TEXT
  // region map, and these gaps come from the AUDIO map, whose boundaries do not
  // coincide with it. It would usually match nothing, and when it did match it
  // would be flashing subtitle rows around a stretch where nobody SPOKE. Two
  // tracks, conflated. (EditorTable keeps its pulseCells API for other callers.)

  // Stretches of film that no cell covers — where a line can still be added.
  // Derived from the same sweep the Source track draws, so the two can never
  // disagree about where there is room.
  //
  // Round 8, "no room, no add": the length floor is the SAME one the band uses
  // to decide whether a gap gets a chip. Without it, zooming past ~160px/s let
  // the pencil appear over a silence the row had declined to draw — an offer to
  // fill a stretch you cannot see. Both the pencil and the mic read this array,
  // so one filter covers both surfaces.
  //
  // THE SETTING IS THE SINGLE AUTHORITY (Sam, 2026-08-21). Stage 4 used to
  // hard-off all of this the moment an audio VTT was imported — on the
  // grounds that inventing a line against a finished film's cue lists means
  // nothing, and that the mic over a silence could mint a take matching NO
  // audio cue. That rule predates the project setting; once the setting
  // existed (default OFF, flippable only at maintainer), keeping the hard-off
  // underneath it made the toggle a visible no-op on every dubbing episode —
  // which is how Matt's QA found it. The stage-4 protection now lives where
  // it belongs: in the default being OFF. Turning it on is the "very active
  // decision" this project reserves for dangerous things, and ON means on.
  // Emptying this one array still closes all three surfaces at once (both
  // subtitle pencils and the empty-stretch mic); the mic over a real cue with
  // no take yet is a different affordance, comes from `emptyCells`, and stays.
  const addableSpans = useMemo(
    () =>
      // AQU-1068: no add affordance in FREE timing. Free lays takes end to end
      // on their own clock (buildProgramme), so a "silence" here is not a place
      // a cell can go — there are no gaps by construction. Gap inserts on a
      // Free-mode cue sheet still exist; they live on the text table, against
      // the SOURCE clock, which is the one that stays real in either mode.
      //
      // It also retires a latent mismatch: these slots are positioned in raw
      // file-clock seconds (TimelineLane) while audioFirst cards are placed on
      // the programme clock, so the two disagreed about where a second was.
      !canAddLine || audioFirst
        ? []
        : sourceRegions.regions
            .filter((r) => r.kind === "gap" && r.endSec - r.startSec >= MIN_ADDABLE_SPAN_SEC)
            .map((r) => ({ startSec: r.startSec, endSec: r.endSec })),
    [sourceRegions, canAddLine, audioFirst],
  )
  // Round 5: the Target-audio track's chips — one per section with dub audio.
  // AQU-646: in the VTT-plus-footage arrangement the takes hang off TEXT cells
  // — there are no media cells to hang them on — so the Target track resolves
  // them without the medium gate. Everywhere else it is exactly as before.
  // ── Linking mode (stage 4) ───────────────────────────────────────────────
  // OFF BY DEFAULT AND OFF IS THE NORMAL STATE (Sam, 2026-08-14). While it is
  // off nothing about clicking changes anywhere on the timeline — the overlays
  // are simply not rendered — which is why this is a mode and not a modifier
  // key or a special click target on the chips themselves.
  const [linkingMode, setLinkingMode] = useState(false)
  // Which chip a pairing is being made FROM, and which row it came from. A pick
  // can start on either row: from a heard line to find its subtitle, or from a
  // subtitle to find the lines that perform it.
  const [pickedLink, setPickedLink] = useState<{ id: string; side: "cue" | "text" } | null>(null)
  /**
   * A pairing waiting to be confirmed. (AQU-646, Sam 2026-08-20: "when a link
   * is broken or made, there should be a modal pop-up that asks are you
   * sure?… better safe than sorry.")
   *
   * Held HERE rather than in the overlay because both lanes' overlays funnel
   * into one `toggleLink`, so one piece of state and one dialog cover both
   * directions — and the picked chip stays picked while the question is up, so
   * cancelling leaves you exactly where you were rather than making you
   * re-pick.
   */
  const [pendingLink, setPendingLink] = useState<
    { textCellId: string; cueCellId: string; linking: boolean } | null
  >(null)
  const linkingAvailable = Boolean(onToggleCueLink && audioCues && editable && canCheck)
  // Leaving the mode must not strand a half-made pairing on screen.
  useEffect(() => {
    if (!linkingMode) {
      setPickedLink(null)
      setPendingLink(null)
    }
  }, [linkingMode])
  // The drawer's close button reaches back in here. Nonce-keyed so closing,
  // reopening and closing again all land.
  const linkingNonceRef = useRef<number | null>(null)
  useEffect(() => {
    if (!linkingModeRequest) return
    if (linkingNonceRef.current === linkingModeRequest.nonce) return
    linkingNonceRef.current = linkingModeRequest.nonce
    setLinkingMode(linkingModeRequest.on)
  }, [linkingModeRequest])
  useEffect(() => {
    if (!linkingAvailable) setLinkingMode(false)
  }, [linkingAvailable])

  // Each row states what the file HAS, and opens the dialog that owns that
  // source's verbs — so no row needs two actions. Permission is per row rather
  // than per button, which is strictly better than the buttons were: linking a
  // film is project-lead-level, while both cell-writing imports sit at the
  // source.cell.create floor.
  /**
   * The CHECK menu — reviewing, as against Sources' importing. (Sam,
   * 2026-08-18: "make a check drop down for link cues and for characters".)
   *
   * "Check links" is where the old "Link cues" button went, and it still ARMS
   * LINKING MODE rather than only opening a list. That is deliberate: the
   * drawer being open IS the mode. Because a dropdown item reads like "show me
   * a list", the drawer says in its header that linking is on — a line that is
   * present exactly while the mode is, which a toast cannot be.
   */
  const checkMenuItems = useMemo<OverflowMenuItem[]>(() => {
    const items: OverflowMenuItem[] = []
    if (linkingAvailable) {
      items.push({
        id: "check-links",
        label: linkingMode ? t("editor.timeline.menuStopLinking") : t("editor.timeline.menuCheckLinks"),
        icon: Link2,
        badge: cueLinksPending ? (
          <span className="text-[11px] text-muted-foreground">{t("editor.timeline.badgePairing")}</span>
        ) : undefined,
        onClick: () =>
          setLinkingMode((on) => {
            onLinkingModeChange?.(!on)
            return !on
          }),
      })
    }
    if (onReviewCharacterDisagreements && canCheck) {
      items.push({
        id: "check-characters",
        label: t("editor.timeline.menuCheckCharacters"),
        icon: Users,
        badge:
          characterDisagreements > 0 ? (
            <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
              {characterDisagreements}
            </span>
          ) : undefined,
        onClick: onReviewCharacterDisagreements,
      })
    }
    return items
  }, [
    linkingAvailable, linkingMode, cueLinksPending, onLinkingModeChange,
    onReviewCharacterDisagreements, characterDisagreements, canCheck,
  ])

  const sourceMenuItems = useMemo<OverflowMenuItem[]>(() => {
    const items: OverflowMenuItem[] = []
    // Why a track row is off, as the row's hover text: the row itself stays
    // clean and greyed out (Sam, Oct 5 — a badge beside "Attach captions" was
    // too many words for one row).
    const trackEditingOff = t("editor.timeline.trackEditingOffHint")
    // D#7 (import map, Nov 2): every greyed row says why, behind its (i).
    // Linking a film is a Project Lead action (role-policy `file.video.set`);
    // the other sources are the Maintainer's (ProjectWorkspace's
    // `canManageSources`).
    const filmLeadOnly = t("editor.timeline.sourcesFilmLeadOnly")
    // Board 55, option E: with a film linked, the menu opens with it — its
    // name, Change, Hide or Show — and the other sources follow under their
    // own heading.
    if (film && coreMediaUrl) {
      // A film already linked keeps its controls whatever the project's
      // "film and sources" setting says (AQU-1758, Sam's decision 7), so it
      // can still be shown and hidden; the other sources follow the setting.
      items.push({ id: "film-name", type: "label", label: film.name })
      if (onRequestLinkVideo) {
        items.push({
          id: "film-change", label: t("editor.dock.filmChange"), icon: Link2,
          disabled: !canLinkVideo, disabledReason: filmLeadOnly,
          testId: "top-film-change", onClick: onRequestLinkVideo,
        })
      }
      items.push(film.showing
        ? { id: "film-hide", label: t("editor.dock.filmHide"), icon: EyeOff, testId: "top-film-hide", onClick: film.onHide }
        : { id: "film-show", label: t("editor.dock.filmShow"), icon: Film, testId: "top-film-show", onClick: film.onShow })
      items.push({ id: "sources-heading", type: "label", label: t("editor.timeline.sourcesMenu") })
    }
    // AQU-1758 (Sam's decision 7): everything else in Sources is behind the
    // project's "film and sources" setting.
    if (!showSources) return items.filter((item) => item.id !== "sources-heading")
    if (film && coreMediaUrl) {
      // The film's rows are above.
    } else if (onRequestLinkVideo) {
      items.push({
        id: "film",
        label: t("editor.timeline.menuFilm"),
        icon: Film,
        disabled: !canLinkVideo,
        disabledReason: filmLeadOnly,
        badge: (
          <span className="text-[11px] text-muted-foreground">
            {coreMediaUrl ? t("editor.timeline.badgeLinked") : t("editor.timeline.badgeNotLinked")}
          </span>
        ),
        onClick: onRequestLinkVideo,
      })
    }
    if (onRequestImportAudioVtt) {
      items.push({
        id: "audio-cues",
        label: t("editor.timeline.menuAudioCues"),
        icon: AudioLines,
        disabled: !canImportAudioVtt,
        disabledReason: t("editor.timeline.sourcesCuesMaintainerOnly"),
        badge: (
          <span className="text-[11px] text-muted-foreground">
            {hasAudioCueTrack
              ? t("editor.timeline.badgeImportedCount", { count: audioCues?.length ?? 0 })
              : t("editor.timeline.badgeNotImported")}
          </span>
        ),
        onClick: onRequestImportAudioVtt,
      })
    }
    if (onRequestImportCaptions) {
      items.push({
        id: "caption-track", label: t("importExport.captionTrack.attach"),
        icon: ClipboardCheck, disabled: !canImportCaptions,
        disabledReason: trackEditingOff,
        onClick: onRequestImportCaptions,
      })
    }
    if (onRequestAlignScript) {
      items.push({
        id: "align-script", label: t("importExport.scriptAlignment.align"),
        icon: ClipboardCheck, disabled: !canAlignScript,
        disabledReason: trackEditingOff,
        onClick: onRequestAlignScript,
      })
    }
    // AQU-1139: between the film and the characters, because that is the order
    // the work happens in — the clip arrives, then its words, then who says
    // them. The badge is the state that decides whether the row is worth
    // clicking: a file that already has its cues needs no extraction.
    if (onRequestExtractSubtitles) {
      items.push({
        id: "subtitles",
        label: t("editor.timeline.laneSubtitle"),
        icon: Captions,
        disabled: !canExtractSubtitles || subtitleCueCount > 0,
        disabledReason: subtitleCueCount > 0
          ? t("editor.timeline.sourcesSubtitlesAlreadyIn")
          : t("editor.timeline.sourcesSubtitlesMaintainerOnly"),
        badge: (
          <span className="text-[11px] text-muted-foreground">
            {subtitleCueCount > 0
              ? t("editor.timeline.badgeImportedCount", { count: subtitleCueCount })
              : t("editor.timeline.badgeNotImported")}
          </span>
        ),
        onClick: onRequestExtractSubtitles,
      })
    }
    if (onRequestImportCharacters) {
      items.push({
        id: "characters",
        label: t("editor.timeline.charactersTitle"),
        icon: Users,
        disabled: !canImportCharacters,
        disabledReason: t("editor.timeline.sourcesCharactersMaintainerOnly"),
        badge: charactersWriting ? (
          <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <Spinner className="h-3 w-3" /> {t("common.saving")}
          </span>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            {characterCount === 0 && audioCharacterCount === 0
              ? t("editor.timeline.badgeNotImported")
              : characterCount > 0 && audioCharacterCount > 0
                ? t("editor.timeline.badgeCharactersBoth", {
                    subtitle: t("editor.timeline.badgeCharactersSubtitle", { count: characterCount }),
                    heard: t("editor.timeline.badgeCharactersHeard", { count: audioCharacterCount }),
                  })
                : characterCount > 0
                  ? t("editor.timeline.badgeCharactersSubtitle", { count: characterCount })
                  : t("editor.timeline.badgeCharactersHeard", { count: audioCharacterCount })}
          </span>
        ),
        onClick: onRequestImportCharacters,
      })
    }
    // A heading with nothing under it says nothing.
    if (items.at(-1)?.id === "sources-heading") items.pop()
    return items
  }, [
    film, showSources, onRequestLinkVideo, canLinkVideo, coreMediaUrl,
    onRequestImportAudioVtt, canImportAudioVtt, hasAudioCueTrack, audioCues?.length,
    onRequestImportCaptions, canImportCaptions, t,
    onRequestAlignScript, canAlignScript,
    onRequestExtractSubtitles, canExtractSubtitles, subtitleCueCount,
    onRequestImportCharacters, canImportCharacters, characterCount, audioCharacterCount,
    charactersWriting,
  ])

  /**
   * Is there anything in Sources this person can actually do?
   *
   * All three entries — the film, the audio cues, the character sheets — are
   * project SETUP, and as of 2026-08-18 all three are gated at project lead on
   * the server. For the translators and dubbers who receive the file that
   * leaves a button opening onto three greyed-out rows, which reads as "you're
   * missing something" rather than "this isn't yours". Sam: "you could also
   * totally just hide the sources drop-down button."
   *
   * Hidden only when NOTHING in it is available — a lead who happens to lack
   * one specific permission still sees the menu, and the badges that say what
   * is already attached.
   */
  const sourcesUsable = useMemo(
    () => sourceMenuItems.some((item) => !item.disabled),
    [sourceMenuItems],
  )

  const links = cueLinks ?? EMPTY_CUE_LINK_INDEX
  // The amber "no subtitle behind this" mark exists to surface a HANDFUL of
  // genuine orphans (~10 per episode) among hundreds of paired cues. Two states
  // make it a lie and suppress it entirely:
  //  - the read FAILED: we don't know what is linked, so marking anything as
  //    unlinked would state a fact nobody has (this is exactly how a dead
  //    links table rendered as "548 confident orphans" on 2026-08-14);
  //  - NOTHING is linked: the matcher has simply never run, and a wall of
  //    amber says nothing — the notice below says the true thing instead.
  const neverPaired =
    !cueLinksPending && links.textForCue.size === 0 && (audioCues?.length ?? 0) > 0
  const suppressUnlinkedMarks = cueLinksFailed || neverPaired
  const unlinkedCueIds = useMemo(
    () =>
      suppressUnlinkedMarks
        ? new Set<string>()
        : new Set((audioCues ?? []).filter((c) => !links.textForCue.has(c.id)).map((c) => c.id)),
    [audioCues, links, suppressUnlinkedMarks],
  )
  const unlinkedTextIds = useMemo(
    () =>
      suppressUnlinkedMarks
        ? new Set<string>()
        : new Set(subtitle.filter((c) => !links.cuesForText.has(c.id)).map((c) => c.id)),
    [subtitle, links, suppressUnlinkedMarks],
  )
  /**
   * Flip one pairing — after asking. `linking` is what it should BECOME.
   *
   * THE SINGLE CHOKE POINT for both directions and both lanes, which is why
   * the confirmation lives here rather than in either overlay: a click that
   * makes a pairing and a click that breaks one arrive at the same function.
   */
  const toggleLink = (textCellId: string, cueCellId: string) => {
    const already = (links.cuesForText.get(textCellId) ?? []).includes(cueCellId)
    setPendingLink({ textCellId, cueCellId, linking: !already })
  }
  const commitPendingLink = () => {
    if (!pendingLink) return
    onToggleCueLink?.(pendingLink.textCellId, pendingLink.cueCellId, pendingLink.linking)
    setPendingLink(null)
  }
  const cueLinkOverlay: LaneLinkOverlay | undefined = linkingMode
    ? {
        pickedId: pickedLink?.side === "cue" ? pickedLink.id : null,
        linkedIds:
          pickedLink?.side === "text"
            ? new Set(links.cuesForText.get(pickedLink.id) ?? [])
            : new Set<string>(),
        unlinkedIds: unlinkedCueIds,
        onPick: (id) => {
          if (pickedLink?.side === "text") toggleLink(pickedLink.id, id)
          else setPickedLink((p) => (p?.id === id ? null : { id, side: "cue" }))
        },
      }
    : undefined
  const textLinkOverlay: LaneLinkOverlay | undefined = linkingMode
    ? {
        pickedId: pickedLink?.side === "text" ? pickedLink.id : null,
        linkedIds:
          pickedLink?.side === "cue"
            ? new Set(links.textForCue.get(pickedLink.id) ?? [])
            : new Set<string>(),
        unlinkedIds: unlinkedTextIds,
        onPick: (id) => {
          if (pickedLink?.side === "cue") toggleLink(id, pickedLink.id)
          else setPickedLink((p) => (p?.id === id ? null : { id, side: "text" }))
        },
      }
    : undefined

  // Stage 4: when the file has audio cues, THEY are what the Target row is
  // about — one chip per heard line, on that line's own window. Their cells are
  // ordinary text cells (`medium` is never "media" — cue cells deliberately
  // read as text so they miss the media surfaces), so the resolver has to be
  // the ungated one, exactly as for a subtitle file with footage.
  // WHAT THE TARGET ROW IS ABOUT: whatever this file's units ARE. Audio cues
  // once an audio VTT is imported, the imported recording's media cells for an
  // mp3, the subtitle cues otherwise. A linked video has nothing to do with it
  // (Sam, 2026-08-14) — it used to, and that was the defect: the middle term
  // read `subtitleFileWithFootage ? subtitle : dialogue`, so a subtitle file
  // with no video fell through to `dialogue`, which a VTT import never fills,
  // and the row came up empty with every record button gone. Nothing else
  // changes: a subtitle-with-footage file has an empty dialogue lane and still
  // lands on `subtitle`, an mp3 import still lands on `dialogue`.
  const targetSource = targetCells ?? (dialogue.length > 0 ? dialogue : subtitle)
  // Always the ungated resolver now. The `medium: "media"` gate existed only to
  // stop a MIXED file putting dub chips on every subtitle cue as well as its
  // media cells — and picking the cell set above already decides that, so the
  // gate was guarding a case that can no longer arise.
  const resolveTarget = resolveTargetAudio
  // AQU-1767: ONE CHIP PER PIECE. A take cut in two is two selected pieces of
  // one group; each is drawn, moved, trimmed, approved and renamed on its own
  // (approving and renaming since decision 7), and chosen with its whole take.
  const targetAudioHidden = hiddenTrackIds.has("target-audio")
  const targetItems = useMemo<TargetAudioItem[]>(
    () => targetAudioHidden ? [] : targetSource.flatMap((c) => piecesAsItems(c, resolveTargetPieces(c))),
    [targetAudioHidden, targetSource],
  )
  // Sam, Nov 30: following the source, where a take's sample zero sits on the
  // timeline — the playhead's place for a Play selected run playing that take
  // on its own clock (`TimelineTransportClock`).
  const takeZeroSec = useCallback(
    (cellId: string, audioId: string): number | null => {
      const cell = targetSource.find((c) => c.id === cellId) ?? cells.find((c) => c.id === cellId)
      if (!cell) return null
      return layout.targetGeom(cell, cell.attachments?.[audioId], audioId)?.anchor ?? null
    },
    [targetSource, cells, layout],
  )
  // SUB-51: the complement — sections still waiting for a dub. Their empty
  // space in the Target row offers a record button on hover.
  const emptyTargets = useMemo(
    () => targetAudioHidden ? [] : targetSource.filter((c) => !resolveTarget(c)),
    [targetAudioHidden, targetSource, resolveTarget],
  )
  /**
   * The cells an ADDED track's chips line up against. (AQU-646 stage 3)
   *
   * Chosen at creation and fixed thereafter (Sam, 2026-08-22 — realigning a
   * track that already holds takes would be a migration wearing a dropdown), so
   * this is a read of what the track already said. An unset or unrecognised
   * alignment falls back to the same cells the default dub row uses, which is
   * the sensible answer and never an empty lane.
   */
  function cellsForSourceTrack(sourceTrackId: string | null | undefined): CellData[] {
    switch (sourceTrackId) {
      case "source-subtitles":
      case "target-subtitles":
        // A TAKE NEVER LANDS ON A SUBTITLE CELL WHEN THIS FILE HAS CUES, so a
        // lane drawn over the subtitle cells is permanently empty no matter how
        // much audio the track holds. That was the bug (Sam, 2026-08-24: "I
        // could record it… but then when I saved it, it just would disappear").
        //
        // The mic is redirected: `openRecordingTarget` in ProjectWorkspace
        // sends a subtitle row's recording to the CUE that performs the line,
        // through `cueLinks.cuesForText`, and the take is written against that
        // cue in the sibling file. `targetCells` is that same cue list, and its
        // own contract above is the authority we follow here — "the cells that
        // CARRY TARGET AUDIO, when that is not this file's own cells… Absent ⇒
        // takes on this file's cells". Reading it means the lane and the mic
        // can never disagree about where a take lives, which is the invariant
        // `targetItemsForTrack` is tested against.
        //
        // Note the derived Target audio row has always done exactly this — it
        // resolves over `targetSource`, which is `targetCells` when present.
        // This is an added track catching up, not a new rule.
        return targetCells ?? subtitle
      case "source-audio":
        // The same two tenants that row itself has: an imported recording's
        // dialogue split, or the audio VTT's cues.
        //
        // AQU-646 stage 6C: …AND THE CUE TENANT HAS TO BE THE MERGED LIST.
        // `audioCues` is the RAW prop — cue cells with no `attachments` and no
        // `selectedBySlot` on them — while `targetCells` is the same cells with
        // this project's audio merged in (`mergeCellsWithAudio`, in the
        // workspace). Resolving over the raw copy meant every line read as
        // empty: the mic was offered everywhere (so recording worked), the take
        // saved against the merged world through `primaryAudioHome`, and the
        // lane never drew it — a take alive and selected in the database that
        // nothing on screen could show (Sam, 2026-08-27, verified on S01E01).
        //
        // Stage 3c-1 fixed exactly this for the two subtitle arms and never
        // reached this one, which is why a SOURCE-AUDIO-aligned track was the
        // arrangement still broken. All three arms now answer with the same
        // list on a cue-linked file — which is also what lets the add-track
        // dialog collapse them to one honest option (stage 6J).
        return dialogue.length > 0 ? dialogue : (targetCells ?? audioCues ?? [])
      default:
        return targetSource
    }
  }

  /**
   * One added track's chips and its still-empty lines, resolved at ITS slot.
   *
   * The two are a strict partition of the same cell list — a line either has a
   * selected take on this track or it does not — which is what makes the hover
   * mic appear exactly where a recording is missing.
   */
  function targetItemsForTrack(track: TimelineTrack): { items: TargetAudioItem[]; empty: CellData[] } {
    const slot = slotForTrack(track.id)
    const cellList = cellsForSourceTrack(track.sourceTrackId)
    const items: TargetAudioItem[] = []
    const empty: CellData[] = []
    for (const c of cellList) {
      const pieces = resolveTargetPieces(c, slot)
      if (pieces.length > 0) items.push(...piecesAsItems(c, pieces))
      else empty.push(c)
    }
    return { items, empty }
  }

  // ── AQU-1767: cutting takes ─────────────────────────────────────────────
  // AQU-2213: cutting is offered on EVERY file, whichever clock it follows.
  // Free timing held it back only until a piece had somewhere of its own to
  // be, and it has had one since phase 4 (the programme sizes a line by all of
  // the take's pieces and the layout lays them end to end in its slot, where
  // the joined clip plays them) — an audio Bible book, which has no times and
  // so can only follow its recordings, was left unable to split at all.
  // AQU-2585: below Contributor a cut is refused (cell.audio.cut), so the
  // blade is greyed with the reason, B and S say it in the error toast, and
  // the take menu's Split here stays, greyed, with it behind its (i).
  const splitRefusal = takeMenuRefusals?.split ?? null
  const cutOffered = Boolean(onCutTargets) && editable
  const canCut = cutOffered && splitRefusal == null
  const bladeActive = bladeOn && canCut
  // AQU-1767 (Sam, 2026-10-14): S splits the SELECTED take at the PLAYHEAD,
  // and nothing else — "splitting should never take place where the mouse is
  // hovering. We have the B mode for that." No take selected, or the playhead
  // not over it: S does nothing.
  const takeSel = selectedTake && selectedTake.cellId === selectedId ? selectedTake : null
  const takeSelCellFor = (slot: string) => (takeSel?.slot === slot ? takeSel.cellId : null)
  useTakeDeselected(takeSel != null, onTakeDeselected)
  function selectedTakeCutAtPlayhead(): { cellId: string; audioId: string; atMs: number } | null {
    if (!takeSel) return null
    const sec = clock.displaySec()
    const items =
      takeSel.slot === RECORDING_SLOT
        ? targetItems
        : tracks
            .filter((tr) => tr.kind === "audio" && slotForTrack(tr.id) === takeSel.slot && !hiddenTrackIds.has(tr.id))
            .flatMap((tr) => targetItemsForTrack(tr).items)
    // A cut take is several chips on its line; the one the playhead is over.
    for (const item of items) {
      if (item.cell.id !== takeSel.cellId) continue
      const att = item.cell.attachments?.[item.audioId]
      const geom = layout.targetGeom(item.cell, att, item.audioId)
      if (!geom || geom.usingFallback || sec <= geom.start || sec >= geom.end) continue
      const atMs = (sec - geom.anchor) * 1000
      return canCutAt(att, atMs) ? { cellId: item.cell.id, audioId: item.audioId, atMs } : null
    }
    return null
  }
  const splitAtPlayheadRef = useRef(selectedTakeCutAtPlayhead)
  splitAtPlayheadRef.current = selectedTakeCutAtPlayhead
  // AQU-2703: S changes the file with one key, so it says so, with its Undo.
  // (B's cue is the Blade chip below: it follows the mode, however it was
  // turned on.)
  const announceSplitRef = useRef<() => void>(() => {})
  announceSplitRef.current = () =>
    announceShortcutAction({
      id: "timeline-split",
      title: t("editor.timeline.cueSplit"),
      undoHint: t("editor.timeline.cueUndoHint", { keys: undoKeysLabel() }),
      undoLabel: t("editor.history.undoThis"),
      onUndo: () => runHistory("undo"),
    })
  useEffect(() => {
    if (!cutOffered) return
    function onKeyDown(event: KeyboardEvent) {
      // AQU-2341 (review, Nov 9): S cut the selected take under the search results.
      if (coveredRef.current) return
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      if (isTextEntryTarget(event.target)) return
      if (event.key === "b" || event.key === "B") {
        event.preventDefault()
        if (splitRefusal) { toast.add({ type: "error", title: splitRefusal }); return }
        setBladeOn((on) => !on)
      } else if (event.key === "s" || event.key === "S") {
        const cut = splitAtPlayheadRef.current()
        if (!cut || !onCutTargets) return
        event.preventDefault()
        if (splitRefusal) { toast.add({ type: "error", title: splitRefusal }); return }
        onCutTargets([cut])
        announceSplitRef.current()
      } else if (event.key === "Escape") {
        setBladeOn(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [cutOffered, splitRefusal, onCutTargets])
  // AQU-1767 (Sam, 2026-10-14): a take's right-click menu, per track slot.
  const [renamingTake, setRenamingTake] = useState<{ cellId: string; audioId: string; label: string } | null>(null)
  // AQU-2499 (review, Nov 9): `layer`, a track made a layer (music, effects):
  // its clips are no line's voice, so Change voice is left out there.
  const takeMenuFor = (slot: string, layer = false): TakeMenuActions | undefined =>
    editable
      ? {
          ...(onOpenRecording ? { reRecord: (cellId: string) => onOpenRecording(cellId, slot) } : {}),
          ...(onRegenerateVoice ? { regenerate: (cellId: string) => onRegenerateVoice(cellId, slot) } : {}),
          ...(onChangeVoice && changeVoiceStateFor && !layer
            ? { changeVoice: (cellId: string, audioId: string) => onChangeVoice(cellId, { audioId }), changeVoiceState: changeVoiceStateFor }
            : {}),
          ...(onTrainFromTake ? { trainFromTake: onTrainFromTake } : {}),
          // The line's own voice and its take: the line's own track only.
          ...(slot === RECORDING_SLOT && lineVoiceFor && onApplyLineVoice
            ? { lineVoice: lineVoiceFor, applyLineVoice: onApplyLineVoice }
            : {}),
          ...(onRenameTake
            ? { rename: (cellId: string, audioId: string, current: string | null) => setRenamingTake({ cellId, audioId, label: current ?? "" }) }
            : {}),
          ...(onRemoveTake ? { remove: onRemoveTake } : {}),
          ...(onEditInStation ? { editInStation: onEditInStation } : {}),
          ...(onVoteTake && voteStateFor ? { vote: onVoteTake, voteState: voteStateFor } : {}),
          ...(takeMenuRefusals ? { refusals: takeMenuRefusals } : {}),
        }
      : undefined
  // Offered even when refused: the menu greys Split here with the reason.
  const cutOne = cutOffered && onCutTargets
    ? (cellId: string, audioId: string, atMs: number) => onCutTargets([{ cellId, audioId, atMs }])
    : undefined
  const runHistory = (which: "undo" | "redo") => {
    void (which === "undo" ? undoLast() : redoLast()).then((result) => {
      if (result) onHistoryResult?.(which, result)
    })
  }

  /**
   * Does this lane have anything its mute button would silence? (AQU-1682)
   *
   * Every audio lane used to draw a speaker whether or not it held anything
   * that plays, so an empty Target audio lane, or a Source audio lane on a
   * file with no sound at all, offered a mute that did nothing you could hear.
   *
   *  - Source audio: its recording's segments. A linked film's own sound is
   *    the film track's to mute (Sam, Oct 29), not this lane's.
   *  - Target audio and added tracks: at least one take on the lane.
   *
   * The caller keeps the button on a lane that is muted right now, whatever
   * this says, so a lane muted before it emptied can always be unmuted.
   */
  function laneHasSound(track: TimelineTrack): boolean {
    switch (track.kind) {
      case "source-audio":
        return dialogue.length > 0
      case "target-audio":
        return targetItems.length > 0
      case "audio":
        return targetItemsForTrack(track).items.length > 0
      default:
        return true
    }
  }

  /**
   * WHAT A NEW TRACK CAN HONESTLY LINE UP WITH. (AQU-646 stage 6J)
   *
   * Two of Sam's 2026-08-27 rulings, and both need this to live in the editor
   * rather than in the dialog, because both are about how a candidate RESOLVES
   * rather than about what kind of row it is:
   *
   *  1. Target text is never offered. It is a translation of the source, not a
   *     source of its own, so aligning recordings to it was a category error
   *     that only ever looked harmless because it lands on the same cells.
   *
   *  2. Two candidates that resolve to the SAME cells are one candidate. On a
   *     file whose source audio is linked to its source text — every BTT
   *     product — the remaining rows all answer with the heard lines, so the
   *     picker was offering a choice with no consequence. Sam: "the new tracks
   *     align with the source audio regardless of which you select." Reference
   *     equality is the whole test: `cellsForSourceTrack` hands back the very
   *     same array for every arm that redirects, so identical outcomes are
   *     identical objects and near-misses are never falsely merged.
   *
   * Source audio wins the survivor's seat when it is in the running, because
   * that is what the track is really aligned to and what its label should say.
   */
  function alignmentCandidates(): TimelineTrack[] {
    const eligible = tracks.filter(
      (track) => track.kind === "source-subtitles" || track.kind === "source-audio",
    )
    const out: TimelineTrack[] = []
    const seen = new Map<CellData[], TimelineTrack>()
    for (const track of eligible) {
      const resolved = cellsForSourceTrack(track.kind)
      // A row that resolves to nothing is not something to line up against.
      if (resolved.length === 0) continue
      const already = seen.get(resolved)
      if (already) {
        // Same cells, so the two are one option. Source audio is the honest
        // name for it — it is where the recordings actually sit.
        if (track.kind === "source-audio") {
          out[out.indexOf(already)] = track
          seen.set(resolved, track)
        }
        continue
      }
      seen.set(resolved, track)
      out.push(track)
    }
    // A file with nothing resolvable still has to offer something rather than
    // an empty picker; the subtitle row is the one every file has.
    if (out.length === 0) {
      const fallback = eligible.find((track) => track.kind === "source-subtitles") ?? eligible[0]
      if (fallback) out.push(fallback)
    }
    return out
  }

  // AQU-2253: the film track runs from 0:00 to the film's end on its own clock,
  // in both timings, so the timeline reaches at least that far: following the
  // recordings the lines can end well before the film does.
  const filmTrackSec = coreMediaUrl && videoDurationSec && videoDurationSec > 0 ? videoDurationSec : 0
  // AQU-2253 (Sam, Oct 30): an IMPORTED film is cut along its source cues
  // (lib/timeline/film-pieces). Following the recordings each line's piece
  // sits in its line's slot, laid out by the same programme the lanes and the
  // transport use, so the film lasts as long as its lines and no longer.
  // Following the source its pieces sit end to end: the one strip.
  // (`filmKind` is worked out up beside the track list, for the film's folder.)
  const filmPieces = useMemo(
    () => (audioFirst && filmKind === "imported" ? filmPiecesFor(layout.programme) : null),
    [audioFirst, filmKind, layout.programme],
  )
  // The heard lines in the film's folder, following the recordings: drawn
  // inside the pieces that show their stretch of film (cuesOnFilmPieces), as
  // copies for drawing only. Following the source they sit where they are, on
  // the film's clock, so the row's own map serves.
  //
  // NOT `useMemo`: a hand-written memo here made the React Compiler skip this
  // whole component ("existing memoization could not be preserved"). It
  // memoises these for us.
  const folderCues = filmFolder?.showCues && filmPieces ? cuesOnFilmPieces(audioCues ?? [], filmPieces) : null
  const folderCueRegions = folderCues ? deriveSourceRegions(folderCues, layout.totalSec) : null
  // Sam, Nov 27: with a milestone's window, the timeline is its stretch of
  // the film's clock: from its start (`clipStartSec`, the canvas's left edge)
  // to its last line's end, not 0:00 to the film's end. Following the
  // recordings its lines are laid out from its start, so the layout's end is
  // the window's; following the source, the last of its lines' own ends.
  // Every second below is on the film's clock; only where it is drawn starts
  // at `clipStartSec`.
  const clipStartSec = windowStartSec
  let windowEndSec = 0
  if (milestoneWindow) {
    if (audioFirst) windowEndSec = layout.totalSec
    else {
      for (const c of cells) if (typeof c.endTime === "number" && Number.isFinite(c.endTime)) windowEndSec = Math.max(windowEndSec, c.endTime)
      // The milestone's heard lines (`targetCells`, cut to it), never the
      // whole cue file, which runs to the film's end.
      for (const c of (audioCues ? targetCells : null) ?? []) if (typeof c.endTime === "number" && Number.isFinite(c.endTime)) windowEndSec = Math.max(windowEndSec, c.endTime)
      windowEndSec += TRACK_PAD_SEC
    }
  }
  const durationSec = milestoneWindow
    ? Math.max(clipStartSec, windowEndSec)
    : Math.max(layout.totalSec, independentTextLayout.totalSec, filmPieces ? 0 : filmTrackSec)
  const spanSec = durationSec - clipStartSec
  const maxPxPerSec = zoomCeiling(spanSec)
  const pxPerSec = Math.min(chosenPxPerSec, maxPxPerSec)
  const trackWidthPx = secToPx(spanSec, pxPerSec)
  const clipStartPx = secToPx(clipStartSec, pxPerSec)
  // Read by the scroll and wheel handlers, which close over older renders.
  clipRef.current = { startSec: clipStartSec, startPx: clipStartPx }
  // The film-length gap label reads the scroll on the film's clock; a new
  // window or zoom moves it with no scroll event to say so.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el) el.style.setProperty("--tl-scroll-left", `${el.scrollLeft + clipStartPx}px`)
  }, [clipStartPx])
  // A short file's timeline still runs to the edge of the view — the ruler and
  // every row's ground — rather than stopping where the file ends (Sam, Oct
  // 28). Scrolling, following and seeking still go by the file's own width.
  const canvasWidthPx = Math.max(trackWidthPx, viewportPx)
  // SUB-18: overscan the visibility window by ~240px each side so cards at the
  // edges don't pop in/out during zoom glides and fast scrolls (windowing was
  // exact-to-the-pixel, so any transient scroll/zoom mismatch blinked cards).
  const overscanSec = pxToSec(240, pxPerSec)
  // Unmeasured (tests, the commit before layout): a short prefix of the
  // track. Once the column has a width, the horizontal list owns the window
  // and this range is only the fallback.
  const viewStartSec = clipStartSec - overscanSec
  // Before the column is measured, draw a short prefix. A book is hours long;
  // drawing every card on that first commit is what keeps the page from
  // loading. Tests use short files, so they still see the whole track. The
  // measured column hands the window to the horizontal list.
  const UNMEASURED_WINDOW_SEC = 600
  const viewEndSec = clipStartSec + (viewportPx > 0
    ? pxToSec(viewportPx, pxPerSec)
    : Math.min(pxToSec(trackWidthPx, pxPerSec), UNMEASURED_WINDOW_SEC)) + overscanSec
  // Each column's seconds are on the film's clock; its pixels from the
  // canvas's left edge, so a column's origin is that edge plus its own start.
  const horizontalSlices = useMemo(
    () => (viewportPx > 0
      ? timeSlices(canvasWidthPx, pxPerSec).map((slice) => (clipStartSec > 0
        ? { ...slice, startSec: slice.startSec + clipStartSec, endSec: slice.endSec + clipStartSec }
        : slice))
      : []),
    [viewportPx, canvasWidthPx, pxPerSec, clipStartSec],
  )
  // AQU-2503 (drawing 6): where the hidden lines live, for a lead with "Show
  // hidden cells" on; none for anyone else (`hiddenLines` is not handed in).
  // Placed over the whole file, so a tab pushed aside by its neighbour sits in
  // the same place in every column; each column, and the unmeasured fallback,
  // takes the ones in its own window (`hiddenMarkersIn`).
  const hiddenMarkers = useMemo(
    () => (hiddenLines && hiddenLines.length > 0
      ? hiddenLineMarkers({
          hidden: hiddenLines,
          lines: [...(dialogue.length > 0 ? dialogue : subtitle), ...hiddenLines],
          layout,
          pxPerSec,
          viewStartSec: -Infinity,
          viewEndSec: Infinity,
        })
      : NO_HIDDEN_MARKERS),
    [hiddenLines, dialogue, subtitle, layout, pxPerSec],
  )
  // One array per window, made once per set of markers, so a column's lanes
  // see the same array on every render that does not move a hidden line.
  const hiddenMarkersByWindow = useMemo(() => {
    const out = new Map<string, readonly EmptyLineMarkerSpec[]>()
    if (hiddenMarkers.length === 0) return out
    for (const w of [{ startSec: viewStartSec, endSec: viewEndSec }, ...horizontalSlices]) {
      out.set(`${w.startSec}|${w.endSec}`, hiddenMarkersInWindow(hiddenMarkers, w.startSec, w.endSec, pxPerSec))
    }
    return out
  }, [hiddenMarkers, horizontalSlices, viewStartSec, viewEndSec, pxPerSec])
  const hiddenMarkersIn = (startSec: number, endSec: number): readonly EmptyLineMarkerSpec[] =>
    hiddenMarkersByWindow.get(`${startSec}|${endSec}`) ?? hiddenMarkersInWindow(hiddenMarkers, startSec, endSec, pxPerSec)
  // Bumps on every render of this editor, and on none of the scroll ticks.
  // Mounted columns redraw when the lanes' data changes.
  const laneEpoch = useRef(0)
  laneEpoch.current += 1
  /** Set just before a render whose only change is a dropped order painting. */
  const paintingOrderOnly = useRef(false)
  /** Each lane as last drawn, by track and time window. A render that only
   *  paints a dropped order moves these into place rather than drawing every
   *  lane again — on a long file that redraw is most of what a drop costs, and
   *  it lands on the next grab when the tracks are being sorted quickly. The
   *  columns draw in a later commit than this render, so the choice is taken
   *  here and closed over. */
  const drawnLanesRef = useRef(new Map<string, ReactNode>())
  const reuseDrawnLanes = paintingOrderOnly.current
  if (!reuseDrawnLanes) drawnLanesRef.current = new Map()
  const drawnLanes = drawnLanesRef.current
  useLayoutEffect(() => { paintingOrderOnly.current = false })
  function endSmoothScroll() {
    smoothScrollCleanupRef.current?.()
    smoothScrollCleanupRef.current = null
    smoothScrollingRef.current = false
  }

  /** True while a scroll we started is still moving the column. */
  function scrollIsProgrammatic() {
    return smoothScrollingRef.current || performance.now() - lastProgrammaticScrollAt.current < 150
  }

  function scrollTrackTo(requested: number, smooth = false) {
    const el = scrollRef.current
    if (!el) return
    // Only as far as the column can actually scroll. The browser clamps the
    // write below on its own, but when the clamped offset is the one it was
    // already at, nothing moves and no scroll event comes to correct the state
    // — a zoom on a timeline shorter than the view remembered an offset the
    // column never had, and the ruler's labels windowed out (see
    // `clampScrollLeft`).
    const left = clampScrollLeft(requested, el.scrollWidth, el.clientWidth)
    lastProgrammaticScrollAt.current = performance.now()
    endSmoothScroll()
    // A chapter pick eases, the way the text navigator eases a row into
    // place. The ruler follows the scroll events, so it stays with the chips
    // instead of jumping to the destination on the first frame.
    if (smooth && Math.abs(el.scrollLeft - left) > 1) {
      smoothScrollingRef.current = true
      const finish = () => endSmoothScroll()
      el.addEventListener("scrollend", finish)
      const backup = window.setTimeout(finish, 1200)
      smoothScrollCleanupRef.current = () => {
        el.removeEventListener("scrollend", finish)
        window.clearTimeout(backup)
      }
      el.scrollTo({ left, behavior: "smooth" })
      return
    }
    el.scrollLeft = left
    // Belt and braces for the axis test in handleTrackScroll: the scroll event
    // this write provokes already knows where we put it. (If the browser clamps
    // to a different offset the values differ, the handler runs in full, and the
    // real number wins — which is exactly what should happen.)
    lastScrollLeft.current = left
    scrollBus.set(left, el.clientWidth)
  }

  /** The reader grabbed the column. An ease still in flight stops where it is. */
  function handScrollToReader() {
    resumeGestureRef.current = true
    if (!smoothScrollingRef.current) return
    const el = scrollRef.current
    endSmoothScroll()
    if (el) el.scrollTo({ left: el.scrollLeft, behavior: "auto" })
  }

  /**
   * The one scroll handler on the track column, which owns BOTH axes now.
   *
   * The gutter transform is written FIRST and synchronously. Scroll steps run
   * before paint, so the labels land in the same frame as the rows they name;
   * routing the offset through React state instead would draw one frame of
   * labels sitting beside the wrong lanes on every wheel tick.
   *
   * Then: NOTHING ELSE HAPPENS UNLESS THE HORIZONTAL OFFSET ACTUALLY MOVED.
   * Everything below this line is about x — the visibility window, the viewport
   * measurement, and above all the follow-playhead release, which reads a manual
   * scroll as "stop following me". That is a horizontal statement. Scrolling
   * down to look at another track says nothing about whether you still want the
   * view to track playback, and without this check it would silently turn
   * following off every time.
   */
  function handleTrackScroll() {
    const el = scrollRef.current
    if (!el) return
    const inner = gutterInnerRef.current
    if (inner) inner.style.transform = `translateY(${-el.scrollTop}px)`
    if (el.scrollLeft === lastScrollLeft.current) return
    lastScrollLeft.current = el.scrollLeft
    // The film-length gap label reads this. Publishing it through React
    // re-rendered every source cue on the wheel tick.
    el.style.setProperty("--tl-scroll-left", `${el.scrollLeft + clipRef.current.startPx}px`)
    scrollBus.set(el.scrollLeft, el.clientWidth)
    // A MANUAL scroll while playback runs means "stop following me". Our own
    // programmatic scrolls fire this handler too — the 150ms stamp window
    // filters them out.
    if (clock.transportPlaying() && !scrollIsProgrammatic()) {
      setFollowReleased(true)
    }
    scheduleResumePlace()
  }

  /** The line under the middle of the view, written once the scroll settles.
   *  The column's own first layout sits at 0 and is not a place the reader
   *  chose; a gesture, or a scroll we just performed, is. */
  function scheduleResumePlace() {
    if (!onResumePlace) return
    const el = scrollRef.current
    if (!el) return
    if (scrollIsProgrammatic()) return
    if (el.scrollLeft < 1 && !resumeGestureRef.current) return
    if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current)
    const left = el.scrollLeft
    const width = el.clientWidth
    const rate = pxPerSec
    resumeTimerRef.current = setTimeout(() => {
      resumeTimerRef.current = null
      const starts: { id: string; startSec: number }[] = []
      for (const cell of cells) {
        const startSec = layout.seekSecFor(cell)
        if (startSec != null) starts.push({ id: cell.id, startSec })
      }
      const id = cellIdNearestStart(starts, clipRef.current.startSec + pxToSec(left + width / 2, rate))
      if (id) onResumePlace(id)
    }, 400)
  }

  /**
   * AQU-1632: the gutter is `overflow-hidden`, and that still makes it a
   * scrollport. Nothing scrolls it by hand — but the browser does, on its own,
   * to reveal a focused descendant: tab onto a track's ⋯ button that sits
   * below the fold and the header column slides up while the lanes beside it
   * stay put, because `handleTrackScroll` only ever reads the TRACK column's
   * scrollTop and writes the gutter's transform from it. The gutter's own
   * offset was never read back, so the two columns came apart and stayed
   * apart.
   *
   * So: take whatever the browser just did here, zero it, and hand the delta
   * to the track column instead. That column owns the vertical offset, its
   * scroll re-writes the transform, and the button the browser was trying to
   * reveal ends up on screen anyway — with its lane still beside it.
   * Horizontal is simply undone; the gutter has no x to be at.
   */
  function handleGutterScroll() {
    const gutter = gutterRef.current
    if (!gutter) return
    const { scrollTop, scrollLeft } = gutter
    if (scrollTop === 0 && scrollLeft === 0) return
    gutter.scrollTop = 0
    gutter.scrollLeft = 0
    const el = scrollRef.current
    if (el && scrollTop !== 0) el.scrollTop += scrollTop
  }

  /**
   * AQU-2236: the header covers the column's top 28px, and the browser does
   * not know that. A row up there counts as on screen, so focusing it — a
   * Shift+Tab, the rename field, a menu handing focus back to its row —
   * scrolls nothing, and the focus ring or the text being typed sits under
   * the header. `scroll-padding-top` cannot help: it only changes where the
   * browser aims, and this reveal would have to scroll the gutter UP, past the
   * 0 that `handleGutterScroll` holds it at. So the track column, which owns
   * the vertical offset, scrolls up by what the header hides of the row (or
   * by all of it, for a row above the column's top).
   *
   * Only for a focus that SHOWS (`:focus-visible`). A row focused by a click
   * draws no ring, so nothing is hidden, and sliding the row away mid-press
   * can pull its speaker or ⋯ out from under the pointer, so the click misses.
   *
   * `belowToo` also brings the row up from under the column's bottom edge. A
   * focus event must not ask for that: the browser already reveals downward,
   * and AQU-1632 hands that scroll to the track column, so doing it here as
   * well would scroll twice. A keyboard move needs it, because the moved row
   * keeps its focus and gets no focus event at all.
   */
  function revealGutterRow(target: EventTarget | null, belowToo = false) {
    const gutter = gutterRef.current
    const header = gutterHeaderRef.current
    const inner = gutterInnerRef.current
    const el = scrollRef.current
    if (!gutter || !header || !inner || !el || !(target instanceof Element)) return
    if (!target.matches(":focus-visible")) return
    // The ROW, not the control in it: a focused ⋯ alone would leave the row's
    // own top edge under the header. The drag handle sits around that row, so
    // the row is not `inner`'s own child; the name row is what has to clear
    // the header. A menu's portaled items, whose focus bubbles here through
    // React, are not in the gutter at all.
    const labeled = target.closest("[data-tl-track-row]")
    let row: Element | null = labeled && inner.contains(labeled) ? labeled : target
    if (row !== labeled) {
      while (row && row.parentElement !== inner) row = row.parentElement
    }
    if (!row || !inner.contains(row)) return
    const rect = row.getBoundingClientRect()
    const hidden = header.getBoundingClientRect().bottom - rect.top
    const below = rect.bottom - gutter.getBoundingClientRect().bottom
    if (hidden > 0) el.scrollTop -= hidden
    else if (belowToo && below > 0) el.scrollTop += below
    else return
    // Move the names NOW rather than on the scroll event, so a second look in
    // the same frame (the browser's own reveal, or this one again from the
    // focus React restores after a move) measures where the row really is.
    handleTrackScroll()
  }

  function applyZoom(next: number) {
    const z = Math.max(ZOOM_MIN, Math.min(maxPxPerSec, next))
    // AQU-646: keep an anchor stable across the zoom — the playhead when
    // following live playback, otherwise the viewport center.
    const el = scrollRef.current
    if (el && viewportPx > 0) {
      // Round 5: a video-driven follow keeps its anchor too — zooming used to
      // recentre on the viewport middle instead of the playhead.
      const followAnchor = follow && (queueActive || videoPlaying)
      const anchorSec = followAnchor ? clock.displaySec() : clipStartSec + pxToSec(el.scrollLeft + el.clientWidth / 2, pxPerSec)
      const target = Math.max(0, secToPx(anchorSec - clipStartSec, z) - (followAnchor ? viewportPx * 0.1 : viewportPx / 2))
      setPxPerSec(z)
      // Apply after React paints the new track width, or the browser clamps
      // the scroll to the old width.
      requestAnimationFrame(() => scrollTrackTo(target))
    } else {
      setPxPerSec(z)
    }
    try {
      localStorage.setItem(zoomKey(fileId), String(z))
    } catch {
      /* private mode / unavailable — zoom just won't persist */
    }
  }

  /**
   * The vertical zoom's `applyZoom`, and deliberately the plainer of the two:
   * there is no anchor to keep, no re-scroll to schedule.
   *
   * `applyZoom` needs that dance because changing px/sec rewrites the track's
   * WIDTH, which invalidates the scroll offset it is measured in — the browser
   * would clamp it to the old width and the time under the cursor would jump.
   * Row height only ever makes the stack taller or shorter; every existing
   * scrollTop stays a legal scrollTop (the browser clamps a now-too-large one
   * for us and emits the scroll event that re-syncs the gutter), and nothing
   * horizontal moves at all. Adding an anchor here would be motion for its own
   * sake.
   */
  /** Commit a height without disturbing the pinch accumulator. */
  function commitRowHeight(next: number) {
    const h = clampRowHeight(next)
    setRowH(h)
    try {
      localStorage.setItem(rowHeightKey(fileId), String(h))
    } catch {
      /* private mode / unavailable — the height just won't persist */
    }
  }

  /** The stepper's entry point, and anything else that sets a height outright:
   *  commit it AND re-seat the pinch accumulator, so a pinch begun after a
   *  button press carries on from what the button did rather than from wherever
   *  the last pinch happened to stop. */
  function applyRowHeight(next: number) {
    rowHTargetRef.current = clampRowHeight(next)
    commitRowHeight(next)
  }

  /** Where the pointer is, in the same frame the collision rect is measured. */
  function trackPointer(event: DragOverEvent | DragMoveEvent | DragEndEvent): { y: number; overTop: number; overHeight: number; activeHeight: number } | null {
    const rect = event.over?.rect
    const start = event.activatorEvent
    if (!rect || !(start instanceof MouseEvent)) return null
    return {
      y: start.clientY + event.delta.y,
      overTop: rect.top,
      overHeight: rect.height,
      activeHeight: event.active.rect.current.initial?.height ?? 0,
    }
  }

  function resolvedTrackDrop(event: DragOverEvent | DragMoveEvent | DragEndEvent) {
    return adjustTrackDrop(trackRows, resolveTrackDrop(event.active, event.over), trackPointer(event))
  }

  /** The gap currently painted, for the top-edge retention in the handler below. */
  const dragGapRef = useRef<GutterDragGap | null>(null)

  function clearDragGap() {
    dragGapRef.current = null
    if (dragGapKey.current == null) return
    dragGapKey.current = null
    setDragGap(null)
  }

  /** The first gutter row's top WITHOUT its gap slide — where the column
   *  actually starts, however far its first row is currently displaced. */
  function firstRowLayoutTop(): number | null {
    const slot = gutterInnerRef.current?.querySelector("[data-reorderable]")
    if (!(slot instanceof HTMLElement)) return null
    const rect = slot.getBoundingClientRect()
    if (typeof DOMMatrixReadOnly !== "function") return rect.top
    const shifted = new DOMMatrixReadOnly(getComputedStyle(slot).transform).m42
    return rect.top - (Number.isFinite(shifted) ? shifted : 0)
  }

  /**
   * Open the gap the release would land in, while the drag is still in the
   * air. Same-scope reorders get this from the sortable already; a drag
   * crossing a folder wall got nothing, so a folder's members stood still
   * while a track was dragged in among them, and a member dragged above its
   * folder disappeared under the folder's band with the folder never moving.
   *
   * Wired to drag MOVE as well as drag over: the gap's boundary is decided
   * by which half of the hovered member the pointer is in, and that can
   * change — the track sliding between two members of a folder it has not
   * entered yet — without the hovered row ever changing.
   */
  function onTrackDragOver(event: DragOverEvent | DragMoveEvent) {
    if (!liveTrackEditing.current) { clearDragGap(); return }
    const trackId = String(event.active.id)
    // Above the whole column the collision gives up — the nearest target
    // becomes the dragged row itself, or nothing — and the answer turns
    // into a same-list drop, or a heading hit, that would clear or re-aim
    // this gap. But a release at that height still lands at the top (the
    // folder's leave preview, or the first row's slot), so a gap already
    // open at the top STAYS open: the folder at the head of the column
    // keeps the dragged track's room however far above it the pointer
    // rides, instead of sliding home the moment the pointer leaves the
    // last row's rect.
    const current = dragGapRef.current
    const start = event.activatorEvent
    const pointerY = start instanceof MouseEvent ? start.clientY + event.delta.y : null
    const top = pointerY == null ? null : firstRowLayoutTop()
    if (shouldRetainTopDragGap(current, trackId, pointerY, top)) return
    const gap = dragGapForDrop(
      baseRowsRef.current,
      resolvedTrackDrop(event),
      event.active.rect.current.initial?.height ?? rowH,
    )
    if (!gap) { clearDragGap(); return }
    const key = `${trackId}|${gap.groupId ?? ""}|${gap.boundary}`
    if (dragGapKey.current === key) return
    dragGapKey.current = key
    const next = { ...gap, trackId }
    dragGapRef.current = next
    setDragGap(next)
  }

  function clearFolderExit() {
    if (folderExitTimer.current != null) {
      window.clearTimeout(folderExitTimer.current)
      folderExitTimer.current = null
    }
    if (folderEnterTimer.current != null) {
      window.clearTimeout(folderEnterTimer.current)
      folderEnterTimer.current = null
    }
    folderEnterTarget.current = null
    if (folderExitMove.current) {
      document.removeEventListener("pointermove", folderExitMove.current)
      folderExitMove.current = null
    }
    if (folderExitUp.current) {
      document.removeEventListener("pointerup", folderExitUp.current)
      folderExitUp.current = null
    }
  }

  function openFolder(folderId: string) {
    setCollapsedFolders((prev) => {
      if (!prev.has(folderId)) return prev
      const next = new Set(prev)
      next.delete(folderId)
      saveCollapsedFolders(fileId, next)
      return next
    })
  }

  function commitFolderPreview() {
    const preview = folderPreviewRef.current
    const editing = liveTrackEditing.current
    if (!preview || !editing || folderPreviewCommitted.current) return
    folderPreviewCommitted.current = true
    if (preview.kind === "enter") {
      openFolder(preview.folderId)
      holdScopeMove(preview.trackId, preview.folderId, preview.order)
      return
    }
    holdScopeMove(preview.trackId, null, preview.order)
  }

  function showLeavePreview(edge: "above" | "below") {
    const home = folderHomeRef.current
    if (!home) return
    const current = folderPreviewRef.current
    if (current?.kind === "leave" && current.edge === edge && current.trackId === home.trackId) return
    const order = orderBesideFolder(baseRowsRef.current, home.folderId, edge)
    if (order == null) return
    const next = { kind: "leave" as const, trackId: home.trackId, folderId: home.folderId, edge, order }
    folderPreviewRef.current = next
    setFolderPreview(next)
  }

  function showEnterPreview(folderId: string) {
    const trackId = draggedTrackRef.current
    if (!trackId) return
    const current = folderPreviewRef.current
    if (current?.kind === "enter" && current.folderId === folderId && current.trackId === trackId) return
    const next = { kind: "enter" as const, trackId, folderId, edge: null, order: 0 }
    folderPreviewRef.current = next
    setFolderPreview(next)
  }

  function clearFolderPreview() {
    if (folderExitTimer.current != null) {
      window.clearTimeout(folderExitTimer.current)
      folderExitTimer.current = null
    }
    if (folderEnterTimer.current != null) {
      window.clearTimeout(folderEnterTimer.current)
      folderEnterTimer.current = null
    }
    folderEnterTarget.current = null
    if (!folderPreviewRef.current) return
    folderPreviewRef.current = null
    setFolderPreview(null)
  }

  function clearLeavePreview() {
    if (folderExitTimer.current != null) {
      window.clearTimeout(folderExitTimer.current)
      folderExitTimer.current = null
    }
    if (folderPreviewRef.current?.kind !== "leave") return
    folderPreviewRef.current = null
    setFolderPreview(null)
  }

  function clearEnterPreview() {
    if (folderEnterTimer.current != null) {
      window.clearTimeout(folderEnterTimer.current)
      folderEnterTimer.current = null
    }
    folderEnterTarget.current = null
    if (folderPreviewRef.current?.kind !== "enter") return
    folderPreviewRef.current = null
    setFolderPreview(null)
  }

  /** The top-level folder whose block, heading and open members, the pointer is on. */
  function folderRowAt(pointerY: number): TrackRow | null {
    for (const row of baseRowsRef.current) {
      if (row.depth !== 0 || row.track.kind !== "folder") continue
      const toggle = document.querySelector(`[data-testid="tl-folder-toggle-${CSS.escape(row.track.id)}"]`)
      const block = toggle?.closest("[data-reorderable]")
      if (!(block instanceof HTMLElement)) continue
      const rect = block.getBoundingClientRect()
      if (pointerY >= rect.top && pointerY <= rect.bottom) return row
    }
    return null
  }

  /** The heading the pointer is on of a folder a track goes into by resting
   *  there: an empty one, or a closed one, which opens for it. */
  function restingFolderAt(pointerY: number): string | null {
    const row = folderRowAt(pointerY)
    return row && (row.members.length === 0 || row.collapsed) ? row.track.id : null
  }

  /**
   * Leaving a folder only drops the indent. Entering an empty one only adds
   * it, after the track has rested on the heading; resting on a closed one
   * opens it, so the track can be aimed among its members. The row stays with
   * the pointer either way; the write is the pointer coming up.
   */
  function followFolderDrag(pointerX: number, pointerY: number) {
    if (!liveTrackEditing.current) return
    const restId = restingFolderAt(pointerY)
    if (restId) {
      clearLeavePreview()
      if (folderEnterAnchor.current?.folderId !== restId) {
        folderEnterAnchor.current = { folderId: restId, x: pointerX, y: pointerY }
      }
      const current = folderPreviewRef.current
      if (current?.kind === "enter" && current.folderId === restId) return
      if (folderEnterTimer.current != null && folderEnterTarget.current === restId) return
      if (folderEnterTimer.current != null) {
        window.clearTimeout(folderEnterTimer.current)
        folderEnterTimer.current = null
      }
      folderEnterTarget.current = restId
      folderEnterTimer.current = window.setTimeout(() => {
        folderEnterTimer.current = null
        const folder = baseRowsRef.current.find((row) => row.track.id === restId)
        if (folder && folder.members.length > 0) openFolder(restId)
        else showEnterPreview(restId)
      }, FOLDER_ENTER_DWELL_MS)
      return
    }
    // Resting is measured against where the pointer STOPPED, not against
    // where the folder is now: the sortable slides the folder out from under
    // a pointer that crosses its midpoint, so a still pointer soon reads as
    // "no longer over the folder" and the dwell cancelled itself before it
    // could ever fire. A pointer that has genuinely moved on cancels it.
    const anchor = folderEnterAnchor.current
    if (
      anchor
      && (folderEnterTarget.current === anchor.folderId
        || (folderPreviewRef.current?.kind === "enter" && folderPreviewRef.current.folderId === anchor.folderId))
      && Math.hypot(pointerX - anchor.x, pointerY - anchor.y) <= 8
    ) return
    folderEnterAnchor.current = null
    clearEnterPreview()

    const home = folderHomeRef.current
    if (!home) return
    // Over another open folder, the drop goes in among its members.
    const over = folderRowAt(pointerY)
    if (over && over.track.id !== home.folderId) {
      clearLeavePreview()
      return
    }
    const edge = folderDragEdge(home.top, home.bottom, pointerY)
    if (edge === "above") {
      if (folderExitTimer.current != null) {
        window.clearTimeout(folderExitTimer.current)
        folderExitTimer.current = null
      }
      showLeavePreview("above")
      return
    }
    if (edge === "below") {
      if (folderPreviewRef.current?.kind === "leave" && folderPreviewRef.current.edge === "above") clearLeavePreview()
      if (
        folderExitTimer.current != null
        || (folderPreviewRef.current?.kind === "leave" && folderPreviewRef.current.edge === "below")
      ) return
      folderExitTimer.current = window.setTimeout(() => {
        folderExitTimer.current = null
        showLeavePreview("below")
      }, FOLDER_EXIT_DWELL_MS)
      return
    }
    clearLeavePreview()
  }

  function endTrackDrag() {
    draggedTrackRef.current = null
    folderHomeRef.current = null
    folderEnterAnchor.current = null
    clearDragGap()
    clearFolderExit()
    // Unconditionally: the drag start stopped the clock for "Move to" moves
    // the workspace is holding too, and an empty save is nothing.
    armQuietSave()
  }

  /** A reorder dropped but not yet painted: see `TRACK_RELEASE_SETTLE_MS`. */
  const pendingReorder = useRef<{ timer: number; paint: () => void } | null>(null)
  /** `orderOnly`: nothing else in this batch touches the lanes. Not so for the
   *  save, which runs inside whatever click or shortcut prompted it. */
  const flushPendingReorder = useCallback((orderOnly = true) => {
    const pending = pendingReorder.current
    if (!pending) return
    pendingReorder.current = null
    window.clearTimeout(pending.timer)
    if (orderOnly) paintingOrderOnly.current = true
    pending.paint()
  }, [])
  /** Each painted drop's write, bound to the props it was dropped on (this
   *  component is not remounted on a file switch). One per track: a later drop
   *  of the same track replaces it, except that a reorder of a track whose
   *  folder move is unsaved is that move's new order. A `groupId` (null is the
   *  top level) makes it a move. See `TRACK_ORDER_SAVE_QUIET_MS`. */
  const unsavedWrites = useRef(new Map<string, {
    order: number
    groupId?: string | null
    reorder?: (trackId: string, order: number) => void
    move?: (trackId: string, groupId: string | null, order: number) => void
  }>())
  const quietSaveTimer = useRef<number | null>(null)
  const cancelQuietSave = useCallback(() => {
    if (quietSaveTimer.current == null) return
    window.clearTimeout(quietSaveTimer.current)
    quietSaveTimer.current = null
  }, [])
  /** The drops held here. The "Move to" moves the workspace holds stay put. */
  const saveDragWrites = useCallback(() => {
    flushPendingReorder(false)
    cancelQuietSave()
    const writes = [...unsavedWrites.current]
    if (writes.length === 0) return
    unsavedWrites.current.clear()
    // The parent paints each write's place in the same batch as this clear.
    for (const [trackId, place] of writes) {
      if (place.groupId !== undefined) place.move?.(trackId, place.groupId, place.order)
      else place.reorder?.(trackId, place.order)
    }
    setUnsavedOrders(null)
  }, [flushPendingReorder, cancelQuietSave])
  /** Everything waiting. "Move to" moves first: a drop held here was made
   *  after them (pressing "Move to" saves the drops before it), so it lands
   *  last and wins. */
  const saveUnsavedOrders = useCallback(() => {
    liveTrackEditing.current?.onSaveMoves?.()
    saveDragWrites()
  }, [saveDragWrites])
  /** Restarted by every drop, cancelled by every drag start. */
  const armQuietSave = useCallback(() => {
    cancelQuietSave()
    quietSaveTimer.current = window.setTimeout(saveUnsavedOrders, TRACK_ORDER_SAVE_QUIET_MS)
  }, [cancelQuietSave, saveUnsavedOrders])
  function reorderAfterSettle(trackId: string, order: number) {
    const reorder = onReorderTrack
    if (!reorder) return
    const forFileId = fileId
    // Offline, the parent refuses with a reason; say so now, not seconds later.
    const holdUnsaved = online
    flushPendingReorder()
    const timer = window.setTimeout(() => flushPendingReorder(), TRACK_RELEASE_SETTLE_MS)
    pendingReorder.current = {
      timer,
      paint: () => {
        const unsaved = unsavedWrites.current.get(trackId)
        unsavedWrites.current.set(trackId, unsaved?.groupId !== undefined ? { ...unsaved, order } : { order, reorder })
        setUnsavedOrders((current) => {
          const same = current?.fileId === forFileId
          const scopes = same ? current.scopes : new Map<string, PendingTrackScope>()
          if (scopes.has(trackId)) {
            return { fileId: forFileId, orders: current?.orders ?? new Map(), scopes: withPendingScopeOrders(scopes, [{ trackId, order }]) }
          }
          const orders = new Map(same ? current.orders : [])
          orders.set(trackId, order)
          return { fileId: forFileId, orders, scopes }
        })
        if (holdUnsaved) {
          armQuietSave()
        } else {
          paintingOrderOnly.current = false
          saveUnsavedOrders()
        }
      },
    }
  }
  /** A drop into, out of or between folders. Painted with the release, which
   *  glides the row into its new list, and saved like a reorder. */
  function holdScopeMove(trackId: string, groupId: string | null, order: number) {
    const move = liveTrackEditing.current?.onMoveToScope
    if (!move) return
    const forFileId = fileId
    flushPendingReorder()
    unsavedWrites.current.set(trackId, { order, groupId, move })
    paintingOrderOnly.current = true
    setUnsavedOrders((current) => {
      const same = current?.fileId === forFileId
      const scopes = new Map(same ? current.scopes : [])
      scopes.set(trackId, { groupId, order })
      return { fileId: forFileId, orders: withoutPendingOrder(same ? current.orders : new Map(), trackId), scopes }
    })
    if (online) {
      armQuietSave()
    } else {
      paintingOrderOnly.current = false
      saveUnsavedOrders()
    }
  }
  // Anything but arranging tracks saves first: a click off the rows (menus,
  // undo, the editor), a shortcut, a hidden tab, a file switch, an unmount.
  // Plain typing does not, so the first keystroke after a drag stays light.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-reorderable]")) return
      // "Move to" is arranging tracks too, so the moves keep settling. The
      // drops are saved, so the move is placed against the rows on screen.
      if (event.target instanceof Element && event.target.closest("[data-tl-track-move]")) {
        saveDragWrites()
        return
      }
      saveUnsavedOrders()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) saveUnsavedOrders()
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") saveUnsavedOrders()
    }
    window.addEventListener("pointerdown", onPointerDown, true)
    window.addEventListener("keydown", onKeyDown, true)
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", saveUnsavedOrders)
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true)
      window.removeEventListener("keydown", onKeyDown, true)
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", saveUnsavedOrders)
      saveUnsavedOrders()
    }
  }, [fileId, saveUnsavedOrders, saveDragWrites])
  // AQU-2492: …and so does every Undo and Redo, however it was chosen (Enter
  // on the menu's Undo, Space on a focused button, the History panel), so the
  // Undo pressed straight after a drop undoes the drop.
  useEffect(() => beforeHistoryMove(saveUnsavedOrders), [saveUnsavedOrders])

  function onTrackDragStart(event: DragStartEvent) {
    // The next drag measures the list, so the last drop must be painted in it.
    flushPendingReorder()
    cancelQuietSave()
    trackDragMovedRef.current = true
    const id = String(event.active.id)
    draggedTrackRef.current = id
    clearFolderPreview()
    clearFolderExit()
    folderPreviewCommitted.current = false
    const isFolder = baseRowsRef.current.some((row) => row.track.id === id && row.track.kind === "folder")
    if (!liveTrackEditing.current || isFolder) return
    const member = baseRowsRef.current.find((row) => row.track.id === id && row.depth === 1)
    const folderId = member?.track.groupId
    if (folderId) {
      const toggle = document.querySelector(`[data-testid="tl-folder-toggle-${CSS.escape(folderId)}"]`)
      const block = toggle?.closest("[data-reorderable]")
      if (block instanceof HTMLElement) {
        const rect = block.getBoundingClientRect()
        folderHomeRef.current = { trackId: id, folderId, top: rect.top, bottom: rect.bottom }
      }
    }
    const move = (pointer: PointerEvent) => followFolderDrag(pointer.clientX, pointer.clientY)
    const up = () => commitFolderPreview()
    folderExitMove.current = move
    folderExitUp.current = up
    document.addEventListener("pointermove", move)
    document.addEventListener("pointerup", up)
  }

  function onTrackDragEnd(event: DragEndEvent): boolean | "scope" {
    const preview = folderPreviewRef.current
    endTrackDrag()
    if (preview) {
      // Out of its folder, the track lands where the gap shows it going.
      // Beside the folder is only for a pointer with no row to aim at.
      const out = preview.kind === "leave"
        ? commitTrackReorder(baseRowsRef.current, resolvedTrackDrop(event), true)
        : null
      if (out?.kind === "move" && out.groupId === null && out.trackId === preview.trackId) {
        folderPreviewCommitted.current = true
        holdScopeMove(out.trackId, null, out.order)
        return "scope"
      }
      // A preview commit is a scope move like any other — say so, or the
      // release plan reads it as a cancelled drag and the row teleports to
      // its new list instead of gliding there.
      commitFolderPreview()
      return "scope"
    }
    const resolution = resolvedTrackDrop(event)
    const pointer = trackPointer(event)
    if (pointer && resolution.kind === "move") {
      const over = baseRowsRef.current.filter((row) => row.depth === 0)[resolution.toPosition]?.track
      const toggle = over?.kind === "folder"
        ? document.querySelector(`[data-testid="tl-folder-toggle-${CSS.escape(over.id)}"]`)
        : null
      const heading = toggle?.closest("[data-reorderable]")
      const top = heading instanceof HTMLElement ? heading.getBoundingClientRect().top : null
      const above = top == null ? null : orderAboveClosedFolder(baseRowsRef.current, resolution, pointer.y, top)
      if (above && onReorderTrack) {
        reorderAfterSettle(above.trackId, above.order)
        return true
      }
    }
    const commit = commitTrackReorder(baseRowsRef.current, resolution, Boolean(trackEditing))
    if (!commit) return false
    if (commit.kind === "reorder") {
      reorderAfterSettle(commit.trackId, commit.order)
      return true
    }
    holdScopeMove(commit.trackId, commit.groupId, commit.order)
    return "scope"
  }

  /** A move expressed in scope indices. `scope.tracks` is ascending by `order`,
   *  which is the precondition orderForDrop's midpoint arithmetic depends on.
   *  Returns whether it wrote. */
  function commitScopedMove(scope: ScopeSiblings, toIndex: number): boolean {
    if (!onReorderTrack) return false
    const drop = orderForDrop(scope.tracks, scope.fromIndex, toIndex)
    // null covers both "did not move" and an index off either end (which is how
    // Alt+ArrowUp on the top row resolves), so neither needs its own guard.
    if (!drop) return false
    onReorderTrack(drop.trackId, drop.order)
    return true
  }

  /**
   * The same move from the keyboard. ~20 lines because the arithmetic already
   * exists — this is a second INPUT to one implementation, not a second
   * implementation, which is what makes it worth having rather than a TODO.
   *
   * Alt+Arrow, and the handler is ON THE ELEMENT: a document-level listener
   * would have to enter the audio-shortcut ownership stack to know whether it
   * is allowed to act, and a plain ArrowUp/ArrowDown would fight the scroller
   * the label sits in.
   *
   * Focus survives the move for free, because the gutter rows are keyed by
   * track id: React moves the existing DOM node rather than rebuilding the row
   * in place. Key them by index and holding Alt+ArrowDown would move a
   * different track on every press, with nothing to say why.
   */
  function onTrackLabelKeyDown(fromIndex: number, e: ReactKeyboardEvent<HTMLDivElement>) {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return
    e.preventDefault()
    e.stopPropagation()
    // SCOPED LIKE THE DRAG, which is the whole reason `scopeSiblings` exists
    // apart from `dragScope`: there is no pointer here and therefore no bounds
    // to measure, but the two inputs to one implementation have to agree about
    // what a move MEANS. Alt+ArrowDown on a folder member steps it past its
    // next sibling, not out of the folder.
    const scope = scopeSiblings(trackRows, fromIndex)
    if (!scope) return
    if (commitScopedMove(scope, scope.fromIndex + (e.key === "ArrowDown" ? 1 : -1))) {
      keyboardMovedRef.current = true
    }
  }

  // AQU-2236: the row a keyboard move sends somewhere keeps its focus (React
  // moves the node, or its neighbour, without a focus event), so nothing else
  // would bring it out from under the header — or up from below the fold —
  // where it lands. Keyed on the ORDER, so it runs in the commit that carries
  // the move, not in some render before it. Only after a keyboard move: a
  // collaborator's reorder must not scroll anyone's view to their focus.
  const rowOrderKey = trackRows.map((r) => r.track.id).join("\n")
  useLayoutEffect(() => {
    if (!keyboardMovedRef.current) return
    keyboardMovedRef.current = false
    revealGutterRow(document.activeElement, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads refs and the DOM only; the order is the trigger
  }, [rowOrderKey])

  // SUB-12: cursor-centered wheel/pinch zoom (ctrl + wheel — a trackpad pinch
  // arrives as a ctrlKey wheel). Native listener with passive:false because
  // React's synthetic onWheel can't reliably preventDefault (the browser would
  // page-zoom). A trackpad's plain scroll is left to the browser; a mouse
  // wheel is mapped by wheelInput.ts (q277).
  //
  // Stage 3 hangs the VERTICAL zoom off the same listener under ⌘ + scroll —
  // see the metaKey branch in onWheel for why that gesture and not a pinch.
  //
  // Smoothness (Sam's "spazzy" feedback on v1):
  //  - the factor scales with gesture velocity (exp of deltaY) instead of a
  //    fixed 1.15 step per event — a pinch emits dozens of small-delta events,
  //    which v1 turned into runaway zoom speed;
  //  - the scroll anchor is applied in a LAYOUT effect (post-commit, pre-paint)
  //    instead of requestAnimationFrame, so the point under the cursor never
  //    visibly jumps for a frame and snaps back;
  //  - the listener attaches ONCE (refs carry current zoom), so no per-step
  //    detach/re-attach gaps.
  const pxPerSecRef = useRef(pxPerSec)
  pxPerSecRef.current = pxPerSec
  const maxPxPerSecRef = useRef(maxPxPerSec)
  maxPxPerSecRef.current = maxPxPerSec
  /**
   * The row height a ⌘-pinch is steering toward, advanced SYNCHRONOUSLY on
   * every wheel event.
   *
   * This is not the same thing as a ref that mirrors the state, and the first
   * cut of the gesture used one of those and barely moved. A pinch emits dozens
   * of events per frame while React re-renders once, so every event in a burst
   * read the same stale height, computed the same small step from it, and threw
   * all but the last away — a vigorous pinch advanced about one step per frame
   * and read as broken. The horizontal zoom has always had this accumulator
   * (`zoomTargetRef`); the vertical one skipped it along with the easing loop it
   * sits next to, and only the easing was genuinely unwanted.
   */
  const rowHTargetRef = useRef(rowH)
  const zoomAnchorRef = useRef<{ timeSec: number; offsetX: number } | null>(null)
  // Eased zoom: wheel/pinch moves a TARGET; the committed zoom glides toward it
  // (~35%/frame exponential approach) for a light accel/decel feel. The first
  // step applies synchronously so response is immediate; the rAF loop carries
  // the tail. The anchor persists across the glide so the cursor-point stays
  // pinned through every animated frame.
  const zoomTargetRef = useRef(pxPerSec)
  const zoomAnimRef = useRef<number | null>(null)
  const zoomGestureAnchorRef = useRef<{ timeSec: number; offsetX: number } | null>(null)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    zoomTargetRef.current = pxPerSecRef.current

    const step = () => {
      const cur = pxPerSecRef.current
      const target = zoomTargetRef.current
      // Precision bypass: a SLOW gesture (per-tick increments ≤ ~6% of the
      // current zoom, i.e. the gap never builds up) applies 1:1 with no glide —
      // easing there reads as rubber-band lag. Fast gestures/wheel notches open
      // a bigger gap and get the eased approach (and its decel tail on stop).
      const next = glideZoom(cur, target)
      const anchor = zoomGestureAnchorRef.current
      zoomAnchorRef.current = anchor
      setPxPerSec(next)
      // The columns are fixed pixel ranges, so a new zoom does not need a
      // scroll offset in state to keep the right chips mounted. The layout
      // effect below writes the DOM offset that holds the anchor still.
      if (next !== target) {
        zoomAnimRef.current = requestAnimationFrame(step)
      } else {
        zoomAnimRef.current = null
        zoomGestureAnchorRef.current = null
      }
    }

    // q277: a MOUSE gets its own bindings (plain wheel moves along the film,
    // Shift zooms time, ⌥ scrolls the tracks); a trackpad keeps everything
    // below exactly as it was. See wheelInput.ts for how the two are told apart.
    const wheelDevice = createWheelDeviceMemory()
    const actionFor = (e: WheelEvent): { action: WheelAction; mouse: boolean } => {
      const device = wheelDevice.classify(e, e.timeStamp)
      return { action: wheelAction(e, device, el.clientWidth), mouse: device === "mouse" }
    }

    const applyWheel = (e: WheelEvent, action: WheelAction, mouse: boolean) => {
      if (action.kind === "native") return
      e.preventDefault()
      if (action.kind === "scrollX") {
        el.scrollLeft += action.px
        return
      }
      if (action.kind === "scrollY") {
        el.scrollTop += action.px
        return
      }
      // The amount steering either zoom: deltaY for a trackpad, the mouse's one
      // wheel axis (wherever Shift put it, lines converted) for a mouse.
      const deltaY = action.delta
      // ⌘ + two-finger SCROLL zooms the ROWS instead of the seconds (Sam,
      // 2026-08-13).
      //
      // A SCROLL, and not a pinch, and that is not a preference — VERIFIED on
      // macOS: a trackpad pinch reaches the page as a wheel event that the
      // browser synthesizes with ctrlKey set, and it does NOT carry whatever
      // else you are holding. ⌘ + pinch arrives here indistinguishable from a
      // bare pinch and falls straight through to the horizontal zoom below.
      // So no "modifier + pinch" binding is implementable on this platform,
      // for any modifier — do not try again. A real two-finger scroll is an
      // ordinary wheel event and reports its modifiers honestly, which is why
      // this one works.
      //
      // ctrl is unavailable regardless: a bare pinch already sets it, so ctrl
      // could never mean anything but "the horizontal zoom" without taking
      // pinch-to-zoom away.
      if (action.kind === "rowHeight") {
        const rowMag = Math.abs(deltaY)
        // Half the horizontal gain, because the two axes travel very different
        // distances for the same gesture: seconds/px spans 8→240, a factor of
        // 30, while a row spans 24→160, under 7. Sharing the exponent made the
        // rows arrive at their limit about four times sooner than the seconds
        // do, which reads as a control with two settings.
        const rowSpeed = wheelZoomSpeed(rowMag, mouse) * 0.5
        // FRACTIONAL, and from the accumulator rather than the rendered height.
        // Both halves matter. A row height is an integer — half pixels blur the
        // border under every lane — so a gentle tick's third-of-a-pixel step
        // rounds straight back to where it started, and a gesture built on the
        // committed value cannot move at all however long it is held. The
        // fraction is kept here and only the DISPLAY is rounded, so slow pinches
        // accumulate instead of being thrown away one tick at a time.
        const from = rowHTargetRef.current
        const next = from * Math.exp(deltaY < 0 ? rowSpeed : -rowSpeed)
        rowHTargetRef.current = Math.min(ROW_H_MAX, Math.max(ROW_H_MIN, next))
        commitRowHeight(rowHTargetRef.current)
        return
      }
      // Two very different inputs share this event: trackpad PINCH ticks are
      // floats whose magnitude tracks gesture speed (~1 slow … ~60+ hard),
      // wheel NOTCHES are ~±100+. Wheel keeps its dialed-in gain; pinch speed
      // grows linearly with the tick and is CAPPED (not cliffed) so a hard
      // pinch is uniformly fast — the old <40 threshold dropped fast-pinch
      // ticks into the 8×-weaker wheel gain, deadening exactly the fast case.
      // (lib/timeline/zoom-gesture.ts holds the curve; the Station shares it.)
      const target = zoomFromWheel(zoomTargetRef.current, deltaY, ZOOM_MIN, maxPxPerSecRef.current, 1, mouse)
      if (target === zoomTargetRef.current && target === pxPerSecRef.current) return
      zoomTargetRef.current = target
      const offsetX = e.clientX - el.getBoundingClientRect().left
      zoomGestureAnchorRef.current = {
        timeSec: clipRef.current.startSec + pxToSec(el.scrollLeft + offsetX, pxPerSecRef.current),
        offsetX,
      }
      try {
        localStorage.setItem(zoomKey(fileId), String(target))
      } catch {
        /* private mode / unavailable — zoom just won't persist */
      }
      if (zoomAnimRef.current === null) step() // immediate first step; rAF glides the rest
    }

    // Stage 3: the same gesture, over the LABEL GUTTER. The gutter is
    // `overflow-hidden` — it is dragged along by the track column, it does not
    // scroll — so a wheel there finds nothing to scroll and, worse, a ctrl+wheel
    // there PAGE-ZOOMS THE BROWSER, because the preventDefault listener above is
    // bound to the track column and never sees the event. Both cases are
    // consumed here and forwarded: the pinch reaches the same zoom path (its
    // anchor lands a gutter-width left of the viewport, which is where the
    // pointer genuinely is), the plain wheel drives the column's own scroller,
    // whose scroll event then slides the gutter back under the pointer.
    const onWheel = (e: WheelEvent) => {
      const { action, mouse } = actionFor(e)
      applyWheel(e, action, mouse)
    }

    const onGutterWheel = (e: WheelEvent) => {
      const { action, mouse } = actionFor(e)
      if (action.kind !== "native") {
        applyWheel(e, action, mouse)
        return
      }
      e.preventDefault()
      el.scrollTop += e.deltaY
      el.scrollLeft += e.deltaX
    }

    const gutter = gutterRef.current
    el.addEventListener("wheel", onWheel, { passive: false })
    gutter?.addEventListener("wheel", onGutterWheel, { passive: false })
    return () => {
      el.removeEventListener("wheel", onWheel)
      gutter?.removeEventListener("wheel", onGutterWheel)
      if (zoomAnimRef.current !== null) cancelAnimationFrame(zoomAnimRef.current)
      zoomAnimRef.current = null
    }
  }, [fileId])
  // Re-anchor the scroll position in the same commit as the zoom (before
  // paint), keeping the time under the cursor stationary with zero flicker.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const anchor = zoomAnchorRef.current
    if (!el || !anchor) return
    zoomAnchorRef.current = null
    // Stamp as programmatic: zoom re-anchoring must not read as a manual
    // scroll and disengage follow-playhead mid-glide.
    lastProgrammaticScrollAt.current = performance.now()
    const wanted = Math.max(0, secToPx(anchor.timeSec - clipStartSec, pxPerSec) - anchor.offsetX)
    const left = clampScrollLeft(wanted, el.scrollWidth, el.clientWidth)
    el.scrollLeft = left
    lastScrollLeft.current = left
    // Past what the column can scroll, the DOM may not move at all, so no
    // scroll event would tell the ruler. Publish the offset either way.
    scrollBus.set(left, el.clientWidth)
  }, [pxPerSec])

  // ── AQU-646 stage 5: dragging the playhead ────────────────────────────────
  function beginScrub() {
    scrubbingRef.current = true
    // A new gesture always sends its first position immediately: the throttle
    // window belongs to the drag, not to the session.
    scrubSendRef.current.at = 0
    // The pause lives in the WORKSPACE, not here: this component documents that
    // it makes no playback commands, which is what keeps it testable with spy
    // props. Silence then falls out rather than being enforced — the external
    // dub driver cues overlays but only sounds them while the transport runs.
    onScrubStart?.()
  }

  function moveScrub(sec: number) {
    // Moves the head and the clock, and renders only the head.
    clock.scrub(sec)
    const now = performance.now()
    const send = scrubSendRef.current
    if (send.timer) { clearTimeout(send.timer); send.timer = null }
    if (now - send.at >= SCRUB_SEEK_THROTTLE_MS) {
      send.at = now
      onSeekToTime?.(Math.max(0, sec))
      return
    }
    send.timer = setTimeout(() => {
      send.timer = null
      send.at = performance.now()
      onSeekToTime?.(Math.max(0, sec))
    }, SCRUB_SEEK_THROTTLE_MS - (now - send.at))
  }

  function endScrub(sec: number) {
    const send = scrubSendRef.current
    if (send.timer) { clearTimeout(send.timer); send.timer = null }
    scrubbingRef.current = false
    clock.scrub(null)
    // CLEARED BEFORE THE LANDING SEEK, so that seek routes through the ordinary
    // path and the queue is cued where the hand stopped. The other order leaves
    // the transport suppressed for its own landing.
    onScrubEnd?.()
    seekTo(sec)
  }

  function seekTo(sec: number) {
    sendSeek(sec, onSeekToTime)
  }

  /** AQU-1117: seek AND roll. Same landing rules; a different command out. */
  function playFromTime(sec: number) {
    sendSeek(sec, onPlayFromTime ?? onSeekToTime)
  }

  function sendSeek(sec: number, send: ((sec: number) => void) | undefined) {
    // A deliberate seek must land exactly where it was aimed: the timeline is
    // an editor, and at rest the head has to agree with the chip edge under it.
    clock.seek(sec)
    // AQU-646: explicit seeks drive the audio queue too, and re-engage follow.
    // The linked video rides along on this same call — the workspace stamps a
    // seek for the pane before deciding what the queue can do with it, because
    // the queue legitimately drops some seeks (no session, a gap no section
    // owns) and the picture must move regardless.
    send?.(Math.max(0, sec))
    setFollowReleased(false)
  }

  // Mirror every selection change up — one effect catches the lanes' onSelect
  // AND the untimed chips without touching call sites; the mount fire
  // harmlessly mirrors the trace seed. Two listeners, two features:
  // onSelectedCellChange feeds the media→text trace (AQU-646 round 3);
  // onSelectCell lets the bottom playback bar start from the highlighted
  // section (AQU-666).
  useEffect(() => {
    onSelectedCellChange?.(selectedId)
    onSelectCell?.(selectedId)
  }, [selectedId, onSelectedCellChange, onSelectCell])

  // AQU-2253 (Nov 13): the line a picked line seeks to and plays from — a row
  // click in the table, a clean click on a card and a double-click on a take
  // all ask this. It searches the AUDIO CUES too: a cue is a legitimate
  // destination (the pairing drawer navigates to one, and a take on a heard
  // line carries the heard line's id), and a heard line is its own. Following
  // the recordings, a file with an audio cue file plays only its heard lines,
  // so a subtitle line has no place in what plays: it goes to the heard line
  // Play starts from for it, as Space and the strip's Play do
  // (`playStartLineId`). Every other line is its own.
  function startLineFor(cellId: string): CellData | null {
    const picked = cells.find((c) => c.id === cellId) ?? audioCues?.find((c) => c.id === cellId)
    if (!picked) return null
    const heard = audioCues ? targetCells : null
    const startId = playStartLineId(picked, heard, audioFirst, links.cuesForText)
    return startId === picked.id ? picked : (heard?.find((c) => c.id === startId) ?? null)
  }

  // Center the track on a clip and cue playback (paused) at its start —
  // identical to a clean card click. Reads the live clientWidth (viewportPx
  // state can still be 0 pre-measurement). Untimed cells: no timecode, no-op.
  function centerAndCue(cellId: string, opts?: { play?: boolean; smooth?: boolean; align?: "start" | "center" }) {
    // Searches the AUDIO CUES too. A cue is a legitimate destination now — the
    // pairing drawer navigates to one — and looking only in `cells` meant every
    // such request found nothing and silently returned, so the track never
    // moved.
    // AQU-2253: through `startLineFor`, which searches both, so a row click
    // goes where the row's Play does (a subtitle row to its heard line).
    const cell = startLineFor(cellId)
    const at = cell ? layout.seekSecFor(cell) : null
    if (at == null) return
    const viewport = scrollRef.current?.clientWidth ?? 0
    // "start" matches the chapter navigator, which puts the chapter's first
    // row at the top of the text. The line's start sits at the left edge.
    const origin = opts?.align === "start" ? 0 : viewport / 2
    scrollTrackTo(Math.max(0, secToPx(at - clipStartSec, pxPerSec) - origin), opts?.smooth === true)
    if (opts?.play) playFromTime(at)
    else seekTo(at)
  }

  // A reload paints the column where the reader left it. Centering the saved
  // line on top of that slides the view backward — a chapter, or more once
  // the programme grows and the line's clock moves. Keep the line where it
  // already sits. If the column is still at the start, center the line. If
  // its clock later moves, keep the same spot in the view.
  function placeRestoredCell(cellId: string | null | undefined, cue: boolean) {
    if (!cellId || resumeGestureRef.current) return
    const el = scrollRef.current
    if (!el) return
    // AQU-2253: where a click on that row would go (`startLineFor`), so a
    // reload lands a subtitle row's place where its row click does.
    const cell = startLineFor(cellId)
    const at = cell ? layout.seekSecFor(cell) : null
    if (at == null) return
    const hold = traceHoldRef.current
    // No measured view yet: the column cannot show a restored scroll. Cue the
    // line the way a fresh open always has. A measured view that already
    // shows the line is left where the reload put it.
    if (el.clientWidth <= 0) {
      if (hold?.id === cellId) return
      centerAndCue(cellId)
      traceHoldRef.current = { id: cellId, at, offsetPx: 0 }
      return
    }
    const heldOffset = hold?.id === cellId ? hold.offsetPx : null
    const decision = resumeScrollLeft({
      atPx: secToPx(at - clipStartSec, pxPerSec),
      scrollLeft: el.scrollLeft,
      viewportPx: el.clientWidth,
      heldOffsetPx: heldOffset,
    })
    traceHoldRef.current = { id: cellId, at, offsetPx: decision.offsetPx }
    if (decision.move) scrollTrackTo(decision.left)
    if (cue && hold?.id !== cellId) seekTo(at)
  }
  useEffect(() => {
    if (!initialSelectedCellId) return
    const token = ++traceWatchRef.current
    let tries = 0
    const tick = () => {
      if (traceWatchRef.current !== token || resumeGestureRef.current) return
      placeRestoredCell(initialSelectedCellId, true)
      tries += 1
      // The horizontal list mounts after the scrollport is measured and can
      // put the column back toward 0 a frame later. A few frames is enough
      // to put the line back; a later clock change re-runs this effect.
      if (tries < 6) requestAnimationFrame(tick)
    }
    tick()
    return () => { traceWatchRef.current += 1 }
    // placeRestoredCell reads the live column, the line, and its clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSelectedCellId, viewportPx, cells, layout, audioCues])

  // 2026-08-07 (wire b): a text-table row click arrives as an activate
  // request — select the chip and center/cue exactly like a chip click, but
  // through the PLAIN setter: onChipActivated must not echo back and scroll-
  // yank the row the user just clicked.
  useEffect(() => {
    if (!activateRequest) return
    setSelectedId(activateRequest.cellId)
    // AQU-928: a row click is a plain selection, so it replaces the batch scope.
    setExtraIds([])
    centerAndCue(activateRequest.cellId, {
      play: activateRequest.play,
      smooth: activateRequest.smooth,
      align: activateRequest.align,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- consumed per nonce
  }, [activateRequest?.nonce])

  // Sam, Nov 27: a milestone opened (Split into milestones on) brings the
  // view and the playhead to where it starts on the film's clock, so the film
  // is there too: the timeline is a window onto the film. Once per milestone
  // opened (its `key`), never when its start moves under an edit; never while
  // something plays (the transport is moving the head); and not when the
  // playhead is already inside it (a remembered line, or a jump to a line in
  // it, placed it there first). The whole file leaves the view where it is.
  const windowShownRef = useRef<string | null>(null)
  const windowKey = milestoneWindow?.key ?? null
  useEffect(() => {
    if (windowKey === windowShownRef.current) return
    windowShownRef.current = windowKey
    // Running, not merely active (evidence pass, Nov 27): a file opens with
    // the queue paused on its first line, and that must not keep a milestone
    // opened later (a book's chapter 2) at 0:00, left of its window.
    if (windowKey == null || queueRunning || videoPlaying) return
    const head = clock.displaySec()
    if (head >= windowStartSec && head <= durationSec) return
    // The canvas's left edge is the window's start.
    scrollTrackTo(0)
    seekTo(windowStartSec)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per milestone opened
  }, [windowKey])

  // 2026-08-07: publish the timeline's presence + chip selection to the media
  // cursor store — the table's rows highlight the pointed-at cell through it.
  useEffect(() => {
    setMediaSyncActive(true)
    return () => setMediaSyncActive(false)
  }, [])
  useEffect(() => {
    setMediaCursorCell(selectedId)
  }, [selectedId])

  // 2026-08-07 (wire a): USER chip selection — as opposed to programmatic
  // selection from a row click — also notifies the workspace so the text
  // table scrolls to and flashes the matching row.
  // A cue chip SELECTS now (Sam, 2026-08-14) — it draws as selected and fills
  // the timing readout like any other chip. Deliberately not `selectFromChip`:
  // that one fires `onChipActivated`, which scrolls the dialogue table by cell
  // id, and a cue has no row there to scroll to. The table is reached through
  // the cue's LINKS instead, which is the workspace's job.
  const selectCueFromChip = (cueCellId: string) => {
    setSelectedTake(null)
    setSelectedId(cueCellId)
    onCueActivated?.(cueCellId)
  }

  const selectFromChip = (cellId: string, mods?: SelectMods) => {
    const next = applySelect({ primaryId: selectedId, extraIds }, cellId, mods, orderedIds)
    setSelectedId(next.primaryId)
    setExtraIds(next.extraIds)
    // AQU-928: only a PLAIN click is a navigation — a modified one is building
    // a batch scope, and scroll-yanking the text table on each ⌘-click would
    // make picking a handful of sections unusable.
    if (!mods) onChipActivated?.(cellId)
  }
  /** A card, row or list click selects the LINE, and drops any selected take
   *  (AQU-1767) — a take is selected only by clicking the take itself. */
  const selectLine = (cellId: string, mods?: SelectMods) => {
    setSelectedTake(null)
    selectFromChip(cellId, mods)
  }

  // AQU-928: the batch scope the transcribe row acts on. `selectedIdsInOrder`
  // is strict about `orderedIds`, so a section that left the file (file switch,
  // deletion) drops out of the scope instead of lingering invisibly.
  const selectedIds = useMemo(
    () => selectedIdsInOrder({ primaryId: selectedId, extraIds }, orderedIds),
    [selectedId, extraIds, orderedIds],
  )
  useEffect(() => {
    onSelectionChange?.(selectedIds)
  }, [selectedIds, onSelectionChange])
  // No timeline, no selection: don't leave it behind for the next view.
  useEffect(() => () => onSelectionChange?.([]), [onSelectionChange])
  const multiSelectedIds = useMemo(
    () => new Set(selectedIds.filter((id) => id !== selectedId)),
    [selectedIds, selectedId],
  )
  // Only sections with audio can be transcribed; the row reports the shortfall
  // rather than silently running over a smaller set than the user selected.
  //
  // AQU-646 stage 3f: "WITH AUDIO" IS NOT A QUESTION ABOUT THIS CELL. On a file
  // with an audio-cue sibling a take hangs off the heard line that performs the
  // subtitle, so a subtitle cell never carries one and this asked the wrong cell
  // — the button was permanently greyed out over lines that plainly had
  // recordings. `takeCellsFor` is the workspace's answer to "which cells hold
  // this section's audio", and the RUN reads the same function, so eligibility
  // and execution cannot drift apart. Absent (or no cue sibling) it is the cell
  // itself, which is every other arrangement unchanged.
  const takeCells = useCallback(
    (id: string): readonly CellData[] => {
      if (takeCellsFor) return takeCellsFor(id)
      const cell = cells.find((c) => c.id === id)
      return cell ? [cell] : []
    },
    [takeCellsFor, cells],
  )
  const transcribeTargetIds = useMemo(
    () => selectedIds.filter((id) => takeCells(id).some(canTranscribeCell)),
    [selectedIds, takeCells],
  )
  /**
   * AQU-646 stage 3g: HOW MANY RECORDINGS THAT ACTUALLY IS.
   *
   * One heard line can perform several subtitles — measured at 22.7% of heard
   * lines, the most common of these collapses by some way — so three selected
   * sections can be three sections' worth of ONE recording. The run already
   * de-duplicates; without this the button said "Transcribe 3 sections" and ran
   * once, which is true about the sections and misleading about the work.
   *
   * Equal to the section count in every ordinary arrangement, where the labels
   * then read exactly as they always did.
   */
  const transcribeRecordingCount = useMemo(() => {
    const ids = new Set<string>()
    for (const id of transcribeTargetIds) {
      for (const c of takeCells(id)) if (canTranscribeCell(c)) ids.add(c.id)
    }
    return ids.size
  }, [transcribeTargetIds, takeCells])

  const mediaTextHeaderProps = {
    // AQU-646 stage 3e: the transcribe controls used to be a full-width row of
    // their own beneath the lanes, on screen whether or not there was anything
    // to transcribe. They sit in the text header now, and ONLY WHEN THERE IS A
    // SELECTION (Sam, 2026-08-25) — so the header reads just its own name the
    // rest of the time and the row the bar used to occupy goes back to the
    // tracks.
    //
    // The decision lives here rather than inside the controls because this is
    // where the selection lives. `transcribeTargetIds` is the ELIGIBLE subset;
    // the count beside it is the whole selection, and the gap between the two
    // is what the button's disabled tooltip explains.
    transcribe:
      onTranscribeSections && selectedIds.length > 0
        ? {
            selectedCount: selectedIds.length,
            eligibleCount: transcribeTargetIds.length,
            recordingCount: transcribeRecordingCount,
            busy: batchProgress != null,
            onTranscribe: () => onTranscribeSections(transcribeTargetIds),
            onClear: () => {
              setSelectedId(null)
              setExtraIds([])
            },
          }
        : null,
  }

  const laneProps = {
    layout,
    pxPerSec,
    viewStartSec,
    viewEndSec,
    selectedId,
    multiSelectedIds,
    editable,
    onSelect: selectLine,
    onRetime: onRetimeSubtitle,
    // Clean card click → navigate playback to the clip's start (both lanes;
    // untimed chips have no timecode to seek to). SUB-53: "the clip's start"
    // is a programme second in audio-first mode, so the layout resolves it.
    // AQU-2253: through `startLineFor`, so a card goes where its row in the
    // table does, and a take on a heard line goes to that line.
    onSeek: (cellId: string) => {
      const cell = startLineFor(cellId)
      const at = cell ? layout.seekSecFor(cell) : null
      if (at != null) seekTo(at)
    },
  }

  // The Source-audio row needs its OWN resolver: `laneProps.onSeek` looks the id
  // up in THIS FILE's cells, and an audio cue is not one of them — it belongs to
  // the hidden sibling — so every chip on that row would be a dead click. The
  // layout is not consulted either: a cue's second is a second of the film, and
  // the only mode this row appears in draws the film's clock verbatim.
  const seekAudioCue = (cellId: string) => {
    const cue = audioCues?.find((c) => c.id === cellId)
    if (cue && typeof cue.startTime === "number" && Number.isFinite(cue.startTime)) seekTo(cue.startTime)
  }

  /**
   * Where a track has material, for a closed folder's summary band.
   *
   * TEXT ROWS AT CELL RESOLUTION, TAKE-BEARING ROWS AT CHIP RESOLUTION. The
   * split matters, and stage 4b redrew it:
   *
   * - Subtitle and source-audio rows summarise their CELLS — an 800-cue
   *   episode's material really is its cells, nothing take-placed exists
   *   there to lie about, and per-cell `spanFor` is the cheap call the
   *   coalescing budget was written against.
   * - Audio-take rows read `layout.targetGeom` per take. The original
   *   "within a fraction of a second" argument for cell resolution predates
   *   per-take placement: a chip dragged three seconds left would still
   *   summarise at its old spot, so a closed folder would contradict the open
   *   lane. Take counts are bounded by cell counts and `targetChipGeom` is
   *   pure arithmetic — no peaks, no decode — so the honest picture costs
   *   nothing worth counting.
   *
   * An added `audio` track resolves through `targetItemsForTrack` — THE SAME
   * resolver its open lane uses, cue-link redirect and `selectedBySlot`
   * included — so the summary and the lane cannot disagree about where its
   * takes are. That is the invariant stage 3c-1 pinned for open lanes,
   * extended to the closed picture; the previous `default:` arm returned
   * nothing here, from a comment written before stage 3 gave added tracks
   * slots, and a folder of recorded tracks collapsed to a blank strip.
   */
  function summarySpansForTrack(track: TimelineTrack): SummarySpan[] {
    if (track.contentFileId) {
      return (shownTextTrackCells?.[track.contentFileId] ?? []).flatMap(cell => {
        const span = independentTextLayout.spanFor(cell, "subtitle")
        return span ? [{ startSec: span.start, endSec: span.end }] : []
      })
    }
    const fromCells = (cellList: readonly CellData[], lane: "subtitle" | "source"): SummarySpan[] => {
      const out: SummarySpan[] = []
      for (const cell of cellList) {
        const span = layout.spanFor(cell, lane)
        if (span) out.push({ startSec: span.start, endSec: span.end })
      }
      return out
    }
    // One take's honest span. Null geometry (a cell with no finite timing)
    // falls back to the cell's own section, and to nothing when even that is
    // unresolvable — `summaryBlocks` treats a missing span as "draw nothing",
    // which is also what the open lane does there.
    const fromItems = (items: readonly TargetAudioItem[]): SummarySpan[] => {
      const out: SummarySpan[] = []
      for (const item of items) {
        const geom = layout.targetGeom(item.cell, item.cell.attachments?.[item.audioId], item.audioId)
        const span = geom ?? layout.spanFor(item.cell, "source")
        if (span) out.push({ startSec: span.start, endSec: span.end })
      }
      return out
    }
    switch (track.kind) {
      case "source-subtitles":
      case "target-subtitles":
        return fromCells(subtitle, "subtitle")
      case "source-audio":
        // The same two tenants the lane itself has — an imported recording's
        // dialogue split, or the audio VTT's cues.
        return dialogue.length > 0
          ? fromCells(dialogue, "source")
          : (audioCues ?? []).flatMap((cue) =>
              typeof cue.startTime === "number" &&
              typeof cue.endTime === "number" &&
              Number.isFinite(cue.startTime) &&
              Number.isFinite(cue.endTime)
                ? [{ startSec: cue.startTime, endSec: cue.endTime }]
                : [],
            )
      case "target-audio":
        return fromItems(targetItems)
      case "audio":
        return fromItems(targetItemsForTrack(track).items)
      default:
        return NO_SUMMARY_SPANS
    }
  }

  // One row of the track column. Declared HERE, in the component body, because
  // it reads the lanes, the layout, the zoom window, the snap flag and every
  // handler above — hoisting it to module scope would mean threading twenty
  // reactive values through a parameter object, and the first one anybody
  // forgot to pass would be a lane that quietly stopped updating.
  /**
   * The source switch on a row the film owns (the film's own row, or its
   * folder's heading and Source audio row): the same M | S pair every audio
   * row carries since AQU-2664, on the one "source" switch.
   */
  function sourceMuteSolo(name: string): ReactNode {
    return (
      <>
        <MuteSoloPair
          testKey="source"
          name={name}
          muted={!trackAudible(audibility, "source")}
          soloed={trackSoloed(audibility, "source")}
          onMute={() => toggleAudibility(fileId, "source")}
          onSolo={() => toggleSolo(fileId, "source")}
          muteOnly={gutterCollapsed}
        />
        {/* Sam, Nov 27: the film's volume, beside its M | S like every
            track's fader. One value for the film's sound wherever its switch
            sits (track-volume.ts): live on the mixer's source stage and the
            film's element while dragged, saved once on the Source audio
            row's id. Not in the collapsed strip, as no fader is. */}
        {gutterCollapsed ? null : filmVolumeMuteOnly ? <FilmVolumeMuteOnlyNote /> : (
          <TrackFader
            testKey="film"
            name={name}
            db={filmVolumeDb}
            disabled={!onSetTrackVolume}
            onLive={applyFilmSoundDb}
            onCommit={(db) => {
              if (filmVolumeDb !== db) onSetTrackVolume?.(FILM_SOUND_TRACK_ID, db)
            }}
          />
        )}
      </>
    )
  }

  /** The film's lane, as the track drawn alone or inside its folder. */
  function filmLane(win: LaneWindow, summary = false): ReactNode {
    if (!coreMediaUrl) return null
    return (
      <FilmTrackLane
        src={coreMediaUrl}
        fileId={fileId}
        projectId={project?.id}
        session={session}
        filmSec={filmTrackSec || null}
        pxPerSec={pxPerSec}
        viewStartSec={win.startSec}
        viewEndSec={win.endSec}
        name={film?.name ?? t("editor.timeline.filmTrack")}
        onSeekSec={seekTo}
        pieces={filmPieces}
        summary={summary}
      />
    )
  }

  /**
   * Nov 8 (the film bundle): an IMPORTED film's folder, in the gutter. A
   * heading named after the file, then, open, the Film, its Source audio and
   * (with an audio cue file) its Source cues, each indented. Pinned where the
   * film alone sat: no grip, no menu, nothing to rename, nothing to drag out or
   * in (lib/timeline/film-folder).
   *
   * ONE SOUND SWITCH, SHOWN ONCE. The film's sound is its Source audio, so the
   * speaker is that row's while the folder is open and the heading's while it
   * is folded. The film itself is always silent here, and the heard lines are
   * text, so neither row has one.
   */
  function filmFolderGutter(): ReactNode {
    if (!filmFolder) return null
    const sourceAudio = filmFolder.sourceAudio
    const sourceRender = TRACK_RENDER["source-audio"]
    const sourceSpeaker =
      sourceAudio && (laneHasSound(sourceAudio) || !trackAudible(audibility, "source") || trackSoloed(audibility, "source"))
        ? sourceMuteSolo(sourceRender.speakerName)
        : null
    const memberCount = 1 + (sourceAudio ? 1 : 0) + (filmFolder.showCues ? 1 : 0)
    return (
      <>
        <LaneLabel
          data-testid="tl-film-folder-label"
          name={film?.fileName?.trim() || film?.name || t("editor.timeline.filmTrack")}
          sub=""
          dot={TRACK_DOT_CLASS}
          collapsed={gutterCollapsed}
          folder={{
            trackId: FILM_FOLDER_ID,
            collapsed: !filmFolderOpen,
            memberCount,
            onToggle: () => toggleFolder(FILM_FOLDER_ID),
          }}
          // A click on the heading opens and folds it, as on any folder; the
          // triangle and the speaker own their own clicks.
          onRowClick={(e) => {
            if (e.target instanceof Element && e.target.closest("button, input")) return
            toggleFolder(FILM_FOLDER_ID)
          }}
          trailing={filmFolderOpen ? undefined : sourceSpeaker}
        />
        {filmFolderOpen && (
          <>
            <LaneLabel
              data-testid="tl-film-track-label"
              name={t("editor.timeline.filmTrack")}
              sub={t("editor.timeline.filmFolderPictureSub")}
              dot={TRACK_DOT_CLASS}
              hueVars={filmTrackHueVars()}
              collapsed={gutterCollapsed}
              indented
            />
            {sourceAudio && (
              <LaneLabel
                data-testid="tl-film-folder-source-audio-label"
                name={sourceAudio.name}
                sub={sourceRender.sub}
                dot={sourceRender.dot}
                hueVars={trackHueVarsFor(sourceAudio.kind, sourceAudio.color)}
                collapsed={gutterCollapsed}
                indented
                subSlot={
                  soundSource ? (
                    <VideoSoundSourcePicker
                      variant="lane"
                      value={soundSource.value}
                      recordingName={soundSource.recordingName}
                      onChange={soundSource.onChange}
                    />
                  ) : undefined
                }
                trailing={sourceSpeaker}
              />
            )}
            {filmFolder.showCues && (
              <LaneLabel
                data-testid="tl-film-folder-cues-label"
                name={SOURCE_CUES_TRACK_NAME}
                sub={t("editor.timeline.filmFolderCuesSub")}
                dot={sourceRender.dot}
                hueVars={trackHueVarsFor("source-audio", null)}
                collapsed={gutterCollapsed}
                indented
              />
            )}
          </>
        )}
      </>
    )
  }

  /** …and its lanes, row for row: the heading's band (the film's pictures,
   *  cut at the lines, while folded), then the open folder's three lanes. */
  function filmFolderLanes(win: LaneWindow): ReactNode {
    if (!filmFolder) return null
    const headH = folderRowHPx(rowMetrics.rowH)
    // The folded band is the film in miniature: the same strip, in a chip box
    // sized to the slim heading rather than to a track.
    const pad = 3
    const chipH = Math.max(1, headH - 2 * pad)
    return (
      <>
        <div
          data-testid={`tl-folder-lane-${FILM_FOLDER_ID}`}
          data-collapsed={filmFolderOpen ? undefined : ""}
          className="relative border-b border-border bg-[color:var(--tl-folder-band)]"
          style={{
            height: `${headH}px`,
            ...({ "--tl-row-h": `${headH}px`, "--tl-chip-top": `${pad}px`, "--tl-chip-h": `${chipH}px` } as CSSProperties),
          }}
        >
          {!filmFolderOpen && (
            <RowMetricsContext.Provider value={{ rowH: headH, chipH, chipPad: pad }}>
              {filmLane(win, true)}
            </RowMetricsContext.Provider>
          )}
        </div>
        {filmFolderOpen && (
          <>
            {filmLane(win)}
            {filmFolder.sourceAudio &&
              laneForTrack({ track: filmFolder.sourceAudio, depth: 1, members: [], collapsed: false }, win)}
            {filmFolder.showCues &&
              audioCueLane(
                "film-folder-cues",
                folderCues && folderCueRegions ? { cues: folderCues, regions: folderCueRegions } : null,
                win,
              )}
          </>
        )}
      </>
    )
  }

  /**
   * The heard lines' lane: the audio cue file's cues, a transcript of the
   * film's own speech. The Source-audio row's second tenant on a file with no
   * media cells, and (Nov 8) the Source cues row inside an imported film's
   * folder, beside that film's Source audio.
   *
   * `moved` is that folder's drawing following the recordings: copies moved
   * into the film's pieces (cuesOnFilmPieces). Their times on screen are not
   * their times, so they can't be dragged or linked from there; a click
   * selects the heard line itself.
   */
  function audioCueLane(
    key: string,
    moved: { cues: CellData[]; regions: SourceRegionMap } | null,
    win: LaneWindow,
  ): ReactNode {
    if (moved) {
      return (
        <SourceRegionLane
          key={key}
          map={moved.regions}
          cells={moved.cues}
          pxPerSec={pxPerSec}
          viewStartSec={win.startSec}
          viewEndSec={win.endSec}
          selectedId={selectedId}
          editable={editable}
          onSelect={(id) => selectCueFromChip(cueIdOfChip(id))}
          onSeek={(id) => {
            const chip = moved.cues.find((c) => c.id === id)
            if (chip && typeof chip.startTime === "number") seekTo(chip.startTime)
          }}
          onSeekSec={seekTo}
        />
      )
    }
    return (
      <SourceRegionLane
        key={key}
        map={audioRegions}
        cells={audioCues ?? []}
        pxPerSec={pxPerSec}
        viewStartSec={win.startSec}
        viewEndSec={win.endSec}
        selectedId={selectedId}
        editable={editable}
        // AUDIO CHIPS SELECT, AND ALWAYS SHOULD HAVE. Stage 2 refused it
        // because selection drove three TEXT-cell surfaces at once and a
        // cue has a row in none of them — but the fix was to separate them,
        // not to make the chip inert. It now draws as selected and fills
        // the timing readout (`currentCell` searches the cues); reaching
        // the dialogue table goes through the cue's LINKS, which is a
        // question stage 4 can finally answer and stage 2 could not.
        onSelect={selectCueFromChip}
        onSeek={seekAudioCue}
        onSeekSec={seekTo}
        linkOverlay={cueLinkOverlay}
        // Matt's QA (2026-08-21): THE LOCK COVERS THE AUDIO CHIPS TOO —
        // Sam's original ruling on the timing lock, which this row never
        // received. No user-inserted exemption here: nobody hand-adds a
        // heard line, so locked means frozen, full stop.
        retimable={!timingLocked}
        onRetime={onRetimeCue}
        snapEnabled={snapOn}
        // Sam's D3: on an empty linked video the row is one dashed chip
        // the length of the film, and what it stands for is the video's
        // own sound. (Sam, Oct 5: the same holds once the captions are
        // rows — a linked video with no audio cues keeps the one labelled
        // band.) AQU-2253: in both timings — following the recordings the
        // film and its sound play straight through on the film's clock,
        // so the band runs from 0:00 to the film's end there too.
        gapLabel={
          linkedVideoEmpty || (coreMediaUrl && (audioCues?.length ?? 0) === 0)
            ? t("editor.timeline.soundSourceVideo")
            : undefined
        }
      />
    )
  }

  function laneForTrack(row: TrackRow, win?: { startSec: number; endSec: number }): ReactNode {
    const rowProps = {
      ...laneProps,
      viewStartSec: win?.startSec ?? viewStartSec,
      viewEndSec: win?.endSec ?? viewEndSec,
    }
    const track = row.track
    if (hiddenTrackIds.has(track.id)) return null
    if (track.contentFileId && ["source-subtitles", "target-subtitles"].includes(track.kind)) {
      const contentFileId = track.contentFileId
      const contentCells = shownTextTrackCells?.[contentFileId] ?? []
      const error = textTrackErrors?.[contentFileId]
      if (error) return <div role="alert" className="flex h-[var(--tl-row-h)] items-center gap-3 px-3 text-sm">
        <span>{error.message}</span>
        {onRetryTextTrack && <button type="button" className="underline"
          onClick={() => onRetryTextTrack(contentFileId)}>{t("common.retry")}</button>}
      </div>
      return <TimelineLane
        key={track.id} cells={contentCells} variant="subtitle"
        {...rowProps} layout={independentTextLayout}
        retimable={!timingLocked && Boolean(onRetimeTextTrack)}
        onRetime={(cellId, start, end) => onRetimeTextTrack?.(contentFileId, cellId, start, end)}
        onSeek={cellId => {
          const cell = contentCells.find(c => c.id === cellId)
          const start = cell ? independentTextLayout.seekSecFor(cell) : null
          if (start !== null) seekTo(start)
        }}
        snapEnabled={snapOn}
      />
    }
    switch (track.kind) {
      case "source-subtitles":
        // SUB-53: a subtitle span is expressed against the original's clock,
        // so it can't be dragged on a re-flowed track.
        return (
          <TimelineLane
            key={track.id}
            cells={subtitle}
            variant="subtitle"
            // AQU-2503 (drawing 6, DECISIONS 8b): a lead's hidden-line tabs, in
            // the Lines row only.
            hiddenMarkers={hiddenMarkersIn(rowProps.viewStartSec, rowProps.viewEndSec)}
            onShowHidden={onShowHiddenLine}
            emptyPrompt={linkedVideoEmpty && linkedVideoEmpty.captionTrackCount === 0 ? (
              <LinkedVideoLanePrompt
                onAttach={onRequestImportCaptions && canImportCaptions ? onRequestImportCaptions : undefined} />
            ) : undefined}
            // AQU-1758: nor on a book or document, whichever way it is timed.
            retimable={!audioFirst && !sequenceOrdered}
            // AQU-646: THE LOCK IS THE ONLY ANSWER to "may this move?".
            //
            // This used to read `subtitleFileWithFootage ? isUserAddedLine :
            // undefined` — an imported VTT cue was frozen whenever a film was
            // linked, on the grounds that "arguing for the VTT's integrity
            // while letting anyone drag its cues is incoherent" (Sam,
            // 2026-08-11). That was right while there was NO WAY TO SAY
            // OTHERWISE. There is now: unlocking is a project-wide setting, a
            // rank above project lead, that announces itself in this toolbar
            // for as long as it is off.
            //
            // Keeping the old clause as an extra condition made unlocking a
            // NO-OP on exactly the files this exists for — a subtitle VTT with
            // a film linked, which is every episode in the dubbing workflow
            // (Sam, 2026-08-20: "when timing is unlocked … timing is still
            // locked"). The blanket freeze retires into the lock, which does
            // its job better: it does not depend on whether a film happens to
            // be linked, and it defaults to ON.
            //
            // A line someone added here still moves either way — it carries no
            // imported timing to corrupt.
            canRetimeCell={timingLocked ? isUserAddedLine : undefined}
            // ...and the line it may move within is the space its neighbours
            // leave it. Only here: SUB-36's media-subtitle card is meant to
            // sit wherever it likes, so this must never be on by default.
            boundNeighbours={subtitleFileWithFootage}
            snapEnabled={snapOn}
            {...rowProps}
            // AQU-646: the stretches of film with no line of their own. Only
            // this arrangement offers them — everywhere else the lane is
            // exactly as it was.
            emptySpans={addableSpans}
            onAddLine={canAddLine && onAddLine ? (s, e) => void onAddLine(s, e) : undefined}
            // Anyone who may restructure the project may take back any line,
            // imported ones included: the project's "who can add and remove
            // cells" setting decides who that is (AQU-2632), and the
            // confirmation dialog upstream is what makes it safe.
            canRemove={canAddLine ? () => true : undefined}
            onRemove={onRemoveLine}
            // Only THIS subtitle row takes part in linking. The target-subtitles
            // row below draws the same cells, and giving both an overlay would
            // put two click targets on one line for the same pairing.
            linkOverlay={textLinkOverlay}
          />
        )
      case "source-audio":
        // Two tenants, and which one shows up is decided by the CELLS, never by
        // whether a video is linked. An imported recording's dialogue lane,
        // whose source split is FROZEN at import and never retimable (round 6 —
        // that split is the recording's own segmentation, not imported timing,
        // so the timing lock has no claim on it); or, when there are no media
        // cells at all, the audio VTT's cues — which the lock DOES govern —
        // transcript chips over the film's own speech, with a dashed empty chip
        // across each stretch where nobody talks.
        return dialogue.length > 0 ? (
          <TimelineLane key={track.id} cells={dialogue} variant="dialogue" retimable={false} {...rowProps}
            {...(sourceClipExtras ? { cardExtras: sourceClipExtras } : {})} />
        ) : (
          audioCueLane(track.id, null, { startSec: rowProps.viewStartSec, endSec: rowProps.viewEndSec })
        )
      case "target-subtitles":
        // The translation of each cue, at the cue's own timings — the same
        // cells as the Subtitles row above, showing their other side (see
        // TimelineCard's labelText). Frozen: moving a translation would mean
        // moving the cue, which is the source row's timing and not ours.
        return (
          <TimelineLane
            key={track.id}
            cells={subtitle}
            variant="target-subtitle"
            retimable={false}
            {...rowProps}
            // The same pencil, in the same silences, doing the same thing —
            // and that is the point (Sam, 2026-08-13). It creates the SAME cell
            // the source row's pencil creates, because these two rows are two
            // views of one set of cues. Offering it on one row and not the
            // other would have the user learn which half of a pair of identical
            // rows accepts a new line, which is a rule with no reason behind it.
            emptySpans={addableSpans}
            onAddLine={canAddLine && onAddLine ? (s, e) => void onAddLine(s, e) : undefined}
          />
        )
      case "target-audio":
        return (
          <TargetAudioLane
            key={track.id}
            items={targetItems}
            layout={layout}
            getOtherLayout={getOtherLayout}
            pxPerSec={pxPerSec}
            viewStartSec={rowProps.viewStartSec}
            viewEndSec={rowProps.viewEndSec}
            selectedId={selectedId}
            selectedTakeCellId={takeSelCellFor(RECORDING_SLOT)}
            missingTakeKeys={missingTakeKeys}
            editable={editable}
            masterHonorsTrims={masterHonorsTrims}
            snapEnabled={snapOn && !audioFirst}
            onSelect={selectFromChip}
            onSelectTake={(cellId, audioId) => {
              setSelectedTake({ cellId, slot: RECORDING_SLOT })
              if (audioId) onTakeChosen?.(cellId, audioId)
            }}
            onSeek={laneProps.onSeek}
            // AQU-2215 (Sam, Oct 27): dragging a take is NOT withheld when the
            // file follows its recordings any more. A chip's position is still
            // computed there, but one part of it is a stored placement — the
            // pause before the take (AQU-2204) — and that is what the drag
            // changes. `TimelineLayout` inverts the gesture per mode and says
            // which takes can hold a pause at all, so the mode question is
            // answered in one module instead of by withholding the handler.
            onRetimeTarget={onRetimeTarget}
            onMoveTakeRooms={onMoveTakeRooms}
            onTrimTarget={onTrimTarget}
            bladeActive={bladeActive}
            onCutTarget={cutOne}
            takeMenu={takeMenuFor(RECORDING_SLOT)}
            takeVoiceFor={takeVoiceFor}
            getPlayheadSec={getPlayheadSec}
            onOpenRecording={onOpenRecording ? (cellId) => onOpenRecording(cellId, RECORDING_SLOT) : undefined}
            onPickGhost={onPickGhost}
            pickedGhostIds={pickedGhostIds}
            makingSpeechCellIds={makingSpeechCellIds}
            emptyCells={emptyTargets}
            // AQU-2503: a hidden line's dashed line, without its tab.
            hiddenMarkers={hiddenMarkersIn(rowProps.viewStartSec, rowProps.viewEndSec)}
            // AQU-646: the mic over a stretch with no cell at all creates the
            // blank line first, then opens the recorder — same line the "T"
            // above would have made.
            emptySpans={addableSpans}
            onAddLineAndRecord={
              canAddLine && onAddLine ? (s, e) => void onAddLine(s, e, { thenRecord: true }) : undefined
            }
            // AQU-646: what the lane's waveform loader needs. Same three the
            // detail pane already hands useClipAudioMissing; without them the
            // lane simply draws no waveforms, which is what its own tests get.
            projectId={project?.id ?? null}
            fileId={fileId}
            session={session ?? null}
            // AQU-490: the project's required number of audio validators.
            // The lane defaults it to 1 when absent, so leaving it out did not
            // look like a bug — it looked like a fully validated clip after a
            // single vote, on a project asking for two.
            validationRequirementAudio={project ? readValidationCountAudio(project) : 1}
            color={track.color}
            // AQU-2235: a muted dub row's takes at half strength.
            muted={!trackHeard(audibility, "target")}
          />
        )
      // ── The two kinds a USER makes (stage 2) ────────────────────────────
      case "folder":
        return (
          <TimelineFolderLane
            key={track.id}
            trackId={track.id}
            collapsed={row.collapsed}
            spans={row.collapsed ? row.members.flatMap(summarySpansForTrack) : NO_SUMMARY_SPANS}
            pxPerSec={pxPerSec}
            viewStartSec={rowProps.viewStartSec}
            viewEndSec={rowProps.viewEndSec}
          />
        )
      case "audio": {
        // An added audio track, drawing the same lane the derived dub row does
        // — that IS the point of it — but resolved at its OWN slot.
        //
        // Stage 2 rendered this item-less and `editable={false}` on purpose:
        // recording was wired to the default track's slot, so a mic here would
        // have silently recorded onto track 1. Now that the slot exists, both
        // withholdings come off together, and `onOpenRecording` carries the
        // slot so the take lands where the mic was pressed.
        //
        // NO `emptySpans` / `onAddLineAndRecord`: those mint a SOURCE cell,
        // which every track shares. Adding lines stays with the rows that own
        // the segmentation.
        const own = targetItemsForTrack(track)
        return (
          <TargetAudioLane
            key={track.id}
            items={own.items}
            layout={layout}
            getOtherLayout={getOtherLayout}
            pxPerSec={pxPerSec}
            viewStartSec={rowProps.viewStartSec}
            viewEndSec={rowProps.viewEndSec}
            selectedId={selectedId}
            selectedTakeCellId={takeSelCellFor(slotForTrack(track.id))}
            missingTakeKeys={missingTakeKeys}
            editable={editable}
            masterHonorsTrims={masterHonorsTrims}
            // AQU-2252: a layer's takes snap as they do following the source.
            snapEnabled={snapOn && (!audioFirst || track.setsLineLengths === false)}
            onSelect={selectFromChip}
            onSelectTake={(cellId, audioId) => {
              setSelectedTake({ cellId, slot: slotForTrack(track.id) })
              if (audioId) onTakeChosen?.(cellId, audioId)
            }}
            onSeek={laneProps.onSeek}
            onRetimeTarget={onRetimeTarget}
            onMoveTakeRooms={onMoveTakeRooms}
            onTrimTarget={onTrimTarget}
            bladeActive={bladeActive}
            onCutTarget={cutOne}
            takeMenu={takeMenuFor(slotForTrack(track.id), track.setsLineLengths === false)}
            takeVoiceFor={takeVoiceFor}
            getPlayheadSec={getPlayheadSec}
            emptyCells={own.empty}
            hiddenMarkers={hiddenMarkersIn(rowProps.viewStartSec, rowProps.viewEndSec)}
            // AQU-2432 (Sam, Nov 9): a line with no room is marked on every
            // track whose takes are laid end to end; a track made a layer
            // (music, effects) has no seam to mark.
            lineMarkers={track.setsLineLengths !== false}
            onOpenRecording={onOpenRecording ? (cellId) => onOpenRecording(cellId, slotForTrack(track.id)) : undefined}
            projectId={project?.id ?? null}
            fileId={fileId}
            session={session ?? null}
            // AQU-490: the project's required number of audio validators.
            // The lane defaults it to 1 when absent, so leaving it out did not
            // look like a bug — it looked like a fully validated clip after a
            // single vote, on a project asking for two.
            validationRequirementAudio={project ? readValidationCountAudio(project) : 1}
            color={track.color}
            laneTestId={`tl-target-lane-${track.id}`}
            // AQU-2235: …and an added track's, by its own slot's flag.
            muted={!trackHeard(audibility, slotForTrack(track.id))}
          />
        )
      }
      // AQU-646 stage 2: THIS DEFAULT IS THE POINT OF THE FUNCTION RETURNING
      // ReactNode. `undefined` is a perfectly valid ReactNode, so without it a
      // switch that has not learned a new kind returns nothing AND COMPILES —
      // and the failure is not "the lane is broken", it is that the gutter row
      // still renders while its lane does not, so every row below is one row
      // out of alignment with its label and `beginTrackDrag`'s hit-testing
      // silently addresses the wrong track. The `never` assignment turns that
      // into a compile error at the moment a kind is added.
      default: {
        const _exhaustive: never = track.kind
        void _exhaustive
        return null
      }
    }
  }

  // The timeline's own settings, straight in its corner ⋯ (Sam, Oct 27: no
  // submenu): the toggles and steppers that used to crowd the right of its
  // toolbar, which the one 40 px bar has no room for. Same handlers, testids.
  const stepper = (label: string, readout: string, less: { aria: string; title?: string; icon: typeof Minus; run: () => void }, more: { aria: string; title?: string; icon: typeof Plus; run: () => void }) => (
    <div className="flex items-center gap-2 px-1.5 py-1 text-sm">
      <span className="flex-1">{label}</span>
      <div className="inline-flex items-center rounded-md border border-border">
        <button type="button" aria-label={less.aria} title={less.title} onClick={less.run} className="px-1.5 py-1 text-foreground/70 hover:bg-muted">
          <less.icon className="h-3.5 w-3.5" />
        </button>
        <span className="border-x border-border px-2 font-mono text-[11px] tabular-nums text-muted-foreground">{readout}</span>
        <button type="button" aria-label={more.aria} title={more.title} onClick={more.run} className="px-1.5 py-1 text-foreground/70 hover:bg-muted">
          <more.icon className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
  // Board 55, option E: Add track is a + beside "Tracks" in the corner cell,
  // next to its Full screen / Fold / ⋯ — where the tracks are — not in the top
  // bar; with the track names narrowed (room for two squares only) its two
  // choices are in that ⋯.
  //
  // AQU-646 stage 2: ADDING A TRACK IS A BUTTON, NOT A RIGHT-CLICK (Sam,
  // 2026-08-22). Right-click is for the tracks that already exist; a project
  // that has just turned track editing on has none of the new ones yet, so the
  // way in has to be somewhere you can see. It renders only when the setting
  // is on and the person is a maintainer — the whole control, not a disabled
  // one.
  const addTrackItems: OverflowMenuItem[] = trackEditing ? [
    {
      id: "add-audio",
      label: t("editor.timeline.trackAddTrack"),
      icon: AudioLines,
      onClick: () => setAddingTrack(true),
    },
    {
      id: "add-folder",
      label: t("editor.timeline.trackAddFolder"),
      icon: FolderPlus,
      // A folder needs no decisions — it has no alignment and holds
      // nothing yet — so it is made immediately and named in place,
      // rather than through a dialog whose only field is a name.
      onClick: () => {
        const folderId = trackEditing.onAdd({
          kind: "folder",
          // The STORED name, not the menu's label. Naming it
          // `t(...)` put the creator's UI language into a synced
          // field, so a folder made in Thai read as Thai for
          // everyone — and being a constant, every folder on a file
          // was called the same thing (2026-08-28).
          name: nextFolderName(tracks),
        })
        setRenamingTrackId(folderId)
      },
    },
  ] : []
  const addTrackMenu = addTrackItems.length > 0 ? (
    <OverflowMenu
      items={addTrackItems}
      triggerVariant="ghost"
      triggerSize="icon-xs"
      triggerClassName={CORNER_ICON_BTN}
      triggerTooltip={t("editor.timeline.trackAdd")}
      triggerIcon={Plus}
      testId="tl-add-track"
      ariaLabel={t("editor.timeline.trackAdd")}
      // Still drops below the +. align start keeps the panel's leading edge
      // on the button, so the list grows across the lanes instead of back
      // over the track names. "start" follows the page direction.
      side="bottom"
      align="start"
    />
  ) : null
  const addTrackMenuItems = addTrackItems.length > 0 ? (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="text-[11px] uppercase tracking-wide">{t("editor.timeline.trackAdd")}</DropdownMenuLabel>
      {addTrackItems.map((item) => (
        <DropdownMenuItem key={item.id} onClick={item.onClick} data-testid={`tl-menu-${item.id}`}>
          {item.icon && <item.icon />}
          {item.label}
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  ) : null
  // Where undo, redo and the blade go while the tools are in the top bar.
  const compactEditItems = compactTools && (onHistoryResult || (onCutTargets && editable)) ? (
    <>
      <DropdownMenuGroup>
        {onHistoryResult && (
          <>
            <DropdownMenuItem disabled={!history.canUndo} onClick={() => runHistory("undo")} data-testid="tl-menu-undo">
              <Undo2 />
              {history.nextUndo
                ? t("editor.history.undoTooltip", { step: stepLabel(t as never, history.nextUndo) })
                : t("editor.history.nothingToUndo")}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!history.canRedo} onClick={() => runHistory("redo")} data-testid="tl-menu-redo">
              <Redo2 />
              {history.nextRedo
                ? t("editor.history.redoTooltip", { step: stepLabel(t as never, history.nextRedo) })
                : t("editor.history.nothingToRedo")}
            </DropdownMenuItem>
          </>
        )}
        {onCutTargets && editable && (
          <DropdownMenuCheckboxItem
            checked={bladeActive}
            disabled={!canCut}
            onCheckedChange={(on) => setBladeOn(on)}
            data-testid="tl-menu-blade"
            // AQU-2585: refused, it keeps its name, the reason behind its (i).
            {...(splitRefusal
              ? { "aria-describedby": bladeReasonId, "aria-label": t("editor.timeline.bladeToggleAria") }
              : {})}
          >
            {splitRefusal ? (
              <MenuItemBody
                icon={<Scissors />}
                label={t("editor.timeline.bladeToggleAria")}
                texts={[splitRefusal]}
                textId={bladeReasonId}
                testId="tl-menu-blade"
              />
            ) : (
              <>
                <Scissors />
                {t("editor.timeline.bladeToggleAria")}
              </>
            )}
          </DropdownMenuCheckboxItem>
        )}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
    </>
  ) : null
  const timelineSettings = (
    <>
      {/* Meeting 2026-08-05: generated voices default to compressed
          playback; fast connections can opt into the original WAV. Mic
          recordings have no lossless form. AQU-2260 (Sam, Oct 29): nothing
          explains the row on hover — its words name it, its tick is its
          state. */}
      <DropdownMenuCheckboxItem
        checked={audioQuality === "original"}
        onCheckedChange={(on) => setAudioQualityPref(on ? "original" : "compressed")}
        data-testid="tl-quality-toggle"
      >
        <AudioLines />
        {t("editor.timeline.qualityToggleAria")}
      </DropdownMenuCheckboxItem>
      {/* AQU-2251 (Sam, Oct 28): on, playback steps over a line with nothing
          to hear (a stand-in nobody has recorded yet); off, it plays the
          line through in silence for its length. The queue and the built-in
          clock read the same remembered setting. Oct 29: shown only where it
          can change something — a line with nothing to play, not hidden. */}
      {skipSilentLinesApplies && <SkipSilentLinesItem applies={skipSilentLinesApplies} />}
      {/* SUB-53: nothing to snap to when positions are computed. */}
      {!audioFirst && (
        <DropdownMenuCheckboxItem
          checked={snapOn}
          onCheckedChange={(on) => timelineSnapPref.set(on)}
          data-testid="tl-snap-toggle"
        >
          <Magnet />
          {t("editor.timeline.snapToggleAria")}
        </DropdownMenuCheckboxItem>
      )}
      <DropdownMenuCheckboxItem
        checked={follow}
        onCheckedChange={(next) => {
          // AQU-2264: off turns the preference off. On takes the playhead
          // back: after a manual scroll that is all it does; when the
          // preference was off, it turns it on.
          if (!next) timelineFollowPlayheadPref.set(false)
          else {
            setFollowReleased(false)
            if (!followPref) timelineFollowPlayheadPref.set(true)
          }
          if (next) {
            const el = scrollRef.current
            if (el) {
              const target = computeFollowScroll(
                secToPx(clock.displaySec() - clipStartSec, pxPerSec), el.scrollLeft, el.clientWidth, trackWidthPx,
              )
              if (target != null) scrollTrackTo(target)
            }
          }
        }}
        data-testid="tl-follow-toggle"
      >
        <LocateFixed />
        {t("editor.timeline.followPlayhead")}
      </DropdownMenuCheckboxItem>
      {/* AQU-646 stage 3b: the gutter's two widths, all rows at once (Sam,
          2026-08-24). It was the « » in the corner; chevrons are gone from
          the layout, so it is a setting beside the others. */}
      <DropdownMenuCheckboxItem
        checked={!gutterCollapsed}
        onCheckedChange={(on) => setGutterCollapsed(!on)}
        data-testid="tl-gutter-toggle"
      >
        <Rows3 />
        {t("editor.timeline.gutterExpandAria")}
      </DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
      {stepper(
        t("editor.dock.zoom"),
        `${(pxPerSec / ZOOM_DEFAULT).toFixed(1)}×`,
        { aria: t("editor.timeline.zoomOut"), icon: Minus, run: () => applyZoom(pxPerSec / 1.3) },
        { aria: t("editor.timeline.zoomIn"), icon: Plus, run: () => applyZoom(pxPerSec * 1.3) },
      )}
      {/* Stage 3: the vertical zoom beside the horizontal one, and the
          readout says pixels so the two are never confused. */}
      {stepper(
        t("editor.dock.rowHeight"),
        `${rowH}px`,
        { aria: t("editor.timeline.rowsShorterAria"), title: t("editor.timeline.rowsShorterTooltip"), icon: ChevronsDownUp, run: () => applyRowHeight(rowH / 1.3) },
        { aria: t("editor.timeline.rowsTallerAria"), title: t("editor.timeline.rowsTallerTooltip"), icon: ChevronsUpDown, run: () => applyRowHeight(rowH * 1.3) },
      )}
    </>
  )

  // The timeline's tools, in the top bar's order (canvas board 55, option E):
  // Sources (the film first in it), Timing, a thin divider, Check — then any
  // passing notes (hidden tracks, unlocked timings, Bluetooth). Add track is
  // the corner's +; in the bar the editing tools and the settings the 40 px
  // bar has no room for live in the corner ⋯ (`timelineSettings`).
  const topTools = (
    <>
      {/* 2026-12-03 (Ryder: "I simply cannot figure out how to link a video"):
          while the file has no film, linking one is a labelled button in the
          bar, not only an icon-only Sources menu's row. The row stays, for
          its linked / not-linked state. */}
      {showSources && onRequestLinkVideo && canLinkVideo && !coreMediaUrl && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 shrink-0 gap-1.5 px-2"
          data-testid="tl-link-film"
          onClick={onRequestLinkVideo}
        >
          <Film className="h-3.5 w-3.5" aria-hidden />
          {t("importExport.youtube.linkVideo")}
        </Button>
      )}
      {/* AQU-646 stage 6: ONE menu for everything that attaches material to
          the file already open — the film, the heard lines, the cast — as
          distinct from the Import button, which mints a NEW file. Three
          separate buttons said nothing about what a file already had;
          a menu row can carry its state, so "548 imported" replaces a
          label that had to choose between "Import" and "Replace" and got
          it wrong either way.

          Built from `items`, not three hardcoded rows: stage 8's untimed
          pocket bin is the same category and will want a fourth. */}
      {sourceMenuItems.length > 0 && sourcesUsable && (
        <OverflowMenu
          items={sourceMenuItems}
          triggerVariant="outline"
          triggerSize="icon-sm"
          // Board 55, option E: its icon alone — no chevron (Sam, Oct 28:
          // "shouldn't have a dropdown arrow"), like Check beside it.
          // D#24: one name, "Sources", on hover, for screen readers and as
          // the menu's own heading (it was "Film and sources", "Attach
          // material to this file" and "Sources").
          triggerTooltip={t("editor.timeline.sourcesMenu")}
          triggerIcon={FolderInput}
          testId="tl-sources-menu"
          ariaLabel={t("editor.timeline.sourcesMenu")}
        />
      )}
      {/* AQU-2204: the file's one Timing control ("Follows source" /
          "Follows recordings"), after Sources in the top bar (board 55).
          `onChangeTimingMode` absent = below project lead = plain text;
          nothing else ever locks it (Sam, Oct 28). */}
      {!hideTimingMode && (
        <TimingModeControl
          size="bar"
          mode={timingMode}
          onChange={onChangeTimingMode}
          sourceUnavailable={timingSourceUnavailable}
          lengths={timingLengths}
          // AQU-2204: ONE (i) for the dashed stand-in lines, not one per chip
          // — at the foot of the Timing menu since board 55.
          standInInfo={layout.programme?.slots.some((slot) => slot.standIn) ? t("editor.timeline.standInInfo") : undefined}
        />
      )}
      {/* Board 55, option E: a thin divider between what the file is (Sources,
          Timing) and its state (Check, then History beside it). */}
      {topToolsSlot && <span aria-hidden data-testid="tl-tools-divider" className="mx-0.5 h-5 w-px shrink-0 bg-border" />}
      {/* Stage 4: linking mode. An explicit toggle, off by default, because
          while it is off clicking must stay exactly what it always was —
          seek, select, drag, trim. Only offered once there are cues to pair
          with and the file is editable. */}
      {checkMenuItems.length > 0 && (
        <OverflowMenu
          items={checkMenuItems}
          triggerVariant="outline"
          triggerSize="icon-sm"
          // The square sits in the bar, not on the window's edge. The panel
          // opens from the button's left edge, the same way Timing does.
          align="start"
          triggerTooltip={t(linkingMode ? "editor.timeline.checkMenuLinking" : "editor.timeline.checkMenu")}
          triggerIcon={cueLinksPending ? Spinner : ClipboardCheck}
          // Armed linking is a MODE, so the control has to look different
          // while it is on — the confusing state Sam hit was one where
          // nothing on screen said which way it was set.
          triggerClassName={cn(
            "relative",
            linkingMode &&
              "bg-violet-100 text-violet-700 hover:bg-violet-100 dark:bg-violet-950 dark:text-violet-300",
          )}
          // THE COUNT RIDES ON THE TRIGGER, not on an item — a badge you
          // have to open a menu to see is not doing a badge's job.
          triggerBadge={
            characterDisagreements > 0 ? (
              <span
                data-testid="tl-check-count"
                // On the square's corner, as the mock-up draws it.
                className="absolute -end-1.5 -top-1.5 rounded-full bg-amber-500 px-1 text-[10px] leading-4 font-semibold text-white"
              >
                {characterDisagreements}
              </span>
            ) : undefined
          }
          testId="tl-check-menu"
          ariaLabel={t("editor.timeline.checkMenuAria")}
        />
      )}
      {/* AQU-1767: Undo / Redo — the edit history, app-wide. */}
      {onHistoryResult && !compactTools && (
        <>
          <AppTooltip
            content={
              history.nextUndo
                ? t("editor.history.undoTooltip", { step: stepLabel(t as never, history.nextUndo) })
                : t("editor.history.nothingToUndo")
            }
          >
            <button
              type="button"
              aria-label={t("editor.history.undoAria")}
              data-testid="tl-undo"
              disabled={!history.canUndo}
              onClick={() => runHistory("undo")}
              className="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-1 text-foreground/70 hover:bg-muted disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
          </AppTooltip>
          <AppTooltip
            content={
              history.nextRedo
                ? t("editor.history.redoTooltip", { step: stepLabel(t as never, history.nextRedo) })
                : t("editor.history.nothingToRedo")
            }
          >
            <button
              type="button"
              aria-label={t("editor.history.redoAria")}
              data-testid="tl-redo"
              disabled={!history.canRedo}
              onClick={() => runHistory("redo")}
              className="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-1 text-foreground/70 hover:bg-muted disabled:opacity-40"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </AppTooltip>
        </>
      )}
      {/* AQU-1767: the blade. (Sam, 2026-10-14: no "cut at the playhead"
          button — it cut every voice track at once. S splits the one
          selected take at the playhead instead.) */}
      {onCutTargets && editable && !compactTools && (
        <>
          <AppTooltip
            content={
              // AQU-2585: greyed below Contributor, it says why on a click.
              splitRefusal
                ?? (bladeActive
                  ? t("editor.timeline.bladeOnTooltip")
                  : t("editor.timeline.bladeOffTooltip"))
            }
          >
            <button
              type="button"
              aria-label={t("editor.timeline.bladeToggleAria")}
              aria-pressed={bladeActive}
              data-testid="tl-blade-toggle"
              disabled={!canCut}
              onClick={() => setBladeOn((on) => !on)}
              className={cn(
                "inline-flex items-center rounded-md border border-border px-1.5 py-1 disabled:opacity-40",
                bladeActive
                  ? "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300"
                  : "bg-background text-foreground/70 hover:bg-muted",
              )}
            >
              <Scissors className="h-3.5 w-3.5" />
            </button>
          </AppTooltip>
        </>
      )}
      {/* AQU-1684: THE WAY BACK. Present exactly while this person has
          hidden something on this file, so a lane never vanishes without
          trace: it names how many, and lists each to show again. */}
      {hiddenTracks.length > 0 && (
        <OverflowMenu
          items={[
            { id: "hidden-note", type: "label", label: t("editor.timeline.hiddenTracksNote") },
            ...hiddenTracks.map((track) => ({
              id: `show-${track.id}`,
              label: t("editor.timeline.showTrack", { name: track.name }),
              icon: Eye,
              testId: `tl-show-track-${track.id}`,
              onClick: () => showTracks([track.id]),
            })),
            ...(hiddenTracks.length > 1
              ? [
                  { id: "show-all-sep", type: "separator" as const },
                  {
                    id: "show-all",
                    label: t("editor.timeline.showAllTracks"),
                    testId: "tl-show-all-tracks",
                    onClick: () => showTracks(hiddenTracks.map((track) => track.id)),
                  },
                ]
              : []),
          ]}
          triggerVariant="outline"
          triggerLabel={t("editor.timeline.hiddenTracks", { count: hiddenTracks.length })}
          triggerIcon={EyeOff}
          testId="tl-hidden-tracks"
          ariaLabel={t("editor.timeline.hiddenTracksAria")}
        />
      )}
      {/* AQU-646: the reminder, for as long as the project is unlocked.
          Sam: "the app should remind you when you're unlocked." A toast
          would be exactly wrong here — it goes away, and the whole risk is
          somebody leaving a project unlocked for a week without noticing.
          This sits in the toolbar and does not leave until the lock is back
          on, which is also why it is deliberately plain rather than an
          alarm: it is a state, not an error. */}
      {!timingLocked && (
        <span
          data-testid="tl-timing-unlocked"
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-400"
        >
          <LockOpen className="h-3 w-3" />
          {t("editor.timeline.timingsUnlocked")}
        </span>
      )}
      {/* AQU-646: the playhead is already shifted back by the delay the
          browser reports, so this does NOT say "there is latency" — it says
          the part we cannot measure is still there. Shown only on a path
          slow enough that the reading is untrustworthy, which in practice
          means Bluetooth. Sam, 2026-10-15: a short amber word beside the
          heading (after the timing switch, when there is one), the full
          message behind its info button — it was a full-width line.
          AQU-2260 (Sam, Oct 29): plain amber text, never a pill. */}
      {outputLatencySec >= HIGH_LATENCY_SEC && (
        <span
          data-testid="tl-output-latency-note"
          className="ms-1 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300"
        >
          {t("editor.timeline.bluetoothPill")}
          {/* AQU-2260: the same click-open note as every toolbar (i). */}
          <InfoNote
            label={t("editor.timeline.bluetoothPillInfo")}
            testId="tl-output-latency-info"
            className="rounded-full p-0 text-amber-700/80 hover:text-amber-800 aria-expanded:text-amber-800 dark:text-amber-300/80 dark:hover:text-amber-200"
            iconClassName="h-3 w-3"
          >
            {t("editor.timeline.outputLatencyNote")}
          </InfoNote>
        </span>
      )}
      {/* The two states in which the overlay would otherwise lie by
          omission get a sentence instead of paint (2026-08-14: a dead
          links table rendered as every chip confidently amber). */}
      {linkingAvailable && linkingMode && cueLinksFailed && (
        <span
          data-testid="tl-linking-notice"
          className="text-xs text-red-600 dark:text-red-400"
        >
          {t("editor.timeline.pairingsFailed")}
        </span>
      )}
      {linkingAvailable && linkingMode && !cueLinksFailed && neverPaired && (
        <span data-testid="tl-linking-notice" className="text-xs text-muted-foreground">
          {t("editor.timeline.neverPaired", { repairAll: t("editor.timeline.cueLinkRepairAll") })}
        </span>
      )}
    </>
  )

  function renderGutterBlocks(renderRow: (row: TrackRow, index: number) => ReactNode) {
    const blocks: { row: TrackRow; index: number; members: { row: TrackRow; index: number }[] }[] = []
    trackRows.forEach((row, index) => {
      if (row.depth === 1) blocks[blocks.length - 1]?.members.push({ row, index })
      else blocks.push({ row, index, members: [] })
    })
    const sortable = Boolean(onReorderTrack)
    const allowCrossing = Boolean(trackEditing)
    const rootIds = blocks.map((block) => block.row.track.id)
    return (
      <TrackSortableList id={TIMELINE_ROOT_GROUP} items={rootIds}>
        {blocks.map((block) => {
          const folderId = block.row.track.kind === "folder" ? block.row.track.id : null
          const open = folderId != null && !block.row.collapsed && block.members.length > 0
          const renaming = renamingTrackId === block.row.track.id
          const draggable = !renaming && canDragTrack(block.row, trackRows, allowCrossing)
          // The cross-folder gap, converted from flattened row space into
          // this block's nesting: the block paints its heading's slide, and
          // each member paints only what is left of its own slide once the
          // block's is taken off (its lane adds the block's back on).
          return (
            <GapShiftedTrackBlock
              key={block.row.track.id}
              gutterDrag={gutterDrag}
              sortable={sortable}
              id={block.row.track.id}
              group={TIMELINE_ROOT_GROUP}
              draggable={draggable}
              onShift={reportLaneShift}
            >
              {renderRow(block.row, block.index)}
              {open && folderId && (
                <TrackSortableList id={folderId} items={block.members.map((member) => member.row.track.id)}>
                  {block.members.map((member) => {
                    const memberRenaming = renamingTrackId === member.row.track.id
                    const memberDraggable = !memberRenaming && canDragTrack(member.row, trackRows, allowCrossing)
                    return (
                      <GapShiftedTrackBlock
                        key={member.row.track.id}
                        gutterDrag={gutterDrag}
                        folderId={folderId}
                        sortable={sortable}
                        id={member.row.track.id}
                        group={folderId}
                        draggable={memberDraggable}
                        onShift={reportLaneShift}
                      >
                        {renderRow(member.row, member.index)}
                      </GapShiftedTrackBlock>
                    )
                  })}
                </TrackSortableList>
              )}
            </GapShiftedTrackBlock>
          )
        })}
      </TrackSortableList>
    )
  }

  function drawnLane(row: TrackRow, startSec: number, endSec: number): ReactNode {
    // A folder's band summarises its members, so a reorder inside it redraws it.
    if (row.track.kind === "folder") return laneForTrack(row, { startSec, endSec })
    const key = `${row.track.id}|${startSec}|${endSec}`
    if (reuseDrawnLanes && drawnLanes.has(key)) return drawnLanes.get(key)
    const lane = laneForTrack(row, { startSec, endSec })
    drawnLanes.set(key, lane)
    return lane
  }

  /** One column of lanes: the film, pinned above every track (alone, or as an
   *  imported film's folder), then the track rows. Each column of the
   *  horizontal list draws its own copy over its own stretch of time, so the
   *  film's strip and pieces are placed from the column's origin like any chip
   *  (FilmTrackLane, `useTimelineOriginPx`). */
  function renderLaneColumn(startSec: number, endSec: number) {
    const win = { startSec, endSec }
    return (
      <>
        {coreMediaUrl && !filmFolder && filmLane(win)}
        {filmFolderLanes(win)}
        {renderTrackRows(startSec, endSec)}
      </>
    )
  }

  function renderTrackRows(startSec: number, endSec: number) {
    return trackRows.map((row) => {
      const lane = drawnLane(row, startSec, endSec)
                // A row with NO MENU CAPABILITY at all — a viewer — is the row
                // that shipped, byte for byte. That flag is role-derived and
                // never flips mid-session, so this early return costs nothing.
                //
                // AN EMPTY MENU IS NOT THAT CASE, and used to share this line
                // (2026-08-28). `trackMenuEmpty` flips DURING INTERACTION: with
                // rename-only clearance, selecting a second track empties the
                // menu for every selected row at once. That swapped this
                // element between `lane` and `ContextMenu` at the same key —
                // different type, so React unmounted and remounted every one of
                // them. The tint vanishing was the visible half; the rest was
                // worse. A remount runs `TargetAudioChip`'s cleanup, which
                // STOPS A PLAYING PREVIEW; it empties `useTargetChipPeaks`'
                // session cache, so every visible waveform refetches and
                // redecodes; and it drops any in-flight drag. Ctrl-clicking a
                // second track silenced audio you were listening to.
                //
                // So the menu stays MOUNTED and only its content is withheld.
                // Consequence to know: a right-click on an empty-menu row now
                // does nothing at all, where before it showed the browser's own
                // menu (no trigger was mounted to swallow it). That is the same
                // answer a chip already gives, and it is the price of not
                // remounting the lane under a playing take.
                if (!hasTrackMenu) return lane
                const menuEmpty = trackMenuEmpty(row.track.id)
                return (
                  // Sam's ruling: right-click ANYWHERE in a track that is not a
                  // chip. So the lane gets the same menu the label does.
                  //
                  // THE WRAPPER MUST CREATE NO STACKING CONTEXT — no `relative`,
                  // no `isolate`, no `z-*`, no `transform`, no `filter`.
                  // TargetAudioLane's own root carries `isolate` specifically so
                  // chip z-indexes stack WITHIN the lane and never over the
                  // playhead, and a stacking context one level up would undo
                  // exactly that. A bare block element is the whole wrapper, and
                  // the lane inside it is a fixed row height, so it adds no
                  // geometry either.
                  <ContextMenu
                    key={row.track.id}
                    onOpenChange={(open) => { if (open) onTrackContextMenu(row.track.id) }}
                  >
                    {/* AQU-646 stage 2b: the selection reaches ACROSS the whole
                        track, not just its name — otherwise selecting a track
                        highlights a 128px label and says nothing about the
                        thing you actually selected. Fainter than the gutter's
                        tint because it sits under the chips rather than behind
                        text, and `bg-*` creates no stacking context, so the
                        rule above still holds. */}
                    <ContextMenuTrigger
                      render={
                        <div
                          ref={bindLaneShift}
                          data-tl-track-lane={row.track.id}
                          data-tl-lane-group={row.depth === 1 ? row.track.groupId ?? undefined : undefined}
                          // In the air it is drawn over the lanes it crosses,
                          // a folder's band included, and under the playhead
                          // (z-20). Only then: at rest, the rule above holds.
                          className={cn(
                            "data-[tl-lifted]:relative data-[tl-lifted]:z-10",
                            selectedTrackIdSet.has(row.track.id)
                              ? "bg-accent/40 data-[tl-lifted]:bg-[color-mix(in_oklab,var(--color-accent)_40%,var(--color-background))]"
                              : "data-[tl-lifted]:bg-background",
                          )}
                          // AQU-1684: a drag under way in this lane keeps it
                          // from being hidden. Capture, because the chips own
                          // their pointerdown.
                          onPointerDownCapture={(e) => pressLane(row.track.id, e)}
                        />
                      }
                    >
                      {lane}
                    </ContextMenuTrigger>
                    {!menuEmpty && (
                      <ContextMenuContent className="w-[236px]">{trackMenu(row.track)}</ContextMenuContent>
                    )}
                  </ContextMenu>
                )
    })
  }

    // Stage 3: the editor FILLS the height it is given, and gives it all to the
    // tracks. It sits in a resizable panel now, so it no longer sizes itself to
    // its content (which is what the 2026-08-07 note here used to say) — every
    // piece of chrome is `shrink-0` and the track grid is the sole `flex-1
    // min-h-0`, so dragging the divider lengthens and shortens the scrolling
    // stack and nothing else. `overflow-hidden` is what makes that true rather
    // than merely intended: without it the grid reports its content height, the
    // flex floor keeps the panel from shrinking, and there is no scrollbar.
    //
    // The custom properties are the whole vertical zoom: they are inherited by
    // the gutter labels, all four lanes and every chip on them, so the geometry
    // exists in exactly one place. The context beside them carries the same
    // numbers to the components that need to make DECISIONS about the height
    // (which pieces of a chip still fit) rather than merely be that tall.
    return (
    <div
      ref={editorRef}
      data-testid="tl-editor"
      data-tl-lane-epoch={laneEpoch.current}
      className="relative flex h-full min-h-0 flex-col overflow-hidden"
      style={
        {
          "--tl-row-h": `${rowMetrics.rowH}px`,
          "--tl-chip-h": `${rowMetrics.chipH}px`,
          "--tl-chip-top": `${rowMetrics.chipPad}px`,
        } as CSSProperties
      }
    >
      {/* Media redesign, layout (canvas board 23): the timeline has NO title
          row. Its tools go up into the view's one 40 px top bar — the
          workspace's "media-top-tools" slot, after the film — and its layout
          controls and settings sit in its corner cell beside "Tracks". Where
          there is no top bar (outside the media view, and in the tests) the
          same tools render in a plain row here instead. */}
      {topToolsSlot ? createPortal(
        <div className="flex shrink-0 items-center gap-1.5">{topTools}</div>,
        topToolsSlot,
      ) : (
        <div
          data-testid="tl-tools-row"
          className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-muted/30 px-3 py-1.5"
        >
          {topTools}
        </div>
      )}

      {/* Pre-merge round: recordings from before duration capture have no
          measured length — their chips draw at guessed widths, and Free
          timing cannot lay them out. The fix is deliberate (a button), never
          silent: measuring downloads and decodes each recording, then saves
          only the length. */}
      {legacyMeasure && legacyMeasure.count > 0 && !measureNoteDismissed && (
        <div
          data-testid="tl-measure-note"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-amber-500/10 px-3 py-1.5 text-[11px] text-muted-foreground"
        >
          <span className="min-w-0 flex-1">
            {t("editor.timeline.measureNote", { count: legacyMeasure.count })}
          </span>
          {/* Its words name it; why it is greyed out opens on a click on it,
              and what it does is behind the (i) beside it (AQU-2260). */}
          <AppTooltip
            content={
              !online
                ? t("editor.timeline.measureOfflineTooltip")
                : batchProgress != null
                  ? t("editor.timeline.measureBusyTooltip")
                  : null
            }
          >
            <button
              type="button"
              data-testid="tl-measure-run"
              disabled={!online || batchProgress != null}
              onClick={legacyMeasure.onMeasure}
              className="rounded border border-border bg-background px-2 py-0.5 font-medium text-foreground/80 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t("editor.timeline.measureNow")}
            </button>
          </AppTooltip>
          <InfoNote label={t("common.aboutAria", { name: t("editor.timeline.measureNow") })} align="end">
            {t("editor.timeline.measureTooltip")}
          </InfoNote>
          <button
            type="button"
            aria-label={t("editor.timeline.measureDismiss")}
            data-testid="tl-measure-dismiss"
            onClick={() => setMeasureDismissedFor(fileId)}
            className="rounded p-0.5 text-muted-foreground hover:bg-muted"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* AQU-2703: while the Blade is on, a chip over the tracks says so —
          the toolbar button alone was missed, and is folded into ⋯ on a
          narrow timeline. It turns off from here too. */}
      <ModeCue
        active={bladeActive}
        testId="tl-blade-cue"
        onLabel={t("editor.timeline.cueBladeOn")}
        offKeys={t("editor.timeline.cueBladeOffKeys")}
        offLabel={t("editor.timeline.cueBladeOff")}
        turnOffLabel={t("editor.timeline.cueBladeTurnOff")}
        onTurnOff={() => setBladeOn(false)}
        // Clear of the status line under the tracks ("Target: 3.9s").
        className="bottom-12"
      />

      {/* timeline */}
      {/* Stage 3, and the layout the whole round turns on: the TRACK COLUMN
          owns both scroll axes and the gutter beside it is clipped and slaved
          to it. The obvious arrangement — one scroller around both columns,
          ruler `sticky top-0` — cannot work: this column is `overflow-x-auto`,
          CSS computes the unspecified axis to `auto`, so it is ALREADY a
          scrollport in y and establishes the sticky context for everything
          inside it. A sticky ruler would stick to a box with no y-overflow and
          never offset. There is no way out of that (`overflow-y: visible`
          beside `overflow-x: auto` is DEFINED to compute back to `auto`), so
          the gutter follows the scroller rather than sharing one with it.

          `grid-rows-[minmax(0,1fr)]` is load-bearing, not tidiness: with an
          implicit `auto` row the row sizes to its content, the columns overflow
          the panel, and there is NO SCROLLBAR AT ALL — a failure that looks
          exactly like the resizable panel not having taken. The track column
          is `minmax(0, 1fr)` for the same reason on the other axis: a bare
          `1fr` will not shrink below the canvas, and a long book is millions
          of pixels wide. */}
      <RowMetricsContext.Provider value={rowMetrics}>
        {/* AN INLINE STYLE, NOT A CLASS, and that is forced rather than
            chosen: Tailwind generates only the classes it can literally see in
            the source, so a `grid-cols-[${px}px_1fr]` built at runtime produces
            no CSS at all and the column would silently fall back to auto width.
            The two literal alternatives (`grid-cols-[44px_1fr]` /
            `grid-cols-[240px_1fr]`) would work, but then the widths live in two
            places and the module that names them is no longer the authority.

            `dir="ltr"` (AQU-2340): TIME RUNS LEFT TO RIGHT IN EVERY LANGUAGE,
            as it does in every audio and video editor. In an Arabic or Urdu
            interface `<html dir="rtl">` used to reach in here and flip the
            grid: the track names went to the right, the corner's controls
            reversed, and the track column, now a right-to-left scroller,
            opened at its far END with 0:00 and the playhead off to the left.
            The ruler, the chips and the playhead never flipped (they are
            placed with `left:`), so the two halves disagreed — and worse,
            a right-to-left scroller reports a NEGATIVE scrollLeft, which the
            windowing below reads as a time before zero: zoomed in, the ruler
            and every chip on screen simply were not drawn. Everything in here
            is time-shaped, so the whole grid is pinned. Words keep their own
            direction where they are written — the track names and the line
            text on the chips carry `dir="auto"` — and the menus and tooltips
            opened from in here render in a portal, under `<html>`, so they
            still follow the interface. */}
        <div
          dir="ltr"
          data-testid="tl-grid"
          className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]"
          style={{ gridTemplateColumns: `${gutterWidthPx(gutterCollapsed)}px minmax(0, 1fr)` }}
        >
          {/* NOTHING MAY BE INSERTED BETWEEN THESE TWO COLUMNS, and the gutter
              must not grow a testid: TimelineEditor.test.tsx reads the labels
              through `tl-scroll`'s previousElementSibling, on the stated
              contract that the gutter renders exactly the DOM the hardcoded
              rows did. */}
          <div
            ref={gutterRef}
            // `isolate` (AQU-2236): the z-indexes in here rank against EACH
            // OTHER and nothing else — header 40 over names 30 over rule 20.
            // Without it they ranked in the workspace's own stacking context,
            // where 40 is the menus' tier (AppShell's z-scale), and the header
            // and the names drew over the expanded search results (z-20) that
            // are meant to cover the editor.
            className="relative isolate overflow-hidden bg-muted/20"
            onScroll={handleGutterScroll}
            // React's onFocus bubbles: any row, or any control in one, that
            // takes focus under the header comes back out from under it.
            onFocus={(e) => revealGutterRow(e.target)}
          >
            {/* 2026-08-27 (Sam): the gutter/lane divider, AS AN OVERLAY, NOT A
                BORDER. It was `border-r` on this container — but a border
                paints outside the content box, so no row could ever cover its
                own segment of it, and Sam wants the folder band to run
                UNBROKEN across both columns. Same pixel (border-box kept the
                1px inside this cell's width, and so does end-0 w-px), full
                height through the space below the rows — except where a
                folder row (opaque, z-30) paints over it.

                The header covers its top 28px (AQU-2236): the names scroll
                under the header now, so the header outranks them, and this
                rule with them. The header draws that stretch of the divider
                itself, with its own `border-e`. Keep both: raising the rule
                over the header would raise it over the folder band too, and
                the header without its border would leave the strip with no
                divider at all. */}
            <div
              aria-hidden
              data-testid="tl-gutter-rule"
              className="pointer-events-none absolute inset-y-0 end-0 z-20 w-px bg-border"
            />
            {/* The ruler's opposite number. It does NOT translate — the labels
                below slide under it exactly as the chips slide under the sticky
                ruler — which is why it has to be opaque. The column's
                `bg-muted/20` is a tint over the page, so a label scrolling
                through it would still be perfectly legible; this paints
                `bg-background` and lays the same tint back over it, reproducing
                today's composite to the pixel. */}
            {/* z-40, above the track names (z-30, raised for the folder band
                below): they scroll UNDER this header, as the chips slide under
                the ruler. Above the divider rule too, so the header draws that
                pixel itself (`border-e`, on the rule's own column).

                LOGICAL SIDES, here and on the rule: `border-e` and `end-0`
                name the edge this column shares with the lanes. The grid is
                pinned left to right (AQU-2340), so that is always the right
                edge today; the logical names keep it true if that ever
                changes. */}
            <div ref={gutterHeaderRef} className="relative z-40 h-7 border-b border-e border-border bg-background">
              <div className="absolute inset-0 bg-muted/20" />
              {/* THE CORNER CELL (media redesign, layout): "Tracks", and the
                  timeline's own Full screen, Fold and ⋯ — the timeline has no
                  title row, so its controls cost no row here (canvas board 23).
                  The gutter's « » toggle is gone with the other chevrons; the
                  track names are a setting in the ⋯ now.

                  ITS POSITIONING IS ABSOLUTE FOR A REASON THAT IS NOT
                  COSMETIC. This spacer is the ruler's opposite number: the two
                  are both `h-7`, and that shared height is the whole vertical
                  coordinate frame the drop lines, the lift offsets and
                  `gutterContentY` are measured in. Content in the normal flow
                  would grow this box by its own height and put every one of
                  those out by that much. Absolute contributes no layout. */}
              <div data-testid="tl-corner" className="absolute inset-0 flex items-center gap-1 ps-3 pe-1">
                {!gutterCollapsed && (
                  <span dir="auto" className="truncate text-xs text-muted-foreground">{t("editor.dock.tracks")}</span>
                )}
                {layoutControls ? (
                  <PanelControlButtons
                    region="tl"
                    controls={layoutControls}
                    leading={gutterCollapsed ? undefined : addTrackMenu}
                    // The narrow gutter has room for two squares: Full screen
                    // and the ⋯, which carries Fold too.
                    compact={gutterCollapsed}
                    foldTip={t("editor.dock.foldTimelineTip", { keys: dockKeys().fold })}
                    menu={
                      <TimelineMenu
                        controls={layoutControls}
                        compact={gutterCollapsed}
                        settings={<>{gutterCollapsed ? addTrackMenuItems : null}{compactEditItems}{timelineSettings}</>}
                      />
                    }
                  />
                ) : (
                  <div className="ms-auto flex items-center gap-px">
                    {gutterCollapsed ? null : addTrackMenu}
                    <TimelineMenu settings={<>{gutterCollapsed ? addTrackMenuItems : null}{compactEditItems}{timelineSettings}</>} />
                  </div>
                )}
              </div>
            </div>
            {/* Slaved to the track column's scrollTop by handleTrackScroll.
                `role="list"` only when the rows can actually be reordered: it
                is the reorder affordance's announcement, and a list of one
                immovable thing after another is noise. (The untimed strip below
                is a sibling in here and carries no listitem role — it is not a
                track, and it cannot be moved.) */}
            <TrackReorderDnd
              enabled={Boolean(onReorderTrack)}
              onDragStart={onTrackDragStart}
              onDragOver={onTrackDragOver}
              onDragMove={onTrackDragOver}
              onDragEnd={onTrackDragEnd}
              onDragCancel={endTrackDrag}
              onPaintNow={flushPendingReorder}
            >
            <div
              ref={gutterInnerRef}
              // ABOVE THE DIVIDER RULE, AND THAT IS LOAD-BEARING (2026-08-27).
              //
              // `handleTrackScroll` writes a `transform` on this element to
              // slave it to the lanes' scrollTop, and a transform creates a
              // stacking context — which trapped the folder row's `z-30` inside
              // it, so from the first scroll onward the rule painted back over
              // the band and the seam returned. Raising this element itself
              // fixes it for good: it carries no background of its own, so the
              // rule still shows through every ordinary row and is covered only
              // where a row paints something opaque, which is what the folder
              // band is.
              //
              // The row itself moves, at its own height. There is no preview and
              // no drop line.
              className="relative z-30"
              role={onReorderTrack ? "list" : undefined}
              aria-label={onReorderTrack ? t("editor.timeline.gutterReorderAria") : undefined}
            >
              {/* AQU-2253 (board 56): the film, pinned above every track
                  whenever one is linked. Not a track in the contract — it
                  cannot be moved, renamed or coloured — so it carries no
                  reorder handle and no menu, and the drag code, which counts
                  `[data-tl-track-row]`, never sees it. Its header is just
                  "Film" and the film's name. Sam, Oct 29: the film's own sound
                  lives with the film, never as Source audio, so its one button
                  is that sound's mute (the same "source" switch the video
                  element has always obeyed). A film file that already has a
                  Source audio recording of its own keeps that switch on the
                  Source audio row, exactly where it was (no change for old
                  files), so one switch never shows twice. */}
              {coreMediaUrl && !filmFolder && (
                <LaneLabel
                  data-testid="tl-film-track-label"
                  name={t("editor.timeline.filmTrack")}
                  sub={film?.name ?? ""}
                  dot={TRACK_DOT_CLASS}
                  hueVars={filmTrackHueVars()}
                  collapsed={gutterCollapsed}
                  trailing={dialogue.length > 0 ? undefined : sourceMuteSolo("the film's own sound")}
                />
              )}
              {filmFolderGutter()}
              {/* The gutter is the track list, exactly as the lanes beside it are —
                  one row here per row there, in the same order, off the same
                  array. `name` comes from the track and not from the kind, which
                  is the whole seam a rename arrives through. */}
              {renderGutterBlocks((row, index) => {
                const track = row.track
                const render = TRACK_RENDER[track.kind]
                // EVERY audible row gets its speaker, in every arrangement.
                //
                // Stage 2 withheld this one on a subtitle file, on the reasoning
                // that the button could only reach the play queue's own elements
                // and the film's sound was not one of them. That stopped being
                // true in the same stage: MediaVideoPane reads the audibility
                // flag directly and mutes its element from it, so this button
                // silences the film perfectly well. The mute then spent a day in
                // the video pane's header and a few hours on the picture itself
                // before landing back here (2026-08-14, Sam) — this row IS the
                // source audio, the way the row below is the target audio, and
                // the pair should carry the same control.
                //
                // The playback bar's mute is the same flag, not a second one.
                // AQU-646 stage 3: EVERY audio track gets a speaker (Sam,
                // 2026-08-24). The derived rows name their flag in TRACK_RENDER;
                // an added track's is its own SLOT, which only the track knows,
                // so the kind table cannot hold it.
                const speaker =
                  render.audibilityKey ?? (track.kind === "audio" ? slotForTrack(track.id) : null)
                const renaming = renamingTrackId === track.id && onRenameTrack != null
                // AQU-2664 (board 74): the rows whose takes are mixed — the
                // main target track and every added audio track — carry the
                // fader and ≈. The source row keeps M | S alone: its sound is
                // the film's or the import's, never evened or exported.
                const mixRow = track.kind === "target-audio" || track.kind === "audio"
                const label = (
                  <LaneLabel
                    key={track.id}
                    name={track.name}
                    // AQU-646 stage 4b: a folder used to say "N tracks" here.
                    // A slim 28px heading is below MIN_LABEL_SUB_H_PX, so no
                    // folder row can ever render a sublabel again — what is
                    // inside a folder is said by the indented rows when it is
                    // open and by the summary band when it is closed. The
                    // kind-table fallback flows through unrendered.
                    // AQU-2252 (Sam, Oct 29): a track made a layer says so in
                    // words, while the file follows its recordings — the only
                    // timing where a track's takes set a line's length.
                    sub={
                      audioFirst && track.kind === "audio" && track.setsLineLengths === false
                        ? t("editor.timeline.laneLayerSub")
                        // The Source audio row holding only an audio VTT's cues
                        // is the Source cues row: its sub-line says "heard
                        // lines", as inside an imported film's folder.
                        : track.kind === "source-audio" && dialogue.length === 0 && (audioCues?.length ?? 0) > 0
                          ? t("editor.timeline.filmFolderCuesSub")
                          : render.sub
                    }
                    dot={render.dot}
                    // Every row but a FOLDER, which is a heading rather than a
                    // track (Sam's own rule) and has a disclosure triangle
                    // where the colour dot would be. Giving it an identity bar
                    // would say it were a fifth kind of track.
                    hueVars={
                      track.kind === "folder"
                        ? undefined
                        : trackHueVarsFor(track.kind, track.color)
                    }
                    folder={
                      track.kind === "folder"
                        ? {
                            trackId: track.id,
                            collapsed: row.collapsed,
                            memberCount: row.members.length,
                            onToggle: () => toggleFolder(track.id),
                          }
                        : undefined
                    }
                    indented={row.depth === 1}
                    dragIndent={{ store: gutterDrag, trackId: track.id }}
                    // Sam, Oct 5: the playback-sound menu belongs on the Source
                    // audio lane too. It takes the sublabel's line, under the
                    // name and next to the speaker, so the name keeps its full
                    // width; like the sublabel it is gone in short rows and in
                    // the collapsed strip, where the video's corner pill (always
                    // shown on such a file) is still there.
                    subSlot={
                      speaker === "source" && soundSource && !renaming ? (
                        <VideoSoundSourcePicker
                          variant="lane"
                          value={soundSource.value}
                          recordingName={soundSource.recordingName}
                          onChange={soundSource.onChange}
                        />
                      ) : undefined
                    }
                    mix={mixRow}
                    dimmed={speaker != null && !trackAudible(audibility, speaker)}
                    trailing={
                      <>
                        {/* AQU-2664 (board 74): M | S, the fader and ≈, in
                            Logic's order. AQU-1682 still holds for M | S: only
                            where there's something to play, or the lane is
                            muted or soloed now (never strand either). */}
                        {speaker && (laneHasSound(track) || !trackAudible(audibility, speaker) || trackSoloed(audibility, speaker)) ? (
                          <MuteSoloPair
                            testKey={speaker}
                            // On a subtitle file the source row's M silences the
                            // FILM's soundtrack, and its name says so.
                            name={
                              speaker === "source" && subtitleFileWithFootage
                                ? "the film's own sound"
                                : track.kind === "audio" || track.kind === "target-audio"
                                  ? track.name
                                  : render.speakerName
                            }
                            muted={!trackAudible(audibility, speaker)}
                            soloed={trackSoloed(audibility, speaker)}
                            onMute={() => toggleAudibility(fileId, speaker)}
                            onSolo={() => toggleSolo(fileId, speaker)}
                            muteOnly={gutterCollapsed}
                          />
                        ) : null}
                        {mixRow && !gutterCollapsed ? (
                          <TrackFader
                            testKey={track.id}
                            name={track.name}
                            db={track.volumeDb ?? 0}
                            disabled={!onSetTrackVolume}
                            // Live: the mixer's track node, on every slot the
                            // track plays on, with no write.
                            onLive={(db) => { for (const slot of slotsForTrack(track.id)) setTrackGainDb(slot, db) }}
                            onCommit={(db) => {
                              if ((track.volumeDb ?? 0) !== db) onSetTrackVolume?.(track.id, db)
                            }}
                          />
                        ) : null}
                        {mixRow && !gutterCollapsed && evenOut && evenOutStates?.has(track.id) ? (
                          <EvenOutButton
                            testKey={track.id}
                            state={evenOutStates.get(track.id) ?? "none"}
                            onClick={() => openEvenOutFrom(track.id)}
                          />
                        ) : null}
                        {/* AQU-646 stage 2: the same items right-click offers,
                            on a control you can SEE and TAB TO. Base UI's
                            context menus expose no keyboard path of their own
                            — no Shift+F10, no Menu key, and `actionsRef` does
                            not open one (its actions are {unmount, close}) — so
                            without a real button there would be no way to reach
                            these items without a pointer at all. It doubles as
                            the discoverability answer for right-click, which
                            nothing on screen advertises. A press on the button
                            does not start a drag. */}
                        {/* NOT WHILE THE GUTTER IS A STRIP. `opacity-0` hides
                            it until hover but it still TAKES ITS WIDTH, and a
                            dot, a speaker and this together overflow the
                            collapsed column — which is why the mute button was
                            being clipped out of it (Sam, 2026-08-24). The menu
                            is not lost: right-click still opens it, and the
                            column is one click from being wide again. */}
                        {hasTrackMenu && !renaming && !gutterCollapsed && !trackMenuEmpty(track.id) && (
                          <DropdownMenuTrigger
                            handle={menuHandleFor(track.id)}
                            data-testid={`tl-track-menu-${track.id}`}
                            aria-label={t("editor.timeline.trackMenuAria", { name: track.name })}
                            className="rounded-md p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 aria-expanded:opacity-100"
                          >
                            <MoreHorizontal className="h-3.5 w-3.5" />
                          </DropdownMenuTrigger>
                        )}
                      </>
                    }
                    renaming={
                      renamingTrackId === track.id && onRenameTrack
                        ? {
                            onCommit: (next) => {
                              setRenamingTrackId(null)
                              const trimmed = next.trim()
                              // An empty name is not a name. Committing one
                              // would store an invisible label with no way to
                              // tell it from a bug; the escape hatch for "I
                              // did not mean this" is Escape, and it is one
                              // key away.
                              if (trimmed && trimmed !== track.name) onRenameTrack(track.id, trimmed)
                            },
                            onCancel: () => setRenamingTrackId(null),
                          }
                        : undefined
                    }
                    selected={selectedTrackIdSet.has(track.id)}
                    collapsed={gutterCollapsed}
                    onRowClick={hasTrackMenu ? (e) => onTrackRowClick(index, e) : undefined}
                    reorder={
                      onReorderTrack
                        ? {
                            trackId: track.id,
                            onKeyDown: (e) => onTrackLabelKeyDown(index, e),
                          }
                        : undefined
                    }
                  />
                )

                // A row with no menu is the row that shipped, byte for byte —
                // no trigger, no wrapper, no `select-none` the trigger adds.
                // Role-derived, so it never flips mid-session.
                //
                // An empty menu used to take this path too, and must not: it
                // flips during interaction (see the lane column's note), and
                // swapping this row between `TrackLabel` and `Fragment` at one
                // key remounts it — which would drop focus and caret out of an
                // open rename field. The menu stays mounted; only its content
                // is withheld, so an empty popup still never appears.
                if (!hasTrackMenu) return label
                const menuEmpty = trackMenuEmpty(track.id)

                return (
                  // TWO ROOTS PER TRACK IN THIS COLUMN, and neither can contain
                  // the other. The context menu substitutes the row element via
                  // `render=` — NOT a wrapper, because the gutter is
                  // `role="list"` and the row is `role="listitem"`, and a
                  // generic element between them breaks that ownership for
                  // assistive tech. The `⋯` has to sit INSIDE the row, while
                  // its popup has to stay outside it (React bubbles a portal's
                  // events along the React tree), so it reaches its own root
                  // through a handle. Same shape as FileRow in the sidebar.
                  <Fragment key={track.id}>
                    {/* THE SELECTION MOVES ON OPEN, VIA THE ROOT — never via
                        an `onContextMenu` on the trigger element. Base UI's
                        trigger owns that handler, and one supplied alongside it
                        REPLACES it rather than chaining, so the menu silently
                        stops opening at all. (It did. That is why this is a
                        root-level callback.) */}
                    <ContextMenu onOpenChange={(open) => { if (open) onTrackContextMenu(track.id) }}>
                      <ContextMenuTrigger render={label} />
                      {!menuEmpty && (
                        <ContextMenuContent className="w-[236px]">{trackMenu(track)}</ContextMenuContent>
                      )}
                    </ContextMenu>
                    {!menuEmpty && (
                      <DropdownMenu handle={menuHandleFor(track.id)}>
                        <DropdownMenuContent align="end" className="w-[236px]">
                          {trackMenu(track)}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </Fragment>
                )
              })}
              {/* SUB-37: the untimed parking strip only exists when something is
                  actually untimed — an always-on empty row read as a mystery. */}
              {untimed.length > 0 && (
                // Collapsed, this one goes silent along with the track names
                // above it — its two lines are the longest text in the column
                // and there is nowhere for them to go. It keeps its box (the
                // parking strip's chips are still drawn beside it and the two
                // columns must stay in step) and its name moves to the
                // tooltip, exactly as a track row's does.
                <div
                  className={cn("flex h-12 flex-col justify-center", gutterCollapsed ? "px-1.5" : "px-3")}
                  title={gutterCollapsed ? t("editor.timeline.laneUntimed") : undefined}
                >
                  {!gutterCollapsed && (
                    <>
                      <span className="truncate text-xs font-semibold text-foreground">
                        {t("editor.timeline.laneUntimed")}
                      </span>
                      <span className="truncate text-[10px] text-muted-foreground">
                        {t("editor.timeline.laneUntimedSub")}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
            </TrackReorderDnd>
          </div>
          {/* `overflow-auto` says out loud what `overflow-x-auto` already
              computed to. `overscroll-contain` is new and deliberate: now that
              there is somewhere to scroll vertically, running out of track
              would otherwise chain the gesture into the page behind it and
              scroll the whole workspace away. */}
          <div
            ref={bindScroll}
            data-testid="tl-scroll"
            className="overflow-auto overscroll-contain"
            onScroll={handleTrackScroll}
            onPointerDown={handScrollToReader}
            onWheel={handScrollToReader}
          >
            <TimelineScrollBusContext.Provider value={scrollBus}>
            <div className="relative" data-testid="tl-canvas" data-file-px={trackWidthPx} style={{ width: `${canvasWidthPx}px` }}>
              <TimelineScrollingRuler
                durationSec={durationSec}
                originSec={clipStartSec}
                pxPerSec={pxPerSec}
                fillPx={canvasWidthPx}
                onScrub={seekTo}
                onScrubStart={beginScrub}
                onScrubMove={moveScrub}
                onScrubEnd={endScrub}
              />
              <FilmFramesContext.Provider value={sharedFilmFrames}>
              {viewportPx > 0 && scrollEl ? (
                <TimelineHorizontalList
                  scrollElement={scrollEl}
                  slices={horizontalSlices}
                  extraData={laneEpoch.current}
                  renderSlice={(slice) => (
                    <TimelineOrigin px={clipStartPx + slice.startPx}>
                      <div
                        data-tl-slice={slice.key}
                        style={{ width: slice.widthPx, overflowX: "clip", overflowY: "visible" }}
                      >
                        {renderLaneColumn(slice.startSec, slice.endSec)}
                      </div>
                    </TimelineOrigin>
                  )}
                />
              ) : (
                <TimelineOrigin px={clipStartPx}>
                  {/* A milestone's window: the film's strip outside it must not
                      widen the scroll before the columns take over. */}
                  {milestoneWindow
                    ? <div style={{ overflowX: "clip", overflowY: "visible" }}>{renderLaneColumn(viewStartSec, viewEndSec)}</div>
                    : renderLaneColumn(viewStartSec, viewEndSec)}
                </TimelineOrigin>
              )}
              </FilmFramesContext.Provider>
              {/* The film lanes' one frame grabber (useFilmFrames), after the
                  lanes so the film's lane stays the first row under the ruler. */}
              {filmFrames.grabber}
              {untimed.length > 0 && (
                <div className="flex h-12 items-center gap-2 overflow-x-auto border-b border-border px-3">
                  {untimed.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      data-testid={`tl-untimed-${c.id}`}
                      // The line's own words, in their own direction (AQU-2340).
                      dir="auto"
                      onClick={() => selectLine(c.id)}
                      className={cn(
                        "shrink-0 rounded-md border border-dashed border-zinc-400 bg-background px-2 py-1 text-[10px] text-foreground/80 hover:bg-muted dark:border-zinc-600",
                        selectedId === c.id && "ring-2 ring-sky-500",
                      )}
                    >
                      {(c.original || c.transcription || c.cellLabel || "untimed").slice(0, 36)}
                    </button>
                  ))}
                </div>
              )}
              <TimelineTransportClock
                store={clock}
                cellIds={cellIdSet}
                cells={cells}
                audioFirst={audioFirst}
                programme={layout.programme}
                takeZeroSec={takeZeroSec}
                scrubbingRef={scrubbingRef}
                pxPerSec={pxPerSec}
                follow={follow}
                viewportPx={viewportPx}
                trackWidthPx={trackWidthPx}
                scrollRef={scrollRef}
                scrollTrackTo={scrollTrackTo}
                originSec={clipStartSec}
              />
            </div>
            </TimelineScrollBusContext.Provider>
          </div>
        </div>
      </RowMetricsContext.Provider>

      <TimelineCurrentChip
        cellIds={cellIdSet}
        selectedId={selectedId}
        setSelectedId={setSelectedId}
        cells={cells}
        audioCues={audioCues}
        independentTextCells={independentTextCells}
        links={links}
        audioFirst={audioFirst}
        targetItems={targetItems}
        layout={layout}
        audioByCellId={audioByCellId}
        projectId={project?.id ?? null}
        fileId={fileId}
        session={session ?? null}
        chipStripSlot={chipStripSlot}
        header={mediaTextHeaderProps}
      />
      {/* Both lanes' clicks arrive at one `toggleLink`, so one dialog covers
          making and breaking alike. Rendered unconditionally and gated on its
          own `open` — a dialog that unmounts mid-animation flickers. */}
      <CueLinkConfirmDialog
        open={pendingLink != null}
        linking={pendingLink?.linking ?? false}
        subtitle={
          pendingLink
            ? (() => {
                const c = subtitle.find((x) => x.id === pendingLink.textCellId)
                return c ? { startSec: c.startTime ?? 0, text: c.original ?? "" } : null
              })()
            : null
        }
        cue={
          pendingLink
            ? (() => {
                const c = (audioCues ?? []).find((x) => x.id === pendingLink.cueCellId)
                return c ? { startSec: c.startTime ?? 0, text: c.original ?? "" } : null
              })()
            : null
        }
        onConfirm={commitPendingLink}
        onCancel={() => setPendingLink(null)}
      />
      {/* AQU-1767 (Sam, 2026-10-14): "Rename…" from a take's right-click menu. */}
      <RenameTakeDialog
        open={renamingTake != null}
        current={renamingTake?.label ?? ""}
        onCancel={() => setRenamingTake(null)}
        onConfirm={(label) => {
          const r = renamingTake
          setRenamingTake(null)
          if (r) onRenameTake?.(r.cellId, r.audioId, label)
        }}
      />
      {/* AQU-646 stage 2. Both are mounted only while track editing is on —
          not merely closed, absent — so a project that never turns the setting
          on carries none of this in its tree. */}
      {trackEditing && (
        <>
          <AddTrackDialog
            open={addingTrack}
            candidates={alignmentCandidates()}
            defaultName={nextTrackName(tracks)}
            onCancel={() => setAddingTrack(false)}
            onConfirm={(spec) => {
              setAddingTrack(false)
              trackEditing.onAdd({ kind: "audio", ...spec })
            }}
          />
          <DeleteTrackDialog
            tracks={deletingTracks}
            // COUNTED NOW, not when the menu opened: a collaborator can attach
            // a take in between, and a confirmation that undercounts what it is
            // about to delete is worse than one that says nothing.
            takeCount={deletingTracks.reduce((n, tr) => n + takeCountForTrack(tr), 0)}
            memberCount={deletingTracks.reduce((n, tr) => n + folderMembers(tracks, tr.id).length, 0)}
            onCancel={() => setDeletingTrackIds([])}
            onConfirm={(trackIds) => {
              setDeletingTrackIds([])
              trackEditing.onDelete(trackIds)
            }}
          />
        </>
      )}
    </div>
  )
}
