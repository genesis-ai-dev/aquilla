# Big Bible performance harness (AQU-1868)

A repeatable, budgeted measurement of the app at **production Bible scale**: one project
with 66 source files, ~31k cells, two target lanes, translated content and real event
history — then p95 numbers for the reads and writes that scale with it, main-thread long
tasks on the editor and project rules screens, and a 50-socket presence load.

It exists because the scaling tickets (progress counters AQU-1826, paged reads AQU-1841,
presence tiers AQU-1825/1831, reconnect jitter AQU-1838, …) all need a before-and-after on
a realistic project, and there was no shared fixture and no agreed budget to point at.

## Run it

```bash
pnpm dev                 # the local stack this measures (auth :8788, sync :8789, SPA :5173)
pnpm perf:seed           # ~31k cells over 66 files → writes .perf/big-bible.json
pnpm perf:measure        # every section, budgets enforced → perf-report/latest.json
pnpm perf:presence       # just the 50-socket presence load
```

A before/after pair is: seed once, `pnpm perf:measure` on `dev`, apply the change,
`pnpm perf:measure` again, diff the two `perf-report/*.json`.

Iterating on the seeder itself does not need the full fixture:

```bash
pnpm perf:seed --books 2 --cells 500 --handle .perf/smoke.json
pnpm perf:measure --handle .perf/smoke.json --only cells.read.page --allow-unmeasured
```

## What is measured

| Section | What it does | Why |
| --- | --- | --- |
| `project.open` | files + progress + first cells page, in order | the SPA's open fan-out |
| `files.read` | `GET /api/v1/projects/:id/files` | grows with the file count |
| `progress.read` | `GET …/files/:id/progress` | the counters the dashboards poll |
| `cells.read.page` | one `limit=500` page | the per-page cost |
| `cells.read.full` | every page of the largest file (PSA, 3,901 cells) | the editor's initial stream |
| `events.commit` | single-cell `target.cell.commit`, N concurrent writers | the write path under contention |
| `browser` | editor + `/project/:id/rules`, long tasks (>50ms) | jank, which latency alone hides |
| `presence` | 50 WebSockets on the project DO | fan-out frame rate + ping RTT |

Each HTTP section reports the full distribution (p50/p95/p99/max); `events.commit` also
reports sustained throughput, because that is the number that moves when a write path stops
serializing.

Commits are measured one per **distinct** cell, each chained on that cell's recorded head —
two concurrent commits on one chain would measure the stale-sibling path instead of a commit.

## Budgets

`scripts/perf/budgets.json` — `max` for latency and long-task metrics, `min` for throughput
and socket capacity. A breach fails the run (exit 1). So does a budgeted metric the run never
measured, unless `--allow-unmeasured`; a partial run that silently stops checking half the
budgets is worse than no harness.

The committed numbers are **opening ceilings set from the 2026-10-10 scaling audit's intent,
not from a measured baseline**. Re-baseline them on a real stack:

```bash
pnpm perf:measure --suggest-budgets    # prints a budgets.json from this run, +30% headroom
```

Keep them as stall ceilings, not stopwatch targets — generous enough that a slower supported
machine passes, tight enough that a path going file-proportional fails (AGENTS.md rule 15).
Say in the commit message which machine and fixture size produced them.

Temporarily lowering one budget is the harness's own smoke test: the run must fail.

```bash
pnpm perf:measure --budgets /tmp/tight-budgets.json
```

## Reports

`perf-report/big-bible-<timestamp>.json` plus `perf-report/latest.json` (both gitignored —
publish the directory as a CI artifact). Each report carries the git sha, the target hosts,
the fixture's shape, every operation's distribution, the flat `metrics` map budgets were
checked against, what was skipped and why, and the verdict.

## Layout

```
scripts/perf/
├── budgets.json           the contract
├── seed-big-bible.ts      CLI: seed the fixture
├── measure.ts             CLI: measure + enforce budgets
├── presence-load.ts       CLI: presence load on its own
└── lib/
    ├── big-bible-plan.ts  the fixture as pure data (deterministic)
    ├── client.ts          the HTTP/WS surface the harness drives
    ├── fixture-handle.ts  .perf/big-bible.json read/write
    ├── stats.ts           percentiles, concurrency runner
    ├── budgets.ts         budget parsing + evaluation
    ├── report.ts          report assembly + rendering
    ├── browser-probe.ts   Playwright long-task probe
    └── presence.ts        the WebSocket load itself
```

The pure modules (`big-bible-plan`, `stats`, `budgets`, `report`) have unit tests in the root
Vitest suite, so the arithmetic a budget verdict rests on is checked without a stack.

## Deliberate limits

- **Local dev stack is the supported target.** `--auth-base` / `--sync-base` / `--app-base`
  point it elsewhere, but the budgets are calibrated for the local stack, and the dev-stack
  `/__dev__/login` bypass the harness signs in with only exists there. Hosts resolve in one
  order for every command: the flag, else `PERF_AUTH_BASE` / `PERF_SYNC_BASE`, else the
  target the handle was seeded against, else the local stack — so a fixture seeded elsewhere
  is measured there without passing the flags again.
- **Readiness selectors for the browser screens are defaults, not truths**
  (`[data-cell-id]` for the editor, `main` for rules). When the UI moves, the probe fails
  with the page it got stuck on and you pass `--editor-ready` / `--rules-ready`. It never
  silently reports a zero.
- **Audio seeding is opt-in and synthetic.** `pnpm perf:seed --audio N` attaches takes whose
  `frontier-audio://` URLs point at no real R2 object: enough to make the audio progress
  columns non-empty, not enough to play. Default 0. Real audio rows need R2 artifacts, which
  belongs with the audio export/import suites rather than here.
- **One writer identity.** Every commit is authored by the dev user, so this measures server
  contention on one project, not per-user authorization cost.

---

# Interaction benchmark (AQU-2654)

The harness above answers "how long does the screen take to open, and how fast does the
server answer". It cannot see a click that takes 800 ms, because that cost is not latency: it is
**how many times React commits for one action × how much of the tree each commit renders × the
work done inside render**. `pnpm perf:interaction` measures exactly those three, per action, in
the real editor. The reasoning and the patterns it guards are in
`docs/decisions/0013-interaction-cost-is-commits-times-tree.md`.

## Run it

```bash
bash scripts/perf/stack-up.sh          # or `pnpm dev`; native Postgres, no Docker needed
pnpm perf:interaction                  # build → serve → seed if needed → measure → enforce budgets
pnpm perf:interaction --no-build       # reuse .perf/interaction-dist from the last run
pnpm perf:interaction --only plain     # one fixture; budgets for the other are not required
pnpm perf:interaction --suggest-budgets
pnpm perf:interaction --no-1x          # skip the unthrottled count pass (below)
```

The workers do not have to be on :8788/:8789. `PERF_AUTH_BASE` / `PERF_SYNC_BASE` point the whole
run (the build's `VITE_AUTH_BASE` / `VITE_SYNC_WORKER_HOST`, the seeding, the sign-in) at another
stack. The harness never uses a Vite dev server on :5173: it serves its own build on :4175.

It builds the SPA in production mode, **unminified** (so the report can name components), serves
it with `vite preview` on :4175, signs in through the dev stack's login bypass, and drives one
file of a small seeded project at `--throttle 4` (Chrome CPU slowdown — a datacentre core is
several times faster than a translator's laptop). Two fixtures, seeded once into `.perf/`:

- `plain` — 2 files, 400 cells, no glossary;
- `glossary` — the same, plus 664 active terms with forms, affixes and mark folding.

The project is small on purpose. None of the cost this measures comes from the amount of data.

The scenario edits the same cells every run, so a fixture that has been run against is in a
different state from a new one: on a new fixture those cells are untranslated, and a first
translation renders more and reads more than an edit does (`plain.commit.rowRenders` 28 against
11 on the same code). The budgets describe the run-against state. When the harness seeds a
fixture it therefore runs the scenario once without measuring ("settling pass" in the log), which
is why the first run on a new machine takes about twice as long. Deleting `.perf/interaction-*.json`
by hand gets the same treatment on the next run.

What the scenario types is added to what the cell already holds, so the cells it edits used to grow
with every run (after a dozen runs one cell held 729 characters). Taller rows leave fewer rows in
the virtualized window, and every count that scales with the rows on screen drifted down on an
unchanged tree. Each pass therefore first puts the cells a previous run typed into back to one
fixed, non-empty, validated text (`lib/scenario-reset.ts`), so every pass starts from the same
fixture. Validated, because the editor validates a human edit: a reset cell left unvalidated turns
the scenario's commit into a change of the validated set, which refetches cell confidence and
renders more (commit `rowRenders` 11 → 19).

## What is measured

| Phase | The user… | Headline metrics |
| --- | --- | --- |
| `openSerial` | opens the file, with responses handed over one at a time (below) | `reactCommits`, `componentRenders` |
| `open` | opens a file | `readyMs`, `longTaskTotalMs`, `requests` |
| `activate` | clicks into another cell | `ms` to an editable caret, `reactCommits`, `componentRenders` |
| `typing` | types 40 characters | `inputToPaintP95Ms`, `componentRendersPerKey` |
| `commit` | stops typing; the cell commits | `reactCommits`, `workspaceRenders`, `rowRenders`, `requests` |
| `editTab` | makes five short edits, Tab after each | `tabMedianMs`, `reactCommitsPerEdit`, `requestsPerEdit` |
| `tabReturn` | leaves the tab for 30 s and comes back | `blankFrames`, `longTaskTotalMs`, `requests` |

Every metric is `<fixture>.<phase>.<name>`. The report (`perf-report/interaction-latest.json`)
also carries, per phase, `topRenders` (the 25 components that rendered most),
`repeatedRoutes` (requests sent more than once for that one action) and `commitLog` (every commit
in order: ms after the phase's first commit, components rendered, and the topmost component that
rendered — diff two runs' logs to see which commits a count gained or lost).

**Why the open is counted twice.** Opening a file sends about 39 reads. Each response that sets
state renders the workspace (100–900 components), unless it lands in the same task as another
response and React batches the two into one commit. Which responses share a batch depends on
server and CPU timing, so on one tree the timed `open` measured 7,033 to 9,581 renders (backlog item
37), and 43 to 79 commits across the 2026-11-20 runs. Those two counts are still reported but not budgeted. The `openSerial`
phase opens the same file in its own browser context with every API response held and released in
request order, one at a time, each once the page is idle and has not committed for 400 ms
(`lib/serial-responses.ts`). Each response then pays its own render every run, so the count is the
open's cost with no batching, and it moves only when what a response renders changes. It carries
the open's count budgets. The requests still reach the server at once; WebSocket frames are not
held.

**The 1× count pass.** Under the 4× throttle, state updates that land close together fall into one
React batch, so removing one of them can leave a 4× count unchanged (backlog item 39: 9 workspace
renders per commit at 1×, 7 at 4×). After the measured pass the harness therefore runs the scenario
again unthrottled, without `tabReturn`, and reports its counts as `<fixture>.<phase>@1x.<name>`
(`plain.commit@1x.workspaceRenders`). Those metrics are not budgeted and `--suggest-budgets` leaves
them out; compare them before and after a change that removes an update. `--no-1x` skips the pass,
and `--throttle 1` makes it redundant, so it is skipped then too.

## Budgets

`scripts/perf/interaction-budgets.json`, `max` only. Two kinds of number:

- **Counts** (`reactCommits`, `componentRenders`, `workspaceRenders`, `requests`, …) do not
  depend on the machine. They are the contract, with 25% headroom over the last measurement.
- **Timings** (`…Ms`) depend on the machine. They carry 100% headroom and exist to catch a
  path going several times slower, not to be a stopwatch (AGENTS.md rule 15).

**A budget is lowered when a change improves the number, and never raised to make a change
pass.** Raising one is a person's decision, made in a PR that says why.

## Compiled components

The run also fails when the React Compiler skipped `EditorTable`, `EditorRow` or
`TranslatedEditor` (`lib/compiled-components.ts` reads the build). A skip is silent, and the 25%
count headroom hid one for four weeks. To see the reason, run the compiler on the file with a
`logger` (`babel-plugin-react-compiler`, `logger.logEvent`); backlog item 8 lists the usual ones.

## Finding the cause

The report says *what* rendered. To see *why*, in order of cost:

1. **Read `topRenders` for the phase.** A component that is closed, off-screen, or unrelated to
   the action should not be in the list at all. `workspaceRenders` above 1–2 for a single action
   means several separate state updates; list them (store emits, `setState` after an `await`,
   one per network response).
2. **Read `repeatedRoutes`.** The same route twice for one action is two subscribers doing the
   same read, or a write followed by a read of what it wrote.
3. **Profile.** With the preview still up (`--no-build` leaves the dist in place; serve it with
   `pnpm exec vite preview --outDir .perf/interaction-dist --port 4175`), open Chrome DevTools →
   Performance, CPU 4× slowdown, record the one action. Because the build is unminified the
   flame chart has real names. In the Bottom-Up tab, group by function: time under
   `renderWithHooks` is factor 2 (tree per commit), a hot non-React function called from a
   component body is factor 3 (work in render).

Name the mechanism in one sentence before changing code.

---

# Surfaces probe (AQU-2654)

`pnpm perf:interaction` covers the editor's cell rows. `scripts/perf/surfaces-probe.ts` asks the
same three questions (commits per action × tree per commit × work in render) of **everything
else**: first load, the shell and route changes, the projects list, org pages, the project
overview and settings, the workspace's dialogs and docks (import, export, search, comments,
history, timeline), the comments / glossary / Living Memory pages, the voice studio.

It has no budgets and does not gate anything: it produces a ranking for a person (or the nightly
routine) to work down.

```bash
pnpm exec tsx scripts/perf/seed-big-bible.ts --books 2 --cells 400 --handle .perf/surfaces.json
pnpm exec tsx scripts/perf/surfaces-probe.ts                  # build → serve (:4180) → measure → rank
pnpm exec tsx scripts/perf/surfaces-probe.ts --no-build --label after --compare perf-report/surfaces-before.json
pnpm exec tsx scripts/perf/surfaces-probe.ts --no-build --only search,projects-list
pnpm exec tsx scripts/perf/surfaces-probe.ts --no-build --handle .perf/interaction-glossary.json --only glossary-page
```

A **surface** is a list of **actions**; an action is one gesture (a route change, a click, a few
keystrokes). The probe is reset before the action and read once the network has been quiet for
1.5 s, so a row is the whole cost of that gesture, the reads it triggers included. Output: the
table, ranked by blocked main-thread time at `--throttle 4`, then commits, then repeated routes;
and `perf-report/surfaces-<label>.json`, which also has `topRenders` and every request URL per
action.

Some surfaces end with an **`idle 6 s`** action: nobody touches anything. A screen at rest should
commit nothing, so a count there is a ticker or a poll re-rendering the page for as long as it
stays open.

Three flags answer "why":

| Flag | Says |
| --- | --- |
| `--why A,B,C` | For each named component, which props changed identity each time it rendered — `(mount)`, a prop name, or `(no prop changed)` (its own state, a context, or an un-memoized parent). "The rows re-render on every keystroke" becomes "because `onLanesChanged` is a new function each time". |
| `--profile "<surface / action>"` | CPU self time by function for the matching actions — where a long task with few renders actually went. |
| `--explore` | Writes each action's accessibility tree to `.perf/surfaces-explore/`, for writing or fixing a scenario's selectors. |

Fixtures: the small project is enough for everything that does not scale with data. Use the
interaction benchmark's `glossary` handle for the glossary page (664 terms) and a larger seed
(`--books 20 --cells 6000`) for list-shaped surfaces, where cost that grows with the number of
files is the finding. Counts are comparable across machines; timings are indicative only.
