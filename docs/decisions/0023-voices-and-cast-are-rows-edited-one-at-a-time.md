# Voices and the cast are rows, and an edit writes one of them

Record 0023. Dated 2026-12-14. AQU-2940. Follows record 0019.

## Context

`ttsSettings` was one key in the one settings document
(`project_settings.settings`). It holds a project's voice library, which a
person makes by hand, and four maps with one entry per line: who speaks each
line (`castAssignments`, and per lane `laneCastAssignments`), how one line is
delivered (`lineDelivery`) and which name won where two sources disagreed
(`characterResolutions`). The maps grow with the project.

The save sent everything. Renaming a voice, or casting one line, re-sent the
library and every entry of every map, and the server judged that one value
against a 1 MB limit (AQU-1943). Three projects cast line by line reached a
cast of about 31,000 entries, 1.6 to 2.4 MB, and from then on every voice and
cast save on them was refused, a one-word rename included. AQU-2921 worked
around it by folding lines into per-character entries. Every member also
re-reads the whole value on workspace open and on window focus.

## Decision

**The voices and the four per-line maps are rows. Everything else in
`ttsSettings` stays in the document. An edit is sent as the items it changes,
through a route, not as an event.**

1. **What moves, and its shape** (`db/postgres/migrations/0226_project_tts_rows.sql`).
   `voices` is one row per voice in `project_tts_voices`, keyed by project and
   voice id, with its place in the library. Each entry of the maps named in
   `db/shared/tts-ops.ts::TTS_ENTRY_MAPS` is one row in `project_tts_entries`,
   keyed by project, map, lane tag and entry key. `provider`, `defaultVoiceId`
   and `laneDefaultVoiceId` are a handful of values and stay where they are.
   The sorting is `db/shared/tts-settings-rows.ts::splitTtsSettings`.
2. **The columns are JSON, not JSONB, and order is kept.** The lane read wall
   and the role carve-outs decide "did this change?" by comparing JSON text
   (`src/lib/lanes/voice-wall.ts::leadMaySaveTtsSettings`). JSONB re-sorts
   keys. Voices read back in library order and entries in the order they were
   written, which is the order a JavaScript object gives the same edits
   (`db/shared/tts-settings-rows.ts::TTS_ROWS_SELECT`).
3. **Record 0019's rules hold, with one sharpening.** The key stays on the API:
   `db/shared/projects.ts::loadProjectSettings` puts the rows back. The read is
   a union (`db/shared/tts-settings-rows.ts::mergeTtsSettings`), and where a
   row and the document both answer for a voice id or an entry key, **the row
   is the answer**. A read never migrates. A project moves on its next
   settings save, on its first per-item edit, or when an operator runs
   `scripts/neon-move-tts-to-rows.ts` (`pnpm neon:move-tts-to-rows:<env>`, a
   dry run unless `--apply`); the move is one transaction and does not bump
   `version` (`db/shared/tts-settings-rows.ts::migrateProjectTts`).
   The document keeps `voices: []` and each map as `{}`, so no key is
   dropped, and keeps anything that cannot be a row: a voice with no usable
   id, a cast value that is not a voice id. Two voices sharing an id are both
   rows.
4. **Writes are per-item, through `POST /projects/:id/settings/tts`**
   (`auth-worker/src/routes/project-tts-settings.ts`). The body is a list of
   ops, each a set and never a delta: put or delete a voice, order the
   library, put or delete one entry, set one document value
   (`db/shared/tts-ops.ts::ttsOpProblem`). Applying an op twice is the same as
   once, so a client re-sends what it is not sure landed. **Not events:**
   settings are not in the event log, a voice or a cast line has no parent
   chain to compare, and nothing replays them.
5. **An op that touches only rows is written without comparing a version**,
   and the settings `version` is bumped in the same transaction
   (`db/shared/tts-settings-rows.ts::writeTtsOps`). Two people casting
   different lines at once both keep their change, and a whole-document save
   made from an older read answers 409 instead of writing the older cast back.
6. **Who may edit is judged as before.** The route applies the ops to the
   stored value (`db/shared/tts-ops.ts::applyTtsOps`) and gives the lane read
   wall the same before and after a whole-document save would have. A
   walled-off lane's voices, cast and default voice stay hidden and unwritable
   (AQU-2043), and platform-admin elevation applies.
7. **The limits that are left.** The 1 MB limit no longer counts an entry
   stored as a row. The voice limit, the cast limit and a new one for the
   other two maps (`db/shared/tts-settings-caps.ts::MAX_TTS_LINE_ENTRIES`)
   still refuse a runaway write, and one entry is bounded in size. A per-item
   edit is refused only when it makes an over-limit part larger
   (`db/shared/tts-settings-caps.ts::ttsSettingsGrowthProblem`), so a project
   that is over can still rename and delete.
8. **The whole-document save still works** and writes only the rows that
   differ from what it loaded (`db/shared/tts-settings-rows.ts::planTtsSave`).
   A writer with its own read-modify-write of the settings row must do the
   same; the Codex migration's does
   (`db/shared/tts-settings-rows.ts::storeSettingsDocument`).

## Consequences

The client sends what one edit changed (`db/shared/tts-ops.ts::diffTtsSettings`)
and keeps the ops the server has not taken yet, so an edit made offline rides
along with the next one (`src/lib/store/project-tts-store.ts::queueUnsentTtsOps`).
When no op can say an edit it saves the whole value
(`db/shared/tts-ops.ts::ttsOpsCover`), and it does the same against a worker
that has no route or no tables yet. The SPA and the workers deploy in either
order.

A project reads the same before and after the move. That is checked by
`db/shared/tts-settings-rows.ts::ttsReadingDifference`, which the operator
script runs before it moves a project and again after, and pinned on a
31,000-entry cast with malformed entries in
`auth-worker/src/__tests__/project-tts-rows.test.ts`. One thing does change:
a voice with no id reads after the voices that have one.

A map whose first entry arrives as a per-item edit reads after the keys the
document holds, so a client that works out the stored value by applying its
own ops can hold the keys of `ttsSettings` in another order than the server
reads them. The data is the same. The whole-document save compares settings as
JSON text, and it builds on a row it reads immediately before it writes, so
what it echoes is the server's own text.

A JSON parameter is bound as text and cast in SQL. The production driver
stringifies a string bound to a `json` parameter a second time; the test
database does not, so only a source check
(`db/shared/tts-settings-rows.test.ts`) and a walk on a real stack see it.

A per-item edit writes one row, but the route still loads the whole value once
to judge it (the wall, the limits, "did anything change?"). Adding, removing or
moving a voice through the whole-document save rewrites the library, which is
one statement.

Rolling auth-worker back past this change makes a moved project read an empty
voice library until it is rolled forward. Nothing is lost: the rows stay. The
operator backfill should run only once both workers carry the reader.

The R2 sweep reads voice clips from both places
(`db/shared/media-refs.ts::loadVoiceRefs`). A sync worker from before this
change reads them from the document alone. To that sweep every preview and
clone clip of a moved project is unreferenced, and it deletes them once they
are a day old. So the one unsafe order is the identity worker ahead of the
sync worker, because identity is what moves a project. The release chain
deploys sync first and stops if that fails
(`scripts/worker-deployment-contract.test.ts`). The per-surface deploy
workflow does not order the two, so whoever uses it for the release that
carries this change deploys sync first. For the same reason the sync worker
must not be rolled back past this change while any project has rows.

The two tables join the RLS ledger in `scripts/rls-coverage.test.ts`,
uncovered for the reason record 0019 gives.

## Not covered yet

How much of the production settings document `ttsSettings` takes, and how many
projects are over 1 MB, is unmeasured. AQU-2719 carries the sizing query and
only a person can run it against production.

Reads are unchanged. The settings `GET` still returns every voice and every
cast line to every member, and each edit still tells every open client to read
it again. Fetching the cast on its own, or per file, is the next step.

A device that has edited voices keeps its own copy and reads that first
(`src/hooks/useProjectTts.ts::useProjectTts`), so it does not show another
member's later edit. That was true before this change and still is.

The Agent API's `patch_settings` and the prune and fold scripts still send the
whole value; they are stored correctly, as rows, but they do not use ops.

Nothing moves a project's rows back into its document. If the sync worker ever
has to go back past this change, that script has to be written first.
