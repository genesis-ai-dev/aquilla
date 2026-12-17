import type { OrgFileSourceProvider } from "../../../../shared/org-files"
import type { TFunction } from "@/lib/i18n/I18nProvider"

export function orgSourceProviderLabel(
  t: TFunction,
  provider: OrgFileSourceProvider,
): string {
  switch (provider) {
    case "google_drive":
      return t("importExport.landing.gdrive.title")
    case "dropbox":
      return t("org.files.provider.dropbox")
    case "box":
      return t("org.files.provider.box")
    case "local_folder":
      return t("org.files.provider.local_folder")
  }
}
