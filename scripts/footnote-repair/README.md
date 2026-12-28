# Footnote repair

Read-only scan and optional repair for two leftover footnote shapes:

- a Codex `<sup class="footnote-marker" data-footnote="…">` whose verse text lost the note
- a lost `\f … \f*` note that an older `target.cell.commit` still holds

The default is a dry run. A cell is written only when every write switch is on, the endpoint matches, a snapshot has been taken, and the repair passes the checks below. A cell that fails a check is not written. It is listed as `repair_check_failed`.

Edits are authored as `system-repair`. The tool does not create lanes, grant lanes, or write permission rows. It does not clean up unrelated legacy cells, and it does not strip a translator's nbsp from text this repair is not writing.

This is a TypeScript port of the old Python/SQL footnote-scan bundle. The write path uses this repo's event insert, chain claim, and `buildEventProjectionStmts`. It does not ship a second copy of the projection SQL.

## Dry run

Put scan output in a directory outside the repo. These commands do not open a database:

```bash
pnpm footnote:repair classify --dir /tmp/footnote-repair
pnpm footnote:repair finalize --dir /tmp/footnote-repair
pnpm footnote:repair plan --dir /tmp/footnote-repair
pnpm footnote:repair review --dir /tmp/footnote-repair
```

Or, from files a scan already wrote:

```bash
pnpm footnote:repair dry-run --dir /tmp/footnote-repair
```

`apply` without the write switches also stays a dry run. It writes `human-review.csv` and `review-list.csv` and prints how many cells would be written. It does not connect.

```bash
pnpm footnote:repair apply --dir /tmp/footnote-repair
```

## Database commands

`scan`, `context`, `snapshot`, and a real `apply` read `DATABASE_URL`. No other variable and no credential file is used. `PGURL` is ignored. The URL is never printed. `HOSTADDR`, when set, is appended as a query parameter and is never printed.

```bash
export DATABASE_URL='…'          # never commit this
export AQUILLA_PROJECT_ID='…'    # optional; there is no default project id

pnpm footnote:repair scan --dir /tmp/footnote-repair
pnpm footnote:repair context --dir /tmp/footnote-repair
pnpm footnote:repair dry-run --dir /tmp/footnote-repair
pnpm footnote:repair snapshot --dir /tmp/footnote-repair
```

`scan` without `AQUILLA_PROJECT_ID` refuses to run. Pass `--all-projects` only when a full scan is intended. Scan and snapshot set the session to `default_transaction_read_only = on` and stop if that setting does not stick.

## Writing

All of these are required. `RW=1` alone does not write.

```bash
export FOOTNOTE_REPAIR_WRITE=1
export AQUILLA_EXPECTED_ENDPOINT='ep-…'   # must equal current_setting('neon.endpoint_id')

pnpm footnote:repair apply --dir /tmp/footnote-repair \
  --write --confirm "write to the database"
```

Before any write the tool reads the endpoint on a read-only connection, refuses when it does not match, and writes `before-snapshot.json`. The write uses a second connection. Each cell is re-checked against the live head. One cell is one transaction: the event, the projection, the optional validation restore, and the progress recompute commit together, or the transaction rolls back. The first failed write stops the run.

`--org "Example Org"` limits the plan to that org. `--grants grants.json` does not grant anything. An untagged lane whose project appears in that file is held back.

## Rules

`meaningUnchanged` (convert only):

- M1: the same number of notes, and at least one
- M2: each note body matches; `\fr` is scaffolding, not meaning
- M3: each note sits after the same verse text
- M4: verse text outside the notes matches

Whitespace, nbsp, and HTML entities are not a change of meaning. Case, punctuation, and diacritics are.

Auto-review, before a row can be `planned` and again on the live head before a write:

- `rescan_clean` — no Codex marker, HTML tag, or nbsp left in the new value; the note is balanced, complete, and in upload-storage form; a convert does not leave a new stray marker digit
- `marker_counts` — openers, closers, notes, and (for a convert) `\fr` markers match the expected note count
- `expected_output` — a convert is `\f + \fr REF \ft TEXT\f*` with the cell's verse ref; a copy equals the source event value after nbsp normalization
- `meaning_unchanged` — converts only

A lost-note copy is automatic only when that note event's author is exactly `legacy-import` and the verse wording match is `1` or `1.0`. Any other author is `non_import_note`. `dropped_by_human=yes` is `human_removed_note` and wins over the author. `no change` stays a skip.

Validation and endorsements are restored only for a convert that just passed `meaning_unchanged`. A copy always resets them. The apply step recomputes this from the action and the live check. It does not trust a `keep_validation` flag edited in `plan.json`.

## Review CSV

`human-review.csv` columns, in order:

`org`, `cell link`, `reason for review`, `flag source`, `restore footnote`, `footnote text to restore`

The last column is the USFM a person can paste back. `restore footnote` is `FALSE` (nothing has been restored). `flag source` is `Held back during automatic repair`.

`review-list.csv` is the same set with runner columns. Its last column is `footnote_to_restore`.

## How this differs from the old bundle

- TypeScript, run with `tsx`, tested with Vitest. The Python, bash, and `.mjs` helpers are not in the tree.
- Writes go through the current event projection. The frozen `cell-edit-migration*.sql` copies are not vendored. `keep_validation` is a follow-up `UPDATE` in the same transaction, because the projection itself resets `validated` and `endorsement_count`.
- `DATABASE_URL` only. The bundle also accepted `PGURL`.
- A write needs `--write`, the exact phrase `write to the database`, and `FOOTNOTE_REPAIR_WRITE=1` or `RW=1`. The bundle treated `RW=1` as the write switch by itself.
- The endpoint guard runs before every write. The bundle required it only on one one-off apply script.
- The landing check runs inside the transaction and rolls it back. The old runner committed, then verified.
- File and section progress recompute run in that same transaction.
- Timestamps come from `Date.now()`, which is what the other maintenance scripts use.
- Review output is CSV. There is no xlsx, no per-org zip, and no pre-existing review workbook to merge into.
- Scan has no default project id. A full scan is `--all-projects`.
- `metadata` is selected so a note parked in `usfmNotes` counts as present.
- An empty hit list writes a header-only CSV instead of crashing.
- CSV lines end in `\n`.
- `other` review rows are included in the human CSV, because there is no separate base workbook that already listed them.
- Wording similarity is rounded with `Math.round` (half away from zero). Python's `round` is half to even, so a value sitting on `x.xxx5` can differ in the third decimal. An exact `1` still plans a copy.

## Not ported

- The realtime project-socket broadcast and link notification that the old SQL ran after a commit. Readers see the repair on the next read or sync.
- A sequence number allocated for a transaction that then rolls back stays allocated until the existing allocation TTL. The event row is not written.
- Campaign-specific project exclusions, hardcoded project ids, and the one-off apply script that refused to keep validation.
- Spreadsheet export.
