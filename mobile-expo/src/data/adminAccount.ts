// Who sees the dev-server switch in Preferences (meeting Dec 14: "admin accounts only, also in production builds").
// The rule is the website's own platform-admin check (src/lib/frontier/admin.ts getAdminStatus): GET
// /api/v2/admin/me on the identity server answers 200 with isPlatformAdmin for an admin and 403 for everyone else.
// The answer is a property of the session, so it is asked once per token and kept. The sample (no server) counts as
// an admin so the switch can be tried without a real admin login. UX gate only: the servers check access themselves.

import { request } from './net'

const known = new Map<string, boolean>()

/** True for a platform admin; false for everyone else and when the server can't be asked (no answer, offline). */
export async function isPlatformAdmin(session: { server: string; token: string } | undefined): Promise<boolean> {
  if (!session) return false
  if (session.server === 'sample') return true
  const hit = known.get(session.token)
  if (hit !== undefined) return hit
  try {
    const r = await request<{ isPlatformAdmin?: boolean }>(`${session.server}/api/v2/admin/me`, { token: session.token, retries: 0, timeoutMs: 10_000 })
    const yes = r.data?.isPlatformAdmin === true
    known.set(session.token, yes)
    return yes
  } catch (e) {
    // 403: an ordinary account. Anything else (offline, a slow server) isn't kept, so the next look asks again.
    if ((e as { status?: number }).status === 403) known.set(session.token, false)
    return false
  }
}
