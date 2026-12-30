import { showCellExamplesPref } from "@/lib/prefs/person-pref-list"
import { usePersonPref } from "@/lib/prefs/person-prefs"
import React, { useEffect, useLayoutEffect, useRef, useCallback, useMemo, useState, useSyncExternalStore, forwardRef, useImperativeHandle } from "react"
import { useStableCallback, useChangeSignal, useChangeSignalVersion, type ChangeSignal } from "@/hooks/useStableCallback"
import { memoizedRowPropsEqual } from "@/components/editor-row-memo"
import { mountOnFirstOpen } from "@/components/memoWhileClosed"
import { createPlayingCueStore, PlayingCueContext, useIsPlayingCue, type PlayingCueStore } from "./editor-playing-cue"
import { recordStep } from "@/lib/history/history"
import { markedPreviewText } from "@/lib/completion/docx-marks"
import { settleSourceStep, type SourceSession } from "@/lib/history/source-steps"
import { createPortal } from "react-dom"
import {
  LegendList,
  type LegendListRef,
  type LegendListRenderItemProps,
  type OnViewableItemsChangedInfo,
} from "@legendapp/list/react"
import {
  Check, AlertTriangle,
  MessageCircle, Play, Pause, Mic, MicOff, FileText,
  Activity, NotebookPen, Pencil, ChevronDown, Braces, Tag,
  Languages,
  Plus,
  Pilcrow,
  PilcrowRight,
  X,
  ArrowUp,
  ArrowDown,
  ArrowDownToLine,
  TriangleAlert,
  Clock,
  Copy,
  MoreHorizontal,
  Bold,
  VolumeX,
  Eye,
  EyeOff,
  Blocks,
  BookOpenText,
  CloudOff,
  Quote,
  Flag,
  CaptionsOff,
  Rows3,
} from "lucide-react"
import { InlineToolsTab, useHasInlineTools } from "@/components/tools/ToolMounts"
import { useToolsMount } from "@/components/tools/ToolsMountContext"
import {
  CellExtensionActions,
  ExtensionColumnHeaders,
  ExtensionColumnsProvider,
  ExtensionRowAnnotations,
  ExtensionRowColumns,
  ExtensionRowColumnStack,
  SelectionExtensionActions,
  useHasSelectionExtensionActions,
  useNativeExtensionColumns,
} from "@/components/tools/NativeEditorContributions"
import { FillsTwiceIndicator } from "@/components/ui/fills-twice-indicator"
import { Spinner } from "@/components/ui/spinner"
import type { RepetitionGesture } from "@/lib/workflow/repetition-validation"
import { Button } from "@/components/ui/button"
import { Badge, badgeVariants } from "@/components/ui/badge"
import { LaneCombobox } from "@/components/LaneCombobox"
import { laneOptionLabels, toLaneComboboxOptions } from "@/components/lane-options"
import { laneLanguageCodeForTag } from "@/lib/lanes/lane-language"
import { openTargetLaneCount } from "@/lib/lanes/open-target-lanes"
import { SourceEditWarningDialog } from "@/components/SourceEditWarningDialog"
import { withLaneLabelSuffix } from "@/lib/lanes/lane-label-suffix"
import type { CellData } from "@/hooks/useCells"
import { cellNeedsSourceReview } from "@/lib/cells/source-review"
import { lockHolderForCell } from "@/hooks/useFocusLock"
import {
  type CellFootnoteDetails,
  type CellNavigationEntry,
  type CellStore,
  readAtVersion,
  subscribeAllCoalesced,
  useCellIds,
  useCellStoreVersion,
  useCellView,
} from "@/hooks/useActiveCellStore"
import { userMilestoneIdFromKey } from "@/lib/editor/user-milestone-spans"
import { useFileAudioAttachments } from "@/hooks/useFileAudioAttachments"
import {
  audioColumnFor, fileHasAudio, fileLastSeenWithAudio, rememberFileAudio, type AudioColumn,
} from "@/lib/audio/file-has-audio"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { applyRowOverlays } from "./editor-row-overlays"
import type { ScoredPair } from "@/lib/search/dual-index"
import { infractionSeverity, type TranslationRule, type RuleInfraction, type ProjectRecord, type ProjectTtsSettings, type OrderedBy, type FileType } from "@/lib/parsers/types"
import { translateRuleName } from "@/lib/lqa/builtin-resolver"
import { formatCellIssueLine, summarizeCellIssues, type CellIssueLine } from "@/lib/rules/cell-issue-summary"
import { formatInfractionReason } from "@/lib/rules/format-infraction"
import { CellIssueLines } from "@/components/cell/CellIssueLines"
import { isPartnerScriptureCell } from "@/lib/partners/registry"
import { createEditorStructureCache, type ParagraphGroupInfo } from "@/lib/editor-structure-cache"
import { hasTiming } from "@/lib/timeline/derive"
import { timestampNeighbours } from "@/lib/timeline/timestamp-neighbours"
import { crossRowKey } from "@/components/editor-cross-row-key"
import { createRowSliceStore, type RowSliceStore } from "@/components/editor-row-slices"
import { mayEditSourceText, sourceTextAuthority, useEditorCapabilities } from "@/hooks/useProjectPermissions"
import { canPerform, canSwitchLanes } from "@/lib/sync/role-policy"
import { canSetMilestones } from "@/lib/milestone-gate"
import { ROLE } from "@/lib/frontier/roles"
import { notifyElevationRequired } from "@/lib/errors/elevation-required-signal"
import { shouldAutoValidateHumanEdit } from "@/lib/review/auto-validation"
import { useDcsUpstreamCursor } from "@/hooks/useDcsUpstreamCursor"
import { v7 as uuidv7 } from "uuid"
import { firstEventId, resolveTargetCommitParent } from "@/lib/sync/target-commit-parent"
import { useRepairInvalidIdmlTargets } from "@/hooks/useRepairInvalidIdmlTargets"
import { emitTargetCellCommit, emitTargetCellCommitAndValidate, emitSourceCellCommit, emitCellValidate, emitCellUnvalidate, emitCellWaive, emitCellUnwaive, emitCellAudioValidate, emitCellAudioUnvalidate } from "@/lib/sync/events-emit"
import { resolveSourceCommitParent, reconcilePendingSourceCommit } from "@/lib/sync/source-commit-chain"
import { ExamplePanel, SavedDraftExamples, type ExampleOrigin } from "./ExamplePanel"
import { ParallelRowChip } from "./parallels/ParallelRowChip"
import { HighlightedText, buildHighlightsFromExamples, type HealthDisplaySpan } from "./HighlightedText"
import { highlightedSlice } from "./highlighted-slice"
import {
  buildDraftHealthSpans,
  isUnvalidatedAiDraft,
  clipDraftHealthExcerpt,
  resolveDraftHealthExamples,
} from "@/lib/completion/draft-health-spans"
import { useHealthScoreColorCoding } from "@/lib/store/health-score-color-coding-pref"
import { needsAttentionFromConfidence, resolveDecayConfig } from "@/lib/health/decay-engine"
import { readValidationCount, readValidationCountAudio } from "@/lib/progress/read-validation-count"
import { StaleSourceIndicator } from "./StaleSourceIndicator"
import { ConflictIndicator } from "./ConflictIndicator"
import { HealthRibbon } from "./HealthRibbon"
import { CellHealthTab } from "@/components/cell/CellHealthTab"
import type { CellHealthBreakdown } from "@/lib/health/fastiso-mapping"
import { type HealthRibbonPoint } from "@/lib/health/health-ribbon"
import { createScopedRibbonCache } from "@/lib/health/scoped-ribbon"
import { useHealthCalculationsEnabled } from "@/lib/health/kill-switch"
import { useLowMemoryActive } from "@/lib/perf/low-memory"
import { TranslatedEditor, type FootnoteInsertionAnchor, type TranslatedEditorHandle } from "./TranslatedEditor"
import { TimeOrderedEmptyState } from "./TimeOrderedEmptyState"
import type { LinkedVideoEmptyState } from "@/lib/editor/linked-video-empty-state"
import type { LinkedVideoSoundActions } from "@/lib/timeline/video-sound"
import { CellTtsButton } from "./CellTtsButton"
import { CellIssuesTab } from "./CellIssuesTab"
import { LiveBacktranslationPanel } from "./LiveBacktranslationPanel"
import {
  BacktranslationColumnHeader as BacktranslationColumnHeaderImpl,
  BacktranslationColumnProvider,
  BacktranslationColumnToggle as BacktranslationColumnToggleImpl,
  BacktranslationRowCell,
  BacktranslationRowStack,
  useEditorBacktranslationColumn,
  type EditorBacktranslationConfig,
} from "./backtranslation/BacktranslationColumn"
import { needsLiveBacktranslation } from "@/lib/completion/live-bt"
import { useCellMorph } from "@/hooks/useCellMorph"
import {
  sameTargetText,
  type BacktranslationActionSource,
  type BacktranslationRecord,
} from "@/lib/completion/bt-record"
import { EMPTY_GLOSS_READING } from "@/lib/completion/gloss-record"
import type { GlossQuery } from "@/lib/completion/fastbt"
import { ContextualDraftCard } from "./contextual/ContextualDraftCard"
import { CellActionRail, RailButton, isInteractiveTarget } from "./CellActionRail"
import { CellFormattingMenu } from "./cell/CellFormattingMenu"
import { AlignStylesButton } from "./cell/AlignStylesButton"
import { PassToStyleSegmentsButton } from "./cell/PassToStyleSegmentsButton"
import { useStyleSegmentEdgeDrag } from "./cell/useStyleSegmentEdgeDrag"
import { StyleAlignWarning } from "./cell/StyleAlignWarning"
import { cellCanAlignStyles } from "@/lib/idml/align-styles"
import {
  emptyIdmlEditableHtml,
  idmlTargetIsPreview,
  placeIdmlPreviewInOnlySlot,
  readIdmlMetadataV2,
} from "@/lib/idml/preview-segment"
import { plainTextFromProtectedHtml } from "@/lib/idml/protected-html"
import {
  readSegmentPiecesFromHtml,
  rewriteIdmlSlotTexts,
  reflowSegmentEdge,
  type SegmentEdge,
} from "@/lib/idml/segment-edge"
import { paintSegmentSlotTexts } from "@/lib/idml/segment-edge-hit"
import {
  idmlMergedPlainGroupCollapsed,
  rememberManualStyleAlignment,
} from "@/lib/idml/merged-plain-align"
import { useManualStyleAlign, useStyleAlignDirtyMatch } from "@/lib/store/style-align-dirty"
import { useIsMediaCursorCell, useMediaSyncActive } from "@/lib/timeline/media-cursor"
import { useUiSlot } from "@/lib/ui-slots"
import { CastGutterVoice } from "@/components/voice/CastGutterVoice"
import { CellLabelField } from "@/components/CellLabelField"
import { canEditCellLabel } from "@/lib/cell-label-gate"
import { projectTargetLaneLanguages, showVoiceLanguageBadge } from "@/lib/audio/inworld-voices"
import { queueClockIsFileTime, useIsQueueCurrentCell, useQueueCellPlayhead, useQueueCurrentCellId } from "@/lib/audio/play-queue"
import { useVideoClockPlaying, useVideoSoundingCellId } from "@/lib/timeline/video-clock"
import { useRailIdleHide } from "@/hooks/useRailIdleHide"
import {
  computeRailPinned,
  isRailFocusPinned,
  railFocusOwnerOnBlur,
  railFocusOwnerOnFocus,
} from "@/lib/editor/cell-rail-pin"
import { shouldDismissCellErrorsOnBlur } from "@/lib/editor/cell-error-dismiss"
import { openActivationInputCapture, type ActivationInputCapture } from "@/lib/editor/activation-input-capture"
import { CellExpansion, type CellExpansionTab } from "./CellExpansion"
import { CellDetailDialog } from "./CellDetailDialog"
import { CellMetadataTab, hasCellMetadata } from "./CellMetadataTab"
import { displayFieldLabel, displayFieldValue, useCellDisplayFields } from "@/lib/store/cell-display-fields"
import { activeWordRange, findActiveTimingIndex } from "@/lib/audio/timings"
import { selectedTakeCheck, transcriptVerdict, verdictNeedsAttention } from "@/lib/audio/transcript-verdict"
import { mayRetranscribeTake } from "@/lib/transcript-cleanup/rows"
import { loadTranscriptCorrections } from "@/lib/store/transcript-corrections-store"
import { isWordSeekClick, timingFromClick } from "@/lib/audio/seek-word-click"
import { KaraokeReadText } from "./KaraokeReadText"
import { resolveCurrentCellIndex } from "@/lib/editor/current-index"
import { startRowFlash } from "@/lib/editor/row-flash"
import { isPlaybackStart, rowNeedsReveal, type SeenPlaying } from "@/lib/editor/playing-row-reveal"
import { useCellAudio } from "@/hooks/useCellAudio"
import { isSourceSegmentSelected } from "@/lib/audio/batch-audio"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useAudioValidationCommit } from "@/lib/audio/audio-validation-commit"
import {
  clearSelection,
  getSelectedIds,
  getSelectionAnchorId,
  setSelection,
  toggleSelected,
  useIsSelected,
} from "@/lib/audio/selection"
import { dragSelectionIndex, idsForDrag } from "@/lib/editor/selection-drag-index"
import { claimsCellSelectAll } from "@/lib/editor/select-all-key"
import { idsForSelectAll } from "@/lib/editor/select-all-ids"
import { takeDisplayName } from "@/lib/audio/take-groups"
import { ttsStatusKey, useTtsStatus } from "@/lib/audio/tts"
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { Input } from "@/components/ui/input"
import { parseTimecode, spanProblem } from "@/lib/timeline/timecode"
import { fmtClock, fmtDragTime } from "@/components/timeline/format"
import { takeTrackName } from "@/lib/timeline/take-colors"
import { isUserAddedLine } from "@/lib/timeline/user-line-origin"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { AppTooltip } from "@/components/ui/tooltip"
import { InfoNote, NOTE_CONTENT_CLASS, NoteOnClick } from "@/components/ui/info-note"
import { CellPresenceBadges } from "./CellPresenceBadges"
import { categorizeAiError } from "@/lib/audio/ai-error"
// AQU-1619: the row shows a failed transcription itself, instead of leaving it
// to the Recording tab inside cell details.
import { clearTranscribeStatus, useTranscribeStatus, type TranscribeStatus } from "@/lib/audio/transcribe-status"
import { transcribeTake } from "@/lib/audio/transcribe-take"
import { CellAiStatusPopover, type AiStatusAction } from "./CellAiStatusPopover"
import { InlineAiError } from "./InlineAiError"
import { CellNumberPill } from "./cell/CellNumberPill"
import {
  EditorTargetCellColumn,
  EditorTargetCellWell,
  EditorTargetReadSurface,
} from "./cell/EditorCellSurface"
import {
  SanitizedRichHtml,
  TargetIdmlHtml,
  TargetRichHtml,
  UsfmMarkedText,
  UsfmNoteChip,
} from "./cell/EditorCellContent"
import { TargetDraftActions, TargetReferenceActions } from "./cell/TargetCellActions"
import { TargetValidationControl } from "./cell/TargetValidationControl"
import { AudioValidationControl } from "./cell/AudioValidationControl"
import { CellAudioPlayControl } from "./cell/CellAudioPlayControl"
import { audioBlockedReason, lineValidationTakes, myTakeVote } from "@/lib/audio/audio-validation-permissions"
import { slotSelections } from "@/lib/sync/cell-audio-read-types"
import { takePlayWindow } from "@/lib/audio/kept-window"
import {
  MilestoneNavigator,
  type MilestoneNavigationItem,
  type MilestoneNavigatorEditing,
} from "./ChapterNavigator"
import { laneCountsAudio, type LaneDelivers } from "@/lib/lanes/lane-delivers"
import { PericopeSuggestions as PericopeSuggestionsImpl } from "./PericopeSuggestions"
import type { PericopeSuggestion } from "@/lib/pericope/suggest"
import { usePericopeSuggestions } from "@/hooks/usePericopeSuggestions"
import { resolvePericopeResumeBy } from "@/lib/pericope/resume"
import { compareAddresses, parseRef } from "@/lib/pericope/sections"
import { cellIdsForMilestonePage } from "@/lib/milestone-navigation"
import { milestoneDisplayLabel } from "@/lib/milestone-display-label"
import { getMilestoneSplit, useMilestoneSplit } from "@/lib/store/milestone-split-pref"
import { useUnresolvedCommentHighlight } from "@/lib/store/unresolved-comment-highlight-pref"
import {
  applyVisibleStyleSegmentChrome,
  useVisibleStyleSegments,
} from "@/lib/store/visible-style-segments-pref"
import { EDITOR_SURFACE_TOOLBAR_CLASS } from "./editor-surface-toolbar"
import { CheckMarks as CheckMarksImpl, GutterMarks as GutterMarksImpl } from "./table-header-marks"
// CellAudioRecordButton: getUnsupportedReason used by the rail mic denied-help
// popover (FRO-237). The component itself is no longer in the overflow popover.
import { getUnsupportedReason } from "./CellAudioRecordButton"
// AQU-513: plain file-picker upload next to the mic — works on mobile too.
import { CellAudioUploadButton } from "./CellAudioUploadButton"
import { CellAttachmentButton } from "./CellAttachmentButton"
import { CellAttachmentLinks } from "./cell/CellAttachmentLinks"
import type { CellAttachmentRecord } from "@/lib/sync/cell-attachments-read-types"
import { RecordingTakes } from "./cell/RecordingTakes"
import { initialExpansionTab } from "./cell/expansion-tab"
import { audioIdSeededWith } from "@/lib/audio/upload"
import type { LinkedTake } from "@/lib/audio/linked-takes"
import { useMicPermission } from "@/hooks/useMicPermission"
import { assignedCastVoiceId, findVoice, getVoiceLibrary, resolveCastVoice } from "@/lib/audio/voices"
import { lineTakeLabel } from "@/lib/audio/line-voice"
import { useLocation, useNavigate } from "react-router-dom"
import { cn } from "@/lib/utils"
import {
  editorGridCols,
  editorGridStyle,
  editorGutterPx,
  editorHeaderGridCols,
  type EditorGridCols,
} from "@/lib/editor/editor-grid"
import { EditorSplitDivider } from "./EditorSplitDivider"
import { rowScripture, type RowScripture } from "@/lib/parallel-bibles/row-verses"
import {
  AddBibleMenu as AddBibleMenuImpl,
  BibleColumnHeaders as BibleColumnHeadersImpl,
  BibleColumnsProvider,
  BibleRowCells,
  BibleRowStack,
  useEditorBibleColumns,
  type EditorParallelBiblesConfig,
} from "./parallel-bibles/EditorBibleColumns"
import { namedCellRef } from "@/lib/cell-named-ref"
import { lineNumberLabel, scriptureNumberingOf } from "@/lib/cells/line-name"
import { isStructuralCell } from "@/lib/cells/structural"
import { quoteSplitForRow } from "@/lib/cells/quote-split-plan"
import { verseRangeLabel } from "@/lib/scripture-reference"
import {
  firstActuallyVisibleIndex,
  resolveActiveChapterLabel,
  type ChapterRowBounds,
} from "@/lib/chapter-navigation"
import { isPerfLogEnabled } from "@/lib/perf-log"
import {
  type DirectionMode,
  type TextDirection,
  resolveTextDirection,
} from "@/lib/text-direction"
import {
  partitionInfractions,
  isSpanWaived,
  spanMatchHash,
  waivedKeys as waivedKeysOf,
} from "@/lib/rules/waivers"
import { closeRuleCard, openRuleCard, useOpenRuleCard } from "@/lib/rules/open-rule-card"
import { termRulesOf, selectSourceApplicableTermRules, computeLiveTermInfractions, mergeBlotInfractions } from "@/lib/rules/live-term-check"
import { ViolationToast } from "./ViolationToast"
import type { RangeHighlight } from "./HighlightedText"
import { TermLookupPopover } from "./TermLookupPopover"
import { TermChipTooltip, TermChipTrigger } from "./cell/TermChipTooltip"
import { useTermChipTooltipHandle } from "@/hooks/useTermChipTooltipHandle"
import type { Concept, ConceptDraft, TermMatchingSettings } from "@/lib/terminology/types"
import { conceptsForLaneTag } from "@/lib/terminology/rendering-lane"
import { useSourceTermMatches } from "@/hooks/useSourceTermMatches"
import { activeConceptsOf } from "@/lib/terminology/source-lookup"
import { useOnline } from "@/hooks/useOnline"
import { useConnectivity } from "@/lib/offline/connectivity"
import { useT, type TFunction } from "@/lib/i18n/I18nProvider"
import { bidiIsolate } from "@/lib/i18n/format"
import { useFileFontSizes } from "@/lib/store/file-view-prefs"
import { NotSplitNoticeText } from "@/components/timeline/NotSplitNotice"
import { needsSplitNotice, sourceRecordingLine } from "@/lib/timeline/recording-line"
import { useEditorActions } from "@/context/EditorActionsContext"
import { isInMemberScope } from "@/lib/sync/member-scopes"
import { textValidationBlock, textValidationScope } from "@/lib/review/text-validation-policy"
import { editorReadOnlyText } from "@/lib/permissions/read-only-reason"
import { SourceSelectionToolbar } from "./SourceSelectionToolbar"
import { SOURCE_CELL_MENU_Z } from "@/lib/editor/source-cell-layers"
import { buildSourceChip, type ContextChip } from "@/lib/agent/context-chip"
import { ownCastName } from "@/lib/timeline/cue-character"
import { parseTimestampRange } from "@/lib/video/vtt-generator"
import { BibleDataProvider } from "./bible-data/BibleDataProvider"
import type { EntityLinkRequest, EntityTermActions } from "./bible-data/entity-term-context"
import { acaiLanguageFor } from "@/lib/bible-data/voice-labels"
import { CellContextTab } from "./bible-data/CellContextTab"
import { MentionSourceText } from "./bible-data/MentionSourceText"
import { SpeechRails } from "./bible-data/SpeechRails"
import { useBibleData } from "./bible-data/useBibleData"
import { VoiceChip } from "./bible-data/VoiceChip"
import { VoiceFilterBanner } from "./bible-data/VoiceFilterBanner"
import { VoiceOverrideDialog } from "./bible-data/VoiceOverrideDialog"
import { AdoptCastDialog, type VoiceCastAssignment } from "./bible-data/AdoptCastDialog"
import type { SaveVoiceOverride } from "./bible-data/use-voice-override-writer"
import { useCellVoices } from "./bible-data/voices-context"
import { useCellContext, useCellMentionWords, useCellTargetTints } from "./bible-data/whos-who-context"
import { FootnoteInline } from "./footnotes/FootnoteInline"
import {
  AddFootnoteDialog,
  type AddFootnoteMarkerOption,
  type AddFootnoteDialogDefaults,
  type AddFootnoteDialogValue,
  type FootnoteMarkerStyle,
} from "./footnotes/AddFootnoteDialog"
import {
  segmentUsfmForDisplay,
  clipRangesToSegment,
  type UsfmNoteSegment,
} from "@/lib/parsers/usfm-display"
import { extractUsfmFootnotes, type ExtractedFootnote } from "@/lib/footnotes/extract"
import { lastVisibleWordBeforeFootnote } from "@/lib/footnotes/anchor-word"
import {
  countLetteredFootnotes,
  countNumericFootnotes,
  footnoteMarkerStyleFromCaller,
  readFootnoteMarkerStylePreference,
  resolveDefaultFootnoteMarkerStyle,
  writeFootnoteMarkerStylePreference,
} from "@/lib/footnotes/marker-style-pref"
import { createUsfmFootnoteMarker } from "@/lib/footnotes/insert"
import { defaultFootnoteRef } from "@/lib/footnotes/refs"
import { toast } from "@/components/ui/toast"
import { cellTextForDisplay, displayedSourceText, effectiveSourceText, projectedSourceValue, sourceCommitFields, sourceEditorSeed } from "@/lib/cell-text"
import { formatSelectionCopy, writeFormattedSelection } from "@/lib/editor/selection-copy"
import { deleteFootnote, insertFootnoteMarkerAtAnchor, spliceFootnoteText } from "@/lib/footnotes/splice"
import type { FootnoteViewMode, VisibleFootnoteEntry } from "@/lib/footnotes/types"
import { visibleFootnoteEntriesFor } from "@/lib/footnotes/visible-entries"
import type { TargetKeyTermHighlightMode } from "@/hooks/useTargetKeyTermHighlightPreference"
import { hasMeaningfulRichText } from "@/lib/richtext/editor-content"
import {
  resolveIdmlEditorConfiguration,
  validateIdmlEditorCommit,
} from "@/lib/richtext/idml-editor"
import {
  idmlPointerSelectionFromPoint,
  type IdmlPointerSelection,
} from "@/lib/richtext/idml-caret"
import { findApprovedRenderingMatches } from "@/lib/richtext/terminology-chip-plugin"
import { isFlagEnabled, isSmartEditsEnabled } from "@/lib/features/flags"
import { SmartEditsProvider, useSmartEditsForCell, useSmartEditsPassage } from "@/hooks/useSmartEdits"
import { readLanguageProfile } from "../../db/shared/language-profile"
import {
  useCellPresence,
  type CellPresencePeer,
  type ProjectPresenceStore,
  type TargetPresenceSelection,
} from "@/lib/sync/presence-store"

// Per-row render counter. Always accumulated when perf logging is on (cheap)
// but NOT auto-logged — render logs would flood the console and push the
// useful health/cells/worker logs out of the 500-entry buffer. Inspect on
// demand from the console:
//
//   window.__perfRowRenders         → Map of "cellIdPrefix" → count
//   window.__perfDumpRowRenders()   → console.table of the same
const rowRenders = new Map<string, number>()
const ESTIMATED_ROW_HEIGHT_PX = 140
/** How long focus must rest on an empty cell before its draft retrieval starts (AQU-617). */
const COMPLETION_PREFETCH_DWELL_MS = 300
/** AQU-2408: how long a just-typed cell label is shown ahead of the projection. */
const PENDING_LABEL_HOLD_MS = 10_000

// The grid template (gutter, source, Bible columns, target) is one helper
// shared by the headers, the paragraph bar and the rows: lib/editor/editor-grid.ts.
const LEGEND_LIST_DRAW_DISTANCE_PX = 240
/** AQU-1191: low-memory mode renders the viewport and nothing beyond it, so a
 *  constrained device holds one screen of rows instead of one screen plus two
 *  overscan bands. Costs some blank-on-fast-scroll; buys the tab. */
const LOW_MEMORY_DRAW_DISTANCE_PX = 0

/**
 * 2026-08-07 (wire c): vertical follow for the stacked media lens — the table
 * tracks the cell the queue is RUNNING, with the timeline's scroll-truce
 * mirrored at row granularity. Mounted only while the timeline is stacked
 * (media-sync active) and renders nothing, so the table root never subscribes
 * to queue state and playback ticks cost zero table re-renders.
 */
export function MediaFollowDriver({
  isCellDisplayed,
  scrollToCell,
  userScrollListenerRef,
  programmaticStampRef,
  followCommand,
  onFollowRest,
}: {
  isCellDisplayed: (cellId: string) => boolean
  scrollToCell: (cellId: string) => void
  userScrollListenerRef: React.MutableRefObject<((opts?: { force?: boolean }) => void) | null>
  programmaticStampRef: React.MutableRefObject<number>
  /** Explicit intent from user gestures: chip/row clicks ENGAGE, inspection
   *  jumps RELEASE. seq-keyed so repeats of the same intent still apply. */
  followCommand: { seq: number; intent: "engage" | "release" } | null
  /** Fired when the queue stops running (and on unmount) — the table lifts
   *  its follow-hover lock. */
  onFollowRest: () => void
}) {
  // AQU-646 round 5: EITHER transport. This subscribed to the queue alone,
  // which is why the dialogue table never scrolled on a file whose transport is
  // the linked picture — the queue is idle there by construction, so the scroll
  // effect below could never pass its guard. The queue still wins when it is
  // genuinely running, matching the video pane's caption precedence.
  const queueCellId = useQueueCurrentCellId()
  const videoCellId = useVideoSoundingCellId()
  const videoPlaying = useVideoClockPlaying()
  const runningCellId = queueCellId ?? (videoPlaying ? videoCellId : null)
  // Same stale-singleton guard as the timeline: a transport running another
  // file's cells must not scroll this table.
  const queueRunning = runningCellId != null && isCellDisplayed(runningCellId)
  const [follow, setFollow] = useState(true)
  // Rising edge of running (play, resume) re-engages following — a user who
  // scrolled away re-opts-in by pressing play, exactly like the track view.
  // The falling edge (pause/stop) lets the table lift its hover lock so a
  // parked cursor gets normal hover back without needing to move.
  useEffect(() => {
    if (queueRunning) setFollow(true)
    else onFollowRest()
  }, [queueRunning, onFollowRest])
  useEffect(() => () => onFollowRest(), [onFollowRest])
  // Explicit intents win over the truce in both directions. The ref seeds
  // from the CURRENT command so anything issued while this driver was
  // unmounted (text-lens jumps default to "release") is dead on arrival —
  // replaying it here silently killed following after a lens round-trip.
  const appliedCommandSeqRef = useRef(followCommand?.seq ?? 0)
  useEffect(() => {
    if (!followCommand || followCommand.seq === appliedCommandSeqRef.current) return
    appliedCommandSeqRef.current = followCommand.seq
    setFollow(followCommand.intent === "engage")
  }, [followCommand])
  // A cell boundary IS the page-flip: bring the running row to ~1/3 height.
  useEffect(() => {
    if (follow && queueRunning && runningCellId != null) scrollToCell(runningCellId)
  }, [follow, queueRunning, runningCellId, scrollToCell])
  // The truce: a scroll more than 250ms after our own programmatic scroll is
  // the USER moving away — stop following until the next play/resume. 250ms
  // (vs the track's 150ms) absorbs LegendList's post-scrollToIndex settling
  // corrections under recycled, estimated-height rows.
  const runningRef = useRef(queueRunning)
  runningRef.current = queueRunning
  useEffect(() => {
    userScrollListenerRef.current = (opts) => {
      if (!runningRef.current) return
      // force: a WHEEL is unambiguously the user — it must escape follow even
      // while one of our smooth glides is streaming (self-re-stamping) scroll
      // events; without it, dense boundaries could chain glides into a wall.
      if (opts?.force || performance.now() - programmaticStampRef.current > 250) {
        setFollow(false)
      }
    }
    return () => {
      userScrollListenerRef.current = null
    }
  }, [userScrollListenerRef, programmaticStampRef])
  return null
}
const EMPTY_CONCEPTS: Concept[] = []

interface EditorActivationOptions {
  /**
   * AQU-618: async flows may restore the editor that launched them only when
   * the user has not activated another cell in the meantime.
   */
  ifActivationVersion?: number
}

type ActivateEditor = (cellId: string, options?: EditorActivationOptions) => void

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0
  return Math.max(0, Math.min(length - 1, index))
}

// The row overlay lives in its own module (editor-row-overlays.ts) so it can be
// tested without loading this file; re-exported for its existing importers.
export { applyRowOverlays }

function areNumberArraysEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false
  return a.every((value, index) => value === b[index])
}
if (typeof window !== "undefined") {
  const perfHandles = window as typeof window & {
    __perfRowRenders?: Map<string, number>
    __perfDumpRowRenders?: () => void
    __perfResetRowRenders?: () => void
  }
  perfHandles.__perfRowRenders = rowRenders
  perfHandles.__perfDumpRowRenders = () => {
    const obj: Record<string, number> = {}
    for (const [k, v] of rowRenders) obj[k] = v
    console.table(obj)
  }
  perfHandles.__perfResetRowRenders = () => rowRenders.clear()
}

/** Tiny gutter badge that surfaces synth lifecycle: translating, generating,
 *  or failed. Lives in the left gutter so the loading state is anchored next
 *  to the cell that's actually working, even if the row scrolls. Errors are
 *  click-to-expand: full message + actions (engine-specific recovery, dismiss).
 *
 * A1: error popover body is surfaced from the first click on the badge (not
 *     just via a tooltip) and includes a plain-English recovery hint.
 * A4: dismissing the popover keeps a muted "Not voiced" badge rather than
 *     clearing the failed state entirely — cell still looks unvoiced.
 */
/** Icon shell for gutter synth status — stays inside the fixed w-5 badge column. */
const gutterIconShell =
  "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md"

function SynthStatusBadge({
  status, cellId: _cellId, projectId, onOpenAudioSetup,
}: {
  status: ReturnType<typeof useTtsStatus>
  /** Retained for the call-site; no longer used inside the badge (dismiss
   *  no longer resets status via setTtsStatus — see A4). */
  cellId: string
  projectId: string
  /** Navigate to audio/voice settings so the user can fix the setup. */
  onOpenAudioSetup?: () => void
}) {
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  // A2: "Open audio setup" must DO something. When the callback is provided we
  // call it (host may already be in audio mode); otherwise we navigate directly
  // to the project settings page which contains the Gemini API key section.
  // AQU-522: deep-link with `?q=gemini` so the settings search filters to the
  // Voice card and the key entry is visible immediately (no scrolling/hunting).
  const openVoiceSetup = () =>
    onOpenAudioSetup ? onOpenAudioSetup() : navigate(`/project/${projectId}/settings?q=gemini`, {
      state: { backgroundLocation: location, projectSettingsModalDepth: 1 },
    })
  // A4: track whether the user dismissed the popover without fixing the error.
  // Dismissed = popover hidden but cell is still unvoiced — show a muted badge
  // so the row doesn't look falsely clean.
  const [dismissed, setDismissed] = useState(false)
  // When a NEW error arrives (retry), reset dismissed so the popover re-opens.
  const prevMessageRef = useRef<string | null>(null)
  if (status.kind === "error" && status.message !== prevMessageRef.current) {
    prevMessageRef.current = status.message
    if (dismissed) setDismissed(false)
  }
  if (status.kind === "loading") {
    const isTranslating = status.file === "Translating…"
    const pct = !isTranslating && status.total > 0
      ? Math.round((status.loaded / status.total) * 100)
      : null
    const tooltip = isTranslating
      ? t("editor.tts.translatingBeforeVoicing")
      : pct != null
        ? t("editor.tts.loadingVoiceModelPct", { percent: pct })
        : t("editor.tts.loadingVoiceModel")
    // What a wordless gutter mark means opens on a click of it, never a
    // hover (AQU-2260).
    return (
      <NoteOnClick note={tooltip} side="right">
        <span
          role="img"
          aria-label={tooltip}
          data-testid="synth-status-busy"
          className={cn(gutterIconShell, "bg-primary/15 text-primary")}
        >
          <Spinner className="h-3 w-3" />
        </span>
      </NoteOnClick>
    )
  }
  if (status.kind === "synthesizing") {
    return (
      <NoteOnClick note={t("editor.tts.generatingAudio")} side="right">
        <span
          role="img"
          aria-label={t("editor.tts.generatingAudio")}
          data-testid="synth-status-busy"
          className={cn(gutterIconShell, "bg-primary/15 text-primary")}
        >
          <Spinner className="h-3 w-3" />
        </span>
      </NoteOnClick>
    )
  }
  if (status.kind === "error") {
    const error = categorizeAiError(status.message)
    // A4: dismiss closes the popover but keeps a muted "Not voiced" badge;
    // it does NOT reset to idle so the row still looks unvoiced.
    const handleDismiss = () => setDismissed(true)
    // Voice setup (engine, Gemini key, library) now lives in the Voice Studio,
    // so recovery actions route there rather than opening an inline modal.
    const actions: Array<{ label: string; primary?: boolean; onClick: () => void }> = []
    if (
      error.category === "missing-gemini-key" ||
      // ElevenLabs is BYOK: connecting (or reconnecting) the key is the fix,
      // and it lives in the Voice Studio's New voice / voice editor.
      error.category === "elevenlabs-key-missing" ||
      error.category === "elevenlabs-invalid-key"
    ) {
      actions.push({
        label: t("editor.tts.openAudioSetup"),
        primary: true,
        onClick: openVoiceSetup,
      })
    } else if (
      error.category === "translation-not-configured" ||
      error.category === "no-source-text" ||
      error.category === "git-project-unsupported" ||
      error.category === "sign-in-required" ||
      error.category === "hosted-tts-not-configured" ||
      error.category === "hosted-tts-failed" ||
      error.category === "voice-convert-not-configured" ||
      error.category === "voice-convert-failed" ||
      error.category === "gemini-failed" ||
      error.category === "missing-openrouter-key" ||
      error.category === "elevenlabs-quota" ||
      error.category === "elevenlabs-clone-not-allowed" ||
      error.category === "elevenlabs-rate-limited" ||
      error.category === "elevenlabs-failed"
    ) {
      // Soft fixes — the popover body explains what to do; no inline action.
    } else {
      actions.push({
        label: t("editor.tts.openAudioSetup"),
        onClick: openVoiceSetup,
      })
    }

    // A4: dismissed — muted badge, no popover. Still communicates "not voiced".
    if (dismissed) {
      return (
        <NoteOnClick note={t("editor.tts.failedTooltip")} side="right">
          <span
            role="img"
            aria-label={t("editor.tts.notVoiced")}
            data-testid="synth-status-dismissed"
            className={cn(gutterIconShell, "bg-muted/60 text-muted-foreground")}
          >
            <MicOff className="h-3 w-3" />
          </span>
        </NoteOnClick>
      )
    }

    // Icon-only trigger so the chip fits the w-5 gutter; full detail lives in the popover.
    return (
      <CellAiStatusPopover
        error={error}
        actions={actions}
        onDismiss={handleDismiss}
        trigger={
          <button
            type="button"
            aria-label={t("editor.tts.audioFailed")}
            data-testid="synth-status-error"
            className={cn(
              gutterIconShell,
              "bg-destructive/15 text-destructive hover:bg-destructive/25",
            )}
          >
            <VolumeX className="h-3 w-3" />
          </button>
        }
      />
    )
  }
  return null
}

/**
 * AQU-1619: the gutter's view of a FAILED transcription, beside the synth badge
 * and drawn the same way — icon trigger, full heading/explanation/actions in the
 * popover.
 *
 * The failure was always recorded (`transcribe-status.ts`, keyed by the clip),
 * but the only thing reading it was the Recording tab's badge inside cell
 * details. So a hosted run that hit the per-user rate limit left the row looking
 * exactly like a line nobody had tried yet: "Too many requests right now", and
 * the Retry that goes with it, were a panel-open away on every one of the rows
 * that got refused.
 *
 * Only the error state. The progress states (model download, "transcribing",
 * the "✓ N words" flash) stay the Recording tab's — a w-5 gutter cannot say
 * them, and a run in flight is already visible on the timeline.
 */
function TranscribeStatusBadge({
  status, audioId, onRetry,
}: {
  status: TranscribeStatus
  /** The clip the status is filed under — dismissing clears that key. */
  audioId: string
  /** Re-runs ASR on this line. Absent (no session / no clip) offers only Dismiss. */
  onRetry?: () => void
}) {
  const t = useT()
  if (status.kind !== "error") return null
  const error = categorizeAiError(status.message)
  const dismiss = () => clearTranscribeStatus(audioId)
  const actions: AiStatusAction[] = []
  if (onRetry) {
    // Same label and same dismiss-then-run order as the Recording tab's badge,
    // so the two surfaces offer one action, not two that differ.
    actions.push({ label: t("common.retry"), primary: true, onClick: () => { dismiss(); onRetry() } })
  }
  return (
    <CellAiStatusPopover
      error={error}
      actions={actions}
      onDismiss={dismiss}
      trigger={
        <button
          type="button"
          aria-label={t("workspace.transcribeBadge.failed")}
          data-testid="transcribe-status-error"
          className={cn(
            gutterIconShell,
            "bg-destructive/15 text-destructive hover:bg-destructive/25",
          )}
        >
          <CaptionsOff className="h-3 w-3" />
        </button>
      }
    />
  )
}

// Stable empty sentinels so per-cell "map.get(id) ?? []" derivations keep a
// steady reference when the cell has no entry — otherwise every render would
// mint a fresh [] and break React.memo for every row.
const EMPTY_EXAMPLES: ScoredPair[] = []
// Kill switch (lib/health/kill-switch.ts): with health off, every row shares
// this one point so row memoization holds and no ribbon is rendered.
const EMPTY_RIBBON: Map<string, HealthRibbonPoint> = new Map()
const HEALTH_DISABLED_POINT: HealthRibbonPoint = { id: "health-disabled", stage: "untranslated", evidenceWeight: 1 }
const EMPTY_INFRACTIONS: RuleInfraction[] = []
const NO_LIVE_TERM_RULES: TranslationRule[] = []
const EMPTY_INFRACTION_MAP: Map<string, RuleInfraction[]> = new Map()
const EMPTY_PARAGRAPH_GROUPS: Map<string, ParagraphGroupInfo> = new Map()
// AQU-2654: the table's column-heading row. The table function is not compiled
// by the React Compiler, so each of its renders (one per cell activation, one
// per store emit) re-ran these although their props had not changed.
const AddBibleMenu = React.memo(AddBibleMenuImpl)
const BibleColumnHeaders = React.memo(BibleColumnHeadersImpl)
const BacktranslationColumnHeader = React.memo(BacktranslationColumnHeaderImpl)
const BacktranslationColumnToggle = React.memo(BacktranslationColumnToggleImpl)
const PericopeSuggestions = React.memo(PericopeSuggestionsImpl)
const CheckMarks = React.memo(CheckMarksImpl)
const GutterMarks = React.memo(GutterMarksImpl)

// AQU-2654: the list's constant props, built once — an inline object or
// arrow here is a new prop on every table render.
const cellIdKeyExtractor = (cellId: string) => cellId
const LIST_VIEWABILITY_CONFIG = { viewAreaCoveragePercentThreshold: 0 }
const LIST_STYLE: React.CSSProperties = { flex: 1, minHeight: 0, scrollbarGutter: "stable" }
const LIST_CONTENT_CONTAINER_STYLE: React.CSSProperties = { width: "100%" }
// AQU-777: stable identity for a cell with no attachments, so a row's
// derived list doesn't change identity on every render.
const EMPTY_ATTACHMENTS: readonly CellAttachmentRecord[] = []
const EMPTY_HIGHLIGHTS: ReturnType<typeof buildHighlightsFromExamples> = []
const EMPTY_EXTRACTED_FOOTNOTES: ExtractedFootnote[] = []
const EMPTY_CELL_FOOTNOTE_DETAILS: CellFootnoteDetails = {
  sourceFootnotes: EMPTY_EXTRACTED_FOOTNOTES,
  targetFootnotes: EMPTY_EXTRACTED_FOOTNOTES,
  sourceCount: 0,
  targetCount: 0,
  hasFootnotes: false,
}
const SELECTION_DRAG_THRESHOLD_PX = 3
const SELECTION_EDGE_SCROLL_ZONE_PX = 56
const SELECTION_EDGE_SCROLL_STEP_PX = 22
/** AQU-1154: how long a departed peer's last draft stays over a row whose own
 *  text has not caught up yet. Bounds the overlay if their commit never lands. */
export const REMOTE_DRAFT_HOLD_MS = 15_000

export type { BacktranslationActionSource }

export interface EditorTableHandle {
  /** AQU-646: scroll to a cell by id in DISPLAY space (lens-sorted — correct
   *  for time-ordered files, where store order ≠ display order), optionally
   *  flashing it. Returns false when the id is not currently displayable. */
  scrollToCellId: (
    cellId: string,
    opts?: { flash?: boolean | "target"; follow?: "engage" | "release"; align?: "center" | "top" },
  ) => boolean
  /** AQU-2153: the cell of the row at the top of the viewport — what a lens
   *  switch remembers so the view can resume there. Null when the list has
   *  not rendered a measurable row yet. */
  getTopVisibleCellId: () => string | null
  /** 2026-08-08: command the media-lens playback follow directly (wire b —
   *  a row click doesn't scroll the table but must re-engage following). */
  setMediaFollow: (intent: "engage" | "release") => void
  focusCellEditorIndex: (index: number) => void
  /** Put the caret in this cell's target editor, by id in DISPLAY space — the
   *  recorder's "edit this text" pencil. False when the row is not listed. */
  focusCellEditorId: (cellId: string) => boolean
  getCurrentIndex?: () => number
  /** Briefly outline a cell after a "Go to cell" so the user sees where the search landed. */
  flashCell: (cellId: string, searchTerm: string) => void
  /** AQU-646 round 8: pulse rows twice WITHOUT selecting them — "look here",
   *  for the lines bracketing a silence the user clicked on the source band. */
  pulseCells: (cellIds: readonly string[]) => void
}

interface EditorTableProps {
  project: ProjectRecord
  cellStore: CellStore
  fileType?: FileType
  username: string
  /**
   * AQU-538: the active target LANE. Threaded down to each row so target-side
   * emits (`target.cell.commit`, `cell.validate`/`cell.unvalidate`) carry
   * `targetLang`. `''`/undefined = the default lane, OMITTED from the wire by
   * the emit helpers, so N=1 is byte-identical.
   */
  activeLane?: string
  /** Lane row id for the open lane. Flags a re-imported source change on that lane. */
  activeLaneId?: string | null
  /**
   * Media redesign slice 2: the open language delivers Audio and no text. Its
   * validation column shows only the audio check — on every line, recorded or
   * not — and no text check mark (P2.3).
   */
  audioOnlyLane?: boolean
  /**
   * Media redesign: what the open language delivers, when someone has chosen.
   * The chapter picker draws in that unit (`deliversView`); absent, the
   * file's own evidence decides (AQU-2110).
   */
  laneDelivers?: LaneDelivers | null
  /**
   * AQU-602: all selectable target lanes, default lane FIRST as `''` (callers
   * build `['', ...targetLanes]`). When at least one is offered AND
   * `onLaneChange` is provided, the TARGET language tag in the column header
   * is a dropdown that switches the active lane (AQU-1601: one lane is named,
   * not hidden). With no lanes (or no handler) the tag stays a static pill.
   */
  lanes?: string[]
  /** AQU-601: archived lane tags (a subset of `lanes`). Archived lanes are
   *  hidden from the switcher by default and revealed behind a "show archived"
   *  toggle, so a mistaken/retired lane stops cluttering the picker while
   *  staying reachable. Absent/empty ⇒ every lane shows (pre-archive behavior). */
  archivedLanes?: string[]
  /** AQU-1463: set to the active lane's label when that lane is itself
   *  archived, null otherwise. A frozen lane is read-only for every role
   *  (AQU-1462 refuses its writes server-side), so this overrides the role
   *  ladder: it turns off editing and validation and puts a banner naming the
   *  lane above the table. The host derives it with `laneLockFor`. */
  archivedLaneLabel?: string | null
  /** AQU-1902: true while the active lane's row is not yet known (the
   *  project's languages are still loading). Editing and validation are off
   *  until then, so no write is queued that names no lane — the host shows a
   *  "Loading languages…" banner. */
  languagesLoading?: boolean
  /** Called with the chosen lane (`''` = default) when the TARGET tag dropdown
   *  is used. Omit to keep the tag non-interactive. */
  onLaneChange?: (lane: string) => void
  /** The lanes a lane-limited member below MAINTAINER may switch between
   *  (`scopedLanesFor`): only the lanes the read wall left them. One is
   *  enough for the switcher (AQU-1601) — a single non-default lane used to
   *  be reachable only by typing `?lane=`. They never get "Add lane". */
  scopedLanes?: string[] | null
  /** Human label for the default (`''`) lane in the TARGET tag dropdown — the
   *  project/file's default target-language name. Non-default lanes label
   *  themselves with their own tag string. */
  defaultLaneLabel?: string
  /**
   * AQU-1418: display name for a lane tag, including `''` for the default lane.
   * Falls back to the tag (or `defaultLaneLabel` for `''`) when a row has no name.
   */
  laneLabels?: Readonly<Record<string, string>>
  /**
   * AQU-1784: code OVERRIDES by lane tag (`laneCodesByTag`). Two lanes that
   * display the same string are told apart by a suffix — the lane's code when
   * it has one, otherwise its position among the colliding lanes — so the
   * switcher and the TARGET pill name them differently.
   */
  laneCodes?: Readonly<Record<string, string>>
  /** AQU-583: opens the project's language settings so the target language is
   *  changeable from the TARGET column header. When provided, the target-language
   *  tag is always actionable — a single-lane project shows a clickable pill, a
   *  multi-lane project appends a "Change target language…" item under the lane
   *  switcher, and a project with no target language yet shows a "Set target
   *  language" affordance. Omit to keep the tag a static pill (the pre-AQU-583
   *  behaviour). */
  onEditTargetLanguage?: () => void
  /**
   * AQU-1601: opens Languages settings to add a lane. Rendered in the
   * switcher only for a maintainer (`canSwitchLanes`). A lane-scoped member
   * does not get this entry even if a caller passes it.
   */
  onAddLane?: () => void
  /** 2026-08-07: the character gutter — a voice circle per speaking row,
   *  aligned to the source's first line. On ONLY in the stacked media lens
   *  (Sam's call: not the Text lens, not the voice-panel table). */
  castGutter?: boolean
  /** LIVE cast state for the gutter (useProjectTts's copy — cast assignments
   *  update through tts.settings, NOT the project settings-overlay snapshot,
   *  same rule the old detail pane followed). Stable ref between saves. */
  ttsSettings?: ProjectTtsSettings
  /** Timeline-segment-model: the active file's order lens. When `'time'`, the
   *  Text/Audio toggle becomes a Text-layer / Media-layer switch — the row list
   *  filters by segment `medium` and sorts by timing. Absent or `'sequence'`
   *  ⇒ today's behavior (no filtering, no reorder). */
  orderedBy?: OrderedBy
  /** Open the voice setup (engine, key, library) — error recovery. */
  onOpenAudioSetup?: () => void
  /** Media-lens empty state: attach a clip to THIS file (upload / direct URL).
   *  When absent, the empty state falls back to the static hint. */
  onAttachMediaFile?: (file: File) => Promise<void>
  onAttachMediaUrl?: (url: string) => Promise<void>
  /** AQU-1565: present when this time-ordered file has no rows but DOES have
   *  a linked video (a YouTube "Link video only" import). The empty table then
   *  says so and points at the Media view's timeline, where captions are
   *  attached, instead of claiming the file has no media and offering a
   *  direct-media-URL field that cannot take a watch page.
   *  See `deriveLinkedVideoEmptyState`. */
  linkedVideoEmptyState?: LinkedVideoEmptyState | null
  /** Sam's D3 (2026-10-05): "media" when this table is the Media view's Text
   *  pane, where that empty state shrinks to one line pointing at the
   *  timeline's Source text lane. "text" (the default) everywhere else. */
  linkedVideoEmptyPlacement?: "text" | "media"
  /** Switch this file to the Media view from that empty state. Absent when the
   *  table is already rendering under the timeline. */
  onOpenMediaView?: () => void
  /** AQU-1566: on that empty state, attach a caption file that becomes this
   *  file's rows. The workspace passes it only to maintainers, and only once
   *  the rows have loaded and there are none. */
  onAttachCaptions?: () => void
  /** AQU-1566: on that empty state, turn a caption track already on the
   *  timeline into this file's rows (the workspace confirms first). Same gate. */
  onUseCaptionTrackAsRows?: (trackId: string) => void
  /** AQU-1681: on that empty state, make this file's rows from the linked
   *  video's own sound. Maintainers only, never for a YouTube video. */
  linkedVideoSound?: LinkedVideoSoundActions
  /** AQU-2682: why the workspace withheld the recording upload from a Project
   *  Lead (his access does not cover every language, or that is still being
   *  checked). Shown where the upload would be. */
  sourceMediaNote?: string | null
  /** Called after a successful `target.cell.commit` enqueue so the parent
   *  refetches the cells projection. `committedEventId` is the event id the
   *  commit was assigned (known only here, before the projection round-trip);
   *  the parent's auto-BT pins to it so the BT isn't instantly stale. */
  onCellCommitted?: (cellId: string, committedEventId?: string) => void | Promise<void>
  /** AQU-1391: called after a cell is validated, so the parent can
   *  auto-propagate the confirmed translation to repeated source segments.
   *  Fired by the explicit validate gesture and (AQU-1484) by the commit
   *  path's auto-validate-on-edit once that edit is SETTLED — the editor has
   *  been left. Never on unvalidate, never from an idle save mid-typing — see
   *  `handleCellValidated` in ProjectWorkspace for why. AQU-1486: `gesture`
   *  says which: a "click" may ask whether to validate the repetitions too;
   *  a "typed" edit never opens a dialog. */
  onValidated?: (cellId: string, gesture: RepetitionGesture) => void | Promise<void>
  /** AQU-1391: cellId → how many cells in this file share its normalized
   *  source. Only repeated cells (count ≥ 2) appear; absent = no badge. */
  repetitionCounts?: ReadonlyMap<string, number>
  getPendingTargetEventId?: (cellId: string) => string | null
  /** AQU-1578: record an editor commit as the cell's pending head BEFORE its
   *  asynchronous outbox write, so a second commit inside that window chains
   *  on it. Returns a release that undoes the reservation (only while it still
   *  holds this id) when the enqueue fails. */
  reservePendingTargetCommit?: (cellId: string, eventId: string, parentId: string | null) => () => void
  /** Optimistic local patch fired BEFORE the outbox enqueue so the editor's
   *  rule infractions + per-cell UI re-derive instantly without waiting for
   *  the projection round-trip. The follow-up `onCellCommitted` -> revalidate
   *  overwrites this with the authoritative server projection. */
  onOptimisticEdit?: (cellId: string, patch: { value: string; valueHtml?: string }) => void
  /** Map of cellId → presence holder label. When present, the cell editor
   *  goes read-only with an "Alice is editing" banner. */
  cellLockHolders?: ReadonlyMap<string, string>
  /** Project-wide presence store fed by the existing ProjectSync DO. Rows
   *  subscribe per-cell so target cursor motion does not rerender the table. */
  presenceStore?: ProjectPresenceStore | null
  /** Cell ids whose remote value changed while this client held the focus
   *  lock — surfaces the discard-and-reload banner. */
  cellsWithRemoteChange?: ReadonlySet<string>
  /** Parent-managed focus claim/release (per-cell). */
  onClaimCell?: (cellId: string) => void
  onReleaseCell?: (cellId: string) => void
  /** Fires with the row that owns keyboard/pointer focus (any surface in it),
   *  or null when focus leaves the table. Non-lock-bearing presence: peers see
   *  this user on the row even when they never activate the editor. */
  onViewCell?: (cellId: string | null) => void
  /** Fires with the cell a navigation control (the section dropdown, a
   *  suggested passage) jumped to, so the workspace can remember it as where
   *  the user is in this file. */
  onNavigateToCell?: (cellId: string) => void
  /** The row at the top of the text after the reader scrolls. A reload puts
   *  this row back at the top, which is the place they were reading. */
  onPlaceChange?: (cellId: string) => void
  onTargetPresenceSelection?: (cellId: string, selection: TargetPresenceSelection | null) => void
  /** Drop the "remote-changed-while-editing" flag for a cell. */
  onAckRemoteChange?: (cellId: string) => void
  isCompletionConfigured: boolean
  isCompletionAvailable: boolean
  completing: Map<string, string>
  examples: Map<string, ScoredPair[]>
  errors: Map<string, string>
  /** Streaming completion text keyed by cell id. Populated chunk-by-chunk
   *  by `useCompletion.completeSingle`; rendered in the target column as a
   *  non-editable overlay while `completing` is "searching"/"generating"
   *  so the user sees progress immediately instead of waiting for the
   *  commit + outbox flush to land. */
  previews: Map<string, string>
  /** AQU-1393: resolves an example pair's origin (file name, and whether the
   *  file is an imported TMX) for the Examples panel. Omit to render the panel
   *  without origin lines. */
  exampleOriginFor?: (fileId: string) => ExampleOrigin | undefined
  /** AQU-913: forget this cell's inline AI failures — the draft error, the
   *  back-translation error, and the per-cell "error" status behind them.
   *  Called when focus leaves the cell's row so a failure stops following the
   *  user around the file. Omit to keep errors sticky (legacy callers). */
  onClearCellErrors?: (cellId: string) => void
  onCompleteSingle: (cell: CellData, opts?: { regenerate?: boolean }) => void | Promise<boolean>
  /** AQU-617: start a draft's few-shot retrieval early, when an empty cell is
   *  focused, so a Draft click goes straight to generation. */
  onPrefetchCompletion?: (cell: CellData) => void
  onCompleteBatch: (cells: CellData[]) => void
  /** p1-paragraph-ui-wiring: draft the whole paragraph group containing
   *  `cellId` as one model call. Omit to keep the rail button hidden
   *  (legacy/prop-less callers render unchanged). */
  onCompleteParagraph?: (cellId: string) => void
  /** Move this cell's existing translation into the source style runs.
   *  Omit to hide the overflow action (callers that are not the editor). */
  onAlignStyles?: (cell: CellData) => void | Promise<boolean>
  healthMap: Map<string, number>
  /** FastIso client-side sub-span anomaly overlays (per cell). Optional. */
  fastIsoSpansByCellId?: ReadonlyMap<string, HealthDisplaySpan[]>
  /** FastIso diagnostic lines appended to the HealthRibbon popover (per cell). Optional. */
  fastIsoIssuesByCellId?: ReadonlyMap<string, CellIssueLine[]>
  /** Project-based Consistency + Naturalness breakdown shown in Cell Details -> Health. Optional. */
  fastIsoBreakdownByCellId?: ReadonlyMap<string, CellHealthBreakdown>
  infractions?: Map<string, RuleInfraction[]>
  rules?: TranslationRule[]
  // onInfractionClick moved to EditorActionsContext (FRO perf cleanup) — pure
  // pass-through, never consumed above the row.
  isBacktranslationConfigured?: boolean
  /** Generate the cell's back-translation with the configured LLM. */
  onBacktranslate?: (cell: CellData, source: BacktranslationActionSource) => void
  backtranslating?: Set<string>
  backtranslationErrors?: Map<string, string>
  backtranslationByCellId?: ReadonlyMap<string, BacktranslationRecord>
  /**
   * A row's takes that live on ANOTHER cell (review feedback, 2026-08-22):
   * subtitle cell id → the audio cues performing it that hold a recording, in
   * film order, already merged with the cue sibling's attachments.
   *
   * This table reads exactly one file (`cellStore.getFileId()`), which is why
   * the Recording tab used to show "No audio yet" over a line whose take was
   * plainly on the timeline. Absent/empty ⇒ every non-dubbing arrangement
   * behaves exactly as before.
   */
  linkedTakesByCell?: ReadonlyMap<string, LinkedTake[]>
  /** A dubbing file whose heard lines' takes are still being read (they arrive
   *  after the line's own audio). Until then no line can say "no audio". */
  heardLinesLoading?: boolean
  /** Called when user saves a BT edit. Parent emits `cell.backtranslation.set`. */
  onSaveBacktranslation?: (cell: CellData, btText: string, polished: boolean) => void
  /** AQU-1408 §1: called when the user saves a correction to the statistical
   *  gloss. Parent emits `cell.gloss.set`. Empty text withdraws the correction. */
  onSaveGloss?: (cell: CellData, glossText: string) => void
  /** AQU-2408: called when the person saves the cell's own label from the
   *  expansion panel's Label row. Parent emits `cell.label.set`; null clears.
   *  Metadata, never a voice (docs/decisions/0007). */
  onSaveCellLabel?: (cell: CellData, label: string | null) => void
  /** The statistical gloss to show for a cell: the contributor's saved
   *  correction when one still describes this text, else the corpus-derived
   *  gloss computed on demand (AQU-1408 §1). */
  getStatisticalBt?: (translatedText: string, cellId: string) => GlossQuery
  /** AQU-2655: bumps when the debounced corpus behind `getStatisticalBt` and
   *  `getAlignmentModel` changes. They read it at call time, so their identity
   *  no longer says so. */
  btCorpusSignal?: ChangeSignal
  cellOpenCommentCount?: Map<string, number>
  // onOpenComments/onOpenHistory moved to EditorActionsContext (FRO perf
  // cleanup) — pure pass-through, never consumed above the row.
  onSeekToCue?: (cellId: string) => void
  /** AQU-1118: the row whose line is playing right now (the bottom bar's
   *  current line), so its "Play from this cue" button shows Pause. */
  playingCueCellId?: string | null
  /** The same, as a store the rows read for themselves: a line change then
   *  re-renders two rows rather than the table. Wins over `playingCueCellId`. */
  playingCue?: PlayingCueStore
  /** AQU-1118: what that Pause does — stops whatever is playing this file. */
  onPauseCue?: () => void
  /**
   * AQU-646 round 8: add and remove lines from the TABLE, mirroring the
   * gestures the timeline already offers. Undefined in every arrangement but
   * VTT-plus-footage — and then nothing here renders at all, which is how every
   * other workflow stays untouched.
   *
   * The silences arrive pre-resolved (one pass per store version in the
   * workspace) so a thousand-row file does one map lookup per row rather than
   * a scan. A row with no room after it simply gets no control — the same rule
   * as the timeline's pencil, never a disabled button.
   */
  sourceLineEditing?: {
    /** The silence before the first cue, offered as "insert above" on row 0. */
    head: { startSec: number; endSec: number } | null
    /** Keyed by the cell whose row offers "insert below". */
    afterCell: ReadonlyMap<string, { startSec: number; endSec: number }>
    /**
     * AQU-1068: untimed files insert by ANCHOR, not by clock. When true the
     * two span fields above go unused and every row offers both directions —
     * an ordinary text file has room everywhere, so there is no silence to
     * measure.
     */
    untimed?: boolean
    /**
     * Round 3: what this ROW may do, and why not when it may not. The workspace
     * owns the rule — the table supplies only the two facts it alone knows (is
     * there a silence on either side of this row) and renders whatever comes
     * back. A returned reason means the control is drawn DISABLED with that
     * text, never omitted.
     */
    rowActions(
      cell: CellData,
      gaps: { gapAbove: boolean; gapBelow: boolean },
    ): { above: string | null; below: string | null; remove: string | null }
  }
  // AQU-1068 item 5: `onAddLine`, `onRemoveLine` and the untimed pair used to
  // live on the object above. They are the same three functions for every row
  // in the file, so they moved to EditorActionsContext when the controls moved
  // INSIDE the row — a fresh closure per row would have re-rendered every
  // rendered row on every store bump. What stays here is what genuinely varies
  // per row: the silences and the rule that reads them.
  lineNumbersEnabled: boolean
  cellLabelsEnabled: boolean
  sourceDirectionMode?: DirectionMode
  targetDirectionMode?: DirectionMode
  sourceTextDirection: TextDirection
  targetTextDirection: TextDirection
  isAnonymous?: boolean
  onJumpToCell?: (cellId: string) => void
  // onAiSetupNeeded/onOpenRecording moved to EditorActionsContext (FRO perf
  // cleanup) — pure pass-through, never consumed above the row.
  /** Re-read the project record from IDB after a settings change (e.g. voice library edits). */
  onProjectChanged?: () => void
  /** Add-from-selection: create a terminology entry from selected source text. */
  onAddConceptFromSelection?: (draft: ConceptDraft) => void | Promise<void>
  /** AQU-1693: link an existing terminology entry to a Bible entity, from a Voices or Who's Who popover. */
  onLinkConceptToEntity?: (request: EntityLinkRequest) => void | Promise<void>
  /** Non-null when the user cannot write terminology (below Maintainer) —
   *  the add-term popover opens blocked with this reason instead of accepting input. */
  addConceptBlockedReason?: string | null
  /** May this user APPROVE a term (enforce it), vs only suggest one? */
  canApproveConcept?: boolean
  /** AQU-1271: open project settings at the terminology section so the user can
   *  configure the prefixes/suffixes the add-popover's matcher offers. */
  onSetUpAffixes?: () => void
  onAskAiFromSelection?: (chip: ContextChip) => void
  /** Phase 5 / AD-9 — set of cell ids whose source has advanced since the
   *  translator's last commit. When provided, each row renders the small
   *  StaleSourceIndicator badge next to its validation status. Parent fetches
   *  once per file via `useStaleSourceCells` so we don't issue N requests. */
  staleCellIds?: ReadonlySet<string>
  /** FRO-477 (§6) — set of cell ids whose ANCESTRY is stale (inherited, a
   *  further-upstream chain hop changed). Renders the violet/dotted second
   *  tone on `StaleSourceIndicator`, layered onto the same prop path as
   *  `staleCellIds` above. */
  upstreamStaleCellIds?: ReadonlySet<string>
  /** Token fetcher for project-scoped sync reads. Required for the inline
   *  History tab to query the Postgres event log on demand. */
  getTokenForFile?: (fileId: string) => Promise<string | null>
  /** FRO-207: Lazily returns the interlinear alignment model for source↔target
   *  token alignment in the BT expansion tab. Built by ProjectWorkspace from
   *  all project cell pairs + persisted seeds only when the panel opens. */
  getAlignmentModel?: () => import("@/lib/completion/interlinear").AlignmentModel | null
  /** FRO-207: Called when the user confirms or invalidates an alignment seed.
   *  Parent persists via project-settings and rebuilds the model. */
  onAlignmentSeedChange?: (seed: import("@/lib/completion/interlinear").AlignmentSeed) => void
  /** FRO-192: Map of cellId → {username, scopeLabel} for cells that have an
   *  active assignment. The map is built in ProjectWorkspace from getMyAssignments
   *  (member's own inbox) and getProjectAssignments (manager workload). */
  assignmentsByCellId?: ReadonlyMap<string, { username: string; scopeLabel: string }>
  /** Fired when the first visible row's canonical ref changes while scrolling
   *  (e.g. "GEN 1:1"). Drives the parallel-bibles sidebar's auto-tracking.
   *  Null when the visible cell carries no ref. */
  onVisibleRefChange?: (ref: string | null) => void
  /** Emits the exact virtualized viewport so translate-as-read can remain
   *  bounded to rows the user can currently see. */
  onVisibleCellIdsChange?: (cellIds: string[]) => void
  /**
   * FRO-317: when true, USFM \f...\f* footnotes render as a distinct panel
   * immediately below each cell row. Editing is safe only for USFM files.
   */
  showFootnotesInline?: boolean
  /** True when a full footnote surface is active, so source chips stay markers only. */
  footnotePanelActive?: boolean
  /** Current footnote display preference. */
  footnoteViewMode?: FootnoteViewMode
  /** When approved target renderings receive the subtle key-term highlight. */
  targetKeyTermHighlightMode?: TargetKeyTermHighlightMode
  /** Emits USFM footnotes from the currently visible virtual rows. */
  onVisibleFootnotesChange?: (entries: VisibleFootnoteEntry[]) => void
  /** Called after a target footnote is created so the parent can reveal footnotes. */
  onFootnoteCreated?: () => void
  /** Optional controls on the right of the chapter navigation row. */
  chapterNavTrailing?: React.ReactNode
  /** The row's left end: History, and References on a joined file
   *  (question 279). Same context-outlet shape as `chapterNavTrailing`. */
  chapterNavLeading?: React.ReactNode
  /**
   * AQU-2310: rename / edit range / remove a milestone from a navigator row,
   * and "New milestone…". Passed unconditionally, like `onSetMilestone`: the
   * table applies the same role and live-link gate the cell menu does, so the
   * navigator and the cell menu cannot disagree about who may divide a file.
   */
  milestoneEditing?: MilestoneNavigatorEditing
  /**
   * AQU-1758: the chapter (milestone key) the table is on, whenever it
   * changes — the one the chapter picker names. A book's timeline shows this
   * chapter. Null when the file has no chapters.
   */
  onActiveChapterChange?: (key: string | null) => void
  /** AQU-1758: a chapter was picked in the chapter picker (not scrolled to).
   *  Returns true when playback goes to that chapter (Sam, Oct 29: picking
   *  one during Play all jumps there and keeps playing), so the table keeps
   *  following the line playing instead of letting go. */
  onChapterPicked?: (key: string) => boolean | void
  /**
   * ProjectWorkspace's parallelBiblesPanelActive: the editor, on a scripture
   * file. Bible data shows only then (AQU-1685).
   */
  bibleOpen?: boolean
  /**
   * Read-only Bible columns beside Source on a scripture file (the
   * translator's chosen versions, else the project defaults). Absent: none.
   */
  parallelBibles?: EditorParallelBiblesConfig
  /** The Back-translation column: absent ⇒ the column is not offered here. */
  backtranslationColumn?: EditorBacktranslationConfig
  /**
   * AQU-1692: saves a maintainer's voice correction. Without it (or below
   * maintainer) the voice details offer no "Correct…".
   */
  onSaveVoiceOverride?: SaveVoiceOverride
  /**
   * AQU-1692: writes the adopted voices as the lines' cast names (and mints
   * the cast). Without it (or below maintainer, `cast.assign`'s floor) the
   * voice details offer no "Adopt voices as cast".
   */
  onAdoptVoicesAsCast?: (assignments: readonly VoiceCastAssignment[]) => void
}

/**
 * AQU-2308 / AQU-2309: may this person name, rename, re-range or remove a run
 * of this file's lines? One answer for the cell menu and the navigator
 * (AQU-2310), and the same one the Media timeline can call later.
 *
 * The project's milestone floor decides the rung. Below it the actions are
 * absent. A live-linked downstream shows them to nobody, whatever the floor
 * says: its divisions are mirrored from upstream. It is NOT gated on
 * `canEditSource` — that flag is forced false by a DCS pin for every role,
 * and a DCS pin protects the source TEXT; which divisions this file is
 * navigated by is still this project's own business.
 */
function maySetMilestonesIn(project: ProjectRecord): boolean {
  return canSetMilestones({
    roleLevel: project.syncRole?.level,
    milestoneFloor: project.milestoneFloor,
    sourceLinkMode: project.sourceLinkMode,
  })
}

/**
 * AQU-2310: the hand-set milestones nested inside one division, for a file
 * whose navigator does not list jump ranges (anything but IDML).
 *
 * The store already lists them as the division's subsections (AQU-2308), but
 * only IDML files ever passed subsections to the navigator, so on a Scripture
 * file "The calming of the storm" was derived and never shown. They travel as
 * `named`, not `subsections`, so the chapter stays a destination of its own.
 */
function namedSubsectionsOf(entry: CellNavigationEntry): Pick<MilestoneNavigationItem, "named"> {
  const named = entry.subsections.filter((subsection) => (
    userMilestoneIdFromKey(subsection.key) !== null
  ))
  if (named.length === 0) return {}
  return {
    named: named.map((subsection) => ({
      key: subsection.key,
      label: subsection.label,
      firstCellId: subsection.firstCellId,
      translated: subsection.translated,
      validated: subsection.validated,
      total: subsection.total,
      textTranslated: subsection.textTranslated,
      audioRecorded: subsection.audioRecorded,
      audioValidated: subsection.audioValidated,
    })),
  }
}

// AQU-2654 (decision 0013): memoized, because the workspace component that
// renders it is one 21k-line component that re-renders for any of its state.
// A prop that is a new object, map, element or closure on every workspace
// render defeats this for the whole table — keep such values stable upstream.
export const EditorTable = React.memo(forwardRef<EditorTableHandle, EditorTableProps>(function EditorTable({
  project, cellStore, fileType, username, activeLane = "", activeLaneId = null, audioOnlyLane = false, laneDelivers = null, lanes, archivedLanes, archivedLaneLabel = null, languagesLoading = false, onLaneChange, scopedLanes, defaultLaneLabel, laneLabels, laneCodes,
  onEditTargetLanguage, onAddLane,
  isCompletionConfigured, isCompletionAvailable,
  completing, examples, errors, previews, exampleOriginFor, onClearCellErrors,
  onCompleteSingle, onPrefetchCompletion, onCompleteBatch, onCompleteParagraph, onAlignStyles, healthMap,
  fastIsoSpansByCellId, fastIsoIssuesByCellId, fastIsoBreakdownByCellId,
  infractions = EMPTY_INFRACTION_MAP, rules = [],
  isBacktranslationConfigured, onBacktranslate, backtranslating, backtranslationErrors,
  backtranslationByCellId,
  linkedTakesByCell,
  heardLinesLoading = false,
  onSaveBacktranslation, onSaveGloss, onSaveCellLabel, getStatisticalBt, btCorpusSignal,
  cellOpenCommentCount,
  onSeekToCue,
  playingCueCellId = null,
  playingCue,
  onPauseCue,
  sourceLineEditing,
  lineNumbersEnabled, cellLabelsEnabled, sourceDirectionMode = "auto", targetDirectionMode = "auto", sourceTextDirection, targetTextDirection,
  isAnonymous, onJumpToCell,
  castGutter = false, ttsSettings, onOpenAudioSetup,
  onAttachMediaFile, onAttachMediaUrl, linkedVideoEmptyState, linkedVideoEmptyPlacement = "text", onOpenMediaView,
  onAttachCaptions, onUseCaptionTrackAsRows, linkedVideoSound, sourceMediaNote,
  orderedBy,
  onProjectChanged, onAddConceptFromSelection, onLinkConceptToEntity, addConceptBlockedReason, canApproveConcept, onSetUpAffixes, onAskAiFromSelection,
  onCellCommitted,
  onValidated,
  repetitionCounts,
  getPendingTargetEventId,
  reservePendingTargetCommit,
  onOptimisticEdit,
  cellLockHolders,
  presenceStore,
  cellsWithRemoteChange,
  onClaimCell, onReleaseCell, onViewCell, onNavigateToCell, onPlaceChange, onTargetPresenceSelection, onAckRemoteChange,
  staleCellIds,
  upstreamStaleCellIds,
  getTokenForFile,
  getAlignmentModel,
  onAlignmentSeedChange,
  showFootnotesInline,
  footnotePanelActive,
  footnoteViewMode = "off",
  targetKeyTermHighlightMode = "never",
  onVisibleRefChange,
  onVisibleCellIdsChange,
  onVisibleFootnotesChange,
  onFootnoteCreated,
  chapterNavTrailing,
  chapterNavLeading,
  milestoneEditing,
  onActiveChapterChange,
  onChapterPicked,
  bibleOpen = false,
  parallelBibles,
  backtranslationColumn,
  onSaveVoiceOverride,
  onAdoptVoicesAsCast,
}, ref) {
  // Rows read the playing line from a store (see editor-playing-cue). A
  // caller without one (tests, the bare table) hands it in as a prop.
  const ownCueStore = useState(createPlayingCueStore)[0]
  const cueStore = playingCue ?? ownCueStore
  useLayoutEffect(() => {
    if (!playingCue) ownCueStore.set(playingCueCellId)
  }, [playingCue, ownCueStore, playingCueCellId])
  const t = useT()
  // Who gets the lane switcher: MAINTAINER+ over every lane (AQU-608), and a
  // lane-limited member over the lanes the read wall left them (`scopedLanes`).
  // One lane is enough (AQU-1601). "Add lane" is maintainer-only.
  const canManageLanes = canSwitchLanes(project.syncRole?.level)
  const switchableLanes = canManageLanes ? lanes : scopedLanes
  // AQU-1784: one label list for the switcher AND the closed pill, computed
  // over the lanes THIS reader can see. Two lanes that resolve to the same
  // string get a suffix here; a member with no lane scope sees only the lane
  // they are in, so a lone lane never collides and never hints at a sibling
  // the read wall hides (AQU-1421).
  const laneOptionList = useMemo(
    () =>
      laneOptionLabels({
        lanes: switchableLanes ?? [activeLane],
        laneLabels,
        laneCodes,
        defaultLaneLabel: defaultLaneLabel || t("editor.column.target"),
        archivedLanes,
      }),
    [switchableLanes, activeLane, laneLabels, laneCodes, defaultLaneLabel, archivedLanes, t],
  )
  const visibleStyleSegments = useVisibleStyleSegments()
  const styleSegmentRegular = t("editor.idml.segmentRegular")
  const styleSegmentBold = t("editor.format.bold")
  const styleSegmentItalic = t("editor.format.italic")
  const styleSegmentBoldItalic = t("editor.idml.segmentBoldItalic")
  const styleSegmentSmallCaps = t("editor.idml.segmentSmallCaps")
  useEffect(() => {
    applyVisibleStyleSegmentChrome(visibleStyleSegments, {
      regular: styleSegmentRegular,
      bold: styleSegmentBold,
      italic: styleSegmentItalic,
      boldItalic: styleSegmentBoldItalic,
      smallCaps: styleSegmentSmallCaps,
    })
  }, [
    visibleStyleSegments,
    styleSegmentRegular,
    styleSegmentBold,
    styleSegmentItalic,
    styleSegmentBoldItalic,
    styleSegmentSmallCaps,
  ])
  useEffect(() => () => {
    applyVisibleStyleSegmentChrome(false, {
      regular: "",
      bold: "",
      italic: "",
      boldItalic: "",
      smallCaps: "",
    })
  }, [])
  // The switcher trigger and the closed pill name the lane the same way.
  // A renamed lane wins; otherwise the tag. The default lane falls back to
  // the project's target language, then to the "set a language" prompt — a
  // base the option list does not share, so the pill keeps its own and
  // borrows only the collision suffix.
  const activeLaneLabel = withLaneLabelSuffix(
    (laneLabels?.[activeLane]
      ?? (activeLane ? activeLane : project.targetLanguage))
    || t("editor.lane.setTargetLanguage"),
    laneOptionList.find((option) => option.value === activeLane)?.suffix ?? null,
  )
  const showLaneSwitcher = Boolean(onLaneChange && switchableLanes && switchableLanes.length >= 1)
  const showAddLane = canManageLanes && !!onAddLane
  // DCS lockdown: while this project is pinned to a Door43 upstream, the
  // repair path treats any hand-edited source cell as damage and overwrites
  // it, so the "Edit source" affordance must stay off. Loading counts as
  // linked (default-locked) — see useDcsUpstreamCursor.
  const { cursor: dcsCursor, loading: dcsCursorLoading } = useDcsUpstreamCursor(
    project.id,
    project.syncRole?.level ?? null,
  )
  const {
    canEdit: roleCanEdit,
    canValidate: roleCanValidate,
    canEditSource,
    sourceReadOnlyReason,
    readOnlyLabel: roleReadOnlyLabel,
  } = useEditorCapabilities(project, {
    hasDcsUpstream: dcsCursorLoading || dcsCursor !== null,
    // AQU-1463: a frozen lane outranks the role ladder — see the prop's note.
    archivedLaneLabel,
  })
  // AQU-1902: no target write or validation until the active lane's row is known.
  const canEdit = roleCanEdit && !languagesLoading
  const canValidate = roleCanValidate && !languagesLoading
  // AQU-1571 / AQU-2003 / AQU-2675: the read-only banner's sentence (the
  // reviewer label that asks the project's text rule, or the admin-code
  // line), shared with the agent pane so the two never disagree.
  // AQU-2675: it is also the reason the rows give (the AI-draft tooltip).
  // While the languages are still loading every line is briefly read-only
  // (AQU-1902) with no role reason, so the rows say that instead of a bare
  // "Read-only".
  const { platformViewOnly, text: readOnlyBannerText } = editorReadOnlyText(
    project,
    { canEdit, canValidate, readOnlyLabel: roleReadOnlyLabel },
    { archivedLaneLabel, username },
    t,
  )
  const rowReadOnlyReason =
    readOnlyBannerText ?? (languagesLoading ? t("workspace.loadingLanguagesBanner") : null)
  // Probe mic permission once (shared across all rows) so the help affordance
  // on CellAudioRecordButton activates when the user has blocked the mic.
  // AQU-1758: in Media, where the recorder opens from the rows and the
  // timeline, and only for someone who may record.
  const { micDenied } = useMicPermission(castGutter && canEdit)
  const parentRef = useRef<HTMLElement | null>(null)
  const listRootRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<LegendListRef | null>(null)
  const [firstVisibleIndex, setFirstVisibleIndex] = useState(0)
  const [viewableIndexes, setViewableIndexes] = useState<number[]>([])
  const [chapterVisibleIndex, setChapterVisibleIndex] = useState<number | null>(null)
  const [chapterNavigationSelection, setChapterNavigationSelection] = useState<{
    fileId: string | null
    label: string
    subsectionKey?: string
  } | null>(null)
  const clearChapterNavigationSelection = useCallback(() => {
    if (getMilestoneSplit()) return
    setChapterNavigationSelection(null)
  }, [])
  const [activeEditorCellId, setActiveEditorCellId] = useState<string | null>(null)
  // AQU-618: state alone cannot distinguish a late async focus restoration
  // from a newer user click because the completion and click may settle in
  // the same React batch. Keep a synchronous identity + version alongside it.
  const activeEditorCellIdRef = useRef<string | null>(null)
  const editorActivationVersionRef = useRef(0)
  // AQU-669: the single, exclusive cell whose action rail is focus-pinned. At
  // most one cell is ever the "focused cell", so the rail pin is derived from
  // `focusedRailCellId === cell.id` rather than each row's own local
  // focus-within flag. When focus moves to another cell the new focus-in
  // overwrites this id, which structurally un-pins the previous row even if its
  // focus-out never fired (across TipTap/ProseMirror surfaces or re-rendered
  // rows) — so stale rails can no longer accumulate. See cell-rail-pin.ts.
  const [focusedRailCellId, setFocusedRailCellId] = useState<string | null>(null)
  const handleRowFocusPin = useCallback((cellId: string) => {
    setFocusedRailCellId((cur) => railFocusOwnerOnFocus(cur, cellId))
  }, [])
  const handleRowFocusRelease = useCallback((cellId: string) => {
    // Only clear when this row is still the recorded owner: a newer focus has
    // already overwritten the id, and an out-of-order focus-out from the row we
    // just left must not wipe it.
    setFocusedRailCellId((cur) => railFocusOwnerOnBlur(cur, cellId))
  }, [])
  // The focus-pinned row IS "where this user is" — publish it as presence so
  // colleagues see the row even before (or without) an editor activation.
  useEffect(() => {
    onViewCell?.(focusedRailCellId)
  }, [focusedRailCellId, onViewCell])
  useEffect(() => {
    const handleDocumentFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (target instanceof Node && listRootRef.current?.contains(target)) return

      // AQU-669: row-level blur is not a sufficient release signal across
      // TipTap surfaces and recycled virtual rows. Whenever browser focus
      // demonstrably enters a surface outside the cell list, release the
      // exclusive rail owner so an abandoned row cannot stay pinned.
      setFocusedRailCellId(null)
    }

    document.addEventListener("focusin", handleDocumentFocusIn)
    return () => document.removeEventListener("focusin", handleDocumentFocusIn)
  }, [])
  // Mirror ref so the imperative handle (getCurrentIndex) reads current
  // values without widening its dependency array — same pattern as
  // displayCellsRef below.
  const viewableIndexesRef = useRef(viewableIndexes)
  useLayoutEffect(() => {
    viewableIndexesRef.current = viewableIndexes
  }, [viewableIndexes])
  // Last cell whose editor was activated (jump target or clicked-into cell).
  // Deliberately NOT cleared on blur/deactivate: clicking the "Next
  // unfinished" menu item blurs the editor before the click lands, and the
  // user's position shouldn't evaporate at that instant. getCurrentIndex
  // ignores it once the cell is off screen or no longer rendered.
  const lastActiveEditorCellIdRef = useRef<string | null>(null)
  const [hoveredFootnote, setHoveredFootnote] = useState<{ cellId: string; index: number } | null>(null)
  const isDragging = useRef(false)
  const dragCells = useRef<Set<string>>(new Set())
  const fileCellIds = useCellIds(cellStore, orderedBy)
  const cellStoreVersion = useCellStoreVersion(cellStore)
  const audioFileId = readAtVersion(cellStoreVersion, () => cellStore.getFileId())
  useRepairInvalidIdmlTargets({
    enabled: !isAnonymous && !audioOnlyLane && canEdit
      && canPerform("source.cell.metadata.patch", project.syncRole?.level ?? 0),
    projectId: project.id,
    fileId: audioFileId ?? "",
    author: username,
    targetLang: activeLane,
    laneId: activeLaneId,
    store: cellStore,
    version: cellStoreVersion,
    getPendingTargetEventId,
  })
  // AQU-1687, AQU-1689: Bible data. Voices (chips, rails), Who's Who (mention
  // tints, the Context tab) and the cell filter ("Show every line by …",
  // "Show cells that mention …"). Nothing unless the project's enrichments
  // are on, the Bible data experiment is on and a Bible is open (AQU-1685).
  // Mention jumps scroll through `bibleJumpRef`, set once the scrolling
  // machinery below exists.
  const bibleJumpRef = useRef<(cellId: string) => void>(() => {})
  const jumpToBibleCell = useCallback((cellId: string) => bibleJumpRef.current(cellId), [])
  const bibleData = useBibleData({
    project,
    bibleOpen,
    cellStore,
    cellIds: fileCellIds,
    version: cellStoreVersion,
    fileId: audioFileId,
    jumpToCell: jumpToBibleCell,
    getTokenForFile,
    // AQU-1692: maintainer (600) is both the settings floor and `cast.assign`'s.
    canCorrectVoices: Boolean(onSaveVoiceOverride) && (project.syncRole?.level ?? 0) >= ROLE.MAINTAINER,
    canAdoptVoiceCast: Boolean(onAdoptVoicesAsCast) && (project.syncRole?.level ?? 0) >= ROLE.MAINTAINER,
  })
  // AQU-1693: "Add to terminology" in the Voices and Who's Who popovers.
  // Suggesting a draft needs only what adding a term from a selection needs;
  // linking an existing entry is a term.update, gated at the termbase floor.
  const bibleTermAdd = onAddConceptFromSelection && !addConceptBlockedReason ? onAddConceptFromSelection : null
  const bibleTermLink = onLinkConceptToEntity && canApproveConcept ? onLinkConceptToEntity : null
  const bibleTermActions = useMemo<EntityTermActions | null>(
    () =>
      bibleTermAdd || bibleTermLink
        ? {
            concepts: project.terminology ?? [],
            termMatching: project.termMatching,
            sourceLanguage: acaiLanguageFor(project.sourceLanguage),
            add: bibleTermAdd ? (draft) => void bibleTermAdd(draft) : null,
            link: bibleTermLink ? (request) => void bibleTermLink(request) : null,
          }
        : null,
    [bibleTermAdd, bibleTermLink, project.terminology, project.termMatching, project.sourceLanguage],
  )
  const { filterHides: voiceFilterHides, clearFilter: clearVoiceFilter } = bibleData
  const voiceFilterActive = bibleData.filteredCellIds !== null
  const splitByMilestone = useMilestoneSplit()
  const pendingJumpCellIdRef = useRef<string | null>(null)
  /** How the pending jump treats playback-follow: a chapter pick playback
   *  goes to keeps following (AQU-1758); every other jump lets go. */
  const pendingJumpFollowRef = useRef<"engage" | "release">("release")
  const milestoneNavigation = useMemo(() =>
    readAtVersion(cellStoreVersion, () => cellStore.getNavigationIndex(fileCellIds)),
  [cellStore, cellStoreVersion, fileCellIds])
  const milestoneKeyByCellId = useMemo(() => {
    const map = new Map<string, string>()
    for (const entry of milestoneNavigation) {
      for (const cellId of entry.cellIds) map.set(cellId, entry.key)
    }
    return map
  }, [milestoneNavigation])
  const idmlMilestoneNavigation = useMemo(() =>
    fileType === "idml" || readAtVersion(cellStoreVersion, () => milestoneNavigation.some((entry) => {
      const view = cellStore.getCellView(entry.firstCellId)
      return Boolean(view && resolveIdmlEditorConfiguration(view.metadata, view.originalHtml))
    })),
  [cellStore, cellStoreVersion, fileType, milestoneNavigation])
  const subsectionKeyByCellId = useMemo(() => {
    const map = new Map<string, string>()
    if (!idmlMilestoneNavigation) return map
    for (const entry of milestoneNavigation) {
      for (const subsection of entry.subsections) {
        for (const cellId of subsection.cellIds) map.set(cellId, subsection.key)
      }
    }
    return map
  }, [idmlMilestoneNavigation, milestoneNavigation])
  const displayCellIds = useMemo(() => {
    // AQU-1687: "Show every line by …" lists the speaker's lines across the
    // whole file, so it outranks the milestone page (as does AQU-1689's
    // "Show cells that mention …").
    if (bibleData.filteredCellIds) return bibleData.filteredCellIds
    if (!splitByMilestone) return fileCellIds
    const selected = chapterNavigationSelection?.fileId === audioFileId
      ? chapterNavigationSelection
      : null
    const key = selected?.label && milestoneNavigation.some((entry) => entry.key === selected.label)
      ? selected.label
      : milestoneNavigation[0]?.key
    if (!key) return fileCellIds
    // The 50-cell ranges are picker jump targets, not extra pages: a 74-cell
    // section stays one page when this toggle is on.
    return cellIdsForMilestonePage(milestoneNavigation, key) ?? fileCellIds
  }, [
    audioFileId,
    bibleData.filteredCellIds,
    chapterNavigationSelection,
    fileCellIds,
    milestoneNavigation,
    splitByMilestone,
  ])
  const displayCellIdsRef = useRef<readonly string[]>(displayCellIds)
  const fileCellIdsRef = useRef<readonly string[]>(fileCellIds)
  const selectionDragRef = useRef<{
    pointerId: number
    anchorIndex: number
    lastIndex: number
    startX: number
    startY: number
    didDrag: boolean
    clickAction: "clear-single" | null
    /** Ids already stored when Command/Ctrl started this drag. Null replaces. */
    keepIds: ReadonlySet<string> | null
  } | null>(null)
  const selectionDragAbortRef = useRef<AbortController | null>(null)
  const selectionAutoScrollFrameRef = useRef<number | null>(null)
  const chapterScrollFrameRef = useRef<number | null>(null)
  const selectionPointerYRef = useRef<number | null>(null)
  const previousBodyUserSelectRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    displayCellIdsRef.current = displayCellIds
  }, [displayCellIds])
  useLayoutEffect(() => {
    fileCellIdsRef.current = fileCellIds
  }, [fileCellIds])

  // 2026-08-07 (wire c): follow-driver plumbing. The driver itself mounts
  // only while the timeline is stacked above (media-sync active).
  const mediaSyncActive = useMediaSyncActive()
  const followProgrammaticStampRef = useRef(0)
  const followUserScrollListenerRef = useRef<((opts?: { force?: boolean }) => void) | null>(null)
  const followIsCellDisplayed = useCallback(
    (cellId: string) => displayCellIdsRef.current.includes(cellId),
    [],
  )
  // 2026-08-08: explicit follow intents. A chip/row click is "watch this" —
  // it ENGAGES following even if the user had scrolled away; inspection jumps
  // (search, presence, the segment navigator) RELEASE it deliberately instead
  // of depending on racy stamp timing. Commands ride table state (rare, one
  // per user gesture) into the driver.
  const [followCommand, setFollowCommand] = useState<{ seq: number; intent: "engage" | "release" } | null>(null)
  const followCommandSeqRef = useRef(0)
  const issueFollowCommand = useCallback((intent: "engage" | "release") => {
    followCommandSeqRef.current += 1
    setFollowCommand({ seq: followCommandSeqRef.current, intent })
  }, [])
  /** >0 while a code-driven scroll (possibly a native SMOOTH animation that
   *  emits events for hundreds of ms) is in flight — handleListScroll
   *  re-stamps the truce for every event that arrives inside the window. */
  const programmaticInFlightRef = useRef(0)
  /** The reader moved the text themselves (wheel, keys, or the scrollbar).
   *  A click on a row is not this: that row is remembered on its own, and the
   *  list's own layout scroll must not overwrite it with row 0. */
  const userScrolledRef = useRef(false)
  const onPlaceChangeRef = useRef(onPlaceChange)
  useLayoutEffect(() => {
    onPlaceChangeRef.current = onPlaceChange
  }, [onPlaceChange])
  /** EVERY code-driven list scroll goes through here. Stamping only inside
   *  one caller left the rest (navigator picks, focus scrolls, jumps) reading
   *  as user scrolls — which silently killed following (2026-08-08 forensics). */
  const programmaticListScroll = useCallback(
    (index: number, opts: { viewPosition: number; animated: boolean; follow?: "engage" | "release" }) => {
      followProgrammaticStampRef.current = performance.now()
      if (opts.follow) issueFollowCommand(opts.follow)
      programmaticInFlightRef.current += 1
      const done = listRef.current?.scrollToIndex({
        index,
        viewPosition: opts.viewPosition,
        animated: opts.animated,
      })
      // The promise resolves on scrollend (80ms-idle fallback where scrollend
      // is missing); +150ms grace absorbs LegendList's settling corrections
      // under recycled, estimated-height rows.
      void Promise.resolve(done)
        .catch(() => {})
        .then(() => {
          window.setTimeout(() => {
            programmaticInFlightRef.current = Math.max(0, programmaticInFlightRef.current - 1)
          }, 150)
        })
    },
    [issueFollowCommand],
  )
  // 2026-08-08 hover quarantine: Chromium re-evaluates :hover AND re-fires
  // mouseenter after every programmatic scroll, so during playback-follow the
  // row shade and action rail "drift" onto whatever slides under a PARKED
  // cursor. Each follow step arms a lock attribute on the list root; the row
  // styles and mouseenter handler stand down under it. Any GENUINE pointer
  // gesture — movement with an actual coordinate delta, a wheel tick, a press
  // — lifts it instantly (the browser's synthetic re-fires keep identical
  // coordinates, so they never unlock). Attribute-only: no React state, no
  // row re-renders, hover feels native the moment the mouse is really used.
  const setFollowHoverLock = useCallback((locked: boolean) => {
    const el = listRootRef.current
    if (!el) return
    if (locked) el.setAttribute("data-follow-hover-lock", "")
    else el.removeAttribute("data-follow-hover-lock")
  }, [])
  // Re-runs when the list root first renders (it is conditional on having
  // rows) — binding once on mount left the listeners unattached for the whole
  // session when the table mounted empty, making the lock un-liftable.
  const hasListRows = displayCellIds.length > 0
  useEffect(() => {
    const el = listRootRef.current
    if (!el) return
    let last: { x: number; y: number } | null = null
    const onMove = (e: PointerEvent) => {
      const moved = last != null && Math.abs(e.clientX - last.x) + Math.abs(e.clientY - last.y) > 1
      last = { x: e.clientX, y: e.clientY }
      if (moved) setFollowHoverLock(false)
    }
    const unlock = () => setFollowHoverLock(false)
    const onWheel = () => {
      setFollowHoverLock(false)
      // Wheel is the one gesture the scroll-event truce can't attribute while
      // our own glide is streaming events — force the disengage directly.
      followUserScrollListenerRef.current?.({ force: true })
    }
    el.addEventListener("pointermove", onMove, { capture: true, passive: true })
    el.addEventListener("wheel", onWheel, { capture: true, passive: true })
    el.addEventListener("pointerdown", unlock, { capture: true, passive: true })
    return () => {
      el.removeEventListener("pointermove", onMove, { capture: true } as EventListenerOptions)
      el.removeEventListener("wheel", onWheel, { capture: true } as EventListenerOptions)
      el.removeEventListener("pointerdown", unlock, { capture: true } as EventListenerOptions)
    }
  }, [setFollowHoverLock, hasListRows])
  const handleFollowRest = useCallback(() => setFollowHoverLock(false), [setFollowHoverLock])
  const revealCellPage = useCallback((cellId: string): boolean => {
    if (displayCellIdsRef.current.includes(cellId)) return true
    // AQU-1687: a jump (search hit, comment, finding) to a line that "Show
    // every line by …" hides drops the filter; the pending-jump effect below
    // lands on the cell once it is listed again.
    const hiddenByVoiceFilter = voiceFilterHides(cellId)
    if (hiddenByVoiceFilter) {
      clearVoiceFilter()
      pendingJumpCellIdRef.current = cellId
    }
    if (!splitByMilestone) return hiddenByVoiceFilter
    const key = milestoneKeyByCellId.get(cellId)
    if (!key) return false
    const subsectionKey = idmlMilestoneNavigation
      ? subsectionKeyByCellId.get(cellId)
      : undefined
    setChapterNavigationSelection({
      fileId: audioFileId,
      label: key,
      ...(subsectionKey ? { subsectionKey } : {}),
    })
    pendingJumpCellIdRef.current = cellId
    return true
  }, [
    audioFileId,
    clearVoiceFilter,
    idmlMilestoneNavigation,
    milestoneKeyByCellId,
    splitByMilestone,
    subsectionKeyByCellId,
    voiceFilterHides,
  ])
  const followScrollToCell = useCallback((cellId: string) => {
    const index = displayCellIdsRef.current.indexOf(cellId)
    if (index < 0) {
      if (revealCellPage(cellId)) setFollowHoverLock(true)
      return
    }
    setFollowHoverLock(true)
    // A range picked in the segment navigator must not stay latched while
    // playback walks past it — the trigger quietly tracks the sounding cell
    // (Sam 2026-08-07). AQU-1758: by latching the SOUNDING line's chapter here,
    // at every line, rather than dropping the latch and reading the top row:
    // the running row rides 0.35 down, so when Play all crossed into the next
    // chapter the old chapter's last rows were still above it, and the trigger
    // kept the old chapter for a while. Now it switches the moment the new
    // chapter's first line starts. A scroll by hand drops the latch, and the
    // trigger names the chapter on screen again.
    const key = milestoneKeyByCellId.get(cellId)
    if (key) {
      const subsectionKey = idmlMilestoneNavigation ? subsectionKeyByCellId.get(cellId) : undefined
      setChapterNavigationSelection((current) =>
        current?.fileId === audioFileId && current.label === key && current.subsectionKey === subsectionKey
          ? current
          : { fileId: audioFileId, label: key, ...(subsectionKey ? { subsectionKey } : {}) })
    } else {
      clearChapterNavigationSelection()
    }
    // 0.35: the running row rides high enough to leave reading room below.
    // Animated (Sam 2026-08-08): the follow glides instead of teleporting.
    programmaticListScroll(index, { viewPosition: 0.35, animated: true })
  }, [
    audioFileId,
    clearChapterNavigationSelection,
    idmlMilestoneNavigation,
    milestoneKeyByCellId,
    programmaticListScroll,
    revealCellPage,
    setFollowHoverLock,
    subsectionKeyByCellId,
  ])

  // Durable cell audio (AD-2 cell.audio.* grammar). Per-file read; overlay each
  // visible row's attachments + selected clips at render time, rather than
  // cloning the entire active file into audio-enriched CellData objects.
  // AQU-1591: and in THIS lane. A take belongs to the language it performs, so
  // the rows show the active lane's dubs plus the shared programme audio — not
  // whatever every other language has recorded on the same lines.
  const { byCellId: audioByCellId, hasLoaded: audioLoaded } =
    useFileAudioAttachments(project.id, audioFileId, activeLane)
  // Until the file's recordings have been read — and in a dubbing file, its
  // heard lines' too — an empty answer means "not read yet", and each row's
  // audio check shows a placeholder instead of claiming there is no audio.
  const audioChecking = !audioLoaded || heardLinesLoading
  // AQU-1495: the audio column is drawn only on a file that has audio (Sam,
  // 2026-10-01) — the selection bar's rule, from the same helper. A read
  // that has not come back says nothing either way: the map may still be the
  // previous file's. While anything is unread the placeholder holds the slot
  // only where audio is expected — a dubbing file, whose heard lines are still
  // arriving, or a file last seen with audio — so a text-only file never
  // pulses on every line.
  const audioMemoryKey = audioFileId ? `${project.id}/${audioFileId}` : null
  const hasAudio = fileHasAudio(audioLoaded ? audioByCellId : null, heardLinesLoading ? null : linkedTakesByCell)
  const fileAudioColumn = audioColumnFor({
    hasAudio,
    checking: audioChecking,
    expectAudio: heardLinesLoading || (audioMemoryKey !== null && fileLastSeenWithAudio(audioMemoryKey)),
  })
  // A language that delivers audio, alone (media redesign slice 2) or beside
  // text (Sam, 2026-12-29), owes a recording on every line, so its audio check
  // is drawn from the first line, recorded or not, and follows a change of
  // Delivers at once. Only a text language waits for a first recording.
  const owesAudio = audioOnlyLane || laneCountsAudio(laneDelivers)
  const audioColumn = owesAudio && fileAudioColumn === "off" ? "on" : fileAudioColumn
  useEffect(() => {
    if (audioMemoryKey && !audioChecking) rememberFileAudio(audioMemoryKey, hasAudio)
  }, [audioMemoryKey, audioChecking, hasAudio])

  // Timeline-segment-model (Scope A): the rendered row list. For a `'time'`-
  // ordered file the Text/Audio toggle is a medium-LAYER switch — Text layer
  // shows text segments, Audio (Media) layer shows media segments — and rows
  // sort by timing. For every other file this is byte-identical to today
  // (no filter, no reorder), so existing projects are untouched.
  //
  // NOTE: only the virtual row list is filtered here. Index-based voice paths
  // Combined-voice range lookup resolves through the active store at call time
  // so the editor does not keep a second full CellData[] just for audio.
  const isTimeOrdered = orderedBy === "time"

  useEffect(() => {
    if (!activeEditorCellId) return
    if (displayCellIds.includes(activeEditorCellId)) return
    if (activeEditorCellIdRef.current === activeEditorCellId) {
      activeEditorCellIdRef.current = null
    }
    setActiveEditorCellId(null)
  }, [activeEditorCellId, displayCellIds])

  // AQU-617: once focus settles on an empty cell, start its draft retrieval.
  // The dwell keeps arrowing through rows from firing a search per row.
  useEffect(() => {
    if (!activeEditorCellId || !onPrefetchCompletion || !isCompletionAvailable) return
    const timer = setTimeout(() => {
      const cell = cellStore.getCellView(activeEditorCellId)
      if (cell && !cell.translated.trim()) onPrefetchCompletion(cell)
    }, COMPLETION_PREFETCH_DWELL_MS)
    return () => clearTimeout(timer)
  }, [activeEditorCellId, cellStore, onPrefetchCompletion, isCompletionAvailable])

  // AQU-669: drop the focus pin if its cell scrolls out of the list / lane —
  // a pin can't belong to a row that no longer renders.
  useEffect(() => {
    if (!focusedRailCellId) return
    if (displayCellIds.includes(focusedRailCellId)) return
    setFocusedRailCellId(null)
  }, [focusedRailCellId, displayCellIds])

  const handleActivateEditor = useCallback<ActivateEditor>((cellId, options) => {
    if (
      options?.ifActivationVersion !== undefined
      && options.ifActivationVersion !== editorActivationVersionRef.current
    ) {
      return
    }
    if (options?.ifActivationVersion !== undefined) {
      const focusedRow = document.activeElement instanceof Element
        ? document.activeElement.closest<HTMLElement>("[data-cell-id]")
        : null
      if (focusedRow?.dataset.cellId && focusedRow.dataset.cellId !== cellId) {
        return
      }
    }
    if (activeEditorCellIdRef.current !== cellId) {
      editorActivationVersionRef.current += 1
    }
    activeEditorCellIdRef.current = cellId
    setActiveEditorCellId(cellId)
    lastActiveEditorCellIdRef.current = cellId
  }, [])

  const getEditorActivationVersion = useCallback(
    () => editorActivationVersionRef.current,
    [],
  )

  const handleDeactivateEditor = useCallback((cellId: string) => {
    if (activeEditorCellIdRef.current === cellId) {
      activeEditorCellIdRef.current = null
    }
    setActiveEditorCellId((current) => current === cellId ? null : current)
  }, [])

  const ruleMap = useMemo(() => new Map(rules.map((r) => [r.id, r])), [rules])

  // Cell-level quality estimates are noisy. Present a symmetric local trend
  // instead of a progress ring, while keeping the three evidence stages
  // separate so validated 100s never inflate nearby automatic estimates.
  //
  // Derive only scopes requested by rendered rows. Neighboring scopes are
  // included in full so seam blending exactly matches whole-file smoothing.
  // A new store gets a fresh cache; each version gets fresh readers while
  // unchanged points retain identity for row memoization.
  const ribbonInputCache = useMemo(() => createScopedRibbonCache(), [cellStore])
  const ribbonIndexById = useMemo(() => new Map(displayCellIds.map((id, index) => [id, index])), [displayCellIds])
  const healthCalculationsEnabled = useHealthCalculationsEnabled()
  // AQU-1191: the list's off-screen overscan is one of the two render costs
  // this mode dials back (the rows' presence overlay is the other — see
  // EditorRow, which reads the same store rather than taking a prop, so the
  // flag stays off MemoizedRow's compare surface).
  const lowMemoryActive = useLowMemoryActive()
  const healthRibbonByCellId = useMemo(() =>
    !healthCalculationsEnabled ? EMPTY_RIBBON :
    readAtVersion(cellStoreVersion, () => ribbonInputCache.read<CellData>(displayCellIds, ribbonIndexById, {
      getCellVersion: cellStore.getCellVersion,
      getCell: (id) => cellStore.getCellView(id),
      sourceText: effectiveSourceText,
      health: (id) => healthMap.get(id),
      examples: (id) => examples.get(id) ?? EMPTY_EXAMPLES,
    })),
  [cellStore, cellStoreVersion, displayCellIds, examples, healthCalculationsEnabled, healthMap, ribbonInputCache, ribbonIndexById])

  // AQU-2655: rows follow their own ribbon point. The reader above is new on
  // every store version, so it is handed over after the render that made it,
  // in the same layout pass in which LegendList hands its containers a new
  // `extraData`. A row whose point and whose other props both changed then
  // draws once, and a row whose point is the same does not draw at all.
  // It starts empty rather than from the first reader: LegendList assigns
  // items to its containers in a layout effect of its own, which runs before
  // this one, so no row draws before the first hand-over.
  const ribbonPoints = useMemo(() => createRibbonPointStore(EMPTY_RIBBON), [])
  useLayoutEffect(() => {
    ribbonPoints.set(healthRibbonByCellId)
  }, [ribbonPoints, healthRibbonByCellId])

  // FRO-251: per-file, per-side font size. Persisted in localStorage keyed by
  // fileId; adjusted from the View settings (eye) menu in the header.
  const editorFileId = audioFileId
  const { source: sourceFontSize, target: targetFontSize } = useFileFontSizes(editorFileId)

  const setListScrollElement = useCallback((node: unknown) => {
    parentRef.current = node instanceof HTMLElement ? node : null
  }, [])
  const getListQueryRoot = useCallback(() => parentRef.current ?? listRootRef.current, [])
  // AQU-2678: LegendList's react build hands refScrollView a control object,
  // not the node, so parentRef stays empty; its handle names the real scroller.
  const getListScrollElement = useCallback(() => listRef.current?.getScrollableNode() ?? null, [])

  /** Every rendered row's display index and vertical bounds, live from the
   *  DOM — the chapter heading reads it on scroll and AQU-2153's lens switch
   *  reads it once, at the moment the view is torn down. */
  const measureRowBounds = useCallback((): ChapterRowBounds[] => {
    const root = getListQueryRoot()
    if (!root) return []
    return Array.from(root.querySelectorAll<HTMLElement>("[data-cell-id][data-index]"))
      .map((row) => {
        const index = Number(row.dataset.index)
        if (!Number.isInteger(index)) return null
        const rect = row.getBoundingClientRect()
        return { index, top: rect.top, bottom: rect.bottom }
      })
      .filter((row): row is ChapterRowBounds => row !== null)
  }, [getListQueryRoot])

  const updateChapterVisibleIndex = useCallback(() => {
    const viewport = listRootRef.current
    if (!viewport) return

    const nextIndex = firstActuallyVisibleIndex(
      measureRowBounds(),
      viewport.getBoundingClientRect().top,
      firstVisibleIndex,
    )
    setChapterVisibleIndex((current) => current === nextIndex ? current : nextIndex)
  }, [firstVisibleIndex, measureRowBounds])

  const handleListScroll = useCallback(() => {
    // A native smooth animation emits scroll events far past any single
    // stamp — while one of OUR scrolls is in flight, every event renews the
    // stamp so the truce can't misread the animation as the user leaving.
    if (programmaticInFlightRef.current > 0) {
      followProgrammaticStampRef.current = performance.now()
    }
    // Wire c: every scroll event reaches the follow driver's truce check
    // (it distinguishes its own programmatic scrolls by the stamp).
    followUserScrollListenerRef.current?.()
    if (chapterScrollFrameRef.current !== null) return
    chapterScrollFrameRef.current = requestAnimationFrame(() => {
      // Legend List applies its row transforms after the scroll callback.
      // Read geometry on the following frame so positions are settled.
      chapterScrollFrameRef.current = requestAnimationFrame(() => {
        chapterScrollFrameRef.current = null
        updateChapterVisibleIndex()
        if (!userScrolledRef.current) return
        const report = onPlaceChangeRef.current
        const viewport = listRootRef.current
        if (!report || !viewport) return
        const index = firstActuallyVisibleIndex(
          measureRowBounds(),
          viewport.getBoundingClientRect().top,
          -1,
        )
        const cellId = index < 0 ? null : displayCellIdsRef.current[index] ?? null
        if (cellId) report(cellId)
      })
    })
  }, [updateChapterVisibleIndex, measureRowBounds])

  useEffect(() => () => {
    if (chapterScrollFrameRef.current !== null) {
      cancelAnimationFrame(chapterScrollFrameRef.current)
    }
  }, [])

  useEffect(() => {
    setFirstVisibleIndex((current) => clampIndex(current, displayCellIds.length))
    setChapterVisibleIndex((current) => current === null
      ? null
      : clampIndex(current, displayCellIds.length))
    setViewableIndexes((current) => {
      const next = current.filter((index) => index >= 0 && index < displayCellIds.length)
      return next.length === current.length ? current : next
    })
  }, [displayCellIds.length])

  const clampCellIndex = useCallback((index: number) => {
    const last = displayCellIdsRef.current.length - 1
    if (last < 0) return -1
    return Math.max(0, Math.min(last, index))
  }, [])

  // Move keyboard focus into the target editor at `index`, placing the caret
  // at the end. Legend List may recycle/mount the destination row a frame or
  // two after scrollToIndex, so retry briefly until the DOM node exists.
  const focusCellEditorByIndex = useCallback((index: number) => {
    const list = displayCellIdsRef.current
    if (index < 0 || index >= list.length) return
    const targetId = list[index]
    clearChapterNavigationSelection()
    handleActivateEditor(targetId)
    // Navigating to EDIT a cell releases follow — playback must not yank the
    // row out from under the caret (pre-round behavior, now explicit).
    programmaticListScroll(index, { viewPosition: 0.5, animated: false, follow: "release" })

    let attempts = 0
    const focusWhenMounted = () => {
      const root = getListQueryRoot()
      if (!root) return
      const pm = root.querySelector<HTMLElement>(
        `[data-cell-id="${CSS.escape(targetId)}"] .ProseMirror`,
      )
      if (!pm) {
        if (attempts < 8) {
          attempts += 1
          requestAnimationFrame(focusWhenMounted)
        }
        return
      }
      pm.focus()
      // Ordinary rich-text cells: put the native caret at the end so Tab/↑/↓
      // land where the user expects to keep typing. IDML cells must NOT use
      // selectNodeContents/collapse — empty protected slots render a browser
      // trailing <br>, so "end" paints on a phantom second line and desyncs
      // ProseMirror's selection (typed characters then insert in reverse).
      // TranslatedEditor.onFocus places the caret inside the first editable slot.
      if (pm.querySelector("[data-idml-version]")) return
      const sel = window.getSelection()
      if (sel) {
        const range = document.createRange()
        range.selectNodeContents(pm)
        range.collapse(false) // collapse to end
        sel.removeAllRanges()
        sel.addRange(range)
      }
    }
    focusWhenMounted()
  }, [clearChapterNavigationSelection, getListQueryRoot, handleActivateEditor, programmaticListScroll])

  // AQU-646 round 3: shared flash body — scroll-by-id and the legacy flashCell
  // both go through here.
  //
  // AQU-1493: through `startRowFlash`, which waits until the row is actually
  // on screen and paints the pulse as an attribute React does not own. The old
  // body added a CLASS one frame after the scroll, so a row whose className
  // React rewrote a moment later (the row strip arriving with the line-editing
  // permission) lost its pulse after ~30ms, and a row far down the file pulsed
  // off screen while the list was still settling. See lib/editor/row-flash.ts.
  // One pulse at a time: a new one takes the last one off its row.
  //
  // Deliberately NOT cancelled on unmount. A pulse ends by itself (a bounded
  // wait, then 1.8s), and an unmount cleanup is exactly what StrictMode
  // replays on a freshly mounted table — right after the workspace's
  // deep-link effect has asked for the pulse, so every link that opened the
  // editor lost its pulse in dev.
  const rowFlashCancelRef = useRef<(() => void) | null>(null)
  const flashCellDom = useCallback((cellId: string, targetOnly = false) => {
    rowFlashCancelRef.current?.()
    rowFlashCancelRef.current = startRowFlash(getListQueryRoot, cellId, undefined, targetOnly)
  }, [getListQueryRoot])

  // AQU-646 round 8: two short beats on a set of rows, with NO selection — the
  // gap-click's "look here" for the lines on either side of a silence. Removing
  // the class first is what lets a second click on the same pair re-fire it;
  // re-adding a class the node already carries restarts nothing.
  const pulseCellsDom = useCallback((cellIds: readonly string[]) => {
    if (cellIds.length === 0) return
    requestAnimationFrame(() => {
      const root = getListQueryRoot()
      if (!root) return
      for (const cellId of cellIds) {
        const el = root.querySelector<HTMLElement>(`[data-cell-id="${CSS.escape(cellId)}"]`)
        if (!el) continue
        el.classList.remove("codex-gap-pulse")
        // Force a reflow so the removal is committed before the re-add.
        void el.offsetWidth
        el.classList.add("codex-gap-pulse")
        window.setTimeout(() => el.classList.remove("codex-gap-pulse"), 600)
      }
    })
  }, [getListQueryRoot])

  // AQU-1245: the index-based `scrollToCellIndex` entry is GONE. It indexed the
  // rows the table is RENDERING, so with "Split into milestones" on — where
  // that is only the current milestone's rows — every caller handing it an
  // index counted over the whole file was wrong: out of range was silently
  // dropped, in range landed on an unrelated row of the page already showing,
  // and neither turned the page. AQU-1244 and AQU-1245 converted the last four
  // callers to `scrollToCellId`; removing the entry is what stops a fifth from
  // reintroducing the bug.
  const scrollToDisplayCell = useCallback((
    cellId: string,
    opts?: { flash?: boolean | "target"; follow?: "engage" | "release"; align?: "center" | "top" },
  ): boolean => {
    // AQU-646 round 3: id-based scroll in DISPLAY space. The older
    // index-based path resolved indexes via cellStore.findIndexByCellId —
    // STORE order — but the list renders displayCellIds, which time-ordered
    // files re-sort by timing, so those jumps could land on the wrong row.
    const index = displayCellIdsRef.current.indexOf(cellId)
    if (index < 0) {
      const revealing = revealCellPage(cellId)
      if (revealing && opts?.flash) flashCellDom(cellId, opts.flash === "target")
      return revealing
    }
    clearChapterNavigationSelection()
    // Default "release": a jump the user is INSPECTING (search, presence,
    // findings) must not have playback yank the table back a beat later.
    // Wire a (chip clicks) passes "engage" — that jump means "watch this".
    // AQU-2153: a view-switch resume asks for "top" — it is putting back the
    // row that was at the top of the viewport, so centring it would land the
    // reader half a screen above where they left off.
    programmaticListScroll(index, {
      viewPosition: opts?.align === "top" ? 0 : 0.5,
      animated: false,
      follow: opts?.follow ?? "release",
    })
    if (opts?.flash) flashCellDom(cellId, opts.flash === "target")
    return true
  }, [clearChapterNavigationSelection, flashCellDom, programmaticListScroll, revealCellPage])

  // AQU-2021: which cell has its detail view open as a pop-up modal (Joel
  // could only reach that view through the small chevron on the hover rail).
  // The state is the TABLE's, not the row's, for two reasons: only one cell's
  // details may be open at a time, and previous/next has to walk
  // `displayCellIds` — which the row cannot see.
  const [detailCellId, setDetailCellId] = useState<string | null>(null)
  const detailCellIdRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    detailCellIdRef.current = detailCellId
  }, [detailCellId])

  const openCellDetail = useCallback((cellId: string) => {
    setDetailCellId(cellId)
  }, [])

  const closeCellDetail = useCallback(() => {
    setDetailCellId(null)
  }, [])

  /**
   * Step the open modal to the cell before or after it, in DISPLAY order.
   *
   * The scroll is not cosmetic: the list is virtualized (LegendList recycles
   * rows), the dialog is rendered by the row whose cell is open, and the modal
   * covers the table — so without bringing the new row into the window, a few
   * steps would walk out of it and the dialog would unmount mid-read.
   */
  const stepCellDetail = useCallback((delta: 1 | -1) => {
    const current = detailCellIdRef.current
    if (!current) return
    const list = displayCellIdsRef.current
    const index = list.indexOf(current)
    if (index < 0) return
    const next = list[index + delta]
    if (!next) return
    setDetailCellId(next)
    scrollToDisplayCell(next)
  }, [scrollToDisplayCell])

  // A cell that leaves the displayed list (filter, chapter page, file switch)
  // takes its modal with it — the same guard `activeEditorCellId` and
  // `focusedRailCellId` carry above.
  useEffect(() => {
    if (!detailCellId) return
    if (displayCellIds.includes(detailCellId)) return
    setDetailCellId(null)
  }, [detailCellId, displayCellIds])

  /**
   * AQU-1636: a row whose audio has just started asks to be brought into
   * view. The row cannot do this itself: the list is virtualized with
   * recycled, estimated-height rows, so a DOM `scrollIntoView` on the row
   * walks every scrollable ancestor into a coordinate space the list is
   * still correcting, and — not being stamped — reads back as a user scroll,
   * which silently releases playback-follow. It goes through
   * `programmaticListScroll` like every other code-driven list scroll.
   *
   * No follow intent is issued either way: starting a clip is neither the
   * user asking to watch the queue nor navigating away from it, so whatever
   * follow state they were in survives.
   */
  const revealRowForPlayback = useCallback((cellId: string) => {
    const index = displayCellIdsRef.current.indexOf(cellId)
    if (index < 0) return
    const viewport = listRootRef.current
    const root = getListQueryRoot()
    // Measured against the LIST's viewport, not the window: a row can sit
    // under the sticky header while the window still "shows" it, and an
    // expanded row can be taller than the viewport it already fills.
    if (viewport && root) {
      const row = root.querySelector<HTMLElement>(
        `[data-cell-id="${CSS.escape(cellId)}"][data-index]`,
      )
      if (row && !rowNeedsReveal(row.getBoundingClientRect(), viewport.getBoundingClientRect())) {
        return
      }
    }
    programmaticListScroll(index, { viewPosition: 0.5, animated: true })
  }, [getListQueryRoot, programmaticListScroll])

  // AQU-1689: a Who's Who mention jump (previous/next mention, the panel's
  // first mention) scrolls and flashes like a search hit.
  useEffect(() => {
    bibleJumpRef.current = (cellId) => {
      scrollToDisplayCell(cellId, { flash: true })
    }
  }, [scrollToDisplayCell])

  // Smart Extensions apiRev 8: connect native EditorTable to ToolsMountContext's
  // external store (zero ProjectWorkspace state) so side panels follow the active
  // cell and extensions can reveal/focus cells in the real editor.
  const toolsMountCtx = useToolsMount()
  const nativeExtensionStore = toolsMountCtx?.nativeEditor ?? null
  useEffect(() => {
    if (!nativeExtensionStore) return
    nativeExtensionStore.registerReveal((fileId, cellId, focus) => {
      if (audioFileId && fileId && fileId !== audioFileId) return false
      const index = displayCellIdsRef.current.indexOf(cellId)
      if (index < 0) return false
      scrollToDisplayCell(cellId, { flash: true })
      if (focus) focusCellEditorByIndex(index)
      return true
    })
    return () => nativeExtensionStore.registerReveal(null)
  }, [nativeExtensionStore, audioFileId, scrollToDisplayCell, focusCellEditorByIndex])

  useEffect(() => {
    if (!nativeExtensionStore) return
    if (!activeEditorCellId) {
      nativeExtensionStore.setActiveCell(null)
      return
    }
    const view = readAtVersion(cellStoreVersion, () => cellStore.getCellView(activeEditorCellId))
    if (!view) {
      nativeExtensionStore.setActiveCell(null)
      return
    }
    nativeExtensionStore.setActiveCell({
      fileId: view.fileId,
      cellId: view.id,
      ref: namedCellRef(view) ?? (view.group.trim() || null),
      source: cellTextForDisplay(effectiveSourceText(view)),
      target: cellTextForDisplay(view.translated),
    })
  }, [nativeExtensionStore, activeEditorCellId, cellStore, cellStoreVersion])

  useImperativeHandle(ref, () => ({
    scrollToCellId: scrollToDisplayCell,
    getTopVisibleCellId: () => {
      const viewport = listRootRef.current
      if (!viewport) return null
      // -1 as the fallback so "nothing measurable yet" reads as null rather
      // than claiming row 0 — a remembered row 0 would scroll the view the
      // user is coming back to up to the top, which is the bug itself.
      const index = firstActuallyVisibleIndex(
        measureRowBounds(),
        viewport.getBoundingClientRect().top,
        -1,
      )
      return index < 0 ? null : displayCellIdsRef.current[index] ?? null
    },
    setMediaFollow(intent: "engage" | "release") {
      issueFollowCommand(intent)
    },
    focusCellEditorIndex: focusCellEditorByIndex,
    focusCellEditorId: (cellId: string) => {
      const index = displayCellIdsRef.current.indexOf(cellId)
      if (index < 0) return false
      focusCellEditorByIndex(index)
      return true
    },
    getCurrentIndex: () => {
      // The last-active editor cell when it's on screen (so "Next unfinished"
      // advances past a just-jumped-to cell instead of re-finding it),
      // otherwise the first visible row — mapped from display space back to
      // the `cells` prop space the search indexes into. Pure logic lives in
      // lib/editor/current-index.ts where it's testable.
      const state = listRef.current?.getState()
      const scrollEl = parentRef.current ?? listRootRef.current
      return resolveCurrentCellIndex({
        displayCells: displayCellIdsRef.current.map((id) => ({ id })),
        cells: cellStore.getAllSummaries(),
        activeCellId: lastActiveEditorCellIdRef.current,
        viewableIndexes: viewableIndexesRef.current,
        measurements: state
          ? {
              scroll: state.scroll,
              positionAtIndex: (index) => state.positionAtIndex(index),
              sizeAtIndex: (index) => state.sizeAtIndex(index),
            }
          : null,
        fallbackScrollTop: scrollEl?.scrollTop ?? 0,
        estimatedRowHeight: ESTIMATED_ROW_HEIGHT_PX,
      })
    },
    flashCell(cellId, _searchTerm) {
      flashCellDom(cellId)
    },
    pulseCells(cellIds) {
      pulseCellsDom(cellIds)
    },
  }), [clearChapterNavigationSelection, displayCellIds.length, cellStore, focusCellEditorByIndex, getListQueryRoot, flashCellDom, measureRowBounds, pulseCellsDom, programmaticListScroll, issueFollowCommand, revealCellPage, scrollToDisplayCell])

  // FRO-297: Focus the grid-row wrapper div (not TipTap) at `index`.
  // Used for Esc-to-grid and arrow-key navigation while NOT in edit mode.
  // The wrapper div has tabIndex={0} so it can receive programmatic focus.
  const focusGridRowByIndex = useCallback((index: number) => {
    const list = displayCellIdsRef.current
    if (index < 0 || index >= list.length) return
    const targetId = list[index]
    clearChapterNavigationSelection()
    // Grid-focus navigation is editing intent too — release follow.
    programmaticListScroll(index, { viewPosition: 0.5, animated: false, follow: "release" })
    let attempts = 0
    const focusWhenMounted = () => {
      const root = getListQueryRoot()
      if (!root) return
      const rowEl = root.querySelector<HTMLElement>(
        `[data-cell-id="${CSS.escape(targetId)}"] [data-grid-row]`,
      )
      if (!rowEl) {
        if (attempts < 8) {
          attempts += 1
          requestAnimationFrame(focusWhenMounted)
        }
        return
      }
      rowEl.focus()
    }
    focusWhenMounted()
  }, [clearChapterNavigationSelection, getListQueryRoot, programmaticListScroll])

  // Resolve a navigation request from a cell editor (Up/Down/Tab) to the
  // adjacent cell and focus it. Out-of-range steps (top/bottom edge) no-op.
  const handleNavigateCell = useCallback((cellId: string, direction: "prev" | "next") => {
    const idx = displayCellIdsRef.current.indexOf(cellId)
    if (idx < 0) return
    focusCellEditorByIndex(direction === "next" ? idx + 1 : idx - 1)
  }, [focusCellEditorByIndex])

  // FRO-297: Esc from a cell editor — commit-and-return to grid row focus.
  const handleEscapeToGrid = useCallback((cellId: string) => {
    const idx = displayCellIdsRef.current.indexOf(cellId)
    if (idx < 0) return
    focusGridRowByIndex(idx)
  }, [focusGridRowByIndex])

  // FRO-297: Arrow-key (or j/k) navigation within the grid (row focused, not TipTap).
  // This is called from the row's own keydown when focus is on the grid row wrapper.
  const handleGridRowKeyNav = useCallback((cellId: string, direction: "prev" | "next") => {
    const idx = displayCellIdsRef.current.indexOf(cellId)
    if (idx < 0) return
    focusGridRowByIndex(direction === "next" ? idx + 1 : idx - 1)
  }, [focusGridRowByIndex])

  const selectRangeByIndexes = useCallback((
    anchorIndex: number,
    focusIndex: number,
    keepIds: ReadonlySet<string> | null = null,
  ) => {
    const list = displayCellIdsRef.current
    const ids = idsForDrag({
      listIds: list,
      anchorIndex,
      focusIndex,
      keep: keepIds,
    })
    if (ids.length === 0) return
    const anchor = clampIndex(anchorIndex, list.length)
    setSelection(ids, list[anchor] ?? ids[0] ?? null)
  }, [])

  const getIndexAtClientY = useCallback((clientY: number) => {
    const scrollEl = parentRef.current ?? listRootRef.current
    const list = displayCellIdsRef.current
    if (!scrollEl || list.length === 0) return -1

    const root = getListQueryRoot()
    const rowEls = root
      ? Array.from(root.querySelectorAll<HTMLElement>("[data-cell-id][data-index]"))
      : []
    let nearestDomIndex = -1
    let nearestDomDistance = Number.POSITIVE_INFINITY
    for (const rowEl of rowEls) {
      const indexAttr = rowEl.dataset.index
      if (indexAttr == null) continue
      const index = Number(indexAttr)
      if (!Number.isInteger(index) || index < 0 || index >= list.length) continue
      const rect = rowEl.getBoundingClientRect()
      if (clientY >= rect.top && clientY <= rect.bottom) return index
      const distance = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom
      if (distance < nearestDomDistance) {
        nearestDomIndex = index
        nearestDomDistance = distance
      }
    }
    if (nearestDomIndex >= 0) return nearestDomIndex

    const rect = scrollEl.getBoundingClientRect()
    const yWithin = Math.max(0, Math.min(rect.height, clientY - rect.top))
    const state = listRef.current?.getState()
    const y = (state?.scroll ?? scrollEl.scrollTop) + yWithin
    if (!state) return clampIndex(Math.round(y / ESTIMATED_ROW_HEIGHT_PX), list.length)

    let nearestIndex = 0
    let nearestDistance = Number.POSITIVE_INFINITY
    for (let index = 0; index < list.length; index += 1) {
      const start = state.positionAtIndex(index)
      const size = state.sizeAtIndex(index) || ESTIMATED_ROW_HEIGHT_PX
      const end = start + size
      if (y >= start && y <= end) return clampCellIndex(index)
      const distance = y < start ? start - y : y - end
      if (distance < nearestDistance) {
        nearestIndex = index
        nearestDistance = distance
      }
    }
    return clampIndex(nearestIndex, list.length)
  }, [getListQueryRoot, clampCellIndex])

  const updateSelectionFromPointer = useCallback((clientY: number) => {
    const drag = selectionDragRef.current
    if (!drag || !drag.didDrag) return
    // The stored ids are the selection. This writes the range up to the row
    // under the pointer. Auto-scroll brings the next row there; crossing the
    // window does not replace the set with every cell.
    const nextIndex = dragSelectionIndex({
      rowIndex: getIndexAtClientY(clientY),
      count: displayCellIdsRef.current.length,
    })
    if (nextIndex < 0 || nextIndex === drag.lastIndex) return
    drag.lastIndex = nextIndex
    selectRangeByIndexes(drag.anchorIndex, nextIndex, drag.keepIds)
  }, [getIndexAtClientY, selectRangeByIndexes])

  const scrollSelectionNearEdge = useCallback((clientY: number) => {
    const scrollEl = parentRef.current ?? listRootRef.current
    if (!scrollEl) return
    const rect = scrollEl.getBoundingClientRect()
    let delta = 0
    if (clientY < rect.top + SELECTION_EDGE_SCROLL_ZONE_PX) {
      delta = -SELECTION_EDGE_SCROLL_STEP_PX
    } else if (clientY > rect.bottom - SELECTION_EDGE_SCROLL_ZONE_PX) {
      delta = SELECTION_EDGE_SCROLL_STEP_PX
    }
    if (delta !== 0) {
      const current = listRef.current?.getState()?.scroll ?? scrollEl.scrollTop
      void listRef.current?.scrollToOffset({
        offset: Math.max(0, current + delta),
        animated: false,
      })
    }
  }, [])

  const stopSelectionDrag = useCallback(() => {
    selectionDragAbortRef.current?.abort()
    selectionDragAbortRef.current = null
    selectionDragRef.current = null
    selectionPointerYRef.current = null
    if (selectionAutoScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(selectionAutoScrollFrameRef.current)
      selectionAutoScrollFrameRef.current = null
    }
    if (previousBodyUserSelectRef.current !== null) {
      document.body.style.userSelect = previousBodyUserSelectRef.current
      previousBodyUserSelectRef.current = null
    }
  }, [])

  const handleSelectionPointerMove = useCallback((e: PointerEvent) => {
    const drag = selectionDragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    e.preventDefault()
    selectionPointerYRef.current = e.clientY
    if (
      !drag.didDrag &&
      (Math.abs(e.clientX - drag.startX) > SELECTION_DRAG_THRESHOLD_PX ||
        Math.abs(e.clientY - drag.startY) > SELECTION_DRAG_THRESHOLD_PX)
    ) {
      drag.didDrag = true
    }
    updateSelectionFromPointer(e.clientY)
  }, [updateSelectionFromPointer])

  const handleSelectionPointerEnd = useCallback((e: PointerEvent) => {
    const drag = selectionDragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    e.preventDefault()
    if (!drag.didDrag && drag.clickAction === "clear-single") {
      clearSelection()
    }
    stopSelectionDrag()
  }, [stopSelectionDrag])

  const startSelectionAutoScroll = useCallback(() => {
    if (selectionAutoScrollFrameRef.current !== null) return
    const tick = () => {
      if (!selectionDragRef.current) {
        selectionAutoScrollFrameRef.current = null
        return
      }
      const y = selectionPointerYRef.current
      if (typeof y === "number") {
        scrollSelectionNearEdge(y)
        updateSelectionFromPointer(y)
      }
      selectionAutoScrollFrameRef.current = window.requestAnimationFrame(tick)
    }
    selectionAutoScrollFrameRef.current = window.requestAnimationFrame(tick)
  }, [scrollSelectionNearEdge, updateSelectionFromPointer])

  const handleSelectionPointerDown = useCallback((
    cellId: string,
    rowIndex: number,
    e: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()

    stopSelectionDrag()

    const selectedIds = getSelectedIds()
    const isAdditive = e.metaKey || e.ctrlKey
    const isAlreadySelected = selectedIds.has(cellId)
    const ids = displayCellIdsRef.current
    const anchorId = getSelectionAnchorId()
    const anchorIndex = anchorId ? ids.indexOf(anchorId) : -1
    // FRO-348: range-select must be an explicit Shift-click. Previously a
    // plain click on any unselected cell silently extended the range from
    // the old anchor whenever *something* was already selected — no
    // modifier, no visual preview. Under concurrent editing the anchor's
    // row could have shifted since it was set, so the silently-computed
    // range would land 1-2 rows off, or not start on the clicked cell at
    // all. A plain click must always mean "select exactly this cell."
    // Command/Ctrl keeps the ids already stored and adds this drag to them.
    const shouldRange = anchorIndex >= 0 && e.shiftKey
    const startIndex = shouldRange ? anchorIndex : rowIndex
    const keepIds = isAdditive ? new Set(selectedIds) : null

    selectionDragRef.current = {
      pointerId: e.pointerId,
      anchorIndex: clampIndex(startIndex, ids.length),
      lastIndex: clampIndex(rowIndex, ids.length),
      startX: e.clientX,
      startY: e.clientY,
      didDrag: false,
      clickAction: !isAdditive && isAlreadySelected && selectedIds.size === 1 ? "clear-single" : null,
      keepIds,
    }
    selectionPointerYRef.current = e.clientY

    previousBodyUserSelectRef.current = document.body.style.userSelect
    document.body.style.userSelect = "none"

    const controller = new AbortController()
    selectionDragAbortRef.current = controller
    window.addEventListener("pointermove", handleSelectionPointerMove, {
      signal: controller.signal,
      capture: true,
    })
    window.addEventListener("pointerup", handleSelectionPointerEnd, {
      signal: controller.signal,
      capture: true,
    })
    window.addEventListener("pointercancel", handleSelectionPointerEnd, {
      signal: controller.signal,
      capture: true,
    })

    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // Pointer capture is a best-effort guard; window listeners still carry
      // the drag if the browser refuses capture for any reason.
    }

    if (isAdditive && !shouldRange) {
      toggleSelected(cellId)
    } else if (shouldRange) {
      selectRangeByIndexes(anchorIndex, rowIndex, keepIds)
    } else if (isAlreadySelected && selectedIds.size === 1) {
      // Defer clearing until pointerup. If the user drags from the selected
      // anchor, the move handler should extend the range instead.
    } else {
      setSelection([cellId], cellId)
    }
    startSelectionAutoScroll()
  }, [
    handleSelectionPointerEnd,
    handleSelectionPointerMove,
    selectRangeByIndexes,
    startSelectionAutoScroll,
    stopSelectionDrag,
  ])

  useEffect(() => stopSelectionDrag, [stopSelectionDrag])


  const handleMouseUp = useCallback(() => {
    if (isDragging.current && dragCells.current.size > 1) {
      const selectedIds = displayCellIdsRef.current.filter((id) => dragCells.current.has(id))
      const selected = cellStore.getCellsByIds(selectedIds)
      onCompleteBatch(selected)
    }
    isDragging.current = false
    dragCells.current = new Set()
  }, [cellStore, onCompleteBatch])

  // Stable drag handlers keyed by cellId. Inline closures per row would mint
  // a fresh function every render and defeat React.memo on MemoizedRow.
  const handleDragStart = useCallback((cellId: string) => {
    isDragging.current = true
    dragCells.current = new Set([cellId])
  }, [])
  const handleDragEnter = useCallback((cellId: string) => {
    if (isDragging.current) dragCells.current.add(cellId)
  }, [])
  const getVoiceTakeCells = useCallback((startIndex: number, count: number) => {
    return cellStore.getCellsByIds(displayCellIdsRef.current.slice(startIndex, startIndex + count))
  }, [cellStore])

  const firstVisibleCellId = displayCellIds[firstVisibleIndex] ?? null

  const currentMilestoneKey = useMemo(() => {
    const visibleIndex = chapterVisibleIndex ?? firstVisibleIndex
    const cellId = displayCellIds[visibleIndex]
    return milestoneKeyByCellId.get(cellId ?? "") ?? milestoneNavigation[0]?.key ?? ""
  }, [chapterVisibleIndex, displayCellIds, firstVisibleIndex, milestoneKeyByCellId, milestoneNavigation])

  const milestoneNavigationItems = useMemo<MilestoneNavigationItem[]>(() =>
    readAtVersion(cellStoreVersion, () => {
      return milestoneNavigation.map((entry) => {
        const range = verseRangeLabel(entry.cellIds, (cellId) => cellStore.getCellView(cellId)?.group)
        const description = entry.kind === "story" && range
          ? t("editor.milestone.frameRange", { range: bidiIsolate(range) })
          : (
            entry.kind === "chapter"
            || entry.kind === "chapter-range"
            || entry.kind === "preface"
          ) && range
            ? t("bibleHelps.verseRange", { range: bidiIsolate(range) })
            : t(entry.kind === "time-range" ? "editor.milestone.segmentCount" : "common.cellCount", { count: entry.total })
        return {
          key: entry.key,
          kind: entry.kind,
          label: milestoneDisplayLabel(entry, t),
          shortLabel: entry.shortLabel,
          description,
          translated: entry.translated,
          validated: entry.validated,
          total: entry.total,
          // AQU-2110: the audio pair, and text alone, so the picker can tell
          // an audio-only file from one that has both and show the right figures.
          textTranslated: entry.textTranslated,
          audioRecorded: entry.audioRecorded,
          audioValidated: entry.audioValidated,
          ...(idmlMilestoneNavigation
            ? {
                subsections: entry.subsections.map((subsection) => ({
                  key: subsection.key,
                  label: subsection.label,
                  firstCellId: subsection.firstCellId,
                  translated: subsection.translated,
                  validated: subsection.validated,
                  total: subsection.total,
                  textTranslated: subsection.textTranslated,
                  audioRecorded: subsection.audioRecorded,
                  audioValidated: subsection.audioValidated,
                })),
              }
            : namedSubsectionsOf(entry)),
        }
      })
    }),
  [cellStore, cellStoreVersion, idmlMilestoneNavigation, milestoneNavigation, t])
  // A file of chapters numbers its lines by verse; anything else counts them.
  const scriptureNumbering = useMemo(() => scriptureNumberingOf(milestoneNavigationItems), [milestoneNavigationItems])

  // Numbering and paragraph groups depend on structure/validation, not save
  // timestamps or ordinary text edits. One version scan serves both caches;
  // unchanged inputs retain their maps instead of rebuilding the whole file.
  const structureCache = useMemo(() => createEditorStructureCache(), [cellStore])
  const { sequentialNumberByCellId, paragraphGroupInfoByCellId, versePartByCellId } = useMemo(() =>
    readAtVersion(cellStoreVersion, () => structureCache.read(fileCellIds, cellStore)),
  [cellStore, cellStoreVersion, fileCellIds, structureCache])

  // AQU-2655: rows follow their own entry of the two per-cell maps a cell
  // commit rebuilds — the committed cell's infractions, and the paragraph
  // groups (whose draftable counts follow validation). Neither is a
  // dependency of `renderListItem`, for the reason the health ribbon is not
  // (see `ribbonPoints`): a new map would hand LegendList a new `extraData`
  // and re-run every mounted row's container for the one entry that changed.
  const rowSlices = useMemo<RowSlices>(() => ({
    infractions: createRowSliceStore(EMPTY_INFRACTION_MAP),
    paragraphGroups: createRowSliceStore(EMPTY_PARAGRAPH_GROUPS),
  }), [])
  useLayoutEffect(() => {
    rowSlices.infractions.set(infractions)
  }, [rowSlices, infractions])
  useLayoutEffect(() => {
    rowSlices.paragraphGroups.set(paragraphGroupInfoByCellId)
  }, [rowSlices, paragraphGroupInfoByCellId])

  // Grid layout: [gutter] [source] [target]. The gutter is one fixed track
  // holding select + status-badges (flex-col) + verse number in a tight
  // flex row (gap-0.5) — tighter than three gap-2 grid tracks, while the
  // fixed width keeps Source header-aligned. No right gutter; the floating
  // action rail is absolutely positioned. Target reserves pe-9 for the
  // expand chevron.
  //
  // Bible columns sit between source and target, one track each, when they
  // fit (EditorBibleColumns: at most three, and every text track keeps a
  // usable width); otherwise they stack under the source text and the grid
  // stays three tracks.
  const tableRootRef = useRef<HTMLDivElement | null>(null)
  const columnHeadersRef = useRef<HTMLDivElement | null>(null)
  // The rows in view, and a margin either side so the next rows' chapters are
  // already loading — their chapters are what the Bible columns fetch.
  const visibleBibleRows = useMemo(() => {
    if (!parallelBibles) return []
    const lo = Math.max(0, (viewableIndexes.length > 0 ? Math.min(...viewableIndexes) : firstVisibleIndex) - 10)
    const hi = Math.min(displayCellIds.length - 1, (viewableIndexes.length > 0 ? Math.max(...viewableIndexes) : firstVisibleIndex) + 20)
    const indexes = Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i)
    return readAtVersion(cellStoreVersion, () => indexes.flatMap((index) => {
      const id = displayCellIds[index]
      const view = id ? cellStore.getCellView(id) : undefined
      const row = view ? rowScripture(view, versePartByCellId.get(id)) : null
      return row ? [row] : []
    }))
  }, [parallelBibles, viewableIndexes, firstVisibleIndex, cellStoreVersion, displayCellIds, cellStore, versePartByCellId])
  // The Back-translation column is decided before the Bible columns, so on a
  // tight window it keeps its track and the Bibles stack under the source.
  const collectMissingBacktranslations = useCallback(() => displayCellIds.filter((id) => {
    const view = cellStore.getCellView(id)
    return Boolean(view) && needsLiveBacktranslation({
      translated: view?.translated ?? "",
      targetEventId: view?.targetEventId,
      record: backtranslationByCellId?.get(id),
    })
  }), [displayCellIds, cellStore, backtranslationByCellId])
  const btColumn = useEditorBacktranslationColumn({
    config: backtranslationColumn,
    // A language that delivers audio and no text has nothing to read back.
    enabled: Boolean(onBacktranslate) && !audioOnlyLane,
    configured: Boolean(isBacktranslationConfigured),
    canWrite: canEdit,
    sourceLanguage: project.sourceLanguage || undefined,
    widthRef: tableRootRef,
    gutterPx: editorGutterPx(castGutter),
    collectMissing: collectMissingBacktranslations,
  })
  const btTrack = btColumn?.layout === "column" ? 1 : 0
  const bibleColumns = useEditorBibleColumns({
    extraTracks: btTrack,
    config: parallelBibles,
    // A scripture file: chapters, and nothing but chapters. (scriptureNumbering
    // alone is also true for a file with no milestones at all.)
    enabled: scriptureNumbering && milestoneNavigationItems.length > 0 && !isTimeOrdered,
    visibleRows: visibleBibleRows,
    widthRef: tableRootRef,
    gutterPx: editorGutterPx(castGutter),
  })
  const bibleTrackCount = bibleColumns?.layout === "columns" ? bibleColumns.columns.length : 0
  const extensionColumns = useNativeExtensionColumns({
    widthRef: tableRootRef,
    gutterPx: editorGutterPx(castGutter),
    extraTracks: bibleTrackCount + btTrack,
  })
  const extBeforeTrackCount = extensionColumns?.layout === "columns" ? extensionColumns.before.length : 0
  const extAfterTrackCount = extensionColumns?.layout === "columns" ? extensionColumns.after.length : 0
  const extraTrackCount = bibleTrackCount + btTrack + extBeforeTrackCount + extAfterTrackCount
  const trailingTrackCount = btTrack + extAfterTrackCount
  const gridCols: EditorGridCols = editorGridCols(castGutter, extraTrackCount)

  const viewportCellId = displayCellIds[chapterVisibleIndex ?? firstVisibleIndex]
  const currentSubsectionKey = subsectionKeyByCellId.get(viewportCellId ?? "")
  const selectedChapterLabel = chapterNavigationSelection?.fileId === audioFileId
    ? chapterNavigationSelection.label
    : null
  const activeChapterLabel = resolveActiveChapterLabel(
    milestoneNavigationItems.map((milestone) => milestone.key),
    currentMilestoneKey,
    selectedChapterLabel,
  )
  const activeSubsectionKey = (
    chapterNavigationSelection?.fileId === audioFileId
    && chapterNavigationSelection.label === activeChapterLabel
    && chapterNavigationSelection.subsectionKey
  ) || currentSubsectionKey

  const handleChapterListPointerDownCapture = useCallback((event: React.PointerEvent) => {
    // Touch/pen gestures and a mouse press on the scroll container indicate
    // manual scrolling. A normal click inside a row should not discard the
    // chapter the user just chose.
    if (event.pointerType !== "mouse" || event.target === parentRef.current) {
      clearChapterNavigationSelection()
    }
    if (event.target === parentRef.current) userScrolledRef.current = true
  }, [clearChapterNavigationSelection])

  // In the open text pane, Command-A or Control-A checks the cells, unless
  // the key is going to a text field. A cell editor still selects its text.
  // Split into milestones checks the chapter on the page; the continuous
  // list still checks the whole file. getMilestoneSplit is read at key time
  // so turning the page on does not wait for this listener to rebind.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const root = tableRootRef.current
      if (!root || !claimsCellSelectAll(root, event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      const wipe = () => root.ownerDocument.getSelection()?.removeAllRanges()
      wipe()
      if (event.type === "keydown") {
        const ids = idsForSelectAll({
          fileIds: fileCellIdsRef.current,
          filteredIds: voiceFilterActive ? displayCellIdsRef.current : null,
          milestoneIds: getMilestoneSplit() ? displayCellIdsRef.current : null,
        })
        if (ids.length > 0) setSelection(ids, ids[0] ?? null)
      }
      window.requestAnimationFrame(wipe)
    }
    window.addEventListener("keydown", onKey, true)
    window.addEventListener("keyup", onKey, true)
    return () => {
      window.removeEventListener("keydown", onKey, true)
      window.removeEventListener("keyup", onKey, true)
    }
  }, [voiceFilterActive])

  const handleChapterListKeyDownCapture = useCallback((event: React.KeyboardEvent) => {
    const target = event.target
    // AQU-2678: Home on the Source/Target divider resets the divider; it is not list navigation.
    if (target instanceof Element && target.closest("[role='separator']")) return
    if (
      target instanceof HTMLElement
      && (target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true']"))
    ) return
    if (
      event.key === "ArrowUp"
      || event.key === "ArrowDown"
      || event.key === "PageUp"
      || event.key === "PageDown"
      || event.key === "Home"
      || event.key === "End"
      ||       event.key === " "
    ) {
      userScrolledRef.current = true
      clearChapterNavigationSelection()
    }
  }, [clearChapterNavigationSelection])

  // AQU-2158: the book the translator actually has on screen. Keyed on the book
  // code rather than the cell, so scrolling inside one book never re-walks the
  // file. A file that addresses more than one book offers passages from this
  // book, not from whichever book its first cell happens to name.
  const viewportBook = useMemo(() =>
    readAtVersion(cellStoreVersion, () =>
      parseRef(cellStore.getCellView(viewportCellId ?? "")?.group ?? "")?.book ?? null),
  [cellStore, cellStoreVersion, viewportCellId])
  // AQU-515: where this translator left off in the book, and the two-to-four
  // ranges surveyed Bibles break at from there. Both collapse to nothing for a
  // file with no scripture addresses, which is what keeps the control off the
  // toolbar for EBL, prose and media files.
  const pericopeResume = useMemo(() =>
    readAtVersion(cellStoreVersion, () => resolvePericopeResumeBy(fileCellIds, (cellId) => {
      const view = cellStore.getCellView(cellId)
      if (!view) return null
      return { canonicalRef: view.group, translated: view.translated.trim().length > 0 }
    }, { preferBook: viewportBook })),
  [cellStore, cellStoreVersion, fileCellIds, viewportBook])
  const pericopeSuggestions = usePericopeSuggestions(pericopeResume)

  // AQU-1758: tell the workspace which chapter the table is on, so a book's
  // timeline can show the same one.
  const reportedChapter = milestoneNavigationItems.length > 0 && activeChapterLabel ? activeChapterLabel : null
  useEffect(() => {
    onActiveChapterChange?.(reportedChapter)
  }, [onActiveChapterChange, reportedChapter])

  const handleChapterSelect = useCallback((key: string, subsectionKey?: string) => {
    const entry = milestoneNavigation.find((candidate) => candidate.key === key)
    // AQU-2310: a hand-set milestone nested under a chapter is listed on every
    // file, not only IDML, so its key is a place to go on every file too.
    const subsection = subsectionKey
      && (idmlMilestoneNavigation || userMilestoneIdFromKey(subsectionKey) !== null)
      ? entry?.subsections.find((candidate) => candidate.key === subsectionKey)
      : undefined
    const targetCellId = subsection?.firstCellId ?? entry?.firstCellId
    if (!targetCellId) return
    // AQU-1758 (Sam, Oct 29): during Play all the pick is where playback goes,
    // so the table keeps following it; otherwise it is navigation away.
    const playbackFollows = onChapterPicked?.(key) === true
    const follow = playbackFollows ? "engage" : "release"
    onNavigateToCell?.(targetCellId)
    setChapterNavigationSelection({
      fileId: audioFileId,
      label: key,
      ...(subsection ? { subsectionKey: subsection.key } : {}),
    })
    // AQU-1687: picking a chapter also leaves "Show every line by …"; the
    // pending-jump effect lands once the chapter is listed again.
    if (voiceFilterActive) clearVoiceFilter()
    if (splitByMilestone || voiceFilterActive) {
      pendingJumpCellIdRef.current = targetCellId
      pendingJumpFollowRef.current = follow
      return
    }
    const index = subsection?.firstIndex ?? entry?.firstIndex ?? -1
    if (index < 0) return
    setFirstVisibleIndex(index)
    setChapterVisibleIndex(index)
    // Picking a range is explicit about following, either way: its long
    // smooth scroll used to trip the truce as a fake "user scroll" and kill
    // follow as a side effect. A pick playback does not go to is navigation
    // AWAY and releases it; one it jumps to keeps it (AQU-1758).
    programmaticListScroll(index, { viewPosition: 0, animated: true, follow })
  }, [audioFileId, clearVoiceFilter, idmlMilestoneNavigation, milestoneNavigation, onChapterPicked, onNavigateToCell, programmaticListScroll, splitByMilestone, voiceFilterActive])

  /**
   * Open a suggested passage (AQU-515) — land on the first cell inside the
   * range. The range comes from a survey of other Bibles, so its start verse
   * need not exist in THIS file (a bridged verse, a different versification, a
   * partial import); matching the first cell at or after the start and still
   * within the end is what makes a suggestion safe to act on regardless.
   */
  const handlePericopeSelect = useCallback((suggestion: PericopeSuggestion) => {
    const targetCellId = readAtVersion(cellStoreVersion, () => fileCellIds.find((cellId) => {
      const parsed = parseRef(cellStore.getCellView(cellId)?.group ?? "")
      if (!parsed || parsed.book !== suggestion.book) return false
      return compareAddresses(parsed.address, suggestion.start) >= 0
        && compareAddresses(parsed.address, suggestion.end) <= 0
    }))
    if (!targetCellId) return
    onNavigateToCell?.(targetCellId)
    const milestoneKey = milestoneKeyByCellId.get(targetCellId)
    if (milestoneKey) {
      setChapterNavigationSelection({ fileId: audioFileId, label: milestoneKey })
    }
    // AQU-1687: as for a chapter pick, a passage pick leaves the voice filter.
    if (voiceFilterActive) clearVoiceFilter()
    if (splitByMilestone || voiceFilterActive) {
      pendingJumpCellIdRef.current = targetCellId
      return
    }
    const index = displayCellIdsRef.current.indexOf(targetCellId)
    if (index < 0) return
    setFirstVisibleIndex(index)
    setChapterVisibleIndex(index)
    programmaticListScroll(index, { viewPosition: 0, animated: true, follow: "release" })
  }, [
    audioFileId,
    cellStore,
    cellStoreVersion,
    clearVoiceFilter,
    fileCellIds,
    milestoneKeyByCellId,
    onNavigateToCell,
    programmaticListScroll,
    splitByMilestone,
    voiceFilterActive,
  ])

  // Settings can flip the split pref while this table is still mounted
  // (the settings dialog sits over the editor). Pin the current visible
  // cell's division before paint so paging does not jump to the first
  // milestone.
  useLayoutEffect(() => {
    if (!splitByMilestone || !audioFileId) return
    const selected = chapterNavigationSelection?.fileId === audioFileId
      ? chapterNavigationSelection
      : null
    if (selected?.label && milestoneNavigation.some((entry) => entry.key === selected.label)) {
      return
    }
    // A jump already asked for a page (revealCellPage — e.g. the workspace
    // restoring the last cell when the editor remounts) outranks the row at
    // the top; otherwise this re-run would turn the page straight back.
    const requested = pendingJumpCellIdRef.current
    const visibleId = requested && milestoneKeyByCellId.has(requested)
      ? requested
      : fileCellIds[chapterVisibleIndex ?? firstVisibleIndex]
    const key = (visibleId && milestoneKeyByCellId.get(visibleId)) ?? milestoneNavigation[0]?.key
    if (!key) return
    const subsectionKey = idmlMilestoneNavigation && visibleId
      ? subsectionKeyByCellId.get(visibleId)
      : undefined
    if (visibleId) pendingJumpCellIdRef.current = visibleId
    setChapterNavigationSelection({
      fileId: audioFileId,
      label: key,
      ...(subsectionKey ? { subsectionKey } : {}),
    })
  }, [
    audioFileId,
    chapterNavigationSelection,
    chapterVisibleIndex,
    fileCellIds,
    firstVisibleIndex,
    idmlMilestoneNavigation,
    milestoneKeyByCellId,
    milestoneNavigation,
    splitByMilestone,
  ])

  useLayoutEffect(() => {
    const cellId = pendingJumpCellIdRef.current
    if (!cellId) return
    const index = displayCellIds.indexOf(cellId)
    if (index < 0) {
      pendingJumpCellIdRef.current = null
      return
    }
    pendingJumpCellIdRef.current = null
    const follow = pendingJumpFollowRef.current
    pendingJumpFollowRef.current = "release"
    setFirstVisibleIndex(index)
    setChapterVisibleIndex(index)
    programmaticListScroll(index, { viewPosition: 0, animated: false, follow })
  }, [displayCellIds, programmaticListScroll])

  // Parallel-bibles sidebar tracking: report the first visible row's canonical
  // ref as the user scrolls. Keyed on the derived ref string
  // so the effect only fires on actual row changes, not every scrolled pixel.
  const firstVisibleRef = useMemo(() => {
    if (!firstVisibleCellId) return null
    return readAtVersion(cellStoreVersion, () => cellStore.getCellView(firstVisibleCellId)?.group || null)
  }, [cellStore, cellStoreVersion, firstVisibleCellId])
  useEffect(() => {
    onVisibleRefChange?.(firstVisibleRef)
  }, [firstVisibleRef, onVisibleRefChange])

  const visibleFootnoteEntries = useMemo<VisibleFootnoteEntry[]>(() => {
    if (!onVisibleFootnotesChange || displayCellIds.length === 0) return []

    const indexes = viewableIndexes.length > 0 ? viewableIndexes : [firstVisibleIndex]
    const ids = indexes.map((index) => displayCellIds[index]).filter((id): id is string => !!id)
    const rowOf = new Map(indexes.map((index) => [displayCellIds[index], index]))
    return readAtVersion(cellStoreVersion, () => visibleFootnoteEntriesFor(cellStore, ids, (id) => rowOf.get(id) ?? 0, hoveredFootnote))
  }, [cellStore, cellStoreVersion, displayCellIds, firstVisibleIndex, hoveredFootnote, onVisibleFootnotesChange, viewableIndexes])

  useEffect(() => {
    onVisibleFootnotesChange?.(visibleFootnoteEntries)
  }, [onVisibleFootnotesChange, visibleFootnoteEntries])

  useEffect(() => () => {
    onVisibleFootnotesChange?.([])
  }, [onVisibleFootnotesChange])

  const handleFirstVisibleItemChanged = useCallback((info: {
    index: number
    item: string
    key: string
  }) => {
    setFirstVisibleIndex(clampIndex(info.index, displayCellIds.length))
  }, [displayCellIds.length])

  const handleViewableItemsChanged = useCallback((info: OnViewableItemsChangedInfo<string>) => {
    const next = info.viewableItems
      .map((item) => item.index)
      .filter((index) => index >= 0 && index < displayCellIds.length)
      .sort((a, b) => a - b)
    setViewableIndexes((current) => areNumberArraysEqual(current, next) ? current : next)
  }, [displayCellIds.length])

  useEffect(() => {
    if (!onVisibleCellIdsChange) return

    // LegendList does not always deliver an initial viewability callback when
    // it restores a short list whose rows all fit in the viewport. That left
    // translate-as-read with an empty viewport even though the rows were
    // visibly mounted. Prefer LegendList's indexes when available, but fall
    // back to the actual rendered/intersecting rows so the UI itself remains
    // the source of truth.
    const report = () => {
      const indexedIds = viewableIndexes
        .map((index) => displayCellIds[index])
        .filter((cellId): cellId is string => Boolean(cellId))
      if (indexedIds.length > 0) {
        onVisibleCellIdsChange(indexedIds)
        return
      }

      const viewport = parentRef.current ?? listRootRef.current
      const root = listRootRef.current ?? parentRef.current
      if (!viewport || !root) {
        onVisibleCellIdsChange([])
        return
      }
      const viewportRect = viewport.getBoundingClientRect()
      const renderedRows = Array.from(
        root.querySelectorAll<HTMLElement>("[data-cell-id][data-index]"),
      )
      const renderedIds = renderedRows
        .filter((row) => {
          const rect = row.getBoundingClientRect()
          return rect.bottom > viewportRect.top && rect.top < viewportRect.bottom
        })
        .map((row) => row.dataset.cellId)
        .filter((cellId): cellId is string => Boolean(cellId))
      onVisibleCellIdsChange(renderedIds)
    }

    report()
    const frame = requestAnimationFrame(report)
    const viewport = parentRef.current ?? listRootRef.current
    viewport?.addEventListener("scroll", report, { passive: true })
    const observer = typeof ResizeObserver === "undefined" || !viewport
      ? null
      : new ResizeObserver(report)
    if (observer && viewport) observer.observe(viewport)
    return () => {
      cancelAnimationFrame(frame)
      viewport?.removeEventListener("scroll", report)
      observer?.disconnect()
      onVisibleCellIdsChange([])
    }
  }, [displayCellIds, onVisibleCellIdsChange, viewableIndexes])

  const getFootnoteDetails = useCallback(
    (cellId: string) => cellStore.getCellFootnotes(cellId),
    [cellStore],
  )

  // AQU-2654 (decision 0013, "a row's props are stable"): these five are
  // rebuilt by the workspace whenever the data they close over changes (the
  // corpus, the BT cache, the focus lock), and a new identity on a row prop
  // re-rendered every rendered row for a function no row calls until the user
  // acts. Rows get identity-stable versions that run the newest one. The two
  // getters are also read from row memos, so a row that is SHOWING their
  // answer (an open Back-translation tab) subscribes to `btGettersSignal`
  // and recomputes when either changes — see `useChangeSignalVersion` in
  // EditorRow.
  const onBacktranslateStable = useStableCallback(onBacktranslate)
  const onClaimCellStable = useStableCallback(onClaimCell)
  const onSetUpAffixesStable = useStableCallback(onSetUpAffixes)
  const getStatisticalBtStable = useStableCallback(getStatisticalBt)
  const getAlignmentModelStable = useStableCallback(getAlignmentModel)
  const btGettersSignal = useChangeSignal([getStatisticalBt, getAlignmentModel], btCorpusSignal)
  const rowUiState = useMemo<RowUiState>(
    () => ({ activeEditorCellId, focusedRailCellId, detailCellId }),
    [activeEditorCellId, focusedRailCellId, detailCellId],
  )

  const renderListItem = useCallback(({ item: cellId, index }: LegendListRenderItemProps<string>) => {
    const audioEntry = audioByCellId.get(cellId)
    const backtranslation = backtranslationByCellId?.get(cellId)
    const linkedTakes = linkedTakesByCell?.get(cellId)
    return (
      <CellStoreRow
        cellId={cellId}
        cellStore={cellStore}
        audioEntry={audioEntry}
        backtranslation={backtranslation}
        projectId={project.id}
        lane={activeLane}
        index={index}
        displayCellIds={displayCellIds}
        timeOrdered={isTimeOrdered}
      >
        {(cell) => {
          const untimedInTimeLens = isTimeOrdered && !hasTiming(cell)
          const footnoteOffsets = cellStore.getFootnoteOffsets(cell.id)
          const fileTargetFootnoteStyle = cellStore.getFileTargetFootnoteStyle()
          // AQU: paragraph-boundary visuals (p1-paragraph-ui-wiring). Only the
          // FIRST cell of a paragraph carries paragraphStart; the file header
          // already delimits the first paragraph of a file, so suppress the
          // extra rule/pilcrow there to avoid a stray line at the top of every
          // file. "First of file" is derived from the previous row's cached
          // fileId (no new subscription — a synchronous cellStore getter,
          // same idiom as footnoteOffsets above).
          const isFirstOfFile = index === 0
            || cellStore.getCellView(displayCellIds[index - 1])?.fileId !== cell.fileId
          const showParagraphBoundary = cell.paragraphStart === true && !isFirstOfFile
          // AQU-1285: a Biblica study-Bible file holds both the Bible text and
          // the notes about it. Editing a verse and editing a note on it are
          // different jobs, so a verse row says so — the accent and badge are
          // the same shape the untimed rows use, and the reference pill already
          // carries the verse ("GEN 1:1") from the cell's globalReferences.
          const isScriptureRow = isPartnerScriptureCell(cell.metadata)
          // The row's paragraph group and its infractions are resolved by
          // `RowWithUiState`, from the row's own entry of each map.
          // AQU-646 / AQU-1068: the row's STRUCTURAL controls — add a cell
          // here, take one back. One map lookup and one predicate call per
          // row; no scans.
          //
          // The two file kinds answer "where can a cell go?" differently, and
          // the answer is resolved HERE into plain thunks so RowStructureCorner
          // never has to know about clocks:
          //
          //  - TIMED (a subtitle file with footage): only into a silence wide
          //    enough to hold a line. No room, no button. `insertAbove` reaches
          //    only the first row, because that is the only row with a silence
          //    in front of it — everywhere else "above me" is "below my
          //    predecessor", which that row already offers.
          //
          //  - UNTIMED (an ordinary text file): a cell can go anywhere, so
          //    both directions are offered on every row. The redundancy is
          //    deliberate here: pointing at the row you want to push down is
          //    how people describe the act, and there is no gap to reason
          //    about that would make one direction the "real" one.
          // The silences on either side of this row, on a TIMED file.
          //
          // "Above" is the gap the PREVIOUS row owns — `insertSlotsByCell` keys
          // each qualifying gap to the cue in front of it, and has already
          // applied both the gap filter and the minimum-width floor, so this is
          // a lookup rather than a search. The head slot is the one gap no cue
          // precedes. Both directions are offered wherever there is room; the
          // same silence being reachable from two rows is deliberate.
          const untimedInserts = sourceLineEditing?.untimed
          const previousCellId = index > 0 ? displayCellIds[index - 1] : null
          const insertBelowSpan = untimedInserts ? null : (sourceLineEditing?.afterCell.get(cell.id) ?? null)
          const insertAboveSpan = untimedInserts
            ? null
            : index === 0
              ? (sourceLineEditing?.head ?? null)
              : (previousCellId ? (sourceLineEditing?.afterCell.get(previousCellId) ?? null) : null)
          const rowActions = sourceLineEditing?.rowActions(cell, {
            gapAbove: Boolean(insertAboveSpan),
            gapBelow: Boolean(insertBelowSpan),
          })
          // AQU-1068 item 5: the menu that shows these lives INSIDE the row
          // now (it replaced the source pencil), so what travels down through
          // `MemoizedRow` has to survive React.memo's shallow compare. Hence
          // primitives only — three reason strings and the spans as four
          // numbers. The actions are the same functions for every row in the
          // file and go through EditorActionsContext instead; a fresh closure
          // per row would re-render every rendered row on every store bump,
          // which is the whole-file churn round 6 went into removing.
          const neighbourTimes = timestampNeighbours(index, displayCellIds, cellStore, isTimeOrdered && hasTiming(cell))
          const needsSourceReview = cellNeedsSourceReview(cell.metadata, activeLaneId)
          return (
      <PlayingCueRow
        cellId={cell.id}
        data-index={index}
        data-source-review={needsSourceReview ? "true" : undefined}
        data-untimed={untimedInTimeLens ? "true" : undefined}
        data-cell-kind={isScriptureRow ? "scripture" : undefined}
        data-paragraph-start={showParagraphBoundary ? "true" : undefined}
        aria-label={untimedInTimeLens ? t("editor.row.noTimingAria") : undefined}
        className={cn(
          "relative",
          needsSourceReview && "ring-2 ring-inset ring-yellow-400",
          // The hover group for the structural strip below. Named so it cannot
          // be caught by the row's other `group` users.
          sourceLineEditing && "group/rowstrip",
          untimedInTimeLens && "border-s-2 border-dashed border-amber-400/70",
          isScriptureRow && "border-s-2 border-sky-400/70",
          showParagraphBoundary && "mt-3",
        )}
      >
        {/* AQU-2260 third pass: why the row is ringed in yellow opens from an
            (i) on click, in the ring's top-start corner. It used to be the
            row's hover title. Not the end corner: the cell's action rail sits
            over that one and swallowed the click. Below the time lens's "no
            timing" mark when a row has both. */}
        {needsSourceReview && (
          <InfoNote
            label={t("editor.reimport.sourceReviewInfo")}
            testId="source-review-info"
            side="right"
            className={cn(
              "absolute start-1 z-10 text-yellow-600 hover:text-yellow-700 dark:text-yellow-400 dark:hover:text-yellow-300",
              untimedInTimeLens ? "top-5" : "top-1",
            )}
            iconClassName="h-3 w-3"
          >
            {t("editor.reimport.sourceReview")}
          </InfoNote>
        )}
        {untimedInTimeLens && (
          <span className="pointer-events-none absolute start-1 top-1 z-10 rounded bg-amber-400/15 px-1 text-[9px] font-medium text-amber-600 dark:text-amber-400">
            {t("editor.row.noTimingBadge")}
          </span>
        )}
        {showParagraphBoundary && (
          <div className={`grid ${gridCols} border-t border-border/60 ps-2.5 pe-4`}>
            {/* Pilcrow sits in the number slot of the combined gutter so it
                stays aligned with line numbers below. */}
            <div className="col-span-full flex items-center py-1 md:col-span-1">
              {castGutter && <div className="me-2 w-10 shrink-0" aria-hidden="true" />}
              <div className="w-5 shrink-0" aria-hidden="true" />
              <div className="ms-2 flex min-w-0 flex-1 items-center gap-0.5">
                <div className="w-5 shrink-0" aria-hidden="true" />
                <AppTooltip content={t("editor.row.newParagraph")}>
                  <div
                    data-testid="paragraph-boundary-indicator"
                    className="flex min-w-0 flex-1 items-center justify-center"
                  >
                    <Pilcrow className="h-3 w-3 text-muted-foreground" />
                  </div>
                </AppTooltip>
              </div>
            </div>
          </div>
        )}
        <RowWithUiState
          key={cell.id}
          project={project}
          cell={cell}
          linkedTakes={linkedTakes}
          audioColumn={audioColumn}
          audioOnlyLane={audioOnlyLane}
          detailHasPrev={index > 0}
          detailHasNext={index < displayCellIds.length - 1}
          onOpenCellDetail={openCellDetail}
          onCloseCellDetail={closeCellDetail}
          onStepCellDetail={stepCellDetail}
          onRowFocusPin={handleRowFocusPin}
          onRowFocusRelease={handleRowFocusRelease}
          onClearCellErrors={onClearCellErrors}
          onActivateEditor={handleActivateEditor}
          getEditorActivationVersion={getEditorActivationVersion}
          onDeactivateEditor={handleDeactivateEditor}
          isStaleSource={staleCellIds?.has(cell.id) ?? false}
          isUpstreamStaleSource={upstreamStaleCellIds?.has(cell.id) ?? false}
          username={username}
          activeLane={activeLane}
          editable={canEdit}
          canValidate={canValidate}
          canEditSource={canEditSource}
          sourceReadOnlyReason={sourceReadOnlyReason}
          readOnlyReason={rowReadOnlyReason}
          onCellCommitted={onCellCommitted}
          onValidated={onValidated}
          repetitionCount={repetitionCounts?.get(cell.id)}
          getPendingTargetEventId={getPendingTargetEventId}
          reservePendingTargetCommit={reservePendingTargetCommit}
          onOptimisticEdit={onOptimisticEdit}
          lockHolderLabel={lockHolderForCell(cellLockHolders, cell.id, activeLane)}
          presenceStore={presenceStore}
          remoteChangedWhileFocused={cellsWithRemoteChange?.has(cell.id) ?? false}
          onClaimCell={onClaimCellStable}
          onReleaseCell={onReleaseCell}
          onTargetPresenceSelection={onTargetPresenceSelection}
          onAckRemoteChange={onAckRemoteChange}
          isCompletionConfigured={isCompletionConfigured}
          isCompletionAvailable={isCompletionAvailable}
          cellExamples={examples.get(cell.id) ?? EMPTY_EXAMPLES}
          exampleOriginFor={exampleOriginFor}
          completingState={completing.get(cell.id)}
          cellError={errors.get(cell.id)}
          previewText={markedPreviewText(cell, previews.get(cell.id))}
          fastIsoSpans={fastIsoSpansByCellId?.get(cell.id)}
          fastIsoIssues={fastIsoIssuesByCellId?.get(cell.id)}
          fastIsoBreakdown={fastIsoBreakdownByCellId?.get(cell.id)}
          completing={completing}
          ruleMap={ruleMap}
          onCompleteSingle={onCompleteSingle}
          onCompleteParagraph={onCompleteParagraph}
          onAlignStyles={onAlignStyles}
          insertAboveReason={rowActions?.above ?? null}
          insertBelowReason={rowActions?.below ?? null}
          removeReason={rowActions?.remove ?? null}
          structuralEditing={Boolean(sourceLineEditing)}
          untimedInserts={Boolean(untimedInserts)}
          insertAboveStartSec={insertAboveSpan?.startSec}
          insertAboveEndSec={insertAboveSpan?.endSec}
          insertBelowStartSec={insertBelowSpan?.startSec}
          insertBelowEndSec={insertBelowSpan?.endSec}
          prevStartSec={neighbourTimes.prevStartSec}
          nextStartSec={neighbourTimes.nextStartSec}
          timedFile={isTimeOrdered}
          isBacktranslationConfigured={isBacktranslationConfigured}
          isBacktranslating={backtranslating?.has(cell.id)}
          backtranslationError={backtranslationErrors?.get(cell.id)}
          onBacktranslate={onBacktranslateStable}
          onSaveBacktranslation={onSaveBacktranslation}
          onSaveGloss={onSaveGloss}
          onSaveCellLabel={onSaveCellLabel}
          getStatisticalBt={getStatisticalBtStable}
          btGettersSignal={btGettersSignal}
          getFootnoteDetails={getFootnoteDetails}
          openCommentCount={cellOpenCommentCount?.get(cell.id) ?? 0}
          onSeekToCue={onSeekToCue}
          onPauseCue={onPauseCue}
          rowIndex={index}
          contentNumber={sequentialNumberByCellId.get(cell.id) ?? index + 1}
          versePart={versePartByCellId.get(cell.id)}
          lineNumbersEnabled={lineNumbersEnabled}
          scriptureNumbering={scriptureNumbering}
          cellLabelsEnabled={cellLabelsEnabled}
          sourceDirectionMode={sourceDirectionMode}
          targetDirectionMode={targetDirectionMode}
          sourceTextDirection={sourceTextDirection}
          targetTextDirection={targetTextDirection}
          gridCols={gridCols}
          castGutter={castGutter}
          ttsSettings={ttsSettings}
          isAnonymous={isAnonymous}
          onJumpToCell={onJumpToCell}
          onRevealForPlayback={revealRowForPlayback}
          micDenied={micDenied}
          onOpenAudioSetup={onOpenAudioSetup}
          onProjectChanged={onProjectChanged}
          onAddConceptFromSelection={onAddConceptFromSelection}
          addConceptBlockedReason={addConceptBlockedReason}
          canApproveConcept={canApproveConcept}
          onSetUpAffixes={onSetUpAffixesStable}
          onAskAiFromSelection={onAskAiFromSelection}
          onDragStart={handleDragStart}
          onDragEnter={handleDragEnter}
          onSelectionPointerDown={handleSelectionPointerDown}
          onNavigateCell={handleNavigateCell}
          onEscapeToGrid={handleEscapeToGrid}
          onGridRowKeyNav={handleGridRowKeyNav}
          getVoiceTakeCells={getVoiceTakeCells}
          getTokenForFile={getTokenForFile}
          getAlignmentModel={getAlignmentModelStable}
          onAlignmentSeedChange={onAlignmentSeedChange}
          sourceFontSize={sourceFontSize}
          targetFontSize={targetFontSize}
          showFootnotesInline={showFootnotesInline}
          footnotePanelActive={footnotePanelActive}
          footnoteViewMode={footnoteViewMode}
          targetKeyTermHighlightMode={targetKeyTermHighlightMode}
          onFootnoteHoverChange={setHoveredFootnote}
          onFootnoteCreated={onFootnoteCreated}
          sourceFootnoteNumberOffset={footnoteOffsets.source}
          targetFootnoteNumberOffset={footnoteOffsets.target}
          targetFootnoteLetterOffset={footnoteOffsets.targetLetter}
          fileTargetFootnoteStyle={fileTargetFootnoteStyle}
        />
        {/* AQU-1716: the verse badge sits at the row's FOOT, not its top-right
            corner — that corner belongs to the row's "…" menu, and the two
            crowded each other badly enough on a translated Biblica file that
            another control painted over the badge's text ("ve●se").
            Deliberately a flow element rather than an `absolute` corner pin:
            the row's foot already carries the AI-draft progress bar
            (`FillsTwiceIndicator`, pinned to the target well's bottom) and the
            last line of translation text, and an overlay at `bottom-1` lands
            on top of both the moment a verse's last line runs the cell's full
            width. Taking its own ~16px of height instead means "clear of the
            text and the loading bar" holds by construction at every row
            height and viewport, with nothing to re-tune. `justify-end` +
            `pe-1` are logical, so the badge mirrors to the bottom-LEFT under
            an RTL UI language like the rest of the editor chrome. */}
        {isScriptureRow && (
          <div
            data-testid="scripture-badge-row"
            className="pointer-events-none flex justify-end pe-1 pb-0.5"
          >
            <span className="rounded bg-sky-400/15 px-1 text-[9px] font-medium text-sky-600 dark:text-sky-400">
              {t("editor.row.scriptureBadge")}
            </span>
          </div>
        )}
      </PlayingCueRow>
          )
        }}
      </CellStoreRow>
    )
  }, [
    sourceLineEditing,
    castGutter,
    ttsSettings,
    // AQU-2654: which cell is being edited, holds the rail pin, or has its
    // detail modal open is NOT a dependency. Rows read those three ids from
    // `RowUiStateContext` (see `RowWithUiState`), so a click into another
    // cell re-renders the two rows it moves between instead of handing
    // LegendList a new `renderItem` and re-running every rendered row.
    openCellDetail,
    closeCellDetail,
    stepCellDetail,
    handleRowFocusPin,
    handleRowFocusRelease,
    onClearCellErrors,
    activeLane,
    audioByCellId,
    audioColumn,
    castGutter,
    ttsSettings,
    backtranslationByCellId,
    linkedTakesByCell,
    backtranslating,
    backtranslationErrors,
    canEdit,
    canEditSource,
    canValidate,
    rowReadOnlyReason,
    cellStore,
    cellLockHolders,
    cellOpenCommentCount,
    cellsWithRemoteChange,
    completing,
    displayCellIds,
    errors,
    examples,
    footnotePanelActive,
    footnoteViewMode,
    targetKeyTermHighlightMode,
    getTokenForFile,
    getAlignmentModelStable,
    getStatisticalBtStable,
    btGettersSignal,
    onBacktranslateStable,
    getVoiceTakeCells,
    gridCols,
    handleDragEnter,
    handleDragStart,
    handleActivateEditor,
    getEditorActivationVersion,
    handleDeactivateEditor,
    handleEscapeToGrid,
    handleGridRowKeyNav,
    handleNavigateCell,
    handleSelectionPointerDown,
    // AQU-2655: the health ribbon is NOT a dependency. Its reader is new on
    // every store version, so a row follows its own point through
    // `HealthRibbonContext` (see `RowWithUiState`) instead of this callback,
    // and with it every mounted row's list container, being new per version.
    // The same goes for `infractions` and the paragraph groups (`rowSlices`).
    isAnonymous,
    isBacktranslationConfigured,
    isCompletionAvailable,
    isCompletionConfigured,
    isTimeOrdered,
    scriptureNumbering,
    sequentialNumberByCellId,
    versePartByCellId,
    lineNumbersEnabled,
    micDenied,
    onAckRemoteChange,
    onAddConceptFromSelection,
    onAlignmentSeedChange,
    onAskAiFromSelection,
    onCellCommitted,
    onValidated,
    repetitionCounts,
    onClaimCellStable,
    onSetUpAffixesStable,
    onCompleteSingle,
    onCompleteParagraph,
    onAlignStyles,
    onFootnoteCreated,
    onJumpToCell,
    onOpenAudioSetup,
    getPendingTargetEventId,
    reservePendingTargetCommit,
    onOptimisticEdit,
    onProjectChanged,
    onReleaseCell,
    onSaveBacktranslation,
    onSaveGloss,
    onSaveCellLabel,
    onSeekToCue,
    onPauseCue,
    previews,
    project,
    ruleMap,
    showFootnotesInline,
    sourceFontSize,
    sourceDirectionMode,
    sourceTextDirection,
    staleCellIds,
    upstreamStaleCellIds,
    targetFontSize,
    targetDirectionMode,
    targetTextDirection,
    username,
    t,
    activeLaneId,
    audioOnlyLane,
    sourceReadOnlyReason,
    presenceStore,
    onTargetPresenceSelection,
    exampleOriginFor,
    getFootnoteDetails,
    cellLabelsEnabled,
    addConceptBlockedReason,
    canApproveConcept,
    revealRowForPlayback,
    fastIsoSpansByCellId,
    fastIsoIssuesByCellId,
    fastIsoBreakdownByCellId,
  ])

  const showMilestoneNav = !castGutter && milestoneNavigationItems.length > 0 && Boolean(activeChapterLabel)
  const showStripNav = castGutter && milestoneNavigationItems.length > 0 && Boolean(activeChapterLabel)
  // AQU-2310: the navigator's edit controls answer to the same gate as the
  // cell menu's "Set a new milestone…".
  const navigatorMilestoneEditing = maySetMilestonesIn(project) ? milestoneEditing : undefined
  // The strip registers its slot by name — it is itself portaled into the
  // media band (one commit after this table), so the old one-shot
  // querySelector in a mount effect would run too early and never retry.
  const stripNavSlot = useUiSlot("strip-nav")

  const renderChapterNavigation = () => {
    if (!showMilestoneNav && !chapterNavTrailing && !chapterNavLeading) return null

    return (
      <div
        data-testid="editor-chapter-row"
        // Phones: the chapter picker takes the first line and the view
        // controls wrap under it, instead of running off the right edge and
        // squeezing the picker down to a bare chevron. While a box is being
        // typed in on a phone (AppShell's data-phone-typing) it steps aside.
        className={cn(EDITOR_SURFACE_TOOLBAR_CLASS, "phone:flex-wrap in-data-phone-typing:hidden")}
      >
        {chapterNavLeading ? (
          <div data-testid="editor-chapter-row-leading" className="flex shrink-0 items-center lg:min-w-0 lg:flex-1">
            {chapterNavLeading}
          </div>
        ) : showMilestoneNav ? (
          <div className="hidden min-w-0 flex-1 lg:block" aria-hidden="true" />
        ) : null}
        {showMilestoneNav ? (
          <div
            data-chapter-nav-slot=""
            className="me-auto flex min-w-24 max-w-full flex-1 items-center phone:basis-full lg:me-0 lg:flex-none lg:shrink"
          >
            <div className="min-w-0 max-w-full flex-1 lg:flex-none">
              <MilestoneNavigator
                items={milestoneNavigationItems}
                activeKey={activeChapterLabel!}
                activeSubsectionKey={activeSubsectionKey}
                onSelect={handleChapterSelect}
                pageByMilestone={splitByMilestone}
                delivers={laneDelivers}
                // AQU-515 — renders nothing unless the file addresses scripture
                // and the book still has passages left to work.
                extraAction={(
                  <PericopeSuggestions
                    suggestions={pericopeSuggestions}
                    onSelect={handlePericopeSelect}
                  />
                )}
                editing={navigatorMilestoneEditing}
              />
            </div>
          </div>
        ) : null}
        {chapterNavTrailing ? (
          <div
            className={cn(
              "flex shrink-0 items-center",
              showMilestoneNav ? "lg:flex-1 lg:justify-end" : "ms-auto",
            )}
          >
            {chapterNavTrailing}
          </div>
        ) : showMilestoneNav ? (
          <div className="hidden min-w-0 flex-1 lg:block" aria-hidden="true" />
        ) : null}
      </div>
    )
  }

  const hideColumnHeaders = displayCellIds.length === 0 && isTimeOrdered && Boolean(linkedVideoEmptyState)

  // Smart edits (project-wide, on by default): one passage request around the
  // active cell; rows read their own suggestions through SmartEditsProvider.
  const smartEditsContext = useSmartEditsPassage({
    enabled: isSmartEditsEnabled(project),
    llmEnabled: isFlagEnabled(project, "smartEditsLlm"),
    harmonizerEnabled: isFlagEnabled(project, "harmonizer"),
    projectId: project.id,
    lane: activeLane,
    cellIds: displayCellIds,
    activeCellId: activeEditorCellId,
    activeText: readAtVersion(cellStoreVersion, () =>
      activeEditorCellId ? cellStore.getCellView(activeEditorCellId)?.translated : undefined),
    getCell: (id) => {
      const view = cellStore.getCellView(id)
      return view
        ? {
            fileId: view.fileId,
            cellId: id,
            source: effectiveSourceText(view),
            target: view.translated,
            ...(view.context ? { ref: view.context } : {}),
            validated: view.status === "validated",
          }
        : null
    },
  })

  return (
    <PlayingCueContext.Provider value={cueStore}>
    <SmartEditsProvider value={smartEditsContext}>
    <BibleColumnsProvider value={bibleColumns}>
    <BacktranslationColumnProvider value={btColumn}>
    <ExtensionColumnsProvider value={extensionColumns}>
    <div
      ref={tableRootRef}
      className="flex h-full min-h-0 flex-col"
      style={editorGridStyle(castGutter, extraTrackCount, trailingTrackCount)}
      onMouseUp={handleMouseUp}
    >
      {showStripNav && stripNavSlot
        ? createPortal(
            <div className="flex min-w-0 items-center gap-2">
              <MilestoneNavigator
                items={milestoneNavigationItems}
                activeKey={activeChapterLabel}
                activeSubsectionKey={activeSubsectionKey}
                onSelect={handleChapterSelect}
                pageByMilestone={splitByMilestone}
                delivers={laneDelivers}
                editing={navigatorMilestoneEditing}
              />
            </div>,
            stripNavSlot,
          )
        : null}
      <div className="shrink-0 bg-background">
        {/* FRO-273: role badge — shown for read-only roles (viewer/commenter/reviewer).
            AQU-1463: and for an archived lane, which freezes the lane for every
            role. The testid carries which of the two it is, so a test can tell a
            lane that went read-only from a reader who always was. */}
        {readOnlyBannerText && (
          <div
            data-testid={archivedLaneLabel !== null ? "lane-archived-banner" : "role-read-only-banner"}
            className="flex items-center gap-2 border-b bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5 flex-shrink-0"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            {readOnlyBannerText}
            {platformViewOnly && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="ms-auto h-6 px-2 text-xs"
                data-testid="platform-view-enter-code"
                // Reuses the OPS-44 sync-token signal: it opens the step-up
                // prompt, and on a grant ProjectElevationBoundary remounts the
                // page (the project id is in the refused set) so a fresh,
                // elevated token is minted.
                onClick={() => notifyElevationRequired({ kind: "sync-token", projectId: project.id })}
              >
                {t("editor.readOnly.platformViewEnterCode")}
              </Button>
            )}
          </div>
        )}
        {renderChapterNavigation()}
        {/* Sam's D1 (2026-10-05): an empty linked video has no rows for the
            column headings to describe — select-all, #, Source, Target — so
            the bar goes until it has some, in the Text view and the Media
            view's Text pane alike.
            AQU-2288: the bar sits outside the rows' scroller, so a scrollbar
            there made the rows' 1fr tracks narrower than these and slid the
            rows' Target column (checks, text) half the scrollbar's width left
            of the marks and heading. Both reserve the same gutter instead — this one as an
            overflow-hidden scroll container; every popup here portals. */}
        {!hideColumnHeaders && (
        <div ref={columnHeadersRef} data-testid="table-column-headers" className={cn(
            // relative: the AQU-2678 header grip is positioned on the Target track.
            "relative grid grid-cols-2 gap-2 overflow-hidden border-b border-border ps-2.5 pe-4 py-2 text-xs font-medium text-muted-foreground [scrollbar-gutter:stable]",
            // Phones, while a box is being typed in (AppShell): out of the way.
            "in-data-phone-typing:hidden",
            castGutter
              ? editorHeaderGridCols(true, extraTrackCount)
              : editorHeaderGridCols(false, extraTrackCount),
          )}>
          {/* With the character gutter on, the Source label sits over the
              gutter at the LEFT EDGE (Sam 2026-08-07) instead of floating a
              gutter-width away from the side; otherwise small marks name its
              three narrow columns — select, notices, number (Sam, 2026-09-28). */}
          {castGutter ? (
            <div data-testid="table-source-header" className="hidden items-center gap-2 md:flex">
              {t("editor.column.source")}
              {project.sourceLanguage && (
                <Badge variant="secondary" className="max-w-full min-w-0 whitespace-normal break-words text-[10px] font-normal normal-case tracking-normal">
                  {project.sourceLanguage}
                </Badge>
              )}
            </div>
          ) : (
            <GutterMarks numbers={lineNumbersEnabled ? (scriptureNumbering ? "verse" : "cell") : null} />
          )}
          <div className="col-start-1 flex min-w-0 flex-wrap items-center gap-1 ps-1 md:col-auto md:gap-2 md:ps-2">
            {castGutter ? (
              <span className="md:hidden">{t("editor.column.source")}</span>
            ) : t("editor.column.source")}
            {!castGutter && project.sourceLanguage && (
              <Badge variant="secondary" className="max-w-full min-w-0 whitespace-normal break-words text-[10px] font-normal normal-case tracking-normal">
                {project.sourceLanguage}
              </Badge>
            )}
            <AddBibleMenu />
          </div>
          <BibleColumnHeaders />
          <ExtensionColumnHeaders placement="before" />
          {/* AQU-2288: ltr like the rows' target column (EditorTargetCellColumn),
              so in an rtl UI the marks stay on the side the checks are on. */}
          <div data-testid="table-target-header" dir="ltr" className="relative col-start-2 flex min-w-0 flex-wrap items-center gap-1 ps-1 pe-1 md:col-auto md:gap-2 md:ps-6 md:pe-2">
            {/* The two validation columns under this heading, told apart —
                text, then audio — since a validated line shows the same green
                check in both (Sam, 2026-09-28). */}
            {!castGutter && <CheckMarks audioColumn={audioColumn} textColumn={!audioOnlyLane} />}
            {t("editor.column.target")}
            {/* AQU-602 / AQU-583: the target-language tag doubles as the lane
                switcher AND the entry point to change the target language.
                • ≥1 lane (+ change handler) → a dropdown that switches the active
                  lane (AQU-1601: one lane is named, plus "Add lane…" for a
                  maintainer). With `onEditTargetLanguage` it also gets a "Change
                  target language…" item so the language is reachable here, not
                  buried in Settings. The switcher does NOT require a default
                  target to be set — with extra lanes registered but no default
                  language yet the dropdown still opens (trigger reads "Set target
                  language"), so the named lanes stay reachable and the default
                  can be set from here.
                • otherwise, with `onEditTargetLanguage` → a clickable pill (or a
                  "Set target language" prompt when none is set yet) opening the
                  language settings.
                • with neither handler → the original static pill (byte-identical
                  to the pre-AQU-583 header for callers that pass no handlers).
                AQU-608: lane switching is a maintainer-and-above affordance —
                below maintainer, a member with no lane scope keeps a static pill
                so translators stay on their assigned lane. A lane-limited member
                gets the switcher over only the lanes the read wall left them,
                including when that list has one lane (AQU-1601), and no "Add
                lane". The pill uses the same lane name as the switcher. */}
            {showLaneSwitcher && switchableLanes && onLaneChange ? (
              /* AQU-609: the switcher is a searchable combobox — client
                 projects carry 150+ lanes, and lane switching is a combobox
                 by explicit client request. Archived-lane semantics (AQU-601)
                 live in LaneCombobox: hidden behind a reveal while browsing,
                 searchable always, auto-revealed when the active lane is
                 archived. */
              <LaneCombobox
                options={toLaneComboboxOptions(laneOptionList)}
                value={activeLane}
                onValueChange={onLaneChange}
                searchPlaceholder={t("editor.lane.searchPlaceholder")}
                searchAriaLabel={t("editor.lane.searchAriaLabel")}
                emptyText={t("editor.lane.searchEmpty")}
                align="end"
                trigger={
                  <button
                    type="button"
                    data-testid="lane-switcher"
                    data-active-lane={activeLane}
                    aria-label={t("editor.lane.activeAria")}
                    className={cn(
                      badgeVariants({ variant: "secondary" }),
                      "max-w-full min-w-0 gap-1 whitespace-normal break-words text-[10px] font-normal normal-case tracking-normal transition-colors hover:bg-muted-foreground/20 hover:text-foreground",
                    )}
                  >
                    {activeLaneLabel}
                    <ChevronDown className="h-2.5 w-2.5" />
                  </button>
                }
                footer={
                  onEditTargetLanguage || showAddLane
                    ? (close) => (
                        <>
                          {onEditTargetLanguage ? (
                            /* AQU-583: manage the default target language from the
                               switcher. */
                            <button
                              type="button"
                              data-testid="edit-target-language"
                              onClick={() => {
                                close()
                                onEditTargetLanguage()
                              }}
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-hidden select-none hover:bg-accent hover:text-accent-foreground"
                            >
                              <Languages className="h-3.5 w-3.5" />
                              {t("editor.lane.changeTargetLanguageItem")}
                            </button>
                          ) : null}
                          {showAddLane ? (
                            /* AQU-1601: one lane still offers a way to add another.
                               Lane-scoped members do not get this. */
                            <button
                              type="button"
                              data-testid="add-lane"
                              onClick={() => {
                                close()
                                onAddLane?.()
                              }}
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-hidden select-none hover:bg-accent hover:text-accent-foreground"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              {t("editor.lane.addLaneItem")}
                            </button>
                          ) : null}
                        </>
                      )
                    : undefined
                }
              />
            ) : onEditTargetLanguage ? (
              <button
                type="button"
                data-testid="edit-target-language"
                onClick={onEditTargetLanguage}
                aria-label={activeLaneLabel === t("editor.lane.setTargetLanguage") ? t("editor.lane.setTargetLanguage") : t("editor.lane.changeTargetLanguage")}
                className="flex max-w-full min-w-0 items-center gap-1 rounded-lg bg-muted px-2 py-0.5 text-[10px] font-normal normal-case tracking-normal text-muted-foreground whitespace-normal break-words transition-colors hover:bg-muted-foreground/20 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {activeLaneLabel}
                <Languages className="h-2.5 w-2.5" />
              </button>
            ) : (
              <Badge variant="secondary" className="max-w-full min-w-0 whitespace-normal break-words text-[10px] font-normal normal-case tracking-normal">
                {activeLaneLabel}
              </Badge>
            )}
            <BacktranslationColumnToggle />
          </div>
          <BacktranslationColumnHeader />
          <ExtensionColumnHeaders placement="after" />
        </div>
        )}
      </div>

      {/* AQU-1687: outside the list conditional, so the way back stays on
          screen even when the filter leaves no rows. */}
      {bibleData.filter && <VoiceFilterBanner filter={bibleData.filter} onClear={clearVoiceFilter} />}
      {bibleData.correcting && bibleData.voices && onSaveVoiceOverride && (
        <VoiceOverrideDialog
          key={bibleData.correcting}
          speechId={bibleData.correcting}
          voices={bibleData.voices}
          onSave={onSaveVoiceOverride}
          onClose={bibleData.closeCorrection}
        />
      )}
      {bibleData.adoptingCast && bibleData.voices && onAdoptVoicesAsCast && (
        <AdoptCastDialog
          key={bibleData.adoptingCast}
          chapter={bibleData.adoptingCast}
          voices={bibleData.voices}
          cells={bibleData.voiceCastCells}
          castNames={getVoiceLibrary(project.ttsSettings).map((voice) => voice.name)}
          onAdopt={onAdoptVoicesAsCast}
          onClose={bibleData.closeAdoptCast}
        />
      )}
      {displayCellIds.length > 0 ? (
        <div
          ref={listRootRef}
          // relative: the Source/Target divider's overlay (AQU-2678) fills it.
          className="relative flex min-h-0 flex-1"
          onPointerDownCapture={handleChapterListPointerDownCapture}
          onWheelCapture={() => {
            userScrolledRef.current = true
            clearChapterNavigationSelection()
          }}
          onKeyDownCapture={handleChapterListKeyDownCapture}
        >
          {mediaSyncActive && (
            <MediaFollowDriver
              isCellDisplayed={followIsCellDisplayed}
              scrollToCell={followScrollToCell}
              userScrollListenerRef={followUserScrollListenerRef}
              programmaticStampRef={followProgrammaticStampRef}
              followCommand={followCommand}
              onFollowRest={handleFollowRest}
            />
          )}
          <BibleDataProvider data={bibleData} termActions={bibleTermActions}>
            <RowUiStateContext.Provider value={rowUiState}>
            <HealthRibbonContext.Provider value={ribbonPoints}>
            <RowSliceContext.Provider value={rowSlices}>
            <LegendList
              ref={listRef}
              refScrollView={setListScrollElement}
              data={displayCellIds}
              dataVersion={cellStoreVersion}
              renderItem={renderListItem}
              // AQU-2655: the store version is not part of this. LegendList
              // re-renders every mounted container, in a commit of its own,
              // when `extraData` changes; what an item reads from OTHER rows
              // re-renders the one row whose answer changed (`useCrossRowKey`).
              extraData={renderListItem}
              keyExtractor={cellIdKeyExtractor}
              estimatedItemSize={ESTIMATED_ROW_HEIGHT_PX}
              drawDistance={lowMemoryActive ? LOW_MEMORY_DRAW_DISTANCE_PX : LEGEND_LIST_DRAW_DISTANCE_PX}
              recycleItems
              maintainVisibleContentPosition
              onScroll={handleListScroll}
              onFirstVisibleItemChanged={handleFirstVisibleItemChanged}
              onViewableItemsChanged={handleViewableItemsChanged}
              viewabilityConfig={LIST_VIEWABILITY_CONFIG}
              // AQU-2288: the column headings above reserve this same gutter,
              // so the two grids share widths whether or not the rows overflow.
              style={LIST_STYLE}
              contentContainerStyle={LIST_CONTENT_CONTAINER_STYLE}
            />
            </RowSliceContext.Provider>
            </HealthRibbonContext.Provider>
            </RowUiStateContext.Provider>
          </BibleDataProvider>
          {/* AQU-2678: the draggable line before Target (with a grip in the
              column headings). */}
          <EditorSplitDivider rootRef={tableRootRef} headerRef={columnHeadersRef} getScrollElement={getListScrollElement} gridCols={gridCols} bibleTracks={bibleTrackCount} />
        </div>
      ) : isTimeOrdered ? (
        // Shared with the Smart Extensions editor surface (AQU-1565/1566).
        <TimeOrderedEmptyState
          linkedVideoEmptyState={linkedVideoEmptyState}
          placement={linkedVideoEmptyPlacement}
          canEdit={canEdit}
          onAttachMediaFile={onAttachMediaFile}
          onAttachMediaUrl={onAttachMediaUrl}
          onOpenMediaView={onOpenMediaView}
          onAttachCaptions={onAttachCaptions}
          onUseCaptionTrackAsRows={onUseCaptionTrackAsRows}
          videoSound={linkedVideoSound}
          sourceMediaNote={sourceMediaNote}
        />
      ) : (
        <div className="flex-1" />
      )}
    </div>
    </ExtensionColumnsProvider>
    </BacktranslationColumnProvider>
    </BibleColumnsProvider>
    </SmartEditsProvider>
    </PlayingCueContext.Provider>
  )
}))

/**
 * AQU-646: the row's structural controls — "add a line into the silence here"
 * and "take this line back" — as a PAIR in the row's bottom-right corner.
 *
 * Round 9 rewrote this twice-over, and both mistakes are worth keeping written
 * down. First cut hung a hover-revealed strip 12px BELOW the row so it would
 * straddle the divider: the virtualised list wraps every row in a container
 * carrying `contain: content`, which implies PAINT containment, so the 12px
 * outside the row was simply clipped away and the control was invisible in a
 * real browser. Unit tests cannot catch that — happy-dom has no layout engine,
 * so a clipped element still measures as present. Second cut moved it inside
 * the row but left it centred and hover-only, which read as a stray pencil
 * floating in the middle of the row; Sam could not tell what it was.
 *
 * What it is now, per Sam's markup: two SQUARES in the bottom-right corner,
 * `[x][+]` — remove on the left, insert on the right. Always visible at half
 * opacity so the affordance is discoverable without hunting, full opacity when
 * the pointer is anywhere on the row.
 *
 * The corner is chosen, not incidental. The row's TOP-right is already the
 * action rail's (`absolute right-2 top-0.5 z-20`) with its always-on chevron
 * and attention dot, and the target column reserves `pr-9` for that lane. The
 * bottom-right is the only free corner, and it is out of the text's way.
 *
 * Deliberately NOT the timeline's round slot button. That one is a hover-only
 * affordance over an empty stretch of track; this is persistent row chrome. The
 * two surfaces asking the same question does not make them the same control.
 */
/**
 * AQU-1068 item 5: what the "Edit timestamps" entry needs.
 *
 * The bounds are the NEIGHBOURS' edges, passed in rather than looked up, so
 * this component never has to know about the file's order — the row already
 * resolved them.
 */
interface CellTimestampsProps {
  startSec: number
  endSec: number
  /**
   * The STARTS of the lines either side, in clock order — the only limit on a
   * typed span. Null at either end of the file, and for a neighbour with no
   * timing of its own. Overlap is free; it is the ORDER of the starts that has
   * to hold, because that is what the media lens and every timed export sort
   * on while the text table reads the anchor chain.
   */
  prevStartSec: number | null
  nextStartSec: number | null
  /** Set when the row itself cannot be retimed (imported audio, IDML), or the
   *  project's timings are locked. The entry renders disabled with it. */
  disabledReason?: string | null
  /** True when the reason above is the project-wide lock AND this person can
   *  lift it — the form opens inert, pointing at the setting. */
  offerUnlock?: boolean
  onUnlock?: () => void
  onSave?: (startSec: number, endSec: number) => void
}

/**
 * Typing a line's start and end, as an alternative to dragging its chip.
 *
 * Greenlit by Sam (2026-09-09) off Ryder's menu note. Dragging is the right
 * tool for "about here" and the wrong one for "exactly 1:02.500", which is
 * what a subtitle conformed against a script needs.
 *
 * It writes through the workspace's existing retime handler, so the lock check
 * and the media-vs-text choice of event are shared with the drag rather than
 * reimplemented. What it adds is reading what was typed (`parseTimecode`) and
 * keeping it inside the neighbours (`clampSpan`) — the second of which is not
 * politeness: the text table orders rows by the anchor chain while the media
 * lens sorts by the clock, and a span pushed past its neighbour makes those
 * two disagree.
 */
function CellTimestampsPopover({
  cellId,
  open,
  onOpenChange,
  startSec,
  endSec,
  prevStartSec,
  nextStartSec,
  disabledReason,
  offerUnlock,
  onUnlock,
  onSave,
}: CellTimestampsProps & {
  cellId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useT()
  const [start, setStart] = useState("")
  const [end, setEnd] = useState("")
  const [error, setError] = useState<string | null>(null)

  // Seed from the row every time it opens, never while it is open: a live
  // reseed would fight the person typing when a collaborator's retime or
  // their own optimistic write lands mid-edit.
  useEffect(() => {
    if (!open) return
    setStart(fmtDragTime(startSec))
    setEnd(fmtDragTime(endSec))
    setError(null)
  }, [open, startSec, endSec])

  const locked = Boolean(disabledReason)
  const commit = () => {
    if (locked) return
    const parsedStart = parseTimecode(start)
    const parsedEnd = parseTimecode(end)
    if (parsedStart === null || parsedEnd === null) {
      setError(t("editor.cellMenu.badTime"))
      return
    }
    // OVERLAP IS ALLOWED IN FULL (Sam, 2026-09-09): a line may run past the one
    // after it, or begin under the tail of the one before, for as long as it
    // likes. The only limit is that its START stays between its neighbours'
    // starts, because that is what keeps the clock order and the anchor chain
    // agreeing. Refused rather than repaired — silently moving a value
    // somebody just typed is a worse surprise than being told, and it guesses
    // at which of the two they meant.
    const problem = spanProblem(parsedStart, parsedEnd, { prevStartSec, nextStartSec })
    if (problem) {
      setError(
        problem === "inverted"
          ? t("editor.cellMenu.invertedTimes")
          : problem === "startsBeforePrevious"
            ? t("editor.cellMenu.startsBeforePrevious", { from: fmtDragTime(prevStartSec ?? 0) })
            : t("editor.cellMenu.startsAfterNext", { to: fmtDragTime(nextStartSec ?? 0) }),
      )
      return
    }
    onSave?.(parsedStart, parsedEnd)
    onOpenChange(false)
  }

  const hint =
    prevStartSec !== null && nextStartSec !== null
      ? t("editor.cellMenu.betweenHint", { from: fmtDragTime(prevStartSec), to: fmtDragTime(nextStartSec) })
      : prevStartSec !== null
        ? t("editor.cellMenu.afterHint", { from: fmtDragTime(prevStartSec) })
        : nextStartSec !== null
          ? t("editor.cellMenu.beforeHint", { to: fmtDragTime(nextStartSec) })
          : null

  const field = (
    id: "start" | "end",
    label: string,
    value: string,
    onChange: (next: string) => void,
  ) => (
    <label className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <Input
        data-testid={`cell-times-${id}`}
        value={value}
        disabled={locked}
        aria-invalid={error ? true : undefined}
        aria-label={label}
        inputMode="numeric"
        className="h-7 font-mono text-xs tabular-nums"
        onChange={(e) => {
          onChange(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            commit()
          }
        }}
      />
    </label>
  )

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {/* Anchored to the row's corner, where the menu that opened it sits.
          A real <button>: the kit asserts native button semantics on a
          trigger, and a <span> here both warns and fails to anchor. It is
          inert and unreachable — the menu entry is what opens this. */}
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none absolute end-1 top-1 size-6 opacity-0"
          />
        }
      />
      <PopoverContent align="end" className="w-72" data-testid={`cell-times-${cellId}`}>
        <PopoverTitle className="text-xs font-medium">{t("editor.cellMenu.editTimestamps")}</PopoverTitle>
        {locked ? (
          <PopoverDescription data-testid="cell-times-locked" className="mt-1 text-[11px]">
            {disabledReason}
          </PopoverDescription>
        ) : null}
        <div className="mt-2 flex items-end gap-2">
          {field("start", t("editor.cellMenu.startLabel"), start, setStart)}
          {field("end", t("editor.cellMenu.endLabel"), end, setEnd)}
        </div>
        {hint && !locked ? (
          <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">{hint}</p>
        ) : null}
        {error ? (
          <p data-testid="cell-times-error" className="mt-1 text-[11px] text-destructive">{error}</p>
        ) : null}
        <div className="mt-3 flex justify-end">
          {locked ? (
            offerUnlock ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="cell-times-unlock"
                onClick={() => {
                  onOpenChange(false)
                  onUnlock?.()
                }}
              >
                {t("editor.cellMenu.unlockInSettings")}
              </Button>
            ) : null
          ) : (
            <Button type="button" size="sm" data-testid="cell-times-save" onClick={commit}>
              {t("editor.cellMenu.saveTimestamps")}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The menu's visible button and the timestamps popover both sit in a corner of
 * the source column. The context menu itself does not render a DOM node, so
 * they have to be placed inside the column (the `relative` box) by the column,
 * not by this wrapper.
 */
const CellMenuAnchorContext = React.createContext<React.ReactNode>(null)

/** The menu button and the timestamps popover, placed inside the source column. */
function CellMenuAnchorSlot() {
  return React.useContext(CellMenuAnchorContext)
}

/**
 * AQU-1068 item 5: THE source cell's menu.
 *
 * Right-click (or long-press) the source cell, or press the three-dot button
 * in its corner. The entries are the ones that used to live on the corner
 * pencil: edit the source text, edit timestamps, insert a row either side,
 * split at quotes, hide, remove.
 *
 * ONE MENU, TWO WAYS IN. The button was dropped when the menu moved to a
 * right-click, and an owner who had just opened add/remove to contributors then
 * could not find the entries at all — nothing on screen says a cell answers a
 * right-click. So the button is back, and it opens the SAME context menu
 * (see `openFromButton`) rather than a second copy of the list that could
 * drift from it.
 *
 * Every entry follows round 4's rule: an action this row cannot take is
 * RENDERED, disabled, with its reason — an absent control cannot tell you
 * whether the feature is broken or merely inapplicable. The reason rides
 * inside the item as a second line rather than in a tooltip, because the menu
 * kit sets `data-disabled:pointer-events-none` on every item, so a tooltip
 * anchored to a disabled one would never open.
 *
 * Copy source text is the exception when the cell is empty. The entry stays,
 * greyed out, and a click opens the same disabled note a greyed-out button
 * uses ("Nothing to copy") instead of a second line under the label. The
 * note's stand-in sits outside the item, so the item's missing pointer events
 * are what deliver the click.
 *
 * The one exception is Edit timestamps, which is HIDDEN on a file with no
 * clock (Sam, 2026-09-09). That is not a permission or a property of the row —
 * an ordinary text file simply has no timings, and a permanently dead entry on
 * every text project is furniture rather than an explanation.
 *
 * Copy source text is always there, so someone who can change nothing else
 * still gets that one entry.
 */
function CellSourceMenu({
  children,
  fileId,
  cellId,
  cellRef,
  sourceText,
  /** Insert after this row. */
  onInsertBelow,
  belowDisabledReason,
  /** Insert before this row. On a timed file this is the silence in front of
   *  the row — reachable from here AND as "insert below" on the row above,
   *  which is deliberate redundancy: pointing at the row you want to push down
   *  is how people describe the act. */
  onInsertAbove,
  aboveDisabledReason,
  onRemove,
  removeDisabledReason,
  /** AQU-1759: split this row at its quotation marks. The entry exists when
   *  `onSplitAtQuotes` or a reason is given — on a file that takes inserted
   *  rows anywhere, for whoever may add them — and explains itself when the
   *  row has nothing to split. */
  onSplitAtQuotes,
  splitDisabledReason,
  onSplitIntoLines,
  splitIntoLinesDisabledReason,
  /** Toggling the inline source editor open and shut. Absent ⇒ this person
   *  may not edit source text here at all. */
  sourceEditing,
  onToggleSourceEdit,
  sourceEditDisabledReason,
  /** Absent ⇒ this file has no clock, so the entry does not exist. */
  timestamps,
  /** AQU-1422: park / un-park. Hidden entirely (not disabled) for anyone below
   *  the source-edit gate — a reader must not learn that hiding exists, let
   *  alone that this file has something parked. That is the ONE place this menu
   *  departs from round 4's render-it-disabled rule, and deliberately: the rule
   *  exists so an inapplicable action explains itself, not so every action
   *  advertises itself to everyone. */
  hidden,
  onToggleHidden,
  hiddenDisabledReason,
  /** AQU-2308: open "Set a new milestone…" with this row as the range's start.
   *  Absent ⇒ no entry at all, the same rule the park entry follows and for the
   *  same reason: a contributor must not learn that naming a range is a thing
   *  this file does, and the answer never changes while they are in the file. */
  onSetMilestone,
  /** COMEANDSEE slice 1 (board 80 B): fill this Dub line from its linked
   *  subtitles. Absent ⇒ no entry (not a Dub line, nothing to pull, or no
   *  permission to write here). */
  onPullLinked,
  rowElement,
}: {
  /** The source column. It becomes the menu's trigger. */
  children: React.ReactElement
  fileId: string
  cellId: string
  cellRef: string | null
  /** This cell's source text, already unwrapped for display. */
  sourceText: string
  onInsertBelow?: () => void
  belowDisabledReason?: string | null
  onInsertAbove?: () => void
  aboveDisabledReason?: string | null
  onRemove?: () => void
  removeDisabledReason?: string | null
  onSplitAtQuotes?: () => void
  splitDisabledReason?: string | null
  /** AQU-2426: split this source recording into lines (never on a take). */
  onSplitIntoLines?: () => void
  /** AQU-2426 (review, Nov 9): why this source recording can't be split here
   *  (it is streamed from a web address): the entry shows greyed, with this. */
  splitIntoLinesDisabledReason?: string | null
  sourceEditing?: boolean
  onToggleSourceEdit?: () => void
  sourceEditDisabledReason?: string | null
  timestamps?: CellTimestampsProps
  /** AQU-1422: is this cell currently parked? Decides the entry's wording. */
  hidden?: boolean
  /** AQU-1422: park it / bring it back. Absent ⇒ not offered at all. */
  onToggleHidden?: () => void
  hiddenDisabledReason?: string | null
  onSetMilestone?: () => void
  onPullLinked?: () => void
  /** AQU-2503: the row this menu is on — where a click on its line leaves
   *  focus, and where Space plays and pauses. */
  rowElement?: () => HTMLElement | null
}) {
  const t = useT()
  const [timesOpen, setTimesOpen] = useState(false)
  // AQU-2503 (browser pass, Nov 10, 8a): after Hide cell or Show cell, focus
  // goes back to the row, where Space plays and pauses, not to where the menu
  // was opened from. (On the old menu button, the next Space reopened the menu
  // and a second one picked "Edit source text": during Play, a person pressing
  // Space to pause edited a line instead.) Nov 19: the same for every entry,
  // so the three-dot button never gets focus back (see `finalFocus`).
  const toggleHidden = onToggleHidden
  // `anchored` rides with `open` so the button anchor does not add a state
  // call. The editor table is at its state ceiling.
  const [menu, setMenu] = useState({ open: false, anchored: false })
  const menuOpen = menu.open
  const anchoredToButton = menu.anchored
  // Was the menu open when this press began? Pressing the button while its
  // menu is open dismisses the menu first (an outside press), so the click
  // that follows must not open it again — the button toggles, as it used to.
  const openAtPressRef = useRef(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // Set before the synthetic contextmenu event, which opens the menu in the
  // same turn. A right-click leaves it false, so that path stays on the pointer.
  const openedFromButtonRef = useRef(false)

  const structural = onInsertAbove !== undefined || onInsertBelow !== undefined || onRemove !== undefined
  // AQU-1422: the park entry sits with the structural block below (it changes
  // what the file shows, not what a cell says), but it is gated on the
  // source-edit permission rather than on the add/remove tier, so it is its own
  // flag rather than another term in `structural`.
  const parkable = onToggleHidden !== undefined || Boolean(hiddenDisabledReason)
  const copyText = sourceText.trim()
  const onCopySource = () => {
    if (!copyText) return
    const payload = formatSelectionCopy([{
      number: null,
      chapter: null,
      chapterLabel: null,
      text: copyText,
    }])
    void writeFormattedSelection(payload).then(() => {
      toast.add({ type: "success", title: t("editor.selection.copiedSource") })
    }, () => {
      toast.add({ type: "error", title: t("editor.selection.copyFailed") })
    })
  }

  /**
   * Open the context menu from the button.
   *
   * The context menu has no "open here" call of its own: its trigger places
   * the popup from the `contextmenu` event it is handed. The button hands it
   * one so the event bubbles to the source column, the same path a right-click
   * takes. The popup itself is then anchored to the button — below it, right
   * edges flush — rather than to that event's point, which would hang the list
   * off the button's lower-left and spill into the target column.
   */
  const openFromButton = (event: React.MouseEvent<HTMLButtonElement>) => {
    // The row selects itself on a click; reaching for the menu is not that.
    event.stopPropagation()
    const closedByThisPress = openAtPressRef.current
    openAtPressRef.current = false
    // `detail` is 0 for a keyboard press, which has no pointer-down of its own
    // and so must not inherit the last one's answer.
    if (closedByThisPress && event.detail !== 0) return
    openedFromButtonRef.current = true
    // Schedule before the event. The trigger opens the menu synchronously, and
    // a flush during that open must already see the button anchor.
    setMenu((cur) => ({ ...cur, anchored: true }))
    const rect = event.currentTarget.getBoundingClientRect()
    event.currentTarget.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: rect.right,
        clientY: rect.bottom,
      }),
    )
  }

  const anchor = (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid={`cell-menu-button-${cellId}`}
        data-selection-ignore=""
        aria-label={t("editor.cellMenu.trigger")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={t("editor.cellMenu.trigger")}
        onPointerDown={() => { openAtPressRef.current = menuOpen }}
        // A mouse press must not move focus here. The source column lights up
        // like an open editor on `focus-within`, and a closing menu hands focus
        // back to wherever it was — so a focused button would leave the cell
        // looking as if it were being edited, and would take the caret out of
        // a translation the user was in the middle of. Tab still reaches it.
        onMouseDown={(event) => event.preventDefault()}
        onClick={openFromButton}
        className={cn(
          // Floated over the column's corner so it costs no layout. `right`,
          // not `end`: the context line beside it is forced LTR and keeps its
          // label on the left, so the right corner is the free one whichever
          // way the source text runs.
          "absolute right-1 top-1 flex size-5 shrink-0 items-center justify-center rounded-md",
          // Touch screens: drawn the same, but taps land on a 32px square around it
          // (the hit-area pattern CellAudioPlayControl uses).
          "pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5 pointer-coarse:after:content-['']",
          // AQU-1134: the term action rail pops up over this corner and must
          // render in FRONT of it. Both layers are owned by
          // source-cell-layers.ts — don't hand-edit this one.
          SOURCE_CELL_MENU_Z,
          "text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground",
          // Present but quiet until the row is reached for. An open menu (or
          // an open source editor) pins it, so the button does not fade out
          // from under its own menu. A touch screen has no hover to reveal it
          // with, so it simply stays visible there.
          menuOpen || sourceEditing
            ? "bg-primary/10 text-primary opacity-100"
            : "opacity-0 focus-visible:opacity-100 pointer-coarse:opacity-100 [.group:hover:not([data-follow-hover-lock]_*)_&]:opacity-100",
        )}
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
      {timestamps && (
        <CellTimestampsPopover
          cellId={cellId}
          open={timesOpen}
          onOpenChange={setTimesOpen}
          {...timestamps}
        />
      )}
    </>
  )

  return (
    <CellMenuAnchorContext.Provider value={anchor}>
      <ContextMenu
        onOpenChange={(open) => {
          // Read the ref now. The state update runs later, after this reset.
          const anchored = openedFromButtonRef.current
          openedFromButtonRef.current = false
          setMenu((cur) => ({ open, anchored: open ? anchored : cur.anchored }))
        }}
      >
        <ContextMenuTrigger
          data-testid={`cell-menu-${cellId}`}
          render={children}
        />
        {/* AQU-2503 (browser pass, Nov 10, 8b and 8c): the menu is drawn in a
            portal, so a click on an entry still bubbles to the row it was
            opened from, and a click on the row selects its line and cues the
            playhead there. "Show cell" brought its line back selected, and
            during Play sent Play back to it. An entry is not a click on the
            row. */}
        <ContextMenuContent
          className="min-w-[13rem]"
          // The button hangs the list off its own right edge, opening downward.
          // A right-click keeps the pointer: left edge on the click, still below it.
          anchor={anchoredToButton ? buttonRef : undefined}
          align={anchoredToButton ? "end" : "start"}
          side="bottom"
          onClick={(e) => e.stopPropagation()}
          finalFocus={() => {
            // One rule for every entry: focus goes to the row, where Space
            // plays and pauses, never back to the menu's button (where the
            // next Space would reopen the menu). Not out of a window an entry
            // opened or a field it started editing, and not onto a row that
            // has left the table (a line hidden with "Show hidden cells" off).
            const active = document.activeElement as HTMLElement | null
            if (active?.closest("[role='dialog'], [role='alertdialog']")) return false
            if (active && (active.isContentEditable || active.matches("input, textarea, select"))) return false
            const row = rowElement?.()
            return row?.isConnected ? row : true
          }}
        >
          {/* Board 80 B2: "Pull linked text" first, then the line's own actions. */}
          {onPullLinked && (
            <>
              <RowInsertItem
                testId="cell-menu-pull-linked"
                icon={<ArrowDownToLine className="me-2 h-3.5 w-3.5 shrink-0" />}
                label={t("editor.dub.pullLinked")}
                onSelect={onPullLinked}
              />
              <ContextMenuSeparator />
            </>
          )}
          {copyText ? (
            <RowInsertItem
              testId="cell-menu-copy-source"
              icon={<Copy className="me-2 h-3.5 w-3.5 shrink-0" />}
              label={t("editor.cellMenu.copySource")}
              onSelect={onCopySource}
            />
          ) : (
            <AppTooltip
              content={t("editor.selection.copyEmpty")}
              disabledTriggerClassName="flex w-full"
            >
              <ContextMenuItem
                data-testid="cell-menu-copy-source"
                disabled
                className="w-full"
              >
                <Copy className="me-2 h-3.5 w-3.5 shrink-0" />
                <span>{t("editor.cellMenu.copySource")}</span>
              </ContextMenuItem>
            </AppTooltip>
          )}
          {(onToggleSourceEdit || sourceEditDisabledReason) && (
            <RowInsertItem
              testId="cell-menu-edit-source"
              icon={<Pencil className="me-2 h-3.5 w-3.5 shrink-0" />}
              label={sourceEditing ? t("editor.source.doneEditing") : t("editor.source.editText")}
              reason={sourceEditDisabledReason}
              onSelect={onToggleSourceEdit}
            />
          )}
          {timestamps && (
            <RowInsertItem
              testId="cell-menu-edit-timestamps"
              icon={<Clock className="me-2 h-3.5 w-3.5 shrink-0" />}
              label={t("editor.cellMenu.editTimestamps")}
              // A maintainer may OPEN it while the project is locked — the
              // form is what points them at the setting, so the entry must not
              // disable itself out of their reach. Everyone else gets the
              // reason here, where a disabled entry belongs.
              reason={timestamps.offerUnlock ? null : timestamps.disabledReason}
              onSelect={() => setTimesOpen(true)}
            />
          )}
          {/* AQU-2308: a milestone is about the FILE's divisions rather than
              this row, so it sits above the row's own structural actions —
              nearest the park entry, which is the other action that changes
              what the file shows rather than what a cell says. */}
          {onSetMilestone && (
            <RowInsertItem
              testId="cell-menu-set-milestone"
              icon={<Flag className="me-2 h-3.5 w-3.5 shrink-0" />}
              label={t("editor.cellMenu.setMilestone")}
              onSelect={onSetMilestone}
            />
          )}
          {parkable && (
            <RowInsertItem
              testId="cell-menu-toggle-hidden"
              icon={hidden
                ? <Eye className="me-2 h-3.5 w-3.5 shrink-0" />
                : <EyeOff className="me-2 h-3.5 w-3.5 shrink-0" />}
              label={hidden ? t("editor.row.showCell") : t("editor.row.hideCell")}
              reason={hiddenDisabledReason}
              onSelect={toggleHidden}
            />
          )}
          {!structural && (onSplitIntoLines || splitIntoLinesDisabledReason) && (
            <RowInsertItem
              testId="cell-menu-split-lines"
              icon={<Rows3 className="me-2 h-3.5 w-3.5 shrink-0" />}
              label={t("editor.splitLines.menuItem")}
              reason={splitIntoLinesDisabledReason}
              onSelect={onSplitIntoLines}
            />
          )}
          {structural && (
            <>
              <RowInsertItem
                testId="cell-menu-insert-above"
                icon={<ArrowUp className="me-2 h-3.5 w-3.5 shrink-0" />}
                label={t("editor.row.insertAbove")}
                reason={aboveDisabledReason}
                onSelect={onInsertAbove}
              />
              <RowInsertItem
                testId="cell-menu-insert-below"
                icon={<ArrowDown className="me-2 h-3.5 w-3.5 shrink-0" />}
                label={t("editor.row.insertBelow")}
                reason={belowDisabledReason}
                onSelect={onInsertBelow}
              />
              {(onSplitAtQuotes || splitDisabledReason) && (
                <RowInsertItem
                  testId="cell-menu-split-quotes"
                  icon={<Quote className="me-2 h-3.5 w-3.5 shrink-0" />}
                  label={t("editor.row.splitAtQuotes")}
                  reason={splitDisabledReason}
                  onSelect={onSplitAtQuotes}
                />
              )}
              {/* AQU-2426: after Insert below, where Split at quotes sits on text files. */}
              {(onSplitIntoLines || splitIntoLinesDisabledReason) && (
                <RowInsertItem
                  testId="cell-menu-split-lines"
                  icon={<Rows3 className="me-2 h-3.5 w-3.5 shrink-0" />}
                  label={t("editor.splitLines.menuItem")}
                  reason={splitIntoLinesDisabledReason}
                  onSelect={onSplitIntoLines}
                />
              )}
              <RowInsertItem
                testId="cell-menu-remove"
                icon={<X className="me-2 h-3.5 w-3.5 shrink-0" />}
                label={t("editor.row.removeLine")}
                reason={removeDisabledReason}
                onSelect={onRemove}
              />
            </>
          )}
          <CellExtensionActions fileId={fileId} cellId={cellId} cellRef={cellRef} />
        </ContextMenuContent>
      </ContextMenu>
    </CellMenuAnchorContext.Provider>
  )
}

/**
 * One direction inside the `+` menu.
 *
 * The reason rides INSIDE the item as a second line rather than in a tooltip,
 * and not by preference: the menu kit sets `data-disabled:pointer-events-none`
 * on every item, so hover never reaches a disabled one and a tooltip anchored
 * there would never open. Inline is better here anyway — always visible instead
 * of hover-gated, and a menu has the room for it.
 */
function RowInsertItem({
  testId,
  icon,
  label,
  reason,
  onSelect,
}: {
  testId: string
  icon: React.ReactNode
  label: string
  reason?: string | null
  onSelect?: () => void
}) {
  const disabled = Boolean(reason) || !onSelect
  return (
    <ContextMenuItem
      data-testid={testId}
      disabled={disabled}
      onClick={() => { if (!disabled) onSelect?.() }}
    >
      {icon}
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        {reason ? (
          <span data-testid={`${testId}-reason`} className="text-xs text-muted-foreground">
            {reason}
          </span>
        ) : null}
      </span>
    </ContextMenuItem>
  )
}

interface CellStoreRowProps {
  cellId: string
  cellStore: CellStore
  audioEntry?: CellAudioEntry
  backtranslation?: BacktranslationRecord
  projectId?: string | null
  lane?: string
  /** The row's place in the list, for what `children` reads from other rows. */
  index: number
  displayCellIds: readonly string[]
  timeOrdered: boolean
  children: (cell: CellData) => React.ReactNode
}

function useCrossRowKey(
  cellStore: CellStore,
  cellId: string,
  index: number,
  displayCellIds: readonly string[],
  timeOrdered: boolean,
): string {
  // Told on the table shell's own cadence, so a row whose answer changed
  // draws in the same wake-up the version in `extraData` used to give it.
  const subscribe = useCallback((listener: () => void) => subscribeAllCoalesced(cellStore, listener), [cellStore])
  const getSnapshot = useCallback(
    () => crossRowKey(cellStore, cellId, index, displayCellIds, timeOrdered),
    [cellStore, cellId, index, displayCellIds, timeOrdered],
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function CellStoreRow({
  cellId,
  cellStore,
  audioEntry,
  backtranslation,
  projectId,
  lane,
  index,
  displayCellIds,
  timeOrdered,
  children,
}: CellStoreRowProps) {
  const cell = useCellView(cellStore, cellId)
  const crossRow = useCrossRowKey(cellStore, cellId, index, displayCellIds, timeOrdered)
  const hydratedCell = useMemo(() => {
    if (!cell) return null
    return applyRowOverlays(cell, { audioEntry, backtranslation, projectId, lane })
  }, [audioEntry, backtranslation, cell, lane, projectId])
  // `children` reads the store for other rows when it is called. The key is
  // a dependency so that a change in those answers calls it again (the React
  // Compiler would otherwise keep the last result for the same cell).
  const rendered = useMemo(
    () => (hydratedCell ? readAtKey(crossRow, () => children(hydratedCell)) : null),
    [children, crossRow, hydratedCell],
  )

  if (!hydratedCell) return null
  return <>{rendered}</>
}

function readAtKey<T>(key: string, read: () => T): T {
  if (typeof key !== "string") throw new Error("unreachable: a cross-row key is a string")
  return read()
}

/**
 * Memoized row wrapper. Owns every per-cell derivation that used to live in
 * the parent render loop — `examples.get(id) ?? []` style lookups, the
 * `isActiveCue`/`hasOpenComments` booleans, the drag handler binding to
 * cell.id. Moving them here lets React.memo actually hold: when typing in
 * cell X rebuilds only X's CellData (per the useCells cache), rows for every
 * OTHER cell receive the same `cell` ref, same stable maps, same stable
 * callbacks — memo hits and they skip render entirely.
 *
 * The parent (EditorTable) still re-renders per keystroke; this wrapper is
 * the cutoff point where the re-render tree gets pruned.
 */
interface MemoizedRowProps {
  project: ProjectRecord
  cell: CellData
  /** The heard lines performing this row that hold a recording — see
   *  `linkedTakesByCell` on the table's props. */
  linkedTakes?: LinkedTake[]
  /** What the audio column shows — see `audioColumn` on the table. */
  audioColumn: AudioColumn
  /** Media redesign slice 2: see `audioOnlyLane` on the table. */
  audioOnlyLane: boolean
  /** AQU-2654: the next three are resolved per row by `RowWithUiState` from
   *  `RowUiStateContext`, never by the list's `renderItem`. */
  isEditorActive: boolean
  /** AQU-669: this cell is the single exclusive focus-pin owner (its id equals
   *  the table's `focusedRailCellId`). Drives the rail's focus pin so a stale
   *  focus-out on some other row can never keep its rail revealed. */
  isRowFocused: boolean
  /** AQU-2021: this cell's detail view is open as a pop-up modal. The table
   *  owns which cell that is — only one may be open, and previous/next walks
   *  the displayed list, which a row cannot see. */
  detailOpen: boolean
  /** AQU-2021: a cell precedes / follows this one in the displayed list, so
   *  the modal's previous / next control is live. */
  detailHasPrev: boolean
  detailHasNext: boolean
  /** AQU-2021: double-clicking the row opens its detail view. */
  onOpenCellDetail: (cellId: string) => void
  onCloseCellDetail: () => void
  /** AQU-2021: move the open modal one cell back (-1) or on (+1). */
  onStepCellDetail: (delta: 1 | -1) => void
  /** AQU-669: called when focus enters this row — sets the exclusive owner. */
  onRowFocusPin: (cellId: string) => void
  /** AQU-669: called when focus leaves this row — clears the owner if still ours. */
  onRowFocusRelease: (cellId: string) => void
  /** AQU-913: called when focus leaves this row — dismisses this cell's AI errors. */
  onClearCellErrors?: (cellId: string) => void
  onActivateEditor: ActivateEditor
  getEditorActivationVersion: () => number
  onDeactivateEditor: (cellId: string) => void
  username: string
  /** AQU-538: active target lane, carried into target-side emits. */
  activeLane: string
  editable: boolean
  /** FRO-273: reviewer (300) can validate but not edit. True whenever role ≥ REVIEWER. */
  canValidate: boolean
  /** True when the user may edit SOURCE text (source.cell.commit): cloud
   *  project_lead+ (500) on a non-live-linked project. See canEditSource. */
  canEditSource: boolean
  /** Why the source lane is force-locked (DCS pin), or null. Shown where the
   *  pencil would be, and surfaced when a mid-edit capability flip force-closes
   *  an open source editor. See useProjectPermissions.sourceReadOnlyReason. */
  sourceReadOnlyReason: string | null
  /** AQU-2675: why target lines are not editable (the read-only banner's
   *  reason), or null. Read by the AI-draft button's tooltip. */
  readOnlyReason?: string | null
  /** Phase 5 / AD-9: source has advanced since this target was last committed.
   *  Resolved once per file by the parent (membership look-up) so this prop
   *  is just a stable boolean — preserves the row's React.memo invariant. */
  isStaleSource: boolean
  /** FRO-477 (§6): this cell's ANCESTRY is stale (a further-upstream chain
   *  hop changed). Same "stable boolean, resolved by the parent" shape as
   *  `isStaleSource` above. */
  isUpstreamStaleSource: boolean
  onCellCommitted?: (cellId: string, committedEventId?: string) => void | Promise<void>
  /** AQU-1391: fires after a validation lands — the explicit gesture, or
   *  (AQU-1484) a settled auto-validated edit; the workspace auto-propagates
   *  the confirmed text to repeated source segments. */
  onValidated?: (cellId: string, gesture: RepetitionGesture) => void | Promise<void>
  /** AQU-1391: how many cells in this file share this cell's normalized
   *  source; undefined unless it repeats. AQU-2654: the row's own number, not
   *  the file's map — the map is rebuilt on every store emit. */
  repetitionCount?: number
  getPendingTargetEventId?: (cellId: string) => string | null
  reservePendingTargetCommit?: (cellId: string, eventId: string, parentId: string | null) => () => void
  onOptimisticEdit?: (cellId: string, patch: { value: string; valueHtml?: string }) => void
  lockHolderLabel: string | null
  presenceStore?: ProjectPresenceStore | null
  remoteChangedWhileFocused: boolean
  onClaimCell?: (cellId: string) => void
  onReleaseCell?: (cellId: string) => void
  onTargetPresenceSelection?: (cellId: string, selection: TargetPresenceSelection | null) => void
  onAckRemoteChange?: (cellId: string) => void
  isCompletionConfigured: boolean
  isCompletionAvailable: boolean
  /** AQU-1146: per-cell slice of the table's `examples` map, resolved by the
   *  parent so this row's props are scalars — the map's identity changes on
   *  every batch commit, and a `Map` prop would defeat `React.memo` on every
   *  row even when only one cell's entry changed. Same reasoning for
   *  `completingState`, `cellError`, and `previewText` below. */
  cellExamples: ScoredPair[]
  /** AQU-1393: resolves an example pair's file name / TMX flag for the panel. */
  exampleOriginFor?: (fileId: string) => ExampleOrigin | undefined
  completingState?: string
  cellError?: string
  previewText?: string
  healthRibbonPoint: HealthRibbonPoint
  fastIsoSpans?: readonly HealthDisplaySpan[]
  fastIsoIssues?: readonly CellIssueLine[]
  fastIsoBreakdown?: CellHealthBreakdown
  /** AQU-2654: this cell's slice of the table's `infractions` map. */
  cellInfractions: RuleInfraction[]
  ruleMap: Map<string, TranslationRule>
  // AQU-670: resolves whether the draft actually committed — the rail's
  // "Saved" confirmation reads it (matches the top-level props contract).
  onCompleteSingle: (cell: CellData, opts?: { regenerate?: boolean }) => void | Promise<boolean>
  /** p1-paragraph-ui-wiring: draft the whole paragraph group. Omit to hide the rail button. */
  onCompleteParagraph?: (cellId: string) => void
  onAlignStyles?: (cell: CellData) => void | Promise<boolean>
  /** p1-paragraph-ui-wiring: this cell's paragraph group size — set ONLY when
   *  `cell.paragraphStart === true` (computed by the parent from the ordered
   *  cell list). undefined ⇒ not a paragraph start, or a 1-cell group. */
  paragraphGroupSize?: number
  /** p1-paragraph-ui-wiring (coordinator follow-up): non-validated cell count
   *  in this cell's paragraph group — drives the confirm dialog's truthful
   *  "N of M" copy and the button's hide-when-nothing-to-draft gate. Set
   *  alongside `paragraphGroupSize`. */
  paragraphDraftableCount?: number
  /** p1-paragraph-ui-wiring (coordinator follow-up): true while ANY cell in
   *  this row's paragraph group is actively completing. AQU-1146: resolved
   *  by the parent (from the `completing` map and the group's member ids) so
   *  this row's prop is a stable scalar instead of the whole map. */
  paragraphGroupInFlight: boolean
  /**
   * AQU-1068 item 5: the source cell's menu, as PRIMITIVES ONLY.
   *
   * These props are shallow-compared by React.memo on every table render, so
   * an object or a closure here would re-render every rendered row on every
   * store bump. The reasons are strings the wrapper already computes; the
   * spans are the gap either side, as plain numbers; the actions live in
   * EditorActionsContext, which exists for exactly this.
   */
  insertAboveReason: string | null
  insertBelowReason: string | null
  removeReason: string | null
  /** Undefined ⇒ this row is offered no structural actions at all (the tier
   *  does not admit this person, or the source is mirrored upstream). */
  structuralEditing?: boolean
  /** True on a file with no clock, where a cell goes anywhere and the spans
   *  below are meaningless. */
  untimedInserts?: boolean
  insertAboveStartSec?: number
  insertAboveEndSec?: number
  insertBelowStartSec?: number
  insertBelowEndSec?: number
  /** The room this line has, for the timestamps form. Null at either end. */
  prevStartSec: number | null
  nextStartSec: number | null
  /** True when this file runs on a clock, so timestamps can be typed at all. */
  timedFile?: boolean
  isBacktranslationConfigured?: boolean
  /** AQU-2654: this cell's membership / entry / count, not the table's maps. */
  isBacktranslating?: boolean
  backtranslationError?: string
  onBacktranslate?: (cell: CellData, source: BacktranslationActionSource) => void
  onSaveBacktranslation?: (cell: CellData, btText: string, polished: boolean) => void
  onSaveGloss?: (cell: CellData, glossText: string) => void
  onSaveCellLabel?: (cell: CellData, label: string | null) => void
  getStatisticalBt?: (translatedText: string, cellId: string) => GlossQuery
  /** AQU-2654: bumps when the workspace replaces `getStatisticalBt` or
   *  `getAlignmentModel` (both identity-stable here). */
  btGettersSignal?: ChangeSignal
  getFootnoteDetails: (cellId: string) => CellFootnoteDetails
  openCommentCount: number
  onSeekToCue?: (cellId: string) => void
  onPauseCue?: () => void
  rowIndex: number
  /** AQU-610: 1-based ordinal among numbered (non-paratext) cells for sequential numbering. */
  contentNumber: number
  /** AQU-1759: "5a"/"5b" when this row is part of a verse split at its quotes. */
  versePart?: string
  lineNumbersEnabled: boolean
  cellLabelsEnabled: boolean
  sourceDirectionMode: DirectionMode
  targetDirectionMode: DirectionMode
  sourceTextDirection: TextDirection
  targetTextDirection: TextDirection
  gridCols: EditorGridCols
  castGutter: boolean
  ttsSettings?: ProjectTtsSettings
  isAnonymous?: boolean
  onJumpToCell?: (cellId: string) => void
  /** AQU-1636: this row's audio just started — ask the LIST to bring the row
   *  into view (never a DOM scroll; see `revealRowForPlayback` on the table). */
  onRevealForPlayback?: (cellId: string) => void
  micDenied?: boolean
  onOpenAudioSetup?: () => void
  onProjectChanged?: () => void
  /** Add-from-selection: create a terminology entry from selected source text. */
  onAddConceptFromSelection?: (draft: ConceptDraft) => void | Promise<void>
  addConceptBlockedReason?: string | null
  /** May this user APPROVE a term (enforce it), vs only suggest one? */
  canApproveConcept?: boolean
  /** AQU-1271: open project settings at the terminology section so the user can
   *  configure the prefixes/suffixes the add-popover's matcher offers. */
  onSetUpAffixes?: () => void
  onAskAiFromSelection?: (chip: ContextChip) => void
  onDragStart: (cellId: string) => void
  onDragEnter: (cellId: string) => void
  onSelectionPointerDown: (
    cellId: string,
    rowIndex: number,
    e: React.PointerEvent<HTMLButtonElement>,
  ) => void
  onNavigateCell: (cellId: string, direction: "prev" | "next") => void
  /** FRO-297: Called when Esc is pressed inside a cell editor — returns focus to the grid row. */
  onEscapeToGrid: (cellId: string) => void
  /** FRO-297: Arrow-key navigation while grid-row (not TipTap) is focused. */
  onGridRowKeyNav: (cellId: string, direction: "prev" | "next") => void
  getVoiceTakeCells: (startIndex: number, count: number) => CellData[]
  getTokenForFile?: (fileId: string) => Promise<string | null>
  /** FRO-207: Lazily returns the interlinear alignment model. */
  getAlignmentModel?: () => import("@/lib/completion/interlinear").AlignmentModel | null
  /** FRO-207: Called when user confirms/invalidates an alignment. */
  onAlignmentSeedChange?: (seed: import("@/lib/completion/interlinear").AlignmentSeed) => void
  /** FRO-251: per-file source-column font size in px. Defaults to 14 when absent. */
  sourceFontSize?: number
  /** FRO-251: per-file target-column font size in px. Defaults to 14 when absent. */
  targetFontSize?: number
  /** FRO-317: when true, USFM \f...\f* footnotes render below each cell. */
  showFootnotesInline?: boolean
  /** True when inline/tray footnote detail is already visible elsewhere. */
  footnotePanelActive?: boolean
  /** Current footnote display preference. */
  footnoteViewMode?: FootnoteViewMode
  /** When approved target renderings receive the subtle key-term highlight. */
  targetKeyTermHighlightMode?: TargetKeyTermHighlightMode
  /** Reports the target footnote currently hovered in this row. */
  onFootnoteHoverChange?: (hovered: { cellId: string; index: number } | null) => void
  /** Called after a target footnote is created. */
  onFootnoteCreated?: () => void
  sourceFootnoteNumberOffset: number
  targetFootnoteNumberOffset: number
  /** AQU-3004: how many lettered footnotes precede this cell in the chapter scope. */
  targetFootnoteLetterOffset: number
  /** AQU-3004: dominant target footnote style across the file, for fresh-session defaults in new chapters. */
  fileTargetFootnoteStyle: FootnoteMarkerStyle | null
  /** Scripture files number verse rows by canonical ref and leave headings unnumbered. */
  scriptureNumbering: boolean
}

/**
 * AQU-1118 (Sam, Oct 7): the line that is playing is marked on the row itself,
 * and the mark moves from row to row with playback. The Pause icon alone sat in
 * a closed ⋯ menu, so the move was invisible. The row reads the mark itself, so
 * a move re-renders the two rows it is between and not the table.
 */
function PlayingCueRow({ cellId, className, ...rest }: React.ComponentProps<"div"> & { cellId: string }) {
  const playing = useIsPlayingCue(cellId)
  return (
    <div
      {...rest}
      data-cell-id={cellId}
      data-cue-playing={playing ? "true" : undefined}
      aria-current={playing ? "time" : undefined}
      className={cn(
        className,
        // A bar drawn OVER the row's start edge rather than a border, so the
        // row's content never shifts as the mark moves from row to row.
        playing && "bg-primary/[0.07] before:pointer-events-none before:absolute before:inset-y-0 before:start-0 before:z-10 before:w-[3px] before:bg-primary",
      )}
    />
  )
}

/**
 * AQU-2654: which cell is being edited, which holds the rail's focus pin and
 * which has its detail modal open. One table-wide value read by a one-line
 * wrapper per row, so those three ids stay out of the list's `renderItem`
 * identity: a click into another cell re-renders the wrappers (one component
 * each) and `MemoizedRow`'s compare then lets through only the rows whose
 * answer changed.
 */
interface RowUiState {
  activeEditorCellId: string | null
  focusedRailCellId: string | null
  detailCellId: string | null
}
// AQU-2654 ("closed is unmounted"): every row owns these two dialogs and almost
// no row ever opens them. Not mounted until first opened, and not re-rendered
// while closed after that — see `mountOnFirstOpen`.
const RowParagraphDraftConfirmDialog = mountOnFirstOpen(ParagraphDraftConfirmDialog)
const RowAddFootnoteDialog = mountOnFirstOpen(AddFootnoteDialog)

// EditorRow is not compiled by the React Compiler (the compiler bails out on it), so
// every child element it builds is new on each of its renders. These two are
// handed props that are already stable; memoizing them is all it takes for a
// row render to stop re-rendering the ribbon (and its popover) and the
// validation control (and its popover and tooltip).
const RowHealthRibbon = React.memo(HealthRibbon)
const RowTargetValidationControl = React.memo(TargetValidationControl)

/**
 * `try { return await run() } catch (error) { … }` as a value, for EditorRow's
 * write paths: the React Compiler cannot compile a conditional, `??` or `?.`
 * inside a try statement, and every one of those paths has some.
 */
async function attemptAsync<T>(
  run: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    return { ok: false, error }
  }
}

/**
 * Runs `step` on the next animation frame, and again on each following frame
 * while it returns false, at most `retries` more times. Returns a cancel.
 * Used to focus an editor that mounts a frame or two after the state that
 * asked for it. Module-level: a function that re-schedules itself cannot be
 * compiled by the React Compiler inside a component.
 */
function onAnimationFrameUntil(step: () => boolean, retries: number): () => void {
  let attempts = 0
  let frame = 0
  const run = () => {
    frame = 0
    if (step() || attempts >= retries) return
    attempts += 1
    frame = window.requestAnimationFrame(run)
  }
  frame = window.requestAnimationFrame(run)
  return () => {
    if (frame) window.cancelAnimationFrame(frame)
  }
}

const NO_ROW_UI_STATE: RowUiState = { activeEditorCellId: null, focusedRailCellId: null, detailCellId: null }
const RowUiStateContext = React.createContext<RowUiState>(NO_ROW_UI_STATE)

type RibbonReader = Pick<ReadonlyMap<string, HealthRibbonPoint>, "get">

/**
 * AQU-2655: the newest health ribbon reader, for rows to follow their own
 * point. The reader is rebuilt on every store version and its points keep
 * their identity while their values are the same
 * (`src/lib/health/ribbon-inputs.ts::stabilizeRibbonPoints`), so a
 * subscriber re-renders only when its own point changed.
 */
interface RibbonPointStore {
  get(cellId: string): HealthRibbonPoint
  set(reader: RibbonReader): void
  subscribe(listener: () => void): () => void
}

function createRibbonPointStore(initial: RibbonReader): RibbonPointStore {
  const points = createRowSliceStore(initial)
  return { ...points, get: (cellId) => points.get(cellId) ?? HEALTH_DISABLED_POINT }
}

const HealthRibbonContext = React.createContext<RibbonPointStore>(createRibbonPointStore(EMPTY_RIBBON))

interface RowSlices {
  infractions: RowSliceStore<RuleInfraction[]>
  paragraphGroups: RowSliceStore<ParagraphGroupInfo>
}

const RowSliceContext = React.createContext<RowSlices>({
  infractions: createRowSliceStore(EMPTY_INFRACTION_MAP),
  paragraphGroups: createRowSliceStore(EMPTY_PARAGRAPH_GROUPS),
})

type RowWithUiStateProps = Omit<
  MemoizedRowProps,
  | "isEditorActive" | "isRowFocused" | "detailOpen" | "healthRibbonPoint"
  | "cellInfractions" | "paragraphGroupSize" | "paragraphDraftableCount" | "paragraphGroupInFlight"
> & {
  /** The table's map of cells being drafted, for the paragraph group's
   *  in-flight flag. Not handed on to the row. */
  completing: Map<string, string>
}

function RowWithUiState({ completing, ...props }: RowWithUiStateProps) {
  const ui = React.useContext(RowUiStateContext)
  const cellId = props.cell.id
  const ribbonPoints = React.useContext(HealthRibbonContext)
  const healthRibbonPoint = useSyncExternalStore(ribbonPoints.subscribe, () => ribbonPoints.get(cellId))
  const slices = React.useContext(RowSliceContext)
  const cellInfractions = useSyncExternalStore(
    slices.infractions.subscribe,
    () => slices.infractions.get(cellId) ?? EMPTY_INFRACTIONS,
  )
  // p1-paragraph-ui-wiring (Task 3): only paragraph-start cells carry group
  // info; every other row gets undefined so its rail button gate
  // (paragraphGroupSize !== undefined) resolves false.
  const isParagraphStart = props.cell.paragraphStart === true
  const paragraphGroup = useSyncExternalStore(
    slices.paragraphGroups.subscribe,
    () => (isParagraphStart ? slices.paragraphGroups.get(cellId) : undefined),
  )
  // AQU-1146: resolved here (once per rendered row) instead of inside
  // MemoizedRow so the row's props stay per-cell scalars — see
  // `MemoizedRowProps.paragraphGroupInFlight`.
  const paragraphGroupInFlight = paragraphGroup?.memberIds?.some((id) => {
    const state = completing.get(id)
    return state === "searching" || state === "generating" || state === "aligning"
  }) ?? false
  return (
    <MemoizedRow
      {...props}
      healthRibbonPoint={healthRibbonPoint}
      cellInfractions={cellInfractions}
      paragraphGroupSize={paragraphGroup?.size}
      paragraphDraftableCount={paragraphGroup?.draftableCount}
      paragraphGroupInFlight={paragraphGroupInFlight}
      isEditorActive={ui.activeEditorCellId === cellId}
      isRowFocused={isRailFocusPinned(ui.focusedRailCellId, cellId)}
      detailOpen={ui.detailCellId === cellId}
    />
  )
}

const MemoizedRow = React.memo(function MemoizedRow(props: MemoizedRowProps) {
  const {
    cell, linkedTakes, audioColumn, audioOnlyLane, cellExamples, exampleOriginFor, completingState, cellError, previewText, healthRibbonPoint, fastIsoSpans, fastIsoIssues, fastIsoBreakdown, cellInfractions,
    isBacktranslating, backtranslationError, openCommentCount,
    rowIndex, contentNumber, versePart, gridCols, castGutter, ttsSettings,
    onDragStart: onDragStartParent, onDragEnter: onDragEnterParent,
    onSelectionPointerDown: onSelectionPointerDownParent,
    onNavigateCell: onNavigateCellParent,
    onEscapeToGrid: onEscapeToGridParent,
    onGridRowKeyNav: onGridRowKeyNavParent,
    getVoiceTakeCells,
    getTokenForFile,
    getAlignmentModel,
    onAlignmentSeedChange,
    sourceFontSize,
    targetFontSize,
    isEditorActive,
    isRowFocused,
    detailOpen,
    detailHasPrev,
    detailHasNext,
    onOpenCellDetail,
    onCloseCellDetail,
    onStepCellDetail,
    onRowFocusPin,
    onRowFocusRelease,
    onClearCellErrors,
    onActivateEditor,
    getEditorActivationVersion,
    onDeactivateEditor,
    project, username, activeLane, editable, canValidate, canEditSource, sourceReadOnlyReason, readOnlyReason, isCompletionConfigured, isCompletionAvailable,
    ruleMap, onCompleteSingle, onCompleteParagraph, onAlignStyles, paragraphGroupSize,
    paragraphDraftableCount, paragraphGroupInFlight,
    insertAboveReason, insertBelowReason, removeReason,
    structuralEditing, untimedInserts,
    insertAboveStartSec, insertAboveEndSec, insertBelowStartSec, insertBelowEndSec,
    prevStartSec, nextStartSec, timedFile,
    isBacktranslationConfigured, onBacktranslate, onSaveBacktranslation, onSaveGloss, onSaveCellLabel, getStatisticalBt, btGettersSignal,
    getFootnoteDetails,
    onSeekToCue, onPauseCue, lineNumbersEnabled, scriptureNumbering, cellLabelsEnabled,
    sourceDirectionMode, targetDirectionMode, sourceTextDirection, targetTextDirection, isAnonymous,
    onJumpToCell, onRevealForPlayback, micDenied, onProjectChanged, onAddConceptFromSelection, addConceptBlockedReason, canApproveConcept, onSetUpAffixes, onAskAiFromSelection,
    onOpenAudioSetup,
    onCellCommitted, onValidated, repetitionCount, getPendingTargetEventId, reservePendingTargetCommit, onOptimisticEdit, lockHolderLabel, presenceStore, remoteChangedWhileFocused,
    onClaimCell, onReleaseCell, onTargetPresenceSelection, onAckRemoteChange,
    isStaleSource,
    isUpstreamStaleSource,
    showFootnotesInline,
    footnotePanelActive,
    footnoteViewMode = "off",
    targetKeyTermHighlightMode = "never",
    onFootnoteHoverChange,
    onFootnoteCreated,
    sourceFootnoteNumberOffset,
    targetFootnoteNumberOffset,
    targetFootnoteLetterOffset,
    fileTargetFootnoteStyle,
  } = props

  const cellId = cell.id
  if (isPerfLogEnabled()) {
    // AQU-1069: keyed by the full cell id — a leading UUIDv7 slice is the
    // millisecond clock, so it is shared by every cell of one import and
    // collapsed all rows into a single bucket.
    rowRenders.set(cellId, (rowRenders.get(cellId) ?? 0) + 1)
  }
  const highlights = useMemo(() => buildHighlightsFromExamples(cellExamples), [cellExamples])

  const { active: activeInfractions, waived: waivedInfractions } = useMemo(
    () => partitionInfractions(cellInfractions, cell.waivers),
    [cellInfractions, cell.waivers],
  )

  const isLoading = completingState === "searching" || completingState === "generating" || completingState === "aligning"
  // p1-paragraph-ui-wiring (coordinator follow-up): `paragraphGroupInFlight`
  // is true while ANY cell in this row's paragraph group is ACTIVELY
  // completing — not just this row's own (a validated start cell never gets
  // one post-skip, so relying on `isLoading` alone would let a second click
  // re-fire completeParagraph mid-fan-out). AQU-1146: resolved by the parent
  // from the full `completing` map + the group's member ids, and handed to
  // this row as a stable boolean prop (see `MemoizedRowProps`).
  // Streaming preview text — populated chunk-by-chunk by useCompletion's
  // onChunk handler. We surface it in the target column so the user sees
  // tokens arrive in real time instead of waiting for the LLM to finish
  // AND the commit-to-outbox chain to land (which adds a network hop).
  const completionPreview = previewText
  const loadingPhase: "searching" | "generating" | "aligning" | null =
    completingState === "searching"
      ? "searching"
      : completingState === "generating"
        ? "generating"
        : completingState === "aligning"
          ? "aligning"
          : null
  const error = cellError

  // Bind the stable parent (cellId) => void handlers to this row's cellId.
  // Stable per-row because both parent callbacks and cellId are stable.
  const handleDragStart = useCallback(() => onDragStartParent(cellId), [onDragStartParent, cellId])
  const handleDragEnter = useCallback(() => onDragEnterParent(cellId), [onDragEnterParent, cellId])
  const handleSelectionPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => onSelectionPointerDownParent(cellId, rowIndex, e),
    [onSelectionPointerDownParent, cellId, rowIndex],
  )
  const handleNavigateCell = useCallback(
    (direction: "prev" | "next") => onNavigateCellParent(cellId, direction),
    [onNavigateCellParent, cellId],
  )
  const handleEscapeToGrid = useCallback(
    () => onEscapeToGridParent(cellId),
    [onEscapeToGridParent, cellId],
  )
  const handleGridRowKeyNav = useCallback(
    (direction: "prev" | "next") => onGridRowKeyNavParent(cellId, direction),
    [onGridRowKeyNavParent, cellId],
  )

  return (
    <div
      className={cn(
        // Outer wrapper is the list item's measured spacer. Rows are now a
        // flush, continuous list (Linear flat model), so there's no inset/gap
        // here — the row's own px-4 and its border-b divider do the work.
        // (Margins here would interfere with dynamic row measurement.)
      )}
    >
      <EditorRow
        project={project}
        cell={cell}
        linkedTakes={linkedTakes}
        audioColumn={audioColumn}
        audioOnlyLane={audioOnlyLane}
        isEditorActive={isEditorActive}
        isRowFocused={isRowFocused}
        onRowFocusPin={onRowFocusPin}
        onRowFocusRelease={onRowFocusRelease}
        onClearCellErrors={onClearCellErrors}
        onActivateEditor={onActivateEditor}
        getEditorActivationVersion={getEditorActivationVersion}
        onDeactivateEditor={onDeactivateEditor}
        username={username}
        activeLane={activeLane}
        editable={editable}
        canValidate={canValidate}
        canEditSource={canEditSource}
        sourceReadOnlyReason={sourceReadOnlyReason}
        readOnlyReason={readOnlyReason}
        isStaleSource={isStaleSource}
        isUpstreamStaleSource={isUpstreamStaleSource}
        isCompletionConfigured={isCompletionConfigured}
        isCompletionAvailable={isCompletionAvailable}
        isLoading={isLoading}
        completionPreview={completionPreview}
        loadingPhase={loadingPhase}
        cellExamples={cellExamples}
        exampleOriginFor={exampleOriginFor}
        highlights={highlights}
        error={error}
        healthRibbonPoint={healthRibbonPoint}
        fastIsoSpans={fastIsoSpans}
        fastIsoIssues={fastIsoIssues}
        fastIsoBreakdown={fastIsoBreakdown}
        cellInfractions={activeInfractions}
        waivedInfractions={waivedInfractions}
        ruleMap={ruleMap}
        onCompleteSingle={onCompleteSingle}
        onCompleteParagraph={onCompleteParagraph}
        onAlignStyles={onAlignStyles}
        paragraphGroupSize={paragraphGroupSize}
        paragraphDraftableCount={paragraphDraftableCount}
        paragraphGroupInFlight={paragraphGroupInFlight}
        insertAboveReason={insertAboveReason}
        insertBelowReason={insertBelowReason}
        removeReason={removeReason}
        structuralEditing={structuralEditing}
        untimedInserts={untimedInserts}
        insertAboveStartSec={insertAboveStartSec}
        insertAboveEndSec={insertAboveEndSec}
        insertBelowStartSec={insertBelowStartSec}
        insertBelowEndSec={insertBelowEndSec}
        prevStartSec={prevStartSec}
        nextStartSec={nextStartSec}
        timedFile={timedFile}
        isBacktranslationConfigured={isBacktranslationConfigured}
        isBacktranslating={isBacktranslating}
        backtranslationError={backtranslationError}
        onBacktranslate={onBacktranslate}
        onSaveBacktranslation={onSaveBacktranslation}
        onSaveGloss={onSaveGloss}
        onSaveCellLabel={onSaveCellLabel}
        getStatisticalBt={getStatisticalBt}
        btGettersSignal={btGettersSignal}
        getFootnoteDetails={getFootnoteDetails}
        openCommentCount={openCommentCount}
        onSeekToCue={onSeekToCue}
        onPauseCue={onPauseCue}
        rowIndex={rowIndex}
        contentNumber={contentNumber}
        versePart={versePart}
        lineNumbersEnabled={lineNumbersEnabled}
        scriptureNumbering={scriptureNumbering}
        cellLabelsEnabled={cellLabelsEnabled}
        sourceDirectionMode={sourceDirectionMode}
        targetDirectionMode={targetDirectionMode}
        sourceTextDirection={sourceTextDirection}
        targetTextDirection={targetTextDirection}
        gridCols={gridCols}
        castGutter={castGutter}
        ttsSettings={ttsSettings}
        isAnonymous={isAnonymous}
        onJumpToCell={onJumpToCell}
        onRevealForPlayback={onRevealForPlayback}
        micDenied={micDenied}
        onOpenAudioSetup={onOpenAudioSetup}
        onProjectChanged={onProjectChanged}
        onAddConceptFromSelection={onAddConceptFromSelection}
        addConceptBlockedReason={addConceptBlockedReason}
        canApproveConcept={canApproveConcept}
        onSetUpAffixes={onSetUpAffixes}
        onAskAiFromSelection={onAskAiFromSelection}
        onDragStart={handleDragStart}
        onDragEnter={handleDragEnter}
        onSelectionPointerDown={handleSelectionPointerDown}
        onNavigateCell={handleNavigateCell}
        onEscapeToGrid={handleEscapeToGrid}
        onGridRowKeyNav={handleGridRowKeyNav}
        getVoiceTakeCells={getVoiceTakeCells}
        getTokenForFile={getTokenForFile}
        getAlignmentModel={getAlignmentModel}
        onAlignmentSeedChange={onAlignmentSeedChange}
        onCellCommitted={onCellCommitted}
        onValidated={onValidated}
        repetitionCount={repetitionCount}
        getPendingTargetEventId={getPendingTargetEventId}
        reservePendingTargetCommit={reservePendingTargetCommit}
        onOptimisticEdit={onOptimisticEdit}
        lockHolderLabel={lockHolderLabel}
        presenceStore={presenceStore}
        remoteChangedWhileFocused={remoteChangedWhileFocused}
        onClaimCell={onClaimCell}
        onReleaseCell={onReleaseCell}
        onTargetPresenceSelection={onTargetPresenceSelection}
        onAckRemoteChange={onAckRemoteChange}
        sourceFontSize={sourceFontSize}
        targetFontSize={targetFontSize}
        showFootnotesInline={showFootnotesInline}
        footnotePanelActive={footnotePanelActive}
        footnoteViewMode={footnoteViewMode}
        targetKeyTermHighlightMode={targetKeyTermHighlightMode}
        onFootnoteHoverChange={onFootnoteHoverChange}
        onFootnoteCreated={onFootnoteCreated}
        sourceFootnoteNumberOffset={sourceFootnoteNumberOffset}
        targetFootnoteNumberOffset={targetFootnoteNumberOffset}
        targetFootnoteLetterOffset={targetFootnoteLetterOffset}
        fileTargetFootnoteStyle={fileTargetFootnoteStyle}
        detailOpen={detailOpen}
        detailHasPrev={detailHasPrev}
        detailHasNext={detailHasNext}
        onOpenCellDetail={onOpenCellDetail}
        onCloseCellDetail={onCloseCellDetail}
        onStepCellDetail={onStepCellDetail}
      />
    </div>
  )
}, memoizedRowPropsEqual)

interface EditorRowProps {
  project: ProjectRecord
  cell: CellData
  /** The heard lines performing this row that hold a recording, in film order
   *  — see `linkedTakesByCell` on the table's props. */
  linkedTakes?: LinkedTake[]
  /** The file's audio column: absent on a file with no audio, a placeholder
   *  while its recordings are read, else the line's audio check. */
  audioColumn: AudioColumn
  /** Media redesign slice 2: no text check mark in an Audio language. */
  audioOnlyLane?: boolean
  isEditorActive: boolean
  /** AQU-2021: this cell's detail view is open as a pop-up modal. The table
   *  owns which cell that is — only one may be open, and previous/next walks
   *  the displayed list, which a row cannot see. */
  detailOpen: boolean
  /** AQU-2021: a cell precedes / follows this one in the displayed list, so
   *  the modal's previous / next control is live. */
  detailHasPrev: boolean
  detailHasNext: boolean
  /** AQU-2021: double-clicking the row opens its detail view. */
  onOpenCellDetail: (cellId: string) => void
  onCloseCellDetail: () => void
  /** AQU-2021: move the open modal one cell back (-1) or on (+1). */
  onStepCellDetail: (delta: 1 | -1) => void
  /** AQU-669: this row is the single exclusive focus-pin owner. */
  isRowFocused: boolean
  /** AQU-669: report focus entering / leaving this row to the exclusive owner. */
  onRowFocusPin: (cellId: string) => void
  onRowFocusRelease: (cellId: string) => void
  /** AQU-913: dismiss this cell's inline AI errors when focus leaves the row. */
  onClearCellErrors?: (cellId: string) => void
  onActivateEditor: ActivateEditor
  getEditorActivationVersion: () => number
  onDeactivateEditor: (cellId: string) => void
  username: string
  /** AQU-538: active target lane. Passed into `target.cell.commit` and
   *  validate/unvalidate emits as `targetLang` (`''` omitted on the wire). */
  activeLane: string
  editable: boolean
  /** FRO-273: reviewer (300) can validate but not edit. True whenever role ≥ REVIEWER. */
  canValidate: boolean
  /** True when the user may edit SOURCE text (source.cell.commit): cloud
   *  project_lead+ (500) on a non-live-linked project. Surfaces the per-cell
   *  "Edit source" affordance. See useProjectPermissions.canEditSource. */
  canEditSource: boolean
  /** Why the source lane is force-locked (DCS pin), or null. Renders a lock
   *  hint where the pencil would be and is the message shown when a mid-edit
   *  capability flip force-closes the source editor. */
  sourceReadOnlyReason: string | null
  /** AQU-2675: see the row wrapper's prop of the same name. */
  readOnlyReason?: string | null
  /** Phase 5 / AD-9 — true when the source has advanced since the last
   *  target commit. Renders a small warning badge next to the validation
   *  status. Computed once-per-file by the parent. */
  isStaleSource: boolean
  /** FRO-477 (§6) — true when this cell's ANCESTRY is stale (a further-
   *  upstream chain hop changed). Renders the violet/dotted second tone.
   *  Same once-per-file computation shape as `isStaleSource`. */
  isUpstreamStaleSource: boolean
  onCellCommitted?: (cellId: string, committedEventId?: string) => void
  /** AQU-1391: fires after a validation lands — the explicit gesture, or
   *  (AQU-1484) a settled auto-validated edit; the workspace auto-propagates
   *  the confirmed text to repeated source segments. */
  onValidated?: (cellId: string, gesture: RepetitionGesture) => void | Promise<void>
  /** AQU-1391: how many cells in this file share THIS cell's normalized
   *  source. Undefined (or < 2) when it isn't a repetition — no badge. */
  repetitionCount?: number
  getPendingTargetEventId?: (cellId: string) => string | null
  reservePendingTargetCommit?: (cellId: string, eventId: string, parentId: string | null) => () => void
  onOptimisticEdit?: (cellId: string, patch: { value: string; valueHtml?: string }) => void
  lockHolderLabel: string | null
  presenceStore?: ProjectPresenceStore | null
  remoteChangedWhileFocused: boolean
  onClaimCell?: (cellId: string) => void
  onReleaseCell?: (cellId: string) => void
  onTargetPresenceSelection?: (cellId: string, selection: TargetPresenceSelection | null) => void
  onAckRemoteChange?: (cellId: string) => void
  isCompletionConfigured: boolean
  isCompletionAvailable: boolean
  isLoading: boolean
  /** Streaming completion text for this cell, while `isLoading` is true.
   *  Undefined when no completion is in flight. Empty string is possible
   *  in the brief window between "searching" and the first token. */
  completionPreview: string | undefined
  /** Which phase of the completion is currently running, if any. Drives the
   *  placeholder copy ("Looking up examples…" vs "Generating…"). */
  loadingPhase: "searching" | "generating" | "aligning" | null
  cellExamples: ScoredPair[]
  exampleOriginFor?: (fileId: string) => ExampleOrigin | undefined
  highlights: ReturnType<typeof buildHighlightsFromExamples>
  error?: string
  healthRibbonPoint: HealthRibbonPoint
  fastIsoSpans?: readonly HealthDisplaySpan[]
  fastIsoIssues?: readonly CellIssueLine[]
  fastIsoBreakdown?: CellHealthBreakdown
  cellInfractions: RuleInfraction[]
  waivedInfractions: RuleInfraction[]
  ruleMap: Map<string, TranslationRule>
  // AQU-670: resolves whether the draft actually committed — see above.
  onCompleteSingle: (cell: CellData, opts?: { regenerate?: boolean }) => void | Promise<boolean>
  /** p1-paragraph-ui-wiring: draft the whole paragraph group. Omit to hide the rail button. */
  onCompleteParagraph?: (cellId: string) => void
  onAlignStyles?: (cell: CellData) => void | Promise<boolean>
  /** p1-paragraph-ui-wiring: this cell's paragraph group size — set ONLY when
   *  `cell.paragraphStart === true`. undefined ⇒ not a start, or a 1-cell group. */
  paragraphGroupSize?: number
  /** p1-paragraph-ui-wiring (coordinator follow-up): non-validated cell count
   *  in the group — drives the confirm dialog's truthful "N of M" copy and
   *  the button's hide-when-nothing-to-draft gate. */
  paragraphDraftableCount?: number
  /** p1-paragraph-ui-wiring (coordinator follow-up): true while ANY cell in
   *  the group has an in-flight completion — disables the button and blocks
   *  a duplicate `completeParagraph` call mid-fan-out. */
  paragraphGroupInFlight?: boolean
  /** AQU-1068 item 5 — the source cell's menu. Primitives only; see the
   *  matching block on MemoizedRowProps for why. */
  insertAboveReason?: string | null
  insertBelowReason?: string | null
  removeReason?: string | null
  structuralEditing?: boolean
  untimedInserts?: boolean
  insertAboveStartSec?: number
  insertAboveEndSec?: number
  insertBelowStartSec?: number
  insertBelowEndSec?: number
  prevStartSec?: number | null
  nextStartSec?: number | null
  timedFile?: boolean
  isBacktranslationConfigured?: boolean
  isBacktranslating?: boolean
  backtranslationError?: string
  onBacktranslate?: (cell: CellData, source: BacktranslationActionSource) => void
  onSaveBacktranslation?: (cell: CellData, btText: string, polished: boolean) => void
  onSaveGloss?: (cell: CellData, glossText: string) => void
  onSaveCellLabel?: (cell: CellData, label: string | null) => void
  getStatisticalBt?: (translatedText: string, cellId: string) => GlossQuery
  /** AQU-2654: see `MemoizedRowProps.btGettersSignal`. */
  btGettersSignal?: ChangeSignal
  getFootnoteDetails: (cellId: string) => CellFootnoteDetails
  /** FRO-207: Lazily returns the interlinear alignment model. */
  getAlignmentModel?: () => import("@/lib/completion/interlinear").AlignmentModel | null
  /** FRO-207: Called when user confirms/invalidates an alignment. */
  onAlignmentSeedChange?: (seed: import("@/lib/completion/interlinear").AlignmentSeed) => void
  openCommentCount: number
  onSeekToCue?: (cellId: string) => void
  onPauseCue?: () => void
  onDragStart: () => void
  onDragEnter: () => void
  onSelectionPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void
  onNavigateCell: (direction: "prev" | "next") => void
  /** FRO-297: Esc inside TipTap — commit + return focus to the grid row wrapper. */
  onEscapeToGrid: () => void
  /** FRO-297: Arrow/j/k navigation while grid row wrapper is focused (not TipTap). */
  onGridRowKeyNav: (direction: "prev" | "next") => void
  getVoiceTakeCells: (startIndex: number, count: number) => CellData[]
  rowIndex: number
  /** AQU-610: 1-based ordinal among numbered (non-paratext) cells for sequential numbering. */
  contentNumber: number
  /** AQU-1759: "5a"/"5b" when this row is part of a verse split at its quotes. */
  versePart?: string
  lineNumbersEnabled: boolean
  /** Scripture files number verse rows by canonical ref and leave headings unnumbered. */
  scriptureNumbering: boolean
  cellLabelsEnabled: boolean
  sourceDirectionMode: DirectionMode
  targetDirectionMode: DirectionMode
  sourceTextDirection: TextDirection
  targetTextDirection: TextDirection
  gridCols: EditorGridCols
  castGutter: boolean
  ttsSettings?: ProjectTtsSettings
  isAnonymous?: boolean
  onJumpToCell?: (cellId: string) => void
  /** AQU-1636: this row's audio just started — ask the LIST to bring the row
   *  into view (never a DOM scroll; see `revealRowForPlayback` on the table). */
  onRevealForPlayback?: (cellId: string) => void
  micDenied?: boolean
  onOpenAudioSetup?: () => void
  onProjectChanged?: () => void
  /** Add-from-selection: create a terminology entry from selected source text. */
  onAddConceptFromSelection?: (draft: ConceptDraft) => void | Promise<void>
  addConceptBlockedReason?: string | null
  /** May this user APPROVE a term (enforce it), vs only suggest one? */
  canApproveConcept?: boolean
  /** AQU-1271: open project settings at the terminology section so the user can
   *  configure the prefixes/suffixes the add-popover's matcher offers. */
  onSetUpAffixes?: () => void
  onAskAiFromSelection?: (chip: ContextChip) => void
  getTokenForFile?: (fileId: string) => Promise<string | null>
  /** FRO-251: per-file source-column font size in px. Defaults to 14 when absent. */
  sourceFontSize?: number
  /** FRO-251: per-file target-column font size in px. Defaults to 14 when absent. */
  targetFontSize?: number
  /** FRO-317: when true, USFM \f...\f* footnotes render below the cell row. */
  showFootnotesInline?: boolean
  /** True when inline/tray footnote detail is already visible elsewhere. */
  footnotePanelActive?: boolean
  /** Current footnote display preference. */
  footnoteViewMode?: FootnoteViewMode
  /** When approved target renderings receive the subtle key-term highlight. */
  targetKeyTermHighlightMode?: TargetKeyTermHighlightMode
  /** Reports the target footnote currently hovered in this row. */
  onFootnoteHoverChange?: (hovered: { cellId: string; index: number } | null) => void
  /** Called after a target footnote is created. */
  onFootnoteCreated?: () => void
  sourceFootnoteNumberOffset: number
  targetFootnoteNumberOffset: number
  /** AQU-3004: how many lettered footnotes (a, b, c…) precede this cell's
   *  first footnote in the chapter scope, so the letter sequence continues
   *  across verses. */
  targetFootnoteLetterOffset: number
  /** AQU-3004: dominant target footnote style across the file, so opening Add
   *  Footnote in a new chapter preserves Lettered ("a") even in a fresh session. */
  fileTargetFootnoteStyle: FootnoteMarkerStyle | null
}

// SelectionTermActions was replaced by SourceSelectionToolbar (./SourceSelectionToolbar),
// which adds an "Ask AI" action and matches the editor hover-rail aesthetic.

// ────────────────────────────────────────────────────────────────────────────
// SourceWithTermLookup — renders source plain text with a TermLookupPopover
// trigger over every span matching an active concept (multi-word terms and
// wildcards included, via the shared matcher). Text outside a match renders
// plain (no popover cost).
// When no concepts are configured the component falls back to a plain
// HighlightedText so there's zero overhead on projects that don't use
// the terminology feature.
// ────────────────────────────────────────────────────────────────────────────

interface SourceWithTermLookupProps {
  text: string
  highlights: ReturnType<typeof buildHighlightsFromExamples>
  ranges: RangeHighlight[]
  showEvidence: boolean
  onRangeClick?: (ruleId: string, anchor: HTMLElement) => void
  concepts: Concept[]
  /** Project affix inventory + fold defaults feeding the shared matcher. */
  termMatching?: TermMatchingSettings
  onViewConcept?: (conceptId: string) => void
  /** Render as an inline span (used per-segment by UsfmSourceText). */
  inline?: boolean
  /** When true, note chips stay markers because detail is shown in a panel. */
  footnotePanelActive?: boolean
  footnoteNumberOffset?: number
}

export function SourceWithTermLookup({
  text,
  highlights,
  ranges,
  showEvidence,
  onRangeClick,
  concepts,
  termMatching,
  onViewConcept,
  inline = false,
}: SourceWithTermLookupProps) {
  // All hooks must run unconditionally before any early return.
  // AQU-2654: one active list per termbase array, shared by every row — a
  // filter per row gave each row its own array, and so its own empty caches.
  const activeConcepts = activeConceptsOf(concepts)

  // Match whole terms over the full text with the shared matcher, not
  // word-by-word: a multi-word concept ("Holy Spirit", "son of man") is never
  // equal to a single token, so an index keyed by token could never highlight
  // one. AQU-1272: the CONCEPT is matched, not just its headword string, so the
  // popover lights up on the same occurrences as the chips, enforcement and the
  // per-term stats — wildcards (`grac*` → grace/graced), mark folding, the
  // project's affix inventory, extra `match.forms` and `excludedForms` included.
  //
  // AQU-2654: only the concepts that CAN match this text are run — the
  // matcher's candidate index answers that in one pass over the text, so a row
  // costs what its own terms cost, not the size of the glossary. Each kept
  // span remembers the concepts that matched exactly it, so the popover knows
  // it has something to show without looking the surface up again.
  //
  // AQU-2655: `null` while a dense screen's term patterns compile in idle
  // slices; the text draws plain, marked busy, until its highlights are ready.
  const matches = useSourceTermMatches(text, activeConcepts, termMatching)

  // Fast path: no active concepts → plain HighlightedText, zero popover cost.
  // Font size inherits from the source column wrapper (per-file pref) — no
  // fixed text-* class here.
  if (activeConcepts.length === 0 || matches === null || matches.length === 0) {
    const Wrapper = inline ? "span" : "div"
    return (
      <Wrapper aria-busy={matches === null ? true : undefined}>
        <HighlightedText
          text={text}
          highlights={highlights}
          ranges={ranges}
          showEvidence={showEvidence}
          onRangeClick={onRangeClick}
        />
      </Wrapper>
    )
  }

  // Build the inline spans: text between matches renders plain; each match is
  // wrapped with TermLookupPopover.
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (let i = 0; i < matches.length; i++) {
    const { start, end, concepts: matchedConcepts } = matches[i]
    if (start > cursor) {
      parts.push(
        highlightedSlice(`gap-${i}`, text.slice(cursor, start), clipRangesToTextSlice(ranges, cursor, start), undefined, onRangeClick),
      )
    }
    const matchedText = text.slice(start, end)
    parts.push(
      <TermLookupPopover
        key={`term-${i}`}
        sourceTerm={matchedText}
        concepts={activeConcepts}
        knownConcepts={matchedConcepts}
        termMatching={termMatching}
        onViewConcept={onViewConcept}
      >
        <span className="terminology-highlight">
          {/* AQU-2659: a finding on this term takes the click for its rule
              card and then lets it reach the trigger, so the lookup opens too. */}
          {highlightedSlice("term", matchedText, clipRangesToTextSlice(ranges, start, end), undefined, onRangeClick, true)}
        </span>
      </TermLookupPopover>,
    )
    cursor = end
  }
  // Trailing text after the last match.
  if (cursor < text.length) {
    parts.push(
      highlightedSlice("gap-tail", text.slice(cursor), clipRangesToTextSlice(ranges, cursor, text.length), undefined, onRangeClick),
    )
  }

  const Wrapper = inline ? "span" : "div"
  return (
    <Wrapper>
      {parts}
    </Wrapper>
  )
}

// ---------------------------------------------------------------------------
// USFM display rendering (FRO-317 follow-up)
// ---------------------------------------------------------------------------
// Cell text stores intra-verse USFM markers verbatim (lossless round-trip),
// but the editor must never show raw `\f + \fr 2:1 \ft …\f*` / `\w …\w*` to a
// translator. UsfmSourceText segments the raw text for display: character
// markers are unwrapped, structural markers become line breaks, and notes
// (footnotes/endnotes/crossrefs) collapse into superscript chips that open a
// popover. The stored value is untouched — violation ranges are clipped from
// raw-text offsets into each segment via clipRangesToSegment.



function footnoteMarkerOptions(
  targetText: string,
  anchor: FootnoteInsertionAnchor | null,
  numberOffset: number,
  letterOffset: number,
  /** Passed in because this is a plain function and `t` is a hook; the option's
   *  `label`/`description` are rendered by AddFootnoteDialog. */
  t: TFunction,
): Record<FootnoteMarkerStyle, AddFootnoteMarkerOption> {
  const targetFootnotes = extractUsfmFootnotes(targetText)
  const insertionIndex = anchor?.plainPosition ?? Number.POSITIVE_INFINITY
  const targetFootnotesBeforeInsertion = targetFootnotes.filter((footnote) => footnote.index < insertionIndex)
  const numberedPreview = numberOffset + targetFootnotesBeforeInsertion.length + 1
  const letterCallers = targetFootnotes
    .map((footnote) => footnote.caller.trim().toLowerCase())
    .filter((caller) => /^[a-z]+$/.test(caller))
  // AQU-3004: continue the letter sequence across verses by starting from the
  // chapter-scoped letter offset, then advancing past any letters already in
  // this cell.
  const nextLetter = nextFootnoteLetter(letterCallers, letterOffset)

  return {
    numbered: {
      label: t("editor.footnote.markerNumbered"),
      caller: "+",
      startCaller: "1",
      preview: String(numberedPreview),
      startPreview: "1",
      description: t("editor.footnote.markerNumberedDesc"),
    },
    lettered: {
      label: t("editor.footnote.markerLettered"),
      caller: nextLetter,
      startCaller: "a",
      preview: nextLetter,
      startPreview: "a",
      description: t("editor.footnote.markerLetteredDesc"),
    },
  }
}

/** Returns the next lettered caller after both the chapter-scoped `letterOffset`
 *  from earlier cells and any lettered callers already present in this cell. */
function nextFootnoteLetter(existingLetters: string[], letterOffset = 0): string {
  let max = letterOffset
  for (const letter of existingLetters) {
    max = Math.max(max, letterToNumber(letter))
  }
  return numberToLetter(max + 1)
}

function letterToNumber(value: string): number {
  let total = 0
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (code < 97 || code > 122) continue
    total = total * 26 + (code - 96)
  }
  return total
}

function numberToLetter(value: number): string {
  let current = Math.max(1, value)
  let output = ""
  while (current > 0) {
    current -= 1
    output = String.fromCharCode(97 + (current % 26)) + output
    current = Math.floor(current / 26)
  }
  return output
}

function footnoteAnchorText(anchor: FootnoteInsertionAnchor | null): string {
  if (!anchor) return ""
  if (anchor.source === "selection" || anchor.source === "word") {
    return anchor.previewText ?? ""
  }
  return lastVisibleWordBeforeFootnote(anchor.previewBefore ?? "")
}

function UsfmSourceText(props: SourceWithTermLookupProps) {
  const segments = useMemo(() => segmentUsfmForDisplay(props.text), [props.text])

  // Fast path: no USFM markers in this cell — render exactly as before.
  if (segments === null) return <SourceWithTermLookup {...props} />

  let ordinal = props.footnoteNumberOffset ?? 0
  const parts: React.ReactNode[] = []
  segments.forEach((seg, i) => {
    if (seg.kind === "break") {
      // Suppress a break before any visible content (e.g. text starting "\p ").
      if (parts.length === 0) return
      parts.push(<br key={`br-${i}`} />)
      if (seg.blank) parts.push(<br key={`br2-${i}`} />)
      if (seg.indent > 0) {
        parts.push(
          <span key={`in-${i}`} aria-hidden className="inline-block" style={{ width: `${seg.indent}em` }} />,
        )
      }
      return
    }
    if (seg.kind === "note") {
      ordinal += 1
      parts.push(
        <UsfmNoteChip
          key={`note-${i}`}
          note={seg}
          ordinal={ordinal}
          panelActive={props.footnotePanelActive}
        />,
      )
      return
    }
    parts.push(
      <UsfmMarkedText key={`t-${i}`} marks={seg.marks}>
        <SourceWithTermLookup
          {...props}
          inline
          text={seg.text}
          ranges={clipRangesToSegment(props.ranges, seg)}
        />
      </UsfmMarkedText>,
    )
  })

  return <div>{parts}</div>
}

interface RemotePresenceOverlayItem {
  key: string
  kind: "selection" | "caret" | "label"
  username: string
  color: string
  style: React.CSSProperties
}

function RemoteTargetPresenceOverlay({
  contentRef,
  peers,
}: {
  contentRef: React.RefObject<HTMLElement | null>
  peers: CellPresencePeer[]
}) {
  const [items, setItems] = useState<RemotePresenceOverlayItem[]>([])

  useLayoutEffect(() => {
    const root = contentRef.current
    const container = root?.parentElement
    if (!root || !container || peers.length === 0) {
      setItems((current) => current.length === 0 ? current : [])
      return
    }

    const next: RemotePresenceOverlayItem[] = []
    const containerRect = container.getBoundingClientRect()
    for (const peer of peers) {
      const selection = peer.selection
      if (!selection || selection.side !== "target") continue
      const anchor = Math.max(0, selection.anchor)
      const head = Math.max(0, selection.head)
      const start = Math.min(anchor, head)
      const end = Math.max(anchor, head)
      const caretRect = rectForCaretOffset(root, end)
      if (start !== end) {
        const range = rangeForPlainOffsets(root, start, end)
        if (range) {
          Array.from(range.getClientRects()).forEach((rect, index) => {
            if (rect.width <= 0 || rect.height <= 0) return
            next.push({
              key: `${peer.peerId}-selection-${index}`,
              kind: "selection",
              username: peer.username,
              color: peer.color,
              style: {
                left: rect.left - containerRect.left,
                top: rect.top - containerRect.top,
                width: rect.width,
                height: rect.height,
                backgroundColor: peer.color,
              },
            })
          })
        }
      }
      if (caretRect) {
        const left = caretRect.left - containerRect.left
        const top = caretRect.top - containerRect.top
        const height = Math.max(16, caretRect.height)
        next.push({
          key: `${peer.peerId}-caret`,
          kind: "caret",
          username: peer.username,
          color: peer.color,
          style: {
            left,
            top,
            height,
            backgroundColor: peer.color,
          },
        })
        next.push({
          key: `${peer.peerId}-label`,
          kind: "label",
          username: peer.username,
          color: peer.color,
          style: {
            left: left + 3,
            top: Math.max(0, top - 18),
            backgroundColor: peer.color,
          },
        })
      }
    }
    setItems(next)
  }, [contentRef, peers])

  if (items.length === 0) return null

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {items.map((item) => {
        if (item.kind === "selection") {
          return (
            <span
              key={item.key}
              className="absolute rounded-[2px] opacity-20"
              style={item.style}
            />
          )
        }
        if (item.kind === "caret") {
          return (
            <span
              key={item.key}
              className="absolute w-0.5 rounded-full"
              style={item.style}
            />
          )
        }
        return (
          <span
            key={item.key}
            className="absolute max-w-28 truncate rounded px-1 py-px text-[10px] font-medium leading-4 text-white shadow-sm"
            style={item.style}
          >
            {item.username}
          </span>
        )
      })}
    </div>
  )
}

function rangeForPlainOffsets(root: HTMLElement, start: number, end: number): Range | null {
  const startPos = textNodePositionForOffset(root, start)
  const endPos = textNodePositionForOffset(root, end)
  if (!startPos || !endPos) return null
  const range = document.createRange()
  range.setStart(startPos.node, startPos.offset)
  range.setEnd(endPos.node, endPos.offset)
  return range
}

function rectForCaretOffset(root: HTMLElement, offset: number): DOMRect | null {
  const collapsed = rangeForPlainOffsets(root, offset, offset)
  const collapsedRect = firstUsableRect(collapsed)
  if (collapsedRect) return collapsedRect

  const before = offset > 0 ? rangeForPlainOffsets(root, offset - 1, offset) : null
  const beforeRect = firstUsableRect(before)
  if (beforeRect) {
    return new DOMRect(beforeRect.right, beforeRect.top, 0, beforeRect.height)
  }

  const after = rangeForPlainOffsets(root, offset, offset + 1)
  const afterRect = firstUsableRect(after)
  if (afterRect) {
    return new DOMRect(afterRect.left, afterRect.top, 0, afterRect.height)
  }

  return null
}

function firstUsableRect(range: Range | null): DOMRect | null {
  if (!range) return null
  for (const rect of Array.from(range.getClientRects())) {
    if (rect.height > 0) return rect
  }
  const rect = range.getBoundingClientRect()
  return rect.height > 0 ? rect : null
}

function textNodePositionForOffset(
  root: HTMLElement,
  targetOffset: number,
): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (parent?.closest("[data-presence-ignore]")) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let remaining = Math.max(0, targetOffset)
  let lastText: Text | null = null
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    lastText = node
    const length = node.data.length
    if (remaining <= length) return { node, offset: remaining }
    remaining -= length
  }
  if (lastText) return { node: lastText, offset: lastText.data.length }
  return null
}

function TargetReadText({
  text,
  ranges,
  healthSpans = [],
  concepts,
  onRangeClick,
  onTermChipClick,
  footnotePanelActive,
  footnoteNumberOffset = 0,
  showKeyTermHighlights = false,
}: {
  text: string
  ranges: RangeHighlight[]
  healthSpans?: HealthDisplaySpan[]
  concepts: Concept[]
  onRangeClick?: (ruleId: string, anchor: HTMLElement) => void
  onTermChipClick?: (term: string, anchor: HTMLElement) => void
  footnotePanelActive?: boolean
  footnoteNumberOffset?: number
  showKeyTermHighlights?: boolean
}) {
  const segments = useMemo(() => segmentUsfmForDisplay(text), [text])

  if (segments === null) {
    return (
      <TargetDecoratedText
        text={text}
        concepts={concepts}
        ranges={ranges}
        healthSpans={healthSpans}
        onRangeClick={onRangeClick}
        onTermChipClick={onTermChipClick}
        showKeyTermHighlights={showKeyTermHighlights}
      />
    )
  }

  let ordinal = footnoteNumberOffset
  const parts: React.ReactNode[] = []
  segments.forEach((seg, i) => {
    if (seg.kind === "break") {
      if (parts.length === 0) return
      parts.push(<br key={`br-${i}`} />)
      if (seg.blank) parts.push(<br key={`br2-${i}`} />)
      if (seg.indent > 0) {
        parts.push(
          <span key={`in-${i}`} aria-hidden className="inline-block" style={{ width: `${seg.indent}em` }} />,
        )
      }
      return
    }
    if (seg.kind === "note") {
      ordinal += 1
      parts.push(
        <UsfmNoteChip
          key={`note-${i}`}
          note={seg}
          ordinal={ordinal}
          panelActive={footnotePanelActive}
        />,
      )
      return
    }
    parts.push(
      <UsfmMarkedText key={`t-${i}`} marks={seg.marks}>
        <TargetDecoratedText
          text={seg.text}
          concepts={concepts}
          ranges={clipRangesToSegment(ranges, seg)}
          healthSpans={clipRangesToSegment(healthSpans, seg)}
          onRangeClick={onRangeClick}
          onTermChipClick={onTermChipClick}
          showKeyTermHighlights={showKeyTermHighlights}
        />
      </UsfmMarkedText>,
    )
  })

  return <div>{parts}</div>
}

export function TargetDecoratedText({
  text,
  concepts,
  ranges,
  healthSpans = [],
  onRangeClick,
  onTermChipClick,
  showKeyTermHighlights = false,
}: {
  text: string
  concepts: Concept[]
  ranges: RangeHighlight[]
  healthSpans?: HealthDisplaySpan[]
  onRangeClick?: (ruleId: string, anchor: HTMLElement) => void
  onTermChipClick?: (term: string, anchor: HTMLElement) => void
  showKeyTermHighlights?: boolean
}) {
  const t = useT()
  const chipTooltip = useTermChipTooltipHandle()
  const matches = useMemo(() => {
    // AQU-2654: every approved rendering of every active concept, but only the
    // ones that can occur in this text are run (and none is compiled per row).
    const out = findApprovedRenderingMatches(text, concepts)
    out.sort((a, b) => a.start - b.start || b.end - a.end)

    const nonOverlapping: Array<{ start: number; end: number; term: string }> = []
    let cursor = 0
    for (const match of out) {
      if (match.start < cursor) continue
      nonOverlapping.push(match)
      cursor = match.end
    }
    return nonOverlapping
  }, [concepts, text])

  if (matches.length === 0) {
    return (
      <HighlightedText
        text={text}
        highlights={EMPTY_HIGHLIGHTS}
        ranges={ranges}
        healthSpans={healthSpans}
        showEvidence={false}
        onRangeClick={onRangeClick}
      />
    )
  }

  const parts: React.ReactNode[] = []
  let cursor = 0
  matches.forEach((match, index) => {
    if (match.start > cursor) {
      const before = text.slice(cursor, match.start)
      parts.push(
        highlightedSlice(
          `t-${index}-before`,
          before,
          clipRangesToTextSlice(ranges, cursor, match.start),
          clipRangesToTextSlice(healthSpans, cursor, match.start),
          onRangeClick,
        ),
      )
    }

    const matchedText = text.slice(match.start, match.end)
    parts.push(
      <TermChipTrigger key={`t-${index}-term`} handle={chipTooltip} term={match.term}>
        <span
          role={onTermChipClick ? "button" : undefined}
          tabIndex={onTermChipClick ? 0 : undefined}
          aria-label={t("editor.term.managed", { term: match.term })}
          className={cn(
            "term-chip-host",
            showKeyTermHighlights && "terminology-highlight",
          )}
          data-source-term={match.term}
          onClick={onTermChipClick ? (event) => {
            event.stopPropagation()
            onTermChipClick(match.term, event.currentTarget)
          } : undefined}
          onKeyDown={onTermChipClick ? (event) => {
            if (event.key !== "Enter" && event.key !== " ") return
            event.preventDefault()
            event.stopPropagation()
            onTermChipClick(match.term, event.currentTarget)
          } : undefined}
        >
          {highlightedSlice(
            "term",
            matchedText,
            clipRangesToTextSlice(ranges, match.start, match.end),
            clipRangesToTextSlice(healthSpans, match.start, match.end),
            onRangeClick,
          )}
        </span>
      </TermChipTrigger>,
    )
    cursor = match.end
  })

  if (cursor < text.length) {
    parts.push(
      highlightedSlice(
        "t-tail",
        text.slice(cursor),
        clipRangesToTextSlice(ranges, cursor, text.length),
        clipRangesToTextSlice(healthSpans, cursor, text.length),
        onRangeClick,
      ),
    )
  }

  return <span>{parts}<TermChipTooltip handle={chipTooltip} /></span>
}

function clipRangesToTextSlice<T extends { start: number; end: number }>(
  ranges: readonly T[],
  sliceStart: number,
  sliceEnd: number,
): T[] {
  const out: T[] = []
  for (const range of ranges) {
    const start = Math.max(range.start, sliceStart)
    const end = Math.min(range.end, sliceEnd)
    if (start < end) {
      out.push({ ...range, start: start - sliceStart, end: end - sliceStart })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// SourceReferenceAttachments — read-only source-side reference media (OBS frame
// images, etc.) drawn from the extensible `cell.metadata.attachments` bucket.
// Renders ABOVE the source text; it is reference context only and is NOT part
// of the editable target. Cheap conditional JSX (no effects/state) so the
// virtualized row stays light.
// ---------------------------------------------------------------------------
function SourceReferenceAttachments({ metadata }: { metadata?: Record<string, unknown> | null }) {
  const attachments = (metadata as { attachments?: unknown } | null | undefined)?.attachments as
    | Array<{ type?: string; url?: string; alt?: string; title?: string }>
    | undefined
  if (!Array.isArray(attachments) || attachments.length === 0) return null

  const renderable = attachments.filter(
    (a) => a && typeof a.url === "string" && (a.type === "image" || a.type === "gif" || a.type === "video"),
  )
  if (renderable.length === 0) return null

  return (
    <div className="mb-2 flex flex-col gap-2" dir="ltr">
      {renderable.map((att, i) =>
        att.type === "video" ? (
          <AppTooltip key={i} content={att.title ?? undefined} disabled={!att.title}>
            <AttachmentVideo src={att.url!} />
          </AppTooltip>
        ) : (
          <AppTooltip key={i} content={att.title ?? undefined} disabled={!att.title}>
            <img
              src={att.url}
              alt={att.alt}
              loading="lazy"
              className="block max-h-32 rounded border object-contain"
            />
          </AppTooltip>
        ),
      )}
    </div>
  )
}

/** A source-reference video. Offline, an unreachable URL shows a plain
 *  "Not available offline" box instead of a broken player. */
function AttachmentVideo({ src }: { src: string }) {
  const t = useT()
  const online = useOnline()
  const backendReachable = useConnectivity()
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const offline = !online || backendReachable === false
  if (failedSrc === src && offline) {
    return (
      <div
        role="status"
        data-testid="video-offline-unavailable"
        className="flex h-20 w-36 items-center justify-center gap-1.5 rounded border bg-muted/40 text-xs text-muted-foreground"
      >
        <CloudOff className="size-3.5" aria-hidden />
        {t("audio.error.notAvailableOffline")}
      </div>
    )
  }
  return (
    <video
      src={src}
      controls
      onError={() => setFailedSrc(src)}
      className="max-h-32 rounded border object-contain"
    />
  )
}

// ---------------------------------------------------------------------------
// SourceTagChips — small read-only chips from the extensible
// `cell.metadata.tags` bucket (a flat list of labels). Importers that know a
// cell's category — the SDBH lexicon's headword / "Contextual meaning" / Gloss
// tags (AQU-793) — put it here so the reader sees it on the row itself instead
// of opening the metadata drawer. Non-array or empty values render nothing.
// ---------------------------------------------------------------------------
function SourceTagChips({ metadata }: { metadata?: Record<string, unknown> | null }) {
  const tags = (metadata as { tags?: unknown } | null | undefined)?.tags
  if (!Array.isArray(tags)) return null
  const labels = tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
  if (labels.length === 0) return null
  return (
    <span data-testid="source-tag-chips" className="flex shrink-0 items-center gap-1">
      {labels.map((tag, i) => (
        <span
          key={`${tag}-${i}`}
          dir="auto"
          className="rounded bg-muted px-1 text-[10px] leading-4 text-foreground"
        >
          {tag}
        </span>
      ))}
    </span>
  )
}

// ---------------------------------------------------------------------------
// MetadataFieldLabels — AQU-1369. The metadata keys the project switched on
// from a cell's Metadata tab ("show on cells"), rendered as small labels on
// every row that carries the key. Rows without the key, or whose value has no
// one-line label (nested objects), render nothing for it.
// ---------------------------------------------------------------------------
function MetadataFieldLabels({
  projectId,
  metadata,
}: {
  projectId: string
  metadata?: Record<string, unknown> | null
}) {
  const fields = useCellDisplayFields(projectId)
  if (!metadata || fields.length === 0) return null
  const labels = fields.flatMap((key) => {
    const text = displayFieldLabel(displayFieldValue(metadata, key))
    return text == null ? [] : [{ key, text }]
  })
  if (labels.length === 0) return null
  return (
    <span data-testid="metadata-field-labels" className="flex shrink-0 items-center gap-1">
      {labels.map(({ key, text }) => (
        <span
          key={key}
          dir="auto"
          title={`${key}: ${text}`}
          data-metadata-key={key}
          className="max-w-[12rem] truncate rounded bg-muted px-1 text-[10px] leading-4 text-foreground"
        >
          {text}
        </span>
      ))}
    </span>
  )
}

/** Stable stand-in when the table is rendered without a token minter (tests,
 *  local-only projects): a read that cannot authenticate simply returns nothing.
 *  Module-scope so it never re-triggers a row's read effect. */
const NO_TOKEN = () => Promise.resolve(null)

function EditorRow({
  project, cell, linkedTakes, audioColumn, audioOnlyLane = false, isEditorActive, isRowFocused,
  detailOpen, detailHasPrev, detailHasNext, onOpenCellDetail, onCloseCellDetail, onStepCellDetail,
  onRowFocusPin, onRowFocusRelease, onClearCellErrors, onActivateEditor, getEditorActivationVersion, onDeactivateEditor,
  username, activeLane = "", editable, canValidate, canEditSource, sourceReadOnlyReason, readOnlyReason, isCompletionConfigured, isCompletionAvailable, isLoading,
  completionPreview, loadingPhase,
  cellExamples, exampleOriginFor, highlights, error, healthRibbonPoint, fastIsoSpans, fastIsoIssues, fastIsoBreakdown,
  cellInfractions, waivedInfractions, ruleMap,
  onCompleteSingle,
  onCompleteParagraph, onAlignStyles, paragraphGroupSize, paragraphDraftableCount, paragraphGroupInFlight,
  insertAboveReason = null, insertBelowReason = null, removeReason = null,
  structuralEditing, untimedInserts,
  insertAboveStartSec, insertAboveEndSec, insertBelowStartSec, insertBelowEndSec,
  prevStartSec = null, nextStartSec = null, timedFile,
  isBacktranslationConfigured, isBacktranslating, backtranslationError, onBacktranslate, onSaveBacktranslation,
  onSaveGloss,
  onSaveCellLabel,
  getStatisticalBt, btGettersSignal,
  getFootnoteDetails,
  openCommentCount,
  onSeekToCue,
  onPauseCue,
  onDragStart, onDragEnter, onSelectionPointerDown, onNavigateCell,
  onEscapeToGrid, onGridRowKeyNav,
  rowIndex, contentNumber, versePart, lineNumbersEnabled, scriptureNumbering, cellLabelsEnabled, sourceDirectionMode, targetDirectionMode, sourceTextDirection, targetTextDirection, gridCols, castGutter, ttsSettings,
  isAnonymous, onRevealForPlayback, micDenied,
  onOpenAudioSetup, onAddConceptFromSelection, addConceptBlockedReason, canApproveConcept, onSetUpAffixes, onAskAiFromSelection,
  onCellCommitted, onValidated, repetitionCount, getPendingTargetEventId, reservePendingTargetCommit, onOptimisticEdit, lockHolderLabel, presenceStore, remoteChangedWhileFocused,
  onClaimCell, onReleaseCell, onTargetPresenceSelection, onAckRemoteChange,
  isStaleSource,
  isUpstreamStaleSource,
  getAlignmentModel,
  getTokenForFile,
  onAlignmentSeedChange,
  sourceFontSize = 14,
  targetFontSize = 14,
  showFootnotesInline,
  footnotePanelActive,
  footnoteViewMode = "off",
  targetKeyTermHighlightMode = "never",
  onFootnoteHoverChange,
  onFootnoteCreated,
  sourceFootnoteNumberOffset,
  targetFootnoteNumberOffset,
  targetFootnoteLetterOffset,
  fileTargetFootnoteStyle,
}: EditorRowProps) {
  // AQU-1118: this row's line is the one playing, so its "Play from this
  // cue" button shows Pause and stops playback.
  const cuePlaying = useIsPlayingCue(cell.id)
  const t = useT()
  // Aquilla Tools (prototype): inline tool mounts under this cell.
  const hasInlineTools = useHasInlineTools()
  const hasSelectionExtensionActions = useHasSelectionExtensionActions()
  const healthCalculationsEnabled = useHealthCalculationsEnabled()
  // AQU-1259: the reviewer's opt-in scanning view. AQU-599's inset ring and
  // speech-bubble badge below already say "this row has an open comment" once
  // you are looking at the row; neither survives a scroll past at reading
  // speed, which is how a consultant works through a file of notes. When this
  // preference is on, the same rows also carry a solid leading-edge accent.
  // Per-row subscription, like the media-cursor and presence hooks above it.
  const highlightUnresolvedComments = useUnresolvedCommentHighlight()
  const showCellExamples = usePersonPref(showCellExamplesPref)
  const healthScoreColorCoding = useHealthScoreColorCoding()
  // FRO perf cleanup: pure pass-through openers (never consumed by
  // EditorTable/MemoizedRow) come from context instead of the prop chain —
  // keeps them out of MemoizedRow's React.memo compare surface.
  const {
    onInfractionClick, onOpenComments, onOpenHistory, onOpenTerminologyConcept,
    onAiSetupNeeded, onOpenRecording,
    onOpenAttachment, attachmentsByCell, onAttachmentAdded,
    onMediaRowActivate, onAssignCastVoice, onClearCastVoice, countCastLines, onTakeSaved, onLastTakeRemoved, audioHomeFor, myScopes,
    onLineVoicePicked, onAddVoiceForLine,
    cellStore: previewCellStore,
    onAddLineAt, onInsertCellBeside, onRemoveCell, onSetCellHidden, onSetMilestone, onRetimeCell, onSplitAtQuotes,
    timingLocked, canUnlockTiming, onOpenTimingSettings, followsRecordings, splitLines,
    pullLinkedText,
  } = useEditorActions()
  // COMEANDSEE slice 1 (board 80): on a Dub line, Pull linked text and the
  // "pulled from <Subtitles>" mark. Both read the line's own current text.
  const rowTargetText = cell.translated ?? ""
  const onPullLinkedForCell = pullLinkedText && editable && pullLinkedText.offered(cell.id, rowTargetText)
    ? () => pullLinkedText.pull(cell.id)
    : undefined
  // COMEANDSEE slice 2 (board 80 I): "subtitle changed · Pull again" takes the
  // "pulled from" mark's place when the line's subtitle changed since its pull.
  const subtitleChanged = pullLinkedText?.changedFor(cell.id, rowTargetText) ?? false
  const pulledFromName = !subtitleChanged && pullLinkedText?.holdsLinked(cell.id, rowTargetText) ? pullLinkedText.subtitlesName : null
  const onPullAgainForCell = subtitleChanged && pullLinkedText && editable ? () => pullLinkedText.pullAgain(cell.id) : undefined
  // AQU-2426: a line of source audio (never a take) can be split into lines,
  // and a whole recording over about a minute says it isn't split yet.
  // Not a hand-written memo: one narrower than `cell` needs a lint suppression,
  // and a suppressed hooks rule stops the React Compiler compiling the whole row.
  const sourceLine = splitLines ? sourceRecordingLine(cell) : null
  const showSplitNotice = needsSplitNotice(sourceLine)
  const splitIntoLines = splitLines?.canSplit && sourceLine?.readable
    ? () => splitLines.onSplitIntoLines(cell.id, "pauses", cell)
    : undefined
  // AQU-2426 (review, Nov 9): a recording added by web address is streamed,
  // not stored, so it can't be split here. The entry shows greyed with that
  // reason instead of being missing with nothing said.
  const splitIntoLinesReason = splitLines?.canSplit && sourceLine && !sourceLine.readable
    ? t("editor.splitLines.cannotRead")
    : null
  // AQU-633: a scoped member can only validate cells in their assigned lane/file.
  // Combine the role capability with the per-cell scope check so an out-of-scope
  // cell greys the toggle instead of offering a guaranteed-403 validate. Unscoped
  // members (empty scopes) → always in scope, so this is a no-op for them.
  // AQU-1571: and the project's own text rules, which the server enforces on
  // every vote — its minimum role ("role"), its named-validator list
  // ("allowlist"), and "Allow self-validation" off on a line whose latest
  // change in this lane is the viewer's ("self"). Mirrored here so the check
  // is greyed with the reason instead of sending a vote that comes back as a
  // red "1 failed".
  const textBlock = textValidationBlock(cell, project, { roleLevel: project.syncRole?.level ?? null, username })
  const canValidateThisCell = canValidate && isInMemberScope(myScopes, cell.fileId, activeLane) && textBlock === null
  // AQU-777: this cell's own attachments, read out of the file-wide map the
  // workspace provides. EMPTY_ATTACHMENTS is a module constant, not a fresh
  // [], so a cell with none keeps a stable identity across renders.
  const cellAttachments = attachmentsByCell?.get(cell.id) ?? EMPTY_ATTACHMENTS
  // 2026-08-07: the timeline's pointed-at cell (media lens only — the store
  // self-clears when the timeline unmounts). Per-row subscription so a cursor
  // move re-renders exactly the two affected rows.
  const isMediaCursorRow = useIsMediaCursorCell(cell.id)
  // Wire c: the cell the queue is RUNNING right now (stacked lens only —
  // gated on the same media-sync flag so bar-driven playback in the Text
  // lens keeps its existing scroll-and-flash behavior unchanged). Both hooks
  // run unconditionally; only the combination is conditional.
  const isQueueCurrentCell = useIsQueueCurrentCell(cell.id)
  // Round 5: the same "either transport" rule the follow driver uses — without
  // it the sounding row went unmarked on a file the picture is driving.
  const videoSoundingCellId = useVideoSoundingCellId()
  const rowMediaSyncActive = useMediaSyncActive()
  const isQueueRow = (isQueueCurrentCell || videoSoundingCellId === cell.id) && rowMediaSyncActive
  // AQU-1191: in low-memory mode a row stops subscribing to per-cell presence,
  // so the peer badges and the mirrored remote draft go with it. Display only —
  // the advisory focus lock still supplies "X is editing" (`lockHolderLabel`),
  // and AQU-1154 already took presence out of the write path, so nothing about
  // who may commit changes with the mode.
  const lowMemoryActive = useLowMemoryActive()
  const cellPeers = useCellPresence(lowMemoryActive ? null : presenceStore, cell.id)
  const remoteCellPresence = useMemo(
    () => cellPeers.filter((peer) => peer.currentLane === undefined || peer.currentLane === activeLane),
    [cellPeers, activeLane],
  )
  // A focus lock admits one active writer. Prefer its newest ephemeral draft
  // so the read surface and remote caret advance together between commits.
  const remoteDraftText = useMemo(() => {
    let latest: CellPresencePeer | null = null
    for (const peer of remoteCellPresence) {
      if (peer.selection?.draftText === undefined) continue
      if (!latest || peer.lastSeenAt > latest.lastSeenAt) latest = peer
    }
    return latest?.selection?.draftText
  }, [remoteCellPresence])
  // AQU-1154 (invariant I4: an overlay never replaces newer text with older).
  // A peer's live draft is newer than this row's projection while they are in
  // the cell, and it STAYS newer after they leave until their commit lands
  // here — on a slow link that is seconds later. Snapping back to the row on
  // blur showed the pre-edit text. So: an empty live draft never renders (the
  // row wins), and the last non-empty draft is held after the peer leaves
  // until this row's own text changes or a bounded timeout elapses.
  const liveRemoteDraft = remoteDraftText || undefined
  const [heldRemoteDraft, setHeldRemoteDraft] = useState<{
    text: string
    lane: string
    targetEventIdAtStart: string | null
    translatedAtStart: string | null
  } | null>(null)
  useEffect(() => {
    const targetEventId = cell.targetEventId ?? null
    const translated = cell.translated ?? null
    setHeldRemoteDraft((cur) => {
      const rowChanged = cur !== null
        && (cur.lane !== activeLane || cur.targetEventIdAtStart !== targetEventId || cur.translatedAtStart !== translated)
      const base = rowChanged ? null : cur
      if (liveRemoteDraft === undefined) return base
      if (base && base.text === liveRemoteDraft) return base
      return {
        text: liveRemoteDraft,
        lane: activeLane,
        targetEventIdAtStart: base?.targetEventIdAtStart ?? targetEventId,
        translatedAtStart: base?.translatedAtStart ?? translated,
      }
    })
  }, [activeLane, liveRemoteDraft, cell.targetEventId, cell.translated])
  const holdingRemoteDraft = liveRemoteDraft === undefined && heldRemoteDraft !== null
  useEffect(() => {
    if (!holdingRemoteDraft) return
    const timer = setTimeout(() => setHeldRemoteDraft(null), REMOTE_DRAFT_HOLD_MS)
    return () => clearTimeout(timer)
  }, [holdingRemoteDraft])
  const overlayDraftText = liveRemoteDraft ?? (heldRemoteDraft?.lane === activeLane ? heldRemoteDraft.text : undefined)
  // AQU-1634: the rule card is one app-wide surface, so its open state lives in
  // a shared store rather than per-row state — opening another row's underline
  // replaces the open card instead of stacking a second one.
  const openCard = useOpenRuleCard(cell.id)
  const openRuleId = openCard?.ruleId ?? null
  // Teardown (virtualisation, lane switch, file change) closes this row's card,
  // matching the per-row lifetime the card had before the store.
  useEffect(() => () => closeRuleCard(cell.id), [cell.id])
  // AQU-664: hover ("wave over") a violation blot → preview its rule
  // explanation. Separate from the click path (openRuleId) so a light,
  // non-interactive popover appears on hover and dismisses on mouse-out.
  const [hoveredRule, setHoveredRule] = useState<{
    ruleId: string
    anchor: { getBoundingClientRect: () => DOMRect }
  } | null>(null)
  // AQU-664: live editor text, published on a short debounce by TranslatedEditor
  // so terminology blots recompute off the live buffer (not the ~1.2s commit).
  const [liveTargetText, setLiveTargetText] = useState<string | null>(null)
  const examplesExpanded = false
  // FRO-204: chip click state for TermLookupPopover on target editor chips.
  const [termChipState, setTermChipState] = useState<{ term: string; anchor: HTMLElement } | null>(null)
  // Add-from-selection (Slice 5): the source-side text the user has selected,
  // surfaced as an "Add to terminology" affordance. Null when nothing selected.
  const [sourceSelection, setSourceSelection] = useState<string | null>(null)
  // FRO-260: ref mirror of sourceSelection so onClick handlers can read the
  // captured text even if a selectionchange event already cleared the React
  // state (the mousedown-before-click race that collapses the browser selection
  // before the click callback fires).
  const capturedSelectionRef = useRef<string | null>(null)
  // The same text for render: the add-term toolbar keeps showing it while its
  // popover is open and `sourceSelection` has been cleared.
  const [capturedSelection, setCapturedSelection] = useState<string | null>(null)
  const captureSelection = useCallback((text: string | null) => {
    capturedSelectionRef.current = text
    setCapturedSelection(text)
  }, [])
  // FRO-260: set to true while the user is pressing down on a SelectionTermActions
  // toolbar button, so the FRO-248 selectionchange guard doesn't clear
  // sourceSelection before onClick fires.
  const toolbarMouseDownRef = useRef(false)
  // Controls the confirm dialog shown before creating the draft concept.
  const [addTermOpen, setAddTermOpen] = useState(false)
  const pendingTargetEventIdRef = useRef<string | null>(cell.targetEventId ?? null)
  /** Id of the last target.cell.commit this row enqueued (null until one is). */
  const lastCommittedEventIdRef = useRef<string | null>(null)
  // Source-edit affordance (project_lead+ on non-live projects). Editing the
  // SOURCE lane emits source.cell.commit — the template-owner correction that
  // propagates to downstream linked projects. `sourceDraft` is a LOCAL optimistic
  // hold of the just-committed text (kept out of the target-only optimistic-shadow
  // machinery in useCells) shown until the projection round-trips.
  const [sourceEditing, setSourceEditing] = useState(false)
  const [sourceWarningOpen, setSourceWarningOpen] = useState(false)
  const openTargets = openTargetLaneCount(project)
  const toggleSourceEdit = () => {
    if (sourceEditing) {
      setSourceEditing(false)
      return
    }
    if (openTargets >= 2) {
      setSourceWarningOpen(true)
      return
    }
    setSourceEditing(true)
  }
  const [sourceDraft, setSourceDraft] = useState<{ value: string; valueHtml: string } | null>(null)
  const sourceDraftRef = useRef(sourceDraft)
  useLayoutEffect(() => {
    sourceDraftRef.current = sourceDraft
  }, [sourceDraft])
  /** Decision 11: the open source-editing session, for its Undo step. */
  const sourceStepRef = useRef<SourceSession | null>(null)
  // AQU-646: a media cell's editable source text is its TRANSCRIPTION. The
  // stored value is the import FILENAME — an import record, not prose — so for
  // these cells the editor opens on the transcript (blank when untranscribed,
  // never the filename) and commits land on `transcription`, leaving the
  // filename intact. Before this, editing surfaced the filename and saving it
  // replaced the transcript on screen permanently.
  // Tracks the newest source.cell.commit this row enqueued whose projection
  // head hasn't caught up yet, as { eventId, parentId }. Successive source edits
  // chain onto `eventId`; the reconciling effect below clears it once the
  // projection reaches it (or a different/remote head lands) — crucially WITHOUT
  // regressing it back to the lagging projection head. Mirrors the target-side
  // pendingTargetCommitHeadsRef reconciliation in ProjectWorkspace. AQU-603: the
  // old naive "adopt cell.sourceEventId" effect clobbered the pending head when a
  // lane switch triggered a mid-flight cells revalidate, forking the next edit
  // onto the same parent — which the server's AD-2 first-child guard dropped as a
  // "stale sibling" (server accepted but did not apply).
  const pendingSourceCommitRef = useRef<{ eventId: string; parentId: string | null } | null>(null)
  const sourceColRef = useRef<HTMLDivElement | null>(null)
  // RES-4: local error state for enqueue failures (IDB quota, role errors).
  // Surfaces a compact inline message below the editor instead of swallowing.
  // FRO-237: mic-denied help popover state — the rail button stays ENABLED
  // when mic is blocked and routes click here. Portaled so the cell's
  // overflow clip cannot hide it.
  const [showMicDeniedHelp, setShowMicDeniedHelp] = useState(false)
  const micHelpAnchorRef = useRef<HTMLDivElement>(null)
  // FRO-274: write-failure banner state. Set when any outbox enqueue fails
  // (cell commit, validate, waive). The message persists until dismissed so
  // the user has time to copy their text before reloading.
  const [writeError, setWriteError] = useState<string | null>(null)
  // FRO-278: confirm dialog shown when Generate is triggered on a non-empty
  // cell. True = dialog is open; clicking Confirm calls onCompleteSingle,
  // clicking Cancel discards the pending action (nothing committed).
  const [showGenerateConfirm, setShowGenerateConfirm] = useState(false)
  // p1-paragraph-ui-wiring (Task 3): confirm dialog shown before drafting an
  // entire paragraph group as one unit — always confirms (no "don't ask
  // again" opt-out exists for this multi-cell action, unlike the single-cell
  // Replace confirm above).
  const [showParagraphConfirm, setShowParagraphConfirm] = useState(false)
  // AQU-618: transient "Saved" confirmation shown after a Replace / AI-generate
  // commit resolves, so the translator can see the change landed instead of
  // being left on the (now-closed) dialog wondering whether it persisted.
  const [showSaved, setShowSaved] = useState(false)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rowRef = useRef<HTMLDivElement | null>(null)
  const translatedEditorRef = useRef<TranslatedEditorHandle | null>(null)
  const storedTargetHtmlRef = useRef<string | undefined>(undefined)
  const latestTargetRef = useRef({ value: "", valueHtml: "" })
  const targetReadContentRef = useRef<HTMLDivElement | null>(null)
  // Read by the editor once, when it mounts for this activation.
  const [pendingIdmlPointerSelection, setPendingIdmlPointerSelection] = useState<IdmlPointerSelection | null>(null)
  // AQU-746: activation is async (read view → TipTap mount → rAF focus), so a
  // printable keydown typed in that window has no focused editor to land in and
  // is silently dropped. Buffer those keys on the (synchronously refocused) row
  // wrapper and replay them once the editor reports focus, so a fast typist
  // never loses the first character(s). See requestTargetEdit / handleGridRowKeyDown.
  const awaitingEditorFocusRef = useRef(false)
  const pendingActivationInputRef = useRef<string>("")
  // AQU-1393: an exact-match target the Examples panel asked to insert while the
  // editor was still a read view. Drained by TranslatedEditor on focus, the same
  // way the buffered keystrokes above are.
  const pendingExampleInsertRef = useRef<string | null>(null)
  // AQU-1333: keydown is only one of the ways text enters a cell. CDP
  // `Input.insertText` (browser agents, Playwright `fill`), IME composition, OS
  // dictation and paste deliver text with no keydown at all, and need an
  // *editing host* to fire on — which the plain row wrapper is not. So for the
  // length of the activation window the row becomes one, with the caret parked
  // in this throwaway span so nothing can splice into React-owned row DOM.
  const activationCaretHostRef = useRef<HTMLSpanElement | null>(null)
  const activationCaptureRef = useRef<ActivationInputCapture | null>(null)
  const pendingFootnoteAnchorRef = useRef<FootnoteInsertionAnchor | null>(null)
  const [activeFootnoteIndex, setActiveFootnoteIndex] = useState<number | null>(null)
  const [addFootnoteOpen, setAddFootnoteOpen] = useState(false)
  const [addFootnoteDefaults, setAddFootnoteDefaults] = useState<AddFootnoteDialogDefaults>({
    caller: "+",
    ref: "",
    text: "",
  })
  const [localTargetDraft, setLocalTargetDraft] = useState<{ value: string; valueHtml?: string } | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [expansionTab, setExpansionTab] = useState<string>("backtranslation")
  // AQU-2021: the detail view is reachable two ways now — the rail chevron
  // (`expanded`, the panel that drops under the row) and a double-click on the
  // row (`detailOpen`, the same tabs in a pop-up modal). Everything that is
  // about the TABS being on screen — which tab opens first, whether the
  // back-translation alignment model is worth loading — keys off this flag, so
  // both surfaces behave the same. Everything about the ROW's own appearance
  // (its shading, the rail pin, `data-cell-expanded`) still keys off
  // `expanded`: the modal is not the row opening up.
  const detailPanelOpen = expanded || detailOpen
  const [btAlignmentOpen, setBtAlignmentOpen] = useState(false)
  const hasSourceFootnoteMarker = (cell.original ?? "").includes("\\f")
  // AQU-646 stage 3f: where this row's audio belongs — itself on every ordinary
  // file, the heard lines performing it on a file with an audio-cue sibling, and
  // NULL when a cue sibling exists but nothing performs this line. Read from
  // context rather than a prop on purpose: MemoizedRow forwards row props one
  // by one, so a new prop here is four edits and a silent omission away.
  const audioHomes = audioHomeFor ? audioHomeFor(cell) : [cell]
  /** The one the voice button plays and replays from. The rest are written too
   *  (Sam, 2026-08-25: nothing is left silent) but only one can be heard. */
  const audioHome = audioHomes?.[0] ?? null
  const visibleTranslated = localTargetDraft?.value ?? cell.translated
  const { suggestions: smartEdits, feedback: onSmartEditFeedback, askLlm: onAskLlmEdits } = useSmartEditsForCell(cell.id, visibleTranslated)
  const visibleTranslatedHtml = localTargetDraft?.valueHtml ?? cell.translatedHtml
  const idmlConfiguration = useMemo(
    () => resolveIdmlEditorConfiguration(cell.metadata, cell.originalHtml),
    [cell.metadata, cell.originalHtml],
  )
  const idmlStyleCatalog = idmlConfiguration?.kind === "ready"
    ? idmlConfiguration.context.styleCatalog
    : undefined
  const idmlParagraphStyleId = idmlConfiguration?.kind === "ready"
    ? idmlConfiguration.context.paragraphStyleId
    : undefined
  const visibleStyleSegments = useVisibleStyleSegments()
  const styleAlignDirty = useStyleAlignDirtyMatch(cell.id, visibleTranslatedHtml)
  const manualStyleAlign = useManualStyleAlign(cell.id)
  const mergedPlainCollapsed = useMemo(() => {
    if (!visibleStyleSegments || !styleAlignDirty || !visibleTranslatedHtml) return false
    return idmlMergedPlainGroupCollapsed({
      originalHtml: cell.originalHtml,
      translatedHtml: visibleTranslatedHtml,
      metadata: cell.metadata,
    })
  }, [visibleStyleSegments, styleAlignDirty, visibleTranslatedHtml, cell.originalHtml, cell.metadata])
  const showStyleAlignWarning = Boolean(
    onAlignStyles
    && !isLoading
    && visibleTranslated.trim()
    && cellCanAlignStyles(cell)
    && (mergedPlainCollapsed || manualStyleAlign)
  )
  const idmlPreview = idmlConfiguration?.kind === "ready"
    && idmlTargetIsPreview(visibleTranslatedHtml, cell.metadata)
  const previewText = ((isEditorActive && liveTargetText !== null) ? liveTargetText : visibleTranslated) ?? ""
  const previewNeedsModel = cellCanAlignStyles(cell)
  const showPassToStyleSegments = Boolean(
    idmlPreview
    && previewText.trim()
    && !isLoading
    && editable
    && (previewNeedsModel ? onAlignStyles : readIdmlMetadataV2(cell.metadata)?.editableSlotIndexes.length === 1)
  )
  // A placed translation, with the style boxes showing, is resized by dragging
  // a bold or italic edge. Typing comes back when the switch is turned off.
  // A preview that has not been passed into the runs stays a normal sentence.
  const styleSegmentDrag = Boolean(
    visibleStyleSegments
    && idmlConfiguration?.kind === "ready"
    && !idmlPreview
    && editable
    && !isLoading
    && !lockHolderLabel
  )
  const styleSegmentDragRef = useRef(false)
  useLayoutEffect(() => {
    styleSegmentDragRef.current = styleSegmentDrag
  }, [styleSegmentDrag])
  const segmentEdgeDirtyRef = useRef(false)
  const segmentHtmlRef = useRef(visibleTranslatedHtml)
  // No dependency list: a drag that ends clean picks the stored value up again
  // on the next commit even when that value did not change.
  useLayoutEffect(() => {
    if (!segmentEdgeDirtyRef.current) segmentHtmlRef.current = visibleTranslatedHtml
  })
  const applySegmentEdgeRef = useRef<(slotIndex: number, edge: SegmentEdge, boundary: number) => void>(() => {})
  const commitSegmentEdgeRef = useRef<() => void>(() => {})
  useStyleSegmentEdgeDrag({
    enabled: styleSegmentDrag && !isEditorActive,
    getContainer: () => targetReadContentRef.current,
    getPieces: () => {
      const html = segmentHtmlRef.current
      if (!html) return null
      return readSegmentPiecesFromHtml(html, {
        catalog: idmlStyleCatalog,
        paragraphStyleId: idmlParagraphStyleId,
      })
    },
    onEdge: (slotIndex, edge, boundary) => applySegmentEdgeRef.current(slotIndex, edge, boundary),
    onGestureEnd: () => commitSegmentEdgeRef.current(),
  })
  // Every commit, as the render-time assignment this replaces did: a value
  // `handleEditorCommit` wrote in between is overwritten by the stored one.
  useLayoutEffect(() => {
    storedTargetHtmlRef.current = visibleTranslatedHtml
    latestTargetRef.current = { value: visibleTranslated ?? "", valueHtml: visibleTranslatedHtml ?? "" }
  })
  const canEditSourceForCell = canEditSource && !idmlConfiguration

  /**
   * AQU-1422: may this person park cells in this file, and if not, why?
   *
   * THE ROLE GATE IS SEPARATE from `canEditSource`, and has to be. That flag is
   * forced false by a DCS pin for EVERY role, while `sourceReadOnlyReason`
   * explains the pin to everyone — so mirroring the Edit-text entry's condition
   * would have drawn "Hide cell", disabled, to a contributor on any pinned
   * project, and the AC is that a contributor never learns hiding exists.
   * `canPerform` reads the same role table the emitter enforces, so the button
   * and the write cannot disagree.
   *
   * NOT `canEditSourceForCell`: an IDML row is parkable. Hiding does not touch
   * the protected text or the package locator — it only stops the row being
   * offered for translation — so the IDML refusal that stops Edit text has
   * nothing to say here.
   *
   * A project-level permanent refusal (live-linked, no role) leaves the entry
   * ABSENT rather than dead, exactly as Edit text does: neither changes while
   * you are in the file, and this menu's house rule renders a disabled entry to
   * EXPLAIN an inapplicable action, not to advertise one you will never have.
   */
  const mayParkCells = mayEditSourceText(project)
  const hiddenDisabledReason = canEditSource ? null : sourceReadOnlyReason
  const cellHidden = cell.hidden === true
  const onToggleHidden = mayParkCells && canEditSource && onSetCellHidden
    ? () => onSetCellHidden(cell.id, !cellHidden)
    : undefined

  const onSetMilestoneForCell = maySetMilestonesIn(project) && onSetMilestone
    ? () => onSetMilestone(cell.id)
    : undefined

  // AQU-1068 item 5: the source cell's menu. The row's own reasons arrived as
  // strings; the actions come from context (stable for the whole file), and
  // the two are joined here.
  const insertAbove = !structuralEditing
    ? undefined
    : untimedInserts
      ? () => onInsertCellBeside?.(cell.id, "above")
      : insertAboveStartSec !== undefined && insertAboveEndSec !== undefined
        ? () => onAddLineAt?.(insertAboveStartSec, insertAboveEndSec)
        : undefined
  const insertBelow = !structuralEditing
    ? undefined
    : untimedInserts
      ? () => onInsertCellBeside?.(cell.id, "below")
      : insertBelowStartSec !== undefined && insertBelowEndSec !== undefined
        ? () => onAddLineAt?.(insertBelowStartSec, insertBelowEndSec)
        : undefined

  /**
   * Why the timestamps entry is unavailable, or null when it is.
   *
   * The ROW's own nature answers first: imported audio and IDML rows refuse it
   * for the same reasons they refuse a cell either side of them — moving the
   * bounds of an audio segment changes which part of the clip it means, and
   * IDML keeps its packaged layout. Then the project's timing lock, which is
   * the permission here. Note that the tier is NOT consulted: moving a line in
   * time is not restructuring the file.
   */
  const timestampsReason = !hasTiming(cell)
    ? null // an untimed row in a timed file — nothing to edit yet
    : followsRecordings
      // AQU-2204: following its recordings, a file shows no source times.
      ? t("editor.cellMenu.timestampsFollowsRecordings")
    : (cell.medium ?? "text") === "media"
      ? t("editor.row.mediaRemoveReason")
      : idmlConfiguration
        ? t("editor.row.idmlReason")
        : timingLocked && !isUserAddedLine(cell)
          ? t("editor.cellMenu.timingLocked")
          : null
  // Hidden entirely on a file with no clock (Sam, 2026-09-09): not a
  // permission, just a fact about the file, and a dead entry on every text
  // project is furniture rather than an explanation.
  const timestamps = timedFile && hasTiming(cell)
    ? {
        startSec: cell.startTime ?? 0,
        endSec: cell.endTime ?? 0,
        prevStartSec,
        nextStartSec,
        disabledReason: timestampsReason,
        // A maintainer may open the locked form: it is what points them at the
        // setting. Only for the LOCK, never for a media or IDML row, where
        // there is nothing to go and change.
        offerUnlock: Boolean(timingLocked && canUnlockTiming && timestampsReason === t("editor.cellMenu.timingLocked")),
        onUnlock: onOpenTimingSettings,
        onSave: (startSec: number, endSec: number) => onRetimeCell?.(cell.id, startSec, endSec),
      }
    : undefined
  // AQU-847: an imported MEDIA section's `value` (→ `cell.original`) is the
  // import FILENAME; its real source text is the transcript. The read surface
  // already knew that (filename only as a placeholder before transcription) —
  // the EDIT surface didn't, so opening the pencil loaded the filename and
  // committing it overwrote the transcript with the file's title. The four
  // `cell-text` helpers below carry that rule across seed/commit/display/
  // reconcile so the two surfaces can't drift apart again.
  const sourceSeed = sourceEditorSeed(cell)
  const sourceReadOnlyReasonForCell = idmlConfiguration
    ? t("editor.source.idmlProtected")
    : sourceReadOnlyReason

  // AQU-1759: split this row at its quotation marks. Offered beside the
  // inserts, to the same people, on the same files — a file with no clock,
  // where a new row needs no timing — and, like every entry in this menu,
  // drawn disabled with its reason when THIS row cannot take it. The scan only
  // runs where the entry exists.
  const offersSplit = structuralEditing && untimedInserts
  const quoteSplit = useMemo(
    () => (offersSplit ? quoteSplitForRow({ value: cell.original ?? "", valueHtml: cell.originalHtml }) : null),
    [offersSplit, cell.original, cell.originalHtml],
  )
  const splitReason = !quoteSplit
    ? null
    // The row is audio or packaged layout: the insert's own reason says why.
    : insertBelowReason
      ?? (!canEditSourceForCell
        ? t("editor.row.splitSourceLockedReason")
        : quoteSplit.refusal === "single"
          ? t("editor.row.splitNoQuoteReason")
          : quoteSplit.refusal === "formatted"
            ? t("editor.row.splitFormattedReason")
            : quoteSplit.refusal === "markup"
              ? t("editor.row.splitMarkupReason")
              : null)
  const splitAtQuotes = quoteSplit && !splitReason && onSplitAtQuotes
    ? () => onSplitAtQuotes(cell.id)
    : undefined
  const hasTranslatedText = Boolean(visibleTranslated?.trim())
  const showCompletionOverlay = isLoading && (!hasTranslatedText || loadingPhase === "aligning")
  const sourceCellDirection = useMemo(
    () =>
      resolveTextDirection(
        sourceDirectionMode,
        // Media cells read direction off the TRANSCRIPT — their stored value is
        // the import filename, whose Latin script would force LTR on an RTL
        // transcript.
        cell.medium === "media" && cell.transcription?.trim()
          ? cell.transcription
          : (cell.originalHtml ?? cell.original),
        sourceTextDirection,
      ),
    [sourceDirectionMode, sourceTextDirection, cell.originalHtml, cell.original, cell.medium, cell.transcription],
  )
  const targetCellDirection = useMemo(
    () => resolveTextDirection(
      targetDirectionMode,
      showCompletionOverlay ? (completionPreview ?? "") : (visibleTranslatedHtml ?? visibleTranslated),
      targetTextDirection,
    ),
    [targetDirectionMode, targetTextDirection, showCompletionOverlay, completionPreview, visibleTranslatedHtml, visibleTranslated],
  )
  // AQU-1908: the `lang` the target editor advertises — what the browser's
  // spell-checker reads to pick a dictionary, and what smart quotes read for
  // their style. It is the ACTIVE LANE's language code, so a Spanish lane and a
  // French lane in one project are each checked against their own dictionary.
  // The project's `targetLanguage` is the freeform label the user typed
  // ("Spanish", "Grade 7 English") — a name, not a language tag, so the
  // spell-checker could not resolve it to a dictionary at all. A lane whose
  // label matches no catalog entry resolves to nothing and the attribute is
  // omitted, leaving the browser its own default.
  const targetLanguageCode = useMemo(
    () => laneLanguageCodeForTag(activeLane, project.lanes) ?? undefined,
    [activeLane, project],
  )
  // Smart quotes type the marks the project recorded, which are also the
  // marks its quotation checks expect.
  const targetQuoteMarks = useMemo(
    () => readLanguageProfile(project.languageProfile).quoteMarks,
    [project.languageProfile],
  )
  const hasTargetFootnoteMarker = (visibleTranslated ?? "").includes("\\f")
  const mayHaveFootnotes = hasSourceFootnoteMarker || hasTargetFootnoteMarker
  const showFootnotesInExpansion = footnoteViewMode === "off" && mayHaveFootnotes
  const shouldHydrateFootnotes =
    showFootnotesInline ||
    (detailPanelOpen && expansionTab === "footnotes" && showFootnotesInExpansion)
  const allFootnotes = useMemo(
    () => shouldHydrateFootnotes ? getFootnoteDetails(cell.id) : EMPTY_CELL_FOOTNOTE_DETAILS,
    [cell.id, cell.original, visibleTranslated, getFootnoteDetails, shouldHydrateFootnotes],
  )
  const sourceDisplayFootnotes = useMemo(() => {
    if (!shouldHydrateFootnotes || !hasSourceFootnoteMarker) return EMPTY_EXTRACTED_FOOTNOTES
    const segments = segmentUsfmForDisplay(cell.original ?? "")
    if (!segments) return EMPTY_EXTRACTED_FOOTNOTES
    return segments
      .filter((segment): segment is UsfmNoteSegment => segment.kind === "note")
      .map((note) => ({
        index: note.rawStart,
        raw: note.raw,
        caller: note.caller,
        ref: note.ref,
        text: note.text,
      }))
  }, [cell.original, hasSourceFootnoteMarker, shouldHydrateFootnotes])
  const sourceDetailFootnotes = allFootnotes.sourceFootnotes.length > 0
    ? allFootnotes.sourceFootnotes
    : sourceDisplayFootnotes
  const sourceFootnotes = showFootnotesInline ? allFootnotes.sourceFootnotes : EMPTY_EXTRACTED_FOOTNOTES
  const targetFootnotes = showFootnotesInline ? allFootnotes.targetFootnotes : EMPTY_EXTRACTED_FOOTNOTES
  const hasInlineFootnotes = sourceFootnotes.length > 0 || targetFootnotes.length > 0
  const isDocxFile = (cell.fileId ?? "").endsWith(".docx")
  const terminologyConcepts = conceptsForLaneTag(
    project.terminology ?? EMPTY_CONCEPTS,
    activeLane,
    project.lanes ?? [],
  )
  const showTargetKeyTermHighlights =
    targetKeyTermHighlightMode === "always" ||
    (targetKeyTermHighlightMode === "focused" && isRowFocused)

  useEffect(() => {
    if (!localTargetDraft) return
    // Normal case: the authoritative value now carries our just-committed draft
    // (server projection or optimistic echo) — drop the local hold.
    if ((cell.translated ?? "") === localTargetDraft.value) {
      setLocalTargetDraft(null)
      return
    }
    // AQU-667 masking fix: an authoritative AI draft (sparkle / batch) landed
    // whose value differs from our stale local hold. Previously the hold was
    // only cleared on exact equality, so if a human edit's round-trip hadn't
    // landed when the prediction arrived the values never converged: the row
    // kept showing the OLD text indefinitely and a later keystroke committed
    // that old text over the AI draft. The AI draft is the newer truth — clear
    // the hold so the row (and the editor hydrating from it) shows the prediction.
    if (cell.aiDrafted) {
      setLocalTargetDraft(null)
    }
  }, [cell.translated, cell.aiDrafted, localTargetDraft])

  useEffect(() => {
    if (cell.targetEventId) pendingTargetEventIdRef.current = cell.targetEventId
  }, [cell.targetEventId])

  // AQU-1154 (I2/I4): the local hold above only clears on exact value match.
  // If the projected head moves to an event this row did NOT commit, our
  // commit either lost the head compare-and-swap or was superseded — either
  // way the server row is the newer truth, so drop the hold instead of
  // painting the losing text forever. Declared after the pendingTargetEventId
  // sync so the id we committed is read from its own ref, not that one.
  useEffect(() => {
    if (!localTargetDraft) return
    const head = cell.targetEventId
    const committed = lastCommittedEventIdRef.current
    if (head && committed && head !== committed) {
      setLocalTargetDraft(null)
    }
  }, [cell.targetEventId, localTargetDraft])

  // AQU-1699: an infraction can show below its rule's severity (an info P5 on
  // a place). A cell has at most one infraction per rule, so this row's map
  // can carry it per rule, and every mark below reads it from here.
  const ruleSeverity = useMemo(() => {
    const m = new Map<string, "major" | "minor">()
    for (const [id, rule] of ruleMap) m.set(id, rule.severity)
    for (const inf of [...cellInfractions, ...waivedInfractions]) {
      const severity = infractionSeverity(inf, m.get(inf.ruleId))
      if (severity) m.set(inf.ruleId, severity)
    }
    return m
  }, [ruleMap, cellInfractions, waivedInfractions])

  // AQU-1740: keyed by (ruleId, matchHash) so a waiver on ONE finding only
  // greys that finding's blot/highlight — see `waivedKeys` / `isSpanWaived`.
  const waivedKeys = useMemo(() => waivedKeysOf(cell.waivers), [cell.waivers])

  // Stable identity across renders (cellInfractions/waivedInfractions are
  // themselves memoized in MemoizedRow) so TranslatedEditor's violation-
  // decoration-plugin rebuild effect doesn't fire on every unrelated render.
  const mergedInfractions = useMemo(
    () => [...cellInfractions, ...waivedInfractions],
    [cellInfractions, waivedInfractions],
  )

  // AQU-664: terminology-only rules, extracted from the shared ruleMap. Used to
  // recompute term violations off the live editor buffer so the inline blot
  // lights up as-you-type instead of after the ~1.2s commit-idle debounce.
  // AQU-2654: one list per rule map, shared by every row (see termRulesOf).
  const enabledTermRules = termRulesOf(ruleMap)

  // AQU-2654: the term rules that can possibly fire on THIS cell, narrowed by
  // their source-side gate. The gate reads the cell's SOURCE, which does not
  // change while the user types in the target, so this is keyed on the source
  // fields only and survives every keystroke — the live check below then runs
  // over a handful of rules instead of the whole termbase. With 664 active
  // concepts and affix matching on, re-gating per keystroke cost ~32 ms of
  // main-thread regex, which is what made the editor "take a deep breath after
  // every letter typed".
  //
  // Deliberately keyed on the source fields `effectiveSourceText` reads rather
  // than on `cell`: the cell object gets a fresh identity on every commit and
  // overlay update, and depending on it would re-run the whole sweep each time.
  //
  // AQU-2655: only the row being edited runs the live check, so only it pays
  // for the gate — which compiles the source pattern of every term occurring in
  // the cell. Every row doing it on mount put a dense first screen's compiles
  // back in render, ahead of the source highlights that defer theirs.
  const { original: gateOriginal, medium: gateMedium, transcription: gateTranscription } = cell
  const liveTermCandidates = useMemo(
    () => (isEditorActive
      ? selectSourceApplicableTermRules(
        { original: gateOriginal, medium: gateMedium, transcription: gateTranscription },
        enabledTermRules,
      )
      : NO_LIVE_TERM_RULES),
    [isEditorActive, enabledTermRules, gateOriginal, gateMedium, gateTranscription],
  )

  // Live terminology infractions computed from the un-committed buffer. Only
  // active while this cell is being edited and a live snapshot has arrived;
  // otherwise null so the committed (health-derived) infractions are used.
  const liveTermInfractions = useMemo<RuleInfraction[] | null>(() => {
    if (!isEditorActive || liveTargetText === null) return null
    return computeLiveTermInfractions(cell, liveTargetText, liveTermCandidates)
  }, [isEditorActive, liveTargetText, liveTermCandidates, cell])

  // Infractions that drive the inline blot decorations. While editing, the
  // committed `term:` infractions (which lag by a commit cycle) are replaced by
  // the live ones so the terminology blot tracks the buffer; non-terminology
  // infractions keep the committed cadence.
  const blotInfractions = useMemo(
    () =>
      liveTermInfractions === null
        ? mergedInfractions
        : mergeBlotInfractions(mergedInfractions, liveTermInfractions),
    [mergedInfractions, liveTermInfractions],
  )

  const handleWaive = useCallback((input: { ruleId: string; matchHash?: string; reason?: string }) => {
    closeRuleCard(cell.id)
    if (!project.id) return
    // Emits a `cell.waive` event into the outbox. The pending-outbox overlay
    // (useCellsAuditStatsWithOverlay) reflects it on `cell.waivers` instantly
    // so the blot drops to its waived style; onCellCommitted flushes + refetches
    // the authoritative projection.
    void emitCellWaive({
      projectId: project.id,
      fileId: cell.fileId,
      cellId: cell.id,
      ruleId: input.ruleId,
      ...(input.matchHash ? { matchHash: input.matchHash } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      ...(activeLane ? { targetLang: activeLane } : {}),
      author: username,
    }).then(() => {
      void onCellCommitted?.(cell.id)
    }).catch((err) => {
      console.warn("[waive] emit failed:", err)
      // FRO-274: surface enqueue failure to the user so they know the waive
      // didn't persist locally — silent failure is the worst failure mode.
      setWriteError(t("editor.cell.saveFailed"))
    })
  }, [project.id, cell.fileId, cell.id, username, onCellCommitted, activeLane, t])

  const handleUnwaive = useCallback((ruleId: string, matchHash?: string) => {
    closeRuleCard(cell.id)
    if (!project.id) return
    void emitCellUnwaive({
      projectId: project.id,
      fileId: cell.fileId,
      cellId: cell.id,
      ruleId,
      ...(matchHash ? { matchHash } : {}),
      ...(activeLane ? { targetLang: activeLane } : {}),
      author: username,
    }).then(() => {
      void onCellCommitted?.(cell.id)
    }).catch((err) => {
      console.warn("[unwaive] emit failed:", err)
      // FRO-274: surface enqueue failure inline.
      setWriteError(t("editor.cell.saveFailed"))
    })
  }, [project.id, cell.fileId, cell.id, username, onCellCommitted, activeLane, t])

  const sourceRanges = useMemo<RangeHighlight[]>(() => {
    const out: RangeHighlight[] = []
    const all = [...cellInfractions, ...waivedInfractions]
    for (const inf of all) {
      const severity = ruleSeverity.get(inf.ruleId) ?? "major"
      for (const span of inf.spans) {
        if (span.side !== "source") continue
        const waived = isSpanWaived(waivedKeys, inf.ruleId, span)
        const matchHash = spanMatchHash(span)
        out.push({
          start: span.start, end: span.end, ruleId: inf.ruleId,
          ...(matchHash ? { matchHash } : {}),
          kind: waived ? "violation-waived" : (severity === "major" ? "violation-major" : "violation-minor"),
        })
      }
    }
    return out
  }, [cellInfractions, waivedInfractions, waivedKeys, ruleSeverity])

  const targetRanges = useMemo<RangeHighlight[]>(() => {
    const out: RangeHighlight[] = []
    const all = [...cellInfractions, ...waivedInfractions]
    for (const inf of all) {
      const severity = ruleSeverity.get(inf.ruleId) ?? "major"
      for (const span of inf.spans) {
        if (span.side !== "target") continue
        const waived = isSpanWaived(waivedKeys, inf.ruleId, span)
        const matchHash = spanMatchHash(span)
        out.push({
          start: span.start, end: span.end, ruleId: inf.ruleId,
          ...(matchHash ? { matchHash } : {}),
          kind: waived ? "violation-waived" : (severity === "major" ? "violation-major" : "violation-minor"),
        })
      }
    }
    return out
  }, [cellInfractions, waivedInfractions, waivedKeys, ruleSeverity])
  const showsHealthSpans = isUnvalidatedAiDraft(cell)
  const healthDisplaySpans = useMemo<HealthDisplaySpan[]>(() => {
    if (!showsHealthSpans) return []
    if (
      fastIsoSpans
      && fastIsoSpans.length > 0
      && (liveTargetText == null || liveTargetText === visibleTranslated)
    ) {
      return [...fastIsoSpans]
    }
    if (!healthScoreColorCoding) return []
    const draftText = liveTargetText ?? visibleTranslated
    if (!draftText?.trim()) return []
    const examples = resolveDraftHealthExamples({
      live: cellExamples,
      persisted: cell.aiDraft?.exampleTexts,
      exampleIds: cell.aiDraft?.exampleIds,
      lookup: (id) => {
        const view = previewCellStore?.getCellView(id)
        if (!view?.translated.trim()) return undefined
        return { source: view.original, target: view.translated }
      },
    })
    return buildDraftHealthSpans(draftText, examples).map((span) => ({
      ...span,
      title: span.kind === "supported" && span.exampleSource != null && span.exampleTarget != null
        ? t("editor.health.citedExample", {
            source: clipDraftHealthExcerpt(span.exampleSource),
            target: clipDraftHealthExcerpt(span.exampleTarget),
          })
        : undefined,
    }))
  }, [
    showsHealthSpans,
    fastIsoSpans,
    healthScoreColorCoding,
    cell.aiDraft?.exampleIds,
    cell.aiDraft?.exampleTexts,
    cellExamples,
    liveTargetText,
    visibleTranslated,
    previewCellStore,
    t,
  ])
  const targetHasRichFormatting = hasMeaningfulRichText(visibleTranslatedHtml)

  // AQU-1484: the commit path below validates a human edit by itself, and that
  // validation owes the file's repeated segments its text exactly as a click
  // on the gutter check does ("Validating one fills the rest"). No click ever
  // follows it — a self-validated row's check only opens the validator list —
  // so without this a translator who simply types a translation gets a green
  // check and empty repetitions.
  //
  // The debt is paid once the edit is SETTLED: the editor no longer holds
  // focus. An idle save with the caret still in the cell only records it;
  // paying there would re-broadcast half-typed text to every repetition on
  // each pause (why AQU-1391 kept propagation off this path altogether).
  const editorFocusedRef = useRef(false)
  const repetitionOwedRef = useRef(false)
  // Latest-ref, so settling never changes identity with the workspace's
  // handler: it is called from the editor-focus effect's cleanup, and a
  // dependency there would re-run that effect (releasing the focus lock).
  const onValidatedRef = useRef(onValidated)
  useEffect(() => { onValidatedRef.current = onValidated }, [onValidated])
  // AQU-1767 phase 2: one editing session — however many idle saves it made —
  // is ONE history step, recorded when the edit settles: the text before the
  // first save and the text after the last. Typing inside the open cell keeps
  // the editor's own undo; this is the step Undo takes back afterwards.
  const textStepRef = useRef<{ before: { value: string; valueHtml?: string }; after: { value: string; valueHtml?: string } } | null>(null)
  const settleTextStep = useCallback(() => {
    const step = textStepRef.current
    if (!step || editorFocusedRef.current) return
    textStepRef.current = null
    if (step.before.value === step.after.value) return
    recordStep({
      kind: "text.commit",
      data: { cellId: cell.id, lane: activeLane, side: "target", before: step.before, after: step.after },
      labelKey: "editor.history.stepEditText",
      fileId: cell.fileId,
    })
  }, [cell.id, cell.fileId, activeLane])
  const settleOwedRepetitions = useCallback(() => {
    settleTextStep()
    if (!repetitionOwedRef.current || editorFocusedRef.current) return
    repetitionOwedRef.current = false
    void Promise.resolve(onValidatedRef.current?.(cell.id, "typed")).catch((err) => {
      console.warn("[repetition-propagation] failed:", err)
    })
  }, [cell.id, settleTextStep])

  // Editor commit path. The plain TipTap editor (TranslatedEditor) calls
  // this on idle/blur/release with the current `{value, valueHtml}` snapshot.
  // We emit a `target.cell.commit` event chained off cell.targetEventId
  // (AD-2) and pinned to cell.sourceEventId (AD-9 staleness pin), then ping
  // the parent to revalidate useCells so the projection lands.
  const handleEditorCommit = useCallback(async ({ value, valueHtml, tmInsert }: { value: string; valueHtml: string; tmInsert?: true }): Promise<boolean> => {
    if (!editable) return false
    if (!project.id) return false
    // FRO-273: belt-and-suspenders role-mirror check. `editable` is already
    // false for roles < CONTRIBUTOR, so this guard only fires in the unlikely
    // race where `editable` hasn't updated yet after a role downgrade — it
    // prevents a guaranteed-403 event from entering the durable outbox.
    if (!canPerform("target.cell.commit", project.syncRole?.level ?? null)) {
      console.warn("[editor-commit] aborting: role too low for target.cell.commit")
      return false
    }
    // AQU-1154: the focus lock is advisory — it drives the read-only affordance
    // and the "X is editing" label, never the write path. This used to abort
    // the commit when presence said someone else held the cell, which silently
    // threw away the user's text: a socket flap drops our lease server-side,
    // the reconnect did not re-claim, a peer claimed, and our next idle/blur
    // commit vanished with only a console.warn while our editor still showed
    // it. The server head-check is the real arbiter; the commit always
    // proceeds to the outbox and any loss surfaces through stale handling.
    const idmlCommitError = validateIdmlEditorCommit(idmlConfiguration, valueHtml)
    if (idmlCommitError) {
      setWriteError(idmlCommitError)
      return false
    }
    latestTargetRef.current = { value, valueHtml }
    // Optimistic local patch: applies BEFORE the outbox enqueue so this row's
    // signature (`status original translated`) shifts and `useHealth` re-runs
    // `checkRulesForCell` for this one cell on the next render — no other
    // cell's cached infractions are invalidated. The server projection
    // arrives via `onCellCommitted` -> revalidate and overwrites this.
    const committedBefore = { value: cell.translated ?? "", ...(cell.translatedHtml !== undefined ? { valueHtml: cell.translatedHtml } : {}) }
    setLocalTargetDraft({ value, valueHtml })
    onOptimisticEdit?.(cell.id, { value, valueHtml })
    if (idmlConfiguration) {
      rememberManualStyleAlignment(cell.id, value, {
        originalHtml: cell.originalHtml,
        translatedHtml: valueHtml,
        metadata: cell.metadata,
      })
    }
    setWriteError(null)
    // RACE-3/QW-2: use the last event id we enqueued for this cell as parentId
    // rather than the lagging projection value. The workspace-level getter
    // survives Legend List row remounts and is the one the workspace CLEARS
    // when the server reports that pending commit stale (AQU-1154), so when
    // it is wired the row-local ref must not be consulted — it would re-chain
    // on the losing id. The row-local ref only covers hosts without a
    // workspace getter.
    // AQU-1578: resolveTargetCommitParent treats the optimistic placeholder
    // `targetEventId: ""` of a just-filled empty cell as absent, so a commit
    // never leaves with an empty parentId.
    const parentId = resolveTargetCommitParent({
      pending: [
        getPendingTargetEventId
          ? getPendingTargetEventId(cell.id)
          : pendingTargetEventIdRef.current,
      ],
      targetEventId: cell.targetEventId,
      sourceEventId: cell.sourceEventId,
    })
    // AQU-1578: mint the id here and record it as this cell's pending head
    // SYNCHRONOUSLY, before the asynchronous outbox write below. Recording it
    // only after the await left a window — Tab on, Shift+Tab straight back,
    // type — in which the next commit could not see this one, chained on the
    // lagging projection, and was dropped by the server as a stale sibling
    // (taking the cell's validation with it).
    const reservedEventId = uuidv7()
    const previousRowHead = pendingTargetEventIdRef.current
    pendingTargetEventIdRef.current = reservedEventId
    const releaseReservation = reservePendingTargetCommit?.(cell.id, reservedEventId, parentId)
    // AQU-538: tag the commit with the active lane. The store now renders this
    // row's ACTIVE-lane target value, so the edited text belongs to `activeLane`.
    // emitTargetCellCommit omits `''` (default lane) on the wire, so N=1 is
    // byte-identical.
    // AQU-2655: an edit that validates itself queues both events in ONE outbox
    // write (emitTargetCellCommitAndValidate): subscribers are told once, and a
    // crash cannot keep the edit and lose its validation.
    const autoValidate = !tmInsert && shouldAutoValidateHumanEdit({
      value,
      canValidate,
      allowSelfValidation: project.allowSelfValidation,
      roleLevel: project.syncRole?.level ?? null,
      scopeCanValidate: textValidationScope(project, { roleLevel: project.syncRole?.level ?? null, username }).canValidate,
    })
    const attempted = await attemptAsync(async () => {
      const commitInput = {
        id: reservedEventId,
        projectId: project.id,
        fileId: cell.fileId,
        cellId: cell.id,
        parentId,
        sourceEventId: cell.sourceEventId ?? null,
        ...(cell.sourceContentHash ? { sourceContentHash: cell.sourceContentHash } : {}),
        value,
        valueHtml,
        author: username,
        targetLang: activeLane,
      }
      const committed = autoValidate
        ? await emitTargetCellCommitAndValidate(commitInput, {
          projectId: project.id,
          fileId: cell.fileId,
          cellId: cell.id,
          author: username,
          // The same lane the commit goes to. Without it the validation
          // landed on the MAIN language: editing Spanish silently validated the
          // German row, and a member limited to Spanish had it refused.
          targetLang: activeLane,
          // AQU-1572: the vote your own edit casts for itself, not a review.
          auto: true,
          surface: "cell",
        })
        : { eventId: await emitTargetCellCommit(commitInput), validation: null }
      const eventId = committed.eventId
      lastCommittedEventIdRef.current = eventId
      // AQU-1767 phase 2: the session's step — first "before", latest "after".
      textStepRef.current = {
        before: textStepRef.current?.before ?? committedBefore,
        after: { value, valueHtml },
      }
      if (!editorFocusedRef.current) settleTextStep()
      // Restore codex behaviour: a direct human edit auto-validates the cell
      // ("a human has touched it"). The target.cell.commit above cleared any
      // prior validators (audit-stats-overlay resets activeValidators on every
      // edit), so we re-add the current user against the JUST-committed event
      // id — a cell.validate only sticks when its editEventId matches the
      // cell's latest edit. cell.validate needs only REVIEWER (≤ the CONTRIBUTOR
      // floor already required to reach this commit path), so anyone who can
      // edit can validate; guard defensively anyway. Skip empty commits so
      // clearing a cell doesn't mark an empty row "validated".
      // AQU-633: auto-validate-on-edit IS self-validation (you just authored the
      // cell), so honor the project's allowSelfValidation rule. When it's off,
      // your own work must wait for someone else — don't auto-validate. The
      // server's self-check reads cells.last_editor, which isn't committed yet
      // for this same-action commit+validate, so it can't catch this; the gate
      // has to be here. Default/undefined = allowed, preserving codex behavior.
      // AQU-1393: an exact-match Insert is the one commit through here that is
      // not the translator's own wording — it is another cell's translation
      // dropped in whole. It still lands as an ordinary edit (and so clears any
      // prior validators), but it stays unvalidated until the translator
      // validates it or edits it; that later edit commits without the flag.
      // The validation was queued with the commit, above.
      // Pass the just-assigned event id: the auto-BT in the parent pins to it
      // so the BT describes THIS commit, not the lagging projection head.
      void onCellCommitted?.(cell.id, eventId)
      if (committed.validation?.ok) {
        // AQU-1484: validated — the repetitions are owed this text. Paid
        // right here when the commit came from a settled gesture (the blur
        // commit, accepting a draft, inserting a footnote); an idle save
        // with the caret still in the cell leaves it for the blur.
        repetitionOwedRef.current = true
        settleOwedRepetitions()
      } else if (committed.validation) {
        // Non-blocking: the commit landed; only its validation was refused.
        console.warn("[auto-validate] emit failed:", committed.validation.error)
      }
      return true
    })
    if (attempted.ok) return attempted.value
    {
      const err = attempted.error
      // RES-4/M1-3: enqueue failure (IDB quota, private-mode, InsufficientRoleError)
      // must be loud. Revert the optimistic patch so the cell doesn't show
      // "saved" styling for an event that exists nowhere durable.
      console.error("[editor-commit] enqueue failed:", err)
      // AQU-1578: the reserved head exists nowhere durable — undo it, unless a
      // newer commit has already reserved over it.
      releaseReservation?.()
      if (pendingTargetEventIdRef.current === reservedEventId) {
        pendingTargetEventIdRef.current = previousRowHead
      }
      const msg = errorText(err, t("editor.write.saveFailed"))
      setWriteError(msg)
      setLocalTargetDraft(null)
      if (idmlConfiguration) {
        rememberManualStyleAlignment(cell.id, cell.translated ?? "", {
          originalHtml: cell.originalHtml,
          translatedHtml: cell.translatedHtml,
          metadata: cell.metadata,
        })
      }
      // Revert the optimistic patch to the last confirmed projection value.
      onOptimisticEdit?.(cell.id, {
        value: cell.translated ?? "",
        valueHtml: cell.translatedHtml ?? "",
      })
      return false
    }
  }, [editable, canValidate, project, cell.fileId, cell.id, cell.targetEventId, cell.translated, cell.translatedHtml, cell.originalHtml, cell.metadata, cell.sourceEventId, cell.sourceContentHash, username, activeLane, onCellCommitted, getPendingTargetEventId, reservePendingTargetCommit, onOptimisticEdit, idmlConfiguration, t, settleOwedRepetitions, settleTextStep])

  // The drag hook holds these two through refs; set them after each commit.
  useLayoutEffect(() => {
  applySegmentEdgeRef.current = (slotIndex, edge, boundary) => {
    const html = segmentHtmlRef.current
    if (!html || idmlConfiguration?.kind !== "ready") return
    const pieces = readSegmentPiecesFromHtml(html, {
      catalog: idmlStyleCatalog,
      paragraphStyleId: idmlParagraphStyleId,
    })
    const updates = reflowSegmentEdge(pieces, slotIndex, edge, boundary)
    if (!updates) return
    const next = rewriteIdmlSlotTexts(html, updates)
    if (!next || next === html) return
    if (validateIdmlEditorCommit(idmlConfiguration, next)) return
    segmentHtmlRef.current = next
    segmentEdgeDirtyRef.current = true
    const surface = targetReadContentRef.current
    if (surface) paintSegmentSlotTexts(surface, updates)
    setLocalTargetDraft({
      value: plainTextFromProtectedHtml(next, []),
      valueHtml: next,
    })
  }
  commitSegmentEdgeRef.current = () => {
    if (!segmentEdgeDirtyRef.current) return
    const html = segmentHtmlRef.current
    segmentEdgeDirtyRef.current = false
    if (!html) return
    void handleEditorCommit({
      value: plainTextFromProtectedHtml(html, []),
      valueHtml: html,
    })
  }
  })

  // AQU-618: run a single-cell AI generate/Replace, then return the translator
  // to the edited cell and confirm the save. Both entry points — the Replace
  // confirm dialog and the direct sparkle on an empty cell — used to fire
  // `onCompleteSingle` and leave focus on the dialog / rail button with no
  // saved signal, so testers re-applied the change unsure it had persisted.
  // We await the commit (completeSingle auto-commits and flushes the outbox),
  // then re-focus the cell editor only if the translator has not activated or
  // focused another cell meanwhile. The saved signal is independent of focus:
  // the originating row still confirms that its write landed.
  const completeSingleAndReturn = useCallback(async () => {
    const activationVersion = getEditorActivationVersion()
    const saved = await onCompleteSingle(cell)
    onActivateEditor(cell.id, { ifActivationVersion: activationVersion })
    // AQU-670: only confirm "Saved" when the draft actually committed. On a
    // failed enqueue completeSingle resolves `false` and records the error
    // (shown inline via the `error` line); showing "Saved" as well would give
    // the translator directly contradictory signals for a draft that was lost.
    if (!saved) return
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    setShowSaved(true)
    savedTimerRef.current = setTimeout(() => {
      setShowSaved(false)
      savedTimerRef.current = null
    }, 2400)
  }, [onCompleteSingle, cell, onActivateEditor, getEditorActivationVersion])

  const alignStylesAndReturn = useCallback(async (target: CellData = cell) => {
    if (!onAlignStyles) return
    const activationVersion = getEditorActivationVersion()
    const saved = await onAlignStyles(target)
    onActivateEditor(cell.id, { ifActivationVersion: activationVersion })
    if (!saved) return
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    setShowSaved(true)
    savedTimerRef.current = setTimeout(() => {
      setShowSaved(false)
      savedTimerRef.current = null
    }, 2400)
  }, [onAlignStyles, cell, onActivateEditor, getEditorActivationVersion])

  const noteSaved = useCallback(() => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    setShowSaved(true)
    savedTimerRef.current = setTimeout(() => {
      setShowSaved(false)
      savedTimerRef.current = null
    }, 2400)
  }, [])

  /**
   * Preview typing is a plain sentence. Persist it beside an empty copy of the
   * source runs so the words are not a style run yet. A flush that arrives
   * after a draft has already filled those runs is dropped.
   */
  const commitTranslated = useCallback((snapshot: { value: string; valueHtml: string; tmInsert?: true }) => {
    const config = idmlConfiguration
    if (config?.kind === "ready" && idmlTargetIsPreview(storedTargetHtmlRef.current, cell.metadata)) {
      return handleEditorCommit({
        ...snapshot,
        valueHtml: emptyIdmlEditableHtml(config.context.sourceHtml, config.context.metadata),
      })
    }
    if (config?.kind === "ready" && !snapshot.valueHtml.includes("data-idml-protected")) {
      return false
    }
    return handleEditorCommit(snapshot)
  }, [cell.metadata, handleEditorCommit, idmlConfiguration])

  const passPreviewToSegments = useCallback(async () => {
    translatedEditorRef.current?.flushPendingCommit()
    const latest = latestTargetRef.current
    const snapshot: CellData = {
      ...cell,
      translated: latest.value,
      translatedHtml: latest.valueHtml || cell.translatedHtml,
    }
    if (!snapshot.translated.trim()) return
    if (cellCanAlignStyles(snapshot)) {
      await alignStylesAndReturn(snapshot)
      return
    }
    if (readIdmlMetadataV2(snapshot.metadata)?.editableSlotIndexes.length !== 1) return
    const attempted = await attemptAsync(async () => {
      const placed = placeIdmlPreviewInOnlySlot(snapshot, snapshot.translated)
      const saved = await handleEditorCommit({
        value: placed.value,
        valueHtml: placed.valueHtml ?? "",
      })
      if (saved) noteSaved()
    })
    if (attempted.ok) return attempted.value
    {
      const err = attempted.error
      setWriteError(errorText(err, t("editor.idml.alignStylesFailed")))
    }
  }, [alignStylesAndReturn, cell, handleEditorCommit, noteSaved, t])

  useEffect(() => () => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
  }, [])

  // Source-edit commit path. The inline source editor (a plain TranslatedEditor)
  // calls this on idle/blur with the current source `{value, valueHtml}`. We emit
  // a `source.cell.commit` chained off the source row's head (AD-2). No AD-9 pin —
  // source rows are the pin target, not the pinned. The server enforces the
  // PROJECT_LEAD floor and the live-mode mirror lock; `enqueueEvent` also mirrors
  // the role floor client-side (InsufficientRoleError).
  const handleSourceCommit = useCallback(({ value, valueHtml }: { value: string; valueHtml: string }) => {
    if (!canEditSourceForCell || !project.id) return
    // Belt-and-suspenders role-mirror (canEditSource already encodes ≥500), in
    // case a role downgrade hasn't propagated to the capability yet.
    if (!canPerform("source.cell.commit", sourceTextAuthority(project))) {
      console.warn("[source-edit] aborting: role too low for source.cell.commit")
      return
    }
    // Decision 11: the session's Undo step starts from what the row showed
    // before its first save (the draft of an earlier session, else the seed).
    const shown = sourceDraftRef.current ?? (({ text, html }) => ({ value: text, valueHtml: html }))(sourceEditorSeed(cell))
    // Optimistic local hold so the source column shows the new text immediately
    // (cleared by the effect below once cell.original round-trips).
    setSourceDraft({ value, valueHtml })
    setWriteError(null)
    const parentId = resolveSourceCommitParent(pendingSourceCommitRef.current, cell.sourceEventId ?? null)
    if (!sourceStepRef.current) {
      sourceStepRef.current = {
        before: { value: shown.value, ...(shown.valueHtml !== undefined ? { valueHtml: shown.valueHtml } : {}) },
        after: { value, valueHtml },
        heads: parentId ? [parentId] : [],
        writes: [],
      }
    }
    const session = sourceStepRef.current
    session.after = { value, valueHtml }
    const write = emitSourceCellCommit({
      projectId: project.id,
      fileId: cell.fileId,
      cellId: cell.id,
      parentId,
      // AQU-847: on a media section this routes the typed text to
      // `transcription` and resends the filename `value` unchanged.
      ...sourceCommitFields(cell, { value, valueHtml }),
      author: username,
    }).then((eventId) => {
      pendingSourceCommitRef.current = { eventId, parentId }
      session.heads.push(eventId)
      void onCellCommitted?.(cell.id)
      return true
    }).catch((err) => {
      console.error("[source-edit] enqueue failed:", err)
      const msg = errorText(err, t("editor.write.saveSourceFailed"))
      setWriteError(msg)
      setSourceDraft(null)
      return false
    })
    session.writes.push(write)
  }, [canEditSourceForCell, project, cell, username, onCellCommitted, t])

  // Decision 11: the session becomes ONE Undo step once the source editor
  // closes, after its saves are queued (so the step knows every head they made).
  useEffect(() => {
    if (sourceEditing) return
    const session = sourceStepRef.current
    sourceStepRef.current = null
    if (!session) return
    void settleSourceStep(session, { cellId: cell.id, fileId: cell.fileId })
  }, [sourceEditing, cell.id, cell.fileId])
  // …and when the row leaves the screen with the editor still open (the list
  // is virtualized): the saves it made are still that one step (review, Oct 29).
  const sourceStepWhereRef = useRef({ cellId: cell.id, fileId: cell.fileId })
  useLayoutEffect(() => {
    sourceStepWhereRef.current = { cellId: cell.id, fileId: cell.fileId }
  }, [cell.id, cell.fileId])
  useEffect(() => () => {
    const session = sourceStepRef.current
    sourceStepRef.current = null
    if (session) void settleSourceStep(session, sourceStepWhereRef.current)
  }, [])

  // Reconcile the pending source head against the projection — the mirror of
  // ProjectWorkspace's target-side pendingTargetCommitHeadsRef reconciliation.
  // Clear the pending head ONLY when the projection has caught up to it, or when
  // a DIFFERENT head (a remote/peer source commit, mirror-sync) landed that isn't
  // the parent we chained from — in which case the next edit should chain onto
  // that new projection head. While the projection still lags at our commit's
  // parent, KEEP the pending head so the next edit chains onto it rather than
  // forking a stale sibling onto the same parent (AQU-603). When there is no
  // pending commit, handleSourceCommit falls back to cell.sourceEventId, so a
  // remote head is still adopted correctly.
  useEffect(() => {
    pendingSourceCommitRef.current = reconcilePendingSourceCommit(
      pendingSourceCommitRef.current,
      cell.sourceEventId ?? null,
    )
  }, [cell.sourceEventId])

  // Clear the optimistic source draft once the server projection carries it.
  // AQU-847: a media section's edit lands on `transcription`, not `original`,
  // so reconcile against whichever field this cell's edit actually writes —
  // otherwise the draft never clears and the row stays on optimistic text.
  useEffect(() => {
    if (sourceDraft && projectedSourceValue(cell) === sourceDraft.value) setSourceDraft(null)
  }, [cell, sourceDraft])

  // Force-close an OPEN source editor when canEditSource flips false mid-edit
  // (e.g. a settings revalidate delivers a DCS cursor). Without this the editor
  // stayed mounted but handleSourceCommit's guard silently dropped every commit
  // — the user kept typing into a void. Closing is bounded loss (only the text
  // since the flip moment); the writeError banner says WHY so it isn't silent.
  useEffect(() => {
    if (!sourceEditing || canEditSourceForCell) return
    setSourceEditing(false)
    setWriteError(
      sourceReadOnlyReasonForCell ?? t("editor.write.sourceEditingClosed"),
    )
  }, [sourceEditing, canEditSourceForCell, sourceReadOnlyReasonForCell, t])

  // Focus the inline source editor when entering edit mode (mirrors the target
  // editor's focus effect, but scoped to the source column so it can't grab the
  // target ProseMirror).
  useEffect(() => {
    if (!sourceEditing) return
    return onAnimationFrameUntil(() => {
      const pm = sourceColRef.current?.querySelector<HTMLElement>(".ProseMirror")
      if (!pm) return false
      if (document.activeElement !== pm) pm.focus()
      return true
    }, 8)
  }, [sourceEditing])

  const captureFootnoteAnchor = useCallback(() => {
    pendingFootnoteAnchorRef.current = translatedEditorRef.current?.getFootnoteInsertionAnchor() ?? null
  }, [])

  const openAddFootnoteDialog = useCallback((defaults?: AddFootnoteDialogDefaults) => {
    if (!pendingFootnoteAnchorRef.current) captureFootnoteAnchor()
    const anchor = pendingFootnoteAnchorRef.current
    const translatedText = visibleTranslated ?? ""
    const markerOptions = footnoteMarkerOptions(translatedText, anchor, targetFootnoteNumberOffset, targetFootnoteLetterOffset, t)
    // AQU-3004: preserve the translator's marker style across verses and across
    // chapters (where targetFootnoteLetterOffset resets to 0 so the new chapter
    // begins at "a") via the project preference + file-level fallback.
    const markerStyle = resolveDefaultFootnoteMarkerStyle({
      explicitStyle: defaults?.markerStyle,
      explicitCaller: defaults?.caller,
      savedPreference: readFootnoteMarkerStylePreference(project.id),
      cellLetterCount: countLetteredFootnotes(translatedText),
      cellNumericCount: countNumericFootnotes(translatedText),
      chapterLetterOffset: targetFootnoteLetterOffset,
      chapterNumericOffset: targetFootnoteNumberOffset,
      fileTargetFootnoteStyle,
    })
    setAddFootnoteDefaults({
      caller: defaults?.caller ?? (markerStyle === "lettered" ? markerOptions.lettered.caller : "+"),
      ref: defaults?.ref ?? defaultFootnoteRef(cell),
      text: defaults?.text ?? "",
      markerStyle,
      anchorText: defaults?.anchorText ?? footnoteAnchorText(anchor),
      insertionPreview: anchor
        ? {
          before: anchor.previewBefore ?? "",
          after: anchor.previewAfter ?? "",
        }
        : undefined,
      markerOptions,
    })
    setAddFootnoteOpen(true)
  }, [captureFootnoteAnchor, cell, visibleTranslated, targetFootnoteNumberOffset, targetFootnoteLetterOffset, fileTargetFootnoteStyle, project.id, t])

  const handleAddFootnote = useCallback((value: AddFootnoteDialogValue) => {
    writeFootnoteMarkerStylePreference(project.id, value.markerStyle)
    const marker = createUsfmFootnoteMarker(value)
    const inserted = translatedEditorRef.current?.insertFootnoteMarker(
      marker,
      pendingFootnoteAnchorRef.current,
    ) ?? false

    if (!inserted) {
      // AQU-2206: no live editor to insert into (the dialog's text field took
      // focus, which deactivated the cell and unmounted it), so commit the
      // stored text ourselves — spliced at the anchor the dialog previewed, not
      // appended to the end of the cell.
      const next = insertFootnoteMarkerAtAnchor(
        visibleTranslated ?? "",
        marker,
        pendingFootnoteAnchorRef.current,
      )
      handleEditorCommit({ value: next, valueHtml: next })
    }

    pendingFootnoteAnchorRef.current = null
    onFootnoteCreated?.()
    setAddFootnoteOpen(false)
  }, [project.id, visibleTranslated, handleEditorCommit, onFootnoteCreated])

  const handleCreateTargetFootnote = useCallback((sourceFootnote: ExtractedFootnote) => {
    pendingFootnoteAnchorRef.current = null
    openAddFootnoteDialog({
      caller: sourceFootnote.caller || "+",
      ref: sourceFootnote.ref || defaultFootnoteRef(cell),
      text: sourceFootnote.text,
      markerStyle: footnoteMarkerStyleFromCaller(sourceFootnote.caller),
    })
  }, [cell, openAddFootnoteDialog])

  // Add-from-selection: capture a source-side text selection so the
  // translator can add it to terminology without leaving the editor.
  const handleSourceMouseUp = useCallback(() => {
    if (!onAddConceptFromSelection && !onAskAiFromSelection && !hasSelectionExtensionActions) return
    const sel = window.getSelection()
    const text = sel && !sel.isCollapsed ? sel.toString().trim() : ""
    // A collapsed mouseup must not wipe a prior capture. The add-term popover
    // lives inside this source cell, so its mouseup bubbles here after focus
    // has already collapsed the browser selection (AQU-1006 / AQU-260).
    if (!text) return
    // The context line (reference, cell label, tag chips, metadata field
    // labels — AQU-1369) is chrome, not source text: selecting any of it must
    // not offer "Ask AI" / "Add to terminology".
    const anchor = sel?.anchorNode
    const anchorEl = anchor instanceof Element ? anchor : anchor?.parentElement
    if (anchorEl?.closest("[data-selection-ignore]")) return
    captureSelection(text)
    setSourceSelection(text)
  }, [onAddConceptFromSelection, onAskAiFromSelection, hasSelectionExtensionActions, captureSelection])

  const handleAddTermOpenChange = useCallback((open: boolean) => {
    if (open) {
      const text = capturedSelectionRef.current
      if (text) setSourceSelection(text)
    }
    setAddTermOpen(open)
  }, [])

  const handleCreateTerm = useCallback((draft: ConceptDraft) => {
    captureSelection(null)
    setSourceSelection(null)
    setAddTermOpen(false)
    window.getSelection()?.removeAllRanges()
    void onAddConceptFromSelection?.(draft)
  }, [onAddConceptFromSelection, captureSelection])

  // FRO-260: toolbar mouse-down/up guards used by the selectionchange handler.
  // Set when the user presses down on a SelectionTermActions button so the
  // FRO-248 selectionchange guard knows not to clear sourceSelection before the
  // click callback fires. Cleared on mouseup or mouseleave.
  const handleToolbarMouseDown = useCallback(() => {
    toolbarMouseDownRef.current = true
  }, [])
  const handleToolbarMouseUp = useCallback(() => {
    toolbarMouseDownRef.current = false
  }, [])

  // Promote the current source selection into the AI agent as a context chip.
  // FRO-260: read capturedSelectionRef (not state) for the same mousedown-race reason.
  const handleAskAiFromSelection = useCallback(() => {
    const text = capturedSelectionRef.current
    if (!text || !onAskAiFromSelection) return
    onAskAiFromSelection(
      buildSourceChip({
        chipId: `chip-${cell.fileId}-${cell.id}-${Date.now().toString(36)}`,
        fileId: cell.fileId,
        cellId: cell.id,
        canonicalRef: cell.context ?? cell.group ?? undefined,
        selection: text,
      }),
    )
    // Dismiss the toolbar, like the terminology path.
    captureSelection(null)
    setSourceSelection(null)
    window.getSelection()?.removeAllRanges()
  }, [onAskAiFromSelection, cell.fileId, cell.id, cell.context, cell.group, captureSelection])

  // FRO-248: clear source selection when the browser selection collapses (user
  // clicked elsewhere or selected text in a different row). This prevents the
  // "Add to terminology" toolbar from floating over a different row's content.
  // FRO-260: guard — do NOT clear when the user is pressing down on a toolbar
  // button (toolbarMouseDownRef=true). The selectionchange fires before onClick
  // in the mousedown-click sequence; clearing here would make onClick see null.
  useEffect(() => {
    if (!sourceSelection) return
    // While the add-term popover is open it owns the captured term — focusing
    // an input collapses the browser selection, and clearing sourceSelection
    // here would unmount the toolbar (and the popover) mid-edit.
    if (addTermOpen) return
    const handleSelectionChange = () => {
      // Suppress if the user is mid-click on the SelectionTermActions toolbar.
      if (toolbarMouseDownRef.current) return
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.toString().trim() === "") {
        setSourceSelection(null)
      }
    }
    document.addEventListener("selectionchange", handleSelectionChange)
    return () => document.removeEventListener("selectionchange", handleSelectionChange)
  }, [sourceSelection, addTermOpen])

  // FRO-204: Chip click handler for terminology chips in the target.
  const handleTermChipClick = useCallback((term: string, anchor: HTMLElement) => {
    setTermChipState({ term, anchor })
  }, [])

  const emitValidationChange = useCallback(async (validated: boolean) => {
    // FRO-273: role-mirror guard — viewer/commenter should never reach here
    // (canValidate=false disables the button) but guard defensively so a
    // guaranteed-403 never enters the outbox.
    if (!canPerform(validated ? "cell.validate" : "cell.unvalidate", project.syncRole?.level ?? null)) {
      console.warn("[validate] aborting: role too low for", validated ? "cell.validate" : "cell.unvalidate")
      return false
    }
    // AQU-633: additive lane/file scope guard. A scoped member's validate on an
    // out-of-scope cell is a guaranteed 403 — don't optimistically flip then
    // revert. The toggle is already greyed (canValidateThisCell); this covers
    // keyboard/programmatic triggers too. Unscoped members are always in scope.
    if (!isInMemberScope(myScopes, cell.fileId, activeLane)) {
      console.warn("[validate] aborting: cell out of the caller's assigned scope")
      return false
    }
    // AQU-1571: the same for the project's text rules (see `textBlock`). Only
    // on the way in: the server never gates taking your own vote back.
    if (validated && textBlock) {
      console.warn("[validate] aborting: the project's validation rules refuse this vote:", textBlock)
      return false
    }
    // AQU-646: `getPendingTargetEventId` covers the take case. Recording emits an
    // empty target commit to create the row, and the projection has not come
    // back by the time the control appears — without this, validating a
    // just-recorded line would silently do nothing, which is the exact failure
    // the empty commit exists to prevent.
    // AQU-1578: firstEventId skips the optimistic placeholder `""`.
    const editEventId =
      firstEventId(cell.targetEventId, pendingTargetEventIdRef.current, getPendingTargetEventId?.(cell.id))
    if (!project.id || !editEventId) return false
    // AQU-538: scope the validation to the active lane. emitCellValidate/
    // emitCellUnvalidate omit `''` (default lane) on the wire, so N=1 is
    // byte-identical.
    const emit = validated ? emitCellValidate : emitCellUnvalidate
    const attempted = await attemptAsync(async () => {
      await emit({
        projectId: project.id,
        fileId: cell.fileId,
        cellId: cell.id,
        editEventId,
        author: username,
        targetLang: activeLane,
        surface: "cell", // AQU-1572
      })
      // AQU-1767 phase 2: your own vote, as a step Undo can take back.
      recordStep({
        kind: "vote.text",
        data: { cellId: cell.id, lane: activeLane, voted: validated, editEventId },
        labelKey: validated ? "editor.history.stepValidate" : "editor.history.stepUnvalidate",
        fileId: cell.fileId,
      })
      await onCellCommitted?.(cell.id)
      // AQU-1391: only on the way IN. Un-validating a cell must not push its
      // text anywhere, and the propagation runs after the commit has flushed
      // so it reads this cell's settled head.
      if (validated) await onValidated?.(cell.id, "click")
      return true
    })
    if (attempted.ok) return attempted.value
    {
      const err = attempted.error
      console.warn(`[${validated ? "validate" : "unvalidate"}] emit failed:`, err)
      // FRO-274: surface enqueue failure inline.
      setWriteError(t("editor.cell.saveFailed"))
      return false
    }
  }, [cell.fileId, cell.id, cell.targetEventId, project.id, project.syncRole?.level, username, activeLane, myScopes, textBlock, onCellCommitted, onValidated, getPendingTargetEventId, t])

  // AQU-1333: close the activation window — always through here, so the row can
  // never be left as a stray editing host competing with the real editor.
  const closeActivationCapture = useCallback(() => {
    awaitingEditorFocusRef.current = false
    activationCaptureRef.current?.close()
    activationCaptureRef.current = null
  }, [])

  const requestTargetEdit = useCallback((pointerSelection?: IdmlPointerSelection | null) => {
    if (!editable || isLoading || lockHolderLabel || styleSegmentDragRef.current) return
    setPendingIdmlPointerSelection(pointerSelection ?? null)
    // AQU-746: open the keystroke-buffer window and move focus to the persistent
    // row wrapper *synchronously*, before React swaps the read view out. Without
    // this the read view unmounts, focus falls to <body>, and any keydown before
    // the editor focuses is lost. On the row wrapper those keydowns are catchable
    // (handleGridRowKeyDown) and get replayed on editor focus.
    awaitingEditorFocusRef.current = true
    pendingActivationInputRef.current = ""
    rowRef.current?.focus({ preventScroll: true })
    // AQU-1333: and catch the text that never arrives as a keydown — agent
    // insertText, IME, dictation, paste — into the same buffer, so the editor's
    // existing replay-on-focus drains all of it together and in order.
    activationCaptureRef.current?.close()
    activationCaptureRef.current = rowRef.current && activationCaretHostRef.current
      ? openActivationInputCapture({
        host: rowRef.current,
        caretHost: activationCaretHostRef.current,
        onText: (text) => { pendingActivationInputRef.current += text },
      })
      : null
    onActivateEditor(cell.id)
  }, [editable, isLoading, lockHolderLabel, onActivateEditor, cell.id])

  // A row unmounting mid-activation (virtualisation, lane switch, file change)
  // would otherwise leave its listeners and `contenteditable` behind.
  useEffect(() => closeActivationCapture, [closeActivationCapture])

  // AQU-1534: the same window, for activations that did NOT start on this row.
  //
  // Tab / Shift+Tab / ArrowUp / ArrowDown from a neighbouring cell (and every
  // programmatic jump) activate this row through `onActivateEditor` in the
  // table, never through `requestTargetEdit` — so the AQU-746 / AQU-1333
  // window was never opened on the destination. The previous row's editor
  // unmounts during the same commit, focus falls to `<body>`, and for the
  // frames until this row's TipTap mounts and takes the caret there is no
  // editing host at all: keystrokes, `Input.insertText`, IME commits and
  // pastes in that gap are dropped with nothing to catch them.
  //
  // That is silent data damage for a translator working by keyboard: the row
  // they tabbed into stays empty while they keep typing, so their text ends up
  // beside the wrong source — and a wrong pairing can then be validated. Open
  // the window here so every activation path is covered, and park focus on the
  // row wrapper so `handleGridRowKeyDown` buffers keydowns as it does after a
  // click. The editor's own `onFocus` drains the buffer and closes the window.
  useEffect(() => {
    if (!isEditorActive) return
    if (!editable || isLoading || lockHolderLabel) return
    // The pointer path already opened it, or the editor already owns the caret.
    if (activationCaptureRef.current || editorFocusedRef.current) return
    // Only when the caret is genuinely nowhere. An activation driven from a
    // side panel while the translator types somewhere else must not steal
    // focus, and grid-row focus (Escape-to-grid) is navigation, not editing.
    const active = document.activeElement
    if (active && active !== document.body) return
    awaitingEditorFocusRef.current = true
    rowRef.current?.focus({ preventScroll: true })
    activationCaptureRef.current = rowRef.current && activationCaretHostRef.current
      ? openActivationInputCapture({
        host: rowRef.current,
        caretHost: activationCaretHostRef.current,
        onText: (text) => { pendingActivationInputRef.current += text },
      })
      : null
  }, [isEditorActive, editable, isLoading, lockHolderLabel])

  /**
   * AQU-1393: put an exact match's existing translation into this cell's target.
   *
   * It fills the EDITOR rather than committing behind it, so the insert is the
   * same write the translator could have typed: they can edit or undo it before
   * it settles. Unlike typing it carries no validation of its own — the editor
   * tags the commit `tmInsert` and `handleEditorCommit` skips auto-validation
   * for it. When the row is still a read view the text is queued and the editor
   * is opened — TranslatedEditor drains the queue when it focuses.
   */
  const handleInsertExampleTarget = useCallback((target: string) => {
    if (!editable || isLoading || lockHolderLabel || idmlConfiguration) return
    if (isEditorActive) {
      translatedEditorRef.current?.replacePlainText(target)
      return
    }
    pendingExampleInsertRef.current = target
    requestTargetEdit(null)
  }, [editable, idmlConfiguration, isEditorActive, isLoading, lockHolderLabel, requestTargetEdit])

  const handleTargetPresenceSelection = useCallback((selection: TargetPresenceSelection | null) => {
    onTargetPresenceSelection?.(cell.id, selection)
  }, [cell.id, onTargetPresenceSelection])

  const handleEditorFocus = useCallback(() => {
    editorFocusedRef.current = true
    // AQU-746: the editor now owns the caret — stop buffering; TranslatedEditor
    // replays whatever was captured during activation (see its onFocus).
    // AQU-1333 closes the row's editing host in the same breath, so the two
    // never both look editable.
    closeActivationCapture()
    onActivateEditor(cell.id)
    onClaimCell?.(cell.id)
    onAckRemoteChange?.(cell.id)
  }, [cell.id, closeActivationCapture, onActivateEditor, onClaimCell, onAckRemoteChange])

  const handleEditorBlurOuter = useCallback(() => {
    // AQU-746: activation was abandoned without the editor ever focusing — drop
    // any buffered keys so they can't leak into a later, unrelated activation.
    closeActivationCapture()
    pendingActivationInputRef.current = ""
    // Same reasoning for the pending TM insert (AQU-1393): an abandoned
    // activation must not leave a stale target queued for the next one.
    pendingExampleInsertRef.current = null
    if (editorFocusedRef.current) {
      editorFocusedRef.current = false
      onReleaseCell?.(cell.id)
    }
    // AQU-1484: the translator left the cell — an edit an earlier idle save
    // already validated is settled now.
    settleOwedRepetitions()
    onDeactivateEditor(cell.id)
  }, [cell.id, closeActivationCapture, onDeactivateEditor, onReleaseCell, settleOwedRepetitions])

  useEffect(() => {
    if (!isEditorActive) return
    const cancelFocus = onAnimationFrameUntil(() => {
      const pm = rowRef.current?.querySelector<HTMLElement>(".ProseMirror")
      if (!pm) return false
      if (document.activeElement !== pm) {
        // The activation window made the row an editing host with the caret
        // parked inside it. Left open, the browser hands focus straight back
        // to the row: an IDML editor, which keeps the caret where it is below,
        // never focused and its typing went to the row. The buffered text is
        // already in pendingActivationInputRef; the editor drains it on focus.
        closeActivationCapture()
        pm.focus({ preventScroll: true })
        // See focusCellEditorByIndex: native caret-at-end breaks empty IDML slots.
        if (idmlConfiguration || pm.querySelector("[data-idml-version]")) return true
        const sel = window.getSelection()
        if (sel) {
          const range = document.createRange()
          range.selectNodeContents(pm)
          range.collapse(false)
          sel.removeAllRanges()
          sel.addRange(range)
        }
      }
      return true
    }, 8)
    return () => {
      cancelFocus()
      if (editorFocusedRef.current) {
        editorFocusedRef.current = false
        onReleaseCell?.(cell.id)
      }
      // AQU-1484: the editor can go away without a blur event (the row
      // unmounts, another row takes over) — that settles the edit too.
      settleOwedRepetitions()
    }
  }, [isEditorActive, cell.id, closeActivationCapture, idmlConfiguration, onReleaseCell, settleOwedRepetitions])

  const handleDiscardLocalAndReload = useCallback(() => {
    onAckRemoteChange?.(cell.id)
    onCellCommitted?.(cell.id)
  }, [cell.id, onAckRemoteChange, onCellCommitted])

  // Detect formatting loss: source has inline style marks that the target doesn't.
  const sourceHasFormatting = hasMeaningfulRichText(cell.originalHtml)
  const targetHtml = visibleTranslatedHtml ?? ""
  const targetHasFormatting = hasMeaningfulRichText(targetHtml)
  const showFormattingLossWarning =
    sourceHasFormatting && !targetHasFormatting && visibleTranslated.trim().length > 0

  const healthValue = healthRibbonPoint.rawScore
  const smoothedHealthValue = healthRibbonPoint.smoothedScore

  // AQU-800: timeline-ordered cells carry a timecode range as their context
  // (e.g. "00:00:00.000 --> 00:00:03.970"). Left-align that line so the
  // timecodes sit above the left edge of the source text; other context
  // (scripture verse refs like "GEN 1:1", empty) stays centered. Reuse the
  // existing timestamp-range parser rather than inventing a second rule.
  const contextIsTimecode = Boolean(cell.context && parseTimestampRange(cell.context))

  const selectedAudio = cell.selectedAudioId ? cell.attachments?.[cell.selectedAudioId] : undefined
  const hasAudio = Boolean(selectedAudio && !selectedAudio.isDeleted)
  /**
   * AQU-490: does this line have a recording ANYWHERE — on the default track
   * or on an added one?
   *
   * `hasAudio` above is deliberately narrower and stays that way: it feeds the
   * audio controller, the transcript comparison and the rail's play button,
   * all of which are about ONE clip. This is the different question — "is
   * there anything recorded on this line at all" — which the Recording tab and
   * its attention dot were answering with the default track alone. A line
   * whose only take sat on an added target-audio track therefore showed
   * "No audio yet" while every server counter called it recorded, and Sam's
   * every-track-must-be-validated rule cannot mean anything while the text
   * view cannot see those tracks.
   */
  const hasAnyTrackAudio = useMemo(() => {
    const selections = slotSelections({
      selectedBySlot: cell.selectedBySlot,
      selectedAudioId: cell.selectedAudioId ?? null,
      selectedGeneratedVoiceAudioId: cell.selectedGeneratedVoiceAudioId ?? null,
    })
    for (const audioId of Object.values(selections)) {
      const att = cell.attachments?.[audioId]
      if (att && !att.isDeleted && (att.role ?? "dub") === "dub") return true
    }
    return false
  }, [cell.selectedBySlot, cell.selectedAudioId, cell.selectedGeneratedVoiceAudioId, cell.attachments])
  const cellAudioTimings = cell.selectedAudioId ? cell.audioTimings?.[cell.selectedAudioId] : undefined
  // Nothing to show in the Recording tab: no take of this line's own (the
  // imported programme clip is not one), no programme section selected, and
  // no heard line performing it.
  const recordingTabEmpty =
    !hasAudio &&
    !linkedTakes?.some((t) => t.hasTake) &&
    !Object.entries(cell.attachments ?? {}).some(([id, a]) => !a.isDeleted && !audioIdSeededWith(id, cell.fileId))
  const selectedGeneratedVoice = cell.selectedGeneratedVoiceAudioId
    ? cell.attachments?.[cell.selectedGeneratedVoiceAudioId]
    : undefined
  const hasGeneratedVoice = Boolean(selectedGeneratedVoice && !selectedGeneratedVoice.isDeleted)
  const generatedVoiceTimings = cell.selectedGeneratedVoiceAudioId
    ? cell.audioTimings?.[cell.selectedGeneratedVoiceAudioId]
    : undefined

  // Minimal CodexCell shape for the audio hook — useCellAudio only ever reads
  // cell.metadata.selectedAudioId and cell.metadata.attachments[selectedAudioId]
  // (verified in useCellAudio.ts), so the dep array is narrowed to exactly
  // those fields. Previously this depended on cell.id/cell.type/cell.translated
  // too, so every debounced text commit reallocated both objects and
  // re-triggered downstream effects keyed on their identity.
  const cellForAudio = useMemo(() => ({
    metadata: {
      attachments: cell.attachments,
      selectedAudioId: cell.selectedAudioId,
    },
  } as unknown as import("@/lib/codex-editor/types").CodexCell), [
    cell.attachments, cell.selectedAudioId,
  ])
  // This row shows only WHICH WORD is spoken (the karaoke highlight, here and
  // in the editor), so its players report the playhead per word, not per
  // frame: one playback per take makes them follow the Recording tab too, and a per-frame playhead re-rendered the whole row
  // on every frame a take played anywhere (2026-09-30).
  const audioController = useCellAudio(project, cellForAudio, cell.fileId, {
    timeKey: (t) => findActiveTimingIndex(cellAudioTimings, t),
  })
  // Round 5: when the rail plays the SHARED source clip (media section), it
  // must stop at the section's end — the play-queue windows this clip, but
  // this per-cell player was never told the window, so play ran on through
  // the rest of the film. Takes and generated clips stay unconstrained.
  const railSectionWindow =
    isSourceSegmentSelected(cell) &&
    typeof cell.startTime === "number" && Number.isFinite(cell.startTime) &&
    typeof cell.endTime === "number" && Number.isFinite(cell.endTime) &&
    cell.endTime > cell.startTime
      ? { start: cell.startTime, end: cell.endTime }
      : null
  // AQU-1767 (Sam's walk, 2026-10-15): a take plays here as it plays
  // everywhere else — its trimmed part, and a split take its pieces with the
  // space between them skipped. This player played the raw recording, gaps
  // and all, and being a copy of the take the Recording tab shows, it took
  // over the tab's waveform once it had played.
  const takeWindow = railSectionWindow ? null : takePlayWindow(cell.attachments, cell.selectedAudioId)
  const railWindowKey = railSectionWindow
    ? `s${railSectionWindow.start}-${railSectionWindow.end}`
    : takeWindow
      ? `t${takeWindow.start}-${takeWindow.end}~${takeWindow.gaps?.map((g) => `${g.start}-${g.end}`).join(",") ?? ""}`
      : ""
  const { setTrim: setRailTrim } = audioController
  const railPlaying = audioController.isPlaying
  const applyRailWindow = useStableCallback(() => {
    if (railSectionWindow) setRailTrim(railSectionWindow.start, railSectionWindow.end)
    else if (takeWindow) setRailTrim(takeWindow.start, takeWindow.end, takeWindow.gaps)
    else setRailTrim(null, null)
  })
  // railWindowKey stands for both windows: the trim is set again when one of
  // them moves, not when a render rebuilds an equal one.
  useEffect(() => {
    applyRailWindow()
  }, [railWindowKey, setRailTrim, applyRailWindow])
  const cellForGeneratedVoice = useMemo(() => ({
    metadata: {
      attachments: cell.attachments,
      selectedAudioId: cell.selectedGeneratedVoiceAudioId,
    },
  } as unknown as import("@/lib/codex-editor/types").CodexCell), [
    cell.attachments, cell.selectedGeneratedVoiceAudioId,
  ])
  const generatedVoiceController = useCellAudio(project, cellForGeneratedVoice, cell.fileId, {
    timeKey: (t) => findActiveTimingIndex(generatedVoiceTimings, t),
  })
  // The Recording tab keeps players of its own and is NOT handed these (AQU-1211 handed them over so the word highlight
  // would follow the card's play button). One playback per take now keeps
  // every copy of a take in step, these included, so the highlight still
  // follows; and these publish a word at a time, which would make the card's
  // playhead step from word to word.

  // AQU-521: karaoke-while-listening for the read-only target view. When a cell
  // is not being actively edited its target renders as plain text (not a
  // ProseMirror editor), so the editor's karaoke plugin can't paint the active
  // word. Compute the active word's plain-text offset span from whichever audio
  // is playing (recorded take or generated voice) so KaraokeReadText can paint
  // it as playback advances. Scoped to plain (non-USFM, non-rich) target text —
  // WordTiming offsets are computed against that plain text.
  const targetIsPlainText = useMemo(
    () => !targetHasRichFormatting && segmentUsfmForDisplay(visibleTranslated ?? "") === null,
    [targetHasRichFormatting, visibleTranslated],
  )
  // Play All sounds a queue element, not this row's player. While it is on
  // this line, follow that clock. A take's clock already matches word timings;
  // a shared source clip reports file time, so subtract the section start.
  const queuePlayhead = useQueueCellPlayhead(cell.id)
  const queueWordTime = queuePlayhead == null
    ? null
    : queueClockIsFileTime(cell) && typeof cell.startTime === "number" && Number.isFinite(cell.startTime)
      ? queuePlayhead - cell.startTime
      : queuePlayhead
  const highlightTime = audioController.isPlaying
    ? audioController.currentTime
    : generatedVoiceController.isPlaying
      ? generatedVoiceController.currentTime
      : queueWordTime
  const highlightTimings = audioController.isPlaying || (queueWordTime != null && hasAudio)
    ? cellAudioTimings
    : generatedVoiceController.isPlaying || queueWordTime != null
      ? generatedVoiceTimings
      : cellAudioTimings
  const karaokeReadRange = useMemo(() => {
    if (!targetIsPlainText || highlightTime == null) return null
    return activeWordRange(highlightTimings, highlightTime)
  }, [targetIsPlainText, highlightTimings, highlightTime])

  // When this cell starts playing, gently bring it into view if it's
  // off-screen. Skips when the user is actively interacting with another cell
  // (focus inside an editable element).
  //
  // AQU-1636: this used to scroll the row's own DOM node
  // (`scrollIntoView({ block: "center" })`) off a per-mount `wasPlaying`
  // flag, and both halves misbehaved on a transcribed media file — where one
  // mp3 is split into many short rows, so playing a line from the rail scrolls
  // through plenty of them:
  //   * a raw DOM scroll walks every scrollable ANCESTOR and lands in a
  //     coordinate space the virtualized list is still correcting (recycled
  //     rows, estimated heights), and being unstamped it reads as a USER
  //     scroll, which silently kills playback-follow. Every code-driven list
  //     scroll goes through `programmaticListScroll` for exactly that reason,
  //     so this one asks the TABLE to reveal the row by id instead.
  //   * the flag starts `false` on each mount, so a row remounting while its
  //     clip was already sounding counted as a fresh start and yanked the list
  //     back onto itself — the user could not scroll away during playback.
  //     `isPlaybackStart` only fires on a false → true transition this row
  //     observed itself.
  const seenPlayingRef = useRef<SeenPlaying>(null)
  useEffect(() => {
    const previous = seenPlayingRef.current
    const anyPlaying = audioController.isPlaying || generatedVoiceController.isPlaying
    seenPlayingRef.current = anyPlaying
    if (!isPlaybackStart(previous, anyPlaying)) return
    const ae = document.activeElement
    const userIsTyping = ae instanceof HTMLElement && (
      ae.isContentEditable || ae.tagName === "INPUT" || ae.tagName === "TEXTAREA"
    )
    if (userIsTyping) return
    onRevealForPlayback?.(cell.id)
  }, [audioController.isPlaying, generatedVoiceController.isPlaying, cell.id, onRevealForPlayback])
  // The transcribe / correct-transcript handlers moved into CellTakeBlock
  // (2026-08-22) so they can be scoped to whichever cell OWNS the recording —
  // a linked heard line's take must write to the cue sibling, not to this row.
  const { session: rowSession } = useFrontierSession()
  // AQU-490: flush-then-poke after an audio vote, shared with every other
  // surface that can cast one.
  const commitAudioValidation = useAudioValidationCommit(rowSession?.jwt ?? null)

  // TEXT, and only text. Under AQU-646 a recorded take counted as target
  // content here, so that a line added into a silence — where the dub is the
  // deliverable — could be validated at all: the text control was the only
  // control there was. Audio has its own now (AQU-490), and Sam's ruling of
  // 2026-09-22 is that the text control appears only where there is text; a
  // line with just a recording gets just the mic. Without this, an empty cell
  // offered a way to "validate" a translation that does not exist.
  const hasContent = Boolean(visibleTranslated && visibleTranslated.trim())

  // The automatic stage uses the smoothed server-derived estimate. Missing
  // evidence is unknown, not an endorsement-derived zero. Validation is a
  // separate authoritative stage and automatic rule issues stay visible.
  const decayConfig = useMemo(
    () => resolveDecayConfig(project.decaySettings, readValidationCount(project)),
    [project],
  )
  const cellNeedsAttention = hasContent
    && healthRibbonPoint.stage === "automatic"
    && smoothedHealthValue !== undefined
    && needsAttentionFromConfidence(smoothedHealthValue, decayConfig.decayWarnThreshold)

  const hasMajorInfraction = cellInfractions.some(
    (i) => infractionSeverity(i, ruleMap.get(i.ruleId)?.severity) === "major",
  )
  const infractionCount = cellInfractions.length


  // SECURITY: originalHtml below is sanitized at the render boundary by
  // sanitizeSourceDisplayHtml, which allowlists exactly the inline tags the
  // parsers produce (<b>, <i>, <u>, <s>, <code>). Anything else in an imported
  // document — notably <img>/<a>, which DOMPurify's defaults let through —
  // is dropped rather than rendered. See OPS-8.
  // Prefer the explicitly-assigned cast member's name; then the character the
  // cell itself names; then the cell's own label (e.g. a chapter/verse marker
  // from USFM), then nothing.
  //
  // AQU-1018: `ownCastName` is the middle rung, and it is what makes a freshly
  // imported subtitle row say who is speaking. The assigned-voice name only
  // resolves once `castAssignments` has landed AND the voice is still in the
  // library, and neither holds at the moment the client actually needs the
  // label: on import there are no targets yet to read the name off, the
  // character sheet's `cast.assign` events land BEFORE the `saveTts` that mints
  // the voices (a documented degraded-success window in
  // ProjectWorkspace.handleImportCharacters), and deleting a voice later strands
  // every assignment pointing at it. In all three the sheet's `cast_name` is
  // sitting right there on the cell — the cast gutter has always drawn it — and
  // the two corners went blank anyway.
  const castVoiceId = cellLabelsEnabled ? assignedCastVoiceId(project.ttsSettings, cell) : undefined
  const castName = castVoiceId ? findVoice(project.ttsSettings, castVoiceId)?.name : undefined
  // AQU-2408: the label just typed in this row's corner, shown until the
  // projection carries it back. The field closes on Enter, and the stored value
  // only moves once the event has round-tripped, so without this the corner
  // would go blank (or snap back to the old label) for that long. It is dropped
  // the moment the stored label changes at all, and after a few seconds
  // regardless, so a write that never lands cannot leave a label on screen.
  const [pendingLabel, setPendingLabel] = useState<{ value: string | null } | null>(null)
  const [seenStoredLabel, setSeenStoredLabel] = useState(cell.cellLabel ?? null)
  if ((cell.cellLabel ?? null) !== seenStoredLabel) {
    setSeenStoredLabel(cell.cellLabel ?? null)
    setPendingLabel(null)
  }
  useEffect(() => {
    if (!pendingLabel) return
    const timer = setTimeout(() => setPendingLabel(null), PENDING_LABEL_HOLD_MS)
    return () => clearTimeout(timer)
  }, [pendingLabel])
  const ownLabel = pendingLabel ? pendingLabel.value : cell.cellLabel ?? null
  const labelText = castName ?? ownCastName(cell) ?? ownLabel
  // AQU-1687: Bible voices. The voice chip outranks only the cell's own
  // label: an assigned voice or a `cast_name` keeps the slot whether or not
  // cell labels are shown, because dubbing projects already name their
  // speakers there. The chip has its own switch (View settings → Bible data).
  const cellVoices = useCellVoices(cell.group, cell.type)
  // AQU-1689: Who's Who. The source's mention words, when its words are the
  // pack's (a Greek or Hebrew source; null otherwise), and the Context tab.
  const shownSourceText = displayedSourceText(cell, sourceDraft?.value)
  const cellMentions = useCellMentionWords(cell.id, cell.group, cell.type, shownSourceText)
  // AQU-1694: the same participants on the target, through the word bridges.
  useCellTargetTints(targetReadContentRef, !isEditorActive, cell.id, cell.group, cell.type, shownSourceText, visibleTranslated ?? "")
  const cellContext = useCellContext(cell.group, cell.type)
  const castHoldsSlot =
    ownCastName(cell) !== null ||
    Boolean(findVoice(project.ttsSettings, assignedCastVoiceId(project.ttsSettings, cell)))
  const showVoiceChip = Boolean(cellVoices?.chip) && !castHoldsSlot
  const showCellLabel = cellLabelsEnabled && Boolean(labelText) && !showVoiceChip

  // The cell number tints by worst severity. Hover names every active check
  // and why it fired (AQU-757); the Issues tab is where you waive one.
  // (Replaced the old severity stripe / warning triangle / dot; the cast label
  // moved to the target column header lane so it isn't squished into this
  // 44px gutter.)
  const hasAnyIssue = infractionCount > 0 || cellNeedsAttention
  const issueLines = useMemo(
    () => summarizeCellIssues(cellInfractions, ruleMap, t),
    [cellInfractions, ruleMap, t],
  )
  const ribbonIssueLines = useMemo(
    () => (fastIsoIssues && fastIsoIssues.length > 0 ? [...issueLines, ...fastIsoIssues] : issueLines),
    [issueLines, fastIsoIssues],
  )
  const issueHint = issueLines.length === 0 && cellNeedsAttention
    ? t("editor.issues.notYetValidated")
    : undefined
  const issueSummary = issueLines.length > 0
    ? issueLines.map(formatCellIssueLine).join(". ")
    : issueHint
  // AQU-2278: the same function a line's name reads its number from.
  const numberLabel = lineNumberLabel(cell, { contentNumber, versePart, scriptureNumbering, rowIndex }, lineNumbersEnabled)
  // ── Character gutter (2026-08-07, stacked media lens only) ──────────────
  // A media-gutter row "speaks" unless it's STRUCTURE (paratext/heading) —
  // the same set whose number pill is suppressed, so the two left-edge
  // columns read consistently. The voice resolves through the LIVE tts
  // settings (castAssignments → per-cell pin → default); "explicit" is gated
  // through findVoice so an assignment pointing at a DELETED voice truthfully
  // renders as the faded fallback rather than solid-but-narrator.
  //
  // AQU-646 round 8: the rule used to ALSO require source text, which is what
  // the comment above has always claimed the number pill does — and it does
  // not. Two rows lost their circle to that: a line someone just added into a
  // silence, which has no text yet by definition, and a transcribed media cell
  // whose stored `value` is the import filename. (Reaching for `??` there
  // never helped either: cell.original is decodeHtmlEntities(value ?? ""), so
  // it is always a string and never nullish, and cell.transcription was never
  // consulted.) The 40px gutter column is reserved unconditionally, so a
  // missing circle read as a missing CONTROL rather than a missing column.
  // AQU-2408: who may type the cell's label. The project's tier (maintainer
  // unless opened to project leads) is enforced here, where the field is opened,
  // exactly as the cell-editing tier is; the server's static floor (project
  // lead) sits underneath. docs/decisions/0007-cell-labels-are-metadata-never-cast.md.
  const mayEditCellLabel =
    Boolean(onSaveCellLabel) &&
    canEditCellLabel({ roleLevel: project.syncRole?.level ?? null, settings: project })
  // The label is typed where it is read: the source corner's label slot turns
  // into a field (CellLabelField) while this is true. Opened by the Label
  // button in the rail's `⋯`, or by a click on the label itself; the field
  // closes itself on Enter, blur or Escape. It opens whatever "Show cell
  // labels" says, and whatever else holds the slot — the button was pressed.
  const [labelEditing, setLabelEditing] = useState(false)
  const closeLabelEditing = useCallback(() => setLabelEditing(false), [setLabelEditing])
  // The corner shows a ladder (voice, cast name, label). Only when what it
  // shows IS this cell's own label does a click on it open the field.
  const cornerLabelIsOwn = showCellLabel && labelText === ownLabel
  const speaksInGutter = castGutter && !isStructuralCell(cell.type)
  const gutterVoice = speaksInGutter
    ? resolveCastVoice(ttsSettings, cell, cell.ttsSettings?.voiceId)
    : null
  const assignmentResolves = Boolean(
    findVoice(ttsSettings, assignedCastVoiceId(ttsSettings, cell) ?? cell.ttsSettings?.voiceId),
  )
  const gutterExplicit = speaksInGutter && assignmentResolves
  const gutterCastName =
    cell.metadata && typeof cell.metadata.cast_name === "string" ? (cell.metadata.cast_name as string) : null
  const gutterVoices = useMemo(() => getVoiceLibrary(ttsSettings), [ttsSettings])
  // AQU-2212: a line nobody cast whose take is a person's recording names that
  // recording ("Your recording"), not the default voice (lib/audio/line-voice).
  const gutterTakeLabelRef = gutterExplicit ? null : lineTakeLabel(cell, username)
  const gutterTakeLabel = gutterTakeLabelRef
    ? gutterTakeLabelRef.key === "editor.voice.recordedBy"
      ? t("editor.voice.recordedBy", { name: gutterTakeLabelRef.name })
      : t(gutterTakeLabelRef.key)
    : undefined
  const gutterLanguageBadge = showVoiceLanguageBadge(projectTargetLaneLanguages(project))

  const lineAria = t("editor.row.lineAria", { number: numberLabel ?? "" })
  const numberPill = numberLabel === null ? null : (
    // Box the digit to the source's first line (fontSize × line-height 1.6,
    // both set on the source well below) and center it, so the number keeps
    // riding that line as the reader changes font size. A fixed height only
    // happens to line up at one size. The note is only there when the tint
    // means something — a clean line stays a plain number. It opens on a
    // click of the number, never a hover (AQU-2260).
    <NoteOnClick
      note={issueLines.length > 0 ? <CellIssueLines lines={issueLines} /> : issueHint}
      side="right"
    >
      <span
        className="flex items-center justify-center leading-none"
        style={{ height: `calc(${sourceFontSize}px * 1.6)` }}
        aria-label={issueSummary ? `${lineAria}. ${issueSummary}` : lineAria}
        role={issueSummary ? "img" : undefined}
        data-testid={issueSummary ? "cell-issue-flag" : undefined}
      >
        <CellNumberPill
          number={numberLabel}
          plain
          tint={hasMajorInfraction ? "major" : hasAnyIssue ? "issue" : "none"}
        />
      </span>
    </NoteOnClick>
  )

  // ── Hover / focus state for the floating action rail ─────────────────────
  // Browser focus is exclusive, as is the pointer's hovered row. Deriving
  // visibility only from those two sources guarantees one rail normally and
  // at most two while a focused editor remains active and another row is
  // hovered. Do not add a per-row sticky selection latch here: visited rows
  // would accumulate visible rails.
  const [isHovering, setIsHovering] = useState(false)
  // AQU-669: focus-within is no longer per-row local state (which went stale
  // when a focus-out failed to fire and left the rail pinned forever). It's the
  // single exclusive owner threaded from the table: this row has focus iff it
  // is the `focusedRailCellId`. Focusing another cell overwrites that id and
  // deterministically un-pins this one.
  const hasFocusWithin = isRowFocused
  // AQU-354: does a rail control specifically hold focus? Used to pin the rail
  // open (an in-progress interaction must never be idle-collapsed).
  const [railHasFocus, setRailHasFocus] = useState(false)
  // AQU-200 / AQU-2874: which of the rail's popups is open — its `⋯` overflow
  // or its formatting menu. Lifted here (rather than owned by CellActionRail)
  // because the rail's pin has to know: both popups portal OUT of the rail, so
  // onFocusCapture never sees the focus that moved into them. ONE piece of
  // state for both, because at most one can be open (the row re-renders on
  // every change here — decision 0013 — and opening one popup with another
  // already open closes it, which is what a user expects anyway).
  const [railPopup, setRailPopup] = useState<"overflow" | "formatting" | null>(null)
  const railOverflowOpen = railPopup === "overflow"
  const railFormattingOpen = railPopup === "formatting"
  const setRailOverflowOpen = (open: boolean) => setRailPopup(open ? "overflow" : null)
  const setRailFormattingOpen = (open: boolean) => setRailPopup(open ? "formatting" : null)

  // ── Expansion state ───────────────────────────────────────────────────────
  // AQU-2654: `getAlignmentModel` and `getStatisticalBt` are identity-stable
  // (a new corpus no longer re-renders every row), so the two memos that read
  // them list this version instead. It is live only while this row's
  // Back-translation tab is open — the only time either getter is called —
  // and a constant 0 with no subscription otherwise.
  const btGettersVersion = useChangeSignalVersion(
    btGettersSignal,
    detailPanelOpen && expansionTab === "backtranslation",
  )
  const alignmentModelForExpansion = useMemo(() => {
    if (!btAlignmentOpen || !detailPanelOpen || expansionTab !== "backtranslation") return null
    if (!cell.original.trim() || !visibleTranslated.trim()) return null
    return readAtVersion(btGettersVersion, () => getAlignmentModel?.() ?? null)
  }, [btAlignmentOpen, cell.original, visibleTranslated, detailPanelOpen, expansionTab, getAlignmentModel, btGettersVersion])

  // AQU-462: original-language morphology for the Macula Hebrew/Greek source
  // behind this row. Gated on the same open-alignment condition as the model
  // above — a Macula book holds tens of thousands of morph rows, so this is a
  // read for the row a translator is looking at, never for the file. Files with
  // no morphology answer with an empty list and the strip stays hidden.
  const { words: originalWords } = useCellMorph({
    enabled: btAlignmentOpen && detailPanelOpen && expansionTab === "backtranslation",
    projectId: project.id,
    fileId: cell.fileId ?? null,
    cellId: cell.id,
    getTokenForFile: getTokenForFile ?? NO_TOKEN,
  })

  // Edit history is reached via the single History control on the cell action
  // rail (opens the full HistoryDrawer). The audit trail lives in the
  // sync-worker, not the cell projection, so the drawer fetches the Postgres
  // event log on demand — the row itself no longer renders a duplicate inline list.

  // ── Compute attention signals for chevron + tab dots ──────────────────────
  const isBtStale = Boolean(
    // Whitespace aside (AQU-2736), the same rule as the tab's own note.
    cell.backtranslation && !sameTargetText(cell.backtranslationForText ?? "", visibleTranslated),
  )
  const openBacktranslationDetails = useCallback(() => {
    setExpansionTab("backtranslation")
    setExpanded(true)
  }, [])
  // AQU-2733: the same verdict the take's own label reads (accents and
  // apostrophes aside, and silent once a person approved the take), so the
  // row's dot, the tab's dot and the label can never disagree. A split take
  // is checked whole, every piece, as its label checks it.
  const transcriptNeedsAttention = useMemo(() => {
    if (!hasAudio) return false
    const take = selectedTakeCheck(cell)
    return verdictNeedsAttention(
      transcriptVerdict({ timings: take.timings, cellText: visibleTranslated ?? "", approved: take.approved }),
    )
  }, [hasAudio, cell, visibleTranslated])
  const chevronAttentionDot: "red" | "amber" | "emerald" | "primary" | null =
    cellInfractions.length > 0
      ? hasMajorInfraction
        ? "red"
        : "amber"
      : isBtStale
        ? "amber"
        : transcriptNeedsAttention
          ? "amber"
          : null

  // AQU-200 put a dot here for the two rail buttons it hid that carried an
  // at-a-glance signal of their own — open comments (primary) and an existing
  // take (emerald on Play) — so that collapsing them would not make the row
  // read as "nothing here".
  //
  // AQU-2401: Play is visible again, in the gutter, so the emerald dot has
  // nothing left to stand for — "this line has audio" is now said by the
  // button itself being live rather than faded, a few pixels from the check
  // that counts it. The dot is the open-comments signal only.
  const railOverflowAttentionDot: "primary" | null =
    openCommentCount > 0 ? "primary" : null

  // First-open auto-tab: prefer the most-attention-worthy tab — and in Media,
  // or in a language that delivers Audio, Recording (Sam, 2026-09-29;
  // AQU-1758). Only applied when the panel was closed and is being opened —
  // once open, the user's choice (or programmatic switches via inline rule
  // clicks) wins. `castGutter` is the table under the timeline: Media.
  const previousExpandedRef = useRef(false)
  useEffect(() => {
    if (detailPanelOpen && !previousExpandedRef.current) {
      setExpansionTab(initialExpansionTab({
        hasIssues: cellInfractions.length > 0,
        transcriptNeedsAttention,
        audioLanguage: audioOnlyLane,
        media: castGutter,
      }))
    }
    previousExpandedRef.current = detailPanelOpen
  }, [detailPanelOpen, cellInfractions.length, transcriptNeedsAttention, audioOnlyLane, castGutter])

  useEffect(() => {
    if (expansionTab === "footnotes" && !showFootnotesInExpansion) {
      setExpansionTab("backtranslation")
    }
  }, [expansionTab, showFootnotesInExpansion])

  useEffect(() => {
    if (!detailPanelOpen || expansionTab !== "backtranslation") setBtAlignmentOpen(false)
  }, [detailPanelOpen, expansionTab])

  // AQU-354: reveal the rail on the ephemeral triggers, but idle-collapse it
  // after a short pause so it stops covering the "changed elsewhere while you
  // were editing" conflict banner (whose Discard button sits under the rail).
  // Pins (expansion open, a rail control focused, a rail popover open) keep the
  // rail visible so an in-progress interaction is never yanked away.
  const railRevealTriggered = isHovering || hasFocusWithin
  // AQU-621: a focused target cell also pins the rail, so clicking into a cell
  // never leaves the user staring at a blank rail — the sparkle/generate
  // affordance stays visible without hovering (a translated cell keeps its
  // separate validation control beside the target). The lone exception is
  // AQU-354's conflict banner: while a remote change is pending we must NOT pin
  // on focus, or the rail would re-cover the banner's Discard button. See
  // computeRailPinned for the reconciliation.
  const railPinned = computeRailPinned({
    expanded,
    railHasFocus,
    showMicDeniedHelp,
    showGenerateConfirm,
    overflowOpen: railOverflowOpen,
    formattingOpen: railFormattingOpen,
    hasFocusWithin,
    remoteChangedWhileFocused,
  })
  const { revealed: railRevealed, registerActivity: registerRailActivity } = useRailIdleHide({
    revealTriggered: railRevealTriggered,
    pinned: railPinned,
  })

  // ── BT tab: statistical gloss is computed while the tab is open so the
  // live "as you translate" check and AI-vs-pairs disagreement can render
  // without waiting on a collapsed expander.
  const glossReading = useMemo((): GlossQuery => {
    if (!detailPanelOpen || expansionTab !== "backtranslation" || !visibleTranslated.trim()) {
      return EMPTY_GLOSS_READING
    }
    return readAtVersion(btGettersVersion, () => getStatisticalBt?.(visibleTranslated, cell.id) ?? EMPTY_GLOSS_READING)
  }, [detailPanelOpen, expansionTab, visibleTranslated, getStatisticalBt, cell.id, btGettersVersion])

  // Stable rail handlers
  const handleRowMouseEnter = () => {
    // 2026-08-08: under the playback-follow hover lock this "enter" is the
    // browser re-firing hover as content slides beneath a parked cursor —
    // summoning the rail from it made the rail drift row-to-row.
    if (rowRef.current?.closest("[data-follow-hover-lock]")) return
    setIsHovering(true)
    // AQU-354: a fresh hover re-summons the rail if it had idle-collapsed.
    registerRailActivity()
  }
  const handleRowMouseMove = () => {
    // After an in-place hover-lock lift the browser never re-fires mouseenter
    // (the cursor hasn't crossed a row boundary) — the first REAL movement
    // inside the row re-summons the rail instead.
    if (isHovering) return
    if (rowRef.current?.closest("[data-follow-hover-lock]")) return
    setIsHovering(true)
    registerRailActivity()
  }
  const handleRowMouseLeave = () => {
    // Clear immediately. A grace timer lets the previous hovered row overlap
    // the next one, producing three rails when an editor is also focused.
    setIsHovering(false)
  }
  const handleRowFocusCapture = () => {
    // AQU-669: claim the exclusive focus pin for this cell. Because the table
    // holds a single owner, this simultaneously releases whichever row was
    // pinned before — no reliance on the previous row's focus-out.
    onRowFocusPin(cell.id)
    // AQU-354: focusing anything in the row re-summons an idle-collapsed rail.
    registerRailActivity()
  }
  const handleRowBlurCapture = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null
    // AQU-913: dismiss this cell's inline AI errors (draft + back-translation)
    // once focus has really left the cell. Evaluated BEFORE the containment
    // early-return below because it uses a wider notion of "still in the cell":
    // the error's info popover is portaled out of the row, so reading it must
    // not count as leaving, while the focus-pin release deliberately still
    // fires for that case (AQU-669).
    if (shouldDismissCellErrorsOnBlur(rowRef.current, next)) onClearCellErrors?.(cell.id)
    if (next && rowRef.current?.contains(next)) return
    // AQU-669: focus left the row entirely — relinquish the pin (only if this
    // row still holds it; a newer focus may already own it).
    onRowFocusRelease(cell.id)
    // FRO-248: clear source-text selection when focus leaves this row so the
    // "Add to terminology" toolbar never floats over a different row's content.
    captureSelection(null)
    setSourceSelection(null)
  }
  const handleRowClick = (e: React.MouseEvent) => {
    // Cmd/Ctrl-click → toggle multi-select. Wins even over text editors and
    // buttons so the user can grab cells without aiming at a tiny gutter.
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault()
      e.stopPropagation()
      toggleSelected(cell.id)
      return
    }
    if (isInteractiveTarget(e.target)) return
    // 2026-08-07 (wire b): with the timeline stacked above, a plain row click
    // also points the timeline at this cell (select chip, center, cue paused).
    // The workspace no-ops this outside the stacked media lens.
    onMediaRowActivate?.(cell.id)
    // Plain click clears any active multi-selection so the next interaction
    // doesn't surprise the user with a stale bulk action target.
    clearSelection()
    // The row is focusable (`tabIndex={0}`), so mouse/touch activation is
    // represented by the same exclusive focus state as keyboard activation.
    registerRailActivity()
  }

  /**
   * Cmd/Ctrl-mousedown also has to be intercepted *before* the click — content-
   * editable surfaces (TipTap/ProseMirror) handle mousedown to place the
   * caret, and `preventDefault` on the later click event can't undo that. We
   * stop the gesture at mousedown when a modifier is held; the click handler
   * still fires and toggles the selection.
   */
  const handleRowMouseDownCapture = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  /**
   * AQU-2021: double-click the row → open this cell's detail view as a pop-up
   * modal. Before this, the only way in was the small chevron on the hover
   * rail, which testers did not find.
   *
   * `isInteractiveTarget` is the whole guard against breaking text selection:
   * it matches `[contenteditable=true]`, so a double-click inside the open
   * TipTap editor still selects a word and never opens the modal. It also
   * spares buttons, links and inputs, whose own double-click means something
   * else. Cmd/Ctrl-double-click belongs to multi-select (see handleRowClick).
   */
  const handleRowDoubleClick = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey) return
    if (isInteractiveTarget(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    onOpenCellDetail(cell.id)
  }

  // Inline rule click → open the standard bottom-right violation toast. Keep
  // the row collapsed and clear the transient hover preview so one gesture
  // produces one violation surface.
  const openInlineRule = useCallback((ruleId: string, _anchor: HTMLElement, matchHash?: string) => {
    setHoveredRule(null)
    // AQU-1740: carry the clicked finding so the card's waive accepts that
    // match, not every match of the rule in this cell.
    openRuleCard(cell.id, ruleId, matchHash)
  }, [cell.id])

  // Same card, opened from the cell's Issues tab instead of an inline blot.
  const handleOpenRuleCard = useCallback(
    (ruleId: string) => openRuleCard(cell.id, ruleId),
    [cell.id],
  )

  // AQU-664: hover ("wave over") a blot → snapshot its rect and preview the
  // rule explanation; mouse-out clears it. Snapshotting mirrors openInlineRule
  // (the blot node can detach on re-render before the popover positions).
  const handleRuleHover = useCallback((ruleId: string | null, anchor: HTMLElement | null) => {
    if (!ruleId || !anchor) {
      setHoveredRule(null)
      return
    }
    const rect = anchor.getBoundingClientRect()
    setHoveredRule({ ruleId, anchor: { getBoundingClientRect: () => rect } })
  }, [])

  const isMultiSelected = useIsSelected(cell.id)
  // AQU-646 stage 4c: THE BADGE WATCHES BOTH CELLS THIS ROW CAN FILE UNDER.
  //
  // It used to watch only the row's own id, so on a file with an audio-cue
  // sibling the rail's voice button — moved to `audioHome` by stage 3f, because
  // that is where the audio belongs — wrote its failures to `synth:<cue>` while
  // the badge listened on `synth:<subtitle>` and the two never met.
  //
  // MOVING IT TO `audioHome` ALONE WOULD HAVE TRADED ONE BLIND SPOT FOR THREE.
  // Stage 3f moved the rail button and nothing else, so other producers still
  // file under the ROW's cell: dropping a voice from the dock onto the row,
  // and "Voice together" (and, until AQU-1758, the Audio view's voice card).
  // Neither has an error surface of its own, so this badge is the whole of
  // their failure reporting, and pointing it at the cue would have silenced
  // them.
  //
  // Watching both is the honest question anyway: "did anything about THIS
  // ROW's voice fail". Where those producers should be writing is a separate
  // question from whether the row can see them, and answering it means moving
  // where audio LANDS, not just where a status goes.
  const ownSynthStatus = useTtsStatus(ttsStatusKey(cell.id))
  const homeSynthStatus = useTtsStatus(
    audioHome && audioHome.id !== cell.id ? ttsStatusKey(audioHome.id) : undefined,
  )
  // A RUN IN FLIGHT OUTRANKS AN ERROR, the same precedence the recorder's
  // button uses: with a stale failure on one key and a fresh attempt on the
  // other, showing the failure would announce the outcome of something still
  // running.
  const synthStatus =
    ownSynthStatus.kind === "loading" || ownSynthStatus.kind === "synthesizing"
      ? ownSynthStatus
      : homeSynthStatus.kind === "loading" || homeSynthStatus.kind === "synthesizing"
        ? homeSynthStatus
        : ownSynthStatus.kind === "error"
          ? ownSynthStatus
          : homeSynthStatus
  const isSynthBusy = synthStatus.kind === "loading" || synthStatus.kind === "synthesizing"
  const isSynthError = synthStatus.kind === "error"

  // AQU-1619: this line's ASR outcome, on the clip the batch runner and the
  // Recording tab both file it under (`cell.selectedAudioId`) — so the row reads
  // exactly the status those runs write, with no second store to keep in step.
  const rowAudioId = cell.selectedAudioId
  const transcribeStatus = useTranscribeStatus(rowAudioId)
  const isTranscribeError = transcribeStatus.kind === "error"
  // Retry runs the same sequence the Recording tab's Transcribe button runs
  // (`transcribe-take.ts`): ASR language by provenance, then the flush that
  // lands the timings. Without a clip there is nothing to re-run.
  const handleRetryTranscribe = useCallback(() => {
    if (!rowAudioId) return
    // AQU-2733: as Transcribe again does — a transcript a person corrected by
    // hand is theirs, so replacing it asks first.
    if (
      !mayRetranscribeTake(
        cell.attachments?.[rowAudioId],
        cell.audioTimings?.[rowAudioId],
        loadTranscriptCorrections(project.id),
        () => window.confirm(t("workspace.transcriptPreview.confirmReplaceEdited")),
      )
    ) return
    void transcribeTake({
      project,
      owner: cell,
      selectedAudioId: rowAudioId,
      slot: cell.attachments?.[rowAudioId]?.slot,
      session: rowSession,
      ...(activeLane ? { targetLang: activeLane } : {}),
      ...(onCellCommitted ? { onCommitted: onCellCommitted } : {}),
    })
  }, [rowAudioId, project, cell, rowSession, activeLane, onCellCommitted, t])

  // Human references help people and DOM agents identify a cell.
  const namedRef = namedCellRef(cell)
  const parallelFileNameFor = useCallback(
    (fileId: string) => exampleOriginFor?.(fileId)?.fileName,
    [exampleOriginFor],
  )
  const cellRef = namedRef || t("editor.row.rowFallbackRef", { index: rowIndex + 1 })
  // The verses this row stands for, for the Bible columns (none on headings).
  const bibleRow: RowScripture | null = rowScripture(cell, versePart)
  // Media redesign slice 2 (P2.3): an Audio language has no text to validate.
  const validationControl = audioOnlyLane ? null : (
    <RowTargetValidationControl
      cellRef={cellRef}
      hasContent={hasContent}
      validationStatus={cell.validationStatus}
      activeValidators={cell.activeValidators}
      validatorDecidedTs={cell.validatorDecidedTs}
      validationHistory={cell.validationHistory}
      currentUsername={username}
      validationRequirement={readValidationCount(project)}
      canValidate={canValidate}
      canValidateThisCell={canValidateThisCell}
      blockedReason={textBlock}
      validationRoleFloor={project.validationRoleFloor}
      onValidationChange={emitValidationChange}
    />
  )
  // The line's takes — its own, and in a dubbing file those of the heard
  // lines performing it, each named by what it says (Sam, 2026-09-30: the
  // check read only the row, so every subtitle line said "No audio to
  // validate" and a vote on its heard line never showed here).
  const audioValidationLine = lineValidationTakes(
    cell,
    linkedTakes,
    project,
    { roleLevel: project.syncRole?.level ?? null, username },
    audioBlockedReason(t, project),
    (cue) => cue.original?.trim()
      ? `“${cue.original.trim()}”`
      : t("editor.audio.heardLineAt", {
          range: `${fmtClock(cue.startTime ?? 0, true)}–${fmtClock(cue.endTime ?? cue.startTime ?? 0, true)}`,
        }),
    // Named by THIS row's file's tracks, a heard line's takes too: they live
    // in the cue sibling, but the tracks are the timeline's.
    (_owner, slot) =>
      takeTrackName({ files: project.files, fileId: cell.fileId, slot }) ?? t("editor.recordingTab.addedTrack"),
    (label) => takeDisplayName(label, t),
  )
  // AQU-490: the audio twin of emitValidationChange above. The vote itself is
  // shared across languages. AQU-1462 stamps the lane the member is in so an
  // archived lane can refuse it; the default lane omits the tag.
  const emitAudioValidationChange = async (audioId: string, validated: boolean) => {
    const kind = validated ? "cell.audio.validate" : "cell.audio.unvalidate"
    if (!canPerform(kind, project.syncRole?.level ?? null)) {
      console.warn("[audio-validate] aborting: role too low for", kind)
      return false
    }
    if (!isInMemberScope(myScopes, cell.fileId, activeLane)) {
      console.warn("[audio-validate] aborting: cell out of the caller's assigned scope")
      return false
    }
    // The cell the take lives on: this row's own, or the heard line that
    // performs it (dubbing). The scope asked above stays THIS row's — an
    // assignment is to the subtitle file, never to its hidden cue sibling.
    const owner = audioValidationLine.ownerOf.get(audioId) ?? { fileId: cell.fileId, cellId: cell.id }
    // Recorded as the vote starts (AQU-1767 slow-network pass): an Undo
    // pressed while it saves undoes this vote, not the step before it. The
    // step waits for the vote to land, and is dropped if it fails.
    let settle: (ok: boolean) => void = () => {}
    // AQU-2733: Undo puts your automatic vote back as it was, automatic.
    const wasAuto = myTakeVote(audioValidationLine.takes.find((take) => take.audioId === audioId), username) === "auto"
    recordStep(
      {
        kind: "vote.audio",
        data: { cellId: owner.cellId, audioId, voted: validated, ...(wasAuto ? { before: "auto" as const } : {}) },
        labelKey: validated ? "editor.history.stepValidateAudio" : "editor.history.stepUnvalidateAudio",
        fileId: cell.fileId,
      },
      undefined,
      { pending: new Promise<boolean>((resolve) => { settle = resolve }) },
    )
    const attempted = await attemptAsync(async () => {
      const emit = validated ? emitCellAudioValidate : emitCellAudioUnvalidate
      await emit({
        projectId: project.id,
        fileId: owner.fileId,
        cellId: owner.cellId,
        audioId,
        ...(activeLane ? { targetLang: activeLane } : {}),
        author: username,
        surface: "cell", // AQU-1572
      })
      // AQU-490: this handler used to emit and return, and looked fine — the
      // control paints an optimistic vote and the underlying read never moved
      // to contradict it. The picture was right for the wrong reason and only
      // until the row recycled. Now the vote is flushed and every reader of
      // this file refetches, including a timeline open beside the text view.
      await commitAudioValidation([owner.fileId])
      settle(true)
      return true
    })
    if (attempted.ok) return attempted.value
    {
      const error = attempted.error
      console.error("[audio-validate] emit failed", error)
      settle(false)
      return false
    }
  }

  // AQU-490: no switch and no project setting. Audio validation sits in this
  // gutter beside text validation wherever a line has a recording — Sam's
  // ruling of 2026-09-21, replacing the opt-in switch he had asked for a day
  // earlier. The control decides for itself: a line with no recording draws a
  // faded mic. AQU-1495 (Sam, 2026-10-01): the column itself is drawn only on
  // a file with audio, so removing the last recording takes it away, and a
  // text-only file never shows one.
  const audioValidationControl = audioColumn === "off" ? null : (
    <AudioValidationControl
      cellRef={cellRef}
      takes={audioValidationLine.takes}
      checking={audioColumn === "checking"}
      currentUsername={username}
      validationRequirement={readValidationCountAudio(project)}
      // Scope-narrowed, like the text control beside it. The project-wide
      // answer alone left the mic live on a cell outside the reader's
      // assignment: the tooltip invited a click, and the handler then refused
      // it with a console warning and no explanation (adversarial review,
      // 2026-09-22).
      canValidate={canValidate && isInMemberScope(myScopes, cell.fileId, activeLane)}
      onValidationChange={emitAudioValidationChange}
    />
  )

  // AQU-2401: Play sits in the gutter beside that check, not behind the `⋯`.
  // Same gate as the check — wherever the audio column is drawn, and nowhere
  // else — and the same controller the rail button used, so the clip, its
  // window and the loading state are unchanged. Not gated on `editable`:
  // listening is not editing.
  const audioPlayControl = audioColumn === "off" ? null : (
    <CellAudioPlayControl
      cellRef={cellRef}
      checking={audioColumn === "checking"}
      hasTake={hasAudio}
      playing={railPlaying}
      loading={audioController.state === "loading"}
      onToggle={() => {
        if (audioController.isPlaying) audioController.pause()
        else void audioController.play()
      }}
    />
  )

  const cellStateLabel =
    cell.status === "validated" ? t("editor.state.validated") :
    cell.status === "empty" ? t("editor.state.empty") :
    cell.activeValidators.includes(username) ? t("editor.state.selfValidated") :
    t("editor.state.unvalidated")
  const sourceExcerpt = cell.original.replace(/\s+/g, " ").trim().slice(0, 120)
  const editorAriaLabel = sourceExcerpt
    ? t("editor.row.translationAria", { ref: cellRef, source: sourceExcerpt, state: cellStateLabel })
    : t("editor.row.editorAria", { ref: cellRef, state: cellStateLabel })

  // AQU-1163: why this cell won't take your text. A peer holding the focus
  // lease makes the target read-only, and until now that was silent — clicking
  // did nothing and nothing said why. Appended to the read surface's accessible
  // name, and opened as a note when the cell is clicked (below), so both a
  // screen-reader user and a mouse user get the reason from the cell itself.
  const targetLockedReason = lockHolderLabel
    ? t("editor.row.lockedBy", { name: lockHolderLabel })
    : null
  // AQU-2260 third pass: the click that would open the editor on a cell
  // someone else is editing now says why it did not, in a note anchored to the
  // cell. It used to be a hover title. The note is keyed to the holder, so it
  // closes by itself when they leave and does not reopen for the next one.
  const lockSurfaceRef = useRef<HTMLDivElement | null>(null)
  const [lockNoteFor, setLockNoteFor] = useState<string | null>(null)
  const lockNoteOpen = lockHolderLabel !== null && lockNoteFor === lockHolderLabel
  const toggleLockNote = () => setLockNoteFor((current) => (current === lockHolderLabel ? null : lockHolderLabel))

  // FRO-297: Grid-row keydown handler. Fires when the row wrapper div has
  // focus (not TipTap). Arrow keys / j / k navigate between rows; Enter
  // moves focus into the cell's TipTap editor (entering edit mode).
  const handleGridRowKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    // Only act when the grid row wrapper itself is focused, not a child element
    // (child interactive elements handle their own keyboard events).
    if (e.target !== e.currentTarget) return
    // AQU-746: while the editor is mounting/focusing after an activation, capture
    // printable keystrokes here (the row wrapper holds focus in that window) and
    // buffer them for replay. Without this the character is dropped: it fires
    // before any editor exists to receive it. Only single printable keys — no
    // modifier chords, no navigation/IME keys — are text; everything else falls
    // through to the normal grid-navigation handling below.
    if (
      awaitingEditorFocusRef.current
      && e.key.length === 1
      && !e.metaKey
      && !e.ctrlKey
      && !e.altKey
    ) {
      e.preventDefault()
      pendingActivationInputRef.current += e.key
      return
    }
    if (e.key === "ArrowDown" || e.key === "j") {
      e.preventDefault()
      onGridRowKeyNav("next")
    } else if (e.key === "ArrowUp" || e.key === "k") {
      e.preventDefault()
      onGridRowKeyNav("prev")
    } else if (e.key === "Enter") {
      e.preventDefault()
      requestTargetEdit()
    }
  }, [onGridRowKeyNav, requestTargetEdit])

  return (
    // Each cell is a flat row in a continuous list — no dividers; rows separate
    // by spacing and hover/selection overlays alone (Linear's quietest list).
    // The expansion panel is indented + bordered so it still reads as the row's
    // child. No card, no shadow.
    <div>
      <div
        ref={rowRef}
        // FRO-297: tabIndex={0} makes the row wrapper a focus stop for
        // grid-level keyboard navigation (ArrowUp/Down, j/k, Enter).
        // focus-visible:outline shows a subtle ring when navigating by
        // keyboard so the focused row is clear to sighted keyboard users.
        data-grid-row
        data-cell-expanded={expanded ? "true" : undefined}
        // AQU-590: exposes AI-translation-in-progress on the row itself so the
        // signal is testable and not only carried by a transient CSS ring.
        data-ai-translating={isLoading ? "true" : undefined}
        // AQU-646 round 5: the row the TRANSPORT is on — the queue's cell, or
        // the line the linked picture is playing over. Exposed for the same
        // reason as the line above: the ring it draws is the same gold as
        // multi-select's, so a class check cannot tell the two apart.
        data-queue-row={isQueueRow ? "true" : undefined}
        // AQU-1259: the reviewer-scanning accent is on this row. Exposed as an
        // attribute for the same reason as the two above — the accent is one
        // more blue mark on a row that can already carry AQU-599's blue ring,
        // so a class check could not tell the opt-in view from the always-on
        // indicator.
        data-unresolved-comments={
          highlightUnresolvedComments && openCommentCount > 0 ? "true" : undefined
        }
        // AQU-1422: a parked row only ever REACHES the table when its source
        // editor has "Show hidden cells" on — the display list drops it for
        // everyone else — so this attribute doubles as the assertion that the
        // reveal worked, and a class check could not (dimming is opacity).
        data-cell-hidden={cellHidden ? "true" : undefined}
        tabIndex={0}
        aria-label={t("editor.row.cellAria", { ref: cellRef })}
        className={cn(
          // Flat row in a continuous list: tinted by hover/selection overlays,
          // not shadows. Depth is gone by design — the Linear model reserves
          // elevation for floating layers.
          "group relative grid gap-x-2 gap-y-1.5 ps-2.5 pe-2 py-2 md:gap-y-2 md:pe-4",
          // The mic-permission help is anchored in the action rail. While it
          // is open, this row must become its own higher stacking layer and
          // allow the popover to escape the row; otherwise neighbouring rows
          // and the sticky table header paint above it.
          showMicDeniedHelp ? "z-30 overflow-visible" : "overflow-hidden",
          hasInlineFootnotes && "gap-y-1 py-1.5",
          // Keyboard-focus ring for the grid row (only when focused directly,
          // not via a child element — :focus-visible + :not(:focus-within:not(:focus))).
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset",
          // Hover/active well via a subtle background overlay. The :not()
          // stands the shade down under the playback-follow hover lock —
          // synthetic hover from content sliding under a parked cursor.
          "[&:hover:not([data-follow-hover-lock]_*)]:bg-muted/50",
          expanded && "bg-muted/50",
          audioController.isPlaying && "bg-muted/40",
          // Multi-select: tinted fill + a subtle gold inset ring.
          isMultiSelected && "bg-primary/5 ring-1 ring-primary/40 ring-inset",
          // Open-comments accent — a soft inset ring.
          openCommentCount > 0 && "ring-1 ring-blue-400/50 ring-inset",
          // AQU-1259: the opt-in scanning accent — a solid bar down the row's
          // leading edge. A pseudo-element rather than another ring or a tint:
          // a row can already be multi-selected, the media cursor, the queue
          // row or mid-synth, and every one of those states owns the ring and
          // the background. Adding a fifth competitor there would make the
          // comment accent the one that loses on exactly the rows a reviewer is
          // working. `start-0` keeps it on the reading edge in RTL.
          highlightUnresolvedComments && openCommentCount > 0 &&
            "before:absolute before:inset-y-0 before:start-0 before:w-[3px] before:bg-blue-500 before:content-['']",
          // Timeline cursor (media lens): sky ring, same language as the
          // selected chip's ring.
          isMediaCursorRow && "bg-sky-500/5 ring-1 ring-sky-500/40 ring-inset",
          // Wire c: the row the queue is sounding — gold, like the active cue.
          isQueueRow && "bg-primary/5 ring-1 ring-primary/40 ring-inset",
          // Pulsing while a voice is being generated for this cell. Gives the
          // user a clear "something is happening" signal — drop, translate,
          // and bulk synth all flow through this status key.
          isSynthBusy && "bg-primary/5 ring-2 ring-primary/50 ring-inset animate-pulse",
          isSynthError && "bg-destructive/5 ring-2 ring-destructive/50 ring-inset",
          // AQU-590: same "cell is working" treatment while an AI translation
          // is in progress on this cell. Previously the only in-progress signal
          // was the Queued→Synced outbox chip in the status bar (easy to miss),
          // plus a target-column overlay that is suppressed once the cell
          // already has text (the sparkle regenerate/replace case). A colored,
          // pulsing inset ring anchored to the exact row makes progress evident
          // regardless of existing text or whether the action rail is hovered.
          isLoading && "bg-primary/5 ring-2 ring-primary/50 ring-inset animate-pulse",
          // AQU-1422: a revealed parked row reads as present-but-inactive.
          // Opacity rather than a ring or a tint: every ring above means "this
          // row is being acted on", and hidden is the opposite of that. Kept
          // above the ~0.5 floor where text stops meeting contrast — it still
          // has to be readable to be brought back deliberately.
          cellHidden && "opacity-60",
          gridCols,
        )}
        onMouseEnter={handleRowMouseEnter}
        onMouseMove={handleRowMouseMove}
        onMouseLeave={handleRowMouseLeave}
        onFocusCapture={handleRowFocusCapture}
        onBlurCapture={handleRowBlurCapture}
        onMouseDownCapture={handleRowMouseDownCapture}
        onClick={handleRowClick}
        onDoubleClick={handleRowDoubleClick}
        onKeyDown={handleGridRowKeyDown}
        // AQU-2173: the `⋯` menu now opens without taking the caret off this
        // row's editor, so an Escape meant to dismiss the menu would otherwise
        // reach the editor's own Escape (AQU-297 — commit and exit to the grid)
        // on its way out of the row. While the menu is open, Escape closes the
        // menu and nothing else: the caret and selection stay put, so typing
        // carries on where it left off. A keyboard-opened menu holds focus
        // inside its own popup, which portals out of this row — that Escape
        // never reaches here and base-ui dismisses it as before.
        onKeyDownCapture={(event) => {
          if (event.key !== "Escape") return
          // AQU-2874: the formatting menu opens the same way (caret kept in
          // the editor), so its Escape needs the same shield.
          if (railPopup === null) return
          event.preventDefault()
          event.stopPropagation()
          setRailPopup(null)
        }}
      >
        {/* AQU-1333: caret park for the activation window. Inert and invisible
            the rest of the time — it only becomes editable because the row it
            sits in is made an editing host for those ~300 ms, and it exists so
            text the browser inserts before we can cancel it (an uncancelable
            IME composition) lands here instead of in row content React owns. */}
        <span
          ref={activationCaretHostRef}
          data-activation-caret-host
          aria-hidden="true"
          className="pointer-events-none absolute h-px w-px overflow-hidden opacity-0"
        />
        {/* AQU-1687: this row's own segment of each open quotation's rail,
            in the row's start padding. No cross-row overlay. */}
        {cellVoices && <SpeechRails view={cellVoices} />}
        {healthCalculationsEnabled && (
          <RowHealthRibbon
            point={healthRibbonPoint}
            hasMajorIssue={hasMajorInfraction}
            hasIssue={hasAnyIssue}
            issues={ribbonIssueLines}
            issueHint={issueHint}
            className="top-0 bottom-0 md:hidden"
            testId="health-ribbon-mobile"
          />
        )}
        {/* Combined left gutter — select sits near the left edge (row uses
            ps-2.5); ms-2 opens space before the badge stack, then a tight
            gap to the verse number. Fixed track keeps Source header-aligned. */}
        <div className="row-span-2 flex h-full flex-col items-center self-stretch py-1.5 md:row-span-1 md:flex-row md:items-start">
          {castGutter && (
            <div className="flex w-10 shrink-0 flex-col items-center md:me-2">
              <div className="mb-1 hidden h-4 shrink-0 md:block" aria-hidden />
              {/* 32px circles centered ON THE VERSE NUMBER (Sam 2026-08-07):
                  same spacer + first-line box as the number column, so the
                  circle's midpoint rides the number's midpoint; the circle
                  overflows the line box symmetrically. */}
              <span
                className="flex items-center justify-center"
                style={{ height: `calc(${sourceFontSize}px * 1.6)` }}
              >
                {gutterVoice && (
                  <CastGutterVoice
                    voice={gutterVoice}
                    explicit={gutterExplicit}
                    castName={gutterCastName}
                    // AQU-1279: the circle's hover is the editor source side's
                    // only word on who speaks a line, so it is where an
                    // imported camera angle has to appear.
                    cameraState={cell.cameraState ?? null}
                    editable={editable && Boolean(onAssignCastVoice)}
                    voices={gutterVoices}
                    showLanguageBadge={gutterLanguageBadge}
                    takeLabel={gutterTakeLabel}
                    // AQU-2212: a pick acts on this line once it is accepted.
                    onPick={(voiceId, opts) => {
                      if (onAssignCastVoice?.(cell, voiceId, opts) !== false) onLineVoicePicked?.(cell, voiceId)
                    }}
                    onClear={onClearCastVoice ? (opts) => onClearCastVoice(cell, opts) : undefined}
                    onAddVoice={onAddVoiceForLine ? () => onAddVoiceForLine(cell.id) : undefined}
                    countSpeakerLines={gutterCastName && countCastLines ? () => countCastLines(gutterCastName) : undefined}
                  />
                )}
              </span>
            </div>
          )}
          {/* SWARM-TODO(voice-a5): "Voice together" multi-cell selection gives
              no visual feedback and the action bar never appears. Root cause:
              the drag-selection affordance (onPointerDown) uses setSelection()
              via handleSelectionPointerDown in ProjectWorkspace but the
              SelectionBar's useSelectedIds() doesn't react — likely because
              the pointerdown handler only fires on drag (not click) and a
              single tap does not call toggleSelected. Investigate:
                1. Does a pointer-drag across two cells actually call setSelection?
                2. Does SelectionBar mount when activeFileId is set but the bar
                   doesn't appear because selected.size stays 0?
                3. Consider adding a click handler that calls toggleSelected so
                   single-cell selection gives immediate visual feedback, then
                   the SelectionBar ("X selected" pill) appears for discoverability.
              See: src/components/SelectionBar.tsx, src/lib/audio/selection.ts */}
          <div className="flex w-5 shrink-0 flex-col items-center">
            <div className="mb-1 hidden h-4 shrink-0 md:block" aria-hidden />
            {/* AQU-2260 third pass: no "drag to select" hover hint here. */}
            <button
              type="button"
              role="checkbox"
              aria-checked={isMultiSelected}
              aria-label={isMultiSelected ? t("editor.row.selectedAria") : t("editor.row.selectAria")}
              onPointerDown={onSelectionPointerDown}
              onClick={(e) => e.stopPropagation()}
              className={cn(
                "relative grid h-5 w-5 place-items-center rounded-md border",
                // Touch screens: drawn the same, taps land on a 32px square. Below `md`
                // the gutter stacks the voice circle right above the dot, so there the
                // area grows sideways only and never takes the circle's taps.
                "pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1.5 pointer-coarse:after:inset-y-0 md:pointer-coarse:after:-inset-y-1.5 pointer-coarse:after:content-['']",
                "touch-none cursor-ns-resize transition-[opacity,transform,color,background-color] duration-150 ease-out",
                "focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2",
                isMultiSelected
                  ? "border-transparent bg-primary text-primary-foreground opacity-100"
                  : "border-border bg-card text-muted-foreground/70 opacity-60 hover:text-primary [.group:hover:not([data-follow-hover-lock]_*)_&]:opacity-100",
              )}
            >
              {isMultiSelected ? (
                <Check className="h-3 w-3" strokeWidth={3} />
              ) : (
                <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />
              )}
            </button>
          </div>
          {/* Badges + verse number — ms-2 opens space after the select. */}
          <div className="flex min-w-0 flex-col items-center gap-0.5 md:ms-2 md:flex-1 md:flex-row md:items-start">
            {/* Spacer is a sibling of the badge stack (not inside it) so
                gap-0.5 only spaces stacked badges — a lone badge stays
                level with the select control, which has no flex gap. */}
            <div
              data-testid="gutter-status-badges"
              className="flex w-5 shrink-0 flex-col items-center"
            >
              <div className="mb-1 hidden h-4 shrink-0 md:block" aria-hidden />
              <div className="flex flex-col items-center gap-0.5">
                {/* An edit made offline that lost to someone else's on
                    reconnect: the row now shows their text, so this is
                    the way back to the user's own (desktop only). */}
                {project.id && (
                  <ConflictIndicator
                    projectId={project.id}
                    fileId={cell.fileId}
                    cellId={cell.id}
                    targetLang={activeLane}
                    onOpenHistory={onOpenHistory}
                    className={gutterIconShell}
                  />
                )}
                {(isStaleSource || isUpstreamStaleSource) && hasContent && (
                  <StaleSourceIndicator
                    cellId={cell.id}
                    staleCellIds={isStaleSource ? new Set([cell.id]) : new Set()}
                    upstreamStaleCellIds={isUpstreamStaleSource ? new Set([cell.id]) : new Set()}
                    // AQU-831: same 20px square slot as the synth/comment
                    // badges it stacks with, so the column stays aligned.
                    className={gutterIconShell}
                  />
                )}
                {showFormattingLossWarning && (
                  <NoteOnClick note={t("editor.source.formattingLossTooltip")} side="right">
                    <span
                      role="img"
                      aria-label={t("editor.source.formattingLossTooltip")}
                      data-testid="formatting-loss-warning"
                      className={cn(
                        gutterIconShell,
                        "text-amber-600 dark:text-amber-400",
                      )}
                    >
                      <Bold className="h-3 w-3" />
                    </span>
                  </NoteOnClick>
                )}
                {(isSynthBusy || isSynthError) && (
                  <SynthStatusBadge status={synthStatus} cellId={cell.id} projectId={project.id} onOpenAudioSetup={onOpenAudioSetup} />
                )}
                {/* AQU-1619: a refused transcription, on the row that was
                    refused — not only inside cell details. */}
                {isTranscribeError && rowAudioId && (
                  <TranscribeStatusBadge
                    status={transcribeStatus}
                    audioId={rowAudioId}
                    {...(rowSession ? { onRetry: handleRetryTranscribe } : {})}
                  />
                )}
                {/* AQU-599: persistent "has comment" indicator. Unlike the
                    action-rail comment button (which only appears on
                    hover/focus), this icon stays visible whenever the cell
                    carries an open comment. Clicking opens the comments panel. */}
                {onOpenComments && openCommentCount > 0 && (
                  <AppTooltip content={t("editor.comments.open", { count: openCommentCount })}>
                    <button
                      type="button"
                      aria-label={t("editor.comments.openAria", { count: openCommentCount })}
                      className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md text-blue-500 transition-colors hover:bg-blue-500/10 hover:text-blue-600"
                      onClick={() => onOpenComments(cell.id)}
                    >
                      <MessageCircle className="h-3.5 w-3.5" fill="currentColor" fillOpacity={0.15} />
                    </button>
                  </AppTooltip>
                )}
              </div>
            </div>
            {/* Verse / line number (severity tint). */}
            <div className="order-first flex min-w-0 flex-col items-center md:order-last md:flex-1">
              <div data-testid="gutter-strip-spacer" className="mb-1 hidden h-4 md:block" aria-hidden />
              <div className="flex w-full items-start justify-center">
                {numberPill}
              </div>
            </div>
          </div>
        </div>

        {/* Source column. Right-click, or the three-dot button in its corner,
            opens the cell menu (edit source, hide, insert, timestamps). The
            wrapper renders no DOM of its own, so this div stays the grid
            item. */}
        <CellSourceMenu
          fileId={cell.fileId}
          cellId={cell.id}
          cellRef={cellRef}
          sourceText={cellTextForDisplay(effectiveSourceText(cell))}
          sourceEditing={sourceEditing}
          onToggleSourceEdit={canEditSourceForCell ? toggleSourceEdit : undefined}
          // The DCS pin used to show a padlock where the pencil sat, so the
          // affordance never silently vanished (AQU-615). It is the same
          // idea, now as the entry's own reason.
          sourceEditDisabledReason={canEditSourceForCell ? null : sourceReadOnlyReasonForCell}
          onInsertAbove={insertAbove}
          aboveDisabledReason={insertAboveReason}
          onInsertBelow={insertBelow}
          belowDisabledReason={insertBelowReason}
          onRemove={structuralEditing ? () => onRemoveCell?.(cell.id) : undefined}
          removeDisabledReason={removeReason}
          onSplitAtQuotes={splitAtQuotes}
          splitDisabledReason={splitReason}
          onSplitIntoLines={splitIntoLines}
          splitIntoLinesDisabledReason={splitIntoLinesReason}
          timestamps={timestamps}
          // AQU-1422: the reversible sibling of Remove. `onToggleHidden` is
          // the role gate (absent ⇒ no entry at all); the reason is the DCS
          // pin's, the same one Edit text shows.
          hidden={cellHidden}
          onToggleHidden={onToggleHidden}
          hiddenDisabledReason={mayParkCells && onSetCellHidden ? hiddenDisabledReason : null}
          // AQU-2308: absent ⇒ no entry, for the same reason park's is.
          onSetMilestone={onSetMilestoneForCell}
          onPullLinked={onPullLinkedForCell}
          rowElement={() => rowRef.current}
        >
        <div
          data-showcase="editor.source"
          ref={sourceColRef}
          className={cn(
            // The showcase node IS the text surface so it fills the whole
            // source column. select-text: the app chrome turns text selection
            // off everywhere (index.css), and highlighting source words is how
            // a translator adds a term or asks AI about them. Without it the
            // selection toolbar can never open.
            // AQU-1101: min-w-0 + break-words. `minmax(0,1fr)` floors the
            // TRACK, but a grid item keeps `min-width: auto` and would still
            // overflow its area on an unbreakable token; min-w-0 lets it
            // shrink and break-words (inherited by the text below) breaks the
            // token instead of blowing the column out.
            "relative col-start-2 flex h-full min-h-[40px] min-w-0 flex-col break-words rounded-lg px-2 py-1.5 select-text transition-[colors,opacity] md:col-auto",
            // Match the target well — same muted fill + ring (not a darker
            // primary-tinted edit chrome).
            "focus-within:bg-muted focus-within:ring-1 focus-within:ring-ring/40 focus-within:ring-inset",
            sourceEditing && "bg-muted ring-1 ring-ring/40 ring-inset",
            isSynthBusy && "opacity-70",
          )}
          dir={sourceCellDirection}
          aria-label={t("editor.source.textAria")}
          data-editor-cell-surface="source"
          data-cell-type="source"
          style={{ fontSize: `${sourceFontSize}px`, lineHeight: "1.6" }}
          onMouseUp={(!sourceEditing && (onAddConceptFromSelection || onAskAiFromSelection || hasSelectionExtensionActions)) ? handleSourceMouseUp : undefined}
        >
          {/* Source-selection toolbar. Appears when source text is selected:
              "Ask AI" pushes the selection into the agent as a context chip,
              "Add to terminology" opens a popover to create an entry, and a
              "View term" button appears when the selection matches an active concept. */}
          {(sourceSelection || addTermOpen) && (
            <SourceSelectionToolbar
              sourceSelection={sourceSelection ?? capturedSelection ?? ""}
              concepts={terminologyConcepts}
              onAskAi={handleAskAiFromSelection}
              onAddToTermbase={onAddConceptFromSelection ? handleCreateTerm : undefined}
              addConceptBlockedReason={addConceptBlockedReason}
              canApproveConcept={canApproveConcept}
              cellStore={previewCellStore}
              termMatching={project.termMatching}
              onSetUpAffixes={onSetUpAffixes}
              onAddOpenChange={handleAddTermOpenChange}
              onViewConcept={onOpenTerminologyConcept}
              onToolbarMouseDown={handleToolbarMouseDown}
              onToolbarMouseUp={handleToolbarMouseUp}
              extensionActions={
                <SelectionExtensionActions
                  fileId={cell.fileId}
                  cellId={cell.id}
                  cellRef={cellRef}
                  selectionText={sourceSelection ?? capturedSelection ?? ""}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    handleToolbarMouseDown()
                  }}
                />
              }
            />
          )}
          {sourceWarningOpen && (
            <SourceEditWarningDialog
              onCancel={() => setSourceWarningOpen(false)}
              onConfirm={() => {
                setSourceWarningOpen(false)
                setSourceEditing(true)
              }}
            />
          )}
          <CellMenuAnchorSlot />
          {/* Context line. Rendered even when empty: its 20px (h-4 + mb-1)
              mirrors the target column's header lane, and that mirror is what
              puts the two columns' first text lines on the same baseline. Drop
              it for context-free cells and every such row's source text rides
              20px above its translation — the target lane can't be made
              conditional to match, because it also reserves the strip the
              floating action rail occupies. */}
          <div data-testid="source-context-line" data-selection-ignore="" className={cn("mb-1 flex h-4 items-center gap-2 text-xs text-muted-foreground", showCellLabel || showVoiceChip || labelEditing ? "justify-start text-left" : "justify-center text-center")} dir="ltr">
            {/* AQU-646: the character, on the SOURCE side too (Sam,
                2026-08-26) — "put that character label also in the top left
                of source cells… we'll just scoot the time range over".

                THE SAME VALUE THE TARGET CORNER SHOWS, deliberately: Sam's
                call was that these two corners agree with EACH OTHER, so both
                read the one `labelText` and both ride the "Show cell labels"
                preference. AQU-1018 did not weaken that — it only gave
                `labelText` a `cast_name` rung beneath the assigned voice, so
                the corners now agree with the timeline/recorder/exports in the
                cases where they used to agree on NOTHING. The two names still
                are not interchangeable, and an assigned voice still wins.

                `dir="auto"` because the lane is forced LTR for timecodes and
                a name is not a timecode. The width cap is what does the
                scooting: a long character name truncates rather than pushing
                the timing out of the row. */}
            {/* AQU-2408: the cell's own label is typed right here, in the slot
                it is read from. While the field is open it has the slot to
                itself; it saves through `onSaveCellLabel` and closes itself. */}
            {labelEditing && onSaveCellLabel ? (
              <CellLabelField
                label={ownLabel}
                onSave={(label) => {
                  setPendingLabel({ value: label })
                  // "Before" is what the field was opened on — which is the
                  // pending label when a second edit beats the first one home.
                  onSaveCellLabel({ ...cell, cellLabel: ownLabel ?? undefined }, label)
                }}
                onClose={closeLabelEditing}
              />
            ) : showCellLabel && (
              <AppTooltip content={labelText} disabled={!labelText}>
                {mayEditCellLabel && cornerLabelIsOwn ? (
                  <button
                    type="button"
                    data-testid="source-cell-label"
                    dir="auto"
                    aria-label={`${t("editor.cellLabel.edit")}: ${labelText}`}
                    onClick={(e) => { e.stopPropagation(); setLabelEditing(true) }}
                    className="max-w-[45%] shrink-0 cursor-text truncate rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {labelText}
                  </button>
                ) : (
                  <span data-testid="source-cell-label" dir="auto" className="max-w-[45%] shrink-0 truncate">
                    {labelText}
                  </span>
                )}
              </AppTooltip>
            )}
            {/* AQU-1687: the Bible voice chip, in the same slot, one per row. */}
            {showVoiceChip && !labelEditing && cellVoices && <VoiceChip view={cellVoices} className="max-w-[45%] shrink-0" />}
            {/* A TIMECODE IS NOT SHOWN HERE ANY MORE (Sam, 2026-08-27,
                relaying the client): it moved to the foot of the cell — see
                `source-timing-line` — so the character label has this corner
                to itself. Other context, a scripture reference like
                "GEN 1:1", still belongs at the top: it names what the line IS
                rather than when it happens, and it is centred as it was. */}
            {!contextIsTimecode && <span className="min-w-0 truncate">{cell.context}</span>}
            {/* AQU-1391: this source text is not unique in the file. It sits
                on the SOURCE line because that is what repeats — the badge
                answers "you will meet this string N times", which is what
                makes auto-propagation predictable rather than surprising. */}
            {/* What the mark means opens on a click of it (AQU-2260). */}
            {typeof repetitionCount === "number" && repetitionCount > 1 && (
              <NoteOnClick note={t("editor.repetition.tooltip", { count: repetitionCount })} className="shrink-0">
                <span
                  data-testid="source-repetition-count"
                  className="shrink-0 rounded-sm bg-muted px-1 font-medium tabular-nums"
                >
                  {t("editor.repetition.badge", { count: repetitionCount })}
                </span>
              </NoteOnClick>
            )}
            {/* AQU-1422: the eye-off badge. Only ever rendered on a row that
                reached the table while parked, which only happens for a
                source editor with "Show hidden cells" on — so it needs no
                permission check of its own. */}
            {cellHidden && (
              <NoteOnClick note={t("editor.row.hiddenBadgeTooltip")} className="shrink-0">
                <span
                  role="img"
                  data-testid="source-cell-hidden-badge"
                  aria-label={t("editor.row.hiddenBadgeAria")}
                  className="flex shrink-0 items-center"
                >
                  <EyeOff className="h-3.5 w-3.5" />
                </span>
              </NoteOnClick>
            )}
            <SourceTagChips metadata={cell.metadata} />
            <MetadataFieldLabels projectId={project.id} metadata={cell.metadata} />
          </div>
          <SourceReferenceAttachments metadata={cell.metadata} />
          {sourceEditing ? (
            <TranslatedEditor
              cellId={`${cell.id}::source`}
              initialPlain={sourceDraft?.value ?? sourceSeed.text}
              initialHtml={sourceDraft?.valueHtml ?? sourceSeed.html}
              onCommit={handleSourceCommit}
              onBlur={() => setSourceEditing(false)}
              editable
              // Size to content like the read surface — compactHeight skips
              // the h-full / min-h-[40px] stretch that was jumping the row.
              compactHeight
              ariaLabel={t("editor.source.editText")}
              placeholder={t("editor.source.placeholder")}
              className="w-full !px-0"
            />
          ) : (cell.medium !== "media" && (sourceDraft?.valueHtml || cell.originalHtml)) ? (
            // AQU-1135: a formatted source cell renders as sanitized HTML, so
            // it cannot host the per-match TermLookupPopover triggers the
            // plain-text path builds. It gets the highlights as decorated
            // markup instead, and the click is delegated here — the same
            // `.term-chip-host[data-source-term]` contract TranslatedEditor
            // uses for the target lane, landing on the same popover.
            <div
              onClick={(event) => {
                const host = (event.target as HTMLElement).closest(
                  ".term-chip-host[data-source-term]",
                )
                const term = host?.getAttribute("data-source-term")
                if (!term) return
                event.stopPropagation()
                handleTermChipClick(term, host as HTMLElement)
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return
                const host = (event.target as HTMLElement).closest(
                  ".term-chip-host[data-source-term]",
                )
                const term = host?.getAttribute("data-source-term")
                if (!term) return
                event.preventDefault()
                event.stopPropagation()
                handleTermChipClick(term, host as HTMLElement)
              }}
            >
              <SanitizedRichHtml
                html={sourceDraft?.valueHtml || cell.originalHtml || ""}
                idmlStyleCatalog={idmlStyleCatalog}
                idmlParagraphStyleId={idmlParagraphStyleId}
                concepts={terminologyConcepts}
                termMatching={project.termMatching}
                // AQU-1757: the same underlines as the plain path. The spans
                // index the text the checks read, not the markup.
                ranges={sourceRanges}
                rangeText={effectiveSourceText(cell)}
                onRangeClick={openInlineRule}
              />
            </div>
          ) : cellMentions ? (
            // AQU-1689: a Greek or Hebrew source whose words are the pack's.
            // Each word that refers to a participant is a Who's Who mention;
            // the text between mentions renders as below.
            <MentionSourceText
              view={cellMentions}
              cellId={cell.id}
              text={shownSourceText}
              renderSlice={(start, end, insideMention) =>
                insideMention ? (
                  <HighlightedText
                    text={shownSourceText.slice(start, end)}
                    ranges={clipRangesToTextSlice(sourceRanges, start, end)}
                  />
                ) : (
                  <SourceWithTermLookup
                    inline
                    text={shownSourceText.slice(start, end)}
                    highlights={highlights}
                    ranges={clipRangesToTextSlice(sourceRanges, start, end)}
                    showEvidence={examplesExpanded}
                    onRangeClick={openInlineRule}
                    concepts={terminologyConcepts}
                    termMatching={project.termMatching}
                    onViewConcept={onOpenTerminologyConcept}
                  />
                )
              }
            />
          ) : (
            <UsfmSourceText
              // AQU-646: an imported media segment's stored `value` is the
              // filename; once transcribed, the ASR transcript IS the source
              // text users translate. Non-media cells are unaffected.
              // AQU-847: media rows skip the HTML branch above entirely — a
              // transcript is plain text, and letting `originalHtml` win
              // there is what pinned the file title over the transcript once
              // any source commit had landed.
              text={shownSourceText}
              highlights={highlights}
              ranges={sourceRanges}
              showEvidence={examplesExpanded}
              onRangeClick={openInlineRule}
              concepts={terminologyConcepts}
              termMatching={project.termMatching}
              onViewConcept={onOpenTerminologyConcept}
              footnotePanelActive={footnotePanelActive}
              footnoteNumberOffset={sourceFootnoteNumberOffset}
            />
          )}
          {/* Bible verses under the source when the columns don't fit (and on phones). */}
          <BibleRowStack row={bibleRow} />
          {/* AQU-2995: names this verse's parallel passage, if it has one.
              Rows ask only while the workspace has the store pointed at a
              file (the editor's text view), so this is inert elsewhere. */}
          <ParallelRowChip
            cellId={cell.id}
            label={namedRef ?? null}
            source={shownSourceText}
            target={visibleTranslated ?? ""}
            enabled
            active={isEditorActive}
            fileNameFor={parallelFileNameFor}
            onInsert={
              editable && !idmlConfiguration && !lockHolderLabel
                ? handleInsertExampleTarget
                : undefined
            }
          />
          {showCellExamples && cellExamples.length > 0 && (
            <ExamplePanel
              examples={cellExamples}
              // AQU-1393: the source the examples were retrieved FOR — what the
              // match percentages and the word diff are measured against.
              currentSource={displayedSourceText(cell, sourceDraft?.value)}
              originFor={exampleOriginFor}
              // Not offered at all when the row can't take the write — a
              // button that quietly no-ops is worse than no button
              // (09-design-and-ux "never disable silently").
              onInsert={
                editable && !idmlConfiguration && !lockHolderLabel
                  ? handleInsertExampleTarget
                  : undefined
              }
            />
          )}
          {showCellExamples && !localTargetDraft && cell.aiDrafted && !!cell.aiDraft?.exampleTexts?.length && (
            <SavedDraftExamples examples={cell.aiDraft.exampleTexts} />
          )}
          {/* THE TIMING, AT THE FOOT OF THE CELL. Rendered ONLY for a
              timecode, and that asymmetry with the lane above is deliberate:
              the top lane is reserved even when empty because its 20px is
              what keeps the source and target columns' first lines on one
              baseline, while nothing below the text mirrors anything — so an
              always-on strip here would be wasted height on every scripture
              row in the app. */}
          {/* AQU-2204: a file that follows its recordings shows no source
              time anywhere, so the cue's timecode line goes too. */}
          {contextIsTimecode && !followsRecordings && (
            <div
              data-testid="source-timing-line"
              data-context-kind="timecode"
              className="mt-1 flex h-4 items-center justify-start text-left text-xs text-muted-foreground"
              dir="ltr"
            >
              <span className="min-w-0 truncate">{cell.context}</span>
            </div>
          )}
          {showSplitNotice && splitLines && (
            <NotSplitNoticeText
              canSplit={splitLines.canSplit}
              block={splitLines.block}
              onTranscribe={() => splitLines.onSplitIntoLines(cell.id, "sentences", cell)}
              onSplitAtPauses={() => splitLines.onSplitAtPauses(cell.id, cell)}
            />
          )}
        </div>
        </CellSourceMenu>

        {/* Bible columns: read-only, one track each between source and target. */}
        <BibleRowCells row={bibleRow} />
        <ExtensionRowColumns
          fileId={cell.fileId}
          cellId={cell.id}
          placement="before"
          fontSize={sourceFontSize}
          dir={sourceCellDirection}
        />

        {/* Target column — TipTap is inline so typing is unchanged. Everything
            else (waveform, transcript preview, backtranslation, infractions
            detail) lives in the expansion panel. pe-9 reserves space for the
            ever-present chevron at the right edge. */}
        <EditorTargetCellColumn
          data-showcase="editor.target"
          className={cn(
            "relative col-start-2 flex flex-col border-t border-border/60 bg-muted/25 pt-1 md:col-auto md:border-t-0 md:bg-transparent md:pt-0",
            isSynthBusy && "opacity-70",
          )}
          fontSize={targetFontSize}
          busy={isSynthBusy}
          leading={healthCalculationsEnabled ? (
            <RowHealthRibbon
              point={healthRibbonPoint}
              hasMajorIssue={hasMajorInfraction}
              hasIssue={hasAnyIssue}
              issues={ribbonIssueLines}
              issueHint={issueHint}
              className="hidden md:block"
            />
          ) : undefined}
          header={(
            <>
            {showCellLabel && (
              <AppTooltip content={labelText} disabled={!labelText}>
                <span className="max-w-[60%] truncate">
                  {labelText}
                </span>
              </AppTooltip>
            )}
            {pulledFromName && (
              <span
                data-testid={`dub-pulled-mark-${cell.id}`}
                className="inline-flex min-w-0 items-center gap-1 text-[11.5px] leading-none text-muted-foreground"
              >
                <ArrowDownToLine className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{t("editor.dub.pulledMark", { name: pulledFromName })}</span>
              </span>
            )}
            {subtitleChanged && (
              <span
                data-testid={`dub-changed-mark-${cell.id}`}
                className="inline-flex min-w-0 items-center gap-1 text-[11.5px] leading-none text-amber-700 dark:text-amber-400"
              >
                <TriangleAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{t("editor.dub.changedMark", { file: pullLinkedText?.subtitlesName ?? "" })}</span>
                {onPullAgainForCell && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      data-testid={`dub-pull-again-${cell.id}`}
                      onClick={(e) => { e.stopPropagation(); onPullAgainForCell() }}
                      className="shrink-0 rounded-sm text-sky-700 underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-sky-300"
                    >
                      {t("editor.dub.pullAgain")}
                    </button>
                  </>
                )}
              </span>
            )}
            <CellPresenceBadges peers={remoteCellPresence} />
            {/* AQU-1191: low-memory mode drops the presence badges above, which
                were the ONLY thing naming who holds a cell — `heldByLabel` just
                makes the editor read-only, it renders no label (see
                TranslatedEditor.commit.test.tsx). Without this the mode hands a
                translator a silently uneditable cell. So when the badges are
                suppressed, the focus lock names the holder itself: one static
                string off a prop the row already has, no subscription, no
                timer.

                No `dir="ltr"` here, unlike the badges above: those are initials
                chips plus a lowercase state word, while this is a translated
                sentence that must follow the UI direction (the app ships Arabic).
                The name is bidi-isolated instead — `translate()` does not do that
                for placeholder values — so a Latin-script name dropped into an
                RTL sentence cannot reorder it. */}
            {lowMemoryActive && lockHolderLabel && (
              <span
                data-cell-lock-holder
                className="ms-auto inline-flex shrink-0 items-center text-[10px] leading-none text-muted-foreground"
              >
                {t("editor.presence.heldBy", { name: bidiIsolate(lockHolderLabel) })}
              </span>
            )}
            {/* AQU-2863: a quiet "AI draft" word while the line's current text
                is the AI's. Not the amber badge AQU-1041 removed — plain muted
                text like the lock-holder note above, no pill or background.
                `cell.aiDrafted` is the same provenance the org overview's
                AI-drafted stat and bulk-validate read: the server clears it on
                a person's commit and on a validation (event-projection,
                AQU-292). `localTargetDraft` is a person's commit still on its
                way to the server, so the word goes the moment they save. */}
            {cell.aiDrafted && !localTargetDraft && (
              <span
                data-ai-draft-label
                className={cn(
                  // The row's ⋯ button starts inside this lane's end; without
                  // the margin the two read as "AI draft…".
                  "inline-flex shrink-0 items-center text-[10px] leading-none text-muted-foreground md:me-3",
                  !(lowMemoryActive && lockHolderLabel) && remoteCellPresence.length === 0 && "ms-auto",
                )}
              >
                {t("editor.ai.draftBadge")}
              </span>
            )}
            </>
          )}
        >
          <div className="flex flex-1 flex-col">
            {/* Target is a cheap read surface at rest. It upgrades to TipTap
                only for the active cell, which keeps scrolling from mounting
                dozens of ProseMirror instances. */}
            {/* AQU-592: the validate button sits to the LEFT of the editing cell
                so validating keeps the reviewer's gaze on the TARGET. */}
            <div className="flex flex-1 gap-1.5">
              {validationControl}
              {audioValidationControl}
              {audioPlayControl}
            <EditorTargetCellWell
              className={showStyleAlignWarning || showPassToStyleSegments ? "pb-5 pe-6" : undefined}
              onClick={(event) => {
                if (isEditorActive) return
                event.stopPropagation()
                if (lockHolderLabel) {
                  toggleLockNote()
                  return
                }
                requestTargetEdit(idmlConfiguration && !idmlPreview
                  ? idmlPointerSelectionFromPoint(event.nativeEvent, targetReadContentRef.current)
                  : null)
              }}
              compact={hasInlineFootnotes}
              empty={!visibleTranslated?.trim()}
            >
                {isEditorActive ? (
                  <TranslatedEditor
                    ref={translatedEditorRef}
                    cellId={cell.id}
                    initialPlain={visibleTranslated}
                    initialHtml={idmlPreview ? undefined : visibleTranslatedHtml}
                    idmlConfiguration={idmlPreview ? null : idmlConfiguration}
                    sanitizeEntryWhitespace={idmlPreview}
                    initialIdmlSelection={pendingIdmlPointerSelection}
                    onInitialIdmlSelectionApplied={() => {
                      setPendingIdmlPointerSelection(null)
                    }}
                    onIdmlValidationError={setWriteError}
                    // AQU-667: only authoritative when we're not masking it with a
                    // local human draft — then `visibleTranslated` IS cell.translated.
                    aiDrafted={!localTargetDraft && cell.aiDrafted}
                    onCommit={commitTranslated}
                    pendingInputRef={pendingActivationInputRef}
                    pendingReplaceRef={pendingExampleInsertRef}
                    onFocus={handleEditorFocus}
                    onBlur={handleEditorBlurOuter}
                    onSelectionChange={handleTargetPresenceSelection}
                    textDirection={targetCellDirection}
                    directionMode={targetDirectionMode}
                    lang={targetLanguageCode}
                    // On unless the project turned it off.
                    smartQuotes={project.smartQuotes !== false}
                    quoteMarks={targetQuoteMarks}
                    className={cn(
                      "w-full",
                      showCompletionOverlay && "opacity-30 transition-opacity",
                    )}
                    compactHeight={hasInlineFootnotes}
                    editable={editable && !isLoading}
                    heldByLabel={lockHolderLabel}
                    infractions={blotInfractions}
                    ruleSeverity={ruleSeverity}
                    waivedKeys={waivedKeys}
                    onRuleClick={openInlineRule}
                    onRuleHover={handleRuleHover}
                    onLiveTextChange={setLiveTargetText}
                    smartEdits={smartEdits}
                    onSmartEditFeedback={onSmartEditFeedback}
                    onAskLlmEdits={onAskLlmEdits}
                    audioTimings={highlightTimings}
                    audioCurrentTime={highlightTime ?? (hasAudio ? audioController.currentTime : undefined)}
                    onSeekToTime={hasAudio ? audioController.seek : undefined}
                    remoteChangedDuringEdit={remoteChangedWhileFocused}
                    onDiscardLocal={handleDiscardLocalAndReload}
                    onNavigateCell={onNavigateCell}
                    terminologyConcepts={terminologyConcepts}
                    termMatching={project.termMatching}
                    onTermChipClick={handleTermChipClick}
                    footnoteNumberOffset={targetFootnoteNumberOffset}
                    showFootnoteTooltips={!footnotePanelActive}
                    onFootnoteHover={(index) => {
                      setActiveFootnoteIndex(index)
                      onFootnoteHoverChange?.(index === null ? null : { cellId: cell.id, index })
                    }}
                    ariaLabel={editorAriaLabel}
                    onEscapeToGrid={onEscapeToGrid}
                    healthSpans={healthDisplaySpans}
                  />
                ) : (
                  <EditorTargetReadSurface
                    ref={lockSurfaceRef}
                    aria-readonly={!editable || isLoading || Boolean(lockHolderLabel)}
                    aria-label={targetLockedReason ? `${editorAriaLabel} — ${targetLockedReason}` : editorAriaLabel}
                    data-target-read-view
                    data-segment-edge-mode={styleSegmentDrag ? "" : undefined}
                    data-target-locked-by={lockHolderLabel ?? undefined}
                    dir={targetCellDirection}
                    lang={targetLanguageCode}
                    // AQU-1163: a lease-locked cell is a READ-ONLY textbox, not a
                    // disabled control, so it keeps its place in the tab order.
                    // Dropping tabIndex while a peer held the lease removed the
                    // row's only cell-sized Tab stop, so Tab skipped the cell and
                    // landed straight in the floating action rail — the user who
                    // already couldn't click in then found Tab cycling that row's
                    // buttons instead of walking on to the next cell. Staying
                    // focusable keeps the Tab order identical whether or not the
                    // cell is locked; `editable` below still governs the role,
                    // the text cursor, and whether Enter opens the editor.
                    tabIndex={editable && !isLoading ? 0 : undefined}
                    editable={editable && !isLoading && !lockHolderLabel}
                    className={styleSegmentDrag ? "cursor-default" : undefined}
                    subdued={showCompletionOverlay}
                    empty={!visibleTranslated?.trim()}
                    preserveWhitespace={Boolean(idmlConfiguration) && !idmlPreview}
                    onMouseDown={(event) => {
                      if (!targetIsPlainText) return
                      const generatedPlaying = generatedVoiceController.isPlaying
                      const timings = generatedPlaying ? generatedVoiceTimings : cellAudioTimings
                      const seek = generatedPlaying
                        ? generatedVoiceController.seek
                        : hasAudio ? audioController.seek : undefined
                      if (!seek) return
                      const timing = timingFromClick(timings, targetReadContentRef.current, event.nativeEvent)
                      if (!timing) return
                      event.preventDefault()
                      event.stopPropagation()
                      seek(timing.t0)
                    }}
                    onClick={(event) => {
                      event.stopPropagation()
                      // Option/Alt+click seeks (onMouseDown); don't also enter edit.
                      if (isWordSeekClick(event)) return
                      if (lockHolderLabel) {
                        toggleLockNote()
                        return
                      }
                      requestTargetEdit(idmlConfiguration && !idmlPreview
                        ? idmlPointerSelectionFromPoint(event.nativeEvent, targetReadContentRef.current)
                        : null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return
                      event.preventDefault()
                      event.stopPropagation()
                      if (lockHolderLabel) {
                        toggleLockNote()
                        return
                      }
                      requestTargetEdit()
                    }}
                  >
                    {/* OPS-3: `data-ph-mask` is PostHog's maskTextSelector
                        (src/lib/posthog.ts). Session replay masks inputs, but
                        the draft translation is rendered page text, not an
                        input — without this it is replayed verbatim to a US
                        processor. Tagged on the shared wrapper rather than each
                        renderer so a new target-text variant inherits the mask
                        instead of having to remember it. */}
                    <div ref={targetReadContentRef} data-ph-mask>
                      {overlayDraftText !== undefined ? (
                        <span data-remote-presence-draft>
                          {overlayDraftText}
                        </span>
                      ) : idmlConfiguration && visibleTranslatedHtml && !idmlPreview ? (
                        <TargetIdmlHtml
                          html={visibleTranslatedHtml}
                          idmlStyleCatalog={idmlStyleCatalog}
                          idmlParagraphStyleId={idmlParagraphStyleId}
                        />
                      ) : targetHasRichFormatting && visibleTranslatedHtml ? (
                        <TargetRichHtml
                          html={visibleTranslatedHtml}
                          footnotePanelActive={footnotePanelActive}
                          footnoteNumberOffset={targetFootnoteNumberOffset}
                        />
                      ) : visibleTranslated?.trim() ? (
                        karaokeReadRange ? (
                          <KaraokeReadText text={visibleTranslated} range={karaokeReadRange} />
                        ) : (
                          <TargetReadText
                            text={visibleTranslated}
                            ranges={targetRanges}
                            healthSpans={healthDisplaySpans}
                            concepts={terminologyConcepts}
                            onRangeClick={openInlineRule}
                            onTermChipClick={handleTermChipClick}
                            footnotePanelActive={footnotePanelActive}
                            footnoteNumberOffset={targetFootnoteNumberOffset}
                            showKeyTermHighlights={showTargetKeyTermHighlights}
                          />
                        )
                      ) : (
                        <span aria-hidden="true" className="block min-h-[1.6em]" />
                      )}
                    </div>
                    <RemoteTargetPresenceOverlay
                      contentRef={targetReadContentRef}
                      peers={remoteCellPresence}
                    />
                  </EditorTargetReadSurface>
                )}
              {targetLockedReason && (
                <Popover
                  open={lockNoteOpen}
                  onOpenChange={(next, details) => {
                    // A press on the cell itself is the toggle above; the
                    // note's own outside-press close must not race it.
                    const target = details?.event?.target
                    if (!next && target instanceof Node && lockSurfaceRef.current?.contains(target)) return
                    if (!next) setLockNoteFor(null)
                  }}
                >
                  <PopoverContent
                    anchor={lockSurfaceRef}
                    side="top"
                    align="start"
                    sideOffset={6}
                    initialFocus={false}
                    data-testid="target-lock-note"
                    className={NOTE_CONTENT_CLASS}
                  >
                    {targetLockedReason}
                  </PopoverContent>
                </Popover>
              )}
              {/* FRO-204: Terminology highlight popover — controlled via termChipState.
                  Anchored to the highlighted term that was clicked.
                  We pass a dummy <span/> trigger so TermLookupPopover renders
                  the popover body; the BaseUI Popover controlled-open + external
                  anchor positions it on the clicked highlight. */}
              {termChipState && (
                <TermLookupPopover
                  sourceTerm={termChipState.term}
                  concepts={terminologyConcepts}
                  termMatching={project.termMatching}
                  onViewConcept={onOpenTerminologyConcept}
                  open
                  onOpenChange={(isOpen: boolean) => { if (!isOpen) setTermChipState(null) }}
                  anchor={termChipState.anchor}
                >
                  <span />
                </TermLookupPopover>
              )}
              {/* Streaming preview overlay — visible while the LLM is
                  running and the target is still empty. Once committed text
                  is present, the editor becomes the single visible layer even
                  if completion cleanup is still in flight. */}
              {showCompletionOverlay && (
                <div
                  aria-live="polite"
                  aria-busy="true"
                  className="pointer-events-none absolute inset-0 flex"
                >
                  {completionPreview ? (
                    /* Streaming preview flows top-down like normal cell
                       text — same metrics as TipTap underneath so the
                       handoff at isLoading=false has no visible jump. */
                    <p className="whitespace-pre-wrap px-2 py-1 leading-relaxed text-foreground/90" dir={targetCellDirection}>
                      {completionPreview}
                      <span
                        aria-hidden
                        className="ms-0.5 inline-block h-3.5 w-[2px] -mb-0.5 animate-pulse bg-primary/70 align-middle"
                      />
                    </p>
                  ) : (
                    /* Pre-stream spinner — centered so it doesn't overlap
                       any existing target text peeking through the dimmed
                       editor underneath. */
                    <div className="m-auto flex items-center gap-1.5 rounded-md bg-card px-2.5 py-1 text-muted-foreground">
                      <span>
                        {loadingPhase === "searching"
                          ? t("editor.ai.lookingUpExamples")
                          : loadingPhase === "aligning"
                            ? t("editor.ai.aligningStyles")
                            : t("editor.ai.generatingTranslation")}
                      </span>
                    </div>
                  )}
                </div>
              )}
              {/* Pending autopilot draft — verified text a contextual run
                  staged for this cell. Only rendered while the target is
                  still empty AND the cell is not being edited: a suggestion
                  must never cover work that exists, nor sit under a caret.
                  Accepting routes through handleEditorCommit, so it lands as
                  an ordinary human edit with every normal guard applied. */}
              {!hasTranslatedText && !showCompletionOverlay && !isEditorActive && (
                <ContextualDraftCard
                  cellId={cell.id}
                  projectId={project.id}
                  fileId={cell.fileId}
                  targetLang={activeLane}
                  editable={editable}
                  dir={targetCellDirection}
                  onAccept={(text) => handleEditorCommit({ value: text, valueHtml: text })}
                />
              )}
              {/* AQU-1640: costly draft wait. The bar follows `isLoading` and
                  does not hold the draft — the preview and the commit show as
                  soon as they exist, and this only finishes the graphic. */}
              <FillsTwiceIndicator
                pending={isLoading}
                label={
                  loadingPhase === "searching"
                    ? t("editor.ai.lookingUpExamples")
                    : t("editor.ai.generatingTranslation")
                }
                className="absolute inset-x-2 bottom-1 z-10"
              />
              {showStyleAlignWarning && (
                <StyleAlignWarning
                  aligning={loadingPhase === "aligning"}
                  busy={isLoading}
                  editable={editable}
                  hasText={Boolean(visibleTranslated.trim())}
                  isAnonymous={Boolean(isAnonymous)}
                  isCompletionConfigured={isCompletionConfigured}
                  isCompletionAvailable={isCompletionAvailable}
                  onAlign={alignStylesAndReturn}
                  onAiSetupNeeded={onAiSetupNeeded}
                />
              )}
              {showPassToStyleSegments && (
                <PassToStyleSegmentsButton
                  aligning={loadingPhase === "aligning"}
                  busy={isLoading}
                  editable={editable}
                  hasText={Boolean(previewText.trim())}
                  isAnonymous={Boolean(isAnonymous)}
                  needsModel={previewNeedsModel}
                  isCompletionConfigured={isCompletionConfigured}
                  isCompletionAvailable={isCompletionAvailable}
                  onPass={passPreviewToSegments}
                  onAiSetupNeeded={onAiSetupNeeded}
                />
              )}
            </EditorTargetCellWell>
            </div>
            {/* The back-translation under the translation: only when its
                column is open but has no room (a narrow window, a phone). */}
            <BacktranslationRowStack
              cell={cell}
              stale={isBtStale}
              generating={Boolean(isBacktranslating)}
              error={backtranslationError}
              onOpenDetails={openBacktranslationDetails}
            />
            <ExtensionRowAnnotations
              fileId={cell.fileId}
              cellId={cell.id}
              cellRef={cellRef}
              sourceText={cellTextForDisplay(effectiveSourceText(cell))}
              targetText={cellTextForDisplay(visibleTranslated ?? "")}
              editable={editable && !idmlConfiguration && !lockHolderLabel}
              onApplyTargetFix={handleInsertExampleTarget}
            />
            <ExtensionRowColumnStack fileId={cell.fileId} cellId={cell.id} />
            {hasInlineFootnotes && (
              <FootnoteInline
                sourceFootnotes={sourceFootnotes}
                targetFootnotes={targetFootnotes}
                editable={editable}
                isDocx={isDocxFile}
                onSave={(footnoteIndex, newText) => {
                  const updated = spliceFootnoteText(visibleTranslated ?? "", footnoteIndex, newText)
                  if (updated === null) return false // stale index — keep the editor open (FRO-472)
                  handleEditorCommit({ value: updated, valueHtml: updated })
                }}
                onDelete={(footnoteIndex) => {
                  const updated = deleteFootnote(visibleTranslated ?? "", footnoteIndex)
                  handleEditorCommit({ value: updated, valueHtml: updated })
                }}
                onCreateTarget={handleCreateTargetFootnote}
                numberOffset={targetFootnoteNumberOffset}
                activeFootnoteIndex={activeFootnoteIndex}
                compact
              />
            )}
            {/* AQU-777: attachment links, at the bottom of the cell. Links
                rather than thumbnails — see CellAttachmentLinks for why the
                previews live in the drawer instead of in the scroll path. */}
            {cellAttachments.length > 0 && onOpenAttachment && (
              <CellAttachmentLinks
                attachments={cellAttachments}
                onOpen={(attachmentId) => onOpenAttachment(cell.id, attachmentId)}
              />
            )}
            {/* AQU-664: terminology violations surface solely via the inline
                `violation-blot-term` decoration in the editor — the amber
                advisory band was removed so a forbidden rendering shows one
                signal (the blot), not two. */}
            {/* AQU-891: never render the raw provider message here — a 413 from
                the chat proxy is a JSON payload, and it lands on every cell in
                a paragraph draft. InlineAiError shows a plain-language line and
                keeps the verbatim text in a copyable popover. */}
            {error && <InlineAiError message={error} className="mt-0.5" />}
            {/* FRO-297: polite live region for transient inline feedback that
                is NOT already assertive (FRO-274 write-failure banners use
                role="alert" aria-live="assertive" — don't double-announce those).
                This region announces completion-phase transitions ("Generating…")
                and other non-critical status changes to screen readers. */}
            <div
              aria-live="polite"
              aria-atomic="true"
              className="sr-only"
            >
              {isLoading && !completionPreview
                ? // i18n-exempt "searching" / "aligning" are loading-phase tags, not copy
                  (loadingPhase === "searching"
                    ? t("editor.row.draftSearching", { cellRef })
                    : loadingPhase === "aligning"
                      ? t("editor.row.aligningStyles", { cellRef })
                      : t("editor.row.draftGenerating", { cellRef }))
                : isLoading && completionPreview
                  ? t("editor.row.draftPreviewReady", { cellRef })
                  : null}
            </div>
            {/* FRO-274: write-failure banner — shown when an outbox enqueue
                fails (IndexedDB unavailable, quota exceeded, etc.). The user
                must be told immediately so they can copy their text before
                reloading rather than silently losing it. */}
            {writeError && (
              <div
                role="alert"
                aria-live="assertive"
                className="mt-1 flex items-start justify-between gap-2 rounded-xl bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive dark:bg-destructive/20"
              >
                <span>{writeError}</span>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t("common.dismiss")}
                  onClick={() => setWriteError(null)}
                  className="shrink-0 text-destructive hover:bg-destructive/20"
                >
                  ✕
                </Button>
              </div>
            )}
            {/* AQU-618: transient saved confirmation after a Replace / AI-generate
                commit. `role="status"` announces it politely; the check + label
                give the sighted translator the "it landed" signal they lacked. */}
            {showSaved && !writeError && (
              <div
                role="status"
                className="mt-1 flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
              >
                <Check className="h-3 w-3" strokeWidth={3} />
                <span>{t("common.saved")}</span>
              </div>
            )}
          </div>
        </EditorTargetCellColumn>

        {/* Back-translation column: the last track, after Target. */}
        <BacktranslationRowCell
          key={cell.id}
          cell={cell}
          visibleTranslated={visibleTranslated ?? ""}
          stale={isBtStale}
          generating={Boolean(isBacktranslating)}
          error={backtranslationError}
          editable={editable}
          dir={sourceCellDirection}
          fontSize={sourceFontSize}
          onBacktranslate={onBacktranslate}
          onSave={onSaveBacktranslation}
          onOpenDetails={openBacktranslationDetails}
        />
        <ExtensionRowColumns
          fileId={cell.fileId}
          cellId={cell.id}
          placement="after"
          fontSize={sourceFontSize}
          dir={sourceCellDirection}
        />

        {/* Floating action rail — anchored to the row's right edge, aligned
            with the target column's header lane so it never covers the target
            text. z-20 so it sits above the sticky column header (z-10).
            Without this, when a row is positioned at the very top of the
            scroll container, the sticky header's stacking context wins (rows
            are position:relative with auto z-index, so the row's local z-10
            doesn't escape the sticky header's z-10 context). */}
        {/* With the Back-translation column open the rail is no longer at the
            row's end: `--editor-rail-end` (editor-grid.ts) keeps it over Target. */}
        <div className="pointer-events-none relative col-start-2 z-20 flex justify-end md:absolute md:end-[var(--editor-rail-end,0.5rem)] md:top-0.5">
          <div
            className="pointer-events-auto"
            // AQU-354: track focus landing on / leaving a rail control so the
            // idle auto-hide never collapses the rail while it is being used.
            onFocusCapture={() => setRailHasFocus(true)}
            onBlurCapture={(e) => {
              const next = e.relatedTarget as Node | null
              if (next && e.currentTarget.contains(next)) return
              setRailHasFocus(false)
            }}
          >
            <CellActionRail
              revealed={railRevealed}
              expanded={expanded}
              onToggleExpanded={() => setExpanded((p) => !p)}
              alwaysShowChevron
              expansionAttentionDot={chevronAttentionDot}
              overflowOpen={railOverflowOpen}
              onOverflowOpenChange={setRailOverflowOpen}
              overflowAttentionDot={railOverflowAttentionDot}
              overflowLabel={`${t("editor.rail.moreActions")} · ${editorAriaLabel}`}
              // AQU-200: AI-generate stays a direct button, and AQU-2287 adds
              // record beside it. Validate is the other always-visible action,
              // and it already lives in the row's left gutter — it is not moved.
              // Paragraph-draft rides in `primary` beside the sparkle because
              // it IS the generate action at group scale; it is already behind
              // strict gates and only ever renders on a paragraph's first row,
              // so it costs at most one extra button on a minority of rows.
              primary={
                <>
                  {/* AQU-2874: the visible way into Bold/Italic. Only while
                      this row's cell IS the open editor — formatting needs a
                      caret to act on, and the read surface has none. An IDML
                      cell keeps the button and explains where that file's
                      formatting lives instead (the selection bubble is not
                      mounted there at all), so formatting is never silently
                      missing. */}
                  {isEditorActive && editable && !isLoading && !lockHolderLabel && (
                    <CellFormattingMenu
                      getEditor={() => translatedEditorRef.current?.getEditor() ?? null}
                      styleSegmentsOnly={Boolean(idmlConfiguration) && !idmlPreview}
                      open={railFormattingOpen}
                      onOpenChange={setRailFormattingOpen}
                    />
                  )}
                  {/* Media redesign slice 2 (P2.3): no AI drafting in a
                      language that delivers Audio and no text. */}
                  {!audioOnlyLane && (
                  <TargetDraftActions
                    targetText={visibleTranslated}
                    status={cell.status}
                    editable={editable}
                    readOnlyReason={readOnlyReason}
                    isAnonymous={Boolean(isAnonymous)}
                    isCompletionConfigured={isCompletionConfigured}
                    isCompletionAvailable={isCompletionAvailable}
                    isLoading={isLoading}
                    onDraft={completeSingleAndReturn}
                    onRegenerate={() => onCompleteSingle(cell, { regenerate: true })}
                    onAiSetupNeeded={onAiSetupNeeded}
                    onDragStart={onDragStart}
                    onDragEnter={onDragEnter}
                    onConfirmOpenChange={setShowGenerateConfirm}
                  />
                  )}

                  {/* p1-paragraph-ui-wiring (Task 3 + coordinator follow-up): draft
                      the whole paragraph as one model call. ALL of the gates below
                      must hold for the button to even render (unlike Sparkles,
                      which stays visible in a disabled/"set up AI" state) — a
                      paragraph-wide action that can't run yet shouldn't invite a
                      click. Hidden when: the group is a single cell (the Sparkles
                      button already covers it), the group has nothing left to
                      draft (every cell already validated — resolves the silent
                      no-op), or the parent didn't wire onCompleteParagraph.
                      `groupBusy` covers BOTH this row's own in-flight state and
                      any OTHER cell in the group still drafting (a validated
                      start cell never gets its own `completing` entry, so relying
                      on `isLoading` alone would let a second click re-fire
                      completeParagraph mid-fan-out). */}
                  {cell.paragraphStart === true &&
                    !audioOnlyLane &&
                    editable &&
                    !isAnonymous &&
                    isCompletionConfigured &&
                    isCompletionAvailable &&
                    onCompleteParagraph &&
                    paragraphGroupSize !== undefined &&
                    paragraphGroupSize > 1 &&
                    (paragraphDraftableCount ?? 0) > 0 && (() => {
                    const groupBusy = paragraphGroupInFlight ?? isLoading
                    return (
                      <RailButton
                        icon={<PilcrowRight className="h-3.5 w-3.5" />}
                        tooltip={groupBusy ? t("editor.ai.generating") : t("editor.ai.draftParagraph", { count: paragraphGroupSize })}
                        onClick={() => {
                          if (groupBusy) return
                          setShowParagraphConfirm(true)
                        }}
                        disabled={groupBusy}
                        pulsing={groupBusy}
                      />
                    )
                  })()}

                  {/* AQU-2287: record is a direct button again, after the AI
                      group. AQU-200 had moved it behind the `⋯` (reversing
                      FRO-237's "just hit the record mic — quick action"), but
                      translators record line after line, so the extra click
                      landed on every take. In an audio-only lane it is the
                      only direct button.
                      WARN fix: the button must NOT be disabled when micDenied —
                      disabled elements receive no mouse events, so the "click
                      for help" affordance is unreachable. Instead keep it
                      enabled and route clicks to the denied-help popover. */}
                  {onOpenRecording && editable && (() => {
                    const unsupportedReason = getUnsupportedReason()
                    const isUnsupported = unsupportedReason !== null
                    const micTooltip = micDenied
                      ? t("editor.audio.micBlockedTooltip")
                      : unsupportedReason
                        ? t(unsupportedReason)
                        : t("editor.audio.record")
                    return (
                      <div ref={micHelpAnchorRef} className="relative">
                        <RailButton
                          icon={<Mic className="h-3.5 w-3.5" />}
                          tooltip={micTooltip}
                          onClick={() => {
                            if (micDenied) { setShowMicDeniedHelp((v) => !v); return }
                            if (!isUnsupported) onOpenRecording(cell.id)
                          }}
                          toneClass={
                            micDenied
                              ? "text-amber-500/70 hover:text-amber-500"
                              : isUnsupported
                                ? "cursor-not-allowed text-muted-foreground/30"
                                : undefined
                          }
                          // NEVER disable when micDenied — that kills mouse events
                          // and makes the help popover unreachable.
                          disabled={isUnsupported && !micDenied}
                        />
                        {micDenied && showMicDeniedHelp && (
                          <Popover open onOpenChange={(open) => { if (!open) setShowMicDeniedHelp(false) }}>
                            <PopoverContent
                              anchor={micHelpAnchorRef}
                              side="bottom"
                              align="end"
                              className="w-52 gap-1 p-3 text-[11px] leading-snug"
                            >
                              <PopoverTitle className="text-[11px] font-semibold">
                                {t("editor.audio.micBlockedTitle")}
                              </PopoverTitle>
                              <PopoverDescription className="text-[11px] leading-snug">
                                {t("editor.audio.micBlockedHelp")}
                              </PopoverDescription>
                              <button
                                type="button"
                                onClick={() => setShowMicDeniedHelp(false)}
                                className="mt-1 self-start text-[10px] underline text-muted-foreground hover:text-foreground"
                              >
                                {t("common.dismiss")}
                              </button>
                            </PopoverContent>
                          </Popover>
                        )}
                      </div>
                    )
                  })()}
                </>
              }
            >
              {/* AQU-513: file-picker upload, the mic's counterpart — a plain
                  <input type="file"> so phone browsers can attach an
                  existing wav/mp3/m4a recording without a desktop. Same
                  gating as the mic (editable; visible with a take too). */}
              {editable && (
                <CellAudioUploadButton
                  projectId={project.id}
                  fileId={cell.fileId}
                  cellId={cell.id}
                  username={username}
                  disabled={!editable}
                  onTakeSaved={onTakeSaved}
                  targetLang={activeLane || undefined}
                  // AQU-2491 (review, Nov 9): the take is placed on the line's start.
                  lineStartTime={cell.startTime}
                />
              )}

              {/* AQU-2401: Play for this line's recording is no longer here —
                  it is a direct button in the left validation gutter, beside
                  the audio check it answers (`audioPlayControl`). "Play from
                  this cue", further down, is a different button on a different
                  sound (the file's master audio) and stays. */}

              {/* Round 5: no playOnly — generating here durably attaches the
                  voice; an untranslated line shows the button disabled with
                  the reason instead of hiding it. */}
              {/* AQU-646 stage 3f: THE VOICE GOES WHERE THE AUDIO LIVES.
                  The mic a few pixels away already redirects to the heard line
                  performing this subtitle; this button did not, so a generated
                  voice landed on the subtitle cell — which the timeline cannot
                  draw, because it resolves takes over the cues. Two buttons in
                  one row putting their audio in two different places.

                  The WORDS are still this row's own translation, which is where
                  they live and always did. Only the destination moves. */}
              <CellTtsButton
                cellId={audioHome?.id ?? cell.id}
                // …BUT THE VOICE STILL COMES OFF THIS ROW. Character voices are
                // assigned on the subtitle and stored by ITS cell id, so handing
                // the cue's id to the cast lookup — which redirecting `cellId`
                // alone did — found no assignment and fell through to the
                // project default. Every character's line was generated, and
                // durably attached, in the narrator's voice, while the character
                // gutter in the same row went on showing the right name
                // (2026-08-27).
                voiceCellId={cell.id}
                text={visibleTranslated}
                original={effectiveSourceText(cell)}
                context={cell.context}
                sourceLanguage={project.sourceLanguage}
                targetLanguage={project.targetLanguage}
                projectTtsSettings={project.ttsSettings}
                cellTtsSettings={cell.ttsSettings}
                // OFF THE HOME, NOT OFF THE ROW. This is a replay button
                // before it is a generate one, and the clip it replays lives
                // where it was written — read these off the subtitle and it
                // finds nothing and re-synthesizes on every press.
                generatedVoiceAudioId={audioHome?.selectedGeneratedVoiceAudioId}
                attachments={audioHome?.attachments ?? cell.attachments}
                projectId={project.id}
                fileId={audioHome?.fileId ?? cell.fileId}
                // AQU-1978: the voice is a take in the lane on screen, like the
                // mic and the upload beside it.
                targetLang={activeLane || undefined}
                // Sam, 2026-08-25: a subtitle performed by two heard lines
                // voices BOTH, so neither is left silent. Only the first is
                // played back; the rest are generated alongside it.
                alsoAttachTo={audioHomes
                  ?.slice(1)
                  .map((c) => ({ cellId: c.id, fileId: c.fileId, startTime: c.startTime }))}
                // AQU-2491 (review, Nov 9): each voice is placed on the start
                // of the line it lands on.
                lineStartTime={(audioHome ?? cell).startTime}
                // A cue sibling exists but nothing performs this line — about
                // ten an episode. There is nowhere to put a voice, and writing
                // it to the subtitle is exactly the bug above.
                disabled={!editable || audioHomes === null}
              />

              {editable && !isLoading && (
                <RailButton
                  icon={<NotebookPen className="h-3.5 w-3.5" />}
                  tooltip={t("editor.footnote.add")}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    captureFootnoteAnchor()
                  }}
                  onClick={() => openAddFootnoteDialog()}
                />
              )}

              {/* AQU-777: attach a screenshot / reference image to this cell.
                  Sits beside the comments and history actions because it is
                  the same kind of thing — reference material hanging off the
                  cell, not an edit to its text. Gated on `editable` like the
                  audio upload above it: the event floor is CONTRIBUTOR. */}
              {editable && onAttachmentAdded && (
                <CellAttachmentButton
                  projectId={project.id}
                  fileId={cell.fileId}
                  cellId={cell.id}
                  username={username}
                  attachmentCount={cellAttachments.length}
                  disabled={!editable}
                  onAttached={onAttachmentAdded}
                />
              )}

              {/* The cell's own label (AQU-2408). This button turns the source
                  corner's label slot into a field with the caret in it — the
                  label is typed where it is read. Absent below the project's
                  label tier: those members only ever read the corner. */}
              {mayEditCellLabel && (
                <RailButton
                  icon={<Tag className="h-3.5 w-3.5" />}
                  tooltip={ownLabel ? t("editor.cellLabel.edit") : t("editor.cellLabel.add")}
                  onClick={() => {
                    setRailOverflowOpen(false)
                    setLabelEditing(true)
                  }}
                />
              )}

              <TargetReferenceActions
                cellId={cell.id}
                openCommentCount={openCommentCount}
                onOpenComments={onOpenComments}
                onOpenHistory={onOpenHistory}
              />

              {/* AQU-1118: while this row's line is the one playing, the
                  button shows Pause and stops playback; pressing it again
                  plays from this line. "Playing" is the bottom bar's own
                  current line, so the row and the bar always agree. */}
              {onSeekToCue && (cuePlaying && onPauseCue ? (
                <RailButton
                  icon={<Pause className="h-3.5 w-3.5" />}
                  tooltip={t("editor.cue.pause")}
                  onClick={onPauseCue}
                  toneClass="text-primary hover:text-primary/80"
                />
              ) : (
                <RailButton
                  icon={<Play className="h-3.5 w-3.5" />}
                  tooltip={t("editor.cue.playFrom")}
                  onClick={() => onSeekToCue(cell.id)}
                />
              ))}

              {onAlignStyles && cellCanAlignStyles(cell) && (
                <AlignStylesButton
                  hasText={Boolean(visibleTranslated.trim())}
                  editable={editable}
                  isAnonymous={Boolean(isAnonymous)}
                  isCompletionConfigured={isCompletionConfigured}
                  isCompletionAvailable={isCompletionAvailable}
                  aligning={loadingPhase === "aligning"}
                  busy={isLoading}
                  onAlign={alignStylesAndReturn}
                  onAiSetupNeeded={onAiSetupNeeded}
                />
              )}
            </CellActionRail>
          </div>
        </div>
      </div>

      {/* Expansion panel — hosts the rich, lower-frequency context that used
          to clutter the inline row: health breakdown, backtranslation, audio
          waveform + transcript, infractions detail, edit history. Indented to
          align under the content columns (past the gutter) so it reads as the
          row's child, and only mounted while open so collapsed rows stay flush. */}
      {detailPanelOpen && (() => {
        // AQU-2021: ONE set of tabs, two surfaces. The chevron on the rail
        // drops them under the row (`expanded`); a double-click on the row puts
        // the same tabs in a pop-up modal (`detailOpen`), where the cell has
        // the screen to itself. Built here, in the row, because every tab's
        // content is wired to this row's data and callbacks.
        const detailTabs: CellExpansionTab[] = [
            {
              value: "health",
              icon: <Activity className="h-3 w-3" />,
              label: t("editor.expansion.retrievalSupport"),
              renderContent: () => (
                <CellHealthTab
                  point={healthRibbonPoint}
                  healthValue={healthValue}
                  smoothedHealthValue={smoothedHealthValue}
                  cellNeedsAttention={cellNeedsAttention}
                  infractionCount={cellInfractions.length}
                  breakdown={fastIsoBreakdown}
                />
              ),
            },
            {
              value: "backtranslation",
              icon: <FileText className="h-3 w-3" />,
              label: t("editor.bt.label"),
              attentionDot: isBtStale ? "amber" : undefined,
              renderContent: () => (
                <LiveBacktranslationPanel
                  cell={cell}
                  visibleTranslated={visibleTranslated}
                  editable={editable}
                  isBacktranslationConfigured={isBacktranslationConfigured}
                  isBacktranslating={isBacktranslating}
                  backtranslationError={backtranslationError}
                  query={glossReading}
                  alignmentOpen={btAlignmentOpen}
                  onAlignmentOpenChange={setBtAlignmentOpen}
                  alignmentModel={alignmentModelForExpansion}
                  showAlignment={Boolean(getAlignmentModel)}
                  originalWords={originalWords}
                  onBacktranslate={onBacktranslate}
                  onSaveBacktranslation={onSaveBacktranslation}
                  onSaveGloss={onSaveGloss}
                  onAlignmentSeedChange={onAlignmentSeedChange}
                  confirmedSeeds={project.alignmentSeeds ?? []}
                />
              ),
            },
            // AQU-1689: the verse in the original language, who each word
            // refers to, and its voices. Offered while the project's
            // Original-language context enrichment is on and the pack has
            // the verse's words.
            ...(cellContext ? [{
              value: "context",
              icon: <BookOpenText className="h-3 w-3" />,
              label: t("bibleData.context.tab"),
              renderContent: () => <CellContextTab view={cellContext} cellRef={cell.group} cellType={cell.type} />,
            }] : []),
            ...(showFootnotesInExpansion ? [{
              value: "footnotes",
              icon: <NotebookPen className="h-3 w-3" />,
              label: t("editor.footnotes.label"),
              renderContent: () => (
                <FootnoteInline
                  sourceFootnotes={sourceDetailFootnotes}
                  targetFootnotes={allFootnotes.targetFootnotes}
                  editable={editable}
                  isDocx={isDocxFile}
                  onSave={(footnoteIndex, newText) => {
                    const updated = spliceFootnoteText(visibleTranslated ?? "", footnoteIndex, newText)
                    if (updated === null) return false // stale index — keep the editor open (FRO-472)
                    handleEditorCommit({ value: updated, valueHtml: updated })
                  }}
                  onDelete={(footnoteIndex) => {
                    const updated = deleteFootnote(visibleTranslated ?? "", footnoteIndex)
                    handleEditorCommit({ value: updated, valueHtml: updated })
                  }}
                  onCreateTarget={handleCreateTargetFootnote}
                  numberOffset={targetFootnoteNumberOffset}
                  activeFootnoteIndex={activeFootnoteIndex}
                  compact
                />
              ),
            }] : []),
            {
              value: "audio",
              icon: <Mic className="h-3 w-3" />,
              label: t("editor.expansion.recording"),
              attentionDot: transcriptNeedsAttention
                ? "amber"
                : (hasAnyTrackAudio || hasGeneratedVoice || Boolean(linkedTakes?.some((t) => t.hasTake)))
                  ? "emerald"
                  : undefined,
              renderContent: () => (
                <div className="flex flex-col gap-3">
                  {/* Sam, 2026-09-29: the tab's one job is choosing which take
                      this line uses, and checking that it says the text. Per
                      track, the take that plays sits on top and the others
                      are listed under it; a heard line performing this line
                      (dubbing) follows with its own. */}
                  {!recordingTabEmpty && (
                    <RecordingTakes
                      project={project}
                      cell={cell}
                      cellRef={cellRef}
                      linkedTakes={linkedTakes}
                      ttsSettings={ttsSettings}
                      voiceFromText={!audioOnlyLane}
                      cellText={visibleTranslated}
                      editable={editable}
                      username={username}
                      targetLang={activeLane || undefined}
                      session={rowSession}
                      onOpenRecording={onOpenRecording}
                      onUseAsCellText={(transcript) => handleEditorCommit({ value: transcript, valueHtml: transcript })}
                      onCommitted={onCellCommitted}
                      onLastTakeRemoved={onLastTakeRemoved}
                    />
                  )}
                  {recordingTabEmpty && (
                    <div className="flex flex-col items-center gap-3 py-4 text-center">
                      <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-muted/40 text-muted-foreground/50">
                        <Mic className="h-5 w-5" />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t("editor.audio.noAudioYet")}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <Button
                          type="button"
                          variant="default"
                          onClick={() => onOpenRecording?.(cell.id)}
                          disabled={!editable || !onOpenRecording}
                        >
                          <Mic className="h-3 w-3" />
                          {t("editor.audio.recordShort")}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ),
            },
            {
              value: "issues",
              icon: <AlertTriangle className="h-3 w-3" />,
              label: t("editor.expansion.issues"),
              attentionDot:
                cellInfractions.length > 0
                  ? hasMajorInfraction
                    ? "red"
                    : "amber"
                  : undefined,
              disabled: cellInfractions.length === 0 && waivedInfractions.length === 0,
              renderContent: () => (
                <CellIssuesTab
                  activeInfractions={cellInfractions}
                  waivedInfractions={waivedInfractions}
                  ruleMap={ruleMap}
                  editable={editable}
                  onOpenRule={handleOpenRuleCard}
                  onWaive={handleWaive}
                  onUnwaive={handleUnwaive}
                />
              ),
            },
            // Metadata — untranslated import columns (DCS TSV supportReference/
            // quote/occurrence/tags, OBS image attachments). Only offered when
            // the cell actually carries a non-empty metadata bucket.
            ...(hasCellMetadata(cell.metadata)
              ? [
                  {
                    value: "metadata",
                    icon: <Braces className="h-3 w-3" />,
                    label: t("editor.expansion.metadata"),
                    renderContent: () => (
                      <CellMetadataTab
                        metadata={cell.metadata as Record<string, unknown>}
                        projectId={project.id}
                      />
                    ),
                  },
                ]
              : []),
            ...(hasInlineTools ? [{
              value: "tools",
              icon: <Blocks className="h-3 w-3" />,
              label: t("extensions.inline.tab"),
              renderContent: () => <InlineToolsTab fileId={cell.fileId} cellId={cell.id} />,
            }] : []),
        ]
        const panel = (
          <CellExpansion
            open
            presentation={detailOpen ? "modal" : "inline"}
            tab={expansionTab}
            onTabChange={setExpansionTab}
            // In the modal the dialog owns closing (its X, Esc, the backdrop),
            // so the panel must not draw a second close affordance.
            onClose={detailOpen ? undefined : () => setExpanded(false)}
            tabs={detailTabs}
          />
        )
        if (detailOpen) {
          return (
            <CellDetailDialog
              open
              cellRef={cellRef}
              onClose={onCloseCellDetail}
              onPrev={() => onStepCellDetail(-1)}
              onNext={() => onStepCellDetail(1)}
              hasPrev={detailHasPrev}
              hasNext={detailHasNext}
            >
              {panel}
            </CellDetailDialog>
          )
        }
        return (
          <div className="ps-[3.75rem] pe-4 pb-2">
            {panel}
          </div>
        )
      })()}

      {openRuleId && (() => {
        // AQU-1740: `partitionInfractions` can split one rule across an active
        // and a waived infraction, so match on the CLICKED finding first — a
        // blot the reviewer already accepted must open its waived entry (which
        // offers "un-waive"), not the active one next to it.
        const candidates = [...cellInfractions, ...waivedInfractions].filter(
          (i) => i.ruleId === openRuleId,
        )
        const openMatchHash = openCard?.matchHash
        const inf =
          (openMatchHash
            ? candidates.find((i) =>
                i.spans.some((sp) => spanMatchHash(sp) === openMatchHash),
              )
            : undefined) ?? candidates[0]
        const rule = ruleMap.get(openRuleId)
        if (!inf || !rule) return null
        return (
          <ViolationToast
            open
            onOpenChange={(next) => {
              if (!next) closeRuleCard(cell.id)
            }}
            infraction={inf}
            matchHash={openMatchHash}
            ruleName={translateRuleName(rule, t)}
            waivers={cell.waivers ?? []}
            onOpenRule={(ruleId) => {
              closeRuleCard(cell.id)
              onInfractionClick?.(ruleId)
            }}
            onWaive={handleWaive}
            onUnwaive={handleUnwaive}
          />
        )
      })()}

      {/* AQU-664: hover ("wave over") preview of a violation blot's rule
          explanation. Non-interactive and separate from the click toast — it
          appears on mouse-in and dismisses on mouse-out (see handleRuleHover /
          TranslatedEditor's blot hover handlers). Suppressed while the click
          toast is open so the two never stack. */}
      {hoveredRule && !openRuleId && (() => {
        const inf = blotInfractions.find((i) => i.ruleId === hoveredRule.ruleId)
        const rule = ruleMap.get(hoveredRule.ruleId)
        if (!inf || !rule) return null
        return (
          <Popover open>
            <PopoverContent
              anchor={hoveredRule.anchor}
              sideOffset={6}
              initialFocus={false}
              finalFocus={false}
              className="pointer-events-none w-72 space-y-1 p-3 text-sm"
            >
              <div className="font-medium">{translateRuleName(rule, t)}</div>
              <p className="text-xs text-muted-foreground">{formatInfractionReason(inf, t)}</p>
            </PopoverContent>
          </Popover>
        )
      })()}

      {/* p1-paragraph-ui-wiring (Task 3): confirm before drafting the whole
          paragraph group as one unit. Always confirms — no per-preference
          opt-out exists for this action (unlike the single-cell Replace
          confirm above). */}
      {onCompleteParagraph && (
        <RowParagraphDraftConfirmDialog
          open={showParagraphConfirm}
          totalCount={paragraphGroupSize ?? 0}
          draftableCount={paragraphDraftableCount ?? paragraphGroupSize ?? 0}
          onConfirm={() => {
            setShowParagraphConfirm(false)
            onCompleteParagraph(cell.id)
          }}
          onCancel={() => setShowParagraphConfirm(false)}
        />
      )}

      <RowAddFootnoteDialog
        open={addFootnoteOpen}
        defaults={addFootnoteDefaults}
        onOpenChange={(open) => {
          setAddFootnoteOpen(open)
          if (!open) pendingFootnoteAnchorRef.current = null
        }}
        onAdd={handleAddFootnote}
      />

    </div>
  )
}

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { errorText } from "@/lib/errors/user-error"

// ---------------------------------------------------------------------------
// p1-paragraph-ui-wiring (Task 3) — ParagraphDraftConfirmDialog
// ---------------------------------------------------------------------------
// Confirm dialog shown before the "Draft paragraph" rail button fans a single
// model call out across every cell in the paragraph group. Unlike
// GenerateOverwriteDialog there is no "don't ask again" opt-out — a bulk,
// multi-cell action always confirms.
//
// Coordinator adjudication: the copy must stay truthful when some of the
// group is already validated (and therefore skipped, per
// completeParagraph's skip-validated-cells guard) — it must never claim a
// count that doesn't match what will actually happen.
// ---------------------------------------------------------------------------

interface ParagraphDraftConfirmDialogProps {
  open: boolean
  /** Full paragraph group size (draftable + already-validated). */
  totalCount: number
  /** Non-validated cell count that will actually be sent to the model. */
  draftableCount: number
  onConfirm: () => void
  onCancel: () => void
}

export function ParagraphDraftConfirmDialog({
  open,
  totalCount,
  draftableCount,
  onConfirm,
  onCancel,
}: ParagraphDraftConfirmDialogProps) {
  const t = useT()
  const description = draftableCount === totalCount
    ? t("editor.paragraph.confirmAll", { total: totalCount })
    : t("editor.paragraph.confirmPartial", { draftable: draftableCount, total: totalCount })

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onCancel() }}>
      <DialogContent aria-labelledby="paragraph-draft-title" aria-describedby="paragraph-draft-desc">
        <DialogHeader>
          <DialogTitle id="paragraph-draft-title">{t("editor.paragraph.confirmTitle")}</DialogTitle>
          <DialogDescription id="paragraph-draft-desc">
            {description}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button onClick={onConfirm}>
            {t("editor.paragraph.confirmAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
