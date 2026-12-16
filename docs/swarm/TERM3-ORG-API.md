# TERM3 — Org Termbase Publish/Subscribe API (server contract)

Server-side slice for terminology Slices 6-7
(`docs/superpowers/specs/2026-06-08-terminology-harden-and-discover-design.md`)
and `aquilla-specs/04-features/terminology.md` §"Termbase — sharing across
projects".

The client agent builds against this contract.

## Source of truth

- Routes: `auth-worker/src/routes/termbase-subscriptions.ts`
- Migration (D1/Neon audit trail): `auth-worker/migrations/0030_termbase_subscriptions.sql`
- Canonical schema (what the test PGlite + live Neon load):
  `db/postgres/schema.sql` — carries the same additive DDL.
- Tests: `auth-worker/src/__tests__/termbase-subscriptions.test.ts`

## Data model (additive — migration 0030)

- `projects.org_published_termbase BOOLEAN NOT NULL DEFAULT FALSE` — publish flag.
- `project_termbase_subscriptions(project_id TEXT, termbase_project_id TEXT,
  priority INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now())`
  with PK `(project_id, termbase_project_id)`. Lower `priority` = higher
  precedence. Subscription is idempotent on the PK.

## Roles

viewer 100 · contributor 400 · project_lead 500 · maintainer 600 · owner 700.
Project roles resolve via `resolveProjectRole` (AD-12 max-wins across
direct/group/org/creator). All routes require `authMiddleware` (Bearer JWT).

**OPS-53 (`docs/OPSEC-REVIEW-2026-11-09.md`):** every **write** below (1, 2, 5,
6, 7) additionally requires an **elevated** session when the caller clears its
floor on platform-admin power alone — `resolveProjectRole` contributes level
700 for every platform operator, which satisfied a 600 floor by definition. Such
a caller gets `403 { error: "elevation required to <act> with platform-admin
access" }`. An operator with a genuine grant on the project is unaffected, and
the three reads (3, 4, 8) are deliberately left open per AQU-2003.

## Endpoints

### 1. POST `/api/v2/projects/:id/termbase/publish` — maintainer 600+
Project must be org-owned (`org_id` not null).
- 200 `{ projectId, published: true }`
- 403 no access / role below maintainer
- 404 `{ error: "project not found" }`
- 409 `{ error: "project is not org-owned; cannot publish to an org" }`

### 2. DELETE `/api/v2/projects/:id/termbase/publish` — maintainer 600+
Sets `org_published_termbase=false`. Existing subscriptions are not deleted
(they go inert; the published listing hides the upstream).
- 200 `{ projectId, published: false }`

### 3. GET `/api/v2/orgs/:orgId/published-termbases` — any org member
- 200 `{ termbases: [{ projectId, name, createdBy }] }`
- 403 not an org member

### 4. GET `/api/v2/projects/:id/termbase/subscriptions` — viewer 100+ on project
- 200 `{ subscriptions: [{ termbaseProjectId, termbaseName, priority, createdAt, published }] }`
  ordered by `priority` asc then `createdAt`.

### 5. POST `/api/v2/projects/:id/termbase/subscriptions` — maintainer 600+
Body `{ termbaseProjectId: string, priority?: number }`. The termbase must be
published to the SAME org. Idempotent on `(project_id, termbase_project_id)`:
re-POST updates priority. When `priority` is omitted it appends at the end.
- 200 `{ subscription: { termbaseProjectId, priority, createdAt } }`
- 400 `{ error: "cannot subscribe a project to its own termbase" }`
- 404 `{ error: "termbase project not found" }` / `{ error: "project not found" }`
- 409 `{ error: "termbase is not published to this org" }` (unpublished or cross-org)

### 6. DELETE `/api/v2/projects/:id/termbase/subscriptions/:termbaseProjectId` — maintainer 600+
- 200 `{ ok: true }`

### 7. PATCH `/api/v2/projects/:id/termbase/subscriptions` — maintainer 600+
Body `{ order: string[] }` — `termbaseProjectId`s in desired precedence;
index 0 = priority 0 = highest precedence. Unknown ids are ignored.
`order` holds at most **500** ids of **≤256** chars each (OPS-54); past either
bound the request is rejected before the handler runs.
- 200 `{ subscriptions: [...] }` (same shape as GET)
- 400 validation error (order too long, or an id too long)

### 8. GET `/api/v2/projects/:termbaseProjectId/termbase/concepts` — Q19 implicit grant

Query: `?subscriberProjectId=<the subscriber project's id>` (required). Returns
the upstream published termbase's **active** concepts for the subscriber's
enforcement merge. Consumed by `src/hooks/useSubscribedConcepts.ts`
(`fetchTermbaseConcepts`).

Access is the implicit grant, NOT a role check on the upstream — see
`canReadTermbase` below. The requester needs only to be a member of
`subscriberProjectId`.

- 200 `{ concepts: Concept[] }` — `status === "active"` only. `Concept` matches
  `src/lib/terminology/types.ts`.
- 400 `{ error: "subscriberProjectId required" }`
- 403 `{ error: "no termbase read access" }` — not a subscriber-project member,
  no subscription row, upstream unpublished, or cross-org.

**Concept source (AQU-1715):** since 2026-09-04 concepts live in the `concepts`
table, the projection of `term.*` events. The concepts migration deletes the old
`project_settings.settings.terminology` key after it copies the key's entries.
Route #8 reads the upstream's termbase with `readProjectConcepts`
(`auth-worker/src/lib/concepts-read.ts`), the same read the editor uses for a
project's own concepts: the upstream's live rows (`deleted_at IS NULL`), or the
legacy `terminology` key only when the table has no live rows. It filters to
`status === "active"`. Autopilot's `loadSubscribedConcepts` uses the same
function. Route #8 deliberately does NOT round-trip the settings or concepts
routes, which would require an upstream role the implicit grant intentionally
withholds. An upstream with no concepts, or with a corrupt legacy blob, gives
`[]`.

**Pronunciation (AQU-2825):** a concept carries `pronunciation` — a phonetic
spelling, the name of a recorded clip, or both — and `readProjectConcepts`
carries it to the subscriber, because a voice actor downstream has to say the
Greek or Hebrew term as correctly as one in the termbase's own project. `{}`
(how a clear is stored) and a malformed value both read as **no** pronunciation,
so the key is absent rather than an empty control. The CLIP's bytes are not in
this response: they live under the termbase project in R2 and are fetched from
sync-worker — see "A subscribed term's clip" below.

**Lane mapping (AQU-1777):** a rendering's `laneId` is a `lanes.id` of the
project the concept is read in (AQU-1508), and the upstream's rows carry the
UPSTREAM's lane ids. Route #8 rewrites each rendering onto the subscriber's
lanes with `mapSubscribedConceptLanes` (`src/lib/terminology/rendering-lane.ts`)
before answering: a rendering applies in every subscriber lane whose language
equals the language of its upstream lane (the AQU-1597 normalizer, so "es" and
"Spanish" agree); an upstream rendering with no `laneId` is read as the
UPSTREAM's `legacy_tag ''` lane, never the subscriber's; when either lane has no
language the two `legacy_tag`s must be equal; a rendering no subscriber lane
matches is left out of the response. The returned `laneId`s are therefore the
SUBSCRIBER's, and the editor's lane filter needs no subscription awareness.
Autopilot (`loadSubscribedConcepts`) and the Agent API prompt preview apply the
same function.

## A subscribed term's clip (AQU-2825)

`GET /api/v1/projects/:termbaseProjectId/term-audio/:audioId?subscriberProjectId=<id>`
on **sync-worker** (`sync-worker/src/term-pronunciation.ts`).

A clip is stored at `projects/{projectId}/term-audio/{audioId}` under the
project whose concept names it, so a subscribed term's clip is under the
TERMBASE's project — which the listener is usually no member of, and whose id
their own sync-token can never name. The read therefore names the termbase in
the path and the subscriber in `subscriberProjectId`, and presents a sync-token
for the **subscriber**: the subscription is the authority, exactly as it is for
route #8 above.

- Both sides apply the same rule,
  `subscriptionGrantsTermbaseRead` (`db/shared/termbase-subscription.ts`): the
  subscription row, the upstream's publish consent, unarchived, same org.
  `canReadTermbase` is that function plus the caller's membership of the
  subscriber; sync-worker's is that function plus a verified sync-token for the
  subscriber. A clip must never be reachable on different terms from the
  concept that names it.
- 403 when the subscription does not grant the read (no row, unpublished,
  archived, cross-org, or a project naming itself as its own subscriber).
- The parameter is READ-ONLY: a `PUT` carrying it answers
  400 `subscriberProjectId is read-only`. Editing a subscribed term's
  pronunciation from the subscriber project is a separate feature and is not
  built.

## Implicit grant (Q19) — RESOLVED

A subscription row confers an implicit **viewer** read on the upstream termbase
project, scoped to termbase data only — mirroring the source-project link
pattern (`canReadSourceCells` in `services/project-permissions.ts`). The read is
**derived from the subscription row at resolve time**; no `project_members`
write is performed (so unsubscribing instantly revokes it, and it never leaks
into the members UI).

The resolver `canReadTermbase(env, user, { subscriberProjectId,
termbaseProjectId })` lives in `auth-worker/src/services/org-permissions.ts`;
gates 2-4 are `subscriptionGrantsTermbaseRead`
(`db/shared/termbase-subscription.ts`), which sync-worker's clip read applies
too (AQU-2825). It returns true iff ALL hold:

1. The user is a member of `subscriberProjectId` (any role, via
   `resolveProjectRole`).
2. A `project_termbase_subscriptions(subscriberProjectId, termbaseProjectId)`
   row exists.
3. The upstream is `org_published_termbase = true`, not archived, and in the
   SAME org as the subscriber.

Direct upstream membership is intentionally NOT a path — a direct upstream
member reads its terminology through the normal project-settings route; route #8
is the cross-project implicit grant only. Unpublishing the upstream (TERM3 #2)
makes the dangling subscription inert: gate #3 fails and the grant evaporates.

## SWARM-TODO (orchestrator) — apply migration to live Neon

Migration `auth-worker/migrations/0030_termbase_subscriptions.sql` has **NOT**
been applied to live Neon/D1. Per the documented D1→Neon schema-drift caution
(post-cutover 500s are usually a migration never applied to live Neon), the
orchestrator must, after review:

1. Diff live Neon against `db/postgres/schema.sql`.
2. Apply the additive DDL from `0030` (the `projects.org_published_termbase`
   column + `project_termbase_subscriptions` table + indexes) to live Neon.

The additions are fully additive (no destructive change to existing tables), so
they are safe to apply online.

## Verification

From `auth-worker/`:
- `npx tsc --noEmit` → 0 errors
- `npm test` → green (see `termbase-subscriptions.test.ts`)
