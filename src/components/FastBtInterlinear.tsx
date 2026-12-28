import { useRef, useState } from "react"
import { ArrowRight, Check } from "lucide-react"
import {
  Popover, PopoverContent, PopoverTitle, PopoverTrigger,
} from "@/components/ui/popover"
import type {
  FastBtOption, FastBtReading, FastBtWord,
} from "@/lib/completion/fastbt"
import { tokenSpans } from "@/lib/completion/tokenize"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { formatPercent } from "@/lib/i18n/format"
import { cn } from "@/lib/utils"

const evidenceLabels = {
  stable: "editor.bt.stableLead",
  sparse: "editor.bt.sparseEvidence",
  contested: "editor.bt.competingEvidence",
  fragile: "editor.bt.fragileLead",
  overlap: "editor.bt.sharedEvidence",
} as const

function supportLabel(value: number, locale: string) {
  if (value > 0 && value < 0.01) return "<" + formatPercent(0.01, locale)
  if (value > 0.99 && value < 1) return ">" + formatPercent(0.99, locale)
  return formatPercent(value, locale)
}

// Use the actual draft's spelling and punctuation. Fall back to the decoder's
// own surface forms if Unicode normalization changes token boundaries.
function draftTokens(draft: string, words: FastBtWord[]) {
  const parts = tokenSpans(draft)
  const tokens = words.flatMap(w => w.input.split(" "))
  if (parts.length !== tokens.length || parts.some((p, i) =>
    p.raw.normalize("NFKC") !== tokens[i].normalize("NFKC"),
  )) return tokens.map(text => ({ text, separator: " " }))

  return parts.map(({ start, end }, i) => ({
    text: draft.slice(i ? start : 0, end),
    separator: draft.slice(end, parts[i + 1]?.start),
  }))
}

type Props = { draft: string; reading: FastBtReading }

export function FastBtInterlinear({ draft, reading }: Props) {
  const { t, locale } = useI18n()
  const line = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState<FastBtWord | null>(null)
  const [preview, setPreview] = useState<number[] | null>(null)
  const active = open && reading.words.includes(open)
    ? preview ?? open.positions : null
  const tokens = draftTokens(draft, reading.words)

  return (
    <div className="mt-2">
      <div ref={line} dir="auto" role="group"
        aria-label={t("editor.bt.translatedWord") + " · " + t("editor.bt.computedGloss")}
        className="flex flex-wrap items-start gap-x-1 gap-y-2">
        {reading.words.map(word => {
          const { positions, selected, support } = word
          const linked = positions.some(p => active?.includes(p))
          const heat = support === null ? 0 : 0.04 + 0.48 * (1 - support)
          return (
            <Popover key={positions[0]} open={open === word}
              onOpenChange={next => {
                setOpen(current => next ? word : current === word ? null : current)
                setPreview(null)
              }}>
              <PopoverTrigger
                type="button"
                className={cn(
                  "group/reading flex max-w-full flex-col items-stretch gap-0.5",
                  "rounded-md px-0.5 py-1 text-center [overflow-wrap:anywhere]",
                  "cursor-pointer focus-visible:outline-2 focus-visible:outline-ring",
                  !preview && "hover:bg-foreground/5 focus-visible:bg-foreground/5",
                )}
              >
                <span className="px-1 text-[13px] font-medium">
                  {positions.map((pos, i) => {
                    const part = tokens[pos]
                    return (
                      <span key={pos}>
                        <span data-linked={active?.includes(pos) || undefined}
                          className={cn(
                            "rounded-sm decoration-2 underline-offset-2",
                            "data-linked:bg-amber-500/20 data-linked:underline",
                            !preview && "group-hover/reading:underline group-focus-visible/reading:underline",
                          )}>
                          {part.text}
                        </span>
                        {i === positions.length - 1
                          ? part.separator.trimEnd() : part.separator}
                      </span>
                    )
                  })}
                </span>
                <span dir="auto" data-linked={linked || undefined}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-xs leading-4",
                    "ring-inset ring-amber-600/80 data-linked:ring-1",
                    !preview && "group-hover/reading:ring-1 group-focus-visible/reading:ring-1",
                    support === null && "text-muted-foreground underline decoration-dotted",
                  )}
                  style={{ backgroundColor: `color-mix(in srgb, var(--color-amber-500) ${heat * 100}%, transparent)` }}
                >
                  {selected || "—"}
                </span>
                <span dir="auto" className="sr-only">
                  {support === null ? t("editor.bt.unscored")
                    : t("editor.bt.support", { amount: supportLabel(support, locale) })}
                </span>
              </PopoverTrigger>
              {open === word && (
                <PopoverContent anchor={line} sideOffset={6}
                  ref={popup} initialFocus={popup} tabIndex={-1}
                  className="max-h-[min(22rem,var(--available-height))] max-w-[calc(100vw-1.5rem)] gap-1 overflow-y-auto overscroll-contain p-2 text-xs [overflow-wrap:anywhere]">
                  <ReadingOptions word={word} reading={reading}
                    onPreview={setPreview} />
                </PopoverContent>
              )}
            </Popover>
          )
        })}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2 w-9 rounded-sm bg-linear-to-r from-amber-500/5 to-amber-500/55 rtl:rotate-180" />
          {t("editor.bt.heatKey")}
        </span>
        <span>{t("editor.bt.inspect")}</span>
      </div>
    </div>
  )
}

type OptionsProps = {
  word: FastBtWord
  reading: FastBtReading
  onPreview: (positions: number[] | null) => void
}

function ReadingOptions({ word, reading, onPreview }: OptionsProps) {
  const { t } = useI18n()
  const inputs = reading.words.flatMap(w => w.input.split(" "))
  const phrases = reading.phrases.filter(p =>
    p.positions.some(i => word.positions.includes(i)),
  )
  const events = (positions: number[]) => ({
    onMouseEnter: () => onPreview(positions),
    onMouseLeave: () => onPreview(null),
    onFocus: () => onPreview(positions),
    onBlur: () => onPreview(null),
    onClick: () => onPreview(positions),
  })
  const row = "w-full rounded px-2 py-1.5 text-start hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:outline-ring"

  function option(item: FastBtOption, i: number) {
    const same = item.positions.join() === word.positions.join()
    return (
      <button type="button" key={i} className={row} {...events(item.positions)}>
        {!same && (
          <span className="block text-[11px] text-muted-foreground">
            <bdi>{item.positions.map(p => inputs[p]).join(" ")}</bdi>
          </span>
        )}
        <Support output={item.output} value={item.support} />
      </button>
    )
  }

  return (
    <>
      <PopoverTitle className="px-2 pt-1 text-sm">
        <bdi>{word.input}</bdi>
        <span className="ms-2 text-[11px] text-muted-foreground">
          {t("editor.bt.wordAlternatives")}
        </span>
      </PopoverTitle>
      <p className="px-2 pb-1 text-[11px] leading-snug text-muted-foreground">
        {t("editor.bt.supportNote")}
      </p>
      <div className="rounded bg-muted/65 px-2 py-1.5">
        <Support output={word.selected} value={word.support} current />
      </div>
      {word.alternatives.map(option)}
      {!word.alternatives.length && !phrases.length && (
        <p className="px-2 py-1 text-muted-foreground">{t("editor.bt.noOtherReadings")}</p>
      )}
      {!!phrases.length && (
        <section className="mt-1 border-t pt-2">
          <h6 className="px-2 font-medium">{t("editor.bt.phraseReadings")}</h6>
          {phrases.some(p => p.input.includes("…") || p.output.includes("…")) && (
            <p className="px-2 text-[11px] text-muted-foreground">
              {t("editor.bt.phraseGap")}
            </p>
          )}
          {phrases.map((p, i) => (
            <button key={i} type="button" className={row} {...events(p.positions)}>
              <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <bdi>{p.input}</bdi>
                <ArrowRight aria-hidden className="size-3 shrink-0 rtl:rotate-180" />
              </span>
              <Support output={p.output} value={p.support} />
              <span className="block text-[11px] text-muted-foreground">
                {t("editor.bt.pairedExamples", { paired: p.pairedRows, total: p.inputRows })}
                {" · "}{t(evidenceLabels[p.state])}
              </span>
            </button>
          ))}
        </section>
      )}
    </>
  )
}

function Support({ output, value, current }: {
  output: string; value: number | null; current?: boolean
}) {
  const { t, locale } = useI18n()
  return (
    <span className="flex items-center gap-2">
      <bdi className="min-w-0 font-medium">{output || "—"}</bdi>
      {current && <Check className="size-3 shrink-0" aria-label={t("editor.bt.computedGloss")} />}
      {value === null ? (
        <span className="ms-auto text-muted-foreground">{t("editor.bt.unscored")}</span>
      ) : (
        <span className="ms-auto flex shrink-0 items-center gap-1.5 tabular-nums">
          <span aria-hidden className="h-1 w-10 overflow-hidden rounded-full bg-foreground/10">
            <span className="block h-full rounded-full bg-foreground/55"
              style={{ width: `${value * 100}%` }} />
          </span>
          <span className="min-w-8 text-end">{supportLabel(value, locale)}</span>
        </span>
      )}
    </span>
  )
}
