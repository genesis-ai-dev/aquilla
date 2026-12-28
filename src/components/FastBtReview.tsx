import { useState } from "react"
import { ArrowRight, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { FastBtReading } from "@/lib/completion/fastbt"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"

const evidenceLabels = {
  stable: "editor.bt.stableLead",
  sparse: "editor.bt.sparseEvidence",
  contested: "editor.bt.competingEvidence",
  fragile: "editor.bt.fragileLead",
  overlap: "editor.bt.sharedEvidence",
} as const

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
  // A phrase can occur more than once in this line. Its evidence counts
  // describe the same project examples at every occurrence.
  const phrases = reading.phrases.filter(({ input, output }, i, all) =>
    all.findIndex(p => p.input === input && p.output === output) === i,
  )
  const words = reading.words.flatMap(({ input, selected, alternatives }) => {
    const other = [...new Set(alternatives)].filter(x => x && x !== selected)
    return other.length ? [{ input, selected, other }] : []
  })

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

      {!!phrases.length && (
        <section>
          <h5 className="text-[11px] font-medium">{t("editor.bt.phraseReadings")}</h5>
          {phrases.some(p => p.input.includes("…") || p.output.includes("…")) && (
            <p className="text-[11px] text-muted-foreground">{t("editor.bt.phraseGap")}</p>
          )}
          <dl className="divide-y divide-border/60">
            {phrases.map(({ input, output, pairedRows, inputRows, state }, i) => (
              <div key={i} className="py-1">
                <dt className="flex flex-wrap items-center gap-x-1.5">
                  <bdi>{input}</bdi>
                  <ArrowRight aria-hidden className="size-3 text-muted-foreground rtl:rotate-180" />
                  <bdi className="font-medium">{output}</bdi>
                </dt>
                <dd className="flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                  <span>{t("editor.bt.pairedExamples", { paired: pairedRows, total: inputRows })}</span>
                  <span>{t(evidenceLabels[state])}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {!!words.length && (
        <table className="w-full table-fixed text-start">
          <thead>
            <tr className="text-[11px] text-muted-foreground">
              <th scope="col" className="w-[28%] pe-2 text-start font-medium">{t("editor.bt.translatedWord")}</th>
              <th scope="col" className="w-[28%] pe-2 text-start font-medium">{t("editor.bt.computedGloss")}</th>
              <th scope="col" className="text-start font-medium">{t("editor.bt.wordAlternatives")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {words.map(({ input, selected, other }, i) => (
              <tr key={i} className="align-top">
                <th scope="row" className="py-1 pe-2 text-start font-medium"><bdi>{input}</bdi></th>
                <td className="py-1 pe-2"><bdi>{selected}</bdi></td>
                <td className="py-1">
                  <ul className="flex flex-wrap gap-1">
                    {other.map(text => (
                      <li key={text} className="rounded bg-background px-1.5"><bdi>{text}</bdi></li>
                    ))}
                  </ul>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
