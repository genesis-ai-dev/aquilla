import { formatRelativeUnit } from "@/lib/i18n/format"
import type { TFunction } from "@/lib/i18n/I18nProvider"

/**
 * Relative time for "last active 3 days ago" style labels on the access pages.
 * Whole units only, always counted ("1 day ago", never "yesterday"): the label
 * exists to flag "this person hasn't done anything in weeks."
 *
 * Returns null for null/undefined/invalid input so callers can render
 * "No recent activity" instead of "X ago" when no timestamp exists.
 */
export function formatRelativeTime(
  iso: string | null | undefined,
  locale: string,
  t: TFunction,
  nowMs: number = Date.now(),
): string | null {
  if (!iso) return null
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return null
  const ago = (count: number, unit: Intl.RelativeTimeFormatUnit) => formatRelativeUnit(-count, unit, locale, "always")
  const diffMin = Math.floor(Math.max(0, nowMs - at) / 60_000)
  if (diffMin < 1) return t("nav.outbox.timeJustNow")
  if (diffMin < 60) return ago(diffMin, "minute")
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return ago(diffHour, "hour")
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 30) return ago(diffDay, "day")
  const diffMonth = Math.floor(diffDay / 30)
  if (diffMonth < 12) return ago(diffMonth, "month")
  // 360 to 364 days is twelve 30-day months but not yet a year of 365.
  return ago(Math.max(1, Math.floor(diffDay / 365)), "year")
}

/**
 * Threshold for when a member is considered "stale" — used by the Roster
 * to color the relative-time chip in a way that draws the eye. 30 days is
 * intentionally conservative for translation projects, where someone might
 * legitimately work in bursts.
 */
export const STALE_THRESHOLD_MS = 30 * 24 * 60 * 60 * 1000

export function isStale(iso: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!iso) return false // "no activity yet" isn't the same as "stale"
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return false
  return nowMs - t > STALE_THRESHOLD_MS
}
