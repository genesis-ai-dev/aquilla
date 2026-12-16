# Operational Security Review — 2026-12-14

_Continues the standing series. Most recent entry: `docs/OPSEC-REVIEW-2026-12-07.md`.
New findings continue the **OPS-n** series at **OPS-64**._

**Scope for this pass: authentication & session management** — the Monday slot.

1. **Two concurrent pen-test passes landed since 12-07, neither on this file,
   and one of them maintained this series' instrument.** [FACT] `df6c5403`
   (12-08, "[Pen test] Authorization: agent-knowledge writes need elevation for
   platform power", AQU-2885) gated the agent-memory, scene-briefs, style-rules
   and agent-artifacts writes, and `633b88bb` (AQU-2935) re-checked membership
   live on sync-worker write routes. Neither wrote a review document — the
   eighteenth and nineteenth such passes — but **AQU-2885 promoted its four
   modules in `scripts/platform-elevation-coverage.test.ts` and moved the tally
   to "35 of 60" itself.** That is new, and it is the collision-avoidance
   mechanism 11-23 introduced doing more than avoiding collisions: a pass
   outside this series now reads and updates the ledger. It also left behind
   the helper this pass reuses,
   `auth-worker/src/services/elevation-gate.ts::resolveProjectWriteRole`.
   `ai-smart-edits.ts` was untouched by all of it — last written by `7021ed11`,
   a platform-admin model pin.

2. **The handed-forward queue was wrong again, but for the first time in four
   weeks it was not a miscount.** OPS-58 found 6 writes where "2" was recorded,
   OPS-60 found 13 where four invisible routers were recorded as nothing, and
   OPS-62 found 7 where "1" was recorded. OPS-62 then re-counted this head by
   grep and said "THREE POSTs" — which is **right**. What was wrong was the
   classification of those three, in two ways, and both errors pointed the same
   direction: they made the finding look *smaller* than it is.

   * *"`/suggest` and `/feedback` sit at ROLE.VIEWER (100), so platform power
     is not even needed to be admitted."* [FACT] False. An operator holds no
     genuine grant at all on a tenant project, so without the platform
     contribution `resolveProjectRole` answers **null** and both routes refuse
     on `!role`. At a Viewer floor platform power is not redundant — it is the
     only thing that admits them. A low floor does not shrink this finding.
   * *"two of them (`/suggest`, `/llm`) are paid model calls."* [FACT] True of
     the calls, wrong about who pays. `/suggest`'s Jev call is pinned,
     platform-paid and deliberately outside the credit guard — the router's own
     header says so — and bounded by a window keyed on the **caller's** id, so
     an operator spends fractions of a cent of *ours* against *their own* cap.
     `/llm` is billed to the org read off the **project**. Only one of the two
     spends a tenant's money, and the arc's "spends the tenant's money" framing
     applies to that one alone.

3. **The real result of this pass is not the head; it is what the head's fix
   grepped up.** [FACT] OPS-64's fix is a one-line resolver swap. Grepping for
   its exact shape — `SELECT org_id FROM projects` feeding
   `auth-worker/src/lib/billing/paid-call.ts::admitPaidCall` or `creditGuard`,
   with the floor resolved by bare `resolveProjectRole` — matched **seven more
   route modules at this commit**. One of them,
   `auth-worker/src/routes/ai-transcript-cleanup.ts`, was a line-for-line copy
   of the `/llm` preamble and is closed here. The other five are named,
   measured, and handed forward in the ledger with the reason each needs its own
   judgment rather than the same swap. **[JUDGMENT** that this is a class of
   defect rather than six coincidences: every paid AI rail in this worker reads
   the payer off the project and the authority off a resolver that hands
   platform operators 700, so the two facts meet in every one of them.**]**

4. **This pass gates the first write in the arc that sits at a VIEWER floor.**
   [FACT] Every elevation gate this series has placed so far guarded a floor of
   CONTRIBUTOR or above, which made "the floor" a serviceable proxy for "is
   this a write". `POST /feedback` breaks that proxy, and the AQU-2885 helper
   it reuses encodes the old assumption in its own sibling:
   `routes/style-rules.ts` resolves the write role only when `floor >
   ROLE.VIEWER`. That is correct *there* (its Viewer floors are GETs) and would
   have been wrong here.

Every finding is labelled **FACT** (verified against a file:line or reproduced
at this commit) or **JUDGMENT** (reasoned inference). No survey agent was used.

---

## Findings

### OPS-64 — Both smart-edits writes are satisfied by un-elevated platform-admin power on every project on the platform: the feedback row that steers what a tenant's translators are shown next, at a VIEWER floor, and the paid LLM call billed to the tenant's own org — **FIXED** [FACT]

**The mechanism, in one line.** `resolveProjectRole` pushes
`{ source: "platform", level: 700 }` for every platform operator
(`auth-worker/src/services/project-permissions.ts`), and both floors this
router uses for its writes are below it:

| Route | Floor | Pre-fix, as an un-elevated operator on a tenant project |
|---|---|---|
| `POST /api/v1/ai/smart-edits/feedback` | `ROLE.VIEWER` (100) | **200** — row written to `smart_edit_feedback`, `user_id` = the operator |
| `POST /api/v1/ai/smart-edits/llm` | `ROLE.CONTRIBUTOR` (400) | **200** — paid OpenRouter call, billed to the project's org |
| `POST /api/v1/ai/transcript-cleanup` | `ROLE.CONTRIBUTOR` (400) | **200** — same, a line-for-line copy of the preamble above |

Each was reproduced at this commit against a project the operator holds no
grant on, with `ADMIN_REQUIRE_ELEVATION=true`.

**Why the feedback row is an access-control write and not a log line.** [FACT]
The router's own header says dismissals are counter-evidence: a `dismiss` is
read back by `src/lib/smart-edits/suggest.ts::scoreCandidates` as evidence
*against* an edit, and `selectForDisplay` then decides whether the tenant's
translators are shown it at all. So one POST per operator, at the lowest floor
in the role table, silently changes what a project's team is advised to write —
and it needs no elevation, no grant, and leaves a row attributed to an account
the tenant has never seen. This is the same "steers the agent" harm OPS-62
recorded on `translationInstructions`, reached from 100 instead of 600.

**Why the LLM call is a tenant-money write.** [FACT] `orgId` is
`SELECT org_id FROM projects WHERE id = ?` — the **project's** org, never the
caller's. It is then what `admitPaidCall` reserves against, what `creditGuard`
checks, and what `recordCredit` / `recordWords` debit. An un-elevated operator
therefore spends a tenant's plan balance, against a tenant's word cap, and the
call returns proposed edits to that tenant's text. `ai-transcript-cleanup.ts`
does the same thing on the same `"llm"` rail with the same floor and the same
refusal wording.

**The fix.** `resolveProjectWriteRole` at all three write sites, which is the
AQU-2885 helper, which is `roleWithoutUnelevatedAdmin` plus a live resolve:
strip platform power unless the session is elevated, then let the route's own
existing floor judge what genuinely remains. Three details worth naming:

* **The refusal bodies are unchanged**, deliberately. AQU-2885's precedent
  returns the route's own 403 rather than an elevation-specific message, so an
  un-elevated operator on a tenant project now gets the byte-identical
  `permission_denied` an ordinary stranger gets. That is a weaker signal to the
  operator than OPS-62's wording and a smaller change to the response surface;
  the test asserts on the body, not the status, so the two cannot be confused.
  **[JUDGMENT** that matching the most recent precedent beats matching the
  older one.**]**
* **`/suggest` keeps `resolveProjectRole` and stays open**, under AQU-2003, as
  11-09 through 12-07 all left their reads. It is the read of the three.
* **`roleWithoutUnelevatedAdmin`, not `projectElevationDenial`**, for the
  reason `services/elevation-gate.ts` documents: `source === "platform"` also
  describes an operator who genuinely maintains this project's own org, and
  refusing them would lock operators out of their own work. The control asserts
  exactly that — root writes un-elevated on their own org's project.

**What this does NOT do.** It does not gate the other five modules in note 3,
and it does not close `/suggest`'s read of the tenant's edit memory, which
returns the `source`, `before` and `after` text of real translator corrections
the caller never supplied. Both are recorded below rather than patched.

---

## Residuals

1. **Five more paid rails still bill the project's org off a bare
   `resolveProjectRole`.** [FACT] Named with their reasons in the ledger's queue
   block: `import-classify.ts` (the module `/llm`'s own billing comment says it
   copied, floor `MIN_IMPORT_ROLE`); `agent.ts` (two resolve sites, and a
   run-scoped env to understand first); `chat.ts` (where `projectId` is
   optional, so a gate must not refuse the project-less path);
   `import-recording-names.ts` (three sites, two floors); and `transcription.ts`
   (four sites whose refusal bodies differ between them, which a careless swap
   would homogenise). **These are a known-identical hole left open for a week,
   and saying so plainly is the point of this residual.** The reason they are
   not swapped here is that each needs the per-module care this arc has spent
   on every previous gate, and seven modules of it is a pass, not a footnote.
   **[JUDGMENT.]**
2. **`/suggest` returns working content to an un-elevated operator.** The
   `examples` array carries the source text, the before text and the after text
   of corrections made by the tenant's translators — cells the caller did not
   supply and could not otherwise name. AQU-2003 priced un-elevated platform
   access as read-only on our own content rather than refused, and this stays
   open on those grounds, but this is the **third** instance the series has
   recorded of that pricing covering something much closer to the working text
   than to operational metadata (12-07's Residual 2 named `GET /settings` and
   `…/lanes/:laneId/last-change`). Recording the same disagreement a fifth week
   running. Deciding it is a product call about what platform support is for,
   not a patch. **[JUDGMENT]**
3. **`edit-history.ts` was misclassified by OPS-48 and the correction is
   small.** [FACT] It sits in the ledger among modules "OPS-48 did not rank as
   writes" and it has a `PUT`, at a VIEWER floor — the shape this pass just
   closed. But `writeEditHistory` keys on the **caller's own** user id, so an
   operator writes their own undo history on a tenant's project rather than
   touching the tenant's. Recorded as an error of kind with a self-scoped harm,
   not as a hole.
4. **Still outstanding and unchanged from earlier passes:** 10-26's audit of
   `integration_connections` / `integration_links` for rows written on platform
   authority; the `desktop-release-signing` Environment's required reviewers
   (OPS-40); OPS-61's `resolveAssignee` residual, which stays recorded in
   `TARGET_LOOKUPS`.
5. **This change IS walkable on a branch preview.** [FACT] The route 11-16
   through 12-07 verified still holds at this commit:
   `scripts/cloudflare-stack-preview.mjs` sets `ADMIN_EMAILS =
   "qa-admin@local.test"` and `ADMIN_REQUIRE_ELEVATION: "true"` on
   `aquilla-auth-preview`, and `isPlatformAdminEmail` is an OR over the
   allowlist and the `platform_admins` table, so no table row is needed. As
   `qa-admin@local.test`, on a project that account holds no grant on:
   `POST /api/v1/ai/smart-edits/feedback` should answer **403
   `permission_denied`**; redeem the step-up code and the same POST should
   write its row. Nothing here crosses the sync→auth seam, so the preview
   limitation in `docs/DEPLOYMENT-ENVIRONMENTS.md` does not apply.
6. **The QA walk cannot check a platform-admin claim at all, and the failure
   mode is silent green.** [FACT] The walk of this PR came back **NOT CHECKED**
   on all three security claims, for one reason: `AQUILLA_QA_ADMIN_PASSWORD` is
   unset in the walker container, and `qa-bot` is not a platform admin, so there
   is no walkable path to an un-elevated-operator claim. That secret is a
   documented requirement of the routine (`docs/routines/WALK-PRS.md`, "Secrets
   the session needs"; the fixture's three setup steps are in
   `e2e/journeys/README.md`), so this is a gap in the walker's configuration
   rather than anything in this diff. What makes it worth a residual instead of
   a shrug is where it lands: **every finding this arc has produced for ten
   weeks is a platform-admin claim**, so this is not an unlucky week — it is the
   whole class of change this series emits meeting the one class the walker
   cannot exercise. And it fails *open*: `release-plan-walk.mjs` maps
   `NOT CHECKED` to the walk value `"none"`, `walkStatus` turns `"none"` into a
   **success** status reading "No UI claim to walk", and `walkHolds("none")` is
   `false` — so an admin-facing change nobody checked in a browser presents as a
   green gate and rides the automatic release line, indistinguishable from a
   docs-only diff that genuinely had no UI claim. The automated side of this
   pass is unaffected (the nine cases ran in `auth-worker-tests`, three of them
   failing pre-fix), and Residual 5 above gives the manual path for a person
   with the fixture. **Setting the secret is outside this repo** — it lives in
   the routine's Claude account — so this is reported, not patched.
   **[JUDGMENT** that "cannot check" reporting as "nothing to check" is the
   defect here, not the missing password: a walker that said BLOCKED, the way
   `docs/security/preview-access.md` says a sign-in hard stop does, would have
   been correct.**]**
7. **OPS-55 is not re-assessed here.** Unchanged from 11-23 through 12-07: the
   order is "restore the provider, then tighten", and this pass adds no new
   evidence.

---

## Verification

Each new assertion was confirmed **failing** against the pre-fix code before
the fix was applied — the series' standard decisive check.

* `auth-worker`: `src/__tests__/smart-edits-elevation.test.ts` — **9 passing**
  (new file). Pre-fix (both route files reverted, suite unchanged): **3 failed,
  6 passed**, and the three are the finding — the feedback row, the paid
  `/llm` call, and the transcript cleanup, each asserted on the response
  **body** rather than the status, because a billing refusal is also a 403 and
  this had to be the authorization gate. The **6 that passed pre-fix are the
  controls, and still pass**: the tenant's own contributor writes the row and
  runs both paid calls; a tenant Viewer may still send feedback but still
  cannot spend credits, with a byte-identical refusal; a stranger is still
  refused; an operator who genuinely holds Contributor in their own org writes
  un-elevated on their own project; an **elevated** operator is admitted on the
  tenant project and the write then does happen (asserted on the stored
  `smart_edit_feedback` row and on the upstream call, not just the status); and
  `/suggest` stays open.
* Root: `npx vitest run --project app scripts/platform-elevation-coverage.test.ts`
  — **25 passing** (both modules promoted to `decides`, tally 29/8/23,
  denominator unchanged at 60, plus a new `SMART_EDITS_GATES` read/write split
  guard). Verified both guards bite: with the source reverted, `every module
  recorded as deciding still makes a decision` fails with `ai-smart-edits.ts:
  NO DECISION`, and the new split guard fails with `{ reads: 3, writes: 0 }`
  against the pinned `{ reads: 1, writes: 2 }`.
* `auth-worker`: the smart-edits, transcript-cleanup, transcription and
  paid-rail suites — `ai-smart-edits`, `ai-transcript-cleanup`,
  `smart-edits-elevation`, `transcription`, `transcription-usage`,
  `paid-llm-paths` — **75 passing, 0 failures.** These are what would break if
  either gate changed behaviour for an ordinary viewer, contributor or lead, or
  if the billing preamble moved.
* `auth-worker`: all fourteen elevation suites — **262 passing, 0 failures.**
  The helper this pass reuses is unchanged and its other callers are
  unaffected.
* `npx tsc --noEmit` in `auth-worker`: **no error in any changed file.** The
  only output is the two `partyserver` `TS2307`s from `sync-worker`, whose
  package is not installed in this container — the same two the series has
  recorded since 09-28.
* `npx eslint` on all four changed/new files: **0 errors, 0 warnings.**
* Root `npx tsc -b --force`: **exit 0, no diagnostics.**
* `pnpm run check:doc-pins`: **277 pins resolve across 426 docs.**

**One unsound test mock found while writing the new suite, and avoided here.**
[FACT] `vi.spyOn(globalThis, "fetch").mockResolvedValue(oneResponse)` — the
idiom `ai-smart-edits.test.ts` uses — hands every call the **same** `Response`
object, and a `Response` body is single-use. The first call reads it, the
second gets a drained body and the route answers **502**. It is invisible in
the existing suite because no test there makes two upstream calls; it cost one
false failure here before the cause was clear. This file uses
`mockImplementation(async () => modelReply())` so each call gets a fresh
response. The existing file is left alone — it is sound as written — but the
next pass to add a two-call test to it will meet this. **[JUDGMENT** that
noting the trap is worth more than pre-emptively rewriting a passing
file.**]**

Environment note, for whoever re-runs this: dependencies are **not** installed
in this container at session start. Use **`pnpm install --ignore-scripts`** at
the repo root and **`pnpm install`** in `auth-worker` (it is its own pnpm
workspace root); the root install is required even for auth-worker's own
suites, because `auth-worker` imports from `../src` and `../db`. Both
succeeded here, as on 11-16 through 12-07.

---

_Re-run the mechanical parts of this review with: `npx vitest run --project app
scripts/platform-elevation-coverage.test.ts && cd auth-worker && npx vitest run
src/__tests__/smart-edits-elevation.test.ts
src/__tests__/ai-smart-edits.test.ts
src/__tests__/ai-transcript-cleanup.test.ts`._
