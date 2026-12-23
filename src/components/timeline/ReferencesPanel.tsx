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
//   - a card per file this one refers to: its name, when its lines were last
//     updated (they update by themselves; Refresh by hand), what the reference does, Remove, and Line up (with what is
//     left to review on the one lined up);
//   - when the reference moved on since the pull or the pairing, a plain line
//     saying so, with Pull again / Re-pair (Sam, Dec 11);
//   - "Add a reference": a plain menu of the project's other files;
//   - the files that refer to this one, as a plain list.
//
// One-way (Sam, Dec 8): to show this file on another, open that one and add
// this file there.

import { useState } from "react"
import { ArrowDownToLine, ClipboardCheck, Link2, Plus, RefreshCw, Users, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { AppTooltip } from "@/components/ui/tooltip"
import { useFormat } from "@/lib/i18n/format"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"

export type ReferenceReadStatus = "idle" | "loading" | "ready" | "error"

export interface OutgoingReference {
  id: string
  name: string
  /** The first read of the other file's lines, as the timeline row uses it. */
  status: ReferenceReadStatus
  /** When the last good read landed (ms). */
  readAt: number | null
  /** A refresh is in flight; the last good read is still in use. */
  refreshing: boolean
  /** A refresh failed; the last good read is still in use. */
  refreshFailed: boolean
  onRefresh(): void
  /** Remove it (for someone who may). */
  onRemove?: () => void
  /** Line up with it and open the Pairings. `toReview` on the one lined up
   *  (its pairings read), else null. Absent for someone who may not. */
  lineUp?: { toReview: number | null; onOpen(): void }
  /** Check characters across this reference (question 267): how many
   *  pairings disagree (null while one of the two files has no characters).
   *  Only on the reference lined up with, for someone who may. */
  checkCharacters?: { open: number | null; onOpen(): void }
  /** Sam, Dec 11: "Pull linked text into empty lines" on the reference linked
   *  with, until a first pull is done (the file menu keeps it after). */
  pull?: { disabled: boolean; onOpen(): void }
  /** Sam, Dec 11: the reference moved on since the pull ("N lines changed in
   *  {file} since your pull" → Pull again). Absent when none changed. */
  changedSincePull?: { count: number; disabled: boolean; onPullAgain(): void }
  /** …and since the pairing: lines the auto-pairing would pair that have no
   *  pair now ("N lines can be paired" → Re-pair). Absent when none. */
  unpaired?: { count: number; disabled: boolean; onRepair(): void }
}

export interface ReferringFile {
  id: string
  name: string
}

export interface ReferencesPanelProps {
  refersTo: readonly OutgoingReference[]
  referredBy: readonly ReferringFile[]
  /** "Add a reference": the files it offers. Null for someone who may not. */
  add: { files: readonly ReferringFile[]; onAdd(fileId: string): void } | null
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

/** "Updated 14:02" (with the date when not today), kept as of the last good
 *  read; a failed refresh says so and keeps that time. */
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
            : t("editor.references.statusUpdated", { time: when })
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
      <AppTooltip content={t("editor.references.refresh")}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground hover:text-foreground"
          aria-label={t("editor.references.refresh")}
          data-testid="references-read-again"
          disabled={tone === "busy"}
          onClick={r.onRefresh}
        >
          <RefreshCw />
        </Button>
      </AppTooltip>
    </span>
  )
}

export function ReferencesPanel({ refersTo, referredBy, add }: ReferencesPanelProps) {
  const t = useT()
  return (
    <div data-testid="references-panel" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {refersTo.length === 0 && (
        <p data-testid="references-empty" className="text-xs text-muted-foreground">{t("editor.references.empty")}</p>
      )}
      {refersTo.map((r) => (
        <Card key={r.id} testId={`references-card-${r.id}`}>
          <CardHead
            name={r.name}
            status={
              <>
                <ReadStatus reference={r} />
                {r.onRemove && (
                  <AppTooltip content={t("editor.references.remove")}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={t("editor.references.removeNamed", { file: r.name })}
                      data-testid={`references-remove-${r.id}`}
                      onClick={r.onRemove}
                    >
                      <X />
                    </Button>
                  </AppTooltip>
                )}
              </>
            }
          />
          <p className="text-muted-foreground">{t("editor.references.addedHint")}</p>
          {r.changedSincePull && (
            <div data-testid={`references-changed-${r.id}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-orange-700 dark:text-orange-400">
                {t("editor.references.changedSincePull", { count: r.changedSincePull.count, file: r.name })}
              </span>
              <Button type="button" size="xs" variant="outline" className="ms-auto" disabled={r.changedSincePull.disabled} onClick={r.changedSincePull.onPullAgain} data-testid={`references-pull-again-${r.id}`}>
                <ArrowDownToLine />
                {t("editor.dub.pullAgain")}
              </Button>
            </div>
          )}
          {r.unpaired && (
            <div data-testid={`references-unpaired-${r.id}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-orange-700 dark:text-orange-400">
                {t("editor.references.notPaired", { count: r.unpaired.count })}
              </span>
              <Button type="button" size="xs" variant="outline" className="ms-auto" disabled={r.unpaired.disabled} onClick={r.unpaired.onRepair} data-testid={`references-repair-${r.id}`}>
                <Link2 />
                {t("editor.references.repair")}
              </Button>
            </div>
          )}
          {r.lineUp && (
            <div data-testid={`references-line-up-${r.id}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {r.lineUp.toReview !== null && (
                <span
                  data-testid="references-line-up-count"
                  className={cn("text-xs", r.lineUp.toReview > 0 ? "text-orange-700 dark:text-orange-400" : "text-muted-foreground")}
                >
                  {r.lineUp.toReview > 0
                    ? t("editor.timeline.cueLinkToReview", { count: r.lineUp.toReview })
                    : t("editor.timeline.cueLinkNothingToReview")}
                </span>
              )}
              {/* Question 267 (Sam, Dec 9): the checks live on the reference,
                  in one small menu: how the lines are lined up, and the
                  characters across the pairings. */}
              {r.pull && (
                <Button type="button" size="xs" variant="outline" className="ms-auto" disabled={r.pull.disabled} onClick={r.pull.onOpen} data-testid={`references-pull-${r.id}`}>
                  <ArrowDownToLine />
                  {t("editor.dub.pullLinked")}
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button type="button" size="xs" variant="outline" className={cn("relative", !r.pull && "ms-auto")} data-testid={`references-check-${r.id}`}>
                      <ClipboardCheck />
                      {t("editor.references.check")}
                      {(r.checkCharacters?.open ?? 0) > 0 && (
                        <span
                          data-testid="references-check-count"
                          className="absolute -end-1.5 -top-1.5 rounded-full bg-amber-500 px-1 text-[10px] leading-4 font-semibold text-white"
                        >
                          {r.checkCharacters?.open}
                        </span>
                      )}
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="min-w-56">
                  <DropdownMenuItem data-testid={`references-open-pairings-${r.id}`} onClick={r.lineUp.onOpen}>
                    <Link2 />
                    <span className="flex-1">{t("editor.references.lineUp")}</span>
                    {r.lineUp.toReview !== null && r.lineUp.toReview > 0 && (
                      <span className="text-[11px] text-orange-700 dark:text-orange-400">{r.lineUp.toReview}</span>
                    )}
                  </DropdownMenuItem>
                  {r.checkCharacters && (
                    <DropdownMenuItem data-testid={`references-check-characters-${r.id}`} onClick={r.checkCharacters.onOpen}>
                      <Users />
                      <span className="flex-1">{t("editor.timeline.menuCheckCharacters")}</span>
                      {(r.checkCharacters.open ?? 0) > 0 && (
                        <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">{r.checkCharacters.open}</span>
                      )}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </Card>
      ))}
      {add && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button type="button" size="xs" variant="outline" className="self-start" data-testid="references-add">
                <Plus />
                {t("editor.references.add")}
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="max-h-80 min-w-56 overflow-y-auto">
            {add.files.length === 0 ? (
              <DropdownMenuItem disabled>{t("editor.references.addNone")}</DropdownMenuItem>
            ) : (
              add.files.map((f) => (
                <DropdownMenuItem key={f.id} data-testid={`references-add-${f.id}`} onClick={() => add.onAdd(f.id)}>
                  {f.name}
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {referredBy.length > 0 && (
        <div data-testid="references-referred-by" className="flex flex-col gap-0.5 pt-1 text-xs">
          <span className="font-semibold">{t("editor.references.referredByHeading")}</span>
          {referredBy.map((r) => (
            <span key={r.id} data-testid={`references-referred-by-${r.id}`} className="truncate text-muted-foreground" title={r.name}>
              {r.name}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
