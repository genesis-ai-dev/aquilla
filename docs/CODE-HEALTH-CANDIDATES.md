# Code-health candidate ledger

Bigger opportunities spotted during `/code-health` runs that exceeded that run's budget
(one theme, ≤300 lines, ≤8 files). Not done yet — pick one up in a future run. Prune entries
a later run completes.

## How this file is organised

- **This file** holds the *open* candidates: work a run found, could not fit in its budget,
  and left for a future run. Prune an entry once a later run completes it.
- **Past run records** — what each run shipped, the gates it saw, the sandbox recipe it used —
  live one file per month under [`docs/code-health/runs/`](code-health/runs/):
  - [`runs/2026-08.md`](code-health/runs/2026-08.md) — 4 runs: 08-11, 08-17, 08-24, 08-31
  - [`runs/2026-09.md`](code-health/runs/2026-09.md) — 5 runs: 09-18, 09-21, 09-23, 09-25, 09-28
  - [`runs/2026-10.md`](code-health/runs/2026-10.md) — 13 runs: 10-02, 10-05, 10-07, 10-09, 10-12, 10-14, 10-16, 10-19, 10-21, 10-23, 10-26, 10-28, 10-30
  - [`runs/2026-11.md`](code-health/runs/2026-11.md) — 13 runs: 11-02, 11-04, 11-06, 11-09, 11-11, 11-13, 11-16, 11-18, 11-20, 11-23, 11-25, 11-27, 11-30
  - [`runs/2026-12.md`](code-health/runs/2026-12.md) — 10 runs: 12-02, 12-04, 12-07, 12-09, 12-11, 12-14, 12-18, 12-21, 12-25, 12-28
  - [`runs/2027-01.md`](code-health/runs/2027-01.md) — 1 run: 01-01

  A run appends its own record to the current month's file rather than to this one. That keeps
  this page short enough to read at the start of every run, and keeps a repo-wide sweep from
  having to exclude the ledger so that its own prose cannot prove a symbol live.

## ⚠ Before dating any candidate: `git fetch --unshallow` FIRST

**Found 2026-12-25, and it had been silently wrong for months.** This routine's sandbox clone is
**shallow** — 1,322 of 16,054 commits, 67 graft points, history beginning 2026-11-09. The
freshness filter the 2026-11-20 entry made mandatory (`git log --diff-filter=AM -S<name>`, and
`git blame`) **cannot see past a graft**, so it silently reports the boundary commit — usually a
recent merge — as the introduction. Measured on three symbols the same day, it was off by
11 days, 5 weeks and ~3 months, in both directions.

That matters because the filter's whole job is to stop a run deleting a seam a half-landed
feature is about to use, and a wrong-but-plausible three-week-old date is exactly the answer
that makes a fresh symbol look safe.

```sh
git fetch --unshallow                    # ~40 s here
git rev-parse --is-shallow-repository    # MUST print false before you trust any date
```

`git blame -L <line>,+1` printing `^` before the sha is the tell: that is a boundary commit, not
an introduction. The 2026-10-30 run hit this on `deleteCellsCache` and recorded it as "history
inconclusive" for that one symbol; it is not — it is a hole under the whole method, and it cost
that candidate two months (it was deleted on 2026-12-25 in about a minute once the clone was
complete).

**Also: a sweep for dead exports should tokenise the tree once, not grep per name.** The
2026-12-18 recipe (`xargs grep -owHF -f names.txt`) does not scale to 19k declarations — it was
abandoned after 17 minutes. Tokenising every tracked file once with
`grep -aoHE '[A-Za-z_$][A-Za-z0-9_$]*'` and joining against the declaration list takes **9.5 s**
for ~4.0M unique (file, identifier) pairs. Keep the `-a`: six tracked sources contain NUL bytes
and `grep` otherwise reports "binary file matches" instead of their contents.

**And before deleting any exported *constant*, grep its VALUE, not just its name.** An
identifier sweep reports a string constant as unreferenced precisely when its callers inlined
the literal — the opposite of dead. Two of 2026-12-25's seven candidates were saved this way;
see that run's "Live by value, dead by name" section.

## The zero-reference export inventory, re-measured on a COMPLETE clone — 83 left

- **Found**: 2027-01-01, the first sweep run after `git fetch --unshallow` (16,539 commits).
  **This supersedes the 2026-10-02 record's list of 41**, which was measured on the shallow
  clone and is both incomplete and undated.
- **The numbers**: 86 exported declarations in `src`, the four worker packages, `db/shared`
  and `scripts/` occur **exactly once tree-wide** — their own declaration. This run deleted 3
  (the kill-switch React bindings, see `runs/2027-01.md`), leaving **83**. Every one now has a
  *trustworthy* introduction date, which is the part the shallow clone could never give.
- **Why it is a standing candidate and not one run's work**: the three shapes the 2026-10-02
  entry named still apply per symbol — (a) superseded, (b) a paired API whose other half is
  live, (c) deliberate forward-compat — and only a per-symbol read tells them apart. 83 is
  8–15 runs. Work it by **cluster**, never by list position.
- **The recipe, which is the reusable part** (~15 s end to end, and it replaces every earlier
  per-name grep):

  ```sh
  git ls-files -z '*.ts' '*.tsx' | xargs -0 grep -aoHE '[A-Za-z_$][A-Za-z0-9_$]*' > tokens.txt
  awk -F: '{i=$NF; c[i]++} END{for(k in c) print k"\t"c[k]}' tokens.txt > occ.txt
  # join occ.txt (count == 1) against the `^export (const|function|class|interface|type|enum)`
  # declaration list, with test/spec/fixture files excluded from DECLARATIONS but kept in tokens.txt
  ```

  Two things this gets right that earlier attempts did not. **Count occurrences, not distinct
  files**: a `count-of-files == 1` filter reports 4,377 names, because an export used only
  inside its own module satisfies it — that is an unnecessary `export` keyword, not dead code.
  And keep `grep -a`: nine tracked sources contain NUL bytes and `grep` otherwise prints
  "binary file matches" instead of their contents.
- **The clusters worth taking, in the order a future run should take them** (dates are true
  introductions, verified against the complete clone):
  - **The oldest SPA singletons, 2026-04 → 2026-07** — `migrateComment`
    (`src/lib/codex-editor/merge/comments.ts`, 2026-04-15), `selectionSize`
    (`src/lib/audio/selection.ts`, 2026-05-01), `fetchCommentsForCell`
    (`src/lib/sync/comments-read.ts`, 2026-05-26), `useAnyGeminiKeyError`
    (`src/lib/audio/tts.ts`, 2026-05-31 — **its doc comment claims "Used by
    VoiceLibraryPanel"**, which is false, so deleting it also removes a lying comment),
    `footnoteRawLeafText` (`src/lib/richtext/usfm-plain-text.ts`, 2026-06-17),
    `sectionProgressToVerseRollup` (`src/lib/progress/canonical-rollup.ts`, 2026-07-10),
    `sourceLocationFromLocator` (`src/lib/import/normalized-manifest.ts`, 2026-07-20). Seven
    symbols across seven files — **at the ≤8-file budget, so it is a run on its own**, and each
    still owes its own supersession story.
  - **`detachProjectSource`** (`src/lib/sync/cloud-projects.ts`, 2026-06-10) — deliberately
    separated from the group above. It is the typed client for a **live** server route
    (`POST /api/v2/projects/:id/detach-source`), so deleting it removes the only named caller
    of a capability the backend still serves. Same shape as the 2026-12-18 run's "live `DELETE`
    route with no caller" finding: state it for a human rather than deleting it quietly.
  - **The prefs getters and the `*ForTests` resets** — `getShowHiddenCells`,
    `getQueueTargetSlots`, `listPersonPrefs`, `__resetSharedClipDecoderForTests`. All shape
    (b): each sits beside a live setter, and deleting the reader leaves a write-only store.
    Cheap to read, and the answer may well be "keep".
- **Explicitly NOT on the list**: `useCellStoreViews`
  (`src/hooks/useActiveCellStore.ts:4150`, 2026-07-06) — the `readAtVersion()` trap zone, still
  do-not-touch; `emitSourceCellReorder` (`src/lib/sync/events-emit.ts`) — frozen event
  contract; `ThemeToggle` (`src/branding/ThemeMode.tsx`, 2026-04-27) — branding, frozen.
- **Proof needed, per cluster**: the complete-clone `git log -S<name> --all` story (a symbol
  with **one non-code-health commit** was born unreferenced, which is the cleanest case),
  `git grep -lw` over all tracked files of any extension, a **value** grep for any constant,
  the owning module's colocated test left untouched, and `pnpm build` with a `dist/`
  byte-compare. Byte-identity is the expected result; a bundle that *moves* means the symbol
  was reachable and the premise was wrong.

## The `bible-swap` port landed 14 unreferenced exports in one commit — partner-owned

- **Found**: 2027-01-01 sweep. **Not touched**, and not because of budget.
- **Friction**: 14 of the 83 zero-reference exports are in
  `src/partner-integrations/biblica/bible-swap/**`, and **13 of them share one introduction
  date, 2026-10-06** — the commit that ported the slice in. They are a port's unused surface,
  not accreted debris: `applyBibleSwapToStudyXml`, `serializeBibleVerseIndexForAnalysis` /
  `deserializeBibleVerseIndexForAnalysis` (a matched pair, neither half live),
  `clearParagraphIndexCache`, `isUsableMappingPlan`, `formatValidatorIssues`, the four
  `{FRENCH,HINDI,MARATHI,PORTUGUESE}_VOLUMES` constants, and five `chapterBlocks.ts` helpers
  (`chapterOneIfMissing`, `nextVerseNumberAfter`, `paragraphHasProseText`,
  `readChapterFromParagraph`, `getLastVerseParagraphStyle`, `verseClosedInParagraph`).
  `isStreamSwapError` (2026-12-18) is the one recent addition and is plainly in-flight.
- **Why deferred**: `partner-integrations/` is **partner-owned** by AQU-1286, and the deletion
  question here is not "is this reachable" but "does the partner's own tree still call it" —
  this repo is not the whole story for code that ports in from Martin's. A port's unused
  exports are also the likeliest thing the *next* port re-adds. That is a partner's call, not a
  code-health run's. (The 2026-12-28 run touched this folder for non-null assertions, which is
  a different matter: it removed no surface.)
- **Proof needed**: confirmation from whoever owns the upstream bible-swap tree that the
  symbols are unused there too, then the usual per-symbol story plus
  `npx tsx scripts/make-public-copy.ts` still clean.

## `validate-imported-books.smoke.spec.ts` asks for a label #2592 renamed — RED since 2026-12-30

- **Found**: 2027-01-01 final gate. Pre-existing, reproducible (not a flake), and the fix is
  inside `e2e/` — frozen for this routine.
- **File**: `e2e/specs/editor/validate-imported-books.smoke.spec.ts`, lines **33, 34, 38**.
- **Friction**: PR **#2592** (AQU-2862/AQU-2863, merged 2026-12-30, `68e03dd6e`) renamed
  `editor.batchBooks.menuValidate` / `validateTitle` / `confirmValidate` from
  `Validate books…` / `Validate books` to **`Validate text in books…`** / **`Validate text in
  books`**, and did not update this spec. `git grep "Validate books" -- src` now returns
  nothing; only the spec and `e2e/journeys/PR-BOT.md:404` still use the old wording.
- **Blast radius**: `pnpm test:e2e:smoke` is red on clean `dev` (120/121), so the pre-push hook
  and CI fail for every PR opened since 2026-12-30. The 2026-12-28 run had recorded
  **121/121, exit 0, standing red set EMPTY** — this is a two-day-old regression in the gate,
  not an old flake.
- **Proved pre-existing three ways**: failed in the 3-shard suite with the diff (18.9 s), alone
  with the diff (18.5 s), and alone with the diff **stashed on clean `dev`** (18.2 s) — same
  locator, same error, same timing. The byte-identity shortcut does **not** apply to smoke here:
  `scripts/e2e-up.ts:109` builds its own `--mode test` bundle per shard rather than serving the
  production `dist/` a code-health run byte-compares.
- **Fix**: three string literals in the spec, plus the `PR-BOT.md` prose line. Not a diagnosis.
  Worth pairing with a check of whether anything else in `e2e/` still says "Validate books".

## Two admin date tests are year-boundary time bombs — RED on `dev` since 2027-01-01

- **Found**: 2027-01-01 baseline. Pre-existing, so out of scope by construction, and the fix
  is **inside a test file** — doubly frozen for this routine.
- **Files**: `src/components/admin/AdminPeopleSection.test.tsx:93` ("shows short calendar dates
  for last active and joined") and `src/components/admin/AdminTenantsSection.test.tsx:37`
  ("shows a short created date with tooltip").
- **Friction**: both hardcode a `"2026-01-01"` fixture, then build the expected label with
  `{ month: "long", day: "numeric" }`. `fmtShortCalendarDate` (`src/lib/format-date.ts`) only
  uses those options while the date is **inside the last 365 days**; past that it renders
  `{ month: "short", year: "numeric" }`. The fixture crossed that line on 2027-01-01, so the
  component correctly renders `Jan 2026` and the assertion hunting `January 1` fails. Passed on
  2026-12-31; fails every day since.
- **Why this matters beyond the two specs**: `pnpm test` is red on clean `dev`, so every PR
  opened from today inherits two failures and every code-health run has to re-argue them. And
  re-dating the fixture to `"2027-01-01"` just re-arms the bomb for 2028 — the fix is a fixture
  relative to `Date.now()`, or `vi.setSystemTime` to freeze the clock.
- **Not filed in Linear**: attempted, but the `leisure` MCP server failed to connect this
  session (`CONNECTION_CLOSED`), so `/issue debug` had no transport. **Needs a human to file
  it** (status `Triage`). A repo-wide sweep for the same pattern —
  a hardcoded year-bearing fixture compared against a year-aware formatter — is worth doing
  with it.

## Redundant `]!` index assertions — 217 lines left, and the queue keeps refilling

- **Found**: running candidate of the type-tightening theme (slices shipped 2026-11-30,
  2026-12-11, 2026-12-28). Promoted to this page on 2026-12-28 because three runs in a row
  re-derived the inventory from an older run's prose and two of them inherited a wrong number.
- **Friction**: `arr[i]!` asserts what the checker already concluded —
  `noUncheckedIndexedAccess` is **not** set in `tsconfig.app.json`, so `arr[i]` is already `T`.
  The assertion is erased at emit, so removing a redundant one is provably a no-op
  (byte-identical `dist/`), which makes this the cheapest-to-prove theme in the rotation.
- **Where it stands, measured 2026-12-28** (after that run deleted 48 in
  `src/partner-integrations/biblica/*`): **217 lines**, not the 125 the 2026-12-11 run
  projected. The axis **grew**, because `src/lib/document-preview/paged/` (**72** sites) landed
  2026-12-22 as one commit. Remaining concentrations: `document-preview/paged` 72,
  `export/audio-format` 29, rest of `src/lib` ~30, the two workers ~20, `src/components` ~10.
- **Recommended next slice**: **`src/lib/export/audio-format/*`** (29 — `m4a-muxer.ts` 12,
  `wav-writer.ts` 9, `encoder.ts` 8). Stable since 2026-11-09, one coherent subsystem, fits a
  budget. **Not** `document-preview/paged` despite its size: six days old at time of writing,
  still settling.
- **Why it keeps exceeding a budget**: 217 lines is 5–8 runs at one subsystem each, and the
  worker slices (`sync-worker`, `auth-worker`) each need that package's own `npm test`
  baselined *and* lose the bundle-hash proof (no `vite build`), so they are strictly
  weaker-proved than an SPA slice. Finish the SPA first.
- **Proof needed, per slice**: (a) `grep -v ']!='` over the target files *before* substituting;
  (b) `git diff -U0` parsed to assert `old.replace("]!","]") == new` on every changed line;
  (c) `pnpm build` green — this is the only check that a given `!` was not load-bearing on a
  `(T | undefined)[]`; (d) `dist/` manifest byte-identical.
- **Use the corrected enumeration** — 2026-12-11's filter says `__tests__` and so misses
  `src/lib/export/audio-format/__test__/helpers.ts` (singular, 33 sites, a frozen test helper):

  ```
  grep -rn ']!' src auth-worker/src sync-worker/src agent-worker/src worker \
    --include=*.ts --include=*.tsx \
    | grep -v "\.test\.\|\.spec\.\|__tests\?__\|\.fixtures\." | grep -v ']!='
  ```

## `src/components/ExportDialog.tsx` — `fmt === "..."` export-format ladder, ~930-1330+

- **Found**: 2026-09-09 run, surveying complexity-reduction candidates (this run shipped the
  smaller `dominantScript()` lookup-table conversion in `src/lib/timeline/cue-links.ts`
  instead — see git history).
- **Friction**: 9 branches keyed on export format (`usfm`, `docx`, `pptx`, `idml`,
  `audio-by-character`, `audio-by-line`, `character-sheets`, `project-report`, `sdbh-xml`)
  look like the same if/else-ladder-to-lookup-table smell, but each branch is 30-100+ lines
  of async, side-effecting work (dynamic `import()`, toast lifecycle via `exportToastRef`,
  shared mutable locals like `idmlTelemetryStartedAt`/`recoverableIdmlOriginal`, early
  `return`s that abort the whole handler, PostHog telemetry).
- **Why deferred**: a lookup-table dispatch would need each branch extracted into a
  same-signature async handler capturing a dozen closure variables — a real refactor, not a
  mechanical one. Spans 400+ lines (blows the ≤300-line budget on its own), no dedicated
  unit test found for this component, and the risk of subtly changing early-return/toast-state
  behavior is high for a routine that can't touch tests to pin the new behavior.
- **Proof needed**: would need either a new characterization test (out of scope for this
  routine) or a human-supervised manual QA pass per export format before/after, given no
  existing test coverage to lean on.

## `auth-worker/src/lib/contextual/tick.ts` — nested ternaries in `spanReasonCodes`/`eventOutcome`

- **Found**: 2026-09-09 run, same survey as above.
- **Friction**: deep nested-ternary logic, mechanically improvable to guard clauses.
- **Why deferred**: this is the durable contextual-run engine with dense cross-function
  invariants — too much blast radius for a routine cleanup pass without a human familiar
  with the invariants reviewing the rewrite.

## `src/components/org/ArchivedProjects.test.tsx` — flaky in the full `pnpm test` run

Spotted in the 2026-08-28 run's baseline (unrelated to that run's `milestones.ts` change —
reproduced with zero diff against `dev`, twice). "lists archived projects in a table and
restores on click" and/or "lists recently deleted files with a project column and restores
on click" intermittently fail with `getByRole("menuitem", { name: "Restore" })` not found
(the dropdown menu wasn't open yet when the assertion ran) when run inside the full 939-file
suite; count varied 2–3 failing tests across repeated full-suite runs. Not reproduced by
running the file in isolation (not attempted this run — full-suite reproduction was already
consistent enough to treat as pre-existing and out of scope). Likely the same family of
issue as the `TeamsList.test.tsx` full-suite-only flake filed as
[#410](https://github.com/genesis-ai-dev/aquilla/issues/410) (test-isolation/ordering
sensitivity under vitest's worker sharding), though this one appears without any file-count
change, so it may be a distinct root cause (a race between the click and the menu's open
animation/portal mount, not sharding). Needs a `/diagnose` pass or a human to add a
`findByRole`/`waitFor` around the menu-open step in that test — out of scope here since this
routine never modifies test files.

## ESLint `globalIgnores(['dist', '.claude'])` doesn't reach nested `packages/*/dist`

- **Found**: 2026-08-26 run, while diffing `pnpm lint` output against baseline for the
  `milestones.ts` non-null-assertion pass. `eslint.config.js:27` ignores a bare `dist`,
  expected (per ESLint's doc'd "no-slash pattern matches at any depth") to cover
  `packages/idml-roundtrip/dist/` too — but it doesn't: once that gitignored package is
  built (`pnpm build` runs `tsc -b`, which compiles it as a project reference),
  `packages/idml-roundtrip/dist/engine.js` and `legacy.js` show up in `pnpm lint` with an
  `Unused eslint-disable directive (no-control-regex)` warning baked into the compiled
  output. Confirmed by `rm -rf packages/idml-roundtrip/dist && pnpm lint`: problem count
  drops back to exactly the pre-build baseline (780 problems, identical file list).
- **Friction**: `pnpm lint` is stateful depending on whether `packages/idml-roundtrip`
  has been built locally in this checkout — a contributor who runs `pnpm build` before
  `pnpm lint` sees 2 extra warnings a contributor who doesn't never sees, purely from
  build-artifact non-determinism in the checkout, not from source changes.
- **Why deferred**: `eslint.config.js` is config, not one of this run's rotation themes,
  and touching the ignore pattern needs its own verification pass (confirm it actually
  excludes the nested dist without accidentally widening scope elsewhere) — out of budget
  for a run already spending its diff on `milestones.ts`.
- **Proof needed**: change `globalIgnores(['dist', '.claude'])` to a pattern that also
  matches nested package `dist/` dirs (e.g. add `'**/dist'` alongside the existing
  `'dist'` top-level entry, or confirm why the documented any-depth semantics aren't
  applying here — worth reading the `eslint/config` `globalIgnores` implementation before
  changing the pattern). Verify with the same `rm -rf packages/*/dist && pnpm build &&
  pnpm lint` byte-diff technique used to confirm this finding.

## "D1 is the live datastore" comment drift

- **Status**: `src/hooks/` and `src/components/` slice done in the 2026-08-11 run (7 files).
  A second slice done in the 2026-08-19 run (8 files, comment-only, reworded to "Postgres"):
  `src/lib/sync/audit-stats-overlay.ts`, `src/lib/sync/project-settings.ts`,
  `src/lib/sync/file-projection.ts`, `src/lib/sync/events-emit.ts`,
  `src/lib/audio/transcribe.ts`, `src/lib/audio/timings.ts`, `src/lib/rules/edit-miner.ts`,
  `src/lib/export/export-service.ts`. The last two remaining files,
  `src/lib/frontier/members.ts:21` and `src/lib/global-tm/index.ts:17`, were fixed in the
  2026-09-02 run (reworded to "Postgres" — same treatment). `src/lib/migrate/group-sync.ts:5`
  already frames it as historical ("completing the D1→Neon cutover") — confirmed correct
  as-is, leave alone.
- **False positives to skip** (not database D1 — a paragraph-model spec-section tag, see
  `docs/superpowers/specs/2026-06-18-paragraph-drafting-retrieval-context-design.md`):
  `src/hooks/useCells.ts:123,309`, `src/lib/parsers/paragraphs.ts`, `src/lib/parsers/types.ts:
  52`, `src/lib/sync/bulk-import.ts:67`, `src/lib/parsers/usfm-lossless.ts:31`,
  `src/lib/parsers/text-splitter.ts:6`, `src/lib/sync/project-settings.ts:65` ("D10" spec
  tag). Also skip `AD-2 chain pointer... entry came from D1` at `src/lib/parsers/types.ts:723`
  only after re-reading in context (mixed usage nearby).
- **Remaining**: none. **Closed 2026-09-25** by the fresh repo-wide grep this entry asked
  for: `grep -rniE "\bD1\b|d1_databases|D1Database"` over `src/`, `auth-worker/src`,
  `sync-worker/src`, `agent-worker/src` and `worker/` returns only (a) the paragraph-model
  `D1` spec tags listed above, (b) the contextual-pipeline "design §8, slice D1" tags in
  `auth-worker/src/{index,routes/contextual,lib/contextual/tick,services/sync-worker-notify}.ts`,
  (c) the `retention.d1`/`d7`/`d30` day-N field names in `auth-worker/src/lib/retention.ts`
  and `src/lib/frontier/admin.ts`, (d) correctly historical framing of the cutover in
  `auth-worker/src/index.ts:382-408` and `sync-worker/src/index.ts:7-124`, and (e) the
  **live** legacy-identity bridge (`auth-worker/src/services/frontier-d1.ts`,
  `legacy-user-migration.ts`, `routes/auth.ts`, `types.ts:114-118`), which really does read
  a separate Cloudflare D1 over its HTTP API and is not datastore drift. Nothing left to
  reword. Do not reopen without a *new* hit outside those five groups.

## "frontier-server" mentions in sync-worker — done 2026-09-02

- **Status**: fixed in the 2026-09-02 run. `sync-worker/src/cors.ts:4` and
  `sync-worker/src/events/role-policy.ts:3` reworded "frontier-server" → "auth-worker"
  (confirmed via `grep -rn "SYNC_SECRET_KEY" auth-worker/src` that auth-worker, not any
  retired service, is the actual server-to-server caller and role-hierarchy owner).
  `sync-worker/.dev.vars.example:4-6` (not source code, but same drift) also reworded.
  `sync-worker/src/admin.ts:24` — the entry that originally flagged this file no longer
  applies; a fresh grep found no "frontier-server" text left in `admin.ts` (already fixed
  or moved by an unrelated change since the candidate was logged).
- **Left alone (correctly historical, not drift)**: `sync-worker/src/events/role-policy.ts`
  is the only sync-worker hit that was live-framed. `src/lib/frontier/auth.ts:4` ("History:
  this file previously fetched... legacy frontier-server... Phase D cuts that dependency")
  and `src/lib/sync/sync-token.ts:7` ("old frontier-server still work" as an E2E-mock
  fallback) both already use explicit historical/legacy framing — correct as-is, same
  distinction the D1-comment-drift entries below already draw.
- **Still blocked (test file, frozen zone)**: `src/lib/frontier/roles.test.ts:24` — see the
  dedicated ledger entry below.
- **Proof**: comment-only edits; sync-worker suite 130/130 files, 1543/1543 tests, both
  baseline and after, byte-identical.

## Additional candidates from the 2026-08-11 component cleanup run

- **`src/components/RulesPage.tsx`** — done in the 2026-09-14 run. Confirmed zero real
  importers (no route entry in `App.tsx`, no colocated test file, not brand-gated, not
  imported by any e2e spec — `e2e/JOURNEYS.md` mentions it only in prose, which is a
  frozen path left untouched). `RulesSurface` (mounted via `ProjectSettings/RulesSection.tsx`)
  is the confirmed live replacement — it re-imports `BuiltinChecksList`, the same shared
  child `RulesPage.tsx` used to render. Deleted the 347-line file plus its now-orphaned
  `eslint-suppressions.json` entry, and fixed three directly-stale comments this deletion
  caused (`src/lib/qa/checks.ts`, `src/hooks/useOrgSettings.ts`,
  `src/components/onboarding/ProductTour.tsx` — all referenced `RulesPage.tsx` as a live
  convention example). `pnpm test` full suite: 1070/1070 files passed after (baseline had
  1 pre-existing failure, the known `AssignedToMe.test.tsx` full-suite-only flake — see the
  issue #410 family below — which did not reproduce this run, consistent with intermittent).
  It turned out **not** to have a colocated test (the original 2026-08-11 note guessed
  "671 lines total" including a test file that doesn't actually exist).
- **`src/components/TerminologyPage.tsx`** — done 2026-09-21 (`chore/aqu-1335-remove-dead-terminology-page`, AQU-1335).
  Zero importers since the 2026-07-08 glossary-editor swap: `/project/:id/terminology`
  renders `GlossaryEditor`, lazily mounted by `ProjectWorkspace.tsx`. It had stopped being
  harmless — PR #540 (AQU-208) applied its role-gating fix here, so the fix never reached
  users and the QA walk failed twice. Deleted the 1,535-line page plus everything only it
  reached: `TerminologyMergeDialog.tsx` (351), `TerminologyReviewQueue.tsx` (210),
  `CandidateTermsPanel.tsx` (151), `src/lib/terminology/candidates-worker.ts` (66, its
  `?worker` lazy import) and `src/lib/terminology/stats.ts` + `stats.test.ts` (206 + 230, the
  `LibraryStatsHeader` model). Like `RulesPage.tsx` it had no colocated test, and no e2e spec
  or page object referenced any of its test ids. On `CandidateTermsPanel`'s
  `SWARM-TODO(glue): mount this in the terminology view`: satisfied by supersession, not
  erased — the glossary-editor spec folds the review-queue and candidates panels into the
  surface, and `GlossaryEditor`'s "Suggest terms" calls `extractCandidates` itself and lands
  the results as draft rows. **Not** superseded: merge-duplicates. The spec keeps it ("mergeable
  via multi-select into the existing `TerminologyMergeDialog`") and the plan lists
  re-surfacing it as a follow-up, but nothing on the live surface has offered it since the
  swap. `mergeConcepts()` in `store.ts` and its tests are deliberately kept so that
  follow-up only needs UI; the dialog is recoverable from git (`git show
  707287dfd:src/components/TerminologyMergeDialog.tsx`). **Re-surfaced 2026-09-21 (AQU-1337)**:
  the dialog is back byte-for-byte and `GlossaryEditor` mounts it behind a "Merge duplicates"
  toolbar button, writing through `persist(mergeConcepts(…))`. Kept because `GlossaryEditor` still
  uses them: `TerminologyTermDetail`, `TerminologyViolationsInbox`, `candidates.ts`,
  `csv.ts`, `tbx.ts`, `store.ts`.
- **`src/lib/sync/projects-read.ts`**, `projects-read-types.ts`, and their test (220 lines)
  — unused Phase 2b wrapper. Grep precise paths/exports before deleting: a different,
  live `fetchAccessibleProjects` exists in `cloud-projects.ts`. **Blocked** by this
  routine's "no test file may be modified" rule: its only real importer is its own test
  file (`projects-read.test.ts`), and deleting the source without the test breaks the
  suite — the test would need to be deleted too, which this routine cannot do. Needs a
  human (or a non-code-health change) to remove the pairing together.

## `rules.*` i18n orphan keys — DONE 2026-10-07

All three prefixes (`rules.page.*` 7, `rules.createDialog.*` 16, `rules.suggestDialog.*` 3 =
26 keys), orphaned by the `RulesPage.tsx` / `RuleCreateDialog.tsx` / `RuleSuggestDialog.tsx`
deletions of 2026-09-14 and -18, were swept in the 2026-10-07 run — see that run's entry
in [`docs/code-health/runs/2026-10.md`](code-health/runs/2026-10.md) for the proof, the budget overage it cost, and the recipe the
`terminology.*` entry below can reuse verbatim. Nothing of this entry is left to do; do not
reopen without a *new* `rules.*` orphan.

## `terminology.*` i18n keys — orphaned by the `TerminologyPage.tsx` deletion (2026-09-21)

> **Status: DONE — all 51 keys swept.** `terminology.page.*` (16 keys) on 2026-10-16,
> `candidates.*` (11) on 2026-10-19, `libraryStats.*` (7) + `conceptDialog.*` (2) on
> 2026-10-26, `reviewQueue.*` (6) on 2026-11-09, `importDialog.*` (6) on 2026-11-23, and
> **`common.*` (3) on 2026-12-07** — see those runs' entries under
> [`docs/code-health/runs/`](code-health/runs/) for the proof and the per-slice recipe. **0 of the 51 remain.** What is left of this entry is
> only the 6 keys listed below as *already orphaned before* the 2026-09-21 deletion — a
> separate finding that was never part of the 51. Do not reopen the 51 without a *new*
> `terminology.*` orphan. All four `duplicate-exceptions.ts` entries are
> now gone: three with the 2026-10-26 slice and the fourth,
> `terminology.common.statusLabel`, with the 2026-12-07 one, which confirmed the
> 2026-10-26 prediction — its pair `org.orgHome.projectsPanel.statusLabel` carries no
> exception of its own and needed none, because it is the catalog's only other `Status` and
> so stops colliding entirely. The `importDialog.*` slice needed no change there at all, which
> re-confirms the rule: **check `duplicate-exceptions.ts` per slice, do not carry an
> expectation into one.**
> The swept lists below are kept as the record of what went; do not re-derive them. Note
> `candidates.ngramLength` was NOT one of the 11 — it is live in `CellTranscribeBadge.tsx`;
> see the 2026-10-19 entry. **The catalog is 18 locales now, not 11** (`fr`, `ru`, `sw`,
> `hi`, `ha`, `bn`, `am`, `pa`, `id` joined since 2026-10-26), so budget **~40 lines per
> key**, not ~30 — the `importDialog.*` slice came in at 261 lines for 6 keys (~43 each),
> so the remaining `common.*` (3) should land near ~130 and is one run on its own. Every
> slice touches **22 files** minimum (1 namespace + `duplicate-exceptions.ts` + 18 locales +
> `source-hashes.json` + `translation-baseline.json`) regardless of key count — the
> 2026-12-07 slice found `translation-baseline.json` carries per-key entries too, which this
> ledger had never listed; that is catalog breadth, and the line budget is the binding one.

- **Found**: deleting `TerminologyPage.tsx` and the modules only it reached (see the
  component-cleanup entry above) left 65 of the 239 keys in
  `src/lib/i18n/namespaces/terminology.ts` with no reader — **51 since AQU-1337 re-surfaced
  merge-duplicates** and put the 12 `terminology.mergeDialog.*` keys,
  `terminology.page.mergeDuplicatesButton` and `terminology.common.noRenderings` back in use;
  the lists below are the 51. Proof: for every key in the
  namespace's `messages` block, search all tracked `src`/`e2e`/`scripts`/`worker`/`tools`
  source outside `src/lib/i18n/` for the quoted key, then keep only the misses that the
  deleted files *did* reference. No live code builds a `terminology.*` key dynamically
  (no `` `terminology.…${ `` template anywhere), so a literal search is sufficient.
  - `terminology.page.*` (16): `editConceptAria`, `deleteConceptAria`,
    `reviewQueueCountLabel`, `candidateTermsCountLabel`, `addConceptButton`,
    `editConceptTitle`, `deleteConcept`, `deleteNamedConcept`,
    `reviewQueueHeading`, `candidateTermsHeading`, `conceptsHeading`, `noConceptsTitle`,
    `noConceptsDescription`, `addFirstConceptButton`, `renderingsColumnHeader`,
    `deleteConceptDialogTitle`
  - `terminology.candidates.*` (11): `emptyTitle`, `emptyDescription`, `countRankedByNc`,
    `ncTooltip`, `cTooltip`, `g2Tooltip`, `promoteButton`, `minedFromSummary`,
    `corpusScopeFull`, `corpusScopeCapped`, `miningLabel`
  - `terminology.libraryStats.*` (7): `heading`, `noActiveConcepts`, `activeConceptsLabel`,
    `enforcedLabel`, `infringedLabel`, `cellsAnalyzedLabel`, `mostInfringedLabel`
  - `terminology.reviewQueue.*` (6): `approveAria`, `rejectAria`, `readOnlyTooltip`,
    `emptyTitle`, `emptyDescription`, `awaitingReviewCount`
  - `terminology.importDialog.*` (6): `title`, `parsing`, `dropZoneText`,
    `chooseFileButton`, `csvColumnsHint`, `tbxDialectsHint`
  - `terminology.common.*` (3): `managed`, `notesLabel`, `statusLabel`
  - `terminology.conceptDialog.*` (2): `renderingPlaceholder`, `targetRenderingsLabel`
- **Already orphaned before that deletion** (same search, but the deleted files never
  referenced them either — 6 keys): `terminology.editor.loadingTermDetails`,
  `terminology.editor.errorConflict`, `terminology.editor.errorOffline`,
  `terminology.lookup.applyAria`, `terminology.lookup.applyButton`,
  `terminology.addConcept.description`.
- **Friction** — same shape as the `rules.*` entry above, plus two things that entry did
  not hit:
  - `Catalog` is `Partial<Record<MessageKey, MessageValue>>`, so a key dropped from the
    base namespace becomes an excess-property **tsc error** in every locale catalog that
    still carries it. The removal is therefore all-or-nothing across
    `namespaces/terminology.ts` (`messages` + `context.keys`, ~105 lines), the six
    generated catalogs under `src/lib/i18n/messages/` (62-65 lines each, and their header
    says "Do not hand-edit"), and `src/lib/i18n/source-hashes.json` (~378 lines).
  - `no-duplicates.test.ts` rejects a documented exception whose key no longer collides.
    Four of the orphans carry entries in `namespaces/duplicate-exceptions.ts`
    (`terminology.libraryStats.enforcedLabel`, `…libraryStats.infringedLabel`,
    `…conceptDialog.renderingPlaceholder`, `…common.statusLabel`); those must go in the
    same commit, and the *other* half of each pair needs a re-check for an exception that
    just became stale.
- **Why deferred**: orphaned strings are inert (nothing fails on an unused key), while the
  removal is ~900 lines across 10 high-churn files — three open PRs (#540, #547, #657)
  were in flight against this namespace's surface when the page was deleted, and #657 adds
  ~96 lines to `namespaces/terminology.ts` itself. Do it once those land, in the same
  single pass as the three `rules.*` prefixes above: same files, same proof.
- **Section headers**: the `── TerminologyPage.tsx: … ──`,
  `── TerminologyReviewQueue.tsx ──` and `── CandidateTermsPanel.tsx ──` comments in
  `namespaces/terminology.ts` now name deleted files (`── TerminologyMergeDialog.tsx ──`
  names a live file again since AQU-1337). Left in place on purpose, following
  the `rules.ts` precedent — they are the only provenance the still-present keys have.
  Remove the headers together with the keys, not before.
- **Also stale, not touched**: 28 of the 32 `T-*` rows in `docs/FEATURE-STORIES.csv` (all
  but T-16, T-24, T-30, T-31) cite the deleted files as their code pointers, and the early
  ones describe the retired tabbed page. Most have a live
  equivalent in `GlossaryEditor`, but T-02 (library statistics header) describes a feature
  nothing renders any more while still marked `Implemented`. (T-26/T-27, merge duplicate
  concepts, were in the same state until AQU-1337 re-surfaced merge and re-pointed them.) Re-pointing them is a feature-by-feature check against the live surface,
  not a mechanical path swap.

## Zero-importer sweep leftovers — 2026-09-18

A corrected repo-wide sweep this run (match `"…/<stem>"` in any import/export specifier
across `src`, `e2e`, `scripts`, all four worker packages, `parity` and `index.html`) turned up
these besides the two files deleted above. None were attempted — the run's budget was spent —
and each needs its own zero-importer re-verification before deletion, since files move.

- `src/components/CheckFileButton.tsx` (100 lines) — **done 2026-09-21.** Re-verified zero
  importers; the only remaining mention is the i18n section-header comment at
  `namespaces/rules.ts:111`. Supersession confirmed: `FileChapterToolbar.tsx:52` renders the
  live "Check file" trigger off the same `rules.checkFileButton.label` key, and
  `checkScopeSummary` (the one export it pulled from `CheckFindingsDrawer`) stays live via
  `CheckFindingsDrawer.tsx:301,308`. `FileChapterToolbar.test.tsx:200` asserts the
  `check-file-button` testid is *absent*, so it is unaffected.
- `src/components/onboarding/checklist/AiProviderStep.tsx` (221 lines) — **done 2026-09-21.**
  Both documented call sites are gone: `AiSetupDialog.tsx` no longer exists at all, and
  `SetupChecklistDrawer.tsx` imports seven checklist siblings but reaches AI provider setup
  through `AiModelsStep` instead. The migration the plan doc described had already completed;
  only the orphan file was left.
- `src/components/AudioRecorder/RecordingVideoStage.tsx` (135 lines) — **done 2026-09-23.**
  Re-verified zero references in code. `git log -S RecordingVideoStage` on
  `AudioRecordingModal.tsx` is empty, so the modal never imported it: AQU-906 (`8e7cd8b3`)
  added the component and it was never wired. The film panel that actually shipped is
  `RecordingVideoSurface` (AQU-646 stage 5), rendered at `AudioRecordingModal.tsx:1463` and
  carrying the same `data-testid="rec-video"`. `RecordingVideoSurface.test.tsx` passed at
  both baseline and final gate. Deleting it orphans five `audio.recordingModal.*` keys —
  see the follow-up entry in the 2026-09-23 record
  ([`docs/code-health/runs/2026-09.md`](code-health/runs/2026-09.md)).
- `src/lib/audio/browser-process-stub.ts` (14 lines) — **done 2026-09-21.** The build-config
  question this entry raised is answered: nothing aliases it. phonemizer's Node detection is
  now patched at transform time by `phonemizerBrowserUnpackPlugin`
  (`scripts/vite-phonemizer-browser.ts`) delegating to
  `src/lib/audio/phonemizer-browser-env.ts`; `vite.config.ts` has no stub alias, and the
  module was debris from the superseded alias-based approach. `pnpm build` stayed green.
- `src/components/ui/{attachment,item,bar-spinner}.tsx` — unused shadcn/ui primitives
  (`toggle-group.tsx` was on this list and is off it: `MediaImportPreviewDialog.tsx`
  imports it, confirmed by the 2026-10-14 sweep). Deliberately NOT logged as dead code: `src/components/ui/` is
  a vendored primitive library where "added ahead of first use" is normal, and `shadcn add`
  would just re-create them. Only worth touching if a human says the repo prefers a
  strictly-used-only `ui/` directory.
- Known-and-blocked, unchanged this run: the 15-file `src/components/import/*` orphan cluster
  (~3,900 lines, blocked on issue #410) and `src/hooks/useSubscribedConcepts.ts` (looks dead,
  is not — see below). (`TerminologyPage.tsx` and its `candidates-worker.ts` were listed here
  too; both went on 2026-09-21 — see the component-cleanup entry above.)

## `src/hooks/useSubscribedConcepts.ts` — looked dead, was not (resolved 2026-10-06, AQU-1721)

- **Resolved**: AQU-1721 wired the hook in. `ProjectWorkspace.tsx` and
  `ProjectSettings/RulesSection.tsx` call it, and it has its own test
  (`useSubscribedConcepts.test.tsx`). It is no longer a zero-importer candidate. Its old
  `SWARM-TODO` was stale: the server route it waited for
  (`GET /api/v2/projects/:id/termbase/concepts`) had landed on the same day as the hook,
  2026-06-08, and nothing ever called the hook.
- **History**: flagged by the zero-importer grep sweep of the 2026-08-14 run, and kept
  because its header described staged scaffolding for that route. The other entries that
  cite it as the "looks dead, is not" precedent are records of past runs, now under
  [`docs/code-health/runs/`](code-health/runs/).

The 2026-08-10 run also recorded an E2E limitation in the Claude Code web sandbox: its
Docker/Wrangler setup was not reliable enough to complete the smoke suite. This is an
environment note, not a product regression. The 2026-08-12 and 2026-08-14 runs hit the
same limitation (`pnpm test:e2e:smoke` → `Docker unavailable`, no local Postgres socket,
all 3 shards refuse to run rather than reset against a stale schema) — still an
environment gap, not something a code-health PR should try to patch around. The 2026-09-18
run hit it again, unchanged and with the same message; worth noting for anyone reading a
red smoke result in one of these PRs that it fails at `[boot 2/8] resetting … postgres
schema`, i.e. before Playwright loads a single spec, so it cannot be sensitive to the diff
under test — it is a hard no-result, not a failing assertion.

## Remaining "frontier-server" comment mention (frozen — test file)

- **File**: `src/lib/frontier/roles.test.ts:24` — a code comment referencing
  "frontier-server's `ROLE_NAMES` / migration 0013" inside a test file.
- **Friction**: same stale-terminology issue as the (now-fixed) src comments — the service
  is `auth-worker`/`aquilla-identity`, not `frontier-server`.
- **Why deferred**: the code-health routine's frozen zones forbid touching test files, even
  for a comment. Needs a human or a non-code-health change to fix.
- **Proof needed**: comment-only edit inside a test file; would need explicit sign-off
  since it falls outside the routine's "no test files" rule.

## Unused `eslint-disable` directives — DANGEROUS theme; read the 2026-10-09 entry first

> **⚠ This theme is not behaviour-preserving by default.** Deleting an `eslint-disable` for a
> `react-hooks/*` rule can un-skip the enclosing function for the **React Compiler** and change
> the production bundle — and `pnpm test` and `pnpm test:e2e:smoke` both run with the compiler
> OFF, so both stay green while the shipped app changes. The 2026-10-09 entry in
> [`docs/code-health/runs/2026-10.md`](code-health/runs/2026-10.md) has the mechanism, the hash table, and the required proof (a compiler-on
> `vite build` hash per arm, NOT a green suite). Do not take a `react-hooks/*` directive
> without it.

- **Found**: 2026-10-05 run, while diffing the touched files' lint output against baseline.
  **Partly done 2026-10-09** (see that run's entry): 3 of the 5 live-rule directives were
  deleted with a byte-identical production bundle; **2 were rejected** because they changed it
  (`RecordingVideoSurface.tsx:251`, `MarketingLoginRoute.tsx:51` — each held the only
  suppression in its component). What remains is those 2 plus the `no-console` family.
- **Friction** (current numbers, re-measured 2026-10-09 at `origin/dev` `ec9b6b13`): `pnpm
  lint` reports **48** `Unused eslint-disable directive` warnings, of which **32 are in test
  files** (29 `@typescript-eslint/no-explicit-any` — `eslint.config.js:163` turns that rule
  off for `**/*.test.{ts,tsx}`, so each is a suppression copied into a file that never needed
  it — plus 1 `no-non-null-assertion` and 2 `no-console`). Those are frozen. Of the 16
  outside test files, 5 were taken on 2026-10-09; the actionable remainder is **11
  directives in 2 files**, all `no-console`: `src/lib/perf-log.ts` (10) and
  `src/components/EditorTable.tsx:488`.
- **Why the remainder is deferred, and why that is not just budget**: there were always two
  different shapes behind the single word "unused", and only one of them is a cleanup.
  - *Shape two — a live rule that stopped firing.* `react-hooks/exhaustive-deps` (78 live
    warnings), `react-hooks/set-state-in-effect` (295) and `no-constant-condition` are all
    configured and reporting elsewhere in the repo, so a directive for them that suppresses
    nothing is a comment that lies about the file AND a hole in the rule's coverage.
    Deleting it restores policing. **This shape is done** — 2026-10-09 took all five.
  - *Shape one — a rule that is not configured at all.* `no-console` is **not** in
    `eslint.config.js` (single root config, re-confirmed 2026-10-09: `grep -rn no-console`
    over `eslint.config.*` / `.eslintrc*` is empty) and is not in
    `js.configs.recommended`, so every one of the repo's 13 `no-console` directives is dead
    text and `console.*` in shipped code is **unpoliced**. Deleting the comments is not the
    fix and actively costs something: `src/lib/perf-log.ts` is the repo's console-logging
    module, so the day `no-console` is enabled all 10 of its directives come straight back.
    Churn with negative expected value.
- **The real fix for the `no-console` half**: enable `no-console` (warn, with
  `src/lib/perf-log.ts` and the worker packages' deliberate logging exempted), which is a
  CI-behaviour change and so out of this routine's scope by construction. **Do not delete the
  11 `no-console` directives in a code-health run**; they are the markers for that ticket's
  diff, and whoever enables the rule wants them exactly where they are. (These 11 are at least
  Compiler-safe: `no-console` is not a `react-hooks` rule, so they do not gate compilation.)
- **The 2 rejected `react-hooks` directives** are a *product* decision, not a cleanup: the
  suppression both lies about the linter and silently opts the component out of compilation,
  so deleting it and verifying the component behaves when memoized are one job.
- **Proof needed** (if a future run does take them anyway, after the rule lands): comment-only
  deletions, so `pnpm lint`'s *error* list byte-identical and the warning count down by
  exactly the number removed, plus `pnpm build`/`pnpm test` green-to-green.

### Container-setup delta 2026-10-05: the Chromium shim needs TWO inner layouts

Addendum to the 2026-09-25 recipe and the 2026-10-02 revision bump. Playwright's pinned
revision is **1243** (`@playwright/test` 1.63.0) and the image still ships 1194, but the two
browser flavours renamed their inner directory **differently**, so one symlink is not enough.
The 2026-10-02 entry only recorded the headless-shell path, and following it alone fails at
`[s1] Playwright browser executable is missing: /opt/pw-browsers/chromium-1243/chrome-linux64/chrome`
— which reads like a missing install and is not one. Both are needed:

```
/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell
  -> /opt/pw-browsers/chromium_headless_shell-1194/chrome-linux/headless_shell
/opt/pw-browsers/chromium-1243/chrome-linux64
  -> /opt/pw-browsers/chromium-1194/chrome-linux          # chrome-linux64, NOT chrome-linux
```

plus `INSTALLATION_COMPLETE` and `DEPENDENCIES_VALIDATED` marker files in each `-1243`
directory. Symlink the **directory** for the full-Chromium case, not the `chrome` binary
inside it — it needs its sibling `.pak`/resource files.

Also reconfirmed, and worth stating as a hard sequencing rule rather than a hint: **after any
shard run, kill the stray `wrangler dev` supervisors before the next one.** The first A/B
attempt this run died at `[e2e-up] fatal: Error: [sync] timed out waiting for :9788` with
`exit 143`, which looks exactly like a sync-worker regression. It was a leftover
`aquilla-sync-worker-local-e2e` wrangler from the previous shard holding its state directory.
`pkill -f workerd` alone is not enough — the `wrangler dev` parent respawns `workerd`
immediately, so kill the `node .../wrangler dev` processes (by PID if the pattern kill misses
them) and confirm with `ps -eo pid,comm | grep -E "workerd|wrangler"` returning nothing before
re-running. The retry then booted and ran normally.

## The `revision:` conditional spread, repeated across three import paths

- **Found**: 2026-12-16 run, while collapsing the two copies of it that live inside
  `src/lib/import/timeline-text.ts` (that run shipped the same-file `revisionFields()`
  helper — see git history).
- **Friction**: the "virtual source cells are on → the artifact's own stamped units, else
  a synthetic revision" conditional spread into `bulkUploadSource` is written out five more
  times outside the file this run touched: `src/lib/import.ts:1406` (macula-tsv),
  `src/lib/import.ts:1538` (tn-tsv), `src/lib/import.ts:2873` (USFM book plan) and
  `src/lib/tools/live-data-files.ts:242` (extension-created files). Reading any one of
  them means re-deriving the same three-way decision.
- **Why deferred**: they are *not* the same spread. The guards differ
  (`!existingFileId && …` in the book-plan copy, `… && cells.length > 0` in the extension
  copy), two of them have no synthetic fallback at all, and `revisionUnitsFromCells(cells)`
  is called **without** `{ preserveCellIds: true }` in the tn-tsv copy. A shared helper
  would need an options surface wide enough to express all five, which is the shallow-module
  smell this routine is supposed to avoid — and it would cross three files in two
  subsystems, past the one-theme/one-seam budget.
- **Proof needed**: a per-call-site table of (guard, stamp, fileType, preserveCellIds,
  synthetic-fallback) showing the helper reproduces each exactly, plus green
  `src/lib/import/*.contract.test.js`, `src/lib/tools/*` and the macula/tn-tsv import suites.
  Worth considering only if a sixth copy appears, or if `buildSyntheticRevision` grows to
  cover the artifact branch too (it already re-checks both kill switches internally, so the
  outer guard is half-redundant at every call site).

## AQU-2995 parallels store — three zero-reference exports, all in-flight

- **Found**: 2026-12-25 sweep. Deliberately **not** deleted.
- **Files**: `src/lib/parallels/parallels-store.ts` (`getParallels`, `useParallelsLoading`),
  `sync-worker/src/events/parallels-route.ts` (`clearParallelIndexesForTest`).
- **Friction**: each is zero-reference tree-wide — `getParallels` is the imperative read nobody
  took (`useCellParallels` inlines `entries.get(cellId) ?? NONE` instead), `useParallelsLoading`
  a loading hook no surface shows, `clearParallelIndexesForTest` a test seam no test calls.
- **Why deferred**: **in-flight.** The store was *created* 2026-12-18 (`5e18d560`, "parallel
  passages in the editor") and reworked 2026-12-21 (`badf8ddf`), with `ParallelsSidebar.tsx` and
  `useParallelsFeature.tsx` still growing around it. Shape (c) by the clearest possible
  evidence — the feature is landing now.
- **Proof needed**: re-date all three once AQU-2995 has been quiet for a few weeks, then the
  usual per-symbol story. `clearParallelIndexesForTest` additionally needs
  `cd sync-worker && npm test` on both sides, which this run did not owe (it touched no worker).

## `MEASURE_PCM_BUDGET_BYTES` — a one-line alias, still inside an open line of work

- **Found**: 2026-12-25. Not deleted.
- **File**: `src/lib/audio/even-out.ts:492` — `export const MEASURE_PCM_BUDGET_BYTES =
  DECODE_BUDGET_BYTES`, zero readers. `DECODE_BUDGET_BYTES` itself is live and tested
  (`decode-budget.test.ts`) and is already imported by this file for other uses, so deleting the
  alias orphans nothing.
- **Why deferred**: added **2026-11-19** with AQU-2664 (`ffd3de5de`), touched again 2026-12-03
  by AQU-2835, and last carried by `sam/playback-pr` (merged 2026-12-21). Still inside an open
  line of Sam's work. *(Date corrected 2027-01-01 on the complete clone: the 2026-12-25 entry
  credited the later AQU-2835 touch as the introduction, two weeks late. The conclusion —
  defer — is unchanged.)*
- **Also worth a look when someone takes it**: its doc comment says "lower on phones and iPads",
  but it aliases the **desktop** constant, not the device-aware `decodeBudgetBytes()`. Either
  the comment or the alias is wrong, which is a hint it was never used.
- **Proof needed**: re-date; `pnpm build` is otherwise sufficient (it is a one-line const).

## `LAME_VERSION` — adopt-vs-delete, and possibly a licence marker

- **Found**: 2026-12-25. Not deleted — a human's call, like `teamSettingsPath`.
- **File**: `src/lib/export/audio-format/mp3-lame.ts:234` — `export const LAME_VERSION = "3.100"`,
  zero readers since at least 2026-11-19.
- **Friction**: `mp3-file.ts:57` carries the same version **privately** as
  `const ENCODER_NAME = "LAME3.100"` and writes it into every exported file's Info frame, and
  `src/lib/export/audio-format/THIRD-PARTY-NOTICES` names release 3.100 for LGPL compliance. So
  the version is stated three times and the one *exported, named* declaration is the unused one.
- **Why not deleted**: deleting the named declaration of a vendored encoder's version next to a
  licence notice is not obviously an improvement, and the tidier fix — building `ENCODER_NAME`
  from it — touches **byte-exact MP3 output**, which `docs/decisions` treats as a contract.
- **Proof needed**: if adopted, the `mp3-file.test.ts` assertions on bytes 141-150
  (`"LAME3.100"`) plus a byte-compare of an exported MP3 before/after. If deleted, nothing but
  `pnpm build` — but get a human to confirm it is not the compliance anchor first.

## Live by value, dead by name — two Inworld constants, and the rule they establish

- **Found**: 2026-12-25. Not deleted, and the *reason* is the reusable part.
- **`INWORLD_LANGUAGE_OTHER = "__other__"`** (`src/lib/audio/inworld-languages.ts:54`) — the
  sentinel is in active use, but as a **literal**: `NewVoiceModal.tsx:736,746,757` each spell
  `"__other__"` by hand. Deleting the constant would leave three hardcoded copies and no named
  declaration. The honest fix is to adopt it in those three places — not a code-health edit
  (it is a behaviour-neutral refactor across a component, but it is taste-driven, not a named
  smell).
- **`INWORLD_TTS_MODEL_STANDARD = "inworld-tts-2-flash"`**
  (`src/lib/audio/inworld-voice-settings.ts:12`) — the same string is declared live at
  `tts-providers.ts:69` as `INWORLD_TTS_MODEL`, `db/shared/audio-price-card.ts:12` keys a price
  on it, and its own sibling `INWORLD_TTS_MODEL_HIGHEST` is live in
  `sync-worker/src/inworld-tts.ts`. Shape (b), paired API with a live other half, and the file
  header documents both halves.
- **The rule**: see the methodology section at the top of this file. **Grep a constant's value,
  not just its name, before calling it dead.**

## Two `categorizeAiError` arms are unreachable after AQU-3025 — for a human

- **Found**: 2026-12-25, as a direct consequence of that run's deletions. **Stated, not acted
  on**: `src/lib/audio/ai-error.ts` decides what a user is shown for a failure, and this routine
  may not change what is matched, thrown or logged.
- **Friction**: `:296` `m.includes("inworld tts couldn't generate")` and `:327`
  `m.includes("voice conversion couldn't")` exist to recognise the text of
  `HOSTED_TTS_FAILED_BODY` / `VOICE_CONVERT_FAILED_BODY`. AQU-3025 (`a5e829dbb`) repointed those
  bodies at the i18n catalog, and the 2026-12-25 run deleted the now-orphaned constants, so
  **nothing throws either string**: a tree-wide grep for "couldn't generate this line" and
  "couldn't re-voice this line" finds only the catalog values. The sibling arms
  (`"inworld tts failed"`, `"voice conversion failed"`) are the ones that fire, matching the
  templated `` `Inworld TTS failed (${status}): ${detail}` `` that the module actually throws.
- **The question for a human**: delete the two dead arms, or make
  `errorFromHostedTts`/`errorFromVoiceConvert` throw the friendlier bodies again? The second
  reads better for users and would make the arms live; the first is cheaper. Either is a
  product decision about error text.
- **Proof needed**: whichever way, `ai-error.test.ts` pins the mapping, so the change belongs
  with a test edit — i.e. outside this routine by construction.
