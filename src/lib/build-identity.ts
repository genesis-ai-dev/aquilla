/**
 * AQU-2993 — the running build's identity, read off the document it was served
 * as.
 *
 * It used to be `define`-substituted into the bundle by vite.config.ts, which
 * had two costs. The visible one: a rebuild of identical source at a new commit
 * changed the bytes of every chunk that mentioned the sha, so its content hash
 * changed, so the filename its importers referenced changed, and the rename
 * cascaded — a release with no functional change in it rewrote 161 files and
 * made every open tab fetch them again. The quieter one: the value a tab
 * reports has to be the value of the build it is *running*, and the only
 * artefact that is guaranteed to belong to that build is the document the tab
 * loaded — not `version.json`, which is re-fetched every minute and starts
 * describing the next release the moment it is deployed.
 *
 * So the build stamps `aq-build-sha` / `aq-build-branch` / `aq-build-at` into
 * `index.html`, plus `aq-content-hash`: a digest over the emitted output
 * (scripts/content-digest.ts). The digest is what `useUpdateCheck` compares, so
 * a metadata-only release prompts nobody.
 *
 * Values are read once and pinned. A document cannot change its own meta tags
 * out from under the app, and pinning makes "the running build" a single fact
 * rather than something each caller re-derives.
 */

/** `name` of each meta tag carrying build identity in the served document. */
export const BUILD_META_NAMES = {
  sha: "aq-build-sha",
  branch: "aq-build-branch",
  builtAt: "aq-build-at",
  contentHash: "aq-content-hash",
} as const

/**
 * Stands in for the digest in `index.html` until the build knows it. Dev builds
 * never emit the tag at all, so this only ever reaches a reader if a build
 * failed to stamp — in which case it is not a valid digest and the poller falls
 * back to the sha comparison.
 */
export const CONTENT_HASH_PLACEHOLDER = "__AQ_CONTENT_HASH__"

/** Shown when a value is absent — honest, where a blank would read as a bug. */
export const UNKNOWN_BUILD = "unknown"

/** A stamped digest is a lowercase sha-256. Anything else is not one. */
const CONTENT_HASH_PATTERN = /^[0-9a-f]{64}$/

export type ServedBuildIdentity = {
  sha: string
  branch: string
  /** ISO-8601 instant of the build's commit; "" when unstamped. */
  builtAt: string
  /** The digest over this build's output, or null when there isn't a valid one. */
  contentHash: string | null
}

/**
 * A digest, or null for a missing, placeholder or malformed one. Builds from
 * before AQU-2993 publish no digest at all, and nothing about them should
 * change: a null here is what sends `useUpdateCheck` back to comparing shas.
 */
export function parseContentHash(raw: string | null | undefined): string | null {
  const value = raw?.trim() ?? ""
  return CONTENT_HASH_PATTERN.test(value) ? value : null
}

/**
 * Just enough of a document to read a meta tag out of. Typed structurally
 * because scripts/content-digest.ts imports the tag names from this module, and
 * the build-script tsconfig has no DOM lib to name `Document` from.
 */
export type MetaSource = {
  querySelector(selector: string): { getAttribute(name: string): string | null } | null
}

function currentDocument(): MetaSource | undefined {
  return (globalThis as { document?: MetaSource }).document
}

function readMeta(doc: MetaSource | undefined, name: string): string {
  return doc?.querySelector(`meta[name="${name}"]`)?.getAttribute("content")?.trim() ?? ""
}

/** Read identity straight from a document, without consulting the pinned value. */
export function readServedBuildIdentity(
  doc: MetaSource | undefined = currentDocument(),
): ServedBuildIdentity {
  return {
    sha: readMeta(doc, BUILD_META_NAMES.sha) || UNKNOWN_BUILD,
    branch: readMeta(doc, BUILD_META_NAMES.branch) || UNKNOWN_BUILD,
    builtAt: readMeta(doc, BUILD_META_NAMES.builtAt),
    contentHash: parseContentHash(readMeta(doc, BUILD_META_NAMES.contentHash)),
  }
}

let pinned: ServedBuildIdentity | null = null

/** The running build, pinned to the document this tab was served. */
export function servedBuildIdentity(): ServedBuildIdentity {
  pinned ??= readServedBuildIdentity()
  return pinned
}

/** Test seam: forget the pinned value so the next read sees the test's document. */
export function __resetServedBuildIdentityForTests(): void {
  pinned = null
}
