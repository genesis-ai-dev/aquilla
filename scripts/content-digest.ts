// AQU-2993: a deterministic content digest for the built frontend, so a
// metadata-only release stops looking like a new build.
//
// Two separate problems met in the same place. First, the build identity
// (`sha`, `branch`, `builtAt`) used to be `define`-substituted into the JS
// bundle, so a rebuild of identical source at a new commit changed the bytes of
// every chunk that mentioned it, which changed its content hash, which changed
// the filename its importers reference, which cascaded through the import graph
// — 161 changed files between 18.07 and 18.08 with no functional change in
// them. Build identity now rides the served document instead (the `aq-build-*`
// meta tags), which is also where a running tab should read its own identity
// from: the document it actually loaded, never a `version.json` published after
// it (src/lib/build-identity.ts).
//
// Second, `version.json` only carried `sha`, so the update poller had nothing
// to compare but the commit — and a commit always differs. It now also carries
// `contentHash`, a digest over the emitted output, and the poller compares that
// when both sides have one (src/hooks/useUpdateCheck.ts).
//
// The digest must be stable across metadata-only rebuilds and must move for any
// real change, including a change to `index.html` — which is the file the
// digest itself is stamped into. That circularity is resolved by hashing
// `index.html` with the build-identity meta values blanked out
// (`normalizeIndexHtml`): the branding, the script tags and the inline theme
// script are all still covered, the commit and the digest are not.

import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
// The tag names and the placeholder are the contract between this script and
// the running app, so they are declared once, next to the reader.
import { BUILD_META_NAMES, CONTENT_HASH_PLACEHOLDER } from "../src/lib/build-identity.ts"

export { BUILD_META_NAMES, CONTENT_HASH_PLACEHOLDER }

/** The document itself, and the file the digest is published in. */
export const INDEX_HTML = "index.html"
export const VERSION_JSON = "version.json"

/**
 * Metadata, not content: `version.json` exists to say which commit this is, so
 * including it in the digest would guarantee the digest changes every release.
 */
const DIGEST_EXCLUDED = new Set([VERSION_JSON])

/** Build identity for one release, as `version.json` publishes it. */
export type BuildIdentityFields = {
  sha: string
  branch: string
  builtAt: string
}

export type VersionManifest = BuildIdentityFields & {
  /** sha-256 over the emitted output; absent on builds older than AQU-2993. */
  contentHash: string
}

function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex")
}

/**
 * `index.html` with every build-identity meta value blanked, so two builds of
 * the same source at different commits hash identically while any other edit to
 * the document still moves the digest.
 */
export function normalizeIndexHtml(html: string): string {
  let normalized = html
  for (const name of Object.values(BUILD_META_NAMES)) {
    normalized = normalized.replace(
      new RegExp(`(<meta\\s+name="${name}"\\s+content=")[^"]*(")`, "g"),
      "$1$2",
    )
  }
  return normalized
}

/** One emitted file, keyed by its path relative to the output directory. */
export type DigestEntry = { path: string; bytes: Uint8Array }

/**
 * Digest over the emitted output: a sha-256 of one line per file, `<path>
 * <sha-256 of its bytes>`, sorted by path. Hashing the paths as well as the
 * bytes is what makes a deleted, renamed or added file move the digest; sorting
 * them is what keeps it independent of directory-read order. Paths are relative
 * to the output directory, so building into a different one does not change it.
 */
export function computeContentDigest(entries: DigestEntry[]): string {
  const lines = entries
    .filter((entry) => !DIGEST_EXCLUDED.has(entry.path))
    .map((entry) => {
      const bytes =
        entry.path === INDEX_HTML
          ? Buffer.from(normalizeIndexHtml(Buffer.from(entry.bytes).toString("utf8")), "utf8")
          : entry.bytes
      return `${entry.path} ${sha256(bytes)}`
    })
    .sort()
  return sha256(`${lines.join("\n")}\n`)
}

/** Every file under `dir`, with POSIX-separated paths relative to it. */
export function readOutputEntries(dir: string): DigestEntry[] {
  const entries: DigestEntry[] = []
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const absolute = join(current, entry.name)
      if (entry.isDirectory()) {
        walk(absolute)
        continue
      }
      entries.push({
        path: relative(dir, absolute).replaceAll("\\", "/"),
        bytes: readFileSync(absolute),
      })
    }
  }
  walk(dir)
  return entries
}

/**
 * Write `version.json` and stamp the digest into the served document.
 *
 * Runs after the bundle is on disk, because the digest covers what is on disk.
 * `sha`/`branch`/`builtAt` stay in `version.json` exactly as before — the tag
 * script, the adversarial runner and any other reader that only knows about
 * `sha` keep working unchanged (`scripts/tag-release.test.ts`).
 */
export function stampContentDigest(outDir: string, identity: BuildIdentityFields): VersionManifest {
  const contentHash = computeContentDigest(readOutputEntries(outDir))
  const manifest: VersionManifest = { ...identity, contentHash }
  writeFileSync(join(outDir, VERSION_JSON), JSON.stringify(manifest))

  const indexPath = join(outDir, INDEX_HTML)
  if (existsSync(indexPath)) {
    const html = readFileSync(indexPath, "utf8")
    writeFileSync(indexPath, html.replaceAll(CONTENT_HASH_PLACEHOLDER, contentHash))
  }
  return manifest
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

/**
 * The build-identity meta tags, as literal markup.
 *
 * Written by hand rather than handed to Vite's `tags` injection so the markup
 * is exactly what `normalizeIndexHtml` expects to blank — a serializer that
 * reordered the attributes would leave the digest quietly moving on every
 * commit again. A branch name with a quote in it is escaped, so an unusual
 * branch cannot break out of the attribute.
 */
export function renderBuildIdentityMeta(
  identity: BuildIdentityFields,
  { contentHash = true }: { contentHash?: boolean } = {},
): string {
  const values: [string, string][] = [
    [BUILD_META_NAMES.sha, identity.sha],
    [BUILD_META_NAMES.branch, identity.branch],
    [BUILD_META_NAMES.builtAt, identity.builtAt],
  ]
  // Dev has no bundle to digest, so the placeholder would never be replaced.
  if (contentHash) values.push([BUILD_META_NAMES.contentHash, CONTENT_HASH_PLACEHOLDER])
  return values
    .map(([name, content]) => `<meta name="${name}" content="${escapeAttribute(content)}" />`)
    .join("\n    ")
}

/** Put those tags in the served document, immediately before `</head>`. */
export function injectBuildIdentityMeta(
  html: string,
  identity: BuildIdentityFields,
  options: { contentHash?: boolean } = {},
): string {
  const block = `    ${renderBuildIdentityMeta(identity, options)}\n  `
  return html.includes("</head>") ? html.replace("</head>", () => `${block}</head>`) : `${html}\n${block}`
}
