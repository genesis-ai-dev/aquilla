import { useState } from "react"
import { Sparkles, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import type { RenameSuggestion } from "@/lib/file-labeling/detect"
import { RenameSuggestionsDialog } from "./RenameSuggestionsDialog"

interface Props {
  suggestions: RenameSuggestion[]
  onApply: (chosen: RenameSuggestion[]) => void
  onDismiss: () => void
}

export function SuggestionBanner({ suggestions, onApply, onDismiss }: Props) {
  const t = useT()
  const [reviewOpen, setReviewOpen] = useState(false)
  const { list } = useFormat()
  if (suggestions.length === 0) return null
  const bibleCount = suggestions.filter((s) => s.source === "bible-book").length
  const seCount = suggestions.filter((s) => s.source === "season-episode").length
  const parts: string[] = []
  if (bibleCount > 0) parts.push(t("agent.rename.bibleBooks", { count: bibleCount }))
  if (seCount > 0) parts.push(t("agent.rename.episodes", { count: seCount }))
  const family = suggestions.length - bibleCount - seCount
  if (family > 0) parts.push(t("agent.rename.numberedFiles", { count: family }))

  return (
    <>
      <div className="mx-2 mt-2 mb-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800/40 dark:bg-amber-950/30 dark:text-amber-300">
        <div className="flex items-start gap-1.5">
          <Sparkles className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{t("agent.rename.banner", { items: list(parts) })}</p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Button variant="outline" onClick={() => setReviewOpen(true)}>{t("agent.rename.review")}</Button>
              <Button onClick={() => onApply(suggestions)}>{t("agent.rename.applyAll")}</Button>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-amber-800 hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-900/40"
            onClick={onDismiss}
            aria-label={t("common.dismiss")}
          >
            <X />
          </Button>
        </div>
      </div>
      <RenameSuggestionsDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        suggestions={suggestions}
        onApply={onApply}
      />
    </>
  )
}
