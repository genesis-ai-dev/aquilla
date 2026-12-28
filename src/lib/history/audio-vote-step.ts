// AQU-2733: one place for how an audio vote and its history step fit together,
// so every surface that votes (the row, the timeline, a selection, a batch
// run) records the same thing and Undo sends the same thing back.

import type { AudioVoteData, AudioVoteState } from "./edit-steps"
import type { CellAudioUnvalidateInput, CellAudioValidateInput } from "@/lib/sync/events-emit"

/** A vote's step. `mine` is your vote on the take as the vote starts: when it
 *  was the app's automatic one, the step says so, and Undo puts it back
 *  automatic rather than as an approval you never gave. */
export function audioVoteStepData(cellId: string, audioId: string, voted: boolean, mine: AudioVoteState): AudioVoteData {
  return { cellId, audioId, voted, ...(mine === "auto" ? { before: "auto" as const } : {}) }
}

/** Sends your vote as `to` — what Undo and Redo of a vote step do. "auto"
 *  re-sends it with the automatic mark. */
export async function sendAudioVote(
  to: AudioVoteState,
  input: Omit<CellAudioValidateInput, "auto">,
  emit: {
    validate(input: CellAudioValidateInput): Promise<string>
    unvalidate(input: CellAudioUnvalidateInput): Promise<string>
  },
): Promise<string> {
  if (to === "none") return emit.unvalidate(input)
  return emit.validate(to === "auto" ? { ...input, auto: true } : input)
}
