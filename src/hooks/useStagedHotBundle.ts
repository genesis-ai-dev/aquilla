import { onDeployment } from "@/lib/release-hints"
import { useScheduledUpdateCheck } from "@/hooks/useScheduledUpdateCheck"
import { useCallback, useEffect, useState } from "react"
import { toast } from "@/components/ui/toast"
import { useT } from "@/lib/i18n/I18nProvider"
import type { BundleEventName, BundleEventPayloads, StagedBundle } from "@/lib/offline/bundle-update"
import { isTauriRuntime } from "@/lib/offline/is-tauri"

const ROLLED_BACK_TOAST_ID = "desktop-bundle-rolled-back"
/** Releases go out hourly; an app left open should offer the newest, not the one from launch. */
export const BUNDLE_RECHECK_MS = 60 * 60_000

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
  recheckMs?: number
  coordinated: boolean
  /**
   * AQU-2982: hold the check while a volume the update writes to is short of
   * space or cannot be sized. Nothing is cancelled or discarded — the shell
   * keeps whatever it has already downloaded and verified — so unpausing lets
   * the next check carry on from there. `bundle://staged` is still listened
   * for: a bundle the shell staged before the disk filled is still good.
   */
  paused?: boolean
}

/**
 * Tracks the hot web bundle the shell has staged for the next launch. Checks on
 * mount when online and every `recheckMs` while online. A reconnect wakes a
 * paused check without resetting a running timer. Between checks we listen
 * for `bundle://staged` so a native download can surface immediately. Each
 * check has the shell ask the server again, so a newer release replaces the one
 * on offer and a single restart reaches the latest. The caller gates "Restart to update" on the
 * offline queues exactly as it does the shell update — this hook only reports.
 */
export function useStagedHotBundle({
  source,
  online,
  onShellOutdated,
  recheckMs = BUNDLE_RECHECK_MS,
  paused = false,
  coordinated,
}: Options): StagedBundle | null {
  const t = useT()
  const [staged, setStaged] = useState<StagedBundle | null>(null)
  const [latest, setLatest] = useState("")
  // Signed release IDs are fixed-width, so lexical order is release order.
  // A delayed check must never replace a newer event or resurrect an old offer.
  const accept = useCallback((next: StagedBundle) => {
    setStaged(old => old && old.version >= next.version ? old : next)
  }, [])

  // A deployment is a hint only. Consult the signed feed through the
  // existing schedule and retry once after the production watch window.
  const [deployment, setDeployment] = useState(0)
  useEffect(() => {
    if (!coordinated || !isTauriRuntime()) return
    let followUp: ReturnType<typeof setTimeout> | undefined
    const request = () => setDeployment(value => value + 1)
    const unsubscribe = onDeployment(() => {
      request()
      clearTimeout(followUp)
      followUp = setTimeout(request, 12 * 60_000)
    })
    return () => { unsubscribe(); clearTimeout(followUp) }
  }, [coordinated])

  useScheduledUpdateCheck({
    restartKey: deployment,
    check: async () => {
      const found = await source.checkBundle()
      if (found) accept(found)
    },
    online,
    lockName: "aquilla-bundle-update",
    activeCheckMs: recheckMs,
    preserveInterval: !coordinated,
    enabled: isTauriRuntime() && !paused,
  })

  useEffect(() => {
    if (!isTauriRuntime()) return
    const unsubscribeStaged = source.subscribe("bundle://staged", accept)
    const unsubscribeSuperseded = source.subscribe("bundle://superseded", ({ version }) => {
      setLatest(old => version > old ? version : old)
    })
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
      unsubscribeSuperseded()
      unsubscribeOutdated()
      unsubscribeRolledBack()
    }
  }, [accept, source, onShellOutdated, t])

  return staged && staged.version >= latest ? staged : null
}
