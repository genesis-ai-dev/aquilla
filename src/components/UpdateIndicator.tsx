import { useMeteredDownload } from "@/lib/offline/metered-download"
import { requestWebRefresh, type RefreshResult } from "@/lib/chunk-reload"
import { useEffect, useRef, useState } from "react"
import { useLocation } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { isEditorPath, isTypingSomewhere, useUpdateCheck } from "@/hooks/useUpdateCheck"
import { useT } from "@/lib/i18n/I18nProvider"
import { useSafeDesktopTransition } from "@/hooks/useSafeDesktopTransition"
import { useDesktopRefresh } from "@/lib/offline/desktop-refresh"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { cn } from "@/lib/utils"

/**
 * The small "a newer build is deployed" mark next to the version string
 * (2026-10-30 hourly-release decision: no floating button). Click reloads;
 * ignoring it is fine. Renders nothing until the poller sees a new build.
 */
export function UpdateIndicator({ className }: { className?: string }) {
  const t = useT()
  const available = useUpdateCheck()
  const refresh = useDesktopRefresh()
  const desktop = isTauriRuntime()
  const [result, setResult] = useState<RefreshResult | "checking">()
  const metered = useMeteredDownload()
  const download = desktop && !refresh ? metered : null
  if (desktop ? !refresh && !download : !available) return null

  const click = async () => {
    if (download) return download.run()
    if (desktop) return refresh?.run()
    setResult("checking")
    setResult(await requestWebRefresh())
  }
  const reason = result === "offline" ? t("workspace.errorBoundary.offlineTitle")
    : result === "busy" ? t("workspace.update.localCheckTitle") : undefined
  const label = download
    ? download.busy ? t("workspace.updateIndicator.downloading")
      : download.failed ? t("workspace.updateIndicator.retry", { size: download.megabytes })
      : t("workspace.updateIndicator.download", { size: download.megabytes })
    : desktop ? t("workspace.updateIndicator.refresh") : t("workspace.updateBanner.updateAvailable")
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-slot="update-indicator"
            onClick={() => { void click() }}
            disabled={download?.busy || result === "checking"}
            aria-label={reason ?? label}
            className={cn("h-auto min-w-0 gap-1 rounded-md px-1 py-1 font-mono text-[10px] leading-none text-violet-600 hover:text-violet-700 dark:text-violet-300", className)}
          >
            <span className="relative flex h-1.5 w-1.5" aria-hidden>
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-violet-400 opacity-75" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-violet-500" />
            </span>
            {reason ?? (desktop ? label : t("workspace.updateIndicator.short"))}
          </Button>
        }
      />
      <TooltipContent>{reason ? t("common.retry") : desktop ? label : t("workspace.updateIndicator.tooltip")}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Picks a newer build up on the next page change that is not into the
 * editor. Mounted once in App; renders nothing. The reload never fires on
 * its own while the pathname is an editor route, while the caret sits in
 * something the user can type into (AQU-2335 — the agent composer and the
 * left dock outlive a change of the routed pane, so a navigation can land
 * mid-sentence), and never on the first render (a page the user just
 * opened is not a page they just left).
 */
export function UpdateOnNavigate() {
  const available = useUpdateCheck()
  const { pathname, search, hash } = useLocation()
  const refresh = useDesktopRefresh()
  useSafeDesktopTransition(pathname + search + hash, refresh)
  const previous = useRef(pathname)

  useEffect(() => {
    const moved = previous.current !== pathname
    previous.current = pathname
    if (isTauriRuntime() || !moved || !available || isEditorPath(pathname) || isTypingSomewhere()) return
    let current = true
    void requestWebRefresh(() => current)
    return () => { current = false }
  }, [pathname, search, hash, available])

  return null
}
