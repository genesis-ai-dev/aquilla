import { useCallback, useEffect, useState } from "react"
import { toast } from "@/components/ui/toast"
import { useScheduledUpdateCheck } from "@/hooks/useScheduledUpdateCheck"
import { useT } from "@/lib/i18n/I18nProvider"
import type { BundleEventName, BundleEventPayloads, StagedBundle } from "@/lib/offline/bundle-update"
import { isTauriRuntime } from "@/lib/offline/is-tauri"

const ROLLED_BACK_TOAST_ID = "desktop-bundle-rolled-back"
/** Web Lock name: one window checks the bundle channel, however many are open. */
export const BUNDLE_UPDATE_LOCK = "aquilla-bundle-update"

export type SubscribeBundleEvent = <Name extends BundleEventName>(
  name: Name,
  onEvent: (payload: BundleEventPayloads[Name]) => void,
) => () => void

export interface HotBundleSource {
  /** `check_bundle_update`: idempotent, null when nothing new is staged. */
  checkBundle: () => Promise<StagedBundle | null>
  subscribe: SubscribeBundleEvent
}

interface Options {
  source: HotBundleSource
  /** From useConnectivity: null until known. */
  online: boolean | null
  /** The shell is too old for the newest bundle; the caller runs its shell update check. Pass a stable callback. */
  onShellOutdated: () => void
  /** Overrides the in-use cadence (update-schedule.ts `ACTIVE_CHECK_MS`). For tests. */
  activeCheckMs?: number
}

/**
 * Tracks the hot web bundle the shell has staged for the next launch. Checks on
 * mount when online, on every offline→online transition (the shell fetches the
 * manifest on the same edges, so this picks up what it staged) and on the desktop
 * update schedule while someone is using the app (update-schedule.ts, AQU-2988),
 * and listens for `bundle://staged` in between. Each
 * check has the shell ask the server again, so a newer release replaces the one
 * on offer and a single restart reaches the latest. The caller gates "Restart to update" on the
 * offline queues exactly as it does the shell update — this hook only reports.
 */
export function useStagedHotBundle({
  source,
  online,
  onShellOutdated,
  activeCheckMs,
}: Options): StagedBundle | null {
  const t = useT()
  const [staged, setStaged] = useState<StagedBundle | null>(null)

  const check = useCallback(
    () =>
      source.checkBundle().then((found) => {
        if (found) setStaged(found)
      }),
    [source],
  )
  useScheduledUpdateCheck({
    check,
    online,
    lockName: BUNDLE_UPDATE_LOCK,
    activeCheckMs,
    // A bundle check still downloads the whole archive when something is newer, so it
    // is not the metadata-only check minute 10 wants; incremental fetch (AQU-2986) is
    // what lets this become true.
    allowFinalCheck: false,
    enabled: isTauriRuntime(),
    onPause: (reason) => console.debug(`[bundle] automatic checks paused: ${reason}`),
  })

  useEffect(() => {
    if (!isTauriRuntime()) return
    const unsubscribeStaged = source.subscribe("bundle://staged", setStaged)
    const unsubscribeOutdated = source.subscribe("bundle://shell-outdated", onShellOutdated)
    const unsubscribeRolledBack = source.subscribe("bundle://rolled-back", () => {
      // Dedupe by id: a stuck marker should warn once, not on every re-emit.
      toast.add({
        id: ROLLED_BACK_TOAST_ID,
        type: "warning",
        timeout: 0,
        title: t("workspace.update.rolledBackToast"),
      })
    })
    return () => {
      unsubscribeStaged()
      unsubscribeOutdated()
      unsubscribeRolledBack()
    }
  }, [source, onShellOutdated, t])

  return staged
}
