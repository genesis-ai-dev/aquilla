# The PR bot

What a bot does with a pull request, written so any agent (Claude Code with
agent-browser, Grokbot, Codex with Astra) can follow it. The stories in this
folder are its briefs; the replays are the checks it can run without
thinking.

The walking bot never decides. The comment is evidence, not a verdict. Never approve
the PR, never request changes as a GitHub review, never merge, never push.
Who may merge on that evidence is set by [QA-BOT-REGIMEN.md](QA-BOT-REGIMEN.md).

## Input

- The pull request number, its title and body, and its diff summary.
- The Linear ticket linked from the body, if any: acceptance criteria first.
- The branch's full-stack preview URL. Cloudflare builds one per branch
  (`docs/runbooks/cloudflare-workers-builds.md`, "Pull-request previews");
  the build log prints it as `app=`. It serves the web app with that
  branch's auth and sync workers on development storage. The alias is
  per branch, never per commit: `ci-<branch slug>-<hash>` serves the
  branch's latest successful build. Read `<preview>/version.json` and
  compare its `sha` to the PR HEAD. That file is the readiness check;
  the Cloudflare comment on the PR lags it by minutes. A URL such as
  `ci-dev-<commit>` does not exist, so a 404 there proves nothing.
- A QA account on development storage. Never a production account. The
  standing fixtures, by name, are in `README.md` under "Fixtures on
  development storage"; use one that is in the Projects list before
  building anything. When the one you need is not there, build a throwaway
  from the files under "Files to import" in the same place; do not go
  looking for it.

## Hard stops

Do not walk the app. Leave one comment with status **BLOCKED** and stop.

- The PR has merge conflicts with `dev`. The team's review standard gives
  conflicts back to the author unfixed. Do not "QA around" them.
- There is no preview URL, or the preview does not load, or
  `version.json` shows an older sha than HEAD after the build for HEAD
  has finished. Decide from `version.json`, not from the Cloudflare
  comment. Exception: docs-only diffs (`e2e/journeys/*.md`, README,
  comments) have no UI claim; skip the walk, do not BLOCKED-loop on a
  failed SPA preview.
- Sign-in on the preview fails.

**A server fault the PR's own migration explains is BLOCKED, not FAIL.**
Every branch preview runs the branch's auth and sync workers against the
one development database, and nobody applies a branch's migration there,
so a PR that adds a file under `db/postgres/migrations/` (or sits on a
branch that does) answers 500 on every route that reads the new table or
column until the migration reaches dev, which happens when the merge
deploys. When the diff adds a migration and the items that failed died on a
server fault on a route the diff touches, post **BLOCKED** with the line
`Blocked by: pending migration <file>` and stop; the PR gets a dev
re-walk after merge (see **Re-walk on dev after merge**). Observation and
hypothesis stay in separate sentences: the 500 is measured, the cause is
read off the diff. A 500 on a PR with no migration in its diff or its base
is still FAIL (PR 628).

**Not a hard stop:** the branch is behind `dev` but mergeable, with a
preview of *this* HEAD. Walk it. Note how far behind in the comment.
Skipping every stale PR means the bot walks almost nothing in a large
queue, and the preview is still that branch's code.

**Do not pick up** unless a human names the number:

- Deploy PRs (`Deploy YYYY-MM-DD`, base `main`). Those are grouping
  records, not a feature claim.
- Chore PRs with no user-visible surface, including any Dependabot PR left
  open from before it was turned off (`docs/DEPENDENCY-RULES.md`).

**One comment per HEAD.** If you already commented on this SHA, stop.
If HEAD moved, one new comment for the new SHA. Do not stack BLOCKED
notes on the same docs PR. The one second comment on a HEAD is the dev
re-walk below, and its heading says so.

**Re-read the PR right before posting.** A walk takes long enough for
the PR to merge or move. If it is merged or closed, or HEAD is no
longer the sha you walked, do not post; PR 513 got its walk 34 minutes
after Matthew merged it. The one comment written after a merge on purpose
is the dev re-walk below.

## Status

A walk is a walk. A person walks a claim once and tries again only
when something smells off; the bot does the same. Repetition belongs
in two narrower places: a miss, and the replays.

- **Walk each checklist item once.** If it shows its effect, that item
  is done: 1/1.
- **On a miss, walk that item twice more** in fresh sessions before
  deciding. The bot does not yet know whether it found a bug or tripped
  over its own harness, and that is the moment to look again.
- **Run the replays three times** (`streak.sh <slug> 3`). They are
  scripts; their job is to be deterministic, and a replay that passes
  2/3 is telling you the script is loose. Only n/n counts as a passing
  replay.

- **PASS** when every walked item showed its effect on its first walk,
  every replay passed n/n, and every unwalked item is named with why.
  A 2-org account does not satisfy a >100-org AC; that item is not
  walked, not passed (PR 509). PASS is a nod, not an approval: a
  person still looks.
- **FAIL** when an item missed its effect on all three walks. A 500 on
  the grant path is FAIL even when the instructions page looks right
  (PR 628). PASS is illegal when any item failed.
- **FLAKY** when an item missed once and then showed on a retry (1/3,
  2/3), or a replay passed on some runs and not others. That is a
  harness suspect first and an app bug second. Say which item and
  which run missed; do not call it a bug until a cold walk misses too.
- **BLOCKED** only for a hard stop above, the pending-migration case
  included. That one BLOCKED is not a checker bug: the preview has no way
  to prove the claim, and the dev re-walk is where it gets proved.
- **NOT CHECKED** as the whole-comment status when the diff has no UI claim
  at all — a scripts/CLI-only PR, or a backend-only change with no named
  screen effect (PR 797 is the real example: `scripts/release-plan*` and
  `scripts/release-plan-walk*`, no user-visible surface). This is different
  from the per-item **NOT CHECKED** below (a role you lacked on an
  otherwise-walkable PR): here every claim-walk row is NOT CHECKED with a
  one-line reason, there is no preview walk to do, and it is not a BLOCKED
  hard stop — do not invent a preview URL or wait for one. The release
  planner (`scripts/release-plan-walk.mjs`) reads this verdict and treats it
  the same as a docs-only diff: no hold, no human gate on this account
  alone. A PR whose claims all need the real desktop app is not this case:
  it has a screen, one no browser walk can open. Its status is
  `**NOT CHECKED (needs the desktop app)**`, which does hold ("A
  desktop-only claim…" below).
- A step the PR body itself leaves unticked ("secret not configured
  yet") is not walked, with that reason; it is not FAIL. FAIL is for
  an effect the PR claims and the preview does not show (PR 630).
- One server fault is one item. If two checklist items die on the same
  HTTP 500, say so once (PR 628: the consent page's error was the same
  500 as the grant).

## Steps

1. **Read the PR like a reviewer.** The test is not a sentence you invent.
   Copy, in order, every user-visible item from:
   - the Linear acceptance criteria
   - the PR body's **QA checklist** (the "verify locally" / "as any role"
     steps)
   - any manual UI line in **Test Checklist**
   Then write one sentence for the *effect*: what a user should see on
   which screen after the change. The control they click is not the
   effect. On AQU-1246 / PR 626 the control was **Try Autopilot**; the
   effect was "the Autopilot panel is absent on Overview until an
   owner/lead opts in, then present for every member without a refresh."
   A bot that only flipped the switch and said it worked missed the bug
   Matthew caught on the first run: the panel stayed hidden on the
   project page until a reload.

2. **Pick the stories the diff touches.** Grep `JOURNEYS.md` and this
   folder by the components, hooks, and routes in the diff. Those stories
   are the regression set. A PR that touches nothing a story covers still
   gets step 3.

3. **Walk the claim on the preview.** Drive the real UI (Grokbot computer
   use, Astra, or agent-browser). For each checklist item, do the clicks a
   person would do, then judge the *effect* on the screen the PR named.
   Screenshot each item. Follow **Effect, not control** below. Judge
   against the copied checklist, not against "the page still loads." An
   item that needs a comment, or any other action on one cell, starts at
   **Reaching a cell's own actions** below.

4. **Run the regression replays** against the same preview
   (`AQUILLA_BASE=<preview> sh e2e/journeys/streak.sh <slug> 3` per story),
   then cold-walk any story whose replay failed, so a harness miss is not
   reported as a bug. If the runtime has no agent-browser, cold-walk the
   matching stories in the computer instead, and say that in the comment.
   The claim walk in step 3 is not repeated unless an item missed;
   then that item alone gets two more fresh sessions (see **Status**).

5. **Comment on the PR.** One issue comment, never a GitHub review
   approval. Use the template below. Do not fix the app. Do not push.

## Re-walk on dev after merge

Previews cannot prove a migration. The schema a branch adds reaches the
development database only when the merge deploys dev (`dev-deploy.yml`:
`pnpm neon:apply:dev`, then `deploy:aquilla:dev`; by hand until the
repository variable `AUTO_DEV_DEPLOY` is `on`). So a PR whose preview
walk was **BLOCKED** by its own pending migration gets one more walk, on
`dev.aquilla.app`, after it merges. Nothing else is walked twice: a FAIL
whose effect did not show, a FLAKY, and a BLOCKED for a missing preview or
a failed sign-in are handled as before. This is not a second chance for a
FAIL.

**Who qualifies.** All of these at once:

- The PR is merged to `dev` and not in the latest calver tag. The
  **Release cut** run summary lists it under *Held* as `walk fail`.
- Its newest walk at the head sha is **BLOCKED** with a `Blocked by:
  pending migration <file>` line (**Hard stops**). No marker line, no
  re-walk: that line is the queue, not a judgement made later.
- `dev.aquilla.app` carries the merge. Read
  `https://dev.aquilla.app/version.json` and check that the PR's merge
  commit is an ancestor of its `sha`
  (`GET /repos/genesis-ai-dev/aquilla/compare/<merge sha>...<dev sha>`
  answers `ahead` or `identical`). The deploy script refuses to run while
  a migration is pending, so a dev at or after the merge has the schema.
  While `AUTO_DEV_DEPLOY` is off, dev moves only when a person deploys:
  wait, and say in the comment how long the PR waited. Never walk a dev
  that is older than the merge.

**What to walk.** The same checklist items and the same stories the
preview walk would have had (Steps 1 to 4), as `qa-bot` in QA Bot
Workspace, with `AQUILLA_BASE=https://dev.aquilla.app` for the replays.
Dev is the merged state of the branch, not the branch: note dev's `sha`
and the compare's `ahead_by`. An **Outside this PR** finding on dev is
more likely to belong to a later merge; when the compare shows one that
touches the screen, name it.

**When not to start.** The development database is restored from
production at 4:07 a.m. Eastern (`dev-neon-refresh.yml`) and the dev
migrations are re-applied after it. Do not start a re-walk in the hour
before; if the restore lands during one, start over on fresh fixtures and
say so.

**Comment.** Same PR, same head sha, one parenthetical, posted after the
merge on purpose (the one exception to **Re-read the PR right before
posting**):

```
## Bot walk — PR <n> @ <sha> (dev re-walk)

**PASS** · dev re-walk after merge · walk 4/4 · replays 9/9 · https://dev.aquilla.app @ <dev sha>, <ahead_by> merges after the PR · as <role>

Earlier walk: BLOCKED at <preview url> by pending migration <file>; dev carried the merge from <UTC time>.
Walked: <checklist items, one line, in the PR's words>.
Not walked: <items and why, one line; or "none">.
```

The planner reads the newest walk that names the head sha, so this comment
replaces the BLOCKED one. A FAIL here is a FAIL: the migration is applied
and the effect did not show; use the FAIL template with `dev re-walk after
merge` on its status line.

**What it changes for the release.** A migration is a holding area with no
gate, so the migration PR itself waits for `release:approved` whatever the
re-walk says; the comment is the evidence the person labels on. A PR
stacked on that migration PR, with no migration of its own, becomes ready
on a PASS and picks once the migration PR is in the same slice (the
planner reports `pick conflict` until then).

## Effect, not control

A flipped switch, a toast, or a missing error is not a pass.

After any setting, flag, or toggle:

1. Stay on the page. Did anything else change, or only the control?
2. Navigate, **without a full reload**, to every surface the PR says
   should change (Overview, editor, another member's session, …).
3. Reload those surfaces.
4. Report the three moments separately: immediate, after navigation, after
   reload.

If the PR names roles, check the named roles or write **NOT CHECKED**
with the role you lacked. "I was already an owner" does not cover
"contributor cannot save." How to hold a role nobody gave you is under
**Walking a role claim** below.

**The site-wide admin console is walkable now (AQU-1353), so a claim about
`/admin` is not a role you lack.** Platform admin is an allowlist of account
emails, not a rung on the org ladder, so `qa-bot` is redirected to `/orgs/all`
there no matter what org role it holds — which is why `/admin` claims used to
come back NOT CHECKED. Sign in as the `qa-admin` fixture instead
(`AQUILLA_QA_ADMIN_USER` / `AQUILLA_QA_ADMIN_PASSWORD`, or `login_admin` in a
replay) and pass the step-up gate, which on a preview prints its own code.
`e2e/journeys/admin-console-platform.md` is the story. NOT CHECKED on an
`/admin` claim is now a statement that the fixture is missing or broken on that
target — say which, so it gets fixed rather than re-explained next PR.

**An AI control is walkable on a preview too (AQU-1436), so "no AI key here"
is not a reason to skip one.** Hosted drafting works on every preview: the
stack refuses to deploy an auth preview without the platform
`OPENROUTER_API_KEY` (AQU-1500). What a fresh browser profile lacks is the
one-time **Set up AI** answer, which is device-local and cannot be seeded on
the project, so the per-cell sparkle starts out tooltipped **"Set up AI to
enable"** on *every* project. Answer the chooser before walking the claim —
click the sparkle, leave **Aquilla AI** selected, click **Continue**
(`README.md` § "Fixtures on development storage"). A sparkle still not ready
after that, or a draft that returns "OpenRouter API key required", is the
profile or the preview's secret and not the diff: that item is per-item
**NOT CHECKED**, naming which of the two was missing — never **FAIL**. FAIL on
an AI control means the chooser was answered, a draft landed somewhere in the
same walk, and the control still missed its claim.

If the PR says a surface is *absent* (not disabled), assert absence: the
heading, button, or test-id is not in the snapshot. A greyed-out control
is a fail against an absence claim.

**A disabled control explains itself on a click, never on a hover
(AQU-2260).** When the PR says a disabled button's note reads something,
hovering proves nothing. `AppTooltip` around a disabled control shows no
tooltip, and the note's text is not in the page until the note is open, so
a search of the DOM comes back empty too. Click the control where it sits,
or focus it and press Enter or Space. The button itself takes no pointer
events, so the click lands on the span around it
(`[data-slot="tooltip-disabled-trigger"]`); a driver that refuses to click
a disabled element clicks that span instead. The note opens in an element
with role `dialog` (`[data-slot="disabled-reason-note"]`), and a second
click or a click outside shuts it. Quote the note from there. A hover only
names an enabled icon-only button. PR 2151 got a **FAIL** for `Coming next`
after a 4-second hover and a DOM search on all three walks; the walk at the
head before it had clicked and read the note. The **FAIL** is a note still
missing after the click, on all three walks.

**A desktop-only claim is walked under the emulated desktop shell, never
judged from the plain web page.** Some screens exist only in the desktop
app: the **This computer** workspace, the Paratext bridge, and any control
the diff puts behind `isTauriRuntime()`. In an ordinary browser those
screens say they need the desktop app (`/this-computer` draws only *The
Paratext bridge needs the desktop app…*), so the effect cannot show there
for anyone. That is the wrong surface, not a miss. PR 2283 got a **FAIL**
0/3 for a *Synced project folders* section on `/this-computer` that the
web page was never going to draw.

Walk such an item in a second browser context that loads
`e2e/desktop-shell/desktop-shell.js` from `dev` as an init script, before
any page script (Playwright: `context.addInitScript({ path })`; the hosted
walker has it at `/work/context/desktop-shell.js`). The preview's own build
then takes its desktop branches. Sign in there as usual. Use that context
for the desktop-only screens and controls alone: everything a browser user
also has is walked in the normal context, and a miss seen only under the
shell on a shared screen is walked again without it before it counts.

The shell answers the app's read commands with "nothing there" and refuses
every command with an effect outside the page.
`window.__AQUILLA_DESKTOP_SHELL__.refused()` lists what it refused. So an
item ends one of three ways:

- The effect shows. The item passes; its note says `desktop shell
  (emulated)`.
- The effect is missing on all three walks and `refused()` is empty.
  **FAIL**: the web code did not draw what the PR claims for desktop.
- The screen needed the real shell: `refused()` names a `native` or
  `unknown` command (a command the PR itself adds is `unknown`), the page
  shows a `desktop-shell:` error, a native dialog would have opened (the
  folder picker answers "cancelled"), or the claim is about what the shell
  does rather than what the page draws (watching a folder, writing a file,
  the keychain, an update, a restart, anything remembered after a
  relaunch; the emulated shell forgets on reload). The item's result is
  **NEEDS DESKTOP**, naming the command. Never **FAIL**, never **PASS**,
  and not **NOT CHECKED** either, which the planner reads as "nothing to
  see". The native smoke suite (`e2e/tauri/`, run by `tauri-build` on a PR
  that touches `src-tauri/**`) covers the shell's wiring, not the claim:
  quote its result for the head when there is one.

**An item left for the desktop app waits for a person.** One **NEEDS
DESKTOP** item is enough, and the status line says so:

- `**PASS (needs the desktop app)**` when every item you could walk
  passed.
- `**NOT CHECKED (needs the desktop app)**` when every item is NEEDS
  DESKTOP.
- A **FAIL**, **FLAKY** or **BLOCKED** on an item you walked stays what it
  is. The desktop items wait for the next walk.

The planner reads both qualified lines as `desktop` and keeps the PR off
the release line (under the `fail-only` and `strict` walk policies). No
later bot walk clears that, and neither does `release:approved`. A person
with standing in the repository opens the PR's head in the desktop app
(the installers `tauri-build` links on the PR, or `pnpm tauri:dev` on the
branch), checks each NEEDS DESKTOP item, and posts:

```
## QA walk — #<n> @ <full head sha>

**PASS** · desktop app checked by a person

<per NEEDS DESKTOP item: what you did and what you saw>
```

That plain PASS has the last word for the head it names. A new push is a
new head: the bot walks it, and the person checks again. If the desktop
app does not do what the PR claims, say so on the PR instead; the hold
stays.

To stage a screen, set `window.__AQUILLA_DESKTOP_SHELL_SEED__` in an init
script added before the shell: `online` (false for the offline state),
`paratext` (`roots`, `projects`, `registeredUser`, `paratextRunning` of the
folder scan) and `dialogOpen` (the path a native picker returns). A staged
answer proves what the screen draws for that answer and nothing more, so
the note says what was staged.

Persistence claims get a reload. Appearance claims get navigation without
reload *and* a reload. The 626 miss was an appearance claim treated as a
click claim.

## Reaching a cell's own actions

**Add comment is inside the row's own `⋯`, and it is not in the page until
that `⋯` is open.** So is every other icon in that popup, **Add footnote**
and **Edit history** among them. A search of the page for one comes back
empty on a row that has it. PR 2410 got a **BLOCKED** 0/5 this way: the
walker had built its project and imported five verses, then opened three
other things and reported that no control starts a comment.

The editor has three look-alike buttons, and only the last one is it:

| Accessible name | Where | What it opens |
| --- | --- | --- |
| `More actions`, nothing after it | page header | actions on the whole project, such as **Validate books…** |
| `Cell actions` | source side of a row | the source text: copy, edit, milestone, hide |
| `More actions · Translation for <cell>` | target side of a row | the row's own actions, **Add comment** among them |

The last one is `[data-slot="cell-action-rail-overflow"]`, one per row.
**Open cell details**, beside it, opens a panel under the row and does not
bring these actions out.

To put a comment on a cell:

1. Wait for a row, `[data-cell-id]`, before you count or click anything. The
   header and sidebar draw first: on PR 2410 a count taken three seconds
   after load read 0 on a file with five rows. Right after an import, give
   it one more second: the first row is replaced as the import lands, and
   that closes a popup you opened on it.
2. Click the row's `⋯`, then **Add comment** in the popup. On a cell that
   already has an open comment the same button is named `1 open comment`.
3. The panel is `[data-testid="comments-drawer"]`. Its text box is named
   `New thread`; `Leave a comment…` is only the placeholder. **Post** is an
   icon button, disabled until there is text.
4. The comment shows in the panel, and the row gains a badge that stays
   without a hover. Both appear before the comment has reached the server.
5. Wait for `Synced` in the header before you load another page. The
   project's list, `/project/<projectId>/comments`, reads the server once as
   it opens. Open it while the header still says `Queued 2` and it lacks
   those two comments, and goes on lacking them after the header turns to
   `Synced`. A second walk of PR 2410 saw one comment of three this way, and
   ran out of time on it. If the list is short, press its **Refresh** button
   before you judge it.

In Playwright, for the first three rows:

```js
const rows = page.locator('[data-cell-id]')
await rows.first().waitFor()
for (let i = 0; i < 3; i++) {
  await rows.nth(i).locator('[data-slot="cell-action-rail-overflow"]').click()
  await page.getByRole('button', { name: 'Add comment', exact: true }).click()
  const drawer = page.getByTestId('comments-drawer')
  await drawer.getByRole('textbox', { name: 'New thread' }).fill(`walk comment ${i + 1}`)
  await drawer.getByRole('button', { name: 'Post', exact: true }).click()
  await drawer.getByText(`walk comment ${i + 1}`, { exact: true }).waitFor()
}
await page.getByText('Synced', { exact: true }).first().waitFor()
```

**List buttons by accessible name, never by their text.** The row's buttons
are icons, so `innerText` is empty for all of them and a list built from it
leaves them out without a word.

"No such control" is a claim about the app, so it needs the same evidence as
any other. Before you write it, name the buttons you opened. If the row's `⋯`
is not one of them, the item is not walked yet. With a checkout, the tested
path is `openRowAction` in `e2e/helpers/page-objects/Workspace.ts`; where
this section and that function disagree, follow the function.

## Walking a role claim

"A Viewer can…", "a Project Lead cannot…": a claim that names roles is
walked as those roles. PR 2382 named five roles and four file types. Its
preview walk came back **BLOCKED** with 0 of 5 items walked, a second bot
walk on dev ran out of time with no verdict, and a person then walked every
row by hand on dev on 2026-12-14. This section is that hand walk written
down. Nothing in it needs a fixture somebody else seeded.

**Two accounts, each in its own browser context.** `qa-bot` owns the
workspace: it builds the project and gives the roles. `qa-bot-2`
(`AQUILLA_QA_BOT_2_PASSWORD`) holds the role, and every row is judged on
its screen. Sign-in is one per context, so the two never share one.
`qa-bot-2`'s organization membership opens no project by itself (an
organization role below Maintainer never does: `ORG_WIDE_ACCESS_FLOOR`,
`db/shared/project-roles.ts`), so before it is added the project reads
`Either this project does not exist, or you do not have access.` That is
where the walk starts, not a finding.

**Never a platform admin.** `qa-admin`, or a person's own admin account,
cannot stand in for a role. On `dev.aquilla.app` nobody is asked for the
admin code (`adminElevationRequired`,
`auth-worker/src/middleware/platform-admin.ts`), so an admin opens every
project as Owner whatever role it was given: on 2026-12-14 an admin account
whose own role on a project was Project Lead downloaded an original that
needs Maintainer. On a preview the same account is Owner once the code is
entered, and before that it reads a project it was never added to under the
banner `You're viewing this project as a platform admin. Changes need the
admin code.`, which is not the Viewer role. A row seen as an admin is not
walked.

**Build the project; do not look for one.** As `qa-bot`, in the
organization sign-in lands in, create `qa-walk-<pr>-<what>` with two target
languages (the create dialog's **Language lanes** field takes more than
one). Two, because a role on one language is how to show what it cannot
open in the other. Import one file for each file type the claim names, and
no more:

| Type | File on `dev` | Where its preview is |
| --- | --- | --- |
| Word | `parity/corpus/files/docx/docx-001.docx` | right rail, **Preview** |
| PowerPoint | `parity/corpus/files/pptx/pptx-004.pptx` | right rail, **Preview** |
| InDesign | `packages/idml-roundtrip/fixtures/valid/feature-rich.idml` | right rail, **Preview** |
| Bible book | `e2e/fixtures/sample.usfm` | **Document** layout, **Export preview** |

All four imported and drew a preview on dev on 2026-12-14.
`biblica-profile.idml`, beside the InDesign file, imports too, but its
preview is empty for every role: never use it for a preview claim. How a
runner with no checkout gets the files, and what the import dialog asks on
the way, is in `README.md` under "Files to import".

**Addresses, and where a preview lives.** The project page is
`/projects/<projectId>` (plural). The editor is
`/project/<projectId>/editor` (singular), and one file in it is
`/project/<projectId>/editor/file/<fileId>`. No other address opens a file:
the dev walk of PR 2382 tried `/projects/<id>/file/<fileId>` and
`/project/<id>/editor/<fileId>`, and both draw `Page not found`. Do not
guess the id either: once a file is open as `qa-bot` (an imported file
opens by itself), the address bar holds this form. Copy it, with its
`?lane=<id>` when the row is about one language; the same address opens the
file for `qa-bot-2`.

A Word, PowerPoint or InDesign file puts a **Preview** tab on the right
rail (`[data-testid="document-preview-edge-tab"]`; no other file type has
one), and the document draws in a frame titled `Preview of this document
with your translation`. A Bible book has no such tab: switch **Editor
layout** from **Table** to **Document**, press **Export preview**, and pick
**Reading** or **USFM** under **Preview format**.

**Giving the role.** As `qa-bot`, open People & access
(`/orgs/<orgId>/access`). The project has a row, and each of its languages
has a row under it; a row carries an icon button named `Add people to
<place>`. In its popover, type `qa-bot-2` under **Person** and pick the
account, pick the role under **Role**, and confirm with **Add as <role>**.
The toast reads `<name> is now <role> at <place>`.

- **Add people to <language>** offers Viewer, Reviewer and Contributor, on
  that language only. The other language stays shut to the walker, which is
  the row for a "cannot read outside their own language" claim.
- **Add people to <project>** offers Viewer, Commenter, Reviewer,
  Contributor and Project Lead, on every language. Commenter and Project
  Lead exist only here.

Maintainer and Owner are given on the organization or a team, never on a
project or a language (`SCOPE_ROLES`, `src/lib/access/grant-rules.ts`).
Nobody has walked that route, and it would change `qa-bot-2`'s standing
membership: a row that needs a Maintainer who is not the Owner is **NOT
CHECKED**, naming Maintainer.

**To change the role, remove it and add it again.** Open the place's people
list (the avatar stack on its row, `<N> people added to <place>. Show who
has access`), press `Remove <name>'s access here`, wait for `Checking what
changes…` to clear, and press **Remove access**; the toast reads `<name> no
longer has that access`. Then add at the new role. Do not use `Change
<name>'s role`, and do not add a language on top of a project role: on
2026-12-14 both left the list reading one role (`Viewer · French`) while
the walker still acted as the old one (Reviewer). One grant in force at a
time.

**Prove the role before a row counts.** Reload the walker's page after
every change, then read the role off the walker's own screen, never off the
owner's list:

- Viewer: the editor banner `Viewing as viewer — read only`.
- Commenter: `Viewing as commenter — you can comment`.
- Reviewer: `Viewing as reviewer — you can validate and comment`, or
  `Viewing as reviewer. You can comment, but this project does not let you
  validate text.` where the project's own rule shuts reviewers out.
- Contributor and Project Lead have no banner. Click a control the role
  cannot use and read its note (**A disabled control explains itself on a
  click**, above): the note names the role, as in `Project Leads cannot
  perform this action — you need at least Maintainer access.` On 2026-12-14
  that control was ⋯ (File options) → **Download original**, in an
  organization whose export permission is the default.

A banner or a note that names another role than the one just given is a
setup miss. Remove and add again; it is not a row, and not a finding until
it survives that.

**Budget: two roles, chosen before the first click.** Roles times file
types is what the run cannot afford: five roles on four file types is
twenty previews and five role changes. When the named roles do not fit the
run, walk two:

- the lowest role the claim names, and
- the highest role below the gate (for a Maintainer gate, Project Lead).

A role gate is one comparison on one ladder (Viewer, Commenter, Reviewer,
Contributor, Project Lead, Maintainer, Owner), so those two are where a
"can" or a "cannot" breaks first. When they are the same role, the second
is the role at the gate. Every other named role keeps its own row: **NOT
CHECKED**, with the role that was missing (`Reviewer not held: run
budget`). The same goes for a file type: one you did not open at a role is
named as not walked at that role, never folded into the role's row. Build
only what the rows you will walk need.

**What the comment says.** The rows you walked set the status, as under
**Status**. `as <role>` on the status line lists the roles the walker held,
in the order walked; `qa-bot` alone there says the claim was seen as Owner.
The roles left out go on the `Not walked:` line by name. When every item
needed a role and none could be held, treat it as the sign-in hard stop:
**BLOCKED**, one line with what stopped it (`AQUILLA_QA_BOT_2_PASSWORD`
unset, the refusal quoted from `qa-bot-2`'s sign-in, or the toast quoted
from the add). Never the whole-comment **NOT CHECKED**, which tells the
planner the diff had no screen.

**Leave the list as you found it.** Archive the throwaway when the walk
ends, pass or not: project page → **More actions** → **Archive**, tick the
consent box, **Archive** (`replays/projects-archive.sh`). The nightly
restore removes it either way; until then every unarchived `qa-walk-…`
project is one more row the next walk has to read past.

## Say only what you measured

The 2026-09-11 re-walk of 22 bot comments found every walked table row
true and every error in the prose around the tables. These rules come
from those errors.

- **Numbers come from an API or a snapshot, never from memory.**
  "Commits behind" is `behind_by` from
  `GET /repos/genesis-ai-dev/aquilla/compare/<dev sha>...<head sha>`;
  the bot wrote "26 commits behind" on two PRs where GitHub said 41,
  and the author repeated the wrong number. Row counts come from the
  snapshot you took.
- **Times are UTC and say so.** The Cloudflare API reports UTC; "17:48
  PT" on PR 630 was UTC mislabelled.
- **UI strings are copied from the snapshot, byte for byte.** No added
  punctuation: the button read `Copied`, the comment said "Copied.".
  Call an element by what the snapshot says it is (a paragraph is not
  a heading). A reference label is quoted as rendered; if the panel
  shows `GEN 2 1`, do not write `GEN 2:1`.
- **Menu paths list every level.** "⋯ → Split into milestones" was
  wrong; the switch lives at ⋯ (File options) → Editor settings →
  Split into milestones. Take the path from the snapshots you walked.
- **Default-state claims need a fresh fixture.** "OFF by default" is
  only evidence on a project nobody has touched. Create one; do not
  reuse a shared QA project. If a setting is on by default, say "on by
  default", not "after enabling".
- **Observation and hypothesis go in different sentences.** "HTTP 500
  on device_authorization" is observed. "Consistent with migration
  0090 not applied" is a guess; label it as one.
- **Request shapes come from captured requests, not from the diff.**
  PR 509's comment told the reviewer to confirm `GET /orgs?q&limit=40`
  and `POST /orgs/portfolio {q, limit}`; the page sends neither shape.
- **A workaround is reported only if it reproduced twice.** The
  "Cloudflare 1010 blocks non-browser user agents" note on PR 627 did
  not reproduce; it went into the record anyway.
- **Seed ids in stories exist on the local stack only.** The
  `bestalu-bible` project id in `projects-route-health.md` is not on
  development storage; do not try it on a preview.
- **Evidence is a quote or a measurement, not a filename.** A
  screenshot nobody can open is not evidence. On a FAIL, quote the
  string or the value you saw; on a PASS, nothing.
- **Say what you did to reach a surface.** The recording modal needs
  the cell expanded and a microphone permission; a walk that skips that
  cannot be repeated by a person.
- **Tokens minted on one preview work on every preview** (shared
  credential store). Mint once, say which preview minted it.

## False greens to refuse

Do not write PASS or anything that reads as "good" when the only evidence
is any of:

- The control moved.
- The page did not error.
- The author ticked **Dev check**.
- Unit tests in the PR body are green.
- "Technically not broken."

Those are notes, not a walk.

## Comment template

The release planner reads the heading by machine
(`scripts/release-plan-walk.mjs`). Write it exactly as
`## Bot walk — PR <n> @ <sha>`, with `<sha>` the PR's full 40-character head
sha, no backticks, nothing before or after. A re-walk uses the same heading;
say why on the status line (`**PASS** · re-walk, Manager fixture · …`). A
heading the planner cannot read counts as no walk, and that PR holds the
release. A dev re-walk writes `## Bot walk — PR <n> @ <sha> (dev re-walk)`:
the same PR head sha, and that parenthetical is the only thing allowed
after it; the planner takes the newest walk naming the head sha, so it
replaces the BLOCKED comment before it.

The planner also reads a comment that opens with the marker
`<!-- aquilla-qa-walk <sha> -->`, with or without a
`## QA walk — #<n> @ <sha>` heading on the next line, and the status line
after that. Either way the status line is the first line under the heading
or marker; a status anywhere else is not read.

A status with a qualifier, `**PASS (test level only)**` or
`**PASS** (test level only)`, is not a PASS to the planner. It reads as
`partial` and the PR holds: the change had a screen and nobody saw it. If
there was no preview to walk, that is **BLOCKED**; if the diff has no
screen, that is **NOT CHECKED**.

One qualifier is a status of its own: `(needs the desktop app)`, inside
the bold, on **PASS** or on **NOT CHECKED**. It reads as `desktop` and the
PR waits for a person ("An item left for the desktop app waits for a
person", above). Write it exactly so; any other qualifier on NOT CHECKED
is not read at all.

Short. A reviewer reads the first line and knows whether to look. Status
is exactly one of **PASS**, **FAIL**, **FLAKY**, **BLOCKED**,
**NOT CHECKED**, with the desktop qualifier when it applies. Never
"approved" or "LGTM": the bot may say the change looks good; it may not
say it is accepted.

The counts are items, not repetitions: "walk 4/4" means four checklist
items, each seen once; "replays 9/9" means three stories at three runs
each. On a PASS, the whole comment is the nod:

```
## Bot walk — PR <n> @ <sha>

**PASS** · walk 4/4 · replays 9/9 · <preview url> · as <role>

Walked: <checklist items, one line, in the PR's words>.
Not walked: <items and why, one line; or "none">.
```

On a FAIL or FLAKY, add only what a person needs to reproduce and
decide:

```
## Bot walk — PR <n> @ <sha>

**FAIL** · walk 3/4, one item 0/3 · <preview url> · as <role>

<Checklist item, verbatim>: expected <effect> on <screen>; saw
`<quoted string or measured value>` on all three walks.

Check: <one sentence, the screen and the step>.
```

```
**FLAKY** · one item 2/3 · …

<Checklist item>: missed on the first walk at <step>, showed on both
retries. Harness suspect; a person should cold-walk it once before
anyone calls it a bug.
```

```
**FLAKY** · replays 8/9 · …

<story slug>: run 2 failed at <step>; the claim walk passed 4/4.
Replay suspect; see streaks.tsv before treating it as a bug.
```

On a BLOCKED, one line: the hard stop and what unblocks it.

On a NOT CHECKED, say what the diff is and why there is no screen to walk —
still one line per checklist item, not a narrative:

```
## Bot walk — PR <n> @ <sha>

**NOT CHECKED** · SPA skip (scripts-only) · claim walks: none · replays: none · as <role>

<what the diff touches, one line>. No user-visible SPA / named screen effect.

### Claim walks
| # | Item (PR words) | Result | Notes |
| --- | --- | --- | --- |
| 1 | <checklist item, verbatim> | NOT CHECKED | <why: CLI/vitest only, author-ticked, etc.> |
```

Do not leave a scripts/CLI-only PR with no comment at all — the release
planner holds any PR whose walk is still `unknown`, so silence blocks it
exactly like an unproven failure. A NOT CHECKED comment is what tells the
planner there was never a screen to check.

What stays out: a "Tried" narrative, a "Worked" table on a pass,
screenshot filenames, timings, notes on how the runner was configured,
and anything the bot saw that it did not measure. The 22 comments of
2026-09-10 averaged 2,700 characters; the tables were right and nobody
read past them.

**Outside this PR.** If the walk trips over a bug the PR did not touch,
reproduce it twice, then add one line under the heading **Outside this
PR:** with the screen and the quoted string. One line, no ticket
unless a person asks. Do not mention anything seen once.

## What the comment is for

The reviewer should skip "did the switch flip" and spend their time on
"is this the right change." When something ships that a bot should have
caught, the fix is a sharper claim in this file or a new story, not a
longer human checklist. Ryder's bar from the 2026-09-10 call: we start
relying on the bots only once Matthew looks and they keep being right.
Until then the comment is a first pass.

## Fleet, once the preview is routine

- One bot per story on every PR, in parallel, each with its own session.
- One bot with no story: explore the PR's surface and report what looks
  wrong (agent-browser's `dogfood` skill is the shape of that job).
- One orchestrated group of ten users editing one file on a throttled
  connection, for PRs that touch sync. Ten bots that can talk to each
  other can stage the race the throttled smoke spec assumes.
- All of it against the preview, never against a laptop. The local stack
  is for writing and calibrating stories.
