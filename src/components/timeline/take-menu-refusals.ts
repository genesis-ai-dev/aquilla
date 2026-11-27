/**
 * AQU-2585 (Sam, Nov 13, question 47): a take's menu keeps Split here,
 * Re-record, Regenerate voice, Change voice, Rename, Delete take and Approve this take for people who cannot
 * use them, greyed out with the reason, instead of offering a click that does
 * nothing or fails.
 *
 * "Cannot" is the role policy's own answer for the write each item makes
 * (`canPerform`, which the server mirrors), and the reason is the app's role
 * sentence naming that write's floor (`denialMessageForEvent`). Like every role
 * gate here it fails open on an unknown role, so a project with no role ladder
 * is refused nothing.
 */
import { canPerform, ROLE } from "@/lib/sync/role-policy"
import { denialMessageForEvent, type DenialT } from "@/lib/permissions/denial"

/** Why each take-menu item cannot run for this person; absent = it runs. */
export interface TakeMenuRefusals {
  split?: string
  reRecord?: string
  /** Regenerate voice saves a new AI take: an attach, like Re-record. */
  regenerate?: string
  /**
   * Change voice saves the re-voiced take: an attach too, and the server's
   * voice-convert route holds the same Contributor floor.
   */
  changeVoice?: string
  rename?: string
  remove?: string
  /** Approve this take and Remove my approval (both Reviewer in the policy). */
  vote?: string
}

/** The write each item makes. Re-record saves a new take: an attach. */
const TAKE_MENU_WRITES: Record<keyof TakeMenuRefusals, string> = {
  split: "cell.audio.cut",
  reRecord: "cell.audio.attach",
  regenerate: "cell.audio.attach",
  changeVoice: "cell.audio.attach",
  rename: "cell.audio.rename",
  remove: "cell.audio.remove",
  vote: "cell.audio.validate",
}

export function takeMenuRefusals(t: DenialT, roleLevel: number | null | undefined): TakeMenuRefusals {
  const refusals: TakeMenuRefusals = {}
  for (const [item, kind] of Object.entries(TAKE_MENU_WRITES) as [keyof TakeMenuRefusals, string][]) {
    if (!canPerform(kind, roleLevel)) refusals[item] = denialMessageForEvent(t, kind, roleLevel, ROLE.CONTRIBUTOR)
  }
  return refusals
}
