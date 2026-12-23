// AQU-1092…1098: the project plan — the dashboard's centrepiece.
//
// Rows are PLANNING UNITS grouped by status, in urgency order, because the
// grouping IS the answer: "what needs me today" is readable before any
// individual row is. Overdue sits at the top as the only group anyone acts on
// now; Done sinks to the bottom, present as evidence but out of the way.
// Empty groups are dropped, so a healthy project reads as a short page.
//
// Nothing here names the unit. It is a Bible book in one project, an episode
// in another, a document in a third — so the heading is "Plan" and the summary
// says "2 of 6 done".
//
// AQU-1096 asks that the table be sortable or filterable. The grouping already
// brings live work to the top, but sixty-six rows need more than that, and the
// Files card this replaced had a name filter that went with it — so the second
// header row carries four controls: a name filter, an arrangement toggle, a
// "needs a date" narrowing, and per-group folds.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Search, X, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, CalendarOff, AlertTriangle, Folder,
} from "lucide-react"
import { groupPlanUnitsByFolder } from "@/lib/plan/plan-folders"
import { useT } from "@/lib/i18n/I18nProvider"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { TableEmptyState } from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  audioFileIds,
  filterPlanUnits,
  groupPlanUnits,
  planHasAudio,
  textFileIds,
  planSummary,
  planUnitId,
  PLAN_STATUS_LABEL_KEY,
  type PlanUnit,
  type PlanUnitStatus,
  planUnitStatus,
  PLAN_GROUP_ORDER,
} from "@/lib/plan/plan-status"
import type { LaneDelivers } from "@/lib/lanes/lane-delivers"
import {
  loadCollapsedGroups,
  loadPlanView,
  saveCollapsedGroups,
  savePlanView,
  toggleCollapsedGroup,
  type PlanViewMode,
  loadCollapsedFolders,
  saveCollapsedFolders,
  toggleCollapsedFolder,
} from "@/lib/plan/plan-view"
import type { PlanStatus } from "@/hooks/useProjectPlan"
import { PLAN_TONE } from "./plan-tone"
import { PlanRow } from "./PlanRow"

/**
 * The line of small print on the right of each group header. It exists because
 * a group whose membership nobody can predict reads as a bug — and AQU-1278's
 * group is the one that most needs it, since "nearly" is a rule rather than a
 * fact a reader can see in the row. Its hint spells the threshold out.
 *
 * TYPE-CHECKED, unlike `PLAN_GROUP_ORDER`: this is an exhaustive Record, so a
 * status added to the union without a hint here fails the build rather than
 * rendering a group with a blank margin.
 */
/** A folder header's tally, one term per status present: "3 done". */
const FOLDER_TALLY_KEY: Record<PlanUnitStatus, string> = {
  overdue: "org.projectOverview.plan.folderTallyOverdue",
  soon: "org.projectOverview.plan.folderTallySoon",
  nearly_complete: "org.projectOverview.plan.folderTallyNearlyComplete",
  in_progress: "org.projectOverview.plan.folderTallyInProgress",
  not_started: "org.projectOverview.plan.folderTallyNotStarted",
  done: "org.projectOverview.plan.folderTallyDone",
}

// Nearly complete has no hint (Sam, 2026-10-14): its rule ("within 6% or 7
// cells of done") is the board's arithmetic, not something a manager needs to
// read on every header.
const GROUP_HINT_KEY: Partial<Record<PlanUnitStatus, string>> = {
  overdue: "org.projectOverview.plan.groupHintOverdue",
  soon: "org.projectOverview.plan.groupHintSoon",
  in_progress: "org.projectOverview.plan.groupHintInProgress",
  not_started: "org.projectOverview.plan.groupHintNotStarted",
  done: "org.projectOverview.plan.groupHintDone",
}

/** One language the plan can be read in. `tag` is "" for the project default. */
export interface PlanLaneOption {
  tag: string
  label: string
}

/**
 * Which language the plan is counting, as a menu rather than a caption.
 *
 * A MENU, NOT A ROW OF TABS. The Progress card above uses tabs because it has
 * an "All" and rarely more than a few lanes to show; a project can carry many
 * target languages, and a row of them would push the summary pills and the
 * whole control strip onto another line on exactly the projects that need the
 * board most. The trigger reads as the caption it replaces, so the heading is
 * still "Plan · Spanish" at a glance and only turns out to be a control when
 * you go for it.
 *
 * NO "ALL" HERE. Every number on this board — a percentage, a shortfall, a
 * link into the editor — belongs to one language. "All" would have to mean
 * some blend of them, and the honest blend does not exist.
 */
function PlanLanePicker({ lanes, lane, onChange }: {
  lanes: PlanLaneOption[]
  lane: string
  onChange: (lane: string) => void
}) {
  const t = useT()
  // An unknown tag falls back to the first lane rather than rendering blank:
  // the board IS showing something, and the picker has to name it.
  const current = lanes.find((l) => l.tag === lane) ?? lanes[0]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="plan-lane-picker"
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="-my-1 ms-1 h-6 gap-1 px-1.5 text-xs font-normal"
            aria-label={t("org.projectOverview.plan.laneMenuAria", { language: current?.label ?? "" })}
          >
            {current?.label}
            <ChevronDown className="h-3 w-3" />
          </Button>
        }
      />
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={lane} onValueChange={onChange}>
          {lanes.map((option) => (
            <DropdownMenuRadioItem
              key={option.tag}
              value={option.tag}
              data-testid={`plan-lane-option-${option.tag || "default"}`}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A figure and its label. The numeral is rendered outside the translated
 * string so it can carry the weight that makes the strip scannable; the label
 * keeps every word — and the total — inside translatable text.
 */
function PlanStat({ value, label, tone, testId }: {
  value: number
  label: string
  /**
   * AQU-1278: the status this figure counts, which colours the pill from the
   * SAME table the group headers and the inspector's pill read
   * (`plan-tone.ts`). Grey for a pill that counts no single status — "5 of 66
   * done" spans the whole board — and grey was every pill's colour before this,
   * which made the strip a row of identical lozenges with the one number a
   * manager acts on hidden among them.
   *
   * Overdue's tone IS the destructive pair this used to hard-code, so that pill
   * does not move; it just stops being a special case.
   */
  tone?: PlanUnitStatus
  testId: string
}) {
  const toned = tone ? PLAN_TONE[tone] : null
  return (
    // Laid out as inline text, NOT as a flex row: flex would put the numeral
    // and the label in separate boxes with only a `gap` between them, which
    // looks spaced but reads as "1of 3 done" to anything consuming the text —
    // a screen reader, a copy-paste, an assertion. Inline flow gives a real
    // word space and the baseline alignment the design wants for free.
    <span
      data-testid={testId}
      className={`whitespace-nowrap rounded-full px-[11px] py-1 text-[12.5px] ${
        toned ? `${toned.bg} ${toned.text}` : "bg-muted text-muted-foreground"
      }`}
    >
      <b
        className={`me-0.5 text-sm font-semibold tabular-nums ${
          toned ? toned.text : "text-foreground"
        }`}
      >
        {value}
      </b>{" "}
      {label}
    </span>
  )
}

export function PlanBoard({
  units, now, projectId, selectedId, onSelect, actions, emptyAction,
  status = "ready", onRetry, orderRef,
  shortChaptersByUnit, frontMatterShortUnits, assigneesByUnit, onOpenShortfall, laneLabel, lanes, lane, onLaneChange,
  recordsAudio = false,
  delivers = null,
}: {
  units: PlanUnit[]
  now: number
  /**
   * Media redesign slice 1: what the board's language delivers. An Audio
   * language owes no text on any file — no "to translate", no text bar — and a
   * Text and audio one owes it on every file. Text, and a language nobody has
   * chosen for, keep the board's evidence (`textFileIds`), exactly as before.
   */
  delivers?: LaneDelivers | null
  /**
   * AQU-1954: the "Records audio" switch of the language the board is reading.
   * On, every file is expected to carry audio, so every row has an audio bar
   * and is judged on its takes. Off, only files with a take or a cue sheet are.
   */
  recordsAudio?: boolean
  /** Scopes the per-project group folds. Null while the route id is unresolved. */
  projectId: string | null
  selectedId: string | null
  onSelect: (id: string | null) => void
  /**
   * The plan read's state. Without it an empty `units` means three different
   * things — still loading, failed, or genuinely nothing to plan — and the
   * board would tell a PM with sixty-six books that their project is empty.
   */
  status?: PlanStatus
  /** Retries a failed read. */
  onRetry?: () => void
  /**
   * Receives the rows as drawn, in drawn order. The inspector's prev/next
   * buttons live outside this component but must walk exactly what is on
   * screen, and the filters and folds that decide that are state in here.
   * A ref rather than a callback: the parent reads it in an event handler,
   * so there is nothing to re-render and no update loop to create.
   */
  orderRef?: React.MutableRefObject<PlanUnit[]>
  /** Export controls etc., rendered beside the summary. */
  actions?: React.ReactNode
  /** The one action that creates rows, offered when there are none. */
  emptyAction?: React.ReactNode
  /**
   * AQU-1278. Which chapters of a unit are still short, keyed by `planUnitId`
   * — the row draws them as "chapters 3, 9, 41".
   *
   * The board only ROUTES this; it never fetches it. The chapter detail comes
   * from a per-unit read, and a board that fired one of those per row would
   * open sixty-six requests to draw a plan nobody has scrolled to yet. The
   * owner (ProjectOverview) fetches for the rows it decides are worth it and
   * hands back a map, so a unit with no entry simply draws no chapter line.
   */
  shortChaptersByUnit?: ReadonlyMap<string, string[]>
  /**
   * AQU-1493. The units whose book front matter is short too, keyed by
   * `planUnitId`, so the row says "front matter and chapters 2 and 3".
   * Routed like `shortChaptersByUnit`, from the same owner.
   */
  frontMatterShortUnits?: ReadonlySet<string>
  /**
   * AQU-1278. Who is working on each unit, keyed by `planUnitId`.
   *
   * Typed structurally rather than imported from `@/lib/sync/assignments`: the
   * board renders a name and keys by an id, and nothing else about an
   * assignment record is its business — so the assignment read can grow
   * fields without touching this signature.
   */
  assigneesByUnit?: ReadonlyMap<string, readonly { userId: number; username: string | null }[]>
  /**
   * AQU-1278. Open the editor at this unit's FIRST OUTSTANDING CELL — the one
   * link that turns "4 cells short" into work. Routed, not implemented: the
   * board has no idea where the editor lives or how a workspace is opened,
   * and ProjectOverview already owns both.
   */
  onOpenShortfall?: (unit: PlanUnit) => void
  /**
   * AQU-1278: the language whose numbers the board is showing, named beside
   * the heading. The lane tabs that choose it live in the Progress card a
   * screen above, so a reader standing at the board had no way to tell which
   * language they were reading without scrolling up. Null on a project with
   * one language, where there is nothing to tell apart.
   */
  laneLabel?: string | null
  /**
   * AQU-1278 (Sam, 2026-09-17): the languages this plan can be read in, and
   * which one it is reading.
   *
   * THE BOARD HAS ALWAYS BEEN PER-LANGUAGE and never said so where you could
   * act on it. The only lane control on the page sits inside the Progress card
   * far above, and nothing there suggests it also decides which language the
   * plan below is counting — Sam did not know it did. Worse, that control has
   * an "All" option the plan cannot honour: a plan is one language's, so "All"
   * quietly fell back to the default lane while the reader believed they were
   * seeing everything.
   *
   * So the board gets its own picker, over REAL LANES ONLY, next to the
   * heading it labels. It drives the same selection the Progress card does —
   * one page, one answer to "which language am I looking at" — which turns a
   * hidden coupling into a visible one. Absent (or a single-lane project), the
   * static `laneLabel` renders exactly as before.
   */
  lanes?: PlanLaneOption[]
  /** The lane tag being read: "" is the project's default language. */
  lane?: string
  onLaneChange?: (lane: string) => void
}) {
  const t = useT()
  const listRef = useRef<HTMLDivElement | null>(null)

  // Both narrowings are EPHEMERAL. A filter that survived a reload would hide
  // rows on arrival with no visible cause, which is how a PM concludes their
  // data is missing.
  const [query, setQuery] = useState("")
  const [needsDateOnly, setNeedsDateOnly] = useState(false)
  // Arrangement is a working style, so it persists globally; folds belong to
  // the project whose groups they hide. See `plan-view.ts`.
  const [view, setView] = useState<PlanViewMode>(() => loadPlanView())
  const [collapsed, setCollapsed] = useState<Set<PlanUnitStatus>>(() => loadCollapsedGroups(projectId))
  useEffect(() => setCollapsed(loadCollapsedGroups(projectId)), [projectId])
  // The in-order arrangement's folds, kept apart from the status folds: a
  // reader who folds Season 2 has said nothing about Not started.
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => loadCollapsedFolders(projectId))
  useEffect(() => setCollapsedFolders(loadCollapsedFolders(projectId)), [projectId])

  const chooseView = useCallback((next: PlanViewMode) => {
    setView(next)
    savePlanView(next)
  }, [])

  const toggleGroup = useCallback((status: PlanUnitStatus) => {
    setCollapsed((prev) => {
      const next = toggleCollapsedGroup(prev, status)
      saveCollapsedGroups(projectId, next)
      return next
    })
  }, [projectId])

  const toggleFolder = useCallback((key: string) => {
    setCollapsedFolders((prev) => {
      const next = toggleCollapsedFolder(prev, key)
      saveCollapsedFolders(projectId, next)
      return next
    })
  }, [projectId])

  const clearFilters = useCallback(() => {
    setQuery("")
    setNeedsDateOnly(false)
  }, [])

  const filtering = query.trim().length > 0 || needsDateOnly
  const visible = useMemo(
    () => filterPlanUnits(units, { query, needsDateOnly }),
    [units, query, needsDateOnly],
  )
  const audioFiles = useMemo(() => audioFileIds(units, recordsAudio), [units, recordsAudio])
  // AQU-955: the mirror set — which files carry TEXT work. Same rule as
  // `audioFiles`: derived from the UNFILTERED units, because whether a file is
  // audio-only is a fact about the file and must not change when the search
  // box hides its siblings.
  const textFiles = useMemo(() => textFileIds(units, delivers), [units, delivers])
  // `audioFiles` comes from the UNFILTERED units and is handed in rather than
  // re-derived: see groupPlanUnits' own note on why a search box must not be
  // able to change which group a row is in.
  const groups = useMemo(
    () => groupPlanUnits(visible, now, audioFiles, textFiles),
    [visible, now, audioFiles, textFiles],
  )
  // AQU-1278: the in-order arrangement is grouped too — by the project's
  // folders, the way the editor's sidebar groups its files, with one group
  // for everything where a project has none. See `plan-folders.ts`.
  const folders = useMemo(() => groupPlanUnitsByFolder(visible), [visible])

  // AQU-1278: COLLAPSE ALL (Sam, 2026-09-17). One control, two states: it
  // reads "Collapse all" while any group on screen is open and "Expand all"
  // once every one is folded. It sets the same per-project folds the group
  // chevrons set, so a single chevron afterwards opens just that group and
  // nothing new is remembered. This is what AQU-1255's five-row cap was
  // reaching for — a board short enough to take in at once — and it gets there
  // without hiding a row: every header keeps its count.
  //
  // "All folded" is judged over the groups DRAWN, not over every status: a
  // project with no Done units has no Done group to fold, and a button that
  // never said "Expand all" because an absent group was "still open" would be
  // a button that never worked. Expanding clears the set outright, so a group
  // folded earlier and filtered away today comes back open too.
  //
  // In the in-order arrangement the same button folds the FOLDERS instead;
  // each arrangement keeps its own folds.
  const allFolded = view === "order"
    ? folders.length > 0 && folders.every((f) => collapsedFolders.has(f.key))
    : groups.length > 0 && groups.every((g) => collapsed.has(g.status))
  const toggleAll = useCallback(() => {
    if (view === "order") {
      setCollapsedFolders((prev) => {
        const next = allFolded ? new Set<string>() : new Set([...prev, ...folders.map((f) => f.key)])
        saveCollapsedFolders(projectId, next)
        return next
      })
      return
    }
    setCollapsed((prev) => {
      const next = allFolded
        ? new Set<PlanUnitStatus>()
        : new Set<PlanUnitStatus>([...prev, ...groups.map((g) => g.status)])
      saveCollapsedGroups(projectId, next)
      return next
    })
  }, [view, allFolded, folders, groups, projectId])

  /**
   * What a folder header says on its right: how its rows stand, as a tally —
   * "3 done · 1 nearly complete". A folded folder still says how it stands,
   * which is the whole reason a folded board is not a hidden one.
   */
  const folderTally = useCallback((members: readonly PlanUnit[]): string => {
    const tally = new Map<PlanUnitStatus, number>()
    for (const u of members) {
      const s = planUnitStatus(u, now, audioFiles, textFiles)
      tally.set(s, (tally.get(s) ?? 0) + 1)
    }
    return PLAN_GROUP_ORDER
      .filter((s) => (tally.get(s) ?? 0) > 0)
      .map((s) => t(FOLDER_TALLY_KEY[s] as never, { count: tally.get(s) ?? 0 }))
      .reduce<string | null>(
        (acc, part) => (acc == null ? part : t("org.projectOverview.plan.shortfallPair", { first: acc, second: part })),
        null,
      ) ?? ""
  }, [now, audioFiles, textFiles, t])

  // The summary counts the WHOLE project, never the filtered view. "1 of 3
  // done" under a filter that hid the other sixty-three would be a lie, and
  // the strip is the one thing on this card a reader trusts without checking.
  const summary = useMemo(
    () => planSummary(units, now, recordsAudio, delivers),
    [units, now, recordsAudio, delivers],
  )
  // Audio bars vanish entirely on a text-only project rather than showing a
  // column of zeroes, matching what the Progress card already does. Judged on
  // the whole project so a filter cannot make a column appear and disappear.
  const showAudio = useMemo(() => planHasAudio(units, recordsAudio), [units, recordsAudio])
  /**
   * AQU-1278: which FILES carry recordings. Computed ONCE over the whole board
   * and handed down, for two reasons that are both bugs if you skip it.
   *
   * A row left to judge audio from its own `audioCount` would call every
   * not-yet-recorded book of a dubbed whole-Bible file "text-only" and declare
   * it nearly complete on its text alone — the row and the group header would
   * then disagree about the same unit, since `groupPlanUnits` already judges
   * this per file across the board.
   *
   * And it is derived from `units`, never from `visible`: a filter that hid
   * the one recorded book must not change what the remaining rows MEAN.
   */

  /**
   * Every row on screen, in drawn order — which is also exactly what the arrow
   * keys walk. Anything filtered out or folded away is already gone.
   *
   * AQU-1255 used to cap this at the first five and offer a Show all button.
   * Sam removed it (2026-09-16): a manager opening the plan wants the plan, and
   * the per-group folds — which persist per project — are the honest way to see
   * less, because a fold says what it is hiding and a truncation does not.
   */
  const ordered = useMemo(() => {
    if (view === "order") return folders.flatMap((f) => (collapsedFolders.has(f.key) ? [] : f.units))
    return groups.flatMap((g) => (collapsed.has(g.status) ? [] : g.units))
  }, [view, folders, collapsedFolders, groups, collapsed])

  useEffect(() => {
    if (orderRef) orderRef.current = ordered
  }, [orderRef, ordered])

  /**
   * Moving the selection must move the FOCUS RING with it. Without this the
   * ring stays on the row the reader tabbed to while the highlight and the
   * inspector move somewhere else, Enter re-selects the row behind them, and a
   * screen reader announces nothing at all — `aria-current` changing on an
   * unfocused element is silent.
   */
  const focusRow = useCallback((id: string) => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-plan-unit="${CSS.escape(id)}"]`)
      ?.focus()
  }, [])

  const step = useCallback(
    (delta: number) => {
      if (ordered.length === 0) return
      const index = ordered.findIndex((u) => planUnitId(u) === selectedId)
      // Nothing selected yet means the cursor sits BEFORE the first row, so
      // either arrow lands on it. Treating -1 as 0 made ArrowDown skip to the
      // second row while ArrowUp correctly chose the first.
      const next = index < 0
        ? ordered[0]
        : ordered[Math.min(ordered.length - 1, Math.max(0, index + delta))]
      if (next) {
        const id = planUnitId(next)
        onSelect(id)
        focusRow(id)
      }
    },
    [ordered, selectedId, onSelect, focusRow],
  )

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Attached to the list, not window, so it never fights a dialog's Esc.
      if (e.key === "ArrowDown") { e.preventDefault(); step(1) }
      else if (e.key === "ArrowUp") { e.preventDefault(); step(-1) }
      else if (e.key === "Escape" && selectedId) { e.preventDefault(); onSelect(null) }
    },
    [step, selectedId, onSelect],
  )

  // Stable per board instance — see the row's memo note.
  const selectUnit = useCallback((unit: PlanUnit) => onSelect(planUnitId(unit)), [onSelect])

  const renderRow = (unit: PlanUnit) => {
    const id = planUnitId(unit)
    return (
      <PlanRow
        key={id}
        unit={unit}
        now={now}
        showAudio={showAudio}
        audioFiles={audioFiles}
        textFiles={textFiles}
        // AQU-1278. Both maps are looked up HERE rather than passed whole: a
        // row handed the map would re-render whenever any other row's chapters
        // or assignees arrived, and on a sixty-six row board that is the whole
        // board re-rendering once per background read.
        shortChapters={shortChaptersByUnit?.get(id)}
        frontMatterShort={frontMatterShortUnits?.has(id) ?? false}
        assignees={assigneesByUnit?.get(id)}
        // The SAME function to every row, never an arrow bound per row: the
        // row is memoized, and a per-row closure would be fresh on every
        // board render, turning the memo into pure overhead. The row hands
        // its own unit back instead.
        onOpenShortfall={onOpenShortfall}
        // In Order mode no header above the row carries its status, so the row
        // carries it itself.
        showStatus={view === "order"}
        selected={id === selectedId}
        onSelect={selectUnit}
      />
    )
  }

  return (
    <div className="overflow-hidden rounded-lg border bg-card" data-testid="plan-board">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-[17px] py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="me-1 flex items-center text-xs font-semibold text-muted-foreground">
            {t("org.projectOverview.plan.heading")}
            {lanes && lanes.length > 1 && onLaneChange ? (
              <PlanLanePicker lanes={lanes} lane={lane ?? ""} onChange={onLaneChange} />
            ) : laneLabel ? (
              <span className="font-normal" data-testid="plan-lane-label">
                {" \u00b7 "}
                {laneLabel}
              </span>
            ) : null}
          </h2>
          <PlanStat
            testId="plan-summary"
            value={summary.done}
            label={t("org.projectOverview.plan.summaryDoneLabel", { total: summary.total })}
          />
          {summary.overdue > 0 && (
            <PlanStat
              testId="plan-summary-overdue"
              value={summary.overdue}
              tone="overdue"
              label={t("org.projectOverview.plan.summaryOverdueLabel", { count: summary.overdue })}
            />
          )}
          {/* AQU-1278. BEFORE the in-progress pill, not after it. The strip
              reads in urgency order like the groups below it do, and nearly
              complete is the more actionable number of the two: it is the one
              bucket a manager can actually empty this week. Its count comes
              out of `inFlight` rather than being added on top — the two pills
              must never describe the same unit twice. */}
          {summary.nearlyComplete > 0 && (
            <PlanStat
              testId="plan-summary-nearly-complete"
              value={summary.nearlyComplete}
              tone="nearly_complete"
              label={t("org.projectOverview.plan.summaryNearlyCompleteLabel", {
                count: summary.nearlyComplete,
              })}
            />
          )}
          {summary.inFlight > 0 && (
            <PlanStat
              testId="plan-summary-in-progress"
              value={summary.inFlight}
              tone="in_progress"
              label={t("org.projectOverview.plan.summaryInProgressLabel", { count: summary.inFlight })}
            />
          )}
        </div>
        {/* One group at the end of the row. Passed straight in, a fragment's
            buttons became separate items of the justify-between row and the
            first one (Analyze word counts) was stranded mid-row (AQU-1950).
            ms-auto keeps the group at the end when the row wraps. */}
        <div className="ms-auto flex flex-wrap items-center gap-2" data-testid="plan-board-actions">
          {actions}
        </div>
      </div>

      {/* Controls. Hidden when there is nothing to arrange — a filter box over
          an empty state is furniture. */}
      {units.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-[17px] py-2"
          data-testid="plan-controls"
        >
          <InputGroup className="h-7 w-full max-w-[260px] rounded-lg">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              type="text"
              role="searchbox"
              // The password-manager suppressors a named input needs; without
              // them 1Password and LastPass overlay their own icons on it.
              name="aquilla-plan-filter-query"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-1p-ignore="true"
              data-lpignore="true"
              data-form-type="other"
              data-testid="plan-filter"
              aria-label={t("org.projectOverview.plan.filterAria")}
              placeholder={t("org.projectOverview.plan.filterPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="text-xs"
            />
            {query && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  type="button"
                  size="icon-xs"
                  data-testid="plan-filter-clear"
                  aria-label={t("org.projectOverview.plan.clearFilter")}
                  onClick={() => setQuery("")}
                >
                  <X />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>

          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="plan-needs-date"
              aria-pressed={needsDateOnly}
              title={t("org.projectOverview.plan.needsDateTooltip")}
              onClick={() => setNeedsDateOnly((v) => !v)}
              className={needsDateOnly ? "bg-accent text-foreground" : undefined}
            >
              <CalendarOff className="h-3 w-3" />
              {t("org.projectOverview.plan.needsDate")}
            </Button>
            <span className="mx-1 h-4 w-px bg-border" aria-hidden />
            {/* Two buttons with aria-pressed rather than the unused base-ui
                ToggleGroup: this is the pattern the search dock already uses
                for a mode switch, and it has consumers to be consistent with. */}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="plan-view-status"
              aria-pressed={view === "status"}
              onClick={() => chooseView("status")}
              className={view === "status" ? "bg-accent text-foreground" : undefined}
            >
              {t("org.projectOverview.plan.viewStatus")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="plan-view-order"
              aria-pressed={view === "order"}
              onClick={() => chooseView("order")}
              className={view === "order" ? "bg-accent text-foreground" : undefined}
            >
              {t("org.projectOverview.plan.viewOrder")}
            </Button>
            <span className="mx-1 h-4 w-px bg-border" aria-hidden />
            {/* After the arrangement toggle, because it acts on whichever
                grouping the toggle chose: the status groups, or the folders
                the in-order arrangement is grouped by. */}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="plan-collapse-all"
              disabled={view === "order" ? folders.length === 0 : groups.length === 0}
              title={t(allFolded
                ? "org.projectOverview.plan.expandAllTooltip"
                : "org.projectOverview.plan.collapseAllTooltip")}
              onClick={toggleAll}
            >
              {allFolded
                ? <ChevronsUpDown className="h-3 w-3" />
                : <ChevronsDownUp className="h-3 w-3" />}
              {t(allFolded ? "org.projectOverview.plan.expandAll" : "org.projectOverview.plan.collapseAll")}
            </Button>
          </div>
        </div>
      )}

      {status === "error" && units.length === 0 ? (
        // A failed read is NOT an empty project. Saying "nothing to plan yet"
        // here tells a PM with sixty-six books that their work has vanished,
        // and offers them an import they do not need.
        <TableEmptyState
          data-testid="plan-error"
          icon={AlertTriangle}
          title={t("org.projectOverview.plan.errorTitle")}
          description={t("org.projectOverview.plan.error")}
          action={onRetry ? (
            <Button variant="outline" size="sm" data-testid="plan-retry" onClick={onRetry}>
              {t("common.retry")}
            </Button>
          ) : undefined}
        />
      ) : units.length === 0 && status !== "ready" ? (
        <p className="px-[17px] py-10 text-center text-xs text-muted-foreground" data-testid="plan-loading">
          {t("org.projectOverview.plan.loading")}
        </p>
      ) : units.length === 0 ? (
        <TableEmptyState
          data-testid="plan-empty"
          icon={Search}
          title={t("org.projectOverview.plan.emptyTitle")}
          description={t("org.projectOverview.plan.empty")}
          action={emptyAction}
        />
      ) : visible.length === 0 ? (
        // A filter that matched nothing is a DIFFERENT state from a project
        // with nothing in it, and it needs a different way out.
        <TableEmptyState
          data-testid="plan-no-match"
          icon={Search}
          title={t("org.projectOverview.plan.noMatchTitle")}
          description={t("org.projectOverview.plan.noMatch")}
          action={
            <Button variant="outline" size="sm" data-testid="plan-clear-filters" onClick={clearFilters}>
              {t("common.clear")}
            </Button>
          }
        />
      ) : (
        <div
          ref={listRef}
          role="region"
          tabIndex={0}
          aria-label={t("org.projectOverview.plan.regionAria")}
          onKeyDown={onKeyDown}
          className="outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {view === "order" ? (
            // The server already sorts by canonical ordinal then name, so the
            // "in order" arrangement is the payload untouched — no client sort.
            // AQU-1278 put it in FOLDERS (Sam, 2026-09-17): the project's own,
            // as the sidebar shows them, or one group for everything. Neutral
            // headers — no status colour, a folder mark for the dot, and a
            // tally of the statuses inside on the right.
            folders.map((folder) => {
              const folded = collapsedFolders.has(folder.key)
              return (
                <section key={folder.key} data-testid={`plan-folder-${folder.key}`}>
                  <h3 className="contents">
                    <button
                      type="button"
                      data-testid={`plan-fold-folder-${folder.key}`}
                      aria-expanded={!folded}
                      onClick={() => toggleFolder(folder.key)}
                      className="flex w-full items-center gap-2.5 border-y bg-muted px-[17px] py-[11px] text-start text-[12.5px] font-semibold text-foreground/80 transition-colors first:border-t-0 hover:bg-muted/70"
                    >
                      {folded
                        ? <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden />
                        : <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />}
                      <Folder className="h-[13px] w-[13px] shrink-0 text-muted-foreground" aria-hidden />
                      {folder.labelKey ? t(folder.labelKey as never) : folder.label}
                      <span className="rounded-full border bg-card px-[7px] text-[11px] font-bold tabular-nums text-muted-foreground">
                        {folder.units.length}
                      </span>
                      <span className="ms-auto hidden font-normal text-[11.5px] text-muted-foreground sm:block">
                        {folderTally(folder.units)}
                      </span>
                    </button>
                  </h3>
                  {!folded && (
                    <ul className="divide-y" data-testid="plan-order-list">
                      {folder.units.map(renderRow)}
                    </ul>
                  )}
                </section>
              )
            })
          ) : (
            groups.map((group) => {
              const tone = PLAN_TONE[group.status]
              const folded = collapsed.has(group.status)
              return (
                <section key={group.status} data-testid={`plan-group-${group.status}`}>
                  {/*
                    * The HEADING WRAPS THE BUTTON, not the other way round. A
                    * button may only contain phrasing content, and an <h3> is
                    * flow content — nesting it inside made the markup invalid
                    * and dropped every group out of heading navigation, which
                    * is how a screen-reader user skims a page like this.
                    */}
                  <h3 className="contents">
                    <button
                      type="button"
                      // NOT `plan-group-toggle-*`: tests select groups with a
                      // `[data-testid^="plan-group-"]` prefix, which that would
                      // shadow. Same trap the date column hit.
                      data-testid={`plan-fold-${group.status}`}
                      aria-expanded={!folded}
                      onClick={() => toggleGroup(group.status)}
                      className={`flex w-full items-center gap-2.5 border-y bg-muted px-[17px] py-[11px] text-start text-[12.5px] font-semibold transition-colors first:border-t-0 hover:bg-muted/70 ${tone.text}`}
                    >
                      {folded
                        ? <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden />
                        : <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />}
                      {/* A dot, or for In progress / Nearly complete a ring the
                          same size (AQU-1764) — `tone.dot` carries the border. */}
                      <span
                        data-plan-mark={group.status}
                        className={`h-[7px] w-[7px] shrink-0 rounded-full ${tone.dot}`}
                        aria-hidden
                      />
                      {t(PLAN_STATUS_LABEL_KEY[group.status] as never)}
                      <span className="rounded-full border bg-card px-[7px] text-[11px] font-bold tabular-nums text-muted-foreground">
                        {group.units.length}
                      </span>
                      {GROUP_HINT_KEY[group.status] && (
                        <span className="ms-auto hidden font-normal text-[11.5px] text-muted-foreground sm:block">
                          {t(GROUP_HINT_KEY[group.status] as never)}
                        </span>
                      )}
                    </button>
                  </h3>
                  {!folded && group.units.length > 0 && (
                    <ul className="divide-y">{group.units.map(renderRow)}</ul>
                  )}
                </section>
              )
            })
          )}
          {filtering && (
            <p className="border-t bg-muted px-[17px] py-2 text-[11.5px] text-muted-foreground"
               data-testid="plan-filter-note">
              {t("org.projectOverview.plan.showingCount", {
                shown: visible.length,
                total: units.length,
              })}
            </p>
          )}
          {selectedId && (
            <p className="border-t bg-muted px-[17px] py-2 text-[11.5px] text-muted-foreground">
              {t("org.projectOverview.plan.keyboardHint")}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
