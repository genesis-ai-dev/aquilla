import { progressPercent } from "@/lib/progress/progress-percent"
import { PROGRESS_BG } from "@/lib/progress/progress-palette"
import { cn } from "@/lib/utils"
import { validationHasAudio } from "@/lib/assignments/validation-progress"
import type { ValidationCounts, ValidationProgress } from "@/lib/sync/assignments"

/**
 * A validate assignment's own-approval bars: text, and a second one for
 * recordings once the scope has any. "N left" beside them counts both halves,
 * so a text bar alone read full with every recording still to approve.
 */
export function ValidationBars({ validation, className }: { validation: ValidationProgress; className?: string }) {
  const bar = (c: ValidationCounts, tone: "textValidated" | "audioValidated") => (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <span
        className={cn("block h-full rounded-full transition-all", PROGRESS_BG[tone])}
        style={{ width: `${progressPercent(c.validated, c.total)}%` }}
        data-testid={`validation-bar-${tone}`}
      />
    </span>
  )
  return (
    <span className={cn("block space-y-1", className)}>
      {bar(validation.text, "textValidated")}
      {validationHasAudio(validation) && bar(validation.audio, "audioValidated")}
    </span>
  )
}
