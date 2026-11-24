// What a tool (an editor extension on the rev4 API) sees of a take's votes,
// and what its vote may change. A tool is not a person (AQU-2733): it can tell
// the app's automatic vote on a fresh take from a person's approval, and its
// validate never turns the automatic one into an approval — only a person's
// own press does that.

import type { AudioValidationTake } from "@/components/cell/AudioValidationControl"
import { myTakeVote } from "@/lib/audio/audio-validation-permissions"
import type { ToolAudioTake } from "../../../shared/tools/editor-api-rev4"

/** One take as `audio.takes` hands it to a tool. */
export function toolAudioTake(tk: AudioValidationTake): ToolAudioTake {
  return {
    audioId: tk.audioId,
    label: tk.label,
    slot: tk.slot ?? "recording",
    validators: [...tk.validators],
    validatorCount: tk.validatorCount,
    autoValidators: [...(tk.autoValidators ?? [])],
    isGenerated: tk.isGenerated,
    canValidate: tk.canValidate,
    blockedReason: tk.blockedReason ?? null,
    unrecorded: tk.unrecorded === true,
  }
}

/** A tool's `audio.validate` on a take whose only vote by this user is the
 *  automatic one changes nothing: it stays automatic, and the call reports
 *  `false` (unchanged). */
export function toolValidateLeavesAuto(
  take: Pick<AudioValidationTake, "validators" | "autoValidators"> | undefined,
  username: string,
  validated: boolean,
): boolean {
  return validated && myTakeVote(take, username) === "auto"
}
