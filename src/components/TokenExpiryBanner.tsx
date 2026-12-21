import { useEffect, useState } from "react"
import { Link, useLocation } from "react-router-dom"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useTopBannerDrag } from "@/hooks/useMacTitlebarOverlay"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { formatDateTime } from "@/lib/i18n/format"
import { nextTokenExpiry, updateTokenNotice, type ExpiryNotices, type ExpiredToken, type TokenExpiry } from "@/lib/sync/credentials"
import { dismissBanner } from "./dismiss-banner"

const HOUR = 3600_000
const DAY = 24 * HOUR
const milestones = [1, 2, 3, 7, 14]
const settings = "/preferences/api-tokens"

export function TokenExpiryBanner({ jwt }: { jwt: string }) {
  const managing = useLocation().pathname === settings
  const [notices, setNotices] = useState<ExpiryNotices | null>(null)
  const [revision, setRevision] = useState(0)
  const expiry = notices?.next?.expiresAt

  // Refresh at the deadline even if the advance warning was dismissed.
  useEffect(() => {
    if (!expiry) return
    const delay = Date.parse(expiry) - Date.now()
    if (delay <= 0) return
    const timer = window.setTimeout(() => setRevision(value => value + 1), delay + 100)
    return () => window.clearTimeout(timer)
  }, [expiry])

  useEffect(() => {
    // Recheck after leaving token settings in case the user revoked a token.
    if (managing) {
      setNotices(null)
      return
    }
    let cancelled = false
    let lastCheck = 0
    async function refresh() {
      if (document.hidden || Date.now() - lastCheck < 60_000) return
      lastCheck = Date.now()
      try {
        const result = await nextTokenExpiry(jwt)
        if (!cancelled) setNotices(result)
      } catch {
        // Offline work must not depend on this optional notice.
        lastCheck = 0
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 15 * 60_000)
    document.addEventListener("visibilitychange", refresh)
    window.addEventListener("online", refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
      window.removeEventListener("online", refresh)
    }
  }, [jwt, managing, revision])

  if (!notices || managing) return null
  return <>
    {notices.next && <Notice key={notices.next.prefix + notices.next.expiresAt} next={notices.next} />}
    {!!notices.expired?.length && (
      <ExpiredNotice jwt={jwt} items={notices.expired} onDismiss={ids => {
        setNotices(current => current && {
          ...current, expired: current.expired?.filter(item => !ids.includes(item.id)),
        })
      }} />
    )}
  </>
}

function ExpiredNotice({ jwt, items, onDismiss }: {
  jwt: string
  items: ExpiredToken[]
  onDismiss: (ids: string[]) => void
}) {
  const { t } = useI18n()
  const drag = useTopBannerDrag()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const first = items[0]
  async function dismiss() {
    const ids = items.map(item => item.id)
    setBusy(true)
    try {
      await updateTokenNotice(jwt, { ids })
      onDismiss(ids)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div role="status" {...drag}
      className="flex items-center gap-2 border-b border-orange-200 bg-orange-50 px-4 py-2 text-sm text-orange-900 dark:border-orange-800 dark:bg-orange-900 dark:text-orange-100">
      <div className="flex flex-1 flex-wrap items-center gap-2">
        <span>
          {first.retried
            ? t("onboarding.apiTokens.retryFailed", { prefix: first.prefix })
            : items.length > 1 ? t("onboarding.apiTokens.multipleExpired")
              : t("onboarding.apiTokens.justExpired", { prefix: first.prefix })}{" "}
          {items.some(item => !item.oauth) && t("onboarding.apiTokens.replace")}{" "}
          {items.some(item => item.oauth) && t("onboarding.apiTokens.reconnect")}
        </span>
        <Button size="sm" variant="outline" render={<Link to={settings} />}>
          {t("onboarding.apiTokens.manage")}
        </Button>
        {failed && <span role="alert">{t("onboarding.apiTokens.noticeFailed")}</span>}
      </div>
      <Button type="button" variant="ghost" size="icon-xs" disabled={busy}
        aria-label={t("common.dismiss")} onClick={() => void dismiss()}>
        <X />
      </Button>
    </div>
  )
}

function Notice({ next }: { next: TokenExpiry }) {
  const { t, locale } = useI18n()
  const drag = useTopBannerDrag()
  const [now, setNow] = useState(Date.now)
  const [dismissed, setDismissed] = useState<number | null>(null)
  // Advance the notice even offline or when the server returns unchanged data.
  const expiry = Date.parse(next.expiresAt)
  const milestone = milestones.find(day => expiry - now <= day * DAY)
  useEffect(() => {
    if (!milestone || expiry <= now) return
    const threshold = milestones[milestones.indexOf(milestone) - 1] ?? 0
    const delay = expiry - Date.now() - threshold * DAY
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, delay))
    return () => window.clearTimeout(timer)
  }, [expiry, milestone, now])

  if (!milestone || expiry <= now || dismissed === milestone) return null
  const date = formatDateTime(next.expiresAt, locale)

  return (
    <div key={milestone} role="status" {...drag}
      className="flex items-center justify-between gap-2 border-b border-orange-200 bg-orange-50 px-4 py-2 text-sm text-orange-900 dark:border-orange-800 dark:bg-orange-900 dark:text-orange-100">
      <span>
        {t(next.oauth ? "onboarding.apiTokens.oauthReminder" : "onboarding.apiTokens.personalReminder", {
          prefix: next.prefix, date,
        })}{" "}
        <Link to={settings} className="font-medium underline underline-offset-2">{t("onboarding.apiTokens.manage")}</Link>
      </span>
      <Button type="button" variant="ghost" size="icon-xs" className="shrink-0"
        aria-label={t("common.dismiss")} onClick={event => dismissBanner(event.currentTarget, () => setDismissed(milestone))}>
        <X />
      </Button>
    </div>
  )
}
