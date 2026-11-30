/**
 * AQU-2585: which of a take's menu items a role cannot use, and the sentence
 * each one shows instead — read off the role policy, never a list of its own.
 */
import { describe, it, expect } from "vitest"
import { takeMenuRefusals } from "./take-menu-refusals"
import { ROLE } from "@/lib/sync/role-policy"
import type { DenialT } from "@/lib/permissions/denial"
import { translate } from "@/lib/i18n/translate"

const t: DenialT = (key, vars) => translate(undefined, key, vars)

const contributor = (who: string) => `${who} cannot perform this action — you need at least Contributor access.`
const reviewer = (who: string) => `${who} cannot perform this action — you need at least Reviewer access.`

describe("takeMenuRefusals (AQU-2585)", () => {
  it.each([
    ["a viewer", ROLE.VIEWER, "Viewers", true],
    ["a commenter", ROLE.COMMENTER, "Commenters", true],
    ["a reviewer", ROLE.REVIEWER, "Reviewers", false],
  ] as const)("refuses %s every audio write, with the policy's floor", (_label, level, who, voteRefused) => {
    expect(takeMenuRefusals(t, level)).toEqual({
      split: contributor(who),
      reRecord: contributor(who),
      regenerate: contributor(who),
      changeVoice: contributor(who),
      rename: contributor(who),
      remove: contributor(who),
      ...(voteRefused ? { vote: reviewer(who) } : {}),
    })
  })

  it.each([
    ["a contributor", ROLE.CONTRIBUTOR],
    ["a project lead", ROLE.PROJECT_LEAD],
    ["a maintainer", ROLE.MAINTAINER],
    ["someone on a project with no role ladder", null],
  ] as const)("refuses %s nothing", (_label, level) => {
    expect(takeMenuRefusals(t, level)).toEqual({})
  })
})
