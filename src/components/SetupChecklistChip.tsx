import { memo } from "react"
import { ClipboardList } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useT } from "@/lib/i18n/I18nProvider"

interface Props {
  /** The hint is open: shown once, by the workspace, when the checklist is first dismissed. */
  tooltipOpen: boolean
  dismissed: boolean
  completedCount: number
  totalCount: number
  onTooltipClose: () => void
  onOpenChecklist: () => void
}

/**
 * The "Setup: n/N" chip at the foot of the Files panel, which reopens the
 * setup checklist.
 *
 * A component of its own, memoized, because the workspace renders for every
 * response and every cell commit, and drawn inline there the chip's tooltip
 * tree redrew each time (AQU-2655, decision 0013: "a row's props are stable").
 * Both handlers must keep their identity between renders.
 */
export const SetupChecklistChip = memo(function SetupChecklistChip({
  tooltipOpen, dismissed, completedCount, totalCount, onTooltipClose, onOpenChecklist,
}: Props) {
  const t = useT()
  return (
    <div className="mt-auto border-t px-2 pb-2 pt-2">
      {/* AQU-2260 (Sam, Oct 29): nothing explains itself on hover.
          The hint is shown once, by the code, when the checklist
          is first dismissed (handleChecklistOpenChange); a hover
          or a focus asking it to open is ignored, and only a
          close is let through. */}
      <Tooltip open={tooltipOpen} onOpenChange={(next) => { if (!next) onTooltipClose() }}>
        <TooltipTrigger
          render={
            <button
              onClick={onOpenChecklist}
              className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium hover:bg-accent hover:text-foreground ${dismissed ? "text-muted-foreground/50" : "text-muted-foreground"}`}
            />
          }
        >
          <ClipboardList className="h-3 w-3" />
          {dismissed
            ? t("nav.sidebarSection.setupChipDismissed")
            : t("nav.sidebarSection.setupChipProgress", {
                // AQU-511 bidi: the "n/N" run must stay LTR digit-slash-
                // digit even under Arabic's RTL bidi algorithm, so it's
                // wrapped in Unicode isolates (FSI…PDI) before being
                // interpolated — the catalog string never juxtaposes the
                // digits against RTL text directly.
                ratio: `⁨${completedCount}/${totalCount}⁩`,
                totalCount,
              })}
        </TooltipTrigger>
        <TooltipContent side="right">
          {t("nav.sidebarSection.setupChipTooltip")}
        </TooltipContent>
      </Tooltip>
    </div>
  )
})
