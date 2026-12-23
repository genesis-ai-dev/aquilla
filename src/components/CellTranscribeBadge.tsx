// Tiny status pill rendered in the cell gutter while Whisper runs. Shows the
// model-download progress on first use, then a brief "transcribing" spinner,
// then a 5-second "✓ N words" confirmation so the user knows transcription
// completed (the karaoke decoration only shows when audio plays). Errors are
// click-to-expand: full message + actions (retry, dismiss).

import { useEffect, useRef, useState } from "react"
import { CheckCircle2, Sparkles, Download } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { Badge, badgeVariants } from "@/components/ui/badge"
import { NoteOnClick } from "@/components/ui/info-note"
import { cn } from "@/lib/utils"
import {
  clearTranscribeStatus,
  useTranscribeStatus,
  type TranscribeStatus,
} from "@/lib/audio/transcribe-status"
import { categorizeAiError } from "@/lib/audio/ai-error"
import { CellAiStatusPopover, type AiStatusAction } from "./CellAiStatusPopover"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"

interface Props {
  audioId: string | undefined
  hasTimings: boolean
  onJumpToTranscript?: () => void
  /** Optional: invoked when the user clicks "Retry" in the error popover.
   *  Without this, only "Dismiss" is offered. */
  onRetry?: () => void
  /** Opens the transcription model picker. Offered when the hosted model
   *  itself failed, so the user has a way out besides retrying. */
  onChangeModel?: () => void
}

const SUCCESS_FLASH_MS = 5000

// Shared compact sizing so every state reads as one consistent gutter pill.
const PILL = "h-5 gap-1 px-1.5 py-0 text-[10px]"

export function CellTranscribeBadge({ audioId, hasTimings: _hasTimings, onJumpToTranscript, onRetry, onChangeModel }: Props) {
  const t = useT()
  const format = useFormat()
  const status = useTranscribeStatus(audioId)
  const [flashedDone, setFlashedDone] = useState<TranscribeStatus & { kind: "done" } | null>(null)
  const lastSeenKindRef = useRef<TranscribeStatus["kind"]>("idle")
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Flash a "✓ N words" success pill for a few seconds when transcription
  // completes — the timings land durably and the badge would otherwise vanish
  // silently.
  useEffect(() => {
    const wasActive = lastSeenKindRef.current === "loading" || lastSeenKindRef.current === "transcribing"
    if (status.kind === "done" && wasActive) {
      setFlashedDone(status as TranscribeStatus & { kind: "done" })
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
      timeoutRef.current = setTimeout(() => setFlashedDone(null), SUCCESS_FLASH_MS)
    }
    lastSeenKindRef.current = status.kind
  }, [status])

  useEffect(() => () => { if (timeoutRef.current) clearTimeout(timeoutRef.current) }, [])

  if (!audioId) return null

  if (flashedDone) {
    const secs = format.number(flashedDone.durationMs / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    const words = t("terminology.candidates.ngramLength", { count: flashedDone.wordCount })
    const said = t("workspace.transcribeBadge.doneTooltip", { words, secs })
    const pill = (
      <>
        <CheckCircle2 className="h-2.5 w-2.5" />
        <span className="tabular-nums">{t("workspace.transcribeBadge.wordCountShort", { count: flashedDone.wordCount })}</span>
      </>
    )
    const pillClass = cn(badgeVariants({ variant: "secondary" }), PILL, "text-emerald-700 dark:text-emerald-400")
    // AQU-2260: never a hover. With a transcript to show, a click goes there
    // (its name says what it did); without one, a click says what it did.
    if (onJumpToTranscript) {
      return (
        <button type="button" onClick={onJumpToTranscript} aria-label={said} className={pillClass}>
          {pill}
        </button>
      )
    }
    return (
      <NoteOnClick note={said} className={pillClass}>
        {pill}
      </NoteOnClick>
    )
  }

  if (status.kind === "idle" || status.kind === "done") return null

  if (status.kind === "loading") {
    const pct = status.total > 0 ? Math.round((status.loaded / status.total) * 100) : null
    return (
      <NoteOnClick note={pct != null ? t("workspace.transcribeBadge.downloadingModelNote", { percent: pct }) : t("workspace.transcribeBadge.loadingModelNote")}>
        <Badge
          variant="secondary"
          className={cn(PILL, "text-amber-700 dark:text-amber-300")}
        >
          {pct != null ? <Download className="h-2.5 w-2.5" /> : <Spinner className="size-2.5" />}
          {pct != null ? <span className="tabular-nums">{format.percent(pct / 100)}</span> : <span>{t("workspace.transcribeBadge.loadShort")}</span>}
        </Badge>
      </NoteOnClick>
    )
  }

  if (status.kind === "transcribing" && status.waiting === "limit") {
    return (
      <NoteOnClick note={t("workspace.transcribeBadge.waitingForLimitTooltip")}>
        <Badge variant="secondary" className={cn(PILL, "text-amber-700 dark:text-amber-300")}>
          <Spinner className="size-2.5" />
          <span>{t("workspace.transcribeBadge.waitingForLimitPill")}</span>
        </Badge>
      </NoteOnClick>
    )
  }

  if (status.kind === "transcribing" && status.waiting === "model") {
    return (
      <NoteOnClick note={t("workspace.transcribeBadge.waitingForModelTooltip")}>
        <Badge variant="secondary" className={cn(PILL, "text-amber-700 dark:text-amber-300")}>
          <Spinner className="size-2.5" />
          <span>{t("workspace.transcribeBadge.waitingForModelPill")}</span>
        </Badge>
      </NoteOnClick>
    )
  }

  if (status.kind === "transcribing") {
    return (
      // Its words say it all ("Transcribing audio…" only restated them).
      <Badge variant="secondary" className={cn(PILL, "text-primary")}>
        <Sparkles className="h-2.5 w-2.5 animate-pulse" />
        <span>{t("workspace.transcribeBadge.transcribingPill")}</span>
      </Badge>
    )
  }

  if (status.kind === "error") {
    const error = categorizeAiError(status.message)
    const dismiss = () => { if (audioId) clearTranscribeStatus(audioId) }
    const actions: AiStatusAction[] = []
    if (onRetry) {
      actions.push({ label: t("common.retry"), primary: true, onClick: () => { dismiss(); onRetry() } })
    }
    if (onChangeModel && error.category === "transcription-model-unavailable") {
      actions.push({ label: t("workspace.transcribeBadge.changeModel"), onClick: () => { dismiss(); onChangeModel() } })
    }
    return (
      <CellAiStatusPopover
        error={error}
        actions={actions}
        onDismiss={dismiss}
        trigger={
          <button
            type="button"
            className={cn(badgeVariants({ variant: "destructive" }), PILL)}
          >
            {t("workspace.transcribeBadge.failed")}
          </button>
        }
      />
    )
  }

  return null
}
