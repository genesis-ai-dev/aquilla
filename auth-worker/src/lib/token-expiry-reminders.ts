import { z } from "zod"
import { isReservedEmailDomain } from "../../../db/shared/email-suppressions"
import { isReplyableEmail, sendTokenExpiryEmail, type TokenReminder } from "../services/email"
import type { Env } from "../types"

// Group BEFORE limiting work so even an owner with many credentials gets
// a single digest. Claim the owner, not individual tokens. Remember each
// delivered milestone so the same 24-hour window cannot repeat at midnight.
export async function sendTokenExpiryReminders(env: Env): Promise<void> {
  // Dev can contain a copy of production users and has a live mail binding.
  if (env.ENVIRONMENT !== "production" || env.WRANGLER_LOCAL === "1" || !env.EMAIL) return
  const { results } = await env.AQUILLA_PG.prepare(`
    WITH due AS (
      SELECT c.id, u.id AS owner_id, trim(u.email) AS email, d.days,
             c.token_prefix, c.expires_at, c.oauth_resource IS NOT NULL AS oauth
      FROM api_credentials c
      JOIN users u ON u.id::text = c.user_id
      JOIN (VALUES (7), (1), (0)) AS d(days)
        ON ceil(extract(epoch FROM c.expires_at - now()) / 86400) = d.days
      LEFT JOIN token_reminder_state s ON s.user_id = u.id
      WHERE c.revoked_at IS NULL AND c.expires_at > now() - interval '24 hours'
        AND c.expires_at <= now() + interval '168 hours'
        AND (d.days = 0 OR c.acknowledged_at IS NULL)
        AND (c.reminder_days IS NULL OR c.reminder_days > d.days)
        AND s.sent_on IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date
        AND (s.retry_at IS NULL OR s.retry_at <= now())
        AND u.email_verified_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM email_suppressions b WHERE b.email = lower(trim(u.email))
            AND (b.cleared_at IS NULL OR b.last_failed_at > b.cleared_at)
        )
    ), batches AS (
      SELECT owner_id, email,
        jsonb_agg(jsonb_build_object('id', id, 'days', days, 'prefix', token_prefix,
          'expiresAt', expires_at, 'oauth', oauth) ORDER BY expires_at, id) AS items
      FROM due GROUP BY owner_id, email ORDER BY min(expires_at), owner_id LIMIT 20
    ), claimed AS (
      INSERT INTO token_reminder_state (user_id, retry_at)
      SELECT owner_id, now() + interval '1 hour' FROM batches ORDER BY owner_id
      ON CONFLICT (user_id) DO UPDATE SET retry_at = excluded.retry_at
      WHERE token_reminder_state.sent_on IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date
        AND (token_reminder_state.retry_at IS NULL OR token_reminder_state.retry_at <= now())
      RETURNING user_id
    )
    SELECT batches.* FROM batches JOIN claimed ON claimed.user_id = batches.owner_id
  `).all<{ owner_id: number; email: string; items: TokenReminder[] }>()

  for (const { owner_id, email, items } of results) {
    // Leave the lease in place for an invalid address. A corrected address
    // can still receive this milestone without recording a phantom delivery.
    if (!isReplyableEmail(email) || isReservedEmailDomain(email) || !z.string().email().safeParse(email).success) continue
    try {
      await sendTokenExpiryEmail(env, email, items)
    } catch {
      console.warn("[token-reminders] delivery failed, will retry")
      continue
    }
    await env.AQUILLA_PG.prepare(`
      WITH completed AS (
        UPDATE token_reminder_state SET sent_on = (now() AT TIME ZONE 'UTC')::date, retry_at = NULL
        WHERE user_id = ? RETURNING user_id
      )
      UPDATE api_credentials c SET reminder_days = item.days
      FROM completed, jsonb_to_recordset(?::jsonb) AS item(id uuid, days smallint)
      WHERE c.user_id = completed.user_id::text AND c.id = item.id
    `).bind(owner_id, JSON.stringify(items.map(({ id, days }) => ({ id, days })))).run()
  }
}
