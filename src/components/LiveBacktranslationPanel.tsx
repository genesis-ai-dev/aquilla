import { useEffect, useState } from "react"
import { BacktranslationPanel, type BacktranslationPanelProps } from "./BacktranslationPanel"
import type { FastBtReading, GlossQuery } from "@/lib/completion/fastbt"

type Props = Omit<BacktranslationPanelProps,
  "statisticalGloss" | "glossCorrected" | "glossStale" | "fastBt" |
  "glossLoading" | "glossError"> & { query: GlossQuery }

type Result = {
  query: GlossQuery
  reading?: FastBtReading
  error?: boolean
}

export function LiveBacktranslationPanel({ query, ...props }: Props) {
  const [result, setResult] = useState<Result>()
  useEffect(() => {
    const predict = query.predict
    if (!predict) return
    let current = true
    // Coalesce rapid drafts before copying the corpus or starting a fit.
    const timer = setTimeout(async () => {
      try {
        const reading = await predict()
        if (current) setResult({ query, reading: reading ?? undefined })
      } catch {
        if (current) setResult({ query, error: true })
      }
    }, 150)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [query])

  // Never show the previous draft, even during the render before cleanup.
  const latest = result?.query === query ? result : undefined
  return (
    <BacktranslationPanel
      {...props}
      statisticalGloss={query.corrected ? query.text : latest?.reading?.text ?? query.text}
      glossCorrected={query.corrected}
      glossStale={query.stale}
      glossLoading={Boolean(query.predict && !latest)}
      glossError={latest?.error}
      fastBt={latest?.reading}
    />
  )
}
