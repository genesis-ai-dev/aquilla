import { z } from "zod"
import { isReservedEmailDomain } from "../../../db/shared/email-suppressions"
import type { AquillaDb } from "../../../db/shim/postgres"
import { isReplyableEmail, sendTokenExpiryEmail, type EmailEnv, type TokenReminder } from "../services/email"

export interface TokenExpiryReminderEnv extends EmailEnv {
  AQUILLA_PG: AquillaDb
  ENVIRONMENT?: string
  WRANGLER_LOCAL?: string
}

// Reuse the eligibility rules when claiming owners and again immediately
// before each send. Earlier sends may take time while accounts change.
const eligible = `
  SELECT c.id, u.id AS owner_id, trim(u.email) AS email, d.days,
         c.expires_at - (d.days - 1) * interval '24 hours' AS window_end,
         c.token_prefix, c.expires_at, c.oauth_resource IS NOT NULL AS oauth
  FROM api_credentials c
  JOIN users u ON u.id::text = c.user_id
  JOIN (VALUES (7), (1), (0)) AS d(days)
    ON ceil(extract(epoch FROM c.expires_at - now()) / 86400) = d.days
  WHERE c.revoked_at IS NULL AND c.expires_at > now() - interval '24 hours'
    AND c.expires_at <= now() + interval '168 hours'
    AND (d.days = 0 OR c.acknowledged_at IS NULL)
    AND (c.reminder_days IS NULL OR c.reminder_days > d.days)
    AND u.email_verified_at IS NOT NULL
    -- Do not let obvious placeholders take delivery slots. The full address
    -- validation and suppression checks still run immediately before send.
    AND trim(u.email) ~ '^[^@[:space:]]+@[^@[:space:]]+[.][a-zA-Z]{2,}$'
    AND trim(u.email) !~* '^(noemail|no-email|noreply|no-reply)@'
    AND trim(u.email) !~* '(@|[.])(example[.](com|org|net)|test|example|invalid|local|localhost)$'
    AND NOT EXISTS (
      SELECT 1 FROM email_suppressions b WHERE b.email = lower(trim(u.email))
        AND (b.cleared_at IS NULL OR b.last_failed_at > b.cleared_at)
    )
`

// Group BEFORE limiting work so even an owner with many credentials gets
// a single digest. Claim the owner, not individual tokens. Remember each
// delivered milestone so the same 24-hour window cannot repeat at midnight.
export async function sendTokenExpiryReminders(env: TokenExpiryReminderEnv): Promise<void> {
  // Dev can contain a copy of production users and has a live mail binding.
  if (env.ENVIRONMENT !== "production" || env.WRANGLER_LOCAL === "1" || !env.EMAIL) return
  const { results } = await env.AQUILLA_PG.prepare(`
    WITH due AS (${eligible}), owners AS (
      -- A warning about to lapse takes priority over an expiry notice
      -- that still has most of its delivery window left.
      SELECT owner_id, min(window_end) AS deadline, s.retry_at,
        CASE WHEN min(window_end) <= now() + interval '5 minutes' THEN 0
             WHEN min(window_end) <= now() + interval '65 minutes' THEN 1
             ELSE 2 END AS priority
      FROM due
      LEFT JOIN token_reminder_state s ON s.user_id = due.owner_id
      WHERE s.sent_on IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date
        AND (s.retry_at IS NULL OR s.retry_at <= now())
      GROUP BY owner_id, s.retry_at
    ), ranked AS (
      -- Within each urgency tier, share capacity between first attempts
      -- and retries. Rotate retries by due time so a persistent failure
      -- cannot keep jumping ahead of owners still waiting for a retry.
      SELECT owner_id, deadline, priority,
        row_number() OVER (
          PARTITION BY priority, retry_at IS NULL
          ORDER BY retry_at, deadline, owner_id
        ) AS position_in_queue
      FROM owners
    ), batches AS (
      SELECT owner_id, deadline FROM ranked
      ORDER BY priority, position_in_queue, deadline, owner_id LIMIT 20
    ), claimed AS (
      INSERT INTO token_reminder_state (user_id, retry_at)
      SELECT owner_id, now() + CASE WHEN deadline <= now() + interval '65 minutes'
        THEN interval '4 minutes' ELSE interval '1 hour' END
      FROM batches ORDER BY owner_id
      ON CONFLICT (user_id) DO UPDATE SET retry_at = excluded.retry_at
      WHERE token_reminder_state.sent_on IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date
        AND (token_reminder_state.retry_at IS NULL OR token_reminder_state.retry_at <= now())
      RETURNING user_id, retry_at::text AS claim
    )
    -- Acquire rows in stable owner order, then deliver in deadline order.
    SELECT user_id, claim FROM claimed JOIN batches ON owner_id = user_id
    ORDER BY deadline, user_id
  `).all<{ user_id: number; claim: string }>()

  for (const { user_id, claim } of results) {
    try {
      await deliverOwnerReminders(env, user_id, claim)
    } catch {
      // Preserve the lease on an uncertain send. The other owners have
      // already been claimed and must still get their turn this run.
      console.error("[token-reminders] owner processing failed, continuing batch")
    }
  }
}

async function deliverOwnerReminders(env: TokenExpiryReminderEnv, ownerId: number, claim: string): Promise<void> {
  // Keep the exact database timestamp as text to preserve microseconds. A
  // delayed invocation must never borrow or release a newer worker's claim.
  // Read eligibility and reserve delivery together in the same snapshot.
  const batch = await env.AQUILLA_PG.prepare(`
    WITH due AS (${eligible} AND c.user_id = ?), reserved AS (
      UPDATE token_reminder_state SET retry_at = now() + interval '24 hours'
      WHERE user_id = ? AND retry_at = ?::timestamptz AND retry_at > now()
        AND sent_on IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date
        AND EXISTS (SELECT 1 FROM due)
      RETURNING retry_at::text AS reservation
    )
    SELECT email, reservation, jsonb_agg(jsonb_build_object('id', id, 'days', days, 'prefix', token_prefix,
      'expiresAt', expires_at, 'oauth', oauth) ORDER BY expires_at, id) AS items
    FROM due CROSS JOIN reserved GROUP BY email, reservation
  `).bind(String(ownerId), ownerId, claim).first<{ email: string; reservation: string; items: TokenReminder[] }>()
  if (!batch) return
  const { email, reservation, items } = batch
  const retry = (minutes: number) => env.AQUILLA_PG.prepare(`
    UPDATE token_reminder_state SET retry_at = now() + ?::int * interval '1 minute'
    WHERE user_id = ? AND retry_at = ?::timestamptz
  `).bind(minutes, ownerId, reservation).run()
  if (!isReplyableEmail(email) || isReservedEmailDomain(email) || !z.string().email().safeParse(email).success) {
    await retry(60)
    return
  }
  let accepted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      sendTokenExpiryEmail(env, email, items),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 10_000) }),
    ])
    if (result === null) {
      // A timeout cannot cancel the provider handoff. Preserve the full
      // reservation and continue processing other owners.
      console.warn("[token-reminders] delivery outcome unknown, keeping reservation")
      return
    }
    accepted = result
  } catch {
    console.warn("[token-reminders] delivery failed, will retry")
  } finally {
    clearTimeout(timer)
  }
  if (!accepted) {
    // Give a temporary failure another cron tick before its window ends.
    const urgent = items.some(item => Date.parse(item.expiresAt) - (item.days - 1) * 86400_000 <= Date.now() + 65 * 60_000)
    await retry(urgent ? 4 : 60)
    return
  }
  // A successful send cannot be rolled back. Retry only the idempotent
  // database write, keeping the delivery day stable across UTC midnight.
  const sentOn = new Date().toISOString().slice(0, 10)
  // Bind the serialized array as text. Direct jsonb binding with postgres.js
  // would give jsonb_to_recordset a scalar string instead of an array.
  const delivered = JSON.stringify(items.map(({ id, days }) => ({ id, days })))
  const recordDelivery = () => env.AQUILLA_PG.prepare(`
    WITH completed AS (
      UPDATE token_reminder_state SET sent_on = ?::date, retry_at = NULL
      WHERE user_id = ? AND retry_at = ?::timestamptz RETURNING user_id
    )
    UPDATE api_credentials c SET reminder_days = item.days
    FROM completed, jsonb_to_recordset(?::text::jsonb) AS item(id uuid, days smallint)
    WHERE c.user_id = completed.user_id::text AND c.id = item.id
  `).bind(sentOn, ownerId, reservation, delivered).run()
  try {
    await recordDelivery()
  } catch {
    try {
      await recordDelivery()
    } catch {
      console.error("[token-reminders] could not record delivery after retry")
    }
  }
}
