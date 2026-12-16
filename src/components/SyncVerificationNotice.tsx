import { useEffect } from "react"
import { toast } from "@/components/ui/toast"
import { notifyElevationRequired } from "@/lib/errors/elevation-required-signal"
import { useT } from "@/lib/i18n/I18nProvider"

const NOTICE_ID = "sync-verification"

// A background retry must never open the dialog. Keep the action available
// even on the dashboard, without resurfacing the toast on every retry.
export function SyncVerificationNotice({ projectId }: { projectId: string }) {
  const t = useT()
  useEffect(() => {
    toast.add({
      id: NOTICE_ID,
      type: "warning",
      timeout: 0,
      title: t("nav.outbox.waiting"),
      description: t("nav.outbox.verificationDetail"),
      actionProps: {
        children: t("nav.outbox.verifyToSync"),
        onClick: () => {
          notifyElevationRequired({ kind: "sync-token", projectId })
        },
      },
    })
    return () => { toast.close(NOTICE_ID) }
  }, [projectId, t])
  return null
}
