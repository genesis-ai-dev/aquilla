import { TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { NOTE_CONTENT_CLASS } from "@/components/ui/info-note"
import { useT } from "@/lib/i18n/I18nProvider"
import { conflictForCell, dismissConflict, useConflictDetails } from "@/lib/offline/conflicts"
import { cn } from "@/lib/utils"

/**
 * Per-cell offline-conflict badge, in the editor row's gutter. Renders
 * nothing unless this cell holds an edit made offline that lost to someone
 * else's on reconnect (src/lib/offline/conflicts.ts). The local copy then
 * shows the winning text, so the badge is how the user finds their own:
 * its note quotes the offline version and opens the line's history, whose
 * "stale branch" entry restores it. Stays until the user dismisses it.
 */
export function ConflictIndicator({
  projectId,
  fileId,
  cellId,
  targetLang,
  onOpenHistory,
  className,
}: {
  projectId: string
  fileId: string | null | undefined
  cellId: string
  /** The lane being shown (`""` = the default lane). */
  targetLang: string
  onOpenHistory?: (cellId: string) => void
  className?: string
}) {
  const conflicts = useConflictDetails()
  const t = useT()
  const conflict = conflictForCell(conflicts, projectId, fileId, cellId, targetLang)
  if (!conflict) return null

  return (
    <Popover>
      <PopoverTrigger
        nativeButton={false}
        render={
          <span
            role="button"
            tabIndex={0}
            aria-label={t("workspace.offline.conflictIndicatorTooltip")}
            data-testid="offline-conflict-indicator"
            className={cn(
              "inline-flex cursor-pointer items-center text-amber-600 hover:text-amber-700 dark:text-amber-500 dark:hover:text-amber-400",
              className,
            )}
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent sideOffset={6} className={cn(NOTE_CONTENT_CLASS, "flex max-w-xs flex-col gap-2")}>
        <p>{t("workspace.offline.conflictIndicatorTooltip")}</p>
        {conflict.value !== null && (
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-medium">{t("workspace.offline.conflictYourVersion")}</span>
            <blockquote className="line-clamp-4 border-s-2 border-amber-500/60 ps-2 whitespace-pre-wrap">
              {conflict.value}
            </blockquote>
          </div>
        )}
        <div className="flex justify-end gap-1.5">
          <Button size="xs" variant="ghost" onClick={() => dismissConflict(conflict.key)}>
            {t("workspace.offline.conflictDismiss")}
          </Button>
          {onOpenHistory && (
            <Button size="xs" variant="outline" onClick={() => onOpenHistory(cellId)}>
              {t("workspace.offline.conflictOpenHistory")}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
