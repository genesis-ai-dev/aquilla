/** Where the English strings are authored, one module per namespace. */
export const ENGLISH_SOURCE_DIR: string

/** A generated locale catalog module: `messages/<locale>.ts`, never en.ts, index.ts or all.ts. */
export function isLocaleCatalogModule(file: string): boolean

/** The message key an English namespace line defines, or undefined. */
export function englishEntryKey(line: string): string | undefined

/** The message keys one namespace module defines. */
export function englishKeysIn(text: string): string[]

/** The key a catalog line carries, or undefined for a line that is not an entry. */
export function catalogEntryKey(line: string): string | undefined

/** Every key a catalog module carries, in file order. */
export function catalogKeysIn(text: string): string[]

/** The catalog keys a commit added or rewrote, per file, read off a `git diff -U0` of catalog modules. */
export function addedCatalogKeys(diff: string): Map<string, string[]>

/** The English keys a commit added, read off a `git diff -U0` of the namespace modules. */
export function addedEnglishKeys(diff: string): string[]

/** `text` without the entry lines of `keys`. */
export function dropCatalogKeys(text: string, keys: Iterable<string>): string

/**
 * `ours` with the entries `theirs` has for `keys`, each after the nearest
 * entry above it in `theirs` that `ours` also has. `restored` lists what
 * went in; a key `ours` already carries, or `theirs` lacks, is not in it.
 */
export function restoreCatalogKeys(ours: string, theirs: string, keys: Iterable<string>): { text: string; restored: string[] }

/** What a pick made in part still owes: the keys left out, and the held entries (`#N`, or a short sha) their English source is in. */
export interface LeftOut {
  keys: string[]
  needs: string[]
}

/** The line a pick made in part carries in place of `(cherry picked from commit <sha>)`. */
export function partialPickLine(sha: string, keys: string[], needs?: string[]): string

/** Every partial-pick marker in a commit body. */
export function partialPicks(body: string): (LeftOut & { sha: string })[]

/** The held-line reason of a catalog pick with keys left out: the count, the first few keys, and what they need. */
export function catalogWaitReason(keys: string[], needs?: string[]): string
