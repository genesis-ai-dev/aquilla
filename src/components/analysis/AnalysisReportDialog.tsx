// AQU-1392: the volume-analysis report surface.
//
// The dialog owns the run, not the caller, for one reason: the run is long
// (a whole-Bible project walks every file over the network) and its lifetime
// is exactly the dialog's. Closing the dialog aborts it; nothing outside here
// has to remember that.
//
// Reads follow AD-3's thin-client rule — plain `useState` plus a race-guarded
// `useEffect` keyed on an AbortController, no React Query.

import { useCallback, useEffect, useRef, useState } from "react"
import { Download, LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { analysisCsvFilename, analysisReportToCsv, bandLabel } from "@/lib/analysis/analysis-csv"
import { bidiIsolate } from "@/lib/i18n/format"
import type { AnalysisReport } from "@/lib/analysis/report"
import { runAnalysis, type AnalyzableFile, type RunAnalysisProgress } from "@/lib/analysis/run-analysis"
import { useT, type TFunction } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"

export interface AnalysisReportDialogProps {
  open: boolean
  onClose: () => void
  scope: "file" | "project"
  /** File name or project name — what the report is of. */
  label: string
  files: readonly AnalyzableFile[]
  loadSources: (file: AnalyzableFile) => Promise<readonly string[]>
  /** Seam for tests; defaults to an anchor-click download. */
  onDownload?: (csv: string, filename: string) => void
}

function downloadCsv(csv: string, filename: string): void {
  // A BOM so Excel opens a UTF-8 CSV with CJK/Burmese file names intact.
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** The band's name on screen. The CSV keeps the English names (`bandLabel`). */
function bandDisplayLabel(band: string, t: TFunction): string {
  switch (band) {
    case "new": return t("workspace.analysis.band.new")
    case "repetition": return t("workspace.analysis.band.repetition")
    case "internal_75_99": return t("workspace.analysis.band.internalFuzzy", { range: bidiIsolate("75–99%") })
    case "tm_75_99": return t("workspace.analysis.band.tmFuzzy", { range: bidiIsolate("75–99%") })
    case "tm_100": return t("workspace.analysis.band.tmExact", { percent: bidiIsolate("100%") })
    case "ice": return t("workspace.analysis.band.inContext", { percent: bidiIsolate("101%") })
    case "mt": return t("workspace.analysis.band.mt")
    default: return bandLabel(band)
  }
}

export function AnalysisReportDialog({
  open,
  onClose,
  scope,
  label,
  files,
  loadSources,
  onDownload = downloadCsv,
}: AnalysisReportDialogProps) {
  const t = useT()
  const format = useFormat()
  const [report, setReport] = useState<AnalysisReport | null>(null)
  const [progress, setProgress] = useState<RunAnalysisProgress | null>(null)
  const [skipped, setSkipped] = useState<{ fileId: string; name: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  // `loadSources` is typically an inline closure, so keeping it in a ref stops
  // a parent re-render from restarting a run that is already half done.
  const loadRef = useRef(loadSources)
  loadRef.current = loadSources

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setReport(null)
    setSkipped([])
    setError(null)
    setProgress(null)
    setRunning(true)

    void runAnalysis({
      files,
      loadSources: (f) => loadRef.current(f),
      scope,
      label,
      signal: controller.signal,
      onProgress: (p) => {
        if (!controller.signal.aborted) setProgress(p)
      },
    })
      .then((result) => {
        if (controller.signal.aborted) return
        setReport(result.report)
        setSkipped(result.skipped.map(({ fileId, name }) => ({ fileId, name })))
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setRunning(false)
      })

    return () => controller.abort()
  }, [open, files, scope, label])

  const handleDownload = useCallback(() => {
    if (!report) return
    onDownload(analysisReportToCsv(report), analysisCsvFilename(report.label))
  }, [report, onDownload])

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-2xl" data-testid="analysis-report-dialog">
        <DialogHeader>
          <DialogTitle>{t("workspace.analysis.title", { label })}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {running && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
              {progress
                ? t("workspace.analysis.progress", {
                    done: String(progress.done),
                    total: String(progress.total),
                  })
                : t("workspace.analysis.starting")}
            </p>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}

          {report && (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("workspace.analysis.col.band")}</TableHead>
                    <TableHead className="text-right">{t("workspace.analysis.col.segments")}</TableHead>
                    <TableHead className="text-right">{t("workspace.analysis.col.words")}</TableHead>
                    <TableHead className="text-right">{t("workspace.analysis.col.pct")}</TableHead>
                    <TableHead className="text-right">{t("workspace.analysis.col.rate")}</TableHead>
                    <TableHead className="text-right">{t("workspace.analysis.col.weighted")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.bands.map((b) => (
                    <TableRow key={b.band} data-testid={`analysis-band-${b.band}`} className={b.unpopulated ? "text-muted-foreground" : undefined}>
                      <TableCell>{bandDisplayLabel(b.band, t)}</TableCell>
                      <TableCell className="text-right tabular-nums">{format.number(b.segments)}</TableCell>
                      <TableCell className="text-right tabular-nums">{format.number(b.words)}</TableCell>
                      <TableCell className="text-right tabular-nums">{format.percent(b.pctOfWords / 100, { maximumFractionDigits: 1 })}</TableCell>
                      <TableCell className="text-right tabular-nums">{format.percent(b.rate)}</TableCell>
                      <TableCell className="text-right tabular-nums">{format.number(b.payableWords)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                <dt className="text-muted-foreground">{t("workspace.analysis.totalSegments")}</dt>
                <dd className="tabular-nums" data-testid="analysis-total-segments">{format.number(report.totalSegments)}</dd>
                <dt className="text-muted-foreground">{t("workspace.analysis.totalWords")}</dt>
                <dd className="tabular-nums" data-testid="analysis-total-words">{format.number(report.totalWords)}</dd>
                <dt className="text-muted-foreground">{t("workspace.analysis.weightedWords")}</dt>
                <dd className="font-medium tabular-nums" data-testid="analysis-weighted-words">{format.number(report.payableWords)}</dd>
                <dt className="text-muted-foreground">{t("workspace.analysis.saving")}</dt>
                <dd className="tabular-nums" data-testid="analysis-saving">{format.percent(report.discountPct / 100, { maximumFractionDigits: 1 })}</dd>
              </dl>

              <p className="mt-4 text-xs text-muted-foreground">{t("workspace.analysis.unpopulatedNote")}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("workspace.analysis.ratesNote")}</p>

              {skipped.length > 0 && (
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-400" data-testid="analysis-skipped">
                  {t("workspace.analysis.skipped", { names: skipped.map((s) => s.name).join(", ") })}
                </p>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.close")}
          </Button>
          <Button onClick={handleDownload} disabled={!report}>
            <Download className="size-4" aria-hidden />
            {t("workspace.analysis.exportCsv")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
