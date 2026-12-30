import { ArrowRight } from "lucide-react"
import { Button } from "@/components/ui/button"

/**
 * An optional setup step that is not tracked for completion: it just sends the
 * user to the surface where the work happens (Living Memory standards, the
 * terminology view). No tick mark, because it would never be ticked.
 */
export function LinkStep({
  title,
  description,
  actionLabel,
  onOpen,
}: {
  title: string
  description: string
  actionLabel: string
  onOpen: () => void
}) {
  return (
    <div className="space-y-2 px-4 py-3">
      <div className="space-y-1">
        <span className="text-sm font-medium">{title}</span>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Button size="sm" variant="outline" onClick={onOpen}>
        {actionLabel}
        <ArrowRight aria-hidden className="rtl:-scale-x-100" />
      </Button>
    </div>
  )
}
