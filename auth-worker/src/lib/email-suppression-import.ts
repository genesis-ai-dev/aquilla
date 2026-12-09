// Copy permanent send failures from Cloudflare's send log into
// email_suppressions, so neither worker mails those addresses again. Why this
// exists, and what counts as permanent: db/shared/email-suppressions.ts.
//
// Runs on the 5-minute cron. Each run reads the last 30 minutes of the log:
// the windows overlap, the log lands a few minutes late, and recording the same
// failure twice changes nothing. The log is account-wide, so failures from
// every product sending on the account (LangQuest's invites@ too) are copied:
// an address that bounced for one product bounces for all of them.
//
// Needs CF_EMAIL_LOG_API_TOKEN (a secret; Account Analytics: Read on the
// sending account) and EMAIL_SENDING_ACCOUNT_ID. Without them the import is
// skipped and the send filter still applies whatever rows exist.

import type { Env } from "../types"
import { recordEmailFailures, type SendLogEvent } from "../../../db/shared/email-suppressions"

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql"
export const EMAIL_LOG_WINDOW_MS = 30 * 60 * 1000

const QUERY = `query SendFailures($account: string!, $from: Time!, $to: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      emailSendingAdaptive(
        limit: 1000
        filter: { datetime_geq: $from, datetime_leq: $to, status_in: ["rejected", "deliveryFailed"] }
        orderBy: [datetime_ASC]
      ) { datetime status envelopeTo errorCause errorDetail from subject }
    }
  }
}`

interface GraphqlResponse {
  data?: { viewer?: { accounts?: { emailSendingAdaptive?: SendLogEvent[] }[] } } | null
  errors?: { message: string }[] | null
}

export type EmailSuppressionImport =
  | { status: "skipped" }
  | { status: "ok"; events: number; recorded: number }

/** Read failed sends between `from` and `to` from Cloudflare. Throws on any API error. */
export async function fetchSendFailures(
  token: string,
  accountId: string,
  from: Date,
  to: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<SendLogEvent[]> {
  const res = await fetchImpl(GRAPHQL_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      query: QUERY,
      variables: { account: accountId, from: from.toISOString(), to: to.toISOString() },
    }),
  })
  if (!res.ok) throw new Error(`send log query failed: HTTP ${res.status}`)
  const body = (await res.json()) as GraphqlResponse
  if (body.errors?.length) throw new Error(`send log query failed: ${body.errors.map((e) => e.message).join("; ")}`)
  return body.data?.viewer?.accounts?.[0]?.emailSendingAdaptive ?? []
}

export async function importEmailSuppressions(
  env: Env,
  now: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<EmailSuppressionImport> {
  const token = env.CF_EMAIL_LOG_API_TOKEN
  const accountId = env.EMAIL_SENDING_ACCOUNT_ID
  if (!token || !accountId) return { status: "skipped" }
  const events = await fetchSendFailures(token, accountId, new Date(now.getTime() - EMAIL_LOG_WINDOW_MS), now, fetchImpl)
  const recorded = await recordEmailFailures(env.AQUILLA_PG, events)
  return { status: "ok", events: events.length, recorded }
}
