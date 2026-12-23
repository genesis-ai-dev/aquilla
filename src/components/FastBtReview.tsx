import { useState } from "react"
import { ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { FastBtReading } from "@/lib/completion/fastbt"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"

type Props = {
  reading: FastBtReading
  /** A saved correction can differ from the computed gloss. */
  visibleGloss: string
}

// Review is read-only. Even the first prediction stays out of the
// correction editor and the AI back-translation's "Use this gloss" action.
export function FastBtReview(props: Props) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-2 border-t border-border/60 pt-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="h-auto w-full justify-start py-1.5 text-start text-[11px] whitespace-normal"
      >
        <ChevronRight
          aria-hidden
          className={cn("size-3.5", open ? "rotate-90" : "rtl:rotate-180")}
        />
        {t("editor.bt.exploreReadings")}
      </Button>
      {open && <ReadingDetails {...props} />}
    </div>
  )
}

function ReadingDetails({ reading, visibleGloss }: Props) {
  const t = useT()
  const semantic = reading.semantic.trim()
  const shown = new Set([visibleGloss, reading.text, semantic])
  const sentences = [...new Set(reading.sentences)].filter(
    text => text && !shown.has(text),
  )
  return (
    <div className="space-y-3 pt-2 text-xs leading-relaxed [overflow-wrap:anywhere]">
      <section>
        <h5 className="text-[11px] font-medium">{t("editor.bt.semanticPrediction")}</h5>
        {semantic && semantic !== visibleGloss ? (
          <p dir="auto" className="mt-1 text-[13px]">{semantic}</p>
        ) : (
          <p className="text-muted-foreground">
            {t(semantic ? "editor.bt.samePrediction" : "editor.bt.noPrediction")}
          </p>
        )}
        {!!sentences.length && (
          <>
            <h6 className="mt-2 text-[11px] font-medium">{t("editor.bt.otherSentences")}</h6>
            <ul className="list-disc ps-4 marker:text-muted-foreground">
              {sentences.map(text => <li key={text}><bdi>{text}</bdi></li>)}
            </ul>
          </>
        )}
        {(semantic || sentences.length > 0) && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t("editor.bt.predictionWarning")}
          </p>
        )}
      </section>
    </div>
  )
}
