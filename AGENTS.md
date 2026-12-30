# AGENTS.md

Rules for any AI coding assistant working in this repo (Claude Code, Cursor, Copilot, Aider, etc.).

## CI — deploy build is the gating check

**`npm run build` (i.e. `tsc -b && vite build`) is the CI gate, not `tsc --noEmit`.** Do not revert the CI workflow to `--noEmit` — it misses project-reference / `erasableSyntaxOnly` errors that only `tsc -b` catches (see AQU-213 / AQU-219).

Run the type-check as `pnpm typecheck`, in scripts and workflows too. It is the same `tsc -b` under a 6 GiB heap; a bare `tsc -b` gets Node's default ceiling (about 4 GiB at best), which the app project (about 4.8 GB) fits only while GC keeps up, and when it stops fitting every PR's preview, the dev deploy and release-verify go red together.

Cloudflare PR previews use `pnpm build:workers-build`: `tsc -b && vite build`
plus environment/artifact checks. They run no tests, lint, or secret scans.
QA tests the published preview; its green check proves compilation only.

### What actually gates a pull request (AQU-1350)

An agent may merge its own pull request into `dev` when, at the current head
sha, the walk is **PASS**, the review agent has no proven unresolved finding,
and required checks are green. `ci.yml` is that check: lint (including
`i18n:check` and the secret scan), unit tests, worker tests, and
`pnpm neon:check`. The base is `dev`, the label is not `on hold`, and the
pull request is not stacked on an open parent. GitHub Actions does not click
merge, and auto-merge cannot read `on hold` or a stacked parent, so the agent
merges. (Two exceptions. `desktop-release-cut.yml` merges the version-bump pull
request it opened itself, and only when the diff is the four version files;
`docs/DESKTOP-RELEASES.md`. `i18n-fill.yml` merges the translation pull request
it opened itself, and only when the diff is generated locale catalogs;
`docs/decisions/0021-translations-are-filled-after-the-merge.md`.) A `FLAKY` or `BLOCKED` walk is a checker bug: fix the journey and walk
again. `walk-status.yml` reports the walk on the PR's head as the `qa-walk`
status (pending until a browser walk is posted at that head).
`scripts/release-plan.mjs` reads the same comment later, and since 2026-11-27
no walk verdict keeps a PR off the release line (`WALK_POLICY=fail-only` or
`strict` restores a hold; `docs/RELEASE-RISK-GATES.md` §7). What holds is a PR whose files touch a holding risk area
(`risk:*` labels, `docs/RELEASE-RISK-GATES.md`) until that area's gate check is
green on the PR's head or a person adds `release:approved`.

| Surface | Trigger | What it proves |
| --- | --- | --- |
| `Workers Builds: aquilla-web-preview` | every PR | compilation and the preview deploy. Still a required check. It does not run unit tests, lint, or the secret scan. |
| `.github/workflows/ci.yml` | every pull request to `dev`, and `workflow_dispatch` | lint, `i18n:check`, the secret scan, unit tests, worker tests, and `pnpm neon:check`. Required on `dev` once a run there is green. Typecheck, the Vite build, Tauri, and the IDML browser suite stay on `workflow_dispatch`. |
| Grok walk | comment on the PR, not a check | `PASS` at the head sha. `FLAKY` and `BLOCKED` are a checker bug; walk again. |
| Smart Jev (`<!-- aquilla-smart-tests -->`) | one Hetzner run of the release branch's current HEAD, after any pile-on | advisory since 2026-11-27: the deploy neither waits for it nor holds on a `FAIL` (`docs/RELEASE-RISK-GATES.md` §7). It does not run on pull requests. |
| Adversarial Jev | the 09:00 UTC nightly against deployed `dev`, and `workflow_dispatch`. No per-PR job since 2026-11-27 | the nightly files Leisure tickets. It does not affect the cut or the deploy. |
| `.github/workflows/e2e-hetzner.yml` | **`workflow_dispatch` only** | smoke/smart e2e on the self-hosted box |

**UI text is translated after the merge (AQU-2792).** A pull request adds the English
message and its context notes, and leaves the locale catalogs alone. `i18n:check` reads
the branch's English (context notes, retired words) and does not fail on a string that is
not translated yet. When the pull request reaches `dev`, `.github/workflows/i18n-fill.yml`
translates what is new or reworded into every locale (`pnpm i18n:fill`) and lands it as a
catalog-only pull request of its own. Do not translate in a feature branch, and never
grow `src/lib/i18n/translation-baseline.json` by hand. `pnpm i18n:coverage` says whether
`dev` is fully translated. The full workflow is in `docs/I18N-CONTEXT-CATALOG.md`, under
"Translation coverage".

Branch protection requires the `ci.yml` jobs that always report a status
(`lint`, `unit`, `schema-migrations`, `auth-worker-tests`, `sync-worker-tests`,
`agent-worker-tests`) and the Cloudflare preview. `unit` aggregates the three
`unit (shard N/3)` matrix jobs that split the root Vitest suite (AQU-1991); its
name is what protection pins. `sync-worker-tests` and `auth-worker-tests`
aggregate their own shards the same way (three and two), and those shards run
only when that worker changed. Admins are exempt
(`enforce_admins` is false). The gate only works if that account does not merge
around a red check.

The nightly Neon refresh has not restored dev since 2026-09-29: `NEON_API_KEY`
was missing until 2026-10-15 and the value stored since is rejected by the Neon
API (HTTP 401), and the green run beside the failure is the other cron skipping.
The job now proves the key read-only before restoring (`NEON_REFRESH_PREFLIGHT_ONLY=1
pnpm neon:refresh:dev`, or the workflow's `preflight_only` input). This gate does
not apply migrations, and it does not repair that job.

`HARNESS UNAVAILABLE` on a release HEAD is a runner problem. It does not hold
the deploy, and it is not a product finding.

## Testing — non-negotiable

Keep test coverage synchronized with behavior without running the entire suite after every coding step.

`pnpm test` is a merge check. Write the smallest test that locks the behavior:

- Extend the test file that already covers the path. Add a new file only when nothing covers that path.
- One new test for the bug or the contract. A checker with many inputs is one table-driven test, not one `it` per input.
- A test that only locks a sentence of copy, a class name, or the string just typed does not get added.
- The pull request that changes the behavior updates the old test in the same pull request.

1. **During implementation, run the directly affected tests.** Run the nearest unit/integration/worker tests and the specific smoke spec(s) covering the changed journey. Use `npx tsx scripts/e2e-up.ts -- <spec>` for targeted smoke coverage. Do not rerun the complete smoke suite after every prompt or incremental edit.
2. **Use the proportional E2E gates.** During implementation, run the directly affected specs. The pre-push hook runs `pnpm scan:secrets`, then `pnpm test:e2e:affected`, which derives a small browser suite from the commits being pushed. The complete `npm run test:e2e:smoke` suite remains the merge/deploy/release gate; do not substitute the affected suite at that boundary.
3. **Smoke is for cross-layer product lies only.** A change gets a new `*.smoke.spec.ts` only when all of these are true: (a) a user can lose data, access, or a committed artifact if it breaks; (b) the assertion crosses at least two of SPA, auth-worker, sync-worker, Postgres, R2, or a second browser context; (c) no existing smoke journey already covers that contract — extend that file instead. Otherwise cover the change with Vitest/RTL (`src/**/*.test.tsx`) or a worker unit test. Do not add a Playwright smoke for toggles, dialogs, empty states, keyboard chrome, or single-component UI.
4. **If your change touches a journey in `e2e/JOURNEYS.md`, extend that spec (or its RTL counterpart).** New cross-layer journeys get a new JOURNEYS row and a new smoke file. UI-only journeys get RTL coverage and a short “covered in RTL” note — not a new smoke file.
5. **Changed behavior means changed tests at the right level.** If a feature, UI flow, label, role, selector, route, validation rule, or loading state changes, update the matching RTL test or smoke/page object in the same change. A stale test is a product bug. Prefer deleting a redundant smoke after RTL exists over parking it as non-smoke.
6. **Do not leave smoke specs testing removed UI.** If the old journey no longer exists, rewrite the remaining smoke around the replacement cross-layer contract, move UI-only coverage to RTL, or remove the smoke only when `e2e/JOURNEYS.md` records that the journey was intentionally retired or moved to RTL.
7. **Investigate before changing a failing test.** Check the implementation, relevant commits/issues/specs, and the intended user journey before classifying a failure. Fix the product when behavior regressed; update the test only when the intended behavior genuinely changed. Never delete, skip, broaden, or weaken an assertion merely to make CI pass.
8. **Reuse helpers** in `e2e/helpers/page-objects/`. Do not duplicate selectors. If no page object fits, add one or update the existing one as part of the feature.
9. Tests run against **local `wrangler dev` instances** of `auth-worker` and `sync-worker`, backed by a local Postgres on `127.0.0.1:5432`. Docker (container `aquilla-dev-pg`) is the convenient way to get one, **not a prerequisite** — with no Docker daemon, `eval "$(bash scripts/e2e-pg-native.sh)"` provisions a native cluster and `scripts/e2e-up.ts` resets through `psql` instead (AQU-1820). "No Docker, cannot run the suite" is not a valid blocker. See `e2e/README.md` → Prerequisites.
10. **Wait for state, never elapsed time.** Smoke specs and shared page objects must not use `page.waitForTimeout()` or `networkidle` as application-readiness signals. Wait for the responsible response, URL, accessible UI state, or poll an authoritative API. Required assertions must not be hidden behind `.catch(() => false)` or optional early returns. `scripts/e2e-determinism.test.ts` enforces these rules and is an automatic prerequisite of every standard E2E command.
11. **A retry is diagnostic, not a pass.** The gating config runs with zero retries. Long tests emit heartbeats, have a 60-second default test ceiling, and the suite has a 30-minute ceiling. Required asynchronous state uses the shared 10-second assertion timeout. Cold application/editor hydration and multi-service workflows use a justified 30-second readiness watchdog while still waiting on observable state; do not force those through the shorter interaction budget. Do not add a shorter local timeout that makes success depend on machine speed. Immediate synchronous probes are allowed only for genuine UI branches, must not make required behavior optional, and should carry a brief reason when the distinction is not obvious. Never use `test.skip`, `test.fixme`, or an early return because a state was slow to appear; skips/fixmes are only for a documented product gap and must cite its issue.
12. **Test contracts across boundaries, not only each layer in isolation.** When changing a shared type, payload, validation rule, parser result, API contract, persistence shape, or other producer/consumer invariant, trace every producer and consumer. Add at least one test that passes a real producer's output through the immediate consumer. A parser test plus a synthetic validator test does not cover their composition.
13. **A regression needs a test at the level where it escaped.** If unit tests passed but integration or smoke testing found the bug, add or update a regression test at that integration/smoke boundary in addition to any narrower unit test. Reproduce the actual data shape that failed; do not substitute a hand-built fixture that omits relevant fields.
14. **Import changes require representation and commit-path coverage.** For every affected import representation, test both preparation/parsing and the complete commit path (`prepare/parse → normalize → emit/reconcile → source artifact upload`). Cover each affected class: original text, original bytes, converted source (for example USX→USFM), and multi-member/container imports. Run the specific import smoke spec(s) for every affected format or shared importer invariant before declaring the work complete.
15. **Machine speed must not decide correctness in any suite.** Unit, integration, worker, and E2E tests must wait for observable completion rather than elapsed time, and a slow result must never be skipped or treated as optional. Timeouts are stall watchdogs: keep them generous enough for supported slower machines, fail with useful diagnostics when they expire, and do not shorten them merely to speed up feedback. Resource-heavy suites must cap concurrency with settings supported by the installed runner version so they cannot exhaust a smaller machine.
16. **Record the test-impact analysis before completion.** In the final work summary, name the changed contract or journey, its producers and consumers, the regression test added or updated, and the targeted commands actually run. If no test changed, state why existing coverage exercises the exact changed path; proximity alone is not evidence. When adding a new product area, update `scripts/lib/e2e-impact.ts` so its sentinel is selected even before an exact journey spec changes.

Smoke tests are production guardrails for the ~25 cross-layer journeys in `e2e/JOURNEYS.md`. Shipping a persistence/collab/access/import contract change with a knowingly stale smoke is incomplete work. UI chrome belongs in Vitest/RTL. Pre-push runs `pnpm scan:secrets` then `pnpm test:e2e:affected` (not full smoke); full smoke is the merge/deploy/release gate. Test creation and targeted execution are not optional.

## Conventions

- Spec naming: `*.smoke.spec.ts` for the merge/deploy smoke gate (~25 true journeys, <2 min total budget); `*.spec.ts` for expensive full-suite journeys (format roundtrips, agent/autopilot, access lifecycle). Pre-push uses `test:e2e:affected`, which selects changed smoke files plus domain sentinels — not every click.
- Multi-user tests: import `{ test, expect } from "../../helpers/multi-user"`.
- Single-user tests: import from `@playwright/test` and call `resetBackend()` in your own `beforeEach`.
- Page objects: one class per surface, methods are user-intent verbs (`createProject`, `editCell`, not `clickButton1`).
- Selectors: prefer `getByRole`, `getByLabel`, then data attributes (`data-cell-id`); avoid CSS class selectors except for verifying a specific visual state (e.g. `text-emerald-500` for "validated").

## Out of scope for tests

- Snapshots (under redesign) — see Plan 2.
- Cross-browser. Chromium only for v1.
- Tauri shell — native-surface smoke suite at `e2e/tauri/smoke.spec.ts` (WebdriverIO +
  `@wdio/tauri-service` embedded provider, not Playwright/tauri-driver — see
  `docs/superpowers/plans/2026-04-30-e2e-framework-and-smoke.md` "Plan 3" for why). Runs in
  `tauri-release.yml` (release gate) and `tauri-build.yml` (PRs touching `src-tauri/**`), not a
  push gate. A browser walk reaches the desktop-only screens through the emulated shell,
  `e2e/desktop-shell/desktop-shell.js` (`e2e/journeys/PR-BOT.md`, "A desktop-only claim…"). A new
  Tauri command must be listed there as answered or native-only, or
  `src/lib/offline/desktop-shell.test.ts` fails.

## Project-level conventions

- Whenever a feature exists in both the VS Code extension and this app, mirror the extension's conventions. (See `~/.claude/projects/-Users-ryderwishart-prototypes-codex-web-app/memory/MEMORY.md`.)
- GitLab sync is transitional (legacy compat only). Don't build on top of it.
- The sync stack is event-sourced to Postgres (Neon via Hyperdrive): the client enqueues events in an IndexedDB outbox and flushes them asynchronously via `POST /events` (HTTP) with a per-file JWT. The sync-worker (`sync-worker/`) writes each event to the Postgres event log and projects it into the `cells`/`files` tables. A per-project `ProjectSync` Durable Object (one instance per project) handles presence, focus-lock leases, and real-time broadcast relay. Its sockets are hibernatable (AQU-1836): per-connection state rides each socket's attachment, the sweep is one alarm armed for the next real deadline, and the only state it keeps across an eviction is two DO-storage keys (focus leases, member-removed denylist) — never a Postgres or R2 write from inside the DO. R2 (`aquilla-snapshots`) stores blobs: media (audio recordings, generated voice), import source blobs, and agent artifacts — never event/projection state. Identity/permissions live in the in-repo `auth-worker/` (Hono, `aquilla-identity` worker, Neon Postgres). `frontier-server` is retired — do not reference it.

## Verifying UI changes — drive the app yourself

Do NOT punt to the user with "on your side: reload and click X." If you have Playwright MCP available (tools named `mcp__plugin_playwright_playwright__*`), drive the app yourself. The seeded dev stack exists specifically to make this loop tight.

Steps:

1. Confirm `pnpm dev` is running (port 5173 reachable). If not, start it in the background.
2. `browser_navigate http://127.0.0.1:5173/__dev/login` — calls the dev bypass, redirects to `/project/dev-project`. You are now logged in as user `dev` with OWNER on `Dev Org` and `dev-project`.
3. Navigate to the surface your change touches, interact with it, then `browser_snapshot` / `browser_take_screenshot` to confirm.

Only escalate to the human when:
- the change depends on real-data shapes the seed doesn't produce (large multi-file projects, specific cell/event histories),
- the bug only reproduces in their existing IDB state,
- the change is a multi-window/multi-user collab scenario (use the e2e harness instead — see `e2e/README.md`).

For the broader discipline, see the `verify` and `superpowers:verification-before-completion` skills. Project-specific glue lives in the `verify-dev-change` skill.

## Local dev — auth bypass

`pnpm dev` boots the identity worker with `WRANGLER_LOCAL=1`, which unlocks two routes on `auth-worker`:

- `POST /__dev__/seed` — idempotent upsert of user `dev` / org `Dev Org` / project `dev-project` (dev user is OWNER of both).
- `POST /__dev__/login` — runs seed, returns `{ access_token, username: "dev", user, org, project }`. Use this to sign in without typing a password.

The SignIn step renders a **"Dev login (skip auth)"** button when `import.meta.env.DEV` — clicking it calls `/__dev__/login` and stores the session like a real login. For agents driving the app via Playwright MCP, prefer the auto-login URL **`http://127.0.0.1:5173/__dev/login`** — it logs in and redirects to `/project/dev-project` in one navigate.

Both routes 404 unless `WRANGLER_LOCAL=1`; prod `wrangler.toml` never sets it. **Never set it on a deployed worker.** This used to say the blast radius was "log in as a user that doesn't exist in prod" — that is wrong (SEC-8): `/__dev__/login` runs the seed *before* minting the token, so it creates `dev`/`alice`/`bob` with password `dev` in whatever database is bound and then hands back a valid session. See [auth-worker/src/routes/dev-seed.ts](auth-worker/src/routes/dev-seed.ts) and [docs/OPSEC.md](docs/OPSEC.md).

For the E2E suite, prefer the existing `/__test__/reset` + alice/bob/carol helpers (`e2e/helpers/seed.ts`) — those give clean isolation per test. The `/__dev__/login` bypass is for manual browser dev and ad-hoc Playwright probes.

## Interaction performance — every action is instant or honestly in the background

A click that takes 800 ms is a defect, the same as a wrong value. The cause in this app is
never one slow function: it is **React commits per action × tree rendered per commit × work
done in render** (measured in AQU-2654; `docs/decisions/0013-interaction-cost-is-commits-times-tree.md`
has the numbers and the full list). When you write or review UI code, apply these — each one
is checkable in a diff without a profiler:

1. **One user action is one state transition.** Do not `setState` on both sides of an
   `await`, and do not let a store emit once per mutation of one event. Batch, then announce once.
2. **A write does not read back what it just wrote.** The write's response or its applied
   frame carries the result. The same `GET` from two subscribers is one shared read.
3. **No new state in `ProjectWorkspace.tsx` or `EditorTable.tsx`.** State lives in the
   smallest component that needs it, or in a store read through a selector.
   `scripts/perf/structure-ratchet.test.ts` fails when either file gains a `useState`.
4. **Closed is unmounted.** A dialog, popover, menu or tooltip that is not open renders
   nothing. One overlay per list, told which row it is for — never one per row.
5. **A list row's props are stable.** No object, array, map or closure built in the parent's
   render is passed to a memoized row.
6. **Render does not compile, parse, scan or sort.** No `new RegExp`, no walk over every cell
   or every glossary term in a component body or a per-keystroke handler. Cache on the identity
   of the inputs (by content, when callers build the input in render), or do it when the user asks.
7. **Long work is honest.** Anything that outlives the gesture that started it shows progress,
   shows completion, and fails loudly.

Measure with **`pnpm perf:interaction`** (`scripts/perf/README.md` → "Interaction benchmark").
It counts React commits, component renders and requests per action and enforces
`scripts/perf/interaction-budgets.json`. If your change touches the editor's commit, focus,
open or tab-return path, run it before and after and put the changed numbers in the PR. A
budget is lowered when a number improves and is not raised to make a change pass. The nightly
routine (`docs/routines/PERF-NIGHTLY.md`) runs it against `dev` and fixes what regressed.

## Slow-request logs — treat them as failures

`auth-worker`, `sync-worker` and `agent-worker` each log any request that takes
**≥ 5s**, even when it succeeds — as a `[slow-request]` console line locally and
a `slow: <METHOD> <path>` warn in PostHog Logs in production (AQU-1005:
only-error logging hid DB saturation for 90 minutes because the SPA aborts at
15s and an aborted request produces no server-side error). **Dev flow rule:** a
`[slow-request]` line in `pnpm dev` / e2e worker output is a defect to
investigate before shipping, not noise — find the query behind it (Neon
`pg_stat_statements` or an `EXPLAIN ANALYZE`) rather than raising the threshold.

**The one exception is `agent-worker`'s `POST /sessions/:id/exec`** (AQU-1021): a
multi-second run there is the contract, not a defect — callers get a 60s default
budget and may request up to `MAX_TIMEOUT_MS` (300s). Holding it to the 5s bar
would warn on every normal agent run and train devs to ignore the line, which is
the signal AQU-1005 exists to protect. So `/exec` warns only when it outlives
that 300s hard ceiling, which means the timeout race in `exec.ts` failed to fire.
Every other agent-worker route — including `/health` and bearer-auth rejections
— is on the shared 5s bar.

Slow requests already **route into PostHog** (OTLP log records, severity `warn`,
carrying `http.path` / `http.status` / `http.duration_ms`), so alerting is a
PostHog-side saved-query/alert on `slow:` records rather than more worker code.

## Issue workflow (Leisure — Aquilla team)

Bugs and tasks live in **Leisure** (key `AQU`, dashboard at `https://dash.aquilla.app`,
API at `https://aquilla-leisure.blue-darkness-7674.workers.dev`). **Never create or update
tickets in Linear — all tickets going forward live exclusively in Leisure.** Move issues
through the status pipeline as work progresses — keep the board honest so anyone (human or
agent) can see exactly where each issue stands.

**How agents talk to Leisure:**
- **Leisure MCP server** (configured in `.mcp.json` via `../leisure/leisure/mcp.mjs`):
  exposes `get_issue`, `list_issues`, `save_issue`, `save_comment`, `list_comments`,
  `get_next_issue`, `claim_issue`, `list_issue_statuses`, `list_issue_labels`, `list_projects`,
  `list_cycles`, `save_cycle`, `list_folders`, `save_folder`.
- **Leisure CLI** (`aq` or `node ../leisure/leisure/aq.mjs`): uses the shared Leisure API
  whenever `LEISURE_TOKEN` or `~/.local/share/leisure-example/device.token` is configured
  (`aq create`, `aq ticket update`, `aq ticket comment`, `aq brief`, `aq list`, `aq next`,
  `aq claim`).
- All tickets — both newly created Leisure tickets and historical `AQU-###` tickets — are
  editable directly in Leisure.

**Use the `/issue` slash command to drive this.** Whenever you're debugging, improving,
validating, or QA-testing in this repo, run it instead of touching the board by hand —
it resolves the issue's current status and does the next right transition:

- `/issue next` — claim the top `Todo` and start working it.
- `/issue AQU-123` — act on a specific issue from wherever it currently sits.
- `/issue debug "thing is broken"` — file a new bug in Leisure, then start it.
- `/issue improve "make X nicer"` — file a new improvement in Leisure, then start it.
- add `--deploy` to open the PR to `dev` and drive it to `Ready for QA` → merge → `Awaiting Deployment` after the fix.

The command (`.claude/commands/issue.md`) enforces the verification gate and the status
rules below.

### The spec is the source of truth

The behavior spec lives in a sibling repo, **`~/frontierrnd/aquilla-specs`**, and is the
source of truth. Leisure only tracks the *fix*; the spec records what the system should do.
So every issue carries a spec question:

- **Fix the code first, then reconcile the spec.** While fixing, your view of the correct
  behavior often changes — so the spec edit comes *after* the fix is verified, not before.
- **Document the corrected behavior as a regression guard** in the relevant
  `05-user-stories/<story>.md` (`Acceptance criteria` / `Error / edge cases`) and/or
  `04-features/<feature>.md`. Describe the *rule* ("the create form shows only fields for the
  selected shape"), not the specific code fix. Refactor/consolidate/append as the truth
  demands; bump `last-updated` + add a `revisions:` entry citing the `AQU-###`.
- If no spec change is needed, say so on the issue (cite the section you checked).
- The spec is currently **behind** the prototype (Neon/Hyperdrive backend; timeline- vs
  segment-ordered files). The Leisure project *"Bring aquilla-specs into line with prototype
  divergence"* tracks that catch-up — link it if your edit touches a diverged area.

### Agent-ready vs. human-in-the-loop (the pickup contract)

Whether an agent may pick an issue up is read off the **status**, with one veto: the
**`HITL` label/tag**. There are no `ready-for-agent`/`ready-for-human` labels.

- **`HITL` label = one initial agent attempt in `Todo`, then human-owned.** The label marks
  an issue that needs careful human review if automation cannot cleanly resolve it (held
  dependencies, production data, live partner projects, a security perimeter, or a decision).
  An unattempted `HITL` issue in `Todo` (no prior `Dispatched` / `In Progress` / `Fixed` /
  `Ready for QA` entry in `stateHistory`) gets one agent attempt. If the attempt cannot finish,
  stalls, needs a human decision, or its PR bounces back, it escalates to `Triage` for a human
  — agents never retry a previously attempted `HITL` issue or remove the `HITL` label.
  Removing the label is a human call. QA walk failure tickets (`[qa-walk-failure:pr-N]`) remain
  human-owned and are always skipped by agents.

- **`Triage` = the human queue, and the default birthplace of new issues.** Anything that
  needs a human *first* — an architectural or design decision, a review, external access, or
  hands-on human implementation — plus any un-vetted incoming issue. Leisure's `Triage` status
  sits *outside* the Backlog→Todo→… flow. **Agents never pick up a Triage issue.** **Every newly
  created issue — from `/issue debug|improve`, `/swarm` decomposition, scheduled routines, or
  any other automation — is created in `Triage`, never in `Todo`.** Exceptions:
  `to-issues` classifies each slice itself (filing **HITL** slices in `Triage` and **AFK**
  slices straight into `Todo`), and the weekly dependency audit (`scripts/audit-tickets.ts`)
  files directly into `Todo` (with `HITL` on held packages). `/triage`
  moves an issue out of `Triage` only once it is ready to pick up (→ `Todo`), keeping the
  `HITL` label if a human must review or take over on failure.
- **`Todo` = the pickup lane, for humans and agents alike.** Fully specified, acceptance
  criteria present, ready to pick up. Agents take non-`HITL` issues plus any unattempted `HITL`
  issue (one attempt; failure or bounceback escalates to `Triage`). Previously attempted `HITL`
  issues and `[qa-walk-failure:pr-N]` tickets wait for a person. This is the **only** queue
  `/issue next` and `/swarm` draw from — and
  issues enter it by human promotion (via `/triage` or an explicit human instruction), as a
  `to-issues` **AFK** slice, or via the weekly dependency audit (`scripts/audit-tickets.ts`).
  `Backlog` is agent-ready-but-deferred — promote it to `Todo` to enqueue it.

Category is orthogonal: tag every issue **`Bug`**, **`Feature`**, or **`Improvement`** (the
`/triage` category role).

Placement is orthogonal too. Every issue carries exactly one **`Area`** tag (`Editor`,
`Importing`, `Dashboard`, … — call `list_issue_labels` or `aq tags` for the live list)
and lives in one of two kinds of project. Work that V1 ships *with* goes in that area's
**`<Area> V1`** project; maintenance and general fixes that V1 ships *without* go in
**`Prototype Debugging`**. Agents default new issues to `Prototype Debugging`; promoting
one into a V1 project is a human call. The `Todo` queue is read across all projects.

**Every new Leisure issue follows one of the three standard structures** and passes the
matching category label in `labels` (via `save_issue` or `aq create --tag ...`):
- **Bug** (`Bug` label): `## Description`, `## Steps to Reproduce`, `## Expected Behavior`,
  `## Actual Behavior`, `## Acceptance Criteria`, `## Test Checklist`.
- **Feature** (`Feature` label): `## Summary`, `## Problem`, `## Acceptance Criteria`,
  `## Test Checklist`.
- **Task / Improvement** (`Improvement` label): `## Summary`, `## Context`,
  `## Acceptance Criteria`, `## Test Checklist`.

Always pass `status: "Triage"` (or `state: "Triage"`) explicitly on create — or `Todo` only
for a `to-issues` AFK slice — and **confirm the create response shows the status you intended**
(Leisure's default status is `Todo`, so omitting `status` would accidentally drop a ticket into
the pickup lane). **Agent-created issues are also left unassigned** — never pass `assignee`
*(exception: automated QA walk failure tickets created by `aquilla-bots` with the
`[qa-walk-failure:pr-N]` marker and `HITL` label are assigned to the developer associated
with the PR — the PR author, or the PR's ticket assignee for automation-opened PRs, falling
back to Matthew — per QA Walk Plan v4 Step 6)*. Leisure does not auto-assign on create; if an
assignee needs clearing, update with `assignee: null` (or `aq ticket update AQU-### --unassign`).

Status pipeline:

| Status | Meaning | Who/when |
| --- | --- | --- |
| **Triage** | Human queue — needs review/decision, or not yet vetted. **New issues are created here (except `to-issues` AFK slices); work awaiting a human decision lives here.** | agents NEVER pick up from here |
| **Backlog** | Captured & agent-ready, but deferred | promote to `Todo` to release it |
| **Todo** | Pickup lane for humans and agents — fully specified w/ acceptance criteria. Unattempted `HITL`-labelled issues get one agent attempt before escalating to `Triage`; previously attempted `HITL` issues wait for a human. Entered by human promotion, as a `to-issues` AFK slice, or via weekly dependency audit | the ONLY queue `/issue next` & `/swarm` pull from; agents skip previously attempted `HITL` and walk-failure tickets |
| **Dispatched** | Dev/AI has **begun work** on the task | set by the claim when you pick the issue up (rule 1), never by hand |
| **Fixed** | Fix committed on the ticket branch and verified locally; **not on `dev` yet** | set the moment the fix is committed |
| **Ready for QA** | PR open against **`dev`** with a bot walk **PASS** at its head sha | set when the walk passes |
| **Awaiting Deployment** | PR **merged into `dev`**; rides the next `release/YYYY/MM/DD[-NN]` cut | set when you merge |
| **Deployed** / **Done** | The commit is in a **production calver tag** (`YYYY.MM.DD.NN`) | set by whoever deploys the release, or after `/issue-audit` flags it |
| **Canceled** / **Duplicate** | invalid / superseded | as needed |

The lifecycle bot in `aquilla-bots` also moves a ticket as its pull request into `dev`
progresses, matching the ticket by the `AQU-###` in the PR title or branch: PR open → `Fixed`,
preview walk PASS → `Ready for QA`, merged and on `dev` → `Awaiting Deployment`, production
release → `Deployed`. It only moves a ticket forward, so a status you already set under rules
2 to 4 is left as it is. The statuses mean what the table says either way.

Rules:

1. **Pick up work from `Todo` by claiming it** — the `claim_issue` MCP tool or
   `aq claim AQU-###` (no id = the head of the queue). The claim moves the issue to
   **`Dispatched`** (work begun) in one guarded write; do not set that status yourself. It
   succeeds only while the ticket is still `Todo`, is not blocked, is not a walk-failure ticket,
   and (if tagged `HITL`) has not already been attempted once, so two
   agents can never both take the same ticket. With an id, a lost claim fails with a conflict
   that names the ticket's current status; without an id the result is
   `{ claimed: false, reason }`. **On a lost claim, pick another ticket — never force the
   status.** **Keep the existing assignee** — whoever held the issue in `Todo` owns it
   through the whole lifecycle, and the claim keeps it; never reassign it to yourself/the
   runner. Pass `assignee` (your name) only so an unassigned ticket shows who took it.
2. When the fix is committed on the ticket branch → **`Fixed`**.
3. Open the PR against **`dev`** (`main` is retired — never target it). When the PR bot walk
   is PASS at its head sha → **`Ready for QA`**.
4. Merge into `dev` when the conditions in `e2e/journeys/QA-BOT-REGIMEN.md` §1 hold →
   **`Awaiting Deployment`**. The deploy bot cuts `release/YYYY/MM/DD[-NN]` from `dev`; a
   person (Kieran or Matthew) deploys it, and `scripts/tag-release.sh` tags it. Don't set
   `Deployed`/`Done` until `git tag --contains <sha>` shows a calver tag. See
   `docs/DEPLOYMENT-ENVIRONMENTS.md` → "Cutting a release".
5. **Every commit must carry its `AQU-###`.** Leisure returns a suggested `gitBranchName`
   (`aqu-###-…`) on `get_issue` / `aq brief --json`, and the
   `prepare-commit-msg` hook auto-injects the ticket from a `…/aqu-###-…` branch (and warns
   when it can't derive one). The release plan and `/issue-audit` map the commits on a
   release branch back to tickets — a ticketless `fix`/`feat` commit is invisible to that process.
   `chore`/`docs`/`polish` commits may go ticketless.
6. **Hotfixes** are cherry-picked onto the release branch that was deployed, then redeployed
   (next `NN` in that date's tag series). The cherry-pick **still needs its `AQU-###`**.

### One ticket = one branch = one worktree

The failure mode to avoid: agents pile unrelated work onto whatever branch is checked
out, so a branch named for AQU-A ends up holding AQU-B commits **and** a junk drawer of
uncommitted changes spanning five concerns. That destroys the QA PR→ticket mapping and
makes the work impossible to review or revert cleanly.

- **Each ticket gets its own git worktree off live `origin/dev`** (PRs target `dev`), on the Leisure-suggested
  branch (`aqu-###-…` or `<user>/aqu-###-…`). Never share the main checkout between tickets; it is
  frequently dirty. Create it with `pnpm worktree:new <branch> [dir]`
  (`--base <ref>` overrides the start point, for example `--base origin/release/YYYY/MM/DD-NN` for a hotfix).
  The default directory is a sibling named for the ticket (`../aquilla-aqu-1234`).
- **Bare `git worktree add` plus a symlinked `node_modules` is not enough.**
  `core.hooksPath` is the relative `.husky/_`, which husky writes and git ignores, so a
  worktree that never ran `pnpm install` has no pre-commit, no prepare-commit-msg, and
  no pre-push — a push finishes with nothing tested. A `node_modules` symlink at the
  root, `sync-worker/`, or `auth-worker/` borrowed from another checkout tests that
  checkout's versions, and Vite will not serve files from outside the worktree, so e2e
  cannot load wa-sqlite. The Playwright chromium build for this lockfile may be missing
  too. `pnpm worktree:new` does the frozen installs and `pnpm exec playwright install chromium`.
- **An install that skipped husky leaves the hooks dead, silently.** `pnpm i
  --ignore-scripts` — the escape hatch when a package's postinstall cannot reach its
  download host — also skips `prepare`, so `core.hooksPath` is never set and every hook
  does nothing (AQU-2161). After any such install, run **`pnpm check:hooks`**: it exits
  non-zero and names the fix when the wiring is missing. `pnpm worktree:new` runs the same
  check itself. If it fails, `pnpm run prepare` arms them.
- **Start clean.** Before picking up a ticket, the working tree should be clean (or your
  changes stashed). Don't start AQU-B on top of AQU-A's uncommitted spillover.
- **Don't cross-commit.** A commit's `AQU-###` must match the branch's ticket. The
  `pre-commit` hook **warns** (never blocks) when the branch already holds commits for a
  different ticket — heed it and move the stray work to its own worktree.
- **Untangling after the fact is expensive and lossy** — prevention (isolation at pickup)
  is the whole game.
- **PRs follow the repo template.** GitHub only auto-fills `.github/pull_request_template.md`
  for PRs opened in its web UI — API-created PRs (agents, automated sessions, `curl`) get
  an empty body. When opening a PR, structure the title and body per that template and fill
  in every section, including the Test Checklist.

> **Reconcile drift:** run **`/issue-audit`** to cross-check the board against `origin/dev` and the
> newest production calver tag — it flags issues whose code shipped but whose status lagged,
> `Deployed`/`Done` issues with no traceable commit in prod, and commits that landed without a ticket. Read-only; never moves the board.

> **Pre-production** is `https://dev.aquilla.app` (API `api.dev.aquilla.app`), backed by
> the Neon `dev` branch. A push does not deploy it; an operator must explicitly deploy
> from a clean checkout at the current `origin/dev` commit.
> Staging was retired 2026-08-05; see [`docs/DEPLOYMENT-ENVIRONMENTS.md`](docs/DEPLOYMENT-ENVIRONMENTS.md).

## Useful slash commands

- `/e2e-add` — scaffold a new E2E spec from template (see `.claude/commands/e2e-add.md`).
