// AQU-2825: the one rule for "may this project read that project's termbase?"
//
// A project subscribes to a published org termbase (auth-worker
// routes/termbase-subscriptions.ts, TERM3 #5). The subscription row confers an
// implicit viewer read on the upstream's TERMBASE DATA only — the Q19 grant —
// and nothing else about the upstream.
//
// The rule lives here because two workers now answer it:
//
//   * auth-worker `canReadTermbase` (services/org-permissions.ts) gates the
//     concepts read, after resolving the caller's role on the subscriber;
//   * sync-worker `term-pronunciation.ts` gates a subscriber's read of a
//     pronunciation clip, after verifying a sync-token for the subscriber.
//
// Both prove membership of the SUBSCRIBER their own way and then ask this
// function the same question, so a clip and the concept that names it can
// never be reachable on different terms. It must not drift into two copies: a
// clip readable where its concept is not (or the reverse) is exactly the bug
// this module exists to make impossible.
//
// What it checks, and why each part is load-bearing:
//
//   1. the two projects are not the same (a project's own termbase is not a
//      subscription, and `canReadTermbase` has always refused it);
//   2. a subscription row links subscriber → termbase;
//   3. the upstream is still PUBLISHED and unarchived. Publishing is the org's
//      consent, and a row left dangling after an unpublish (TERM3 #2) is inert
//      — the grant evaporates the moment publishing stops, rather than at the
//      next cleanup;
//   4. the upstream is in the SAME org as the subscriber, so a project moved
//      out of the org stops being readable.
//
// It does NOT check who is asking. The caller proves that, because the two
// workers hold different evidence (a user + role resolution vs. a sync-token).

import type { AquillaDb } from "../shim/postgres"

export interface TermbaseSubscriptionArgs {
  /** The project doing the reading. */
  subscriberProjectId: string
  /** The project whose termbase is being read. */
  termbaseProjectId: string
}

/**
 * True when `subscriberProjectId`'s subscription entitles it to read
 * `termbaseProjectId`'s termbase data right now.
 *
 * Membership of the subscriber is the CALLER's to prove — this answers only
 * the subscription half of the grant.
 */
export async function subscriptionGrantsTermbaseRead(
  db: AquillaDb,
  { subscriberProjectId, termbaseProjectId }: TermbaseSubscriptionArgs,
): Promise<boolean> {
  if (subscriberProjectId === termbaseProjectId) return false

  const sub = await db
    .prepare(
      `SELECT 1 AS ok
         FROM project_termbase_subscriptions
        WHERE project_id = ? AND termbase_project_id = ?`,
    )
    .bind(subscriberProjectId, termbaseProjectId)
    .first<{ ok: number }>()
  if (!sub) return false

  const subscriber = await db
    .prepare("SELECT org_id FROM projects WHERE id = ?")
    .bind(subscriberProjectId)
    .first<{ org_id: number | null }>()
  if (!subscriber) return false

  const upstream = await db
    .prepare("SELECT org_id, org_published_termbase FROM projects WHERE id = ? AND archived_at IS NULL")
    .bind(termbaseProjectId)
    .first<{ org_id: number | null; org_published_termbase: number | boolean | null }>()
  if (!upstream) return false

  const isPublished =
    upstream.org_published_termbase === 1 || upstream.org_published_termbase === true
  if (!isPublished) return false
  if (upstream.org_id == null || upstream.org_id !== subscriber.org_id) return false

  return true
}
