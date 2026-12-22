// AQU-2837: a big recording's or film's upload, as the import shows it.
//
//   [██████████░░░░░░░░░░]
//   512.0 MB of 1,536.0 MB · 0.6 MB/s · about 25 minutes left
//
// and when the connection drops, the upload pauses rather than failing:
//
//   Waiting for connection…                                   Cancel
//
// Plain text under the bar, no pills. The speed and time left appear once a
// few seconds have been measured.

import { Button } from "@/components/ui/button"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { formatMB } from "@/lib/format-bytes"
import type { MultipartUploadProgress } from "@/lib/audio/multipart-upload"

type T = ReturnType<typeof useT>

/** "512.0 MB of 1,536.0 MB · 0.6 MB/s · about 25 minutes left". */
export function mediaUploadLine(t: T, p: MultipartUploadProgress, locale: string): string {
  const parts = [t("importExport.upload.mediaSent", { sent: formatMB(p.sentBytes, locale), total: formatMB(p.totalBytes, locale) })]
  if (p.bytesPerSec != null && p.bytesPerSec > 0) parts.push(t("importExport.upload.mediaRate", { rate: formatMB(p.bytesPerSec, locale) }))
  if (p.secondsLeft != null) {
    parts.push(p.secondsLeft < 60
      ? t("importExport.upload.mediaUnderAMinute")
      : t("importExport.upload.mediaMinutesLeft", { count: Math.round(p.secondsLeft / 60) }))
  }
  return parts.join(" · ")
}

export function MediaUploadProgress({ progress, onCancel }: {
  progress: MultipartUploadProgress
  /** Stops the upload (its parts are deleted). */
  onCancel?: () => void
}) {
  const t = useT()
  const { locale } = useI18n()
  const pct = progress.totalBytes > 0 ? Math.min(100, Math.round((progress.sentBytes / progress.totalBytes) * 100)) : 0
  return (
    <div className="mt-3 w-full" data-testid="media-upload-progress">
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1.5 flex items-center justify-center gap-3 text-xs text-muted-foreground">
        {progress.waiting ? (
          <span data-testid="media-upload-waiting" role="status">{t("importExport.upload.waitingForConnection")}</span>
        ) : (
          <span data-testid="media-upload-line">{mediaUploadLine(t, progress, locale)}</span>
        )}
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel} data-testid="media-upload-cancel">
            {t("common.cancel")}
          </Button>
        )}
      </div>
      {progress.resumedBytes > 0 && (
        <p className="mt-1 text-center text-xs text-muted-foreground">{t("importExport.upload.mediaResumed")}</p>
      )}
    </div>
  )
}
