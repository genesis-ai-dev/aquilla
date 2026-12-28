import type { MessageKey } from "@/lib/i18n/messages/en"
import { resolveRoleName, roleNameKey, type RoleT } from "@/lib/frontier/roles"

/**
 * Text of a floor select's closed trigger: the short role name. A choice that
 * is not a role ("No one") has no level and shows its own row text. The open
 * list keeps its longer rows (`labelKey`).
 */
export function floorLabel(t: RoleT, option: { level: number | null; labelKey: MessageKey }): string {
  return option.level != null && roleNameKey(option.level)
    ? resolveRoleName(t, option.level)
    : t(option.labelKey)
}

export const ORG_SETTINGS_SECTIONS = [
  "identity",
  "security",
  "project-defaults",
  "billing",
  "providers",
  "monday",
  "airtable",
] as const
export type OrgSettingsSection = (typeof ORG_SETTINGS_SECTIONS)[number]

/** Retired per-floor pages that now live on /settings/security. */
export const ORG_SETTINGS_SECTION_ALIASES: Record<string, OrgSettingsSection> = {
  export: "security",
  roster: "security",
  assignment: "security",
  terminology: "security",
}

export const ORG_SETTINGS_SECTION_TITLES: Record<OrgSettingsSection, MessageKey> = {
  identity: "settings.orgSettingsIndex.navIdentity",
  security: "settings.orgSettingsIndex.navSecurity",
  "project-defaults": "settings.orgSection.projectDefaultsTitle",
  billing: "billing.settings.billing",
  providers: "billing.settings.providers",
  monday: "projectSettings.section.monday",
  airtable: "projectSettings.section.airtable",
}

export const ORG_SETTINGS_SECTION_DESCRIPTIONS: Record<OrgSettingsSection, MessageKey> = {
  identity: "settings.orgSection.identityDescription",
  security: "settings.orgSection.securityDescription",
  "project-defaults": "settings.orgSection.projectDefaultsDescription",
  billing: "settings.orgSection.billingDescription",
  providers: "settings.orgSection.providersDescription",
  monday: "settings.orgSection.mondayDescription",
  airtable: "settings.orgSection.airtableDescription",
}
