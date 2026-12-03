# Operational Security Review — 2026-11-30

_Continues the standing series. Most recent entry: `docs/OPSEC-REVIEW-2026-11-23.md`.
New findings continue the **OPS-n** series at **OPS-60**._

**Scope for this pass: authentication & session management** — the Monday slot.

1. **A concurrent pen-test pass on this exact scope landed hours earlier, and
   again did not collide.** [FACT] `c29a393a` (11-30, "[Pen test]
   Authentication & session management fixes", AQU-2804) touched
   `routes/auth.ts`, `routes/email-change.ts`, `routes/oauth-google.ts`,
   `routes/account-security.ts`, `lib/account-mutation.ts`,
   `utils/rate-limit.ts` and `sync-worker/src/checking/route.ts`. This change
   touches none of them. It wrote no review document, so as with the fifteen
   before it its findings carry no OPS-n — the **sixteenth** such pass, and
   §0's diagnosis is unchanged. 11-23's accidental scheduling fix held for a
   second week: **a queue that names the next file is a collision-avoidance
   mechanism**, and the ledger sent this pass to files nobody else had open.
   None of the five modules changed here has been touched since `2b527973`
   (11-03).

2. **The ledger's handed-forward queue was right about where to look and
   wrong about the size of it, for the second week running.** 11-23 left
   `team-handoffs.ts` as the nominal head (*"OPS-48: 1 write"*) and named
   `_contextual-helpers.ts` as "the one with leverage — five route modules
   import from it". The leverage was larger than either row implied: the
   shared `requireRole` carries **thirteen writes across five routers**, not
   one, and the reason the ledger could not say so is itself a finding
   (OPS-61). 11-23 corrected its own row from 2 writes to 6; this one
   corrects 1 to 13.

3. **The census was blind in the mirror of the direction OPS-50 fixed.**
   OPS-50 found that the census could not see a *decision* once AQU-804 moved
   it into a shared guard. It could not see *reach* either: four of the five
   routers resolve no role of their own, so `reachesDirectly` was false for
   all four and **they were absent from the ledger entirely** — not
   "undecided", not counted, not in any denominator this series has quoted.
   A ledger that exists to stop decay had a hole shaped exactly like the
   refactor the repo encourages (move the gate into `_helpers.ts`).

4. **The transferable lesson is about which artefact the next pass should
   distrust.** Every write-count in the undecided block that a pass has
   actually opened turned out to be wrong, and wrong in the same direction:
   `source-linking.ts`, then `knowledge.ts` (6, recorded 2), now these five
   (13, recorded 1 plus four invisible rows). OPS-48's ranking was done by
   reading route registrations in one pass over 50-odd files; it is a
   starting point for *where*, never evidence of *how much*. The ledger now
   says so in the block itself.

Every finding is labelled **FACT** (verified against a file:line or
reproduced at this commit) or **JUDGMENT** (reasoned inference). No survey
agent was used.

---

## Findings

### OPS-60 — Thirteen Autopilot and team-channel writes are satisfied by un-elevated platform-admin power on every project on the platform: they spend the tenant's model budget, approve or discard the agent's staged output, steer its runs and speak in its team channel — **FIXED** [FACT]

**The mechanism, in one line.** `resolveProjectRole` pushes
`{ source: "platform", level: 700 }` for every platform operator
(`auth-worker/src/services/project-permissions.ts`), and the single gate all
five routers share —

```ts
// auth-worker/src/routes/_contextual-helpers.ts, pre-fix
export async function requireRole(c, projectId, floor) {
  const role = await resolveProjectRole(c.env, c.get("user"), projectId)
  if (!role || role.level < floor) { … 403 … }
  return { ok: true, level: role.level }
}
```

— compares that 700 against floors of `ROLE.CONTRIBUTOR` (400),
`ROLE.PROJECT_LEAD` (500) and `ROLE.MAINTAINER` (600)
(`auth-worker/src/types.ts`). So `role.level < floor` is false by definition
for an un-elevated admin JWT, on every project in every org, with no elevation
asserted and no genuine grant required. Thirteen writes sat behind it:

| Router | Route | Floor |
|---|---|---|
| `contextual.ts` | `POST /:projectId/contextual/runs` | CONTRIBUTOR |
| `contextual.ts` | `POST …/runs/:runId/pause\|resume\|terminate\|continue\|continue-all` | CONTRIBUTOR |
| `contextual.ts` | `POST …/contextual/steering` | CONTRIBUTOR |
| `contextual.ts` | `POST …/contextual/react-check` | CONTRIBUTOR |
| `contextual.ts` | `POST …/contextual/drafts/:draftId/review` | CONTRIBUTOR |
| `contextual.ts` | `PUT …/contextual/segmentation` | PROJECT_LEAD |
| `contextual.ts` | `POST …/contextual/segmentation/generate` | PROJECT_LEAD |
| `contextual-bible-check.ts` | `POST …/contextual/bible-check` | MAINTAINER |
| `contextual-decisions.ts` | `POST …/contextual/decisions/:decisionId/:action` | CONTRIBUTOR |
| `contextual-decisions.ts` | …the same route's profile-slot `answer` floor | MAINTAINER |
| `team.ts` | `POST …/team/messages` | CONTRIBUTOR |
| `team-handoffs.ts` | `POST …/team/handoffs` | CONTRIBUTOR |
| `team-handoffs.ts` | `POST …/team/handoffs/:handoffId/assign\|answer\|resume` | CONTRIBUTOR |

**Why this is not "thirteen more un-gated writes".** Four reasons, and the
first two are what make this different from its six predecessors.

* **It spends the tenant's money, which no finding in this arc has done
  before.** [FACT] OPS-44 handed out a capability, OPS-51/53/56/58 wrote rows
  and content. This one buys model tokens on another org's account.
  `POST /contextual/runs`'s own comment says the AI-budget guard and the org
  credit guard run "BEFORE any work starts", and that one start "creates up to
  MAX_PROJECT_FILES runs". `continue` and `continue-all` "first buy budget —
  `continue` a batch, `continue-all` the whole remaining scope" (AQU-1300).
  `/contextual/bible-check` meters into `agent_cost_meter`. And the release
  gate's own header names this exact harm as the thing it was built to stop:
  any CONTRIBUTOR could "spend its org's model budget on work nobody switched
  on" (`auth-worker/src/lib/contextual/release-gate.ts`). AQU-1050 closed that
  door for contributors and left it open for every platform operator — the
  release flag is a per-project opt-in, not an authorization check, so on a
  tenant that *has* opted in it gates nothing here.

* **It is the agent-output approval gate, and its sibling was fixed three
  months ago.** [FACT] `CLAUDE.md`'s AQU-AGENT rule is that agent writes land
  as staged changesets behind a human approval gate, "never direct commits".
  `POST /contextual/drafts/:draftId/review` *is* that gate for the contextual
  pipeline: it calls `db/shared/contextual-runs.ts::reviewDraft`, which stamps
  `reviewed_by` and flips the draft to `applied` or `rejected`. `rejected` has
  no projection precondition at all (the `EXISTS` guard is added only for
  `applied`), so an un-elevated operator can discard a tenant's staged
  translation output outright. The approval gate next door —
  `routes/changeset-approvals.ts`, the Agent API's — was given exactly this
  elevation check by **OPS-47**. Two approval gates for agent-authored
  content, one gated since September, this one not: the ledger recorded
  `changeset-approvals.ts` as deciding and could not see this one at all.

* **It forges a voice in a record whose own code comment says that must be
  impossible.** [FACT] `routes/team.ts` on `POST /team/messages`: *"The author
  is the authenticated session, never the request body: a forged author is the
  one thing a shared history cannot survive."* That holds for the body and not
  for the grant — an operator with no role on the project posts into the
  tenant's channel under their own name, and `/team/handoffs/:id/answer`
  closes a human expert's open question in the same record.
  `team-handoffs-routes.test.ts` pins "the actor is always the authenticated
  session" for the same reason. The actor was never forged; the *authority to
  be an actor* was never checked. **[JUDGMENT** that this is the more useful
  way to read those two comments together.**]**

* **It steers the agent.** `/contextual/steering` appends steering that a
  parked run "wakes and re-kicks" to apply;
  `/contextual/decisions/:id/:action` answers the blocking questions the
  pipeline raised, and an `answer` on a profile-slot fact writes the project's
  own profile (`PROFILE_ANSWER_MIN_ROLE`, itself a second gate on the same
  broken helper); `PUT /contextual/segmentation` changes, in its own words,
  "what every future run drafts".

**The fix.** One new gate in the shared helper —
`auth-worker/src/routes/_contextual-helpers.ts::requireWriteRole` — applied at
all thirteen write sites, leaving the ten reads on `requireRole`:

```ts
const role = await resolveProjectRole(c.env, user, projectId)
// The genuine floor FIRST, so a contributor's refusal is byte-identical.
if (!role || role.level < floor) { … "you do not have sufficient access…" … }
const effective = await roleWithoutUnelevatedAdmin(c, user, projectId, role)
if (!effective || effective.level < floor) { … `elevation required to ${action}…` … }
return { ok: true, level: effective.level }
```

This is the OPS-53 / OPS-56 / OPS-58 shape, with two details worth naming:

* `roleWithoutUnelevatedAdmin`, not `projectElevationDenial`, for the reason
  `auth-worker/src/services/elevation-gate.ts` documents: `source ===
  "platform"` also describes an operator who is a genuine Maintainer of this
  project's own org, and refusing them would lock operators out of their own
  work rather than out of other tenants'. Two controls pin that.
* It returns the **de-escalated** level, where the pre-fix helper returned the
  resolved one. Three call sites feed `gate.level` onward — the lane read wall
  (`laneAccessResponse`) and the run's `role_snapshot` — and both should record
  what the caller genuinely holds rather than the platform contribution. For
  every non-admin the two values are identical, so this changes nothing for
  ordinary callers. **[JUDGMENT** that recording the genuine level is the right
  way round; it is the conservative direction, and the snapshot is what a later
  audit reads.**]**

**The reads are deliberately left open** (ten of them), on `requireRole` as
before. AQU-2003 priced un-elevated platform access as read-only on our own
content rather than refused, and 11-09, 11-16 and 11-23 left their reads open
on the same grounds. This pass does not overrule that, and records the same
disagreement 11-23 did — see Residual 2.

---

### OPS-61 — The platform-elevation census could not see reach through a shared helper, so four of the five routers carrying those writes were in no denominator this series has ever quoted — **FIXED** [FACT]

**What was wrong.** `scripts/platform-elevation-coverage.test.ts` decides which
route modules belong in the ledger with `reaches()`, a source-text test for
three things: a call to a platform-winnable resolver, a call to
`orgGuard`/`projectGuard`, or an elevation decision symbol. `contextual.ts`,
`contextual-bible-check.ts`, `contextual-decisions.ts` and `team.ts` match
**none** of the three — they import `requireRole` from
`_contextual-helpers.ts` and resolve nothing themselves. So all four were
absent from `LEDGER` altogether, and the first assertion (which fails in both
directions, by design) was satisfied, because it compares the ledger against a
`found` set computed the same blind way.

`team-handoffs.ts` was listed only by accident: it also calls
`resolveProjectRole` directly, in `resolveAssignee` — a lookup about the
*assignee*, not the caller. The one row the census did produce was the one
whose direct resolve had nothing to do with the hole.

**Why it matters more than a miscount.** [JUDGMENT] This is OPS-50's finding
reflected: OPS-50 fixed the census's blindness to a *decision* moved into a
shared guard and wrote the drift guard that stops the ledger decaying. The
same move hides *reach*, and the repo's own convention encourages that move —
`_contextual-helpers.ts` and `_integration-helpers.ts` both describe
themselves as internal helper modules rather than routers. So the ledger
under-reports exactly the refactor it should follow, and the number it reports
(24 of 55 covered) was measuring a smaller tree than it claimed. It is the
third time in this series that a control was trusted without being measured
(V4a, OPS-38); here the unmeasured control was the measuring instrument.

**The fix.** `reaches()` now follows `_`-prefixed local imports transitively
before giving up:

```ts
const reaches = (name, seen = new Set()) => {
  if (seen.has(name)) return false
  seen.add(name)
  if (reachesDirectly(sources.get(name) ?? "")) return true
  return helperImportsOf(name).some((dep) => reaches(dep, seen))
}
```

Only `_`-prefixed modules are followed, and that restriction is load-bearing
rather than stylistic: following **every** local import instead pulls in
`knowledge-internal.ts`, which imports `handleUpload` from `knowledge.ts` for
the bytes but re-resolves its own role through `resolveProjectRoleShared`
**without passing `adminEmails`** (`auth-worker/src/routes/knowledge-internal.ts`),
so it reaches no platform-winnable role and listing it would be a false
positive. Measured both ways before choosing: the narrow rule adds exactly the
four routers, the broad one adds five.

**What the ledger now says.** `_contextual-helpers.ts` is promoted to
`decides`; its five callers are recorded as `delegates`; the denominator moves
**55 → 59** and the covered count **24 → 30**. Two further guards were added
because the three ledger states cannot express what this file needed:

* `TARGET_LOOKUPS` — a narrow, documented exemption letting a `delegates`
  module still resolve a role when the resolve is about a third party.
  `team-handoffs.ts`'s `resolveAssignee` is its only entry, and the exemption
  pins the resolver, the enclosing function and the **call count**, so a second
  resolve — which could be a caller gate sidestepping the shared helper — fails
  rather than inheriting the exemption.
* **The read/write split guard.** The ledger states record *that* these
  modules delegate; they cannot record *which* of the helper's two gates each
  call site reached. The new assertion pins the counts per module (10 reads /
  13 writes), forbids a local copy of either gate (the shape `knowledge.ts`
  had before OPS-58 folded it in), and asserts the write gate still strips
  platform power. This is what keeps closed the three writes the behavioural
  suite cannot reach without a model round-trip — `POST /contextual/runs`,
  `/react-check` and `/segmentation/generate`.

---

## Residuals

1. **`resolveAssignee` answers truthy for a platform operator on every project
   — reported, not patched.** [FACT]
   `auth-worker/src/routes/team-handoffs.ts` resolves the *assignee's* role to
   decide whether a username may be asked a question, deliberately accepting
   any level ("a VIEWER who knows the language is exactly the expert a handoff
   is looking for"). Because `resolveProjectRole` contributes 700 for every
   operator, any platform operator is always assignable on any tenant's
   handoff. That is an un-elevated platform contribution reaching a product
   decision, but it grants the operator nothing they could not already read,
   and the natural fix (resolve the assignee genuinely) would stop operators
   being asked questions on their own projects. Recorded in `TARGET_LOOKUPS`
   where the next pass will see it. **[JUDGMENT** on severity.**]**
2. **The reads this pass left open include the tenant's staged translation
   output and the whole team channel.** Ten reads stay on `requireRole`, per
   AQU-2003 and the three passes before this one. Recording the disagreement,
   as 11-23 did for `/original`: `GET /contextual/drafts` returns the agent's
   proposed text for the tenant's files, and `GET /team/messages` returns the
   project's entire human + orchestrator conversation. Those are closer to the
   working content than to the operational metadata AQU-2003 had in mind when
   it priced un-elevated platform access as read-only. Deciding it is a product
   call about what platform support is for, not a patch. **[JUDGMENT]**
3. **The undecided queue is 29, and its head is `project-settings.ts` (OPS-48:
   1 write).** Read that count with suspicion — see framing note 4. The
   annotation is now in the ledger block itself rather than only here.
4. **A platform operator's run-start throttle is shared across every tenant.**
   [FACT] `countRecentContextualStarts(c.env.AQUILLA_PG, user.id)` keys
   AQU-1847's per-user start throttle on the user, so an operator's starts
   across many projects contend for one allowance. Post-fix this is
   unreachable un-elevated, so it is now a note about the throttle's shape
   rather than a live exposure. **[JUDGMENT]**
5. **Still outstanding and unchanged from earlier passes:** 10-26's audit of
   `integration_connections` / `integration_links` for rows written on platform
   authority; the `desktop-release-signing` Environment's required reviewers
   (OPS-40).
6. **This change IS walkable on a branch preview.** [FACT] The route 11-16 and
   11-23 verified still holds at this commit:
   `scripts/cloudflare-stack-preview.mjs` sets `ADMIN_EMAILS =
   "qa-admin@local.test"` and `ADMIN_REQUIRE_ELEVATION: "true"` on
   `aquilla-auth-preview`, and `isPlatformAdminEmail` is an OR over the
   allowlist and the `platform_admins` table, so no table row is needed. As
   `qa-admin@local.test`, on a project that account holds no grant on and that
   has Autopilot enabled: `POST /api/v2/projects/:id/team/messages` should
   answer **403 "elevation required to post to the team channel with
   platform-admin access"**; redeem the step-up code and the same post should
   succeed. Nothing here crosses the sync→auth seam, so the preview limitation
   in `docs/DEPLOYMENT-ENVIRONMENTS.md` does not apply.
7. **OPS-55 is not re-assessed here.** 11-23 established the provider is
   *flapping* rather than restored, and that the order is "restore the
   provider, then tighten". This pass adds no new evidence — a single run on
   this PR's head would be exactly the one-run inference 11-23 caught itself
   making — and leaves the recommendation unchanged.

---

## Verification

Each new assertion was confirmed **failing** against the pre-fix code before
the fix was applied — the series' standard decisive check.

* `auth-worker`: `src/__tests__/contextual-team-elevation.test.ts` — **21
  passing** (new file). Pre-fix (source changes reverted, suite unchanged):
  **9 failed, 12 passed**, and the nine are the finding. What the un-elevated
  operator actually got on a tenant project they hold no grant on:

  | Route | Pre-fix | Post-fix |
  |---|---|---|
  | `POST …/runs/:runId/terminate` | **200** — the tenant's running Autopilot run terminated | 403 |
  | `POST …/contextual/steering` | 400 — past the gate, stopped by body validation | 403 |
  | `POST …/drafts/:draftId/review` | **200** — the tenant's staged draft rejected | 403 |
  | `PUT …/contextual/segmentation` | **200** — segmentation replaced | 403 |
  | `POST …/contextual/bible-check` | 409 — past the MAINTAINER floor, stopped only by the Bible-data flag | 403 |
  | `POST …/team/messages` | **201** — posted into the tenant's channel | 403 |
  | `POST …/team/handoffs` | **201** — handoff raised | 403 |
  | `POST …/team/handoffs/:id/answer` | **200** — a contributor's open question closed | 403 |
  | `POST …/contextual/decisions/:id/dismiss` | **200** — blocking decision dismissed | 403 |

  The **12 that passed pre-fix are the controls, and still pass**: the
  tenant's own contributor posts, raises and reviews; the tenant's own lead
  changes the segmentation; a viewer below the floor gets the byte-identical
  pre-OPS-60 wording (`"you do not have sufficient access on this project"`);
  an operator who genuinely leads their own org's project writes un-elevated
  (the "do not lock the operator out" guard, OPS-51's lesson applied before it
  could bite); an **elevated** operator is admitted on the tenant project and
  the write then does happen (asserted on the draft row, not just the status);
  and all seven reads stay open to an un-elevated operator.
* Root: `npx vitest run --project app scripts/platform-elevation-coverage.test.ts`
  — **23 passing** (ledger rows promoted, write count corrected 1 → 13,
  denominator 55 → 59, tally 22/8/29, plus the new split guard). Verified both
  new guards bite: with the source fix reverted, `every module recorded as
  deciding still makes a decision` fails with `_contextual-helpers.ts: NO
  DECISION`, and `the contextual/team routers keep OPS-60's read/write gate
  split` fails too.
* `auth-worker`: all 30 `contextual*` + `team*` suites — **432 passing, 0
  failures** (56 s). These are what would break if either gate changed
  behaviour for an ordinary contributor, lead or maintainer; they include the
  release-gate, lane-wall and lane-identity suites, which are the heaviest
  users of the `gate.level` this change narrows.
* `auth-worker`: the twelve elevation suites — `source-linking-elevation`,
  `merge-sibling`, `credentials`, `admin-membership-elevation`,
  `changeset-approval-elevation`, `integration-guard-elevation`,
  `admin-elevation`, `org-members-admin-elevation`,
  `agent-connect-admin-elevation`, `termbase-subscription-elevation`,
  `member-scopes-elevation`, `knowledge-elevation` — **259 passing, 0
  failures.** The helper this pass reuses is unchanged and its other callers
  are unaffected.
* `npx tsc --noEmit` in `auth-worker`: **no error in any changed file.** The
  only output is the two `partyserver` `TS2307`s from `sync-worker`, whose
  package is not installed in this container — the same two the series has
  recorded since 09-28.
* `npx eslint` on all eight changed/new files: **0 errors.** One pre-existing
  warning (`no-useless-assignment` at `contextual.ts:789`, inside the
  stranded-run sweep) is present on `HEAD` as well and is untouched here.
* Root `npx tsc -b --force`: **exit 0, no diagnostics.**
* `pnpm run check:doc-pins`: **252 pins resolve across 424 docs.**
* **CI on the PR head** (`6a0c7072`, PR #2257): **16 checks green, 11 skipped,
  0 failures**, run in a clean container rather than this one — the stronger
  form of the two suite runs above. That includes both `auth-worker-tests`
  shards (where this pass's 21 new assertions run), all three `unit` shards
  (where the ledger guard runs), `lint`, `sync-worker-tests`,
  `agent-worker-tests` and `schema-migrations`. The `qa-walk` commit status is
  the one gate left pending, and it is set by the separate walk routine rather
  than by this suite; on PR #2173 (11-23) it settled an equally backend-only
  change as *"No UI claim to walk"*, and this change touches no UI either.
  Note for whoever repeats this: `mergeable_state` reads **`unstable`** rather
  than `clean` while that status is pending, and `check-runs` alone cannot see
  it — it is a legacy commit status, so `commits/:sha/status` is the second
  call you need before believing a PR is fully green.

Environment note, for whoever re-runs this: dependencies are **not** installed
in this container at session start. Use **`pnpm install --ignore-scripts`** at
the repo root and **`pnpm install`** in `auth-worker` (it is its own pnpm
workspace root); the root install is required even for auth-worker's own
suites, because `auth-worker` imports from `../src` and `../db`. Both
succeeded here, as on 11-16 and 11-23.

---

_Re-run the mechanical parts of this review with: `npx vitest run --project app
scripts/platform-elevation-coverage.test.ts && cd auth-worker && npx vitest run
src/__tests__/contextual-team-elevation.test.ts
src/__tests__/contextual-routes.test.ts
src/__tests__/team-handoffs-routes.test.ts`._
