# 0014 — Direct dev commits on the release line

*Decided and recorded 2026-11-20. No Linear issue yet. Amended 2026-12-11:
items 7 to 9, after a catalog commit picked around a held PR failed a
release build.*

## Context

A release branch is production's tagged tip plus cherry-picks of what merged
to `dev` since. The planner found that work by PR number: a first-parent
commit whose subject was not a PR merge was skipped. It was never picked,
never listed as held, and in no release notes.

Commits do reach `dev` without a PR. Two shell commits were pushed on
2026-11-09; a release branch went red four days later because it lacked
their version bump. From 2026-11-14 a job pushed a localization commit
most mornings, six by 2026-11-20: the locale catalogs and their
source-hash sidecar, with keys appended to every locale. The release line
never got those lines, so each later PR that appended locale keys
conflicted in the sidecar. On 2026-11-20 two approved PRs were listed as a pick conflict on
every hourly cut, and the hint could not name what they needed, because
what they needed was not a PR.

The job that pushes those commits is not in this repository.

*2026-12-11.* A catalog is typed against the English keys, so a catalog key
whose English string is not on the branch does not compile. #2360 added the
string `nav.outbox.waiting` and was held on its walk. 07baa5987 translated
it into all 18 catalogs and, being catalog-only, was picked.
`release/2026/12/11-09` failed `pnpm run build` with TS2353 in every
locale, and every later cut would have picked the same commit again.

Holding the catalog commit until its PR ships was the other fix. It was
rejected for the reason this record exists: 26 of the 136 commits that
reached `dev` from 2026-11-27 to 2026-12-11 touch the hash sidecar, and
each of them would conflict behind a held catalog commit.

## Decision

1. A direct commit is planned, in its dev position, like a PR merge.
   `scripts/release-plan.mjs::unreleasedPrs` returns it with `direct: true`,
   its sha and its subject. Only a direct commit that changes no file is
   left out: there is nothing to pick.
2. Its files decide whether it is ready. A commit that touches only
   generated locale catalogs, as `scripts/release-plan.mjs::isLocaleCatalogOnly`
   reads them, is picked by the cut with `git cherry-pick -x`, with no walk.
   The catalogs are generated data, the same commit lands every day, and
   the release branch's own suite runs the catalog check on the result.
3. Any other direct commit is held with the reason
   `scripts/release-plan.mjs::NOT_A_PR`, and is listed on every cut until a
   person acts. `scripts/release-plan.mjs::prHolds` reads no walk, no gate
   and no label for a direct commit: none of them can exist without a PR.
4. A person releases a held direct commit by picking it onto a release
   branch with `git cherry-pick -x`. The pick is the sign-off. The steps
   are in `docs/RELEASE-RISK-GATES.md`, section 3.
5. Production carries a direct commit when the tagged tip has its
   `(cherry picked from commit <sha>)` line, which
   `scripts/release-plan.mjs::releasedMarks` reads. A PR has a second key,
   the number in its subject. A direct commit has only this one.
6. A pick that conflicts can name a held direct commit as what it needs:
   `scripts/release-cut.mjs::dependencyHint` answers with its short sha.
7. A catalog-only pick is checked for what it wrote
   (`scripts/release-cut.mjs::buildReleaseBranch`). Each key it added to a
   catalog module (`scripts/release-catalog-keys.mjs::addedCatalogKeys`)
   must have its English source on the branch at that point, under
   `src/lib/i18n/namespaces/`
   (`scripts/release-catalog-keys.mjs::englishKeysIn`). A key that has none
   is taken out of the catalogs
   (`scripts/release-catalog-keys.mjs::dropCatalogKeys`) and the pick is
   amended. The rest of the commit stays, the hash sidecar whole, so
   commits that append below its lines still apply.
8. A pick amended that way is not released. Where `-x` wrote its line the
   commit carries a marker (`scripts/release-catalog-keys.mjs::partialPickLine`)
   with the keys left out and the held entries whose own diff adds their
   English. `scripts/release-plan.mjs::releasedMarks` reads it, the plan
   keeps listing the commit, and `scripts/release-plan.mjs::catalogWaitHolds`
   holds it while every entry it needs is held. The reason
   (`scripts/release-catalog-keys.mjs::catalogWaitReason`) names those
   entries in the release notes, the run summary and the hourly nudge
   (`scripts/release-hold-nudge.mjs::holdNudge`).
9. When an entry it needs is ready, the cut does not pick the commit
   again. It puts back the keys whose English has arrived, from the dev
   commit's own catalogs, each in its place
   (`scripts/release-catalog-keys.mjs::restoreCatalogKeys`). The commit
   that puts back the last of them ends with the `-x` line, which releases
   it. Items 7 to 9 hold for a catalog-only pull request too (the fill's,
   record 0021): `scripts/release-plan.mjs::splitReleased` ranks the marker
   above the PR number in the pick's subject.

## Consequences

- A catalog-only commit ships with no person and no walk. That is as much
  trust as a docs-only PR gets. Until 2026-12-11 the check was by file
  name alone. The cut now also reads which keys the commit added (item 7).
  It still does not read the translated text.
- While a held PR waits, the release line's catalogs lack the lines dev
  has for its strings. A later catalog commit that changes a line next to
  them conflicts, and its reason names the partly picked commit. That is
  the cost of item 7; a held catalog commit would cost every commit that
  touches the sidecar.
- A partly picked commit is listed as held on every cut until its keys are
  in. Nobody picks it: releasing the PR it names is what moves it.
- The two readers go by the line shapes the generators write.
  `scripts/release-catalog-keys.test.ts` runs both over the committed
  namespaces and catalogs and fails when one grows a shape they cannot
  read.
- A held direct commit is repeated in every cut's notes. That is the
  intent: before this record the same commit was repeated nowhere.
- Releasing one means a person pushes to a release branch. There is no
  label to click.
- A direct commit picked by hand without `-x` is not seen as released. The
  cut tries it again, or lists it again, until someone records it.
- `plan.prs` and `plan.held` now hold entries without a `number`. Anything
  that reads the plan has to name an entry through
  `scripts/release-plan.mjs::entryLabel`, not by number.
- The walk lookup skips direct commits
  (`scripts/release-plan-walk.mjs::fillWalks`), so a PR that GitHub happens
  to associate with the sha can never lend the commit its approval.

## Not covered yet

- An approval for a direct commit that does not need a push to a release
  branch, such as a trusted comment on the commit.
- Dismissing a direct commit that should never ship. Today that is a pick
  of the commit and of its revert, or a hand-written marker for each.
- Direct commits that touch only docs or tests. They are held like any
  other; only locale catalogs are picked.
- A plan made while a release is in flight lists nothing as held, so a
  direct commit pushed after a cut first appears in the next cut's notes.
- A direct merge commit hides the first-parent commits of the side it
  merged in, PR merges included. The merge itself is now listed as held;
  the PRs inside it are still not listed one by one.
- A pull request that is not catalog-only and adds a catalog key whose
  English is in a held PR. Its pick is not checked; the build fails at
  release verify as before.
- A left-out key whose English never ships (the PR is reverted on dev).
  The commit stays listed until a person records it with an empty commit
  that carries its `-x` line, as `docs/RELEASE-RISK-GATES.md` section 3
  describes for an empty pick.
- `src/lib/i18n/translation-baseline.json` is left as the picks made it.
  Nothing the release branch builds reads it.
- A release branch whose only change would be a partly picked commit is
  not cut. Its translations wait for the next cut that picks something.
