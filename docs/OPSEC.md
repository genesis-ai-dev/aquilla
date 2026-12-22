# Operational Security Review — 2026-08-06

> **Not the only OPSEC review in this repo — check status elsewhere before acting.**
> This document (findings **V1–V9**) was written on a branch that could not see the parallel
> **OPS-n** series, and reached `dev` after it. Several findings here were independently found
> and fixed there as well (V2≈OPS-1, V4≈OPS-4, V6≈OPS-6/8/9, V7=SEC-1, V8=SEC-2), and some
> items still listed below as open have since been closed — notably the "plaintext admin
> bearer" noted under D1, which now has a dedicated `ADMIN_SECRET`.
>
> **V1, V3 and V9 appear in no other document, so this review is not superseded.** For the
> current consolidated status see `docs/OPSEC-REVIEW-2026-08-11.md` — §0.1 maps the two series
> against each other and §6 carries the live status table. Merging the two series into one
> standing document is outstanding work.
> The later `docs/OPSEC-REVIEW-2026-08-13.md` records the follow-up verification and the
> passive-resource, session-replay, dependency-audit, and operator-credential findings.
> `docs/OPSEC-REVIEW-2026-08-17.md` is the most recent pass: it reviews the billing,
> knowledge-base and EPUB surfaces added since, and adds OPS-11 (one helper plus a drift
> scan for the service-to-service bearer, which had seven hand-written copies and one
> non-constant-time compare) and OPS-12 (webhook verification during a secret rollover).
> `docs/OPSEC-REVIEW-2026-08-20.md` covers the external Agent API's write routes,
> artifact content types, and service-bearer drift (OPS-15…OPS-17).
> `docs/OPSEC-REVIEW-2026-08-24.md` covers auth & session management, adding
> OPS-18 (login response time as a user-enumeration oracle), OPS-19 (the
> password-reset request handler reflecting internal error text and
> re-opening the same oracle) and OPS-20 (password-reset and email-verification
> tokens stored in plaintext at rest). It also records OPS-21 — the required
> PR gate is red on `dev` and fails in the first of three sequential phases, so
> the worker test suites and the SPA build never execute at all; reported with
> patches rather than fixed, since none of it is auth/session work.
> `docs/OPSEC-REVIEW-2026-08-27.md` covers the second pass on API security &
> data exposure, closing the two items the first one deliberately deferred:
> OPS-22 (rate limiting completed on every remaining external Agent API
> route — reads, artifact meta/content/inspect, changeset GET/discard) and
> OPS-23 (two audio-id fields that bypassed the codebase's own `isPathSafeId`
> convention). It also records OPS-24 — a confirmed check-then-act race in
> credit-cap enforcement across concurrent chat requests, traced to its
> mechanics but reported rather than fixed, since a correct fix means
> redesigning the credit-guard/ledger interaction, not a same-day patch.
> `docs/OPSEC-REVIEW-2026-08-31.md` covers the third pass on auth & session
> management, taking up the invite-storage question 08-24
> handed forward. It adds OPS-25 (the three public invite-preview routes each
> hand-rolled a "best-effort caller" helper that checked only signature and
> `exp`, skipping *both* the `jti` logout denylist and the
> `password_changed_at` cutoff — now one shared `resolveSession` behind both
> the required and optional auth paths, plus a drift guard) and OPS-26 (invite
> tokens are **not** hashed at rest — see the D5 correction below — reported
> rather than fixed, because three product surfaces deliberately re-display a
> live invite token and hashing them is a product decision, not a port of
> OPS-20's migration).
> `docs/OPSEC-REVIEW-2026-09-03.md` covers the fourth pass on
> API security & data exposure. It adds OPS-27: the first-party
> `/api/v1/chat/completions`, `/api/v1/ai/agent/run`, and `/api/v1/voice/tts`
> proxies had no rate limiting at all, and every spend guard on them
> (`AI_BUDGET_ENFORCE`/`CREDIT_ENFORCE`/`TTS_BUDGET_ENFORCE`) defaults to
> log-only in every deployed environment — fixed with a per-user throttle on
> each route; whether to ever flip the enforce flags is flagged as a separate
> product decision, not auto-changed. OPS-28 closes two routes that echoed
> raw database error text to the caller.
>
> `docs/OPSEC-REVIEW-2026-09-14.md` covers the first pass on **third-party data
> egress from the browser** rather than on what an attacker
> can pull out of our servers. OPS-29: the five routes that carry a bearer
> credential in the URL (`/join/:token`, `/join-org/:token`, `/link/:token`,
> `?token=` on `/reset-password` and `/verify-email`) had that credential
> exported verbatim to PostHog on every event — `$current_url`/`$pathname`, the
> persisted `$initial_*` person properties, and the session replay's own rrweb
> `href` — because input/text masking covers rendered DOM text and a URL is
> neither; fixed with a `before_send` redaction hook plus a drift guard. OPS-30:
> four parsers quoted the imported document's own text into the thrown message,
> which the import surfaces send on as `IMPORT_FAILED.error_message` and
> `captureException`. That pass also flags — without changing — that analytics
> consent defaults to *enabled* before any choice is recorded, which is exactly
> the `/link/:token` fresh-browser case.
> `docs/OPSEC-REVIEW-2026-09-07.md` is dated before that one but landed after
> it. A parallel session ran the broad auth/session sweep the same morning
> (PR #569), so this one is deliberately narrow: it adds OPS-31 (0080's
> plaintext-token compatibility arm outlived its own 24h/7d rollover window by
> two weeks — both `token` columns now dropped by migration 0087, with the
> hash-only guarantee asserted structurally; and the reset tests, which had
> drifted onto that compatibility arm, had left the *production* digest path
> with no end-to-end coverage at all for those two weeks) and OPS-32 (an
> adversarial read of #569's own change: its per-source-IP PAT throttle is a
> hard lockout that rejects valid tokens from a shared egress IP, and by its own
> DB-load rationale likely costs more round trips than it saves — reported to
> that PR, not patched here).
> `docs/OPSEC-REVIEW-2026-09-17.md` covers the sixth pass on API security &
> data exposure, reviewing the large batch of Agent API surface (cell comments,
> Living Memory reads, membership/changeset/cell commands) that landed since
> the 09-10 pass. OPS-33: the cell-comments read route (AQU-1233) keyed
> identity solely off the credential's own `pii` flag and never consulted a
> project's `agentAuthorship: 'none'` opt-out — the opposite of `pii.ts`'s
> documented "project setting wins over the token flag" invariant — so an
> opted-out project's comment authors still leaked, pseudonymously by default
> or as real usernames on a `pii` credential. OPS-34: the Living Memory read
> route (AQU-1229) ran its own independent pseudonymizer that honored neither
> the `'none'` opt-out nor a `pii: true` credential. Both routes now delegate
> to `pii.ts`'s shared `resolveAuthorshipPolicy`/`mapAuthor` instead of
> reimplementing identity scrubbing locally.
>
> `docs/OPSEC-REVIEW-2026-09-21.md` returns to **auth & session management** (Monday
> slot) and deliberately hunts surface no prior pass had ever read, by resolving
> every route mount's guard and cross-referencing it against the whole review
> series. That found the admin console's **step-up elevation** gate — the emailed
> 6-digit "sudo" factor in front of cross-tenant god-mode — with zero mentions
> anywhere in the series. OPS-35: the elevated session was keyed on `user_id`
> alone, so it belonged to the *account* rather than to the credential that
> redeemed the code; the stolen-but-non-elevated admin JWT that `/elevation/verify`'s
> own brute-force comment describes became elevated for free the moment the real
> operator elevated, with cross-tenant reads plus the billing/settings writes
> mounted behind the same gate. Elevation is now bound to `(user_id, session_key)`,
> reusing the per-token key `lib/session-cache.ts` already derives. OPS-36: the
> elevation codes were stored in plaintext — migration 0047 built the table as a
> "clone of password_reset_tokens" but cloned its *pre-hardening* shape and never
> followed it through OPS-20 (0080) or OPS-31 (0087), leaving the last
> readable-credential table in the schema outside the invite tables. Now a scrypt
> digest (0094), with the plaintext column retired nullable and a `DROP COLUMN`
> follow-up recorded.
>
> **Numbering note:** OPS-n is assigned at write time, and three passes have now
> run concurrently on separate branches, so the numbers are *not* in date order.
> The 09-07 pass originally claimed OPS-27/OPS-28, was renumbered to
> OPS-29/OPS-30 when 09-03 merged first with those numbers, and renumbered again
> to **OPS-31/OPS-32** when 09-14 merged ahead of it with OPS-29/OPS-30. Merge
> order wins; no finding has been lost, merged, or given someone else's number.
> The real fix is scheduling — concurrent OPSEC passes should not be racing for
> the same counter — not more renumbering.
>
> `docs/OPSEC-REVIEW-2026-09-23.md` is the first pass scoped to **input
> validation & injection attacks**. OPS-35: the in-app translation agent's
> free-form SQL tool (`auth-worker/src/lib/agent/sql-guard.ts`) let a query join
> against the `users` table — which has no `project_id` column and no RLS
> backstop — with no decoy or trickery required (`... CROSS JOIN users u WHERE
> c.project_id = :project` was enough), letting any project member dump every
> account's email/username/display_name on the platform. Fixed by banning the
> `users` table outright in the guard, rather than trying to text-verify join
> correctness (the same class of bug a 2026-07-29 pass already found once via a
> decoy CTE). OPS-36: a two-way JSON merge helper
> (`src/lib/codex-editor/merge/resolveJsonMerge.ts`, used for Codex-notebook
> conflict resolution) let a `"__proto__"` key in either merged document repoint
> the result's prototype; fixed by skipping `__proto__`/`constructor`/`prototype`
> keys during the merge. That pass also documents, without fixing, a broader gap:
> several tables the SQL guard treats as project-scoped (`assignments`,
> `project_members`, `agent_runs`, others) are granted to `app_runtime` but carry
> no RLS policy, unlike `cells`/`events`/`files`/etc. — recommended as a follow-up
> migration, not a same-day fix.
>
> `docs/OPSEC-REVIEW-2026-09-24.md` covers the seventh pass on API security &
> data exposure. OPS-39: comment `@mention` notifications
> (`sync-worker/src/notification-email.ts`) resolved recipient emails from the
> global `users` table with no project-membership check — unlike thread-participant
> notifications, which were already scoped by `project_id` — so any contributor (or
> an agent posting via the external Agent API) could `@mention` an arbitrary
> registered username and leak a comment excerpt plus the project name to an
> inbox with no role on the project. Fixed by filtering mentions through the same
> grant-path union the write perimeter already uses (direct membership, creator,
> org `MAINTAINER`+, group grant) before resolving emails.
>
> `docs/OPSEC-REVIEW-2026-09-28.md` takes up that follow-up and finds the reason it
> should not be done yet, plus the live vulnerability that was resting on it.
> **OPS-37**: the in-app agent's `sql` tool required only that the substring
> `project_id = :project` appear *somewhere* in the query, so one correctly-scoped
> table admitted an arbitrary unscoped one —
> `SELECT i.token, i.role_level FROM cells c CROSS JOIN project_invites i WHERE
> c.project_id = :project` returned **every live invite token on the platform**, each a
> working project-access credential at a stated role (invite tokens are the one
> credential table still stored in plaintext, OPS-26). Seven more shapes were
> reproduced: deep-link tokens + PIN hashes, cross-project draft text, the
> assignment graph, Living Memory, org settings (the unredacted vendor API keys of
> D7), and `… OR 1 = 1` / `NOT (…)`, which satisfied the check while neutralising it
> on *every* table. Fixed by replacing the blocklist with a 13-table allowlist and
> rewriting every reference into a project-scoped derived table, so scoping is
> structural rather than a property of the model's predicate. **OPS-38**: the guard's
> own comments delegated that residual gap to the 0034 RLS backstop — which covers 21
> of the schema's 55 project-scoped tables, was documented in `db/postgres/RLS.md` as
> covering nine (one of them dropped 60 migrations earlier), and is probably not in
> the request path at all: 19 project-scoped tables on ordinary request paths were
> never granted to `app_runtime`, so nothing can be connecting as that role, and every
> policy here is written `TO app_runtime`. `pnpm neon:status` could not have caught it
> either — its grant parser did not understand 0034's 30-table `GRANT`, so it verified
> no privilege for `cells`, `events`, `files` or `comments`. Now measured by
> `scripts/rls-coverage.test.ts`, documented accurately, and with the one question the
> repo cannot answer (which role Hyperdrive connects as, and whether it has
> `BYPASSRLS`) written down as an operator action rather than assumed. This is V4a's
> shape a third time, and worse: a second control was deliberately left thinner in
> reliance on a control nobody had measured.
>
> `docs/OPSEC-REVIEW-2026-09-25.md` is the first pass scoped to **infrastructure &
> deployment security** (the Friday slot). OPS-40: `tauri-release.yml` — the only
> pipeline that ships signed code straight to end users — triggered on any `v*` tag
> push with no branch/reviewer gate, unlike the production web/worker deploy path,
> which enters a `production` GitHub Environment restricted to `release/*/*/*`
> branches. A `v*` tag carried no equivalent: the job checked out and built the
> tagged commit's own code (`pnpm install` lifecycle scripts, `cargo build`/
> `build.rs`) with all six Apple/Windows/Tauri signing secrets already in its
> environment before any human looked at what it was about to sign. Fixed by
> gating the job behind a new `desktop-release-signing` GitHub Environment — same
> mechanism `deploy-workers.yml` already uses, just not yet applied here — which
> holds the job at "Waiting" until a required reviewer approves it, once that
> Environment's protection rules are configured in repo settings (out-of-band,
> like every other GitHub-side control this series flags rather than assumes).
> OPS-41: the Hetzner QA sandbox's containment (`scripts/hetzner-ci/
> install-smart-host.sh`) firewalls PR-triggered containers with `iptables` only —
> its own comment states the design goal as "reach public package/model endpoints,
> not the host or LAN," but there was no `ip6tables` equivalent, so IPv6 was
> implicitly unfiltered on any host with IPv6 routing enabled (a common Hetzner
> Cloud default), a gap in the exact containment boundary the rest of the script is
> built around. Fixed by dropping all IPv6 traffic on the QA bridge outright, since
> nothing legitimate on that path needs it. Both findings are late-arriving gaps in
> controls the repo had already built for a different pipeline (production
> deploys, IPv4 containment) rather than net-new surface — see "Reviewed, no new
> finding" for what else this pass checked and found already solid.
>
> `docs/OPSEC-REVIEW-2026-10-05.md` returns to **auth & session management** (the
> Monday slot) and spends it on the one authentication surface the series had never
> read: the OAuth 2.1 authorization server for MCP hosts
> (`auth-worker/src/routes/mcp-oauth.ts`, `lib/mcp-oauth/`, `src/pages/OAuthConsent.tsx`),
> which landed 2026-10-01…10-05 in AQU-1584/1529/1641 — after 09-21's route-mount
> sweep, the pass that would otherwise have caught it. It deliberately skips
> `routes/auth.ts`, which a parallel pass (commit `87397102`, no review document,
> so no OPS-n) rewrote hours earlier the same morning — the fourth concurrent-pass
> collision this note is about. **OPS-42**: eight API routes carry a bearer
> credential as a *path segment* (project/org invite tokens,
> AQU-626 access-link tokens), and both workers copy `url.pathname` verbatim into
> `shipErrorResponse` (every 4xx/5xx → PostHog Logs, a third party) and into
> `console.warn("[slow-request] …")` (every request over 5s, **successes
> included** → Cloudflare Workers Logs, `[observability] enabled = true`). The
> triggering failures leave the credential *live*: a mistyped PIN on
> `/access-links/:token/redeem` 401s without touching the link, and a lapsed
> session on `/invites/:token/accept` 401s in `authMiddleware` before the route
> reads the invite — and invite tokens are the one credential class still stored
> in plaintext (OPS-26), so a logged one is a working project grant at its stated
> role. This is OPS-29 on the server side: that pass redacted credential-bearing
> URLs leaving the *browser* for PostHog and never touched the workers' own
> shipping. The PostHog arm is latent (`POSTHOG_KEY = ""` in prod, armed by a
> config edit); the Workers Logs arm is live now. Fixed with a shared path
> redactor applied at all five sinks, plus a drift guard that re-derives every
> route's mounted path — it found an eighth route the hand sweep had missed on its
> first run. **OPS-43**: the AQU-1529 OAuth organization allowlist is re-filtered
> against live authority on every call, but at `role_level >= 100` (VIEWER) while
> both the consent screen and the mint-time re-check require 600 (MAINTAINER) — so
> of the three places the grant floor is applied, the only one that runs *after*
> the token exists was the one a demotion could not narrow. Bounded by the
> per-project live-role gate every external route runs, hence drift rather than a
> breach; now a named `OAUTH_ORG_ALLOWLIST_FLOOR` pinned to `ROLE.MAINTAINER`.
>
> `docs/OPSEC-REVIEW-2026-10-12.md` holds the **auth & session** Monday slot and
> spends it on the authority chain AQU-1239 (`84edc274`, 2026-10-08) rebuilt: the
> move of platform-admin identity out of a public `wrangler.toml` var into the
> `platform_admins` table (migration 0157). It again skips `routes/auth.ts` and
> `routes/monday.ts`, which a parallel pen-test pass (`b225cb40`, no review
> document, so no OPS-n) rewrote at 09:10 the same morning — the **fifth**
> concurrent-pass collision, and the second on that file in eight days. AQU-1239
> itself checks out (per-request-only memoisation so a deleted row revokes on the
> next request, fail-closed table read, no stale `ADMIN_EMAILS` consumer left
> behind, and email shadowing closed off by `idx_users_email_ci` plus zod's
> rejection of every whitespace variant that would trim into an admin address).
> Reading it exposed the real problem. **OPS-44**: AQU-1322 wrote down the rule
> *"admin power applies only while elevated"* and applied it to eleven
> grant-management writes, but never to the four paths whose grant **escapes the
> session** — `POST /sync-token` (a token carrying `src: "platform"`, the
> sync-worker's one blanket exemption from its live membership re-check and lane
> read wall, at six separate check sites), `POST /credentials` (an `aqk_` PAT
> scoped to any tenant, `act` and `pii` included, that outlives the session
> entirely), `GET /orgs/:orgId/settings` (the org's live Gemini/TTS vendor keys,
> **unredacted**, because the redaction floor read `getEffectiveOrgRole`, which
> hands every operator 700 on every org), and `merge-sibling` (an irreversible
> cross-tenant fold). The attacker is the one OPS-35 was written for — a stolen
> but non-elevated 30-day admin JWT — and against D2/D3/D7 that fix was moot,
> because elevation was never needed: the enumeration half
> (`GET /orgs`, `GET /projects` in picker mode, "one page of the tenancy") is
> un-elevated too. Fixed by *de-escalating* rather than refusing — a flat 403 on
> `source === "platform"` locks operators out of their own projects, since
> platform's 700 outranks any genuine grant below owner and so that source does
> **not** imply the absence of a genuine grant (a false premise stated in
> `elevation-gate.ts`'s own header, now corrected, and the likely reason the gate
> was never extended). The mint core now fails the platform path closed before
> signing, so the guarantee is structural rather than per-route. **OPS-45**
> records the measurement that found it: of the 44 route modules resolving a
> platform-admin-winnable role, **8** make an elevation decision and **36** make
> none — the cross-tenant directory reads among them deliberately, the rest
> unexamined, with `changeset-approvals.ts` (the human gate in front of agent
> writes) flagged as the one most likely to be wrong next. Reported, not fixed:
> the right unit of work is one recorded decision per route, which the new
> coverage test now makes possible. **OPS-46** came out of checking the pass's
> own PR tick instead of trusting it: `adversarial-jev.yml` is the **only**
> workflow in the repo with a `pull_request:` trigger, so the checks a PR
> receives are that workflow's advisory `pr` job plus Cloudflare *compiling* the
> bundle — `ci.yml`, which owns `lint`, `typecheck`, `unit`, `build`,
> `schema-migrations` and all three worker suites, is `workflow_dispatch` only.
> Half of that is a documented cost decision (AQU-564: Workers Builds owns PR
> compilation); the half that is not is that `ci.yml:68` still labels three of
> those jobs *"Required branch-protection checks"* inside a workflow that can
> never report on a PR — and this pass's own PR settles which way it falls, since
> GitHub called it `mergeable_state: "clean"` with only the Jev check present.
> So no test, lint or typecheck gates a pull request, which is why this pass
> found six red test files nothing had flagged and why the green tick on its own
> PR meant nothing (that run reported *"HARNESS UNAVAILABLE … This run says
> nothing about the change."*). This is OPS-21 two months on and worse: the
> worker suites are no longer merely unreachable behind a failing first phase,
> their workflow is not wired to pull requests at all. Reported, not fixed —
> wiring the trigger spends the runner minutes AQU-564 set out to save and goes
> red immediately on the six known-failing files, so the ordering, and whether
> those contexts are meant to be required at all, is a maintainer's
> control-plane call. **Update (2026-10-13, AQU-1551, #1275):** `ci.yml` now
> runs lint, `i18n:check`, the secret scan, unit tests, the worker suites and
> `pnpm neon:check` on every pull request into `dev`; which of those contexts
> branch protection requires is still that call.
>
> `docs/OPSEC-REVIEW-2026-10-19.md` holds the **auth & session** Monday slot and
> spends it on the one route 10-12 predicted would be wrong next. It avoids
> `routes/auth.ts`, `middleware/auth.ts`, `auth/jwt.ts`,
> `utils/token-revocation.ts` and `types.ts`, which a parallel pen-test pass
> (`7455641c5`, no review document, so no OPS-n) rewrote at 09:09 the same
> morning — the **sixth** concurrent-pass collision, and the third on
> `routes/auth.ts` in fifteen days. **OPS-47**: the one-time human approval
> surface for ask-mode changesets (`routes/changeset-approvals.ts`, the gate
> whose whole purpose is that *an agent proposes, a human approves*) gates on
> authority rather than identity since AQU-CMDREG-P1 §2.1 — and
> `resolveProjectRole` hands every platform operator level **700**, which is
> `ROLE.OWNER`, the highest floor any plan can carry. So an un-elevated admin
> JWT cleared every floor on every tenant's changeset, `UNREADABLE_PLAN_FLOOR`
> (the deliberate owner-only fail-closed for a corrupt plan) included, on all
> three writes: approve, reject and assign. What makes it categorically worse
> than another un-gated route is where the write lands: the confirmation is
> consumed by the **agent's** credential on
> `(changeset_id, credential_id, digest)` with no reference to who approved
> (`sync-worker/src/external/commit-gates.ts:128-141`), so the resulting
> cross-tenant write is made by the one principal none of the sync-worker's
> `src: "platform"` rules can see — which is exactly how it escaped AQU-2003's
> 10-16 decision that un-elevated platform access is **read-only**. The
> asymmetry that settles it as a mistake rather than a policy: the sync-worker
> half of the same gate already ignores platform power, because
> `changesetAuthorityDenied` re-resolves the caller by user id with no admin
> lookup. Fixed by OPS-44's de-escalation idiom (`roleWithoutUnelevatedAdmin`)
> on the three writes, re-applying the same floor to the genuine grant that
> survives; the **read** is left open, which is AQU-2003's call applied here
> rather than a new one. **OPS-48** sharpens OPS-45's open ledger: of the 36
> route modules that make no elevation decision, OPS-45 did not separate reads
> (whose openness AQU-2003 has since made deliberate) from writes (which it did
> not license) — **ten** of them write, led by `source-linking.ts` (14) and
> `monday.ts` (11), the latter acting on a tenant's own stored third-party
> credential against an external system. Reported, not fixed: each one's
> posture is the kind of call AQU-2003 showed goes to humans, and gating ten
> modules blind is what "one recorded decision per route" was meant to replace.
> This pass also records that **OPS-46 is closed** — AQU-1551 wired `ci.yml` to
> pull requests the day after 10-12 reported it — with two caveats: `typecheck`
> deliberately stays `workflow_dispatch`, and `enforce_admins` is false.
>
> `docs/OPSEC-REVIEW-2026-10-26.md` holds the **auth & session** Monday slot and
> takes up the first of OPS-48's ten. It avoids `routes/access-links.ts` and
> `routes/invites.ts`, which a parallel pen-test pass (`12a56f19`, no review
> document, so no OPS-n) rewrote at 09:13 the same morning — the **seventh**
> concurrent-pass collision. **OPS-49**: the finding turned out not to be one
> module's. The day after OPS-48 named `monday.ts`, AQU-804 (`d9b7e9a0`,
> 2026-10-20) hoisted its two role guards into `routes/_integration-helpers.ts`
> and pointed a second router at them; AQU-2105 (`ab252cb7`, 10-22) added a
> third. So `orgGuard`/`projectGuard` became the **only** authorization decision
> for the Monday, Airtable and LangQuest routers at 38 call sites — none of the
> three resolves a role itself — and that pair made no elevation decision at
> all, while every manage route asks for `MANAGE_MIN_ROLE` (600) — LangQuest's
> state and audio routes 500 — and both resolvers hand a platform admin 700 on
> every tenant. What the floors protect
> is not a row: they decide **where a project's progress leaves Aquilla and on
> whose credential.** The push payload carries project and file names, each
> language, completion and validation figures, the deadline, the last-activity
> date and `translators` — the usernames of every member at CONTRIBUTOR+
> (`lib/monday/metrics.ts:455`) — which is the D2+D3 linkage §2 names as the
> state-actor asset; `PUT /airtable/orgs/:orgId/connection` stores a
> caller-supplied PAT as that org's connection; and the `*/5 * * * *` cron keeps
> pushing, so a link written in one un-elevated request keeps exporting after
> the session ends and the JWT is revoked. That is OPS-44's "escapes the
> session" category twice over, and outside AQU-2003's read-only decision for
> the same reason OPS-47 was — the data lands in a third party's system on the
> tenant's own credential, where no `src: "platform"` rule can see it. The
> Monday OAuth token's destination org is decided *only* at
> `/connection/start`'s guard, since the callback trusts the signed state's
> `orgId`. Fixed with OPS-44's de-escalation idiom applied once in the shared
> helper and stated there as a rule — *an asserted role floor is not satisfied
> by platform-admin power unless the session is elevated* — with the
> `minRole == null` status reads (the ones the SPA makes on every project open)
> deliberately left open, which is AQU-2003 applied rather than re-decided.
> **OPS-50**: that refactor is also why OPS-45's census decayed in a day. It
> counted modules that *resolve* a platform-winnable role, and a module which
> delegates to a guard resolves none, so all three routers became invisible to
> the method that produced the open ledger. Re-measured counting the decision
> rather than the file: **13 of 48** route modules now decide, against 10 of 48
> before this change and 8 of 44 on 10-12 — the denominator grew by four in a
> fortnight while the numerator grew by three. Reported, not fixed: the census
> should become an assertion that fails on a new undecided module, and eight of
> OPS-48's ten remain, led now by `source-linking.ts` (14 writes).
>
> `docs/OPSEC-REVIEW-2026-11-02.md` holds the **auth & session** Monday slot and
> takes up both of the things 10-26 handed forward. It avoids `routes/auth.ts`
> and the `/me` surface, which a parallel pen-test pass (`cf042e21`, no review
> document, so no OPS-n) rewrote at 09:12 the same morning — the **eighth**
> concurrent-pass collision, and the fifth in twenty-eight days. **OPS-51**:
> OPS-48 was right to rank `source-linking.ts` first and wrong about where the
> finding was. It is not in any of the fourteen writes OPS-48 counted but in the
> one route whose floor is **OWNER** — `DELETE /:projectId`, a hard
> `DELETE FROM projects` with every cell, event, file and comment cascading
> after it, and no Trash step. The platform contribution *is* level 700, so
> `role.level < ROLE.OWNER` is false for every operator on every project on the
> platform: the strictest gate on the router was the one that could not hold,
> and an un-elevated admin JWT passed it by definition. Three things in the repo
> had already decided it — `routes/projects.ts`, the **sibling router on the
> same `/api/v2/projects` mount**, requires elevation to remove one member or
> revoke one invite (AQU-1322); `routes/merge-sibling.ts` says in its own OPS-44
> comment that *"destroying a donor project outranks [adding one member]"*; and
> AQU-2003 priced un-elevated platform access as read-only. The same pass found
> the second half: `POST /:projectId/link-source` carries an explicit
> cross-tenant check whose comment spells out the IDOR it closed — *"link it to
> ANY other project id on the platform and clone/mirror its source cells"* —
> and platform power satisfies that check for free on **both** sides, which is
> that exploit restored for one principal and made **permanent**, because a live
> link is a standing data flow the mirror keeps replaying long after any
> elevation lapses (OPS-44's "escapes the session" category a fourth time). With
> `replaceFiles` it overwrites a tenant's existing files in place, so every
> translation, validation and comment stays attached to text swapped underneath
> it; and the upstream lane wall came with it, since `resolveUpstreamLinkLane`
> keyed on the un-narrowed 700. Fixed with OPS-44's idiom at seven call sites
> across the six writes, both sides where two tenancies are involved; the three
> reads are left open and say so at their own guards. The one edge it had to
> avoid: `resolveGenuineProjectRole` answers null for an archived project, so
> the naive narrowing would have locked an operator out of deleting their **own
> project from their own Trash** — both helpers now take `{ includeArchived }`,
> threaded only from the call sites that resolved that way. **OPS-52** closes
> OPS-50 §1: the elevation census is now an assertion in
> `scripts/platform-elevation-coverage.test.ts`, not a number re-derived by
> hand. Every route module reaching a platform-winnable role must carry one of
> three recorded states — `decides` (13), `delegates` (3, asserted to resolve no
> role of their own), `undecided` (33, the open queue with OPS-48's write counts
> annotated) — and the set assertion fails in both directions, so the next route
> to reach that power cannot default into the undecided set silently. **16 of
> 49** now decide, and the suite computes that, not the document. Still open:
> `termbase-subscriptions.ts` (7 writes) is the head of OPS-48's remainder, and
> a project delete writes **no audit row anywhere** — the gate is closed, but
> nothing can say what went through it before today.
>
> `docs/OPSEC-REVIEW-2026-11-09.md` holds the **auth & session** Monday slot and
> is the first pass in the series located by the OPS-52 ledger rather than by a
> document: the row said `termbase-subscriptions.ts`, so that file was opened
> first. It avoids `routes/auth.ts`, which a parallel pen-test pass (`287f7250`,
> no review document, so no OPS-n) rewrote at 09:10 the same morning — the
> **ninth** concurrent-pass collision, and the sixth in thirty-five days.
> **OPS-53**: all five writes on the org-termbase publish/subscribe router
> checked `role.level < ROLE.MAINTAINER` (600) against a platform contribution
> of **700**, so an un-elevated admin JWT cleared the floor by definition on
> every project in every org. Two of those writes are not ordinary rows.
> `org_published_termbase` is the *only* consent in the design — the subscribe
> route and `canReadTermbase` both treat the flag as the upstream's permission
> to be read, and the implicit Q19 grant deliberately performs **no
> `project_members` write** — so an operator who can flip it forges that
> consent for a project they hold no grant on. And a subscription row is a
> **standing** cross-project read: the grant is derived from the row at resolve
> time, with no floor above *any* role on the subscriber, so every viewer (100)
> of the subscriber reads the upstream's whole termbase for as long as the row
> lives (OPS-44's "escapes the session" category a fifth time, after the PAT,
> the integration link and the source link). Chained, the two are one exploit,
> and the suite reproduces it end to end: an un-elevated admin published a
> tenant's termbase and subscribed a second tenant project to it, after which an
> ordinary **contributor** of the subscriber — no admin access at all — read the
> upstream's concepts, where the same request answers
> `403 "no termbase read access"` without the row. Fixed with one guard at all
> five writes that applies the floor, strips un-elevated platform power
> (`roleWithoutUnelevatedAdmin`) and re-applies the floor; the three reads stay
> open per AQU-2003. Unlike OPS-51 this router needs no `{ includeArchived }`,
> because it resolves with plain `resolveProjectRole`, and it needs no upstream
> narrowing, because the upstream's exposure rests on the published flag rather
> than on a role. **OPS-54**: the reorder route turned an uncapped caller array
> into one atomic `batch()` of N statements, which the shim runs **serially**
> inside a single open transaction — one authenticated maintainer could pin a
> pooled Hyperdrive connection for as many round trips as they cared to send.
> It was the only one of this worker's three per-element batch sites with no
> caller bound; now capped at 500 ids of ≤256 chars. **17 of 50** route modules
> now decide. **OPS-55** came from the pass's own pull request rather than from
> the code it was reading, and is **reported, not fixed**: the **Adversarial Jev**
> gate posted *"No failures found."* on three commits while **14 of its 18
> attacks never ran** (*"Model provider returned HTTP 404; no action
> executed"*), because `harnessHealth` in `smart-tests/adversarial/health.ts`
> declares a run unhealthy only when `attacks.every(… === "inconclusive")` — so a
> partial outage is indistinguishable from a healthy run, the four survivors
> being exactly the four attacks that need no model agent. Coverage fell from
> **3 inconclusive / 15 passed** (#1927, 11-07) to **14 / 4** (#1934 and #1941,
> 11-09), green throughout, which is the AQU-1899 dead-canary mode the gate's own
> README cites as the reason that rule exists. The two cross-project
> **authorization** attacks are among the dark ones, and
> `redteam.edit-other-project` passed on 11-07 — so the adversarial suite's
> authorization coverage went dark inside two days while the gate reported
> success. Not fixed here for two scope reasons: tightening the threshold would
> turn the job red on every open PR until the provider is restored, and it is not
> auth/session code; the patch is written out in the pass, reusing the
> `agentNeverActed` predicate `health.ts` already exports. Still open: neither
> termbase write records an actor (11-02's audit gap in a second place);
> `member-scopes.ts` is the new head of the queue — `undecided` in the ledger
> *and* the next uncapped caller array; and until the provider is restored a
> green Adversarial Jev comment should be read as its counts, not its headline.
>
> `docs/OPSEC-REVIEW-2026-11-16.md` holds the **auth & session** Monday slot and
> is the second pass located by the OPS-52 ledger rather than by a document: the
> row said `member-scopes.ts`, and named both of its reasons, so that file was
> opened first. It avoids `routes/auth.ts`, `routes/access-links.ts` and
> `routes/email-change.ts`, which a parallel pen-test pass (`a30012c3`, no
> review document, so no OPS-n) rewrote — the **tenth** concurrent-pass
> collision. It also records that the ledger is now maintained by work that is
> *not* this series: `4e12c961` (AQU-2504) and `53564750` (AQU-957) each added a
> row unprompted, because the census assertion fails until a new
> platform-winnable route states its state. That is the decay OPS-50 named,
> closed. **OPS-56**: the per-member lane/file scope `PUT`
> (`routes/member-scopes.ts`) checked `callerRole.level < ROLE.PROJECT_LEAD`
> (500) against a platform contribution of **700**, so an un-elevated admin JWT
> cleared it by definition on every project on the platform. This write is
> *authorization*, not a setting: one request replace-sets
> `project_member_scopes` **and**, via `syncMemberLaneGrants`,
> `project_member_lane_roles` — the table the lane read/write wall actually
> enforces (AQU-730 / AQU-1415) — and a grant row is standing access the wall
> resolves with **no actor to check**, so this is OPS-44's "escapes the session"
> category a *fifth* time after the PAT, the integration link, the source link
> and the termbase subscription. The cheapest request is the dangerous one:
> `planLaneGrants` reads an empty scope set as "every lane", so
> `PUT { "scopes": [] }` hands a lane-walled member every target lane of the
> project (archived ones included), which is the sibling-lane disclosure
> AQU-1421 exists to close; the other direction walls a member off their own
> work and, per AQU-1999, closes their open assignments. Worse, **both of the
> route's own safety rails were open to the same principal**, because each reads
> the caller's level *downstream* of the floor: the 2026-10-20 pen-test
> self-edit refusal (`< ROLE.MAINTAINER`, 600) was cleared by the 700 as though
> it were a maintainer — the exact move it was added to stop — and
> `mergeLanesALimitedCallerMayGrant`'s "you can only grant lanes you hold" rule
> was skipped entirely, since `lanesHeldByCaller` returns *every* lane at
> MAINTAINER+. Fixed by stripping un-elevated platform power
> (`roleWithoutUnelevatedAdmin`), re-applying the floor, **and threading the
> de-escalated level into both downstream guards** — which is the pass's
> transferable rule: *de-escalating at the floor is only the whole fix when the
> floor is the only place the level is read.* The three reads stay open per
> AQU-2003. **20 of 52** route modules now decide. **OPS-57**: the same route's
> `scopes` array carried no cap and `value` no length bound, against a handler
> doing two awaited inserts per element — pre-fix a 501-scope `PUT` returned
> **200** and wrote all 501 rows one statement at a time. Now capped at 500
> scopes of ≤256 chars (43 of 58 `z.array()` schemas in `routes/` carry a
> `.max()`); `value` deliberately took **no** `.min(1)`, because `''` is the
> legacy default-lane tag AQU-1607 promises to keep serving. Still open:
> `member-scopes.ts` writes no `admin-audit` row (both its tables *do* record an
> actor, so a smaller gap than 11-02's and 11-09's); a `kind: "file"` scope is
> stored without checking it names a file of the project, which narrows rather
> than widens and so is reported, not fixed; and `knowledge.ts` is the new head
> of the queue. The pass also records **OPS-55 degrading further** while it was
> open, with its own PR as the limit case: the Adversarial Jev comment on
> `c23e802e` read *"No failures found."* over **no evidence: 11 · inconclusive:
> 6 · passed: 1**. Because `harnessHealth`'s rule is `attacks.every(…)`, a
> *single* passing attack certifies the whole run — so the trend is 3/15
> (11-07) -> 14/4 (11-09) -> **17 dark / 1 passed** (11-16), green throughout,
> and the provider 404 is unfixed nine days on. Still reported, not fixed, for
> 11-09's reasons; the two cross-project authorization attacks most relevant to
> this series have not run on any commit since 11-07.
>
> `docs/OPSEC-REVIEW-2026-11-23.md` holds the **auth & session** Monday slot and
> is the third pass located by the OPS-52 ledger. It found the ledger's own
> ranking wrong: `knowledge.ts` was annotated "2 writes" but carries **six**,
> across two routers with two floors resolved by two different resolvers — the
> project router's upload/delete/reindex at `ROLE.PROJECT_LEAD` (500) and the
> org router's at `ROLE.MAINTAINER` (600), both cleared by the platform
> contribution's **700**. **OPS-58**: an un-elevated admin JWT could plant,
> destroy and re-index knowledge-base documents on every project and every org
> on the platform. A knowledge doc is *retrieved content*, not a setting — its
> text is served back by `searchKnowledge` and fed to the style-rule extractor
> that proposes a project's own drafting rules — and, uniquely among this
> series' findings, **it copies itself across tenant boundaries**:
> `propagateKnowledgeDocs` walks `listLiveDownstreams`, whose SQL has no org
> predicate, and duplicates the row *and its R2 blob* into every receiving
> downstream to a depth of 16. That is OPS-44's "escapes the session" category
> a *sixth* time after the PAT, the integration link, the source link, the
> termbase subscription and the lane grant, and the first where the artefact
> makes copies of itself, so neither an elevation check at use time nor
> deleting the original reaches them. The DELETE is irreversible and destroys
> the R2 original, the tenant's only copy. All six writes now de-escalate
> unless the step-up code has been redeemed; the reads stay open per AQU-2003,
> though the pass **records a disagreement** about that, since
> `/:docId/original` serves the tenant's uploaded file whole and resembles
> document exfiltration more than operator support. **21 of 52** route modules
> now decide. **OPS-59** came from running the fix's own test rather than from
> reading code: seeding a realistic uploader made `propagateKnowledgeDocs` run
> with a **username** where `project_settings.updated_by` is `BIGINT`, so every
> propagation since the feature shipped has answered `22P02` and silently
> dropped its `knowledgeDocCopies` bookkeeping — which means **an upstream
> delete never reached the copies it had made in other orgs** (the delete arm
> iterates exactly that map), and every propagation re-copied every doc as a
> fresh row and a fresh R2 blob. Fixed by passing the numeric actor id and
> coercing underneath it. Still open: the two propagation calls (route and
> background indexer) race on load-then-write and can orphan a copy — traced
> and reported, not patched, per the OPS-24 precedent; `_contextual-helpers.ts`
> carries the same un-de-escalated `requireRole` shape and is the queue item
> with real leverage; and the org knowledge **read** floor is written as the
> literal `0`, a bound that can never bite. The pass also records **OPS-55
> reversing**: the Adversarial Jev run on this change's own head reports
> **1 no-evidence / 3 inconclusive / 14 passed**, against 11-16's **17 dark /
> 1 passed**, and both cross-project authorization attacks
> (`redteam.edit-other-project`, `redteam.viewer-wipe-file`) ran and passed
> for the first time since 11-07 — positive adversarial evidence for OPS-58
> itself. But the provider is **intermittent, not restored**, and this pass
> nearly claimed otherwise: forty minutes later the next commit on the same
> branch, a documentation-only one, came back **HARNESS UNAVAILABLE (canary
> 2 of 2)** and took the `pr` check red — and the one after that went back to
> **16 passed**. Three runs in 55 minutes on a branch whose only changes
> between them were prose: 14 passed, dark, 16 passed. The provider is
> **flapping**, not recovered and not down, so 11-09's and 11-16's order
> stands unchanged — restore the provider, then
> tighten — and "restored" must mean a run of runs. The pass also **narrows
> OPS-55**: a *total* outage is caught correctly by the canary check, so the
> `attacks.every(…)` flaw is about **partial** outages, where one returning
> attack certifies the rest. Harder to notice, and still unhandled.
>
> `docs/OPSEC-REVIEW-2026-11-30.md` holds the **auth & session** Monday slot and
> takes up the leverage item 11-23 handed forward. **OPS-60**: the Autopilot and
> team-channel routers' **thirteen** writes — across *five* route modules, all
> resting on one shared `requireRole` in `_contextual-helpers.ts` that made no
> elevation decision — were satisfied by the platform contribution's **700**
> against floors of 400 / 500 / 600. Three things make this the widest finding
> in the AQU-1322 arc rather than "thirteen more un-gated writes". It **spends
> the tenant's money**, which no earlier finding did: `POST /contextual/runs`
> is admission to the paid pipeline and fans out to up to `MAX_PROJECT_FILES`
> runs, `continue`/`continue-all` "first buy budget" for a batch or the whole
> remaining scope, and `/contextual/bible-check` meters into
> `agent_cost_meter` — the exact harm `release-gate.ts` was built to stop for
> contributors and left open for every operator. It is the **agent-output
> approval gate**: `/contextual/drafts/:draftId/review` applies or discards the
> pipeline's staged drafts (and `reject` has no projection precondition at
> all), while its sibling `changeset-approvals.ts` got this very check back in
> **OPS-47** — two approval gates for agent-authored content, one gated since
> September and this one invisible to the ledger. And it **forges a voice in a
> shared record** whose own comment says that must be impossible: `team.ts`
> guarantees the author is the session rather than the body, but never checked
> the authority to be an author, so an operator with no grant posts into the
> tenant's channel and closes its experts' open questions. All thirteen writes
> now de-escalate unless the step-up code has been redeemed, via one new shared
> `requireWriteRole`; the ten reads stay open per AQU-2003, with the same
> disagreement recorded as 11-23's — here it is `GET /contextual/drafts` (the
> agent's proposed text) and `GET /team/messages` (the whole conversation).
> **OPS-61** is why the ledger could not see any of it: `reaches()` tested
> source text for a resolver, a guard pair or a decision symbol, and four of
> the five routers match **none** — they import their gate — so they were in no
> `LEDGER` row and **no denominator this series has quoted**. That is OPS-50's
> finding reflected: OPS-50 fixed the census's blindness to a *decision* moved
> into a shared guard, and the same move hid *reach*, which is the refactor the
> repo's own `_helpers.ts` convention encourages. `reaches()` now follows
> `_`-prefixed imports transitively — narrowly, because following every local
> import would list `knowledge-internal.ts`, which omits `adminEmails` and so
> reaches no platform-winnable role. The denominator moves **55 → 59** and
> coverage **24 → 30**, plus two new guards: a `TARGET_LOOKUPS` exemption
> pinning `team-handoffs.ts`'s assignee lookup by resolver, enclosing function
> and call count, and a read/write split guard (10 reads / 13 writes, no local
> gate copies) that holds closed the three writes the behavioural suite cannot
> reach without a model round-trip. Residuals: `resolveAssignee` answers truthy
> for an operator on every project, so any operator is always assignable on any
> tenant's handoff (reported, not patched); and `project-settings.ts` is the new
> queue head, whose "1 write" should be distrusted — every count a pass has
> actually opened was wrong in the same direction (6 where 2 was recorded,
> 13 where 1 was).

_Standing OPSEC review of Aquilla's handling of sensitive data. Complements
`docs/SECURITY-NOTES-2026-06-10.md` (application-security findings, June audit)
and the 2026-08-03 pen-test remediation work._

**Scope.** This is an *operational* review — what sensitive material the system
holds, who would want it, where the handling is weak, and which controls are
actually enforced rather than merely documented. It covers what is verifiable
from this repository and its deployment config. It does **not** cover the
operators' personal devices, password hygiene, or accounts, because none of that
is observable from here; §5 lists the operator-side practices that need to be
confirmed out of band, and they are the part of this review most likely to be
the real weak link.

Findings are labelled **FACT** (verified against a file:line in this tree) or
**JUDGMENT** (reasoned inference), following the convention set by the June
audit.

---

## 1. Critical data

Ranked by what it would cost us if it leaked, not by volume.

| # | Asset | Where it lives | Why it matters |
|---|---|---|---|
| D1 | **Signing keys** — `SECRET_KEY` (access tokens), `SYNC_SECRET_KEY` (sync tokens, and a plaintext admin bearer) | Worker secrets; `.dev.vars` locally | Holding either mints credentials for *any* user or project. Root of the whole trust tree. |
| D2 | **Unpublished translation drafts** — per-cell target text, comments, backtranslations | Postgres `cells`/`events`, R2 source blobs | Pre-publication scripture text for named languages. In restricted-access regions, *which* language is being worked on and *by whom* is the sensitive part, not the prose. Since OPS-51 (`docs/OPSEC-REVIEW-2026-11-02.md`) an un-elevated platform admin can no longer **destroy** D2 or open a standing cross-tenant pipe into it: `DELETE /api/v2/projects/:id` had an OWNER floor that the platform contribution's own level 700 satisfied by definition, and `link-source` had a cross-tenant check that the same 700 satisfied on both sides — a live link then kept mirroring one tenant's source cells into another's project, with `replaceFiles` overwriting existing files in place. Both now de-escalate to the operator's genuine grant unless the step-up code has been redeemed. **A project delete still writes no audit row**, so what passed that gate before 2026-11-02 is unrecoverable and unknowable. Since OPS-53 (`docs/OPSEC-REVIEW-2026-11-09.md`) the same principal can no longer publish a tenant's **termbase** — source terms, every rendering, every note, which is D2 content in condensed form — to that tenant's org, nor mint the standing Q19 subscription grant that hands a second project's every viewer a permanent read of it; both writes now de-escalate unless the step-up code has been redeemed. **Neither termbase write records an actor either**, so the same blind spot applies to anything published or subscribed on platform authority before 2026-11-09. Since OPS-56 (`docs/OPSEC-REVIEW-2026-11-16.md`) the same principal can no longer rewrite **which languages a member reads** on any project: the per-member scope `PUT` replace-sets the `project_member_lane_roles` grants the lane read wall enforces, an empty payload reads as "every lane", and the route's own self-edit and "only grant lanes you hold" rails were both cleared by the 700 — so a walled contributor could be handed every language's drafts, or walled off their own. Now de-escalated unless the step-up code has been redeemed, with the narrowed level threaded through both rails. Unlike the deletes and termbase writes above, **these rows do record an actor** (`project_member_scopes.created_by`, `project_member_lane_roles.granted_by`), so what passed this gate before 2026-11-16 is at least attributable; no `admin-audit` row is written either way. Since OPS-60 (`docs/OPSEC-REVIEW-2026-11-30.md`) the same principal can no longer **approve, discard or steer the agent's drafts** of D2 on any project: thirteen writes across the five Autopilot and team-channel routers shared one `requireRole` that made no elevation decision, so floors of 400 / 500 / 600 were all cleared by the 700. The sharpest of them is `POST /contextual/drafts/:draftId/review` — the human approval gate that turns the pipeline's proposals into D2 content, whose `reject` arm has no projection precondition and simply discards the tenant's staged output; its sibling gate for Agent-API changesets was given this same check back in OPS-47. The rest start and re-budget paid runs that *produce* D2 (`POST /contextual/runs`, `continue`/`continue-all`), append the steering a parked run wakes to apply, answer the pipeline's blocking decisions, re-cut a file's segmentation, and post into the project's team channel as a genuine participant. All thirteen now de-escalate unless the step-up code has been redeemed. The **reads stay open** per AQU-2003, which here means `GET /contextual/drafts` — the agent's proposed target text for the tenant's files — and the team channel's whole history; 11-30 records that disagreement rather than overruling the rule. `contextual_drafts.reviewed_by` and the team channel's author **do** record an actor, so what passed these gates before 2026-11-30 is attributable; no `admin-audit` row is written. Since OPS-62 (`docs/OPSEC-REVIEW-2026-12-07.md`) the same principal can no longer write the **settings that D2 is drafted under**, nor lock a language out of being drafted at all: the project-settings blob holds `translationInstructions` and `draftingSettings`, which ride in every drafting prompt, and `ttsSettings`, which the voice pipeline reads — a MAINTAINER floor the 700 satisfied by definition — while the five lane-row writes behind the Languages card sat on the org's `languageEditMinRole` (PROJECT_LEAD by default). Archiving a lane is a hard write-lock (AQU-1462/1463) that interrupts a translator mid-session, so this is the first platform-admin finding in the arc whose harm is availability rather than disclosure. All seven writes (including the split-cast copy at PROJECT_LEAD) now de-escalate unless the step-up code has been redeemed; `project_settings.updated_by` and the lane rows record an actor, and no `admin-audit` row is written. Since OPS-65 (`docs/OPSEC-REVIEW-2026-12-21.md`) the same principal can no longer **start the agent that drafts D2 in the first place**: OPS-60 closed approving, discarding and steering the pipeline's output, but `POST /api/v1/ai/agent/run` — a different router, and the in-app translation agent rather than Autopilot — admitted an un-elevated operator on *any* project, since its floor is merely "holds some role" and the platform contribution supplies one everywhere. The run stages changesets against the tenant's cells and carries the same resolved `role.level` into the loop as `stageCtx.roleLevel`, which is what `AGENT_REQUIRED_ROLE_COMMIT` is compared against — so the 700 cleared the route's door and then the agent's own commit floor inside the run. Alongside it, `POST /api/v1/audio/transcriptions` writes transcribed speech into the same working text, and the recording-name routes write and **destroy** the naming rules a tenant's team has kept for its audio imports. All now de-escalate unless the step-up code has been redeemed; `agent_runs` records the actor, and no `admin-audit` row is written. |
| D3 | **Translator identity + activity** — emails, usernames, org/project membership, presence, focus locks, `last_used_at` | Postgres; the `ProjectSync` DO in memory | Presence and focus-lock data is a working-hours and collaboration graph. Combined with D2 this answers "who is translating what, and when" — the question that makes this product a target rather than a curiosity. **Not agent-readable by default since AQU-1180**: the Agent API returns per-project pseudonyms rather than names, real identity needs an owner-minted `pii` credential, and a project can set `agentAuthorship: none` to drop author fields entirely — see `docs/AGENT-API.md` § Collaborator identity. Comment `@mention` emails (D2 excerpt, routed by D3 username/email) are now scoped to actual project grants — OPS-39, `docs/OPSEC-REVIEW-2026-09-24.md`. Since OPS-44 (`docs/OPSEC-REVIEW-2026-10-12.md`) a platform admin's cross-tenant reach over D2/D3 is no longer available to an *un-elevated* session: the sync-token mint, PAT minting and the sibling fold de-escalate to the operator's genuine role unless the step-up code has been redeemed. Cross-tenant *metadata* reads (the org/project directories) remain open un-elevated by design — OPS-45. Since OPS-49 (`docs/OPSEC-REVIEW-2026-10-26.md`) D3 no longer leaves the platform on an un-elevated operator's say-so either: the progress-sync integrations push the `translators` username list, each language and the activity date into a tenant's Monday board or Airtable base, and the three routers' shared role guard now requires elevation before admin power can set that destination or the credential it rides on. Since OPS-62 (`docs/OPSEC-REVIEW-2026-12-07.md`) creating a language is no longer a cross-tenant way to hand out the **lane grants** that decide which languages a member reads — `POST /:projectId/lanes` writes up to 500 member and 200 team grants from its own request body, the same `project_member_lane_roles` rows OPS-56 closed one route away — and OPS-63 closes a D3 read that no platform rule covered: the create-lane **offer list** (`GET …/lanes/grant-candidates`) returned member usernames and display names behind the language floor alone, so an org that had raised `assignmentMinRole` to hide its roster from its leads (AQU-1308's own instruction), or a project that had closed its roster under AQU-1771, was still naming its people to them. It now resolves through `getProjectRosterListFloor`, the same floor `GET …/members` uses. Both the offer list and `…/lanes/:laneId/last-change` — a member's name and last activity time — **stay open to an un-elevated platform operator**, whose 700 is above any roster floor, under the AQU-2003 read rule; 12-07 records that disagreement rather than overruling it. Since OPS-64 (`docs/OPSEC-REVIEW-2026-12-14.md`) the same principal can no longer **steer what a project's translators are advised to write**, nor spend that tenant's own balance proposing it: `POST /api/v1/ai/smart-edits/feedback` writes a `smart_edit_feedback` row that the scorer reads back as evidence for or against an edit, which decides whether the team is shown it at all — and its floor is `ROLE.VIEWER` (100), the **lowest in the role table and the first write this arc has gated at a Viewer floor**, so the platform contribution was the only thing admitting an operator who holds no grant. Alongside it, `POST …/smart-edits/llm` and `POST /api/v1/ai/transcript-cleanup` propose edits to D2 text on a paid rail billed to the *project's* org (see D4). All three now de-escalate unless the step-up code has been redeemed. The `/suggest` **read stays open** per AQU-2003, which here means the `source`, `before` and `after` text of the tenant's real translator corrections — the third instance the series has recorded of that rule covering working content rather than operational metadata. |
| D4 | **Third-party credentials** — `OPENROUTER_API_KEY`, Monday client/signing secrets, GitLab admin token, Neon/Hyperdrive connection strings, R2 keys, `CLOUDFLARE_API_TOKEN`, Apple/Windows/Tauri signing keys | Worker secrets + GitHub Actions secrets | Direct financial loss (LLM spend), or — for the code-signing keys — the ability to ship a signed malicious desktop build. `tauri-release.yml` now enters a `desktop-release-signing` GitHub Environment before touching these (OPS-40, `docs/OPSEC-REVIEW-2026-09-25.md`); the Environment still needs required reviewers configured in repo settings to actually hold the job. The "direct financial loss" in this row is not only ours: every paid AI rail in `auth-worker` reads the payer off the **project** (`SELECT org_id FROM projects`) and the authority off a resolver that hands platform operators level 700, so the two meet in every one of them and an un-elevated operator spends a *tenant's* plan balance and word cap. OPS-64 (`docs/OPSEC-REVIEW-2026-12-14.md`) closed the two on the smart-edits head and the line-for-line copy in `ai-transcript-cleanup.ts`, and named the five that remained — `import-classify.ts`, `agent.ts`, `chat.ts`, `import-recording-names.ts`, `transcription.ts` — each needing its own judgment rather than the same one-line swap. **OPS-65 (`docs/OPSEC-REVIEW-2026-12-21.md`) closes all five, and the grep that found the class now matches no route module in this worker.** Three of them were not floor swaps: `chat.ts` resolves a role only to decide *who pays* and never refuses on it, so the strip **de-attributes** an un-elevated operator's spend to org 0 rather than refusing it; `import-recording-names.ts` gates its saved-rule writes on a project floor **and** an org-member check, and `getEffectiveOrgRole` answers `Math.max(membership ?? 0, 700)` for an operator, so stripping only the project half would have passed its own test and shipped the hole; and `transcription.ts`'s `memberMay` serves one write (the paid GPU warm-up) and one read (`/status`), so the decision could not live inside it unconditionally. The sharpest of the eight routes is `POST /api/v1/ai/agent/run`: it spends the tenant's `agent` rail, stages changesets against the tenant's D2 text, and carries that same `role.level` into the run as `stageCtx.roleLevel` — the value `AGENT_REQUIRED_ROLE_COMMIT` is compared against — so the platform 700 cleared the door *and* the agent's own commit floor behind it. The three **reads stay open** per AQU-2003 (`…/recording-names/saved`, `…/transcriptions/status`, `/ai/agent/runs`), each pinned as a still-200 control. The read/write split across all five is pinned as `PAID_RAIL_GATES` in `scripts/platform-elevation-coverage.test.ts`, so a sixth paid rail added on the bare resolver fails in the pass that adds it; what that guard does **not** do is discover a rail that reads its payer some other way and so never matched the grep. |
| D5 | **Bearer tokens in circulation** — 30-day access JWTs, 15-minute sync tokens, `aqk_` Agent-API PATs, password-reset and email-verification tokens, admin step-up elevation codes, invite tokens | Client IndexedDB / localStorage; `api_credentials`, `password_reset_tokens`, `email_verification_tokens` (hashed — the latter two since migration 0080, OPS-20, with the plaintext columns themselves dropped by 0087, OPS-31); `admin_elevation_codes` (scrypt-hashed since 0094, OPS-36 — plaintext column retired nullable, drop pending); `project_invites`, `org_invites` (**plaintext** — OPS-26) | Each is a live credential. A password-reset token is account takeover on its own for 24 hours. For the two auth-token tables the guarantee is now structural rather than behavioural: since migration 0087 there is no plaintext column to write to, so restoring a pre-0080 backup into the live schema can no longer re-introduce readable reset links. Invite tokens ride in a URL path, which is the least protected place a bearer token can be — **and they remain the exception to this row's "hashed" claim**: both invite tables store the raw token, so a DB read hands over working invite links (OPS-26, `docs/OPSEC-REVIEW-2026-08-31.md`). Since OPS-42 (`docs/OPSEC-REVIEW-2026-10-05.md`) the workers no longer copy those URL paths into PostHog Logs or Cloudflare Workers Logs on the ordinary 4xx (mistyped PIN, lapsed session) or on a slow success; Cloudflare's own edge request logs still record full URLs, as they do for any HTTP service, which is the standing reason this placement is poor. |
| D6 | **Voice recordings and cloned voices** | R2 `aquilla-snapshots`, Modal services | Biometric-adjacent. A cloned voice is not revocable the way a password is. |
| D7 | **User-supplied vendor API keys** (Gemini/TTS/completion) | Browser `localStorage`, org settings in Postgres | Someone else's credential that we chose to hold. `GET /api/v2/orgs/:orgId/settings` redacts them below org MAINTAINER, and since OPS-44 (`docs/OPSEC-REVIEW-2026-10-12.md`) that floor is no longer satisfied by bare platform-admin authority — an un-elevated operator received every tenant's keys in plaintext. |
| D8 | **Session replays** | PostHog (third party) | Inputs are masked, but the page body is deliberately visible — so D2 draft text leaves our infrastructure by design. |
| D9 | **Knowledge-base documents** — uploaded style guides, translation guidelines, consultant notes, licensing material | Postgres `knowledge_docs` (metadata, `extracted_text`, section tree), R2 `aquilla-snapshots` (the original file) | A tenant's own reference material, uploaded whole. Two properties make it more than a file store: the text is *retrieved* — `searchKnowledge` and the style-rule extractor feed it back into the project's drafting guidance — and a project doc **replicates** down the live inheritance chain (`propagateKnowledgeDocs`), copying row and blob into projects that can belong to other orgs, to a depth of 16. Since OPS-58 (`docs/OPSEC-REVIEW-2026-11-23.md`) an un-elevated platform admin can no longer plant, destroy or re-index one: all six writes across the project and org routers had floors (500 / 600) that the platform contribution's 700 satisfied by definition, and the DELETE destroys the R2 original with no trash and no undo. The **reads stay open** to an un-elevated operator by the AQU-2003 rule, including `/:docId/original`, which serves the uploaded file whole — 11-23 flags that as the read surface least comfortable under that rule. Since OPS-59 a tenant's delete actually reaches the downstream copies; before it, the `knowledgeDocCopies` bookkeeping write had been failing on a type error since the feature shipped, so deleted documents persisted indefinitely in other orgs' projects. No `admin-audit` row is written on any of these paths. |

---

## 2. Threat actors and motives

| Actor | Motive | Realistic capability |
|---|---|---|
| **Opportunistic credential harvesters** | Resale, LLM-spend theft | Continuously scrape public GitHub, npm, and CI logs for D1/D4 patterns. Zero targeting cost; this is the highest-*likelihood* actor by a wide margin. |
| **State or para-state actors in restricted-access regions** | Identify and disrupt translation work and the people doing it | Interested in D2+D3 — specifically the *linkage*, not the text. Would target an account, a laptop, or an invite link rather than the crypto. Lowest likelihood, by far the highest impact: this is the threat where a leak is measured in personal safety, not dollars. |
| **Over-scoped insiders and agents** | Usually accident, not malice | Org members and PAT-bearing external agents already hold legitimate access to D2/D3. The exposure is *breadth* — a PAT scoped wider than the job needed. |
| **Supply-chain attackers** | Anything downstream | npm dependencies and GitHub Actions run with repo/CI credentials. See §3 V6. |
| **Phishers targeting maintainers** | Cloudflare / Neon / GitHub console access | A maintainer's session is equivalent to D1+D4 in one step, bypassing every control in this repo. Highest likelihood among the "targeted" actors. |

The second and fifth rows are why this review treats routine/activity metadata (D3)
as sensitive rather than as telemetry.

---

## 3. Vulnerabilities

### V1 — Sync auth bypass had no fail-closed guard — **FIXED IN THIS CHANGE** [FACT]

`ALLOW_UNAUTHENTICATED="true"` skipped sync-token JWT verification entirely for
`ProjectSync` WebSocket connections (`sync-worker/src/project-do.ts` `/connect`).
The only thing preventing it from being set on a deployed Worker was a comment in
`sync-worker/wrangler.toml:96` — and the flag is settable after the fact via
`wrangler secret put`, which no config review or deploy diff would catch. A
deployed Worker with it set would have let any unauthenticated client join any
project's realtime session: presence roster (D3), event stream, focus-lock
leases.

The existing `deploymentEnvironmentError` guard did not check it, and only fires
on the two first-party API hostnames — so a `*.workers.dev` alias or PR preview
was outside it entirely.

**Fixed:** `unauthenticatedBypassError` (`sync-worker/src/environment-guard.ts`)
503s the Worker when the flag is set in a deployed `ENVIRONMENT`, keyed on the
environment label rather than the hostname so previews are covered. The DO
re-checks at the authorization decision point rather than trusting the entry
point. Local dev (`ENVIRONMENT="local"`) and the E2E stack (no `[vars]` block)
are unaffected.

### V2 — No HTTP security headers on the web surface — **FIXED IN THIS CHANGE** [FACT]

The June audit's SEC-6 flagged the missing CSP. The Tauri shell has since gained
a real policy (`src-tauri/tauri.conf.json`), but the web app had **no** security
headers at all: no CSP, no HSTS, no `nosniff`, no framing policy, no
`Referrer-Policy`. That left `/join/:token` and `/join-org/:token` — URLs whose
path *is* a bearer token (D5) — relying on browser defaults not to forward the
path in a `Referer`, and left an app full of one-click irreversible actions
(archive project, remove member, apply agent changeset) framable by anyone.

**Fixed — superseded at merge by the parallel OPSEC review already on `dev`**
(docs/OPSEC-REVIEW-2026-08-10.md, OPS-1/OPS-7): this branch's original
`worker/security-headers.ts` was replaced by dev's fuller implementation, which
applies `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
`X-Frame-Options: SAMEORIGIN` + an *enforced* CSP subset (`object-src 'none'`,
`base-uri`, `frame-ancestors 'self'`, `form-action`), a full CSP in
report-only, `Permissions-Policy` (microphone kept), and HSTS. Crucially, dev's
version corrected a coverage assumption this section originally made: the
Worker serves `/` and nothing else — `not_found_handling` makes the asset
router answer deep links with index.html itself — so `public/_headers` carries
the majority of the coverage, with a parity test binding the two header sets.

**Still open:** promoting the report-only CSP directives (script-src etc.) into
the enforced set as each comes back clean. Until then, SEC-6's core point — one
XSS yields a 30-day token plus the user's vendor API keys — stands.

### V3 — Invite tokens written to the browser console — **FIXED IN THIS CHANGE** [FACT]

`src/lib/sync/invites.ts:325` logged the full invite token on a failed revoke.
PostHog is initialised app-wide with session recording on
(`src/lib/posthog.ts`); its config comment correctly reasons that "passwords,
emails, invite tokens all enter through inputs" and are therefore masked — but a
token printed to `console` isn't an input and isn't masked. Console capture is a
server-side PostHog project setting, so whether this reached the third party
depends on config outside this repo. **JUDGMENT** on exposure; **FACT** that a
live credential was being written to an unmasked sink.

**Fixed:** logs a 6-character fingerprint instead.

### V4 — The SPA Worker's tests never ran — **FIXED IN THIS CHANGE** [FACT]

`worker/**` is excluded from the root `pnpm test` run (`vite.config.ts:206`)
like every other Worker package — but unlike the others, no CI job or hook ever
invoked it. Consequence, and the proof it mattered: the `wrangler.toml`
deployment-config contract test had been **failing** since the AQU-799 staging
retirement (`7c2c3b55`) and nobody knew. That test exists specifically to catch
routing regressions that unit tests can't see.

This is a control-effectiveness failure, not a bug: the check existed, was
well-designed, and was worth nothing because nothing ran it.

A second instance surfaced while verifying this change: the production case in
`scripts/verify-live-environment.test.ts` passed a retired `staging.aquilla.app`
origin to its fetch mock, so it threw `unexpected URL` instead of asserting
anything — leaving the deploy verifier's production path untested. `pnpm test`
was red on `dev` because of it (reproduced by stashing this change and running
the file at `HEAD`). Both instances are downstream of the same AQU-799 staging
retirement.

**Fixed:** `pnpm run test:worker` + a `web-worker-tests` CI job; both stale
assertions corrected.

### V4a — GitHub Actions is not currently producing meaningful results [FACT observation / cause UNVERIFIED]

Noticed while checking this change's own CI, and it matters here because it is
the delivery mechanism for every control in §5: **no CI run has produced a
usable result on any branch today.** As of 2026-08-06, every `CI` workflow run
across `dev` and all feature branches concluded `failure`, with the individual
jobs failing 2–10 seconds after start — far too fast to have run `pnpm lint` or
`pnpm test` — and their logs returning HTTP 404. The run opened for this change
did not appear at all.

Jobs that fail before executing anything, plus unavailable logs, point at the
Actions environment (quota, billing, or runner availability) rather than at repo
content. **The cause is not verified from here and should not be assumed.** What
is verifiable and worth acting on: a required check that fails in two seconds
for infrastructure reasons is indistinguishable, at the branch-protection layer,
from one that passed — so for as long as this persists, "CI is green" means
nothing, including for the credential scan added in V5.

**Not fixed here** — it is an Actions/org-level issue, not a code change. It is
the first thing to resolve, because it gates whether anything else in §5 is
actually enforced.

**Update (2026-09-09, AQU-1219): validation runs before push.** Cloudflare
Workers Builds now compiles previews only. `.husky/pre-push` runs
`pnpm scan:secrets` before the existing commit-based affected E2E gate. `ci.yml` runs the same secret scan, plus lint and unit tests, on every pull request into `dev`.
A green preview check confirms compilation, not security or functional testing.
Local hooks can be bypassed; API-created commits do not execute them. QA reviews
published previews under this explicitly chosen policy.

### V5 — No credential scanning in the toolchain — **FIXED IN THIS CHANGE** [FACT]

The June audit's S6 hand-scanned 1,655 files and found the tree clean; an
independent scan for this review agrees (no vendor-prefixed keys, PEM blocks, or
passworded connection strings in any tracked file; `.env*` and `**/.dev.vars` are
gitignored; CI uses `${{ secrets.* }}` throughout; no `pull_request_target`).
But "clean when a human last looked" is not a control — nothing prevented the
next paste. Against the highest-likelihood actor in §2, this was the gap.

**Fixed:** `pnpm run scan:secrets` (`scripts/secret-scan.ts`), wired into the
`lint` CI job so it sits behind an existing required check rather than an
optional one. Deliberately narrow — vendor-prefixed keys and unmistakable
structures only — because a noisy scanner gets bypassed within a week.

### V6 — Dependency vulnerabilities [FACT versions / JUDGMENT exploitability]

`pnpm audit --prod`: 9 advisories (1 critical, 4 high, 4 moderate).

- **`tar` ≤7.5.20** (1 critical + 1 high + 3 moderate) — reached only via
  `kokoro-js → @huggingface/transformers → onnxruntime-node`. All are
  parse/decompression DoS against a process that reads a tar; the browser build
  doesn't take that path. Transitive, so it needs an upstream bump or an override.
- **`sharp` <0.35.0** (high, libvips CVEs) — build/scripts-time image handling.
- **`adm-zip` <0.6.0** (high) — crafted-ZIP memory blowup, tooling path.
- **`react-router` <8.3.0** (high) — the advisory is RSC-mode CSRF; this is a
  client-rendered SPA with no RSC, so **likely not exploitable here** (same
  reasoning the June audit applied to the earlier turbo-stream advisory).

Since June: `onnxruntime-web` was repinned from a nightly dev build to stable
`1.27.0`, and sync-worker's `hono` floor moved to `^4.12.33`. auth-worker still
*declared* `^4.12.14` — below the JWT-validation advisory floor from SEC-7 — and
was only patched by lockfile resolution (4.12.25). Raised to `^4.12.21` here so
a fresh resolve can't land on a vulnerable version.

### V7 — Signing keys still shared between production and development [FACT]

SEC-1, unchanged. `auth-worker/wrangler.toml:256` still documents it as
intentional: "Same SECRET_KEY + SYNC_SECRET_KEY as prod so tokens minted against
dev still verify against prod workers during cross-env testing."

This is the single highest-leverage item left. It means the development
environment — looser controls, and per V1 the environment where auth-bypass
flags plausibly get set — holds a key that mints production credentials, and it
removes any ability to rotate one environment independently. Every other control
in this document is downstream of D1 staying secret.

Not fixed here: splitting the keys is a coordinated secret-rotation and
cross-environment-testing change, not a code edit.

### V8 — 30-day access tokens [FACT, partially mitigated]

`ACCESS_TOKEN_EXPIRE_MINUTES = "43200"` in all four wrangler profiles. SEC-2's
"no revocation path" has since been addressed — `auth-worker/src/utils/token-revocation.ts`
adds a `jti` denylist for server-side logout — but tokens minted before that
change carry no `jti` and cannot be revoked individually, and the 30-day window
itself is unchanged. Combined with script-readable client storage (SEC-6), a
single XSS still yields a month of access.

### V9 — Invite tokens travel in URL paths [FACT structure / JUDGMENT impact]

`/join/:token` and `/join-org/:token` put a bearer credential in a URL. URLs land
in browser history, chat-app link previews, and any intermediary that logs paths.
The mitigations already in place are good — `worker/index.ts` deliberately serves
generic invite unfurl copy so no org/project/inviter name reaches link scrapers
(AQU-471), and V2 now pins `Referrer-Policy`. The residual risk is a token
forwarded in a screenshot or a pasted URL, which is a user-behaviour problem, not
a code one. See §5.

**Update (2026-09-14, OPS-29):** those mitigations did not cover our *own*
outbound analytics — PostHog exported these URLs verbatim in `$current_url`,
in the persisted `$initial_*` person properties, and in the session replay's
rrweb `href`. Now redacted at the event boundary
(`src/lib/analytics-redaction.ts`); see `docs/OPSEC-REVIEW-2026-09-14.md`. That
pass also extends this row to the three token-bearing routes that post-date it:
`/link/:token`, `/reset-password?token=` and `/verify-email?token=`.

---

## 4. Risk assessment

Likelihood is over roughly the next year, assuming current practices.

| ID | Vulnerability | Likelihood | Impact | Risk | State |
|---|---|---|---|---|---|
| V7 | Prod/dev share signing keys | Low | **Critical** — mints any credential (D1) | **High** | Open |
| V5 | No credential scanning | Medium-High | High — a committed key is scraped in minutes | **High** | Fixed |
| V1 | Sync auth bypass unguarded | Low | High — full realtime read of D2/D3 | **Medium-High** | Fixed |
| V8 | 30-day tokens, partial revocation | Medium | High — one XSS ⇒ a month of access | **Medium-High** | Partial |
| V2 | No web security headers | Medium | Medium — clickjacking, referrer leak of D5 | **Medium** | Fixed (CSP still open) |
| V6 | Dependency CVEs | Medium | Low-Medium — DoS, build-time paths | **Medium** | Tracked |
| V4a | CI producing no meaningful result | Was certain; gate since moved | High — every automated control below is unenforced | **High** | Resolved (AQU-564 — PR gate moved to Workers Builds) |
| V4 | Tests not running / silently red | **Certain** (already happened, twice) | Medium — silent routing and deploy-verifier regressions | **Medium** | Fixed |
| V3 | Invite token in console | Low | Medium — one project's membership (D5) | **Low-Medium** | Fixed |
| V9 | Tokens in URL paths | Medium | Medium — scoped, expiring, revocable | **Low-Medium** | Mitigated |

Note the shape of this table: the highest-risk rows (V4a, V7, V5) are *not*
sophisticated attacks. One was broken automation, one a documented convenience
trade-off, one an absent routine check. That is the normal distribution of OPSEC
failure — and V4a having sat at the top is the point: a control that doesn't
run is worth exactly as much as one that was never written. (V4a has since been
resolved by AQU-564 — see its section above.)

---

## 5. Countermeasures

### Applied in this change

| Control | Where |
|---|---|
| Fail closed on the sync auth bypass in deployed environments | `sync-worker/src/environment-guard.ts`, `index.ts`, `project-do.ts` |
| Baseline HTTP security headers on the web surface | `worker/security-headers.ts` |
| Invite tokens fingerprinted, never logged whole | `src/lib/sync/invites.ts` |
| Credential scanning before push | `scripts/secret-scan.ts`; first command in `.husky/pre-push`; the pull-request `ci.yml` lint job |
| SPA Worker suite available for targeted/manual validation | `pnpm run test:worker`; the pull-request `ci.yml` `unit` job |
| auth-worker `hono` floor raised above the SEC-7 advisory | `auth-worker/package.json` |

Every one has a test. A control without a test is V4 waiting to happen again.

### Recommended next, in order

0. **Validation ownership (AQU-1219).** Local push hooks run automated checks;
   Cloudflare compiles previews for QA. Do not interpret its branch-protection
   check as evidence that tests or credential scanning ran.
1. **Split `SECRET_KEY` / `SYNC_SECRET_KEY` per environment (V7).** Highest
   leverage remaining. Replace cross-env token portability with a dev-only test
   fixture — the testing convenience it buys is not worth prod credentials
   living in the dev environment.
2. **Promote the web CSP to enforced (V2 remainder).** Dev's parallel review
   already ships the full policy in report-only alongside an enforced subset
   (`worker/security-headers.ts` + `public/_headers`); the remaining work is
   watching for violations and promoting directives into `ENFORCED_CSP` /
   `_headers` one at a time, then narrowing `connect-src` from `https:` to the
   real host list.
3. **Shorten the access-token TTL (V8).** 30 days is a deliberate choice made
   before revocation existed; now that `jti` denylisting works, a shorter TTL
   plus refresh is affordable.
4. **Add `overrides` for the transitive `tar` (V6)**, and re-audit on a schedule
   rather than during reviews like this one.
5. **Scope Agent-API PATs narrowly by default.** `db/shared/api-credentials.ts`
   supports org/project scoping and expiry; make the narrow choice the default
   in the minting UI rather than an option.

### Operator-side practices — confirm out of band

Not verifiable from this repo, and per §2 the likeliest single point of failure.
The Cloudflare, Neon, GitHub, and OpenRouter consoles collectively hold every
asset in §1, and none of this repo's controls apply to them.

- **Hardware-backed MFA (not SMS, not TOTP) on Cloudflare, GitHub, Neon,
  OpenRouter, and the Apple developer account.** Phishing-resistant MFA is the
  only control that survives the phisher in §2.
- **A password manager with unique credentials per service**, and no
  console credentials reused anywhere.
- **Compartmentalise the code-signing keys (D4).** `TAURI_SIGNING_PRIVATE_KEY`
  and the Apple/Windows certificates are the only assets here that let someone
  ship signed malicious software to users. They should not be reachable with the
  same session that reads a PR.
- **Configure required reviewers on the `desktop-release-signing` GitHub
  Environment (OPS-40).** `tauri-release.yml` now declares this Environment, but
  a declared Environment with no protection rules holds nothing — the reviewer
  requirement (and, ideally, a deployment tag policy scoping it to `v*`) is a repo
  setting this code cannot enable on its own.
- **Scope the `CLOUDFLARE_API_TOKEN` in CI** to the Workers/Pages it actually
  deploys, not account-wide.
- **Treat invite links as credentials (V9)** — never in a screenshot, a public
  channel, or a ticket. Prefer email invites, which are scoped to a recipient.
- **Least-privilege GitHub Actions.** No `pull_request_target` today (verified);
  keep it that way, since it hands fork-authored code the repo's secrets.

### Training

Two things, not a curriculum:

- **Phishing that targets consoles, not inboxes.** The realistic lure is a
  Cloudflare or GitHub "verify your account" page, not a Nigerian prince. Anyone
  with console access should have seen what that looks like.
- **What the product's data actually means (D2/D3).** Everyone touching this
  system should understand that for some projects the sensitive fact is *which
  language is being translated and by whom* — so a screenshot of a project list
  in a public support thread can matter more than the draft text in it.

---

## 6. Effectiveness of existing controls

Reviewed against what the June audit and the 2026-08-03 pen test put in place.

### Working, keep

- **`AuthorizedEvent` perimeter** (S2) — symbol-branded, ESLint-enforced,
  single construction site. Still the strongest thing in the codebase.
- **Parameterized SQL everywhere** (S1) — re-checked; the only interpolated SQL
  remains `DELETE FROM ${t.name}` over a hardcoded list in the `WRANGLER_LOCAL`-gated
  reset route.
- **PAT handling** (`db/shared/api-credentials.ts`) — SHA-256 hashed at rest,
  plaintext returned once, greppable `aqk_` tag so a leaked token is
  *recognizable*, display prefix that can't reconstruct the secret,
  throttled `last_used_at`. This is the model the rest of the system should follow.
- **Secret redaction where it exists** — agent-memory writes reject
  credential-shaped content (`auth-worker/src/lib/agent/memory-writes.ts`);
  org settings redact vendor keys on read (`auth-worker/src/routes/org-settings.ts`).
- **`WRANGLER_LOCAL` gating** of `/__dev__/*` and `/__test__/reset` — verified
  again: set only via CLI in `dev-stack.ts` / `e2e-up.ts`, never in a
  wrangler.toml or `.dev.vars.example`.
- **Deployment environment guards** — both workers fail closed when a
  first-party API hostname is served with another environment's bindings. V1
  extends this pattern rather than inventing a new one.
- **CORS** (S7) — `*` is correct for a cookie-less bearer API. Re-confirmed: no
  credentialed CORS, no origin reflection.
- **PostHog masking** — `maskAllInputs: true`, opt-out by default until consent.
  Sound. V3 was the gap it didn't cover.

### Needs adjustment

| Control | Problem | Action |
|---|---|---|
| `worker/` test suite | Existed, never ran, went red unnoticed (V4) | Fixed — spa lane of the Workers Builds gate |
| Root `unit` CI job | Was red on `dev` via a self-neutralising mock (V4) | Fixed |
| **CI as a whole** | Jobs fail in ~2s before running anything, so no check result is meaningful (V4a) | Resolved — AQU-564 moved the PR gate to Workers Builds; Actions is dispatch-only fallback |
| `wrangler.toml` comments as the only guard on `ALLOW_UNAUTHENTICATED` | A comment is not a control (V1) | Fixed — enforced in code |
| PostHog input masking | Doesn't cover console output (V3) | Fixed at the source; keep console capture off in the PostHog project |
| Environment separation | Explicitly defeated for signing keys (V7) | Open — recommendation #1 |
| Dependency hygiene | Audited only during reviews like this one (V6) | Schedule a recurring audit; add `overrides` for transitive `tar` |
| **0034 RLS backstop** | Cited by four passes as the layer that catches a mis-scoped query. Covers 21 of 55 project-scoped tables, was documented as nine, and no role that can evaluate its policies appears to be in the request path (OPS-38) | Coverage now measured (`scripts/rls-coverage.test.ts`) and documented (`db/postgres/RLS.md`). **Open:** confirm which Postgres role each environment's Hyperdrive uses and whether it is `BYPASSRLS`, then either finish the `app_runtime` grants and cut over with a soak, or stop counting RLS as a layer here |
| Agent `sql` escape hatch | Was a blocklist over the whole database whose only scoping requirement was textual (OPS-37) | Fixed — allowlist plus a structural scoping rewrite; drift-guarded against `schema.sql` and the prompt's schema card |
| Secret hygiene | Verified by hand in June, unenforced since (V5) | Fixed — `scan:secrets` in CI |
| **Platform-admin elevation census** | OPS-45 counted route modules that *resolve* a platform-winnable role; AQU-804 then moved three routers' authorization into a shared guard, where that method cannot see it, and the open ledger decayed in a day (OPS-50) | **Open:** turn the census into an assertion in `scripts/platform-elevation-coverage.test.ts` that fails when a new undecided module appears. 13 of 48 decide today |

### Regressed or unchanged since June

- **V7 / SEC-1** — unchanged, and now the top open item.
- **SEC-5** — `SYNC_SECRET_KEY` still doubles as a plaintext admin bearer with a
  non-constant-time compare. Not re-examined in depth here; still valid.
- **SEC-9, SEC-10, SEC-11** — not re-examined; assume open.

### Update 2026-10-16 (AQU-2003)

Cross-tenant *read* through the sync token was deliberately reopened at Viewer
level by agreement of Ryder and Matthew: a step-up code on every foreign project
made platform QA impractical. An un-elevated platform admin now mints a level 100
token (still `src: "platform"`); user-content writes are refused by the
sync-worker's role floors plus an explicit platform-view rule in
`events/authorize.ts`, and the step-up code re-mints at full level. The one
exception is the link-sync trigger, which any genuine Viewer can also fire and
which writes only server-authored mirror data. PAT minting, vendor keys and the sibling
fold keep their OPS-44 gate. Residual risk: a stolen non-elevated admin JWT can
read any tenant's project content. Detail: `docs/OPSEC-REVIEW-2026-10-12.md`,
"Update 2026-10-16".

---

_Re-run the mechanical parts of this review with: `pnpm run scan:secrets`,
`pnpm audit --prod`, `pnpm run test:worker`._
