import { LoadingTemplate } from "@/components/ui/loading-overlay"
import { useT } from "@/lib/i18n/I18nProvider"

/** The main card while the project record loads. AQU-1325: ProjectWorkspace
 *  renders the real AppShell chrome (rail, account switcher, breadcrumb)
 *  around this. */
export function WorkspaceMainSkeleton() {
  const t = useT()
  return <LoadingTemplate label={t("workspace.skeleton.loadingProject")} className="h-full" data-testid="workspace-loading" />
}
