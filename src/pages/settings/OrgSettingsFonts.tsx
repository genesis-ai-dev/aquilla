/**
 * The organization's font library as a Settings section. The fonts are what
 * the paged InDesign preview sets text in
 * (docs/decisions/0024-idml-pages-are-composed-in-the-browser.md).
 */
import { useMemo } from "react"
import { OrgFontsSection } from "@/components/org/fonts/OrgFontsSection"
import { useActiveOrg } from "@/context/OrgContext"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useOrgFonts } from "@/hooks/useOrgFonts"
import { useT } from "@/lib/i18n/I18nProvider"
import { readNeededFaces } from "@/lib/org-fonts/needed-faces"
import { OrgSettingsDetailPage } from "./OrgSettingsDetailPage"

export function OrgSettingsFonts() {
  const t = useT()
  const { activeOrgId } = useActiveOrg()
  const { session } = useFrontierSession()
  const jwt = session?.jwt ?? null
  const state = useOrgFonts(activeOrgId, jwt)
  const needed = useMemo(() => (activeOrgId != null ? readNeededFaces(activeOrgId) : null), [activeOrgId])

  return (
    <OrgSettingsDetailPage
      title={t("documentPreview.fonts.title")}
      page="fonts"
      description={t("documentPreview.fonts.description")}
    >
      {activeOrgId != null && jwt ? (
        <OrgFontsSection state={state} orgId={activeOrgId} jwt={jwt} needed={needed} />
      ) : null}
    </OrgSettingsDetailPage>
  )
}
