// Locale catalog keys on the release line: which keys a pick added, which
// of them have no English source there, and the text of the two edits the
// cut makes for them (docs/decisions/0014-direct-dev-commits-on-the-release-line.md).
//
// Why this exists. A locale catalog is typed against the English keys
// (`Catalog` in src/lib/i18n/messages/en.ts), so a catalog key whose English
// string is not on the branch is a compile error, TS2353, in every locale.
// English arrives in a PR and its translations in a later catalog-only
// commit (decision 0021), and the cut picks around a held PR. On 2026-12-11
// the held PR was #2360 and the catalog commit 07baa5987, and
// release/2026/12/11-09 failed its build in all 18 catalogs.
//
// Everything here is text in, text out: release-cut.mjs does the git and
// the files, release-plan.mjs reads the marker. Node built-ins only, and
// none of them needed. The line shapes are the ones the generators write;
// release-catalog-keys.test.ts runs both readers over the committed tree
// and fails when a namespace or a catalog grows a shape they cannot read.

// Where the English strings are authored: one module per namespace, each a
// `defineNamespace({ keys: { … }, context: { … }, surfaces: [ … ] })`.
export const ENGLISH_SOURCE_DIR = "src/lib/i18n/namespaces"

const CATALOG_MODULE = /^src\/lib\/i18n\/messages\/(?!(?:en|index|all)\.ts$)[A-Za-z-]+\.ts$/

/** A generated locale catalog module: `messages/<locale>.ts`, never en.ts, index.ts or all.ts. */
export function isLocaleCatalogModule(file) {
  return CATALOG_MODULE.test(file)
}

// A namespace's own strings are quoted keys at four spaces: the entries of
// its `keys: { … }` block, or of the `const KEYS = { … }` one module hands
// to `keys:` instead. `context.keys` repeats the same keys two spaces
// deeper, a notes table sits two spaces shallower, and a plural's forms are
// unquoted, so none of those is read as a key. A message key is namespaced
// (`area.thing`), which is what tells it from the quoted `"description":`
// of a context note written as JSON at the same depth.
const ENGLISH_ENTRY = /^ {4}("(?:[^"\\]|\\.)+"):/

/** The key an English namespace line defines, or undefined. */
export function englishEntryKey(line) {
  const match = ENGLISH_ENTRY.exec(line)
  if (!match) return undefined
  const key = JSON.parse(match[1])
  return key.includes(".") ? key : undefined
}

/** The message keys one namespace module defines. */
export function englishKeysIn(text) {
  return text.split("\n").map(englishEntryKey).filter((key) => key !== undefined)
}

// renderCatalogModule() (src/lib/i18n/catalog-export.ts) writes one
// `  "key": <JSON value>,` per line; locale-catalog-shape.mjs holds the fill
// job's catalogs to the same shape.
const CATALOG_ENTRY = /^ {2}("(?:[^"\\]|\\.)*"): .*,$/

/** The key a catalog line carries, or undefined for a line that is not an entry. */
export function catalogEntryKey(line) {
  const match = CATALOG_ENTRY.exec(line)
  return match ? JSON.parse(match[1]) : undefined
}

/** Every key a catalog module carries, in file order. */
export function catalogKeysIn(text) {
  return text.split("\n").map(catalogEntryKey).filter((key) => key !== undefined)
}

/**
 * The catalog keys a commit added or rewrote, per file, read off
 * `git diff -U0 <parent> <commit> -- <catalog modules>`.
 */
export function addedCatalogKeys(diff) {
  const added = new Map()
  let file
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line.startsWith("+++ b/") ? line.slice(6) : undefined
      continue
    }
    if (file === undefined || !line.startsWith("+")) continue
    const key = catalogEntryKey(line.slice(1))
    if (key === undefined) continue
    if (!added.has(file)) added.set(file, [])
    added.get(file).push(key)
  }
  return added
}

/** The English keys a commit added, read off `git diff -U0 <parent> <commit> -- src/lib/i18n/namespaces`. */
export function addedEnglishKeys(diff) {
  return diff
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => englishEntryKey(line.slice(1)))
    .filter((key) => key !== undefined)
}

/** `text` without the entry lines of `keys`. Every other line is kept as it is. */
export function dropCatalogKeys(text, keys) {
  const drop = new Set(keys)
  return text
    .split("\n")
    .filter((line) => !drop.has(catalogEntryKey(line)))
    .join("\n")
}

/**
 * `ours` with the entries `theirs` has for `keys`, each put after the
 * nearest entry above it in `theirs` that `ours` keeps (every key outside
 * `keys`), which is the order the importer writes (English key order).
 * When `ours` already carries a key from an earlier PR at a different
 * position or with an older translation (e.g. a feature PR that added an
 * initial entry before a fill PR moved or reworded it), `theirs`'s entry
 * replaces it in `theirs`'s position so the key is never written twice.
 * A key `ours` already carries identically in the same position, or one
 * `theirs` lacks, is left alone. `restored` lists what changed.
 */
export function restoreCatalogKeys(ours, theirs, keys) {
  const wanted = new Set(keys)
  const toPlace = new Set()
  for (const line of theirs.split("\n")) {
    const key = catalogEntryKey(line)
    if (key !== undefined && wanted.has(key)) toPlace.add(key)
  }
  if (!toPlace.size) return { text: ours, restored: [] }

  const stripped = dropCatalogKeys(ours, toPlace)
  const surviving = new Set(catalogKeysIn(stripped))

  // Record where each key in `toPlace` already sits in `ours` (relative to
  // surviving keys) so we only report keys whose text or position changed.
  const oursLine = new Map()
  const oursAnchor = new Map()
  const oursOrder = new Map()
  let prevSurviving
  for (const line of ours.split("\n")) {
    const key = catalogEntryKey(line)
    if (key === undefined) continue
    if (surviving.has(key)) {
      prevSurviving = key
    } else if (toPlace.has(key)) {
      oursLine.set(key, line)
      oursAnchor.set(key, prevSurviving)
      if (!oursOrder.has(prevSurviving)) oursOrder.set(prevSurviving, [])
      oursOrder.get(prevSurviving).push(key)
    }
  }

  // anchor key (undefined: before the first entry) → entry lines to put after it
  const after = new Map()
  const theirsOrder = new Map()
  const placed = []
  let anchor
  for (const line of theirs.split("\n")) {
    const key = catalogEntryKey(line)
    if (key === undefined) continue
    if (surviving.has(key)) {
      anchor = key
    } else if (toPlace.has(key)) {
      if (!after.has(anchor)) after.set(anchor, [])
      after.get(anchor).push(line)
      if (oursAnchor.get(key) === anchor) {
        if (!theirsOrder.has(anchor)) theirsOrder.set(anchor, [])
        theirsOrder.get(anchor).push(key)
      }
      placed.push({ key, line, anchor })
    }
  }

  const restored = []
  for (const { key, line, anchor: keyAnchor } of placed) {
    if (!oursLine.has(key) || oursLine.get(key) !== line || oursAnchor.get(key) !== keyAnchor) {
      restored.push(key)
      continue
    }
    const existingTheirs = theirsOrder.get(keyAnchor) ?? []
    const stayed = new Set(existingTheirs)
    const existingOurs = (oursOrder.get(keyAnchor) ?? []).filter((k) => stayed.has(k))
    if (existingOurs.indexOf(key) !== existingTheirs.indexOf(key)) restored.push(key)
  }
  if (!restored.length) return { text: ours, restored }

  const out = []
  for (const line of stripped.split("\n")) {
    // An empty catalog opens and closes on one line; it is opened up to take entries.
    if (/: Catalog = \{\}$/.test(line)) {
      out.push(line.slice(0, -1), ...(after.get(undefined) ?? []), "}")
      continue
    }
    out.push(line)
    if (/: Catalog = \{$/.test(line)) out.push(...(after.get(undefined) ?? []))
    const key = catalogEntryKey(line)
    if (key !== undefined && after.has(key)) out.push(...after.get(key))
  }
  return { text: out.join("\n"), restored }
}

// The line a pick made in part carries in place of -x's "(cherry picked
// from commit <sha>)". It is the whole record: the planner reads from it
// that the commit is not released yet, which keys are still owed, and which
// held entries (as entryLabel writes them: `#N`, or a direct commit's short
// sha) bring their English source. A key is a dotted identifier and never
// holds a space, a semicolon or a bracket (the test pins that), so the line
// needs no quoting.
const PARTIAL_PICK = /\(partially picked from commit ([0-9a-f]{40}); left out: ([^;)]+?)(?:; needs ([^;)]+))?\)/g

/** The marker line for a pick of `sha` that left `keys` out. */
export function partialPickLine(sha, keys, needs = []) {
  return `(partially picked from commit ${sha}; left out: ${keys.join(" ")}${needs.length ? `; needs ${needs.join(" ")}` : ""})`
}

/** Every partial-pick marker in a commit body. */
export function partialPicks(body) {
  return [...body.matchAll(PARTIAL_PICK)].map(([, sha, keys, needs]) => ({
    sha,
    keys: keys.split(" ").filter(Boolean),
    needs: (needs ?? "").split(" ").filter(Boolean),
  }))
}

// `needs` as a person reads it: a PR by number, a direct commit by short sha.
const needLabel = (need) => (need.startsWith("#") ? need : `direct commit ${need}`)
const NAMED_KEYS = 3

/**
 * Why a catalog pick is listed as held: how many keys were left out, the
 * first few by name, and the held entries their English source is in.
 */
export function catalogWaitReason(keys, needs = []) {
  const named = keys.slice(0, NAMED_KEYS).join(", ")
  const more = keys.length > NAMED_KEYS ? ` and ${keys.length - NAMED_KEYS} more` : ""
  const waits = needs.length ? `needs ${needs.map(needLabel).join(", ")}` : "needs a held PR"
  return `${keys.length} catalog key(s) left out until their English source is on the release line (${named}${more}); ${waits}`
}
