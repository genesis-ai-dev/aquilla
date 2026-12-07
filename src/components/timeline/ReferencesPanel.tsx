// The References panel: a tab in the media view's dock listing the other files
// this file shows beside its own lines, and the files that show it.
// (COMEANDSEE batch 3, M2 — board 18 "The docking view", 207 · Dub's and
// 207 · Subtitles' References tabs; board 23 "your mix" draws the same panel.)
//
// Organization-agnostic (q247–249): every word comes from the files' names and
// the reference itself (`file-references.ts`), never from what kind of project
// this is.
//
// What it shows, top to bottom:
//   - a card per file this one refers to: its name, how fresh the read is (with
//     Read again), what the reference does, and "Show this file there too
//     (both ways)";
//   - a card per file that refers to this one with both ways on; for one
//     without, a line saying it refers here and where to switch both ways on;
//   - on a referring file, "Line up" with what is left to review, opening the
//     Pairings (boards 79 C / batch 1 D4, which replaced the inline cards board
//     18 drew).
//
// No "Add a reference": a reference is made by the import that brings the
// file in, and nothing yet links two existing files (see the batch 3 report).

import { useState } from "react"
import { Link2, RefreshCw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { AppTooltip } from "@/components/ui/tooltip"
import { useFormat } from "@/lib/i18n/format"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"

export type ReferenceReadStatus = "idle" | "loading" | "ready" | "error"

export interface OutgoingReference {
  id: string
  name: string
  /** The first read of the other file's lines, as the timeline lane uses it. */
  status: ReferenceReadStatus
  /** When the last good read landed (ms). */
  readAt: number | null
  /** Read again is in flight; the last good read is still in use. */
  refreshing: boolean
  /** Read again failed; the last good read is still in use. */
  refreshFailed: boolean
  onReadAgain(): void
  /** Both ways can draw this file on the other one (`bothWaysRowPossible`).
   *  False: no checkbox, since ticking it would show nothing. */
  bothWaysPossible: boolean
  bothWays: boolean
  onBothWaysChange(on: boolean): void
}

export interface IncomingReference {
  id: string
  name: string
  /** Its both ways can draw it here at all (`bothWaysRowPossible`). */
  possible: boolean
  /** It has both ways on. */
  bothWays: boolean
  /** Its lines as read here, for the row: still reading, failed, or read
   *  with no timed line. */
  lines: "loading" | "ready" | "failed" | "empty"
}

export interface ReferencesPanelProps {
  refersTo: OutgoingReference | null
  referredBy: readonly IncomingReference[]
  /** On a referring file: what is left to review, and the way to the Pairings. */
  lineUp: { toReview: number | null; onOpen(): void } | null
}

function Card({ children, testId }: { children: React.ReactNode; testId: string }) {
  return (
    <div data-testid={testId} className="flex flex-col gap-1.5 rounded-md border border-border bg-card p-2.5 text-xs">
      {children}
    </div>
  )
}

function CardHead({ name, status }: { name: string; status?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Link2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={name}>{name}</span>
      {status}
    </div>
  )
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()

/** "Read 14:02" (with the date when not today), kept as of the last good read;
 *  a failed Read again says so and keeps that time. */
function ReadStatus({ reference: r }: { reference: OutgoingReference }) {
  const t = useT()
  const fmt = useFormat()
  // "Today" as of this panel's mount (a lazy initial value, so the render stays
  // pure); a read lands after it, so a read made today always shows its time.
  const [mountedAt] = useState(() => Date.now())
  const when = r.readAt === null
    ? null
    : r.readAt >= mountedAt || sameDay(r.readAt, mountedAt)
      ? fmt.time(r.readAt)
      : fmt.dateTime(r.readAt, { dateStyle: "medium", timeStyle: "short" })
  const tone: "busy" | "warn" | "ok" =
    r.status === "loading" || r.refreshing ? "busy" : r.status === "error" || r.refreshFailed ? "warn" : "ok"
  const words =
    r.status === "loading" || r.refreshing
      ? t("editor.references.statusReading")
      : r.status === "error"
        ? t("editor.references.statusError")
        : r.status === "ready" && when !== null
          ? r.refreshFailed
            ? t("editor.references.statusRefreshFailed", { time: when })
            : t("editor.references.statusRead", { time: when })
          : null
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      {words && (
        <span
          data-testid="references-status"
          className={cn(
            "whitespace-nowrap text-[11px]",
            tone === "warn" ? "text-amber-700 dark:text-amber-400" : tone === "ok" ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground",
          )}
        >
          {words}
        </span>
      )}
      <AppTooltip content={t("editor.references.readAgain")}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground hover:text-foreground"
          aria-label={t("editor.references.readAgain")}
          data-testid="references-read-again"
          disabled={tone === "busy"}
          onClick={r.onReadAgain}
        >
          <RefreshCw />
        </Button>
      </AppTooltip>
    </span>
  )
}

export function ReferencesPanel({ refersTo, referredBy, lineUp }: ReferencesPanelProps) {
  const t = useT()
  const shown = referredBy.filter((r) => r.possible && r.bothWays)
  const quiet = referredBy.filter((r) => !(r.possible && r.bothWays))
  const nothingShown = !refersTo && shown.length === 0
  return (
    <div data-testid="references-panel" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {refersTo && (
        <Card testId="references-card-out">
          <CardHead name={refersTo.name} status={<ReadStatus reference={refersTo} />} />
          <p className="text-muted-foreground">{t("editor.references.outHint")}</p>
          {refersTo.bothWaysPossible && (
            <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-foreground">
              <Checkbox
                data-testid="references-both-ways"
                checked={refersTo.bothWays}
                onCheckedChange={(checked) => refersTo.onBothWaysChange(checked === true)}
              />
              {t("editor.references.bothWays")}
            </label>
          )}
        </Card>
      )}
      {shown.map((r) => (
        <Card key={r.id} testId={`references-card-in-${r.id}`}>
          <CardHead name={r.name} />
          <p data-testid={`references-card-in-${r.id}-hint`} className={cn(r.lines === "failed" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
            {r.lines === "failed"
              ? t("editor.references.inReadFailed", { file: r.name })
              : r.lines === "empty"
                ? t("editor.references.inNoLines", { file: r.name })
                : t("editor.references.inHint", { file: r.name })}
          </p>
        </Card>
      ))}
      {quiet.map((r, i) => {
        const first = nothingShown && i === 0
        return (
          <p key={r.id} data-testid={`references-referred-by-${r.id}`} className="text-xs text-muted-foreground">
            {r.possible
              ? t(first ? "editor.references.emptyReferredBy" : "editor.references.referredBy", { file: r.name })
              : t(first ? "editor.references.emptyReferredByOnly" : "editor.references.referredByOnly", { file: r.name })}
          </p>
        )
      })}
      {lineUp && (
        <div data-testid="references-line-up" className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1">
          <span className="text-sm font-semibold">{t("editor.references.lineUp")}</span>
          {lineUp.toReview !== null && (
            <span
              data-testid="references-line-up-count"
              className={cn("text-xs", lineUp.toReview > 0 ? "text-orange-700 dark:text-orange-400" : "text-muted-foreground")}
            >
              {lineUp.toReview > 0
                ? t("editor.timeline.cueLinkToReview", { count: lineUp.toReview })
                : t("editor.timeline.cueLinkNothingToReview")}
            </span>
          )}
          <Button type="button" size="xs" variant="outline" className="ms-auto" data-testid="references-open-pairings" onClick={lineUp.onOpen}>
            {t("editor.references.openPairings")}
          </Button>
        </div>
      )}
    </div>
  )
}
