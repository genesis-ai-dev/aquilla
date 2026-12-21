import { sharedNotices } from "./shared-token-notices"
import { z } from "zod"
import { isReservedEmailDomain } from "../../../db/shared/email-suppressions"
import { isReplyableEmail, sendSharedExpiryEmail, sendTokenExpiryEmail } from "../services/email"
import type { Env } from "../types"

function validRecipient(email: string) {
  return isReplyableEmail(email) && !isReservedEmailDomain(email) && z.string().email().safeParse(email).success
}

interface Reminder {
  id: string
  email: string
  days: number
  token_prefix: string
  expires_at: string
  oauth: boolean
}

// The five-minute cron claims a bounded batch. A one-hour lease keeps overlapping
// runs apart and lets a later tick retry provider failures or interrupted runs.
// Only the current 24-hour window is eligible, never a backlog of missed notices.
export async function sendTokenExpiryReminders(env: Env): Promise<void> {
  if (!env.EMAIL) return
  const { results } = await env.AQUILLA_PG.prepare(`
    WITH due AS (
      SELECT c.id, u.email, d.days
      FROM api_credentials c
      JOIN users u ON u.id::text = c.user_id
      JOIN (VALUES (14), (7), (3), (2), (1)) AS d(days)
        ON ceil(extract(epoch FROM c.expires_at - now()) / 86400) = d.days
      WHERE c.revoked_at IS NULL AND c.expires_at > now()
        AND c.expires_at <= now() + interval '336 hours'
        AND (c.reminder_days IS NULL OR c.reminder_days > d.days)
        AND (c.reminder_retry_at IS NULL OR c.reminder_retry_at <= now())
        AND u.email_verified_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM email_suppressions s WHERE s.email = lower(trim(u.email))
            AND (s.cleared_at IS NULL OR s.last_failed_at > s.cleared_at)
        )
      ORDER BY c.expires_at, c.id LIMIT 20 FOR UPDATE OF c SKIP LOCKED
    )
    UPDATE api_credentials c SET reminder_retry_at = now() + interval '1 hour'
    FROM due WHERE c.id = due.id
    RETURNING c.id, due.email, due.days, c.token_prefix, c.expires_at,
              c.oauth_resource IS NOT NULL AS oauth
  `).all<Reminder>()

  for (const row of results) {
    const email = row.email.trim()
    if (validRecipient(email)) {
      try {
        await sendTokenExpiryEmail(env, email, row.days, row.token_prefix, row.expires_at, row.oauth)
      } catch {
        console.warn("[token-reminders] delivery failed, will retry")
        continue
      }
    }
    await env.AQUILLA_PG.prepare(
      "UPDATE api_credentials SET reminder_days = ?, reminder_retry_at = NULL WHERE id = ?",
    ).bind(row.days, row.id).run()
  }
}

// Separate delivery state from owner reminders. An invalid owner email must
// never prevent a shared integration from reaching its designated recipients.
export async function sendSharedExpiryReminders(env: Env): Promise<void> {
  if (!env.EMAIL) return
  const { results } = await env.AQUILLA_PG.prepare(`
    WITH due AS (
      SELECT n.*, trim(u.email) AS email
      FROM (${sharedNotices}) n JOIN users u ON u.id = n.user_id
      LEFT JOIN token_notice_deliveries d USING (credential_id, project_id, user_id, days)
      WHERE n.days IN (7, 3, 2, 1) AND u.email_verified_at IS NOT NULL
        AND (d.credential_id IS NULL OR d.retry_at <= now())
        AND NOT EXISTS (
          SELECT 1 FROM email_suppressions s WHERE s.email = lower(trim(u.email))
            AND (s.cleared_at IS NULL OR s.last_failed_at > s.cleared_at)
        )
      ORDER BY n.expires_at, n.credential_id, n.project_id, n.user_id LIMIT 20
    ), claimed AS (
      INSERT INTO token_notice_deliveries (credential_id, project_id, user_id, days, retry_at)
      SELECT credential_id, project_id, user_id, days, now() + interval '1 hour' FROM due
      ON CONFLICT (credential_id, project_id, user_id, days) DO UPDATE SET retry_at = excluded.retry_at
        WHERE token_notice_deliveries.retry_at <= now()
      RETURNING *
    )
    SELECT due.* FROM due JOIN claimed USING (credential_id, project_id, user_id, days)
  `).all<{
    credential_id: string; project_id: string; user_id: number; days: number
    project_name: string; email: string; expires_at: string; manager: boolean
  }>()
  for (const row of results) {
    if (validRecipient(row.email)) {
      try {
        await sendSharedExpiryEmail(env, row.email, row.project_name, row.expires_at, row.manager)
      } catch {
        console.warn("[shared-token-reminders] delivery failed, will retry")
        continue
      }
    }
    await env.AQUILLA_PG.prepare(`
      UPDATE token_notice_deliveries SET retry_at = NULL
      WHERE credential_id = ? AND project_id = ? AND user_id = ? AND days = ?
    `).bind(row.credential_id, row.project_id, row.user_id, row.days).run()
  }
}
