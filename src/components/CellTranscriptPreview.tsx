// Shows what the recording sounds like for this cell — the transcript is the
// hero, not the controls. Three calm states: a quiet "matches" reassurance, a
// neutral "doesn't match" that says plainly this is the app's automatic
// transcript, and an amber "you edited after recording" nudge. No tool names,
// no word-count chips, no jargon: just the spoken words and one obvious next
// step.
//
// AQU-2733 (Sam, 2026-11-23): the machine never replaces a person's text in
// one click. The transcript is offered as the text only on a line that has
// none yet.

import { forwardRef, useMemo, useState } from "react"
import { AudioLines, AlertTriangle, RefreshCw, CornerDownLeft, Check, Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import type { WordTiming } from "@/lib/codex-editor/types"
import { useT } from "@/lib/i18n/I18nProvider"
import { transcriptVerdict } from "@/lib/audio/transcript-verdict"

export type TranscriptPreviewState = "stale" | "match" | "differs"

interface Props {
  timings: WordTiming[] | undefined
  cellText: string
  cellId: string
  /** True when alignment used cell-text offsets (i.e. heard words match the
   *  cell's word count). When false, the karaoke decoration won't paint and
   *  this preview is the user's only signal that transcription happened. */
  alignedToCellText: boolean
  editable: boolean
  onRetranscribe?: () => void
  /** Commit the transcript as the cell's target text. Receives the plain
   *  transcript string. Offered only while the cell has no text (AQU-2733). */
  onUseAsCellText?: (transcript: string) => void
  /** Persist a corrected transcript (Whisper mistakes) without re-running ASR. */
  onCorrectTranscript?: (transcript: string) => void
  /** A person approved the take (AQU-2733): their verdict beats the
   *  machine's, so a difference is not called out — the card just shows the
   *  automatic transcript. */
  approved?: boolean
  /** A person corrected this transcript by hand (AQU-2733, Sam Nov 27): it is
   *  theirs now, so the card heads it "Corrected transcript" instead of the
   *  app's mismatch or "Automatic transcript". */
  corrected?: boolean
}

function transcriptOf(timings: WordTiming[]): string {
  return timings.map((t) => t.word).join(" ")
}


/**
 * What the preview should say about this recording versus the cell.
 *
 * "Stale" is only when the cell lost the tail of the text these offsets were
 * aligned to (a shortened cell, same words up to the cut). A correction of
 * the transcript rewrites the heard words; if that string is longer than the
 * text already inserted in the cell, the last offset runs past the cell even
 * though nobody shortened it. That is a wording difference — offer to adopt
 * what was heard, don't ask for another transcription.
 */
export function classifyTranscriptPreview(
  timings: WordTiming[],
  cellText: string,
  alignedToCellText: boolean,
): TranscriptPreviewState {
  // The same verdict labels every take in the Recording tab
  // (transcript-verdict.ts), so the two cannot disagree.
  const verdict = transcriptVerdict({ timings, cellText, alignedToCellText })
  return verdict.kind === "stale" ? "stale" : verdict.kind === "match" ? "match" : "differs"
}

export const CellTranscriptPreview = forwardRef<HTMLDivElement, Props>(function CellTranscriptPreview({
  timings, cellText, cellId: _cellId, alignedToCellText, editable, onRetranscribe, onUseAsCellText, onCorrectTranscript, approved = false, corrected = false,
}: Props, ref) {
  const t = useT()
  const transcript = useMemo(() => (timings ? transcriptOf(timings) : ""), [timings])
  const [editing, setEditing] = useState(false)
  const [editValue, setEditValue] = useState("")
  if (!timings || timings.length === 0) return null

  const cellHasText = cellText.trim().length > 0
  // Stale needs a fix (amber). Match is a quiet, hands-off reassurance
  // (emerald). Differs is neutral — the transcript is the point, so let it
  // breathe and offer to adopt it.
  const state = classifyTranscriptPreview(timings, cellText, alignedToCellText)

  const surface = {
    stale: "bg-amber-500/[0.07]",
    match: "bg-emerald-500/[0.06]",
    differs: "bg-muted/60",
  }[state]

  const accent = {
    stale: "bg-amber-500/70",
    match: "bg-emerald-500/55",
    // A person's correction: the gloss box's corrected bar.
    differs: corrected ? "bg-emerald-500/55" : "bg-primary/45",
  }[state]

  const Icon = state === "stale" ? AlertTriangle : state === "match" ? Check : AudioLines
  const iconTone = {
    stale: "text-amber-600 dark:text-amber-400",
    match: "text-emerald-600 dark:text-emerald-400",
    differs: "text-muted-foreground",
  }[state]

  const headline = state === "stale"
    ? t("workspace.transcriptPreview.headingStale")
    : state === "match"
      ? t("workspace.transcriptPreview.headingMatch")
      : corrected
        ? t("workspace.transcriptPreview.headingCorrected")
        : cellHasText && !approved
          ? t("workspace.transcriptPreview.headingDiffers")
          : t("workspace.transcriptPreview.headingNoText")

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={cn(
        "relative mt-2 overflow-hidden rounded-xl py-2.5 pe-3 ps-4 text-xs scroll-mt-16 outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
        surface,
      )}
    >
      {/* Soft tone bar instead of a hard bordered box. */}
      <span aria-hidden className={cn("absolute inset-y-0 start-0 w-[3px] rounded-md", accent)} />

      <div className="flex items-center gap-1.5">
        <Icon className={cn("h-3.5 w-3.5 shrink-0", iconTone)} />
        <span className="text-[11px] font-medium text-foreground">{headline}</span>
        {editable && onCorrectTranscript && !editing && (
          <AppTooltip content={t("editor.transcript.editTooltip")}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="ms-auto rounded-full text-muted-foreground hover:text-foreground"
              aria-label={t("editor.transcript.editAria")}
              onClick={() => {
                setEditValue(transcript)
                setEditing(true)
              }}
            >
              <Pencil />
            </Button>
          </AppTooltip>
        )}
        {editable === false && onCorrectTranscript && (
          <AppTooltip content={t("editor.transcript.contributorRequired")} disabledTriggerClassName="ms-auto">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled
              aria-label={t("editor.transcript.contributorRequired")}
              className="rounded-full text-muted-foreground"
            >
              <Pencil />
            </Button>
          </AppTooltip>
        )}
      </div>

      {editing ? (
        <div className="mt-1.5 flex flex-col gap-1.5">
          <textarea
            autoFocus
            dir="auto"
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false)
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && editValue.trim()) {
                // AQU-2733: unchanged words are no correction; nothing is saved.
                if (editValue.trim() !== transcript) onCorrectTranscript?.(editValue.trim())
                setEditing(false)
              }
            }}
            rows={3}
            className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-[13px] leading-relaxed text-foreground outline-none focus:ring-1 focus:ring-ring"
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button type="button" variant="ghost" size="xs" onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={!editValue.trim()}
              onClick={() => {
                if (!editValue.trim()) return
                if (editValue.trim() !== transcript) onCorrectTranscript?.(editValue.trim())
                setEditing(false)
              }}
            >
              {t("common.save")}
            </Button>
          </div>
        </div>
      ) : (
      <p
        dir="auto"
        className={cn(
          "mt-1.5 break-words leading-relaxed",
          state === "match"
            ? "text-[12px] text-foreground/55"
            : "text-[13px] text-foreground/90",
        )}
      >
        <span aria-hidden className="select-none pe-0.5 text-foreground/25">&ldquo;</span>
        {transcript}
        <span aria-hidden className="select-none ps-0.5 text-foreground/25">&rdquo;</span>
      </p>
      )}

      {editable && state !== "match" && !editing && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {/* Text buttons: their words name them, so no hover (AQU-2260). */}
          {state === "stale" && onRetranscribe && (
            <Button
              size="xs"
              variant="outline"
              onClick={onRetranscribe}
            >
              <RefreshCw /> {t("workspace.transcriptPreview.transcribeAgain")}
            </Button>
          )}
          {state === "differs" && !cellHasText && onUseAsCellText && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => onUseAsCellText(transcript)}
            >
              <CornerDownLeft /> {t("workspace.transcriptPreview.useAsText")}
            </Button>
          )}
          {state === "differs" && onRetranscribe && (
            <Button
              size="xs"
              variant="ghost"
              onClick={onRetranscribe}
              className="text-muted-foreground"
            >
              <RefreshCw /> {t("workspace.transcriptPreview.transcribeAgain")}
            </Button>
          )}
        </div>
      )}
    </div>
  )
})
