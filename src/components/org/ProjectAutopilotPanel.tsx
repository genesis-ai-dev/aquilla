import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import {
  AlertTriangle,
  ChevronRight,
  CircleCheck,
  CirclePause,
  LoaderCircle,
  PencilSparkles,
  Sparkles,
  Square,
} from "lucide-react"
import { AutopilotActivityInspector, type AutopilotInspectorSection } from "@/components/contextual/AutopilotActivityInspector"
import { AutopilotProcessGraph } from "@/components/contextual/AutopilotProcessGraph"
import { useBibleDataExperiment } from "@/hooks/useBibleDataExperiment"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { LoadingCursor } from "@/components/ui/loading-cursor"
import {
  ContextualApiError,
  fetchContextualOverview,
  startProjectContextualRun,
  type ContextualOverview,
  type ContextualOverviewFile,
  type ProjectRunStartResult,
  type StartBlockerId,
} from "@/lib/contextual/transport"
import { useI18n, type TFunction } from "@/lib/i18n/I18nProvider"
import { startVisibleInterval } from "@/lib/visible-interval"

const POLL_MS = 4_000
const WORKING_STATUSES = new Set(["running", "pausing"])

interface ProjectAutopilotPanelProps {
  projectId: string
  fileNames: Map<string, string>
  canStart: boolean
  /**
   * AQU-935: the project's selectable target-language lanes, default lane
   * FIRST as `''` — callers build `['', ...project.targetLanes]`, the same
   * contract `EditorTable` and `ProjectWorkspace` already use. Omitted or a
   * single entry means a single-language project, which keeps the card exactly
   * as it was: one static lane pill, no chooser.
   */
  lanes?: readonly string[]
  /** Human label for the default (`''`) lane — the project's target language. */
  defaultLaneLabel?: string
  /**
   * AQU-1586: lane tag → the language that lane's ROW names. A non-default
   * lane used to label itself with its own tag, but a tag is the event key and
   * `planNewTargetLane` sets it to the opaque lane id whenever the language is
   * already taken by a sibling — so the chooser offered "a3f09c1e". Absent
   * entries fall back to the tag, which is all a pre-AQU-1418 server gives.
   */
  laneLabels?: Readonly<Record<string, string>>
}

type PanelState =
  | "attention"
  | "working"
  | "paused"
  | "queued"
  | "idle"
  | "review"
  | "complete"
  | "stopped"
  | "not-started"

const EMPTY: ContextualOverview = {
  available: false,
  files: [],
  activeRuns: 0,
  doneSpans: 0,
  totalSpans: 0,
  failedSpans: 0,
  unitsSpent: 0,
  proposedDrafts: 0,
  appliedDrafts: 0,
}

function countAttentionItems(files: ContextualOverviewFile[]): number {
  return files.reduce(
    (total, file) => total + Math.max(file.failedSpans, file.status === "failed" || file.lastError ? 1 : 0),
    0,
  )
}

function fileHasQueuedWork(file: ContextualOverviewFile): boolean {
  return file.status === "parked" && file.totalSpans > file.doneSpans + file.failedSpans
}

function resolveState(
  overview: ContextualOverview,
  starting: boolean,
  startFailed: boolean,
  initialLoadFailed: boolean,
): PanelState {
  if (initialLoadFailed || startFailed) return "attention"
  if (starting || overview.files.some((file) => WORKING_STATUSES.has(file.status))) return "working"
  if (overview.files.some((file) => file.status === "failed")) return "attention"
  if (overview.files.some((file) => file.status === "parked" && file.failedSpans > 0 && !fileHasQueuedWork(file))) return "attention"
  if (overview.files.some((file) => file.status === "paused")) return "paused"
  if (overview.files.some(fileHasQueuedWork)) return "queued"
  if (overview.files.some((file) => file.status === "parked")) return "idle"
  if (overview.proposedDrafts > 0) return "review"
  if (overview.files.some((file) => file.status === "done")) return "complete"
  if (overview.files.some((file) => file.status === "terminated")) return "stopped"
  return "not-started"
}

function stateLabel(state: PanelState, t: TFunction): string {
  if (state === "attention") return t("autopilot.status.needsAttention")
  if (state === "working") return t("autopilot.status.working")
  if (state === "paused") return t("autopilot.status.paused")
  if (state === "queued") return t("autopilot.status.queued")
  if (state === "idle") return t("autopilot.status.idle")
  if (state === "review") return t("autopilot.status.readyForReview")
  if (state === "complete") return t("autopilot.status.complete")
  if (state === "stopped") return t("autopilot.status.stopped")
  return t("autopilot.status.notStarted")
}

function StateBadge({ state, t }: { state: PanelState; t: TFunction }) {
  return (
    <Badge variant={state === "attention" ? "destructive" : state === "working" ? "default" : state === "review" ? "secondary" : "outline"}>
      {state === "working" && <LoaderCircle data-icon="inline-start" className="animate-spin motion-reduce:animate-none" aria-hidden />}
      {state === "attention" && <AlertTriangle data-icon="inline-start" aria-hidden />}
      {state === "paused" && <CirclePause data-icon="inline-start" aria-hidden />}
      {state === "complete" && <CircleCheck data-icon="inline-start" aria-hidden />}
      {state === "stopped" && <Square data-icon="inline-start" aria-hidden />}
      {stateLabel(state, t)}
    </Badge>
  )
}

function primaryLine(
  state: PanelState,
  overview: ContextualOverview,
  workingDone: number,
  workingTotal: number,
  workingFileCount: number,
  workingTotalsKnown: boolean,
  starting: boolean,
  initialLoadFailed: boolean,
  t: TFunction,
): string {
  if (state === "attention") {
    if (initialLoadFailed) return t("autopilot.overview.loadFailed")
    const count = countAttentionItems(overview.files)
    return count > 0
      ? t("autopilot.overview.attentionIssues", { count })
      : t("autopilot.overview.startFailedHelp")
  }
  if (starting) return t("autopilot.overview.startingScan")
  if (state === "working") {
    if (!workingTotalsKnown) {
      return t("autopilot.overview.workingScanningFiles", { fileCount: workingFileCount })
    }
    if (workingTotal > 0) {
      return t("autopilot.overview.workingProgress", {
        fileCount: workingFileCount,
        progress: t("autopilot.overview.passagesProgress", {
          done: workingDone,
          total: workingTotal,
        }),
      })
    }
    return t("autopilot.overview.scanningPassages")
  }
  if (state === "paused") {
    return workingTotal > 0
      ? t("autopilot.overview.pausedProgress", { done: workingDone, total: workingTotal })
      : t("autopilot.overview.paused")
  }
  if (state === "queued") {
    const remaining = overview.files.reduce(
      (total, file) => total + (fileHasQueuedWork(file)
        ? file.totalSpans - file.doneSpans - file.failedSpans
        : 0),
      0,
    )
    return t("autopilot.overview.queuedPassages", { count: remaining })
  }
  if (state === "idle") return t("autopilot.overview.idle")
  if (state === "review") {
    // AQU-1301: name the passage the run is parked on rather than a total that
    // says how far behind the reviewer is and nothing about where to start.
    const review = reviewSplit(overview)
    if (review.spanLabel) {
      return t("autopilot.overview.reviewAtPassage", {
        spanLabel: review.spanLabel,
        count: review.actionable,
      })
    }
    return t("autopilot.overview.reviewDrafts", { count: overview.proposedDrafts })
  }
  if (state === "complete") return t("autopilot.overview.complete")
  if (state === "stopped") return t("autopilot.overview.stopped")
  return t("autopilot.overview.notStarted")
}

function formatChecked(value: Date | null, locale: string, t: TFunction): string {
  if (!value) return t("autopilot.time.checkedNever")
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(value)
  return t("autopilot.time.checkedAt", { time })
}

function skippedReasonSummary(
  skipped: ProjectRunStartResult["skipped"],
  t: TFunction,
): string[] {
  const counts = new Map<string, number>()
  for (const item of skipped) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1)
  return [...counts].map(([reason, count]) => {
    if (reason === "already running") return t("autopilot.overview.startResult.alreadyRunning", { count })
    if (reason === "work queued") return t("autopilot.overview.startResult.queuedWork", { count })
    if (reason === "paused") return t("autopilot.overview.startResult.paused", { count })
    if (reason === "pause pending") return t("autopilot.overview.startResult.pausePending", { count })
    if (reason === "idle run owns file; review or stop it before rerunning") {
      return t("autopilot.overview.startResult.idleOwner", { count })
    }
    if (reason === "start_failed") {
      return t("autopilot.overview.startResult.startFailed", { count })
    }
    // Reasons are durable technical categories. Unknown future categories
    // must not leak raw identifiers or backend prose into the primary UI.
    return t("autopilot.overview.startResult.unavailable", { count })
  })
}

function formatList(items: string[], locale: string): string {
  return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(items)
}

function startResultSummary(result: ProjectRunStartResult, locale: string, t: TFunction): string {
  const started = result.started.length
  const skipped = result.skipped.length
  const deferred = result.deferred.count
  const parts = [started > 0
    ? t("autopilot.overview.startResult.startedFiles", { count: started })
    : t("autopilot.overview.startResult.noneStarted")]
  if (skipped > 0) parts.push(t("autopilot.overview.startResult.skippedFiles", { count: skipped }))
  if (deferred > 0) parts.push(t("autopilot.overview.startResult.deferredFiles", { count: deferred }))
  const outcome = t("autopilot.overview.startResult.outcome", { items: formatList(parts, locale) })
  const reasons = skippedReasonSummary(result.skipped, t)
  const why = reasons.length > 0
    ? t("autopilot.overview.startResult.outcome", { items: formatList(reasons, locale) })
    : null
  const continuation = deferred > 0
    ? t("autopilot.overview.startResult.deferredHelp")
    : null
  return [outcome, why, continuation, t("autopilot.overview.startResult.reviewGuarantee")]
    .filter((part): part is string => part !== null)
    .join(" ")
}

function ActionWidget({
  label,
  ariaLabel,
  count,
  detail,
  onClick,
}: {
  label: string
  ariaLabel: string
  count: number
  /** Second line: the backlog behind the headline number, when there is one. */
  detail?: string | null
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      variant="outline"
      className="h-auto min-w-0 justify-between whitespace-normal px-3 py-2 text-start"
      aria-label={ariaLabel}
      onClick={onClick}
    >
      <span className="min-w-0">
        <span className="block text-lg font-semibold tabular-nums">{count}</span>
        <span className="block text-xs text-muted-foreground">{label}</span>
        {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
      </span>
      <ChevronRight data-icon="inline-end" aria-hidden className="rtl:-scale-x-100" />
    </Button>
  )
}

/**
 * The review tile's two numbers (AQU-1301): what is actionable now — the
 * drafts sitting in the passages the runs parked on — and how much is queued
 * behind them. A server that predates the split reports no
 * `currentSpanDrafts`, and the tile falls back to the flat total rather than
 * claiming a passage breakdown it does not have.
 */
function reviewSplit(overview: ContextualOverview): {
  actionable: number
  backlog: number
  /** The parked passage's reference, when exactly one run is parked. */
  spanLabel: string | null
} {
  const total = overview.proposedDrafts
  if (typeof overview.currentSpanDrafts !== "number") {
    return { actionable: total, backlog: 0, spanLabel: null }
  }
  const actionable = Math.min(overview.currentSpanDrafts, total)
  const parked = overview.files.filter((file) => (file.currentSpanDrafts ?? 0) > 0)
  return {
    actionable,
    backlog: Math.max(0, total - actionable),
    // Naming one passage is only honest when there IS one. Several parked
    // files get the count and the per-file rows below, not a guess.
    spanLabel: parked.length === 1 ? parked[0]?.currentSpanLabel ?? null : null,
  }
}

/** The prerequisites the server refuses to start without (AQU-827), rendered
 *  as the fix rather than as a rejection: each one names the missing piece and
 *  links to the exact surface that supplies it. The button is disabled instead
 *  of hidden so the capability stays discoverable while it is unavailable. */
function StartGateNotice({
  projectId,
  blockers,
  t,
}: {
  projectId: string
  blockers: StartBlockerId[]
  t: TFunction
}) {
  const links: Record<StartBlockerId, { to: string; label: string; detail: string }> = {
    languages: {
      to: `/project/${projectId}/settings`,
      label: t("autopilot.startGate.settingsLink"),
      detail: t("autopilot.startGate.languages"),
    },
    // AQU-2342: the gate asks for project instructions.
    instructions: {
      to: `/project/${projectId}/memory/instructions`,
      label: t("autopilot.startGate.instructionsLink"),
      detail: t("autopilot.startGate.instructions"),
    },
  }
  return (
    <div className="rounded-md border border-dashed p-3 text-sm" data-testid="autopilot-start-gate">
      <p className="font-medium">{t("autopilot.startGate.title")}</p>
      <ul className="mt-2 flex flex-col gap-1.5">
        {blockers.map((id) => (
          <li key={id} className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-muted-foreground">{links[id].detail}</span>
            <Link
              to={links[id].to}
              className="text-xs text-primary underline-offset-2 hover:underline"
            >
              {links[id].label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * The lane row (AQU-935). A project-wide run drafts ONE target language, and
 * the card used to name none — "Run Autopilot" silently took the default lane
 * even on a project carrying three. So the lane is stated before the button,
 * always, and becomes a chooser exactly when there is a choice to make and the
 * viewer is allowed to make it.
 *
 * A viewer sees the same sentence without the control: the lane is information
 * about the project, not a permission.
 */
function LaneRow({
  lanes,
  lane,
  onLaneChange,
  laneLabel,
  disabled,
  t,
}: {
  lanes: readonly string[]
  lane: string
  onLaneChange: (next: string) => void
  laneLabel: (value: string) => string
  /** True ⇒ the lane renders as static text instead of a chooser: viewers,
   *  single-lane projects, and the moment a start is already in flight. */
  disabled: boolean
  t: TFunction
}) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="autopilot-lane">
      <span className="text-xs text-muted-foreground">{t("autopilot.lane.label")}</span>
      {disabled ? (
        <Badge variant="outline" data-testid="autopilot-lane-static">{laneLabel(lane)}</Badge>
      ) : (
        <Select value={lane} onValueChange={(next) => onLaneChange(String(next ?? ""))}>
          <SelectTrigger size="sm" className="w-auto min-w-40" aria-label={t("autopilot.lane.selectAria")}>
            {/* Render the label ourselves: the default `SelectValue` learns an
                item's text from the popup, which is unmounted until the first
                open — so a closed trigger would sit empty on arrival, exactly
                when the lane most needs naming (AQU-935). */}
            <SelectValue>{(value) => laneLabel(String(value ?? ""))}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {lanes.map((value) => (
              <SelectItem key={value || "__default__"} value={value}>
                {laneLabel(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

export function ProjectAutopilotPanel({
  projectId,
  fileNames,
  canStart,
  lanes: laneProp,
  defaultLaneLabel = "",
  laneLabels,
}: ProjectAutopilotPanelProps) {
  const { locale, t } = useI18n()
  // AQU-1685: the graph's Bible data steps, only with the experiment on here.
  const bibleData = useBibleDataExperiment(projectId)
  const [overview, setOverview] = useState<ContextualOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState(false)
  const [startFailed, setStartFailed] = useState(false)
  /** AQU-1847: WHY the start failed, when the server named a reason worth
   *  saying. A throttled start is not a broken Autopilot — telling the user
   *  "could not start" there sends them looking for a fault that isn't one. */
  const [startErrorKey, setStartErrorKey] = useState<
    "autopilot.error.startFailed" | "autopilot.error.startThrottled"
  >("autopilot.error.startFailed")
  const [startResult, setStartResult] = useState<ProjectRunStartResult | null>(null)
  const [refreshWarning, setRefreshWarning] = useState(false)
  const [lastGoodAt, setLastGoodAt] = useState<Date | null>(null)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [inspectorSection, setInspectorSection] = useState<AutopilotInspectorSection>("activity")
  const [laneChoice, setLaneChoice] = useState("")
  const seqRef = useRef(0)

  // Always at least the default lane, and always with it first. A caller that
  // forgets `''` would otherwise offer a list the start request cannot express.
  const lanes = useMemo(() => {
    const rest = (laneProp ?? []).filter((value) => value !== "")
    return ["", ...rest]
  }, [laneProp])

  // A lane removed from project settings while this card was open must not stay
  // selected — the server would reject the start as unregistered, which reads
  // as "Autopilot is broken" rather than "that language is gone". Derived at
  // render rather than corrected in an effect, so there is never a frame that
  // renders (or could start) a lane the project no longer has.
  const lane = lanes.includes(laneChoice) ? laneChoice : ""

  const laneLabel = useCallback(
    (value: string) =>
      value
        ? laneLabels?.[value] || value
        : laneLabels?.[""] || defaultLaneLabel || t("autopilot.lane.projectDefault"),
    [defaultLaneLabel, laneLabels, t],
  )

  const load = useCallback(async () => {
    const seq = ++seqRef.current
    try {
      const next = await fetchContextualOverview(projectId)
      if (seq !== seqRef.current) return
      setOverview(next)
      setLastGoodAt(new Date())
      setRefreshWarning(false)
    } catch {
      if (seq !== seqRef.current) return
      setRefreshWarning(true)
      // Keep a visible recovery surface on a transient first-load failure.
      // Explicit 404/501 capability responses still arrive as
      // `{ available:false }` and continue to hide an undeployed feature.
      setOverview((current) => current ?? { ...EMPTY, available: true })
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [projectId])

  useEffect(() => { void load() }, [load])

  const shouldPoll = useMemo(
    () => (overview?.files ?? []).some((file) => WORKING_STATUSES.has(file.status) || fileHasQueuedWork(file)),
    [overview],
  )

  useEffect(() => {
    if (!shouldPoll) return
    // Not while the tab is hidden: nobody is watching the run (AQU-2654).
    return startVisibleInterval(() => void load(), POLL_MS)
  }, [load, shouldPoll])

  const openInspector = (section: AutopilotInspectorSection) => {
    setInspectorSection(section)
    setInspectorOpen(true)
  }

  const handleInspectorOpenChange = (nextOpen: boolean) => {
    setInspectorOpen(nextOpen)
    // Paused/idle runs intentionally do not poll. Closing the control surface
    // is therefore an explicit reconciliation point for the compact card.
    if (!nextOpen) void load()
  }

  const handleStart = async () => {
    if (starting) return
    setStarting(true)
    setStartFailed(false)
    setStartErrorKey("autopilot.error.startFailed")
    setStartResult(null)
    try {
      const result = await startProjectContextualRun(projectId, lane)
      setStartResult(result)
      await load()
    } catch (err) {
      if (err instanceof ContextualApiError && err.code === "start_throttled") {
        setStartErrorKey("autopilot.error.startThrottled")
      }
      setStartFailed(true)
    } finally {
      setStarting(false)
    }
  }

  if (loading && !overview) {
    return (
      <Card size="sm" className="mt-6" data-testid="project-autopilot-loading">
        <CardHeader><LoadingCursor /></CardHeader>
      </Card>
    )
  }
  if (!overview?.available) return null

  const initialLoadFailed = refreshWarning && lastGoodAt === null
  const state = resolveState(overview, starting, startFailed, initialLoadFailed)
  const progressFiles = overview.files.filter((file) =>
    state === "working" ? WORKING_STATUSES.has(file.status) : state === "paused" && file.status === "paused",
  )
  const workingTotalsKnown = state !== "working"
    || (progressFiles.length > 0 && progressFiles.every((file) => file.totalSpans > 0))
  // Once every executing row has been segmented, use the server's project
  // aggregate. It includes newest sibling runs that just completed, so the
  // denominator cannot shrink merely because a file left `running`.
  const workingDone = state === "working" && workingTotalsKnown
    ? overview.doneSpans
    : progressFiles.reduce((total, file) => total + file.doneSpans, 0)
  const workingTotal = state === "working" && workingTotalsKnown
    ? overview.totalSpans
    : progressFiles.reduce((total, file) => total + file.totalSpans, 0)
  const workingFileCount = new Set(progressFiles.map((file) => file.fileId)).size
  const review = reviewSplit(overview)
  const attentionItems = countAttentionItems(overview.files)
  const suggestionCount = overview.readiness?.items.filter((item) => item.level !== "ready").length ?? 0
  // AQU-935: only THIS lane's runs block a start in this lane — the server
  // scopes its conflict detection the same way. A run drafting Burmese is not
  // a reason the Thai lane cannot begin, and hiding the button for it left a
  // multi-lane project with no way to start its other languages at all.
  //
  // `targetLang` is optional on the wire: a server predating lane-aware runs
  // omits it, and every row then reads as the default lane — which is exactly
  // what such a server means.
  const hasBlockingRun = overview.files.some((file) =>
    (file.targetLang ?? "") === lane
    && (WORKING_STATUSES.has(file.status) || file.status === "paused" || fileHasQueuedWork(file)),
  )
  const showStart = canStart && !initialLoadFailed && (starting || !hasBlockingRun)
  // The server rejects a start without these (AQU-827); mirror it here so the
  // user is told what is missing instead of pressing a button that fails.
  const startBlockers = overview.readiness?.startBlockers ?? []
  const startBlocked = startBlockers.length > 0

  return (
    <>
      <Card size="sm" className="mt-6" data-testid="project-autopilot-panel">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            <Sparkles className="size-4 text-primary" aria-hidden />
            <h3>{t("autopilot.name")}</h3>
            <StateBadge state={state} t={t} />
          </CardTitle>
          <CardDescription>{primaryLine(state, overview, workingDone, workingTotal, workingFileCount, workingTotalsKnown, starting, initialLoadFailed, t)}</CardDescription>
          {showStart && (
            <CardAction>
              <Button type="button" size="sm" variant={state === "not-started" ? "default" : "outline"} disabled={starting || startBlocked} onClick={() => void handleStart()}>
                {starting ? <LoaderCircle data-icon="inline-start" className="animate-spin motion-reduce:animate-none" aria-hidden /> : <PencilSparkles data-icon="inline-start" aria-hidden />}
                {t("autopilot.action.run")}
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <LaneRow
            lanes={lanes}
            lane={lane}
            onLaneChange={setLaneChoice}
            laneLabel={laneLabel}
            // A single-lane project has nothing to choose, and a viewer has no
            // say — both get the name without the control (AQU-935).
            disabled={lanes.length < 2 || !canStart || starting}
            t={t}
          />
          {starting && <p role="status" aria-live="polite" className="text-sm font-medium">{t("autopilot.feedback.starting")}</p>}
          {showStart && startBlocked && (
            <StartGateNotice projectId={projectId} blockers={startBlockers} t={t} />
          )}
          {state !== "not-started" && <AutopilotProcessGraph overview={overview} compact bibleData={bibleData} />}
          {state === "working" && !starting && workingTotalsKnown && workingTotal > 0 && (
            <Progress
              value={(workingDone / workingTotal) * 100}
              aria-label={t("autopilot.progress.passagesComplete", { done: workingDone, total: workingTotal })}
            />
          )}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <ActionWidget
              label={t("autopilot.overview.widget.reviewLabel")}
              ariaLabel={t("autopilot.overview.widget.reviewAria", { count: review.actionable })}
              count={review.actionable}
              detail={review.backlog > 0
                ? t("autopilot.overview.widget.reviewBacklog", { count: review.backlog })
                : null}
              onClick={() => openInspector("review")}
            />
            <ActionWidget
              label={t("autopilot.status.needsAttention")}
              ariaLabel={t("autopilot.overview.widget.attentionAria", { count: attentionItems })}
              count={attentionItems}
              onClick={() => openInspector("attention")}
            />
            <ActionWidget
              label={t("autopilot.overview.widget.contextLabel")}
              ariaLabel={t("autopilot.overview.widget.contextAria", { count: suggestionCount })}
              count={suggestionCount}
              onClick={() => openInspector("context")}
            />
          </div>
          {startResult && !starting && (
            <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
              {startResultSummary(startResult, locale, t)}
            </p>
          )}
          {startFailed && <p role="alert" className="flex items-start gap-2 text-sm text-destructive"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />{t(startErrorKey)}</p>}
          {refreshWarning && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-destructive" role="status">
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              <span>{lastGoodAt
                ? t("autopilot.overview.refreshFailedAt", {
                    time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(lastGoodAt),
                  })
                : t("autopilot.overview.refreshFailedInitial")}</span>
              <Button type="button" size="xs" variant="ghost" onClick={() => void load()}>{t("common.retry")}</Button>
            </div>
          )}
        </CardContent>
        <CardFooter className="justify-between gap-3">
          <span className="text-xs text-muted-foreground">{formatChecked(lastGoodAt, locale, t)}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => openInspector("activity")}>
            {t("autopilot.action.viewActivity")}
            <ChevronRight data-icon="inline-end" aria-hidden className="rtl:-scale-x-100" />
          </Button>
        </CardFooter>
      </Card>
      <AutopilotActivityInspector
        projectId={projectId}
        open={inspectorOpen}
        onOpenChange={handleInspectorOpenChange}
        onRunChanged={load}
        fileNames={fileNames}
        overview={overview}
        readiness={overview.readiness}
        initialSection={inspectorSection}
        canControl={canStart}
      />
    </>
  )
}
