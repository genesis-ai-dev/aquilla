# Operational Security Review — 2026-12-07

_Continues the standing series. Most recent entry: `docs/OPSEC-REVIEW-2026-11-30.md`.
New findings continue the **OPS-n** series at **OPS-62**._

**Scope for this pass: authentication & session management** — the Monday slot.

1. **A concurrent pen-test pass on this exact scope landed hours earlier, and
   again did not collide.** [FACT] `e5484548` (12-07, "[Pen test]
   Authentication & session management", AQU-2872) capped six-digit second
   factors per 24 hours, stopped the password-reset lock refusing the owner's
   real link, and charged access-link PIN guesses before comparing them. It
   touched `routes/auth.ts`, `routes/access-links.ts`,
   `routes/account-security.ts`, `routes/admin-totp.ts`, `routes/admin.ts`,
   `utils/rate-limit.ts` and `lib/account-security.ts`. This change touches
   none of them. It wrote no review document, so as with the sixteen before it
   its findings carry no OPS-n — the **seventeenth** such pass. 11-23's
   accidental scheduling fix has now held for three weeks: **a queue that names
   the next file is a collision-avoidance mechanism**, and the ledger sent this
   pass to a file nobody else had open. `project-settings.ts` was last touched
   by `de50ac91` (12-04, AQU-2845, a read).

2. **The handed-forward queue was right about where to look and wrong about the
   size of it for the third week running.** 11-30 left `project-settings.ts` as
   the head (*"OPS-48: 1 write"*) and told the next pass to read that number
   with suspicion. It is **seven** writes: the settings blob, five lane-row
   writes behind the Languages card, and the split-cast copy. The series' own
   tally of this error is now OPS-58 (2 recorded, 6 found), OPS-60 (1 recorded,
   13 found) and OPS-62 (1 recorded, 7 found).

3. **This time the ledger was not blind — it had simply never opened the
   file.** [JUDGMENT] OPS-61's miscount had a mechanical cause (reach through a
   shared helper was invisible to the census). This one does not:
   `project-settings.ts` was in the ledger, listed, ranked, and its routes are
   registered in the file where the census could see them. OPS-48 ranked 50-odd
   route modules by reading registrations in one pass, and that ranking has
   been carried forward as if it were a count ever since. So the fix this pass
   makes to the instrument is not another arm on `reaches()` but a **measured**
   queue: the next three heads were re-counted by grep at this commit, and the
   ledger block now carries those counts with the method that produced them.

4. **The second door into the same blob was already closed, for a reason worth
   recording.** [FACT] `sync-worker/src/external/commands-patch-settings.ts`
   writes project settings through the same shared merge, behind
   `SETTINGS_REQUIRED_ROLE = ROLE.MAINTAINER`. It resolves with
   `resolveProjectRoleShared(db, { id: cred.userId }, projectId)` — **no
   `adminEmails` argument**, which is the parameter that contributes the
   platform level (`db/shared/project-roles.ts`). So the external Agent API
   path cannot be won with platform power at all, and the fix below is the only
   door that needed one. This is the same accident of construction OPS-61 found
   in `knowledge-internal.ts`, and it is load-bearing both times.

Every finding is labelled **FACT** (verified against a file:line or reproduced
at this commit) or **JUDGMENT** (reasoned inference). No survey agent was used.

---

## Findings

### OPS-62 — Seven project-settings and lane-row writes are satisfied by un-elevated platform-admin power on every project on the platform: the settings blob where the project's own access floors live, the five writes behind the Languages card (including the lane grants a new language hands out, and the archive that write-locks a busy lane), and the voice-cast copy — **FIXED** [FACT]

**The mechanism, in one line.** `resolveProjectRole` pushes
`{ source: "platform", level: 700 }` for every platform operator
(`auth-worker/src/services/project-permissions.ts`), and every floor this
router uses is below it:

| Route | Floor | Pre-fix, as an un-elevated operator on a tenant project |
|---|---|---|
| `PUT\|PATCH /:projectId/settings` | `SETTINGS_WRITE_MIN_ROLE` = MAINTAINER (600) | **200** — blob replaced, version bumped, `updated_by` = the operator |
| `POST /:projectId/lanes` | `languageEditMinRole` (PROJECT_LEAD 500 by default) | **201** — a new language on the tenant's project |
| `PATCH /:projectId/lanes/:laneId` | same | **200** — lane renamed / re-languaged |
| `POST …/lanes/:laneId/records-audio` | same | **200** |
| `POST …/lanes/:laneId/delivers` | same | **200** |
| `POST …/lanes/:laneId/archive` | same | **200** — lane write-locked |
| `POST /:projectId/split-casts` | `ROLE.PROJECT_LEAD` (500) | 422 — past the gate, stopped by the split-piece check |

Every one of those was reproduced at this commit against a project the
operator holds no grant on, with `ADMIN_REQUIRE_ELEVATION=true`.

**Why this is not "seven more un-gated writes."** Four reasons.

* **The settings blob is where this project's own access floors live.** [FACT]
  `visibilityFloorWriteRefusal` (AQU-1771) and `importFloorWriteRefusal`
  (AQU-2305) enforce *stricter than the org*, not *unchanged* — so an operator
  could loosen a tenant's project-level `rosterViewMinRole`,
  `memberProgressViewMinRole` and import floor back to the org value, and flip
  `projectLeadsManageVoices`, which is the switch the voice wall reads when it
  decides whether a lead may save voices for lanes they cannot see. A write
  that can lower a floor is an access-control write, whatever table it lands
  in.
* **Creating a language writes lane grants.** [FACT] `POST /lanes` takes a
  `grants` body of up to 500 user ids and 200 team ids (AQU-2355) and writes
  them through `applyNewLaneGrants` — the same `project_member_lane_roles`
  rows the read wall enforces, and the ones **OPS-56** closed one PUT away from
  here. The route's own comment says a lane grant "grants only the lanes it
  lists"; who may hand one out was never checked against anything but a floor
  platform power clears.
* **Archiving a lane is a hard write-lock on other people's work.** [FACT]
  AQU-1462/1463 made archiving a write-lock, and this router says so in its own
  words: archiving a busy lane "interrupts a translator mid-session". The only
  refusal left is the last active lane. This is the first finding in this arc
  whose harm is availability rather than confidentiality or integrity.
  **[JUDGMENT** on that framing.**]**
* **It steers the agent, from the other side of OPS-60.** [FACT]
  `translationInstructions` (AQU-2342) and `draftingSettings` (AQU-2259) are
  stored in this blob and ride in every drafting prompt; `ttsSettings` is what
  the voice pipeline reads. OPS-60 closed the door that *starts* agent work on
  a tenant's project; this one wrote the instructions that work follows.

**The fix.** Three gates in `auth-worker/src/routes/project-settings.ts`, all
of the OPS-53 / OPS-56 / OPS-58 / OPS-60 shape — strip platform power unless
the session is elevated, then re-apply the route's own floor to what genuinely
remains:

* `denyLanguageWriteOrElevation`, the **write** twin of the existing
  `denyLanguageWrite`, at all five lane-row write sites. The genuine floor is
  checked first, so an ordinary caller's refusal stays byte-identical
  (`languageWriteDenial`, with its `role_required` role/source detail) and only
  an operator resting on platform power sees `elevation required to change this
  project's languages with platform-admin access`.
* The settings blob write **de-escalates once, at the top**, and lets the
  existing gate judge what genuinely remains. That is deliberate and is the one
  structural difference from OPS-60: the floor on this route is not one number
  but a maintainer gate plus five key-exact carve-outs (`autopilotEnabled`,
  `countStructuralCells`, `alignmentSeeds`, the default Parallel Bibles, and
  the lead voice write), each with its own floor, and **all five are below
  700**. Running the whole existing ladder on the de-escalated role needs no
  second copy of it and cannot fall open. For a non-admin
  `roleWithoutUnelevatedAdmin` returns its argument on the `source` check
  alone, so nothing about an ordinary save changes.
* `roleWithoutUnelevatedAdmin` again on `POST /split-casts`, after its
  PROJECT_LEAD check.

Two details worth naming:

* `roleWithoutUnelevatedAdmin`, not `projectElevationDenial`, for the reason
  `services/elevation-gate.ts` documents: `source === "platform"` also
  describes an operator who is a genuine Maintainer of this project's own org,
  and refusing them would lock operators out of their own work rather than out
  of other tenants'. Two controls pin that.
* On the settings route the de-escalated role is also what the **read wall**
  and AQU-1771's floor check see. An operator resting on platform power never
  reaches them now; one with a genuine grant is judged on that grant. That is
  the conservative direction and the same choice OPS-60 made in returning the
  de-escalated level. **[JUDGMENT]**

**The reads are deliberately left open** — `GET /settings`,
`GET …/lanes/grant-candidates` and `GET …/lanes/:laneId/last-change`. AQU-2003
priced un-elevated platform access as read-only on our own content rather than
refused, and 11-09, 11-16, 11-23 and 11-30 left their reads open on the same
grounds. This pass does not overrule that, and records the same disagreement
its predecessors did — see Residual 2.

---

### OPS-63 — The create-lane offer list is a roster read gated only by the language floor, so the two controls that exist for hiding a project's members from its leads did not cover it — **FIXED** [FACT]

**What was wrong.** `GET /api/v2/projects/:id/lanes/grant-candidates`
(AQU-2355) returns `username` and `displayName` for every direct member below
Maintainer who holds a grant on another target lane, and
`POST /:projectId/lanes` validates its `grants` picks against the same list.
Both were gated by `denyLanguageWrite` alone — the org's `languageEditMinRole`
(PROJECT_LEAD 500 unless an org stored something stricter) — and consulted the
roster floor nowhere.

AQU-1308 is explicit about what that floor is: the project-roster floor is the
**lower** of the org's `rosterViewMinRole` (AQU-485, default MAINTAINER 600)
and its `assignmentMinRole` (AQU-1037, default PROJECT_LEAD 500), raised by the
project's own stricter value (AQU-1771), and *"an org that genuinely wants the
roster hidden from its leads must raise `assignmentMinRole` to match"*. On the
defaults that resolves to 500 — the same as the language floor — so **this is
not a default-path finding**, and the fix changes nothing for anyone on
defaults. It bites in exactly the two cases where someone had deliberately set
one of those controls and this route ignored it:

* the org raised `assignmentMinRole`, doing precisely what AQU-1308's comment
  tells it to do, and the offer list kept naming people to its leads;
* the project closed its own roster, which is the case AQU-1771 added
  `stricterProjectFloor` for — its own comment says the alternative "would let
  a project lead read a roster the project closed to them".

**Why it is worth an OPS-n rather than a residual.** [JUDGMENT] A floor that
only some doors honour is worse than no floor, because the org that set it
believes the roster is hidden. And the two surfaces this route duplicates —
`GET …/members` and the mention candidates — both resolve through
`getProjectRosterListFloor`; this one simply never asked.

**The fix.** `rosterNamesHiddenFrom` in the same router, using
`getProjectRosterListFloor` — the same resolver the member-list routes use, so
there is one answer to "may this caller name this project's members" rather
than two. Below the floor, the read answers `people: []` with an additive
`rosterHidden: true` (the wording `GET …/members` and the org routes already
use), and the write strips the people half of the offer before validating
picks, so a `userIds` pick fails `unofferedPicks` with a 400 instead of writing
a grant. **Teams are untouched**: a team's name and size are what AQU-2563
attaches to the project, not roster rows.

**What this does NOT do, stated plainly:** it does not hide the offer list from
a platform operator. `resolveProjectRole` answers 700 for them, which is above
any roster floor, and OPS-62 deliberately left this router's three reads open
under AQU-2003. So OPS-63 is a tenant-internal control — it makes the two
roster settings mean what they say to the tenant's own leads — and the
platform-side read is Residual 2's recorded disagreement, not something this
finding closes. **[JUDGMENT** that keeping the two decisions separate is
right: changing the read policy is a one-line change in four routers and a
product call this series has declined four weeks running.**]** The client already treats an absent
`people` as "offers nobody, and the lane is still created"
(`src/lib/sync/project-settings.ts::fetchNewLaneGrantCandidates`), so a hidden
roster degrades the create-lane step rather than breaking it.

---

## Residuals

1. **The queue's remaining write counts are still OPS-48 rankings, and three
   of them are now measured.** The ledger block records what the method was:
   `ai-smart-edits.ts` is **three** POSTs, not one, and two of them
   (`/suggest`, `/llm`) are paid model calls — `/suggest` and `/feedback` sit
   at `ROLE.VIEWER` (100), which is a lower floor than anything this arc has
   gated. `ai-interventions.ts` and `agent-artifacts.ts` look like the single
   CONTRIBUTOR write each that OPS-48 recorded. Measured by grep over route
   registrations and their floors at this commit — a better starting point than
   a ranking, still not evidence of how much. **`ai-smart-edits.ts` is the new
   head.**
2. **The reads this pass left open include a member's name and last activity
   time.** `GET …/lanes/:laneId/last-change` exists to answer "is anyone still
   working in this lane?" before a PM locks it, and its own comment says
   "nobody below that floor can read a member's name and activity time out of
   it" — which was true of the floor and not of platform power. It stays open
   under AQU-2003, as does `GET /settings` (the whole blob: AI config,
   validation thresholds, voice library). Recording the disagreement, as 11-23
   and 11-30 did: these are closer to the working content than to the
   operational metadata AQU-2003 had in mind. Deciding it is a product call
   about what platform support is for, not a patch. **[JUDGMENT]**
3. **`POST /lanes`'s own 500-user / 200-team `grants` cap is unchanged.** It is
   now unreachable un-elevated on another tenant, so this is a note about the
   shape of the cap rather than a live exposure. **[JUDGMENT]**
4. **Still outstanding and unchanged from earlier passes:** 10-26's audit of
   `integration_connections` / `integration_links` for rows written on platform
   authority; the `desktop-release-signing` Environment's required reviewers
   (OPS-40); OPS-61's `resolveAssignee` residual, which stays recorded in
   `TARGET_LOOKUPS`.
5. **This change IS walkable on a branch preview.** [FACT] The route 11-16,
   11-23 and 11-30 verified still holds at this commit:
   `scripts/cloudflare-stack-preview.mjs` sets `ADMIN_EMAILS =
   "qa-admin@local.test"` and `ADMIN_REQUIRE_ELEVATION: "true"` on
   `aquilla-auth-preview`, and `isPlatformAdminEmail` is an OR over the
   allowlist and the `platform_admins` table, so no table row is needed. As
   `qa-admin@local.test`, on a project that account holds no grant on:
   `POST /api/v2/projects/:id/lanes` should answer **403 "elevation required to
   change this project's languages with platform-admin access"**; redeem the
   step-up code and the same create should succeed. Nothing here crosses the
   sync→auth seam, so the preview limitation in
   `docs/DEPLOYMENT-ENVIRONMENTS.md` does not apply.
6. **OPS-55 is not re-assessed here.** Unchanged from 11-23 and 11-30: the
   order is "restore the provider, then tighten", and this pass adds no new
   evidence.

---

## Verification

Each new assertion was confirmed **failing** against the pre-fix code before
the fix was applied — the series' standard decisive check.

* `auth-worker`: `src/__tests__/project-settings-elevation.test.ts` — **17
  passing** (new file). Pre-fix (source reverted, suite unchanged): **9 failed,
  8 passed**, and the nine are the finding — the seven writes in the table
  above, plus the two that assert the tenant's blob and lane rows are left
  alone and that the `grants` body writes nothing. The **8 that passed pre-fix
  are the controls, and still pass**: the tenant's own maintainer writes the
  blob; the tenant's own lead creates, renames and archives a lane; a
  contributor below the floor gets all three byte-identical pre-OPS-62
  refusals; an operator who genuinely maintains their own org's project writes
  un-elevated; an **elevated** operator is admitted on the tenant project and
  the write then does happen (asserted on the stored blob and on
  `lanes.archived_at`, not just the status); and all three reads stay open.
* `auth-worker`: `src/__tests__/lane-grant-roster-floor.test.ts` — **8
  passing** (new file). Pre-fix: **4 failed, 4 passed**. The four failures are
  OPS-63 (the lead is named people, and grants a lane to them, under a raised
  `assignmentMinRole` and under a project-closed roster); the four that passed
  are the controls that matter most here — the **default path is unchanged**
  (a lead is still offered the roster and still grants the new lane), and a
  caller above the floor still is.
* Root: `npx vitest run --project app scripts/platform-elevation-coverage.test.ts`
  — **24 passing** (`project-settings.ts` promoted to `decides`, its write
  count corrected 1 → 7, tally 23/8/29, denominator unchanged at 60, plus the
  new read/write split guard). Verified both guards bite: with the source fix
  reverted, `every module recorded as deciding still makes a decision` fails
  with `project-settings.ts: NO DECISION`, and `project-settings.ts keeps
  OPS-62's read/write gate split` fails too.
* `auth-worker`: all 39 `project-settings*` + `*lane*` suites — **348 passing,
  0 failures** (51 s). These are what would break if either gate changed
  behaviour for an ordinary contributor, lead or maintainer; they include the
  read-wall echo, voice-lead, language-scope, lane-create-grants and
  lane-perms-baseline suites, which are the heaviest users of the role this
  change narrows.
* `auth-worker`: the thirteen elevation suites — `source-linking-elevation`,
  `merge-sibling`, `credentials`, `admin-membership-elevation`,
  `changeset-approval-elevation`, `integration-guard-elevation`,
  `admin-elevation`, `org-members-admin-elevation`,
  `agent-connect-admin-elevation`, `termbase-subscription-elevation`,
  `member-scopes-elevation`, `knowledge-elevation`,
  `contextual-team-elevation` — **284 passing, 0 failures.** The helper this
  pass reuses is unchanged and its other callers are unaffected.
* `npx tsc --noEmit` in `auth-worker`: **no error in any changed file.** The
  only output is the two `partyserver` `TS2307`s from `sync-worker`, whose
  package is not installed in this container — the same two the series has
  recorded since 09-28.
* `npx eslint` on all four changed/new files: **0 errors, 0 warnings.**
* Root `npx tsc -b --force`: **exit 0, no diagnostics.**
* `pnpm run check:doc-pins`: **257 pins resolve across 425 docs.**

**One unsound assertion found while running the regression surface, and
fixed here.** [FACT] `access-links.test.ts`'s mint case pinned "the PIN is
stored hashed, never in plaintext" with
`expect(row.pin_hash).not.toContain("4821")`. `pin_hash` is
`scrypt:N:r:p$salt$digest` with a **128-hex-character** digest, so a
four-digit PIN appears somewhere inside it with probability ~125 x 16^-4 ≈
**0.19%, about one run in 520** — it failed once in a full `auth-worker` run
on this branch and passed in isolation. Captured instance:
`…6a65152a48219393…`, the PIN at offset 147 of the digest. The assertion also
proved nothing in either direction: a hash legitimately contains arbitrary
digit runs, and one containing none would be no safer. It now asserts on the
hash's three sections — scheme prefix, a non-empty salt, a 128-hex digest, and
that none of them (nor the whole string) **is** the PIN — which refuses a
plaintext store on four counts, an unsalted one on three, and a truncated
digest on one. Pre-existing (it arrived with the file in `2389ae37`) and
unrelated to this pass's subject; fixed because it is a random red in a
required shard. **[JUDGMENT** that a sound assertion beats a re-run.**]**

Environment note, for whoever re-runs this: dependencies are **not** installed
in this container at session start. Use **`pnpm install --ignore-scripts`** at
the repo root and **`pnpm install`** in `auth-worker` (it is its own pnpm
workspace root); the root install is required even for auth-worker's own
suites, because `auth-worker` imports from `../src` and `../db`. Both
succeeded here, as on 11-16, 11-23 and 11-30.

---

_Re-run the mechanical parts of this review with: `npx vitest run --project app
scripts/platform-elevation-coverage.test.ts && cd auth-worker && npx vitest run
src/__tests__/project-settings-elevation.test.ts
src/__tests__/lane-grant-roster-floor.test.ts
src/__tests__/project-settings-language-scope.test.ts
src/__tests__/lane-create-grants.test.ts`._
