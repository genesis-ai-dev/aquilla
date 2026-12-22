// sync-worker → auth-worker bridge for emailed project invites (AQU-2966).
//
// The invite row, its audit entry and the email template belong to auth-worker
// (auth-worker/src/routes/project-invites-internal.ts). Same shared secret and
// `x-acting-user-id` pattern as knowledge-bridge.ts: the header names the
// credential owner, whose role is resolved live on the far side.

import { errorResponse } from './errors'
import { fetchIdentity, type IdentityTransport } from './identity-bridge'

export interface InviteBridgeEnv extends IdentityTransport {
  AUTH_WORKER_URL?: string
  SYNC_SECRET_KEY?: string
}

export interface SentInvite {
  /** False when the invite exists but no email went out for it just now. */
  emailed: boolean
  expiresAt: string | null
}

/** Create the invite and email it. Returns the error to relay when it did not happen. */
export async function sendProjectInvite(
  env: InviteBridgeEnv,
  input: { projectId: string; userId: string | number; email: string; role: number },
): Promise<SentInvite | Response> {
  if (!env.AUTH_WORKER_URL || !env.SYNC_SECRET_KEY) {
    return errorResponse('job_failed', 'invites by email are not configured in this environment')
  }
  let res: Response
  try {
    res = await fetchIdentity(
      env,
      `${env.AUTH_WORKER_URL}/api/v2/internal/projects/${encodeURIComponent(input.projectId)}/invites`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.SYNC_SECRET_KEY}`,
          'x-acting-user-id': String(input.userId),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: input.email, role: input.role }),
      },
    )
  } catch {
    console.error('[invite-bridge] identity worker unreachable', input.projectId)
    return errorResponse('job_failed', 'the invite could not be sent; try again')
  }
  const body = (await res.json().catch(() => null)) as
    | (Partial<SentInvite> & { error?: { code?: unknown; message?: unknown } })
    | null
  if (res.ok && body) {
    return { emailed: body.emailed === true, expiresAt: body.expiresAt ?? null }
  }
  console.error('[invite-bridge] failed', JSON.stringify({ projectId: input.projectId, status: res.status }))
  const message = typeof body?.error?.message === 'string' ? body.error.message : null
  if (body?.error?.code === 'permission_denied' && res.status === 403) {
    return errorResponse('permission_denied', message ?? 'not allowed to invite people to this project')
  }
  if (body?.error?.code === 'validation_failed') {
    return errorResponse('validation_failed', message ?? 'the invite was refused')
  }
  return errorResponse('job_failed', `the invite could not be sent (identity worker answered ${res.status})`)
}
