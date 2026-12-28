import { buildFileLinks } from "@/lib/dub/dub-link"
import { drawnFiles, joinedFileSets, joinedGroupName, orderWithJoinedGroups, planDrawnMove, slotInFullList, type JoinedGroup } from "@/lib/files/joined-files"
import { useOpenReferencesMenu } from "@/components/timeline/ReferencesMenu"
import { useEffect, useMemo, useRef, useState } from "react"
import type { ChangeSignal } from "@/hooks/useStableCallback"
import { fileDisplayName } from "@/lib/file-display-name"
import type { DragEndEvent, DragOverEvent, DragStartEvent } from "@dnd-kit/core"
import { Search as SearchIcon, X, ChevronDown, Pencil, RotateCcw } from "lucide-react"
import type { FileReference } from "@/lib/parsers/types"
import { fileHasSections } from "@/lib/parsers/types"
import { useSidebarExpansion, usePersistedToggleSet } from "@/hooks/useSidebarExpansion"
import { FileRowSlot } from "./FileRowSlot"
import { JoinedGroupRow } from "./FileRow"
import { groupByCorpus } from "@/lib/sidebar/group-by-corpus"
import {
  hasPlacedFiles,
  planFileOrderReset,
  type SortIndexWrite,
} from "@/lib/sidebar/file-sort-index"
import { planFileRegroup, type FileRegroupPlan } from "@/lib/sidebar/file-regroup"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { useEditorScroll } from "@/context/EditorScrollContext"
import {
  CorpusGroupFrame,
  FileDragPreview,
  FileListRow,
  FileReorderDnd,
  GroupFileRows,
  type GroupDropState,
} from "./file-list-dnd"
import {
  readSidebarGroup,
  resolveSidebarFileDrop,
  type SidebarFileDrop,
} from "./file-list-dnd-model"
import { FileSectionGrid } from "./sidebar/FileSectionGrid"
import { cn } from "@/lib/utils"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { AppTooltip } from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { prefetchFileProgress } from "@/lib/progress/file-progress-resource"
import { downloadImportedOriginal } from "@/lib/file-original-download"
import { useOriginalSourceFlags } from "@/hooks/useOriginalSourceFlags"
import type { BookHealthChapter } from "./sidebar/BookHealthSpine"
import { useT } from "@/lib/i18n/I18nProvider"
import { shouldDimUnassigned } from "@/lib/assignments/assigned-files"
import type { FileFilterFocusHandle } from "@/hooks/useFileFilterFocus"

// AQU-2111: the shared shape, which now carries the audio pair too — a local
// re-declaration would have dropped it silently on the way to FileRow.
import type { FileStats } from "@/lib/progress/file-summary-progress"
import type { LaneDelivers } from "@/lib/lanes/lane-delivers"
import { fileDelivers } from "@/lib/lanes/file-delivers"

/** What the Reset-order confirmation needs to remember while it is open: which
 *  group is being reset, how to label it, and the writes that will clear it. */
interface CorpusGroupForReset {
  label: string
  displayLabel: string
  writes: SortIndexWrite[]
}

/** Stable empty set, so an omitted `assignedFileIds` doesn't allocate per render. */
const EMPTY_ASSIGNED: ReadonlySet<string> = new Set<string>()

/**
 * AQU-1702: what the group under the pointer is showing mid-drag.
 *
 * `refusal` names why the drop cannot be written, and is what decides between
 * the drop-target ring and the refusal message:
 *   * `derived-group` — the file would be filed under `landsIn` and not here
 *     (a Bible book dropped on Ungrouped goes back to its testament);
 *   * `unsupported` — this list was given no `onMoveFileToGroup`, so changing
 *     a file's group is still "Move to corpus…" only.
 */
interface DropPreview {
  group: string
  /** Slot inside `group`, for the insertion line. Null on a refusal, and when
   *  the pointer is on the group rather than one of its rows (lands at the end). */
  toPosition: number | null
  refusal: "derived-group" | "unsupported" | null
  /** The group the file would actually land in, on a `derived-group` refusal. */
  landsIn: string | null
}

/** The preview a resolved drop produces, or null when no group is involved. */
function previewDrop(
  resolution: SidebarFileDrop,
  plan: (r: Extract<SidebarFileDrop, { kind: "regroup" }>) => FileRegroupPlan | null,
): DropPreview | null {
  if (resolution.kind !== "regroup") return null
  const planned = plan(resolution)
  if (planned === null) {
    return { group: resolution.group, toPosition: null, refusal: "unsupported", landsIn: null }
  }
  if (!planned.ok) {
    return {
      group: resolution.group,
      toPosition: null,
      refusal: planned.reason,
      landsIn: planned.landsIn,
    }
  }
  return { group: resolution.group, toPosition: resolution.toPosition, refusal: null, landsIn: null }
}

/** Equality, so a pointer move inside the same slot is not a re-render. */
function sameDropPreview(a: DropPreview | null, b: DropPreview | null): boolean {
  if (a === null || b === null) return a === b
  return a.group === b.group
    && a.toPosition === b.toPosition
    && a.refusal === b.refusal
    && a.landsIn === b.landsIn
}

interface Props {
  projectId: string
  files: FileReference[]
  activeFileId: string | null
  fileProgress: Map<string, FileStats>
  suggestionFileIds: Set<string>
  validationCount: number
  /** AQU-1083: the project's effective structural-cell policy, forwarded to
   *  each expanded file's section grid so a flip revalidates its snapshot. */
  countStructural?: boolean
  /**
   * Media redesign: what the open language (`lane`) delivers, when someone has
   * chosen. The expanded files' chapter grids draw in that unit; absent, each
   * file's own evidence decides (AQU-2110).
   */
  delivers?: LaneDelivers | null
  getTokenForFile: (fileId: string) => Promise<string | null>
  onSelectFile: (fileId: string, opts?: { sectionLabel?: string }) => void
  /** Opens the FileDetailsModal for the given file (rendered by the caller). */
  onShowDetails?: (fileId: string) => void
  onRename: (fileId: string, newName: string) => void
  onMove: (fileId: string) => void
  /** Opens the Export dialog for the given file. */
  onExport?: (fileId: string) => void
  /** Opens Assign work scoped to the given file. Hidden when omitted. */
  onAssignWork?: (fileId: string) => void
  /**
   * AQU-894: the files the CURRENT USER holds an open assignment on, from
   * `assignedFileIds()`. Every other row is de-emphasised so "mine" is obvious
   * in a project with many files — but only while this set is non-empty, so a
   * team that doesn't assign, and a member with nothing assigned yet, both see
   * an ordinary file list instead of a wall of grey.
   *
   * Omit it (or pass an empty set) to switch the treatment off entirely.
   */
  assignedFileIds?: ReadonlySet<string>
  /** Opens the Segmentation dialog for the given file (rendered by the caller). */
  onSegmentation?: (fileId: string) => void
  /** Opens the single-file re-import dialog for the given file. */
  onReimport?: (fileId: string) => void
  /** AQU-981: opens "Upload recordings" for the given file. Omitted when the
   *  caller may not upload recordings into the open lane. */
  onUploadRecordings?: (fileId: string) => void
  /** AQU-271: Optional — pass undefined to hide delete for roles below project_lead (500). */
  onDelete?: (fileId: string) => void
  onApplySuggestion?: (fileId: string) => void
  onRenameCorpus?: (oldMarker: string, newMarker: string) => void
  /**
   * AQU-1326: hold each expanded row's per-file `/progress` read until the
   * editor's first cell page has painted, so the sidebar doesn't take a
   * connection slot from the cell stream on file open.
   */
  deferSectionProgress?: boolean
  /**
   * AQU-2476: why Download original is refused. When set, a file that has
   * an original keeps the row and shows this reason behind its (i); nothing
   * is downloaded. Omit it when the caller may download — the row then
   * works as before. A file with no original never shows the row.
   */
  downloadOriginalDisabledReason?: string
  hasActiveChapters?: boolean
  getActiveChapterHealth?: () => BookHealthChapter[]
  /**
   * AQU-2654: bumps when the active file's chapter health may have changed.
   * With it the caller can hand `getActiveChapterHealth` over as one stable
   * function, and a store emit re-renders the expanded file's chapter grid
   * instead of this whole list. Absent ⇒ the getter's identity is the signal.
   */
  activeChapterHealthSignal?: ChangeSignal
  /**
   * AQU-2118: the target lane every per-file `/progress` read here names —
   * the lane the editor's switcher shows, so an expanded file's chapters and
   * the hover prefetch report that lane and not the project's default. '' is
   * the default lane. The collapsed bars come from `fileProgress`, which the
   * caller already reads for this lane.
   */
  lane?: string
  /**
   * AQU-1531: lets another surface put the keyboard cursor in the filter box —
   * the Agent workbench's "Choose file" button, whose only other effect (show
   * the Files panel) is invisible when the panel is already showing.
   */
  filterFocus?: FileFilterFocusHandle
  /**
   * AQU-1569: whether this member may give the project's files a hand-placed
   * order. PROJECT_LEAD+ — a reorder rewrites the sidebar everyone reads.
   *
   * False withholds the affordances entirely (no grip, no Move up/down, no
   * Reset order) rather than letting them fail on the server, which is what
   * the acceptance criterion asks for and what stops a contributor wedging
   * the outbox on a guaranteed 403.
   */
  canReorderFiles?: boolean
  /**
   * Persist a batch of hand-placed positions. Called with the output of
   * `planFileMove` / `planFileNudge` / `planFileOrderReset`, never with
   * positions computed here — the arithmetic lives in one tested module.
   */
  onReorderFiles?: (writes: SortIndexWrite[]) => void
  /**
   * AQU-1702: move a file into a DIFFERENT corpus group — the group change
   * and the slot inside the new group, which are two events (`file.corpus.set`
   * and `file.reorder`) and have to land together or the file appears to jump
   * somewhere nobody dropped it.
   *
   * Omitting it leaves a cross-group drag refused, the way it was before this
   * existed, rather than silently dropping half the move.
   */
  onMoveFileToGroup?: (move: {
    fileId: string
    /** Null clears the marker back to Ungrouped. */
    corpusMarker: string | null
    writes: SortIndexWrite[]
  }) => void
}

export function ExpandableFileList({
  projectId, files, activeFileId, fileProgress,
  suggestionFileIds, validationCount, countStructural, delivers, getTokenForFile, onSelectFile, onShowDetails, onRename, onMove, onExport, onAssignWork, onSegmentation, onReimport, onUploadRecordings, onDelete,
  assignedFileIds,
  onApplySuggestion, onRenameCorpus, downloadOriginalDisabledReason,
  hasActiveChapters, getActiveChapterHealth, activeChapterHealthSignal,
  deferSectionProgress,
  lane = "",
  filterFocus,
  canReorderFiles = false,
  onReorderFiles,
  onMoveFileToGroup,
}: Props) {
  const t = useT()
  const { expanded, toggle } = useSidebarExpansion(projectId)
  const { members: collapsed, toggle: toggleCollapsed } = usePersistedToggleSet(
    `aquilla:sidebar:corpus-collapsed:${projectId}`,
  )
  const [editingFileId, setEditingFileId] = useState<string | null>(null)
  const [filter, setFilter] = useState("")
  const [editingCorpus, setEditingCorpus] = useState<string | null>(null)
  const { requestScrollToSection } = useEditorScroll()
  // AQU-1531: the dock mounts only the active panel, so a "Choose file" click
  // that opens this panel can only be answered from here, once the box exists.
  const filterInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!filterFocus) return
    filterFocus.register(() => filterInputRef.current?.focus())
    return () => filterFocus.register(null)
  }, [filterFocus])
  const originalSourceIds = useOriginalSourceFlags(projectId, files, getTokenForFile)
  // AQU-894: see shouldDimUnassigned — false is the state that leaves every
  // row alone, and it is what an unassigned caller and a non-assigning team
  // both land in without either of them configuring anything. An omitted prop
  // collapses into the same "nothing assigned" case rather than a second one.
  const assigned = assignedFileIds ?? EMPTY_ASSIGNED
  const dimUnassigned = shouldDimUnassigned(assigned)

  // AQU-1326: this prefetch is deliberately eager, but on a file OPEN it lands
  // just ahead of the cell stream and takes a slot from it — the sidebar's
  // progress spine is not what the user is waiting for. Held until the editor's
  // first cell page has painted; the effect re-runs the moment that flips, so
  // the prefetch still happens, just behind the cells.
  useEffect(() => {
    if (deferSectionProgress) return
    if (activeFileId) prefetchFileProgress(projectId, activeFileId, getTokenForFile, lane)
    for (const fileId of expanded) prefetchFileProgress(projectId, fileId, getTokenForFile, lane)
  }, [activeFileId, deferSectionProgress, expanded, getTokenForFile, lane, projectId])

  // COMEANDSEE slice 1 (board 77): the Subtitles → Dub link marks.
  const fileLinks = useMemo(() => buildFileLinks(files), [files])
  const groups = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    // AQU-1937: the filter finds a file by what the row shows AND its stored name.
    const filtered = needle
      ? files.filter((f) => f.name.toLowerCase().includes(needle) || fileDisplayName(f).toLowerCase().includes(needle))
      : files
    // Question 280: files joined by a reference are drawn together, under
    // their shared group row (option 2), where the first of them sits.
    const sets = joinedFileSets(files)
    return groupByCorpus(filtered).map((group) => {
      const { files: ordered, groups: joined } = orderWithJoinedGroups(group.files, sets)
      return { ...group, files: ordered, joined }
    })
  }, [files, filter])
  const [foldedJoins, setFoldedJoins] = useState<ReadonlySet<string>>(() => new Set())
  const toggleJoin = (key: string) => setFoldedJoins((prev) => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const isFolded = (join: JoinedGroup) => foldedJoins.has(join.key)
  // Opening a file inside a folded group unfolds it, so the open file's row is
  // never hidden behind a fold it did not ask for.
  const [unfoldedFor, setUnfoldedFor] = useState(activeFileId)
  if (unfoldedFor !== activeFileId) {
    setUnfoldedFor(activeFileId)
    const holding = activeFileId
      ? groups.flatMap((g) => [...g.joined.values()]).find((j) => j.fileIds.includes(activeFileId))
      : undefined
    if (holding && foldedJoins.has(holding.key)) {
      setFoldedJoins((prev) => new Set([...prev].filter((key) => key !== holding.key)))
    }
  }
  const openReferences = useOpenReferencesMenu()

  // AQU-1084: one-click jump to a Testament for full-Bible projects. Decided
  // with QA (2026-09-02): the control never hides or collapses anything on the
  // user's behalf — it expands the chosen group if it was collapsed and scrolls
  // its header to the top, and leaves the other group exactly as the user had
  // it. Offered only when both testaments are present (unfiltered), since with
  // one there is nothing to jump past.
  const showTestamentJump = useMemo(() => {
    const labels = new Set(groupByCorpus(files).map((g) => g.label))
    return labels.has("OT") && labels.has("NT")
  }, [files])
  // AQU-1569 — hand-placed file order.
  //
  // Deliberately OFF while the filter box has text. `planFileMove` positions a
  // file within the list it is given, and under a filter that list is a subset:
  // a renumber computed over it would stamp indices that push every hidden file
  // of the group to the end. Reordering a list you can only partly see is also
  // not a thing anyone means to do.
  const reorderEnabled = canReorderFiles && onReorderFiles !== undefined && filter.trim() === ""
  // AQU-1702: a cross-group drag writes the group AND the slot, so it needs
  // the handler that can do both. Without it the gesture stays refused.
  const crossGroupEnabled = reorderEnabled && onMoveFileToGroup !== undefined
  const [drag, setDrag] = useState<{ fileId: string; group: string } | null>(null)
  const [drop, setDrop] = useState<DropPreview | null>(null)
  const [resetGroup, setResetGroup] = useState<CorpusGroupForReset | null>(null)

  function endDrag() {
    setDrag(null)
    setDrop(null)
  }

  function submit(writes: SortIndexWrite[]) {
    if (writes.length > 0) onReorderFiles?.(writes)
  }

  /**
   * What a cross-group drop would write, or null when this list cannot do one
   * at all (no handler, or the drag left the file list). The arithmetic and
   * the refusal both come from `planFileRegroup`, so the preview under the
   * pointer and the write on release are the same decision.
   */
  function planRegroup(
    resolution: Extract<SidebarFileDrop, { kind: "regroup" }>,
  ): FileRegroupPlan | null {
    if (!crossGroupEnabled) return null
    const file = files.find((f) => f.id === resolution.fileId)
    const target = groups.find((group) => group.label === resolution.group)
    if (!file || !target) return null
    const targetFiles = target.files.filter((f) => f.id !== file.id)
    const targetDrawn = drawnFiles(targetFiles, target.joined, isFolded)
    return planFileRegroup({
      file,
      targetGroup: target.label,
      targetFiles,
      // The slot is counted in the rows drawn; the write, over every file.
      toPosition: resolution.toPosition === null
        ? null
        : slotInFullList(targetFiles, targetDrawn, resolution.toPosition),
    })
  }

  function handleDragStart(event: DragStartEvent) {
    const group = readSidebarGroup(event.active.data.current)
    if (group === null) return
    setDrag({ fileId: String(event.active.id), group })
  }

  function handleDragOver(event: DragOverEvent) {
    const resolution = resolveSidebarFileDrop(event.active, event.over)
    const next = previewDrop(resolution, planRegroup)
    setDrop((current) => sameDropPreview(current, next) ? current : next)
  }

  function handleDragEnd(event: DragEndEvent) {
    const resolution = resolveSidebarFileDrop(event.active, event.over)
    endDrag()
    if (resolution.kind === "regroup") {
      const plan = planRegroup(resolution)
      // A refusal has already said why, under the pointer. Writing nothing
      // is the whole point of it.
      if (plan === null || !plan.ok) return
      onMoveFileToGroup?.({
        fileId: resolution.fileId,
        corpusMarker: plan.corpusMarker,
        writes: plan.writes,
      })
      return
    }
    if (resolution.kind !== "move") return
    const target = groups.find((group) => group.label === resolution.group)
    if (!target) return
    submit(planDrawnMove(target.files, drawnFiles(target.files, target.joined, isFolded), resolution.fileId, resolution.toPosition))
  }

  const draggedName = drag ? files.find((file) => file.id === drag.fileId)?.name ?? "" : ""

  const groupEls = useRef(new Map<string, HTMLDivElement>())
  const visibleGroupLabels = useMemo(() => new Set(groups.map((g) => g.label)), [groups])
  function jumpToGroup(label: string) {
    if (collapsed.has(label)) toggleCollapsed(label)
    groupEls.current.get(label)?.scrollIntoView({ block: "start" })
  }

  return (
    <>
      <div className="px-2 py-2">
        <InputGroup className="h-7 rounded-xl">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            ref={filterInputRef}
            type="text"
            role="searchbox"
            name="aquilla-file-filter-query"
            aria-label={t("nav.fileList.filterFiles")}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-1p-ignore="true"
            data-lpignore="true"
            data-form-type="other"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("nav.fileList.filterPlaceholder")}
            className="text-xs"
          />
          {filter && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                type="button"
                size="icon-xs"
                onClick={() => setFilter("")}
                aria-label={t("nav.fileList.clearFilter")}
              >
                <X />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
        {showTestamentJump && (
          <ButtonGroup
            aria-label={t("nav.fileList.jumpToTestament")}
            className="mt-2 w-full *:flex-1"
          >
            {/* i18n-exempt: "OT"/"NT" are the groups' identity strings (see
                CorpusGroup.label); only the button text is translated. */}
            {(["OT", "NT"] as const).map((testament) => (
              <Button
                key={testament}
                type="button"
                variant="outline"
                size="xs"
                disabled={!visibleGroupLabels.has(testament)}
                onClick={() => jumpToGroup(testament)}
              >
                {testament === "OT"
                  ? t("importExport.helloao.presetOldTestament")
                  : t("importExport.helloao.presetNewTestament")}
              </Button>
            ))}
          </ButtonGroup>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <FileReorderDnd
          enabled={reorderEnabled}
          overlay={draggedName ? <FileDragPreview name={draggedName} /> : null}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragEnd={handleDragEnd}
          onDragCancel={endDrag}
        >
        <div className="p-2 space-y-2">
          {groups.length === 0 && (
            <p className="px-2 text-sm text-muted-foreground">
              {filter
                ? t("nav.fileList.noFilesMatch", { filter })
                : t("nav.fileList.noFilesImported")}
            </p>
          )}
          {groups.map((group) => {
            // group.label is the stable identity string (compared/keyed on
            // below); group.labelKey, set only on the synthetic "Ungrouped"
            // bucket, is what's actually shown to the user.
            const displayLabel = group.labelKey ? t(group.labelKey) : group.label
            const showHeader = groups.length > 1 || group.label !== "Ungrouped"
            const isCollapsed = showHeader && collapsed.has(group.label)
            // Derived groups (members grouped by bookCode, not by their own
            // corpusMarker) can't be renamed: renameCorpus would skip them.
            const canEditCorpus =
              showHeader && group.label !== "Ungrouped" && onRenameCorpus !== undefined && !group.derived
            const isEditingCorpus = editingCorpus === group.label
            // AQU-1569: a group of one has nothing to reorder INSIDE it, and
            // "Reset order" only means something once a file in it has been
            // placed. AQU-1702: its one file can still be dragged OUT, so the
            // grip is offered whenever there is another group to drag it to.
            const canReorderGroup = reorderEnabled && group.files.length > 1
            const canDragFromGroup =
              canReorderGroup || (crossGroupEnabled && groups.length > 1)
            const canResetGroup = reorderEnabled && hasPlacedFiles(group.files)
            // Every group is a slotted drop target while reordering is on —
            // including a group of one, which a file from elsewhere can land
            // above or below.
            const rowsSortable = reorderEnabled
            const preview = drop?.group === group.label ? drop : null
            // Question 280: the rows drawn (a folded group shows its group row
            // only), which the drag list, the insert marker and a drop all count
            // in; and the steps Move up/down takes, a joined group being one.
            const drawn = drawnFiles(group.files, group.joined, isFolded)
            const steps = drawnFiles(group.files, group.joined, () => true)
            const dropState: GroupDropState =
              preview === null ? null : preview.refusal ? "refused" : "target"
            const dropMessage = preview === null ? null
              : preview.refusal === "derived-group"
                ? t("nav.fileList.regroupStaysInGroup", {
                    name: draggedName,
                    group: preview.landsIn ?? "",
                  })
                : preview.refusal === "unsupported"
                  ? t("nav.fileList.reorderWrongGroup")
                  : t("nav.fileList.regroupHint", { name: draggedName, group: displayLabel })
            // A project whose files are all ungrouped shows no header
            // (showHeader is false), but its one group can still be given an
            // order — so the control cannot live only inside the header, or
            // that project would have no way back to the automatic order.
            const resetOrderButton = (
              <AppTooltip content={t("nav.fileList.resetOrder", { group: displayLabel })} side="right">
                <button
                  type="button"
                  className="rounded-md p-0.5 transition-colors hover:text-foreground"
                  // Confirmed before it runs: the hand-placed order is work,
                  // it is shared with the whole project, and clearing it
                  // cannot be undone from here.
                  onClick={(e) => {
                    e.stopPropagation()
                    setResetGroup({
                      label: group.label,
                      displayLabel,
                      writes: planFileOrderReset(group.files),
                    })
                  }}
                  aria-label={t("nav.fileList.resetOrder", { group: displayLabel })}
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              </AppTooltip>
            )
            return (
              // The group is the drop boundary: dropping a file inside it
              // reorders, dropping it on another group moves it there
              // (AQU-1702). "Move to corpus…" is the same move without a drag.
              <CorpusGroupFrame
                key={group.label}
                droppable={reorderEnabled}
                label={group.label}
                dropState={dropState}
                groupRef={(el) => {
                  if (el) groupEls.current.set(group.label, el)
                  else groupEls.current.delete(group.label)
                }}
              >
                {showHeader && (
                  <div className="group/corpus flex items-center gap-1 px-1 pb-1 text-[10px] text-muted-foreground">
                    <button
                      type="button"
                      className="flex flex-1 items-center gap-1 rounded-lg px-1 py-0.5 text-start transition-colors hover:text-foreground"
                      onClick={() => toggleCollapsed(group.label)}
                      aria-expanded={!isCollapsed}
                      aria-label={
                        isCollapsed
                          ? t("nav.fileList.expandGroup", { group: displayLabel })
                          : t("nav.fileList.collapseGroup", { group: displayLabel })
                      }
                    >
                      <ChevronDown
                        className={cn("h-3 w-3", isCollapsed && "-rotate-90")}
                      />
                      {!isEditingCorpus && <span>{displayLabel}</span>}
                    </button>
                    {isEditingCorpus && (
                        <input
                          autoFocus
                          autoComplete="off"
                          aria-label={t("nav.fileList.renameGroup", { group: displayLabel })}
                          defaultValue={group.label}
                          onClick={(e) => e.stopPropagation()}
                          onBlur={(e) => {
                            const next = e.currentTarget.value.trim()
                            setEditingCorpus(null)
                            if (next && next !== group.label) onRenameCorpus?.(group.label, next)
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur() }
                            else if (e.key === "Escape") { e.preventDefault(); setEditingCorpus(null) }
                          }}
                          className="flex-1 rounded-lg bg-background px-1.5 text-[11px] normal-case tracking-normal outline-none"
                        />
                    )}
                    {canEditCorpus && !isEditingCorpus && (
                      <AppTooltip content={t("nav.fileList.renameGroup", { group: displayLabel })} side="right">
                        <button
                          type="button"
                          className="rounded-md p-0.5 transition-colors hover:text-foreground"
                          onClick={(e) => { e.stopPropagation(); setEditingCorpus(group.label) }}
                          aria-label={t("nav.fileList.renameGroup", { group: displayLabel })}
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      </AppTooltip>
                    )}
                    {canResetGroup && !isEditingCorpus && resetOrderButton}
                  </div>
                )}
                {!showHeader && canResetGroup && (
                  <div className="flex justify-end px-1 pb-1 text-[10px] text-muted-foreground">
                    {resetOrderButton}
                  </div>
                )}
                {dropMessage !== null && (
                  // What the drop will do, in words — the ring alone cannot
                  // say "this one is refused, and here is why", and a drop
                  // that silently does nothing is indistinguishable from a
                  // drop that failed. Shown even on a collapsed group, where
                  // there are no rows to carry the message otherwise.
                  <p
                    role="status"
                    className="mx-1 mb-1 rounded-md bg-muted px-2 py-1 text-[10px] leading-snug text-muted-foreground"
                  >
                    {dropMessage}
                  </p>
                )}
                {!isCollapsed && (
                  <GroupFileRows
                    sortable={rowsSortable}
                    label={group.label}
                    fileIds={drawn.map((file) => file.id)}
                  >
                    {drawn.map((file, position) => {
                      const canExpand = fileHasSections(file)
                        || (file.id === activeFileId && hasActiveChapters === true)
                      const isExpanded = canExpand && expanded.has(file.id)
                      const isEditing = editingFileId === file.id
                      // Question 280: a joined file sits under its group row.
                      const join = group.joined.get(file.id)
                      const joinFolded = join ? isFolded(join) : false
                      // Not while renaming: the row holds a text input, and a
                      // drag ancestor takes the pointer away from selecting inside it.
                      // A joined file moves with its group, so it is not dragged alone.
                      const isDraggable = canDragFromGroup && !isEditing && !join
                      const joinedRow = join && join.fileIds[0] === file.id ? (() => {
                        const members = join.fileIds.map((id) => files.find((f) => f.id === id)).filter((f) => f !== undefined)
                        // The open file when it is one of them, else the one
                        // that refers to the other, so its cards are the ones shown.
                        const target = members.find((f) => f.id === activeFileId)
                          ?? members.find((f) => (f.references?.length ?? 0) > 0)
                          ?? members[0]
                        return (
                          <JoinedGroupRow
                            name={joinedGroupName(members.map((f) => fileDisplayName(f)))}
                            count={members.length}
                            collapsed={joinFolded}
                            onToggle={() => toggleJoin(join.key)}
                            onOpenReferences={openReferences && target ? (el) => openReferences(target.id, el) : undefined}
                          />
                        )
                      })() : null
                      return (
                        <FileListRow
                          key={file.id}
                          sortable={rowsSortable}
                          id={file.id}
                          group={group.label}
                          draggable={isDraggable}
                          handleLabel={isDraggable ? t("nav.fileList.reorderHandle", { name: file.name }) : null}
                          insertBefore={preview !== null && preview.refusal === null && preview.toPosition === position}
                        >
                          {joinedRow}
                          {!(join && joinFolded) && (
                          <div
                            onPointerEnter={() => prefetchFileProgress(projectId, file.id, getTokenForFile, lane)}
                            onFocusCapture={() => prefetchFileProgress(projectId, file.id, getTokenForFile, lane)}
                          >
                          <FileRowSlot
                            file={file}
                            active={file.id === activeFileId}
                            expanded={isExpanded}
                            expandable={canExpand}
                            // Each file draws its own bar, re-stamped per file by the
                            // workspace (`pairFileProgress`, `ownDeliversFileProgress`).
                            progress={fileProgress.get(file.id)}
                            unassigned={dimUnassigned && !assigned.has(file.id)}
                            linkDirection={join ? undefined : fileLinks.get(file.id)?.direction}
                            linkOtherName={join ? undefined : fileLinks.get(file.id)?.otherName}
                            indent={join !== undefined}
                            hasSuggestion={suggestionFileIds.has(file.id)}
                            editing={isEditing}
                            onEditCommit={(name) => {
                              setEditingFileId(null)
                              if (name !== file.name) onRename(file.id, name)
                            }}
                            onEditCancel={() => setEditingFileId(null)}
                            onToggleExpand={() => toggle(file.id)}
                            onSelect={() => onSelectFile(file.id)}
                            onShowDetails={onShowDetails ? () => onShowDetails(file.id) : undefined}
                            onStartRename={() => setEditingFileId(file.id)}
                            onMove={() => onMove(file.id)}
                            onExport={onExport ? () => onExport(file.id) : undefined}
                            onAssignWork={onAssignWork ? () => onAssignWork(file.id) : undefined}
                            onSegmentation={onSegmentation ? () => onSegmentation(file.id) : undefined}
                            onReimport={onReimport ? () => onReimport(file.id) : undefined}
                            onUploadRecordings={onUploadRecordings ? () => onUploadRecordings(file.id) : undefined}
                            onDelete={onDelete ? () => onDelete(file.id) : undefined}
                            onDownloadOriginal={
                              !downloadOriginalDisabledReason && originalSourceIds.has(file.id)
                                ? () => { void downloadImportedOriginal({
                                    projectId,
                                    file,
                                    getToken: getTokenForFile,
                                  }) }
                                : undefined
                            }
                            downloadOriginalDisabledReason={
                              downloadOriginalDisabledReason && originalSourceIds.has(file.id)
                                ? downloadOriginalDisabledReason
                                : undefined
                            }
                            onApplySuggestion={
                              onApplySuggestion ? () => onApplySuggestion(file.id) : undefined
                            }
                            // A joined file moves with its group, as for a drag:
                            // no Move up/down. Others step over a joined group
                            // as one row.
                            reorder={canReorderGroup && !join ? {
                              onUp: () => submit(planDrawnMove(group.files, steps, file.id, steps.indexOf(file) - 1)),
                              onDown: () => submit(planDrawnMove(group.files, steps, file.id, steps.indexOf(file) + 1)),
                              canUp: steps.indexOf(file) > 0,
                              canDown: steps.indexOf(file) < steps.length - 1,
                            } : undefined}
                          />
                          {isExpanded && (
                            <FileSectionGrid
                              projectId={projectId}
                              fileId={file.id}
                              validationCount={validationCount}
                              countStructural={countStructural}
                              // Question 276: a file's own Delivers over its language's.
                              delivers={fileDelivers(file, delivers ?? null)}
                              getTokenForFile={getTokenForFile}
                              getChapters={file.id === activeFileId ? getActiveChapterHealth : undefined}
                              chaptersSignal={file.id === activeFileId ? activeChapterHealthSignal : undefined}
                              deferFetch={deferSectionProgress}
                              lane={lane}
                              onSectionClick={(label) => {
                                if (file.id !== activeFileId) {
                                  onSelectFile(file.id, { sectionLabel: label })
                                  // AQU-250/254: stamp the fileId so ScrollToGroupHandler
                                  // skips this request if cells still belong to the OLD file.
                                  setTimeout(() => requestScrollToSection(label, file.id), 100)
                                } else {
                                  onSelectFile(file.id, { sectionLabel: label })
                                  requestScrollToSection(label, file.id)
                                }
                              }}
                            />
                          )}
                          </div>
                          )}
                        </FileListRow>
                      )
                    })}
                  </GroupFileRows>
                )}
              </CorpusGroupFrame>
            )
          })}
        </div>
        </FileReorderDnd>
      </div>
      {/* AQU-1569: clearing a group's hand-placed order is shared and cannot be
          undone from here, so it asks first. */}
      <AlertDialog
        open={resetGroup !== null}
        onOpenChange={(open) => { if (!open) setResetGroup(null) }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("nav.fileList.resetOrderTitle", { group: resetGroup?.displayLabel ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("nav.fileList.resetOrderDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const pending = resetGroup
                setResetGroup(null)
                if (pending) submit(pending.writes)
              }}
            >
              {t("nav.fileList.resetOrderConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )

}
