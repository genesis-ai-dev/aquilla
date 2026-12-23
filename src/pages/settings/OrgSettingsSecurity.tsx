import { EgressAccessSection } from "@/components/settings/EgressAccessSection"
import { ExportPermissionsSection } from "@/components/settings/ExportPermissionsSection"
import { AssignmentAuthoritySection } from "@/components/settings/AssignmentAuthoritySection"
import { CommentPermissionsSection } from "@/components/settings/CommentPermissionsSection"
import { RosterProgressSection } from "@/components/settings/RosterProgressSection"
import { TermbaseEditSection } from "@/components/settings/TermbaseEditSection"
import { LanguageEditSection } from "@/components/settings/LanguageEditSection"
import { ImportPermissionsSection } from "@/components/settings/ImportPermissionsSection"
import { SettingsGroup } from "@/components/ui/page"
import { useActiveOrg } from "@/context/OrgContext"
import { useOrgSettings, canEditRosterProgressFloor, canEditCommentFloors } from "@/hooks/useOrgSettings"
import { ORG_SETTINGS_SECTION_DESCRIPTIONS, ORG_SETTINGS_SECTION_TITLES } from "./constants"
import { OrgSettingsDetailPage } from "./OrgSettingsDetailPage"
import { useT } from "@/lib/i18n/I18nProvider"

export function OrgSettingsSecurity() {
  const t = useT()
  const { activeOrg, activeOrgId } = useActiveOrg()
  const orgSettings = useOrgSettings(activeOrgId, activeOrg?.role?.level)
  const canEdit = canEditRosterProgressFloor(activeOrg?.role?.level)

  return (
    <OrgSettingsDetailPage
      title={t(ORG_SETTINGS_SECTION_TITLES.security)}
      page="security"
      description={t(ORG_SETTINGS_SECTION_DESCRIPTIONS.security)}
    >
      <RosterProgressSection orgSettings={orgSettings} canEdit={canEdit} orgId={activeOrgId} />
      <CommentPermissionsSection
        orgSettings={orgSettings}
        canEdit={canEditCommentFloors(activeOrg?.role?.level)}
      />
      <SettingsGroup
        label={t("org.settingsSecurity.groupLabel")}
        description={t("org.settingsSecurity.groupDescription")}
      >
        <ExportPermissionsSection orgSettings={orgSettings} canEdit={canEdit} />
        <EgressAccessSection orgSettings={orgSettings} canEdit={canEdit} />
        <AssignmentAuthoritySection orgSettings={orgSettings} canEdit={canEdit} />
        <TermbaseEditSection orgSettings={orgSettings} canEdit={canEdit} />
        <LanguageEditSection orgSettings={orgSettings} canEdit={canEdit} />
        <ImportPermissionsSection orgSettings={orgSettings} canEdit={canEdit} orgId={activeOrgId} />
      </SettingsGroup>
    </OrgSettingsDetailPage>
  )
}
