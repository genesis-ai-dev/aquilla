# Operational Security Review — 2027-01-01 (Infrastructure & deployment)

_Continues the standing series. Most recent entry:
`docs/OPSEC-REVIEW-2026-12-31.md` (OPS-70). New findings continue the **OPS-n**
series at **OPS-71**._

**Scope for this pass: infrastructure & deployment** — the Friday theme in the
rotating cycle. A subagent mapped the surface first: workflows, Wrangler profiles,
deploy and preview scripts, response headers and CORS, shared-secret routes, the agent
sandbox, the Modal services, the Tauri shell, committed secrets and the supply chain.
Its candidates were re-read here before being accepted or dropped.

Three findings fixed. Six more are recorded for a human decision, with no code
change: each needs either a dashboard setting this repo cannot show, or a design
choice.

Every finding is labelled **FACT** (verified against a file or a test at this commit)
or **JUDGMENT** (reasoned inference).

---

## OPS-71 — Any production Agent API token worked on dev and on branch previews, past the dev access list — **FIXED** [FACT]

dev.aquilla.app runs untested code against a nightly copy of production data, so
AQU-2469 closed it to everyone but platform admins and the emails on the dev access
list. The check runs in `resolveSession` on the identity Worker. Its header comment
said the sync Worker was covered as well, because "it only accepts sync tokens".

That stopped being true when the Agent API landed. `/api/v1/external/*` and the MCP
server on the sync Worker take an `aqk_` credential and validate it themselves, by
hash, against `api_credentials` (`validateApiCredential` in
`db/shared/api-credentials.ts`). No session is involved, and nothing under
`sync-worker/src` read the list. The nightly refresh restores the whole dev branch
from production, and its scrub step (`scripts/neon-scrub-integrations.ts`) removes
integration connections only, so every production token hash is on dev each morning.

So anyone holding a production API token could read, and stage or commit changes to,
dev's copy of whatever their account reaches, through code that has not been
released, without being on the list. Branch previews read the same database and
behaved the same. Tenancy held: the caller got their own live role and nothing more.
What failed is the gate itself, whose purpose is to keep people off unreleased code
running on real data. **[JUDGMENT on severity: medium. No cross-tenant read.]**

**Fix.** `sync-worker/src/external/dev-access.ts` (`devAccessRefusal`) runs once at the
top of the sync Worker's fetch handler, ahead of every route, so a new external route
cannot skip it. Where `ENVIRONMENT` is `development` (the dev Worker and the
previews), a request carrying an `aqk_` bearer is refused with a 403 unless the
credential's owner is in `platform_admins` or on the list. It fails closed when the
KV binding is missing, the KV read fails or the owner lookup throws. An unknown token
is left to the route, which answers with its usual 401 and counts the attempt.
`DEV_ACCESS_LIST` is now bound on the development sync profile and on sync previews,
read-only in use.

Production, local dev and e2e are untouched, and no one sees a new step. People on
the list, and platform admins, keep using the Agent API on dev as before. The cost is
one extra indexed query per Agent API request on dev and previews.

One difference from the identity Worker: it also admits the `ADMIN_EMAILS` bootstrap
admins. The sync Worker has no such variable, so an admin who exists only there must
be on the list to use an API token on dev.

## OPS-72 — CODEOWNERS left out files with the same reach as the ones it covers — **FIXED** [FACT]

`.github/CODEOWNERS` asks for the owner's review on Wrangler profiles, workflows, the
sandbox Dockerfile and the runner scripts. It did not cover:

- `.github/actions/`, whose composite action runs inside those workflows with their
  secrets;
- `.github/CODEOWNERS` itself, so the list could be shortened without that review;
- `config/cloudflare-deployments.json` and `scripts/cloudflare-*.mjs`, which decide
  which Worker, database and bucket a deploy or a preview binds;
- `src-tauri/tauri.conf.json` (the desktop updater's public key and the CSP) and
  `src-tauri/capabilities/` (what the webview may ask the shell to do).

**Fix.** Those six paths are added. **[JUDGMENT: this only bites if branch protection
requires code-owner review, which the repo cannot show.]**

## OPS-73 — Secret hygiene gaps in `.gitignore` and the commit scanner — **FIXED** [FACT]

`.gitignore` named `.env`, `.env.signing` and `.env.backup` only, so `.env.production`
or `zapier/.env` would be picked up by `git add -A`; no key-file extension was ignored.
`scripts/secret-scan.ts` had no rule for four kinds of credential this project holds:
Stripe live and webhook secrets, the GitLab admin token, the Hugging Face token the
Modal services use, and the Discord webhook the monitor posts to.

**Fix.** `.gitignore` now ignores every dotenv variant except `.example` files, and
`*.pem`, `*.p8`, `*.p12`, `*.pfx`, `*.key`. No tracked file matches. The scanner has
four new rules with positive tests, and the tree scans clean.

---

## Reported, not changed

1. **Production secrets are resolvable by jobs outside any GitHub Environment.**
   [FACT on the workflows, JUDGMENT on impact] `risk-label.yml` runs on `pull_request`
   and passes `secrets.CLOUDFLARE_API_TOKEN` to three jobs that declare no
   `environment:`. A job without one can only resolve repo- or org-level secrets, so
   this token is not behind the `production` environment's branch rules, and anyone
   who can push a branch can edit that workflow on it and read the token. The earlier
   fix (AQU-2921) fetches the corpora before PR code runs, which protects the
   committed workflow, not an edited one. Mitigation: a separate R2-read-only token for
   the corpora, and the deploy token moved to environment scope. Dashboard work.
2. **Deploy jobs put every secret in every step.** [FACT] `release-deploy.yml` sets
   the Cloudflare token, the Neon password and API key, the release bot token and
   `DESKTOP_BUNDLE_SIGNING_KEY` at job level, then runs three `pnpm install` steps and
   the build. One compromised build dependency would hold the production database and
   the key that signs code for desktop apps. Mitigation: scope each secret to the step
   that uses it, and sign the bundle in its own job. Left alone because a mistake in
   the release workflow cannot be tested from here.
3. **The `plan-diff` gate runs PR code before the trusted comparison, in one job.**
   [FACT] In `risk-label.yml`, `pnpm install` and `pnpm vitest run scripts/release-`
   run the PR's code; the next step runs `gate-plan-diff.mjs` from
   `$RUNNER_TEMP/base`, a directory the same user can write. PR code could rewrite the
   base copy so the step reports `same`, and `post-gates` would post a passing
   `plan-diff`. Needs push access to the repo. Mitigation: run the base comparison in a
   job of its own that never installs or runs the PR's code.
4. **The hot-bundle channel accepts an older signed bundle.** [FACT]
   `stage_latest` in `src-tauri/src/hot_bundle/mod.rs` checks the signature, schema,
   shell floor and quarantine, then stages any version it does not already hold. The
   signed `created_at` is never compared. Whoever controls the manifest host could
   serve an old, validly signed manifest and return desktop clients to a build with a
   known flaw. They could not run code of their own. The spec allows older bundles
   after a rollback on purpose, so a fix needs a signed rollback marker: a design
   decision.
5. **The unnamed sync and identity Wrangler profiles bind production Hyperdrive and
   R2.** [FACT] `sync-worker/wrangler.toml` top level is named
   `aquilla-sync-worker-local`, has `workers_dev = true`, and binds Hyperdrive
   `69bc…e7cd` and `aquilla-snapshots`, the production ones. A bare `wrangler deploy`
   would not replace production, but it would put a second Worker on production data
   at a workers.dev address, with crons. `scheduledDeploymentEnvironmentError` returns
   null for `ENVIRONMENT = "local"`, so it would not stop the R2 sweep there. Secrets
   would be absent, so signed routes fail closed. Mitigation: placeholder ids at top
   level. Left alone because `pnpm dev` reads that profile and it could not be walked
   here.
6. **The Hetzner runner is persistent and registered at repo level.** [FACT on the
   scripts, JUDGMENT on exposure] `install-runners.sh` registers without `--ephemeral`
   and the CI user is in the `docker` group. The committed workflow is dispatch-only,
   but a pull request can add a workflow naming those labels; GitHub's fork-approval
   setting is then the only barrier, and state persists between jobs. Mitigation: an
   ephemeral runner, or a runner group limited to named workflows.

## Looked at and sound

Every third-party action is pinned to a commit. No attacker-controlled event text is
interpolated into a `run:` step. Deploy scripts spawn with argument arrays. CORS is
`*` with bearer-only auth and no credentials. Every shared-secret check compares in
constant time and refuses when its secret is unset. The agent sandbox has no network
and a fixed environment. No live credential is committed.
