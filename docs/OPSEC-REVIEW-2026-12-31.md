# Operational Security Review — 2026-12-31 (API security & data exposure)

_Continues the standing series. Most recent entry:
`docs/OPSEC-REVIEW-2026-12-28-injection.md` (OPS-68). New findings continue the
**OPS-n** series at **OPS-69**._

**Scope for this pass: API security & data exposure** — the Thursday theme in the
rotating cycle. The theme last ran on 2026-12-24 (`0d622dfc`), so this pass read what
reached `dev` since, and the surface that shipped just before it and has not had a
pass of its own: public Bible links (`sync-worker/src/published/`, on in all three
profiles of `sync-worker/wrangler.toml`), API-token expiry and reminders
(`auth-worker/src/routes/credentials.ts`), and the marketing seed. A subagent mapped
the route inventory of every worker first; its candidates were then re-read here
before being accepted or dropped.

Two findings, both fixed. Three more are recorded for a human decision, with no
code change.

Every finding is labelled **FACT** (verified against a file or a test at this commit)
or **JUDGMENT** (reasoned inference).

---

## OPS-69 — Anyone holding a public Bible link could start as many whole-link scans as they sent requests — **FIXED** [FACT on the behaviour, JUDGMENT on the load]

`GET /published/<token>/api/available_translations.json` and `…/<id>/books.json` need
no account: the link is the credential, and a link is made to be passed around. Both
answer with the "includes AI text that no person has reviewed" notice, which
`hasUnreviewedAi` works out by reading every target cell the link serves, joined to
its head event, with the payload matched as text and parsed.

Chapters reuse that answer for a minute and share one scan between concurrent
requests. The catalog and the book list ask again every time (`live`), on purpose, so
that a mark which moves no file revision is seen. But `live` skipped the sharing as
well as the reuse: `unreviewedAi` in `sync-worker/src/published/route.ts` started a new
scan per request, whatever was already running.

So N catalog requests sent together ran N scans of the whole link at once, against
the Postgres every tenant shares, from a caller with no account and nothing to
throttle on. For a whole-Bible link that is roughly 31,000 cells each.
**[JUDGMENT: the scan was not timed against production data; the count of scans is
the fact, and the test below pins it.]**

**Fix.** A `live` request now joins a scan that is already running and has not
answered. A scan that has not answered yet is as fresh as one started now, so nothing
a reader sees changes: the next request after it settles scans again, exactly as
before. Concurrent catalog requests on one link cost one scan per isolate at a time.

**What a user sees:** nothing.

**Test.** `published-route.test.ts`, "scans the link once for catalog requests sent
together, and afresh for the next one". It fails on the old code (`expected 2 to be 1`).

## OPS-70 — Two voice routes returned the voice forge's error body whole — **FIXED** [FACT]

`sync-worker/src/voice-convert.ts` put the forge's whole response text into its own
502/409, and `sync-worker/src/custom-voice.ts` returned it as the body. The forge is
our own Modal service; when it fails without catching, its body is a traceback, and
any project member could read it. `diarization.ts` already caps the same thing at 200
characters, and `auth-worker/src/routes/chat.ts` at 500.

**Fix.** Both keep the first 300 characters. The app matches on the
`voice conversion failed` prefix only (`src/lib/audio/ai-error.ts`), so its messages are
unchanged.

**Test.** `voice-convert.test.ts`, "passes on the start of the forge's error, never a
whole traceback".

---

## For a human decision — no code change

- [ ] **Public Bible reads have no rate limit.** After OPS-69 a public request still
  costs about eight light statements and, for a chapter, one upsert into
  `published_chapter_loads`. A per-IP floor through `enforceRateLimit` (`failMode:
  "open"`) would bound it, but the right number depends on how Seed Bible is used
  behind shared addresses (a classroom on one IP), which is a product call. A
  Cloudflare rate-limiting rule on `/sync/published/*` costs no code.
- [ ] **Audio bytes are readable by any project member who knows the id.**
  `GET /audio/:project/:file/:audioId` (`sync-worker/src/audio.ts`) checks the token's
  project and nothing else; PUT and DELETE also check file scopes, live membership and
  the lane read wall. File scopes limit writes only, everywhere, so that part is
  consistent. The lane wall is the gap: a member walled out of a language is never
  *shown* its audio ids (`cell-audio-read-route.ts` honours the wall), and an id is
  `audio-<cell>-<ms timestamp>-<9 base-36 chars from Math.random>`, so this is not
  reachable by guessing. It becomes reachable if an id leaks (a shared URL carrying
  `?t=`, an export). Checking the wall on GET means a database read per audio request,
  including range requests while scrubbing. **[JUDGMENT: low; worth doing only together
  with a cache for the lane answer.]**
- [ ] **`orgId` on a new API token is stored as typed.** `credentials.ts` checks the
  caller's role on `Number(orgId)` and stores the string, so `"01"` or `"1e0"` passes
  the check for org 1 and is stored as written. Every scope check compares strings
  exactly (`credentialAllowsOrganization`), so such a token reaches *less* than asked
  for, never more. Not a vulnerability; storing `String(numericOrgId)` would make the
  token work as its owner meant.

---

## Reviewed, no new finding

Each item was checked against the code at this commit.

- **Public Bible links, the rest of the route.** Token is 256 random bits, matched by
  a regex before any query; unknown, revoked and no-longer-allowed all answer the same
  404. Every public read re-checks the project's opt-in and the creator's current
  right to export. Only target text is selected. Management routes (`revoke`,
  `upgrade`, `loads`, `review`, `notes`) need a sync token and the export floor. The
  body of an unauthenticated POST is capped at 10 kB while it is read.
- **Notes imported from Seed Bible.** The record key format is pinned and the records
  server is a constant, so the caller chooses neither host nor record
  (`published/annotations.ts`). Anyone with a review link can write a note; the client
  reduces its HTML to text with DOMPurify and breaks `@[` so a note cannot mention a
  member (`src/lib/published/feedback.ts`).
- **API tokens.** List and "next expiry" return prefixes, never hashes, and are
  `private, no-store`. Acknowledge and dismiss are bound to the caller's `user_id` in
  the statement itself. Revoke answers the same 404 for someone else's id as for no
  id. Minting is throttled before scope resolution.
- **Marketing and dev seed, login bypass.** `/__marketing__/*`, `/__dev__/*` and
  `/__test__/*` are 404 unless `WRANGLER_LOCAL === "1"`; the variable is in no wrangler
  file, and `auth-worker/src/environment-guard.ts` refuses to serve a deployed host
  with it set.
- **Unhandled errors.** `auth-worker`'s `onError` returns a fixed string. A malformed
  id reaching a `uuid` column is a 500 with no driver text.
- **Platform console lists.** The new "validated" sort returns every matching row
  before it cuts the page; platform admin with step-up only.
- **Secrets in source.** No private secret in any `wrangler.toml` or tracked env file;
  only `.example` files are tracked.

Known and unchanged, not re-reported: `SYNC_SECRET_KEY` doubling as the inter-worker
bearer and the `ADMIN_SECRET` fallback (OPS-2 / SEC-1), script-readable token storage
(SEC-6), the Report-Only CSP.

Not read in this pass: per-handler authorization inside `orgs.ts`, `projects.ts`,
`contextual.ts` and `billing*.ts`; webhook signature checks; the aquifer and
parse-document proxies; `resource-worker/`.
