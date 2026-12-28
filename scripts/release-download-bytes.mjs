// AQU-2994: what a release actually makes a browser download, measured in bytes.
//
// The question this answers is not "how big is the build" — `dist/` is about
// 23 MB and always was. It is "how much of it does a returning tab have to
// fetch again", because every asset URL is immutable and hashed: a file whose
// bytes are unchanged but whose NAME changed is a full re-download, and a file
// that only changed because it mentions a renamed sibling is too.
//
// Measured locally on 18 December (the numbers in the ticket): rebuilding with
// new build metadata changed zero JavaScript bytes; editing one editor test
// identifier changed 2,902,877 individually gzipped script bytes; editing one
// French string changed 3,637,331. Those are whole-tree estimates, so this
// script reports the two kinds of number apart and never mixes them:
//
//   * `exact`      — byte-for-byte content comparison of two output trees.
//                    This is the number to trust.
//   * `referenceOnly` — of the files that changed, how many match a baseline
//                    file once hashed references inside them are normalized.
//                    A DIAGNOSTIC ESTIMATE of how much of the churn is pure
//                    reference cascade. Nothing is remapped, and this is never
//                    subtracted from the exact figures.
//
// Two hard rules:
//
//   1. **Never rewrite production assets.** This script only reads. The report
//      is written outside both trees (a file inside `dist/` would ship, and
//      would land in the desktop archive — AQU-2985).
//   2. **The baseline lives outside the build's input tree.** Tailwind v4
//      detects its own sources, and in an exported source snapshot with no git
//      ignore rules a baseline kept inside the tree got scanned: the second
//      build picked up 7,550 extra CSS bytes of class names from the first
//      build's output, so two identical inputs "differed". Keeping the baseline
//      outside the tree restored identical content across differing timestamps,
//      branches and commits. `assertBaselineOutsideInputTree` enforces it
//      rather than trusting the caller to remember.
//
// A small edit downloading under 1 MB is a target, never a correctness
// constraint — this script reports and, with `--metadata-only`, gates exactly
// one thing: that a metadata-only rebuild ships zero changed executable bytes.
//
// Usage:
//   node scripts/release-download-bytes.mjs --candidate dist --baseline "$RUNNER_TEMP/baseline-dist" \
//     [--report out.json] [--summary "$GITHUB_STEP_SUMMARY"] [--metadata-only] [--input-root .]

import { createHash } from "node:crypto"
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { gzipSync } from "node:zlib"

export const REPORT_SCHEMA_VERSION = 1

/**
 * Gzip level 9, fixed, so two runs of this script are comparable to each other.
 * The CDN serves brotli, so these bytes are a consistent proxy for transfer
 * size and not a prediction of it. Comparisons between runs are the point.
 */
const GZIP_LEVEL = 9

/**
 * Executable bytes — what the metadata-only gate is about. A changed `.js` or
 * `.wasm` means the shipped program differs; a changed `index.html` or
 * `version.json` is build identity, which is SUPPOSED to differ per release
 * (AQU-2993). CSS is not executable but is not metadata either, so it is
 * reported and left out of the gate.
 */
export const EXECUTABLE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".wasm"])

/** Files a metadata-only rebuild is allowed to change: build identity, nothing else. */
export const METADATA_PATHS = new Set(["index.html", "version.json"])

export function isExecutableAsset(relativePath) {
  return EXECUTABLE_EXTENSIONS.has(path.extname(relativePath).toLowerCase())
}

/**
 * Every file under `dir`, as published paths ("assets/app-chunk-x.js").
 *
 * A missing directory yields `[]` rather than throwing: an incomplete baseline
 * is a real CI state (first run on a branch, expired artifact) and the report
 * says so explicitly instead of the script dying.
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

export function gzipBytes(buffer) {
  return gzipSync(buffer, { level: GZIP_LEVEL }).byteLength
}

export function hashBytes(buffer) {
  return createHash("sha256").update(buffer).digest("hex")
}

/**
 * Content-hash segments in asset filenames, as Vite emits them:
 * `app-chunk-D4ff_2a.js`, `index.Bk19xQ.css`. Eight or more of Vite's base64url
 * alphabet after a `-` or `.`, immediately before a known asset extension.
 */
const HASHED_REFERENCE = /([.-])[A-Za-z0-9_-]{8,}(\.(?:js|mjs|cjs|css|wasm|woff2?|ttf|otf|png|jpe?g|svg|webp|avif|map))/g

/**
 * The same bytes with every hashed asset reference replaced by a placeholder.
 *
 * Used ONLY for the reference-only estimate: two chunks whose normalized form
 * matches differ solely in the names of the siblings they import. Normalizing
 * cannot prove they are interchangeable — a real edit can coincide with a
 * reference change — which is why the result is labelled an estimate and the
 * bytes are never remapped or subtracted.
 */
export function normalizeHashedReferences(buffer) {
  return Buffer.from(buffer.toString("latin1").replace(HASHED_REFERENCE, "$1<hash>$2"), "latin1")
}

/**
 * Read a tree into `{ path -> { bytes, gzip, sha, normalizedSha, unreadable } }`.
 *
 * A file that cannot be read (truncated artifact, a symlink to nothing, a
 * permission fault) is recorded as `unreadable` rather than skipped. Skipping
 * would quietly shrink the measured download; the report instead marks the
 * tree incomplete, and an incomplete tree can never satisfy the gate.
 */
export function readTree(dir) {
  const root = path.resolve(dir)
  const files = new Map()
  const unreadable = []
  for (const relative of treeFiles(root)) {
    const absolute = path.resolve(root, relative)
    let buffer
    try {
      buffer = readFileSync(absolute)
    } catch {
      unreadable.push(relative)
      files.set(relative, { path: relative, bytes: 0, gzip: 0, sha: null, normalizedSha: null, unreadable: true })
      continue
    }
    files.set(relative, {
      path: relative,
      bytes: buffer.byteLength,
      gzip: gzipBytes(buffer),
      sha: hashBytes(buffer),
      normalizedSha: hashBytes(normalizeHashedReferences(buffer)),
      unreadable: false,
    })
  }
  return { root, files, unreadable, present: treeExists(root) }
}

function treeExists(dir) {
  try {
    return statSync(path.resolve(dir)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Exact, byte-for-byte classification of candidate against baseline.
 *
 * - `identical` — same path, same bytes. The browser reuses it; zero download.
 * - `changed`   — same path, different bytes. Only `index.html` and friends
 *                 keep a stable path, so this is small by construction.
 * - `added`     — a path the baseline had not. Immutable URLs mean every
 *                 recompiled chunk arrives here, not in `changed`.
 * - `renamed`   — an `added` file whose bytes exactly equal a `removed` one.
 *                 Still a full download (the URL is new), reported apart so a
 *                 reader can see churn that carried no new program.
 * - `removed`   — gone from the candidate. Costs no download; listed because a
 *                 tab holding the old index.html still asks for it, which is
 *                 what `retain-previous-assets.mjs` exists for (AQU-1405).
 */
export function compareTrees({ baseline, candidate }) {
  const identical = []
  const changed = []
  const added = []
  const removed = []

  for (const [relative, entry] of candidate.files) {
    const before = baseline.files.get(relative)
    if (!before) {
      added.push(entry)
    } else if (before.sha !== null && entry.sha !== null && before.sha === entry.sha) {
      identical.push(entry)
    } else {
      changed.push(entry)
    }
  }
  for (const [relative, entry] of baseline.files) {
    if (!candidate.files.has(relative)) removed.push(entry)
  }

  // Renames: an added file whose bytes match a removed file's. One baseline
  // file answers for at most one candidate file, so a chunk that was split in
  // two does not read as two renames.
  const removedBySha = new Map()
  for (const entry of removed) {
    if (entry.sha === null) continue
    const bucket = removedBySha.get(entry.sha)
    if (bucket) bucket.push(entry)
    else removedBySha.set(entry.sha, [entry])
  }
  const renamed = []
  for (const entry of added) {
    const bucket = entry.sha === null ? undefined : removedBySha.get(entry.sha)
    const from = bucket?.shift()
    if (from) renamed.push({ ...entry, from: from.path })
  }

  return { identical, changed, added, removed, renamed }
}

const sumGzip = (entries) => entries.reduce((total, entry) => total + entry.gzip, 0)
const sumBytes = (entries) => entries.reduce((total, entry) => total + entry.bytes, 0)

/**
 * Of the changed and added files, those whose normalized form matches some
 * baseline file: churn explained by renamed references alone. An ESTIMATE.
 */
export function referenceOnlyMatches({ baseline, transferred }) {
  const baselineNormalized = new Set()
  for (const entry of baseline.files.values()) {
    if (entry.normalizedSha !== null) baselineNormalized.add(entry.normalizedSha)
  }
  return transferred.filter(
    (entry) => entry.sha !== null && entry.normalizedSha !== null && baselineNormalized.has(entry.normalizedSha),
  )
}

const ENTRY_REFERENCE = /(?:src|href)="([^"]+)"/g

/**
 * The entry cost: `index.html` plus every asset it names directly — the entry
 * script, its modulepreloads and its stylesheets. A lazy route's chunk is not
 * in here, which is the point: "keep the entry small" is checkable only if the
 * entry is measured apart from the tree behind it.
 */
export function entrySummary(tree, entryFile = "index.html") {
  const index = tree.files.get(entryFile)
  if (!index || index.unreadable) return { file: entryFile, present: false, files: [], gzip: 0, bytes: 0 }

  let html = ""
  try {
    html = readFileSync(path.resolve(tree.root, entryFile), "utf8")
  } catch {
    return { file: entryFile, present: false, files: [], gzip: 0, bytes: 0 }
  }

  const referenced = new Set()
  for (const match of html.matchAll(ENTRY_REFERENCE)) {
    const raw = match[1]
    if (/^[a-z]+:|^\/\//i.test(raw)) continue // absolute / cross-origin: not ours to count
    const relative = raw.replace(/^\.?\//, "").split(/[?#]/)[0]
    if (tree.files.has(relative)) referenced.add(relative)
  }

  const entries = [index, ...[...referenced].sort().map((relative) => tree.files.get(relative))]
  return {
    file: entryFile,
    present: true,
    files: entries.map((entry) => entry.path),
    gzip: sumGzip(entries),
    bytes: sumBytes(entries),
  }
}

/**
 * Measure one candidate build against one baseline build.
 *
 * `comparison: "exact"` on everything under `full` and `incremental`; the one
 * estimate in the report carries `estimate: true` and sits by itself.
 */
export function measureDownload({ baselineDir, candidateDir, entryFile = "index.html", now = new Date() }) {
  const baseline = readTree(baselineDir)
  const candidate = readTree(candidateDir)
  const classified = compareTrees({ baseline, candidate })

  // Every file a returning tab fetches: changed paths plus new URLs (renames
  // among them — a new URL is a new download whatever its bytes say).
  const transferred = [...classified.changed, ...classified.added]
  const executable = transferred.filter((entry) => isExecutableAsset(entry.path))
  const referenceOnly = referenceOnlyMatches({ baseline, transferred })

  const baselineComplete = baseline.present && baseline.unreadable.length === 0
  const candidateComplete = candidate.present && candidate.unreadable.length === 0

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: now.toISOString(),
    comparison: "exact",
    baseline: {
      dir: baseline.root,
      present: baseline.present,
      complete: baselineComplete,
      fileCount: baseline.files.size,
      unreadable: baseline.unreadable,
    },
    candidate: {
      dir: candidate.root,
      present: candidate.present,
      complete: candidateComplete,
      fileCount: candidate.files.size,
      unreadable: candidate.unreadable,
    },
    // A cold load: the whole candidate tree.
    full: {
      fileCount: candidate.files.size,
      bytes: sumBytes([...candidate.files.values()]),
      gzip: sumGzip([...candidate.files.values()]),
    },
    // A returning tab: only what its cache cannot answer.
    incremental: {
      reusedFiles: classified.identical.length,
      changedFiles: classified.changed.length,
      addedFiles: classified.added.length,
      removedFiles: classified.removed.length,
      renamedFiles: classified.renamed.length,
      gzip: sumGzip(transferred),
      bytes: sumBytes(transferred),
      executableFiles: executable.length,
      executableGzip: sumGzip(executable),
      changedUrls: transferred.map((entry) => entry.path).sort(),
      renames: classified.renamed.map((entry) => ({ from: entry.from, to: entry.path, gzip: entry.gzip })),
      removedUrls: classified.removed.map((entry) => entry.path).sort(),
    },
    entry: entrySummary(candidate, entryFile),
    // Diagnostic only. Never subtracted from `incremental`.
    referenceOnly: {
      estimate: true,
      note: "Files matching a baseline file only after hashed references inside them are normalized. No remapping is applied.",
      files: referenceOnly.length,
      gzip: sumGzip(referenceOnly),
    },
  }
}

/**
 * The metadata-only contract: a rebuild that changed only build identity ships
 * zero changed executable bytes. Returns the reasons it does not hold — empty
 * means the gate passes.
 *
 * An incomplete tree fails it. "Nothing changed" measured against a baseline
 * that was never there is not evidence of anything.
 */
export function metadataOnlyViolations(report) {
  const violations = []
  if (!report.baseline.present) violations.push("baseline build is missing; nothing to compare against")
  else if (!report.baseline.complete)
    violations.push(`baseline build has unreadable files: ${report.baseline.unreadable.join(", ")}`)
  if (!report.candidate.present) violations.push("candidate build is missing")
  else if (!report.candidate.complete)
    violations.push(`candidate build has unreadable files: ${report.candidate.unreadable.join(", ")}`)

  const executableUrls = report.incremental.changedUrls.filter((url) => isExecutableAsset(url))
  if (executableUrls.length > 0) {
    violations.push(
      `${executableUrls.length} executable file(s) changed (${report.incremental.executableGzip} gzip bytes): ${executableUrls.slice(0, 20).join(", ")}`,
    )
  }
  const unexpected = report.incremental.changedUrls.filter(
    (url) => !isExecutableAsset(url) && !METADATA_PATHS.has(url),
  )
  if (unexpected.length > 0) {
    violations.push(`${unexpected.length} non-metadata file(s) changed: ${unexpected.slice(0, 20).join(", ")}`)
  }
  return violations
}

/**
 * Refuse a baseline that sits inside the build's input tree.
 *
 * Tailwind v4 detects its own sources from the project tree. With git ignore
 * rules in play `dist/` is skipped, but an exported snapshot without them is
 * not hypothetical (it is how the 7,550-byte CSS difference was found), and a
 * baseline deliberately kept beside the sources is scanned: build two picks up
 * class names out of build one's output and two identical inputs produce
 * different CSS. Keep the baseline in `$RUNNER_TEMP`.
 */
export function assertBaselineOutsideInputTree({ baselineDir, inputRoot }) {
  const baseline = path.resolve(baselineDir)
  const root = path.resolve(inputRoot)
  const relative = path.relative(root, baseline)
  const inside = relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
  if (inside) {
    throw new Error(
      `baseline ${baseline} is inside the build input tree ${root}: the next build's CSS source scan would read it ` +
        `(7,550 extra CSS bytes, AQU-2994). Keep the baseline outside the tree, e.g. in $RUNNER_TEMP.`,
    )
  }
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`

export function formatReportMarkdown(report) {
  const { full, incremental, entry, referenceOnly } = report
  const lines = [
    "### Release download bytes (AQU-2994)",
    "",
    "Exact byte comparison of two build trees. Gzip level 9, per file, as a comparable proxy for transfer size.",
    "",
    "| Measure | Value |",
    "| --- | --- |",
    `| Full download (cold load) | ${kb(full.gzip)} gzip across ${full.fileCount} files |`,
    `| Incremental (returning tab) | **${kb(incremental.gzip)} gzip** across ${incremental.changedFiles + incremental.addedFiles} files |`,
    `| — of which executable | ${kb(incremental.executableGzip)} gzip across ${incremental.executableFiles} files |`,
    `| Reused unchanged | ${incremental.reusedFiles} of ${report.baseline.fileCount} baseline files |`,
    `| Renamed, byte-identical | ${incremental.renamedFiles} files (still re-downloaded: new URL) |`,
    `| Removed | ${incremental.removedFiles} files |`,
    `| Entry (${entry.file} + direct references) | ${entry.present ? `${kb(entry.gzip)} gzip across ${entry.files.length} files` : "not found"} |`,
    "",
    `_Estimate, listed apart and never subtracted:_ ${referenceOnly.files} changed files (${kb(referenceOnly.gzip)} gzip) match a baseline file only after hashed references are normalized. No remapping was applied.`,
  ]
  if (!report.baseline.complete || !report.candidate.complete) {
    lines.push("", "> ⚠️ A tree was missing or unreadable, so these numbers are a floor, not a measurement.")
  }
  if (incremental.changedUrls.length > 0) {
    lines.push(
      "",
      "<details><summary>Changed URLs</summary>",
      "",
      ...incremental.changedUrls.map((url) => `- \`${url}\``),
      "",
      "</details>",
    )
  }
  return lines.join("\n")
}

function parseArgs(argv) {
  const options = {
    candidate: "dist",
    baseline: "",
    report: "",
    summary: process.env.GITHUB_STEP_SUMMARY ?? "",
    inputRoot: process.cwd(),
    metadataOnly: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = () => {
      const next = argv[index + 1]
      if (next === undefined) throw new Error(`${flag} needs a value`)
      index += 1
      return next
    }
    if (flag === "--candidate") options.candidate = value()
    else if (flag === "--baseline") options.baseline = value()
    else if (flag === "--report") options.report = value()
    else if (flag === "--summary") options.summary = value()
    else if (flag === "--input-root") options.inputRoot = value()
    else if (flag === "--metadata-only") options.metadataOnly = true
    else throw new Error(`unknown flag ${flag}`)
  }
  if (!options.baseline) throw new Error("--baseline <dir> is required")
  return options
}

export function runCli(argv, { log = console, env = process.env } = {}) {
  const options = parseArgs(argv)
  assertBaselineOutsideInputTree({ baselineDir: options.baseline, inputRoot: options.inputRoot })

  const report = measureDownload({ baselineDir: options.baseline, candidateDir: options.candidate })
  const markdown = formatReportMarkdown(report)
  log.log(markdown)

  // The report never lands inside either tree: a file in `dist/` ships, and
  // `desktop-dist-snapshot.mjs` would archive it.
  if (options.report) {
    const target = path.resolve(options.report)
    for (const tree of [options.candidate, options.baseline]) {
      const relative = path.relative(path.resolve(tree), target)
      if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
        throw new Error(`--report ${target} is inside ${path.resolve(tree)}; write it outside the build trees`)
      }
    }
    writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`)
    log.log(`report: ${target}`)
  }
  if (options.summary) {
    try {
      writeFileSync(options.summary, `${markdown}\n`, { flag: "a" })
    } catch {
      // A step summary is reporting, not the measurement. Losing it never
      // fails a release.
    }
  }

  if (!options.metadataOnly) return { report, violations: [], ok: true }

  const violations = metadataOnlyViolations(report)
  for (const violation of violations) log.log(`metadata-only gate: ${violation}`)
  if (violations.length === 0) log.log("metadata-only gate: zero changed executable bytes ✅")
  void env
  return { report, violations, ok: violations.length === 0 }
}

/* c8 ignore start — CLI entry */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { ok } = runCli(process.argv.slice(2))
    process.exitCode = ok ? 0 : 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
/* c8 ignore stop */
