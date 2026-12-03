# Context-rich localization catalog standard (AQU-832)

The bottleneck in UI localization is never the string count — it's missing context.
"Save" translates differently depending on whether it's a button or a menu item, what it
saves, and how much room it has. A catalog that is just `key → English string` forces every
translator (human or AI) to guess, and guesses are where localization bugs come from.

So **the catalog carries its own context**. Every message key resolves to a description of
what the string does, the surface it lives on (with a screenshot where one is declared), and
the semantics of every `{placeholder}`. Coverage is enforced by a test, so it can't rot.

This builds on the AQU-511 framework (typed `en` catalog, `translate()` fallback,
`I18nProvider`, `LanguageSwitcher`). AQU-511 built the machinery; this standard is about
**filling** the catalogs fast and repeatably.

## Why this changed

The standard originally required (in practice, if not in the letter of the lint) a
hand-authored per-key description for nearly every key. That produced genuinely good
translations at 1,337 keys, but it does not scale to the ~4,000 keys the catalog is about to
carry, for reasons that are measured, not guessed at:

- **The prose was the majority of the file, not a supplement to it.** At 1,337 keys, this
  worktree's sidecar carries authored context on 1,143 of them (85.5%) — a namespace note
  plus a per-key entry on top for nearly every string. Scaled linearly to ~4,000 keys, that's
  roughly 3,400 hand-written entries before a single word gets translated.
- **It was already being routed around.** `autopilot`, the newest and second-largest
  namespace (259 keys), ships with a per-key entry on roughly a quarter of its keys and
  `surfaces: []`, and `pnpm test` passed the whole time — because coverage only ever gated on
  the namespace `_context.description`, never on individual keys. A rule that's easy to skip
  isn't a standard, it's a suggestion with extra steps.
- **The no-duplicates guard forced English to be reworded to dodge false collisions.** Its
  `normalize()` stripped a trailing ellipsis/colon before comparing strings, so an
  accessible name ("Search") and the visible field it names ("Search…") normalized to the
  same value and were flagged as duplicates — even though the mark is *required* on one and
  *forbidden* on the other (a screen reader reads "…" aloud as punctuation). 20 of this
  guard's 30 documented exceptions existed for no reason other than that stripped mark; a
  wave that reworded English purely to dodge the false collision had to be reverted (commit
  `6b2977f5f`).
- **The screenshot check only proved a file exists, not that it's current.** `project-settings`
  is stale today and nothing detects it: its capture driver stops at
  `/project/:projectId/settings`, which now renders an 8-card index, not the ~150 form
  strings its `notes` promise a translator will see. `context.test.ts` only ever asserted
  `existsSync`.

The fix in each case is the same shape: keep the reuse pressure, drop the part that was
either ignorable or actively counterproductive. See **The schema** for the class test that
replaced "every key," **Screenshots** for the staleness manifest, and **No-duplicates** for
the warning-not-error change and the `normalize()` fix.

Measuring, not estimating, the effect on this worktree's 1,337 keys: **1,143 keys (85.5%)
carried authored per-key prose under the old convention; 653 (48.8%) are classified as
needing it under the class test below** — a 43% cut in what must be hand-written, with the
existing per-namespace and per-key content otherwise untouched (every namespace passes
unchanged; the one pre-existing gap this shipped with has since been filled, so
`LEGACY_CONTEXT_GAPS` in `context.ts` is empty).

## Where things live

| Path | What it is |
| --- | --- |
| `src/lib/i18n/messages/en.ts` | Base catalog — the source of truth for **keys and English strings** |
| `src/lib/i18n/plurals.ts` | CLDR plural categories: the `plural()` authoring shape, selection, fallback |
| `src/lib/i18n/context.ts` | **Context sidecar** — the authored metadata + resolution + lint |
| `src/lib/i18n/screenshots.ts` | Registry of screenshot **surfaces** (id, route, viewing notes) |
| `src/lib/i18n/screenshots/<id>.png` | The captured surface images |
| `src/lib/i18n/screenshots/manifest.json` | Per-surface hash + route + commit, for staleness detection |
| `src/lib/i18n/screenshot-manifest.ts` | Reads the manifest, compares it to the committed PNGs and declared routes |
| `src/lib/i18n/namespaces/duplicate-exceptions.ts` | Reviewed same-English-different-meaning exceptions |
| `src/lib/i18n/catalog-export.ts` | Interchange: catalog ⇄ Aquilla project ⇄ `messages/<locale>.ts` |
| `src/lib/i18n/messages/<locale>.ts` | **Generated** per-locale catalogs (do not hand-edit) |
| `src/lib/i18n/coverage.ts` | **Translation ratchet** — which keys each locale falls back on, checked against the baseline |
| `src/lib/i18n/translation-baseline.json` | **Generated** — the keys each locale may still show in English; only shrinks |
| `scripts/i18n-catalog.ts` | CLI: `check` / `export` / `import` / `import-todo` / `baseline` |
| `scripts/i18n-todo.ts` | CLI: per-locale packets of what is left to translate (`--new`: only this branch's) |

The sidecar is authored in TypeScript rather than JSON on purpose: `tsc` then rejects an
entry for a key that doesn't exist and a reference to a screenshot surface that isn't
declared. The JSON interchange file translators receive is *generated* from it verbatim.

## The schema

Context has two levels, so per-key notes stay tiny:

- **Namespace `_context`** — describes the surrounding surface once. The namespace is the
  segment before the first `.` of a key, so one entry covers every key under `nav.*`.
- **Per-key entry** — only where the namespace note isn't enough: a placeholder to explain,
  a length limit, a non-obvious action.

A key is **covered** when its namespace has a `_context.description`. Per-key entries
refine the namespace note; resolution layers the key entry over the namespace entry field by
field, and merges `placeholders`.

### When a per-key entry is required, not just allowed

A generic namespace note can't carry everything a translator needs. Four classes of key
genuinely need their own entry, and `catalogContextIssues()` requires one — everything else
may skip an entry entirely and pass on the namespace note alone (`contextRequirementFor()` /
`requiresOwnContextEntry()` in `context.ts` are the class test, called out of the lint):

| Class | Why a namespace note can't cover it |
| --- | --- |
| Has a `{placeholder}` | The namespace can't say what `{target}` or `{count}` holds for every key that uses one — that's per-string. |
| Is count-governed (`plural()`) | A translator needs to reason about *this* key's forms, not the namespace's. |
| Carries a `maxLength` ceiling (its own, or inherited from the namespace) | A length constraint is a fact about *this* string's layout, worth calling out even when the namespace already flags the surface as tight. |
| Is an accessibility name (`aria-label` / screen-reader-only text) | Read by assistive tech with none of the surrounding visual layout to lean on — see `looksLikeAccessibilityName()`, which recognizes the `Aria`/`screenReader`/`srOnly`/`visuallyHidden` key-naming convention already used by 30+ existing keys (`nav.version.copyAriaLabel`, `editor.row.selectedAria`). It's a heuristic on the key's own name, not a scan of the component tree, so a string wired to `aria-label` under a name that doesn't say so won't be caught — name the key so it does. |

A key outside all four classes — the large majority: a plain button, a heading, a confirm
title, most of a namespace's vocabulary — inherits the namespace description and needs
nothing else. This is what makes coverage a **class test** instead of a per-key tax: the
requirement is decided by what the key *is* (shape of its English value, shape of its name),
never by whether someone already wrote an entry for it.

**The tracked-exception hatch.** `LEGACY_CONTEXT_GAPS` in `context.ts` lists keys that predate
the class test and still lack the entry they need, so a known gap is carried as an explicit,
reviewed admission rather than silently passing. It is **empty today** — the one key it
shipped with (`autopilot.inspector.activity.logAria`, a real `aria-label`) has its own entry
in `autopilot.ts`. The same lint verifies any listing both ways: the key must still genuinely
need the exemption, and gains its own issue ("no longer needs the exemption — drop it") the
moment someone adds the missing entry.

```ts
export const CATALOG_CONTEXT: Record<string, NamespaceBlock> = {
  nav: {
    _context: {
      description:
        "Top-level workspace navigation — links and controls in the left sidebar…",
      screenshot: "workspace-nav",
      maxLength: 24,
    },
    keys: {
      "nav.projects": {
        description: "Sidebar link to the list of translation projects…",
      },
    },
  },
}
```

Fields on a `ContextEntry`:

| Field | Meaning |
| --- | --- |
| `description` | **Required.** What the string does: element type (button / label / toast / tooltip / heading), the action it triggers, wording constraints. Written for someone who cannot see the code. |
| `screenshot` | Surface id from `screenshots.ts`. Inherited from the namespace unless overridden. |
| `maxLength` | Soft character ceiling, only where the layout genuinely constrains the translation. Omit when the string has room to grow. |
| `placeholders` | Meaning of each `{name}` in the string. Required for every placeholder the English string uses — enforced in **both** directions. |

> Keys inside `keys` are the **full** message key (`error.generic.title`), not the suffix,
> so multi-segment keys stay unambiguous.

### The JSON interchange shape

`pnpm i18n:export` emits the sidecar as JSON in the same shape, versioned:

```jsonc
{
  "version": 1,
  "generatedFrom": "src/lib/i18n/context.ts",
  "namespaces": {
    "nav": {
      "_context": { "description": "…", "screenshot": "workspace-nav", "maxLength": 24 },
      "keys": { "nav.projects": { "description": "…" } }
    }
  }
}
```

## Plurals

English has two plural forms. **Arabic has six** (`zero`/`one`/`two`/`few`/`many`/
`other`); Thai, Burmese and Patani Malay have one. A message keyed as a pair of
`*One`/`*Many` strings picked with `count === 1` at the call site therefore cannot be
made grammatical in Arabic by any translator — that is a ceiling in the catalog's
*shape*, not a quality problem in its content. Arabic ships, so counted messages are
keyed by CLDR plural category instead.

A count-governed key holds a record of category → string:

```ts
"search.resultCount": plural({ one: "{count} result", other: "{count} results" }),

// Where the counted noun agrees with something other than {count}, name it:
"editor.completion.failed": plural(
  { one: "{failed} of {total} cell failed.", other: "{failed} of {total} cells failed." },
  "total",
),
```

- **English supplies only the categories English uses** (`one`, `other`). `other` is
  required — it is where every fallback chain ends.
- **Call sites pass the count, never a branch**: `t("search.resultCount", { count: n })`.
  `translate()` selects the category with `Intl.PluralRules` for the *active locale*,
  which is why it takes a locale as well as a catalog.
- **Fallback**: locale's form for the selected category → locale's `other` → English's
  form for the category → English's `other`. A locale that filled only `other` renders
  for every count; a locale missing the category Arabic selected still renders real
  text. It never yields a raw key.
- `mfa` is overridden to a single form: `Intl.PluralRules` does not know the tag and
  would silently ask a Patani Malay translator for an unusable `one`.
- The lint (`catalogContextIssues()`) requires `other`, rejects an empty form, and
  requires every form to use the same placeholders — otherwise a rendered sentence
  silently loses its number in whichever category the count happens to hit.

### How a plural key reaches a translator

A plural key exports **one leaf per category the target locale needs**, named
`<key>#<category>` — six cells for Arabic, one for Thai. So `pnpm i18n:export` writes a
catalog and a notes file **per locale**, not one shared `en.catalog.json`, and each
note states the governing number, the locale's full category set, and which form that
cell is. The sidecar (`en.context.json`, schema v2) carries the same information in a
`plurals` section.

## Screenshots

A **surface** is one screen or dialog a translator can look at to understand a whole group
of strings at once. One screenshot covers dozens of keys, which is what makes this cheap
enough to keep complete — where it's worth capturing one at all. A namespace can declare
`surfaces: []` and pass; a screenshot is a force-multiplier for context prose, not a
substitute requirement of its own, and forcing one for every namespace regardless of whether
a single surface actually explains it just adds captures nobody will look at.

`src/lib/i18n/screenshots.ts` is the single source of truth for the declared set. Each entry
declares a stable `id` (also the PNG basename), a `title`, the `route` to reach it, and
`notes` on what a translator should look for — layout pressure, adjacent controls, whether
the string is a heading or a button.

Metadata references surfaces **by id, never by path**, so the images can move from the repo
to R2 without rewriting a single context entry.

Current surfaces (11): `workspace-nav` (sidebar/header nav), `cell-editor` (a focused
source/target row), `editor-table` (the full editing table), `confirm-dialog` and
`assign-modal` (two dialog patterns), `project-settings`, `error-state`, `audio-studio`,
`auth` (signed-out screens), `comments`, and `search`.

### Capturing them

`pnpm i18n:shots` (`scripts/i18n-shots.ts`) regenerates the full set. With the dev stack
running (`pnpm dev`), it signs in via the `/__dev/login` bypass, drives each declared
surface into the state its `notes` describe (importing a small sample file when the seed
project is empty, opening the lane-remove confirm, hitting an unreachable project for the
error surface), and overwrites `src/lib/i18n/screenshots/<id>.png`. Re-run it after visual
changes to a captured surface and commit the diff.

Every surface in the registry must have a driver in the script — a new registry entry
without one fails the run — and `context.test.ts` asserts each declared surface's PNG
exists in the repo, so registry, captures, and metadata cannot drift apart. (In sandboxed
agent environments where the pinned Playwright build lacks its browser, point the script at
a pre-installed one: `I18N_SHOTS_CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm i18n:shots`.)

### Staleness

`existsSync` alone proves a PNG is *present*, not that it's *current* — a surface whose
driver quietly stopped matching its `notes` still has a file on disk. That's exactly what
happened to `project-settings`: its driver stops at `/project/:projectId/settings`, which now
renders an 8-card index, not the deep settings form the surface's `notes` describe. Nothing
caught it, because nothing compared the capture to what it claimed to show.

`src/lib/i18n/screenshot-manifest.ts` adds that comparison. `screenshots/manifest.json`
records, per surface, the sha256 of its PNG and the `route` it was captured against, at the
commit that capture was last verified current. `screenshotStaleness()` flags a mismatch as
one of:

- `hash-mismatch` — the PNG changed without a manifest update;
- `route-mismatch` — the surface's declared `route` changed without a recapture;
- `missing-manifest-entry` — never captured, or a known, deliberately-unattested gap;
- `missing-file` — the PNG itself is gone.

`project-settings` is exactly the last-but-one case today: it has no manifest entry, on
purpose, until its driver is fixed to reach the actual settings form. This only ever hashes
committed files and reads a committed JSON manifest — it never launches a browser, so it runs
in the normal `pnpm test` path, not just when `pnpm i18n:shots` is run against a live stack.

## No-duplicates

Two keys rendering the same English string is worth catching — it's a translator asked to
translate one sentence twice, in four locales, possibly two different ways. But English
being reused on purpose is also common and correct (two buttons that really do both say
"Cancel"), so the guard in `src/lib/i18n/namespaces/no-duplicates.test.ts` has to tell the two
apart, and only one of its two failure modes still blocks `pnpm test`.

- **Detection is a single pass, not a comparison matrix.** `groupsByEnglish()` builds one
  `Map` keyed by normalized English over the whole catalog — O(N) in the key count — and
  looks up collisions by that key. It never compares one namespace against another
  namespace directly; it widened to catalog-wide in AQU-511 wave 4 specifically because a
  namespace-vs-`common.*`-only comparison hid 48 duplicate groups where sibling namespaces
  were duplicating **each other**.
- **An unexcused duplicate warns; it no longer fails.** This used to be
  `expect(offenders).toEqual([])` — a hard failure that, in practice, forced a wave of
  English rewording purely to dodge collisions and had to be reverted (commit `6b2977f5f`):
  the guard was punishing already-correct, reused English to satisfy a linter. It's now
  `console.warn`, visible in test output but non-blocking. Reuse pressure is still real, it
  just can't force bad English anymore.
- **Justified reuse is a reviewed exceptions file**, `src/lib/i18n/namespaces/duplicate-exceptions.ts`
  (`DUPLICATE_EXCEPTIONS`), not an inline test fixture. Default is deny: an entry there is a
  deliberate act, and the reason must say why the two strings can't share a translation — a
  nominalized heading against an imperative button, a term of art against an everyday verb.
  It is never a reason that the English differs only in case (three of the four target
  locales have no letter case at all) — and, as of the fix below, never a reason that it
  differs only in a trailing ellipsis or colon either. `no-duplicates.test.ts` still hard-fails
  if an exception goes stale (names a key that no longer exists, or no longer collides) or
  lets one exception excuse an unrelated second collision — that part isn't about whether
  duplicate English exists, it's about whether the exceptions file itself can be trusted, so
  it stays enforced.
- **The `normalize()` fix.** The comparison used to strip a trailing ellipsis/colon
  (`/[…:]+$/`) before folding case, so an accessible name ("Search") and the visible field it
  names ("Search…") normalized to the same string and were flagged as duplicates — even
  though the mark is required on the placeholder and forbidden on the accessible name (a
  screen reader reads "…" aloud). `normalize()` now only trims and case-folds; it no longer
  strips the mark. Measured against this worktree's catalog, that dropped 20 of the 30
  exceptions `duplicate-exceptions.ts` used to need — they simply don't collide anymore — and
  they were removed rather than left stale, per the guard above.

## Adding a message key — the workflow

1. Add the key + English string to its namespace module under `src/lib/i18n/namespaces/`
   (which `messages/en.ts` spreads). If the string counts something, author it as
   `plural({ … })` — see **Plurals** below.
   Before adding it, check whether another namespace already renders that exact
   English: `no-duplicates.test.ts` scans the whole catalog in one pass (a `Map` keyed by
   normalized English, not a namespace-by-namespace comparison) and warns — without
   blocking `pnpm test` — when it finds an unexcused duplicate. Reuse the existing key or
   promote it to `common.*` where you can; see **No-duplicates**.
2. Add its context in `src/lib/i18n/context.ts` — or don't:
   - if the key has no `{placeholder}`, isn't count-governed, carries no `maxLength`, and
     isn't an accessibility name, the namespace `_context` already covers it. Nothing to add.
   - otherwise it needs an entry of its own; see **When a per-key entry is required, not
     just allowed** above.
3. Document any `{placeholder}` the string uses.
4. Leave the locale catalogs alone. The fill job translates the string into every locale
   once the branch is on `dev` — see **Translation coverage** below.
5. Run `pnpm i18n:check` (or just `pnpm test`).

**This is enforced, not advisory.** `catalogContextIssues()` runs in
`src/lib/i18n/context.test.ts`, so `pnpm test` — the CI gate — fails on an uncovered key
with a message naming exactly what's missing:

```
billing.upgrade: no context block for namespace "billing"
autopilot.newFeature.confirmDelete: needs its own context entry (uses a {placeholder}) —
  the namespace description alone isn't specific enough for it
```

The lint checks:

1. every key's namespace has a usable `_context.description`;
2. per-key descriptions are present and non-trivial when the entry exists;
3. a key in a context-requiring class — placeholder, plural, `maxLength`, or accessibility
   name — has an entry of its own; a key outside every class may have none at all;
4. no orphan entries — every context key and namespace maps to a real message key, and
   lives under the right namespace;
5. every referenced screenshot id is declared in `screenshots.ts`;
6. placeholders agree in both directions between the string and its context — across
   every plural form of a count-governed key;
7. every declared screenshot surface is actually referenced by the metadata.

A key can also be carried as a named, reviewed exception via `LEGACY_CONTEXT_GAPS` in
`context.ts` — see **When a per-key entry is required** above. It's the only escape hatch,
it's self-verifying, and it's empty today.

## Translation coverage — the ratchet (AQU-2740)

A key a locale leaves out falls back to English (`translate.ts`), which keeps the UI
working and hid the problem for months: nothing ever made a translation land. Locale
catalogs only grew when someone ran a sweep, so every feature that added English shipped in
English everywhere else. On 2026-11-19, 40% of the Chinese UI (4,059 of 10,218 keys) was
English, and the locales swept most recently in late October were already 1,650 keys behind.
A partner (ETEN) asked how often the Chinese UI is updated after a release; the honest answer
was "whenever someone remembers".

So the catalogs now have the same kind of ratchet as `eslint-suppressions.json`:

- **`translation-baseline.json`** lists, per key, the locales still allowed to fall back. It
  is the backlog as it stood when the ratchet landed, plus anything deliberately kept in
  English. It is keyed by message key, one key per line, so branches touching different keys
  merge cleanly.
- **Every key outside it must be translated, against its current English, in every locale.**
  A gap is either *untranslated* (no value) or *stale* (`source-hashes.json` says the
  translation was made against English that has since changed). Rewording a string counts
  the same as adding one, because a translator has to see it.
- **It only shrinks.** `pnpm i18n:import` and `i18n:import-todo` prune the entries they fill,
  so a backlog sweep needs no extra step. A baseline entry that is no longer a gap fails
  `pnpm i18n:coverage` (`pnpm i18n:baseline` prunes it, and the fill job runs that), so
  nothing can quietly slip back to English. Growing it takes an explicit command (below).

Keys are checked whole. A plural key with a current translation passes even if a locale's
extra plural category is missing; `selectPluralForm` falls back within the key, and `pnpm
i18n:todo` still lists the leaf.

`pnpm i18n:coverage` runs the comparison. The failure names each key, its locales, and the
fix.

### Who translates: the fill job (AQU-2792)

For its first day the ratchet was a check on every pull request: `pnpm i18n:check` and
`coverage.test.ts` failed a branch that added English without all 18 translations. In 17
hours it failed 21 `lint` jobs, about 16 of them on pull requests that had not added the
strings. One pull request merged without its translations and every open one went red. It
also put 18 catalogs, the hash sidecar and the baseline into every feature diff, which is
where the catalog merge conflicts came from.

So a pull request no longer translates, and no pull request check reads translation
coverage (`docs/decisions/0021-translations-are-filled-after-the-merge.md`):

- **A branch adds English and its context notes.** `pnpm i18n:check` (CI's lint job) still
  fails on a missing context note, a retired word, or a catalog key English lacks. It prints
  how many strings are waiting for a translation and passes.
- **`.github/workflows/i18n-fill.yml` translates after the merge.** A push to `dev` that
  changes English starts it within seconds. It runs `pnpm i18n:fill`: `pnpm i18n:todo --new`
  writes the packets, a model translates them, `pnpm i18n:import-todo` writes the catalogs.
  The result lands as one pull request that holds only generated catalog files and merges
  itself when the required preview build has passed. A nightly run retries what a failed
  run left.
- **`pnpm i18n:coverage` is the last step of that job**, so the job is red while any string
  outside the baseline is still English.

What the model's answer must pass before it is imported is in
`scripts/lib/i18n-fill.ts`: every `{placeholder}` kept and none invented, the locale's own
script, and no more than a few strings handed back unchanged. A string that fails twice is
left in English, listed in the pull request, and tried again by the next run. A string the
model returns unchanged (a product name, a format) is recorded in the baseline for that
locale, and the pull request lists it under "Kept in English".

The translations land as unreviewed machine drafts, the same as every catalog today. A
native-speaker review replaces them through the same import.

### Translating by hand

Still possible, and what a review or a backlog sweep does:

```bash
pnpm i18n:todo --new        # i18n-todo/<locale>.todo.json: what the baseline does not allow
# fill every value in each packet, using <locale>.todo.notes.json for context
pnpm i18n:import-todo       # imports every packet; prunes nothing it did not fill
pnpm i18n:coverage
```

Or run the fill yourself with a model key (the variables are at the top of
`scripts/i18n-fill.ts`): `pnpm i18n:fill`, or `pnpm i18n:fill --dry-run` to read the filled
packets without importing them. `--locale <code>` (repeatable) narrows a run to the locales
it names.

#### A review by a fluent speaker

`pnpm i18n:todo` lists only what is still English, so it cannot show a reviewer a
translation that is wrong. The review file does: every string of one locale with its
English, what the locale ships now, and the context note. A project lead runs two commands;
the reviewer needs a spreadsheet and nothing else.

1. **Export.** `pnpm i18n:review zh-Hant` writes `i18n-review/zh-Hant.review.csv`
   (gitignored), one row per string in catalog order. A counted string is one row per plural
   form the language has (`search.resultCount#one`). The `status` column says `translated`,
   `untranslated` (the cell is empty and the app shows English) or `stale` (the English was
   reworded after the translation was made).
2. **Send the file to the reviewer.** It opens in Excel, Numbers and Google Sheets. The
   reviewer types over the `translation` column, correcting a wrong cell or filling an empty
   one, and saves it as CSV again ("CSV UTF-8" in Excel). Filtering on `status` finds the
   empty and stale rows.
3. **Import and open a pull request.** On a branch from current `dev`, run
   `pnpm i18n:import-review zh-Hant <file>`. It lists every row it did not import, by key,
   with the reason, then writes the catalog, the source hashes and the baseline through the
   same merge as `pnpm i18n:import`. The pull request holds those generated files and nothing
   else, like the one the fill job opens. Send the refused rows back to the reviewer.

What the reviewer must not change:

- **The `key` column**, the `ref` column and the header row. A row whose key the import does
  not know is skipped. `english`, `status` and `context` are there to read, and an edit to
  them changes nothing in the app.
- **Anything in braces.** The app replaces `{count}` with a value, so it has to appear in
  the translation exactly as it does in the English, wherever the grammar wants it. A row
  that renames, drops or adds one is refused. One form of a counted string may leave
  `{count}` out.
- **An apostrophe in front of `+`, `-`, `=` or `@`** at the start of a cell. It stops the
  spreadsheet from running the cell as a formula, and the import takes it off.

What the import does with a row (`scripts/lib/i18n-review.ts::planReviewImport`):

- Only a cell the reviewer changed is imported. `ref` records the row as it was exported, so
  a translation that the fill job or another review updated in the meantime stays as it
  ships. A file that comes back late cannot put old text back.
- An emptied cell deletes nothing, and a cell typed as the English is not a translation.
  Both are listed and skipped.
- A correction made against English that has since been reworded is refused. Export again
  and review that row against the new English.
- Line endings and the space at either end of a cell are not changes. A translation takes
  the English's own leading and trailing space, as the fill writes it.
- The file is CSV with a byte-order mark, which is what makes Excel read and save it as
  UTF-8. A file saved in another encoding is refused whole. Semicolons or tabs between the
  columns are read too.

### Translating the backlog

The baseline was written with every string that was untranslated on the day, and the fill
after a merge leaves those alone. `--backlog` is the sweep that translates them: the packet
is written without `--new`, so it is everything a locale still shows in English or has out
of date, and the rest of the run is the same.

```bash
gh workflow run i18n-fill.yml -f backlog=true -f locales="zh-Hant zh-Hans"   # on dev, lands as a pull request
pnpm i18n:fill --backlog --locale zh-Hant --locale zh-Hans                  # the same, here, with a model key
```

Leave the locales out for every locale. A locale's backlog is over a hundred model requests,
so nothing starts this run but a person. A string it could not translate stays in the
baseline, where the nightly retry does not look: run the backlog again for it.

A packet is seeded with English, and the importer treats a value still equal to English as
skipped, so a packet you didn't fill is a no-op. Translate each locale on its own terms; the
variety notes at the top of `src/lib/i18n/locales.ts` and
`docs/swarm/I18N-TRANSLATION-PROVENANCE.md` say what each locale's catalog is written in,
and `scripts/lib/i18n-fill.ts::LOCALE_BRIEFS` is the same statement as the model reads it.
Do not derive one locale from another (Malay from Indonesian, Traditional from Simplified
Chinese).

### When the baseline may grow

- **A string that reads the same in every language** (a product name, a format, a label a
  partner's brief keeps in English): `pnpm i18n:baseline --allow <key>… [--locale <code>…]`.
  Nothing else can record "deliberately English", because the importer drops a value equal
  to English.
- **A wholesale reset**: `pnpm i18n:baseline --rebuild` allows every current gap. It belongs
  in a commit of its own that says why. Never use it to make a check pass.

### How often each locale is updated

New and reworded strings are translated within minutes of reaching `dev`. Release cuts start
hourly, so a release usually carries its own strings translated; one cut between a merge and
its fill ships those strings in English until the next release. The backlog in the baseline
shrinks whenever someone runs a sweep, by hand or with `--backlog` ("Translating the
backlog", above): `pnpm
i18n:todo --locale <code>` lists every string a locale still shows in English, with the English
and the context note. That file is also the answer when a partner asks which strings still
need translating.

## Dogfooding: the catalog is an Aquilla project

Aquilla's own localization runs through Aquilla. The context metadata is what makes it
work — imported cells carry real context instead of a bare JSON path, so both human
translators and the translation agent see what each string does.

```
                pnpm i18n:export
en.ts + context.ts ─────────────▶ <loc>.catalog.json ─import──▶  Aquilla project
                                  en.context.json                (one cell per key, or
                                  <loc>.notes.json                per plural category,
                                                                  context attached)
                                                                        │
                                                                   translate
                                                                (human or agent,
                                                                 with QA / health /
                                                                 completion tooling)
                                                                        │
messages/<locale>.ts  ◀──pnpm i18n:import──  translated.json  ◀──export──┘
        │
        └─▶ CATALOGS → I18nProvider → LanguageSwitcher
```

```bash
pnpm i18n:check                                   # lint the sidecar
pnpm i18n:coverage                                # is every locale translated outside the baseline
pnpm i18n:fill                                    # translate what is not, with a model
pnpm i18n:export [outDir]                         # default: i18n-export/ (gitignored)
pnpm i18n:import th i18n-export/th.translated.json # regenerates messages/th.ts
```

`i18n:export` writes `en.context.json` plus a `<locale>.catalog.json` and
`<locale>.notes.json` for every locale in `locales.ts`. The per-locale split exists for
plurals: the number of cells a counted key needs is a property of the target language.

`en.notes.json` is the piece that does the work: message key → a flattened, standalone
context note, which is what lands on the imported cell and what the translation agent
receives in its prompt.

```
Surface: UI-language switcher in settings and the app chrome, which changes the language
  of the interface itself (not the language being translated in the project). …
String: Accessible description of a single option in the language switcher, naming the
  language that option selects.
Screenshot: Project settings — src/lib/i18n/screenshots/project-settings.png
In this screenshot: Settings surface, including the language switcher. Labels are form
  labels above or beside their control and have more room than nav or button text.
Placeholder {language}: Name of the target UI language, already written in that language's
  own script (its endonym) — e.g. 'ไทย', 'العربية'. Do not translate the substituted value.
```

### Mechanics worth knowing

- **Path mapping.** `parsers/json-i18n.ts` addresses leaves by JSON path, and message keys
  contain dots, so `common.save` lives at `messages["common.save"]`. `catalogJsonPath()` /
  `messageKeyForPath()` are the only places that encoding is written down; keyed export
  matches cells to leaves by it, so they must agree with the parser exactly. A test asserts
  they do.
- **Partial catalogs are safe.** `exportJson` falls back to `cell.original` for an untouched
  cell, so a skipped string comes back as English. `parseTranslatedCatalog()` treats a value
  identical to the English source as **missing**, not translated — otherwise a locale would
  look complete when it isn't. Omitted keys fall back per key in `translate()`, so the app
  never renders a raw key.
- **Drifted keys don't break the import.** A key renamed in `en` after the file went to a
  translator is reported and skipped, not thrown on.
- **Generated locale modules.** `messages/<locale>.ts` are written by the CLI in
  base-catalog key order, so regenerating a locale produces a minimal diff. Don't hand-edit
  them.

## Related work

- **AQU-511** — the i18n framework this builds on.
- **AQU-510** — runtime error messages and AI prompt strings flow through the same pipeline
  once they're keyed.
