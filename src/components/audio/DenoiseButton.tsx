// Inline "Remove noise" affordance for the cell audio tab. Three states driven
// by the currently-selected recording take:
//   • original take          → "Remove noise" (Bird), runs RNNoise on-device.
//   • processing              → animated "Removing noise…".
//   • denoised take selected  → "Noise removed ✓" + "Revert" (back to original).
//
// Denoising adds a NEW take (the original is preserved); revert just re-selects
// the source take recorded on the cleaned take's `referenceAudioId`.

import { useCallback, useState } from "react"
import { Bird, Check, RotateCcw } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { AppTooltip } from "@/components/ui/tooltip"
import type { FrontierSession } from "@/lib/frontier/types"
import { isDenoisedAudioId } from "@/lib/audio/upload"
import { isDenoiseSupported } from "@/lib/audio/denoise"
import { denoiseSplitTake, denoiseTake, type DenoiseTakeArgs } from "@/lib/audio/denoise-take"
import type { AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"
import { emitCellAudioSelect } from "@/lib/sync/events-emit"
import {
  injectOptimisticAudioAttachment,
  notifyAudioAttachmentsChanged,
} from "@/lib/audio/audio-attachments-bus"
import { useT } from "@/lib/i18n/I18nProvider"
import { recordStep } from "@/lib/history/history"
import { categorizeAiError } from "@/lib/audio/ai-error"
import { toUserFacingError } from "@/lib/errors/user-error"

interface Props {
  projectId: string
  fileId: string
  cellId: string
  /** Stored id of the active recording take. */
  selectedAudioId: string
  /** frontier-audio:// url of the active recording take (denoise source). */
  selectedUrl: string
  /** When the active take is denoised: the source take it was derived from. */
  referenceAudioId: string | null
  /** url of that source take, for an instant optimistic revert. */
  originalUrl: string | null
  originalDurationMs: number | null
  author: string
  session: FrontierSession | null
  editable: boolean
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /**
   * AQU-1767 (Sam, 2026-10-14): the take is SPLIT — its live pieces, in clip
   * order. Cleaning keeps the cuts (`denoiseSplitTake`), and Revert chooses
   * the original take again, every piece of it.
   */
  pieces?: readonly AudioAttachmentOut[]
  /** For a split take's Revert: the original take's first piece as it reads,
   *  painted chosen at once (its whole group follows it). */
  originalTake?: AudioAttachmentOut | null
  /** AQU-2327: the take being cleaned (its track, kept part, places, level). */
  source?: DenoiseTakeArgs["source"]
}

export function DenoiseButton(props: Props) {
  const t = useT()
  const {
    projectId, fileId, cellId, selectedAudioId, selectedUrl,
    referenceAudioId, originalUrl, originalDurationMs, author, session, editable,
    targetLang, pieces, originalTake, source,
  } = props
  const split = pieces && pieces.length > 1 ? pieces : null

  const [processing, setProcessing] = useState(false)
  const [reverting, setReverting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isDenoised = isDenoisedAudioId(selectedAudioId)
  const supported = isDenoiseSupported()
  const canRun = editable && Boolean(session?.jwt) && supported

  const handleDenoise = useCallback(async () => {
    if (!canRun || processing) return
    setError(null)
    setProcessing(true)
    try {
      // Decision 11: an Undo step; the take cleaned is the one that played.
      if (split) {
        await denoiseSplitTake({
          projectId, fileId, cellId, pieces: split, author, session, ...(targetLang ? { targetLang } : {}),
          history: { selectedBefore: split[0].pieceOf ?? split[0].audioId },
        })
      } else {
        await denoiseTake({
          projectId, fileId, cellId,
          sourceAudioId: selectedAudioId,
          sourceUrl: selectedUrl,
          author,
          session,
          ...(targetLang ? { targetLang } : {}),
          ...(source ? { source } : {}),
          history: { selectedBefore: selectedAudioId },
        })
      }
      // Success: the cleaned take is optimistically selected, so this component
      // re-renders into the "Noise removed" state on the next pass.
    } catch (e) {
      // AQU-510: route through AQU-891's categoriser so the reason reads in the
      // active language instead of a raw model/decoder throw.
      setError(categorizeAiError(e instanceof Error ? e.message : String(e)).body)
    } finally {
      setProcessing(false)
    }
    // AQU-2274: `source` too — without it a take dragged since the button
    // drew was cleaned from its old place, and the cleaned take landed there.
  }, [canRun, processing, projectId, fileId, cellId, selectedAudioId, selectedUrl, author, session, targetLang, split, source])

  const handleRevert = useCallback(async () => {
    if (!referenceAudioId || reverting) return
    setError(null)
    setReverting(true)
    // AQU-2492 (review, Nov 9): going back to the original was no Undo step,
    // so ⌘Z after it undid something else. It is a choice of take: Undo plays
    // the cleaned take again while the original still plays. Both are named
    // as their whole takes (a split take by its group), read before the try.
    // Finding 6 (same review): a whole take is chosen on ITS track too — on
    // an added track, choosing on the main one unchose the line's main-track
    // recording and left two takes playing on the added track.
    const slot = split?.[0]?.slot ?? source?.slot ?? "recording"
    const cleaned = split ? (split[0].pieceOf ?? split[0].audioId) : selectedAudioId
    const original = originalTake?.pieceOf ?? referenceAudioId
    try {
      // Optimistically re-select the original by re-injecting its attachment
      // (a recording-slot injection also flips selectedAudioId), so the UI
      // reverts instantly; the emitted select is reconciled by the next read.
      const revertP = emitCellAudioSelect({
        projectId, fileId, cellId,
        audioId: referenceAudioId,
        // A take may sit on an added track: choose on its own slot.
        slot,
        ...(targetLang ? { targetLang } : {}),
        author,
      })
      // The original is painted as it really reads (its window, place, volume
      // and group), never as the bare clip below — which would show the whole
      // recording as one take until the read caught up.
      if (originalTake) {
        injectOptimisticAudioAttachment(fileId, cellId, originalTake, revertP)
      } else if (!split && originalUrl) {
        injectOptimisticAudioAttachment(fileId, cellId, {
          audioId: referenceAudioId,
          url: originalUrl,
          slot,
          mimeType: null,
          // Cleaning kept the voice, so the original is the same voice's.
          voiceId: source?.voiceId ?? null,
          referenceAudioId: null,
          durationMs: originalDurationMs,
          trimStartMs: null,
          trimEndMs: null,
        }, revertP)
      }
      await revertP
      notifyAudioAttachmentsChanged(fileId)
      recordStep({
        kind: "take.select",
        data: { cellId, slot, before: cleaned, after: original },
        labelKey: "editor.history.stepRevertNoise",
        fileId,
      })
    } catch (e) {
      // AQU-510: localized reason, not the raw throw (no `context` noun —
      // it would be interpolated untranslated).
      setError(toUserFacingError(e).message)
    } finally {
      setReverting(false)
    }
  }, [referenceAudioId, reverting, originalUrl, originalDurationMs, projectId, fileId, cellId, author, targetLang, split, originalTake, selectedAudioId, source?.slot, source?.voiceId])

  if (isDenoised) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {/* The badge and the button carry their own words: no hover (AQU-2260). */}
        <Badge
          variant="outline"
          className="border-emerald-500/60 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
        >
          <Check className="h-3 w-3" />
          {t("workspace.denoise.removedBadge")}
        </Badge>
        {referenceAudioId && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void handleRevert()}
            disabled={!editable || reverting || !session?.jwt}
          >
            {reverting ? <Spinner className="size-3" /> : <RotateCcw className="h-3 w-3" />}
            {t("workspace.denoise.revertButton")}
          </Button>
        )}
        {error && <span className="text-[11px] text-destructive">{error}</span>}
      </div>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {/* Its words name it; where this browser cannot run it, why opens on a
          click on it (AQU-2260). */}
      <AppTooltip content={!supported ? t("workspace.denoise.unsupported") : null}>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => void handleDenoise()}
          disabled={!canRun || processing}
        >
          <Bird className={processing ? "h-3 w-3 animate-pulse" : "h-3 w-3"} />
          {t(processing ? "workspace.denoise.removing" : error ? "workspace.denoise.retry" : "workspace.denoise.remove")}
        </Button>
      </AppTooltip>
      {error && <span className="text-[11px] text-destructive">{error}</span>}
    </div>
  )
}
