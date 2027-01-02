import { useAccountAnalytics } from "@/hooks/useAccountAnalytics"
// Floating action bar that appears whenever the user has multi-selected
// cells. Surfaces bulk Translate / Validate / Generate Audio / Both.
//
// Synth uses the project's default voice; per-voice generation and the voice
// library live in the Voice Studio.

// Phase 2c-gamma: bulk synth + Y.Doc-driven validate are gone. The
// selection bar still surfaces the count + Translate (via completeBatch,
// which now drives the LLM stream without writing the result back) so the
// multi-select UX stays useful. Validate and Speak/Translate+Speak are
// disabled until the audio-attachment + validate-via-events grammars land.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { recordGroup, type StepInput } from "@/lib/history/history"
import { ArrowDownToLine, AudioLines, Copy, Languages, Play, Sparkles, Trash2, Wand2, X } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Spinner } from "@/components/ui/spinner"
import type { CellData } from "@/hooks/useCells"
import { type CellStore, readAtVersion, useCellIds, useCellStoreVersion } from "@/hooks/useActiveCellStore"
import type { OrderedBy, ProjectRecord } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { InfoNote } from "@/components/ui/info-note"
import { OverflowMenu, type OverflowMenuItem } from "@/components/OverflowMenu"
import { useToolbarOverflow } from "@/hooks/useToolbarOverflow"
import { cn } from "@/lib/utils"
import { clearSelection, useSelectedIds } from "@/lib/audio/selection"
import { cellTextForDisplay, effectiveSourceText } from "@/lib/cell-text"
import { chapterOfReference, formatSelectionCopy, writeFormattedSelection } from "@/lib/editor/selection-copy"
import { emitCellValidate, emitCellUnvalidate, emitCellAudioValidate, emitCellAudioUnvalidate } from "@/lib/sync/events-emit"
import { useAudioValidationCommit } from "@/lib/audio/audio-validation-commit"
import { isBulkAudioValidatableByMe, isBulkAudioUnvalidatableByMe } from "@/lib/review/bulk-audio-validation"
import { fileHasAudio as fileHasAnyAudio } from "@/lib/audio/file-has-audio"
import { linesPlaybackStopsAt, startQueue, useProgrammeFilm } from "@/lib/audio/play-queue"
import { isVisibleCell } from "@/lib/cells/hidden"
import { filmOverRun, type ProgrammeTrackOptions } from "@/lib/timeline/programme"
import { mergeCellsWithAudio } from "@/hooks/useFileAudioAttachments"
import type { OpenLines } from "@/lib/audio/live-line"
import { BatchVoiceDialog } from "@/components/voice/BatchVoiceDialog"
import { audioEntryFromCell, audioValidationTakes, myTakeVote, type MyTakeVote } from "@/lib/audio/audio-validation-permissions"
import { audioVoteStepData } from "@/lib/history/audio-vote-step"
import type { LinkedTake } from "@/lib/audio/linked-takes"
import { canPerform } from "@/lib/sync/role-policy"
import { isBulkValidationEligible } from "@/lib/review/review-eligibility"
import { isBulkValidatableByMe } from "@/lib/review/bulk-validation"
import { isOwnTextEdit, textValidationScope } from "@/lib/review/text-validation-policy"
import { isInMemberScope, type MemberScope } from "@/lib/sync/member-scopes"
import { shownTargetEventId } from "@/lib/sync/target-commit-parent"
import { useT } from "@/lib/i18n/I18nProvider"
import { categorizeAiError, type ErrorCategory } from "@/lib/audio/ai-error"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { useFormat } from "@/lib/i18n/format"
import {
  batchValidateSkipClauses,
  batchValidateTelemetry,
  batchValidateToast,
  noPermissionMessage,
  summarizeBatchValidate,
} from "@/lib/review/batch-validate-summary"
import { lineName, lineNumber, lineReference, readLineNumbering } from "@/lib/cells/line-name"
import { createEditorStructureCache } from "@/lib/editor-structure-cache"
import { BATCH_VALIDATE_ATTEMPTED } from "@/lib/event-names"
import { showBulkValidateToast, type BulkRepetitionOutcome, type UseRepetitionValidation } from "@/hooks/useRepetitionValidation"
import { enqueueTakeRemovals, type TakeRemoval } from "@/lib/audio/take-actions"
import { notifyAudioAttachmentsChanged } from "@/lib/audio/audio-attachments-bus"
import { slotSelections } from "@/lib/sync/cell-audio-read-types"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

/** "Voice together" failures whose usual body speaks of ONE line, in the
 *  words that fit the several lines this action voices. */
/** Lines the partial "Validate text" hover names before "and N more". */
const PARTIAL_REFS_SHOWN = 8

const VOICE_TOGETHER_ENGINE_BODY: Partial<Record<ErrorCategory, MessageKey>> = {
  "hosted-tts-not-configured": "editor.selection.voiceTogetherInworldNotConfigured",
  "hosted-tts-failed": "editor.selection.voiceTogetherInworldFailed",
}

interface Props {
  project: ProjectRecord
  cellStore: CellStore
  session: FrontierSession | null
  username: string
  /**
   * AQU-538/AQU-633: the active target lane. Bulk validate/unvalidate must
   * carry it as `targetLang` so the events land on the correct lane's chain
   * slot and pass the sync-worker's lane-scope gate — matching the single-cell
   * path (EditorTable.emitValidationChange) and ProjectWorkspace.runBatchValidate.
   * `''` = default lane and is omitted on the wire by the emit helpers.
   */
  activeLane: string
  /**
   * AQU-633: the current user's own lane/file scopes (empty = unscoped). Bulk
   * validate/unvalidate skip cells outside these scopes so a scoped member
   * never fires a guaranteed-403; the server stays authoritative.
   */
  myScopes: MemberScope[]
  /**
   * AQU-490: the file's audio, so bulk validation can see the takes. The
   * selection reads cells straight from the store, which never carry
   * attachments — without this the audio action would find nothing to do on
   * every file, silently.
   */
  audioByCellId?: Parameters<typeof mergeCellsWithAudio>[1]
  /**
   * The heard lines performing each subtitle line, in a dubbing file — where
   * the takes of the selected lines actually live (Sam, 2026-09-30). Without
   * it a selection of subtitle lines found no takes at all.
   */
  linkedTakesByCell?: ReadonlyMap<string, readonly LinkedTake[]>
  /** AQU-2924: reads a line as it is now, for Generate voice's later lines. */
  openLines?: OpenLines
  completeSingle?: (cell: CellData) => Promise<boolean> | void
  completeBatch?: (cells: CellData[]) => Promise<void> | void
  /** Audio mode surfaces "Voice together" instead of Translate/Validate. */
  audioMode?: boolean
  /**
   * What Play, Play all and Space play on this file (the workspace's
   * `playbackCells`). Sam, Nov 12: on a file with a linked film, "Play
   * selected" plays its lines as a run of these, so the film follows it.
   */
  playbackLines?: CellData[]
  /** The file follows its recordings, and the added tracks laid in with its
   *  lines: what the strip is handed (`freeTiming`, `programmeTracks`), so
   *  the "Play selected" count is the queue's answer for this file. */
  freeTiming?: boolean
  programmeTracks?: ProgrammeTrackOptions
  /**
   * Review of the Dec 8 pass (q273): a timed file played on the virtual clock
   * (no film, no recording) plays Play selected on that clock, as Play all
   * plays it: `lines` are the lines on it, `play` runs the chosen ones there.
   * Absent where the clock does not drive.
   */
  clockRun?: { lines: ReadonlySet<string>; play: (ids: readonly string[]) => void } | null
  /**
   * Media redesign slice 2 (P2.3): the language delivers Audio and no text, so
   * the text actions (AI translate, validate text, harmonize) and the voices
   * generated FROM text ("Voice together", "Generate voice") leave the bar,
   * and the audio validation pair is always offered.
   */
  audioOnlyLane?: boolean
  /**
   * The open file's order, as the editor table reads it, so the toolbar can
   * name a line by the number in the table's # column.
   */
  orderedBy?: OrderedBy
  mediaLayer?: boolean
  /** Synthesize the selected cells as one continuous clip + slice per cell. */
  onVoiceTogether?: (cells: CellData[]) => Promise<void> | void
  /**
   * AQU-186: called when the user clicks "Harmonize…" on the selection bar.
   * Receives the subset of selected cells that have at least one active
   * fix-review proposal. The parent opens FixReviewPanel in multi-cell scope.
   * Optional — when absent the button is not rendered.
   */
  onHarmonize?: (cells: CellData[]) => void
  /**
   * AQU-186: whether the current user has the harmonize_min_role.
   * When false, the button is disabled (server is still authoritative).
   */
  canHarmonize?: boolean
  /**
   * COMEANDSEE slice 1 (board 80 C): on a Dub file, fill the selected empty
   * lines from their linked subtitles. `countPullLinked` says how many of the
   * selected lines it would fill; the button shows only when that is above 0.
   * Both absent everywhere else.
   */
  onPullLinked?: (cells: CellData[]) => void
  countPullLinked?: (cells: CellData[]) => number
  /**
   * AQU-616: called right after a bulk validate/unvalidate enqueues its events,
   * so the parent can flush the outbox immediately + revalidate. Without this,
   * bulk validations sit in the outbox until the periodic ~5s flusher drains
   * them, so the "Queued → Synced" confirm lags for seconds even though the
   * icon updates optimistically. Every other validate path already flushes on
   * commit; this closes that gap.
   */
  onValidationCommitted?: () => void
  /**
   * AQU-1486: asks what the selection's repetitions get (fill only, or fill
   * and validate) before "Validate text" writes, and plans the fills. Absent
   * = repetitions are left alone, as before.
   */
  prepareBulkRepetitions?: UseRepetitionValidation["prepareBulkRepetitions"]
  /**
   * AQU-1486 / AQU-2177: the run's one report — the dialog naming the repeated
   * rows it reached, or the summary toast with their note and Undo when it
   * reached none. Absent = the plain summary toast.
   */
  reportBulkRepetitions?: UseRepetitionValidation["reportBulk"]
}

type Running =
  | { kind: "idle" }
  | { kind: "translate" }
  | { kind: "validate" }
  | { kind: "voice" }
  | { kind: "validate-audio" }

/** Question 151 review: the chosen rows a run of chosen lines is handed,
 *  following the recordings: those Play plays (`lines`), and any other with
 *  an audio attachment of its own (`linesPlaybackStopsAt` decides about it). */
function runRows(chosen: CellData[], lines: readonly CellData[]): CellData[] {
  const plays = new Set(lines.map((c) => c.id))
  const kept = chosen.filter((c) => plays.has(c.id) || Object.values(c.attachments ?? {}).some((a) => a?.type === "audio"))
  return kept.length === chosen.length ? chosen : kept
}

export function SelectionBar({ project, cellStore, session, username, activeLane, myScopes, audioByCellId, linkedTakesByCell, openLines, completeBatch, audioMode, playbackLines, freeTiming = false, programmeTracks, clockRun = null, audioOnlyLane = false, orderedBy, mediaLayer = false, onVoiceTogether, onHarmonize, canHarmonize = true, onPullLinked, countPullLinked, onValidationCommitted, prepareBulkRepetitions, reportBulkRepetitions }: Props) {
  const analytics = useAccountAnalytics()
  const t = useT()
  // AQU-1503: skip clauses join the way a list is written in the reader's
  // language rather than with a hardcoded separator.
  const { list: formatLocaleList } = useFormat()
  const selected = useSelectedIds()
  const cellStoreVersion = useCellStoreVersion(cellStore)
  const [running, setRunning] = useState<Running>({ kind: "idle" })
  // AQU-1722: the generate-voice dialog. It owns the voice choice, the
  // skip/overwrite decision and the cost estimate; this bar only opens it.
  const [voiceBatchOpen, setVoiceBatchOpen] = useState(false)
  // AQU-3006: the confirmation dialog for bulk audio delete.
  const [deleteAudioConfirmOpen, setDeleteAudioConfirmOpen] = useState(false)
  const commitAudioValidation = useAudioValidationCommit(session?.jwt ?? null)

  useEffect(() => {
    if (selected.size === 0) return
    const onKey = (e: KeyboardEvent) => {
      // Don't steal Esc when the user is typing/editing — those handlers run
      // first and clear focus naturally. Only act when no editable element
      // is focused.
      if (e.key !== "Escape") return
      // Esc in the More menu (question 130) only closes the menu.
      if (e.defaultPrevented) return
      const ae = document.activeElement
      if (e.target instanceof Element && e.target.closest('[role="menu"]')) return
      const editing = ae instanceof HTMLElement &&
        (ae.isContentEditable || ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")
      if (editing) return
      clearSelection()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [selected.size])

  // The editor's own numbering (the # column), so a line without a reference
  // can still be named the way the reader sees it.
  const fileCellIds = useCellIds(cellStore, orderedBy, mediaLayer)
  const structureCache = useMemo(() => createEditorStructureCache(), [cellStore])
  const readNumbering = useCallback(
    () => readAtVersion(cellStoreVersion, () => readLineNumbering(cellStore, fileCellIds, structureCache)),
    [cellStore, cellStoreVersion, fileCellIds, structureCache],
  )

  const selectedCells = useMemo(() => {
    return readAtVersion(cellStoreVersion, () => {
      const cells = cellStore.getCellsByIds(selected)
      const order = new Map(fileCellIds.map((id, index) => [id, index]))
      cells.sort((a, b) =>
        (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER))
      return cells
    })
  }, [cellStore, cellStoreVersion, fileCellIds, selected])

  // Copy reads the cells, not the mounted rows, so a chapter pastes in full.
  // Document order, verse number from the # column, one paragraph per line.
  const copyPayload = useCallback((side: "source" | "target") => {
    const numbering = readNumbering()
    return formatSelectionCopy(selectedCells.map((cell) => {
      const raw = side === "source" ? effectiveSourceText(cell) : cell.translated
      const chapter = chapterOfReference(cell.group) ?? chapterOfReference(cell.globalReferences?.[0])
      return {
        number: lineNumber(cell, numbering),
        chapter: chapter?.key ?? null,
        chapterLabel: chapter?.label ?? null,
        text: cellTextForDisplay(raw),
      }
    }))
  }, [readNumbering, selectedCells])
  const sourceCopy = useMemo(() => copyPayload("source"), [copyPayload])
  const targetCopy = useMemo(() => copyPayload("target"), [copyPayload])
  const onCopySide = useCallback((side: "source" | "target") => {
    const payload = side === "source" ? sourceCopy : targetCopy
    if (!payload.text) return
    void writeFormattedSelection(payload).then(() => {
      toast.add({
        type: "success",
        title: t(side === "source" ? "editor.selection.copiedSource" : "editor.selection.copiedTarget"),
      })
    }, () => {
      toast.add({ type: "error", title: t("editor.selection.copyFailed") })
    })
  }, [sourceCopy, targetCopy, t])

  const missingCount = useMemo(
    () => selectedCells.filter((c) => !c.translated.trim() && c.original?.trim()).length,
    [selectedCells],
  )
  // AQU-1571: the project's minimum role and named-validator list, which the
  // server enforces on every text vote. A reader they exclude can validate
  // nothing here, so the count is zero and the button says why.
  const textScope = textValidationScope(project, {
    roleLevel: project.syncRole?.level ?? null,
    username,
  })
  const textScopeCanValidate = textScope.canValidate
  // Which rule shut the reader out: "your role" is wrong advice for someone
  // the named-validator list leaves out, whose role is fine.
  const noPermissionReason = textScope.reason === "allowlist" ? "allowlist" : "role"
  const allowSelfValidation = project.allowSelfValidation
  const validatableCount = useMemo(
    // AQU-490: shared with ProjectWorkspace.runBatchValidate, which used to
    // apply neither of these two guards.
    () => !textScopeCanValidate ? 0 : selectedCells.filter((c) =>
      isBulkValidatableByMe(c, username, myScopes, activeLane, { allowSelfValidation }),
    ).length,
    [selectedCells, username, myScopes, activeLane, allowSelfValidation, textScopeCanValidate],
  )
  const unvalidatableCount = useMemo(
    () => selectedCells.filter(
      (c) => c.translated.trim() && c.activeValidators.includes(username),
    ).length,
    [selectedCells, username],
  )
  // When nothing is validatable, explain the actual reason. Priority:
  // out-of-scope (the one the reader cannot resolve) → their own latest change
  // → everything already validated by them → cells still lacking a translation.
  const validateDisabledReason = useMemo(() => {
    if (validatableCount > 0) return null
    if (!textScopeCanValidate) return noPermissionMessage({ noPermissionReason }, t)
    // AQU-633: cells eligible + not-yet-mine but blocked only by scope.
    const outOfScope = selectedCells.filter(
      (c) =>
        isBulkValidationEligible(c) &&
        !c.activeValidators.includes(username) &&
        !isInMemberScope(myScopes, c.fileId, activeLane),
    ).length
    if (outOfScope > 0) {
      return t("editor.selection.validateOutOfScope")
    }
    const alreadyMine = selectedCells.filter(
      (c) => isBulkValidationEligible(c) && c.activeValidators.includes(username),
    ).length
    const needTranslation = selectedCells.filter((c) => !c.translated.trim()).length
    // AQU-1571: lines whose latest change is the reader's own, on a project
    // that wants someone else to validate them.
    const isOwnEdit = (c: CellData) =>
      Boolean(c.translated.trim()) &&
      Boolean(c.targetEventId) &&
      !c.activeValidators.includes(username) &&
      isOwnTextEdit(c, username, allowSelfValidation)
    const ownEdits = selectedCells.filter(isOwnEdit).length
    if (alreadyMine > 0 && ownEdits === 0 && needTranslation === 0) {
      return t("editor.selection.validateAllMine")
    }
    // "These cells are yours" only when every selected line is. In a mixed
    // selection that sentence is false for the rest.
    if (ownEdits > 0 && ownEdits === selectedCells.length) return t("editor.selection.validateOwnEdits")
    if (ownEdits > 0) return t("editor.selection.validateOwnEditsSome")
    if (needTranslation > 0) return t("editor.selection.validateNeedTranslation")
    return t("editor.selection.validateNothingEligible")
  }, [validatableCount, selectedCells, username, myScopes, activeLane, allowSelfValidation, textScopeCanValidate, noPermissionReason, t])
  // When the click would sign off only part of the selection, the hover says
  // which lines and why it leaves the rest. A badge of 3 on ten selected lines
  // used to explain itself only in the toast after the click (Sam,
  // 2026-10-03). Built from the same summary the click runs, so the two
  // cannot disagree.
  const validatePartialTooltip = useMemo(() => {
    if (validatableCount === 0) return null
    const summary = summarizeBatchValidate(selectedCells, {
      username,
      myScopes,
      activeLane,
      hasTarget: Boolean(project.id),
      canValidate: textScopeCanValidate,
      noPermissionReason,
      allowSelfValidation,
    })
    if (summary.outcome !== "partial") return null
    const count = summary.validatable.length
    const total = selectedCells.length
    const signedOff = new Set(summary.validatable)
    const lines = selectedCells.filter((c) => signedOff.has(c))
    // Lines go by their references ("GEN 1:1") when every one has one, else by
    // the table's # column ("rows 4, 5 and 10", Sam's ask), else unnamed rather
    // than half-named: a heading has no number.
    // The same pieces `nameCell` below joins (src/lib/cells/line-name.ts).
    const numbering = readNumbering()
    const refs = lines.map((c) => lineReference(c, numbering))
    const numbers = lines.map((c) => lineNumber(c, numbering))
    const names = refs.every((ref): ref is string => Boolean(ref))
      ? { key: "editor.selection.validatePartialNamed" as const, items: refs as string[] }
      : numbers.every((n): n is string => n !== null)
        ? { key: "editor.selection.validatePartialRows" as const, items: numbers as string[] }
        : null
    const shown = names && names.items.length > PARTIAL_REFS_SHOWN
      ? [
        ...names.items.slice(0, PARTIAL_REFS_SHOWN - 1),
        t("editor.selection.validatePartialMoreRefs", { count: names.items.length - (PARTIAL_REFS_SHOWN - 1) }),
      ]
      : names?.items
    // Two sentences, as text: the bar's (i) shows them as two lines, and the
    // More menu's (i) as one paragraph (question 130).
    return [
      names && shown
        ? t(names.key, { count, total, refs: formatLocaleList(shown, { type: "conjunction" }) })
        : t("editor.selection.validatePartial", { count, total }),
      t("editor.selection.validatePartialSkips", {
        count: summary.skippedTotal + summary.cappedOut,
        reasons: formatLocaleList(batchValidateSkipClauses(summary, t)),
      }),
    ] as const
  }, [validatableCount, selectedCells, username, myScopes, activeLane, project.id, textScopeCanValidate, noPermissionReason, allowSelfValidation, t, formatLocaleList, readNumbering])
  const allHaveTranslation = selectedCells.length > 0 && selectedCells.every((c) => c.translated.trim())
  const voiceableCount = useMemo(
    () => selectedCells.filter((c) => c.type !== "paratext" && c.translated.trim()).length,
    [selectedCells],
  )

  // AQU-1722: the selection with its audio merged in, so the generate-voice
  // dialog can see which lines already carry a generated take. Cells come out
  // of the store without attachments, so without this the skip/overwrite
  // choice would never appear and every line would look un-voiced.
  const selectedCellsWithAudio = useMemo(
    () => (audioByCellId ? mergeCellsWithAudio(selectedCells, audioByCellId) : selectedCells),
    [selectedCells, audioByCellId],
  )

  // AQU-2123: the selection in the order the TABLE shows it. `getCellsByIds`
  // preserves the order of the ids it is handed, and the selection set is in
  // the order the user picked the lines — so shift-clicking verse 10 and then
  // verse 2 would otherwise play 10 before 2. A range run is "verses 2 to 10",
  // never "the order I happened to click".
  //
  // AQU-2503: less the hidden lines. The workspace hands the queue no hidden
  // line, and a lead with "Show hidden cells" on can select across them. A
  // hidden line is not a silent one: the silent ones still go (below).
  const playbackRange = useMemo(() => {
    const rank = new Map(fileCellIds.map((id, i) => [id, i]))
    return selectedCellsWithAudio.filter(isVisibleCell).sort(
      (a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    )
  }, [selectedCellsWithAudio, fileCellIds])
  // The lines a range run will actually sound. The queue skips a selected line
  // with no audio and carries on, so this is a count for the button's badge and
  // the has-anything-to-play test — not a filter on what is handed to the queue
  // (dropping the silent lines would be the same run, one highlight short).
  //
  // Sam, Nov 12 (question 44), and its review: the run "Play selected" starts
  // (`selectionRun`, below) and the chosen lines it stops at, as the queue
  // decides them (play-queue's `linesPlaybackStopsAt`), so "Play selected 3"
  // plays 3. On a file with a linked film a line nobody has recorded counts:
  // the film is its to play; a line laid out past the film's end does not.
  // The workspace's word about the film is read here so the count follows it.
  // The check of the q44 fixes (Nov 12): so are the timing and tracks the bar
  // is handed, and the stops are worked out again only when one of them, or
  // the lines, change. Question 151 (Sam, Nov 29): never "Skip lines with
  // nothing to play" — Play selected plays every chosen line, one with nothing
  // to hear in silence (the queue's `runSkipsSilentLines`), so it is asked
  // as if the setting were off.
  const film = useProgrammeFilm()
  const ask = useMemo(
    () => ({ freeTiming, ...(programmeTracks ? { tracks: programmeTracks } : {}), film, skipSilent: false }),
    [freeTiming, programmeTracks, film],
  )
  // The second check (Nov 13), NOTE 2: the lines Play plays are laid out only
  // when it can be asked, a film behind them and something chosen in the
  // Media view; not again for every click.
  const anyChosen = audioMode === true && playbackRange.length > 0
  const filmCovers = useMemo(
    () => playbackLines != null && filmOverRun(film, playbackLines.map((c) => c.id)).coverSec > 0,
    [playbackLines, film],
  )
  // Sam, Nov 27 (AQU-2798): following the recordings with Split into
  // milestones on, the milestone is a window onto the film's clock, laid out
  // from its start (`programmeTracks.originSec`). A run of chosen lines inside
  // it is a run of its lines too, film or not, so each chosen line plays where
  // it sits there and the playhead (and any film) jumps between them; laid
  // back to back they would all start at the milestone's start.
  // (Its start is given, 0 too, whenever a milestone is the window.)
  const inWindow = freeTiming === true && programmeTracks?.originSec != null
  const fileStops = useMemo(
    () => (anyChosen && (filmCovers || inWindow) && playbackLines ? linesPlaybackStopsAt(playbackLines, ask) : null),
    [anyChosen, filmCovers, inWindow, playbackLines, ask],
  )
  // On a film file it is a run of the lines Play plays when every chosen line
  // on the timeline is among them (the check of the q44 fixes, Nov 12,
  // SHOULD B: none may be left out). A selection reaching past them (a book's other chapter) is a
  // run of the chosen lines on their own, as on a file with no film: the
  // queue keeps the film out of such a run (N9).
  const selectionRun = useMemo(() => {
    if (!anyChosen) return { cells: playbackRange, only: null, stopCount: 0, clock: false }
    // On the virtual clock, every chosen line plays for its whole time, one
    // with nothing to hear in silence (q151), so each one counts.
    if (clockRun && playbackRange.every((c) => clockRun.lines.has(c.id))) {
      return { cells: playbackRange, only: null, stopCount: playbackRange.length, clock: true }
    }
    if (playbackLines && fileStops && (film || inWindow)) {
      // The second check (Nov 13), NOTE 3: asked only of the chosen rows on
      // the timeline (the film's word names every line it draws, in every
      // chapter). A row it does not draw, a chapter heading while "Count
      // headings" is off or an unrecorded hidden line, cannot play anyway.
      // Membership by a Set (N11). Where the run starts is the queue's to
      // say: its first chosen stop, in the order it plays them.
      const inList = new Set(playbackLines.map((c) => c.id))
      // With no film, every chosen row counts: one outside the milestone's
      // lines makes it a run of the chosen lines on their own, none dropped.
      const onTimeline = playbackRange.filter((c) => (film ? film.cellIds.has(c.id) : true)).map((c) => c.id)
      if (onTimeline.length > 0 && onTimeline.every((id) => inList.has(id))) {
        const only = new Set(onTimeline)
        return { cells: playbackLines, only, stopCount: onTimeline.filter((id) => fileStops.has(id)).length, clock: false }
      }
    }
    // Question 151 review: following the recordings, a chosen row with nothing
    // to hear is played in silence only when it is one of the lines Play plays
    // (`playbackLines`) — not a chapter heading the timeline leaves out while
    // "Count headings" is off, nor a subtitle row of a file that plays its
    // heard lines. A row with audio of its own is handed on as before.
    const cells = freeTiming && playbackLines ? runRows(playbackRange, playbackLines) : playbackRange
    return { cells, only: null, stopCount: linesPlaybackStopsAt(cells, { ...ask, film: null }).size, clock: false }
  }, [anyChosen, playbackRange, playbackLines, fileStops, film, inWindow, ask, freeTiming, clockRun])
  const playableSelectedCount = selectionRun.stopCount
  // Question 59: the run has something to play when the queue stops at any
  // of its lines, the Play button's own question (`linesPlaybackStopsAt`).
  // Question 151: following the recordings, unrecorded lines play in silence
  // for their time whatever "Skip lines with nothing to play" says, so a
  // selection of them can be played (and is counted: "Play selected 3" plays 3).
  const canPlaySelected = playableSelectedCount > 0

  /**
   * AQU-2123: play the chosen lines back to back, hands-free, and STOP after
   * the last one — the Chinese Lg Project team leads' way of reviewing a
   * recorded range (verses 2-10) without clicking every line's own play.
   *
   * `snapshot: true` is what bounds the run to the chosen lines, and it is
   * doing three jobs:
   *   - ProjectWorkspace's `onQueueRanOut` listener ignores a snapshot context,
   *     so a range run does NOT roll on into the next chapter the way "Play
   *     all" deliberately does;
   *   - `updateQueueCells` refuses to clobber a snapshot context's cells, so
   *     the playback bar's keep-cells-fresh effect cannot swap the whole file
   *     back in and march the run past verse 10. A line hidden or removed
   *     during the run still leaves it, as from Play all (AQU-2503);
   *   - following the source, the queue jumps from the end of one chosen
   *     line's part of the recording to the start of the next chosen line's,
   *     so the lines in between are not heard (AQU-2579; Play all plays gaps
   *     through).
   * It also keeps the file-wide playhead from being yanked to the left edge
   * (`progOwnsProgressClock`). One line chosen is the same run, one line long
   * (a line's own play button no longer starts a snapshot, AQU-1758).
   */
  //
  // Sam, Nov 12 (question 44): on a file with a linked film behind the lines
  // Play plays, the chosen lines are played as a run of those lines
  // (`PlayContext.only`): on the file's clock, so the film follows it, shown
  // and heard, stepping over the lines not chosen and stopping at the end of
  // the last one. Anywhere else, as before.
  const onPlaySelected = useCallback(() => {
    if (!session?.jwt) return
    const { cells, only, clock } = selectionRun
    if (clock && clockRun) {
      clockRun.play(cells.map((c) => c.id))
      return
    }
    // Question 151: a chosen line with nothing to hear lasts as long as the
    // timeline draws it, its words at the file's reading pace (`paceLines`).
    startQueue(only
      ? { cells, projectId: project.id, session, only }
      : { cells, projectId: project.id, session, snapshot: true, ...(playbackLines ? { paceLines: playbackLines } : {}) }, 0, true)
  }, [selectionRun, project.id, session, playbackLines, clockRun])

  // AQU-1722: a line's name the way the reader sees it — its reference, else
  // the table's # column, else nothing. The same rule the partial-validate
  // hover uses, so one line is named identically wherever it is mentioned.
  const nameCell = useCallback(
    (cell: CellData): string =>
      lineName(cell, readNumbering(), {
        row: (label) => t("editor.line.rowName", { number: label }),
        empty: t("editor.line.emptyName"),
      }),
    [readNumbering, t],
  )
  // AQU-186: cells with at least one infraction or fix proposal — v1 minimum:
  // show affordance when ≥ 1 selected cell has a translated value (proxy for
  // "may have violations"; real infraction data wires in when worker lands).
  const harmonizableCount = useMemo(
    () => selectedCells.filter((c) => c.translated.trim()).length,
    [selectedCells],
  )
  const isBusy = running.kind !== "idle"
  const pullLinkedCount = useMemo(
    () => (countPullLinked ? countPullLinked(selectedCells) : 0),
    [countPullLinked, selectedCells],
  )

  /**
   * AQU-1459: the SAME permission `commitCompletedCells` applies, asked BEFORE
   * the model is called instead of after it answers. A validator (Reviewer)
   * passes the `cell.validate` check that keeps the whole bar on screen, so
   * Translate used to stay live for them: the click spent tokens on drafts the
   * commit then refused with "You do not have permission to commit target
   * cells". The header's Run completions / Complete all already gate on this
   * (`workspace-actions/registry.ts`); this is the affordance that did not.
   *
   * `canPerform` fails OPEN on an unknown role, so local/legacy projects with
   * no `syncRole` keep Translate — same convention as the suppression check
   * below. `project.syncRole` is re-read on every render, so a role downgrade
   * or lane grant that lands through the app's usual refresh takes effect here
   * without a reload.
   */
  const roleLevel = project.syncRole?.level ?? null
  const canCommitTarget = canPerform("target.cell.commit", roleLevel)

  // AQU-490: bulk AUDIO validation — a SEPARATE action beside the text one,
  // per Sam's ruling. Never merged: a reviewer signing off translations has
  // not listened to the recordings, and one button doing both would collect
  // sign-off nobody meant to give.
  /**
   * The selection's takes, split into what I can still give and what I can
   * take back. One pass, because both halves walk the same merged cells and
   * ask the same adapter — and because a second pass is how the two counts
   * would eventually disagree about the same take.
   */
  const { audioTakeTargets, audioRemoveTargets, audioHasAnyTake } = useMemo(() => {
    // `mine`: your vote as it stands — when it is the automatic one
    // (AQU-2733), Undo puts that back as it was (audioVoteStepData).
    const give: Array<{ fileId: string; cellId: string; audioId: string; mine: MyTakeVote }> = []
    const back: Array<{ fileId: string; cellId: string; audioId: string; mine: MyTakeVote }> = []
    if (!audioByCellId && !linkedTakesByCell) return { audioTakeTargets: give, audioRemoveTargets: back, audioHasAnyTake: false }
    let anyTake = false
    // A heard line performing two selected lines is one take, voted once.
    const seen = new Set<string>()
    // `row` is the selected line, whose file the viewer's scope is asked
    // about — an assignment is to the subtitle file, never to its hidden cue
    // sibling. `owner` is the cell the take lives on: the row itself, or a
    // heard line performing it.
    const visit = (row: CellData, owner: CellData) => {
      for (const take of audioValidationTakes(
        audioEntryFromCell(owner),
        project,
        { roleLevel: project.syncRole?.level ?? null, username },
        () => "",
      )) {
        const key = `${owner.id}|${take.audioId}`
        if (seen.has(key)) continue
        seen.add(key)
        anyTake = true
        const target = { fileId: owner.fileId, cellId: owner.id, audioId: take.audioId, mine: myTakeVote(take, username) }
        if (isBulkAudioValidatableByMe(row, take, username, myScopes, activeLane)) give.push(target)
        if (isBulkAudioUnvalidatableByMe(row, take, username, myScopes, activeLane)) back.push(target)
      }
    }
    const merged = audioByCellId ? mergeCellsWithAudio(selectedCells, audioByCellId) : selectedCells
    for (const cell of merged) {
      visit(cell, cell)
      for (const heard of linkedTakesByCell?.get(cell.id) ?? []) {
        if (heard.hasTake) visit(cell, heard.cell)
      }
    }
    return { audioTakeTargets: give, audioRemoveTargets: back, audioHasAnyTake: anyTake }
  }, [selectedCells, audioByCellId, linkedTakesByCell, myScopes, activeLane, project, username])

  /**
   * Does this FILE have audio at all? The pair's presence turns on this rather
   * than on the selection: Sam's ruling of 2026-09-22 is that the buttons never
   * disappear once you are working with audio, only enable and disable. Keying
   * on the selection is what made "Validate audio" vanish the moment you used
   * it — the very click that emptied it also hid the way back.
   *
   * A text-only file still shows only the text pair, so nothing grows two dead
   * buttons it can never use. The same rule draws the editor gutter's audio
   * column (AQU-1495), so the two can never disagree about a file.
   */
  const fileHasAudio = useMemo(
    () => fileHasAnyAudio(audioByCellId, linkedTakesByCell),
    [audioByCellId, linkedTakesByCell],
  )

  /**
   * AQU-3006: the active takes the user may delete across the selection, and
   * the count of validated takes for the confirmation warning.
   *
   * "Active take" means the selected audio id in each slot. Only cells where
   * the user holds `cell.audio.remove` permission are included; the rest are
   * counted as skipped so the confirmation can say so.
   */
  const { deleteAudioTargets, deleteAudioValidatedCount, deleteAudioSkippedCount } = useMemo(() => {
    const targets: TakeRemoval[] = []
    let validatedCount = 0
    let skippedCount = 0
    if (!audioByCellId && !linkedTakesByCell) {
      return { deleteAudioTargets: targets, deleteAudioValidatedCount: 0, deleteAudioSkippedCount: 0 }
    }
    const canRemove = canPerform("cell.audio.remove", project.syncRole?.level ?? null)
    const merged = audioByCellId ? mergeCellsWithAudio(selectedCells, audioByCellId) : selectedCells
    for (const cell of merged) {
      const entry = audioEntryFromCell(cell)
      if (!entry) continue
      const selections = slotSelections(entry)
      const selectedIds = Object.values(selections).filter((id): id is string => Boolean(id))
      if (selectedIds.length === 0) continue
      if (!canRemove) {
        skippedCount++
        continue
      }
      for (const audioId of selectedIds) {
        const att = entry.attachments[audioId]
        if (!att) continue
        targets.push({ projectId: project.id, fileId: cell.fileId, cellId: cell.id, audioId, slot: att.slot })
        if ((att.validatorCount ?? 0) > 0) validatedCount++
      }
    }
    return { deleteAudioTargets: targets, deleteAudioValidatedCount: validatedCount, deleteAudioSkippedCount: skippedCount }
  }, [selectedCells, audioByCellId, linkedTakesByCell, project.id, project.syncRole?.level])

  /** Why the validate button is dark, in the selection's own terms. */
  const validateAudioDisabledReason = useMemo(() => {
    if (audioTakeTargets.length > 0) return null
    if (!audioHasAnyTake) return t("editor.selection.validateAudioNoTakes")
    if (audioRemoveTargets.length > 0) return t("editor.selection.validateAudioAllMine")
    return t("editor.selection.validateAudioNothingEligible")
  }, [audioTakeTargets, audioRemoveTargets, audioHasAnyTake, t])

  /**
   * AQU-3006: executed after the confirmation dialog is accepted. Removes all
   * active takes across the selection in one outbox batch, then records a
   * single Undo group so one Cmd-Z brings everything back.
   */
  const onDeleteAudioConfirmed = useCallback(async () => {
    if (isBusy || deleteAudioTargets.length === 0) return
    setRunning({ kind: "validate-audio" }) // reuse the busy state
    try {
      const fileIds = await enqueueTakeRemovals(deleteAudioTargets, username)
      for (const fileId of fileIds) notifyAudioAttachmentsChanged(fileId)
      const cellCount = new Set(deleteAudioTargets.map((r) => r.cellId)).size
      recordGroup(
        {
          labelKey: "editor.history.stepDeleteAudioMany",
          labelParams: { count: cellCount },
          fileId: deleteAudioTargets[0]?.fileId ?? null,
        },
        deleteAudioTargets.map((r) => ({
          kind: "take.remove" as const,
          data: { cellId: r.cellId, audioId: r.audioId, slot: r.slot, wasSelected: true, selectedBefore: null },
          labelKey: "editor.history.stepDeleteTake" as const,
          fileId: r.fileId,
        })),
      )
      if (deleteAudioSkippedCount > 0) {
        toast.add({
          type: "success",
          title: t("editor.selection.deleteAudioSkippedToast", { count: cellCount, skipped: deleteAudioSkippedCount }),
        })
      } else {
        toast.add({
          type: "success",
          title: t("editor.selection.deleteAudioDeletedToast", { count: cellCount }),
        })
      }
    } finally {
      setRunning({ kind: "idle" })
    }
  }, [deleteAudioTargets, deleteAudioSkippedCount, isBusy, username, t])

  const onValidateAudio = useCallback(async () => {
    if (isBusy || audioTakeTargets.length === 0) return
    if (!canPerform("cell.audio.validate", project.syncRole?.level ?? null)) return
    setRunning({ kind: "validate-audio" })
    try {
      // AWAITED, unlike the text loop beside it. These are not fire-and-forget
      // here because the commit below flushes the outbox, and a flush that
      // outruns its own enqueues sends nothing (AQU-490, 2026-09-22).
      for (const target of audioTakeTargets) {
        await emitCellAudioValidate({
          projectId: project.id,
          fileId: target.fileId,
          cellId: target.cellId,
          audioId: target.audioId,
          ...(activeLane ? { targetLang: activeLane } : {}),
          author: username,
          surface: "selection", // AQU-1572
        })
      }
      // AQU-1767 phase 2: the whole selection is ONE history step.
      recordGroup(
        { labelKey: "editor.history.stepValidateAudioMany", labelParams: { count: audioTakeTargets.length }, fileId: selectedCells[0]?.fileId ?? null },
        audioTakeTargets.map((target) => ({
          kind: "vote.audio",
          data: audioVoteStepData(target.cellId, target.audioId, true, target.mine),
          labelKey: "editor.history.stepValidateAudio",
          fileId: selectedCells[0]?.fileId ?? null,
        })),
      )
      toast.add({
        type: "success",
        title: t("editor.selection.validatedAudioToast", { count: audioTakeTargets.length }),
      })
      // NOT `onValidationCommitted` — that is the TEXT refresher, and routing
      // audio through it is why the gutter stayed hollow after a bulk vote.
      // Every file the selection touched, because a subtitle selection's takes
      // can live on a cue sibling.
      await commitAudioValidation(audioTakeTargets.map((target) => target.fileId))
    } finally {
      setRunning({ kind: "idle" })
    }
  }, [audioTakeTargets, isBusy, project, username, commitAudioValidation, t, activeLane])

  /** The opposite action, which the audio side simply did not have. */
  const onUnvalidateAudio = useCallback(async () => {
    if (isBusy || audioRemoveTargets.length === 0) return
    if (!canPerform("cell.audio.unvalidate", project.syncRole?.level ?? null)) return
    setRunning({ kind: "validate-audio" })
    try {
      for (const target of audioRemoveTargets) {
        // No `targetUsername`: absent means "my own vote", and removing
        // somebody else's is a maintainer action that lives elsewhere.
        // AQU-1462 stamps the lane so an archived lane can refuse the vote.
        // The vote itself stays shared across languages.
        await emitCellAudioUnvalidate({
          projectId: project.id,
          fileId: target.fileId,
          cellId: target.cellId,
          audioId: target.audioId,
          ...(activeLane ? { targetLang: activeLane } : {}),
          author: username,
          surface: "selection", // AQU-1572
        })
      }
      recordGroup(
        { labelKey: "editor.history.stepUnvalidateAudioMany", labelParams: { count: audioRemoveTargets.length }, fileId: selectedCells[0]?.fileId ?? null },
        audioRemoveTargets.map((target) => ({
          kind: "vote.audio",
          data: audioVoteStepData(target.cellId, target.audioId, false, target.mine),
          labelKey: "editor.history.stepUnvalidateAudio",
          fileId: selectedCells[0]?.fileId ?? null,
        })),
      )
      toast.add({
        type: "success",
        title: t("editor.selection.unvalidatedAudioToast", { count: audioRemoveTargets.length }),
      })
      await commitAudioValidation(audioRemoveTargets.map((target) => target.fileId))
    } finally {
      setRunning({ kind: "idle" })
    }
  }, [audioRemoveTargets, isBusy, project, username, commitAudioValidation, t, activeLane])

  const onTranslate = useCallback(async () => {
    if (isBusy) return
    // AQU-1459: never call the model for someone whose commit is already denied.
    if (!canCommitTarget) return
    setRunning({ kind: "translate" })
    try {
      const missing = selectedCells.filter(
        (c) => !c.translated.trim() && c.original?.trim(),
      )
      if (missing.length > 0 && completeBatch) {
        await completeBatch(missing)
      }
    } finally {
      setRunning({ kind: "idle" })
    }
  }, [selectedCells, completeBatch, isBusy, canCommitTarget])

  const onVoice = useCallback(async () => {
    if (isBusy || !onVoiceTogether) return
    setRunning({ kind: "voice" })
    try {
      // AQU-2492 (review, Nov 9), finding 2: with their audio merged in. Its
      // Undo gives each line back the voice it played before, read off these
      // cells, and store cells carry no audio: a line with its own AI voice
      // was left silent.
      await onVoiceTogether(selectedCellsWithAudio.filter((c) => c.type !== "paratext" && c.translated.trim()))
    } catch (err) {
      // A failed "Voice together" used to end here as an unhandled rejection
      // with nothing on screen. The rows keep their own error badge with "Try
      // again" (combined-voice.ts sets it); the toast is the one message for
      // the whole run, and the only one for a failure before any row was
      // touched (signed out, too few lines, lines too long).
      const reason = categorizeAiError(err instanceof Error ? err.message : String(err))
      // The engine bodies are written for ONE line's badge ("This line uses
      // Inworld TTS…"); this notice is about several, so those four speak of
      // "these lines" instead (walk 10-02).
      const engineBody = VOICE_TOGETHER_ENGINE_BODY[reason.category]
      toast.add({
        type: "error",
        title: t("editor.selection.voiceTogetherFailed"),
        // A toast has no "technical detail" disclosure to point at, so the
        // two generic bodies that send the reader there give way to their
        // heading; the line's badge still carries the raw text.
        description: engineBody
          ? t(engineBody)
          : /technical detail below/i.test(reason.body) ? reason.title : reason.body,
      })
      // Catching it removes the automatic `$exception` that was the only
      // trace of this failure, so report it by hand.
      analytics.captureException(err instanceof Error ? err : new Error(String(err)), {
        surface: "voice-together",
        project_id: project.id,
      })
    } finally {
      setRunning({ kind: "idle" })
    }
  }, [selectedCellsWithAudio, onVoiceTogether, isBusy, t, project.id, analytics])

  const onValidate = useCallback(async () => {
    if (isBusy) return
    setRunning({ kind: "validate" })
    try {
      // AQU-1503: the eligibility split, the toast wording and the telemetry
      // now come from the same summary the "Batch validate text…" workspace
      // action uses, so the two surfaces can no longer disagree about what a
      // batch did — and neither can end in silence. The old loop reported only
      // one class of skip ("already validated"); an out-of-scope cell or an
      // unsaved edit fell out of the count with nothing said.
      const summary = summarizeBatchValidate(selectedCells, {
        username,
        myScopes,
        activeLane,
        hasTarget: Boolean(project.id),
        canValidate: textScopeCanValidate,
        noPermissionReason,
        allowSelfValidation,
      })
      // AQU-1486: what the selection's repetitions get is asked BEFORE any
      // write, so the dialog's counts are a promise rather than a report.
      // Null at once when nothing repeats, so that run emits synchronously, as before.
      const asking = summary.validatable.length > 0
        ? prepareBulkRepetitions?.(summary.validatable.map((cell) => cell.id)) ?? null
        : null
      const repetitionRun = asking ? await asking : null
      // AQU-1572: each emit reports its own line's `cell validated` once the
      // write is in the outbox, so this loop adds no telemetry of its own. A
      // write that fails is logged rather than left as an unhandled rejection.
      const emits = summary.validatable.map((cell) => emitCellValidate({
        projectId: project.id,
        fileId: cell.fileId,
        cellId: cell.id,
        author: username,
        editEventId: shownTargetEventId(cell)!,
        targetLang: activeLane, // AQU-633: '' omitted on the wire by the emit
        surface: "selection", // AQU-1572
      }).catch((err) => console.warn("[validate] enqueue failed:", err)))
      let repetitions: BulkRepetitionOutcome | null = null
      if (repetitionRun) {
        // The run's own votes go in first so its Undo can take them back.
        await Promise.all(emits)
        repetitions = await repetitionRun.apply(summary.validatable.map((cell) => ({
          cellId: cell.id,
          fileId: cell.fileId,
          editEventId: shownTargetEventId(cell)!,
        })))
      }
      // AQU-1767 phase 2: the whole selection is ONE history step.
      recordGroup(
        { labelKey: "editor.history.stepValidateMany", labelParams: { count: summary.validatable.length }, fileId: summary.validatable[0]?.fileId ?? null },
        summary.validatable.map((cell) => ({
          kind: "vote.text",
          data: { cellId: cell.id, lane: activeLane, voted: true, editEventId: shownTargetEventId(cell)! },
          labelKey: "editor.history.stepValidate",
          fileId: cell.fileId,
        })),
      )
      analytics.capture(BATCH_VALIDATE_ATTEMPTED, batchValidateTelemetry(summary, "selection"))
      const message = batchValidateToast(summary, t, formatLocaleList)
      // One message for the whole gesture. AQU-2177: a run that reached
      // repeated rows reports in the dialog that names them; one that reached
      // none keeps this toast, with the repetitions' note and Undo on it.
      if (reportBulkRepetitions) reportBulkRepetitions(message, repetitions)
      else showBulkValidateToast(message, { note: null })
      // AQU-616: flush the just-enqueued validates now instead of waiting for
      // the ~5s periodic flusher, so the confirmed/synced state lands promptly.
      if (summary.validatable.length > 0) onValidationCommitted?.()
    } finally {
      setRunning({ kind: "idle" })
    }
  }, [selectedCells, username, activeLane, myScopes, isBusy, project.id, onValidationCommitted, t, formatLocaleList, allowSelfValidation, textScopeCanValidate, noPermissionReason, prepareBulkRepetitions, reportBulkRepetitions, analytics])

  const onUnvalidate = useCallback(() => {
    if (isBusy) return
    if (unvalidatableCount === 0) return
    setRunning({ kind: "validate" })
    try {
      let removed = 0
      const parts: StepInput[] = []
      for (const cell of selectedCells) {
        if (!cell.translated.trim()) continue
        if (!cell.activeValidators.includes(username)) continue
        if (!isInMemberScope(myScopes, cell.fileId, activeLane)) continue // AQU-633: skip out-of-scope
        if (!cell.targetEventId || !project.id) continue
        void emitCellUnvalidate({
          projectId: project.id,
          fileId: cell.fileId,
          cellId: cell.id,
          author: username,
          editEventId: shownTargetEventId(cell)!,
          targetLang: activeLane, // AQU-633: '' omitted on the wire by the emit
          surface: "selection", // AQU-1572
        }).catch((err) => console.warn("[unvalidate] enqueue failed:", err))
        removed++
        parts.push({
          kind: "vote.text",
          data: { cellId: cell.id, lane: activeLane, voted: false, editEventId: shownTargetEventId(cell)! },
          labelKey: "editor.history.stepUnvalidate",
          fileId: cell.fileId,
        })
      }
      recordGroup({ labelKey: "editor.history.stepUnvalidateMany", labelParams: { count: removed }, fileId: parts[0]?.fileId ?? null }, parts)
      toast.add({
        type: "success",
        title: t("editor.selection.unvalidatedToast", { count: removed }),
      })
      // AQU-616: flush now rather than waiting for the periodic flusher.
      if (removed > 0) onValidationCommitted?.()
    } finally {
      setRunning({ kind: "idle" })
    }
  }, [selectedCells, username, activeLane, myScopes, unvalidatableCount, isBusy, project.id, onValidationCommitted, t])

  // AQU-365: viewers (and any role below the lowest gated action here —
  // REVIEWER 300, the validate floor) get none of the actions that write.
  // Copy does not write, so they still get the bar: sharing a chapter with
  // a translator is the reason a selection of a whole chapter exists.
  // canPerform fails OPEN when the role is unknown (local/legacy projects
  // with no syncRole), so this only limits a KNOWN sub-reviewer role.
  const copyOnly = roleLevel != null && !canPerform("cell.validate", roleLevel) && !canCommitTarget

  // Question 130 (Sam, Nov 27): every action is drawn on the bar, or, when the
  // window is too narrow for all of them, in the bar's More menu, so every one
  // stays reachable on an iPad or a phone. The count, Play selected and Clear
  // never move; the others leave from the end, in this order. Each action is
  // described once, for both places, so a button and its menu row can never
  // disagree about whether it is greyed out or why.
  const actions: BarAction[] = []
  const menuBadge = (n: number) => <span className="ms-2 tabular-nums text-muted-foreground">{n}</span>

  const copyAction = (side: "source" | "target") => {
    const payload = side === "source" ? sourceCopy : targetCopy
    const label = t(side === "source" ? "editor.selection.copySource" : "editor.selection.copyTarget")
    actions.push({
      id: `copy-${side}`,
      sizeKey: label,
      inline: (
        <AppTooltip content={payload.text ? null : t("editor.selection.copyEmpty")}>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => onCopySide(side)}
            disabled={!payload.text}
          >
            <Copy className="me-1 h-3.5 w-3.5" />
            {label}
          </Button>
        </AppTooltip>
      ),
      menu: {
        id: `copy-${side}`,
        label,
        icon: Copy,
        disabled: !payload.text,
        disabledReason: payload.text ? undefined : t("editor.selection.copyEmpty"),
        onClick: () => onCopySide(side),
      },
    })
  }
  copyAction("source")
  copyAction("target")

  // AQU-2123: hands-free review of a chosen range. First of the audio
  // actions because it is the one a team lead reaching for a selection in
  // the Audio lens wants: listen to what is there, then decide. Offered on
  // an audio-only lane too (there is audio to hear and no text to voice),
  // which is why this is the one audio action not gated on `audioOnlyLane`.
  if (!copyOnly && audioMode) {
    actions.push({
      id: "play-selected",
      pinned: true,
      sizeKey: `${playableSelectedCount}`,
      inline: (
        <AppTooltip content={
          !session?.jwt ? t("editor.selection.playSelectedUnavailable") :
          !canPlaySelected ? t("editor.selection.playSelectedNoAudio") :
          null
        }>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={onPlaySelected}
            disabled={!canPlaySelected || !session?.jwt}
          >
            <Play className="me-1 h-3.5 w-3.5" />
            {t("editor.selection.playSelected")}
            {playableSelectedCount > 0 && (
              <span className="ms-1 rounded-md bg-foreground/10 px-1.5 py-0.5 tabular-nums">
                {playableSelectedCount}
              </span>
            )}
          </Button>
        </AppTooltip>
      ),
    })
  }

  // AQU-2260 (Sam, Oct 29): a hover may only NAME an icon-only button.
  // These carry their own words, so they have none. Why one is greyed
  // out opens on a click on it; what Voice together and Generate voice
  // each do, being easy to confuse, is behind an (i) beside each.
  if (!copyOnly && audioMode && !audioOnlyLane) {
    const voiceReason = !onVoiceTogether ? t("editor.selection.voiceUnavailable") :
      voiceableCount < 2 ? t("editor.selection.voiceNeedTwo") :
      null
    const voiceAbout = onVoiceTogether && voiceableCount >= 2
      ? t("editor.selection.voiceTooltip", { count: voiceableCount })
      : null
    actions.push({
      id: "voice-together",
      sizeKey: `${voiceableCount}|${Boolean(voiceAbout)}`,
      inline: (
        <>
          <AppTooltip content={voiceReason}>
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={onVoice}
              disabled={isBusy || voiceableCount < 2 || !onVoiceTogether}
            >
              {running.kind === "voice" ? (
                <Spinner className="me-1 size-3.5" />
              ) : (
                <Sparkles className="me-1 h-3.5 w-3.5" />
              )}
              {t("editor.selection.voiceTogether")}
              {voiceableCount > 1 && (
                <span className="ms-1 rounded-md bg-primary-foreground/20 px-1.5 py-0.5 tabular-nums text-primary-foreground">
                  {Math.min(voiceableCount, 12)}
                </span>
              )}
            </Button>
          </AppTooltip>
          {voiceAbout && (
            <InfoNote label={t("common.aboutAria", { name: t("editor.selection.voiceTogether") })} side="top">
              {voiceAbout}
            </InfoNote>
          )}
        </>
      ),
      menu: {
        id: "voice-together",
        label: t("editor.selection.voiceTogether"),
        icon: running.kind === "voice" ? Spinner : Sparkles,
        badge: voiceableCount > 1 ? menuBadge(Math.min(voiceableCount, 12)) : undefined,
        disabled: isBusy || voiceableCount < 2 || !onVoiceTogether,
        disabledReason: voiceReason ?? undefined,
        description: voiceAbout ?? undefined,
        onClick: () => { void onVoice() },
      },
    })

    // AQU-1722: the other batch — one take PER line, all in one chosen
    // voice, rather than one shared clip. Sits beside "Voice together"
    // because the two are easy to confuse and the (i)s beside them are
    // where the difference is stated.
    const batchAbout = voiceableCount > 0 ? t("audio.batchVoice.tooltip", { count: voiceableCount }) : null
    actions.push({
      id: "generate-voice",
      sizeKey: `${voiceableCount}`,
      inline: (
        <>
          <AppTooltip content={voiceableCount === 0 ? t("audio.batchVoice.needTranslated") : null}>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setVoiceBatchOpen(true)}
              disabled={isBusy || voiceableCount === 0}
            >
              <AudioLines className="me-1 h-3.5 w-3.5" />
              {t("audio.batchVoice.title")}
              {voiceableCount > 0 && (
                <span className="ms-1 rounded-md bg-foreground/10 px-1.5 py-0.5 tabular-nums">
                  {voiceableCount}
                </span>
              )}
            </Button>
          </AppTooltip>
          {batchAbout && (
            <InfoNote label={t("common.aboutAria", { name: t("audio.batchVoice.title") })} side="top">
              {batchAbout}
            </InfoNote>
          )}
        </>
      ),
      menu: {
        id: "generate-voice",
        label: t("audio.batchVoice.title"),
        icon: AudioLines,
        badge: voiceableCount > 0 ? menuBadge(voiceableCount) : undefined,
        disabled: isBusy || voiceableCount === 0,
        disabledReason: voiceableCount === 0 ? t("audio.batchVoice.needTranslated") : undefined,
        description: batchAbout ?? undefined,
        onClick: () => setVoiceBatchOpen(true),
      },
    })
  }

  if (!copyOnly && !audioMode && !audioOnlyLane) {
    // AQU-1459: the permission reason comes FIRST. A validator sees why the
    // button is dark in the terms of their role, not "all translated".
    const translateReason = !canCommitTarget ? t("editor.selection.translateNoPermission") :
      !completeBatch ? t("editor.selection.translateNotConfigured") :
      missingCount === 0 ? t("editor.selection.allTranslated") :
      null
    const translateDisabled = isBusy || missingCount === 0 || !completeBatch || !canCommitTarget
    const translateBadge = missingCount > 0 && allHaveTranslation === false
    actions.push({
      id: "translate",
      sizeKey: `${translateBadge ? missingCount : ""}`,
      inline: (
        <AppTooltip content={translateReason}>
          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={onTranslate}
            disabled={translateDisabled}
          >
            {running.kind === "translate" ? (
              <Spinner className="me-1 size-3.5" />
            ) : (
              <Languages className="me-1 h-3.5 w-3.5" />
            )}
            {t("editor.selection.translate")}
            {translateBadge && (
              <span className="ms-1 rounded-md bg-primary-foreground/20 px-1.5 py-0.5 tabular-nums text-primary-foreground">
                {missingCount}
              </span>
            )}
          </Button>
        </AppTooltip>
      ),
      menu: {
        id: "translate",
        label: t("editor.selection.translate"),
        icon: running.kind === "translate" ? Spinner : Languages,
        badge: translateBadge ? menuBadge(missingCount) : undefined,
        disabled: translateDisabled,
        disabledReason: translateReason ?? undefined,
        onClick: () => { void onTranslate() },
      },
    })

    // Which lines a partial run signs off, and why it leaves the rest, is
    // behind the (i) beside it (AQU-2260; it was the button's hover).
    const partial = validatePartialTooltip && !validateDisabledReason ? validatePartialTooltip : null
    actions.push({
      id: "validate-text",
      sizeKey: `${validatableCount}|${Boolean(partial)}`,
      inline: (
        <>
          <AppTooltip content={validateDisabledReason}>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => { void onValidate() }}
              disabled={isBusy || validatableCount === 0}
            >
              {running.kind === "validate" ? (
                <Spinner className="me-1 size-3.5" />
              ) : null}
              {t("editor.selection.validateText")}
              {validatableCount > 0 && (
                <span className="ms-1 rounded-md bg-muted px-1.5 py-0.5 tabular-nums text-muted-foreground">
                  {validatableCount}
                </span>
              )}
            </Button>
          </AppTooltip>
          {partial && (
            <InfoNote label={t("common.aboutAria", { name: t("editor.selection.validateText") })} side="top">
              <span className="flex flex-col gap-1">
                <span>{partial[0]}</span>
                <span>{partial[1]}</span>
              </span>
            </InfoNote>
          )}
        </>
      ),
      menu: {
        id: "validate-text",
        label: t("editor.selection.validateText"),
        icon: running.kind === "validate" ? Spinner : undefined,
        badge: validatableCount > 0 ? menuBadge(validatableCount) : undefined,
        disabled: isBusy || validatableCount === 0,
        disabledReason: validateDisabledReason ?? undefined,
        description: partial ? partial.join(" ") : undefined,
        onClick: () => { void onValidate() },
      },
    })

    actions.push({
      id: "remove-text-validations",
      sizeKey: `${unvalidatableCount}`,
      inline: (
        <AppTooltip content={unvalidatableCount === 0 ? t("editor.selection.noValidations") : null}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onUnvalidate}
            disabled={isBusy || unvalidatableCount === 0}
          >
            {t("editor.selection.removeMyValidations")}
            {unvalidatableCount > 0 && (
              <span className="ms-1 rounded-md bg-muted px-1.5 py-0.5 tabular-nums text-muted-foreground">
                {unvalidatableCount}
              </span>
            )}
          </Button>
        </AppTooltip>
      ),
      menu: {
        id: "remove-text-validations",
        label: t("editor.selection.removeMyValidations"),
        badge: unvalidatableCount > 0 ? menuBadge(unvalidatableCount) : undefined,
        disabled: isBusy || unvalidatableCount === 0,
        disabledReason: unvalidatableCount === 0 ? t("editor.selection.noValidations") : undefined,
        onClick: onUnvalidate,
      },
    })
  }

  // AQU-490 — the audio pair, and it is a PAIR: "Validate audio" used to
  // be a lone button that vanished the moment you used it, so the click
  // that emptied it also hid the way back. Sam, 2026-09-22: it behaves
  // like the text pair beside it, always present and merely enabled or
  // disabled, with an opposite action.
  //
  // Present once the FILE has audio rather than once the SELECTION has
  // something to validate — that difference is the fix. A text-only file
  // still shows only the text pair, so nothing grows two dead buttons.
  //
  // OUTSIDE the `!audioMode` branch, unlike the text actions: the Audio
  // view is where recordings are worked on, and this is the one
  // validation it offers.
  if (!copyOnly && (fileHasAudio || audioOnlyLane)) {
    actions.push({
      id: "validate-audio",
      sizeKey: `${audioTakeTargets.length}`,
      inline: (
        <AppTooltip content={validateAudioDisabledReason || null}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onValidateAudio}
            disabled={isBusy || audioTakeTargets.length === 0}
          >
            {running.kind === "validate-audio" ? <Spinner className="me-1 size-3.5" /> : null}
            {t("editor.selection.validateAudio")}
            {audioTakeTargets.length > 0 && (
              <span className="ms-1 rounded-md bg-muted px-1.5 py-0.5 tabular-nums text-muted-foreground">
                {audioTakeTargets.length}
              </span>
            )}
          </Button>
        </AppTooltip>
      ),
      menu: {
        id: "validate-audio",
        label: t("editor.selection.validateAudio"),
        icon: running.kind === "validate-audio" ? Spinner : undefined,
        badge: audioTakeTargets.length > 0 ? menuBadge(audioTakeTargets.length) : undefined,
        disabled: isBusy || audioTakeTargets.length === 0,
        disabledReason: validateAudioDisabledReason ?? undefined,
        onClick: () => { void onValidateAudio() },
      },
    })
    actions.push({
      id: "remove-audio-validations",
      sizeKey: `${audioRemoveTargets.length}`,
      inline: (
        <AppTooltip content={audioRemoveTargets.length === 0 ? t("editor.selection.noAudioValidations") : null}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onUnvalidateAudio}
            disabled={isBusy || audioRemoveTargets.length === 0}
          >
            {t("editor.selection.removeMyAudioValidations")}
            {audioRemoveTargets.length > 0 && (
              <span className="ms-1 rounded-md bg-muted px-1.5 py-0.5 tabular-nums text-muted-foreground">
                {audioRemoveTargets.length}
              </span>
            )}
          </Button>
        </AppTooltip>
      ),
      menu: {
        id: "remove-audio-validations",
        label: t("editor.selection.removeMyAudioValidations"),
        badge: audioRemoveTargets.length > 0 ? menuBadge(audioRemoveTargets.length) : undefined,
        disabled: isBusy || audioRemoveTargets.length === 0,
        disabledReason: audioRemoveTargets.length === 0 ? t("editor.selection.noAudioValidations") : undefined,
        onClick: () => { void onUnvalidateAudio() },
      },
    })

    // AQU-3006: bulk audio delete — available whenever the file has audio,
    // disabled when no selected cell has an active take to remove.
    const deleteAudioCellCount = new Set(deleteAudioTargets.map((r) => r.cellId)).size
    const deleteAudioDisabledReason = deleteAudioTargets.length === 0
      ? t("editor.selection.deleteAudioNoTakes")
      : null
    actions.push({
      id: "delete-audio",
      sizeKey: `${deleteAudioCellCount}`,
      inline: (
        <AppTooltip content={deleteAudioDisabledReason}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setDeleteAudioConfirmOpen(true)}
            disabled={isBusy || deleteAudioTargets.length === 0}
            data-testid="selection-delete-audio-btn"
          >
            <Trash2 className="me-1 h-3.5 w-3.5" />
            {t("editor.selection.deleteAudio")}
            {deleteAudioCellCount > 0 && (
              <span className="ms-1 rounded-md bg-muted px-1.5 py-0.5 tabular-nums text-muted-foreground">
                {deleteAudioCellCount}
              </span>
            )}
          </Button>
        </AppTooltip>
      ),
      menu: {
        id: "delete-audio",
        label: t("editor.selection.deleteAudio"),
        icon: Trash2,
        badge: deleteAudioCellCount > 0 ? menuBadge(deleteAudioCellCount) : undefined,
        disabled: isBusy || deleteAudioTargets.length === 0,
        disabledReason: deleteAudioDisabledReason ?? undefined,
        onClick: () => setDeleteAudioConfirmOpen(true),
      },
    })
  }

  // AQU-186: Harmonize affordance — appears when ≥ 1 selected cell has a
  // translation (v1 minimum per spec). Disabled when canHarmonize=false
  // (role too low) or onHarmonize callback not provided.
  if (!copyOnly && !audioMode && !audioOnlyLane && onHarmonize != null && harmonizableCount > 0) {
    const harmonize = () => onHarmonize(selectedCells.filter((c) => c.translated.trim()))
    actions.push({
      id: "harmonize",
      sizeKey: `${harmonizableCount}`,
      inline: (
        <AppTooltip content={!canHarmonize ? t("editor.selection.harmonizeNeedLead") : null}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={harmonize}
            disabled={isBusy || !canHarmonize}
            data-testid="selection-harmonize-btn"
          >
            <Wand2 className="me-1 h-3.5 w-3.5" />
            {t("editor.selection.harmonize")}
            <span className="ms-1 rounded-md bg-muted px-1.5 py-0.5 tabular-nums text-muted-foreground">
              {harmonizableCount}
            </span>
          </Button>
        </AppTooltip>
      ),
      menu: {
        id: "harmonize",
        label: t("editor.selection.harmonize"),
        icon: Wand2,
        badge: menuBadge(harmonizableCount),
        disabled: isBusy || !canHarmonize,
        disabledReason: canHarmonize ? undefined : t("editor.selection.harmonizeNeedLead"),
        onClick: harmonize,
      },
    })
  }

  // COMEANDSEE slice 1 (board 80 C): offered in every lens and on an
  // audio-only language too — a Dub starts audio only (Q84) and its script
  // is still pulled. Last of the actions, so it is among the first to go
  // under More when the bar is tight (question 130).
  if (onPullLinked != null && pullLinkedCount > 0) {
    const pull = () => onPullLinked(selectedCells)
    actions.push({
      id: "pull-linked",
      sizeKey: `${pullLinkedCount}`,
      inline: (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={pull}
          disabled={isBusy}
          data-testid="selection-pull-linked-btn"
        >
          <ArrowDownToLine className="me-1 h-3.5 w-3.5" />
          {t("editor.dub.pullLinked")}
          <span className="ms-1 rounded-md bg-muted px-1.5 py-0.5 tabular-nums text-muted-foreground">
            {pullLinkedCount}
          </span>
        </Button>
      ),
      menu: {
        id: "pull-linked",
        label: t("editor.dub.pullLinked"),
        icon: ArrowDownToLine,
        badge: menuBadge(pullLinkedCount),
        disabled: isBusy,
        onClick: pull,
      },
    })
  }

  const countLabel = t("editor.selection.count", { count: selectedCells.length })
  const needLabel = missingCount > 0 && !audioOnlyLane
    ? t("editor.selection.needTranslation", { count: missingCount })
    : null
  const overflowable = actions.filter((a) => !a.pinned).map((a) => a.id)
  // `tight`: even with every other action under More the bar is wider than a
  // phone. Then More is drawn as its ⋯ alone and the count drops its "need
  // translation" note (the table still marks those lines); a label still too
  // long ends in an ellipsis rather than off the screen.
  const { barRef, measuring, overflowed, tight } = useToolbarOverflow(
    overflowable,
    [countLabel, needLabel, t("nav.sidebarSection.more"), ...actions.map((a) => `${a.id}:${a.sizeKey}`)].join("|"),
  )
  const menuItems = actions.flatMap((a) => (a.menu && (measuring || overflowed.has(a.id)) ? [{ ...a.menu, testId: `selection-more-${a.id}` }] : []))

  if (selectedCells.length === 0) return null

  return (
    <div
      ref={(el) => { barRef.current = el }}
      className={cn(
        "pointer-events-auto fixed left-1/2 z-30 flex -translate-x-1/2 items-center gap-2",
        // Question 123: above the playback bar (its measured height, published
        // by usePlaybackBarClearance), so its Play/Pause is never covered;
        // with no playback bar, 1rem from the bottom as before.
        "bottom-[calc(var(--playback-bar-clearance,0px)_+_1rem)] rounded-md border bg-card px-2 py-2 text-xs ring-1 ring-foreground/10",
        // Never wider than the window less its 16 px gutters, once measured
        // (question 130); while measuring, its full width is what is read.
        !measuring && "max-w-[calc(100vw-2rem)]",
      )}
      role="toolbar"
      aria-label={t("editor.selection.actions")}
    >
      {/* Never wraps: with two validation pairs beside it the label was the
          only flexible thing left and folded onto four lines. It keeps its
          width; the actions that do not fit go into More (question 130). */}
      <span data-bar-part="count" className={cn("whitespace-nowrap font-medium", measuring ? "shrink-0" : "min-w-0 truncate")}>
        {countLabel}
        {needLabel && !tight && (
          <span className="ms-1 text-muted-foreground">
            {needLabel}
          </span>
        )}
      </span>
      <div data-bar-part="divider" className="mx-1 h-5 w-px rounded-lg" />
      {actions.map((a) => overflowed.has(a.id) ? null : (
        <span key={a.id} data-bar-part="item" data-bar-item={a.id} className="flex shrink-0 items-center gap-0.5">
          {a.inline}
        </span>
      ))}
      {menuItems.length > 0 && (
        // While the bar measures itself the trigger is drawn too, so its
        // width is known before anything has to move into it.
        <span data-bar-part="more" className="flex shrink-0 items-center">
          <OverflowMenu
            items={menuItems}
            triggerVariant="outline"
            triggerSize={tight ? "icon-sm" : "sm"}
            triggerLabel={tight ? undefined : t("nav.sidebarSection.more")}
            ariaLabel={t("nav.sidebarSection.more")}
            side="top"
            align="end"
            testId="selection-more"
          />
        </span>
      )}
      <span data-bar-part="clear" className="flex shrink-0 items-center">
        <AppTooltip content={t("editor.selection.clearTooltip")}>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            onClick={() => clearSelection()}
            disabled={isBusy}
            aria-label={t("editor.selection.clear")}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </AppTooltip>
      </span>
      {voiceBatchOpen && (
        <BatchVoiceDialog
          project={project}
          cells={selectedCellsWithAudio}
          session={session}
          username={username}
          {...(activeLane ? { targetLang: activeLane } : {})}
          openLines={openLines}
          nameCell={nameCell}
          onClose={() => setVoiceBatchOpen(false)}
        />
      )}
      {/* AQU-3006: bulk audio delete confirmation dialog */}
      {deleteAudioConfirmOpen && (() => {
        const cellCount = new Set(deleteAudioTargets.map((r) => r.cellId)).size
        return (
          <AlertDialog
            open={deleteAudioConfirmOpen}
            onOpenChange={(next) => { if (!next) setDeleteAudioConfirmOpen(false) }}
          >
            <AlertDialogContent data-testid="delete-audio-confirm">
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t("editor.selection.deleteAudioConfirmTitle", { count: cellCount })}
                </AlertDialogTitle>
                <AlertDialogDescription className="flex flex-col gap-2">
                  <span>
                    {t("editor.selection.deleteAudioConfirmBody", { takes: deleteAudioTargets.length })}
                  </span>
                  {deleteAudioValidatedCount > 0 && (
                    <span className="font-medium text-destructive">
                      {t("editor.selection.deleteAudioConfirmValidated", { count: deleteAudioValidatedCount })}
                    </span>
                  )}
                  {deleteAudioSkippedCount > 0 && (
                    <span>
                      {t("editor.selection.deleteAudioConfirmSkipped", { count: deleteAudioSkippedCount })}
                    </span>
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  data-testid="delete-audio-confirm-action"
                  onClick={() => {
                    setDeleteAudioConfirmOpen(false)
                    void onDeleteAudioConfirmed()
                  }}
                >
                  {t("editor.selection.deleteAudioConfirmAction")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )
      })()}
    </div>
  )
}

/**
 * One action of the bar, described once for its two places (question 130):
 * `inline` is its button (with any (i) beside it) on the bar, `menu` its row
 * in More when the bar is too narrow for it. A `pinned` action never moves.
 * `sizeKey` holds what changes its width (a count, an (i) appearing), so the
 * bar measures itself again only when one of those does.
 */
interface BarAction {
  id: string
  inline: ReactNode
  menu?: OverflowMenuItem
  pinned?: boolean
  sizeKey: string
}
