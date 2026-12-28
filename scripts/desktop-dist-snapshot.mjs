// AQU-2985: the desktop hot bundle is packaged from the build, not from the deploy.
//
// `deploy:aquilla:spa` builds `dist/`, then runs `retain-previous-assets.mjs`,
// which downloads the previous deploys' superseded chunks back into
// `dist/assets/` so a tab open across the deploy keeps working (AQU-1405).
// `deploy:aquilla` then published the desktop hot bundle by tarring that same
// `dist/` — so every desktop archive carried a day of historical browser chunks
// that no shell can ever load. One sampled archive was about 52 MB where the
// build itself was about 23 MB.
//
// The shell extracts one immutable tree and navigates it from disk
// (src-tauri/src/hot_bundle/serve.rs); it never asks for an old hashed chunk.
// So the archive's tree is taken here, straight off the build, *before*
// retention touches `dist/`. Browser retention itself is unchanged: it still
// runs against `dist/` and still publishes `asset-manifest.json`.
//
// The snapshot is written once and then read-only. Its report records the exact
// file list, which `desktop-bundle-publish.ts` checks the archive against, so a
// tree that was mutated after the snapshot — or an archive that lost a lazy
// chunk — fails the publish instead of shipping.
//
// Usage: node scripts/desktop-dist-snapshot.mjs <dist-dir> [out-dir]

import { cpSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

/** Where the pre-retention copy of the build lands, relative to the repo root. */
export const DESKTOP_DIST_DIR = "dist-desktop"

export const SNAPSHOT_SCHEMA_VERSION = 1

/** The report sits beside the tree, never inside it — a file in the tree would be archived. */
export function reportPathFor(outDir) {
  return `${path.resolve(outDir)}.report.json`
}

/**
 * Every archivable entry under `dir`, as published paths ("assets/app-chunk-x.js").
 *
 * Anything that is not a directory counts, symlinks included: `tar` stores a
 * symlink as its own member, so excluding them here would make the archive look
 * like it had extra files.
 */
export function treeFiles(dir) {
  const root = path.resolve(dir)
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true, recursive: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => !entry.isDirectory())
    // `parentPath` on Node >= 20.12; `path` is its deprecated alias on older ones.
    .map((entry) => path.relative(root, path.resolve(entry.parentPath ?? entry.path ?? root, entry.name)))
    .map((relative) => relative.split(path.sep).join("/"))
    .sort()
}

/** File count and total uncompressed bytes of a tree, for the deploy log and the report. */
export function treeSummary(dir) {
  const root = path.resolve(dir)
  const files = treeFiles(root)
  let bytes = 0
  for (const file of files) {
    try {
      bytes += statSync(path.resolve(root, file)).size
    } catch {
      // A symlink to nothing has no size of its own; it is still a member.
    }
  }
  return { fileCount: files.length, bytes, files }
}

/**
 * Member paths from `tar -tzf`. Directory entries end in "/" and are dropped;
 * `tarArgs` archives `.` from inside the tree, so members arrive as "./x".
 */
export function parseTarMembers(stdout) {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.endsWith("/"))
    .map((line) => (line.startsWith("./") ? line.slice(2) : line))
    .filter((line) => line.length > 0)
    .sort()
}

/**
 * What the archive owes the tree, and what it carries that the tree does not.
 *
 * `missing` is the regression this guards: a lazy route's chunk left out of the
 * archive is invisible to a browser check, because the SPA fallback answers that
 * URL with index.html and status 200. Comparing member lists cannot be fooled
 * that way. `extra` is the AQU-2985 bug itself — a historical browser chunk that
 * retention put in `dist/` after the snapshot.
 */
export function compareTreeToArchive({ files, members }) {
  const inArchive = new Set(members)
  const inTree = new Set(files)
  const missing = files.filter((file) => !inArchive.has(file))
  const extra = members.filter((member) => !inTree.has(member))
  return { missing, extra, ok: missing.length === 0 && extra.length === 0 }
}

/**
 * Copy the built tree aside before retention runs and record what it held.
 * Returns the report. A stale snapshot is removed first, so a failed earlier
 * deploy cannot leak files into this archive.
 */
export function snapshotDesktopDist({ distDir, outDir = DESKTOP_DIST_DIR, now = new Date(), log = console }) {
  const source = path.resolve(distDir)
  const target = path.resolve(outDir)
  if (!statSync(path.join(source, "index.html"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`${source}/index.html does not exist; build the SPA before snapshotting it`)
  }
  if (target === source) throw new Error("the snapshot must not overwrite the build it copies")

  rmSync(target, { recursive: true, force: true })
  mkdirSync(path.dirname(target), { recursive: true })
  // `dereference: false` keeps a symlink a symlink, matching what tar stores.
  cpSync(source, target, { recursive: true, dereference: false })

  const { fileCount, bytes, files } = treeSummary(target)
  const report = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    generatedAt: now.toISOString(),
    source: path.relative(process.cwd(), source) || ".",
    snapshot: path.relative(process.cwd(), target) || ".",
    fileCount,
    bytes,
    files,
  }
  writeFileSync(reportPathFor(target), `${JSON.stringify(report, null, 2)}\n`)
  log.log?.(
    `[desktop-dist-snapshot] ${fileCount} files, ${bytes} bytes copied from ${report.source} to ${report.snapshot} `
      + "before browser retention",
  )
  return report
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href

if (isEntrypoint) {
  const [distDir = "dist", outDir = DESKTOP_DIST_DIR] = process.argv.slice(2)
  try {
    snapshotDesktopDist({ distDir, outDir })
  } catch (error) {
    // Unlike retention, this one is fatal: publishing the desktop bundle from a
    // retention-polluted dist/ is the bug, so a missing snapshot must stop the
    // chain rather than silently fall back to it.
    console.error(
      `[desktop-dist-snapshot] failed: ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exit(1)
  }
}
