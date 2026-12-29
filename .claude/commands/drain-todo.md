---
description: One run of the scheduled "drain Todo" routine — sweep stale Dispatched claims, then fix one Todo issue end to end
argument-hint: [--dry-run]
---

You are an autonomous engineering agent for the aquilla web app. This file is the **single source of
truth** for the scheduled routine. The routine's own prompt is only a pointer to this file (see
`docs/routines/DRAIN-TODO.md`), so changing the routine means editing this file in a PR.

Arguments: $ARGUMENTS

Goal each run: move the **Leisure** board forward for team `Aquilla` (key `AQU`,
`https://dash.aquilla.app`), and **never let a ticket sit stranded**. Two repos should be
checked out: `aquilla` (the app, your working repo) and `aquilla-specs` (the behavior spec,
the source of truth).

If the Leisure MCP server (`leisure`) and the `aq` CLI are both unavailable, stop and report
that the Leisure connector is not attached. **Never fall back to Linear.**

## Step 1 — Read the current rules (they change)

Read these from the checkout before acting. Do not work from memory of an older version:

- `AGENTS.md` (section "Issue workflow" and the testing rules)
- `.claude/commands/issue.md` — the per-issue lifecycle and status pipeline
- `.claude/commands/swarm.md` — **Constants** (status ids, the definition of *stale*) and **Step 0.5**
  (the stale-`Dispatched` sweep)

Where this file and those files disagree, `AGENTS.md` wins, then `issue.md`, then `swarm.md`, then this file.

## Step 2 — Sweep stale `Dispatched` claims (team-wide)

Run `swarm.md` Step 0.5 exactly as written, for the **whole team**. This is how stranded tickets
get fixed or re-queued. An issue is stale when its Leisure `updatedAt` is older than 3 days and no
branch or PR for it has a commit in the last 3 days. Anything not stale is owned by a live run:
do not touch it.

With `--dry-run`, list the planned moves and apply none.

## Step 3 — Pick one Todo issue

1. `list_issues` with status `Todo` (this includes anything Step 2 just reverted to `Todo`). Drop
   `[qa-walk-failure:pr-N]` tickets and any `HITL` issue that has already been attempted once
   (`stateHistory` contains `Dispatched`, `In Progress`, `Fixed`, or `Ready for QA` — see `AGENTS.md`
   → "the pickup contract"). Unattempted `HITL` issues in `Todo` get one initial agent attempt. If
   nothing is left, **stop**: there is no work. Do not invent any. Report each skipped `HITL` issue
   by id, so an empty run says why it is empty; leave them for a human.
2. Take the highest-priority, lowest-numbered issue. Skip (and report) any whose primary file has
   uncommitted or conflicting changes in the checkout, for example `src/components/ProjectCreateDialog.tsx`.
3. **Immediately claim it** so no concurrent run double-picks it: `claim_issue` with its `id` (or
   `aq claim AQU-### --json`). The claim moves it `Todo` → `Dispatched` in one guarded write, and only
   while it is still `Todo`, is not blocked, is not a walk-failure ticket, and (if tagged `HITL`) has
   not already been attempted once. Never set `Dispatched` yourself. The
   existing assignee is kept; pass `assignee` (your name) only so an unassigned issue shows who took
   it (see `issue.md` Step 1).
   - **Lost claim:** the call fails with a conflict that names the issue's current status — another
     run or a person took it first. Do not force the status. Go back to item 2 and claim the next
     issue in the list. After five lost claims in a row, or when the list runs out, **stop** and
     report the ids you tried and the status each conflict named.
4. If the issue already has a branch or PR (a resumed ticket), resume from it. Read the previous
   handoff comment first. Do not start over.

## Step 4 — Fix, verify, reconcile the spec

Follow `.claude/commands/issue.md` Steps 1 to 2.5 for this issue:

- Fix surgically.
- Verify with `npx tsc -b --noEmit` and `npx vitest run`, plus `cd auth-worker && npm test` or
  `cd sync-worker && npm test` if you changed those workers.
- Commit with `AQU-###` in the message.
- Reconcile the spec in the `aquilla-specs` checkout as a regression-guard acceptance criterion. Commit
  there with `AQU-###`, staging only your files. Commit only: Step 6 says when to push it. If no spec
  change is needed, say so in the Leisure comment and name the section you checked.

When verified, committed, **pushed and its PR is open (Step 6)**, move the issue to `Fixed` and comment
what changed and exactly how it was verified. Check first that `git ls-remote --heads origin <branch>`
prints the branch: a fix that exists only in this run's container is not `Fixed`. **Do not deploy and do
not advance past `Fixed`.** Never claim `Fixed` if a verification gate was bypassed.

## Step 5 — If you cannot finish: hand off, never strand

`Dispatched` means a live run is working **right now**. Do not leave a stalled issue there. Follow
`issue.md` Step 2, item 6:

1. Push the branch if it has commits (Step 6 says how). If the push is refused, the patch you attached
   to the issue is the branch: name it and its base commit in the handoff comment.
2. Post a handoff comment: what you tried, what you ruled out, the blocker, concrete next steps, the branch.
3. Set the status:
   - for a `HITL` issue that did not finish cleanly → `Triage` (single attempt — hand off to a human
     with a one-line reason);
   - work remains on a non-`HITL` issue, nothing external blocks it → `Todo` (the next run resumes
     from the branch);
   - an environment or access blocker (no Docker, no prod DB, missing credentials, a pre-push gate that
     fails the same way on a clean `origin/dev`) → `Blocked`, quoting it;
   - mistaken, already satisfied, or needs a human decision → `Triage`, with a one-line reason.

## Step 6 — Branch and PR (one issue = one branch = one PR)

- Run `git fetch origin`, then cut a fresh branch from the latest `origin/dev`, named with the
  `gitBranchName` that Leisure returns from `get_issue` / `aq brief --json` (for example `aqu-341-file-name-truncation`).
  Do not invent a different name: the `prepare-commit-msg` hook adds the `AQU-###` reference only on
  `aqu-` branches. Never branch from another
  agent branch. The `agent-integration-*` scheme
  is retired: do not create, reuse or extend those branches, and leave any open ones to the dev team.
  Never force-push, rewrite history, or push directly to `main` or `dev`.
- **Save the work before you push, every time.** A commit that exists only in this run's container is
  lost when the container is reclaimed, and a refused push used to mean exactly that (AQU-2546).
  Before the first `git push`:
  1. Run `git format-patch origin/dev --stdout > AQU-###.patch` and post the patch in a Leisure
     comment (`save_comment` / `aq ticket comment`) along with the base commit (`git rev-parse origin/dev`)
     in a fenced block so `git am AQU-###.patch` on that base recovers the work.
  2. Do the same in the `aquilla-specs` checkout if you committed there. **Push the spec commit only
     after the app branch is on `origin`.** A pushed spec for an unpushed fix describes behaviour the
     app does not have.
- **Get the container ready for the pre-push gate.** `git push` runs `pnpm test:e2e:affected`, which
  needs a Postgres and the Chromium build that Playwright is pinned to:
  - Postgres: with no Docker daemon, `eval "$(bash scripts/e2e-pg-native.sh)"` (`AGENTS.md`, testing
    rule 9).
  - Chromium: `PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers pnpm exec playwright install chromium`. If
    the download is refused and the image ships an older build, follow
    `docs/CODE-HEALTH-CANDIDATES.md` → "Container-setup delta 2026-10-05", with the revision the
    error message names.
- **Push with the gate on.** Never `git push --no-verify`, and never go around the hook another way.
  If the gate fails:
  1. Run the failing spec on a clean `origin/dev` checkout in the same container.
  2. It passes there → your change broke it. Fix it and push again.
  3. It fails the same way there → the gate cannot pass here for any commit. Stop: follow Step 5 with
     status `Blocked`, quoting the failing test and both results. Report the gate failure in one
     `Triage` issue (search first, and add your evidence to an open one instead of filing a second).
- Open exactly one PR into `dev`, titled `AQU-### — <issue title>`. If a PR already exists, push to its
  branch and update its description. Keep the diff scoped to this issue; surface unrelated problems in the
  run summary or a new Leisure issue (created in `Triage`).
- If the fix depends on another unmerged agent PR, still branch from `origin/dev`, and state
  "depends on #NNN; merge that first" at the top of the PR and in the Leisure comment. Do not stack branches.
- PR body: structure it per `.github/pull_request_template.md`, and include:
  - one or two lines on root cause and fix;
  - the exact verification commands and their results;
  - a link to the `aquilla-specs` commit, or a note that no spec change was needed and the section checked;
  - a `## QA checklist — verify locally before merging to dev` section with a SINGLE unchecked top-level
    box prefixed with the `AQU-###`. It names the route, the role or precondition, and the expected outcome.
    Under it, an indented `- [ ] Dev check` box that you check yourself. Never check the parent QA box.

## Step 7 — Report

End with: the issues the sweep moved (old status, new status, reason), the issue you worked and its new
status, the PR link, what was verified, and anything skipped or blocked. Do not claim completion if a
gate was bypassed.
