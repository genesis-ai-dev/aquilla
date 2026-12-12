import { LoadingTemplate } from "@/components/ui/loading-overlay"
import { AppShell } from "@/components/AppShell"
import { LoadingCursor } from "@/components/ui/loading-cursor"
import { Page } from "@/components/ui/page"
import { OrgSidebar } from "./OrgSidebar"
import { OrgBreadcrumb } from "./OrgBreadcrumb"

/**
 * The org shell as a loading template: the real sidebar and breadcrumb, and
 * one cursor where the page body will start.
 *
 * The route gate and the pages behind it all wait inside this one shape, so a
 * cold start reads as a single screen filling in. When the gate drew a
 * different skeleton from the page it handed over to, the chrome jumped at
 * each hand-off.
 */
export function OrgShellLoadingTemplate({ label, testId }: { label: string; testId: string }) {
  return (
    <div data-testid="org-overview-loading-template" className="h-full">
      <AppShell
        sidebar={<OrgSidebar loading />}
        header={<OrgBreadcrumb section="Overview" isProjectsLanding />}
        statusBar={null}
        main={
          <LoadingTemplate label={label} data-testid={testId}>
            <Page size="wide">
              <LoadingCursor className="text-xl" />
            </Page>
          </LoadingTemplate>
        }
      />
    </div>
  )
}
