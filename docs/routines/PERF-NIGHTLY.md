# Routine: nightly performance

**Standing issue for this routine's commits and escalations: AQU-2655.**

A scheduled Claude Code routine that measures the app every night, fixes the one thing that costs
users the most, proves the gain with the benchmark, lowers the budget so the gain cannot be lost,
and opens one PR to `dev`. The routine itself lives in a Claude account (it cannot be stored in
git), but **all of its instructions live in this repo**, so changing how it behaves is a normal PR.

| What | Where |
|---|---|
| Procedure the routine follows | `.claude/commands/perf-nightly.md` |
| What makes an interaction slow here, and the patterns that are not allowed | `docs/decisions/0013-interaction-cost-is-commits-times-tree.md` |
| The benchmark, its budgets, and how to find a cause | `scripts/perf/README.md` → "Interaction benchmark" |
| The stack it measures against, on a machine with no Docker | `scripts/perf/stack-up.sh` |
| Measured costs nobody has fixed yet — the routine's queue | `docs/routines/PERF-BACKLOG.md` |

It meets the five conditions in `docs/SELF-DRIVING-ROUTINES.md` §0: a schedule nobody has to
notice, an action it takes alone (a PR), a verification (the benchmark, before and after), a
written record (the log below), and a rare escalation (a comment on the standing issue).

## Create or update the routine

Create a routine (claude.ai → Routines, or `create_trigger` from a session) with:

- **Repositories:** `genesis-ai-dev/aquilla`.
- **Connectors:** GitHub and Leisure.
- **Schedule:** once a night. Each run changes at most one thing.
- **Prompt:** paste exactly this, and nothing else. Do not copy the procedure into the prompt.

```text
You are the scheduled nightly performance routine for the aquilla web app.

Your instructions live in the repository, not in this prompt. Fetch the latest `origin/dev` of
the aquilla repo, then read `.claude/commands/perf-nightly.md` and follow it exactly. It tells you
which other files to read and in what order. Always use the version on the latest `origin/dev`,
never a copy from memory.

If you cannot read `.claude/commands/perf-nightly.md`, stop and report that. Do not improvise a
procedure.
```

Humans can run the same thing by hand: `/perf-nightly` (one run), `/perf-nightly --dry-run` (pick
the target and name the mechanism, change nothing).

## Why it works this way

- **One change a night.** The before/after table has to attribute a gain to a cause. Two changes
  in one PR and nobody knows which one worked, or which one to revert.
- **Budgets only go down.** The interaction budgets are a ratchet, not a log. Without it, every
  improvement is one unrelated feature PR away from being undone, which is how the editor got to
  30 React commits per cell commit with no single change to blame.
- **Counts before timings.** React commits, component renders and request counts do not depend on
  the machine, so the routine can trust a 10% move. Timings are reported and budgeted loosely.
- **It finishes its own PR before starting another.** Perf PRs touch the same hot files; a second
  one measured against un-landed code reports numbers that will not exist after the merge.

## Surface coverage

A surface with no scenario is not kept fast. Every third run that has no regression and no number
over the "instant" line adds the next `no` row (procedure, Step 4.3).

| Surface | Scenario in `scripts/perf/interaction.ts` | Notes |
|---|---|---|
| Editor — open a file | yes (`open`) | |
| Editor — click into a cell | yes (`activate`) | |
| Editor — type | yes (`typing`) | |
| Editor — idle commit | yes (`commit`) | |
| Editor — edit and Tab | yes (`editTab`) | |
| Editor — return to the tab | yes (`tabReturn`) | |
| Editor — the same six, with a 664-term glossary | yes (`glossary.*`) | the AQU-2654 project shape |
| Editor — validate a cell | no | AQU-1016 reported a freeze here |
| Editor — scroll a long file | no | AQU-2368 |
| Editor — batch AI draft (10 cells) | no | needs the mock LLM; measure commits per chunk and the visible status |
| Transcribe view — edit, clean up, transcribe all | probe only (`scripts/perf/transcribe-probe.ts`) | no budget yet |
| Timeline / audio lens | no | |
| Projects list, org pages, project overview and settings, glossary page, search, Living Memory, import and export dialogs, voice studio, timeline lens | probe only (`scripts/perf/surfaces-probe.ts`) | no budgets yet; its README section lists which scenarios are stable enough |
| Comments panel and page with real comments | no | the fixture has none |
| Search replace | no | |
| Two users in one file (presence, remote edits) | no | remote `event.applied` render cost |

## Run log

One row per run that shipped or escalated. Newest first.

| Date | Target | Mechanism | Before → after | PR |
|---|---|---|---|---|
| 2026-12-31 | `commit` long tasks (316 ms `plain`, 356 ms `glossary`, against 50 ms): what the commit's five workspace renders redraw beyond the chrome | needs a decision, no fix shipped (backlog item 46, new): the cell store draws a cell with an edit in flight as not validated whatever its validators say (`deriveStatus(value, false)` in `applyContentOverlays`), so the file's validated count, the health map and the row's ribbon go 5 → 4 after the optimistic write and 4 → 5 only when the outbox drains, each redrawing the file list, the footer counts, the table and the row, while the row's pill shows the queued self-validation the whole time. Removing the flip changes what is shown for about 0.5 s. The escalation comment on AQU-2655 was not posted: the Leisure connector did not connect in this run | experiment, not kept (in-flight status from the validators the view already carries): `commit.componentRenders` 1,209 → 1,040 and 1,400 → 1,191; `editTab.componentRendersPerEdit` 1,657 → 1,341 and 1,903 → 1,539; `commit.rowRenders` 8 → 7; `plain.commit.reactCommits` 15 → 17 (two commits of 0 and 1 components). `dev` itself measured at the 2026-12-28 levels, every count identical. `glossary.commit.requests` 3 (max 2) is the breach escalated on 2026-12-11 | docs only |
| 2026-12-28 | `commit` long tasks (348 ms `plain`, 363 ms `glossary`, against 50 ms): the list-container commit after the two workspace renders that hand the table a new per-cell map (backlog item 12, what was left) | `infractions` and the paragraph groups were dependencies of `renderListItem`, and a cell commit rebuilds each (the committed cell's entry; the groups' draftable counts when its validation flips), so twice per commit LegendList got a new `extraData` and re-ran every mounted row's five list wrappers in a commit of its own, followed by its layout coordinator's; both maps are out of the deps, the table hands them to a store after the render that made them, and a row reads its own entry (`editor-row-slices.ts`) | `commit.reactCommits` `plain` 18 → 15, `glossary` 17 → 15 (14 → 11 at 1×, both); `commit.componentRenders` 1,310 → 1,209 and 1,499 → 1,399; `editTab.reactCommitsPerEdit` 20 → 17, both; `editTab.componentRendersPerEdit` 1,815 → 1,657 and 2,062 → 1,903. Eight count budgets lowered. The two commits that were `Container2` (108, 146 in `glossary`) are now the committed row alone (59, 97): it is handed a new infractions array twice (backlog item 45, new). No timing gain claimed: `commit.longTaskTotalMs` 348 → 370 and 363 → 340, inside the noise. One before-run and one after-run. `glossary.commit.requests` 3 (max 2) is the breach escalated on 2026-12-11 | #2572 |
| 2026-12-27 | `commit` long tasks (359 ms `plain`, 324 ms `glossary`, against 50 ms): the list-container commit after each store wake-up (backlog items 12 and 41) | the whole-file store version rode in LegendList's `extraData`, and `renderListItem` was new on every version anyway (the health ribbon reader, and `milestoneNavigationItems`, which its body never read), so each of a cell commit's four store wake-ups re-ran every mounted row's five list wrappers in a commit of its own; the version is out of `extraData`, rows follow what they read from other rows (`crossRowKey`) and their own ribbon point themselves, and a wake-up of the table alone no longer reaches the list | `commit.reactCommits` 21 → 18 (17 in three other after-runs), both fixtures; `commit.componentRenders` `plain` 1,411 → 1,310, `glossary` 1,601 → 1,500; `editTab.reactCommitsPerEdit` 24 → 21 and 20; `editTab.componentRendersPerEdit` 1,917 → 1,816 and 2,163 → 2,061; `tabReturn.reactCommits` 14 → 9 and 10; `tabReturn.componentRenders` 744 → 642 and 983 → 881; `openSerial.reactCommits` 88 → 85 and 90 → 87. Fourteen count budgets lowered. At 1× a commit is unchanged (13–14 commits): unthrottled, those wake-ups already shared the workspace's renders. No timing gain claimed. `plain.typing.inputToPaintP95Ms` read 63.8 against 38.4 in the official pair and overlaps over three alternating pairs (`dev` 38, 44.6, 39.2; branch 53.9, 39.4, 39.4): the first keystroke after a page load is the editor's one-time link-detection setup, which sits on the 50 ms long-task line on both builds and runs no code this change touches (backlog item 44). Tried first and not kept: settling the own-echo validation stats in the echo's task (item 2), 5 → 5 workspace renders. `glossary.commit.requests` 3 (max 2) is the breach escalated on 2026-12-11 | #2569 |
| 2026-12-26 | `commit` long tasks (433 ms `plain`, 479 ms `glossary`, against 50 ms): workspace renders per cell commit (backlog item 2) | the audit overlay for a queued commit is computed in the workspace's render and handed to the cell store by `setRuntime` in a layout effect, so the store changed after the render that caused it and woke every whole-file subscriber again (the workspace, then `EditorTable` and the list containers); the store now applies the same map in the task that reads the outbox scan, with its pending overlay, as one announcement (`auditStatsForOutbox`) | `commit.workspaceRenders` 6 → 5 (`plain` and `glossary`; 5 → 4 at 1×); `plain.commit.componentRenders` 1,577 → 1,411 (1,437 → 1,140 at 1×), `glossary` 1,729 → 1,601; `commit.reactCommits` 23 → 21; `commit.rowRenders` 9 → 8; `editTab` per edit: workspace renders 6.2 → 5.2, component renders `plain` 2,079 → 1,918, `glossary` 2,277 → 2,163. Eleven count budgets lowered. `plain.tabReturn.reactCommits` 14 → 15 is one empty commit (0 components; 13 on a second `dev` run), same 744 renders. Every timing fell about 30% in the after-run, phases this change does not touch included, so none is claimed and no timing budget moved. `glossary.commit.requests` 3 (max 2) is the breach escalated on 2026-12-11. `pnpm lint` ran out of memory on the run's machine; the four hook files lint clean, `ProjectWorkspace.tsx` is left to CI | #2565 |
| 2026-12-23 | budget breach on `dev`: `plain.openSerial.componentRenders` 10,637 (max 10,623), up from 8,506 on last night's merge (a019385d, re-measured on the same machine) | the References dropdown (e49cc570) gave the file list its opener through a context whose value was a closure `ProjectWorkspace` rebuilt on every render, and every `FileRow` reads that context, so each workspace render redrew every sidebar file row (two menu roots and two or more tooltips each) past `FileRowSlot`'s memo; `ReferencesMenuProvider` now holds the opener stable | `componentRenders`, `plain`: `openSerial` 10,637 → 8,698, `activate` 399 → 348, `commit` 1,818 → 1,577, `editTab` per edit 2,294 → 2,053, `tabReturn` 897 → 744; `glossary`: `openSerial` 11,930 → 10,031, `activate` 399 → 348, `commit` 1,969 → 1,729, `editTab` per edit 2,492 → 2,252, `tabReturn` 1,136 → 983. The fixture has 2 files, and the cost grew with the number of file rows. No budget lowered: these are last night's levels, which the budgets already describe. No timing gain claimed. `glossary.commit.requests` 3 (max 2) is the breach escalated on 2026-12-11 | #2532 |
| 2026-12-22 | `activate` (688 ms to a caret, against 100 ms) and `commit` long tasks (790 ms, against 50 ms): the tree each row render draws | `EditorRow` (since late November) and `EditorTable` (by 2026-12-07) were silently skipped by the React Compiler, for two suppressed hooks rules and incomplete `useCallback` deps, so nothing in a row was memoized and every row render redrew the whole row, each glossary term included; both compile again, and the benchmark now fails when a build skips one | `componentRenders`, `plain`: `activate` 602 → 343, `commit` 2,089 → 1,548, `editTab` per edit 2,866 → 2,027, `openSerial` 10,040 → 8,498; `glossary`: `activate` 719 → 343, `commit` 2,435 → 1,699, `editTab` per edit 3,720 → 2,222, `openSerial` 12,346 → 9,795. Ten `componentRenders` budgets lowered. Other counts within one or two commits. Timings overlap over three alternating `plain` pairs, so none is claimed; timing budgets were breached before and after on this machine. `glossary.commit.requests` 3 (max 2) and `*.editTab.requestsPerEdit` 3.2 (max 3) are the breach escalated on 2026-12-11. Cost: the benchmark's build takes longer | #2479 |
| 2026-12-16 | `activate` (click into a cell: 438 ms to a caret, 338 ms of long tasks, against 100 ms; the larger `commit` contributors wait on design, items 1, 2 and 12) | `TranslatedEditor` makes the editor editable in an effect, and TipTap's `setEditable` emits a document update by default, so every activation ran `onUpdate` with no edit and, 150 ms later, re-rendered the row in a commit of its own to hand it the text it already showed as `liveTargetText`; the effect now passes `emitUpdate: false` | `*.activate.reactCommits` 8 → 6, 6 (both fixtures, both passes); `plain.activate.componentRenders` 674 → 592, 592; `glossary.activate.componentRenders` 830 (twice) → 709, 709; `*.editTab.componentRendersPerEdit` −3%. Budgets: `*.activate.reactCommits` 10 → 8, `plain.activate.componentRenders` 780 → 740, `glossary.activate.componentRenders` 1,174 → 887, `glossary.editTab.componentRendersPerEdit` 5,715 → 4,517. Timings swung up to 1.7× on identical counts | #2406 |
| 2026-12-15 | `tabReturn.reactCommits`, from `tabReturn` long tasks over the instant line (the larger contributors wait on decisions: the 2026-12-14 escalation, backlog items 1, 2, 12 and 42) | the closed "Report a problem" dialog (mounted by `HelpMenu` on every screen) subscribed to the whole analytics-account state through `useAnalyticsConsent`, and that store publishes each step of the consent read a tab return starts (suspended, account cleared, answer in), so the dialog rendered in a commit of its own three or four times per return to show the same answer; it now subscribes to the one boolean it shows (`useAnalyticsEnabled`) | commits rooted at `ReportProblemDialog` per tab return: `plain` 3 → 0, `glossary` 4 → 0, 0 (6 components each). `glossary.tabReturn.reactCommits` 17 → 13, 13; `plain.tabReturn.reactCommits` 15 → 7, of which 3 are this change and 5 are one workspace wake-up (item 42) that did not happen in the after-run. Budgets: `plain` 25 → 15, `glossary` 25 → 17. Every other count identical; timings swung both ways on identical counts (`glossary.tabReturn.longTaskTotalMs` 562 before, 121 and 862 after) | #2396 |
| 2026-12-14 | `tabReturn` long tasks over the instant line (plain 262 ms, glossary 408 ms) | escalated on AQU-2655, no PR: a validation is stamped locally with the queued event's `clientTs` and the server stores `serverTs`, about 0.6 s apart, so the audit-stats refetch on a tab return re-emits every cell this tab validated (one commit of about 415 components; backlog item 42). The fix that changes no behaviour is for the applied frames to carry `serverTs`, which is under `sync-worker/src/events/` | experiment, not kept (stamps not compared): `plain.tabReturn.componentRenders` 922 → 313, `reactCommits` 17 → 10 | — |
| 2026-12-13 | `tabReturn` long tasks over the instant line (plain 334 ms, glossary 537 ms; the `commit` contributors are items 1, 2 and 12, which need design) | on a tab return the cells delta re-delivers the cells this tab already committed, as new objects with the same data, and `CellStore.replaceRows` marked every id the delta named as changed, so it bumped and emitted those cells and re-rendered every mounted row's wrappers (about 220 to 600 components) to draw the same thing again; it now keeps the rows it holds when the delivered ones are equal | `plain.tabReturn.componentRenders` 1,277 → 735, 982; `glossary.tabReturn.componentRenders` 1,566 (1,759 on a second `dev` run) → 1,167, 1,167. Budgets: `plain` 1,785 → 1,228, `glossary` 2,987 → 1,459. `glossary.tabReturn.reactCommits` measured 13 and 16 on `dev` and 18, 18 after (`plain`: 18 → 13, 18): small commits batching differently, not a new store wake-up — flagged for review. Every other count identical; timings swung up to 2.5× on identical counts (machine noise) | #2381 |
| 2026-12-12 | backlog item 41 (the extra commit after each store wake-up), from `commit` long tasks ≈10× the instant line | `MilestoneNavigator` and `LaneCombobox` handed Base UI a new-but-equal `value` on every `EditorTable` render, and Base UI copies `value` into its store in a layout effect keyed on identity, so each trigger re-rendered in a commit of its own. In `commit` that commit is mostly Legend List's `Container`s (item 12), so the commit stays; the gain is where the trigger committed alone | `plain.activate.reactCommits` 10 → 8 and `glossary.activate.reactCommits` 10 → 8, in every pass (4× and 1×, three after-runs); `commit.componentRenders` 2,077 → 2,061 (−1%). Budgets: `*.activate.reactCommits` 13 → 10. `glossary.tabReturn` timing breaches in the before-run (211–761 ms on identical code) are machine noise; the request breaches are last night's escalation | #2379 |
| 2026-12-11 | harness: `stack-up.sh` could not start the stack | it installed the workers with `npm ci`, and 09e807ae (AQU-2459) updated sync-worker's `pnpm-lock.yaml` but not its stale `package-lock.json`, so the install refused; it now installs with pnpm as `ci.yml` does. Escalated on AQU-2655: `glossary.commit.requests` 3 (max 2) and `*.editTab.requestsPerEdit` 3.4 (max 3) are one `POST /api/v1/ai/smart-edits/suggest` per commit (`src/hooks/useSmartEdits.ts` refreshes the passage when the active cell's text changes), an intended feature | stack: fails at install → up; benchmark runs end to end | #2362 |
| 2026-11-20 | (hand-run) backlog item 1, step 2: workspace renders per cell commit | eight hooks each scanned the outbox on one notification and settled in separate tasks, so their updates rendered the workspace separately | workspace renders after one commit, render-cause probe, 4 runs each: 1× CPU 7, 7, 7, 7 → 5, 5, 5, 5; 4× throttle 7, 7, 6, 5 → 6, 5, 6, 5 (not stable — item 39). `pnpm perf:interaction` not run | #2152 |
| 2026-11-19 | (hand-run) backlog item 4: workspace renders per cell commit | the debounced corpus for the glosser and the forecast index was workspace state, so the debounce firing rendered the whole workspace 600 ms after every commit | `plain.commit.workspaceRenders` 7, 7 → 6, 5; `plain.commit.componentRenders` 2,165, 2,165 → 2,041, 1,931; `plain.commit.reactCommits` 24, 24 → 22, 19. Probe at 1× CPU: the debounce render in 4 of 4 runs before, 0 of 4 after | #2132 |
| 2026-11-19 | (hand-run) backlog item 1, step 1: workspace renders per cell commit | the outbox provider set its counts and its record lists in separate updates, and the stats overlay read the outbox a second time | 1× CPU: 9 → 8 workspace renders per commit. Benchmark (4× throttle): `plain.commit.workspaceRenders` 7, 7, 7 → 7, 7, 6 — inside the noise, below the 10% bar; see backlog item 39 | #2125 |
| 2026-11-19 | (hand-run) budget breach on `dev`: opening a file with a large glossary | every editor row tested each term rule's source gate when it mounted, so the first row compiled the source pattern of all 664 terms; the row now asks the rule plan's prefilter index first (`rulesPassingSourceGate`) | `glossary.open.longestTaskMs` 6,743 → 405; `glossary.open.longTaskTotalMs` 8,028 → 1,304; `glossary.open.readyMs` 9,851 → 2,919; `glossary.editTab.tabMaxMs` 6,803 → 227; `glossary.editTab.longTaskTotalMs` 7,701 → 1,141 (an Apple-silicon Mac, about twice as fast as the machine the budgets were set on, so no timing budget was lowered) | — |
| 2026-11-19 | (hand-run, AQU-2654) the editor's commit, focus, open and tab-return paths; glossary engines; transcribe view; batch drafting; ten other surfaces | commits per action × tree per commit × work in render — see decision 0013 | `plain.commit.longTaskTotalMs` 1,689 → 280; `plain.commit.componentRenders` 15,600 → 2,321; `plain.commit.requests` 7 → 2; `plain.tabReturn.requests` 30 → 11; `glossary.open.longTaskTotalMs` 136,660 → 4,619; `glossary.editTab.longTaskTotalMs` 58,599 → 4,235 | AQU-2654 branch |
