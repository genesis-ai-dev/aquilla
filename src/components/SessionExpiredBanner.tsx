/**
 * AQU-293: In-place session-expiry banner.
 *
 * Subscribes to the session-expired signal (src/lib/errors/session-expired-signal.ts).
 * When the active credential is rejected, shows a sticky top banner with a
 * credential-scoped, in-place login dialog. It is suppressed on /login itself.
 *
 * AQU-884: the banner persists across navigation. It used to clear itself on
 * every `location.pathname` change, which meant the boot redirect (`/` →
 * `/orgs/all`) wiped it in the same tick it appeared — a user reloading with an
 * expired session landed on an empty dashboard with no explanation. It now
 * mirrors the rejected credential. Dismissal hides only the banner; the
 * account menu continues to show that login is required.
 */

import { useState, useSyncExternalStore } from "react"
import { useLocation } from "react-router-dom"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  getExpiredSessionJwt,
  onSessionExpired,
} from "@/lib/errors/session-expired-signal"
import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n/I18nProvider"
import { dismissBanner } from "./dismiss-banner"
import { useTopBannerDrag } from "@/hooks/useMacTitlebarOverlay"
import { useAccounts } from "@/hooks/useAccounts"
import { SessionRecoveryButton } from "@/components/auth/SessionRecoveryButton"

/**
 * `inDialog`: the copy a page-covering window shows at its own top, where the
 * app-wide banner is behind the backdrop and cannot be clicked (AQU-2812). It
 * has no dismiss button: the window's own close button sits in that corner.
 */
export function SessionExpiredBanner({ inDialog = false }: { inDialog?: boolean }) {
  const t = useT()
  const titlebarDrag = useTopBannerDrag()
  // The signal module is the store; reading it through useSyncExternalStore
  // means the first render already reflects a 401 that fired during boot,
  // before this component mounted.
  const expiredJwt = useSyncExternalStore(onSessionExpired, getExpiredSessionJwt)
  const { active } = useAccounts()
  const location = useLocation()
  const [dismissedJwt, setDismissedJwt] = useState<string | null>(null)

  const visible = expiredJwt !== null && active?.jwt === expiredJwt && dismissedJwt !== expiredJwt
  if (!visible || location.pathname === "/login") return null

  return (
    <div
      key={expiredJwt}
      role="alert"
      aria-live="assertive"
      {...(inDialog ? {} : titlebarDrag)}
      className={cn(
        "flex shrink-0 items-center justify-between gap-2 bg-orange-50 border-b border-orange-200 px-4 py-2 text-sm text-orange-900 dark:bg-orange-900 dark:border-orange-800 dark:text-orange-100",
        inDialog && "min-h-11 pe-12",
      )}
    >
      <span>
        {t("auth.sessionExpired.message")}{" "}
        <SessionRecoveryButton username={active?.username}
          className="font-medium underline underline-offset-2 hover:text-orange-700 dark:hover:text-orange-300" />{" "}
        {t("auth.sessionExpired.continueSuffix")}
      </span>
      {!inDialog && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={event => dismissBanner(event.currentTarget, () => setDismissedJwt(expiredJwt))}
          aria-label={t("common.dismiss")}
          className="shrink-0 text-orange-700 hover:text-orange-900 dark:text-orange-200 dark:hover:text-orange-100"
        >
          <X />
        </Button>
      )}
    </div>
  )
}
