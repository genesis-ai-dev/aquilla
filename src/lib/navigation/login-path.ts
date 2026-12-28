import type { NavigateFunction } from "react-router-dom"

const APP_FALLBACK = "/app"

/**
 * Same-origin path prefixes served by sibling Cloudflare Workers on aquilla.app
 * (e.g. aquilla-courses) rather than React Router inside aquilla-web.
 * Post-auth redirects to these paths must use a full-page browser navigation
 * so Cloudflare routes the request to the owning Worker instead of trapping
 * the user inside the SPA router.
 */
const EXTERNAL_WORKER_PREFIX = /^\/courses(?:\/|$)/

export function isExternalWorkerPath(path: string): boolean {
  try {
    const parsed = new URL(path, "https://aquilla.invalid")
    return EXTERNAL_WORKER_PREFIX.test(parsed.pathname)
  } catch {
    return false
  }
}

export function navigateAfterAuth(
  navigate: NavigateFunction,
  destination: string,
  hardNavigate: (url: string) => void = (url) => window.location.replace(url),
): void {
  const safe = safeLoginNext(destination)
  if (isExternalWorkerPath(safe)) {
    hardNavigate(safe)
    return
  }
  navigate(safe, { replace: true })
}

/** Accept only same-origin destinations and never recurse into login. */
export function safeLoginNext(raw: string | null | undefined, fallback = APP_FALLBACK): string {
  if (!raw || raw === "/" || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) {
    return fallback
  }

  try {
    const base = "https://aquilla.invalid"
    const parsed = new URL(raw, base)
    if (parsed.origin !== base || /^\/(?:login|signup|onboarding)(?:\/|$)/.test(parsed.pathname)) {
      return fallback
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return fallback
  }
}

export function loginPath({
  next,
  reauth = false,
  add = false,
}: {
  next?: string | null
  reauth?: boolean
  add?: boolean
} = {}): string {
  const params = new URLSearchParams()
  if (next) params.set("next", safeLoginNext(next))
  if (reauth) params.set("reauth", "1")
  if (add) params.set("add", "1")
  const query = params.toString()
  return query ? `/login?${query}` : "/login"
}
