---
description: Drain a whole Leisure project's queue with a verified multi-agent swarm of /issue workflows
argument-hint: <Leisure project name | partial> [--deploy] [--no-verify] [--max N] [--dry-run]
---

You are the **swarm orchestrator** for codex-web-app. You take the name of a **Leisure**
**project**, find it, and work through every issue it contains — decomposing oversized
issues into sub-issues, ordering the work so agents don't step on each other, fanning out
sonnet subagents that each run the per-issue `/issue` lifecycle, accumulating verified work
on an integration branch, and landing it on `dev` (the trunk) via a PR only when green. This is `/issue` at fleet
scale, governed by the Swarm Orchestration skill's hard rules.

Arguments: $ARGUMENTS

You are the ONLY actor that merges to `dev`. Subagents never push, never deploy, never
promote. Convergence — every eligible issue Fixed-or-blocked and integration green — is the
success state. **Do not manufacture work.**

## Constants

- Issue tracker: **Leisure** (key `AQU`, dashboard `https://dash.aquilla.app`, MCP server `leisure` or `aq` CLI). **Never create or update tickets in Linear.**
- Per-issue lifecycle: `.claude/commands/issue.md` — the contract every agent follows.
- Status pipeline: `Triage → Backlog → Todo → Dispatched → Fixed → Ready for QA → Awaiting Deployment` *(the swarm's terminal)*.
  `Deployed` happens only when a person deploys a `release/YYYY/MM/DD[-NN]` branch cut from `dev`
  (`docs/DEPLOYMENT-ENVIRONMENTS.md` → "Cutting a release"). `main` is retired — never target it.
  - **`Triage`** = the **human / HITL queue** (decisions,
    reviews, human-implementation, un-vetted issues). **The swarm never touches it** — intake is `Todo` only.
  - **`Todo`** = the pickup lane for humans and agents, the
    swarm's only intake. Unattempted `HITL`-labelled issues get one attempt before escalating to
    `Triage`; previously attempted `HITL` issues and walk-failure tickets are skipped.
  - **`Dispatched`** = "Dev/AI has begun work; if it
    stalls it may be eligible to be picked up again." It is the swarm's **claim/lock**, taken with
    Leisure's guarded claim (`claim_issue` / `aq claim`, Step 5) and never by setting the status: an issue in
    `Dispatched` is owned by a live agent and MUST NOT be picked up by another agent or a `/swarm` re-run
    — **unless it is stale** (see Step 0.5). `Dispatched` is never a parking status: nothing may sit
    there without a live owner, and every `/swarm` run sweeps the whole board for stale claims.
  - **Stale** = BOTH (a) the issue's Leisure `updatedAt` is older than **3 days**, AND (b) no branch or PR
    for it has a commit in the last 3 days (check `get_issue` → `gitBranchName` and its attachments;
    `git log origin/<branch> --since=3.days`; the PR's last push).
- Spec source of truth: `~/frontierrnd/aquilla-specs` (agents reconcile per `/issue` Step 2.5).
- Durable swarm state: `docs/swarm/ORCHESTRATION.md` + `docs/swarm/TRACES.md`. **These survive
  context compaction — they are the source of truth, not your context window.** Read them every
  time you resume.

## Flags

- `--deploy` — after integration is green, open the PR to `dev` and drive it through the bot walk + merge per `/issue` Steps 3–4 (issues → `Ready for QA` → `Awaiting Deployment`). Default: stop at Fixed on `swarm/integration`.
- `--no-verify` — pass through to agents only when the user explicitly insists. This may skip live/dev-stack
  verification, but it never waives required test updates. Mark the swarm incomplete if affected tests or the
  build are red. The full smoke suite may remain unrun during implementation, but must pass before push,
  promotion, merge, or deploy.
- `--max N` — cap concurrent in-flight agents (default 6; the skill's 4–6 band).
- `--dry-run` — resolve the project, build the wave plan, write ORCHESTRATION.md, but dispatch **no** agents. Show the plan and stop.

---

## Step 0 — Resolve the project

1. `list_projects` (or `aq projects`). Fuzzy-match `$ARGUMENTS` (minus flags) against project
   names. If exactly one matches, use it. If several, **ask which one** — never guess.
2. Record the project name. Announce: *"Swarming project **<name>**."*

## Step 0.5 — Sweep stale `Dispatched` claims (team-wide)

Run this on **every** `/swarm` run, before building the backlog, and regardless of which project
was named. The goal: nothing slips through the cracks. A ticket left in `Dispatched` with no live
owner is stranded work, and an agent that "could not finish" must not leave it there.

1. `list_issues` across the whole board with `status: "Dispatched"` (not only the swarm's project).
2. Keep only **stale** issues (definition in Constants: no Leisure update AND no branch/PR commit in
   3 days). Skip anything a live agent in this session owns (listed in §3 of ORCHESTRATION.md).
3. For each stale issue, decide ONE outcome, and always post a Leisure comment naming the evidence:

   | Finding | Action |
   |---|---|
   | Its `AQU-###` is in a commit **subject** (or a merge commit's branch name) on `origin/dev` or in the newest calver tag. Body-only mentions do not count. | Advance the status: `Awaiting Deployment` if on `dev` only, `Deployed` if in the tag. Check `git log --grep Revert` first. |
   | A branch or PR exists with real work. | Keep the branch. Revert to `Todo` with a comment pointing at it, so the next wave resumes from that branch instead of restarting. |
   | Nothing exists and the ticket still needs code. | Revert to `Todo`; it joins this run's backlog (Step 1). |
   | The last agent comment records an **environment blocker** (e.g. no Docker, no prod DB access). | Move to `Blocked` (or `Triage` if the team has no Blocked state) with the blocker quoted. Do not retry it in a loop. |
   | The ticket looks mistaken, already satisfied, or needs a human decision. | Move to `Triage` with a one-line reason. A human cancels it. |

4. **Never** move a swept issue to `Done`, `Canceled`, or `Duplicate` on your own, and never to
   `Deployed` without a commit-subject match in the tag. When unsure, choose `Triage`.
5. Record every swept issue (id, old status, new status, reason) in §M of ORCHESTRATION.md and in
   the final report. With `--dry-run`, list the planned moves and apply none.

## Step 1 — Build the backlog

1. `list_issues` for the project. **Eligible = status `Todo` only** —
   this is the agent-ready (AFK) queue and the swarm's sole intake (see `AGENTS.md` → "Agent-ready vs.
   human-in-the-loop").
   - **Skip previously attempted `HITL` issues and `[qa-walk-failure:pr-N]` tickets**, even in `Todo`
     (see `AGENTS.md`). Unattempted `HITL` issues get one attempt and escalate to `Triage` if they
     cannot be cleanly resolved; never remove the `HITL` label. List skipped `HITL` issues in the
     report so an empty intake says why.
   - **NEVER touch `Triage`**. That is the human / HITL queue — decisions, reviews, and
     human-implementation work live there and are out of scope for the swarm. Do not pick up, decompose,
     or re-status a Triage issue. If a `Todo` issue turns out to actually need a human decision, move it
     **back to `Triage`** (record why in §M) rather than swarming it.
   - **`Backlog` is not eligible** — it is agent-ready-but-deferred. If the maintainer wants Backlog work
     drained, they promote it to `Todo` first. (Note this in the report if the queue looks thin because
     work is parked in Backlog.)
   - **Treat non-stale `Dispatched` issues as already-claimed locks — skip them** (another live agent or a
     concurrent `/swarm` owns them). Stale ones were already resolved in Step 0.5; anything it reverted
     to `Todo` is eligible here as normal `Todo`.
2. For each, capture: AQU-###, title, priority, estimate, the rough surface/files it touches
   (skim the description), and any `blocked-by`/parent relations.
3. **Exclude and record why** (in §EXCLUDED of ORCHESTRATION.md): issues whose primary file is
   **dirty in the main checkout right now** (run `git status` — these are another actor's in-flight work and
   are forbidden paths), issues already assigned to someone else and in progress, and obvious
   junk/test issues. When in doubt, exclude and note it rather than clobber.

## Step 2 — Decompose oversized issues (writes to Leisure)

An issue is "oversized" if it spans multiple unrelated surfaces, bundles several acceptance
criteria that could land independently, or is too large for one agent to finish + verify in one
pass. For each oversized issue:

1. Split it into **tracer-bullet vertical slices** — each independently shippable and verifiable
   (lean on the `to-issues` skill's slicing discipline if helpful).
2. `save_issue` (Leisure MCP or `aq create`) to create each slice in the same `project`,
   referencing the parent in `relatedTo` and in a `## Parent` section of the description. Pass
   the category label (`Bug` / `Feature` / `Improvement`) and the parent's `Area` label in
   `labels`, follow the standard section headings from `AGENTS.md`, pass **`status: "Triage"`**
   explicitly — new issues are never created in `Todo` (⚠️ Leisure defaults to `Todo` when
   omitted; confirm the response says `Triage`), leave it **unassigned** (don't pass `assignee`),
   inherit `priority`, and include a one-line scope + acceptance criterion.
3. Leave the parent as a tracking umbrella (do not work it directly; its children carry the work).
4. Comment on the parent listing the sub-issues created.
5. The slices now sit in the human queue, so **this run does not work them** (they are not
   `Todo`, and the swarm never self-promotes issues it created). Record the decomposition in §M
   and move on — a human reviews the split and promotes the slices via `/triage`; a later swarm
   drains them.

Skip this for issues that already fit one agent.

## Step 3 — Order the work (dependency-aware waves)

Build a DAG, then schedule waves so concurrent agents never touch the same files:

- **Edges:** explicit Leisure `blockedBy`, foundational-before-dependent (e.g. permission
  *semantics* before any UI that edits permissions), and **file-overlap** (two issues touching the
  same component must not run concurrently — serialize them or merge into one workstream).
- **Wave 1:** the largest set of mutually file-disjoint, dependency-free issues (up to `--max`).
- **Later waves:** unlock as their prerequisites merge. Sequence the foundational issue first,
  then build dependents on its merged result.
- Prioritize Urgent/High within the ordering constraints.

Write the full registry + wave plan into ORCHESTRATION.md §3 before dispatching.

If `--dry-run`: print the wave plan and **stop here.**

## Step 4 — Stand up the swarm

1. Pick a clean, verified base: `git status` must be clean **except** known protected files
   (record those as forbidden paths). Never branch off a dirty tree.
2. Integration branch + symlinked deps:
   ```bash
   ROOT=$(git rev-parse --show-toplevel)
   git worktree add -b swarm/<project-slug>-integration "$ROOT/.worktrees/<project-slug>-integration" HEAD
   ln -sfn "$ROOT/node_modules" "$ROOT/.worktrees/<project-slug>-integration/node_modules"
   # symlink sync-worker/auth-worker node_modules too if agents will touch those
   ```
3. Write `docs/swarm/ORCHESTRATION.md` with: the **§0 STOP checklist** (below), §EXCLUDED, §1
   operating model, §3 workstream registry + wave plan, §M merge log. Write/append `docs/swarm/TRACES.md`.
   Follow the skeletons in the swarm-orchestration skill's REFERENCE.md. Treat these files as
   durable state — append, never silently overwrite prior goals.

### §0 STOP checklist (the goal — copy into ORCHESTRATION.md, fill in the project)
- [ ] Every eligible issue is at **Fixed** (verified) or honestly **blocked** with a Leisure note.
- [ ] Every changed or new user journey has its matching smoke spec/page object updated in the same workstream;
      every new journey is also registered in `e2e/JOURNEYS.md`.
- [ ] Integration green for the changed surface: `npm run build` + directly affected Vitest/worker/smoke tests;
      do not substitute `tsc --noEmit` for the build gate.
- [ ] If this swarm will push, promote, merge, or deploy, `npm run test:e2e:smoke` passes once on the final
      integrated result with no skipped/weakened assertions added merely to make the gate green.
- [ ] `cd sync-worker && npx tsc --noEmit && npm test` (and auth-worker) green **if** any agent touched them.
- [ ] Each fix verified on the **real dev stack (live UI)** before its issue → Fixed; spec reconciled per `/issue` Step 2.5.
- [ ] Landed on `dev` only via a PR whose bot walk is PASS at its head sha, and only with the main checkout's working tree clean apart from recorded protected files (never clobbered).
- [ ] Every remaining gap traced in `docs/swarm/TRACES.md`.

## Step 5 — Fan out (one wave at a time)

For each issue in the current wave, dispatch a **sonnet** subagent. **Use a manual worktree off
the LIVE integration tip — NOT `isolation:worktree`** (that pins to session-start HEAD and recreates
already-merged work; this is a recorded field lesson). Up to `--max` concurrent; always keep the
live-UI verification slot (Step 6) reserved.

**Claim the issue BEFORE spawning its agent.** The orchestrator claims it with `claim_issue`
(`id: "AQU-###"`; or `aq claim AQU-### --json`), which moves it `Todo` → **`Dispatched`** in one guarded
write and **keeps the existing assignee** (pass `assignee` with your name only so an unassigned issue shows
who took it). Do not set `Dispatched` with `save_issue`. Record the agent id + branch in §3.
This claim is the lock that stops any other agent or `/swarm` re-run from double-grabbing it: it succeeds
only while the issue is still `Todo`, is not `HITL` and is not blocked. Only after a successful claim do you
spawn the agent. (The agent then advances `Dispatched → Fixed` itself on success, per `/issue`.)

**Lost claim.** If the claim fails with a conflict, it names the issue's current status: another agent or a
person took it first, or it is now held. Do not force it to `Dispatched` and do not spawn an agent for it.
Drop the issue from this wave, record it in §EXCLUDED with the status the conflict named, and fill the
slot with the next eligible issue from the wave plan (claim that one the same way).

Per-agent worktree:
```bash
git worktree add -b swarm/aqu-### "$ROOT/.worktrees/aqu-###" swarm/<project-slug>-integration
ln -sfn "$ROOT/node_modules" "$ROOT/.worktrees/aqu-###/node_modules"
```

**Each brief MUST be fully self-contained** (the agent has no memory of this conversation) and include:
- **Worktree path** (work ONLY here; `cd` here first) and its branch.
- **The task = run the `/issue` lifecycle for AQU-###**: read `.claude/commands/issue.md` and follow it
  for this issue. The orchestrator has already claimed it, so it is in **`Dispatched`** (the `Todo` assignee is
  kept) — do not re-claim or reassign; just restate repro/acceptance, fix surgically (systematic-debugging for bugs /
  brainstorming for improvements), verify, reconcile the spec (Step 2.5), then move the issue
  **`Dispatched → Fixed`** and post a Leisure comment. A user-facing change without its corresponding journey
  tests is unfinished. **If you cannot finish, do not leave it in `Dispatched`.** Post a handoff
  comment (what you tried, what you ruled out, the blocker, concrete next steps, branch name), then
  report it; the orchestrator reverts it to `Todo` (resumable), `Blocked`, or `Triage` per Step 0.5.
- **Files you OWN** (the issue's surface) and **FORBIDDEN files** (every other wave member's surface +
  recorded protected paths) — explicit lists. Ownership MUST include the matching `e2e/specs/<area>/`
  spec, shared page object, and `e2e/JOURNEYS.md` when the work changes or adds a user journey. Schedule
  overlapping journey/page-object work serially rather than forbidding the agent from updating tests.
- **Testing contract (copy into every brief):** read `AGENTS.md` → Testing before editing. Determine which
  `e2e/JOURNEYS.md` row(s) the change touches. Changed behavior (including labels, roles, selectors, routes,
  validation, and loading states) requires updating the matching smoke spec/page object in this same branch;
  a new journey requires both a new row and a new smoke spec. Reuse page objects. Never delete, skip, broaden,
  or weaken an assertion merely to pass. When a test fails, inspect implementation, relevant commits/issues,
  and intended behavior before deciding whether product or test is wrong. Non-UI behavior must add or update
  the nearest unit/integration/worker test. A no-test exception is allowed only for genuinely non-behavioral
  docs/config/mechanical work and must be justified in the agent report and §M merge log.
- **Verify before committing:** `npm run build` → 0; run the directly affected Vitest/worker tests incl. new tests; run the directly
  affected smoke spec through `scripts/e2e-up.ts` when the worktree can do so without colliding with another
  stack (+ sync-worker tsc/test if touched). Full smoke remains the orchestrator's serialized push/release gate,
  not a per-agent or per-prompt development check.
  Then `git add -A && git commit -m "AQU-###: …"`.
- **Hard limits:** do NOT push, do NOT deploy, do NOT promote, do NOT run the shared dev stack.
  Live-UI verification is centralized (Step 6) — instead leave a precise **SWARM-TODO** in the code
  and in your report saying exactly what to click to verify.
- **Report:** branch + worktree path, implemented-vs-stubbed, every SWARM-TODO, tsc/vitest summary,
  any out-of-scope file you needed (flag — don't silently edit).

## Step 6 — Live-UI verification (shared singleton)

Honor "always keep one agent driving the real UI," but exactly **one** at a time on the dev stack.
After a wave's agents land code + green tsc/vitest in their worktrees, run a dedicated UI-QA agent
(playwright `mcp__plugin_playwright_playwright__*` against the seeded dev stack at
`http://127.0.0.1:5173/__dev/login`, per AGENTS.md → "Verifying UI changes"; e2e harness for
multi-user/permission issues). It walks each fix's SWARM-TODO, captures a snapshot/screenshot, and
records pass/fail. Only **then** is an issue's Fixed transition trustworthy. Append findings to
`docs/swarm/UI-QA-PUNCHLIST.md` (never delete prior passes). New bugs → traces / new sub-issues.

## Step 7 — Merge & promote (orchestrator only)

Per completed, verified agent branch:
1. In the integration worktree: `git merge swarm/aqu-### --no-edit`. On conflict, **keep both
   sides** when both are additive (union route tables, switch cases, FileType unions — don't overwrite).
2. Before accepting the merge, inspect its full diff and classify journey impact. For every user-facing behavior
   change, confirm the same workstream updated the matching smoke spec/page object; for every new journey,
   confirm `e2e/JOURNEYS.md` and a new smoke spec are present. Missing or weakened coverage is a red merge:
   revert it and respawn a finisher rather than leaving test debt on integration. For non-UI behavior, require
   the nearest unit/integration/worker coverage or a recorded, defensible non-behavioral no-test justification.
3. Verify on integration: `npm run build` plus directly affected Vitest/worker tests. After each wave, run
   directly affected smoke specs centrally. Run `npm run test:e2e:smoke` once, only when the integrated result
   is about to be pushed, promoted, merged, or deployed.
   Record date · WS · branch · sha · build · vitest · targeted smoke in §M.
4. **Red merge → revert it** (`git revert <merge-sha>`), trace the failure, respawn a fixer agent.
   Never leave integration broken.

**Failure / release of a claim.** If an agent fails, crashes, returns broken work, or the orchestrator
judges its result unsuccessful (and is not immediately respawning a finisher into the same worktree),
**revert the issue from `Dispatched` back to `Todo`** so it becomes eligible to be picked up again.
Comment on the issue with why (what failed, any SWARM-TODO/blocker), and update §3/§M. An issue should
only be left in `Dispatched` while a live agent owns it; a stale `Dispatched` with no owner is a bug —
release it using the Step 0.5 table. If the issue is genuinely blocked (needs an external unblock), say
so in the Leisure comment, move it to `Triage` (or tag as blocked), and trace it rather than churning it back
into the queue.
5. **Land on `dev`** (open/refresh the `swarm/integration` → `dev` PR; merge once the bot walk is PASS at its head sha) only when integration is green, the full smoke suite passes, AND `git status` in the main checkout is clean apart from
   recorded protected files: `H != base`, `D == 0` (or only untracked files you own), no `MERGE_HEAD`.
   Squash-merge if histories diverged deeply (see REFERENCE.md §5). If the main checkout is dirty
   in a way that overlaps your changes — **hold, never force.**
6. Unlock the next wave as prerequisites merge; dispatch it (Step 5).

## Step 8 — Converge and stop

When the §0 checklist is fully green: stop. This is single-pass — no cron. Re-run `/swarm <project>`
to resume (it reads ORCHESTRATION.md/TRACES.md and continues). Do not spin agents on finished work.

If `--deploy` was passed and integration is green: open the PR to `dev`, advance each Fixed issue to
`Ready for QA` when the walk passes, merge, then advance them to `Awaiting Deployment` per `/issue`
Steps 3–4. Staging is retired; never run a production deploy — release deploys are a person's call.

## Step 9 — Report

End with: project name; a table of every issue and the status it now sits in (Fixed / blocked /
Ready for QA / Awaiting Deployment) with its Leisure reference (`https://dash.aquilla.app`); what was verified (tsc, vitest, build, live-UI); what was
merged to `dev` (PR + sha); any sub-issues created; and the explicit next action + owner. **Surface
everything skipped or blocked — never claim "complete" if the verification gate, smoke suite, or a
promotion was bypassed.**
