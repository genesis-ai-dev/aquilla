// AQU-2995: the Parallels side panel. For the verse being edited it lists the
// other verses in the project that say nearly the same thing, with the team's
// translation of each and a one-click reuse.

import { ArrowLeftRight, CheckCheck, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { RightSidebarPanel } from "@/components/RightSidebarPanel"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"
import type { ParallelMatch } from "@/lib/sync/parallels-read"
import {
  PARALLEL_FLOOR,
  comparableTranslation,
  parallelRefLabel,
  similarityPercent,
  splitParallels,
} from "@/lib/parallels/parallel-state"
import {
  hasAskedParallels,
  requestParallelInsert,
  useActiveParallelCell,
  useCellParallels,
} from "@/lib/parallels/parallels-store"
import { ParallelDiff } from "./ParallelDiff"

export interface ParallelsSidebarProps {
  onClose: () => void
  fileNameFor: (fileId: string) => string | undefined
  /** Go to a verse, in this file or another. */
  onOpenVerse: (match: ParallelMatch) => void
  /** Opens the check view of every pair in the open file; absent when the
   *  file has none. */
  onCheckFile?: () => void
  pairCount: number
  differCount: number
  className?: string
}

export function ParallelsSidebar({
  onClose, fileNameFor, onOpenVerse, onCheckFile, pairCount, differCount, className,
}: ParallelsSidebarProps) {
  const t = useT()
  const active = useActiveParallelCell()
  const matches = useCellParallels(active?.cellId ?? "", !!active)
  const { parallels, similar } = splitParallels(active ? matches : [])
  const loading = !!active && matches.length === 0 && !hasAskedParallels(active.cellId)

  return (
    <RightSidebarPanel
      storageKey="parallels"
      defaultWidth={340}
      minWidth={300}
      className={cn("hidden sm:flex", className)}
      resizeLabel={t("parallels.resize")}
    >
      <div className="flex h-full w-full flex-col border-l bg-card text-sm" data-testid="parallels-panel">
        <div className="flex items-center justify-between border-b p-2">
          <div className="flex min-w-0 items-center gap-1.5 font-medium">
            <ArrowLeftRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span>{t("parallels.title")}</span>
            {active?.label && (
              <span className="truncate rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
                {active.label}
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("parallels.hide")}
            onClick={onClose}
            className="text-muted-foreground"
          >
            <X />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {!active ? (
            <p className="p-4 text-xs text-muted-foreground">{t("parallels.empty.noCell")}</p>
          ) : loading ? (
            <p className="p-4 text-xs text-muted-foreground">{t("common.loading")}</p>
          ) : parallels.length === 0 && similar.length === 0 ? (
            <p className="p-4 text-xs text-muted-foreground" data-testid="parallels-none">
              {t("parallels.empty.none")}
            </p>
          ) : (
            <div className="divide-y">
              {parallels.map((match) => {
                const ref = parallelRefLabel(match, fileNameFor, t("parallels.elsewhere"))
                const translated = comparableTranslation(match.targetText) !== ""
                const canUse = translated && active.writable
                  && comparableTranslation(active.target) !== comparableTranslation(match.targetText)
                return (
                  <div key={`${match.fileId}:${match.cellId}`} className="px-3 py-3" data-testid="parallel-card">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{ref}</span>
                      <span className="shrink-0 rounded border border-emerald-600/60 px-1.5 py-0.5 text-[11px] leading-none text-emerald-700 dark:text-emerald-400">
                        {t("parallels.match", { percent: similarityPercent(match.similarity) })}
                      </span>
                    </div>
                    <div className="mt-2 text-[11px] text-muted-foreground/80">{t("editor.column.source")}</div>
                    <p className="text-muted-foreground">
                      <ParallelDiff text={match.sourceText} against={active.source} />
                    </p>
                    <div className="mt-2 text-[11px] text-muted-foreground/80">{t("editor.column.target")}</div>
                    {translated ? (
                      <p className="text-foreground" data-testid="parallel-card-target">{match.targetText}</p>
                    ) : (
                      <p className="text-muted-foreground/70">{t("parallels.notTranslated")}</p>
                    )}
                    {translated && (
                      <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                        {match.validated && <CheckCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />}
                        {t(match.validated ? "parallels.validated" : "parallels.notValidated")}
                      </div>
                    )}
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {canUse && (
                        <Button
                          type="button"
                          size="sm"
                          data-testid="parallel-card-use"
                          onClick={() => requestParallelInsert(active.cellId, match.targetText)}
                        >
                          {t("parallels.use")}
                        </Button>
                      )}
                      <Button type="button" size="sm" variant="outline" onClick={() => onOpenVerse(match)}>
                        {t("parallels.openVerse")}
                      </Button>
                    </div>
                  </div>
                )
              })}
              {similar.map((match) => (
                <div key={`${match.fileId}:${match.cellId}`} className="px-3 py-2.5" data-testid="parallel-similar">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      className="truncate text-start hover:underline"
                      onClick={() => onOpenVerse(match)}
                    >
                      {parallelRefLabel(match, fileNameFor, t("parallels.elsewhere"))}
                    </button>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {t("parallels.similar", { percent: similarityPercent(match.similarity) })}
                    </span>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    {comparableTranslation(match.targetText) ? match.targetText : match.sourceText}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2 border-t px-3 py-2">
          {onCheckFile && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full justify-between"
              data-testid="parallels-check-file"
              onClick={onCheckFile}
            >
              <span>{t("parallels.checkFile", { count: pairCount })}</span>
              {differCount > 0 && (
                <span className="rounded-md bg-amber-100 px-1.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/50 dark:text-amber-300">
                  {t("parallels.check.differ", { count: differCount })}
                </span>
              )}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            {t("parallels.footer", { percent: Math.round(PARALLEL_FLOOR * 100) })}
          </p>
        </div>
      </div>
    </RightSidebarPanel>
  )
}
