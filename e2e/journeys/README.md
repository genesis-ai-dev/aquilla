# Agent journeys

Plain-English user journeys that an AI agent walks through the running app
with [agent-browser](https://github.com/vercel-labs/agent-browser). The agent
reads a story, drives the browser, judges the end state, and reports.

They exist for one job: QA on every pull request, done by bots against the
PR's own full-stack preview, with a comment a reviewer can act on. That
flow is written out in `PR-BOT.md`. The stories are the bots' briefs. The
replays are the parts of a story a bot no longer has to think about. The
comment reports the *effect* on the named screen, not that a control
moved: the first Grokbot walk of PR 626 flipped **Try Autopilot** and
called it good; the Autopilot panel on Overview stayed hidden until a
reload. A comment that says the walk passed without that check is a
failed bot run, not a review.

Calibration record, 2026-09-11: the 22 Grokbot comments from 2026-09-10
were re-walked on the same previews with a fresh account. Every walked
table row that could be re-checked held (556, 611, 612, 619, 620, 621,
627, 628, 509, 513). The errors were in the prose: a wrong behind-count
(26 for 41), a mislabelled timezone, a punctuation change in a quoted
button label, a two-level menu path collapsed to one, a workaround that
did not reproduce, request shapes taken from the diff instead of the
network, a HOLD over an HTTP 500, a BLOCKED on a preview that had
already deployed, and a walk posted after the PR had merged. Those rules
now live in `PR-BOT.md` under "Say only what you measured". The same
day Kieran cut the comment down: a pass is a two-line nod, a fail is the
item, the quoted string, and one thing to check. Each item is walked
once, like a person would; a miss earns two retries, and the replays
run three times, so a 2/3 reads as a harness suspect, not a bug.

## Where this sits in the pipeline

| Stage | What runs | Where |
| --- | --- | --- |
| Push | secret scan, affected e2e, unit and worker suites (pre-push hook) | the developer's machine |
| Pull request | Cloudflare builds a full-stack preview of the branch (no tests) | Cloudflare |
| Pull request | bots walk the PR's claim and the touched stories against that preview, comment | wherever the bots run |
| Merge to dev | human sanity check of dev before main | a person |

No test runs inside Cloudflare any more; a green check means it compiled and
uploaded. The bots are what stands between a preview and a reviewer's
time. The Playwright smoke suite keeps its place on push and stays the
deterministic record of the same journeys.

## Stories, cold runs, replays

A **story** is the brief: preconditions, steps a person would take with
controls named by their visible label, the expected end state, and what
counts as a failure so the bot does not invent its own bar. One file per
journey, sections in that order, plus **Smoke twin** (the Playwright spec
for the same journey) and **Notes for the agent** (harness quirks learned
on earlier runs).

A **cold run** is a bot reading the story and finding the path from
scratch. That is the run that copes with a moved button, notices what a
selector cannot, and writes a report in words.

A **replay** (`replays/<slug>.sh`) is the path written down once found, as
agent-browser commands that exit 0 on PASS with the evidence on the last
line. It costs no tokens and runs in seconds, so it is what a bot runs
first on every PR for every story the diff touches. When a replay fails,
the bot cold-walks that story before reporting, so a harness miss is never
reported as a bug. A replay is deliberately not a Playwright spec: no
fixtures, no network interception, no reset.

## Calibration

A story earns trust only after its replay has passed five times in a row
on a build known to be good (the rule from the 2026-09-03 call). Until
then a red means the story or the harness is wrong, not the app.

```bash
sh e2e/journeys/streak.sh projects-create 5      # local stack
AQUILLA_BASE=https://<preview> AQUILLA_QA_USER=qa AQUILLA_QA_PASSWORD=... \
  sh e2e/journeys/streak.sh projects-create 5    # a PR preview
```

`streak.sh` appends one line per run to `streaks.tsv`; that file is the
calibration record. `FINDINGS-*.md` hold the tables per pass.

## Target and login

`AQUILLA_BASE` picks the app under test; unset means the local stack. A
preview's URL is `https://<branch alias>-aquilla-web-preview.<account>.workers.dev`
(the build log prints it as `app=`; the alias is the branch name lowered,
non-alphanumerics to `-`, cut at 30). `AQUILLA_ORG_ID` is the org the
stories work in (`1`, Dev Org, the first organization a fresh local seed creates; `organizations.id` is a serial, so check it if the stack was seeded differently).

On the local stack `login` opens `/__dev/login?as=<user>`. On a preview
that route does not exist; set `AQUILLA_QA_USER` and `AQUILLA_QA_PASSWORD`
and `login` signs in through the real form. Use a QA account on
development storage, never a production account.

The site-wide admin console is a second account, not a role: `login_admin`
and `AQUILLA_QA_ADMIN_USER` / `AQUILLA_QA_ADMIN_PASSWORD` (see the admin
fixture below).

## Fixtures on development storage

Every branch preview and dev.aquilla.app read and write one development
database, so the fixtures below are visible everywhere and shared with
everyone. Name them in stories; never paste an id.

**What a walk finds there (read on 2026-12-13 and 2026-12-14).** `qa-bot`'s
Projects list held one standing project, `qa-aqu-1553-terminology` (English
→ Spanish, one file, `ruth-mini.usfm`, nine cells), and whatever
`qa-walk-…` throwaways that day's walks had not archived. None of the
projects named below was in it. They were made on dev by hand, and the
nightly restore keeps only what also exists in production ("Rebuilding the
standing fixtures", below). So a project name below is a recipe, not a
promise. Look in the Projects list once. When the project is not there,
build what the claim needs in a throwaway from "Files to import", and do
not count the missing fixture against the app. PR 2382's walk came back
**BLOCKED** with nothing walked: it needed a Word file, which no project on
this list holds, and a second account on a project it had never been added
to.

- **Org:** the one `qa-bot` signs in to. The app lists it as `qa-bot's
  workspace`; that is the org meant wherever these notes or a story say
  QA Bot Workspace. Walk there and nowhere else. **Accounts:** `qa-bot`
  (owner) and `qa-bot-2`, a plain member, for two-user, presence and role
  claims. `qa-bot-2`'s membership opens no project by itself: an
  organization role below Maintainer never does, so it sees no project
  until `qa-bot` adds it to one (`PR-BOT.md`, "Walking a role claim").
  Passwords live with the bot runner, not in this repo.
- **Platform admin:** `qa-admin`, email **`qa-admin@local.test`** (AQU-1353).
  The site-wide console (`/admin`) is gated on an allowlist of account
  *emails* (`ADMIN_EMAILS`), which is a separate axis from the org role
  ladder — no org permission reaches it, so `qa-bot` cannot, which is why
  `/admin` claims used to come back `NOT CHECKED`. A branch preview's
  allowlist holds that one address and nothing else
  (`scripts/cloudflare-stack-preview.mjs`); `dev.aquilla.app` and production
  keep the operator list in `auth-worker/wrangler.toml` and are not affected
  by it. Set `AQUILLA_QA_ADMIN_USER` / `AQUILLA_QA_ADMIN_PASSWORD` for the
  bot; on the local stack the seeded `dev` user is the admin instead and
  `login_admin` uses it with no configuration. The allowlist admits nobody
  on its own: the account also has to exist and its email has to be on the
  Dev access list (the recipe is under "Rebuilding the standing fixtures").
  Previews keep step-up elevation **on**, and because they have no mail
  binding the code comes back in the request response and the gate prints
  it — so the bot walks the real flow. The console's Platform tab writes **platform-wide** settings: walk it,
  change nothing.
- **Projects:** `english to burmese` (Bible in Basic English from eBible)
  for Scripture stories; `QA Scripture Verse Resources` for Verse
  Resources, Parallel Bibles, and every **cross-file** story — it carries
  two multi-chapter files, the Berean Standard Bible and `sample.usfm`
  (Genesis 1-2, four verse cells), so a chapter row under a file that is
  not open can be clicked; `QA Smoke Project` and `QA Org Search B`, both
  empty, for org, search, and import stories; `subtitle-test` for media.
  `QA Long Project Name For Truncation And Ellipsis Acceptance Criteria`
  (68 characters) is empty too, and exists only so a story about a
  truncated project name has one long enough to truncate — the next
  longest is 52 (AQU-1436, absorbing AQU-1437).
  `qa-819 aqu-1272 pointed-hebrew 20260924230332` is for terminology
  matching: pointed Hebrew, prefixes, and a substring negative case
  (AQU-1412).
- **AI drafting:** hosted drafting works on a preview with no key of
  anyone's. `scripts/cloudflare-stack-preview.mjs` refuses to deploy an
  auth preview without the platform `OPENROUTER_API_KEY` (AQU-1500), and
  a project that has never customized its provider resolves to the hosted
  one (`DEFAULT_COMPLETION_SETTINGS`). What is **not** fixture data is the
  one-time **Set up AI** answer: `aiProviderChosen` is device-local — it
  lives in this browser's IDB project row, overlaid onto the server's copy
  by `overlayDeviceLocalSettings` (`src/hooks/useProject.ts`), and there is
  no such column in Postgres — so nothing seeded on the project or in the
  database can pre-answer it, and a fresh browser profile always starts
  with the per-cell sparkle tooltip reading **"Set up AI to enable"**.
  Answer it once per profile, on the project you are walking: click the
  sparkle on a target cell (that is what opens the chooser), leave
  **Aquilla AI** (Recommended) selected, and click **Continue**. The
  tooltip then reads **"Translate with AI"** and drafts land. It survives
  a preview rebuild and a dev-database reset, because it was never in
  either; it is lost when the browser profile is (AQU-1436).
- **Media:** in `subtitle-test`, files `001` to `012` are the repo's
  synthetic parity corpus (`parity/corpus/files/vtt/`). They have no
  film, no audio cues, and no takes; silence there is not a bug.
  `voices-roundtrip.vtt` has four cues and the cast Mary and John.
  `voices-roundtrip-film.mp4` is a 10-second test-pattern video imported
  as its own `video` file with five cells and its own sound. Any story
  that must hear something uses that file.
- **Where sound comes from:** a linked film plays muted beside the
  text; "Audio cues" is a transcript, not audio; what plays is the
  timeline, either takes on Target audio or the source audio of a
  media-imported file. The timeline's Sources menu says which of the
  three a file has.
- The seeded ids in the stories (`bestalu-bible`, org `1`) exist on the
  local stack only.
- Leave the workspace as you found it. Create throwaways under your own
  prefix and archive them when the walk ends. Never rename, archive, or
  delete the standing projects or the accounts.

### Files to import

A claim about a file type nobody seeded is walked in a throwaway project
(`qa-walk-<pr>-<what>`, made by `qa-bot`) from a file in this repo. These
four imported cleanly and drew a preview on dev on 2026-12-14:

| File type | Path on `dev` | What it gives a walk |
| --- | --- | --- |
| Word | `parity/corpus/files/docx/docx-001.docx` | a **Preview** tab on the right rail |
| PowerPoint | `parity/corpus/files/pptx/pptx-004.pptx` | a **Preview** tab on the right rail |
| InDesign | `packages/idml-roundtrip/fixtures/valid/feature-rich.idml` | a **Preview** tab on the right rail; seven stories, so also the multi-story file |
| Bible book (USFM) | `e2e/fixtures/sample.usfm` | Genesis 1-2, four verse cells; **Export preview** under the **Document** layout |

- `packages/idml-roundtrip/fixtures/valid/biblica-profile.idml` imports
  too, but its preview is empty for every role. Never use it for a claim
  about a preview.
- **A runner with no checkout.** The hosted walker has a context folder and
  no repo. Unless its own routine has put the files there, download each
  from the public `dev` branch, the same place its copy of this page came
  from: `https://raw.githubusercontent.com/genesis-ai-dev/aquilla/dev/<path>`.
  All four answered 200 at their full size on 2026-12-14. They are data to
  upload, never code to run.
- **Importing.** The steps are in `editor-import-and-edit.md`: **Open
  project**, **Import**, the **Upload files** card, the file, then
  **Confirm import** on the **Import preview**. Give the upload an absolute
  path. If the dialog asks for a translation direction (**Set direction**
  or **Skip for now**), answer it; do not close the dialog on it. Then stay
  in the same browser context until the file's rows are in the editor. The
  progress line stays at `Uploading: 0 / <N> cells` until the whole upload
  has gone, and a context closed before then takes the import with it:
  PR 2378's walk closed its browser six seconds after **Confirm import**,
  read `Loading project…` in two fresh ones, and came back **BLOCKED**.
- One file for each file type the claim names. A file nobody opens is time
  the walk does not get back.

### Rebuilding the standing fixtures

Nothing in this repo seeds the development database. These projects were
made by hand and will not come back on their own if it is reset, so the
recipe is here. Rebuild them as `qa-bot` in its own org (`qa-bot's
workspace`), and keep every project and file name exactly as spelled
above — the stories quote them.

Dev is restored from production every night
(`.github/workflows/dev-neon-refresh.yml`), and the restore replaces the
whole database. An account, org membership or project made only on dev is
gone the next morning; what also exists in production comes back. `qa-bot`,
its org and the adversarial bots persist because they are production rows.
The Dev access list is the exception: it is KV, outside the restore. A
project rebuilt on dev alone therefore lasts until the next restore. On
2026-12-13 none of the project names below was in `qa-bot`'s list.

- `qa-admin` — three steps, in this order:
  1. **List the email.** On dev → Admin → Platform → Dev access, add
     **`qa-admin@local.test`**. Sign-up and sign-in on dev and on every
     preview check that list, and a preview's admin allowlist does not stand
     in for it (`auth-worker/src/services/dev-access.ts`,
     `docs/security/preview-access.md`). Done once: the list survives the
     restore.
  2. **Register on production, at `https://aquilla.app/signup`**, with the
     username `qa-admin` and the email exactly as spelled (the preview
     allowlist matches on the email, so a different address silently has no
     admin rights). In production the address is on no admin list, so the
     account is an ordinary one there. It reaches dev and every preview at
     the next restore; to use it the same day, register it on
     dev.aquilla.app as well, with the same password. Never on a preview: a
     preview answers "User already exists" to a signup for any address on
     its own admin allowlist, whether or not the account exists
     (`auth-worker/src/routes/auth.ts`). Nothing delivers mail to
     `local.test`, and sign-in does not wait for the address to be verified.
     It needs no org and no project: a platform admin resolves owner-level
     on every org server-side.
  3. **Hand its password to every walk runner** as
     `AQUILLA_QA_ADMIN_PASSWORD`, beside the `qa-bot` password the runner
     already holds. No workflow, repository secret, or file in this repo
     carries it; `docs/routines/WALK-PRS.md` lists it among the secrets the
     scheduled walker needs. `AQUILLA_QA_ADMIN_USER` is needed only when the
     username is not `qa-admin` (`replays/_lib.sh`).

  To check it took, sign in on any branch preview and open `/admin`: a
  non-admin is redirected to `/orgs/all`.

  When an `/admin` walk cannot sign in, the refusal names the missing step.
  "Incorrect username/email or password" is the account or the password
  (step 2 or 3); it is checked first, so a missing account reads this way
  whether or not the email is listed. "Access to CI previews is restricted"
  is the list (step 1). A runner with no `AQUILLA_QA_ADMIN_PASSWORD` reaches
  neither, so it can report the unset variable and nothing about whether the
  account exists.
- `qa-bot-2` — the same moves as any walker account. Register it on
  production, add its email to the Dev access list, and add it to `qa-bot`'s
  org as a plain member in production, so the membership comes back with
  each restore. Its password goes to the walk runner as
  `AQUILLA_QA_BOT_2_PASSWORD`. No replay reads it: the two-user replays sign
  in as the local stack's `alice` and `bob`, so on a preview it is for the
  claims a walker drives by hand.
- `QA Smoke Project`, `QA Org Search B`, and
  `QA Long Project Name For Truncation And Ellipsis Acceptance Criteria`
  — create empty. No import. Spell the long one exactly: a shorter name
  does not truncate, which is the only thing it is for.
- `english to burmese` — import the Bible in Basic English (`eng-engBBE`)
  from the eBible catalogue in the import dialog.
- `QA Scripture Verse Resources` — import the Berean Standard Bible
  (`eng-engBSB`) from the same catalogue, then upload
  `e2e/fixtures/sample.usfm` as a second source file. **Both are
  required.** The second file is the whole point of the project: it is
  what makes a cross-file story walkable at all, and because `sample.usfm`
  is Genesis 1-2 its chapter rows are distinguishable from the BSB's, so a
  jump that lands on the wrong file or the wrong chapter is visible rather
  than ambiguous.
- `subtitle-test` — upload `parity/corpus/files/vtt/vtt-001.vtt` through
  `vtt-012.vtt` (they appear as files `001` to `012`) and
  `e2e/fixtures/voices-roundtrip.vtt`. The film,
  `voices-roundtrip-film.mp4`, is **not** in the repo: regenerate any
  ten-second test pattern with a sound track — for example `ffmpeg -f
  lavfi -i testsrc=d=10:s=320x240 -f lavfi -i sine=d=10 -shortest
  voices-roundtrip-film.mp4` — and import it as its own `video` file.
  Stories that must hear something only need it to have audio, not to be
  that exact clip.
- `qa-819 aqu-1272 pointed-hebrew 20260924230332` (AQU-1412). Upload
  `e2e/fixtures/pointed-hebrew-terms.usfm` as the source file. It holds
  the three cells a terminology claim needs: GEN 1:2 has the prefixed
  form `וְהָאָ֗רֶץ` as plain text, GEN 1:3 has the same word inside
  `\bd …\bd*`, so it renders bold and terms are looked up one marked
  segment at a time (`UsfmSourceText`), and GEN 1:4 has `graceful`, the
  negative control. Rich-HTML source such as IDML takes a third path,
  `decorateTermsInHtml`, which this file does not reach. Then:
  1. In Terminology, add two concepts, both `active`: source term
     `הָאָ֗רֶץ` rendered `earth`, and source term `grace` rendered
     `gracia`.
  2. In Project settings > Terminology > **Prefixes**, add `ו`, `ה`, and
     `ב`. Saved prefixes show as chips beside the input; the input itself
     is the add field and stays empty.

  A walk should find the Hebrew term in GEN 1:2 and GEN 1:3 through the
  prefix, and should not find `grace` inside `graceful`. Nothing here
  needs an AI key.
- **Set up AI is not on this list, and cannot be.** It is answered per
  browser profile, not per project, so rebuilding the database neither
  loses it nor restores it. See the AI-drafting fixture note above for the
  one-off click, and `PR-BOT.md` for how to report an AI-control claim
  when it is unanswered.

### The two gaps that are still open, and what to do about each

AQU-1244 left two acceptance criteria unwalkable for want of a fixture.
They are not the same kind of gap.

- **IDML sub-sections — a file to add, when a story asks for one.** IDML
  milestones are one per story (`idmlStoryMilestones` in
  `src/lib/import/milestones.ts`), so the fixture has to be a multi-story
  document. `packages/idml-roundtrip/fixtures/valid/feature-rich.idml` is
  one: seven stories, and it already round-trips in CI. Import it into a
  throwaway project when an IDML story needs walking ("Files to import",
  above). It is deliberately not in a standing project — a third file
  changes what every Files-panel and tab-strip story sees, and no story
  asks for it yet, so it would cost more than it buys.
- **Contextual-run range chips — no fixture to add.** A contextual run is
  not an imported file, so nothing can be seeded for it. It needs the
  project-wide **Try Autopilot** opt-in (Settings > Experimental, owner or
  lead only) and then Play on the run pill, which is the sequence
  `e2e/specs/contextual/run-pill.spec.ts` drives. So the recipe is the
  deliverable: opt the project in, run the pill, walk the chips it
  produces, then **turn the opt-in back off**. It is a server-stored
  project-wide setting, not a device switch, so leaving it on would put
  the Autopilot surface in front of every other story in that project.

## Running a story by hand

Install once: `npm i -g agent-browser && agent-browser install`. Boot the
local stack (`pnpm dev`, needs the `aquilla-dev-pg` container) or take a
preview URL. Then hand an agent the story and this prompt:

> Walk `e2e/journeys/<story>.md` against <base URL> with agent-browser.
> Use a named session. Re-snapshot after every page change. Report PASS or
> FAIL against "Expected end state", quote the evidence, and attach a
> screenshot of the end state. Do not fix the app.

## Running many

One story at a time per local stack. Two runs at once are fine; three
agents at once took the sync worker down. `wrangler dev` also exits when a
browser closes mid-socket (`Network connection lost.`), and the dev-stack
script then stops everything, so anything unattended on a local stack
needs a supervisor that restarts it and retries. A `FAIL: login` under
five seconds means the stack was down. Previews do not have this problem;
that is one more reason the bots should run against previews.

## Harness notes

- Prefer snapshot refs (`@eN`). `find role <role> --name` misses sidebar
  links, dialog checkboxes, and some icon buttons that the snapshot lists
  plainly. To act on one, pull its ref out of the snapshot
  (`ab snapshot -i -c | grep -o 'checkbox "I understand[^]]*ref=e[0-9]*'`)
  then `check @eN`; `replays/projects-archive.sh` shows the pattern.
- Some icon buttons never fire on a pointer click at all (the rule
  editor's **Edit rule** and **Cancel**). A DOM click through `eval`
  does; `replays/rules-custom-crud.sh` shows it.
- `wait --url` with a glob timed out on URLs it should have matched. Use
  `wait --text` or `wait --load networkidle`, then read `get url`.
- `wait --text` is page-wide and reads visible text only. A title in the
  breadcrumb or the "Back to" history button satisfies it while the table
  row is absent; a placeholder such as `Search projects…` never does.
  Scope checks with `snapshot -s <selector>` or `get count`, and wait for
  elements (`wait "table"`) rather than placeholder text.
- After clicking a cell's read view, wait for the editable element to
  mount and type into it by ref. Typing at "current focus" is lost.
- The create dialog opens on "Where does this project come from?" (AQU-2105);
  click **Start from scratch** (`find testid "project-source-scratch"`) before
  filling its fields. Its language pickers accept a typed code (`en`, `fr`).
- Give the upload command an absolute path; the daemon resolves relative
  paths from its own working directory.
- Popovers and dialogs portal outside the row. Scope snapshots to `main` or
  `body` to see them; `-i` hides non-interactive text, so read a posted
  comment with `get text`.

- **Recording needs a fake microphone.** Headless Chromium reports the
  mic permission as denied, and the app hides the record button behind a
  help popover when it sees that. Launch with
  `agent-browser --args --use-fake-ui-for-media-stream,--use-fake-device-for-media-stream,--use-file-for-fake-audio-capture=<wav> --init-script <script>`
  where the script overrides `navigator.permissions.query` for
  `microphone` to return `granted`. The WAV plays as the microphone, so a
  take has sound in it. The flags apply only on a fresh launch; `close`
  the session first.
- **The Whisper prompt.** After the first media import or recording in a
  browser, the app asks once whether to download Whisper for local
  transcription. Choose Cancel; a story that needs transcripts imports a
  VTT instead.
- **The player is not in the DOM.** Playback goes through a detached
  `new Audio(url)`, so `document.querySelector("video,audio")` finds
  nothing while sound plays. To see the source, wrap
  `HTMLMediaElement.prototype.play`; to prove the audio is audible, fetch
  the URL in the page, `decodeAudioData` it, and report RMS and peak.

## Relationship to the repo's skills

- `.agents/skills/verify-dev-change`: a developer's agent drives the local
  stack as the seeded dev user to prove its own change before saying
  "done". Same idea one step earlier: one person, one change, one machine,
  no written journey. This folder is the other side of the PR: someone
  else's change, on its preview, against journeys the team agreed on.
- `.agents/skills/agent-browser`: the stock discovery stub for the CLI the
  replays use. Nothing here replaces it; `agent-browser skills get core` is
  still the usage guide.
- `.agents/skills/to-issues` and `triage`: where a bot's finding goes when
  it is real. A PR comment is the first stop; a ticket follows only after
  a person agrees.
