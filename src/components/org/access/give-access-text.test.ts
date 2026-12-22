/**
 * AQU-2880: the invitation-cap wording the access pickers share. The point of
 * the module is that the explanation is derived from INVITE_ROLE_CAP — the same
 * constant the auth-worker's grant preview refuses by — so a picker can never
 * promise a role the server would answer with `above_invite_cap`. These tests
 * pin that derivation at every kind of place, the org row included.
 */
import { describe, expect, it } from "vitest"

import { en } from "@/lib/i18n/messages/en"
import { isPluralMessage, type MessageValue } from "@/lib/i18n/plurals"
import type { TFunction } from "@/lib/i18n/I18nProvider"
import { INVITE_ROLE_CAP, SCOPE_ROLES } from "@/lib/access/grant-rules"
import { inviteCapText, rolesAboveInviteCap } from "./give-access-text"

/**
 * English catalog with {placeholder} substitution — the real shipped strings,
 * no provider. Role names are count-governed, and roleLabel always asks for
 * one, so the `one` form is the whole of what these lines need.
 */
const t = ((key: string, vars?: Record<string, unknown>) => {
  const raw = (en as Record<string, MessageValue | undefined>)[key]
  const text = typeof raw === "string"
    ? raw
    : isPluralMessage(raw)
      ? raw.forms.one ?? raw.forms.other ?? key
      : key
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (vars && name in vars ? String(vars[name]) : whole))
}) as unknown as TFunction

describe("rolesAboveInviteCap", () => {
  it("names the rungs an invitation cannot carry, and nothing an invitation can", () => {
    expect(rolesAboveInviteCap("project")).toEqual([500])
    expect(rolesAboveInviteCap("org")).toEqual([700])
    // A lane stops at Contributor anyway, so its cap takes nothing away.
    expect(rolesAboveInviteCap("lane")).toEqual([])
    // There is no team invitation at all: every rung is out of reach.
    expect(rolesAboveInviteCap("team")).toEqual([...SCOPE_ROLES.team])
  })

  it("stays in step with INVITE_ROLE_CAP rather than restating it", () => {
    for (const type of ["org", "project", "lane"] as const) {
      const cap = INVITE_ROLE_CAP[type]!
      expect(rolesAboveInviteCap(type).every((role) => role > cap)).toBe(true)
      expect(SCOPE_ROLES[type].filter((role) => role <= cap)).not.toHaveLength(0)
    }
  })
})

describe("inviteCapText", () => {
  it("states the project cap and the way past it", () => {
    expect(inviteCapText(t, "project")).toBe(
      "An invitation carries at most Contributor. To give Project Lead, change their role once they've accepted.",
    )
  })

  it("states the organization cap the same way — Owner is never handed over by a link", () => {
    expect(inviteCapText(t, "org")).toBe(
      "An invitation carries at most Maintainer. To give Owner, change their role once they've accepted.",
    )
  })

  it("says nothing where the cap takes nothing away", () => {
    expect(inviteCapText(t, "lane")).toBeNull()
  })

  it("opens with the reset wording instead, so the cap is never stated twice", () => {
    const line = inviteCapText(t, "project", { reason: "above_invite_cap", roleLevel: 500, cap: 400 })
    expect(line).toBe(
      "An invitation carries at most Contributor, so the role was cleared. To give Project Lead, change their role once they've accepted.",
    )
    expect(line?.match(/carries at most/g)).toHaveLength(1)
  })
})
