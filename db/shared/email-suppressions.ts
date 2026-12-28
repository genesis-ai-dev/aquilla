// Addresses we no longer send mail to, and the send filter that enforces it.
//
// WHY. Cloudflare Email Sending gives the whole Frontier R&D account one
// sending reputation. A hard bounce counts against it, and so does every
// message Cloudflare refuses because the address is on its own suppression
// list. On 2026-12-09 the 7-day bounce rate was 10% ("at risk": Cloudflare may
// pause all sending, password resets included). Most of it was mail sent again
// and again to addresses that had already failed, because a send with several
// recipients succeeds when any one is accepted: our code never learns that
// one address was refused.
//
// So the send log is the source of truth. auth-worker's cron copies permanent
// failures from it into `email_suppressions` (auth-worker/src/lib/
// email-suppression-import.ts), and each worker wraps its EMAIL binding with
// `withEmailSuppressions` so every send drops those recipients first. Reserved
// test domains (example.com, *.test, ...) are dropped the same way without a
// row: they can never receive mail, and placeholder accounts use them.
//
// The filter FAILS OPEN. It protects reputation; it is not a security
// boundary. If the lookup errors (table missing before the migration lands, a
// test double without it), the message goes to everyone, as it did before.
//
// A platform admin can let an address through again (`clearEmailSuppression`).
// That stamps cleared_at; a failure newer than cleared_at suppresses it again,
// so "allow again" means "try once more", not "never block".

import type { AquillaDb } from "../shim/postgres"
import { maskEmail } from "./mask-email"

/** The binding's send(): both workers' EmailService types fit this shape. */
interface SendsEmail<M extends { to: string[] }> {
  send(message: M): Promise<{ messageId: string }>
}

const WRAPPED = Symbol.for("aquilla.emailSuppressions")

/** Lower-cased, trimmed: the table's key. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/**
 * Domains that can never receive mail (RFC 2606 / RFC 6761). Placeholder and
 * test accounts use them, and each send to one is a bounce.
 */
export function isReservedEmailDomain(email: string): boolean {
  const at = email.lastIndexOf("@")
  if (at < 0) return false
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/\.$/, "")
  if (["example.com", "example.net", "example.org"].includes(domain)) return true
  if (/\.(example\.(com|net|org))$/.test(domain)) return true
  return ["test", "example", "invalid", "localhost"].some((tld) => domain === tld || domain.endsWith(`.${tld}`))
}

/** One row of Cloudflare's `emailSendingAdaptive` send log. */
export interface SendLogEvent {
  datetime: string
  status: string
  envelopeTo: string | null
  errorCause: string | null
  errorDetail: string | null
  from: string | null
  subject: string | null
}

/**
 * Is this a failure that will repeat on every send? Only those suppress.
 *  - `rejected` + `suppressed`: Cloudflare already refuses the address. Each
 *    further try still counts as a bounce, so we stop trying.
 *  - `deliveryFailed` with a permanent (5xx) answer: unknown mailbox, no such
 *    domain, relaying denied. Temporary failures are left alone.
 * Other rejections (our sender not verified, quota) are our own problem, not
 * the address's, and must not block it.
 */
export function isPermanentFailure(event: Pick<SendLogEvent, "status" | "errorCause" | "errorDetail">): boolean {
  const cause = (event.errorCause ?? "").toLowerCase()
  const detail = (event.errorDetail ?? "").toLowerCase()
  if (event.status === "rejected") return cause === "suppressed"
  if (event.status !== "deliveryFailed") return false
  if (detail.startsWith("temporary") || cause.includes("temporary")) return false
  return (
    detail.startsWith("permanent") ||
    /\b5\.\d\.\d+\b/.test(detail) ||
    cause.includes("hard_bounce") ||
    cause.includes("unknown") ||
    cause.includes("nxdomain")
  )
}

/** Of `emails`, the lower-cased ones that are currently suppressed. Throws on a database error. */
export async function findSuppressedEmails(db: AquillaDb, emails: readonly string[]): Promise<Set<string>> {
  const wanted = [...new Set(emails.map(normalizeEmail).filter(Boolean))]
  if (wanted.length === 0) return new Set()
  const { results } = await db
    .prepare(
      `SELECT email FROM email_suppressions
        WHERE email IN (${wanted.map(() => "?").join(", ")})
          AND (cleared_at IS NULL OR last_failed_at > cleared_at)`,
    )
    .bind(...wanted)
    .all<{ email: string }>()
  return new Set((results ?? []).map((r) => r.email))
}

/**
 * Wrap an EMAIL binding so every send skips suppressed and reserved-domain
 * recipients. A message left with nobody to send to is not sent at all.
 * Wrapping twice is a no-op, so a re-entrant request can pass its env along.
 */
export function withEmailSuppressions<M extends { to: string[] }, S extends SendsEmail<M>>(
  service: S | undefined,
  db: AquillaDb | undefined,
): S | undefined {
  if (!service || !db) return service
  if ((service as unknown as Record<symbol, unknown>)[WRAPPED]) return service
  const wrapped = {
    [WRAPPED]: true,
    async send(message: M) {
      const reserved = message.to.filter(isReservedEmailDomain)
      let candidates = message.to.filter((to) => !isReservedEmailDomain(to))
      let suppressed: string[] = []
      try {
        const blocked = await findSuppressedEmails(db, candidates)
        suppressed = candidates.filter((to) => blocked.has(normalizeEmail(to)))
        candidates = candidates.filter((to) => !blocked.has(normalizeEmail(to)))
      } catch (err) {
        console.warn("[email-suppressions] lookup failed, sending unfiltered:", err instanceof Error ? err.message : err)
      }
      const dropped = [...reserved, ...suppressed]
      if (dropped.length > 0) {
        console.warn(
          `[email-suppressions] dropped ${dropped.length} recipient(s): ${dropped.map(maskEmail).join(", ")}`,
        )
      }
      if (candidates.length === 0) return { messageId: "" }
      return service.send({ ...message, to: candidates })
    },
  }
  return wrapped as unknown as S
}

/**
 * Record permanent failures from the send log. Idempotent: the cron reads
 * overlapping windows, and a repeated event changes nothing. Returns how many
 * events were permanent failures.
 */
export async function recordEmailFailures(db: AquillaDb, events: readonly SendLogEvent[]): Promise<number> {
  const failures = events.filter((e) => e.envelopeTo && isPermanentFailure(e))
  for (const e of failures) {
    await db
      .prepare(
        `INSERT INTO email_suppressions
           (email, reason, detail, last_sender, last_subject, first_failed_at, last_failed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (email) DO UPDATE SET
           reason       = CASE WHEN EXCLUDED.last_failed_at >= email_suppressions.last_failed_at
                               THEN EXCLUDED.reason ELSE email_suppressions.reason END,
           detail       = CASE WHEN EXCLUDED.last_failed_at >= email_suppressions.last_failed_at
                               THEN EXCLUDED.detail ELSE email_suppressions.detail END,
           last_sender  = CASE WHEN EXCLUDED.last_failed_at >= email_suppressions.last_failed_at
                               THEN EXCLUDED.last_sender ELSE email_suppressions.last_sender END,
           last_subject = CASE WHEN EXCLUDED.last_failed_at >= email_suppressions.last_failed_at
                               THEN EXCLUDED.last_subject ELSE email_suppressions.last_subject END,
           first_failed_at = LEAST(email_suppressions.first_failed_at, EXCLUDED.first_failed_at),
           last_failed_at  = GREATEST(email_suppressions.last_failed_at, EXCLUDED.last_failed_at)`,
      )
      .bind(
        normalizeEmail(e.envelopeTo!),
        e.errorCause || e.status,
        e.errorDetail,
        e.from,
        e.subject,
        e.datetime,
        e.datetime,
      )
      .run()
  }
  return failures.length
}

/** Newest `delivered` event per address. */
function latestDeliveries(events: readonly SendLogEvent[]): Map<string, string> {
  const latest = new Map<string, string>()
  for (const e of events) {
    if (e.status !== "delivered" || !e.envelopeTo) continue
    const email = normalizeEmail(e.envelopeTo)
    const seen = latest.get(email)
    if (!seen || Date.parse(e.datetime) > Date.parse(seen)) latest.set(email, e.datetime)
  }
  return latest
}

/**
 * Drop failures that a later delivery to the same address disproves. Matters
 * for the 30-day backfill: an inbox that bounced weeks ago and has received
 * mail since works, and must not be blocked.
 */
export function withoutRecoveredFailures(events: readonly SendLogEvent[]): SendLogEvent[] {
  const delivered = latestDeliveries(events)
  return events.filter((e) => {
    const at = e.status !== "delivered" && e.envelopeTo ? delivered.get(normalizeEmail(e.envelopeTo)) : undefined
    return !at || Date.parse(at) <= Date.parse(e.datetime)
  })
}

/**
 * Record when each address last received mail. Idempotent, like
 * recordEmailFailures. Returns how many addresses were delivered to.
 *
 * NOT verification: delivery proves the inbox exists, not that the account
 * holder controls it. Never set users.email_verified_at from this; that column
 * decides who may accept an emailed invite.
 */
export async function recordEmailDeliveries(db: AquillaDb, events: readonly SendLogEvent[]): Promise<number> {
  const latest = [...latestDeliveries(events)]
  if (latest.length === 0) return 0
  await db
    .prepare(
      `INSERT INTO email_deliveries (email, last_delivered_at)
       VALUES ${latest.map(() => "(?, ?)").join(", ")}
       ON CONFLICT (email) DO UPDATE SET
         last_delivered_at = GREATEST(email_deliveries.last_delivered_at, EXCLUDED.last_delivered_at)`,
    )
    .bind(...latest.flat())
    .run()
  return latest.length
}

/** True once any delivery is recorded, i.e. the first import has run. */
export async function hasEmailDeliveries(db: AquillaDb): Promise<boolean> {
  return (await db.prepare("SELECT 1 AS found FROM email_deliveries LIMIT 1").first()) !== null
}

/** When each of `emails` last received mail, keyed by lower-cased address. Throws on a database error. */
export async function findLastDeliveries(db: AquillaDb, emails: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(emails.map(normalizeEmail).filter(Boolean))]
  if (wanted.length === 0) return new Map()
  const { results } = await db
    .prepare(
      `SELECT email, last_delivered_at FROM email_deliveries
        WHERE email IN (${wanted.map(() => "?").join(", ")})`,
    )
    .bind(...wanted)
    .all<{ email: string; last_delivered_at: string | Date }>()
  return new Map((results ?? []).map((r) => [r.email, new Date(r.last_delivered_at).toISOString()]))
}

export interface EmailSuppression {
  email: string
  reason: string
  detail: string | null
  lastSender: string | null
  lastSubject: string | null
  firstFailedAt: string
  lastFailedAt: string
}

/** Every currently suppressed address, most recent failure first. */
export async function listEmailSuppressions(db: AquillaDb): Promise<EmailSuppression[]> {
  const { results } = await db
    .prepare(
      `SELECT email, reason, detail, last_sender, last_subject, first_failed_at, last_failed_at
         FROM email_suppressions
        WHERE cleared_at IS NULL OR last_failed_at > cleared_at
        ORDER BY last_failed_at DESC`,
    )
    .all<{
      email: string
      reason: string
      detail: string | null
      last_sender: string | null
      last_subject: string | null
      first_failed_at: string | Date
      last_failed_at: string | Date
    }>()
  const iso = (v: string | Date) => (v instanceof Date ? v.toISOString() : String(v))
  return (results ?? []).map((r) => ({
    email: r.email,
    reason: r.reason,
    detail: r.detail,
    lastSender: r.last_sender,
    lastSubject: r.last_subject,
    firstFailedAt: iso(r.first_failed_at),
    lastFailedAt: iso(r.last_failed_at),
  }))
}

/** Let an address through again. True when it was suppressed. */
export async function clearEmailSuppression(db: AquillaDb, email: string, userId: number): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE email_suppressions SET cleared_at = now(), cleared_by = ?
        WHERE email = ? AND (cleared_at IS NULL OR last_failed_at > cleared_at)
        RETURNING email`,
    )
    .bind(userId, normalizeEmail(email))
    .first<{ email: string }>()
  return row !== null
}
