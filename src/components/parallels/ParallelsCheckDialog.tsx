// AQU-2995: every parallel passage of the open file, side by side, grouped by
// what there is to do about it: translated differently, only one side
// translated, or translated the same. Each pair offers the wording of one side
// to the other.
//
// The dialog writes nothing itself. `onApply` is the workspace's own commit
// path, and it can only reach a verse of the open file; for the other side of a
// pair that lives in another file the dialog offers "Open verse" instead.

import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { useT } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { cn } from "@/lib/utils"
import type { ParallelMatch } from "@/lib/sync/parallels-read"
import {
  comparableTranslation,
  parallelRefLabel,
  similarityPercent,
  type PairGroup,
  type ParallelPair,
} from "@/lib/parallels/parallel-state"
import { ParallelDiff } from "./ParallelDiff"

export interface CheckCell {
  id: string
  /** Verse address or row name; null when the row has neither. */
  label: string | null
  source: string
  translated: string
}

export interface ParallelsCheckDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  fileName: string
  fileId: string
  pairs: readonly ParallelPair[]
  cellFor: (cellId: string) => CheckCell | undefined
  fileNameFor: (fileId: string) => string | undefined
  /** Lines read so far and lines to read; equal when the check is complete. */
  progress: { done: number; total: number }
  /** Set when the file is longer than the check reads. */
  checkedLimit: number | null
  /** False for a viewer: the pairs are shown without the copy buttons. */
  canWrite: boolean
  /** Put `text` into a verse of the open file. Resolves when it is saved. */
  onApply: (cellId: string, text: string) => Promise<void>
  onOpenVerse: (match: ParallelMatch) => void
}

const GROUPS: PairGroup[] = ["different", "untranslated", "consistent"]

const FILTER_LABEL: Record<PairGroup, MessageKey> = {
  different: "parallels.check.filter.different",
  untranslated: "parallels.check.filter.untranslated",
  consistent: "parallels.check.filter.consistent",
}

const STATE_LABEL: Record<PairGroup, MessageKey> = {
  different: "parallels.check.state.different",
  untranslated: "parallels.check.state.untranslated",
  consistent: "parallels.check.state.consistent",
}

const STATE_CLASS: Record<PairGroup, string> = {
  different: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  untranslated: "bg-primary/20 text-primary-foreground dark:text-primary",
  consistent: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
}

export function ParallelsCheckDialog({
  open, onOpenChange, fileName, fileId, pairs, cellFor, fileNameFor, progress, checkedLimit,
  canWrite, onApply, onOpenVerse,
}: ParallelsCheckDialogProps) {
  const t = useT()
  const counts: Record<PairGroup, number> = { different: 0, untranslated: 0, consistent: 0 }
  for (const pair of pairs) counts[pair.group]++
  const [chosen, setChosen] = useState<PairGroup | null>(null)
  // Until the translator picks a filter, open on the first group with work in it.
  const group = chosen ?? GROUPS.find((g) => counts[g] > 0) ?? "different"
  const [busy, setBusy] = useState<string | null>(null)
  const shown = pairs.filter((pair) => pair.group === group)
  const checking = progress.done < progress.total

  const apply = async (key: string, cellId: string, text: string) => {
    setBusy(key)
    try {
      await onApply(cellId, text)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-4xl" data-testid="parallels-check">
        <DialogHeader>
          <DialogTitle>{t("parallels.check.title", { file: fileName })}</DialogTitle>
          <DialogDescription className={cn(!checking && checkedLimit === null && "sr-only")}>
            {checking
              ? t("parallels.check.checking", progress)
              : checkedLimit !== null
                ? t("parallels.check.partial", { count: checkedLimit })
                : t("parallels.check.title", { file: fileName })}
          </DialogDescription>
          <div className="flex flex-wrap gap-1.5 pt-1" role="tablist">
            {GROUPS.map((g) => (
              <button
                key={g}
                type="button"
                role="tab"
                aria-selected={g === group}
                data-testid={`parallels-filter-${g}`}
                onClick={() => setChosen(g)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-xs transition-colors",
                  g === group
                    ? "border-foreground bg-foreground text-background"
                    : "text-muted-foreground hover:bg-accent",
                )}
              >
                {t(FILTER_LABEL[g], { count: counts[g] })}
              </button>
            ))}
          </div>
        </DialogHeader>

        <DialogBody className="space-y-3 pb-1">
          {pairs.length === 0 && !checking ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t("parallels.check.none")}</p>
          ) : shown.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {checking ? t("common.loading") : t("parallels.check.emptyGroup")}
            </p>
          ) : (
            shown.map((pair) => {
              const cell = cellFor(pair.cellId)
              if (!cell) return null
              const { match } = pair
              const key = `${pair.cellId}:${match.fileId}:${match.cellId}`
              const hereRef = cell.label ?? fileName
              const thereRef = parallelRefLabel(match, fileNameFor, t("parallels.elsewhere"))
              const here = comparableTranslation(cell.translated)
              const there = comparableTranslation(match.targetText)
              const thereInFile = match.fileId === fileId && !!cellFor(match.cellId)
              return (
                <div key={key} className="rounded-lg border" data-testid="parallels-pair" data-pair-group={pair.group}>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
                    <span className="text-sm font-medium">
                      {hereRef} <span className="text-muted-foreground">↔</span> {thereRef}
                    </span>
                    <span className={cn("rounded-full px-2 py-0.5 text-xs", STATE_CLASS[pair.group])}>
                      {t(STATE_LABEL[pair.group], { percent: similarityPercent(match.similarity) })}
                    </span>
                  </div>
                  <div className="grid gap-px bg-border sm:grid-cols-2">
                    <PairSide
                      heading={hereRef}
                      source={cell.source}
                      againstSource={match.sourceText}
                      target={cell.translated}
                      againstTarget={pair.group === "different" ? match.targetText : ""}
                      emptyLabel={t("parallels.check.empty")}
                    />
                    <PairSide
                      heading={thereRef}
                      source={match.sourceText}
                      againstSource={cell.source}
                      target={match.targetText}
                      againstTarget={pair.group === "different" ? cell.translated : ""}
                      emptyLabel={t("parallels.notTranslated")}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2 border-t px-3 py-2">
                    {canWrite && there && here !== there && (
                      <Button
                        type="button"
                        size="sm"
                        variant={here ? "outline" : "default"}
                        disabled={busy !== null}
                        data-testid="parallels-pair-use-here"
                        onClick={() => void apply(key, pair.cellId, match.targetText)}
                      >
                        {here
                          ? t("parallels.check.useHere", { ref: thereRef })
                          : t("parallels.check.copyFrom", { ref: thereRef })}
                      </Button>
                    )}
                    {canWrite && here && here !== there && thereInFile && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        data-testid="parallels-pair-use-there"
                        onClick={() => void apply(key, match.cellId, cell.translated)}
                      >
                        {t("parallels.check.useThere", { ref: thereRef })}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        onOpenChange(false)
                        onOpenVerse(match)
                      }}
                    >
                      {t("parallels.openVerse")}
                    </Button>
                  </div>
                </div>
              )
            })
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function PairSide({
  heading, source, againstSource, target, againstTarget, emptyLabel,
}: {
  heading: string
  source: string
  againstSource: string
  target: string
  againstTarget: string
  emptyLabel: string
}) {
  return (
    <div className="min-w-0 bg-background px-3 py-2.5 text-sm">
      <div className="text-xs font-medium text-muted-foreground">{heading}</div>
      <p className="mt-1 text-muted-foreground">
        <ParallelDiff text={source} against={againstSource} />
      </p>
      {comparableTranslation(target) ? (
        <p className="mt-1.5 text-foreground" data-testid="parallels-pair-target">
          <ParallelDiff text={comparableTranslation(target)} against={comparableTranslation(againstTarget)} />
        </p>
      ) : (
        <p className="mt-1.5 text-muted-foreground/70 italic">{emptyLabel}</p>
      )}
    </div>
  )
}
