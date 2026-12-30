# Operational Security Review — 2026-12-21

_Continues the standing series. Most recent entry: `docs/OPSEC-REVIEW-2026-12-14.md`.
New findings continue the **OPS-n** series at **OPS-65**._

**Scope for this pass: authentication & session management** — the Monday slot.

1. **This pass closes a class, not the next module by ranking.** [FACT] OPS-64
   fixed `ai-smart-edits.ts`, then grepped for the exact shape of its own fix —
   `SELECT org_id FROM projects` feeding
   `auth-worker/src/lib/billing/paid-call.ts::admitPaidCall` or `creditGuard`,
   with the authority resolved by a bare `resolveProjectRole` — and matched
   **seven** more route modules. It closed one of the seven
   (`ai-transcript-cleanup.ts`, a line-for-line copy) and handed the remaining
   five forward with a reason each needed its own hand. All five are closed
   here: `import-classify.ts`, `import-recording-names.ts`, `transcription.ts`,
   `agent.ts` and `chat.ts`. The arc's ledger moves **39 → 44 of 62**.

2. **Three of the five were not floor swaps, and that is the substance of this
   pass.** [FACT] The handed-forward note said each needed its own judgment; it
   turned out to be right for a sharper reason than "care". In three of the five
   the one-line swap OPS-64 used would have been *wrong*, not merely careless:

   * **`chat.ts` never refuses on the role at all.** `resolveChatOrgId` resolves
     a project role only to decide **who pays**, and answers org 0 — not a 403 —
     when the caller has none. So the de-escalation there does not refuse an
     operator; it **de-attributes** them, dropping the spend from a tenant's
     ledger to the no-org fallback. Every other gate this arc has placed in ten
     weeks returns a 403.
   * **`import-recording-names.ts` has two platform-winnable halves**, and
     stripping one leaves the gate open. Its saved-rule writes clear a project
     floor *and* an org-membership check, and
     `auth-worker/src/services/org-permissions.ts::getEffectiveOrgRole` answers
     `Math.max(membership ?? 0, 700)` for a platform operator — so the org check
     that was supposed to stop them is one their platform power already
     satisfies. A project-floor-only fix would have passed its own test and
     shipped the hole.
   * **`transcription.ts`'s `memberMay` serves one write and one read.** The
     decision cannot live inside the helper unconditionally: `POST …/warm`
     starts a paid GPU container and `GET …/status` is a read AQU-2003 leaves
     open.

3. **The handed-forward count was wrong again — the fifth week running — and
   this time in both directions.** [FACT] OPS-58, OPS-60 and OPS-62 were
   miscounts; OPS-64 recorded two errors of *kind*. Here:

   * *"`transcription.ts` — four sites at `TRANSCRIBE_MIN_ROLE`"* — **two**, for
     this purpose. Two of the four are `resolveProjectRoleShared`, resolving a
     role for a `userId` the `SYNC_SECRET_KEY` internal caller supplies. There
     is no session behind them that could be elevated, so they are **outside**
     this rule rather than exempt from it.
   * *"`agent.ts` — TWO resolve sites (a run start and a second at :756)"* —
     one write and one read. `GET /runs` is a read-only acceptance rollup and
     stays open, as every read in this arc has.
   * *"`import-recording-names.ts` — THREE resolve sites across two floors"* —
     right about the count, and **short** by a whole second gate: the org half
     above, which the note does not mention and which is the harder of the two.
     The errors that make a finding look smaller have been the pattern; this is
     the first one in five weeks that was *larger* than recorded in substance
     while right in count.

4. **A twentieth pen-test pass landed since 12-14 and wrote no review document;
   a different non-series commit maintained this arc's instrument.** [FACT]
   `ae1eb758` (12-17, "[Pen test] API security & data exposure review") capped
   the agent-artifact upload body and stopped `migrate-audio-copy-route.ts`
   echoing R2 error text — no document. Separately `59659d68` (12-16) added
   `org-files.ts` to `scripts/platform-elevation-coverage.test.ts` as deciding
   on arrival. That is the second week running that a pass outside this series
   has read and updated the ledger rather than tripping over it, which is what
   11-23 built it for.

Every finding is labelled **FACT** (verified against a file:line or reproduced
at this commit) or **JUDGMENT** (reasoned inference). No survey agent was used.

---

## Findings

### OPS-65 — Every remaining paid AI rail in auth-worker bills a tenant's org for work an un-elevated platform operator asked for, and one of them runs the translation agent on that tenant's text — **FIXED** [FACT]

**The mechanism, unchanged from OPS-64.**
`auth-worker/src/services/project-permissions.ts::resolveProjectRole` pushes
`{ source: "platform", level: 700 }` for every platform operator. On a tenant
project an operator holds no genuine grant, so that contribution is not
redundant with a low floor — it is the **only** thing that admits them. The
payer, meanwhile, is read off the **project** in all five modules. The two facts
meet in each one.

Each row below was reproduced at this commit as `qa-admin`-equivalent
(`root@example.com`, the test allowlist) against a project that account holds no
grant on, with `ADMIN_REQUIRE_ELEVATION=true`:

| Route | Floor | Rail / payer | Pre-fix, un-elevated operator on a tenant project |
|---|---|---|---|
| `POST /api/v1/import/classify` | 500 | `llm`, project's org | **200** — paid OpenRouter call |
| `POST /api/v1/import/recording-names` | 500 | `llm`, project's org | **200** — paid OpenRouter call |
| `POST /api/v1/import/recording-names/saved` | 500 + org member | — | **200** — rule written into the tenant org's `org_settings` |
| `DELETE /api/v1/import/recording-names/saved` | 500 + org member | — | **200** — the team's kept rule destroyed |
| `POST /api/v1/audio/transcriptions` | 400 | `gpu`, project's org | **admitted** (503 on the unconfigured test upstream, i.e. past the gate) |
| `POST /api/v1/audio/transcriptions/warm` | 400 | `gpu`, project's org | **admitted** — starts a paid GPU container |
| `POST /api/v1/ai/agent/run` | any role | `agent`, project's org | **200** — a full agent run |
| `POST /api/v1/chat/completions` | *(none)* | `llm`, project's org | **200**, and the `org_credit_usage_daily` row lands on **the tenant's org** |

**The agent run is the largest of the eight, for a reason beyond the money.**
[FACT] `role.level` from that resolve is carried into the run as
`stageCtx.roleLevel` (`routes/agent.ts`, `LoopArgs.roleLevel`), and that is what
`AGENT_REQUIRED_ROLE_COMMIT` is compared against inside the loop. So an
un-elevated operator's platform 700 cleared the door **and** the agent's own
commit floor behind it, on a project whose text the agent then drafts into
staged changesets. The run also spends the tenant's `agent` rail, the most
expensive of the three.

**Why `chat.ts` is a finding at all, given it refuses nobody.** [FACT] `orgId`
there is `SELECT org_id FROM projects WHERE id = ?` — the project's org, never
the caller's — and it is what `admitPaidCall` reserves against, what
`creditGuard` checks and what `recordCredit`/`recordWords` debit. The
membership check in front of it exists for exactly this: its own header says it
is there "otherwise a client could bill its chat to an arbitrary org by passing
someone else's projectId". Platform power satisfies that check on every project
on the platform, which is the injection the check was written to stop, reached
by an account that never needed to guess a `projectId`.

**The fix.** `auth-worker/src/services/elevation-gate.ts::resolveProjectWriteRole` at each write
site — the AQU-2885 helper OPS-64 used — which is `roleWithoutUnelevatedAdmin`
plus a live resolve: strip platform power unless the session is elevated, then
let the route's own existing floor judge what genuinely remains. Per module:

* **`import-classify.ts`** — one swap, the whole module. This is the module
  `/llm`'s own billing comment named as the shape it was copied from, so the
  two are now gated by the same hand, as the handed-forward note asked.
* **`agent.ts`** — the run start only. `GET /runs` keeps `resolveProjectRole`.
* **`chat.ts`** — the swap sits inside `resolveChatOrgId`, so an un-elevated
  operator's chat falls back to org 0 instead of a tenant's ledger. **The
  project-less path is untouched structurally, not by care:** `if (!projectId)
  return 0` returns before any role is resolved. With the meter off (every
  deployed environment today) org 0 keeps the house key and the platform
  ceiling, so the operator's chat still works and the platform pays for it —
  which is what un-elevated platform access should cost. **[JUDGMENT** that
  de-attributing is the right shape here rather than a 403: AQU-414's own rule
  is that attribution may change *where* spend lands but must never break chat,
  and a refusal would break it for the operator's own legitimate support
  work.**]**
* **`transcription.ts`** — `memberMay` takes a `{ write }` flag; `POST
  /transcriptions` swaps directly. **The two refusal bodies are deliberately
  left different** (`forbidden` on the session routes, `permission_denied` on
  the `SYNC_SECRET_KEY` twins) — the handed-forward note's warning, and a
  careless swap would have homogenised them.
* **`import-recording-names.ts`** — `resolveProjectWriteRole` on the project
  half and `orgLevelWithoutUnelevatedAdmin` on the org half, each by its own
  side's existing helper. Both refusal bodies unchanged.

**One thing this pass fixes that is not an authorization hole.** [FACT] `GET
…/recording-names/saved` returns `canKeep`, which decides whether the preview
offers "Forget this naming for the team", and the route's own comment binds it
to the write gate: "by the same gate as those routes". It was a **mirror** of
that gate's logic, not a call to it — so gating the writes alone would have left
the preview offering an un-elevated operator a button that now refuses. It now
asks `mayChangeSaved` itself. The role lookups are memoised per
`(project, user)` (`resolveGenuineProjectRole`'s `requestMemo` slot), so an
ordinary member pays no extra query. **[JUDGMENT** that replacing the mirror
beats re-mirroring it: mirroring is what let it drift in the first place.**]**

**What this does NOT do.** It does not close any read. `GET
…/recording-names/saved`, `GET /api/v1/audio/transcriptions/status` and `GET
/api/v1/ai/agent/runs` all stay open to an un-elevated operator under AQU-2003,
and each is asserted as a still-200 control so a later pass cannot close one by
accident and call it a fix.

---

## Residuals

1. **The grep that produced this class is now clean, and that is worth saying
   plainly.** [FACT] Re-run at this commit, the OPS-64 shape — `SELECT org_id
   FROM projects` feeding `admitPaidCall`/`creditGuard` with the floor resolved
   by bare `resolveProjectRole` — matches **no route module in auth-worker**.
   The class OPS-64 opened is closed. What that does *not* mean: that every
   paid rail is gated. It means every paid rail matching **that written shape**
   is. A rail that reads its payer some other way would not have matched the
   grep in the first place, and this arc has no instrument that would find it.
   Pinning the counts (`PAID_RAIL_GATES`) keeps these five from regressing; it
   does not discover a sixth written differently. **[JUDGMENT.]**
2. **`/suggest` still returns working content to an un-elevated operator.**
   Unchanged from 12-14 and recorded for the **sixth** week: the `examples`
   array carries the source, before and after text of corrections made by the
   tenant's translators. AQU-2003 priced un-elevated platform access as
   read-only on our own content rather than refused, and this stays open on
   those grounds. This pass adds three more reads to the same pile
   (`…/recording-names/saved` returns the team's kept naming rules;
   `/ai/agent/runs` returns a project's acceptance ledger), so the
   disagreement is now about more surface than it was. Still a product call
   about what platform support is for, not a patch. **[JUDGMENT]**
3. **`chat.ts` under a metered environment refuses instead of de-attributing,
   with misleading wording.** [FACT] With `BILLING_METER_MODE` on, `orgId <= 0`
   makes `admitPaidCall` answer `403 forbidden` / "This project has no billing
   workspace". For an un-elevated operator that message is false — the project
   has one; the caller just may not spend it. The meter is off in every
   deployed environment today, so nobody meets this now, and the wording lives
   in `paid-call.ts` where it is correct for its original caller (a genuinely
   unowned project). Recorded rather than changed, because fixing it means
   either an elevation-specific message in a billing helper that knows nothing
   about elevation, or teaching five callers to distinguish two reasons for
   org 0. **[JUDGMENT** that a wrong message behind a flag nobody has enabled
   is a note, not a patch.**]**
4. **`edit-history.ts` stays recorded as OPS-48's misclassification**, not a
   hole: its `PUT` at a VIEWER floor keys on the caller's own user id, so an
   operator writes their own undo history. Unchanged from 12-14.
5. **Still outstanding and unchanged from earlier passes:** 10-26's audit of
   `integration_connections` / `integration_links` for rows written on platform
   authority; the `desktop-release-signing` Environment's required reviewers
   (OPS-40); OPS-61's `resolveAssignee` residual, which stays recorded in
   `TARGET_LOOKUPS`; OPS-55, whose order is still "restore the provider, then
   tighten" and to which this pass adds no evidence.
6. **This change IS walkable on a branch preview.** [FACT] The route 11-16
   through 12-14 verified still holds at this commit:
   `scripts/cloudflare-stack-preview.mjs` sets `ADMIN_EMAILS =
   "qa-admin@local.test"` and `ADMIN_REQUIRE_ELEVATION: "true"` on
   `aquilla-auth-preview`, and `isPlatformAdminEmail` is an OR over the
   allowlist and the `platform_admins` table, so no table row is needed. As
   `qa-admin@local.test`, on a project that account holds no grant on:
   `POST /api/v1/import/classify` should answer **403
   `project_lead_required`**; redeem the step-up code and the same POST should
   reach the model. Nothing here crosses the sync→auth seam, so the preview
   limitation in `docs/DEPLOYMENT-ENVIRONMENTS.md` does not apply —
   `transcription.ts`'s internal twins do, but this pass did not change them.
7. **The QA walk still cannot check a platform-admin claim, and still fails
   open.** [FACT] Unchanged from 12-14's Residual 6, which is now its own
   finding rather than an observation: `AQUILLA_QA_ADMIN_PASSWORD` is unset in
   the walker container and `qa-bot` is not a platform admin, so there is no
   walkable path to an un-elevated-operator claim; `release-plan-walk.mjs` maps
   `NOT CHECKED` to the walk value `"none"`, which `walkStatus` renders as a
   **success** reading "No UI claim to walk". **Eleven weeks of findings from
   this arc are all platform-admin claims**, so this is the whole class of
   change this series emits meeting the one class the walker cannot exercise,
   presenting as green. Setting the secret is outside this repo — it lives in
   the routine's Claude account — so this is reported, not patched, for the
   second week. The automated side of this pass is unaffected (23 cases in
   `auth-worker-tests`, nine of them failing pre-fix) and Residual 6 gives the
   manual path.

   **This pass's own PR is now the recorded instance, not a prediction.**
   [FACT] The walk of PR #2460 at `a8307ae4` came back **`NOT CHECKED` ·
   claim walks 0/6** — all six of them platform-admin authorization claims —
   and the `qa-walk` commit status then settled to:

   ```
   success    qa-walk :: No UI claim to walk
   ```

   So the gate on a change whose entire content is cross-tenant authorization
   is **green**, with a description asserting there was nothing to check. 12-14
   argued this was "indistinguishable from a docs-only diff that genuinely had
   no UI claim"; it no longer has to be argued.

   **Two walks ran, at two heads, and the second one is the better evidence —
   because it got its reasoning right and the gate went green anyway.** [FACT]

   | Head | Walk's stated reason | `qa-walk` status |
   |---|---|---|
   | `a8307ae4` | "Backend-only auth-worker change … no user-visible SPA or named screen effect to walk", with the `canKeep` row marked *"documentation and test-only changes; no screen effect"* — **wrong**: `canKeep` decides whether the recording-names preview renders "Forget this naming for the team" | `success :: No UI claim to walk` |
   | `5a7e70cf` | "`AQUILLA_QA_ADMIN_PASSWORD` is unset and the signed-in QA account is not a platform admin, so none of those rows could be walked" — **right**, and it now names the `canKeep` affordance as its own screen-visible claim | `success :: No UI claim to walk` |

   (A third walk, at `5bf1158a`, is recorded below: it returned `BLOCKED` and
   the gate went red, which corrects the "fails open" framing of this
   residual.)

   So the second walk **said in plain words that the rows could not be
   walked** — `GET /api/v2/admin/me` returns 403 for the QA account, it
   reported — and the gate still rendered *nothing to walk* and went green,
   leaving the PR `mergeable_state: clean`. That isolates the defect exactly
   where 12-14 put it: in `release-plan-walk.mjs`'s mapping of `NOT CHECKED` →
   `"none"` → a success status, **not** in the walker's judgment. A walker that
   reported BLOCKED — the way `docs/security/preview-access.md` says a sign-in
   hard stop does — would have been correct, and this one had the right
   diagnosis in hand to do it.

   **SUPERSEDED BY THE FOUR-WALK RESULT BELOW.** The next paragraphs were
   written after the third walk and concluded the fix was to classify
   unreachable claims as `BLOCKED`. A fourth walk falsified that. They are
   kept because their per-walk facts are accurate and because the sequence of
   wrong conclusions is itself the evidence; the **four-walk result** at the
   end of this residual is the finding.

   **A THIRD walk ran and returned `BLOCKED`, and the gate went red. The
   mapping is therefore not unconditionally fail-open, and this residual's
   earlier wording was too broad.** [FACT]

   | Head | Walk verdict | `qa-walk` status |
   |---|---|---|
   | `a8307ae4` | `NOT CHECKED`, 0/6, wrong reason | `success :: No UI claim to walk` |
   | `5a7e70cf` | `NOT CHECKED`, 0/6, correct reason | `success :: No UI claim to walk` |
   | `5bf1158a` | **`BLOCKED`**, 0/11, correct reason **plus an Evidence block** | **`failure :: The walk did not prove the claim at this head (FAIL, FLAKY or BLOCKED)`** |

   The third walk reported exactly what 12-14 and this document both said would
   be correct — "AQUILLA_QA_ADMIN_PASSWORD is unset so the platform-admin
   fixture could not be used and no claim could be walked", with measured
   evidence that `/admin` redirects `qa-bot` to `/orgs/46445/overview` — and
   `release-plan-walk.mjs` turned that into a **red** gate. So the machinery to
   fail closed **exists and works**. The defect is narrower than "the walk
   fails open": it is that `NOT CHECKED` and `BLOCKED` describe the same real
   situation — a claim the walker could not reach — and only one of them is
   mapped to a failure. **The fix is therefore not only the missing secret: it
   is that an unreachable claim must be classified `BLOCKED`, which costs
   nothing to do and which this walker demonstrably can do.** [JUDGMENT]

   **And that raises something this pass did not set out to find: the walk's
   verdict changed across three heads whose only difference was this
   document's own text recommending that verdict.** [FACT that the verdict
   changed and that the diff is the only difference; **JUDGMENT** that the one
   caused the other, which cannot be established from here — the claim count
   also went 6 → 6 → 11, consistent with the walker simply reading the diff
   more thoroughly each time.] Either way the possibility is worth recording
   on its own: if a PR's own prose can steer the verdict of the gate that
   judges it, then for a **security** review — where the author is the one
   asserting what the change proves — that is a channel from the thing being
   checked into the check. Not a finding this pass can substantiate, and
   deliberately not written up as one. Named here so a later pass can test it
   deliberately: walk two heads whose only difference is a doc sentence
   asserting a verdict.

   **THE FOUR-WALK RESULT — the actual finding, and it supersedes everything
   above in this residual.** [FACT] A fourth walk ran, and the four together
   say something neither 12-14 nor the paragraphs above got right. **The code
   under test was byte-identical for all four**: `git diff --stat a8307ae4
   b4b17e4c` is `docs/OPSEC-REVIEW-2026-12-21.md | 85 +++++` — one Markdown
   file, no source.

   | # | Head | Claims | Verdict | `qa-walk` |
   |---|---|---|---|---|
   | 1 | `a8307ae4` | 0/6 | `NOT CHECKED` — "backend only, no screen effect" | **success** |
   | 2 | `5a7e70cf` | 0/6 | `NOT CHECKED` — password unset (correct) | **success** |
   | 3 | `5bf1158a` | 0/11 | `BLOCKED` — password unset, with evidence | **failure** |
   | 4 | `b4b17e4c` | 0/2 | `NOT CHECKED` — "backend only" again | **success** |

   **The walk is non-deterministic on identical code.** Its verdict, its stated
   reason, and even how many claims it believes the PR makes (6, 6, 11, 2) vary
   run to run, and two of those verdicts map to opposite gate colours. A gate
   that answers green, green, red, green for one diff is not a gate, and **the
   red at walk 3 was variance, not a correction** — which is precisely what the
   paragraphs above mistook it for.

   Three things this retires:

   * *"The walk fails open"* (12-14, and this residual's first version) — too
     strong. It failed closed once.
   * *"The fix is to classify unreachable claims as `BLOCKED`"* (this
     residual's second version) — the walker already emits `BLOCKED`
     sometimes, so there is no classification rule to add. The instability is
     upstream of the mapping.
   * *"A PR's own prose may steer the verdict"* — **weakened to the point of
     retraction, and said plainly here because this document raised it.** Walk
     4 ran on the head carrying the strongest form of that text — the sentence
     "an unreachable claim must be classified `BLOCKED`" — and returned `NOT
     CHECKED` anyway. If the prose steered anything, that is where it would
     have shown.

   **What actually needs doing**, in order: (1) set
   `AQUILLA_QA_ADMIN_PASSWORD`, so these rows become walkable at all — still
   the root cause, still outside this repo; (2) treat the walk's verdict as
   unreliable for authorization-only changes until its variance is understood,
   rather than reading a green `qa-walk` on one as evidence of anything.
   **[JUDGMENT** that (2) is the more uncomfortable half: the automated suites
   in this very pass are decisive — 9 pre-fix failures across 23 cases — while
   the human-facing gate above them produced four different answers to one
   question. Where the two disagree, the suites are what this series should
   trust, and a green `qa-walk` on a change like this should not be read as a
   second opinion.**]**

   **A FIFTH sample arrived, and it is why this stops here.** [FACT] The
   commit that recorded the four-walk table above was itself a new head
   (`38a5307b`), and it drew a fifth walk: `NOT CHECKED`, **0/5**, "backend
   only" again — a fifth distinct claim count (6, 6, 11, 2, 5), verdict
   `NOT CHECKED` four times out of five, gate green four times out of five.

   So the tally is **n=5: four green, one red, five different claim counts, on
   one unchanged diff.** The finding is confirmed, and the regress is now the
   point: *recording the n-th walk pushes a head that produces the n+1-th.*
   Any further amendment here would be false the moment it landed, so this
   residual is closed at n=5 by construction, and later walks on this PR are
   expected, are more of the same, and are deliberately **not** recorded. A
   pass wanting more samples should re-run the walk on an existing head —
   which costs nothing and perturbs nothing — rather than push a head to say
   so. **[JUDGMENT** that a measurement which cannot be written down without
   changing itself has been measured enough.**]**

   **Two honest caveats on the first two rows, so the next pass does not
   over-read them.** [JUDGMENT] First, the wrong reason at `a8307ae4` is a
   one-off observation and **must not be generalised** — the same walker gave
   the correct reason on the next head, so "the walker explains away claims it
   cannot reach" is not a property of the walker and this document should not
   be read as saying so. Second, the second walk ran at the head that contains
   *this very residual*, which states both corrections in the diff it reads, so
   the improvement may be the walker having read it rather than independent
   judgment. Which of those it is cannot be told from here, and it does not
   matter to the finding: the mapping went green on both, for a change that is
   nothing but cross-tenant authorization.

---

## Verification

Each new assertion was confirmed **failing** against the pre-fix code before the
fix was applied — the series' standard decisive check.

* `auth-worker`: `src/__tests__/paid-rails-elevation.test.ts` — **23 passing**
  (new file). Pre-fix (all five route files reverted, suite unchanged):
  **9 failed, 14 passed**, and the nine are the finding:

  | Pre-fix failure | What it proves |
  |---|---|
  | classify → `200` | the paid call went through |
  | recording-names ask → `200` | same, on the sibling rail |
  | keep/forget → `200` | the rule row written into the tenant org's `org_settings` |
  | **org half → `200`** | the decisive one: root holding a *genuine* Project Lead grant, outside org 1, still cleared the org-member check |
  | `canKeep` → `true` | the preview advertised a button the write gate now refuses |
  | transcription → `503` | **not** 403 — it passed authorization and failed later on the unconfigured upstream |
  | warm → `503` | same, on the GPU rail |
  | agent run → `200` | a full run admitted |
  | chat → `[{ org_id: 1 }]` | the spend landed on **the tenant's** ledger |

  **The 14 that passed pre-fix are the controls, and still pass**: the tenant's
  own lead on every write; a tenant viewer refused byte-identically below the
  floor; root writing un-elevated on their **own** org's project; an
  **elevated** operator admitted on the tenant project with the write then
  actually happening (asserted on the stored `org_settings` row and the ledger
  row, not just the status); the three reads still open; project-less chat
  still billing org 0; and the tenant lead's chat still billing org 1.
* Root: `npx vitest run --project app scripts/platform-elevation-coverage.test.ts`
  — **26 passing** (five modules promoted to `decides`, tally **36/8/18**,
  denominator unchanged at 62, plus a new `PAID_RAIL_GATES` read/write split
  guard over all five). Verified both guards bite: with `chat.ts` and
  `transcription.ts` reverted, the census fails with `chat.ts: NO DECISION` and
  the new guard fails with `{ reads: 1, writes: 0 }` against the pinned
  `{ reads: 0, writes: 1 }` for `chat.ts` and `{ reads: 2, writes: 0 }` against
  `{ reads: 1, writes: 2 }` for `transcription.ts`.
* `auth-worker`: every suite covering the five modules —
  `import-classify`, `import-recording-names`, `transcription`,
  `transcription-usage`, `omni-transcription`, `chat-guard`, `chat-ab`,
  `chat-request-limits`, `chat-vendor-timeout`, `billing-chat-usage`,
  `billing-import-usage`, `billing-recording-names-usage`,
  `billing-agent-usage`, `paid-rails-elevation` — **209 passing, 0 failures.**
  These are what would break if any gate changed behaviour for an ordinary
  viewer, contributor or lead, or if a billing preamble moved. `chat-guard`'s
  own AQU-414 attribution tests are the ones that would catch a
  de-attribution applied too widely.
* `auth-worker`: the ten agent-route suites — `agent-route`,
  `agent-route-commands`, `agent-route-harness`, `agent-route-aquifer`,
  `agent-mode`, `agent-emit-stage`, `agent-command-tools`, `agent-tools`,
  `hidden-cells-agent`, `agent-telemetry` — **196 passing, 0 failures.** The
  run start is the hottest path this pass touched.
* `auth-worker`: all fifteen elevation suites — **286 passing, 0 failures.**
  The helpers this pass reuses are unchanged and their other callers are
  unaffected.
* `npx tsc --noEmit` in `auth-worker`: **no error in any changed file.** The
  only output is the two `partyserver` `TS2307`s from `sync-worker`, whose
  package is not installed in this container — the same two the series has
  recorded since 09-28.
* `npx eslint` on all seven changed/new files: **0 errors, 0 warnings.**
* Root `npx tsc -b --force`: **exit 0, no diagnostics.**
* `pnpm run check:doc-pins`: **322 pins resolve across 430 docs.**

**OPS-64's mock trap, met head-on.** [FACT] 12-14 recorded that
`vi.spyOn(globalThis, "fetch").mockResolvedValue(oneResponse)` hands every call
the same `Response`, whose body is single-use, so a second upstream call gets a
drained body and a 502. This suite makes two upstream calls in several tests, so
it uses `mockImplementation(async () => modelReply(…))` throughout — a fresh
`Response` per call. The note was accurate and cost nothing this week, which is
the value of having written it down.

Environment note, for whoever re-runs this: dependencies are **not** installed
in this container at session start. Use **`pnpm install --ignore-scripts`** at
the repo root and **`pnpm install`** in `auth-worker` (it is its own pnpm
workspace root); the root install is required even for auth-worker's own suites,
because `auth-worker` imports from `../src` and `../db`. Both succeeded here, as
on 11-16 through 12-14.

---

_Re-run the mechanical parts of this review with: `npx vitest run --project app
scripts/platform-elevation-coverage.test.ts && cd auth-worker && npx vitest run
src/__tests__/paid-rails-elevation.test.ts src/__tests__/chat-guard.test.ts
src/__tests__/import-recording-names.test.ts src/__tests__/transcription.test.ts`._
