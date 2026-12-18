/**
 * What a file-wide audio validation covers, decided in its dialog.
 *
 * The audio twin of `batch-validate-summary.ts` plus `batch-file-options.ts`.
 * Text asks about a CELL, because a cell holds one translation per lane. Audio
 * asks about a TAKE, because a line can hold one per track and each is signed
 * off on its own.
 *
 * Every take in the file gets exactly one standing. The three offered ones are
 * the dialog's checkboxes; the rest say why a take is not offered. The menu
 * count, the dialog's counts and the run all read the same list, so none of
 * them can promise work another one skips.
 */
import {
  audioEntryFromCell,
  audioValidationTakes,
  myTakeVote,
  type CellLikeAudio,
  type MyTakeVote,
} from "@/lib/audio/audio-validation-permissions"
import type { MessageKey } from "@/lib/i18n/messages/en"
import type { ProjectRecord } from "@/lib/parsers/types"
import { readValidationCountAudio } from "@/lib/progress/read-validation-count"
import { canIncludeUntouchedAiDrafts } from "@/lib/review/batch-file-options"
import { applyChapterScope } from "@/lib/review/batch-scope"
import { isInMemberScope, type MemberScope } from "@/lib/sync/member-scopes"

export type BatchAudioStanding =
  /** Short of the project's count, or approved by nobody but the viewer's own
   *  automatic vote. On by default. */
  | "needsValidation"
  /** Has enough votes, at least one from somebody else. On by default. */
  | "validatedByOthers"
  /** Text to speech. Off by default, whoever has already validated it. */
  | "generatedVoice"
  | "alreadyMine"
  | "ownRecording"
  | "outOfScope"
  /** The project's role floor or named validators shut the viewer out. */
  | "notAllowed"

export interface BatchAudioTake {
  fileId: string
  cellId: string
  audioId: string
  /** The line's canonical ref ("GEN 1:1"). The chapter choice reads it. */
  group: string | null
  /** The viewer's vote as the run starts, for the history step (AQU-2733). */
  mine: MyTakeVote
  standing: BatchAudioStanding
}

export interface BatchAudioChoices {
  includeNeedsValidation: boolean
  includeValidatedByOthers: boolean
  includeGeneratedVoices: boolean
  /** A chapter label ("GEN 1"), or `WHOLE_BOOK`. */
  chapter: string
}

export interface BatchAudioRules {
  project: Pick<
    ProjectRecord,
    | "syncRole"
    | "validationRoleFloorAudio"
    | "validationNamedUsersAudio"
    | "allowSelfValidationAudio"
    | "validationCountAudio"
  >
  username: string
  myScopes: MemberScope[]
  activeLane: string
}

export type BatchAudioLine = CellLikeAudio & { id: string; fileId: string; group?: string | null }

/**
 * A generated voice is the AI-draft analogue, and takes the AI-draft rule
 * (AQU-983): a reviewer, or a project lead and above, may include them by
 * ticking a box. A contributor still signs them off one at a time.
 */
export function canIncludeGeneratedVoices(roleLevel: number | null | undefined): boolean {
  return canIncludeUntouchedAiDrafts(roleLevel)
}

/** Every take the file's lines are measured over, in document order. */
export function listBatchAudioTakes(
  lines: readonly BatchAudioLine[],
  { project, username, myScopes, activeLane }: BatchAudioRules,
): BatchAudioTake[] {
  const policy = { roleLevel: project.syncRole?.level ?? null, username }
  const required = readValidationCountAudio(project)
  const out: BatchAudioTake[] = []
  for (const line of lines) {
    const inScope = isInMemberScope(myScopes, line.fileId, activeLane)
    // The reason comes back as its own tag: this module names no language.
    for (const take of audioValidationTakes(audioEntryFromCell(line), project, policy, (reason) => reason)) {
      const mine = myTakeVote(take, username)
      const standing = ((): BatchAudioStanding => {
        if (mine === "mine") return "alreadyMine"
        if (!take.canValidate) return take.blockedReason === "self" ? "ownRecording" : "notAllowed"
        if (!inScope) return "outOfScope"
        if (take.isGenerated) return "generatedVoice"
        // The viewer's automatic vote counts toward the project's number, as
        // it does on the board, but it is not somebody else's approval.
        const others = take.validatorCount - (mine === "auto" ? 1 : 0)
        return take.validatorCount >= required && others > 0 ? "validatedByOthers" : "needsValidation"
      })()
      out.push({
        fileId: line.fileId,
        cellId: line.id,
        audioId: take.audioId,
        group: line.group ?? null,
        mine,
        standing,
      })
    }
  }
  return out
}

export function countBatchAudio(takes: readonly BatchAudioTake[]): Record<BatchAudioStanding, number> {
  const counts: Record<BatchAudioStanding, number> = {
    needsValidation: 0,
    validatedByOthers: 0,
    generatedVoice: 0,
    alreadyMine: 0,
    ownRecording: 0,
    outOfScope: 0,
    notAllowed: 0,
  }
  for (const take of takes) counts[take.standing]++
  return counts
}

/** The takes these choices sign off, in document order. */
export function selectBatchAudio(
  takes: readonly BatchAudioTake[],
  choices: BatchAudioChoices,
  roleLevel: number | null | undefined,
): BatchAudioTake[] {
  const generated = choices.includeGeneratedVoices && canIncludeGeneratedVoices(roleLevel)
  return applyChapterScope(takes, choices.chapter).filter((take) =>
    (take.standing === "needsValidation" && choices.includeNeedsValidation)
    || (take.standing === "validatedByOthers" && choices.includeValidatedByOthers)
    || (take.standing === "generatedVoice" && generated),
  )
}

/**
 * How many takes the dialog has anything to offer this viewer for. The file
 * menu shows its entry only above zero, so it never opens on a file where
 * every box is empty.
 */
export function offeredBatchAudioCount(
  takes: readonly BatchAudioTake[],
  roleLevel: number | null | undefined,
): number {
  const counts = countBatchAudio(takes)
  return counts.needsValidation
    + counts.validatedByOthers
    + (canIncludeGeneratedVoices(roleLevel) ? counts.generatedVoice : 0)
}

/** The two sign-off checkboxes, worded for how many validations a recording
 *  needs. The audio half of `signatureCheckboxCopy`. */
export function audioSignatureCopy(required: number): {
  label: MessageKey
  help: MessageKey
  signedLabel: MessageKey
  signedHelp: MessageKey
} {
  return required > 1
    ? {
      label: "editor.batchAudio.includeStillShort",
      help: "editor.batchAudio.includeStillShortHelp",
      signedLabel: "editor.batchAudio.includeEnough",
      signedHelp: "editor.batchAudio.includeEnoughHelp",
    }
    : {
      label: "editor.batchAudio.includeUnsigned",
      help: "editor.batchAudio.includeUnsignedHelp",
      signedLabel: "editor.batchAudio.includeSignedByOthers",
      signedHelp: "editor.batchAudio.includeSignedByOthersHelp",
    }
}
