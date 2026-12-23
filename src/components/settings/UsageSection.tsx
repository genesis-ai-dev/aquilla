// Personal usage section for the Preferences page.
//
// Shows today's audio minutes generated + AI (LLM) request count, plus a
// compact 7-day history bar chart (audio minutes per day). No pricing is shown.
// Renders a skeleton while loading, and a gentle "no data yet" state when the
// endpoint returns zeros. Swallows fetch errors silently (the section just hides
// its content so it never blocks the Preferences page).

import { useEffect, useState } from "react"
import { AppTooltip } from "@/components/ui/tooltip"
import { SettingsGroup, SettingsRow } from "@/components/ui/page"
import { Spinner } from "@/components/ui/spinner"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useI18n, type TFunction } from "@/lib/i18n/I18nProvider"
import { type LocaleFormatters, useFormat } from "@/lib/i18n/format"
import { getMyUsage, type MyUsage } from "@/lib/sync/usage"
import { OrgAiMeter } from "@/components/billing/AiMeter"
import { useActiveOrgOptional } from "@/context/OrgContext"
import { ROLE } from "@/lib/frontier/roles"

/** Inline hook — only used by UsageSection. */
function useUserUsage(jwt: string | null): {
  data: MyUsage | null
  loading: boolean
} {
  const [data, setData] = useState<MyUsage | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!jwt) { setData(null); return }
    let cancelled = false
    setLoading(true)
    getMyUsage(jwt)
      .then((d) => { if (!cancelled) setData(d) })
      .catch(() => { if (!cancelled) setData(null) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [jwt])

  return { data, loading }
}

/** Convert raw audio seconds to a display string like "1 min 23 s" or "45 s". */
function fmtAudioSeconds(t: TFunction, format: LocaleFormatters, seconds: number): string {
  if (seconds < 60) return t("editor.timeline.timingLengthSeconds", { seconds: Math.round(seconds) })
  const mins = Math.floor(seconds / 60)
  const secs = Math.round(seconds % 60)
  return secs > 0
    ? t("editor.timeline.timingLengthMinutes", { minutes: mins, seconds: secs })
    : format.duration(mins, "minute", { unitDisplay: "short" })
}

/**
 * 7-day audio history as a simple bar chart. Each bar is proportional to the
 * max value across the week; zero days render a hairline so the row is never
 * totally invisible.
 */
function MiniBarChart({ history }: { history: MyUsage["history"] }) {
  const { t } = useI18n()
  const fmt = useFormat()
  const maxSeconds = Math.max(...history.map((d) => d.audioSeconds), 1)
  return (
    <div className="mt-3">
      <p className="mb-1.5 text-xs text-muted-foreground">{t("settings.usage.historyLabel")}</p>
      <div className="flex items-end gap-1 h-10" aria-label={t("settings.usage.historyChartAriaLabel")}>
        {history.map((day) => {
          const pct = Math.max((day.audioSeconds / maxSeconds) * 100, day.audioSeconds > 0 ? 8 : 2)
          const label = `${fmt.date(`${day.date}T00:00:00`)}: ${fmtAudioSeconds(t, fmt, day.audioSeconds)}`
          return (
            <AppTooltip key={day.date} content={label}>
              <div
                aria-label={label}
                className="flex-1 rounded-sm bg-primary/40 min-h-[2px] transition-all"
                style={{ height: `${pct}%` }}
              />
            </AppTooltip>
          )
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
        {history.length > 0 && (
          <>
            <span>{history[0]?.date?.slice(5)}</span>
            <span>{history[history.length - 1]?.date?.slice(5)}</span>
          </>
        )}
      </div>
    </div>
  )
}

/**
 * Preferences section: personal usage stats for the signed-in user.
 * Inserted after the Privacy section and before PersonalProviderSection.
 * No pricing. Hides gracefully when signed out or when the endpoint fails.
 */
export function UsageSection() {
  const { t } = useI18n()
  const fmt = useFormat()
  const { session } = useFrontierSession()
  const jwt = session?.jwt ?? null
  const { data, loading } = useUserUsage(jwt)
  const activeOrg = useActiveOrgOptional()?.activeOrg ?? null

  if (!jwt) return null

  const today = data?.today
  const hasHistory = (data?.history?.length ?? 0) > 0
  const hasAnyData =
    (today?.audioSeconds ?? 0) > 0 ||
    (today?.ttsRequests ?? 0) > 0 ||
    (today?.llmRequests ?? 0) > 0 ||
    hasHistory

  return (
    <SettingsGroup label={t("onboarding.timeWindow.thisWeek")}>
      {/* AQU-2068: the workspace's one % meter, the same as on the org overview. */}
      {activeOrg ? (
        <SettingsRow label={activeOrg.name ?? t("billing.meter.sectionTitle")} block>
          <OrgAiMeter jwt={jwt} orgId={activeOrg.id} canManage={activeOrg.role.level >= ROLE.MAINTAINER} />
        </SettingsRow>
      ) : null}
      <SettingsRow label={t("autopilot.inspector.activity.title")} block>
        {loading ? (
          <div className="flex items-center text-muted-foreground">
            <Spinner className="size-3.5" />
          </div>
        ) : !hasAnyData ? (
          <p className="text-xs text-muted-foreground">{t("settings.usage.noData")}</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <div>
                <p className="text-xs text-muted-foreground">{t("settings.usage.audioGeneratedToday")}</p>
                <p className="text-sm font-medium tabular-nums">
                  {fmtAudioSeconds(t, fmt, today?.audioSeconds ?? 0)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t("settings.usage.aiRequestsToday")}</p>
                <p className="text-sm font-medium tabular-nums">
                  {(today?.ttsRequests ?? 0) + (today?.llmRequests ?? 0)}
                </p>
              </div>
            </div>
            {hasHistory && <MiniBarChart history={data!.history} />}
          </>
        )}
      </SettingsRow>
    </SettingsGroup>
  )
}
