// AQU-2811: the full-episode export's own settings.
//
// 1. What happens when a take runs past the next line's start — push the next
//    line later (no two voices at once) or keep every line at its own time.
// 2. Listen to the whole stitched episode in the dialog before downloading it,
//    so a problem shows up before the file goes to a mixing team.
//
// The preview is the same export (same takes, trims, levels, layout); it just
// plays the WAV instead of downloading it.

import { Headphones, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { useT } from "@/lib/i18n/I18nProvider"
import { EPISODE_LAYOUTS, type EpisodeLayout } from "@/lib/export/episode-overrun"

export function EpisodeExportOptions({
  layout,
  onLayoutChange,
  previewUrl,
  previewing,
  canPreview,
  onPreview,
}: {
  layout: EpisodeLayout
  onLayoutChange(next: EpisodeLayout): void
  /** Object URL of the last preview build, or null. */
  previewUrl: string | null
  /** A preview (or an export) is being built right now. */
  previewing: boolean
  canPreview: boolean
  onPreview(): void
}) {
  const t = useT()
  const labelId = "export-episode-layout-label"
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="export-episode-options">
      <div className="flex flex-col gap-1">
        <span id={labelId} className="font-medium text-foreground">
          {t("importExport.dialog.episodeLayout")}
        </span>
        <RadioGroup
          aria-labelledby={labelId}
          value={layout}
          onValueChange={(v) => onLayoutChange(v as EpisodeLayout)}
          className="gap-1"
        >
          {EPISODE_LAYOUTS.map((v) => (
            <label key={v} className="flex cursor-pointer items-start gap-2 text-muted-foreground">
              <RadioGroupItem value={v} className="mt-0.5" data-testid={`export-episode-layout-${v}`} />
              <span className="flex flex-col">
                <span className="text-foreground">
                  {v === "no-overlap"
                    ? t("importExport.dialog.episodeLayoutNoOverlap")
                    : t("importExport.dialog.episodeLayoutTimed")}
                </span>
                <span className="leading-relaxed">
                  {v === "no-overlap"
                    ? t("importExport.dialog.episodeLayoutNoOverlapHint")
                    : t("importExport.dialog.episodeLayoutTimedHint")}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="w-full justify-center gap-1.5"
        onClick={onPreview}
        disabled={!canPreview || previewing}
        data-testid="export-episode-preview"
      >
        {previewing ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        {previewUrl ? t("importExport.dialog.episodePreviewAgain") : t("importExport.dialog.episodePreview")}
      </Button>
      {previewUrl && (
        <audio
          controls
          src={previewUrl}
          className="w-full"
          data-testid="export-episode-preview-player"
          aria-label={t("importExport.dialog.episodePreviewPlayer")}
        />
      )}
    </div>
  )
}
