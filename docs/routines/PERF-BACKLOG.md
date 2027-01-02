# Performance backlog — what the AQU-2654 pass measured and did not fix

The nightly routine (`.claude/commands/perf-nightly.md`, Step 4) picks its target from the
benchmark report first. When the report has no regression and no number over the "instant"
line, it takes the next item here. Each item was measured or traced on 2026-11-19; **re-measure
before you fix it**, name the mechanism, and delete the item in the PR that fixes it.

Rules for this file: an item names a file, a mechanism in one sentence, and the number that
shows it. Add an item when a run finds something it will not fix that night. Do not add wishes.

## Editor — commits per action

Measured after the pass: one cell commit is 8 workspace renders (target 3); one activation is
13–14 React commits (target 6).

1. **One shared outbox snapshot.** About 12 hooks subscribe to outbox changes and each re-reads
   IndexedDB per notification (`peekOutboxBatch(2000)` in `src/hooks/useActiveCellStore.ts`; the
   `OutboxProvider`, `usePendingOutboxRecords`, `useForbiddenOutboxRecords`,
   `useRefusedFileEvents`, `useRefusedComments`). The workspace subscribes to the whole outbox
   context, which is 3–4 of its renders per commit. One store, one read per notification,
   selectors for consumers. 26 test files mock the outbox per hook — do it in steps.
   *Step 1 done (2026-11-19):* the provider publishes counts and both record lists from one read
   in one update (`src/hooks/useOutboxSnapshot.ts`), and the workspace's stats overlay takes its
   records from that snapshot instead of reading again. At 1× CPU a commit went from 9 workspace
   renders to 8. *Step 2 done (2026-11-19):* the eight hooks that re-read on a notification
   (`useActiveCellStore`, `useOutboxSnapshot`, `usePendingOutboxRecords`,
   `useForbiddenOutboxRecords`, `useRefusedFileEvents`, `useRefusedComments`, `useCells`,
   `useProjectCells` up to 2,000 rows) share one in-flight scan (`peekOutboxShared` in
   `src/lib/sync/outbox.ts`), so they resume in one task and React renders them together:
   7 → 5 workspace renders per commit at 1× (after item 4 landed); at 4× the count varies
   from run to run (7, 7, 6, 5 → 6, 5, 6, 5). *Left:* each hook still keeps its own
   subscription and its own state; the workspace still subscribes to the whole outbox context.
   The two `store#` version bumps that remain on this path are item 2.
2. **The validation stats of the client's own commit render the workspace in a task of their
   own.** `applyValidationCellStats` runs once `onOwnEcho`'s outbox lookup resolves
   (`src/lib/sync/flush-applied.ts`), after the socket echo has already rendered: one
   workspace render of about 104 components per commit (`[…,104,"ProjectWorkspace"]` in
   `plain.commit`'s `commitLog`, 2026-12-26). *Tried 2026-12-27, not kept:* settling the
   validation in the echo's own task, from the pending records the workspace already holds
   (no IndexedDB lookup), does not remove the render. The validation is its own socket
   message, after the commit's, and its echo changes nothing else, so the stats update
   (workspace state, `useCellsAuditStats`) renders the workspace whichever task it runs in:
   `commit.workspaceRenders` 5 → 5, `componentRenders` 1,411 → 1,411, and one commit of 21
   merged at 4× (none at 1×). What would remove it: the commit's frame and its validation's
   landing in one task, or the stats living in the cell store instead of workspace state.
   *Done (2026-12-26):* the render this item used to lead with. The audit overlay is still
   computed in the workspace's render (`useCellsAuditStatsWithOverlay`) and handed to the
   store by `setRuntime` in a layout effect, but the store now applies the same map ahead of
   that render, from the outbox scan it already reads for the pending overlay
   (`auditStatsForOutbox`), so the layout effect finds nothing to announce:
   `commit.workspaceRenders` 6 → 5. *Left of the larger design:* the store and the overlay
   are still two readers of one notification (item 1's remaining step); the hand-off only
   makes them agree in the same task.
3. ~~**Commit and self-validation are two outbox transactions.**~~ *Done (2026-11-20, AQU-2655):*
   the editor queues both through `emitTargetCellCommitAndValidate` — one IndexedDB transaction,
   one journal entry (a crash can no longer keep the edit and lose its validation), one
   notification. No render saving: the hold already gave one notification, and `plain.commit`
   stayed at 7 workspace renders at 1× CPU and 6 at 4× (two runs each, before and after).
   *Left:* `holdOutboxNotifications` in `src/lib/sync/outbox.ts` has no caller
   now. Delete it and its two tests after `claude/perf-active-cell-outbox` merges — that branch
   edits the lines around it, and deleting it first would conflict.
4. ~~**`useDebouncedValue(cellSummaries)`** renders the workspace once more 600 ms after every
   commit for the forecast and glosser corpus. Move the consumer out of the workspace render.~~
   *Done (2026-11-19):* the corpus is a `useDebouncedSource` — read on demand, with a signal
   that an open Back-translation tab follows. The other `useDebouncedValue` callers are small
   components and were left alone.
5. **Activation is 8 React commits (target 6).** *(2026-12-12: it had drifted to 10; the two
   extra were the comboboxes' value syncs in item 41, now fixed. 8 again.)* The table's part no longer reproduces: since
   `EditorTable` compiles (item 8), clicking from one cell into another renders the table 3
   times — the old editor deactivates on `focusout`, the rail pin moves on `focusin`, the new
   editor activates on `click` — and the chapter label does not change (traced 2026-11-20).
   Those three are separate browser events, so React cannot batch them; joining them means
   keeping the old cell active until the new one claims it, which changes what a mousedown
   that never becomes a click leaves behind. *Traced 2026-12-16:* 8 → 6. Two commits came
   from `TranslatedEditor`'s `setEditable` effect: TipTap emits an update by default, so
   mounting the editor ran `onUpdate` with no edit and the row re-rendered (82 components)
   150 ms later to receive its own text as `liveTargetText` (fixed: `setEditable(…, false)`).
   *Left:* one workspace render of about 96 components on every activation —
   `handleClaimCell` (`src/components/ProjectWorkspace.tsx`) sets `focusedCellId` and
   `focusedCellCanonicalRef` when the editor focuses. Their readers are workspace-level hooks
   (`useFocusLock`, `useFastIsoHealth`, the chat and agent context), so moving them into a
   store read by selectors means moving those hooks too — design that with item 8.
7. **The socket echo of the client's own `cell.audio.*` write asks for a whole-file audio read**
   (the own-echo branch in `src/components/ProjectWorkspace.tsx`): one `audio-attachments` GET
   per transcribe save. It is not a pure duplicate today: `saveTranscript`
   (`src/lib/transcript-cleanup/save.ts`) only injects an optimistic overlay and relies on that
   read to reconcile it, while other writers notify themselves. Dropping it needs every audio
   writer (about 14 call sites) to land or reconcile its own write first. *(2026-11-20: the two
   cell GETs per write are fixed — row-less frames are refetched once per event,
   `src/lib/sync/refetch-once-per-event.ts`.)*

## Editor — tree per commit

Measured after the pass: a workspace render is about 110–270 components (was about 1,000); a row
render is about 98.

   *Profiled 2027-01-01* (CPU profile of the `commit` phase, `plain`, 4×): of about 450 ms
   React spends on one cell commit, 170 ms is inside the `ProjectWorkspace` function itself
   (its hooks and memos, children not included), about 30 ms for each of its five renders.
   The chrome a workspace render redraws (104 components at least: the dock's tab rail and
   nav rows, header, banners, status bar, side rail, four closed dialogs) is the smaller
   part. Removing a workspace render saves the body and the tree; narrowing the tree
   saves only the tree, so the count to watch is `workspaceRenders`, not the components
   under it. Largest single costs inside the body, each a memo that a cell commit
   re-runs: the repetition counts (`buildRepetitionCounts`, 12 ms
   over the five renders), the parallel pairs (`useParallelsFeature`, 11 ms),
   `listChapterLabels` (7 ms), `overlayFrom` (6 ms).

8. **`ProjectWorkspace` is not compiled by the React Compiler** (eight `exhaustive-deps`
   suppressions and about 27 unsupported constructs). Nothing in it is memoized unless by hand.
   *`EditorTable`, `EditorRow` and `TranslatedEditor` compile since 2026-11-20 (AQU-2655)* —
   keep them compiling: a bailout is silent, so after touching one, check that the function
   starts with `compiler_runtime.c(` in an unminified build (`.perf/interaction-dist`). What
   bailed them out, so it does not come back: a ref read or written in render (use a layout
   effect, state, or a reader hook), `??=`, an `eslint-disable` of a hooks rule, a function
   that re-schedules itself, a `?.`/`??`/ternary inside `try` (see `attemptAsync`), and a
   `useCallback`/`useMemo` whose deps miss a value its body reads. Vitest runs with the
   compiler off; `E2E_REACT_COMPILER=1 pnpm vitest run …` runs it on.
   *2026-12-22:* both had stopped compiling again: `EditorRow` in late November, for an
   `eslint-disable` of `exhaustive-deps`, and `EditorTable` by 2026-12-07, for three props
   missing from `renderListItem`'s deps. Fixed, and now guarded: the benchmark fails when its
   build shows one of the three skipped (`scripts/perf/lib/compiled-components.ts`), and
   `structure-ratchet.test.ts` rejects a suppressed hooks rule in these files. *Left:* the
   compiler needs about a minute of CPU for `EditorTable.tsx` alone (one 4,000-line
   `EditorRow`), which every build pays. Splitting `EditorRow` is what would shorten it.
9. **`AppShell` re-renders with every workspace render**: all eight slot props (`logoAccessory`,
   `leftDock`, `header`, `aboveCard`, `beforeMain`, `main`, `asideEdge`, `statusBar`) are
   elements built in the workspace's render. *Traced 2026-11-20* (`surfaces-probe --why
   AppShell`): all eight change identity on every workspace render (39 of 40 renders on a file
   open), and so do `LeftDock`'s four panels and `WorkspaceHeader`'s `onImport`. AppShell's own
   share is small — it is compiled, so its chrome (version tag, help, history) is cached; what
   re-renders is AppShell, its `ErrorBoundary` and the resizable panels. The cause is item 8:
   the workspace is not compiled, so nothing it builds is cached. Fix item 8, not AppShell.
   *Done (2027-01-02):* `onDockSnap` was a closure built in the workspace's render, and
   AppShell's hide-sidebar button is built from it, so the button's tooltip tree (7
   components) and the logo badge redrew on every workspace render; it is a
   `useStableCallback` now.
10. **Per-row overlay roots.** The action rail is about 46 components (three or four buttons, each
    under a full tooltip tree, plus the overflow popover), the source context menu about 18.
    One instance per table, or mount on hover. `AppTooltip` documents that remounting its trigger
    flashes popovers, and a delegated tooltip changes the accessibility wiring — decide the
    design first.
12. **List wrappers:** a new `renderListItem` re-runs every mounted row's LegendList
    container, which renders five wrappers (`Container`, `PositionView`, `CellStoreRow`,
    `PlayingCueRow`, `RowWithUiState`) before `MemoizedRow`'s compare stops it, in a commit of
    its own (LegendList copies `extraData` into its store in a layout effect).
    *Done (2026-12-27) for the store version:* the whole-file store version is no longer in
    `extraData`, and the two values that made `renderListItem` new on every version are out
    of its deps (the health ribbon reader, which rows now follow through
    `HealthRibbonContext`; `milestoneNavigationItems`, which the item body never read). What
    the item body reads from other rows (`getFootnoteOffsets`, the file's footnote style, the
    previous row's `fileId`, `timestampNeighbours`) re-renders the one row whose answer
    changed (`src/components/editor-cross-row-key.ts::crossRowKey`). A wake-up of the table
    alone is now 32 components in one commit, where it was 32 + 50 + 1 in three:
    `commit.reactCommits` 21 → 17. *Done (2026-12-28) for the two maps a cell commit
    rebuilds:* `infractions` (a workspace prop) and `paragraphGroupInfoByCellId` are out of
    `renderListItem`'s deps. The table hands each to a store after the render that made it,
    and a row reads its own entry (`src/components/editor-row-slices.ts`, `RowWithUiState`):
    the two `[…,108,"Container2"]` commits of `plain.commit` (146 in `glossary`) are now
    `[…,59,"RowWithUiState"]` (97), the committed row alone, and the
    `ContainerLayoutCoordinatorComponent` commit that followed each is gone:
    `commit.reactCommits` 18 → 15. *Left:* the other per-cell maps in that dependency list
    (`examples`, `errors`, `previews`, `completing`, the fast-iso maps, `repetitionCounts`,
    `staleCellIds`, `cellLockHolders`, `cellOpenCommentCount`, the audio and
    back-translation maps) still make `renderListItem` new when one entry changes. None of
    them changes in the benchmark's scenarios; drafting, a comment and a lock by another
    user are where they would show. The same move applies, and what remains of the
    committed row's two renders is item 45.
13. **Left dock, file-options menu, header, resizable panels, side rail** re-render with every
    workspace render (inline callbacks; menu items rebuilt from `actionCtx`). *Traced
    2026-11-20*: `FileChapterToolbar` gets new `historyControl`, `layoutSwitch`,
    `onCheckToggle`, `menuItems` and `viewSettingsMenu` each render; `ResizablePanelGroup` new
    `children` and `onLayoutChanged`. Same cause as item 9: hand-memoizing each of these would
    duplicate, with long hand-kept dependency lists, what compiling the workspace (item 8) does.
    *Done (2027-01-02), where one stable value was enough:* the smallest workspace render was
    78 components and is 49. Traced per component (which props changed identity, from the
    fiber): the dock's tab rail and its icons (9) redrew for a tab list filtered from the
    panel elements, a new array each time (`presentDockTabs` in `src/lib/dock-tab.ts` hands
    back one array per combination); the four project nav rows redrew with their section,
    which renders for its new `children` (`NavRow` is memoized); the setup chip's tooltip
    tree (8) was inline in the workspace (`src/components/SetupChecklistChip.tsx`, memoized,
    two stable handlers); the hide button is item 9. *Left, with what each is handed new on
    every workspace render:* `WorkspaceHeader` (`onImport`; 5 components), `ScriptureSideRail`
    (`tabs`, `onSelect`; 5), `RemoveReferenceDialog` while closed (`onCancel`, `onConfirm`; 6,
    and it is an `AlertDialog` root that "closed is unmounted" says should not be there),
    `WorkspaceStatusBar` (`left`) with `PeerPresence` (`onJumpToPeer`), `SelectionBar`
    (`onVoiceTogether`), `ProjectAssignedToMe` (`onJumpToAssignment`), `BatchBooksDialog`
    (`onConfirm`), `EvenOutWindow` (`run`, `clear`), `ReferencesMenuProvider` (`onOpen`).
    The three banners, `BatchAudioDialog`, `TimingModeChangedDialog` and `SuggestionBanner`
    are handed nothing new and render because the workspace's JSX is rebuilt: only a `memo`
    or item 8 stops those.

## Editor — glossary

Measured after the pass (664 terms, 12 occurring): open 6.9 s blocked against 5.5 s plain.

## File open and tab return

Measured after the pass: open 39 requests (33 distinct routes), tab return 11.

17. **`audio-attachments` ×3 on open** — a default-lane read before the lane resolves (AQU-2160),
    and instances that mount after first paint. The hook deliberately has no answer cache. A mount
    now joins the read already in flight (AQU-2655); what is left needs `ProjectWorkspace.tsx`:
    the `''`-lane read comes from `useActiveLane` starting at `''` before the lane rows arrive (the
    callers at PW `audioValidation…` and `EditorTable` read it; they need a "lane resolved" gate),
    and on the Text lens neither the PW:2375 instance nor EditorTable's needs the map before
    first paint.
18. **`sync-token` ×3 on open** for three scopes (the open file, `'any'`, the project's first
    file). The claims differ only in `fileId`; check every project-level route before sharing.
    Checked (AQU-2655, read-only): the mint's role, scopes and lane grants do not depend on
    `fileId`, and the sync-worker has no `'any'` wildcard — `verifyTokenForProject` ignores
    `fileId`, `verifyTokenForFile`/`verifyTokenForDoc` require an exact match. So the
    first-file mint is only ever used for project-level reads (`/files` via
    `useOriginalSourceFlags` and `refreshAllFilesProgress`, `useProjectPlan`), and minting
    `'any'` there instead joins the existing `'any'` mint and *narrows* what those requests
    carry. That change is in `ProjectWorkspace.tsx` (`progressSnapshotTokenFileId`, and the
    fetcher passed to `useOriginalSourceFlags`). Do not go further and send the open file's
    token to project-level routes to reach ×1: that puts file-scoped authority on requests
    that do not need it — a person's call, not the routine's.
19. **33 distinct reads to open one file.** Which of them the first screen needs is a product
    question; everything else belongs after first paint.
    *Traced 2027-01-01* (which state or context changed in each workspace render of
    `openSerial`, from the fiber's hooks; the setter's call stack, from a patched
    `dispatchSetState` / `forceStoreRerender` in the unminified build): an open rendered the
    workspace 42 times, 6,117 of its 8,607 component renders. Eight of those showed nothing
    new, an empty answer stored over an empty value, and are gone (34 renders, 5,249
    components). Of the 34 left, about 25 are one response each, setting that read's own
    state: the project, its settings, the org's settings, members, scopes, lane staffing,
    milestones, stale-source, source-audio access, audio attachments, concepts, attachments,
    comment counts, comments twice, audit stats, parallels, the cells pages. Several only flip
    a loading flag beside data that did not change (`style-rules`: two empty arrays and
    `isLoading`; `milestones`; `attachments`). Each is 78 to 140 components and one run of the
    workspace's body. What would remove them is not a compare: it is those reads living
    outside the workspace's state (a store per read, read by the component that shows it), or
    responses that land together being applied together.
    *Traced 2027-01-02* (every setter call on the workspace's fiber, with its stack, between
    one commit and the next): the renders whose only change the workspace does not show.
    `style-rules` (`useStyleRules`: two new empty arrays and `loading`, which the workspace
    never reads), `termbase/subscriptions` (`useSubscribedConcepts`: `isLoading` alone,
    never read), `milestones` (`useFileMilestones`: a new empty array, `isLoading`, the
    settled key). Three more flip a flag the workspace only passes to a drawer that is
    closed: `concepts` (`conceptsLoading`), `attachments` (`isLoading`, with a new record and
    two new empty arrays, 254 components), `comments` twice (`isLoadingRest` on, then off).
    And one commit of 131 components before any of them answers: `useCellsAuditStats` and
    `useFileAttachments` each set their loading flag when the first rows have painted. That
    is nine workspace renders of 34. The first three need the hook not to keep a flag for a
    caller that does not read it; the rest need the flag to live where it is shown.
20. **`useCellValidators`, `useCellHistory`** still flip `isLoading` on a focus revalidation, but
    nothing mounts either hook (only their own tests import them), so no screen pays for it.
    Delete them, or fix them when a caller comes back. (`useTimelineTextCells`: fixed, AQU-2655.)

47. **The team workload is read on every open and never used.**
    `const [_projectWorkload, setProjectWorkload]` in `src/components/ProjectWorkspace.tsx`
    is set from `getProjectAssignments` (`GET /api/v2/projects/:id/assignments/all`) for
    anyone who may assign work, "so the data is warm when the manager opens the assign
    modal", and nothing reads it (`getProjectAssignments` has no other caller). One request
    per open, and a
    workspace render whenever the answer is not empty (an empty one keeps the held array
    since 2027-01-01). Deleting the state and the effect removes the request, lowers
    `open.requests` by one for a lead and the `useState` ceiling by one. Left for a run of its
    own because it is a request change, not a render change. Check first where the assign
    modal gets its workload from, in case the state was meant to be passed to it.
48. **A state update that changes nothing can still commit.** Where a setter is called with
    an updater that returns the value already held (`keepIfBothEmpty`, `sameComments`), React
    bails out without rendering only when the fiber has no other work queued; otherwise it
    runs the component once to find that out and commits nothing. `openSerial` shows nine
    commits of 0 components (seven before 2027-01-01; the two new ones follow
    `assignments/all` and `backtranslations`). They do not count as renders, but a bail-out of
    the workspace still runs its 26,000-line body. Not calling the setter needs the held
    value outside React (a ref that is correct between renders, or the state in a store).
    Not measured: how often the body runs in those nine.

## Other surfaces

From `scripts/perf/surfaces-probe.ts` (4× throttle, 2 files / 400 cells unless noted).

23. **Timeline lens and voice studio open** (re-measured 2026-11-20 after the slot buttons
    share one tooltip root per lane): lens 18 commits, 4,268 renders; voice studio 27 commits,
    8,558 renders. What is left is the same pattern as item 10, on the timeline: an overlay root
    per chip and per track — a `ContextMenu` per take and per track row
    (`TargetAudioLane.tsx`, `TimelineEditor.tsx`'s track rows), `AppTooltip`s on each take's
    toolbar, a `DropdownMenu` root per narrow line's slot menu (`TimelineSlotButton` `menu`,
    49 on open), and 77 `Popover` roots not yet attributed (not in `src/components/timeline/`).
    The lanes are inline elements of the 6k-line `TimelineEditor` with inline callbacks, so every
    editor render re-renders every lane. The CPU profile of the lens open is led by
    `getBoundingClientRect` (88 ms self time at 4×, caller not traced) and
    `scrollIntoViewIfNeeded` (19 ms) — forced layout, not rendering.
24. **Rules surface on 20 files:** the quality section is still about 50 commits and 46 requests
    (19 `sync-token`, 22 cell reads) — a commit per slice of `useProjectInfractions` as the counts
    fill in (`src/components/ProjectSettings/RulesSection.tsx`). Each built-in row's text part
    still re-renders on each one (new `rule` objects and `leading` chips from `RulesSurface`);
    its Select and Switch no longer do (AQU-2655).
26. **`src/components/ui/data-table.tsx`:** a ContextMenu root per mounted row (the ⋯ menu is one
    shared root since AQU-2655; Base UI's context menu has no detached triggers).
27. **Export dialog open:** 27 commits (not re-measured in the drawer pass). The comment and
    edit-history drawers were measured on 2026-11-20 (21 and 23 commits, 823 and 902 renders):
    the drawers themselves render 1–4 times; the rest is the row hover and the "More actions"
    popover with its tooltips that the probe opens them from — item 10. `HistoryDrawer`'s three
    own renders are `useCellEditHistory`'s loading flips (item 20's family).
29. **`src/hooks/useOrgComments.ts`:** a sync-token and a comments read per project (48 requests
    for about 23 projects). Needs an org-level endpoint — escalate, do not fix client-side.
30. **Comments page** (`src/components/CommentsPage.tsx`), measured 2026-11-20 with 300 threads /
    600 comments added to a small fixture: open is 382 ms blocked at 4×, 10 commits, 12,300
    renders. Nearly all of it is mounting — each comment row mounts a `UserChip` avatar and a
    `DateTooltip` / `AppTooltip` root (about 20 components a row). The cards re-render once per
    comments page that arrives (three here), but their compiled rows hand back cached children,
    so letting `CommentsPage` itself compile (its `getToken` memo stops the compiler) moved
    nothing and was not kept. Left: a design call — window the list (find-in-page, as for the
    glossary) or mount the date tooltip on hover (item 10's question). Also `useCommentCellPlaces`
    reads one file's cells twice as the comment pages land.
31. **Glossary page:** 664 row mounts on open (664 terms: 15 commits, about 10,600 renders).
    Every row is drawn on purpose — find-in-page is how a glossary is searched
    (`src/hooks/useProgressiveCount.ts`) — so windowing the list is a product decision, not a perf
    fix. `GlossaryEditor` compiles since 2026-11-20, which stopped the first 80 rows rendering a
    second time when the rest arrive (`GlossaryRow` 744 → 664 renders).
32. **Members matrix:** not virtualized (`src/components/MembersMatrixView.tsx`). Its per-cell
    popover roots are one shared root each since AQU-2655.

## Transcribe view

34. A save still renders the workspace about 5 times (about 1,600 components) — items 1–4 above.

## The harness itself

38. **A first translation of an empty cell is not measured, and may cost more than it should.**
    The scenario edits the same cells every run. On a newly seeded fixture they are
    untranslated, and `plain.commit` measured 28 row renders, 10 workspace renders and one or
    two extra reads (`cell-confidence`, `branching-search`; one run also saw a whole-file
    `GET …/files/:id/cells`); on a fixture that has been run against, the same tree measures
    10–11, 7–8 and none. The harness now runs one unmeasured settling pass after it seeds
    (2026-11-20), so the budgets describe an edit and a new machine no longer sees a false
    breach. What is left: whether 28 row renders for a first translation is the price of the
    cell changing state or a defect — not traced. Trace it, then give it its own phase.

40. **`plain.commit.requests` counts a one-time corpus load.** One of the commit phase's two
    requests is `GET …/files/<the other file>/cells?limit=500&lane=…`: the forecast corpus
    loading every other file the first time the editor asks for a suggestion
    (`loadOtherFiles` in `src/hooks/useForecastCorpus.ts`, by design). The typing phase ends before
    the load starts, so the load lands in the commit window. A commit itself costs one request
    (the `POST /events`). Either load the corpus in a phase of its own, or exclude it from the
    commit's count, before the commit request budget is next lowered (traced 2026-11-21).
41. ~~**Container commits after a wake-up that changes `renderListItem`.**~~ *Done:* the
    commits that followed a wake-up of the table alone went on 2026-12-27 (the store version
    in `extraData`), the two that followed a new `infractions` or paragraph-group map on
    2026-12-28 (item 12), and the two `ComboboxTrigger`s that shared the commit
    (`MilestoneNavigator`, `LaneCombobox`) on 2026-12-12 (`useStableValue`). A cell commit
    in the benchmark no longer has a `Container2` commit; one coming back means a per-cell
    map in `renderListItem`'s deps changed (item 12, what is left).

42. **A tab return still renders the workspace once for a delta that changed nothing.** Since
    2026-12-13 a delta that re-delivers rows the store already holds bumps no cell, but
    `replaceRows` still emits to list and all subscribers, because the file progress snapshot's
    `revision` follows the new watermark and the workspace passes it to `setLocalFileProgress`
    (`src/components/ProjectWorkspace.tsx`). That is `ProjectWorkspace` 98 + `EditorTable` 43
    per tab return (the `Container2` 50 that followed went on 2026-12-27, item 12). Skipping the emit when only the revision moved needs a
    decision on whether the local progress record may lag the watermark. The audit-stats
    refetch on the same return also re-emits the cells this tab committed, because the server's
    `validatorDecidedTs` stamps differ from the locally derived ones by about 0.6 s
    (`auditStatsEqual` in `src/hooks/useActiveCellStore.ts`).

43. **A tab return sometimes renders 97 components from `AccountsProvider`.** One commit of the
    `plain` tab return was rooted at `AccountsProvider` (`src/hooks/useAccounts.ts`) and rendered
    97 components; in `glossary`, on the same code, the same commit rendered 1 (2026-12-15, two
    runs). Not traced. The provider's refresh sets seven pieces of state, among them
    `setAnalyticsRevision(value => value + 1)` on every refresh whether or not the session
    changed, so the first thing to check is whether its context value changes identity when the
    stored session is the same. Trace it before fixing: the two fixtures should not differ here.

44. **The link scanner is rebuilt in every cell, at the first space typed; and the first
    keystroke after a page load is slow for another reason.** *Corrected 2027-01-02*, from a
    timer around linkifyjs's `init` in the benchmark build and a CPU profile of single
    keystrokes (this item used to put the scanner's set-up on the first key of a page load).
    Two separate things:
    - **The scanner.** `@tiptap/starter-kit` brings in the Link extension
      (`StarterKit.configure` in `src/components/TranslatedEditor.tsx`), whose autolink
      tokenizes the word before each space with linkifyjs. The scanner is built the first
      time that runs: 16 to 22 ms at 4×, in eight of eight loads, 120 ms into the typing
      phase (the space after "A"), not on the first key. Link's `onDestroy` calls
      linkifyjs's `reset()`, and the table destroys a cell's editor when the cell is left,
      so the scanner is thrown away on every move to another cell and built again at the
      first space typed in the next one (one `reset` per click or Tab, one build per cell
      typed in). *Tried, not shipped:* a `StarterKit.extend({ addExtensions() { … } })` that
      replaces the Link extension's `onDestroy` with a no-op (no editor here registers a
      custom protocol, so a rebuilt scanner is the same scanner) removes the rebuild in
      every cell after the first. It moves no budgeted metric: the build sits inside a
      keystroke that stays under 50 ms, so `typing.longTaskTotalMs` and
      `inputToPaintP95Ms` read the same with and without it (four loads each side, both
      fixtures), and `editTab` would gain about 90 ms of 3,000. Worth doing with the next
      change to the editor's extensions; add a build at idle after the first editor mounts
      and the first space of a session is covered too.
    - **The first keystroke.** The one long task `typing` sometimes reports (56 ms in one of
      eight loads of `dev`; 0 in the others) starts 3 ms into the phase, on the first key,
      before the scanner is built. Profiled alone, the first keystroke in a cell is about
      98 ms of sampled CPU against 34 ms for the second and third (59 and 41 in another
      profile), with no function above 5 ms of self time: ProseMirror's input path, its plugins' `appendTransaction` and
      React's event dispatch each running for the first time. It is why
      `typing.longTaskTotalMs` reads 0 on some runs and 54 to 130 on others of one build,
      `inputToPaintP95Ms` 38 or 54, and why `glossary.typing.longTaskTotalMs` (max 100)
      read 109 and 106 on 2027-01-02, on `dev` and on the branch. Not traced further:
      whether a first keystroke in a second cell costs the same (code that is already
      warm) decides whether this is per page or per cell.

45. **The committed row renders twice more after a commit, and neither render is free to
    remove.** A cell commit redraws the committed row alone twice
    (`[…,59,"RowWithUiState"]` twice in `plain.commit`'s `commitLog`, 97 in `glossary`), once
    after the commit's workspace render and once after its validation's. *Traced 2026-12-29*
    (what each row slice store was handed for the cell): the first is a real change, the
    cell's rule spans move with the new text and its ribbon point goes `validated` →
    `automatic`. The second hands the row a new infractions array with the same content
    (`checkedEntry` in `src/hooks/useHealth.ts` rebuilds it when the status changes, and
    `mapsEqual` in the workspace compares entries by identity), but also a ribbon point
    that did change (`automatic` → `validated`), so the row draws either way. *Tried
    2026-12-29, not kept:* keeping the previous array when the recheck is equal by content
    (in `checkedEntry`, from the cache entry it replaces). The second commit stays and
    shrinks, 59 → 36 components (97 → 36 in `glossary`): `commit.componentRenders` 1,209 →
    1,187 and 1,400 → 1,338, `commit.reactCommits` and `rowRenders` unchanged, under the 10%
    bar. It is a correct change of about ten lines, worth folding into whatever next touches
    that cache, and not worth a run of its own. What would remove the commits: the ribbon
    point and the infractions reaching the row in the commit that already redraws it for
    its new text or status. Both are computed in the workspace's render and handed to the
    table's stores after it, one commit late, which is item 2's remaining design (derive
    them in the cell store), not a change to the row.

46. **A cell in flight is drawn as not validated, whatever its validators say, so a commit
    flips the file's validated count, the health map and the row's ribbon twice.**
    `applyContentOverlays` in `src/hooks/useActiveCellStore.ts` sets
    `cell.status = deriveStatus(value, false)` for as long as the cell has an optimistic edit or
    a pending outbox commit. The self-validation queued with the commit is in the audit overlay
    from the enqueue on, and the row's pill shows it (`TargetValidationControl` keeps
    `activeValidators: ["dev"]` throughout), but everything built from `status` does not until
    the outbox drains. *Traced 2026-12-31* (props that changed, per commit of `plain.commit`):
    the workspace render after the optimistic write hands `FileRow` and `StatusBar`
    `validated: 5 → 4` and `EditorTable` a `healthMap` of 4 entries for 5; the drain's render
    hands them back `4 → 5` and 5 for 4, and the row's ribbon point goes `validated` →
    `automatic` → `validated` (the ribbon half of item 45's two `RowWithUiState` commits). For about 0.5 s the footer reads
    "4 validated" beside a row whose pill says validated. *Experiment, not kept:* deriving the
    in-flight status from the validators the cell view already carries
    (`activeValidators.length >= requiredValidations`): `commit.componentRenders` `plain`
    1,209 → 1,040, `glossary` 1,400 → 1,191 (1,038 → 869 and 1,261 → 1,021 at 1×);
    `editTab.componentRendersPerEdit` 1,657 → 1,341 and 1,903 → 1,539; `commit.rowRenders`
    8 → 7, both. The drain's commit is 264 → 194 components, the write's 176 → 139, and the
    second `RowWithUiState` commit is an `EditorTable` wake-up of 32. `plain.commit.reactCommits`
    read 15 → 17 (two commits of 0 and 1 components; `glossary` 16 → 16), one run each side.
    Not shipped because it changes what is shown, which is a person's call: with the
    experiment's rule an edit that will NOT validate itself (self-validation off, an exact-match
    Insert) keeps the previous edit's validated look for the 130 ms between the optimistic write
    and the enqueue, where today it drops at once. The version with no such window has the
    editor say, with the optimistic edit, whether the commit validates itself
    (`shouldAutoValidateHumanEdit` is already computed synchronously in `handleEditorCommit`,
    `src/components/EditorTable.tsx`), and the pending overlay count a validation only when the
    audit entry's `lastEditEventId` is the pending commit's. Decide which, then it is one
    change in the store plus `onOptimisticEdit`'s payload.

## Needs a person, not the routine

- **Batch drafting dies with the tab.** It is now honest and resumable, but a closed laptop stops
  it. Durability needs a server-side job (architecture decision).
- **Batch-draft spend is attributed from the URL at request time**
  (`completion-service.ts::complete`), so chunks sent while the user is on another route are
  unattributed or attributed to another project (metering decision).
- **Server write path.** `POST /events` awaits an O(file) aggregate recompute and the realtime
  broadcast before it answers (`sync-worker/src/events/`). Invisible to the local benchmark;
  a holding risk area.
- **The cause of the 22- and 17-minute gaps in the AQU-2654 session** is not established. What
  would confirm it is listed on the issue.
