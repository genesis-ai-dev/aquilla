/**
 * AQU-2320 / AQU-2880: the words the access pickers use about the roles an
 * email invitation may carry.
 *
 * Both pickers — the Give access dialog and the add-person popover — read them
 * from here, and both derive the limit from `INVITE_ROLE_CAP` in
 * `src/lib/access/grant-rules.ts`, the module the auth-worker's grant preview
 * imports. A picker therefore cannot promise a role the server would refuse
 * with `above_invite_cap`, and the two explanations cannot drift apart.
 */
import { roleLabel } from "@/components/access/labels"
import type { RoleReset } from "@/lib/access/give-access"
import { INVITE_ROLE_CAP, SCOPE_ROLES, type GrantScopeType } from "@/lib/access/grant-rules"
import type { TFunction } from "@/lib/i18n/I18nProvider"

/** Why a chosen role no longer fits, once the person or the place changed. */
export function roleResetText(t: TFunction, reset: RoleReset): string {
  const role = roleLabel(t, reset.roleLevel)
  if (reset.reason === "not_offered") {
    // "Organization" is onboarding.apiTokens.orgLabel, as in PlacesLens' PLACE_KIND.
    const place = reset.place === "org" ? t("onboarding.apiTokens.orgLabel") : t(`org.access.scope.${reset.place}`)
    return t("org.access.give.reset.not_offered", { role, place })
  }
  return t(`org.access.give.reset.${reset.reason}`, { role, cap: roleLabel(t, reset.cap) })
}

/** The roles this kind of place takes that an email invitation cannot carry, highest first. */
export function rolesAboveInviteCap(type: GrantScopeType): number[] {
  const cap = INVITE_ROLE_CAP[type]
  if (cap === null) return [...SCOPE_ROLES[type]]
  return SCOPE_ROLES[type].filter((role) => role > cap)
}

/**
 * AQU-2880: one line stating what an invitation carries here and the way past
 * it — the person's role is changed once they accept. `null` where the cap
 * takes nothing away (a language lane stops at Contributor regardless), so the
 * picker says nothing rather than explaining a limit nobody can hit.
 *
 * Pass the `reset` that choosing the invite produced and the line opens with
 * that instead, so the cap is stated once rather than twice over.
 */
export function inviteCapText(t: TFunction, type: GrantScopeType, reset?: RoleReset | null): string | null {
  const cap = INVITE_ROLE_CAP[type]
  const above = rolesAboveInviteCap(type)
  if (cap === null || above.length === 0) return null
  const lead = reset?.reason === "above_invite_cap"
    ? roleResetText(t, reset)
    : t("org.access.give.inviteCap", { cap: roleLabel(t, cap) })
  const route = t("org.access.give.inviteCapAfterAccept", {
    role: above.map((role) => roleLabel(t, role)).join(", "),
  })
  return `${lead} ${route}`
}
