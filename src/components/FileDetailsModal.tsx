import type { FileReference } from "@/lib/parsers/types"
import { fileOrderedBy } from "@/lib/parsers/types"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { bidiIsolate, formatNumber } from "@/lib/i18n/format"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { DateTooltip } from "@/components/ui/date-tooltip"
import { progressPercent } from "@/lib/progress/progress-percent"

import type { FileStats } from "@/lib/progress/file-summary-progress"
import type { LaneDelivers } from "@/lib/lanes/lane-delivers"
import { LaneDeliversSelect, laneDeliversLabel } from "@/components/LaneDeliversSelect"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"

/** The Dub's two choices (Q84): it starts Audio; a lead can add its text. */
const DUB_DELIVERS: readonly LaneDelivers[] = ["audio", "text_and_audio"]

interface FileDetailsModalProps {
  file: FileReference | null
  open: boolean
  onOpenChange: (open: boolean) => void
  progress?: FileStats
  /**
   * COMEANDSEE slice 2 (board 77 C, Q84): on a Dub, what it delivers. `onChange`
   * only for whoever may switch it (a Project lead); others read it.
   */
  dubDelivers?: { value: LaneDelivers; onChange?: (next: LaneDelivers) => void }
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-end" title={typeof children === "string" ? children : undefined}>
        {children}
      </dd>
    </div>
  )
}

/**
 * "File details" modal opened from a sidebar file row's ⋯ / right-click menu,
 * and from the editor File options menu under This file.
 * Metadata only — rename, move, export, and delete stay on the file menu.
 */
export function FileDetailsModal({
  file, open, onOpenChange, progress, dubDelivers,
}: FileDetailsModalProps) {
  const { t, locale } = useI18n()
  const [deliversInfoOpen, toggleDeliversInfo] = useInfoOpen()
  if (!file) return null

  // AQU-1493: never 100 while a cell is outstanding.
  const translatedPct = progress && progress.total > 0
    ? progressPercent(progress.translated, progress.total) : null
  const validatedPct = progress && progress.total > 0
    ? progressPercent(progress.validated, progress.total) : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="truncate pe-8">{file.name}</DialogTitle>
          {file.originalName && file.originalName !== file.name && (
            <DialogDescription>{t("fileDetails.importedAs", { name: file.originalName })}</DialogDescription>
          )}
        </DialogHeader>
        <DialogBody>
          <dl className="divide-y divide-border/50 text-[13px]">
            <DetailRow label={t("fileDetails.type")}>{file.type.toUpperCase()}</DetailRow>
            {file.corpusMarker && <DetailRow label={t("fileDetails.corpus")}>{file.corpusMarker}</DetailRow>}
            {file.bookCode && <DetailRow label={t("fileDetails.bookCode")}>{file.bookCode}</DetailRow>}
            <DetailRow label={t("fileDetails.segments")}>{String(file.cellCount)}</DetailRow>
            <DetailRow label={t("fileDetails.ordering")}>
              {fileOrderedBy(file) === "time"
                ? t("fileDetails.orderingTimeline")
                : t("fileDetails.orderingSequence")}
            </DetailRow>
            {file.declaredSourceLanguage && (
              <DetailRow label={t("fileDetails.sourceLanguage")}>{file.declaredSourceLanguage}</DetailRow>
            )}
            {file.declaredTargetLanguage && (
              <DetailRow label={t("fileDetails.targetLanguage")}>{file.declaredTargetLanguage}</DetailRow>
            )}
            <DetailRow label={t("fileDetails.imported")}>
              <DateTooltip value={file.createdAt} label={t("fileDetails.imported")} />
            </DetailRow>
            {dubDelivers && (
              <div className="py-1" data-testid="file-details-delivers">
                <div className="flex items-center justify-between gap-4">
                  <dt className="flex shrink-0 items-center gap-1 text-muted-foreground">
                    {t("fileDetails.delivers")}
                    <InfoToggle
                      open={deliversInfoOpen}
                      onToggle={toggleDeliversInfo}
                      label={t("fileDetails.deliversInfoLabel")}
                      controls="file-details-delivers-info"
                      testId="file-details-delivers-info-toggle"
                    />
                  </dt>
                  <dd className="min-w-0 text-end">
                    {dubDelivers.onChange ? (
                      <LaneDeliversSelect
                        value={dubDelivers.value}
                        onValueChange={dubDelivers.onChange}
                        laneLabel={file.name}
                        options={DUB_DELIVERS}
                        testId="file-details-delivers-select"
                      />
                    ) : (
                      laneDeliversLabel(dubDelivers.value, t)
                    )}
                  </dd>
                </div>
                <InfoReveal open={deliversInfoOpen} id="file-details-delivers-info" className="text-[12.5px] leading-snug text-muted-foreground">
                  {t("fileDetails.deliversDubInfo")}
                </InfoReveal>
              </div>
            )}
            {translatedPct !== null && validatedPct !== null && progress && (
              <DetailRow label={t("fileDetails.progress")}>
                {/* Media redesign slice 2: a language that counts its
                    recordings reads the same lines as the status bar. */}
                {progress.delivers === "audio"
                  ? t("fileDetails.audioProgressValue", {
                      recorded: bidiIsolate(formatNumber(progress.translated, locale)),
                      total: bidiIsolate(formatNumber(progress.total, locale)),
                      approved: bidiIsolate(formatNumber(progress.validated, locale)),
                    })
                  : progress.delivers === "text_and_audio"
                    ? t("fileDetails.bothProgressValue", {
                        done: bidiIsolate(formatNumber(progress.validated, locale)),
                        total: bidiIsolate(formatNumber(progress.total, locale)),
                      })
                    : t("fileDetails.progressValue", {
                        translated: bidiIsolate(formatNumber(translatedPct, locale)),
                        validated: bidiIsolate(formatNumber(validatedPct, locale)),
                      })}
              </DetailRow>
            )}
          </dl>
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
