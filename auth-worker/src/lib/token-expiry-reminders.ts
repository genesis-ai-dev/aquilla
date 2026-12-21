import { z } from "zod"
import { isReservedEmailDomain } from "../../../db/shared/email-suppressions"
import { isReplyableEmail, sendTokenExpiryEmail } from "../services/email"
import type { Env } from "../types"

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
      JOIN (VALUES (14), (7), (3), (2), (1), (0)) AS d(days)
        ON ceil(extract(epoch FROM c.expires_at - now()) / 86400) = d.days
      WHERE c.revoked_at IS NULL AND c.expires_at > now() - interval '24 hours'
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
    if (isReplyableEmail(email) && !isReservedEmailDomain(email) && z.string().email().safeParse(email).success) {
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
