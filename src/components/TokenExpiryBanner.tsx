import { useEffect, useState } from "react"
import { Link, useLocation } from "react-router-dom"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useTopBannerDrag } from "@/hooks/useMacTitlebarOverlay"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { formatDateTime } from "@/lib/i18n/format"
import { nextTokenExpiry, type TokenExpiry } from "@/lib/sync/credentials"
import { dismissBanner } from "./dismiss-banner"

const HOUR = 3600_000
const DAY = 24 * HOUR
const milestones = [1, 2, 3, 7, 14]
const settings = "/preferences/api-tokens"

export function TokenExpiryBanner({ jwt }: { jwt: string }) {
  const { t, locale } = useI18n()
  const drag = useTopBannerDrag()
  const managing = useLocation().pathname === settings
  const [now, setNow] = useState(Date.now)
  const [next, setNext] = useState<TokenExpiry | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)

  useEffect(() => {
    // Recheck after leaving token settings in case the user revoked a token.
    if (managing) {
      setNext(null)
      return
    }
    let cancelled = false
    let lastCheck = 0
    async function refresh() {
      if (document.hidden || Date.now() - lastCheck < HOUR) return
      lastCheck = Date.now()
      try {
        const result = await nextTokenExpiry(jwt)
        if (!cancelled) {
          setNow(Date.now())
          setNext(result)
        }
      } catch {
        // Offline work must not depend on this optional notice.
        lastCheck = 0
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, HOUR)
    document.addEventListener("visibilitychange", refresh)
    window.addEventListener("online", refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
      window.removeEventListener("online", refresh)
    }
  }, [jwt, managing])

  // Advance the notice even offline or when the server returns unchanged data.
  const expiry = next ? Date.parse(next.expiresAt) : 0
  const milestone = milestones.find(day => expiry - now <= day * DAY)
  useEffect(() => {
    if (!milestone || expiry <= now) return
    const threshold = milestones[milestones.indexOf(milestone) - 1] ?? 0
    const delay = expiry - Date.now() - threshold * DAY
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, delay))
    return () => window.clearTimeout(timer)
  }, [expiry, milestone, now])

  if (!next || managing || !milestone || expiry <= now) return null
  const key = `${next.prefix}:${next.expiresAt}:${milestone}`
  if (dismissed === key) return null

  return (
    <div key={key} role="status" {...drag}
      className="flex items-center justify-between gap-2 border-b border-orange-200 bg-orange-50 px-4 py-2 text-sm text-orange-900 dark:border-orange-800 dark:bg-orange-900 dark:text-orange-100">
      <span>
        {t(next.oauth ? "onboarding.apiTokens.oauthReminder" : "onboarding.apiTokens.personalReminder", {
          prefix: next.prefix, date: formatDateTime(next.expiresAt, locale),
        })}{" "}
        <Link to={settings} className="font-medium underline underline-offset-2">{t("onboarding.apiTokens.manage")}</Link>
      </span>
      <Button type="button" variant="ghost" size="icon-xs" className="shrink-0"
        aria-label={t("common.dismiss")} onClick={event => dismissBanner(event.currentTarget, () => setDismissed(key))}>
        <X />
      </Button>
    </div>
  )
}
