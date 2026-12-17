/**
 * The run behind "Batch validate audio…": what the open file's dialog offers,
 * and the one action that signs off what was chosen in it.
 *
 * AQU-490: a SEPARATE action beside the text one, per Sam. Never combined: a
 * reviewer signing off translations has not listened to the recordings, and
 * one button doing both would collect sign-off nobody meant to give.
 */
import { useCallback, useMemo } from "react"
import { toast } from "@/components/ui/toast"
import { commitAudioValidation, type AudioValidationCommitDeps } from "@/lib/audio/audio-validation-commit"
import { audioVoteStepData } from "@/lib/history/audio-vote-step"
import { recordStep, withGroup } from "@/lib/history/history"
import { useT } from "@/lib/i18n/I18nProvider"
import type { ProjectRecord } from "@/lib/parsers/types"
import {
  listBatchAudioTakes,
  offeredBatchAudioCount,
  selectBatchAudio,
  type BatchAudioChoices,
  type BatchAudioLine,
  type BatchAudioTake,
} from "@/lib/review/batch-audio-summary"
import { showBatchSyncTimeoutToast } from "@/lib/review/batch-sync-timeout-toast"
import { holdBatchForSync } from "@/lib/review/hold-batch-for-sync"
import { emitCellAudioValidate } from "@/lib/sync/events-emit"
import type { MemberScope } from "@/lib/sync/member-scopes"

export interface UseBatchAudioValidationArgs {
  project: ProjectRecord | null | undefined
  activeFileId: string | null
  /** The open file's display name, for the history step and a failed read. */
  fileName: string | null
  activeLane: string
  /** The lane takes no writes: archived, read-only, or still loading. */
  laneFrozen: boolean
  username: string
  myScopes: MemberScope[]
  /**
   * The lines that carry the takes, recordings merged in. On a file with an
   * audio-cue sibling these are the heard lines, not the subtitle rows, and
   * they belong to the sibling file.
   */
  lines: readonly BatchAudioLine[]
  /** The same lines with their recordings read from the server again. */
  readLines: () => Promise<readonly BatchAudioLine[]>
  flushNow: () => void
  refreshPending: () => Promise<unknown> | void
  getTokenForFile: AudioValidationCommitDeps["getTokenForFile"]
}

export interface UseBatchAudioValidation {
  /** Every take in the file, each with its standing. */
  takes: readonly BatchAudioTake[]
  /** How many of them the dialog can offer this viewer. */
  offered: number
  run: (choices: BatchAudioChoices) => void
}

const NO_TAKES: readonly BatchAudioTake[] = []

export function useBatchAudioValidation({
  project, activeFileId, fileName, activeLane, laneFrozen, username, myScopes,
  lines, readLines, flushNow, refreshPending, getTokenForFile,
}: UseBatchAudioValidationArgs): UseBatchAudioValidation {
  const t = useT()
  const roleLevel = project?.syncRole?.level ?? null

  const takes = useMemo(
    () => project ? listBatchAudioTakes(lines, { project, username, myScopes, activeLane }) : NO_TAKES,
    [lines, project, username, myScopes, activeLane],
  )
  const offered = useMemo(() => offeredBatchAudioCount(takes, roleLevel), [takes, roleLevel])

  const run = useCallback((choices: BatchAudioChoices) => {
    // AQU-1463: audio validation names the lane it was recorded in.
    if (!project?.id || !activeFileId || laneFrozen) return
    const projectId = project.id
    void (async () => {
      let toastId: string | null = null
      const closeToast = () => { if (toastId) toast.close(toastId) }
      let targets: BatchAudioTake[]
      try {
        // The text batch's wait: a vote taken back a moment ago is still in the
        // outbox, so the take still reads as yours and the run would skip it.
        const outcome = await holdBatchForSync({
          flushNow,
          onWaiting: () => {
            toastId = toast.add({ type: "loading", title: t("editor.batch.waitingForSync"), timeout: 0 })
          },
        })
        if (outcome === "timeout") {
          showBatchSyncTimeoutToast(t("editor.batch.syncTimedOutValidate"), toastId)
          return
        }
        const current = outcome === "synced"
          ? listBatchAudioTakes(await readLines(), { project, username, myScopes, activeLane })
          : takes
        targets = selectBatchAudio(current, choices, roleLevel)
      } catch {
        closeToast()
        toast.add({ type: "error", title: t("editor.batchBooks.loadFailed", { name: fileName ?? "" }) })
        return
      }
      closeToast()
      const total = targets.length
      if (total === 0) {
        // Only after a wait: the dialog cannot confirm an empty choice.
        toast.add({ type: "info", title: t("editor.batchValidate.nothingEligibleTitle") })
        return
      }
      const progressId = toast.add({
        type: "loading",
        title: t("editor.batchValidate.audioProgress", { done: 0, total }),
        timeout: 0,
      })
      try {
        // AQU-1767 phase 2: the whole run is ONE history step.
        await withGroup(
          {
            labelKey: "editor.history.stepValidateAudioMany",
            labelParams: { count: total },
            fileId: activeFileId,
            fileName,
          },
          async () => {
            let done = 0
            for (const target of targets) {
              await emitCellAudioValidate({
                projectId,
                fileId: target.fileId,
                cellId: target.cellId,
                audioId: target.audioId,
                ...(activeLane ? { targetLang: activeLane } : {}),
                author: username,
                surface: "batch", // AQU-1572
              })
              recordStep({
                kind: "vote.audio",
                data: audioVoteStepData(target.cellId, target.audioId, true, target.mine),
                labelKey: "editor.history.stepValidateAudio",
                fileId: activeFileId,
              })
              done += 1
              toast.update(progressId, {
                type: "loading",
                title: t("editor.batchValidate.audioProgress", { done, total }),
              })
            }
          },
          { alwaysGroup: true, owns: { cells: targets.map((target) => target.cellId), kinds: ["vote.audio"] } },
        )
        await refreshPending()
        // EVERY file the run touched, not just the open one: the heard lines
        // live in the sibling. The flush lives in the shared commit so every
        // audio-validation path orders it the same way (AQU-490, 2026-09-22).
        await commitAudioValidation(targets.map((target) => target.fileId), { getTokenForFile })
        toast.update(progressId, {
          type: "success",
          title: t("editor.batchValidate.audioDone", { count: total }),
          timeout: 5000,
        })
      } catch {
        toast.update(progressId, {
          type: "error",
          title: t("editor.batchValidate.failedTitle"),
          timeout: 8000,
        })
      }
    })()
  }, [
    project, activeFileId, laneFrozen, takes, roleLevel, username, myScopes, activeLane,
    readLines, flushNow, refreshPending, getTokenForFile, fileName, t,
  ])

  return { takes, offered, run }
}
