import { useEffect, useState } from "react"
import { Link, useLocation } from "react-router-dom"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useTopBannerDrag } from "@/hooks/useMacTitlebarOverlay"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { formatDateTime } from "@/lib/i18n/format"
import { nextTokenExpiry, updateTokenNotice, type ExpiryNotices } from "@/lib/sync/credentials"

const settings = "/preferences/api-tokens"

export function TokenExpiryBanner({ jwt }: { jwt: string }) {
  const managing = useLocation().pathname === settings
  const [notices, setNotices] = useState<(ExpiryNotices & { deadline?: number }) | null>(null)
  const [revision, setRevision] = useState(0)
  const expiry = notices?.deadline

  // Retire stale advance text even if an offline refresh cannot replace it.
  // Only the server can confirm which expired credentials remain actionable.
  useEffect(() => {
    if (!expiry) return
    const delay = expiry - Date.now()
    if (delay <= 0) return
    const timer = window.setTimeout(() => {
      setNotices(current => current?.deadline === expiry ? { ...current, next: null, deadline: undefined } : current)
      setRevision(value => value + 1)
    }, delay + 100)
    return () => window.clearTimeout(timer)
  }, [expiry])

  useEffect(() => {
    // Recheck after leaving token settings in case the user revoked a token.
    if (managing) {
      setNotices(null)
      return
    }
    let cancelled = false
    let latest = 0
    let retry: number | undefined
    async function refresh(allowRetry = true) {
      window.clearTimeout(retry)
      if (document.hidden) return
      const request = ++latest
      try {
        // Keep confirmed expiries if an advance deadline passed in transit
        // or cannot be parsed. Retry once to avoid looping on clock skew.
        for (let attempt = 0; attempt < 2; attempt++) {
          const started = Date.now()
          const result = await nextTokenExpiry(jwt)
          if (cancelled || request !== latest) return
          if (!result.next) {
            setNotices(result)
            return
          }
          // Keep the real date for display. Use the server countdown for
          // scheduling even when the device clock is hours off. Starting
          // at request time conservatively includes time spent in transit.
          const timestamp = Date.parse(result.next.expiresAt)
          const deadline = result.next.remainingMs === undefined ? timestamp : started + result.next.remainingMs
          if (Number.isFinite(timestamp) && Number.isFinite(deadline) && deadline > Date.now()) {
            setNotices({ ...result, deadline })
            return
          }
          setNotices({ ...result, next: null })
        }
      } catch {
        // Recover a transient failure without waiting for the 15-minute poll.
        if (allowRetry && !cancelled && request === latest) {
          retry = window.setTimeout(() => void refresh(false), 30_000)
        }
      }
    }
    // Returning from another tab can invalidate the previous result. Coalesce
    // the visibility and focus events browsers emit together on tab switches.
    let lastReturn = -Infinity
    function onReturn() {
      if (document.hidden || performance.now() - lastReturn < 500) return
      lastReturn = performance.now()
      void refresh()
    }
    const onOnline = () => void refresh()
    void refresh()
    const timer = window.setInterval(onOnline, 15 * 60_000)
    document.addEventListener("visibilitychange", onReturn)
    window.addEventListener("focus", onReturn)
    window.addEventListener("online", onOnline)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.clearTimeout(retry)
      document.removeEventListener("visibilitychange", onReturn)
      window.removeEventListener("focus", onReturn)
      window.removeEventListener("online", onOnline)
    }
  }, [jwt, managing, revision])

  const { t, locale } = useI18n()
  const drag = useTopBannerDrag()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const items = notices?.expired ?? []
  const first = items[0]
  const next = notices?.next
  if (managing || (!first && !next)) return null
  async function dismiss() {
    const ids = items.map(item => item.id)
    setFailed(false)
    setBusy(true)
    try {
      const failureVersions = Object.fromEntries(
        items.flatMap(item => item.failureVersion ? [[item.id, item.failureVersion]] : []),
      )
      await updateTokenNotice(jwt, {
        ids,
        ...(next ? { upcoming: { id: next.id, days: next.days, others: next.others } } : {}),
        ...(Object.keys(failureVersions).length ? { failureVersions } : {}),
      })
      setNotices(current => current === notices ? null : current)
      setRevision(value => value + 1)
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
        {first && <span>
          {items.length > 1 && t("onboarding.apiTokens.multipleExpired")}{" "}
          {first.retried
            ? t("onboarding.apiTokens.retryFailed", { prefix: first.prefix })
            : items.length === 1 && t("onboarding.apiTokens.justExpired", { prefix: first.prefix })}{" "}
          {items.some(item => !item.oauth) && t("onboarding.apiTokens.replace")}{" "}
          {items.some(item => item.oauth) && t("onboarding.apiTokens.reconnect")}
        </span>}
        {next && <span>
          {next.count
            ? t("onboarding.apiTokens.multipleUpcoming", {
              count: next.count, date: formatDateTime(next.expiresAt, locale),
            })
            : t(next.oauth ? "onboarding.apiTokens.oauthReminder" : "onboarding.apiTokens.personalReminder", {
              prefix: next.prefix, date: formatDateTime(next.expiresAt, locale),
            })}
        </span>}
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
